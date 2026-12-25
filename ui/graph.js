// SPDX-License-Identifier: MIT
import {el} from './dom.js';
const NS='http://www.w3.org/2000/svg';
function svg(tag,attrs={},...children){const n=document.createElementNS(NS,tag);for(const[k,v]of Object.entries(attrs))n.setAttribute(k,v);for(const c of children.flat())n.append(c instanceof Node?c:document.createTextNode(String(c)));return n;}
export function tide(history=[],metric={}){
 const values=history.length?history:[{t:0,value:0,ok:false}];
 const first=values[0],last=values.at(-1),split=400,right=1176;
 const earlier=(metric.history??[]).map((v,i)=>Array.isArray(v)?{t:v[0],value:v[1],ok:typeof v[2]==='boolean'?v[2]:!!first.ok}:typeof v==='object'?{...v,ok:v.ok??first.ok}:{t:i,value:v,ok:first.ok}).filter(p=>Number.isFinite(p.t)&&Number.isFinite(p.value)&&p.t<=first.t).sort((a,b)=>a.t-b.t);
 if(!earlier.length)earlier.push({...first,t:first.t-1});
 if(earlier[0].t===first.t)earlier.unshift({...earlier[0],t:first.t-1});
 if(earlier.at(-1).t!==first.t)earlier.push(first);
 const min=Math.min(0,...earlier.map(p=>p.value),...values.map(p=>p.value)),max=Math.max(1,...earlier.map(p=>p.value),...values.map(p=>p.value));
 const y=v=>88-(v-min)/(max-min||1)*54;
 const beforeX=t=>24+(t-earlier[0].t)/Math.max(1,first.t-earlier[0].t)*(split-24);
 const afterX=i=>split+i/Math.max(3,values.length)*(right-split);
 const graph=svg('svg',{viewBox:'0 0 1200 112',preserveAspectRatio:'none',role:'img','aria-label':`${metric.label??'运行读数'}；接手前按时间，接手后按操作先后展开`});
 graph.append(svg('path',{d:'M24 88H1176',stroke:'var(--rule)',fill:'none'}),svg('path',{d:`M${split} 4V108`,stroke:'var(--ink-3)','stroke-width':1,'vector-effect':'non-scaling-stroke'}));
 function segment(a,b,x1,x2,animate=false){
 graph.append(svg('path',{d:`M${x1} ${y(a.value)}H${x2}`,fill:'none',stroke:a.ok?'var(--ok)':'var(--bad)','stroke-width':2,'vector-effect':'non-scaling-stroke','data-health':a.ok?'ok':'fault'}));
 if(a.value!==b.value)graph.append(svg('path',{d:`M${x2} ${y(a.value)}V${y(b.value)}`,fill:'none',stroke:b.ok?'var(--ok)':'var(--bad)','stroke-width':2,'vector-effect':'non-scaling-stroke',class:animate?'recovery':''}));
 }
 for(let i=1;i<earlier.length;i++)segment(earlier[i-1],earlier[i],beforeX(earlier[i-1].t),beforeX(earlier[i].t));
 for(let i=1;i<values.length;i++)segment(values[i-1],values[i],afterX(i-1),afterX(i),i===values.length-1&&!values[i-1].ok&&values[i].ok);
 segment(last,last,afterX(values.length-1),right);
 values.forEach((p,i)=>{if(p.seq)graph.append(svg('path',{d:`M${afterX(i)} ${p.changed?90:102}V112`,stroke:'var(--route)','stroke-width':p.changed?2:1,'vector-effect':'non-scaling-stroke'}))});
 return el('div',{class:'tide'},el('div',{class:'tide-head'},el('span',{class:'cap'},metric.label??'运行读数'),el('span',{class:'now'},`${clock(last.t)}  ${last.value}${metric.unit??''}`)),el('span',{class:'takeover'},'你接手'),graph);
}
export function clock(t=0){return [Math.floor(t/3600)%24,Math.floor(t/60)%60,Math.floor(t)%60].map(n=>String(n).padStart(2,'0')).join(':')}
let measureContext;
function measure(text,font){measureContext??=document.createElement('canvas').getContext('2d');measureContext.font=font;return measureContext.measureText(text).width;}
function shortened(text,width,font){if(measure(text,font)<=width)return text;const suffix=text.includes('-')?'-'+text.split('-').at(-1):text.slice(-6);let prefix=text.slice(0,Math.max(1,text.length-suffix.length));while(prefix.length>1&&measure(prefix+'…'+suffix,font)>width)prefix=prefix.slice(0,-1);if(measure(prefix+'…'+suffix,font)<=width)return prefix+'…'+suffix;let result=text;while(result.length>1&&measure(result+'…',font)>width)result=result.slice(0,-1);return result+'…';}
function lines(text,width,font){const result=[];let current='';for(const word of String(text).split(/\s+/)){if(current&&measure(current+' '+word,font)>width){result.push(current);current=''}const next=measure(word,font)>width?shortened(word,width,font):word;current+=(current?' ':'')+next}if(current)result.push(current);return result;}
export function mapView(data,narrow=false){
 const nodes=data.nodes??[],visible=nodes.filter(n=>n.shown),cols=narrow?2:3,W=narrow?358:600,gap=narrow?16:22,box=(W-gap*(cols+1))/cols,H=Math.max(narrow?250:230,Math.ceil(Math.max(visible.length,1)/cols)*106+48);
 const graph=svg('svg',{viewBox:`0 0 ${W} ${H}`,role:'img','aria-label':'已查到的对象与读数'});
 const pattern=svg('pattern',{id:'unknown-chart',width:9,height:9,patternUnits:'userSpaceOnUse',patternTransform:'rotate(45)'},svg('path',{d:'M0 0V9',stroke:'var(--rule)','stroke-width':1}));graph.append(svg('defs',{},pattern),svg('rect',{width:'100%',height:'100%',fill:'url(#unknown-chart)'}));
 if(!visible.length){graph.append(svg('text',{x:16,y:74,fill:'var(--ink-2)','font-size':14},'还没查过的地方是空白'));return graph}
 graph.append(svg('rect',{x:8,y:34,width:W-16,height:H-44,fill:'var(--shoal)'}));
 const gone=new Set(visible.filter(n=>n.state==='gone').map(n=>n.key));
 const pos=new Map(visible.map((n,i)=>[n.key,{x:gap+(i%cols)*(box+gap),y:58+Math.floor(i/cols)*106}]));
 for(const l of data.links??[]){if(!l.shown||gone.has(l.from)||gone.has(l.to))continue;const a=pos.get(l.from),b=pos.get(l.to);if(a&&b){const over=a.y===b.y&&Math.abs(a.x-b.x)>box+gap+1&&l.state!=='empty';graph.append(svg('path',{d:over?`M${a.x+box/2} ${a.y}Q${(a.x+b.x)/2+box/2} ${a.y-72} ${b.x+box/2} ${b.y}`:`M${a.x+box/2} ${a.y+30}L${l.state==='empty'?(a.x+b.x)/2+box/2:b.x+box/2} ${l.state==='empty'?(a.y+b.y)/2+30:b.y+30}`,stroke:'var(--route)','stroke-width':1.5,'stroke-dasharray':'8 5',fill:'none'}))}}
 const titleFont=`600 ${narrow?14:15}px 'Atlas Serif',serif`,readFont=`${narrow?11.5:13}px 'Atlas Mono',monospace`;
 for(const n of visible){const p=pos.get(n.key),name=String(n.name?.includes('…')&&String(n.key).includes('/')?String(n.key).split('/').at(-1):n.name??n.key),reading=String(n.reading??'');const faded=n.state==='gone';const g=svg('g',{'data-state':n.state??'unknown','data-node':n.key,opacity:faded?.5:1},svg('path',{d:`M${p.x} ${p.y}q${box/2} -12 ${box} 0v65q${-box/2} 12 ${-box} 0Z`,fill:faded?'none':'var(--land)',stroke:faded?'var(--ink-3)':'var(--land-line)','stroke-dasharray':faded?'5 4':'none'}));
 const label=svg('text',{x:p.x+10,y:p.y+21,fill:'var(--ink)',style:`font:${titleFont}`},shortened(name,box-20,titleFont));label.append(svg('title',{},name));g.append(label);
 lines(reading,box-20,readFont).slice(0,2).forEach((line,i)=>g.append(svg('text',{x:p.x+10,y:p.y+42+i*16,fill:['bad','deleted'].includes(n.state)?'var(--bad)':n.state==='warning'?'var(--warn)':n.state==='ok'?'var(--ok)':'var(--ink-2)',style:`font:${readFont}`},line)));
 g.append(svg('title',{},reading));graph.append(g);
 }return graph;
}
