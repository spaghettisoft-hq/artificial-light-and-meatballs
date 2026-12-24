//! Free drawings. The take is there as soon as one is asked for, and ends with its job.

use alm_core::change::Snapshot;
use alm_core::data::production::{Take, TakeStatus};
use alm_core::data::{Data, Kind};
use alm_core::drawing::DrawInput;
use alm_core::job::{Job, JobStatus, JobType};
use alm_core::newer::read_strictly;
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
/// upload may be a photo of somebody, so it stays.
pub(crate) async fn check_references(
    db: &mut SqliteConnection,
    project: Option<Uuid>,
    ids: &[Uuid],
) -> Result<(), ApiError> {
    let name: Option<String> = sqlx::query_scalar(
        "select asset.data ->> 'name' from entities as asset
         where asset.kind = 'asset' and asset.id in (select value from json_each($1))
             and not exists (
                 select 1 from entities as person
                 where person.kind = 'character' and not person.deleted
                     and asset.id in (select value from json_each(person.data, '$.referenceAssetIds'))
                     and not exists (
                         select 1 from json_each(person.data, '$.sheet') as place
                         where person.data ->> (place.fullkey || '.place') = 'front'
                             and person.data -> (place.fullkey || '.assetId') is not null))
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
