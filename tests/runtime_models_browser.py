#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""运行时模型的真实无头控件验收，无服务进程或外部请求。

python3 tests/runtime_models_browser.py [--artifacts /path/to/private/output]
依赖本地 Playwright 与其 Chromium；单浏览器串行运行。
"""
import argparse
import json
import mimetypes
import pathlib
import unittest

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB = ROOT / 'web'
ORIGIN = 'http://runtime-models.test'
ARTIFACTS = None
PAGE = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/web/models.css">
<body style="margin:0;font-family:system-ui,sans-serif;background:white">
<main id="host"></main><script type="module">
import {mountWith, validateWith} from '/web/models/core.js';
import shim from '/web/models/shim-task.js';
import image from '/web/models/image-snapshot.js';
import cri from '/web/models/cri-sandbox.js';
const defs = {'shim-task':shim,'image-snapshot':image,'cri-sandbox':cri};
const states = new Map();
window.events = [];
window.mountAt = (id, width, values={}, key=id) => {
  let state = states.get(key);
  if (!state) {
    const el = document.createElement('section'); el.dataset.instance = key;
    document.querySelector('#host').append(el);
    state = {el}; states.set(key,state);
  }
  state.id=id; state.values=values; state.el.style.width=width+'px';
  const render = () => mountWith(defs[id],state.el,{
    item:{id, group:'runtime'}, values:state.values,
    onChange(values,text) {state.values=values; window.events.push({key,values,text});render();}
  });
  render();
};
window.saved = key => structuredClone(states.get(key).values);
window.unmountAll = () => {document.querySelector('#host').replaceChildren();states.clear();};
window.validate = (id,v) => validateWith(defs[id],{id},v);
window.ready = true;
</script></body></html>'''


def serve(route):
    path = route.request.url[len(ORIGIN):].split('?', 1)[0]
    if path == '/':
        return route.fulfill(status=200, body=PAGE, content_type='text/html; charset=utf-8')
    if path.startswith('/web/'):
        target = (WEB / path[5:]).resolve()
        if target.is_relative_to(WEB) and target.is_file():
            mime = 'text/javascript' if target.suffix == '.js' else mimetypes.guess_type(str(target))[0]
            return route.fulfill(status=200, body=target.read_bytes(), content_type=mime or 'text/plain')
    return route.fulfill(status=404, body='not found')


class RuntimeModelsBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(headless=True)
        cls.page = cls.browser.new_page(viewport={'width': 920, 'height': 900}, reduced_motion='reduce')
        cls.errors = []
        cls.page.on('pageerror', lambda err: cls.errors.append(str(err)))
        cls.page.route('**/*', serve)
        cls.layout_checks = 0

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        if ARTIFACTS:
            (ARTIFACTS / 'browser-summary.json').write_text(json.dumps({
                'layoutChecks': cls.layout_checks, 'pageErrors': cls.errors,
                'widths': [860, 310], 'engine': 'Chromium',
            }, indent=2), encoding='utf-8')

    def setUp(self):
        self.errors.clear()
        self.page.goto(ORIGIN + '/')
        self.page.wait_for_function('window.ready === true')

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def mount(self, model, width, values=None, key=None):
        key = key or model
        self.page.evaluate('([id,w,v,k])=>window.mountAt(id,w,v,k)', [model, width, values or {}, key])
        return self.page.locator(f'[data-instance="{key}"]')

    def click(self, fr, op):
        fr.locator(f'[data-ka-op="{op}"]').click()
        self.layout(fr)

    def read(self, fr, key):
        return fr.locator(f'[data-ka-read="{key}"] dd').inner_text()

    def saved(self, key):
        return self.page.evaluate('key=>window.saved(key)', key)

    def layout(self, fr):
        info = fr.evaluate('''el => {
          const svg=[...el.querySelectorAll('svg.ka-model-svg')].filter(s=>getComputedStyle(s).display!=='none');
          const texts=svg.flatMap(s=>[...s.querySelectorAll('text')]);
          const overlap=[];
          for(let i=0;i<texts.length;i++) for(let j=i+1;j<texts.length;j++) {
            const a=texts[i].getBoundingClientRect(),b=texts[j].getBoundingClientRect();
            if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)
              overlap.push([texts[i].textContent,texts[j].textContent]);
          }
          const outside=[];
          for(const text of texts) {
            const box=text.closest('.ka-model-box');if(!box)continue;
            const rect=box.querySelector('rect').getBoundingClientRect(),t=text.getBoundingClientRect();
            if(t.left<rect.left-1||t.right>rect.right+1||t.top<rect.top-1||t.bottom>rect.bottom+1)outside.push(text.textContent);
          }
          const controls=[...el.querySelectorAll('button')].filter(b=>b.getClientRects().length);
          const controlOverlap=[];
          for(let i=0;i<controls.length;i++)for(let j=i+1;j<controls.length;j++){
            const a=controls[i].getBoundingClientRect(),b=controls[j].getBoundingClientRect();
            if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)controlOverlap.push([controls[i].textContent,controls[j].textContent]);
          }
          return {sw:el.scrollWidth,cw:el.clientWidth,svg:svg.map(s=>s.getAttribute('class')),overlap,outside,controlOverlap};
        }''')
        self.assertLessEqual(info['sw'], info['cw'] + 1, info)
        self.assertEqual(len(info['svg']), 1, info)
        self.assertIn('ka-model-svg-n' if info['cw'] == 310 else 'ka-model-svg-w', info['svg'][0])
        self.assertEqual(info['overlap'], [], info)
        self.assertEqual(info['outside'], [], info)
        self.assertEqual(info['controlOverlap'], [], info)
        type(self).layout_checks += 1

    def snapshot(self, fr, filename):
        if ARTIFACTS:
            fr.screenshot(path=str(ARTIFACTS / filename), animations='disabled')

    def test_shim_visible_controls_both_widths(self):
        for width in (860, 310):
            self.page.evaluate('window.unmountAll()')
            fr = self.mount('shim-task', width)
            self.layout(fr)
            before = len(self.page.evaluate('window.events'))
            self.click(fr, 'start')
            self.assertEqual(len(self.page.evaluate('window.events')), before)
            self.assertIn('created', fr.locator('[role="status"]').inner_text())
            self.assertEqual(self.page.evaluate('document.activeElement.dataset.kaKey'), 'op:start')
            for op in ('register', 'create', 'start'):
                self.click(fr, op)
            self.assertIn('running', self.read(fr, 'task'))
            self.click(fr, 'delete-task')
            self.assertIn('仍在运行', fr.locator('[role="status"]').inner_text())
            fr.locator('[data-ka-set="exitCode"][aria-checked="true"]').focus()
            self.page.keyboard.press('ArrowRight')
            self.assertEqual(self.saved('shim-task')['exitCode'], 1)
            self.assertEqual(self.page.evaluate('document.activeElement.dataset.kaKey'), 'exitCode=1')
            self.click(fr, 'exit')
            self.assertIn('exit=1', self.read(fr, 'receipt'))
            self.click(fr, 'delete-task')
            self.assertEqual(self.read(fr, 'objects'), '配置')
            self.assertIn('exit=1', self.read(fr, 'receipt'))
            self.assertIn('absent', fr.locator('svg.ka-model-svg:visible [data-ka-el="task"]').text_content())
            self.assertIn('未产生', fr.locator('svg.ka-model-svg:visible [data-ka-el="exit"]').text_content())
            self.snapshot(fr, f'shim-task-{width}.png')
            self.click(fr, 'delete-meta')
            self.assertEqual(self.read(fr, 'objects'), '均已回收')
            self.click(fr, 'reset')
            self.assertEqual(self.saved('shim-task'), {})
            self.assertIn('absent', self.read(fr, 'task'))

    def open_conditions(self, fr):
        fr.locator('details').first.locator('summary').click()

    def test_image_failure_recovery_and_separate_writes_both_widths(self):
        for width in (860, 310):
            self.page.evaluate('window.unmountAll()')
            fr = self.mount('image-snapshot', width)
            self.layout(fr)
            self.click(fr, 'prepare')
            self.assertEqual(self.saved('image-snapshot'), {})
            self.open_conditions(fr)
            self.click(fr, 'cache:content')
            self.assertEqual(self.read(fr, 'content'), '4 / 4 个对象')
            self.assertIn('committed 0 / 2；active 0', self.read(fr, 'snapshot'))
            self.click(fr, 'select')
            self.click(fr, 'fetch')
            self.assertIn('缓存命中', self.read(fr, 'last'))
            self.click(fr, 'unpack')
            self.open_conditions(fr)
            self.click(fr, 'fault:space')
            self.click(fr, 'unpack')
            self.assertIn('no space left', self.read(fr, 'last'))
            self.assertIn('committed 1 / 2', self.read(fr, 'snapshot'))
            self.open_conditions(fr)
            self.click(fr, 'fault:none')
            for op in ('unpack', 'prepare', 'write-a'):
                self.click(fr, op)
            self.assertEqual(self.read(fr, 'file'), 'A：changed；B：original')
            self.assertIn('changed', fr.locator('svg.ka-model-svg:visible [data-ka-el="a"]').text_content())
            self.assertIn('original', fr.locator('svg.ka-model-svg:visible [data-ka-el="b"]').text_content())
            saved = self.saved('image-snapshot')
            self.snapshot(fr, f'image-snapshot-{width}.png')
            self.page.reload()
            self.page.wait_for_function('window.ready === true')
            fr = self.mount('image-snapshot', width, saved)
            self.assertEqual(self.read(fr, 'file'), 'A：changed；B：original')
            self.layout(fr)
            self.click(fr, 'pop')
            self.assertEqual(self.read(fr, 'file'), 'A：original；B：original')
            self.click(fr, 'reset')
            self.assertEqual(self.saved('image-snapshot'), {})
            self.assertEqual(self.read(fr, 'content'), '0 / 4 个对象')

    def test_image_platform_failure_and_snapshot_cache(self):
        fr = self.mount('image-snapshot', 310)
        self.open_conditions(fr)
        self.click(fr, 'platform:arm64')
        self.open_conditions(fr)
        self.click(fr, 'fault:platform')
        self.click(fr, 'select')
        self.assertIn('no match for platform linux/arm64', self.read(fr, 'last'))
        self.open_conditions(fr)
        self.click(fr, 'fault:none')
        self.open_conditions(fr)
        self.click(fr, 'cache:snapshots')
        self.click(fr, 'select')
        self.click(fr, 'prepare')
        self.assertIn('active 2', self.read(fr, 'snapshot'))

    def test_cri_network_failure_rebuild_identity_both_widths(self):
        for width in (860, 310):
            self.page.evaluate('window.unmountAll()')
            fr = self.mount('cri-sandbox', width)
            self.layout(fr)
            self.open_conditions(fr)
            self.click(fr, 'cni:fail')
            self.click(fr, 'sandbox')
            self.assertIn('未 Ready', self.read(fr, 'state'))
            self.click(fr, 'create')
            self.assertIn('成功返回后', fr.locator('[role="status"]').inner_text())
            self.click(fr, 'network')
            self.assertIn('CNI ADD 失败', self.read(fr, 'last'))
            self.assertEqual(self.read(fr, 'identity'), 'pod-demo / 无 / 无')
            self.open_conditions(fr)
            self.click(fr, 'cni:ok')
            for op in ('sandbox', 'network', 'create', 'start'):
                self.click(fr, op)
            net = self.read(fr, 'network')
            self.assertEqual(self.read(fr, 'identity'), 'pod-demo / sb-2 / ctr-1')
            self.click(fr, 'rebuild-container')
            self.assertEqual(self.read(fr, 'network'), net)
            self.assertEqual(self.read(fr, 'identity'), 'pod-demo / sb-2 / ctr-2')
            self.assertIn('created', self.read(fr, 'state'))
            self.assertIn('sb-2', fr.locator('svg.ka-model-svg:visible [data-ka-el="sandbox"]').text_content())
            self.assertIn('ctr-2', fr.locator('svg.ka-model-svg:visible [data-ka-el="container"]').text_content())
            self.click(fr, 'start')
            self.snapshot(fr, f'cri-sandbox-{width}.png')
            self.click(fr, 'rebuild-sandbox')
            self.assertEqual(self.read(fr, 'identity'), 'pod-demo / sb-3 / 无')
            self.assertIn('net-3', self.read(fr, 'network'))
            self.click(fr, 'network')
            self.assertIn('attachment-3', self.read(fr, 'network'))
            self.click(fr, 'reset')
            self.assertEqual(self.saved('cri-sandbox'), {})

    def test_cri_host_network_bypasses_add(self):
        fr = self.mount('cri-sandbox', 310)
        self.open_conditions(fr)
        self.click(fr, 'mode:host')
        self.open_conditions(fr)
        self.click(fr, 'cni:fail')
        for op in ('sandbox', 'network', 'create', 'start'):
            self.click(fr, op)
        self.assertEqual(self.read(fr, 'calls'), '0 / 0')
        self.assertIn('host-netns', self.read(fr, 'network'))
        self.assertEqual(self.read(fr, 'state'), 'Ready / running')

    def test_replay_invalid_import_multi_instance_and_keyboard(self):
        for model in ('shim-task', 'image-snapshot', 'cri-sandbox'):
            self.page.evaluate('window.unmountAll()')
            first = {'shim-task': 'register', 'image-snapshot': 'select', 'cri-sandbox': 'sandbox'}[model]
            fr = self.mount(model, 310, key='a')
            other = self.mount(model, 310, key='b')
            fr.locator(f'[data-ka-op="{first}"]').focus()
            self.page.keyboard.press('Enter')
            self.assertNotEqual(self.saved('a'), {})
            self.assertEqual(self.saved('b'), {})
            self.assertEqual(self.page.evaluate('document.activeElement.dataset.kaKey'), f'op:{first}')
            saved = self.saved('a')
            text = fr.locator('.ka-model-read').inner_text()
            self.page.reload()
            self.page.wait_for_function('window.ready === true')
            fr = self.mount(model, 310, saved, key='a')
            self.assertEqual(fr.locator('.ka-model-read').inner_text(), text)
            self.layout(fr)
            # 同一原生按钮以 Space 激活，还原必须发送空增量。
            fr.locator('[data-ka-op="reset"]').focus()
            self.page.keyboard.press('Space')
            self.assertEqual(self.saved('a'), {})
            invalid = {'ops': ['start']}
            self.assertFalse(self.page.evaluate('([id,v])=>window.validate(id,v)', [model, invalid]))
            fr = self.mount(model, 310, invalid, key='a')
            self.assertEqual(fr.locator('[role="alert"]').count(), 1)
            self.assertEqual(self.saved('a'), invalid)
            self.layout(fr)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument('--artifacts', type=pathlib.Path)
    args, remaining = parser.parse_known_args()
    if args.artifacts:
        ARTIFACTS = args.artifacts.resolve()
        ARTIFACTS.mkdir(parents=True, exist_ok=True)
        (ARTIFACTS / 'fixture.html').write_text(PAGE, encoding='utf-8')
    unittest.main(argv=[__file__, *remaining], verbosity=2)
