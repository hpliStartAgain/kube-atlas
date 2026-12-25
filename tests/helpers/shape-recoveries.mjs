import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createWorld,exec,health} from '../../web/sim/index.js';
import {copyWorld} from '../../web/sim/validation.js';
import {object,put} from '../../web/sim/objects.js';
export async function collectShapeRecoveries(){
const directory=new URL('../../web/sim/cases/',import.meta.url);let shapePatches=0,shapeFailures=0;const shapeRecoveries=[];
for(const file of fs.readdirSync(directory)){
 const s=(await import(new URL(file,directory))).default,base=createWorld(s.id,s);
 for(const kind of ['Deployment','Node','Service','PersistentVolumeClaim','NetworkPolicy','ConfigMap']){
  let source=Object.values(base.objects).find(o=>o.kind===kind);
  if(!source){source=object(kind,'shape-check','shape-check');if(kind==='NetworkPolicy')source.spec={podSelector:{},policyTypes:['Egress'],egress:[]};if(kind==='ConfigMap')source.data={};if(kind==='PersistentVolumeClaim')source.spec={resources:{requests:{storage:'1Gi'}},accessModes:['ReadWriteOnce']};put(base.objects,source);}
  const paths=[['spec'],['status'],['metadata'],['metadata','labels'],['spec','selector'],['spec','template'],['spec','containers']];if(kind==='Deployment')paths.push(['spec','template','spec'],['spec','template','spec','containers'],['spec','template','metadata','labels']);if(kind==='Node')paths.push(['status','allocatable']);if(kind==='NetworkPolicy')paths.push(['spec','podSelector']);if(kind==='Service')paths.push(['spec','ports']);if(kind==='ConfigMap')paths.push(['data']);if(kind==='PersistentVolumeClaim')paths.push(['spec','resources']);
  for(const path of paths)for(const value of [null,'invalid',[]]){
   const w=copyWorld(base),before=JSON.stringify(w),beforeWorld=copyWorld(w),patch={};let parent=patch;for(const key of path.slice(0,-1))parent=parent[key]={};parent[path.at(-1)]=value;
   let result;assert.doesNotThrow(()=>{result=exec(w,s,'kubectl patch '+kind.toLowerCase()+'/'+source.metadata.name+' -n '+(source.metadata.namespace||'default')+" -p '"+JSON.stringify(patch)+"'");},s.id+' '+kind+' '+path.join('.'));shapePatches++;if(health(w,s).ok)shapeRecoveries.push({case:s.id,kind,name:source.metadata.name,path:path.join('.'),value,code:result.code});
   if(result.code!==0){assert.equal(JSON.stringify(w),before,s.id+' rejected shape restores world '+kind+'/'+path.join('.'));assert.deepEqual(w,beforeWorld);assert.ok(!/TypeError|Cannot read|not iterable/.test(result.out),s.id+' field error is reader-facing');shapeFailures++;}
   let query;assert.doesNotThrow(()=>{query=exec(w,s,'kubectl get pods -A');},s.id+' query after shape '+kind+'/'+path.join('.'));assert.equal(query.code,0,s.id+' Pod query after shape succeeds');assert.equal(exec(w,s,'kubectl get nodes').code,0,s.id+' subsequent query succeeds');
  }
 }
}
return {shapeRecoveries,shapePatches,shapeFailures};
}
