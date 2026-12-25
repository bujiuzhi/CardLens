const shots = [
  ["play", "本局示例，左家打出一对红桃 K 后三家还剩 79 张"],
  ["open", "开局时按花色和点数录入本家手牌"],
  ["edit", "在补录窗口选择座位、花色和牌面"],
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
