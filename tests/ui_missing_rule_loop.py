#!/usr/bin/env python3
"""A phone terminal accepts a shell loop that repairs all three affected nodes."""
import argparse,json
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import server,CHROME,no_overflow

SCRIPT='''for n in node-b node-c node-e; do
  ssh $n "printf '[Network]\\nManageForeignRoutes=no\\nManageForeignRoutingPolicyRules=no\\n' > /etc/systemd/networkd.conf.d/10-keep-cni.conf"
  ssh $n crictl stop cni-agent
done'''
def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);out=ap.parse_args().artifacts;out.mkdir(parents=True,exist_ok=True);errors=[]
 with server()as origin,sync_playwright()as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True);page=browser.new_page(viewport={'width':390,'height':844});page.on('pageerror',lambda e:errors.append(str(e)))
  page.goto(origin+'/#/case/missing-rule');page.wait_for_selector('#command-input');box=page.locator('#command-input');box.fill(SCRIPT);assert box.input_value()==SCRIPT;box.scroll_into_view_if_needed();page.screenshot(path=str(out/'390-loop-input.png'));box.press('Enter')
  result=page.evaluate("async()=>{const {ctx}=await import('./app.js?v=4');const {simulationFor}=await import('./state.js?v=4');const i='missing-rule',a=ctx.archive.attempts.find(a=>a.id===ctx.archive.active[i]),s=ctx.replay(a),{engine,scenario}=simulationFor(i);return {events:a.events,observation:s.observations.at(-1),health:engine.health(s.world,scenario)}}")
  assert len(result['events'])==1 and result['events'][0]['data']['line']==SCRIPT,result
  assert result['observation']['code']==0 and result['observation']['changed'],result
  assert result['health']['ok']and result['health']['value']==6,result
  assert page.locator('.cmd').text_content()==SCRIPT;page.locator('.log').evaluate('(e)=>e.scrollTop=0');page.locator('.cmd').scroll_into_view_if_needed();no_overflow(page);page.screenshot(path=str(out/'390-loop-result.png'));assert not errors,errors;browser.close()
 (out/'summary.json').write_text(json.dumps({'status':'pass','health':result['health'],'script':SCRIPT,'events':len(result['events']),'errors':errors},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
