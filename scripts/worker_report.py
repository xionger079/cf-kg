#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""拉取 Cloudflare Worker 的签到状态，生成一条 markdown 日报

Worker 侧（kgcheckin）本身没有通知能力，本脚本配合 notify.yml 每天定时跑一次，
把概念版 VIP / 豪华 VIP / 金币三条数据汇总成一条消息推出去。

用法：
    python scripts/worker_report.py            # 打印到 stdout
    python scripts/worker_report.py --out f.md # 写入文件
"""
import argparse
import json
import os
import re
import sys
import urllib.request

DEFAULT_BASE = "https://kgcheckin.qfml671092945.workers.dev"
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


def build(base):
    lines = []

    # ── 概念版 VIP（/api/state 是 cron 写回的状态快照）──
    try:
        state = (fetch(base, "/api/state") or {}).get("state") or {}
        date = state.get("date") or "（无记录）"
        summary = state.get("summary") or {}
        total = summary.get("total", 0)
        ok = summary.get("success", 0)
        fail = summary.get("fail", 0)
        icon = "✅" if total and fail == 0 else ("⚠️" if total else "❌")
        detail = f"{ok} 成功 / {fail} 失败"

        # 从日志里捞 VIP 到期时间
        expire = ""
        for line in state.get("logs") or []:
            m = re.search(r"到期[:：]\s*([0-9-]+ [0-9:]+)", str(line))
            if m:
                expire = f"（VIP 到期 {m.group(1)}）"
                break
        lines.append(f"**日期**：{date}")
        lines.append(f"**概念版 VIP**：{icon} {detail}{expire}")
    except Exception as exc:  # noqa: BLE001
        lines.append(f"**概念版 VIP**：❌ 读取失败（{exc}）")

    # ── 豪华 VIP ──
    try:
        svip = fetch(base, "/api/svip/status")
        results = svip.get("results") or []
        done = pick(results, "done", 0) or 0
        mx = pick(results, "max", 5) or 5
        status = pick(results, "exchangeStatus", 0) or 0
        order = pick(results, "orderNo", "") or ""
        if status:
            tail = f"，已兑换 1 天（{order}）" if order else "，已兑换 1 天"
        else:
            tail = "，今日未兑换"
        lines.append(f"**豪华 VIP**：{done}/{mx} 档{tail}")
    except Exception as exc:  # noqa: BLE001
        lines.append(f"**豪华 VIP**：❌ 读取失败（{exc}）")

    # ── 金币 ──
    try:
        coin = fetch(base, "/api/coin/status")
        results = coin.get("results") or []
        balance = pick(results, "balance", 0) or 0
        today = pick(results, "todayCoins", 0) or 0
        days = pick(results, "exchangeDays", 0) or 0
        chest = pick(results, "chestTimes", 0) or 0
        meals = pick(results, "mealTimes", 0) or 0
        lines.append(f"**金币**：余额 {balance}，今日 +{today}，兑换 {days} 天")
        # 每 10 分钟的宝箱/餐补任务不单独推送，这里用一行体现它还活着
        lines.append(f"**宝箱/餐补**：开箱 {chest} 次，餐补 {meals} 次")
        if chest == 0 and today == 0:
            lines.append(
                "⚠️ **异常**：今日开箱 0 次且金币无增长，"
                "每 10 分钟的任务可能没在跑（去 Cloudflare 看 Worker 日志）"
            )
    except Exception as exc:  # noqa: BLE001
        lines.append(f"**金币**：❌ 读取失败（{exc}）")

    lines.append("")
    lines.append(f"控制台：{base}")
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default=os.environ.get("WORKER_URL") or DEFAULT_BASE)
    ap.add_argument("--out", default=None)
    args = ap.parse_args()

    try:
        report = build(args.base)
    except Exception as exc:  # noqa: BLE001
        print(f"生成日报失败：{exc}", file=sys.stderr)
        return 1

    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(report)
        print(f"日报已写入 {args.out}")
    else:
        print(report)
    return 0


if __name__ == "__main__":
    sys.exit(main())
