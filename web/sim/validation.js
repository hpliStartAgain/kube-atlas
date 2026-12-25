const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
export class InvalidObject extends Error{}
function required(value,path,type='object'){
 if(type==='object'?!record(value):!Array.isArray(value))throw new InvalidObject(path+': '+(value===undefined?'Required value':type==='object'?'must be an object':'must be an array'));
}
export function validateObject(o){
 required(o,'resource');required(o.metadata,'metadata');if(typeof o.metadata.name!=='string'||!o.metadata.name)throw new InvalidObject('metadata.name: Required value');
 for(const key of ['labels','annotations'])if(o.metadata[key]!==undefined)required(o.metadata[key],'metadata.'+key);
 required(o.spec,'spec');required(o.status,'status');
 const spec=o.spec;
 if(['Deployment','DaemonSet','StatefulSet','ReplicaSet'].includes(o.kind)){
  required(spec.template,'spec.template');required(spec.template.spec,'spec.template.spec');if(spec.template.metadata!==undefined)required(spec.template.metadata,'spec.template.metadata');if(spec.template.metadata?.labels!==undefined)required(spec.template.metadata.labels,'spec.template.metadata.labels');
  required(spec.template.spec.containers,'spec.template.spec.containers','array');if(!spec.template.spec.containers.length)throw new InvalidObject('spec.template.spec.containers: Required value');
  if(spec.selector!==undefined)required(spec.selector,'spec.selector');
 }
 const podSpec=spec.template?.spec||(o.kind==='Pod'?spec:null);
 if(podSpec){required(podSpec.containers,'spec.containers','array');for(const c of podSpec.containers){required(c,'spec.containers[]');if(typeof c.name!=='string'||!c.name)throw new InvalidObject('spec.containers[].name: Required value');for(const key of ['resources','livenessProbe','startupProbe','readinessProbe'])if(c[key]!==undefined)required(c[key],'spec.containers[].'+key);if(c.resources)for(const key of ['limits','requests'])if(c.resources[key]!==undefined)required(c.resources[key],'spec.containers[].resources.'+key);}for(const key of ['nodeSelector','affinity','dnsConfig'])if(podSpec[key]!==undefined)required(podSpec[key],'spec.'+key);for(const key of ['volumes','tolerations'])if(podSpec[key]!==undefined)required(podSpec[key],'spec.'+key,'array');}
 if(o.kind==='Node')required(o.status.allocatable,'status.allocatable');
 if(o.kind==='Service'){if(spec.selector!==undefined)required(spec.selector,'spec.selector');required(spec.ports,'spec.ports','array');if(!spec.ports.length)throw new InvalidObject('spec.ports: Required value');for(const port of spec.ports)required(port,'spec.ports[]');}
 if(o.kind==='NetworkPolicy'){required(spec.podSelector,'spec.podSelector');for(const key of ['ingress','egress','policyTypes'])if(spec[key]!==undefined)required(spec[key],'spec.'+key,'array');for(const rule of [...spec.egress||[],...spec.ingress||[]])required(rule,'spec.rules[]');}
 if(o.kind==='PersistentVolumeClaim'){required(spec.resources,'spec.resources');required(spec.resources.requests,'spec.resources.requests');if(spec.accessModes!==undefined)required(spec.accessModes,'spec.accessModes','array');}
 if(o.kind==='ConfigMap'&&o.data!==undefined)required(o.data,'data');
 for(const key of ['selector','labels'])if(spec[key]!==undefined)required(spec[key],'spec.'+key);
}
export function copyWorld(value,seen=new Map(),fast=false){
 if(value===null||typeof value!=='object')return value;if(seen.has(value))return seen.get(value);
 if(value instanceof Set){const out=new Set();seen.set(value,out);for(const v of value)out.add(copyWorld(v,seen,fast));return out;}
 if(value instanceof Map){const out=new Map();seen.set(value,out);for(const [k,v]of value)out.set(copyWorld(k,seen,fast),copyWorld(v,seen,fast));return out;}

 const out=Array.isArray(value)?[]:{};seen.set(value,out);for(const key of Object.keys(value))out[key]=copyWorld(value[key],seen,fast);return out;
}
export function checkpoint(world){
 const sets={},missing=[],core={...world,identityCache:null};
 for(const key of Object.keys(core)){if(core[key] instanceof Set){sets[key]=[...core[key]];core[key]=null;}else if(core[key]===undefined)missing.push(key);}
 const identities=world.identityCache?Object.entries(world.identityCache).map(([key,value])=>[key,{...value,object:undefined}]):null;
 const json=JSON.stringify(core);
 return ()=>{const saved=JSON.parse(json);for(const key of missing)saved[key]=undefined;for(const [key,value]of Object.entries(sets))saved[key]=new Set(value);if(identities)saved.identityCache=Object.fromEntries(identities.map(([key,value])=>[key,{...value,object:saved.objects[key]}]));for(const key of Object.keys(world))delete world[key];Object.assign(world,saved);};
}
