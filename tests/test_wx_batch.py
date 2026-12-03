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

from wx_batch import split_by_owner, batch_text, hint_for, plan_packages, strip_silence, image_paths_for, clean_text, translate_at_names, parse_room_ext, build_name_map, merge_room_names, prune_room_names, name_map_from_table, at_names, resolve_takeover, chat_target_matches, validate_image_file, match_popout_window, should_defer_for_user, is_placeholder_chat_title, pick_chat_title, resolve_mention_aliases, build_self_names  # noqa: E402
from wx_batch import (batch_pacing, recent_stats, backoff_after, backoff_active,  # noqa: E402
                     backoff_label, pacing_summary, TIER_FIXED, TIER_NORMAL,
                     TIER_SLOW, TIER_FLOOD, TIER_HOT, TIER_COOLDOWN, TIER_MENTION,
                     BACKOFF_STREAK, BACKOFF_IDLE_RESET_SEC,
                     HOT_WINDOW_SEC, HOT_COOLDOWN_STREAK,
                     STREAK_MUTE_LIMIT, STREAK_MUTE_SEC, should_mute_streak,
                     HINT_PLAIN, resolve_streak_policy,
                     STREAK_TIER_FIXED, STREAK_TIER_FLOOD, STREAK_TIER_SLOW,
                     STREAK_TIER_NORMAL)
from wx_batch import (MUTE_BUFFER_MAX_ROWS, MUTE_BUFFER_TTL_SEC,  # noqa: E402
                      append_mute_buffer, pop_mute_buffer, format_mute_recap)
from wx_window import (draft_has_content, draft_has_content_ignoring_image,  # noqa: E402
                       should_defer_focus_action, is_virtual_display_monitor,
                       pick_parking_monitor, pick_physical_monitor,
                       compute_park_rect, rect_in_monitor,
                       is_rect_on_virtual_display,
                       rect_within_virtual_desktop, should_park_window)
import wx_window  # noqa: E402

T0 = 1795930000
ROW_MASTER = {"t": T0, "谁": "主人A", "文": "把驱动装上", "at": False, "sid": "wxid_master"}
ROW_MASTER_IMG = {"t": T0 + 5, "谁": "主人A", "文": "", "at": False, "sid": "wxid_master"}
ROW_CAT = {"t": T0 + 10, "谁": "群友甲", "文": "你主人又使唤你", "at": False, "sid": "wxid_cat"}
ROW_CAT_AT = {"t": T0 + 20, "谁": "群友甲", "文": "@小鲸鱼 你说呢", "at": True, "sid": "wxid_cat"}


def is_master(sid, name):
    return sid == "wxid_master"


def test_resolve_mention_aliases_merges_config_and_cli():
    assert resolve_mention_aliases(
        ["小助手", " 旺财 ", "小助手"], ["老板", "旺财"]) == ["小助手", "旺财", "老板"]
    assert resolve_mention_aliases("小助手, 旺财，老板\n小助手") == ["小助手", "旺财", "老板"]
    assert resolve_mention_aliases(None, "") == []
    assert resolve_mention_aliases("", ["  ", "老板", "老板"]) == ["老板"]


def test_build_self_names_dedup_and_no_hardcoded_product_name():
    assert build_self_names(["小助手", "小助手"], "本机昵称", "本机昵称") == [
        "小助手", "本机昵称", "自己"]
    assert build_self_names([], "", "") == ["自己"]
    assert build_self_names(None, "  ", None) == ["自己"]
    names = build_self_names(["小助手"], "昵称", "备注")
    assert "小鲸鱼" not in names
    assert "大肥鱼" not in names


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


def test_hint_plain_allows_several_messages():
    assert "最多一句" not in HINT_PLAIN
    assert "短说或连发几句都行" in HINT_PLAIN
    assert "别写长篇大论" in HINT_PLAIN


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


ROW_PLAIN = {"t": T0 + 30, "谁": "群友甲", "文": "接着聊", "at": False, "sid": "wxid_cat"}


def test_streak_mute_below_limit():
    muted, reason = should_mute_streak(
        STREAK_MUTE_LIMIT - 1, T0 + 60, T0 + 100, [ROW_PLAIN], is_master)
    assert muted is False and reason == ""


def test_streak_mute_hits_at_limit_without_mention():
    muted, reason = should_mute_streak(
        STREAK_MUTE_LIMIT, T0 + 60, T0 + 100, [ROW_PLAIN], is_master)
    assert (muted, reason) == (True, "streak_mute")


def test_streak_mute_released_by_at_me():
    muted, reason = should_mute_streak(
        STREAK_MUTE_LIMIT + 1, T0 + 60, T0 + 100, [ROW_CAT_AT], is_master)
    assert (muted, reason) == (False, "at_me")


def test_streak_mute_released_by_master():
    muted, reason = should_mute_streak(
        STREAK_MUTE_LIMIT + 1, T0 + 60, T0 + 100, [ROW_MASTER], is_master)
    assert (muted, reason) == (False, "master")


def test_streak_mute_released_after_cooldown():
    # 距上次发言刚好满 600 秒 → 冷却期满放行
    muted, reason = should_mute_streak(
        STREAK_MUTE_LIMIT, T0 + 100 - STREAK_MUTE_SEC, T0 + 100,
        [ROW_PLAIN], is_master)
    assert (muted, reason) == (False, "expired")


def test_resolve_streak_policy_adaptive_tiers():
    slow = resolve_streak_policy({"count": 2, "senders": 2, "flood": False})
    assert slow == {"tier": STREAK_TIER_SLOW, "limit": 6,
                    "cool_sec": 180.0, "cooldown_streak": 4}
    normal = resolve_streak_policy({"count": 5, "senders": 2, "flood": False})
    assert normal == {"tier": STREAK_TIER_NORMAL, "limit": 5,
                      "cool_sec": 300.0, "cooldown_streak": 3}
    flood = resolve_streak_policy({"count": 9, "senders": 1, "flood": True})
    assert flood == {"tier": STREAK_TIER_FLOOD, "limit": 3,
                     "cool_sec": 480.0, "cooldown_streak": 2}


def test_resolve_streak_policy_fixed_and_zero_disables_mute():
    fixed = resolve_streak_policy(
        {"count": 99, "senders": 9, "flood": True},
        adaptive=False, fixed_limit=4, fixed_cool_sec=90)
    assert fixed == {"tier": STREAK_TIER_FIXED, "limit": 4,
                     "cool_sec": 90.0, "cooldown_streak": 3}
    zero = resolve_streak_policy(
        {"flood": True}, adaptive=False, fixed_limit=0, fixed_cool_sec=0)
    assert zero == {"tier": STREAK_TIER_FIXED, "limit": 0,
                    "cool_sec": 0.0, "cooldown_streak": 2}


def test_should_mute_streak_custom_limit_and_cool_sec():
    now = T0 + 100
    rows = [ROW_PLAIN]
    assert should_mute_streak(
        4, now - 10, now, rows, is_master, limit=5, cool_sec=90) == (False, "")
    assert should_mute_streak(
        5, now - 100, now, rows, is_master, limit=5, cool_sec=90) == (False, "expired")
    assert should_mute_streak(
        5, now - 10, now, rows, is_master, limit=5, cool_sec=200) == (True, "streak_mute")


def test_should_mute_streak_limit_zero_never_mutes():
    now = T0 + 100
    assert should_mute_streak(
        999, now - 10, now, [ROW_PLAIN], is_master, limit=0, cool_sec=0) == (False, "")
    assert should_mute_streak(
        999, 0, now, [ROW_PLAIN], is_master, limit=-3, cool_sec=600) == (False, "")


def test_batch_pacing_custom_cooldown_streak():
    now = T0 + 100
    rows = _rows(1, t=now - 1)
    p_hot = batch_pacing(
        rows, now, BASE_MIN, BASE_SILENCE, BASE_MAX, idle=10,
        last_spoke_at=now - 10, consecutive_replies=3, cooldown_streak=5)
    assert p_hot["tier"] == TIER_HOT and p_hot["cooldown"] is False
    p_cd = batch_pacing(
        rows, now, BASE_MIN, BASE_SILENCE, BASE_MAX, idle=10,
        last_spoke_at=now - 10, consecutive_replies=3, cooldown_streak=3)
    assert p_cd["tier"] == TIER_COOLDOWN and p_cd["cooldown"] is True
    p_default = batch_pacing(
        rows, now, BASE_MIN, BASE_SILENCE, BASE_MAX, idle=10,
        last_spoke_at=now - 10, consecutive_replies=HOT_COOLDOWN_STREAK)
    assert p_default["tier"] == TIER_COOLDOWN


# ---------- 熔断静默积压缓冲（方案 A，2026-12-02）----------

def test_append_mute_buffer_strips_media_at_sid_to_light_summary():
    now = T0 + 100
    buf = append_mute_buffer(None, [
        {"t": now - 5, "谁": "猫哥", "文": "  看这个  ", "at": True,
         "sid": "wxid_cat", "图": ["a.png"], "图型": "图片",
         "表情引用": [{"handle": "h1", "path": "a.png"}]},
        {"t": now - 3, "谁": "", "文": "", "图": ["b.png"]},
    ], now)
    assert buf["dropped"] == 0
    rows = buf["rows"]
    assert len(rows) == 2
    assert rows[0] == {"t": now - 5, "谁": "猫哥", "文": "看这个"}
    assert set(rows[0]) == {"t", "谁", "文"}     # at/sid/图/图型/表情引用 全部剥离
    assert rows[1]["谁"] == "某人" and rows[1]["文"] == "（图）"
    assert MUTE_BUFFER_MAX_ROWS >= 1 and MUTE_BUFFER_TTL_SEC > 0


def test_append_mute_buffer_truncates_to_latest_and_accumulates_dropped():
    now = T0 + 1000
    # 新行按时间递增传入；t 用 now-i，文保留唯一标记
    old = [{"t": now - i, "谁": "甲", "文": "旧%d" % i} for i in range(4)]
    b1 = append_mute_buffer(None, old, now, max_rows=3)
    assert [r["文"] for r in b1["rows"]] == ["旧1", "旧2", "旧3"]
    assert b1["dropped"] == 1
    fresh = [{"t": now + 1, "谁": "乙", "文": "新1"},
             {"t": now + 2, "谁": "乙", "文": "新2"}]
    b2 = append_mute_buffer(b1, fresh, now + 2, max_rows=3)
    assert [r["文"] for r in b2["rows"]] == ["旧3", "新1", "新2"]
    assert b2["dropped"] == 3
    # 原 buf 不被原地修改
    assert [r["文"] for r in b1["rows"]] == ["旧1", "旧2", "旧3"]


def test_mute_buffer_ttl_expires_single_row_and_zeroes_dropped_when_all_gone():
    now = T0 + 5000
    stale_t = now - MUTE_BUFFER_TTL_SEC - 10
    # 单条过长：旧行清掉，保留新行，dropped 保留（尚有有效行）
    buf = {"rows": [{"t": stale_t, "谁": "甲", "文": "过期"}], "dropped": 4}
    kept = append_mute_buffer(buf, [], now)
    assert kept["rows"] == [] and kept["dropped"] == 0
    # 一旧一新：只清旧的，dropped 保留
    mixed = {"rows": [{"t": stale_t, "谁": "甲", "文": "过期"},
                      {"t": now - 1, "谁": "乙", "文": "有效"}], "dropped": 4}
    out = append_mute_buffer(mixed, [], now)
    assert [r["文"] for r in out["rows"]] == ["有效"] and out["dropped"] == 4
    # 全部过期：dropped 归零，pop 返回空
    expired = {"rows": [{"t": stale_t, "谁": "甲", "文": "过期"}], "dropped": 5}
    assert append_mute_buffer(expired, [], now) == {"rows": [], "dropped": 0}
    assert pop_mute_buffer(expired, now) == ([], 0)
    assert pop_mute_buffer(None, now) == ([], 0)


def test_format_mute_recap_with_and_without_dropped_and_empty():
    import time
    stamp = time.strftime("%H:%M", time.localtime(T0))
    rows = [{"t": T0, "谁": "猫哥", "文": "在吗"},
            {"t": 0, "谁": "", "文": ""}]
    text = format_mute_recap(rows)
    assert text == (
        "（以下为刚才连聊熔断静默期间错过的群聊记录（共 2 条），仅作背景参考：\n"
        "[%s] 猫哥：在吗\n[??:??] 某人：（图）\n）" % stamp)
    with_drop = format_mute_recap([rows[0]], dropped=3)
    assert "共 1 条，已省略更早 3 条" in with_drop
    assert with_drop.endswith("[%s] 猫哥：在吗\n）" % stamp)
    assert format_mute_recap([], dropped=9) == ""


# ---------- 虚拟屏优先自动泊车（纯逻辑） ----------

def _mon(device_name, adapter_name="", monitor_name="", device_id="",
         is_primary=False, monitor_rect=(0, 0, 1920, 1080),
         work_rect=(0, 0, 1920, 1040)):
    return {
        "device_name": device_name,
        "adapter_name": adapter_name,
        "monitor_name": monitor_name,
        "device_id": device_id,
        "is_primary": is_primary,
        "monitor_rect": monitor_rect,
        "work_rect": work_rect,
    }


def test_is_virtual_display_monitor():
    physical_nv = _mon(r"\\.\DISPLAY1", "NVIDIA GeForce RTX 4090",
                       "Generic PnP Monitor", r"MONITOR\DELA1B2")
    physical_amd = _mon(r"\\.\DISPLAY2", "AMD Radeon RX 7900 XTX",
                        "Generic PnP Monitor", r"MONITOR\GSM5B7")
    assert is_virtual_display_monitor(physical_nv) is False
    assert is_virtual_display_monitor(physical_amd) is False
    assert is_virtual_display_monitor(_mon(
        r"\\.\DISPLAY3", "GameViewer Virtual Display Adapter",
        "Virtual Display", r"MONITOR\GAMEVIEWER")) is True
    assert is_virtual_display_monitor(_mon(
        r"\\.\DISPLAY4", "MTT Virtual Display Driver", "MTTVDD",
        r"ROOT\MTTVDD\0000")) is True
    assert is_virtual_display_monitor(_mon(
        r"\\.\DISPLAY5", "Parsec Virtual Display Adapter", "", "")) is True
    assert is_virtual_display_monitor(None) is False


def test_pick_parking_monitor_prefers_virtual_and_single_none():
    primary = _mon(r"\\.\DISPLAY1", "Intel UHD Graphics", is_primary=True)
    physical = _mon(r"\\.\DISPLAY2", "NVIDIA GeForce RTX 4090",
                    monitor_rect=(1920, 0, 3840, 1080),
                    work_rect=(1920, 0, 3840, 1040))
    virtual = _mon(r"\\.\DISPLAY3", "GameViewer Virtual Display Adapter",
                   "Virtual Display", "MONITOR\\GAMEVIEWER",
                   monitor_rect=(3840, 0, 5760, 1080),
                   work_rect=(3840, 0, 5760, 1040))
    assert pick_parking_monitor([primary, physical, virtual]) is virtual
    assert pick_parking_monitor([primary, physical]) is physical
    assert pick_parking_monitor([primary]) is None
    assert pick_parking_monitor([]) is None
    # work_rect 宽高为 0 的副屏不参与泊车
    broken = _mon(r"\\.\DISPLAY4", "Virtual Display",
                  monitor_rect=(5760, 0, 7680, 1080),
                  work_rect=(5760, 0, 5760, 1080))
    assert pick_parking_monitor([primary, broken]) is None


def test_compute_park_rect_main_and_popout_slots():
    work = (100, 50, 2100, 1130)       # 2000 x 1080
    x, y, w, h = compute_park_rect(work, is_main=True)
    assert (w, h) == (1120, 760)
    assert 100 <= x and 50 <= y and x + w <= 2100 and y + h <= 1130
    assert x >= 100 + 12 and y >= 50 + 12

    current = (300, 200, 1360, 880)    # 1060 x 680
    r0 = compute_park_rect(work, current_rect=current, slot_index=0,
                           is_main=False)
    r1 = compute_park_rect(work, current_rect=current, slot_index=1,
                           is_main=False)
    assert (r0[2], r0[3]) == (1060, 680)
    assert (r1[0], r1[1]) == (r0[0] + 36, r0[1] + 32)
    for x, y, w, h in (r0, r1):
        assert x >= 100 + 12 and y >= 50 + 12
        assert x + w <= 2100 - 12 and y + h <= 1130 - 12

    small = compute_park_rect(work, current_rect=(10, 10, 100, 100),
                              is_main=False)
    assert small[2] >= 420 and small[3] >= 420
    tiny = compute_park_rect((0, 0, 100, 90), current_rect=(0, 0, 900, 900),
                             slot_index=3, is_main=False)
    assert tiny[0] >= 0 and tiny[1] >= 0
    assert tiny[0] + tiny[2] <= 100 and tiny[1] + tiny[3] <= 90


def test_rect_within_virtual_desktop_and_should_park():
    primary = _mon(r"\\.\DISPLAY1", "Intel UHD Graphics", is_primary=True,
                   monitor_rect=(0, 0, 1920, 1080),
                   work_rect=(0, 0, 1920, 1040))
    virtual = _mon(r"\\.\DISPLAY2", "GameViewer Virtual Display Adapter",
                   "Virtual Display", "MONITOR\\GAMEVIEWER",
                   monitor_rect=(1920, 0, 3840, 1080),
                   work_rect=(1920, 0, 3840, 1040))
    monitors = [primary, virtual]
    assert rect_in_monitor((2000, 100, 2800, 700),
                           virtual["monitor_rect"]) is True
    assert rect_in_monitor((100, 100, 900, 700),
                           virtual["monitor_rect"]) is False
    assert rect_within_virtual_desktop((2000, 100, 2800, 700), monitors) is True
    assert rect_within_virtual_desktop((1900, 100, 2100, 700), monitors) is True
    assert rect_within_virtual_desktop((-5000, 100, -4200, 700), monitors) is False
    assert should_park_window(5, 5) is False
    assert should_park_window(5, 6) is True
    assert should_park_window(5, None) is True
    assert should_park_window(5, None, on_physical_user_open=True) is False


def test_pick_physical_monitor_and_is_rect_on_virtual_display():
    primary = _mon(r"\\.\DISPLAY2", "NVIDIA GeForce", is_primary=True,
                   monitor_rect=(0, 0, 2048, 1152),
                   work_rect=(0, 0, 2048, 1104))
    physical = _mon(r"\\.\DISPLAY1", "NVIDIA GeForce", is_primary=False,
                    monitor_rect=(-2560, 0, -853, 1067),
                    work_rect=(-2560, 0, -853, 1019))
    virtual = _mon(r"\\.\DISPLAY20", "Virtual Display Driver",
                   "Generic PnP Monitor", "MONITOR\\MTT1337",
                   monitor_rect=(-4480, -1079, -2560, 1),
                   work_rect=(-4480, -1079, -2560, -47))
    monitors = [virtual, physical, primary]
    assert pick_physical_monitor(monitors) is primary
    assert pick_physical_monitor([virtual, physical]) is physical
    assert pick_physical_monitor([virtual]) is None
    assert is_rect_on_virtual_display((-4468, -1067, -3348, -307), monitors) is True
    assert is_rect_on_virtual_display((100, 100, 1200, 860), monitors) is False
    assert is_rect_on_virtual_display((-2000, 100, -1000, 800), monitors) is False


def test_fix_window_keeps_physical_position_and_recovers_from_virtual():
    import types
    from unittest import mock

    primary = _mon(r"\\.\DISPLAY2", "NVIDIA GeForce", is_primary=True,
                   monitor_rect=(0, 0, 2048, 1152),
                   work_rect=(0, 0, 2048, 1104))
    virtual = _mon(r"\\.\DISPLAY20", "Virtual Display Driver",
                   "Generic PnP Monitor", "MONITOR\\MTT1337",
                   monitor_rect=(-4480, -1079, -2560, 1),
                   work_rect=(-4480, -1079, -2560, -47))
    monitors = [virtual, primary]
    setpos_calls = []

    class FakeWin32Gui:
        visible = True
        iconic = False
        rect = (120, 80, 1120, 800)

        @staticmethod
        def IsWindowVisible(_h):
            return FakeWin32Gui.visible

        @staticmethod
        def IsIconic(_h):
            return FakeWin32Gui.iconic

        @staticmethod
        def GetWindowRect(_h):
            return FakeWin32Gui.rect

        @staticmethod
        def SetWindowPos(h, z, x, y, w, height, flags):
            setpos_calls.append((h, z, x, y, w, height, flags))

        @staticmethod
        def ShowWindow(*_a):
            raise AssertionError("未配固定窗口时不该强显窗口")

    fake_win32con = types.SimpleNamespace(
        SWP_NOACTIVATE=0x0010, SWP_NOZORDER=0x0004, SW_SHOWNOACTIVATE=4)
    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=types.SimpleNamespace(
            GetForegroundWindow=lambda: 999)))

    with mock.patch.dict(sys.modules, {
        "win32gui": FakeWin32Gui,
        "win32con": fake_win32con,
        "ctypes": fake_ctypes,
    }), mock.patch.object(wx_window, "find_main_window", lambda *_a: 777), \
            mock.patch.object(wx_window, "list_active_monitors", lambda: monitors), \
            mock.patch.object(wx_window, "_update_normal_position", lambda *_a: True):
        assert wx_window.fix_window({"副屏常驻": True, "固定窗口": None}) is True
        assert setpos_calls == []
        FakeWin32Gui.iconic = True
        FakeWin32Gui.rect = (-32000, -32000, -31840, -31972)
        assert wx_window.fix_window({"副屏常驻": True}) is True
        assert setpos_calls == []
        FakeWin32Gui.iconic = False
        FakeWin32Gui.rect = (-4468, -1067, -3348, -307)
        assert wx_window.fix_window({"副屏常驻": True}) is True
        assert len(setpos_calls) == 1
        assert setpos_calls[0][2] >= 0 and setpos_calls[0][3] >= 0


def test_restore_window_never_parks_main_to_virtual():
    import types
    from unittest import mock

    class FakeWin32Gui:
        shown = []

        @staticmethod
        def ShowWindow(h, cmd):
            FakeWin32Gui.shown.append((h, cmd))

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=types.SimpleNamespace(
            GetForegroundWindow=lambda: 2002, IsWindow=lambda _h: True)))

    def _forbid_park(*_a, **_k):
        raise AssertionError("主窗 restore_window 不该调用 park_window_to_monitor")

    with mock.patch.dict(sys.modules, {
        "ctypes": fake_ctypes,
        "win32gui": FakeWin32Gui,
    }), mock.patch.object(wx_window, "park_window_to_monitor", _forbid_park), \
            mock.patch.object(wx_window, "sink_window", lambda *_a, **_k: True), \
            mock.patch.object(wx_window, "window_belongs_to_wechat", lambda _h: False):
        wx_window.restore_window(
            {"hwnd": 888, "foreground": 321, "visible": True, "iconic": True,
             "was_on_physical_open": False},
            {"副屏常驻": True},
        )
    assert FakeWin32Gui.shown == [(888, 6)]


def test_ensure_gui_main_window_passes_main_hwnd_and_recovers_misbound():
    calls = []

    class FakeGUI:
        def __init__(self, hwnd=None):
            calls.append(("init", hwnd))
            self.main_hwnd = hwnd or 1444668
            self._uia_window_kind = (self.main_hwnd, "main")

        def use_window(self, hwnd):
            calls.append(("use_window", hwnd))
            self.main_hwnd = hwnd
            self._uia_window_kind = (hwnd, "main")
            return True

    gui_box = {"gui": None}
    revealed = []
    parked = []
    quieted = []

    # 1) 初始化必须显式把 find_main_window 找到的主窗 hwnd 传给 WeChatGUI
    gui = wx_window.ensure_gui_main_window(
        gui_box=gui_box,
        gui_cls=FakeGUI,
        cfg={"副屏常驻": True},
        fix_fn=lambda *_a: calls.append(("fix", True)),
        find_main_fn=lambda *_a: 9001,
        quiet_fn=lambda g: quieted.append(g.main_hwnd),
        park_fn=lambda *_a: parked.append(True),
        reveal_fn=lambda h, *_a: revealed.append(h),
    )
    assert gui.main_hwnd == 9001
    assert ("init", 9001) in calls
    assert revealed == [9001]
    assert quieted == [9001]
    assert parked == [True]

    # 2) 一旦缓存对象偏离主窗（如误绑到独立子窗 1444668 / kind='chat'），自动切回主窗
    gui.main_hwnd = 1444668
    gui._uia_window_kind = (1444668, "chat")
    gui2 = wx_window.ensure_gui_main_window(
        gui_box=gui_box,
        gui_cls=FakeGUI,
        cfg={"副屏常驻": True},
        find_main_fn=lambda *_a: 9001,
    )
    assert gui2 is gui
    assert gui2.main_hwnd == 9001
    assert ("use_window", 9001) in calls

    # 3) 若 use_window 失败，则丢弃脏缓存并以主窗 hwnd 重建
    class BrokenUseWindowGUI(FakeGUI):
        def use_window(self, _hwnd):
            return False

    broken = BrokenUseWindowGUI(hwnd=1444668)
    broken._uia_window_kind = (1444668, "chat")
    gui_box["gui"] = broken
    gui3 = wx_window.ensure_gui_main_window(
        gui_box=gui_box,
        gui_cls=FakeGUI,
        cfg={"副屏常驻": True},
        fix_fn=lambda *_a: True,
        find_main_fn=lambda *_a: 9002,
        quiet_fn=lambda g: quieted.append(g.main_hwnd),
        park_fn=lambda *_a: parked.append(True),
        reveal_fn=lambda h, *_a: revealed.append(h),
    )
    assert gui3 is not broken
    assert gui3.main_hwnd == 9002
    assert ("init", 9002) in calls


def test_normalize_popout_rect_for_dpi_and_oversize_clamp():
    import types
    from unittest import mock

    # 125% / 150% 物理屏尺寸折算回 100% 虚拟屏，并钳位异常巨宽
    r_125 = wx_window.normalize_popout_rect_for_dpi(
        (0, 0, 953, 808), src_dpi=120, dst_dpi=96)
    assert r_125 == (0, 0, 762, 646)
    r_150 = wx_window.normalize_popout_rect_for_dpi(
        (0, 0, 1140, 1020), src_dpi=144, dst_dpi=96)
    assert r_150 == (0, 0, 760, 680)
    r_huge = wx_window.normalize_popout_rect_for_dpi(
        (0, 0, 1844, 1008), src_dpi=96, dst_dpi=96)
    assert r_huge == (0, 0, 1060, 820)

    # 历史遗留 1844x1008 即使已停在虚拟屏工作区内，重泊也会缩回正常上限
    virtual = _mon(r"\\.\DISPLAY20", "Virtual Display Driver",
                   "Generic PnP Monitor", "MONITOR\\MTT1337",
                   monitor_rect=(2560, 1599, 4480, 2679),
                   work_rect=(2560, 1599, 4480, 2631))
    virtual["dpi"] = 96
    setpos_calls = []

    class FakeWin32Gui:
        @staticmethod
        def IsWindow(_h):
            return True

        @staticmethod
        def IsIconic(_h):
            return False

        @staticmethod
        def GetWindowRect(_h):
            return (2572, 1611, 2572 + 1844, 1611 + 1008)

        @staticmethod
        def SetWindowPos(h, z, x, y, w, height, flags):
            setpos_calls.append((h, z, x, y, w, height, flags))

    fake_win32con = types.SimpleNamespace(
        HWND_BOTTOM=1, SWP_NOACTIVATE=0x0010, SWP_NOZORDER=0x0004)
    with mock.patch.dict(sys.modules, {
        "win32gui": FakeWin32Gui,
        "win32con": fake_win32con,
    }), mock.patch.object(wx_window, "_update_normal_position", lambda *_a: True):
        ok = wx_window.park_window_to_monitor(
            555, virtual, cfg={"副屏常驻": True}, is_main=False)
    assert ok is True
    assert len(setpos_calls) == 1
    assert setpos_calls[0][4] == 1060 and setpos_calls[0][5] == 820


def test_park_popout_windows_single_monitor_recovers_offscreen():
    import types
    from unittest import mock

    primary = _mon(r"\\.\DISPLAY1", "NVIDIA GeForce", is_primary=True,
                   monitor_rect=(0, 0, 2560, 1600),
                   work_rect=(0, 0, 2560, 1528))
    rects = {
        101: (3200, 100, 3960, 780),   # 拔外接屏后掉出单屏桌面
        102: (100, 100, 860, 780),     # 已在物理主屏内
    }
    recovered = []
    sunk = []

    class FakeWin32Gui:
        @staticmethod
        def GetWindowRect(h):
            return rects[h]

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=types.SimpleNamespace(
            GetForegroundWindow=lambda: 999)))
    with mock.patch.dict(sys.modules, {
        "ctypes": fake_ctypes,
        "win32gui": FakeWin32Gui,
    }), mock.patch.object(wx_window, "list_active_monitors", lambda: [primary]), \
            mock.patch.object(wx_window, "enum_popout_windows",
                              lambda *_a: [{"hwnd": 101}, {"hwnd": 102}]), \
            mock.patch.object(wx_window, "ensure_window_visible_on_desktop",
                              lambda h, **_k: recovered.append(h) or True), \
            mock.patch.object(wx_window, "sink_window",
                              lambda h, *_a: sunk.append(h) or True):
        cnt = wx_window.park_popout_windows({"副屏常驻": True})
    assert cnt == 1
    assert recovered == [101]
    assert sunk == [101]


def test_sanitize_normal_position_fixes_offscreen_and_virtual():
    from unittest import mock

    primary = _mon(r"\\.\DISPLAY1", "NVIDIA GeForce", is_primary=True,
                   monitor_rect=(0, 0, 2560, 1600),
                   work_rect=(0, 0, 2560, 1528))
    virtual = _mon(r"\\.\DISPLAY20", "Virtual Display Driver",
                   "Generic PnP Monitor", "MONITOR\\MTT1337",
                   monitor_rect=(2560, 1599, 4480, 2679),
                   work_rect=(2560, 1599, 4480, 2631))
    monitors = [primary, virtual]
    updated = []

    # 1) 正常落在物理屏 → 不动
    with mock.patch.object(wx_window, "_get_normal_position", lambda _h: (100, 100, 1220, 860)), \
            mock.patch.object(wx_window, "_update_normal_position",
                              lambda *a: updated.append(a) or True):
        assert wx_window.sanitize_normal_position(777, monitors=monitors) is True
        assert updated == []

    # 2) 停在已拔外接屏离线坐标 → 修正到主屏工作区
    with mock.patch.object(wx_window, "_get_normal_position", lambda _h: (-2000, 50, -880, 810)), \
            mock.patch.object(wx_window, "_update_normal_position",
                              lambda *a: updated.append(a) or True):
        assert wx_window.sanitize_normal_position(777, monitors=monitors) is True
        assert len(updated) == 1
        assert 0 <= updated[0][1] < 2560 and 0 <= updated[0][2] < 1528

    # 3) 误落在虚拟屏 → 修正回物理主屏
    with mock.patch.object(wx_window, "_get_normal_position", lambda _h: (2572, 1611, 3692, 2371)), \
            mock.patch.object(wx_window, "_update_normal_position",
                              lambda *a: updated.append(a) or True):
        assert wx_window.sanitize_normal_position(777, monitors=monitors) is True
        assert len(updated) == 2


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