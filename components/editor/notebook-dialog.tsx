"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { SketchEngine } from "@/lib/editor/engine";
import {
  exportNotebook,
  isNotebookKind,
  NOTEBOOK_KINDS,
  type NotebookFormat,
  type NotebookKind,
} from "@/lib/editor/notebook";
import { cn } from "@/lib/utils";

const PREF_KEY = "zhijian.notebook";

const FORMATS: { id: NotebookFormat; label: string; note: string }[] = [
  { id: "html", label: "网页", note: "双击就能翻" },
  { id: "png", label: "长图", note: "一张 PNG" },
  { id: "both", label: "都要", note: "网页和长图" },
];

function readPref(): { kind: NotebookKind; format: NotebookFormat } {
  const fallback = { kind: "coil-top" as NotebookKind, format: "html" as NotebookFormat };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = JSON.parse(localStorage.getItem(PREF_KEY) ?? "{}") as Record<string, unknown>;
    return {
      kind: isNotebookKind(raw.kind) ? raw.kind : fallback.kind,
      format: FORMATS.some((item) => item.id === raw.format) ? (raw.format as NotebookFormat) : fallback.format,
    };
  } catch {
    return fallback;
  }
}

export function NotebookDialog({
  engine,
  open,
  onOpenChange,
}: {
  engine: SketchEngine;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [pref, setPref] = useState(readPref);
  const [busy, setBusy] = useState(false);
  const pageCount = Math.max(1, engine.pages.length);

  const choose = (patch: Partial<typeof pref>) => {
    const next = { ...pref, ...patch };
    setPref(next);
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(next));
    } catch {
      // private mode: keep the choice for this visit only
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-kuaile text-2xl font-normal">导出笔记本</DialogTitle>
          <DialogDescription>
            {pageCount} 页放在同样大小的纸上，按最大的那页来。导出的文件拖回纸间还能接着改。
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" role="radiogroup" aria-label="笔记本类型">
          {NOTEBOOK_KINDS.map((kind) => {
            const active = pref.kind === kind.id;
            return (
              <button
                key={kind.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={cn(
                  "flex flex-col items-center gap-1.5 rounded-xl border px-1.5 pt-3 pb-2 text-center transition-colors",
                  active
                    ? "border-[#151515] bg-[#e0e0f0] shadow-[2px_2px_0_#151515] shadow-sm"
                    : "border-transparent bg-[#f1f1f5]/60 hover:bg-[#f1f1f5]",
                )}
                onClick={() => choose({ kind: kind.id })}
              >
                <KindIcon kind={kind.id} active={active} />
                <span className="text-sm text-[#151515]">{kind.label}</span>
                <span className="text-[11px] leading-4 text-[#8b8b94]">{kind.note}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-[#6b6b74]">导出成</span>
          <div className="flex overflow-hidden rounded-xl border border-[#151515]/10" role="radiogroup" aria-label="格式">
            {FORMATS.map((format) => {
              const active = pref.format === format.id;
              return (
                <button
                  key={format.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={cn(
                    "flex h-12 flex-1 flex-col items-center justify-center border-l border-[#151515]/10 first:border-l-0",
                    active ? "bg-[#151515] text-[#ffffff]" : "text-[#151515] hover:bg-[#f1f1f5]",
                  )}
                  onClick={() => choose({ format: format.id })}
                >
                  <span className="text-sm">{format.label}</span>
                  <span className={cn("text-[11px]", active ? "text-[#ffffff]/75" : "text-[#8b8b94]")}>
                    {format.note}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              onOpenChange(false);
              void exportNotebook(engine, pref.kind, pref.format).finally(() => setBusy(false));
            }}
          >
            导出
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Little drawings of each binding. */
function KindIcon({ kind, active }: { kind: NotebookKind; active: boolean }) {
  const ink = active ? "#151515" : "#6b6b74";
  const paper = "#ffffff";
  const common = { fill: paper, stroke: ink, strokeWidth: 1.4 };
  return (
    <svg viewBox="0 0 56 44" className="h-11 w-14" aria-hidden>
      {kind === "coil-top" && (
        <>
          <rect x="9" y="9" width="38" height="31" rx="1.5" {...common} />
          {[14, 20, 26, 32, 38, 44].map((x) => (
            <path key={x} d={`M${x - 1} 13 C ${x - 3} 6, ${x + 2} 3, ${x + 3} 9`} fill="none" stroke={ink} strokeWidth="1.6" strokeLinecap="round" />
          ))}
        </>
      )}
      {kind === "coil-left" && (
        <>
          <rect x="13" y="5" width="36" height="35" rx="1.5" {...common} />
          {[10, 16, 22, 28, 34].map((y) => (
            <path key={y} d={`M17 ${y + 1} C 10 ${y - 1}, 7 ${y + 4}, 13 ${y + 4}`} fill="none" stroke={ink} strokeWidth="1.6" strokeLinecap="round" />
          ))}
        </>
      )}
      {kind === "binder" && (
        <>
          <rect x="15" y="5" width="34" height="35" rx="1.5" {...common} />
          {[12, 33].map((y) => (
            <ellipse key={y} cx="13" cy={y} rx="6" ry="3.2" fill="none" stroke={ink} strokeWidth="2" />
          ))}
        </>
      )}
      {kind === "pad" && (
        <>
          <rect x="9" y="8" width="38" height="32" rx="1.5" {...common} />
          <rect x="8" y="6" width="40" height="6" rx="1.2" fill={ink} />
          <path d="M14 19 H42 M14 25 H42 M14 31 H34" stroke={ink} strokeWidth="1" opacity="0.45" />
        </>
      )}
      {kind === "book" && (
        <>
          <path d="M4 9 L28 11 L52 9 L52 39 L28 41 L4 39 Z" fill={ink} opacity="0.85" />
          <path d="M6 10 Q 17 8.5 27 12 L27 38 Q 17 35 6 37 Z" fill={paper} />
          <path d="M29 12 Q 39 8.5 50 10 L50 37 Q 39 35 29 38 Z" fill={paper} />
          <path d="M28 12 V40" stroke={ink} strokeWidth="1" opacity="0.5" />
        </>
      )}
    </svg>
  );
}
