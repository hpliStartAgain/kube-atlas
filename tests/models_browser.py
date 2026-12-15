#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""场景模型的浏览器测试：挂载、窄屏、键盘、焦点、还原、证据门控与多实例。

只启动一个 headless Chromium，通过请求路由直接读取 web/ 下的文件，不启动 HTTP 服务。
用法：python3 tests/models_browser.py
"""
import json
import mimetypes
import pathlib
import unittest

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    sync_playwright = None

WEB = pathlib.Path(__file__).resolve().parent.parent / 'web'
ORIGIN = 'http://models.test'

PAGE = """<!doctype html><html lang="zh"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/web/models.css">
<body style="margin:0;font-family:sans-serif">
<div id="host"></div>
<script type="module">
import { mountModel } from '/web/models.js';
const host = document.getElementById('host');
const frames = {};
window.events = [];
window.mountAt = (key, item, ctx, width) => {
  let fr = frames[key];
  if (!fr) { fr = document.createElement('div'); fr.dataset.key = key; host.append(fr); frames[key] = fr; }
  fr.style.width = width + 'px';
  let values = ctx.values || {};
  let clean;
  const mount = () => {
    if (clean) clean();
    clean = mountModel(fr, { ...ctx, item, values, onChange(v, text) { window.events.push({ key, values: v, text }); values = v; mount(); } });
  };
  mount();
  return true;
};
window.ready = true;
</script></body></html>"""

LESSONS = {
    'service-path': {'scene': 'service', 'nodes': ['Pod', 'selector', 'EndpointSlice', 'kube-proxy']},
    'pid-proc': {'scene': 'pid', 'nodes': ['unshare', 'PID 1', '/proc']},
    'cpu-quota': {'scene': 'cpu', 'nodes': ['cpu.max', '线程', 'cpu.stat']},
    'overlay-copy': {'scene': 'overlay', 'nodes': ['lower', 'upper', 'merged']},
    'veth-pair': {'scene': 'network', 'nodes': ['netns A', 'veth-a', 'veth-b']},
    'bridge-fdb': {'scene': 'network', 'nodes': ['A', 'br-lab', 'B']},
    'oci-bundle': {'scene': 'oci', 'nodes': ['config.json', 'rootfs', 'runc']},
    'runc-life': {'scene': 'oci', 'nodes': ['create', 'start', 'delete']},
    'pod-journey': {'scene': 'flow', 'nodes': ['kubectl', 'API server', 'kubelet']},
    'controllers': {'scene': 'control', 'nodes': ['队列', '调谐', 'API']},
    'scheduler': {'scene': 'schedule', 'nodes': ['过滤', '打分', '绑定']},
    'route-nat': {'scene': 'network', 'nodes': ['Pod', 'cni0', '宿主路由', '外部'], 'topology': {
        'zones': [{'label': 'Pod netns', 'nodes': [0]}, {'label': '宿主', 'nodes': [1, 2]}, {'label': '外部', 'nodes': [3]}],
        'edges': [{'from': 0, 'to': 1, 'kind': 'forward', 'label': '默认路由'}, {'from': 1, 'to': 2, 'kind': 'forward', 'label': '查表'},
                  {'from': 2, 'to': 3, 'kind': 'forward', 'label': 'SNAT'}, {'from': 3, 'to': 0, 'kind': 'return', 'label': '回包'}]}},
    'memory-oom': {'scene': 'memory', 'nodes': ['进程', 'memcg', 'OOM killer']},
}
SVC_CASE = {
    'id': 'service-selector', 'group': 'incidents', 'scene': 'service', 'nodes': ['客户端', 'Service', 'EndpointSlice', 'Pod'],
    'probes': [{'id': p, 'label': p, 'focus': f} for p, f in [('pods', 3), ('svc', 1), ('slice', 2), ('direct', 3), ('request', 0)]],
}


def item(i):
    return {'id': i, 'group': 'kernel', **LESSONS[i]}


def serve(route):
    path = route.request.url[len(ORIGIN):].split('?', 1)[0]
    if path in ('/', '/index.html'):
        return route.fulfill(status=200, body=PAGE, headers={'content-type': 'text/html; charset=utf-8'})
    if path.startswith('/web/'):
        f = (WEB / path[len('/web/'):]).resolve()
        if str(f).startswith(str(WEB)) and f.is_file():
            ctype = 'text/javascript' if f.suffix == '.js' else (mimetypes.guess_type(str(f))[0] or 'text/plain')
            return route.fulfill(status=200, body=f.read_bytes(), headers={'content-type': ctype + '; charset=utf-8'})
    return route.fulfill(status=404, body='not found')


@unittest.skipIf(sync_playwright is None, 'playwright 未安装')
class ModelBrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(headless=True)
        cls.page = cls.browser.new_page(viewport={'width': 1000, 'height': 900})
        cls.errors = []
        cls.page.on('pageerror', lambda e: cls.errors.append(str(e)))
        cls.page.route(f'{ORIGIN}/**', serve)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.page.goto(f'{ORIGIN}/')
        self.page.wait_for_function('window.ready === true')

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def mount(self, key, it, ctx=None, width=860):
        self.page.evaluate('([k, i, c, w]) => window.mountAt(k, i, c, w)', [key, it, ctx or {}, width])
        return self.page.locator(f'[data-key="{key}"]')

    def events(self):
        return self.page.evaluate('window.events')

    def active_key(self):
        return self.page.evaluate('document.activeElement && document.activeElement.getAttribute("data-ka-key")')

    def test_all_models_mount_both_widths_without_overflow(self):
        for name in LESSONS:
            for width in (310, 860):
                fr = self.mount(f'{name}-{width}', item(name), {'focus': 0}, width)
                info = self.page.evaluate("""el => {
                  const vis = [...el.querySelectorAll('svg.ka-model-svg')].filter(s => getComputedStyle(s).display !== 'none');
                  return {sw: el.scrollWidth, cw: el.clientWidth, svgs: vis.map(s => s.getAttribute('class')), rect: vis.map(s => s.getBoundingClientRect().width)};
                }""", fr.element_handle())
                self.assertLessEqual(info['sw'], info['cw'] + 1, f'{name}@{width} 横向溢出')
                self.assertEqual(len(info['svgs']), 1, f'{name}@{width} 应只显示一张图')
                if name not in ('memory-oom',):
                    want = 'ka-model-svg-n' if width == 310 else 'ka-model-svg-w'
                    self.assertIn(want, info['svgs'][0], f'{name}@{width}')
                self.assertGreater(fr.locator('.ka-model-bound').count(), 0, f'{name} 缺少模型边界')

    def test_keyboard_radiogroup_moves_and_keeps_focus(self):
        self.mount('svc', item('service-path'))
        fr = self.page.locator('[data-key="svc"]')
        fr.locator('[data-ka-key="selector=\\"web\\""]').focus()
        self.page.keyboard.press('ArrowRight')
        self.assertEqual(self.events()[-1]['values'], {'selector': 'api'})
        self.assertEqual(self.active_key(), 'selector="api"')
        self.assertEqual(fr.locator('[data-ka-set="selector"][aria-checked="true"]').inner_text(), 'app=api')
        self.page.keyboard.press('End')
        self.assertEqual(self.events()[-1]['values'], {})
        # 读数随条件变化
        self.page.keyboard.press('Tab')
        self.page.keyboard.press('ArrowLeft')
        self.assertEqual(self.events()[-1]['values'], {'targetPort': 80})
        self.assertIn('失败', fr.locator('[data-ka-read="request"] dd').inner_text())
        self.assertIn('targetPort', fr.locator('.ka-model-status').inner_text())

    def test_reset_restores_defaults_and_focus_stays_inside(self):
        fr = self.mount('cpu', item('cpu-quota'), {'values': {'quota': 100, 'threads': 2}})
        self.assertEqual(fr.locator('.ka-model-badge').inner_text(), '模型推演')
        fr.locator('.ka-model-reset').click()
        self.assertEqual(self.events()[-1]['values'], {})
        self.assertTrue(fr.locator('.ka-model-reset').is_disabled())
        self.assertEqual(fr.locator('[data-ka-read="exhaust"] dd').inner_text(), '第 20 ms')
        self.assertTrue(self.page.evaluate('el => el.contains(document.activeElement)', fr.element_handle()))

    def test_each_model_changes_state_and_resets(self):
        cases = [
            ('pid-proc', 'proc="remount"', 'self', '1'),
            ('cpu-quota', 'quota=100', 'exhaust', '不耗尽'),
            ('overlay-copy', 'op:append:base', 'base', '来自 upper'),
            ('veth-pair', 'linkB="down"', 'b', 'DOWN'),
            ('bridge-fdb', 'op:send', 'fdb', '1 条'),
            ('oci-bundle', 'args="sh"', 'create', 'exec'),
            ('runc-life', 'op:create', 'status', 'status=created'),
            ('pod-journey', 'op:next', 'rs', 'replicas=2'),
            ('controllers', 'op:kill', 'gap', '3 / 2'),
            ('scheduler', 'tolerate="infra"', 'res', 'node-c'),
            ('route-nat', 'op:fwd', 'hop', 'Pod → cni0'),
        ]
        for name, key, read, expect in cases:
            fr = self.mount(f'c-{name}', item(name))
            before = fr.locator(f'[data-ka-read="{read}"] dd').inner_text()
            fr.locator(f'[data-ka-key={json.dumps(key)}]').click()
            after = fr.locator(f'[data-ka-read="{read}"] dd').inner_text()
            self.assertIn(expect, after, name)
            self.assertNotEqual(before, after, name)
            self.assertNotEqual(self.events()[-1]['values'], {}, name)
            self.assertTrue(self.events()[-1]['text'], name)
            fr.locator('.ka-model-reset').click()
            self.assertEqual(self.events()[-1]['values'], {}, name)
            self.assertEqual(fr.locator(f'[data-ka-read="{read}"] dd').inner_text(), before, name)

    def test_rejected_action_gives_feedback_without_change(self):
        fr = self.mount('runc', item('runc-life'))
        n = len(self.events())
        fr.locator('[data-ka-key="op:start"]').click()
        self.assertEqual(len(self.events()), n)
        self.assertIn('container does not exist', fr.locator('.ka-model-status').inner_text())
        self.assertEqual(self.active_key(), 'op:start')

    def svc_text(self, fr):
        """可见文字、SVG 文字、aria-label 与图例，一并用于泄题检查。"""
        return self.page.evaluate("""el => [el.innerText,
          ...[...el.querySelectorAll('svg text')].map(t => t.textContent),
          ...[...el.querySelectorAll('[aria-label]')].map(n => n.getAttribute('aria-label'))].join(' | ')""", fr.element_handle())

    def read(self, fr, key):
        return fr.locator(f'[data-ka-read="{key}"] dd').inner_text()

    def tone(self, fr, el):
        return self.page.evaluate("""([root, k]) => [...root.querySelectorAll(`svg.ka-model-svg-w [data-ka-el="${k}"]`)]
          .map(g => (g.getAttribute('class').match(/ka-model-tone-(\\w+)/) || [])[1])[0]""", [fr.element_handle(), el])

    def test_service_incident_hides_unseen_answers(self):
        fr = self.mount('case0', SVC_CASE, {'seen': [], 'fixed': False})
        text = self.svc_text(fr)
        for secret in ('app=api', '8080', '<none>', '<unset>', '连接失败', '无后端', '拒绝', '匹配 0', '匹配 2', '监听', 'Ready'):
            self.assertNotIn(secret, text)
        self.assertEqual(fr.locator('[data-ka-set="selector"]').count(), 0)
        for key in ('request', 'direct', 'selected', 'available'):
            self.assertEqual(self.read(fr, key), '未查')
        self.assertEqual(fr.locator('.ka-model-cross').count(), 0)
        fr = self.mount('case1', SVC_CASE, {'seen': ['svc'], 'fixed': False})
        self.assertIn('selector app=api', self.svc_text(fr))
        self.assertEqual(self.tone(fr, 'svc'), 'blue', '单独 svc 不能用颜色透露 selector 对错')
        self.assertNotIn('匹配 0', self.svc_text(fr))
        self.assertEqual(fr.locator('[data-ka-set="selector"]').count(), 0, '还缺 Pod 标签，不开放对照')
        self.assertEqual(self.read(fr, 'request'), '未查')
        fr = self.mount('case2', SVC_CASE, {'seen': ['svc', 'pods'], 'fixed': True})
        self.assertEqual(fr.locator('[data-ka-set="selector"][aria-checked="true"]').inner_text(), 'app=web')

    def test_service_single_probes_assert_only_their_layer(self):
        # 只查 pods：标签与就绪可见，不断言监听、端点或匹配
        fr = self.mount('p', SVC_CASE, {'seen': ['pods']})
        text = self.svc_text(fr)
        self.assertIn('app=web · 1/1 Ready', text)
        for secret in ('监听', '8080', '匹配 0', '匹配 2', '无后端', 'app=api', '连接失败'):
            self.assertNotIn(secret, text)
        self.assertEqual(self.read(fr, 'available'), '未查')
        self.assertEqual(self.tone(fr, 'rules'), 'unknown')
        # 只查 request：只有症状，没有端点结论、阻断位置或叉号
        fr = self.mount('r', SVC_CASE, {'seen': ['request']})
        text = self.svc_text(fr)
        self.assertIn('(7) 连接失败', text)
        for secret in ('无后端', '无就绪', '拒绝', '<none>', '<unset>', '匹配 0', '匹配 2', 'app=api'):
            self.assertNotIn(secret, text)
        self.assertEqual(fr.locator('.ka-model-cross').count(), 0)
        self.assertEqual(self.tone(fr, 'rules'), 'unknown')
        self.assertEqual(self.tone(fr, 'client'), 'red')
        # 只查 direct：说明 8080 有正文，不给标签或就绪
        fr = self.mount('d', SVC_CASE, {'seen': ['direct']})
        text = self.svc_text(fr)
        self.assertIn('直连 :8080 有正文', text)
        self.assertNotIn('Ready', text)
        # 只查 slice：<unset> 是事实，匹配 0 由 slice 推出，转发规则只标推断
        fr = self.mount('s', SVC_CASE, {'seen': ['slice']})
        text = self.svc_text(fr)
        self.assertIn('ENDPOINTS <unset>', text)
        self.assertIn('推断：无后端可转发', text)
        self.assertEqual(self.tone(fr, 'rules'), 'purple')
        self.assertNotIn('app=api', text)
        # 组合：svc + pods 比对后才给出匹配
        fr = self.mount('sp', SVC_CASE, {'seen': ['svc', 'pods']})
        self.assertEqual(self.read(fr, 'selected'), '0 个 · app=api 对比标签')
        self.assertEqual(fr.locator('[role="radiogroup"]').count(), 3)
        # 全部取证：仍不画叉，节点规则只有推断
        fr = self.mount('all', SVC_CASE, {'seen': ['pods', 'svc', 'slice', 'direct', 'request']})
        self.assertEqual(fr.locator('.ka-model-cross').count(), 0)
        self.assertEqual(self.tone(fr, 'rules'), 'purple')
        self.assertNotIn('监听', self.svc_text(fr))

    def test_service_model_and_fix_never_reuse_old_evidence(self):
        seen = ['pods', 'svc', 'slice', 'direct', 'request']
        fr = self.mount('m', SVC_CASE, {'seen': seen})
        fr.locator('[data-ka-key="selector=\\"web\\""]').click()
        self.assertTrue(self.read(fr, 'request').startswith('推演 · '))
        for key in ('direct', 'selected', 'available'):
            self.assertTrue(self.read(fr, key).startswith('推演 · '), key)
        self.assertEqual(fr.locator('.ka-model-badge').inner_text(), '模型推演')
        fr.locator('[data-ka-key="targetPort=80"]').click()
        self.assertEqual(self.read(fr, 'request'), '推演 · curl (7) 连接失败')
        self.assertGreater(fr.locator('.ka-model-cross').count(), 0)
        fr.locator('[data-ka-key="op:reset"]').click()
        self.assertEqual(self.read(fr, 'request'), 'curl (7) 连接失败')
        self.assertEqual(fr.locator('.ka-model-cross').count(), 0)
        # 修复后：app.js 只传入修复后重新执行的检查
        fr = self.mount('f0', SVC_CASE, {'seen': [], 'fixed': True})
        for key in ('request', 'direct', 'selected', 'available'):
            self.assertEqual(self.read(fr, key), '未查', key)
        fr = self.mount('f1', SVC_CASE, {'seen': ['slice'], 'fixed': True})
        self.assertIn('PORTS 8080', self.svc_text(fr))
        self.assertEqual(self.read(fr, 'available'), '未查', '默认表格不显示就绪')
        self.assertEqual(self.read(fr, 'request'), '未查')
        fr = self.mount('f2', SVC_CASE, {'seen': ['slice', 'request'], 'fixed': True})
        self.assertEqual(self.read(fr, 'request'), '返回 atlas-web-b')
        # 正式揭示：完整条件与节点规则
        fr = self.mount('rv', SVC_CASE, {'seen': [], 'revealed': True})
        self.assertEqual(fr.locator('.ka-model-badge').inner_text(), '复盘对照')
        self.assertGreater(fr.locator('.ka-model-cross').count(), 0)
        self.assertEqual(fr.locator('details.ka-model-more').count(), 1)

    def test_service_text_does_not_collide(self):
        states = [
            {'seen': []}, {'seen': ['pods', 'svc', 'slice', 'direct', 'request']},
            {'seen': ['slice', 'pods'], 'fixed': True}, {'seen': [], 'revealed': True},
            {'seen': ['svc', 'pods'], 'values': {'selector': 'web', 'targetPort': 80, 'ready': 1}},
        ]
        for i, ctx in enumerate(states):
            for width in (310, 860):
                fr = self.mount(f'c{i}-{width}', SVC_CASE, ctx, width)
                bad = self.page.evaluate("""el => {
                  const svg = [...el.querySelectorAll('svg.ka-model-svg')].find(s => getComputedStyle(s).display !== 'none');
                  const ts = [...svg.querySelectorAll('text tspan, text:not(:has(tspan))')].map(t => [t.textContent, t.getBoundingClientRect()]);
                  const out = [];
                  for (let a = 0; a < ts.length; a++) for (let b = a + 1; b < ts.length; b++) {
                    const [x, r] = ts[a], [y, q] = ts[b];
                    if (r.width && q.width && r.left < q.right - 1 && q.left < r.right - 1 && r.top < q.bottom - 2 && q.top < r.bottom - 2) out.push(x + ' / ' + y);
                  }
                  const box = svg.getBoundingClientRect();
                  for (const [x, r] of ts) if (r.left < box.left - 1 || r.right > box.right + 1) out.push('越界 ' + x);
                  const lis = [...el.querySelectorAll('.ka-model-legend li')].map(li => li.getBoundingClientRect());
                  for (let a = 0; a < lis.length; a++) for (let b = a + 1; b < lis.length; b++) {
                    const r = lis[a], q = lis[b];
                    if (r.left < q.right && q.left < r.right && r.top < q.bottom && q.top < r.bottom) out.push('图例重叠');
                  }
                  return out;
                }""", fr.element_handle())
                self.assertEqual(bad, [], f'state {i} @ {width}')

    def test_invalid_values_are_reported_not_applied(self):
        fr = self.mount('bad', SVC_CASE, {'seen': ['svc', 'pods'], 'values': {'selector': 'db'}})
        self.assertEqual(fr.locator('[role="alert"]').count(), 1)
        self.assertEqual(self.events(), [])
        self.assertEqual(fr.locator('[data-ka-set="selector"][aria-checked="true"]').inner_text(), 'app=api')

    def test_multiple_instances_have_unique_ids_and_cleanup(self):
        self.mount('m1', item('cpu-quota'))
        self.mount('m2', item('cpu-quota'), width=310)
        self.mount('m3', item('veth-pair'))
        ids = self.page.evaluate('[...document.querySelectorAll("[id]")].map(e => e.id)')
        self.assertEqual(len(ids), len(set(ids)))
        left = self.page.evaluate("""async () => {
          const { mountModel } = await import('/web/models.js');
          const el = document.createElement('div'); document.body.append(el);
          const clean = mountModel(el, { item: { id: 'pid-proc' } });
          clean();
          return el.childElementCount;
        }""")
        self.assertEqual(left, 0)

    def test_topology_svg_node_click_and_keyboard_step(self):
        fr = self.mount('topo', item('route-nat'), width=310)
        fr.locator('svg.ka-model-svg-n [data-ka-pick="pick=2"]').click()
        self.assertEqual(self.events()[-1]['values'], {'pick': 2})
        self.assertIn('宿主路由', fr.locator('.ka-model-detail').inner_text())
        fr.locator('[data-ka-key="op:fwd"]').focus()
        self.page.keyboard.press('Enter')
        self.page.keyboard.press('Enter')
        self.assertEqual(self.events()[-1]['values'], {'pick': 2, 'hop': 2})
        self.assertEqual(self.active_key(), 'op:fwd')
        fr.locator('[data-ka-key="op:back"]').click()
        self.assertEqual(self.events()[-1]['values'], {'pick': 2, 'hop': 1})

    def test_reduced_motion_disables_flash(self):
        self.page.emulate_media(reduced_motion='reduce')
        fr = self.mount('rm', item('scheduler'))
        fr.locator('[data-ka-key="cpu=2000"]').click()
        anim = self.page.evaluate('el => [...el.querySelectorAll(".ka-model-changed")].map(n => getComputedStyle(n).animationName)', fr.element_handle())
        self.assertTrue(anim)
        self.assertTrue(all(a == 'none' for a in anim))
        self.page.emulate_media(reduced_motion='no-preference')


if __name__ == '__main__':
    unittest.main(verbosity=2)
