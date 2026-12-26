#!/usr/bin/env python3
"""Stored archives load by item while home visits preserve every stored byte."""
import argparse,json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import server,CHROME,item

KEY='kube-atlas:v1:/'
def stored(page): return page.evaluate('(key)=>localStorage.getItem(key)',KEY)
def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);out=ap.parse_args().artifacts;out.mkdir(parents=True,exist_ok=True)
 errors=[];checks=[]
 with server()as origin,sync_playwright()as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True)
  context=browser.new_context();page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
  for identifier in ['service-selector','priority-chain','pending-fit']:
   page.goto(origin+'/#/case/'+identifier);page.wait_for_selector('#command-input');page.locator('#command-input').fill(item(identifier)['probes'][0]['command']);page.locator('#command-input').press('Enter')
  raw=stored(page);source=json.loads(raw);context.close()
  fresh=browser.new_context();pg=fresh.new_page();pg.goto(origin+'/');pg.wait_for_selector('.home-open');assert stored(pg)is None;pg.locator('#theme-toggle').click();assert stored(pg)is None;fresh.close();checks.append('fresh home stays read-only')
  def home(value=raw):
   ctx=browser.new_context();pg=ctx.new_page();pg.on('pageerror',lambda e:errors.append(str(e)));pg.goto(origin+'/');pg.wait_for_selector('.home-open');pg.evaluate('([key,value])=>localStorage.setItem(key,value)',[KEY,value]);requests=[];pg.on('request',lambda r:requests.append(r.url));pg.reload();pg.wait_for_selector('.home-open');return ctx,pg,requests
  ctx,pg,requests=home();assert stored(pg)==raw
  assert [u for u in requests if '/sim/cases/'in u]==[origin+'/sim/cases/service-selector.js?v=5'],requests
  pg.locator('#theme-toggle').click();assert stored(pg)==raw;pg.close();pg=ctx.new_page();pg.goto(origin+'/');pg.wait_for_selector('.home-open');assert stored(pg)==raw
  checks+=['home requests one scenario','home theme toggle preserves bytes','home close and reopen preserves bytes'];ctx.close()
  for bad in ['{broken',json.dumps({**source,'version':999})]:
   ctx,pg,_=home(bad);assert stored(pg)==bad;assert pg.locator('#storage-warning').is_visible();assert pg.get_by_role('button',name='下载损坏档原文').is_visible();ctx.close()
  checks.append('bad JSON and version protected immediately on home')
  ctx,pg,requests=home();pg.evaluate("location.hash='#/case/priority-chain';setTimeout(()=>location.hash='#/case/pending-fit',0)");pg.wait_for_selector('#command-input');pg.wait_for_function('(title)=>document.querySelector("#command-input")&&document.querySelector("h1").textContent===title',arg=item('pending-fit')['title'])
  current=json.loads(stored(pg));assert current['attempts']==source['attempts']
  checks.append('rapid route changes preserve all events');ctx.close()
  ctx,pg,requests=home();other=ctx.new_page();other.goto(origin+'/#/case/priority-chain');other.wait_for_selector('#command-input');assert not any('/sim/cases/pending-fit'in u for u in requests)
  other.locator('#command-input').fill('kubectl get pods -n metrics');other.locator('#command-input').press('Enter');after=stored(other);pg.wait_for_function('(args)=>localStorage.getItem(args[0])===args[1]',arg=[KEY,after]);assert stored(pg)==after
  pg.locator('#theme-toggle').click();assert stored(pg)==after;pg.goto(origin+'/#/case/priority-chain');pg.wait_for_selector('#command-input');again=json.loads(stored(pg));before=json.loads(raw)
  for a in before['attempts']:
   b=next(b for b in again['attempts']if b['id']==a['id']);assert b['events'][:len(a['events'])]==a['events'];assert len(b['events'])==len(a['events'])+(a['itemId']=='priority-chain')
  checks.append('home tab receives a practicing tab without overwriting its event');ctx.close()
  broken=json.loads(raw);bad=broken['attempts'][1];bad['events'][0]['seq']=42;bad_raw=json.dumps(broken,ensure_ascii=False)
  ctx,pg,requests=home(bad_raw);pg.goto(origin+'/#/case/service-selector');pg.wait_for_selector('#command-input');assert not any('/sim/cases/priority-chain'in u for u in requests)
  pg.locator('#command-input').fill('kubectl get endpoints -n atlas-lab');pg.locator('#command-input').press('Enter');assert json.loads(stored(pg))['attempts'][1]==bad
  pg.goto(origin+'/#/records');pg.wait_for_selector('.record-item');assert pg.get_by_text('这次记录没能读取',exact=True).count()==1;assert pg.get_by_role('button',name='导出这次记录').count()==1
  assert json.loads(stored(pg))['attempts'][1]==bad;checks.append('one broken attempt remains exportable while another continues');ctx.close();browser.close()
 assert not errors,errors
 (out/'summary.json').write_text(json.dumps({'status':'pass','checks':checks,'errors':errors},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
