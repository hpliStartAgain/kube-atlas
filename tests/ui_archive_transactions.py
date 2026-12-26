#!/usr/bin/env python3
"""Archive confirmation races preserve every event saved by another tab."""
import argparse,json
from datetime import datetime,timedelta,timezone
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import server,CHROME,item

MESSAGE='另一个标签页刚存了新记录，刷新后再来一次。'
NOW=(datetime.now(timezone.utc)-timedelta(minutes=1)).isoformat()
def attempt(identifier,line):
 return dict(id='a-'+identifier,itemId=identifier,revision=item(identifier)['revision'],createdAt=NOW,notes='保留这次笔记',events=[dict(seq=1,at=NOW,type='exec',data={'line':line})])
def archive(attempts):
 return dict(format='kube-atlas',version=1,exportedAt=NOW,attempts=attempts,active={a['itemId']:a['id']for a in attempts},lastRoute='#/')
SOURCE=archive([attempt('service-selector','kubectl get pods -n atlas-lab')])
INCOMING=archive([attempt('priority-chain','kubectl get pods -n metrics')])
MEMORY="""async()=>{const {ctx}=await import('./app.js?v=5');return JSON.stringify(ctx.archive)}"""

def stored(page,key):return page.evaluate('(key)=>localStorage.getItem(key)',key)
def seed(page,base,key,raw):
 page.goto(base);page.wait_for_selector('.home-open');page.evaluate('([key,raw])=>localStorage.setItem(key,raw)',[key,raw]);page.reload();page.wait_for_selector('.home-open')
def records(page):page.evaluate("location.hash='#/records'");page.wait_for_selector('.record-list')
def incoming(page):
 page.get_by_label('导入 JSON',exact=True).set_input_files({'name':'incoming.json','mimeType':'application/json','buffer':json.dumps(INCOMING).encode()});page.get_by_role('dialog',name='导入前看一眼').wait_for()
def confirm(page,operation):
 if operation=='clear':page.get_by_role('button',name='清理记录',exact=True).click()
 else:
  incoming(page)
  if operation=='replace':page.get_by_role('button',name='替换当前记录',exact=True).click();page.get_by_role('dialog',name='替换当前路径的记录').wait_for()
 page.evaluate('window.confirmations=[...document.querySelectorAll("dialog[open]")]')
def apply(page,operation):page.get_by_role('button',name={'merge':'合并记录','replace':'替换记录','clear':'清理全部记录'}[operation],exact=True).click()
def same_dialogs(page):assert page.evaluate('window.confirmations.length===document.querySelectorAll("dialog[open]").length&&window.confirmations.every((d,i)=>d===document.querySelectorAll("dialog[open]")[i])')
def close_dialogs(page):
 while page.locator('dialog[open]').count():page.locator('dialog[open]').last.get_by_role('button',name='关闭',exact=True).click()
 page.wait_for_selector('dialog',state='detached')
def remember_memory(page):
 page.evaluate("async()=>{const {ctx}=await import('./app.js?v=5');window.archiveBefore=ctx.archive}");return page.evaluate(MEMORY)
def same_memory(page,before):
 assert page.evaluate(MEMORY)==before
 assert page.evaluate("async()=>{const {ctx}=await import('./app.js?v=5');return ctx.archive===window.archiveBefore}")
def source_attempt(doc):return next(a for a in doc['attempts']if a['id']=='a-service-selector')

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--artifacts',type=Path,required=True);out=parser.parse_args().artifacts;out.mkdir(parents=True,exist_ok=True);rows=[];errors=[]
 with server()as origin,sync_playwright()as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True)
  for operation,muted,path in [('merge',False,'/'),('replace',False,'/'),('clear',False,'/'),('merge',True,'/'),('merge',False,'/kube-atlas/')]:
   context=browser.new_context(accept_downloads=True,viewport={'width':1440,'height':900});a=context.new_page();a.on('pageerror',lambda e:errors.append(str(e)));base=origin+path;key='kube-atlas:v1:'+path
   if muted:a.add_init_script("const add=window.addEventListener;window.addEventListener=function(type,...args){if(type!=='storage')return add.call(this,type,...args)}")
   seed(a,base,key,json.dumps(SOURCE));records(a);confirm(a,operation);memory=remember_memory(a)
   b=context.new_page();b.goto(base+'#/case/service-selector');b.wait_for_selector('#command-input');b.locator('#command-input').fill('kubectl get svc -n atlas-lab');b.locator('#command-input').press('Enter');b.wait_for_function('(key)=>JSON.parse(localStorage.getItem(key)).attempts[0].events.length===2',arg=key)
   before=stored(b,key);events=source_attempt(json.loads(before))['events'];assert len(events)==2
   if not muted:a.wait_for_function('!document.querySelector("#storage-warning").hidden')
   apply(a,operation);assert a.locator('[data-archive-message]').last.inner_text()==MESSAGE;same_dialogs(a);same_memory(a,memory)
   blocked=stored(a,key);assert blocked==before
   blocked_events=source_attempt(json.loads(blocked))['events'];assert blocked_events==events
   name=f'{operation}-'+('comparison'if muted else'storage-event')+('-subpath'if path!='/'else'')
   a.screenshot(path=str(out/(name+'.png')));close_dialogs(a)
   with a.expect_download()as download:a.get_by_role('button',name='导出 JSON',exact=True).click()
   exported=out/(name+'-local-export.json');download.value.save_as(exported);assert json.loads(exported.read_text())['attempts']==json.loads(memory)['attempts'];assert stored(a,key)==before
   a.reload();a.wait_for_selector('.record-list');incoming(a);apply(a,'merge');a.wait_for_selector('dialog',state='detached');merged=json.loads(stored(a,key));assert source_attempt(merged)['events']==events;assert next(x for x in merged['attempts']if x['id']=='a-priority-chain')==INCOMING['attempts'][0]
   (out/(name+'-saved-events.json')).write_text(json.dumps({'before':events,'after_blocked':blocked_events,'after_refresh_merge':source_attempt(merged)['events']},ensure_ascii=False,indent=2))
   if operation!='merge':
    confirm(a,operation);apply(a,operation);a.wait_for_selector('dialog',state='detached');final=json.loads(stored(a,key));assert final['attempts']==(INCOMING['attempts']if operation=='replace'else[])
   rows.append({'operation':operation,'storage_event':not muted,'path':path,'status':'pass','saved_events_preserved':events,'refresh_merge_attempts':len(merged['attempts'])});context.close()

  context=browser.new_context();page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)));base=origin+'/';key='kube-atlas:v1:/'
  seed(page,base,key,json.dumps(SOURCE));records(page);confirm(page,'merge');memory=remember_memory(page);later=json.loads(stored(page,key));later['attempts'][0]['events']=rows[0]['saved_events_preserved'];later_raw=json.dumps(later)
  page.evaluate('([key,later])=>{const get=Storage.prototype.getItem,set=Storage.prototype.setItem;let reads=0;Storage.prototype.getItem=function(k){if(k===key&&++reads===2)set.call(this,key,later);return get.call(this,k)}}',[key,later_raw])
  apply(page,'merge');same_dialogs(page);same_memory(page,memory);assert stored(page,key)==later_raw;assert source_attempt(json.loads(stored(page,key)))['events']==later['attempts'][0]['events'];assert page.locator('[data-archive-message]').last.inner_text()==MESSAGE
  rows.append({'operation':'merge','during':'between preflight and final save comparison','status':'pass','saved_events_preserved':later['attempts'][0]['events']});context.close()

  for operation in ['merge','replace','clear']:
   context=browser.new_context();page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)));base=origin+'/';key='kube-atlas:v1:/'
   seed(page,base,key,json.dumps(SOURCE));records(page);confirm(page,operation);memory=remember_memory(page);before=stored(page,key)
   page.evaluate('(key)=>{window.originalSet=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k===key)throw new DOMException("quota","QuotaExceededError");return window.originalSet.call(this,k,v)}}',key)
   apply(page,operation);assert '没能保存'in page.locator('[data-archive-message]').last.inner_text();same_memory(page,memory);same_dialogs(page);assert stored(page,key)==before
   page.evaluate('()=>{Storage.prototype.setItem=window.originalSet}');apply(page,operation);page.wait_for_selector('dialog',state='detached');saved=json.loads(stored(page,key));assert len(saved['attempts'])=={'merge':2,'replace':1,'clear':0}[operation]
   rows.append({'operation':operation,'write_failure':'quota','status':'pass','memory_unchanged':True,'storage_unchanged':True,'retry_attempts':len(saved['attempts'])});context.close()

  for operation in ['clear','replace']:
   context=browser.new_context();page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)));base=origin+'/';key='kube-atlas:v1:/'
   pending=archive([*SOURCE['attempts'],attempt('pending-fit','kubectl get pods -n batch')]);seed(page,base,key,json.dumps(pending));held=[]
   def hold(route):held.append(route);page.evaluate('window.pendingReadHeld=true')
   page.route('**/data/items/pending-fit.json?v=5',hold)
   with page.expect_request('**/data/items/pending-fit.json?v=5'):page.evaluate("location.hash='#/case/pending-fit'")
   page.wait_for_function('window.pendingReadHeld===true');assert held;page.wait_for_selector('.loading');candidate=archive([])if operation=='clear'else INCOMING
   assert page.evaluate("async(next)=>{const {ctx}=await import('./app.js?v=5');return ctx.replace(next)}",candidate)is True
   assert json.loads(stored(page,key))['attempts']==candidate['attempts'];held[0].continue_();page.wait_for_selector('#command-input');saved=json.loads(stored(page,key));assert not any(a['id']in {'a-service-selector','a-pending-fit'}for a in saved['attempts']);assert next(a for a in saved['attempts']if a['itemId']=='pending-fit')['events']==[]
   if operation=='replace':assert next(a for a in saved['attempts']if a['id']=='a-priority-chain')==INCOMING['attempts'][0]
   rows.append({'operation':operation,'during':'pending replay','status':'pass'});context.close()

  for operation in ['clear','replace']:
   context=browser.new_context();page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)));base=origin+'/';key='kube-atlas:v1:/'
   seed(page,base,key,'{broken');assert stored(page,key)=='{broken';candidate=archive([])if operation=='clear'else INCOMING
   assert page.evaluate("async(next)=>{const {ctx}=await import('./app.js?v=5');return ctx.replace(next)}",candidate)is True
   assert json.loads(stored(page,key))['attempts']==candidate['attempts'];assert page.evaluate('(key)=>Object.keys(localStorage).some(k=>k.startsWith(key+":damaged:")&&localStorage.getItem(k)==="{broken")',key)
   rows.append({'operation':operation,'during':'damaged archive protection','status':'pass'});context.close()
  browser.close()
 assert not errors,errors
 (out/'summary.json').write_text(json.dumps({'status':'pass','rows':rows,'errors':errors},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
