#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Verify UI/model state boundaries using the built models and real content."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect


def classroom(browser, url, out):
    """Read the visible diagram independently of the observation terminal."""
    ctx = browser.new_context(viewport={'width': 1366, 'height': 860}, reduced_motion='reduce')
    page = ctx.new_page()
    logged = []
    page.on('pageerror', lambda e: logged.append(str(e)))
    page.goto(url + '#/learn/pid-proc')
    page.get_by_test_id('run-step').wait_for()

    def diagram(fragment):
        svg = page.locator('.ka-model-svg:visible')
        expect(svg).to_have_count(1)
        title = svg.get_attribute('aria-label')
        assert fragment in title, (fragment, title)

    def execute(item, index):
        step = item['steps'][index]
        if index:
            page.locator('.step-nav').get_by_role('button', name='下一步 →', exact=True).click()
        if 'predict' in step:
            prediction = step['predict']
            page.locator('.prediction').get_by_role(
                'button', name=prediction['choices'][prediction['answer']], exact=True
            ).click()
        page.get_by_test_id('run-step').click()
        assert page.locator('.terminal-result pre').inner_text() == step['output']
        expect(page.locator('.ka-model-frame')).to_be_visible()

    def lesson(group, item_id):
        rows = page.request.get(url + 'data/' + group + '.json').json()
        return next(it for it in rows if it['id'] == item_id)

    pid = lesson('kernel', 'pid-proc')
    execute(pid, 0)
    execute(pid, 1)
    diagram('/proc 属于宿主空间')
    execute(pid, 2)
    diagram('/proc 属于新空间')
    page.get_by_role('radio', name='继承', exact=True).click()
    diagram('/proc 属于宿主空间')
    page.reload(wait_until='networkidle')
    diagram('/proc 属于宿主空间')
    page.get_by_role('button', name='回到课堂步骤', exact=True).click()
    diagram('/proc 属于新空间')
    assert page.locator('.terminal-result pre').inner_text() == pid['steps'][2]['output']
    page.locator('.step-nav').get_by_role('button', name='← 上一步', exact=True).click()
    diagram('/proc 属于宿主空间')
    page.reload(wait_until='networkidle')
    diagram('/proc 属于宿主空间')
    page.screenshot(path=str(out / 'pid-replay.png'), full_page=True)

    runc = lesson('runtime', 'runc-life')
    page.goto(url + '#/learn/runc-life')
    page.get_by_test_id('run-step').wait_for()
    states = ['未创建 / 已删除', 'created', 'running', 'stopped', '未创建 / 已删除']
    for i, state in enumerate(states):
        execute(runc, i)
        diagram('当前 ' + state)
        if state == 'running':
            page.get_by_role('button', name='进程自行退出', exact=True).click()
            diagram('当前 stopped')
            page.get_by_role('button', name='回到课堂步骤', exact=True).click()
            diagram('当前 running')
            page.set_viewport_size({'width': 360, 'height': 800})
            page.locator('.graph-details summary').click()
            diagram('当前 running')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            page.set_viewport_size({'width': 1366, 'height': 860})
    page.reload(wait_until='networkidle')
    diagram('当前 未创建 / 已删除')
    page.locator('.step-nav').get_by_role('button', name='← 上一步', exact=True).click()
    diagram('当前 stopped')
    assert not logged, logged
    ctx.close()


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', required=True)
    parser.add_argument('--artifacts', required=True)
    args = parser.parse_args()
    out = Path(args.artifacts)
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={'width': 1440, 'height': 900}, accept_downloads=True)
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(args.url)
        page.wait_for_load_state('networkidle')
        key = page.evaluate("'kube-atlas:v1:'+new URL('.',location.href).pathname")

        def stored():
            return page.evaluate('k=>JSON.parse(localStorage.getItem(k))', key)

        def probe(probe_id):
            page.locator('#probe-select').select_option(probe_id)
            page.get_by_test_id('run-probe').click()

        for probe_id in ('pods', 'svc'):
            probe(probe_id)
        if page.locator('.graph-details').get_attribute('open') is None:
            page.locator('.graph-details summary').click()
        before = stored()['attempts'][0]['events']
        page.get_by_role('radio', name='app=web', exact=True).click()
        assert page.locator('.mode-label.model-mode').count() == 1
        assert page.evaluate('document.activeElement.getAttribute("data-ka-set")') == 'selector'
        page.get_by_role('radio', name='80', exact=True).click()
        probe('request')
        assert 'Failed to connect' in page.locator('.terminal-result').inner_text()
        events = stored()['attempts'][0]['events']
        assert sum(e['type'] == 'probe' for e in events) == sum(e['type'] == 'probe' for e in before)
        assert events[-1]['type'] == 'modelProbe'
        page.reload()
        page.wait_for_load_state('networkidle')
        assert page.locator('.mode-label.model-mode').count() == 1
        assert page.get_by_role('radio', name='80', exact=True).get_attribute('aria-checked') == 'true'
        assert 'Failed to connect' in page.locator('.terminal-result').inner_text()
        page.get_by_role('radio', name='8080', exact=True).click()
        assert 'atlas-web-' in page.locator('.terminal-result').inner_text()
        page.set_viewport_size({'width': 360, 'height': 800})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.screenshot(path=str(out / 'service-model-360.png'), full_page=True)
        page.get_by_role('button', name='还原现场', exact=True).click()
        assert not page.locator('.mode-label.model-mode').count()
        assert 'app=api' in page.locator('.terminal-result').inner_text()
        assert not page.locator('.completion').count()
        page.get_by_role('tab', name='本次记录', exact=True).click()
        page.locator('#notes').fill('model restore check')
        with page.expect_download() as result:
            page.get_by_role('button', name='下载本次复盘', exact=True).click()
        file = out / 'model-attempt.md'
        result.value.save_as(str(file))
        assert '教学对照' in file.read_text()
        page.get_by_role('link', name='学习记录', exact=True).click()
        page.get_by_role('button', name='导出 JSON', exact=True).wait_for()
        with page.expect_download() as result:
            page.get_by_role('button', name='导出 JSON', exact=True).click()
        archive = out / 'model-archive.json'
        result.value.save_as(str(archive))
        saved = json.loads(archive.read_text())
        saved['attempts'][0]['events'][-1]['type'] = 'forged'
        page.get_by_role('button', name='导入档案', exact=True).click()
        page.locator('input[type=file]').set_input_files({'name':'invalid-model.json','mimeType':'application/json','buffer':json.dumps(saved).encode()})
        page.get_by_text('未知事件类型', exact=False).wait_for()
        page.get_by_role('button', name='关闭', exact=True).click()
        assert not errors, errors
        ctx.close()
        classroom(browser, args.url, out)
        browser.close()
    print('PASS actual model change, focus, simulated outputs, no evidence credit, reload, narrow layout, restoration, Markdown and archive rejection')


if __name__ == '__main__':
    run()
