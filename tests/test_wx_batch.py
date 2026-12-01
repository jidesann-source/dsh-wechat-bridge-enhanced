# -*- coding: utf-8 -*-
r"""wx_batch 的纯逻辑测试：分组 / 拼正文 / 排发送计划。

跑法：
  $py = "$env:USERPROFILE\.dsh\wechat-bridge-runtime\python\python.exe"
  & $py "...\wechat-bridge-tests\test_wx_batch.py"
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
BRIDGE = os.path.abspath(os.path.join(HERE, "..", "bridge"))
sys.path.insert(0, BRIDGE)

from wx_batch import split_by_owner, batch_text, hint_for, plan_packages, strip_silence, image_paths_for, clean_text, translate_at_names, parse_room_ext, build_name_map, merge_room_names, prune_room_names, name_map_from_table, at_names, resolve_takeover, chat_target_matches, validate_image_file, match_popout_window, should_defer_for_user, is_placeholder_chat_title, pick_chat_title  # noqa: E402
from wx_batch import (batch_pacing, recent_stats, backoff_after, backoff_active,  # noqa: E402
                     backoff_label, pacing_summary, TIER_FIXED, TIER_NORMAL,
                     TIER_SLOW, TIER_FLOOD, TIER_HOT, TIER_COOLDOWN, TIER_MENTION,
                     BACKOFF_STREAK, BACKOFF_IDLE_RESET_SEC,
                     HOT_WINDOW_SEC, HOT_COOLDOWN_STREAK)
from wx_window import (draft_has_content, draft_has_content_ignoring_image,  # noqa: E402
                       should_defer_focus_action)

T0 = 1795930000
ROW_MASTER = {"t": T0, "谁": "主人A", "文": "把驱动装上", "at": False, "sid": "wxid_master"}
ROW_MASTER_IMG = {"t": T0 + 5, "谁": "主人A", "文": "", "at": False, "sid": "wxid_master"}
ROW_CAT = {"t": T0 + 10, "谁": "群友甲", "文": "你主人又使唤你", "at": False, "sid": "wxid_cat"}
ROW_CAT_AT = {"t": T0 + 20, "谁": "群友甲", "文": "@小鲸鱼 你说呢", "at": True, "sid": "wxid_cat"}


def is_master(sid, name):
    return sid == "wxid_master"


def test_split_pure_master():
    a, b = split_by_owner([ROW_MASTER, ROW_MASTER_IMG], is_master)
    assert a == [ROW_MASTER, ROW_MASTER_IMG] and b == []


def test_split_mixed():
    a, b = split_by_owner([ROW_MASTER, ROW_CAT], is_master)
    assert a == [ROW_MASTER] and b == [ROW_CAT]


def test_plan_pure_outsider_one_package():
    pk = plan_packages([ROW_CAT], is_master)
    assert len(pk) == 1 and pk[0]["owner"] is False and pk[0]["at_me"] is False


def test_plan_pure_master_one_package():
    pk = plan_packages([ROW_MASTER], is_master)
    assert len(pk) == 1 and pk[0]["owner"] is True


def test_plan_mixed_without_mention_one_owner_package():
    pk = plan_packages([ROW_MASTER, ROW_CAT], is_master)
    assert len(pk) == 1
    assert pk[0]["owner"] is True and pk[0]["rows"] == [ROW_MASTER]


def test_plan_mixed_with_outsider_mention_two_packages():
    pk = plan_packages([ROW_MASTER, ROW_CAT_AT], is_master)
    assert [p["owner"] for p in pk] == [True, False]
    assert pk[1]["at_me"] is True and pk[1]["rows"] == [ROW_CAT_AT]


def test_plan_mixed_with_master_mention_single_at_package():
    master_at = dict(ROW_MASTER, at=True)
    pk = plan_packages([master_at, ROW_CAT], is_master)
    assert len(pk) == 1 and pk[0]["at_me"] is True


def test_plan_empty():
    assert plan_packages([], is_master) == []


def test_batch_text_format():
    import time
    text = batch_text("示例群A", [ROW_MASTER], "（hint）")
    stamp = time.strftime("%H:%M", time.localtime(T0))
    assert text == "（「示例群A」刚才在聊：\n[%s] 主人A：把驱动装上\n）\n（hint）" % stamp


def test_batch_text_empty_body():
    text = batch_text("示例群A", [ROW_MASTER_IMG], "（hint）")
    assert "主人A：（图）" in text


def test_hint_for_mention_wins():
    pkg = {"rows": [ROW_CAT_AT], "owner": False, "at_me": True}
    assert hint_for(pkg, True) == "（有人点你名了，必须回。）"


def test_hint_for_mixed_owner():
    pkg = {"rows": [ROW_MASTER], "owner": True, "at_me": False}
    assert hint_for(pkg, True) == "（主人在这批里说了话；这几句是他说的。）"


def test_hint_for_plain():
    pkg = {"rows": [ROW_CAT], "owner": False, "at_me": False}
    assert hint_for(pkg, False).startswith("（这一小段攒着一起给你看的。")


def test_silence_only_marker():
    assert strip_silence("[不回]") == ("", True)


def test_silence_bracket_variant():
    assert strip_silence("（不回）") == ("", True)


def test_silence_plain_word():
    assert strip_silence("不回") == ("", True)


def test_silence_marker_then_text():
    assert strip_silence("[不回] 不过这句我得说：别动 C 盘") == ("不过这句我得说：别动 C 盘", False)


def test_silence_marker_inside_text():
    assert strip_silence("这句我不太懂 [不回]") == ("这句我不太懂", False)


def test_silence_normal_text():
    assert strip_silence("正常的一句话") == ("正常的一句话", False)


# ---------- 发送前会话二次核对（防发错群） ----------

def test_chat_target_exact():
    assert chat_target_matches("示例群A", "示例群A") == (True, "精确匹配")
    assert chat_target_matches(" 示例群A ", "示例群A") == (True, "精确匹配")


def test_chat_target_strips_member_count():
    for actual in ("示例群A (12)", "示例群A(12)", "示例群A（12）",
                   "示例群A （12） "):
        assert chat_target_matches(actual, "示例群A") == (True, "精确匹配")


def test_chat_target_aliases_exact():
    # chat 是 wxid，当前输入框给的是显示名
    assert chat_target_matches("主人A", "wxid_demo_master", ["主人A", "主人"]) == (True, "精确匹配")
    # aliases 传单个字符串也认，不能按字符拆开
    assert chat_target_matches("主人A", "wxid_demo_master", "主人A") == (True, "精确匹配")


def test_chat_target_truncated_prefix():
    assert chat_target_matches("示例群A...", "示例群A") == (True, "截断前缀匹配")
    assert chat_target_matches("示例群A…", "示例群A") == (True, "截断前缀匹配")
    # 别名也能接上被截断的群名
    assert chat_target_matches("示例测试群...", "demo0000@chatroom", ["示例测试群聊"]) == (True, "截断前缀匹配")


def test_chat_target_truncated_prefix_must_be_4_chars():
    ok, why = chat_target_matches("截断...", "示例群A")
    assert ok is False and "会话不匹配" in why


def test_chat_target_wrong_group_blocks():
    ok, why = chat_target_matches("另一个群 (8)", "示例群A", ["示例群A"])
    assert ok is False
    assert why == "会话不匹配: 实际「另一个群 (8)」!= 目标「示例群A」"


def test_chat_target_empty_is_uncertain():
    assert chat_target_matches("", "示例群A") == (None, "读不到当前会话名")
    assert chat_target_matches("   ", "示例群A") == (None, "读不到当前会话名")
    assert chat_target_matches("(12)", "示例群A") == (None, "读不到当前会话名")


def test_chat_target_exact_placeholder_name_wins_over_filter():
    # 真实联系人/群名就叫「输入」「搜索」时，精确目标必须优先返回 True
    assert chat_target_matches("输入", "输入") == (True, "精确匹配")
    assert chat_target_matches("搜索", "搜索") == (True, "精确匹配")
    assert chat_target_matches("输入", "wxid_demo", ["输入"]) == (True, "精确匹配")
    # 不匹配任何目标/别名时，占位词仍按「读不到」处理
    assert chat_target_matches("输入", "示例群A") == (None, "读不到当前会话名")


def test_chat_title_placeholder_filter():
    # 微信 4.2 主窗输入框 / 搜索框的 Name 是控件占位词，不能当会话标题。
    for placeholder in ("", "   ", "输入", "输入...", "搜索", "搜索…",
                        "按住鼠标 语音输入文字", "长按鼠标 语音输入"):
        assert is_placeholder_chat_title(placeholder) is True
    for real in ("示例群A", "主人A", "示例群A (12)"):
        assert is_placeholder_chat_title(real) is False
    # 输入框 Name 尾巴先剥掉，再判断是否占位词。
    assert is_placeholder_chat_title("示例群A按住鼠标 语音输入文字") is False
    assert pick_chat_title(["输入", "搜索", "示例群A", "另一个群"]) == "示例群A"
    assert pick_chat_title(["输入", "搜索"]) == ""
    # 防发错群：占位词按「读不到」处理，不再误报成另一个会话而硬拦截。
    assert chat_target_matches("输入", "示例群A") == (None, "读不到当前会话名")
    assert chat_target_matches("搜索", "示例群A") == (None, "读不到当前会话名")


def test_validate_image_file_ok_missing_empty():
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        good = os.path.join(d, "good.png")
        with open(good, "wb") as f:
            f.write(b"not really a png, but non-empty")
        assert validate_image_file(good) == (True, "ok")
        assert validate_image_file("")[0] is False
        assert validate_image_file(os.path.join(d, "nope.png"))[0] is False
        empty = os.path.join(d, "empty.png")
        open(empty, "wb").close()
        ok, why = validate_image_file(empty)
        assert ok is False and "空文件" in why
        assert validate_image_file(d)[0] is False


def test_rotating_log_appends_not_truncates():
    import logging
    import tempfile
    import wechat_bridge

    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "bridge.log")
        with open(p, "w", encoding="utf-8") as f:
            f.write("旧现场不能丢\n")
        lg = logging.getLogger("test_rotating_log_appends_not_truncates")
        lg.handlers = []
        lg.propagate = False
        lg.setLevel(logging.INFO)
        h = wechat_bridge.make_rotating_handler(p, max_bytes=1024 * 1024, backup_count=3)
        lg.addHandler(h)
        try:
            lg.info("新现场")
        finally:
            h.close()
            lg.handlers = []
        content = open(p, encoding="utf-8").read()
        assert "旧现场不能丢" in content and "新现场" in content


def test_rotating_log_rotates_and_keeps_backups():
    import logging
    import tempfile
    import wechat_bridge

    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "bridge.log")
        lg = logging.getLogger("test_rotating_log_rotates_and_keeps_backups")
        lg.handlers = []
        lg.propagate = False
        lg.setLevel(logging.INFO)
        h = wechat_bridge.make_rotating_handler(p, max_bytes=512, backup_count=3)
        lg.addHandler(h)
        try:
            for i in range(80):
                lg.info("第%02d行 %s" % (i, "x" * 40))
        finally:
            h.close()
            lg.handlers = []

        names = os.listdir(d)
        assert os.path.exists(p)
        assert any(n.startswith("bridge.log.") for n in names)
        backups = [n for n in names if n.startswith("bridge.log.")]
        assert len(backups) <= 3
        # 中文能正常写进 UTF-8 日志
        assert any("第" in open(os.path.join(d, n), encoding="utf-8").read()
                   for n in names if n.startswith("bridge.log"))


def test_images_follow_sender():
    master = dict(ROW_MASTER, 图=[])
    outsider = dict(ROW_CAT, 图=["cat.jpg"])
    assert image_paths_for([master]) == []
    assert image_paths_for([outsider]) == ["cat.jpg"]


def test_images_limit_and_flatten():
    rows = [dict(ROW_CAT, 图=["a.jpg", "b.jpg"]), dict(ROW_CAT, 图=["c.jpg", "d.jpg"])]
    assert image_paths_for(rows) == ["a.jpg", "b.jpg", "c.jpg"]


def test_clean_keeps_at_name():
    assert clean_text("@小鲸鱼\u2005 你好") == "@小鲸鱼 你好"


def test_clean_keeps_other_at_name():
    assert clean_text("@群名片乙\u2005") == "@群名片乙"


def test_clean_strips_sender_wxid_prefix():
    assert clean_text("wxid_demo_peer01: 下雨了") == "下雨了"


def test_clean_collapses_whitespace():
    assert clean_text("  a   b\t c ") == "a b c"


def test_translate_at_basic():
    mp = {"群名片乙": "群友乙"}
    assert translate_at_names("@群名片乙 下雨了", mp) == "@群友乙 下雨了"


def test_translate_at_keeps_unknown():
    mp = {"群名片乙": "群友乙"}
    assert translate_at_names("@小鲸鱼 你好", mp) == "@小鲸鱼 你好"


def test_translate_at_longest_first():
    mp = {"猫": "Cat", "群友甲": "CatBro"}
    assert translate_at_names("@群友甲 在吗", mp) == "@CatBro 在吗"


def test_translate_at_multiple_and_punctuation():
    mp = {"群名片乙": "群友乙", "群名片丙": "昵称丙"}
    assert translate_at_names("@群名片乙，@群名片丙。", mp) == "@群友乙，@昵称丙。"


def test_parse_room_ext():
    def v(n):
        out = b""
        while True:
            x = n & 0x7f
            n >>= 7
            out += bytes([x | (0x80 if n else 0)])
            if not n:
                return out
    def entry(wxid, name):
        wx = wxid.encode()
        nm = name.encode()
        inner = b"\x0a" + v(len(wx)) + wx
        if nm:
            inner += b"\x12" + v(len(nm)) + nm
        inner += b"\x18\x01"
        return b"\x0a" + v(len(inner)) + inner
    buf = entry("wxid_a", "群名片乙") + entry("wxid_b", "")
    assert parse_room_ext(buf) == [("wxid_a", "群名片乙"), ("wxid_b", "")]


def test_build_name_map_basic():
    pairs = [("wxid_a", "群名片乙"), ("wxid_b", "群名片丙")]
    personal = {"wxid_a": "群友乙", "wxid_b": "昵称丙"}
    assert build_name_map(pairs, personal) == {"群名片乙": "群友乙", "群名片丙": "昵称丙"}


def test_build_name_map_same_person_twice():
    # 群主在成员表里出现两次：同 wxid 重复，仍应映射
    pairs = [("wxid_o", "我是示例主"), ("wxid_o", "我是示例主")]
    personal = {"wxid_o": "主人A"}
    assert build_name_map(pairs, personal) == {"我是示例主": "主人A"}


def test_build_name_map_skips_ambiguous_and_empty():
    pairs = [("wxid_a", "同名"), ("wxid_b", "同名"), ("wxid_c", ""), ("wxid_d", "群友乙")]
    personal = {"wxid_a": "A", "wxid_b": "B", "wxid_c": "C", "wxid_d": "群友乙"}
    assert build_name_map(pairs, personal) == {}


def test_build_name_map_skips_collision_with_other_nickname():
    pairs = [("wxid_a", "昵称丙"), ("wxid_b", "群名片丙")]
    personal = {"wxid_a": "甲", "wxid_b": "昵称丙"}
    assert build_name_map(pairs, personal) == {}

def test_merge_room_names_learns_and_keeps():
    now = 1000.0
    entries = merge_room_names({}, [("wxid_a", "群名片乙")], {"wxid_a": "群友乙"}, now)
    assert entries["wxid_a"]["群名片"] == "群名片乙"
    assert entries["wxid_a"]["昵称"] == "群友乙"
    # 第二次没读到这个人（缓存抽风）→ 表里仍然留着
    entries = merge_room_names(entries, [("wxid_b", "群名片丙")], {"wxid_b": "昵称丙"}, now + 60)
    assert entries["wxid_a"]["群名片"] == "群名片乙"
    assert entries["wxid_b"]["群名片"] == "群名片丙"


def test_merge_room_names_rename_overwrites():
    now = 1000.0
    entries = merge_room_names({}, [("wxid_a", "旧名")], {"wxid_a": "群友乙"}, now)
    entries = merge_room_names(entries, [("wxid_a", "新名")], {"wxid_a": "群友乙"}, now + 60)
    assert entries["wxid_a"]["群名片"] == "新名"
    assert name_map_from_table(entries) == {"新名": "群友乙"}


def test_prune_room_names_drops_stale():
    now = 10 * 86400
    entries = {"old": {"群名片": "a", "昵称": "A", "见过": 0},
               "new": {"群名片": "b", "昵称": "B", "见过": now - 60}}
    kept = prune_room_names(entries, now, ttl_sec=7 * 86400)
    assert set(kept) == {"new"}


def test_name_map_from_table_rules():
    entries = {
        "wxid_a": {"群名片": "群名片乙", "昵称": "群友乙"},
        "wxid_b": {"群名片": "同名", "昵称": "B"},
        "wxid_c": {"群名片": "同名", "昵称": "C"},
        "wxid_d": {"群名片": "群友甲", "昵称": "群友甲"},
        "wxid_e": {"群名片": "", "昵称": "E"},
    }
    assert name_map_from_table(entries) == {"群名片乙": "群友乙"}


def test_at_names_finds_mentions():
    assert at_names("@群名片乙 你好 @小鲸鱼") == ["群名片乙", "小鲸鱼"]
    assert at_names("没有 at 的话") == []

def test_takeover_needs_two_sights():
    now = 1000.0
    table = {"wxid_old": {"群名片": "我是示例主", "昵称": "主人A", "见过": now}}
    pairs = [("wxid_new", "我是示例主")]
    table, pend = resolve_takeover(table, pairs, {}, now)
    assert table["wxid_old"]["群名片"] == "我是示例主"      # 第一次：先不动
    assert pend["我是示例主"]["次数"] == 1
    table, pend = resolve_takeover(table, pairs, pend, now + 60)
    assert table["wxid_old"]["群名片"] == ""                # 第二次：清掉旧归属
    assert table["wxid_old"]["昵称"] == "主人A"
    assert "我是示例主" not in pend


def test_takeover_ignored_when_ambiguous():
    now = 1000.0
    table = {"wxid_old": {"群名片": "同名", "昵称": "旧", "见过": now}}
    pairs = [("wxid_a", "同名"), ("wxid_b", "同名")]
    table, pend = resolve_takeover(table, pairs, {"同名": {"wxid": "wxid_a", "次数": 1}}, now)
    assert table["wxid_old"]["群名片"] == "同名"
    assert "同名" not in pend


def test_takeover_no_conflict_keeps_table():
    now = 1000.0
    table = {"wxid_a": {"群名片": "群名片乙", "昵称": "群友乙", "见过": now}}
    pairs = [("wxid_a", "群名片乙")]
    table2, pend2 = resolve_takeover(table, pairs, {}, now)
    assert table2 == table and pend2 == {}


# ---------- 批量节奏自适应（2026-11-30）----------

BASE_MIN, BASE_SILENCE, BASE_MAX = 30.0, 7.0, 90.0


def _rows(n, at=False, t=T0, sid="wxid_a"):
    return [{"t": t, "谁": "某人", "文": "话", "at": bool(at and i == 0), "sid": sid}
            for i in range(n)]


def _recent(n, now=T0, step=1.0, senders=1):
    return [{"t": now - i * step, "sid": "s%d" % (i % senders)} for i in range(n)]


def _p(rows=None, now=T0, recent=None, idle=0.0, last_spoke=0.0, streak=0,
       adaptive=True, base=(BASE_MIN, BASE_SILENCE, BASE_MAX),
       consecutive_replies=0, jitter=0.0):
    return batch_pacing(
        _rows(3) if rows is None else rows, now, base[0], base[1], base[2],
        recent=recent, idle=idle, last_spoke_at=last_spoke,
        backoff_streak=streak, adaptive=adaptive,
        consecutive_replies=consecutive_replies, jitter=jitter)


def test_recent_stats_empty():
    st = recent_stats([], T0)
    assert st == {"count": 0, "senders": 0, "high": False, "flood": False}


def test_recent_stats_window_boundary():
    now = T0
    # 8 条里 1 条正好在 60.1 秒前：只剩 7 条，不算刷屏
    r = [{"t": now - 60.1, "sid": "a"}] + [{"t": now - i, "sid": "a"} for i in range(7)]
    assert recent_stats(r, now)["count"] == 7
    assert recent_stats(r, now)["flood"] is False
    # 挪到正好 60 秒：算 8 条，刷屏
    r[0]["t"] = now - 60
    st = recent_stats(r, now)
    assert st["count"] == 8 and st["flood"] is True


def test_recent_stats_three_people_flood():
    st = recent_stats(_recent(6, senders=3), T0)
    assert st["senders"] == 3 and st["high"] is True and st["flood"] is True


def test_recent_stats_three_people_not_all_high():
    now = T0
    r = [{"t": now - 1, "sid": "a"}, {"t": now - 2, "sid": "a"},
         {"t": now - 3, "sid": "b"}, {"t": now - 4, "sid": "b"},
         {"t": now - 5, "sid": "c"}]
    st = recent_stats(r, now)
    assert st["senders"] == 3 and st["high"] is False and st["flood"] is False


def test_pacing_fixed_when_adaptive_off():
    p = _p(_rows(8), recent=_recent(8), idle=100, streak=5, adaptive=False)
    assert p["tier"] == TIER_FIXED
    assert (p["min"], p["silence"], p["max"]) == (30.0, 7.0, 90.0)
    assert p["backoff"] is False and p["backoff_reset"] is False


def test_pacing_mention_fast_path():
    p = _p(_rows(3, at=True), recent=_recent(8), idle=0, streak=5)
    assert p["tier"] == TIER_MENTION
    assert (p["min"], p["silence"], p["max"]) == (0.0, 5.0, 90.0)
    assert p["backoff"] is False and p["backoff_reset"] is True


def test_pacing_mention_beats_flood_and_hot():
    p = _p(_rows(3, at=True), recent=_recent(8), last_spoke=T0 - 10, idle=100, streak=2)
    assert p["tier"] == TIER_MENTION


def test_pacing_normal_uses_base():
    p = _p(_rows(3), idle=100)
    assert p["tier"] == TIER_NORMAL
    assert (p["min"], p["silence"], p["max"]) == (30.0, 7.0, 90.0)
    assert p["backoff"] is False


def test_pacing_slow_one_or_two_rows():
    p = _p(_rows(2), now=T0 + 7, idle=7)
    assert p["tier"] == TIER_SLOW
    assert (p["min"], p["silence"], p["max"]) == (22.0, 7.0, 90.0)
    p = _p(_rows(1), now=T0 + 7, idle=7)
    assert p["tier"] == TIER_SLOW and p["min"] == 22.0


def test_pacing_slow_requires_idle():
    p = _p(_rows(2), now=T0 + 6.9, idle=6.9)
    assert p["tier"] == TIER_NORMAL and p["min"] == 30.0


def test_pacing_three_rows_normal_even_if_quiet():
    p = _p(_rows(3), now=T0 + 100, idle=100)
    assert p["tier"] == TIER_NORMAL and p["min"] == 30.0


def test_pacing_slow_does_not_lengthen_small_base():
    p = _p(_rows(2), now=T0 + 7, idle=7, base=(10.0, 7.0, 90.0))
    assert p["tier"] == TIER_SLOW and p["min"] == 10.0


def test_pacing_flood_by_count():
    p = _p(_rows(3), recent=_recent(8), idle=100)
    assert p["tier"] == TIER_FLOOD
    assert (p["min"], p["silence"], p["max"]) == (30.0, 12.0, 150.0)


def test_pacing_seven_messages_not_flood():
    p = _p(_rows(3), recent=_recent(7), idle=100)
    assert p["tier"] == TIER_NORMAL


def test_pacing_flood_by_three_people():
    p = _p(_rows(3), recent=_recent(6, senders=3), idle=100)
    assert p["tier"] == TIER_FLOOD and "高频对线" in p["reason"]


def test_pacing_flood_beats_hot():
    p = _p(_rows(3), recent=_recent(8), last_spoke=T0 - 10, idle=100)
    assert p["tier"] == TIER_FLOOD and p["min"] == 30.0


def test_pacing_hot_window():
    now = T0 + 100
    p = _p(_rows(3, t=now - 1), now=now, recent=_recent(3, now=now),
           idle=40, last_spoke=now - 10)
    assert p["tier"] == TIER_HOT
    assert (p["min"], p["silence"], p["max"]) == (14.0, 7.0, 90.0)


def test_pacing_hot_window_boundary():
    now = T0 + 100
    p = _p(_rows(3, t=now - 1), now=now, recent=_recent(3, now=now),
           idle=40, last_spoke=now - HOT_WINDOW_SEC)
    assert p["tier"] == TIER_HOT
    p = _p(_rows(3, t=now - 1), now=now, recent=_recent(3, now=now),
           idle=40, last_spoke=now - (HOT_WINDOW_SEC + 0.1))
    assert p["tier"] == TIER_NORMAL


def test_pacing_cooldown_breaks_hot_loop():
    now = T0 + 100
    p = _p(_rows(1, t=now - 1), now=now, recent=_recent(1, now=now),
           idle=10, last_spoke=now - 10, consecutive_replies=HOT_COOLDOWN_STREAK)
    assert p["tier"] == TIER_COOLDOWN and p["cooldown"] is True
    assert p["min"] == 42.0
    p_at = _p(_rows(1, t=now - 1, at=True), now=now, recent=_recent(1, now=now),
              idle=0, last_spoke=now - 10, consecutive_replies=5)
    assert p_at["tier"] == TIER_MENTION and p_at["min"] == 0.0
    p_old = _p(_rows(3, t=now - 1), now=now, recent=_recent(3, now=now),
               idle=40, last_spoke=now - 200, consecutive_replies=5)
    assert p_old["tier"] == TIER_NORMAL


def test_pacing_jitter_varies_window_and_respects_fixed():
    p_pos = _p(_rows(3), idle=100, jitter=0.25)
    p_neg = _p(_rows(3), idle=100, jitter=-0.25)
    assert p_pos["min"] == 37.5 and p_neg["min"] == 22.5
    p_fix = _p(_rows(3), idle=100, adaptive=False, jitter=0.25)
    assert p_fix["min"] == 30.0 and p_fix["silence"] == 7.0


def test_pacing_hot_requires_message_after_speaking():
    now = T0 + 100
    p = _p(_rows(3, t=now - 20), now=now, recent=_recent(3, now=now),
           idle=20, last_spoke=now - 10)
    assert p["tier"] == TIER_NORMAL


def test_pacing_backoff_multiplies_min_and_caps():
    p = _p(_rows(3), idle=100, streak=2)
    assert p["backoff"] is True and p["min"] == 45.0
    p = _p(_rows(3), idle=100, streak=2, base=(80.0, 7.0, 90.0))
    assert p["min"] == 90.0


def test_pacing_backoff_below_threshold():
    p = _p(_rows(3), idle=100, streak=1)
    assert p["backoff"] is False and p["min"] == 30.0


def test_pacing_backoff_on_slow():
    p = _p(_rows(2), now=T0 + 7, idle=7, streak=2)
    assert p["tier"] == TIER_SLOW and p["min"] == 33.0


def test_pacing_backoff_on_hot():
    now = T0 + 100
    p = _p(_rows(3, t=now - 1), now=now, recent=_recent(3, now=now),
           idle=40, last_spoke=now - 10, streak=2)
    assert p["tier"] == TIER_HOT and p["min"] == 21.0


def test_pacing_backoff_on_flood():
    p = _p(_rows(3), recent=_recent(8), idle=100, streak=2)
    assert p["tier"] == TIER_FLOOD
    assert (p["min"], p["silence"], p["max"]) == (45.0, 12.0, 150.0)


def test_pacing_backoff_reset_on_mention():
    p = _p(_rows(3, at=True), idle=0, streak=5)
    assert p["backoff"] is False and p["backoff_reset"] is True
    assert p["min"] == 0.0


def test_backoff_after_counts_and_resets():
    assert backoff_after(0, "不回") == 1
    assert backoff_after(1, "不回") == 2
    assert backoff_after(2, "发言") == 0
    assert backoff_after(2, "点名") == 0
    assert backoff_after(2, "") == 2
    assert backoff_after(2, "不回", idle_sec=BACKOFF_IDLE_RESET_SEC) == 0
    assert backoff_after(2, "不回", idle_sec=BACKOFF_IDLE_RESET_SEC - 1) == 3


def test_backoff_after_caps():
    assert backoff_after(999, "不回") == 999


def test_backoff_active_and_label():
    assert backoff_active(1) is False
    assert backoff_active(BACKOFF_STREAK) is True
    assert backoff_label(0) == "无"
    assert backoff_label(1) == "连续1批[不回]（未生效）"
    assert backoff_label(2) == "连续2批[不回]（生效）"


def test_pacing_summary_contains_all_numbers():
    s = pacing_summary(_p(_rows(3), idle=100))
    assert "档位=常态" in s and "退避=无" in s
    assert "最短 30.0 秒" in s and "静默 7.0 秒" in s and "最长 90.0 秒" in s
    s = pacing_summary(_p(_rows(3), idle=100, streak=2))
    assert "退避=连续2批[不回]（生效）" in s and "最短 45.0 秒" in s


# ---------- 独立聊天子窗匹配 / 用户活跃避让（2026-11-30） ----------

def _win(hwnd=1, cls="mmui::ChatSingleWindow", title="", aid="ChatSingleWindow",
         input_name=""):
    return {"hwnd": hwnd, "class_name": cls, "title": title,
            "automation_id": aid, "input_name": input_name}


def test_match_popout_automation_id_exact_wins_and_skips_main():
    # 主窗即使 AutomationId 撞车也必须排除；子窗按 AutomationId 精确命中
    main = _win(1, "mmui::MainWindow", "微信", "ChatSingleWindow123", "群名")
    child = _win(2, title="另一个群", aid="ChatSingleWindow123", input_name="输入")
    hit, why = match_popout_window([main, child], "群名", "123")
    assert hit is child and why == "AutomationId精确匹配"


def test_match_popout_automation_id_needs_target_id():
    # chat_id 空着时不能拿 "ChatSingleWindow" 空后缀去精确匹配
    w = _win(2, title="别的群", aid="ChatSingleWindow", input_name="输入")
    assert match_popout_window([w], "示例群A", "") == (None, "未找到匹配独立子窗")


def test_match_popout_title_exact_and_truncated():
    w = _win(2, title="示例群A (12)", aid="", input_name="输入")
    hit, why = match_popout_window([w], "示例群A")
    assert hit is w and why == "精确匹配"
    w2 = _win(3, title="示例群A...", aid="", input_name="输入")
    hit2, why2 = match_popout_window([w2], "示例群A")
    assert hit2 is w2 and why2 == "截断前缀匹配"


def test_match_popout_input_name_match():
    w = _win(2, title="窗口标题不是群名", aid="", input_name="示例群A")
    hit, why = match_popout_window([w], "示例群A")
    assert hit is w and why == "精确匹配"


def test_match_popout_alias_match():
    w = _win(2, title="主人A", aid="", input_name="输入")
    hit, why = match_popout_window([w], "wxid_demo_master", aliases=["主人A", "主人"])
    assert hit is w and why == "精确匹配"


def test_match_popout_excludes_main_window_only():
    main = _win(1, "mmui::MainWindow", "示例群A", "ChatSingleWindow123", "示例群A")
    assert match_popout_window([main], "示例群A", "123") == (None, "未找到匹配独立子窗")


def test_match_popout_requires_single_chat_class_or_aid():
    # 普通 Qt 窗口即使标题一样也不算独立聊天窗
    other = _win(2, "Qt51514QWindowIcon", "示例群A", "", "示例群A")
    assert match_popout_window([other], "示例群A") == (None, "未找到匹配独立子窗")
    # 类名不是独立窗，但 AutomationId 是 ChatSingleWindow 前缀：认
    by_aid = _win(3, "Qt51514QWindowIcon", "示例群A", "ChatSingleWindowabc", "输入")
    hit, why = match_popout_window([by_aid], "示例群A")
    assert hit is by_aid and why == "精确匹配"


def test_match_popout_no_hit_and_empty_inputs():
    w = _win(2, title="别的群", input_name="别的群")
    assert match_popout_window([w], "示例群A") == (None, "未找到匹配独立子窗")
    assert match_popout_window([], "示例群A") == (None, "未找到匹配独立子窗")
    assert match_popout_window(None, "示例群A") == (None, "未找到匹配独立子窗")
    # 坏数据不崩
    assert match_popout_window([None, {}, "x"], "示例群A") == (None, "未找到匹配独立子窗")


def test_should_defer_for_user_threshold_boundary():
    assert should_defer_for_user(1499, 0) is True
    assert should_defer_for_user(1500, 0) is False
    assert should_defer_for_user(2000, 0) is False


def test_should_defer_for_user_max_wait_boundary():
    assert should_defer_for_user(0, 4.99) is True
    assert should_defer_for_user(0, 5.0) is False
    assert should_defer_for_user(0, 0, max_wait_sec=0) is False


def test_should_defer_for_user_custom_threshold():
    assert should_defer_for_user(399, 0, threshold_ms=400) is True
    assert should_defer_for_user(400, 0, threshold_ms=400) is False


def test_parse_host_version_enhanced_suffix():
    import wechat_bridge

    # 旧实现 split(".")[:3] 会在 enhanced 段抛异常并回落 (1,1,0)，把新宿主当老宿主
    assert wechat_bridge._parse_version_tuple("1.4.0-enhanced.2") == (1, 4, 0)
    assert wechat_bridge._parse_version_tuple("2.0") == (2, 0, 0)
    assert wechat_bridge._parse_version_tuple("1.2.0") == (1, 2, 0)
    assert wechat_bridge._parse_version_tuple("") == (1, 1, 0)
    assert wechat_bridge._parse_version_tuple(None) == (1, 1, 0)
    assert wechat_bridge._parse_version_tuple("坏版本") == (1, 1, 0)


def test_readback_match_short_word_does_not_swallow_long_reply():
    import wechat_bridge as wb

    # 库里只有「好」不能把「好呀…」判成已发
    assert wb._回读同文("好", "好呀，我晚上八点到") is False
    assert wb._回读同文("好", "好") is True
    # 长句去空白后严格前缀（落库折行/截断）才认
    assert wb._回读同文(
        "今晚八点老地方见，不见不散",
        "今晚八点老地方见，不见不散啊") is True
    assert wb._回读同文(
        "今晚八点老地方见，不见不散啊",
        "今晚八点老地方见，不见不散") is True
    assert wb._回读同文("今晚八点老地方见，不见不散", "今晚八点") is False
    # 换行/空白规整后完全相等
    assert wb._回读同文("第一段\n\n第二段", "第一段 第二段") is True


def test_image_placeholder_only_is_not_draft():
    # 微信粘贴图片后输入框就是纯 U+FFFC 占位符，旧逻辑会误判成「主人补字」拦下回车
    assert draft_has_content("\uFFFC") is True
    assert draft_has_content_ignoring_image("\uFFFC") is False
    assert draft_has_content_ignoring_image("\u200b\uFFFC \ufeff") is False
    assert draft_has_content_ignoring_image("\uFFFC\uFFFC") is False
    assert draft_has_content_ignoring_image(None) is False
    assert draft_has_content_ignoring_image("") is False
    assert draft_has_content_ignoring_image("   ") is False


def test_image_placeholder_with_real_text_still_blocks():
    # 主人真在图上补了字，必须继续拦截，绝不把主人的字和图片一起发出去
    assert draft_has_content_ignoring_image("哈\uFFFC") is True
    assert draft_has_content_ignoring_image("\uFFFC哈") is True
    assert draft_has_content_ignoring_image("  \uFFFC \n 补一句") is True
    # placeholder 词照旧忽略，不算草稿
    assert draft_has_content_ignoring_image("输入消息") is False


def test_focus_guard_ignores_own_paste_idle_reset():
    # 后台独立子窗刚执行 Ctrl+V：系统 idle 被桥自己重置到 ~850ms，
    # 不能因 fg_is_target=False 就误判成「主人在 875ms 内键鼠活动」。
    assert should_defer_focus_action(
        False, 850, False, typing_threshold_ms=4000,
        since_local_key_ms=860)[0] is False
    # 子窗在前台时旧的自身发送宽限照旧生效
    assert should_defer_focus_action(
        False, 500, True, typing_threshold_ms=4000,
        since_self_send_ms=1000)[0] is False
    # 没有本地按键记录时仍按原逻辑延后
    assert should_defer_focus_action(
        False, 875, False, typing_threshold_ms=4000)[0] is True


def test_focus_guard_still_blocks_new_user_input_after_key():
    # 主人在 Ctrl+V 之后又敲了键：idle 明显小于按键时刻 → 严格延后
    assert should_defer_focus_action(
        False, 200, False, typing_threshold_ms=4000,
        since_local_key_ms=900)[0] is True
    # 输入法正在组合同样严格延后
    assert should_defer_focus_action(
        True, 850, False, typing_threshold_ms=4000,
        since_local_key_ms=860)[0] is True
    # 按键早已超出 2500ms 宽限，不再豁免
    assert should_defer_focus_action(
        False, 3000, False, typing_threshold_ms=4000,
        since_local_key_ms=3000)[0] is True
    # idle 远大于按键时刻，说明这次「本地按键」并没有重置 idle（陈旧标记）→ 延后
    assert should_defer_focus_action(
        False, 3000, False, typing_threshold_ms=4000,
        since_local_key_ms=100)[0] is True


if __name__ == "__main__":
    import traceback
    fails = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("PASS", name)
            except Exception:
                fails += 1
                print("FAIL", name)
                traceback.print_exc()
    print("----", "all pass" if not fails else "%d failed" % fails)
    sys.exit(1 if fails else 0)