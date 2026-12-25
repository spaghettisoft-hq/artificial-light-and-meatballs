//! What no diagnostics may say, and two ways to see to that. [`Redactor::clean`] takes it out of the text, and
//! [`Redactor::finds`] then looks through the finished file, also behind the usual ways to write text differently.
//! Whoever calls the second leaves a file out in which it finds anything.

use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::PathBuf;

use regex::{Captures, Regex, escape};

/// How often each rule took something out.
pub(super) type Counts = BTreeMap<&'static str, u64>;

/// A name with fewer letters is part of too many words, so it counts only as a word by itself.
const LONG_ENOUGH: usize = 4;

const TOKEN: &str = "sessionToken";
const KEY: &str = "apiKey";
const BEARER: &str = "bearer";
const URL: &str = "url";
const HOME: &str = "homeFolder";
const EMAIL: &str = "email";
const HOST: &str = "hostName";
const ADDRESS: &str = "ipAddress";
const ACCOUNT: &str = "accountName";

/// Whose computer this is.
#[derive(Debug, Clone, Default)]
pub struct Person {
    /// The name they log in with.
    pub account: String,
    /// The one the system shows for them, which is often their own.
    pub name: String,
    pub host: String,
    /// What the system calls the computer, such as "Alice's laptop".
    pub device: String,
    pub home: PathBuf,
}

impl Person {
    /// What the system says. What it doesn't say stays empty.
    pub(super) fn here() -> Self {
        let home = std::env::home_dir().unwrap_or_default();
        let folder = home.file_name().unwrap_or_default().to_string_lossy();
        Self {
            account: whoami::username().unwrap_or_else(|_unknown| folder.into_owned()),
            name: whoami::realname().unwrap_or_default(),
            host: whoami::hostname().unwrap_or_default(),
            device: whoami::devicename().unwrap_or_default(),
            home,
        }
    }

    /// Each thing that may not get out, and the rule it goes by. The longest come first, because a home folder has
    /// the name of its owner in it.
    fn known(&self) -> Vec<(&'static str, String)> {
        let home = self.home.to_string_lossy();
        let folder = self.home.file_name().unwrap_or_default();
        let short = self.host.split('.').next().unwrap_or_default();
        let all = [
            (HOME, home.trim_end_matches(['/', '\\'])),
            (HOST, self.device.trim()),
            (HOST, self.host.trim()),
            (HOST, short),
            (ACCOUNT, self.name.trim()),
            (ACCOUNT, self.account.trim()),
            (ACCOUNT, &folder.to_string_lossy()),
        ];
        // Every computer is called this too.
        let is_said = |text: &str| !text.is_empty() && !text.starts_with("localhost");
        all.into_iter()
            .filter(|(_, text)| is_said(text))
            .map(|(rule, text)| (rule, text.to_owned()))
            .collect()
    }
}

struct Rule {
    name: &'static str,
    pattern: Regex,
    /// What takes its place.
    with: String,
    /// Whether this one is fine after all.
    spares: fn(&str) -> bool,
}

impl Rule {
    /// The text without what this names, and how often it was there.
    fn apply(&self, text: &str) -> (String, u64) {
        let mut found = 0;
        let clean = self.pattern.replace_all(text, |hit: &Captures<'_>| {
            let hit = hit.get(0).map_or("", |hit| hit.as_str());
            if (self.spares)(hit) {
                return hit.to_owned();
            }
            found += 1;
            self.with.clone()
        });
        (clean.into_owned(), found)
    }
}

/// Something that is known, as it is looked for.
struct Known {
    rule: &'static str,
    /// In small letters.
    text: String,
    /// The same as [`flat`] has it.
    flat: String,
    is_short: bool,
}

pub(super) struct Redactor {
    rules: Vec<Rule>,
    known: Vec<Known>,
}

impl Redactor {
    pub(super) fn new(person: &Person, tokens: &[String]) -> Result<Self, regex::Error> {
        let mut known: Vec<(&'static str, String)> = tokens
            .iter()
            .filter(|token| !token.is_empty())
            .map(|token| (TOKEN, token.clone()))
            .collect();
        known.extend(person.known());

        let mut rules = Vec::new();
        let mut add = |name, pattern: &str, spares| {
            rules.push(Rule {
                name,
                pattern: Regex::new(pattern)?,
                with: format!("[{name}]"),
                spares,
            });
            Ok::<_, regex::Error>(())
        };
        for (name, text) in &known {
            if matches!(*name, TOKEN | HOME) {
                add(name, &loosely(text), never)?;
            }
        }
        for (name, pattern, spares) in SHAPES {
            add(name, pattern, *spares)?;
        }
        for (name, text) in &known {
            if matches!(*name, HOST | ACCOUNT) {
                add(name, &loosely(text), never)?;
            }
        }
        let known = known.into_iter().map(|(rule, text)| Known {
            rule,
            flat: flat(&text.to_lowercase()),
            is_short: is_short(&text),
            text: text.to_lowercase(),
        });
        Ok(Self {
            rules,
            known: known.collect(),
        })
    }

    /// Every rule there is, each at nothing.
    pub(super) fn counts() -> Counts {
        let shapes = SHAPES.iter().map(|(name, ..)| (*name, 0));
        shapes.chain([(ACCOUNT, 0)]).collect()
    }

    /// Takes out whatever a rule names, and counts it.
    pub(super) fn clean(&self, text: &str, counts: &mut Counts) -> String {
        let mut text = text.to_owned();
        for rule in &self.rules {
            let found;
            (text, found) = rule.apply(&text);
            if found > 0 {
                *counts.entry(rule.name).or_default() += found;
            }
        }
        text
    }

    /// The rule that a finished file breaks, if there is one. It reads the file as it is, without its `%20` and `\\`,
    /// and with whatever in it could be base64 decoded.
    pub(super) fn finds(&self, file: &[u8]) -> Option<&'static str> {
        let mut views = vec![String::from_utf8_lossy(file).into_owned()];
        // The file is JSON, that may have JSON in it, and that an address in an address.
        for _ in 0..4 {
            let Some(plain) = views.last().and_then(|view| unescaped(view)) else {
                break;
            };
            views.push(plain);
        }
        views.iter().find_map(|view| {
            let in_base64 = || (0..4).find_map(|skip| self.finds_in_base64(view, skip));
            self.finds_in(view, true).or_else(in_base64)
        })
    }

    fn finds_in_base64(&self, view: &str, skip: usize) -> Option<&'static str> {
        let Decoded { words, noise } = decoded(view, skip);
        [(words, true), (noise, false)]
            .into_iter()
            .find_map(|(text, is_text)| {
                let plain = unescaped(&text);
                let plain = plain.and_then(|plain| self.finds_in(&plain, is_text));
                self.finds_in(&text, is_text).or(plain)
            })
    }

    /// `is_text` is false for what only may have been base64. A short name turns up in that by chance.
    fn finds_in(&self, text: &str, is_text: bool) -> Option<&'static str> {
        let small = text.to_lowercase();
        let flat = flat(&small);
        let is_there = |known: &&Known| {
            if known.is_short {
                return is_text && (has_word(&small, &known.text) || has_word(&flat, &known.flat));
            }
            small.contains(&known.text) || flat.contains(&known.flat)
        };
        if let Some(known) = self.known.iter().find(is_there) {
            return Some(known.rule);
        }
        // Whoever the key belongs to, it has the shape of one. Those are too long to turn up by chance.
        let is_secret = |rule: &&Rule| matches!(rule.name, TOKEN | KEY | BEARER);
        let mut secrets = self.rules.iter().filter(is_secret);
        let found = secrets.find(|rule| rule.pattern.is_match(text));
        found.map(|rule| rule.name)
    }
}

const fn never(_: &str) -> bool {
    false
}

/// Its rule, its pattern, and what of it is fine. A word ends at any letter beyond the plain ones, so that `é` right
/// before a key doesn't hide it.
type Shape = (&'static str, &'static str, fn(&str) -> bool);

/// What gives itself away by how it looks, in the order in which it goes. An address may have a key in it, and a
/// name may be part of an address.
const SHAPES: &[Shape] = &[
    (TOKEN, r"(?i)(?-u:\b)[0-9a-f]{64}(?-u:\b)", never),
    (
        BEARER,
        r"(?i)(?-u:\b)bearer(?:\s|%20|\+)+[a-z0-9._~+/=%-]{6,}",
        never,
    ),
    (
        KEY,
        // The first ones are nowhere in a word. The others are, as in `risk-level`, so those have to begin one.
        r"(?ix) (?:
            sk-(?:ant|proj|or|svcacct)- | xai- | github_pat_ | gh[opsur]_ | glpat- | xox[abeoprs]- | ya29\. | AIza
            | (?:(?-u:\b)|_) (?: [spr]k[-_] | gsk_ | fal[-_] | hf_ | r8_ | AKIA | ASIA )
        ) [a-z0-9_.-]{8,}",
        never,
    ),
    // fal.ai has an id and a secret with a colon between them.
    (
        KEY,
        r"(?i)(?-u:\b)[0-9a-f]{8}-[0-9a-f-]{27}:[0-9a-f]{16,}",
        never,
    ),
    // With a query or a password in it. Those are the parts of an address that let somebody in.
    (
        URL,
        r#"(?i)[a-z][a-z0-9+.-]*://[^\s"'<>]*[?@][^\s"'<>]*"#,
        never,
    ),
    // The name may have spaces, so it goes on to the next thing that ends a folder's name.
    (
        HOME,
        r#"(?i)(?:\b[a-z]:)?(?:[\\/]|%2f|%5c)+(?:users|home)(?:[\\/]|%2f|%5c)+[^\\/"'<>|:;,()\[\]{}\r\n]+"#,
        never,
    ),
    (
        EMAIL,
        r#"[^\s@"'<>()\[\]{}:;,=\\/]+(?:@|%40)[^\s@"'<>()\[\]{}:;,=\\/]+\.[^\s@"'<>()\[\]{}:;,=\\/.]+"#,
        never,
    ),
    (
        HOST,
        r"(?i)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.(?:local|lan|internal|intranet|corp|home\.arpa|ts\.net)(?-u:\b)",
        never,
    ),
    (ADDRESS, r"(?:\d{1,3}\.){3}\d{1,3}", is_loopback),
    (ADDRESS, "[0-9A-Za-z_%.:]*:[0-9A-Za-z_%.:]+", is_no_address),
];

fn is_loopback(text: &str) -> bool {
    text == "127.0.0.1"
}

/// Whether there is no address of another machine in this word. Rust's own paths have two colons as well.
fn is_no_address(text: &str) -> bool {
    let is_other = |text: &str| {
        let text = text.trim_end_matches(['.', ':']);
        let text = text.split('%').next().unwrap_or_default();
        let address = text.parse::<IpAddr>().ok();
        let address = address.or_else(|| Some(text.parse::<SocketAddr>().ok()?.ip()));
        let here = [
            IpAddr::from(Ipv4Addr::LOCALHOST),
            Ipv6Addr::LOCALHOST.into(),
        ];
        address.is_some_and(|address| !here.contains(&address))
    };
    // Such as in `from:192.0.2.1`, and never in `one::two`.
    let is_single = |at: usize| {
        let around = [at.checked_sub(1), at.checked_add(1)];
        let mut around = around.into_iter().flatten();
        !around.any(|at| text.as_bytes().get(at) == Some(&b':'))
    };
    let after_colons = text
        .match_indices(':')
        .filter(|(at, _)| is_single(*at))
        .filter_map(|(at, _)| text.get(at + 1..));
    !after_colons.chain([text]).any(is_other)
}

fn is_short(text: &str) -> bool {
    text.chars().count() < LONG_ENOUGH
}

/// A pattern for this text in small or large letters, with either kind of slash, and also as it is in an address.
fn loosely(text: &str) -> String {
    let mut pattern = "(?i)".to_owned();
    if is_short(text) {
        pattern.push_str(r"\b");
    }
    for part in text.split_inclusive([' ', '/', '\\']) {
        let word = part.trim_end_matches([' ', '/', '\\']);
        pattern.push_str(&escape(word));
        pattern.push_str(match part.chars().last() {
            Some(' ') => r"(?:\s|%20|\+)",
            Some('/' | '\\') => r"(?:[\\/]|%2f|%5c)+",
            _ => "",
        });
    }
    if is_short(text) {
        pattern.push_str(r"\b");
    }
    pattern
}

/// One kind of slash, one at a time, and spaces for the pluses that stand for them in an address.
fn flat(text: &str) -> String {
    let mut flat = String::with_capacity(text.len());
    for letter in text.chars() {
        match letter {
            '/' | '\\' if flat.ends_with('/') => {}
            '/' | '\\' => flat.push('/'),
            '+' => flat.push(' '),
            other => flat.push(other),
        }
    }
    flat
}

/// Whether this is in there as a word by itself.
fn has_word(text: &str, word: &str) -> bool {
    let is_edge = |letter: Option<char>| !letter.is_some_and(char::is_alphanumeric);
    text.match_indices(word).any(|(at, _)| {
        let before = text.get(..at).and_then(|before| before.chars().next_back());
        let after = text.get(at + word.len()..);
        is_edge(before) && is_edge(after.and_then(|after| after.chars().next()))
    })
}

/// The text behind `%2F`, `\\`, `\/` and `/`. `None` when there is nothing like that in it.
fn unescaped(text: &str) -> Option<String> {
    if !text.contains(['%', '\\']) {
        return None;
    }
    let mut plain = Vec::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(['%', '\\']) {
        let (before, code) = rest.split_at(at);
        plain.extend(before.bytes());
        let (letter, length) = one(code);
        plain.extend(letter);
        rest = code.get(length..).unwrap_or_default();
    }
    plain.extend(rest.bytes());
    Some(String::from_utf8_lossy(&plain).into_owned())
}

/// What the code at the start of this stands for, and how long it is. One that is none stands for itself.
fn one(code: &str) -> (Vec<u8>, usize) {
    let hex = |from: usize, to: usize| {
        let digits = code.get(from..to)?;
        let is_hex = digits.bytes().all(|digit| digit.is_ascii_hexdigit());
        is_hex.then(|| u16::from_str_radix(digits, 16).ok())?
    };
    if code.starts_with('%') {
        let byte = hex(1, 3).and_then(|byte| u8::try_from(byte).ok());
        return byte.map_or_else(|| (vec![b'%'], 1), |byte| (vec![byte], 3));
    }
    let Some(kind) = code.chars().nth(1) else {
        return (vec![b'\\'], 1);
    };
    if kind == 'u' {
        // Beyond the first 65,536 letters there are two codes for one.
        let pair = (code.get(6..8) == Some("\\u"))
            .then(|| hex(8, 12))
            .flatten();
        let units = hex(2, 6).into_iter().chain(pair);
        let Some(Ok(letter)) = char::decode_utf16(units).next() else {
            return (vec![b'\\'], 1);
        };
        return (letter.to_string().into_bytes(), 6 * letter.len_utf16());
    }
    let letter = match kind {
        'n' | 'r' | 't' | 'b' | 'f' => ' ',
        other => other,
    };
    (letter.to_string().into_bytes(), 1 + kind.len_utf8())
}

/// What the runs of base64 in a text say. Most ordinary words could be base64 too, and then it is only noise.
#[derive(Default)]
struct Decoded {
    words: String,
    noise: String,
}

/// `skip` leaves out so many letters at the start of each run, because something else may be right before it.
fn decoded(text: &str, skip: usize) -> Decoded {
    let is_other = |letter: char| !letter.is_ascii_alphanumeric() && !"+/-_".contains(letter);
    let mut all = Decoded::default();
    for run in text.split(is_other).filter(|run| run.len() >= skip + 2) {
        let mut bytes = Vec::with_capacity(run.len());
        let (mut held, mut bits) = (0_u32, 0_u32);
        for value in run.bytes().skip(skip).filter_map(value_of) {
            held = held << 6 | value;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                bytes.extend(u8::try_from(held >> bits & 0xff));
                held &= 0xff;
            }
        }
        let is_odd = |letter: char| letter.is_control() && !letter.is_whitespace();
        let into = match std::str::from_utf8(&bytes) {
            Ok(text) if !text.contains(is_odd) => &mut all.words,
            _ => &mut all.noise,
        };
        into.push_str(&String::from_utf8_lossy(&bytes));
        into.push('\n');
    }
    all
}

/// Both ways to write base64 at once. They differ only in the last two.
fn value_of(letter: u8) -> Option<u32> {
    let value = match letter {
        b'A'..=b'Z' => letter - b'A',
        b'a'..=b'z' => letter - b'a' + 26,
        b'0'..=b'9' => letter - b'0' + 52,
        b'+' | b'-' => 62,
        b'/' | b'_' => 63,
        _ => return None,
    };
    Some(value.into())
}
