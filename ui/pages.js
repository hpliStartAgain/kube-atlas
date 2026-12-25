// SPDX-License-Identifier: MIT
import {el,button,link,prose,disclosure} from './dom.js';
import {tide} from './graph.js';
import {ROUTES} from './routes.js';
import {routeChart as oceanChart} from './route-chart.js';
import {prepareSimulation} from '../data.js';
export const routes = ctx=>ROUTES.map(r=>[r.title,r.ids.map(id=>ctx.catalog.get(id))]);
export async function home(ctx){
 const item=await ctx.loadItem('service-selector');
 const node=el('div',{class:'home'});
 const {engine,scenario}=await prepareSimulation(item);const world=engine.createWorld(item.id,scenario);
 const chart=oceanChart(ctx);
 const recent=ctx.recent;
 if(recent)node.append(el('div',{class:'resume'},link('接着上次',ctx.routeFor(ctx.catalog.get(recent.itemId))),el('span',{},ctx.catalog.get(recent.itemId).title)));
 node.append(el('section',{class:'home-open'},el('h1',{},item.title),prose(item.opening??item.summary),link('接手',ctx.routeFor(item),'primary')),
 tide([{t:world.t,...engine.health(world,scenario)}],scenario.metric),
 el('section',{class:'reading route-intro'},el('h2',{},'沿着一次请求，走进系统里'),el('p',{},'从进程与文件，读到容器、网络和 Kubernetes。找一处想弄明白的地方，停下来试一试。')),
 chart.node,el('section',{class:'reading home-tail'},link('接下一张告警单','#/cases'),link('看看真机上留下的读数','#/labs')));return {node,destroy:chart.destroy};
}
function routeChart(ctx){
 const chart=el('div',{class:'route-chart'});
 for(const [title,items]of routes(ctx))chart.append(el('section',{class:'route-line'},el('h3',{},title),el('ol',{},items.map(item=>el('li',{},link(item.title,ctx.routeFor(item)),el('span',{class:'muted'},`${item.minutes} 分钟`))))));return chart;
}
export function courses(ctx){return el('div',{},el('section',{class:'reading'},el('h1',{},'从哪里开始读'),el('p',{},'七条路线，四十节课。每一页都有可以动手的图，也有能带到真机上的命令。')),routeChart(ctx),el('section',{class:'reading'},el('h2',{},'专题课'),el('div',{class:'topic-links'},[...ctx.catalog.values()].filter(i=>i.group!=='incidents'&&!ROUTES.some(r=>r.ids.includes(i.id))).map(i=>link(i.title,ctx.routeFor(i))))))}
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
