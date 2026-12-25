"""Turn Excalidraw public libraries (MIT) into 纸间 sticker sets.

    python3 tools/build-stickers.py <folder with *.excalidrawlib>

Reads the sets already in lib/editor/catalog.json plus the libraries listed
in NEW below, and writes public/stickers/index.json (names, counts, a few
preview stickers) and one public/stickers/<id>.json per set, so the sticker
panel only downloads a set when it is opened.

Libraries come from https://github.com/excalidraw/excalidraw-libraries
(libraries/<author>/<name>.excalidrawlib), all under the MIT License.
"""

from __future__ import annotations

import json
import math
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# file stem (author_name), id, label, author
NEW = [
    ("kaligule_robots", "robots", "机器人", "kaligule"),
    ("moochin_simple-characters", "characters", "简笔角色", "moochin"),
    ("Vasudevatirupathinaidu_random-figure-drawings", "sketch-people", "人物速写", "Vasudevatirupathinaidu"),
    ("gianpaima_stick-figures-collaboration", "teamwork", "协作小人", "gianpaima"),
    ("pixelass_character-kit-1", "character-kit", "角色", "pixelass"),
    ("sketchingdev_banners", "banners", "横幅", "sketchingdev"),
    ("kleinpetr_simple-sticky-notes", "sticky", "方便签", "kleinpetr"),
    ("finfin_flow-chart-symbols", "flow", "流程图", "finfin"),
    ("g-script_charts", "charts", "图表", "g-script"),
    ("erlina_data-processing", "data", "数据处理", "erlina"),
    ("artem-anufrij-live-de_artem-s-icons", "concepts", "概念图标", "Artem Anufrij"),
    ("pgilfernandez_basic-shapes", "shapes", "基本形", "pgilfernandez"),
    ("lipis_polygons", "polygons", "多边形", "Lipis"),
    ("andreandreandradecosta_3d-shapes", "solids", "立体", "andreandreandradecosta"),
    ("jjadup_mathematical-symbols", "math", "数学符号", "jjadup"),
    ("damitr_astronomical-symbols", "astro", "天文", "damitr"),
    ("sharathsanketh_biology", "biology", "生物", "sharathsanketh"),
    ("sudotachy_medicine", "medicine", "医药", "sudotachy"),
    ("ei-au_computers", "computers", "电脑", "ei-au"),
    ("rochacbruno_computer-parts", "parts", "电脑配件", "rochacbruno"),
    ("pixelass_tools", "tools", "工具", "pixelass"),
    ("aleksandr-hovhannisyan_clocks", "clocks", "钟表", "Aleksandr Hovhannisyan"),
    ("l8y_music-instruments", "music", "乐器", "l8y"),
    ("pocomane_boardgame", "boardgame", "桌游", "pocomane"),
    ("pfound_football-icons", "football", "足球", "pfound"),
    ("jkattnis_traffic-signs", "signs-road", "标志牌", "jkattnis"),
    ("swissarmysam_maps", "maps", "地图", "swissarmysam"),
    ("yuelfei_deep-learning", "deep-learning", "深度学习", "yuelfei"),
]

MAX_ELEMENTS = 160
FILL = {"hachure": "hachure", "cross-hatch": "cross-hatch", "solid": "solid", "zigzag": "hachure", "dots": "dots"}


def rotate(points, angle, cx, cy):
    if not angle:
        return points
    c, s = math.cos(angle), math.sin(angle)
    return [((x - cx) * c - (y - cy) * s + cx, (x - cx) * s + (y - cy) * c + cy) for x, y in points]


def bounds(points):
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)


def convert(raw: dict, ident: str):
    kind = raw.get("type")
    if raw.get("isDeleted") or kind not in {"rectangle", "ellipse", "diamond", "line", "arrow", "freedraw", "text"}:
        return None
    x, y = float(raw.get("x", 0)), float(raw.get("y", 0))
    w, h = float(raw.get("width", 0)), float(raw.get("height", 0))
    angle = float(raw.get("angle") or 0)
    background = raw.get("backgroundColor") or "transparent"
    filled = background not in ("transparent", "")
    common = {
        "id": ident,
        "stroke": raw.get("strokeColor") or "#1e1e1e",
        "fill": background if filled else "transparent",
        "fillStyle": FILL.get(raw.get("fillStyle"), "hachure") if filled else "none",
        "strokeWidth": max(0.6, min(18, float(raw.get("strokeWidth") or 1))),
        "roughness": max(0, min(6, float(raw.get("roughness") or 0))),
        "opacity": max(0.05, min(1, float(raw.get("opacity") if raw.get("opacity") is not None else 100) / 100)),
        "seed": int(raw.get("seed") or 1) % 2_000_000_000,
        "instrument": "pen",
    }
    r = lambda v: round(v, 1)

    def polygon(points, kind_out="draw"):
        bx, by, bw, bh = bounds(points)
        return {
            **common,
            "type": kind_out,
            "x": r(bx), "y": r(by), "width": r(bw), "height": r(bh),
            "points": [{"x": r(px), "y": r(py)} for px, py in points],
        }

    if kind in ("rectangle", "ellipse", "diamond"):
        if not angle:
            return {**common, "type": "rect" if kind == "rectangle" else kind, "x": r(x), "y": r(y), "width": r(w), "height": r(h)}
        cx, cy = x + w / 2, y + h / 2
        if kind == "rectangle":
            pts = [(x, y), (x + w, y), (x + w, y + h), (x, y + h), (x, y)]
        elif kind == "diamond":
            pts = [(cx, y), (x + w, cy), (cx, y + h), (x, cy), (cx, y)]
        else:
            pts = [(cx + w / 2 * math.cos(t * math.pi / 16), cy + h / 2 * math.sin(t * math.pi / 16)) for t in range(33)]
        return polygon(rotate(pts, angle, cx, cy))

    if kind in ("line", "arrow", "freedraw"):
        rel = raw.get("points") or []
        if not rel:
            return None
        pts = [(x + float(p[0]), y + float(p[1])) for p in rel]
        pts = rotate(pts, angle, x + w / 2, y + h / 2)
        if kind == "freedraw":
            element = polygon(pts, "draw")
            pressures = raw.get("pressures") or []
            if pressures and len(pressures) == len(pts) and not raw.get("simulatePressure", True):
                for point, pressure in zip(element["points"], pressures):
                    point["pressure"] = round(float(pressure), 3)
            element["fill"] = "transparent"
            element["fillStyle"] = "none"
            return element
        if len(pts) < 2:
            return None
        closed = math.dist(pts[0], pts[-1]) < 1.5 and len(pts) > 2
        if kind == "arrow" and raw.get("endArrowhead"):
            if len(pts) > 24:
                pts = pts[:: math.ceil(len(pts) / 24)] + [pts[-1]]
            return polygon(pts, "arrow")
        if (closed and filled) or len(pts) > 24:
            return polygon(pts, "draw")
        element = polygon(pts, "line")
        element["fill"] = "transparent"
        element["fillStyle"] = "none"
        return element

    if kind == "text":
        text = str(raw.get("text") or raw.get("originalText") or "").strip()
        if not text:
            return None
        size = max(12, min(240, float(raw.get("fontSize") or 20)))
        return {
            **common,
            "type": "text",
            "x": r(x), "y": r(y), "width": r(max(w, 8)), "height": r(max(h, size * 1.35)),
            "fill": "transparent", "fillStyle": "none",
            "text": text[:2000], "fontSize": size, "font": "hand",
        }
    return None


def load_items(path: Path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if "libraryItems" in data:
        return [(item.get("name") or "", item.get("elements") or []) for item in data["libraryItems"]]
    return [("", elements) for elements in data.get("library", [])]


def main() -> None:
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    sets = []
    for library in json.loads((ROOT / "lib/editor/catalog.json").read_text(encoding="utf-8")):
        sets.append(library)
    if folder:
        for stem, set_id, label, author in NEW:
            path = folder / f"{stem}.excalidrawlib"
            if not path.exists():
                print("missing", path.name)
                continue
            stickers = []
            for index, (name, elements) in enumerate(load_items(path)):
                live = [e for e in elements if not e.get("isDeleted")]
                if not live or len(live) > MAX_ELEMENTS:
                    continue
                converted = [convert(e, f"{set_id}-{index}-{n}") for n, e in enumerate(live)]
                converted = [e for e in converted if e]
                if not converted:
                    continue
                stickers.append({
                    "id": f"{set_id}:{index}",
                    "name": f"{label} {len(stickers) + 1}" + (f" · {name}" if name else ""),
                    "elements": converted,
                })
            if not stickers:
                continue
            source_path = stem.replace("_", "/", 1)
            sets.append({
                "id": set_id,
                "label": label,
                "author": author,
                "license": "MIT",
                "source": f"https://github.com/excalidraw/excalidraw-libraries/blob/main/libraries/{source_path}.excalidrawlib",
                "stickers": stickers,
            })
    out = ROOT / "public/stickers"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    index = []
    for library in sets:
        (out / f"{library['id']}.json").write_text(
            json.dumps(library["stickers"], ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
        )
        # the lightest few stickers stand in for the set in the directory
        weight = lambda s: len(json.dumps(s["elements"], separators=(",", ":")))
        preview = sorted(library["stickers"][:12], key=weight)[:3]
        preview = [s for s in preview if weight(s) < 9000] or preview[:1]
        index.append({
            "id": library["id"],
            "label": library["label"],
            "author": library["author"],
            "source": library.get("source", ""),
            "count": len(library["stickers"]),
            "names": [s["name"] for s in library["stickers"]],
            "preview": preview,
        })
    (out / "index.json").write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    total = sum(item["count"] for item in index)
    size = sum(p.stat().st_size for p in out.iterdir())
    print(f"{len(index)} sets, {total} stickers, {size/1e6:.1f} MB, index {(out/'index.json').stat().st_size/1e3:.0f} KB")


if __name__ == "__main__":
    main()
