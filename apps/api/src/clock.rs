//! The one clock of the server. Every deadline is measured by it.

use std::sync::{Arc, Mutex, PoisonError};

use time::OffsetDateTime;

/// The time of this machine, or in a test the time that it says.
#[derive(Debug, Clone, Default)]
pub struct Clock {
    by_hand: Option<Arc<Mutex<OffsetDateTime>>>,
}

impl Clock {
    /// A clock that stands still until somebody sets it. A clone of it shows the same time.
    pub fn by_hand(at: OffsetDateTime) -> Self {
        Self {
            by_hand: Some(Arc::new(Mutex::new(at))),
        }
    }

    /// Changes the time of a clock that is set by hand. This machine's own can't be changed.
    pub fn set(&self, at: OffsetDateTime) {
        if let Some(by_hand) = &self.by_hand {
            *by_hand.lock().unwrap_or_else(PoisonError::into_inner) = at;
        }
    }

    /// In whole microseconds, which is as fine as the database stores it. So an answer has the same
    /// time as every later one.
    pub fn now(&self) -> OffsetDateTime {
        #[expect(
            clippy::disallowed_methods,
            reason = "this is the one place that reads it"
        )]
        let now = self
            .by_hand
            .as_ref()
            .map_or_else(OffsetDateTime::now_utc, |by_hand| {
                *by_hand.lock().unwrap_or_else(PoisonError::into_inner)
            });
        now.truncate_to_microsecond()
    }
}

#[cfg(test)]
mod tests {
    use time::Duration;

    use super::*;

    #[test]
    fn a_clock_set_by_hand_shows_whole_microseconds_everywhere() {
        let clock = Clock::by_hand(OffsetDateTime::UNIX_EPOCH);
        let same = clock.clone();
        clock.set(OffsetDateTime::UNIX_EPOCH + Duration::nanoseconds(1_999));
        assert_eq!(
            same.now(),
            OffsetDateTime::UNIX_EPOCH + Duration::microseconds(1)
        );
        assert_eq!(Clock::default().now().nanosecond() % 1000, 0);
    }
}
