// 从生产前端截取产品图。仅提供虚构的窗口名和牌局，禁止读取桌面、用户配置或实拍素材。
import { chromium } from "playwright";
import { preview } from "vite";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const server = await preview({
  preview: { host: "127.0.0.1", port: 0, open: false },
});
const browser = await chromium.launch();
try {
  const url = server.resolvedUrls.local[0];
  const context = await browser.newContext({
    viewport: { width: 560, height: 780 },
    deviceScaleFactor: 2,
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  await context.route("**/*", (route) =>
    route.request().url().startsWith(url) ? route.continue() : route.abort(),
  );
  const actions = [];
  let state = { revision: 0, game: null };
  await context.exposeFunction("demoTable", (action) => {
    if (action) {
      actions.push(action);
      const result = JSON.parse(
        execFileSync("src-tauri/target/debug/examples/match", [], {
          input: JSON.stringify({ actions }),
        }),
      );
      if (!result.Ok) throw Error(result.Err);
      state = result.Ok;
    }
    return state;
  });
  await context.addInitScript(() => {
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd, args) => {
        if (cmd === "profiles" || cmd === "recognize") return [];
        if (cmd === "snapshot") {
          const canvas = document.createElement("canvas");
          canvas.width = 1800;
          canvas.height = 1100;
          return canvas.toDataURL();
        }
        if (cmd === "preview_table")
          return [await window.__TAURI_INTERNALS__.invoke("snapshot"), [], null];
        if (cmd === "sources")
          return [
            { key: "w-demo", name: "掼蛋" },
            { key: "w-chat", name: "微信" },
          ];
        if (cmd === "table_state" || cmd === "table_action")
          return window.demoTable(args?.action);
      },
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const shot = async (name, target = page) => {
    await target.mouse.move(1, 1);
    await target.screenshot({
      path: "docs/site/" + name + ".png",
      animations: "disabled",
    });
  };
  await page.goto(url);
  await click("选择窗口");
  await page.getByRole("button", { name: "掼蛋", exact: true }).hover();
  await shot("window");
  await click("掼蛋");
  await click("重置并开始下一局");
  await page.getByText(/保留牌桌，立即识别当前牌面/).waitFor();
  await shot("next");
  await click("取消");
  await click("断开");
  await click("手动录入");
  for (const [suit, ranks] of [
    ["♠", "2 A A Q 10 7 4"],
    ["♥", "2 K J 9 8 6 3"],
    ["♣", "A Q J 10 8 5"],
    ["♦", "K Q 9 7 6 4"],
  ]) {
    for (const rank of ranks.split(" ")) await click("添加" + suit + rank);
  }
  await click("添加大王");
  await page.getByText("27 / 27 张", { exact: true }).waitFor();
  await shot("open");
  await click("完成");
  await click("开始记牌");
  await page.getByText("其余三家 81 张").waitFor();
  for (const [seat, rank, suits] of [
    ["右家", "5", "♠♥"],
    ["对家", "9", "♣♠"],
    ["左家", "K", "♠♣"],
  ]) {
    await click("补录" + seat + "出牌");
    for (const suit of suits) {
      await click({ "♠": "黑桃", "♥": "红桃", "♣": "梅花" }[suit]);
      await click("添加" + suit + rank);
    }
    await click("记下");
  }
  await page.getByText("其余三家 75 张").waitFor();
  assert.equal(state.game.entries.length, 3);
  await shot("play");
  await page.locator(".history-line").first().click();
  await shot("edit");
  await page.keyboard.press("Escape");
  // 模拟右键减去一张红桃 A，悬浮窗也必须展示同一份余量。
  await page
    .locator(".stock-blocks tbody tr")
    .nth(2)
    .locator("td")
    .nth(3)
    .click({ button: "right" });
  await page.getByText("其余三家 74 张").waitFor();
  await page.getByText(/余牌微调.*♥A-1/).waitFor();
  await shot("adjust");
  const overlay = await context.newPage();
  await overlay.setViewportSize({ width: 642, height: 140 });
  await overlay.goto(url + "?counter");
  await overlay.getByText("其余三家 74 张").waitFor({ timeout: 5000 });
  await shot("float", overlay);
} finally {
  await browser.close();
  server.httpServer.close();
}
