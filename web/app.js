// SPDX-License-Identifier: MIT
import {el,button,link,showDialog,download} from './ui/dom.js';
import {catalog,parts as outline,loadIndex,loadItem,prepareArchive} from './data.js';
import {emptyArchive,newAttempt,itemFor,randomId,cachedReplay,appendEvent,validateArchive,LIMITS,FORMAT,VERSION} from './state.js';
import {home,courses,cases,labs} from './ui/pages.js';
const main=document.querySelector('#main');
const root=new URL('.',location.href).pathname, storageKey=`kube-atlas:v1:${root}`;
let archive=emptyArchive(), lastSaved=null, locked=false, validator, cleanup=()=>{}, serial=0, observations, recoveryRaw=null, pendingArchive=true, validating=0, validationQueue=Promise.resolve();
const archiveErrors=new Map(),preparedAttempts=new WeakSet();
const archiveChanged='另一个标签页刚存了新记录，刷新后再来一次。';
const replacementFailed='这次没能保存，原来的记录还在。先导出一份，再试一次。';
export const ctx={catalog,get parts(){return outline},archiveErrors,get archive(){return archive},get recent(){return archive.attempts.filter(a=>a&&catalog.has(a.itemId)&&Array.isArray(a.events)&&a.events.length).at(-1)},get validator(){return validator},loadItem,
 routeFor:item=>`#/${item.group==='incidents'?'case':'learn'}/${item.id}`,
 notify,save,replay:a=>cachedReplay(a,itemFor(catalog,a),validator),
 async observations(){return observations ??= await (await import('./data.js')).json('./data/observations.json?v=5')},
 active(item){
  let a=archive.attempts.find(a=>a?.id===archive.active[item.id]&&!archiveErrors.has(a));
  // An imported archive may point at the revision 1 text. Keep that record, and go on with the latest attempt at this text.
  if(a&&a.revision!==item.revision){a=archive.attempts.filter(a=>a?.itemId===item.id&&a.revision===item.revision&&!archiveErrors.has(a)).at(-1);if(a){archive.active[item.id]=a.id;save()}}
  if(!a){if(archive.attempts.length>=LIMITS.attempts)throw new Error('记录满了，先导出，再清理一些练习。');a=newAttempt(item);archive.attempts.push(a);archive.active[item.id]=a.id;save()}return a},
 event(item,attempt,type,data={}){
  const next=appendEvent(attempt,item,type,data,validator);
  const previous=archive.attempts;archive.attempts=previous.map(a=>a?.id===attempt.id?next:a);
  if(archive.attempts.reduce((n,a)=>n+(a?.events?.length??0),0)>LIMITS.totalEvents||new TextEncoder().encode(JSON.stringify(archive)).length>LIMITS.bytes){archive.attempts=previous;throw new Error('记录已满，先导出再继续。')}
  save();return next;
 },
 restart(item){showDialog('从头来过',[el('p',{},'这次的命令和笔记会留在记录里。')],[{label:'从头来过',primary:true,run:close=>{if(archive.attempts.length>=LIMITS.attempts){notify('记录满了，先导出再清理。');return}const a=newAttempt(item);archive.attempts.push(a);archive.active[item.id]=a.id;save();close();render()}}])},
 replace(next){
  try{if(locked||localStorage.getItem(storageKey)!==lastSaved){locked=true;replacementNotice(archiveChanged);return false}}
  catch{replacementNotice(replacementFailed);return false}
  const saved=save(typeof next==='function'?next():next);if(!saved)return false;
  archive=saved;archiveErrors.clear();pendingArchive=false;return true;
 },
 export(){download('kube-atlas.json',JSON.stringify({...archive,exportedAt:new Date().toISOString()},null,2))},
 async validate(raw){const ready=await prepareArchive(raw);validator=ready.validator??validator;return validateArchive(raw,catalog,validator,await ctx.observations())}
};
let noticeTimer;
function notify(text){const n=document.querySelector('#notice');n.textContent=text;n.hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>n.hidden=true,6500)}
function replacementNotice(text){
 const dialog=[...document.querySelectorAll('dialog[open]')].at(-1);if(!dialog){notify(text);return}
 let notice=dialog.querySelector('[data-archive-message]');if(!notice){notice=el('p',{class:'bad',role:'status','data-archive-message':true});dialog.insertBefore(notice,dialog.lastElementChild)}notice.textContent=text;
}
function storageNotice(text){const n=document.querySelector('#storage-warning');n.replaceChildren(el('span',{},text),link('打开记录','#/records'),...(recoveryRaw!==null?[button('下载损坏档原文',()=>download('kube-atlas-damaged.txt',recoveryRaw,'text/plain;charset=utf-8'))]:[]));n.hidden=false}
function save(candidate){
 const replacing=candidate!==undefined,target=replacing?candidate:archive;
 if(!replacing&&(pendingArchive||validating))return false;
 if(locked){if(replacing)replacementNotice(archiveChanged);return false}
 try{const saved={...target,exportedAt:new Date().toISOString()},raw=JSON.stringify(saved);if(new TextEncoder().encode(raw).length>LIMITS.bytes)throw new Error();if(localStorage.getItem(storageKey)!==lastSaved){locked=true;storageNotice(archiveChanged);if(replacing)replacementNotice(archiveChanged);return false}localStorage.setItem(storageKey,raw);lastSaved=raw;if(replacing)return saved;archive.exportedAt=saved.exportedAt;return true}
 catch{if(replacing)replacementNotice(replacementFailed);else storageNotice('记录暂存在当前页面。离开前先导出。');return false}
}
function recoverArchive(raw){
 recoveryRaw=raw;archive=emptyArchive();locked=false;pendingArchive=!location.hash||location.hash==='#/';archiveErrors.clear();
 const backupKey=`${storageKey}:damaged:${randomId()}`;
 let backed=false;
 try{localStorage.setItem(backupKey,raw);backed=true}catch{}
 lastSaved=raw;
 const n=document.querySelector('#storage-warning');n.replaceChildren(el('span',{},backed?'旧档无法读取，原文已另存为损坏档备份。本轮从空记录开始，正常保存与导出。':'旧档无法读取，备份也没能写入浏览器。本轮先在页面内练习，请分别下载旧档与本轮记录。'),button('下载损坏档原文',()=>download('kube-atlas-damaged.txt',raw,'text/plain;charset=utf-8')));n.hidden=false;
 if(!backed)locked=true;
}
async function render(){
 const token=++serial;cleanup();cleanup=()=>{};const route=location.hash||'#/';
 const parts=route.replace(/^#\//,'').split('/');
 document.querySelectorAll('nav a').forEach(a=>{if(a.hash===`#/${parts[0]}`||parts[0]==='learn'&&a.hash==='#/courses'||parts[0]==='case'&&a.hash==='#/cases')a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
 main.replaceChildren(el('p',{class:'loading',role:'status'},'正在翻到这一页……'));
 try{
 if(parts[0]==='records'||['case','learn'].includes(parts[0])&&parts[1])await ensureArchive(parts[0]==='records'?null:parts[1]);
 if(token!==serial)return;
 if(!pendingArchive){archive.lastRoute=route;save()}
 let view;
 if(!parts[0])view=await home(ctx);
 else if(parts[0]==='courses'||parts[0]==='learn'&&!parts[1])view=courses(ctx);
 else if(parts[0]==='cases'||parts[0]==='case'&&!parts[1])view=cases(ctx);
 else if(parts[0]==='labs')view=await labs(ctx,parts[1],parts[2]);
 else if(parts[0]==='records')view=await (await import('./ui/records.js')).records(ctx,parts[1]);
 else if(['case','learn'].includes(parts[0])&&catalog.has(parts[1])){
 const item=await loadItem(parts[1]);if((item.group==='incidents')!==(parts[0]==='case'))throw new Error('这篇内容的链接变了，请从目录重新打开。');
 view=await (await import(item.group==='incidents'?'./ui/case.js':item.sections?'./ui/article.js':'./ui/lesson.js')).mount(ctx,item,Number(parts[2])||0);
 }else if(parts[0]==='learn'&&outline.some(p=>p.lessons.some(x=>x.id===parts[1])))view=(await import('./ui/course.js')).unwritten(ctx,parts[1]);
 else view={node:el('section',{class:'reading'},el('h1',{},'这页没有找到'),el('p',{},'可以从目录再找找。'),link('打开课程','#/courses'))};
 if(token!==serial){view.destroy?.();return}main.replaceChildren(view.node??view);cleanup=view.destroy??(()=>{});document.title=`${main.querySelector('h1')?.textContent??'Kube Atlas'} · Kube Atlas`;window.scrollTo(0,0);
 view.ready?.();
 }catch(error){if(token!==serial)return;main.replaceChildren(el('section',{class:'reading'},el('h1',{},'这页没能打开'),el('p',{},error.message),button('重试',render,'primary')))}
}
async function search(){try{await (await import('./ui/find.js')).openFind(ctx)}catch(e){notify(e.message)}}
document.querySelector('.skip-link').onclick=e=>{e.preventDefault();main.focus();main.scrollIntoView({block:'start'})};
document.querySelector('#search-open').onclick=search;
document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key==='k'){e.preventDefault();search()}});
document.querySelector('#privacy-open').onclick=()=>showDialog('记录放在哪里',[el('p',{},'练习记录只保存在这个浏览器、这个站点路径里。站点没有账号，也不上传命令、判断或笔记。'),el('p',{},'换浏览器或站点前导出 JSON。导入时先预检，再合并或替换；清理只影响当前路径。外观偏好单独保存。')]);
function readStoredArchive(raw){
 if(new TextEncoder().encode(raw).length>LIMITS.bytes)throw new Error('档案超出 2 MiB 上限。');
 const doc=JSON.parse(raw);
 if(!doc||doc.format!==FORMAT||doc.version!==VERSION||!Array.isArray(doc.attempts))throw new Error('档案格式或版本不兼容。');
 validateArchive(JSON.stringify({...doc,attempts:[],active:{}}),catalog);
 if(!doc.active||Array.isArray(doc.active)||typeof doc.active!=='object'||Object.keys(doc.active).length>catalog.size||doc.attempts.length>LIMITS.attempts)throw new Error('档案结构或尝试数量超限。');
 return doc;
}
function ensureArchive(itemId){
 const run=async()=>{
 validating++;
 try{
 if(pendingArchive){const raw=localStorage.getItem(storageKey);if(raw!==lastSaved){lastSaved=raw;archive=raw?readStoredArchive(raw):emptyArchive();archiveErrors.clear()}}
 const attempts=archive.attempts.filter(a=>!itemId||a?.itemId===itemId);
 for(const a of attempts){
 if(a&&typeof a==='object'&&preparedAttempts.has(a)||archiveErrors.has(a))continue;
 try{
 const raw=JSON.stringify({...archive,attempts:[a],active:{}}),ready=await prepareArchive(raw);
 validator=ready.validator??validator;validateArchive(raw,catalog,validator);
 if(archive.attempts.filter(b=>b?.id===a.id).length!==1)throw new Error('档案含重复尝试 ID。');
 preparedAttempts.add(a);
 }catch(error){archiveErrors.set(a,error)}
 }
 pendingArchive=false;
 }catch(error){recoverArchive(lastSaved)}finally{validating--}
 };
 validationQueue=validationQueue.then(run,run);return validationQueue;
}
window.addEventListener('storage',e=>{
 if(e.key!==storageKey||e.newValue===lastSaved)return;
 if(pendingArchive){try{archive=e.newValue?readStoredArchive(e.newValue):emptyArchive();lastSaved=e.newValue;archiveErrors.clear()}catch{recoverArchive(e.newValue)}return}
 locked=true;storageNotice('另一个标签页更新了记录，先导出这页再刷新。');
});
try{
 await loadIndex();
 try{lastSaved=localStorage.getItem(storageKey);if(lastSaved){archive=readStoredArchive(lastSaved);pendingArchive=true}}catch(error){recoverArchive(lastSaved)}
 const backups=[];try{for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(key.startsWith(storageKey+':damaged:'))backups.push(key)}}catch{}
 if(backups.length&&!recoveryRaw){const warning=document.querySelector('#storage-warning');warning.replaceChildren(el('span',{},'此前无法读取的旧档原文仍保存在浏览器中。'),...backups.map((key,i)=>button(`下载损坏档 ${i+1}`,()=>download('kube-atlas-damaged.txt',localStorage.getItem(key),'text/plain;charset=utf-8'))));warning.hidden=false}
 window.addEventListener('hashchange',render);await render();
}catch(error){main.replaceChildren(el('section',{class:'reading'},el('h1',{},'目录没能载入'),el('p',{},error.message),button('重新打开',()=>location.reload(),'primary')))}
