//! Windows. The page is in `WebView2`, which is Edge.

use std::ffi::OsStr;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;

use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
use tauri::webview::WebviewWindowBuilder;
use tauri::{AppHandle, Wry};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

use super::Question;
use crate::window;

/// How the app names the system to the web app.
pub(crate) const NAME: &str = "windows";
/// What a message calls the machine.
pub(crate) const MACHINE: &str = "this PC";
/// The kinds of file an update may be.
pub(crate) const UPDATES: &[&str] = &["-setup.exe"];

/// What Edge sends, with the version that is installed.
pub(crate) fn browser() -> String {
    let version = tauri::webview_version().unwrap_or_default();
    let major = version
        .split('.')
        .next()
        .filter(|major| !major.is_empty())
        .unwrap_or("140");
    format!(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 Safari/537.36 Edg/{major}.0.0.0"
    )
}

/// The window keeps its own title bar. Edge's keys go, because its Reload would trade a working
/// page for an error when the studio is away. ALM's is in the menu.
pub(crate) fn chrome(
    builder: WebviewWindowBuilder<'_, Wry, AppHandle>,
) -> WebviewWindowBuilder<'_, Wry, AppHandle> {
    builder.browser_accelerator_keys(false)
}

/// Asks on the window, and gives `answered` the number of the button. Closing it is the last one.
pub(crate) fn ask(
    app: &AppHandle,
    question: Question,
    answered: impl FnOnce(usize) + Send + 'static,
) {
    let app = app.clone();
    // It waits for the answer, so it cannot be on the main thread.
    drop(tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = MessageDialog::new()
            .set_title(&question.title)
            .set_description(format!("{}\n\n{}", question.title, question.detail))
            .set_buttons(buttons(&question));
        if let Some(window) = window::main(&app) {
            dialog = dialog.set_parent(&window);
        }
        answered(number(&question, &dialog.show()));
    }));
}

/// Return presses the first button Windows is given. When it must not answer, that is the last of
/// the question's, which does nothing.
fn buttons(question: &Question) -> MessageButtons {
    match question.buttons.as_slice() {
        // Closing it answers with the last one, so these keep their order. The first of three has to be
        // harmless.
        [act, other, leave] => MessageButtons::YesNoCancelCustom(
            (*act).to_owned(),
            (*other).to_owned(),
            (*leave).to_owned(),
        ),
        [act, .., leave] if question.return_answers => {
            MessageButtons::OkCancelCustom((*act).to_owned(), (*leave).to_owned())
        }
        [act, .., leave] => MessageButtons::OkCancelCustom((*leave).to_owned(), (*act).to_owned()),
        [only] => MessageButtons::OkCustom((*only).to_owned()),
        [] => MessageButtons::Ok,
    }
}

fn number(question: &Question, pressed: &MessageDialogResult) -> usize {
    let last = question.buttons.len().saturating_sub(1);
    let MessageDialogResult::Custom(pressed) = pressed else {
        return last;
    };
    question
        .buttons
        .iter()
        .position(|button| button == pressed)
        .unwrap_or(last)
}

/// A program to run in the background, such as the worker. It would open a black window otherwise.
pub(crate) fn program(name: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(name);
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

/// Opens an address in the app Windows picks for it.
pub(crate) fn open(address: &str) {
    let address = address.to_owned();
    drop(tauri::async_runtime::spawn_blocking(move || {
        drop(tauri_plugin_opener::open_url(address, None::<&str>));
    }));
}

/// Shows a file in Explorer.
pub(crate) fn reveal(file: &Path) {
    let file = file.to_owned();
    drop(tauri::async_runtime::spawn_blocking(move || {
        drop(tauri_plugin_opener::reveal_item_in_dir(file));
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn question(return_answers: bool) -> Question {
        Question {
            title: String::new(),
            detail: String::new(),
            buttons: vec!["Install and Restart", "Later"],
            return_answers,
        }
    }

    #[test]
    fn return_does_nothing_to_a_question_that_came_by_itself() {
        for (return_answers, wanted) in [(true, "Install and Restart"), (false, "Later")] {
            assert!(matches!(
                buttons(&question(return_answers)),
                MessageButtons::OkCancelCustom(first, _) if first == wanted
            ));
        }
    }

    #[test]
    fn an_answer_is_the_number_of_its_button_wherever_it_was() {
        for return_answers in [true, false] {
            let question = question(return_answers);
            let answer =
                |label: &str| number(&question, &MessageDialogResult::Custom(label.to_owned()));
            assert_eq!(answer("Install and Restart"), 0);
            assert_eq!(answer("Later"), 1);
            assert_eq!(number(&question, &MessageDialogResult::Cancel), 1, "closed");
        }
        let three = Question {
            buttons: vec!["Try again", "Open without", "Not now"],
            ..question(true)
        };
        assert!(matches!(
            buttons(&three),
            MessageButtons::YesNoCancelCustom(..)
        ));
        let answer = MessageDialogResult::Custom("Open without".to_owned());
        assert_eq!(number(&three, &answer), 1);
        assert_eq!(number(&three, &MessageDialogResult::Cancel), 2, "closed");
        let note = Question::note("", "");
        assert_eq!(number(&note, &MessageDialogResult::Cancel), 0);
    }
}
