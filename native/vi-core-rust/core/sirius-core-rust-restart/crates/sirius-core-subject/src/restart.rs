//! Synthetic adapter for review. No transport, filesystem or authentication implementation.
//! `SnapshotStore` is the single-owner atomic storage boundary supplied by the caller.

use super::{Authority, Ledger, Outcome, State, TurnKey};
use std::collections::{BTreeMap, HashSet};

const MAGIC: &[u8] = b"VICORE-SUBJECT-02\0";
const MAGIC_ATTEST: &[u8] = b"VICORE-SUBJECT-03\0";
const MAX_ENTRIES: usize = 4096;
const MAX_ATTESTATIONS: usize = 64;
const MAX_SESSION: usize = 1024;
const MAX_CANDIDATE: usize = 32768;
const MAX_BYTES: usize = 4 * 1024 * 1024;
/// Largest encoded snapshot the deterministic encoder admits (headroom for
/// the final length prefixes/ordinal fields).
const MAX_ENCODED_BYTES: usize = MAX_BYTES - 16;

pub trait SnapshotStore {
    type Error;
    fn load(&mut self) -> Result<Option<Vec<u8>>, Self::Error>;
    /// Replace the old snapshot in full. Success acknowledges storage; error has
    /// an unknown outcome and the caller must stop this adapter.
    fn replace(&mut self, snapshot: &[u8]) -> Result<(), Self::Error>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenError {
    Missing,
    AlreadyExists,
    InvalidSnapshot,
    Storage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Registered,
    DispatchPermit,
    Existing(State),
    AlreadyDispatched,
    Retired,
    Unknown,
    NotDispatched,
    Settled(State),
    AckIgnored,
    /// Candidate-specific limit at completion: the candidate is too large or
    /// the snapshot cannot hold this particular value. The turn remains
    /// dispatched and Active, so retrying the same turn with a smaller
    /// candidate is allowed (recoverable).
    Limit,
    /// Entry-count capacity is exhausted before dispatch (no permit issued).
    /// Receipts are append-only, so this is not recoverable by a smaller value.
    LimitEntries,
    /// Snapshot byte capacity cannot admit even an empty receipt before
    /// dispatch (no permit issued). Distinct from `LimitEntries`.
    LimitBytes,
    StorageStopped,
    /// A Host-trust completion attestation is durably recorded for this turn.
    Attested,
    /// A second attestation for the same turn disagrees with the first.
    AttestationConflict,
}

/// Read-only view of durable receipt capacity and in-flight reservations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReceiptCapacity {
    pub receipts: usize,
    pub reserved: usize,
    pub max_receipts: usize,
    pub snapshot_bytes: usize,
    pub max_snapshot_bytes: usize,
}

type SessionWatermarks = BTreeMap<String, u64>;
type Receipts = BTreeMap<(String, u64), String>;
type Attestations = BTreeMap<(String, u64), CompletionAttestation>;

/// Durable completion fact received from the Host trust chain before `/complete`.
/// It is not a receipt: only `/complete` with the same principal/candidate may
/// convert it into a committed receipt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompletionAttestation {
    pub principal: String,
    pub projection: String,
    pub candidate: String,
}

#[derive(Clone, Default)]
struct Snapshot {
    watermark: SessionWatermarks,
    receipts: Receipts,
    attestations: Attestations,
}

pub struct RestartAdapter<S> {
    store: S,
    snap: Snapshot,
    ledger: Ledger,
    dispatched: HashSet<TurnKey>,
    stopped: bool,
}

impl<S: SnapshotStore> RestartAdapter<S> {
    /// Do not call on restart: an absent snapshot there must fail closed instead.
    pub fn initialize(mut store: S) -> Result<Self, OpenError> {
        if store.load().map_err(|_| OpenError::Storage)?.is_some() {
            return Err(OpenError::AlreadyExists);
        }
        let snapshot = Snapshot::default();
        store
            .replace(&snapshot.encode().ok_or(OpenError::InvalidSnapshot)?)
            .map_err(|_| OpenError::Storage)?;
        Ok(Self::opened(store, snapshot))
    }

    pub fn reopen(mut store: S) -> Result<Self, OpenError> {
        let bytes = store
            .load()
            .map_err(|_| OpenError::Storage)?
            .ok_or(OpenError::Missing)?;
        let snap = Snapshot::decode(&bytes).ok_or(OpenError::InvalidSnapshot)?;
        Ok(Self::opened(store, snap))
    }

    fn opened(store: S, snap: Snapshot) -> Self {
        Self {
            store,
            snap,
            ledger: Ledger::default(),
            dispatched: HashSet::new(),
            stopped: false,
        }
    }

    pub fn register(&mut self, key: TurnKey, authority: Authority) -> Decision {
        if self.stopped {
            return Decision::StorageStopped;
        }
        if self.ledger.state(&key).is_some() {
            return map(self.ledger.begin(key, authority));
        }
        let prior = self.lookup(&key);
        if prior != Decision::Unknown {
            return prior;
        }
        let mut next = self.snap.clone();
        next.watermark.insert(key.session.clone(), key.ordinal);
        // Admission is atomic with registration: if no persistable receipt can
        // be admitted for this turn, refuse before any watermark advance or
        // dispatch permission so a refused ordinal cannot become Retired.
        if let Err(reason) = self.check_receipt_capacity(&next, &key) {
            return reason;
        }
        if let Err(reason) = self.install(next) {
            return reason;
        }
        debug_assert!(self.ledger.state(&key).is_none());
        self.ledger.begin(key, authority);
        Decision::Registered
    }

    /// The only outgoing dispatch permission. The caller may act on it once;
    /// this method never calls or retries a transport. A receipt slot and the
    /// minimal byte footprint for an empty receipt are reserved here; any
    /// failure to guarantee persistence refuses the permit before dispatch.
    pub fn dispatch(&mut self, key: &TurnKey) -> Decision {
        match self.lookup(key) {
            Decision::Existing(State::Active) => {
                if self.dispatched.contains(key) {
                    return Decision::AlreadyDispatched;
                }
                let base = self.snap.clone();
                if let Err(reason) = self.check_receipt_capacity(&base, key) {
                    return reason;
                }
                if self.dispatched.insert(key.clone()) {
                    Decision::DispatchPermit
                } else {
                    Decision::AlreadyDispatched
                }
            }
            other => other,
        }
    }

    /// Persist a Host-turn completion fact before `/complete` is attempted.
    /// The fact is bound to the registered identity, projection and candidate;
    /// it never commits a receipt by itself.
    pub fn attest(
        &mut self,
        key: &TurnKey,
        authority: &Authority,
        projection: &str,
        candidate: String,
    ) -> Decision {
        if self.stopped {
            return Decision::StorageStopped;
        }
        if projection.len() != 64 || !projection.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Decision::Limit;
        }
        let pair = (key.session.clone(), key.ordinal);
        match self.lookup(key) {
            Decision::Existing(State::Committed) => Decision::Existing(State::Committed),
            Decision::Attested => {
                let existing = self.snap.attestations.get(&pair);
                match existing {
                    Some(a)
                        if a.principal == authority.principal
                            && a.projection == projection
                            && a.candidate == candidate =>
                    {
                        Decision::Attested
                    }
                    _ => Decision::AttestationConflict,
                }
            }
            Decision::Existing(State::Active) => {
                if !self.dispatched.contains(key) {
                    return Decision::NotDispatched;
                }
                let evidence = self.ledger.observe(key, Some(authority));
                if evidence != Outcome::Unchanged(State::Active) {
                    return map(evidence);
                }
                if let Some(existing) = self.snap.attestations.get(&pair) {
                    if existing.principal == authority.principal
                        && existing.projection == projection
                        && existing.candidate == candidate
                    {
                        return Decision::Attested;
                    }
                    return Decision::AttestationConflict;
                }
                if self.snap.attestations.len() >= MAX_ATTESTATIONS {
                    return Decision::LimitEntries;
                }
                let mut next = self.snap.clone();
                next.attestations.insert(
                    pair,
                    CompletionAttestation {
                        principal: authority.principal.clone(),
                        projection: projection.to_owned(),
                        candidate,
                    },
                );
                if let Err(reason) = self.install(next) {
                    return reason;
                }
                Decision::Attested
            }
            other => other,
        }
    }

    /// Legacy cancel acknowledgement only identifies a session; it cannot
    /// register a turn or stand in for the trusted local cancellation event.
    pub fn transport_cancel_ack(&self, _session_id: &str) -> Decision {
        if self.stopped {
            Decision::StorageStopped
        } else {
            Decision::AckIgnored
        }
    }

    pub fn cancel(&mut self, key: &TurnKey) -> Decision {
        let prior = self.lookup(key);
        let result = if matches!(prior, Decision::Existing(State::Active)) {
            map(self.ledger.cancel(key))
        } else {
            prior
        };
        if let Err(reason) = self.clear_attestation(key) {
            return reason;
        }
        result
    }

    pub fn revoke(&mut self, key: &TurnKey) -> Decision {
        let prior = self.lookup(key);
        let result = if matches!(prior, Decision::Existing(State::Active)) {
            map(self.ledger.revoke(key))
        } else {
            prior
        };
        if let Err(reason) = self.clear_attestation(key) {
            return reason;
        }
        result
    }

    fn clear_attestation(&mut self, key: &TurnKey) -> Result<(), Decision> {
        let pair = (key.session.clone(), key.ordinal);
        if !self.snap.attestations.contains_key(&pair) {
            return Ok(());
        }
        let mut next = self.snap.clone();
        next.attestations.remove(&pair);
        self.install(next)
    }

    pub fn observe(&mut self, key: &TurnKey, authority: Option<&Authority>) -> Decision {
        if matches!(self.lookup(key), Decision::Existing(State::Active)) {
            return map(self.ledger.observe(key, authority));
        }
        self.lookup(key)
    }

    pub fn complete(
        &mut self,
        key: &TurnKey,
        authority: Option<&Authority>,
        candidate: String,
    ) -> Decision {
        let prior = self.lookup(key);
        if prior == Decision::Attested {
            let pair = (key.session.clone(), key.ordinal);
            let Some(attested) = self.snap.attestations.get(&pair).cloned() else {
                return Decision::Retired;
            };
            let Some(current) = authority else {
                return Decision::AttestationConflict;
            };
            if attested.principal != current.principal || attested.candidate != candidate {
                return Decision::AttestationConflict;
            }
            let mut next = self.snap.clone();
            next.attestations.remove(&pair);
            next.receipts
                .insert(pair, candidate);
            if let Err(reason) = self.install(next) {
                return reason;
            }
            return Decision::Settled(State::Committed);
        }
        if prior != Decision::Existing(State::Active) {
            return prior;
        }
        if !self.dispatched.contains(key) {
            return Decision::NotDispatched;
        }
        let evidence = self.ledger.observe(key, authority);
        if evidence != Outcome::Unchanged(State::Active) {
            return map(evidence);
        }
        let pair = (key.session.clone(), key.ordinal);
        if let Some(attested) = self.snap.attestations.get(&pair) {
            let Some(current) = authority else {
                return Decision::AttestationConflict;
            };
            if attested.principal != current.principal || attested.candidate != candidate {
                return Decision::AttestationConflict;
            }
        }
        let mut next = self.snap.clone();
        next.attestations.remove(&pair);
        next.receipts
            .insert(pair, candidate.clone());
        if let Err(reason) = self.install(next) {
            return reason;
        }
        let result = map(self.ledger.commit(key, authority, candidate));
        debug_assert_eq!(result, Decision::Settled(State::Committed));
        result
    }

    pub fn committed(&self, key: &TurnKey) -> Option<&str> {
        if self.stopped {
            return None;
        }
        self.snap
            .receipts
            .get(&(key.session.clone(), key.ordinal))
            .map(String::as_str)
    }

    /// Read the latest durable receipt strictly before this ordinal, within the exact session.
    /// No new writer, no in-flight or retired turn masquerades as a completion.
    pub fn previous_committed(&self, key: &TurnKey) -> Option<(u64, &str)> {
        if self.stopped { return None; }
        self.snap.receipts
            .range((key.session.clone(), 0)..(key.session.clone(), key.ordinal))
            .next_back()
            .map(|((_, ordinal), receipt)| (*ordinal, receipt.as_str()))
    }

    pub fn into_store(self) -> S {
        self.store
    }

    /// Receipt slots and bytes in use, plus in-flight reservations. Committed
    /// receipts (durable credentials) and the session dedup watermark stay
    /// separate: only receipts consume receipt slots; the watermark only
    /// retires ordinals.
    pub fn receipt_capacity(&self) -> ReceiptCapacity {
        ReceiptCapacity {
            receipts: self.snap.receipts.len(),
            reserved: self.reserved_keys().len(),
            max_receipts: MAX_ENTRIES,
            snapshot_bytes: encoded_len(&self.snap).unwrap_or(0),
            max_snapshot_bytes: MAX_ENCODED_BYTES,
        }
    }

    /// Keys that were dispatched while Active and have not yet settled or been
    /// cancelled/revoked/conflicted. Their receipt slot stays reserved until
    /// they leave Active (commit converts the reservation into a receipt).
    fn reserved_keys(&self) -> Vec<&TurnKey> {
        self.dispatched
            .iter()
            .filter(|key| {
                matches!(self.ledger.state(key), Some(State::Active))
                    && !self
                        .snap
                        .receipts
                        .contains_key(&(key.session.clone(), key.ordinal))
            })
            .collect()
    }

    /// Admission check used before registration and before a dispatch permit:
    /// account for one empty receipt for every outstanding in-flight
    /// reservation plus the candidate key. Entry-count exhaustion and byte-cap
    /// exhaustion are reported separately. Uses the exact encoder length rules
    /// without cloning or allocating a projected snapshot.
    fn check_receipt_capacity(&self, base: &Snapshot, key: &TurnKey) -> Result<(), Decision> {
        let mut count = base.receipts.len();
        let mut bytes = encoded_len(base).ok_or(Decision::Limit)?;
        let mut pending: Vec<(String, u64)> = Vec::new();
        let mut candidates: Vec<(&str, u64)> = self
            .dispatched
            .iter()
            .filter(|key| {
                matches!(self.ledger.state(key), Some(State::Active))
                    && !self
                        .snap
                        .receipts
                        .contains_key(&(key.session.clone(), key.ordinal))
            })
            .map(|key| (key.session.as_str(), key.ordinal))
            .collect();
        candidates.push((key.session.as_str(), key.ordinal));
        for (session, ordinal) in candidates {
            if base
                .receipts
                .contains_key(&(session.to_owned(), ordinal))
                || pending
                    .iter()
                    .any(|(seen_session, seen_ordinal)| seen_session == session && *seen_ordinal == ordinal)
            {
                continue;
            }
            if session.len() > MAX_SESSION {
                return Err(Decision::Limit);
            }
            // 4-byte string length + session + 8-byte ordinal + 4-byte value
            // length + empty value = 16 + session length.
            count += 1;
            bytes = bytes
                .checked_add(16 + session.len())
                .ok_or(Decision::LimitBytes)?;
            pending.push((session.to_owned(), ordinal));
        }
        if count > MAX_ENTRIES {
            return Err(Decision::LimitEntries);
        }
        if bytes > MAX_ENCODED_BYTES {
            return Err(Decision::LimitBytes);
        }
        Ok(())
    }

    fn lookup(&self, key: &TurnKey) -> Decision {
        if self.stopped {
            Decision::StorageStopped
        } else if let Some(state) = self.ledger.state(key) {
            Decision::Existing(state)
        } else if self.committed(key).is_some() {
            Decision::Existing(State::Committed)
        } else if self
            .snap
            .attestations
            .contains_key(&(key.session.clone(), key.ordinal))
        {
            Decision::Attested
        } else if self
            .snap
            .watermark
            .get(&key.session)
            .is_some_and(|&high| key.ordinal <= high)
        {
            Decision::Retired
        } else {
            Decision::Unknown
        }
    }

    fn install(&mut self, next: Snapshot) -> Result<(), Decision> {
        let bytes = next.encode().ok_or(Decision::Limit)?;
        if self.store.replace(&bytes).is_err() {
            self.stopped = true;
            return Err(Decision::StorageStopped);
        }
        self.snap = next;
        Ok(())
    }
}

fn map(outcome: Outcome) -> Decision {
    match outcome {
        Outcome::Started => Decision::Registered,
        Outcome::Unchanged(state) => Decision::Existing(state),
        Outcome::Changed(state) => Decision::Settled(state),
        Outcome::UnknownTurn => Decision::Unknown,
    }
}

impl Snapshot {
    fn encode(&self) -> Option<Vec<u8>> {
        let legacy = self.attestations.is_empty();
        let mut out = if legacy { MAGIC.to_vec() } else { MAGIC_ATTEST.to_vec() };
        put_count(&mut out, self.watermark.len(), MAX_ENTRIES)?;
        for (session, ordinal) in &self.watermark {
            put_str(&mut out, session, MAX_SESSION)?;
            out.extend_from_slice(&ordinal.to_be_bytes());
        }
        put_count(&mut out, self.receipts.len(), MAX_ENTRIES)?;
        for ((session, ordinal), value) in &self.receipts {
            put_str(&mut out, session, MAX_SESSION)?;
            out.extend_from_slice(&ordinal.to_be_bytes());
            put_str(&mut out, value, MAX_CANDIDATE)?;
        }
        if !legacy {
            put_count(&mut out, self.attestations.len(), MAX_ATTESTATIONS)?;
            for ((session, ordinal), a) in &self.attestations {
                put_str(&mut out, session, MAX_SESSION)?;
                out.extend_from_slice(&ordinal.to_be_bytes());
                put_str(&mut out, &a.principal, 256)?;
                put_str(&mut out, &a.projection, 64)?;
                put_str(&mut out, &a.candidate, MAX_CANDIDATE)?;
            }
        }
        Some(out)
    }

    fn decode(bytes: &[u8]) -> Option<Self> {
        if bytes.len() > MAX_BYTES {
            return None;
        }
        let (mut rest, has_attest) = if let Some(rest) = bytes.strip_prefix(MAGIC) {
            (rest, false)
        } else if let Some(rest) = bytes.strip_prefix(MAGIC_ATTEST) {
            (rest, true)
        } else {
            return None;
        };
        let mut snap = Self::default();
        for _ in 0..take_count(&mut rest, MAX_ENTRIES)? {
            let session = take_str(&mut rest, MAX_SESSION)?;
            if session.trim().is_empty() {
                return None;
            }
            let ordinal = take_u64(&mut rest)?;
            if snap.watermark.insert(session, ordinal).is_some() {
                return None;
            }
        }
        for _ in 0..take_count(&mut rest, MAX_ENTRIES)? {
            let session = take_str(&mut rest, MAX_SESSION)?;
            let ordinal = take_u64(&mut rest)?;
            if ordinal > *snap.watermark.get(&session)? {
                return None;
            }
            let value = take_str(&mut rest, MAX_CANDIDATE)?;
            if snap.receipts.insert((session, ordinal), value).is_some() {
                return None;
            }
        }
        if has_attest {
            for _ in 0..take_count(&mut rest, MAX_ATTESTATIONS)? {
                let session = take_str(&mut rest, MAX_SESSION)?;
                let ordinal = take_u64(&mut rest)?;
                if ordinal > *snap.watermark.get(&session)? {
                    return None;
                }
                let pair = (session, ordinal);
                if snap.receipts.contains_key(&pair) {
                    return None;
                }
                let principal = take_str(&mut rest, 256)?;
                if principal.trim().is_empty() {
                    return None;
                }
                let projection = take_str(&mut rest, 64)?;
                if projection.len() != 64 || !projection.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                let candidate = take_str(&mut rest, MAX_CANDIDATE)?;
                if candidate.trim().is_empty() {
                    return None;
                }
                if snap
                    .attestations
                    .insert(
                        pair,
                        CompletionAttestation {
                            principal,
                            projection,
                            candidate,
                        },
                    )
                    .is_some()
                {
                    return None;
                }
            }
        }
        // Re-encoding enforces deterministic order and exact byte consumption.
        if !rest.is_empty() || snap.encode()?.as_slice() != bytes {
            return None;
        }
        Some(snap)
    }
}

/// Exact encoded snapshot length under the same limits as `Snapshot::encode`
/// (returns `None` where `encode` would fail), without allocating bytes.
fn encoded_len(snapshot: &Snapshot) -> Option<usize> {
    if snapshot.watermark.len() > MAX_ENTRIES
        || snapshot.receipts.len() > MAX_ENTRIES
        || snapshot.attestations.len() > MAX_ATTESTATIONS
    {
        return None;
    }
    let legacy = snapshot.attestations.is_empty();
    let mut len = if legacy { MAGIC.len() } else { MAGIC_ATTEST.len() };
    len = len.checked_add(4)?;
    for (session, _) in &snapshot.watermark {
        if session.len() > MAX_SESSION {
            return None;
        }
        len = len.checked_add(4)?.checked_add(session.len())?.checked_add(8)?;
    }
    len = len.checked_add(4)?;
    for ((session, _), value) in &snapshot.receipts {
        if session.len() > MAX_SESSION || value.len() > MAX_CANDIDATE {
            return None;
        }
        len = len
            .checked_add(4)?
            .checked_add(session.len())?
            .checked_add(8)?
            .checked_add(4)?
            .checked_add(value.len())?;
    }
    if !legacy {
        len = len.checked_add(4)?;
        for ((session, _), a) in &snapshot.attestations {
            if session.len() > MAX_SESSION
                || a.principal.len() > 256
                || a.projection.len() != 64
                || a.candidate.len() > MAX_CANDIDATE
            {
                return None;
            }
            len = len
                .checked_add(4)?
                .checked_add(session.len())?
                .checked_add(8)?
                .checked_add(4)?
                .checked_add(a.principal.len())?
                .checked_add(4)?
                .checked_add(64)?
                .checked_add(4)?
                .checked_add(a.candidate.len())?;
        }
    }
    Some(len)
}

fn put_count(out: &mut Vec<u8>, n: usize, limit: usize) -> Option<()> {
    if n > limit {
        return None;
    }
    out.extend_from_slice(&u32::try_from(n).ok()?.to_be_bytes());
    Some(())
}

fn put_str(out: &mut Vec<u8>, text: &str, limit: usize) -> Option<()> {
    if out.len().checked_add(4)?.checked_add(text.len())? > MAX_ENCODED_BYTES {
        return None;
    }
    put_count(out, text.len(), limit)?;
    out.extend_from_slice(text.as_bytes());
    Some(())
}

fn take_count(input: &mut &[u8], limit: usize) -> Option<usize> {
    let (n, rest) = input.split_at_checked(4)?;
    *input = rest;
    let n = u32::from_be_bytes(n.try_into().ok()?) as usize;
    (n <= limit).then_some(n)
}

fn take_u64(input: &mut &[u8]) -> Option<u64> {
    let (n, rest) = input.split_at_checked(8)?;
    *input = rest;
    Some(u64::from_be_bytes(n.try_into().ok()?))
}

fn take_str(input: &mut &[u8], limit: usize) -> Option<String> {
    let n = take_count(input, limit)?;
    let (s, rest) = input.split_at_checked(n)?;
    *input = rest;
    Some(std::str::from_utf8(s).ok()?.to_owned())
}
