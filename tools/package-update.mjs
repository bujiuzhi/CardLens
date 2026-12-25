// 明确区分构建和上传。macOS 钥匙串口令仅供签名子进程使用。
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  readdirSync,
  mkdirSync,
  copyFileSync,
  statSync,
  constants,
  existsSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
const require = createRequire(import.meta.url);
const { version } = require("../package.json");
const cargo = readFileSync("src-tauri/Cargo.toml", "utf8");
const lock = require("../package-lock.json");
if (
  !/^\d+\.\d+\.\d+$/.test(version) ||
  cargo.match(/^version = "([^"]+)"/m)?.[1] !== version ||
  lock.version !== version ||
  lock.packages[""].version !== version
)
  throw Error("请先统一 npm 和 Cargo 的正式版本号");
const config = require("../src-tauri/tauri.conf.json");
const pubkey = config.plugins.updater.pubkey;
if (!pubkey || !config.plugins.updater.requireSignedVersion)
  throw Error("未固定更新公钥或签名版本校验");
const mac = process.platform === "darwin";
const target = {
  darwin: ["app", "macos", ".app.tar.gz"],
  win32: ["nsis", "nsis", ".exe"],
  linux: ["appimage", "appimage", ".AppImage"],
}[process.platform];
if (!target) throw Error("暂不支持此系统");
const [bundle, folder, ext] = target;
const store = join(homedir(), ".tauri", "cardlens");
const local = mac && !process.env.TAURI_SIGNING_PRIVATE_KEY;
if (local) {
  if (readFileSync(join(store, "updater.key.pub"), "utf8").trim() !== pubkey)
    throw Error("本机密钥与已发布公钥不匹配");
} else if (
  !process.env.TAURI_SIGNING_PRIVATE_KEY ||
  !process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD
)
  throw Error("需要加密私钥与签名密码");
const adhoc = process.argv.includes("--adhoc");
if (mac && !adhoc && !process.env.APPLE_SIGNING_IDENTITY)
  throw Error("缺少 Apple Developer ID。仅未公证的验收版本可显式指定 --adhoc");
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: "inherit", ...opts });
const read = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8" }).trim();
const arch = read("rustc", ["-vV"]).match(/^host: (\w+)-/m)?.[1];
if (!["aarch64", "x86_64"].includes(arch) || process.env.CARGO_BUILD_TARGET)
  throw Error("仅允许本机 x86_64 或 aarch64 构建");
const base =
  "CardLens-" +
  (process.platform === "win32" ? "windows" : process.platform) +
  "-" +
  arch;
const name = base + ext;
const dest = join("artifacts", "updates", "v" + version);
const out = resolve(dest, name);
const files = [name, name + ".sig"];

if (files.some((f) => existsSync(join(dest, f))))
  throw Error("同版本已生成产物，请核实后使用新版本号");
const cfg = {
  bundle: { active: true, targets: [bundle], createUpdaterArtifacts: !local },
};
if (mac)
  cfg.bundle.macOS = {
    signingIdentity: adhoc ? "-" : process.env.APPLE_SIGNING_IDENTITY,
  };
const cli = resolve("node_modules/@tauri-apps/cli/tauri.js");
const start = Date.now();
run(process.execPath, [
  cli,
  "build",
  "--config",
  JSON.stringify(cfg),
  "--",
  "--locked",
]);
const dir = resolve(
  process.env.CARGO_TARGET_DIR || "src-tauri/target",
  "release/bundle",
  folder,
);
mkdirSync(dest, { recursive: true });
if (mac) {
  const app = join(dir, "CardLens.app");
  run("codesign", ["--verify", "--strict", "--deep", app]);
  const actual = read("plutil", [
    "-extract",
    "CFBundleShortVersionString",
    "raw",
    "-o",
    "-",
    join(app, "Contents/Info.plist"),
  ]);
  if (actual !== version) throw Error("应用包的版本号不正确");
  if (!adhoc) run("spctl", ["--assess", "--type", "execute", app]);

}
if (local) {
  run("tar", ["-czf", out, "CardLens.app"], {
    cwd: dir,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  run(join(store, "release-key"), ["sign", version, out]);
} else {
  const sigs = readdirSync(dir).filter(
    (f) => f.endsWith(ext + ".sig") && statSync(join(dir, f)).mtimeMs >= start,
  );
  if (sigs.length !== 1) throw Error("没有找到本次唯一的签名产物");
  const sig = join(dir, sigs[0]);
  copyFileSync(sig.slice(0, -4), out, constants.COPYFILE_EXCL);
  copyFileSync(sig, out + ".sig", constants.COPYFILE_EXCL);
}
run("cargo", [
  "run",
  "--quiet",
  "--locked",
  "--manifest-path",
  "src-tauri/Cargo.toml",
  "--example",
  "verify_update",
  "--",
  out,
]);
const sums = files.map(
  (f) =>
    createHash("sha256")
      .update(readFileSync(join(dest, f)))
      .digest("hex") +
    "  " +
    f,
);
writeFileSync(join(dest, base + ".sha256"), sums.join("\n") + "\n", {
  flag: "wx",
});
console.log("已核验签名、版本和产物", dest);
