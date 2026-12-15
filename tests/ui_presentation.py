#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Check compact object summaries, readable terminal tables and card metadata."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright



from journeys import navigate, open_output, show_model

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
        page = browser.new_page(viewport={'width': 360, 'height': 800})
        page.goto(args.url)
        page.wait_for_load_state('networkidle')
        assert '06 · 约 15 分钟' in page.locator('.meta').inner_text()
        overview = page.locator('.atlas-scene').inner_text()
        assert all(name in overview for name in ('客户端','Service','EndpointSlice','Pod'))
        first = page.get_by_test_id('run-probe').bounding_box()
        assert first['y'] + first['height'] <= 800
        page.get_by_test_id('run-probe').click()
        summary = page.locator('.probe-feedback').bounding_box()
        assert summary['y'] >= 0 and summary['y'] + summary['height'] <= 800
        open_output(page)
        output = page.locator('.terminal-result pre')
        assert output.evaluate("e=>getComputedStyle(e).whiteSpace") == 'pre'
        assert output.evaluate('e=>e.scrollWidth > e.clientWidth')
        assert output.get_attribute('aria-label') == '本次命令输出，长行可左右滚动'
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        box = output.bounding_box()
        assert box['y'] < 800 and box['y'] + box['height'] > 0
        observed = output.inner_text()
        page.get_by_role('tab', name='阅读原理', exact=True).click()
        page.get_by_role('tab', name='返回排查现场', exact=True).click()
        open_output(page)
        assert observed == page.locator('.terminal-result pre').inner_text()
        page.screenshot(path=str(out / 'phone-pods.png'), full_page=True)
        passed.append('360: focused action, object overview, aligned scrollable table, visible new evidence and preserved observation')
        page.goto(args.url + '#/learn/pid-proc')
        page.get_by_test_id('run-step').wait_for()
        navigate(page, '课程地图')
        page.locator('.catalog-card').first.wait_for()
        for width in (360, 1280, 1440):
            page.set_viewport_size({'width': width, 'height': 800})
            status = page.locator('.catalog-card .card-meta .status').first.bounding_box()
            arrow = page.locator('.catalog-card:has(.status) .card-arrow').first.bounding_box()
            intersects = status['x'] < arrow['x'] + arrow['width'] and status['x'] + status['width'] > arrow['x'] and status['y'] < arrow['y'] + arrow['height'] and status['y'] + status['height'] > arrow['y']
            assert not intersects, (width, status, arrow)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            page.screenshot(path=str(out / f'catalog-{width}.png'), full_page=True)
            passed.append(f'{width}: viewed status and navigation arrow do not overlap')
        browser.close()
    (out / 'presentation-results.json').write_text(json.dumps({'passed': passed}, ensure_ascii=False, indent=2))
    for result in passed:
        print('PASS', result)


if __name__ == '__main__':
    run()
