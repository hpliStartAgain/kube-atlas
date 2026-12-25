#!/usr/bin/env python3
"""Four complete case journeys and visual review captures at 1440 and 390."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import server,CHROME,item

ROOT=Path(__file__).resolve().parent.parent

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--artifacts',type=Path,required=True);args=parser.parse_args();args.artifacts.mkdir(parents=True,exist_ok=True)
 report=[]
 with server() as origin,sync_playwright() as p:
  browser=p.chromium.launch(headless=True,executable_path=CHROME)
  for width in [1440,390]:
   for identifier in ['service-selector','oom-restart','priority-chain','disk-pressure']:
    context=browser.new_context(viewport={'width':width,'height':900 if width==1440 else 844},reduced_motion='reduce')
    page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)));page.goto(origin+'/#/case/'+identifier);page.wait_for_selector('#command-input');data=item(identifier)
    try:
     def execute(line,action=False):
      input=page.locator('#command-input');input.fill(line);input.press('Enter');assert not page.locator('#notice').is_visible(),page.locator('#notice').inner_text()
      if action:
       result=page.evaluate("async()=>{const {ctx}=await import('./app.js?v=4');const id=location.hash.split('/').at(-1),a=ctx.archive.attempts.find(a=>a.id===ctx.archive.active[id]);return ctx.replay(a).observations.at(-1)}");assert result['code']==0,{'line':line,'result':result}
     for probe in data['probes']:
      execute(probe['command'])
     page.locator('.pin').first.click()
     page.evaluate('scrollTo(0,0)');page.screenshot(path=str(args.artifacts/f'{identifier}-{width}-fault.png'))
     fixed=next(f for f in data['fixes'] if f['correct'])['command']
     if identifier=='priority-chain':
      fixed='kubectl scale deployment ingester -n tenant-b --replicas=0\nclusterctl scale metrics --nodes=2'
     for line in fixed.splitlines():
      if line.strip() and not line.lstrip().startswith('#'):execute(line,action=True)
     # A user may issue another supported form when the course command is a contextual note.
     for probe in data['probes']:
      if probe['id'] in data['verify']:execute(probe.get('afterCommand',probe['command']))
     page.locator('#conclusion').fill(data['debrief']['cause'][:2000]);page.locator('#resolve').click()
     if not page.locator('.case-debrief').is_visible():
      page.screenshot(path=str(args.artifacts/f'{identifier}-{width}-blocked.png'));(args.artifacts/f'{identifier}-{width}-blocked.txt').write_text(page.locator('.log').inner_text())
     assert page.locator('.case-debrief').is_visible(),page.locator('.judgment-message').inner_text()
     assert page.locator('#resolve').inner_text()=='看复盘'
     assert page.locator('.tide [data-health=ok]').count()>0
     page.evaluate('scrollTo(0,0)');page.screenshot(path=str(args.artifacts/f'{identifier}-{width}-resolved.png'))
     page.locator('.map').scroll_into_view_if_needed();page.screenshot(path=str(args.artifacts/f'{identifier}-{width}-map.png'))
     page.locator('.case-debrief').scroll_into_view_if_needed();page.screenshot(path=str(args.artifacts/f'{identifier}-{width}-debrief.png'))
     assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
     assert not errors,errors
     report.append({'case':identifier,'width':width,'status':'pass'});print(identifier,width,'pass',flush=True)
    except Exception as error:
     report.append({'case':identifier,'width':width,'status':'blocked','error':str(error)})
     print(identifier,width,'blocked:',str(error),flush=True)
    finally:
     context.close()
     (args.artifacts/'summary.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
  browser.close()
 (args.artifacts/'summary.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
 if any(row['status']!='pass' for row in report):raise SystemExit(1)
if __name__=='__main__':main()
