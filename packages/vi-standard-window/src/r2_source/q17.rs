//! Q17 semantic depth segments (`<core>` / `<expand>` / `<detail>`) for standard R2 only.
//! Protocol tags never enter segment text. Untagged replies return `None` so the bridge
//! keeps the exact original `renderMarkdown` path (core fallback). Markdown blocks inside
//! segments reuse the existing `markdown_projection` parser; no prompt/model/persistence
//! or feedback contract is introduced here.

use serde_json::{json, Value};
use super::markdown_projection;

use crate::q17_protocol::{q17_runs,is_live_protocol};

pub(crate) fn q17_live_projection(text: &str, streaming: bool) -> Option<Value> {
    if is_live_protocol(text,streaming) { return q17_projection(text,streaming); }
    roleplay_projection(text,streaming)
}

/// Presentation only: classify *already visible* assistant text. Never pull
/// raw publication or hidden reasoning into the standard-window snapshot.
/// Reuse the original Sirius delimiter parser, and recognize only a complete
/// dialogue+action or dialogue+character-thought pattern; ordinary unmarked
/// prose and protected Markdown remain core. This also leaves old literal
/// messages untouched if there is no recognizable role-play grammar.
fn roleplay_projection(text: &str, streaming: bool) -> Option<Value> {
    use crate::sirius_expression::{parse_reply,display_segments,SegmentKind};
    let model=parse_reply(text,streaming);
    if model.degraded { return None; }
    let display=display_segments(&model);
    let dialogue=display.iter().any(|s|s.kind==SegmentKind::Dialogue && s.closed);
    let thought=display.iter().any(|s|s.kind==SegmentKind::Thought && s.closed);
    let action=display.iter().any(|s|s.kind==SegmentKind::Action && s.closed &&
        text[..s.start].rsplit_once('\n').map_or(text[..s.start].trim().is_empty(),|(_,line)|line.trim().is_empty()));
    if !dialogue || !(thought || action) {
        // While the grammar is still undecided, do not paint an action/thought
        // in a tier that would later hide it. Full stays byte-exact. A plain
        // non-roleplay reply releases the held suffix unchanged at settlement.
        if !streaming { return None; }
        let at_line_start=|s:&crate::sirius_expression::Segment| text[..s.start].rsplit_once('\n').map_or(text[..s.start].trim().is_empty(),|(_,line)|line.trim().is_empty());
        let mut short_end=text.len(); let mut mid_end=text.len();
        for s in &display {
            let thought_candidate=s.kind==SegmentKind::Thought || (!s.closed&&s.marker==Some('【'));
            let action_candidate=s.kind==SegmentKind::Action || (!s.closed&&matches!(s.marker,Some('('| '*')));
            if thought_candidate{short_end=short_end.min(s.start);mid_end=mid_end.min(s.start)}
            if action_candidate{short_end=short_end.min(s.start)}
        }
        if short_end==text.len()&&mid_end==text.len(){return None;}
        let view=|body:&str|json!({"markdown":markdown_projection(body),"text":body});
        return Some(json!({"version":1,"protocol":"roleplay-pending","segments":[],"views":{"short":view(&text[..short_end]),"mid":view(&text[..mid_end]),"full":view(text)}}));
    }
    // A complex protected Markdown block is never broken into multiple roots.
    // Original unmarked text (including task payload) must remain visible.
    if display.iter().any(|s|s.kind==SegmentKind::Protected && s.raw.contains('\n')) { return None; }
    let mut runs:Vec<(&str,String)>=Vec::new();
    for s in display {
        let kind=match s.kind {
            SegmentKind::Action if s.closed=> "expand",
            SegmentKind::Text if streaming&&!s.closed&&matches!(s.marker,Some('('|'*'))=>"expand",
            SegmentKind::Thought=> "detail",
            _=> "core",
        };
        if let Some((prior,raw))=runs.last_mut() {
            if *prior==kind { raw.push_str(&s.raw); continue; }
        }
        runs.push((kind,s.raw));
    }
    // The full reading mode remains the exact sequence of raw spans; tags
    // survive exactly as the character wrote them. No model rewrite.
    let views=original_views(runs.iter().map(|(kind,raw)|(*kind,raw.as_str())));
    let segments:Vec<_>=runs.into_iter().filter(|(_,raw)|!raw.trim().is_empty()).map(|(kind,raw)| {
        let body=raw.trim();
        json!({"kind":kind,"text":body,"markdown":markdown_projection(body)})
    }).collect();
    Some(json!({"version":1,"protocol":"roleplay","segments":segments,"views":views}))
}

/// Build each view from the *untrimmed retained source spans*, then run the
/// normal Markdown projector exactly once. No artificial layer cards, gutters,
/// separators, font or paragraph rewriting; complete view is original text.
fn original_views<'a>(runs: impl Iterator<Item=(&'a str,&'a str)>) -> Value {
    let mut short=String::new();
    let mut mid=String::new();
    let mut full=String::new();
    for (kind,raw) in runs {
        full.push_str(raw);
        if kind!="detail" {mid.push_str(raw);}
        if kind!="detail" && kind!="expand" {short.push_str(raw);}
    }
    let view=|body:String| json!({"markdown":markdown_projection(&body),"text":body});
    json!({"short":view(short),"mid":view(mid),"full":view(full)})
}

pub(crate) fn q17_projection(text: &str, streaming: bool) -> Option<Value> {
    let runs=q17_runs(text,streaming)?;
    let views=original_views(runs.iter().map(|(kind,raw)|(kind.as_str(),raw.as_str())));
    let mut segments = Vec::new();
    for (kind, raw) in runs {
        let body = raw.trim();
        if body.is_empty() {
            continue;
        }
        segments.push(json!({
            "kind": kind.as_str(),
            "text": body,
            "markdown": markdown_projection(body),
        }));
    }

    Some(json!({
        "version": 1,
        "segments": segments,
        "views": views,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_source_paragraphs_and_formats_as_one_document() {
        let tagged="<core>第一段。\n\n第二段。</core>\n\n<expand>第三段。\n\n第四段。</expand>\n\n<detail>第五段。</detail>";
        let v=q17_live_projection(tagged,false).unwrap();
        assert_eq!(v["views"]["full"]["text"],"第一段。\n\n第二段。\n\n第三段。\n\n第四段。\n\n第五段。");
        assert_eq!(v["views"]["mid"]["text"],"第一段。\n\n第二段。\n\n第三段。\n\n第四段。\n\n");
        let rp="（把杯子放在桌上。）\n\n“你好。”\n\n【今天很开心。】";
        let v=q17_live_projection(rp,false).unwrap();
        assert_eq!(v["views"]["full"]["text"],rp);
        assert!(v["views"]["short"]["text"].as_str().unwrap().contains("“你好。”"));
        assert!(!v["views"]["short"]["text"].as_str().unwrap().contains("把杯子"));
        assert!(!v["views"]["mid"]["text"].as_str().unwrap().contains("今天很开心"));
    }

    #[test]
    fn roleplay_uses_original_expression_markers_not_semantic_guessing() {
        let v=q17_live_projection("（指向窗外）\n“看，天亮了。”\n【今天的景色很美。】\n重要事项保留。",false).unwrap();
        assert_eq!(v["protocol"],"roleplay");
        let segs=v["segments"].as_array().unwrap();
        assert!(segs.iter().any(|s|s["kind"]=="expand" && s["text"].as_str().unwrap().contains("指向")));
        assert!(segs.iter().any(|s|s["kind"]=="detail" && s["text"].as_str().unwrap().contains("景色")));
        assert!(segs.iter().any(|s|s["kind"]=="core" && s["text"].as_str().unwrap().contains("重要事项")));
        assert!(q17_live_projection("普通说明（例子）中引用“原文”。",false).is_none());
        assert!(q17_live_projection("只有【标题】和 **强调**",false).is_none());
        assert!(q17_live_projection("（站起来）\n“你好。”\n【没闭合",true).unwrap()["segments"].as_array().unwrap().iter().any(|s|s["kind"]=="detail"));
    }

    #[test]
    fn roleplay_stream_never_shows_later_hidden_stage() {
        for text in ["（抬手）\n“你好。”\n【真高兴。】", "“你好。”\n【这是内心话。】", "（抬手）\n“你好。”\n（轻轻挥手）", "先说一句（抬手）\n“你好。”\n【真高兴。】", "先说一句【想法】\n“你好。”"] {
            let final_v=q17_live_projection(text,false).unwrap();
            for (i,c) in text.char_indices(){let end=i+c.len_utf8();let prefix=&text[..end];let v=q17_live_projection(prefix,true);for tier in ["short","mid","full"] {let visible=v.as_ref().and_then(|x|x["views"][tier]["text"].as_str()).unwrap_or(prefix);let final_text=final_v["views"][tier]["text"].as_str().unwrap();assert!(final_text.starts_with(visible),"{tier} leaked at {prefix:?}: {visible:?} not prefix of {final_text:?}");}}
        }
        let ordinary="普通说明（例子）中引用“原文”。";assert!(q17_live_projection(ordinary,false).is_none());
    }

    #[test]
    fn plain_untagged_returns_none_and_keeps_literal_angle_bracket() {
        assert_eq!(q17_projection("普通 **回复** 带 [链接](https://example.com)", false), None);
        assert_eq!(q17_projection("比较 a < b", false), None);
        assert_eq!(q17_projection("流结束停在比较符 a <", false), None);
    }

    #[test]
    fn three_tiers_strip_all_protocol_tags_and_project_markdown() {
        let src = "<core>结论 <strong>安全</strong>，见 [说明](https://example.com)。</core>\n<expand>\n- 第一项\n- 第二项\n</expand>\n<detail>\n```rust\nlet x = 1;\n```\n</detail>";
        let v = q17_projection(src, false).expect("tagged");
        let segs = v["segments"].as_array().unwrap();
        assert_eq!(segs.len(), 3);
        assert_eq!(segs[0]["kind"], "core");
        assert_eq!(segs[1]["kind"], "expand");
        assert_eq!(segs[2]["kind"], "detail");
        assert!(segs[1]["markdown"].as_array().unwrap().iter().any(|b| b["kind"] == "list"));
        assert!(segs[2]["markdown"].as_array().unwrap().iter().any(|b| b["kind"] == "code"));
        for s in segs {
            let t = s["text"].as_str().unwrap();
            assert!(!t.contains("<core>") && !t.contains("</core>"));
            assert!(!t.contains("<expand>") && !t.contains("</expand>"));
            assert!(!t.contains("<detail>") && !t.contains("</detail>"));
        }
    }

    #[test]
    fn streaming_partial_open_and_close_tags_never_leak_fragments() {
        for tail in ["<", "<c", "<co", "<core", "</", "</e", "</expand", "<detail"] {
            let src = format!("<core>核心已齐</core>{tail}");
            let v = q17_projection(&src, true).expect("partial tag detected");
            let segs = v["segments"].as_array().unwrap();
            assert_eq!(segs.len(), 1, "tail={tail}");
            assert_eq!(segs[0]["text"], "核心已齐", "tail={tail}");
        }
        let v = q17_projection("<core>短</core><expand>展开中</exp", true).unwrap();
        let segs = v["segments"].as_array().unwrap();
        assert_eq!(segs[1]["kind"], "expand");
        assert_eq!(segs[1]["text"], "展开中");
        // Non-tag comparison `< x` is ordinary text, not a partial protocol tag.
        let plain = q17_projection("数值 < x", true);
        assert_eq!(plain, None);
    }

    #[test]
    fn adjacent_core_runs_merge_and_stray_close_never_switches_kind() {
        let v = q17_projection("<core>前</core>中</detail>间", false).unwrap();
        let segs = v["segments"].as_array().unwrap();
        assert_eq!(segs.len(), 1);
        assert_eq!(segs[0]["kind"], "core");
        assert_eq!(segs[0]["text"], "前中间");
        // Bare opening tag without body still suppresses raw tag output.
        let bare = q17_projection("<core>", true).unwrap();
        assert_eq!(bare["segments"].as_array().unwrap().len(), 0);
        // Partial tag at the very start of an untagged stream also suppresses raw tag output.
        let pure_partial = q17_projection("纯文本<co", true).unwrap();
        let pp = pure_partial["segments"].as_array().unwrap();
        assert_eq!(pp.len(), 1);
        assert_eq!(pp[0]["text"], "纯文本");
    }
}
