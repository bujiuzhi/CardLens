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
const BACKUP_PREFIX: &str = "cardlens-v1-";
// 旧库只包含布局和索引。让 SQLite 生成一致快照，避免直接复制时遗漏日志中的事务。
fn backup_v1(root: &Path, conn: &Connection) -> Result<(), String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| FAIL)?
        .as_nanos();
    let path = root.join(format!("{BACKUP_PREFIX}{stamp}.db"));
    let fail = "无法备份旧配置，已停止升级。请检查磁盘空间和目录权限。";
    fs::File::create_new(&path).map_err(|_| fail)?;
    conn.execute("VACUUM INTO ?", [path.to_str().ok_or(fail)?])
        .map_err(|_| fail)?;
    let copy = Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| fail)?;
    let result: String = copy
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(|_| fail)?;
    if result != "ok" {
        return Err(fail.into());
    }
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .and_then(|f| f.sync_all())
        .map_err(|_| fail.into())
}
fn db(root: &Path) -> Result<Connection, String> {
    fs::create_dir_all(root).map_err(|_| FAIL)?;
    let path = root.join("cardlens.db");
    checked(&path)?;
    let mut conn = Connection::open(path).map_err(|_| FAIL)?;
    conn.execute_batch("PRAGMA foreign_keys=ON;")
        .map_err(|_| FAIL)?;
    let version = |c: &Connection| {
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))
            .map_err(|_| FAIL)
    };
    if version(&conn)? != 2 {
        // 仅迁移时串行，避免启动读取和设置页同时初始化。
        static MIGRATION: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = MIGRATION.lock().map_err(|_| FAIL)?;
        if version(&conn)? == 1 {
            backup_v1(root, &conn)?;
        }
        let tx = write_tx(&mut conn)?;
        let old = version(&tx)?;
        if old == 0 {
            tx.execute_batch("CREATE TABLE game_profiles(id INTEGER PRIMARY KEY,name TEXT UNIQUE NOT NULL,payload TEXT NOT NULL);").map_err(|_|FAIL)?;
        }
        if old == 0 || old == 1 {
            tx.execute_batch(
                "ALTER TABLE game_profiles ADD COLUMN removed INTEGER NOT NULL DEFAULT 0;
                CREATE TABLE file_jobs(id INTEGER PRIMARY KEY AUTOINCREMENT,n INTEGER NOT NULL);
                PRAGMA user_version=2;",
            )
            .map_err(|_| FAIL)?;
        } else if old != 2 {
            return Err("配置来自其他版本，请升级后打开".into());
        }
        tx.commit().map_err(|_| FAIL)?;
    }
    Ok(conn)
}
// 保存和删除跨越 SQLite 与文件系统。先持久化文件任务，再写文件；配置入库和
// 任务撤销同一事务提交。崩溃后只重试确有任务且没有任何配置引用的编号。
fn checked(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(m) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if m.file_attributes() & 0x400 != 0 {
                    return Err("不支持重解析点".into());
                }
            }
            if m.is_symlink() {
                return Err("不支持符号链接".into());
            }
            Ok(Some(m))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(FAIL.into()),
    }
}
fn template_dir(root: &Path, id: i64) -> Result<PathBuf, String> {
    let base = root.join("templates");
    checked(&base)?;
    let folder = base.join(id.to_string());
    checked(&folder)?;
    Ok(folder)
}
fn write_tx(conn: &mut Connection) -> Result<rusqlite::Transaction<'_>, String> {
    conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| FAIL.into())
}
fn cleanup(root: &Path, conn: &mut Connection) -> Result<(), String> {
    let tx = write_tx(conn)?;
    let jobs = tx
        .prepare(
            "SELECT id,n FROM file_jobs WHERE id>0 AND n BETWEEN 0 AND 120
         AND NOT EXISTS(SELECT 1 FROM game_profiles p WHERE p.id=file_jobs.id)",
        )
        .map_err(|_| FAIL)?
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|_| FAIL)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| FAIL)?;
    for (id, n) in jobs {
        let Ok(folder) = template_dir(root, id) else {
            continue;
        };
        // 不递归删除，不跟随链接，不清理目录中其他未知文件。
        let done = (0..n).all(|i| {
            let file = folder.join(format!("{i}.png"));
            match checked(&file) {
                Ok(None) => true,
                Ok(Some(m)) if m.is_file() => fs::remove_file(file).is_ok(),
                _ => false,
            }
        });
        if done {
            let _ = fs::remove_dir(folder);
            tx.execute("DELETE FROM file_jobs WHERE id=?", [id])
                .map_err(|_| FAIL)?;
        }
    }
    tx.commit().map_err(|_| FAIL.into())
}
fn reserve(root: &Path, conn: &mut Connection, n: usize) -> Result<i64, String> {
    let tx = write_tx(conn)?;
    let base = root.join("templates");
    checked(&base)?;
    fs::create_dir_all(&base).map_err(|_| FAIL)?;
    let mut id: i64 = tx
        .query_row(
            "SELECT MAX(COALESCE((SELECT MAX(id) FROM game_profiles),0),
        COALESCE((SELECT seq FROM sqlite_sequence WHERE name='file_jobs'),0))",
            [],
            |r| r.get(0),
        )
        .map_err(|_| FAIL)?;
    loop {
        id = id.checked_add(1).ok_or(FAIL)?;
        match fs::create_dir(base.join(id.to_string())) {
            Ok(()) => break,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err(FAIL.into()),
        }
    }
    tx.execute(
        "INSERT INTO file_jobs(id,n) VALUES(?,?)",
        params![id, n as i64],
    )
    .map_err(|_| FAIL)?;
    tx.commit().map_err(|_| FAIL)?;
    Ok(id)
}
const DUP: &str = "名称已存在，请使用其他名称或查看回收站";
fn validate_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() || name.chars().count() > 40 {
        return Err("请输入 1 至 40 个字的配置名".into());
    }
    Ok(())
}
fn save(root: &Path, mut p: Profile) -> Result<(), String> {
    p.validate()?;
    validate_name(&p.name)?;
    let mut conn = db(root)?;
    let id = reserve(root, &mut conn, p.templates.len())?;
    let result = (|| {
        let tx = write_tx(&mut conn)?;
        if tx
            .execute("DELETE FROM file_jobs WHERE id=?", [id])
            .map_err(|_| FAIL)?
            != 1
        {
            return Err("保存被中断，请重试".into());
        }
        if tx
            .execute(
                "INSERT OR IGNORE INTO game_profiles(id,name,payload) VALUES(?,?,'')",
                params![id, p.name],
            )
            .map_err(|_| FAIL)?
            == 0
        {
            return Err(DUP.into());
        }
        let folder = template_dir(root, id)?;
        for (i, t) in p.templates.iter_mut().enumerate() {
            let img = vision::decode(&t.url, 160)?;
            if img.width() < 5 || img.height() < 7 {
                return Err("模板过小".into());
            }
            t.url = format!("{i}.png");
            let mut out = fs::File::create_new(folder.join(&t.url)).map_err(|_| FAIL)?;
            img.write_to(&mut out, image::ImageFormat::Png)
                .map_err(|_| FAIL)?;
            out.sync_all().map_err(|_| FAIL)?;
        }
        tx.execute(
            "UPDATE game_profiles SET payload=? WHERE id=?",
            params![serde_json::to_string(&p).map_err(|_| FAIL)?, id],
        )
        .map_err(|_| FAIL)?;
        tx.commit().map_err(|_| FAIL.into())
    })();
    if result.is_err() {
        let _ = cleanup(root, &mut conn);
    }
    result
}
fn load(root: &Path, name: String) -> Result<Profile, String> {
    let (id, json): (i64, String) = db(root)?
        .query_row(
            "SELECT id,payload FROM game_profiles WHERE name=? AND removed=0",
            [name],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "无法找到该配置")?;
    read_profile(root, id, &json)
}
fn read_profile(root: &Path, id: i64, json: &str) -> Result<Profile, String> {
    let mut p: Profile = serde_json::from_str(json).map_err(|_| "配置格式损坏")?;
    p.validate()?;
    for (i, t) in p.templates.iter_mut().enumerate() {
        if t.url != format!("{i}.png") {
            return Err("模板索引无效".into());
        }
        let path = template_dir(root, id)?.join(&t.url);
        checked(&path)?;
        let bytes = fs::read(path).map_err(|_| "模板文件缺失")?;
        t.url = format!("data:image/png;base64,{}", BASE64_STANDARD.encode(bytes));
        vision::decode(&t.url, 160)?;
    }
    Ok(p)
}
#[tauri::command]
pub async fn profiles(
    app: tauri::AppHandle,
    size: Option<[u32; 2]>,
) -> Result<Vec<String>, String> {
    let root = directory(&app)?;
    let mut conn = db(&root)?;
    // 启动读取全表时重试清理。选图只查同尺寸候选，不加载 PNG 或运行清理。
    if size.is_none() {
        let _ = cleanup(&root, &mut conn);
    }
    let mut stmt = conn
        .prepare(
            "SELECT name FROM game_profiles WHERE removed=0 AND
         (?1 IS NULL OR CASE WHEN json_valid(payload) THEN
          json_extract(payload,'$.size[0]')=?1 AND json_extract(payload,'$.size[1]')=?2 ELSE 0 END)
         ORDER BY id DESC",
        )
        .map_err(|_| FAIL)?;
    let rows = stmt
        .query_map(params![size.map(|s| s[0]), size.map(|s| s[1])], |row| {
            row.get(0)
        })
        .map_err(|_| FAIL)?;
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
#[derive(Serialize)]
pub struct Item {
    id: i64,
    name: String,
    removed: bool,
    count: usize,
    bytes: u64,
    problem: bool,
}
#[derive(Serialize)]
pub struct Usage {
    database: u64,
    backups: u64,
    items: Vec<Item>,
    pending: i64,
}
fn usage(root: &Path) -> Result<Usage, String> {
    let conn = db(root)?;
    let pending = conn
        .query_row("SELECT COUNT(*) FROM file_jobs", [], |r| r.get(0))
        .map_err(|_| FAIL)?;
    let mut stmt = conn
        .prepare("SELECT id,name,removed,payload FROM game_profiles ORDER BY id DESC")
        .map_err(|_| FAIL)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, bool>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(|_| FAIL)?;
    let mut items = Vec::new();
    for row in rows {
        let (id, name, removed, json) = row.map_err(|_| FAIL)?;
        let mut item = Item {
            id,
            name,
            removed,
            count: 0,
            bytes: 0,
            problem: true,
        };
        if let (Ok(p), Ok(folder)) = (
            serde_json::from_str::<Profile>(&json),
            template_dir(root, id),
        ) {
            item.count = p.templates.len();
            item.problem = p.validate().is_err() || p.name != item.name;
            for (i, t) in p.templates.iter().enumerate() {
                let filename = format!("{i}.png");
                if let Ok(Some(m)) = checked(&folder.join(&filename)) {
                    if m.is_file() && m.len() > 0 && t.url == filename {
                        item.bytes += m.len();
                        continue;
                    }
                }
                item.problem = true;
            }
        }
        items.push(item);
    }
    let mut backups = 0;
    for entry in fs::read_dir(root).map_err(|_| FAIL)? {
        let entry = entry.map_err(|_| FAIL)?;
        let name = entry.file_name();
        if name
            .to_string_lossy()
            .strip_prefix(BACKUP_PREFIX)
            .and_then(|s| s.strip_suffix(".db"))
            .is_some_and(|s| s.parse::<u128>().is_ok())
        {
            if let Ok(Some(m)) = checked(&entry.path()) {
                if m.is_file() {
                    backups += m.len();
                }
            }
        }
    }
    Ok(Usage {
        backups,
        database: fs::metadata(root.join("cardlens.db"))
            .map_err(|_| FAIL)?
            .len(),
        items,
        pending,
    })
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Change {
    Rename(String),
    Trash,
    Restore,
    Purge,
}
fn change(root: &Path, id: i64, name: &str, action: Change) -> Result<(), String> {
    let mut conn = db(root)?;
    let tx = write_tx(&mut conn)?;
    let stale = "配置状态已变化，请刷新后重试";
    let (removed, json): (bool, String) = tx
        .query_row(
            "SELECT removed,payload FROM game_profiles WHERE id=? AND name=?",
            params![id, name],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| stale)?;
    let purge = matches!(action, Change::Purge);
    match action {
        Change::Rename(new) if !removed => {
            let new = new.trim();
            validate_name(new)?;
            let mut payload: serde_json::Value = serde_json::from_str(&json).map_err(|_| FAIL)?;
            if payload["name"].as_str() != Some(name) {
                return Err("配置异常，已保留原文件".into());
            }
            payload["name"] = new.into();
            if tx
                .execute(
                    "UPDATE OR IGNORE game_profiles SET name=?,payload=? WHERE id=?",
                    params![new, payload.to_string(), id],
                )
                .map_err(|_| FAIL)?
                != 1
            {
                return Err(DUP.into());
            }
        }
        Change::Trash if !removed => {
            tx.execute("UPDATE game_profiles SET removed=1 WHERE id=?", [id])
                .map_err(|_| FAIL)?;
        }
        Change::Restore if removed => {
            tx.execute("UPDATE game_profiles SET removed=0 WHERE id=?", [id])
                .map_err(|_| FAIL)?;
        }
        Change::Purge if removed => {
            // 最终确认时复检文件，避免界面打开后模板被替换或损坏。
            let p = read_profile(root, id, &json).map_err(|_| "配置或模板异常，已保留原文件")?;
            if p.name != name {
                return Err(stale.into());
            }
            tx.execute(
                "INSERT INTO file_jobs(id,n) VALUES(?,?)",
                params![id, p.templates.len() as i64],
            )
            .map_err(|_| FAIL)?;
            tx.execute("DELETE FROM game_profiles WHERE id=?", [id])
                .map_err(|_| FAIL)?;
        }
        _ => return Err(stale.into()),
    }
    tx.commit().map_err(|_| FAIL)?;
    if purge {
        let _ = cleanup(root, &mut conn);
    }
    Ok(())
}
#[tauri::command]
pub async fn storage_info(app: tauri::AppHandle) -> Result<Usage, String> {
    usage(&directory(&app)?)
}
#[tauri::command]
pub async fn change_profile(
    app: tauri::AppHandle,
    table: tauri::State<'_, crate::session::Table>,
    id: i64,
    name: String,
    action: Change,
) -> Result<(), String> {
    let root = directory(&app)?;
    table.while_idle(|| change(&root, id, &name, action))
}
#[tauri::command]
pub async fn open_data(app: tauri::AppHandle) -> Result<(), String> {
    open::that(directory(&app)?).map_err(|_| "无法打开本机数据目录".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Profile {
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
        Profile {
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
        }
    }
    #[test]
    fn reopen() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let p = sample();
        save(root, p.clone()).unwrap();
        assert!(save(root, p.clone()).is_err());
        let saved = load(root, p.name).unwrap();
        assert_eq!(saved.size, p.size);
        assert_eq!(saved.templates[0].url, p.templates[0].url);
    }
    #[test]
    fn migrate_then_manage() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut p = sample();
        let original = p.templates[0].url.clone();
        let folder = root.join("templates/9");
        fs::create_dir_all(&folder).unwrap();
        fs::write(
            folder.join("0.png"),
            BASE64_STANDARD
                .decode(original.split_once(',').unwrap().1)
                .unwrap(),
        )
        .unwrap();
        p.templates[0].url = "0.png".into();
        let conn = Connection::open(root.join("cardlens.db")).unwrap();
        conn.execute_batch("CREATE TABLE game_profiles(id INTEGER PRIMARY KEY,name TEXT UNIQUE NOT NULL,payload TEXT NOT NULL); PRAGMA user_version=1;").unwrap();
        conn.execute(
            "INSERT INTO game_profiles VALUES(9,?,?)",
            params![p.name, serde_json::to_string(&p).unwrap()],
        )
        .unwrap();
        drop(conn);
        let mut copy = load(root, p.name.clone()).unwrap();
        assert_eq!(copy.templates[0].url, original);
        copy.name = "副本".into();
        save(root, copy.clone()).unwrap();
        let info = usage(root).unwrap();
        assert!(info.backups > 0);
        let backup = fs::read_dir(root)
            .unwrap()
            .flatten()
            .find(|e| e.file_name().to_string_lossy().starts_with(BACKUP_PREFIX))
            .unwrap();
        let old = Connection::open(backup.path()).unwrap();
        assert_eq!(
            old.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            old.query_row("SELECT name FROM game_profiles", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            p.name
        );
        let id = info.items[0].id;
        assert!(id > 9 && info.database > 0);
        assert_eq!(
            info.items[1].bytes,
            fs::metadata(folder.join("0.png")).unwrap().len()
        );
        assert!(change(root, id, "副本", Change::Rename(p.name.clone())).is_err());
        assert!(change(root, id, "副本", Change::Purge).is_err());
        change(root, id, "副本", Change::Rename("新名称".into())).unwrap();
        assert!(change(root, id, "副本", Change::Trash).is_err());
        assert_eq!(load(root, "新名称".into()).unwrap().name, "新名称");
        change(root, id, "新名称", Change::Trash).unwrap();
        assert!(load(root, "新名称".into()).is_err());
        assert!(usage(root).unwrap().items[0].removed);
        cleanup(root, &mut db(root).unwrap()).unwrap();
        change(root, id, "新名称", Change::Restore).unwrap();
        assert_eq!(
            load(root, "新名称".into()).unwrap().templates[0].url,
            original
        );
        change(root, id, "新名称", Change::Trash).unwrap();
        change(root, id, "新名称", Change::Purge).unwrap();
        assert!(!template_dir(root, id).unwrap().exists());
        assert_eq!(load(root, p.name).unwrap().templates[0].url, original);
        save(root, copy).unwrap();
        assert!(usage(root).unwrap().items[0].id > id);
    }

    #[test]
    fn interrupted_write_and_untracked_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let old = root.join("templates/1");
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("0.png"), "保留").unwrap();
        let mut p = sample();
        save(root, p.clone()).unwrap();
        let active = usage(root).unwrap().items[0].id;
        assert_ne!(active, 1);
        let mut conn = db(root).unwrap();
        let id = reserve(root, &mut conn, 2).unwrap();
        let folder = template_dir(root, id).unwrap();
        fs::write(folder.join("0.png"), "partial").unwrap();
        fs::write(folder.join("notes"), "保留").unwrap();
        // 即便任务记录异常，也不得删除已保存或回收站中的模板。
        conn.execute("INSERT INTO file_jobs VALUES(?,1)", [active])
            .unwrap();
        drop(conn);
        for _ in 0..2 {
            cleanup(root, &mut db(root).unwrap()).unwrap();
            assert!(!folder.join("0.png").exists());
            assert!(folder.join("notes").exists());
            assert_eq!(fs::read_to_string(old.join("0.png")).unwrap(), "保留");
            assert!(template_dir(root, active).unwrap().join("0.png").exists());
            let _ = change(root, active, &p.name, Change::Trash);
        }
        p.name = "失败样例".into();
        let mut broken = p.templates[0].clone();
        broken.url = "invalid".into();
        p.templates.push(broken);
        assert!(save(root, p).is_err());
        let data = usage(root).unwrap();
        assert_eq!(data.items.len(), 1);
        assert_eq!(data.pending, 1);
        assert!(!data.items[0].problem);
    }

    #[cfg(unix)]
    #[test]
    fn cleanup_does_not_follow_links() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut conn = db(root).unwrap();
        let id = reserve(root, &mut conn, 1).unwrap();
        let folder = template_dir(root, id).unwrap();
        let target = root.join("0.png");
        fs::write(&target, "保留").unwrap();
        symlink(&target, folder.join("0.png")).unwrap();
        cleanup(root, &mut conn).unwrap();
        assert!(folder.join("0.png").is_symlink());
        fs::rename(&folder, root.join("moved")).unwrap();
        symlink(root, &folder).unwrap();
        cleanup(root, &mut conn).unwrap();
        assert!(target.exists());
        assert_eq!(usage(root).unwrap().pending, 1);
    }
}
