#!/usr/bin/env python3
"""
桌寵換裝管線：一張核准的造型圖 → 一套跟 day 共用骨架的新衣服（skin-<name>.json、<name>-*.webp、hit-<name>.png）。

只換衣服：臉、眼、表情、嘴、頭髮、髮夾、蝴蝶結照用 day 的貼圖（臉底只去掉帽 T 的碎片），所以轉頭、眨眼、
視線、表情、口型、頭髮物理跟 day 一模一樣。整條流程沒有人手操作的編輯器（設定集「桌寵」）：

  gen   用 day 的合成圖當姿勢底稿、造型圖當服裝參考，請生圖模型重畫衣服：
        rest（站姿母圖）、nocape（拿掉披肩與骰子，補出披肩下的上臂與肩）、noarms（再拿掉兩手，補出被手擋住的
        身體與裙子），以及 day 的每個姿勢組（book、mug、hips、scope、wave、sit、doze）各一張。
        生過的圖存在工作目錄，重跑只補缺的；刪掉那張就重生。
  cut   以頭部特徵（SIFT）把每張圖對齊到 day 的畫布，站姿再把腳底對到地面；
        用三張母圖的差分切出披肩、骰子、手臂，用膚色與裙襬輪廓切出腿，被擋住的地方取自 nocape／noarms，
        再寫出貼圖、skin-<name>.json 與部位圖。
  sheet 把切好的部件合成靜態檢查圖（站姿與每個姿勢組）。
  review 用站上的渲染器在無頭 Chrome 裡把每個參數兩端、每個表情、姿勢組、手機大小與一段動作逐格畫出來
        （pet-frames.mjs），拼成檢查表與 GIF：對著看識別特徵、左右、穿模、接縫。

  python3 web/scripts/pet-outfit/outfit.py xmas [gen|cut|sheet|review|all]

需要 Python 3.10+、opencv-python、numpy、Pillow。gen 讀 NEWAPI_BASE_URL／NEWAPI_KEY／NEWAPI_IMAGE_MODEL
（`set -a; . ~/.config/greenshield/newapi.env`），金鑰不會印出來。工作目錄預設 ~/.cache/hearthroom-pet/<name>。
各造型的座標（腰線、骰子掛點、披肩範圍）寫在 <name>.json，對著 cut 輸出的 check-*.png 調。
"""
from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
PET = HERE.parent.parent / "public" / "mascot" / "pet"
W, H = 1024, 1536
GROUND = 1481  # root 節點的轉軸＝腳底
SETS = ["book", "mug", "hips", "scope", "wave", "sit", "doze"]
SEATED = {"sit", "doze"}
CELL = 23  # 網格每格約幾 px（day 的部件大多是這個密度）

# hit 圖的區域（skeleton.json 的 regions，值＝索引＋1）
REGION_OF = {
    "fronthair": "fronthair", "backhair": "backhair", "ponytail": "ponytail", "bow": "bow", "clip": "clip",
    "face": "face", "body": "torso", "cape": "torso", "armR_up": "armR", "armR_lo": "armR", "handR": "armR",
    "armL_up": "armL", "armL_lo": "armL", "handL": "armL", "skirt": "skirt", "legR_up": "legs", "legR_lo": "legs",
    "legL_up": "legs", "legL_lo": "legs", "die": "die",
}
ARM = {s: [f"arm{s}_up", f"arm{s}_lo", f"hand{s}"] for s in "RL"}
LEG = ["legR_up", "legR_lo", "legL_up", "legL_lo"]
HAND_LEN = 62  # day 的手：手腕轉軸到指尖


def log(*a):
    print(*a, flush=True)


# ---------- day 的部件 ----------

class Base:
    """底稿造型（day）：部件放回畫布上的 RGBA（0–1 浮點）"""

    def __init__(self, name: str):
        self.name = name
        self.skeleton = json.loads((PET / "skeleton.json").read_text())
        self.skin = json.loads((PET / f"skin-{name}.json").read_text())
        self.parts = {p["id"]: p for p in self.skin["parts"]}
        self._cache: dict[str, np.ndarray] = {}

    def canvas(self, pid: str, tex: np.ndarray | None = None) -> np.ndarray:
        if tex is None and pid in self._cache:
            return self._cache[pid]
        p = self.parts[pid]
        x, y, w, h = p["rect"]
        if tex is None:
            tex = np.asarray(Image.open(PET / p["tex"]).convert("RGBA").resize((w, h), Image.LANCZOS), np.float32) / 255
        out = np.zeros((H, W, 4), np.float32)
        out[y:y + h, x:x + w] = tex[: H - y, : W - x]
        if pid in self.parts and tex is not None and pid not in self._cache:
            self._cache[pid] = out
        return out

    def alpha(self, pid: str) -> np.ndarray:
        return self.canvas(pid)[..., 3]

    def visible(self, pid: str, params: dict) -> float:
        o = self.parts[pid].get("opacity")
        if not o:
            return 1
        return max(0, min(1, o.get("base", 0) + sum(params.get(k, 0) * v for k, v in o.get("by", {}).items())))

    def compose(self, params: dict, override: dict[str, np.ndarray] | None = None) -> np.ndarray:
        out = np.zeros((H, W, 4), np.float32)
        for p in sorted(self.parts.values(), key=lambda p: p["z"]):
            a = self.visible(p["id"], params)
            if a <= 0:
                continue
            src = (override or {}).get(p["id"])
            src = self.canvas(p["id"]) if src is None else src
            over(out, src, a)
        return out


def over(dst: np.ndarray, src: np.ndarray, a: float = 1.0):
    sa = src[..., 3:4] * a
    da = dst[..., 3:4]
    oa = sa + da * (1 - sa)
    rgb = (src[..., :3] * sa + dst[..., :3] * da * (1 - sa)) / np.maximum(oa, 1e-6)
    dst[..., :3] = rgb
    dst[..., 3:4] = oa


def set_params(s: str) -> dict:
    p = {"EyeOpen": 1, f"Set_{s}": 1, "HideArms": 1, "HideLocks": 1}
    if s in SEATED:
        p["HideBody"] = 1
    return p


def save_png(img: np.ndarray, path: Path):
    Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(path)


def load_png(path: Path) -> np.ndarray:
    return np.asarray(Image.open(path).convert("RGBA"), np.float32) / 255


def solid(img: np.ndarray) -> np.ndarray:
    """生圖的去背偶爾把一整塊（披肩內裡）留成半透明：離實心處超過 2px 的半透明拿掉，只留邊緣的抗鋸齒"""
    out = img.copy()
    near = cv2.dilate((img[..., 3] > 0.9).astype(np.uint8), disk(2)) > 0
    out[..., 3] = np.where(near, img[..., 3], 0)
    return out


def on_bg(img: np.ndarray, bg=(0.78, 0.86, 0.78)) -> np.ndarray:
    a = img[..., 3:4]
    return img[..., :3] * a + np.array(bg, np.float32) * (1 - a)


# ---------- 生圖 ----------

def relay(prompt: str, refs: list[Path], out: Path, tries: int = 6):
    """aixoras 的 /images/edits；直連與代理輪流試（中轉站兩條路會輪流斷）"""
    env = {k: os.environ.get(k, "") for k in ("NEWAPI_BASE_URL", "NEWAPI_KEY", "NEWAPI_IMAGE_MODEL")}
    if not env["NEWAPI_KEY"]:
        sys.exit("NEWAPI_KEY 沒設：先 set -a; . ~/.config/greenshield/newapi.env")
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    routes = [["--noproxy", "*"]] + ([["--proxy", proxy]] if proxy else [])
    body = out.with_suffix(".json")
    for i in range(tries):
        for route in routes:
            cmd = ["curl", "-sS", "-m", "900", *route, f"{env['NEWAPI_BASE_URL']}/v1/images/edits",
                   "-H", f"Authorization: Bearer {env['NEWAPI_KEY']}",
                   "-F", f"model={env['NEWAPI_IMAGE_MODEL'] or 'gpt-image-2.5-flare'}", "--form-string", f"prompt={prompt}",
                   "-F", "size=1024x1536", "-F", "background=transparent", "-F", "quality=high", "-F", "n=1",
                   *sum((["-F", f"image[]=@{r}"] for r in refs), []), "-o", str(body)]
            subprocess.run(cmd, capture_output=True)
            try:
                d = json.loads(body.read_text())["data"][0]
                if d.get("b64_json"):
                    out.write_bytes(base64.b64decode(d["b64_json"]))
                else:
                    import urllib.request
                    out.write_bytes(urllib.request.urlopen(d["url"], timeout=120).read())
                body.unlink(missing_ok=True)
                log("  生好", out.name)
                return True
            except Exception:
                head = body.read_text()[:160] if body.exists() else "（沒有回應）"
                log(f"  {out.name} 第 {i + 1} 次失敗：{head}")
                time.sleep(5)
    return False


def stage_gen(cfg: dict, base: Base, work: Path):
    gen, ref = work / "gen", work / "ref"
    gen.mkdir(parents=True, exist_ok=True)
    ref.mkdir(parents=True, exist_ok=True)
    save_png(base.compose({"EyeOpen": 1}), ref / "rest.png")
    for s in SETS:
        save_png(base.compose(set_params(s)), ref / f"{s}.png")
    look = HERE / cfg["look"]
    look_png = ref / "look.png"
    Image.open(look).convert("RGBA").save(look_png)
    P = cfg["prompts"]
    txt = lambda k, **kw: "\n".join(P[k]).format(outfit="\n".join(P["outfit"]), **kw)
    # rest 先生（後面的都拿它當服裝參考），nocape／noarms 是在 rest 上改
    if not (gen / "rest.png").exists():
        relay(txt("rest"), [ref / "rest.png", look_png], gen / "rest.png")
    jobs = [(txt("nocape"), [gen / "rest.png"], gen / "nocape.png"), (txt("noarms"), [gen / "rest.png"], gen / "noarms.png")]
    jobs += [(txt("set", pose=P["poses"][s]), [ref / f"{s}.png", gen / "rest.png", look_png], gen / f"{s}.png") for s in SETS]
    jobs = [j for j in jobs if not j[2].exists()]
    with ThreadPoolExecutor(len(jobs) or 1) as ex:
        list(ex.map(lambda j: relay(*j), jobs))
    missing = [p.name for p in [gen / "rest.png", *(j[2] for j in jobs)] if not p.exists()]
    if missing:
        sys.exit(f"還沒生好：{missing}，再跑一次 gen")


# ---------- 對齊 ----------

def gray(img: np.ndarray) -> np.ndarray:
    return cv2.cvtColor((on_bg(img, (1, 1, 1)) * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY)


def register(src: np.ndarray, dst: np.ndarray, dst_mask: np.ndarray | None) -> np.ndarray:
    """src → dst 的相似變換（平移、等比縮放、微轉）；dst_mask 限定只用 dst 那一塊的特徵（day 的臉與頭髮）。
    只限列數不夠：拿書的姿勢兩張圖的書上是同一張兔子小熊插畫，會對到書上去。
    頭部那塊特徵太少（揮手的手擋住一邊）就退回整個頭的高度，取內點多、比例合理的那個"""
    s = cv2.SIFT_create(5000)
    k1, d1 = s.detectAndCompute(gray(src), None)
    masks = [dst_mask] if dst_mask is not None else []
    rows = np.zeros((H, W), bool)
    rows[60:560] = True
    masks.append(rows)
    best = None
    for m in masks:
        k2, d2 = s.detectAndCompute(gray(dst), m.astype(np.uint8) * 255)
        good = [a for a, b in cv2.BFMatcher().knnMatch(d1, d2, k=2) if a.distance < 0.75 * b.distance]
        if len(good) < 8:
            continue
        p1 = np.float32([k1[a.queryIdx].pt for a in good])
        p2 = np.float32([k2[a.trainIdx].pt for a in good])
        A, inl = cv2.estimateAffinePartial2D(p1, p2, method=cv2.RANSAC, ransacReprojThreshold=3)
        if A is None:
            continue
        n, sc = int(inl.sum()), float(np.hypot(A[0, 0], A[1, 0]))
        err = float(np.abs(p1[inl[:, 0] == 1] @ A[:, :2].T + A[:, 2] - p2[inl[:, 0] == 1]).mean())
        if n >= 15 and err < 2.5 and 0.75 < sc < 1.35 and (best is None or n > best[1]):
            best = (A, n, sc, err)
        if best and m is dst_mask and best[1] >= 40:
            break
    if best is None:
        raise SystemExit("    對不齊（頭部被改掉了？）：刪掉這張重生")
    A, n, sc, err = best
    log(f"    對齊：{n} 個特徵點，縮放 {sc:.3f}，位移 {A[:, 2].round(1)}，誤差 {err:.2f}px")
    return A


def warp(img: np.ndarray, A: np.ndarray, rows: np.ndarray | None = None, height: int = H) -> np.ndarray:
    big = cv2.warpAffine(img, A, (W, H + 500), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))
    if rows is not None:
        mx = np.tile(np.arange(W, dtype=np.float32), (H, 1))
        my = np.tile(rows[:, None].astype(np.float32), (1, W))
        big = cv2.remap(big, mx, my, cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))
    return solid(np.clip(big[:height], 0, 1))


def bottom(a: np.ndarray) -> int:
    return int(np.nonzero((a > 0.5).any(1))[0].max())


def stretch_rows(y0: float, src_y: float, dst_y: float) -> np.ndarray:
    """y0 以上不動，以下線性伸縮讓 src_y 落到 dst_y：回傳每一列要取原圖的哪一列"""
    k = (dst_y - y0) / (src_y - y0)
    ys = np.arange(H, dtype=np.float32)
    return np.where(ys < y0, ys, y0 + (ys - y0) / k)


def hem_top(img: np.ndarray, y_from=700) -> int:
    """裙襬毛邊的上緣：第一段橫跨整條裙子的白（書頁也是白的，但只在中間一塊、還有插畫）"""
    hsv = cv2.cvtColor((img[..., :3] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV_FULL)
    white = (hsv[..., 1] < 25) & (hsv[..., 2] > 200)  # 皮膚的飽和度約 30，不能算白
    solid = img[..., 3] > 0.5
    frac = (white & solid)[:, 250:660].sum(1) / np.maximum(1, solid[:, 250:660].sum(1))
    wide = solid[:, 250:660].sum(1) > 250
    for y in range(y_from, H - 6):
        if all(frac[y + i] > 0.45 and wide[y + i] for i in range(6)):
            return y
    raise SystemExit("找不到裙襬毛邊")


# ---------- 遮罩 ----------

def skin_mask(img: np.ndarray, strict: bool = True) -> np.ndarray:
    """膚色。strict：只認亮的膚色（襯裙的粉白也很接近，要分開時用）；寬鬆的連陰影一起，要配差分用"""
    hsv = cv2.cvtColor((img[..., :3] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV_FULL).astype(int)
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    if strict:
        return (h >= 11) & (h <= 24) & (s >= 24) & (s < 140) & (v > 200) & (img[..., 3] > 0.5)
    return ((h < 30) | (h > 240)) & (s > 15) & (s < 150) & (v > 110) & (img[..., 3] > 0.5)


def white_mask(img: np.ndarray) -> np.ndarray:
    """白毛邊、白襯裙（手捏著的那一小撮不算手）"""
    hsv = cv2.cvtColor((img[..., :3] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV_FULL).astype(int)
    return (hsv[..., 1] < 20) & (hsv[..., 2] > 200)


def shade_mask(img: np.ndarray) -> np.ndarray:
    """陰影裡的皮膚（披肩投在手臂上的影子）：比白毛邊飽和、比絨布淡"""
    hsv = cv2.cvtColor((img[..., :3] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV_FULL).astype(int)
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    return (h >= 3) & (h <= 25) & (s >= 35) & (s <= 110) & (v >= 130) & (img[..., 3] > 0.5)


def hair_mask(img: np.ndarray) -> np.ndarray:
    """草莓粉到蜜桃色的頭髮：生圖重畫的頭髮不能進身體層（頭髮一律用 day 的）"""
    hsv = cv2.cvtColor((img[..., :3] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV_FULL).astype(int)
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    return dilate((h >= 3) & (h <= 20) & (s >= 75) & (s <= 135) & (v > 180) & (img[..., 3] > 0.5), 1)


def extend_up(t: np.ndarray, m: np.ndarray, top: int) -> np.ndarray:
    """m 的每一欄，從最上面那格往上補到 top：顏色取那一欄往下第 4 格（躲開最上緣的外框線）"""
    out = t.copy()
    for x in np.nonzero(m.any(0))[0]:
        ys = np.nonzero(m[:, x])[0]
        y0 = ys.min()
        if y0 <= top:
            continue
        src = out[min(y0 + 4, ys.max()), x].copy()
        src[3] = 1
        out[top:y0, x] = src
    return out


def legs_of(img: np.ndarray, zone: np.ndarray, knee: int) -> np.ndarray:
    """腿：膝蓋以下都是；膝蓋往上每一欄沿著大腿（皮膚、陰影、外框線）走，碰到襯裙（粉白）或絨布為止"""
    hsv = cv2.cvtColor((img[..., :3] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV_FULL).astype(int)
    s, v = hsv[..., 1], hsv[..., 2]
    # 透明不算停（大腿外緣是斜的，靠邊那幾欄膝蓋處是空的、上面才是腿）
    stop = (img[..., 3] > 0.5) & (((s < 24) & (v > 185)) | ((s > 150) & (v < 230))) | ~zone
    # 連續 4 格才算碰到（大腿上的小亮點不算）；每欄的停點再跟左右 9 欄取中位數，大腿的外框線那一兩欄才不會提早停
    run = stop.copy()
    for k in range(1, 4):
        run[k:] &= stop[:-k]
    top = np.full(W, knee)
    for x in np.nonzero(zone[knee])[0]:
        hit = np.nonzero(run[:knee, x])[0]
        top[x] = hit.max() + 1 if hit.size else 0
    top = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(top, 4, mode="edge"), 9), axis=1)
    m = (img[..., 3] > 0.5) & zone & (np.arange(H)[:, None] >= knee)
    h = hsv[..., 0]
    frill = ((h < 8) | (h > 240)) & (s < 70) & (v > 180)  # 襯裙荷葉邊偏紅的粉白；大腿偏橘
    m |= (img[..., 3] > 0.02) & zone & (np.arange(H)[:, None] >= top[None, :]) & (np.arange(H)[:, None] < knee) & ~frill
    return opened(m, 1)


def diff_mask(a: np.ndarray, b: np.ndarray, thr=22.0) -> np.ndarray:
    la = cv2.cvtColor(on_bg(a, (0, 1, 0)).astype(np.float32), cv2.COLOR_RGB2Lab)
    lb = cv2.cvtColor(on_bg(b, (0, 1, 0)).astype(np.float32), cv2.COLOR_RGB2Lab)
    return np.linalg.norm(la - lb, axis=2) > thr


def disk(r: int):
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))


def dilate(m: np.ndarray, r: int) -> np.ndarray:
    return cv2.dilate(m.astype(np.uint8), disk(r)) > 0 if r > 0 else m


def erode(m: np.ndarray, r: int) -> np.ndarray:
    return cv2.erode(m.astype(np.uint8), disk(r)) > 0


def close(m: np.ndarray, r: int) -> np.ndarray:
    return cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_CLOSE, disk(r)) > 0


def opened(m: np.ndarray, r: int) -> np.ndarray:
    return cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_OPEN, disk(r)) > 0


def keep_big(m: np.ndarray, min_area: int) -> np.ndarray:
    n, lab, st, _ = cv2.connectedComponentsWithStats(m.astype(np.uint8), 8)
    ok = [i for i in range(1, n) if st[i, cv2.CC_STAT_AREA] >= min_area]
    return np.isin(lab, ok)


def fill_holes(m: np.ndarray) -> np.ndarray:
    m8 = m.astype(np.uint8) * 255
    ff = m8.copy()
    cv2.floodFill(ff, np.zeros((H + 2, W + 2), np.uint8), (0, 0), 255)
    return m | (ff == 0)


def box(b) -> np.ndarray:
    m = np.zeros((H, W), bool)
    m[b[1]:b[3], b[0]:b[2]] = True
    return m


def nearest(labels: dict[str, np.ndarray], within: np.ndarray) -> dict[str, np.ndarray]:
    """within 裡的每一點分給最近的那個 day 部件"""
    ids = list(labels)
    dist = np.stack([cv2.distanceTransform((~labels[i]).astype(np.uint8), cv2.DIST_L2, 5) for i in ids])
    arg = dist.argmin(0)
    return {i: within & (arg == k) for k, i in enumerate(ids)}


def inpaint(img: np.ndarray, region: np.ndarray, r=9) -> np.ndarray:
    """region 裡沒畫的地方（透明）用周圍補滿：只用在被頭髮、披肩擋住、平常看不到的小塊"""
    hole = region & (img[..., 3] < 0.5)
    if not hole.any():
        return img
    rgb = (img[..., :3] * 255).astype(np.uint8)
    out = img.copy()
    out[..., :3] = cv2.inpaint(rgb, hole.astype(np.uint8), r, cv2.INPAINT_TELEA) / 255
    out[..., 3] = np.where(hole, 1, img[..., 3])
    return out


def masked(img: np.ndarray, m: np.ndarray, feather: int = 0) -> np.ndarray:
    a = m.astype(np.float32)
    if feather:
        a = cv2.GaussianBlur(a, (0, 0), feather) * m  # 只往內柔
    out = img.copy()
    out[..., 3] = img[..., 3] * a
    return out


# ---------- 切件 ----------

def clean_face(base: Base) -> np.ndarray:
    """day 的臉底下巴下面帶著帽 T 的碎片：跟臉不相連、在下巴以下的塊拿掉"""
    f = base.canvas("face").copy()
    n, lab, st, _ = cv2.connectedComponentsWithStats((f[..., 3] > 0.02).astype(np.uint8), 8)
    chin = 535
    for i in range(1, n):
        if st[i, cv2.CC_STAT_TOP] > chin:
            f[lab == i] = 0
    return f


def stage_cut(cfg: dict, base: Base, work: Path, out_dir: Path):
    name = cfg["name"]
    gen, cut = work / "gen", work / "cut"
    cut.mkdir(exist_ok=True)
    day_rest = base.compose({"EyeOpen": 1})
    # 對齊用的特徵只取 day 畫在最上面的頭部（臉、瀏海、髮夾、蝴蝶結）
    front = np.any([base.alpha(p["id"]) > 0.5 for p in base.parts.values() if p["node"] == "head" and p["z"] >= 50 and base.visible(p["id"], {"EyeOpen": 1}) > 0], 0)
    log("對齊 rest（頭部特徵＋腳底落地）")
    raw = load_png(gen / "rest.png")
    A = register(raw, day_rest, front)
    tmp = warp(raw, A, height=H + 500)
    rows = stretch_rows(cfg["hip"], bottom(tmp[..., 3]), bottom(day_rest[..., 3]))
    M = warp(raw, A, rows)

    def follow(p: Path) -> np.ndarray:
        """在 rest 上改出來的圖：先對到 rest 原圖（全身特徵），再走 rest 的同一套變換"""
        img = load_png(p)
        B = register(img, raw, None)
        Bh = np.vstack([B, [0, 0, 1]])
        Ah = np.vstack([A, [0, 0, 1]])
        return warp(img, (Ah @ Bh)[:2], rows)

    log("對齊 nocape、noarms")
    V1, V2 = follow(gen / "nocape.png"), follow(gen / "noarms.png")
    for k, v in {"rest": M, "nocape": V1, "noarms": V2}.items():
        save_png(v, cut / f"aligned-{k}.png")

    rest_p = {"EyeOpen": 1}
    face = clean_face(base)
    heads = [p for p in base.parts.values() if p["node"] == "head" and base.visible(p["id"], rest_p) > 0]
    headU = np.zeros((H, W), bool)
    for p in heads:
        headU |= (face if p["id"] == "face" else base.canvas(p["id"]))[..., 3] > 0.5
    fig = M[..., 3] > 0.5
    waist = cfg["waist"]
    rowsY = np.arange(H)[:, None] * np.ones((1, W))
    tex: dict[str, np.ndarray] = {"face": face}

    # 披肩與骰子：母圖跟 nocape 不一樣的地方
    d1 = diff_mask(M, V1) & fig
    die = fill_holes(close(keep_big(d1 & box(cfg["die"]["box"]), 60), 4))
    # 兩張都沒有披肩：兩邊都不一樣才算（只跟一張比，生圖的細微漂移會被當成披肩）；披肩投在手臂上的影子不算
    cape = d1 & diff_mask(M, V2) & ~shade_mask(M) & box(cfg["cape"]["box"]) & ~box(cfg["die"]["box"])
    cape = fill_holes(close(keep_big(opened(cape, 2), 800), 6)) & fig
    # 毛邊是毛茸茸的半透明，差分抓不全：緊貼著的白毛也算披肩
    hsv = cv2.cvtColor((M[..., :3] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV_FULL).astype(int)
    fur = (hsv[..., 1] < 40) & (hsv[..., 2] > 170) & (M[..., 3] > 0.05)
    cape |= dilate(cape, 4) & fur & box(cfg["cape"]["box"])
    # 被頭髮擋住的那一圈也補上（轉頭時露出來）
    cape_full = cape | (fill_holes(close(cape, 25)) & headU & (rowsY > 520))
    tex["cape"] = inpaint(masked(M, cape), cape_full)
    tex["die"] = masked(M, dilate(die, 1))

    # 手臂＝nocape 有、noarms 沒有的那塊膚色（裙子、襯裙兩張都有，差分不會算進來）；上臂被披肩蓋住的那段也在 nocape 上
    d12 = diff_mask(V1, V2)
    hue = cv2.cvtColor((V1[..., :3] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV_FULL)[..., 0].astype(int)
    # 襯裙的粉白色相偏紅（0–5），皮膚偏橘（約 15–20）：只認橘的，手捏裙襬那一圈荷葉邊才不會被當成手
    sk1 = skin_mask(V1, strict=False) & (hue >= 7) & (hue <= 30) & ~white_mask(V1) & d12
    arms = np.zeros((H, W), bool)
    pivots = cfg.setdefault("pivots", {})
    for s, ids in ARM.items():
        zone = dilate(np.any([base.alpha(i) > 0.3 for i in ids], 0), 15) & ~headU & (rowsY > cfg["shoulder"])
        arm = keep_big(sk1 & zone, 300)
        n, lab, st, _ = cv2.connectedComponentsWithStats(arm.astype(np.uint8), 8)
        arm = lab == 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA])) if n > 1 else arm  # 只留一整條手臂
        arm = fill_holes(close(arm, 4))
        arm = dilate(arm, 2) & (V1[..., 3] > 0.3) & zone & (d12 | arm)  # 外框線
        arms |= arm
        up, lo, hand = ids
        parts = nearest({i: base.alpha(i) > 0.5 for i in (up, lo)}, arm)
        # 手掌照她自己的手腕切（每套手垂的長度不一樣），手腕的轉軸跟著搬過去
        ys = np.nonzero(arm.any(1))[0]
        wrist = int(ys.max()) - HAND_LEN
        row = np.nonzero(arm[wrist])[0]
        pivots[hand] = [float(row.mean()), float(wrist)]
        parts[hand] = arm & (rowsY >= wrist)
        parts[lo] &= rowsY < wrist
        for i in ids:
            tex[i] = masked(V1, dilate(parts[i], 6) & arm)

    # 身體與裙子整塊取 noarms（兩側沒被手擋、肩上沒有披肩，被擋住的地方本來就畫好了）。
    # 不跟母圖拼：兩張的蝴蝶結位置、裙襬輪廓不一樣，拼起來會出現兩個蝴蝶結、手的白邊
    legzone = dilate(np.any([base.alpha(i) > 0.3 for i in LEG], 0), 30) & (rowsY > waist)
    knee = cfg["knee"]
    legs = keep_big(legs_of(V2, legzone, knee), 400)
    ov = 10

    def layer(region: np.ndarray) -> np.ndarray:
        return masked(V2, region & ~hair_mask(V2))

    # 身體只在軀幹範圍裡（day 身體附近、披肩左右之間）：馬尾在身體後面，範圍外的東西會蓋到它
    cb = cfg["cape"]["box"]
    torso = dilate(base.alpha("body") > 0.5, 20) & box([cb[0], 0, cb[2], H])
    upper = (rowsY > 470) & ~(headU & (rowsY < 548)) & torso
    body = layer((V2[..., 3] > 0.3) & (rowsY < waist + ov) & upper)
    body_full = (body[..., 3] > 0.5) | (fill_holes(close(body[..., 3] > 0.5, 25)) & headU & (rowsY > 520) & torso)
    tex["body"] = inpaint(body, body_full)
    lower = (rowsY >= waist - ov) & ~(rowsY < waist) | ((rowsY >= waist - ov) & ~headU)
    skirt_v2 = keep_big((V2[..., 3] > 0.02) & lower & ~dilate(legs, 1), 2000)
    skirt_v2 &= ~(legzone & (rowsY > knee - 120) & ~opened(skirt_v2, 2))  # 襯裙下緣腿邊殘下的細外框線
    skirt_v2 = keep_big(skirt_v2, 2000)
    tex["skirt"] = layer(skirt_v2)

    # 腿：跟裙子同一張（noarms）；往上伸進裙子底下的那段，每一欄照最上面那格大腿的顏色往上補（抬腿時不露縫）
    parts = nearest({i: base.alpha(i) > 0.5 for i in LEG}, legzone)
    for i in LEG:
        mine = dilate(parts[i] & legs, 6) & legs
        t = masked(V2, mine)
        if i.endswith("_up"):
            t = extend_up(t, mine, waist + 40)
        tex[i] = t

    # ---------- 姿勢組 ----------
    hemM = hem_top(M)
    drop = []
    for s in SETS:
        if not (gen / f"{s}.png").exists():
            log(f"  沒有 {s} 的圖：這套不演這個姿勢")
            drop.append(s)
            continue
        log(f"對齊 {s}")
        raw_s = load_png(gen / f"{s}.png")
        dref = base.compose(set_params(s))
        above = np.any([base.alpha(p["id"]) > 0.5 for p in base.parts.values() if p["node"] == f"set-{s}" and p["z"] > 50] or [np.zeros((H, W), bool)], 0)
        As = register(raw_s, dref, front & ~dilate(above, 4))
        S = warp(raw_s, As, height=H + 500)
        if s not in SEATED:  # 身長對到母圖：裙襬毛邊對齊（腰線跟著對上），對不出合理的比例就退回腳底落地
            hs, fs = hem_top(S), bottom(S[..., 3])
            k = (hemM - 560) / (hs - 560)
            rows_s = stretch_rows(560, hs, hemM) if 0.85 < k < 1.2 else stretch_rows(cfg["hip"], fs, GROUND)
            log(f"    身長：毛邊 {hs}→{hemM}（×{k:.3f}）" + ("" if 0.85 < k < 1.2 else "，不合理，改用腳底"))
            S = warp(raw_s, As, rows_s)
        else:
            S = S[:H]
        save_png(S, cut / f"aligned-{s}.png")
        ids = [p["id"] for p in base.parts.values() if p["node"] == f"set-{s}"]
        main = f"set-{s}"
        others = np.any([base.alpha(i) > 0.5 for i in ids if i != main] or [np.zeros((H, W), bool)], 0)
        figS = S[..., 3] > 0.3
        for i in ids:
            if i != main:  # 前景小塊（揮手的指尖、望遠鏡、坐姿的脖子）：照 day 那塊的範圍
                tex[i] = masked(S, dilate(base.alpha(i) > 0.5, 3) & figS)
                continue
            R = dilate(base.alpha(i) > 0.5, 3) | ~headU
            R &= ~others
            if s not in SEATED:  # 骰子掛在腰線下，站著的姿勢照用會擺的那顆
                R &= ~box(cfg["die"]["box"])
                # 腰線以下只留從上面伸下來的手（跟腰線以上相連的膚色），腿不算
                n, lab = cv2.connectedComponents(close(skin_mask(S), 2).astype(np.uint8), connectivity=8)
                arms_ = np.isin(lab, [i for i in np.unique(lab[waist - 20:waist]) if i])
                hands = dilate(arms_ & (rowsY > waist - 20), 3) & figS
                R &= (rowsY <= waist + ov) | hands
            m = R & figS
            a = masked(S, m)
            if s not in SEATED:  # 下緣柔一點，跟底下的裙子接起來
                fade = np.clip((waist + ov - rowsY) / 10 + 0.5, 0, 1)
                a[..., 3] *= np.maximum(fade, hands)
            tex[i] = a

    write_outfit(cfg, base, tex, out_dir, drop)


# ---------- 寫檔 ----------

def bbox(a: np.ndarray, pad=2):
    ys, xs = np.nonzero(a > 0.01)
    x0, y0 = max(0, xs.min() - pad), max(0, ys.min() - pad)
    x1, y1 = min(W, xs.max() + 1 + pad), min(H, ys.max() + 1 + pad)
    return int(x0), int(y0), int(x1 - x0), int(y1 - y0)


def write_outfit(cfg: dict, base: Base, tex: dict[str, np.ndarray], out: Path, drop: list[str]):
    name = cfg["name"]
    skin = json.loads(json.dumps(base.skin))
    parts = []
    for p in skin["parts"]:
        pid = p["id"]
        if any(p["node"] == f"set-{s}" for s in drop):
            continue
        if pid not in tex:
            parts.append(p)  # 頭上的部件照用 day 的貼圖
            continue
        t = tex[pid]
        x, y, w, h = bbox(t[..., 3])
        crop = t[y:y + h, x:x + w]
        fn = f"{name}-{pid}.webp"
        im = Image.fromarray((np.clip(crop, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA")
        im.save(out / fn, "WEBP", quality=90, alpha_quality=100, method=6)
        q = {**p, "tex": fn, "rect": [x, y, w, h], "grid": [max(2, round(w / CELL)), max(2, round(h / CELL))]}
        parts.append(q)
    by = {p["id"]: p for p in parts}
    # 裙子：彎曲從腰線算起
    sx, sy, sw, sh = by["skirt"]["rect"]
    by["skirt"]["bend"] = {"root": [cfg["center"], cfg["waist"]], "tip": [cfg["center"], sy + sh], "angle": {"Skirt": 1}, "power": 1.4}
    # 姿勢組上場時，原本的骰子與披肩收起來（姿勢圖自己畫了）
    # 披肩：新部件，掛在身體上，蓋在上臂上面
    c = cfg["cape"]
    t = tex["cape"]
    x, y, w, h = bbox(t[..., 3])
    Image.fromarray((np.clip(t[y:y + h, x:x + w], 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(out / f"{name}-cape.webp", "WEBP", quality=90, alpha_quality=100, method=6)
    parts.append({"id": "cape", "tex": f"{name}-cape.webp", "rect": [x, y, w, h], "node": "body", "z": 38,
                  "grid": [max(2, round(w / CELL)), max(2, round(h / CELL))],
                  "bend": {"root": c["root"], "tip": [c["root"][0], y + h], "angle": {"Cape": 1}, "power": 1.3},
                  "opacity": {"base": 1, "by": {"HideArms": -1, "HideBody": -1}}})
    skin["parts"] = parts
    # 骰子的掛點、坐下時沉多少（各造型各量各的）
    nodes = {n["id"]: n for n in skin.get("nodes", [])}
    skel = {n["id"]: n for n in base.skeleton["nodes"]}
    nodes["die"] = {**skel["die"], "pivot": cfg["die"]["pivot"]}
    for k, pv in cfg.get("pivots", {}).items():
        nodes[k] = {**nodes.get(k, skel[k]), "pivot": pv}
    root = json.loads(json.dumps(nodes.get("root", skel["root"])))
    for s in SEATED:
        if s in drop:
            continue
        a = tex[f"set-{s}"][..., 3]
        root.setdefault("moveY", {})[f"Set_{s}"] = GROUND - bottom(a)
    nodes["root"] = root
    skin["nodes"] = list(nodes.values())
    skin["physics"] = cfg["physics"]
    (out / f"skin-{name}.json").write_text(json.dumps(skin, ensure_ascii=False, separators=(",", ":")) + "\n")
    write_hit(cfg, base, skin, tex, out)
    log(f"寫好 skin-{name}.json：{len(parts)} 個部件")


def write_hit(cfg: dict, base: Base, skin: dict, tex: dict[str, np.ndarray], out: Path):
    regions = base.skeleton["regions"]
    day_hit = np.asarray(Image.open(PET / f"hit-{base.name}.png").resize((W, H), Image.NEAREST))
    head_vals = {regions.index(r) + 1 for r in ("face", "eyes", "mouth", "neck")}
    lab = np.zeros((H, W), np.uint8)
    rest_p = {"EyeOpen": 1}
    for p in sorted(skin["parts"], key=lambda p: p["z"]):
        o = p.get("opacity")
        if o and o.get("base", 0) + sum(rest_p.get(k, 0) * v for k, v in o.get("by", {}).items()) <= 0:
            continue
        reg = REGION_OF.get(p["id"])
        if not reg:
            continue
        a = tex[p["id"]][..., 3] if p["id"] in tex else base.alpha(p["id"])
        m = a > 0.5
        if reg == "face":  # 臉上的眼睛、嘴、脖子照 day 的部位圖
            lab[m] = np.where(np.isin(day_hit[m], list(head_vals)), day_hit[m], regions.index("face") + 1)
        else:
            lab[m] = regions.index(reg) + 1
    Image.fromarray(lab).resize((W // 4, H // 4), Image.NEAREST).save(out / f"hit-{cfg['name']}.png", optimize=True)


# ---------- 檢查圖 ----------

def stage_sheet(cfg: dict, work: Path, out: Path):
    name = cfg["name"]
    sk = Base(name)
    shots = [("rest", {"EyeOpen": 1})] + [(s, set_params(s)) for s in SETS if f"set-{s}" in sk.parts]
    ims = [on_bg(sk.compose(p)) for _, p in shots]
    row = np.concatenate(ims, 1)
    Image.fromarray((row * 255).astype(np.uint8)).resize((row.shape[1] // 3, row.shape[0] // 3), Image.LANCZOS).save(work / "check-sheet.png")
    log("檢查圖：", work / "check-sheet.png")


def stage_review(cfg: dict, work: Path):
    """跑 pet-frames.mjs（站上的渲染器、無頭 Chrome），再把每一格拼成檢查表"""
    from PIL import ImageDraw
    frames = work / "frames"
    subprocess.run(["node", str(HERE / "pet-frames.mjs"), cfg["name"], str(frames)], check=True)

    def tile(names: list[str], file: str, cols: int, w: int):
        ims = [Image.open(frames / f"{n}.png").convert("RGB") for n in names]
        h = round(w * ims[0].height / ims[0].width)
        sheet = Image.new("RGB", (cols * w, -(-len(ims) // cols) * (h + 18)), "white")
        d = ImageDraw.Draw(sheet)
        for i, (n, im) in enumerate(zip(names, ims)):
            x, y = (i % cols) * w, (i // cols) * (h + 18)
            sheet.paste(im.resize((w, h), Image.LANCZOS), (x, y + 18))
            d.text((x + 4, y + 3), n, fill=(60, 40, 40))
        sheet.save(work / file)
        log("檢查表：", work / file)

    keys = ["AngleX", "AngleY", "AngleZ", "EyeX", "EyeY", "EyeOpen", "MouthOpen", "BodyZ", "Breath", "ArmR", "ArmL", "ElbowR",
            "ElbowL", "WristR", "WristL", "LegR", "LegL", "KneeR", "KneeL", "Ponytail", "HairFront", "HairBack", "Skirt", "Cape",
            "Die", "Dangle", "Jump", "Squash"]
    tile([f"param-{k}-{e}" for k in keys for e in "ab"], "sheet-params.png", 8, 220)
    exprs = ["happy", "surprised", "pout", "shy", "sleepy", "dizzy", "wink", "peek"]
    tile(["rest", *[f"expr-{e}" for e in exprs], "param-MouthOpen-b", "param-EyeOpen-a", "param-EyeOpen-b"], "sheet-expressions.png", 6, 300)
    tile(["day-rest", "rest", *[n for s in SETS for n in (f"day-set-{s}", f"set-{s}", f"set-{s}-half")]], "sheet-sets.png", 6, 300)
    tile(["phone-rest", "phone-peek", "phone-wave", "phone-happy"], "sheet-phone.png", 4, 260)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    cfg = json.loads((HERE / f"{sys.argv[1]}.json").read_text())
    cfg["name"] = sys.argv[1]
    stage = sys.argv[2] if len(sys.argv) > 2 else "all"
    work = Path(os.environ.get("PET_WORK", Path.home() / ".cache" / "hearthroom-pet" / cfg["name"]))
    work.mkdir(parents=True, exist_ok=True)
    base = Base(cfg["base"])
    if stage in ("gen", "all"):
        stage_gen(cfg, base, work)
    if stage in ("cut", "all"):
        stage_cut(cfg, base, work, PET)
    if stage in ("sheet", "cut", "all"):
        stage_sheet(cfg, work, PET)
    if stage in ("review", "all"):
        stage_review(cfg, work)


if __name__ == "__main__":
    main()
