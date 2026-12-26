#!/usr/bin/env python3
"""Paragraph, wrapped output, scrollable table, and deleted-object presentation."""
import argparse,json,re
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import server,CHROME,item

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);args=ap.parse_args();out=args.artifacts;out.mkdir(parents=True,exist_ok=True);rows=[];errors=[]
 with server()as origin,sync_playwright()as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True)
  for width in [1440,390]:
   context=browser.new_context(viewport={'width':width,'height':900 if width==1440 else 844},reduced_motion='reduce');page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.on('console',lambda m:errors.append(m.text)if m.type=='error'else None)
   for theme in ['dark','light']:
    page.goto(origin+'/#/learn/scheduler');page.wait_for_selector('main h1')
    if page.locator('html').get_attribute('data-theme')!=theme:page.locator('#theme-toggle').click()
    # Wrapped and tabular terminal output belong to the revision 1 lesson page.
    if'steps'in item('scheduler'):
     page.wait_for_selector('.fig[data-ready=true]')
     step=page.locator('#step-1');step.locator('.choice').first.click()
     assert step.locator('.answer-feedback p').all_text_contents()==re.split(r'\n\s*\n',item('scheduler')['steps'][1]['predict']['reason'])
     assert step.locator('.answer-feedback p').count()>1
     output=step.locator('.terminal-output');assert output.evaluate('e=>getComputedStyle(e).whiteSpace==="pre-wrap"&&e.scrollWidth<=e.clientWidth')
     output.scroll_into_view_if_needed();page.screenshot(path=str(out/f'wrapped-output-{width}-{theme}.png'))
     page.locator('#quiz .choice').first.click();assert page.locator('#quiz .answer-feedback p').all_text_contents()==re.split(r'\n\s*\n',item('scheduler')['quiz']['reason'])
     page.locator('#quiz').scroll_into_view_if_needed();page.screenshot(path=str(out/f'quiz-paragraphs-{width}-{theme}.png'))
     table=page.locator('#step-2 .terminal-output');table.scroll_into_view_if_needed();assert table.evaluate('e=>getComputedStyle(e).whiteSpace==="pre"')
     if table.evaluate('e=>e.scrollWidth>e.clientWidth'):
      page.wait_for_selector('#step-2 .terminal-scroll-hint:not([hidden])');assert table.evaluate('e=>{e.scrollLeft=100;return e.scrollLeft>0}');table.evaluate('e=>e.scrollLeft=0')
     page.screenshot(path=str(out/f'table-output-{width}-{theme}.png'))
    # Constructed data exercises both directions to a deleted node and one retained link.
    result=page.evaluate('''async()=>{const {mapView}=await import('./ui/graph.js?v=5');const data={nodes:[{key:'svc',name:'atlas-web',state:'ok',reading:'ready=2',shown:true},{key:'old',name:'web-old',state:'gone',reading:'已删除',shown:true},{key:'new',name:'web-new',state:'ok',reading:'Ready',shown:true},{key:'hidden',name:'not queried',state:'gone',shown:false}],links:[{from:'svc',to:'old',shown:true},{from:'old',to:'new',shown:true},{from:'svc',to:'new',shown:true},{from:'svc',to:'hidden',shown:true}]};const root=document.createElement('section');root.className='reading';const h=document.createElement('h1');h.textContent='你查到的对象';const map=document.createElement('div');map.className='map';map.append(mapView(data,innerWidth<861));root.append(h,map);document.querySelector('main').replaceChildren(root);const gone=map.querySelector('[data-state=gone]');return {nodes:map.querySelectorAll('[data-node]').length,links:map.querySelectorAll('svg>path').length,dash:gone.querySelector('path').getAttribute('stroke-dasharray'),opacity:gone.getAttribute('opacity'),reading:gone.textContent}}''')
    assert result['nodes']==3 and result['links']==1 and result['dash']=='5 4' and result['opacity']=='0.5' and '已删除'in result['reading'],result
    page.evaluate('document.fonts.ready');page.screenshot(path=str(out/f'gone-map-{width}-{theme}.png'))
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    # Actual case page receives paragraph-shaped fixture text through its item response.
    def data_route(route):
     response=route.fetch();data=response.json();data['opening']='先看入口。\n\n再看它指向哪里。';data['hints']=['先读对象。\n\n再读事件。']*3;route.fulfill(response=response,json=data)
    page.route('**/data/items/service-selector.json*',data_route);page.goto(origin+'/#/case/service-selector');page.wait_for_selector('#command-input');assert page.locator('.mate').first.locator('p').count()==2
    page.get_by_role('button',name='问问同事',exact=True).click();assert page.locator('.mate').last.locator('p').count()==2
    page.locator('.mate').last.scroll_into_view_if_needed();page.screenshot(path=str(out/f'case-paragraphs-{width}-{theme}.png'));page.unroute('**/data/items/service-selector.json*')
    rows.append({'width':width,'theme':theme,'status':'pass'})
   context.close()
  browser.close()
 assert not errors,errors
 (out/'summary.json').write_text(json.dumps({'status':'pass','rows':rows,'errors':errors},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
