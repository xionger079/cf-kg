#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""命令行推送封装 —— 供 workflow 的告警/汇总步骤调用

用法：
    python scripts/notify_push.py --title "标题" --content "正文"
    python scripts/notify_push.py --title "标题" --content-file /tmp/report.md
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from SendNotify import push  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--title", required=True)
    ap.add_argument("--content", default="")
    ap.add_argument("--content-file", default=None)
    ap.add_argument("--center", action="store_true", help="标题用全角空格补白，模拟居中")
    ap.add_argument("--center-pad", type=int, default=2, help="两侧各加几个全角空格（默认 2）")
    args = ap.parse_args()

    content = args.content
    if args.content_file:
        try:
            with open(args.content_file, encoding="utf-8") as f:
                content = f.read()
        except OSError as exc:
            content = f"（读取内容文件失败：{exc}）"

    # 未配置 Webhook 属于「没打算推」，不算运行失败，避免每天飘红
    configured = any(
        (os.environ.get(k) or "").strip()
        for k in ("WECOM_WEBHOOK", "QYWX_WEBHOOK", "WEBHOOK_URL")
    )
    ok = push(args.title, content, center=args.center, center_pad=args.center_pad)
    if not configured:
        return 0
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
