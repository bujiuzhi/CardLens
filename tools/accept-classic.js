// 只操作隔离的牌镜 WebView，不向游戏发送输入，也不保存截图。
(async () => {
  const { invoke } = window.__TAURI_INTERNALS__;
  let step = 0;
  const wait = async (fn) => {
    for (let i = 0; i < 180; i++) {
      const result = fn();
      if (result) return result;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error();
  };
  const click = async (name) =>
    (
      await wait(() =>
        [...document.querySelectorAll("button:enabled")].find(
          (b) =>
            b.textContent.trim() === name ||
            b.getAttribute("aria-label") === name,
        ),
      )
    ).click();
  try {
    if ((await invoke("profiles")).length) throw Error();
    step = 1;
    await click("选择窗口");
    step = 2;
    await click("掼蛋");
    step = 3;
    await wait(
      () =>
        document.querySelector(".hit,.match-note") ||
        document.body.innerText.includes("对照原图"),
    );
    if (!document.querySelector(".match-note")) {
      await click("设置");
      await click("高级识别");
    }
    await wait(() => document.querySelector(".match-note"));
    step = 4;
    const rows = [...document.querySelectorAll("aside .row span")].map(
      (s) => s.textContent,
    );
    await invoke("classic_report", { rows });
    if (
      rows.length === 5 &&
      document.querySelector(".hit") &&
      document.body.innerText.includes("免标注识别") &&
      !(await invoke("profiles")).length
    )
      step = 5;
  } finally {
    await invoke("finish", { step });
  }
})();
