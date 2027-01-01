// Generic projection of the original opt-in response-language contract.
// Owner selection is fixed in the individual's creation descriptor. No translation of the output.
export const LANGUAGE_SECTION='vi:response-language';
export const LANGUAGE_TEXT=Object.freeze({
  'zh-CN':'使用中文思考并组织回复。可见思考、执行说明和最终回复沿用自然中文；代码、路径、标识符和引用原文保留原样。',
  'en-US':'Organize the response in natural English. Preserve code, paths, identifiers and quotations in their original form.'
});
export function responseLanguage(value){
  if(value===undefined||value===null)return null;
  if(typeof value!=='string'||!Object.hasOwn(LANGUAGE_TEXT,value))throw Error('VI_RESPONSE_LANGUAGE_INVALID');
  return value;
}
export function projectLanguageContract(value){
  const language=responseLanguage(value);
  return language===null?'':LANGUAGE_SECTION+'\n'+LANGUAGE_TEXT[language];
}
