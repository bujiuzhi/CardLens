// SQLite 只保存经过校验的布局和模板索引，关联目录由内部行号生成。
use crate::{
    ledger::parse_label,
    vision::{self, Rect, Template},
};
use base64::prelude::*;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::Manager;

#[derive(Clone, Serialize, Deserialize)]
pub struct Profile {
    pub name: String,
    pub size: [u32; 2],
    pub rect: Rect,
    pub regions: [Rect; 5],
    pub templates: Vec<Template>,
}
impl Profile {
    pub fn validate(&self) -> Result<(), String> {
        let [w, h] = self.size;
        if w > 8192 || h > 8192 || w * h > 24000000 || self.templates.len() > 120 {
            return Err("配置尺寸或模板数量无效".into());
        }
        let (_, _, a, b) = self.rect.pixels(w, h)?;
        if a < 120 || b < 90 {
            return Err("牌桌范围过小".into());
        }
        for region in self.regions {
            region.pixels(a, b)?;
        }
        for t in &self.templates {
            if parse_label(&t.label).is_none() {
                return Err("未知牌面".into());
            }
        }
        Ok(())
    }
}
const FAIL: &str = "无法读写本地配置，请检查应用数据目录权限和磁盘空间。";
// 由宿主注入测试目录，WebView 无法指定文件路径。
pub struct ProfileRoot(pub PathBuf);
fn directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(root) = app.try_state::<ProfileRoot>() {
        return Ok(root.0.clone());
    }
    app.path().app_data_dir().map_err(|_| FAIL.into())
}
fn db(root: &Path) -> Result<Connection, String> {
    fs::create_dir_all(root).map_err(|_| FAIL)?;
    let conn = Connection::open(root.join("cardlens.db")).map_err(|_| FAIL)?;
    conn.execute_batch("PRAGMA foreign_keys=ON;")
        .map_err(|_| FAIL)?;
    let version: i32 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|_| FAIL)?;
    match version {
        0 => conn
            .execute_batch(
                "BEGIN;
 -- 唯一名称对应一套掼蛋布局；payload 保存归一化范围、原始尺寸和相对模板索引。
 CREATE TABLE game_profiles(id INTEGER PRIMARY KEY,name TEXT UNIQUE NOT NULL,payload TEXT NOT NULL);
 PRAGMA user_version=1;COMMIT;",
            )
            .map_err(|_| FAIL)?,
        1 => (),
        _ => return Err("配置来自其他版本，请升级后打开".into()),
    }
    Ok(conn)
}
fn save(root: &Path, mut p: Profile) -> Result<(), String> {
    p.validate()?;
    if p.name.trim().is_empty() || p.name.chars().count() > 40 {
        return Err("请输入 1 至 40 个字的配置名".into());
    }
    let mut conn = db(root)?;
    let tx = conn.transaction().map_err(|_| FAIL)?;
    if tx
        .execute(
            "INSERT OR IGNORE INTO game_profiles(name,payload) VALUES(?1,'')",
            [&p.name],
        )
        .map_err(|_| FAIL)?
        == 0
    {
        return Err("配置名已存在，请换一个名称另存".into());
    }
    let id = tx.last_insert_rowid();
    let folder = root.join("templates").join(id.to_string());
    fs::create_dir_all(&folder).map_err(|_| FAIL)?;
    let result = (|| {
        for (i, t) in p.templates.iter_mut().enumerate() {
            let img = vision::decode(&t.url, 160)?;
            if img.width() < 5 || img.height() < 7 {
                return Err("模板过小".to_string());
            }
            t.url = format!("{i}.png");
            img.save(folder.join(&t.url)).map_err(|_| FAIL)?;
        }
        let json = serde_json::to_string(&p).map_err(|_| FAIL)?;
        tx.execute(
            "UPDATE game_profiles SET payload=? WHERE id=?",
            params![json, id],
        )
        .map_err(|_| FAIL)?;
        tx.commit().map_err(|_| FAIL.to_string())
    })();
    if result.is_err() {
        for i in 0..p.templates.len() {
            let _ = fs::remove_file(folder.join(format!("{i}.png")));
        }
    }
    result
}
fn load(root: &Path, name: String) -> Result<Profile, String> {
    let (id, json): (i64, String) = db(root)?
        .query_row(
            "SELECT id,payload FROM game_profiles WHERE name=?",
            [name],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "无法找到该配置")?;
    let mut p: Profile = serde_json::from_str(&json).map_err(|_| "配置格式损坏")?;
    p.validate()?;
    for (i, t) in p.templates.iter_mut().enumerate() {
        if t.url != format!("{i}.png") {
            return Err("模板索引无效".into());
        }
        let bytes = fs::read(root.join("templates").join(id.to_string()).join(&t.url))
            .map_err(|_| "模板文件缺失")?;
        t.url = format!("data:image/png;base64,{}", BASE64_STANDARD.encode(bytes));
        vision::decode(&t.url, 160)?;
    }
    Ok(p)
}
#[tauri::command]
pub async fn profiles(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let conn = db(&directory(&app)?)?;
    let mut stmt = conn
        .prepare("SELECT name FROM game_profiles ORDER BY id DESC")
        .map_err(|_| FAIL)?;
    let rows = stmt.query_map([], |row| row.get(0)).map_err(|_| FAIL)?;
    rows.collect::<Result<_, _>>().map_err(|_| FAIL.into())
}
#[tauri::command]
pub async fn save_profile(app: tauri::AppHandle, profile: Profile) -> Result<(), String> {
    save(&directory(&app)?, profile)
}
#[tauri::command]
pub async fn load_profile(app: tauri::AppHandle, name: String) -> Result<Profile, String> {
    load(&directory(&app)?, name)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reopen() {
        let root = std::env::temp_dir().join(format!(
            "cl-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let all = Rect {
            x: 0.,
            y: 0.,
            w: 1.,
            h: 1.,
        };
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(12, 22)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let p = Profile {
            name: "验证".into(),
            rect: all,
            size: [1800, 1100],
            regions: [all; 5],
            templates: vec![Template {
                scope: Default::default(),
                label: "A".into(),
                url: format!(
                    "data:image/png;base64,{}",
                    BASE64_STANDARD.encode(png.into_inner())
                ),
            }],
        };
        save(&root, p.clone()).unwrap();
        assert!(save(&root, p.clone()).is_err());
        let saved = load(&root, p.name).unwrap();
        assert_eq!(saved.size, p.size);
        assert_eq!(saved.templates[0].url, p.templates[0].url);
        fs::remove_dir_all(root).unwrap();
    }
}
