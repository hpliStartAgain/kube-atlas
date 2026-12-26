#!/usr/bin/env python3
"""Check each recovery receipt requirement and unqueried review labels."""
import argparse,json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import ROOT,server,CHROME,item

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);a=ap.parse_args();a.artifacts.mkdir(parents=True,exist_ok=True);data=item('pvc-pending');path=json.loads((ROOT/'tests/case_paths.json').read_text())['pvc-pending']
 with server()as origin,sync_playwright()as p:
  b=p.chromium.launch(executable_path=CHROME,headless=True);page=b.new_page(viewport={'width':390,'height':844});page.goto(origin+'/#/case/pvc-pending');page.wait_for_selector('#command-input')
  def cmd(line,action=False):
   box=page.locator('#command-input');box.fill(line);box.press('Enter')
   if action:
    result=page.evaluate("async()=>{const {ctx}=await import('./app.js?v=5');const id=location.hash.split('/').at(-1),a=ctx.archive.attempts.find(a=>a.id===ctx.archive.active[id]);return ctx.replay(a).observations.at(-1)}");assert result['code']==0,{'line':line,'result':result}
  def reject(text):page.locator('#resolve').click();assert text in page.locator('.judgment-message').inner_text()
  reject('还没恢复')
  cmd(data['probes'][0]['command'])
  for line in path['repair']:cmd(line,action=True)
  reject('回头看过')
  cmd(next(q.get('afterCommand',q['command'])for q in data['probes']if q['id']=='business'))
  reject('写一句')
  page.locator('#conclusion').fill('业务请求恢复，已经重新请求过。');reject('挑一条依据');page.locator('.pin').first.click();page.locator('#resolve').click();assert page.locator('.case-state').inner_text()=='已收工'
  assert '这次没有再看：'in page.locator('.case-debrief').inner_text();assert next(q['label']for q in data['probes']if q['id']=='pv')in page.locator('.case-debrief').inner_text()
  page.locator('.case-debrief').scroll_into_view_if_needed();page.screenshot(path=str(a.artifacts/'partial-review.png'));b.close()
 (a.artifacts/'summary.json').write_text(json.dumps({'status':'pass','checks':['unhealthy','no post-change read','no judgment','no evidence','one business recheck permits recovery','remaining labels in debrief']},indent=2))
if __name__=='__main__':main()
