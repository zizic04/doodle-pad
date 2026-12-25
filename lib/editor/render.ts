import { getStroke } from "perfect-freehand";
import rough from "roughjs";
import type { Drawable, Options } from "roughjs/bin/core";
import type { RoughCanvas } from "roughjs/bin/canvas";

import { canvasFont, lineHeightOf } from "./font";
import { elementBounds, elementsBounds, endTangent, handlePositions, inBox, MAX_LINE_NODES, segmentMidpoint, worldToScreen } from "./geometry";
import type { MorphPlan } from "./morph";
import { framePage, INSTRUMENTS, inkForPaper, isDarkSheet } from "./palette";
import type { Box, DrawStyle, FrameId, Paper, Point, SceneElement, Tool, View } from "./types";

export type SheetView = {
  id: string;
  label: string;
  box: Box;
  active: boolean;
};

export type RenderState = {
  canvas: HTMLCanvasElement;
  dpr: number;
  width: number;
  height: number;
  elements: SceneElement[];
  preview: SceneElement | null;
  view: View;
  paper: Paper;
  sheet: string;
  frame?: FrameId;
  sheets?: SheetView[];
  orphans?: boolean;
  selection: ReadonlySet<string>;
  marquee: Box | null;
  hideId: string | null;
  hoverId: string | null;
  pointer: Point | null;
  laser?: { x: number; y: number; at: number }[];
  lasso?: Point[] | null;
  tool: Tool;
  style: DrawStyle;
  showUi: boolean;
  flattenMedia?: boolean;
  present?: boolean;
  soloId?: string | null;
  /** Print the sheet edge to edge: no outline around the page. */
  bare?: boolean;
};

const generator = rough.generator();
const drawableCache = new Map<string, { key: string; drawable: Drawable }>();
const roughSurfaces = new WeakMap<HTMLCanvasElement, RoughCanvas>();
let activeGround = "#f3ecdf";

function shown(color: string) {
  return inkForPaper(color, activeGround);
}

function surface(canvas: HTMLCanvasElement) {
  let rc = roughSurfaces.get(canvas);
  if (!rc) {
    rc = rough.canvas(canvas);
    roughSurfaces.set(canvas, rc);
  }
  return rc;
}

function cachedDrawable(id: string, key: string, create: () => Drawable) {
  const hit = drawableCache.get(id);
  if (hit?.key === key) return hit.drawable;
  const drawable = create();
  drawableCache.set(id, { key, drawable });
  if (drawableCache.size > 700) drawableCache.clear();
  return drawable;
}

function styleKey(element: SceneElement) {
  return [
    element.stroke,
    element.fill,
    element.fillStyle,
    element.strokeWidth,
    element.roughness,
    element.fillGap ?? "",
    element.seed,
    element.instrument,
    activeGround,
  ].join("|");
}

function roughOptions(element: SceneElement): Options {
  const preset = INSTRUMENTS[element.instrument];
  const filled = element.fillStyle !== "none" && element.fill !== "transparent";
  return {
    seed: element.seed,
    roughness: element.roughness,
    bowing: preset.bowing,
    stroke: shown(element.stroke),
    strokeWidth: element.strokeWidth,
    fill: filled ? shown(element.fill) : undefined,
    fillStyle: filled ? element.fillStyle : "solid",
    fillWeight: Math.max(0.55, element.strokeWidth * 0.48),
    hachureGap: element.fillGap ?? Math.max(6, 6 + element.strokeWidth * 1.4),
    disableMultiStroke: element.instrument === "pen" || element.instrument === "marker",
    disableMultiStrokeFill: element.instrument === "pen" || element.instrument === "marker",
    preserveVertices: element.instrument === "pen" || element.instrument === "marker",
  };
}

function freehandOptions(element: SceneElement, finished: boolean) {
  const width = element.strokeWidth;
  if (element.instrument === "pen") {
    return {
      size: 1.35 + width * 1.55,
      thinning: 0.08,
      smoothing: 0.86,
      streamline: 0.62,
      simulatePressure: false,
      start: { cap: true, taper: 0 },
      end: { cap: true, taper: finished ? 10 : 0 },
      last: finished,
    };
  }
  if (element.instrument === "brush") {
    return {
      size: 3.2 + width * 4.1,
      thinning: 0.74,
      smoothing: 0.42,
      streamline: 0.36,
      simulatePressure: true,
      easing: (pressure: number) => Math.sin((pressure * Math.PI) / 2),
      start: { cap: true, taper: 22 },
      end: { cap: true, taper: finished ? 30 : 8 },
      last: finished,
    };
  }
  return {
    size: 1.1 + width * 2.35,
    thinning: 0.58,
    smoothing: 0.52,
    streamline: 0.46,
    simulatePressure: true,
    start: { cap: true, taper: 6 },
    end: { cap: true, taper: finished ? 12 : 2 },
    last: finished,
  };
}

type StrokeOptions = Parameters<typeof getStroke>[1];
const strokeCache = new WeakMap<object, Map<string, { sig: string; outline: number[][]; path: Path2D | null }>>();

function pointsSignature(points: Point[]) {
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    sum += point.x * 1.31 + point.y * 0.73 + (point.pressure ?? 0) * 7 + index * 0.001 * point.x;
  }
  return `${points.length}|${sum.toFixed(3)}`;
}

function outlinePath(outline: number[][]) {
  if (outline.length < 3) return null;
  const path = new Path2D();
  path.moveTo(outline[0][0], outline[0][1]);
  for (let index = 1; index < outline.length - 1; index += 1) {
    const current = outline[index];
    const next = outline[index + 1];
    path.quadraticCurveTo(current[0], current[1], (current[0] + next[0]) / 2, (current[1] + next[1]) / 2);
  }
  const last = outline[outline.length - 1];
  path.lineTo(last[0], last[1]);
  path.closePath();
  return path;
}

/**
 * perfect-freehand outline for a stroke, remembered per element so a finished stroke is not
 * re-solved every frame while the page glides, fades or morphs. Live strokes skip the cache.
 */
function strokeOutline(
  element: SceneElement,
  slot: string,
  input: Point[],
  options: StrokeOptions,
  finished: boolean,
): { outline: number[][]; path: Path2D | null } {
  if (!finished) {
    const outline = getStroke(input, options);
    return { outline, path: outlinePath(outline) };
  }
  const sig = `${pointsSignature(element.type === "draw" ? element.points : input)}|${element.strokeWidth}|${element.seed}|${element.instrument}`;
  let slots = strokeCache.get(element);
  if (!slots) {
    slots = new Map();
    strokeCache.set(element, slots);
  }
  const hit = slots.get(slot);
  if (hit && hit.sig === sig) return hit;
  const outline = getStroke(input, options);
  const entry = { sig, outline, path: outlinePath(outline) };
  slots.set(slot, entry);
  return entry;
}

function fillStroke(ctx: CanvasRenderingContext2D, path: Path2D | null, ox = 0, oy = 0) {
  if (!path) return;
  if (ox || oy) {
    ctx.save();
    ctx.translate(-ox, -oy);
    ctx.fill(path);
    ctx.restore();
  } else {
    ctx.fill(path);
  }
}

function drawFreehand(ctx: CanvasRenderingContext2D, element: SceneElement, finished: boolean) {
  if (element.type !== "draw" || element.points.length === 0) return;
  const input =
    element.points.length === 1
      ? [element.points[0], { ...element.points[0], x: element.points[0].x + 0.4, y: element.points[0].y + 0.4 }]
      : element.points;
  if (element.instrument === "crayon") {
    drawCrayon(ctx, element, input, finished);
    return;
  }
  if (element.instrument === "charcoal") {
    drawCharcoal(ctx, element, input, finished);
    return;
  }
  if (element.instrument === "marker") {
    drawMarker(ctx, element, input, finished);
    return;
  }
  const { path } = strokeOutline(element, "ink", input, freehandOptions(element, finished), finished);
  if (!path) return;
  const ink = element.instrument === "pencil" ? 0.78 : element.instrument === "brush" ? 0.94 : 1;
  ctx.save();
  ctx.globalAlpha *= ink;
  ctx.fillStyle = shown(element.stroke);
  fillStroke(ctx, path);
  ctx.restore();
}

function unitHash(seed: number) {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return value - Math.floor(value);
}

function outlineBounds(outline: number[][]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of outline) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

let grainCanvas: HTMLCanvasElement | null = null;

function grainContext(width: number, height: number) {
  const w = Math.max(1, Math.ceil(width));
  const h = Math.max(1, Math.ceil(height));
  if (w * h > 4_000_000) return null;
  if (!grainCanvas) grainCanvas = document.createElement("canvas");
  if (grainCanvas.width !== w || grainCanvas.height !== h) {
    grainCanvas.width = w;
    grainCanvas.height = h;
  }
  const layer = grainCanvas.getContext("2d");
  if (!layer) return null;
  layer.setTransform(1, 0, 0, 1, 0, 0);
  layer.globalAlpha = 1;
  layer.globalCompositeOperation = "source-over";
  layer.clearRect(0, 0, w, h);
  return layer;
}

function drawCrayon(
  ctx: CanvasRenderingContext2D,
  element: SceneElement,
  input: Point[],
  finished: boolean,
) {
  const size = 5.2 + element.strokeWidth * 2.2;
  const { outline, path } = strokeOutline(element, "crayon", input, {
    size,
    thinning: 0.16,
    smoothing: 0.26,
    streamline: 0.2,
    simulatePressure: true,
    start: { cap: true, taper: 3 },
    end: { cap: true, taper: finished ? 7 : 2 },
    last: finished,
  }, finished);
  if (!path) return;
  const bounds = outlineBounds(outline);
  const pad = 3;
  const layer = grainContext(bounds.width + pad * 2, bounds.height + pad * 2);
  const color = shown(element.stroke);
  if (!layer || !grainCanvas) {
    ctx.save();
    ctx.globalAlpha *= 0.9;
    ctx.fillStyle = color;
    fillStroke(ctx, path);
    ctx.restore();
    return;
  }
  const ox = bounds.minX - pad;
  const oy = bounds.minY - pad;
  layer.fillStyle = color;
  fillStroke(layer, path, ox, oy);
  layer.save();
  layer.globalAlpha = 0.42;
  layer.translate(1.6, -0.7);
  fillStroke(layer, path, ox, oy);
  layer.restore();
  layer.globalCompositeOperation = "destination-out";
  for (let index = 0; index < input.length; index += 1) {
    const point = input[index];
    for (let speck = 0; speck < 5; speck += 1) {
      const fade = unitHash(element.seed * 13 + index * 17 + speck * 29);
      if (fade < 0.38) continue;
      const jx = (unitHash(element.seed + index * 3 + speck) - 0.5) * size;
      const jy = (unitHash(element.seed * 2 + index * 5 + speck) - 0.5) * size;
      layer.globalAlpha = 0.22 + fade * 0.55;
      layer.fillRect(point.x + jx - ox, point.y + jy - oy, 1.2 + fade * 1.4, 1.15);
    }
  }
  ctx.drawImage(grainCanvas, ox, oy, grainCanvas.width, grainCanvas.height);
}

function charcoalStubs(points: Point[], seed: number) {
  const stubs: Point[][] = [];
  let index = 0;
  while (index < points.length - 1) {
    const length = 3 + Math.floor(unitHash(seed + index * 11) * 5);
    const stub = points.slice(index, Math.min(points.length, index + length + 1));
    if (stub.length >= 2) stubs.push(stub);
    index += length + 1;
  }
  if (!stubs.length) stubs.push(points);
  return stubs;
}

function drawCharcoal(
  ctx: CanvasRenderingContext2D,
  element: SceneElement,
  input: Point[],
  finished: boolean,
) {
  const color = shown(element.stroke);
  ctx.save();
  ctx.fillStyle = color;
  ctx.filter = "blur(2.2px)";
  ctx.globalAlpha = element.opacity * 0.32;
  const smear = strokeOutline(element, "smear", input, {
    size: 9 + element.strokeWidth * 3,
    thinning: 0.22,
    smoothing: 0.12,
    streamline: 0.08,
    simulatePressure: true,
    start: { cap: true, taper: 10 },
    end: { cap: true, taper: finished ? 16 : 5 },
    last: finished,
  }, finished).path;
  fillStroke(ctx, smear);
  ctx.filter = "none";
  const amount = 2.2 + element.strokeWidth * 0.7;
  for (let pass = 0; pass < 5; pass += 1) {
    const stubs = charcoalStubs(input, element.seed + pass * 41);
    for (let stubIndex = 0; stubIndex < stubs.length; stubIndex += 1) {
      const stub = stubs[stubIndex];
      if (unitHash(element.seed + pass * 17 + stub[0].x) < 0.18) continue;
      const jittered = stub.map((point, index) => ({
        x: point.x + (unitHash(element.seed + pass * 97 + index) - 0.5) * amount * 2,
        y: point.y + (unitHash(element.seed + pass * 193 + index * 3) - 0.5) * amount * 2,
      }));
      const { path } = strokeOutline(element, `stub${pass}-${stubIndex}`, jittered, {
        size: 0.9 + element.strokeWidth * (0.55 + pass * 0.12),
        thinning: 0.78,
        smoothing: 0.1,
        streamline: 0.08,
        simulatePressure: true,
        start: { cap: true, taper: 4 },
        end: { cap: true, taper: finished ? 7 : 2 },
        last: finished,
      }, finished);
      if (!path) continue;
      ctx.globalAlpha = element.opacity * (0.18 + (pass % 3) * 0.08);
      fillStroke(ctx, path);
    }
  }
  ctx.restore();
}

function drawMarker(
  ctx: CanvasRenderingContext2D,
  element: SceneElement,
  input: Point[],
  finished: boolean,
) {
  const color = shown(element.stroke);
  const body = strokeOutline(element, "body", input, {
    size: 8 + element.strokeWidth * 2.5,
    thinning: 0.02,
    smoothing: 0.84,
    streamline: 0.74,
    simulatePressure: false,
    start: { cap: true, taper: 0 },
    end: { cap: true, taper: 0 },
    last: finished,
  }, finished).path;
  const core = strokeOutline(element, "core", input, {
    size: 2.2 + element.strokeWidth * 0.7,
    thinning: 0.04,
    smoothing: 0.9,
    streamline: 0.8,
    simulatePressure: false,
    start: { cap: true, taper: 0 },
    end: { cap: true, taper: 0 },
    last: finished,
  }, finished).path;
  ctx.save();
  ctx.fillStyle = color;
  if (body) {
    ctx.globalAlpha *= 0.5;
    fillStroke(ctx, body);
  }
  if (core) {
    ctx.globalAlpha = element.opacity * 0.38;
    fillStroke(ctx, core);
  }
  ctx.restore();
}

function drawText(ctx: CanvasRenderingContext2D, element: SceneElement) {
  if (element.type !== "text" || !element.text) return;
  ctx.save();
  ctx.font = canvasFont(element.fontSize, element.font);
  ctx.fillStyle = shown(element.stroke);
  ctx.textBaseline = "top";
  const lines = element.text.split("\n");
  const step = element.fontSize * lineHeightOf(element);
  const gap = (element.letterSpacing ?? 0) * element.fontSize;
  const native = gap !== 0 && "letterSpacing" in ctx;
  if (native) ctx.letterSpacing = `${gap}px`;
  lines.forEach((line, index) => {
    const y = element.y + index * step;
    if (!gap || native) {
      ctx.fillText(line, element.x, y);
      return;
    }
    // older browsers: place the characters one by one
    let x = element.x;
    for (const char of Array.from(line)) {
      ctx.fillText(char, x, y);
      x += ctx.measureText(char).width + gap;
    }
  });
  ctx.restore();
}

function drawLinear(
  ctx: CanvasRenderingContext2D,
  rc: RoughCanvas,
  element: SceneElement,
) {
  if ((element.type !== "line" && element.type !== "arrow") || element.points.length < 2) return;
  if (element.points.length > 2) {
    drawCurve(ctx, rc, element);
    return;
  }
  const start = element.points[0];
  const end = element.points[1];
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length < 0.5) return;
  ctx.save();
  ctx.translate(start.x, start.y);
  const ux = dx / length;
  const uy = dy / length;
  const inset = element.type === "arrow" ? Math.min(length * 0.72, 9 + element.strokeWidth * 2.1) : 0;
  const lineKey = `line|${dx.toFixed(1)}|${dy.toFixed(1)}|${styleKey(element)}`;
  const line = cachedDrawable(`${element.id}:line`, lineKey, () =>
    generator.line(0, 0, dx - ux * inset, dy - uy * inset, roughOptions(element)),
  );
  rc.draw(line);
  drawArrowHead(ctx, rc, element, dx, dy, dx, dy);
  ctx.restore();
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  rc: RoughCanvas,
  element: SceneElement,
  tipX: number,
  tipY: number,
  directionX: number,
  directionY: number,
) {
  if (element.type !== "arrow") return;
  const length = Math.hypot(directionX, directionY);
  if (length < 0.5) return;
  const headLength = 13 + element.strokeWidth * 3.1;
  const spread = 0.42;
  const angle = Math.atan2(directionY, directionX);
  const tip: [number, number] = [tipX, tipY];
  const left: [number, number] = [
    tipX - headLength * Math.cos(angle - spread),
    tipY - headLength * Math.sin(angle - spread),
  ];
  const right: [number, number] = [
    tipX - headLength * Math.cos(angle + spread),
    tipY - headLength * Math.sin(angle + spread),
  ];
  const headKey = `head|${tipX.toFixed(1)}|${tipY.toFixed(1)}|${angle.toFixed(2)}|${styleKey(element)}`;
    const head = cachedDrawable(`${element.id}:head`, headKey, () =>
      generator.polygon([tip, left, right], {
        ...roughOptions(element),
        fill: shown(element.stroke),
        fillStyle: "solid",
        stroke: shown(element.stroke),
        roughness: Math.min(element.roughness, 1.15),
        seed: element.seed + 17,
      }),
    );
    rc.draw(head);
}

function drawCurve(
  ctx: CanvasRenderingContext2D,
  rc: RoughCanvas,
  element: SceneElement,
) {
  if ((element.type !== "line" && element.type !== "arrow") || element.points.length < 3) return;
  const origin = element.points[0];
  const tangent = endTangent(element.points);
  const span = Math.hypot(tangent.x, tangent.y) || 1;
  const ux = tangent.x / span;
  const uy = tangent.y / span;
  const last = element.points[element.points.length - 1];
  const previous = element.points[element.points.length - 2];
  const tail = Math.hypot(last.x - previous.x, last.y - previous.y);
  const inset = element.type === "arrow" ? Math.min(tail * 0.72, 9 + element.strokeWidth * 2.1) : 0;
  const shaft = element.points.map((point, index) =>
    index === element.points.length - 1 ? { x: point.x - ux * inset, y: point.y - uy * inset } : point,
  );
  ctx.save();
  ctx.translate(origin.x, origin.y);
  const tuples = shaft.map((point) => [point.x - origin.x, point.y - origin.y] as [number, number]);
  const key = `curve|${tuples.map((pair) => `${pair[0].toFixed(1)},${pair[1].toFixed(1)}`).join(" ")}|${styleKey(element)}`;
  const drawable = cachedDrawable(`${element.id}:line`, key, () => generator.curve(tuples, roughOptions(element)));
  rc.draw(drawable);
  if (element.type === "arrow") {
    drawArrowHead(ctx, rc, element, last.x - origin.x, last.y - origin.y, tangent.x, tangent.y);
  }
  ctx.restore();
}

function drawShape(ctx: CanvasRenderingContext2D, rc: RoughCanvas, element: SceneElement) {
  if (element.type !== "rect" && element.type !== "ellipse" && element.type !== "diamond") return;
  const box = elementBounds(element);
  if (box.width < 1 || box.height < 1) return;
  const key = `${element.type}|${box.width.toFixed(1)}|${box.height.toFixed(1)}|${styleKey(element)}`;
  const drawable = cachedDrawable(element.id, key, () => {
    const options = roughOptions(element);
    if (element.type === "ellipse") {
      return generator.ellipse(box.width / 2, box.height / 2, box.width, box.height, options);
    }
    if (element.type === "diamond") {
      return generator.polygon(
        [
          [box.width / 2, 0],
          [box.width, box.height / 2],
          [box.width / 2, box.height],
          [0, box.height / 2],
        ],
        options,
      );
    }
    return generator.rectangle(0, 0, box.width, box.height, options);
  });
  ctx.save();
  ctx.translate(box.x, box.y);
  rc.draw(drawable);
  ctx.restore();
}

const imageCache = new Map<string, HTMLImageElement>();

export function primeImages(elements: SceneElement[]) {
  return Promise.all(
    elements.flatMap((element) => {
      if (element.type !== "image" || imageCache.get(element.src)?.complete) return [];
      return [
        new Promise<void>((resolve) => {
          const image = new Image();
          image.onload = () => {
            imageCache.set(element.src, image);
            resolve();
          };
          image.onerror = () => resolve();
          image.src = element.src;
        }),
      ];
    }),
  );
}

function drawMedia(ctx: CanvasRenderingContext2D, element: SceneElement) {
  if (element.type !== "image" && element.type !== "video") return;
  const box = elementBounds(element);
  if (element.type === "image" && paintBitmaps) {
    const image = imageCache.get(element.src);
    if (image?.complete && image.naturalWidth) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.width, box.height);
      ctx.clip();
      ctx.drawImage(image, box.x, box.y, box.width, box.height);
      ctx.restore();
      return;
    }
  }
  if (element.type === "image" && !paintBitmaps) return;
  ctx.save();
  ctx.strokeStyle = shown(element.stroke);
  ctx.lineWidth = 1.4 / 1;
  ctx.strokeRect(box.x, box.y, box.width, box.height);
  ctx.fillStyle = shown(element.stroke);
  ctx.font = "18px sans-serif";
  ctx.fillText(element.name || "视频", box.x + 12, box.y + 28);
  ctx.restore();
}

let paintBitmaps = false;

function drawElement(
  ctx: CanvasRenderingContext2D,
  rc: RoughCanvas,
  element: SceneElement,
  finished: boolean,
) {
  ctx.save();
  ctx.globalAlpha *=
    element.opacity *
    (element.instrument === "marker" &&
    element.type !== "text" &&
    element.type !== "draw" &&
    element.type !== "image" &&
    element.type !== "video"
      ? 0.78
      : 1);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (element.type === "draw") drawFreehand(ctx, element, finished);
  else if (element.type === "text") drawText(ctx, element);
  else if (element.type === "image" || element.type === "video") drawMedia(ctx, element);
  else if (element.type === "line" || element.type === "arrow") drawLinear(ctx, rc, element);
  else drawShape(ctx, rc, element);
  ctx.restore();
}

function lerpBox(from: Box, to: Box, t: number): Box {
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    width: from.width + (to.width - from.width) * t,
    height: from.height + (to.height - from.height) * t,
  };
}

function screenBox(box: Box, view: View): Box {
  return {
    x: view.x + box.x * view.zoom,
    y: view.y + box.y * view.zoom,
    width: box.width * view.zoom,
    height: box.height * view.zoom,
  };
}

function pageShare(bounds: Box, page: Box): Box {
  return {
    x: (bounds.x - page.x) / page.width,
    y: (bounds.y - page.y) / page.height,
    width: bounds.width / page.width,
    height: bounds.height / page.height,
  };
}

function shareToScreen(share: Box, paper: Box): Box {
  return {
    x: paper.x + share.x * paper.width,
    y: paper.y + share.y * paper.height,
    width: share.width * paper.width,
    height: share.height * paper.height,
  };
}

function drawFitted(
  ctx: CanvasRenderingContext2D,
  rc: RoughCanvas,
  element: SceneElement,
  screen: Box,
  alpha: number,
) {
  if (alpha < 0.03 || screen.width < 0.5 || screen.height < 0.5) return;
  const bounds = elementBounds(element);
  if (bounds.width < 0.5 || bounds.height < 0.5) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(screen.x, screen.y);
  ctx.scale(screen.width / bounds.width, screen.height / bounds.height);
  ctx.translate(-bounds.x, -bounds.y);
  drawElement(ctx, rc, element, true);
  ctx.restore();
}

export function renderMorph(
  canvas: HTMLCanvasElement,
  dpr: number,
  width: number,
  height: number,
  sheet: string,
  plan: MorphPlan,
  fromView: View,
  toView: View,
  t: number,
  present = false,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx || width <= 0 || height <= 0) return;
  paintBitmaps = true;
  activeGround = sheet;
  const dark = isDarkSheet(sheet);
  const paperFrom = screenBox(plan.fromPage, fromView);
  const paperTo = screenBox(plan.toPage, toView);
  const paper = lerpBox(paperFrom, paperTo, t);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = present ? "#141210" : dark ? "#100e0c" : "#e7dccb";
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.shadowColor = dark ? "rgba(0,0,0,0.45)" : "rgba(62,42,28,0.16)";
  ctx.shadowBlur = 22;
  ctx.fillStyle = sheet;
  ctx.fillRect(paper.x, paper.y, paper.width, paper.height);
  ctx.restore();

  const rc = surface(canvas);
  ctx.save();
  ctx.beginPath();
  ctx.rect(paper.x, paper.y, paper.width, paper.height);
  ctx.clip();
  for (const element of plan.leaving) {
    const share = pageShare(elementBounds(element), plan.fromPage);
    drawFitted(ctx, rc, element, shareToScreen(share, paper), 1 - t);
  }
  for (const pair of plan.pairs) {
    const fromShare = pageShare(elementBounds(pair.from), plan.fromPage);
    const toShare = pageShare(elementBounds(pair.to), plan.toPage);
    const screen = lerpBox(shareToScreen(fromShare, paperFrom), shareToScreen(toShare, paperTo), t);
    const sameWords =
      pair.from.type === "text" && pair.to.type === "text" && pair.from.text.trim() === pair.to.text.trim();
    const sameMedia =
      (pair.from.type === "image" || pair.from.type === "video") &&
      pair.to.type === pair.from.type &&
      pair.from.src === pair.to.src;
    const alike =
      sameWords ||
      sameMedia ||
      (pair.from.type === pair.to.type &&
        pair.from.type !== "text" &&
        pair.from.type !== "image" &&
        pair.from.type !== "video" &&
        pair.from.stroke === pair.to.stroke);
    const blend = alike ? (t < 0.75 ? 0 : (t - 0.75) / 0.25) : t;
    drawFitted(ctx, rc, pair.from, screen, 1 - blend);
    if (blend > 0) drawFitted(ctx, rc, pair.to, screen, blend);
  }
  for (const element of plan.arriving) {
    const share = pageShare(elementBounds(element), plan.toPage);
    drawFitted(ctx, rc, element, shareToScreen(share, paper), t);
  }
  ctx.restore();
  ctx.strokeStyle = present ? "rgba(255,255,255,0.16)" : "#6667ab";
  ctx.lineWidth = present ? 1 : 2.4;
  ctx.strokeRect(paper.x, paper.y, paper.width, paper.height);
}

function visibleWorld(state: RenderState): Box {
  const { view, width, height } = state;
  return {
    x: (0 - view.x) / view.zoom,
    y: (0 - view.y) / view.zoom,
    width: width / view.zoom,
    height: height / view.zoom,
  };
}

function patternInk(sheet: string, kind: "dot" | "line" | "manuscript") {
  const light = isDarkSheet(sheet);
  if (kind === "manuscript") return light ? "rgba(232, 160, 152, 0.42)" : "rgba(196, 69, 54, 0.28)";
  if (kind === "dot") return light ? "rgba(243, 236, 223, 0.38)" : "rgba(74, 62, 52, 0.28)";
  return light ? "rgba(243, 236, 223, 0.22)" : "rgba(74, 62, 52, 0.16)";
}

function drawPaper(ctx: CanvasRenderingContext2D, state: RenderState) {
  const { paper, view, sheet } = state;
  if (paper === "plain" || paper === "night") return;
  const world = visibleWorld(state);
  let gap = paper === "manuscript" ? 36 : paper === "dots" ? 28 : 32;
  while (gap * view.zoom < 12) gap *= 2;
  const startX = Math.floor(world.x / gap) * gap;
  const startY = Math.floor(world.y / gap) * gap;
  const endX = world.x + world.width;
  const endY = world.y + world.height;
  ctx.save();
  ctx.lineWidth = 1 / view.zoom;
  if (paper === "dots") {
    ctx.fillStyle = patternInk(sheet, "dot");
    const radius = 1.15 / view.zoom;
    for (let x = startX; x <= endX; x += gap) {
      for (let y = startY; y <= endY; y += gap) {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    ctx.strokeStyle = patternInk(sheet, paper === "manuscript" ? "manuscript" : "line");
    ctx.beginPath();
    for (let x = startX; x <= endX; x += gap) {
      ctx.moveTo(x, world.y);
      ctx.lineTo(x, endY);
    }
    for (let y = startY; y <= endY; y += gap) {
      ctx.moveTo(world.x, y);
      ctx.lineTo(endX, y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawSelection(ctx: CanvasRenderingContext2D, state: RenderState) {
  const { selection, elements, view, sheet } = state;
  if (!selection.size) return;
  const selected = elements.filter((element) => selection.has(element.id));
  if (!selected.length) return;
  const dark = isDarkSheet(sheet);
  const ink = dark ? "#f3ecdf" : "#2c4a6e";
  const paperFill = sheet;
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  for (const element of selected) {
    const bounds = elementBounds(element);
    const origin = worldToScreen({ x: bounds.x, y: bounds.y }, view);
    const size = {
      width: bounds.width * view.zoom,
      height: bounds.height * view.zoom,
    };
    ctx.strokeRect(origin.x - 4, origin.y - 4, size.width + 8, size.height + 8);
  }
  ctx.setLineDash([]);
  if (selected.length > 1) {
    const bounds = elementsBounds(selected);
    if (bounds) {
      const handles = handlePositions(bounds, view);
      for (const point of Object.values(handles)) drawHandle(ctx, point, ink, paperFill);
    }
  } else if (selected.length === 1) {
    const element = selected[0];
    if (element.type === "line" || element.type === "arrow") {
      if (element.points.length < MAX_LINE_NODES) {
        for (let index = 0; index < element.points.length - 1; index += 1) {
          const screen = worldToScreen(segmentMidpoint(element.points, index), view);
          drawKnot(ctx, screen, ink, paperFill);
        }
      }
      for (const point of element.points) {
        const screen = worldToScreen(point, view);
        drawHandle(ctx, screen, ink, paperFill);
      }
    } else {
      const handles = handlePositions(elementBounds(element), view);
      for (const point of Object.values(handles)) drawHandle(ctx, point, ink, paperFill);
    }
  }
  ctx.restore();
}

function drawKnot(ctx: CanvasRenderingContext2D, point: Point, ink: string, paperFill: string) {
  ctx.beginPath();
  ctx.arc(point.x, point.y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = paperFill;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 1.4;
  ctx.fill();
  ctx.stroke();
}

function drawHandle(
  ctx: CanvasRenderingContext2D,
  point: Point,
  ink: string,
  paperFill: string,
) {
  ctx.beginPath();
  ctx.rect(point.x - 4, point.y - 4, 8, 8);
  ctx.fillStyle = paperFill;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 1.4;
  ctx.fill();
  ctx.stroke();
}

function drawHover(ctx: CanvasRenderingContext2D, state: RenderState) {
  if (!state.hoverId || state.selection.has(state.hoverId)) return;
  const element = state.elements.find((item) => item.id === state.hoverId);
  if (!element) return;
  const bounds = elementBounds(element);
  const origin = worldToScreen({ x: bounds.x, y: bounds.y }, state.view);
  ctx.save();
  ctx.strokeStyle = isDarkSheet(state.sheet) ? "rgba(243,236,223,0.7)" : "rgba(44,74,110,0.55)";
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 4]);
  ctx.strokeRect(
    origin.x - 3,
    origin.y - 3,
    bounds.width * state.view.zoom + 6,
    bounds.height * state.view.zoom + 6,
  );
  ctx.restore();
}

function drawMarquee(ctx: CanvasRenderingContext2D, state: RenderState) {
  if (!state.marquee) return;
  const origin = worldToScreen({ x: state.marquee.x, y: state.marquee.y }, state.view);
  const width = state.marquee.width * state.view.zoom;
  const height = state.marquee.height * state.view.zoom;
  ctx.save();
  ctx.fillStyle = "rgba(102, 103, 171, 0.12)";
  ctx.strokeStyle = "#6667ab";
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.fillRect(origin.x, origin.y, width, height);
  ctx.strokeRect(origin.x, origin.y, width, height);
  ctx.restore();
}

function drawCursor(ctx: CanvasRenderingContext2D, state: RenderState) {
  if (!state.pointer) return;
  if (state.tool !== "draw" && state.tool !== "eraser") return;
  const radius =
    state.tool === "eraser"
      ? 10
      : Math.max(
          3,
          (state.style.strokeWidth *
            (state.style.instrument === "brush"
              ? 3.2
              : state.style.instrument === "marker"
                ? 3.6
                : state.style.instrument === "crayon"
                  ? 2.8
                  : state.style.instrument === "charcoal"
                    ? 2.3
                    : 1.6) *
            state.view.zoom) /
            2,
        );
  ctx.save();
  ctx.beginPath();
  ctx.arc(state.pointer.x, state.pointer.y, radius, 0, Math.PI * 2);
  ctx.strokeStyle = isDarkSheet(state.sheet) ? "rgba(243,236,223,0.85)" : "rgba(42,38,34,0.75)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function elementCenter(element: SceneElement): Point {
  const bounds = elementBounds(element);
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

function sheetOf(element: SceneElement, sheets: SheetView[]) {
  const center = elementCenter(element);
  return sheets.find((sheet) => inBox(center, sheet.box)) ?? null;
}

const DESK = "#ffffff";
const LABEL_FONT = '500 11px "SF Mono", ui-monospace, Menlo, "PingFang SC", monospace';
const DESK_SHADOW = "#151515";
const ACTIVE_SHADOW = "#6667ab";

/** Grey dot grid on the desk, fixed to the screen like the homepage background. */
function drawDeskDots(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.save();
  ctx.fillStyle = "rgba(21,21,21,0.16)";
  const step = 22;
  for (let y = step / 2; y < height; y += step) {
    for (let x = step / 2; x < width; x += step) ctx.fillRect(x, y, 1.4, 1.4);
  }
  ctx.restore();
}

export function renderScene(state: RenderState) {
  activeGround = state.sheet;
  paintBitmaps = Boolean(state.flattenMedia) || !state.showUi;
  const ctx = state.canvas.getContext("2d");
  if (!ctx || state.width <= 0 || state.height <= 0) return;
  const sheets = state.soloId ? (state.sheets ?? []).filter((sheet) => sheet.id === state.soloId) : (state.sheets ?? []);
  const legacy = sheets.length === 0 ? framePage(state.frame ?? "free") : null;
  const framed = sheets.length > 0 || Boolean(legacy);
  const dark = isDarkSheet(state.sheet);
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  ctx.clearRect(0, 0, state.width, state.height);
  ctx.fillStyle = state.present ? "#141210" : framed ? (dark ? "#100e0c" : DESK) : state.sheet;
  ctx.fillRect(0, 0, state.width, state.height);
  if (framed && !dark && !state.present) drawDeskDots(ctx, state.width, state.height);

  ctx.save();
  ctx.translate(state.view.x, state.view.y);
  ctx.scale(state.view.zoom, state.view.zoom);
  const world = visibleWorld(state);
  const rc = surface(state.canvas);
  const visible = (element: SceneElement) => {
    const bounds = elementBounds(element);
    return !(
      bounds.x > world.x + world.width ||
      bounds.y > world.y + world.height ||
      bounds.x + bounds.width < world.x ||
      bounds.y + bounds.height < world.y
    );
  };
  if (sheets.length > 0) {
    for (const sheet of sheets) {
      ctx.save();
      if (state.present || dark) {
        ctx.shadowColor = dark ? "rgba(0,0,0,0.45)" : "rgba(62,42,28,0.16)";
        ctx.shadowBlur = 22 / Math.max(state.view.zoom, 0.2);
      } else {
        // hard offset shadow, like a sketchbook lying on the desk
        const unit = 1 / Math.max(state.view.zoom, 0.2);
        ctx.fillStyle = sheet.active && state.showUi ? ACTIVE_SHADOW : DESK_SHADOW;
        ctx.fillRect(sheet.box.x + 5 * unit, sheet.box.y + 6 * unit, sheet.box.width, sheet.box.height);
      }
      ctx.fillStyle = state.sheet;
      ctx.fillRect(sheet.box.x, sheet.box.y, sheet.box.width, sheet.box.height);
      ctx.restore();
    }
    const grouped = new Map<string, SceneElement[]>();
    const loose: SceneElement[] = [];
    for (const element of state.elements) {
      if (element.id === state.hideId || !visible(element)) continue;
      const home = sheetOf(element, sheets);
      if (!home) loose.push(element);
      else {
        const list = grouped.get(home.id) ?? [];
        list.push(element);
        grouped.set(home.id, list);
      }
    }
    for (const sheet of sheets) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(sheet.box.x, sheet.box.y, sheet.box.width, sheet.box.height);
      ctx.clip();
      drawPaper(ctx, state);
      for (const element of grouped.get(sheet.id) ?? []) drawElement(ctx, rc, element, true);
      if (state.preview && sheetOf(state.preview, sheets)?.id === sheet.id) {
        drawElement(ctx, rc, state.preview, false);
      }
      ctx.restore();
      if (state.bare) continue;
      ctx.save();
      ctx.strokeStyle = state.present
        ? "rgba(255,255,255,0.14)"
        : sheet.active
          ? dark
            ? "#e0e0f0"
            : "#151515"
          : dark
            ? "rgba(243,236,223,0.35)"
            : "#151515";
      ctx.lineWidth = (state.present ? 1 : 2) / Math.max(state.view.zoom, 0.2);
      ctx.strokeRect(sheet.box.x, sheet.box.y, sheet.box.width, sheet.box.height);
      ctx.restore();
    }
    if (state.orphans !== false) {
      for (const element of loose) drawElement(ctx, rc, element, true);
      if (state.preview && !sheetOf(state.preview, sheets)) drawElement(ctx, rc, state.preview, false);
    }
  } else {
    if (legacy) {
      ctx.save();
      ctx.shadowColor = dark ? "rgba(0,0,0,0.45)" : "rgba(62,42,28,0.16)";
      ctx.shadowBlur = 22 / Math.max(state.view.zoom, 0.2);
      ctx.fillStyle = state.sheet;
      ctx.fillRect(legacy.x, legacy.y, legacy.width, legacy.height);
      ctx.restore();
      ctx.beginPath();
      ctx.rect(legacy.x, legacy.y, legacy.width, legacy.height);
      ctx.clip();
    }
    drawPaper(ctx, state);
    for (const element of state.elements) {
      if (element.id === state.hideId || !visible(element)) continue;
      drawElement(ctx, rc, element, true);
    }
    if (state.preview) drawElement(ctx, rc, state.preview, false);
  }
  if (state.lasso && state.lasso.length > 1) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(state.lasso[0].x, state.lasso[0].y);
    for (const point of state.lasso.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.closePath();
    ctx.strokeStyle = "#6667ab";
    ctx.lineWidth = 1.4 / Math.max(state.view.zoom, 0.2);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();

  if (state.showUi && sheets.length > 0) {
    ctx.save();
    ctx.font = LABEL_FONT;
    if ("letterSpacing" in ctx) ctx.letterSpacing = "1.5px";
    for (const sheet of sheets) {
      const corner = worldToScreen({ x: sheet.box.x, y: sheet.box.y }, state.view);
      ctx.fillStyle = dark ? "rgba(243,236,223,0.78)" : "rgba(21,21,21,0.85)";
      ctx.fillText(sheet.label, corner.x, Math.max(16, corner.y - 10));
    }
    ctx.restore();
  } else if (legacy && state.showUi) {
    const corner = worldToScreen({ x: legacy.x, y: legacy.y }, state.view);
    ctx.save();
    ctx.font = LABEL_FONT;
    ctx.fillStyle = dark ? "rgba(243,236,223,0.78)" : "rgba(21,21,21,0.85)";
    ctx.fillText(state.frame ?? "", corner.x, Math.max(16, corner.y - 8));
    ctx.restore();
  }

  if (!state.present && state.laser?.length) {
    const now = Date.now();
    for (const point of state.laser) {
      const alpha = Math.max(0, 1 - (now - point.at) / 1100);
      ctx.beginPath();
      ctx.fillStyle = `rgba(196, 69, 54, ${alpha})`;
      ctx.arc(point.x, point.y, 8 * alpha + 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (!state.showUi) return;
  drawHover(ctx, state);
  drawSelection(ctx, state);
  drawMarquee(ctx, state);
  drawCursor(ctx, state);
}
