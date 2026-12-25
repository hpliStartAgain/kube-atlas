#!/usr/bin/env python3
"""Case tools, measured-reading pages, grouped records and review disclosures."""
import argparse,json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import ROOT,CHROME,server,item,service,no_overflow

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);out=ap.parse_args().artifacts;out.mkdir(parents=True,exist_ok=True)
 results=[];errors=[]
 with server()as origin,sync_playwright()as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True)
  page=browser.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
  cases=[i['id']for i in json.loads((ROOT/'web/data/index.json').read_text())if i['group']=='incidents']
  for identifier in cases:
   page.goto(origin+'/#/case/'+identifier);page.wait_for_selector('#command-input')
   info=page.evaluate("async()=>{const {ctx}=await import('./app.js?v=4');const {prepareSimulation}=await import('./data.js?v=4');const i=await ctx.loadItem(location.hash.split('/').at(-1));const {engine,scenario}=await prepareSimulation(i);const a=ctx.archive.attempts.find(a=>a.id===ctx.archive.active[i.id]);const s=ctx.replay(a);return {ns:scenario.config.namespace,tools:engine.tools(s.world,scenario).filter(t=>t.featured),events:a.events.length}}")
   words=page.locator('.completion-word');assert words.nth(0).inner_text()=='kubectl get pods -n '+info['ns'];assert words.nth(1).inner_text()=='kubectl get events -n '+info['ns'];assert words.last.inner_text()=='能用的命令'
   for tool in info['tools']:
    page.locator('#command-input').fill('');page.locator('.comp').get_by_role('button',name=tool['name'],exact=True).click();assert page.locator('#command-input').input_value()==tool['usage']
   assert page.locator('.entry').count()==0
   page.locator('#command-input').fill('');page.get_by_role('button',name='能用的命令',exact=True).click();assert page.locator('.cmd').last.text_content()=='help'
  results.append('17 case tool palettes insert usage without executing; help executes')
  page.close()
  for width,theme in [(1440,'dark'),(1440,'light'),(390,'dark'),(390,'light')]:
   ctx=browser.new_context(viewport={'width':width,'height':900 if width==1440 else 844},reduced_motion='reduce');ctx.add_init_script("localStorage.setItem('kube-atlas:appearance:v1:/',"+json.dumps(theme)+")")
   page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));prefix=f'{width}-{theme}'
   def shot(name):no_overflow(page);page.screenshot(path=str(out/f'{prefix}-{name}.png'))
   page.goto(origin+'/#/labs');page.wait_for_selector('.lab-readings');assert page.locator('.lab-date').count()==1;assert page.locator('.lab-overview').count()==15;shot('labs')
   page.get_by_role('heading',name='同样计算 2 秒，CPU 时间去了哪里',exact=True).evaluate('(e)=>e.scrollIntoView({block:"start"})');shot('cpu-readings')
   page.get_by_role('heading',name='Kubernetes：沿着请求找读数',exact=True).evaluate('(e)=>e.scrollIntoView({block:"start"})');shot('kubernetes-readings')
   page.goto(origin+'/#/case/service-selector');page.wait_for_selector('#command-input');page.locator('#resolve').click()
   health=page.evaluate("async()=>{const {ctx}=await import('./app.js?v=4');const {prepareSimulation}=await import('./data.js?v=4');const i=await ctx.loadItem('service-selector'),{engine,scenario}=await prepareSimulation(i);return engine.health(ctx.replay(ctx.archive.attempts.at(-1)).world,scenario)}")
   assert health['text']in page.locator('.judgment-message').inner_text();assert health['text']==page.locator('.case-state').inner_text();shot('case-status')
   for _ in range(13):page.locator('#command-input').fill('kubectl get pods -n atlas-lab');page.locator('#command-input').press('Enter')
   service(page,origin+'/');page.locator('.case-debrief').scroll_into_view_if_needed();assert page.locator('.case-debrief details').first.get_attribute('open')is None;assert page.locator('.case-debrief details').first.locator('summary').inner_text().startswith('展开全部');shot('debrief')
   page.get_by_role('button',name='从头来过',exact=True).click();shot('restart');page.locator('dialog').get_by_role('button',name='从头来过',exact=True).click();page.wait_for_selector('#command-input')
   page.goto(origin+'/#/learn/pid-proc');page.wait_for_selector('.lesson-content');page.goto(origin+'/#/records');page.wait_for_selector('.record-item');assert page.locator('.record-item').count()==2;assert page.locator('.record-group').count()==2;assert page.locator('.record-item details').count()==1;shot('records')
   page.get_by_role('button',name='清理记录',exact=True).click();assert page.get_by_role('button',name='清理全部记录').get_attribute('class')=='danger';shot('clear');page.locator('dialog').get_by_role('button',name='关闭',exact=True).click()
   page.locator('#search-open').click();page.get_by_role('searchbox').fill('selector');page.wait_for_selector('.search-result');shot('search');page.keyboard.press('Escape')
   results.append(f'{width}/{theme}: readings, records, recovery context, compact history, dialogs, search');ctx.close()
  ctx=browser.new_context();page=ctx.new_page();source=(ROOT/'web/sim/index.js').read_text().replace('export function tools(', 'function tools(');page.route('**/sim/index.js?v=4',lambda route:route.fulfill(status=200,content_type='text/javascript',body=source));page.goto(origin+'/#/case/service-selector');page.wait_for_selector('#command-input');assert page.locator('.completion-word').count()==5;ctx.close();results.append('tool export absent retains existing completion palette')
  browser.close()
 assert not errors,errors
 (out/'summary.json').write_text(json.dumps({'status':'pass','checks':results,'errors':errors},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
