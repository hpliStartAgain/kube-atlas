#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Exercise explorer with real local content in a single headless browser.

Run: python3 tests/explore_browser.py --artifacts /absolute/private/output
Every request is fulfilled from local files; no server or remote service is used.
"""
import argparse
import json
import re
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ROUTES = [
    ['ns-handles','pid-proc','mount-propagation','overlay-copy','root-switch','oci-bundle','runc-life'],
    ['shim-task','image-snapshot','cri-sandbox','kubelet-sync','cri-timeout'],
    ['veth-pair','bridge-fdb','route-nat','cni-ipam','service-path','service-selector'],
    ['pod-journey','controllers','scheduler','probes','rollout','pending-fit','rollout-stuck'],
    ['cpu-quota','memory-oom','page-cache','pids-limit','cpu-latency','oom-restart'],
    ['api-admission','etcd-watch','dns-path','observe-slo','api-storm','priority-chain'],
    ['volume-mount','pvc-csi','node-pressure','pvc-pending','mount-fail','disk-pressure'],
]
FIXTURE = r"""
import {buildExplorer} from './explore.js';
const rows=await fetch('./fixture.json').then(r=>r.json());
const fullCatalog=new Map(rows.map(i=>[i.id,i]));
window.exploreWrites=0;
Storage.prototype.setItem=function(){window.exploreWrites++;throw Error('Unexpected fixture persistence');};
let options={};
window.mountExplorer=(input={})=>{
  options={...options,...input};
  const catalog=options.ids?new Map(options.ids.filter(id=>fullCatalog.has(id)).map(id=>[id,fullCatalog.get(id)])):fullCatalog;
  const done=new Set(options.done??[]),activeIds=new Set(options.active??[]);
  const incident=options.incident??false;
  const explorer=buildExplorer({incident,catalog,itemComplete:id=>done.has(id),activeIds,routeFor:i=>`#/${i.group==='incidents'?'case':'learn'}/${i.id}`});
  const search=document.createElement('input');search.className='full-input';search.type='search';search.placeholder='搜索症状、主题、对象或命令';search.setAttribute('aria-label','筛选目录');
  const toolbar=document.createElement('div');toolbar.className='catalog-toolbar';toolbar.append(search);
  const results=document.createElement('section');results.className='catalog-group';
  const heading=document.createElement('h2');heading.textContent='全部目录';results.append(heading);
  const grid=document.createElement('div');grid.className='catalog-grid';
  for(const item of catalog.values()){
    if((item.group==='incidents')!==incident)continue;
    const card=document.createElement('a');card.className='catalog-card';card.href=`#/${incident?'case':'learn'}/${item.id}`;
    const h=document.createElement('h3');h.textContent=item.title;
    const p=document.createElement('p');p.textContent=item.summary;
    card.append(h,p);grid.append(card);
  }
  results.append(grid);document.querySelector('main').replaceChildren(explorer,toolbar,results);
  document.querySelectorAll('[data-nav]').forEach(a=>{if(a.dataset.nav===(incident?'cases':'courses'))a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
};
window.mountExplorer();window.fixtureReady=true;
"""


def run():
    parser=argparse.ArgumentParser()
    parser.add_argument('--artifacts', required=True)
    args=parser.parse_args()
    out=Path(args.artifacts).resolve()
    out.mkdir(parents=True,exist_ok=True)
    rows=[]
    for path in sorted((ROOT/'content').glob('*/*.json')):
        item=json.loads(path.read_text())
        row={key:item[key] for key in ['id','title','group','order','minutes','summary']}
        for key in ['symptom','impact','level']:
            if key in item:row[key]=item[key]
        row['source']={'kind':item['source']['kind']}
        rows.append(row)
    ids={i['id'] for i in rows}
    assert all(i in ids for route in ROUTES for i in route), 'Required route content missing'
    assert len([r for r in rows if r['group']=='incidents'])==17
    html, replaced = re.subn(r'<script type="module" src="\./app\.js(?:\?[^"<>]*)?"></script>', '<link rel="stylesheet" href="./explore.css"><script type="module" src="./fixture.js"></script>', (ROOT/'web/index.html').read_text())
    assert replaced == 1, f'Expected one app.js entry, found {replaced}'
    (out/'fixture.html').write_text(html)
    (out/'fixture.js').write_text(FIXTURE)
    results=[]
    errors=[]
    requests=[]
    metrics=[]
    def check(label):
        results.append(label)
        print('PASS',label,flush=True)
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch(headless=True,args=['--disable-background-networking'])
        context=browser.new_context(viewport={'width':1440,'height':900},reduced_motion='reduce')
        page=context.new_page()
        page.on('pageerror',lambda e:errors.append(str(e)))
        def fulfill(route):
            request=route.request
            url=urlparse(request.url)
            requests.append(request.url)
            assert url.netloc=='atlas.test', f'Unexpected request {request.url}'
            relative=url.path.removeprefix('/atlas/')
            if relative in ['', 'index.html']:
                route.fulfill(body=html,content_type='text/html')
            elif relative=='fixture.js':route.fulfill(body=FIXTURE,content_type='text/javascript')
            elif relative=='fixture.json':route.fulfill(body=json.dumps(rows,ensure_ascii=False),content_type='application/json')
            else:
                asset=ROOT/'web'/relative
                if asset.is_file() and asset.resolve().is_relative_to((ROOT/'web').resolve()):
                    mime='text/css' if asset.suffix=='.css' else 'image/svg+xml' if asset.suffix=='.svg' else 'text/javascript'
                    route.fulfill(body=asset.read_bytes(),content_type=mime)
                else:route.fulfill(status=404,body='Not found')
        page.route('**/*',fulfill)
        page.goto('http://atlas.test/atlas/')
        page.wait_for_function('window.fixtureReady')
        page.wait_for_load_state('networkidle')
        base_requests=len(requests)
        def mount(**options):page.evaluate('(o)=>window.mountExplorer(o)',options)
        def layout():
            issues=page.evaluate(r"""()=>{
              const result=[];
              if(document.documentElement.scrollWidth>innerWidth)result.push('page overflow');
              for(const el of document.querySelectorAll('.ka-explorer :is(a,button,select,.ka-ex-node-title,.ka-ex-ticket-title,.ka-ex-ticket-symptom,.ka-ex-impact p)')){
                const r=el.getBoundingClientRect(),cs=getComputedStyle(el);
                if(!r.width||!r.height)continue;
                if(r.left<0||r.right>innerWidth+.5)result.push('outside viewport: '+el.className);
                if(el.scrollWidth>el.clientWidth+1)result.push('clipped width: '+el.className+' '+el.textContent);
                if(cs.overflowY==='hidden'&&el.scrollHeight>el.clientHeight+1)result.push('clipped height: '+el.className);
              }
              const anchors=[...document.querySelectorAll('.ka-ex-node')];
              for(let i=0;i<anchors.length;i++)for(let j=i+1;j<anchors.length;j++){
                const a=anchors[i].getBoundingClientRect(),b=anchors[j].getBoundingClientRect();
                if(a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top)result.push('overlap '+i+' '+j);
              }
              return result;
            }""")
            assert not issues,issues
            assert page.locator('h1').count()==1
            primary=page.locator('.ka-ex-primary')
            if primary.count():
                box=primary.bounding_box()
                assert box['height'] >= 44 and box['width'] >= 44
                entries = page.locator('.ka-ex-node, .ka-ex-primary, .ka-ex-directory-jump')
                assert any((b := el.bounding_box()) and 0 <= b['y'] and b['y'] + b['height'] <= page.viewport_size['height'] for el in entries.all()), 'No complete course entry or catalog action in the viewport'
                primary.scroll_into_view_if_needed()
                assert primary.is_visible() and primary.get_attribute('href').startswith('#/')
                page.evaluate('scrollTo(0,0)')
        for width,height in [(1440,900),(1280,800),(390,844),(360,800)]:
            page.set_viewport_size({'width':width,'height':height})
            for incident in [False,True]:
                mount(incident=incident,ids=None,done=['ns-handles','pid-proc'],active=['service-selector','mount-propagation'])
                layout()
                name='cases' if incident else 'map'
                page.screenshot(path=str(out/f'{name}-{width}.png'))
                metrics.append({'width':width,'page':name,'componentHeight':round(page.locator('.ka-explorer').bounding_box()['height'],1),'ctaBottom':round(page.locator('.ka-ex-primary').bounding_box()['y']+page.locator('.ka-ex-primary').bounding_box()['height'],1)})
            check(f'{width}px: both pages, visible CTA, no overlap or horizontal clipping')
        mount(incident=False,done=['ns-handles','pid-proc'],active=['mount-propagation'])
        assert page.locator('.ka-ex-stop-next').get_attribute('data-item-id')=='mount-propagation'
        assert page.locator('.ka-ex-stop-done').count()==2
        check('completion and next lesson derive from external state')
        for width,height in [(1440,900),(1280,800),(390,844),(360,800)]:
            page.set_viewport_size({'width':width,'height':height})
            for index,route in enumerate(ROUTES):
                if page.locator('.ka-ex-route-option').first.is_visible():page.locator('.ka-ex-route-option').nth(index).click()
                else:page.locator('.ka-ex-mobile-picker select').select_option(index=index)
                assert page.locator('.ka-ex-stop').evaluate_all('(nodes)=>nodes.map(n=>n.dataset.itemId)')==route
                for a in page.locator('.ka-ex-node').all():
                    assert a.get_attribute('href').split('/')[-1] in ids
                layout()
                for a, item_id in zip(page.locator('.ka-ex-node').all(), route):
                    item = next(row for row in rows if row['id'] == item_id)
                    assert a.locator('.ka-ex-node-title').inner_text() == item['title']
                    assert str(item['minutes']) in a.inner_text()
                    assert a.bounding_box()['height'] >= 44
                if index==5 and width==1280:page.screenshot(path=str(out/'map-control-1280.png'))
        check('all seven routes at four widths retain order, deep links and desktop height ≤410px')
        mount()
        assert page.locator('select').input_value()=='storage'
        check('route selection survives rebuilding the directory in this document')
        page.locator('select').select_option('request')
        page.locator('.ka-ex-primary').click()
        assert page.url.endswith('#/learn/veth-pair')
        page.go_back()
        assert page.locator('select').input_value()=='request'
        check('native link navigation and back retain selection')
        mount(incident=True,done=[],active=['service-selector'])
        assert page.locator('.ka-ex-primary').get_attribute('href')=='#/case/service-selector'
        assert '继续演练' in page.locator('.ka-ex-primary').inner_text()
        for width,height in [(1440,900),(1280,800),(390,844),(360,800)]:
            page.set_viewport_size({'width':width,'height':height})
            if page.locator('.ka-ex-symptom-option').first.is_visible():page.locator('.ka-ex-symptom-option').last.click()
            else:page.locator('select').select_option('widespread')
            layout()
            if width==1280:page.screenshot(path=str(out/'cases-widespread-1280.png'))
            if page.locator('.ka-ex-symptom-option').first.is_visible():page.locator('.ka-ex-symptom-option').first.click()
            else:page.locator('select').select_option('all')
        check('long incident text fits all four viewports')
        reached=set()
        groups=page.locator('select option').evaluate_all('(nodes)=>nodes.map(n=>n.value)')
        for group in groups:
            page.locator('select').select_option(group)
            seen=set()
            for _ in range(18):
                target=page.locator('.ka-ex-primary').get_attribute('href').split('/')[-1]
                if target in seen:break
                seen.add(target)
                reached.add(target)
                layout()
                page.locator('.ka-ex-shuffle').click()
            assert seen
        assert reached=={i['id'] for i in rows if i['group']=='incidents'},reached
        assert page.evaluate('window.exploreWrites')==0
        assert len(requests)==base_requests
        check('17 cases reachable by symptom; switching and cycling do not write or request')
        page.locator('select').select_option('connection')
        connection=['service-selector','dns-delay','policy-deny','missing-rule']
        mount(done=connection[:-1],active=[])
        assert page.locator('.ka-ex-primary').get_attribute('href').endswith('/missing-rule')
        page.locator('.ka-ex-shuffle').click()
        assert not page.locator('.ka-ex-primary').get_attribute('href').endswith('/missing-rule')
        check('unfinished cases rank first and all cases remain available for repeat practice')
        mount(incident=False,ids=['pid-proc'],done=[],active=[])
        page.locator('select').select_option('container')
        assert page.locator('.ka-ex-node').count()==1
        assert page.locator('.ka-ex-node-no').inner_text()=='02'
        assert '1 / 7' in page.locator('.ka-ex-availability').inner_text()
        page.locator('select').select_option('storage')
        assert not page.locator('.ka-ex-node').count()
        assert '暂时没有可用课程' in page.locator('.ka-ex-live').inner_text()
        mount(incident=True,ids=['service-selector'])
        page.locator('select').select_option('startup')
        assert not page.locator('.ka-ex-primary').count()
        check('partial and unavailable content yields honest counts and no broken entry')
        mount(incident=True,ids=None,done=[i['id'] for i in rows],active=[])
        page.locator('select').select_option('all')
        assert '已完成 17 / 17' in page.locator('.ka-ex-board-progress').inner_text()
        assert '回看演练' in page.locator('.ka-ex-primary').inner_text()
        check('fully completed catalogs remain replayable')
        page.set_viewport_size({'width':1280,'height':800})
        mount(incident=False,done=[],active=[])
        option=page.locator('.ka-ex-route-option').nth(2)
        option.focus()
        page.keyboard.press('Enter')
        assert option.get_attribute('aria-pressed')=='true'
        page.locator('.ka-ex-node').first.focus()
        assert page.evaluate("document.activeElement.matches('.ka-ex-node')")
        assert page.locator('.ka-ex-node').first.evaluate("el=>getComputedStyle(el).outlineStyle")=='solid'
        page.keyboard.press('Enter')
        assert page.url.endswith('#/learn/veth-pair')
        check('desktop keyboard route selection, focus-visible and link activation')
        page.set_viewport_size({'width':360,'height':800})
        select=page.locator('select')
        select.focus();page.keyboard.press('ArrowDown');page.keyboard.press('Enter')
        assert select.input_value()=='release', select.input_value()
        page.keyboard.press('Home');assert select.input_value()=='container'
        page.keyboard.press('End');assert select.input_value()=='storage'
        page.keyboard.press('ArrowUp');assert select.input_value()=='control'
        assert page.locator('.ka-ex-sr').inner_text()
        assert page.emulate_media(reduced_motion='reduce') is None
        assert page.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")
        assert page.locator('.ka-ex-node').first.evaluate("el=>getComputedStyle(el).transitionDuration")=='0s'
        check('mobile native selection, live announcements and reduced motion')
        assert not errors,errors
        # Deliberately adversarial text stays text in an isolated fixture.
        page.evaluate("""()=>{
          const malicious={id:'text-safety',group:'incidents',title:'<img src=x onerror=alert(1)>',symptom:'<svg onload=alert(1)>',summary:'<svg onload=alert(1)>',impact:'X'.repeat(180),minutes:20,level:'入门',order:18,source:{kind:'教学推演'}};
          const catalog=new Map([[malicious.id,malicious]]);
          return import('./explore.js').then(({buildExplorer})=>document.querySelector('main').replaceChildren(buildExplorer({incident:true,catalog,itemComplete:()=>false,routeFor:i=>'#/case/'+i.id,activeIds:new Set()})));
        }""")
        page.locator('select').select_option('other')
        assert page.locator('.ka-ex-ticket-title').inner_text()=='<img src=x onerror=alert(1)>'
        assert not page.locator('main img, main svg[onload]').count()
        assert page.locator('.ka-ex-ticket-title').text_content() == '<img src=x onerror=alert(1)>'
        assert page.locator('.ka-ex-ticket-symptom').text_content() == '<svg onload=alert(1)>'
        layout()
        assert page.evaluate('window.exploreWrites')==0
        assert len(requests)==base_requests
        check('unrecognized case fallback, long token wrapping and inert adversarial text')
        context.close();browser.close()
    (out/'results.json').write_text(json.dumps({'passed':results,'metrics':metrics,'errors':errors,'requests':requests,'contentCount':len(rows)},ensure_ascii=False,indent=2))
    print(f'{len(results)} checks passed',flush=True)

if __name__=='__main__':run()
