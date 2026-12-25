import { invoke } from "@tauri-apps/api/core";
import type { Rect } from "./Selection";
export type Frame = { url: string; width: number; height: number };
export type Hit = { rect: Rect; label: string; region: number; score: number };
export type Template = {
  url: string;
  label: string;
  scope?: "any" | "hand" | "play";
};
export const names = [
  "本家手牌",
  "本家出牌",
  "左家出牌",
  "对家出牌",
  "右家出牌",
];
export const layout: Rect[] = [
  { x: 0.04, y: 0.69, w: 0.92, h: 0.24 },
  { x: 0.32, y: 0.5, w: 0.36, h: 0.17 },
  { x: 0.1, y: 0.28, w: 0.21, h: 0.3 },
  { x: 0.32, y: 0.18, w: 0.36, h: 0.22 },
  { x: 0.69, y: 0.28, w: 0.21, h: 0.3 },
];
export async function load(url: string) {
  const img = new Image();
  img.src = url;
  await img.decode();
  if (
    img.width > 8192 ||
    img.height > 8192 ||
    img.width * img.height > 24000000
  )
    throw Error("图片过大，请先裁剪");
  return img;
}
export async function crop(frame: Frame, r: Rect) {
  const img = await load(frame.url);
  const x = Math.round(r.x * img.width),
    y = Math.round(r.y * img.height);
  const canvas = document.createElement("canvas");
  const width = (canvas.width = Math.round((r.x + r.w) * img.width) - x);
  const height = (canvas.height = Math.round((r.y + r.h) * img.height) - y);
  canvas.getContext("2d")!.drawImage(img, -x, -y);
  return { url: canvas.toDataURL(), width, height };
}
export async function snapshot(source: string, rect?: Rect, size?: number[]) {
  const url = await invoke<string>("snapshot", {
    source,
    crop: rect ?? null,
    size: size ?? null,
  });
  const { width, height } = await load(url);
  return { url, width, height };
}
export async function read(files: FileList) {
  if (files.length > 30) throw Error("一次最多导入 30 帧");
  const result: Frame[] = [];
  let total = 0;
  for (const file of Array.from(files).sort((a, b) =>
    a.name.localeCompare(b.name, "zh", { numeric: true }),
  )) {
    if (
      !["image/png", "image/jpeg"].includes(file.type) ||
      file.size > 16000000
    )
      throw Error("请使用 16 MB 以内的 PNG 或 JPEG");
    const url = URL.createObjectURL(file);
    try {
      const img = await load(url);
      total += img.width * img.height;
      if (total > 80000000) throw Error("序列过大，请减少帧数");
      if (
        result.length &&
        (img.width !== result[0].width || img.height !== result[0].height)
      )
        throw Error("请使用尺寸一致的连续截图");
      result.push(
        await crop(
          { url, width: img.width, height: img.height },
          { x: 0, y: 0, w: 1, h: 1 },
        ),
      );
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return result;
}
export const recognize = (
  url: string,
  regions: Rect[],
  templates: Template[],
) => invoke<Hit[]>("recognize", { url, regions, templates });
