// Authority/lifecycle adapter for the literal source window; no sample replies or local receipts.
let sourceFrame=null,sourceBlinkTimer=null;
const sourceAbort=new AbortController(),sourceReduce=matchMedia('(prefers-reduced-motion: reduce)');
const sourceListening={signal:sourceAbort.signal};

const sourceRoot=document.getElementById('win');
const sourceHost=sourceRoot?.closest('#r2-source-host');
if(!sourceHost||sourceHost.dataset.owner!==EXPECTED_OWNER)return;
window.__viR2HotEmergencyAbort=()=>{sourceAbort.abort();cancelAnimationFrame(sourceFrame);clearTimeout(sourceBlinkTimer);};
if(window.__viSourceR2) window.__viSourceR2.dispose();