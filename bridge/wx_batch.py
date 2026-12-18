# -*- coding: utf-8 -*-
"""群批量的纯逻辑：按「是不是主人」分组、拼正文、排发送计划。

从 wechat_bridge.py 里抽出来，只为能单独测 —— 那边是 2800 行的单文件。
不放任何 I/O：不读配置、不发请求、不写日志。
"""

import html
import json
import math
import os
import time

import re

HINT_MENTION = "（有人点你名了，必须回。）"
HINT_MIXED_OWNER = (
    "（注意：同批里还有其他群友发言已省略；主人可能正在回复别人。"
    "如果没点名你，或明显是在跟别人聊，直接回 [不回]，别抢话。）"
)
HINT_PLAIN = "（攒着发你的；想接就短说或连发几句，不写长篇大论，不接回 [不回]）"

# 「[不回]」的几种写法：方括号、中文六角括号，中间允许空格
SILENCE_MARK = re.compile(r"[\[【]\s*不回\s*[\]】]")
# 只剩标点也算沉默：整条去掉这些之后是空或「不回」
SILENCE_KEEP = re.compile(r"[\s\[\]【】（）()<>《》,，。.!！?？~～、:：;；\"'“”‘’`*_-]")

# 微信群标题末尾的人数：「群名 (12)」「群名（12）」。只剥末尾，群名中间带括号不动。
CHAT_COUNT_TAIL = re.compile(r"\s*[\(（]\s*\d+\s*[\)）]\s*$")
# 微信超长群名会被截断成「前缀...」或「前缀…」。
CHAT_ELLIPSIS_TAIL = re.compile(r"(?:\.{3,}|…+)\s*$")
# 输入框 Name 的语音输入尾巴（与 wechatauto 的 CHAT_NAME_TAIL 保持同一形状）。
CHAT_NAME_VOICE_TAIL = re.compile(r"(?:(?:长按|按住)鼠标\s*)?语音输入(?:文字)?$")
# 微信 4.2 主窗输入框 / 搜索框 / 按钮的 Name 是控件占位词，不是会话标题。
CHAT_TITLE_PLACEHOLDERS = frozenset({
    "", "输入", "输入...", "输入…", "输入消息",
    "搜索", "搜索...", "搜索…", "搜索联系人", "搜索聊天记录",
    "发送", "发送(S)", "聊天信息", "微信", "WeChat", "Weixin",
    "按住鼠标 语音输入文字", "长按鼠标 语音输入", "语音输入", "语音输入文字",
})


def _split_aliases(value):
    """把 list / 逗号（中英文）/ 换行分隔的字符串洗成去空名字列表。"""
    if value is None:
        return []
    if isinstance(value, (str, bytes)):
        values = [value]
    else:
        try:
            values = list(value)
        except TypeError:
            values = [value]
    out = []
    for item in values:
        for part in re.split(r"[,，\n\r]+", str(item or "")):
            name = part.strip()
            if name:
                out.append(name)
    return out


def resolve_mention_aliases(cfg_aliases, cli_aliases=None):
    """合并「点名触发词」配置与 CLI --aliases：去重、去空、保留顺序。

    cfg_aliases 兼容 list 或逗号 / 中文逗号 / 换行分隔的字符串。
    """
    out = []
    for name in _split_aliases(cfg_aliases) + _split_aliases(cli_aliases):
        if name not in out:
            out.append(name)
    return out


# 可选前置 @某人：兼容昵称内带空格（如「@Fish Rice /状态」），仅当后续为 / 命令或用量的查账问句时才剥离
_RE_MASTER_MENTION_PREFIX = re.compile(
    r"^@[^\r\n/／]{1,32}?[\s\u2005]+(?=[/／]|(?:用量|花费|花了多少|花了多少钱|消耗|用了多少|token|tokens)\s*$)",
    re.IGNORECASE,
)
_RE_MASTER_AT_FALLBACK = re.compile(r"^@[^\s/／]{1,32}\s+")

_RE_MASTER_PERSONA_CMD = re.compile(
    r"^[/／](?:人设|角色|persona)(?:\s+(.*))?$",
    re.IGNORECASE,
)
_RE_MASTER_HELP_CMD = re.compile(
    r"^[/／](?:\?|？|help|帮助|命令|指令)$",
    re.IGNORECASE,
)
_RE_MASTER_STATUS_CMD = re.compile(
    r"^[/／](?:状态|status)$",
    re.IGNORECASE,
)
_RE_MASTER_MUTE_CMD = re.compile(
    r"^[/／](?:静音|闭嘴|免打扰|mute)(?:\s+(.*))?$",
    re.IGNORECASE,
)
_RE_USAGE_QUERY_CMD = re.compile(
    r"^[/／]?(?:用量|花费|花了多少|花了多少钱|消耗|用了多少|token|tokens)\s*$",
    re.IGNORECASE,
)
_RE_MASTER_ROTATE_CMD = re.compile(
    r"^[/／](?:新会话|换房|new|rotate)"
    r"(?:\s+(?:清空|干净|不带记忆|纯新|无记忆|clean|fresh|全部|全换|所有|all)){0,2}$",
    re.IGNORECASE,
)
_RE_MASTER_MUTE_UNMUTE = re.compile(r"^(?:恢复|取消|解除|关闭|off|unmute|resume|0)$", re.IGNORECASE)
_RE_MASTER_MUTE_DURATION = re.compile(
    r"^(\d+(?:\.\d+)?)\s*(m|min|mins|分|分钟|h|hr|hrs|小时)?$",
    re.IGNORECASE,
)
_PERSONA_CMD_GLOBAL = frozenset({"全局", "默认会话", "global"})
_PERSONA_CMD_ALL = frozenset({"全部", "全换", "所有", "all"})
_PERSONA_CMD_GROUP = frozenset({"带群记忆", "保留群记忆", "群记忆", "group"})
_PERSONA_CMD_KEEP = frozenset({"保留记忆", "带记忆", "keep"})
_PERSONA_CMD_LIST = frozenset({"列表", "查看", "list", "ls"})


def _clean_master_body(text):
    """剥掉可选前置 @某人（兼容空格昵称）后的净命令文本，与 JS extractMasterCommandBody 对齐。"""
    s = str(text or "").replace("\u2005", " ").strip()
    if not s:
        return ""
    s = _RE_MASTER_MENTION_PREFIX.sub("", s, count=1).strip()
    s = _RE_MASTER_AT_FALLBACK.sub("", s, count=1).strip()
    return s


def _is_master_mute_command(s):
    """校验 /静音 命令语法与边界（无尾参=30 分钟；单尾参=恢复词或 1..1440 分钟）。"""
    m = _RE_MASTER_MUTE_CMD.match(s)
    if not m:
        return False
    tail = (m.group(1) or "").strip()
    if not tail:
        return True
    tokens = [t for t in tail.split() if t]
    if len(tokens) != 1:
        return False
    tok = tokens[0]
    if _RE_MASTER_MUTE_UNMUTE.match(tok):
        return True
    tm = _RE_MASTER_MUTE_DURATION.match(tok)
    if not tm:
        return False
    try:
        num = float(tm.group(1))
    except ValueError:
        return False
    unit = (tm.group(2) or "").lower()
    minutes = int(math.floor(num * (60 if unit in ("h", "hr", "hrs", "小时") else 1) + 0.5))
    return 1 <= minutes <= 1440


def is_fast_command(text, is_master=False):
    """单一入口：判断是否为可跳过管线秒直通宿主的快捷命令。

    - 纯查账问句（用量 / /用量 等）不限主人，一律命中；
    - 其余仅主人命中：帮助（/?）、状态（/状态）、静音（/静音）、换房（/新会话）、人设（/人设）。
    """
    s = _clean_master_body(text)
    if not s:
        return False
    if _RE_USAGE_QUERY_CMD.match(s):
        return True
    if not is_master:
        return False
    if _RE_MASTER_HELP_CMD.match(s):
        return True
    if _RE_MASTER_STATUS_CMD.match(s):
        return True
    if _is_master_mute_command(s):
        return True
    if _RE_MASTER_ROTATE_CMD.match(s):
        return True
    if is_master_persona_command(s):
        return True
    return False


def is_master_persona_command(text):
    """纯函数：判断一条微信原文是否为纯「/人设」主人快捷指令（供桥接秒直通宿主）。"""
    s = _clean_master_body(text)
    if not s:
        return False
    m = _RE_MASTER_PERSONA_CMD.match(s)
    if not m:
        return False
    tail = (m.group(1) or "").strip()
    if not tail:
        return True
    tokens = [t for t in tail.split() if t]
    if len(tokens) > 4:
        return False
    scope = ""
    keep_group = False
    keep_dialog = False
    targets = []
    for tok in tokens:
        low = tok.lower()
        if low in _PERSONA_CMD_GLOBAL:
            if scope and scope != "default":
                return False
            scope = "default"
        elif low in _PERSONA_CMD_ALL:
            if scope and scope != "all":
                return False
            scope = "all"
        elif low in _PERSONA_CMD_GROUP:
            keep_group = True
        elif low in _PERSONA_CMD_KEEP:
            keep_dialog = True
        else:
            targets.append(tok)
    if len(targets) != 1:
        return False
    if targets[0].lower() in _PERSONA_CMD_LIST and (scope or keep_group or keep_dialog):
        return False
    return True


def normalize_chat_mention_map(raw):
    """归一化宿主 /state 下发的「人设点名映射」，脏输入安全回退空结构。"""
    if not isinstance(raw, dict):
        return {"byChat": {}, "defaultWords": [], "masterSwitchWords": []}
    raw_by_chat = raw.get("byChat")
    by_chat = {}
    if isinstance(raw_by_chat, dict):
        for k, v in raw_by_chat.items():
            chat_key = str(k or "").strip()
            if chat_key:
                by_chat[chat_key] = resolve_mention_aliases(v)
    return {
        "byChat": by_chat,
        "defaultWords": resolve_mention_aliases(raw.get("defaultWords")),
        "masterSwitchWords": resolve_mention_aliases(raw.get("masterSwitchWords")),
    }


def resolve_chat_mention_aliases(global_aliases, mention_map, chat="", chat_id="", is_master_sender=False):
    """按聊天当前生效人设计算群内点名触发词；群友严格隔离，主人可额外并入切人设词走快通道。"""
    mm = normalize_chat_mention_map(mention_map)
    by_chat = mm["byChat"]
    c_name = str(chat or "").strip()
    c_id = str(chat_id or "").strip()
    if c_name and c_name in by_chat:
        persona_words = by_chat[c_name]
    elif c_id and c_id in by_chat:
        persona_words = by_chat[c_id]
    else:
        persona_words = mm["defaultWords"]
    merged = resolve_mention_aliases(global_aliases, persona_words)
    if is_master_sender and mm["masterSwitchWords"]:
        merged = resolve_mention_aliases(merged, mm["masterSwitchWords"])
    return merged


def has_mention_alias(text, aliases):
    """判断消息原文是否命中任一唤醒词/触发词（ASCII 字母不区分大小写）。"""
    raw = str(text or "")
    if not raw or not aliases:
        return False
    low = raw.lower()
    for alias in aliases:
        token = str(alias or "").strip()
        if token and token.lower() in low:
            return True
    return False


def build_self_names(aliases, nick_name="", remark=""):
    """拼出本机自称：触发词 + 当前微信昵称 + 备注 + 通用的「自己」。

    不再内置任何产品向昵称；去重去空并保留首次出现顺序。
    """
    if isinstance(aliases, (str, bytes)):
        values = [aliases]
    else:
        try:
            values = list(aliases or [])
        except TypeError:
            values = []
    out = []
    for item in values + [nick_name, remark, "自己"]:
        name = str(item or "").strip()
        if name and name not in out:
            out.append(name)
    return out


def _clean_chat_title(text):
    """会话标题规范化：去首尾空白，再剥掉末尾的人数括号。"""
    s = str(text or "").strip()
    if not s:
        return ""
    return CHAT_COUNT_TAIL.sub("", s).strip()


def is_placeholder_chat_title(text):
    """会话标题候选是否是控件占位词/空串，而非真实会话名。

    微信 4.2 主窗 ``chat_input_field.Name`` 只是「输入」，不能再被当成当前
    会话标题。先剥掉语音输入尾巴与人数括号，再和占位词表精确比较。
    """
    s = _clean_chat_title(text)
    if not s:
        return True
    s = CHAT_NAME_VOICE_TAIL.sub("", s).strip()
    if not s:
        return True
    return s in CHAT_TITLE_PLACEHOLDERS


def pick_chat_title(candidates):
    """从候选控件 Name 里挑第一个真实会话标题；全是占位词返回空串。"""
    for value in candidates or []:
        if not is_placeholder_chat_title(value):
            return _clean_chat_title(value)
    return ""


def _chat_candidates(target_chat, aliases):
    """目标会话名 + 别名，逐个规范化、去重、去空。"""
    if isinstance(aliases, str):
        values = [aliases]
    else:
        try:
            values = list(aliases or [])
        except TypeError:
            values = []
    out = []
    for v in [target_chat] + values:
        n = _clean_chat_title(v)
        if n and n not in out:
            out.append(n)
    return out


def chat_target_matches(actual_name, target_chat, aliases=None):
    """发送前核对「当前打开的会话」是不是目标会话。

    返回 (ok, reason)：
      - (True, "精确匹配")
      - (True, "截断前缀匹配")：微信把超长群名截成「前缀.../…」，前缀 >= 4 字
      - (False, "会话不匹配: ...")：明确落在另一个会话
      - (None, "读不到当前会话名")：actual 为空，由调用方结合 open_chat 是否报错决定

    aliases 是同一会话的其它显示名（备注 / 群名 / wxid 对应的显示名等）。
    纯函数，不碰 UIA、不读库。
    """
    raw_actual = str(actual_name or "").strip()
    actual = _clean_chat_title(raw_actual)
    candidates = _chat_candidates(target_chat, aliases)
    if not actual:
        return None, "读不到当前会话名"
    # 先精确比对目标名/别名：真实联系人/群名就叫「输入」「搜索」时也必须放行。
    if actual in candidates:
        return True, "精确匹配"
    m = CHAT_ELLIPSIS_TAIL.search(actual)
    if m:
        prefix = actual[:m.start()].strip()
        if len(prefix) >= 4 and any(c.startswith(prefix) for c in candidates):
            return True, "截断前缀匹配"
    if is_placeholder_chat_title(actual):
        # 精确/截断前缀都不匹配时，「输入」「搜索」才按控件占位词处理；
        # 让调用方结合 open_chat 是否报错决定，而不是误报防发错群。
        return None, "读不到当前会话名"
    return False, "会话不匹配: 实际「%s」!= 目标「%s」" % (
        raw_actual, str(target_chat or "").strip())


# ---------- 微信独立聊天子窗（mmui::ChatSingleWindow） ----------
# 2026-11-30：微信 4.x 会把私聊/群聊拆成独立窗口。独立窗自带 chat_input_field，
# 不需要主窗的搜索/会话列表，能绕开「切会话要抢前台」的最大一块。这里只做纯匹配，
# 窗口枚举和 UIA 留在 wechat_bridge.py。

POPOUT_MAIN_CLASS = "mmui::MainWindow"
POPOUT_CLASS = "mmui::ChatSingleWindow"
POPOUT_AID_PREFIX = "ChatSingleWindow"


def _窗口字段(w, key):
    """窗口 dict 里取一个字符串字段；坏数据一律当空。"""
    try:
        return str((w or {}).get(key) or "").strip()
    except Exception:
        return ""


def _是独立聊天窗(w):
    """只认独立聊天窗，明确排除主窗。"""
    if not isinstance(w, dict):
        return False
    cls = _窗口字段(w, "class_name")
    if cls == POPOUT_MAIN_CLASS:
        return False
    aid = _窗口字段(w, "automation_id")
    return cls == POPOUT_CLASS or aid.startswith(POPOUT_AID_PREFIX)


def match_popout_window(windows, target_chat, target_chat_id="", aliases=None):
    """在枚举到的微信窗口里找目标会话的独立聊天子窗。

    返回 (window, reason)：
      - 先按 AutomationId 精确命中（``ChatSingleWindow + chat_id``）；
      - 否则逐个独立窗按 input_name（优先）、title 调 ``chat_target_matches``；
      - 没有命中返回 (None, "未找到匹配独立子窗")。
    纯函数，不碰 UIA。
    """
    target_chat_id = str(target_chat_id or "").strip()
    wins = [w for w in (windows or []) if _是独立聊天窗(w)]
    if target_chat_id:
        exact = POPOUT_AID_PREFIX + target_chat_id
        for w in wins:
            if _窗口字段(w, "automation_id") == exact:
                return w, "AutomationId精确匹配"
    for w in wins:
        for field in ("input_name", "title"):
            actual = _窗口字段(w, field)
            if not actual:
                continue
            ok, why = chat_target_matches(actual, target_chat, aliases)
            if ok is True:
                return w, why
    return None, "未找到匹配独立子窗"


def should_defer_for_user(idle_ms, waited_sec, threshold_ms=1500, max_wait_sec=5.0):
    """用户刚有输入、且还没等够上限 → 再避让一会儿。纯函数，方便单测。"""
    try:
        idle = float(idle_ms)
        waited = float(waited_sec)
        threshold = float(threshold_ms)
        max_wait = float(max_wait_sec)
    except (TypeError, ValueError):
        return False
    return idle < threshold and waited < max_wait


def validate_image_file(path):
    """发图前的纯文件校验：存在、是文件、大小 > 0。返回 (ok, reason)。"""
    p = str(path or "").strip()
    if not p:
        return False, "图片路径为空"
    try:
        if not os.path.exists(p):
            return False, "图片文件不存在"
        if not os.path.isfile(p):
            return False, "图片路径不是文件"
        size = os.path.getsize(p)
    except OSError as e:
        return False, "图片文件读不到: %s" % e
    if size <= 0:
        return False, "图片是空文件"
    return True, "ok"


def strip_silence(text):
    """摘掉 [不回] 沉默标记，返回 (剩下的话, 是不是沉默信号)。

    - 只写标记（带不带括号/标点）：("", True)
    - 标记混在话里：摘干净标记后的话, False
    - 普通的话：原样, False

    2026-11-29：以前两处判据不一致 —— 宿主「含标记就整条丢」（有用的话被吞），
    桥接「整条正好等于不回才不发」（字面 [不回] 漏进群）。统一成「摘掉标记，剩下照发」。
    """
    t = str(text or "")
    摘后 = SILENCE_MARK.sub("", t).strip()
    去标点 = SILENCE_KEEP.sub("", 摘后)
    if 去标点 == "" or 去标点 == "不回":
        return "", True
    return 摘后, False


# 微信在正文里塞的机器 id（`wxid_xxx:`）看着像乱码，洗掉
SENDER_WXID = re.compile(r"wxid_[0-9a-zA-Z_-]+[:：]?")
# @ 某人时，微信在名字后面跟的是 U+2005（四分之一空格），不是普通空格
AT_SPACER = "\u2005"


def clean_text(text):
    """群消息正文的清洗：只洗机器 id 和怪空格，**@ 的名字要留着**。

    2026-11-29：以前 `_AT_TAG = @[^\\s@]{1,24}` 把所有 @名字 都删了 ——
    她看不见 @ 的是谁；只发一句「@某个人」的消息还会被当成空消息整条丢掉。
    """
    t = SENDER_WXID.sub("", str(text or ""))
    t = t.replace(AT_SPACER, " ")
    return " ".join(t.split()).strip()


def image_paths_for(rows, limit=3):
    """这一组行里带的图（每人自己的图挂在自己的行上）。

    2026-11-29：以前图是「整批」一份，混合批全塞进主人包 —— 群友甲发的表情包
    被当成主人A发的（20:03 主人问「这边不是我发的图片」）。改成图跟人走。
    """
    out = []
    for r in rows or []:
        for p in (r.get("图") or []):
            if p and p not in out and len(out) < limit:
                out.append(p)
    return out


def split_by_owner(rows, is_master):
    """按发送者是不是主人分成两组：返回 (主人行, 外人行)。"""
    owner, other = [], []
    for r in rows:
        if is_master(r.get("sid") or "", r.get("谁") or ""):
            owner.append(r)
        else:
            other.append(r)
    return owner, other


def batch_text(chat, rows, hint):
    """一批行拼成给模型看的正文（格式与改造前一致）。"""
    lines = []
    for r in rows:
        t = r.get("t") or 0
        stamp = time.strftime("%H:%M", time.localtime(t)) if t else "??:??"
        lines.append("[%s] %s：%s" % (stamp, r.get("谁") or "某人", (r.get("文") or "（图）").strip()))
    return "（「%s」刚才在聊：\n%s\n）\n%s" % (chat, "\n".join(lines), hint)


def detect_account_mention(text, account_names=None, pat_at_me=False):
    """判断文本是否直接点名/拍到了当前本机微信号（昵称或备注名）。"""
    if pat_at_me:
        return True
    t = str(text or "").strip()
    if not t:
        return False
    names = []
    for name in (account_names or []):
        s = str(name or "").strip()
        if s and s not in names:
            names.append(s)
    for name in sorted(names, key=len, reverse=True):
        if ("@" + name) in t:
            return True
    return False


def hint_for(pkg, mixed, self_nick=""):
    """这一包的提示句：点名最优先，其次「混合批里的主人包」。"""
    if pkg.get("at_me"):
        nick = str(self_nick or "").strip()
        if pkg.get("account_at_me") and nick:
            return (
                "（有人点你名了：对方直接 @了／拍了拍当前微信号「%s」，"
                "是在叫此刻值班的你，必须回，别当成在喊别人。）" % nick
            )
        return HINT_MENTION
    if mixed and pkg.get("owner"):
        return HINT_MIXED_OWNER
    return HINT_PLAIN


def plan_packages(rows, is_master):
    """把一批行排成要发出去的包。

    - 只有一边：一包（行为与改造前一致）
    - 两边都有：主人包；外人那组有人点名时再补一包（工具关，排在后面）
    返回：[{"rows": [...], "owner": bool, "at_me": bool}, ...]
    """
    rows = list(rows or [])
    if not rows:
        return []
    owner, other = split_by_owner(rows, is_master)
    if not owner:
        return [{
            "rows": other, "owner": False,
            "at_me": any(r.get("at") for r in other),
            "account_at_me": any(bool(r.get("account_at")) for r in other),
        }]
    if not other:
        return [{
            "rows": owner, "owner": True,
            "at_me": any(r.get("at") for r in owner),
            "account_at_me": any(bool(r.get("account_at")) for r in owner),
        }]
    pkgs = [{
        "rows": owner, "owner": True,
        "at_me": any(r.get("at") for r in owner),
        "account_at_me": any(bool(r.get("account_at")) for r in owner),
    }]
    if any(r.get("at") for r in other):
        pkgs.append({
            "rows": other, "owner": False, "at_me": True,
            "account_at_me": any(bool(r.get("account_at")) for r in other),
        })
    return pkgs


# ---------- 群名片 → 个人昵称 ----------
# 2026-11-29：群里 @ 用的是**群名片**（「@群名片乙」），我们给她的署名是备注/个人昵称
# （「群友乙」）。同一个人两个名字，她会对不上号。做法：署名不动，只把正文里的
# @群名片 翻成 @个人昵称，这样她看到的名字始终只有一套。

AT_BOUNDARY = r"(?=$|[\s,，。.!！?？、:：;；)）】\]》）])"


def translate_at_names(text, mapping):
    """把正文里的 @群名片 换成 @个人昵称（mapping: 群名片 -> 个人昵称）。

    - 长名字先换（「群友甲」不会被「猫」抢先切开）
    - 不在 mapping 里的 @名字 原样留着
    - 名字后面必须跟空白/标点/结尾，避免把「@群友甲2」当成「@群友甲」
    """
    t = str(text or "")
    if not t or not mapping or "@" not in t:
        return t
    keys = sorted((k for k in mapping if k), key=len, reverse=True)
    if not keys:
        return t
    pattern = re.compile("@(?:" + "|".join(re.escape(k) for k in keys) + ")" + AT_BOUNDARY)
    return pattern.sub(lambda m: "@" + mapping.get(m.group(0)[1:], m.group(0)[1:]), t)


def parse_room_ext(buf):
    """微信 4 的 chat_room.ext_buffer：一串 protobuf 成员条目 → [(wxid, 群名片)]。

    结构（实测）：外层 field1(0x0a) 串起每个成员，成员内 field1=wxid、field2=群名片、field3=1。
    群名片为空表示这人没设群名片（用个人昵称）。解析不了就返回 []，调用方原样显示。
    """
    if not isinstance(buf, (bytes, bytearray, memoryview)):
        return []
    try:
        data = bytes(buf)
    except Exception:
        return []
    out = []

    def varint(b, i):
        v = 0
        shift = 0
        while i < len(b) and shift < 70:
            x = b[i]
            i += 1
            v |= (x & 0x7f) << shift
            if not (x & 0x80):
                return v, i, True
            shift += 7
        return v, i, False

    i = 0
    try:
        while i < len(data):
            if data[i] != 0x0a:
                break
            i += 1
            ln, i, ok = varint(data, i)
            if not ok or ln < 0 or ln > len(data) - i:
                break
            chunk = data[i:i + ln]
            i += ln
            wxid = ""
            name = ""
            j = 0
            corrupted = False
            while j < len(chunk):
                tag = chunk[j]
                j += 1
                wt = tag & 0x07
                if wt == 2:
                    l, j, ok = varint(chunk, j)
                    if not ok or l < 0 or l > len(chunk) - j:
                        corrupted = True
                        break
                    val = chunk[j:j + l]
                    j += l
                    if tag == 0x0a:
                        wxid = val.decode("utf-8", "replace")
                    elif tag == 0x12:
                        name = val.decode("utf-8", "replace")
                elif wt == 0:
                    _, j, ok = varint(chunk, j)
                    if not ok:
                        corrupted = True
                        break
                elif wt == 1:
                    if j + 8 > len(chunk):
                        corrupted = True
                        break
                    j += 8
                elif wt == 5:
                    if j + 4 > len(chunk):
                        corrupted = True
                        break
                    j += 4
                else:
                    break
            if corrupted and not wxid and not name:
                break
            out.append((wxid, name))
    except Exception:
        return out
    return out

def build_name_map(pairs, personal):
    """[(wxid, 群名片)] + {wxid: 个人昵称} → {群名片: 个人昵称}。

    跳过：群名片为空、同一群名片对应多个 wxid、群名片撞上别人的个人昵称。
    同一个人重复出现（群主常被列两次）不算歧义。
    """
    by_name = {}
    for wxid, gname in pairs or []:
        if not wxid:
            continue
        if gname:
            by_name.setdefault(gname, set()).add(wxid)
    昵称集 = set((personal or {}).values())
    mp = {}
    for gname, wxids in by_name.items():
        if len(wxids) != 1:
            continue
        wxid = next(iter(wxids))
        pname = (personal or {}).get(wxid) or ""
        if not pname or gname == pname:
            continue
        if gname in 昵称集 and gname != pname:
            continue
        # 目标昵称本身也是某个人的群名片：翻过去会跟那条 @ 撞名，干脆保留原文
        if pname in by_name and pname != gname:
            continue
        mp[gname] = pname
    return mp

# ---------- 群名片持久表 ----------
# 2026-11-29：微信的 chat_room.ext_buffer 只是缓存，会自己重写、经常缺人 ——
# 现读现用的话，名字一被微信抹掉就翻不了。所以学到就存下来：按 wxid 存，
# 改名=覆盖同一个 wxid 的「群名片」，旧名自然消失。

ROOM_NAME_TTL = 7 * 86400      # 7 天没在缓存里见到才删（缓存抽风不等于退群）


def merge_room_names(entries, pairs, personal, now):
    """把一次读到的 [(wxid, 群名片)] 并进已有的表（按 wxid 合并、改名覆盖）。"""
    out = {}
    if isinstance(entries, dict):
        for k, v in entries.items():
            if not k or not isinstance(v, dict):
                continue
            try:
                out[k] = dict(v)
            except Exception:
                continue
    now_v = _数(now, 0.0)
    personal_map = personal if isinstance(personal, dict) else {}
    try:
        pair_iter = list(pairs or [])
    except Exception:
        pair_iter = []
    for item in pair_iter:
        try:
            wxid, gname = item[0], item[1]
        except Exception:
            continue
        wxid = str(wxid or "").strip()
        if not wxid:
            continue
        gname = str(gname or "").strip()
        旧 = out.get(wxid) or {}
        if not isinstance(旧, dict):
            旧 = {}
        新 = dict(旧)
        新["群名片"] = gname if gname else (旧.get("群名片") or "")
        pname = personal_map.get(wxid)
        新["昵称"] = str(pname or 旧.get("昵称") or "")
        新["见过"] = now_v
        out[wxid] = 新
    return out


def prune_room_names(entries, now, ttl_sec=ROOM_NAME_TTL):
    """删掉太久没见过的成员（防止表无限长）。"""
    if not isinstance(entries, dict):
        return {}
    now_v = _数(now, 0.0)
    ttl = _数(ttl_sec, ROOM_NAME_TTL)
    if ttl < 0:
        ttl = 0.0
    out = {}
    for k, v in entries.items():
        if not k or not isinstance(v, dict):
            continue
        seen = _数(v.get("见过"), 0.0)
        if now_v - seen <= ttl:
            out[k] = v
    return out


def name_map_from_table(entries):
    """{群名片: 个人昵称}，规则同 build_name_map：空名 / 重名 / 撞别人昵称都不翻。"""
    by_name = {}
    personal = {}
    for wxid, e in (entries or {}).items():
        if not wxid:
            continue
        personal[wxid] = (e or {}).get("昵称") or wxid
        g = ((e or {}).get("群名片") or "").strip()
        if g:
            by_name.setdefault(g, set()).add(wxid)
    昵称集 = set(personal.values())
    mp = {}
    for g, wxids in by_name.items():
        if len(wxids) != 1:
            continue
        wxid = next(iter(wxids))
        pname = personal.get(wxid) or ""
        if not pname or g == pname:
            continue
        if g in 昵称集 and g != pname:
            continue
        # 目标昵称本身也是某个人的群名片：翻过去会跟那条 @ 撞名，干脆保留原文
        if pname in by_name and pname != g:
            continue
        mp[g] = pname
    return mp


AT_NAME = re.compile(r"@([^\s@,，。.!！?？、:：;；()（）\[\]【】<>《》\"'“”‘’]+)")


def at_names(text):
    """正文里出现的 @ 名字（去重、保序）。用来判断要不要去刷缓存。"""
    out = []
    for m in AT_NAME.finditer(str(text or "")):
        n = m.group(1)
        if n and n not in out:
            out.append(n)
    return out

# ---------- 批量节奏自适应（方案 A + B）----------
# 2026-11-30：批量群不再只有一套固定节奏。按「本批实时活跃度」分档，再叠加
# 「点名快通道」「热聊追问窗口」「[不回] 临时退避」。全部是纯计算，方便单测；
# 不读配置、不发请求、不写日志。基准参数仍由调用方从配置里传进来，**绝不改**
# 用户持久化的批最短秒 / 批静默秒 / 批最长秒。

TIER_FIXED = "固定"              # 批自适应关掉：严格用基准值
TIER_NORMAL = "常态"             # 本批 3~6 条
TIER_SLOW = "慢聊"               # 本批 1~2 条，且已静默 >= 批静默秒
TIER_FLOOD = "密群刷屏"           # 近 60 秒 >= 8 条，或 >= 3 人高频对线
TIER_HOT = "热聊追问"             # 伙伴刚发言后的 55 秒内有人接话（未触发连聊降温）
TIER_COOLDOWN = "连聊降温"         # 未被点名连续自发接话过多，主动放慢呼吸感
TIER_MENTION = "点名快通道"        # 本批有人 at_me

SLOW_MIN_SEC = 22.0              # 慢聊：最短等待 22 秒（叠加抖动后约 17~28 秒，不再机械快回）
HOT_MIN_SEC = 14.0               # 热聊：最短等待 14 秒（叠加抖动后约 11~18 秒）
HOT_WINDOW_SEC = 55.0            # 伙伴发言后 55 秒内算热聊（收紧，防和群内其他 AI 无限对飙）
HOT_COOLDOWN_STREAK = 2          # 未被点名连续自发接话满 2 轮，下一轮自动进入连聊降温
COOLDOWN_FACTOR = 1.4            # 连聊降温倍率：常态基准 ×1.4（上限 90 秒）
COOLDOWN_RESET_SEC = 180.0       # 超过 3 分钟没开口，连聊计数自动归零
# AI 乒乓防线：专治同群多 AI 无限互聊，同时不拉黑（真人顶号与群友聊天零影响）。
AI_PINGPONG_LIMIT = 2            # 与标记 AI 号纯互聊（无真人/主人插话）满 2 轮即停火
AI_PINGPONG_COOL_SEC = 300.0     # 停火默认冷却 5 分钟（主人发言或真人 @我 即解冻）
AI_PINGPONG_MAX_KEEP_ALIVE = 1   # 连续 [继续聊] 续聊上限；超限强制停火
MENTION_SILENCE_SEC = 5.0        # 点名：只要静默 5 秒就发
FLOOD_WINDOW_SEC = 60.0          # 刷屏看最近 60 秒
FLOOD_MSG_COUNT = 8              # 近 60 秒 >= 8 条 = 刷屏
FLOOD_SENDERS = 3                # 或 >= 3 人 …
FLOOD_SENDER_MSGS = 2            # … 每人至少 2 条 = 高频对线
FLOOD_SILENCE_SEC = 12.0         # 刷屏档：静默拉到 12 秒（区间 10~12）
FLOOD_MAX_SEC = 150.0            # 刷屏档：上限拉到 150 秒（区间 120~150）
BACKOFF_STREAK = 2               # 连续 2 批 [不回] 开始退避（需求允许 2~3）
BACKOFF_FACTOR = 1.5             # 最短等待 ×1.5
BACKOFF_MIN_CAP_SEC = 90.0       # 退避后的最短等待最多 90 秒
BACKOFF_IDLE_RESET_SEC = 15 * 60  # 群静默超过 15 分钟自动归零
JITTER_MAX = 0.25                # 批次拟人抖动上限 ±25%


def _数(v, 默认=0.0):
    try:
        d = float(默认)
    except Exception:
        d = 0.0
    if not math.isfinite(d):
        d = 0.0
    try:
        n = float(v)
    except Exception:
        return d
    if not math.isfinite(n):
        return d
    return n


def _整(v, 默认=0):
    try:
        d = int(默认)
    except Exception:
        d = 0
    try:
        f = float(v)
    except Exception:
        return d
    if not math.isfinite(f):
        return d
    try:
        return int(f)
    except Exception:
        return d


def recent_stats(recent, now, window=FLOOD_WINDOW_SEC):
    """最近 window 秒的活跃度：条数、发言人数、是否「>=3 人高频对线」。

    recent 是 [{"t": 消息时间, "sid": 发送人}, ...]；也接受 (t, sid) 元组。
    「高频对线」= 最近 window 秒里至少 3 个人，且每个人至少 2 条。
    """
    now = _数(now)
    window = max(0.0, _数(window))
    人数 = {}
    条数 = 0
    try:
        items = list(recent or [])
    except Exception:
        items = []
    for item in items:
        if isinstance(item, dict):
            t = _数(item.get("t"))
            sid = str(item.get("sid") or item.get("谁") or "")
        else:
            try:
                t, sid = item[0], item[1]
            except Exception:
                continue
            t = _数(t)
            sid = str(sid or "")
        龄 = now - t
        if t and 0 <= 龄 <= window:
            条数 += 1
            if sid:
                人数[sid] = 人数.get(sid, 0) + 1
    对线 = sum(
        1 for k, n in 人数.items()
        if k and n >= FLOOD_SENDER_MSGS
    ) >= FLOOD_SENDERS
    return {
        "count": 条数,
        "senders": len(人数),
        "high": 对线,
        "flood": 条数 >= FLOOD_MSG_COUNT or 对线,
    }


def batch_pacing(rows, now, 批最短秒, 批静默秒, 批最长秒, recent=None,
                 idle=0.0, last_spoke_at=0.0, backoff_streak=0, adaptive=True,
                 consecutive_replies=0, jitter=0.0, cooldown_streak=None):
    """算这一批「现在」该用的节奏。

    参数：
      rows                 本批行（带 t / at / sid）
      now                  当前时间
      批最短秒/批静默秒/批最长秒  用户配置的基准值（只读，不改）
      recent               最近收到的消息（调用方维护；不给就从 rows 推）
      idle                 本批最后一条消息到现在静默了多少秒
      last_spoke_at        伙伴上次在这个群实际发言的时间（0 = 没发过）
      backoff_streak       连续 [不回] 的批数
      adaptive             False = 严格退回基准值
      consecutive_replies  未被点名连续自发接话的轮数（满 cooldown_streak 轮触发连聊降温）
      jitter               本批固定随机抖动系数 [-0.25, +0.25]（默认 0.0 供纯单测）
      cooldown_streak      连聊降温阈值；None = 沿用 HOT_COOLDOWN_STREAK 向后兼容

    返回 dict：tier / min / silence / max / backoff / backoff_streak /
              backoff_reset / at_me / reason / stats / cooldown

    优先级：点名 > 刷屏 > 连聊降温 > 热聊 > 慢聊 > 常态。
    """
    now = _数(now)
    base_min = max(0.0, _数(批最短秒))
    base_silence = max(0.0, _数(批静默秒))
    base_max = max(0.0, _数(批最长秒))
    try:
        rows = [r for r in (rows or []) if isinstance(r, dict)]
    except Exception:
        rows = []
    at_me = any(bool(r.get("at")) for r in rows)
    streak = max(0, _整(backoff_streak, 0))
    consec = max(0, _整(consecutive_replies, 0))
    cd_streak = (max(1, _整(cooldown_streak, HOT_COOLDOWN_STREAK))
                 if cooldown_streak is not None else HOT_COOLDOWN_STREAK)
    jit = max(-JITTER_MAX, min(JITTER_MAX, _数(jitter)))
    idle = max(0.0, _数(idle))
    last_spoke = _数(last_spoke_at, 0.0)
    stats = recent_stats(
        recent if recent is not None else
        [{"t": r.get("t"), "sid": r.get("sid")} for r in rows],
        now)
    row_ts = [_数(r.get("t")) for r in rows]
    row_ts = [t for t in row_ts if math.isfinite(t) and t > 0]
    最新 = max(row_ts) if row_ts else 0.0

    def 结果(tier, mn, silence, mx, reason, reset=False, apply_backoff=True,
           apply_jitter=True, cooldown=False):
        mn = max(0.0, _数(mn))
        silence = max(0.0, _数(silence))
        mx = max(0.0, _数(mx))
        min_cap = max(BACKOFF_MIN_CAP_SEC, base_min)
        active = bool(apply_backoff) and not reset and streak >= BACKOFF_STREAK
        if active:
            # 连续 [不回] 每多一批就再乘一次 ×1.5（指数退避），到 min_cap 封顶；
            # steps 钳到 20 防 streak=999 时 1.5**steps 溢出。
            steps = min(20, max(1, streak - BACKOFF_STREAK + 1))
            mn = min(min_cap, mn * (BACKOFF_FACTOR ** steps))
        if apply_jitter and jit != 0.0:
            if mn > 0.0:
                mn = min(min_cap, max(4.0, mn * (1.0 + jit)))
            if silence > 0.0:
                silence = max(3.5, silence * (1.0 + jit * 0.6))
        if mx > 0.0:
            mn = min(mn, mx)
        silence = min(silence, mx)
        mn = max(0.0, mn)
        silence = max(0.0, silence)
        return {
            "tier": tier,
            "min": round(mn, 1),
            "silence": round(silence, 1),
            "max": round(mx, 1),
            "backoff": active,
            "backoff_streak": 0 if (reset or not apply_backoff) else streak,
            "backoff_reset": bool(reset),
            "at_me": at_me,
            "cooldown": bool(cooldown),
            "reason": reason,
            "stats": stats,
        }

    if not adaptive:
        return 结果(TIER_FIXED, base_min, base_silence, base_max, "批自适应关，用基准值",
                    apply_backoff=False, apply_jitter=False)

    if at_me:
        # 点名：跳过最短等待，只等约 5 秒静默；退避与连聊同时归零
        return 结果(TIER_MENTION, 0.0, MENTION_SILENCE_SEC, base_max,
                    "本批有人点名，静默 %.0f 秒即发" % MENTION_SILENCE_SEC, reset=True)

    if stats["flood"]:
        return 结果(TIER_FLOOD, base_min, FLOOD_SILENCE_SEC, FLOOD_MAX_SEC,
                    "近 %.0f 秒 %d 条 / %d 人%s" % (
                        FLOOD_WINDOW_SEC, stats["count"], stats["senders"],
                        "（高频对线）" if stats["high"] else ""))

    # 连聊降温：未被点名却连续自发接话 >= cooldown_streak 轮，主动退出热聊/慢聊快接，放慢留白
    if consec >= cd_streak and last_spoke > 0 and 0 <= now - last_spoke <= COOLDOWN_RESET_SEC:
        cd_min = min(
            max(BACKOFF_MIN_CAP_SEC, base_min),
            max(base_min, SLOW_MIN_SEC) * COOLDOWN_FACTOR)
        return 结果(TIER_COOLDOWN, cd_min, max(base_silence, 9.0), max(base_max, 110.0),
                    "连续自发接话 %d 轮，主动放慢呼吸感" % consec, cooldown=True)

    热聊 = (last_spoke > 0 and 0 <= now - last_spoke <= HOT_WINDOW_SEC
            and 最新 > last_spoke)
    if 热聊:
        return 结果(TIER_HOT, min(base_min, HOT_MIN_SEC), base_silence, base_max,
                    "上次发言 %.0f 秒前，之后有人接话" % (now - last_spoke))

    if 1 <= len(rows) <= 2 and idle >= base_silence:
        return 结果(TIER_SLOW, min(base_min, SLOW_MIN_SEC), base_silence, base_max,
                    "本批 %d 条，已静默 %.0f 秒" % (len(rows), idle))

    return 结果(TIER_NORMAL, base_min, base_silence, base_max,
                "本批 %d 条" % len(rows))


def backoff_after(streak, event, idle_sec=0.0,
                  idle_reset=BACKOFF_IDLE_RESET_SEC):
    """推进 [不回] 连续计数。

    event: "不回" 加一；"发言" / "点名" 归零；其它事件保持。
    群静默超过 idle_reset 秒也归零（少打扰：别再带着旧账）。
    """
    if _数(idle_sec) >= idle_reset:
        return 0
    ev = str(event or "").strip()
    if ev in ("发言", "点名", "speak", "mention"):
        return 0
    if ev in ("不回", "silence"):
        return min(999, max(0, _整(streak, 0)) + 1)
    return max(0, _整(streak, 0))


def backoff_active(streak, threshold=BACKOFF_STREAK):
    return _整(streak, 0) >= _整(threshold, BACKOFF_STREAK)


def backoff_label(streak, threshold=BACKOFF_STREAK):
    n = max(0, _整(streak, 0))
    threshold = _整(threshold, BACKOFF_STREAK)
    if n <= 0:
        return "无"
    return "连续%d批[不回]%s" % (n, "（生效）" if n >= threshold else "（未生效）")


def pacing_summary(pacing):
    """一批的日志摘要：档位 / 退避 / 生效的最短、静默、最长秒数。"""
    p = pacing or {}
    return "档位=%s｜退避=%s｜最短 %.1f 秒｜静默 %.1f 秒｜最长 %.1f 秒｜%s" % (
        p.get("tier") or TIER_NORMAL,
        backoff_label(p.get("backoff_streak") or 0),
        _数(p.get("min")), _数(p.get("silence")), _数(p.get("max")),
        p.get("reason") or "",
    )


TAKEOVER_CONFIRM = 2      # 名字被另一个 wxid 接手：连续看到这么多次才清旧归属
TAKEOVER_PENDING_TTL = 1800.0   # 待定项 30 分钟未再次确认自动作废
TAKEOVER_PENDING_MAX = 500      # 待定项条数上限，防止脏输入无限膨胀


def resolve_takeover(entries, pairs, pending, now):
    """同一个群名片换了主人时，清掉旧归属 —— 但要连续看到两次才动手。

    为什么不是一次：ext_buffer 只是缓存，偶尔会给歪（名字临时挂错人）。
    一次就改，表会跟着错半小时；两次确认，歪一次就自然回正。

    返回 (新的表, 新的待定)。
    """
    now_v = _数(now, 0.0)
    table = {}
    if isinstance(entries, dict):
        for k, v in entries.items():
            if not k or not isinstance(v, dict):
                continue
            try:
                table[k] = dict(v)
            except Exception:
                continue

    pend = {}
    if isinstance(pending, dict):
        for k, v in pending.items():
            if not k or not isinstance(v, dict):
                continue
            try:
                p = dict(v)
            except Exception:
                continue
            ts = _数(p.get("时间", p.get("ts", p.get("t", 0))), 0.0)
            if ts > 0 and now_v - ts > TAKEOVER_PENDING_TTL:
                continue
            pend[k] = p

    owner_of = {}
    for w, e in table.items():
        g = ((e or {}).get("群名片") or "").strip()
        if g:
            owner_of.setdefault(g, set()).add(w)

    seen = {}
    try:
        pair_iter = list(pairs or [])
    except Exception:
        pair_iter = []
    for item in pair_iter:
        try:
            w, g = item[0], item[1]
        except Exception:
            continue
        w = str(w or "").strip()
        g = str(g or "").strip()
        if w and g:
            seen.setdefault(g, set()).add(w)

    for g, ws in seen.items():
        olds = [w for w in owner_of.get(g, set()) if w not in ws]
        if not olds or len(ws) != 1:
            pend.pop(g, None)          # 没冲突 / 现在有歧义 → 待定作废
            continue
        w = next(iter(ws))
        p = pend.get(g) or {}
        if p.get("wxid") == w:
            ts = _数(p.get("时间", p.get("ts", p.get("t", 0))), 0.0)
            if ts > 0 and now_v - ts > TAKEOVER_PENDING_TTL:
                p = {"wxid": w, "次数": 1}
            else:
                p = {"wxid": w, "次数": max(0, _整(p.get("次数"), 0)) + 1}
        else:
            p = {"wxid": w, "次数": 1}
        p["时间"] = now_v
        p["ts"] = now_v
        if int(p.get("次数") or 0) >= TAKEOVER_CONFIRM:
            for old in olds:
                e = dict(table.get(old) or {})
                e["群名片"] = ""
                table[old] = e
            pend.pop(g, None)
        else:
            pend[g] = p

    # 已不存在于本次快照的待定项作废；对总量做硬上限（保留最新时间戳）
    for g in list(pend.keys()):
        if g not in seen:
            pend.pop(g, None)
    if len(pend) > TAKEOVER_PENDING_MAX:
        newest = sorted(
            pend.items(),
            key=lambda kv: _数((kv[1] or {}).get("时间", 0), 0.0),
            reverse=True,
        )
        pend = dict(newest[:TAKEOVER_PENDING_MAX])
    return table, pend


def normalize_ai_accounts(raw):
    """把「AI乒乓账号」配置清洗为去重小写集合（支持 list 或逗号/换行字符串）。"""
    if raw is None:
        return frozenset()
    if isinstance(raw, str):
        parts = re.split(r"[,，\r\n]+", raw)
    elif isinstance(raw, (list, tuple, set, frozenset)):
        parts = []
        for item in raw:
            parts.extend(re.split(r"[,，\r\n]+", str(item or "")))
    else:
        return frozenset()
    return frozenset(p.strip().lower() for p in parts if p and p.strip())


def _empty_pingpong_state():
    return {
        "ai_streak": 0,
        "last_reply_at": 0.0,
        "muted_until": 0.0,
        "mute_kind": "",
        "keep_alive_used": 0,
    }


def classify_batch_senders(rows, ai_accounts=None, is_master_fn=None):
    """分析本批发言人构成，区分主人 / 标记 AI 号 / 其他真人。"""
    ai_set = (ai_accounts if isinstance(ai_accounts, (set, frozenset))
              else normalize_ai_accounts(ai_accounts))
    has_master = False
    has_ai = False
    has_other_human = False
    has_human_at = False
    try:
        row_items = list(rows or [])
    except Exception:
        row_items = []
    for r in row_items:
        if not isinstance(r, dict):
            continue
        sid = str(r.get("sid") or "").strip()
        name = str(r.get("谁") or "").strip()
        # 无真实发送者 ID 的匿名/系统/撤回占位消息绝不计作真人插话（防止误解冻 AI 乒乓停火）
        if not sid and (not name or name == "群友"):
            continue
        if callable(is_master_fn):
            try:
                is_master_hit = bool(is_master_fn(sid, name))
            except Exception:
                is_master_hit = False
            if is_master_hit:
                has_master = True
                continue
        if ai_set and ((sid and sid.lower() in ai_set) or (name and name.lower() in ai_set)):
            has_ai = True
            continue
        has_other_human = True
        if bool(r.get("at")):
            has_human_at = True
    only_ai = bool(has_ai and not has_master and not has_other_human)
    return {
        "has_master": has_master,
        "has_ai": has_ai,
        "has_other_human": has_other_human,
        "has_human_at": has_human_at,
        "only_ai": only_ai,
    }


def check_pingpong_gate(state, rows, now, ai_accounts=None, is_master_fn=None,
                        ai_limit=AI_PINGPONG_LIMIT,
                        cool_sec=AI_PINGPONG_COOL_SEC,
                        require_human_at_release=False):
    """AI 乒乓防线闸门（纯函数，不修改入参；仅对标记 AI 号生效，绝不误伤真人）。

    返回 (blocked, reason, remaining_sec, new_state, batch_tag)：
      - ai_limit <= 0：防线关闭，一律放行。
      - 停火冷却期中：
          * 冷却期满 -> 自动解除并放行 ("expired")
          * 主人发言 -> 立即解冻并放行 ("master_release")
          * 任意非 AI 真人发言 -> 立即解冻并放行 ("human_release")
          * 否则（仍只有标记 AI 号，哪怕 @ 我或喊名字）-> 拦截跳过！
      - 非停火期：超过闲置窗口自动清旧计数；有真人/主人发言清 ai_streak；
        已满阈值且无真人插话 -> 进入停火并拦截。
    """
    now = _数(now, 0.0)
    n_ai = max(0, _整(ai_limit, 0))
    n_cool = max(0.0, _数(cool_sec, 0.0))
    info = classify_batch_senders(rows, ai_accounts, is_master_fn)
    batch_tag = {
        "only_ai": info["only_ai"],
        "has_human": bool(info["has_master"] or info["has_other_human"]),
    }

    if n_ai <= 0:
        return False, "", 0.0, _empty_pingpong_state(), batch_tag

    cur = _empty_pingpong_state()
    if isinstance(state, dict):
        cur.update({
            "ai_streak": max(0, _整(state.get("ai_streak"), 0)),
            "last_reply_at": max(0.0, _数(state.get("last_reply_at"), 0.0)),
            "muted_until": max(0.0, _数(state.get("muted_until"), 0.0)),
            "mute_kind": str(state.get("mute_kind") or ""),
            "keep_alive": bool(state.get("keep_alive")),
            "keep_alive_used": max(0, _整(state.get("keep_alive_used"), 0)),
        })

    # 1. 已在停火冷却期
    if cur["muted_until"] > 0.0:
        if now >= cur["muted_until"]:
            return False, "expired", 0.0, _empty_pingpong_state(), batch_tag
        if info["has_master"]:
            return False, "master_release", 0.0, _empty_pingpong_state(), batch_tag
        human_can_release = info["has_human_at"] if require_human_at_release else info["has_other_human"]
        if human_can_release:
            return False, "human_release", 0.0, _empty_pingpong_state(), batch_tag
        rem = max(0.0, cur["muted_until"] - now)
        return True, cur["mute_kind"] or "ai_list", rem, cur, batch_tag

    # 2. 非停火期：长时间无回复则自然归零
    idle_reset = max(COOLDOWN_RESET_SEC, n_cool)
    if cur["last_reply_at"] > 0.0 and (now - cur["last_reply_at"]) >= idle_reset:
        cur = _empty_pingpong_state()

    if info["has_master"] or info["has_human_at"]:
        cur["ai_streak"] = 0
        cur["keep_alive_used"] = 0

    if info["only_ai"] and cur["ai_streak"] >= n_ai and not cur.get("keep_alive"):
        if n_cool > 0.0:
            cur["muted_until"] = now + n_cool
            cur["mute_kind"] = "ai_list"
            return True, "ai_list", n_cool, cur, batch_tag
        return True, "ai_list", 0.0, cur, batch_tag

    wrapup = bool(info["only_ai"] and (cur["ai_streak"] + 1) >= n_ai)
    batch_tag["wrapup"] = wrapup

    return False, "", 0.0, cur, batch_tag


def record_pingpong_reply(state, batch_tag, now,
                          ai_limit=AI_PINGPONG_LIMIT,
                          cool_sec=AI_PINGPONG_COOL_SEC,
                          keep_alive=False):
    """真实发出一条群回复后更新乒乓计数；keep_alive 受 AI_PINGPONG_MAX_KEEP_ALIVE 上限约束。

    仅当 keep_alive=True 且 keep_alive_used 未达上限时才续聊并递增；超限后忽略
    [继续聊]，按正常规则在满轮时挂 muted_until。
    """
    now = _数(now, 0.0)
    n_ai = max(0, _整(ai_limit, 0))
    n_cool = max(0.0, _数(cool_sec, 0.0))
    if n_ai <= 0 or not isinstance(batch_tag, dict):
        return _empty_pingpong_state()

    cur = _empty_pingpong_state()
    if isinstance(state, dict):
        cur.update({
            "ai_streak": max(0, _整(state.get("ai_streak"), 0)),
            "last_reply_at": max(0.0, _数(state.get("last_reply_at"), 0.0)),
            "muted_until": max(0.0, _数(state.get("muted_until"), 0.0)),
            "mute_kind": str(state.get("mute_kind") or ""),
            "keep_alive": bool(state.get("keep_alive")),
            "keep_alive_used": max(0, _整(state.get("keep_alive_used"), 0)),
        })

    if batch_tag.get("only_ai"):
        cur["ai_streak"] += 1
        cur["last_reply_at"] = now
        max_ka = max(0, _整(AI_PINGPONG_MAX_KEEP_ALIVE, 1))
        allowed_ka = bool(keep_alive and cur["keep_alive_used"] < max_ka)
        cur["keep_alive"] = allowed_ka
        if allowed_ka:
            cur["keep_alive_used"] += 1
            cur["muted_until"] = 0.0
            cur["mute_kind"] = ""
        else:
            if cur["ai_streak"] >= n_ai and n_cool > 0.0:
                cur["muted_until"] = now + n_cool
                cur["mute_kind"] = "ai_list"
        return cur

    # 有真人或主人参与的正常回复：彻底清零
    return _empty_pingpong_state()


# ---------- 重启前后上下文无缝衔接（游标 / 数据库行摘要 / 停机补拉 / 日记去重） ----------

CURSOR_MAX_CHATS = 200


def _cursor_ts(value):
    """游标时间戳清洗：非数字 / NaN / inf / 负数一律归零。"""
    try:
        n = float(value)
    except Exception:
        return 0.0
    if not math.isfinite(n) or n <= 0:
        return 0.0
    return n


def _normalize_bridge_cursor(data):
    out = {"version": 1, "global_last_ts": 0.0, "chats": {}}
    if not isinstance(data, dict):
        return out
    out["global_last_ts"] = _cursor_ts(data.get("global_last_ts"))
    chats = data.get("chats")
    if not isinstance(chats, dict):
        return out
    cleaned = {}
    for username, ent in chats.items():
        uname = str(username or "").strip()
        if not uname or not isinstance(ent, dict):
            continue
        cleaned[uname] = {
            "chat": str(ent.get("chat") or "").strip(),
            "last_ts": _cursor_ts(ent.get("last_ts")),
        }
    if len(cleaned) > CURSOR_MAX_CHATS:
        newest = sorted(cleaned.items(), key=lambda kv: kv[1].get("last_ts", 0.0), reverse=True)
        cleaned = dict(newest[:CURSOR_MAX_CHATS])
    out["chats"] = cleaned
    return out


def load_bridge_cursor(path):
    """安全读取桥接游标；文件缺失 / 损坏 / 类型不对都返回干净默认结构。"""
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            data = json.load(f)
    except Exception:
        return _normalize_bridge_cursor({})
    return _normalize_bridge_cursor(data)


def save_bridge_cursor(path, data):
    """原子写入桥接游标（同目录临时文件 + os.replace），最多保留 200 个聊天游标。"""
    norm = _normalize_bridge_cursor(data)
    tmp = ""
    try:
        parent = os.path.dirname(os.path.abspath(path))
        if parent:
            os.makedirs(parent, exist_ok=True)
        tmp = "%s.%d.%d.tmp" % (path, os.getpid(), time.time_ns() & 0xFFFFFFFF)
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(norm, f, ensure_ascii=False, indent=1)
        os.replace(tmp, path)
        return True
    except Exception:
        try:
            if tmp and os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass
        return False


def _extract_xml_title(raw):
    text = str(raw or "")
    m = re.search(r"<title(?:\s[^>]*)?>(.*?)</title>", text, re.I | re.S)
    if not m:
        return ""
    title = m.group(1) or ""
    title = re.sub(r"<!\[CDATA\[(.*?)\]\]>", r"\1", title, flags=re.S)
    title = html.unescape(title)
    title = re.sub(r"<[^>]+>", " ", title)
    return re.sub(r"\s+", " ", title).strip()


def summarize_db_row_for_context(row, sender_name="", is_self=False):
    """把一条微信数据库消息行压缩成适合补拉上下文的干净单行摘要（非纯文本保留可读占位）。"""
    if not isinstance(row, dict):
        return ""
    mtype = str(row.get("type") or row.get("msg_type") or "").strip()
    raw = row.get("content")
    if raw is None:
        raw = row.get("msg") or ""
    raw = str(raw or "")
    if not raw.strip() and not mtype:
        return ""

    def _clip(s):
        s = re.sub(r"\s+", " ", str(s or "")).strip()
        return s[:100]

    if "动画表情" in mtype or "表情" in mtype:
        return "（发了一个表情包）"
    if "图片" in mtype:
        return "（发了一张图片）"
    if "语音" in mtype:
        return "（发来一段语音）"
    if "视频" in mtype:
        return "（发来一段视频）"
    if any(k in mtype for k in ("文件", "链接", "卡片")) or mtype.lower() in ("appmsg", "49"):
        title = _extract_xml_title(raw)
        if title:
            return _clip("[卡片/链接] " + title)
        if not raw.lstrip().startswith("<"):
            plain = clean_text(raw)
            if plain:
                return _clip("[卡片/链接] " + plain)
        return ""
    # 文本 / 未知类型：只收干净非空正文，XML 空壳或系统壳直接忽略
    if mtype in ("", "文本", "text") or "文本" in mtype:
        if raw.lstrip().startswith("<"):
            return ""
        txt = clean_text(raw)
        if not txt or txt.startswith("<"):
            return ""
        return _clip(txt)
    if raw.lstrip().startswith("<"):
        return ""
    txt = clean_text(raw)
    return _clip(txt)


def format_startup_gap_context(items, chat_name="", is_group=True, max_items=15, max_chars=1400):
    """把升序停机补拉条目压成紧凑多行 `[HH:MM] 谁：正文`；超限保留尾部最新并加 `…` 前缀。"""
    if not items:
        return ""
    try:
        limit_items = max(1, int(max_items))
    except Exception:
        limit_items = 15
    try:
        limit_chars = max(1, int(max_chars))
    except Exception:
        limit_chars = 1400
    lines = []
    for it in items:
        if not isinstance(it, dict):
            continue
        txt = re.sub(r"\s+", " ", str(it.get("text") or "")).strip()
        if not txt:
            continue
        is_self = bool(it.get("self") or it.get("is_self"))
        if is_self:
            who = "你"
        else:
            who = str(it.get("who") or "").strip() or ("群友" if is_group else "对方")
        ts = _cursor_ts(it.get("ts") or it.get("create_time") or 0)
        stamp = time.strftime("%H:%M", time.localtime(ts)) if ts else "??:??"
        lines.append("[%s] %s：%s" % (stamp, who, txt))
    if not lines:
        return ""
    lines = lines[-limit_items:]
    full = "\n".join(lines)
    if len(full) <= limit_chars:
        return full
    prefix = "…\n"
    budget = limit_chars - len(prefix)
    if budget < 1:
        return full[-limit_chars:]
    kept = []
    used = 0
    for line in reversed(lines):
        add = len(line) + (1 if kept else 0)
        if used + add <= budget:
            kept.append(line)
            used += add
        else:
            if not kept:
                kept.append(line[-budget:] if budget > 0 else "")
            break
    kept.reverse()
    out = prefix + "\n".join(kept)
    if len(out) > limit_chars:
        out = out[-limit_chars:]
    return out


def diary_tail_has_entry(diary_file_path, hhmm, who, snippet):
    """检查日记文件末尾约 30 行是否已有同一条目（防停机补记重复灌日记）。"""
    if not diary_file_path:
        return False
    try:
        with open(diary_file_path, "r", encoding="utf-8", errors="ignore") as f:
            lines = f.readlines()
    except Exception:
        return False
    tail = lines[-30:]
    stamp = str(hhmm or "").strip()
    name = str(who or "").strip() or "某人"
    snip = re.sub(r"\s+", " ", str(snippet or "")).strip()[:25]
    if not snip:
        return False
    needle = "- %s %s：%s" % (stamp, name, snip)
    return any(needle in line for line in tail)
