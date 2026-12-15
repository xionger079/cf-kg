#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""拉取 Cloudflare Worker 的签到状态，生成日报（与 Worker 内 runDailyReport 同口径）

数据源（都是 Worker 只读接口，不再用 /api/svip/status 的实时进度）：
    /api/state?type=concept  概念版 VIP 快照（date / results / summary）
    /api/state?type=std      豪华 VIP 快照（date / results / summary）
    /api/coin/status         今日金币进度（KV 快照）+ 两本账实时余额

口径约定（与 src/index.js runDailyReport 对齐）：
    - 每个板块标注数据日期（快照日期 / 实时），不再用今天日期盖住昨天的快照
    - 逐账号列出，不再只取第一个账号
    - 兑换天数按账号求和（原来取 max 会少算）
    - 钱包余额同时列概念版与音乐两本账

两种输出格式：
    md   —— markdown 文本（默认，标题左对齐，企业微信不支持居中）
    card —— 模板卡片（标题居中，数据分列，底部可点跳转）

用法：
    python scripts/worker_report.py                        # 打印 markdown
    python scripts/worker_report.py --format card          # 直接推卡片
    python scripts/worker_report.py --out /tmp/report.md   # markdown 落文件

注意 --base 与 --link 是两回事：
    base 是脚本抓数据用的地址，跑在 GitHub Actions 上，用 https 没问题；
    link 是卡片里给人点的地址，手机网络可能连不上 workers.dev 的 https，
         所以默认用 http（企业微信允许 http 跳转）。
"""
import argparse
import json
import os
import sys
import urllib.request

DEFAULT_BASE = "https://kgcheckin.qfml671092945.workers.dev"
DEFAULT_LINK = "http://kgcheckin.qfml671092945.workers.dev"
TIMEOUT = 30


def fetch(base, path):
    url = base.rstrip("/") + path
    req = urllib.request.Request(url, headers={"User-Agent": "kg-notify/1.0"})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return json.loads(r.read().decode("utf-8", "replace") or "{}")


def collect(base):
    """抓三个接口，归一成一个字典；单个接口失败不影响其他部分"""
    data = {"date": "（无记录）", "errors": []}

    # 概念版 VIP（/api/state?type=concept 是 cron 写回的状态快照）
    try:
        state = (fetch(base, "/api/state?type=concept") or {}).get("state") or {}
        summary = state.get("summary") or {}
        total = int(summary.get("total") or 0)
        fail = int(summary.get("fail") or 0)
        data["concept"] = {
            "date": state.get("date") or "未知",
            "ok": total > 0 and fail == 0,
            "success": int(summary.get("success") or 0),
            "fail": fail,
            "accounts": [
                {
                    "nickname": r.get("nickname") or "（未知账号）",
                    "status": r.get("status") or "未知",
                    "listen": r.get("listen") or "",
                    "vipClaim": r.get("vipClaim") or "",
                    "vipExpiry": r.get("vipExpiry") or "",
                    "error": r.get("error") or "",
                }
                for r in (state.get("results") or [])
            ],
        }
        data["date"] = state.get("date") or data["date"]
    except Exception as exc:  # noqa: BLE001
        data["errors"].append(f"概念版 VIP 读取失败（{exc}）")

    # 豪华 VIP（/api/state?type=std 快照，与 Worker 日报同源）
    try:
        state = (fetch(base, "/api/state?type=std") or {}).get("state") or {}
        results = state.get("results") or []
        data["svip"] = {
            "date": state.get("date") or "未知",
            "claimed": sum(1 for r in results if r.get("status") == "已领取"),
            "failed": sum(1 for r in results if r.get("status") == "失败"),
            "accounts": [
                {
                    "nickname": r.get("nickname") or "（未知账号）",
                    "status": r.get("status") or "未知",
                    "done": int(r.get("done") or 0),
                    "max": int(r.get("max") or 5),
                    "error": r.get("error") or "",
                }
                for r in results
            ],
        }
    except Exception as exc:  # noqa: BLE001
        data["errors"].append(f"豪华 VIP 读取失败（{exc}）")

    # 金币 + 宝箱/餐补 + 两本账余额
    try:
        coin = fetch(base, "/api/coin/status")
        results = coin.get("results") or []
        data["coin"] = {
            "date": coin.get("date") or data["date"],
            "today": sum(int(r.get("todayCoins") or 0) for r in results),
            "days": sum(int(r.get("exchangeDays") or 0) for r in results),
            "chest": sum(int(r.get("chestTimes") or 0) for r in results),
            "meals": sum(int(r.get("mealTimes") or 0) for r in results),
            "accounts": [
                {
                    "nickname": r.get("nickname") or "（未知账号）",
                    "conceptBalance": r.get("conceptBalance"),
                    "musicBalance": r.get("balance"),
                    "today": int(r.get("todayCoins") or 0),
                    "days": int(r.get("exchangeDays") or 0),
                    "chest": int(r.get("chestTimes") or 0),
                    "meals": int(r.get("mealTimes") or 0),
                    "error": r.get("error") or "",
                }
                for r in results
            ],
        }
        data["date"] = coin.get("date") or data["date"]
    except Exception as exc:  # noqa: BLE001
        data["errors"].append(f"金币读取失败（{exc}）")

    return data


def _num(v):
    return "—" if v is None else str(v)


def build_markdown(data, link=""):
    lines = [f"**日期**：{data['date']}"]

    c = data.get("concept")
    if c:
        icon = "✅" if c["ok"] else "⚠️"
        lines.append(f"**概念版 VIP**：{icon} {c['success']} 成功 / {c['fail']} 失败")
        for a in c["accounts"]:
            abnormal = (
                (a["status"] and a["status"] != "成功")
                or (a["listen"] and a["listen"] != "成功")
                or (a["vipClaim"] and a["vipClaim"] != "8/8")
                or a["error"]
            )
            parts = []
            if a["status"] and a["status"] != "成功":
                parts.append(a["status"])
            if a["vipExpiry"]:
                parts.append(f"到期 {a['vipExpiry'].split(' ')[0]}")
            if abnormal:
                if a["listen"] and a["listen"] != "成功":
                    parts.append(f"听歌 {a['listen']}")
                if a["vipClaim"] and a["vipClaim"] != "8/8":
                    parts.append(f"广告 {a['vipClaim']}")
                if a["error"]:
                    parts.append(f"错误：{a['error']}")
            lines.append(f"- {a['nickname']}：{'，'.join(parts) or '成功'}")

    s = data.get("svip")
    if s:
        icon = "⚠️" if s["failed"] else ("✅" if s["claimed"] else "ℹ️")
        lines.append(f"**豪华 VIP**：{icon} {s['claimed']}/{len(s['accounts'])} 已兑换")
        for a in s["accounts"]:
            parts = [f"{a['done']}/{a['max']} 档"]
            if a["status"] == "已领取":
                parts.append("已兑换 1 天")
            elif a["status"] == "已领取过":
                parts.append("已领过")
            elif a["error"]:
                parts.append(a["error"])
            elif a["status"] and a["status"] != "成功":
                parts.append(a["status"])
            lines.append(f"- {a['nickname']}：{'，'.join(parts)}")

    k = data.get("coin")
    if k:
        lines.append("**金币任务**（豪华VIP金币）：")
        if not k["accounts"]:
            lines.append("今日暂无记录")
        for a in k["accounts"]:
            lines.append(
                f"{a['nickname']}：兑换 {a['days']} 天，开箱 {a['chest']} 次，餐补 {a['meals']} 次"
            )
        if k["chest"] == 0 and k["today"] == 0:
            lines.append(
                "⚠️ **异常**：今日开箱 0 次且金币无增长，"
                "每 10 分钟的任务可能没在跑（去 Cloudflare 看 Worker 日志）"
            )
        if k["accounts"]:
            lines.append("**钱包余额**：")
            for a in k["accounts"]:
                cb = a["conceptBalance"]
                cbn = int(cb or 0)
                concept = f"{_num(cb)}（≈{(cbn / 10000):.2f} 元）" if cbn > 0 else _num(cb)
                lines.append(f"{a['nickname']}：")
                lines.append(f"概念版金币 {concept}")
                lines.append(f"豪华VIP金币 {_num(a['musicBalance'])}（今日获得 {a['today']}）")

    for err in data.get("errors") or []:
        lines.append(f"❌ {err}")

    if link:
        lines.append("")
        lines.append("————————")
        lines.append(f"控制台：{link}")
    return "\n".join(lines)


def build_rows(data):
    """模板卡片的键值行（企业微信上限 6 行）"""
    rows = []

    c = data.get("concept")
    if c:
        rows.append(
            ("概念版 VIP", ("✅ " if c["ok"] else "⚠️ ") + f"{c['success']} 成功 / {c['fail']} 失败")
        )

    s = data.get("svip")
    if s:
        val = f"{s['claimed']} 个已兑换 / {len(s['accounts'])} 个账号"
        if s["failed"]:
            val += f"，{s['failed']} 失败"
        rows.append(("豪华 VIP", val))

    k = data.get("coin")
    if k:
        music = sum(int(a["musicBalance"] or 0) for a in k["accounts"])
        rows.append(("金币余额(音乐)", str(music)))
        rows.append(("今日金币", f"+{k['today']}，兑换 {k['days']} 天"))
        rows.append(("宝箱/餐补", f"{k['chest']} 次 / {k['meals']} 次"))

    if data.get("errors"):
        rows.append(("异常", "；".join(data["errors"])[:30]))
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default=os.environ.get("WORKER_URL") or DEFAULT_BASE,
                    help="抓数据用的地址（GitHub Actions 上 https 可用）")
    ap.add_argument("--link", default=os.environ.get("WORKER_LINK") or DEFAULT_LINK,
                    help="卡片/正文里给人点的地址（手机端建议 http）")
    ap.add_argument("--format", choices=("md", "card"), default="md")
    ap.add_argument("--out", default=None, help="markdown 写入文件而非打印")
    ap.add_argument("--title", default="酷狗 VIP 签到日报")
    args = ap.parse_args()

    try:
        data = collect(args.base)
    except Exception as exc:  # noqa: BLE001
        print(f"抓取失败：{exc}", file=sys.stderr)
        return 1

    if args.format == "md":
        report = build_markdown(data, args.link)
        if args.out:
            with open(args.out, "w", encoding="utf-8") as f:
                f.write(report)
            print(f"日报已写入 {args.out}")
        else:
            print(report)
        return 0

    # card 模式：直接推送
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from SendNotify import push_card  # noqa: E402

    # 没配 Webhook 属于「没打算推」，不算失败，避免每天飘红
    if not any(os.environ.get(k) for k in ("WECOM_WEBHOOK", "QYWX_WEBHOOK", "WEBHOOK_URL")):
        print("📮 未配置 WECOM_WEBHOOK，跳过推送")
        return 0

    ok = push_card(args.title, build_rows(data), url=args.link, desc=data["date"])
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
