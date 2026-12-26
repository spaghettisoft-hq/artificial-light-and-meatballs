//! Money as clients see it. Every amount is in centicredits, where 100 make one credit.
//! `crate::spending` is the only code that changes it.

use std::ops::Not;

use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub provider: String,
    pub shot_ids: Vec<Uuid>,
    /// Lines to be spoken.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub beat_ids: Vec<Uuid>,
    /// The director allowed this elsewhere, for any shot or line, and it was recorded on the server.
    #[serde(default, skip_serializing_if = "Not::not")]
    pub standing: bool,
    pub cap_centicredits: u64,
    pub basis: String,
    pub status: ApprovalStatus,
    #[serde(with = "time::serde::rfc3339")]
    pub expires_at: OffsetDateTime,
    pub reserved_centicredits: u64,
    pub spent_centicredits: u64,
    pub reason: String,
    /// What the director said when he decided it by voice, to Splicey.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<String>,
}

impl Approval {
    /// Credits under the cap that are neither spent nor set aside.
    pub const fn left(&self) -> u64 {
        self.cap_centicredits
            .saturating_sub(self.spent_centicredits)
            .saturating_sub(self.reserved_centicredits)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalStatus {
    Requested,
    Approved,
    Declined,
    Expired,
    Spent,
}

/// The money side of a paid job.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Paid {
    pub provider: String,
    pub model: String,
    pub approval_id: Option<Uuid>,
    pub quote_centicredits: u64,
    pub reserved_centicredits: u64,
    pub charged_centicredits: Option<u64>,
    pub provider_job_id: Option<String>,
    pub state: PaidState,
    /// This job cost more than its reservation, and nobody has let the provider go on since.
    #[serde(default, skip_serializing_if = "Not::not")]
    pub stopped_provider: bool,
    /// It wasn't sent, because a file it uses isn't the one it was priced with any more. Only another yes from the
    /// director may try it again.
    #[serde(default, skip_serializing_if = "Not::not")]
    pub reference_changed: bool,
    /// The provider's filter turned it down for what is in it. The same thing would be turned down again, so only
    /// another yes from the director may try that shot or line once more.
    pub moderation: Option<Moderation>,
}

/// What a provider's filter had against something, as the providers themselves call it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Moderation {
    Nsfw,
    ContentPolicy,
    /// Somebody else's character, brand or work.
    IpDetected,
    /// It was the filter, and the provider doesn't say more.
    SafetyFilter,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PaidState {
    /// Priced, and waiting for the director.
    Quoted,
    /// Allowed, and waiting for its turn.
    Approved,
    /// Its credits are set aside, and a worker may take it.
    Reserved,
    /// The provider may have it from here on, so it is never sent again.
    Submitted,
    Succeeded,
    Failed,
    Refunded,
    /// Nobody knows whether the provider charged. Only the director settles it.
    Unknown,
}
