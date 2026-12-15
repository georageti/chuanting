"""用仓库里的手机版精简词典（mobile/dict/*.json.gz）拼一个 data/dict.sqlite，给自动测试用，不用下载 60 多 MB 的 ECDICT。

只给测试用：词比完整词典少，释义也截短过。已经有 data/dict.sqlite 时不覆盖。
用法：python3 -I scripts/build_test_dict.py
"""
import gzip
import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data/dict.sqlite"


def load(name: str):
    return json.loads(gzip.decompress((ROOT / "mobile/dict" / name).read_bytes()))


def main() -> None:
    if OUT.exists():
        print(f"已经有 {OUT}，不覆盖")
        return
    words, forms, phrases = load("words.json.gz"), load("forms.json.gz"), load("phrases.json.gz")
    db = sqlite3.connect(OUT)
    db.executescript(
        """
        CREATE TABLE words(w TEXT PRIMARY KEY, ph TEXT, tr TEXT, tags TEXT, rank INT, collins INT, oxford INT);
        CREATE TABLE forms(f TEXT PRIMARY KEY, base TEXT);
        CREATE TABLE phrases(p TEXT PRIMARY KEY, head TEXT, n INT, tr TEXT);
        CREATE INDEX phrases_head ON phrases(head);
        CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
        """
    )
    db.executemany("INSERT INTO words VALUES(?,?,?,?,?,0,0)", [(w, v[0], v[1].replace("；", "\n"), v[2], v[3]) for w, v in words.items()])
    db.executemany("INSERT INTO forms VALUES(?,?)", forms.items())
    db.executemany("INSERT INTO phrases VALUES(?,?,?,?)", [(p, head, len(p.split()), tr) for p, head, tr in phrases])
    db.execute("INSERT INTO meta VALUES('source', 'ECDICT (MIT) github.com/skywind3000/ECDICT，精简版，只给测试用')")
    db.commit()
    db.close()
    print(f"已生成 {OUT}：单词 {len(words)}，变形 {len(forms)}，词组 {len(phrases)}")


if __name__ == "__main__":
    main()
