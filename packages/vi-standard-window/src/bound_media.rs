// Only authenticated Host records enter this index. Never retain code, arguments or text.
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
#[derive(Clone, Debug, Default)]
pub(super) struct Media {
    pub tag: Option<String>,
    facts: BTreeMap<u64, Value>,
    pub emitted: BTreeSet<u64>,
}
fn one<T>(mut it: impl Iterator<Item = T>) -> Option<T> {
    let x = it.next()?;
    it.next().is_none().then_some(x)
}
fn nonempty(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}
impl Media {
    pub fn observe(&mut self, seq: u64, kind: &str, d: &Value) {
        if self.tag.is_none() || !matches!(kind, "tool/call" | "tool/result" | "tool/ptc-dispatch")
        {
            return;
        }
        if self.facts.len() >= 4096 {
            self.tag = None;
            self.facts.clear();
            return;
        }
        let mut fact = serde_json::json!({"kind":kind});
        for key in [
            "name",
            "turn",
            "step",
            "callId",
            "rootCallId",
            "parentCallId",
            "subCallId",
            "isError",
        ] {
            if !d[key].is_null() {
                fact[key] = d[key].clone()
            }
        }
        if kind == "tool/result" {
            for key in ["role", "source", "toolCallId", "isError"] {
                fact[key] = d["message"][key].clone()
            }
        }
        if !d["meta"]["viImageWorker"].is_null() {
            fact["worker"] = d["meta"]["viImageWorker"].clone();
            fact["delivery"] = d["meta"]["viImageDelivery"].clone();
        }
        self.facts.insert(seq, fact);
    }
    pub fn resolve(&self, sid: &str, turn: u64, start: u64, end: u64) -> Option<(u64, Value)> {
        let tag = self.tag.as_deref()?;
        if start >= end {
            return None;
        }
        let rows = || self.facts.range(start + 1..end);
        let (&seq, d) = one(rows().filter(|(_, v)| !v["worker"].is_null()))?;
        let ptc = d["kind"] == "tool/ptc-dispatch";
        let root = if ptc {
            let id = nonempty(&d["rootCallId"])?;
            if d["parentCallId"] != id
                || d["name"] != "VI_request_image"
                || d["isError"] != false
                || nonempty(&d["subCallId"])? == id
            {
                return None;
            }
            one(rows().filter(|(_, v)| {
                v["kind"] == "tool/ptc-dispatch" && v["subCallId"] == d["subCallId"]
            }))?;
            id
        } else {
            nonempty(&d["toolCallId"])?
        };
        let (&c, call) =
            one(rows().filter(|(_, v)| v["kind"] == "tool/call" && v["callId"] == root))?;
        let (&r, result) =
            one(rows().filter(|(_, v)| v["kind"] == "tool/result" && v["toolCallId"] == root))?;
        let name = if ptc { "run_code" } else { "VI_request_image" };
        if c >= seq
            || (ptc && seq >= r)
            || (!ptc && seq != r)
            || call["turn"] != turn
            || result["turn"] != turn
            || call["name"] != name
            || call["step"].as_u64()? != result["step"].as_u64()?
            || result["role"] != "tool"
            || result["source"]["kind"] != "tool"
            || result["source"]["callId"] != root
            || result["isError"] != false
        {
            return None;
        }
        let w = &d["worker"];
        let m = &d["delivery"];
        let a = &w["attachment"];
        let hash = a["attachmentId"].as_str()?.strip_prefix("sha256:")?;
        nonempty(&w["callId"])?;
        if w["bindingTag"] != tag
            || w["sessionId"] != sid
            || w["turn"] != turn
            || w["schema"] != "vi-image-worker/1"
            || nonempty(&w["childId"])? == sid
            || m["schema"] != "vi-send-image/1"
            || m["ok"] != true
            || m["attachmentId"] != a["attachmentId"]
            || hash.len() != 64
            || !hash
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            || a["mediaType"] != "image/png"
            || !(1..=52428800).contains(&a["bytes"].as_u64()?)
            || a["width"].as_u64()? == 0
            || a["height"].as_u64()? == 0
        {
            return None;
        }
        Some((r, a.clone()))
    }
}
