//! Q6 native typed projection for Seen standard R2 (white card / champagne top pill).
//!
//! Surfaces are derived ONLY from typed enum / boolean / callback-presence sources
//! passed directly by `components.rs` (delivery / attachment / turn / queue /
//! capability / announcement). String notices without typed severity
//! (`turn_notice`, non-toast `announcement`) are NEVER classified by string matching:
//! they are recorded in `deferred` and kept verbatim on `residualNotice` (the quiet
//! legacy notice text rendered outside the composer pill).
//!
//! Core/Host/permissions are unchanged: this module only projects UI snapshot JSON.

use std::collections::BTreeSet;

use serde_json::{json, Value};

use crate::standard_input::{
    AttachmentRejection, ComposerOutlook, OutlookPhase, QueueOutlook, SendBlockReason, TurnEndReason,
    UncertainCause,
};

pub(crate) struct Q6Inputs<'a> {
    /// Typed `SendBlockReason` behind branch-1 `delivery_notice` (`components.rs:1210-1216`).
    pub visible_notice: Option<SendBlockReason>,
    /// Exact branch-1 text (`delivery_notice.as_deref()`), computed by existing code.
    pub delivery_text: Option<&'a str>,
    /// Typed `AttachmentRejection` following composer_hint branch 2 -> 3 priority
    /// (`attach_notice` then `visible_attachments.source_notice()`).
    pub attach_rejection: Option<AttachmentRejection>,
    /// Ids of attachment rows whose typed failure is `item.failure().is_some()`.
    pub failed_attachment_ids: Vec<String>,
    /// Whether host supplied real `on_attachment_command` (`attachmentCommand`).
    pub attachment_command: bool,
    /// Raw host recovery `turn_notice` string (severity enum absent in props).
    pub turn_notice: Option<&'a str>,
    /// Typed composer outlook (`phase` / `queue` / `question_open` / `parked_review`).
    pub outlook: &'a ComposerOutlook,
    /// `ModelGate::Unavailable`.
    pub model_unavailable: bool,
    /// `SubmitDecision::Blocked(SendBlockReason::AttachmentsUnsupported)`.
    pub attachments_unsupported: bool,
    /// Raw `props.announcement` (used only as verbatim residual text / live dedupe).
    pub announcement: &'a str,
    /// Existing `source_visible_announcement` predicate result.
    pub announcement_visible: bool,
}

struct SurfaceBuilder {
    items: Vec<Value>,
    keys: BTreeSet<String>,
    texts: BTreeSet<String>,
}

impl SurfaceBuilder {
    fn push(
        &mut self,
        surface: &str,
        kind: &str,
        source: &str,
        code: &str,
        source_key: String,
        text: &str,
        action: Option<Value>,
    ) -> bool {
        let trimmed = text.trim();
        if trimmed.is_empty() || source_key.trim().is_empty() {
            return false;
        }
        if self.keys.contains(&source_key) || self.texts.contains(trimmed) {
            return false;
        }
        self.keys.insert(source_key.clone());
        self.texts.insert(trimmed.to_string());
        self.items.push(json!({
            "surface": surface,
            "kind": kind,
            "source": source,
            "code": code,
            "sourceKey": source_key,
            "text": text,
            "action": action,
        }));
        true
    }
}

/// Exact mirror of `ComposerOutlook::notice()` parts (`standard_input.rs:878-904`),
/// kept separate so already-projected parts can be omitted from residual text.
fn outlook_parts(outlook: &ComposerOutlook) -> Vec<String> {
    let mut parts: Vec<String> = Vec::new();
    match outlook.phase {
        OutlookPhase::Uncertain(cause) => match cause {
            UncertainCause::IdentityChanged => parts.push(
                "旧会话的送出结果未确认，草稿已保留；已在当前会话停止，不自动重发。".to_string(),
            ),
            _ => parts.push(SendBlockReason::DeliveryUnknown.message().to_string()),
        },
        OutlookPhase::Failed => parts.push("没发出去，草稿已保留。".to_string()),
        OutlookPhase::Stopped(_) => {
            parts.push("这一轮没有正常完成，排队的下一句不会自动发送。".to_string())
        }
        _ => {}
    }
    if outlook.question_open {
        parts.push(SendBlockReason::QuestionOpen.message().to_string());
    }
    match outlook.queue {
        Some(QueueOutlook::Waiting) => {
            parts.push("已排队 1 条，等这一轮结束后发送。".to_string())
        }
        Some(QueueOutlook::Held(reason)) => parts.push(reason.message().to_string()),
        None => {}
    }
    if parts.is_empty() && outlook.parked_review {
        parts.push("旧会话有发送记录待核对，不会自动重发。".to_string());
    }
    parts
}

pub(crate) fn q6_projection(inputs: Q6Inputs<'_>) -> Value {
    let mut b = SurfaceBuilder {
        items: Vec::new(),
        keys: BTreeSet::new(),
        texts: BTreeSet::new(),
    };
    let mut deferred: Vec<Value> = Vec::new();
    let mut excluded: Vec<Value> = Vec::new();
    let outlook = inputs.outlook;

    // ── 1. delivery: typed SendBlockReason ─────────────────────────────
    if let Some(reason) = inputs.visible_notice {
        match reason {
            SendBlockReason::DeliveryUnknown => {
                let text = inputs
                    .delivery_text
                    .map(str::trim)
                    .filter(|t| !t.is_empty())
                    .unwrap_or_else(|| reason.message());
                b.push(
                    "card",
                    "delivery_uncertain",
                    "delivery",
                    reason.code(),
                    format!("delivery:{}", reason.code()),
                    text,
                    None,
                );
            }
            SendBlockReason::ModelUnavailable => {
                b.push(
                    "neutral",
                    "capability_notice",
                    "capability",
                    reason.code(),
                    format!("capability:{}", reason.code()),
                    reason.message(),
                    None,
                );
            }
            SendBlockReason::AttachmentsUnsupported => {
                b.push(
                    "neutral",
                    "capability_notice",
                    "capability",
                    reason.code(),
                    format!("capability:{}", reason.code()),
                    reason.message(),
                    None,
                );
            }
            other => {
                // Submit-gate blocks (busy/offline/question/queue review) stay on original
                // quiet notice / status bar / disabled send button, never Q6 error gold.
                excluded.push(json!({
                    "source": "delivery",
                    "code": other.code(),
                    "reason": "submit-gate block reason; kept on quiet notice/status bar and send gate",
                }));
            }
        }
    }

    // ── 2/3. attachment: typed AttachmentRejection ─────────────────────
    if let Some(rej) = inputs.attach_rejection {
        if rej == AttachmentRejection::NoTrustedIngress {
            b.push(
                "neutral",
                "capability_notice",
                "capability",
                rej.code(),
                format!("capability:{}", rej.code()),
                rej.message(),
                None,
            );
        } else {
            // Only offer a real remove action when exactly one failed row exists and host
            // supplied the real command callback; bridge still binds to the real DOM button.
            let action = if inputs.attachment_command && inputs.failed_attachment_ids.len() == 1 {
                Some(json!({
                    "kind": "attachmentCancel",
                    "label": "移除附件",
                    "attachmentId": inputs.failed_attachment_ids[0],
                }))
            } else {
                None
            };
            b.push(
                "card",
                "attachment_rejection",
                "attachment",
                rej.code(),
                format!("attachment:{}", rej.code()),
                rej.message(),
                action,
            );
        }
    }

    // ── turn: typed ComposerOutlook phase vs untyped turn_notice string ──
    let turn_failed_text = "这一轮没有正常完成，排队的下一句不会自动发送。";
    match outlook.phase {
        OutlookPhase::Uncertain(cause) => {
            let text = match cause {
                UncertainCause::IdentityChanged => {
                    "旧会话的送出结果未确认，草稿已保留；已在当前会话停止，不自动重发。"
                }
                _ => SendBlockReason::DeliveryUnknown.message(),
            };
            b.push(
                "card",
                "delivery_uncertain",
                "delivery",
                cause.code(),
                format!("delivery:{}", cause.code()),
                text,
                None,
            );
        }
        OutlookPhase::Failed => {
            b.push(
                "pill",
                "delivery_failed",
                "delivery",
                "DELIVERY_FAILED",
                "delivery:phase-failed".to_string(),
                "没发出去，草稿已保留。",
                None,
            );
        }
        OutlookPhase::Stopped(TurnEndReason::Failed) => {
            b.push(
                "pill",
                "turn_incomplete",
                "turn",
                "TURN_FAILED",
                "turn:stopped:failed".to_string(),
                turn_failed_text,
                None,
            );
        }
        OutlookPhase::Stopped(TurnEndReason::Unknown) => {
            b.push(
                "pill",
                "turn_incomplete",
                "turn",
                "TURN_END_UNKNOWN",
                "turn:stopped:unknown".to_string(),
                turn_failed_text,
                None,
            );
        }
        OutlookPhase::Stopped(TurnEndReason::Cancelled) => {
            excluded.push(json!({
                "source": "turn",
                "code": "TURN_CANCELLED",
                "reason": "typed Stopped(Cancelled) is a non-error turn outcome; kept off Q6 champagne error surfaces",
            }));
        }
        _ => {}
    }
    if inputs.turn_notice.map(str::trim).map_or(false, |t| !t.is_empty()) {
        deferred.push(json!({
            "source": "turn",
            "field": "turn_notice",
            "reason": "turn_notice is Option<String> without typed severity enum; not string-classified, kept verbatim on quiet residual notice when not superseded",
        }));
    }

    // ── queue: typed QueueOutlook (ordinary queue info, neutral surface) ─
    let queue_cancel_action = json!({"kind": "queueCancel", "label": "取回排队草稿"});
    match outlook.queue {
        Some(QueueOutlook::Waiting) => {
            b.push(
                "neutral",
                "queue_info",
                "queue",
                "QUEUE_WAITING",
                "queue:waiting".to_string(),
                "已排队 1 条，等这一轮结束后发送。",
                Some(queue_cancel_action.clone()),
            );
        }
        Some(QueueOutlook::Held(reason)) => {
            b.push(
                "neutral",
                "queue_held",
                "queue",
                reason.code(),
                format!("queue:{}", reason.code()),
                reason.message(),
                Some(queue_cancel_action.clone()),
            );
        }
        None => {}
    }
    let queue_present = outlook.queue.is_some();
    let queue_in_surfaces = queue_present
        && b.items.iter().any(|s| {
            s.get("source").and_then(Value::as_str) == Some("queue")
                && s.get("action").map(|a| !a.is_null()).unwrap_or(false)
        });

    // ── capability: typed ModelGate / SubmitDecision ───────────────────
    if inputs.model_unavailable {
        let reason = SendBlockReason::ModelUnavailable;
        b.push(
            "neutral",
            "capability_notice",
            "capability",
            reason.code(),
            format!("capability:{}", reason.code()),
            reason.message(),
            None,
        );
    }
    if inputs.attachments_unsupported {
        let reason = SendBlockReason::AttachmentsUnsupported;
        b.push(
            "neutral",
            "capability_notice",
            "capability",
            reason.code(),
            format!("capability:{}", reason.code()),
            reason.message(),
            None,
        );
    }

    // ── Residual notice: exact composer_hint priority minus Q6-projected parts ──
    // Mirrors components.rs:1781-1800 + snapshot visible-announcement fallback so
    // nothing is silently dropped and no text is shown both on a Q6 surface and below.
    let (residual_notice, residual_from_announcement): (Option<String>, bool) =
        if let Some(text) = inputs.delivery_text {
            if inputs.visible_notice == Some(SendBlockReason::DeliveryUnknown) {
                (None, false)
            } else if b.texts.contains(text.trim()) {
                (None, false)
            } else {
                (Some(text.to_string()), false)
            }
        } else if inputs.attach_rejection.is_some() {
            (None, false)
        } else if let Some(t) = inputs.turn_notice.map(str::trim).filter(|t| !t.is_empty()) {
            if b.texts.contains(t) {
                (None, false)
            } else {
                (Some(t.to_string()), false)
            }
        } else if !outlook_parts(outlook).is_empty() {
            let left: Vec<String> = outlook_parts(outlook)
                .into_iter()
                .filter(|p| !b.texts.contains(p.trim()))
                .collect();
            if left.is_empty() {
                (None, false)
            } else {
                (Some(left.join(" ")), false)
            }
        } else if inputs.model_unavailable || inputs.attachments_unsupported {
            (None, false)
        } else if inputs.announcement_visible && !inputs.announcement.trim().is_empty() {
            if b.texts.contains(inputs.announcement.trim()) {
                (None, false)
            } else {
                (Some(inputs.announcement.to_string()), true)
            }
        } else {
            (None, false)
        };
    if residual_from_announcement {
        deferred.push(json!({
            "source": "announcement",
            "field": "announcement",
            "reason": "non-toast announcement is String without typed kind; kept verbatim on quiet residual notice and original screenreader path",
        }));
    }

    json!({
        "version": 1,
        "surfaces": b.items,
        "residualNotice": residual_notice,
        "queueInSurfaces": queue_in_surfaces,
        "deferred": deferred,
        "excluded": excluded,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_outlook() -> ComposerOutlook {
        ComposerOutlook {
            phase: OutlookPhase::Idle,
            queue: None,
            question_open: false,
            parked_review: false,
        }
    }

    #[test]
    fn delivery_unknown_is_card_without_retry_and_covered_notice() {
        let outlook = base_outlook();
        let q6 = q6_projection(Q6Inputs {
            visible_notice: Some(SendBlockReason::DeliveryUnknown),
            delivery_text: Some(SendBlockReason::DeliveryUnknown.message()),
            attach_rejection: None,
            failed_attachment_ids: vec![],
            attachment_command: false,
            turn_notice: None,
            outlook: &outlook,
            model_unavailable: false,
            attachments_unsupported: false,
            announcement: "",
            announcement_visible: false,
        });
        let s = &q6["surfaces"].as_array().unwrap()[0];
        assert_eq!(s["surface"], "card");
        assert_eq!(s["kind"], "delivery_uncertain");
        assert_eq!(s["action"], Value::Null);
        assert_eq!(q6["residualNotice"], Value::Null);
    }

    #[test]
    fn untyped_turn_notice_and_announcement_are_deferred_not_classified() {
        let outlook = base_outlook();
        let q6 = q6_projection(Q6Inputs {
            visible_notice: None,
            delivery_text: None,
            attach_rejection: None,
            failed_attachment_ids: vec![],
            attachment_command: false,
            turn_notice: Some("上次操作未确认，请核对"),
            outlook: &outlook,
            model_unavailable: false,
            attachments_unsupported: false,
            announcement: "",
            announcement_visible: false,
        });
        assert_eq!(q6["surfaces"].as_array().unwrap().len(), 0);
        assert_eq!(q6["residualNotice"], "上次操作未确认，请核对");
        assert_eq!(q6["deferred"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn cancelled_turn_is_not_champagne_error_and_queue_cancel_lives_only_on_neutral() {
        let mut outlook = base_outlook();
        outlook.phase = OutlookPhase::Stopped(TurnEndReason::Cancelled);
        let q6 = q6_projection(Q6Inputs {
            visible_notice: None,
            delivery_text: None,
            attach_rejection: None,
            failed_attachment_ids: vec![],
            attachment_command: false,
            turn_notice: None,
            outlook: &outlook,
            model_unavailable: false,
            attachments_unsupported: false,
            announcement: "",
            announcement_visible: false,
        });
        assert_eq!(q6["surfaces"].as_array().unwrap().len(), 0);
        assert_eq!(
            q6["residualNotice"],
            "这一轮没有正常完成，排队的下一句不会自动发送。"
        );

        outlook.phase = OutlookPhase::Idle;
        outlook.queue = Some(QueueOutlook::Waiting);
        let q6q = q6_projection(Q6Inputs {
            visible_notice: None,
            delivery_text: None,
            attach_rejection: None,
            failed_attachment_ids: vec![],
            attachment_command: false,
            turn_notice: None,
            outlook: &outlook,
            model_unavailable: false,
            attachments_unsupported: false,
            announcement: "",
            announcement_visible: false,
        });
        let surfaces = q6q["surfaces"].as_array().unwrap();
        assert_eq!(surfaces.len(), 1);
        assert_eq!(surfaces[0]["surface"], "neutral");
        assert_eq!(surfaces[0]["action"]["kind"], "queueCancel");
        assert_eq!(q6q["residualNotice"], Value::Null);
        assert_eq!(q6q["queueInSurfaces"], true);
    }
}
