#!/usr/bin/env python3
import argparse,json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import server,CHROME

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);a=ap.parse_args();a.artifacts.mkdir(parents=True,exist_ok=True);rows=[]
 with server()as origin,sync_playwright()as p:
  b=p.chromium.launch(executable_path=CHROME,headless=True);page=b.new_page();responses=[];page.on('response',lambda r:responses.append(r));page.goto(origin+'/');page.wait_for_selector('.ocean-chart');page.evaluate('document.fonts.ready');page.wait_for_load_state('networkidle')
  first=sum(int(r.headers.get('content-length',0))for r in responses);responses.clear();page.get_by_role('link',name='接手',exact=True).click();page.wait_for_selector('#command-input');page.wait_for_load_state('networkidle');extra=sum(int(r.headers.get('content-length',0))for r in responses);assert first<350000
  result={'status':'pass','first_gzip_bytes':first,'case_increment_gzip_bytes':extra,'case_requests':[{'url':r.url.split(origin)[-1],'gzip_bytes':int(r.headers.get('content-length',0))}for r in responses]};b.close()
 (a.artifacts/'summary.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
if __name__=='__main__':main()
