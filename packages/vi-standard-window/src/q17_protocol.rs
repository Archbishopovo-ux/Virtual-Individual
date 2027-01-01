#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Core,
    Expand,
    Detail,
}

impl Kind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Kind::Core => "core",
            Kind::Expand => "expand",
            Kind::Detail => "detail",
        }
    }
}

const TAG_TOKENS: [(&str, bool, Kind); 6] = [
    ("<core>", true, Kind::Core),
    ("</core>", false, Kind::Core),
    ("<expand>", true, Kind::Expand),
    ("</expand>", false, Kind::Expand),
    ("<detail>", true, Kind::Detail),
    ("</detail>", false, Kind::Detail),
];

/// Exact proper prefix of one of the six protocol tags (never a completed tag).
fn is_partial_tag_prefix(s: &str) -> bool {
    s.starts_with('<') && TAG_TOKENS.iter().any(|(tag, _, _)| tag.len() > s.len() && tag.starts_with(s))
}

fn push_run(runs: &mut Vec<(Kind, String)>, kind: Kind, raw: &mut String) {
    if raw.is_empty() {
        return;
    }
    if let Some(last) = runs.last_mut() {
        if last.0 == kind {
            last.1.push_str(raw);
            raw.clear();
            return;
        }
    }
    runs.push((kind, std::mem::take(raw)));
}

/// Returns `Some({version, segments})` when protocol tags or live partial-tag prefixes exist,
/// otherwise `None` (plain message stays byte-identical on the original render path).
pub(crate) fn q17_runs(text: &str, streaming: bool) -> Option<Vec<(Kind, String)>> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let s = normalized.as_str();
    let mut runs: Vec<(Kind, String)> = Vec::new();
    let mut buf = String::new();
    let mut current = Kind::Core;
    let mut saw_tag = false;
    let mut held_partial = false;
    let mut i = 0;

    while i < s.len() {
        let rest = &s[i..];
        let mut matched: Option<(&str, bool, Kind)> = None;
        for entry in TAG_TOKENS {
            if rest.starts_with(entry.0) {
                matched = Some(entry);
                break;
            }
        }
        if let Some((token, is_open, kind)) = matched {
            push_run(&mut runs, current, &mut buf);
            if is_open {
                current = kind;
            } else if current == kind {
                current = Kind::Core;
            }
            // A mismatched closing tag is still swallowed (never shown raw) without
            // switching the active segment kind.
            saw_tag = true;
            i += token.len();
            continue;
        }

        // Only while streaming: hold back a trailing partial protocol tag (`<`, `<co`, `</exp`…)
        // so no tag fragment flashes before the closing `>` arrives. Non-tag `< b` text is literal.
        if streaming && rest.starts_with('<') && is_partial_tag_prefix(rest) {
            held_partial = true;
            break;
        }

        if let Some(ch) = rest.chars().next() {
            buf.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    push_run(&mut runs, current, &mut buf);

    // Plain text with no protocol token (even a literal trailing `<` after streaming ends) uses
    // the original message renderer untouched and is implicitly `core` in every tier.
    // During streaming, a held partial tag prefix MUST also take the segment path so the
    // partial prefix (`<`, `<co`, `</ex`…) never leaks via the raw-text fallback.
    if !saw_tag && !held_partial {
        return None;
    }

    Some(runs)
}

pub fn is_live_protocol(text: &str, streaming: bool) -> bool {
    let body=text.trim_start();
    body.starts_with("<core>") || (streaming && !body.is_empty() && "<core>".starts_with(body))
}

pub fn plain_text(text: &str) -> String {
    if !is_live_protocol(text,false) { return text.to_owned(); }
    q17_runs(text,false).map(|runs|runs.into_iter().map(|(_,s)|s).collect::<String>()).unwrap_or_else(||text.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn q17_live_guard_and_plain_copy() {
        assert!(!is_live_protocol("Example: <core>literal</core>",false));
        assert!(is_live_protocol("<co",true));
        assert_eq!(plain_text("<core>结论</core>\n<expand>解释</expand>\n<detail>详情</detail>"),"结论\n解释\n详情");
        assert_eq!(plain_text("Example: <core>literal</core>"),"Example: <core>literal</core>");
    }
}