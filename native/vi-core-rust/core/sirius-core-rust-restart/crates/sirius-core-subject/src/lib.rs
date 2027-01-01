//! In-memory Core Subject turn contract. Producers of authorization proofs are trusted adapters.
//! This crate never authenticates callers and never writes outside its in-memory ledger.

use std::collections::{hash_map::Entry, HashMap};

/// The supplied session ID names the adapter's already-authorized canonical session.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct TurnKey {
    session: String,
    ordinal: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Authority {
    subject: String,
    principal: String,
    grant_revision: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BadIdentifier {
    Session,
    Subject,
    Principal,
}

impl TurnKey {
    pub fn new(session: impl Into<String>, ordinal: u64) -> Result<Self, BadIdentifier> {
        let session = session.into();
        if session.trim().is_empty() {
            return Err(BadIdentifier::Session);
        }
        Ok(Self { session, ordinal })
    }
}

impl Authority {
    /// Positive write grants only. Anonymous/unavailable/invalid evidence is `None`.
    /// The adapter must not manufacture a grant from a role label or untrusted claim.
    pub fn new(
        subject: impl Into<String>,
        principal: impl Into<String>,
        grant_revision: u64,
    ) -> Result<Self, BadIdentifier> {
        let subject = subject.into();
        let principal = principal.into();
        if subject.trim().is_empty() {
            return Err(BadIdentifier::Subject);
        }
        if principal.trim().is_empty() {
            return Err(BadIdentifier::Principal);
        }
        Ok(Self {
            subject,
            principal,
            grant_revision,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Active,
    Cancelled,
    Revoked,
    AuthorityConflict,
    Committed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Started,
    Unchanged(State),
    Changed(State),
    UnknownTurn,
}

struct Turn {
    initial: Authority,
    state: State,
    committed: Option<String>,
}

/// Commands are serialized through `&mut self`. Replay protection lasts only
/// for the lifetime of this ledger. Restart/durable storage is not part of this slice.
#[derive(Default)]
pub struct Ledger {
    turns: HashMap<TurnKey, Turn>,
}

impl Ledger {
    pub fn begin(&mut self, key: TurnKey, authority: Authority) -> Outcome {
        match self.turns.entry(key) {
            Entry::Vacant(entry) => {
                entry.insert(Turn {
                    initial: authority,
                    state: State::Active,
                    committed: None,
                });
                Outcome::Started
            }
            Entry::Occupied(mut entry) => observe(entry.get_mut(), Some(&authority)),
        }
    }

    /// A subsequent trusted claim for an already-started turn.
    pub fn observe(&mut self, key: &TurnKey, authority: Option<&Authority>) -> Outcome {
        match self.turns.get_mut(key) {
            Some(turn) => observe(turn, authority),
            None => Outcome::UnknownTurn,
        }
    }

    pub fn cancel(&mut self, key: &TurnKey) -> Outcome {
        self.transition_if_active(key, State::Cancelled)
    }

    /// Stops future commits of this turn; never undoes an already committed value.
    pub fn revoke(&mut self, key: &TurnKey) -> Outcome {
        self.transition_if_active(key, State::Revoked)
    }

    /// Accepts exactly one candidate for this key if final evidence equals the initial grant.
    /// An unavailable or mismatching final proof terminally rejects the turn.
    pub fn commit(
        &mut self,
        key: &TurnKey,
        current_authority: Option<&Authority>,
        candidate: String,
    ) -> Outcome {
        let Some(turn) = self.turns.get_mut(key) else {
            return Outcome::UnknownTurn;
        };
        let check = observe(turn, current_authority);
        if check != Outcome::Unchanged(State::Active) {
            return check;
        }
        turn.committed = Some(candidate);
        turn.state = State::Committed;
        Outcome::Changed(State::Committed)
    }

    pub fn state(&self, key: &TurnKey) -> Option<State> {
        self.turns.get(key).map(|turn| turn.state)
    }

    pub fn committed(&self, key: &TurnKey) -> Option<&str> {
        self.turns.get(key)?.committed.as_deref()
    }

    fn transition_if_active(&mut self, key: &TurnKey, state: State) -> Outcome {
        match self.turns.get_mut(key) {
            Some(turn) if turn.state == State::Active => {
                turn.state = state;
                Outcome::Changed(state)
            }
            Some(turn) => Outcome::Unchanged(turn.state),
            None => Outcome::UnknownTurn,
        }
    }
}

fn observe(turn: &mut Turn, authority: Option<&Authority>) -> Outcome {
    if turn.state == State::Active && authority != Some(&turn.initial) {
        turn.state = State::AuthorityConflict;
        Outcome::Changed(turn.state)
    } else {
        Outcome::Unchanged(turn.state)
    }
}

/// Offline experiment for ordered dispatch and restart.
pub mod restart;
