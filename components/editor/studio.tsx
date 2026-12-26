"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { EditorChrome } from "@/components/editor/chrome";
import { MediaLayer } from "@/components/editor/media";
import { SketchEngine } from "@/lib/editor/engine";
import { fontFamilyCss, lineHeightOf, loadSceneFonts, measureText } from "@/lib/editor/font";
import { unpackFile } from "@/lib/editor/embed";
import { registerFonts } from "@/lib/editor/fontfaces";
import { packImage, parseVideoUrl } from "@/lib/editor/media";
import { isDarkSheet } from "@/lib/editor/palette";
import { renderMorph, renderScene } from "@/lib/editor/render";
import type { Point, TextFont } from "@/lib/editor/types";

const TOOL_KEYS = new Set(["v", "h", "r", "o", "d", "a", "l", "p", "t", "e", "f", "g", "k", "b"]);

export function Studio() {
  const [engine] = useState(() => new SketchEngine());
  const [, setRevision] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dprRef = useRef(1);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [albumOpen, setAlbumOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const presentingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState("");
  const [draftFor, setDraftFor] = useState<string | null>(null);
  const draftFontRef = useRef<{ font: TextFont; text: string }[]>([]);
  const editingId = engine.editingTextId;
  if (editingId !== draftFor) {
    setDraftFor(editingId);
    const element = engine.elements.find((item) => item.id === editingId);
    setDraft(element?.type === "text" ? element.text : "");
  }

  useEffect(() => {
    const unsubscribe = engine.subscribe(() => setRevision((value) => value + 1));
    engine.boot();
    return unsubscribe;
  }, [engine]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const sync = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      dprRef.current = dpr;
      const nextWidth = Math.max(1, Math.floor(rect.width * dpr));
      const nextHeight = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
        canvas.width = nextWidth;
        canvas.height = nextHeight;
      }
      engine.resize(rect.width, rect.height);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(canvas);
    window.addEventListener("resize", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [engine]);

  useEffect(() => {
    let frame = 0;
    let fromBuffer: HTMLCanvasElement | null = null;
    let toBuffer: HTMLCanvasElement | null = null;
    let fadedKey = "";
    let glideBuffer: HTMLCanvasElement | null = null;
    let glideKey = "";
    const draw = () => {
      const canvas = canvasRef.current;
      if (canvas && !document.hidden && engine.width > 0) {
        engine.pruneLaser();
        const flight = engine.stepFlight(performance.now());
        if (flight?.kind !== "fade") fadedKey = "";
        const glide = engine.glideEnds();
        if (!glide) glideKey = "";
        const scene = (target: HTMLCanvasElement, view: typeof engine.view, flattenMedia = false) => {
          renderScene({
            canvas: target,
            dpr: dprRef.current,
            width: engine.width,
            height: engine.height,
            elements: engine.elements,
            preview: engine.preview,
            view,
            paper: engine.paper,
            sheet: engine.sheet,
            frame: engine.frame,
            sheets: engine.sheetViews(),
            selection: engine.selection,
            marquee: engine.marquee,
            hideId: engine.editingTextId,
            hoverId: engine.hoverId,
            pointer: engine.pointer,
            laser: engine.laser,
            lasso: engine.lasso,
            tool: engine.tool,
            style: engine.style,
            showUi: !presentingRef.current,
            flattenMedia,
            present: presentingRef.current,
            soloId: presentingRef.current && !engine.flightKind() ? engine.activePageId : null,
            orphans: !(presentingRef.current && !engine.flightKind()),
          });
        };
        // A glide only moves the camera: paint the stretch it travels over once, then slide that picture.
        const glideSnapshot = (ends: { from: typeof engine.view; to: typeof engine.view }) => {
          const dpr = dprRef.current;
          const visible = (view: typeof engine.view) => ({
            x0: -view.x / view.zoom,
            y0: -view.y / view.zoom,
            x1: (engine.width - view.x) / view.zoom,
            y1: (engine.height - view.y) / view.zoom,
          });
          const a = visible(ends.from);
          const b = visible(ends.to);
          const box = {
            x: Math.min(a.x0, b.x0),
            y: Math.min(a.y0, b.y0),
            width: Math.max(a.x1, b.x1) - Math.min(a.x0, b.x0),
            height: Math.max(a.y1, b.y1) - Math.min(a.y0, b.y0),
          };
          let zoom = Math.max(ends.from.zoom, ends.to.zoom);
          const budget = 24_000_000;
          const pixels = box.width * zoom * dpr * (box.height * zoom * dpr);
          if (pixels > budget) zoom *= Math.sqrt(budget / pixels);
          zoom = Math.min(zoom, 8192 / (box.width * dpr), 8192 / (box.height * dpr));
          if (!(zoom > 0) || zoom < Math.min(ends.from.zoom, ends.to.zoom) * 0.5) return false;
          const key = `${box.x},${box.y},${box.width},${box.height},${zoom},${dpr}`;
          if (key !== glideKey || !glideBuffer) {
            const width = box.width * zoom;
            const height = box.height * zoom;
            glideBuffer ??= document.createElement("canvas");
            glideBuffer.width = Math.ceil(width * dpr);
            glideBuffer.height = Math.ceil(height * dpr);
            renderScene({
              canvas: glideBuffer,
              dpr,
              width,
              height,
              elements: engine.elements,
              preview: engine.preview,
              view: { zoom, x: -box.x * zoom, y: -box.y * zoom },
              paper: engine.paper,
              sheet: engine.sheet,
              frame: engine.frame,
              sheets: engine.sheetViews(),
              selection: engine.selection,
              marquee: null,
              hideId: engine.editingTextId,
              hoverId: null,
              pointer: null,
              laser: [],
              lasso: null,
              tool: engine.tool,
              style: engine.style,
              showUi: !presentingRef.current,
              flattenMedia: true,
              present: presentingRef.current,
              soloId: null,
              orphans: true,
            });
            glideKey = key;
          }
          const ctx = canvas.getContext("2d");
          if (!ctx) return false;
          const view = engine.view;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.fillStyle = presentingRef.current ? "#141210" : "#e7dccb";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(
            glideBuffer,
            (view.x + box.x * view.zoom) * dpr,
            (view.y + box.y * view.zoom) * dpr,
            box.width * view.zoom * dpr,
            box.height * view.zoom * dpr,
          );
          return true;
        };
        if (flight?.kind === "fade") {
          // Both ends of a fade hold still, so paint them once and only cross-fade afterwards.
          const fadeKey = `${flight.from.x},${flight.from.y},${flight.from.zoom}|${flight.to.x},${flight.to.y},${flight.to.zoom}|${canvas.width}x${canvas.height}`;
          if (fadeKey !== fadedKey || !fromBuffer || !toBuffer) {
            fromBuffer = matchedBuffer(fromBuffer, canvas);
            toBuffer = matchedBuffer(toBuffer, canvas);
            scene(fromBuffer, flight.from, true);
            scene(toBuffer, flight.to, true);
            fadedKey = fadeKey;
          }
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalAlpha = 1 - flight.t;
            ctx.drawImage(fromBuffer, 0, 0);
            ctx.globalAlpha = flight.t;
            ctx.drawImage(toBuffer, 0, 0);
            ctx.globalAlpha = 1;
          }
        } else if (flight?.kind === "morph") {
          renderMorph(
            canvas,
            dprRef.current,
            engine.width,
            engine.height,
            engine.sheet,
            flight.plan,
            flight.fromView,
            flight.toView,
            flight.t,
            presentingRef.current,
          );
        } else if (glide && glideSnapshot(glide)) {
          // painted below
        } else {
          scene(canvas, engine.view);
        }
        canvas.style.cursor = engine.desiredCursor();
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [engine]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      if (presentingRef.current) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      engine.wheel(
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        event.deltaX,
        event.deltaY,
        event.ctrlKey || event.metaKey,
      );
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [engine]);

  useEffect(() => {
    let alive = true;
    let queued = 0;
    const settle = () => {
      if (!alive) return;
      engine.remeasureText();
      engine.poke();
    };
    const request = () => {
      if (queued) return;
      queued = window.setTimeout(() => {
        queued = 0;
        void loadSceneFonts(engine.elements, draftFontRef.current).then((fresh) => {
          if (fresh) settle();
        });
      }, 60);
    };
    void registerFonts()?.then(settle);
    request();
    const unsubscribe = engine.subscribe(request);
    document.fonts?.addEventListener?.("loadingdone", settle);
    return () => {
      alive = false;
      window.clearTimeout(queued);
      unsubscribe();
      document.fonts?.removeEventListener?.("loadingdone", settle);
    };
  }, [engine]);

  useEffect(() => {
    const title = engine.sketchName.trim() || "未命名草稿";
    document.title = `纸间 · ${title}`;
  }, [engine, engine.sketchName]);

  useEffect(() => {
    if (!editingId) return;
    const frame = requestAnimationFrame(() => {
      const node = textRef.current;
      if (!node) return;
      node.focus();
      const end = node.value.length;
      node.setSelectionRange(end, end);
      node.style.height = "auto";
      node.style.height = `${node.scrollHeight}px`;
    });
    return () => cancelAnimationFrame(frame);
  }, [editingId]);

  useEffect(() => {
    presentingRef.current = presenting;
  }, [presenting]);

  const endPresent = useCallback(() => {
    presentingRef.current = false;
    setPresenting(false);
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
  }, []);

  const beginPresent = useCallback(() => {
    const root = rootRef.current;
    if (!root?.requestFullscreen) {
      engine.showToast("这个浏览器不能全屏播放");
      return;
    }
    presentingRef.current = true;
    setMenu(null);
    setHelpOpen(false);
    setAlbumOpen(false);
    const page = engine.pages.find((item) => item.id === engine.activePageId) ?? engine.pages[0];
    if (page) engine.focusPage(page.id);
    else engine.resetView();
    setPresenting(true);
    if (document.fullscreenElement === root) return;
    void root.requestFullscreen().catch(() => {
      engine.showToast("播放需要全屏");
      endPresent();
    });
  }, [engine, endPresent]);

  useEffect(() => {
    const onChange = () => {
      if (!presentingRef.current || document.fullscreenElement) return;
      endPresent();
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [endPresent]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event.target)) return;
      if (event.key === "Escape" && menu) {
        event.preventDefault();
        setMenu(null);
        return;
      }
      if (event.key === "Escape" && helpOpen) {
        event.preventDefault();
        setHelpOpen(false);
        return;
      }
      if (event.key === "Escape" && albumOpen) {
        event.preventDefault();
        setAlbumOpen(false);
        return;
      }
      if (!isTyping(event.target) && event.key === "F5") {
        event.preventDefault();
        if (!presentingRef.current) beginPresent();
        return;
      }
      if (presentingRef.current && !isTyping(event.target)) {
        if (event.key === "Escape") {
          event.preventDefault();
          endPresent();
          return;
        }
        if (event.key === "ArrowRight" || event.key === "ArrowDown" || event.key === "PageDown" || event.key === " " || event.key === "Enter") {
          event.preventDefault();
          engine.turnPage(1);
          return;
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Backspace") {
          event.preventDefault();
          engine.turnPage(-1);
          return;
        }
        return;
      }
      if (shouldHandle(event)) event.preventDefault();
      engine.keyDown(event.key, {
        meta: event.metaKey,
        shift: event.shiftKey,
        ctrl: event.ctrlKey,
        alt: event.altKey,
      });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === " ") engine.keyUp(" ");
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [albumOpen, beginPresent, endPresent, engine, helpOpen, menu]);

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (presenting || isTyping(event.target)) return;
      const data = event.clipboardData;
      if (!data) return;
      const file = Array.from(data.files).find((item) => item.type.startsWith("image/"));
      if (file) {
        event.preventDefault();
        void packImage(file)
          .then((packed) => engine.insertImage(packed.src, file.name || "粘贴的图", packed.width, packed.height))
          .catch(() => engine.showToast("这张图没能贴上"));
        return;
      }
      const text = data.getData("text/plain");
      if (!text.trim()) return;
      event.preventDefault();
      if (engine.pasteClip(text)) return;
      const trimmed = text.trim();
      if (/^https?:\/\/\S+$/.test(trimmed) && parseVideoUrl(trimmed)) {
        engine.insertVideo(trimmed);
        return;
      }
      engine.pasteText(text);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [engine, presenting]);

  const openFile = async (file: File, at?: Point) => {
    if (file.size > 80_000_000) {
      engine.showToast("文件太大了");
      return;
    }
    try {
      const found = await unpackFile(file);
      if (found.kind === "draft") {
        engine.openDraft(found.json);
        return;
      }
      if (found.kind === "image" && at) {
        const packed = await packImage(file);
        engine.insertImage(packed.src, file.name, packed.width, packed.height);
        return;
      }
      engine.showToast("这个文件里没有纸间的草稿");
    } catch {
      engine.showToast("这个文件没能读出来");
    }
  };

  const editing = engine.elements.find((element) => element.id === editingId);
  const editingText = editing?.type === "text" ? editing : null;
  const run = (action: () => void) => {
    action();
    setMenu(null);
  };

  return (
    <div
      ref={rootRef}
      className="relative h-dvh w-full overflow-hidden touch-none"
      style={{ background: engine.sheet }}
      onDragOver={(event) => {
        const types = event.dataTransfer.types;
        if (types.includes("application/x-zhijian-sticker") || types.includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={(event) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const screen = localPoint(event, canvas);
        const world = {
          x: (screen.x - engine.view.x) / engine.view.zoom,
          y: (screen.y - engine.view.y) / engine.view.zoom,
        };
        const file = event.dataTransfer.files?.[0];
        if (file) {
          event.preventDefault();
          void openFile(file, world);
          return;
        }
        const id = event.dataTransfer.getData("application/x-zhijian-sticker");
        if (!id) return;
        event.preventDefault();
        engine.placeSticker(id, world);
      }}
    >
      <canvas
        ref={canvasRef}
        tabIndex={-1}
        aria-label="画布"
        className="absolute inset-0 h-full w-full touch-none"
        onPointerDown={(event) => {
          if (presenting) return;
          setMenu(null);
          if (event.button === 2) return;
          if (engine.editingTextId) {
            textRef.current?.blur();
            return;
          }
          event.preventDefault();
          const canvas = canvasRef.current;
          if (!canvas) return;
          // Cancelling pointerdown also cancels the browser's usual focus change.
          canvas.focus({ preventScroll: true });
          canvas.setPointerCapture(event.pointerId);
          engine.pointerDown(localPoint(event.nativeEvent, canvas), mods(event), event.pointerId);
        }}
        onPointerMove={(event) => {
          const canvas = canvasRef.current;
          if (!canvas) return;
          const native = event.nativeEvent;
          const samples = native.getCoalescedEvents?.() ?? [native];
          engine.pointerMove(
            samples.map((sample) => localPoint(sample, canvas)),
            mods(event),
            event.pointerId,
          );
        }}
        onPointerUp={(event) => {
          const canvas = canvasRef.current;
          if (!canvas) return;
          engine.pointerUp(localPoint(event.nativeEvent, canvas), event.pointerId);
        }}
        onPointerCancel={(event) => {
          const canvas = canvasRef.current;
          if (!canvas) return;
          engine.pointerUp(localPoint(event.nativeEvent, canvas), event.pointerId);
        }}
        onDoubleClick={(event) => {
          const canvas = canvasRef.current;
          if (!canvas || event.button !== 0) return;
          const screen = localPoint(event.nativeEvent, canvas);
          engine.doubleClick({
            x: (screen.x - engine.view.x) / engine.view.zoom,
            y: (screen.y - engine.view.y) / engine.view.zoom,
          });
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          const canvas = canvasRef.current;
          if (!canvas || engine.editingTextId) return;
          const screen = localPoint(event.nativeEvent, canvas);
          engine.contextAt({
            x: (screen.x - engine.view.x) / engine.view.zoom,
            y: (screen.y - engine.view.y) / engine.view.zoom,
          });
          const rect = canvas.getBoundingClientRect();
          const width = 176;
          const height = 248;
          setMenu({
            x: Math.min(Math.max(8, event.clientX - rect.left), rect.width - width - 8),
            y: Math.min(Math.max(8, event.clientY - rect.top), rect.height - height - 8),
          });
        }}
      />
      <div className={isDarkSheet(engine.sheet) ? "grain grain-night" : "grain"} />
      {engine.flightKind() !== "fade" && engine.flightKind() !== "morph" && (
        <MediaLayer elements={engine.elements} view={engine.view} playingId={engine.playingId} />
      )}
      {editingText && (
        <textarea
          ref={textRef}
          value={draft}
          aria-label="文字"
          spellCheck={false}
          placeholder="写下来"
          onChange={(event) => {
            setDraft(event.target.value);
            draftFontRef.current = [{ font: editingText.font, text: event.target.value }];
            void loadSceneFonts([], draftFontRef.current);
            event.target.style.height = "auto";
            event.target.style.height = `${event.target.scrollHeight}px`;
          }}
          onBlur={(event) => engine.commitText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              engine.cancelText();
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          className="absolute z-10 m-0 min-w-16 resize-none overflow-hidden border-0 bg-transparent p-0 outline-none placeholder:text-[#6b6b74]/60"
          style={{
            left: editingText.x * engine.view.zoom + engine.view.x,
            top: editingText.y * engine.view.zoom + engine.view.y,
            fontSize: editingText.fontSize * engine.view.zoom,
            lineHeight: lineHeightOf(editingText),
            letterSpacing: `${editingText.letterSpacing ?? 0}em`,
            fontFamily: fontFamilyCss(editingText.font),
            color: editingText.stroke,
            opacity: editingText.opacity,
            width: Math.max(
              48,
              measureText(draft || " ", editingText.fontSize, editingText.font, editingText).width * engine.view.zoom + 16,
            ),
            caretColor: editingText.stroke,
          }}
        />
      )}
      {menu && (
        <button
          type="button"
          aria-label="关闭菜单"
          className="absolute inset-0 z-30 cursor-default"
          onClick={() => setMenu(null)}
        />
      )}
      {menu && (
        <div
          className="dock absolute z-40 flex w-44 flex-col p-1 text-sm"
          style={{ left: menu.x, top: menu.y }}
        >
          <MenuButton label="复制" hint="⌘/Ctrl C" disabled={!engine.selection.size} onClick={() => run(() => void engine.copy())} />
          <MenuButton label="粘贴" hint="⌘/Ctrl V" onClick={() => run(() => void engine.paste())} />
          <MenuButton label="再制一份" hint="⌘/Ctrl D" disabled={!engine.selection.size} onClick={() => run(() => engine.duplicate())} />
          <MenuButton label="删除" hint="Del" disabled={!engine.selection.size} onClick={() => run(() => engine.deleteSelection())} />
          <div className="mx-2 my-1 h-px bg-[#151515]/10" />
          <MenuButton label="放到最前" disabled={!engine.selection.size} onClick={() => run(() => engine.bring("front"))} />
          <MenuButton label="放到最后" disabled={!engine.selection.size} onClick={() => run(() => engine.bring("back"))} />
          <MenuButton label="再抖一下" disabled={!engine.selection.size} onClick={() => run(() => engine.reseed())} />
          <div className="mx-2 my-1 h-px bg-[#151515]/10" />
          <MenuButton label="全选" hint="⌘/Ctrl A" onClick={() => run(() => engine.selectAll())} />
        </div>
      )}
      <EditorChrome
        engine={engine}
        albumOpen={albumOpen}
        onAlbumOpenChange={setAlbumOpen}
        helpOpen={helpOpen}
        onHelpOpenChange={setHelpOpen}
        onImport={() => fileRef.current?.click()}
        presenting={presenting}
        onPresent={beginPresent}
        onStopPresent={endPresent}
      />
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json,.html,.htm,.png,text/html,image/png"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          void openFile(file);
        }}
      />
    </div>
  );
}

function matchedBuffer(current: HTMLCanvasElement | null, source: HTMLCanvasElement) {
  if (current && current.width === source.width && current.height === source.height) return current;
  const next = document.createElement("canvas");
  next.width = source.width;
  next.height = source.height;
  return next;
}

function localPoint(
  event: { clientX: number; clientY: number; pressure?: number },
  canvas: HTMLCanvasElement,
): Point {
  const rect = canvas.getBoundingClientRect();
  const pressure =
    typeof event.pressure === "number" &&
    event.pressure > 0 &&
    Math.abs(event.pressure - 0.5) > 0.02
      ? event.pressure
      : undefined;
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
    pressure,
  };
}

function mods(event: ReactPointerEvent<HTMLCanvasElement>) {
  return {
    shift: event.shiftKey,
    alt: event.altKey,
    button: event.button,
    pressure:
      event.pressure > 0 && Math.abs(event.pressure - 0.5) > 0.02 ? event.pressure : undefined,
  };
}

function MenuButton({
  label,
  hint,
  disabled,
  onClick,
}: {
  label: string;
  hint?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className="flex items-center justify-between rounded-lg px-2 py-1.5 text-left text-[#151515] hover:bg-[#ececf3] disabled:pointer-events-none disabled:opacity-35"
      onClick={onClick}
    >
      <span>{label}</span>
      {hint ? <span className="text-[11px] text-[#8b8b94]">{hint}</span> : null}
    </button>
  );
}

function isTyping(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}

function shouldHandle(event: KeyboardEvent) {
  const key = event.key.toLowerCase();
  const command = event.metaKey || event.ctrlKey;
  if (
    event.key === " " ||
    event.key === "Escape" ||
    event.key === "Delete" ||
    event.key === "Backspace"
  ) {
    return true;
  }
  if (!command && (event.key === "Enter" || event.key === "q" || event.key.startsWith("Arrow"))) {
    return true;
  }
  if (event.key === "[" || event.key === "]") return true;
  if (!command && event.shiftKey && key === "x") return true;
  if (!command && event.key.length === 1 && TOOL_KEYS.has(key)) return true;
  if (command && ["z", "y", "d", "a", "c", "0", "[", "]"].includes(key)) return true;
  if (command && (event.key === "=" || event.key === "+" || event.key === "-")) return true;
  return false;
}
