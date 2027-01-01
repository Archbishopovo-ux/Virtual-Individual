use sirius_core_subject::{Authority, BadIdentifier, Ledger, Outcome, State, TurnKey};

fn key(session: &str, turn: u64) -> TurnKey {
    TurnKey::new(session, turn).unwrap()
}

fn grant(subject: &str, principal: &str, revision: u64) -> Authority {
    Authority::new(subject, principal, revision).unwrap()
}

fn owner() -> Authority {
    grant("synthetic-sirius", "synthetic-owner", 1)
}

fn candidate() -> String {
    "synthetic datum".into()
}

#[test]
fn baseline_same_claim_and_final_proof_can_commit() {
    let mut ledger = Ledger::default();
    let k = key("sample", 1);
    let a = owner();
    assert_eq!(ledger.begin(k.clone(), a.clone()), Outcome::Started);
    assert_eq!(
        ledger.begin(k.clone(), a.clone()),
        Outcome::Unchanged(State::Active)
    );
    assert_eq!(
        ledger.observe(&k, Some(&a)),
        Outcome::Unchanged(State::Active)
    );
    assert_eq!(
        ledger.commit(&k, Some(&a), candidate()),
        Outcome::Changed(State::Committed)
    );
    assert_eq!(ledger.committed(&k), Some("synthetic datum"));
}

#[test]
fn duplicate_completion_cannot_overwrite_commit() {
    let mut ledger = Ledger::default();
    let k = key("sample", 1);
    let a = owner();
    ledger.begin(k.clone(), a.clone());
    ledger.commit(&k, Some(&a), candidate());
    assert_eq!(
        ledger.commit(&k, Some(&a), "overwrite".into()),
        Outcome::Unchanged(State::Committed)
    );
    assert_eq!(ledger.revoke(&k), Outcome::Unchanged(State::Committed));
    assert_eq!(ledger.committed(&k), Some("synthetic datum"));
}

#[test]
fn authority_switch_and_back_is_sticky_but_next_turn_can_commit() {
    let mut ledger = Ledger::default();
    let k = key("sample", 1);
    let next = key("sample", 2);
    let a = owner();
    let other = grant("synthetic-sirius", "synthetic-guest", 1);
    ledger.begin(k.clone(), a.clone());
    assert_eq!(
        ledger.observe(&k, Some(&other)),
        Outcome::Changed(State::AuthorityConflict)
    );
    assert_eq!(
        ledger.observe(&k, Some(&a)),
        Outcome::Unchanged(State::AuthorityConflict)
    );
    assert_eq!(
        ledger.commit(&k, Some(&a), candidate()),
        Outcome::Unchanged(State::AuthorityConflict)
    );
    assert!(ledger.committed(&k).is_none());
    ledger.begin(next.clone(), a.clone());
    assert_eq!(
        ledger.commit(&next, Some(&a), candidate()),
        Outcome::Changed(State::Committed)
    );
}

#[test]
fn mismatching_begin_cannot_rebind_same_turn() {
    let mut ledger = Ledger::default();
    let k = key("sample", 1);
    let a = owner();
    ledger.begin(k.clone(), a.clone());
    assert_eq!(
        ledger.begin(k.clone(), grant("other-subject", "synthetic-owner", 1)),
        Outcome::Changed(State::AuthorityConflict)
    );
    assert_eq!(
        ledger.begin(k.clone(), a.clone()),
        Outcome::Unchanged(State::AuthorityConflict)
    );
    assert_eq!(
        ledger.commit(&k, Some(&a), candidate()),
        Outcome::Unchanged(State::AuthorityConflict)
    );
    assert!(ledger.committed(&k).is_none());
}

#[test]
fn final_principal_subject_or_revision_mismatch_is_rejected() {
    for bad in [
        grant("other-subject", "synthetic-owner", 1),
        grant("synthetic-sirius", "other-principal", 1),
        grant("synthetic-sirius", "synthetic-owner", 2),
    ] {
        let mut ledger = Ledger::default();
        let k = key("sample", 1);
        ledger.begin(k.clone(), owner());
        assert_eq!(
            ledger.commit(&k, Some(&bad), candidate()),
            Outcome::Changed(State::AuthorityConflict)
        );
        assert!(ledger.committed(&k).is_none());
    }
}

#[test]
fn absent_final_proof_fails_closed_and_cannot_be_retried() {
    let mut ledger = Ledger::default();
    let k = key("sample", 1);
    let a = owner();
    ledger.begin(k.clone(), a.clone());
    assert_eq!(
        ledger.commit(&k, None, candidate()),
        Outcome::Changed(State::AuthorityConflict)
    );
    assert_eq!(
        ledger.commit(&k, Some(&a), candidate()),
        Outcome::Unchanged(State::AuthorityConflict)
    );
    assert!(ledger.committed(&k).is_none());
}

#[test]
fn absent_intermediate_proof_is_sticky() {
    let mut ledger = Ledger::default();
    let k = key("sample", 1);
    let a = owner();
    ledger.begin(k.clone(), a.clone());
    assert_eq!(
        ledger.observe(&k, None),
        Outcome::Changed(State::AuthorityConflict)
    );
    assert_eq!(
        ledger.commit(&k, Some(&a), candidate()),
        Outcome::Unchanged(State::AuthorityConflict)
    );
    assert!(ledger.committed(&k).is_none());
}

#[test]
fn from_other_session_or_ordinal_cannot_redirect_the_write() {
    let mut ledger = Ledger::default();
    let k = key("sample", 1);
    let a = owner();
    ledger.begin(k.clone(), a.clone());
    for unknown in [key("other-session", 1), key("sample", 2)] {
        assert_eq!(
            ledger.commit(&unknown, Some(&a), candidate()),
            Outcome::UnknownTurn
        );
        assert_eq!(ledger.cancel(&unknown), Outcome::UnknownTurn);
        assert!(ledger.state(&unknown).is_none());
    }
    let other = key("other-session", 1);
    ledger.begin(other.clone(), a.clone());
    ledger.commit(&other, Some(&a), "other result".into());
    assert_eq!(ledger.state(&k), Some(State::Active));
    assert_eq!(ledger.committed(&other), Some("other result"));
    assert!(ledger.committed(&k).is_none());
}

#[test]
fn cancel_before_completion_does_not_reopen() {
    let mut ledger = Ledger::default();
    let k = key("sample", 1);
    let a = owner();
    ledger.begin(k.clone(), a.clone());
    assert_eq!(ledger.cancel(&k), Outcome::Changed(State::Cancelled));
    assert_eq!(
        ledger.begin(k.clone(), a.clone()),
        Outcome::Unchanged(State::Cancelled)
    );
    assert_eq!(
        ledger.commit(&k, Some(&a), candidate()),
        Outcome::Unchanged(State::Cancelled)
    );
    assert!(ledger.committed(&k).is_none());
}

#[test]
fn revoke_before_completion_blocks_late_proof_even_if_it_matches() {
    let mut ledger = Ledger::default();
    let k = key("sample", 1);
    let a = owner();
    ledger.begin(k.clone(), a.clone());
    assert_eq!(ledger.revoke(&k), Outcome::Changed(State::Revoked));
    assert_eq!(
        ledger.observe(&k, Some(&a)),
        Outcome::Unchanged(State::Revoked)
    );
    assert_eq!(
        ledger.commit(&k, Some(&a), candidate()),
        Outcome::Unchanged(State::Revoked)
    );
    assert!(ledger.committed(&k).is_none());
}

#[test]
fn blank_identifiers_are_rejected() {
    assert_eq!(TurnKey::new(" \t", 1), Err(BadIdentifier::Session));
    assert_eq!(
        Authority::new("", "synthetic-owner", 1),
        Err(BadIdentifier::Subject)
    );
    assert_eq!(
        Authority::new("synthetic-sirius", " \n", 1),
        Err(BadIdentifier::Principal)
    );
}

#[test]
fn all_sequences_of_six_terminal_or_evidence_events_write_at_most_once() {
    let k = key("sample", 1);
    let a = owner();
    let bad = grant("synthetic-sirius", "synthetic-other", 1);
    for mut sequence in 0..5_u32.pow(6) {
        let mut ledger = Ledger::default();
        ledger.begin(k.clone(), a.clone());
        let mut expected = State::Active;
        let mut writes = 0;
        for _ in 0..6 {
            let (actual, next) = match sequence % 5 {
                0 => (ledger.cancel(&k), State::Cancelled),
                1 => (ledger.revoke(&k), State::Revoked),
                2 => (ledger.observe(&k, Some(&bad)), State::AuthorityConflict),
                3 => (ledger.observe(&k, Some(&a)), State::Active),
                _ => (ledger.commit(&k, Some(&a), candidate()), State::Committed),
            };
            if expected == State::Active && next != State::Active {
                assert_eq!(actual, Outcome::Changed(next));
                expected = next;
            } else {
                assert_eq!(actual, Outcome::Unchanged(expected));
            }
            writes += u8::from(actual == Outcome::Changed(State::Committed));
            assert!(writes <= 1);
            assert_eq!(ledger.committed(&k).is_some(), expected == State::Committed);
            sequence /= 5;
        }
    }
}
