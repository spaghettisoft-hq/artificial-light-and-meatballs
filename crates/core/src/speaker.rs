//! Who a script means by a speaker, for the likeness check only. The film and the voices need the
//! right person. This needs everyone it could be, because a wrong match costs only a refusal that
//! says how to fix it, and a missed one sends somebody blocked to a provider.

use std::collections::BTreeSet;

use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

/// One person's name as plain words, without accents, asides or "the".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Name(BTreeSet<String>);

impl Name {
    pub fn of(name: &str) -> Self {
        let name = plain(name);
        let tokens: Vec<&str> = name.split_whitespace().collect();
        Self(words(&tokens))
    }

    /// Everybody a speaker names: "GAIL (V.O.) & PERCY" is two people.
    pub fn all_in(speaker: &str) -> Vec<Self> {
        let speaker = plain(speaker);
        let tokens: Vec<&str> = speaker
            .split_whitespace()
            // "V/O" is not two people.
            .filter(|token| !is_mark(&letters(token)))
            .collect();
        let kept = tokens.join(" ");
        // A speaker that is nothing but a mark may be somebody's name.
        let all = if kept.is_empty() { &speaker } else { &kept };
        all.split(['&', '/', ',', '+'])
            .flat_map(|part| {
                let tokens: Vec<&str> = part.split_whitespace().collect();
                let people = tokens.split(|token| *token == "and");
                people.map(words).map(Self).collect::<Vec<_>>()
            })
            .filter(|name| !name.0.is_empty())
            .collect()
    }

    /// Whether a text names them, wherever it does. Every word of the name has to be in it.
    pub fn is_in(&self, text: &str) -> bool {
        let text: String = text.to_lowercase().nfkd().collect();
        let text: String = text.chars().filter(|c| !is_combining_mark(*c)).collect();
        let words: BTreeSet<&str> = text.split(|c: char| !c.is_alphanumeric()).collect();
        !self.0.is_empty() && self.0.iter().all(|word| words.contains(word.as_str()))
    }

    /// Whether these could be one person: every word of the shorter name is in the longer one.
    pub fn could_be(&self, other: &Self) -> bool {
        !self.0.is_empty()
            && !other.0.is_empty()
            && (self.0.is_subset(&other.0) || other.0.is_subset(&self.0))
    }
}

/// Lower case, without accents, and without what stands in brackets.
fn plain(text: &str) -> String {
    let lower = text.to_lowercase();
    let bare: Vec<char> = lower
        .nfkd()
        .filter(|letter| !is_combining_mark(*letter))
        .collect();
    let mut kept = String::new();
    let mut at = 0;
    while let Some(letter) = bare.get(at) {
        // One that is never closed is part of the name.
        if let Some(end) = closing(bare.get(at..).unwrap_or_default()) {
            kept.push(' ');
            at += end;
        } else {
            kept.push(*letter);
        }
        at += 1;
    }
    kept
}

/// Where the bracket that opens here closes, with any others inside it.
fn closing(from: &[char]) -> Option<usize> {
    let mut depth = 0_usize;
    for (at, letter) in from.iter().enumerate() {
        match letter {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.checked_sub(1)?,
            _ => {}
        }
        if depth == 0 {
            return (at > 0).then_some(at);
        }
    }
    None
}

/// The words of one person's name. If nothing would be left, everything counts.
fn words(tokens: &[&str]) -> BTreeSet<String> {
    let all = split(tokens);
    let mut named = split(&before_dash(tokens));
    if named.is_empty() {
        named.clone_from(&all);
    }
    let mut kept = Vec::new();
    let mut rest = named.as_slice();
    while let Some((word, after)) = rest.split_first() {
        // "V. O." is one mark in two words.
        let pair = after.first().map(|next| format!("{word}{next}"));
        if word.len() == 1 && pair.is_some_and(|pair| is_mark(&pair)) {
            rest = after.get(1..).unwrap_or_default();
            continue;
        }
        if !is_mark(word) && word != "the" {
            kept.push(word.clone());
        }
        rest = after;
    }
    let left = if kept.is_empty() { named } else { kept };
    BTreeSet::from_iter(left)
}

fn split(tokens: &[&str]) -> Vec<String> {
    let words = tokens
        .iter()
        .flat_map(|token| token.split(|letter: char| !letter.is_alphanumeric()));
    let words = words.filter(|word| !word.is_empty());
    words.map(str::to_owned).collect()
}

/// "GAIL - whispering" is Gail. The hyphen in "Jean-Luc" is not a dash.
fn before_dash<'a>(tokens: &[&'a str]) -> Vec<&'a str> {
    let mut kept = Vec::new();
    for token in tokens {
        if let Some((before, _)) = token.split_once(['–', '—', '―']) {
            kept.push(before);
            break;
        }
        if token.starts_with('-') {
            break;
        }
        kept.push(token);
        if token.ends_with('-') {
            break;
        }
    }
    kept
}

fn letters(token: &str) -> String {
    token.chars().filter(|one| one.is_alphanumeric()).collect()
}

/// What a script puts after a name: voice over, off screen, off camera, continued.
fn is_mark(word: &str) -> bool {
    matches!(word, "vo" | "os" | "oc" | "contd" | "cont")
}
