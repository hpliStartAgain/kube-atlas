import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {measurementReadings,measurementSpecs} from '../web/ui/measurements.js';
const observations=JSON.parse(fs.readFileSync(new URL('../web/data/observations.json',import.meta.url)));
const all=new Map(observations.map(o=>[o.id,measurementReadings(o)]));

test('all fifteen measured groups have explicit phases and every displayed value has an exact source',()=>{
 assert.equal(observations.length,15);assert.deepEqual(Object.keys(measurementSpecs).sort(),observations.map(o=>o.id).sort());
 let count=0;
 for(const o of observations){
  const spec=all.get(o.id);
  for(const phase of spec.phases){
   assert.ok(phase.title&&!/^读数\s*\d|^(healthy|selector_fault|selector_fixed|normal|fault|recovered)$/.test(phase.title));
   const output=o.steps[phase.step].output;
   for(const f of phase.fields){
    count++;assert.ok(f.value.length);
    if(f.kind==='json'){
     let value=JSON.parse(output);
     for(const part of f.source.matchAll(/\[("(?:\\.|[^"\\])*"|\d+)\]/g))value=value[JSON.parse(part[1])];
     assert.equal(f.value,String(value),`${o.id}: ${f.source}`);
    }else{assert.ok(output.split('\n').includes(f.source));assert.ok(f.source.includes(f.value));}
   }
  }
  const common=spec.phases[0].fields.filter(f=>f.key&&spec.phases.every(p=>p.fields.some(g=>g.key===f.key)));
  for(const f of common){
   const matching=spec.phases.map(p=>p.fields.find(g=>g.key===f.key));
   if(new Set(matching.map(g=>g.value)).size===1){assert.ok(spec.note,`${o.id}: constant needs context`);assert.ok(matching.every(g=>g.keep),`${o.id}: constant ${f.key} needs a reason`);}
  }
 }
 assert.equal(count,118);
});

test('chained equality and compound command results retain their own values',()=>{
 const overlay=all.get('linux-overlay-copy').phases[1].fields;
 for(const key of ['upper/base.txt','merged/base.txt'])assert.equal(overlay.find(f=>f.key===key).value,'"base\\nchanged\\n"');
 assert.equal(overlay.find(f=>f.key==='lower/base.txt').value,'"base\\n"');
 const bridge=all.get('linux-veth-bridge');assert.deepEqual(bridge.phases.map(p=>p.fields[0].value),['正常：rc=0，1 发 1 收','故障：rc=1，1 发 0 收','恢复：rc=0，1 发 1 收']);assert.ok(bridge.phases.every(p=>p.fields[0].kind==='line'));
 const versions=all.get('linux-runtime-versions').phases[0].fields;assert.equal(versions.find(f=>f.key==='runc').value,'1.3.3');assert.equal(versions.find(f=>f.key==='OCI spec').value,'1.2.1');
 assert.equal(all.get('linux-cpu-quota').phases[1].fields[0].value,'≈0.426671');
 assert.ok(all.get('k8s-service-selector').phases.every(p=>p.fields.every(f=>f.key!=='targetPort')));
 assert.deepEqual(all.get('k8s-rollout-stall').phases.map(p=>p.fields.find(f=>f.key==='Progressing').value),['True','False','True']);
});
