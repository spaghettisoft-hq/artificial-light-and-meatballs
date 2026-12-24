//! What the director has seen. A look is sent like an edit and travels like one, but it isn't one: it
//! never goes back, never conflicts and leaves who worked on the film last alone.

use std::collections::BTreeMap;

use alm_core::author::AuthorType;
use alm_core::data::Kind;
use alm_core::{Author, Fields, Refusal};
use alm_protocol::{Entities, Op};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

use crate::error::ApiError;
use crate::store::{self, NewChange, SEEN_AT, Write};

/// The films a change says the director saw, and up to when.
pub(crate) type Looks = BTreeMap<Uuid, OffsetDateTime>;

/// The looks in a change, or nothing when it is an edit.
pub(crate) fn looks_in(author: &Author, ops: &[Op]) -> Result<Option<Looks>, Refusal> {
    let is_look = |op: &Op| match op {
        Op::Create { data: fields, .. } | Op::Patch { patch: fields, .. } => {
            fields.contains_key(SEEN_AT)
        }
        Op::Delete { .. } => false,
    };
    if !ops.iter().any(is_look) {
        return Ok(None);
    }
    if author.r#type == AuthorType::Agent {
        let why = "Only the director can say that they have seen a film.";
        return Err(Refusal::new("owner_decides", why));
    }
    let mut looks = Looks::new();
    for op in ops {
        let Some((film, at)) = look(op) else {
            return Err(Refusal::invalid(
                "`seenAt` is a time, and goes in a patch and a change of its own.",
            ));
        };
        let newest = looks.entry(film).or_insert(at);
        *newest = at.max(*newest);
    }
    Ok(Some(looks))
}

fn look(op: &Op) -> Option<(Uuid, OffsetDateTime)> {
    let Op::Patch { id, patch, .. } = op else {
        return None;
    };
    let at = patch.get(SEEN_AT).filter(|_| patch.len() == 1)?;
    Some((*id, OffsetDateTime::parse(at.as_str()?, &Rfc3339).ok()?))
}

/// Keeps what is news. Two devices may send theirs in either order, and the film may be gone.
pub(crate) async fn record(
    mut write: Write<'_>,
    change: NewChange<'_>,
    mut looks: Looks,
) -> Result<Entities, ApiError> {
    let ids: Vec<Uuid> = looks.keys().copied().collect();
    let films = store::load(&mut write.tx, &ids).await?;
    let is_film = |id| films.get(id).is_some_and(|film| film.kind == Kind::Project);
    if !ids.iter().all(is_film) {
        return Err(Refusal::new("not_found", "ALM doesn't have that film.").into());
    }
    looks.retain(|id, at| {
        let film = films.get(id).filter(|film| !film.deleted);
        film.is_some_and(|film| seen_at(&film.data).is_none_or(|seen| seen < *at))
    });
    if looks.is_empty() {
        let seq = store::head(&mut write.tx).await?;
        let entities = films.into_values().collect();
        return Ok(Entities { seq, entities });
    }
    let seq = write.record_looks(change, &looks).await?;
    let films = store::load(&mut write.tx, &ids).await?;
    write.commit().await?;
    let entities = films.into_values().collect();
    Ok(Entities { seq, entities })
}

fn seen_at(film: &Fields) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(film.get(SEEN_AT)?.as_str()?, &Rfc3339).ok()
}
