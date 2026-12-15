#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Complete the built catalog through visible controls on disposable profiles.

Build the site first: python3 scripts/build.py
Run: python3 tests/journeys.py --artifacts /absolute/disposable/output
Optional: --site /absolute/copy/web --full-at nested --timeout 420
Requires Python Playwright plus Chromium (default) or WebKit (--engine webkit).
No application/storage injection.
The private GET-only loopback server exposes the same site at / and /kube-atlas/.
--allow-subset is diagnostic only; the default requires the exact 57-item set.
"""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import partial
import hashlib
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
import json
import re
from pathlib import Path
import signal
import sys
import threading
import time
import traceback
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright


SYLLABUS = {
    'kernel': 'ns-handles pid-proc signals mount-propagation cpu-quota memory-oom page-cache pids-limit overlay-copy root-switch capabilities'.split(),
    'runtime': 'oci-bundle runc-life shim-task image-snapshot cri-sandbox veth-pair bridge-fdb route-nat cni-ipam vxlan-mtu volume-mount'.split(),
    'cluster': 'pod-journey api-admission etcd-watch controllers scheduler kubelet-sync probes service-path dns-path ingress-tls network-policy pvc-csi rollout node-pressure observe-slo hpa-pdb cluster-ops management-plane'.split(),
    'incidents': 'api-storm missing-rule dns-delay cpu-latency priority-chain service-selector pending-fit probe-loop oom-restart pull-fail cni-fail pvc-pending disk-pressure rollout-stuck policy-deny mount-fail cri-timeout'.split(),
}
NESTED = '/kube-atlas/'
STEP_MODELS = set((
    'pid-proc cpu-quota overlay-copy oci-bundle runc-life shim-task image-snapshot cri-sandbox '
    'veth-pair bridge-fdb pod-journey controllers scheduler probes etcd-watch service-path rollout'
).split())



def navigate(page, name):
    """Open the actual main navigation, including its compact menu."""
    anchor = page.locator('#primary-navigation').get_by_role('link', name=name, exact=True)
    if not anchor.is_visible():
        page.locator('#mobile-nav-toggle').click()
    anchor.click()


def open_output(page):
    raw = page.locator('.raw-output')
    if raw.count() and raw.get_attribute('open') is None:
        raw.locator('summary').click()


def show_model(page):
    canvas = page.locator('[data-focus-key="canvas-principle"]')
    if canvas.count() and canvas.get_attribute('aria-pressed') != 'true':
        expect(canvas).to_be_visible()
        canvas.press("Enter")
    graph = page.locator('.graph-details')
    if graph.count() and graph.get_attribute('open') is None:
        graph.locator('summary').click()
    page.locator('.ka-model').wait_for(state='visible')

def require(condition, message):
    if not condition:
        raise AssertionError(message)


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def identity(site):
    result = {}
    for path in sorted(site.rglob('*')):
        require(not path.is_symlink(), f'Site contains symlink: {path}')
        if path.is_file():
            result[path.relative_to(site).as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def catalog(site, subset):
    groups, missing = {}, {}
    for group, wanted in SYLLABUS.items():
        rows = json.loads((site / 'data' / f'{group}.json').read_text(encoding='utf-8'))
        require(isinstance(rows, list), f'{group}: expected array')
        ids = [x['id'] for x in rows]
        require(len(ids) == len(set(ids)), f'{group}: duplicate IDs')
        require(not set(ids) - set(wanted), f'{group}: unexpected IDs')
        require(all(x['group'] == group for x in rows), f'{group}: incorrect group')
        missing[group] = sorted(set(wanted) - set(ids))
        groups[group] = sorted(rows, key=lambda row: row['order'])
    require(subset or not any(missing.values()), f'Full catalog required; missing {missing}')
    require(all(groups.values()), 'Diagnostic subset still requires all four groups')
    items = [row for rows in groups.values() for row in rows]
    require(len({x['id'] for x in items}) == len(items), 'IDs overlap across groups')
    return groups, missing


class ReadOnlySite(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        parsed = urlsplit(self.path)
        route = unquote(parsed.path)
        if route == NESTED[:-1]:
            self.send_response(308)
            self.send_header('Location', NESTED)
            self.end_headers()
            return
        if route.startswith(NESTED):
            route = route[len(NESTED) - 1:]
        parts = Path(route.lstrip('/')).parts
        if any(p in ('.', '..') or p.startswith('.') for p in parts):
            self.send_error(404)
            return
        target = Path(self.directory).joinpath(*parts)
        if target.is_dir() and not (target / 'index.html').is_file():
            self.send_error(404)
            return
        self.path = route
        super().do_GET()

    def do_HEAD(self):
        self.send_error(405)


class SiteServer(ThreadingHTTPServer):
    # Browser preconnects may stay idle while another socket requests the ES modules.
    request_queue_size = 64

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(5)
        return connection, address


@contextmanager
def serve(site):
    server = SiteServer(('127.0.0.1', 0), partial(ReadOnlySite, directory=str(site)))
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        yield f'http://127.0.0.1:{server.server_port}'
    finally:
        server.shutdown()
        server.server_close()
        worker.join(timeout=2)


class Journey:
    def __init__(self, page, base, out):
        self.page, self.base, self.out = page, base, out
        self.actions, self.results = [], []
        self.item = None
        self.label = ''

    def action(self, label, fn):
        self.label = label
        row = {'item': self.item, 'action': label, 'status': 'running'}
        self.actions.append(row)
        try:
            result = fn()
            row['status'] = 'pass'
            return result
        except Exception as error:
            row['status'], row['error'] = 'fail', str(error)
            raise
        finally:
            write_json(self.out / 'actions.json', self.actions)

    def button(self, name, scope=None):
        return (scope if scope is not None else self.page).get_by_role('button', name=name, exact=True)

    def open(self, route):
        self.page.goto(self.base + route, wait_until='load')
        self.page.wait_for_load_state('networkidle')
        expect(self.page.locator('.data-warning')).to_have_count(0)

    def incomplete(self):
        expect(self.page.locator('.completion')).to_have_count(0)
        expect(self.page.locator('.page-heading .status')).not_to_have_text('已完成')

    def complete(self):
        expect(self.page.locator('.completion')).to_have_count(1)
        expect(self.page.locator('.page-heading .status')).to_have_text('已完成')

    def output(self, text):
        open_output(self.page)
        expect(self.page.locator('.terminal-result pre')).to_be_visible()
        open_output(self.page)
        require(self.page.locator('.terminal-result pre').inner_text().replace('\r\n', '\n') == text.replace('\r\n', '\n'), 'Terminal result differs from published observation')

    def lesson(self, item):
        page = self.page
        self.item = item['id']
        self.action('open lesson deep link', lambda: self.open('#/learn/' + item['id']))
        page.get_by_test_id('run-step').wait_for()
        self.incomplete()
        for index, step in enumerate(item['steps']):
            if index:
                self.action(f'step {index + 1}: next', lambda: self.button('下一步 →', page.locator('.lesson-panel .step-nav')).click())
            expect(page.locator('.action-body h2')).to_have_text(step['title'])
            if step.get('predict'):
                def blocked():
                    expect(page.get_by_test_id('run-step')).to_be_disabled()
                    self.incomplete()
                    require(page.locator('.step-explanation').count() == 0, 'Unanswered prediction yielded step explanation')
                self.action(f'step {index + 1}: prediction required', blocked)
                prediction = step['predict']
                self.action(f'step {index + 1}: predict', lambda: self.button(prediction['choices'][prediction['answer']], page.locator('.prediction')).click())
            self.action(f'step {index + 1}: execute', lambda: page.get_by_test_id('run-step').click())
            self.output(step['output'])
            if item['id'] in STEP_MODELS:
                frame = page.locator('.ka-model-frame')
                expect(frame).to_be_visible()
                require(bool(frame.inner_text().strip()), 'Missing classroom observation context')
                require(page.locator('.ka-model-svg:visible').count() == 1, 'No active scene for the executed step')
                require(not page.locator('.mode-label.model-mode').count(), 'Step mistaken for a manual simulation')
            page.locator('.step-explanation > summary').click()
            expect(page.locator('.step-explanation > .prose > p')).to_have_text(re.split(r'\n\s*\n', step['explain']))
            self.incomplete()
        quiz = item['quiz']
        wrong = (quiz['answer'] + 1) % len(quiz['choices'])
        self.action('wrong transfer answer', lambda: self.button(quiz['choices'][wrong], page.locator('#quiz')).click())
        self.incomplete()
        expect(page.locator('#quiz .feedback')).to_contain_text('再看看题目里的条件')
        self.action('correct transfer answer', lambda: self.button(quiz['choices'][quiz['answer']], page.locator('#quiz')).click())
        self.complete()
        self.results.append({'id': item['id'], 'group': item['group'], 'revision': item['revision'], 'status': 'pass', 'steps': len(item['steps']), 'predictions': sum(bool(s.get('predict')) for s in item['steps']), 'transfer': 'wrong rejected; correct completed'})
        write_json(self.out / 'items.json', self.results)
        print('PASS lesson', item['id'], flush=True)

    def probe(self, item, probe_id, after=False):
        p = next(p for p in item['probes'] if p['id'] == probe_id)
        def run():
            self.page.locator(f'.probe-list [data-probe-id=\"{probe_id}\"]').click()
            self.page.get_by_test_id('run-probe').click()
            self.output(p['after' if after else 'before'])
            expect(self.page.locator('.terminal-command')).to_have_text('$ ' + (p.get('afterCommand', p['command']) if after else p['command']))
        self.action(('verify ' if after else 'collect ') + probe_id, run)

    def choose(self, phase, index):
        self.action('enter ' + phase, lambda: self.button(phase, self.page.locator('.stage-tabs')).click())
        self.action(f'{phase} choice {index}', lambda: self.page.locator('.action-body .choices > button').nth(index).click())

    def case(self, item):
        page = self.page
        self.item = item['id']
        self.action('open case deep link', lambda: self.open('#/case/' + item['id']))
        page.get_by_test_id('run-probe').wait_for()
        self.incomplete()
        withheld = item['required'][-1]
        for p in reversed(item['probes']):
            if p['id'] != withheld:
                self.probe(item, p['id'])
                self.incomplete()
        hypothesis = next(i for i, x in enumerate(item['hypotheses']) if x['correct'])
        fix = next(i for i, x in enumerate(item['fixes']) if x['correct'])
        self.choose('判断', hypothesis)
        self.choose('修复', fix)
        expect(page.locator('.feedback')).to_contain_text('关键检查还没齐，尚未改动')
        self.incomplete()
        self.action('return to evidence', lambda: self.button('检查', page.locator('.stage-tabs')).click())
        self.probe(item, withheld)
        expect(page.locator('.workbench-bottom')).to_contain_text(f'关键检查 {len(item["required"])} / {len(item["required"])}')
        self.choose('判断', hypothesis)
        self.choose('修复', fix)
        expect(page.locator('.stage-tabs button.active')).to_have_text('复查')
        expect(page.locator('.verification-status')).to_contain_text(f'已复查 0 / {len(item["verify"])}')
        self.incomplete()
        for i, probe_id in enumerate(item['verify']):
            self.probe(item, probe_id, after=True)
            expect(page.locator('.verification-status')).to_contain_text(f'已复查 {i + 1} / {len(item["verify"])}')
            if i < len(item['verify']) - 1:
                self.incomplete()
        self.complete()
        self.action('read completed debrief', lambda: self.button('看复盘 →').click())
        expect(page.locator('.debrief')).to_have_attribute('open', '')
        expect(page.locator('.debrief section').filter(has=page.get_by_role('heading', name='故障原因', exact=True)).locator('.prose > p')).to_have_text(re.split(r'\n\s*\n', item['debrief']['cause']))
        self.action('return to completed scene', lambda: self.page.locator('[data-focus-key=reading-return]').click())
        self.complete()
        self.results.append({'id': item['id'], 'group': item['group'], 'revision': item['revision'], 'status': 'pass', 'required': item['required'], 'verify': item['verify'], 'missing_evidence_fix': 'rejected', 'fresh_verification': 'required'})
        write_json(self.out / 'items.json', self.results)
        print('PASS case', item['id'], flush=True)

    def records(self, items):
        self.open('#/records')
        expect(self.page.locator('.record-row')).to_have_count(len(items))
        expect(self.page.locator('.record-count b').nth(0)).to_have_text(str(len(items)))
        expect(self.page.locator('.record-count b').nth(1)).to_have_text(str(len(items)))
        expect(self.page.locator('.record-count b').nth(2)).to_have_text(str(len(items)))
        for item in items:
            row = self.page.locator('.record-row').filter(has=self.page.get_by_role('heading', name=item['title'], exact=True))
            expect(row).to_have_count(1)
            expect(row.locator('.status')).to_have_text('已完成')
        return {'completed': len(items), 'practiced': len(items), 'attempts': len(items)}

    def export(self, name):
        with self.page.expect_download() as pending:
            self.button('导出 JSON').click()
        path = self.out / name
        pending.value.save_as(str(path))
        return path, json.loads(path.read_text(encoding='utf-8'))


def new_profile(browser, origin, evidence):
    context = browser.new_context(viewport={'width': 1280, 'height': 900}, accept_downloads=True, service_workers='block')
    def guard(route):
        request = route.request
        if request.url.startswith(origin + '/') and request.method == 'GET':
            route.continue_()
        else:
            evidence['blocked_requests'].append({'url': request.url, 'method': request.method})
            route.abort()
    context.route('**/*', guard)
    page = context.new_page()
    page.set_default_timeout(5000)
    page.set_default_navigation_timeout(12000)
    page.on('pageerror', lambda error: evidence['page_errors'].append(str(error)))
    page.on('requestfailed', lambda request: evidence['request_errors'].append({'url': request.url, 'error': request.failure}))
    page.on('response', lambda response: evidence['http_errors'].append({'url': response.url, 'status': response.status}) if response.status >= 400 else None)
    return context, page


def execute(args, evidence):
    site, out = args.site.resolve(), args.artifacts.resolve()
    require(site.is_dir() and (site / 'index.html').is_file(), 'Expected built web directory')
    require(site != out and site not in out.parents and out not in site.parents, 'Artifacts must be outside the served site')
    out.mkdir(parents=True, exist_ok=True)
    source_identity = identity(site)
    write_json(out / 'site-manifest.json', source_identity)
    evidence['script_sha256'] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    evidence['site'] = str(site)
    groups, missing = catalog(site, args.allow_subset)
    items = [x for rows in groups.values() for x in rows]
    evidence.update(counts={g: len(rows) for g, rows in groups.items()}, missing=missing, full_catalog=not any(missing.values()), full_at=args.full_at)
    with serve(site) as origin, sync_playwright() as playwright:
        evidence['engine'] = args.engine
        if args.engine == 'webkit':
            browser = playwright.webkit.launch(headless=True)
        else:
            browser = playwright.chromium.launch(headless=True, args=[
                '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'
            ])
        evidence['browser_version'] = browser.version
        full_base = origin + (NESTED if args.full_at == 'nested' else '/')
        other_base = origin + ('/' if args.full_at == 'nested' else NESTED)
        context, page = new_profile(browser, origin, evidence)
        j = Journey(page, full_base, out)
        try:
            for item in items:
                (j.case if item['group'] == 'incidents' else j.lesson)(item)
            j.item = None
            evidence['progress'] = j.action('read all progress from records UI', lambda: j.records(items))
            archive_path, archive = j.action('download full JSON archive', lambda: j.export('archive.json'))
            require({a['itemId'] for a in archive['attempts']} == {x['id'] for x in items}, 'Exported item set mismatch')
            require(len(archive['attempts']) == len(items), 'Exported attempt count mismatch')
            context.close()
            clean, restored = new_profile(browser, origin, evidence)
            j.page, j.base = restored, other_base
            j.action('open empty profile at alternate path', lambda: j.open('#/records'))
            expect(restored.locator('.record-count b').nth(0)).to_have_text('0')
            expect(restored.locator('.record-row')).to_have_count(0)
            j.action('open import', lambda: j.button('导入记录').click())
            j.action('choose downloaded archive', lambda: restored.get_by_label('选择 JSON 记录文件', exact=True).set_input_files(str(archive_path)))
            expect(restored.get_by_role('dialog')).to_contain_text('文件检查通过。')
            expect(restored.get_by_role('dialog')).to_contain_text(f'本机已有 0 次练习')
            expect(restored.locator('.record-row')).to_have_count(0)
            j.action('confirm archive restoration', lambda: j.button('确认恢复').click())
            expect(restored.locator('dialog')).to_have_count(0)
            evidence['restored_progress'] = j.action('read all restored progress', lambda: j.records(items))
            _, again = j.action('export restored archive', lambda: j.export('restored-archive.json'))
            require(again['attempts'] == archive['attempts'] and again['active'] == archive['active'], 'Restored attempts/events/notes/active IDs differ')
            for group, preferred in [('kernel', 'pid-proc'), ('incidents', 'service-selector')]:
                item = next((x for x in items if x['id'] == preferred), next(x for x in items if x['group'] == group))
                j.item = item['id']
                route = '#/' + ('case/' if group == 'incidents' else 'learn/') + item['id']
                j.action('alternate path completed deep link', lambda: j.open(route))
                j.complete()
                j.action('reload alternate deep link', lambda: restored.reload(wait_until='load'))
                j.complete()
                j.action('read restored timeline', lambda: restored.get_by_role('tab', name='查看本次记录', exact=True).click())
                expect(restored.locator('.timeline-event')).not_to_have_count(0)
                expect(restored.locator('.timeline-heading .status')).to_have_text('已完成')
            clean.close()
            require(not evidence['blocked_requests'], 'Application attempted external or write requests')
            require(not evidence['page_errors'], 'JavaScript page errors')
            require(not evidence['http_errors'], 'HTTP resource errors')
            require(not evidence['request_errors'], 'Resource connection errors')
            require(identity(site) == source_identity, 'Served site changed during execution')
            evidence['passed_items'] = len(j.results)
            evidence['status'] = 'pass' if evidence['full_catalog'] else 'subset-pass'
        except Exception:
            evidence['failure'] = {'item': j.item, 'action': j.label, 'url': j.page.url, 'error': traceback.format_exc()}
            try:
                (out / 'failure-visible.txt').write_text(j.page.locator('body').inner_text(), encoding='utf-8')
                j.page.screenshot(path=str(out / 'failure.png'), full_page=True, timeout=3000)
            except Exception:
                pass
            raise
        finally:
            browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--site', type=Path, default=Path(__file__).resolve().parents[1] / 'web')
    parser.add_argument('--artifacts', type=Path, required=True)
    parser.add_argument('--engine', choices=('chromium', 'webkit'), default='chromium')
    parser.add_argument('--full-at', choices=('root', 'nested'), default='root')
    parser.add_argument('--allow-subset', action='store_true', help='diagnostic only: allow missing catalog IDs')
    parser.add_argument('--timeout', type=int, default=420, help='total deadline in seconds')
    args = parser.parse_args()
    require(10 <= args.timeout <= 1800, 'Timeout must be 10..1800 seconds')
    start = time.monotonic()
    evidence = {'status': 'fail', 'started': datetime.now(timezone.utc).isoformat(), 'command': sys.argv, 'page_errors': [], 'http_errors': [], 'request_errors': [], 'blocked_requests': []}
    def deadline(*_):
        raise TimeoutError('Journey total deadline exceeded')
    old_handler = signal.signal(signal.SIGALRM, deadline)
    signal.alarm(args.timeout)
    try:
        execute(args, evidence)
    except Exception as error:
        evidence['error'] = str(error)
        print(f'FAIL: {error}', file=sys.stderr)
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old_handler)
        evidence['duration_seconds'] = round(time.monotonic() - start, 3)
        args.artifacts.mkdir(parents=True, exist_ok=True)
        write_json(args.artifacts / 'results.json', evidence)
    print(json.dumps({k: evidence[k] for k in ('status', 'duration_seconds')}, ensure_ascii=False))
    return 0 if evidence['status'] in ('pass', 'subset-pass') else 1


if __name__ == '__main__':
    sys.exit(main())
