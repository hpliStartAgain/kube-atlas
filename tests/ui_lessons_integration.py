#!/usr/bin/env python3
"""Exercise lessons still on their revision 1 text, two widths and two appearances. Articles: ui_course.py."""
import argparse,json,re,subprocess,traceback
from pathlib import Path
from playwright.sync_api import sync_playwright
from urllib.parse import urlsplit
from ui_night_chart import server,CHROME,item,lesson_ids
ROOT=Path(__file__).resolve().parent.parent

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);ap.add_argument('--ids');args=ap.parse_args();out=args.artifacts;out.mkdir(parents=True,exist_ok=True)
 lessons=[{'id':i}for i in lesson_ids(rewritten=False)];rows=[];glyphs={};all_errors=[]
 if args.ids:lessons=[i for i in lessons if i['id'] in args.ids.split(',')]
 with server() as origin,sync_playwright() as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True)
  for width in [1440,390]:
   for theme in ['dark','light']:
    context=browser.new_context(viewport={'width':width,'height':900 if width==1440 else 844},reduced_motion='reduce');page=context.new_page();errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)));page.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
    for entry in lessons:
     identifier=entry['id'];data=item(identifier);row={'id':identifier,'width':width,'theme':theme};start=len(errors)
     try:
      page.goto(origin+'/#/learn/'+identifier);page.wait_for_selector('.fig[data-ready=true]',timeout=12000)
      if page.locator('html').get_attribute('data-theme')!=theme:page.locator('#theme-toggle').click()
      page.evaluate('document.fonts.ready');page.screenshot(path=str(out/f'{identifier}-{width}-{theme}-open.png'))
      assert page.locator('.run-inline,.terminal-bar').count()==0
      labels=page.locator('.toc-link').all_text_contents()[:len(data['steps'])]
      assert labels==[re.split('[，。？：]',step['title'])[0]for step in data['steps']],labels
      # This pass only scrolls. Plain steps are readable immediately and record on arrival;
      # an unanswered prediction neither reveals itself nor blocks the later prose.
      for i,step in enumerate(data['steps']):
       section=page.locator(f'#step-{i}')
       assert section.locator('.terminal-command').is_visible()
       assert section.locator('.terminal-output').is_visible()==('predict'not in step)
       assert section.locator('.step-explanation').is_visible()==('predict'not in step)
      while page.locator('#quiz').bounding_box()['y']>page.viewport_size['height']*.8:
       page.evaluate('window.scrollBy(0,innerHeight*.6)');page.wait_for_timeout(35)
      key='kube-atlas:v1:/';plain=[i for i,step in enumerate(data['steps'])if'predict'not in step]
      page.wait_for_function("([key,id,plain])=>{const a=JSON.parse(localStorage.getItem(key)).attempts.find(a=>a.itemId===id);return plain.every(i=>a.events.some(e=>e.type==='execute'&&e.data.index===i))}",arg=[key,identifier,plain])
      saved=page.evaluate('key=>JSON.parse(localStorage.getItem(key))',key);attempt=next(a for a in saved['attempts']if a['itemId']==identifier)
      assert sorted(e['data']['index']for e in attempt['events']if e['type']=='execute')==plain
      assert all(e['type']=='execute'for e in attempt['events'])
      assert not page.locator('#notice').is_visible()
      row['scroll_only']='all plain output and prose readable; predictions left unanswered'
      page.locator('.fig').scroll_into_view_if_needed()
      before=page.locator('.fig').inner_text()
      hot=page.locator('.fig svg [role=button]');buttons=page.locator('.fig button:not([disabled])');ranges=page.locator('.fig input[type=range]');selects=page.locator('.fig select')
      if hot.count():hot.first.click(force=True)
      if buttons.count():buttons.first.click()
      elif ranges.count():ranges.first.evaluate("e=>{e.value=e.max;e.dispatchEvent(new Event('input',{bubbles:true}))}")
      elif selects.count():selects.first.select_option(index=1)
      elif not hot.count():raise AssertionError('figure has no operable control')
      row['figure_operated']=True
      if width==1440 and theme=='dark':
       chars=page.evaluate('''()=>{const out={};const walker=document.createTreeWalker(document.querySelector('main'),NodeFilter.SHOW_TEXT);for(let n; n=walker.nextNode();){if(!n.textContent.trim()||!n.parentElement.getClientRects().length)continue;const f=getComputedStyle(n.parentElement).fontFamily;if(!out[f])out[f]='';out[f]+=n.textContent}return out}''')
       for f,text in chars.items():glyphs.setdefault(f,set()).update(text)
      for i,step in enumerate(data['steps']):
       section=page.locator(f'#step-{i}');
       if 'predict'in step:
        wrong=(step['predict']['answer']+1)%len(step['predict']['choices']);section.locator('.choice').nth(wrong).click()
        assert section.locator('.terminal-output').is_visible()
        assert section.locator('.step-explanation').is_visible()
        assert section.locator('.answer-feedback p').all_text_contents()==re.split(r'\n\s*\n',step['predict']['reason'])
        section.locator('.choice').nth(step['predict']['answer']).click()
       assert section.locator('.terminal-output').is_visible()
       for d in section.locator('details').all():
        assert not d.evaluate('e=>e.open');d.locator('summary').click();assert d.evaluate('e=>e.open');d.locator('summary').click()
      page.locator('#quiz .choice').nth(data['quiz']['answer']).click();assert '读完了'in page.locator('.completion').inner_text()
      for d in page.locator('#deep details').all():assert not d.evaluate('e=>e.open')
      page.get_by_role('button',name='复现',exact=True).click();assert page.locator('#reproduce').is_visible()
      assert page.locator('#reproduce pre').evaluate('e=>getComputedStyle(e).whiteSpace==="pre-wrap"||e.scrollWidth<=e.clientWidth||["auto","scroll"].includes(getComputedStyle(e).overflowX)')
      middle=len(data['steps'])//2;page.locator(f'#step-{middle}').evaluate('e=>e.scrollIntoView({block:"start"})');page.screenshot(path=str(out/f'{identifier}-{width}-{theme}-body.png'))
      assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
      assert page.locator('.figure-error').count()==0
      assert len(errors)==start,errors[start:]
      row['status']='pass'
     except Exception as error:row.update(status='fail',error=traceback.format_exc());page.screenshot(path=str(out/f'{identifier}-{width}-{theme}-failure.png'))
     rows.append(row);(out/'summary.json').write_text(json.dumps({'rows':rows,'errors':errors},ensure_ascii=False,indent=2));print(identifier,width,theme,row['status'],flush=True)
    context.close()
  # A lesson that opens with a prediction and continues with a plain step, while one is left.
  # Prefer one with its own model, whose saved observations must survive as well.
  samples=[i['id']for i in lessons if'predict'in item(i['id'])['steps'][0]and'predict'not in item(i['id'])['steps'][2]];sample=min(samples,key=lambda i:'contrast'in item(i),default=None)
  if sample:
   # Import an original version-1 ordered partial lesson, then continue without guessing.
   context=browser.new_context(viewport={'width':390,'height':844});page=context.new_page()
   legacy=json.loads(subprocess.check_output(['node','--input-type=module','-e',"import fs from 'node:fs';import {newAttempt,appendEvent,emptyArchive} from './web/state.js';const i=JSON.parse(fs.readFileSync(`web/data/items/${process.argv[1]}.json`));let a=newAttempt(i);if(i.steps[0].predict)a=appendEvent(a,i,'predict',{index:0,choice:i.steps[0].predict.answer});a=appendEvent(a,i,'execute',{index:0});if(!i.contrast)a=appendEvent(a,i,'model',{values:{},text:'旧图中的一次观察'},()=>true);a.notes='旧档续读';console.log(JSON.stringify({...emptyArchive(),attempts:[a],active:{[i.id]:a.id},lastRoute:'#/learn/'+i.id}));",sample],cwd=ROOT,text=True))
   fixture=out/'legacy-lesson.json';fixture.write_text(json.dumps(legacy,ensure_ascii=False))
   page.goto(origin+'/#/records');page.wait_for_selector('.records');page.locator('input[type=file]').set_input_files(fixture);page.get_by_role('button',name='合并记录',exact=True).click();page.wait_for_selector('dialog',state='detached')
   page.get_by_role('button',name='接着做',exact=True).click();page.wait_for_selector('.fig[data-ready=true]');assert page.get_by_label('这节课的笔记').input_value()=='旧档续读'
   assert page.locator('#step-0 .terminal-output').is_visible()
   page.locator('#step-2').scroll_into_view_if_needed()
   page.wait_for_function("()=>JSON.parse(localStorage.getItem('kube-atlas:v1:/')).attempts[0].events.some(e=>e.type==='execute'&&e.data.index===2)")
   page.reload();page.wait_for_selector('.fig[data-ready=true]');assert page.locator('#step-0 .terminal-output').is_visible()
   page.get_by_role('button',name='课后题',exact=True).click();page.locator('#quiz .choice').nth(item(sample)['quiz']['answer']).click();assert page.locator('.completion').inner_text()==''
   for i in range(1,len(item(sample)['steps'])):page.locator(f'#step-{i}').scroll_into_view_if_needed();page.wait_for_timeout(45)
   page.wait_for_function("()=>document.querySelector('.completion').textContent.includes('读完了')")
   page.reload();page.wait_for_selector('.completion');assert '读完了'in page.locator('.completion').inner_text()
   page.screenshot(path=str(out/'legacy-complete-reloaded.png'))
   context.close()
   # A fresh lesson may show results directly. Only execute is written for that action.
   context=browser.new_context(viewport={'width':390,'height':844});page=context.new_page();page.goto(origin+'/#/learn/'+sample);page.wait_for_selector('.fig[data-ready=true]')
   page.locator('#step-0 .read-result').click();assert page.locator('#step-0 .terminal-output').is_visible();assert page.locator('#step-0 .step-explanation').is_visible();assert page.locator('#step-0 .answer-feedback').inner_text()==''
   events=page.evaluate("JSON.parse(localStorage.getItem('kube-atlas:v1:/')).attempts[0].events")
   assert any(e['type']=='execute'and e['data']['index']==0 for e in events)
   assert not any(e['type']=='predict'for e in events)
   page.reload();page.wait_for_selector('.fig[data-ready=true]');assert page.locator('#step-0 .terminal-output').is_visible();assert not page.locator('#step-0 .read-result').is_visible()
   page.screenshot(path=str(out/'direct-result-reloaded.png'));context.close()
  # Refreshed auxiliary pages and fresh compressed landing transfer.
  context=browser.new_context(viewport={'width':390,'height':844});page=context.new_page();responses=[];page.on('response',lambda r:responses.append(r));page.goto(origin+'/');page.wait_for_selector('.ocean-chart');page.evaluate('document.fonts.ready');page.wait_for_load_state('networkidle');transfer=sum(int(r.headers.get('content-length',0)) for r in responses);assert transfer<350*1024,transfer
  for name,route in [('labs','#/labs'),('measured','#/labs/linux-pid-proc'),('records','#/records'),('404','#/missing')]:
   page.goto(origin+'/'+route);page.wait_for_selector('main h1');assert page.evaluate('document.documentElement.scrollWidth<=innerWidth');page.screenshot(path=str(out/f'{name}-new-data.png'))
  page.get_by_role('button',name='搜索',exact=True).click();page.get_by_role('searchbox').fill(item('ingress-tls')['title']);page.wait_for_selector('.search-result');assert page.locator('.search-result').first.get_attribute('href')=='#/learn/ingress-tls';page.screenshot(path=str(out/'search-new-data.png'));context.close();browser.close()
 (out/'glyphs.json').write_text(json.dumps({k:''.join(sorted(v))for k,v in glyphs.items()},ensure_ascii=False,indent=2))
 result={'status':'pass'if all(r['status']=='pass'for r in rows)else'fail','lessons':len(lessons),'journeys':len(rows),'gzip_bytes':transfer,'reading_checks':['scroll only all lessons','version 1 ordered archive import','refresh partial and completed','early quiz stays incomplete','direct result writes execute only'],'rows':rows};(out/'summary.json').write_text(json.dumps(result,ensure_ascii=False,indent=2));print('RESULT',result['status'],transfer)
 if result['status']!='pass':raise SystemExit(1)
if __name__=='__main__':main()
