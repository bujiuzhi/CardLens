import { useRef, useState } from "react";
import type { Frame, Hit } from "./frame";
import type { Rect } from "./Selection";

// 复用识别时那一帧。核对期间不再抓屏，以免新画面和旧结果错位。
export function HandPreview({
  frame,
  region,
  hits,
}: {
  frame: Frame;
  region: Rect;
  hits: Hit[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [marks, toggle] = useState(true);
  const [zoom, scale] = useState(false);
  const hand = hits.filter((h) => h.region === 0);
  const { width: w, height: h } = frame;
  return (
    <>
      <button onClick={() => dialog.current?.showModal()}>对照原图</button>
      <dialog className="hand-proof" ref={dialog} aria-label="对照手牌原图">
        <div className="section-head">
          <h3>本家手牌 · 匹配 {hand.length} 张</h3>
          <div className="bar">
            <button aria-pressed={marks} onClick={() => toggle(!marks)}>
              标记
            </button>
            <button aria-pressed={zoom} onClick={() => scale(!zoom)}>
              2×
            </button>
            <button onClick={() => dialog.current?.close()}>关闭</button>
          </div>
        </div>
        <div className="proof-image">
          <svg
            role="img"
            aria-label="识别时的手牌区域"
            width={zoom ? "200%" : "100%"}
            viewBox={[
              region.x * w,
              region.y * h,
              region.w * w,
              region.h * h,
            ].join(" ")}
          >
            <image href={frame.url} width={w} height={h} />
            {marks &&
              hand.map(({ rect: r, label }, i) => (
                <rect
                  key={i}
                  x={r.x * w}
                  y={r.y * h}
                  width={r.w * w}
                  height={r.h * h}
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                  stroke="#ffb600"
                  strokeWidth="2"
                >
                  <title>{label}</title>
                </rect>
              ))}
          </svg>
        </div>
        <p>
          黄色框表示原始匹配。
          {hand.map((h) => h.label).join(" ") || "未匹配到手牌"}
        </p>
        <small>手动修改不会改变原图。关闭后可补录或减牌。</small>
      </dialog>
    </>
  );
}
