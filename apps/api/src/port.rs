//! The port that the desktop app keeps for good.
//!
//! A browser keeps the director's unsent edits under the page's address, and the port is part of it. On
//! another port they would still be on the disk, and nobody would find them. So the first start picks a
//! free port and writes it down, and every later one uses that port or none.

use std::io;
use std::net::Ipv4Addr;
use std::path::Path;

use tokio::net::TcpListener;

use crate::small_file;

/// Its name in the data folder.
const FILE: &str = "port";

#[derive(Debug, thiserror::Error)]
pub enum PortError {
    #[error("port {0} is taken")]
    Taken(u16, #[source] io::Error),
    /// Something is written down, and it is no port.
    #[error("the port that was written down can't be read")]
    Unreadable,
    #[error("the port could not be read or written down")]
    Folder(#[source] io::Error),
}

/// Listens on the port from last time. The first time, that is any that is free.
pub async fn listen(data_dir: &Path) -> Result<TcpListener, PortError> {
    let path = data_dir.join(FILE);
    match std::fs::read_to_string(&path) {
        Ok(port) => {
            let port = port.trim().parse().ok().filter(|port| *port != 0);
            let port: u16 = port.ok_or(PortError::Unreadable)?;
            bind(port)
                .await
                .map_err(|error| PortError::Taken(port, error))
        }
        Err(error) if error.kind() == io::ErrorKind::InvalidData => Err(PortError::Unreadable),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let keep = async {
                std::fs::create_dir_all(data_dir)?;
                let listener = bind(0).await?;
                // Before anybody hears of it, so no edit can be under a port that nobody knows later.
                small_file::write(&path, &listener.local_addr()?.port().to_string())?;
                Ok(listener)
            };
            keep.await.map_err(PortError::Folder)
        }
        Err(error) => Err(PortError::Folder(error)),
    }
}

/// Lets the next start pick another port. The edits that wait under this one stay behind, so only the
/// director decides it.
pub fn forget(data_dir: &Path) -> io::Result<()> {
    std::fs::remove_file(data_dir.join(FILE))
}

async fn bind(port: u16) -> io::Result<TcpListener> {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_first_port_stays_until_somebody_gives_it_up() {
        let folder = tempfile::tempdir().unwrap();
        let data = folder.path().join("new");
        let first = listen(&data).await.unwrap();
        let port = first.local_addr().unwrap().port();
        // While another program has it, there is none, and it is still written down.
        for _ in 0..2 {
            let taken = listen(&data).await.unwrap_err();
            assert!(matches!(taken, PortError::Taken(was, _) if was == port));
        }
        drop(first);
        let again = listen(&data).await.unwrap();
        assert_eq!(again.local_addr().unwrap().port(), port);
        // It is still in use here, so the next one is another.
        forget(&data).unwrap();
        let other = listen(&data).await.unwrap().local_addr().unwrap().port();
        assert_ne!(other, port);
        assert_eq!(
            std::fs::read_to_string(data.join(FILE)).unwrap(),
            other.to_string()
        );
    }

    #[tokio::test]
    async fn a_damaged_note_never_passes_for_a_first_start() {
        let folder = tempfile::tempdir().unwrap();
        for damaged in [&b""[..], b"0", b"99999", b"port", b"\xff\xfe"] {
            std::fs::write(folder.path().join(FILE), damaged).unwrap();
            let error = listen(folder.path()).await.unwrap_err();
            assert!(matches!(error, PortError::Unreadable), "{damaged:?}");
            let kept = std::fs::read(folder.path().join(FILE)).unwrap();
            assert_eq!(kept, damaged);
        }
    }
}
