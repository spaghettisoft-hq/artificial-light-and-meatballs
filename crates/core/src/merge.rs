//! Three-way merges of an entity's top-level fields.

use serde_json::Value;

use crate::Fields;

/// One field that two people changed. A missing value is `null`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FieldConflict {
    pub field: String,
    pub base: Value,
    pub theirs: Value,
    pub yours: Value,
}

/// The patched fields that somebody else changed since `base`. Writing what is already there is
/// not a conflict. With no base to compare, any difference is one.
pub fn conflicts(base: Option<&Fields>, theirs: &Fields, patch: &Fields) -> Vec<FieldConflict> {
    let fields = patch
        .keys()
        .filter(|field| get(theirs, field) != get(patch, field));
    changed(fields, base, theirs, patch)
}

/// Every field that somebody else changed since `base`, for an edit that replaces all of them with
/// `yours`. A field they cleared counts too.
pub fn drift(base: Option<&Fields>, theirs: &Fields, yours: &Fields) -> Vec<FieldConflict> {
    let cleared = base
        .into_iter()
        .flat_map(Fields::keys)
        .filter(|field| !theirs.contains_key(*field));
    changed(theirs.keys().chain(cleared), base, theirs, yours)
}

fn changed<'a>(
    fields: impl Iterator<Item = &'a String>,
    base: Option<&Fields>,
    theirs: &Fields,
    yours: &Fields,
) -> Vec<FieldConflict> {
    fields
        .filter(|field| base.is_none_or(|base| get(base, field) != get(theirs, field)))
        .map(|field| FieldConflict {
            field: field.clone(),
            base: base.map_or(Value::Null, |base| get(base, field)),
            theirs: get(theirs, field),
            yours: get(yours, field),
        })
        .collect()
}

/// Puts two people's versions of one value together, or nothing when they changed the same thing.
/// Things in a list go by their `id`, `name` or `word`, and plain words by themselves. The order is
/// theirs, with what is new in mine after its neighbor there.
pub fn both(base: &Value, mine: &Value, theirs: &Value) -> Option<Value> {
    if mine == theirs || mine == base {
        return Some(theirs.clone());
    }
    if theirs == base {
        return Some(mine.clone());
    }
    // A field that was empty, or that somebody emptied.
    let empty = [base, mine, theirs]
        .into_iter()
        .find_map(|value| match value {
            Value::Array(_) => Some(Value::Array(Vec::new())),
            Value::Object(_) => Some(Value::Object(Fields::new())),
            Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => None,
        })?;
    let filled = |value: &Value| {
        if value.is_null() {
            empty.clone()
        } else {
            value.clone()
        }
    };
    match (filled(base), filled(mine), filled(theirs)) {
        (Value::Object(base), Value::Object(mine), Value::Object(theirs)) => {
            both_fields(&base, &mine, &theirs).map(Value::Object)
        }
        (Value::Array(base), Value::Array(mine), Value::Array(theirs)) => {
            both_lists(&base, &mine, &theirs).map(Value::Array)
        }
        _ => None,
    }
}

fn both_fields(base: &Fields, mine: &Fields, theirs: &Fields) -> Option<Fields> {
    let mut merged = Fields::new();
    let more = mine.keys().filter(|field| !theirs.contains_key(*field));
    for field in theirs.keys().chain(more) {
        let value = both(&get(base, field), &get(mine, field), &get(theirs, field))?;
        if !value.is_null() {
            merged.insert(field.clone(), value);
        }
    }
    Some(merged)
}

fn both_lists(base: &[Value], mine: &[Value], theirs: &[Value]) -> Option<Vec<Value>> {
    let (base, mine, theirs) = (keyed(base)?, keyed(mine)?, keyed(theirs)?);
    let mut kept: Keyed = Vec::new();
    let is_new = |(key, _): &&(String, Value)| find(&theirs, key).is_none();
    for (key, _) in theirs.iter().chain(mine.iter().filter(is_new)) {
        let value = match (find(&base, key), find(&mine, key), find(&theirs, key)) {
            (was, Some(my), Some(their)) => both(was.unwrap_or(&Value::Null), my, their)?,
            // One took it away, and the other left it as it was.
            (Some(was), Some(left), None) | (Some(was), None, Some(left)) if was == left => {
                continue;
            }
            (Some(_), ..) => return None,
            (None, my, their) => my.or(their)?.clone(),
        };
        kept.push((key.clone(), value));
    }
    let (first, second) = if in_same_order(&base, &mine) {
        (&theirs, &mine)
    } else if in_same_order(&base, &theirs) || in_same_order(&mine, &theirs) {
        (&mine, &theirs)
    } else {
        return None;
    };
    // The order of whoever changed it. What only the other has goes after its neighbor there.
    let mut order: Vec<&String> = first.iter().map(|(key, _)| key).collect();
    let mut next = 0;
    for (key, _) in second {
        if let Some(at) = order.iter().position(|other| *other == key) {
            next = at + 1;
        } else {
            order.insert(next, key);
            next += 1;
        }
    }
    let merged = order
        .into_iter()
        .filter_map(|key| find(&kept, key).cloned());
    Some(merged.collect())
}

type Keyed = Vec<(String, Value)>;

fn find<'a>(list: &'a Keyed, key: &str) -> Option<&'a Value> {
    let mut list = list.iter();
    list.find(|(other, _)| other == key).map(|(_, value)| value)
}

/// Whether what both lists have stands in the same order in both.
fn in_same_order(one: &Keyed, other: &Keyed) -> bool {
    let shared = |list: &Keyed, with: &Keyed| {
        let keys = list.iter().map(|(key, _)| key.clone());
        keys.filter(|key| find(with, key).is_some())
            .collect::<Vec<_>>()
    };
    shared(one, other) == shared(other, one)
}

/// Each thing in a list with what it goes by. Nothing when two go by the same.
fn keyed(list: &[Value]) -> Option<Keyed> {
    let key_of = |value: &Value| match value {
        Value::String(word) => Some(word.clone()),
        Value::Object(fields) => ["id", "name", "word", "assetId"]
            .iter()
            .find_map(|key| fields.get(*key)?.as_str().map(str::to_owned)),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::Array(_) => None,
    };
    let mut keyed: Keyed = Vec::with_capacity(list.len());
    for value in list {
        let key = key_of(value)?;
        if keyed.iter().any(|(other, _)| *other == key) {
            return None;
        }
        keyed.push((key, value.clone()));
    }
    Some(keyed)
}

/// Lays `patch` over `fields`. A `null` clears the field.
pub fn apply(fields: &mut Fields, patch: Fields) {
    for (field, value) in patch {
        if value.is_null() {
            fields.remove(&field);
        } else {
            fields.insert(field, value);
        }
    }
}

/// The patch that turns `from` into `to`.
pub fn difference(from: &Fields, to: &Fields) -> Fields {
    let mut patch = to.clone();
    patch.retain(|field, value| from.get(field) != Some(value));
    for field in from.keys().filter(|field| !to.contains_key(*field)) {
        patch.insert(field.clone(), Value::Null);
    }
    patch
}

fn get(fields: &Fields, field: &str) -> Value {
    fields.get(field).cloned().unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use proptest::prelude::*;
    use serde_json::json;

    use super::*;

    fn fields() -> impl Strategy<Value = Fields> {
        prop::collection::btree_map("[a-d]", (0..3_u8).prop_map(|n| json!(n)), 0..4)
            .prop_map(|map| map.into_iter().collect())
    }

    fn list() -> impl Strategy<Value = Vec<String>> {
        prop::collection::btree_set("[a-e]", 0..5).prop_map(|set| set.into_iter().collect())
    }

    #[test]
    fn things_go_by_what_they_are_called() {
        let was = json!([{ "id": "a", "n": 1, "tried": ["x"] }, { "id": "b", "n": 1 }]);
        let mine =
            json!([{ "id": "a", "n": 2, "tried": ["x"] }, { "id": "b", "n": 1 }, { "id": "c" }]);
        let theirs = json!([{ "id": "b", "n": 1 }, { "id": "a", "n": 1, "tried": ["x", "y"] }]);
        assert_eq!(
            both(&was, &mine, &theirs),
            Some(json!([
                { "id": "b", "n": 1 }, { "id": "c" }, { "id": "a", "n": 2, "tried": ["x", "y"] }
            ]))
        );
        // An order is something one of them changed too.
        let list = |ids: &[&str]| {
            let things = ids.iter().map(|id| json!({ "id": id, "n": 0 }));
            Value::Array(things.collect())
        };
        let mut edited = list(&["b", "a", "d"]);
        edited[1]["n"] = json!(1);
        // What came since stays behind its neighbor.
        let mut back = list(&["a", "d", "b"]);
        back[0]["n"] = json!(1);
        assert_eq!(
            both(&list(&["b", "a"]), &list(&["a", "b"]), &edited),
            Some(back)
        );
        let turned = both(
            &list(&["a", "b", "c"]),
            &list(&["b", "a", "c"]),
            &list(&["a", "c", "b"]),
        );
        assert_eq!(turned, None);
        // Both changed the same thing, or one threw away what the other changed.
        let clash = json!([{ "id": "a", "n": 3, "tried": ["x"] }, { "id": "b", "n": 1 }]);
        assert_eq!(both(&was, &mine, &clash), None);
        assert_eq!(both(&was, &json!([{ "id": "b", "n": 1 }]), &clash), None);
        assert_eq!(
            both(&Value::Null, &json!(["a"]), &json!(["b"])),
            Some(json!(["a", "b"]))
        );
        assert_eq!(
            both(&json!({ "a": 1 }), &Value::Null, &json!({ "a": 1, "b": 2 })),
            Some(json!({ "b": 2 }))
        );
        assert_eq!(both(&json!("a"), &json!("b"), &json!("c")), None);
    }

    proptest! {
        #[test]
        fn a_difference_applies_cleanly(from in fields(), to in fields()) {
            let mut result = from.clone();
            apply(&mut result, difference(&from, &to));
            prop_assert_eq!(result, to);
        }

        /// Two people who changed different things both keep theirs, whoever comes first.
        #[test]
        fn lists_go_together(base in list(), mine in list(), theirs in list()) {
            let merged = both(&json!(base), &json!(mine), &json!(theirs));
            let as_set = |list: &[String]| list.iter().cloned().collect::<BTreeSet<_>>();
            let (was, my, their) = (as_set(&base), as_set(&mine), as_set(&theirs));
            let gone: BTreeSet<_> = was.difference(&my).chain(was.difference(&their)).cloned().collect();
            let wanted: BTreeSet<_> = my.union(&their).filter(|one| !gone.contains(*one)).cloned().collect();
            let found: Vec<String> = serde_json::from_value(merged.unwrap()).unwrap();
            prop_assert_eq!(found.len(), wanted.len());
            prop_assert_eq!(as_set(&found), wanted);
        }

        /// Undo is a merge back, so it conflicts only where a later edit left its mark.
        #[test]
        fn undo_restores_what_it_changed(before in fields(), after in fields(), now in fields()) {
            let undo = difference(&after, &before);
            let found = conflicts(Some(&after), &now, &undo);
            for conflict in &found {
                prop_assert_ne!(&conflict.base, &conflict.theirs);
            }
            if now == after {
                prop_assert!(found.is_empty());
            }
        }
    }
}
