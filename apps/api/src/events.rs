use std::collections::{BTreeSet, VecDeque};
use std::convert::Infallible;
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use alm_core::Author;
use alm_protocol::Said;
use axum::Extension;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::Sse;
use axum::response::sse::{Event, KeepAlive};
use futures_util::{Stream, StreamExt, stream};
use serde_json::json;
use tokio::sync::{broadcast, watch};
use uuid::Uuid;

use crate::error::ApiError;
use crate::{App, Shared, access, asks, diagnostics, store};

const PING: Duration = Duration::from_secs(15);

/// Past this many missed changes, a fresh sync is cheaper than replaying them.
const MAX_GAP: i64 = 1000;

const BATCH: i64 = 50;

/// `GET /api/events`
///
/// The database is the queue. Each stream remembers the last `seq` it sent and reads on from
/// there, so a slow or returning client misses nothing and sees nothing twice.
pub(crate) async fn events(
    State(app): Shared,
    Extension(author): Extension<Author>,
    headers: HeaderMap,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let head = store::head(&mut *app.db.reader.acquire().await?).await?;
    let cursor = match headers.get("last-event-id") {
        // An id that makes no sense starts over, below.
        Some(id) => id
            .to_str()
            .ok()
            .and_then(|id| id.parse().ok())
            .unwrap_or(-1),
        None => head,
    };
    let mut asked = app.asked.subscribe();
    // One may be waiting for this page already.
    asked.mark_changed();
    let mut feed = Feed {
        settings_changed: app.settings_changed.subscribe(),
        tools_changed: app.tools.subscribe(),
        said: app.said.subscribe(),
        asked,
        asks: BTreeSet::new(),
        app,
        author,
        cursor,
        ready: VecDeque::new(),
    };
    // A client ahead of the server has seen changes that a restored backup lost. By now the server may have
    // as many again, so one that says which epoch its copies are from is believed first.
    let is_from_before = access::epoch_in(&headers).is_some_and(|epoch| epoch != feed.app.db.epoch);
    if is_from_before || !(0..=MAX_GAP).contains(&(head - feed.cursor)) || feed.cursor < 0 {
        feed.cursor = head;
        let reset = Event::default().event("reset").id(head.to_string());
        feed.ready
            .push_back(reset.data(json!({ "seq": head }).to_string()));
    }
    let ping = KeepAlive::new()
        .interval(PING)
        .event(Event::default().event("ping").data("{}"));
    let over = Arc::clone(&feed.app);
    let over = async move { over.stopped().await };
    let feed = stream::unfold(feed, Feed::next).take_until(Box::pin(over));
    Ok(Sse::new(feed).keep_alive(ping))
}

struct Feed {
    app: Arc<App>,
    author: Author,
    cursor: i64,
    ready: VecDeque<Event>,
    settings_changed: watch::Receiver<()>,
    tools_changed: watch::Receiver<()>,
    said: broadcast::Receiver<Said>,
    asked: watch::Receiver<()>,
    /// Those this page has heard.
    asks: BTreeSet<Uuid>,
}

impl Feed {
    /// Ends the stream on an error, and the client comes back with its place.
    async fn next(mut self) -> Option<(Result<Event, Infallible>, Self)> {
        loop {
            if let Some(event) = self.ready.pop_front() {
                return Some((Ok(event), self));
            }
            if let Err(error) = self.fill().await {
                self.app.db.note(&error);
                let class = diagnostics::class(&error);
                tracing::error!(%error, error_class = class, "an event stream stopped");
                return None;
            }
        }
    }

    async fn fill(&mut self) -> Result<(), sqlx::Error> {
        // Listen before reading, so a change that lands in between still wakes this stream.
        let mut changed = pin!(self.app.changed.notified());
        changed.as_mut().enable();
        let mut db = self.app.db.reader.acquire().await?;
        let missed = store::changes_after(&mut db, self.cursor, BATCH).await?;
        drop(db);
        if missed.is_empty() {
            tokio::select! {
                // It has no id, so a client that comes back asks for the changes it missed as ever.
                Ok(()) = self.settings_changed.changed() => {
                    self.ready.push_back(Event::default().event("settings").data("{}"));
                }
                // The same goes for this one.
                Ok(()) = self.tools_changed.changed() => {
                    self.ready.push_back(Event::default().event("tools").data("{}"));
                }
                // Each has all of the answer so far, so one that was missed is in the next.
                // A page that fell far behind hears so once, and then goes on with the oldest that is left.
                said = self.said.recv() => {
                    let event = said.ok().map(|said| Event::default().event("said").json_data(&said));
                    self.ready.extend(event.and_then(Result::ok));
                }
                Ok(()) = self.asked.changed() => {
                    for ask in asks::open(&self.app).await? {
                        if self.asks.insert(ask.id) {
                            let event = Event::default().event("ask").json_data(&ask);
                            self.ready.extend(event.ok());
                        }
                    }
                }
                () = changed => {}
                // Look again now and then, in case a writer went away between its commit and its wake.
                () = tokio::time::sleep(PING) => {}
            }
            return Ok(());
        }
        for mut change in missed {
            change
                .entities
                .retain(|entity| access::may_read(&self.author, entity));
            self.cursor = change.seq;
            let event = Event::default().event("change").id(change.seq.to_string());
            let event = event
                .json_data(&change)
                .map_err(|error| sqlx::Error::Encode(error.into()))?;
            self.ready.push_back(event);
        }
        Ok(())
    }
}
