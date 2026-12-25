import { chromium } from "playwright";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
await mkdir("artifacts/site", { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let assets = [];
  await page.route("https://api.github.com/**", (route) =>
    route.fulfill({
      json: { tag_name: "v1.2.3", assets },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.goto(pathToFileURL(resolve("docs/index.html")).href);
  for (const width of [1440, 1024, 860, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert(
      await page
        .locator(".downloads")
        .evaluate(
          (el) =>
            el.firstElementChild.offsetHeight ===
            el.lastElementChild.offsetHeight,
        ),
    );
    await page.screenshot({
      path: "artifacts/site/" + width + ".png",
      fullPage: true,
    });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    for (const id of ["#mac", "#win", "#version"])
      await page.locator(id).click({ trial: true });
    for (const name of [
      "重置开局",
      "核手牌",
      "查余牌",
      "改记录",
      "调余牌",
      "选窗口",
    ]) {
      const button = page.getByRole("button", { name: new RegExp("^" + name) });
      await button.click();
      assert.equal(await button.getAttribute("aria-pressed"), "true");
      const img = page.locator("#screen img");
      await img.evaluate((img) => img.decode());
      assert.equal(
        await img.getAttribute("src"),
        await page.locator("#screen").getAttribute("href"),
      );
      assert.equal(await img.evaluate((img) => img.naturalWidth), 1120);
      assert(
        (await button.locator("span").boundingBox()).y +
          (await button.locator("span").boundingBox()).height <=
          (await page.locator("#screen").boundingBox()).y || width > 850,
      );
    }
    await page.getByText("首次安装说明", { exact: false }).click();
    assert(await page.locator("#install").evaluate((el) => el.open));
    await page.locator("#install summary").click();
    await page.locator(".brand").click();
  }
  const href = (id) => page.locator(id).getAttribute("href");
  const original = await href("#mac");
  assets.push({ name: "CardLens_1.2.3_aarch64.dmg", size: 1 });
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await href("#mac"), original);
  assets.push({ name: "CardLens-windows-x86_64.exe", size: 1 });
  await page.reload({ waitUntil: "networkidle" });
  for (const link of ["#mac", "#win", "#version"])
    assert((await href(link)).includes("/v1.2.3"));
  assert.deepEqual(errors, []);
  console.log("官网六档宽度、演示切换、安装说明、双端链接与缺包回退通过");
} finally {
  await browser.close();
}
