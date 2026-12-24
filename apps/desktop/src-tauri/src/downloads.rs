//! Files go to Downloads under their own name, and Finder shows them. A file has its real name
//! only once all of it is there.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use tauri::webview::DownloadEvent;
use tauri::{Manager, Url, Webview};

use crate::mac::{self, Question};

#[derive(Debug, Default)]
pub(crate) struct Downloads(Mutex<Vec<Going>>);

#[derive(Debug)]
struct Going {
    url: Url,
    part: PathBuf,
    done: PathBuf,
    /// Whether it worked, once macOS has said so.
    ended: Option<bool>,
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri's callback gives the event away"
)]
pub(crate) fn handle(webview: Webview, event: DownloadEvent<'_>) -> bool {
    let downloads = webview.state::<Downloads>();
    let mut going = downloads.0.lock().unwrap_or_else(PoisonError::into_inner);
    match event {
        DownloadEvent::Requested { url, destination } => {
            let Some(folder) = destination.parent() else {
                return false;
            };
            let name = name_for(&url, destination);
            let taken = |path: &Path| {
                // A part that a crash left behind would make this download fail.
                path.exists()
                    || part_of(path).exists()
                    || going.iter().any(|each| each.done == path)
            };
            let done = free_path(folder, &name, taken);
            *destination = part_of(&done);
            going.push(Going {
                url,
                part: destination.clone(),
                done,
                ended: None,
            });
        }
        DownloadEvent::Finished { url, success, .. } => {
            let size = |part: &Path| fs::metadata(part).map_or(0, |file| file.len());
            for (each, whole) in end(&mut going, &url, success, size) {
                if whole && fs::rename(&each.part, &each.done).is_ok() {
                    mac::reveal(&each.done);
                } else {
                    drop(fs::remove_file(&each.part));
                    mac::tell(webview.app_handle(), failed(&each.done));
                }
            }
        }
        _ => {}
    }
    true
}

fn part_of(done: &Path) -> PathBuf {
    let mut part = done.as_os_str().to_owned();
    part.push(".download");
    part.into()
}

/// Notes that a download of `url` ended, and returns those that can be settled, each with whether
/// it is whole.
///
/// macOS names only the address, so with two of one file on the way nobody can say which ended.
/// They wait for each other. Then as many as worked are whole, and those are the largest, because
/// one address is one file.
fn end(
    going: &mut Vec<Going>,
    url: &Url,
    success: bool,
    size: impl Fn(&Path) -> u64,
) -> Vec<(Going, bool)> {
    let same = |each: &&mut Going| each.url == *url && each.ended.is_none();
    if let Some(each) = going.iter_mut().find(same) {
        each.ended = Some(success);
    }
    if going
        .iter()
        .any(|each| each.url == *url && each.ended.is_none())
    {
        return Vec::new();
    }
    let mut ended: Vec<Going> = going.extract_if(.., |each| each.url == *url).collect();
    let worked = ended.iter().filter(|each| each.ended == Some(true)).count();
    ended.sort_by_key(|each| std::cmp::Reverse(size(&each.part)));
    ended
        .into_iter()
        .enumerate()
        .map(|(at, each)| (each, at < worked))
        .collect()
}

fn failed(file: &Path) -> Question {
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    Question::note(
        &format!("“{name}” did not download."),
        "The connection to the studio broke, or this Mac is out of space. Nothing was kept. Try it again.",
    )
}

/// ALM puts a file's name in its address. Anything else keeps the name the server gave it.
fn name_for(url: &Url, suggested: &Path) -> String {
    let named = url
        .query_pairs()
        .find(|(key, _)| key == "name")
        .map(|(_, name)| name.into_owned());
    let name = named.unwrap_or_else(|| {
        suggested
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    });
    // A slash would leave the folder, a colon is a slash to Finder, and a dot hides the file.
    let safe: String = name
        .chars()
        .map(|each| {
            if matches!(each, '/' | ':' | '\0') {
                '-'
            } else {
                each
            }
        })
        .collect();
    let safe = safe.trim_start_matches('.').trim();
    if safe.is_empty() {
        "ALM download".to_owned()
    } else {
        safe.to_owned()
    }
}

/// "Cut.mp4", then "Cut 2.mp4", as Finder does it.
fn free_path(folder: &Path, name: &str, taken: impl Fn(&Path) -> bool) -> PathBuf {
    let (stem, dot, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) => (stem, ".", extension),
        None => (name, "", ""),
    };
    let first = folder.join(name);
    if !taken(&first) {
        return first;
    }
    (2_u32..=9999)
        .map(|count| folder.join(format!("{stem} {count}{dot}{extension}")))
        .find(|path| !taken(path))
        .unwrap_or(first)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(address: &str) -> String {
        name_for(&Url::parse(address).unwrap(), Path::new("/d/sent.bin"))
    }

    #[test]
    fn files_keep_their_name_and_stay_in_the_folder() {
        assert_eq!(
            name("https://alm.test/media/ab?name=Cut%204.1%20%E2%80%94%20final.mp4"),
            "Cut 4.1 — final.mp4"
        );
        assert_eq!(name("https://alm.test/media/ab"), "sent.bin");
        assert_eq!(
            name("https://alm.test/media/ab?name=..%2F..%2F.zshrc"),
            "-..-.zshrc"
        );
        assert_eq!(name("https://alm.test/media/ab?name=.zshrc"), "zshrc");
        assert_eq!(name("https://alm.test/media/ab?name=..."), "ALM download");
    }

    #[test]
    fn a_second_copy_gets_a_number_before_the_extension() {
        let folder = Path::new("/d");
        let taken = |path: &Path| {
            ["/d/Cut 4.1.mp4", "/d/Cut 4.1 2.mp4", "/d/notes"].contains(&path.to_str().unwrap())
        };
        assert_eq!(
            free_path(folder, "Cut 4.1.mp4", taken),
            Path::new("/d/Cut 4.1 3.mp4")
        );
        assert_eq!(free_path(folder, "new.png", taken), Path::new("/d/new.png"));
        assert_eq!(free_path(folder, "notes", taken), Path::new("/d/notes 2"));
    }

    #[test]
    fn two_downloads_of_one_file_are_never_mistaken_for_each_other() {
        let going = |address: &str, done: &str| Going {
            url: Url::parse(address).unwrap(),
            part: part_of(Path::new(done)),
            done: done.into(),
            ended: None,
        };
        let film = "https://alm.test/media/ab";
        let url = Url::parse(film).unwrap();
        let other = Url::parse("https://alm.test/media/cd").unwrap();
        // The first is cut off at 10 bytes. The second has all 90.
        let size = |part: &Path| {
            if part == Path::new("/d/a.mp4.download") {
                10
            } else {
                90
            }
        };
        for order in [[true, false], [false, true]] {
            let mut all = vec![
                going(film, "/d/a.mp4"),
                going(other.as_str(), "/d/b.mp4"),
                going(film, "/d/a 2.mp4"),
            ];
            assert!(end(&mut all, &url, order[0], size).is_empty());
            let settled: Vec<_> = end(&mut all, &url, order[1], size)
                .into_iter()
                .map(|(each, whole)| (each.done, whole))
                .collect();
            assert_eq!(
                settled,
                [("/d/a 2.mp4".into(), true), ("/d/a.mp4".into(), false)]
            );
            assert_eq!(
                end(&mut all, &other, true, size).len(),
                1,
                "another file waits for nobody"
            );
            assert!(end(&mut all, &other, true, size).is_empty());
        }
    }
}
