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
    step = 5;
  } finally {
    await invoke("finish", { step });
  }
})();
