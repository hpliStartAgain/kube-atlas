// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as engine from '../web/sim/index.js';
import scenario from '../web/sim/cases/service-selector.js';
import {newAttempt,replay,cachedReplay,appendEvent,registerSimulation,emptyArchive,validateArchive,mergeArchives} from '../web/state.js';
const item=JSON.parse(await readFile(new URL('../web/data/items/service-selector.json',import.meta.url)));
registerSimulation(item.id,engine,scenario);
const add=(a,type,data={})=>appendEvent(a,item,type,data);
const run=(a,line)=>add(a,'exec',{line});
const fixed=a=>run(a,`kubectl patch svc atlas-web -n atlas-lab --type=merge -p '{"spec":{"selector":{"app":"web"}}}'`);
function verified(a){for(const p of item.probes.filter(p=>item.verify.includes(p.id)))a=run(a,p.afterCommand??p.command);return a;}
test('free commands replay deterministically and gate resolution on verification, judgment and evidence',()=>{
 let a=newAttempt(item);a=run(a,'kubectl get pods -n atlas-lab --show-labels');a=add(a,'evidence',{seq:1,on:true});a=add(a,'conclude',{text:'Service 的 selector 没有选中 Pod。'});
 assert.throws(()=>add(a,'resolve'));
 a=fixed(a);assert.equal(replay(a,item).fixed,true);assert.throws(()=>add(a,'resolve'));
 a=verified(a);a=add(a,'resolve');assert.equal(replay(a,item).complete,true);
 assert.deepEqual(replay(a,item),replay(structuredClone(a),item));
 const archive={...emptyArchive(),attempts:[a],active:{[item.id]:a.id}};
 assert.deepEqual(validateArchive(JSON.stringify(archive),new Map([[item.id,item]])).attempts,[a]);
 assert.equal(replay(mergeArchives(archive,archive,new Map([[item.id,item]])).attempts[0],item).complete,true);
 a=run(a,`kubectl patch svc atlas-web -n atlas-lab --type=merge -p '{"spec":{"ports":[{"port":80,"targetPort":80}]}}'`);
 assert.equal(replay(a,item).complete,false);assert.equal(replay(a,item).verified.length,0);
});
test('new event schemas reject forged evidence and excess data without modifying the attempt',()=>{
 const a=newAttempt(item);
 for(const [type,data] of [['exec',{line:'x'.repeat(2001)}],['conclude',{text:'x'.repeat(2001)}],['conclude',{text:1}],['evidence',{seq:999,on:true}],['evidence',{seq:1,on:1}],['resolve',{ok:true}]])assert.throws(()=>add(a,type,data));
 assert.equal(a.events.length,0);
 const b=run(a,'unsupported-tool');assert.throws(()=>add(b,'evidence',{seq:1,on:true}));
});
test('legacy completed attempts stay completed and unfinished ones can continue in the terminal',()=>{
 let a=newAttempt(item);for(const id of item.required)a=add(a,'probe',{id});
 a=add(a,'hypothesis',{index:item.hypotheses.findIndex(h=>h.correct)});a=add(a,'fix',{index:item.fixes.findIndex(f=>f.correct)});
 assert.equal(replay(a,item).world.fixed,true);assert.equal(replay(a,item).complete,false);
 a=verified(a);a=add(a,'conclude',{text:'标签与 selector 对上以后，端点和入口请求恢复。'});a=add(a,'evidence',{seq:1,on:true});a=add(a,'resolve');assert.equal(replay(a,item).complete,true);
 let old=newAttempt(item);for(const id of item.required)old=add(old,'probe',{id});old=add(old,'hypothesis',{index:item.hypotheses.findIndex(h=>h.correct)});old=add(old,'fix',{index:item.fixes.findIndex(f=>f.correct)});for(const id of item.verify)old=add(old,'probe',{id});assert.equal(replay(old,item).complete,true);
});
test('one relevant successful read is enough; waiting and unrelated reads do not verify',()=>{
 let a=newAttempt(item);a=run(a,'kubectl get pods -n atlas-lab');a=add(a,'evidence',{seq:1,on:true});a=add(a,'conclude',{text:'标签不匹配，改后再查。'});a=fixed(a);
 for(const line of ['help','sleep 1','uname -r','kubectl get pods -n nowhere']){const b=run(a,line);assert.throws(()=>add(b,'resolve'),undefined,line);}
 a=run(a,'kubectl get pods -n atlas-lab');a=add(a,'resolve');assert.equal(replay(a,item).complete,true);
 a=run(a,"kubectl patch svc atlas-web -n atlas-lab -p '{\"spec\":{\"selector\":{\"app\":\"api\"}}}'");assert.equal(replay(a,item).complete,false);assert.throws(()=>add(a,'resolve'));
});
test('incremental cached state equals a complete deterministic replay',()=>{
 let a=newAttempt(item);const commands=['kubectl get pods -n atlas-lab','kubectl get svc -n atlas-lab',`kubectl set selector svc/atlas-web -n atlas-lab app=web`,'kubectl get endpointslices -n atlas-lab','kubectl delete pod/web-a -n atlas-lab'];
 for(let j=0;j<40;j++){a=run(a,commands[j%commands.length]);const incremental=cachedReplay(a,item);const full=replay(structuredClone(a),item);assert.deepEqual(incremental,full)}
});
test('all cases reuse state without changing replay results',async()=>{
 for(const entry of JSON.parse(await readFile(new URL('../web/data/index.json',import.meta.url))).filter(x=>x.group==='incidents')){
  const data=JSON.parse(await readFile(new URL(`../web/data/items/${entry.id}.json`,import.meta.url))),scene=(await import(`../web/sim/cases/${entry.id}.js`)).default;registerSimulation(data.id,engine,scene);let a=newAttempt(data);
  for(const [type,payload]of [['exec',{line:data.probes[0].command}],['hint',{target:'evidence'}],['conclude',{text:'已记录本案观察。'}]]){a=appendEvent(a,data,type,payload);assert.deepEqual(cachedReplay(a,data),replay(structuredClone(a),data),data.id)}
 }
});
