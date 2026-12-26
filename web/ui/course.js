// SPDX-License-Identifier: MIT
// The reading line: lesson order, how far a reader got, and the way onward.
import {el,link} from './dom.js';
const NUMERALS='一二三四五六七八九十';
export const numeral=n=>NUMERALS[n-1];
export const partName=(ctx,n)=>`第${numeral(n)}部分 ${ctx.parts[n-1].title}`;
// Every planned lesson in order. Those still being written only have a working title.
export function lessons(ctx){
 return ctx.parts.flatMap((p,i)=>p.lessons.map(x=>ctx.catalog.get(x.id)??{...x,part:i+1,unwritten:true})).map((x,i)=>({item:x,order:i+1}));
}
export const lessonRoute=(ctx,item,section)=>ctx.routeFor(item)+(section>1?`/${section}`:'');
// Archives may still be unvalidated here, so read them defensively.
export function progress(ctx,item){
 const attempts=ctx.archive.attempts.filter(a=>a?.itemId===item.id&&Array.isArray(a.events)&&a.events.length);
 let best=null;
 for(const a of attempts.filter(a=>a.revision===item.revision)){
  const read=new Set();let quiz=null,at='';
  for(const e of a.events){
   if(e?.type==='execute'&&Number.isInteger(e.data?.index)&&e.data.index<item.sectionCount)read.add(e.data.index);
   if(e?.type==='quiz')quiz=e.data?.choice;
   if(['execute','predict','quiz'].includes(e?.type)&&typeof e.at==='string')at=e.at;
  }
  const row={read:read.size,last:read.size?Math.max(...read)+1:1,done:read.size===item.sectionCount&&quiz===item.quizAnswer,at};
  if(!best||row.done&&!best.done||row.done===best.done&&row.read>=best.read)best=row;
 }
 const earlier=attempts.some(a=>a.revision!==item.revision);
 const total=item.sectionCount;
 if(best?.read)return {...best,total,earlier,label:best.done?'读完了':`读到 ${best.last}/${total}`};
 return {read:0,last:1,done:false,at:'',total,earlier,label:earlier?'读过旧版':'未读'};
}
// Where to pick the book up again: the latest lesson, or the one after it once finished.
export function resume(ctx){
 const readable=lessons(ctx).filter(x=>!x.item.unwritten);
 let latest=null;
 for(const x of readable){const p=progress(ctx,x.item);if(p.read&&(!latest||p.at>latest.p.at))latest={...x,p}}
 if(!latest)return {first:true,item:readable[0].item,route:lessonRoute(ctx,readable[0].item)};
 if(!latest.p.done)return {item:latest.item,route:lessonRoute(ctx,latest.item,latest.p.last),note:`读到第 ${latest.p.last} 节，共 ${latest.p.total} 节`};
 const after=readable.filter(x=>x.order>latest.order);
 const next=after.find(x=>!progress(ctx,x.item).done)??after[0];
 return next?{item:next.item,route:lessonRoute(ctx,next.item),note:'上一课读完了，从这里接着读'}:{item:latest.item,route:lessonRoute(ctx,latest.item),note:'读到最后一课了'};
}
export function lessonNav(ctx,item){
 const all=lessons(ctx),at=all.findIndex(x=>x.item.id===item.id);
 const side=(x,label)=>x?el('div',{class:`next-${label==='上一课'?'before':'after'}`},el('span',{class:'muted'},x.item.unwritten?`${label} · 正在写`:label),x.item.unwritten?el('span',{},x.item.title):link(x.item.title,ctx.routeFor(x.item))):null;
 return el('nav',{class:'next','aria-label':'前后课程'},side(all[at-1],'上一课'),side(all[at+1],'下一课')??el('div',{class:'next-after'},link('回到课程目录','#/courses')));
}
export function notesField(ctx,attempt){
 return el('textarea',{'aria-label':'这节课的笔记',placeholder:'记一点下次想起来会有用的东西',maxlength:12000,value:attempt().notes,oninput:e=>{
  const a=attempt(),old=a.notes;a.notes=e.target.value;
  if(new TextEncoder().encode(JSON.stringify(ctx.archive)).length>2*1024*1024){a.notes=old;e.target.value=old;ctx.notify('记录已满，请先导出。')}else ctx.save();
 }});
}
export function unwritten(ctx,id){
 const x=lessons(ctx).find(x=>x.item.id===id);
 return el('div',{},el('section',{class:'reading'},el('p',{class:'part'},link(partName(ctx,x.item.part),'#/courses')),el('h1',{},x.item.title),el('p',{},'这一课正在写，写好后会出现在这个地址。可以先读前后的课。'),lessonNav(ctx,x.item)));
}
