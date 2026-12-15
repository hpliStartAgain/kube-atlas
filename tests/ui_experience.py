#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Check the equipment workbench through visible controls on disposable profiles."""
import argparse
from contextlib import contextmanager
import traceback
import json
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', required=True)
    parser.add_argument('--artifacts', type=Path, required=True)
    args = parser.parse_args()
    args.artifacts.mkdir(parents=True, exist_ok=True)
    results, errors, forbidden, failures, measurements = [], [], [], [], []
    origin = urlsplit(args.url).netloc
    with sync_playwright() as driver:
        browser = driver.chromium.launch(headless=True)
        contexts = []

        def profile(width=1440, height=900, reduced='reduce', blocked=False):
            context = browser.new_context(viewport={'width': width, 'height': height},
                                          reduced_motion=reduced, accept_downloads=True)
            contexts.append(context)
            if blocked:
                context.add_init_script("Storage.prototype.getItem=function(){throw new DOMException('blocked','SecurityError')};Storage.prototype.setItem=function(){throw new DOMException('blocked','SecurityError')};")
            page = context.new_page()
            page.set_default_timeout(6000)
            page.set_default_navigation_timeout(12000)
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('request', lambda r: forbidden.append(r.url)
                    if urlsplit(r.url).netloc != origin or r.method != 'GET' else None)
            return page

        def opened(page, route=''):
            page.goto(args.url + route)
            page.wait_for_load_state('networkidle')
            expect(page.locator('main[data-screen]')).to_have_count(1)

        def saved(page):
            return page.evaluate("JSON.parse(localStorage.getItem('kube-atlas:v1:'+new URL('.',location.href).pathname))")

        def events(page):
            return saved(page)['attempts'][0]['events']

        def phase(page, name):
            page.locator('[data-focus-key=phase-' + name + ']').click()

        def select(page, probe_id):
            page.locator('.probe-list [data-probe-id="' + probe_id + '"]').click()
            expect(page.locator('.probe-list [aria-pressed=true]')).to_have_attribute('data-probe-id', probe_id)

        def raw(page, expected):
            disclosure = page.locator('.raw-output')
            if disclosure.get_attribute('open') is None:
                disclosure.locator('summary').click()
            expect(disclosure.locator('pre')).to_be_visible()
            assert disclosure.locator('pre').inner_text() == expected

        def probe(page, item, probe_id, after=False):
            select(page, probe_id)
            source = next(p for p in item['probes'] if p['id'] == probe_id)
            expect(page.locator('.probe-title')).to_have_text(source['label'])
            page.get_by_test_id('run-probe').click()
            expect(page.locator('.probe-feedback')).to_have_attribute('data-probe-id', probe_id)
            expect(page.locator('.terminal-result')).to_have_attribute('data-probe-id', probe_id)
            raw(page, source['after' if after else 'before'])

        def principle(page):
            page.locator('[data-focus-key=section-principle]').click()

        def back(page):
            page.locator('[data-focus-key=reading-return]').click()

        def model(page):
            page.locator('[data-focus-key=canvas-principle]').press('Enter')
            graph = page.locator('.graph-details')
            if graph.get_attribute('open') is None:
                graph.locator('summary').click()
            expect(page.locator('.ka-model')).to_be_visible()

        def passed(label):
            results.append(label)
            print('PASS', label, flush=True)
            (args.artifacts / 'experience-results.json').write_text(json.dumps(
                {'passed': results, 'page_errors': errors, 'forbidden_requests': forbidden, 'failures': failures, 'measurements': measurements}, ensure_ascii=False, indent=2))

        @contextmanager
        def scenario(label):
            start = len(contexts)
            try:
                yield
            except Exception:
                failure = {'scenario':label, 'error':traceback.format_exc()}
                failures.append(failure)
                for context in contexts[start:]:
                    for current in context.pages:
                        if not current.is_closed():
                            filename = 'failure-' + str(len(failures))
                            current.screenshot(path=str(args.artifacts/(filename+'.png')), full_page=True)
                            (args.artifacts/(filename+'.txt')).write_text(current.locator('body').inner_text())
                            failure['screenshot'] = filename+'.png'
                print('FAIL', label, failure['error'], flush=True)
            finally:
                for context in contexts[start:]:
                    context.close()
                (args.artifacts / 'experience-results.json').write_text(json.dumps(
                    {'passed':results,'failures':failures,'page_errors':errors,'forbidden_requests':forbidden,'measurements':measurements},ensure_ascii=False,indent=2))

        try:
            page = profile()
            opened(page)
            cases = page.request.get(args.url + 'data/incidents.json').json()
            service = next(c for c in cases if c['id'] == 'service-selector')
            pid = next(c for c in page.request.get(args.url + 'data/kernel.json').json() if c['id'] == 'pid-proc')
            labs = page.request.get(args.url + 'data/observations.json').json()
            page.context.close()

            for first, second in [('pods', 'svc'), ('svc', 'pods'), ('request', 'direct')]:
                with scenario('observation '+first+' then '+second):
                    page = profile()
                    opened(page)
                    expect(page.locator('.atlas-scene [data-scene-object]')).to_have_count(5)
                    original = events(page)
                    page.locator('.atlas-scene [data-scene-object="4"]').press('Enter')
                    assert not any(e['type'] in ('probe', 'modelProbe') for e in events(page)[len(original):])
                    assert not page.locator('.probe-feedback, .terminal-result').count()
                    for probe_id in (first, second):
                        select(page, probe_id)
                        assert not page.locator('.probe-feedback, .terminal-result').count()
                        principle(page)
                        expect(page.locator('.reading-context')).to_have_attribute('data-probe-id', probe_id)
                        expect(page.locator('.reading-pending')).to_be_visible()
                        assert not page.locator('.reading-evidence').count()
                        back(page)
                        probe(page, service, probe_id)
                    if first in ('pods', 'svc'):
                        scene = page.locator('.atlas-scene').inner_text()
                        assert 'app=api' in scene and 'app=web' in scene
                    assert len([e for e in events(page) if e['type'] == 'probe']) == 2
                    select(page, first)
                    raw(page, next(p for p in service['probes'] if p['id'] == first)['before'])
                    principle(page)
                    assert page.locator('.reading-evidence pre').text_content() == next(p for p in service['probes'] if p['id'] == first)['before']
                    back(page)
                    page.context.close()
                    passed('selected observation and reading context: ' + first + ' then ' + second)

            with scenario('fresh verification and restart'):
                page = profile()
                opened(page)
                for probe_id in service['required']:
                    probe(page, service, probe_id)
                phase(page, 'diagnosis')
                page.locator('.action-body .choices > button').nth(next(i for i,h in enumerate(service['hypotheses']) if not h['correct'])).click()
                expect(page.locator('.feedback')).to_contain_text('这项判断还不成立')
                phase(page, 'repair')
                page.locator('.action-body .choices > button').nth(next(i for i,f in enumerate(service['fixes']) if not f['correct'])).click()
                expect(page.locator('.feedback')).to_contain_text('没有改动')
                phase(page, 'diagnosis')
                page.locator('.action-body .choices > button').nth(next(i for i,h in enumerate(service['hypotheses']) if h['correct'])).click()
                phase(page, 'repair')
                page.locator('.action-body .choices > button').nth(next(i for i,f in enumerate(service['fixes']) if f['correct'])).click()
                expect(page.locator('[data-focus-key=phase-verify]')).to_have_attribute('aria-current', 'step')
                for probe_id in reversed(service['verify']):
                    select(page, probe_id)
                    assert not page.locator('.probe-feedback, .terminal-result').count()
                    principle(page)
                    expect(page.locator('.reading-pending')).to_be_visible()
                    assert not page.locator('.reading-evidence').count()
                    back(page)
                    probe(page, service, probe_id, after=True)
                    if probe_id == service['verify'][-1]:
                        assert not page.locator('.completion').count()
                expect(page.locator('.completion')).to_be_visible()
                for probe_id in service['verify']:
                    select(page, probe_id)
                    raw(page, next(p for p in service['probes'] if p['id'] == probe_id)['after'])
                page.get_by_role('button', name='记笔记', exact=True).click()
                page.locator('#notes').fill('逐项复查后保留旧判断。')
                page.locator('[data-focus-key=section-experiment]').click()
                old = saved(page)['attempts'][0]
                page.locator('[data-focus-key=scene-restart]').press('Enter')
                page.get_by_role('button', name='开始新练习', exact=True).click()
                current = saved(page)
                assert current['attempts'][0] == old and len(current['attempts']) == 2
                assert current['active'][service['id']] != old['id']
                assert not page.locator('.completion, .terminal-result').count()
                page.context.close()
                passed('wrong choices, fresh verification in reverse order, selected output, notes and restart')

            for item_id in ('missing-rule', 'cri-timeout', 'policy-deny', 'cni-fail', 'dns-delay'):
                with scenario('topology '+item_id):
                    page = profile()
                    item = next(c for c in cases if c['id'] == item_id)
                    opened(page, '#/case/' + item_id)
                    model(page)
                    labels = [edge['label'] for edge in item['topology']['edges'] if edge.get('label')]
    
                    def unrevealed():
                        html = page.locator('.ka-model').inner_html()
                        assert all(label not in html for label in labels), item_id
    
                    unrevealed()
                    for n in range(len(item['nodes'])):
                        page.locator('[data-ka-set=pick][data-ka-val="' + str(n) + '"]').click()
                        forward = page.locator('[data-ka-op=fwd]')
                        if forward.count() and forward.is_enabled():
                            forward.click()
                        unrevealed()
                    for probe_id in item['required']:
                        probe(page, item, probe_id)
                        unrevealed()
                    phase(page, 'diagnosis')
                    page.locator('.action-body .choices > button').nth(next(i for i,h in enumerate(item['hypotheses']) if h['correct'])).click()
                    phase(page, 'repair')
                    page.locator('.action-body .choices > button').nth(next(i for i,f in enumerate(item['fixes']) if f['correct'])).click()
                    unrevealed()
                    principle(page)
                    page.locator('.debrief > summary').click()
                    expect(page.locator('.debrief')).to_contain_text(item['debrief']['cause'])
                    back(page)
                    html = page.locator('.ka-model').inner_html()
                    assert all(label in html for label in labels), item_id
                    page.context.close()
                    passed('topology disclosure boundary: ' + item_id)

            for width, height in [(360,800),(390,844),(1280,720),(1440,600)]:
                with scenario(f'viewport {width}x{height}'):
                    page = profile(width, height)
                    opened(page)
                    scene = page.locator('.atlas-scene')
                    scene.wait_for()
                    before = scene.bounding_box()['y'] + page.evaluate('scrollY')
                    action = page.get_by_test_id('run-probe')
                    box = action.bounding_box()
                    measurements.append({'width':width,'height':height,'stage':'before action','action':box,'scene_doc_y':before,'scroll_y':page.evaluate('scrollY')})
                    assert 0 <= box['y'] and box['y'] + box['height'] <= height, (width,box)
                    action.press('Space')
                    summary = page.locator('.probe-feedback')
                    expect(summary).to_be_visible()
                    after = scene.bounding_box()['y'] + page.evaluate('scrollY')
                    assert abs(after-before) <= 20
                    box = summary.bounding_box()
                    measurements.append({'width':width,'height':height,'stage':'after action','summary':box,'scene_doc_y':after,'displacement':after-before,'scroll_y':page.evaluate('scrollY')})
                    assert 0 <= box['y'] and box['y'] + box['height'] <= height, (width,box)
                    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                    opened(page, '#/learn/pid-proc')
                    first = pid['steps'][0]
                    expect(page.get_by_test_id('run-step')).to_be_disabled()
                    page.locator('.prediction .choices > button').nth(first['predict']['answer']).press('Space')
                    action = page.get_by_test_id('run-step')
                    box = action.bounding_box()
                    assert 0 <= box['y'] and box['y'] + box['height'] <= height, (width,box)
                    action.press('Enter')
                    expect(page.locator('.lesson-observation')).to_be_visible()
                    page.locator('.lesson-progress button').first.press('ArrowRight')
                    expect(page.locator('[data-focus-key=lesson-step-1]')).to_be_focused()
                    page.context.close()
                    passed(f'{width}x{height}: viewport evidence, stable scene and keyboard lesson')

            with scenario('search and input method'):
                page = profile()
                opened(page)
                page.locator('#search-open').click()
                search = page.locator('#atlas-search')
                search.fill('Service')
                expect(page.locator('.search-result')).not_to_have_count(0)
                links = page.locator('.search-result').evaluate_all('a=>a.map(x=>x.getAttribute("href"))')
                assert any('/learn/' in a for a in links) and any('/case/' in a for a in links) and any('/labs/' in a for a in links)
                old_url = page.url
                search.dispatch_event('compositionstart')
                search.dispatch_event('keydown', {'key':'Enter','isComposing':True,'keyCode':229})
                assert page.url == old_url and page.locator('dialog').count() == 1
                search.dispatch_event('compositionend')
                search.press('End')
                active = page.locator('.search-result[aria-current=true]')
                expect(active).to_be_visible()
                assert search.get_attribute('aria-activedescendant') == active.get_attribute('id')
                box, frame = active.bounding_box(), page.locator('.search-results').bounding_box()
                assert frame['y'] <= box['y'] and box['y'] + box['height'] <= frame['y'] + frame['height'] + 1
                search.fill('没有这个检索词zzzz')
                search.press('ArrowDown')
                search.press('Enter')
                assert page.url == old_url
                search.press('Escape')
                expect(page.locator('#search-open')).to_be_focused()
                page.context.close()
                passed('search categories, visible active result, IME, empty result and Escape focus')

            with scenario('lab keyboard and recovery'):
                page = profile()
                opened(page, '#/labs/linux-container-stack/4')
                observation = next(o for o in labs if o['id']=='linux-container-stack')
                for index in (4,5,6):
                    current = page.locator('[data-focus-key=lab-step-' + str(index) + ']')
                    current.press('Enter')
                    expect(current).to_have_attribute('aria-current','step')
                    expect(page.locator('.ka-trace')).to_have_count(1)
                    assert page.locator('.record-output').inner_text() == observation['steps'][index]['output']
                    assert page.url.endswith('/'+str(index))
                    assert not page.locator('.ka-trace-stages, .ka-trace-assembly-stages').count()
                current.press('ArrowLeft')
                expect(page.locator('[data-focus-key=lab-step-5]')).to_be_focused()
                page.reload(wait_until='networkidle')
                assert page.url.endswith('/5') and page.locator('.record-output').inner_text() == observation['steps'][5]['output']
                page.context.close()
                passed('single lab navigation, keyboard, blocked request, recovery, deep link and reload')

            for blocked in (False,True):
                with scenario(f'theme blocked={blocked}'):
                    page = profile(blocked=blocked)
                    opened(page)
                    if not blocked:
                        archive = saved(page)
                        main = page.locator('main').element_handle()
                    theme = page.locator('html').get_attribute('data-theme')
                    assert theme == 'dark'
                    page.locator('#theme-toggle').click()
                    expect(page.locator('html')).to_have_attribute('data-theme','light')
                    if not blocked:
                        assert saved(page) == archive and main.evaluate('e=>e===document.querySelector("main")')
                        page.reload(wait_until='networkidle')
                        expect(page.locator('html')).to_have_attribute('data-theme','light')
                    page.context.close()
                    passed('default theme, persistent preference, independent archive and storage denial '+str(blocked))

            for asset, route, fallback in [('scene.js','', '.probe-list'),('explore.js','#/courses','.catalog-card')]:
                with scenario('module '+asset):
                    page = profile()
                    page.route('**/*', lambda r: r.abort() if urlsplit(r.request.url).path.endswith('/'+asset) else r.continue_())
                    opened(page, route)
                    expect(page.locator(fallback).first).to_be_visible()
                    if asset=='scene.js':
                        page.get_by_test_id('run-probe').click()
                        raw(page, service['probes'][0]['before'])
                        model(page)
                    else:
                        page.locator('.catalog-card').first.click()
                        expect(page.get_by_test_id('run-step')).to_be_visible()
                    page.unroute('**/*')
                    page.reload(wait_until='networkidle')
                    assert not page.locator('.scene-fallback').count()
                    page.context.close()
                    passed('module failure and reload recovery: '+asset)
            for width in (1440, 390):
                with scenario(f'canvas pointer {width}'):
                    page = profile(width)
                    opened(page)
                    page.locator('[data-focus-key=canvas-principle]').click(timeout=2000)
                    expect(page.locator('.ka-model')).to_be_visible()
                    passed(f'canvas switch accepts pointer at {width}')

            for width in (1440,390):
                with scenario(f'restart pointer {width}'):
                    page=profile(width)
                    opened(page)
                    page.locator('[data-focus-key=scene-restart]').click(timeout=2000)
                    expect(page.get_by_role('dialog')).to_be_visible()
                    page.get_by_role('button',name='关闭',exact=True).click()
                    passed(f'restart accepts pointer at {width}')

            with scenario('comparison pointer after return'):
                page=profile()
                opened(page,'#/learn/ns-handles')
                page.get_by_test_id('open-comparison').click(timeout=2000)
                page.get_by_test_id('close-comparison').click()
                page.get_by_test_id('open-comparison').click(timeout=2000)
                expect(page.locator('#compare-title')).to_be_visible()
                passed('comparison pointer before and after returning')

            for motion in ('reduce', 'no-preference'):
                with scenario('motion '+motion):
                    page = profile(reduced=motion)
                    opened(page)
                    scene = page.locator('.atlas-scene').element_handle()
                    page.locator('.atlas-scene [data-scene-object="3"]').press('Space')
                    assert not any(e['type']=='probe' for e in events(page))
                    for n in range(2):
                        page.get_by_test_id('run-probe').press('Enter')
                        expect(page.locator('.probe-feedback')).to_have_attribute('data-probe-id','pods')
                        assert scene.evaluate('e=>e===document.querySelector(".atlas-scene")')
                        assert len([e for e in events(page) if e['type']=='probe'])==n+1
                    animations = page.locator('.atlas-scene').evaluate('e=>e.getAnimations({subtree:true}).map(a=>({infinite:!Number.isFinite(a.effect.getComputedTiming().iterations),duration:a.effect.getComputedTiming().duration}))')
                    assert all(not a['infinite'] for a in animations)
                    if motion=='reduce': assert all(a['duration']<=1 for a in animations)
                    raw(page,service['probes'][0]['before'])
                    opened(page,'#/courses')
                    assert not scene.evaluate('e=>e.isConnected')
                    page.context.close()
                    passed('repeated probe, persistent scene and finite feedback '+motion)

            with scenario('command input method and keyboard execution'):
                page=profile()
                opened(page)
                command=page.locator('#command-input')
                command.fill(service['probes'][0]['command'])
                before=events(page)
                prevented=command.evaluate("el=>!el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,keyCode:229,bubbles:true,cancelable:true}))")
                assert prevented and events(page)==before
                command.press('Enter')
                assert len([e for e in events(page) if e['type']=='probe'])==1
                raw(page,service['probes'][0]['before'])
                passed('IME confirmation does not run the command; subsequent Enter does')

            with scenario('all observation steps and refresh'):
                page=profile()
                for observation in labs:
                    opened(page,'#/labs/'+observation['id']+'/0')
                    for index,step in enumerate(observation['steps']):
                        page.locator('[data-focus-key=lab-step-'+str(index)+']').press('Enter')
                        expect(page.locator('.ka-trace')).to_have_count(1)
                        expect(page.locator('.observation-steps [aria-current=step]')).to_have_attribute('data-focus-key','lab-step-'+str(index))
                        assert page.locator('.record-output').inner_text()==step['output']
                        assert page.locator('article > pre.light-code').inner_text()=='$ '+step['command']
                        assert page.url.endswith('/'+str(index))
                    page.reload(wait_until='networkidle')
                    assert page.locator('.record-output').inner_text()==observation['steps'][-1]['output']
                passed('all 15 observations and 60 steps retain exact command/output and selected deep link')

            with scenario('navigation before data and explorer load'):
                page = profile()
                held=[]
                names={'kernel.json','runtime.json','cluster.json','incidents.json'}
                def hold_data(route):
                    if urlsplit(route.request.url).path.split('/')[-1] in names: held.append(route)
                    else: route.continue_()
                page.route('**/*',hold_data)
                page.goto(args.url,wait_until='domcontentloaded')
                expect(page.locator('main .loading')).to_be_visible()
                page.locator('[data-nav=courses]').click()
                page.locator('[data-nav=records]').click()
                page.locator('#search-open').click()
                page.locator('#atlas-search').fill('Service')
                for route in held: route.continue_()
                page.unroute('**/*',hold_data)
                page.wait_for_load_state('networkidle')
                expect(page.locator('.search-result')).not_to_have_count(0)
                page.locator('#atlas-search').press('Escape')
                expect(page.locator('main')).to_have_attribute('data-screen','records')
                assert page.url.endswith('#/records') and not saved(page)['attempts']
                pending=[]
                page.route('**/*',lambda r:pending.append(r) if urlsplit(r.request.url).path.endswith('/explore.js') else r.continue_())
                page.locator('[data-nav=courses]').click()
                expect(page.locator('.catalog-card')).to_have_count(40)
                page.locator('[data-nav=records]').click()
                for route in pending:route.continue_()
                page.unroute('**/*')
                page.wait_for_load_state('networkidle')
                expect(page.locator('main')).to_have_attribute('data-screen','records')
                assert not saved(page)['attempts']
                page.context.close()
                passed('data/search/explorer completion preserves last destination and empty archive')
            assert not failures, failures
            assert not errors, errors
            assert not forbidden, forbidden
        except Exception:
            if 'page' in locals() and not page.is_closed():
                page.screenshot(path=str(args.artifacts/'failure.png'), full_page=True)
                (args.artifacts/'failure-visible.txt').write_text(page.locator('body').inner_text())
            raise
        finally:
            browser.close()


if __name__ == '__main__':
    run()
