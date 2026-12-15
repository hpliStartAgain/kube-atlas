#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Verify independent evidence disclosure on real case models."""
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
    passed = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        for width in (1440, 360):
            ctx = browser.new_context(viewport={'width': width, 'height': 900 if width > 800 else 800})
            page = ctx.new_page()
            page.goto(args.url)
            page.wait_for_load_state('networkidle')
            incidents = page.evaluate("fetch('./data/incidents.json').then(r=>r.json())")
            service = next(i for i in incidents if i['id'] == 'service-selector')
            page.get_by_test_id('run-probe').click()
            if not page.locator('.graph-details').get_attribute('open') == '':
                page.locator('.graph-details summary').click()
            assert '未查' in page.locator('[data-ka-read="available"] dd').inner_text()
            assert not page.get_by_role('radio', name='app=web', exact=True).count()
            assert 'selector app=api' not in page.locator('.ka-model').inner_text()
            page.get_by_role('button', name='诊断', exact=True).click()
            page.get_by_role('button', name=next(h['label'] for h in service['hypotheses'] if not h['correct']), exact=False).click()
            page.get_by_role('button', name='前往处置 →').click()
            page.get_by_role('button', name=next(f['label'] for f in service['fixes'] if not f['correct']), exact=False).click()
            assert '未查' in page.locator('[data-ka-read="available"] dd').inner_text()
            assert not page.get_by_role('radio', name='app=web', exact=True).count()
            passed.append(f'{width}: Service keeps uncollected definition and endpoints hidden after a probe and wrong attempts')
            page.get_by_role('button', name='取证', exact=True).click()
            for probe_id in ('svc', 'slice', 'request'):
                page.locator('#probe-select').select_option(probe_id)
                page.get_by_test_id('run-probe').click()
            page.get_by_role('button', name='诊断', exact=True).click()
            page.get_by_role('button', name=next(h['label'] for h in service['hypotheses'] if h['correct']), exact=False).click()
            page.get_by_role('button', name='前往处置 →').click()
            page.get_by_role('button', name=next(f['label'] for f in service['fixes'] if f['correct']), exact=False).click()
            assert '未查' in page.locator('[data-ka-read="available"] dd').inner_text()
            assert '未查' in page.locator('[data-ka-read="request"] dd').inner_text()
            page.get_by_role('button', name='取证', exact=True).click()
            page.locator('#probe-select').select_option('direct')
            page.get_by_test_id('run-probe').click()
            assert '未查' not in page.locator('[data-ka-read="direct"] dd').inner_text()
            assert '未查' in page.locator('[data-ka-read="request"] dd').inner_text()
            assert '未查' in page.locator('[data-ka-read="available"] dd').inner_text()
            page.locator('#probe-select').select_option('slice')
            page.get_by_test_id('run-probe').click()
            assert '2 个' in page.locator('[data-ka-read="selected"] dd').inner_text()
            assert '未查' in page.locator('[data-ka-read="available"] dd').inner_text()
            assert '未查' in page.locator('[data-ka-read="request"] dd').inner_text()
            observed = page.locator('.terminal-result').inner_text()
            page.get_by_role('tab', name='原理与讲解', exact=True).click()
            page.get_by_role('tab', name='调查现场', exact=True).click()
            assert observed == page.locator('.terminal-result').inner_text()
            passed.append(f'{width}: post-fix probes reveal independently, including optional direct check; principle navigation retains observation')
            generic = next(i for i in incidents if i['id'] == 'pending-fit')
            page.goto(args.url + '#/case/' + generic['id'])
            page.get_by_test_id('run-probe').wait_for()
            page.get_by_test_id('run-probe').click()
            expected = f"1 / {len(generic['nodes'])}"
            assert expected == page.locator('[data-ka-read="checked"] dd').inner_text()
            page.get_by_role('button', name='诊断', exact=True).click()
            page.get_by_role('button', name=next(h['label'] for h in generic['hypotheses'] if not h['correct']), exact=False).click()
            page.get_by_role('button', name='前往处置 →').click()
            page.get_by_role('button', name=next(f['label'] for f in generic['fixes'] if not f['correct']), exact=False).click()
            assert expected == page.locator('[data-ka-read="checked"] dd').inner_text()
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            passed.append(f'{width}: generic case reveals only the collected probe focus after wrong attempts')
            page.reload()
            page.wait_for_load_state('networkidle')
            if page.locator('.graph-details').get_attribute('open') is None:
                page.locator('.graph-details summary').click()
            actual = page.locator('[data-ka-read="checked"] dd').inner_text()
            assert expected == actual, f'{width} after reload: {actual}; {page.locator("#storage-warning").inner_text()}'
            page.screenshot(path=str(out / f'evidence-gating-{width}.png'), full_page=True)

            # Picking an object only navigates; it cannot grant evidence or start a simulation.
            page.locator('[data-ka-set="pick"][data-ka-val="2"]').click()
            assert expected == page.locator('[data-ka-read="checked"] dd').inner_text()
            page.locator('.ka-locate').first.click()
            assert page.locator('#probe-select').input_value() == 'describe'
            assert not page.locator('.mode-label.model-mode').count()
            assert expected == page.locator('[data-ka-read="checked"] dd').inner_text()
            page.get_by_test_id('run-probe').click()
            assert f"2 / {len(generic['nodes'])}" == page.locator('[data-ka-read="checked"] dd').inner_text()

            page.goto(args.url + '#/case/dns-delay')
            page.get_by_test_id('run-probe').wait_for()
            if page.locator('.graph-details').get_attribute('open') is None:
                page.locator('.graph-details summary').click()
            page.locator('[data-ka-key="op:fwd"]').click()
            page.locator('[data-ka-set="pick"][data-ka-val="1"]').click()
            assert '0 / 5' == page.locator('[data-ka-read="checked"] dd').inner_text()
            assert '同源端口并发查询' not in page.locator('.ka-model').inner_text()
            assert not page.locator('.mode-label.model-mode').count()
            page.reload(wait_until='networkidle')
            if page.locator('.graph-details').get_attribute('open') is None:
                page.locator('.graph-details summary').click()
            assert '1 / ' in page.locator('.ka-model-stepno').inner_text()
            assert '0 / 5' == page.locator('[data-ka-read="checked"] dd').inner_text()
            assert page.locator('.ka-locate').count() >= 2
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            passed.append(f'{width}: diagram navigation keeps the investigation active; only probes add evidence')
            page.goto(args.url + '#/learn/ns-handles')
            page.get_by_test_id('run-step').wait_for()
            if page.locator('.graph-details').get_attribute('open') is None:
                page.locator('.graph-details summary').click()
            page.locator('[data-ka-key="pick=3"]').click()
            page.locator('.ka-locate').filter(has_text='定位第 3 步').click()
            assert '已操作 0 / 5' in page.locator('.workbench-bottom').inner_text()
            assert not page.locator('.mode-label.model-mode, .terminal-result pre, [data-testid="run-step"]').count()
            assert 'STEP 03' in page.locator('.lesson-step-head').inner_text()
            page.reload(wait_until='networkidle')
            page.get_by_role('button', name='先做第 1 步 →', exact=True).click()
            page.get_by_test_id('run-step').click()
            assert '已操作 1 / 5' in page.locator('.workbench-bottom').inner_text()
            assert page.locator('.terminal-result pre').count() == 1
            page.locator('.lesson-progress button').nth(2).click()
            page.get_by_role('button', name='先做第 2 步 →', exact=True).click()
            assert 'STEP 02' in page.locator('.lesson-step-head').inner_text()
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            passed.append(f'{width}: lesson diagram previews a later step and returns to the first unfinished action')
            ctx.close()
        browser.close()
    (out / 'reveal-results.json').write_text(json.dumps({'passed': passed}, ensure_ascii=False, indent=2))
    for result in passed:
        print('PASS', result)


if __name__ == '__main__':
    run()
