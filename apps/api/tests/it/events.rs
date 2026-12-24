use std::sync::Arc;
use std::time::Duration;

use alm_protocol::ChangeEvent;
use futures_util::future::join_all;
use reqwest::Response;
use serde_json::{Value, json};
use tokio::sync::Barrier;
use uuid::Uuid;

use crate::harness::{Alm, create, note_data, patch};

/// Reads a stream of server-sent events one at a time.
pub(crate) struct Events {
    response: Response,
    text: String,
}

#[derive(Debug)]
pub(crate) struct Event {
    pub(crate) name: String,
    pub(crate) id: String,
    pub(crate) data: Value,
}

impl Events {
    pub(crate) async fn open(alm: &Alm, last: i64) -> Self {
        let request = alm.http.get(format!("{}/api/events", alm.origin));
        let request = request.header("Last-Event-ID", last);
        Self::read(request.send().await.unwrap())
    }

    pub(crate) fn read(response: Response) -> Self {
        assert_eq!(response.headers()["content-type"], "text/event-stream");
        Self {
            response,
            text: String::new(),
        }
    }

    pub(crate) async fn next(&mut self) -> Event {
        let whole = async {
            while !self.text.contains("\n\n") {
                let chunk = self
                    .response
                    .chunk()
                    .await
                    .unwrap()
                    .expect("the stream ended");
                self.text.push_str(std::str::from_utf8(&chunk).unwrap());
            }
        };
        tokio::time::timeout(Duration::from_secs(10), whole)
            .await
            .expect("no event came");
        let (event, rest) = self.text.split_once("\n\n").unwrap();
        let field = |name: &str| {
            let value = event.lines().find_map(|line| line.strip_prefix(name));
            value
                .unwrap_or_default()
                .trim_start_matches(": ")
                .to_owned()
        };
        let data = serde_json::from_str(&field("data")).unwrap();
        let event = Event {
            name: field("event"),
            id: field("id"),
            data,
        };
        self.text = String::from(rest);
        event
    }

    pub(crate) async fn change(&mut self) -> ChangeEvent {
        let event = self.next().await;
        assert_eq!(event.name, "change");
        let change: ChangeEvent = serde_json::from_value(event.data).unwrap();
        assert_eq!(event.id, change.seq.to_string());
        change
    }
}

#[sqlx::test]
async fn a_returning_client_misses_nothing_and_sees_nothing_twice() {
    const WRITERS: i64 = 8;
    const EACH: i64 = 15;
    let alm = Alm::start().await;
    let project = alm.project().await;
    let start = alm.sync("scope=studio").await.seq;

    let writers = join_all((0..WRITERS).map(|_| async {
        for _ in 0..EACH {
            let note = create(
                "note",
                Uuid::now_v7(),
                Some(project),
                note_data("draft", "owner"),
            );
            alm.change(json!([note])).await;
        }
    }));
    // Hangs up every few events and comes back with the last id it saw, as a browser does.
    let reader = async {
        let mut seen = Vec::new();
        let mut events = Events::open(&alm, start).await;
        while seen.len() < usize::try_from(WRITERS * EACH).unwrap() {
            if seen.len() % 7 == 6 {
                events = Events::open(&alm, seen[seen.len() - 1]).await;
            }
            seen.push(events.change().await.seq);
        }
        seen
    };
    let (_, seen) = tokio::join!(writers, reader);
    let expected: Vec<i64> = (start + 1..=start + WRITERS * EACH).collect();
    assert_eq!(seen, expected);
}

#[sqlx::test]
async fn a_replayed_event_shows_each_change_as_it_was() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let start = alm.sync("scope=studio").await.seq;
    for (rev, line) in [(1, "One"), (2, "Two")] {
        alm.change(json!([patch(story.beat, rev, json!({ "line": line }))]))
            .await;
    }
    let mut events = Events::open(&alm, start).await;
    for line in ["One", "Two"] {
        assert_eq!(events.change().await.entities[0].data["line"], line);
    }
}

#[sqlx::test]
async fn a_client_too_far_behind_or_ahead_starts_over() {
    let alm = Alm::start().await;
    let project = alm.project().await;
    sqlx::query(
        "with recursive old (n) as (select 2 union all select n + 1 from old where n < 1500)
         insert into changes (seq, id, label, author, at)
         select n, format('00000000-0000-7000-8000-%012d', n), 'Old',
             '{\"type\":\"owner\",\"name\":\"Director\"}', 0
         from old",
    )
    .execute(&alm.db.writer)
    .await
    .unwrap();
    for lost in [1, 99_999] {
        let mut events = Events::open(&alm, lost).await;
        let reset = events.next().await;
        assert_eq!(
            (reset.name.as_str(), &reset.data),
            ("reset", &json!({ "seq": 1500 }))
        );
        let note = create(
            "note",
            Uuid::now_v7(),
            Some(project),
            note_data("draft", "owner"),
        );
        let seq = alm.change(json!([note])).await.seq;
        assert_eq!(events.change().await.seq, seq);
        sqlx::query("delete from revisions where seq > 1500")
            .execute(&alm.db.writer)
            .await
            .unwrap();
        sqlx::query("delete from changes where seq > 1500")
            .execute(&alm.db.writer)
            .await
            .unwrap();
    }
}

#[sqlx::test]
async fn sync_sends_the_right_things() {
    let alm = Alm::start().await;
    let story = alm.story().await;
    let (open, seen) = (Uuid::now_v7(), Uuid::now_v7());
    let note = |id, state| create("note", id, Some(story.project), note_data(state, "owner"));
    alm.change(json!([note(open, "queued"), note(seen, "queued")]))
        .await;
    let mut rev = 1;
    for state in ["sent", "working", "done"] {
        alm.change(json!([patch(seen, rev, json!({ "state": state }))]))
            .await;
        rev += 1;
    }
    let before = alm.sync("scope=studio").await.seq;
    alm.change(json!([patch(seen, rev, json!({ "state": "seen" }))]))
        .await;
    alm.change(json!([{ "op": "delete", "id": story.beat, "baseRev": 1 }]))
        .await;

    let ids = |all: alm_protocol::Entities| all.entities.iter().map(|e| e.id).collect::<Vec<_>>();
    assert_eq!(ids(alm.sync("scope=studio").await), [story.project, open]);
    assert_eq!(
        ids(alm.sync(&format!("scope=studio&since={before}")).await),
        [seen]
    );
    let project = format!("scope=project&project={}", story.project);
    assert_eq!(
        ids(alm.sync(&project).await),
        [story.project, story.scene, open, seen]
    );
    assert_eq!(
        ids(alm.sync(&format!("{project}&since={before}")).await),
        [seen, story.beat]
    );
}

/// A change that commits while a sync is reading is in both halves of the answer or in neither.
#[sqlx::test]
async fn a_sync_is_one_moment() {
    let pause = Arc::new(Barrier::new(2));
    let alm = Alm::start_with(|config| config.sync_pause = Some(Arc::clone(&pause))).await;
    let story = alm.story().await;
    // Holds a sync between its two reads for as long as this takes.
    let sync_around = async |meanwhile: Option<Value>| {
        let held = async {
            pause.wait().await;
            if let Some(ops) = meanwhile {
                alm.change(ops).await;
            }
            pause.wait().await;
        };
        tokio::join!(alm.sync("scope=studio"), held).0
    };
    let before = sync_around(None).await;
    let late = json!([patch(story.project, 1, json!({ "title": "Late" }))]);
    assert_eq!(sync_around(Some(late)).await, before);
    let after = sync_around(None).await;
    assert_eq!((after.seq, after.entities[0].rev), (before.seq + 1, 2));
    assert_eq!(after.entities[0].id, story.project);
}
