// 前端只传用户看过的版本号。下载位置由后端根据正式发行标签和本机架构确定。
use crate::session::Table;
use reqwest::{Client, StatusCode};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager};
use tauri_plugin_updater::{Error as UpdateError, UpdaterExt};
const API: &str = "https://api.github.com";
const HOST: &str = "https://github.com";
const MISSING: &str = "本机对应的签名更新包尚未发布，请稍后检查或查看发行页。";
const VERIFY: &str = "更新包签名或版本校验失败，已停止安装。请重新下载。";

const REPO: &str = "bujiuzhi/CardLens";
const NETWORK: &str = "无法连接 GitHub，请检查网络后重试。";
const INVALID: &str = "发行信息格式异常，暂时无法判断版本。";
const UNAVAILABLE: &str = "发行仓库暂不可用，请稍后重试。";

#[derive(Deserialize)]
struct Asset {
    name: String,
}
#[derive(Deserialize, Default)]
struct Release {
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    assets: Vec<Asset>,
    tag_name: String,
    draft: bool,
    prerelease: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "camelCase")]
enum Status {
    Available { version: String },
    Current,
    Empty,
}

fn compare(current: &Version, release: &Release) -> Result<Status, &'static str> {
    let tag = release
        .tag_name
        .strip_prefix('v')
        .unwrap_or(&release.tag_name);
    let remote = Version::parse(tag).map_err(|_| INVALID)?;
    if release.draft || release.prerelease || !remote.pre.is_empty() {
        return Err(INVALID);
    }
    if remote.cmp_precedence(current).is_gt() {
        Ok(Status::Available {
            version: remote.to_string(),
        })
    } else {
        Ok(Status::Current)
    }
}

fn release_client() -> Result<Client, &'static str> {
    Client::builder()
        .user_agent("CardLens")
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| NETWORK)
}

async fn latest(current: &Version) -> Result<Option<Release>, &'static str> {
    let client = release_client()?;
    let api = format!("{API}/repos/{REPO}");
    let response = client
        .get(format!("{api}/releases/latest"))
        .send()
        .await
        .ok();
    resolve_latest(&client, current, response).await
}

async fn resolve_latest(
    client: &Client,
    current: &Version,
    response: Option<reqwest::Response>,
) -> Result<Option<Release>, &'static str> {
    if let Some(response) = response {
        match response.status() {
            StatusCode::OK => {
                return response
                    .json::<Release>()
                    .await
                    .map(Some)
                    .map_err(|_| INVALID)
            }
            StatusCode::NOT_FOUND => {
                // 私有、已删除和从未发布都会返回 404，单独确认仓库可见性。
                let repo = client
                    .get(format!("{API}/repos/{REPO}"))
                    .send()
                    .await
                    .map_err(|_| NETWORK)?;
                return if repo.status() == StatusCode::OK {
                    Ok(None)
                } else {
                    Err(UNAVAILABLE)
                };
            }
            StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => (),
            status if status.is_server_error() => (),
            _ => return Err(UNAVAILABLE),
        }
    }
    // API 不可用时读取官方 Latest 跳转，不跟随跳转，也不从网页解析任意下载地址。
    let page = client
        .get(format!("{HOST}/{REPO}/releases/latest"))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if !page.status().is_redirection() {
        return Err("暂时无法检查更新，请稍后重试或查看发行页。");
    }
    let location = page
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or(INVALID)?;
    let mut release = from_location(location)?;
    if matches!(compare(current, &release)?, Status::Available { .. }) {
        if let Some(name) = artifact() {
            // 仅新版需要核实附件。HEAD 不下载更新包，安装仍走原有签名和版本校验。
            for name in [format!("{name}.sig"), name] {
                let response = client
                    .head(asset_url(&release, &name))
                    .send()
                    .await
                    .map_err(|_| NETWORK)?;
                match response.status() {
                    StatusCode::OK | StatusCode::FOUND => release.assets.push(Asset { name }),
                    StatusCode::NOT_FOUND => break,
                    _ => return Err(UNAVAILABLE),
                }
            }
        }
    }
    Ok(Some(release))
}

fn from_location(location: &str) -> Result<Release, &'static str> {
    let prefix = format!("/{REPO}/releases/tag/");
    let tag = location
        .strip_prefix(HOST)
        .unwrap_or(location)
        .strip_prefix(&prefix)
        .ok_or(INVALID)?;
    Ok(Release {
        tag_name: tag.to_owned(),
        ..Release::default()
    })
}

fn asset_url(r: &Release, name: &str) -> String {
    format!("{HOST}/{REPO}/releases/download/{}/{name}", r.tag_name)
}

fn artifact() -> Option<String> {
    let (os, ext) = match std::env::consts::OS {
        "macos" => ("darwin", "app.tar.gz"),
        "windows" => ("windows", "exe"),
        "linux" => ("linux", "AppImage"),
        _ => return None,
    };
    Some(format!("CardLens-{os}-{}.{ext}", std::env::consts::ARCH))
}

fn package(r: &Release) -> Option<String> {
    let name = artifact()?;
    let has = |n: &str| r.assets.iter().any(|a| a.name == n);
    if !has(&name) || !has(&format!("{name}.sig")) {
        return None;
    }
    Some(asset_url(r, &name))
}

fn supported(app: &AppHandle) -> bool {
    if tauri::is_dev()
        || cfg!(debug_assertions)
        || app
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|c| c["pubkey"].as_str())
            .is_none_or(|key| key.trim().is_empty())
    {
        return false;
    }
    #[cfg(target_os = "macos")]
    return std::env::current_exe()
        .is_ok_and(|e| e.parent().is_some_and(|p| p.ends_with("Contents/MacOS")));
    #[cfg(target_os = "linux")]
    return app.env().appimage.is_some();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    cfg!(windows)
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<serde_json::Value, String> {
    let current = &app.package_info().version;
    let release = latest(current).await?;
    let result = match &release {
        Some(r) => compare(current, r)?,
        None => Status::Empty,
    };
    let reason = if !supported(&app) {
        Some("当前为开发模式或不支持安装的应用，无法原地升级。")
    } else if release.as_ref().and_then(package).is_none() {
        Some(MISSING)
    } else {
        None
    };
    let notes = release
        .and_then(|r| r.body)
        .unwrap_or_default()
        .chars()
        .take(3000)
        .collect::<String>();
    Ok(
        serde_json::json!({"current":current.to_string(),"result":result,"notes":notes,"blocked":reason}),
    )
}

#[derive(Clone, Serialize)]
pub struct Progress {
    phase: &'static str,
    received: u64,
    total: Option<u64>,
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    window: tauri::WebviewWindow,
    version: String,
    progress: Channel<Progress>,
) -> Result<(), String> {
    if window.label() != "main" || !supported(&app) {
        return Err("此应用无法原地升级。".into());
    }
    let table = app.state::<Table>();
    let lease = table.begin_update()?;
    let send = |phase, received, total| {
        let _ = progress.send(Progress {
            phase,
            received,
            total,
        });
    };
    send("checking", 0, None);
    let release = latest(&app.package_info().version).await?.ok_or(MISSING)?;
    if compare(&app.package_info().version, &release)?
        != (Status::Available {
            version: version.clone(),
        })
    {
        return Err("发行版本已变化，请重新检查更新。".into());
    }
    let url = package(&release).ok_or(MISSING)?;
    // 只读取同一发行目录下的签名，拒绝异常大小的响应。安装器强制检查签名中的版本。
    let mut response = Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(20))
        .user_agent("CardLens")
        .build()
        .map_err(|_| NETWORK)?
        .get(format!("{url}.sig"))
        .send()
        .await
        .map_err(|_| NETWORK)?
        .error_for_status()
        .map_err(|_| MISSING)?;
    let mut signature = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if signature.len() + chunk.len() > 8192 {
            return Err(VERIFY.into());
        }
        signature.extend_from_slice(&chunk);
    }
    let sig = std::str::from_utf8(&signature).map_err(|_| VERIFY)?.trim();
    let updater = app
        .updater_builder()
        .configure_client(|c| c.https_only(true).timeout(Duration::from_secs(600)))
        .build()
        .map_err(|_| "无法确认应用安装位置，请从本机应用目录直接启动后重试。")?;
    let update = updater
        .restore_update(serde_json::json!({"version":version,"url":url,"signature":sig}))
        .map_err(|_| INVALID)?
        .ok_or(INVALID)?;
    let mut n = 0;
    let mut last = std::time::Instant::now();
    send("downloading", 0, None);
    let data = update
        .download(
            |len, total| {
                n += len as u64;
                if last.elapsed() >= Duration::from_millis(100) || total == Some(n) {
                    send("downloading", n, total);
                    last = std::time::Instant::now();
                }
            },
            || send("verifying", 0, None),
        )
        .await
        .map_err(|e| match e {
            UpdateError::Reqwest(_) | UpdateError::Network(_) => NETWORK,
            _ => VERIFY,
        })?;
    lease.installing();
    send("installing", 0, None);
    update
        .install(data)
        .map_err(|_| "安装失败，请检查可用空间及应用目录写入权限，或从发行页手动安装。")?;
    // Tauri 退出清理阶段释放单实例锁，避免替换过程中提前启动第二个进程。
    app.restart()
}

#[tauri::command]
pub async fn open_release() -> Result<(), String> {
    open::that(format!("https://github.com/{REPO}/releases/latest"))
        .map_err(|_| "无法打开浏览器，请检查默认浏览器设置。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fallback_only_accepts_repo_stable_tags() {
        let current = Version::new(0, 1, 1);
        let check = |location: &str| compare(&current, &from_location(location)?);
        assert_eq!(
            check(&format!("/{REPO}/releases/tag/v0.1.1")),
            Ok(Status::Current)
        );
        for location in [
            format!("https://example.org/{REPO}/releases/tag/v9.0.0"),
            format!("{HOST}/other/repo/releases/tag/v9.0.0"),
            format!("{HOST}/{REPO}/releases/tag/v9.0.0-beta"),
            format!("{HOST}/{REPO}/releases/tag/v9.0.0/other"),
        ] {
            assert_eq!(check(&location), Err(INVALID));
        }
    }

    #[test]
    #[ignore = "模拟 API 受限，联网验证真实 GitHub 发行页和本机附件"]
    fn public_fallback() {
        tauri::async_runtime::block_on(async {
            let client = release_client().unwrap();
            for code in [403, 429] {
                let response = tauri::http::Response::builder()
                    .status(code)
                    .body("")
                    .unwrap();
                let current = Version::new(0, 1, 0);
                let r = resolve_latest(&client, &current, Some(response.into()))
                    .await
                    .unwrap()
                    .unwrap();
                assert!(matches!(
                    compare(&current, &r),
                    Ok(Status::Available { .. })
                ));
                assert!(package(&r).is_some());
                println!("API {code} -> {}", r.tag_name);
            }
        });
    }

    #[test]
    fn needs_matching_pair() {
        let name = artifact().unwrap();
        let mut r = Release {
            tag_name: "v0.2.0".into(),
            ..Release::default()
        };
        r.assets.push(Asset { name: name.clone() });
        r.assets.push(Asset {
            name: "other.sig".into(),
        });
        assert!(package(&r).is_none());
        r.assets.push(Asset {
            name: format!("{name}.sig"),
        });
        assert_eq!(
            package(&r).unwrap(),
            format!("{HOST}/{REPO}/releases/download/v0.2.0/{name}")
        );
    }
    #[test]
    fn stable_only() {
        let version = Version::parse("1.9.0").unwrap();
        let check = |tag: &str| {
            compare(
                &version,
                &Release {
                    tag_name: tag.into(),
                    prerelease: false,
                    ..Release::default()
                },
            )
        };
        assert_eq!(
            check("v1.10.0"),
            Ok(Status::Available {
                version: "1.10.0".into()
            })
        );
        for tag in ["1.9.0", "v1.8.9", "1.9.0+build.3"] {
            assert_eq!(check(tag), Ok(Status::Current))
        }
        for tag in ["latest", "v2.0.0-beta.1", "v2.0.0/other"] {
            assert_eq!(check(tag), Err(INVALID))
        }
    }
    #[test]
    #[ignore = "需要联网访问 GitHub 公开 API"]
    fn public_endpoint() {
        if let Some(r) = tauri::async_runtime::block_on(latest(&Version::new(0, 1, 0))).unwrap() {
            compare(&Version::new(0, 1, 0), &r).unwrap();
        }
    }
}
