//! Free drawings. The take is there as soon as one is asked for, and ends with its job.

use alm_core::change::Snapshot;
use alm_core::data::production::{Take, TakeStatus};
use alm_core::data::{Data, Kind};
use alm_core::drawing::DrawInput;
use alm_core::job::{Job, JobStatus, JobType};
use alm_core::newer::read_strictly;
use alm_core::settings::Settings;
use alm_core::{Fields, Refusal};
use serde_json::Value;
use sqlx::SqliteConnection;
use sqlx::types::Json;
use uuid::Uuid;

use crate::db::Id;
use crate::error::ApiError;
use crate::{spending, store};

pub(crate) fn read(input: &Fields) -> Result<DrawInput, Refusal> {
    serde_json::from_value(Value::Object(input.clone()))
        .map_err(|error| Refusal::invalid(format!("ALM can't read that: {error}.")))
}

/// Reads what somebody asks for.
pub(crate) fn to_fields(input: &DrawInput) -> Result<Fields, Refusal> {
    match serde_json::to_value(input) {
        Ok(Value::Object(fields)) => Ok(fields.into_iter().collect()),
        _ => Err(Refusal::invalid("ALM can't read that drawing.")),
    }
}

pub(crate) fn read_new(input: &Fields) -> Result<DrawInput, Refusal> {
    read_strictly(&Value::Object(input.clone()))
        .map_err(|error| Refusal::invalid(format!("ALM can't read that: {error}.")))
}

/// Whoever the job's settings have draws it. A page or an agent can have older ones, and then it would go to somebody
/// the director went away from.
pub(crate) fn settle_drawer(input: &mut Fields) {
    let chosen = Settings::read(input.get("settings").unwrap_or(&Value::Null)).images_by;
    put_drawer(input, &chosen);
}

/// What was asked for, by whoever draws the job that is there already. That was ALM's to say, so it makes no other job.
pub(crate) fn with_drawer_of(asked: &Fields, stored: &Fields) -> Fields {
    let mut asked = asked.clone();
    if let Some(chosen) = drawer_in(stored) {
        put_drawer(&mut asked, chosen);
    }
    asked
}

fn drawer_in(input: &Fields) -> Option<&str> {
    input.get("recipe")?.get("provider")?.as_str()
}

fn put_drawer(input: &mut Fields, id: &str) {
    if let Some(Value::Object(recipe)) = input.get_mut("recipe") {
        recipe.insert("provider".to_owned(), id.into());
    }
}

/// The take a new drawing lands in. The rules of the shot and its people were checked before.
pub(crate) async fn waiting_take(
    db: &mut SqliteConnection,
    job: Uuid,
    project: Option<Uuid>,
    input: DrawInput,
) -> Result<Snapshot, ApiError> {
    let shot = store::load_one(db, input.shot_id).await?;
    if shot.is_none_or(|shot| shot.kind != Kind::Shot || shot.deleted) {
        return Err(Refusal::new("bad_reference", "That shot isn't in ALM any more.").into());
    }
    if store::load_one(db, input.take_id).await?.is_some() {
        let why = "That id already belongs to something else, so nothing was drawn.";
        return Err(Refusal::new("id_reused", why).into());
    }
    let take = Take {
        shot_id: input.shot_id,
        number: spending::highest_take(db, input.shot_id)
            .await?
            .saturating_add(1),
        asset_id: None,
        job_id: Some(job),
        recipe: input.recipe,
        status: TakeStatus::Waiting,
        reason: None,
        critic: None,
    };
    Ok(Snapshot {
        id: input.take_id,
        kind: Kind::Take,
        project_id: project,
        rev: 1,
        data: Data::from(take).to_fields()?,
        deleted: false,
    })
}

/// What the director approved in a place on somebody's sheet goes along, what a character came to ALM with,
/// what he put on the film's kit to show its product or its look or on a place to show it, and what ALM drew for this film.
/// His own photo of a grown-up, on their page, goes along until they have a drawn front. Any other
/// upload may be a photo of somebody, so it stays. A frame of a scene in rough 3D goes along to say where
/// everything is, once it is cleared, and only when every picture on its walls could go along by itself.
pub(crate) async fn check_references(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    ids: &[Uuid],
) -> Result<(), ApiError> {
    let staged = keyframes(db, project, ids).await?;
    let ids: Vec<Uuid> = {
        let behind = made_from(db, &staged).await?;
        let others = ids.iter().filter(|id| !staged.contains(id));
        others.copied().chain(behind).collect()
    };
    let name: Option<String> = sqlx::query_scalar(
        "select asset.data ->> 'name' from entities as asset
         where asset.kind = 'asset' and asset.id in (select value from json_each($1))
             and not exists (
                 select 1 from entities as person
                 where person.kind = 'character' and not person.deleted
                     and asset.id in (select value from json_each(person.data, '$.referenceAssetIds'))
                     and not exists (
                         select 1 from json_tree(person.data) as place
                         where place.key = 'place' and place.value = 'front'
                             and place.path glob '*.sheet[[]*'
                             and person.data ->> (place.path || '.assetId') is not null))
             and (coalesce(asset.data -> 'photoOfPerson' = 'true', false)
                 or not (asset.data ->> 'origin' = 'generated'
                         and asset.project_id is not distinct from $2
                     or exists (
                         select 1 from entities as person
                             join json_each(person.data, '$.sheet') as place
                         where person.kind = 'character' and not person.deleted
                             and person.data ->> (place.fullkey || '.assetId') = asset.id)
                     or exists (
                         select 1 from entities as person
                             join json_each(person.data, '$.looks') as look
                             join json_each(person.data, look.fullkey || '.sheet') as place
                         where person.kind = 'character' and not person.deleted
                             and person.data ->> (place.fullkey || '.assetId') = asset.id)
                     or exists (
                         select 1 from entities as film
                             join entities as campaign
                                 on campaign.id = film.data ->> 'campaignId'
                         where film.id is not distinct from $2 and not campaign.deleted
                             and asset.id in (select value from json_each(campaign.data, '$.lookAssetIds')))
                     or asset.data ->> 'origin' = 'import' and exists (
                         select 1 from entities as person
                         where person.kind = 'character' and not person.deleted
                             and asset.id in (
                                 select value from json_each(person.data, '$.referenceAssetIds')))
                     or exists (
                         select 1 from entities as place
                         where place.kind = 'set' and not place.deleted
                             and (place.project_id is null
                                 or place.project_id is not distinct from $2)
                             and asset.id in (
                                 select value from json_each(place.data, '$.referenceAssetIds')))
                     or exists (
                         select 1 from entities as film
                             join entities as kit on kit.id = film.data ->> 'brandId'
                         where film.id is not distinct from $2 and not kit.deleted
                             and (asset.id in (
                                     select value from json_each(kit.data, '$.productAssetIds'))
                                 or asset.id in (
                                     select value from json_each(kit.data, '$.lookAssetIds'))))))
         limit 1",
    )
    .bind(Json(ids))
    .bind(project.map(Id))
    .fetch_optional(db)
    .await?;
    name.map_or(Ok(()), |name| {
        let why = format!(
            "“{name}” isn't approved on anybody's sheet and may be a photo, so it isn't sent along for a free drawing."
        );
        Err(Refusal::new("not_on_sheet", why).into())
    })
}

/// Refuses when somebody's photo would go out in a render, or in a picture that a scene or a line has as its still: when it
/// is one, or was made from one, however far back. Nobody sees in such a file what is behind it.
///
/// It goes by the same rule as a free drawing. A picture on somebody's sheet has the director's own yes, also when it was
/// drawn from their photo. And a photo on somebody's page goes until they have an approved front. Any other file of a recipe
/// is there because the director put it there itself, such as somebody's picture.
pub(crate) async fn check_photos(db: &mut SqliteConnection, ids: &[Uuid]) -> Result<(), ApiError> {
    let shown: Vec<Id> = sqlx::query_scalar(
        "select asset.id from entities as asset
         where asset.kind = 'asset' and asset.id in (select value from json_each($1))
             and (asset.data ->> 'origin' = 'render'
                 or coalesce(json_array_length(asset.data, '$.madeFrom'), 0) > 0
                 or exists (
                     select 1 from entities as home
                     where home.kind in ('scene', 'beat') and not home.deleted
                         and home.data ->> 'frameAssetId' = asset.id))
             and not exists (
                 select 1 from entities as person join json_tree(person.data) as place
                 where person.kind = 'character' and not person.deleted
                     and place.key = 'assetId' and place.value = asset.id
                     and place.path glob '*.sheet[[]*')",
    )
    .bind(Json(ids))
    .fetch_all(&mut *db)
    .await?;
    let shown: Vec<Uuid> = shown.into_iter().map(Uuid::from).collect();
    if shown.is_empty() {
        return Ok(());
    }
    let mut all = made_from(db, &shown).await?;
    all.extend(shown);
    let name: Option<String> = sqlx::query_scalar(
        "select asset.data ->> 'name' from entities as asset
         where asset.kind = 'asset' and asset.id in (select value from json_each($1))
             and coalesce(asset.data -> 'photoOfPerson' = 'true', false)
             and not exists (
                 select 1 from entities as person
                 where person.kind = 'character' and not person.deleted
                     and asset.id in (select value from json_each(person.data, '$.referenceAssetIds'))
                     and not exists (
                         select 1 from json_tree(person.data) as place
                         where place.key = 'place' and place.value = 'front'
                             and place.path glob '*.sheet[[]*'
                             and person.data ->> (place.path || '.assetId') is not null))
         limit 1",
    )
    .bind(Json(all))
    .fetch_optional(db)
    .await?;
    name.map_or(Ok(()), |name| {
        let why = format!(
            "“{name}” is a photo of somebody, and a picture that would go along was made from it. So nothing is sent. Take it out of that picture first."
        );
        Err(Refusal::new("photo_of_person", why).into())
    })
}

/// Which of these are cleared frames of a scene of this film in rough 3D: one that the scene kept, or one that
/// a line has as its still. Any other render may have anything in it.
async fn keyframes(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    ids: &[Uuid],
) -> Result<Vec<Uuid>, sqlx::Error> {
    let found: Vec<Id> = sqlx::query_scalar(
        "select asset.id from entities as asset
         where asset.kind = 'asset' and not asset.deleted
             and asset.id in (select value from json_each($1))
             and asset.data ->> 'origin' = 'render' and asset.data ->> 'media' = 'image'
             and asset.data ->> 'rights' = 'cleared'
             and not coalesce(asset.data -> 'photoOfPerson' = 'true', false)
             and exists (
                 select 1 from entities as home
                 where home.project_id is not distinct from $2 and not home.deleted
                     and (home.kind = 'scene' and asset.id in (
                             select value from json_each(home.data, '$.previs.keyframeAssetIds'))
                         or home.kind = 'beat' and home.data ->> 'frameAssetId' = asset.id))",
    )
    .bind(Json(ids))
    .bind(project.map(Id))
    .fetch_all(db)
    .await?;
    Ok(found.into_iter().map(Uuid::from).collect())
}

/// Every file that these were made from, however far back and whoever made it, that has to be able to go along by
/// itself. Only a cleared render that nobody marked as a photo doesn't: what is in it says enough.
///
/// It goes no further behind a picture on somebody's sheet. That one goes along by the director's own yes, also when it was
/// drawn from their photo, and it is still looked at itself.
async fn made_from(db: &mut SqliteConnection, ids: &[Uuid]) -> Result<Vec<Uuid>, sqlx::Error> {
    let found: Vec<Id> = sqlx::query_scalar(
        "with recursive source (id) as (
             select made.value from entities as asset, json_each(asset.data, '$.madeFrom') as made
             where asset.id in (select value from json_each($1))
             union
             select made.value from source join entities as asset on asset.id = source.id,
                 json_each(asset.data, '$.madeFrom') as made
             where asset.kind = 'asset' and not exists (
                 select 1 from entities as person join json_tree(person.data) as place
                 where person.kind = 'character' and not person.deleted
                     and place.key = 'assetId' and place.value = asset.id
                     and place.path glob '*.sheet[[]*'))
         select source.id from source join entities as asset on asset.id = source.id
         where asset.kind = 'asset' and not (
             asset.data ->> 'origin' = 'render' and asset.data ->> 'rights' = 'cleared'
             and not coalesce(asset.data -> 'photoOfPerson' = 'true', false))",
    )
    .bind(Json(ids))
    .fetch_all(db)
    .await?;
    Ok(found.into_iter().map(Uuid::from).collect())
}

/// The take after its job ended, or nothing when it hasn't or somebody already decided about it.
pub(crate) async fn ended_take(
    db: &mut SqliteConnection,
    job: &Job,
) -> Result<Option<Snapshot>, ApiError> {
    if job.r#type != JobType::Draw {
        return Ok(None);
    }
    let Some(stored) = store::load_one(db, read(&job.input)?.take_id).await? else {
        return Ok(None);
    };
    let Data::Take(mut take) = Data::parse(stored.kind, stored.data.clone())? else {
        return Ok(None);
    };
    if stored.deleted || take.status != TakeStatus::Waiting {
        return Ok(None);
    }
    match job.status {
        JobStatus::Queued | JobStatus::Running => return Ok(None),
        JobStatus::Succeeded => {
            take.status = TakeStatus::Ready;
            take.asset_id = spending::asset_in(job.result.as_ref());
        }
        JobStatus::Failed => {
            take.status = TakeStatus::Failed;
            take.reason.clone_from(&job.error);
        }
        JobStatus::Cancelled => {
            take.status = TakeStatus::Failed;
            take.reason = Some("Stopped before it was drawn.".to_owned());
        }
    }
    Ok(Some(Snapshot {
        rev: stored.rev + 1,
        data: Data::from(*take).write_over(&stored.data)?,
        ..store::snapshot(stored)
    }))
}
