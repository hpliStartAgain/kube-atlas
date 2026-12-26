// SPDX-License-Identifier: MIT
import {el,button,link,prose,disclosure} from './dom.js';
import {prepareSimulation} from '../data.js';
import {tide,mapView,clock} from './graph.js';
import {splitCommands} from './commands.js?v=5';
import {source,itemLinks} from './source.js';
export async function mount(ctx,item){
 const {engine,scenario}=await prepareSimulation(item);
 let attempt=ctx.active(item),state=ctx.replay(attempt),draftTimer,historyIndex=0,savedDraft=state.conclusion,dead=false,tabCompleted=false,tabEscaped=false;
 if(state.mode==='model'){attempt=ctx.event(item,attempt,'restore',{});state=ctx.replay(attempt)}
 const node=el('article',{class:'case'}),narrow=matchMedia('(max-width:860px)');
 const stateLabel=el('span',{class:'case-state'}),chart=el('div'),map=el('div',{class:'map'}),pins=el('p',{class:'pins'}),message=el('p',{class:'judgment-message',role:'status'});
 const log=el('div',{class:'log',tabindex:0,role:'log','aria-live':'polite','aria-label':'终端输出'}),comp=el('div',{class:'comp','aria-label':'命令补全'});
 const input=el('textarea',{rows:1,id:'command-input',autocomplete:'off',autocapitalize:'off',spellcheck:'false',maxlength:12000,'aria-label':'输入命令',placeholder:'kubectl get …',enterkeyhint:'send'});
 const why=el('textarea',{id:'conclusion','aria-label':'你的判断',maxlength:2000,placeholder:'哪里断了，凭什么这么说',value:state.conclusion});
 const commit=(type,data={})=>{attempt=ctx.event(item,attempt,type,data);state=ctx.replay(attempt);return state};
 const flush=()=>{clearTimeout(draftTimer);if(why.value!==savedDraft){commit('conclude',{text:why.value});savedDraft=why.value}};
 why.oninput=()=>{clearTimeout(draftTimer);draftTimer=setTimeout(()=>{try{flush()}catch(e){ctx.notify(e.message)}},500)};why.onchange=()=>{try{flush()}catch(e){ctx.notify(e.message)}};
 const header=el('section',{class:'case-head'},el('h1',{},item.title),stateLabel,prose(item.summary));
 const form=el('form',{class:'line',onsubmit:e=>{e.preventDefault();execute()}},el('b',{'aria-hidden':true},'$'),input,el('button',{type:'submit',class:'quiet'},'执行'));
 const term=el('section',{class:'term','aria-label':'模拟终端'},log,comp,form);
 const note=el('section',{class:'judgment'},el('h2',{},'你的判断'),why,pins,el('div',{class:'actions'},button('宣布恢复',()=>{try{if(state.complete){debrief.scrollIntoView({block:'start'});return}flush();commit('resolve');message.textContent='';update();debrief.scrollIntoView({block:'start'})}catch(e){message.textContent=[e.message,engine.health(state.world,scenario).text].filter(Boolean).join(' ')}},'primary',{id:'resolve'}),button('问问同事',()=>{try{flush();commit('hint',{target:'evidence'});renderLog();log.scrollTop=log.scrollHeight}catch(e){ctx.notify(e.message)}},'quiet')),message);
 const side=el('aside',{class:'case-side'},map,note),desk=el('div',{class:'desk'},term,side),debrief=el('section',{class:'reading case-debrief'});
 node.append(header,chart,desk,el('div',{class:'case-foot'},button('从头来过',()=>ctx.restart(item)),link('换一张告警单','#/cases')),debrief);
 const history=()=>attempt.events.filter(e=>e.type==='exec').map(e=>e.data.line);
 function execute(){const source=input.value;if(!source.trim())return;try{const commands=splitCommands(source);flush();for(const line of commands)commit('exec',{line});input.value='';input.style.height='56px';historyIndex=history().length;update();log.scrollTop=log.scrollHeight;input.focus({preventScroll:true})}catch(e){update();ctx.notify(e.message)}}

 function fill(value){input.value=value;input.focus({preventScroll:true});completions()}
 function completions(){
  let options=engine.complete(state.world,scenario,input.value)??[];
  if(!input.value.trim()){
   const ns=scenario.config?.namespace??item.probes.map(p=>p.command).join(' ').match(/(?:-n|--namespace)\s+([\w-]+)/)?.[1];
   const suffix=ns?` -n ${ns}`:'';
   const starts=[{insert:`kubectl get pods${suffix}`,label:`kubectl get pods${suffix}`},{insert:`kubectl get events${suffix}`,label:`kubectl get events${suffix}`},{insert:'kubectl ',label:'kubectl'}];
   if(typeof engine.tools==='function'){
    const tools=engine.tools(state.world,scenario)??[];
    comp.replaceChildren(...starts.slice(0,2).map(o=>button(o.label,()=>fill(o.insert),'completion-word')),...tools.filter(t=>t.featured).map(t=>button(t.name,()=>fill(t.usage),'completion-word')),button('能用的命令',()=>{input.value='help';execute()},'completion-word'));
    return starts.slice(0,2);
   }
   options=[...starts,...options.filter(o=>o.insert.trim()!=='kubectl')];
  }
  comp.replaceChildren(...options.slice(0,5).map(o=>button(o.label??o.insert,()=>{input.value=o.insert;input.focus({preventScroll:true});completions()},'completion-word')));return options;
 }
 input.oninput=()=>{tabCompleted=false;tabEscaped=false;input.style.height='56px';input.style.height=Math.min(132,input.scrollHeight)+'px';completions()};input.onkeydown=e=>{
  if(e.isComposing)return;
  if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();execute();return}
  const h=history();if(e.key==='Escape'){tabEscaped=true;return}if(e.key==='Tab'){if(e.shiftKey||tabEscaped||!input.value.trim()||tabCompleted)return;const o=completions();if(o[0]&&o[0].insert!==input.value){e.preventDefault();input.value=o[0].insert;tabCompleted=true;completions()}return}
  if(e.key==='ArrowUp'&&h.length){e.preventDefault();historyIndex=Math.max(0,historyIndex-1);input.value=h[historyIndex];completions()}
  if(e.key==='ArrowDown'&&h.length){e.preventDefault();historyIndex=Math.min(h.length,historyIndex+1);input.value=h[historyIndex]??'';completions()}
 };
 const hints=item.hints??['先看看对象和最近的事件，找出请求停在哪一段。','把入口对象的配置与它指向的对象摆在一起读。',item.probes[0].command];
 let rendered=0,hintCount=0,logStarted=false;const entries=new Map();
 function renderLog(){
  if(!logStarted){log.append(el('div',{class:'mate'},prose(item.opening??'机器交给你了，平时怎么查就怎么查。')));logStarted=true}
  const observations=new Map(state.observations.map(o=>[o.seq,o]));
  for(const event of attempt.events.slice(rendered)){
   if(event.type==='hint'){hintCount++;log.append(el('div',{class:'mate'},prose(hints[Math.min(hintCount-1,2)])));continue}
   const o=observations.get(event.seq);if(!o)continue;
   const output=el('pre',{tabindex:0}),text=String(o.output),lines=text.split('\n');output.textContent=lines.slice(0,200).join('\n');
   const entry=el('div',{class:'entry'},el('span',{class:'at'},o.t===undefined?'':clock(o.t)),el('div',{class:'cmd'},o.command),output);
   if(lines.length>200)entry.append(button('展开全部',e=>{output.textContent=text;e.currentTarget.remove()},'expand-output'));
   if(!o.changed&&!o.unsupported&&o.kind!=='处置反馈')entry.append(button('当作依据',()=>{try{flush();commit('evidence',{seq:o.seq,on:!state.evidence.includes(o.seq)});renderLog();updateReadings()}catch(e){ctx.notify(e.message)}},'pin',{'data-pin':o.seq}));
   log.append(entry);entries.set(o.seq,entry);if(o.say)log.append(el('div',{class:'mate'},prose(o.say)));if(o.unsupported&&!o.say)log.append(el('div',{class:'mate'},'这台机器上没装这个，换个办法。'));
  }
  rendered=attempt.events.length;
  for(const[seq,entry]of entries){const on=state.evidence.includes(seq);entry.classList.toggle('pinned',on);const pin=entry.querySelector('.pin');if(pin&&pin.textContent!==(on?'已作依据':'当作依据'))pin.textContent=on?'已作依据':'当作依据'}
 }
 function updateReadings(){
 const health=engine.health(state.world,scenario);
 node.querySelector('#resolve').textContent=state.complete?'看复盘':'宣布恢复';
 stateLabel.textContent=state.complete?'已收工':health.text||(health.ok?'读数恢复了':'故障中');stateLabel.className=`case-state ${health.ok?'ok':'bad'}`;
 chart.replaceChildren(tide(state.history,scenario.metric));
 map.replaceChildren(el('p',{class:'map-legend'},'你查到的'),mapView(engine.mapState(state.world,scenario),narrow.matches));
 pins.textContent=state.evidence.length?`${state.evidence.length} 条输出支持这个判断。`:'从输出下面点「当作依据」，留住支持判断的读数。';
 }
 let debriefRevision=-1;
 // Lessons name their cases; the reverse list is read from the same field.
 const used=[...ctx.catalog.values()].filter(i=>i.group==='course'&&i.cases.includes(item.id)).sort((a,b)=>a.order-b.order);
 const similar=item.related.filter(id=>ctx.catalog.get(id)?.group==='incidents');
 function renderDebrief(){
 debrief.hidden=!state.complete;if(!state.complete)return;if(debriefRevision===attempt.events.length)return;debriefRevision=attempt.events.length;
 const commandList=rows=>el('ol',{class:'command-route'},rows.map(({o,i})=>el('li',{value:i+1},el('code',{},o.command))));
 const commands=state.observations.map((o,i)=>({o,i})),brief=commands.filter(({o,i})=>i===0||i===commands.length-1||o.changed);
 const commandHistory=commands.length>12?el('div',{},commandList(brief),disclosure(`展开全部 ${commands.length} 条命令`,commandList(commands))):commandList(commands);
 const missing=item.probes.filter(p=>item.verify.includes(p.id)&&!state.verified.includes(p.id));
 debrief.replaceChildren(el('h2',{},'收工以后，再看一遍'),prose(item.wrap??item.debrief.cause),...(missing.length?[el('p',{class:'muted'},'这次没有再看：'+missing.map(p=>p.label).join('、')+'。')]:[]),el('h3',{},'你是这样查的'),commandHistory,...(state.hints?[el('p',{},`问过同事 ${state.hints} 次。`)]:[]),el('h3',{},'同事会怎么查'),...item.probes.filter(p=>item.required.includes(p.id)).map(p=>el('div',{},el('h4',{},p.label),el('pre',{},p.command),prose(p.interpret))),el('h3',{},'为什么会这样'),prose(item.debrief.mechanism),el('h3',{},'容易想岔的地方'),...item.hypotheses.map(h=>el('div',{class:'wrong-turn'},el('h4',{},h.label),prose(h.reason))),el('h3',{},'这些处置会怎样'),...item.fixes.map(f=>el('div',{class:'wrong-turn'},el('h4',{},f.label),prose(f.reason))),prose(item.debrief.prevention),disclosure('适用范围与补充说明',prose(item.debrief.boundary),item.debrief.note?el('div',{class:'debrief-notes'},prose(item.debrief.note)):null),source(item,scenario.metric.derived),...(used.length?[el('h3',{},'这起事故用到的课'),itemLinks(ctx,used.map(i=>i.id))]:[]),...(similar.length?[el('h3',{},'相近的值班'),itemLinks(ctx,similar)]:[]));
 }
 function update(){const top=log.scrollTop;renderLog();log.scrollTop=top;updateReadings();completions();renderDebrief()}
 const resize=()=>{if(!dead){updateReadings();fitDesk()}};narrow.addEventListener('change',resize);
 const viewport=window.visualViewport;
 const resizeViewport=()=>{if(document.activeElement===input)requestAnimationFrame(()=>{form.scrollIntoView({block:'nearest',behavior:'instant'})})};viewport?.addEventListener('resize',resizeViewport);
 historyIndex=history().length;update();
 function fitDesk(){if(!narrow.matches){desk.style.height=`${Math.max(420,innerHeight-desk.getBoundingClientRect().top-10)}px`}else desk.style.height='auto'}
 window.addEventListener('resize',fitDesk);
 return {node,ready(){fitDesk();log.scrollTop=log.scrollHeight},destroy(){window.removeEventListener('resize',fitDesk);dead=true;clearTimeout(draftTimer);try{flush()}catch{}narrow.removeEventListener('change',resize);viewport?.removeEventListener('resize',resizeViewport)}};
}
