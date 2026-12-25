import {object,put,find,clone} from './objects.js';
import {requests,quantity} from './scheduler.js';
const units=value=>value%(1024**3)===0?value/1024**3+'Gi':value%(1024**2)===0?value/1024**2+'Mi':String(value);
const empty=()=>({cpu:0,memory:0,limitCpu:0,limitMemory:0});
export function allocationTotals(store){const totals=new Map();for(const p of Object.values(store)){if(p.kind!=='Pod'||!p.spec.nodeName||['Failed','Succeeded'].includes(p.status.phase))continue;let a=totals.get(p.spec.nodeName);if(!a){a=empty();totals.set(p.spec.nodeName,a);}const r=requests(p.spec);a.cpu+=r.cpu;a.memory+=r.memory;for(const c of p.spec.containers||[]){a.limitCpu+=quantity(c.resources?.limits?.cpu);a.limitMemory+=quantity(c.resources?.limits?.memory);}}return totals;}
export function allocated(store,name){return allocationTotals(store).get(name)||empty();}
export function allocationText(store,node,total){const a=total||allocated(store,node.metadata.name),ref=node._allocationReferences?.find(r=>quantity(r.request)===a.memory&&quantity(r.limit)===a.limitMemory),memory=node.status.allocatable?.memory,cpu=node.status.allocatable?.cpu,pct=(v,c)=>Math.floor(v/Math.max(1,quantity(c))*100);return {...a,memory:ref?`${ref.request} (${ref.requestPercent}%)  ${ref.limit} (${ref.limitPercent}%)`:`${units(a.memory)} (${pct(a.memory,memory)}%)  ${units(a.limitMemory)} (${pct(a.limitMemory,memory)}%)`,cpu:`${Math.round(a.cpu*1000)}m (${pct(a.cpu,cpu)}%)  ${Math.round(a.limitCpu*1000)}m (${pct(a.limitCpu,cpu)}%)`};}
const priorityTeams=[['billing','invoice-worker','6c9f7d8b5','m4k2p'],['recommend','rank-cache','7f6d8b9c5','w2r8n'],['analytics','event-indexer','6d8f7b9c5','p3n7t'],['warehouse','compactor','7b8d6f9c5','q5v2m']];
const batchTeams=[['analytics','clickstream-worker','6f8d7c9b5','k3p8n'],['analytics','session-aggregator','7c6f8d9b5','m4q2v'],['analytics','reporting-cache','6b9d7f8c5','t8n3w']];
function teamWorkload(store,node,request,limit,team,index){
 const [ns,app,hash,suffix]=team,name=app+'-'+hash+'-'+suffix,p=object('Pod',name,ns),d=object('Deployment',app,ns),rs=object('ReplicaSet',app+'-'+hash,ns);node.metadata.labels['kubernetes.io/hostname']=node.metadata.name;
 const spec={...node.metadata.labels.pool==='metrics'?{priorityClassName:'critical',priority:100000000}:{},nodeSelector:{'kubernetes.io/hostname':node.metadata.name},containers:[{name:app,image:'registry.example/atlas/'+app+':2.6.1',resources:{requests:{cpu:'500m',memory:request},limits:{cpu:'1',memory:limit}}}]};
 for(const o of [p,d,rs]){o._supportWorkload=true;o._age='31d';o.metadata.labels={app};}
 d.spec={replicas:1,selector:{matchLabels:{app}},strategy:{type:'RollingUpdate'},template:{metadata:{labels:{app}},spec:clone(spec)}};d.status={replicas:1,readyReplicas:1,updatedReplicas:1,availableReplicas:1};
 rs.metadata.ownerReferences=[{kind:'Deployment',name:app}];rs.spec={replicas:1,selector:{matchLabels:{app}},template:clone(d.spec.template)};rs.status={replicas:1,readyReplicas:1};
 p._background=true;p.metadata.ownerReferences=[{kind:'ReplicaSet',name:rs.metadata.name}];p.spec={...clone(spec),nodeName:node.metadata.name};p.status={phase:'Running',display:'Running',podIP:'198.18.10.'+(31+index),containerStatuses:[{name:app,ready:true,restartCount:0,state:{running:{}}}],conditions:[{type:'Ready',status:'True'}]};p._usage={cpu:(118+index*23)+'m',memory:Math.max(256,Math.floor(quantity(request)/1024**2*.45))+'Mi'};p._logs='level=info service='+app+' msg="ready"';
 const space=find(store,'Namespace',ns)||object('Namespace',ns);space._age||='214d';put(store,space);for(const o of [d,rs,p])put(store,o);
}
export function sampleSupport(w,s){
 for(const d of Object.values(w.objects).filter(o=>o.kind==='Deployment'&&o._supportWorkload)){
  const key='Deployment/'+d.metadata.namespace+'/'+d.metadata.name,before=s.objects[key],after=s.afterObjects[key];if(!before||!after||d.spec.replicas!==before.spec.replicas||JSON.stringify(d.spec.template)!==JSON.stringify(before.spec.template))continue;
  const resources=after.spec.template.spec.containers[0].resources;d.spec.template.spec.containers[0].resources=clone(resources);
  for(const o of Object.values(w.objects).filter(o=>o.metadata.namespace===d.metadata.namespace&&o.metadata.labels.app===d.metadata.name)){
   if(o.kind==='ReplicaSet')o.spec.template.spec.containers[0].resources=clone(resources);
   if(o.kind==='Pod'){o.spec.containers[0].resources=clone(resources);const observed=Object.values(s.afterObjects).find(p=>p.kind==='Pod'&&p.metadata.namespace===o.metadata.namespace&&p.metadata.labels.app===d.metadata.name);if(observed)o._usage=clone(observed._usage);}
  }
 }
}
export function background(store,node,request,limit=request,index=0){
 const current=allocated(store,node.metadata.name),memory=Math.max(0,quantity(request)-current.memory),maxMemory=Math.max(memory,quantity(limit)-current.limitMemory);if(memory||maxMemory)teamWorkload(store,node,units(memory),units(maxMemory),priorityTeams[index],index);
}
export function refreshAllocations(store){const totals=allocationTotals(store);for(const n of Object.values(store).filter(o=>o.kind==='Node')){const a=totals.get(n.metadata.name)||empty(),key=a.memory+'/'+a.limitMemory+'/'+n.status.allocatable?.memory;if(n._allocatedKey!==key){n._allocated=allocationText(store,n,a).memory;n._allocatedKey=key;}}}
export function installBackground(store,data,phase){
 if(data.id==='priority-chain'){const names=['node-04','node-05','node-06','node-07','node-08','node-09'],before=[58,59,57,59],after=[51,50,51,50,38,38],beforePct=[93,95,92,95],afterPct=[82,80,82,80,61,61];for(let i=0;i<names.length;i++){const n=find(store,'Node',names[i]);if(!n)continue;n._allocationReferences=[...i<4?[{request:before[i]+'Gi',limit:before[i]+'Gi',requestPercent:beforePct[i],limitPercent:beforePct[i]}]:[],{request:after[i]+'Gi',limit:after[i]+'Gi',requestPercent:afterPct[i],limitPercent:afterPct[i]}];if(i<4)background(store,n,(phase==='before'?before[i]:after[i])+'Gi',undefined,i);}}
 if(data.id==='pending-fit')for(const name of ['node-a','node-b','node-c']){const n=find(store,'Node',name);if(!n)continue;n._allocationReferences=name==='node-a'?[{request:'11520Mi',limit:'17408Mi',requestPercent:74,limitPercent:112},{request:'12160Mi',limit:'18432Mi',requestPercent:77,limitPercent:116}]:[];teamWorkload(store,n,'11520Mi','17408Mi',batchTeams[['node-a','node-b','node-c'].indexOf(name)],['node-a','node-b','node-c'].indexOf(name));}

 refreshAllocations(store);
}
