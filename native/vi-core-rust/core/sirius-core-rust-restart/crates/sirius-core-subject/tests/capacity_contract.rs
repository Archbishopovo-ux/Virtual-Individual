//! Targeted regressions for #264 review comment 7885263833:
//! 1) receipt capacity is checked before a dispatch permit is issued;
//!    entry-count full vs byte-cap full vs candidate oversize are distinct;
//!    last-slot races and multi-turn in-flight release are covered.
//! 2) committed receipts and the session dedup watermark stay separate.
//! Synthetic store and fake authorization only; no transport/filesystem.

use sirius_core_subject::{
    restart::{Decision as D, RestartAdapter as A, SnapshotStore},
    Authority, State, TurnKey,
};

#[derive(Clone, Default)]
struct Ram(Option<Vec<u8>>, usize);

impl SnapshotStore for Ram {
    type Error = ();
    fn load(&mut self) -> Result<Option<Vec<u8>>, ()> {
        Ok(self.0.clone())
    }
    fn replace(&mut self, b: &[u8]) -> Result<(), ()> {
        self.1 += b.len();
        self.0 = Some(b.to_vec());
        Ok(())
    }
}

fn good() -> Authority {
    Authority::new("alpha", "actor-test", 7).unwrap()
}

fn key(n: u64) -> TurnKey {
    TurnKey::new("same-session", n).unwrap()
}

fn start<S: SnapshotStore>(a: &mut A<S>, n: u64) {
    assert_eq!(a.register(key(n), good()), D::Registered);
    assert_eq!(a.dispatch(&key(n)), D::DispatchPermit);
}

fn finish<S: SnapshotStore>(a: &mut A<S>, n: u64, val: &str) {
    assert_eq!(
        a.complete(&key(n), Some(&good()), val.into()),
        D::Settled(State::Committed)
    );
}

#[test]
fn entry_count_full_is_refused_before_dispatch_and_keeps_receipts_and_watermark_separate() {
    let mut a = A::initialize(Ram::default()).unwrap();
    for n in 1..=4096 {
        start(&mut a, n);
        finish(&mut a, n, "x");
    }
    let cap = a.receipt_capacity();
    assert_eq!(cap.receipts, 4096);
    assert_eq!(cap.reserved, 0);
    assert_eq!(cap.max_receipts, 4096);
    assert!(cap.snapshot_bytes <= cap.max_snapshot_bytes);

    // Next turn is refused at registration, before any watermark advance or
    // dispatch permission; no Limit-at-complete / Retired-after-reopen.
    assert_eq!(a.register(key(4097), good()), D::LimitEntries);
    assert_eq!(a.dispatch(&key(4097)), D::Unknown);
    assert!(a.committed(&key(4097)).is_none());

    let mut b = A::reopen(a.into_store()).unwrap();
    // Committed receipts and dedup watermark still work independently.
    assert_eq!(b.committed(&key(1)), Some("x"));
    assert_eq!(b.committed(&key(4096)), Some("x"));
    assert_eq!(b.register(key(1), good()), D::Existing(State::Committed));
    assert_eq!(
        b.complete(&key(1), Some(&good()), "overwrite".into()),
        D::Existing(State::Committed)
    );
    assert_eq!(b.committed(&key(1)), Some("x"));
    // Refused ordinal 4097 never became a retirable watermark entry.
    assert_eq!(b.register(key(4097), good()), D::LimitEntries);
    assert_eq!(b.dispatch(&key(4097)), D::Unknown);
}

#[test]
fn last_slot_race_and_multi_inflight_release() {
    // 4,095 committed receipts: exactly one receipt slot remains.
    let mut a = A::initialize(Ram::default()).unwrap();
    for n in 1..=4095 {
        start(&mut a, n);
        finish(&mut a, n, "x");
    }
    assert_eq!(a.register(key(5000), good()), D::Registered);
    assert_eq!(a.register(key(5001), good()), D::Registered);
    // First dispatcher takes the reservation for the last slot; the second
    // competitor is refused before any dispatch permit.
    assert_eq!(a.dispatch(&key(5000)), D::DispatchPermit);
    assert_eq!(a.dispatch(&key(5001)), D::LimitEntries);
    assert_eq!(a.receipt_capacity().reserved, 1);
    // Cancelling the in-flight turn releases its reservation; the waiting
    // registered turn can then be admitted and committed.
    assert_eq!(a.cancel(&key(5000)), D::Settled(State::Cancelled));
    assert_eq!(a.receipt_capacity().reserved, 0);
    assert_eq!(a.dispatch(&key(5001)), D::DispatchPermit);
    finish(&mut a, 5001, "last");
    assert_eq!(a.receipt_capacity().receipts, 4096);
    assert_eq!(a.receipt_capacity().reserved, 0);
    let mut b = A::reopen(a.into_store()).unwrap();
    assert_eq!(b.committed(&key(5001)), Some("last"));
    assert_eq!(b.committed(&key(5000)), None);
    assert_eq!(b.committed(&key(4095)), Some("x"));
    assert_eq!(b.register(key(5002), good()), D::LimitEntries);

    // Multi-turn in-flight release: two slots free, three turns compete.
    let mut c = A::initialize(Ram::default()).unwrap();
    for n in 1..=4094 {
        start(&mut c, n);
        finish(&mut c, n, "x");
    }
    assert_eq!(c.register(key(6000), good()), D::Registered);
    assert_eq!(c.register(key(6001), good()), D::Registered);
    assert_eq!(c.register(key(6002), good()), D::Registered);
    assert_eq!(c.dispatch(&key(6000)), D::DispatchPermit);
    assert_eq!(c.dispatch(&key(6001)), D::DispatchPermit);
    assert_eq!(c.dispatch(&key(6002)), D::LimitEntries);
    assert_eq!(c.receipt_capacity().reserved, 2);
    // One in-flight turn completes (reservation becomes a receipt), the
    // other is cancelled (reservation fully released).
    finish(&mut c, 6000, "a");
    assert_eq!(c.dispatch(&key(6002)), D::LimitEntries);
    assert_eq!(c.cancel(&key(6001)), D::Settled(State::Cancelled));
    assert_eq!(c.dispatch(&key(6002)), D::DispatchPermit);
    finish(&mut c, 6002, "c");
    assert_eq!(c.receipt_capacity().receipts, 4096);
    let mut d = A::reopen(c.into_store()).unwrap();
    assert_eq!(d.committed(&key(6000)), Some("a"));
    assert_eq!(d.committed(&key(6002)), Some("c"));
    assert_eq!(d.committed(&key(6001)), None);
    assert_eq!(d.register(key(6003), good()), D::LimitEntries);
}

#[test]
fn byte_overflow_candidate_limit_is_distinct_and_recoverable() {
    let mut a = A::initialize(Ram::default()).unwrap();
    let large = "x".repeat(32_768);
    for n in 1..=127 {
        start(&mut a, n);
        finish(&mut a, n, &large);
    }
    // A minimal (empty) receipt still fits in the remaining bytes, so the
    // 128th turn is admitted and gets its single dispatch permit.
    assert_eq!(a.register(key(128), good()), D::Registered);
    assert_eq!(a.dispatch(&key(128)), D::DispatchPermit);
    assert_eq!(a.receipt_capacity().reserved, 1);
    // The large candidate itself exceeds the byte cap: candidate-specific
    // Limit, no commit, turn stays Active + dispatched with reservation held.
    assert_eq!(
        a.complete(&key(128), Some(&good()), large.clone()),
        D::Limit
    );
    assert!(a.committed(&key(128)).is_none());
    assert_eq!(a.receipt_capacity().reserved, 1);
    // Recoverable: the same turn can retry with a smaller value, and no
    // second dispatch permit is needed or granted.
    assert_eq!(a.dispatch(&key(128)), D::AlreadyDispatched);
    finish(&mut a, 128, "smaller");
    assert_eq!(a.receipt_capacity().reserved, 0);
    assert_eq!(a.receipt_capacity().receipts, 128);
    let b = A::reopen(a.into_store()).unwrap();
    assert_eq!(b.committed(&key(128)), Some("smaller"));
    assert_eq!(b.committed(&key(1)), Some(large.as_str()));
}

#[test]
fn byte_cap_full_is_refused_before_dispatch_separately_and_releases_inflight() {
    let mut a = A::initialize(Ram::default()).unwrap();
    let large = "x".repeat(32_768);
    for n in 1..=127 {
        start(&mut a, n);
        finish(&mut a, n, &large);
    }
    // Fill remaining bytes so exactly 40 bytes of snapshot headroom remain.
    let cap = a.receipt_capacity();
    let per_receipt_overhead = 4 + "same-session".len() + 8 + 4; // 28
    let remaining = cap.max_snapshot_bytes - cap.snapshot_bytes;
    assert!(remaining > per_receipt_overhead + 40);
    let filler_len = remaining - 40 - per_receipt_overhead;
    assert!(filler_len <= 32_768);
    start(&mut a, 128);
    finish(&mut a, 128, &"f".repeat(filler_len));
    assert_eq!(
        a.receipt_capacity().max_snapshot_bytes - a.receipt_capacity().snapshot_bytes,
        40
    );
    assert!(a.receipt_capacity().receipts < 4096);
    // Two turns are registered while both fit individually (28-byte empty
    // receipt). The first dispatch reserves 28 bytes; the second dispatch is
    // refused with LimitBytes (not LimitEntries) before any permit.
    assert_eq!(a.register(key(129), good()), D::Registered);
    assert_eq!(a.register(key(130), good()), D::Registered);
    assert_eq!(a.dispatch(&key(129)), D::DispatchPermit);
    assert_eq!(a.dispatch(&key(130)), D::LimitBytes);
    assert_eq!(a.receipt_capacity().reserved, 1);
    // Cancelling the in-flight turn releases its byte reservation.
    assert_eq!(a.cancel(&key(129)), D::Settled(State::Cancelled));
    assert_eq!(a.dispatch(&key(130)), D::DispatchPermit);
    // Remaining 40 bytes admit only a tiny candidate.
    assert_eq!(
        a.complete(&key(130), Some(&good()), "x".repeat(13)),
        D::Limit
    );
    finish(&mut a, 130, "x");
    let mut b = A::reopen(a.into_store()).unwrap();
    assert_eq!(b.committed(&key(130)), Some("x"));
    assert_eq!(b.committed(&key(128)), Some("f".repeat(filler_len).as_str()));
    // No byte headroom for even an empty receipt: refused before registration,
    // and the refused ordinal did not advance the watermark.
    assert_eq!(b.register(key(131), good()), D::LimitBytes);
    assert_eq!(b.dispatch(&key(131)), D::Unknown);
    let mut c = A::reopen(b.into_store()).unwrap();
    assert_eq!(c.register(key(131), good()), D::LimitBytes);
    assert_eq!(c.receipt_capacity().receipts, 129);
}