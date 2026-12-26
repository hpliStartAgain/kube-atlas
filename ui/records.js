// SPDX-License-Identifier: MIT
import {el,button,link,prose,showDialog,disclosure,download} from './dom.js';
import {inline} from './prose.js';
import {mergeArchives,emptyArchive,itemFor,isArticle} from '../state.js';
export async function records(ctx,id){
 const node=el('section',{class:'reading wide records'},el('h1',{},'我的记录'));
 const input=el('input',{type:'file',accept:'.json,application/json',hidden:true,'aria-label':'导入 JSON'});
 input.onchange=async()=>{const file=input.files[0];if(!file)return;try{if(file.size>2*1024*1024)throw new Error('档案超过 2 MiB。');const incoming=await ctx.validate(await file.text());const summary=el('p',{},`预检通过：${incoming.attempts.length} 次练习，${incoming.attempts.reduce((n,a)=>n+a.events.length,0)} 个事件。`);
 showDialog('导入前看一眼',[summary,el('p',{},'合并会保留两边的记录；同一次练习有不同改动时会提示冲突。替换会覆盖这个路径的全部记录，先导出留一份。')],[{label:'导出当前记录',run:()=>ctx.export()},{label:'合并记录',primary:true,run:close=>{try{if(!ctx.replace(()=>mergeArchives(ctx.archive,incoming,ctx.catalog,ctx.validator)))return;close();refresh()}catch(e){ctx.notify(e.message)}}},{label:'替换当前记录',run:close=>{showDialog('替换当前路径的记录',[el('p',{},'当前记录将被这份档案覆盖。')],[{label:'替换记录',primary:true,run:confirmClose=>{if(!ctx.replace(incoming))return;confirmClose();close();refresh()}}])}}]);
 }catch(error){ctx.notify(error.message)}finally{input.value=''}};
 node.append(el('p',{},'每次查过的输出、写下的判断和笔记都留在这里。'),el('div',{class:'actions'},button('导出 JSON',()=>ctx.export(),'primary'),button('导入 JSON',()=>input.click()),button('清理记录',()=>showDialog('清理这个浏览器里的练习记录',[el('p',{},'清理后这个浏览器的练习与笔记会被移除。先导出一份，之后还能导入。')],[{label:'导出备份',run:()=>ctx.export()},{label:'清理全部记录',class:'danger',run:close=>{if(!ctx.replace(emptyArchive()))return;close();refresh()}}]))),input);
 const list=el('div',{class:'record-list'});node.append(list);
 const review=el('div',{class:'record-review'});node.append(review);
 function refresh(){review.replaceChildren();list.replaceChildren();if(!ctx.archive.attempts.length){list.append(el('p',{},'还没有记录。接一张告警单，或者找一节课开始。'),link('打开值班簿','#/cases'));return}
 for(const [group,title]of [['incidents','案例里的排查'],['lessons','课程里的练习']]){
 const attempts=recentAttempts(ctx.archive.attempts.filter(a=>a&&typeof a==='object')).filter(a=>(ctx.catalog.get(a.itemId)?.group==='incidents')===(group==='incidents'));
 if(!attempts.length)continue;const section=el('section',{class:'record-group'},el('h2',{},title)),groups=new Map();
 for(const a of attempts){if(!groups.has(a.itemId))groups.set(a.itemId,[]);groups.get(a.itemId).push(a)}
 for(const [itemId,rounds]of groups){const active=rounds.findIndex(a=>a.id===ctx.archive.active[itemId]);if(active>0)rounds.unshift(...rounds.splice(active,1));
 const item=ctx.catalog.get(itemId)??{id:itemId,title:'这次练习没有找到对应内容'};
 const row=el('article',{class:'record-item'},el('h3',{},link(item.title,ctx.routeFor(item))));
 const roundRow=a=>{let s;try{s=ctx.replay(a)}catch{}const error=ctx.archiveErrors?.get(a),earlier=item.revision!==undefined&&a.revision!==item.revision;
 return el('div',{class:'record-round'},el('div',{},el('span',{class:error?'bad':s?.complete?'ok':'bad'},error?'这次记录没能读取':(earlier?'旧版课文 · ':'')+(s?.complete?'已完成':'进行中')),el('p',{class:'muted'},`${new Date(a.createdAt).toLocaleString('zh-CN')} · ${a.events?.length??0} 次操作`)),el('div',{class:'actions'},...(error?[button('导出这次记录',()=>download('kube-atlas-record.json',JSON.stringify(a,null,2)))]:[button('回看',()=>showReview(a)),earlier?link('读新版',ctx.routeFor(item)):button('接着做',()=>{ctx.archive.active[item.id]=a.id;ctx.save();location.hash=ctx.routeFor(item)+(item.sections&&s.executed.length?`/${Math.max(...s.executed)+1}`:'')})])),error?el('p',{class:'bad record-error'},error.message):null)};
 row.append(roundRow(rounds[0]));if(rounds.length>1)row.append(disclosure(`其他 ${rounds.length-1} 次练习`,...rounds.slice(1).map(roundRow)));section.append(row);
 }list.append(section);
 }for(const a of ctx.archive.attempts.filter(a=>!a||typeof a!=='object'))list.append(el('article',{class:'record-item'},el('h3',{},'这次记录没能读取'),el('p',{class:'bad'},'记录结构不完整，原内容仍可导出。'),button('导出这次记录',()=>download('kube-atlas-record.json',JSON.stringify(a,null,2)))));
 if(id){const a=ctx.archive.attempts.find(a=>a?.id===id);if(a&&!ctx.archiveErrors?.has(a))showReview(a)}
 }
 function showReview(a){const item=itemFor(ctx.catalog,a);const s=ctx.replay(a);review.replaceChildren(el('h2',{},ctx.catalog.get(a.itemId).title),...(isArticle(item)?readingReview(item,s):[]),...s.observations.map(o=>el('div',{class:'review-entry'},el('pre',{},o.command),el('pre',{},o.output))),...a.events.filter(e=>['model','inspect','compare'].includes(e.type)).map(e=>disclosure(`原理观察 · ${e.type}`,el('pre',{},JSON.stringify(e.data,null,2)))),...(s.conclusion?[prose(s.conclusion)]:[]),...(a.notes?[prose(a.notes)]:[]));review.scrollIntoView({block:'start'})}
 refresh();return node;
}

function readingReview(item,s){
 const answer=(q,n,label)=>n===undefined||n===null?null:el('div',{class:'review-entry'},el('p',{},label,inline(q.prompt)),el('p',{class:n===q.answer?'ok':'bad'},'你选了：',inline(q.choices[n])),n===q.answer?null:el('p',{},'答案：',inline(q.choices[q.answer])));
 return [el('p',{},`读过 ${s.executed.length}/${item.sections.length} 节`),el('ul',{},item.sections.filter((_,i)=>s.executed.includes(i)).map(x=>el('li',{},inline(x.title)))),
  ...item.predictions.map((q,i)=>answer(q,s.predictions[i],'先猜一下：')),answer(item.quiz,s.quiz,'课后题：')].filter(Boolean);
}

const ACTIONS = new Set([
  'exec',
  'evidence',
  'conclude',
  'resolve',
  'execute',
  'probe',
  'modelProbe',
  'predict',
  'quiz',
  'hypothesis',
  'fix',
  'model',
  'restore',
  'hint',
]);
export function lastActivity(attempt) {
  return (Array.isArray(attempt?.events)?attempt.events:[]).filter((e) => ACTIONS.has(e?.type)).at(-1)?.at ?? null;
}
export function recentAttempts(attempts) {
  return [...attempts].sort(
    (a, b) =>
      Number(!!lastActivity(b)) - Number(!!lastActivity(a)) ||
      Date.parse(lastActivity(b) ?? b.createdAt) - Date.parse(lastActivity(a) ?? a.createdAt)
  );
}
export function reviewReasons(attempt, item) {
  const asked = item.predictions ?? item.steps?.map((s) => s.predict);
  const reasons = new Set(),
    seen = new Set();
  let hypothesis = null;
  for (const e of attempt.events) {
    const d = e.data;
    if (e.type === 'predict' && d.choice !== asked[d.index].answer)
      reasons.add(item.predictions ? `第 ${d.index + 1} 道预测题答错过` : `第 ${d.index + 1} 步答错过预测题`);
    if (e.type === 'quiz' && d.choice !== item.quiz.answer) reasons.add('课后题答错过');
    if (e.type === 'probe') seen.add(d.id);
    if (e.type === 'hypothesis') {
      hypothesis = d.index;
      if (!item.hypotheses[d.index].correct) reasons.add(`当时判断：${item.hypotheses[d.index].label}`);
    }
    if (e.type === 'fix') {
      if (!item.fixes[d.index].correct) reasons.add(`当时选了：${item.fixes[d.index].label}`);
      else if (!item.required.every((id) => seen.has(id)) || !item.hypotheses[hypothesis]?.correct)
        reasons.add(`关键检查没齐时就尝试：${item.fixes[d.index].label}`);
    }
    if (e.type === 'hint') reasons.add('看过提示');
  }
  return [...reasons];
}
export function activeItemIds(attempts) {
  return new Set(attempts.filter((a) => a.events.some((e) => ACTIONS.has(e.type))).map((a) => a.itemId));
}
