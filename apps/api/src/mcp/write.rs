//! Tools that change something other than the script.

use alm_core::data::cut::{Cut, CutStatus, Section};
use alm_core::data::library::CharacterNote;
use alm_core::data::story::{Alternate, Scene};
use alm_core::data::{Data, Kind, Shot};
use alm_core::job::JobType;
use alm_core::newer::read_strictly;
use alm_core::note::{Note, NoteSource, NoteState, NoteTarget, Severity};
use alm_core::spending::Money;
use alm_core::{Fields, Rank, Refusal};
use alm_protocol::{ApprovalRequest, Entities, JobRequest};
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use super::desk::{Desk, Page, Patch, create, of};
use crate::db::Id;
use crate::error::ApiError;
use crate::{changes, jobs, spending, store};

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct AddAlternates {
    beat_id: Uuid,
    alternates: Vec<NewAlternate>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct NewAlternate {
    text: String,
    /// Why it might play better, in a few words.
    why: Option<String>,
}

pub(super) async fn add_alternates(
    desk: &Desk<'_>,
    args: AddAlternates,
) -> Result<String, ApiError> {
    let item = desk.item(args.beat_id, Kind::Beat).await?;
    let (Data::Beat(beat), Some(project)) = (item.data, item.project_id) else {
        return Err(ApiError::NotFound);
    };
    let count = args.alternates.len();
    let mut alternates = beat.alternates;
    alternates.extend(args.alternates.into_iter().map(|new| Alternate {
        id: Uuid::now_v7().to_string(),
        text: new.text,
        why: new.why,
        author: desk.author.clone(),
    }));
    let patch = Patch::default().set("alternates", alternates)?;
    let label = format!("Offered {count} other lines");
    let change = desk
        .change(&label, vec![patch.op(item.id, item.rev)])
        .await?;
    let link = desk.scene_link(project, beat.scene_id);
    Ok(format!(
        "Added {count} alternates.\n{}",
        change.receipt(&link)
    ))
}

/// Where a note can get to by an agent's work.
#[derive(Debug, Clone, Copy, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
enum Progress {
    Working,
    Done,
    Failed,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct UpdateNote {
    note_id: Uuid,
    /// The rev you read.
    rev: i64,
    state: Progress,
    /// What you did, or why you couldn't. `done` and `failed` need it.
    reply: Option<String>,
    /// The change that answers the note.
    change_id: Option<Uuid>,
}

pub(super) async fn update_note(desk: &Desk<'_>, args: UpdateNote) -> Result<String, ApiError> {
    let item = desk.item(args.note_id, Kind::Note).await?;
    let (Data::Note(note), Some(project)) = (&item.data, item.project_id) else {
        return Err(ApiError::NotFound);
    };
    let (goal, label) = match args.state {
        Progress::Working => (NoteState::Working, "Started on a note"),
        Progress::Done => (NoteState::Done, "Finished a note"),
        Progress::Failed => (NoteState::Failed, "Couldn't do a note"),
    };
    let is_silent = args
        .reply
        .as_ref()
        .is_none_or(|reply| reply.trim().is_empty());
    if goal != NoteState::Working && is_silent {
        return Err(Refusal::invalid("Say what you did, or why you couldn't, in `reply`.").into());
    }
    if note.state == NoteState::Draft {
        let why = "That note is still a draft. Only the director sends it.";
        return Err(Refusal::new("note_state", why).into());
    }
    if note.state == goal && args.reply.is_none() && args.change_id.is_none() {
        let name = goal.name();
        return Ok(format!(
            "The note is already {name}. note={} rev={}",
            item.id, item.rev
        ));
    }
    let patch = Patch::default()
        .set("state", goal)?
        .set("reply", args.reply)?
        .set("resultChangeId", args.change_id)?;
    let change = desk
        .change(label, vec![patch.op(item.id, args.rev)])
        .await?;
    Ok(format!(
        "The note is {}. note={} rev={}\n{}",
        goal.name(),
        item.id,
        change.rev(item.id),
        change.receipt(&desk.link(project))
    ))
}

#[derive(Debug, Clone, Copy, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
enum HowBad {
    High,
    Medium,
    Low,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct AddNote {
    project_id: Uuid,
    body: String,
    scene_id: Option<Uuid>,
    beat_id: Option<Uuid>,
    shot_id: Option<Uuid>,
    cut_id: Option<Uuid>,
    /// The first frame it is about, in the cut or the live film.
    start: Option<u32>,
    /// The frame after the last one.
    end: Option<u32>,
    severity: Option<HowBad>,
}

pub(super) async fn add_note(desk: &Desk<'_>, args: AddNote) -> Result<String, ApiError> {
    desk.project(args.project_id).await?;
    let id = Uuid::now_v7();
    let note = Note {
        body: args.body,
        state: NoteState::Draft,
        target: NoteTarget {
            cut_id: args.cut_id,
            start: args.start,
            end: args.end,
            scene_id: args.scene_id,
            beat_id: args.beat_id,
            shot_id: args.shot_id,
            region: None,
        },
        source: NoteSource::Agent,
        seat: None,
        severity: args.severity.map(|severity| match severity {
            HowBad::High => Severity::High,
            HowBad::Medium => Severity::Medium,
            HowBad::Low => Severity::Low,
        }),
        reply: None,
        result_change_id: None,
        dismissed_why: None,
    };
    let op = create(id, args.project_id, &note.into())?;
    let change = desk.change("Left a note", vec![op]).await?;
    let receipt = change.receipt(&desk.link(args.project_id));
    Ok(format!(
        "Left it for the director. note={id} rev=1\n{receipt}"
    ))
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct AddCharacterNote {
    character_id: Uuid,
    text: String,
}

pub(super) async fn add_character_note(
    desk: &Desk<'_>,
    args: AddCharacterNote,
) -> Result<String, ApiError> {
    let item = desk.item(args.character_id, Kind::Character).await?;
    let Data::Character(character) = item.data else {
        return Err(ApiError::NotFound);
    };
    let mut notes = character.notes;
    notes.push(CharacterNote {
        id: Uuid::now_v7().to_string(),
        text: args.text,
        author: desk.author.clone(),
        at: desk.app.clock.now(),
    });
    let patch = Patch::default().set("notes", notes)?;
    let label = format!("Added a note about {}", character.name);
    let change = desk
        .change(&label, vec![patch.op(item.id, item.rev)])
        .await?;
    let link = match item.project_id {
        Some(project) => desk.link(project),
        None => format!("{}/library", desk.origin),
    };
    Ok(format!("Noted.\n{}", change.receipt(&link)))
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ProposeShot {
    scene_id: Uuid,
    /// The beats it covers, in order.
    beat_ids: Vec<Uuid>,
    title: String,
    /// Framing and movement, such as "Slow push in, eye level".
    camera: String,
    /// What the model should make.
    prompt: String,
    frames: u32,
    /// Everyone in the picture. ALM checks that their likeness may be used. When you change a
    /// shot, leave out this and anything below it to keep what it has.
    character_ids: Option<Vec<Uuid>>,
    set_id: Option<Uuid>,
    model: Option<String>,
    /// Settings for the model.
    params: Option<Fields>,
    /// Pass a planned shot's id and rev to change it instead of adding one.
    shot_id: Option<Uuid>,
    rev: Option<i64>,
}

pub(super) async fn propose_shot(desk: &Desk<'_>, args: ProposeShot) -> Result<String, ApiError> {
    let scene = desk.item(args.scene_id, Kind::Scene).await?;
    let Some(project) = scene.project_id else {
        return Err(ApiError::NotFound);
    };
    let link = desk.scene_link(project, scene.id);
    if let Some(id) = args.shot_id {
        desk.item(id, Kind::Shot).await?;
        let rev = args
            .rev
            .ok_or_else(|| Refusal::invalid("Pass the shot's `rev` to change it."))?;
        let patch = Patch::default()
            .set("sceneId", scene.id)?
            .set("beatIds", args.beat_ids)?
            .set("title", args.title)?
            .set("camera", args.camera)?
            .set("prompt", args.prompt)?
            .set("frames", args.frames)?
            .set("characterIds", args.character_ids)?
            .set("setId", args.set_id)?
            .set("model", args.model)?
            .set("params", args.params)?;
        let change = desk
            .change("Changed a shot", vec![patch.op(id, rev)])
            .await?;
        let rev = change.rev(id);
        return Ok(format!(
            "Changed. shot={id} rev={rev}\n{}",
            change.receipt(&link)
        ));
    }
    let mut shot = Shot {
        scene_id: scene.id,
        order: Rank::first(),
        beat_ids: args.beat_ids,
        title: args.title,
        camera: args.camera,
        prompt: args.prompt,
        character_ids: args.character_ids.unwrap_or_default(),
        left_out_ids: None,
        set_id: args.set_id,
        model: args.model,
        params: args.params.unwrap_or_default(),
        frames: args.frames,
        picked_take_id: None,
        video_reference_asset_ids: Vec::new(),
    };
    let all = desk.all(project, &[Kind::Shot]).await?;
    let last = of::<Shot>(&all)
        .filter(|(_, other)| other.scene_id == shot.scene_id)
        .map(|(_, other)| &other.order)
        .max();
    shot.order = Rank::between(last, None).unwrap_or_else(Rank::first);
    let id = Uuid::now_v7();
    let op = create(id, project, &shot.into())?;
    let change = desk.change("Planned a shot", vec![op]).await?;
    Ok(format!(
        "Planned. shot={id} rev=1\n{}",
        change.receipt(&link)
    ))
}

/// Work that costs nothing.
#[derive(Debug, Clone, Copy, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
enum FreeJob {
    Quote,
    Voice,
    Render,
    Export,
    Panel,
    Pitch,
    Write,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StartJob {
    project_id: Uuid,
    r#type: FreeJob,
    /// What the job works on, as this tool's description says for each type.
    input: Fields,
}

pub(super) async fn start_job(desk: &Desk<'_>, args: StartJob) -> Result<String, ApiError> {
    desk.project(args.project_id).await?;
    let id = Uuid::now_v7();
    let request = JobRequest {
        id,
        r#type: match args.r#type {
            FreeJob::Quote => JobType::Quote,
            FreeJob::Voice => JobType::Voice,
            FreeJob::Render => JobType::Render,
            FreeJob::Export => JobType::Export,
            FreeJob::Panel => JobType::Panel,
            FreeJob::Pitch => JobType::Pitch,
            FreeJob::Write => JobType::Write,
        },
        project_id: Some(args.project_id),
        input: args.input,
    };
    jobs::start(desk.app, &desk.author, request, None).await?;
    let link = desk.link(args.project_id);
    Ok(format!(
        "Queued. job={id}\nCheck it with job_status.\n{link}"
    ))
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RequestSpending {
    /// A finished `quote` job. Each quote can be used once.
    quote_id: Uuid,
    /// The most the director would pay, in whole credits, or in whole dollars when the quote is in dollars. It has
    /// to cover the quote.
    cap_credits: Option<u32>,
    /// One sentence on what he gets for it.
    reason: Option<String>,
    /// Use what is left of an approval he already gave, instead of a cap and a reason.
    approval_id: Option<Uuid>,
}

pub(super) async fn request_spending(
    desk: &Desk<'_>,
    args: RequestSpending,
) -> Result<String, ApiError> {
    let quote = desk.item(args.quote_id, Kind::Job).await?;
    let link = quote.project_id.map(|project| desk.link(project));
    let link = link.unwrap_or_default();
    if let Some(approval) = args.approval_id {
        let done = spending::add_quote(desk.app, &desk.author, approval, quote.id).await?;
        let takes = list_started(&done);
        return Ok(format!(
            "Queued under approval={approval}, one at a time.\n{takes}{link}"
        ));
    }
    let (Some(cap), Some(reason)) = (args.cap_credits, args.reason) else {
        return Err(Refusal::invalid(
            "Pass `capCredits` and `reason` to ask the director, or `approvalId` to use an approval they gave.",
        )
        .into());
    };
    let id = Uuid::now_v7();
    let request = ApprovalRequest {
        id,
        quote_id: quote.id,
        cap_centicredits: u64::from(cap) * 100,
        reason,
        basis: None,
        expires_at: None,
    };
    let done = spending::ask(desk.app, &desk.author, request).await?;
    let waiting = list_started(&done);
    let asked = done.entities.iter().find(|entity| entity.id == id);
    let provider = asked.and_then(|asked| asked.data.get("provider")?.as_str());
    let cap = Money::at(provider.unwrap_or_default(), u64::from(cap) * 100);
    Ok(format!(
        "Asked the director for up to {cap}. Nothing is spent until they say yes in ALM, and then \
         the takes start by themselves. approval={id}\n{waiting}{link}"
    ))
}

/// The jobs that go on, and why any other was left out.
fn list_started(done: &Entities) -> String {
    let mut text = String::new();
    for entity in done
        .entities
        .iter()
        .filter(|entity| entity.kind == Kind::Job)
    {
        match entity.data.get("error").and_then(Value::as_str) {
            Some(why) => text.line(format_args!("Left out: {why}")),
            None => text.line(format_args!("job={}", entity.id)),
        }
    }
    text
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MakeCutVersion {
    /// The cut to start from. It stays as it is.
    cut_id: Uuid,
    /// Leave it out to keep the name.
    name: Option<String>,
    /// The whole new list, in the shape `list_cuts` gives for one cut.
    sections: Option<Vec<Fields>>,
    /// The whole new mix, in the shape `list_cuts` gives for one cut.
    mix: Option<Fields>,
    /// The whole new list of words over the picture, or an empty one.
    signs: Option<Vec<Fields>>,
    /// The whole new list of captions, or an empty one. They replace the ones from the script.
    captions: Option<Vec<Fields>>,
}

pub(super) async fn make_cut_version(
    desk: &Desk<'_>,
    args: MakeCutVersion,
) -> Result<String, ApiError> {
    let parent = desk.item(args.cut_id, Kind::Cut).await?;
    let (Data::Cut(old), Some(project)) = (parent.data, parent.project_id) else {
        return Err(ApiError::NotFound);
    };
    let mut cut = Cut {
        name: args.name.unwrap_or_else(|| old.name.clone()),
        parent_id: Some(parent.id),
        status: CutStatus::Draft,
        // The director listened to the old one.
        sound_check: None,
        render_asset_id: None,
        ..*old
    };
    let all = desk.all(project, &[Kind::Cut, Kind::Scene]).await?;
    if let Some(sections) = args.sections {
        cut.sections = parse(&list(sections), "sections")?;
        let used: Vec<Uuid> = cut.sections.iter().filter_map(Section::scene).collect();
        cut.basis = of::<Scene>(&all)
            .filter(|(scene, _)| used.contains(&scene.id))
            .map(|(scene, _)| (scene.id, u64::try_from(scene.rev).unwrap_or_default()))
            .collect();
    }
    if let Some(mix) = args.mix {
        cut.mix = parse(&Value::Object(mix), "mix")?;
    }
    if let Some(signs) = args.signs {
        cut.signs = parse(&list(signs), "signs")?;
    }
    if let Some(captions) = args.captions {
        cut.captions = parse(&list(captions), "captions")?;
    }
    let highest = of::<Cut>(&all).map(|(_, cut)| cut.number).max();
    cut.number = highest.unwrap_or_default().saturating_add(1);
    let (id, number) = (Uuid::now_v7(), cut.number);
    let op = create(id, project, &cut.into())?;
    let label = format!("Made cut {number}");
    let change = desk.change(&label, vec![op]).await?;
    let receipt = change.receipt(&format!("{}?cut={id}", desk.link(project)));
    Ok(format!("Made cut {number}. cut={id} rev=1\n{receipt}"))
}

fn list(items: Vec<Fields>) -> Value {
    Value::Array(items.into_iter().map(Value::Object).collect())
}

fn parse<T: DeserializeOwned + Serialize>(value: &Value, what: &str) -> Result<T, Refusal> {
    read_strictly(value)
        .map_err(|error| Refusal::invalid(format!("ALM can't read those {what}: {error}.")))
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Undo {
    change_id: Uuid,
}

pub(super) async fn undo(desk: &Desk<'_>, args: Undo) -> Result<String, ApiError> {
    let mut db = desk.app.db.reader.acquire().await?;
    let found: Option<(i64, String)> =
        sqlx::query_as("select seq, label from changes where id = $1")
            .bind(Id(args.change_id))
            .fetch_optional(&mut *db)
            .await?;
    let (seq, label) = found.ok_or(ApiError::NotFound)?;
    let touched = store::revisions(&mut db, seq, 0).await?;
    drop(db);
    for entity in &touched {
        desk.check_any(entity.id).await?;
    }
    let project = touched.iter().find_map(|entity| entity.project_id);
    let link = project.map_or_else(|| desk.origin.clone(), |project| desk.link(project));
    let id = Uuid::now_v7();
    let (is_new, _) = changes::undo(desk.app, &desk.author, args.change_id, id).await?;
    if !is_new {
        return Ok(format!("“{label}” was already taken back.\n{link}"));
    }
    Ok(format!(
        "Took back “{label}”. change={id} (undo that to bring it back)\n{link}"
    ))
}
