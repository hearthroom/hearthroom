#!/usr/bin/env python3
"""
桌寵表情貼片的嘴對齊：把每個表情貼片裡的嘴搬到同一套造型說話口型（mouthopen）的嘴中心。

為什麼：表情貼片（expr-*）只有眼睛、嘴與一圈膚色邊的獨立小圖，嘴那一塊的左緣固定在 x=421，
嘴比較寬的表情（happy 72 px、wink 75 px）往右長，嘴中心就比說話口型與靜止時的微笑偏右，
night-imp 偏 9–11 px、頭轉向時看起來是「臉朝左、嘴靠右」。四套造型（day／night／night-imp／imp）
各有一組貼片，xmas 沿用 day 的貼片。

範圍：只動 happy、wink、dizzy（見 EXPRS）。做法：用 alpha 的連通塊找出嘴那一塊（離開眼睛與頭髮、在嘴的列範圍內），整塊搬到目標中心；
原位變透明（底下是臉底圖），貼片大小、其他部位、skin-*.json 都不動。
目標＝同一套造型 mouthopen 貼片的不透明外框中心（畫布座標）。

  python3 web/scripts/pet-outfit/align-mouth.py            # 乾跑：每個貼片印出嘴中心、目標、要搬的 px
  python3 web/scripts/pet-outfit/align-mouth.py --write    # 寫回 web/public/mascot/pet/<skin>-expr-*.webp
  python3 web/scripts/pet-outfit/align-mouth.py --preview DIR   # 另存前後對照 PNG

需要 opencv-python、numpy、Pillow。偏差小於 MOVE_MIN 的貼片不會動，所以重跑是安全的（搬完再跑會全部印「不動」）。
新增造型或表情時先乾跑看有沒有偏移；偵測不到嘴或要搬超過 MOVE_MAX 會印警告而不動。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

PET = Path(__file__).resolve().parents[2] / "public/mascot/pet"
SKINS = ["day", "night", "night-imp", "imp"]
# 只處理嘴大、外圈對稱的表情（放大看過：night-imp 的 happy 偏 +11、wink +12、dizzy +7 px）。
# 其餘表情（surprised／pout／shy／sleepy／peek）偏差在 ±4.5 px 內，而且嘴很小、外圈左右不對稱，
# 用外圈中心去搬反而更歪，所以不動。
EXPRS = ["happy", "dizzy", "wink"]
# 嘴那一塊的上緣落在畫布 y 的這個範圍（眼睛在它上面、領口毛邊在它下面）
MOUTH_TOP = (466, 492)
MOUTH_BOTTOM_MAX = 536
MOUTH_X = (395, 515)
MIN_AREA = 8
MOVE_MIN = 2  # 小於這個（畫布 px）不動
MOVE_MAX = 20  # 超過這個＝抓錯東西，不動並印警告


def parts(skin: str) -> dict:
    base = {p["id"]: p for p in json.loads((PET / "skin-day.json").read_text())["parts"]}
    sk = {p["id"]: p for p in json.loads((PET / f"skin-{skin}.json").read_text())["parts"]}
    return {**base, **sk}


def target_cx(ps: dict) -> float:
    p = ps["mouthopen"]
    a = np.array(Image.open(PET / p["tex"]).convert("RGBA"))
    ys, xs = np.nonzero(a[..., 3] > 8)
    return p["rect"][0] + (xs.min() + xs.max() + 1) / 2


def find_mouth(a: np.ndarray, rect):
    """回傳（嘴的遮罩，外框 x0, x1）；找不到回傳 None。"""
    x0, y0, _, _ = rect
    n, lbl, st, _ = cv2.connectedComponentsWithStats((a[..., 3] > 0).astype(np.uint8), connectivity=8)
    keep = np.zeros(a.shape[:2], bool)
    lo = hi = None
    for i in range(1, n):
        x, y, w, h, area = st[i]
        top, bot = y + y0, y + y0 + h
        if area < MIN_AREA or not (MOUTH_TOP[0] <= top <= MOUTH_TOP[1]) or bot > MOUTH_BOTTOM_MAX:
            continue
        if x + x0 < MOUTH_X[0] or x + x0 + w > MOUTH_X[1]:
            continue
        keep |= lbl == i
        lo = x + x0 if lo is None else min(lo, x + x0)
        hi = x + x0 + w if hi is None else max(hi, x + x0 + w)
    return (keep, lo, hi) if lo is not None else None


def move(a: np.ndarray, mask: np.ndarray, dx: int) -> np.ndarray:
    out = a.copy()
    out[mask] = 0
    ys, xs = np.nonzero(mask)
    out[ys, xs + dx] = a[ys, xs]
    return out


def main():
    write = "--write" in sys.argv
    prev = Path(sys.argv[sys.argv.index("--preview") + 1]) if "--preview" in sys.argv else None
    if prev:
        prev.mkdir(parents=True, exist_ok=True)
    moved = 0
    for skin in SKINS:
        ps = parts(skin)
        tx = target_cx(ps)
        print(f"== {skin}: 目標 x={tx:.1f}")
        for e in EXPRS:
            p = ps["expr-" + e]
            path = PET / p["tex"]
            a = np.array(Image.open(path).convert("RGBA"))
            found = find_mouth(a, p["rect"])
            if not found:
                print(f"  {e:10s} 警告：找不到嘴")
                continue
            mask, lo, hi = found
            cx = (lo + hi) / 2
            dx = round(tx - cx)
            tag = ""
            if abs(dx) < MOVE_MIN:
                tag = "（不動）"
            elif abs(dx) > MOVE_MAX:
                tag = "（太多，跳過）"
            print(f"  {e:10s} 嘴 x{lo}–{hi} 中心 {cx:6.1f}  搬 {dx:+d} px {tag}")
            if tag:
                continue
            out = move(a, mask, dx)
            moved += 1
            if prev:
                Image.fromarray(np.concatenate([a, out], 1)).save(prev / f"{skin}-{e}.png")
            if write:
                Image.fromarray(out).save(path, "WEBP", quality=92, alpha_quality=100, method=6, exact=True)
    print(f"{'已寫回' if write else '乾跑'}：{moved} 張貼片要搬")


if __name__ == "__main__":
    main()
