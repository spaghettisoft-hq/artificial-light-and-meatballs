//! Fields from a newer release. After a rollback the database holds some that this release doesn't
//! know, on an entity or deep inside one. They stay where they are, and nobody here can change them.
//!
//! A type leaves out what it doesn't know. So whatever was there, and isn't in what the type writes
//! back, is unknown.

use std::cmp::Reverse;
use std::collections::HashMap;

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::{Fields, Refusal};

/// A field that this release doesn't know.
#[derive(Debug, Clone, PartialEq)]
struct Unknown<'a> {
    /// A JSON pointer, such as `/mix/tracks/0/clips/2/sceneId`.
    at: String,
    value: &'a Value,
}

impl Unknown<'_> {
    fn name(&self) -> &str {
        self.at.rsplit('/').next().unwrap_or_default()
    }

    /// Where it is, whichever thing in a list it is on.
    fn place(&self) -> Vec<&str> {
        let is_index = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());
        let parts = self.at.split('/');
        parts
            .map(|part| if is_index(part) { "" } else { part })
            .collect()
    }
}

/// Reads what a client sent, and refuses a field that `T` doesn't know.
pub fn read_strictly<T: DeserializeOwned + Serialize>(sent: &Value) -> Result<T, String> {
    let read = |value: Value| serde_json::from_value::<T>(value);
    let typed = read(sent.clone()).map_err(|error| error.to_string())?;
    let written = |typed: &T| serde_json::to_value(typed).map_err(|error| error.to_string());
    let known = written(&typed)?;
    let again = |value: Value| written(&read(value).ok()?).ok();
    match find_unread(sent, &known, again) {
        Some(found) => Err(format!("unknown field `{}`", found.name())),
        None => Ok(typed),
    }
}

/// Checks what an edit does to fields this release doesn't know. It may send back what is stored, and
/// change none of it: nobody here can tell whether a new value is right. What it left out is put back,
/// because whoever sent it may not know the field either. `read` gives fields as this release writes
/// them.
pub(crate) fn check_edit(
    stored: Option<&Fields>,
    edited: &mut Fields,
    read: impl Fn(Fields) -> Option<Fields>,
) -> Result<(), Refusal> {
    let mut reader = Reader {
        read,
        reads: HashMap::new(),
    };
    let mut stored = stored.cloned().unwrap_or_default();
    let known_before = reader.drop_empty(&mut stored).unwrap_or_default();
    let is_cleared =
        |name: &&String| !known_before.contains_key(*name) && !edited.contains_key(*name);
    if let Some(cleared) = stored.keys().find(is_cleared) {
        return Err(fixed(cleared));
    }
    let Some(known) = reader.drop_empty(edited) else {
        return Ok(());
    };
    keep_fields(Some((&stored, &known_before)), edited, &known).map_err(Refusal::from)
}

/// Reads one kind of thing, and remembers where it found a field that it knows.
struct Reader<F> {
    read: F,
    /// By the place, and the type of what it is on. A cut may have hundreds of clips.
    reads: HashMap<(Vec<String>, Option<String>), bool>,
}

impl<F: Fn(Fields) -> Option<Fields>> Reader<F> {
    /// Leaves out fields that this release knows and that say nothing, as it does when it stores them.
    /// What is left and isn't in the answer is unknown.
    fn drop_empty(&mut self, fields: &mut Fields) -> Option<Fields> {
        let known = (self.read)(fields.clone())?;
        let whole = Value::Object(fields.clone());
        let mut empty = Vec::new();
        for field in unknown(fields, &known) {
            if self.is_read(&whole, &field) {
                empty.push(field.at);
            }
        }
        let mut left = whole;
        for at in empty {
            let (thing, name) = at.rsplit_once('/')?;
            left.pointer_mut(thing)?.as_object_mut()?.remove(name);
        }
        if let Value::Object(left) = left {
            *fields = left;
        }
        Some(known)
    }

    fn is_read(&mut self, whole: &Value, field: &Unknown<'_>) -> bool {
        let thing = field.at.rsplit_once('/').map(|(thing, _)| thing);
        let thing = thing.and_then(|thing| whole.pointer(thing));
        let r#type = thing.and_then(|thing| thing.get("type")?.as_str());
        let place = field.place().into_iter().map(str::to_owned).collect();
        let read = &self.read;
        *self
            .reads
            .entry((place, r#type.map(str::to_owned)))
            .or_insert_with(|| {
                is_read(whole, field, &|value| match value {
                    Value::Object(fields) => read(fields).map(Value::Object),
                    Value::Null
                    | Value::Bool(_)
                    | Value::Number(_)
                    | Value::String(_)
                    | Value::Array(_) => None,
                })
            })
    }
}

/// Whether two versions of something say the same in fields this release doesn't know. Each comes with
/// how this release writes it.
pub(crate) fn is_same(one: (&Fields, &Fields), other: (&Fields, &Fields)) -> bool {
    unknown(one.0, one.1) == unknown(other.0, other.1)
}

/// Puts what `stored` has and this release doesn't know into the fields that replace it. `known` is
/// `stored` as this release writes it.
pub(crate) fn keep(stored: &Fields, known: &Fields, new: &mut Fields) {
    let written = new.clone();
    // What this release wrote has no unknown field that could be wrong.
    let _nothing_wrong = keep_fields(Some((stored, known)), new, &written);
}

/// What is wrong with a field that somebody sent.
#[derive(Debug)]
enum Wrong {
    /// The stored thing has it with another value.
    Changed(String),
    /// The stored thing doesn't have it, or there is no such thing yet.
    Unknown(String),
}

impl From<Wrong> for Refusal {
    fn from(wrong: Wrong) -> Self {
        match wrong {
            Wrong::Changed(name) => fixed(&name),
            Wrong::Unknown(name) => {
                Self::invalid(format!("ALM can't read that: unknown field `{name}`."))
            }
        }
    }
}

fn fixed(name: &str) -> Refusal {
    let why = format!("This version of ALM doesn't know `{name}`, so it can't change it.");
    Refusal::new("newer_field", why)
}

fn unknown<'a>(stored: &'a Fields, known: &Fields) -> Vec<Unknown<'a>> {
    let mut found = Vec::new();
    collect_fields(stored, known, "", &mut found);
    found
}

fn collect<'a>(stored: &'a Value, known: &Value, at: &str, found: &mut Vec<Unknown<'a>>) {
    match (stored, known) {
        (Value::Object(stored), Value::Object(known)) => collect_fields(stored, known, at, found),
        (Value::Array(stored), Value::Array(known)) if stored.len() == known.len() => {
            for (index, (stored, known)) in stored.iter().zip(known).enumerate() {
                collect(stored, known, &format!("{at}/{index}"), found);
            }
        }
        _ => {}
    }
}

fn collect_fields<'a>(stored: &'a Fields, known: &Fields, at: &str, found: &mut Vec<Unknown<'a>>) {
    for (name, value) in stored {
        let at = format!("{at}/{}", name.replace('~', "~0").replace('/', "~1"));
        match known.get(name) {
            Some(known) => collect(value, known, &at, found),
            None => found.push(Unknown { at, value }),
        }
    }
}

/// The first field in `sent` that nothing reads.
fn find_unread<'a>(
    sent: &'a Value,
    known: &Value,
    again: impl Fn(Value) -> Option<Value>,
) -> Option<Unknown<'a>> {
    let mut found = Vec::new();
    collect(sent, known, "", &mut found);
    found
        .into_iter()
        .find(|field| !is_read(sent, field, &again))
}

/// A type also leaves out a field it knows when that says nothing, such as `null` or `hold: false`.
/// Nonsense in its place shows whether anybody reads it.
fn is_read(sent: &Value, field: &Unknown<'_>, again: &impl Fn(Value) -> Option<Value>) -> bool {
    let mut sent = sent.clone();
    let Some(value) = sent.pointer_mut(&field.at) else {
        return false;
    };
    *value = json!({ "?": { "?": [] } });
    again(sent).is_none_or(|known| known.pointer(&field.at).is_some())
}

type Kept = Result<(), Wrong>;

/// Something stored, and how this release writes it.
type Was<'a, T> = Option<(&'a T, &'a T)>;

/// Completes `new` with what was on the same thing, and checks that it has no other unknown field.
/// `known` is `new` as this release writes it.
fn keep_fields(was: Was<'_, Fields>, new: &mut Fields, known: &Fields) -> Kept {
    // Another type is another thing, and what was on the old one says nothing about it.
    let was = was.filter(|(stored, _)| stored.get("type") == new.get("type"));
    let has_none = was.is_none_or(|(stored, known)| unknown(stored, known).is_empty());
    // Nearly always there is nothing to keep, and lists take long to compare.
    if has_none && unknown(new, known).is_empty() {
        return Ok(());
    }
    let stored = |name: &str| {
        let (stored, known) = was?;
        stored.get(name).filter(|_| !known.contains_key(name))
    };
    for (name, value) in new.iter_mut() {
        if let Some(known) = known.get(name) {
            let was = was.and_then(|(stored, known)| stored.get(name).zip(known.get(name)));
            keep_value(was, value, known)?;
        } else {
            match stored(name) {
                // As it was, so that nothing looks like a change later.
                Some(stored) if is_equal(stored, value) => value.clone_from(stored),
                Some(_) => return Err(Wrong::Changed(name.clone())),
                None => return Err(Wrong::Unknown(name.clone())),
            }
        }
    }
    for (name, value) in was.into_iter().flat_map(|(stored, _)| stored) {
        if stored(name).is_some() && !new.contains_key(name) {
            new.insert(name.clone(), value.clone());
        }
    }
    Ok(())
}

fn keep_value(was: Was<'_, Value>, new: &mut Value, known: &Value) -> Kept {
    match (new, known) {
        (Value::Object(new), Value::Object(known)) => {
            let was = was.and_then(|(stored, known)| stored.as_object().zip(known.as_object()));
            keep_fields(was, new, known)
        }
        (Value::Array(new), Value::Array(known)) if new.len() == known.len() => {
            let was = was.and_then(|(stored, known)| stored.as_array().zip(known.as_array()));
            keep_list(was, new, known)
        }
        _ => Ok(()),
    }
}

fn keep_list(was: Was<'_, Vec<Value>>, new: &mut [Value], known: &[Value]) -> Kept {
    let was = was.filter(|(stored, known)| stored.len() == known.len());
    let (stored, written) = was.map_or((&[][..], &[][..]), |(stored, known)| (stored, known));
    let mut pairs = Pairs {
        stored,
        written,
        new,
        known,
        is_used: vec![false; stored.len()],
        found: vec![None; new.len()],
    };
    pairs.find();
    let found = pairs.found;
    for ((new, known), was) in new.iter_mut().zip(known).zip(found) {
        let was = was.and_then(|was| stored.get(was).zip(written.get(was)));
        keep_value(was, new, known)?;
    }
    Ok(())
}

/// What a thing in a list goes by for good. Clips on a track have only their file.
const IDS: [&str; 3] = ["id", "assetId", "beatId"];
/// What one goes by until somebody renames it.
const NAMES: [&str; 2] = ["name", "word"];

/// The first of these fields that a thing has.
fn called<'a>(thing: &'a Value, by: &[&'static str]) -> Option<(&'static str, &'a Value)> {
    by.iter().find_map(|name| Some((*name, thing.get(name)?)))
}

/// How many fields of `known` are the same in `other`.
fn alike(known: &Value, other: &Value) -> usize {
    let known = known.as_object().into_iter().flatten();
    known
        .filter(|(name, value)| other.get(name.as_str()) == Some(value))
        .count()
}

/// How many fields of `new` that this release doesn't know are the same on what was stored.
fn sent_back(new: &Value, known: &Value, stored: &Value) -> usize {
    let new = new.as_object().into_iter().flatten();
    let unknown = new.filter(|(name, _)| known.get(name.as_str()).is_none());
    let is_stored = |(name, value): &(&String, &Value)| {
        let stored = stored.get(name.as_str());
        stored.is_some_and(|stored| is_equal(stored, value))
    };
    unknown.filter(is_stored).count()
}

/// Whether two values say the same. A page writes 2.0 as 2.
fn is_equal(one: &Value, other: &Value) -> bool {
    match (one, other) {
        (Value::Number(a), Value::Number(b)) if a.is_f64() || b.is_f64() => {
            a.as_f64() == b.as_f64()
        }
        (Value::Array(one), Value::Array(other)) => {
            let mut pairs = one.iter().zip(other);
            one.len() == other.len() && pairs.all(|(one, other)| is_equal(one, other))
        }
        (Value::Object(one), Value::Object(other)) => {
            let is_in = |(name, value)| other.get(name).is_some_and(|other| is_equal(value, other));
            one.len() == other.len() && one.iter().all(is_in)
        }
        _ => one == other,
    }
}

/// Finds out which things in a new list were in the old one.
struct Pairs<'a> {
    stored: &'a [Value],
    written: &'a [Value],
    new: &'a [Value],
    known: &'a [Value],
    is_used: Vec<bool>,
    found: Vec<Option<usize>>,
}

impl Pairs<'_> {
    fn find(&mut self) {
        // Both halves of a clip that was cut in two come from it, so these may share one.
        self.find_by(true, |was, new| {
            let id = called(new, &IDS);
            id.is_some() && called(was, &IDS) == id
        });
        self.find_by(false, |was, new| was == new);
        self.find_by(false, |was, new| {
            let name = called(new, &NAMES);
            name.is_some() && called(was, &NAMES) == name
        });
        self.find_by(false, |was, new| alike(new, was) > 0);
        // Without a name or anything alike it is the one in its place.
        if self.stored.len() == self.new.len() {
            self.find_by_place(false, |was, at| was == at);
        }
    }

    fn find_by(&mut self, has_id: bool, is_same: impl Fn(&Value, &Value) -> bool) {
        let (written, known) = (self.written, self.known);
        self.find_by_place(has_id, |was, at| {
            let pair = written.get(was).zip(known.get(at));
            pair.is_some_and(|(was, new)| is_same(was, new))
        });
    }

    fn find_by_place(&mut self, has_id: bool, is_same: impl Fn(usize, usize) -> bool) {
        for (at, new) in self.known.iter().enumerate() {
            if called(new, &IDS).is_some() == has_id {
                self.pair(at, |was| is_same(was, at));
            }
        }
    }

    /// Takes the likeliest of those that `may_be` it. What somebody sent back with it comes first,
    /// because two clips of one song can look the same without it.
    fn pair(&mut self, at: usize, may_be: impl Fn(usize) -> bool) {
        let (Some(new), Some(known)) = (self.new.get(at), self.known.get(at)) else {
            return;
        };
        let has_id = called(known, &IDS).is_some();
        if self.found.get(at) != Some(&None) || !known.is_object() {
            return;
        }
        let was = self.stored.iter().zip(self.written).zip(&self.is_used);
        let likeliest = was
            .enumerate()
            .filter(|(index, ((_, written), is_used))| {
                called(written, &IDS).is_some() == has_id
                    && (has_id || !**is_used)
                    && may_be(*index)
            })
            .max_by_key(|(index, ((stored, _), is_used))| {
                (
                    sent_back(new, known, stored),
                    alike(known, stored),
                    !**is_used,
                    *index == at,
                    Reverse(*index),
                )
            })
            .map(|(index, _)| index);
        if let Some(is_used) = likeliest.and_then(|was| self.is_used.get_mut(was)) {
            *is_used = true;
        }
        if let Some(found) = self.found.get_mut(at) {
            *found = likeliest;
        }
    }
}

#[cfg(test)]
mod tests;
