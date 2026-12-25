#!/usr/bin/env python3
import argparse,json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import server,CHROME

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);a=ap.parse_args();a.artifacts.mkdir(parents=True,exist_ok=True);results=[]
 with server()as origin,sync_playwright()as p:
  b=p.chromium.launch(executable_path=CHROME,headless=True)
  for quota in [False,True]:
   c=b.new_context(accept_downloads=True);page=c.new_page();page.goto(origin+'/');page.wait_for_selector('.home-open');page.evaluate("localStorage.setItem('kube-atlas:v1:/','{broken')")
   if quota:page.add_init_script("Storage.prototype.setItem=function(){throw new DOMException('quota','QuotaExceededError')}")
   page.goto('about:blank');page.goto(origin+'/#/case/service-selector');page.wait_for_selector('#command-input');page.locator('#command-input').fill('kubectl get pods -n atlas-lab');page.locator('#command-input').press('Enter')
   with page.expect_download()as dl:page.locator('#storage-warning').get_by_role('button',name='下载损坏档原文').click()
   old=a.artifacts/f'bad-{quota}.txt';dl.value.save_as(old);assert old.read_text()=='{broken'
   page.goto(origin+'/#/records')if not quota else page.evaluate("location.hash='#/records'");page.wait_for_selector('.records')
   with page.expect_download()as dl:page.get_by_role('button',name='导出 JSON',exact=True).click()
   path=a.artifacts/f'current-{quota}.json';dl.value.save_as(path);doc=json.loads(path.read_text());assert any(e['type']=='exec'for x in doc['attempts']for e in x['events'])
   if not quota:
    assert page.evaluate("Object.keys(localStorage).filter(k=>k.includes(':damaged:')).length")>=1
    page.reload();page.wait_for_selector('.records');assert page.locator('#storage-warning button').count()>0
   if not quota:
    second=c.new_page();second.goto(origin+'/');second.evaluate("localStorage.setItem('kube-atlas:v1:/','{different')");second.reload();second.wait_for_selector('.ocean-chart');backups=second.evaluate("Object.keys(localStorage).filter(k=>k.includes(':damaged:')).map(k=>localStorage.getItem(k))");assert '{broken'in backups and '{different'in backups
   results.append({'corrupt_quota':quota,'status':'pass'});c.close()
  c=b.new_context(accept_downloads=True);page=c.new_page();page.goto(origin+'/');page.wait_for_selector('.home-open');raw='{hash-broken\n  原文';page.evaluate('(raw)=>localStorage.setItem("kube-atlas:v1:/",raw)',raw)
  page.goto(origin+'/#/case/service-selector');page.wait_for_selector('#command-input');page.reload();page.wait_for_selector('#command-input')
  with page.expect_download()as dl:page.locator('#storage-warning').get_by_role('button',name='下载损坏档 1',exact=True).click()
  path=a.artifacts/'hash-reload-original.txt';dl.value.save_as(path);assert path.read_bytes()==raw.encode('utf-8');results.append({'hash_reload_original':'pass'});c.close()
  page=b.new_page();page.goto(origin+'/#/case/service-selector');page.wait_for_selector('#command-input');box=page.locator('#command-input')
  for text,key in [('', 'Tab'),('kubectl g','Shift+Tab'),('nothing-possible','Tab')]:box.fill(text);box.focus();box.press(key);assert page.evaluate('document.activeElement.id')!='command-input'
  box.fill('kubectl g');box.focus();box.press('Tab');assert box.input_value().startswith('kubectl get');box.press('Tab');assert page.evaluate('document.activeElement.id')!='command-input'
  box.fill('kubectl g');box.focus();box.press('Escape');box.press('Tab');assert page.evaluate('document.activeElement.id')!='command-input'
  box.fill('kubectl get pods -n atlas-lab');box.press('Enter');box.press('Shift+Tab')
  reached=set()
  for _ in range(50):
   reached.add(page.evaluate("document.activeElement.id||document.activeElement.className"));page.keyboard.press('Tab')
  assert 'conclusion'in reached and 'resolve'in reached and 'pin'in reached,reached
  results.append({'keyboard':'pass'})
  page.goto(origin+'/#/case/api-storm');page.reload();page.wait_for_selector('#command-input');box=page.locator('#command-input');box.fill('kubectl get pods -A');box.press('Enter')
  output=page.locator('.entry pre').last;assert len(output.text_content().splitlines())==200
  page.locator('.expand-output').last.click();assert len(output.text_content().splitlines())>200
  page.evaluate('window.savedEntry=document.querySelector(".entry")');box.fill('kubectl get ds -n observability');box.press('Enter');assert page.evaluate('window.savedEntry===document.querySelector(".entry")')
  results.append({'incremental_log_and_full_output':'pass'});b.close()
 (a.artifacts/'summary.json').write_text(json.dumps(results,ensure_ascii=False,indent=2))
if __name__=='__main__':main()
