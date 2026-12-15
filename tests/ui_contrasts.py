#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Exercise all two-condition comparisons in a real browser, including recovery."""
import argparse
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright



from journeys import navigate, open_output, show_model

def deep(item):
    return '#/' + ('case/' if item['group'] == 'incidents' else 'learn/') + item['id']


def fit(page):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    overflow = page.locator('.compare-cell, .compare-result, .compare-entry, .compare-matrix th').evaluate_all(
        'nodes => nodes.filter(n => n.scrollWidth > n.clientWidth + 2 || n.scrollHeight > n.clientHeight + 2)'
        '.map(n => [n.className,n.innerText,n.clientWidth,n.scrollWidth,n.clientHeight,n.scrollHeight])'
    )
    assert not overflow, overflow


def exercise(page, base, item, width, out, sample):
    source = item['contrast']
    page.set_viewport_size({'width': width, 'height': 890})
    page.goto(base + deep(item))
    expect(page.locator('main h1')).to_have_text(item.get('question', item['title']))
    start = page.get_by_test_id('open-comparison')
    show_model(page)
    expect(page.locator('.ka-model')).to_have_count(1)
    if item['group'] == 'incidents':
        for key in item['required']:
            assert start.count() == 0
            assert source['question'] not in page.locator('main').inner_text()
            page.locator(f'.probe-list [data-probe-id=\"{key}\"]').click()
            page.get_by_test_id('run-probe').click()
    else:
        page.locator('.lesson-progress button').nth(1).click()
    expect(start).to_be_visible()
    fit(page)
    open_output(page)
    evidence = page.locator('.terminal-result').all_inner_texts()
    progress = page.locator('.workbench-bottom').inner_text()
    expect(start).to_be_visible()
    start.press('Enter')
    expect(page.locator('#compare-title')).to_have_text(source['question'])
    assert not page.locator('.terminal, .completion, .lesson-panel').count()
    expect(page.locator('.compare-matrix th[scope="row"]')).to_have_text(source['axes'][0]['choices'])
    expect(page.locator('.compare-matrix th[scope="col"]')).to_have_text(source['axes'][1]['choices'])
    for n, key in [(0, None), (1, 'ArrowRight'), (3, 'ArrowDown'), (2, 'ArrowLeft')]:
        if key:
            page.locator('.compare-cell[aria-pressed="true"]').press(key)
        result = source['cells'][n]
        active = page.locator('.compare-cell[aria-pressed="true"]')
        expect(active).to_have_attribute('data-cell', str(n))
        if key:
            expect(active).to_be_focused()
        expect(page.locator('.compare-actual')).to_have_text(result['signal'])
        expect(page.locator('.compare-why')).to_have_text(result['why'])
        expect(page.locator('.compare-check')).to_have_text(result['check'])
        if 'plot' in source:
            plot = source['plot']
            expect(page.locator('.compare-bars b')).to_have_text([
                str(s['values'][n]) + ' ' + plot['unit'] for s in plot['series']
            ])
        fit(page)
        if n == 1:
            page.locator('#compare-pin').click()
        if n == 3:
            expect(page.locator('.compare-reference strong')).to_have_text(source['cells'][1]['signal'])
            if sample:
                page.screenshot(path=str(out / (item['id'] + '.png')), full_page=True)
                page.reload()
                expect(page.locator('.compare-actual')).to_have_text(result['signal'])
                expect(page.locator('#combination-1')).to_have_class('compare-cell pinned')
    page.get_by_test_id('close-comparison').click()
    expect(start).to_be_focused()
    assert progress == page.locator('.workbench-bottom').inner_text()
    open_output(page)
    assert evidence == page.locator('.terminal-result').all_inner_texts()
    if item['group'] != 'incidents':
        expect(page.locator('.lesson-step-head')).to_contain_text('第 2 步')
    assert not page.locator('.completion').count()
    expect(start).to_be_visible()
    start.press('Enter')
    page.locator('#combination-3').click()
    page.locator('#compare-pin').click()
    page.locator('#combination-1').click()


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', required=True)
    parser.add_argument('--artifacts', type=Path, required=True)
    parser.add_argument('--engine', choices=('chromium', 'webkit', 'firefox'), default='chromium')
    args = parser.parse_args()
    out = args.artifacts
    out.mkdir(parents=True, exist_ok=True)
    errors = []
    manifest = []
    base = args.url.rstrip('/') + '/'
    with sync_playwright() as driver:
        browser = getattr(driver, args.engine).launch(headless=True)

        def profile():
            ctx = browser.new_context(reduced_motion='reduce', accept_downloads=True)
            page = ctx.new_page()
            page.set_default_timeout(7000)
            page.on('pageerror', lambda err: errors.append(str(err)))
            page.on('request', lambda r: errors.append(r.method) if r.method not in ('HEAD', 'GET') else None)
            return page

        page = profile()
        groups = ('kernel', 'runtime', 'cluster', 'incidents')
        items = [i for group in groups for i in page.request.get(base + 'data/' + group + '.json').json()
                 if i.get('contrast')]
        assert len(items) == 39 and sum(i['group'] == 'incidents' for i in items) == 16
        for n, item in enumerate(items):
            width = (1366, 320, 820, 390, 960)[n % 5]
            sample = item['id'] in ('memory-oom', 'api-admission', 'pvc-csi', 'api-storm', 'dns-delay')
            try:
                exercise(page, base, item, width, out, sample)
            except Exception:
                print('FAILED', item['id'], width, errors)
                page.screenshot(path=str(out / 'failure.png'), full_page=True)
                raise
            manifest.append({'id': item['id'], 'cells': 4, 'width': width})
        page.goto(base + '#/records')
        with page.expect_download() as pending:
            page.get_by_role('button', name='导出 JSON', exact=True).click()
        archive = out / 'comparison-archive.json'
        pending.value.save_as(str(archive))
        page.context.close()
        clean = profile()
        clean.goto(base + '#/records')
        clean.get_by_role('button', name='导入记录', exact=True).click()
        clean.get_by_label('选择 JSON 记录文件', exact=True).set_input_files(str(archive))
        expect(clean.get_by_role('dialog')).to_contain_text('文件检查通过')
        clean.get_by_role('button', name='确认恢复', exact=True).click()
        expect(clean.locator('.record-row')).to_have_count(39)
        for item in items:
            clean.goto(base + deep(item))
            expect(clean.locator('main h1')).to_have_text(item.get('question', item['title']))
            expect(clean.locator('.compare-actual')).to_have_text(item['contrast']['cells'][1]['signal'])
            expect(clean.locator('#combination-1')).to_have_attribute('aria-pressed', 'true')
            expect(clean.locator('.compare-reference strong')).to_have_text(item['contrast']['cells'][3]['signal'])
        clean.context.close()
        browser.close()
    assert not errors, errors
    (out / 'comparisons.json').write_text(json.dumps(manifest, indent=2))
    print('PASS 39 comparisons, 156 outcomes, evidence gates, keyboard, pinning, return and JSON recovery')


if __name__ == '__main__':
    run()
