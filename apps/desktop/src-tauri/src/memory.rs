//! What the app remembers between launches: where the window was, the zoom and the look.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

/// In points, from the top left of the main screen.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(crate) struct Frame {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Kept {
    pub(crate) frame: Option<Frame>,
    pub(crate) full_screen: bool,
    pub(crate) zoom: f64,
    /// The web app's theme and its background, so the window starts in the right color.
    pub(crate) theme: String,
    pub(crate) canvas: [u8; 3],
}

impl Default for Kept {
    fn default() -> Self {
        Self {
            frame: None,
            full_screen: false,
            zoom: 1.0,
            theme: "studio-dark".to_owned(),
            canvas: [0x07, 0x11, 0x1c],
        }
    }
}

#[derive(Debug)]
pub(crate) struct Memory {
    file: PathBuf,
    kept: Mutex<Kept>,
}

impl Memory {
    /// A missing or damaged file is a fresh start.
    pub(crate) fn read(folder: &Path) -> Self {
        let file = folder.join("window.json");
        let kept = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            file,
            kept: Mutex::new(kept),
        }
    }

    pub(crate) fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Replaces the whole file at once, so a crash leaves the old one or the new one.
    pub(crate) fn write(&self) -> std::io::Result<()> {
        let bytes = serde_json::to_vec(&*self.kept())?;
        if let Some(folder) = self.file.parent() {
            fs::create_dir_all(folder)?;
        }
        let next = self.file.with_extension("json.next");
        fs::write(&next, bytes)?;
        fs::rename(next, &self.file)
    }
}

/// Where to open: the old place if its title bar can still be reached, no larger than its screen.
pub(crate) fn fit(old: Frame, screens: &[Frame]) -> Option<Frame> {
    let seen = |screen: &&Frame| {
        let across = (old.x + old.width).min(screen.x + screen.width) - old.x.max(screen.x);
        across >= 200.0 && old.y >= screen.y && old.y + 40.0 <= screen.y + screen.height
    };
    let screen = screens.iter().find(seen)?;
    Some(Frame {
        width: old.width.min(screen.width),
        height: old.height.min(screen.height),
        ..old
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Frame = Frame {
        x: 0.0,
        y: 0.0,
        width: 1728.0,
        height: 1117.0,
    };
    const DESK: Frame = Frame {
        x: 1728.0,
        y: -200.0,
        width: 2560.0,
        height: 1440.0,
    };

    #[test]
    fn remembers_across_launches_and_survives_a_damaged_file() {
        let folder = tempfile::tempdir().unwrap();
        let memory = Memory::read(&folder.path().join("new"));
        assert_eq!(*memory.kept(), Kept::default());
        memory.kept().frame = Some(LAPTOP);
        memory.kept().zoom = 1.25;
        memory.write().unwrap();
        let again = Memory::read(&folder.path().join("new"));
        assert_eq!(*again.kept(), *memory.kept());

        fs::write(folder.path().join("window.json"), "{\"zoom\":").unwrap();
        assert_eq!(*Memory::read(folder.path()).kept(), Kept::default());
    }

    #[test]
    fn a_window_on_a_screen_that_is_gone_opens_in_the_middle() {
        let there = Frame {
            x: 2000.0,
            y: 100.0,
            width: 1600.0,
            height: 1000.0,
        };
        assert_eq!(fit(there, &[LAPTOP, DESK]), Some(there));
        assert_eq!(fit(there, &[LAPTOP]), None);
        let above = Frame {
            y: -300.0,
            ..LAPTOP
        };
        assert_eq!(fit(above, &[LAPTOP]), None);
        let large = Frame {
            x: 10.0,
            y: 30.0,
            width: 3000.0,
            height: 2000.0,
        };
        assert_eq!(
            fit(large, &[LAPTOP]),
            Some(Frame {
                width: 1728.0,
                height: 1117.0,
                ..large
            })
        );
    }
}
