#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""企业微信群机器人推送

kgcoin.py 的 send_notify() 三级兜底里，第 2/3 级会 import 同目录的 SendNotify.py
并依次查找 send_push_notification / sendNotify / send 三个函数名，命中即调用。
所以把本文件放在 scripts/ 下即可让金币脚本自动带上推送，无需改上游代码。

环境变量（任选其一，按顺序取）：
    WECOM_WEBHOOK / QYWX_WEBHOOK / WEBHOOK_URL
    值为企业微信群机器人的完整 Webhook 地址，形如
    https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxxxxxxx

企业微信 markdown 消息正文上限 4096 字节，这里按字节安全截断。
"""
import json
import os
import urllib.request

# 留出标题和转义余量
MAX_BYTES = 3600


def _webhook():
    for key in ("WECOM_WEBHOOK", "QYWX_WEBHOOK", "WEBHOOK_URL"):
        val = (os.environ.get(key) or "").strip()
        if val:
            return val
    return ""


def _truncate(text, limit=MAX_BYTES):
    """按字节截断，保证不切坏多字节字符"""
    raw = text.encode("utf-8")
    if len(raw) <= limit:
        return text
    cut = raw[:limit]
    while cut:
        try:
            return cut.decode("utf-8") + "\n\n…（内容过长已截断）"
        except UnicodeDecodeError:
            cut = cut[:-1]
    return ""


def center_title(title, pad=2):
    """企业微信 markdown 没有 align 语法，用全角空格（U+3000，不会被当成代码块缩进）
    在标题两侧各补 pad 个，模拟居中。

    pad 就是空格个数，直接调这个数最直观：偏左就加大，偏右就减小。
    """
    pad = max(0, int(pad))
    return "\u3000" * pad + title + "\u3000" * pad


def push(title, content="", center=False, center_pad=2):
    """发送 markdown 消息，返回是否成功。任何异常都不外抛，避免拖垮主任务。

    center=True 时把标题用全角空格补白，视觉上居中。
    """
    url = _webhook()
    if not url:
        print("📮 未配置 WECOM_WEBHOOK，跳过推送", flush=True)
        return False

    head = center_title(title, center_pad) if center else title
    body = {
        "msgtype": "markdown",
        "markdown": {"content": _truncate(f"### {head}\n{content}".strip())},
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        method="POST",
    )
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            result = json.loads(resp.read().decode("utf-8", "replace") or "{}")
        if result.get("errcode", 0) == 0:
            print(f"📮 已推送企业微信：{title}", flush=True)
            return True
        print(f"📮 推送被拒绝：{result}", flush=True)
    except Exception as exc:  # noqa: BLE001
        print(f"📮 推送异常：{exc}", flush=True)
    return False


def push_card(title, rows, url="", desc="", source="KG AUTO"):
    """企业微信模板卡片（text_notice）

    相比 markdown 的优势：标题由卡片布局渲染，天然居中，不受行首空白被折叠的影响。
    rows 是 [(键, 值), ...]，最多 6 条；url 给了就生成「打开控制台」跳转。
    """
    hook = _webhook()
    if not hook:
        print("📮 未配置 WECOM_WEBHOOK，跳过推送", flush=True)
        return False

    card = {
        "card_type": "text_notice",
        "source": {"desc": source, "desc_color": 1},
        "main_title": {"title": title[:26], "desc": desc},
        "horizontal_content_list": [
            {"keyname": str(k)[:20], "value": str(v)[:30]} for k, v in list(rows)[:6]
        ],
    }
    if url:
        card["jump_list"] = [{"type": 1, "url": url, "title": "打开控制台"}]
        card["card_action"] = {"type": 1, "url": url}

    req = urllib.request.Request(
        hook,
        data=json.dumps({"msgtype": "template_card", "template_card": card},
                        ensure_ascii=False).encode("utf-8"),
        method="POST",
    )
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            result = json.loads(resp.read().decode("utf-8", "replace") or "{}")
        if result.get("errcode", 0) == 0:
            print(f"📮 已推送模板卡片：{title}", flush=True)
            return True
        print(f"📮 卡片推送被拒绝：{result}", flush=True)
    except Exception as exc:  # noqa: BLE001
        print(f"📮 卡片推送异常：{exc}", flush=True)
    return False


# kgcoin.py 会按这个顺序找函数，三个名字都指向同一个实现
sendNotify = push
send_push_notification = push
send = push


if __name__ == "__main__":
    push("测试消息", "如果你看到这条，说明 Webhook 配置正确。")
