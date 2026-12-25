// 使用与更新器相同的库，在上传前复核签名及被签名的版本。
use base64::prelude::*;
use minisign_verify::{PublicKey, Signature};
use std::{env, fs};
fn main() {
    let file = env::args().nth(1).expect("缺少包路径");
    let cfg: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let decode =
        |s: &str| String::from_utf8(BASE64_STANDARD.decode(s.trim()).expect("无效编码")).unwrap();
    let public = PublicKey::decode(&decode(
        cfg["plugins"]["updater"]["pubkey"].as_str().unwrap(),
    ))
    .expect("无效公钥");
    let signature = Signature::decode(&decode(&fs::read_to_string(format!("{file}.sig")).unwrap()))
        .expect("无效签名");
    public
        .verify(&fs::read(&file).unwrap(), &signature, true)
        .expect("签名校验失败");
    let version = signature
        .trusted_comment()
        .split('\t')
        .find_map(|f| f.strip_prefix("version:"));
    assert_eq!(
        version,
        Some(env!("CARGO_PKG_VERSION")),
        "签名版本与客户端不符"
    );
    #[cfg(target_os = "macos")]
    if let Some(previous) = env::args().nth(2) {
        trial(
            &file,
            &previous,
            &env::args().nth(3).expect("缺少对照程序路径"),
        )
        .expect("临时副本升级失败");
    }
}

// 对上一版只执行读取和复制，更新器的写入目标固定在新建的临时目录。
#[cfg(target_os = "macos")]
fn trial(archive: &str, previous: &str, expected: &str) -> Result<(), Box<dyn std::error::Error>> {
    use std::{path::Path, process::Command};
    use tauri_plugin_updater::UpdaterExt;
    let folder = tempfile::tempdir()?;
    let app = folder.path().canonicalize()?.join("CardLens.app");
    if !Command::new("ditto")
        .arg(previous)
        .arg(&app)
        .status()?
        .success()
    {
        return Err("无法复制旧版".into());
    }
    let version = || -> Result<semver::Version, Box<dyn std::error::Error>> {
        let output = Command::new("plutil")
            .args(["-extract", "CFBundleShortVersionString", "raw", "-o", "-"])
            .arg(app.join("Contents/Info.plist"))
            .output()?;
        Ok(std::str::from_utf8(&output.stdout)?.trim().parse()?)
    };
    let old = version()?;
    let new = env!("CARGO_PKG_VERSION");
    let mut context = tauri::generate_context!();
    context.package_info_mut().version = old.clone();
    context.config_mut().identifier = "com.bujiuzhi.cardlens.preflight".into();
    context.config_mut().app.windows.clear();
    let mut host = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)?;
    host.set_activation_policy(tauri::ActivationPolicy::Prohibited);
    let binary = app.join("Contents/MacOS/cardlens");
    let updater = host.updater_builder().executable_path(&binary).build()?;
    let signature = fs::read_to_string(format!("{archive}.sig"))?;
    let update=updater.restore_update(serde_json::json!({
        "version":new, "signature":signature.trim(),
        "url":format!("https://github.com/bujiuzhi/CardLens/releases/download/v{new}/CardLens-darwin-aarch64.app.tar.gz")
    }))?.ok_or("验收起点必须早于候选版本")?;
    update.install(fs::read(archive)?)?;
    assert_eq!(version()?.to_string(), new);
    assert!(
        fs::read(&binary)? == fs::read(Path::new(expected))?,
        "安装结果与候选包不一致"
    );
    assert!(Command::new("codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(&app)
        .status()?
        .success());
    println!("上一版临时副本升级通过 {old} → {new}");
    Ok(())
}
