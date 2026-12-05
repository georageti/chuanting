"""生成对战用的词库：web/wordlists/index.json，加上每个词库一个文件。

两个来源都在 GitHub 上，许可都允许再分发：
- ECDICT（skywind3000/ECDICT，MIT）：川听的词典就是它。按考试标签分成中考 zk、高考 gk、四级 cet4、六级 cet6、
  考研 ky、雅思 ielts、托福 toefl、GRE gre。从本机的 data/dict.sqlite 里取（scripts/build_dict.py 生成），音标和释义也取自这里。
- KyleBing/english-vocabulary（BSD-3）：初中、高中、四级、六级、考研、托福、SAT 七本词书（json 目录里的顺序版）。
  下载时固定在一个提交上，下载过的放在 data/raw/ 里。它没有音标，用 ECDICT 补。

每个词只存 [拼写, 音标, 短释义]。只收能听着拼出来的：英文字母开头，只含字母、空格、连字符、撇号，最多 6 个词；
不收全大写的缩写（TV、UFO）和带点的（a.m.）。
国内经常打不开 GitHub，所以生成的文件放进仓库、跟网站一起发布，对战时不去 GitHub 取。

用法：.venv/bin/python scripts/build_wordlists.py（要先有 data/dict.sqlite；第一次会联网下载 english-vocabulary）
"""
import hashlib
import json
import re
import shutil
import sqlite3
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DICT = ROOT / "data/dict.sqlite"
OUT = ROOT / "web/wordlists"

KB_REPO = "KyleBing/english-vocabulary"
KB_COMMIT = "731240a848dca14e2cf17510f384312b788863c1"  # 2026-11-08
KB_CACHE = ROOT / f"data/raw/english-vocabulary-{KB_COMMIT[:8]}"

GROUPS = [
    {"id": "ecdict", "name": "考试大纲", "source": "ECDICT", "repo": "skywind3000/ECDICT", "license": "MIT"},
    {"id": "kb", "name": "词书", "source": "english-vocabulary", "repo": KB_REPO, "license": "BSD-3-Clause"},
]
ECDICT_LISTS = [("zk", "中考"), ("gk", "高考"), ("cet4", "四级"), ("cet6", "六级"), ("ky", "考研"),
                ("ielts", "雅思"), ("toefl", "托福"), ("gre", "GRE")]
KB_LISTS = [("junior", "初中", "1-初中-顺序.json"), ("senior", "高中", "2-高中-顺序.json"), ("cet4", "四级", "3-CET4-顺序.json"),
            ("cet6", "六级", "4-CET6-顺序.json"), ("ky", "考研", "5-考研-顺序.json"), ("toefl", "托福", "6-托福-顺序.json"),
            ("sat", "SAT", "7-SAT-顺序.json")]

KEY_RE = re.compile(r"^[A-Za-z][A-Za-z '\-]*$")
POS_RE = re.compile(r"^\s*(?:[a-z]+\.\s*)+")
MAX_MEANING = 30


def usable(key: str) -> bool:
    """能不能拿来听音拼写：规则和联机服务的 cleanWords 一致，再去掉缩写"""
    if not key or len(key) > 64 or not KEY_RE.match(key) or len(key.split(" ")) > 6:
        return False
    letters = key.replace(" ", "").replace("-", "").replace("'", "")
    return not (len(letters) >= 2 and letters.isupper())


def short_meaning(tr: str) -> str:
    """词典释义 → 一句短释义：取第一个不是专业标注（[计] 之类）的义项，去掉词性，最多两个意思"""
    for line in str(tr or "").split("\n"):
        line = line.strip()
        if not line or line.startswith("["):
            continue
        line = re.sub(r"\[[^\]]*\]", "", POS_RE.sub("", line))
        parts = [p.strip() for p in re.split(r"[,，;；]", line) if p.strip()]
        if parts:
            return "，".join(parts[:2])[:MAX_MEANING]
    return ""


def clean_phonetic(ph: str) -> str:
    # ECDICT 里有的音标用了西里尔字母 ә，换成国际音标的 ə
    return str(ph or "").replace("ә", "ə").strip().strip("/[]").strip()[:40]


def load_ecdict():
    if not DICT.exists():
        sys.exit("没有 data/dict.sqlite：先跑 bash scripts/setup.sh 或 scripts/build_dict.py 生成词典")
    db = sqlite3.connect(f"file:{DICT}?mode=ro", uri=True)
    rows = db.execute("select w, ph, tr, tags from words").fetchall()
    db.close()
    return {w.lower(): (w, ph, tr, (tags or "").split()) for w, ph, tr, tags in rows}


def fetch(rel: str) -> Path:
    """english-vocabulary 仓库里的一个文件（固定提交），下载过就用 data/raw/ 里的。
    优先用 curl（官网装的 Python 常常没装根证书，urllib 连 https 会失败）"""
    path = KB_CACHE / rel.replace("/", "_")
    if not path.exists():
        KB_CACHE.mkdir(parents=True, exist_ok=True)
        url = f"https://raw.githubusercontent.com/{KB_REPO}/{KB_COMMIT}/{urllib.parse.quote(rel)}"
        print("下载", url)
        tmp = path.with_suffix(".part")
        if shutil.which("curl"):
            subprocess.run(["curl", "-fsSL", "--retry", "3", "-o", str(tmp), url], check=True)
        else:
            with urllib.request.urlopen(url, timeout=60) as r:
                tmp.write_bytes(r.read())
        tmp.rename(path)
    return path


def kb_file(name: str) -> list:
    return json.loads(fetch(f"json/{name}").read_text(encoding="utf-8"))


def kb_license() -> str:
    return fetch("LICENSE").read_text(encoding="utf-8").strip()


def dedup(words: list) -> list:
    seen, out = set(), []
    for w in words:
        k = w[0].lower()
        if k not in seen:
            seen.add(k)
            out.append(w)
    return out


def write_list(lid: str, name: str, group: str, words: list) -> dict:
    words = dedup(words)
    data = {"id": lid, "name": name, "count": len(words), "words": words}
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    (OUT / f"{lid}.json").write_text(text, encoding="utf-8")
    raw = text.encode()
    # hash：内容指纹。前端取词库时带在网址上（?h=），词库更新后手机不会拿到浏览器缓存里的旧文件
    return {"id": lid, "name": name, "group": group, "count": len(words), "file": f"{lid}.json", "bytes": len(raw),
            "hash": hashlib.sha256(raw).hexdigest()[:10]}


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.json"):
        old.unlink()
    ec = load_ecdict()
    lists = []

    by_tag = {tag: [] for tag, _ in ECDICT_LISTS}
    for w, ph, tr, tags in sorted(ec.values(), key=lambda x: x[0].lower()):
        if not usable(w):
            continue
        m = short_meaning(tr)
        if not m:
            continue
        for t in tags:
            if t in by_tag:
                by_tag[t].append([w, clean_phonetic(ph), m])
    for tag, name in ECDICT_LISTS:
        lists.append(write_list(f"ecdict-{tag}", name, "ecdict", by_tag[tag]))

    for lid, name, fname in KB_LISTS:
        words = []
        for item in kb_file(fname):
            w = str(item.get("word") or "").strip()
            if not usable(w):
                continue
            trs = item.get("translations") or []
            m = ""
            if trs:
                parts = [p.strip() for p in re.split(r"[,，;；]", str(trs[0].get("translation") or "")) if p.strip()]
                m = "，".join(parts[:2])[:MAX_MEANING]
            hit = ec.get(w.lower())
            if not m and hit:
                m = short_meaning(hit[2])
            if not m:
                continue
            words.append([w, clean_phonetic(hit[1]) if hit else "", m])
        lists.append(write_list(f"kb-{lid}", name, "kb", words))

    index = {"groups": GROUPS, "lists": lists}
    (OUT / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")

    ecdict_license = (ROOT / "data/raw/ECDICT-LICENSE").read_text(encoding="utf-8").strip()
    notice = ("# 对战词库的出处\n\n"
              "web/wordlists/ 里的词库由 scripts/build_wordlists.py 从下面两个开源项目整理而来（只取了单词、音标和一句短释义）。\n\n"
              "## ECDICT\n\n<https://github.com/skywind3000/ECDICT>\n\n```\n" + ecdict_license + "\n```\n\n"
              f"## english-vocabulary\n\n<https://github.com/{KB_REPO}>（提交 {KB_COMMIT[:8]}）\n\n```\n" + kb_license() + "\n```\n")
    (OUT / "NOTICE.md").write_text(notice, encoding="utf-8")

    total = sum(x["bytes"] for x in lists)
    for x in lists:
        print(f"{x['id']:14} {x['name']:4} {x['count']:6} 个词  {x['bytes'] / 1e3:7.0f} KB")
    print(f"共 {len(lists)} 个词库，{total / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
