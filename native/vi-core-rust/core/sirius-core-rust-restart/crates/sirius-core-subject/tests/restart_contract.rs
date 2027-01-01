use sirius_core_subject::{
    restart::{Decision, OpenError, RestartAdapter, SnapshotStore},
    Authority, State, TurnKey,
};
use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};

fn key(s: &str, n: u64) -> TurnKey {
    TurnKey::new(s, n).unwrap()
}
fn grant() -> Authority {
    Authority::new("fixture-s", "fixture-p", 1).unwrap()
}
fn payload() -> String {
    "合成记忆 / synthetic memory".into()
}

#[derive(Default)]
struct Store {
    bytes: Option<Vec<u8>>,
    fault: Fault,
}

#[derive(Default, Clone, Copy)]
enum Fault {
    #[default]
    No,
    Before,
    After,
}

impl SnapshotStore for Store {
    type Error = ();
    fn load(&mut self) -> Result<Option<Vec<u8>>, ()> {
        Ok(self.bytes.clone())
    }
    fn replace(&mut self, snapshot: &[u8]) -> Result<(), ()> {
        let fault = std::mem::take(&mut self.fault);
        if matches!(fault, Fault::Before) {
            return Err(());
        }
        self.bytes = Some(snapshot.to_vec());
        if matches!(fault, Fault::After) {
            return Err(());
        }
        Ok(())
    }
}

fn open() -> RestartAdapter<Store> {
    RestartAdapter::initialize(Store::default()).ok().unwrap()
}

fn started(a: &mut RestartAdapter<Store>, k: &TurnKey) {
    assert_eq!(a.register(k.clone(), grant()), Decision::Registered);
    assert_eq!(a.dispatch(k), Decision::DispatchPermit);
}

#[test]
fn full_path_register_dispatch_complete_reopen_read_and_continue() {
    let mut a = open();
    let first = key("sample", 1);
    let second = key("sample", 2);
    started(&mut a, &first);
    assert_eq!(
        a.complete(&first, Some(&grant()), payload()),
        Decision::Settled(State::Committed)
    );
    let mut b = RestartAdapter::reopen(a.into_store()).ok().unwrap();
    assert_eq!(b.committed(&first), Some(payload().as_str()));
    started(&mut b, &second);
    assert_eq!(
        b.complete(&second, Some(&grant()), "second".into()),
        Decision::Settled(State::Committed)
    );
    let c = RestartAdapter::reopen(b.into_store()).ok().unwrap();
    assert_eq!(c.committed(&first), Some(payload().as_str()));
    assert_eq!(c.committed(&second), Some("second"));
}

#[test]
fn only_registered_turn_can_dispatch_and_only_once() {
    let mut a = open();
    let k = key("sample", 1);
    assert_eq!(a.dispatch(&k), Decision::Unknown);
    assert_eq!(a.register(k.clone(), grant()), Decision::Registered);
    assert_eq!(
        a.complete(&k, Some(&grant()), payload()),
        Decision::NotDispatched
    );
    assert_eq!(a.dispatch(&k), Decision::DispatchPermit);
    assert_eq!(a.dispatch(&k), Decision::AlreadyDispatched);
    assert_eq!(
        a.register(k.clone(), grant()),
        Decision::Existing(State::Active)
    );
    assert_eq!(a.dispatch(&k), Decision::AlreadyDispatched);
}

#[test]
fn transport_ack_is_not_a_local_cancel_or_authority() {
    let mut a = open();
    let k = key("sample", 1);
    assert_eq!(a.transport_cancel_ack("sample"), Decision::AckIgnored);
    assert_eq!(a.dispatch(&k), Decision::Unknown);
    started(&mut a, &k);
    assert_eq!(a.transport_cancel_ack("sample"), Decision::AckIgnored);
    assert_eq!(
        a.complete(&k, Some(&grant()), payload()),
        Decision::Settled(State::Committed)
    );
}

#[test]
fn cancel_path_retires_ordinal_and_ignores_late_ack_and_completion() {
    let mut a = open();
    let cancelled = key("sample", 1);
    started(&mut a, &cancelled);
    assert_eq!(a.cancel(&cancelled), Decision::Settled(State::Cancelled));
    assert_eq!(
        a.complete(&cancelled, Some(&grant()), payload()),
        Decision::Existing(State::Cancelled)
    );
    let mut b = RestartAdapter::reopen(a.into_store()).ok().unwrap();
    let next = key("sample", 2);
    started(&mut b, &next);
    assert_eq!(b.cancel(&cancelled), Decision::Retired);
    assert_eq!(b.transport_cancel_ack("sample"), Decision::AckIgnored);
    assert_eq!(
        b.complete(&cancelled, Some(&grant()), payload()),
        Decision::Retired
    );
    assert_eq!(
        b.complete(&next, Some(&grant()), payload()),
        Decision::Settled(State::Committed)
    );
    assert!(b.committed(&cancelled).is_none());
}

#[test]
fn revoke_even_before_dispatch_prevents_release_and_late_commit() {
    let mut a = open();
    let k = key("sample", 1);
    a.register(k.clone(), grant());
    assert_eq!(a.revoke(&k), Decision::Settled(State::Revoked));
    assert_eq!(a.dispatch(&k), Decision::Existing(State::Revoked));
    assert_eq!(
        a.complete(&k, Some(&grant()), payload()),
        Decision::Existing(State::Revoked)
    );
    let mut b = RestartAdapter::reopen(a.into_store()).ok().unwrap();
    assert_eq!(b.register(k.clone(), grant()), Decision::Retired);
    assert_eq!(b.dispatch(&k), Decision::Retired);
}

#[test]
fn crash_after_register_before_dispatch_still_retires_key() {
    let mut a = open();
    let old = key("sample", 3);
    assert_eq!(a.register(old.clone(), grant()), Decision::Registered);
    let mut b = RestartAdapter::reopen(a.into_store()).ok().unwrap();
    assert_eq!(b.register(old.clone(), grant()), Decision::Retired);
    assert_eq!(b.register(key("sample", 2), grant()), Decision::Retired);
    assert_eq!(b.dispatch(&old), Decision::Retired);
    started(&mut b, &key("sample", 4));
    started(&mut b, &key("another-session", 3));
}

#[test]
fn replayed_completion_cannot_replace_durable_candidate() {
    let mut a = open();
    let k = key("sample", 1);
    started(&mut a, &k);
    a.complete(&k, Some(&grant()), payload());
    let mut b = RestartAdapter::reopen(a.into_store()).ok().unwrap();
    assert_eq!(
        b.register(k.clone(), grant()),
        Decision::Existing(State::Committed)
    );
    assert_eq!(
        b.complete(&k, Some(&grant()), "new value".into()),
        Decision::Existing(State::Committed)
    );
    assert_eq!(b.cancel(&k), Decision::Existing(State::Committed));
    assert_eq!(b.committed(&k), Some(payload().as_str()));
}

#[test]
fn missing_invalid_or_truncated_snapshot_refuses_to_open() {
    assert!(matches!(
        RestartAdapter::reopen(Store::default()),
        Err(OpenError::Missing)
    ));
    let seeded = open().into_store().bytes.unwrap();
    for candidate in [
        b"wrong-version".to_vec(),
        seeded[..seeded.len() - 1].to_vec(),
        [seeded.clone(), vec![0]].concat(),
    ] {
        let s = Store {
            bytes: Some(candidate),
            fault: Fault::No,
        };
        assert!(matches!(
            RestartAdapter::reopen(s),
            Err(OpenError::InvalidSnapshot)
        ));
    }
    let s = Store {
        bytes: Some(seeded),
        fault: Fault::No,
    };
    assert!(matches!(
        RestartAdapter::initialize(s),
        Err(OpenError::AlreadyExists)
    ));
}

#[test]
fn snapshot_with_receipt_above_session_watermark_is_invalid() {
    let mut a = open();
    let k = key("sample", 1);
    started(&mut a, &k);
    a.complete(&k, Some(&grant()), payload());
    let mut store = a.into_store();
    let data = store.bytes.as_mut().unwrap();
    let first = data.windows(6).position(|s| s == b"sample").unwrap();
    // first 'sample' is followed by its high ordinal, currently 1.
    data[first + 13] = 0;
    assert!(matches!(
        RestartAdapter::reopen(store),
        Err(OpenError::InvalidSnapshot)
    ));
}

#[test]
fn serialization_is_deterministic_across_independent_session_orderings() {
    fn simulate(order: [&str; 2]) -> Vec<u8> {
        let mut a = open();
        for name in order {
            let k = key(name, 1);
            started(&mut a, &k);
            a.complete(&k, Some(&grant()), name.to_string());
        }
        a.into_store().bytes.unwrap()
    }
    assert_eq!(simulate(["z", "a"]), simulate(["a", "z"]));
}

#[test]
fn authority_conflict_is_sticky_and_retires_on_reopen() {
    let mut a = open();
    let k = key("sample", 1);
    started(&mut a, &k);
    assert_eq!(
        a.observe(&k, None),
        Decision::Settled(State::AuthorityConflict)
    );
    assert_eq!(
        a.complete(&k, Some(&grant()), payload()),
        Decision::Existing(State::AuthorityConflict)
    );
    let mut b = RestartAdapter::reopen(a.into_store()).ok().unwrap();
    assert_eq!(b.complete(&k, Some(&grant()), payload()), Decision::Retired);
}

#[test]
fn oversize_candidate_does_not_stop_adapter_or_make_a_commit() {
    let mut a = open();
    let k = key("sample", 1);
    started(&mut a, &k);
    assert_eq!(
        a.complete(&k, Some(&grant()), "x".repeat(32769)),
        Decision::Limit
    );
    assert!(a.committed(&k).is_none());
    assert_eq!(
        a.complete(&k, Some(&grant()), payload()),
        Decision::Settled(State::Committed)
    );
}

struct ErrorStore {
    store: Store,
    replacements: usize,
    fail_on: usize,
    fail: Fault,
}

impl SnapshotStore for ErrorStore {
    type Error = ();
    fn load(&mut self) -> Result<Option<Vec<u8>>, ()> {
        self.store.load()
    }
    fn replace(&mut self, snapshot: &[u8]) -> Result<(), ()> {
        self.replacements += 1;
        if self.replacements == self.fail_on {
            self.store.fault = self.fail;
        }
        self.store.replace(snapshot)
    }
}

fn with_fault(fail_on: usize, fail: Fault) -> RestartAdapter<ErrorStore> {
    RestartAdapter::initialize(ErrorStore {
        store: Store::default(),
        replacements: 0,
        fail_on,
        fail,
    })
    .ok()
    .unwrap()
}

#[test]
fn failed_checkpoint_never_issues_dispatch_permission() {
    for fail in [Fault::Before, Fault::After] {
        let mut a = with_fault(2, fail);
        let k = key("sample", 1);
        assert_eq!(a.register(k.clone(), grant()), Decision::StorageStopped);
        assert_eq!(a.dispatch(&k), Decision::StorageStopped);
        let mut b = RestartAdapter::reopen(a.into_store()).ok().unwrap();
        assert_eq!(
            b.dispatch(&k),
            if matches!(fail, Fault::After) {
                Decision::Retired
            } else {
                Decision::Unknown
            }
        );
    }
}

#[test]
fn unknown_commit_outcome_stops_adapter_and_reopen_resolves_receipt() {
    for fail in [Fault::Before, Fault::After] {
        let mut a = with_fault(3, fail);
        let k = key("sample", 1);
        assert_eq!(a.register(k.clone(), grant()), Decision::Registered);
        assert_eq!(a.dispatch(&k), Decision::DispatchPermit);
        assert_eq!(
            a.complete(&k, Some(&grant()), payload()),
            Decision::StorageStopped
        );
        assert!(a.committed(&k).is_none());
        assert_eq!(a.transport_cancel_ack("sample"), Decision::StorageStopped);
        let mut b = RestartAdapter::reopen(a.into_store()).ok().unwrap();
        if matches!(fail, Fault::After) {
            assert_eq!(b.committed(&k), Some(payload().as_str()));
            assert_eq!(
                b.complete(&k, Some(&grant()), "dup".into()),
                Decision::Existing(State::Committed)
            );
        } else {
            assert!(b.committed(&k).is_none());
            assert_eq!(
                b.complete(&k, Some(&grant()), "dup".into()),
                Decision::Retired
            );
        }
    }
}

struct Disk(PathBuf);

impl SnapshotStore for Disk {
    type Error = io::Error;
    fn load(&mut self) -> io::Result<Option<Vec<u8>>> {
        match fs::read(&self.0) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }
    fn replace(&mut self, snapshot: &[u8]) -> io::Result<()> {
        let next = self.0.with_extension("new");
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&next)?;
        file.write_all(snapshot)?;
        file.sync_all()?;
        drop(file);
        fs::rename(next, &self.0)?;
        fs::File::open(self.0.parent().unwrap())?.sync_all()
    }
}

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.0.join("fixture.snapshot"));
        let _ = fs::remove_file(self.0.join("fixture.new"));
        let _ = fs::remove_dir(&self.0);
    }
}

#[test]
#[cfg(unix)]
fn bytes_written_to_real_disk_reopen_with_a_fresh_store() {
    static UNIQUE: AtomicU64 = AtomicU64::new(0);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "sirius-core-restart-{}-{stamp}-{}",
        std::process::id(),
        UNIQUE.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&dir).unwrap();
    let tmp = Temp(dir);
    let path = tmp.0.join("fixture.snapshot");
    let k = key("sample", 1);
    let open = key("sample", 2);
    let mut a = RestartAdapter::initialize(Disk(path.clone())).ok().unwrap();
    a.register(k.clone(), grant());
    a.dispatch(&k);
    assert_eq!(
        a.complete(&k, Some(&grant()), payload()),
        Decision::Settled(State::Committed)
    );
    a.register(open.clone(), grant());
    a.dispatch(&open);
    drop(a);
    let mut b = RestartAdapter::reopen(Disk(path)).ok().unwrap();
    assert_eq!(b.committed(&k), Some(payload().as_str()));
    assert_eq!(
        b.complete(&k, Some(&grant()), "late".into()),
        Decision::Existing(State::Committed)
    );
    assert_eq!(
        b.complete(&open, Some(&grant()), payload()),
        Decision::Retired
    );
}
