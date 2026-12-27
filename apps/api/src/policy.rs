//! Finds everything a step would send or show, and asks `alm_core::policy` whether it may go.

use std::collections::{BTreeMap, BTreeSet};

use alm_core::data::library::{Character, Origin, Rights};
use alm_core::data::{Beat, Data, Kind};
use alm_core::job::{JobType, SpliceyInput};
use alm_core::policy::{self, Destination, Parcel, Private, Said};
use alm_core::speaker::Name;
use alm_core::{Fields, Refusal};
use alm_protocol::{Entity, ExportCheck, ExportProblem, ExportProblems, Local};
use axum::Json;
use axum::extract::State;
use serde_json::{Value, json};
use sqlx::SqliteConnection;
use sqlx::types::Json as Jsonb;
use uuid::Uuid;

use crate::db::{Id, uuids};
use crate::error::{ApiError, Body};
use crate::{Shared, drawing, jobs, making, settings, store};

/// `POST /api/exports/check`
pub(crate) async fn check_export(
    State(app): Shared,
    Body(request): Body<ExportCheck>,
) -> Result<Json<ExportProblems>, ApiError> {
    let mut db = app.db.reader.acquire().await?;
    let project = store::load_one(&mut db, request.cut_id)
        .await?
        .filter(|cut| cut.kind == Kind::Cut)
        .ok_or(ApiError::NotFound)?
        .project_id;
    let input = Fields::from_iter([
        ("cutId".to_owned(), json!(request.cut_id)),
        ("audience".to_owned(), json!(request.audience)),
    ]);
    let (to, parcel) = pack(&mut db, project, JobType::Export, &input).await?;
    let problems = policy::check(&to, &parcel).into_iter();
    Ok(Json(ExportProblems {
        problems: problems
            .map(|problem| ExportProblem {
                code: problem.code.to_owned(),
                message: problem.message,
                kind: problem.kind,
                id: problem.id.or(project),
            })
            .collect(),
    }))
}

/// Every job passes here when it is made and again when a worker takes it, and a paid one also
/// right before it is sent.
pub(crate) async fn check(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    r#type: JobType,
    input: &Fields,
) -> Result<(), ApiError> {
    let (to, parcel) = pack(db, project, r#type, input).await?;
    policy::allow(&to, &parcel)?;
    if r#type == JobType::Draw {
        let mut references = drawing::read(input)?.recipe.reference_asset_ids;
        // One he put with what he said goes along with this drawing, also when it is a photo.
        let his = making::shown_by_him(r#type, input);
        references.retain(|picture| !his.contains(picture));
        drawing::check_references(db, project, &references).await?;
    }
    if matches!(r#type, JobType::Quote | JobType::Generate) && to != Destination::Inside {
        drawing::check_photos(db, &sent_files(input)).await?;
    }
    Ok(())
}

/// The files that a price or a paid job sends along, by its recipes.
fn sent_files(input: &Fields) -> Vec<Uuid> {
    let items = input.get("items").and_then(Value::as_array);
    let recipes = items.into_iter().flatten().map(|item| item.get("recipe"));
    let recipes = recipes.chain([input.get("recipe")]).flatten();
    let mut ids = BTreeSet::new();
    for recipe in recipes {
        if let Some(files) = recipe.get("referenceAssetIds") {
            find_ids(files, &mut ids);
        }
    }
    Vec::from_iter(ids)
}

/// Follows every id in the input to everything behind it. An id from another project is refused,
/// so nothing gets around its own project's rules.
async fn pack(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    r#type: JobType,
    input: &Fields,
) -> Result<(Destination, Parcel), ApiError> {
    let is_splicey = SpliceyInput::is_for(r#type, input);
    let (ids, mut people) = if is_splicey {
        let said = SpliceyInput::read(input, None)?;
        (said.context.pictures.into_iter().collect(), BTreeSet::new())
    } else {
        ids_in(r#type, input)
    };
    // Everything somebody uses, as opposed to what is only behind it.
    let mut used = ids;
    let found = named_by(db, project, r#type, &used, prompt_in(input)).await?;
    check_belongs(&found, project, r#type, is_splicey)?;
    if let Some(project) = project {
        jobs::live_project(db, project).await?;
    }
    let to = policy::destination(r#type, input);
    let has_cut = found.values().any(|entity| entity.kind == Kind::Cut);
    if to == Destination::Public && !has_cut {
        return Err(Refusal::new("bad_reference", "That cut isn't in ALM.").into());
    }
    let named = found.keys().copied().collect();
    let (to, private) = keep_here(db, project, (r#type, input), named, to).await?;
    if to == Destination::Inside {
        return Ok((to, Parcel::default()));
    }

    let cast = Cast::load(db, project).await?;
    let shows_only = to == Destination::Public;
    let (mut parcel, mut seen, models) = follow(db, &cast, found, &mut used, shows_only).await?;
    // Whoever is in a picture that only showed how things are made isn't in the film. The picture itself is
    // looked at like any file, and what is blocked stays out however it got there.
    let found = store::load(
        db,
        &Vec::from_iter(&models - &seen.keys().copied().collect()),
    )
    .await?;
    let (_, behind, _) = follow(db, &cast, found, &mut BTreeSet::new(), false).await?;
    for (id, data) in behind {
        if models.contains(&id) || policy::is_blocked(&data) {
            seen.entry(id).or_insert(data);
        }
    }
    // A name on a line says who may be in it. It doesn't show anybody's photos, as a link does.
    parcel.named.retain(|id, _| !seen.contains_key(id));
    people.extend(parcel.named.keys());
    people.retain(|id| !seen.contains_key(id));
    parcel.characters = characters(db, people).await?;
    // What it names may be free to go, and still be made from something that isn't.
    parcel.private = private.or_else(|| seen.iter().find_map(|(id, data)| Private::of(*id, data)));
    fill(&mut parcel, seen, &used);
    Ok((to, parcel))
}

/// The first of these things that belongs to a `private` workspace: a film or anything in one, a file, a kit, or a
/// film that is made with such a kit. The film of the job comes before what the job names.
pub(crate) async fn private_among(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    ids: BTreeSet<Uuid>,
) -> Result<Option<Private>, ApiError> {
    let film = first_private(db, BTreeSet::from_iter(project)).await?;
    if film.is_some() {
        return Ok(film);
    }
    first_private(db, ids).await
}

async fn first_private(
    db: &mut SqliteConnection,
    mut next: BTreeSet<Uuid>,
) -> Result<Option<Private>, ApiError> {
    let mut seen = BTreeSet::new();
    while !next.is_empty() {
        seen.extend(&next);
        let mut homes = BTreeSet::new();
        for (id, entity) in store::load(db, &Vec::from_iter(next)).await? {
            homes.extend(entity.project_id);
            let data = Data::parse(entity.kind, entity.data)?;
            if let Some(private) = Private::of(id, &data) {
                return Ok(Some(private));
            }
            homes.extend(made_with(&data));
        }
        next = &homes - &seen;
    }
    Ok(None)
}

/// The kit and the campaign that say how something looks and sounds, whose words are in every prompt for it. And what a
/// file was made from, because that is still to be seen in it.
fn made_with(data: &Data) -> Vec<Uuid> {
    if let Data::Project(film) = data {
        let kits = [film.brand_id, film.product_id, film.campaign_id];
        return kits.into_iter().flatten().collect();
    }
    if let Data::Campaign(campaign) = data {
        return vec![campaign.product_id];
    }
    if let Data::Brand(kit) = data {
        return kit.product_id.into_iter().collect();
    }
    if let Data::Asset(file) = data {
        return file.made_from.clone().unwrap_or_default();
    }
    Vec::new()
}

/// Whether nothing of this film may leave this machine.
pub(crate) async fn is_private(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
) -> Result<bool, ApiError> {
    let private = private_among(db, project, BTreeSet::new()).await?;
    Ok(private.is_some())
}

/// What the worker is held to in this job. Nothing when it may ask whoever the studio usually asks. The ALM Engine never
/// may, whatever film it works on.
pub(crate) async fn local(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    r#type: JobType,
    input: &Fields,
) -> Result<Option<Local>, ApiError> {
    let (ids, people) = ids_in(r#type, input);
    let is_private = private_among(db, project, &ids | &people).await?.is_some();
    let provider = if is_private {
        let input = settings::kept_here(db, r#type, input).await?;
        policy::local_model(r#type, &input)
    } else {
        policy::local_model(r#type, input)
    };
    let stays = is_private || r#type.is_engine() || provider.is_some();
    Ok(stays.then_some(Local { provider }))
}

/// Refuses a screen that shows something of a `private` workspace. Splicey is an outside model, and gets to read it.
pub(crate) async fn check_screen(db: &mut SqliteConnection, map: &Value) -> Result<(), ApiError> {
    let mut ids = BTreeSet::new();
    find_ids(map, &mut ids);
    // The address of a page has the film in it.
    let page = map.get("page").and_then(Value::as_str).unwrap_or_default();
    let parts = page.split(|letter: char| !letter.is_ascii_alphanumeric() && letter != '-');
    ids.extend(parts.filter_map(|part| part.parse::<Uuid>().ok()));
    let parcel = Parcel {
        private: private_among(db, None, ids).await?,
        ..Parcel::default()
    };
    Ok(policy::allow(
        &Destination::Outside("Splicey".to_owned()),
        &parcel,
    )?)
}

/// Refuses what is of another project, and what a paid job is about and isn't there any more.
fn check_belongs(
    found: &BTreeMap<Uuid, Entity>,
    project: Option<Uuid>,
    r#type: JobType,
    is_splicey: bool,
) -> Result<(), Refusal> {
    let is_paid = matches!(r#type, JobType::Quote | JobType::Draw | JobType::Generate);
    let is_needed = |kind| matches!(kind, Kind::Shot | Kind::Cut) || kind == Kind::Beat && is_paid;
    for entity in found.values() {
        // A project is its own home.
        let own = (entity.kind == Kind::Project).then_some(entity.id);
        let home = entity.project_id.or(own);
        // Splicey belongs to no film, and the director may show him a picture from any.
        let refused = if home.is_some() && home != project && !is_splicey {
            format!("That {} belongs to another project.", entity.kind)
        } else if entity.deleted && is_needed(entity.kind) {
            format!("That {} isn't in ALM any more.", entity.kind)
        } else {
            continue;
        };
        return Err(Refusal::new("bad_reference", refused));
    }
    Ok(())
}

/// Where a job goes when something private is in it: to the model on this machine that the director chose for that, or
/// else still outside, and then the private thing says why it may not.
async fn keep_here(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    (r#type, input): (JobType, &Fields),
    named: BTreeSet<Uuid>,
    to: Destination,
) -> Result<(Destination, Option<Private>), ApiError> {
    if to == Destination::Inside {
        return Ok((to, None));
    }
    let private = private_among(db, project, named).await?;
    if private.is_none() {
        return Ok((to, None));
    }
    let input = settings::kept_here(db, r#type, input).await?;
    Ok((policy::destination(r#type, &input), private))
}

type Followed = (Parcel, BTreeMap<Uuid, Data>, BTreeSet<Uuid>);

/// Everything behind some things, and who is named on the way. With `shows_only` it stops at the pictures that
/// only showed ALM how things are made, and returns those apart.
async fn follow(
    db: &mut SqliteConnection,
    cast: &Cast,
    mut found: BTreeMap<Uuid, Entity>,
    used: &mut BTreeSet<Uuid>,
    shows_only: bool,
) -> Result<Followed, ApiError> {
    let mut parcel = Parcel::default();
    let mut seen: BTreeMap<Uuid, Data> = BTreeMap::new();
    let mut models = BTreeSet::new();
    while !found.is_empty() {
        let mut next = behind(db, &found).await?;
        let mut apart = BTreeSet::new();
        if shows_only {
            apart = made_like(db, &found).await?;
        }
        for (id, entity) in found {
            let data = Data::parse(entity.kind, entity.data)?;
            let look = if let Data::Take(take) = &data
                && shows_only
            {
                take.recipe.look()
            } else {
                Vec::new()
            };
            let is_model = |one: &Uuid| look.contains(one) || apart.contains(&(id, *one));
            let (only_models, brought): (Vec<_>, Vec<_>) =
                policy::brings(&data).into_iter().partition(is_model);
            models.extend(only_models);
            used.extend(&brought);
            next.extend(brought);
            if let Data::Beat(beat) = &data {
                parcel.named.extend(cast.named_in(beat));
            }
            if let Data::Cut(cut) = &data {
                next.extend(cut.render_asset_id);
            }
            seen.insert(id, data);
        }
        next.retain(|id| !seen.contains_key(id));
        found = store::load(db, &next).await?;
    }
    Ok((parcel, seen, models))
}

/// Which of the files that a drawing was made from only showed how things are made, as pairs of the drawing
/// and the file. A picture of one person is about nobody else, an empty place has nobody in it, and a take's
/// recipe says which of its pictures were for the look.
async fn made_like(
    db: &mut SqliteConnection,
    found: &BTreeMap<Uuid, Entity>,
) -> Result<BTreeSet<(Uuid, Uuid)>, sqlx::Error> {
    let files = found.values().filter(|each| each.kind == Kind::Asset);
    let files: Vec<Uuid> = files.map(|file| file.id).collect();
    let pairs: Vec<(Id, Id)> = sqlx::query_as(
        "select file.id, made.value
         from entities as file join json_each(file.data, '$.madeFrom') as made
         where file.id in (select value from json_each($1)) and file.data ->> 'origin' = 'generated' and (
             exists (
                 select 1 from entities as person join json_each(person.data, '$.mockups') as mockup
                 where person.kind = 'character' and not person.deleted
                     and person.data ->> (mockup.fullkey || '.assetId') = file.id)
             or exists (
                 select 1 from entities as person
                     join json_tree(person.data) as sheet
                     join json_each(person.data, sheet.fullkey) as place
                 where person.kind = 'character' and not person.deleted and sheet.key = 'sheet' and (
                     person.data ->> (place.fullkey || '.assetId') = file.id
                     or file.id in (
                         select value from json_each(person.data, place.fullkey || '.candidateIds'))))
             or exists (
                 -- He may have had the place drawn again since.
                 select 1 from entities as place join revisions as was on was.entity_id = place.id
                 where place.kind = 'set' and was.data ->> 'emptyAssetId' = file.id)
             or (
                 -- Whether it was among the last ones, for the look, everywhere it was sent. `key` counts
                 -- from 0, and a file that was never sent gives null.
                 select min(sent.key + 1 > json_array_length(take.data, '$.recipe.referenceAssetIds')
                     - case when json_type(take.data, '$.recipe.params.look') in ('integer', 'real')
                         then take.data ->> '$.recipe.params.look' else 0 end)
                 from entities as take
                     join json_each(take.data, '$.recipe.referenceAssetIds') as sent
                 where take.kind = 'take' and take.data ->> 'assetId' = file.id
                     and sent.value = made.value))",
    )
    .bind(Jsonb(files))
    .fetch_all(db)
    .await?;
    let pairs = pairs
        .into_iter()
        .map(|(Id(drawing), Id(file))| (drawing, file));
    Ok(pairs.collect())
}

fn prompt_in(input: &Fields) -> &str {
    let prompt = input.get("recipe").and_then(|recipe| recipe.get("prompt"));
    prompt.and_then(Value::as_str).unwrap_or_default()
}

/// Everybody a job is about right now, for checking them again when it goes out.
pub(crate) async fn everybody(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    r#type: JobType,
    input: &Fields,
) -> Result<BTreeSet<Uuid>, ApiError> {
    let (_, parcel) = pack(db, project, r#type, input).await?;
    Ok(parcel.characters.into_iter().map(|(id, _)| id).collect())
}

/// What a job names. A drawing shows a whole scene, so its scene comes along and everybody in it is
/// looked at, also somebody whom only the scene's own words name.
async fn named_by(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    r#type: JobType,
    ids: &BTreeSet<Uuid>,
    prompt: &str,
) -> Result<BTreeMap<Uuid, Entity>, sqlx::Error> {
    let mut found = store::load(db, &Vec::from_iter(ids.clone())).await?;
    if r#type == JobType::Draw {
        let shots = found.values().filter(|entity| entity.kind == Kind::Shot);
        let scenes: Vec<Uuid> = shots
            .filter_map(|shot| shot.data.get("sceneId")?.as_str()?.parse().ok())
            .collect();
        let scenes = store::load(db, &scenes).await?;
        let words = |field| {
            let texts = scenes
                .values()
                .filter_map(move |scene| scene.data.get(field));
            texts.filter_map(Value::as_str)
        };
        // What goes out is the prompt, whatever the scene says by now.
        let words: Vec<&str> = words("title")
            .chain(words("action"))
            .chain([prompt])
            .collect();
        let cast = Cast::load(db, project).await?;
        let named = cast
            .0
            .iter()
            .filter(|(_, name)| name.is_in(&words.join(" ")));
        let named: Vec<Uuid> = named.map(|(id, _)| *id).collect();
        found.extend(scenes);
        found.extend(store::load(db, &named).await?);
    }
    Ok(found)
}

/// Everyone who may speak in a project: the studio's characters and its own.
struct Cast(BTreeMap<Uuid, Name>);

impl Cast {
    async fn load(db: &mut SqliteConnection, project: Option<Uuid>) -> Result<Self, sqlx::Error> {
        let names: Vec<(Id, String)> = sqlx::query_as(
            "select id, data ->> 'name' from entities
             where kind = 'character' and not deleted and (project_id is null or project_id = $1)",
        )
        .bind(project.map(Id))
        .fetch_all(db)
        .await?;
        let names = names
            .into_iter()
            .map(|(Id(id), name)| (id, Name::of(&name)));
        Ok(Self(names.collect()))
    }

    /// Everyone the speaker of a line could be, whoever the line is linked to. Prompts go by the
    /// name, so neither a missing link nor a wrong one is a way around a block.
    fn named_in(&self, beat: &Beat) -> impl Iterator<Item = (Uuid, Said)> {
        let speaker = beat.speaker.as_deref().unwrap_or_default();
        let said = Said {
            speaker: speaker.to_owned(),
            line: beat.line.clone(),
        };
        let speakers = Name::all_in(speaker);
        self.0
            .iter()
            .filter(move |(_, name)| speakers.iter().any(|speaker| speaker.could_be(name)))
            .map(move |(id, _)| (*id, said.clone()))
    }
}

/// Who is in some shots and lines.
#[derive(Default)]
pub(crate) struct People {
    pub(crate) by_subject: BTreeMap<Uuid, BTreeSet<Uuid>>,
    /// Those who are there only because a speaker has their name.
    named: BTreeMap<Uuid, Said>,
}

/// Who is in each of these shots and lines right now.
pub(crate) async fn people_in(
    db: &mut SqliteConnection,
    project: Uuid,
    subjects: &[Uuid],
) -> Result<People, ApiError> {
    let mut found = store::load(db, subjects).await?;
    let mut beats = BTreeSet::new();
    for beat_ids in found
        .values()
        .filter_map(|entity| entity.data.get("beatIds"))
    {
        find_ids(beat_ids, &mut beats);
    }
    found.extend(store::load(db, &Vec::from_iter(beats)).await?);
    let cast = Cast::load(db, Some(project)).await?;
    let mut things = BTreeMap::new();
    for (id, entity) in found {
        things.insert(id, Data::parse(entity.kind, entity.data)?);
    }
    let mut people = People::default();
    let mut linked: BTreeSet<Uuid> = BTreeSet::new();
    for subject in subjects {
        let (mut here, mut named) = (BTreeSet::new(), BTreeMap::new());
        let mut lines = vec![subject];
        if let Some(Data::Shot(shot)) = things.get(subject) {
            here.extend(&shot.character_ids);
            lines.extend(&shot.beat_ids);
        }
        for line in lines {
            if let Some(Data::Beat(beat)) = things.get(line) {
                here.extend(beat.character_id);
                named.extend(cast.named_in(beat));
            }
        }
        linked.extend(&here);
        here.extend(named.keys());
        people.by_subject.insert(*subject, here);
        people.named.extend(named);
    }
    people.named.retain(|id, _| !linked.contains(id));
    Ok(people)
}

/// Refuses when this film or one of these people may not go to this provider. `then` were there before.
pub(crate) async fn check_people(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    now: People,
    then: BTreeSet<Uuid>,
    provider: &str,
) -> Result<(), ApiError> {
    let mut parcel = Parcel::default();
    let people = now.by_subject.into_values().flatten().chain(then);
    parcel.characters = characters(db, people.collect()).await?;
    parcel.named = now.named;
    parcel.private = private_among(db, project, BTreeSet::new()).await?;
    Ok(policy::allow(&Destination::of(provider), &parcel)?)
}

async fn characters(
    db: &mut SqliteConnection,
    ids: BTreeSet<Uuid>,
) -> Result<Vec<(Uuid, Character)>, ApiError> {
    let mut characters = Vec::new();
    for (id, entity) in store::load(db, &Vec::from_iter(ids)).await? {
        if let Data::Character(person) = Data::parse(entity.kind, entity.data)? {
            characters.push((id, *person));
        }
    }
    Ok(characters)
}

/// Every id in the input, and apart from them the people a paid take was about when it was
/// quoted. Those are looked at without their photos, because the recipe has the ones that go out.
fn ids_in(r#type: JobType, input: &Fields) -> (BTreeSet<Uuid>, BTreeSet<Uuid>) {
    let (mut ids, mut people) = (BTreeSet::new(), BTreeSet::new());
    for (field, value) in input {
        let is_people = r#type == JobType::Generate && field == "people";
        if r#type == JobType::Draw && field == "recipe" {
            find_draw_recipe_ids(value, &mut ids);
        } else {
            find_ids(value, if is_people { &mut people } else { &mut ids });
        }
    }
    (ids, people)
}

/// Optional continuity references (`chain.hero`) are re-checked per picture right before sending, and
/// `chain.follows` are only sequencing waiters that are never sent.
fn find_draw_recipe_ids(value: &Value, ids: &mut BTreeSet<Uuid>) {
    let Some(recipe) = value.as_object() else {
        find_ids(value, ids);
        return;
    };
    for (field, inner) in recipe {
        if field == "params" {
            find_draw_param_ids(inner, ids);
        } else {
            find_ids(inner, ids);
        }
    }
}

fn find_draw_param_ids(value: &Value, ids: &mut BTreeSet<Uuid>) {
    let Some(params) = value.as_object() else {
        find_ids(value, ids);
        return;
    };
    for (param, val) in params {
        if param == "chain"
            && let Some(chain) = val.as_object()
        {
            chain
                .iter()
                .filter(|(key, _)| !matches!(key.as_str(), "hero" | "follows"))
                .for_each(|(_, link)| find_ids(link, ids));
            continue;
        }
        find_ids(val, ids);
    }
}

fn find_ids(value: &Value, ids: &mut BTreeSet<Uuid>) {
    match value {
        Value::String(text) => ids.extend(text.parse::<Uuid>()),
        Value::Array(values) => values.iter().for_each(|value| find_ids(value, ids)),
        Value::Object(fields) => fields.values().for_each(|value| find_ids(value, ids)),
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
    }
}

/// What points at these things and belongs with them: a scene's beats and shots, and for a file
/// the take or cut it came from, the people it shows, the file it was made from, and any blocked
/// copy of the same bytes.
async fn behind(
    db: &mut SqliteConnection,
    found: &BTreeMap<Uuid, Entity>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let (mut scenes, mut files, mut bytes) = (Vec::new(), Vec::new(), Vec::new());
    for (id, entity) in found {
        if entity.kind == Kind::Scene {
            scenes.push(*id);
        } else if entity.kind == Kind::Asset {
            files.push(*id);
            let sha = entity.data.get("sha256").and_then(Value::as_str);
            bytes.extend(sha.map(str::to_owned));
        }
    }
    // In a pattern of `glob`, `[[]` is one opening bracket.
    let behind = sqlx::query_scalar(
        "select id from entities
         where (kind in ('beat', 'shot') and not deleted
                 and data ->> 'sceneId' in (select value from json_each($1)))
             or (kind = 'take' and data ->> 'assetId' in (select value from json_each($2)))
             or (kind = 'cut' and data ->> 'renderAssetId' in (select value from json_each($2)))
             or (kind = 'character' and not deleted and exists (
                 -- Every picture of them, on their page, on the sheet of any look and in any recipe.
                 select 1 from json_tree(data) as one
                 where one.atom in (select value from json_each($2)) and (
                     one.fullkey glob '$.referenceAssetIds[[]*]'
                     or one.fullkey glob '$.mockups[[]*].assetId'
                     or one.fullkey glob '*.sheet[[]*].assetId'
                     or one.fullkey glob '*.sheet[[]*].candidateIds[[]*]'
                     or one.fullkey glob '*.recipes[[]*].referenceAssetIds[[]*]'
                     or one.fullkey glob '*.recipes[[]*].proofAssetId')))
             or (kind = 'asset' and exists (
                 select 1 from json_each(data, '$.derived') as copy
                 where copy.value in (select value from json_each($3))))
             or (kind = 'asset' and data ->> 'sha256' in (select value from json_each($3))
                 and data ->> 'rights' = 'blocked')",
    )
    .bind(Jsonb(scenes))
    .bind(Jsonb(files))
    .bind(Jsonb(bytes))
    .fetch_all(db)
    .await?;
    Ok(uuids(behind))
}

/// Sorts what was found into people and files, each file with the strictest rights anybody gave it.
///
/// Nobody clears a render, so an unknown one passes as its own cut's render, whose parts are all
/// here. So does a temporary one that names what it was made from. Neither passes as a clip or a
/// sound: its cut may have changed since, and a review copy says TEMP across every frame.
fn fill(parcel: &mut Parcel, seen: BTreeMap<Uuid, Data>, used: &BTreeSet<Uuid>) {
    let mut claims: BTreeMap<Uuid, Rights> = BTreeMap::new();
    let mut renders = BTreeSet::new();
    for (id, data) in &seen {
        if let Data::Cut(cut) = data {
            let render = cut.render_asset_id.filter(|_| used.contains(id));
            renders.extend(render.filter(|render| !used.contains(render)));
            if let Some(score) = policy::playing(cut) {
                let claim = claims.entry(score.asset_id).or_insert(score.rights);
                *claim = score.rights.max(*claim);
            }
        }
    }
    for (id, data) in seen {
        if let Data::Character(person) = data {
            parcel.characters.push((id, *person));
        } else if let Data::Asset(mut asset) = data {
            let is_render = asset.origin == Origin::Render && renders.contains(&id);
            let has_sources = asset.made_from.as_ref().is_some_and(|all| !all.is_empty());
            if is_render
                && (asset.rights == Rights::Unknown || asset.rights == Rights::Temp && has_sources)
            {
                asset.rights = Rights::Cleared;
            }
            let claim = claims.get(&id).copied().unwrap_or(Rights::Cleared);
            asset.rights = asset.rights.max(claim);
            parcel.assets.push((id, *asset));
        }
    }
}
