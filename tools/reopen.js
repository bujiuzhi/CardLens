// 第二次启动只读取隔离的验收数据库，检查本局记录没有跨进程延续。
(async () => {
  const { invoke } = window.__TAURI_INTERNALS__;
  let step = 9;
  try {
    const names = await invoke("profiles");
    if (names.length !== 1 || names[0] !== "原生验收") throw Error();
    const profile = await invoke("load_profile", { name: names[0] });
    if (
      profile.regions.length !== 5 ||
      profile.templates.length !== 2 ||
      profile.templates[0].label !== "♥A" ||
      profile.templates[1].label !== "♦A"
    )
      throw Error();
    const full = { x: 0, y: 0, w: 1, h: 1 };
    const matches = await invoke("recognize", {
      url: profile.templates[0].url,
      regions: Array(5).fill(full),
      templates: profile.templates,
    });
    if (
      matches.length !== 1 ||
      matches[0].score !== 100 ||
      (await invoke("table_state")).game !== null
    )
      throw Error();
    // 用窗口列表的真实入口重连模拟牌桌。该样本只有出牌，不能带成手牌。
    if (window.fixturePid) {
      step = 11;
      const wait = async (fn) => {
        for (let i = 0; i < 100; i++) {
          if (fn()) return;
          await new Promise((r) => setTimeout(r, 40));
        }
        throw Error();
      };
      const byText = (text) =>
        [...document.querySelectorAll("button")].find(
          (b) => b.textContent.trim() === text,
        );
      const quick = "选择窗口";
      await wait(() => byText(quick) && !byText(quick).disabled);
      const y = document
        .querySelector(".stock-blocks")
        .getBoundingClientRect().top;
      byText(quick).click();
      await wait(() => byText("CardLens Sample"));
      if (
        document.querySelector(
          ".source-menu input,.source-menu .profile-choices,.working",
        ) ||
        document.querySelector(".stock-blocks").getBoundingClientRect().top !==
          y
      )
        throw Error();
      byText(quick).click();
      await wait(() => !document.querySelector(".source-menu"));
      byText("设置").click();
      await wait(() => document.querySelector(".advanced-link"));
      document.querySelector(".advanced-link").click();
      const saved = () =>
        [...document.querySelectorAll(".source-hub .row")].find((b) =>
          b.textContent.startsWith(names[0]),
        );
      await wait(saved);
      saved().click();
      step = 12;
      await wait(
        () => byText("CardLens Sample") && !byText("CardLens Sample").disabled,
      );
      byText("CardLens Sample").click();
      step = 13;
      await wait(() => document.querySelectorAll(".hit").length === 2);
      if (
        [...document.querySelectorAll(".hit")]
          .map((el) => el.textContent)
          .join(" ") !== "♥A ♦A"
      )
        throw Error();
      // 原生验收加载生产构建，校准和模板可用，调试入口不得显示。
      if (
        ["导入截图", "采集序列", "回放", "测试识别"].some(byText) ||
        document.querySelector('input[type="file"],.transport') ||
        document.querySelector("header nav [aria-current]")?.textContent !==
          "设置"
      )
        throw Error();
      step = 14;
      await wait(() => byText("重新框选") && !byText("重新框选").disabled);
      byText("重新框选").click();
      await wait(
        () => document.querySelector(".selector") && !byText("取消").disabled,
      );
      byText("取消").click();
      await wait(() => document.querySelectorAll(".hit").length === 2);
      step = 15;
      byText("核对开局 →").click();
      await wait(() => byText("对照原图"));
      byText("对照原图").click();
      await wait(() => document.querySelector(".hand-proof[open]"));
      if (
        document.querySelector(".hand-proof rect") ||
        (await invoke("table_state")).game !== null
      )
        throw Error();
    }
    step = 5;
  } finally {
    await invoke("finish", { step });
  }
})();
