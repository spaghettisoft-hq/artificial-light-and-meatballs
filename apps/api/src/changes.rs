use std::collections::{BTreeMap, BTreeSet, HashMap};

use alm_core::author::AuthorType;
use alm_core::change::{Leave, Mode, Plan, Settled, Snapshot, Stop};
use alm_core::data::Data;
use alm_core::job::JobStatus;
use alm_core::{Author, Fields, Refusal};
use alm_protocol::{
    ChangeRequest, Conflict, ConflictBody, Entities, Entity, Op, RevertRequest, UndoRequest,
};
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::{Extension, Json};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::SqliteConnection;
use sqlx::types::Json as Jsonb;
use uuid::Uuid;

use crate::db::{Id, uuids};
use crate::error::{ApiError, Body};
use crate::store::{self, NewChange, Write};
use crate::{App, Shared, access, jobs, looks, making, splicey};

/// `POST /api/changes`
pub(crate) async fn create(
    State(app): Shared,
    Extension(author): Extension<Author>,
    headers: HeaderMap,
    Body(request): Body<ChangeRequest>,
) -> Result<Json<Entities>, ApiError> {
    Ok(Json(apply(&app, &author, request, lease(&headers)).await?))
}

/// The lease of the job that a request is part of.
pub(crate) fn lease(headers: &HeaderMap) -> Option<Uuid> {
    headers.get("x-alm-lease")?.to_str().ok()?.parse().ok()
}

/// The one way anybody edits anything. `lease` is that of the job it is for, if there is one.
pub(crate) async fn apply(
    app: &App,
    author: &Author,
    request: ChangeRequest,
    lease: Option<Uuid>,
) -> Result<Entities, ApiError> {
    let mut write = Write::begin(app).await?;
    let hash = hash_change(&request)?;
    if let Some(first) = replay(&mut write.tx, request.id, &hash).await? {
        return Ok(first);
    }
    let now = write.now();
    let turn = splicey::turn_of(&mut write.tx, now, lease).await?;
    let (turn, shown) = turn.map(|turn| (turn.job, turn.pictures)).unzip();
    if let Some(looks) = looks::looks_in(author, &request.ops)? {
        let change = NewChange {
            id: request.id,
            label: &request.label,
            author,
            request: Some(hash),
            turn,
        };
        return looks::record(write, change, looks).await;
    }
    let ids: Vec<Uuid> = request.ops.iter().map(Op::id).collect();
    let current = store::load(&mut write.tx, &ids).await?;
    access::check_read(author, current.values())?;
    let bases = load_bases(&mut write.tx, &request.ops, &current).await?;
    let mut plan = plan(&current, bases);
    for op in request.ops {
        match op {
            Op::Create {
                kind,
                id,
                project_id,
                data,
            } => plan.create(id, kind, project_id, data)?,
            Op::Patch {
                id,
                base_rev,
                patch,
            } => plan.patch(id, base_rev, patch)?,
            Op::Delete { id, base_rev } => plan.delete(id, base_rev)?,
        }
    }
    let allowed = Leave {
        making: making::character_of(&mut write.tx, now, lease).await?,
        shown: shown.unwrap_or_default(),
    };
    let mut snapshots =
        finish(&mut write.tx, plan, &current, (Mode::Edit, author, allowed)).await?;
    // A clip that turned silent lost its copies, so it needs new ones.
    let is_silent = |data: &Fields| data.get("silentOnly") == Some(&Value::Bool(true));
    let turned = snapshots.iter().filter(|asset| {
        let before = current.get(&asset.id);
        is_silent(&asset.data) && before.is_some_and(|before| !is_silent(&before.data))
    });
    let derives: Result<Vec<Snapshot>, _> = turned
        .map(|asset| jobs::queued(jobs::derive(asset.id, asset.project_id)))
        .collect();
    snapshots.extend(derives?);
    let change = NewChange {
        id: request.id,
        label: &request.label,
        author,
        request: Some(hash),
        turn,
    };
    let entities = write.record(change, snapshots).await?;
    write.commit().await?;
    Ok(entities)
}

/// `POST /api/changes/{id}/revert`
pub(crate) async fn revert(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(target): Path<Uuid>,
    Body(request): Body<RevertRequest>,
) -> Result<Json<Entities>, ApiError> {
    let (_, done) = undo(&app, &author, target, request.id).await?;
    Ok(Json(done))
}

/// Writes the inverse of a change as a new change with the id `id`. Says whether there was
/// anything to take back.
pub(crate) async fn undo(
    app: &App,
    author: &Author,
    target: Uuid,
    id: Uuid,
) -> Result<(bool, Entities), ApiError> {
    let mut write = Write::begin(app).await?;
    let hash = hash(&("revert", target))?;
    if let Some(first) = replay(&mut write.tx, id, &hash).await? {
        return Ok((true, first));
    }
    let (seq, undone, made_by): (i64, String, Jsonb<Author>) =
        sqlx::query_as("select seq, label, author from changes where id = $1")
            .bind(Id(target))
            .fetch_optional(&mut *write.tx)
            .await?
            .ok_or(ApiError::NotFound)?;
    check_theirs(author, &made_by.0)?;
    take_back(write, author, &[seq], (id, &undo_label(&undone), hash)).await
}

/// What the director did is only his to take back.
fn check_theirs(author: &Author, made_by: &Author) -> Result<(), Refusal> {
    if author.r#type == AuthorType::Agent && made_by.r#type != AuthorType::Agent {
        return Err(Refusal::new(
            "not_yours",
            "An agent didn't make that change, so it isn't yours to take back.",
        ));
    }
    Ok(())
}

/// `POST /api/jobs/{id}/undo`: takes back everything one turn of Splicey's changed, or nothing. What the
/// page did for him goes with it in the order it was done, so a scene is locked again only after his change
/// in it is gone.
pub(crate) async fn undo_turn(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(turn): Path<Uuid>,
    Body(request): Body<UndoRequest>,
) -> Result<Json<Entities>, ApiError> {
    let mut write = Write::begin(&app).await?;
    let hash = hash(&("undo", turn, &request.change_ids))?;
    if let Some(first) = replay(&mut write.tx, request.id, &hash).await? {
        return Ok(Json(first));
    }
    let (_, job) = jobs::load_job(&mut write.tx, turn).await?;
    if matches!(job.status, JobStatus::Queued | JobStatus::Running) {
        let why = "Splicey is still at it, so stop him first.";
        return Err(Refusal::new("job_state", why).into());
    }
    let made = splicey::changes_of(&mut write.tx, turn, &request.change_ids).await?;
    for (_, made_by) in &made {
        check_theirs(&author, made_by)?;
    }
    let made: Vec<i64> = made.into_iter().map(|(seq, _)| seq).collect();
    let change = (request.id, "Undo: what Splicey did", hash);
    let (_, done) = take_back(write, &author, &made, change).await?;
    Ok(Json(done))
}

/// Writes the inverse of these changes, newest first, as one new change with an id, a label and a hash.
async fn take_back(
    mut write: Write<'_>,
    author: &Author,
    changes: &[i64],
    (id, label, hash): (Uuid, &str, Vec<u8>),
) -> Result<(bool, Entities), ApiError> {
    let mut steps = Vec::with_capacity(changes.len());
    for seq in changes {
        let written = store::revisions(&mut write.tx, *seq, 0).await?;
        let earlier = store::revisions(&mut write.tx, *seq, 1).await?;
        let before: BTreeMap<Uuid, Snapshot> = earlier
            .into_iter()
            .map(|entity| (entity.id, store::snapshot(entity)))
            .collect();
        steps.push((written, before));
    }
    let written = steps.iter().flat_map(|(written, _)| written);
    let ids: BTreeSet<Uuid> = written.map(|entity| entity.id).collect();
    let current = store::load(&mut write.tx, &Vec::from_iter(ids)).await?;
    access::check_read(author, current.values())?;
    let mut plan = plan(&current, HashMap::new());
    for (written, before) in steps {
        for after in written {
            plan.undo(before.get(&after.id), &store::snapshot(after))?;
        }
    }
    let allowed = (Mode::Undo, author, Leave::default());
    let snapshots = finish(&mut write.tx, plan, &current, allowed).await?;
    if snapshots.is_empty() {
        let seq = store::head(&mut write.tx).await?;
        let entities = current.into_values().collect();
        return Ok((false, Entities { seq, entities }));
    }
    let change = NewChange {
        id,
        label,
        author,
        request: Some(hash),
        turn: None,
    };
    let entities = write.record(change, snapshots).await?;
    write.commit().await?;
    Ok((true, entities))
}

/// Undoing an undo is a redo, so labels never pile up.
fn undo_label(undone: &str) -> String {
    match undone.strip_prefix("Undo: ") {
        Some(label) => format!("Redo: {label}"),
        None => format!("Undo: {}", undone.strip_prefix("Redo: ").unwrap_or(undone)),
    }
}

/// The first answer to a change that already happened. An id that now carries something else is
/// refused out loud, because answering would drop it.
async fn replay(
    db: &mut SqliteConnection,
    id: Uuid,
    hash: &[u8],
) -> Result<Option<Entities>, ApiError> {
    let known: Option<(i64, Option<Vec<u8>>)> =
        sqlx::query_as("select seq, request from changes where id = $1")
            .bind(Id(id))
            .fetch_optional(&mut *db)
            .await?;
    let Some((seq, first)) = known else {
        return Ok(None);
    };
    if first.as_deref() != Some(hash) {
        return Err(Refusal::new(
            "id_reused",
            "That id already belongs to a different edit, so this one wasn't saved.",
        )
        .into());
    }
    Ok(Some(Entities {
        seq,
        entities: store::revisions(db, seq, 0).await?,
    }))
}

/// Leaves out `baseRev`. A client that missed the first answer may have caught up with the server
/// before it sends the same edit again.
fn hash_change(request: &ChangeRequest) -> Result<Vec<u8>, ApiError> {
    let mut request = request.clone();
    for op in &mut request.ops {
        if let Op::Patch { base_rev, .. } | Op::Delete { base_rev, .. } = op {
            *base_rev = 0;
        }
    }
    hash(&request)
}

fn hash(request: &impl Serialize) -> Result<Vec<u8>, ApiError> {
    let json = serde_json::to_vec(request).map_err(std::io::Error::from)?;
    Ok(Sha256::digest(json).to_vec())
}

fn plan(current: &BTreeMap<Uuid, Entity>, bases: HashMap<(Uuid, i64), Fields>) -> Plan {
    let snapshots = current
        .iter()
        .map(|(id, entity)| (*id, store::snapshot(entity.clone())));
    Plan::new(snapshots.collect(), bases)
}

/// Fields at the older revisions that stale edits were based on.
async fn load_bases(
    db: &mut SqliteConnection,
    ops: &[Op],
    current: &BTreeMap<Uuid, Entity>,
) -> Result<HashMap<(Uuid, i64), Fields>, sqlx::Error> {
    let mut stale = Vec::new();
    for op in ops {
        if let Op::Patch { id, base_rev, .. } | Op::Delete { id, base_rev } = op
            && current
                .get(id)
                .is_some_and(|entity| entity.rev != *base_rev)
        {
            stale.push((*id, *base_rev));
        }
    }
    if stale.is_empty() {
        return Ok(HashMap::new());
    }
    let rows: Vec<(Id, i64, Jsonb<Fields>)> = sqlx::query_as(
        "select entity_id, rev, data from revisions
         join json_each($1) as stale
             on entity_id = stale.value ->> 0 and rev = stale.value ->> 1",
    )
    .bind(Jsonb(stale))
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(Id(id), rev, data)| ((id, rev), data.0))
        .collect())
}

/// Checks the plan and says what to store, or explains what stands in its way.
async fn finish(
    db: &mut SqliteConnection,
    plan: Plan,
    current: &BTreeMap<Uuid, Entity>,
    (mode, author, leave): (Mode, &Author, Leave),
) -> Result<Vec<Snapshot>, ApiError> {
    let mut settled = plan.settle(mode).map_err(|stop| match stop {
        Stop::Refused(refusal) => ApiError::Refused(refusal),
        Stop::Conflicts(conflicts) => ApiError::Conflict(conflict_body(conflicts, current)),
    })?;
    let approved = under_approval(db, &settled.at_risk(author)).await?;
    let mut kits = BTreeMap::new();
    for (id, kit) in store::load(db, &settled.earlier_kits(author)).await? {
        kits.insert(id, Data::parse(kit.kind, kit.data)?);
    }
    settled.check_author(author, &approved, &kits, &leave)?;
    let inside = inside_scenes(db, &settled.deleted_scenes(author)).await?;
    let left = settled.left_behind(inside.values().map(|one| (one.id, &one.data)));
    if !left.is_empty() {
        return Err(ApiError::Conflict(conflict_body(left, &inside)));
    }
    let approved = approved_films(db, &settled.rebranded()).await?;
    settled.check_kits(&approved, filed_under(db, &settled.joining()).await?)?;
    // The marks come first, so that a picture chosen in the same change is judged by the new one.
    let photos = photos_in(db, &settled, current).await?;
    settled.mark_photos(&photos)?;
    let copies = copies_to_mark(db, &settled, &photos).await?;
    let mut others: BTreeMap<Uuid, Snapshot> = store::load(db, &settled.needs())
        .await?
        .into_iter()
        .map(|(id, entity)| (id, store::snapshot(entity)))
        .collect();
    for copy in &copies {
        others
            .entry(copy.id)
            .and_modify(|other| other.data.clone_from(&copy.data));
    }
    let mut snapshots = settled.finish(&others)?;
    snapshots.extend(copies);
    Ok(snapshots)
}

/// Whether a file is a photo of a real person is kept with its bytes. A mark that somebody sets or
/// takes off goes there, and every live file with those bytes says what is there. That includes one
/// that comes back. This is what is there for each file in a change.
async fn photos_in(
    db: &mut SqliteConnection,
    settled: &Settled,
    current: &BTreeMap<Uuid, Entity>,
) -> Result<BTreeMap<String, bool>, sqlx::Error> {
    let mut said: BTreeMap<String, Option<bool>> = BTreeMap::new();
    for file in settled.files() {
        let before = current.get(&file.id).filter(|before| !before.deleted);
        let is_photo = is_marked(&file.data);
        let is_new = before.is_some_and(|before| is_marked(&before.data) != is_photo);
        let said = said.entry(sha_of(&file.data)).or_default();
        if is_new {
            *said = Some(is_photo || *said == Some(true));
        }
    }
    let mut photos = BTreeMap::new();
    for (sha, said) in said {
        if let Some(is_photo) = said {
            sqlx::query("update blobs set is_photo = $2 where sha256 = $1")
                .bind(&sha)
                .bind(is_photo)
                .execute(&mut *db)
                .await?;
        }
        photos.insert(sha.clone(), is_photo(db, &sha).await?);
    }
    Ok(photos)
}

/// The live files outside this change with the same bytes, where they say something else.
async fn copies_to_mark(
    db: &mut SqliteConnection,
    settled: &Settled,
    photos: &BTreeMap<String, bool>,
) -> Result<Vec<Snapshot>, sqlx::Error> {
    let here: Vec<Uuid> = settled.ids().collect();
    let mut copies = Vec::new();
    for (sha, is_photo) in photos {
        let mut others = copies_of(db, sha, &here).await?;
        others.retain(|copy| is_marked(&copy.data) != *is_photo);
        copies.extend(others.into_iter().map(|copy| {
            let mut copy = store::snapshot(copy);
            copy.rev += 1;
            mark(&mut copy.data, *is_photo);
            copy
        }));
    }
    Ok(copies)
}

/// What is known about these bytes.
pub(crate) async fn is_photo(db: &mut SqliteConnection, sha: &str) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("select coalesce(max(is_photo), false) from blobs where sha256 = $1")
        .bind(sha)
        .fetch_one(db)
        .await
}

fn sha_of(file: &Fields) -> String {
    let sha = file.get("sha256").and_then(Value::as_str);
    sha.unwrap_or_default().to_owned()
}

const PHOTO: &str = "photoOfPerson";

fn is_marked(file: &Fields) -> bool {
    file.get(PHOTO) == Some(&Value::Bool(true))
}

fn mark(file: &mut Fields, is_photo: bool) {
    if is_photo {
        file.insert(PHOTO.to_owned(), Value::Bool(true));
    } else {
        file.remove(PHOTO);
    }
}

/// The other live files with the same bytes, except for these.
async fn copies_of(
    db: &mut SqliteConnection,
    sha: &str,
    except: &[Uuid],
) -> Result<Vec<Entity>, sqlx::Error> {
    let ids = sqlx::query_scalar(
        "select id from entities
         where kind = 'asset' and not deleted and data ->> 'sha256' = $1
             and id not in (select value from json_each($2))",
    )
    .bind(sha)
    .bind(Jsonb(except))
    .fetch_all(&mut *db)
    .await?;
    Ok(store::load(db, &uuids::<Vec<_>>(ids))
        .await?
        .into_values()
        .collect())
}

/// Which of these films have an approved cut.
async fn approved_films(
    db: &mut SqliteConnection,
    films: &[Uuid],
) -> Result<Vec<Uuid>, sqlx::Error> {
    if films.is_empty() {
        return Ok(Vec::new());
    }
    let approved = sqlx::query_scalar(
        "select distinct project_id from entities
         where kind = 'cut' and not deleted and data ->> 'status' = 'approved'
             and project_id in (select value from json_each($1))",
    )
    .bind(Jsonb(films))
    .fetch_all(db)
    .await?;
    Ok(uuids(approved))
}

/// The live kits and films whose product is one of these. A film without one of its own is under its
/// kit's, also when that version is deleted.
async fn filed_under(
    db: &mut SqliteConnection,
    products: &[Uuid],
) -> Result<Vec<Uuid>, sqlx::Error> {
    if products.is_empty() {
        return Ok(Vec::new());
    }
    let filed = sqlx::query_scalar(
        "select id from entities as one
         where kind in ('brand', 'project', 'campaign') and not deleted
             and coalesce(data ->> 'productId', (
                 select coalesce(kit.data ->> 'productId', kit.id) from entities as kit
                 where one.kind = 'project' and kit.kind = 'brand'
                     and kit.id = one.data ->> 'brandId')) in (select value from json_each($1))",
    )
    .bind(Jsonb(products))
    .fetch_all(db)
    .await?;
    Ok(uuids(filed))
}

/// The live lines and shots of these scenes.
async fn inside_scenes(
    db: &mut SqliteConnection,
    scenes: &[Uuid],
) -> Result<BTreeMap<Uuid, Entity>, sqlx::Error> {
    if scenes.is_empty() {
        return Ok(BTreeMap::new());
    }
    let ids = sqlx::query_scalar(
        "select id from entities
         where kind in ('beat', 'shot') and not deleted
             and data ->> 'sceneId' in (select value from json_each($1))",
    )
    .bind(Jsonb(scenes))
    .fetch_all(&mut *db)
    .await?;
    store::load(db, &uuids::<Vec<_>>(ids)).await
}

/// Which of these belong to a scene that is approved now, and whether each can be seen or heard
/// there. A shot can once it has a take with a file. A project counts once anything in it is approved.
async fn under_approval(
    db: &mut SqliteConnection,
    ids: &[Uuid],
) -> Result<BTreeMap<Uuid, bool>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(BTreeMap::new());
    }
    let rows: Vec<(Id, bool)> = sqlx::query_as(
        "with wanted as (select value as id from json_each($1)),
         live as not materialized (
             select id, kind, project_id, data from entities where not deleted),
         scenes as (select * from live where kind = 'scene' and data ->> 'status' = 'approved'),
         beats as (select * from live
             where kind = 'beat' and data ->> 'sceneId' in (select id from scenes)),
         shots as (select * from live
             where kind = 'shot' and data ->> 'sceneId' in (select id from scenes)),
         takes as (select * from live
             where kind = 'take' and data ->> 'shotId' in (select id from shots)),
         cuts as (select * from live
             where kind = 'cut' and id in (select data ->> '$.source.cutId' from scenes)),
         shown (id) as (
             select data ->> 'frameAssetId' from scenes
             union select one.atom from scenes join json_tree(data, '$.previs') as one
                 where one.key in ('assetId', 'clayAssetId', 'depthAssetId')
             union select one.value
                 from scenes join json_each(data, '$.previs.keyframeAssetIds') as one
             union select data ->> 'frameAssetId' from beats
             union select data ->> 'voiceAssetId' from beats
             union select data ->> 'assetId' from takes
             union select data ->> 'renderAssetId' from cuts
             union select data ->> (place.fullkey || '.assetId')
                 from live join json_each(data, '$.sheet') as place where kind = 'character'
             union select data ->> (place.fullkey || '.assetId')
                 from live join json_each(data, '$.looks') as look
                     join json_each(data, look.fullkey || '.sheet') as place
                 where kind = 'character'
             union select data ->> (section.fullkey || '.background')
                 from cuts join json_each(data, '$.sections') as section
             union select data ->> (section.fullkey || '.logoAssetId')
                 from cuts join json_each(data, '$.sections') as section
             union select data ->> (section.fullkey || '.fontAssetId')
                 from cuts join json_each(data, '$.sections') as section
             union select one.atom from cuts join json_tree(data) as one where one.key = 'assetId')
         select id, exists (select 1 from takes
             where takes.data ->> 'shotId' = shots.id and takes.data ->> 'assetId' is not null)
             from shots where id in (select id from wanted)
         union all select id, data ->> 'assetId' is not null
             from takes where id in (select id from wanted)
         union all select id, true from cuts where id in (select id from wanted)
         union all select id, true from scenes where id in (select id from wanted)
         union all select id, true from live as project
             where kind = 'project' and id in (select id from wanted) and exists (
                 select 1 from live as part
                 where part.kind in ('scene', 'cut') and part.project_id = project.id
                     and part.data ->> 'status' = 'approved')
         union all select id, true from live
             where kind = 'asset' and id in (select id from wanted) and id in (select id from shown)",
    )
    .bind(Jsonb(ids))
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(Id(id), shown)| (id, shown))
        .collect())
}

fn conflict_body(
    conflicts: Vec<alm_core::change::Conflict>,
    current: &BTreeMap<Uuid, Entity>,
) -> ConflictBody {
    let is_in_conflict = |entity: &&Entity| conflicts.iter().any(|found| found.id == entity.id);
    let entities = current.values().filter(is_in_conflict).cloned().collect();
    let conflicts = conflicts
        .into_iter()
        .map(|found| Conflict {
            id: found.id,
            field: found.conflict.field,
            base: found.conflict.base,
            theirs: found.conflict.theirs,
            yours: found.conflict.yours,
        })
        .collect();
    ConflictBody {
        conflicts,
        entities,
    }
}
