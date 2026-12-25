//! Copies of the database that ALM makes by itself, to come back from when the file is damaged.
//!
//! A backup is a database and a manifest beside it. The manifest is written only when the copy was read through
//! and is whole, and last of all the copy gets its name. So one that isn't what its manifest says never counts.
//! A database here that has no manifest, or one that can't be read, is never something a crash left behind. It
//! was a backup once, so it stays for somebody to look at.

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};

use alm_core::data::library::Sha256Hex;
use serde::{Deserialize, Serialize};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection};
use time::{Duration, OffsetDateTime, UtcOffset};
use tokio::task::spawn_blocking;

use crate::Fatal;
use crate::config::Fuse;
use crate::db::{self, FILE, PATIENCE};
use crate::integrity::{self, Depth, Found, Halt, Place};
use crate::media::files::hash;

const FOLDER: &str = "backups";
/// There is one at a time, so what a crash left behind has the same name as the next.
const UNFINISHED: &str = "unfinished.tmp";

/// How many stay: the newest, then one for each day and each week, and those from before a migration.
const NEWEST: usize = 4;
const DAYS: i64 = 7;
const WEEKS: i64 = 4;
const BEFORE_MIGRATIONS: usize = 2;
/// However old they are, this many whole ones stay.
const FEWEST: usize = 3;

/// What a backup is, in the `.json` beside it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Manifest {
    pub(crate) seq: i64,
    /// How far monthly caps and the calls under them are. A release from before them doesn't say.
    #[serde(default)]
    pub(crate) metered_seq: i64,
    pub(crate) epoch: i64,
    pub(crate) app_revision: String,
    /// Its newest migration.
    pub(crate) schema: i64,
    pub(crate) sha256: Sha256Hex,
    pub(crate) size: u64,
    #[serde(with = "time::serde::rfc3339")]
    pub(crate) at: OffsetDateTime,
    #[serde(default)]
    pub(crate) before_migration: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Backup {
    pub(crate) file: PathBuf,
    pub(crate) manifest: Manifest,
}

impl Backup {
    pub(crate) fn name(&self) -> String {
        let name = self.file.file_name().unwrap_or_default();
        name.to_string_lossy().into_owned()
    }

    /// How far it is in history. A clock can be put back, and this can't.
    pub(crate) const fn place(&self) -> (i64, i64, i64) {
        let Manifest {
            epoch,
            seq,
            metered_seq,
            ..
        } = self.manifest;
        (epoch, seq, metered_seq)
    }

    /// Whether it has anything that a database at this place doesn't. In one epoch history and metered calls are
    /// counted apart, and being behind in either is being behind.
    const fn is_further_than(&self, place: &Place) -> bool {
        let (epoch, seq, metered_seq) = self.place();
        epoch > place.epoch
            || (epoch == place.epoch && (seq > place.seq || metered_seq > place.metered_seq))
    }

    /// Whether its bytes are still those that were read through.
    fn is_unchanged(&self) -> io::Result<bool> {
        let mut file = File::open(&self.file)?;
        Ok(
            file.metadata()?.len() == self.manifest.size
                && hash(&mut file)? == self.manifest.sha256,
        )
    }

    async fn what_is_wrong(&self) -> Result<Option<String>, Fatal> {
        let backup = self.clone();
        if !spawn_blocking(move || backup.is_unchanged()).await?? {
            return Ok(Some("its bytes changed".to_owned()));
        }
        Ok(match integrity::check(&self.file, Depth::Full).await? {
            // An older release may have made it, and then its manifest leaves the metered calls out.
            Found::Whole(place)
                if (place.epoch, place.seq) == (self.manifest.epoch, self.manifest.seq)
                    && place.metered_seq >= self.manifest.metered_seq =>
            {
                None
            }
            Found::Whole(place) => Some(format!("it is at {place:?}")),
            Found::Empty => Some("it is empty".to_owned()),
            Found::Damaged(why) => Some(why),
        })
    }

    fn manifest_file(&self) -> PathBuf {
        self.file.with_extension("json")
    }
}

/// The folder with the backups of one data folder.
#[derive(Debug, Clone)]
pub(crate) struct Backups {
    data: PathBuf,
    revision: String,
    fuse: Fuse,
    halt: Halt,
}

impl Backups {
    pub(crate) fn new(data: &Path, revision: &str, fuse: Fuse) -> Self {
        Self {
            data: data.to_owned(),
            revision: revision.to_owned(),
            fuse,
            halt: Halt::default(),
        }
    }

    /// Gives up the one that is being made, and any after it. It is as if the program had died: what is there
    /// doesn't count, and the next one clears it away.
    pub(crate) fn call_off(&self) {
        self.halt.call();
    }

    /// Between two steps of making one.
    fn go_on(&self) -> Result<(), &'static str> {
        if self.halt.is_called() {
            return Err("the server is stopping");
        }
        self.fuse.burn()
    }

    pub(crate) fn folder(&self) -> PathBuf {
        self.data.join(FOLDER)
    }

    /// Makes one of the database as it is now. Everybody else goes on reading and writing meanwhile. When
    /// anything goes wrong, every older one is still there.
    pub(crate) async fn take(
        &self,
        now: OffsetDateTime,
        before_migration: bool,
    ) -> Result<Backup, Fatal> {
        let folder = self.folder();
        fs::create_dir_all(&folder)?;
        let copy = folder.join(UNFINISHED);
        remove(&copy)?;
        let into = copy.to_str().ok_or("the data folder's name isn't text")?;
        // Its own connection. One that may only read can't do this either.
        let options = SqliteConnectOptions::new()
            .filename(self.data.join(FILE))
            .busy_timeout(PATIENCE);
        let mut db = options.connect().await?;
        // Copying may be what finds the damage, and this can be the only connection.
        db::set_checkpoint_on_close(&mut db, false).await?;
        self.halt.reach(&mut db).await?;
        let copied = sqlx::query("vacuum into $1")
            .bind(into)
            .execute(&mut db)
            .await;
        db.close().await?;
        copied?;
        self.go_on()?;

        let place = match integrity::check_unless(&copy, Depth::Full, &self.halt).await? {
            Found::Whole(place) => place,
            Found::Empty => return Err("the backup has no studio in it".into()),
            Found::Damaged(why) => return Err(format!("the backup isn't whole: {why}").into()),
        };
        let (backups, revision) = (self.clone(), self.revision.clone());
        let backup = spawn_blocking(move || {
            let mut file = File::open(&copy)?;
            let manifest = Manifest {
                seq: place.seq,
                metered_seq: place.metered_seq,
                epoch: place.epoch,
                app_revision: revision,
                schema: place.schema,
                size: file.metadata()?.len(),
                sha256: hash(&mut file)?,
                at: now,
                before_migration,
            };
            backups.keep(&copy, manifest)
        })
        .await??;
        // It counts already, and the next one clears out too.
        if !self.halt.is_called() {
            let backups = self.clone();
            spawn_blocking(move || backups.clear_out(now)).await??;
        }
        Ok(backup)
    }

    /// Says what a copy is, and then gives it its name. From then on it counts.
    fn keep(&self, copy: &Path, manifest: Manifest) -> Result<Backup, Fatal> {
        let folder = self.folder();
        sync(copy)?;
        self.go_on()?;
        let mut at = manifest.at;
        let file = loop {
            let name = format!("studio-{}-s{}.db", stamp(at), manifest.seq);
            let file = folder.join(name);
            if !file.try_exists()? && !file.with_extension("json").try_exists()? {
                break file;
            }
            // The clock stands still in a test, and may be put back anywhere.
            at += Duration::microseconds(1);
        };
        let backup = Backup { file, manifest };
        let text = serde_json::to_vec_pretty(&backup.manifest)?;
        write_whole(&backup.manifest_file(), &text)?;
        self.go_on()?;
        fs::rename(copy, &backup.file)?;
        sync_folder(&folder)?;
        self.fuse.burn()?;
        Ok(backup)
    }

    /// Whether anything was ever backed up here, whatever is left of it. Then there was a studio.
    pub(crate) fn has_any(&self) -> io::Result<bool> {
        let files = files_in(&self.folder())?;
        // The system leaves files of its own in a folder that somebody looks at.
        let is_hidden = |file: &PathBuf| {
            let name = file.file_name().unwrap_or_default();
            name.as_encoded_bytes().starts_with(b".")
        };
        Ok(!files.iter().all(is_hidden))
    }

    /// Every one that has a manifest and the right size, the furthest first. That is only what the manifests
    /// say. Nothing may be replaced because of it before the backup itself was read.
    pub(crate) fn list(&self) -> io::Result<Vec<Backup>> {
        let mut all = Vec::new();
        for file in files_in(&self.folder())? {
            if file.extension().is_none_or(|kind| kind != "db") {
                continue;
            }
            let manifest = fs::read(file.with_extension("json"));
            let manifest = manifest.map(|text| serde_json::from_slice::<Manifest>(&text));
            // One that can't be read says nothing. The file beside it is left alone.
            let Ok(Ok(manifest)) = manifest else { continue };
            if fs::metadata(&file).is_ok_and(|about| about.len() == manifest.size) {
                all.push(Backup { file, manifest });
            }
        }
        all.sort_by_key(|backup| (backup.place(), backup.manifest.at, backup.file.clone()));
        all.reverse();
        Ok(all)
    }

    /// The furthest one that is still whole, after reading all of it again.
    pub(crate) async fn newest_whole(&self) -> Result<Option<Backup>, Fatal> {
        self.newest_whole_of(|_any| true).await
    }

    /// The same, if it is further than this place.
    pub(crate) async fn newest_whole_after(&self, place: &Place) -> Result<Option<Backup>, Fatal> {
        self.newest_whole_of(|backup| backup.is_further_than(place))
            .await
    }

    async fn newest_whole_of(
        &self,
        is_wanted: impl Fn(&Backup) -> bool,
    ) -> Result<Option<Backup>, Fatal> {
        for backup in self.list()?.into_iter().filter(is_wanted) {
            match backup.what_is_wrong().await? {
                None => return Ok(Some(backup)),
                Some(why) => tracing::error!(why, backup = backup.name(), "a backup isn't whole"),
            }
        }
        Ok(None)
    }

    /// Lets go of what nobody needs any more. Only [`Self::take`] calls it, once the new one counts.
    fn clear_out(&self, now: OffsetDateTime) -> io::Result<()> {
        let all = self.list()?;
        let keep = kept(&all, now);
        let mut whole = 0;
        let mut spare = Vec::new();
        for (index, backup) in all.iter().enumerate() {
            if keep.contains(&index) {
                // It is read through again only until enough of them are.
                whole += usize::from(whole < FEWEST && backup.is_unchanged()?);
            } else {
                spare.push(backup);
            }
        }
        for backup in spare {
            if whole < FEWEST && backup.is_unchanged()? {
                whole += 1;
                continue;
            }
            // The manifest goes last, so a crash in between never leaves a database that nobody knows about.
            fs::remove_file(&backup.file)?;
            remove(&backup.manifest_file())?;
        }
        // What a crash left behind: half of a manifest, or one whose database is gone or never got its name.
        // A database is never among it.
        for file in files_in(&self.folder())? {
            let is_left = match file.extension().and_then(OsStr::to_str) {
                Some("half") => true,
                Some("json") => !file.with_extension("db").try_exists()?,
                _ => false,
            };
            if is_left {
                remove(&file)?;
            }
        }
        Ok(())
    }
}

/// Which of these stay, by their place in the list. It has the furthest first.
fn kept(all: &[Backup], now: OffsetDateTime) -> BTreeSet<usize> {
    let mut keep: BTreeSet<usize> = (0..all.len().min(NEWEST)).collect();
    let (mut days, mut weeks) = (BTreeMap::new(), BTreeMap::new());
    for (index, backup) in all.iter().enumerate() {
        let day = backup.manifest.at.date();
        let age = (now.date() - day).whole_days();
        if age < DAYS {
            days.entry(day).or_insert(index);
        }
        if age < WEEKS * 7 {
            let (year, week, _) = day.to_iso_week_date();
            weeks.entry((year, week)).or_insert(index);
        }
    }
    keep.extend(days.into_values());
    keep.extend(weeks.into_values());
    let before = all
        .iter()
        .enumerate()
        .filter(|(_, backup)| backup.manifest.before_migration);
    keep.extend(before.take(BEFORE_MIGRATIONS).map(|(index, _)| index));
    keep
}

/// A time as it is in names of files and folders, so that they sort by it. Windows allows no colon there.
pub(crate) fn stamp(at: OffsetDateTime) -> String {
    let at = at.to_offset(UtcOffset::UTC);
    let (year, month, day) = at.to_calendar_date();
    let (hour, minute, second, micros) = at.to_hms_micro();
    let month = u8::from(month);
    format!("{year:04}{month:02}{day:02}T{hour:02}{minute:02}{second:02}.{micros:06}Z")
}

fn files_in(folder: &Path) -> io::Result<Vec<PathBuf>> {
    let entries = match fs::read_dir(folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    entries.map(|entry| Ok(entry?.path())).collect()
}

/// Removes a file that may not be there.
pub(crate) fn remove(file: &Path) -> io::Result<()> {
    match fs::remove_file(file) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Waits until a file's bytes are on the disk.
pub(crate) fn sync(file: &Path) -> io::Result<()> {
    File::options()
        .read(true)
        .write(true)
        .open(file)?
        .sync_all()
}

/// Waits until the names in a folder are on the disk. Windows has no such thing.
pub(crate) fn sync_folder(folder: &Path) -> io::Result<()> {
    if cfg!(unix) {
        File::open(folder)?.sync_all()?;
    }
    Ok(())
}

/// Writes a small file so that after a crash all of it is there or none.
pub(crate) fn write_whole(file: &Path, text: &[u8]) -> io::Result<()> {
    let half = file.with_extension("half");
    let mut open = File::create(&half)?;
    open.write_all(text)?;
    open.sync_all()?;
    drop(open);
    fs::rename(&half, file)?;
    file.parent().map_or(Ok(()), sync_folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    const NOW: OffsetDateTime = OffsetDateTime::UNIX_EPOCH.saturating_add(Duration::days(20_811));

    fn backup(hours: i64, seq: i64, before_migration: bool) -> Backup {
        let manifest = Manifest {
            seq,
            metered_seq: 0,
            epoch: 0,
            app_revision: "test".to_owned(),
            schema: 2,
            sha256: hash(&mut io::empty()).unwrap(),
            size: 0,
            at: NOW - Duration::hours(hours),
            before_migration,
        };
        Backup {
            file: PathBuf::from(format!("{seq}.db")),
            manifest,
        }
    }

    #[test]
    fn a_few_of_the_newest_stay_and_then_one_for_each_day_and_week() {
        // One every six hours for ten weeks.
        let mut all: Vec<Backup> = (0..280).map(|n| backup(n * 6, 1000 - n, false)).collect();
        all[200].manifest.before_migration = true;
        all[220].manifest.before_migration = true;
        all[240].manifest.before_migration = true;
        let keep = kept(&all, NOW);
        let days: BTreeSet<_> = keep.iter().map(|n| all[*n].manifest.at.date()).collect();
        assert!((0..4).all(|n| keep.contains(&n)));
        assert!((0..7).all(|day| days.contains(&(NOW - Duration::days(day)).date())));
        assert!(keep.contains(&200) && keep.contains(&220) && !keep.contains(&240));
        let old = |n: &&usize| **n >= 28 && !all[**n].manifest.before_migration;
        assert_eq!(keep.iter().filter(old).count(), 3, "{keep:?}");
        assert!(keep.len() <= 4 + 7 + 4 + 2);
    }

    #[test]
    fn behind_in_history_or_in_metered_calls_is_behind() {
        let mut one = backup(0, 5, false);
        one.manifest.metered_seq = 3;
        let place = |epoch, seq, metered_seq| Place {
            epoch,
            seq,
            metered_seq,
            schema: 3,
        };
        for behind in [
            place(0, 4, 3),
            place(0, 5, 2),
            place(0, 4, 9),
            place(0, 9, 2),
            place(-1, 9, 9),
        ] {
            assert!(one.is_further_than(&behind), "{behind:?}");
        }
        for level in [place(0, 5, 3), place(0, 6, 4), place(1, 0, 0)] {
            assert!(!one.is_further_than(&level), "{level:?}");
        }
    }

    /// An older release can start on a newer database, and its manifests don't know of metered calls.
    #[sqlx::test]
    async fn a_manifest_that_does_not_say_how_far_the_metered_calls_are_still_counts() {
        let folder = tempfile::tempdir().unwrap();
        let db = Db::open(folder.path()).await.unwrap();
        sqlx::query("update metered_progress set seq = 7")
            .execute(&db.writer)
            .await
            .unwrap();
        let backups = Backups::new(folder.path(), "test", Fuse::default());
        let made = backups.take(NOW, false).await.unwrap();
        assert_eq!(made.manifest.metered_seq, 7);
        let rewrite = |change: &dyn Fn(&mut serde_json::Value)| {
            let mut manifest = serde_json::to_value(&made.manifest).unwrap();
            change(&mut manifest);
            fs::write(made.manifest_file(), manifest.to_string()).unwrap();
        };
        rewrite(&|manifest| {
            manifest.as_object_mut().unwrap().remove("meteredSeq");
        });
        assert!(backups.newest_whole().await.unwrap().is_some());
        // One that says more than there is in it doesn't.
        rewrite(&|manifest| manifest["meteredSeq"] = 8.into());
        assert!(backups.newest_whole().await.unwrap().is_none());
    }

    #[sqlx::test]
    async fn only_whole_ones_count_and_the_last_three_of_them_never_go() {
        let folder = tempfile::tempdir().unwrap();
        let db = Db::open(folder.path()).await.unwrap();
        let backups = Backups::new(folder.path(), "test", Fuse::default());
        // Every one is years older than the last.
        for years in (0..5).rev() {
            let at = NOW - Duration::days(400 * years);
            let made = backups.take(at, false).await.unwrap();
            assert_eq!(made.manifest.seq, 0);
        }
        assert_eq!(backups.list().unwrap().len(), 4);
        assert_eq!(
            backups.newest_whole().await.unwrap().unwrap().manifest.at,
            NOW
        );

        let all = backups.list().unwrap();
        let spoil = |backup: &Backup| {
            let mut bytes = fs::read(&backup.file).unwrap();
            let middle = bytes.len() / 2;
            bytes[middle] ^= 0xff;
            fs::write(&backup.file, bytes).unwrap();
        };
        spoil(&all[0]);
        fs::remove_file(all[1].manifest_file()).unwrap();
        assert_eq!(backups.newest_whole().await.unwrap().unwrap(), all[2]);
        // Two are whole. All of them stay until there are three again.
        backups.take(NOW, false).await.unwrap();
        let left = backups.list().unwrap();
        assert!(left.contains(&all[2]) && left.contains(&all[3]));
        // Without its manifest nobody can say what it is, so it is not ALM's to delete.
        assert!(all[1].file.exists());

        // A copy that fails takes nothing away.
        db.close().await;
        fs::write(folder.path().join(FILE), "not a database").unwrap();
        assert!(backups.take(NOW, false).await.is_err());
        assert_eq!(backups.list().unwrap(), left);
    }
}
