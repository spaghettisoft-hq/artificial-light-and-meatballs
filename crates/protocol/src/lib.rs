//! What travels between the API, the web app and the worker. `docs/protocol.md` is the contract.

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};

use alm_core::data::Kind;
use alm_core::data::library::{Origin, Rights, Sha256Hex};
use alm_core::data::project::Workspace;
use alm_core::job::{JobType, Progress};
use alm_core::metered::{ChargeState, Outcome};
use alm_core::policy::Audience;
use alm_core::providers::Unit;
use alm_core::settings::{Settings, Usage, VendorModel};
use alm_core::spending::{Decision, QuoteItem, Step};
use alm_core::{Author, Fields};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entity {
    pub id: Uuid,
    pub kind: Kind,
    pub project_id: Option<Uuid>,
    pub rev: i64,
    pub data: Fields,
    pub deleted: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub updated_at: OffsetDateTime,
    pub updated_by: Author,
}

/// `POST /api/changes`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChangeRequest {
    pub id: Uuid,
    pub label: String,
    pub ops: Vec<Op>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Op {
    Create {
        kind: Kind,
        id: Uuid,
        project_id: Option<Uuid>,
        data: Fields,
    },
    Patch {
        id: Uuid,
        base_rev: i64,
        patch: Fields,
    },
    Delete {
        id: Uuid,
        base_rev: i64,
    },
}

impl Op {
    pub const fn id(&self) -> Uuid {
        match self {
            Self::Create { id, .. } | Self::Patch { id, .. } | Self::Delete { id, .. } => *id,
        }
    }
}

/// `POST /api/changes/{id}/revert`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RevertRequest {
    pub id: Uuid,
}

/// `POST /api/jobs/{id}/undo`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UndoRequest {
    pub id: Uuid,
    /// What the page did for Splicey in this turn, as the director.
    #[serde(default)]
    pub change_ids: BTreeSet<Uuid>,
}

/// The answer to a change and a new job.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entities {
    pub seq: i64,
    pub entities: Vec<Entity>,
}

/// `GET /api/sync`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Synced {
    pub seq: i64,
    /// How often the studio came back from a backup. With another one, what a client has may be newer.
    pub epoch: i64,
    /// Only until the director has acknowledged it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery: Option<Recovery>,
    pub entities: Vec<Entity>,
}

/// The studio came back from a backup, and money is frozen until the director acknowledges it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    pub epoch: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub at: OffsetDateTime,
    /// The file it came back from.
    pub backup: String,
    #[serde(with = "time::serde::rfc3339")]
    pub backup_at: OffsetDateTime,
    /// How many later changes could still be read in the damaged file.
    pub salvaged: i64,
    /// The folder with the damaged file.
    pub quarantine: String,
}

/// `GET /api/recovery`, and the answer to acknowledging one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Recovered {
    pub epoch: i64,
    pub recovery: Option<Recovery>,
}

/// `POST /api/recovery/acknowledge`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcknowledgeRequest {
    /// The one the director saw. A later one still has to be acknowledged.
    pub epoch: i64,
}

/// The body of a 409 from a change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConflictBody {
    pub conflicts: Vec<Conflict>,
    pub entities: Vec<Entity>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Conflict {
    pub id: Uuid,
    pub field: String,
    pub base: Value,
    pub theirs: Value,
    pub yours: Value,
}

/// The body of every other refusal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorBody {
    pub error: ErrorDetail,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorDetail {
    pub code: String,
    pub message: String,
}

/// The data of a `change` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEvent {
    pub seq: i64,
    pub change_id: Uuid,
    pub label: String,
    pub author: Author,
    pub entities: Vec<Entity>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub seq: i64,
    pub change_id: Uuid,
    pub label: String,
    pub author: Author,
    #[serde(with = "time::serde::rfc3339")]
    pub at: OffsetDateTime,
    /// `None` when it did not exist or was deleted.
    pub before: Option<Fields>,
    pub after: Option<Fields>,
}

/// `POST /api/uploads`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadRequest {
    pub sha256: Sha256Hex,
    pub bytes: u64,
    pub name: String,
    pub mime: String,
    pub project_id: Option<Uuid>,
    pub silent_only: Option<bool>,
    pub rights: Option<Rights>,
    pub origin: Option<Origin>,
    pub workspace: Workspace,
    /// The asset this file was made from. The bytes are stored, but no new asset appears.
    pub derived_from: Option<Uuid>,
    /// What a render shows, plays and is about: files, scenes, lines and characters.
    pub made_from: Option<Vec<Uuid>>,
}

/// The answer to every upload call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum UploadState {
    Started { upload_id: Uuid, offset: u64 },
    Partial { offset: u64 },
    Asset { asset_id: Uuid },
    Derived { sha256: Sha256Hex },
}

/// `POST /api/jobs`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JobRequest {
    pub id: Uuid,
    pub r#type: JobType,
    pub project_id: Option<Uuid>,
    pub input: Fields,
}

/// `POST /api/worker/claim`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClaimRequest {
    pub worker: String,
    /// A newer worker may ask for types that this release doesn't know. It gets the others.
    #[serde(deserialize_with = "known_types")]
    pub types: Vec<JobType>,
}

fn known_types<'de, D: Deserializer<'de>>(types: D) -> Result<Vec<JobType>, D::Error> {
    let types = Vec::<String>::deserialize(types)?;
    let is_asked = |known: &JobType| types.iter().any(|asked| asked == known.name());
    Ok(JobType::ALL.iter().copied().filter(is_asked).collect())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Claim {
    pub lease: Uuid,
    pub job: Entity,
    /// Nothing in this job may leave the machine.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local: Option<Local>,
}

/// What a worker is held to in a job that stays on this machine: it asks no model and no provider outside.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Local {
    /// Who does everything that a model is needed for, by the registry's id. Without one, nobody may be asked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
}

/// `POST /api/worker/jobs/{id}/said`: all of Splicey's answer so far.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SaidRequest {
    pub lease: Uuid,
    pub reply: String,
    /// What he is at while he says nothing.
    pub doing: Option<String>,
}

/// The `said` event. The next one stands for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Said {
    pub job_id: Uuid,
    pub reply: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doing: Option<String>,
}

/// `POST /api/worker/jobs/{id}/ask`: something that only the page of the director's can do, as the director.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AskRequest {
    pub lease: Uuid,
    pub id: Uuid,
    pub ask: Fields,
}

/// What the page answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Answered {
    pub answer: Fields,
}

/// The `ask` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AskEvent {
    pub id: Uuid,
    pub job_id: Uuid,
    pub page: String,
    pub ask: Fields,
}

/// `POST /api/asks/{id}/take`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TakeRequest {
    pub page: String,
}

/// `POST /api/asks/{id}/answer`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AnswerRequest {
    pub page: String,
    pub answer: Fields,
    /// What the director said that this was done on.
    pub words: String,
}

/// `POST /api/worker/jobs/{id}/pictures`: which of these may go out with this job.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PicturesRequest {
    pub lease: Uuid,
    pub asset_ids: Vec<Uuid>,
}

/// The ones that may, in the order they were asked about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pictures {
    pub asset_ids: Vec<Uuid>,
}

/// `POST /api/worker/jobs/{id}`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JobReport {
    pub lease: Uuid,
    pub status: ReportStatus,
    pub progress: Option<Progress>,
    pub result: Option<Fields>,
    pub error: Option<String>,
    /// For `later`: when it is worth another try. `error` says what it waits for.
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub until: Option<OffsetDateTime>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReportStatus {
    Running,
    Succeeded,
    Failed,
    Later,
}

/// `POST /api/worker/jobs/{id}/paid`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PaidReport {
    pub lease: Uuid,
    pub step: Step,
}

/// `POST /api/quotes`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuoteRequest {
    pub id: Uuid,
    pub project_id: Uuid,
    pub items: Vec<QuoteItem>,
}

/// `POST /api/approvals`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApprovalRequest {
    pub id: Uuid,
    /// A finished quote. Its shots and provider become the approval's.
    pub quote_id: Uuid,
    pub cap_centicredits: u64,
    pub reason: String,
    pub basis: Option<String>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub expires_at: Option<OffsetDateTime>,
}

/// `POST /api/approvals/{id}/jobs`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoreJobs {
    pub quote_id: Uuid,
}

/// `POST /api/approvals/{id}/decide`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DecideRequest {
    pub decision: Decision,
    pub cap_centicredits: Option<u64>,
    /// What he said, when he said it to Splicey and didn't press it himself.
    pub words: Option<String>,
}

/// `POST /api/jobs/{id}/settle`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettleRequest {
    pub charged_centicredits: u64,
}

/// What a provider that is paid by use may spend in a month, and what it has. Amounts are hundredths of `unit`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCap {
    pub provider: String,
    pub unit: Unit,
    /// Such as `2026-12`, in UTC.
    pub month: String,
    /// `null` until the director sets one. Then nothing may be spent.
    pub cap_hundredths: Option<u64>,
    pub spent_hundredths: u64,
    pub reserved_hundredths: u64,
    pub remaining_hundredths: u64,
}

/// `GET /api/providers/caps`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderCaps {
    pub caps: Vec<ProviderCap>,
}

/// `PUT /api/providers/{provider}/cap`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CapRequest {
    /// `null` takes the cap away. It has to be there, so that a typo doesn't.
    #[serde(deserialize_with = "Option::deserialize")]
    pub cap_hundredths: Option<u64>,
}

/// `POST /api/providers/{provider}/metered/reserve`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReserveRequest {
    /// The same for one call each time its job runs, and never for another call.
    pub charge_id: Uuid,
    /// Which try of its job this is, counted from 1.
    pub attempt: u32,
    /// The most that the call can cost, rounded up.
    pub estimate_hundredths: u64,
}

/// `POST /api/providers/{provider}/metered/settle`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeteredSettle {
    pub charge_id: Uuid,
    /// The one that `reserve` said yes to.
    pub attempt: u32,
    #[serde(flatten)]
    pub outcome: Outcome,
}

/// A call to a metered provider, and where that leaves the month it belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeteredCharge {
    pub charge_id: Uuid,
    pub state: ChargeState,
    pub estimate_hundredths: u64,
    pub charged_hundredths: Option<u64>,
    pub cap: ProviderCap,
}

/// `GET /api/secrets`. It says which keys are there, and never what they are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecretsStatus {
    /// `keychain`, or `file` where the system has none.
    pub storage: String,
    /// Whether there is a key, for every slot in the registry.
    pub connected: BTreeMap<String, bool>,
}

/// `POST /api/exports/check`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportCheck {
    pub cut_id: Uuid,
    pub audience: Audience,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportProblems {
    pub problems: Vec<ExportProblem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportProblem {
    pub code: String,
    pub message: String,
    pub kind: Kind,
    pub id: Option<Uuid>,
}

/// `GET /api/search`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchResults {
    pub results: Vec<SearchResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub id: Uuid,
    pub kind: Kind,
    pub project_id: Option<Uuid>,
    /// Its name, or who speaks a line.
    pub title: String,
    /// The words around the match.
    pub text: String,
}

/// `GET /api/settings`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Studio {
    pub settings: Settings,
    /// What the worker last said about each model it can ask.
    pub models: Vec<VendorModel>,
    pub chatgpt: Option<Usage>,
    /// How much of each subscription is used, by the provider's id.
    pub allowances: BTreeMap<String, Usage>,
}

/// `GET /api/health`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Health {
    pub ok: bool,
    pub revision: String,
}
