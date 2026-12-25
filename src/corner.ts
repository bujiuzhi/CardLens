import type { Rect } from "./Selection";

// 单击时只分析指针周围的原图像素。先找白牌上的深色或红色笔画，
// 再按八连通边界留少量背景。这里只建议选框，不猜牌点或花色。
export function cornerAt(
  img: HTMLImageElement,
  x: number,
  y: number,
): Rect | undefined {
  const w = img.naturalWidth,
    h = img.naturalHeight;
  const left = Math.max(0, Math.floor(x * w) - 80),
    top = Math.max(0, Math.floor(y * h) - 80);
  const width = Math.min(w - left, 160),
    height = Math.min(h - top, 160);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(img, -left, -top);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const ink = new Uint8Array(width * height);
  let start = -1,
    distance = 100;
  for (let i = 0; i < ink.length; i++) {
    const r = rgba[i * 4],
      g = rgba[i * 4 + 1],
      b = rgba[i * 4 + 2];
    if (
      rgba[i * 4 + 3] < 200 ||
      !(Math.max(r, g, b) < 125 || (r > g + 60 && r > b + 40 && g < 130))
    )
      continue;
    ink[i] = 1;
    const d =
      ((i % width) + left - x * w) ** 2 +
      (Math.floor(i / width) + top - y * h) ** 2;
    if (d < distance) {
      distance = d;
      start = i;
    }
  }
  if (start < 0) return;
  let l = width,
    r = 0,
    t = height,
    b = 0;
  const queue = [start];
  ink[start] = 0;
  for (const pos of queue) {
    const px = pos % width,
      py = Math.floor(pos / width);
    l = Math.min(px, l);
    r = Math.max(px, r);
    t = Math.min(py, t);
    b = Math.max(py, b);
    for (
      let row = Math.max(0, py - 1);
      row <= Math.min(height - 1, py + 1);
      row++
    ) {
      for (
        let col = Math.max(0, px - 1);
        col <= Math.min(width - 1, px + 1);
        col++
      ) {
        const next = row * width + col;
        if (ink[next]) {
          ink[next] = 0;
          queue.push(next);
        }
      }
    }
  }
  if (
    r - l < 3 ||
    b - t < 6 ||
    l < 2 ||
    t < 2 ||
    r >= width - 2 ||
    b >= height - 2
  )
    return;
  return {
    x: (left + l - 2) / w,
    y: (top + t - 2) / h,
    w: (r - l + 5) / w,
    h: (b - t + 5) / h,
  };
}
