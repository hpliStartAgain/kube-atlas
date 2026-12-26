// SPDX-License-Identifier: MIT
import {el,button,link} from './dom.js';
import {inline,plain,block} from './prose.js';
import {external,itemLinks} from './source.js';
import {partName,lessonNav,notesField} from './course.js';
export async function mount(ctx,item,start){
 let attempt=ctx.active(item),state=ctx.replay(attempt),dead=false,reader,figureWatcher;
 const node=el('article',{class:'lesson course-lesson'}),toc=el('nav',{class:'toc','aria-label':'本页目录'}),body=el('div',{class:'article'});
 const figures=[],drawn=[],refreshers=[],sections=[];
 const commit=(type,data)=>{attempt=ctx.event(item,attempt,type,data);state=ctx.replay(attempt)};
 const chapter=(id,label,...content)=>{const s=el('section',{id},...content);body.append(s);if(label)toc.append(button(label,()=>s.scrollIntoView({block:'start'}),'toc-link'));return s};
 function question(q,{lead='',picked,answer}){
  const feedback=el('div',{class:'answer-feedback',role:'status'});
  const choices=q.choices.map((choice,i)=>button(inline(choice),()=>{try{answer(i);refresh()}catch(e){ctx.notify(e.message)}},'choice'));
  const show=()=>{const n=picked(),answered=n!==undefined&&n!==null;
   choices.forEach((b,i)=>{b.setAttribute('aria-pressed',String(n===i));b.classList.toggle('chosen',n===i);b.classList.toggle('right',answered&&i===q.answer)});
   if(answered!==Boolean(feedback.firstChild))feedback.replaceChildren(...(answered?[el('p',{},inline(q.reason))]:[]));
  };
  refreshers.push(show);
  return el('div',{class:'prediction'},el('p',{},lead,inline(q.prompt)),choices,feedback);
 }
 function render(b){
  if(b.type==='figure'){const host=el('div',{class:'fig','data-figure':b.id,role:'group','aria-label':'机制图'});figures.push(host);return host}
  if(b.type==='predict')return question(item.predictions[b.index],{lead:'先猜一下：',picked:()=>state.predictions[b.index],answer:choice=>commit('predict',{index:b.index,choice})});
  return block(b);
 }
 async function draw(host){
  const id=host.dataset.figure;
  try{const module=await import(`../figures/${id}.js?v=5`);if(dead)return;host.replaceChildren();drawn.push(module.default(host,{onSay:()=>{}}));host.dataset.ready='true'}
  catch{if(!dead)host.replaceChildren(el('div',{class:'figure-error'},el('p',{},'这张图暂时没能打开，课文可以继续读。'),button('重开这张图',()=>draw(host))))}
 }
 node.append(el('header',{class:'open'},el('p',{class:'part'},link(partName(ctx,item.part),'#/courses')),el('h1',{},item.title),el('div',{class:'prose'},el('p',{},inline(item.lead)))),toc,body);
 chapter('opening',null,item.intro.map(render));
 item.sections.forEach((s,i)=>sections.push(chapter(`section-${i+1}`,plain(s.title),el('h2',{},inline(s.title)),s.blocks.map(render))));
 const done=el('p',{class:'completion',role:'status'});
 chapter('quiz','课后题',el('h2',{},'换个地方想一想'),question(item.quiz,{picked:()=>state.quiz,answer:choice=>commit('quiz',{choice})}),done);
 refreshers.push(()=>{const left=item.sections.length-state.executed.length,text=state.complete?'这节课读完了，记录已保存。':state.quiz===item.quiz.answer&&left?`答对了。前面还有 ${left} 节没翻到，读过就会记下。`:'';if(done.textContent!==text)done.textContent=text});
 if(item.cases.length)chapter('cases','相关值班',el('h2',{},'用得上这一课的值班'),itemLinks(ctx,item.cases));
 chapter('sources','来源',el('h2',{},'从哪里读来'),el('p',{},item.evidence+(/[。！？]$/.test(item.evidence)?'':'。')),el('ul',{},item.sources.map(s=>el('li',{},external(s.title,s.url),el('span',{class:'muted'},`：${s.note}`)))),el('div',{},button('再读一遍',()=>ctx.restart(item))));
 const earlier=ctx.archive.attempts.filter(a=>a?.itemId===item.id&&a.revision!==item.revision&&(a.events?.length||a.notes)&&!ctx.archiveErrors.has(a)).at(-1);
 chapter('notes','笔记',el('h2',{},'留个笔记'),notesField(ctx,()=>attempt),earlier?el('p',{class:'muted'},'这一课重写过。你读旧版时的作答和笔记都还在，',link('打开旧版记录',`#/records/${earlier.id}`),'。'):null);
 chapter('onward',null,lessonNav(ctx,item));
 const refresh=()=>refreshers.forEach(f=>f());refresh();
 return {node,ready(){
  figureWatcher=new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){figureWatcher.unobserve(e.target);draw(e.target)}},{rootMargin:'800px 0px'});
  figures.forEach(host=>figureWatcher.observe(host));
  if(start)sections[start-1]?.scrollIntoView({block:'start'});
  // The text is always readable; watching it only records where the reader reached.
  reader=new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){reader.unobserve(e.target);const index=sections.indexOf(e.target);try{if(!state.executed.includes(index)){commit('execute',{index});refresh()}}catch(error){ctx.notify(error.message)}}},{rootMargin:'0px 0px -15% 0px'});
  sections.forEach((s,i)=>{if(!state.executed.includes(i))reader.observe(s)});
 },destroy(){dead=true;reader?.disconnect();figureWatcher?.disconnect();drawn.forEach(f=>f?.destroy?.())}};
}
