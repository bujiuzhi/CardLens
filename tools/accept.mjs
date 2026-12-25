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
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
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
  await page.screenshot({ path: "artifacts/开局.png" });
  const btn = (name) => page.getByRole("button", { name, exact: true });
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
  assert.equal(opened, 1);
  await page.reload();
  await btn("版本更新").click();
  await page.getByText("尚未检查更新").waitFor();
  assert.equal(checks, 4);
  await page.getByLabel("自动检查更新").check();
  await page.getByText("发现新版本 v0.2.0").waitFor();
  await page.keyboard.press("Escape");
  console.log("模拟更新状态、手动重试、关闭后重启、重新启用、发行页入口通过");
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
  await page.locator(".hand-review").getByText("♦A", { exact: true }).waitFor();
  await btn("添加♠A").click();
  await btn("添加♠A").click({ button: "right" });
  await page.getByText("本家手牌　1 / 27").waitFor();
  await btn("添加♥K").click();
  await btn("减牌").click();
  await btn("减少♥K").click();
  await btn("退出减牌").click();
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
  await btn("开局").click();
  await page.getByText("本家手牌　1 / 27").waitFor();
  await btn("清空").click();
  await page.keyboard.press("Escape");
  await page.getByText("本家手牌　1 / 27").waitFor();
  await btn("清空").click();
  await btn("确认清空").click();
  await page.getByText("本家手牌　0 / 27").waitFor();
  await btn("带入手牌识别").click();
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
  await page.screenshot({ path: "/tmp/cardlens-opening.png" });
  for (const width of [375, 460, 521, 680, 681, 900]) {
    await page.setViewportSize({ width, height: 480 });
    assert(
      await page
        .locator(".setup-content")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    assert(
      await btn("确认并手动记牌").evaluate(
        (el) => el.getBoundingClientRect().bottom <= innerHeight,
      ),
    );
    if (width === 460)
      await page.screenshot({ path: "artifacts/小窗开局.png" });
  }
  await page.setViewportSize({ width: 900, height: 600 });
  await btn("确认并手动记牌").click();
  const total = async (n) => page.getByText("其余三家 " + n + " 张").waitFor();
  await total(81);
  await btn("补录").click();
  await btn("本家").click();
  await btn("方块").click();
  await btn("添加♦A").click();
  await btn("确认入账").click();
  await total(81);
  await page
    .locator(".history-line")
    .getByText("♦A", { exact: true })
    .waitFor();
  await btn("补录").click();
  await btn("红桃").click();
  await btn("添加♥K").click();
  await btn("添加♥K").click();
  assert(await btn("添加♥K").isDisabled());
  await btn("确认入账").click();
  await total(79);
  await page.locator(".history-line").first().click();
  await btn("红桃").click();
  await btn("减少♥K").click();
  await btn("确认入账").click();
  await total(80);
  await btn("撤销").click();
  await total(79);
  await checkButtons(page);
  await page.screenshot({ path: "/tmp/cardlens-playing.png" });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await btn("补录").click();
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
  const overlay = await browser.newPage({
    viewport: { width: 642, height: 140 },
  });
  await overlay.addInitScript((snapshot) => {
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd) => (cmd === "table_state" ? snapshot : undefined),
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
    await page.getByText(/本局结束并重置/).waitFor();
    await btn("稍后更新").click();
  };
  await blockedUpdate();
  await btn("暂停").click();
  await blockedUpdate();
  await btn("核对后继续").click();
  await btn("本家余牌 · 26").click();
  assert.equal(
    await page
      .locator(".stock-total td")
      .evaluateAll((els) => els.reduce((a, b) => a + Number(b.textContent), 0)),
    26,
  );
  await btn("其余三家").click();
  await btn("补录对家出牌").click();
  assert.equal(await btn("对家").getAttribute("aria-pressed"), "true");
  await btn("取消").click();
  await btn("牌局记录").click();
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
  await btn("本局").click();
  for (const width of [681, 680, 460, 900]) {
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
  await btn("重置").click();
  await btn("取消").click();
  await total(79);
  await btn("重置").click();
  await btn("确认重置").click();
  await btn("有新版本").click();
  assert(await btn("立即更新").isEnabled());
  await btn("稍后更新").click();
  await page.getByText("本家手牌　0 / 27").waitFor();
  console.log(
    "开局、三家余牌、补录、修正、撤销、暂停、记录、设置、重置与跨断点通过",
  );
  // 从无配置的开局页选择窗口。手牌先手动录入一张，再识别不能直接覆盖。
  await page.reload();
  await page.locator(".setup-panel").waitFor();
  await page.evaluate((image) => {
    const host = window.__TAURI_INTERNALS__;
    const invoke = host.invoke;
    host.invoke = (cmd, args) => {
      if (cmd === "sources")
        return Promise.resolve([{ key: "w-fixture", name: "模拟掼蛋窗口" }]);
      if (cmd === "snapshot")
        return Promise.resolve("data:image/png;base64," + image);
      return invoke(cmd, args);
    };
  }, sequence[0]);
  await btn("添加♣K").click();
  await btn("选择窗口或屏幕").click();
  await btn("刷新列表").click();
  await page.getByLabel("搜索来源").fill("模拟");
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
  await page.locator(".hand-review").getByText("♣K", { exact: true }).waitFor();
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
        return Promise.resolve([{ key: "w-classic", name: "掼蛋" }]);
      if (cmd === "snapshot") {
        const frame = blank || canvas.toDataURL();
        blank = "";
        return Promise.resolve(frame);
      }
      return invoke(cmd, args);
    };
  });
  await btn("选择窗口或屏幕").click();
  await btn("掼蛋").click();
  await page.getByText("本家手牌　2 / 27").waitFor();
  assert(await page.getByLabel("持续识别四家出牌").isChecked());
  assert(await btn("确认并自动记牌").isDisabled());
  await btn("配置牌桌").click();
  assert.deepEqual(await page.locator(".hit").allTextContents(), ["♦7", "♦7"]);
  console.log("免标注选窗、花色、重复牌、孤立笔画过滤、开局保护通过");
  assert.deepEqual(errors, []);
  console.log(
    "模拟序列通过：2、0、1、3 张 A，校准取消、微调、确认、标注、回放、逐帧和窄窗通过",
  );
} finally {
  await browser.close();
  await server.close();
}
