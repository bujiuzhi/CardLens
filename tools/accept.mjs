import { chromium } from "playwright";
import { createServer } from "vite";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";
const server = await createServer({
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
    return { current: "0.1.0", result: reply };
  });
  await page.exposeFunction("openRelease", () => {
    opened++;
  });
  await page.addInitScript(() => {
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      invoke: (cmd, args) => {
        if (cmd === "check_update") return window.checkUpdate();
        if (cmd === "open_release") return window.openRelease();
        if (cmd === "recognize") return window.matchPixels(args);
        throw Error(cmd);
      },
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  const btn = (name) => page.getByRole("button", { name, exact: true });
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
  mkdirSync("artifacts", { recursive: true });
  await page.screenshot({ path: "artifacts/模拟识别.png" });
  await page.locator("input[type=file]").setInputFiles({
    name: "new.png",
    mimeType: "image/png",
    buffer: Buffer.from(sequence[2], "base64"),
  });
  await page.getByRole("checkbox").check();
  await btn("确认").click();
  await btn("测试识别").click();
  await page.locator(".hit").waitFor();
  assert.equal(await page.locator(".hit").count(), 1);
  await page.setViewportSize({ width: 480, height: 560 });
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 460, height: 480 });
  await page.emulateMedia({ colorScheme: "dark" });
  await btn("有新版本").click();
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.screenshot({ path: "artifacts/版本更新模拟.png" });
  assert.deepEqual(errors, []);
  console.log(
    "模拟序列通过：2、0、1、3 张 A，校准取消、微调、确认、标注、回放、逐帧和窄窗通过",
  );
} finally {
  await browser.close();
  await server.close();
}
