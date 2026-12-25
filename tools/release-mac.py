"""Apple 芯片 Mac 本机串行构建并发布桌面客户端。首次构建后按版本复用已验签的归档，不在上传失败后重复打包。"""

import argparse
import hashlib
import json
import os
import plistlib
import subprocess
import tempfile
from pathlib import Path

from windows_package import prepare_windows

repo = "bujiuzhi/CardLens"
version = json.loads(Path("package.json").read_text())["version"]
tag = "v" + version
directory = Path("artifacts/updates") / tag
archive = directory / "CardLens-darwin-aarch64.app.tar.gz"
signature = Path(str(archive) + ".sig")
dmg = directory / f"CardLens_{version}_aarch64.dmg"
sums = directory / "SHA256SUMS.txt"


def run(*args):
    subprocess.run(args, check=True)


def read(*args):
    return subprocess.check_output(args, text=True).strip()


def check(ok, reason):
    if not ok:
        raise SystemExit(reason)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def bundle(app):
    run("codesign", "--verify", "--deep", "--strict", app)
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    check(
        info["CFBundleIdentifier"] == "com.bujiuzhi.cardlens"
        and info["CFBundleShortVersionString"] == version,
        "应用标识或版本不符",
    )
    binary = app / "Contents/MacOS/cardlens"
    check(read("lipo", "-archs", binary) == "arm64", "架构不符")
    return sha(binary)


def prepare(previous):
    if not archive.exists():
        run(
            "npm",
            "run",
            "package:update",
            "--",
            *([] if os.environ.get("APPLE_SIGNING_IDENTITY") else ["--adhoc"]),
        )
    verifier = [
        "cargo",
        "run",
        "--quiet",
        "--locked",
        "--manifest-path",
        "src-tauri/Cargo.toml",
        "--example",
        "verify_update",
        "--",
        archive,
    ]
    run(*verifier)
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        stage = Path(tmp) / "stage"
        mount = Path(tmp) / "mount"
        stage.mkdir()
        mount.mkdir()
        run("tar", "-xzf", archive, "-C", stage)
        app = stage / "CardLens.app"
        binary = bundle(app)
        if previous:
            run(*verifier, previous, app / "Contents/MacOS/cardlens")
        (stage / "Applications").symlink_to("/Applications")
        if not dmg.exists():
            run(
                "hdiutil",
                "create",
                "-quiet",
                "-volname",
                "CardLens",
                "-fs",
                "HFS+",
                "-srcfolder",
                stage,
                "-format",
                "UDZO",
                dmg,
            )
        run(
            "hdiutil",
            "attach",
            "-quiet",
            "-readonly",
            "-nobrowse",
            "-noautoopen",
            "-mountpoint",
            mount,
            dmg,
        )
        try:
            check(
                os.readlink(mount / "Applications") == "/Applications",
                "安装快捷方式错误",
            )
            check(bundle(mount / "CardLens.app") == binary, "安装镜像与更新包内容不符")
        finally:
            run("hdiutil", "detach", "-quiet", mount)
    content = "".join(f"{sha(p)}  {p.name}\n" for p in (dmg, archive, signature))
    if sums.exists():
        check(sums.read_text() == content, "候选文件已变动，请重新核对")
    else:
        sums.write_text(content)
    print("本机验签、DMG 挂载和程序一致性检查通过", tag, flush=True)


def release():
    return next(
        (
            r
            for r in json.loads(
                read("gh", "api", "repos/" + repo + "/releases?per_page=100")
            )
            if r["tag_name"] == tag
        ),
        None,
    )


def verify(r, files):
    check(r and not r["prerelease"], "未找到对应发行版")
    expected = {p.name: (p.stat().st_size, "sha256:" + sha(p)) for p in files}
    actual = {
        a["name"]: (a["size"], a.get("digest"))
        for a in r["assets"]
        if a["state"] == "uploaded"
    }
    check(
        expected == actual and len(r["assets"]) == len(files),
        "远端附件名称、大小或摘要与本机不一致",
    )
    print("GitHub 附件校验通过", r["html_url"], flush=True)


def main():
    options = argparse.ArgumentParser()
    mode = options.add_mutually_exclusive_group()
    mode.add_argument("--draft", action="store_true")
    mode.add_argument("--publish", action="store_true")
    options.add_argument("--previous", type=Path, help="较早的 CardLens.app，仅读取")
    platforms = options.add_mutually_exclusive_group()
    platforms.add_argument(
        "--both", action="store_true", help="串行构建 Mac 和 Windows 并核验两端"
    )
    platforms.add_argument(
        "--windows-only", action="store_true", help="只生成并校验 Windows 包，不上传"
    )
    args = options.parse_args()
    check(
        read("uname", "-m") == "arm64" and read("uname") == "Darwin",
        "仅支持 Apple 芯片 Mac",
    )
    if args.windows_only:
        check(not (args.publish or args.draft), "Windows 单端命令仅供本机验收")
        prepare_windows(directory, version)
        return
    previous = args.previous or Path("/Applications/CardLens.app")
    if args.draft or args.publish or args.previous:
        check(previous.is_dir(), "请用 --previous 指定上个版本的应用")
    prepare(previous if previous.is_dir() else None)
    # 两端共用 dist。Mac 完成后再运行 cargo-xwin，Windows 安装包本身兼作升级包。
    files = [dmg, archive, signature, sums]
    if args.both:
        files.extend(prepare_windows(directory, version))
    if not (args.publish or args.draft):
        return
    check(not read("git", "status", "--porcelain"), "请先提交并推送当前版本")
    commit = read("git", "rev-parse", "HEAD")
    check(
        read("gh", "api", f"repos/{repo}/commits/main", "--jq", ".sha") == commit,
        "远端 main 与本地版本不一致",
    )
    notes = directory / "notes.md"
    check(
        notes.is_file() and notes.read_text().strip(),
        "请在对应版本的目录中准备 notes.md",
    )
    r = release()
    if not r:
        run(
            "gh",
            "release",
            "create",
            tag,
            "--repo",
            repo,
            "--draft",
            "--target",
            commit,
            "--title",
            f"牌镜 {tag} · macOS Apple Silicon"
            + (" / Windows x64" if args.both else ""),
            "--notes-file",
            notes,
            *files,
        )
        r = release()
    check(
        r and r["draft"] and r["target_commitish"] == commit,
        "已有同名发行或草稿提交不符，停止操作",
    )
    check(r["body"].strip() == notes.read_text().strip(), "草稿说明不一致")
    verify(r, files)
    if args.publish:
        run("gh", "release", "edit", tag, "--repo", repo, "--draft=false", "--latest")
        latest = json.loads(read("gh", "api", f"repos/{repo}/releases/latest"))
        check(latest["tag_name"] == tag and not latest["draft"], "最新正式版尚未生效")
        verify(latest, files)
        check(
            read("gh", "api", f"repos/{repo}/commits/{tag}", "--jq", ".sha") == commit,
            "标签目标不符",
        )


if __name__ == "__main__":
    main()
