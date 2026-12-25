// 笔记本：every page printed on one shared sheet size (the largest page
// decides) and bound one of several ways (see NOTEBOOK_KINDS). Two outputs:
//   - a long PNG with all pages stacked, the draft hidden inside it;
//   - a single HTML file that flips like a notebook, the draft hidden inside it.
// Either file can be dropped back into 纸间 to keep editing.

import { htmlDocScript, embedInPng } from "./embed";
import { loadSceneFonts } from "./font";
import { elementBounds, elementsBounds } from "./geometry";
import { isDarkSheet } from "./palette";
import { primeImages, renderScene } from "./render";
import { notebookViewerHtml } from "./notebook-viewer";
import type { SketchEngine } from "./engine";
import type { Box, SceneElement } from "./types";

type NotePage = { box: Box; elements: SceneElement[] };

export type Notebook = {
  pages: NotePage[];
  width: number;
  height: number;
};

export type NotebookKind = "coil-top" | "coil-left" | "binder" | "pad" | "book";
export type NotebookFormat = "html" | "png" | "both";

export const NOTEBOOK_KINDS: { id: NotebookKind; label: string; note: string }[] = [
  { id: "coil-top", label: "顶部线圈", note: "往上翻，像速写本" },
  { id: "coil-left", label: "侧边线圈", note: "往左翻，像笔记本" },
  { id: "binder", label: "活页夹", note: "大圆环，往左翻" },
  { id: "pad", label: "拍纸本", note: "顶上一条胶，往上翻" },
  { id: "book", label: "精装书", note: "左右两页摊开着看" },
];

export function isNotebookKind(value: unknown): value is NotebookKind {
  return NOTEBOOK_KINDS.some((kind) => kind.id === value);
}

function kindLabel(kind: NotebookKind) {
  return NOTEBOOK_KINDS.find((item) => item.id === kind)?.label ?? "笔记本";
}

type Edge = "top" | "left" | "none";

function edgeOf(kind: NotebookKind): Edge {
  if (kind === "coil-top" || kind === "pad") return "top";
  if (kind === "book") return "none";
  return "left";
}

/** How far the binding reaches outside the sheet, in world units. */
function reachOf(kind: NotebookKind) {
  if (kind === "coil-top" || kind === "coil-left") return 24;
  if (kind === "binder") return 42;
  if (kind === "pad") return 6;
  return 0;
}

/**
 * Run `draw` in the binding edge's own frame: x runs along the edge
 * (length L), y points into the sheet, negative y is outside it.
 */
function alongEdge(
  ctx: CanvasRenderingContext2D,
  kind: NotebookKind,
  left: number,
  top: number,
  width: number,
  height: number,
  draw: (length: number) => void,
) {
  const edge = edgeOf(kind);
  if (edge === "none") return;
  ctx.save();
  if (edge === "top") {
    ctx.translate(left, top);
    draw(width);
  } else {
    ctx.translate(left, top + height);
    ctx.rotate(-Math.PI / 2);
    draw(height);
  }
  ctx.restore();
}

const FREE_MIN = 720;
const FREE_PAD = 64;

function inBox(point: { x: number; y: number }, box: Box) {
  return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
}

function centerOf(element: SceneElement) {
  const bounds = elementBounds(element);
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

/** Collect the pages, each with the strokes that live on it, at one shared size. */
export function collectNotebook(engine: SketchEngine): Notebook | null {
  const placed = engine.placedPages();
  const elements = engine.elements;
  let pages: NotePage[];
  if (placed.length) {
    pages = placed.map((page) => ({
      box: page.box,
      elements: elements.filter((element) => inBox(centerOf(element), page.box)),
    }));
  } else {
    const bounds = elementsBounds(elements);
    if (!bounds) return null;
    const width = Math.max(FREE_MIN, bounds.width + FREE_PAD * 2);
    const height = Math.max(FREE_MIN * 0.75, bounds.height + FREE_PAD * 2);
    pages = [
      {
        box: {
          x: bounds.x + bounds.width / 2 - width / 2,
          y: bounds.y + bounds.height / 2 - height / 2,
          width,
          height,
        },
        elements,
      },
    ];
  }
  const width = Math.max(...pages.map((page) => page.box.width));
  const height = Math.max(...pages.map((page) => page.box.height));
  return { pages, width, height };
}

/** World units → pixels so the longer side lands near `target`. */
function scaleFor(book: Notebook, target: number) {
  return Math.min(3, target / Math.max(book.width, book.height));
}

/** Coil geometry, in pixels, for a sheet `width` px wide printed at `u` px per unit. */
export function coilSpec(width: number, unit: number) {
  const pitch = 30 * unit;
  const margin = 34 * unit;
  const count = Math.max(4, Math.floor((width - margin * 2) / pitch) + 1);
  const span = (count - 1) * pitch;
  const start = (width - span) / 2;
  return {
    xs: Array.from({ length: count }, (_, index) => start + index * pitch),
    holeY: 21 * unit,
    holeRx: 5.2 * unit,
    holeRy: 6.6 * unit,
    above: 24 * unit,
    below: 32 * unit,
    unit,
  };
}

function drawHoles(ctx: CanvasRenderingContext2D, width: number, unit: number, dark: boolean) {
  const spec = coilSpec(width, unit);
  ctx.save();
  for (const x of spec.xs) {
    // a soft rim pressed into the paper, then the hole itself cut clean through
    ctx.globalCompositeOperation = "source-over";
    ctx.beginPath();
    ctx.ellipse(x, spec.holeY + 0.6 * unit, spec.holeRx + 1.2 * unit, spec.holeRy + 1.2 * unit, 0, 0, Math.PI * 2);
    ctx.fillStyle = dark ? "rgba(0,0,0,0.45)" : "rgba(80,60,40,0.22)";
    ctx.fill();
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.ellipse(x, spec.holeY, spec.holeRx, spec.holeRy, 0, 0, Math.PI * 2);
    ctx.fillStyle = "#000";
    ctx.fill();
    // the cut wall of the paper, darker along the top of the hole
    ctx.globalCompositeOperation = "source-over";
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, spec.holeY, spec.holeRx, spec.holeRy, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.beginPath();
    ctx.ellipse(x, spec.holeY - spec.holeRy * 0.55, spec.holeRx * 1.3, spec.holeRy * 0.9, 0, 0, Math.PI * 2);
    ctx.ellipse(x, spec.holeY + spec.holeRy * 0.25, spec.holeRx * 1.1, spec.holeRy * 0.9, 0, 0, Math.PI * 2, true);
    ctx.fillStyle = dark ? "rgba(0,0,0,0.75)" : "rgba(58,44,32,0.55)";
    ctx.fill("evenodd");
    ctx.restore();
  }
  ctx.restore();
}

function binderSpec(length: number, unit: number) {
  const count = length > 900 * unit ? 4 : length > 520 * unit ? 3 : 2;
  const inset = length * (count === 2 ? 0.28 : 0.16);
  const span = length - inset * 2;
  return {
    xs: Array.from({ length: count }, (_, index) => inset + (span * index) / Math.max(1, count - 1)),
    holeY: 26 * unit,
    radius: 9 * unit,
  };
}

function drawBinderHoles(ctx: CanvasRenderingContext2D, length: number, unit: number, dark: boolean) {
  const spec = binderSpec(length, unit);
  ctx.save();
  for (const x of spec.xs) {
    ctx.globalCompositeOperation = "source-over";
    ctx.beginPath();
    ctx.arc(x, spec.holeY + 0.8 * unit, spec.radius + 1.6 * unit, 0, Math.PI * 2);
    ctx.fillStyle = dark ? "rgba(0,0,0,0.45)" : "rgba(80,60,40,0.2)";
    ctx.fill();
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(x, spec.holeY, spec.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, spec.holeY, spec.radius, 0, Math.PI * 2);
    ctx.clip();
    ctx.beginPath();
    ctx.arc(x, spec.holeY, spec.radius + 3 * unit, 0, Math.PI * 2);
    ctx.arc(x, spec.holeY + 2.4 * unit, spec.radius, 0, Math.PI * 2, true);
    ctx.fillStyle = dark ? "rgba(0,0,0,0.75)" : "rgba(58,44,32,0.5)";
    ctx.fill("evenodd");
    ctx.restore();
  }
  ctx.restore();
}

/** Punch the sheet (in page pixels) for bindings that go through the paper. */
function punch(ctx: CanvasRenderingContext2D, kind: NotebookKind, width: number, height: number, unit: number, dark: boolean) {
  if (kind === "coil-top" || kind === "coil-left") {
    alongEdge(ctx, kind, 0, 0, width, height, (length) => drawHoles(ctx, length, unit, dark));
  } else if (kind === "binder") {
    alongEdge(ctx, kind, 0, 0, width, height, (length) => drawBinderHoles(ctx, length, unit, dark));
  }
}

/** Big binder rings: through the hole, out past the edge and back behind. */
function drawRings(ctx: CanvasRenderingContext2D, length: number, unit: number) {
  const spec = binderSpec(length, unit);
  const u = unit;
  const topY = -36 * u;
  const cy = (spec.holeY + topY) / 2;
  const ry = (spec.holeY - topY) / 2;
  const rx = 13 * u;
  ctx.save();
  ctx.lineCap = "round";
  for (const x of spec.xs) {
    // back half, only visible beyond the edge
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - 40 * u, topY - 20 * u, 80 * u, -topY + 20 * u);
    ctx.clip();
    ctx.beginPath();
    ctx.ellipse(x, cy, rx, ry, 0, Math.PI / 2, (Math.PI * 3) / 2);
    ctx.strokeStyle = "#34333a";
    ctx.lineWidth = 6.5 * u;
    ctx.stroke();
    ctx.strokeStyle = "rgba(150,148,158,0.5)";
    ctx.lineWidth = 2 * u;
    ctx.stroke();
    ctx.restore();
    // shadow on the paper
    ctx.save();
    ctx.translate(2 * u, 2.5 * u);
    ctx.beginPath();
    ctx.ellipse(x, cy, rx, ry, 0, -Math.PI / 2, Math.PI / 2);
    ctx.strokeStyle = "rgba(30,22,16,0.26)";
    ctx.lineWidth = 8 * u;
    ctx.filter = `blur(${2.4 * u}px)`;
    ctx.stroke();
    ctx.restore();
    // front half
    ctx.beginPath();
    ctx.ellipse(x, cy, rx, ry, 0, -Math.PI / 2, Math.PI / 2);
    ctx.strokeStyle = "#2b2a30";
    ctx.lineWidth = 8 * u;
    ctx.stroke();
    const shine = ctx.createLinearGradient(x, 0, x + rx + 4 * u, 0);
    shine.addColorStop(0, "#8b8a93");
    shine.addColorStop(0.55, "#f1f0f5");
    shine.addColorStop(1, "#6a6970");
    ctx.beginPath();
    ctx.ellipse(x, cy, rx, ry, 0, -Math.PI / 2, Math.PI / 2);
    ctx.strokeStyle = shine;
    ctx.lineWidth = 5.2 * u;
    ctx.stroke();
  }
  ctx.restore();
}

/** A strip of cloth tape glued along the top of a pad. */
function drawPadStrip(ctx: CanvasRenderingContext2D, length: number, unit: number) {
  const u = unit;
  ctx.save();
  ctx.fillStyle = "rgba(30,22,16,0.22)";
  ctx.filter = `blur(${3 * u}px)`;
  ctx.fillRect(-1 * u, 14 * u, length + 2 * u, 5 * u);
  ctx.restore();
  ctx.save();
  const tape = ctx.createLinearGradient(0, -6 * u, 0, 18 * u);
  tape.addColorStop(0, "#5a524b");
  tape.addColorStop(0.18, "#3b3632");
  tape.addColorStop(1, "#2a2623");
  ctx.fillStyle = tape;
  ctx.beginPath();
  ctx.roundRect(-2 * u, -6 * u, length + 4 * u, 24 * u, 2.5 * u);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = 1 * u;
  for (let y = -2; y < 16; y += 3.2) {
    ctx.beginPath();
    ctx.moveTo(0, y * u);
    ctx.lineTo(length, y * u);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw the binding over a sheet placed at (left, top) on `ctx`. */
export function drawBinding(
  ctx: CanvasRenderingContext2D,
  kind: NotebookKind,
  left: number,
  top: number,
  width: number,
  height: number,
  unit: number,
) {
  if (kind === "coil-top" || kind === "coil-left") {
    alongEdge(ctx, kind, left, top, width, height, (length) => drawCoil(ctx, 0, 0, length, unit));
  } else if (kind === "binder") {
    alongEdge(ctx, kind, left, top, width, height, (length) => drawRings(ctx, length, unit));
  } else if (kind === "pad") {
    alongEdge(ctx, kind, left, top, width, height, (length) => drawPadStrip(ctx, length, unit));
  } else {
    // the gutter of a bound book
    ctx.save();
    const gutter = ctx.createLinearGradient(left, 0, left + width * 0.09, 0);
    gutter.addColorStop(0, "rgba(40,28,18,0.28)");
    gutter.addColorStop(0.35, "rgba(40,28,18,0.08)");
    gutter.addColorStop(1, "rgba(40,28,18,0)");
    ctx.fillStyle = gutter;
    ctx.fillRect(left, top, width * 0.09, height);
    ctx.restore();
  }
}

/**
 * Wire loops: each comes up out of its hole, curls over the top edge of the
 * sheet and disappears behind it. `top` is the sheet's top edge in px.
 */
export function drawCoil(ctx: CanvasRenderingContext2D, left: number, top: number, width: number, unit: number) {
  const spec = coilSpec(width, unit);
  const u = unit;
  const loop = (x: number) => {
    const holeY = top + spec.holeY;
    ctx.beginPath();
    ctx.moveTo(x, holeY + 0.5 * u);
    ctx.bezierCurveTo(x - 2.5 * u, holeY - 8 * u, x - 4.5 * u, top - 15 * u, x + 5.5 * u, top - 15.5 * u);
    ctx.bezierCurveTo(x + 14 * u, top - 16 * u, x + 16.5 * u, top - 6 * u, x + 13.5 * u, top + 1.5 * u);
  };
  const pitch = spec.xs.length > 1 ? spec.xs[1] - spec.xs[0] : 30 * u;
  ctx.save();
  ctx.lineCap = "round";
  // back strands: from behind the sheet up to the next loop, seen only above the edge
  ctx.save();
  ctx.beginPath();
  ctx.rect(left - 40 * u, top - 60 * u, width + 80 * u, 60 * u);
  ctx.clip();
  for (const raw of spec.xs.slice(0, -1)) {
    const x = left + raw;
    ctx.beginPath();
    ctx.moveTo(x + 13.5 * u, top + 2 * u);
    ctx.bezierCurveTo(x + 14.5 * u, top - 7 * u, x + pitch - 9 * u, top - 13 * u, x + pitch - 1 * u, top - 11 * u);
    ctx.strokeStyle = "#232227";
    ctx.lineWidth = 3.6 * u;
    ctx.stroke();
    ctx.strokeStyle = "rgba(160,158,168,0.55)";
    ctx.lineWidth = 1.4 * u;
    ctx.stroke();
  }
  ctx.restore();
  for (const raw of spec.xs) {
    const x = left + raw;
    // shadow cast on the paper
    ctx.save();
    ctx.translate(1.6 * u, 2.4 * u);
    loop(x);
    ctx.strokeStyle = "rgba(30,22,16,0.22)";
    ctx.lineWidth = 4.6 * u;
    ctx.filter = `blur(${1.6 * u}px)`;
    ctx.stroke();
    ctx.restore();
    // wire body
    loop(x);
    ctx.strokeStyle = "#2b2a30";
    ctx.lineWidth = 4.4 * u;
    ctx.stroke();
    const shine = ctx.createLinearGradient(x - 2 * u, 0, x + 13 * u, 0);
    shine.addColorStop(0, "#6d6c75");
    shine.addColorStop(0.42, "#e9e8ee");
    shine.addColorStop(0.62, "#9c9ba5");
    shine.addColorStop(1, "#4a4950");
    loop(x);
    ctx.strokeStyle = shine;
    ctx.lineWidth = 2.6 * u;
    ctx.stroke();
    ctx.save();
    ctx.translate(-0.7 * u, -0.6 * u);
    loop(x);
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.lineWidth = 0.8 * u;
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

async function prepare(engine: SketchEngine) {
  await loadSceneFonts(engine.elements, [{ font: "kuaile", text: `${engine.sketchName}纸未命名草稿` }]);
  if (typeof document !== "undefined" && document.fonts) await document.fonts.ready;
  await primeImages(engine.elements);
}

/** Paint one page on the shared sheet, punched, at `unit` px per world unit. */
function paintPage(engine: SketchEngine, book: Notebook, page: NotePage, unit: number, kind: NotebookKind) {
  const width = Math.round(book.width * unit);
  const height = Math.round(book.height * unit);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const cx = page.box.x + page.box.width / 2;
  const cy = page.box.y + page.box.height / 2;
  const box = { x: cx - book.width / 2, y: cy - book.height / 2, width: book.width, height: book.height };
  renderScene({
    canvas,
    dpr: 1,
    width,
    height,
    elements: page.elements,
    preview: null,
    view: { zoom: unit, x: -box.x * unit, y: -box.y * unit },
    paper: engine.paper,
    sheet: engine.sheet,
    frame: engine.frame,
    sheets: [{ id: "page", label: "", box, active: false }],
    orphans: false,
    selection: new Set(),
    marquee: null,
    hideId: null,
    hoverId: null,
    pointer: null,
    tool: "select",
    style: engine.style,
    showUi: false,
    bare: true,
  });
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    punch(ctx, kind, width, height, unit, isDarkSheet(engine.sheet));
  }
  return canvas;
}

function safeName(name: string) {
  const cleaned = name.replace(/[\\/:*?"<>|]+/g, "").trim();
  return (cleaned || "纸间草稿").slice(0, 40);
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function deskColor(sheet: string) {
  return isDarkSheet(sheet) ? "#1b1816" : "#ffffff";
}

/** All pages stacked into one tall image, with the draft tucked inside. */
export async function exportNotebookPng(engine: SketchEngine, kind: NotebookKind = "coil-top") {
  const book = collectNotebook(engine);
  if (!book) {
    engine.showToast("纸上还是空的");
    return;
  }
  engine.showToast(`正在装订${kindLabel(kind)}长图`);
  await prepare(engine);
  const edge = edgeOf(kind);
  const reach = reachOf(kind);
  let unit = Math.min(scaleFor(book, 1800), 1400 / book.width);
  const pad = 56;
  const gap = 64;
  const head = 96;
  const reachTop = () => (edge === "top" ? reach * unit : 0);
  const reachLeft = () => (edge === "left" ? reach * unit : 0);
  const total = () =>
    head + pad + book.pages.length * (book.height * unit + reachTop()) + (book.pages.length - 1) * gap + pad;
  while (total() > 30000 && unit > 0.3) unit *= 0.9;
  const sheetW = Math.round(book.width * unit);
  const sheetH = Math.round(book.height * unit);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sheetW + reachLeft() + pad * 2);
  canvas.height = Math.round(total());
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const dark = isDarkSheet(engine.sheet);
  ctx.fillStyle = deskColor(engine.sheet);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!dark) {
    ctx.fillStyle = "rgba(21,21,21,0.14)";
    for (let dy = 14; dy < canvas.height; dy += 28) {
      for (let dx = 14; dx < canvas.width; dx += 28) ctx.fillRect(dx, dy, 2, 2);
    }
  }

  const title = engine.sketchName.trim() || "未命名草稿";
  const line = dark ? "#f1eadf" : "#151515";
  // title on a cream card with an ink outline and a hard shadow
  ctx.font = `40px "Zhijian Kuaile", "Zhijian Hand", cursive`;
  ctx.textBaseline = "alphabetic";
  const titleW = Math.min(ctx.measureText(title).width, canvas.width - pad * 2 - 260);
  ctx.save();
  ctx.translate(pad, head - 76);
  ctx.rotate(-0.015);
  ctx.fillStyle = line;
  ctx.beginPath();
  ctx.roundRect(4, 5, titleW + 92, 64, 14);
  ctx.fill();
  ctx.fillStyle = dark ? "#26221f" : "#ffffff";
  ctx.strokeStyle = line;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.roundRect(0, 0, titleW + 92, 64, 14);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#6667ab";
  ctx.beginPath();
  ctx.roundRect(14, 14, 36, 36, 8);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = `24px "Zhijian Kuaile", "Zhijian Hand", cursive`;
  ctx.fillText("纸", 20, 42);
  ctx.fillStyle = line;
  ctx.font = `40px "Zhijian Kuaile", "Zhijian Hand", cursive`;
  ctx.fillText(title, 66, 46, titleW);
  ctx.restore();
  ctx.font = `500 15px "SF Mono", ui-monospace, Menlo, "PingFang SC", monospace`;
  if ("letterSpacing" in ctx) ctx.letterSpacing = "2px";
  ctx.fillStyle = line;
  const meta = `${book.pages.length} 页 · ${kindLabel(kind)}`;
  ctx.fillText(meta, canvas.width - pad - ctx.measureText(meta).width, head - 34);
  if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";

  let y = head + pad;
  const x = pad + reachLeft();
  for (const page of book.pages) {
    const top = y + reachTop();
    const sheet = paintPage(engine, book, page, unit, kind);
    ctx.save();
    if (dark) {
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = 26;
      ctx.shadowOffsetY = 8;
    } else {
      ctx.fillStyle = "#151515";
      ctx.fillRect(x + 8, top + 10, sheetW, sheetH);
    }
    ctx.drawImage(sheet, x, top, sheetW, sheetH);
    ctx.restore();
    if (kind !== "binder" && kind !== "coil-top" && kind !== "coil-left") {
      ctx.save();
      ctx.strokeStyle = line;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(x, top, sheetW, sheetH);
      ctx.restore();
    }
    drawBinding(ctx, kind, x, top, sheetW, sheetH, unit);
    y = top + sheetH + gap;
  }

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) {
    engine.showToast("长图太大了，没能画出来");
    return;
  }
  const packed = await embedInPng(blob, JSON.stringify(engine.toDocument()));
  download(packed, `${safeName(engine.sketchName)}·${kindLabel(kind)}.png`);
  engine.showToast("长图好了，拖回纸间还能接着改");
}

function imageUrl(canvas: HTMLCanvasElement) {
  const webp = canvas.toDataURL("image/webp", 0.94);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png");
}

/** One HTML file that opens as a notebook you can page through. */
export async function exportNotebookHtml(engine: SketchEngine, kind: NotebookKind = "coil-top") {
  const book = collectNotebook(engine);
  if (!book) {
    engine.showToast("纸上还是空的");
    return;
  }
  engine.showToast(`正在装订${kindLabel(kind)}`);
  await prepare(engine);
  const unit = scaleFor(book, 2000);
  const width = Math.round(book.width * unit);
  const height = Math.round(book.height * unit);
  const pages = book.pages.map((page) => imageUrl(paintPage(engine, book, page, unit, kind)));
  const edge = edgeOf(kind);
  const reach = Math.round(reachOf(kind) * unit);
  const marginTop = edge === "top" ? reach : 0;
  const marginLeft = edge === "left" ? reach : 0;

  let overlay = "";
  if (edge !== "none") {
    const binding = document.createElement("canvas");
    binding.width = width + marginLeft;
    binding.height = height + marginTop;
    const bindingCtx = binding.getContext("2d");
    if (bindingCtx) drawBinding(bindingCtx, kind, marginLeft, marginTop, width, height, unit);
    overlay = binding.toDataURL("image/png");
  }

  const title = engine.sketchName.trim() || "未命名草稿";
  const html = notebookViewerHtml({
    title,
    kind,
    kindLabel: kindLabel(kind),
    mode: edge === "none" ? "book" : edge,
    width,
    height,
    pages,
    overlay,
    marginTop,
    marginLeft,
    sheet: engine.sheet,
    desk: deskColor(engine.sheet),
    dark: isDarkSheet(engine.sheet),
    docScript: htmlDocScript(JSON.stringify(engine.toDocument())),
  });
  download(
    new Blob([html], { type: "text/html;charset=utf-8" }),
    `${safeName(engine.sketchName)}·${kindLabel(kind)}.html`,
  );
  engine.showToast(`${kindLabel(kind)}好了，双击就能翻；拖回纸间还能接着改`);
}

export async function exportNotebook(engine: SketchEngine, kind: NotebookKind, format: NotebookFormat) {
  if (format !== "png") await exportNotebookHtml(engine, kind);
  if (format !== "html") await exportNotebookPng(engine, kind);
}
