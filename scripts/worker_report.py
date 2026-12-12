#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""拉取 Cloudflare Worker 的签到状态，生成日报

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
import re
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


def pick(seq, key, default=None):
    """results 里取第一个账号的字段"""
    try:
        return seq[0].get(key, default)
    except (IndexError, AttributeError, TypeError):
        return default


def collect(base):
    """抓三个接口，归一成一个字典；单个接口失败不影响其他部分"""
    data = {"date": "（无记录）", "errors": []}

    # 概念版 VIP（/api/state 是 cron 写回的状态快照）
    try:
        state = (fetch(base, "/api/state") or {}).get("state") or {}
        data["date"] = state.get("date") or "（无记录）"
        summary = state.get("summary") or {}
        total = summary.get("total", 0)
        fail = summary.get("fail", 0)
        data["concept"] = {
            "ok": total > 0 and fail == 0,
            "detail": f"{summary.get('success', 0)} 成功 / {fail} 失败",
        }
        for line in state.get("logs") or []:
            m = re.search(r"到期[:：]\s*([0-9-]+ [0-9:]+)", str(line))
            if m:
                data["concept"]["expire"] = m.group(1)
                break
    except Exception as exc:  # noqa: BLE001
        data["errors"].append(f"概念版 VIP 读取失败（{exc}）")

    # 豪华 VIP
    try:
        svip = fetch(base, "/api/svip/status")
        results = svip.get("results") or []
        done = pick(results, "done", 0) or 0
        mx = pick(results, "max", 5) or 5
        exchanged = bool(pick(results, "exchangeStatus", 0))
        data["svip"] = {"done": done, "max": mx, "exchanged": exchanged}
    except Exception as exc:  # noqa: BLE001
        data["errors"].append(f"豪华 VIP 读取失败（{exc}）")

    # 金币
    try:
        coin = fetch(base, "/api/coin/status")
        results = coin.get("results") or []
        data["coin"] = {
            "balance": pick(results, "balance", 0) or 0,
            "today": pick(results, "todayCoins", 0) or 0,
            "days": pick(results, "exchangeDays", 0) or 0,
            "chest": pick(results, "chestTimes", 0) or 0,
            "meals": pick(results, "mealTimes", 0) or 0,
        }
    except Exception as exc:  # noqa: BLE001
        data["errors"].append(f"金币读取失败（{exc}）")

    return data


def build_markdown(data, link=""):
    lines = [f"**日期**：{data['date']}"]

    c = data.get("concept")
    if c:
        icon = "✅" if c["ok"] else "⚠️"
        expire = f"（VIP 到期 {c['expire']}）" if c.get("expire") else ""
        lines.append(f"**概念版 VIP**：{icon} {c['detail']}{expire}")

    s = data.get("svip")
    if s:
        tail = "，已兑换 1 天" if s["exchanged"] else "，今日未兑换"
        lines.append(f"**豪华 VIP**：{s['done']}/{s['max']} 档{tail}")

    k = data.get("coin")
    if k:
        lines.append(f"**金币**：余额 {k['balance']}，今日 +{k['today']}，兑换 {k['days']} 天")
        lines.append(f"**宝箱/餐补**：开箱 {k['chest']} 次，餐补 {k['meals']} 次")
        if k["chest"] == 0 and k["today"] == 0:
            lines.append(
                "⚠️ **异常**：今日开箱 0 次且金币无增长，"
                "每 10 分钟的任务可能没在跑（去 Cloudflare 看 Worker 日志）"
            )

    for err in data.get("errors") or []:
        lines.append(f"❌ {err}")

    if link:
        lines.append("")
        lines.append(f"控制台：{link}")
    return "\n".join(lines)


def build_rows(data):
    """模板卡片的键值行（企业微信上限 6 行）"""
    rows = []

    c = data.get("concept")
    if c:
        rows.append(("概念版 VIP", ("✅ " if c["ok"] else "⚠️ ") + c["detail"]))

    s = data.get("svip")
    if s:
        tail = "，已兑换" if s["exchanged"] else ""
        rows.append(("豪华 VIP", f"{s['done']}/{s['max']} 档{tail}"))

    k = data.get("coin")
    if k:
        rows.append(("金币余额", str(k["balance"])))
        rows.append(("今日金币", f"+{k['today']}"))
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
