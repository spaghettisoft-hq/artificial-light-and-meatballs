//! Where an agent works: who it is, what it may open, and how it hears about problems.

use std::collections::BTreeSet;
use std::fmt;

use alm_core::data::library::Asset;
use alm_core::data::{Data, Holds, Kind, Project};
use alm_core::job::JobType;
use alm_core::policy::{self, Destination, Parcel};
use alm_core::{Author, Fields, Refusal};
use alm_protocol::{ChangeRequest, ConflictBody, Entities, Entity, Op};
use serde::Serialize;
use serde_json::Value;
use sqlx::types::Json;
use uuid::Uuid;

use crate::App;
use crate::changes;
use crate::db::Id;
use crate::diagnostics;
use crate::error::ApiError;
use crate::store::{self, EntityRow};

pub(super) struct Desk<'a> {
    pub(super) app: &'a App,
    pub(super) author: Author,
    pub(super) origin: String,
}

/// An entity with its fields typed.
pub(super) struct Item {
    pub(super) id: Uuid,
    pub(super) rev: i64,
    pub(super) project_id: Option<Uuid>,
    pub(super) data: Data,
}

impl TryFrom<Entity> for Item {
    type Error = Refusal;

    fn try_from(entity: Entity) -> Result<Self, Refusal> {
        Ok(Self {
            id: entity.id,
            rev: entity.rev,
            project_id: entity.project_id,
            data: Data::parse(entity.kind, entity.data)?,
        })
    }
}

/// The items of one kind, typed.
pub(super) fn of<'a, T: Holds + 'a>(all: &'a [Item]) -> impl Iterator<Item = (&'a Item, &'a T)> {
    all.iter()
        .filter_map(|item| Some((item, T::held(&item.data)?)))
}

impl Desk<'_> {
    /// Opens a project.
    pub(super) async fn project(&self, id: Uuid) -> Result<(Item, Project), ApiError> {
        let item = self.live(id, Kind::Project).await?;
        let project = Project::held(&item.data).ok_or(ApiError::NotFound)?;
        let project = project.clone();
        stay(self.app, Some(id), BTreeSet::new()).await?;
        Ok((item, project))
    }

    /// Whether this belongs to a `private` workspace, so that no list names it.
    pub(super) async fn stays_here(&self, id: Uuid) -> Result<bool, ApiError> {
        match stay(self.app, None, BTreeSet::from([id])).await {
            Ok(()) => Ok(false),
            Err(ApiError::Refused(_)) => Ok(true),
            Err(error) => Err(error),
        }
    }

    /// One live entity of the right kind, if an agent may see it.
    pub(super) async fn item(&self, id: Uuid, kind: Kind) -> Result<Item, ApiError> {
        let item = self.live(id, kind).await?;
        self.check(&item).await?;
        Ok(item)
    }

    /// Whether an agent may see this, which for most things is a question about their project.
    async fn check(&self, item: &Item) -> Result<(), ApiError> {
        let is_project = item.data.kind() == Kind::Project;
        if let Some(project) = item.project_id.or_else(|| is_project.then_some(item.id)) {
            self.project(project).await?;
        } else if item.data.kind() == Kind::Job {
            // No agent started it.
            return Err(ApiError::NotFound);
        }
        stay(self.app, None, BTreeSet::from([item.id])).await?;
        let assets = Asset::held(&item.data).map(|asset| (item.id, asset.clone()));
        allow(&Parcel {
            assets: assets.into_iter().collect(),
            ..Parcel::default()
        })?;
        Ok(())
    }

    /// Anything an agent may see, even if it is deleted, because its history stays.
    pub(super) async fn check_any(&self, id: Uuid) -> Result<Kind, ApiError> {
        let entity = store::load_one(&mut *self.app.db.reader.acquire().await?, id).await?;
        let item = Item::try_from(entity.ok_or(ApiError::NotFound)?)?;
        self.check(&item).await?;
        Ok(item.data.kind())
    }

    async fn live(&self, id: Uuid, kind: Kind) -> Result<Item, ApiError> {
        let entity = store::load_one(&mut *self.app.db.reader.acquire().await?, id).await?;
        let entity = entity.filter(|entity| !entity.deleted && entity.kind == kind);
        let gone = || Refusal::new("not_found", format!("ALM has no {kind} with the id {id}."));
        Ok(Item::try_from(entity.ok_or_else(gone)?)?)
    }

    /// Everything live of these kinds in a project the caller has opened.
    pub(super) async fn all(&self, project: Uuid, kinds: &[Kind]) -> Result<Vec<Item>, ApiError> {
        let kinds: Vec<&str> = kinds.iter().map(|kind| kind.name()).collect();
        let rows: Vec<EntityRow> = sqlx::query_as(
            "select * from entities
             where project_id = $1 and kind in (select value from json_each($2)) and not deleted
                 and (kind <> 'job' or data ->> 'type' in (select value from json_each($3)))
             order by id",
        )
        .bind(Id(project))
        .bind(Json(kinds))
        .bind(Json(JobType::names()))
        .fetch_all(&self.app.db.reader)
        .await?;
        let items: Result<Vec<Item>, Refusal> = rows
            .into_iter()
            .map(|row| Item::try_from(Entity::from(row)))
            .collect();
        Ok(items?)
    }

    /// Sends a change the way every client does, signed by this agent.
    pub(super) async fn change(&self, label: &str, ops: Vec<Op>) -> Result<Change, ApiError> {
        let id = Uuid::now_v7();
        let request = ChangeRequest {
            id,
            label: label.to_owned(),
            ops,
        };
        let done = changes::apply(self.app, &self.author, request, None).await?;
        Ok(Change { id, done })
    }

    /// Where the web app opens this project. `apps/web/src/shell/router.ts` reads these.
    pub(super) fn link(&self, project: Uuid) -> String {
        format!("{}/p/{project}", self.origin)
    }

    pub(super) fn scene_link(&self, project: Uuid, scene: Uuid) -> String {
        format!("{}?scene={scene}", self.link(project))
    }
}

/// A change that landed.
pub(super) struct Change {
    pub(super) id: Uuid,
    pub(super) done: Entities,
}

impl Change {
    pub(super) fn rev(&self, id: Uuid) -> i64 {
        let mut entities = self.done.entities.iter();
        entities
            .find(|entity| entity.id == id)
            .map_or(0, |entity| entity.rev)
    }

    /// The last line of every write.
    pub(super) fn receipt(&self, link: &str) -> String {
        format!("change={} (undo takes it back)\n{link}", self.id)
    }
}

/// Refuses what belongs to a `private` workspace. Nobody knows where an agent runs, so it counts as outside.
async fn stay(app: &App, project: Option<Uuid>, ids: BTreeSet<Uuid>) -> Result<(), ApiError> {
    let mut db = app.db.reader.acquire().await?;
    let private = crate::policy::private_among(&mut db, project, ids).await?;
    Ok(allow(&Parcel {
        private,
        ..Parcel::default()
    })?)
}

/// Whether an agent, which is an outside model, may see this.
pub(super) fn allow(parcel: &Parcel) -> Result<(), Refusal> {
    policy::allow(&Destination::Outside("an agent".to_owned()), parcel)
}

pub(super) fn create(id: Uuid, project: Uuid, data: &Data) -> Result<Op, Refusal> {
    Ok(Op::Create {
        kind: data.kind(),
        id,
        project_id: Some(project),
        data: data.to_fields()?,
    })
}

/// Collects the fields of a patch, leaving out the ones the agent left out.
#[derive(Default)]
pub(super) struct Patch(Fields);

impl Patch {
    pub(super) fn set(mut self, field: &str, value: impl Serialize) -> Result<Self, Refusal> {
        let value = serde_json::to_value(value)
            .map_err(|error| Refusal::invalid(format!("ALM can't store {field}: {error}.")))?;
        if !value.is_null() {
            self.0.insert(field.to_owned(), value);
        }
        Ok(self)
    }

    /// Text in a field that may be empty, where an empty string clears it.
    pub(super) fn set_or_clear(mut self, field: &str, text: Option<String>) -> Self {
        if let Some(text) = text {
            let value = if text.is_empty() {
                Value::Null
            } else {
                Value::String(text)
            };
            self.0.insert(field.to_owned(), value);
        }
        self
    }

    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(super) fn op(self, id: Uuid, base_rev: i64) -> Op {
        Op::Patch {
            id,
            base_rev,
            patch: self.0,
        }
    }
}

/// Says what went wrong and what to do next, in words an agent can act on.
pub(super) fn explain(error: &ApiError) -> String {
    match error {
        ApiError::Conflict(body) => explain_conflict(body),
        ApiError::Refused(refusal) | ApiError::NotNow(refusal) => {
            refusal.message.clone().into_owned()
        }
        ApiError::NotFound => "ALM doesn't have that.".to_owned(),
        ApiError::Forbidden(message) => (*message).to_owned(),
        ApiError::Offset(_)
        | ApiError::LeaseLost
        | ApiError::TooLate
        | ApiError::UnknownTool(_)
        | ApiError::Unanswered(_)
        | ApiError::Unauthorized
        | ApiError::OtherEpoch
        | ApiError::Stopping
        | ApiError::Damaged => error.to_string(),
        ApiError::Database(_) | ApiError::File(_) => {
            let class = diagnostics::class(error);
            tracing::error!(%error, error_class = class, "an agent's request failed");
            "Something broke on the ALM server. Try again in a moment.".to_owned()
        }
    }
}

fn explain_conflict(body: &ConflictBody) -> String {
    let mut text = "Nothing changed, because somebody edited this after you read it.\n".to_owned();
    for conflict in &body.conflicts {
        let now = body.entities.iter().find(|entity| entity.id == conflict.id);
        let (kind, rev) = now.map_or(("item", 0), |now| (now.kind.name(), now.rev));
        if conflict.field == "sceneId" && conflict.yours.is_null() {
            text.line(format_args!(
                "{kind}={} rev={rev} is in a scene you deleted. Move it or delete it too.",
                conflict.id
            ));
            continue;
        }
        text.line(format_args!(
            "{kind}={} rev={rev}: `{}` is now {}, and you sent {}.",
            conflict.id, conflict.field, conflict.theirs, conflict.yours
        ));
    }
    text.push_str("Keep their words unless yours still fit, then send it again with the new rev.");
    text
}

/// Text built from pieces and whole lines.
pub(super) trait Page {
    fn add(&mut self, piece: fmt::Arguments<'_>);
    fn line(&mut self, line: fmt::Arguments<'_>);
}

impl Page for String {
    fn add(&mut self, piece: fmt::Arguments<'_>) {
        self.push_str(&piece.to_string());
    }

    fn line(&mut self, line: fmt::Arguments<'_>) {
        self.add(line);
        self.push('\n');
    }
}

/// `text`, cut short to fit a summary.
pub(super) fn clip(text: &str, most: usize) -> String {
    let text = text.replace('\n', " / ");
    if text.chars().count() <= most {
        return text;
    }
    let short: String = text.chars().take(most).collect();
    format!("{}…", short.trim_end())
}
