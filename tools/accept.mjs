import { chromium } from "playwright";
import { createServer } from "vite";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";
const server = await createServer({
  optimizeDeps: { include: ["@tauri-apps/api/core", "@tauri-apps/api/event"] },
  server: { host: "127.0.0.1", port: 0, strictPort: false },
});
await server.listen();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 560, height: 780 } });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // 只替换 IPC 传输，测试输入从画布生成，结果由 Rust 返回。
  await page.exposeFunction("matchPixels", (args) => {
    const run = spawnSync("src-tauri/target/debug/examples/match", [], {
      input: JSON.stringify(args),
      encoding: "utf8",
    });
    if (run.status) throw Error(run.stderr);
    const reply = JSON.parse(run.stdout);
    if (reply.Err) throw Error(reply.Err);
    return reply.Ok;
  });
  // 固定返回值验证更新交互，真实 GitHub 请求由 Rust 的联网测试覆盖。
  let checks = 0,
    opened = 0;
  let reply = { state: "empty" };
  await page.exposeFunction("checkUpdate", () => {
    checks++;
    if (!reply) throw Error("offline");
    return { current: "0.1.0", result: reply, notes: "保留游戏配置和识别模板" };
  });
  await page.exposeFunction("openRelease", () => {
    opened++;
  });
  await page.addInitScript(() => {
    const actions = [];
    // 界面测试使用模拟配置，实际文件的读写与保护由原生验收覆盖。
    const item = {
      id: 1,
      name: "经典场 · 测试",
      removed: false,
      count: 82,
      bytes: 385120,
      problem: false,
    };
    let table = { revision: 0, game: null };
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd, args) => {
        if (cmd === "preview_table") {
          const host = window.__TAURI_INTERNALS__;
          const url = await host.invoke("snapshot", args);
          const hits = await host.invoke("recognize", {
            url,
            regions: args.regions,
            templates: [],
          });
          return [url, hits, await host.invoke("round_hint", { url })];
        }
        if (cmd === "round_hint") return null;
        if (cmd === "table_state") return table;
        if (cmd === "profiles") return [];
        if (cmd === "storage_info")
          return { database: 20480, backups: 16384, items: [item], pending: 0 };
        if (cmd === "change_profile") {
          if (args.action.rename) item.name = args.action.rename;
          else if (args.action === "trash") item.removed = true;
          else if (args.action === "restore") item.removed = false;
          else throw Error("不应永久删除");
          return;
        }
        if (cmd === "plugin:event|listen" || cmd === "counter") return;
        if (cmd === "table_action") {
          table = await window.matchPixels({
            actions: [...actions, args.action],
          });
          actions.push(args.action);
          return table;
        }
        if (cmd === "check_update") return window.checkUpdate();
        if (cmd === "open_release") return window.openRelease();
        if (cmd === "recognize") return window.matchPixels(args);
        throw Error(cmd);
      },
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  mkdirSync("artifacts", { recursive: true });
  await page.locator(".setup-panel").waitFor();
  // 未连接、实时预览和手动编辑共用底栏。窗口变矮时只允许中部内容滚动。
  const checkFit = async () =>
    page.locator(".setup-panel").evaluate((panel) => {
      const box = (s) => panel.querySelector(s).getBoundingClientRect();
      const content = panel.querySelector(".setup-content");
      const bottom = box(".setup-foot").bottom;
      return {
        gap: innerHeight - bottom,
        visible:
          box(".stock-blocks table").bottom <= box(".setup-content").bottom + 1,
        scroll: content.scrollHeight > content.clientHeight + 1,
        fits:
          content.scrollWidth <= content.clientWidth &&
          document.body.scrollHeight <= innerHeight,
      };
    });
  const stock = page.locator(".stock-total td");
  const deck = ["2", "2", ...Array(13).fill("8")];
  const suitCell = (suit, rank) =>
    page
      .locator(".stock-blocks tbody tr")
      .nth(suit + 1)
      .locator("td")
      .nth(rank);
  assert.deepEqual(await stock.allTextContents(), deck);
  for (let suit = 0; suit < 4; suit++) {
    assert.equal(await suitCell(suit, 3).textContent(), "2");
  }
  const initialFit = await checkFit();
  assert.deepEqual(initialFit, {
    gap: 8,
    visible: true,
    scroll: false,
    fits: true,
  });
  await page.screenshot({ path: "artifacts/竖窗开局.png" });
  await page.screenshot({ path: "artifacts/开局.png" });
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const minus = { button: "right" };
  await suitCell(1, 4).click();
  assert.equal(await suitCell(1, 4).textContent(), "2");
  await suitCell(1, 4).click(minus);
  assert.equal(await page.locator("dialog[open]").count(), 0);
  assert.equal(await stock.nth(4).textContent(), "7");
  assert.equal(await suitCell(1, 4).textContent(), "1");
  await page.screenshot({ path: "artifacts/余牌微调.png" });
  await suitCell(1, 4).click();
  await stock.nth(4).click(minus);
  assert.equal(await stock.nth(4).textContent(), "7");
  await stock.nth(4).click();
  assert.equal(await suitCell(1, 4).textContent(), "2");
  await btn("微调大王").press("Backspace");
  assert.equal(await stock.first().textContent(), "1");
  await btn("微调大王").click();
  assert.deepEqual(await stock.allTextContents(), deck);
  // 录入和核对不挤压主表，取消恢复焦点，缩放窗口保留草稿。
  const geometry = () =>
    page
      .locator(".stock-blocks, .hand-heading, .setup-foot")
      .evaluateAll((nodes) =>
        nodes.map((el) => el.getBoundingClientRect().toJSON()),
      );
  const initialGeometry = await geometry();
  await btn("手动录入").click();
  assert.deepEqual(await geometry(), initialGeometry);
  await btn("添加♠10").click();
  await btn("添加♠10").click();
  await btn("添加♥K").click();
  await btn("添加♦Q").click();
  await btn("添加♣A").click();
  for (const [width, height] of [
    [560, 780],
    [460, 480],
    [760, 600],
    [900, 720],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: width === 460 ? "dark" : "light" });
    await page.getByText("5 / 27 张", { exact: true }).waitFor();
    await page.waitForTimeout(160);
    const editor = page.locator(".hand-editor");
    assert(
      await editor.evaluate((el) => {
        const keys = el.querySelector(".hand-keys");
        const rect = el.getBoundingClientRect();
        return (
          rect.y >= 0 &&
          rect.bottom <= innerHeight &&
          el.scrollHeight <= el.clientHeight + 1 &&
          keys.scrollWidth <= keys.clientWidth &&
          [...el.querySelectorAll(".face-row button")].every(
            (b) => b.offsetWidth >= 32 && b.offsetHeight >= 32,
          )
        );
      }),
    );
    await page.screenshot({ path: "artifacts/手牌录入-" + width + ".png" });
    const done = await btn("完成").boundingBox();
    await btn("添加大王").focus();
    assert.deepEqual(await btn("完成").boundingBox(), done);
    await btn("添加♠2").focus();
    await page.keyboard.press("ArrowDown");
    assert(
      await btn(width < 760 ? "添加♠8" : "添加♥2").evaluate(
        (el) => el === document.activeElement,
      ),
    );
  }
  await page.keyboard.press("Escape");
  assert(await btn("手动录入").evaluate((el) => el === document.activeElement));
  await page.setViewportSize({ width: 560, height: 780 });
  assert.deepEqual(await geometry(), initialGeometry);
  assert.deepEqual(await stock.allTextContents(), deck);
  // 普通操作不画边框，画布区域与键盘焦点保留独立轮廓。
  const checkButtons = async (target) => {
    assert.deepEqual(
      await target
        .locator("button:visible:not(.region)")
        .evaluateAll((items) =>
          items
            .filter((b) =>
              ["Top", "Right", "Bottom", "Left"].some(
                (side) =>
                  parseFloat(getComputedStyle(b)["border" + side + "Width"]) >
                  0,
              ),
            )
            .map((b) => b.textContent),
        ),
      [],
    );
  };
  const nav = page.getByRole("navigation", { name: "主导航" });
  const headerBounds = () =>
    page.locator("header nav button, header .updates").evaluateAll((nodes) =>
      nodes.map((n) => {
        const { x, y, width, height } = n.getBoundingClientRect();
        return [x, y, width, height];
      }),
    );
  const fixedHeader = await headerBounds();
  assert.equal(fixedHeader.length, 3);
  const checkNav = async (name, expected = fixedHeader) => {
    assert.deepEqual(await nav.locator("button").allTextContents(), [
      "记牌",
      "设置",
    ]);
    assert.equal(
      await nav.locator('[aria-current="page"]').textContent(),
      name,
    );
    assert.deepEqual(await headerBounds(), expected);
    const slider = nav.locator(".nav-slider");
    assert.equal(await slider.count(), 1);
    assert(
      await slider.evaluate(async (el) => {
        await Promise.all(el.getAnimations().map((a) => a.finished));
        const r = el.getBoundingClientRect();
        const active = el.parentElement
          .querySelector('[aria-current="page"]')
          .getBoundingClientRect();
        return (
          getComputedStyle(el).backgroundColor !== "rgba(0, 0, 0, 0)" &&
          [...el.parentElement.querySelectorAll("button")].every(
            (b) => getComputedStyle(b).backgroundColor === "rgba(0, 0, 0, 0)",
          ) &&
          ["x", "y", "width", "height"].every(
            (k) => Math.abs(r[k] - active[k]) < 1,
          )
        );
      }),
      "唯一滑块应与当前页完整对齐",
    );
  };
  await checkNav("记牌");
  // 记录点击后的实际插值位置，快速反向切换时也不能新增滑块。
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await nav.evaluate((el) => {
    window.navFrames = [];
    const slider = el.querySelector(".nav-slider");
    slider.addEventListener(
      "transitionrun",
      (e) => {
        if (e.propertyName !== "transform") return;
        function sample() {
          window.navFrames.push(slider.getBoundingClientRect().x);
          if (slider.getAnimations().length) requestAnimationFrame(sample);
        }
        sample();
      },
      { once: true },
    );
  });
  await btn("设置").click();
  await checkNav("设置");
  assert(
    await page.evaluate(
      ([a, b]) => window.navFrames.some((x) => x > a && x < b),
      [fixedHeader[0][0], fixedHeader[1][0]],
    ),
  );
  await btn("记牌").click();
  await btn("设置").click();
  await checkNav("设置");
  const center = (i) => [
    fixedHeader[i][0] + fixedHeader[i][2] / 2,
    fixedHeader[i][1] + 16,
  ];
  await page.mouse.move(...center(1));
  await page.mouse.down();
  await page.mouse.move(...center(0), { steps: 5 });
  assert.equal(
    await nav.locator('[aria-current="page"]').textContent(),
    "设置",
  );
  assert(
    (await nav.locator(".nav-slider").boundingBox()).x < fixedHeader[1][0],
  );
  await page.mouse.up();
  await checkNav("记牌");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await btn("设置").click();
  assert.equal(
    await nav
      .locator(".nav-slider")
      .evaluate((el) => el.getAnimations().length),
    0,
  );
  await checkNav("设置");
  await btn("高级识别").click();
  await checkNav("设置");
  await btn("导入截图").waitFor();
  await page.screenshot({ path: "artifacts/高级识别.png" });
  await btn("返回设置").click();
  await checkNav("设置");
  await btn("高级识别").waitFor();
  await btn("记牌").click();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  console.log("滑块移动、快速反向切页、拖动松手和减少动态效果通过");
  for (const width of [460, 560, 900]) {
    await page.setViewportSize({ width, height: 780 });
    const rects = await headerBounds();
    assert(
      rects.every(
        ([x, y, w, h]) => x >= 0 && x + w <= width && h >= 32 && y >= 0,
      ),
    );
    for (const name of ["设置", "记牌"]) {
      await btn(name).click();
      await checkNav(name, rects);
      if (width === 460)
        await page.screenshot({ path: "artifacts/主导航-" + name + ".png" });
    }
  }
  await page.setViewportSize({ width: 560, height: 780 });
  await checkButtons(page);
  await btn("版本更新").click();
  await page.getByText("暂无正式发行版").waitFor();
  assert.equal(checks, 1);
  reply = { state: "current" };
  await btn("检查更新").click();
  await page.getByText("已是最新版本").waitFor();
  reply = null;
  await btn("检查更新").click();
  await page.getByText("检查失败，请稍后重试。").waitFor();
  assert(await btn("查看发行页 ↗").isVisible());
  assert.equal(await btn("立即更新").count(), 0);
  reply = { state: "available", version: "0.2.0" };
  await btn("检查更新").click();
  await page.getByText("发现新版本 v0.2.0").waitFor();
  assert.equal(opened, 0);
  await page.getByText("保留游戏配置和识别模板", { exact: true }).waitFor();
  await btn("稍后更新").click();
  await btn("有新版本").click();
  assert(await btn("立即更新").isEnabled());
  await btn("查看发行页 ↗").click();
  await page.getByLabel("自动检查更新").uncheck();
  await page.keyboard.press("Escape");
  await btn("有新版本").waitFor();
  await checkNav("记牌");
  assert.equal(await btn("有新版本").getAttribute("data-available"), "true");
  assert.equal(opened, 1);
  await page.reload();
  await btn("设置").click();
  await btn("版本更新").click();
  await page.getByText("尚未检查更新").waitFor();
  assert.equal(checks, 4);
  await page.getByLabel("自动检查更新").check();
  await page.getByText("发现新版本 v0.2.0").waitFor();
  await page.keyboard.press("Escape");
  console.log("模拟更新状态、手动重试、关闭后重启、重新启用、发行页入口通过");
  await btn("记牌").click();
  const sequence = await page.evaluate(() =>
    [2, 0, 1, 3].map((count) => {
      const c = document.createElement("canvas");
      c.width = 600;
      c.height = 360;
      const g = c.getContext("2d");
      g.fillStyle = "#125450";
      g.fillRect(0, 0, 600, 360);
      g.font = "bold 24px Georgia";
      for (let i = 0; i < count; i++) {
        const x = 100 + i * 26;
        g.fillStyle = "#fff";
        g.fillRect(x, 260, 65, 85);
        g.fillStyle = "#c02020";
        g.fillText("A", x + 3, 284);
        g.fillText("♦", x + 5, 306);
      }
      return c.toDataURL().split(",")[1];
    }),
  );
  await page.locator("input[type=file]").setInputFiles(
    sequence.map((s, i) => ({
      name: i + ".png",
      mimeType: "image/png",
      buffer: Buffer.from(s, "base64"),
    })),
  );
  await btn("确认").click();
  const region = page.locator(".region").first();
  assert(
    await region.evaluate(
      (el) => parseFloat(getComputedStyle(el).borderWidth) > 0,
    ),
  );
  const original = await region.getAttribute("style");
  await region.click();
  await btn("有新版本").click();
  await page.keyboard.press("Escape");
  await page.locator(".selector").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  assert.equal(await region.getAttribute("style"), original);
  await region.click();
  await page.locator(".selector").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  assert.notEqual(await region.getAttribute("style"), original);
  await btn("＋ 标注牌角").click();
  const box = await page.locator(".selector").boundingBox();
  const move = (x, y) =>
    page.mouse.move(
      box.x + (x * box.width) / 600,
      box.y + (y * box.height) / 360,
    );
  await move(102, 264);
  await page.mouse.down();
  await move(123, 286);
  await page.mouse.up();
  await btn("确认").click();
  await page.locator(".hit").nth(1).waitFor();
  await btn("测试识别").click();
  await page.locator(".hit").nth(1).waitFor();
  assert.equal(await page.locator(".hit").count(), 2);
  await btn("回放").click();
  await page.getByText("4 / 4").waitFor();
  await btn("回放").waitFor();
  for (const i of [3, 2, 1, 0]) {
    assert.deepEqual(
      await page.locator(".hit").allTextContents(),
      Array([2, 0, 1, 3][i]).fill("A"),
    );
    if (i) {
      await page.locator("input[type=range]").focus();
      await page.keyboard.press("ArrowLeft");
    }
  }
  // 同一牌角同时有旧点数模板和新花色模板，只带入一张方块 A。
  await btn("＋ 标注牌角").click();
  await move(102, 264);
  await page.mouse.down();
  await move(123, 309);
  await page.mouse.up();
  await btn("方块").click();
  await btn("确认").click();
  await btn("测试识别").click();
  await page.locator(".hit").filter({ hasText: "♦A" }).first().waitFor();
  assert.deepEqual(await page.locator(".hit").allTextContents(), ["♦A", "♦A"]);
  mkdirSync("artifacts", { recursive: true });
  await page.screenshot({ path: "artifacts/模拟识别.png" });
  await page.locator("input[type=file]").setInputFiles({
    name: "new.png",
    mimeType: "image/png",
    buffer: Buffer.from(sequence[2], "base64"),
  });
  assert(await btn("确认").isDisabled());
  await page.getByLabel(/沿用区域与模板/).check();
  await btn("确认").click();
  await page.locator(".hit").waitFor();
  await btn("测试识别").click();
  await page.locator(".hit").waitFor();
  assert.equal(await page.locator(".hit").count(), 1);
  await page.setViewportSize({ width: 480, height: 560 });
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 460, height: 480 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await btn("有新版本").click();
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await checkButtons(page);
  await page.screenshot({ path: "artifacts/版本更新模拟.png" });
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 900, height: 600 });
  await page.emulateMedia({ colorScheme: "light" });
  await btn("核对开局 →").click();
  await btn("对照原图").click();
  const preview = page.getByRole("dialog", { name: "对照手牌原图" });
  await preview.getByText("本家手牌 · 匹配 1 张").waitFor();
  assert.equal(await preview.locator("rect").count(), 1);
  await preview.getByRole("button", { name: "标记" }).click();
  assert.equal(await preview.locator("rect").count(), 0);
  await page.keyboard.press("Escape");
  await page.getByText("本家手牌　1 / 27").waitFor();
  await btn("核对手牌").click();
  await page.locator(".hand-review").getByText("♦A", { exact: true }).waitFor();
  await btn("添加♠A").click();
  await btn("添加♠A").click({ button: "right" });
  await page.getByText("本家手牌　1 / 27").waitFor();
  await btn("添加♥K").click();
  await btn("减牌").click();
  await btn("减少♥K").click();
  await btn("退出减牌").click();
  await btn("完成").click();
  await btn("设置").click();
  await btn("管理配置").waitFor();
  await page.getByText(/1 套配置 · 82 个模板/).waitFor();
  await page.screenshot({ path: "artifacts/本机存储.png" });
  await btn("管理配置").click();
  await btn("重命名").click();
  await page.getByLabel("新配置名").fill("手动测试 · 备用配置");
  await btn("保存名称").click();
  await page.getByText("手动测试 · 备用配置", { exact: true }).waitFor();
  await btn("移入回收站").click();
  await page.keyboard.press("Escape");
  await btn("移入回收站").click();
  await btn("确认移入").click();
  await btn("回收站 · 1").click();
  await btn("永久删除").click();
  await btn("取消").click();
  await btn("恢复").click();
  await btn("已保存 · 1").click();
  await page.setViewportSize({ width: 460, height: 480 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  assert(
    await page
      .locator(".manager")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  await page.screenshot({ path: "artifacts/配置管理窄屏.png" });
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 900, height: 600 });
  await page.screenshot({ path: "artifacts/配置管理.png" });
  await page.keyboard.press("Escape");
  await btn("管理配置").waitFor();
  await btn("记牌").click();
  await page.getByText("本家手牌　1 / 27").waitFor();
  await btn("核对手牌").click();
  await btn("清空").click();
  await page.keyboard.press("Escape");
  await page.getByText("本家手牌　1 / 27").waitFor();
  await btn("清空").click();
  await btn("确认清空").click();
  await btn("完成").click();
  await page.getByText("本家手牌　0 / 27").waitFor();
  await btn("带入手牌识别").click();
  await btn("核对手牌").click();
  await btn("添加♠A").focus();
  await page.keyboard.press("Tab");
  assert(
    await page
      .locator("button:focus-visible")
      .evaluate((b) => getComputedStyle(b).outlineStyle === "solid"),
  );
  await checkButtons(page);
  for (const rank of [
    "A",
    "K",
    "Q",
    "J",
    "10",
    "9",
    "8",
    "7",
    "6",
    "5",
    "4",
    "3",
    "2",
  ]) {
    for (let n = 0; n < 2; n++) await btn("添加♠" + rank).click();
  }
  await page.getByText("27 / 27 张", { exact: true }).waitFor();
  await page.screenshot({ path: "artifacts/手牌核对.png" });
  await btn("完成").click();
  const opening = await stock.allTextContents();
  assert.equal(
    opening.reduce((n, v) => n + Number(v), 0),
    81,
  );
  await page.screenshot({ path: "/tmp/cardlens-opening.png" });
  for (const width of [375, 460, 521, 560, 680, 681, 820, 900]) {
    await page.setViewportSize({ width, height: 480 });
    assert(
      await page
        .locator(".setup-content")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    assert(
      await btn("开始记牌").evaluate(
        (el) => el.getBoundingClientRect().bottom <= innerHeight,
      ),
    );
    if (width === 460)
      await page.screenshot({ path: "artifacts/小窗开局.png" });
  }
  await page.setViewportSize({ width: 560, height: 780 });
  await suitCell(1, 4).click(minus);
  await btn("开始记牌").click();
  const total = async (n) => page.getByText("其余三家 " + n + " 张").waitFor();
  await total(80);
  await checkNav("记牌");
  assert.equal(await suitCell(1, 4).textContent(), "1");
  await suitCell(1, 4).click();
  await total(81);
  await btn("撤销").click();
  await total(80);
  assert.equal(await suitCell(1, 4).textContent(), "1");
  await btn("撤销").click();
  await total(81);
  assert.deepEqual(await stock.allTextContents(), opening);
  await btn("补录左家出牌").click();
  await btn("本家").click();
  await btn("方块").click();
  await btn("添加♦A").click();
  await btn("记下").click();
  await total(81);
  assert.deepEqual(await stock.allTextContents(), opening);
  await page
    .locator(".history-line")
    .getByText("♦A", { exact: true })
    .waitFor();
  await btn("补录左家出牌").click();
  await btn("红桃").click();
  await btn("添加♥K").click();
  await btn("添加♥K").click();
  assert(await btn("添加♥K").isDisabled());
  await btn("记下").click();
  await total(79);
  assert.equal(
    Number(await stock.nth(4).textContent()),
    Number(opening[4]) - 2,
  );
  await page.locator(".history-line").first().click();
  await btn("红桃").click();
  await btn("减少♥K").click();
  await btn("记下").click();
  await total(80);
  await btn("撤销").click();
  await total(79);
  assert.equal(
    Number(await stock.nth(4).textContent()),
    Number(opening[4]) - 2,
  );
  await checkButtons(page);
  await page.screenshot({ path: "artifacts/竖窗本局.png" });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  // 已经出过本家牌，再调手牌只影响相应点数和花色，不重复扣本家、不丢历史。
  await btn("本家余牌 · 26").click();
  await btn("核对手牌").click();
  await btn("添加♠K").click(minus);
  assert(await btn("完成").isDisabled());
  await btn("添加♥Q").click();
  await btn("完成").click();
  await page.locator("dialog.hand-editor").waitFor({ state: "hidden" });
  await total(79);
  assert.equal(await suitCell(0, 4).textContent(), "1");
  assert.equal(await suitCell(1, 5).textContent(), "1");
  assert.equal(await page.locator(".history-line").count(), 2);
  await btn("撤销").click();
  await suitCell(0, 4).filter({ hasText: "·" }).waitFor();
  assert.equal(await suitCell(0, 4).textContent(), "·");
  assert.equal(await suitCell(1, 5).textContent(), "2");
  await btn("补录左家出牌").click();
  await btn("红桃").click();
  await checkButtons(page);
  await page.screenshot({ path: "artifacts/深色补录.png" });
  await page.keyboard.press("Escape");
  await page.emulateMedia({
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
  // 用当前 Rust 快照校验悬浮窗布局，跨窗口实时同步另由原生测试覆盖。
  const state = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("table_state"),
  );
  // 构造暂停快照验证核对交互，补全、扣牌与防重由 Rust 测试覆盖。
  const reviewPage = await browser.newPage({
    viewport: { width: 420, height: 760 },
  });
  await reviewPage.addInitScript((snapshot) => {
    window.isTauri = true;
    const cards = Array(67).fill(0);
    cards[3] = cards[4] = cards[16] = cards[17] = 1;
    Object.assign(snapshot.game, {
      live: true,
      paused: true,
      review: { seat: 2, cards },
      warning: "没看清对家的牌，暂未记。",
    });
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd, args) => {
        if (cmd === "table_action") {
          window.sent = args.action;
          Object.assign(snapshot.game, {
            paused: false,
            review: null,
            warning: "",
          });
          snapshot.revision++;
        }
        if (cmd === "table_state" || cmd === "table_action")
          return structuredClone(snapshot);
      },
    };
  }, state);
  reviewPage.on("pageerror", (e) => console.log(e.message));
  await reviewPage.goto(server.resolvedUrls.local[0]);
  reviewPage.setDefaultTimeout(4500);
  await reviewPage.getByText("♠A ♠K", { exact: true }).waitFor();
  await reviewPage.screenshot({ path: "artifacts/待核对.png" });
  const reviewBtn = (name) =>
    reviewPage.getByRole("button", { name, exact: true });
  await reviewBtn("核对这手").click();
  assert.equal(await reviewBtn("对家").getAttribute("aria-pressed"), "true");
  await reviewBtn("减少♠K").click();
  await reviewBtn("记下并继续").click();
  await reviewBtn("暂停").waitFor();
  const sent = await reviewPage.evaluate(() => window.sent);
  assert.equal(sent.kind, "resolve");
  assert.equal(sent.play.seat, 2);
  assert.deepEqual(sent.play.cards.slice(3, 5), [1, 0]);
  assert.deepEqual(sent.play.cards.slice(16, 18), [1, 0]);
  await reviewPage.close();
  const overlay = await browser.newPage({
    viewport: { width: 642, height: 140 },
  });
  await overlay.exposeFunction("tableAction", (args) =>
    page.evaluate(
      (a) => window.__TAURI_INTERNALS__.invoke("table_action", a),
      args,
    ),
  );
  await overlay.addInitScript((snapshot) => {
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd, args) =>
        cmd === "table_action"
          ? window.tableAction(args)
          : cmd === "table_state"
            ? snapshot
            : undefined,
    };
  }, state);
  await overlay.goto(server.resolvedUrls.local[0] + "?counter");
  await overlay.getByText("其余三家 79 张").waitFor();
  assert.equal(await overlay.locator(".balance div").count(), 15);
  await overlay.screenshot({ path: "/tmp/cardlens-counter.png" });
  await overlay.getByText("更多").click();
  await overlay.getByText("详细").click();
  await overlay.setViewportSize({ width: 642, height: 280 });
  await overlay.getByText("♥K×2", { exact: false }).waitFor();
  await overlay.screenshot({ path: "artifacts/花色悬浮窗.png" });
  const overlayHeart = overlay
    .locator(".balance div")
    .nth(4)
    .locator(".suit-counts span")
    .nth(1);
  await overlayHeart.click();
  await overlay.getByText("其余三家 80 张").waitFor({ timeout: 4000 });
  assert.equal(await overlayHeart.textContent(), "♥1");
  await overlayHeart.click(minus);
  await overlay.getByText("其余三家 79 张").waitFor({ timeout: 4000 });
  await overlay.getByText("更多").click();
  await overlay.getByText("竖排").click();
  await overlay.setViewportSize({ width: 248, height: 532 });
  await checkButtons(overlay);
  await overlay.screenshot({ path: "/tmp/cardlens-vertical.png" });
  assert(
    await overlay.evaluate(() => {
      const panel = document.querySelector(".floating");
      return (
        panel.scrollWidth <= innerWidth && panel.scrollHeight <= innerHeight
      );
    }),
  );
  await overlay.close();
  const blockedUpdate = async () => {
    await btn("有新版本").click();
    assert(await btn("立即更新").isDisabled());
    await page.getByText(/请先结束本局再更新/).waitFor();
    await btn("稍后更新").click();
  };
  await blockedUpdate();
  await btn("牌局记录").click();
  await btn("暂停").click();
  await checkNav("记牌");
  await blockedUpdate();
  await btn("继续记牌").click();
  await btn("本家余牌 · 26").click();
  assert.equal(
    await page
      .locator("dialog .stock-total td")
      .evaluateAll((els) => els.reduce((a, b) => a + Number(b.textContent), 0)),
    26,
  );
  await btn("其余三家").click();
  await btn("补录对家出牌").click();
  assert.equal(
    await page
      .getByRole("dialog", { name: "补录出牌" })
      .getByRole("button", { name: "对家", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  await btn("取消").click();
  await btn("左家").click();
  assert.equal(await page.locator(".history-line").count(), 1);
  await btn("全部").click();
  assert.equal(await page.locator(".history-line").count(), 2);
  await btn("设置").click();
  await btn("解除穿透").waitFor();
  await btn("管理配置").click();
  await btn("移入回收站").waitFor();
  assert(await btn("移入回收站").isDisabled());
  assert(await btn("重命名").isDisabled());
  await page.keyboard.press("Escape");
  await btn("记牌").click();
  for (const width of [681, 680, 560, 460, 820, 900]) {
    await page.setViewportSize({ width, height: 480 });
    assert(
      await page.evaluate(
        () =>
          document.body.scrollWidth <= innerWidth &&
          document.querySelector(".desk").scrollWidth <=
            document.querySelector(".desk").clientWidth,
      ),
    );
  }
  await btn("结束本局").click();
  await btn("取消").click();
  await total(79);
  assert.equal(
    Number(await stock.nth(4).textContent()),
    Number(opening[4]) - 2,
  );
  await btn("结束本局").click();
  await btn("确认结束").click();
  await btn("有新版本").click();
  assert(await btn("立即更新").isEnabled());
  await btn("稍后更新").click();
  await page.getByText("本家手牌　0 / 27").waitFor();
  console.log(
    "开局、三家余牌、补录、修正、撤销、暂停、记录、设置、结束本局与跨断点通过",
  );
  // 从无配置的开局页选择窗口。手牌先手动录入一张，再识别不能直接覆盖。
  await page.reload();
  await page.locator(".setup-panel").waitFor();
  await page.evaluate((image) => {
    const host = window.__TAURI_INTERNALS__;
    const invoke = host.invoke;
    host.invoke = (cmd, args) => {
      if (cmd === "sources")
        return new Promise((resolve) => {
          window.finishList = () =>
            resolve([{ key: "w-fixture", name: "模拟掼蛋窗口" }]);
        });
      if (cmd === "snapshot")
        return Promise.resolve("data:image/png;base64," + image);
      return invoke(cmd, args);
    };
  }, sequence[0]);
  await btn("手动录入").click();
  await btn("添加♣K").click();
  await btn("完成").click();
  const placement = () =>
    page.evaluate(() =>
      [".window-trigger", ".stock-blocks", ".setup-foot"].map((selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      }),
    );
  const before = await placement();
  await btn("选择窗口").click();
  await page.waitForFunction(() => !!window.finishList);
  assert.deepEqual(await placement(), before);
  assert.equal(await page.locator(".working").count(), 0);
  assert(await btn("选择窗口").isEnabled());
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.finishList();
    window.finishList = null;
  });
  assert.equal(await page.locator(".source-menu").count(), 0);
  await btn("选择窗口").click();
  await page.waitForFunction(() => !!window.finishList);
  await page.evaluate(() => window.finishList());
  await btn("模拟掼蛋窗口").waitFor();
  assert.deepEqual(await placement(), before);
  assert.deepEqual(
    await page.locator(".source-menu button").allTextContents(),
    ["模拟掼蛋窗口"],
  );
  assert.equal(await page.locator(".source-menu input").count(), 0);
  await btn("模拟掼蛋窗口").click();
  await btn("＋ 标注牌角").click();
  const target = await page.locator(".selector").boundingBox();
  await page.mouse.click(
    target.x + (target.width * 111) / 600,
    target.y + (target.height * 277) / 360,
  );
  await page.locator(".sample").waitFor();
  await btn("确认并继续标注").click();
  await page.getByText(/已添加 A/).waitFor();
  await btn("取消").click();
  await page.locator(".hit").nth(1).waitFor();
  await btn("核对开局 →").click();
  await page.getByText("本家手牌　1 / 27").waitFor();
  await btn("替换为识别结果 · 2 张").click();
  await page.keyboard.press("Escape");
  await btn("核对手牌").click();
  await page.locator(".hand-review").getByText("♣K", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await btn("替换为识别结果 · 2 张").click();
  await btn("确认替换").click();
  await page.getByText("本家手牌　2 / 27").waitFor();
  console.log("首次连接、单击取框、连续标注、自动识别、原图对照及草稿保护通过");
  // 用几何笔画造两张相邻的方块 7 和一个孤立点数，走空配置选窗路径。
  await page.reload();
  await page.locator(".setup-panel").waitFor();
  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1800;
    canvas.height = 1100;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 1800, 1100);
    let blank = canvas.toDataURL();
    ctx.fillStyle = "#cc2828";
    for (const x of [300, 402, 504]) {
      ctx.save();
      ctx.translate(x, 760);
      ctx.fill(new Path2D("M0 0H34V9L18 52H8L24 9H0Z"));
      if (x !== 504) ctx.fill(new Path2D("M65 8L82 26L65 44L48 26Z"));
      ctx.restore();
    }
    const host = window.__TAURI_INTERNALS__;
    const invoke = host.invoke;
    host.invoke = (cmd, args) => {
      if (cmd === "sources")
        return Promise.resolve([
          { key: "w-classic", name: "掼蛋" },
          { key: "m-1", name: "屏幕 1" },
          { key: "w-other", name: "微信" },
          { key: "w-doc", name: "笔记" },
        ]);
      if (cmd === "snapshot") {
        window.captureCount = (window.captureCount || 0) + 1;
        if (window.lost) throw Error("来源已关闭");
        if (window.one) {
          ctx.fillStyle = "white";
          ctx.fillRect(400, 750, 300, 100);
        }
        const frame = blank || canvas.toDataURL();
        blank = "";
        return Promise.resolve(frame);
      }
      return invoke(cmd, args);
    };
  });
  await page.setViewportSize({ width: 560, height: 780 });
  await btn("选择窗口").click();
  await btn("掼蛋").waitFor();
  await page.screenshot({ path: "artifacts/窗口列表.png" });
  await page.locator(".stock-heading strong").click();
  assert.equal(await page.locator(".source-menu").count(), 0);
  await btn("选择窗口").click();
  await page.setViewportSize({ width: 900, height: 600 });
  await btn("掼蛋").waitFor();
  assert.equal(await btn("屏幕 1").count(), 0);
  await page.screenshot({ path: "artifacts/window-menu.png" });
  const menu = await page.locator(".source-menu").boundingBox(),
    trigger = await btn("选择窗口").boundingBox();
  assert(
    menu.y >= trigger.y + trigger.height || menu.y + menu.height <= trigger.y,
  );
  await page.keyboard.press("ArrowDown");
  assert(await btn("掼蛋").evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.getByText("本家手牌　2 / 27").waitFor();
  assert.equal(await stock.nth(10).textContent(), "6");
  assert.equal(await suitCell(3, 10).textContent(), "·");
  assert(await page.getByLabel("持续识别四家出牌").isChecked());
  assert(await btn("开始记牌").isDisabled());
  {
    const bounds = await headerBounds();
    await btn("设置").click();
    await btn("高级识别").click();
    await checkNav("设置", bounds);
  }
  assert.deepEqual(await page.locator(".hit").allTextContents(), ["♦7", "♦7"]);
  // 从高级识别重新选窗，即使读到手牌也应停留在校准区。
  await btn("选择窗口").click();
  await btn("掼蛋").click();
  await btn("采集序列").waitFor();
  await btn("测试识别").waitFor();
  await btn("返回设置").waitFor();
  assert.deepEqual(await page.locator(".hit").allTextContents(), ["♦7", "♦7"]);
  await page.screenshot({ path: "artifacts/window-live.png" });
  await btn("核对开局 →").click();
  await page.getByText("本家手牌　2 / 27").waitFor();
  await page.screenshot({ path: "artifacts/open-live.png" });
  await btn("暂停预览").click();
  await page.evaluate(() => (window.one = true));
  await page.waitForTimeout(850);
  await page.getByText("本家手牌　2 / 27").waitFor();
  await btn("继续预览").click();
  await page.getByText("本家手牌　1 / 27").waitFor();
  assert.equal(await stock.nth(10).textContent(), "7");
  assert.equal(await suitCell(3, 10).textContent(), "1");
  await btn("核对手牌").click();
  await btn("添加♣K").click();
  await btn("完成").click();
  await btn("暂停预览").waitFor();
  await page.waitForTimeout(750);
  await page.getByText("本家手牌　2 / 27").waitFor();
  assert.equal(await suitCell(2, 4).textContent(), "1");
  await page.evaluate(() => (window.lost = true));
  await page.getByText("来源已关闭", { exact: false }).waitFor();
  await btn("断开").click();
  await page.evaluate(() => (window.lost = false));
  const hint = page.locator(".setup-tools .hint-icon");
  await hint.focus();
  await page.getByRole("tooltip").filter({ hasText: "单击窗口" }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("tooltip").count(), 0);
  // 使用独立全屏页面模拟透明选区，验证同一指针逻辑和主窗口的裁剪结果交接。
  const snip = await browser.newPage({
    viewport: { width: 1000, height: 700 },
    deviceScaleFactor: 2,
  });
  await snip.addInitScript(() => {
    window.snipBounds = [
      { x: 0.25, y: 0.3, w: 0.4, h: 0.4 },
      { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
    ];
    window.answers = [];
    window.__TAURI_INTERNALS__ = {
      invoke: async (cmd, args) => window.answers.push({ cmd, args }),
    };
  });
  await snip.goto(server.resolvedUrls.local[0] + "?snip");
  await snip.locator(".snip").waitFor();
  await snip.mouse.move(350, 300);
  assert.deepEqual(await snip.locator(".snip-box").boundingBox(), {
    x: 250,
    y: 210,
    width: 400,
    height: 280,
  });
  assert.equal(
    await snip.evaluate(
      () => getComputedStyle(document.documentElement).backgroundColor,
    ),
    "rgba(0, 0, 0, 0)",
  );
  await snip.mouse.click(350, 300);
  assert.equal(await snip.evaluate(() => window.answers[0].args.index), 0);
  await snip.reload();
  await snip.locator(".snip").waitFor();
  await snip.keyboard.press("Escape");
  assert.equal(await snip.evaluate(() => window.answers[0].args.rect), null);
  await snip.reload();
  await snip.locator(".snip").waitFor();
  await snip.mouse.click(350, 300, { button: "right" });
  assert.deepEqual(
    await snip.evaluate(() => window.answers.map((a) => a.args.rect)),
    [null],
  );
  await snip.reload();
  await snip.locator(".snip").waitFor();
  await snip.mouse.move(350, 300);
  await snip.mouse.down();
  await snip.mouse.move(370, 320);
  await snip.mouse.up();
  await snip.getByText("选区太小，请重新拖动").waitFor();
  assert.equal(await snip.evaluate(() => window.answers.length), 0);
  await snip.mouse.move(900, 630);
  await snip.mouse.down();
  await snip.mouse.move(100, 70);
  await snip.mouse.up();
  const rect = await snip.evaluate(() => window.answers[0].args.rect);
  assert.deepEqual(rect, { x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  await snip.close();
  await page.evaluate((rect) => {
    const host = window.__TAURI_INTERNALS__;
    const invoke = host.invoke;
    host.invoke = async (cmd, args) => {
      if (cmd === "pick_desktop") {
        if (!window.cancelled) {
          window.cancelled = true;
          return null;
        }
        return {
          rect,
          size: [2250, 1375],
          source: { key: "m-1", name: "截图区域" },
          url: await invoke("snapshot", {}),
        };
      }
      if (cmd === "snapshot") window.lastArea = args;
      return invoke(cmd, args);
    };
  }, rect);
  await btn("框选牌桌").click();
  await page.getByText("本家手牌　2 / 27").waitFor();
  assert.equal(await page.locator(".selector").count(), 0);
  await btn("框选牌桌").click();
  await page.waitForFunction(() => window.lastArea?.source === "m-1");
  assert.deepEqual(await page.evaluate(() => window.lastArea.crop), rect);
  assert.equal(await page.locator(".selector").count(), 0);
  await page.getByText(/实时预览.*截图区域/).waitFor();
  await page.getByText("本家手牌　2 / 27").waitFor();
  await btn("断开").click();
  const atStop = await page.evaluate(() => window.captureCount);
  await page.evaluate(async () => {
    const image = new Image();
    image.src = await window.__TAURI_INTERNALS__.invoke("snapshot", {});
    await image.decode();
    const c = document.createElement("canvas");
    c.width = image.width;
    c.height = image.height;
    c.getContext("2d").drawImage(image, 0, 0);
    const data = new DataTransfer();
    data.items.add(
      new File([await new Promise((r) => c.toBlob(r))], "paste.png", {
        type: "image/png",
      }),
    );
    window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data }));
  });
  await btn("替换为识别结果 · 1 张").waitFor();
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => window.captureCount), atStop + 1);
  console.log("截图拖框、粘贴、暂停、恢复、手动保护、断开和说明通过");
  console.log("免标注选窗、花色、重复牌、孤立笔画过滤、开局保护通过");
  // 构造稳定牌面，真实启动请求在 IPC 边界截获，离线 Rust 仅重放牌账。
  await page.reload();
  await page.setViewportSize({ width: 560, height: 780 });
  await page.locator(".setup-panel").waitFor();
  await page.evaluate((png) => {
    const host = window.__TAURI_INTERNALS__,
      invoke = host.invoke;
    const labels = [
      "大王",
      ...[
        "2",
        "A",
        "K",
        "Q",
        "J",
        "10",
        "9",
        "8",
        "7",
        "6",
        "5",
        "4",
        "3",
      ].flatMap((r) => ["♠" + r, "♠" + r]),
    ];
    window.samples = 0;
    host.invoke = async (cmd, args) => {
      if (cmd === "sources") return [{ key: "w-stable", name: "掼蛋" }];
      if (cmd === "snapshot") return "data:image/png;base64," + png;
      if (cmd === "recognize") {
        window.samples++;
        return (window.freshHand ? ["小王", ...labels.slice(1)] : labels)
          .slice(0, window.samples === 2 ? 26 : 27)
          .map((label, i) => ({
            label,
            region: 0,
            score: 1,
            rect: { x: i / 30, y: 0.7, w: 0.02, h: 0.05 },
          }));
      }
      if (cmd === "table_action" && args.action.kind === "start") {
        const { source, profile, ...action } = args.action;
        window.following = action.continuous;
        window.startInfo = [
          source,
          profile?.templates.length,
          window.samples,
          action.level,
        ];
        return invoke(cmd, { ...args, action });
      }
      return invoke(cmd, args);
    };
  }, sequence[0]);
  await btn("打K").click();
  await btn("选择窗口").click();
  await btn("掼蛋").click();
  await page.getByText("本家手牌　26 / 27").waitFor();
  assert.deepEqual(await stock.allTextContents(), [
    "1",
    "2",
    ...Array(12).fill("6"),
    "7",
  ]);
  await page.getByText("81 张 · 预览").waitFor();
  await page.screenshot({ path: "artifacts/竖窗预览.png" });
  await page.waitForFunction(() => window.samples >= 7);
  assert.equal(await page.evaluate(() => window.startInfo), undefined);
  const autoRounds = page.getByLabel("自动开局与换局");
  assert.equal(await autoRounds.count(), 0);
  await btn("开始记牌").click();
  await total(81);
  const [sourceKey, templateCount, samples, selectedLevel] =
    await page.evaluate(() => window.startInfo);
  assert.deepEqual(
    [sourceKey, templateCount, selectedLevel],
    ["w-stable", 0, 4],
  );
  assert(samples >= 7);
  assert.equal(await page.evaluate(() => window.following), undefined);
  assert.equal(
    await page.locator(".flushes [aria-label=黑桃已排除]").count(),
    1,
  );
  assert.equal(await page.locator(".flushes .possible").count(), 3);
  await page.getByRole("button", { name: "说明" }).hover();
  await page.getByRole("tooltip").filter({ hasText: "红桃级牌" }).waitFor();
  await page.mouse.move(0, 0);
  await page.getByRole("tooltip").waitFor({ state: "hidden" });
  await btn("结束本局").click();
  await btn("确认结束").click();
  // 已见出牌后，明确结算才解除出牌保护。进还贡期间即使有 27 张也不能入账。
  await page.evaluate(() => {
    const host = window.__TAURI_INTERNALS__,
      previous = host.invoke;
    window.samples = 0;
    window.startInfo = null;
    window.phase = "结算";
    host.invoke = async (cmd, args) => {
      if (cmd === "round_hint" && window.phase)
        return {
          level: 8,
          settled: window.phase === "结算",
          exchange: ["进贡", "还贡"].includes(window.phase)
            ? window.phase
            : null,
        };
      if (cmd === "table_action" && args.action.kind === "start")
        window.following = args.action.continuous;
      const reply = await previous(cmd, args);
      if (
        cmd === "recognize" &&
        window.phase === "结算" &&
        window.samples === 1
      )
        reply.push({ ...reply[1], region: 1 });
      return reply;
    };
  });
  await btn("选择窗口").click();
  await btn("掼蛋").click();
  await page.getByText("等待下一局", { exact: true }).waitFor();
  await page.waitForFunction(() => window.samples >= 5);
  for (const phase of ["进贡", "还贡"]) {
    await page.evaluate((p) => (window.phase = p), phase);
    await page.getByText("正在" + phase, { exact: true }).waitFor();
    await page.waitForTimeout(900);
    assert.equal(await page.evaluate(() => window.startInfo), null);
    assert(await btn("开始记牌").isDisabled());
  }
  await page.evaluate(() => (window.phase = "发牌"));
  await page.getByText("81 张 · 预览").waitFor();
  const baseline = await page.evaluate(() => window.samples);
  await page.waitForFunction((n) => window.samples >= n + 4, baseline);
  assert.equal(await page.evaluate(() => window.startInfo), null);
  await btn("开始记牌").click();
  await total(81);
  assert.equal(await page.evaluate(() => window.startInfo[3]), 8);
  assert.equal(await page.evaluate(() => window.following), undefined);
  await btn("结束本局").click();
  await btn("确认结束").click();
  await btn("继续预览").waitFor();
  await page.evaluate(() => {
    window.samples = 0;
    window.startInfo = null;
  });
  assert.deepEqual(await stock.allTextContents(), deck);
  assert.equal(await btn("对照原图").count(), 0);
  await btn("继续预览").click();
  await page.waitForFunction(() => window.samples >= 7);
  assert.equal(await page.evaluate(() => window.startInfo), null);
  await page.getByText("81 张 · 预览").waitFor();
  await btn("开始记牌").click();
  await total(81);
  assert.equal(await page.evaluate(() => window.startInfo[0]), "w-stable");
  assert.equal(await page.evaluate(() => window.startInfo[3]), 8);
  assert.equal(await page.evaluate(() => window.following), undefined);
  await suitCell(1, 4).click(minus);
  await total(80);
  await page.evaluate(() => {
    window.samples = 0;
    window.startInfo = null;
  });
  await btn("重置并开始下一局").click();
  await btn("确认并开始下一局").click();
  await page.waitForFunction(() => window.samples >= 6);
  assert.equal(await page.evaluate(() => window.startInfo), null);
  // 同一副牌仍应实时预览，但不能自动建第二份正式账。
  assert.equal(await btn("取消等待").count(), 0);
  await page.getByText("81 张 · 预览").waitFor();
  await page.getByText("本家手牌　27 / 27").waitFor();
  assert.equal(await page.locator(".pool-note,.history-line").count(), 0);
  await page.evaluate(() => (window.freshHand = true));
  await total(81);
  assert.equal(await stock.first().textContent(), "2");
  assert.equal(await stock.nth(1).textContent(), "1");
  assert.equal(await page.locator(".pool-note,.history-line").count(), 0);
  assert.equal(await page.evaluate(() => window.startInfo[0]), "w-stable");
  await btn("结束本局").click();
  await btn("确认结束").click();
  await btn("继续预览").waitFor();
  assert.equal(await autoRounds.count(), 0);
  await page.evaluate(() => (window.phase = null));
  console.log("结算后解除上局出牌保护、进还贡拦截、自动级牌及手动重开通过");
  await page.evaluate(() => {
    const host = window.__TAURI_INTERNALS__,
      previous = host.invoke;
    window.samples = 0;
    window.startInfo = null;
    host.invoke = async (cmd, args) => {
      const reply = await previous(cmd, args);
      if (cmd === "recognize" && window.samples === 1)
        reply.push({ ...reply[1], region: 2 });
      return reply;
    };
  });
  await btn("选择窗口").click();
  await btn("掼蛋").click();
  await page.getByText("已核对桌面，尚未出牌").waitFor();
  await page.waitForFunction(() => window.samples >= 3);
  {
    const bounds = await headerBounds();
    await btn("设置").click();
    await btn("高级识别").click();
    await checkNav("设置", bounds);
  }
  await btn("记牌").click();
  await page.waitForFunction(() => window.samples >= 7);
  assert.equal(await page.evaluate(() => window.startInfo), null);
  assert(await btn("开始记牌").isDisabled());
  await page.getByText("已核对桌面，尚未出牌").click();
  assert(await btn("开始记牌").isEnabled());
  console.log(
    "竖窗、缺牌保护、稳定牌面不自动开局、级牌、同花顺与已出牌保护通过",
  );
  // 中途接入按已知牌实时试算，重复画面和本家出牌不重复扣。
  await page.reload();
  await page.locator(".setup-panel").waitFor();
  await page.evaluate((png) => {
    const host = window.__TAURI_INTERNALS__,
      previous = host.invoke;
    window.moveNo = 0;
    window.repeats = 0;
    host.invoke = async (cmd, args) => {
      if (cmd === "dropped_window") return { key: "w-point", name: "掼蛋" };
      if (cmd === "snapshot") return "data:image/png;base64," + png;
      if (cmd === "recognize") {
        window.repeats++;
        const cards = ["♦A", "♥K", "♣9", "♠7"];
        if (!window.moveNo) cards.unshift("♦A");
        if (window.moveNo === 5) return [];
        if (window.moveNo >= 6) {
          const hand =
            window.moveNo === 6 ? ["♥A", "♦7"] : ["♥A", "♥A", "♦A", "♣7", "♦7"];
          return hand.map((label, i) => ({
            region: 3,
            label,
            score: 1,
            rect: { x: i / 10, y: 0.1, w: 0.02, h: 0.02 },
          }));
        }
        return cards.map((f, i) => ({
          region: cards.length === 5 ? i : i + 1,
          label: f === "♣9" ? ["♣9", "♣8", "♣7", "♣6", "♣5"][window.moveNo] : f,
          score: 1,
          rect: { x: 0.1, y: 0.1, w: 0.02, h: 0.02 },
        }));
      }
      return previous(cmd, args);
    };
  }, sequence[0]);
  const dragButton = await btn("框选牌桌").boundingBox();
  await page.mouse.move(dragButton.x + 10, dragButton.y + 10);
  await page.mouse.down();
  await page.mouse.move(600, 300, { steps: 6 });
  await page.mouse.up();
  await page.locator(".reading-line").first().waitFor();
  const log = page.locator(".readout");
  const readoutBox = await log.boundingBox();
  for (const rank of [3, 4, 8, 10])
    assert.equal(await stock.nth(rank).innerText(), "7");
  assert.equal(await suitCell(1, 4).textContent(), "1");
  await page.waitForFunction(() => window.repeats >= 3);
  assert.equal(await stock.nth(4).innerText(), "7");
  assert.equal(await page.locator(".reading-line").count(), 4);
  for (let i = 1; i <= 4; i++) {
    await page.evaluate((n) => {
      window.moveNo = n;
      window.repeats = 0;
    }, i);
    await page.waitForFunction(() => window.repeats >= 2);
    await page
      .locator(".reading-line")
      .first()
      .getByText("♣" + (9 - i))
      .waitFor();
    assert.deepEqual(await log.boundingBox(), readoutBox);
  }
  assert(
    await page
      .locator(".reading-list")
      .evaluate((el) => el.scrollHeight > el.clientHeight),
  );
  assert.equal(await stock.nth(3).innerText(), "7");
  assert.equal(await stock.nth(4).innerText(), "7");
  for (let rank = 8; rank <= 12; rank++)
    assert.equal(await stock.nth(rank).innerText(), rank === 10 ? "6" : "7");
  assert.deepEqual(
    await page
      .locator(".seat-faces b")
      .evaluateAll((nodes) => nodes.map((n) => n.textContent.trim())),
    ["♥K", "♣5", "♠7"],
  );
  assert.equal(await page.getByText("等待发牌").count(), 0);
  assert.deepEqual(await checkFit(), initialFit);
  await page.screenshot({ path: "artifacts/桌面出牌.png" });
  for (const [width, height] of [
    [460, 780],
    [460, 480],
    [680, 700],
    [681, 780],
    [560, 900],
  ]) {
    await page.setViewportSize({ width, height });
    const fit = await checkFit();
    assert(
      fit.fits && fit.visible && fit.gap === (width > 680 ? 18 : 8),
      JSON.stringify({ width, height, fit }),
    );
    if (height >= 700) assert(!fit.scroll);
    if (height === 480)
      await page.screenshot({ path: "artifacts/最小窗口识别.png" });
  }
  const priorBalance = await stock.allTextContents();
  await page.evaluate(() => {
    window.moveNo = 5;
    window.repeats = 0;
  });
  await page.waitForFunction(() => window.repeats >= 3);
  assert.deepEqual(await stock.allTextContents(), priorBalance);
  await page.evaluate(() => {
    window.moveNo = 4;
    window.repeats = 0;
  });
  await page.waitForFunction(() => window.repeats >= 3);
  assert.deepEqual(await stock.allTextContents(), priorBalance);
  // 动画遮挡时先读两张，再补全三带二。同一手只记一次，保留桌面顺序。
  const beforeRows = await page.locator(".reading-line").count();
  for (const step of [6, 7]) {
    await page.evaluate((n) => {
      window.moveNo = n;
      window.repeats = 0;
    }, step);
    await page.waitForFunction(() => window.repeats >= 3);
    assert.equal(await page.locator(".reading-line").count(), beforeRows + 1);
  }
  assert.deepEqual(
    await page
      .locator(".reading-line")
      .first()
      .locator("span")
      .allTextContents()
      .then((a) => a.map((s) => s.trim())),
    ["♥A", "♥A", "♦A", "♣7", "♦7"],
  );
  assert.equal(await stock.nth(3).innerText(), "4");
  assert.equal(await stock.nth(10).innerText(), "4");
  assert.equal(await suitCell(3, 3).textContent(), "·");
  await stock.nth(4).click(minus);
  const adjusted = await stock.allTextContents();
  await btn("重置并开始下一局").click();
  await btn("取消").click();
  assert.deepEqual(await stock.allTextContents(), adjusted);
  await btn("重置并开始下一局").click();
  await btn("确认并开始下一局").click();
  // 不等发齐 27 张。只看到对家出牌也要扣，清掉上局微调与历史。
  await page.getByText("103 张 · 估算").waitFor();
  await page.locator(".reading-line").first().waitFor();
  assert.equal(await page.locator(".reading-line").count(), 1);
  assert.equal(await page.locator(".pool-note").count(), 0);
  assert.equal(await btn("取消等待").count(), 0);
  assert(await btn("开始记牌").isDisabled());
  await btn("断开").click();
  assert.deepEqual(await stock.allTextContents(), deck);
  await btn("打K").click();
  await btn("重置并开始下一局").click();
  await btn("确认并开始下一局").click();
  await page.getByRole("dialog", { name: "手动录入" }).waitFor();
  await btn("取消").click();
  assert.deepEqual(await stock.allTextContents(), deck);
  console.log("满牌、逐张扣减、实时累计、清桌保留、本家不重扣与断开恢复通过");
  assert.deepEqual(errors, []);
  console.log(
    "模拟序列通过：2、0、1、3 张 A，校准取消、微调、确认、标注、回放、逐帧和窄窗通过",
  );
} finally {
  await browser.close();
  await server.close();
}
