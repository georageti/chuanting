""".venv/bin/python tests/test_sessions.py — 独立临时词库，不调用 AI 或语音服务。"""
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
from chuanting import server, srs, store


class SessionsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="chuanting-sessions-")
        home = Path(self.tmp.name)
        self.paths = patch.multiple(store, HOME=home, DB_PATH=home / "test.db",
                                    CONFIG_PATH=home / "config.json", _conn=None)
        self.paths.start()
        self.client = TestClient(server.app, base_url="http://127.0.0.1")
        store.save_config({"ai": {"provider": "original"}})

    def tearDown(self):
        self.client.close()
        if store._conn:
            store._conn.close()
        self.paths.stop()
        self.tmp.cleanup()

    def seed(self, n, due=0, future=0, contexts=True):
        keys = [f"term{i:04}" for i in range(n)]
        for i, key in enumerate(keys):
            store.add_items([{"key": key, "kind": "word", "translation": "测试词",
                              "examples": [{"sentence": f"Please practice {key} today.", "surface": key}]}], None)
            if contexts:
                store.add_contexts(key, [{"sentence": f"Please practice {key} today.", "answer": [key]}], "original")
            if i < due + future:
                day = srs.add_days(srs.today(), -2 if i < due else 2)
                store.tx("UPDATE items SET state=? WHERE key=?", (json.dumps(srs.learn(3, day)), key))
        return keys

    def post(self, path, **body):
        r = self.client.post(path, json=body)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def test_all_covers_more_than_old_twenty_and_hundred_caps(self):
        keys = self.seed(237, due=105, future=12)
        plan = self.post("/api/session/plan", mode="all", limit=20)
        self.assertEqual(plan["total"], 237)
        self.assertCountEqual(plan["keys"], keys)
        cards = self.post("/api/session", mode="all", limit=20)["cards"]
        self.assertCountEqual([c["key"] for c in cards], keys)

    def test_review_defaults_to_one_hundred_and_can_include_all_due(self):
        keys = self.seed(180, due=157, future=13)
        default = self.post("/api/session/plan", mode="review")
        self.assertEqual(default["total"], 100)
        for size in (20, 50, 100, 200, 0):
            plan = self.post("/api/session/plan", mode="review", limit=size)
            self.assertEqual(plan["total"], min(size, 157) if size else 157)
            self.assertTrue(set(plan["keys"]) <= set(keys[:157]))

    def test_orders_change_without_losing_or_duplicating_words(self):
        keys = self.seed(137, due=137)
        for mode in ("review", "all"):
            plans = [self.post("/api/session/plan", mode=mode, limit=0)["keys"] for _ in range(3)]
            for plan in plans:
                self.assertCountEqual(plan, keys)
            self.assertGreater(len({tuple(plan) for plan in plans}), 1)

    def test_daily_new_quota_and_future_review_dates_stay_separate(self):
        keys = self.seed(190, due=130, future=20)
        store.save_config({"study": {"daily_new": 7}})
        mix = self.post("/api/session/plan", mode="mix", limit=0)
        self.assertEqual(mix["total"], 137)
        self.assertTrue(set(keys[:130]) <= set(mix["keys"]))
        self.assertFalse(set(keys[130:150]) & set(mix["keys"]))
        learn = self.post("/api/session/plan", mode="learn", limit=0)
        self.assertEqual(learn["total"], 7)
        for key in learn["keys"]:
            store.record(key, 0, False, False)
        self.assertEqual(self.post("/api/session/plan", mode="learn", limit=0)["total"], 0)
        self.assertEqual(self.post("/api/session/plan", mode="all")["total"], 190)

    def test_large_groups_empty_selection_and_duplicate_keys(self):
        keys = self.seed(203)
        plan = self.post("/api/session/plan", mode="all", keys=keys + keys[:5])
        self.assertCountEqual(plan["keys"], keys)
        self.assertEqual(plan["total"], 203)
        self.assertEqual(self.post("/api/session/plan", keys=[])["total"], 0)
        self.assertEqual(self.post("/api/session", keys=[])["cards"], [])

    def test_higher_daily_quotas_and_unlimited_after_learning_today(self):
        keys = self.seed(260)
        for key in keys[:55]:
            store.record(key, 0, False, False)
        for daily, expected in ((50, 0), (100, 45), (200, 145), (0, 205)):
            self.post("/api/settings", study={"daily_new": daily})
            stats = self.client.get("/api/stats").json()
            self.assertEqual(stats["dailyNew"], daily)
            self.assertEqual(stats["learnedToday"], 55)
            plan = self.post("/api/session/plan", mode="learn", limit=0)
            self.assertEqual(plan["total"], expected)
            self.assertTrue(set(plan["keys"]) <= set(keys[55:]))
        # 不限每日量时，每轮 100 仍只出 100；保存的不限值在重新读取后保留。
        self.assertEqual(self.post("/api/session/plan", mode="learn", limit=100)["total"], 100)
        self.assertEqual(store.load_config()["study"]["daily_new"], 0)

    def test_unlimited_daily_new_respects_mixed_session_capacity(self):
        self.seed(250, due=30, future=20)
        self.post("/api/settings", study={"daily_new": 0})
        for size, expected in ((20, 20), (100, 100), (200, 200), (0, 230)):
            plan = self.post("/api/session/plan", mode="mix", limit=size)
            self.assertEqual(plan["total"], expected)
        self.assertEqual(self.post("/api/session/plan", mode="review", limit=0)["total"], 30)

    def test_invalid_daily_quota_does_not_change_saved_settings(self):
        self.post("/api/settings", study={"daily_new": 200})
        for value in (-1, 1001, True, "unlimited", None, 2.5):
            response = self.client.post("/api/settings", json={"study": {"daily_new": value}})
            self.assertEqual(response.status_code, 400)
            self.assertEqual(store.load_config()["study"]["daily_new"], 200)

    def test_batch_walk_covers_snapshot_once_despite_srs_changes(self):
        keys = self.seed(143, due=120)
        plan = self.post("/api/session/plan", mode="all")
        seen = []
        for offset in range(0, len(keys), 20):
            chunk = plan["keys"][offset:offset + 20]
            batch = self.post("/api/session", keys=chunk, ordered=True)
            self.assertEqual([c["key"] for c in batch["cards"]], chunk)
            self.assertEqual(batch["skipped"], [])
            for card in batch["cards"]:
                self.post("/api/review", key=card["key"], ctxId=card["ctxId"], mistakes=0)
                seen.append(card["key"])
        self.assertEqual(seen, plan["keys"])
        self.assertCountEqual(seen, keys)
        self.assertEqual(store.q("SELECT COUNT(*) n FROM log")[0]["n"], 143)

    def test_planning_does_not_generate_or_change_study_data(self):
        self.seed(133, due=110, contexts=False)
        before = store.q("SELECT key, state FROM items ORDER BY key")
        with patch.object(server, "ensure_contexts", side_effect=AssertionError("planning must not generate")):
            self.post("/api/session/plan", mode="all")
        self.assertEqual(before, store.q("SELECT key, state FROM items ORDER BY key"))
        self.assertEqual(store.q("SELECT * FROM contexts"), [])
        self.assertEqual(store.q("SELECT * FROM log"), [])

    def test_missing_and_invalid_contexts_are_accounted_for(self):
        keys = self.seed(4)
        store.remove_item(keys[0])
        store.delete_contexts(keys[1])
        store.tx("DELETE FROM examples WHERE key=?", (keys[1],))
        store.delete_contexts(keys[2])
        store.add_contexts(keys[2], [{"sentence": "Invalid sentence.", "answer": [keys[2]]}], "original")
        batch = self.post("/api/session", keys=keys, ordered=True)
        self.assertEqual(batch["skipped"], keys[:2])
        self.assertEqual([c["key"] for c in batch["cards"]], keys[2:])
        self.assertTrue(batch["warnings"])

    def test_bad_first_context_does_not_hide_valid_later_context(self):
        key = self.seed(1, contexts=False)[0]
        store.add_contexts(key, [{"sentence": "Invalid sentence.", "answer": [key]},
                                 {"sentence": f"Use {key} today.", "answer": [key]}], "original")
        batch = self.post("/api/session", keys=[key])
        self.assertEqual(batch["cards"][0]["sentence"], f"Use {key} today.")
        self.assertEqual(batch["skipped"], [])

    def test_existing_config_gains_default_without_overwriting_preferences(self):
        store.CONFIG_PATH.write_text(json.dumps({"study": {"daily_new": 7, "read_mode": "full"}}))
        before = store.CONFIG_PATH.read_bytes()
        cfg = self.client.get("/api/settings").json()
        self.assertEqual(cfg["study"]["session_size"], 100)
        self.assertEqual(store.CONFIG_PATH.read_bytes(), before)
        cfg = self.post("/api/settings", study={"session_size": 0})
        self.assertEqual(cfg["study"]["daily_new"], 7)
        self.assertEqual(cfg["study"]["read_mode"], "full")
        self.assertEqual(store.load_config()["study"]["session_size"], 0)

    def test_validation_does_not_save_bad_session_sizes(self):
        for value in (-1, 1001, True, "all", None, 1.5):
            for path, body in (("/api/settings", {"study": {"session_size": value}}),
                               ("/api/session/plan", {"limit": value})):
                self.assertEqual(self.client.post(path, json=body).status_code, 400)
        self.assertEqual(store.load_config()["study"]["session_size"], 100)
        self.assertEqual(self.client.post("/api/session/plan", json={"keys": "wrong"}).status_code, 400)

    def test_export_retains_explicit_pack_limit(self):
        self.seed(90)
        self.assertEqual(len(server.pick_items("all", 2)), 2)


    # ---------- 纯单词模式（drill=word） ----------

    def seed_mixed(self):
        """前 6 个是整句，后面是单词和带占位符的词组；整句先加，所以“学新词”按加入顺序会先排到整句"""
        sentences = [f"Sentence number {i} is here." for i in range(6)]
        for key in sentences:
            store.add_items([{"key": key, "kind": "sentence", "translation": "整句"}], None)
        store.add_items([{"key": "abandon", "kind": "word", "translation": "本文：放弃；vt. 抛弃, 放弃"},
                         {"key": "levy", "kind": "word", "translation": "本文：征收"},
                         {"key": "look forward to sth", "kind": "phrase", "translation": "期待"},
                         {"key": "play sth down", "kind": "phrase", "translation": "对…轻描淡写"}], None)
        return sentences

    def test_word_drill_drops_sentences_before_truncating(self):
        sentences = self.seed_mixed()
        # “全部过一遍”不受每轮词数限制，练完全部 4 个单词和词组
        for mode, total in (("learn", 3), ("mix", 3), ("all", 4)):
            plan = self.post("/api/session/plan", mode=mode, limit=3, drill="word")
            self.assertEqual(plan["total"], total, mode)
            self.assertEqual(plan["drill"], "word")
            self.assertFalse(set(plan["keys"]) & set(sentences), mode)
        # 语境句模式照旧：先排到的是整句
        plan = self.post("/api/session/plan", mode="learn", limit=3)
        self.assertTrue(set(plan["keys"]) <= set(sentences))
        self.assertEqual(plan["drill"], "context")
        # 指定词条时也去掉整句
        plan = self.post("/api/session/plan", keys=sentences[:2] + ["levy"], drill="word")
        self.assertEqual(plan["keys"], ["levy"])

    def test_stats_follow_drill(self):
        """首页统计跟练法走：纯单词模式不算整句，和点进去练的个数对得上"""
        self.seed_mixed()
        ctx = self.client.get("/api/stats").json()
        word = self.client.get("/api/stats", params={"drill": "word"}).json()
        self.assertEqual((ctx["drill"], ctx["items"], ctx["new"], ctx["wordbook"]), ("context", 10, 10, 10))
        self.assertEqual((word["drill"], word["items"], word["new"], word["wordbook"]), ("word", 4, 4, 10))
        self.assertEqual(word["items"], self.post("/api/session/plan", mode="all", drill="word")["total"])
        self.assertEqual(self.client.get("/api/stats", params={"drill": "sentence"}).status_code, 400)

    def test_word_drill_cards_skip_ai_and_review_without_context(self):
        self.seed_mixed()
        with patch.object(server, "ensure_contexts", side_effect=AssertionError("纯单词模式不该生成语境句")):
            res = self.post("/api/session", keys=["abandon", "levy", "look forward to sth"], ordered=True, drill="word")
        cards = {c["key"]: c for c in res["cards"]}
        self.assertEqual(res["skipped"], [])
        self.assertEqual(cards["abandon"]["meaning"], "放弃")  # 有本文意思的用本文意思，只去掉“本文：”
        self.assertEqual(cards["levy"]["meaning"], "征收")          # 没有词典释义时用语境释义
        self.assertEqual(cards["look forward to sth"]["spoken_key"], "look forward to something")
        for c in cards.values():
            self.assertIsNone(c["ctxId"])
            self.assertEqual(c["drill"], "word")
            self.assertEqual(c["answer"], [c["key"]])
        self.assertEqual(store.contexts_of("abandon"), [])
        review = self.post("/api/review", key="abandon", ctxId=None, mistakes=0, peeked=False, hinted=True)
        self.assertEqual(review["grade"], srs.HARD)
        self.assertEqual(self.client.post("/api/session/plan", json={"drill": "sentence"}).status_code, 400)

    def test_items_direct_fills_from_dictionary_and_skips_bad_keys(self):
        """挑战里没拼出来的词直接加进生词本：词典里有的补全音标和等级，没有的用挑战带来的释义"""
        r = self.post("/api/items/direct", items=[
            {"key": "abandon", "meaning": "放弃"}, {"key": "look forward to", "meaning": "期待"},
            {"key": "zzqxw", "meaning": "挑战里的意思"}, {"key": "<b>"}, {"key": "x" * 90}, "bad"])
        self.assertEqual(r["added"], 3)
        self.assertEqual(r["keys"], ["abandon", "look forward to", "zzqxw"])
        abandon = store.get_item("abandon")
        self.assertTrue(abandon["phonetic"])
        self.assertTrue(abandon["level"])
        self.assertEqual(abandon["kind"], "word")
        self.assertEqual(store.get_item("look forward to")["kind"], "phrase")
        self.assertEqual(store.get_item("zzqxw")["translation"], "挑战里的意思")
        self.assertEqual(self.post("/api/items/direct", items=[{"key": "abandon"}])["added"], 0, "已经有的不重复加")
        res = self.post("/api/session", keys=["zzqxw"], ordered=True, drill="word")
        self.assertEqual(res["cards"][0]["key"], "zzqxw", "加进来的词能用纯单词模式练")

    # ---------- 我的分组 ----------

    def test_groups_crud_and_cleanup(self):
        keys = self.seed(5)
        g = self.post("/api/groups", name="  第一   组 ", keys=[keys[0], keys[1], "not-in-book", keys[0]])
        self.assertRegex(g["id"], r"^g_[a-z0-9]{12}$")
        self.assertEqual(g["name"], "第一 组")
        self.assertEqual(g["keys"], [keys[0], keys[1]])
        self.assertEqual(self.client.post("/api/groups", json={"name": "   "}).status_code, 400)
        self.assertEqual(self.client.patch(f"/api/groups/{g['id']}", json={"name": "新名字"}).json()["name"], "新名字")
        g = self.post(f"/api/groups/{g['id']}/items", add=[keys[2]], remove=[keys[0]])
        self.assertEqual(g["keys"], [keys[1], keys[2]])
        # 删词、标为已会，都从分组里拿掉
        self.client.delete(f"/api/item?key={keys[1]}")
        self.post("/api/known", key=keys[2], on=True)
        self.assertEqual(self.client.get("/api/groups").json()[0]["keys"], [])
        self.assertEqual(self.client.delete(f"/api/groups/{g['id']}").json(), {"ok": True})
        self.assertEqual(self.client.get("/api/groups").json(), [])
        self.assertEqual(self.client.delete("/api/groups/g_missing").status_code, 404)
        self.assertEqual(len(store.list_items()), 3, "删分组不删词")

    def test_delete_many_and_undo(self):
        keys = self.seed(5)
        a = self.post("/api/groups", name="甲", keys=keys[:4])
        b = self.post("/api/groups", name="乙", keys=[keys[2]])
        self.post("/api/review", key=keys[1], mistakes=0)
        before = self.client.get("/api/items").json()
        r = self.post("/api/items/delete", keys=[keys[1], keys[2], keys[1], "not-in-book"])
        self.assertEqual(r["removed"], 2)
        self.assertEqual({i["key"] for i in self.client.get("/api/items").json()}, {keys[0], keys[3], keys[4]})
        self.assertEqual([g["keys"] for g in self.client.get("/api/groups").json()], [[keys[0], keys[3]], []])
        self.assertEqual(self.post("/api/items/restore", undo=r["undo"]), {"restored": 2})
        self.assertEqual(self.client.get("/api/items").json(), before, "进度、加入时间、语境句数都和删之前一样")
        self.assertEqual(self.client.get("/api/groups").json(), [a, b], "回到原来的分组和位置")
        self.assertEqual(self.client.post("/api/items/restore", json={"undo": r["undo"]}).status_code, 404, "只能撤销一次")
        self.assertEqual(self.client.post("/api/items/delete", json={"keys": "abc"}).status_code, 400)

        # 连词一起删掉一个分组再撤销：先放回词，再用原来的组号建回来
        self.client.delete(f"/api/groups/{a['id']}")
        r = self.post("/api/items/delete", keys=a["keys"])
        self.post("/api/items/restore", undo=r["undo"])
        self.assertEqual(self.post("/api/groups", **a), a)
        self.assertEqual(self.client.get("/api/groups").json(), [a, b])
        self.assertEqual(self.client.get("/api/items").json(), before)

    def test_backup_groups_merge_by_id_then_name_and_is_idempotent(self):
        keys = self.seed(4)
        mine = self.post("/api/groups", name="共用", keys=[keys[0]])
        backup = self.client.get("/api/export/backup").json()
        self.assertEqual(backup["groups"][0]["keys"], [keys[0]])
        incoming = {**backup, "groups": [
            {"id": mine["id"], "name": "改过名", "keys": [keys[1], "ghost"]},       # 同组号：合并成员，不改名
            {"id": "g_fromphone001", "name": "共用", "keys": [keys[2]]},           # 不同组号同名：并进同名组
            {"id": "g_fromphone002", "name": "手机组", "keys": [keys[3], keys[3]]},  # 新组：保留组号
            {"id": "bad id", "name": "", "keys": [keys[0]]},                        # 没名字：跳过
        ], "known": backup["known"] + [{"key": keys[3], "added": time.time() + 60}]}
        r = self.post("/api/import/backup", **incoming)
        self.assertEqual(r["groups"], 1)
        groups = {g["name"]: g for g in self.client.get("/api/groups").json()}
        self.assertEqual(set(groups), {"共用", "手机组"})
        self.assertEqual(groups["共用"]["keys"], [keys[0], keys[1], keys[2]])
        self.assertEqual(groups["手机组"]["id"], "g_fromphone002")
        self.assertEqual(groups["手机组"]["keys"], [], "已标为已会的词不收进分组")
        again = self.post("/api/import/backup", **incoming)
        self.assertEqual(again["groups"], 0)
        self.assertEqual(self.client.get("/api/groups").json(), list(groups.values()))
        # 旧文件没有 groups 字段照样能导入
        old = {k: v for k, v in backup.items() if k != "groups"}
        self.assertEqual(self.post("/api/import/backup", **old)["groups"], 0)

    def test_wordbook_export_carries_group_names(self):
        keys = self.seed(3)
        self.post("/api/groups", name="甲", keys=[keys[0], keys[1]])
        self.post("/api/groups", name="乙", keys=[keys[1]])
        wb = json.loads(self.client.get("/api/export/wordbook").content)
        by_word = {e["word"]: e["groups"] for e in wb["entries"]}
        self.assertEqual(by_word[keys[0]], ["甲"])
        self.assertEqual(sorted(by_word[keys[1]]), ["乙", "甲"])
        self.assertEqual(by_word[keys[2]], [])
        self.assertCountEqual(wb["groupNames"], ["甲", "乙"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
