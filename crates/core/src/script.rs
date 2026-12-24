//! Turns written dialogue into beats without losing a character.

/// One line and who says it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    pub speaker: Option<String>,
    pub text: String,
}

/// Splits dialogue where a new speaker starts. A line with no name carries on from the last one,
/// so its line break stays in the text.
pub fn split_dialogue(dialogue: &str) -> Vec<Line> {
    let mut lines: Vec<Line> = Vec::new();
    if dialogue.is_empty() {
        return lines;
    }
    for row in dialogue.split('\n') {
        match (split_speaker(row), lines.last_mut()) {
            (Some((speaker, text)), _) => {
                lines.push(Line {
                    speaker: Some(speaker.to_owned()),
                    text: text.to_owned(),
                });
            }
            (None, Some(last)) => {
                last.text.push('\n');
                last.text.push_str(row);
            }
            (None, None) => lines.push(Line {
                speaker: None,
                text: row.to_owned(),
            }),
        }
    }
    lines
}

/// `Gail: It’s ten p.m.` is Gail speaking. A name is short, starts with a capital and has no
/// punctuation, so `Then, at 5: nothing` stays a line.
fn split_speaker(row: &str) -> Option<(&str, &str)> {
    let (name, text) = row.split_once(": ")?;
    let is_name = name.starts_with(char::is_uppercase)
        && name.split(' ').count() <= 3
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '’' | '\'' | '-' | '.'));
    is_name.then_some((name, text))
}

/// Shares `total` frames among lines by how many words each has, and always adds up to `total`.
pub fn share_frames(total: u32, lines: &[Line]) -> Vec<u32> {
    let words: Vec<u32> = lines
        .iter()
        .map(|line| {
            u32::try_from(line.text.split_whitespace().count())
                .unwrap_or(u32::MAX)
                .max(1)
        })
        .collect();
    let mut words_left: u32 = words.iter().sum();
    let mut frames_left = total;
    words
        .into_iter()
        .map(|count| {
            let share = frames_left * count / words_left;
            words_left -= count;
            frames_left -= share;
            share
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::*;

    fn join(lines: &[Line]) -> String {
        let rows = lines.iter().map(|line| match &line.speaker {
            Some(speaker) => format!("{speaker}: {}", line.text),
            None => line.text.clone(),
        });
        rows.collect::<Vec<_>>().join("\n")
    }

    #[test]
    fn speakers_become_beats() {
        let line = |speaker: Option<&str>, text: &str| Line {
            speaker: speaker.map(str::to_owned),
            text: text.to_owned(),
        };
        assert_eq!(
            split_dialogue(
                "Percy calls back.\nCaptain: Prepare.\nAnalyst: Wait!\nThey’re both free!"
            ),
            [
                line(None, "Percy calls back."),
                line(Some("Captain"), "Prepare."),
                line(Some("Analyst"), "Wait!\nThey’re both free!"),
            ]
        );
        assert_eq!(
            split_dialogue("They went from talking to saying, “We should: catch up.”").len(),
            1
        );
        assert!(split_dialogue("").is_empty());
    }

    proptest! {
        #[test]
        fn no_words_are_lost(dialogue in "([A-Za-z’]{1,5}(: | |\n|\\. )){0,12}") {
            prop_assert_eq!(join(&split_dialogue(&dialogue)), dialogue);
        }

        #[test]
        fn shares_add_up(total in 0..10_000_u32, texts in prop::collection::vec("[a-z ]{0,20}", 1..8)) {
            let lines: Vec<Line> =
                texts.into_iter().map(|text| Line { speaker: None, text }).collect();
            prop_assert_eq!(share_frames(total, &lines).iter().sum::<u32>(), total);
        }
    }
}
