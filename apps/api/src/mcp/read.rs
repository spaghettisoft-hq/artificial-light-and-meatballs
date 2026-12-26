//! Tools that look. They answer in plain lines, which cost an agent half of what JSON does.

use alm_core::data::spending::ApprovalStatus;
use alm_core::data::story::{Advance, Beat, Scene};
use alm_core::data::{
    Approval, Brand, Character, Cut, Data, Kind, Project, Shot, Take, cut::Section,
};
use alm_core::job::{Job, JobType};
use alm_core::note::{Note, NoteState};
use alm_core::spending::{self as money, Money, QuoteInput, QuoteResult};
use alm_core::{Fields, Rank, Refusal};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

use super::desk::{Desk, Item, Page, clip, of};
use super::tools::{InProject, Nothing};
use crate::db::Id;
use crate::error::ApiError;
use crate::store::EntityRow;
use crate::{search, spending, sync};

/// Past this many letters, a project's later scenes are only named. It keeps the answer under
/// 8,000 tokens.
const ROOM: usize = 16_000;
/// The longest text in a summary.
const LINE: usize = 160;
/// The most rows any list shows.
const MOST: usize = 100;

pub(super) async fn list_projects(desk: &Desk<'_>, _: Nothing) -> Result<String, ApiError> {
    let rows: Vec<EntityRow> = sqlx::query_as(
        "select * from entities where kind = 'project' and not deleted order by updated_at desc",
    )
    .fetch_all(&desk.app.db.reader)
    .await?;
    let products = Products::load(desk).await?;
    let mut text = String::new();
    for row in rows {
        let item = Item::try_from(alm_protocol::Entity::from(row))?;
        if let Data::Project(project) = &item.data
            && !project.archived
            && !desk.stays_here(item.id).await?
        {
            let about = about(project)?;
            text.line(format_args!(
                "{} ({about})\n  project={}",
                project.title, item.id
            ));
            if let Some(product) = products.of(project) {
                text.line(format_args!("  For {product}"));
            }
        }
    }
    Ok(or_none(text, "There are no projects yet."))
}

/// Every version of every kit, to name the product a film is for.
struct Products(HashMap<Uuid, (Brand, bool)>);

impl Products {
    async fn load(desk: &Desk<'_>) -> Result<Self, ApiError> {
        let rows: Vec<EntityRow> = sqlx::query_as("select * from entities where kind = 'brand'")
            .fetch_all(&desk.app.db.reader)
            .await?;
        let mut kits = HashMap::new();
        for entity in rows.into_iter().map(alm_protocol::Entity::from) {
            let is_live = !entity.deleted;
            let item = Item::try_from(entity)?;
            if let Data::Brand(kit) = item.data {
                kits.insert(item.id, (*kit, is_live));
            }
        }
        Ok(Self(kits))
    }

    /// The product's name and id. It goes by the name of its newest version.
    fn of(&self, project: &Project) -> Option<String> {
        let first = |kit: Uuid| self.0.get(&kit)?.0.product_id.or(Some(kit));
        let product = project
            .product_id
            .or_else(|| project.brand_id.and_then(first))?;
        let versions = self
            .0
            .iter()
            .filter(|(id, (kit, _))| **id == product || kit.product_id == Some(product));
        let newest = versions.max_by_key(|(id, (kit, is_live))| (*is_live, kit.version, **id));
        newest.map(|(_, (kit, _))| format!("{} product={product}", kit.name))
    }
}

fn about(project: &Project) -> Result<String, Refusal> {
    let kind = word(project.r#type)?;
    let (stage, aspect) = (word(project.stage)?, word(project.aspect)?);
    Ok(format!("{kind}, {stage}, {aspect}, {} fps", project.fps))
}

pub(super) async fn read_project(desk: &Desk<'_>, args: InProject) -> Result<String, ApiError> {
    let (item, project) = desk.project(args.project_id).await?;
    let kinds = [Kind::Scene, Kind::Beat, Kind::Cut, Kind::Note];
    let all = desk.all(item.id, &kinds).await?;
    let mut text = format!(
        "{} ({})\nproject={} rev={}\n{}\n",
        project.title,
        about(&project)?,
        item.id,
        item.rev,
        desk.link(item.id)
    );
    if let Some(product) = Products::load(desk).await?.of(&project) {
        text.line(format_args!("For {product}"));
    }
    if let Some(idea) = &project.idea {
        text.line(format_args!("Idea: {}", clip(idea, 600)));
    }
    let waiting = of::<Note>(&all)
        .filter(|(_, note)| is_waiting(note.state))
        .count();
    text.line(format_args!(
        "{waiting} notes waiting for work (list_notes)"
    ));
    for (cut, data) in of::<Cut>(&all) {
        let status = word(data.status)?;
        text.line(format_args!(
            "Cut {} “{}” {status} cut={}",
            data.number, data.name, cut.id
        ));
    }
    text.push_str(&budgets(desk, item.id).await?);
    for (number, part) in story(&all).into_iter().enumerate() {
        let Part { item, scene, beats } = part;
        let status = word(scene.status)?;
        text.line(format_args!(
            "\n{}. {} [{status}] scene={} rev={}",
            number + 1,
            clip(&scene.title, 80),
            item.id,
            item.rev
        ));
        if text.len() > ROOM {
            text.line(format_args!("  {} beats (read_scene)", beats.len()));
            continue;
        }
        if !scene.action.is_empty() {
            text.line(format_args!("  {}", clip(&scene.action, LINE)));
        }
        for (beat, data) in beats {
            text.push_str(&line(beat, data, LINE));
        }
    }
    Ok(text)
}

/// One scene with its beats in order.
struct Part<'a> {
    item: &'a Item,
    scene: &'a Scene,
    beats: Vec<(&'a Item, &'a Beat)>,
}

fn story(all: &[Item]) -> Vec<Part<'_>> {
    let mut beats: HashMap<Uuid, Vec<(&Item, &Beat)>> = HashMap::new();
    for (item, beat) in of::<Beat>(all) {
        beats.entry(beat.scene_id).or_default().push((item, beat));
    }
    let mut scenes: Vec<(&Item, &Scene)> = of(all).collect();
    scenes.sort_by_key(|(item, scene)| (&scene.order, item.id));
    scenes
        .into_iter()
        .map(|(item, scene)| {
            let mut beats = beats.remove(&item.id).unwrap_or_default();
            beats.sort_by_key(|(item, beat)| (&beat.order, item.id));
            Part { item, scene, beats }
        })
        .collect()
}

/// One beat as one line, such as `- GAIL: It’s ten p.m. (turns) +2 alternates beat=… rev=1`.
fn line(item: &Item, beat: &Beat, most: usize) -> String {
    let mut text = "- ".to_owned();
    if let Some(speaker) = &beat.speaker {
        text.add(format_args!("{speaker}: "));
    }
    text.push_str(&clip(&beat.line, most));
    if !beat.action.is_empty() {
        text.add(format_args!(" ({})", clip(&beat.action, most)));
    }
    if let Advance::Frames { frames } = &beat.advance {
        text.add(format_args!(" {frames}f"));
    }
    if let Advance::Cue { label } = &beat.advance {
        let label = label.as_deref().unwrap_or_default();
        text.add(format_args!(" waits for a click {label}"));
    }
    if beat.gap_frames > 0 {
        text.add(format_args!(" gap {}f", beat.gap_frames));
    }
    if !beat.alternates.is_empty() {
        text.add(format_args!(" +{} alternates", beat.alternates.len()));
    }
    text.line(format_args!(" beat={} rev={}", item.id, item.rev));
    text
}

/// What agents may still spend, and what waits for the director.
async fn budgets(desk: &Desk<'_>, project: Uuid) -> Result<String, ApiError> {
    let rows: Vec<EntityRow> = sqlx::query_as(
        "select * from entities
         where kind = 'approval' and data ->> 'status' in ('requested', 'approved')
             and (project_id = $1 or project_id is null) order by id",
    )
    .bind(Id(project))
    .fetch_all(&desk.app.db.reader)
    .await?;
    let stopped = spending::stopped_providers(&mut *desk.app.db.reader.acquire().await?).await?;
    let mut text = String::new();
    for row in rows {
        let item = Item::try_from(alm_protocol::Entity::from(row))?;
        if let Data::Approval(approval) = &item.data {
            text.line(format_args!("{} approval={}", budget(approval), item.id));
            if stopped.contains(&approval.provider) {
                text.line(format_args!("  {}", money::stopped(&approval.provider)));
            }
        }
    }
    Ok(text)
}

fn budget(approval: &Approval) -> String {
    let amount = |hundredths| Money::at(&approval.provider, hundredths);
    let cap = amount(approval.cap_centicredits);
    if approval.status == ApprovalStatus::Requested {
        return format!(
            "Waiting for the director: up to {cap} on {}",
            approval.provider
        );
    }
    let left = amount(approval.left());
    let covers = if approval.standing {
        "any shot or line".to_owned()
    } else {
        let (shots, lines) = (approval.shot_ids.len(), approval.beat_ids.len());
        format!("{shots} shots and {lines} lines")
    };
    format!(
        "Approved: {left} left of {cap} on {} for {covers}",
        approval.provider
    )
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct OneScene {
    scene_id: Uuid,
}

pub(super) async fn read_scene(desk: &Desk<'_>, args: OneScene) -> Result<String, ApiError> {
    let item = desk.item(args.scene_id, Kind::Scene).await?;
    let (Data::Scene(scene), Some(project)) = (&item.data, item.project_id) else {
        return Err(ApiError::NotFound);
    };
    let kinds = [Kind::Beat, Kind::Shot, Kind::Note];
    let all = desk.all(project, &kinds).await?;
    let mut text = format!(
        "{} [{}] scene={} rev={}\n{}\nAction: {}\nSound: {}\n",
        scene.title,
        word(scene.status)?,
        item.id,
        item.rev,
        desk.scene_link(project, item.id),
        scene.action,
        scene.sound
    );
    let mut beats: Vec<(&Item, &Beat)> = of::<Beat>(&all)
        .filter(|(_, beat)| beat.scene_id == args.scene_id)
        .collect();
    beats.sort_by_key(|(item, beat)| (&beat.order, item.id));
    for (item, beat) in &beats {
        text.push_str(&line(item, beat, usize::MAX));
        if let Some(character) = beat.character_id {
            text.line(format_args!("    character={character}"));
        }
        for alternate in &beat.alternates {
            let why = alternate.why.as_deref().unwrap_or_default();
            let name = &alternate.author.name;
            text.line(format_args!("    or: {} [{name}] {why}", alternate.text));
        }
    }
    let mut shots: Vec<(&Item, &Shot)> = of::<Shot>(&all)
        .filter(|(_, shot)| shot.scene_id == args.scene_id)
        .collect();
    shots.sort_by_key(|(item, shot)| (&shot.order, item.id));
    for (item, shot) in &shots {
        text.push_str(&describe_shot(item, shot));
    }
    let ours = |note: &Note| {
        let target = &note.target;
        target.scene_id == Some(args.scene_id)
            || beats
                .iter()
                .any(|(beat, _)| target.beat_id == Some(beat.id))
            || shots
                .iter()
                .any(|(shot, _)| target.shot_id == Some(shot.id))
    };
    for (item, note) in of::<Note>(&all).filter(|(_, note)| is_waiting(note.state) && ours(note)) {
        text.push_str(&describe_note(item, note)?);
    }
    Ok(text)
}

fn describe_shot(item: &Item, shot: &Shot) -> String {
    let beats: Vec<String> = shot.beat_ids.iter().map(Uuid::to_string).collect();
    let mut text = format!(
        "Shot “{}” {}f shot={} rev={}\n    camera: {}\n    prompt: {}\n    covers beats: {}\n",
        shot.title,
        shot.frames,
        item.id,
        item.rev,
        shot.camera,
        shot.prompt,
        beats.join(", ")
    );
    for character in &shot.character_ids {
        text.line(format_args!("    shows character={character}"));
    }
    for character in shot.left_out_ids.iter().flatten() {
        text.line(format_args!(
            "    not in the picture, only heard: character={character}"
        ));
    }
    if let Some(set) = shot.set_id {
        text.line(format_args!("    set={set}"));
    }
    for clip in &shot.video_reference_asset_ids {
        text.line(format_args!("    follows the clip asset={clip}"));
    }
    if !shot.params.is_empty() {
        text.line(format_args!("    params: {}", json!(shot.params)));
    }
    if let Some(model) = &shot.model {
        text.line(format_args!("    model: {model}"));
    }
    if let Some(take) = shot.picked_take_id {
        text.line(format_args!("    picked take={take}"));
    }
    text
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Find {
    query: String,
    /// Look only in this project and the shared library.
    project_id: Option<Uuid>,
}

pub(super) async fn find(desk: &Desk<'_>, args: Find) -> Result<String, ApiError> {
    if let Some(project) = args.project_id {
        desk.project(project).await?;
    }
    let pool = &desk.app.db.reader;
    let found = search::find(pool, &args.query, args.project_id).await?;
    let mut text = String::new();
    for result in found {
        if desk.stays_here(result.id).await? {
            continue;
        }
        text.add(format_args!(
            "{} {}: {}",
            result.kind,
            result.title,
            clip(&result.text, LINE)
        ));
        text.add(format_args!(" {}={}", result.kind, result.id));
        if let Some(project) = result.project_id {
            text.add(format_args!(" project={project}"));
        }
        text.push('\n');
    }
    Ok(or_none(text, "Nothing has all of those words."))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) enum Which {
    /// Notes the director sent that nobody has finished.
    Waiting,
    All,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ListNotes {
    project_id: Uuid,
    /// `waiting` if left out.
    which: Option<Which>,
}

pub(super) async fn list_notes(desk: &Desk<'_>, args: ListNotes) -> Result<String, ApiError> {
    desk.project(args.project_id).await?;
    let all = desk.all(args.project_id, &[Kind::Note]).await?;
    let which = args.which.unwrap_or(Which::Waiting);
    let mut text = String::new();
    let wanted = of::<Note>(&all).filter(|(_, note)| which == Which::All || is_waiting(note.state));
    for (item, note) in wanted.take(MOST) {
        text.push_str(&describe_note(item, note)?);
    }
    Ok(or_none(text, "No notes are waiting."))
}

const fn is_waiting(state: NoteState) -> bool {
    matches!(
        state,
        NoteState::Queued | NoteState::Sent | NoteState::Working | NoteState::Failed
    )
}

fn describe_note(item: &Item, note: &Note) -> Result<String, Refusal> {
    let target = &note.target;
    let mut about = String::new();
    let ids = [
        ("scene", target.scene_id),
        ("beat", target.beat_id),
        ("shot", target.shot_id),
        ("cut", target.cut_id),
    ];
    for (kind, id) in ids {
        if let Some(id) = id {
            about.add(format_args!(" {kind}={id}"));
        }
    }
    if let Some(start) = target.start {
        about.add(format_args!(" from {start}f"));
    }
    if let Some(end) = target.end {
        about.add(format_args!(" to {end}f"));
    }
    let mut text = format!(
        "Note from {} [{}]: {}\n    note={} rev={}{about}\n",
        word(note.source)?,
        note.state.name(),
        note.body,
        item.id,
        item.rev
    );
    if let Some(reply) = &note.reply {
        text.line(format_args!("    reply: {reply}"));
    }
    Ok(text)
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ListCharacters {
    /// Adds this project's own characters to the shared ones.
    project_id: Option<Uuid>,
}

pub(super) async fn list_characters(
    desk: &Desk<'_>,
    args: ListCharacters,
) -> Result<String, ApiError> {
    if let Some(project) = args.project_id {
        desk.project(project).await?;
    }
    let rows: Vec<EntityRow> = sqlx::query_as(
        "select * from entities
         where kind = 'character' and not deleted and (project_id is null or project_id = $1)
         order by data ->> 'name', id",
    )
    .bind(args.project_id.map(Id))
    .fetch_all(&desk.app.db.reader)
    .await?;
    let mut text = String::new();
    for row in rows.into_iter().take(MOST) {
        let item = Item::try_from(alm_protocol::Entity::from(row))?;
        if let Data::Character(character) = &item.data {
            text.push_str(&describe_character(&item, character)?);
        }
    }
    Ok(or_none(text, "There are no characters yet."))
}

fn describe_character(item: &Item, character: &Character) -> Result<String, Refusal> {
    let mut text = format!(
        "{} [{}] character={} rev={}\n",
        character.name,
        word(character.likeness)?,
        item.id,
        item.rev
    );
    let facts = [
        ("looks", &character.description),
        ("wears", &character.wardrobe),
        ("acts", &character.mannerisms),
    ];
    for (what, fact) in facts {
        if !fact.is_empty() {
            text.line(format_args!("    {what}: {fact}"));
        }
    }
    for note in &character.notes {
        text.line(format_args!(
            "    note: {} [{}]",
            note.text, note.author.name
        ));
    }
    if let Some(voice) = &character.voice {
        let voice = serde_json::to_string(voice).unwrap_or_default();
        text.line(format_args!("    voice: {voice}"));
    }
    for asset in &character.reference_asset_ids {
        text.line(format_args!("    reference asset={asset}"));
    }
    Ok(text)
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ListTakes {
    project_id: Uuid,
    /// Only this shot's takes.
    shot_id: Option<Uuid>,
}

pub(super) async fn list_takes(desk: &Desk<'_>, args: ListTakes) -> Result<String, ApiError> {
    desk.project(args.project_id).await?;
    if let Some(shot) = args.shot_id {
        desk.item(shot, Kind::Shot).await?;
    }
    let kinds = [Kind::Scene, Kind::Shot, Kind::Take];
    let all = desk.all(args.project_id, &kinds).await?;
    let mut text = String::new();
    let mut wanted: Vec<(&Item, &Shot)> = of::<Shot>(&all)
        .filter(|(item, _)| args.shot_id.is_none_or(|id| id == item.id))
        .collect();
    let places: HashMap<Uuid, &Rank> = of::<Scene>(&all)
        .map(|(item, scene)| (item.id, &scene.order))
        .collect();
    wanted.sort_by_key(|(item, shot)| (places.get(&shot.scene_id), &shot.order, item.id));
    for (item, shot) in wanted {
        let mut takes: Vec<(&Item, &Take)> = of::<Take>(&all)
            .filter(|(_, take)| take.shot_id == item.id)
            .collect();
        takes.sort_by_key(|(_, take)| take.number);
        text.line(format_args!(
            "Shot “{}” shot={}: {} takes",
            shot.title,
            item.id,
            takes.len()
        ));
        for (item, take) in takes.into_iter().rev().take(MOST) {
            text.push_str(&describe_take(item, take)?);
        }
    }
    Ok(or_none(text, "There are no shots yet."))
}

fn describe_take(item: &Item, take: &Take) -> Result<String, Refusal> {
    let recipe = &take.recipe;
    let mut text = format!(
        "  Take {} [{}] take={}\n    {} {}: {}\n",
        take.number,
        word(take.status)?,
        item.id,
        recipe.provider,
        recipe.model,
        clip(&recipe.prompt, 400)
    );
    if let Some(cost) = recipe.cost_centicredits {
        let cost = Money::at(&recipe.provider, cost);
        text.line(format_args!("    quoted at {cost}"));
    }
    if let Some(asset) = take.asset_id {
        text.line(format_args!("    asset={asset}"));
    }
    if let Some(job) = take.job_id {
        text.line(format_args!("    job={job}"));
    }
    if let Some(reason) = &take.reason {
        text.line(format_args!("    why: {reason}"));
    }
    Ok(text)
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ListCuts {
    project_id: Uuid,
    /// Show this cut in full.
    cut_id: Option<Uuid>,
}

pub(super) async fn list_cuts(desk: &Desk<'_>, args: ListCuts) -> Result<String, ApiError> {
    desk.project(args.project_id).await?;
    let all = desk.all(args.project_id, &[Kind::Cut]).await?;
    if let Some(id) = args.cut_id {
        let (_, cut) = of::<Cut>(&all)
            .find(|(item, _)| item.id == id)
            .ok_or(ApiError::NotFound)?;
        let parts = json!({
            "sections": cut.sections, "mix": cut.mix, "signs": cut.signs, "captions": cut.captions
        });
        return Ok(parts.to_string());
    }
    let mut text = String::new();
    for (item, cut) in of::<Cut>(&all) {
        let frames: u32 = cut.sections.iter().map(Section::frames).sum();
        text.line(format_args!(
            "Cut {} “{}” [{}] {} sections, {frames}f at {} fps cut={}",
            cut.number,
            cut.name,
            word(cut.status)?,
            cut.sections.len(),
            cut.format.fps,
            item.id
        ));
    }
    Ok(or_none(text, "There are no cuts yet."))
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct OneJob {
    job_id: Uuid,
}

pub(super) async fn job_status(desk: &Desk<'_>, args: OneJob) -> Result<String, ApiError> {
    let item = desk.item(args.job_id, Kind::Job).await?;
    let Data::Job(job) = &item.data else {
        return Err(ApiError::NotFound);
    };
    let mut text = format!(
        "{} job [{}] job={}\n",
        job.r#type.name(),
        word(job.status)?,
        item.id
    );
    if let Some(progress) = &job.progress {
        let progress = serde_json::to_string(progress).unwrap_or_default();
        text.line(format_args!("progress: {progress}"));
    }
    if let Some(error) = &job.error {
        text.line(format_args!("why: {error}"));
    }
    if let Some(paid) = &job.paid {
        let amount = |hundredths| Money::at(&paid.provider, hundredths);
        let quoted = amount(paid.quote_centicredits);
        text.line(format_args!(
            "money: {} (quoted {quoted})",
            word(paid.state)?
        ));
        if let Some(charged) = paid.charged_centicredits {
            text.line(format_args!("charged: {}", amount(charged)));
        }
        let stopped =
            spending::stopped_providers(&mut *desk.app.db.reader.acquire().await?).await?;
        if stopped.contains(&paid.provider) {
            text.line(format_args!("{}", money::stopped(&paid.provider)));
        }
    }
    text.push_str(&outcome(&item, job)?);
    Ok(text)
}

fn outcome(item: &Item, job: &Job) -> Result<String, Refusal> {
    let Some(result) = &job.result else {
        return Ok(String::new());
    };
    let prices = serde_json::from_value::<QuoteResult>(Value::Object(result.clone()));
    let (JobType::Quote, Ok(prices)) = (job.r#type, prices) else {
        return Ok(format!("result: {}\n", Value::Object(result.clone())));
    };
    let asked = serde_json::from_value::<QuoteInput>(Value::Object(job.input.clone())).ok();
    let provider = asked.and_then(|asked| Some(asked.items.into_iter().next()?.recipe.provider));
    let provider = provider.unwrap_or_default();
    let each = prices.centicredits.iter();
    let each: Vec<String> = each
        .map(|price| Money::at(&provider, *price).to_string())
        .collect();
    Ok(format!(
        "prices in order: {}\ntotal: {}\nNext: request_spending with quoteId {}\n",
        each.join(", "),
        prices.total(&provider)?,
        item.id
    ))
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct History {
    /// Any item, or a project for everything in it.
    id: Uuid,
}

const RECENT: i64 = 30;

pub(super) async fn history(desk: &Desk<'_>, args: History) -> Result<String, ApiError> {
    if desk.check_any(args.id).await? == Kind::Project {
        return project_history(desk, args.id).await;
    }
    let mut text = String::new();
    for entry in sync::history_of(desk.app, args.id, None, RECENT).await? {
        let changed = match (&entry.before, &entry.after) {
            (None, _) => "created it".to_owned(),
            (_, None) => "deleted it".to_owned(),
            (Some(before), Some(after)) => differences(before, after),
        };
        let (label, name) = (&entry.label, &entry.author.name);
        text.line(format_args!("{label} by {name} at {}", entry.at));
        text.line(format_args!(
            "    {changed}\n    change={}",
            entry.change_id
        ));
    }
    Ok(text)
}

fn differences(before: &Fields, after: &Fields) -> String {
    let patch = alm_core::merge::difference(before, after);
    let parts: Vec<String> = patch
        .iter()
        .map(|(field, now)| {
            let was = before.get(field).map_or_default(Value::to_string);
            format!(
                "{field}: {} → {}",
                clip(&was, LINE),
                clip(&now.to_string(), LINE)
            )
        })
        .collect();
    parts.join("; ")
}

async fn project_history(desk: &Desk<'_>, project: Uuid) -> Result<String, ApiError> {
    let rows: Vec<(Id, String, String, i64)> = sqlx::query_as(
        "select changes.id, label, author ->> 'name', count(*)
         from changes join revisions using (seq) join entities on entities.id = entity_id
         where (project_id = $1 or entities.id = $1) and kind not in ('job', 'approval')
             and not is_look
         group by changes.seq order by changes.seq desc limit $2",
    )
    .bind(Id(project))
    .bind(RECENT)
    .fetch_all(&desk.app.db.reader)
    .await?;
    let mut text = String::new();
    for (Id(id), label, author, touched) in rows {
        text.line(format_args!(
            "{label} by {author}, {touched} items change={id}"
        ));
    }
    Ok(text)
}

/// The word the wire uses for a plain choice such as a status.
fn word(choice: impl Serialize) -> Result<String, Refusal> {
    match serde_json::to_value(choice) {
        Ok(Value::String(word)) => Ok(word),
        _ => Err(Refusal::invalid("ALM can't name that.")),
    }
}

fn or_none(text: String, none: &str) -> String {
    if text.is_empty() {
        none.to_owned()
    } else {
        text
    }
}
