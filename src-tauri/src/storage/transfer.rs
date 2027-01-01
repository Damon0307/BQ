use super::*;
use std::{collections::HashSet, io::Read};

#[derive(Default, serde::Deserialize)]
#[serde(default)]
struct Extras {
    saved_at: String,
    watchlist: Vec<WatchStock>,
    alerts: Vec<PriceAlert>,
    memos: HashMap<String,[String;3]>,
    reminders: Vec<Reminder>,
}

fn valid_symbol(s: &str) -> bool {
    s.len() == 8 && ["sh","sz","bj"].iter().any(|p| s.starts_with(*p))
        && s[2..].bytes().all(|c| c.is_ascii_digit())
}

fn check_memo(s: &str, v: &[String;3]) -> Result<(),String> {
    if !valid_symbol(s)
        || v[0].chars().count() > 500
        || v[1].chars().count() > 500
        || v[2].chars().count() > 2000
        || v[0].contains(['\r', '\n'])
        || v[1].contains(['\r', '\n'])
    {
        return Err("股票代码或备注格式无效".into());
    }
    Ok(())
}

fn err(e: impl std::fmt::Display) -> String { e.to_string() }

struct Change {
    path: PathBuf,
    data: Vec<u8>,
    old: Option<Vec<u8>>,
    note: Option<Note>,
}

impl StorageEngine {
    pub fn stock_memos(&self, symbol: Option<String>, values: Option<[String;3]>)
        -> Result<HashMap<String,[String;3]>,String> {
        if let Some(s) = symbol {
            let v = values.ok_or("缺少备注")?;
            check_memo(&s,&v)?;
            self.conn.execute("INSERT OR REPLACE INTO stock_memos(symbol,fields) VALUES (?,?)",
                params![s,serde_json::to_string(&v).map_err(err)?]).map_err(err)?;
            return Ok(HashMap::new());
        }
        let mut stmt = self.conn.prepare("SELECT symbol,fields FROM stock_memos").map_err(err)?;
        let mut rows = stmt.query([]).map_err(err)?;
        let mut all = HashMap::new();
        while let Some(row) = rows.next().map_err(err)? {
            let json: String = row.get(1).map_err(err)?;
            all.insert(row.get(0).map_err(err)?,serde_json::from_str(&json).map_err(err)?);
        }
        Ok(all)
    }

    pub fn transfer(&mut self, path: &str, mode: &str, token: Option<&str>, opened: impl Fn(&str)->bool)
        -> Result<serde_json::Value,String> {
        if !matches!(mode,"preview"|"merge"|"replace") { return Err("未知导入模式".into()); }
        let replace = mode=="replace";
        let file = fs::File::open(path).map_err(err)?;
        const LIMIT:u64 = 256*1024*1024;
        if file.metadata().map_err(err)?.len()>LIMIT { return Err("压缩包超过 256 MB".into()); }
        let mut zip = zip::ZipArchive::new(file).map_err(err)?;
        if zip.len()>10000 { return Err("备份条目过多".into()); }
        let mut remaining = LIMIT;
        let mut seen = HashSet::new();
        let mut ids = HashSet::new();
        let mut digest = Sha256::new();
        let mut extra = Extras::default();
        let mut changes = Vec::new();
        let (mut notes,mut conflicts,mut same,mut assets) = (0,0,0,0);
        let mut copies = HashMap::new();
        self.sync_from_disk()?;
        // Local records can change while the confirmation dialog is open.
        let memos: std::collections::BTreeMap<_,_> =
            self.stock_memos(None,None)?.into_iter().collect();
        let mut reminders = self.list_reminders()?;
        reminders.sort_by(|a,b| a.id.cmp(&b.id));
        let mut alerts = self.list_price_alerts()?;
        alerts.sort_by(|a,b| a.id.cmp(&b.id));
        let mut stocks = self.list_watchlist()?;
        stocks.sort_by(|a,b| a.symbol.cmp(&b.symbol));
        digest.update(serde_json::to_vec(&(memos, reminders, alerts, stocks)).map_err(err)?);
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i).map_err(err)?;
            let name = entry.name().to_owned();
            if !seen.insert(name.to_lowercase()) || entry.enclosed_name().is_none()
                || name.contains(['\\',':','\0']) || entry.is_dir() || entry.is_symlink()
                || entry.size()>remaining {
                return Err(format!("备份路径重复、不安全或解压后超过 256 MB：{name}"));
            }
            let mut bytes = Vec::new();
            (&mut entry).take(remaining+1).read_to_end(&mut bytes).map_err(err)?;
            if bytes.len() as u64 != entry.size() { return Err("备份条目损坏".into()); }
            remaining -= entry.size();
            digest.update(Sha256::digest(name.as_bytes()));
            digest.update(Sha256::digest(&bytes));
            if name=="config.json" { continue; }
            if name=="market_watch.json" {
                extra = serde_json::from_slice(&bytes).map_err(err)?;
                continue;
            }
            let (dir,leaf) = name.split_once('/').ok_or("非 BQ 备份")?;
            if leaf.contains('/') || leaf.starts_with('.') { return Err("无效文件名".into()); }
            if dir=="assets" {
                let (stem,ext) = leaf.rsplit_once('.').ok_or("图片缺少扩展名")?;
                if stem.len()!=20 || !stem.bytes().all(|b| b.is_ascii_hexdigit())
                    || !matches!(ext,"png"|"jpg"|"jpeg"|"webp"|"bmp"|"gif"|"avif")
                    || !hex::encode(Sha256::digest(&bytes)).starts_with(stem) {
                    return Err(format!("图片格式或校验失败：{leaf}"));
                }
                assets+=1;
                let dest = self.paths.assets_dir.join(leaf);
                if dest.try_exists().map_err(err)? {
                    if dest.is_symlink() || fs::read(&dest).map_err(err)?!=bytes { return Err(format!("本地图片冲突：{leaf}")); }
                } else {
                    changes.push(Change{path:dest,data:bytes,old:None,note:None});
                }
                continue;
            }
            if dir!="notes" || !leaf.ends_with(".md") { return Err(format!("无法识别备份条目：{name}")); }
            let raw = String::from_utf8(bytes).map_err(err)?;
            if !(raw.starts_with("---\n") || raw.starts_with("---\r\n")) || has_broken_frontmatter(&raw) { return Err(format!("便签格式错误：{leaf}")); }
            let mut note = parse_note_markdown(&raw,"",false);
            if Uuid::parse_str(&note.id).is_err() || !ids.insert(note.id.clone())
                || (note.locked && !is_encrypted_block(&note.content)) { return Err(format!("便签重复或损坏：{leaf}")); }
            notes+=1;
            let mut dest = None;
            let mut old = None;
            let mut data = raw.into_bytes();
            if let Some(local) = self.get_raw_note(&note.id)? {
                let p = PathBuf::from(&local.file_path);
                if p.is_symlink() { return Err("本地便签路径异常".into()); }
                let original = fs::read(&p).map_err(err)?;
                digest.update(Sha256::digest(&original));
                digest.update([local.deleted as u8]);
                if original==data && !local.deleted { same+=1; continue; }
                conflicts+=1;
                if replace {
                    if local.deleted || p.parent()!=Some(self.paths.notes_dir.as_path()) {
                        return Err("存在回收站冲突，请先恢复便签或选择合并".into());
                    }
                    if local.locked || note.locked {
                        return Err("加密便签存在冲突，请选择合并保留两份".into());
                    }
                    if opened(&note.id) || self.read_raw_recovery_draft(&note.id)?.is_some() {
                        return Err(format!("请先保存、处理草稿并关闭便签「{}」",local.title));
                    }
                    dest=Some(p);
                    old=Some(original);
                } else {
                    let hash=Sha256::digest(&data);
                    let source_id = note.id.clone();
                    note.id=Uuid::from_slice(&hash[..16]).map_err(err)?.to_string();
                    note.title.push_str("（导入副本）");
                    copies.insert(source_id, (note.id.clone(),note.title.clone()));
                    if self.get_raw_note(&note.id)?.is_some() { continue; }
                    data=serialize_note_markdown(&note)?.into_bytes();
                }
            }
            let path=dest.unwrap_or_else(|| self.paths.notes_dir.join(safe_note_filename(&note.title,&note.id)));
            if old.is_none() && (path.try_exists().map_err(err)? || path.is_symlink()) {
                return Err(format!("便签文件名冲突：{}",note.title));
            }
            note.file_path=path.to_string_lossy().into_owned();
            changes.push(Change{path,data,old,note:Some(note)});
        }
        if notes==0 && !seen.contains("market_watch.json") { return Err("没有找到 BQ 数据".into()); }
        for (s,v) in &extra.memos { check_memo(s,v)?; }
        if extra.watchlist.iter().any(|w| !valid_symbol(&w.symbol)) || extra.alerts.iter().any(|a| !valid_symbol(&a.symbol)) {
            return Err("无效的自选股代码".into());
        }
        for reminder in &mut extra.reminders {
            if let Some((id,title)) = copies.get(&reminder.note_id) {
                reminder.note_id.clone_from(id);
                reminder.note_title.clone_from(title);
            }
        }
        let fingerprint=hex::encode(digest.finalize());
        let mut result=serde_json::json!({"token":fingerprint,"saved":extra.saved_at,"notes":notes,
            "same":same,"conflicts":conflicts,"assets":assets,"stocks":extra.watchlist.len(),
            "alerts":extra.alerts.len(),"memos":extra.memos.len(),"reminders":extra.reminders.len()});
        if mode=="preview" { return Ok(result); }
        if token!=Some(fingerprint.as_str()) { return Err("数据已变化，请重新选择备份".into()); }
        let safety=self.write_backup(true)?;
        result["backup"]=safety.filename.clone().into();
        self.conn.execute_batch("SAVEPOINT bq_import").map_err(err)?;
        let mut written=0;
        let apply = (|| -> Result<(),String> {
            self.merge_extras(extra,replace)?;
            for change in &changes {
                if change.path.is_symlink() || (match &change.old {
                    Some(old) => fs::read(&change.path).map_err(err)? != *old,
                    None => change.path.try_exists().map_err(err)?,
                }) { return Err("导入过程中文件已变化".into()); }
                Self::atomic_write_bytes(&change.path,&change.data)?;
                written+=1;
                if let Some(note)=&change.note {
                    self.upsert_note_in_db(note,&hex::encode(Sha256::digest(&change.data)))?;
                }
            }
            self.conn.execute_batch("RELEASE bq_import").map_err(err)
        })();
        if let Err(e)=apply {
            let mut failed=self.conn.execute_batch("ROLLBACK TO bq_import; RELEASE bq_import").is_err();
            for change in changes[..written].iter().rev() {
                failed |= match &change.old {
                    Some(data)=>Self::atomic_write_bytes(&change.path,data).is_err(),
                    None=>fs::remove_file(&change.path).is_err(),
                };
            }
            if failed { return Err(format!("{e}，回滚不完整，请检查 {}",safety.filename)); }
            return Err(e);
        }
        for change in &changes {
            if let Some(n)=&change.note {
                self.unlocked_at.remove(&n.id);
                self.unlocked_passwords.remove(&n.id);
                self.known_hashes.remove(&n.file_path);
            }
        }
        Ok(result)
    }

    fn merge_extras(&self, extra: Extras, replace: bool) -> Result<(),String> {
        let policy=if replace {"REPLACE"} else {"IGNORE"};
        for w in extra.watchlist {
            self.conn.execute(&format!("INSERT OR {policy} INTO watchlist_items(symbol,name,pinned,hidden,sort_order,created_at) VALUES(?,?,?,?,?,?)"),
                params![w.symbol,w.name,w.pinned,w.hidden as i64,w.sort_order,w.created_at]).map_err(err)?;
        }
        for (s,v) in extra.memos {
            self.conn.execute(&format!("INSERT OR {policy} INTO stock_memos(symbol,fields) VALUES(?,?)"),
                params![s,serde_json::to_string(&v).map_err(err)?]).map_err(err)?;
        }
        for a in extra.alerts {
            self.conn.execute(&format!("INSERT OR {policy} INTO price_alerts
                (id,symbol,stock_name,condition,threshold,repeat_mode,cooldown_minutes,note,write_to_note,enabled,last_triggered_at,last_triggered_price,created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)"),
                params![a.id,a.symbol,a.stock_name,a.condition,a.threshold,a.repeat_mode,a.cooldown_minutes,
                    a.note,a.write_to_note,a.enabled,a.last_triggered_at,a.last_triggered_price,a.created_at]).map_err(err)?;
        }
        for r in extra.reminders {
            self.conn.execute(&format!("INSERT OR {policy} INTO reminders(id,note_id,note_title,fire_at,repeat_rule,enabled,last_fired_at)
                VALUES(?,?,?,?,?,?,?)"),params![r.id,r.note_id,r.note_title,r.fire_at,r.repeat_rule,r.enabled,r.last_fired_at]).map_err(err)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_transfer_merge_repeat_replace() {
        let a=tempfile::tempdir().unwrap();
        let b=tempfile::tempdir().unwrap();
        let mut home=StorageEngine::open(Some(a.path().into())).unwrap();
        let mut work=StorageEngine::open(Some(b.path().into())).unwrap();
        let note=home.create_note(None,Some("家中记录".into()),Some("家庭版".into())).unwrap();
        home.add_watch_stock("sh603200","上海洗霸").unwrap();
        home.stock_memos(Some("sh603200".into()),Some(["主线回流".into(),"放量突破".into(),"第一行备注\n第二行观察".into()])).unwrap();
        home.save_asset_bytes(b"fixture","png").unwrap();
        let path=home.create_backup_zip().unwrap().path;
        let run=|db:&mut StorageEngine,mode:&str| {
            let plan=db.transfer(&path,"preview",None,|_|false).unwrap();
            db.transfer(&path,mode,plan["token"].as_str(),|_|false).unwrap()
        };
        let result=run(&mut work,"merge");
        assert!(result["backup"].as_str().unwrap().starts_with("bq-before-import"));
        let imported_memos = work.stock_memos(None,None).unwrap();
        assert_eq!(imported_memos["sh603200"][1],"放量突破");
        assert_eq!(imported_memos["sh603200"][2],"第一行备注\n第二行观察");
        assert_eq!(result["assets"],1);
        let imported=work.get_raw_note(&note.id).unwrap().unwrap();
        let raw=fs::read_to_string(&imported.file_path).unwrap();
        fs::write(&imported.file_path,raw.replace("家庭版","工作版")).unwrap();
        // Add a reminder to the source archive only, then verify its destination.
        let path2 = {
            home.upsert_reminder(Reminder {
                id:"home-rem".into(), note_id:note.id.clone(), note_title:note.title.clone(),
                fire_at:"2035-01-01T00:00:00Z".into(), repeat_rule:"none".into(),
                enabled:true, last_fired_at:None,
            }).unwrap();
            home.create_backup_zip().unwrap().path
        };
        let plan=work.transfer(&path2,"preview",None,|_|false).unwrap();
        assert_eq!(plan["conflicts"],1);
        work.transfer(&path2,"merge",plan["token"].as_str(),|_|false).unwrap();
        let rem=work.list_reminders().unwrap().into_iter().find(|r|r.id=="home-rem").unwrap();
        assert_ne!(rem.note_id,note.id);
        assert!(work.get_raw_note(&rem.note_id).unwrap().unwrap().title.ends_with("（导入副本）"));
        let count=||fs::read_dir(&work.paths.notes_dir).unwrap().count();
        let n=count();
        run(&mut work,"merge");
        assert_eq!(fs::read_dir(&work.paths.notes_dir).unwrap().count(),n);
        assert!(fs::read_to_string(&imported.file_path).unwrap().contains("工作版"));
        let plan=work.transfer(&path,"preview",None,|_|false).unwrap();
        assert!(work.transfer(&path,"replace",plan["token"].as_str(),|_|true).is_err());
        run(&mut work,"replace");
        assert_eq!(fs::read_to_string(&imported.file_path).unwrap(),raw);
    }

    #[test]
    fn stale_preview_cannot_replace_newer_memo() {
        let dir=tempfile::tempdir().unwrap();
        let mut db=StorageEngine::open(Some(dir.path().into())).unwrap();
        let save=|db:&StorageEngine,s:&str| db.stock_memos(Some("sh603200".into()),
            Some([s.to_string(),String::new(),String::new()])).unwrap();
        save(&db,"旧");
        let path=db.create_backup_zip().unwrap().path;
        let plan=db.transfer(&path,"preview",None,|_|false).unwrap();
        save(&db,"新");
        assert!(db.transfer(&path,"replace",plan["token"].as_str(),|_|false).unwrap_err().contains("数据已变化"));
        assert_eq!(db.stock_memos(None,None).unwrap()["sh603200"][0],"新");
    }

    #[test]
    fn index_failure_rolls_back_files_and_market_data() {
        let a=tempfile::tempdir().unwrap();
        let b=tempfile::tempdir().unwrap();
        let mut src=StorageEngine::open(Some(a.path().into())).unwrap();
        let mut dst=StorageEngine::open(Some(b.path().into())).unwrap();
        let n=src.create_note(None,Some("模拟写入失败".into()),None).unwrap();
        src.stock_memos(Some("sh603200".into()),Some(["外部".into(),String::new(),String::new()])).unwrap();
        let path=src.create_backup_zip().unwrap().path;
        let before=fs::read_dir(&dst.paths.notes_dir).unwrap().count();
        let plan=dst.transfer(&path,"preview",None,|_|false).unwrap();
        dst.conn.execute_batch("CREATE TEMP TRIGGER reject_import BEFORE INSERT ON notes_meta
            BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;").unwrap();
        assert!(dst.transfer(&path,"merge",plan["token"].as_str(),|_|false).unwrap_err().contains("simulated failure"));
        assert_eq!(fs::read_dir(&dst.paths.notes_dir).unwrap().count(),before);
        assert!(dst.get_raw_note(&n.id).unwrap().is_none());
        assert!(dst.stock_memos(None,None).unwrap().is_empty());
    }

    #[test]
    fn reject_unsafe_or_corrupt_zip() {
        let root=tempfile::tempdir().unwrap();
        let mut db=StorageEngine::open(Some(root.path().into())).unwrap();
        let path=root.path().join("bad.zip");
        for name in ["../escape.md","assets/evil.exe","notes/bad.md","market_watch.json"] {
            let mut z=zip::ZipWriter::new(fs::File::create(&path).unwrap());
            z.start_file(name,zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(b"bad").unwrap();
            z.finish().unwrap();
            assert!(db.transfer(path.to_str().unwrap(),"preview",None,|_|false).is_err());
        }
    }
}
