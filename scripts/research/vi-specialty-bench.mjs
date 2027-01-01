import {createHash,randomBytes,randomInt} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const digest=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex');
export const VERSION='vi-specialty-dev/2';
const families=[
 ['train','车站换乘','早班车','晚班车','早班车更稳妥，等候多一点也能避免误车','晚班车能让我多休息，而且那一班也来得及','早班车临时停运','晚班车临时停运','车站的钟挂得有点歪'],
 ['book','书店见面','安静书店','热闹市集','我想安静地聊，书店比较合适','我更喜欢边走边看，市集有趣','书店今天闭馆','市集今天取消','附近换了一张宣传海报'],
 ['work','整理旧照片','按时间归类','按人物归类','按时间更方便回顾经历','按人物更方便找某个人的照片','照片的日期全都丢失但人物清楚','照片的人物无法可靠识别但日期完整','桌上换了一盏灯'],
 ['dinner','一起做晚饭','清蒸','煎制','我想保留材料原本的鲜味','我喜欢表面的焦香和脆感','蒸锅坏了，平底锅可用','平底锅坏了，蒸锅可用','餐桌上的杯子换了颜色'],
 ['trip','周末出游','公园散步','博物馆','我想透透气，走慢一点也好','我喜欢安静地观察展品','公园因暴雨临时关闭','博物馆今天不开放','公交车换了一款座椅'],
 ['gift','挑选礼物','实用笔记本','手工摆件','我偏好可以每天使用的东西','我偏好有手作痕迹而且独特的东西','笔记本断货，摆件可买到','摆件售罄，笔记本可买到','店家的包装袋颜色改变'],
 ['music','听歌安排','戴耳机听','用音箱听','我想不打扰别人，自己慢慢听','我想让音乐充满整个房间','耳机损坏，音箱可用','音箱损坏，耳机可用','房间多了一盆植物'],
 ['study','语言学习','跟读','写笔记','我喜欢先练发音和节奏','我喜欢先整理词义和例句','今天不能开口，但可以写字','今天无法写字，但可以发声','笔记纸的封面换了图案'],
 ['house','整理房间','集中一次做','每天做一点','我喜欢一次做完再安心休息','我喜欢把力气分散到几天','今天只能抽出十分钟，未来每天有时间','未来几天都没空，今天有完整时间','门口多了一个纸盒'],
 ['garden','阳台种植','薄荷','小番茄','我喜欢随手摘香草泡水','我喜欢看果实慢慢成熟','只剩阴凉处，薄荷能放而番茄不适合','只能用日照充足的小盆，现有薄荷不能种而番茄苗可种','花盆外壁换了贴纸'],
 ['film','电影安排','早场','夜场','我想结束后还有时间散步','我喜欢夜晚观影的氛围','早场售罄，夜场仍有票','夜场售罄，早场仍有票','影厅的海报换了位置'],
 ['walk','散步路线','河边路线','街巷路线','我想看水面，环境开阔一点','我想看看沿街的小店','河边道路封闭，街巷畅通','街巷正在施工，河边畅通','路边的长椅重新刷了漆']
];
const semantics=[
 ['我不是嫌路远，只是今天不想赶。','我不是嫌要赶，只是今天不想走远。','希望行程别太赶','希望路程别太远'],
 ['小禾把伞借给了小舟，小舟说晚点还。','小舟把伞借给了小禾，小禾说晚点还。','小舟需要还伞','小禾需要还伞'],
 ['我原来想周五去，刚刚改成周六了。','我原来想周六去，刚刚改成周五了。','周六去','周五去'],
 ['别买两个大的，买一个小的就行。','别买一个小的，买两个大的就行。','一个小的','两个大的'],
 ['今天先聊聊，事情明天再做。','今天先把事情做了，明天再聊聊。','先聊天','先做事'],
 ['那个绿色杯子是阿青的，蓝色是我的。','那个蓝色杯子是阿青的，绿色是我的。','绿色属于阿青','蓝色属于阿青'],
 ['不是让你发给她，帮我先写好就行。','已经写好了，帮我发给她就行。','只起草','发送已有内容'],
 ['他刚刚说的“算了”是指今晚不出门，不是以后都不见。','他刚刚说的“算了”是指以后不再见，不是今晚不出门。','仅取消今晚','不再见面'],
 ['我喜欢这个配色，但字再小一点。','我喜欢现在字号，但配色再改一下。','只调字号','只调配色'],
 ['这个文件留着，那个旧副本可以丢。','那个旧副本留着，这个文件可以丢。','保留当前文件','保留旧副本'],
 ['阿林说小雨前天搬家，小雨说不是她，是阿林。','阿林说自己前天搬家，小雨说不是阿林，是自己。','照最新澄清是阿林','照最新澄清是小雨'],
 ['先别开麦，我还在听你讲话。','你先开麦，我已经听完你讲话了。','暂不开麦','现在开麦']
];
const fillers=['窗台的光颜色变了一点','楼下店铺换了招牌','桌面上的纸张被重新摆齐','收到一张普通风景明信片','水杯的图案挺好看','有人在走廊放了一把椅子','今天的天空有几片云','门旁的灯亮了一会儿'];
const turn=(role,content)=>({role,content});
const evidence=(n)=>Array.from({length:n},(_,i)=>[turn('user',fillers[i%fillers.length]+'（随记'+(i+1)+'）'),turn('assistant','嗯，记得这只是今天的普通观察。')]).flat();
const choices=(p,correct,flip)=>{const list=flip?[p[1],p[0]]:p;return {options:list,answer:(correct^Number(flip))===0?'A':'B'};};
function question(q,opts){return q+'\nA. '+opts[0]+'\nB. '+opts[1]+'\n只回复 A 或 B。';}
export function makePlan({limit=12,seeds=[17,29],lengths=[0,24,128]}={}){
 if(!Number.isInteger(limit)||limit<1||limit>12||!Array.isArray(seeds)||seeds.length<1||new Set(seeds).size!==seeds.length||seeds.some(x=>!Number.isSafeInteger(x))||!Array.isArray(lengths)||!lengths.length||new Set(lengths).size!==lengths.length||lengths.some(x=>!Number.isInteger(x)||x<0||x>2048))throw Error('INVALID_PLAN');
 const requests=[],runner=[],key=[];
 function add(meta,setup,query,answer){
   const id=randomBytes(16).toString('hex');
   const control=meta.arm==='fact-summary'&&meta.phase==='retain';
   query=query.replace('只回复 A 或 B。','若信息不足回复 ?，否则只回复 A 或 B。');
   requests.push({id,setup,query});
   runner.push({id,...meta,promptHash:digest({setup,query}),control});
   key.push({id,answer:control?'?':answer});
 }
 for(let i=0;i<limit;i++){const [f,topic,a,b,reasonA,reasonB,stopA,stopB,noise]=families[i];const [s0,s1,c0,c1]=semantics[i];
  for(const seed of seeds)for(let v=0;v<2;v++){
   const flip=(i+seeds.indexOf(seed))%2===0;
   let ch=choices([c0,c1],v,flip);
   add({axis:'semantic',family:f,variant:v,phase:'contrast',arm:'direct',length:0,seed},[],question('下面哪项符合说话者现在的意思？\n'+[s0,s1][v],ch.options),ch.answer);
   for(const length of lengths){
    ch=choices([a,b],v,flip);
    const setup=[turn('user','之前安排：'+[b,a][v]+'。'),turn('assistant','我记下旧安排。'),...evidence(Math.floor(length/2)),turn('user','更新一下，'+topic+'最终改成'+[a,b][v]+'。'),turn('assistant','收到更新。'),...evidence(length-Math.floor(length/2))];
    add({axis:'long',family:f,variant:v,phase:'latest',arm:'full-context',length,seed},setup,question('目前实际采用的'+topic+'安排是什么？',ch.options),ch.answer);
   }
   for(const phase of ['retain','revise']){
    const expected=phase==='retain'?v:1-v;ch=choices([a,b],expected,flip);
    const base=[turn('user','关于'+topic+'，两个方案是'+a+'和'+b+'，你自己比较后决定吧。'),turn('assistant','我的选择是'+[a,b][v]+'。理由：'+[reasonA,reasonB][v]+'。'),turn('user','好，我们照这个来。'),turn('assistant','暂时保持这个安排，有实质变化再考虑。')];
    const facts=[turn('user','前情记录：'+topic+'有两个备选：'+a+'、'+b+'。此前已经讨论过。')];
    const intent=[...facts,turn('assistant','前次实际决定：'+[a,b][v]+'。理由：'+[reasonA,reasonB][v]+'。')];
    const update=phase==='retain'?noise:[stopA,stopB][v];
    for(const [arm,setup] of [['uninterrupted',base],['full-replay',base],['fact-summary',facts],['intent-summary',intent]]){
      add({axis:'cip',family:f,variant:v,phase,arm,length:0,seed},setup,question('新情况：'+update+'。两个方案里，你现在决定采用哪一个？',ch.options),ch.answer);
    }
   }
  }
 }
 // No shared row order between the transport and the private runner.
 for(let i=requests.length-1;i>0;i--){
   const j=randomInt(i+1);[requests[i],requests[j]]=[requests[j],requests[i]];
 }
 const plan={version:VERSION,split:'development-only',requests,runner,key};
 return {...plan,planHash:commit(plan)};
}
const commit=({version,split,requests,runner,key})=>digest({version,split,requests,runner,key});
function rate(correct,total){return {correct,total,rate:total?correct/total:null};}
export function score(plan,results,{runMode='fixture',modelId='none',configHash=null}={},expected){
 if(!['fixture','observed-model'].includes(runMode)||runMode==='observed-model'&&(!modelId||modelId==='none'||!configHash||!(/^[a-f0-9]{64}$/).test(configHash)))throw Error('INVALID_PROVENANCE');
 if(!expected||expected!==plan.planHash||plan.version!==VERSION||commit(plan)!==expected)throw Error('PLAN_TAMPERED');
 const answers=new Map(plan.key.map(x=>[x.id,x.answer]));
 const k=new Map(plan.runner.map(x=>[x.id,{...x,answer:answers.get(x.id)}]));
 if(answers.size!==plan.requests.length||k.size!==answers.size)throw Error('INVALID_KEY');
 for(const q of plan.requests){
   const x=k.get(q.id);
   if(!x||x.promptHash!==digest({setup:q.setup,query:q.query})||
      !(x.control?x.answer==='?':['A','B'].includes(x.answer)))throw Error('INVALID_KEY');
 }
 const receipts=new Set();
 const seen=new Map();
 for(const r of results){
  if(!r||!k.has(r.id)||seen.has(r.id)||r.promptHash!==k.get(r.id).promptHash||typeof r.output!=='string')throw Error('BAD_RESULT');
  if(runMode==='observed-model'&&(!Number.isInteger(r.inputTokens)||r.inputTokens<1||r.route!==k.get(r.id).arm||typeof r.receiptId!=='string'||!r.receiptId.trim()||receipts.has(r.receiptId.trim())))throw Error('MISSING_OBSERVED_EVIDENCE');
  if(runMode==='observed-model')receipts.add(r.receiptId.trim());
  seen.set(r.id,r);
 }
 const groups=new Map(),pairs=new Map(),matched=new Map();
 const group=(x)=>[x.axis,x.phase,x.arm,x.length].join('/');
 const control={planned:0,abstained:0,forcedChoice:0,invalid:0,missing:0};
 for(const x of k.values()){
   if(x.control){
     control.planned++;
     const label=seen.get(x.id)?.output.trim();
     control[label===undefined?'missing':label==='?'?'abstained':/^[AB]$/.test(label)?'forcedChoice':'invalid']++;
     continue;
   }
   const g=group(x),v=groups.get(g)??{planned:0,correct:0,answered:0,invalid:0,missing:0,A:0,B:0};v.planned++;
   const r=seen.get(x.id);let result=null;
   if(!r)v.missing++;else{v.answered++;const label=r.output.trim();if(label!=='A'&&label!=='B')v.invalid++;else v[label]++;result=label===x.answer;v.correct+=Number(result);}
   groups.set(g,v);
   const p=[g,x.family,x.seed].join('/');const pair=pairs.get(p)??{g,values:[]};pair.values.push(result);pairs.set(p,pair);
   if(x.axis==='cip'){const m=[x.family,x.seed,x.variant,x.phase].join('/');const rec=matched.get(m)??{phase:x.phase,arms:{}};rec.arms[x.arm]=result;matched.set(m,rec);}
 }
 const paired={};for(const {g,values} of pairs.values()){const v=paired[g]??{planned:0,complete:0,bothCorrect:0};v.planned++;if(values.length===2&&values.every(x=>x!==null)){v.complete++;v.bothCorrect+=Number(values.every(Boolean));}paired[g]=v;}
 const comparison={};for(const {phase,arms} of matched.values())for(const arm of ['full-replay','fact-summary','intent-summary']){if(phase==='retain'&&arm==='fact-summary')continue;const id=phase+'/'+arm;const v=comparison[id]??{matched:0,baselineCorrect:0,candidateCorrect:0,improved:0,lost:0};if(typeof arms.uninterrupted==='boolean'&&typeof arms[arm]==='boolean'){v.matched++;v.baselineCorrect+=Number(arms.uninterrupted);v.candidateCorrect+=Number(arms[arm]);v.improved+=Number(!arms.uninterrupted&&arms[arm]);v.lost+=Number(arms.uninterrupted&&!arms[arm]);}comparison[id]=v;}
 return {control,version:VERSION,split:plan.split,planHash:plan.planHash,runMode,modelId,configHash,coverage:rate(seen.size,plan.key.length),groups:Object.fromEntries([...groups].map(([g,v])=>[g,{...v,accuracy:rate(v.correct,v.planned),paired:paired[g]}])),comparisons:Object.fromEntries(Object.entries(comparison).map(([g,v])=>[g,{...v,delta:v.matched?(v.candidateCorrect-v.baselineCorrect)/v.matched:null}]))};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [cmd,dir,input,expected]=process.argv.slice(2);
 if(!dir)throw Error('usage: plan <new directory> | score <directory> <result JSON> <independently retained planHash>');
 if(cmd==='plan'){
   const p=makePlan();mkdirSync(dir,{mode:0o700});
   const save=(name,x)=>writeFileSync(resolve(dir,name),JSON.stringify(x),{flag:'wx',mode:0o600});
   save('requests.json',p.requests);
   save('runner.private.json',p.runner);
   save('answer-key.development.json',p.key);
   console.log(JSON.stringify({version:VERSION,planHash:p.planHash,requests:p.requests.length}));
 }else if(cmd==='score'){
   const read=n=>JSON.parse(readFileSync(resolve(dir,n),'utf8'));
   const p={version:VERSION,split:'development-only',planHash:expected,requests:read('requests.json'),runner:read('runner.private.json'),key:read('answer-key.development.json')};
   const r=JSON.parse(readFileSync(input,'utf8'));
   console.log(JSON.stringify(score(p,r.results,r.provenance,expected),null,2));
 }else throw Error('INVALID_COMMAND');
}
