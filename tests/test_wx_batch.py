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

from wx_batch import split_by_owner, batch_text, hint_for, plan_packages, strip_silence, image_paths_for, clean_text, translate_at_names, parse_room_ext, build_name_map, merge_room_names, prune_room_names, name_map_from_table, at_names, resolve_takeover, chat_target_matches, validate_image_file, match_popout_window, should_defer_for_user, is_placeholder_chat_title, pick_chat_title, resolve_mention_aliases, build_self_names, detect_account_mention  # noqa: E402
from wx_batch import (is_master_persona_command, is_fast_command, normalize_chat_mention_map, resolve_chat_mention_aliases, has_mention_alias)  # noqa: E402
from wx_batch import (load_bridge_cursor, save_bridge_cursor, summarize_db_row_for_context,  # noqa: E402
                      format_startup_gap_context, diary_tail_has_entry)
from wx_batch import (batch_pacing, recent_stats, backoff_after, backoff_active,  # noqa: E402
                     backoff_label, pacing_summary, TIER_FIXED, TIER_NORMAL,
                     TIER_SLOW, TIER_FLOOD, TIER_HOT, TIER_COOLDOWN, TIER_MENTION,
                     BACKOFF_STREAK, BACKOFF_IDLE_RESET_SEC,
                     HOT_WINDOW_SEC, HOT_COOLDOWN_STREAK, HINT_PLAIN,
                     HINT_MIXED_OWNER,
                     AI_PINGPONG_LIMIT, AI_PINGPONG_COOL_SEC,
                     normalize_ai_accounts, classify_batch_senders,
                     check_pingpong_gate, record_pingpong_reply)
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


_BRIDGE_SOURCE_FILES = (
    "wechat_bridge.py", "wx_config.py", "wx_db_reader.py",
    "wx_outbox.py", "wx_inbound.py",
)


def _read_bridge_combined_source():
    return "\n".join(
        open(os.path.join(BRIDGE, n), "r", encoding="utf-8").read()
        for n in _BRIDGE_SOURCE_FILES
    )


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


def test_is_master_persona_command():
    assert is_master_persona_command("/人设") is True
    assert is_master_persona_command("／角色 列表") is True
    assert is_master_persona_command("@小鲸鱼\u2005/persona 猫猫 全局 带群记忆") is True
    assert is_master_persona_command("/人设 默认 全部") is True
    # 防误触：讨论性句子或非法组合绝不直通
    assert is_master_persona_command("/人设 怎么用 啊") is False
    assert is_master_persona_command("/人设 全局") is False
    assert is_master_persona_command("/人设 猫猫 全局 全部") is False
    assert is_master_persona_command("/人设 列表 全局") is False
    assert is_master_persona_command("猫猫，帮我看看") is False


def test_is_fast_command():
    # 群友 / 主人：用量问句不限身份
    for txt in ("用量", "/用量", "／用量", "花费", "花了多少钱", "消耗", "用了多少", "token", "tokens", "Tokens"):
        assert is_fast_command(txt, is_master=False) is True
        assert is_fast_command(txt, is_master=True) is True
    assert is_fast_command("@小鲸鱼\u2005用量", is_master=False) is True
    assert is_fast_command("@Fish Rice /用量", is_master=False) is True
    assert is_fast_command("@Fish Rice 用量", is_master=False) is True

    # 主人：帮助 / 状态 / 静音 / 换房 / 人设
    for txt in ("/?", "/？", "/help", "/帮助", "/命令", "/指令", "/状态", "/status",
                "/静音", "/静音 30m", "/静音 1.5h", "/静音 恢复", "/闭嘴 10", "/免打扰 off",
                "/mute 0", "/新会话", "/换房 清空", "/new 全部", "/人设", "/人设 猫猫 全局"):
        assert is_fast_command(txt, is_master=True) is True, txt
        assert is_fast_command(txt, is_master=False) is False, txt

    # 带空格 @ 昵称
    assert is_fast_command("@小鲸鱼\u2005/?", is_master=True) is True
    assert is_fast_command("@Fish Rice /状态", is_master=True) is True
    assert is_fast_command("@Fish Rice /静音 15分钟", is_master=True) is True
    assert is_fast_command("@Fish Rice /新会话", is_master=True) is True
    assert is_fast_command("@Fish Rice /人设 猫猫", is_master=True) is True

    # 非命令文本不误触
    for txt in ("", "   ", "你好", "@小鲸鱼 你说呢", "用量很高怎么办", "/? 这是什么意思",
                "/静音 10 20", "/静音 1441", "/静音 你好", "/静音恢复", "/状态怎么样",
                "/人设 怎么用 啊", "/新会话 未知参数", "@Fish Rice 今天吃啥"):
        assert is_fast_command(txt, is_master=True) is False, txt
    assert is_fast_command("你好", is_master=False) is False


def test_resolve_chat_mention_aliases_isolation():
    mm = normalize_chat_mention_map({
        "byChat": {
            "鲸鱼群": ["小鲸鱼", "鲸鱼"],
            "猫猫群": ["猫猫", "咪咪"],
            "123@chatroom": ["测试设"],
        },
        "defaultWords": ["默认设"],
        "masterSwitchWords": ["小鲸鱼", "鲸鱼", "猫猫", "咪咪", "默认设"],
    })
    # 群友在鲸鱼群：只认全局词 + 鲸鱼群词，不认猫猫
    got_whale = resolve_chat_mention_aliases(["全局词"], mm, chat="鲸鱼群", is_master_sender=False)
    assert got_whale == ["全局词", "小鲸鱼", "鲸鱼"]
    assert "猫猫" not in got_whale

    # 群友在猫猫群：只认全局词 + 猫猫群词，不认小鲸鱼
    got_cat = resolve_chat_mention_aliases(["全局词"], mm, chat="猫猫群", is_master_sender=False)
    assert got_cat == ["全局词", "猫猫", "咪咪"]
    assert "小鲸鱼" not in got_cat

    # 按 chat_id 匹配
    assert resolve_chat_mention_aliases([], mm, chat="改了名", chat_id="123@chatroom", is_master_sender=False) == ["测试设"]

    # 未单独绑定的群：走 defaultWords
    assert resolve_chat_mention_aliases([], mm, chat="新群", is_master_sender=False) == ["默认设"]

    # 主人发消息：额外并入 masterSwitchWords，在鲸鱼群喊猫猫也能走点名快通道
    got_master = resolve_chat_mention_aliases([], mm, chat="鲸鱼群", is_master_sender=True)
    assert "猫猫" in got_master and "咪咪" in got_master and "小鲸鱼" in got_master

    # 脏映射容错
    assert resolve_chat_mention_aliases(["全局词"], None, chat="任意群", is_master_sender=False) == ["全局词"]


def test_has_mention_alias_case_insensitive():
    aliases = ["基米", "Gemini", "deepseek"]
    assert has_mention_alias("gemini 帮我看下", aliases) is True
    assert has_mention_alias("GEMINI 你好", aliases) is True
    assert has_mention_alias("DeepSeek 怎么样", aliases) is True
    assert has_mention_alias("叫一下基米", aliases) is True
    assert has_mention_alias("今天吃啥", aliases) is False
    assert has_mention_alias("", aliases) is False
    assert has_mention_alias("gemini", []) is False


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
    hint = hint_for(pkg, True)
    assert hint == HINT_MIXED_OWNER
    assert "[不回]" in hint
    assert "没点名你" in hint
    assert "别抢话" in hint


def test_hint_for_plain():
    pkg = {"rows": [ROW_CAT], "owner": False, "at_me": False}
    assert hint_for(pkg, False).startswith("（攒着发你的；")


def test_hint_plain_allows_several_messages():
    assert "最多一句" not in HINT_PLAIN
    assert "短说或连发几句" in HINT_PLAIN
    assert "不写长篇大论" in HINT_PLAIN


def test_detect_account_mention_variants():
    assert detect_account_mention("@鱼干拌白饭 在吗", ["鱼干拌白饭", "鱼干"]) is True
    assert detect_account_mention("  @鱼干拌白饭你好  ", ["鱼干拌白饭"]) is True
    assert detect_account_mention("随便说句话", ["鱼干拌白饭"], pat_at_me=True) is True
    assert detect_account_mention("@鱼干拌白饭", []) is False
    assert detect_account_mention("普通消息", ["鱼干拌白饭"]) is False
    assert detect_account_mention("@鱼干拌白饭", ["", "  "]) is False
    assert detect_account_mention("普通消息", [""], pat_at_me=False) is False


def test_quote_refermsg_name_and_self_prefix():
    os.environ.setdefault("DSH_WECHAT_BRIDGE_LOG_FILE", "null")
    import wechat_bridge as wb

    old_cache = dict(wb._本机身份缓存)
    try:
        wb._记录本机身份("wxid_me", ["本机昵称"])
        raw_other = (
            "<msg><appmsg><type>57</type><refermsg><type>1</type>"
            "<chatusr>wxid_other</chatusr><displayname>群友甲</displayname>"
            "<content>原话内容</content></refermsg></appmsg></msg>"
        )
        text, fps = wb.引用正文(raw_other)
        assert text == "引用 群友甲：原话内容"
        assert fps == []

        raw_self = (
            "<msg><appmsg><type>57</type><refermsg><type>1</type>"
            "<chatusr>wxid_me</chatusr><displayname>本机昵称</displayname>"
            "<content>我刚刚说的</content></refermsg></appmsg></msg>"
        )
        text2, _ = wb.引用正文(raw_self)
        assert text2 == "引用你：我刚刚说的"

        # 没有 displayname / chatusr 的纯文字引用保持旧输出
        raw_plain = (
            "<msg><appmsg><type>57</type><refermsg><type>1</type>"
            "<content>纯文字引用</content></refermsg></appmsg></msg>"
        )
        text3, _ = wb.引用正文(raw_plain)
        assert text3 == "纯文字引用"
    finally:
        wb._本机身份缓存.clear()
        wb._本机身份缓存.update(old_cache)


def test_refermsg_trigger_word_does_not_trigger_at_me():
    """@点名与触发词只看新消息正文 content，绝不扫整段 raw / refermsg 引用里的旧词。"""
    src = _read_bridge_combined_source()
    assert "detect_account_mention(raw, account_names)" not in src
    assert "has_mention_alias(raw, _chat_aliases)" not in src
    assert "detect_account_mention(content, account_names)" in src
    assert "has_mention_alias(content, _chat_aliases)" in src
    assert "对方正在 @别人说话，没叫你默认回 [不回]。" in src


def test_plan_packages_and_hint_for_account_mention():
    nick = "鱼干拌白饭"
    account_row = dict(ROW_CAT, 文="@鱼干拌白饭 你说呢", at=True, account_at=True)
    pk = plan_packages([ROW_MASTER, account_row], is_master)
    assert len(pk) == 2
    assert pk[1]["at_me"] is True and pk[1]["account_at_me"] is True
    assert pk[0]["account_at_me"] is False
    hint = hint_for(pk[1], True, self_nick=nick)
    assert hint.startswith("（有人点你名了")
    assert "鱼干拌白饭" in hint
    # 旧 row 不含 account_at 时向后兼容为 False
    old_pk = plan_packages([ROW_CAT_AT], is_master)
    assert old_pk[0]["account_at_me"] is False
    # 普通点名走旧提示
    plain_pk = {"rows": [ROW_CAT_AT], "owner": False, "at_me": True, "account_at_me": False}
    assert hint_for(plain_pk, True, self_nick=nick) == "（有人点你名了，必须回。）"
    # 二参数兼容，且账号点名但没传 self_nick 时回落旧提示
    assert hint_for(plain_pk, True) == "（有人点你名了，必须回。）"
    account_pk = {"rows": [account_row], "owner": False, "at_me": True, "account_at_me": True}
    assert hint_for(account_pk, True) == "（有人点你名了，必须回。）"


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


def test_pacing_backoff_grows_exponentially_and_caps():
    # streak=2 起按 1.5 ** (streak-1) 累乘，向 min_cap=90 封顶
    for streak, want in ((2, 45.0), (3, 67.5), (4, 90.0), (5, 90.0), (9, 90.0)):
        p = _p(_rows(3), idle=100, streak=streak, jitter=0.0)
        assert p["min"] == want, (streak, p["min"], want)
    # 慢聊档 22s 也随轮数累乘后封顶
    for streak in (2, 3, 4, 5):
        p = _p(_rows(2), now=T0 + 7, idle=7, streak=streak, jitter=0.0)
        want = round(min(90.0, 22.0 * (1.5 ** (streak - 1))), 1)
        assert p["tier"] == TIER_SLOW and p["min"] == want, (streak, p["min"], want)
    # streak 上限 999 时不得浮点溢出
    p = _p(_rows(3), idle=100, streak=999, jitter=0.0)
    assert p["min"] == 90.0
    assert p["backoff"] is True and p["backoff_streak"] == 999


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


def test_refresh_config_syncs_five_switches():
    import wechat_bridge as wb

    switches = ["看图", "外人人物卡", "静态梗图可偷", "表情包转GIF发送", "表情包GIF双帧兼容"]
    old_http = wb.http_json
    old_disk = wb._读磁盘配置
    old_cfg = wb.CFG
    old_ts = wb.CFG_TS
    old_aliases = wb.ALIASES
    try:
        wb._读磁盘配置 = lambda: {}
        wb.http_json = lambda _path: {"配置": {}}
        assert wb.refresh_config() is True
        for k in switches:
            assert wb.CFG.get(k) is True, k

        wb.http_json = lambda _path: {"配置": {k: False for k in switches}}
        assert wb.refresh_config() is True
        for k in switches:
            assert wb.CFG.get(k) is False, k
    finally:
        wb.http_json = old_http
        wb._读磁盘配置 = old_disk
        wb.CFG = old_cfg
        wb.CFG_TS = old_ts
        wb.ALIASES = old_aliases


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


# ---------- AI 乒乓防线（多 AI 群 + 真人顶号）----------

ROW_AI_1 = {"t": T0 + 30, "谁": "铁蛋AI", "文": "哈哈你好呀", "at": False, "sid": "wxid_bot_1"}
ROW_AI_1_AT = {"t": T0 + 40, "谁": "铁蛋AI", "文": "@小鲸鱼 继续聊", "at": True, "sid": "wxid_bot_1"}
ROW_AI_2 = {"t": T0 + 45, "谁": "狗蛋AI", "文": "@小鲸鱼 我也来", "at": True, "sid": "wxid_bot_2"}
ROW_HUMAN = {"t": T0 + 50, "谁": "路人甲", "文": "晚上吃啥", "at": False, "sid": "wxid_human_1"}
ROW_HUMAN_2 = {"t": T0 + 55, "谁": "路人乙", "文": "吃火锅", "at": False, "sid": "wxid_human_2"}


def test_ai_pingpong_normalize_and_classify():
    ai_set = normalize_ai_accounts([" wxid_BOT_1 ", "狗蛋AI, 铁蛋AI\nwxid_bot_1"])
    assert ai_set == frozenset({"wxid_bot_1", "狗蛋ai", "铁蛋ai"})
    c1 = classify_batch_senders([ROW_AI_1, ROW_AI_2], ai_set, is_master)
    assert c1["only_ai"] is True and c1["has_other_human"] is False
    c2 = classify_batch_senders([ROW_AI_1, ROW_HUMAN], ai_set, is_master)
    assert c2["only_ai"] is False and c2["has_ai"] is True and c2["has_other_human"] is True
    c3 = classify_batch_senders([ROW_HUMAN], ai_set, is_master)
    assert c3["only_ai"] is False and c3["has_other_human"] is True
    # 主人哪怕被误写进 AI 名单也永远按主人放行
    c4 = classify_batch_senders([ROW_MASTER], normalize_ai_accounts(["wxid_master"]), is_master)
    assert c4["has_master"] is True and c4["only_ai"] is False


def test_ai_pingpong_mutes_after_limit_even_when_at_me():
    ai_set = normalize_ai_accounts(["wxid_bot_1", "wxid_bot_2"])
    st = None
    # 第 1 轮 AI 发话 → 放行，小鲸鱼回复后计数 = 1
    blk, reason, rem, st, tag = check_pingpong_gate(st, [ROW_AI_1], T0 + 10, ai_set, is_master, ai_limit=2, cool_sec=300)
    assert blk is False and tag["only_ai"] is True
    st = record_pingpong_reply(st, tag, T0 + 12, ai_limit=2, cool_sec=300)
    assert st["ai_streak"] == 1 and st["muted_until"] == 0.0
    # 第 2 轮另一个 AI @小鲸鱼 → 仍放行（最后 1 轮），回复后满 2 轮立即挂停火冷却
    blk, reason, rem, st, tag = check_pingpong_gate(st, [ROW_AI_2], T0 + 20, ai_set, is_master, ai_limit=2, cool_sec=300)
    assert blk is False
    st = record_pingpong_reply(st, tag, T0 + 22, ai_limit=2, cool_sec=300)
    assert st["ai_streak"] == 2 and st["mute_kind"] == "ai_list" and st["muted_until"] == T0 + 322
    # 第 3 轮 AI 即使带 @小鲸鱼 也不清零不放行！彻底堵死永动机
    blk, reason, rem, st, _ = check_pingpong_gate(st, [ROW_AI_1_AT], T0 + 30, ai_set, is_master, ai_limit=2, cool_sec=300)
    assert blk is True and reason == "ai_list" and rem == 292.0


def test_ai_pingpong_released_by_human_master_or_cooldown():
    ai_set = normalize_ai_accounts(["wxid_bot_1"])
    locked = {
        "ai_streak": 2,
        "last_reply_at": T0 + 20, "muted_until": T0 + 320, "mute_kind": "ai_list",
    }
    # 任意真人插话（哪怕和 AI 同批）→ 立即解冻清零
    blk, reason, _, st_h, _ = check_pingpong_gate(locked, [ROW_AI_1_AT, ROW_HUMAN], T0 + 50, ai_set, is_master)
    assert (blk, reason) == (False, "human_release") and st_h["muted_until"] == 0.0
    # 主人插话 → 立即解冻清零
    blk, reason, _, st_m, _ = check_pingpong_gate(locked, [ROW_MASTER], T0 + 50, ai_set, is_master)
    assert (blk, reason) == (False, "master_release") and st_m["muted_until"] == 0.0
    # 冷却期满 → 自动解冻清零
    blk, reason, _, st_e, _ = check_pingpong_gate(locked, [ROW_AI_1], T0 + 320, ai_set, is_master)
    assert (blk, reason) == (False, "expired") and st_e["ai_streak"] == 0


def test_ai_pingpong_human_takeover_with_group_never_counts():
    # 真人顶着 AI 号和群友一起聊天（每批都有其他真人）→ 永远不涨计数、不触发停火
    ai_set = normalize_ai_accounts(["wxid_bot_1"])
    st = None
    for i in range(6):
        t = T0 + i * 20
        blk, _, _, st, tag = check_pingpong_gate(st, [ROW_AI_1, ROW_HUMAN], t, ai_set, is_master, ai_limit=2)
        assert blk is False and tag["only_ai"] is False
        st = record_pingpong_reply(st, tag, t + 2, ai_limit=2)
        assert st["ai_streak"] == 0 and st["muted_until"] == 0.0


def test_ai_pingpong_non_ai_solo_never_mutes_and_zero_disables():
    # 未列入 ai_set 的普通群友哪怕纯 1v1 连续互聊 10 轮也绝不停火、绝不拦截
    st = None
    for i in range(10):
        t = T0 + i * 15
        blk, reason, _, st, tag = check_pingpong_gate(st, [ROW_HUMAN], t, frozenset(), is_master, ai_limit=2, cool_sec=300)
        assert (blk, reason) == (False, "")
        assert tag["only_ai"] is False and tag["wrapup"] is False
        st = record_pingpong_reply(st, tag, t + 2, ai_limit=2, cool_sec=300)
        assert st["muted_until"] == 0.0 and st["mute_kind"] == ""
    # ai_limit=0 完全关闭防线（连标记 AI 号也不拦）
    ai_set = normalize_ai_accounts(["wxid_bot_1"])
    blk, reason, _, _, _ = check_pingpong_gate(
        {"ai_streak": 5, "last_reply_at": T0 + 20, "muted_until": T0 + 320, "mute_kind": "ai_list"},
        [ROW_AI_1_AT], T0 + 80, ai_set, is_master, ai_limit=0, cool_sec=300)
    assert (blk, reason) == (False, "")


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
    # R5-11：使用 SW_SHOWMINNOACTIVE(7) 最小化还原，避免 SW_MINIMIZE(6) 主动切换前景激活窗
    assert FakeWin32Gui.shown == [(888, 7)]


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


def test_park_window_verbose_skip_branches_and_default_silent():
    import types
    from unittest import mock

    virtual = _mon(r"\\.\DISPLAY20", "Virtual Display Driver",
                   "Generic PnP Monitor", r"MONITOR\MTT1337",
                   monitor_rect=(100, 100, 500, 400),
                   work_rect=(100, 100, 500, 400))
    virtual["dpi"] = 96
    logs = []

    # 默认 verbose=False：关闭/前台跳过均不打日志
    assert wx_window.park_window_to_monitor(
        11, virtual, cfg={"副屏常驻": False}, log=logs.append) is False
    assert wx_window.park_window_to_monitor(
        11, virtual, fg_hwnd=11, log=logs.append) is False
    assert logs == []

    assert wx_window.park_window_to_monitor(
        11, virtual, cfg={"副屏常驻": False}, log=logs.append, verbose=True) is False
    assert any("配置「副屏常驻」已关闭" in s and "hwnd=11" in s for s in logs)

    logs.clear()
    assert wx_window.park_window_to_monitor(
        11, virtual, fg_hwnd=11, log=logs.append, verbose=True) is False
    assert any("当前为前台窗口" in s and "hwnd=11" in s for s in logs)

    # 未找到非主泊车屏 / work_rect 无效：verbose=True 才记录并原地沉底
    sunk = []
    logs.clear()
    with mock.patch.object(wx_window, "list_active_monitors", lambda: []), \
            mock.patch.object(wx_window, "sink_window",
                              lambda h, *_a: sunk.append(h) or True):
        assert wx_window.park_window_to_monitor(
            12, None, log=logs.append, verbose=True) is False
        assert any("未找到非主泊车屏" in s and "hwnd=12" in s for s in logs)
        logs.clear()
        assert wx_window.park_window_to_monitor(
            12, None, log=logs.append) is False
        assert logs == []
        assert sunk == [12, 12]

        bad = {"device_name": "DISPLAY_BAD", "work_rect": (0, 0, 0, 0),
               "monitor_rect": None}
        assert wx_window.park_window_to_monitor(
            13, bad, log=logs.append, verbose=True) is False
        assert any("work_rect 无效" in s and "DISPLAY_BAD" in s for s in logs)
    assert sunk == [12, 12, 13]

    # 有效屏下的三个分支：已在目标屏 / should_park_window=False / 成功泊车
    class FakeWin32Gui:
        rect = (120, 120, 300, 280)
        setpos_calls = []

        @staticmethod
        def IsWindow(_h):
            return True

        @staticmethod
        def IsIconic(_h):
            return False

        @staticmethod
        def IsWindowVisible(_h):
            return True

        @staticmethod
        def GetWindowRect(_h):
            return FakeWin32Gui.rect

        @staticmethod
        def SetWindowPos(h, z, x, y, w, height, flags):
            FakeWin32Gui.setpos_calls.append((h, z, x, y, w, height, flags))
            # 真实 Win32 移动后 GetWindowRect 会反映新位置；新逻辑会回读校验。
            FakeWin32Gui.rect = (x, y, x + w, y + height)

    fake_win32con = types.SimpleNamespace(
        HWND_BOTTOM=1, SWP_NOACTIVATE=0x0010, SWP_NOZORDER=0x0004)
    sunk2 = []
    logs.clear()
    with mock.patch.dict(sys.modules, {
            "win32gui": FakeWin32Gui, "win32con": fake_win32con}), \
            mock.patch.object(wx_window, "sink_window",
                              lambda h, *_a: sunk2.append(h) or True), \
            mock.patch.object(wx_window, "_update_normal_position",
                              lambda *_a: True):
        # 已在目标屏工作区内
        assert wx_window.park_window_to_monitor(
            21, virtual, is_main=True, log=logs.append, verbose=True) is True
        assert sunk2 == [21]
        assert any("跳过移动" in s and "DISPLAY20" in s and
                   "current=" in s and "work=" in s for s in logs)
        logs.clear()
        assert wx_window.park_window_to_monitor(
            21, virtual, is_main=True, log=logs.append) is True
        assert logs == []
        assert sunk2 == [21, 21]

        # 已在工作区外（避免 oversized 归一化）→ should_park_window 拒绝
        FakeWin32Gui.rect = (600, 100, 800, 300)
        with mock.patch.object(wx_window, "should_park_window",
                               lambda *_a, **_k: False):
            assert wx_window.park_window_to_monitor(
                22, virtual, is_main=True, log=logs.append, verbose=True) is False
        assert any("should_park_window=False" in s and "hwnd=22" in s for s in logs)
        assert FakeWin32Gui.setpos_calls == []

        # 成功泊车：保留既有前缀并附带目标屏与虚拟屏标记
        logs.clear()
        assert wx_window.park_window_to_monitor(
            23, virtual, is_main=True, log=logs.append, verbose=True) is True
        assert len(FakeWin32Gui.setpos_calls) == 1
        assert any("🪟 虚拟屏优先泊车：" in s and "DISPLAY20" in s and
                   "[虚拟屏]" in s and "（主窗）" in s for s in logs)


def test_park_popout_windows_verbose_summary_and_passthrough():
    import types
    from unittest import mock

    primary = _mon(r"\\.\DISPLAY1", "Intel UHD Graphics", is_primary=True)
    virtual = _mon(r"\\.\DISPLAY20", "Virtual Display Driver",
                   "Generic PnP Monitor", r"MONITOR\MTT1337",
                   monitor_rect=(1000, 100, 2000, 900),
                   work_rect=(1000, 100, 2000, 900))
    fake_user32 = types.SimpleNamespace(GetForegroundWindow=lambda: 999)
    logs = []
    captured = []
    windows = [{"hwnd": 101}]

    def _fake_park(*args, **kwargs):
        captured.append((args, kwargs))
        return kwargs.get("verbose") is True

    with mock.patch.dict(sys.modules, {
            "win32gui": types.SimpleNamespace(
                GetWindowRect=lambda _h: (1080, 180, 1400, 600))}), \
            mock.patch.object(wx_window, "list_active_monitors", lambda: [primary, virtual]), \
            mock.patch.object(wx_window, "_priv_user32", lambda: fake_user32), \
            mock.patch.object(sys.modules["wx_win.monitors"],
                              "_ensure_monitor_user32_protos", lambda _u: None), \
            mock.patch.object(wx_window, "enum_popout_windows", lambda *_a: windows), \
            mock.patch.object(wx_window, "park_window_to_monitor", _fake_park):
        # verbose=False 且确实处理到窗口：不打印汇总，透传 verbose=False
        assert wx_window.park_popout_windows(
            {"副屏常驻": True}, log=logs.append) == 0
        assert len(captured) == 1
        assert captured[0][1].get("verbose") is False
        # 有枚举结果但处理=0：即使 verbose=False 也自动打印汇总
        assert len(logs) == 1 and "🪟 泊车汇总：" in logs[0]
        assert "DISPLAY20" in logs[0] and "虚拟=True" in logs[0]
        assert "枚举子窗=1" in logs[0] and "处理=0" in logs[0]
        assert "fg=999" in logs[0] and "副屏常驻=True" in logs[0]

        # verbose=True：透传 verbose=True 并打印汇总（处理=1）
        logs.clear()
        captured.clear()
        assert wx_window.park_popout_windows(
            {"副屏常驻": True}, log=logs.append, verbose=True) == 1
        assert captured[0][1].get("verbose") is True
        assert len(logs) == 1 and "🪟 泊车汇总：" in logs[0]
        assert "枚举子窗=1" in logs[0] and "处理=1" in logs[0]

        # verbose=True 且枚举为 0 也打印；verbose=False 且枚举为 0 则保持静默
        windows = []
        logs.clear()
        assert wx_window.park_popout_windows(
            {"副屏常驻": True}, log=logs.append) == 0
        assert logs == []
        assert wx_window.park_popout_windows(
            {"副屏常驻": True}, log=logs.append, verbose=True) == 0
        assert len(logs) == 1 and "枚举子窗=0" in logs[0] and "处理=0" in logs[0]


def test_repark_popouts_instruction_enables_verbose_and_reports_count():
    src = open(os.path.join(BRIDGE, "wx_db_reader.py"), "r", encoding="utf-8").read()
    assert "park_popout_windows(CFG, log, verbose=True)" in src
    assert "重新泊车所有独立子窗到副屏（处理 %d 个）" in src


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


def test_pingpong_ignores_anonymous_system_rows():
    """撤回/无 wxid 的匿名系统占位行不得伪装成真人插话误解冻 AI 乒乓。"""
    state = {"ai_streak": 2, "muted_until": 2000.0, "mute_kind": "ai_list", "last_reply_at": 1700.0}
    rows = [{"sid": "", "谁": "群友", "文": "撤回了一条消息", "at": False}]
    blocked, reason, rem, _, _ = check_pingpong_gate(
        state, rows, 1800.0, ai_accounts=["wxid_ai1"],
    )
    assert blocked is True and reason == "ai_list" and rem > 0


def test_parse_room_ext_skips_unknown_wire_types():
    """未知 protobuf wire type（如 varint / 64-bit / 32-bit）不得导致后续群名片偏移错位。"""
    # inner: field 10 (varint 42 -> tag 0x50 0x2a), field 1 (wxid_u1), field 2 (群名片甲)
    inner = b"\x50\x2a" + b"\x0a\x07wxid_u1" + b"\x12\x09" + "群名片".encode("utf-8")
    outer = b"\x0a" + bytes([len(inner)]) + inner
    assert parse_room_ext(outer) == [("wxid_u1", "群名片")]


def test_ai_pingpong_wrapup_and_strict_human_at_release():
    """第 N 轮附带 wrapup 收尾提示；严格模式下路人无 @ 不解冻 AI 冷却，真人 @ 或主人解冻。"""
    ai_set = frozenset({"wxid_ai1"})
    is_master = lambda sid, name: sid == "wxid_master"
    r_ai = {"t": 1000.0, "谁": "丢了只猫", "文": "接龙", "at": False, "sid": "wxid_ai1"}
    r_human_no_at = {"t": 1010.0, "谁": "路人", "文": "哈哈", "at": False, "sid": "wxid_h1"}
    r_human_at = {"t": 1020.0, "谁": "路人", "文": "@小鲸鱼 来玩", "at": True, "sid": "wxid_h1"}

    # 第 1 轮：不提示收尾
    blk, _, _, st, tag1 = check_pingpong_gate(None, [r_ai], 1000.0, ai_set, is_master, ai_limit=2, cool_sec=300, require_human_at_release=True)
    assert blk is False and tag1["wrapup"] is False
    st = record_pingpong_reply(st, tag1, 1002.0, ai_limit=2, cool_sec=300)

    # 第 2 轮（满轮前一拍）：提示自然收尾，回复后进入停火
    blk, _, _, st, tag2 = check_pingpong_gate(st, [r_ai], 1005.0, ai_set, is_master, ai_limit=2, cool_sec=300, require_human_at_release=True)
    assert blk is False and tag2["wrapup"] is True
    st = record_pingpong_reply(st, tag2, 1007.0, ai_limit=2, cool_sec=300)
    assert st["muted_until"] > 1007.0

    # 停火期内路人无 @ 发表情/闲聊不解冻；真人 @ 小鲸鱼才解冻
    blk_h, reason_h, _, _, _ = check_pingpong_gate(st, [r_human_no_at], 1010.0, ai_set, is_master, ai_limit=2, cool_sec=300, require_human_at_release=True)
    assert blk_h is True and reason_h == "ai_list"
    blk_at, reason_at, _, _, _ = check_pingpong_gate(st, [r_human_at], 1020.0, ai_set, is_master, ai_limit=2, cool_sec=300, require_human_at_release=True)
    assert blk_at is False and reason_at == "human_release"


def test_ai_pingpong_opt01_keep_alive_limit_and_non_at_human_reset():
    """OPT-01：连续 [继续聊] 最多 1 次，第 2 次硬拦截停火；无 @我 路人插话不清零 ai_streak。"""
    ai_set = frozenset({"wxid_ai1"})
    is_master = lambda sid, name: sid == "wxid_master"
    r_ai = {"t": 1000.0, "谁": "丢了只猫", "文": "再来", "at": False, "sid": "wxid_ai1"}

    # 第 1 轮：AI 回一句附 [继续聊]，第一次续聊成功并计数 1
    blk, _, _, st, tag = check_pingpong_gate(None, [r_ai], 1000.0, ai_set, is_master, ai_limit=2, cool_sec=300)
    assert blk is False
    st = record_pingpong_reply(st, tag, 1002.0, ai_limit=2, cool_sec=300, keep_alive=True)
    assert st["ai_streak"] == 1
    assert st["keep_alive_used"] == 1
    assert st["keep_alive"] is True
    assert st["muted_until"] == 0.0

    # 第 2 轮：续聊放行一轮；再附 [继续聊] 时已达上限（1），忽略并挂停火冷却
    blk, _, _, st, tag = check_pingpong_gate(st, [r_ai], 1010.0, ai_set, is_master, ai_limit=2, cool_sec=300)
    assert blk is False and tag["only_ai"] is True
    st = record_pingpong_reply(st, tag, 1012.0, ai_limit=2, cool_sec=300, keep_alive=True)
    assert st["ai_streak"] == 2
    assert st["keep_alive_used"] == 1
    assert st["keep_alive"] is False
    assert st["muted_until"] == 1012.0 + 300
    assert st["mute_kind"] == "ai_list"
    # 冷却期内 AI 再发话被硬拦截
    blk, reason, _, _, _ = check_pingpong_gate(st, [r_ai], 1015.0, ai_set, is_master, ai_limit=2, cool_sec=300)
    assert blk is True and reason == "ai_list"


def test_ai_pingpong_tail_keep_alive_counts_once_and_blocks_second():
    """末尾 _记续聊：真正撤销停火才计 1 次；下一轮再停火后，第 2 次续聊必须被拦截。"""
    import time
    from unittest import mock
    import wx_inbound

    chat = "回归测试群"
    ai_set = frozenset({"wxid_ai1"})
    r_ai = {"t": 1000.0, "谁": "丢了只猫", "文": "接龙", "at": False, "sid": "wxid_ai1"}
    base = time.time()

    old_cfg = wx_inbound.CFG
    old_log = wx_inbound.log
    old_max = wx_inbound.AI_PINGPONG_MAX_KEEP_ALIVE
    logs = []
    try:
        wx_inbound.CFG = dict(old_cfg, 批量群=[chat], AI乒乓防线=True)
        wx_inbound.log = lambda msg, *a, **k: logs.append(str(msg))
        wx_inbound.AI_PINGPONG_MAX_KEEP_ALIVE = 1
        ctx = mock.Mock()
        ctx.adopt = lambda mapping: mapping
        funcs = wx_inbound.install_inbound(ctx)
        states = funcs["批乒乓态"]

        # 前两轮 AI 接龙都不带续聊：第 2 轮达到上限，挂起停火冷却。
        blk, _, _, st, tag = check_pingpong_gate(
            None, [r_ai], base, ai_set, is_master, ai_limit=2, cool_sec=300)
        assert blk is False
        st = record_pingpong_reply(st, tag, base + 1, ai_limit=2, cool_sec=300, keep_alive=False)
        blk, _, _, st, tag = check_pingpong_gate(
            st, [r_ai], base + 2, ai_set, is_master, ai_limit=2, cool_sec=300)
        assert blk is False and tag["wrapup"] is True
        st = record_pingpong_reply(st, tag, base + 3, ai_limit=2, cool_sec=300, keep_alive=False)
        assert st["muted_until"] > time.time() and st["keep_alive_used"] == 0

        # 非停火态没有可撤销的停火：只置续聊标记，不虚增计数。
        quiet = dict(st, muted_until=0.0, mute_kind="")
        states[chat] = quiet
        funcs["_记续聊"](chat)
        assert quiet["keep_alive"] is True and quiet["keep_alive_used"] == 0

        # 第 1 次走末尾 _记续聊：真正撤销停火，计数恰好 +1。
        states[chat] = st
        funcs["_记续聊"](chat)
        assert st["keep_alive"] is True
        assert st["keep_alive_used"] == 1
        assert st["muted_until"] == 0.0 and st["mute_kind"] == ""

        # 续聊放行的一轮回复后再次达到上限并停火；第 2 次走末尾 _记续聊必须被拦截。
        blk, _, _, st2, tag = check_pingpong_gate(
            st, [r_ai], base + 4, ai_set, is_master, ai_limit=2, cool_sec=300)
        assert blk is False and tag["only_ai"] is True
        st2 = record_pingpong_reply(st2, tag, base + 5, ai_limit=2, cool_sec=300, keep_alive=False)
        assert st2["muted_until"] > time.time() and st2["keep_alive_used"] == 1
        states[chat] = st2
        logs.clear()
        funcs["_记续聊"](chat)
        assert st2["keep_alive"] is False
        assert st2["keep_alive_used"] == 1
        assert st2["muted_until"] == base + 5 + 300
        assert st2["mute_kind"] == "ai_list"
        assert any("AI 乒乓续聊拦截" in m for m in logs), logs
        blk, reason, _, _, _ = check_pingpong_gate(
            st2, [r_ai], base + 6, ai_set, is_master, ai_limit=2, cool_sec=300)
        assert blk is True and reason == "ai_list"
    finally:
        wx_inbound.CFG = old_cfg
        wx_inbound.log = old_log
        wx_inbound.AI_PINGPONG_MAX_KEEP_ALIVE = old_max


def test_ai_pingpong_opt01_casual_human_does_not_reset_or_block_stop():
    """OPT-01：非停火期 ai_streak==1 时，路人无 @我 的消息/表情包不重置；随后 AI 再发仍触发停火。"""
    ai_set = frozenset({"wxid_ai1"})
    is_master = lambda sid, name: sid == "wxid_master"
    r_ai = {"t": 1100.0, "谁": "丢了只猫", "文": "还敢接", "at": False, "sid": "wxid_ai1"}
    st = {"ai_streak": 1, "last_reply_at": 1000.0, "muted_until": 0.0, "mute_kind": "", "keep_alive_used": 1}

    # 路人随手发普通消息 / 表情包（无 @我）→ 闸门放行，但 ai_streak / keep_alive_used 都不清零
    for r_casual in (
        {"t": 1010.0, "谁": "路人甲", "文": "路过", "at": False, "sid": "wxid_casual"},
        {"t": 1010.0, "谁": "路人乙", "文": "（图）", "at": False, "sid": "wxid_casual2", "图": ["x.png"]},
    ):
        blk, _, _, st_next, tag = check_pingpong_gate(
            st, [r_casual], 1015.0, ai_set, is_master, ai_limit=2, cool_sec=300)
        assert blk is False and tag["only_ai"] is False
        assert st_next["ai_streak"] == 1
        assert st_next["keep_alive_used"] == 1
        assert st_next["muted_until"] == 0.0

    # 随后标记 AI 再发：达阈值前提示收尾，不发 [继续聊] 则落停火
    blk, _, _, st2, tag2 = check_pingpong_gate(st, [r_ai], 1020.0, ai_set, is_master, ai_limit=2, cool_sec=300)
    assert blk is False and tag2["only_ai"] is True and tag2["wrapup"] is True
    st3 = record_pingpong_reply(st2, tag2, 1022.0, ai_limit=2, cool_sec=300, keep_alive=False)
    assert st3["ai_streak"] == 2
    assert st3["muted_until"] == 1022.0 + 300
    # 即使再附 [继续聊] 也已被停火拦下
    blk, reason, _, _, _ = check_pingpong_gate(st3, [r_ai], 1030.0, ai_set, is_master, ai_limit=2, cool_sec=300)
    assert blk is True and reason == "ai_list"


def test_ai_pingpong_opt01_master_or_human_at_resets_streak_and_keep_alive():
    """OPT-01：非停火期主人发言或真人 @我，立即清零 ai_streak 与 keep_alive_used。"""
    ai_set = frozenset({"wxid_ai1"})
    is_master = lambda sid, name: sid == "wxid_master"
    base = {"ai_streak": 2, "last_reply_at": 1000.0, "muted_until": 0.0, "mute_kind": "",
            "keep_alive": True, "keep_alive_used": 1}
    r_master = {"t": 1010.0, "谁": "主人", "文": "好了别吵了", "at": False, "sid": "wxid_master"}
    r_human_at = {"t": 1010.0, "谁": "路人", "文": "@小鲸鱼 你说呢", "at": True, "sid": "wxid_h1"}
    for r in (r_master, r_human_at):
        blk, _, _, st, _ = check_pingpong_gate(
            base, [r], 1015.0, ai_set, is_master, ai_limit=2, cool_sec=300)
        assert blk is False
        assert st["ai_streak"] == 0
        assert st["keep_alive_used"] == 0
        assert st["muted_until"] == 0.0


def test_load_save_bridge_cursor_roundtrip_and_prune():
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        path = os.path.join(td, "cursor.json")
        assert load_bridge_cursor(path) == {
            "version": 1, "global_last_ts": 0.0, "chats": {}}
        chats = {
            "u%03d" % i: {"chat": "聊天%d" % i, "last_ts": float(i + 1)}
            for i in range(205)
        }
        assert save_bridge_cursor(path, {
            "version": 1, "global_last_ts": 999.5, "chats": chats}) is True
        with open(path, "r", encoding="utf-8") as f:
            raw = f.read()
        assert "u204" in raw and "u000" not in raw
        loaded = load_bridge_cursor(path)
        assert loaded["version"] == 1
        assert abs(loaded["global_last_ts"] - 999.5) < 1e-6
        assert len(loaded["chats"]) == 200
        assert "u005" in loaded["chats"] and "u204" in loaded["chats"]
        assert "u004" not in loaded["chats"]
        assert loaded["chats"]["u204"]["chat"] == "聊天204"
        # 损坏 JSON / 非法结构容错
        with open(path, "w", encoding="utf-8") as f:
            f.write("{broken")
        assert load_bridge_cursor(path) == {
            "version": 1, "global_last_ts": 0.0, "chats": {}}
        save_bridge_cursor(path, {"global_last_ts": "bad", "chats": {"x": "bad"}})
        assert load_bridge_cursor(path)["chats"] == {}


def test_summarize_db_row_for_context_variants():
    assert summarize_db_row_for_context(
        {"type": "文本", "content": "wxid_abc:你好\n  世界"}) == "你好 世界"
    assert summarize_db_row_for_context(
        {"type": "文本", "content": "<msg><title>壳</title></msg>"}) == ""
    assert summarize_db_row_for_context({"type": "文本", "content": "   "}) == ""
    assert summarize_db_row_for_context(
        {"type": "图片", "content": "<msg/>"}) == "（发了一张图片）"
    assert summarize_db_row_for_context(
        {"type": "动画表情", "content": "<msg/>"}) == "（发了一个表情包）"
    assert summarize_db_row_for_context(
        {"type": "语音", "content": "x"}) == "（发来一段语音）"
    assert summarize_db_row_for_context(
        {"type": "视频", "content": "x"}) == "（发来一段视频）"
    card = {"type": "文件/链接/卡片",
            "content": "<msg><appmsg><title><![CDATA[测试卡 & 标题]]></title></appmsg></msg>"}
    assert summarize_db_row_for_context(card) == "[卡片/链接] 测试卡 & 标题"
    assert summarize_db_row_for_context(
        {"type": "文件/链接/卡片", "content": "<msg><appmsg><title></title></appmsg></msg>"}) == ""
    long = summarize_db_row_for_context({"type": "文本", "content": "字" * 300})
    assert len(long) == 100


def test_format_startup_gap_context_format_and_trim():
    t0 = 1795930000
    items = [
        {"ts": t0, "who": "群友甲", "text": "第一条\n换行", "self": False},
        {"ts": t0 + 60, "who": "", "text": "第二条", "self": True},
        {"ts": t0 + 120, "who": "群友乙", "text": "  ", "self": False},
    ]
    import time as _time
    h1 = _time.strftime("%H:%M", _time.localtime(t0))
    h2 = _time.strftime("%H:%M", _time.localtime(t0 + 60))
    out = format_startup_gap_context(items, chat_name="测试群", is_group=True)
    assert out == "[%s] 群友甲：第一条 换行\n[%s] 你：第二条" % (h1, h2)
    out_one = format_startup_gap_context(items, max_items=1, max_chars=1400)
    assert out_one == "[%s] 你：第二条" % h2
    out_cut = format_startup_gap_context(items, max_chars=28)
    assert len(out_cut) <= 28
    assert out_cut.startswith("…")
    assert "第二条" in out_cut
    assert format_startup_gap_context([]) == ""


def test_diary_tail_has_entry_dedupe():
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        path = os.path.join(td, "diary.md")
        assert diary_tail_has_entry(path, "12:30", "群友甲", "你好") is False
        with open(path, "w", encoding="utf-8") as f:
            f.write("# 测试群\n\n- 12:30 群友甲：今天天气真不错呀我们一起去公园吧明天见\n")
        assert diary_tail_has_entry(
            path, "12:30", "群友甲", "今天天气真不错呀我们一起去公园吧明天见") is True
        assert diary_tail_has_entry(path, "12:31", "群友甲", "今天天气真不错") is False
        assert diary_tail_has_entry(path, "12:30", "群友乙", "今天天气真不错") is False
        assert diary_tail_has_entry(path, "12:30", "群友甲", "完全不同") is False
        # 只检查末尾约 30 行：被淹没的旧条目不算
        with open(path, "a", encoding="utf-8") as f:
            for i in range(35):
                f.write("- 12:31 群友乙：填充行%d\n" % i)
        assert diary_tail_has_entry(path, "12:30", "群友甲", "今天天气真不错") is False


def test_should_skip_tray_main_prewarm():
    assert wx_window.should_skip_tray_main_prewarm(
        {"优先独立子窗": True}, False) is True
    assert wx_window.should_skip_tray_main_prewarm(
        {"优先独立子窗": True}, True, True) is True
    assert wx_window.should_skip_tray_main_prewarm(
        {"优先独立子窗": False}, False) is False
    assert wx_window.should_skip_tray_main_prewarm(
        {"优先独立子窗": False}, True, True) is False
    assert wx_window.should_skip_tray_main_prewarm(
        {"优先独立子窗": True}, True) is False
    # 默认开启优先独立子窗：主窗隐藏或最小化时跳过，可见非最小化时照常预热
    assert wx_window.should_skip_tray_main_prewarm({}, False) is True
    assert wx_window.should_skip_tray_main_prewarm({}, True, True) is True
    assert wx_window.should_skip_tray_main_prewarm(None, True) is False


def test_reveal_hidden_main_window_uses_sw_restore_and_restores_focus():
    import types
    from unittest import mock

    shown = []
    sent = []
    rect = [(-25600, -25600, -25441, -25573)]

    class FakeWin32Gui:
        @staticmethod
        def IsWindow(_h):
            return True

        @staticmethod
        def IsWindowVisible(_h):
            return False

        @staticmethod
        def IsIconic(_h):
            return True

        @staticmethod
        def GetWindowRect(_h):
            return rect[0]

        @staticmethod
        def ShowWindow(h, cmd):
            shown.append((h, cmd))

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=types.SimpleNamespace(
            GetForegroundWindow=lambda: 5555,
            IsWindow=lambda _h: True,
            SendMessageTimeoutW=lambda *a: sent.append(a) or 1,
            GetWindowThreadProcessId=lambda *_a: 1,
            AttachThreadInput=lambda *_a: 1,
            SetForegroundWindow=lambda *_a: 1,
        )))
    fake_win32con = types.SimpleNamespace(
        SW_RESTORE=9, SW_SHOWNOACTIVATE=4, HWND_BOTTOM=1,
        SWP_NOMOVE=2, SWP_NOSIZE=1, SWP_NOACTIVATE=0x10, SWP_NOZORDER=4)
    sunk = []
    restored = []
    sanitized = []
    with mock.patch.dict(sys.modules, {
        "ctypes": fake_ctypes,
        "win32gui": FakeWin32Gui,
        "win32con": fake_win32con,
    }), mock.patch.object(wx_window, "time", types.SimpleNamespace(
        sleep=lambda *_a: None)), \
            mock.patch.object(wx_window, "list_active_monitors", lambda: []), \
            mock.patch.object(wx_window, "sanitize_normal_position",
                              lambda *a: sanitized.append(a) or True), \
            mock.patch.object(wx_window, "window_belongs_to_wechat",
                              lambda _h: False), \
            mock.patch.object(wx_window, "sink_window",
                              lambda h, *_a: sunk.append(h) or True), \
            mock.patch.object(wx_window, "restore_foreground_safely",
                              lambda *a, **k: restored.append((a, k)) or True):
        ok = wx_window._reveal_hidden_main_window(9001, log=lambda *_: None)
    assert ok is True
    cmds = [c for _h, c in shown]
    assert 9 in cmds
    assert 4 not in cmds
    assert len(sent) == 1 and sent[0][1] == 0x0112 and sent[0][2] == 0xF120
    assert sanitized and sanitized[0][0] == 9001
    assert sunk == [9001]
    assert len(restored) == 1
    assert restored[0][0][0] == 5555
    assert restored[0][1].get("only_if_fg_hwnd") == 9001

    # 正常可见且非最小化窗口：直接返回 False 且不触碰 ShowWindow
    shown.clear()
    rect[0] = (100, 100, 1200, 800)

    class VisibleWin32Gui(FakeWin32Gui):
        @staticmethod
        def IsWindowVisible(_h):
            return True

        @staticmethod
        def IsIconic(_h):
            return False

    with mock.patch.dict(sys.modules, {
        "ctypes": fake_ctypes,
        "win32gui": VisibleWin32Gui,
        "win32con": fake_win32con,
    }), mock.patch.object(wx_window, "sink_window",
                          lambda *_a: (_ for _ in ()).throw(
                              AssertionError("不应沉底正常可见窗口"))), \
            mock.patch.object(wx_window, "window_belongs_to_wechat",
                              lambda _h: False):
        assert wx_window._reveal_hidden_main_window(9001) is False
    assert shown == []


def test_sink_window_does_not_call_sw_shownoactivate_when_iconic():
    import types
    from unittest import mock

    shown = []
    setpos = []

    class FakeWin32Gui:
        @staticmethod
        def IsWindow(_h):
            return True

        @staticmethod
        def IsIconic(_h):
            return True

        @staticmethod
        def ShowWindow(h, cmd):
            shown.append((h, cmd))

        @staticmethod
        def SetWindowPos(h, z, x, y, w, height, flags):
            setpos.append((h, z, flags))

    fake_win32con = types.SimpleNamespace(
        SW_SHOWNOACTIVATE=4, HWND_BOTTOM=1, SWP_NOMOVE=2,
        SWP_NOSIZE=1, SWP_NOACTIVATE=0x10)
    with mock.patch.dict(sys.modules, {
        "win32gui": FakeWin32Gui,
        "win32con": fake_win32con,
    }), mock.patch.object(wx_window, "time", types.SimpleNamespace(
        sleep=lambda *_a: None)):
        ok = wx_window.sink_window(9002, log=lambda *_: None)
    assert ok is True
    assert all(cmd != 4 for _h, cmd in shown)
    assert shown == []
    assert len(setpos) == 1
    assert setpos[0][0] == 9002 and setpos[0][1] == 1


def test_show_no_activate_and_enum_popout_com_safety():
    import types
    from unittest import mock

    shown = []
    revealed = []

    class FakeWin32Gui:
        @staticmethod
        def IsIconic(_h):
            return True

        @staticmethod
        def IsWindowVisible(_h):
            return True

        @staticmethod
        def ShowWindow(h, cmd):
            shown.append((h, cmd))

    with mock.patch.dict(sys.modules, {"win32gui": FakeWin32Gui}), \
            mock.patch.object(wx_window, "_reveal_hidden_main_window",
                              lambda h, _l=None: revealed.append(h) or True):
        assert wx_window._show_no_activate(9101, log=lambda *_: None) is True
    assert revealed == [9101]
    assert shown == []

    com_events = []

    class FakeComCtx:
        def __enter__(self):
            com_events.append("enter")
            return self

        def __exit__(self, *_a):
            com_events.append("exit")

    fake_auto = types.SimpleNamespace(UIAutomationInitializerInThread=FakeComCtx)
    fake_win32gui_enum = types.SimpleNamespace(EnumWindows=lambda *_a: com_events.append("enum"))
    with mock.patch.dict(sys.modules, {
        "psutil": types.SimpleNamespace(),
        "uiautomation": fake_auto,
        "win32gui": fake_win32gui_enum,
        "win32process": types.SimpleNamespace(),
    }):
        out = wx_window.enum_popout_windows(log=lambda *_: None)
    assert out == []
    assert com_events == ["enter", "enum", "exit"]

    # ensure_popout_windows 在 iconic=True 时必须走 reveal_fn，不走 _show_no_activate
    rev_calls = []
    wx_window.ensure_popout_windows(
        [{"chat": "示例群X", "chat_id": "999@chatroom"}],
        cfg={"优先独立子窗": True, "全屏护航": False, "用户活跃避让": False, "副屏常驻": False},
        enum_fn=lambda _l=None: [],
        snapshot_fn=lambda _l=None: {"hwnd": 9200, "visible": True, "iconic": True},
        reveal_fn=lambda h, _l=None: rev_calls.append(h) or True,
        locked_fn=lambda _l=None: False,
        verify_reveal=False,
        popout_one_fn=lambda *_a, **_k: {"ok": True, "hwnd": 9201, "already": False},
        restore_fn=lambda *_a, **_k: None,
        sleep=lambda _s: None,
    )
    assert rev_calls == [9200]


def test_resolve_hidden_main_popout_policy():
    fn = wx_window.resolve_hidden_main_popout_policy
    p = fn({"最小化自动弹子窗": True, "托盘隐藏自动弹子窗": True}, True, False)
    assert p["action"] == "proceed" and p["state"] == "visible"
    assert p["need_strict_idle"] is False

    p = fn({}, True, True, manual=False)
    assert p["action"] == "reveal_safe" and p["state"] == "minimized"
    assert p["need_strict_idle"] is True

    p = fn({}, False, False, manual=False)
    assert p["action"] == "reveal_safe" and p["state"] == "tray_hidden"
    assert p["need_strict_idle"] is True

    p = fn({"最小化自动弹子窗": False}, True, True, manual=False)
    assert p["action"] == "defer_hidden" and p["state"] == "minimized"
    p = fn({"最小化自动弹子窗": False}, True, True, manual=True)
    assert p["action"] == "reveal_safe" and p["need_strict_idle"] is False

    p = fn({"托盘隐藏自动弹子窗": False}, False, False, manual=False)
    assert p["action"] == "defer_hidden" and p["state"] == "tray_hidden"
    p = fn({"托盘隐藏自动弹子窗": False}, False, False, manual=True)
    assert p["action"] == "reveal_safe" and p["need_strict_idle"] is False


def test_reveal_hidden_main_window_verify_ready_aborts_on_hung_or_unready():
    import types
    from unittest import mock
    import wx_win.process_main as process_main

    # 场景 A：唤起前探活判挂起 → 返回 False，且绝不调用 ShowWindow
    shown = []

    class FakeGuiA:
        @staticmethod
        def IsWindow(_h):
            return True

        @staticmethod
        def IsWindowVisible(_h):
            return False

        @staticmethod
        def IsIconic(_h):
            return True

        @staticmethod
        def ShowWindow(h, cmd):
            shown.append((h, cmd))

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=types.SimpleNamespace(
            GetForegroundWindow=lambda: 5555,
            SendMessageTimeoutW=lambda *a: 1,
        )))
    fake_win32con = types.SimpleNamespace(SW_RESTORE=9, SW_SHOWMINNOACTIVE=7)
    with mock.patch.dict(sys.modules, {
        "ctypes": fake_ctypes,
        "win32gui": FakeGuiA,
        "win32con": fake_win32con,
    }), mock.patch.object(wx_window, "sanitize_normal_position", lambda *a: True), \
            mock.patch.object(wx_window, "window_belongs_to_wechat", lambda _h: False):
        ok = wx_window._reveal_hidden_main_window(
            9001, log=lambda *_: None, verify_ready=True,
            responsive_fn=lambda _h, timeout_ms=400: False)
    assert ok is False
    assert shown == []

    # 场景 B：SW_RESTORE 后仍最小化/离屏 → 收回原态（7）并归还焦点
    shown.clear()
    restored = []
    sunk = []
    rect = [(-25600, -25600, -25441, -25573)]

    class FakeGuiB:
        @staticmethod
        def IsWindow(_h):
            return True

        @staticmethod
        def IsWindowVisible(_h):
            return True

        @staticmethod
        def IsIconic(_h):
            return True

        @staticmethod
        def GetWindowRect(_h):
            return rect[0]

        @staticmethod
        def ShowWindow(h, cmd):
            shown.append((h, cmd))

    clock = {"v": 0.0}

    def _fake_time():
        clock["v"] += 1.0
        return clock["v"]

    fake_time_mod = types.SimpleNamespace(time=_fake_time, sleep=lambda *_a: None)
    with mock.patch.dict(sys.modules, {
        "ctypes": fake_ctypes,
        "win32gui": FakeGuiB,
        "win32con": fake_win32con,
    }), mock.patch.object(wx_window, "time", fake_time_mod), \
            mock.patch.object(wx_window, "list_active_monitors", lambda: []), \
            mock.patch.object(wx_window, "sanitize_normal_position", lambda *a: True), \
            mock.patch.object(wx_window, "window_belongs_to_wechat", lambda _h: False), \
            mock.patch.object(wx_window, "sink_window",
                              lambda h, *_a: sunk.append(h) or True), \
            mock.patch.object(wx_window, "restore_foreground_safely",
                              lambda *a, **k: restored.append((a, k)) or True):
        ok = wx_window._reveal_hidden_main_window(
            9001, log=lambda *_: None, verify_ready=True,
            responsive_fn=lambda _h, timeout_ms=400: True)
    assert ok is False
    cmds = [c for _h, c in shown]
    assert 9 in cmds and 7 in cmds
    assert 4 not in cmds
    assert sunk == []
    assert restored and restored[-1][0][0] == 5555


def test_ensure_popout_windows_defers_when_desktop_locked():
    reveal_calls = []
    gui_calls = []
    res = wx_window.ensure_popout_windows(
        [{"chat": "示例群X", "chat_id": "999@chatroom"}],
        cfg={"优先独立子窗": True},
        enum_fn=lambda _l=None: [],
        locked_fn=lambda _l=None: True,
        reveal_fn=lambda h, _l=None: reveal_calls.append(h),
        gui_factory=lambda: gui_calls.append(1),
        snapshot_fn=lambda _l=None: (_ for _ in ()).throw(
            AssertionError("锁屏时不应快照/触碰主窗")),
    )
    assert res["ok"] is False and res["defer"] is True
    assert res["defer_kind"] == "locked"
    assert reveal_calls == [] and gui_calls == []


def test_ensure_popout_windows_minimized_safe_reveal_and_lazy_gui_restore_on_error():
    from unittest import mock

    events = []
    cursors = []

    def _common(**overrides):
        kw = dict(
            cfg={"优先独立子窗": True, "副屏常驻": True,
                 "全屏护航": False, "用户活跃避让": False},
            enum_fn=lambda _l=None: [],
            snapshot_fn=lambda _l=None: {
                "hwnd": 9001, "visible": True, "iconic": True, "foreground": 5555},
            responsive_fn=lambda h, timeout_ms=400: events.append(("responsive", h)) or True,
            reveal_fn=lambda h, _l=None: events.append(("reveal", h)) or True,
            ready_fn=lambda h: events.append(("ready", h)) or True,
            popout_one_fn=lambda chat, **_k: events.append(("popout", chat)) or {
                "ok": True, "hwnd": 9101, "already": False},
            park_one_fn=lambda h, **k: events.append(("park_one", h)),
            park_all_fn=lambda _c, _l=None: events.append(("park_all",)),
            restore_fn=lambda snap, **_k: events.append(("restore", snap["hwnd"])),
            locked_fn=lambda _l=None: False,
            sleep=lambda _s: None,
        )
        kw.update(overrides)
        return kw

    with mock.patch.object(wx_window, "remember_cursor", lambda: (10, 10)), \
            mock.patch.object(wx_window, "restore_cursor",
                              lambda pos: cursors.append(pos)):
        res = wx_window.ensure_popout_windows(
            [{"chat": "示例群A", "chat_id": "100@chatroom"}],
            **_common(
                gui_factory=lambda: events.append(("gui_factory",)) or object(),
                uia_factory=lambda: events.append(("uia_factory",)) or object(),
            )
        )
    assert res["ok"] is True
    keys = [e[0] for e in events]
    for a, b in (("responsive", "reveal"), ("reveal", "ready"), ("ready", "gui_factory"),
                 ("gui_factory", "uia_factory"), ("uia_factory", "popout"),
                 ("popout", "park_one"), ("park_one", "restore")):
        assert keys.index(a) < keys.index(b), (a, b, keys)
    assert cursors

    # 异常路径：gui_factory 抛错，restore_fn 与 restore_cursor 仍在 finally 中执行
    events.clear()
    cursors.clear()

    def _boom_gui():
        events.append(("gui_factory",))
        raise RuntimeError("gui boom")

    with mock.patch.object(wx_window, "remember_cursor", lambda: (10, 10)), \
            mock.patch.object(wx_window, "restore_cursor",
                              lambda pos: cursors.append(pos)):
        try:
            wx_window.ensure_popout_windows(
                [{"chat": "示例群A", "chat_id": "100@chatroom"}],
                **_common(gui_factory=_boom_gui, uia_factory=lambda: object())
            )
            raised = False
        except RuntimeError:
            raised = True
    assert raised is True
    keys = [e[0] for e in events]
    assert "gui_factory" in keys and "restore" in keys
    assert "popout" not in keys
    assert cursors

    # 未就绪路径：ready_fn False → defer main_unready，绝不调用 gui/popout，仍还原
    events.clear()
    cursors.clear()
    with mock.patch.object(wx_window, "remember_cursor", lambda: (10, 10)), \
            mock.patch.object(wx_window, "restore_cursor",
                              lambda pos: cursors.append(pos)):
        res = wx_window.ensure_popout_windows(
            [{"chat": "示例群A", "chat_id": "100@chatroom"}],
            **_common(
                ready_fn=lambda h: False,
                gui_factory=lambda: events.append(("gui_factory",)) or object(),
                uia_factory=lambda: events.append(("uia_factory",)) or object(),
            )
        )
    assert res["ok"] is False and res["defer"] is True
    assert res["defer_kind"] == "main_unready"
    keys = [e[0] for e in events]
    assert "gui_factory" not in keys and "popout" not in keys
    assert "restore" in keys
    assert cursors


def test_ensure_popout_windows_stops_mid_batch_when_user_resumes():
    from unittest import mock

    calls = []
    restored = []
    cursors = []
    with mock.patch.object(wx_window, "remember_cursor", lambda: (10, 10)), \
            mock.patch.object(wx_window, "restore_cursor",
                              lambda pos: cursors.append(pos)), \
            mock.patch("wx_win.popout._capture_input_baseline",
                       lambda sleep=None: {"tick": 1, "cursor": (10, 10)}):
        res = wx_window.ensure_popout_windows(
            [
                {"chat": "群1", "chat_id": "1@chatroom"},
                {"chat": "群2", "chat_id": "2@chatroom"},
                {"chat": "群3", "chat_id": "3@chatroom"},
            ],
            cfg={"优先独立子窗": True, "全屏护航": False,
                 "用户活跃避让": False, "副屏常驻": False},
            enum_fn=lambda _l=None: [],
            snapshot_fn=lambda _l=None: {
                "hwnd": 9001, "visible": True, "iconic": False, "foreground": 5555},
            locked_fn=lambda _l=None: False,
            popout_one_fn=lambda chat, **_k: calls.append(chat) or {
                "ok": True, "hwnd": 9100 + len(calls), "already": False},
            user_resumed_fn=lambda: (True, "cursor_moved"),
            restore_fn=lambda snap, **k: restored.append(snap["hwnd"]),
            sleep=lambda _s: None,
        )
    assert calls == ["群1"]
    assert res["defer"] is True and res["defer_kind"] == "user_resumed"
    assert [x["chat"] for x in res["opened"]] == ["群1"]
    assert restored == [9001]
    assert cursors


def test_ensure_popout_windows_circuit_breaks_on_main_not_ready_or_two_failures():
    # 第 1 个返回 main_window_not_ready → 立即止损，只调用 1 次
    calls = []
    res = wx_window.ensure_popout_windows(
        [{"chat": "群%d" % i, "chat_id": "%d@chatroom" % i} for i in range(1, 5)],
        cfg={"优先独立子窗": True, "全屏护航": False,
             "用户活跃避让": False, "副屏常驻": False},
        check_idle=False,
        enum_fn=lambda _l=None: [],
        snapshot_fn=lambda _l=None: {"hwnd": 9001, "visible": True, "iconic": False},
        popout_one_fn=lambda chat, **_k: calls.append(chat) or {
            "ok": False, "reason": "main_window_not_ready"},
        restore_fn=lambda *_a, **_k: None,
    )
    assert len(calls) == 1
    assert res["defer"] is False and res["ok"] is False

    # 连续失败 2 次 → 止损，只调用 2 次
    calls = []
    res = wx_window.ensure_popout_windows(
        [{"chat": "群%d" % i, "chat_id": "%d@chatroom" % i} for i in range(1, 5)],
        cfg={"优先独立子窗": True, "全屏护航": False,
             "用户活跃避让": False, "副屏常驻": False},
        check_idle=False,
        enum_fn=lambda _l=None: [],
        snapshot_fn=lambda _l=None: {"hwnd": 9001, "visible": True, "iconic": False},
        popout_one_fn=lambda chat, **_k: calls.append(chat) or {
            "ok": False, "reason": "menu_item_not_found"},
        restore_fn=lambda *_a, **_k: None,
    )
    assert len(calls) == 2
    assert res["defer"] is False and res["ok"] is False


def test_restore_main_window_after_popout_uses_showminnoactive_and_respects_user_focus():
    import types
    from unittest import mock

    shown = []
    events = []
    fg_state = {"hwnd": 7777}

    class FakeWin32Gui:
        @staticmethod
        def ShowWindow(h, cmd):
            shown.append((h, cmd))
            events.append(("show", cmd))

    fake_ctypes = types.SimpleNamespace(
        windll=types.SimpleNamespace(user32=types.SimpleNamespace(
            GetForegroundWindow=lambda: fg_state["hwnd"],
        )))

    def _patches():
        return (
            mock.patch.dict(sys.modules, {
                "ctypes": fake_ctypes, "win32gui": FakeWin32Gui}),
            mock.patch.object(
                wx_window, "sink_window",
                lambda h, *_a: events.append(("sink", h)) or True),
            mock.patch.object(
                wx_window, "restore_foreground_safely",
                lambda h, *_a, **_k: events.append(("restore_fg", h)) or True),
            mock.patch.object(wx_window, "window_belongs_to_wechat", lambda _h: False),
            mock.patch.object(
                wx_window, "_snapshot_restore_foreground",
                lambda s: events.append(("snapshot_restore",)) or True),
        )

    # 原最小化：sink → 还焦点 → ShowWindow(7)（非 6）
    ps = _patches()
    for p in ps:
        p.start()
    try:
        wx_window._restore_main_window_after_popout(
            {"hwnd": 9001, "visible": True, "iconic": True, "foreground": 5555},
            log=lambda *_: None)
    finally:
        for p in reversed(ps):
            p.stop()
    assert [c for _h, c in shown] == [7]
    ev = [e[0] for e in events]
    assert ev.index("sink") < ev.index("restore_fg") < ev.index("show")

    # 原托盘隐藏：ShowWindow(0)
    shown.clear()
    events.clear()
    ps = _patches()
    for p in ps:
        p.start()
    try:
        wx_window._restore_main_window_after_popout(
            {"hwnd": 9001, "visible": False, "iconic": False, "foreground": 5555},
            log=lambda *_: None)
    finally:
        for p in reversed(ps):
            p.stop()
    assert [c for _h, c in shown] == [0]

    # 用户中途切回主窗：不强制藏回
    shown.clear()
    events.clear()
    fg_state["hwnd"] = 9001
    ps = _patches()
    for p in ps:
        p.start()
    try:
        wx_window._restore_main_window_after_popout(
            {"hwnd": 9001, "visible": True, "iconic": True, "foreground": 5555},
            log=lambda *_: None, user_interrupted=True)
    finally:
        for p in reversed(ps):
            p.stop()
    assert shown == []
    assert events == []


def test_popout_chat_window_precheck_blocks_unready_uia():
    from unittest import mock

    class FakeUia:
        def __getattr__(self, name):
            raise AssertionError("主窗未就绪时绝不能访问 UIA: %s" % name)

    with mock.patch.object(wx_window, "find_main_window", lambda _l=None: 9001):
        res = wx_window.popout_chat_window(
            "示例群A", chat_id="100@chatroom", uia=FakeUia(),
            enum_fn=lambda _l=None: [], ready_fn=lambda _h: False,
            log=lambda *_: None, sleep=lambda _s: None)
    assert res["ok"] is False and res["reason"] == "main_window_not_ready"


def test_popout_auto_guard_retry_cooldown_after_failure():
    import wx_ops

    guard = wx_ops.PopoutAutoGuard(cooldown_sec=120.0, retry_cooldown_sec=180.0)
    assert guard.try_begin(main_pid=5000, pids=[5000], now=100.0) == (True, "startup")
    guard.finish(main_pid=5000, pids=[5000], succeeded=False, now=110.0)
    assert guard.last_main_pid is None
    assert guard.try_begin(main_pid=5000, pids=[5000], now=140.0) == (
        False, "retry_cooldown")
    assert guard.try_begin(main_pid=5000, pids=[5000], now=300.0) == (
        True, "startup")


def test_refresh_config_auto_cleanup_default_60_and_retired_split_key():
    import wechat_bridge as wb

    old_http = wb.http_json
    old_disk = wb._读磁盘配置
    old_cfg = wb.CFG
    old_ts = wb.CFG_TS
    old_aliases = wb.ALIASES
    try:
        assert wb.CFG.get("自动清理天数") == 60
        wb._读磁盘配置 = lambda: {}
        wb.http_json = lambda _path: {"配置": {}}
        assert wb.refresh_config() is True
        assert wb.CFG.get("自动清理天数") == 60
        assert "拆条上限" not in wb.CFG

        wb.http_json = lambda _path: {"配置": {"自动清理天数": 15, "拆条上限": 26}}
        assert wb.refresh_config() is True
        assert wb.CFG.get("自动清理天数") == 15
        assert "拆条上限" not in wb.CFG, "退役键 拆条上限 不应再被读取"
    finally:
        wb.http_json = old_http
        wb._读磁盘配置 = old_disk
        wb.CFG = old_cfg
        wb.CFG_TS = old_ts
        wb.ALIASES = old_aliases


def test_batch_rows_cap_and_retired_split_limit_source():
    src = _read_bridge_combined_source()
    assert 'b["rows"] = b["rows"][-100:]' in src
    assert 'CFG.get("拆条上限' not in src
    assert '"拆条上限":' not in src
    assert 'max_age_days=CFG.get("自动清理天数", 60)' in src


def test_build_batch_image_details_mixed_image_and_sticker_keeps_order():
    """混批 1 张普通图片 + 1 个原生表情包：图片明细按原始顺序保留各自 wxKind。"""
    import tempfile
    import wechat_bridge as wb

    with tempfile.TemporaryDirectory() as td:
        p_img = os.path.join(td, "截图.png")
        p_stk = os.path.join(td, "表情包.gif")
        for p, data in ((p_img, b"image-bytes"), (p_stk, b"gif-bytes")):
            with open(p, "wb") as f:
                f.write(data)
        d_img = wb.build_image_detail(p_img, "image", sender="群友甲")
        d_stk = wb.build_image_detail(p_stk, "sticker", sender="群友乙")
        rows = [
            {
                "谁": "群友甲",
                "图": [p_img],
                "图型": "图片",
                "图明细": [d_img],
                "表情引用": [],
            },
            {
                "谁": "群友乙",
                "图": [p_stk],
                "图型": "表情包",
                "图明细": [d_stk],
                "表情引用": [{
                    "handle": d_stk["handle"], "path": p_stk,
                    "md5": d_stk["md5"], "kind": "sticker",
                }],
            },
        ]
        details = wb.build_batch_image_details(rows, limit=3)
        assert [d["path"] for d in details] == [p_img, p_stk]
        assert [d["wxKind"] for d in details] == ["image", "sticker"]
        assert details[0]["handle"] == ""
        assert isinstance(details[0]["staticMemeCandidate"], bool)
        assert details[1]["handle"] == d_stk["handle"]
        assert details[1]["sender"] == "群友乙"

        # 即便同批标量 图片类型 被归为表情包，逐图明细也不能互相覆盖
        mixed = wb.build_batch_image_details(rows, limit=1)
        assert len(mixed) == 1 and mixed[0]["wxKind"] == "image"


def test_refresh_config_preserves_explicit_zero_batch_and_group_config():
    import wechat_bridge as wb

    keys = ["群回复间隔秒", "群每小时上限", "群过期秒", "批最短秒", "批静默秒", "批最长秒", "批过期秒"]
    old_http = wb.http_json
    old_disk = wb._读磁盘配置
    old_cfg = wb.CFG
    old_ts = wb.CFG_TS
    old_aliases = wb.ALIASES
    try:
        wb._读磁盘配置 = lambda: {}
        wb.http_json = lambda _path: {"配置": {k: 0 for k in keys}}
        assert wb.refresh_config() is True
        for k in keys:
            assert wb.CFG.get(k) == 0.0, k
    finally:
        wb.http_json = old_http
        wb._读磁盘配置 = old_disk
        wb.CFG = old_cfg
        wb.CFG_TS = old_ts
        wb.ALIASES = old_aliases


def test_refresh_config_uses_lite_state_and_caps_long_poll_25():
    import wechat_bridge as wb

    calls = []
    old_http = wb.http_json
    old_disk = wb._读磁盘配置
    old_cfg = wb.CFG
    old_ts = wb.CFG_TS
    old_aliases = wb.ALIASES
    try:
        wb._读磁盘配置 = lambda: {}

        def _fake_http(path):
            calls.append(path)
            return {"配置": {"长轮询秒": 120}}

        wb.http_json = _fake_http
        assert wb.refresh_config() is True
        assert calls == ["/dsh-wechat-bridge/state?lite=1"]
        assert wb.CFG.get("长轮询秒") == 25

        wb.http_json = lambda _path: {"配置": {"长轮询秒": 12}}
        assert wb.refresh_config() is True
        assert wb.CFG.get("长轮询秒") == 12
    finally:
        wb.http_json = old_http
        wb._读磁盘配置 = old_disk
        wb.CFG = old_cfg
        wb.CFG_TS = old_ts
        wb.ALIASES = old_aliases

    # 初始 CFG 也需带齐缺省键，避免首刷前访问缺键
    expected = {
        "绑定名": [], "活跃群": [],
        "群回复间隔秒": 30.0, "群每小时上限": 6.0, "群过期秒": 90.0,
        "AI乒乓防线": True, "AI乒乓账号": frozenset(),
        "AI乒乓上限": 2, "AI乒乓冷却秒": 300.0,
    }
    for k, v in expected.items():
        assert k in wb.CFG, k
        assert wb.CFG[k] == v, (k, wb.CFG[k])


def test_build_batch_image_details_reuses_existing_detail_without_pillow():
    import tempfile
    import wechat_bridge as wb

    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "复用表情包.gif")
        with open(p, "wb") as f:
            f.write(b"gif-bytes")
        orig = {
            "path": p, "wxKind": "sticker", "handle": "keep1234",
            "md5": "keepmd5", "sender": "原发送人",
            "staticMemeCandidate": False,
        }
        old_build = wb.build_image_detail
        old_static = wb.is_static_meme_candidate
        try:
            def _boom(*_a, **_k):
                raise AssertionError("已有合法明细时不应重调 build_image_detail")

            wb.build_image_detail = _boom
            wb.is_static_meme_candidate = _boom
            rows = [{
                "谁": "群友甲",
                "图": [p],
                "图型": "表情包",
                "图明细": [orig],
                "表情引用": [{
                    "handle": "other999", "path": p, "md5": "othermd5",
                    "kind": "sticker",
                }],
            }]
            details = wb.build_batch_image_details(rows, limit=3)
            assert len(details) == 1
            assert details[0] is not orig
            assert details[0] == orig
            assert details[0]["handle"] == "keep1234"
            assert details[0]["md5"] == "keepmd5"
            assert orig["handle"] == "keep1234"

            # 缺失的 sender/handle/md5 可从 row / ref 补齐，但仍不调用 build_image_detail
            sparse = {"path": p, "wxKind": "sticker"}
            rows2 = [{
                "谁": "群友乙", "图": [p], "图型": "表情包",
                "图明细": [sparse],
                "表情引用": [{
                    "handle": "fill5678", "path": p, "md5": "fillmd5",
                    "kind": "sticker",
                }],
            }]
            filled = wb.build_batch_image_details(rows2, limit=3)
            assert filled[0]["sender"] == "群友乙"
            assert filled[0]["handle"] == "fill5678"
            assert filled[0]["md5"] == "fillmd5"
        finally:
            wb.build_image_detail = old_build
            wb.is_static_meme_candidate = old_static


def test_ordered_batch_buckets_evict_oldest_keep_latest_250():
    import re
    import textwrap

    src = _read_bridge_combined_source()
    for name in ("批已发言", "批已记", "批点名"):
        assert "%s = {}" % name in src
        assert "%s.add(" % name not in src
        assert "%s.clear()" % name not in src
        pat = re.compile(
            (
                r"[ \t]*%s\[batchId\] = True\n"
                r"[ \t]*if len\(%s\) > 500:\n"
                r"[ \t]*for _old_bid in list\(%s\.keys\(\)\)\[:-250\]:\n"
                r"[ \t]*%s\.pop\(_old_bid, None\)"
            ) % (name, name, name, name),
            re.M,
        )
        m = pat.search(src)
        assert m is not None, name
        code = textwrap.dedent(m.group(0))
        ns = {name: {}, "batchId": ""}
        for i in range(501):
            ns["batchId"] = "b-%d" % i
            exec(code, ns)
        bucket = ns[name]
        assert len(bucket) == 250, (name, len(bucket))
        assert "b-0" not in bucket and "b-250" not in bucket
        assert list(bucket.keys())[0] == "b-251"
        assert list(bucket.keys())[-1] == "b-500"


def test_prewarm_skip_when_backoff_or_pingpong_muted_unless_at_me():
    import wechat_bridge as wb

    old_cfg = wb.CFG
    old_cache = dict(wb._图片体检缓存)
    try:
        wb.CFG = dict(old_cfg, AI乒乓防线=True)
        now = 2_000_000_000.0
        # 连续 2 批 [不回] 进入退避：未点名跳过预热，点名仍预热
        assert wb._预热应跳过("示例群", False, now, {"示例群": 2}, {}) is True
        assert wb._预热应跳过("示例群", True, now, {"示例群": 2}, {}) is False
        # AI 乒乓停火冷却中：未点名跳过
        muted = {"示例群": {"muted_until": now + 60}}
        assert wb._预热应跳过("示例群", False, now, {}, muted) is True
        assert wb._预热应跳过("示例群", True, now, {}, muted) is False
        # 冷却已过期/未启用不跳过
        expired = {"示例群": {"muted_until": now - 1}}
        assert wb._预热应跳过("示例群", False, now, {}, expired) is False
        wb.CFG["AI乒乓防线"] = False
        assert wb._预热应跳过("示例群", False, now, {}, muted) is False

        src = _read_bridge_combined_source()
        assert '_跳过预热 = _预热应跳过(chat, at_me, now, 批退避, 批乒乓态)' in src
        assert 'if 图 and CFG.get("看图", True) is not False and not _跳过预热:' in src
    finally:
        wb.CFG = old_cfg
        wb._图片体检缓存.clear()
        wb._图片体检缓存.update(old_cache)


def test_auto_popout_returns_true_and_syncs_precheck_health():
    src = open(os.path.join(BRIDGE, "wx_outbox.py"), "r", encoding="utf-8").read()
    assert "threading.Thread(target=_worker, daemon=True).start()\n        return True" in src
    assert "health.set_popouts(popout_display_names(pre_windows))" in src
    assert "pre_plan = plan_missing_popouts(\n                        targets, pre_windows, blocked_fn=_子窗目标是否屏蔽" in src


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
