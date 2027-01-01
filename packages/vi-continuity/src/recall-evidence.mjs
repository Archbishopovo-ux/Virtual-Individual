import {sha256} from './source-window.mjs';
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const purposes=new Set(['relationship','preference','event','intention','technical','quotation']);
const controls=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

/** A read projection only: original records and the durable memory owner are untouched.
 * Purpose relevance is the worker's judgment; this gate proves source membership and
 * exact bounded quotation, not semantic relevance or truth beyond the source. */
export function selectRecallEvidence(records,requested,excerpts){
  const selected=[],failures=[],seen=new Set();
  const rows=Array.isArray(excerpts)&&excerpts.length<=4?excerpts:[];
  for(const id of requested){
    if(seen.has(id))continue;seen.add(id);
    if(selected.length>=4){failures.push('RECALL_EXCERPT_LIMIT');continue;}
    const source=records.get(id),matches=rows.filter(e=>plain(e)&&e.sourceId===id);
    if(!source||matches.length!==1){failures.push('RECALL_EXCERPT_REQUIRED');continue;}
    const e=matches[0],quote=e.quote;
    if(Object.keys(e).some(k=>!['sourceId','quote','purpose'].includes(k))||!purposes.has(e.purpose)
      ||typeof quote!=='string'||!quote.trim()||quote.length>240||controls.test(quote)
      ||/\n\s*\n|\u2029/u.test(quote.replace(/\r\n?|\u2028/gu,'\n'))||/^\s*!\[[\s\S]*\]\([^\n]*\)\s*$/u.test(quote)){
      failures.push('RECALL_EXCERPT_SHAPE');continue;
    }
    const start=source.text.indexOf(quote);
    if(start<0){failures.push('RECALL_EXCERPT_NOT_IN_SOURCE');continue;}
    selected.push({...source,text:quote,textSha256:sha256(quote),truncated:source.truncated===true||quote!==source.text,
      excerpt:{purpose:e.purpose,start,end:start+quote.length,sourceTextSha256:source.textSha256}});
  }
  return {recall:selected,recallFailures:failures};
}
