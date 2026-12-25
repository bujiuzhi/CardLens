"""macOS 隔离升级验收。临时源码副本只注入本机 HTTPS 源、测试证书和 WebView 驱动。"""

import hashlib
import http.server
import json
import os
import platform
import plistlib
import secrets
import shutil
import ssl
import subprocess
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / "node_modules/.bin/tauri"
TARGET = ROOT / "src-tauri/target"
NEW = "0.2.0"
ARCH = "aarch64" if platform.machine() == "arm64" else "x86_64"
NAME = f"CardLens-darwin-{ARCH}.app.tar.gz"


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def serve(tmp):
    # 只在本次进程和测试应用内信任临时 CA，不改系统钥匙串。
    def cert(*args):
        run("openssl", *args, cwd=tmp, stderr=subprocess.DEVNULL)

    cert(
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=CardLens QA CA",
        "-keyout",
        "ca.key",
        "-out",
        "ca.pem",
    )
    cert(
        "req",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-subj",
        "/CN=localhost",
        "-keyout",
        "tls.key",
        "-out",
        "tls.csr",
    )
    (tmp / "ext").write_text(
        "subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n"
    )
    cert(
        "x509",
        "-req",
        "-in",
        "tls.csr",
        "-CA",
        "ca.pem",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-days",
        "1",
        "-extfile",
        "ext",
        "-out",
        "tls.crt",
    )

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            prefix = "/bujiuzhi/CardLens/releases/download/v" + NEW + "/"
            if self.path == "/repos/bujiuzhi/CardLens/releases/latest":
                data = json.dumps(
                    {
                        "tag_name": "v" + NEW,
                        "draft": False,
                        "prerelease": False,
                        "assets": [{"name": n} for n in (NAME, NAME + ".sig")],
                    }
                ).encode()
            elif self.path == prefix + NAME + ".sig":
                data = (tmp / (NAME + ".sig")).read_bytes()
            elif self.path == prefix + NAME:
                self.server.requests += 1
                data = (tmp / NAME).read_bytes()
                if self.server.requests == 1:
                    data = data[:-1] + bytes([data[-1] ^ 1])
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.requests = 0
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(tmp / "tls.crt", tmp / "tls.key")
    server.socket = ctx.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def prepare(tmp, origin):
    src = tmp / "src-tauri"
    shutil.copytree(
        ROOT / "src-tauri",
        src,
        ignore=shutil.ignore_patterns("gen", "target", "examples"),
    )
    shutil.copytree(ROOT / "dist", tmp / "dist")
    # 使用开发依赖缓存，只对本测试应用模拟客户构建的断言配置。
    manifest = src / "Cargo.toml"
    cargo = manifest.read_text()
    profile = "[profile.dev.package.cardlens]"
    assert cargo.count(profile) == 1, "找不到验收应用的编译配置"
    manifest.write_text(
        cargo.replace(profile, profile + "\ndebug-assertions = false")
        + "\n[[bin]]\nname='cardlens-qa'\npath='src/main.rs'\n"
    )
    updates = src / "src/updates.rs"
    s = (
        updates.read_text()
        .replace("https://api.github.com", origin)
        .replace("https://github.com", origin)
    )
    trust = '.no_proxy().tls_certs_merge([reqwest::Certificate::from_pem(include_bytes!("../../ca.pem")).unwrap()]).https_only(true)'
    updates.write_text(s.replace(".https_only(true)", trust))
    shutil.copy(ROOT / "tools/upgrade.js", tmp / "upgrade.js")
    main = src / "src/main.rs"
    s = main.read_text().replace(
        "capture::sources,", "qa_frame,qa_profile,qa_report,capture::sources,"
    )
    s = s.replace(
        ".setup(|app| {",
        """.on_page_load(|w,e| {
        if w.label()=="main" && e.event()==tauri::webview::PageLoadEvent::Finished {
            w.eval(include_str!("../../upgrade.js")).unwrap();
        }
    }).setup(|app| {
        let handle=app.handle().clone();
        std::thread::spawn(move|| {std::thread::sleep(std::time::Duration::from_secs(70));handle.exit(2);});
    """,
    )
    main.write_text(
        s
        + """
const ROOT:&str=env!("CARGO_MANIFEST_DIR");
#[tauri::command]
fn qa_profile() -> serde_json::Value {
 serde_json::from_slice(&std::fs::read(format!("{ROOT}/../profile.json")).unwrap()).unwrap()
}
#[tauri::command]
fn qa_frame()->String {
 use base64::prelude::*;
 format!("data:image/png;base64,{}",BASE64_STANDARD.encode(std::fs::read(format!("{ROOT}/../frame.png")).unwrap()))
}
#[tauri::command]
fn qa_report(app:tauri::AppHandle,message:String,done:bool){
 use std::io::Write;
 let mut file=std::fs::OpenOptions::new().append(true).create(true).open(format!("{ROOT}/../report")).unwrap();
 writeln!(file,"{} {}",std::process::id(),message.replace('\\n'," ")).unwrap();
 if done{app.exit(0)}
}
"""
    )
    return src


def build(tmp, src, identifier, version):
    cfg = json.loads((src / "tauri.conf.json").read_text())
    cfg.update(version=version, identifier=identifier, productName="CardLensQA")
    cfg["app"]["windows"][0]["visible"] = False
    cfg["plugins"]["updater"]["pubkey"] = (tmp / "test.key.pub").read_text().strip()
    (src / "tauri.conf.json").write_text(json.dumps(cfg))
    run(
        "cargo",
        "build",
        "--locked",
        "--features",
        "tauri/custom-protocol",
        "--target-dir",
        TARGET,
        cwd=src,
    )
    app = tmp / "CardLensQA.app"
    mac = app / "Contents/MacOS"
    mac.mkdir(parents=True, exist_ok=True)
    shutil.copy2(TARGET / "debug/cardlens-qa", mac / "cardlens")
    (app / "Contents/Info.plist").write_bytes(
        plistlib.dumps(
            {
                "CFBundleIdentifier": identifier,
                "CFBundleName": "CardLensQA",
                "CFBundleExecutable": "cardlens",
                "CFBundlePackageType": "APPL",
                "CFBundleVersion": version,
                "CFBundleShortVersionString": version,
                "LSUIElement": True,
            }
        )
    )
    run("codesign", "--force", "--sign", "-", app)
    return app


def verify(tmp, app, identifier, server):
    binary = app / "Contents/MacOS/cardlens"
    log = tmp / "report"
    root = Path.home() / "Library/Application Support" / identifier

    def hashes():
        return {
            f.relative_to(root): hashlib.sha256(f.read_bytes()).hexdigest()
            for f in root.rglob("*")
            if f.is_file()
        }

    before = None
    with subprocess.Popen([binary]) as child:
        for _ in range(650):
            time.sleep(0.1)
            if not log.exists():
                if child.poll() is not None:
                    raise RuntimeError("旧版提前退出")
                continue
            rows = log.read_text().splitlines()
            if not rows:
                continue
            if "失败" in rows[-1]:
                raise RuntimeError(rows[-1])
            if before is None:
                before = hashes()
                assert len(before) > 1
                run(binary, timeout=5)
                assert child.poll() is None
            if len(rows) >= 3:
                old, failed, new = rows
                assert "拒绝损坏包" in failed and server.requests == 2
                pid, v, data = old.split(" ", 2)
                pid2, v2, data2 = new.split(" ", 2)
                assert pid != pid2 and v == "0.1.0" and v2 == NEW and data == data2
                assert child.wait(timeout=5) == 0
                assert (
                    before == hashes() and len(before) == json.loads(data)["count"] + 1
                )
                run("codesign", "--verify", app)
                print(
                    f"通过 {v} → {v2}，PID {pid} → {pid2}，单实例、拒绝损坏包、重试、重启、自动检查偏好和快捷键保留，数据库及 {len(before) - 1} 张模板逐文件 SHA-256 一致，识别 {len(json.loads(data)['hits'])} 张一致"
                )
                return
        raise TimeoutError(log.read_text()[:150] if log.exists() else "无 WebView 回报")


def main(tmp, identifier):
    os.umask(0o077)
    if (ROOT / "artifacts/profile.json").exists() and (
        ROOT / "captures/live2/010.png"
    ).exists():
        print("使用本机实拍样本")
        shutil.copy(ROOT / "artifacts/profile.json", tmp / "profile.json")
        shutil.copy(ROOT / "captures/live2/010.png", tmp / "frame.png")
    else:
        print("未找到配对实拍样本，使用程序生成的识别图案")
        (tmp / "profile.json").write_text("null")
    server = serve(tmp)
    password = secrets.token_urlsafe(32)
    key = tmp / "test.key"
    if subprocess.call(
        [CLI, "signer", "generate", "--ci", "-p", password, "-w", key],
        stdout=subprocess.DEVNULL,
    ):
        raise RuntimeError("临时加密密钥生成失败")
    src = prepare(tmp, f"https://127.0.0.1:{server.server_port}")
    app = build(tmp, src, identifier, NEW)
    run(
        "tar",
        "-czf",
        NAME,
        app.name,
        cwd=tmp,
        env=dict(os.environ, COPYFILE_DISABLE="1"),
    )
    run(
        CLI,
        "signer",
        "sign",
        "--app-version",
        NEW,
        "-f",
        key,
        tmp / NAME,
        env=dict(os.environ, TAURI_SIGNING_PRIVATE_KEY_PASSWORD=password),
        stdout=subprocess.DEVNULL,
    )
    build(tmp, src, identifier, "0.1.0")
    verify(tmp, app, identifier, server)


if __name__ == "__main__":
    assert platform.system() == "Darwin"
    # 使用独立应用标识，升级前后访问同一个系统数据目录，仅回收本次临时数据。
    with (
        tempfile.TemporaryDirectory(prefix="cardlens-qa-") as tmp,
        tempfile.TemporaryDirectory(
            prefix="com.bujiuzhi.cardlens.qa",
            dir=Path.home() / "Library/Application Support",
        ) as data,
    ):
        main(Path(tmp).resolve(), Path(data).name)
