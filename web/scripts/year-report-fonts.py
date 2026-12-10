#!/usr/bin/env python3
"""
Subset the year report (/2026) display fonts from the OFL sources.

Headlines use Noto Serif (one file per locale: SC, TC, JP, KR) pinned at weight 900; numerals use Fraunces
Italic pinned at weight 800, optical size 144. Each subset holds only the characters of that locale's
yearReport.* strings (with {site} filled in), the few shared state strings the page shows, digits, ASCII
and date units. Card names are user text and stay on the system serif.

Run again whenever the year report copy changes:
  python3 web/scripts/year-report-fonts.py <folder with the Google Fonts sources>
Sources (github.com/google/fonts, OFL 1.1): ofl/notoserif{sc,tc,jp,kr}/NotoSerif*[wght].ttf and
ofl/fraunces/Fraunces-Italic[SOFT,WONK,opsz,wght].ttf. Needs fonttools with brotli.
"""
import json, sys
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools import subset

src = Path(sys.argv[1])
web = Path(__file__).resolve().parent.parent
out = web / "public/fonts/year-report"
SITE = {"zh-Hant": "綺夢社", "zh-Hans": "绮梦社"}
SERIF = {"zh-Hans": "NotoSerifSC[wght].ttf", "zh-Hant": "NotoSerifTC[wght].ttf", "ja": "NotoSerifJP[wght].ttf", "ko": "NotoSerifKR[wght].ttf"}
SHARED_KEYS = ("state.loading", "community.failed", "linked.retry", "pass.signIn")
BASE = "".join(chr(c) for c in range(0x20, 0x7F)) + "月日年월일·…—「」『』、。，！？：；（）%"


def make(source: Path, axes: dict, text: str, target: Path):
    font = TTFont(source)
    instantiateVariableFont(font, axes, inplace=True)
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = ["kern", "liga", "palt", "vpal", "locl", "lnum", "tnum"]
    opts.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    opts.notdef_outline = True
    sub = subset.Subsetter(opts)
    sub.populate(text=text)
    sub.subset(font)
    font.flavor = "woff2"
    font.save(target)
    print(f"{target.name}: {len(set(text))} chars, {target.stat().st_size / 1024:.1f} KB")


for loc, file in SERIF.items():
    msgs = json.loads((web / f"src/locales/{loc}.json").read_text())
    strings = [v for k, v in msgs.items() if k.startswith("yearReport.") or k in SHARED_KEYS]
    text = "".join(strings).replace("{site}", SITE.get(loc, "SukiSuki")) + BASE
    make(src / file, {"wght": 900}, text, out / f"serif-{loc}.woff2")

make(src / "Fraunces-Italic[SOFT,WONK,opsz,wght].ttf", {"wght": 800, "opsz": 144, "SOFT": 0, "WONK": 1},
     "0123456789:,.%<— ", out / "fraunces-italic.woff2")
