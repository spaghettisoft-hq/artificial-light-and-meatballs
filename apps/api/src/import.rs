//! `alm-api import-storyboard` turns a `storyboard/v1` file into a project on a running server.
//!
//! It is an ordinary client, and gets in as an agent. Every id comes from the file, so running it again changes nothing.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use alm_core::data::cut::{Cut, CutStatus, Fit, Format, Mix, Section};
use alm_core::data::library::{Origin, Rights};
use alm_core::data::project::{Aspect, Project, ProjectType, Stage, Workspace};
use alm_core::data::story::{Advance, Beat, Scene, SceneSource, SceneStatus};
use alm_core::data::{Data, Kind};
use alm_core::script::{self, Line};
use alm_core::{Fields, Rank};
use alm_protocol::{ChangeRequest, Entities, ErrorBody, Op, UploadRequest, UploadState};
use reqwest::{RequestBuilder, Response, StatusCode};
use serde::Deserialize;
use serde_json::json;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use uuid::Uuid;

use crate::media::files;
use crate::session::SessionFile;
use crate::{Fatal, MAX_BODY};

/// The namespace for ids made from a storyboard's own ids.
const STORYBOARDS: Uuid = Uuid::from_u128(0x5c1b_35f2_6a0e_4f0e_9d6c_0d9a_1b1f_7a01);

const USAGE: &str =
    "usage: alm-api import-storyboard <file> [--movie <path>] [--session <session.json>]";

#[derive(Debug)]
pub struct Import {
    storyboard: PathBuf,
    movie: Option<PathBuf>,
    server: Server,
}

impl Import {
    /// `session` is the file of the running server, from `ALM_SESSION_FILE`. An argument goes first.
    pub fn from_args(args: &[String], session: Option<String>) -> Result<Self, Fatal> {
        let mut storyboard = None;
        let mut movie = None;
        let mut session = session;
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--movie" => movie = Some(args.next().ok_or(USAGE)?.into()),
                "--session" => session = Some(args.next().ok_or(USAGE)?.to_owned()),
                file if storyboard.is_none() && !file.starts_with('-') => {
                    storyboard = Some(file.into());
                }
                _ => return Err(USAGE.into()),
            }
        }
        let session = std::fs::read_to_string(session.ok_or(USAGE)?)?;
        let server = Server {
            http: reqwest::Client::new(),
            session: serde_json::from_str(&session)?,
        };
        Ok(Self {
            storyboard: storyboard.ok_or(USAGE)?,
            movie,
            server,
        })
    }

    /// Returns what it did, in a sentence.
    pub async fn run(self) -> Result<String, Fatal> {
        let text = tokio::fs::read_to_string(&self.storyboard).await?;
        let storyboard: Storyboard = serde_json::from_str(&text)?;
        let ids = Ids::new(&storyboard);
        let created = self.server.change(&storyboard.create(&ids)?).await?;
        let imported = format!("{} is in ALM as project {}", storyboard.title, ids.project);
        let Some(movie) = &self.movie else {
            return Ok(imported);
        };
        let asset = self.server.upload(movie, ids.project).await?;
        self.server
            .change(&storyboard.attach(&ids, asset, &created)?)
            .await?;
        Ok(format!("{imported}, with its film as asset {asset}"))
    }
}

#[derive(Debug, Deserialize)]
struct Storyboard {
    id: String,
    title: String,
    cut: String,
    fps: u32,
    scenes: Vec<StoryScene>,
}

#[derive(Debug, Deserialize)]
struct StoryScene {
    id: String,
    title: String,
    start: f64,
    end: f64,
    action: String,
    dialogue: String,
    sound: String,
}

struct Ids {
    project: Uuid,
    cut: Uuid,
    scenes: Vec<Uuid>,
}

impl Ids {
    fn new(storyboard: &Storyboard) -> Self {
        let project = Uuid::new_v5(&STORYBOARDS, storyboard.id.as_bytes());
        let inside = |name: &str| Uuid::new_v5(&project, name.as_bytes());
        Self {
            project,
            cut: inside("cut"),
            scenes: storyboard
                .scenes
                .iter()
                .map(|scene| inside(&scene.id))
                .collect(),
        }
    }
}

impl StoryScene {
    fn range(&self, fps: u32) -> Result<(u32, u32), Fatal> {
        Ok((frame(self.start, fps)?, frame(self.end, fps)?))
    }

    /// A scene without words is one silent beat, so it still takes its time on screen.
    fn lines(&self) -> Vec<Line> {
        let mut lines = script::split_dialogue(&self.dialogue);
        if lines.is_empty() {
            lines.push(Line {
                speaker: None,
                text: String::new(),
            });
        }
        lines
    }
}

fn frame(seconds: f64, fps: u32) -> Result<u32, Fatal> {
    let nearest = (seconds * f64::from(fps)).round();
    // `as` is not allowed here, and text is the conversion the standard library checks.
    Ok(format!("{nearest:.0}").parse()?)
}

impl Storyboard {
    /// The change that makes the project, its cut, its scenes and their beats.
    fn create(&self, ids: &Ids) -> Result<ChangeRequest, Fatal> {
        let mut ops = vec![create(ids.project, None, self.project(ids))?];
        ops.push(create(ids.cut, Some(ids.project), self.empty_cut())?);
        let mut order = Rank::first();
        for (scene, id) in self.scenes.iter().zip(&ids.scenes) {
            let (start, end) = scene.range(self.fps)?;
            let data = Scene {
                order: order.clone(),
                title: scene.title.clone(),
                status: SceneStatus::Open,
                action: scene.action.clone(),
                sound: scene.sound.clone(),
                frame_asset_id: None,
                set_id: None,
                source: Some(SceneSource {
                    cut_id: ids.cut,
                    start,
                    end,
                }),
                min_frames: None,
                outfits: None,
                ways: None,
                way: None,
                bookend: None,
                previs: None,
            };
            ops.push(create(*id, Some(ids.project), data)?);
            order = next(&order)?;
            for (index, beat) in beats(*id, scene, end - start)?.into_iter().enumerate() {
                let beat_id = Uuid::new_v5(id, index.to_string().as_bytes());
                ops.push(create(beat_id, Some(ids.project), beat)?);
            }
        }
        let id = Uuid::new_v5(&ids.project, b"import");
        Ok(ChangeRequest {
            id,
            label: format!("Imported {}", self.title),
            ops,
        })
    }

    fn project(&self, ids: &Ids) -> Project {
        Project {
            r#type: ProjectType::Commercial,
            title: self.title.clone(),
            idea: None,
            stage: Stage::Cut,
            workspace: Workspace::Studio,
            fps: self.fps,
            aspect: Aspect::Wide,
            brand_id: None,
            product_id: None,
            campaign_id: None,
            casting: None,
            cover_asset_id: None,
            target_frames: None,
            main_cut_id: Some(ids.cut),
            look: None,
            voices: None,
            archived: false,
            seen_at: None,
        }
    }

    /// `Demo film  /  Cut 08` is cut number 8, called `Cut 08`.
    fn empty_cut(&self) -> Cut {
        let name = self.cut.rsplit('/').next().unwrap_or(&self.cut).trim();
        let digits = name.trim_start_matches(|c: char| !c.is_ascii_digit());
        Cut {
            name: name.to_owned(),
            number: digits.parse().unwrap_or(1),
            parent_id: None,
            version_of: None,
            target_frames: None,
            clip: None,
            status: CutStatus::Draft,
            sections: Vec::new(),
            mix: Mix {
                tracks: Vec::new(),
                scores: Vec::new(),
                active_score_id: None,
                stops: None,
                duck_db: -12.0,
                target_lufs: -16.0,
            },
            signs: None,
            captions: None,
            sound_check: None,
            look: None,
            render_asset_id: None,
            format: Format {
                width: 1920,
                height: 1080,
                fps: self.fps,
            },
            basis: BTreeMap::new(),
        }
    }

    /// The change that puts a film into the cut, one clip for each scene.
    fn attach(&self, ids: &Ids, asset: Uuid, created: &Entities) -> Result<ChangeRequest, Fatal> {
        let mut sections = Vec::new();
        for (scene, id) in self.scenes.iter().zip(&ids.scenes) {
            let (start, end) = scene.range(self.fps)?;
            sections.push(Section::Clip {
                id: scene.id.clone(),
                frames: end - start,
                scene_id: Some(*id),
                asset_id: asset,
                r#in: start,
                fit: Fit::Contain,
                muted: false,
                focus: None,
                hold: false,
            });
        }
        let basis: BTreeMap<Uuid, i64> = created
            .entities
            .iter()
            .filter(|entity| entity.kind == Kind::Scene)
            .map(|entity| (entity.id, entity.rev))
            .collect();
        let patch = Fields::from_iter([
            ("renderAssetId".to_owned(), json!(asset)),
            ("sections".to_owned(), json!(sections)),
            ("status".to_owned(), json!(CutStatus::Ready)),
            ("basis".to_owned(), json!(basis)),
        ]);
        Ok(ChangeRequest {
            id: Uuid::new_v5(&ids.cut, asset.as_bytes()),
            label: format!("Added the film to {}", self.title),
            ops: vec![Op::Patch {
                id: ids.cut,
                base_rev: 1,
                patch,
            }],
        })
    }
}

fn beats(scene_id: Uuid, scene: &StoryScene, frames: u32) -> Result<Vec<Beat>, Fatal> {
    let lines = scene.lines();
    let shares = script::share_frames(frames, &lines);
    let mut order = Rank::first();
    let mut beats = Vec::with_capacity(lines.len());
    for (line, frames) in lines.into_iter().zip(shares) {
        let after = next(&order)?;
        beats.push(Beat {
            scene_id,
            order: std::mem::replace(&mut order, after),
            speaker: line.speaker,
            character_id: None,
            line: line.text,
            action: String::new(),
            advance: Advance::Frames { frames },
            gap_frames: 0,
            frame_asset_id: None,
            r#move: None,
            gesture: None,
            alternates: Vec::new(),
            voice_asset_id: None,
            pace: None,
            from: None,
        });
    }
    Ok(beats)
}

fn next(order: &Rank) -> Result<Rank, Fatal> {
    Ok(Rank::between(Some(order), None).ok_or("too many scenes")?)
}

fn create(id: Uuid, project_id: Option<Uuid>, data: impl Into<Data>) -> Result<Op, Fatal> {
    let data = data.into();
    Ok(Op::Create {
        kind: data.kind(),
        id,
        project_id,
        data: data.to_fields()?,
    })
}

#[derive(Debug)]
struct Server {
    http: reqwest::Client,
    session: SessionFile,
}

impl Server {
    fn request(&self, method: reqwest::Method, path: &str) -> RequestBuilder {
        let request = self
            .http
            .request(method, format!("{}{path}", self.session.origin));
        request
            .bearer_auth(&self.session.agent)
            .header("X-ALM", "1")
            .header("X-ALM-Agent", "importer")
    }

    async fn change(&self, change: &ChangeRequest) -> Result<Entities, Fatal> {
        let request = self
            .request(reqwest::Method::POST, "/api/changes")
            .json(change);
        Ok(accept(request.send().await?).await?.json().await?)
    }

    async fn upload(&self, movie: &Path, project: Uuid) -> Result<Uuid, Fatal> {
        let mut file = File::open(movie).await?;
        let sha256 = {
            let mut file = std::fs::File::open(movie)?;
            tokio::task::spawn_blocking(move || files::hash(&mut file)).await??
        };
        let extension = movie.extension().and_then(|extension| extension.to_str());
        let request = UploadRequest {
            sha256,
            bytes: file.metadata().await?.len(),
            name: movie
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            mime: match extension {
                Some("mov") => "video/quicktime",
                Some("webm") => "video/webm",
                _ => "video/mp4",
            }
            .to_owned(),
            project_id: Some(project),
            silent_only: None,
            rights: Some(Rights::Unknown),
            origin: Some(Origin::Import),
            workspace: Workspace::Studio,
            derived_from: None,
            made_from: None,
        };
        let started = self
            .request(reqwest::Method::POST, "/api/uploads")
            .json(&request);
        let mut state: UploadState = accept(started.send().await?).await?.json().await?;
        let mut upload = Uuid::nil();
        loop {
            let offset = match state {
                UploadState::Asset { asset_id } => return Ok(asset_id),
                UploadState::Started { upload_id, offset } => {
                    upload = upload_id;
                    offset
                }
                UploadState::Partial { offset } => offset,
                UploadState::Derived { .. } => {
                    return Err("ALM kept the film but not as one".into());
                }
            };
            file.seek(std::io::SeekFrom::Start(offset)).await?;
            let mut part = Vec::new();
            (&mut file)
                .take(u64::try_from(MAX_BODY)?)
                .read_to_end(&mut part)
                .await?;
            let sent = self
                .request(reqwest::Method::PATCH, &format!("/api/uploads/{upload}"))
                .header("Upload-Offset", offset)
                .body(part);
            state = accept(sent.send().await?).await?.json().await?;
        }
    }
}

/// Turns a refusal into its plain sentence.
async fn accept(response: Response) -> Result<Response, Fatal> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    if status == StatusCode::CONFLICT {
        return Err("Someone has edited this cut since, so nothing was changed.".into());
    }
    let text = response.text().await?;
    let message = serde_json::from_str::<ErrorBody>(&text).map_or(text, |body| body.error.message);
    Err(format!("{status}: {message}").into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_demo_storyboards_keep_every_word_and_frame() {
        for (file, scenes, frames) in [
            (
                include_str!("../../../seed/demo/last-fork.storyboard.json"),
                15,
                3324,
            ),
            (
                include_str!("../../../seed/demo/nine-oclock.storyboard.json"),
                6,
                438,
            ),
        ] {
            let storyboard: Storyboard = serde_json::from_str(file).unwrap();
            assert_eq!(storyboard.scenes.len(), scenes);
            let mut at = 0;
            for scene in &storyboard.scenes {
                let (start, end) = scene.range(storyboard.fps).unwrap();
                assert_eq!(start, at);
                at = end;
                let beats = beats(Uuid::nil(), scene, end - start).unwrap();
                let total: u32 = beats
                    .iter()
                    .map(|beat| match beat.advance {
                        Advance::Frames { frames } => frames,
                        Advance::Auto | Advance::Cue { .. } => 0,
                    })
                    .sum();
                assert_eq!(total, end - start, "{}", scene.title);
                let words: Vec<String> = beats
                    .iter()
                    .map(|beat| match &beat.speaker {
                        Some(speaker) => format!("{speaker}: {}", beat.line),
                        None => beat.line.clone(),
                    })
                    .collect();
                assert_eq!(words.join("\n"), scene.dialogue);
            }
            assert_eq!(at, frames);
        }
    }
}
