//! Original R27 loopback transport; generic owner wrapper controls every call.
use std::{fs,io::{Read,Write},net::{TcpStream,ToSocketAddrs},time::Duration};
use serde_json::{json,Value};
#[derive(Debug,Clone,PartialEq,Eq)]
pub enum CoreError { Rejected(String) }
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const IO_TIMEOUT: Duration = Duration::from_secs(5);
const RPC_TIMEOUT: Duration = Duration::from_millis(1500);

// ---------------------------------------------------------------------------
// 基础 HTTP（仅 loopback 明文；DSH/Core 都只在本机回环）
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
struct LoopbackOrigin {
    host: String,
    port: u16,
    origin: String,
}

impl LoopbackOrigin {
    fn parse(url: &str) -> Result<Self, CoreError> {
        let trimmed = url.trim().trim_end_matches('/');
        let rest = trimmed
            .strip_prefix("http://")
            .ok_or_else(|| CoreError::Rejected("DSH_ORIGIN_INVALID".into()))?;
        let authority = rest.split('/').next().unwrap_or("");
        if authority.is_empty() || authority.contains('@') || authority.contains('?') || authority.contains('#') {
            return Err(CoreError::Rejected("DSH_ORIGIN_INVALID".into()));
        }
        let (host, port) = if authority.starts_with('[') {
            let end = authority
                .find(']')
                .ok_or_else(|| CoreError::Rejected("DSH_ORIGIN_INVALID".into()))?;
            let host = authority[..=end].trim_matches(|c| c == '[' || c == ']').to_string();
            let port = if let Some(rest) = authority[end + 1..].strip_prefix(':') {
                rest.parse::<u16>().map_err(|_| CoreError::Rejected("DSH_ORIGIN_INVALID".into()))?
            } else {
                80
            };
            (host, port)
        } else if let Some((host, port)) = authority.rsplit_once(':') {
            (
                host.to_string(),
                port.parse::<u16>().map_err(|_| CoreError::Rejected("DSH_ORIGIN_INVALID".into()))?,
            )
        } else {
            (authority.to_string(), 80)
        };
        if port == 0 || !is_loopback(&host) {
            return Err(CoreError::Rejected("DSH_LOOPBACK_REQUIRED".into()));
        }
        let host_for_url = if host.contains(':') { format!("[{host}]") } else { host.clone() };
        let origin = if port == 80 { format!("http://{host_for_url}") } else { format!("http://{host_for_url}:{port}") };
        Ok(LoopbackOrigin { host, port, origin })
    }

    fn address(&self) -> String {
        if self.host.contains(':') { format!("[{}]:{}", self.host, self.port) } else { format!("{}:{}", self.host, self.port) }
    }
}

fn is_loopback(host: &str) -> bool {
    let host = host.trim_matches(|c| c == '[' || c == ']');
    host == "localhost"
        || host == "::1"
        || host.starts_with("127.")
        || host
            .split('.')
            .all(|part| !part.is_empty() && part.parse::<u8>().is_ok())
            && host.chars().filter(|c| *c == '.').count() == 3
            && host.starts_with("127.")
}

#[derive(Clone, Debug)]
struct HttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpResponse {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    fn set_cookies(&self) -> Vec<String> {
        self.headers
            .iter()
            .filter(|(key, _)| key.eq_ignore_ascii_case("set-cookie"))
            .map(|(_, value)| value.split(';').next().unwrap_or("").trim().to_string())
            .filter(|value| !value.is_empty())
            .collect()
    }

    fn json(&self) -> Result<Value, CoreError> {
        serde_json::from_slice(&self.body)
            .map_err(|_| CoreError::Rejected("DSH_RESPONSE_NOT_JSON".into()))
    }
}

pub(crate) const PROMPT_UNKNOWN: &str = "DSH_PROMPT_OUTCOME_UNKNOWN";

fn http_request(
    origin: &LoopbackOrigin,
    method: &str,
    path: &str,
    headers: &[(&str, String)],
    body: &[u8],
) -> Result<HttpResponse, CoreError> {
    http_request_scoped(origin, method, path, headers, body, None)
}

// Only C1 history supplies a lease. Other RPCs retain their exact original transport.
fn http_request_scoped(origin: &LoopbackOrigin, method: &str, path: &str,
    headers: &[(&str, String)], body: &[u8], lease: Option<&dyn Fn()->bool>) -> Result<HttpResponse, CoreError> {
    let start = std::time::Instant::now();
    let authorized = || lease.is_none_or(|valid| valid() && start.elapsed() < IO_TIMEOUT);
    let denied = || CoreError::Rejected("UI_SCOPE_STALE".into());
    if !authorized() { return Err(denied()); }
    if !path.starts_with('/') || path.contains('\r') || path.contains('\n') {
        return Err(CoreError::Rejected("HTTP_PATH_INVALID".into()));
    }
    let addr = origin
        .address()
        .to_socket_addrs()
        .map_err(|_| CoreError::Rejected("DSH_UNREACHABLE".into()))?
        .next()
        .ok_or_else(|| CoreError::Rejected("DSH_UNREACHABLE".into()))?;
    if !addr.ip().is_loopback() { return Err(CoreError::Rejected("DSH_LOOPBACK_REQUIRED".into())); }
    let mut stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)
        .map_err(|_| CoreError::Rejected(if path == "/api/session/prompt" {
            "DSH_PROMPT_NOT_CONNECTED"
        } else { "DSH_UNREACHABLE" }.into()))?;
    if !authorized() { return Err(denied()); }
    let slice = if lease.is_some() { Duration::from_millis(100) } else { IO_TIMEOUT };
    if lease.is_some() {
        stream.set_read_timeout(Some(slice)).and_then(|_| stream.set_write_timeout(Some(slice)))
            .map_err(|_| CoreError::Rejected("DSH_TIMEOUT_UNAVAILABLE".into()))?;
    } else {
        let _ = stream.set_read_timeout(Some(slice)); let _ = stream.set_write_timeout(Some(slice));
    }

    let mut request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\nContent-Length: {}\r\n",
        origin.address(),
        body.len()
    );
    for (name, value) in headers {
        if value.contains('\r') || value.contains('\n') {
            return Err(CoreError::Rejected("HTTP_HEADER_INVALID".into()));
        }
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str("\r\n");
    if !authorized() { return Err(denied()); }
    let unreachable = |_| CoreError::Rejected("DSH_UNREACHABLE".into());
    stream.write_all(request.as_bytes()).map_err(unreachable)?;
    if !authorized() { return Err(denied()); }
    stream.write_all(body).and_then(|_| stream.flush()).map_err(unreachable)?;

    let mut raw = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        if !authorized() { return Err(denied()); }
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if !authorized() { return Err(denied()); }
                // Scoped list only: discard oversized/unbounded response, never accumulate it on revocation.
                if lease.is_some() && raw.len().saturating_add(n)>32*1024*1024 {
                    return Err(CoreError::Rejected("DSH_RESPONSE_INVALID".into()));
                }
                raw.extend_from_slice(&buf[..n]);
                if let Some(end) = find_header_end(&raw) {
                    if let Some(length) = content_length(&raw[..end]) {
                        let expected = (end + 4).checked_add(length)
                            .ok_or_else(|| CoreError::Rejected("DSH_RESPONSE_INVALID".into()))?;
                        if raw.len() >= expected {
                            break;
                        }
                    }
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock || err.kind() == std::io::ErrorKind::TimedOut => {
                if lease.is_some() { continue; } else { break; }
            },
            Err(_) => return Err(CoreError::Rejected("DSH_UNREACHABLE".into())),
        }
    }
    if !authorized() { return Err(denied()); }
    parse_http_response(&raw)
}

fn find_header_end(raw: &[u8]) -> Option<usize> {
    raw.windows(4).position(|window| window == b"\r\n\r\n")
}

fn content_length(head: &[u8]) -> Option<usize> {
    let text = String::from_utf8_lossy(head);
    for line in text.lines().skip(1) {
        if let Some((key, value)) = line.split_once(':') {
            if key.eq_ignore_ascii_case("content-length") {
                return value.trim().parse::<usize>().ok();
            }
        }
    }
    None
}

fn parse_http_response(raw: &[u8]) -> Result<HttpResponse, CoreError> {
    let end = find_header_end(raw).ok_or_else(|| CoreError::Rejected("DSH_RESPONSE_INVALID".into()))?;
    let head = String::from_utf8_lossy(&raw[..end]);
    let mut lines = head.lines();
    let status_line = lines.next().unwrap_or("");
    let mut parts = status_line.split_whitespace();
    let _protocol = parts.next().ok_or_else(|| CoreError::Rejected("DSH_RESPONSE_INVALID".into()))?;
    let status = parts
        .next()
        .and_then(|v| v.parse::<u16>().ok())
        .ok_or_else(|| CoreError::Rejected("DSH_RESPONSE_INVALID".into()))?;
    let mut headers = Vec::new();
    for line in lines {
        if let Some((key, value)) = line.split_once(':') {
            headers.push((key.trim().to_string(), value.trim().to_string()));
        }
    }
    let body_raw = &raw[end + 4..];
    let mut response = HttpResponse { status, headers, body: body_raw.to_vec() };
    let chunked = response
        .header("transfer-encoding")
        .map(|v| v.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false);
    let lengths = response.headers.iter().filter(|(key, _)| key.eq_ignore_ascii_case("content-length"))
        .map(|(_, value)| value.parse::<usize>().map_err(|_| CoreError::Rejected("DSH_RESPONSE_INVALID".into())))
        .collect::<Result<Vec<_>, _>>()?;
    if lengths.windows(2).any(|pair| pair[0] != pair[1]) || (chunked && !lengths.is_empty()) {
        return Err(CoreError::Rejected("DSH_RESPONSE_INVALID".into()));
    }
    if chunked {
        response.body = decode_chunked(body_raw)?;
    } else if let Some(&length) = lengths.first() {
        if response.body.len() != length {
            return Err(CoreError::Rejected("DSH_RESPONSE_INVALID".into()));
        }
    }
    Ok(response)
}

fn decode_chunked(mut raw: &[u8]) -> Result<Vec<u8>, CoreError> {
    let mut out = Vec::new();
    loop {
        let line_end = raw.windows(2).position(|w| w == b"\r\n").ok_or_else(|| CoreError::Rejected("DSH_RESPONSE_INVALID".into()))?;
        let line = String::from_utf8_lossy(&raw[..line_end]);
        let size = usize::from_str_radix(line.split(';').next().unwrap_or("").trim(), 16)
            .map_err(|_| CoreError::Rejected("DSH_RESPONSE_INVALID".into()))?;
        raw = &raw[line_end + 2..];
        if size == 0 {
            // A final chunk must include the complete trailer section and blank line.
            loop {
                let end = raw.windows(2).position(|w| w == b"\r\n")
                    .ok_or_else(|| CoreError::Rejected("DSH_RESPONSE_INVALID".into()))?;
                if end == 0 {
                    if raw.len() != 2 {
                        return Err(CoreError::Rejected("DSH_RESPONSE_INVALID".into()));
                    }
                    return Ok(out);
                }
                let colon = raw[..end].iter().position(|&byte| byte == b':')
                    .ok_or_else(|| CoreError::Rejected("DSH_RESPONSE_INVALID".into()))?;
                if colon == 0 || raw[..colon].iter().any(|byte| !byte.is_ascii_graphic()) {
                    return Err(CoreError::Rejected("DSH_RESPONSE_INVALID".into()));
                }
                raw = &raw[end + 2..];
            }
        }
        let end = size.checked_add(2).ok_or_else(|| CoreError::Rejected("DSH_RESPONSE_INVALID".into()))?;
        if raw.len() < end || &raw[size..end] != b"\r\n" {
            return Err(CoreError::Rejected("DSH_RESPONSE_INVALID".into()));
        }
        out.extend_from_slice(&raw[..size]);
        raw = &raw[end..];
    }
}

fn percent_encode(value: &str) -> String {
    let mut out = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub(crate) fn random_hex(bytes: usize) -> String {
    let mut raw = vec![0u8; bytes];
    if let Ok(mut file) = fs::File::open("/dev/urandom") {
        if file.read_exact(&mut raw).is_ok() {
            return raw.iter().map(|b| format!("{b:02x}")).collect();
        }
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seed = format!("{nanos}-{}-{:p}", std::process::id(), &raw);
    let mut out = String::new();
    let mut x = 0xcbf29ce484222325u64 ^ (seed.len() as u64);
    for b in seed.bytes() {
        x ^= b as u64;
        x = x.wrapping_mul(0x100000001b3);
    }
    for _ in 0..bytes {
        x ^= x >> 29;
        x = x.wrapping_mul(0x9e3779b97f4a7c15);
        out.push_str(&format!("{:02x}", (x >> 24) as u8));
    }
    out
}

/// The selected and explicitly verified Host version determines the endpoint.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DshProtocol {
    Rc2,
    Rc0401,
    Alpha0411,
}
impl DshProtocol {
    pub fn parse(version: &str) -> Result<Self, CoreError> {
        match version {
            "0.3.0-rc.2" => Ok(Self::Rc2),
            "0.4.0-rc.1" => Ok(Self::Rc0401),
            "0.4.1-alpha.1" => Ok(Self::Alpha0411),
            _ => Err(CoreError::Rejected("DSH_RUNTIME_VERSION_UNSUPPORTED".into())),
        }
    }
    pub fn version(self) -> &'static str {
        match self { Self::Rc2 => "0.3.0-rc.2", Self::Rc0401 => "0.4.0-rc.1", Self::Alpha0411 => "0.4.1-alpha.1" }
    }
    fn page_endpoint(self) -> &'static str {
        match self { Self::Rc2 => "session/page", Self::Rc0401 | Self::Alpha0411 => "session/events" }
    }
}

/// 官方 DSH Host 的真客户端。
#[derive(Clone, Debug)]
pub struct DshHostClient {
    origin: LoopbackOrigin,
    token: String,
    cookie: String,
    timeout: Duration,
    protocol: DshProtocol,
}

impl DshHostClient {
    /// Historical direct/test constructor is explicitly RC2; never probes or falls back.
    
    pub fn new_for_protocol(origin: &str, token: impl Into<String>, protocol: DshProtocol) -> Result<Self, CoreError> {
        let token = token.into();
        if token.trim().is_empty() {
            return Err(CoreError::Rejected("DSH_TOKEN_MISSING".into()));
        }
        Ok(Self {
            origin: LoopbackOrigin::parse(origin)?,
            token,
            cookie: String::new(),
            timeout: RPC_TIMEOUT,
            protocol,
        })
    }

    pub fn origin(&self) -> &str {
        &self.origin.origin
    }

    pub fn with_cookie(mut self, cookie: impl Into<String>) -> Self {
        self.cookie = cookie.into();
        self
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// `GET /?token=` 交换官方浏览器会话 cookie（303 + `location: ./`）。
    pub fn authenticate(&mut self) -> Result<(), CoreError> {
        self.authenticate_scoped(None)
    }
    fn authenticate_scoped(&mut self, lease: Option<&dyn Fn()->bool>) -> Result<(), CoreError> {
        let path = format!("/?token={}", percent_encode(&self.token));
        let mut headers = Vec::new();
        if !self.cookie.is_empty() {
            headers.push(("cookie", self.cookie.clone()));
        }
        let response = http_request_scoped(&self.origin, "GET", &path, &headers, &[], lease)?;
        let cookies = response.set_cookies();
        match response.status {
            303 => {
                let location = response.header("location").unwrap_or("");
                if location != "./" && location != "/" {
                    return Err(CoreError::Rejected("DSH_REDIRECT_MISMATCH".into()));
                }
                if !cookies.is_empty() {
                    self.cookie = cookies.join("; ");
                    Ok(())
                } else if !self.cookie.is_empty() {
                    // 已持有有效 cookie 时 Host 会回裸 303，无新 Set-Cookie。
                    Ok(())
                } else {
                    Err(CoreError::Rejected("DSH_COOKIE_MISSING".into()))
                }
            }
            401 => Err(CoreError::Rejected("DSH_AUTH_REJECTED".into())),
            403 => Err(CoreError::Rejected("DSH_ORIGIN_REJECTED".into())),
            status => Err(CoreError::Rejected(format!("DSH_AUTH_HTTP_{status}"))),
        }
    }

    fn ensure_cookie(&mut self) -> Result<(), CoreError> {
        if self.cookie.is_empty() {
            self.authenticate()?;
        }
        Ok(())
    }

    pub fn cookie(&self) -> &str {
        &self.cookie
    }

    /// 真正退出时丢掉内存里的会话 cookie（返回是否原本持有）。
    pub fn clear_cookie(&mut self) -> bool {
        let had = !self.cookie.is_empty();
        self.cookie.clear();
        had
    }

    /// 官方 unary RPC：`POST /api/<endpoint>`，严格校验 `server-response`、`rpcId` 与 `result.ok`。
    pub fn rpc(&mut self, endpoint: &str, args: Value) -> Result<Value, CoreError> {
        self.rpc_inner(endpoint, args, false, None)
    }

    /// R3.2：与 [`rpc`] 同一条真实调用，但把 Host 明确给出的 `error.details.reason`
    /// （形如 `SESSION_MODEL_WORLD_SHARED` / `SESSION_ROUTE_BUSY`）原样带回；
    /// 旧 R27 `identityError(result.details?.reason ?? result.code)` 同一口径。
    pub fn rpc_reason(&mut self, endpoint: &str, args: Value) -> Result<Value, CoreError> {
        self.rpc_inner(endpoint, args, true, None)
    }

    pub(crate) fn rpc_inner(&mut self, endpoint: &str, args: Value, prefer_reason: bool, lease: Option<&dyn Fn()->bool>) -> Result<Value, CoreError> {
        let valid_endpoint = !endpoint.trim().is_empty()
            && !endpoint.starts_with('/')
            && !endpoint.contains('?')
            && !endpoint.contains('#')
            && !endpoint.contains("..")
            && !endpoint.contains('\\')
            && !endpoint.chars().any(|c| c.is_whitespace() || c.is_control())
            && endpoint.split('/').all(|segment| !segment.is_empty());
        if !valid_endpoint {
            return Err(CoreError::Rejected("DSH_ENDPOINT_INVALID".into()));
        }
        let prompt = endpoint == "session/prompt";
        let uncertain = || CoreError::Rejected(PROMPT_UNKNOWN.into());
        let mut response = HttpResponse { status: 0, headers: Vec::new(), body: Vec::new() };
        let mut rpc_id = String::new();
        for attempt in 0..2 {
            if lease.is_some_and(|valid| !valid()) { return Err(CoreError::Rejected("UI_SCOPE_STALE".into())); }
            if lease.is_some() {
                if self.cookie.is_empty() { self.authenticate_scoped(lease)?; }
            } else { self.ensure_cookie()?; }
            rpc_id = if prompt { args.pointer("/request/requestId").and_then(Value::as_str).filter(|x|x.len()==32&&x.bytes().all(|b|b.is_ascii_hexdigit())).map(str::to_owned).unwrap_or_else(||random_hex(16)) } else { random_hex(16) };
            let request = json!({
                "type": "client-request",
                "rpcId": rpc_id,
                "method": endpoint,
                "payload": { "args": args.clone() }
            });
            let body = serde_json::to_vec(&request)
                .map_err(|_| CoreError::Rejected("DSH_REQUEST_INVALID".into()))?;
            response = http_request_scoped(
                &self.origin,
                "POST",
                &format!("/api/{endpoint}"),
                &[
                    ("content-type", "application/json".to_string()),
                    ("cookie", self.cookie.clone()),
                ],
                &body, lease,
            )
            .map_err(|err| match &err {
                CoreError::Rejected(code) if lease.is_some() && code == "UI_SCOPE_STALE" => err,
                CoreError::Rejected(code) if code == "DSH_PROMPT_NOT_CONNECTED" => err,
                _ if prompt => uncertain(),
                _ => CoreError::Rejected("DSH_TIMEOUT".into()),
            })?;
            if response.status == 401 && prompt { self.cookie.clear(); }
            if response.status == 401 && attempt == 0 && !prompt {
                self.cookie.clear();
                continue;
            }
            break;
        }
        match response.status {
            200 => {}
            401 => return Err(CoreError::Rejected("DSH_API_NOT_ADMITTED".into())),
            403 => return Err(CoreError::Rejected("DSH_API_TRUST_REFUSED".into())),
            404 => return Err(CoreError::Rejected("DSH_API_ROUTE_MISSING".into())),
            _ if prompt => return Err(uncertain()),
            status => return Err(CoreError::Rejected(format!("DSH_API_HTTP_{status}"))),
        }
        let parsed = response.json().map_err(|e| if prompt { uncertain() } else { e })?;
        if prompt && (parsed["type"] != "server-response" || parsed["rpcId"] != rpc_id
            || !(parsed["result"]["ok"] == true || (parsed["result"]["ok"] == false
                && parsed.pointer("/result/error/code").and_then(Value::as_str).is_some_and(|s| !s.is_empty())))) {
            return Err(uncertain());
        }
        if parsed.get("type").and_then(Value::as_str) != Some("server-response") {
            return Err(CoreError::Rejected("DSH_RESPONSE_INVALID".into()));
        }
        if parsed.get("rpcId").and_then(Value::as_str) != Some(rpc_id.as_str()) {
            return Err(CoreError::Rejected("DSH_RPC_ID_MISMATCH".into()));
        }
        let result = parsed.get("result").ok_or_else(|| CoreError::Rejected("DSH_RESPONSE_INVALID".into()))?;
        if result.get("ok").and_then(Value::as_bool) == Some(true) {
            Ok(result.get("value").cloned().unwrap_or(Value::Null))
        } else {
            let error = result.get("error").cloned().unwrap_or(Value::Null);
            let code = error.get("code").and_then(Value::as_str).unwrap_or("DSH_RPC_FAILED");
            if prefer_reason {
                if let Some(reason) = error.pointer("/details/reason").and_then(Value::as_str)
                    .map(str::trim).filter(|reason| !reason.is_empty())
                {
                    return Err(CoreError::Rejected(reason.to_string()));
                }
            }
            Err(CoreError::Rejected(format!("DSH_RPC_{code}")))
        }
    }

    pub fn session_list(&mut self) -> Result<Vec<Value>, CoreError> {
        let value = self.rpc("session/list", json!({ "_request": {} }))?;
        Self::session_list_rows(value)
    }
    pub(crate) fn session_list_scoped(&mut self, lease: &dyn Fn()->bool) -> Result<Vec<Value>, CoreError> {
        let value = self.rpc_inner("session/list", json!({ "_request": {} }), false, Some(lease))?;
        Self::session_list_rows(value)
    }
    fn session_list_rows(value: Value) -> Result<Vec<Value>, CoreError> {
        value
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .ok_or_else(|| CoreError::Rejected("DSH_SESSION_LIST_INVALID".into()))
    }

    /// 显式切点的 `session/page`：真实 RC2 实测 `throughSeq` 为**包含式**日志切点（17→seq14–17），
    /// 显式 `0` 只回 seq0 `permission/preset`（`hasMore=false`），`null` 会被 `gateway/input-invalid` 拒绝。
    /// 取证：`内部验收记录`。
    pub fn session_page(&mut self, session_id: &str, through_seq: u64, max_messages: u32) -> Result<Value, CoreError> {
        if session_id.trim().is_empty() {
            return Err(CoreError::Rejected("DSH_SESSION_ID_REQUIRED".into()));
        }
        let page = self.rpc(
            self.protocol.page_endpoint(),
            json!({
                "request": {
                    "address": { "kind": "session", "sessionId": session_id },
                    "throughSeq": through_seq,
                    "maxMessages": max_messages
                }
            }),
        )?;
        self.validate_version_page(page, session_id, Some(through_seq))
    }

    /// 最新尾窗 `session/page`：JSON 中**根本不带 `throughSeq` 键**（省略→观测游标最新尾窗，非 0、非 null）。
    pub fn session_page_latest(&mut self, session_id: &str, max_messages: u32) -> Result<Value, CoreError> {
        if session_id.trim().is_empty() {
            return Err(CoreError::Rejected("DSH_SESSION_ID_REQUIRED".into()));
        }
        let page = self.rpc(
            self.protocol.page_endpoint(),
            json!({
                "request": {
                    "address": { "kind": "session", "sessionId": session_id },
                    "maxMessages": max_messages
                }
            }),
        )?;
        self.validate_version_page(page, session_id, None)
    }

    fn validate_version_page(&self, page: Value, sid: &str, cut: Option<u64>) -> Result<Value, CoreError> {
        if self.protocol == DshProtocol::Rc2 { return Ok(page); }
        let invalid = || CoreError::Rejected("DSH_RC1_EVENTS_CONTRACT_INVALID".into());
        let cursor = page.get("cursor").and_then(Value::as_u64).ok_or_else(invalid)?;
        if cut.is_some_and(|requested| cursor > requested)
            || page.get("hasMore").and_then(Value::as_bool).is_none()
            || page.get("sessionId").is_some_and(|v| v.as_str()!=Some(sid)) { return Err(invalid()); }
        let records = page.get("records").and_then(Value::as_array).ok_or_else(invalid)?;
        for entry in records {
            let event=entry.get("event").filter(|_| entry.get("type").and_then(Value::as_str)==Some("event")).ok_or_else(invalid)?;
            if event.get("seq").and_then(Value::as_u64).map_or(true, |seq| seq > cursor)
                || event.get("type").and_then(Value::as_str).is_none()
                || [entry.get("sessionId"),event.get("sessionId")].into_iter().flatten().any(|v|v.as_str()!=Some(sid))
                { return Err(invalid()); }
        }
        Ok(page)
    }

    pub fn session_prompt(&mut self, session_id: &str, request_id: &str, text: &str) -> Result<Value, CoreError> {
        if session_id.trim().is_empty() || request_id.trim().is_empty() || text.trim().is_empty() {
            return Err(CoreError::Rejected("DSH_PROMPT_INPUT_INVALID".into()));
        }
        self.rpc(
            "session/prompt",
            json!({
                "request": {
                    "requestId": request_id,
                    "sessionId": session_id,
                    "mode": "queue",
                    "content": [{ "type": "text", "text": text }],
                    "clientTimeZone": "UTC"
                }
            }),
        )
    }

    pub fn session_cancel(&mut self, session_id: &str) -> Result<Value, CoreError> {
        if session_id.trim().is_empty() {
            return Err(CoreError::Rejected("DSH_SESSION_ID_REQUIRED".into()));
        }
        let value = self.rpc("session/cancel", json!({ "request": { "sessionId": session_id } }))?;
        // 合同（vi-client-runtime contract.mjs）：result 为 { accepted: true }；accepted:false 不是取消确认。
        if value.get("accepted").and_then(Value::as_bool) != Some(true) {
            return Err(CoreError::Rejected("DSH_CANCEL_NOT_ACCEPTED".into()));
        }
        Ok(value)
    }

    pub(crate) fn guarded_session_cancel(&mut self, request: Value) -> Result<(), CoreError> {
        let value = self.rpc_reason("viSeenTurn/cancel", json!({"request":request}))?;
        if value["accepted"] != true || value["sessionId"] != request["sessionId"]
            || value["expectedTurn"] != request["expectedTurn"] {
            return Err(CoreError::Rejected("TURN_CANCEL_ACK_MISMATCH".into()));
        }
        Ok(())
    }

}
