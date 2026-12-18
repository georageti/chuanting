"""用户数据：文档、学习词条、语境句、复习状态、设置。

默认位置：macOS ~/Library/Application Support/川听/，Windows %APPDATA%\川听\，其他系统 ~/.local/share/川听/。
设置环境变量 CHUANTING_HOME 可以换位置（测试用）。
"""
from __future__ import annotations

import json
import os
import secrets
import sqlite3
import sys
import threading
import time
from pathlib import Path

from . import srs

def _default_home() -> Path:
    if sys.platform == "win32":
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData/Roaming") / "川听"
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/川听"
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share") / "川听"


HOME = Path(os.environ.get("CHUANTING_HOME") or _default_home())
DB_PATH = HOME / "chuanting.db"
CONFIG_PATH = HOME / "config.json"
AUDIO_DIR = HOME / "audio"
EXPORT_DIR = HOME / "exports"

DEFAULT_CONFIG = {
    "ai": {
        "provider": "deepseek",  # deepseek | anthropic | openai | original（不用 AI，直接用原文句子）
        "deepseek": {"key": "", "model": "deepseek-chat", "base": "https://api.deepseek.com"},
        "anthropic": {"key": "", "model": "claude-opus-5-5"},
        "openai": {"key": "", "model": "", "base": ""},
        "per_item": 2,  # 每个词生成几句语境
    },
    "tts": {"voice": "en-US-AriaNeural", "rate": "-5%", "zh_voice": "zh-CN-XiaoxiaoNeural"},
    "filter": {"hide_level": "gk", "hide_rank": 2000},
    "extract": {"phrases": "ai"},  # 词组识别：ai（用设置里的 AI，没法用时退回词典）/ dict（只用词典）
    # read_mode 朗读方式：cloze 挖空（嘀一声，不显示句子）/ show 显示句子（嘀一声，显示挖空句）/ full 读全（读完整句，显示挖空句）
    "study": {"daily_new": 20, "session_size": 100, "pause_ms": 3000, "read_mode": "cloze"},
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS docs(
  id INTEGER PRIMARY KEY, title TEXT, filename TEXT, chars INT, created REAL, text TEXT, cands TEXT);
CREATE TABLE IF NOT EXISTS items(
  key TEXT PRIMARY KEY, kind TEXT, translation TEXT, phonetic TEXT, tags TEXT, level TEXT, rank INT,
  added REAL, state TEXT);
CREATE TABLE IF NOT EXISTS examples(
  id INTEGER PRIMARY KEY, key TEXT, doc_id INT, sentence TEXT, surface TEXT, UNIQUE(key, sentence));
CREATE TABLE IF NOT EXISTS contexts(
  id INTEGER PRIMARY KEY, key TEXT, sentence TEXT, answer TEXT, hint TEXT, note TEXT, source TEXT,
  used INT DEFAULT 0, created REAL);
CREATE INDEX IF NOT EXISTS contexts_key ON contexts(key);
CREATE TABLE IF NOT EXISTS known(key TEXT PRIMARY KEY, added REAL);
CREATE TABLE IF NOT EXISTS log(day TEXT, key TEXT, grade INT, mistakes INT, at REAL);
CREATE TABLE IF NOT EXISTS groups(id TEXT PRIMARY KEY, name TEXT, created REAL);
CREATE TABLE IF NOT EXISTS group_items(group_id TEXT, key TEXT, added REAL, PRIMARY KEY(group_id, key));
CREATE INDEX IF NOT EXISTS group_items_key ON group_items(key);
"""

_lock = threading.RLock()
_conn: sqlite3.Connection | None = None


def db() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        HOME.mkdir(parents=True, exist_ok=True)
        _conn = sqlite3.connect(DB_PATH, check_same_thread=False)
        _conn.row_factory = sqlite3.Row
        _conn.executescript(SCHEMA)
        _migrate(_conn)
    return _conn


def _migrate(conn: sqlite3.Connection) -> None:
    """给老数据库补新列"""
    def cols(t: str) -> set[str]:
        return {r[1] for r in conn.execute(f"PRAGMA table_info({t})")}
    if "meta" not in cols("docs"):
        conn.execute("ALTER TABLE docs ADD COLUMN meta TEXT")
    if "pieces" not in cols("examples"):
        conn.execute("ALTER TABLE examples ADD COLUMN pieces TEXT")
    conn.commit()


def tx(sql: str, args: tuple = ()) -> sqlite3.Cursor:
    with _lock:
        cur = db().execute(sql, args)
        db().commit()
        return cur


def q(sql: str, args: tuple = ()) -> list[dict]:
    with _lock:
        return [dict(r) for r in db().execute(sql, args).fetchall()]


# ---------- 设置 ----------

def _merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for k, v in over.items():
        out[k] = _merge(base[k], v) if isinstance(v, dict) and isinstance(base.get(k), dict) else v
    return out


def load_config() -> dict:
    cfg = DEFAULT_CONFIG
    if CONFIG_PATH.exists():
        try:
            cfg = _merge(DEFAULT_CONFIG, json.loads(CONFIG_PATH.read_text("utf-8")))
        except (json.JSONDecodeError, OSError):
            pass
    cfg = json.loads(json.dumps(cfg))
    # 没填密钥时读环境变量
    cfg["ai"]["deepseek"]["key"] = cfg["ai"]["deepseek"]["key"] or os.environ.get("DEEPSEEK_API_KEY", "")
    cfg["ai"]["anthropic"]["key"] = cfg["ai"]["anthropic"]["key"] or os.environ.get("ANTHROPIC_API_KEY", "")
    return cfg


def save_config(patch: dict) -> dict:
    current = {}
    if CONFIG_PATH.exists():
        try:
            current = json.loads(CONFIG_PATH.read_text("utf-8"))
        except json.JSONDecodeError:
            current = {}
    merged = _merge(_merge(DEFAULT_CONFIG, current), patch)
    HOME.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(merged, ensure_ascii=False, indent=2), "utf-8")
    os.chmod(CONFIG_PATH, 0o600)  # 里面有 API Key
    return load_config()


def public_config() -> dict:
    """给网页看的设置：密钥只露后四位"""
    cfg = load_config()
    for p in ("deepseek", "anthropic", "openai"):
        k = cfg["ai"][p]["key"]
        cfg["ai"][p]["key"] = ("••••" + k[-4:]) if k else ""
        cfg["ai"][p]["hasKey"] = bool(k)
    return cfg


# ---------- 文档 ----------

def add_doc(title: str, filename: str, text: str, cands: list[dict], meta: dict | None = None) -> int:
    cur = tx("INSERT INTO docs(title, filename, chars, created, text, cands, meta) VALUES(?,?,?,?,?,?,?)",
             (title, filename, len(text), time.time(), text, json.dumps(cands, ensure_ascii=False),
              json.dumps(meta or {}, ensure_ascii=False)))
    return cur.lastrowid


def update_doc(doc_id: int, cands: list[dict], meta: dict) -> None:
    tx("UPDATE docs SET cands=?, meta=? WHERE id=?",
       (json.dumps(cands, ensure_ascii=False), json.dumps(meta, ensure_ascii=False), doc_id))


def list_docs() -> list[dict]:
    return q("SELECT id, title, filename, chars, created FROM docs ORDER BY created DESC")


def get_doc(doc_id: int) -> dict | None:
    rows = q("SELECT * FROM docs WHERE id=?", (doc_id,))
    if not rows:
        return None
    d = rows[0]
    d["cands"] = json.loads(d["cands"] or "[]")
    d["meta"] = json.loads(d.get("meta") or "{}")
    return d


def delete_doc(doc_id: int) -> None:
    tx("DELETE FROM docs WHERE id=?", (doc_id,))


# ---------- 已会 ----------

def known_set() -> set[str]:
    return {r["key"] for r in q("SELECT key FROM known")}


def set_known(key: str, on: bool) -> None:
    if on:
        tx("INSERT OR IGNORE INTO known VALUES(?,?)", (key, time.time()))
        tx("DELETE FROM items WHERE key=?", (key,))
        tx("DELETE FROM group_items WHERE key=?", (key,))
    else:
        tx("DELETE FROM known WHERE key=?", (key,))


# ---------- 学习词条 ----------

def _translation(c: dict) -> str:
    """单词有 AI 给的本文意思时放在前面，后面跟词典释义"""
    tr, ctx = c.get("translation", ""), c.get("ctx", "")
    if ctx and ctx not in tr:
        return f"本文：{ctx}；{tr}" if tr else ctx
    return tr


def add_items(cands: list[dict], doc_id: int | None) -> int:
    added = 0
    for c in cands:
        exists = q("SELECT 1 FROM items WHERE key=?", (c["key"],))
        if not exists:
            tx("INSERT INTO items(key, kind, translation, phonetic, tags, level, rank, added, state) VALUES(?,?,?,?,?,?,?,?,NULL)",
               (c["key"], c["kind"], _translation(c), c.get("phonetic", ""), json.dumps(c.get("tags", [])),
                c.get("level"), c.get("rank", 0), time.time()))
            added += 1
        for ex in c.get("examples", []):
            tx("INSERT OR IGNORE INTO examples(key, doc_id, sentence, surface, pieces) VALUES(?,?,?,?,?)",
               (c["key"], doc_id, ex["sentence"], ex["surface"],
                json.dumps(ex["pieces"], ensure_ascii=False) if ex.get("pieces") else None))
    return added


def _item_row(r: dict) -> dict:
    r["tags"] = json.loads(r.get("tags") or "[]")
    r["state"] = json.loads(r["state"]) if r.get("state") else None
    return r


def get_item(key: str) -> dict | None:
    rows = q("SELECT * FROM items WHERE key=?", (key,))
    return _item_row(rows[0]) if rows else None


def list_items() -> list[dict]:
    items = [_item_row(r) for r in q("SELECT * FROM items ORDER BY added DESC")]
    counts = {r["key"]: r["n"] for r in q("SELECT key, COUNT(*) n FROM contexts GROUP BY key")}
    # 来源文档：这个词第一次出现的那篇（生词本按文档分组用）
    src = {r["key"]: (r["doc_id"], r["title"]) for r in q(
        "SELECT e.key, e.doc_id, d.title FROM examples e LEFT JOIN docs d ON d.id = e.doc_id "
        "WHERE e.id IN (SELECT MIN(id) FROM examples GROUP BY key)")}
    for it in items:
        it["contexts"] = counts.get(it["key"], 0)
        doc_id, title = src.get(it["key"], (None, None))
        it["docId"], it["docTitle"] = doc_id, title or ""
    return items


def remove_item(key: str) -> None:
    tx("DELETE FROM items WHERE key=?", (key,))
    tx("DELETE FROM group_items WHERE key=?", (key,))


# 最近几次删掉的词：撤销号 → (items 的行, group_items 的行)。只放在内存里，给网页上那几秒钟的“撤销”用
_trash: dict[str, tuple[list[dict], list[dict]]] = {}
TRASH_MAX = 10


def remove_items(keys: list[str]) -> dict:
    """一次删一批词，返回删了几个和撤销号。例句、语境句本来就留着，撤销时只要放回词条和分组"""
    keys = [(k,) for k in dict.fromkeys(keys)]
    with _lock:
        rows = [r for k in keys for r in q("SELECT * FROM items WHERE key=?", k)]
        members = [r for k in keys for r in q("SELECT * FROM group_items WHERE key=?", k)]
        with db() as conn:
            conn.executemany("DELETE FROM items WHERE key=?", keys)
            conn.executemany("DELETE FROM group_items WHERE key=?", keys)
        undo = secrets.token_hex(8)
        _trash[undo] = (rows, members)
        while len(_trash) > TRASH_MAX:
            del _trash[next(iter(_trash))]
    return {"removed": len(rows), "undo": undo}


def restore_items(undo) -> int:
    """撤销一次删除：进度、加入时间、在哪几个分组里的第几个，都和删之前一样"""
    with _lock:
        if undo not in _trash:
            raise ValueError("这次删除已经撤销不了了")
        rows, members = _trash.pop(undo)
        groups = {g["id"] for g in q("SELECT id FROM groups")}
        with db() as conn:
            for table, rs in (("items", rows), ("group_items", [m for m in members if m["group_id"] in groups])):
                for r in rs:
                    conn.execute(f"INSERT OR REPLACE INTO {table}({','.join(r)}) VALUES({','.join('?' * len(r))})", tuple(r.values()))
    return len(rows)


# ---------- 我的分组 ----------
# 组号用 g_ 加 12 位随机字符：Mac 和手机各自新建的组，导入合并时不会撞号。手机版（mobile/lib/local-api.js）返回同样的格式。

MAX_GROUPS = 200  # 和川词一致
GROUP_NAME_MAX = 30
_ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789"


def new_group_id() -> str:
    return "g_" + "".join(secrets.choice(_ID_CHARS) for _ in range(12))


def valid_group_id(gid) -> bool:
    return isinstance(gid, str) and gid.startswith("g_") and 3 <= len(gid) <= 40 and gid[2:].isalnum()


def clean_group_name(name) -> str:
    name = " ".join(str(name or "").split())
    if not name:
        raise ValueError("分组名不能为空")
    return name[:GROUP_NAME_MAX]


def list_groups() -> list[dict]:
    groups = q("SELECT id, name, created FROM groups ORDER BY created, id")
    members: dict[str, list[str]] = {}
    for r in q("SELECT group_id, key FROM group_items ORDER BY added, key"):
        members.setdefault(r["group_id"], []).append(r["key"])
    return [{**g, "keys": members.get(g["id"], [])} for g in groups]


def get_group(gid: str) -> dict | None:
    return next((g for g in list_groups() if g["id"] == gid), None)


def create_group(name, keys: list[str] | None = None, gid: str | None = None, created: float | None = None) -> dict:
    name = clean_group_name(name)
    if q("SELECT COUNT(*) n FROM groups")[0]["n"] >= MAX_GROUPS:
        raise ValueError(f"最多 {MAX_GROUPS} 个分组")
    if not valid_group_id(gid) or q("SELECT 1 FROM groups WHERE id=?", (gid,)):
        gid = new_group_id()
    tx("INSERT INTO groups VALUES(?,?,?)", (gid, name, created or time.time()))
    add_to_group(gid, keys or [])
    return get_group(gid)


def rename_group(gid: str, name) -> dict | None:
    name = clean_group_name(name)
    tx("UPDATE groups SET name=? WHERE id=?", (name, gid))
    return get_group(gid)


def delete_group(gid: str) -> None:
    """只删组，不删组里的词"""
    tx("DELETE FROM group_items WHERE group_id=?", (gid,))
    tx("DELETE FROM groups WHERE id=?", (gid,))


def add_to_group(gid: str, keys: list[str]) -> int:
    """只收生词本里有的词；已在组里的不重复加"""
    have = {r["key"] for r in q("SELECT key FROM items")}
    t, n = time.time(), 0
    for i, key in enumerate(dict.fromkeys(keys)):
        if key in have:
            # 同一批加入的词按勾选顺序排，added 递增一点点
            n += tx("INSERT OR IGNORE INTO group_items VALUES(?,?,?)", (gid, key, t + i * 1e-6)).rowcount
    return n


def remove_from_group(gid: str, keys: list[str]) -> None:
    for key in set(keys):
        tx("DELETE FROM group_items WHERE group_id=? AND key=?", (gid, key))


def examples_of(key: str) -> list[dict]:
    rows = q("SELECT sentence, surface, pieces FROM examples WHERE key=? ORDER BY id", (key,))
    for r in rows:
        r["pieces"] = json.loads(r["pieces"]) if r["pieces"] else None
    return rows


# ---------- 语境句 ----------

def add_contexts(key: str, ctxs: list[dict], source: str) -> None:
    for c in ctxs:
        tx("INSERT INTO contexts(key, sentence, answer, hint, note, source, created) VALUES(?,?,?,?,?,?,?)",
           (key, c["sentence"], json.dumps(c["answer"], ensure_ascii=False), c.get("hint", ""), c.get("note", ""),
            source, time.time()))


def contexts_of(key: str) -> list[dict]:
    rows = q("SELECT * FROM contexts WHERE key=? ORDER BY used, id", (key,))
    for r in rows:
        r["answer"] = json.loads(r["answer"])
    return rows


def delete_contexts(key: str) -> None:
    tx("DELETE FROM contexts WHERE key=?", (key,))


def mark_used(ctx_id: int) -> None:
    tx("UPDATE contexts SET used = used + 1 WHERE id=?", (ctx_id,))


# ---------- 复习 ----------

def due_items(limit: int | None = 50) -> list[dict]:
    day = srs.today()
    rows = [_item_row(r) for r in q("SELECT * FROM items WHERE state IS NOT NULL")]
    due = [r for r in rows if r["state"]["due"] <= day]
    due.sort(key=lambda r: (r["state"]["due"], r["state"]["s"]))
    return due[:limit]


def new_items(limit: int | None = 20) -> list[dict]:
    return [_item_row(r) for r in q("SELECT * FROM items WHERE state IS NULL ORDER BY added LIMIT ?",
                                  (-1 if limit is None else limit,))]


def learned_today() -> int:
    day = srs.today()
    return sum(1 for r in q("SELECT state FROM items WHERE state IS NOT NULL")
               if json.loads(r["state"]).get("learned") == day)


def record(key: str, mistakes: int, peeked: bool, hinted: bool) -> dict | None:
    it = get_item(key)
    if not it:
        return None
    g = srs.grade(mistakes, peeked, hinted)
    state = srs.learn(g) if it["state"] is None else srs.review(it["state"], g)
    tx("UPDATE items SET state=? WHERE key=?", (json.dumps(state), key))
    tx("INSERT INTO log VALUES(?,?,?,?,?)", (srs.today(), key, g, mistakes, time.time()))
    return {"grade": g, "state": state}


def stats(drill: str = "context") -> dict:
    """首页统计。纯单词模式不练整句，复习、新词、全部这几个数也不算整句，和点进去练的个数对得上；
    wordbook 是整个生词本的词数。今天练了几次、14 天记录、今天学了几个新词（每日新词名额）两种练法共用"""
    all_items = [_item_row(r) for r in q("SELECT * FROM items")]
    items = [i for i in all_items if i["kind"] != "sentence"] if drill == "word" else all_items
    day = srs.today()
    learned = [i for i in items if i["state"]]
    return {
        "drill": drill,
        "wordbook": len(all_items),
        "items": len(items),
        "new": len(items) - len(learned),
        "due": sum(1 for i in learned if i["state"]["due"] <= day),
        "mastered": sum(1 for i in learned if i["state"]["s"] >= srs.MASTERED_DAYS),
        "known": q("SELECT COUNT(*) n FROM known")[0]["n"],
        "today": q("SELECT COUNT(*) n FROM log WHERE day=?", (day,))[0]["n"],
        "learnedToday": learned_today(),
        "history": history(14),
        "dailyNew": load_config()["study"]["daily_new"],
    }


def history(days: int = 14) -> list[dict]:
    """最近 days 天每天练了多少次（今天在最后）"""
    today = srs.today()
    counts = {r["day"]: r["n"] for r in q("SELECT day, COUNT(*) n FROM log WHERE day >= ? GROUP BY day",
                                         (srs.add_days(today, -(days - 1)),))}
    return [{"day": d, "n": counts.get(d, 0)} for d in (srs.add_days(today, -i) for i in range(days - 1, -1, -1))]


# ---------- 学习记录导出 / 导入（和手机网页版同一种格式：chuanting-backup/1） ----------

def export_backup() -> dict:
    items = []
    for it in list_items():
        items.append({
            "key": it["key"], "kind": it["kind"], "translation": it["translation"], "phonetic": it["phonetic"],
            "tags": it["tags"], "level": it["level"], "rank": it["rank"], "added": it["added"], "state": it["state"],
            "examples": [{"sentence": e["sentence"], "surface": e["surface"], "pieces": e["pieces"]} for e in examples_of(it["key"])],
            "contexts": [{"sentence": c["sentence"], "answer": c["answer"], "hint": c["hint"], "note": c["note"],
                          "source": c["source"], "used": c["used"]} for c in contexts_of(it["key"])],
        })
    return {"format": "chuanting-backup/1", "exportedAt": time.strftime("%Y-%m-%dT%H:%M:%S"), "app": "mac", "items": items,
            "known": q("SELECT key, added FROM known"), "log": q("SELECT day, key, grade, mistakes, at FROM log"),
            "groups": list_groups()}


def import_backup(data: dict) -> dict:
    """合并导入：新词加进来；已有的词保留练得更多（reps 多，一样多就看最近一次）的那份进度；例句、语境句、已会、练习记录取并集"""
    if not isinstance(data, dict) or data.get("format") != "chuanting-backup/1":
        raise ValueError("不是川听的学习记录文件")
    added = updated = 0
    # 一个词不能既在生词本里又是“已会”：两边不一样时，后发生的算数（标已会的时间、加进生词本的时间谁晚听谁的）
    known = {r["key"]: r["added"] or 0 for r in q("SELECT key, added FROM known")}
    had = set(known)
    for k in data.get("known", []):
        if k.get("key"):
            known[k["key"]] = max(known.get(k["key"], 0), k.get("added") or time.time())
    in_book = {r["key"]: r["added"] or 0 for r in q("SELECT key, added FROM items")}
    for src in data.get("items", []):
        if src.get("key"):
            in_book[src["key"]] = max(in_book.get(src["key"], 0), src.get("added") or 0)
    known = {k: at for k, at in known.items() if k not in in_book or at >= in_book[k]}
    for src in data.get("items", []):
        key = src.get("key")
        if not key or key in known:
            continue
        it = get_item(key)
        if not it:
            tx("INSERT INTO items(key, kind, translation, phonetic, tags, level, rank, added, state) VALUES(?,?,?,?,?,?,?,?,?)",
               (key, src.get("kind", "word"), src.get("translation", ""), src.get("phonetic", ""),
                json.dumps(src.get("tags", [])), src.get("level"), src.get("rank", 0), src.get("added") or time.time(),
                json.dumps(src["state"]) if src.get("state") else None))
            added += 1
        else:
            def reps(st):
                return st.get("reps", 0) if st else -1
            mine, theirs = it["state"], src.get("state")
            if reps(theirs) > reps(mine) or (reps(theirs) == reps(mine) and (theirs or {}).get("last", "") > (mine or {}).get("last", "")):
                tx("UPDATE items SET state=? WHERE key=?", (json.dumps(theirs), key))
                updated += 1
        for e in src.get("examples", []):
            tx("INSERT OR IGNORE INTO examples(key, doc_id, sentence, surface, pieces) VALUES(?,?,?,?,?)",
               (key, None, e["sentence"], e.get("surface", ""), json.dumps(e["pieces"], ensure_ascii=False) if e.get("pieces") else None))
        have = {c["sentence"] for c in contexts_of(key)}
        for c in src.get("contexts", []):
            if c.get("sentence") and c["sentence"] not in have:
                tx("INSERT INTO contexts(key, sentence, answer, hint, note, source, used, created) VALUES(?,?,?,?,?,?,?,?)",
                   (key, c["sentence"], json.dumps(c.get("answer", []), ensure_ascii=False), c.get("hint", ""), c.get("note", ""),
                    c.get("source", ""), c.get("used", 0), time.time()))
                have.add(c["sentence"])
    for key in had - set(known):
        tx("DELETE FROM known WHERE key=?", (key,))  # 标过已会、后来又加回生词本的
    for key, at in known.items():
        if key not in had:
            tx("INSERT OR IGNORE INTO known VALUES(?,?)", (key, at))
        if key in in_book:
            tx("DELETE FROM items WHERE key=?", (key,))
            tx("DELETE FROM group_items WHERE key=?", (key,))
    seen = {(r["day"], r["key"], r["at"]) for r in q("SELECT day, key, at FROM log")}
    logs = 0
    for l in data.get("log", []):
        if (l.get("day"), l.get("key"), l.get("at")) not in seen:
            tx("INSERT INTO log VALUES(?,?,?,?,?)", (l["day"], l["key"], l["grade"], l.get("mistakes", 0), l["at"]))
            logs += 1
    return {"added": added, "updated": updated, "logs": logs, "groups": import_groups(data.get("groups"))}


def import_groups(groups) -> int:
    """分组合并：先按组号、再按同名找已有的组，成员取并集；不在生词本里或已标为“已会”的词不收。
    旧备份没有 groups 字段，什么也不做；同一个文件导入几次结果都一样。返回新建的组数。"""
    if not isinstance(groups, list):
        return 0
    created = 0
    known = {r["key"] for r in q("SELECT key FROM known")}
    for src in groups:
        if not isinstance(src, dict):
            continue
        try:
            name = clean_group_name(src.get("name"))
        except ValueError:
            continue
        keys = [k for k in src.get("keys") or [] if isinstance(k, str) and k not in known]
        mine = list_groups()
        target = next((g for g in mine if g["id"] == src.get("id")), None) or next((g for g in mine if g["name"] == name), None)
        if target:
            add_to_group(target["id"], keys)
            continue
        try:
            create_group(name, keys, gid=src.get("id"), created=src.get("created") if isinstance(src.get("created"), (int, float)) else None)
            created += 1
        except ValueError:
            break  # 分组数到上限了
    return created
