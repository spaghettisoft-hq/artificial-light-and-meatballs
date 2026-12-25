//! What is on the disk when a program dies, and what else can happen to it.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection};

const DATABASE: [&str; 3] = ["studio.db", "studio.db-wal", "studio.db-shm"];
const PAGE: usize = 4096;

/// How a database file breaks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Harm {
    Gone,
    Emptied,
    /// It ends after this many eighths.
    CutShort(usize),
    /// A page this many sixteenths into it has something else in it.
    WrittenOver(usize),
    /// Somebody puts an older file in its place, which is whole.
    PutBack,
}

/// Copies a folder as it is, with files that are in use. That is what a killed program leaves behind.
pub fn copy(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let to = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy(&entry.path(), &to)?;
        } else {
            fs::copy(entry.path(), to)?;
        }
    }
    Ok(())
}

/// Breaks the database in this folder. Before that everything is in one file, or a copy in the `-wal` file
/// would make good for what is broken.
pub async fn harm(
    data: &Path,
    harm: Harm,
    older: Option<&Backup>,
) -> Result<(), crate::lab::Broken> {
    let file = data.join(DATABASE[0]);
    let options = SqliteConnectOptions::new().filename(&file);
    let mut db = options.connect().await?;
    sqlx::query("pragma wal_checkpoint(truncate)")
        .execute(&mut db)
        .await?;
    db.close().await?;
    match harm {
        Harm::Gone => {
            for name in DATABASE {
                drop(fs::remove_file(data.join(name)));
            }
        }
        Harm::Emptied => fs::write(file, "")?,
        Harm::CutShort(eighths) => {
            let mut bytes = fs::read(&file)?;
            bytes.truncate(bytes.len() / 8 * eighths);
            fs::write(file, bytes)?;
        }
        Harm::WrittenOver(sixteenths) => {
            let mut bytes = fs::read(&file)?;
            let page = bytes.len() / PAGE * sixteenths / 16;
            bytes[page * PAGE..][..PAGE].fill(0xa5);
            fs::write(file, bytes)?;
        }
        Harm::PutBack => {
            let older = older.ok_or("there is no older file")?;
            for name in &DATABASE[1..] {
                drop(fs::remove_file(data.join(name)));
            }
            // Its own folder is of an earlier run.
            let name = older.file.file_name().unwrap_or_default();
            fs::copy(data.join("backups").join(name), file)?;
        }
    }
    Ok(())
}

/// The program dies and what it had only put into the `-wal` file is lost. No machine should do this.
pub fn drop_wal(data: &Path) {
    for name in &DATABASE[1..] {
        drop(fs::remove_file(data.join(name)));
    }
}

/// A hash of each file of a database that has something in it.
pub fn hashes(folder: &Path) -> BTreeMap<String, String> {
    let files = DATABASE[..2].iter();
    files
        .filter_map(|name| Some((*name, fs::read(folder.join(name)).ok()?)))
        .filter(|(_, bytes)| !bytes.is_empty())
        .map(|(name, bytes)| (name.to_owned(), hash(&bytes)))
        .collect()
}

fn hash(bytes: &[u8]) -> String {
    let mut hex = String::new();
    for byte in Sha256::digest(bytes) {
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

/// A backup whose manifest is there. It is the same one in the folder of another run.
#[derive(Debug, Clone)]
pub struct Backup {
    pub name: String,
    pub epoch: i64,
    pub seq: i64,
    /// The same for monthly caps and the calls under them.
    pub metered_seq: i64,
    sha256: String,
    file: PathBuf,
}

pub fn backups(data: &Path) -> io::Result<Vec<Backup>> {
    let folder = data.join("backups");
    let mut all = Vec::new();
    if !folder.exists() {
        return Ok(all);
    }
    for entry in fs::read_dir(folder)? {
        let file = entry?.path();
        if file.extension().is_none_or(|kind| kind != "json") {
            continue;
        }
        let manifest: Value = serde_json::from_slice(&fs::read(&file)?)?;
        let file = file.with_extension("db");
        let name = file.file_name().unwrap_or_default();
        all.push(Backup {
            name: name.to_string_lossy().into_owned(),
            epoch: manifest["epoch"].as_i64().unwrap_or(-1),
            seq: manifest["seq"].as_i64().unwrap_or(-1),
            metered_seq: manifest["meteredSeq"].as_i64().unwrap_or(-1),
            sha256: manifest["sha256"].as_str().unwrap_or_default().to_owned(),
            file,
        });
    }
    all.sort_by_key(|backup| (backup.place(), backup.name.clone()));
    Ok(all)
}

impl PartialEq for Backup {
    fn eq(&self, other: &Self) -> bool {
        (&self.name, &self.sha256) == (&other.name, &other.sha256)
    }
}

impl Backup {
    pub const fn place(&self) -> (i64, i64, i64) {
        (self.epoch, self.seq, self.metered_seq)
    }

    /// Its manifest says no longer how far the metered calls are, as if nobody had thought of it.
    pub fn forget_metered(&self, data: &Path) -> Result<(), crate::lab::Broken> {
        let name = Path::new(&self.name).with_extension("json");
        let file = data.join("backups").join(name);
        let mut manifest: Value = serde_json::from_slice(&fs::read(&file)?)?;
        manifest["meteredSeq"] = 0.into();
        Ok(fs::write(file, manifest.to_string())?)
    }

    /// Changes one byte of it, as an old disk does.
    pub fn spoil(&self) -> io::Result<()> {
        let mut bytes = fs::read(&self.file)?;
        let middle = bytes.len() / 2;
        bytes[middle] ^= 0xff;
        fs::write(&self.file, bytes)
    }

    /// Why it can't be used, if it can't.
    pub async fn what_is_wrong(&self) -> Option<String> {
        let bytes = fs::read(&self.file).ok()?;
        if hash(&bytes) != self.sha256 {
            return Some("it isn't what its manifest says".to_owned());
        }
        let read = async {
            let mut db = crate::look::open(&self.file).await?;
            let said: String = sqlx::query_scalar("pragma integrity_check")
                .fetch_one(&mut db)
                .await?;
            let seq: i64 = sqlx::query_scalar("select coalesce(max(seq), 0) from changes")
                .fetch_one(&mut db)
                .await?;
            db.close().await?;
            Ok::<_, sqlx::Error>((said, seq))
        };
        match read.await {
            Ok((said, seq)) if said == "ok" && seq == self.seq => None,
            other => Some(format!("{other:?}")),
        }
    }
}
