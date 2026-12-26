//! What is in the database after a step, read past the server.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde_json::Value;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, SqliteConnection};
use uuid::Uuid;

use crate::meters::{Call, Meter};

/// Only a job that costs money has one.
#[derive(Debug, Clone)]
pub struct Paid {
    pub state: String,
    pub approval: Uuid,
    pub shot: Uuid,
    pub quote: u64,
    pub reserved: u64,
    pub charged: u64,
    pub provider_job: Option<String>,
    pub stops: bool,
}

#[derive(Debug, Clone)]
pub struct Job {
    pub id: Uuid,
    pub rev: i64,
    pub kind: String,
    pub status: String,
    pub attempt: u64,
    /// What it was asked for, as it is stored.
    pub input: String,
    pub paid: Option<Paid>,
}

impl Job {
    pub fn is_going(&self) -> bool {
        matches!(self.status.as_str(), "queued" | "running")
    }

    pub fn state(&self) -> &str {
        self.paid.as_ref().map_or("", |paid| &paid.state)
    }

    /// Nobody knows what it cost, and all that it may have cost is set aside.
    pub fn is_held_back(&self) -> bool {
        let mut paid = self.paid.iter();
        !self.is_going() && paid.all(|paid| paid.state == "unknown" && paid.reserved == paid.quote)
    }
}

#[derive(Debug, Clone)]
pub struct Approval {
    pub id: Uuid,
    pub status: String,
    pub cap: u64,
    pub reserved: u64,
    pub spent: u64,
}

#[derive(Debug, Clone)]
pub struct Recovery {
    pub backup: String,
    pub salvaged: i64,
    pub quarantine: String,
}

#[derive(Debug, Clone, Default)]
pub struct Look {
    pub seq: i64,
    pub epoch: i64,
    /// The last one, whether it was acknowledged or not.
    pub recovery: Option<Recovery>,
    pub is_frozen: bool,
    pub changes: BTreeSet<Uuid>,
    /// Each line, with its revision.
    pub lines: BTreeMap<Uuid, (i64, String)>,
    /// The oldest first.
    pub jobs: Vec<Job>,
    pub approvals: Vec<Approval>,
    /// Who holds a job.
    pub leases: BTreeMap<Uuid, Uuid>,
    /// Free jobs that came to an end more than once.
    pub ended_twice: Vec<String>,
    /// The provider that is paid by use.
    pub meter: Meter,
}

/// Opens it only to read.
pub async fn open(file: &Path) -> Result<SqliteConnection, sqlx::Error> {
    let options = SqliteConnectOptions::new().filename(file).read_only(true);
    options.connect().await
}

/// Everything that can be edited, with its history, and who holds which job.
pub async fn everything(db: &mut SqliteConnection) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar(
        "select 'entity ' || json_array(id, kind, project_id, rev, seq, data, deleted, updated_at, updated_by,
                    seen_at) from entities
         union all select 'change ' || json_array(seq, id, label, author, hex(request), at, is_look, turn, wrote)
             from changes
         union all select 'revision ' || json_array(entity_id, rev, seq, data, deleted) from revisions
         union all select 'lease ' || json_array(job_id, lease, worker, expires_at) from job_leases
         order by 1",
    )
    .fetch_all(db)
    .await
}

impl Look {
    pub fn job(&self, id: Uuid) -> Option<&Job> {
        self.jobs.iter().find(|job| job.id == id)
    }

    pub fn paid(&self) -> impl Iterator<Item = (&Job, &Paid)> {
        let jobs = self.jobs.iter();
        jobs.filter_map(|job| Some((job, job.paid.as_ref()?)))
    }

    pub fn is_stopped(&self) -> bool {
        self.paid().any(|(_, paid)| paid.stops)
    }

    pub fn has_unknown(&self, shot: Uuid) -> bool {
        let mut paid = self.paid();
        paid.any(|(_, paid)| paid.shot == shot && paid.state == "unknown")
    }

    pub async fn read(db: &mut SqliteConnection) -> Result<Self, sqlx::Error> {
        let mut look = Self {
            seq: sqlx::query_scalar("select coalesce(max(seq), 0) from changes")
                .fetch_one(&mut *db)
                .await?,
            ..Self::default()
        };
        let changes: Vec<String> = sqlx::query_scalar("select id from changes")
            .fetch_all(&mut *db)
            .await?;
        look.changes = changes.iter().map(|id| uuid(id)).collect();
        let last: Option<(i64, String, i64, String)> = sqlx::query_as(
            "select epoch, backup, salvaged, quarantine from recoveries order by epoch desc limit 1",
        )
        .fetch_optional(&mut *db)
        .await?;
        if let Some((epoch, backup, salvaged, quarantine)) = last {
            look.epoch = epoch;
            look.recovery = Some(Recovery {
                backup,
                salvaged,
                quarantine,
            });
        }
        look.is_frozen = sqlx::query_scalar(
            "select exists (select 1 from recoveries where acknowledged_at is null)",
        )
        .fetch_one(&mut *db)
        .await?;
        look.read_entities(db).await?;
        look.read_meter(db).await?;
        let leases: Vec<(String, String)> = sqlx::query_as("select job_id, lease from job_leases")
            .fetch_all(&mut *db)
            .await?;
        look.leases = leases
            .iter()
            .map(|(job, lease)| (uuid(job), uuid(lease)))
            .collect();
        look.ended_twice = sqlx::query_scalar(
            "select entity_id from (
                 select entity_id, revisions.data ->> 'status' as now,
                     lag(revisions.data ->> 'status') over (partition by entity_id order by revisions.rev) as was
                 from revisions join entities on id = entity_id
                 where kind = 'job' and entities.data -> 'paid' is null)
             where now in ('succeeded', 'failed', 'cancelled')
             group by entity_id having count(*) > 1",
        )
        .fetch_all(db)
        .await?;
        Ok(look)
    }

    async fn read_meter(&mut self, db: &mut SqliteConnection) -> Result<(), sqlx::Error> {
        let cap: Option<i64> = sqlx::query_scalar("select cap from provider_caps")
            .fetch_optional(&mut *db)
            .await?;
        self.meter.cap = cap.map(|cap| cap.try_into().unwrap_or_default());
        let calls: Vec<(String, String, i64, String, Option<i64>)> =
            sqlx::query_as("select id, month, estimate, state, charged from metered_charges")
                .fetch_all(db)
                .await?;
        for (id, month, most, state, charged) in calls {
            let call = Call {
                month,
                most: most.try_into().unwrap_or_default(),
                state,
                charged: charged.map(|charged| charged.try_into().unwrap_or_default()),
            };
            self.meter.calls.insert(uuid(&id), call);
        }
        Ok(())
    }

    async fn read_entities(&mut self, db: &mut SqliteConnection) -> Result<(), sqlx::Error> {
        let rows: Vec<(String, String, i64, Value)> = sqlx::query_as(
            "select id, kind, rev, data from entities
             where kind in ('beat', 'job', 'approval') order by id",
        )
        .fetch_all(db)
        .await?;
        for (id, kind, rev, data) in rows {
            let id = uuid(&id);
            match kind.as_str() {
                "beat" => {
                    self.lines.insert(id, (rev, text(&data["line"])));
                }
                "job" => self.jobs.push(job(id, rev, &data)),
                _ => self.approvals.push(Approval {
                    id,
                    status: text(&data["status"]),
                    cap: number(&data["capCenticredits"]),
                    reserved: number(&data["reservedCenticredits"]),
                    spent: number(&data["spentCenticredits"]),
                }),
            }
        }
        Ok(())
    }
}

fn job(id: Uuid, rev: i64, data: &Value) -> Job {
    let paid = &data["paid"];
    let paid = paid.is_object().then(|| Paid {
        state: text(&paid["state"]),
        approval: uuid(&text(&paid["approvalId"])),
        shot: uuid(&text(&data["input"]["shotId"])),
        quote: number(&paid["quoteCenticredits"]),
        reserved: number(&paid["reservedCenticredits"]),
        charged: number(&paid["chargedCenticredits"]),
        provider_job: paid["providerJobId"].as_str().map(str::to_owned),
        stops: paid["stoppedProvider"] == true,
    });
    Job {
        id,
        rev,
        kind: text(&data["type"]),
        status: text(&data["status"]),
        attempt: number(&data["attempt"]),
        input: data["input"].to_string(),
        paid,
    }
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

fn number(value: &Value) -> u64 {
    value.as_u64().unwrap_or_default()
}

pub fn uuid(text: &str) -> Uuid {
    text.parse().unwrap_or_default()
}
