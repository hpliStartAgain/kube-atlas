#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""P2 UI checks against actual generated content and isolated fault fixtures."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect



from journeys import navigate, open_output, show_model

def run():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', required=True)
    parser.add_argument('--artifacts', required=True)
    parser.add_argument('--completed-archive')
    args = parser.parse_args()
    out = Path(args.artifacts)
    out.mkdir(parents=True, exist_ok=True)
    results = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={'width': 1366, 'height': 768}, accept_downloads=True)
        page = ctx.new_page()
        page.set_default_timeout(6000)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(args.url)
        page.wait_for_load_state('networkidle')
        key = page.evaluate("'kube-atlas:v1:'+new URL('.',location.href).pathname")
        groups = page.evaluate("Promise.all(['kernel','runtime','cluster','incidents'].map(g=>fetch('./data/'+g+'.json').then(r=>r.json())))")
        assert [len(g) for g in groups] == [11, 11, 18, 17]
        lesson = next(x for x in groups[0] if x['id'] == 'pid-proc')
        case = next(x for x in groups[3] if x['id'] == 'service-selector')
        page.get_by_test_id('run-probe').click()
        output = page.locator('.probe-feedback').bounding_box()
        action = page.locator('.action-panel').bounding_box()
        assert action['y'] >= 0
        open_output(page)
        assert page.locator('.terminal-result pre').inner_text() == case['probes'][0]['before']
        assert output['y'] >= 0 and output['y'] + output['height'] <= 768
        assert page.get_by_test_id('run-probe').is_visible()
        page.screenshot(path=str(out / 'workbench-1366.png'), full_page=True)
        results.append('actual 57-item data; new evidence stays visible beside the desktop action panel')

        page.goto(args.url + '#/learn/pid-proc')
        page.get_by_test_id('run-step').wait_for()
        pred = lesson['steps'][0]['predict']
        page.locator('.prediction').get_by_role('button', name=pred['choices'][(pred['answer'] + 1) % len(pred['choices'])], exact=True).click()
        assert page.locator('.prediction-recorded').count() == 1
        assert pred['reason'] not in page.locator('.action-body').inner_text()
        page.get_by_test_id('run-step').click()
        page.locator('.action-body .feedback > summary').click()
        assert pred['reason'] in page.locator('.action-body .feedback').inner_text()
        page.get_by_role('tab', name='阅读原理', exact=True).click()
        assert lesson['question'] not in page.locator('.reading').inner_text()
        assert page.locator('.deep-section .prose p').count() > len(lesson['deep'])
        page.set_viewport_size({'width': 360, 'height': 800})
        for para in page.locator('.reading .prose p').all():
            assert para.evaluate('e=>parseFloat(getComputedStyle(e).fontSize)') >= 14
        page.screenshot(path=str(out / 'reading-360.png'), full_page=True)
        results.append('prediction feedback follows execution; long reading splits on blank lines and uses at least 14 px on mobile')

        page.goto(args.url + '#/case/service-selector')
        page.get_by_test_id('run-probe').wait_for()
        page.get_by_role('button', name='判断', exact=True).click()
        page.get_by_role('button', name=next(h['label'] for h in case['hypotheses'] if not h['correct']), exact=False).click()
        page.get_by_role('button', name='看检查提示', exact=True).click()
        page.get_by_role('dialog').wait_for()
        page.get_by_role('button', name='回到检查', exact=True).click()
        page.get_by_test_id('run-probe').wait_for()
        page.goto(args.url + '#/learn/ns-handles')
        page.get_by_test_id('run-step').wait_for()
        navigate(page, '学习记录')
        page.locator('.record-row').first.wait_for()
        expect(page.locator('h1')).to_have_text('学习记录')
        expect(page.locator('.record-row')).to_have_count(3)
        assert case['title'] in page.locator('.record-row').nth(0).inner_text()
        assert lesson['title'] in page.locator('.record-row').nth(1).inner_text()
        page.get_by_role('button', name='需要复习（2）', exact=True).click()
        expect(page.locator('.record-row')).to_have_count(2)
        assert '当时判断' in page.locator('.record-row').nth(0).inner_text()
        assert '看过提示' in page.locator('.record-row').nth(0).inner_text()
        assert '第 1 步答错过预测题' in page.locator('.record-row').nth(1).inner_text()
        page.locator('.record-row').first.get_by_role('button', name='看上次的结果', exact=True).click()
        assert '需要复习' in page.get_by_role('dialog').inner_text()
        page.get_by_role('button', name='关闭', exact=True).click()
        page.get_by_role('button', name='全部记录', exact=True).click()
        expect(page.locator('.record-row')).to_have_count(3)
        page.screenshot(path=str(out / 'records-360.png'), full_page=True)
        results.append('records sort by actual activity; review view retains wrong predictions, misdiagnosis and hints, with direct replay and restart')

        before = page.evaluate('k=>JSON.parse(localStorage.getItem(k)).attempts.length', key)
        navigate(page, '课程地图')
        page.locator('.ka-explorer').wait_for()
        expect(page.locator('h1')).to_have_count(1)
        expect(page.locator('.catalog-card')).to_have_count(40)
        assert page.evaluate('k=>JSON.parse(localStorage.getItem(k)).attempts.length', key) == before
        page.locator('#catalog-search').fill('procfs')
        assert 0 < page.locator('.catalog-card').count() < 40
        page.locator('#catalog-search').fill('')
        assert '进行中' in page.locator('.ka-explorer a[href="#/learn/pid-proc"]').inner_text()
        for width, height in [(1366, 768), (1440, 900), (390, 844), (360, 800)]:
            page.set_viewport_size({'width': width, 'height': height})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            page.screenshot(path=str(out / f'courses-{width}.png'), full_page=True)
        navigate(page, '值班演练')
        page.locator('.ka-explorer').wait_for()
        expect(page.locator('h1')).to_have_count(1)
        expect(page.locator('.catalog-card')).to_have_count(17)
        assert page.evaluate('k=>JSON.parse(localStorage.getItem(k)).attempts.length', key) == before
        results.append('actual explorer in both catalogs, one h1 each, complete searchable lists, no implicit attempts, no overflow at four sizes')

        navigate(page, '学习记录')
        page.get_by_role('button', name='导出 JSON', exact=True).wait_for()
        with page.expect_download() as result:
            page.get_by_role('button', name='导出 JSON', exact=True).click()
        archive_path = out / 'review-archive.json'
        result.value.save_as(str(archive_path))
        page.locator('.record-row').first.get_by_role('button', name='再练一次', exact=True).click()
        page.get_by_role('button', name='开始新练习', exact=True).click()
        page.get_by_test_id('run-probe').wait_for()
        navigate(page, '学习记录')
        expect(page.locator('.record-row')).to_have_count(4)
        assert any('当时判断' in row.inner_text() for row in page.locator('.record-row').all())
        results.append('restart from a review row creates a new attempt and retains earlier errors')
        blocked = browser.new_context()
        blocked.add_init_script("Storage.prototype.getItem=function(){throw new DOMException('blocked','SecurityError')};Storage.prototype.setItem=function(){throw new DOMException('blocked','SecurityError')};")
        disabled = blocked.new_page()
        disabled.goto(args.url + '#/records')
        disabled.wait_for_load_state('networkidle')
        disabled.get_by_role('button', name='导入记录', exact=True).click()
        disabled.locator('input[type=file]').set_input_files(str(archive_path))
        disabled.get_by_text('文件检查通过。', exact=False).wait_for()
        disabled.get_by_role('button', name='确认恢复', exact=True).click()
        assert '没有保存成功' in disabled.locator('#notice').inner_text()
        assert '已保存' not in disabled.locator('#notice').inner_text()
        disabled.locator('.record-row').first.wait_for()
        expect(disabled.locator('.record-row')).to_have_count(3)
        results.append('disabled storage restores into memory with explicit nonpersistent feedback')
        blocked.close()

        fixture = browser.new_context()
        duplicate = json.loads(json.dumps(groups[0]))
        edited = next(x for x in duplicate if x['id'] == 'pid-proc')
        edited['steps'][1]['command'] = edited['steps'][0]['command']
        duplicate_page = fixture.new_page()
        duplicate_page.route('**/data/kernel.json', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps(duplicate)))
        duplicate_page.goto(args.url + '#/learn/pid-proc')
        duplicate_page.wait_for_load_state('networkidle')
        duplicate_page.locator('.prediction').get_by_role('button', name=pred['choices'][pred['answer']], exact=True).click()
        duplicate_page.get_by_test_id('run-step').click()
        duplicate_page.get_by_role('button', name='下一步 →', exact=True).click()
        duplicate_page.get_by_test_id('run-step').click()
        open_output(duplicate_page)
        assert duplicate_page.locator('.terminal-result pre').inner_text() == edited['steps'][1]['output']
        raw = duplicate_page.evaluate('k=>JSON.parse(localStorage.getItem(k))', key)
        assert raw['attempts'][0]['events'][-1]['data']['index'] == 1
        duplicate_page.get_by_role('button', name='← 上一步', exact=True).click()
        open_output(duplicate_page)
        assert duplicate_page.locator('.terminal-result pre').inner_text() == edited['steps'][0]['output']
        results.append('private duplicate-command fixture executes and replays the selected step')
        fixture.close()
        if args.completed_archive:
            finished = browser.new_context()
            fp = finished.new_page()
            fp.goto(args.url + '#/records')
            fp.wait_for_load_state('networkidle')
            fp.get_by_role('button', name='导入记录', exact=True).click()
            fp.locator('input[type=file]').set_input_files(args.completed_archive)
            fp.get_by_text('文件检查通过。', exact=False).wait_for()
            fp.get_by_role('button', name='确认恢复', exact=True).click()
            fp.locator('dialog').wait_for(state='detached')
            navigate(fp, '课程地图')
            expect(fp.locator('.ka-ex-board-progress')).to_contain_text('7 / 7')
            expect(fp.locator('.ka-explorer a[href="#/learn/pid-proc"]')).to_contain_text('已完成')
            navigate(fp, '值班演练')
            expect(fp.locator('.ka-ex-board-progress')).to_contain_text('已完成 17 / 17')
            expect(fp.locator('.ka-ex-ticket-state')).to_contain_text('已完成')
            assert fp.evaluate('k=>JSON.parse(localStorage.getItem(k)).attempts.length', key) == 57
            finished.close()
            results.append('explorer uses real completed progress restored from the 57-item journey archive')
        assert not errors, errors
        ctx.close()
        browser.close()
    (out / 'p2-results.json').write_text(json.dumps({'passed': results, 'page_errors': errors}, ensure_ascii=False, indent=2))
    for result in results:
        print('PASS', result)


if __name__ == '__main__':
    run()
