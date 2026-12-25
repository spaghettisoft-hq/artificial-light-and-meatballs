//! Keeps the studio's lock for as long as a request still works in its folders.
//!
//! A server that stops waits only a moment for its requests. One that takes longer goes on, and could write in
//! a folder that another server has by then. So each request holds the lock, and it goes with the last of them.

use std::io;
use std::sync::Arc;

use axum::extract::{Request, State};
use axum::middleware::Next;
use axum::response::Response;
use tokio::sync::{OwnedRwLockReadGuard, RwLock};
use tokio::task::spawn_blocking;

use crate::error::ApiError;
use crate::recovery::Lock;

/// The lock. Requests share it as readers do, and only its end is a write.
#[derive(Debug, Clone)]
pub(crate) struct Hold(Arc<RwLock<Option<Lock>>>);

tokio::task_local! {
    /// What the request that runs here holds.
    static HELD: Arc<OwnedRwLockReadGuard<Option<Lock>>>;
}

impl Hold {
    pub(crate) fn new(lock: Lock) -> Self {
        Self(Arc::new(RwLock::new(Some(lock))))
    }

    /// Lets nobody else in, waits for whoever still holds it, and then lets go of the data folder.
    pub(crate) async fn let_go(&self) {
        drop(self.0.write().await.take());
    }
}

/// Around every request.
pub(crate) async fn keep(
    State(Hold(lock)): State<Hold>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let held = lock.try_read_owned().ok();
    let held = held.filter(|held| held.is_some());
    let held = Arc::new(held.ok_or(ApiError::Stopping)?);
    Ok(HELD.scope(held, next.run(request)).await)
}

/// Works with files on a thread of its own. Such work goes on when the client hangs up and its request is
/// dropped, so it holds the lock by itself.
pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    let held = HELD.try_with(Arc::clone).ok();
    let work = move || {
        let done = work();
        drop(held);
        done
    };
    spawn_blocking(work).await.map_err(io::Error::other)?
}

#[cfg(test)]
mod tests {
    use std::sync::{Mutex, mpsc};
    use std::time::Duration;

    use axum::body::Body;
    use axum::http::StatusCode;
    use axum::routing::get;
    use axum::{Router, middleware};
    use tokio::time::timeout;
    use tower::ServiceExt;

    use super::*;

    /// The client hangs up while its file is being written, and the server stops right then.
    #[tokio::test]
    async fn the_folder_stays_locked_until_the_last_write_is_over() {
        let folder = tempfile::tempdir().unwrap();
        let hold = Hold::new(Lock::try_take(folder.path()).unwrap().unwrap());
        let (started, starts) = mpsc::channel();
        let (finish, finishes) = mpsc::channel::<()>();
        let work = move || {
            started.send(()).unwrap();
            finishes.recv().map_err(io::Error::other)
        };
        let work = Arc::new(Mutex::new(Some(work)));
        let write = async move || {
            let work = work.lock().unwrap().take().unwrap();
            blocking(work).await.map_err(ApiError::from)
        };
        let router = Router::new()
            .route("/", get(write))
            .layer(middleware::from_fn_with_state(hold.clone(), keep));
        let ask = || router.clone().oneshot(Request::new(Body::empty()));

        let request = tokio::spawn(ask());
        spawn_blocking(move || starts.recv().unwrap())
            .await
            .unwrap();
        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());
        let mut end = Box::pin(hold.let_go());
        let early = timeout(Duration::from_millis(100), &mut end).await;
        assert!(early.is_err(), "it didn't wait for the write");
        assert!(Lock::try_take(folder.path()).unwrap().is_none());
        // Nobody new gets in, before the end and after it.
        let late = ask().await.unwrap();
        assert_eq!(late.status(), StatusCode::SERVICE_UNAVAILABLE);
        finish.send(()).unwrap();
        end.await;
        assert!(Lock::try_take(folder.path()).unwrap().is_some());
        let late = ask().await.unwrap();
        assert_eq!(late.status(), StatusCode::SERVICE_UNAVAILABLE);
    }
}
