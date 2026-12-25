const shots = [
  ["window", "从窗口列表选择掼蛋"],
  ["next", "确认重置并开始下一局"],
  ["open", "按花色核对进还贡后的 27 张手牌"],
  ["play", "三家各出一对后合计还剩 75 张"],
  ["edit", "核对左家打出的黑桃 K 和梅花 K"],
  ["adjust", "手动减去一张红桃 A，三家余牌更新为 74 张"],
];
const buttons = document.querySelectorAll(".choices button");
const screenLink = document.querySelector("#screen");
buttons.forEach((button, index) => {
  button.addEventListener("click", () => {
    buttons.forEach((item) =>
      item.setAttribute("aria-pressed", String(item === button)),
    );
    const [name, description] = shots[index];
    screenLink.href = screenLink.firstElementChild.src =
      "site/" + name + ".png";
    screenLink.firstElementChild.alt = description + "。点击查看大图";
  });
});

function showInstall() {
  if (location.hash === "#install")
    document.querySelector("#install").open = true;
}
showInstall();
window.addEventListener("hashchange", showInstall);
document.querySelector('a[href="#install"]').onclick = () =>
  (document.querySelector("#install").open = true);

// 两个平台都具备首装包时才同步切换，限流、离线时保留 HTML 内已核验的发行版。
async function latest() {
  const res = await fetch(
    "https://api.github.com/repos/bujiuzhi/CardLens/releases/latest",
    {
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!res.ok) return;
  const { tag_name: tag, assets } = await res.json();
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) return;
  const mac = "CardLens_" + tag.slice(1) + "_aarch64.dmg";
  const win = "CardLens-windows-x86_64.exe";
  if (
    ![mac, win].every((name) =>
      assets.some((asset) => asset.name === name && asset.size > 0),
    )
  )
    return;
  const root = "https://github.com/bujiuzhi/CardLens/releases/";
  document.querySelector("#mac").href = root + "download/" + tag + "/" + mac;
  document.querySelector("#win").href = root + "download/" + tag + "/" + win;
  const version = document.querySelector("#version");
  version.href = root + "tag/" + tag;
  version.textContent = tag + " 发行说明 ↗";
}
latest().catch(() => {});
