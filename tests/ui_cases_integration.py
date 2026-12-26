#!/usr/bin/env python3
"""Real keyboard journeys through all incident pages."""
import argparse,json,traceback
from pathlib import Path
from playwright.sync_api import sync_playwright
from ui_night_chart import ROOT,server,CHROME,item,archive_fixture

SNAP="""async()=>{const {ctx}=await import('./app.js?v=5');const {simulationFor}=await import('./state.js?v=5');const id=location.hash.split('/').at(-1),a=ctx.archive.attempts.find(a=>a.id===ctx.archive.active[id]),s=ctx.replay(a),{engine,scenario}=simulationFor(id);return {health:engine.health(s.world,scenario),map:engine.mapState(s.world,scenario),complete:s.complete,history:s.history,events:a.events,observations:s.observations,world:JSON.stringify(s.world)}}"""
def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);ap.add_argument('--ids');args=ap.parse_args();out=args.artifacts;out.mkdir(parents=True,exist_ok=True);paths=json.loads((ROOT/'tests/case_paths.json').read_text());rows=[]
 if args.ids:paths={k:v for k,v in paths.items()if k in args.ids.split(',')}
 with server()as origin,sync_playwright()as p:
  browser=p.chromium.launch(executable_path=CHROME,headless=True)
  for width,theme in [(1440,'dark'),(390,'light')]:
   for identifier,path in paths.items():
    context=browser.new_context(viewport={'width':width,'height':900 if width==1440 else 844},reduced_motion='reduce');page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)));page.on('console',lambda m:errors.append(m.text)if m.type=='error'else None);row={'case':identifier,'width':width,'theme':theme,'commands':[],'actions':[]};data=item(identifier)
    try:
     page.goto(origin+'/#/cases');page.wait_for_selector('.alarm-list');page.locator(f'a[href="#/case/{identifier}"]').click();page.wait_for_selector('#command-input')
     if page.locator('html').get_attribute('data-theme')!=theme:page.locator('#theme-toggle').click()
     def snap():return page.evaluate(SNAP)
     def check():
      s=snap();assert s['history'][-1]['ok']==s['health']['ok'];assert s['history'][-1]['value']==s['health']['value'];assert ('已收工'if s['complete']else s['health'].get('text')or('读数恢复了'if s['health']['ok']else'故障中'))==page.locator('.case-state').inner_text()
      assert sorted(page.locator('[data-node]').evaluate_all('(nodes)=>nodes.map(n=>n.dataset.node)'))==sorted(n['key']for n in s['map']['nodes']if n['shown'])
      for n in s['map']['nodes']:
       if n['shown']and n['state']=='gone':assert page.locator('[data-node]').filter(has_text='已删除').count()>0
      assert page.evaluate('document.documentElement.scrollWidth<=innerWidth');assert not errors,errors
      return s
     def cmd(line,action=False):
      before=len(snap()['events']);box=page.locator('#command-input');box.fill(line);box.press('Enter');assert not page.locator('#notice').is_visible(),page.locator('#notice').inner_text();s=check();added=[e for e in s['events'][before:]if e['type']=='exec'];assert added;row['commands']+= [e['data']['line']for e in added]
      if action:
       for event in added:
        observation=next(o for o in s['observations']if o['seq']==event['seq']);assert observation['code']==0,{'line':event['data']['line'],'code':observation['code'],'output':observation['output']};row['actions'].append({'line':event['data']['line'],'code':observation['code']})
      return s
     s=check();assert not s['health']['ok'];assert not any(n['shown']for n in s['map']['nodes']);page.evaluate('document.fonts.ready')
     if width==1440:page.screenshot(path=str(out/f'{identifier}-takeover.png'))
     page.locator('#resolve').click();assert not snap()['complete'];assert page.locator('.judgment-message').inner_text()
     page.locator('.completion-word').first.click();assert page.locator('#command-input').input_value();page.locator('#command-input').fill('kubectl g');page.locator('#command-input').press('Tab');assert page.locator('#command-input').input_value().startswith('kubectl get');page.locator('#command-input').fill('')
     # Multiline paste becomes individual queries; discovery comes from actual outputs.
     for q in data['probes']:cmd(q['command'])
     page.locator('.pin').first.click()
     old=snap()['world']
     for line in path['wrong']:cmd(line,action=True)
     assert snap()['world']!=old;assert snap()['observations'][-1]['changed'],snap()['observations'][-1]
     row['wrong_health']=snap()['health'];row['wrong_output']=snap()['observations'][-1]['output']
     page.locator('#resolve').click();assert not snap()['complete']
     for line in path['compensate']+path['repair']:cmd(line,action=True)
     assert snap()['health']['ok'],snap()['health']
     for q in data['probes']:
      if q['id']in data['verify']:cmd(q.get('afterCommand',q['command']))
     box=page.locator('#command-input');box.press('ArrowUp');assert box.input_value()==row['commands'][-1];box.press('ArrowDown');assert box.input_value()==''
     # Refresh must reconstruct the same outputs, health history and discovered map.
     before=snap();page.reload();page.wait_for_selector('#command-input');after=check();assert before['map']==after['map'] and before['history']==after['history'] and before['health']==after['health'];assert [(o['command'],o['output'])for o in before['observations']]==[(o['command'],o['output'])for o in after['observations']]
     page.locator('#conclusion').fill('我把查到的配置和实际结果对过了；错误处置没有解决原因，补救后再查，读数与请求已恢复。');page.locator('#resolve').click();assert snap()['complete'],page.locator('.judgment-message').inner_text();assert page.locator('.case-debrief').is_visible();assert page.locator('#resolve').inner_text()=='看复盘'
     note=page.get_by_text('适用范围与补充说明',exact=True).locator('..');assert not note.evaluate('e=>e.open');note.locator('summary').click();assert data['debrief'].get('note','')in note.text_content();note.locator('summary').click()
     page.evaluate('scrollTo(0,0)');page.screenshot(path=str(out/(f'{identifier}-'+('recovered.png'if width==1440 else'mobile.png'))))
     # A later mutation always invalidates the completed receipt, including healthy mutations.
     cmd('kubectl get deployments -A')
     dep=next((n for n in snap()['map']['nodes']if n['shown']and n['kind']=='Deployment'),None)
     target=dep['key'].split('/')if dep else None
     mutation=f'kubectl scale deploy/{target[2]} -n {target[1]} --replicas=0'if target else path['wrong'][0]
     s=cmd(mutation,action=True);assert not s['complete'];assert page.locator('#resolve').inner_text()=='宣布恢复';assert not page.locator('.case-debrief').is_visible();row['continued_mutation']=mutation;row['continued_health']=s['health']
     if identifier=='rollout-stuck':cmd('kubectl rollout undo deploy/web -n shop',action=True);assert not snap()['complete']
     if identifier=='service-selector':
      if not any(n['key']=='Pod/atlas-lab/web-a'and n['state']=='gone'for n in snap()['map']['nodes']):cmd('kubectl delete pod/web-a -n atlas-lab',action=True)
      assert not snap()['complete'];assert page.locator('[data-state=gone]').count()>0
     row['status']='pass'
    except Exception:row.update(status='fail',error=traceback.format_exc());page.screenshot(path=str(out/f'{identifier}-{width}-failure.png'))
    rows.append(row);(out/'summary.json').write_text(json.dumps({'rows':rows},ensure_ascii=False,indent=2));print(identifier,width,row['status'],row.get('error','')[-250:],flush=True);context.close()
  browser.close()
 result={'status':'pass'if all(r['status']=='pass'for r in rows)else'fail','rows':rows};(out/'summary.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
 if result['status']!='pass':raise SystemExit(1)
if __name__=='__main__':main()
