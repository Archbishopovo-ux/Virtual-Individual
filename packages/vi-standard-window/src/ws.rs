//! 最小 WebSocket 客户端（仅 loopback，纯 `std` + `sha1`），用于现役 Host 的
//! `/api/remote.mux` → `session/follow` 事件流。只实现文本帧、分片、ping/pong 与 close，
//! 不引入第二套协议语义；握手、cookie 与帧格式对齐 `packages/vi-session-client/src/wire.mjs`。

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use serde_json::Value;
use sha1::{Digest, Sha1};

use crate::transport::CoreError;

const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const HEARTBEAT_IDLE:Duration=Duration::from_secs(15);
const HEARTBEAT_TIMEOUT:Duration=Duration::from_secs(5);

pub(crate) struct FollowSocket {
    stream: TcpStream,
    buffer: Vec<u8>,
    fragments: Vec<u8>,
    fragment_opcode: Option<u8>,
    last_fin: bool,
    closed: bool,
    max_message_bytes: usize,
    heartbeat_due: Option<Instant>,
    heartbeat_pending: Option<(Vec<u8>,Instant)>,
    last_read_at: Instant,
}

impl FollowSocket {
    /// 以现役 `/api/remote.mux` 握手建立连接并发出 `open` 帧。
    pub(crate) fn open(
        origin_host: &str,
        origin_port: u16,
        cookie: &str,
        stream_id: &str,
        session_id: &str,
        max_messages: u32,
    ) -> Result<Self, CoreError> {
        let mut socket = Self::connect(origin_host, origin_port, cookie, false)?;
        // 现役 `/api/remote.mux` open 帧：`payload.args` 是 endpoint 的实参（见 wire.mjs makeOpen
        // + openStream），`session/follow` 的参数必须包在 `args.request`，少了 `args` 会被 Host 拒绝。
        let open = serde_json::json!({
            "type": "open",
            "streamId": stream_id,
            "endpoint": "session/follow",
            "payload": {
                "args": {
                    "request": {
                        "address": { "kind": "session", "sessionId": session_id },
                        "assistantStream": true,
                        "maxMessages": max_messages
                    }
                }
            }
        });
        socket.send_text(&open.to_string())?;
        Ok(socket)
    }

    // Short-lived normal follow, separate from the passive history cursor.
    pub(crate) fn activate_bound(
        host: &str, port: u16, cookie: &str, id: &str, sid: &str,
    ) -> Result<Self, CoreError> {
        let mut socket = Self::connect(host, port, cookie, false)?;
        let frame = serde_json::json!({
            "type": "open", "streamId": id, "endpoint": "session/follow",
            "payload": {"args": {"request": {
                "address": {"kind": "session", "sessionId": sid},
                "activate": true, "maxMessages": 1
            }}}
        });
        socket.send_text(&frame.to_string())?;
        Ok(socket)
    }

    fn connect(origin_host: &str, origin_port: u16, cookie: &str, world: bool) -> Result<Self, CoreError> {
        let addr = resolve(origin_host, origin_port)?;
        let path = if world { "/" } else { "/api/remote.mux" };
        let connect_timeout = if world { Duration::from_millis(250) } else { Duration::from_secs(2) };
        let io_timeout = if world { Duration::from_millis(400) } else { Duration::from_secs(3) };
        let mut stream = TcpStream::connect_timeout(&addr, connect_timeout)
            .map_err(|_| CoreError::Rejected("DSH_FOLLOW_UNREACHABLE".into()))?;
        let _ = stream.set_read_timeout(Some(io_timeout));
        let _ = stream.set_write_timeout(Some(io_timeout));
        let key = base64_encode(&random_bytes(16));
        let host_header = if origin_host.contains(':') {
            format!("[{origin_host}]:{origin_port}")
        } else {
            format!("{origin_host}:{origin_port}")
        };
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: {host_header}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nCookie: {cookie}\r\n\r\n"
        );
        stream
            .write_all(request.as_bytes())
            .and_then(|_| stream.flush())
            .map_err(|_| CoreError::Rejected("DSH_FOLLOW_HANDSHAKE_FAILED".into()))?;
        let mut raw = Vec::new();
        let mut buf = [0u8; 1024];
        let deadline = Instant::now() + io_timeout;
        let header_end = loop {
            if let Some(end) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                break end;
            }
            if raw.len() > 16 * 1024 || Instant::now() >= deadline {
                return Err(CoreError::Rejected("DSH_FOLLOW_HANDSHAKE_TIMEOUT".into()));
            }
            match stream.read(&mut buf) {
                Ok(0) => return Err(CoreError::Rejected("DSH_FOLLOW_HANDSHAKE_CLOSED".into())),
                Ok(n) => raw.extend_from_slice(&buf[..n]),
                Err(_) => return Err(CoreError::Rejected("DSH_FOLLOW_HANDSHAKE_FAILED".into())),
            }
        };
        let head = String::from_utf8_lossy(&raw[..header_end]);
        let mut lines = head.lines();
        let status_line = lines.next().unwrap_or("");
        let status = status_line
            .split_whitespace()
            .nth(1)
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(0);
        if status != 101 {
            return Err(CoreError::Rejected(format!("DSH_FOLLOW_UPGRADE_{status}")));
        }
        let expected = base64_encode(&Sha1::digest(format!("{key}{WS_GUID}").as_bytes()));
        let mut accept_ok = false;
        for line in lines {
            if let Some((name, value)) = line.split_once(':') {
                if name.eq_ignore_ascii_case("sec-websocket-accept")
                    && value.trim() == expected.as_str()
                {
                    accept_ok = true;
                }
            }
        }
        if !accept_ok {
            return Err(CoreError::Rejected("DSH_FOLLOW_ACCEPT_MISMATCH".into()));
        }
        let leftover = raw[header_end + 4..].to_vec();
        let socket = FollowSocket {
            stream,
            buffer: leftover,
            fragments: Vec::new(),
            fragment_opcode: None,
            last_fin: true,
            closed: false,
            max_message_bytes: if world { 1024 * 1024 } else { 16 * 1024 * 1024 },
            heartbeat_due: if world { None } else { Some(Instant::now()+HEARTBEAT_IDLE) },
            heartbeat_pending: None,
            last_read_at: Instant::now(),
        };
        let _ = socket.stream.set_read_timeout(Some(Duration::from_millis(30)));
        Ok(socket)
    }

    fn send_text(&mut self, text: &str) -> Result<(), CoreError> {
        self.send_frame(0x1, text.as_bytes())
    }

    fn send_frame(&mut self, opcode: u8, payload: &[u8]) -> Result<(), CoreError> {
        let mut out = Vec::with_capacity(payload.len() + 14);
        out.push(0x80 | opcode);
        let len = payload.len();
        if len < 126 {
            out.push(0x80 | len as u8);
        } else if len <= 0xffff {
            out.push(0x80 | 126);
            out.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            out.push(0x80 | 127);
            out.extend_from_slice(&(len as u64).to_be_bytes());
        }
        let mask = random_bytes(4);
        out.extend_from_slice(&mask);
        for (i, b) in payload.iter().enumerate() {
            out.push(b ^ mask[i % 4]);
        }
        self.stream
            .write_all(&out)
            .and_then(|_| self.stream.flush())
            .map_err(|_| CoreError::Rejected("DSH_FOLLOW_WRITE_FAILED".into()))
    }

    fn heartbeat_tick(&mut self)->Result<(),CoreError> {
        let now=Instant::now();
        if let Some((_,deadline))=&self.heartbeat_pending {
            if now>=*deadline {return Err(CoreError::Rejected("DSH_FOLLOW_HEARTBEAT_TIMEOUT".into()));}
            return Ok(());
        }
        if self.heartbeat_due.is_some() && (!self.buffer.is_empty() || self.fragment_opcode.is_some()) && now.duration_since(self.last_read_at)>=Duration::from_secs(30) { return Err(CoreError::Rejected("DSH_FOLLOW_PARTIAL_STALLED".into())); }
        // A partial large snapshot is evidence of an active transport, not idle until it stalls.
        if self.heartbeat_due.is_some_and(|due|now>=due) && self.buffer.is_empty() && self.fragment_opcode.is_none() {
            let nonce=random_bytes(8);self.send_frame(0x9,&nonce)?;
            self.heartbeat_pending=Some((nonce,now+HEARTBEAT_TIMEOUT));
        }
        Ok(())
    }

    /// 非阻塞读一条文本 JSON 帧；没有新帧返回 `Ok(None)`。控制帧与分片在内部处理。
    pub(crate) fn poll_json(&mut self) -> Result<Option<Value>, CoreError> {
        if self.closed {
            return Err(CoreError::Rejected("DSH_FOLLOW_CLOSED".into()));
        }
        self.heartbeat_tick()?;
        for _ in 0..8 {
            let buffered_before = self.buffer.len();
            match self.parse_frame()? {
                None => {
                    // 分片首帧被消费（buffer 缩短）时，先继续解析已缓冲的后续帧；
                    // 不能在这里立刻 read，否则对端发完两帧即关闭时 read(0) 会把已到数据的
                    // 第二帧丢掉并误报 CLOSED（真实 Host 关闭竞态同理）。
                    if self.buffer.len() < buffered_before {
                        continue;
                    }
                    if !self.read_available()? {
                        return Ok(None);
                    }
                }
                Some((opcode, payload)) => match opcode {
                    0x1 | 0x2 => {
                        let value: Value = serde_json::from_slice(&payload)
                            .map_err(|_| CoreError::Rejected("DSH_FOLLOW_FRAME_INVALID".into()))?;
                        return Ok(Some(value));
                    }
                    0x0 => {
                        if self.fragment_opcode.is_none() {
                            return Err(CoreError::Rejected("DSH_FOLLOW_FRAME_INVALID".into()));
                        }
                        if self.fragments.len().saturating_add(payload.len()) > self.max_message_bytes {
                            return Err(CoreError::Rejected("DSH_FOLLOW_FRAME_TOO_LARGE".into()));
                        }
                        self.fragments.extend_from_slice(&payload);
                        if self.last_fin {
                            let data = std::mem::take(&mut self.fragments);
                            self.fragment_opcode = None;
                            let value: Value = serde_json::from_slice(&data)
                                .map_err(|_| CoreError::Rejected("DSH_FOLLOW_FRAME_INVALID".into()))?;
                            return Ok(Some(value));
                        }
                    }
                    0x8 => {
                        self.closed = true;
                        let _ = self.send_frame(0x8, &payload[..payload.len().min(2)]);
                        return Err(CoreError::Rejected("DSH_FOLLOW_CLOSED".into()));
                    }
                    0x9 => {
                        self.send_frame(0xA, &payload)?;
                    }
                    0xA => {
                        if self.heartbeat_pending.as_ref().is_some_and(|(nonce,_)|nonce==&payload) {
                            self.heartbeat_pending=None;
                            self.heartbeat_due=Some(Instant::now()+HEARTBEAT_IDLE);
                        }
                    }
                    _ => return Err(CoreError::Rejected("DSH_FOLLOW_FRAME_INVALID".into())),
                },
            }
        }
        Ok(None)
    }

    pub(crate) fn close(&mut self) {
        if !self.closed {
            let _ = self.send_frame(0x8, &[]);
            self.closed = true;
        }
    }

    fn read_available(&mut self) -> Result<bool, CoreError> {
        let mut buf = [0u8; 4096];
        match self.stream.read(&mut buf) {
            Ok(0) => Err(CoreError::Rejected("DSH_FOLLOW_CLOSED".into())),
            Ok(n) => {
                self.buffer.extend_from_slice(&buf[..n]);
                self.last_read_at=Instant::now();
                // Bytes arriving keep the receive path live; do not time out during a large in-progress snapshot.
                if self.heartbeat_due.is_some(){ self.heartbeat_due=Some(Instant::now()+HEARTBEAT_IDLE); }
                if let Some((_,deadline))=&mut self.heartbeat_pending { *deadline=Instant::now()+HEARTBEAT_TIMEOUT; }
                Ok(true)
            }
            Err(err)
                if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut =>
            {
                Ok(false)
            }
            Err(_) => Err(CoreError::Rejected("DSH_FOLLOW_READ_FAILED".into())),
        }
    }

    fn parse_frame(&mut self) -> Result<Option<(u8, Vec<u8>)>, CoreError> {
        if self.buffer.len() < 2 {
            return Ok(None);
        }
        let b0 = self.buffer[0];
        let b1 = self.buffer[1];
        let fin = b0 & 0x80 != 0;
        let opcode = b0 & 0x0f;
        let masked = b1 & 0x80 != 0;
        let mut offset = 2;
        let len = match b1 & 0x7f {
            126 => {
                if self.buffer.len() < 4 {
                    return Ok(None);
                }
                let n = u16::from_be_bytes([self.buffer[2], self.buffer[3]]) as usize;
                offset = 4;
                n
            }
            127 => {
                if self.buffer.len() < 10 {
                    return Ok(None);
                }
                let mut raw = [0u8; 8];
                raw.copy_from_slice(&self.buffer[2..10]);
                offset = 10;
                u64::from_be_bytes(raw) as usize
            }
            n => n as usize,
        };
        if len > self.max_message_bytes {
            return Err(CoreError::Rejected("DSH_FOLLOW_FRAME_TOO_LARGE".into()));
        }
        let mask_len = if masked { 4 } else { 0 };
        let total = offset + mask_len + len;
        if self.buffer.len() < total {
            return Ok(None);
        }
        let mut payload = self.buffer[offset + mask_len..total].to_vec();
        if masked {
            let mask = &self.buffer[offset..offset + 4];
            for (i, b) in payload.iter_mut().enumerate() {
                *b ^= mask[i % 4];
            }
        }
        self.buffer.drain(..total);
        self.last_fin = fin;
        if opcode == 0x1 && !fin {
            self.fragment_opcode = Some(0x1);
            self.fragments = payload;
            return Ok(None);
        }
        Ok(Some((opcode, payload)))
    }

}

fn resolve(host: &str, port: u16) -> Result<SocketAddr, CoreError> {
    let host = host.trim_matches(|c| c == '[' || c == ']');
    (host, port)
        .to_socket_addrs()
        .ok()
        .and_then(|mut it| it.next())
        .ok_or_else(|| CoreError::Rejected("DSH_FOLLOW_UNREACHABLE".into()))
}

fn random_bytes(len: usize) -> Vec<u8> {
    let mut raw = vec![0u8; len];
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        if f.read_exact(&mut raw).is_ok() {
            return raw;
        }
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    for (i, b) in raw.iter_mut().enumerate() {
        *b = ((nanos.wrapping_add(i as u128 * 7919)) & 0xff) as u8;
    }
    raw
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 63) as usize] as char);
        out.push(TABLE[((triple >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn send_server_frame(stream: &mut TcpStream, fin: bool, opcode: u8, payload: &[u8]) {
        let mut out = vec![(if fin { 0x80 } else { 0 }) | opcode];
        if payload.len() < 126 {
            out.push(payload.len() as u8);
        } else {
            out.push(126);
            out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
        }
        out.extend_from_slice(payload);
        stream.write_all(&out).unwrap();
        stream.flush().unwrap();
    }

    #[test]
    fn follow_socket_handshake_open_and_fragmented_frames() {
        use std::net::TcpListener;
        use std::thread;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let mut raw = Vec::new();
            let mut buf = [0u8; 1024];
            while !raw.windows(4).any(|w| w == b"\r\n\r\n") {
                let n = stream.read(&mut buf).unwrap();
                assert!(n > 0);
                raw.extend_from_slice(&buf[..n]);
            }
            let head = String::from_utf8_lossy(&raw).to_string();
            assert!(head.starts_with("GET /api/remote.mux HTTP/1.1"));
            assert!(head.to_ascii_lowercase().contains("cookie: vi_session=stub-cookie"));
            let key = head
                .lines()
                .find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("sec-websocket-key")).map(|(_, v)| v.trim().to_string()))
                .expect("Sec-WebSocket-Key");
            let accept = base64_encode(&Sha1::digest(format!("{key}{WS_GUID}").as_bytes()));
            let resp = format!(
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
            );
            stream.write_all(resp.as_bytes()).unwrap();
            // 读取客户端 open 帧（必为 masked 文本帧）。
            let mut f = [0u8; 2];
            stream.read_exact(&mut f).unwrap();
            assert_eq!(f[0] & 0x0f, 0x1);
            assert_eq!(f[1] & 0x80, 0x80);
            let mut len = (f[1] & 0x7f) as usize;
            if len == 126 {
                let mut l = [0u8; 2];
                stream.read_exact(&mut l).unwrap();
                len = u16::from_be_bytes(l) as usize;
            }
            let mut mask = [0u8; 4];
            stream.read_exact(&mut mask).unwrap();
            let mut payload = vec![0u8; len];
            stream.read_exact(&mut payload).unwrap();
            for (i, b) in payload.iter_mut().enumerate() {
                *b ^= mask[i % 4];
            }
            let open: Value = serde_json::from_slice(&payload).unwrap();
            assert_eq!(open["type"], "open");
            assert_eq!(open["endpoint"], "session/follow");
            // 现役 remote.mux 合同：endpoint 参数在 payload.args 下（wire.mjs openStream）。
            assert_eq!(open["payload"]["args"]["request"]["address"]["sessionId"], "sess-1");
            assert_eq!(open["payload"]["args"]["request"]["assistantStream"], true);
            // 服务端发两段分片文本帧，验证客户端重组与 JSON 解析。
            send_server_frame(&mut stream, false, 0x1, br#"{"type":"snapshot","#);
            send_server_frame(&mut stream, true, 0x0, br#""cursor":7,"records":[]}"#);
        });
        let mut socket = FollowSocket::open("127.0.0.1", port, "vi_session=stub-cookie", "stream-1", "sess-1", 100).unwrap();
        let mut got = None;
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if let Some(value) = socket.poll_json().unwrap() {
                got = Some(value);
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        let value = got.expect("收到 session/follow 快照帧");
        assert_eq!(value["type"], "snapshot");
        assert_eq!(value["cursor"], 7);
        socket.close();
        server.join().unwrap();
    }

    #[test]
    fn idle_heartbeat_real_tcp_matching_pong_and_silent_timeout() {
        let listener=std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let client=TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        client.set_read_timeout(Some(Duration::from_millis(30))).unwrap();
        let (mut server,_)=listener.accept().unwrap();server.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
        let mut socket=FollowSocket{stream:client,buffer:vec![],fragments:vec![],fragment_opcode:None,last_fin:true,closed:false,max_message_bytes:16*1024*1024,heartbeat_due:Some(Instant::now()),heartbeat_pending:None,last_read_at:Instant::now()};
        assert!(socket.poll_json().unwrap().is_none());
        let mut header=[0u8;2];server.read_exact(&mut header).unwrap();assert_eq!(header[0],0x89);assert_eq!(header[1],0x88);
        let mut mask=[0u8;4];server.read_exact(&mut mask).unwrap();let mut nonce=[0u8;8];server.read_exact(&mut nonce).unwrap();for(i,x)in nonce.iter_mut().enumerate(){*x^=mask[i%4];}
        send_server_frame(&mut server,true,0xA,&nonce);assert!(socket.poll_json().unwrap().is_none());assert!(socket.heartbeat_pending.is_none());
        socket.heartbeat_due=Some(Instant::now());assert!(socket.poll_json().unwrap().is_none());assert!(socket.heartbeat_pending.is_some());
        socket.heartbeat_pending.as_mut().unwrap().1=Instant::now()-Duration::from_millis(1);
        assert!(matches!(socket.poll_json(),Err(CoreError::Rejected(ref code)) if code=="DSH_FOLLOW_HEARTBEAT_TIMEOUT"));
        socket.heartbeat_pending=None; socket.buffer.push(0x81); socket.last_read_at=Instant::now()-Duration::from_secs(31);
        assert!(matches!(socket.poll_json(),Err(CoreError::Rejected(ref code)) if code=="DSH_FOLLOW_PARTIAL_STALLED"));
    }

    #[test]
    fn base64_and_sha1_handshake_vector() {
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        let key = "dGhlIHNhbXBsZSBub25jZQ==";
        assert_eq!(
            base64_encode(&Sha1::digest(format!("{key}{WS_GUID}").as_bytes())),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }
}