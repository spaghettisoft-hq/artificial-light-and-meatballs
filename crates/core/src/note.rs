use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use uuid::Uuid;

use crate::Refusal;
use crate::data::{Area, Kind, Refs};

/// Something the director, a guest, an agent or the panel said about the film.
#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub body: String,
    pub state: NoteState,
    pub target: NoteTarget,
    pub source: NoteSource,
    pub seat: Option<String>,
    pub severity: Option<Severity>,
    pub reply: Option<String>,
    pub result_change_id: Option<Uuid>,
    pub dismissed_why: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NoteState {
    Draft,
    Queued,
    Sent,
    Working,
    Done,
    Seen,
    Failed,
    Superseded,
}

impl NoteState {
    /// The only place that says which state may follow which.
    pub const fn may_become(self, next: Self) -> bool {
        matches!(
            (self, next),
            (Self::Draft, Self::Queued)
                | (Self::Queued | Self::Failed | Self::Done, Self::Sent)
                | (Self::Sent, Self::Working)
                | (Self::Working, Self::Done | Self::Failed)
                | (Self::Done, Self::Seen)
                | (
                    Self::Draft | Self::Queued | Self::Sent | Self::Working,
                    Self::Superseded
                )
        )
    }

    /// Whether somebody working on the note may take it there in one change, passing through
    /// `sent` and `working` on the way.
    fn may_reach(self, goal: Self) -> bool {
        let by_working = matches!(goal, Self::Working | Self::Done | Self::Failed)
            && (self.may_become(Self::Sent) || self.may_become(Self::Working));
        self.may_become(goal) || by_working
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Queued => "queued",
            Self::Sent => "sent",
            Self::Working => "working",
            Self::Done => "done",
            Self::Seen => "seen",
            Self::Failed => "failed",
            Self::Superseded => "superseded",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NoteSource {
    Owner,
    Guest,
    Agent,
    Panel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    High,
    Medium,
    Low,
}

#[skip_serializing_none]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteTarget {
    pub cut_id: Option<Uuid>,
    pub start: Option<u32>,
    pub end: Option<u32>,
    pub scene_id: Option<Uuid>,
    pub beat_id: Option<Uuid>,
    pub shot_id: Option<Uuid>,
    pub region: Option<Area>,
}

impl Note {
    pub(crate) fn check(&self) -> Result<(), Refusal> {
        self.target.region.map_or(Ok(()), Area::check)
    }

    pub(crate) fn refs(&self, refs: &mut Refs) {
        refs.add(Kind::Cut, self.target.cut_id);
        refs.add(Kind::Scene, self.target.scene_id);
        refs.add(Kind::Beat, self.target.beat_id);
        refs.add(Kind::Shot, self.target.shot_id);
    }

    /// Panel findings wait for the director. Everyone else may queue a note at once.
    pub(crate) fn check_new(&self) -> Result<(), Refusal> {
        match (self.source, self.state) {
            (_, NoteState::Draft) => Ok(()),
            (NoteSource::Owner | NoteSource::Guest | NoteSource::Agent, NoteState::Queued) => {
                Ok(())
            }
            (NoteSource::Panel, _) => Err(Refusal::new(
                "note_state",
                "A panel finding starts as a draft.",
            )),
            _ => Err(Refusal::new(
                "note_state",
                "A new note starts as a draft or queued.",
            )),
        }
    }

    pub(crate) fn check_step(&self, after: &Self) -> Result<(), Refusal> {
        let (from, to) = (self.state, after.state);
        if from == to {
            return Ok(());
        }
        if !from.may_reach(to) {
            let message = format!("A {} note can't become {}.", from.name(), to.name());
            return Err(Refusal::new("note_state", message));
        }
        let unexplained = after
            .dismissed_why
            .as_deref()
            .is_none_or(|why| why.trim().is_empty());
        if after.source == NoteSource::Panel && to == NoteState::Superseded && unexplained {
            return Err(Refusal::new(
                "note_reason",
                "Say why you're dismissing this finding.",
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use NoteState::{Done, Draft, Failed, Queued, Seen, Sent, Superseded, Working};

    use super::*;

    #[test]
    fn a_worker_can_finish_a_note_from_wherever_it_is() {
        for from in [Queued, Sent, Working, Failed] {
            assert!(from.may_reach(Done) && (from == Working || from.may_reach(Working)));
        }
        // Nobody works on a note the director hasn't sent, or one that is over.
        for from in [Draft, Seen, Superseded] {
            assert!(!from.may_reach(Working) && !from.may_reach(Done));
        }
    }

    #[test]
    fn only_the_listed_steps_are_legal() {
        let all = [Draft, Queued, Sent, Working, Done, Seen, Failed, Superseded];
        let legal = [
            (Draft, Queued),
            (Queued, Sent),
            (Sent, Working),
            (Working, Done),
            (Done, Seen),
            (Working, Failed),
            (Failed, Sent),
            (Done, Sent),
            (Draft, Superseded),
            (Queued, Superseded),
            (Sent, Superseded),
            (Working, Superseded),
        ];
        for from in all {
            for to in all {
                assert_eq!(
                    from.may_become(to),
                    legal.contains(&(from, to)),
                    "{from:?} to {to:?}"
                );
            }
        }
    }
}
