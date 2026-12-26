#!/usr/bin/env python3
"""Night chart journeys, both base paths, screenshots and compressed transfer budget.
Run with /usr/bin/python3 tests/ui_night_chart.py --artifacts /outside/repo/output
"""
import argparse
from contextlib import contextmanager
import gzip
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import subprocess
import threading
from urllib.parse import unquote, urlsplit
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parent.parent
CHROME=os.environ.get('CHROME') or None
with sync_playwright() as _playwright:
    _browser=Path(CHROME or _playwright.chromium.executable_path)
    if not _browser.is_file():
        raise SystemExit('Chromium is unavailable. Run: python3 -m playwright install chromium; or set CHROME to an executable browser path.')
    CHROME=str(_browser)

@contextmanager
def server():
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*_): pass
        def do_GET(self):
            path=unquote(urlsplit(self.path).path)
            if path.startswith('/kube-atlas/'): path=path[len('/kube-atlas'):]
            relative=path.strip('/') or 'index.html'
            target=(ROOT/'web'/relative).resolve()
            if not target.is_relative_to(ROOT/'web') or not target.is_file():
                self.send_error(404);return
            data=gzip.compress(target.read_bytes(),mtime=0)
            self.send_response(200)
            self.send_header('Content-Type',mimetypes.guess_type(target)[0] or 'application/octet-stream')
            self.send_header('Content-Encoding','gzip');self.send_header('Content-Length',str(len(data)))
            self.end_headers()
            try:self.wfile.write(data)
            except (BrokenPipeError,ConnectionResetError):pass
    s=ThreadingHTTPServer(('127.0.0.1',0),Handler)
    worker=threading.Thread(target=s.serve_forever,daemon=True);worker.start()
    try: yield 'http://127.0.0.1:'+str(s.server_port)
    finally: s.shutdown();s.server_close();worker.join()

def item(identifier): return json.loads((ROOT/'web/data/items'/f'{identifier}.json').read_text())
def lesson_ids(rewritten):
    # Lessons move from the revision 1 page to the article page as their text arrives.
    index=json.loads((ROOT/'web/data/index.json').read_text())
    return [i['id'] for i in index if i['group']!='incidents' and ('sections' in item(i['id']))==rewritten]
def archive_fixture():
    source="""
import fs from 'node:fs';import {newAttempt,appendEvent,emptyArchive} from './web/state.js';
const load=id=>JSON.parse(fs.readFileSync(`web/data/items/${id}.json`));
const add=(a,i,t,d={})=>appendEvent(a,i,t,d,()=>true);
const l=JSON.parse(fs.readFileSync('content/revision-1/pid-proc.json')),c=load('service-selector');let a=newAttempt(l),b=newAttempt(c),done=newAttempt(c);
if(l.steps[0].predict)a=add(a,l,'predict',{index:0,choice:l.steps[0].predict.answer});
a=add(a,l,'execute',{index:0});a=add(a,l,'model',{values:{},text:'旧图中的一次观察'});a.notes='<script>literal note</script>';
for(const id of c.required)b=add(b,c,'probe',{id});b=add(b,c,'hypothesis',{index:c.hypotheses.findIndex(h=>h.correct)});b=add(b,c,'fix',{index:c.fixes.findIndex(f=>f.correct)});
for(const id of c.required)done=add(done,c,'probe',{id});done=add(done,c,'hypothesis',{index:c.hypotheses.findIndex(h=>h.correct)});done=add(done,c,'fix',{index:c.fixes.findIndex(f=>f.correct)});for(const id of c.verify)done=add(done,c,'probe',{id});
console.log(JSON.stringify({...emptyArchive(),attempts:[a,b,done],active:{[l.id]:a.id,[c.id]:b.id}}));
"""
    return subprocess.check_output(['node','--input-type=module','-e',source],cwd=ROOT,text=True)

def no_overflow(page):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), page.url

def command(page,line,action=False):
    box=page.locator('#command-input');box.fill(line);box.press('Enter')
    assert not page.locator('#notice').is_visible(),page.locator('#notice').inner_text() if page.locator('#notice').is_visible() else ''
    if action:
        result=page.evaluate("async()=>{const {ctx}=await import('./app.js?v=5');const id=location.hash.split('/').at(-1),a=ctx.archive.attempts.find(a=>a.id===ctx.archive.active[id]);return ctx.replay(a).observations.at(-1)}");assert result['code']==0,{'line':line,'result':result}

def service(page,base,from_home=True):
    if from_home:
        page.goto(base);page.get_by_role('link',name='接手',exact=True).click()
    else: page.goto(base+'#/case/service-selector')
    page.wait_for_selector('#command-input');page.locator('.completion-word').first.click()
    assert page.locator('#command-input').input_value().startswith('kubectl get')
    page.locator('#command-input').fill('kubectl g');page.locator('#command-input').press('Tab')
    assert page.locator('#command-input').input_value().startswith('kubectl get')
    command(page,'kubectl get pods -n atlas-lab --show-labels')
    page.locator('.pin').first.click()
    command(page,'kubectl describe svc atlas-web -n atlas-lab')
    command(page,"kubectl patch svc atlas-web -n atlas-lab --type=merge -p '{\"spec\":{\"ports\":[{\"port\":80,\"targetPort\":80}]}}'",action=True)
    assert 'bad'in page.locator('.case-state').get_attribute('class')
    command(page,"kubectl patch svc atlas-web -n atlas-lab --type=merge -p '{\"spec\":{\"selector\":{\"app\":\"web\"},\"ports\":[{\"port\":80,\"targetPort\":8080}]}}'",action=True)
    page.locator('#resolve').click();assert '回头看过' in page.locator('.judgment-message').inner_text()
    for probe in item('service-selector')['probes']:
        if probe['id'] in item('service-selector')['verify']:command(page,probe.get('afterCommand',probe['command']))
    page.locator('#conclusion').fill('Service 找的 app=api 与 Pod 上的 app=web 对不上。改完后端和请求恢复。')
    page.locator('#resolve').click();page.wait_for_selector('.case-debrief:not([hidden])')
    assert page.locator('.case-state').inner_text()=='已收工'
    assert page.locator('.tide [data-health=fault]').count()>0
    assert page.locator('.tide [data-health=ok]').count()>0
    no_overflow(page)

def lesson(page,base,identifier):
    data=item(identifier);print('LESSON',identifier,flush=True);page.goto(base+'#/learn/'+identifier)
    if 'sections' in data:article(page,base,data)
    else:earlier_lesson(page,base,data)
    page.locator('#quiz .choice').nth(data['quiz']['answer']).click();assert '读完了' in page.locator('.completion').inner_text()
    page.reload();page.wait_for_selector('.completion');assert '读完了' in page.locator('.completion').inner_text()
    no_overflow(page)

def article(page,base,data):
    page.wait_for_selector('.article')
    for i,s in enumerate(data['sections']):
        page.locator(f'#section-{i+1}').evaluate('e=>e.scrollIntoView()')
        page.wait_for_function("([key,id,i])=>JSON.parse(localStorage.getItem(key)).attempts.some(a=>a.itemId===id&&a.events.some(e=>e.type==='execute'&&e.data.index===i))",arg=["kube-atlas:v1:"+urlsplit(base).path,data['id'],i])
    for i,q in enumerate(data['predictions']):page.locator('.article>section:not(#quiz) .prediction').nth(i).locator('.choice').nth(q['answer']).click()

def earlier_lesson(page,base,data):
    page.wait_for_selector('.fig[data-ready=true]',timeout=10000)
    for i,s in enumerate(data['steps']):
        section=page.locator(f'#step-{i}')
        if 'predict' in s:section.locator('.choice').nth(s['predict']['answer']).click()
        section.scroll_into_view_if_needed()
        page.wait_for_function("([key,i])=>JSON.parse(localStorage.getItem(key)).attempts.some(a=>a.itemId===location.hash.split('/').at(-1)&&a.events.some(e=>e.type==='execute'&&e.data.index===i))",arg=["kube-atlas:v1:"+urlsplit(base).path,i])
        assert section.locator('.terminal-output').is_visible()

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--artifacts',type=Path,required=True);args=parser.parse_args();out=args.artifacts;out.mkdir(parents=True,exist_ok=True)
    report={'journeys':[],'screenshots':[],'errors':[],'requests':[]}
    with server() as origin,sync_playwright() as p:
        b=p.chromium.launch(headless=True,executable_path=CHROME)
        context=b.new_context(viewport={'width':1440,'height':900},reduced_motion='reduce')
        page=context.new_page();page.on('pageerror',lambda e:report['errors'].append(str(e)))
        page.on('console',lambda m:report['errors'].append(m.text) if m.type=='error' else None)
        responses=[];page.on('response',lambda r:responses.append(r))
        base=origin+'/'
        page.goto(base);page.wait_for_selector('.home-open');page.evaluate('document.fonts.ready');page.wait_for_load_state('networkidle')
        first=list(responses)
        paths=[urlsplit(r.url).path for r in first]
        assert '/data/search.json' not in paths
        assert [x for x in paths if '/data/items/' in x]==['/data/items/service-selector.json']
        total=sum(int(r.headers.get('content-length',0)) for r in first)
        report['first_gzip_bytes']=total;report['first_requests']=[{'url':urlsplit(r.url).path,'gzip_bytes':int(r.headers.get('content-length',0))} for r in first]
        assert total<350*1024,total
        page.locator('#theme-toggle').click();assert page.locator('html').get_attribute('data-theme')=='light';page.reload();page.wait_for_selector('.home-open');assert page.locator('html').get_attribute('data-theme')=='light';page.locator('#theme-toggle').click()
        service(page,base);report['journeys'].append('root service-selector takeover to resolve with wrong repair and recovery')
        assert page.locator('#resolve').bounding_box()['y']<900
        page.screenshot(path=str(out/'case-resolved.png'),full_page=True)
        for identifier in ['overlay-copy','pid-proc']:
            lesson(page,base,identifier);report['journeys'].append(identifier+' complete and reload');print('PASS lesson',identifier,flush=True)
        # Old version-1 archives, including old model observations and completed attempts.
        old=out/'legacy-fixture.json';old.write_text(archive_fixture())
        print('IMPORT old archive',flush=True);page.goto(base+'#/records');page.wait_for_selector('.records');page.locator('input[type=file]').set_input_files(old)
        page.get_by_role('button',name='合并记录',exact=True).click();page.wait_for_selector('dialog',state='detached')
        group=page.locator('.record-item').filter(has=page.get_by_role('link',name=item('service-selector')['title'],exact=True));group.locator('details').evaluate_all('(rows)=>rows.forEach(d=>d.open=true)');row=group.locator('.record-round').filter(has_text='进行中').first
        row.get_by_role('button',name='接着做').click();page.wait_for_selector('#command-input')
        for probe in item('service-selector')['probes']:
            if probe['id'] in item('service-selector')['verify']:command(page,probe.get('afterCommand',probe['command']))
        page.locator('.pin').first.click();page.locator('#conclusion').fill('旧档修复已生效，重新查过入口请求。');page.locator('#resolve').click();page.wait_for_selector('.case-debrief:not([hidden])')
        page.goto(base+'#/records');page.wait_for_selector('.records');page.locator('.record-item').filter(has=page.get_by_role('link',name=item('pid-proc')['title'],exact=True)).first.get_by_role('button',name='回看').click();assert '<script>literal note</script>' in page.locator('.record-review').inner_text();assert page.locator('.record-review script').count()==0
        report['journeys'].append('version 1 import, old model replay, completed status and resume')
        # Search is fetched only on opening; dialog traps focus and closes with Escape.
        page.keyboard.press('Control+k');page.get_by_role('searchbox').fill('selector');page.wait_for_selector('.search-result');page.keyboard.press('Escape');page.wait_for_selector('dialog',state='detached');report['journeys'].append('keyboard search and dialog close')
        # Both base paths keep storage separate and can exchange the same archive.
        nested=origin+'/kube-atlas/';page.goto(nested);page.wait_for_selector('.home-open');page.goto(nested+'#/records');page.wait_for_selector('.records');page.locator('input[type=file]').set_input_files(old);page.get_by_role('button',name='合并记录',exact=True).click();page.wait_for_selector('dialog',state='detached')
        page.goto(nested+'#/case/service-selector');page.wait_for_selector('#command-input');command(page,'kubectl get pods -n atlas-lab');report['journeys'].append('subpath import and free terminal')
        # Every page kind, in both appearances and at desktop / narrow widths.
        samples=[('home','#/'),('courses','#/courses'),('article','#/learn/process-birth'),('cases','#/cases'),('case','#/case/service-selector'),('lesson','#/learn/overlay-copy'),('labs','#/labs'),('lab','#/labs/linux-pid-proc'),('records','#/records'),('404','#/missing')]
        for width in [1440,390,360]:
            page.set_viewport_size({'width':width,'height':900 if width==1440 else 844})
            for theme in ['dark','light']:
                for name,route in samples:
                    page.goto(base+route);page.wait_for_selector('main h1')
                    if page.locator('html').get_attribute('data-theme')!=theme:page.locator('#theme-toggle').click()
                    assert page.locator('html').get_attribute('data-theme')==theme
                    if name=='lesson' and page.locator('.article').count()==0:page.wait_for_selector('.fig[data-ready=true]')
                    page.evaluate('document.fonts.ready');no_overflow(page)
                    path=out/f'{name}-{width}-{theme}.png';page.screenshot(path=str(path),full_page=False);report['screenshots'].append(path.name)
                    if name=='case' and width==1440:assert page.locator('#resolve').bounding_box()['y']+page.locator('#resolve').bounding_box()['height']<=900
                for name,button_name in [('search','搜索'),('privacy','记录保存说明')]:
                    page.get_by_role('button',name=button_name,exact=True).click();page.wait_for_selector('dialog');no_overflow(page);path=out/f'{name}-{width}-{theme}.png';page.screenshot(path=str(path));report['screenshots'].append(path.name);page.keyboard.press('Escape')
        page.set_viewport_size({'width':390,'height':400});page.goto(base+'#/case/service-selector');page.wait_for_selector('#command-input');page.locator('#command-input').focus();page.locator('#command-input').scroll_into_view_if_needed();command(page,'kubectl get pods -n atlas-lab');rect=page.locator('#command-input').bounding_box();assert rect['y']>=0 and rect['y']+rect['height']<=400
        report['journeys'].append('390x400 reduced viewport terminal keyboard operation')
        assert not report['errors'],report['errors']
        report['browser']=b.version;b.close()
    report['status']='pass';(out/'summary.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps({k:v for k,v in report.items() if k not in ('screenshots','requests')},ensure_ascii=False))
if __name__=='__main__':main()
