import { cornerAt } from "./corner";
import { useRef, type PointerEvent } from "react";
export type Rect = { x: number; y: number; w: number; h: number };
export const full: Rect = { x: 0, y: 0, w: 1, h: 1 };
export function style(r: Rect) {
  return {
    left: r.x * 100 + "%",
    top: r.y * 100 + "%",
    width: r.w * 100 + "%",
    height: r.h * 100 + "%",
  };
}
const clamp = (n: number, max = 1) => Math.min(max, Math.max(0, n));
type Props = {
  snap?: (candidate?: Rect) => void;
  rect: Rect;
  change: (r: Rect) => void;
  width: number;
  height: number;
};
export function Selection({ rect, change, width, height, snap }: Props) {
  const drag = useRef<{ r: Rect; mode: string; x: number; y: number } | null>(
    null,
  );
  function point(e: PointerEvent<HTMLDivElement>) {
    const b = e.currentTarget.getBoundingClientRect();
    return {
      x: clamp((e.clientX - b.left) / b.width),
      y: clamp((e.clientY - b.top) / b.height),
    };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    const { r, mode } = d,
      { x, y } = point(e);
    if (mode === "move")
      return change({
        ...r,
        x: clamp(r.x + x - d.x, 1 - r.w),
        y: clamp(r.y + y - d.y, 1 - r.h),
      });
    const start = mode === "draw";
    const l = start ? d.x : mode.includes("w") ? x : r.x,
      t = start ? d.y : mode.includes("n") ? y : r.y;
    const right = start || mode.includes("e") ? x : r.x + r.w,
      bottom = start || mode.includes("s") ? y : r.y + r.h;
    change({
      x: Math.min(l, right),
      y: Math.min(t, bottom),
      w: Math.abs(right - l),
      h: Math.abs(bottom - t),
    });
  }
  return (
    <div
      className="selector"
      tabIndex={0}
      autoFocus
      aria-label="框选区域"
      onKeyDown={(e) => {
        if (!e.key.startsWith("Arrow")) return;
        e.preventDefault();
        const dx =
            Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft"),
          dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
        change({
          ...rect,
          x: clamp(rect.x + dx / width, 1 - rect.w),
          y: clamp(rect.y + dy / height, 1 - rect.h),
        });
      }}
      onPointerDown={(e) => {
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          ...point(e),
          mode:
            rect.w === 1 &&
            rect.h === 1 &&
            (e.target as HTMLElement).dataset.mode === "move"
              ? "draw"
              : (e.target as HTMLElement).dataset.mode || "draw",
          r: rect,
        };
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!snap || !d || d.mode !== "draw") return;
        const p = point(e);
        if (Math.abs(p.x - d.x) * width > 3 || Math.abs(p.y - d.y) * height > 3)
          return;
        const img = e.currentTarget.parentElement?.querySelector("img");
        const candidate = img && cornerAt(img, p.x, p.y);
        snap(candidate ?? undefined);
      }}
      onPointerMove={move}
      onLostPointerCapture={() => (drag.current = null)}
    >
      <div
        className={rect.w === 1 && rect.h === 1 ? "box full-box" : "box"}
        data-mode="move"
        style={style(rect)}
      >
        {["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((m) => (
          <i
            key={m}
            data-mode={m}
            style={{
              left: m.includes("w") ? 0 : m.includes("e") ? "100%" : "50%",
              top: m.includes("n") ? 0 : m.includes("s") ? "100%" : "50%",
              cursor: m + "-resize",
            }}
          />
        ))}
      </div>
    </div>
  );
}
