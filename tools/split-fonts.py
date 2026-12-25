"""Cut every font into small unicode-range slices so a page only downloads
the characters it actually shows.

    python3 tools/split-fonts.py

Sources:
  fonts/*.woff2          the subsets that shipped with 纸间
  fonts/src/*.ttf        Google Fonts (OFL):
                         https://github.com/google/fonts/tree/main/ofl/<name>
  fonts/src/smiley/      得意黑 Smiley Sans (OFL):
                         https://github.com/atelier-anchor/smiley-sans/releases

Writes public/fonts/<id>/*.woff2 and public/fonts/manifest.json, which
lib/editor/fontfaces.ts turns into FontFace objects at runtime.

Three kinds of slice per font:
  b.woff2   Latin, punctuation, symbols
  r<n>      common characters, cut by rank in tools/char-rank.txt (the same
            cut for every font, so the browser builds those ranges once)
  t<n>      the font's remaining rare characters, by contiguous code point span
Rare spans are registered first, so the ranked slices win wherever they overlap.
"""

from __future__ import annotations

import io
import json
import shutil
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent

# id, family name used in CSS, source file
FONTS = [
    ("hand", "Zhijian Hand", "fonts/JasonHandwriting2.woff2"),
    ("round", "Zhijian Round", "fonts/Round.woff2"),
    ("flow", "Zhijian Flow", "fonts/Flow.woff2"),
    ("casual", "Zhijian Casual", "fonts/Casual.woff2"),
    ("quiet", "Zhijian Quiet", "fonts/Quiet.woff2"),
    ("marker", "Zhijian Marker", "fonts/Marker.woff2"),
    ("kai", "Zhijian Kai", "fonts/Kai.woff2"),
    ("song", "Zhijian Song", "fonts/Song.woff2"),
    ("kuaile", "Zhijian Kuaile", "fonts/src/ZCOOLKuaiLe-Regular.ttf"),
    ("xiaowei", "Zhijian Xiaowei", "fonts/src/ZCOOLXiaoWei-Regular.ttf"),
    ("huangyou", "Zhijian Huangyou", "fonts/src/ZCOOLQingKeHuangYou-Regular.ttf"),
    ("brush", "Zhijian Brush", "fonts/src/MaShanZheng-Regular.ttf"),
    ("cursive", "Zhijian Cursive", "fonts/src/ZhiMangXing-Regular.ttf"),
    ("longcang", "Zhijian Longcang", "fonts/src/LongCang-Regular.ttf"),
    ("smiley", "Zhijian Smiley", "fonts/src/smiley/SmileySans-Oblique.ttf"),
    ("manhei", "Zhijian Manhei", "fonts/src/new/LxgwMarkerGothic-v1.013/LxgwMarkerGothic-v1.013/fonts/ttf/LXGWMarkerGothic-Regular.ttf"),
    ("yozai", "Zhijian Yozai", "fonts/src/new/Yozai-Regular.ttf"),
    ("yuan975", "Zhijian Yuan975", "fonts/src/new/LXGW975YuanSC-500W.ttf"),
    ("chillround", "Zhijian ChillRound", "fonts/src/new/ChillRoundM_v1.805/ChillRoundM_v1.805/ChillRoundM.ttf"),
    ("zhuokai", "Zhijian Zhuokai", "fonts/src/new/ChillZhuoKai_R.otf"),
    ("maocao", "Zhijian Maocao", "fonts/src/new/LiuJianMaoCao-Regular.ttf"),
]

RANK_SIZES = [120, 160, 220, 300, 420, 600, 800]
TAIL = 900


def ranges(codes) -> str:
    codes = sorted(set(codes))
    out = []
    start = prev = codes[0]
    for code in codes[1:]:
        if code == prev + 1:
            prev = code
            continue
        out.append((start, prev))
        start = prev = code
    out.append((start, prev))
    return ",".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in out)


def rank_spans(total: int) -> list[tuple[int, int]]:
    spans = []
    index = 0
    sizes = list(RANK_SIZES)
    while index < total:
        size = sizes.pop(0) if sizes else RANK_SIZES[-1]
        spans.append((index, min(total, index + size)))
        index += size
    return spans


def is_basic(code: int) -> bool:
    return code < 0x2E80 or 0x3000 <= code <= 0x303F or 0xFF00 <= code <= 0xFFEF


def rename(font: TTFont, family: str) -> None:
    table = font["name"]
    keep = {0, 7, 8, 9, 11, 12, 13, 14}
    table.names = [record for record in table.names if record.nameID in keep]
    for name_id, value in (
        (1, family),
        (2, "Regular"),
        (3, f"{family} slice"),
        (4, family),
        (6, family.replace(" ", "")),
    ):
        table.setName(value, name_id, 3, 1, 0x409)


def cut(source: bytes, codes, family: str, target: Path) -> int:
    font = TTFont(io.BytesIO(source))
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.notdef_outline = True
    options.hinting = False
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=codes)
    subsetter.subset(font)
    rename(font, family)
    font.flavor = "woff2"
    font.save(target)
    return target.stat().st_size


def main() -> None:
    rank_text = (ROOT / "tools/char-rank.txt").read_text(encoding="utf-8")
    rank = [ord(ch) for ch in rank_text]
    rank_set = set(rank)
    spans = rank_spans(len(rank))
    out_root = ROOT / "public/fonts"
    if out_root.exists():
        shutil.rmtree(out_root)
    out_root.mkdir(parents=True)
    (out_root / "rank.txt").write_text(rank_text, encoding="utf-8")
    manifest = {"rankSpans": spans, "fonts": {}}
    total = 0
    for font_id, family, source in FONTS:
        path = ROOT / source
        if not path.exists():
            print("skip, missing", source)
            continue
        # decompress once; every slice starts from these bytes
        base = TTFont(path)
        cmap = set(base.getBestCmap())
        base.flavor = None
        buffer = io.BytesIO()
        base.save(buffer)
        raw = buffer.getvalue()
        folder = out_root / font_id
        folder.mkdir()
        size = 0
        basic = sorted(c for c in cmap if is_basic(c) and c not in rank_set)
        entry = {"family": family, "basic": ranges(basic) if basic else "", "ranked": [], "tail": []}
        if basic:
            size += cut(raw, basic, family, folder / "b.woff2")
        for index, (start, end) in enumerate(spans):
            codes = [c for c in rank[start:end] if c in cmap]
            if not codes:
                entry["ranked"].append(False)
                continue
            size += cut(raw, codes, family, folder / f"r{index}.woff2")
            entry["ranked"].append(True)
        rest = sorted(c for c in cmap if not is_basic(c) and c not in rank_set)
        for index, start in enumerate(range(0, len(rest), TAIL)):
            codes = rest[start : start + TAIL]
            size += cut(raw, codes, family, folder / f"t{index}.woff2")
            entry["tail"].append(f"U+{codes[0]:X}-{codes[-1]:X}")
        manifest["fonts"][font_id] = entry
        total += size
        first = (folder / "r0.woff2").stat().st_size
        print(f"{font_id:9s} {size/1e6:5.1f} MB  common slice r0 {first/1e3:.0f} KB  tail {len(entry['tail'])}", flush=True)
    (out_root / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    print(f"total {total/1e6:.1f} MB")


if __name__ == "__main__":
    main()
