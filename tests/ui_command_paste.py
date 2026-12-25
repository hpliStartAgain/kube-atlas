#!/usr/bin/env python3
"""Pasted multi-line investigation and repair preserve one exec per shell command."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import server,CHROME,item

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--artifacts',type=Path,required=True);args=parser.parse_args();args.artifacts.mkdir(parents=True,exist_ok=True)
 data=item('oom-restart');config=next(p for p in data['probes'] if 'WORKER_CONCURRENCY' in p['command'])['command'];fix=next(f['command'] for f in data['fixes'] if f['correct'])
 with server() as origin,sync_playwright() as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True);page=browser.new_page(viewport={'width':1440,'height':900});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  page.goto(origin+'/#/case/oom-restart');page.wait_for_selector('textarea#command-input')
  def saved():return page.evaluate("JSON.parse(localStorage.getItem('kube-atlas:v1:/')).attempts.find(a=>a.itemId==='oom-restart').events.filter(e=>e.type==='exec').map(e=>e.data.line)")
  for count,script in [(3,config),(6,fix)]:
   page.locator('#command-input').fill(script);assert '\n' in page.locator('#command-input').input_value();page.locator('#command-input').press('Enter');assert len(saved())==count,saved()
   if count==6:
    results=page.evaluate("async()=>{const {ctx}=await import('./app.js?v=4');const a=ctx.archive.attempts.find(a=>a.itemId==='oom-restart');return ctx.replay(a).observations.slice(-3)}");assert len(results)==3 and all(result['code']==0 for result in results),results
  lines=saved();assert lines[0].startswith('kubectl') and lines[1].startswith('git') and lines[2].startswith('promtool');assert 'patch configmap' in lines[3] and 'scale deployment' in lines[4] and 'rollout restart' in lines[5]
  page.locator('#command-input').fill("# 注释\nkubectl get pods \\\n -n media\nkubectl get configmap imgworker-config -n media -o json")
  page.locator('#command-input').press('Enter');assert len(saved())==8
  page.screenshot(path=str(args.artifacts/'multi-command-1440.png'));page.set_viewport_size({'width':390,'height':844});page.locator('#command-input').fill('kubectl get pods -n media\nkubectl get events -n media');page.locator('#command-input').press('Enter');assert len(saved())==10
  page.screenshot(path=str(args.artifacts/'multi-command-390.png'));assert not errors,errors;browser.close()
 (args.artifacts/'multi-command.json').write_text(json.dumps({'status':'pass','investigation_commands':lines[:3],'repair_commands':lines[3:],'total_exec':10},ensure_ascii=False,indent=2));print('PASS pasted investigation, repair, comments and line continuation: 10 separate exec events')
if __name__=='__main__':main()
