// 仅在明确生成发布产物时启用打包和更新签名。不会安装应用或上传 GitHub。
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  readdirSync,
  mkdirSync,
  copyFileSync,
  statSync,
  constants,
} from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { version } = require("../package.json");
const cargo = readFileSync("src-tauri/Cargo.toml", "utf8");
if (
  !/^\d+\.\d+\.\d+$/.test(version) ||
  !cargo.includes('version = "' + version + '"\n')
)
  throw Error("请先统一 package.json 和 Cargo.toml 的正式版本号");
const target = {
  darwin: ["app", "macos", ".app.tar.gz"],
  win32: ["nsis", "nsis", ".exe"],
  linux: ["appimage", "appimage", ".AppImage"],
}[process.platform];
if (!target) throw Error("暂不支持此系统");
const [bundle, folder, ext] = target;
const {
  CARDLENS_UPDATE_PUBKEY_PATH,
  TAURI_SIGNING_PRIVATE_KEY,
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD,
} = process.env;
if (
  !CARDLENS_UPDATE_PUBKEY_PATH ||
  !TAURI_SIGNING_PRIVATE_KEY ||
  !TAURI_SIGNING_PRIVATE_KEY_PASSWORD
)
  throw Error(
    "请先在本机安全配置发布公钥路径、加密私钥和签名密码，详见 README",
  );
const pubkey = readFileSync(CARDLENS_UPDATE_PUBKEY_PATH, "utf8").trim();
if (
  !Buffer.from(pubkey, "base64").toString().startsWith("untrusted comment:") ||
  Buffer.from(pubkey, "base64").toString().includes("secret key")
)
  throw Error("请检查更新公钥文件");
const arch = execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(
  /^host: (\w+)-/m,
)?.[1];
if (!["aarch64", "x86_64"].includes(arch))
  throw Error("暂仅打包 x86_64 和 aarch64");
const name =
  "CardLens-" +
  (process.platform === "win32" ? "windows" : process.platform) +
  "-" +
  arch +
  ext;
const dest = join("artifacts", "updates", "v" + version);
const config = {
  bundle: { active: true, targets: [bundle], createUpdaterArtifacts: true },
  plugins: { updater: { pubkey } },
};
const cli = resolve("node_modules/@tauri-apps/cli/tauri.js");
const start = Date.now();
execFileSync(
  process.execPath,
  [cli, "build", "--config", JSON.stringify(config)],
  { stdio: "inherit" },
);
const dir = join(
  process.env.CARGO_TARGET_DIR || "src-tauri/target",
  "release/bundle",
  folder,
);
const sigs = readdirSync(dir).filter(
  (f) => f.endsWith(ext + ".sig") && statSync(join(dir, f)).mtimeMs >= start,
);
if (sigs.length !== 1) throw Error("没有找到本次唯一的签名产物");
const signature = join(dir, sigs[0]);
const comment = Buffer.from(readFileSync(signature, "utf8"), "base64")
  .toString()
  .split("\n")[2];
if (!comment?.split("\t").includes("version:" + version))
  throw Error("签名没有绑定当前版本");
mkdirSync(dest, { recursive: true });
copyFileSync(signature.slice(0, -4), join(dest, name), constants.COPYFILE_EXCL);
copyFileSync(signature, join(dest, name + ".sig"), constants.COPYFILE_EXCL);
console.log("已生成配对的更新包和签名，请在 " + dest + " 核对。");
