"""一次性配置 macOS 发布身份，不允许重置、替换已有密钥。"""

import os
import pty
import secrets
import select
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

os.umask(0o077)
root = Path.home() / ".tauri/cardlens"
key = root / "updater.key"
helper = root / "release-key"
node = shutil.which("node")
cli = Path("node_modules/@tauri-apps/cli/tauri.js").resolve()
if not node or not cli.is_file():
    raise SystemExit("请先安装开发依赖")
if (
    root.exists()
    or subprocess.run(
        [
            "security",
            "find-generic-password",
            "-s",
            "com.bujiuzhi.cardlens.release",
            "-a",
            "updater.key",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    ).returncode
    == 0
):
    raise SystemExit("已有签名目录或钥匙串条目，停止初始化")
root.parent.mkdir(mode=0o700, exist_ok=True)
with tempfile.TemporaryDirectory(dir=root.parent) as tmp:
    folder = Path(tmp)
    subprocess.run(
        ["swiftc", "tools/release-key.swift", "-o", folder / helper.name], check=True
    )
    # 只向交互式密码提示写入随机口令，不传命令行参数，不记录终端内容。
    args = [node, str(cli), "signer", "generate", "-w", str(folder / key.name)]
    pid, fd = pty.fork()
    if not pid:
        os.execv(node, args)
    password = secrets.token_urlsafe(48).encode("ascii")

    def expect(prompt):
        buf = b""
        deadline = time.monotonic() + 15
        while prompt not in buf:
            if time.monotonic() > deadline or not select.select([fd], [], [], 12)[0]:
                raise RuntimeError("等待密码提示超时")
            part = os.read(fd, 1024)
            if not part:
                raise RuntimeError("签名工具未能打开交互终端")
            buf = (buf + part)[-4096:]

    try:
        for prompt in (b"Password: ", b"Password (one more time): "):
            expect(prompt)
            os.write(fd, password + b"\n")
        # macOS 在退出前会等待终端缓冲区排空。只消费输出，不回显到日志。
        deadline = time.monotonic() + 60
        while True:
            if time.monotonic() > deadline:
                raise RuntimeError("生成密钥超时")
            if not select.select([fd], [], [], 1)[0]:
                continue
            try:
                if not os.read(fd, 4096):
                    break
            except OSError:
                break
        if os.waitpid(pid, 0)[1] != 0:
            raise RuntimeError("创建加密密钥失败")
    finally:
        os.close(fd)
    if not (folder / "updater.key.pub").is_file():
        raise RuntimeError("缺少公钥")
    root.mkdir(mode=0o700)
    for name in ["updater.key", "updater.key.pub", "release-key"]:
        (folder / name).rename(root / name)
    key.chmod(0o600)
    helper.chmod(0o700)
    subprocess.run([helper, "init"], input=password, check=True)
    print("已创建加密更新密钥和独立钥匙串条目")
