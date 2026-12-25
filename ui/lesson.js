// SPDX-License-Identifier: MIT
import {el,button,link,prose,disclosure} from './dom.js';
export async function mount(ctx,item){
 let attempt=ctx.active(item),state=ctx.replay(attempt),figure,reader,outputSizer,dead=false;
 if(state.mode==='model'){attempt=ctx.event(item,attempt,'restore',{});state=ctx.replay(attempt)}
 const node=el('article',{class:'lesson'}),figureHost=el('section',{class:'fig','aria-label':'机制图'});
 const heading=el('section',{class:'open'},link('课程目录','#/courses'),el('h1',{},item.title),prose(item.question));
 const body=el('div',{class:'lesson-body'}),content=el('div',{class:'lesson-content'}),toc=el('nav',{class:'toc','aria-label':'本页目录'});
 const commit=(type,data)=>{attempt=ctx.event(item,attempt,type,data);state=ctx.replay(attempt);figure?.update({step:state.step,executed:state.executed})};
 const jump=(label,id)=>button(label,()=>node.querySelector(`#${id}`).scrollIntoView({block:'start'}),'toc-link');
 const choose=(q,index,isQuiz=false)=>{
  const host=el('div',{class:'prediction'}),legend=el('p',{},isQuiz?q.prompt:`先猜一下：${q.prompt}`),feedback=el('div',{class:'answer-feedback',role:'status'}),buttons=[];
  const refresh=()=>{const picked=isQuiz?state.quiz:state.predictions[index];buttons.forEach((b,i)=>{b.setAttribute('aria-pressed',String(picked===i));b.classList.toggle('chosen',picked===i)});feedback.replaceChildren(...(picked!==undefined&&picked!==null&&(isQuiz||state.executed.includes(index))?[prose(q.reason)]:[]))};
  host.append(legend,...q.choices.map((choice,i)=>{const b=button(choice,()=>{try{commit(isQuiz?'quiz':'predict',isQuiz?{choice:i}:{index,choice:i});if(!isQuiz&&!state.executed.includes(index))commit('execute',{index});updateSteps()}catch(e){ctx.notify(e.message)}},'choice');buttons.push(b);return b}),feedback);
  const reveal=isQuiz?null:button('直接看结果',()=>{readStep(index);stepViews[index].output.focus({preventScroll:true})},'read-result');if(reveal)host.append(reveal);
  refresh();return {node:host,refresh,reveal};
 };
 const stepViews=[];
 function readStep(index){
  if(dead||state.executed.includes(index))return;
  try{commit('execute',{index});updateSteps()}catch(error){ctx.notify(error.message)}
 }
 item.steps.forEach((step,i)=>{
  const section=el('section',{class:'lesson-step',id:`step-${i}`}),copy=el('div',{class:'step-copy'},el('h2',{},step.title),prose(step.why));
  const prediction=step.predict?choose(step.predict,i):null;if(prediction)copy.append(prediction.node);
  const explanation=el('div',{class:'step-explanation'},prose(step.explain));
  if(step.evidence)explanation.append(disclosure('这次观察的依据',prose(step.evidence)));
  if(step.note)explanation.append(disclosure('补充说明',prose(step.note)));
  copy.append(explanation);
  const table=isTableOutput(step.output),output=el('pre',{class:`terminal-output${table?' is-table':''}`,tabindex:0},step.output),scrollHint=table?el('p',{class:'terminal-scroll-hint',hidden:true},'左右滚动查看完整表格'):null;
  const terminal=el('div',{class:'lesson-terminal'},el('pre',{class:'terminal-command',tabindex:0},step.command),output,scrollHint);
  section.append(copy,terminal);stepViews.push({section,output,scrollHint,explanation,prediction});content.append(section);toc.append(jump(step.title.split(/[，。？：]/)[0],`step-${i}`));
 });
 const deep=el('section',{id:'deep',class:'deep'},el('h2',{},'往深里看'));for(const p of item.deep)deep.append(...[el('h3',{},p.title),prose(p.body),p.note?disclosure('补充说明',prose(p.note)):null].filter(Boolean));
 content.append(deep);toc.append(jump('往深里看','deep'));
 const quiz=choose(item.quiz,0,true),done=el('p',{class:'completion',role:'status'},state.complete?'这节课读完了，记录已保存。':'');
 content.append(el('section',{id:'quiz'},el('h2',{},'换个地方想一想'),quiz.node,done));toc.append(jump('课后题','quiz'));
 content.append(el('section',{id:'reproduce'},el('h2',{},'到真机上对一遍'),prose(item.lab.requires),el('pre',{},item.lab.commands.join('\n')),prose(item.lab.expect),el('h3',{},'清理'),prose(item.lab.cleanup)));toc.append(jump('复现','reproduce'));
 content.append(el('section',{id:'sources'},el('h2',{},'从哪里读来'),source(item),related(ctx,item),button('再读一遍',()=>ctx.restart(item))));toc.append(jump('来源','sources'));
 const notes=el('textarea',{'aria-label':'这节课的笔记',placeholder:'记一点下次想起来会有用的东西',maxlength:12000,value:attempt.notes,oninput:e=>{const old=attempt.notes;attempt.notes=e.target.value;if(new TextEncoder().encode(JSON.stringify(ctx.archive)).length>2*1024*1024){attempt.notes=old;e.target.value=old;ctx.notify('记录已满，请先导出。')}else ctx.save()}});
 content.append(el('section',{},el('h2',{},'留个笔记'),notes));body.append(content);node.append(heading,figureHost,toc,body);
 function updateSteps(){stepViews.forEach((v,i)=>{const visible=!v.prediction||state.executed.includes(i);v.output.hidden=!visible;v.explanation.hidden=!visible;if(v.prediction){v.prediction.reveal.hidden=state.executed.includes(i);v.prediction.refresh()}});quiz.refresh();done.textContent=state.complete?'这节课读完了，记录已保存。':''}updateSteps();
 function watchReading(){
  // Content is already readable; observing it only records where the reader reached.
  reader=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const index=stepViews.findIndex(v=>v.section===entry.target);readStep(index);reader.unobserve(entry.target)}},{rootMargin:'0px 0px -15% 0px',threshold:0});
  stepViews.forEach((v,i)=>{if(!v.prediction&&!state.executed.includes(i))reader.observe(v.section)});
 }
 const loadFigure=async()=>{try{const module=await import(`../figures/${item.id}.js?v=4`);if(dead)return;figureHost.replaceChildren();figure=module.default(figureHost,{item,step:state.step,executed:state.executed,onSay:()=>{}});figureHost.dataset.ready='true'}catch{if(dead)return;figureHost.replaceChildren(el('div',{class:'figure-error'},el('p',{},'这张图暂时没能打开，下面的课文和操作可以继续。'),button('重开这张图',loadFigure)));}};
 return {node,async ready(){await loadFigure();if(!dead){watchReading();outputSizer=new ResizeObserver(()=>stepViews.forEach(v=>{if(v.scrollHint)v.scrollHint.hidden=v.output.scrollWidth<=v.output.clientWidth}));stepViews.forEach(v=>{if(v.scrollHint)outputSizer.observe(v.output)})}},destroy(){dead=true;reader?.disconnect();outputSizer?.disconnect();figure?.destroy?.()}};
}
export function isTableOutput(text){const rows=String(text).split('\n').map(line=>line.trim()).filter(Boolean),aligned=rows.filter(line=>/\S(?: {2,}|\t+)\S/.test(line));return aligned.length>=2||aligned.length===1&&rows.some(line=>/^[A-Z][A-Z_ -]+(?:\s+[A-Z][A-Z_ -]+)+$/.test(line))}
export function source(item,derived){return disclosure('来源、版本和适用范围',el('p',{},item.source.kind),prose(item.source.note),item.source.factDate?el('p',{},`${item.source.factDate} · ${item.source.testedEnvironment??''}`):null,item.evidence?prose(item.evidence):null,derived?prose(typeof derived==='string'?derived:JSON.stringify(derived)):null,el('ul',{},item.source.links.map(s=>el('li',{},link(s.title,s.url,'',{target:'_blank',rel:'noopener noreferrer'})))))}
export function related(ctx,item){return el('div',{class:'related'},item.related.map(id=>{const it=ctx.catalog.get(id);return it?link(it.title,ctx.routeFor(it)):null}))}
