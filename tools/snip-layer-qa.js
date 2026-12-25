(async () => {
  for (let i = 0; i < 100 && !document.querySelector(".snip"); i++)
    await new Promise((r) => setTimeout(r, 20));
  const layer = document.querySelector(".snip");
  // 测试窗口为 600 × 360 点，位于主屏左下。其他显示器不参与。
  const box = window.snipBounds?.find(
    (b) =>
      Math.abs(b.w * innerWidth - 600) < 2 &&
      Math.abs(b.h * innerHeight - 360) < 2 &&
      Math.abs(b.x * innerWidth - 40) < 2,
  );
  if (!box) return;
  await new Promise((r) => setTimeout(r, 240));
  const n = await window.__TAURI_INTERNALS__.invoke("overlay_seen", {
    value: null,
  });
  if (!n) {
    if (!(await window.__TAURI_INTERNALS__.invoke("fixture_visible"))) {
      await window.__TAURI_INTERNALS__.invoke("finish", { step: 25 });
      return;
    }
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    return;
  }
  function point(type, x, y) {
    layer.dispatchEvent(
      new PointerEvent(type, {
        clientX: box.x * innerWidth + x,
        clientY: box.y * innerHeight + y,
        button: 0,
        bubbles: true,
      }),
    );
  }
  point("pointerdown", 20, 20);
  if (n === 2) point("pointermove", 400, 300);
  point("pointerup", n === 2 ? 400 : 20, n === 2 ? 300 : 20);
})();
