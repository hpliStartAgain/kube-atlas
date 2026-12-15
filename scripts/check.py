#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Run the site checks sequentially; optionally include headless browser checks.

python3 scripts/check.py
python3 scripts/check.py --browser --artifacts /absolute/new/output

Uses existing Python, Node, Playwright and Chromium installations. Generated
site files must already be current. Reports and browser artifacts stay outside
the repository. A failing check or missing prerequisite returns nonzero.
"""
import sys

sys.dont_write_bytecode = True

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import partial
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import mimetypes
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parent.parent
PREFIX = '/kube-atlas/'
LOCAL_TESTS = {
    'models_browser.py': False,
    'runtime_models_browser.py': True,
    'control_models_browser.py': True,
    'explore_browser.py': True,
}


class StaticSite(BaseHTTPRequestHandler):
    def __init__(self, *args, web, **kwargs):
        self.web = web
        super().__init__(*args, **kwargs)

    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.headers.get('Host') != f'127.0.0.1:{self.server.server_port}':
            self.send_error(400, 'Local host required')
            return
        path = unquote(urlsplit(self.path).path)
        if not path.startswith(PREFIX):
            self.send_error(404)
            return
        relative = path[len(PREFIX):] or 'index.html'
        parts = relative.split('/')
        if any(p in ('', '.', '..') or p.startswith('.') or '\\' in p for p in parts):
            self.send_error(404)
            return
        target = self.web
        for part in parts:
            target /= part
            if target.is_symlink():
                self.send_error(404)
                return
        if not target.resolve().is_relative_to(self.web) or not target.is_file():
            self.send_error(404)
            return
        try:
            with target.open('rb') as source:
                self.send_response(200)
                self.send_header('Content-Type', mimetypes.guess_type(target)[0] or 'application/octet-stream')
                self.send_header('Content-Length', str(os.fstat(source.fileno()).st_size))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                shutil.copyfileobj(source, self.wfile)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass

    def deny_write(self):
        self.send_error(405, 'Only static GET is supported')

    do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = deny_write


class SiteServer(HTTPServer):
    request_queue_size = 64

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(5)
        return connection, address


@contextmanager
def site_server(web):
    server = SiteServer(('127.0.0.1', 0), partial(StaticSite, web=web.resolve()))
    worker = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.1}, daemon=True)
    worker.start()
    try:
        yield f'http://127.0.0.1:{server.server_port}{PREFIX}'
    finally:
        server.shutdown()
        server.server_close()
        worker.join(timeout=6)


def stop_process(process):
    """Also stop browser descendants if a check times out or is interrupted."""
    if os.name == 'posix':
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            return
    elif process.poll() is None:
        process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass
    if os.name == 'posix':
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    elif process.poll() is None:
        process.kill()
    process.wait()


class Checks:
    def __init__(self, artifacts, temporary):
        self.artifacts = artifacts
        self.summary = {'started': datetime.now(timezone.utc).isoformat(), 'root': str(ROOT), 'status': 'running', 'checks': []}
        self.env = dict(os.environ, PYTHONDONTWRITEBYTECODE='1', PYTHONUNBUFFERED='1',
                        KUBE_ATLAS_TEST_TMP=str(temporary), TMPDIR=str(temporary),
                        TMP=str(temporary), TEMP=str(temporary))

    def save(self):
        if self.artifacts:
            (self.artifacts / 'summary.json').write_text(json.dumps(self.summary, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    def run(self, name, command, timeout=180):
        print(f'RUN {name}', flush=True)
        row = {'name': name, 'command': [str(c) for c in command], 'status': 'running'}
        self.summary['checks'].append(row)
        self.save()
        started = time.monotonic()
        log = self.artifacts / f'{name}.log' if self.artifacts else None
        stream = log.open('w', encoding='utf-8') if log else None
        if log:
            row['log'] = str(log)
        process = None
        try:
            process = subprocess.Popen(row['command'], cwd=ROOT, env=self.env, stdout=stream,
                                       stderr=subprocess.STDOUT, start_new_session=(os.name == 'posix'))
            try:
                code = process.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                stop_process(process)
                code = 124
                row['error'] = f'Exceeded {timeout} seconds'
            row['returncode'] = code
            row['status'] = 'pass' if code == 0 else 'fail'
            if code:
                stop_process(process)
                raise RuntimeError(f'{name} failed (exit {code})' + (f'; see {log}' if log else ''))
            print(f'PASS {name} ({time.monotonic() - started:.1f}s)', flush=True)
        except BaseException as error:
            if process is not None and process.poll() is None:
                stop_process(process)
            row['status'] = 'fail'
            row.setdefault('error', str(error) or type(error).__name__)
            raise
        finally:
            if stream:
                stream.close()
            row['duration_seconds'] = round(time.monotonic() - started, 3)
            self.save()


def source_manifest():
    paths = [ROOT / 'LICENSE', ROOT / 'LICENSE-CONTENT']
    for directory in ('scripts', 'tests', 'web', 'content', 'labs'):
        paths.extend(p for p in (ROOT / directory).rglob('*') if p.is_file() and '__pycache__' not in p.parts and p.suffix != '.pyc')
    return {p.relative_to(ROOT).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(paths)}


def browser_checks(checks, artifacts):
    tests = ROOT / 'tests'
    ui = sorted(tests.glob('ui_*.py'))
    known = set(LOCAL_TESTS) | {'journeys.py'} | {p.name for p in ui}
    actual = {p.name for p in tests.glob('*.py') if 'playwright' in p.read_text(encoding='utf-8')}
    if actual != known:
        raise RuntimeError(f'Browser test inventory changed: missing={sorted(known - actual)}, unsupported={sorted(actual - known)}')
    checks.run('browser-environment', [sys.executable, '-c',
        'from playwright.sync_api import sync_playwright\n'
        'with sync_playwright() as p:\n'
        ' b=p.chromium.launch(headless=True); print("Chromium", b.version); b.close()'])
    completed = artifacts / 'journeys' / 'archive.json'
    checks.run('journeys', [sys.executable, tests / 'journeys.py', '--full-at', 'nested', '--artifacts', completed.parent], timeout=450)
    if not completed.is_file():
        raise RuntimeError('journeys did not produce the completed archive')
    for name, supports_artifacts in LOCAL_TESTS.items():
        command = [sys.executable, tests / name]
        if supports_artifacts:
            command += ['--artifacts', artifacts / Path(name).stem]
        checks.run(Path(name).stem, command)
    with site_server(ROOT / 'web') as url:
        checks.summary['site_url'] = url
        for path in ui:
            command = [sys.executable, path, '--url', url, '--artifacts', artifacts / path.stem]
            if path.name == 'ui_p2.py':
                command += ['--completed-archive', completed]
            checks.run(path.stem, command)
    checks.summary['site_closed'] = True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--browser', action='store_true', help='also run all existing Python Playwright checks')
    parser.add_argument('--artifacts', type=Path, help='new output directory outside the repository; required with --browser')
    args = parser.parse_args()
    if args.browser and not args.artifacts:
        parser.error('--browser requires --artifacts outside the repository')
    artifacts = args.artifacts.expanduser().resolve() if args.artifacts else None
    if artifacts:
        if artifacts == ROOT or ROOT in artifacts.parents:
            parser.error('--artifacts must be outside the repository')
        if artifacts.exists():
            parser.error('--artifacts must be a new directory')
        artifacts.mkdir(parents=True)
    checks = None
    started = time.monotonic()
    try:
        with tempfile.TemporaryDirectory(prefix='kube-atlas-check-', dir=artifacts) as temporary:
            checks = Checks(artifacts, Path(temporary))
            node = shutil.which('node')
            if not node:
                raise RuntimeError('Node.js is not installed or not on PATH')
            model_tests = sorted((ROOT / 'tests').glob('*.test.mjs'))
            if not model_tests:
                raise RuntimeError('No tests/*.test.mjs files found')
            if artifacts:
                (artifacts / 'source-manifest.json').write_text(json.dumps(source_manifest(), indent=2) + '\n', encoding='utf-8')
            checks.run('build-check', [sys.executable, ROOT / 'scripts/build.py', '--check'])
            checks.run('build-tests', [sys.executable, '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'build*.py'])
            checks.run('node-tests', [node, '--test', '--test-concurrency=1', *model_tests])
            for name in ('ui_state.mjs', 'ui_p2_records.mjs'):
                checks.run(Path(name).stem, [node, ROOT / 'tests' / name, ROOT / 'web'])
            if args.browser:
                browser_checks(checks, artifacts)
            checks.summary['status'] = 'pass'
            print(f'PASS all {len(checks.summary["checks"])} checks', flush=True)
            return 0
    except (Exception, KeyboardInterrupt) as error:
        message = str(error) or type(error).__name__
        print(f'FAIL {message}', file=sys.stderr, flush=True)
        if checks:
            checks.summary.update(status='fail', error=message)
        return 1
    finally:
        if checks:
            checks.summary['duration_seconds'] = round(time.monotonic() - started, 3)
            checks.save()


if __name__ == '__main__':
    sys.exit(main())
