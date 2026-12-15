#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Validate actual observation discovery, feature selection and narrow headings."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect



from journeys import navigate, open_output, show_model

def run():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', required=True)
    parser.add_argument('--artifacts', required=True)
    args = parser.parse_args()
    out = Path(args.artifacts)
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={'width': 390, 'height': 844}, reduced_motion='reduce')
        page.goto(args.url)
        page.wait_for_load_state('networkidle')
        lines = page.locator('h1').evaluate("""e=>{const rows=new Map(),walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);let n;while(n=walk.nextNode())for(let i=0;i<n.length;i++){if(!n.textContent[i].trim())continue;const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);const y=Math.round(r.getBoundingClientRect().top);rows.set(y,(rows.get(y)||'')+n.textContent[i]);}return [...rows.values()];}""")
        assert len(lines[-1]) > 1, lines
        assert page.locator('h1').evaluate('e=>getComputedStyle(e).textWrap') == 'balance'
        page.screenshot(path=str(out / 'home-390.png'))
        navigate(page, '复现实验')
        page.locator('.lab-observation-row').first.wait_for()
        observations = page.evaluate("fetch('./data/observations.json').then(r=>r.json())")
        ids = {o['id'] for o in observations}
        linux = next((i for i in ('linux-container-stack', 'linux-veth-bridge') if i in ids), None)
        expected = {i for i in (linux, 'k8s-rollout-stall' if 'k8s-rollout-stall' in ids else None) if i}
        actual = {a.get_attribute('href').split('/')[-1] for a in page.locator('.lab-feature').all()}
        assert actual == expected
        expect(page.locator('.lab-observation-row')).to_have_count(len(observations))
        for o in observations:
            row = page.locator(f'.lab-observation-row[href="#/labs/{o["id"]}"]')
            expect(row.locator('h3')).to_have_text(o['question'])
            expect(row.locator('.lab-row-steps')).to_have_text(f'{len(o["steps"])} 步')
            assert o['environment'] not in page.locator('.labs-overview').inner_text()
        for width, height in [(1366, 768), (1440, 900), (390, 844), (360, 800)]:
            page.set_viewport_size({'width': width, 'height': height})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            if width < 800:
                assert page.locator('.lab-observation-row h3').first.evaluate('e=>parseFloat(getComputedStyle(e).fontSize)') >= 14
            page.screenshot(path=str(out / f'labs-{width}.png'), full_page=True)
        for group in ('linux', 'kubernetes'):
            anchor = page.locator(f'.lab-download-bar a[href="./downloads/{group}.zip"]')
            assert anchor.get_attribute('download') is not None
            response = page.request.get(args.url + f'downloads/{group}.zip')
            assert response.status == 200 and response.body().startswith(b'PK')
        selected = observations[0]
        page.locator(f'.lab-observation-row[href="#/labs/{selected["id"]}"]').click()
        expect(page.locator('h1')).to_have_text(selected['title'])
        assert selected['environment'] in page.locator('main').inner_text()
        expect(page.locator('.observation-steps [data-focus-key^=lab-step-]')).to_have_count(len(selected['steps']))
        assert page.locator('#primary-navigation').get_by_role('link', name='课程地图', exact=True, include_hidden=True).count() == 1
        navigate(page, '课程地图')
        expect(page.locator('main')).to_have_attribute('data-screen','courses')
        browser.close()
    (out / 'labs-results.json').write_text(json.dumps({'heading_lines_390': lines, 'featured_ids': sorted(actual), 'observations': len(observations), 'status': 'pass'}, ensure_ascii=False, indent=2))
    print('PASS balanced 390 heading, actual featured IDs, grouped question rows and step counts, four sizes, reduced motion, real ZIPs and detail versions')


if __name__ == '__main__':
    run()
