// SPDX-License-Identifier: MIT
// earlier: replay data of rewritten lessons, fetched only when a saved attempt needs it.
export const catalog=Object.assign(new Map(),{earlier:new Map()});
export let parts=[];
const requests=new Map(),loaded=new Set();
export async function json(path) {
 const response=await fetch(new URL(path,import.meta.url));if(!response.ok)throw new Error('资料暂时没取到，刷新后再试。');return response.json();
}
export async function loadIndex(){
 const [items,outline]=await Promise.all([json('./data/index.json?v=5'),json('./data/syllabus.json?v=5')]);
 for(const item of items)catalog.set(item.id,item);parts=outline;return catalog;
}
export async function loadItem(id){
 const entry=catalog.get(id);if(!entry)throw new Error('没有找到这篇内容。');
 if(loaded.has(id))return entry;
 if(!requests.has(id))requests.set(id,json(`./data/items/${id}.json?v=5`).then(item=>{const full={...entry,...item};catalog.set(id,full);loaded.add(id);return full}).catch(e=>{requests.delete(id);throw e}));
 return requests.get(id);
}
// The attempts of one lesson may mix both revisions; load whichever they were written against.
function loadFor(id,attempts){
 const entry=catalog.get(id),old=entry?.revision===2&&attempts.some(a=>a.revision===1);
 const jobs=[];
 if(!old||attempts.some(a=>a.revision!==1))jobs.push(loadItem(id));
 if(old&&!catalog.earlier.has(id)){
  const key=`revision-1/${id}`;
  if(!requests.has(key))requests.set(key,json(`./data/${key}.json?v=5`).then(item=>{catalog.earlier.set(id,item)}).catch(e=>{requests.delete(key);throw e}));
  jobs.push(requests.get(key));
 }
 return Promise.all(jobs);
}
let simPromise;
export async function prepareSimulation(item){
 if(item.group!=='incidents')return;
 simPromise ??= import('./sim/index.js?v=5').catch(error=>{simPromise=null;throw error});
 const [engine,{default:scenario},{registerSimulation}]=await Promise.all([simPromise,import(`./sim/cases/${item.id}.js?v=5`),import('./state.js')]);
 registerSimulation(item.id,engine,scenario);return {engine,scenario};
}
let validatorPromise;
export async function prepareArchive(raw){
 if(typeof raw!=='string'||new TextEncoder().encode(raw).length>2*1024*1024)throw new Error('档案超过 2 MiB。');
 const doc=JSON.parse(raw);
 if(!Array.isArray(doc.attempts)||doc.attempts.length>300)throw new Error('档案结构不完整或练习次数过多。');
 const ids=[...new Set(doc.attempts.map(a=>a.itemId))];
 await Promise.all(ids.map(id=>loadFor(id,doc.attempts.filter(a=>a.itemId===id))));
 await Promise.all(ids.filter(id=>doc.attempts.some(a=>a.itemId===id&&a.events?.some(e=>['exec','resolve','probe','fix'].includes(e.type)))).map(id=>prepareSimulation(catalog.get(id))));
 let validator;
 if(doc.attempts.some(a=>a.events?.some(e=>['model','inspect'].includes(e.type)))){
   validatorPromise ??= import('./models.js').then(m=>m.validateModelValues);validator=await validatorPromise;
 }
 return {doc,validator};
}
