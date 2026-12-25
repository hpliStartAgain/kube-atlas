#!/usr/bin/env python3
"""Inspect all measured groups at desktop/phone widths and both appearances."""
import argparse,json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import server,CHROME,service,no_overflow

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);out=ap.parse_args().artifacts;out.mkdir(parents=True,exist_ok=True);errors=[];rows=[]
 with server()as origin,sync_playwright()as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True)
  for width,theme in [(1440,'dark'),(1440,'light'),(390,'dark'),(390,'light')]:
   ctx=browser.new_context(viewport={'width':width,'height':900 if width==1440 else 844},reduced_motion='reduce');page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.on('console',lambda m:errors.append(m.text)if m.type=='error'else None)
   ctx.add_init_script("localStorage.setItem('kube-atlas:appearance:v1:/',"+json.dumps(theme)+")")
   requests=[];page.on('request',lambda r:requests.append(r.url));page.goto(origin+'/');page.wait_for_selector('.home-open');assert not any('/ui/measurements.js'in url for url in requests)
   page.evaluate("location.hash='#/labs'");page.wait_for_selector('.lab-overview');assert any('/ui/measurements.js'in url for url in requests)
   page.evaluate('document.fonts.ready');assert page.locator('.lab-date').count()==1;page.screenshot(path=str(out/f'{width}-{theme}-directory.png'))
   cards=page.locator('.lab-overview');assert cards.count()==15
   for i in range(15):
    card=cards.nth(i);identifier=card.locator('h3 a').get_attribute('href').split('/')[-1];card.scroll_into_view_if_needed();no_overflow(page)
    titles=card.locator('.lab-sample h4').all_text_contents();assert not any(title.startswith('读数 ')for title in titles)
    assert card.locator('dd').evaluate_all('(nodes)=>nodes.every(n=>n.scrollWidth<=n.clientWidth+1)'),identifier
    assert card.locator('.lab-sample').count()in [2,3,4]
    if width==390 and identifier=='linux-memory-kinds':
     boxes=[card.locator('.lab-sample').nth(n).bounding_box()for n in range(4)];assert boxes[2]['y']>boxes[0]['y']and boxes[1]['x']>boxes[0]['x']
    card.screenshot(path=str(out/f'{width}-{theme}-{identifier}.png'))
    rows.append({'id':identifier,'width':width,'theme':theme,'phases':titles,'readings':card.locator('dd').count(),'status':'pass'})
   ctx.close()
  page=browser.new_page();service(page,origin+'/');text=page.locator('.case-debrief').inner_text();assert '问过同事 0 次。'not in text;assert page.locator('.case-debrief').evaluate('(e)=>![...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()==="null")')
  page.get_by_role('button',name='问问同事',exact=True).click();page.reload();page.wait_for_selector('.case-debrief:not([hidden])');assert '问过同事 1 次。'in page.locator('.case-debrief').inner_text();browser.close()
 assert not errors,errors
 (out/'summary.json').write_text(json.dumps({'status':'pass','rows':rows,'checks':['15 groups at 2 widths and 2 appearances','lazy measurement module','all reading text wraps','four phases reflow into two rows','zero hints hidden; one hint retained'],'errors':errors},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
