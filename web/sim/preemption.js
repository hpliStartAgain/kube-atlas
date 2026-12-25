import {keyOf} from './objects.js';
import {requests} from './scheduler.js';
export const podPriority=p=>Number(p.spec.priority)||0;
export function preemptToFit(w,p,nodes,ledger,pods,quantity){
 const req=requests(p.spec);let best;
 for(const node of nodes){if(!node.status?.allocatable||quantity(node.status.allocatable.cpu)<=0||quantity(node.status.allocatable.memory)<=0)continue;const used=ledger.get(node.metadata.name),remaining={...used},victims=pods.filter(v=>v!==p&&w.objects[keyOf(v)]===v&&v.spec.nodeName===node.metadata.name&&podPriority(v)<podPriority(p)).sort((a,b)=>podPriority(a)-podPriority(b)),chosen=[];
  for(const victim of victims){const r=requests(victim.spec);remaining.cpu-=r.cpu;remaining.memory-=r.memory;chosen.push(victim);if(remaining.cpu+req.cpu<=quantity(node.status.allocatable.cpu)&&remaining.memory+req.memory<=quantity(node.status.allocatable.memory))break;}
  if(remaining.cpu+req.cpu>quantity(node.status.allocatable.cpu)||remaining.memory+req.memory>quantity(node.status.allocatable.memory))continue;
  if(!best||chosen.length<best.victims.length)best={node,victims:chosen};
 }
 if(!best)return null;
 for(const victim of best.victims){const r=requests(victim.spec),used=ledger.get(victim.spec.nodeName);used.cpu-=r.cpu;used.memory-=r.memory;delete w.objects[keyOf(victim)];const ns=victim.metadata.namespace,name=victim.metadata.name+'.preempted.'+w.seq;w.objects['Event/'+ns+'/'+name]={apiVersion:'v1',kind:'Event',metadata:{name,namespace:ns,labels:{},annotations:{}},spec:{},status:{},type:'Normal',reason:'Preempted',message:'Preempted by '+p.metadata.namespace+'/'+p.metadata.name+' (priority '+podPriority(p)+')',involvedObject:{kind:'Pod',name:victim.metadata.name,namespace:ns,uid:victim.metadata.uid},_createdAt:w.t};w.host.preemptions=(w.host.preemptions||0)+1;w.preemptedThisPass=true;}
 return best.node;
}
