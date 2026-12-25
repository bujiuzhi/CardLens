import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { style, type Rect } from "./Selection";
import "./snip.css";

type Point = { x: number; y: number };
declare global {
  interface Window {
    snipBounds?: Rect[];
  }
}

function box(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

// 每块显示器各有一层透明窗口。只传归一化坐标，不在前端加载桌面图像。
export function Snip() {
  const targets = window.snipBounds ?? [];
  const origin = useRef<Point | undefined>(undefined);
  const done = useRef(false);
  const [warning, warn] = useState("");
  const [mouse, move] = useState<Point>();
  const [drag, draw] = useState<Rect>();
  const hit = (p: Point) =>
    targets.findIndex(
      (r) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h,
    );
  const region = drag ?? (mouse && targets[hit(mouse)]);
  const point = (e: React.PointerEvent) => ({
    x: Math.max(0, Math.min(1, e.clientX / innerWidth)),
    y: Math.max(0, Math.min(1, e.clientY / innerHeight)),
  });
  function finish(rect: Rect | null, index: number | null = null) {
    if (done.current) return;
    done.current = true;
    invoke("finish_snip", { rect, index }).catch(() => {
      done.current = false;
    });
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const text = drag
    ? Math.round(drag.w * innerWidth * devicePixelRatio) +
      " × " +
      Math.round(drag.h * innerHeight * devicePixelRatio)
    : warning || "单击窗口 · 拖动框选 · Esc 取消";
  return (
    <div
      className="snip"
      role="application"
      aria-label="桌面截图"
      onContextMenu={(e) => {
        e.preventDefault();
        finish(null);
      }}
      onPointerDown={(e) => {
        if (e.button === 2) {
          finish(null);
          return;
        }
        if (e.button !== 0) return;
        warn("");
        if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
        origin.current = point(e);
        move(origin.current);
      }}
      onPointerMove={(e) => {
        const p = point(e);
        move(p);
        if (origin.current) draw(box(origin.current, p));
      }}
      onPointerLeave={() => {
        if (!origin.current) move(undefined);
      }}
      onPointerCancel={() => finish(null)}
      onPointerUp={(e) => {
        if (e.button !== 0 || !origin.current) return;
        const p = point(e),
          r = box(origin.current, p);
        origin.current = undefined;
        draw(undefined);
        if (r.w * innerWidth < 5 && r.h * innerHeight < 5) {
          const index = hit(p);
          if (index >= 0) finish(targets[index], index);
          else warn("未选中窗口，请拖动框选");
        } else if (
          r.w * innerWidth * devicePixelRatio >= 120 &&
          r.h * innerHeight * devicePixelRatio >= 90
        )
          finish(r);
        else warn("选区太小，请重新拖动");
      }}
    >
      {region && <div className="snip-box" style={style(region)} />}
      <div
        className="snip-tip"
        style={
          mouse
            ? {
                left: Math.max(
                  8,
                  Math.min(
                    innerWidth - (drag ? 145 : 270),
                    mouse.x * innerWidth + 16,
                  ),
                ),
                top:
                  mouse.y * innerHeight > innerHeight - 62
                    ? mouse.y * innerHeight - 50
                    : mouse.y * innerHeight + 16,
              }
            : undefined
        }
      >
        {text}
      </div>
    </div>
  );
}
