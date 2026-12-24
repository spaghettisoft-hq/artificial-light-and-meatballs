use std::fs::{self, File, TryLockError};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use alm_core::data::library::Sha256Hex;
use bytes::Bytes;
use sha2::{Digest, Sha256};
use tokio::task::spawn_blocking;
use uuid::Uuid;

/// The media folder. Whole files are named by their SHA-256 and never change. Both halves are in
/// one folder, so a finished upload moves without a copy.
#[derive(Debug, Clone)]
pub(crate) struct Files {
    whole: Arc<Path>,
    arriving: Arc<Path>,
}

#[derive(Debug)]
pub(crate) enum Append {
    /// The file is now this long.
    Written(u64),
    /// The part does not start where the file ends, or the file is in use.
    WrongOffset(u64),
}

impl Files {
    pub(crate) fn open(root: &Path) -> io::Result<Self> {
        let (whole, arriving) = (root.join("whole"), root.join("arriving"));
        fs::create_dir_all(&whole)?;
        fs::create_dir_all(&arriving)?;
        Ok(Self {
            whole: whole.into(),
            arriving: arriving.into(),
        })
    }

    /// The same place, with the memos where uploads would be. They never become whole files.
    pub(crate) fn memos(&self, root: &Path) -> io::Result<Self> {
        let memos = root.join("memos");
        fs::create_dir_all(&memos)?;
        Ok(Self {
            whole: Arc::clone(&self.whole),
            arriving: memos.into(),
        })
    }

    pub(crate) fn whole(&self, sha: &Sha256Hex) -> PathBuf {
        let folder: String = sha.as_str().chars().take(2).collect();
        self.whole.join(folder).join(sha.as_str())
    }

    fn arriving(&self, upload: Uuid) -> PathBuf {
        self.arriving.join(upload.to_string())
    }

    /// Makes room for an upload, or finds what has already arrived. Only this creates the file, so
    /// a late part can't bring back an upload that is over.
    pub(crate) async fn begin(&self, upload: Uuid) -> io::Result<u64> {
        let path = self.arriving(upload);
        let file = tokio::fs::File::options()
            .create(true)
            .append(true)
            .open(path)
            .await?;
        Ok(file.metadata().await?.len())
    }

    /// How much of an upload has arrived.
    pub(crate) async fn arrived(&self, upload: Uuid) -> io::Result<u64> {
        Ok(tokio::fs::metadata(self.arriving(upload)).await?.len())
    }

    pub(crate) async fn append(
        &self,
        upload: Uuid,
        offset: u64,
        part: Bytes,
    ) -> io::Result<Append> {
        let path = self.arriving(upload);
        blocking(move || {
            // Windows locks and shortens no file that is open only for appending.
            let mut file = File::options().write(true).open(path)?;
            let locked = file.try_lock();
            let length = file.metadata()?.len();
            match locked {
                Ok(()) if length == offset => {}
                Ok(()) | Err(TryLockError::WouldBlock) => return Ok(Append::WrongOffset(length)),
                Err(TryLockError::Error(error)) => return Err(error),
            }
            file.seek(SeekFrom::End(0))?;
            if let Err(error) = file.write_all(&part) {
                // A full disk may keep half a part. Give the space back.
                file.set_len(length)?;
                return Err(error);
            }
            Ok(Append::Written(file.seek(SeekFrom::End(0))?))
        })
        .await
    }

    /// The bytes from one place to another of what has arrived.
    pub(crate) async fn part(&self, upload: Uuid, from: u64, to: u64) -> io::Result<Bytes> {
        let path = self.arriving(upload);
        blocking(move || {
            let mut file = File::open(path)?;
            // Windows refuses to read what a part that is being written has locked.
            file.lock_shared()?;
            file.seek(SeekFrom::Start(from))?;
            let mut part = Vec::new();
            file.take(to.saturating_sub(from)).read_to_end(&mut part)?;
            Ok(part.into())
        })
        .await
    }

    /// Checks an upload against its SHA-256 and keeps it. Returns false when it doesn't match.
    ///
    /// The upload itself stays until [`Self::discard`], so a crash before the database commits
    /// can be finished later.
    pub(crate) async fn keep(&self, upload: Uuid, sha: &Sha256Hex) -> io::Result<bool> {
        let (from, to, sha) = (self.arriving(upload), self.whole(sha), sha.clone());
        blocking(move || {
            // Windows flushes only a file that is open for writing.
            let mut file = File::options().read(true).write(true).open(&from)?;
            if hash(&mut file)? != sha {
                return Ok(false);
            }
            file.sync_all()?;
            let Some(folder) = to.parent() else {
                return Ok(false);
            };
            fs::create_dir_all(folder)?;
            match fs::hard_link(&from, &to) {
                Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error),
                Ok(()) | Err(_) => {}
            }
            // Windows can't flush a folder, and doesn't need it.
            #[cfg(unix)]
            File::open(folder)?.sync_all()?;
            Ok(true)
        })
        .await
    }

    pub(crate) async fn discard(&self, upload: Uuid) -> io::Result<()> {
        match tokio::fs::remove_file(self.arriving(upload)).await {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            Ok(()) | Err(_) => Ok(()),
        }
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    spawn_blocking(work).await.map_err(io::Error::other)?
}

pub(crate) fn hash(file: &mut impl Read) -> io::Result<Sha256Hex> {
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 1024 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        let Some(part) = buffer.get(..read).filter(|part| !part.is_empty()) else {
            break;
        };
        hasher.update(part);
    }
    let hex = format!("{:x}", Bytes::copy_from_slice(&hasher.finalize()));
    Sha256Hex::try_from(hex).map_err(io::Error::other)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    /// A part can lose a race with the one that finished the upload and discarded its file.
    #[tokio::test]
    async fn a_late_part_never_brings_an_upload_back() {
        let root = tempfile::tempdir().unwrap();
        let files = Files::open(root.path()).unwrap();
        let late = files.append(Uuid::now_v7(), 0, Bytes::new()).await;
        assert_eq!(late.unwrap_err().kind(), io::ErrorKind::NotFound);
        assert_eq!(
            fs::read_dir(root.path().join("arriving")).unwrap().count(),
            0
        );
    }

    #[tokio::test]
    async fn a_reader_waits_for_the_part_that_is_being_written() {
        let root = tempfile::tempdir().unwrap();
        let files = Files::open(root.path()).unwrap();
        let upload = Uuid::now_v7();
        files.begin(upload).await.unwrap();
        let mut writer = File::options()
            .write(true)
            .open(files.arriving(upload))
            .unwrap();
        writer.lock().unwrap();
        let mut reading = Box::pin(files.part(upload, 0, 5));
        let early = tokio::time::timeout(Duration::from_millis(50), &mut reading).await;
        writer.write_all(b"words").unwrap();
        drop(writer);
        assert!(early.is_err(), "it read a file that was locked");
        assert_eq!(reading.await.unwrap(), "words");
    }
}
