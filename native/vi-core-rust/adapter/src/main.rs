//! Thin DSH-facing adapter for the isolated Rust Core state machine.
//!
//! This binary speaks the same local discovery/HTTP shape expected by the
//! existing VI Core bridge (`/health`, `/assemble`, bearer token), but every
//! turn decision goes through the Rust `sirius-core-subject` ledger/restart
//! adapter. It is a synthetic isolated-core adapter: it does not call a model,
//! read a real subject, read credentials, or write outside the configured
//! snapshot/discovery files.

use std::env;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use sirius_core_subject::restart::{Decision, RestartAdapter, SnapshotStore};
use sirius_core_subject::{Authority, State, TurnKey};

const SCHEMA: &str = "vi-rust-core-adapter/1";
const VERSION: &str = "vi-core-rust-adapter/0.1.0";
const MAX_BODY_BYTES: usize = 65_536;

struct FileSnapshot {
    path: PathBuf,
}

impl FileSnapshot {
    fn new(path: PathBuf) -> Self {
        Self { path }
    }
}

impl SnapshotStore for FileSnapshot {
    type Error = io::Error;

    fn load(&mut self) -> Result<Option<Vec<u8>>, Self::Error> {
        #[cfg(windows)]
        recover_snapshot_backup(&self.path, &self.path.with_extension("snapshot-backup"))?;
        match fs::read(&self.path) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn replace(&mut self, snapshot: &[u8]) -> Result<(), Self::Error> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let temp = self.path.with_extension("snapshot-new");
        {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp)?;
            file.write_all(snapshot)?;
            // Flush the temp file data before the atomic replacement below.
            file.sync_all()?;
        }
        commit_snapshot_file(&temp, &self.path, self.path.parent())
    }
}

#[cfg(not(windows))]
fn commit_snapshot_file(temp: &Path, target: &Path, parent: Option<&Path>) -> io::Result<()> {
    use std::fs::File;

    fs::rename(temp, target)?;
    if let Some(parent) = parent {
        File::open(parent)?.sync_all()?;
    }
    Ok(())
}

#[cfg(any(windows, test))]
const ERROR_FILE_EXISTS: i32 = 80;
#[cfg(any(windows, test))]
const ERROR_ALREADY_EXISTS: i32 = 183;
#[cfg(any(windows, test))]
const ERROR_UNABLE_TO_MOVE_REPLACEMENT_2: i32 = 1177;

#[cfg(any(windows, test))]
fn already_exists(error: &io::Error) -> bool {
    matches!(
        error.raw_os_error(),
        Some(ERROR_FILE_EXISTS) | Some(ERROR_ALREADY_EXISTS)
    )
}

#[cfg(any(windows, test))]
trait SnapshotCommitOps {
    fn exists(&self, path: &Path) -> bool;
    fn move_first(&self, temp: &Path, target: &Path) -> io::Result<()>;
    fn move_backup(&self, backup: &Path, target: &Path) -> io::Result<()>;
    fn replace_existing(&self, target: &Path, temp: &Path, backup: &Path) -> io::Result<()>;
    fn remove_file(&self, path: &Path) -> io::Result<()>;
}

// Documented same-volume Windows commit scheme:
// - first creation/restore uses MoveFileExW without REPLACE_EXISTING, so it
//   never overwrites an appearing target; a create race falls through to replace;
// - replacement uses ReplaceFileW with a sibling recognizable backup and
//   flags=0 (REPLACEFILE_WRITE_THROUGH is unsupported; merge/ACL errors are not
//   ignored, so the existing DACL/attributes are preserved or the call fails);
// - 1177 with a backup leaves the old snapshot at `backup`; restore it to
//   `target` best-effort, keep the backup if restore fails, and always return
//   the original Win32 error; 1176/1175/other errors retain the old target.
#[cfg(any(windows, test))]
fn commit_snapshot_with_ops<O: SnapshotCommitOps>(
    ops: &O,
    temp: &Path,
    target: &Path,
    backup: &Path,
) -> io::Result<()> {
    if !ops.exists(target) {
        if ops.exists(backup) {
            match ops.move_backup(backup, target) {
                Ok(()) => {}
                Err(error) if already_exists(&error) => {}
                Err(error) => return Err(error),
            }
        } else {
            match ops.move_first(temp, target) {
                Ok(()) => return Ok(()),
                Err(error) if already_exists(&error) => {}
                Err(error) => return Err(error),
            }
        }
    }
    if ops.exists(backup) {
        ops.remove_file(backup)?;
    }
    match ops.replace_existing(target, temp, backup) {
        Ok(()) => {
            let _ = ops.remove_file(backup);
            Ok(())
        }
        Err(error) => {
            if error.raw_os_error() == Some(ERROR_UNABLE_TO_MOVE_REPLACEMENT_2)
                && !ops.exists(target)
                && ops.exists(backup)
            {
                let _ = ops.move_backup(backup, target);
            }
            let _ = ops.remove_file(temp);
            Err(error)
        }
    }
}

#[cfg(windows)]
const MOVEFILE_WRITE_THROUGH: u32 = 0x0000_0008;

#[cfg(windows)]
fn wide_path(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
fn move_file_ex_write_through(existing: &Path, new_name: &Path) -> io::Result<()> {
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(existing: *const u16, new_name: *const u16, flags: u32) -> i32;
    }
    let existing_w = wide_path(existing);
    let new_w = wide_path(new_name);
    let moved = unsafe { MoveFileExW(existing_w.as_ptr(), new_w.as_ptr(), MOVEFILE_WRITE_THROUGH) };
    if moved == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(windows)]
fn recover_snapshot_backup(target: &Path, backup: &Path) -> io::Result<()> {
    if fs::symlink_metadata(target).is_ok() || fs::symlink_metadata(backup).is_err() {
        return Ok(());
    }
    move_file_ex_write_through(backup, target)
}

#[cfg(windows)]
struct Win32SnapshotOps;

#[cfg(windows)]
impl SnapshotCommitOps for Win32SnapshotOps {
    fn exists(&self, path: &Path) -> bool {
        fs::symlink_metadata(path).is_ok()
    }

    fn move_first(&self, temp: &Path, target: &Path) -> io::Result<()> {
        move_file_ex_write_through(temp, target)
    }

    fn move_backup(&self, backup: &Path, target: &Path) -> io::Result<()> {
        move_file_ex_write_through(backup, target)
    }

    fn replace_existing(&self, target: &Path, temp: &Path, backup: &Path) -> io::Result<()> {
        use std::ffi::c_void;
        use std::ptr;

        #[link(name = "kernel32")]
        extern "system" {
            fn ReplaceFileW(
                replaced: *const u16,
                replacement: *const u16,
                backup: *const u16,
                flags: u32,
                exclude: *const c_void,
                reserved: *const c_void,
            ) -> i32;
        }
        let target_w = wide_path(target);
        let temp_w = wide_path(temp);
        let backup_w = wide_path(backup);
        let replaced = unsafe {
            ReplaceFileW(
                target_w.as_ptr(),
                temp_w.as_ptr(),
                backup_w.as_ptr(),
                0,
                ptr::null(),
                ptr::null(),
            )
        };
        if replaced != 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }
}

#[cfg(windows)]
fn commit_snapshot_file(temp: &Path, target: &Path, _parent: Option<&Path>) -> io::Result<()> {
    let backup = target.with_extension("snapshot-backup");
    commit_snapshot_with_ops(&Win32SnapshotOps, temp, target, &backup)
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum JsonValue {
    String(String),
    Number(u64),
    Null,
}

fn json_unescape(input: &str) -> Option<String> {
    let mut out = String::new();
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' => {
                let esc = chars.next()?;
                match esc {
                    '"' => out.push('"'),
                    '\\' => out.push('\\'),
                    '/' => out.push('/'),
                    'b' => out.push('\u{0008}'),
                    'f' => out.push('\u{000C}'),
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    'u' => {
                        let mut code = String::new();
                        for _ in 0..4 {
                            code.push(chars.next()?);
                        }
                        let parsed = u32::from_str_radix(&code, 16).ok()?;
                        out.push(char::from_u32(parsed)?);
                    }
                    _ => return None,
                }
            }
            _ => out.push(ch),
        }
    }
    Some(out)
}

fn json_find(raw: &str, key: &str) -> Option<JsonValue> {
    let bytes = raw.as_bytes();
    let needle = format!("\"{key}\"");
    let mut i = 0;
    while i + needle.len() <= bytes.len() {
        if bytes[i..].starts_with(needle.as_bytes()) {
            let mut j = i + needle.len();
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b':' {
                j += 1;
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                return parse_json_value(raw, j);
            }
        }
        i += 1;
    }
    None
}

fn find_quoted_close(raw: &str, start: usize) -> Option<usize> {
    let bytes = raw.as_bytes();
    let mut i = start;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 2,
            b'"' => return Some(i),
            _ => i += 1,
        }
    }
    None
}

fn parse_json_value(raw: &str, start: usize) -> Option<JsonValue> {
    let bytes = raw.as_bytes();
    if start >= bytes.len() {
        return None;
    }
    match bytes[start] {
        b'"' => {
            let close = find_quoted_close(raw, start + 1)?;
            let raw_str = &raw[start + 1..close];
            Some(JsonValue::String(json_unescape(raw_str)?))
        }
        b'n' if raw[start..].starts_with("null") => Some(JsonValue::Null),
        c if c.is_ascii_digit() || c == b'-' => {
            let mut end = start;
            while end < bytes.len() && bytes[end].is_ascii_digit() {
                end += 1;
            }
            let num: u64 = raw[start..end].parse().ok()?;
            Some(JsonValue::Number(num))
        }
        _ => None,
    }
}

fn json_escape(value: &str) -> String {
    let mut out = String::new();
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            ch if (ch as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", ch as u32)),
            ch => out.push(ch),
        }
    }
    out
}

fn decision_label(decision: Decision) -> String {
    match decision {
        Decision::Registered => "Registered".into(),
        Decision::DispatchPermit => "DispatchPermit".into(),
        Decision::Existing(state) => format!("Existing:{}", state_label(state)),
        Decision::AlreadyDispatched => "AlreadyDispatched".into(),
        Decision::Retired => "Retired".into(),
        Decision::Unknown => "Unknown".into(),
        Decision::NotDispatched => "NotDispatched".into(),
        Decision::Settled(state) => format!("Settled:{}", state_label(state)),
        Decision::AckIgnored => "AckIgnored".into(),
        Decision::Limit => "Limit".into(),
        Decision::LimitEntries => "LimitEntries".into(),
        Decision::LimitBytes => "LimitBytes".into(),
        Decision::StorageStopped => "StorageStopped".into(),
        Decision::Attested => "Attested".into(),
        Decision::AttestationConflict => "AttestationConflict".into(),
    }
}

fn state_label(state: State) -> String {
    match state {
        State::Active => "Active".into(),
        State::Cancelled => "Cancelled".into(),
        State::Revoked => "Revoked".into(),
        State::AuthorityConflict => "AuthorityConflict".into(),
        State::Committed => "Committed".into(),
    }
}

fn env_or(name: &str, default: &str) -> String {
    env::var(name).unwrap_or_else(|_| default.to_string())
}

fn read_headers(stream: &mut TcpStream) -> io::Result<(String, String, String, usize)> {
    let mut method = String::new();
    let mut path = String::new();
    let mut authorization = String::new();
    let mut content_length = 0_usize;
    let mut line = String::new();
    loop {
        line.clear();
        let mut byte = [0u8; 1];
        loop {
            stream.read_exact(&mut byte)?;
            if byte[0] == b'\n' {
                break;
            }
            if byte[0] != b'\r' {
                line.push(byte[0] as char);
            }
        }
        if line.is_empty() {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("authorization:") {
            authorization = line[15..].trim().to_string();
        } else if lower.starts_with("content-length:") {
            content_length = line[15..].trim().parse().unwrap_or(0);
        } else if !line.contains(':') {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 2 {
                method = parts[0].to_string();
                path = parts[1].to_string();
            }
        }
    }
    Ok((method, path, authorization, content_length))
}

fn read_body(stream: &mut TcpStream, content_length: usize) -> io::Result<Vec<u8>> {
    let cap = content_length.min(MAX_BODY_BYTES);
    let mut body = Vec::with_capacity(cap);
    let mut buf = [0u8; 1024];
    while body.len() < cap {
        let read = stream.read(&mut buf)?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&buf[..read]);
    }
    Ok(body)
}

fn send_json(stream: &mut TcpStream, status: u16, body: &str) -> io::Result<()> {
    let headers = format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(headers.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}

fn send_error(stream: &mut TcpStream, status: u16, code: &str) -> io::Result<()> {
    let body = format!("{{\"error\":{{\"code\":\"{code}\"}}}}");
    send_json(stream, status, &body)
}

fn discovery_state(port: u16, token: &str, started_at: &str) -> String {
    format!(
        "{{\"schema\":\"vi-core-host-state/1\",\"port\":{port},\"pid\":{},\"token\":\"{}\",\"startedAt\":\"{}\",\"version\":\"{}\",\"updatedAt\":\"{}\"}}",
        std::process::id(),
        json_escape(token),
        json_escape(started_at),
        VERSION,
        started_at
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CommitMode {
    HostTurnEnd,
    Assemble,
}

impl CommitMode {
    fn label(self) -> &'static str {
        match self {
            CommitMode::HostTurnEnd => "host-turn-end",
            CommitMode::Assemble => "assemble",
        }
    }
}

struct AdapterState {
    adapter: RestartAdapter<FileSnapshot>,
    subject: String,
    principal: String,
    /// Candidate default: `/assemble` only registers+dispatches. The persisted
    /// receipt is written only by a later `/complete` after the Host emits a
    /// trusted completed turn. `Assemble` is retained only as a legacy fixture.
    commit_mode: CommitMode,
    /// Deterministic in-flight fixture: for these turn ordinals `/assemble`
    /// registers and dispatches but returns before complete; completion must
    /// arrive later through `/complete`. Empty = follow commit_mode.
    hold_turns: Vec<u64>,
}

impl AdapterState {
    fn request_principal(&self, body: &str) -> Result<Option<String>, (u16, &'static str)> {
        match json_find(body, "principalDigest") {
            None | Some(JsonValue::Null) => Ok(None),
            Some(JsonValue::String(principal))
                if !principal.trim().is_empty() && principal.len() <= 256 =>
            {
                Ok(Some(principal))
            }
            _ => Err((422, "CORE_REQUEST_PRINCIPAL")),
        }
    }

    fn authority_for(&self, principal: Option<&str>) -> Authority {
        let principal = principal.unwrap_or(self.principal.as_str());
        Authority::new(self.subject.as_str(), principal, 1).expect("synthetic authority")
    }

    fn handle_assemble(&mut self, body: &str) -> Result<(String, String), (u16, &'static str)> {
        let turn = match json_find(body, "turn") {
            Some(JsonValue::Number(turn)) if turn >= 1 => turn,
            _ => return Err((422, "CORE_REQUEST_TURN")),
        };
        let session = match json_find(body, "sessionId") {
            Some(JsonValue::String(session)) if !session.trim().is_empty() => session,
            Some(JsonValue::Null) | None => "synthetic-session".to_string(),
            _ => return Err((422, "CORE_REQUEST_SESSION")),
        };
        let input_len = match json_find(body, "inputText") {
            Some(JsonValue::String(input)) => input.len(),
            _ => 0,
        };
        let requested_principal = self.request_principal(body)?;
        let key =
            TurnKey::new(session.as_str(), turn).map_err(|_| (422, "CORE_REQUEST_SESSION"))?;
        let authority = self.authority_for(requested_principal.as_deref());

        let registered = self.adapter.register(key.clone(), authority.clone());
        let held = self.hold_turns.contains(&turn);
        let (decision, dispatch_decision) = match registered {
            Decision::Existing(State::Committed) => (Decision::Existing(State::Committed), None),
            Decision::Existing(State::Active) | Decision::Registered => {
                let dispatched = self.adapter.dispatch(&key);
                if held
                    || self.commit_mode == CommitMode::HostTurnEnd
                    || dispatched != Decision::DispatchPermit
                {
                    (dispatched, Some(dispatched))
                } else {
                    let candidate = format!(
                        "[SYNTHETIC RUST CORE] 隔离投影保持连续；第 {turn} 轮会话归并已记录。输入长度 {input_len}。"
                    );
                    let settled = self.adapter.complete(&key, Some(&authority), candidate);
                    (settled, Some(dispatched))
                }
            }
            other => (other, None),
        };
        if matches!(decision, Decision::StorageStopped) {
            return Err((422, "CORE_STORAGE_STOPPED"));
        }
        let committed = self.adapter.committed(&key).unwrap_or("");
        let text = if committed.is_empty() {
            format!("[SYNTHETIC RUST CORE] 隔离投影保持连续；第 {turn} 轮等待归并。")
        } else {
            committed.to_string()
        };
        let dispatch_meta = match dispatch_decision {
            Some(value) => format!("\"{}\"", decision_label(value)),
            None => "null".to_string(),
        };
        // Only a durable previous receipt matching the caller's principal and known
        // Host receipt schema may be exposed as a bounded temporal witness.
        let previous = self.adapter.previous_committed(&key)
            .filter(|(ordinal, raw)| raw.len() <= 4096
                && matches!(json_find(raw, "schema"), Some(JsonValue::String(s)) if s == "vi-core-turn-receipt/1")
                && matches!(json_find(raw, "source"), Some(JsonValue::String(s)) if s == "rc2-session-event:turn/end:completed")
                && matches!(json_find(raw, "turn"), Some(JsonValue::Number(n)) if n == *ordinal)
                && matches!((json_find(raw, "principalDigest"), requested_principal.as_deref()), (Some(JsonValue::String(s)), Some(p)) if s == p))
            .map(|(_, raw)| format!("\"{}\"", json_escape(raw)))
            .unwrap_or_else(|| "null".to_string());
        let metadata = format!(
            "{{\"schema\":\"{SCHEMA}\",\"version\":\"{VERSION}\",\"turn\":{turn},\"sessionId\":\"{}\",\"decision\":\"{}\",\"registeredDecision\":\"{}\",\"dispatchDecision\":{dispatch_meta},\"commitMode\":\"{}\",\"committed\":{},\"inputLength\":{input_len},\"previousReceipt\":{previous}}}",
            json_escape(&session),
            decision_label(decision),
            decision_label(registered),
            self.commit_mode.label(),
            !committed.is_empty(),
        );
        Ok((text, metadata))
    }

    fn handle_attest(&mut self, body: &str) -> Result<String, (u16, &'static str)> {
        let turn = match json_find(body, "turn") {
            Some(JsonValue::Number(turn)) if turn >= 1 => turn,
            _ => return Err((422, "CORE_REQUEST_TURN")),
        };
        let session = match json_find(body, "sessionId") {
            Some(JsonValue::String(session)) if !session.trim().is_empty() => session,
            _ => return Err((422, "CORE_REQUEST_SESSION")),
        };
        let candidate = match json_find(body, "candidate") {
            Some(JsonValue::String(candidate))
                if !candidate.trim().is_empty() && candidate.len() <= 32768 =>
            {
                candidate
            }
            _ => return Err((422, "CORE_REQUEST_CANDIDATE")),
        };
        let projection = match json_find(body, "projectionSha256") {
            Some(JsonValue::String(projection))
                if projection.len() == 64
                    && projection.bytes().all(|b| b.is_ascii_hexdigit()) =>
            {
                projection
            }
            _ => return Err((422, "CORE_REQUEST_PROJECTION")),
        };
        let requested_principal = self.request_principal(body)?;
        let key =
            TurnKey::new(session.as_str(), turn).map_err(|_| (422, "CORE_REQUEST_SESSION"))?;
        let authority = self.authority_for(requested_principal.as_deref());
        let decision = self.adapter.attest(&key, &authority, &projection, candidate);
        if matches!(decision, Decision::StorageStopped) {
            return Err((422, "CORE_STORAGE_STOPPED"));
        }
        Ok(format!(
            "{{\"ok\":true,\"decision\":\"{}\",\"attested\":{},\"turn\":{turn},\"sessionId\":\"{}\"}}",
            decision_label(decision),
            matches!(decision, Decision::Attested | Decision::Existing(State::Committed)),
            json_escape(&session)
        ))
    }

    fn handle_complete(&mut self, body: &str) -> Result<String, (u16, &'static str)> {
        let turn = match json_find(body, "turn") {
            Some(JsonValue::Number(turn)) if turn >= 1 => turn,
            _ => return Err((422, "CORE_REQUEST_TURN")),
        };
        let session = match json_find(body, "sessionId") {
            Some(JsonValue::String(session)) if !session.trim().is_empty() => session,
            _ => return Err((422, "CORE_REQUEST_SESSION")),
        };
        let candidate = match json_find(body, "candidate") {
            Some(JsonValue::String(candidate)) if !candidate.trim().is_empty() => candidate,
            _ => return Err((422, "CORE_REQUEST_CANDIDATE")),
        };
        let requested_principal = self.request_principal(body)?;
        let key =
            TurnKey::new(session.as_str(), turn).map_err(|_| (422, "CORE_REQUEST_SESSION"))?;
        let authority = self.authority_for(requested_principal.as_deref());
        let decision = self.adapter.complete(&key, Some(&authority), candidate);
        if matches!(decision, Decision::StorageStopped) {
            return Err((422, "CORE_STORAGE_STOPPED"));
        }
        let committed = self.adapter.committed(&key).unwrap_or("");
        Ok(format!(
            "{{\"ok\":true,\"decision\":\"{}\",\"committed\":{},\"turn\":{turn},\"sessionId\":\"{}\"}}",
            decision_label(decision),
            !committed.is_empty(),
            json_escape(&session)
        ))
    }

    fn handle_cancel(&mut self, body: &str) -> Result<String, (u16, &'static str)> {
        self.handle_terminal(body, false)
    }

    fn handle_revoke(&mut self, body: &str) -> Result<String, (u16, &'static str)> {
        self.handle_terminal(body, true)
    }

    fn handle_terminal(&mut self, body: &str, revoke: bool) -> Result<String, (u16, &'static str)> {
        let turn = match json_find(body, "turn") {
            Some(JsonValue::Number(turn)) if turn >= 1 => turn,
            _ => return Err((422, "CORE_REQUEST_TURN")),
        };
        let session = match json_find(body, "sessionId") {
            Some(JsonValue::String(session)) if !session.trim().is_empty() => session,
            _ => return Err((422, "CORE_REQUEST_SESSION")),
        };
        let requested_principal = self.request_principal(body)?;
        let key =
            TurnKey::new(session.as_str(), turn).map_err(|_| (422, "CORE_REQUEST_SESSION"))?;
        let transition = |state: &mut RestartAdapter<FileSnapshot>, key: &TurnKey| {
            if revoke {
                state.revoke(key)
            } else {
                state.cancel(key)
            }
        };
        let decision = match requested_principal.as_deref() {
            Some(principal) => {
                let authority = self.authority_for(Some(principal));
                match self.adapter.observe(&key, Some(&authority)) {
                    Decision::Existing(State::Active) | Decision::Unknown => {
                        transition(&mut self.adapter, &key)
                    }
                    other => other,
                }
            }
            None => transition(&mut self.adapter, &key),
        };
        Ok(format!(
            "{{\"ok\":true,\"decision\":\"{}\",\"turn\":{turn},\"sessionId\":\"{}\"}}",
            decision_label(decision),
            json_escape(&session)
        ))
    }
}

fn main() -> io::Result<()> {
    let snapshot_path =
        PathBuf::from(env::var("VI_CORE_SNAPSHOT_FILE").expect("VI_CORE_SNAPSHOT_FILE"));
    let discovery_path = env::var("VI_CORE_STATE_FILE").ok();
    let request_log = env::var("VI_CORE_REQUEST_LOG").ok();
    let token = env::var("VI_CORE_TOKEN").expect("VI_CORE_TOKEN");
    if token.len() < 32 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "CORE_TOKEN_REQUIRED",
        ));
    }
    let subject = env_or("VI_CORE_SUBJECT", "synthetic-sirius");
    let principal = env_or("VI_CORE_PRINCIPAL", "synthetic-owner");
    let commit_mode = match env::var("VI_CORE_COMMIT_MODE").ok().as_deref() {
        None | Some("host-turn-end") => CommitMode::HostTurnEnd,
        Some("assemble") => CommitMode::Assemble,
        Some(_) => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "CORE_COMMIT_MODE_INVALID",
            ))
        }
    };
    let store = FileSnapshot::new(snapshot_path.clone());
    let adapter = if snapshot_path.exists() {
        RestartAdapter::reopen(store)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "CORE_SNAPSHOT_INVALID"))?
    } else {
        RestartAdapter::initialize(store)
            .map_err(|_| io::Error::new(io::ErrorKind::Other, "CORE_SNAPSHOT_INIT_FAILED"))?
    };
    let state = Mutex::new(AdapterState {
        adapter,
        subject,
        principal,
        commit_mode,
        hold_turns: env::var("VI_CORE_HOLD_TURNS")
            .ok()
            .map(|raw| {
                raw.split(',')
                    .filter_map(|part| part.trim().parse::<u64>().ok())
                    .collect()
            })
            .unwrap_or_default(),
    });

    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    let started_at = now_utc();
    if let Some(path) = discovery_path {
        fs::write(&path, discovery_state(port, &token, &started_at))?;
    }
    eprintln!(
        "{SCHEMA} ready port={port} pid={} version={VERSION}",
        std::process::id()
    );

    for stream in listener.incoming() {
        let mut stream = stream?;
        let (method, path, authorization, content_length) = read_headers(&mut stream)?;
        let body = read_body(&mut stream, content_length)?;
        let body_str = String::from_utf8_lossy(&body).into_owned();
        if let Some(log_path) = &request_log {
            let turn = match json_find(&body_str, "turn") {
                Some(JsonValue::Number(turn)) => Some(turn),
                _ => None,
            };
            let session = match json_find(&body_str, "sessionId") {
                Some(JsonValue::String(session)) => Some(session),
                _ => None,
            };
            let entry = format!(
                "{{\"at\":\"{}\",\"method\":\"{}\",\"path\":\"{}\",\"turn\":{},\"sessionId\":\"{}\"}}\n",
                now_utc(), method, path, turn.map_or("null".into(), |v| v.to_string()), session.as_deref().unwrap_or("")
            );
            let _ = OpenOptions::new()
                .create(true)
                .append(true)
                .open(log_path)
                .and_then(|mut f| f.write_all(entry.as_bytes()));
        }
        if authorization != format!("Bearer {token}") {
            let _ = send_error(&mut stream, 401, "CORE_UNAUTHORIZED");
            continue;
        }
        let response = match (method.as_str(), path.as_str()) {
            ("GET", "/health") => Ok(format!(
                "{{\"ok\":true,\"schema\":\"{SCHEMA}\",\"version\":\"{VERSION}\",\"pid\":{},\"startedAt\":\"{started_at}\"}}",
                std::process::id()
            )),
            ("POST", "/assemble") => {
                let mut guard = state.lock().expect("adapter state lock");
                match guard.handle_assemble(&body_str) {
                    Ok((text, metadata)) => Ok(format!(
                        "{{\"text\":\"{}\",\"metadata\":{metadata}}}",
                        json_escape(&text)
                    )),
                    Err((status, code)) => Err((status, code)),
                }
            }
            ("POST", "/cancel") => {
                let mut guard = state.lock().expect("adapter state lock");
                guard.handle_cancel(&body_str)
            }
            ("POST", "/revoke") => {
                let mut guard = state.lock().expect("adapter state lock");
                guard.handle_revoke(&body_str)
            }
            ("POST", "/attest") => {
                let mut guard = state.lock().expect("adapter state lock");
                guard.handle_attest(&body_str)
            }
            ("POST", "/complete") => {
                let mut guard = state.lock().expect("adapter state lock");
                guard.handle_complete(&body_str)
            }
            _ => Err((404, "CORE_NOT_FOUND")),
        };
        match response {
            Ok(json) => send_json(&mut stream, 200, &json)?,
            Err((status, code)) => send_error(&mut stream, status, code)?,
        }
    }
    Ok(())
}

fn now_utc() -> String {
    let since = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}.{:06}Z", since.as_secs(), since.subsec_micros())
}

#[cfg(test)]
mod snapshot_tests {
    use super::*;

    fn test_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = env::temp_dir().join(format!(
            "vi-core-snapshot-{}-{name}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create test dir");
        dir
    }

    fn adapter_state_at(path: &Path, commit_mode: CommitMode) -> AdapterState {
        let store = FileSnapshot::new(path.to_path_buf());
        let adapter = if path.exists() {
            RestartAdapter::reopen(store).expect("reopen")
        } else {
            RestartAdapter::initialize(store).expect("initialize")
        };
        AdapterState {
            adapter,
            subject: "synthetic-sirius".into(),
            principal: "synthetic-owner".into(),
            commit_mode,
            hold_turns: Vec::new(),
        }
    }

    #[test]
    fn deferred_assemble_only_registers_and_later_complete_persists_turn_receipt() {
        let dir = test_dir("deferred-complete");
        let path = dir.join("core-snapshot.bin");
        let mut state = adapter_state_at(&path, CommitMode::HostTurnEnd);
        let assemble = "{\"turn\":1,\"sessionId\":\"session-deferred\",\"inputText\":\"hi\",\"principalDigest\":\"principal-A\"}";
        let (text, metadata) = state.handle_assemble(assemble).expect("assemble");
        assert!(text.contains("等待归并"));
        assert!(metadata.contains("\"commitMode\":\"host-turn-end\""));
        assert!(metadata.contains("\"decision\":\"DispatchPermit\""));
        assert!(metadata.contains("\"committed\":false"));

        let complete = "{\"turn\":1,\"sessionId\":\"session-deferred\",\"candidate\":\"receipt-1\",\"principalDigest\":\"principal-A\"}";
        let settled = state.handle_complete(complete).expect("complete");
        assert!(settled.contains("\"decision\":\"Settled:Committed\""));
        assert!(settled.contains("\"committed\":true"));

        let duplicate = "{\"turn\":1,\"sessionId\":\"session-deferred\",\"candidate\":\"altered-late\",\"principalDigest\":\"principal-A\"}";
        let duplicate_result = state.handle_complete(duplicate).expect("duplicate");
        assert!(duplicate_result.contains("\"decision\":\"Existing:Committed\""));
        assert!(duplicate_result.contains("\"committed\":true"));
        drop(state);

        // Reopen must keep the first committed candidate and not accept a new one.
        let mut reopened = adapter_state_at(&path, CommitMode::HostTurnEnd);
        let (text_after, metadata_after) = reopened
            .handle_assemble(assemble)
            .expect("assemble after reopen");
        assert!(text_after.contains("receipt-1"));
        assert!(metadata_after.contains("\"decision\":\"Existing:Committed\""));
        assert!(metadata_after.contains("\"committed\":true"));
        let after_duplicate = reopened.handle_complete(duplicate).expect("late complete");
        assert!(after_duplicate.contains("\"decision\":\"Existing:Committed\""));
        assert!(after_duplicate.contains("\"committed\":true"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prior_completed_time_is_strictly_session_principal_and_ordinal_bound() {
        let dir = test_dir("subject-temporal-read");
        let path = dir.join("core-snapshot.bin");
        let mut state = adapter_state_at(&path, CommitMode::HostTurnEnd);
        let input = |turn, session: &str, principal: &str| format!(
            r#"{{"turn":{turn},"sessionId":"{session}","inputText":"hi","principalDigest":"{principal}"}}"#
        );
        let receipt = r#"{"schema":"vi-core-turn-receipt/1","source":"rc2-session-event:turn/end:completed","turn":1,"principalDigest":"principal-A","eventSeq":5,"eventTime":1780000000000}"#;
        let (_, initial) = state.handle_assemble(&input(1,"session-A","principal-A")).unwrap();
        assert!(initial.contains(r#""previousReceipt":null"#));
        let complete = format!(r#"{{"turn":1,"sessionId":"session-A","principalDigest":"principal-A","candidate":"{}"}}"#,json_escape(receipt));
        let done = state.handle_complete(&complete).unwrap();
        assert!(done.contains(r#""committed":true"#));
        let (_, same_turn)=state.handle_assemble(&input(1,"session-A","principal-A")).unwrap();
        assert!(same_turn.contains(r#""previousReceipt":null"#));
        drop(state);
        let mut reopened=adapter_state_at(&path,CommitMode::HostTurnEnd);
        let (_, same)=reopened.handle_assemble(&input(2,"session-A","principal-A")).unwrap();
        assert!(matches!(json_find(&same,"previousReceipt"),Some(JsonValue::String(s)) if s==receipt));
        let (_, other)=reopened.handle_assemble(&input(1,"session-B","principal-A")).unwrap();
        assert!(other.contains(r#""previousReceipt":null"#));
        let (_, foreign)=reopened.handle_assemble(&input(3,"session-A","principal-B")).unwrap();
        assert!(foreign.contains(r#""previousReceipt":null"#));
        // Active ordinal 2 was never completed: do not use it as a time witness.
        let (_, again)=reopened.handle_assemble(&input(4,"session-A","principal-A")).unwrap();
        assert!(matches!(json_find(&again,"previousReceipt"),Some(JsonValue::String(s)) if s==receipt));
    }

    #[test]
    fn principal_mismatch_never_commits_turn_or_cancels_other_principal() {
        let dir = test_dir("principal-mismatch");
        let path = dir.join("core-snapshot.bin");
        let mut state = adapter_state_at(&path, CommitMode::HostTurnEnd);
        let assemble = "{\"turn\":1,\"sessionId\":\"session-principal\",\"inputText\":\"hi\",\"principalDigest\":\"principal-A\"}";
        let (_, metadata) = state.handle_assemble(assemble).expect("assemble");
        assert!(metadata.contains("\"committed\":false"));
        let wrong = "{\"turn\":1,\"sessionId\":\"session-principal\",\"candidate\":\"receipt-x\",\"principalDigest\":\"principal-B\"}";
        let mismatch = state.handle_complete(wrong).expect("mismatch complete");
        assert!(mismatch.contains("\"decision\":\"Settled:AuthorityConflict\""));
        assert!(mismatch.contains("\"committed\":false"));
        let later = state
            .handle_complete(
                "{\"turn\":1,\"sessionId\":\"session-principal\",\"candidate\":\"receipt-x\",\"principalDigest\":\"principal-A\"}",
            )
            .expect("late matching complete");
        assert!(later.contains("\"decision\":\"Existing:AuthorityConflict\""));
        assert!(later.contains("\"committed\":false"));

        let assemble_two = "{\"turn\":2,\"sessionId\":\"session-principal\",\"inputText\":\"hi\",\"principalDigest\":\"principal-A\"}";
        state.handle_assemble(assemble_two).expect("assemble two");
        let wrong_cancel = state
            .handle_cancel(
                "{\"turn\":2,\"sessionId\":\"session-principal\",\"principalDigest\":\"principal-B\"}",
            )
            .expect("wrong cancel");
        assert!(wrong_cancel.contains("\"decision\":\"Settled:AuthorityConflict\""));
        let cannot_complete = state
            .handle_complete(
                "{\"turn\":2,\"sessionId\":\"session-principal\",\"candidate\":\"receipt-y\",\"principalDigest\":\"principal-A\"}",
            )
            .expect("complete after wrong cancel");
        assert!(cannot_complete.contains("\"committed\":false"));

        let assemble_three = "{\"turn\":3,\"sessionId\":\"session-principal\",\"inputText\":\"hi\",\"principalDigest\":\"principal-A\"}";
        state
            .handle_assemble(assemble_three)
            .expect("assemble three");
        let revoked = state
            .handle_revoke(
                "{\"turn\":3,\"sessionId\":\"session-principal\",\"principalDigest\":\"principal-A\"}",
            )
            .expect("revoke failed turn");
        assert!(revoked.contains("\"decision\":\"Settled:Revoked\""));
        let late_complete = state
            .handle_complete(
                "{\"turn\":3,\"sessionId\":\"session-principal\",\"candidate\":\"receipt-z\",\"principalDigest\":\"principal-A\"}",
            )
            .expect("late complete after revoke");
        assert!(late_complete.contains("\"decision\":\"Existing:Revoked\""));
        assert!(late_complete.contains("\"committed\":false"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn assemble_commit_mode_remains_explicit_legacy_fixture_only() {
        let dir = test_dir("legacy-assemble");
        let path = dir.join("core-snapshot.bin");
        let mut state = adapter_state_at(&path, CommitMode::Assemble);
        let (text, metadata) = state
            .handle_assemble("{\"turn\":1,\"sessionId\":\"session-legacy\",\"inputText\":\"hi\"}")
            .expect("assemble");
        assert!(text.contains("[SYNTHETIC RUST CORE]"));
        assert!(metadata.contains("\"commitMode\":\"assemble\""));
        assert!(metadata.contains("\"committed\":true"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn initial_create_and_overwrite_leave_one_snapshot_file() {
        let dir = test_dir("create-overwrite");
        let path = dir.join("nested/core-snapshot.bin");
        let mut store = FileSnapshot::new(path.clone());
        assert_eq!(store.load().expect("fresh load"), None);

        store.replace(b"first").expect("initial replace");
        assert_eq!(fs::read(&path).expect("read first"), b"first");
        assert!(!path.with_extension("snapshot-new").exists());

        store.replace(b"second").expect("overwrite replace");
        assert_eq!(fs::read(&path).expect("read second"), b"second");
        assert_eq!(store.load().expect("load second"), Some(b"second".to_vec()));
        assert!(!path.with_extension("snapshot-new").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refused_replace_keeps_old_snapshot_readable() {
        let dir = test_dir("refusal");
        let path = dir.join("core-snapshot.bin");
        let mut store = FileSnapshot::new(path.clone());
        store.replace(b"old-readable").expect("seed snapshot");

        // Refuse a new replacement by occupying the fixed temp path. The old
        // snapshot must stay byte-identical and readable after the error.
        let blocked_temp = path.with_extension("snapshot-new");
        fs::create_dir(&blocked_temp).expect("block temp path");
        let result = store.replace(b"new-refused");
        assert!(result.is_err());
        assert_eq!(
            fs::read(&path).expect("old still readable"),
            b"old-readable"
        );
        assert_eq!(
            store.load().expect("load old"),
            Some(b"old-readable".to_vec())
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clean_exit_then_reopen_reads_committed_snapshot() {
        let dir = test_dir("reopen");
        let path = dir.join("core-snapshot.bin");
        let key = TurnKey::new("session-reopen", 1).expect("turn key");
        let authority =
            Authority::new("synthetic-sirius", "synthetic-owner", 1).expect("authority");

        {
            let mut adapter = RestartAdapter::initialize(FileSnapshot::new(path.clone()))
                .ok()
                .expect("initialize snapshot");
            assert_eq!(
                adapter.register(key.clone(), authority.clone()),
                Decision::Registered
            );
            assert_eq!(adapter.dispatch(&key), Decision::DispatchPermit);
            assert_eq!(
                adapter.complete(&key, Some(&authority), "persisted-value".to_string()),
                Decision::Settled(State::Committed)
            );
        }

        let adapter = RestartAdapter::reopen(FileSnapshot::new(path.clone()))
            .ok()
            .expect("reopen snapshot");
        assert_eq!(adapter.committed(&key), Some("persisted-value"));

        let _ = fs::remove_dir_all(&dir);
    }

    struct MockOps {
        files: std::cell::RefCell<std::collections::HashMap<PathBuf, Vec<u8>>>,
        replace_error: Option<i32>,
        move_old_on_1177: bool,
        move_backup_error: Option<i32>,
        replace_calls: std::cell::Cell<usize>,
        backup_moves: std::cell::Cell<usize>,
    }

    impl MockOps {
        fn new(files: &[(&Path, &[u8])], replace_error: Option<i32>, move_old: bool) -> Self {
            let map = files
                .iter()
                .map(|(path, bytes)| (path.to_path_buf(), bytes.to_vec()))
                .collect();
            Self {
                files: std::cell::RefCell::new(map),
                replace_error,
                move_old_on_1177: move_old,
                move_backup_error: None,
                replace_calls: std::cell::Cell::new(0),
                backup_moves: std::cell::Cell::new(0),
            }
        }

        fn read(&self, path: &Path) -> Option<Vec<u8>> {
            self.files.borrow().get(path).cloned()
        }
    }

    impl SnapshotCommitOps for MockOps {
        fn exists(&self, path: &Path) -> bool {
            self.files.borrow().contains_key(path)
        }

        fn move_first(&self, temp: &Path, target: &Path) -> io::Result<()> {
            let mut files = self.files.borrow_mut();
            if files.contains_key(target) {
                return Err(io::Error::from_raw_os_error(ERROR_ALREADY_EXISTS));
            }
            let bytes = files
                .remove(temp)
                .ok_or_else(|| io::Error::from_raw_os_error(2))?;
            files.insert(target.to_path_buf(), bytes);
            Ok(())
        }

        fn move_backup(&self, backup: &Path, target: &Path) -> io::Result<()> {
            self.backup_moves.set(self.backup_moves.get() + 1);
            if let Some(code) = self.move_backup_error {
                return Err(io::Error::from_raw_os_error(code));
            }
            let mut files = self.files.borrow_mut();
            if files.contains_key(target) {
                return Err(io::Error::from_raw_os_error(ERROR_ALREADY_EXISTS));
            }
            let bytes = files
                .remove(backup)
                .ok_or_else(|| io::Error::from_raw_os_error(2))?;
            files.insert(target.to_path_buf(), bytes);
            Ok(())
        }

        fn replace_existing(&self, target: &Path, temp: &Path, backup: &Path) -> io::Result<()> {
            self.replace_calls.set(self.replace_calls.get() + 1);
            let mut files = self.files.borrow_mut();
            if let Some(code) = self.replace_error {
                if code == ERROR_UNABLE_TO_MOVE_REPLACEMENT_2 && self.move_old_on_1177 {
                    if let Some(old) = files.remove(target) {
                        files.insert(backup.to_path_buf(), old);
                    }
                }
                return Err(io::Error::from_raw_os_error(code));
            }
            let new_bytes = files
                .remove(temp)
                .ok_or_else(|| io::Error::from_raw_os_error(2))?;
            if let Some(old) = files.get(target).cloned() {
                files.insert(backup.to_path_buf(), old);
            }
            files.insert(target.to_path_buf(), new_bytes);
            Ok(())
        }

        fn remove_file(&self, path: &Path) -> io::Result<()> {
            self.files.borrow_mut().remove(path);
            Ok(())
        }
    }

    #[test]
    fn mock_first_creation_uses_move_without_replace_call() {
        let target = PathBuf::from("/mock/first/target");
        let temp = PathBuf::from("/mock/first/temp");
        let backup = PathBuf::from("/mock/first/backup");
        let ops = MockOps::new(&[(&temp, b"first")], None, false);
        commit_snapshot_with_ops(&ops, &temp, &target, &backup).expect("first create");
        assert_eq!(ops.replace_calls.get(), 0);
        assert_eq!(ops.read(&target), Some(b"first".to_vec()));
        assert_eq!(ops.read(&temp), None);
    }

    #[test]
    fn injected_1176_returns_original_error_and_keeps_target() {
        let target = PathBuf::from("/mock/1176/target");
        let temp = PathBuf::from("/mock/1176/temp");
        let backup = PathBuf::from("/mock/1176/backup");
        let ops = MockOps::new(&[(&target, b"old"), (&temp, b"new")], Some(1176), false);
        let error = commit_snapshot_with_ops(&ops, &temp, &target, &backup)
            .expect_err("1176 must propagate");
        assert_eq!(error.raw_os_error(), Some(1176));
        assert_eq!(ops.read(&target), Some(b"old".to_vec()));
        assert_eq!(ops.read(&temp), None);
        assert_eq!(ops.read(&backup), None);
    }

    #[test]
    fn injected_1177_restores_old_snapshot_from_backup_and_returns_1177() {
        let target = PathBuf::from("/mock/1177/target");
        let temp = PathBuf::from("/mock/1177/temp");
        let backup = PathBuf::from("/mock/1177/backup");
        let ops = MockOps::new(&[(&target, b"old"), (&temp, b"new")], Some(1177), true);
        let error = commit_snapshot_with_ops(&ops, &temp, &target, &backup)
            .expect_err("1177 must propagate");
        assert_eq!(error.raw_os_error(), Some(1177));
        assert_eq!(ops.read(&target), Some(b"old".to_vec()));
        assert_eq!(ops.read(&backup), None);
        assert_eq!(ops.read(&temp), None);
        assert!(ops.backup_moves.get() >= 1);
    }

    #[test]
    fn injected_1177_restore_failure_keeps_recognizable_backup_and_retry_recovers() {
        let target = PathBuf::from("/mock/1177-fail/target");
        let temp = PathBuf::from("/mock/1177-fail/temp");
        let backup = PathBuf::from("/mock/1177-fail/backup");
        let mut ops = MockOps::new(&[(&target, b"old"), (&temp, b"new")], Some(1177), true);
        ops.move_backup_error = Some(5);
        let error = commit_snapshot_with_ops(&ops, &temp, &target, &backup)
            .expect_err("1177 must propagate even when restore fails");
        assert_eq!(error.raw_os_error(), Some(1177));
        assert_eq!(ops.read(&target), None);
        assert_eq!(ops.read(&backup), Some(b"old".to_vec()));

        ops.move_backup_error = None;
        ops.replace_error = None;
        ops.files
            .borrow_mut()
            .insert(temp.clone(), b"new-after-retry".to_vec());
        commit_snapshot_with_ops(&ops, &temp, &target, &backup).expect("retry recovers backup");
        assert_eq!(ops.read(&target), Some(b"new-after-retry".to_vec()));
        assert_eq!(ops.read(&backup), None);
    }

    #[cfg(windows)]
    #[test]
    fn locked_target_refuses_replace_and_keeps_old_snapshot_readable() {
        use std::fs::OpenOptions;
        use std::os::windows::fs::OpenOptionsExt;

        let dir = test_dir("windows-lock");
        let path = dir.join("core-snapshot.bin");
        let mut store = FileSnapshot::new(path.clone());
        store.replace(b"old-locked").expect("seed snapshot");

        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&path)
            .expect("lock target");
        let result = store.replace(b"new-refused");
        let error = result.expect_err("locked target must refuse replacement");
        assert!(matches!(error.raw_os_error(), Some(5) | Some(32)));
        drop(lock);
        assert_eq!(fs::read(&path).expect("old still readable"), b"old-locked");
        assert_eq!(
            store.load().expect("load old"),
            Some(b"old-locked".to_vec())
        );
        assert!(!path.with_extension("snapshot-backup").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
