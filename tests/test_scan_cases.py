"""扫描的各种写法（tests/scan-cases.json），手机版 tests/mobile/scan-cases.test.mjs 用同一张表。"""
import io
import json
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from fastapi.testclient import TestClient
from chuanting import ai, docs, extract, server, store
from chuanting import lexicon as lx

CASES = json.loads((ROOT / "tests/scan-cases.json").read_text(encoding="utf-8"))


class ScanCasesTest(unittest.TestCase):
    def test_scan(self):
        for c in CASES["scan"]:
            with self.subTest(c["name"]):
                sents, unknown = extract.usable_sentences(c["text"]), []
                if "sentences" in c:
                    self.assertEqual(sents, c["sentences"])
                cands = {x.key: x for x in extract.extract(c["text"], unknown=unknown)}
                self.assertEqual([k for k in c["has"] if k not in cands], [], f"漏了（认出的：{list(cands)}）")
                self.assertEqual([k for k in c["no"] if k in cands], [], "不该有")
                self.assertEqual(extract.is_word_list(sents), c["list"])
                for k, v in c.get("examples", {}).items():
                    self.assertEqual([e["sentence"] for e in cands[k].examples], v)
                # 完整词典比手机版的大，可能收了这里当作“词典里没有”的词
                for k, v in c.get("tr", {}).items():
                    if not lx.word(k):
                        self.assertEqual(cands[k].translation, v)
                if "unknown" in c:
                    self.assertEqual([w for w in unknown if w in c["unknown"]], [w for w in c["unknown"] if not lx.word(lx.lemma(w))])
                self.assertEqual(extract.usable_sentences("\n\n".join(sents)), sents)

    def test_readable(self):
        for text, want in CASES["read"]:
            self.assertEqual(extract.readable(text), want)

    def test_old_merged_list_is_tidied_when_practised(self):
        old = "abandon /əˈbændən/ v. 放弃 phenomenon [fəˈnɒmɪnən] n. 现象 ubiquitous adj. 无处不在的 He was reluctant to go. 他不想走。"
        tidy = [extract.tidy_sentence(old, lambda s: ai.make_cloze(s, [w]) is not None)
                for w in ("abandon", "phenomenon", "ubiquitous", "reluctant")]
        self.assertEqual(tidy, ["abandon", "phenomenon", "ubiquitous", "He was reluctant to go."])

    def test_docx_text_boxes_tables_and_notes(self):
        ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="m" xmlns:wps="s"'

        def p(x): return f'<w:p w:rsidR="1"><w:pPr><w:tabs><w:tab w:val="left" w:pos="10"/></w:tabs></w:pPr>{x}</w:p>'
        def t(x): return f'<w:r><w:t xml:space="preserve">{x}</w:t></w:r>'
        def cell(*ps): return f"<w:tc><w:tcPr/>{''.join(ps)}</w:tc>"
        inner = f"<w:txbxContent>{p(t('in the box'))}</w:txbxContent>"
        box = f"<w:r><mc:AlternateContent><mc:Choice><wps:txbx>{inner}</wps:txbx></mc:Choice><mc:Fallback>{inner}</mc:Fallback></mc:AlternateContent></w:r>"
        body = (p(t("before ") + box + t("after &amp; on&#8217;s")) + "<w:p/>"
                + f"<w:tbl><w:tr><w:trPr/>{cell(p(t('abandon')))}{cell(p(t('放弃')))}</w:tr><w:tr>{cell(p(t('one')), p(t('two')))}{cell(p(''))}</w:tr></w:tbl>"
                + p(t("a") + "<w:r><w:br/></w:r>" + t("b") + "<w:r><w:tab/></w:r>" + t("c") + '<w:del w:id="1"><w:r><w:delText>gone</w:delText></w:r></w:del>'))
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("word/document.xml", f"<w:document {ns}><w:body>{body}</w:body></w:document>")
            z.writestr("word/footnotes.xml", f"<w:footnotes {ns}><w:footnote>{p(t('reluctant adj. 不情愿的'))}</w:footnote></w:footnotes>")
        self.assertEqual(docs.to_text("a.docx", buf.getvalue()).split("\n\n"),
                         ["before after & on’s", "in the box", "abandon\t放弃", "one", "two", "a\nb\tc", "reluctant adj. 不情愿的"])

    def test_word_list_is_shown_whole_and_read_cleanly(self):
        with tempfile.TemporaryDirectory(prefix="chuanting-scan-") as tmp:
            home = Path(tmp)
            with patch.multiple(store, HOME=home, DB_PATH=home / "t.db", CONFIG_PATH=home / "c.json", _conn=None), \
                    patch.dict(os.environ, {"CHUANTING_NO_PREFETCH": "1"}):
                c = TestClient(server.app, base_url="http://127.0.0.1")
                doc = c.post("/api/docs", data={"text": "abandon /əˈbændən/ v. 放弃\nAbility n. 能力\ngive up 放弃\nkombucha n. 康普茶"}).json()
                self.assertEqual(sorted(x["key"] for x in doc["cands"]), ["abandon", "ability", "give up", "kombucha"])
                self.assertEqual((doc["showAll"], doc["hidden"]), (True, 0))
                strict = c.get(f"/api/docs/{doc['id']}?show_all=0&hide_level=gk&hide_rank=2000").json()
                self.assertEqual((strict["showAll"], strict["hidden"]), (False, 2))
                c.post("/api/items", json={"doc_id": doc["id"], "keys": [x["key"] for x in doc["cands"]]})
                cards = c.post("/api/session", json={"mode": "all"}).json()["cards"]
                self.assertEqual(sorted(x["sentence"] for x in cards), ["Ability", "abandon", "give up", "kombucha"])
                sents = c.get(f"/api/docs/{doc['id']}/sentences").json()
                self.assertEqual([u["form"] for u in sents[2]["units"]], ["give up"])
                # 以前扫的文档：打开时重新认一遍；用 AI 分析过的不动
                a = store.add_doc("t", "", "Abandon 放弃\nAbility 能力", [], {"phrases": "dict", "sents": [], "warnings": []})
                b = store.add_doc("t", "", "Abandon 放弃\nAbility 能力", [], {"phrases": "ai", "sents": [{"sid": 0, "text": "x", "units": []}]})
                self.assertEqual(sorted(x["key"] for x in c.get(f"/api/docs/{a}").json()["cands"]), ["abandon", "ability"])
                self.assertEqual(len(store.get_doc(a)["cands"]), 2)
                self.assertEqual(c.get(f"/api/docs/{b}").json()["total"], 0)
                c.close()
                store._conn.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
