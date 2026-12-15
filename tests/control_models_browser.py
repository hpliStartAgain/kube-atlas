#!/usr/bin/env python3
"""Run: python3 tests/control_models_browser.py [--artifacts /absolute/private/directory].

单个无头 Chromium；请求由内存路由提供，无需服务器或运行中的集群。
"""
import argparse
import json
import mimetypes
from pathlib import Path
import unittest
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / 'web'
ORIGIN = 'http://control-models.test'
ARTIFACTS = None
PAGE = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/web/models.css">
<style>body{margin:0;font-family:Arial,"PingFang SC",sans-serif;background:#fff}#host{margin:0}</style>
<div id="host"></div><script type="module">
import { mountWith,validateWith } from '/web/models/core.js';
import probes from '/web/models/probes.js';
import rollout from '/web/models/rollout.js';
import watch from '/web/models/etcd-watch.js';
const defs={probes,rollout,'etcd-watch':watch};
window.events=[];
window.mount=(id,width,values={})=>{
 const el=document.getElementById('host');el.style.width=width+'px';
 const def=defs[id], item={id,group:'cluster',nodes:[]};window.events=[];
 window.current=()=>def.compute({...def.defaults(),...values});
 window.valid=v=>validateWith(def,item,v);
 window.remount=()=>mountWith(def,el,{item,values,onChange(v,text){values=v;window.events.push({values:v,text});}});
 window.remount();
};
window.ready=true;
</script></html>'''


def serve(route):
    path = route.request.url.removeprefix(ORIGIN).split('?', 1)[0]
    if path == '/':
        return route.fulfill(status=200, content_type='text/html; charset=utf-8', body=PAGE)
    if path.startswith('/web/'):
        file = (WEB / path[5:]).resolve()
        if file.is_relative_to(WEB) and file.is_file():
            mime = 'text/javascript' if file.suffix == '.js' else mimetypes.guess_type(file)[0] or 'text/plain'
            return route.fulfill(status=200, content_type=mime + '; charset=utf-8', body=file.read_bytes())
    return route.abort()


class ControlModelBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(headless=True)
        cls.page = cls.browser.new_page(viewport={'width': 900, 'height': 1000}, device_scale_factor=1)
        cls.errors = []
        cls.page.on('pageerror', lambda error: cls.errors.append(str(error)))
        cls.page.route('**/*', serve)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.errors.clear()
        self.page.goto(ORIGIN + '/')
        self.page.wait_for_function('window.ready')

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def mount(self, name, width=860, values=None):
        self.page.set_viewport_size({'width': width, 'height': 1000})
        self.page.evaluate('([id,w,v])=>window.mount(id,w,v)', [name, width, values or {}])

    def op(self, name):
        self.page.locator(f'button[data-ka-op="{name}"]').click()

    def setting(self, name, value):
        self.page.locator(f'button[data-ka-set="{name}"][data-ka-val={json.dumps(json.dumps(value, ensure_ascii=False))}]').click()

    def read(self, key):
        return self.page.locator(f'[data-ka-read="{key}"] dd').inner_text()

    def geometry(self):
        return self.page.evaluate('''()=>{
          const root=document.querySelector('.ka-model');
          const svg=[...root.querySelectorAll('.ka-model-svg')].filter(s=>getComputedStyle(s).display!=='none');
          const bad=[];
          if(svg.length!==1)bad.push('visible SVG count '+svg.length);
          for(const s of svg){
            const ts=[...s.querySelectorAll('text tspan, text:not(:has(tspan))')].map(t=>[t.textContent,t.getBoundingClientRect()]);
            const box=s.getBoundingClientRect();
            for(const [t,r] of ts)if(r.left<box.left-1||r.right>box.right+1||r.top<box.top-1||r.bottom>box.bottom+1)bad.push('outside '+t);
            for(let a=0;a<ts.length;a++)for(let b=a+1;b<ts.length;b++){
              const [x,r]=ts[a],[y,q]=ts[b];
              if(r.width&&q.width&&r.left<q.right-1&&q.left<r.right-1&&r.top<q.bottom-2&&q.top<r.bottom-2)bad.push(x+' / '+y);
            }
          }
          const host=document.querySelector('#host');
          if(host.scrollWidth>host.clientWidth+1)bad.push('horizontal overflow');
          if(document.documentElement.scrollWidth>innerWidth+1)bad.push('page overflow');
          return bad;
        }''')

    def test_probes_real_controls_budgets_failure_recovery_and_reset(self):
        for width in (860, 310):
            self.mount('probes', width)
            self.setting('success', 2)
            self.op('pass')
            self.assertIn('未 Ready', self.read('access'))
            self.op('pass')
            self.assertIn('/ Ready', self.read('access'))
            for _ in range(3): self.op('fail')
            self.assertIn('Running / 0', self.read('process'))
            self.assertIn('可响应 / 未 Ready', self.read('access'))
            for _ in range(2): self.op('pass')
            self.assertIn('/ Ready', self.read('access'))
            self.assertEqual(self.geometry(), [])
            self.op('reset')
            self.assertEqual(self.page.evaluate('events.at(-1).values'), {})
            self.assertIn('Running / 0', self.read('process'))

    def test_startup_gate_and_termination_restart_are_operated(self):
        self.mount('probes', 310)
        self.setting('probe', 'liveness')
        self.setting('startup', True)
        self.assertIn('gate:pass', self.page.locator('button[data-ka-op="gate:pass"]').get_attribute('data-ka-op'))
        self.op('gate:pass')
        for _ in range(3): self.op('fail')
        self.assertIn('Terminated / 0', self.read('process'))
        self.op('restart')
        self.assertIn('Running / 1', self.read('process'))
        self.assertTrue(self.page.evaluate('current().gated'))
        self.assertEqual(self.geometry(), [])

    def test_rollout_deadline_repair_and_independent_request_controls(self):
        for width in (860, 310):
            self.mount('rollout', width)
            self.op('start')
            for _ in range(5): self.op('tick')
            self.assertIn('ProgressDeadlineExceeded', self.read('progress'))
            self.assertEqual(self.read('counts'), '2 / 1 / 1')
            self.assertEqual(self.read('request'), '1 / 成功')
            self.assertEqual(self.geometry(), [])
            self.op('repair'); self.op('tick')
            self.assertIn('NewReplicaSetAvailable', self.read('progress'))
            self.assertEqual(self.read('counts'), '1 / 1 / 1')
            self.setting('route', 'broken')
            self.assertEqual(self.read('request'), '1 / 失败')
            self.assertIn('NewReplicaSetAvailable', self.read('progress'))
            self.op('reset')
            self.assertEqual(self.page.evaluate('events.at(-1).values'), {})
            self.assertFalse(self.page.evaluate('current().active'))

    def test_rollout_healthy_delay_and_replica_strategy_controls(self):
        self.mount('rollout', 310)
        self.setting('replicas', 3)
        self.setting('fault', 'none')
        self.setting('minReady', 20)
        self.op('start')
        self.op('tick'); self.op('tick')
        self.assertEqual(self.read('counts'), '4 / 1 / 3')
        self.assertEqual(self.geometry(), [])
        for _ in range(12): self.op('tick')
        self.assertIn('NewReplicaSetAvailable', self.read('progress'))
        self.assertEqual(self.read('counts'), '3 / 3 / 3')
        self.assertEqual(self.geometry(), [])

    def test_watch_disconnect_resume_and_relist_real_controls(self):
        for width in (860, 310):
            self.mount('etcd-watch', width)
            self.op('list'); self.op('watch'); self.op('disconnect')
            self.op('write')
            self.assertIn('1 个', self.read('lag'))
            self.op('watch')
            self.assertEqual(self.page.evaluate('current().received.length'), 1)
            self.op('disconnect'); self.op('delete'); self.op('write'); self.op('write'); self.op('watch')
            self.assertIn('410 Gone', self.read('connection'))
            before = self.page.evaluate('events.length')
            self.op('watch')
            self.assertEqual(self.page.evaluate('events.length'), before)
            self.assertIn('先 LIST', self.page.locator('[role="status"]').inner_text())
            self.assertEqual(self.geometry(), [])
            self.op('list'); self.op('watch'); self.op('write')
            self.assertTrue(self.page.evaluate('current().same'))
            self.assertEqual(self.page.evaluate('current().skipped'), 3)
            self.assertEqual(self.page.evaluate('current().received.length'), 2)
            self.op('reset')
            self.assertEqual(self.read('connection'), 'empty')

    def test_keyboard_groups_and_action_focus_survive_rerender(self):
        self.mount('probes', 310)
        self.page.locator('[data-ka-set="failure"][aria-checked="true"]').focus()
        self.page.keyboard.press('ArrowRight')
        self.assertEqual(self.page.evaluate('events.at(-1).values.failure'), 5)
        self.assertEqual(self.page.evaluate('document.activeElement.dataset.kaVal'), '5')
        self.page.locator('[data-ka-op="pass"]').focus()
        self.page.keyboard.press('Enter')
        self.assertIn('成功 1 次', self.read('last'))
        self.assertEqual(self.page.evaluate('document.activeElement.dataset.kaOp'), 'pass')
        self.page.keyboard.press('Space')
        self.assertIn('成功 2 次', self.read('last'))

    def test_wrong_order_has_feedback_and_does_not_emit_state(self):
        for name, op in [('rollout', 'tick'), ('etcd-watch', 'watch'), ('etcd-watch', 'expire')]:
            self.mount(name)
            self.op(op)
            self.assertEqual(self.page.evaluate('events.length'), 0)
            self.assertTrue(self.page.locator('[role="status"]').inner_text())

    def test_invalid_archives_and_restored_values(self):
        for name, values in [('probes', {'probe': 'liveness', 'success': 2}), ('rollout', {'ops': ['tick']}), ('etcd-watch', {'ops': ['watch']})]:
            self.mount(name, 310, values)
            self.assertEqual(self.page.locator('[role="alert"]').count(), 1)
            self.assertEqual(self.page.evaluate('events.length'), 0)
        for name, values in [('probes', {'ops': ['pass', 'fail']}), ('rollout', {'ops': ['start', 'tick']}), ('etcd-watch', {'ops': ['list', 'watch', 'write']})]:
            self.mount(name, 310, values)
            before = self.page.locator('.ka-model-read').inner_text()
            self.page.evaluate('()=>{window.remount();}')
            self.assertEqual(before, self.page.locator('.ka-model-read').inner_text())

    def test_geometry_and_private_samples(self):
        states = {
            'probes': [{}, {'probe': 'liveness', 'startup': True}, {'probe': 'startup', 'failure': 1, 'ops': ['fail']}, {'ops': ['pass', 'fail', 'fail', 'fail']}],
            'rollout': [{}, {'replicas': 3, 'fault': 'none', 'ops': ['start', 'tick', 'tick']}, {'ops': ['start'] + ['tick'] * 5}],
            'etcd-watch': [{}, {'ops': ['list', 'watch', 'disconnect', 'write', 'expire', 'watch']}, {'ops': ['list', 'watch', 'write', 'delete', 'write']}],
        }
        for name, variants in states.items():
            for width in (860, 310):
                for i, values in enumerate(variants):
                    self.mount(name, width, values)
                    self.assertEqual(self.geometry(), [], f'{name}@{width} state {i}')
                    if ARTIFACTS and i == len(variants)-1:
                        self.page.locator('#host').screenshot(path=str(ARTIFACTS / f'{name}-{width}.png'), animations='disabled')
        if ARTIFACTS:
            (ARTIFACTS / 'fixture.html').write_text(PAGE, encoding='utf-8')

    def test_reduced_motion_and_cleanup(self):
        self.page.emulate_media(reduced_motion='reduce')
        self.mount('probes')
        self.op('pass')
        animations = self.page.locator('.ka-model-changed').evaluate_all('(els)=>els.map(el=>getComputedStyle(el).animationName)')
        self.assertTrue(animations)
        self.assertTrue(all(a == 'none' for a in animations))
        self.page.emulate_media(reduced_motion='no-preference')
        self.assertEqual(self.page.evaluate('''async()=>{
          const {mountWith}=await import('/web/models/core.js');const {default:def}=await import('/web/models/rollout.js');
          const el=document.createElement('div');document.body.append(el);const clean=mountWith(def,el,{item:{id:'rollout'}});clean();return el.childElementCount;
        }'''), 0)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--artifacts', type=Path)
    args, remaining = parser.parse_known_args()
    if args.artifacts:
        ARTIFACTS = args.artifacts.resolve()
        if ARTIFACTS == ROOT or ROOT in ARTIFACTS.parents:
            parser.error('样张目录须位于仓库外')
        ARTIFACTS.mkdir(parents=True, exist_ok=True)
    unittest.main(argv=[__file__, *remaining], verbosity=2)
