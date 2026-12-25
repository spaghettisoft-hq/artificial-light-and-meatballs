//! The one table of tools: what each is called, what it says to an agent, and what it runs.

use alm_core::Refusal;
use schemars::JsonSchema;
use schemars::generate::SchemaSettings;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use uuid::Uuid;

use super::desk::Desk;
use super::{read, script, write};
use crate::error::ApiError;

macro_rules! tools {
    ($($name:literal $does:ident $args:ty => $run:path, $about:literal;)*) => {
        pub(super) fn list() -> Vec<Value> {
            vec![$(describe::<$args>($name, $about, Does::$does)),*]
        }

        /// `None` when there is no such tool.
        pub(super) async fn call(
            desk: &Desk<'_>,
            name: &str,
            arguments: Value,
        ) -> Option<Result<String, ApiError>> {
            match name {
                $($name => Some(match parse::<$args>(arguments) {
                    Ok(arguments) => $run(desk, arguments).await,
                    Err(refusal) => Err(refusal.into()),
                }),)*
                _ => None,
            }
        }
    };
}

tools! {
    "list_projects" Reads Nothing => read::list_projects,
        "List the director's projects with their ids, the last worked on first.";
    "read_project" Reads InProject => read::read_project,
        "Read a whole project at a glance: every scene and line in order with ids and revs, plus \
         open notes, cuts and spending. Start here. Long text is cut short, and read_scene has all \
         of it. The project id is the UUID in a project link.";
    "read_scene" Reads read::OneScene => read::read_scene,
        "Read one scene in full: its action, sound, every beat with all its alternates, its shots \
         and its open notes.";
    "find" Reads read::Find => read::find,
        "Search titles, lines, alternates, notes, files and characters. Every word has to match. \
         Returns ids you can pass to the other tools.";
    "edit_script" Writes script::EditScript => script::edit_script,
        "Change scenes and beats: create, change, move, split, merge and delete. All edits in one \
         call land together or not at all, and undo as one step. They run in order. Splitting or deleting a scene needs the ids and revs of what is inside, so \
         read the scene first. Put edits that \
         belong together in one call. Never rewrite a line just to restyle it. If the director might \
         prefer their own words, use add_alternates instead.";
    "add_alternates" Writes write::AddAlternates => write::add_alternates,
        "Offer other wordings for a beat's line. The line itself stays as it is, and the director tries \
         yours out in place. This is the polite way to suggest a rewrite.";
    "list_notes" Reads read::ListNotes => read::list_notes,
        "List the notes on a project. The default is the ones waiting for work. Each says what it \
         points at. Times are frames.";
    "update_note" Writes write::UpdateNote => write::update_note,
        "Say where you are with a note. Set `working` when you start. Set `done` with a short reply \
         that says what you changed, and pass the change id so the director sees before and after. Set \
         `failed` with a reply when you can't do it.";
    "add_note" Writes write::AddNote => write::add_note,
        "Leave a note for the director on a project, scene, beat, shot or cut. It waits as a draft until they \
         send it to the crew or throw it away.";
    "list_characters" Reads read::ListCharacters => read::list_characters,
        "List the characters a project can use, with how they look, act and sound, their notes and \
         whether their likeness may be used.";
    "add_character_note" Writes write::AddCharacterNote => write::add_character_note,
        "Add something worth remembering about a character. Notes go into future prompts, so write \
         a fact, not a comment.";
    "propose_shot" Writes write::ProposeShot => write::propose_shot,
        "Plan a camera setup that covers one or more beats of a scene, or change a planned one by \
         passing its id and rev. This costs nothing. To make a take of it, price it with \
         start_job type `quote`.";
    "list_takes" Reads read::ListTakes => read::list_takes,
        "List the takes of a project or of one shot: how each was made, what it cost, and why any \
         failed. Read this before asking for another take.";
    "start_job" Writes write::StartJob => write::start_job,
        "Start work that costs nothing, and get a job id for job_status. Types and their input: \
         `quote` { items: [{ shotId, recipe: { provider, model, prompt, params: {}, \
         referenceAssetIds: [] } }] } prices takes on one provider. With `beatId` for `shotId` it \
         prices a paid voice for a line, and `prompt` is the words to say. \
         `voice` { beatId, text, voice: { engine: \"scratch\", voiceId, speed } } speaks a line, or \
         up to 2,000 characters of any words without `beatId`. \
         `render` { cutId, preset } makes a review file. \
         `export` { cutId, presets: [], audience: \"private\" | \"public\" } makes final files. \
         `panel` { cutId, seats: [] } asks the screening panel. \
         `pitch` { round, writers: [{ vendor, model }] } asks writers for pitches. \
         `write` { pitchId, keptLineIds: [] } turns a pitch into scenes, and { from: \"drafts\", \
         round } turns all pitches of a round into one script. With { from: \"idea\" | \"script\" } \
         it breaks a script the director wrote themselves into scenes, word for word. \
         { from: \"film\", add: 2, writer } adds exactly two scenes after the ones that are there, \
         and changes none of those. `writer` is the editor in the director's settings, such as \
         \"anthropic\", and nobody else is asked.";
    "job_status" Reads read::OneJob => read::job_status,
        "Check on a job: how far it is, what it made, what it cost, or why it failed. A quote shows \
         its prices here.";
    "request_spending" Writes write::RequestSpending => write::request_spending,
        "Ask the director to pay for the takes in a finished quote. Give a cap in whole credits, or whole \
         dollars when the quote is in dollars, that covers the quote, and a reason they can decide on. They approve or decline in ALM, never here. The \
         takes start by themselves once they say yes. If read_project shows an approval on the same \
         provider with something left, pass its id as approvalId instead, and the takes start without \
         asking again. A job marked `unknown` may have been charged: never replace it by asking \
         again unless the director says so.";
    "list_cuts" Reads read::ListCuts => read::list_cuts,
        "List a project's cuts, or pass cutId for one cut's sections, mix, signs and captions as JSON that \
         make_cut_version accepts.";
    "make_cut_version" Writes write::MakeCutVersion => write::make_cut_version,
        "Make a new version of a cut, with new sections, mix, signs or captions. The old version never changes. \
         Leave out what should stay the same. Nothing may go past the end of the film.";
    "history" Reads read::History => read::history,
        "See who changed an item and when, newest first. Pass a project id for the latest changes \
         anywhere in it. Each change has an id that undo takes.";
    "undo" Writes write::Undo => write::undo,
        "Take back one change that an agent made, yours or another's. Later edits to the same words \
         stop it. Undoing an undo brings the change back. The director's own changes are theirs to undo.";
}

/// For a tool that takes nothing.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[expect(
    clippy::empty_structs_with_brackets,
    reason = "without them it would be null and not an empty object"
)]
pub(super) struct Nothing {}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct InProject {
    pub(super) project_id: Uuid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Does {
    Reads,
    Writes,
}

fn describe<T: JsonSchema>(name: &str, about: &str, does: Does) -> Value {
    let settings = SchemaSettings::draft2020_12().with(|settings| {
        // Some clients don't follow references.
        settings.inline_subschemas = true;
        settings.meta_schema = None;
    });
    let mut schema = settings.into_generator().into_root_schema_for::<T>();
    schema.remove("title");
    schema.remove("description");
    json!({
        "name": name, "description": about, "inputSchema": schema,
        "annotations": {
            "readOnlyHint": does == Does::Reads, "destructiveHint": false, "openWorldHint": false
        }
    })
}

fn parse<T: DeserializeOwned>(arguments: Value) -> Result<T, Refusal> {
    serde_json::from_value(arguments)
        .map_err(|error| Refusal::invalid(format!("Those arguments don't fit: {error}.")))
}
