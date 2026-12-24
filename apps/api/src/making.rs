//! Jobs that make a character, and jobs about a workspace's kit: what they need, which pictures may go
//! along, and what the worker may write while it has one.

use std::collections::BTreeSet;

use alm_core::author::AuthorType;
use alm_core::data::library::{CharacterStage, Place, View};
use alm_core::data::{Brand, Campaign, Character, Data, Holds, Kind, Project};
use alm_core::job::{DevelopInput, JobType, KitInput, MockupInput};
use alm_core::{Author, Fields, Refusal};
use alm_protocol::JobRequest;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::error::ApiError;
use crate::store;

/// Whose sheet the worker fills in with this lease. It is over with the job.
pub(crate) async fn character_of(
    db: &mut PgConnection,
    lease: Option<Uuid>,
) -> Result<Option<Uuid>, sqlx::Error> {
    let Some(lease) = lease else { return Ok(None) };
    let who: Option<String> = sqlx::query_scalar(
        "select data #>> '{input,characterId}' from job_leases join entities on id = job_id
         where lease = $1 and expires_at > clock_timestamp()
             and data ->> 'type' = 'develop' and data ->> 'status' = 'running'",
    )
    .bind(lease)
    .fetch_optional(db)
    .await?;
    Ok(who.and_then(|who| who.parse().ok()))
}

/// Whether this job makes sense now. What may leave is checked for every job, with its people.
pub(crate) async fn check(
    db: &mut PgConnection,
    author: &Author,
    request: &JobRequest,
) -> Result<(), ApiError> {
    let project = request.project_id;
    if request.r#type == JobType::Mockup {
        let input = MockupInput::read(&request.input)?;
        let person = person(db, input.character_id, project).await?;
        if author.r#type == AuthorType::Agent && person.stage != Some(CharacterStage::Mockup) {
            let why = "The director has decided about them, so only they have them made again.";
            return Err(Refusal::new("owner_decides", why).into());
        }
        let is_theirs = |over| person.pictures().any(|picture| picture == over);
        if input.over.is_some_and(|over| !is_theirs(over)) {
            let why = "That picture isn't one of theirs.";
            return Err(Refusal::new("bad_reference", why).into());
        }
    } else if request.r#type == JobType::Develop {
        let input = DevelopInput::read(&request.input)?;
        let person = person(db, input.character_id, project).await?;
        check_front(&person, input.look_id.as_deref())?;
    } else if matches!(request.r#type, JobType::Kit | JobType::Proof) {
        check_kit(db, request).await?;
    }
    Ok(())
}

async fn person(
    db: &mut PgConnection,
    id: Uuid,
    project: Option<Uuid>,
) -> Result<Character, ApiError> {
    let entity = store::load_one(db, id).await?;
    let entity = entity
        .filter(|one| !one.deleted && (one.project_id.is_none() || one.project_id == project));
    let person = entity
        .map(|one| Data::parse(one.kind, one.data))
        .transpose()?;
    let person = person.as_ref().and_then(Character::held).cloned();
    let gone = || Refusal::new("bad_reference", "That character isn't in ALM any more.");
    Ok(person.ok_or_else(gone)?)
}

/// Everything else is drawn from the front, so he has to like that one first. The front of another
/// look is drawn from that of the first.
fn check_front(person: &Character, look: Option<&str>) -> Result<(), Refusal> {
    let mut looks = person.looks.iter().flatten();
    let other = look.map(|id| looks.find(|look| look.id == id));
    if other == Some(None) {
        let why = "They don't have that look any more.";
        return Err(Refusal::new("bad_reference", why));
    }
    let theirs = other.flatten().and_then(|look| front_of(&look.sheet));
    let front = theirs.or_else(|| front_of(person.places()));
    if person.stage == Some(CharacterStage::Mockup) || front.is_none() {
        return Err(Refusal::new(
            "no_front",
            format!("Approve a picture of {} from the front first.", person.name),
        ));
    }
    Ok(())
}

fn front_of(places: &[Place]) -> Option<Uuid> {
    let mut fronts = places.iter().filter(|place| place.view == View::Front);
    fronts.find_map(|place| place.asset_id)
}

async fn check_kit(db: &mut PgConnection, request: &JobRequest) -> Result<(), ApiError> {
    let input = KitInput::read(&request.input)?;
    if request.project_id.is_some() {
        return Err(Refusal::invalid("This is for a workspace, so leave out the project.").into());
    }
    let is_live = |one: &alm_protocol::Entity, kind| one.kind == kind && !one.deleted;
    if newest_kit(db, input.product_id).await?.is_none() {
        return Err(Refusal::new("bad_reference", "That workspace isn't in ALM any more.").into());
    }
    if let Some(id) = input.campaign_id {
        let product = Value::String(input.product_id.to_string());
        let campaign = store::load_one(db, id).await?;
        let campaign = campaign.filter(|one| {
            is_live(one, Kind::Campaign) && one.data.get("productId") == Some(&product)
        });
        if campaign.is_none() {
            let why = "That campaign isn't in this workspace.";
            return Err(Refusal::new("bad_reference", why).into());
        }
    }
    let is_going: bool = sqlx::query_scalar(
        "select exists (select from entities
             where kind = 'job' and data ->> 'status' in ('queued', 'running')
                 and data ->> 'type' = $1 and data #>> '{input,productId}' = $2
                 and data #>> '{input,campaignId}' is not distinct from $3)",
    )
    .bind(request.r#type.name())
    .bind(input.product_id.to_string())
    .bind(input.campaign_id.map(|id| id.to_string()))
    .fetch_one(db)
    .await?;
    if is_going {
        return Err(Refusal::new("already_running", "ALM is already on it.").into());
    }
    Ok(())
}

/// The pictures the director put with what he said, for this one drawing. A mockup has that in its input, and a
/// drawing of a scene in its recipe.
pub(crate) fn shown_by_him(r#type: JobType, input: &Fields) -> BTreeSet<Uuid> {
    let note = if r#type == JobType::Mockup {
        input.get("note")
    } else if r#type == JobType::Draw {
        (input.get("recipe")).and_then(|recipe| recipe.pointer("/params/note"))
    } else {
        None
    };
    let pictures = note.and_then(|note| note.get("pictures")?.as_array());
    let ids = pictures.into_iter().flatten().map(|one| one.get("assetId"));
    ids.filter_map(|id| id?.as_str()?.parse().ok()).collect()
}

/// Which of the pictures that are `wanted` may go along with one of these jobs: those of the person it
/// makes, those that show the look, the approved fronts of the usual cast, and drawn pictures of
/// anybody ALM knows. A new workspace has nothing else yet that shows how its people are made.
pub(crate) async fn pictures(
    db: &mut PgConnection,
    project: Option<Uuid>,
    input: &Fields,
    wanted: &[Uuid],
) -> Result<BTreeSet<Uuid>, ApiError> {
    let person = match id_in(input, "characterId") {
        Some(who) => Some(person(db, who, project).await?),
        None => None,
    };
    let look = input.get("lookId").and_then(Value::as_str);
    let mut looks = person.iter().flat_map(|one| one.looks.iter().flatten());
    let look = looks.find(|one| look == Some(&one.id));
    let made_for = look.and_then(|look| look.product_id);
    let (kit, campaign) = kit_for(db, project, made_for, input).await?;
    let (mut found, mut cast) = (BTreeSet::new(), Vec::new());
    if let Some(kit) = kit {
        found.extend(kit.look_asset_ids.into_iter().flatten());
        cast.extend(kit.cast_ids.into_iter().flatten());
    }
    if let Some(campaign) = campaign {
        found.extend(campaign.look_asset_ids.into_iter().flatten());
        cast.extend(campaign.cast_ids.into_iter().flatten());
    }
    found.extend(fronts(db, &cast).await?);
    // A photo of somebody goes only to make them, from their own page.
    let is_photo = |one: &alm_protocol::Entity| one.data.get("photoOfPerson") == Some(&true.into());
    let known = store::load(db, &Vec::from_iter(found.clone())).await?;
    found.retain(|picture| !known.get(picture).is_some_and(is_photo));
    if person.is_some() {
        found.extend(drawn(db, wanted).await?);
    }
    found.extend(person.iter().flat_map(Character::pictures));
    // Him putting it there is what allows it. No agent can, as `jobs::check` sees to.
    found.extend(shown_by_him(JobType::Mockup, input));
    Ok(found)
}

/// Those that show somebody as they are drawn: chosen on a sheet, or what they came to ALM with. An
/// upload may be a photo of somebody. Whether the person is blocked is checked with every picture.
async fn drawn(db: &mut PgConnection, wanted: &[Uuid]) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "select id from entities as asset
         where kind = 'asset' and id = any($1)
             and not coalesce((data ->> 'photoOfPerson')::boolean, false)
             and exists (select from entities as person
                 where person.kind = 'character' and not person.deleted
                     and (jsonb_path_query_array(person.data, '$.**.sheet[*].assetId')
                             ? asset.id::text
                         or asset.data ->> 'origin' = 'import'
                             and person.data -> 'referenceAssetIds' ? asset.id::text))",
    )
    .bind(wanted)
    .fetch_all(db)
    .await
}

fn id_in(input: &Fields, field: &str) -> Option<Uuid> {
    input.get(field)?.as_str()?.parse().ok()
}

/// The approved fronts of these people, in every look.
async fn fronts(db: &mut PgConnection, cast: &[Uuid]) -> Result<Vec<Uuid>, ApiError> {
    let mut found = Vec::new();
    for entity in store::load(db, cast).await?.into_values() {
        let person = Data::parse(entity.kind, entity.data)?;
        if let Some(person) = Character::held(&person) {
            let looks = person.looks.iter().flatten().map(|look| &*look.sheet);
            found.extend(looks.chain([person.places()]).filter_map(front_of));
        }
    }
    Ok(found)
}

/// What a job's pictures are made like. A look that is `made_for` a workspace is like that one, and
/// everything else is like the film, or like the workspace the job names.
async fn kit_for(
    db: &mut PgConnection,
    project: Option<Uuid>,
    made_for: Option<Uuid>,
    input: &Fields,
) -> Result<(Option<Brand>, Option<Campaign>), ApiError> {
    let film: Option<Project> = held(db, project).await?;
    let (pinned, filed, campaign) = film.map_or((None, None, None), |film| {
        (film.brand_id, film.product_id, film.campaign_id)
    });
    let campaign = campaign.or_else(|| id_in(input, "campaignId"));
    let campaign: Option<Campaign> = held(db, campaign).await?;
    // The film's campaign says nothing about a look for another workspace.
    let campaign = campaign.filter(|one| made_for.is_none_or(|product| product == one.product_id));
    let pinned: Option<Brand> = held(db, pinned).await?;
    if made_for.is_none() && pinned.is_some() {
        return Ok((pinned, campaign));
    }
    let named = made_for.or(filed).or_else(|| id_in(input, "productId"));
    let kit = match named {
        Some(product) => newest_kit(db, product).await?,
        None => None,
    };
    Ok((kit, campaign))
}

async fn held<T: Holds + Clone>(
    db: &mut PgConnection,
    id: Option<Uuid>,
) -> Result<Option<T>, ApiError> {
    let Some(id) = id else { return Ok(None) };
    let entity = store::load_one(db, id).await?.filter(|one| !one.deleted);
    let data = entity
        .map(|one| Data::parse(one.kind, one.data))
        .transpose()?;
    Ok(data.as_ref().and_then(T::held).cloned())
}

/// The version of a workspace's kit that new work gets.
async fn newest_kit(db: &mut PgConnection, product: Uuid) -> Result<Option<Brand>, ApiError> {
    let id: Option<Uuid> = sqlx::query_scalar(
        "select id from entities
         where kind = 'brand' and not deleted and coalesce(data ->> 'productId', id::text) = $1
         order by (data ->> 'version')::int desc, id desc limit 1",
    )
    .bind(product.to_string())
    .fetch_optional(&mut *db)
    .await?;
    held(db, id).await
}
