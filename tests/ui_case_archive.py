#!/usr/bin/env python3
"""Import baseline-format archives, resume, export and migrate between base paths."""
import argparse,json,subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import ROOT,CHROME,server,item

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);ap.add_argument('--baseline-archive',type=Path);ap.add_argument('--capture-baseline',action='store_true',help='export again from the historical Git baseline UI');args=ap.parse_args();out=args.artifacts;out.mkdir(parents=True,exist_ok=True)
 fixture=args.baseline_archive or (None if args.capture_baseline else ROOT/'tests/fixtures/legacy-ui-archive.json')
 errors=[]
 with server()as origin,sync_playwright()as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True);page=browser.new_page(viewport={'width':390,'height':844},accept_downloads=True);page.on('pageerror',lambda e:errors.append(str(e)))
  if fixture is None:
   from baseline_ui import export_baseline,baseline_server
   with baseline_server(out/'baseline')as old:
    fixture=export_baseline(page,old+'/',out)
  def imp(base,path):
   page.goto(base+'#/records');page.wait_for_selector('.records');page.locator('input[type=file]').set_input_files(path);page.get_by_role('button',name='合并记录',exact=True).click();page.wait_for_selector('dialog',state='detached')
  base=origin+'/';imp(base,fixture);page.locator('.record-item details').evaluate_all('(rows)=>rows.forEach(d=>d.open=true)');assert page.locator('.record-round').filter(has_text='已完成').count()==1
  page.locator('.record-round').filter(has_text='已完成').get_by_role('button',name='回看',exact=True).click();assert '旧版已完成的笔记'in page.locator('.record-review').inner_text()
  page.locator('.record-round').filter(has_text='进行中').get_by_role('button',name='接着做',exact=True).click();page.wait_for_selector('#command-input')
  for q in item('service-selector')['probes']:
   if q['id']in item('service-selector')['verify']:
    box=page.locator('#command-input');box.fill(q.get('afterCommand',q['command']));box.press('Enter')
  page.locator('.pin').first.click();page.locator('#conclusion').fill('旧档保留了处置，继续查过状态和请求后已恢复。');page.locator('#resolve').click();assert page.locator('.case-state').inner_text()=='已收工'
  page.goto(base+'#/records');page.wait_for_selector('.records')
  with page.expect_download()as d:page.get_by_role('button',name='导出 JSON',exact=True).click()
  exported=out/'exported.json';d.value.save_as(exported)
  nested=origin+'/kube-atlas/';imp(nested,exported);page.locator('.record-item details').evaluate_all('(rows)=>rows.forEach(d=>d.open=true)');assert page.locator('.record-round').filter(has_text='已完成').count()==2
  page.locator('.record-round').first.get_by_role('button',name='回看',exact=True).click();assert '旧版'in page.locator('.record-review').inner_text();page.screenshot(path=str(out/'migrated.png'));browser.close()
 assert not errors,errors
 (out/'summary.json').write_text(json.dumps({'status':'pass','baseline':'5a26196','checks':['partial and complete baseline archives','notes review','resume','export','subpath import'],'errors':errors},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
