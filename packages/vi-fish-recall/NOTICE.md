# Third-party attribution and adaptation

Fish recall is derived from Yuuyuko-uu/dsh-fish-memory, MIT,
commit eb766be1542ff928a731636dba7e1e79a27f8339.
Copyright (c) 2026 Yuuyuko. The original license is in vendor/fish-memory/LICENSE.
The bundled dictionary/frequency tables derive from jieba (Copyright (c) 2013 Sun Junyi),
MIT; full original statement is preserved verbatim in vendor/fish-memory/词典-来源.txt.

The generated core retains 53 upstream declarations, including Chinese segmentation,
rarity/evidence scoring, duplicate filtering, item/character selection. provenance.json
records exact source ranges and hashes. This is actual code reuse, not an independently
reimplemented matching algorithm.

VI adaptations:
- Inject bundled dictionary data instead of loading user-home paths.
- Exclude learned per-session collocations, utterance statistics and the related query gate.
- Each selector has its own closure; explicitly clear upstream caches at each read and disposal.
- Consume only the original owner's current adopted/revised statements. No fish JSON writer,
  remember tool, file-import scanner, automatic model expansion, updater or HTTP/UI installer.
- Preserve original source and statement. Do not map ledger recordedAt to event time; upstream
  temporal/importance/emotion weighting uses neutral unknown inputs, not invented metadata.
- Enforce VI's strict output character budget even for the first oversized upstream selection.

These changes preserve the lexical mechanism, not every behavior of the full upstream plugin.
No complete Fish Memory deployment or semantic understanding is claimed.
