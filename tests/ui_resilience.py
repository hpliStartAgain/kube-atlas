#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Check storage failure and content recovery on a disposable HTTP site."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect



from journeys import navigate, open_output, show_model


def archive_rejections(browser, url, out):
    ctx = browser.new_context(accept_downloads=True)
    page = ctx.new_page()
    page.set_default_timeout(6000)
    page.goto(url)
    page.wait_for_load_state('networkidle')
    page.get_by_test_id('run-probe').click()
    navigate(page, '学习记录')
    page.locator('#theme-toggle').click()
    expect(page.locator('html')).to_have_attribute('data-theme','light')
    key=page.evaluate("'kube-atlas:v1:'+new URL('.',location.href).pathname")
    before=page.evaluate('k=>localStorage.getItem(k)',key)
    base=json.loads(before)
    variants=[]
    def changed(name, edit, message):
        data=json.loads(json.dumps(base));edit(data)
        variants.append((name,json.dumps(data).encode(),message))
    changed('version',lambda d:d.update(version=999),'文件格式或版本与本站不兼容。本机记录没有改动。')
    changed('top-field',lambda d:d.update(unrecognized=True),'文件格式或版本与本站不兼容。本机记录没有改动。')
    changed('unknown-id',lambda d:d['attempts'][0].update(itemId='unknown-item'),'文件含有本站没有的课程或演练。')
    changed('revision',lambda d:d['attempts'][0].update(revision=999),'这份记录使用了不同的课程修订，暂时无法恢复。')
    changed('attempt-field',lambda d:d['attempts'][0].update(unrecognized=True),'这次练习的字段不完整，或含有本版不认识的字段。')
    changed('unknown-event',lambda d:d['attempts'][0]['events'][0].update(type='unrecognized'),'文件含有本版不认识的操作：')
    changed('event-order',lambda d:d['attempts'][0]['events'][0].update(seq=999),'操作顺序或时间不正确，无法恢复这份记录。')
    changed('notes-limit',lambda d:d['attempts'][0].update(notes='x'*12001),'记录中的时间或笔记格式不正确。')
    changed('attempts-limit',lambda d:d.update(attempts=d['attempts']*301),'文件结构不正确，或练习次数超过 300。')
    changed('active-reference',lambda d:d['active'].update({'service-selector':'missing-attempt'}),'文件指定的当前练习不存在。')
    variants += [('malformed',b'{','文件不是有效的 JSON。本机记录没有改动。'),
                 ('bytes-limit',b' '*(2*1024*1024+1),'文件超过 2 MiB，没有读取。本机记录没有改动。')]
    checked=[]
    for name,body,message in variants:
        page.get_by_role('button',name='导入记录',exact=True).click()
        dialog=page.get_by_role('dialog')
        dialog.locator('input[type=file]').set_input_files({'name':name+'.json','mimeType':'application/json','buffer':body})
        expect(dialog).to_contain_text(message)
        assert not dialog.locator('.import-summary').count()
        dialog.get_by_role('button',name='确认恢复',exact=True).click()
        expect(dialog).to_contain_text('先选择一个检查通过的记录文件。')
        assert page.evaluate('k=>localStorage.getItem(k)',key)==before
        dialog.get_by_role('button',name='关闭',exact=True).click()
        checked.append(name)
    incoming=json.loads(json.dumps(base));incoming['attempts'][0]['notes']='same attempt, different note'
    page.get_by_role('button',name='导入记录',exact=True).click()
    dialog=page.get_by_role('dialog')
    dialog.locator('input[type=file]').set_input_files({'name':'conflict.json','mimeType':'application/json','buffer':json.dumps(incoming).encode()})
    expect(dialog).to_contain_text('文件检查通过。')
    dialog.get_by_role('button',name='确认恢复',exact=True).click()
    expect(dialog).to_contain_text('同一次练习在文件和本机有不同内容，无法合并。')
    assert page.evaluate('k=>localStorage.getItem(k)',key)==before
    dialog.get_by_role('combobox',name='恢复策略').select_option('replace')
    dialog.get_by_role('button',name='确认恢复',exact=True).click()
    expect(page.locator('dialog')).to_have_count(0)
    restored=page.evaluate('k=>JSON.parse(localStorage.getItem(k))',key)
    assert restored['attempts']==incoming['attempts'] and restored['active']==incoming['active']
    expect(page.locator('html')).to_have_attribute('data-theme','light')
    with page.expect_download() as pending:
        page.get_by_role('button',name='导出 JSON',exact=True).click()
    target=out/'after-explicit-replace.json';pending.value.save_as(str(target))
    assert set(json.loads(target.read_text()))=={'format','version','exportedAt','attempts','active','lastRoute'}
    page.get_by_role('button',name='清理本站此路径的记录',exact=True).click()
    page.get_by_role('button',name='确认清理',exact=True).click()
    expect(page.locator('dialog')).to_have_count(0)
    expect(page.locator('html')).to_have_attribute('data-theme','light')
    assert not page.evaluate('k=>JSON.parse(localStorage.getItem(k)).attempts',key)
    (out/'archive-rejections.json').write_text(json.dumps({'rejected':checked,'merge_conflict':'preserved','explicit_replace':'pass','theme_after_replace_and_clear':'light'},indent=2))
    ctx.close()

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

        def ready(page, suffix=''):
            page.goto(args.url + suffix)
            page.wait_for_load_state('networkidle')

        def export(page, name):
            navigate(page, '学习记录')
            page.get_by_role('button', name='导出 JSON', exact=True).wait_for()
            with page.expect_download() as result:
                page.get_by_role('button', name='导出 JSON', exact=True).click()
            file = out / name
            result.value.save_as(str(file))
            return json.loads(file.read_text())

        for kind in ('denied', 'quota'):
            ctx = browser.new_context(accept_downloads=True)
            script = "Storage.prototype.setItem=function(){throw new DOMException('test','QuotaExceededError')};"
            if kind == 'denied':
                script += "Storage.prototype.getItem=function(){throw new DOMException('test','SecurityError')};"
            ctx.add_init_script(script)
            page = ctx.new_page()
            page.set_default_timeout(6000)
            ready(page)
            page.get_by_test_id('run-probe').click()
            assert not page.locator('#storage-warning').is_hidden()
            data = export(page, f'{kind}-memory.json')
            assert any(e['type'] == 'probe' for a in data['attempts'] for e in a['events'])
            results.append(f'{kind}: interaction and JSON export survive storage failure')
            ctx.close()

        ctx = browser.new_context(accept_downloads=True)
        ctx.add_init_script("""const k='kube-atlas:v1:'+new URL('.',location.href).pathname;
          if(!sessionStorage.getItem('seeded')){localStorage.setItem(k,'{"version":999}');sessionStorage.setItem('seeded','1');}
          localStorage.setItem('unrelated-site:sentinel','protected');localStorage.setItem('kube-atlas:v1:/other/','other-path');""")
        page = ctx.new_page()
        page.set_default_timeout(6000)
        ready(page)
        key = page.evaluate("'kube-atlas:v1:'+new URL('.',location.href).pathname")
        page.get_by_test_id('run-probe').click()
        assert page.evaluate('k=>localStorage.getItem(k)', key) == '{"version":999}'
        data = export(page, 'preserved-new-memory.json')
        page.get_by_role('button', name='下载原文件', exact=True).wait_for()
        with page.expect_download() as result:
            page.get_by_role('button', name='下载原文件', exact=True).click()
        old = out / 'preserved-original.json'
        result.value.save_as(str(old))
        assert old.read_text() == '{"version":999}'
        page.get_by_role('button', name='导入记录', exact=True).click()
        page.locator('input[type=file]').set_input_files({'name': 'oversize.json', 'mimeType': 'application/json', 'buffer': b' ' * (2 * 1024 * 1024 + 1)})
        page.get_by_text('文件超过 2 MiB，没有读取。本机记录没有改动。', exact=False).wait_for()
        assert page.evaluate('k=>localStorage.getItem(k)', key) == '{"version":999}'
        page.locator('input[type=file]').set_input_files(str(out / 'preserved-new-memory.json'))
        page.get_by_text('文件检查通过。', exact=False).wait_for()
        page.get_by_role('combobox', name='恢复策略').select_option('replace')
        page.get_by_role('button', name='确认恢复', exact=True).click()
        page.locator('dialog').wait_for(state='detached')
        assert json.loads(page.evaluate('k=>localStorage.getItem(k)', key))['version'] == 1
        results.append('corrupt archive preserved; oversize rejected; explicit replacement recovers')
        page.get_by_role('button', name='清理本站此路径的记录', exact=True).click()
        page.get_by_role('button', name='确认清理', exact=True).click()
        page.locator('dialog').wait_for(state='detached')
        assert page.evaluate("localStorage.getItem('unrelated-site:sentinel')") == 'protected'
        assert page.evaluate("localStorage.getItem('kube-atlas:v1:/other/')") == 'other-path'
        assert not json.loads(page.evaluate('k=>localStorage.getItem(k)', key))['attempts']
        results.append('clear affects only current app path; same-origin sentinel and another app path remain')
        ctx.close()

        # Bookmark navigation must leave saved work usable across reload and JSON transfer.
        ctx = browser.new_context(accept_downloads=True)
        page = ctx.new_page()
        page.set_default_timeout(6000)
        ready(page)
        page.get_by_test_id('run-probe').click()
        page.get_by_role('button', name='记笔记', exact=True).click()
        note = '先比对标签，再看端点。'
        page.locator('#notes').fill(note)
        for bookmark, destination in [
            ('#/courses/', '#/courses'),
            ('#/learn/pid-proc/', '#/learn/pid-proc'),
            ('#/learn/pid-proc/extra', '#/learn/pid-proc'),
            ('#/unknown', '#/learn/pid-proc'),
            ('#/labs/linux-pid-proc/01/', '#/labs/linux-pid-proc/1'),
            ('#/labs/linux-pid-proc/999', '#/labs/linux-pid-proc/1'),
            ('#/labs/missing', '#/labs/linux-pid-proc/1'),
        ]:
            ready(page, bookmark)
            page.reload(wait_until='networkidle')
            assert page.locator('#storage-warning').is_hidden(), bookmark
            saved = page.evaluate('k=>JSON.parse(localStorage.getItem(k))', key)
            assert saved['lastRoute'] == destination, (bookmark, saved['lastRoute'])
            assert saved['attempts'][0]['notes'] == note
        original = export(page, 'bookmarks.json')
        ctx.close()
        ctx = browser.new_context(accept_downloads=True)
        page = ctx.new_page()
        page.set_default_timeout(6000)
        ready(page, '#/records')
        page.get_by_role('button', name='导入记录', exact=True).click()
        page.locator('input[type=file]').set_input_files(str(out / 'bookmarks.json'))
        page.get_by_text('文件检查通过。', exact=False).wait_for()
        page.get_by_role('button', name='确认恢复', exact=True).click()
        page.locator('dialog').wait_for(state='detached')
        restored = export(page, 'bookmarks-restored.json')
        assert original['attempts'] == restored['attempts'] and original['active'] == restored['active']
        assert restored['attempts'][0]['notes'] == note
        results.append('canonical and invalid bookmarks preserve attempts, progress and notes across JSON transfer')
        ctx.close()

        # Each concurrent tab retains its memory version instead of overwriting a newer archive.
        ctx = browser.new_context(accept_downloads=True)
        first, second = ctx.new_page(), ctx.new_page()
        ready(first)
        ready(second)
        second.get_by_test_id('run-probe').click()
        first.locator('#storage-warning').wait_for(state='visible')
        persisted = second.evaluate('k=>localStorage.getItem(k)', key)
        first.get_by_test_id('run-probe').click()
        assert second.evaluate('k=>localStorage.getItem(k)', key) == persisted
        export(first, 'concurrent-memory.json')
        assert second.evaluate('k=>localStorage.getItem(k)', key) == persisted
        results.append('concurrent tab update locks persistence while keeping in-memory export')
        ctx.close()

        # Deep route resources also load at the server root; reduced motion keeps the same actions.
        ctx = browser.new_context(reduced_motion='reduce', viewport={'width': 360, 'height': 800})
        page = ctx.new_page()
        page.set_default_timeout(6000)
        ready(page, '#/learn/pid-proc')
        page.get_by_test_id('run-step').wait_for()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert page.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")
        page.keyboard.press('Tab')
        assert page.evaluate('document.activeElement !== document.body')
        results.append('deep course route, narrow viewport, reduced motion and keyboard focus')
        ctx.close()

        ctx = browser.new_context()
        page = ctx.new_page()
        page.set_default_timeout(6000)
        page.route('**/data/kernel.json', lambda route: route.fulfill(status=200, content_type='application/json', body='{'))
        ready(page)
        assert '部分课程数据载入失败' in page.locator('.data-warning').inner_text()
        command = page.evaluate("fetch('./data/incidents.json').then(r=>r.json()).then(rows=>rows.find(x=>x.id==='service-selector').probes[0].command)")
        page.locator('#command-input').fill(command)
        page.locator('#command-input').press('Enter')
        open_output(page)
        assert page.locator('.terminal-result pre').inner_text()
        ready(page, '#/learn/pid-proc')
        page.get_by_role('heading', name='这个课程或演练暂时没有载入。', exact=True).wait_for()
        page.unroute('**/data/kernel.json')
        page.get_by_role('button', name='重新载入页面', exact=True).click()
        page.get_by_test_id('run-step').wait_for()
        results.append('malformed content has explicit failure and working retry; Enter executes only listed command')
        ctx.close()
        archive_rejections(browser, args.url, out)
        results.append('12 invalid archives preserve bytes; merge conflict, explicit replacement and independent theme')
        browser.close()
    (out / 'resilience-results.json').write_text(json.dumps({'passed': results}, ensure_ascii=False, indent=2))
    for result in results:
        print('PASS', result)
    print(f'{len(results)} resilience checks passed')


if __name__ == '__main__':
    run()
