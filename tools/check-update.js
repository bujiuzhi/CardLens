// 验证实际启动时的自动请求。只读状态，避免掩盖未启动检查的问题。
(async () => {
  const status = () =>
    document.querySelector(".update-dialog [role=status]")?.textContent;
  for (let i = 0; i < 200; i++) {
    const message = status();
    if (message && message !== "正在检查更新…" && message !== "尚未检查更新") {
      const success = /^(暂无正式发行版|已是最新版本|发现新版本 v)/.test(
        message,
      );
      await window.__TAURI_INTERNALS__.invoke("finish", {
        step: success ? 5 : 3,
      });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await window.__TAURI_INTERNALS__.invoke("finish", { step: 0 });
})();
