#!/usr/bin/env python3
"""Exercise the site on a real non-secure HTTP origin."""
import argparse,json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import server,CHROME

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);a=ap.parse_args();a.artifacts.mkdir(parents=True,exist_ok=True);errors=[]
 with server()as origin,sync_playwright()as p:
  base=origin.replace('127.0.0.1','atlas.test')+'/';b=p.chromium.launch(executable_path=CHROME,headless=True,args=['--host-resolver-rules=MAP atlas.test 127.0.0.1','--no-proxy-server']);context=b.new_context(accept_downloads=True);page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.on('console',lambda m:errors.append(m.text)if m.type=='error'else None)
  page.goto(base);page.wait_for_selector('.ocean-chart');assert page.evaluate('isSecureContext')is False;assert page.evaluate('typeof crypto.randomUUID')=='undefined'
  page.evaluate("localStorage.setItem('kube-atlas:v1:/','{broken')");page.goto(base+'#/case/service-selector');page.reload();page.wait_for_selector('#command-input');assert page.locator('#storage-warning').is_visible()
  assert page.evaluate("Object.keys(localStorage).some(k=>k.includes(':damaged:'))")
  box=page.locator('#command-input');box.fill('kubectl get pods -n atlas-lab');box.press('Enter');assert page.locator('.entry').count()==1
  saved=page.evaluate("JSON.parse(localStorage.getItem('kube-atlas:v1:/'))");assert saved['attempts'][0]['events'][0]['type']=='exec';assert saved['attempts'][0]['id'].startswith('a-')
  # A real click supplies user activation for legacy copy on HTTP.
  awaitable="""async()=>{const {copy}=await import('./ui/dom.js?v=5');const original=document.execCommand;document.execCommand=function(name){window.copyCall={name,value:document.activeElement.value,selected:document.activeElement.selectionEnd-document.activeElement.selectionStart};return original.call(document,name)};const button=document.createElement('button');button.id='copy-sample';button.textContent='复制样例';button.onclick=async()=>window.copyResult=await copy('HTTP 复制样例 <text>');document.body.append(button)}"""
  page.evaluate(awaitable);page.locator('#copy-sample').click();page.wait_for_function('window.copyResult!==undefined');assert page.evaluate('window.copyResult')is True;assert page.evaluate('window.copyCall.selected')==len('HTTP 复制样例 <text>')
  page.evaluate("document.execCommand=()=>false;window.copyResult=undefined");page.locator('#copy-sample').click();page.wait_for_selector('dialog');field=page.get_by_label('待复制文本');assert field.input_value()=='HTTP 复制样例 <text>';assert field.evaluate('e=>e.selectionEnd-e.selectionStart')==len('HTTP 复制样例 <text>');assert 'Ctrl+C'in page.locator('dialog').inner_text();page.screenshot(path=str(a.artifacts/'manual-copy-http.png'));page.keyboard.press('Escape')
  page.goto(base+'#/records');page.wait_for_selector('.records')
  with page.expect_download()as dl:page.get_by_role('button',name='导出 JSON',exact=True).click()
  exported=a.artifacts/'http-export.json';dl.value.save_as(exported);doc=json.loads(exported.read_text());assert doc['attempts'][0]['events'][0]['type']=='exec'
  nested=base+'kube-atlas/';page.goto(nested+'#/records');page.wait_for_selector('.records');assert page.evaluate('isSecureContext')is False;page.locator('input[type=file]').set_input_files(exported);page.get_by_role('button',name='合并记录',exact=True).click();page.wait_for_selector('dialog',state='detached');page.get_by_role('button',name='接着做',exact=True).click();page.wait_for_selector('#command-input');assert page.locator('.entry').count()==1
  page.locator('#command-input').fill('kubectl get svc -n atlas-lab');page.locator('#command-input').press('Enter');assert page.locator('.entry').count()==2;page.screenshot(path=str(a.artifacts/'continued-http.png'));b.close()
 assert not errors,errors
 (a.artifacts/'summary.json').write_text(json.dumps({'status':'pass','origin':base,'secure_context':False,'checks':['damaged archive backup','new attempt fallback id','legacy clipboard copy','manual selected copy','export','subpath import and resume'],'errors':errors},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
