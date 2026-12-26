// SPDX-License-Identifier: MIT
import {el,link,prose} from './dom.js';
import {tide} from './graph.js';
import {readableRoutes} from './routes.js';
import {lessons,numeral,progress,resume} from './course.js';
import {routeChart as oceanChart} from './route-chart.js';
import {prepareSimulation} from '../data.js';
export async function home(ctx){
 const item=await ctx.loadItem('service-selector');
 const node=el('div',{class:'home'});
 const {engine,scenario}=await prepareSimulation(item);const world=engine.createWorld(item.id,scenario);
 const chart=oceanChart(ctx);
 const recent=ctx.recent&&ctx.catalog.get(ctx.recent.itemId),at=recent?.group==='course'?resume(ctx):null;
 if(recent)node.append(el('div',{class:'resume'},link('接着上次',at?.route??ctx.routeFor(recent)),el('span',{},(at?.item??recent).title)));
 node.append(el('section',{class:'home-open'},el('h1',{},item.title),prose(item.opening??item.summary),link('接手',ctx.routeFor(item),'primary')),
 tide([{t:world.t,...engine.health(world,scenario)}],scenario.metric),
 el('section',{class:'reading route-intro'},el('h2',{},'从一个进程，读到一群集群'),el('p',{},`${TEN[ctx.parts.length]}个部分，${lessons(ctx).length} 课，跟着同一个小程序往下走。手上正有故障，就从下面按现象找课。`),link('从头读这条线','#/courses')),
 chart.node,el('section',{class:'reading home-tail'},link('接下一张告警单','#/cases'),link('看看真机上留下的读数','#/labs')));return {node,destroy:chart.destroy};
}
const TEN='零一二三四五六七八九十';
export function courses(ctx){
 const all=lessons(ctx),ready=all.filter(x=>!x.item.unwritten).length,at=resume(ctx);
 const node=el('div',{},el('section',{class:'reading courses-open'},el('h1',{},'从一个进程，读到一群集群'),
  el('p',{},`${TEN[ctx.parts.length]}个部分连成一条线，跟着同一个小程序往下走。共 ${all.length} 课${ready<all.length?`，现在能读 ${ready} 课，其余正在写`:''}。`),
  el('div',{class:'continue'},link(at.first?'从第一课开始':'从上次读到的地方继续',at.route,'primary'),el('span',{},at.item.title,at.note?el('span',{class:'muted'},at.note):null))));
 const line=el('div',{class:'route-chart course-line'});
 let order=0;
 ctx.parts.forEach((part,i)=>line.append(el('section',{class:'route-line course-part'},
  el('div',{class:'part-question'},el('p',{class:'part'},`第${numeral(i+1)}部分`),el('h2',{},part.title),el('p',{},part.question)),
  el('div',{},el('ol',{start:order+1},part.lessons.map(x=>{
   const item=ctx.catalog.get(x.id),number=el('span',{class:'lesson-number mono'},++order);
   if(!item)return el('li',{class:'unwritten'},number,el('span',{class:'lesson-title'},x.title),el('span',{class:'lesson-state muted'},'正在写'));
   const p=progress(ctx,item);
   return el('li',{},number,link(item.title,ctx.routeFor(item),'lesson-title'),el('span',{class:`lesson-state ${p.done?'ok':p.read?'reading-now':'muted'}`},`${p.label} · ${item.minutes} 分钟`));
  })),part.cases.length?el('div',{class:'part-cases'},el('p',{},'学到这里可以接的班'),part.cases.map(id=>link(ctx.catalog.get(id).title,ctx.routeFor(ctx.catalog.get(id))))):null))));
 node.append(line,el('section',{class:'reading by-fault'},el('h2',{},'按故障回来查课'),el('p',{},'手上正有一件事要查，从现象进来更快。'),
  readableRoutes(ctx).map(r=>el('details',{},el('summary',{},el('strong',{},r.title),el('span',{},r.goal)),el('ul',{},r.ids.map(id=>{const item=ctx.catalog.get(id);return el('li',{},link(item.title,ctx.routeFor(item)),item.group==='incidents'?el('span',{class:'muted'},' · 值班'):null)}))))));
 return node;
}
export function cases(ctx){
 const all=[...ctx.catalog.values()].filter(i=>i.group==='incidents').sort((a,b)=>a.order-b.order);
 return el('section',{class:'reading wide'},el('h1',{},'值班簿'),el('p',{},'接一张告警单。机器交给你，平时怎么查就怎么查。'),
 el('div',{class:'alarm-list'},all.map((item,i)=>el('a',{class:'alarm-row',href:ctx.routeFor(item)},el('time',{class:'mono'},item.alertTime||'—'),el('div',{},el('h2',{},item.title),el('p',{},item.impact??item.summary)),el('span',{},item.level),el('span',{class:'status'},ctx.archive.attempts.some(a=>a?.itemId===item.id)?'已接手':'待接手')))))
}
export async function labs(ctx,id,step){
 const list=await ctx.observations();const observation=list.find(o=>o.id===id);
 if(id&&!observation)return el('section',{class:'reading'},el('h1',{},'这份实测没有找到'),link('打开实测目录','#/labs'));
 if(!observation){
 const {measurementReadings}=await import('./measurements.js');
 const dates=[...new Set(list.map(o=>o.date))];
 const node=el('section',{class:'reading wide lab-index'},el('h1',{},'真机上留下的读数'),el('p',{},'十五组实测。把前后的读数放在一起，看清一次操作究竟改变了什么。'),el('p',{class:'muted lab-date'},`采集于 ${dates.join('、')}。版本、环境和复现范围保留在每份实测里。`),el('div',{class:'actions'},link('下载 Linux 实验包','./downloads/linux.zip'),link('下载 Kubernetes 实验包','./downloads/kubernetes.zip')));
 for(const [group,title,intro]of [['linux','Linux：进程、限额与隔离','从 /proc 的视角，到线程与文件的记账。'],['kubernetes','Kubernetes：沿着请求找读数','把端点、端口、就绪与调度分别放回请求经过的位置。']]){
 const section=el('section',{class:'lab-group'},el('div',{class:'lab-group-heading'},el('h2',{},title),el('p',{},intro)));
 for(const o of list.filter(o=>o.group===group))section.append(el('article',{class:'lab-overview'},el('div',{class:'lab-question'},el('h3',{},link(o.title,`#/labs/${o.id}`)),prose(o.question)),labReadings(o,measurementReadings)));
 node.append(section);
 }return node;
 }
 const node=el('article',{class:'reading lab-reading'},link('实测目录','#/labs'),el('h1',{},observation.title),prose(observation.question),el('p',{class:'muted'},`${observation.date} · ${observation.environment}`));
 observation.steps.forEach((s,i)=>node.append(el('section',{id:`lab-step-${i}`,class:'lab-step'},el('h2',{},`操作与读数 ${i+1}`),el('pre',{},s.command),el('pre',{},s.output),prose(s.explain))));
 node.append(el('h2',{},'复现范围'),prose(observation.boundary),el('h2',{},'清理'),prose(observation.cleanup),el('div',{class:'related'},observation.related.map(id=>link(ctx.catalog.get(id).title,ctx.routeFor(ctx.catalog.get(id))))));
 return {node,ready(){if(step)node.querySelector(`#lab-step-${Number(step)}`)?.scrollIntoView()}};
}

function labReadings(observation,readings){
 const spec=readings(observation),long=spec.layout==='rows'||spec.phases.some(p=>p.fields.some(f=>f.value.length>18));
 const samples=spec.phases.map(p=>el('section',{class:'lab-sample','data-step':p.step},el('h4',{},p.title),el('dl',{class:p.fields.every(f=>!f.key)?'raw-readings':''},p.fields.map(f=>[
  f.key?el('dt',{},f.key.split('.').map((part,i)=>[i?el('wbr'):null,i?'.'+part:part]),f.hint?el('span',{class:'lab-reading-hint'},f.hint):null):null,
  el('dd',{'data-source-step':p.step,'data-source':f.source,'data-key':f.key,class:(!f.key?'lab-raw-line ': '')+(/^(?:≈?-?[\d.]+|true|false)$/.test(f.value)||f.value.length<3?'':'lab-text-reading')},f.value.split(/(?=[A-Z][a-z])/).map((part,i)=>[i?el('wbr'):null,part]))
 ])),link('看原始输出',`#/labs/${observation.id}/${p.step}`)));
 return el('div',{class:'lab-results'},el('div',{class:`lab-readings${long?' long-readings':''}${spec.phases.length>3?' more-phases':''}`},samples),spec.note?el('p',{class:'lab-reading-note'},spec.note):null);
}
