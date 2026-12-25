// 仅由桌面验收示例在临时目录执行。原配置只读，修改对象始终是新建副本。
(async () => {
  const { invoke } = window.__TAURI_INTERNALS__;
  let step = 20;
  const info = () => invoke("storage_info");
  const names = () => invoke("profiles");
  const load = (name) => invoke("load_profile", { name });
  function check(ok) {
    if (!ok) throw Error();
  }
  const wait = async (fn) => {
    for (let i = 0; i < 100; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw Error();
  };
  try {
    const initial = await names();
    check(initial.length);
    const profile = await load(initial[0]);
    const before = await info();
    check(before.pending === 0 && !before.items.some((i) => i.problem));
    step = 21;
    const name = "验收副本" + Date.now();
    await invoke("save_profile", { profile: { ...profile, name } });
    const item = (await info()).items[0];
    check(
      item.name === name &&
        item.bytes > 0 &&
        item.count === profile.templates.length,
    );
    const mutate = (action, current = name) =>
      invoke("change_profile", { id: item.id, name: current, action });
    await mutate({ rename: name + "改" });
    const renamed = name + "改";
    check((await load(renamed)).name === renamed);
    await mutate("trash", renamed);
    check(!(await names()).includes(renamed));
    check(
      (await invoke("profiles", { size: profile.size })).includes(initial[0]),
    );
    check(!(await invoke("profiles", { size: [1, 1] })).length);
    step = 22;
    await mutate("restore", renamed);
    check(
      JSON.stringify((await load(renamed)).templates) ===
        JSON.stringify(profile.templates),
    );
    // 走真实 WebView 的管理入口、确认和回收站。
    const button = (text) =>
      [...document.querySelectorAll("button")].find((b) =>
        b.textContent.startsWith(text),
      );
    await wait(() => button("设置"));
    button("设置").click();
    await wait(() => button("管理配置"));
    button("管理配置").click();
    const row = () =>
      [...document.querySelectorAll(".manager .storage-row")].find(
        (el) => el.querySelector("strong").textContent === renamed,
      );
    const click = async (text) => {
      const target = () =>
        [...row().querySelectorAll("button")].find(
          (b) => b.textContent === text,
        );
      await wait(() => row() && target() && !target().disabled);
      target().click();
    };
    await click("移入回收站");
    await wait(() => button("确认移入"));
    button("确认移入").click();
    await wait(() => button("回收站") && !button("回收站").disabled && !row());
    step = 23;
    button("回收站").click();
    await click("永久删除");
    await wait(() => button("确认永久删除"));
    button("确认永久删除").click();
    await wait(() => button("回收站") && !button("回收站").disabled && !row());
    step = 24;
    const after = await info();
    check(
      after.pending === 0 &&
        JSON.stringify(after.items) === JSON.stringify(before.items),
    );
    check(JSON.stringify(await names()) === JSON.stringify(initial));
    check(JSON.stringify(await load(initial[0])) === JSON.stringify(profile));
    step = 5;
  } finally {
    await invoke("finish", { step });
  }
})();
