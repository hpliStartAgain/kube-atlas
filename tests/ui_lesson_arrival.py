#!/usr/bin/env python3
"""Check that reading events follow the final layout, including a delayed figure."""
import argparse,json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import CHROME,server,item,lesson_ids

KEY='kube-atlas:v1:/'
def saved(page,identifier):
 return page.evaluate("([key,id])=>JSON.parse(localStorage.getItem(key)).attempts.find(a=>a.itemId===id)",[KEY,identifier])
def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);args=ap.parse_args();out=args.artifacts;out.mkdir(parents=True,exist_ok=True);rows=[];errors=[]
 # Articles have their own arrival check in ui_course.py.
 lessons=lesson_ids(rewritten=False);delayed='scheduler'if'scheduler'in lessons else next(iter(lessons),None)
 with server() as origin,sync_playwright() as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True)
  for width in [1440,390]:
   context=browser.new_context(viewport={'width':width,'height':900 if width==1440 else 844},reduced_motion='reduce');page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.on('console',lambda m:errors.append(m.text)if m.type=='error'else None)
   for identifier in lessons:
    pending=[]
    if identifier==delayed:page.route(f'**/figures/{delayed}.js?v=5',lambda route:pending.append(route))
    page.goto(origin+'/#/learn/'+identifier,wait_until='commit');page.wait_for_selector('#step-0')
    if identifier==delayed:
     page.wait_for_timeout(200);assert pending;assert saved(page,identifier)['events']==[], 'recorded before the figure established its height'
     pending[0].continue_();page.unroute(f'**/figures/{delayed}.js?v=5')
    page.wait_for_selector('.fig[data-ready=true]');page.wait_for_timeout(60)
    allowed=page.locator('.lesson-step').evaluate_all('(nodes)=>nodes.map((n,i)=>{const r=n.getBoundingClientRect();return r.top<innerHeight*.85&&r.bottom>0?i:-1}).filter(i=>i>=0)')
    assert all(e['data']['index']in allowed for e in saved(page,identifier)['events']if e['type']=='execute'),identifier
    data=item(identifier);plain=[i for i,s in enumerate(data['steps'])if'predict'not in s]
    for i in plain:
     page.locator(f'#step-{i}').scroll_into_view_if_needed()
     page.wait_for_function("([key,id,i])=>JSON.parse(localStorage.getItem(key)).attempts.find(a=>a.itemId===id).events.some(e=>e.type==='execute'&&e.data.index===i)",arg=[KEY,identifier,i])
    events=saved(page,identifier)['events'];assert sorted(e['data']['index']for e in events if e['type']=='execute')==plain
    assert all(e['type']=='execute'for e in events)
    rows.append({'id':identifier,'width':width,'status':'pass','delayed_figure':identifier==delayed})
    print(identifier,width,'pass',flush=True)
   context.close()
  browser.close()
 assert not errors,errors
 (out/'summary.json').write_text(json.dumps({'status':'pass','checks':len(rows),'errors':errors,'rows':rows},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
