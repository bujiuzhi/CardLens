// 仅注入临时验收应用，在真实 WebView 中操作更新面板。
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const report = (message, done = false) =>
    invoke("qa_report", { message, done });
  const button = (name) =>
    [...document.querySelectorAll("button")].find(
      (b) =>
        (b.textContent === name || b.getAttribute("aria-label") === name) &&
        !b.disabled,
    );
  async function until(test) {
    for (let n = 0; n < 300; n++) {
      if (test()) return;
      await wait(100);
    }
    throw Error(
      document.querySelector(".update-dialog")?.innerText || "等待应用超时",
    );
  }
  try {
    await until(() => document.querySelector(".updates"));
    const { current, result } = await invoke("check_update");
    const old = current === "0.1.0";
    let fixture = await invoke("qa_profile");
    let frame;
    if (!fixture) {
      const canvas = document.createElement("canvas");
      canvas.width = 32;
      canvas.height = 32;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 32, 32);
      ctx.fillStyle = "black";
      ctx.fillRect(9, 7, 10, 20);
      const rect = { x: 0, y: 0, w: 1, h: 1 };
      fixture = {
        name: "升级样本",
        size: [160, 120],
        rect,
        regions: Array(5).fill(rect),
        templates: [{ label: "A", scope: "hand", url: canvas.toDataURL() }],
      };
      const tile = ctx.getImageData(0, 0, 32, 32);
      canvas.width = 160;
      canvas.height = 120;
      ctx.putImageData(tile, 32, 32);
      frame = canvas.toDataURL();
    } else frame = await invoke("qa_frame");
    if (old) {
      if (result.state !== "available") throw Error("未发现测试版本");
      await invoke("save_profile", { profile: fixture });
      localStorage.setItem("pause-key", "L");
      await until(() => button("有新版本"));
      button("有新版本").click();
      document.querySelector(".update-dialog input").click();
    } else if (current !== "0.2.0" || result.state !== "current")
      throw Error("重启版本不正确");
    const names = await invoke("profiles");
    if (
      names.length !== 1 ||
      localStorage.getItem("pause-key") !== "L" ||
      localStorage.getItem("cardlens.autoUpdate") !== "off"
    )
      throw Error("设置丢失");
    const profile = await invoke("load_profile", { name: names[0] });
    const hits = await invoke("recognize", {
      url: frame,
      regions: profile.regions,
      templates: profile.templates,
    });
    const state = JSON.stringify({
      count: profile.templates.length,
      hits: hits.map((h) => [h.label, h.region]),
    });
    if (!hits.length) throw Error("升级样本未匹配");
    await report(current + " " + state, !old);
    if (!old) return;
    await until(() => button("立即更新"));
    await wait(1800);
    button("立即更新").click();
    await until(() => button("重试更新"));
    if (
      !document
        .querySelector(".update-dialog [role=status]")
        .innerText.includes("签名或版本校验失败")
    )
      throw Error(document.querySelector(".update-dialog").innerText);
    await report("拒绝损坏包");
    button("重试更新").click();
    await until(() => document.querySelector(".update-dialog progress"));
    await until(() => button("重试更新"));
    throw Error(document.querySelector(".update-dialog").innerText);
  } catch (e) {
    await report("失败 " + String(e), true);
  }
})();
