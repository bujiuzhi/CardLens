// 仅在隔离验收应用中使用，选区限制在 Swift 测试窗口内，不保存图像。
(async () => {
  const { invoke } = window.__TAURI_INTERNALS__;
  let step = 20;
  try {
    for (let i = 0; i < 120 && !document.querySelector("main"); i++)
      await new Promise((r) => setTimeout(r, 25));
    const cancel = await invoke("pick_desktop");
    if (cancel !== null) throw Error();
    step = 21;
    await invoke("overlay_seen", { value: 1 });
    const shot = await invoke("pick_desktop");
    if (!shot) {
      step = 24;
      throw Error();
    }
    if (!shot.source.key.startsWith("w-" + window.fixturePid + "-"))
      throw Error();
    step = 22;
    await invoke("overlay_seen", { value: 2 });
    const area = await invoke("pick_desktop");
    if (
      area?.source.key !== shot.source.key ||
      Math.abs(area.rect.w * 600 - 380) > 1 ||
      Math.abs(area.rect.h * 360 - 280) > 1 ||
      Math.abs(area.rect.x * 600 - 20) > 1 ||
      Math.abs(area.rect.y * 360 - 20) > 1
    )
      throw Error();
    step = 23;
    const img = new Image();
    img.src = area.url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const [r, g, b] = ctx.getImageData(6, 6, 1, 1).data;
    if (
      g <= r ||
      b <= r ||
      Math.abs(img.width - area.rect.w * area.size[0]) > 1
    )
      throw Error();
    step = 5;
  } finally {
    await invoke("finish", { step });
  }
})();
