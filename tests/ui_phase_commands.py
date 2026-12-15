#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Check per-phase commands, source hints, history and rejected obsolete queries."""
import argparse
from contextlib import contextmanager
import json
import re
from pathlib import Path
import time
import traceback
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from journeys import open_output


class CaseChecks:
    def __init__(self, driver, args):
        self.args = args
        self.out = Path(args.artifacts)
        self.out.mkdir(parents=True, exist_ok=True)
        self.browser = driver.chromium.launch(headless=True)
        self.started = time.monotonic()
        self.result = {'browser': self.browser.version, 'url': args.url,
                       'checks': [], 'page_errors': [], 'external_or_write_requests': [], 'measurements': []}

    def save(self):
        self.result['duration_seconds'] = round(time.monotonic()-self.started, 3)
        (self.out/'results.json').write_text(json.dumps(self.result, ensure_ascii=False, indent=2))

    @contextmanager
    def case(self, name, width=1440, height=900, blocked=False):
        row = {'name':name, 'width':width, 'height':height, 'status':'running'}
        self.result['checks'].append(row)
        started = time.monotonic()
        context = self.browser.new_context(viewport={'width':width,'height':height},
                                           reduced_motion='reduce', accept_downloads=True)
        if blocked:
            context.add_init_script("Storage.prototype.setItem=function(){throw new DOMException('blocked','SecurityError')};Storage.prototype.getItem=function(){throw new DOMException('blocked','SecurityError')};")
        page = context.new_page()
        page.set_default_timeout(5000)
        page.set_default_navigation_timeout(12000)
        page.on('pageerror', lambda error:self.result['page_errors'].append(str(error)))
        page.on('request', lambda request:self.result['external_or_write_requests'].append(request.url)
                if request.method!='GET' or urlsplit(request.url).netloc!=urlsplit(self.args.url).netloc else None)
        try:
            yield page
            row['status'] = 'pass'
            print('PASS',name,flush=True)
        except Exception:
            row.update(status='fail', error=traceback.format_exc())
            stem='failure-'+str(len(self.result['checks']))
            (self.out/(stem+'.txt')).write_text(page.locator('body').inner_text())
            page.screenshot(path=str(self.out/(stem+'.png')), full_page=True, timeout=5000)
            row['screenshot']=stem+'.png'
            print('FAIL',name,row['error'],flush=True)
        finally:
            context.close()
            row['duration_seconds']=round(time.monotonic()-started,3)
            self.save()

    def finish(self):
        self.browser.close()
        self.result['status']='fail' if any(c['status']!='pass' for c in self.result['checks']) or self.result['page_errors'] or self.result['external_or_write_requests'] else 'pass'
        self.save()
        assert self.result['status']=='pass', self.result


def arguments():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url',required=True)
    parser.add_argument('--artifacts',required=True,type=Path)
    return parser.parse_args()


def opened(page,url,route=''):
    page.goto(url+route)
    page.wait_for_load_state('networkidle')
    expect(page.locator('main[data-screen]')).to_have_count(1)


def source(page,url,group):
    response=page.request.get(url+'data/'+group+'.json')
    assert response.ok
    return response.json()


def attempt(page,item):
    return page.evaluate("id=>{const d=JSON.parse(localStorage.getItem('kube-atlas:v1:'+new URL('.',location.href).pathname));return d.attempts.find(a=>a.id===d.active[id]);}",item['id'])


def select(page,probe):
    choice=page.locator('.probe-list [data-probe-id="'+probe['id']+'"]')
    if not choice.count():
        page.locator('[data-focus-key=phase-evidence]').click()
    choice.click()
    expect(choice).to_have_attribute('aria-pressed','true')
    expect(page.locator('.probe-title')).to_have_text(probe['label'])


def hint(page,item,probe,after=False):
    before=attempt(page,item)
    phase=page.locator('.stage-tabs [aria-current=step]').get_attribute('data-focus-key')
    page.get_by_role('button',name='看检查提示',exact=True).click()
    dialog=page.get_by_role('dialog')
    expect(dialog.locator('h3')).to_have_text(probe['label'])
    expect(dialog.locator('.prose > p')).to_have_text(re.split(r'\n\s*\n', probe['interpret']))
    expect(dialog.locator('.hint-command')).to_have_text(probe.get('afterCommand',probe['command']) if after else probe['command'])
    current=attempt(page,item)
    assert current['events'][:-1]==before['events']
    assert current['events'][-1]['type']=='hint' and current['events'][-1]['data']=={'target':probe['id']}
    assert sum(e['type']=='probe' for e in before['events'])==sum(e['type']=='probe' for e in current['events'])
    dialog.get_by_role('button',name='继续复查' if phase=='phase-verify' and after else '继续检查' if phase=='phase-verify' else '回到检查',exact=True).click()
    if phase=='phase-verify':
        expect(page.locator('[data-focus-key=phase-verify]')).to_have_attribute('aria-current','step')
    expect(page.locator('.probe-list [aria-pressed=true]')).to_have_attribute('data-probe-id',probe['id'])


def run_probe(page,probe,after=False,keyboard=False):
    select(page,probe)
    command=probe.get('afterCommand',probe['command']) if after else probe['command']
    full=page.locator('.probe-command .full-probe-command')
    if full.count() and full.get_attribute('open') is None:
        full.locator('summary').click()
    expect(page.locator('.probe-command code')).to_be_visible()
    expect(page.locator('.probe-command code')).to_have_text(command)
    if keyboard:
        page.locator('#command-input').fill(command)
        page.locator('#command-input').press('Enter')
    else:
        page.get_by_test_id('run-probe').click()
    open_output(page)
    expect(page.locator('.terminal-command')).to_have_text('$ '+command)
    assert page.locator('.terminal-result pre').inner_text()==probe['after' if after else 'before']
    expect(page.locator('.terminal-result')).to_have_attribute('data-probe-id',probe['id'])


def help_commands(page):
    page.locator('#command-input').fill('help')
    page.locator('#command-input').press('Enter')
    dialog=page.get_by_role('dialog')
    values=dialog.locator('.command-list code').all_text_contents()
    dialog.get_by_role('button',name='关闭',exact=True).click()
    return values


def fix(page,item):
    for key in item['required']:
        run_probe(page,next(p for p in item['probes'] if p['id']==key))
    page.locator('[data-focus-key=phase-diagnosis]').click()
    page.locator('.action-body .choices > button').nth(next(i for i,v in enumerate(item['hypotheses']) if v['correct'])).click()
    page.locator('[data-focus-key=phase-repair]').click()
    page.locator('.action-body .choices > button').nth(next(i for i,v in enumerate(item['fixes']) if v['correct'])).click()
    expect(page.locator('[data-focus-key=phase-verify]')).to_have_attribute('aria-current','step')


def check_ipam_readings(page, item, after=False):
    probes = {probe['id']: probe for probe in item['probes']}
    phase = 'after' if after else 'before'
    directory = probes['ipam-files']
    count = re.search(r'^(\d+)$', directory[phase], re.MULTILINE).group(1)
    expected = {
        'ipam-files': f'目录项 {count}',
        'leak-diff': '已匹配 13 条' if after else '52 条待复核',
    }
    for key, label in expected.items():
        probe = probes[key]
        run_probe(page, probe, after=after)
        obj = page.locator(f'[data-scene-object="{probe["focus"]}"]')
        expect(obj.locator('.scene-object-tag')).to_have_text(label)
        expect(page.locator('.probe-feedback')).to_contain_text(label)
        if key == 'ipam-files':
            expect(page.locator('.scene-inspector')).to_contain_text('总数含辅助文件')
            if after:
                expect(page.locator('.scene-inspector')).to_contain_text('修复前：目录项 63')


def run():
    args=arguments()
    with sync_playwright() as driver:
        checks=CaseChecks(driver,args)
        try:
            with checks.case('load phase-aware catalog') as page:
                opened(page,args.url)
                incidents=source(page,args.url,'incidents')
                assert len(incidents)==17
                changed=[(i,p) for i in incidents for p in i['probes'] if 'afterCommand' in p]
                assert len(changed)==9
            for item in incidents:
                with checks.case('source hints without observations '+item['id']) as page:
                    opened(page,args.url,'#/case/'+item['id'])
                    for probe in item['probes']:
                        select(page,probe)
                        hint(page,item,probe)
                        assert not page.locator('.probe-feedback, .terminal-result').count()
                    assert not [e for e in attempt(page,item)['events'] if e['type'] in ('probe','modelProbe')]
            for item,probe in changed:
                with checks.case('before/after query '+item['id']+'/'+probe['id']) as page:
                    opened(page,args.url,'#/case/'+item['id'])
                    assert probe['afterCommand'] not in help_commands(page)
                    run_probe(page,probe)
                    hint(page,item,probe)
                    fix(page,item)
                    select(page,probe)
                    before=attempt(page,item)
                    hint(page,item,probe,after=True)
                    assert help_commands(page)==[p.get('afterCommand',p['command']) for p in item['probes']]
                    phase=page.locator('.stage-tabs [aria-current=step]').get_attribute('data-focus-key')
                    current=attempt(page,item)
                    page.locator('#command-input').fill(probe['command'])
                    page.locator('#command-input').press('Enter')
                    expect(page.locator('#notice')).to_contain_text('这条命令查询的是修复前的对象。')
                    assert attempt(page,item)==current
                    assert not page.locator('.terminal-result').count()
                    run_probe(page,probe,after=True,keyboard=True)
                    assert len([e for e in attempt(page,item)['events'] if e['type']=='probe'])==len([e for e in current['events'] if e['type']=='probe'])+1
                    page.locator('.scene-details-toggle').click()
                    expect(page.locator('.scene-inspector')).to_be_visible()
                    scene=page.locator('.scene-inspector').text_content()
                    assert probe['command'] in scene and probe['afterCommand'] in scene
                    page.get_by_role('tab',name='查看本次记录',exact=True).click()
                    for details in page.locator('.timeline-event details').all():
                        details.locator('summary').click()
                    history=page.locator('.timeline').inner_text()
                    assert '$ '+probe['command'] in history and '$ '+probe['afterCommand'] in history
                    with page.expect_download() as pending:
                        page.get_by_role('button',name='下载本次复盘',exact=True).click()
                    path=checks.out/(item['id']+'-'+probe['id']+'.md')
                    pending.value.save_as(str(path))
                    assert probe['command'] in path.read_text() and probe['afterCommand'] in path.read_text()
            with checks.case('CNI directory entries and address matches before and after repair') as page:
                item = next(i for i in incidents if i['id'] == 'cni-fail')
                opened(page, args.url, '#/case/cni-fail')
                check_ipam_readings(page, item)
                fix(page, item)
                check_ipam_readings(page, item, after=True)
            with checks.case('verify second selection hint remains on selected check') as page:
                item=next(i for i in incidents if i['id']=='service-selector')
                opened(page,args.url,'#/case/'+item['id'])
                fix(page,item)
                probe=next(p for p in item['probes'] if p['id']==item['verify'][1])
                select(page,probe)
                hint(page,item,probe,after=True)
                run_probe(page,probe,after=True)
                assert not page.locator('.completion').count()
        finally:
            checks.finish()


if __name__=='__main__':
    run()
