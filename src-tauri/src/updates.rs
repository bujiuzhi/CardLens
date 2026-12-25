// 只查询公开发行信息。前端不能传入网络地址或系统打开命令。
use reqwest::{Client, StatusCode};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const REPO: &str = "bujiuzhi/CardLens";
const NETWORK: &str = "无法连接 GitHub，请检查网络后重试。";
const INVALID: &str = "发行信息格式异常，暂时无法判断版本。";
const UNAVAILABLE: &str = "发行仓库暂不可用，请稍后重试。";

#[derive(Deserialize)]
struct Release {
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

fn compare(current: &Version, release: Release) -> Result<Status, &'static str> {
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

async fn latest() -> Result<Status, &'static str> {
    let api = format!("https://api.github.com/repos/{REPO}");
    let client = Client::builder()
        .user_agent("CardLens")
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| NETWORK)?;
    let response = client
        .get(format!("{api}/releases/latest"))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    match response.status() {
        StatusCode::OK => {
            let release = response.json::<Release>().await.map_err(|_| INVALID)?;
            compare(
                &Version::parse(env!("CARGO_PKG_VERSION")).map_err(|_| INVALID)?,
                release,
            )
        }
        StatusCode::NOT_FOUND => {
            // 私有、已删除和从未发布都会返回 404，单独确认仓库可见性。
            let repo = client.get(api).send().await.map_err(|_| NETWORK)?;
            if repo.status() == StatusCode::OK {
                Ok(Status::Empty)
            } else {
                Err(UNAVAILABLE)
            }
        }
        StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => {
            Err("GitHub 暂时限制了请求，请稍后重试。")
        }
        _ => Err(UNAVAILABLE),
    }
}

#[tauri::command]
pub async fn check_update() -> Result<serde_json::Value, String> {
    let status = latest().await?;
    Ok(serde_json::json!({"current":env!("CARGO_PKG_VERSION"),"result":status}))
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
    fn stable_only() {
        let version = Version::parse("1.9.0").unwrap();
        let check = |tag: &str| {
            compare(
                &version,
                Release {
                    tag_name: tag.into(),
                    prerelease: false,
                    draft: false,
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
        println!("{:?}", tauri::async_runtime::block_on(latest()).unwrap());
    }
}
