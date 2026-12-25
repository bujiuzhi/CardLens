"""在 Mac 上构建 Windows NSIS 安装包，并校验安装程序以及内部主程序。"""

import os
import shutil
import struct
import subprocess
import zlib
from hashlib import sha256
from pathlib import Path

target = "x86_64-pc-windows-msvc"
tools = Path("artifacts/toolchain").resolve()


def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def build():
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("APPLE_", "TAURI_SIGNING_"))
    }
    prefix = Path(env.get("HOMEBREW_PREFIX", "/opt/homebrew"))
    # 仅为交叉编译子进程设置工具路径，避免影响 Mac 原生构建。
    env.update(
        PATH=f"{tools}/xwin/bin:{prefix}/opt/llvm/bin:{prefix}/opt/lld/bin:{env['PATH']}",
        XWIN_CACHE_DIR=str(tools / "sdk"),
        XWIN_ARCH="x86_64",
    )
    for command in ["cargo-xwin", "clang-cl", "lld-link", "makensis"]:
        check(
            shutil.which(command, path=env["PATH"]),
            f"缺少 {command}，请按 README 配置本机工具链",
        )
    subprocess.run(
        [
            "npm",
            "run",
            "tauri",
            "--",
            "build",
            "--target",
            target,
            "--runner",
            "cargo-xwin",
            "--bundles",
            "nsis",
            "--config",
            '{"bundle":{"active":true,"targets":["nsis"]}}',
            "--",
            "--locked",
        ],
        env=env,
        check=True,
    )


def check_version(data, version):
    # VS_FIXEDFILEINFO 中的文件版本和产品版本均为两个高低位分组的 DWORD。
    major, minor, patch = map(int, version.split("."))
    ms, ls = major << 16 | minor, patch << 16
    start = data.index(b"\xbd\x04\xef\xfe")
    check(
        struct.unpack_from("<4I", data, start + 8) == (ms, ls, ms, ls),
        "Windows 程序版本与发布版本不符",
    )


def verify_nsis(installer, binary, version):
    data = installer.read_bytes()
    header = data.index(b"\xef\xbe\xad\xdeNullsoftInst") - 4
    size = struct.unpack_from("<I", data, header + 24)[0]
    check(header >= 512 and header + size == len(data), "NSIS 长度不正确")
    check(
        zlib.crc32(data[512:-4]) == struct.unpack_from("<I", data, len(data) - 4)[0],
        "NSIS CRC 不匹配",
    )
    seven = shutil.which("7zz") or tools / "7zz"
    exe = subprocess.check_output([seven, "x", "-so", installer, "cardlens.exe"])
    pe = struct.unpack_from("<I", exe, 60)[0]
    check(
        exe.startswith(b"MZ")
        and exe[pe : pe + 6] == b"PE\0\0\x64\x86"
        and exe[pe + 24 : pe + 26] == b"\x0b\x02",
        "内部程序不是 Windows x64 PE32+",
    )
    check_version(data[:header], version)
    check_version(exe, version)
    original = binary.read_bytes()
    # Tauri 给安装包中的主程序写入 NSIS 类型标记，只接受这一处差异。
    marker = b"__TAURI_BUNDLE_TYPE_VAR_UNK"
    check(
        exe == original
        or (
            original.count(marker) == 1
            and exe == original.replace(marker, b"__TAURI_BUNDLE_TYPE_VAR_NSS")
        ),
        "安装包内程序与构建结果不一致",
    )
    print("Windows x64 安装包长度、CRC、PE 架构、版本及主程序比对通过", flush=True)


def prepare_windows(directory, version):
    check(
        not os.environ.get("CARGO_TARGET_DIR"), "Windows 打包使用项目默认 target 目录"
    )
    dest = directory / "CardLens-windows-x86_64.exe"
    sig = dest.with_suffix(".exe.sig")
    sums = directory / "SHA256SUMS-Windows.txt"
    directory.mkdir(parents=True, exist_ok=True)
    output = Path("src-tauri/target") / target / "release"
    if not dest.exists():
        check(not sig.exists(), "发现孤立签名，停止打包")
        build()
        setup = output / "bundle/nsis" / f"CardLens_{version}_x64-setup.exe"
        with setup.open("rb") as source, dest.open("xb") as out:
            shutil.copyfileobj(source, out)
    verify_nsis(dest, output / "cardlens.exe", version)
    if not sig.exists():
        store = Path.home() / ".tauri/cardlens"
        signer = store / "release-key-windows"
        if not signer.exists():
            signer = store / "release-key"
        subprocess.run([signer, "sign", version, dest.resolve()], check=True)
    subprocess.run(
        [
            "cargo",
            "run",
            "--quiet",
            "--locked",
            "--manifest-path",
            "src-tauri/Cargo.toml",
            "--example",
            "verify_update",
            "--",
            dest,
        ],
        check=True,
    )
    content = "".join(
        f"{sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in (dest, sig)
    )
    if sums.exists():
        check(sums.read_text() == content, "Windows 候选产物已变动")
    else:
        sums.write_text(content)
    return [dest, sig, sums]
