#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Headless UI checks against a disposable HTTP origin. No host commands run.

Usage: python3 tests/ui_browser.py --url http://127.0.0.1:8769/kube-atlas/ --artifacts /absolute/private/output
"""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', required=True)
    parser.add_argument('--artifacts', required=True)
    args = parser.parse_args()
    out = Path(args.artifacts)
    out.mkdir(parents=True, exist_ok=True)
    results = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(viewport={'width': 1440, 'height': 900}, accept_downloads=True)
        page = context.new_page()
        errors, requests = [], []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda request: requests.append({'url': request.url, 'method': request.method}))
        page.goto(args.url)
        page.wait_for_load_state('networkidle')
        page.get_by_test_id('run-probe').wait_for()
        case = page.evaluate("fetch('./data/incidents.json').then(r=>r.json()).then(rows=>rows.find(x=>x.id==='service-selector'))")
        lesson = page.evaluate("fetch('./data/kernel.json').then(r=>r.json()).then(rows=>rows.find(x=>x.id==='pid-proc'))")
        page.evaluate("localStorage.setItem('unrelated-site:sentinel','protected')")
        key = page.evaluate("'kube-atlas:v1:'+new URL('.',location.href).pathname")

        def check(name, fn):
            fn()
            results.append(name)
            print('PASS', name)

        def state():
            return page.evaluate("key=>JSON.parse(localStorage.getItem(key))", key)

        def probe(probe_id):
            page.locator('#probe-select').select_option(probe_id)
            page.get_by_test_id('run-probe').click()

        def first_action():
            box = page.get_by_test_id('run-probe').bounding_box()
            assert box and box['y'] + box['height'] < 900
            page.screenshot(path=str(out / 'desktop-initial.png'), full_page=True)
        check('desktop first operation visible', first_action)
        page.locator('#command-input').fill('touch /should-never-run')
        page.get_by_role('button', name='执行', exact=True).click()
        assert '未识别' in page.locator('#notice').inner_text()
        check('unknown command changes no evidence', lambda: None if not state()['attempts'][0]['events'] else (_ for _ in ()).throw(AssertionError()))

        for probe_id in reversed(case['required']):
            probe(probe_id)
        page.get_by_role('button', name='诊断', exact=True).click()
        wrong = next(x for x in case['hypotheses'] if not x['correct'])
        page.get_by_role('button', name=wrong['label'], exact=False).click()
        assert '还不能成立' in page.locator('.feedback').inner_text()
        page.get_by_role('button', name='前往处置 →').click()
        wrong_fix = next(x for x in case['fixes'] if not x['correct'])
        page.get_by_role('button', name=wrong_fix['label'], exact=False).click()
        assert '未采用' in page.locator('.feedback').inner_text()
        page.get_by_role('button', name='诊断', exact=True).click()
        page.get_by_role('button', name=next(x['label'] for x in case['hypotheses'] if x['correct']), exact=False).click()
        page.get_by_role('button', name='前往处置 →').click()
        page.get_by_role('button', name=next(x['label'] for x in case['fixes'] if x['correct']), exact=False).click()
        assert not page.locator('.completion').count()
        for probe_id in case['verify']:
            probe(probe_id)
        page.locator('.completion').wait_for()
        check('free evidence, wrong diagnosis, failed fix, fresh dual verification', lambda: None)

        page.get_by_role('button', name='记笔记', exact=True).click()
        note = '<img src=x onerror=alert(1)> 记录证据\n下一步'
        page.locator('#notes').fill(note)
        page.get_by_role('link', name='课程地图', exact=True).click()
        page.locator('.catalog-card').filter(has=page.get_by_role('heading', name=lesson['title'], exact=True)).click()
        for index, step in enumerate(lesson['steps']):
            if index:
                page.get_by_role('button', name='下一步 →', exact=True).click()
            if step.get('predict'):
                page.locator('.prediction').get_by_role('button', name=step['predict']['choices'][(step['predict']['answer'] + 1) % len(step['predict']['choices'])], exact=True).click()
            page.get_by_test_id('run-step').click()
        assert not page.locator('.completion').count()
        page.locator('#quiz').get_by_role('button', name=lesson['quiz']['choices'][lesson['quiz']['answer']], exact=True).click()
        page.locator('.completion').wait_for()
        check('lesson completes only after operations, predictions and correct transfer', lambda: None)
        page.go_back()
        page.wait_for_load_state('networkidle')
        page.go_forward()
        page.wait_for_load_state('networkidle')
        page.reload()
        page.wait_for_load_state('networkidle')
        page.locator('.completion').wait_for()
        page.get_by_role('link', name='学习记录', exact=True).click()
        page.locator('.record-row').first.wait_for()
        assert page.locator('.record-row').count() >= 2
        check('browser navigation and refresh restore progress', lambda: None)

        with page.expect_download() as download_info:
            page.get_by_role('button', name='导出 JSON', exact=True).click()
        archive_path = out / 'archive.json'
        download_info.value.save_as(str(archive_path))
        exported = json.loads(archive_path.read_text())
        assert any(a['notes'] == note for a in exported['attempts'])

        page.get_by_role('button', name='导入档案', exact=True).click()
        before = state()
        bad = json.loads(archive_path.read_text())
        bad['attempts'][0]['events'][0]['seq'] = 9
        page.locator('input[type=file]').set_input_files({'name': 'bad.json', 'mimeType': 'application/json', 'buffer': json.dumps(bad).encode()})
        page.get_by_text('事件序号或时间不连续。', exact=False).wait_for()
        page.get_by_role('button', name='确认恢复', exact=True).click()
        assert len(state()['attempts']) == len(before['attempts'])
        page.get_by_role('button', name='关闭', exact=True).click()
        assert page.evaluate("localStorage.getItem('unrelated-site:sentinel')") == 'protected'
        check('invalid import leaves attempts and foreign storage intact', lambda: None)

        clean = browser.new_context(viewport={'width': 390, 'height': 844})
        phone = clean.new_page()
        phone.goto(args.url + '#/records')
        phone.wait_for_load_state('networkidle')
        phone.get_by_role('button', name='导入档案', exact=True).click()
        phone.locator('input[type=file]').set_input_files(str(archive_path))
        phone.get_by_text('预检通过。', exact=False).wait_for()
        assert not phone.locator('.record-row').count()
        phone.get_by_role('button', name='确认恢复', exact=True).click()
        phone.wait_for_load_state('networkidle')
        phone.get_by_role('link', name='值班演练', exact=True).click()
        phone.locator('.catalog-card').filter(has=phone.get_by_role('heading', name=case['title'], exact=True)).click()
        phone.get_by_role('tab', name='本次记录', exact=True).click()
        assert phone.locator('#notes').input_value() == note
        assert phone.locator('img[src=x]').count() == 0
        check('confirmed import into empty browser restores note safely', lambda: None)
        phone.get_by_role('tab', name='调查现场', exact=True).click()
        phone.get_by_role('button', name='再练一次', exact=True).click()
        phone.get_by_role('button', name='开始重练', exact=True).click()
        assert not phone.locator('.completion').count()
        phone.get_by_role('link', name='学习记录', exact=True).click()
        phone.locator('.record-row').first.wait_for()
        assert phone.locator('.record-row').count() == len(exported['attempts']) + 1
        phone.goto(args.url)
        phone.wait_for_load_state('networkidle')
        # Use a fresh attempt with a focused first action on every viewport.
        phone.get_by_role('tab', name='调查现场', exact=True).click()
        for width, height in [(320, 640), (390, 844), (360, 800), (1280, 800), (1440, 600)]:
            phone.set_viewport_size({'width': width, 'height': height})
            assert phone.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'overflow at {width}'
            box = phone.get_by_test_id('run-probe').bounding_box()
            field = phone.locator('#probe-select').bounding_box()
            assert field and field['height'] >= 44, f'probe picker too small at {width}: {field}'
            assert box and box['y'] + box['height'] <= height, f'first action below fold at {width}: {box}'
            if width >= 821:
                phone.locator('#model-slot').wait_for(state='visible', timeout=3000)
            phone.screenshot(path=str(out / f'viewport-{width}x{height}.png'), full_page=True)
        check('320 through desktop expose a full-size picker and the first action', lambda: None)
        phone.set_viewport_size({'width': 390, 'height': 844})
        phone.locator('#model-slot').wait_for(state='hidden', timeout=3000)
        phone.locator('.graph-details summary').click()
        phone.locator('#model-slot').wait_for(state='visible', timeout=3000)
        phone.set_viewport_size({'width': 1280, 'height': 800})
        phone.locator('.graph-details summary').wait_for(state='hidden', timeout=3000)
        phone.set_viewport_size({'width': 390, 'height': 844})
        phone.locator('.graph-details summary').wait_for(state='visible', timeout=3000)
        assert phone.locator('#model-slot').is_visible()
        check('desktop always shows the model and a narrow viewport remembers its choice', lambda: None)

        page.get_by_role('link', name='复现实验', exact=True).click()
        if page.locator('.observations-grid a').count():
            page.locator('.observations-grid a').first.click()
            assert page.locator('#trace-slot').count()
            page.get_by_role('button', name='下一步 →', exact=True).click()
            page.wait_for_function("document.querySelector('main article h2')?.textContent.includes('2 /')")
            page.reload()
            page.wait_for_load_state('networkidle')
            assert '2 /' in page.locator('main article h2').inner_text()
            page.screenshot(path=str(out / 'observation-step.png'), full_page=True)
        check('observations expose step navigation and trace slot', lambda: None)
        page.keyboard.press('Meta+k')
        page.get_by_role('dialog').wait_for()
        page.get_by_role('searchbox', name='全站搜索').fill('EndpointSlice')
        assert page.locator('.search-result').count()
        page.keyboard.press('Escape')
        page.locator('dialog').wait_for(state='detached')
        assert not page.locator('dialog').count()
        check('keyboard search and Escape', lambda: None)
        assert not errors, errors
        assert not [r for r in requests if r['method'] != 'GET'], requests
        check('no JavaScript errors or write requests', lambda: None)
        (out / 'browser-results.json').write_text(json.dumps({'passed': results, 'errors': errors, 'requests': requests}, ensure_ascii=False, indent=2))
        context.close()
        clean.close()
        browser.close()
    print(f'{len(results)} browser checks passed')


if __name__ == '__main__':
    run()
