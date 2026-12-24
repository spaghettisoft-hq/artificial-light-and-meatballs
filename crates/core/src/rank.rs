//! Fractional indexing: order as a string, so moving one item writes one item.
//!
//! This is the same scheme as the `fractional-indexing` package on npm, in base 62. A rank is an
//! integer part, whose first letter gives its length, then an optional fraction. Ranks compare as
//! bytes: `Zz` < `a0` < `a0V` < `a1` < `b00`.

use serde::{Deserialize, Serialize};

use crate::Refusal;

const DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const LOWEST: &str = "A00000000000000000000000000";

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Rank(String);

impl Rank {
    pub fn first() -> Self {
        Self("a0".to_owned())
    }

    /// A rank between two neighbors, where `None` is an open end.
    ///
    /// Returns `None` when `after` is not below `before`, or when the scheme runs out of room at
    /// an end, which takes more than 62^26 steps.
    pub fn between(after: Option<&Self>, before: Option<&Self>) -> Option<Self> {
        let rank = match (after, before) {
            (None, None) => return Some(Self::first()),
            (None, Some(before)) => {
                let (whole, fraction) = before.parts();
                if whole == LOWEST {
                    format!("{whole}{}", midpoint("", Some(fraction)))
                } else if fraction.is_empty() {
                    step(whole, Step::Down)?
                } else {
                    whole.to_owned()
                }
            }
            (Some(after), None) => {
                let (whole, fraction) = after.parts();
                step(whole, Step::Up)
                    .unwrap_or_else(|| format!("{whole}{}", midpoint(fraction, None)))
            }
            (Some(after), Some(before)) if after < before => {
                let (low, low_fraction) = after.parts();
                let (high, high_fraction) = before.parts();
                if low == high {
                    format!("{low}{}", midpoint(low_fraction, Some(high_fraction)))
                } else {
                    step(low, Step::Up)
                        .filter(|next| *next < before.0)
                        .unwrap_or_else(|| format!("{low}{}", midpoint(low_fraction, None)))
                }
            }
            (Some(_), Some(_)) => return None,
        };
        Some(Self(rank))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    fn parts(&self) -> (&str, &str) {
        split(&self.0).unwrap_or((&self.0, ""))
    }
}

impl TryFrom<String> for Rank {
    type Error = Refusal;

    fn try_from(text: String) -> Result<Self, Refusal> {
        let valid = text.bytes().all(|byte| DIGITS.contains(&byte))
            && text != LOWEST
            && split(&text).is_some_and(|(_, fraction)| !fraction.ends_with('0'));
        if valid {
            Ok(Self(text))
        } else {
            Err(Refusal::invalid("that is not an order rank"))
        }
    }
}

impl From<Rank> for String {
    fn from(rank: Rank) -> Self {
        rank.0
    }
}

fn split(rank: &str) -> Option<(&str, &str)> {
    let digits = match rank.bytes().next()? {
        head @ b'a'..=b'z' => head - b'a' + 1,
        head @ b'A'..=b'Z' => b'Z' - head + 1,
        _ => return None,
    };
    rank.split_at_checked(usize::from(digits) + 1)
}

/// The value of a digit. Every digit here came through `Rank::try_from`.
fn value(digit: u8) -> usize {
    DIGITS
        .iter()
        .position(|known| *known == digit)
        .unwrap_or_default()
}

fn digit(value: usize) -> char {
    DIGITS.get(value).copied().map_or('z', char::from)
}

/// A fraction strictly between two others, where a missing `high` means 1.
fn midpoint(low: &str, high: Option<&str>) -> String {
    let mut lows = low.bytes();
    let mut highs = high.map(str::bytes);
    let mut result = String::new();
    loop {
        let floor = lows.next().map_or(0, value);
        let ceiling = match &mut highs {
            Some(digits) => digits.next().map_or(0, value),
            None => DIGITS.len(),
        };
        if ceiling > floor + 1 {
            result.push(digit((floor + ceiling).div_ceil(2)));
            return result;
        }
        if ceiling == floor + 1 {
            // Adjacent digits. `high` itself fits if it goes on, else look for room above `low`.
            if highs.as_ref().is_some_and(|digits| digits.len() > 0) {
                result.push(digit(ceiling));
                return result;
            }
            highs = None;
        }
        result.push(digit(floor));
    }
}

#[derive(Clone, Copy)]
enum Step {
    Up,
    Down,
}

/// The next or previous integer part, or `None` at the end of the scheme.
fn step(whole: &str, direction: Step) -> Option<String> {
    let (wrap_from, wrap_to) = match direction {
        Step::Up => ('z', '0'),
        Step::Down => ('0', 'z'),
    };
    let head = whole.chars().next()?;
    let body = whole.get(1..)?;
    let kept = body.trim_end_matches(wrap_from);
    let wrapped = body.len() - kept.len();
    if let Some(last) = kept.bytes().last() {
        let next = match direction {
            Step::Up => value(last) + 1,
            Step::Down => value(last) - 1,
        };
        let stem = kept.get(..kept.len() - 1)?;
        let tail = wrap_to.to_string().repeat(wrapped);
        return Some(format!("{head}{stem}{}{tail}", digit(next)));
    }
    // Every digit wrapped, so the length changes with the head letter.
    let (head, digits) = match (direction, head) {
        (Step::Up, 'Z') => ('a', 1),
        (Step::Down, 'a') => ('Z', 1),
        (Step::Up, 'z') | (Step::Down, 'A') => return None,
        (Step::Up, 'a'..='y') => (char::from(u8::try_from(head).ok()? + 1), wrapped + 1),
        (Step::Up, _) => (char::from(u8::try_from(head).ok()? + 1), wrapped - 1),
        (Step::Down, 'b'..='z') => (char::from(u8::try_from(head).ok()? - 1), wrapped - 1),
        (Step::Down, _) => (char::from(u8::try_from(head).ok()? - 1), wrapped + 1),
    };
    Some(format!("{head}{}", wrap_to.to_string().repeat(digits)))
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    fn rank(text: &str) -> Rank {
        Rank::try_from(text.to_owned()).unwrap()
    }

    fn between(after: &str, before: &str) -> Option<String> {
        let open = |text: &str| (!text.is_empty()).then(|| rank(text));
        Rank::between(open(after).as_ref(), open(before).as_ref()).map(String::from)
    }

    /// The published vectors of the `fractional-indexing` package, so both sides agree.
    #[test]
    fn matches_the_javascript_package() {
        for (after, before, expected) in [
            ("", "", "a0"),
            ("", "a0", "Zz"),
            ("", "Zz", "Zy"),
            ("a0", "", "a1"),
            ("a1", "", "a2"),
            ("a0", "a1", "a0V"),
            ("a1", "a2", "a1V"),
            ("a0V", "a1", "a0l"),
            ("Zz", "a0", "ZzV"),
            ("Zz", "a1", "a0"),
            ("", "Y00", "Xzzz"),
            ("bzz", "", "c000"),
            ("a0", "a0V", "a0G"),
            ("a0", "a0G", "a08"),
            ("b125", "b129", "b127"),
            ("a0", "a1V", "a1"),
            ("Zz", "a01", "a0"),
            ("", "a0V", "a0"),
            ("", "b999", "b99"),
            (
                "",
                "A000000000000000000000000001",
                "A000000000000000000000000000V",
            ),
            (
                "zzzzzzzzzzzzzzzzzzzzzzzzzzy",
                "",
                "zzzzzzzzzzzzzzzzzzzzzzzzzzz",
            ),
            (
                "zzzzzzzzzzzzzzzzzzzzzzzzzzz",
                "",
                "zzzzzzzzzzzzzzzzzzzzzzzzzzzV",
            ),
        ] {
            assert_eq!(
                between(after, before).as_deref(),
                Some(expected),
                "{after} to {before}"
            );
        }
        assert_eq!(between("a1", "a0"), None);
        assert_eq!(between("a0", "a0"), None);
        for bad in ["", "a", "a00", "a0V0", "0", "a0 ", "é", LOWEST] {
            assert!(Rank::try_from(bad.to_owned()).is_err(), "{bad}");
        }
    }

    #[derive(Debug, Clone)]
    enum Edit {
        Insert(prop::sample::Index),
        Move(prop::sample::Index, prop::sample::Index),
        /// Two halves take the place of one.
        Split(prop::sample::Index),
        /// The first keeps its rank and the second goes.
        Merge(prop::sample::Index),
    }

    fn edits() -> impl Strategy<Value = Vec<Edit>> {
        let index = any::<prop::sample::Index>;
        let edit = prop_oneof![
            index().prop_map(Edit::Insert),
            (index(), index()).prop_map(|(from, to)| Edit::Move(from, to)),
            index().prop_map(Edit::Split),
            index().prop_map(Edit::Merge),
        ];
        prop::collection::vec(edit, 1..200)
    }

    fn insert(board: &mut Vec<(Rank, u32)>, at: usize, item: u32) {
        let after = at.checked_sub(1).map(|left| &board[left].0);
        let rank = Rank::between(after, board.get(at).map(|right| &right.0)).unwrap();
        board.insert(at, (rank, item));
    }

    proptest! {
        /// Sorting by rank always gives the order the director made, whatever he does.
        #[test]
        fn ranks_keep_the_order_of_any_edits(edits in edits()) {
            let mut board: Vec<(Rank, u32)> = Vec::new();
            let mut next = 0;
            for edit in edits {
                next += 1;
                match edit {
                    Edit::Insert(at) => {
                        let at = at.index(board.len() + 1);
                        insert(&mut board, at, next);
                    }
                    Edit::Split(at) if !board.is_empty() => {
                        let at = at.index(board.len());
                        insert(&mut board, at + 1, next);
                    }
                    Edit::Move(from, to) if !board.is_empty() => {
                        let (_, item) = board.remove(from.index(board.len()));
                        let to = to.index(board.len() + 1);
                        insert(&mut board, to, item);
                    }
                    Edit::Merge(at) if board.len() > 1 => {
                        let at = at.index(board.len() - 1);
                        board.remove(at + 1);
                    }
                    Edit::Split(_) | Edit::Move(..) | Edit::Merge(_) => {}
                }
            }
            let mut sorted = board.clone();
            sorted.sort_by(|a, b| a.0.as_str().as_bytes().cmp(b.0.as_str().as_bytes()));
            prop_assert_eq!(&sorted, &board);
            for pair in board.windows(2) {
                prop_assert!(pair[0].0 < pair[1].0);
            }
            for (made, _) in &board {
                prop_assert_eq!(&rank(made.as_str()), made);
            }
        }
    }
}
