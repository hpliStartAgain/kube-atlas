#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Exercise disclosure geometry, current-step host frames and reader search terms."""
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from ui_phase_commands import CaseChecks, arguments, opened, source
from journeys import open_output


LESSONS = 'ns-handles signals mount-propagation pids-limit memory-oom page-cache root-switch capabilities cni-ipam volume-mount api-admission kubelet-sync pvc-csi ingress-tls node-pressure observe-slo hpa-pdb cluster-ops management-plane'.split()


def settled(page):
    page.evaluate('()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')


def position(page, locator):
    rect=locator.bounding_box()
    assert rect, locator
    return {**rect, 'document_y':rect['y']+page.evaluate('scrollY'), 'scroll_y':page.evaluate('scrollY')}


def in_view(page, locator):
    rect=position(page,locator)
    header=page.locator('.site-header').bounding_box()
    assert rect['y'] >= (max(0,header['y']+header['height']) if header else 0)-1 and rect['y']+rect['height'] <= page.viewport_size['height']+1, rect


def hit(locator):
    assert locator.evaluate('e=>{const b=e.getBoundingClientRect(),t=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return t===e||e.contains(t);}'), locator


def separate(first,second):
    a,b=first.bounding_box(),second.bounding_box()
    assert a and b
    assert not (a['x']<b['x']+b['width'] and a['x']+a['width']>b['x'] and a['y']<b['y']+b['height'] and a['y']+a['height']>b['y']), (a,b)


def execute(page,item,index):
    if index:
        page.locator('[data-focus-key=lesson-step-'+str(index)+']').click()
    step=item['steps'][index]
    if 'predict' in step:
        page.locator('.prediction .choices > button').nth(step['predict']['answer']).click()
    page.get_by_test_id('run-step').click()
    expect(page.locator('.lesson-observation')).to_be_visible()
    settled(page)



def lesson_snapshot(page):
    return {'url':page.url,
            'archive':page.evaluate("localStorage.getItem('kube-atlas:v1:'+new URL('.',location.href).pathname)"),
            'step':page.locator('.lesson-step-head').inner_text(),
            'command':page.locator('.lesson-command code').inner_text(),
            'prediction':page.locator('.prediction .chosen').all_text_contents()}


def graph_round_trip(page, checks, item_id, keyboard=False):
    state=lesson_snapshot(page)
    go=page.locator('[data-focus-key=lesson-show-graph]')
    back=page.locator('[data-focus-key=lesson-return-step]')
    expect(page.locator('[data-lesson-jump]')).to_have_count(2)
    expect(go).to_have_attribute('aria-controls','model-slot')
    if keyboard:go.press('Enter')
    else:go.click()
    settled(page)
    expect(back).to_be_focused()
    expect(page.locator('.graph-details')).to_have_attribute('open','')
    in_view(page,back);hit(back)
    svg=page.locator('.ka-model-svg:visible')
    rect=position(page,svg)
    assert min(rect['y']+rect['height'],page.viewport_size['height'])-max(0,rect['y'])>0,rect
    assert lesson_snapshot(page)==state
    graph={'return':position(page,back),'svg':rect}
    sample=item_id=='pid-proc' and page.viewport_size['width'] in (360,390)
    stem='jump-'+str(page.viewport_size['width'])+'-'+str(len(checks.result['measurements']))
    if sample:page.screenshot(path=str(checks.out/(stem+'-graph.png')),full_page=True)
    if keyboard:back.press('Space')
    else:back.click()
    settled(page)
    action=page.get_by_test_id('run-step')
    if action.is_disabled():
        expect(page.locator('.prediction .choice:focus')).to_have_count(1)
    else:expect(action).to_be_focused()
    in_view(page,action);hit(action)
    assert lesson_snapshot(page)==state
    if sample:page.screenshot(path=str(checks.out/(stem+'-returned.png')),full_page=True)
    checks.result['measurements'].append({'screen':'lesson graph round trip','item':item_id,
       'width':page.viewport_size['width'],'height':page.viewport_size['height'],
       'keyboard':keyboard,'graph':graph,'returned_action':position(page,action),
       'focused':page.evaluate('document.activeElement.dataset.focusKey || document.activeElement.textContent')})


def run():
    args=arguments()
    with sync_playwright() as driver:
        checks=CaseChecks(driver,args)
        try:
            with checks.case('load host catalog') as page:
                opened(page,args.url)
                catalog={i['id']:i for g in ('kernel','runtime','cluster') for i in source(page,args.url,g)}
                labs=source(page,args.url,'observations')
            for width,height in [(320,640),(360,800),(390,844),(1440,600)]:
                with checks.case('service positions '+str(width),width,height) as page:
                    opened(page,args.url)
                    scene=page.locator('.atlas-scene')
                    scene.wait_for()
                    obj=page.locator('[data-scene-object="3"]')
                    before={'scene':position(page,scene),'object':position(page,obj)}
                    if width in (360,390):page.screenshot(path=str(checks.out/('service-'+str(width)+'-before.png')),full_page=True)
                    in_view(page,page.get_by_test_id('run-probe'))
                    hit(page.get_by_test_id('run-probe'))
                    page.get_by_test_id('run-probe').click()
                    settled(page)
                    after={'scene':position(page,scene),'object':position(page,obj),'feedback':position(page,page.locator('.probe-feedback'))}
                    checks.result['measurements'].append({'screen':'service','width':width,'height':height,'before':before,'after':after})
                    assert abs(after['scene']['document_y']-before['scene']['document_y'])<=20
                    assert abs(after['object']['document_y']-before['object']['document_y'])<=20
                    in_view(page,page.locator('.probe-feedback'))
                    if width in (360,390):page.screenshot(path=str(checks.out/('service-'+str(width)+'-after.png')),full_page=True)
                    page.locator('[data-focus-key=canvas-principle]').click()
                    expect(page.locator('.ka-model')).to_be_visible()
                    page.locator('[data-focus-key=canvas-scene]').click()
                    page.locator('[data-focus-key=scene-restart]').click()
                    page.get_by_role('dialog').get_by_role('button',name='关闭',exact=True).click()
                with checks.case('PID positions '+str(width),width,height) as page:
                    opened(page,args.url,'#/learn/pid-proc')
                    item=catalog['pid-proc']
                    page.locator('.prediction .choices > button').nth(item['steps'][0]['predict']['answer']).click()
                    settled(page)
                    graph=page.locator('#model-slot')
                    obj=page.locator('.ka-model-svg:visible .ka-pid-device').nth(1)
                    before={'graph':position(page,graph),'svg':position(page,page.locator('.ka-model-svg:visible')),'object':position(page,obj),'action':position(page,page.get_by_test_id('run-step'))}
                    in_view(page,page.get_by_test_id('run-step'))
                    if width in (360,390):page.screenshot(path=str(checks.out/('pid-'+str(width)+'-before.png')),full_page=True)
                    page.get_by_test_id('run-step').click()
                    settled(page)
                    after={'graph':position(page,graph),'svg':position(page,page.locator('.ka-model-svg:visible')),'object':position(page,obj),'action':position(page,page.get_by_test_id('run-step')),'feedback':position(page,page.locator('.lesson-observation')),'next':position(page,page.locator('.step-nav button').last)}
                    checks.result['measurements'].append({'screen':'pid','width':width,'height':height,'before':before,'after':after})
                    in_view(page,page.locator('.lesson-observation'))
                    in_view(page,page.locator('.step-nav button').last)
                    if width in (360,390):page.screenshot(path=str(checks.out/('pid-'+str(width)+'-after.png')),full_page=True)
                    assert abs(after['graph']['document_y']-before['graph']['document_y'])<=20
                    assert abs(after['object']['document_y']-before['object']['document_y'])<=20
                with checks.case('lab positions '+str(width),width,height) as page:
                    opened(page,args.url,'#/labs/linux-container-stack/4')
                    figure=page.locator('.ka-trace')
                    obj=page.locator('.ka-trace .ka-trace-instrument').filter(has=page.locator('.ka-trace-instrument-name',has_text='桥端口'))
                    expect(obj).to_have_count(1)
                    art=obj.locator('.ka-trace-instrument-art svg')
                    expect(art).to_be_visible()
                    before={'graph':position(page,figure),'slot':position(page,page.locator('#trace-slot')),'object':position(page,obj),'object_svg':position(page,art)}
                    if width in (360,390):page.screenshot(path=str(checks.out/('lab-'+str(width)+'-before.png')),full_page=True)
                    page.locator('[data-focus-key=lab-next]').click()
                    expect(page.locator('[data-focus-key=lab-step-5]')).to_have_attribute('aria-current','step')
                    settled(page)
                    after={'graph':position(page,figure),'slot':position(page,page.locator('#trace-slot')),'object':position(page,obj),'object_svg':position(page,art),'next':position(page,page.locator('[data-focus-key=lab-next]'))}
                    checks.result['measurements'].append({'screen':'lab 4 to 5','width':width,'height':height,'before':before,'after':after})
                    observation=next(o for o in labs if o['id']=='linux-container-stack')
                    assert page.locator('.record-output').inner_text()==observation['steps'][5]['output']
                    in_view(page,page.locator('[data-focus-key=lab-next]'))
                    if width in (360,390):page.screenshot(path=str(checks.out/('lab-'+str(width)+'-after.png')),full_page=True)
            for width,height in [(320,640),(360,800),(390,844),(1440,600)]:
                with checks.case('commands and explanations '+str(width),width,height) as page:
                    for item_id in ('pid-proc','oci-bundle'):
                        item=catalog[item_id]
                        opened(page,args.url,'#/learn/'+item_id)
                        if item['steps'][0].get('predict'):
                            page.locator('.prediction .choices > button').nth(item['steps'][0]['predict']['answer']).click()
                        command=page.locator('.lesson-command')
                        command.locator('summary').click()
                        code=command.locator('code')
                        assert code.inner_text()==item['steps'][0]['command']
                        assert code.evaluate('e=>e.scrollHeight<=e.clientHeight+1')
                        separate(code,page.get_by_test_id('run-step'))
                        page.get_by_test_id('run-step').scroll_into_view_if_needed()
                        hit(page.get_by_test_id('run-step'))
                        page.get_by_test_id('run-step').click()
                        settled(page)
                        expect(command).to_have_attribute('open','')
                        checks.result['measurements'].append({'screen':'expanded command after run','item':item_id,'width':width,'height':height,'action':position(page,page.get_by_test_id('run-step')),'feedback':position(page,page.locator('.lesson-observation')),'next':position(page,page.locator('.step-nav button').last),'command':position(page,command)})
                        in_view(page,page.get_by_test_id('run-step'))
                        in_view(page,page.locator('.step-nav button').last)
                        separate(page.locator('.lesson-observation'),page.get_by_test_id('run-step'))
                        page.locator('.lesson-observation').scroll_into_view_if_needed()
                        settled(page)
                        header=page.locator('.site-header').bounding_box()
                        top=max(0,header['y']+header['height']) if header else 0
                        feedback=page.locator('.lesson-observation').bounding_box()
                        if feedback['y']<top:
                            page.mouse.wheel(0,feedback['y']-top-12)
                            settled(page)
                        in_view(page,page.locator('.lesson-observation'))
                        for selector in ('.action-body .feedback','.step-explanation'):
                            disclosure=page.locator(selector)
                            if disclosure.count():
                                disclosure.locator('summary').click()
                                expect(disclosure.locator('.prose')).to_be_visible()
                                assert disclosure.locator('.prose').evaluate('e=>e.scrollHeight<=e.clientHeight+1')
                                separate(disclosure,page.get_by_test_id('run-step'))
                        open_output(page)
                        assert page.locator('.terminal-result pre').inner_text()==item['steps'][0]['output']
                        page.get_by_test_id('run-step').click()
                        expect(command).to_have_attribute('open','')
                        for selector in ('.action-body .feedback','.step-explanation'):
                            if page.locator(selector).count():
                                expect(page.locator(selector)).to_have_attribute('open','')
                        if item_id=='pid-proc':
                            before_review=position(page,page.locator('#model-slot'))
                            def saved_events():
                                return page.evaluate("JSON.parse(localStorage.getItem('kube-atlas:v1:'+new URL('.',location.href).pathname)).attempts.find(a=>a.itemId==='pid-proc').events")
                            before_events=saved_events()
                            review=page.locator('.prediction-review')
                            review.locator('summary').click()
                            wrong=(item['steps'][0]['predict']['answer']+1)%len(item['steps'][0]['predict']['choices'])
                            choice=review.locator('.prediction .choices > button').nth(wrong)
                            choice.click()
                            expect(choice).to_be_focused()
                            expect(page.locator('.prediction-recap')).to_contain_text(item['steps'][0]['predict']['choices'][wrong])
                            expect(page.locator('.lesson-explanations .feedback > summary')).to_have_text('预测有误 · 看解释')
                            assert sum(e['type']=='execute' for e in saved_events())==sum(e['type']=='execute' for e in before_events)
                            assert saved_events()[-1]['type']=='predict' and saved_events()[-1]['data']=={'index':0,'choice':wrong}
                            review.locator('.prediction .choices > button').nth(item['steps'][0]['predict']['answer']).click()
                            expect(page.locator('.lesson-explanations .feedback > summary')).to_have_text('预测正确 · 看解释')
                            review.locator('summary').click()
                            settled(page)
                            after_review=position(page,page.locator('#model-slot'))
                            checks.result['measurements'].append({'screen':'prediction review close','width':width,'before':before_review,'after':after_review})
                            assert abs(after_review['document_y']-before_review['document_y'])<=20
                            assert page.locator('.terminal-result pre').inner_text()==item['steps'][0]['output']
                        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                        page.screenshot(path=str(checks.out/(item_id+'-expanded-'+str(width)+'.png')),full_page=True)
            for width,height in [(320,640),(390,844),(1440,600)]:
                with checks.case('19 lesson host frames '+str(width),width,height) as page:
                    for item_id in LESSONS:
                        item=catalog[item_id]
                        opened(page,args.url,'#/learn/'+item_id)
                        expect(page.locator('.ka-model-svg:visible[data-lesson-scene]')).to_have_attribute('data-lesson-scene',item_id)
                        assert page.locator('.ka-ls-role:visible').count()>=1
                        assert not page.locator('.ka-lesson-observation pre').count()
                        execute(page,item,0)
                        expect(page.locator('.ka-lesson-observation')).to_have_attribute('data-observed-step','0')
                        assert page.locator('.ka-lesson-observation pre').inner_text()==item['steps'][0]['output']
                        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                    item=catalog['hpa-pdb']
                    opened(page,args.url,'#/learn/hpa-pdb')
                    for i in range(len(item['steps'])):
                        before=position(page,page.locator('#model-slot'))
                        execute(page,item,i)
                        after=position(page,page.locator('#model-slot'))
                        if i==len(item['steps'])-1:
                            checks.result['measurements'].append({'screen':'HPA last step','width':width,'before':before,'after':after,'quiz':position(page,page.locator('#quiz')),'next':position(page,page.locator('.step-nav button').last)})
                            page.locator('.step-nav button').last.click()
                            expect(page.locator('#quiz')).to_be_focused()
                            in_view(page,page.locator('#quiz h3'))
            with checks.case('HPA last step 310',310,800) as page:
                item=catalog['hpa-pdb']
                opened(page,args.url,'#/learn/hpa-pdb')
                for i in range(len(item['steps'])):
                    before=position(page,page.locator('#model-slot'))
                    execute(page,item,i)
                after=position(page,page.locator('#model-slot'))
                checks.result['measurements'].append({'screen':'HPA last step','width':310,'height':800,'before':before,'after':after,'action':position(page,page.get_by_test_id('run-step')),'feedback':position(page,page.locator('.lesson-observation')),'quiz':position(page,page.locator('#quiz')),'next':position(page,page.locator('.step-nav button').last)})
                in_view(page,page.locator('.lesson-observation'))
                in_view(page,page.locator('.step-nav button').last)
                page.locator('.step-nav button').last.click()
                expect(page.locator('#quiz')).to_be_focused()
                in_view(page,page.locator('#quiz h3'))
            with checks.case('reader search terms') as page:
                opened(page,args.url)
                page.locator('#search-open').click()
                search=page.locator('#atlas-search')
                queries={'veth pair':{'veth-pair'},'copy_up':{'overlay-copy'},'WAL':{'etcd-watch'},'cgroups v2':{'cpu-quota','memory-oom'},'控制平面':{'pod-journey'},'网络策略':{'network-policy'},'服务不通':{'service-path','service-selector'},'DNS':{'dns-path','dns-delay'},'CRI':{'cri-sandbox','cri-timeout'}}
                for query,expected in queries.items():
                    search.fill(query)
                    expect(page.locator('.search-result')).not_to_have_count(0)
                    routes=page.locator('.search-result').evaluate_all('a=>a.map(e=>e.getAttribute("href").split("/").pop())')
                    assert expected.intersection(routes[:3]),(query,routes)
                command=catalog['pid-proc']['steps'][0]['command']
                search.fill(command)
                expect(page.locator('.search-result').first).to_have_attribute('href','#/learn/pid-proc')
                old=page.url
                search.dispatch_event('compositionstart')
                search.fill('网络策略')
                search.dispatch_event('keydown',{'key':'Enter','isComposing':True,'keyCode':229})
                assert page.url==old
                search.dispatch_event('compositionend')
                search.press('ArrowDown')
                active=page.locator('.search-result[aria-current=true]')
                target=active.get_attribute('href')
                search.press('Enter')
                expect(page).to_have_url(args.url+target)
            with checks.case('lesson keyboard with storage denied',390,844,blocked=True) as page:
                opened(page,args.url,'#/learn/ns-handles')
                choice=page.locator('.ka-model [data-ka-set=pick][data-ka-val="1"]')
                choice.press('Space')
                expect(choice).to_have_attribute('aria-checked','true')
                choice.press('ArrowRight')
                expect(page.locator('.ka-model [data-ka-set=pick][data-ka-val="2"]')).to_be_focused()
                expect(page.locator('.ka-model [data-ka-set=pick][data-ka-val="2"]')).to_have_attribute('aria-checked','true')
                expect(page.locator('.workbench-bottom')).to_contain_text('已运行 0 /')
                execute(page,catalog['ns-handles'],0)
                expect(page.locator('#storage-warning')).to_be_visible()
                assert page.locator('.ka-lesson-observation pre').inner_text()==catalog['ns-handles']['steps'][0]['output']
            with checks.case('lesson module failure, rapid navigation and refresh') as page:
                rejected=[]
                def hold_lesson(route):
                    if urlsplit(route.request.url).path.endswith('/models/lesson-scenes.js'):
                        rejected.append(route.request.url)
                        route.abort()
                    else:route.continue_()
                page.route('**/*',hold_lesson)
                page.goto(args.url+'#/learn/ns-handles',wait_until='networkidle')
                assert len(rejected)==1
                page.locator('[data-nav=courses]').click()
                page.locator('.catalog-card[href="#/learn/hpa-pdb"]').click()
                page.unroute('**/*',hold_lesson)
                expect(page.get_by_role('button',name='刷新重试原理图',exact=True)).to_be_visible()
                execute(page,catalog['hpa-pdb'],0)
                assert page.locator('.lesson-observation').is_visible()
                page.get_by_role('button',name='刷新重试原理图',exact=True).click()
                page.wait_for_load_state('networkidle')
                expect(page.locator('.ka-model-svg:visible[data-lesson-scene]')).to_have_attribute('data-lesson-scene','hpa-pdb')
                assert page.url.endswith('#/learn/hpa-pdb')
                assert page.locator('.ka-lesson-observation pre').inner_text()==catalog['hpa-pdb']['steps'][0]['output']
            with checks.case('all 40 lesson graph entrances',390,844) as page:
                for item in catalog.values():
                    opened(page,args.url,'#/learn/'+item['id'])
                    graph_round_trip(page,checks,item['id'])
            for width,height in [(320,640),(360,800),(390,844)]:
                with checks.case('PID keyboard graph return '+str(width),width,height) as page:
                    opened(page,args.url,'#/learn/pid-proc')
                    graph_round_trip(page,checks,'pid-proc',keyboard=True)
                    execute(page,catalog['pid-proc'],0)
                    details=page.locator('.graph-details')
                    if details.get_attribute('open') is not None:details.locator('summary').click()
                    graph_round_trip(page,checks,'pid-proc',keyboard=True)
                    expect(page.locator('.lesson-observation')).to_be_visible()
                    in_view(page,page.locator('.lesson-observation'))
                    page.set_viewport_size({'width':1440,'height':600})
                    expect(page.locator('[data-lesson-jump]')).to_have_count(0)
                    page.set_viewport_size({'width':width,'height':height})
                    expect(page.locator('[data-lesson-jump]')).to_have_count(2)
            with checks.case('cold startup keeps first input and saved work') as page:
                opened(page,args.url)
                page.get_by_test_id('run-probe').click()
                page.get_by_role('button',name='记笔记',exact=True).click()
                page.locator('#notes').fill('cold-start note')
                key=page.evaluate("'kube-atlas:v1:'+new URL('.',location.href).pathname")
                original=page.evaluate('k=>localStorage.getItem(k)',key)
                page.add_init_script("""window.loadingWrites=[];window.loadingWarnings=[];
                    const originalSet=Storage.prototype.setItem;
                    Storage.prototype.setItem=function(k,v){if(k.startsWith('kube-atlas:v1:'))window.loadingWrites.push(v);return originalSet.call(this,k,v)};
                    new MutationObserver(()=>{for(const id of ['notice','storage-warning']){const n=document.getElementById(id);if(n&&!n.hidden&&n.textContent.trim())window.loadingWarnings.push(n.textContent)}}).observe(document,{childList:true,subtree:true,attributes:true,characterData:true});""")
                held=[]
                def pending(route):
                    if urlsplit(route.request.url).path.split('/')[-1] in {'kernel.json','runtime.json','cluster.json','incidents.json'}:
                        held.append(route)
                    else:route.continue_()
                page.route('**/*',pending)
                page.reload(wait_until='domcontentloaded')
                expect(page.locator('main .loading')).to_be_visible()
                page.locator('[data-nav=courses]').click()
                page.locator('[data-nav=records]').click()
                page.locator('#search-open').click()
                page.locator('#atlas-search').fill('veth pair')
                assert page.evaluate('k=>localStorage.getItem(k)',key)==original
                assert not page.evaluate('window.loadingWrites')
                for route in held:route.continue_()
                page.unroute('**/*',pending)
                page.wait_for_load_state('networkidle')
                expect(page.locator('#atlas-search')).to_have_value('veth pair')
                expect(page.locator('.search-result').first).to_have_attribute('href','#/learn/veth-pair')
                page.locator('#atlas-search').press('Escape')
                expect(page.locator('main')).to_have_attribute('data-screen','records')
                assert page.url.endswith('#/records')
                import json
                current=page.evaluate('k=>JSON.parse(localStorage.getItem(k))',key)
                assert current['attempts']==json.loads(original)['attempts'] and current['active']==json.loads(original)['active']
                assert not page.evaluate('window.loadingWarnings')
        finally:
            checks.finish()


if __name__=='__main__':
    run()
