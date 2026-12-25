// SPDX-License-Identifier: MIT
export const catalog=new Map();
const requests=new Map();
export async function json(path) {
 const response=await fetch(new URL(path,import.meta.url));if(!response.ok)throw new Error('资料暂时没取到，刷新后再试。');return response.json();
}
export async function loadIndex(){for(const item of await json('./data/index.json?v=4'))catalog.set(item.id,item);return catalog;}
export async function loadItem(id){
 const entry=catalog.get(id);if(!entry)throw new Error('没有找到这篇内容。');
 if(entry.source)return entry;
 if(!requests.has(id))requests.set(id,json(`./data/items/${id}.json?v=4`).then(item=>{catalog.set(id,item);return item}).catch(e=>{requests.delete(id);throw e}));
 return requests.get(id);
}
let simPromise;
export async function prepareSimulation(item){
 if(item.group!=='incidents')return;
 simPromise ??= import('./sim/index.js?v=4').catch(error=>{simPromise=null;throw error});
 const [engine,{default:scenario},{registerSimulation}]=await Promise.all([simPromise,import(`./sim/cases/${item.id}.js?v=4`),import('./state.js')]);
 registerSimulation(item.id,engine,scenario);return {engine,scenario};
}
let validatorPromise;
export async function prepareArchive(raw){
 if(typeof raw!=='string'||new TextEncoder().encode(raw).length>2*1024*1024)throw new Error('档案超过 2 MiB。');
 const doc=JSON.parse(raw);
 if(!Array.isArray(doc.attempts)||doc.attempts.length>300)throw new Error('档案结构不完整或练习次数过多。');
 const ids=[...new Set(doc.attempts.map(a=>a.itemId))];
 await Promise.all(ids.map(loadItem));
 await Promise.all(ids.filter(id=>doc.attempts.some(a=>a.itemId===id&&a.events?.some(e=>['exec','resolve','probe','fix'].includes(e.type)))).map(id=>prepareSimulation(catalog.get(id))));
 let validator;
 if(doc.attempts.some(a=>a.events?.some(e=>['model','inspect'].includes(e.type)))){
   validatorPromise ??= import('./models.js').then(m=>m.validateModelValues);validator=await validatorPromise;
 }
 return {doc,validator};
}
