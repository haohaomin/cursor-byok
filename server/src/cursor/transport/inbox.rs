//! Orders Bidi messages by append sequence number.

use std::collections::BTreeMap;
use tokio::time::{Duration, Instant};

pub(crate) const APPEND_WAIT: Duration = Duration::from_secs(30);

pub struct OrderedInbox<T> {
    next: i64,
    pending: BTreeMap<i64, T>,
    gap_deadline: Option<Instant>,
}

impl<T> OrderedInbox<T> {
    pub fn starting_at(next: i64) -> Self {
        Self {
            next,
            pending: BTreeMap::new(),
            gap_deadline: None,
        }
    }

    pub fn push(&mut self, seqno: i64, value: T) -> Vec<(i64, T)> {
        if seqno < self.next || self.pending.contains_key(&seqno) {
            return Vec::new();
        }
        self.pending.insert(seqno, value);
        let mut ready = Vec::new();
        while let Some(value) = self.pending.remove(&self.next) {
            ready.push((self.next, value));
            self.next = self.next.saturating_add(1);
        }
        // Later appends and duplicates cannot extend the same gap. A different
        // missing sequence gets its own deadline only once the inbox advances.
        if self.pending.is_empty() {
            self.gap_deadline = None;
        } else if self.gap_deadline.is_none() || !ready.is_empty() {
            self.gap_deadline = Some(Instant::now() + APPEND_WAIT);
        }
        ready
    }

    pub(crate) fn gap(&self) -> Option<(i64, Instant)> {
        self.gap_deadline.map(|deadline| (self.next, deadline))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_gap_only_renews_when_the_missing_sequence_changes() {
        let mut inbox = OrderedInbox::starting_at(0);
        assert!(inbox.push(1, "one").is_empty());
        let first = inbox.gap().unwrap();
        tokio::time::advance(Duration::from_secs(11)).await;
        assert!(inbox.push(1, "duplicate").is_empty());
        assert!(inbox.push(3, "three").is_empty());
        assert_eq!(inbox.gap(), Some(first));
        assert_eq!(inbox.push(0, "zero"), [(0, "zero"), (1, "one")]);
        assert_eq!(inbox.gap(), Some((2, Instant::now() + APPEND_WAIT)));
        assert_eq!(inbox.push(2, "two"), [(2, "two"), (3, "three")]);
        assert_eq!(inbox.gap(), None);
    }
}
