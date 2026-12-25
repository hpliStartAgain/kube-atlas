"""Drive the 5a26196 interface and download its own archive."""
import json,re,subprocess
from urllib.parse import urlsplit
from ui_night_chart import ROOT

def export_baseline(page,base,out):
 item=json.loads(subprocess.check_output(['/usr/bin/git','show','5a26196:content/incidents/service-selector.json'],cwd=ROOT,text=True))
 key='kube-atlas:v1:'+urlsplit(base).path
 def archive():return page.evaluate('(key)=>JSON.parse(localStorage.getItem(key))',key)
 def command(line):
  count=sum(len(a['events'])for a in archive()['attempts']);box=page.locator('#command-input');box.fill(line);box.press('Enter')
  page.wait_for_function('([key,count])=>JSON.parse(localStorage.getItem(key)).attempts.reduce((n,a)=>n+a.events.length,0)>count',arg=[key,count])
 def repair():
  for probe in item['probes']:
   if probe['id']in item['required']:command(probe['command'])
  page.get_by_role('button',name=re.compile('^提交判断')).click();page.locator('.choice').filter(has_text=next(h['label']for h in item['hypotheses']if h['correct'])).click()
  page.get_by_role('button',name=re.compile('^去修复')).click();page.locator('.choice').filter(has_text=next(f['label']for f in item['fixes']if f['correct'])).click()
  assert archive()['attempts'][-1]['events'][-1]['type']=='fix'
  page.wait_for_selector('#run-probe')
 def note(text):
  page.get_by_role('button',name='记笔记',exact=True).click();page.locator('#notes').fill(text)
 page.goto(base+'#/case/service-selector');page.wait_for_selector('#run-probe',timeout=60000);repair()
 for probe in item['probes']:
  if probe['id']in item['verify']:command(probe.get('afterCommand',probe['command']))
 note('旧版已完成的笔记');page.screenshot(path=str(out/'old-complete.png'),full_page=True)
 page.get_by_role('button',name='再练一次',exact=True).first.click();page.get_by_role('button',name='开始新练习',exact=True).click();page.wait_for_selector('#run-probe');repair();note('旧版进行中的笔记')
 page.screenshot(path=str(out/'old-partial.png'),full_page=True)
 page.goto(base+'#/records');page.get_by_role('button',name='导出 JSON',exact=True).wait_for(timeout=60000)
 with page.expect_download()as download:page.get_by_role('button',name='导出 JSON',exact=True).click()
 path=out/'baseline-archive.json';download.value.save_as(path)
 return path


from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from io import BytesIO
import tarfile,threading
@contextmanager
def baseline_server(directory):
 directory.mkdir(parents=True,exist_ok=True)
 data=subprocess.check_output(['/usr/bin/git','archive','5a26196','web'],cwd=ROOT)
 with tarfile.open(fileobj=BytesIO(data))as source:
  for member in source.getmembers():
   assert (directory/member.name).resolve().is_relative_to(directory.resolve())
  source.extractall(directory)
 class Handler(SimpleHTTPRequestHandler):
  def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(directory/'web'),**kwargs)
  def log_message(self,*_):pass
 server=ThreadingHTTPServer(('127.0.0.1',0),Handler);worker=threading.Thread(target=server.serve_forever,daemon=True);worker.start()
 try:yield 'http://127.0.0.1:'+str(server.server_port)
 finally:server.shutdown();server.server_close();worker.join()
