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
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time


ROOT = Path(__file__).resolve().parent.parent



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
    checks.run('night-chart-browser', ['/usr/bin/python3', ROOT / 'tests/ui_night_chart.py',
               '--artifacts', artifacts / 'night-chart'], timeout=450)
    checks.run('command-paste-browser', ['/usr/bin/python3', ROOT / 'tests/ui_command_paste.py',
               '--artifacts', artifacts / 'command-paste'], timeout=120)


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
            checks.run('module-cache-map', [sys.executable, ROOT / 'scripts/update_cache_map.py', '--check'])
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
