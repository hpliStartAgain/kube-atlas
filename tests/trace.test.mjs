// SPDX-License-Identifier: MIT
// node tests/trace.test.mjs [linux-observations.json kubernetes-observations.json]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(new URL('../web/trace.js', import.meta.url), 'utf8');
const { evidenceFrame, mountTrace } = await import(
  'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
);
const files = process.argv.slice(2);
const inputs = files.length
  ? files
  : ['../labs/linux/observations.json', '../labs/kubernetes/observations.json'].map((p) =>
      fileURLToPath(new URL(p, import.meta.url))
    );
const observations = inputs.flatMap((p) => JSON.parse(readFileSync(p, 'utf8')));
const adapted = new Set([
  'linux-pid-proc',
  'linux-cpu-quota',
  'linux-overlay-copy',
  'linux-veth-bridge',
  'linux-runc-life',
  'linux-runtime-versions',
  'k8s-service-selector',
  'k8s-service-targetport',
  'k8s-readiness',
  'k8s-pending-selector',
  'k8s-cri-task-cgroup',
  'linux-pids-count',
  'linux-memory-kinds',
  'k8s-rollout-stall',
  'linux-container-stack',
]);
const byId = Object.fromEntries(observations.map((o) => [o.id, o]));
const before = JSON.stringify(observations);
function freeze(o) {
  if (o && typeof o === 'object') {
    Object.freeze(o);
    Object.values(o).forEach(freeze);
  }
}
observations.forEach(freeze);

class Element {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.attributes = {};
    this.events = {};
    this.className = '';
    this.ownText = '';
    this.parentNode = null;
    this.classList = {
      add: (c) => {
        this.className += ' ' + c;
      },
    };
  }
  append(n) {
    this.children.push(n);
    n.parentNode = this;
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    nodes.forEach((n) => this.append(n));
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
  }
  addEventListener(k, f) {
    this.events[k] = f;
  }
  set textContent(v) {
    this.ownText = String(v);
    this.children = [];
  }
  get textContent() {
    return this.ownText + this.children.map((c) => c.textContent).join(' ');
  }
}
const doc = { createElement: (tag) => new Element(doc, tag) };
const all = (n) => [n, ...n.children.flatMap(all)];
const host = () => new Element(doc, 'div');
let frames = 0;
for (const o of observations)
  for (let i = 0; i < o.steps.length; i++) {
    const frame = evidenceFrame(o, i);
    if (adapted.has(o.id)) assert.notEqual(frame.kind, 'fallback', `${o.id}:${i}`);
    if (frame.kind === 'fallback' && o.steps[i].output.length <= 65536)
      assert.equal(frame.raw, o.steps[i].output);
    const el = host();
    const calls = [];
    const dispose = mountTrace(el, o, i, (n) => calls.push(n));
    assert.equal(el.children.length, 1);
    assert.equal(el.children[0].dataset.kind, frame.kind);
    const compact = [
      'k8s-service-selector',
      'k8s-service-targetport',
      'k8s-readiness',
      'k8s-rollout-stall',
      'linux-container-stack',
    ].includes(o.id);
    const buttons = all(el).filter((x) => x.tagName === 'button' && x.dataset.step !== undefined);
    assert.equal(
      buttons.length,
      o.steps.length > 1 ? (compact ? Number(i > 0) + Number(i + 1 < o.steps.length) : o.steps.length) : 0
    );
    if (buttons.length) {
      assert.equal(buttons.filter((x) => x.attributes['aria-current'] === 'step').length, compact ? 0 : 1);
      buttons.at(-1).events.click();
      assert.deepEqual(calls, [compact ? (i + 1 < o.steps.length ? i + 1 : i - 1) : o.steps.length - 1]);
    }
    dispose();
    assert.equal(el.children.length, 0);
    frames++;
  }
const cpu = byId['linux-cpu-quota'];
assert.equal(evidenceFrame(cpu, 0).samples.length, 1);
assert.equal(evidenceFrame(cpu, 0).current.user, 2.016603);
assert.equal(evidenceFrame(cpu, 1).current.user, 0.426671);
assert.equal(evidenceFrame(cpu, 1).current.quota.cores, 0.2);
assert.equal(evidenceFrame(cpu, 1).current.throttledUsec, 1632851);
assert.equal(evidenceFrame(cpu, 1).current.userApproximate, true);
assert.equal(evidenceFrame(cpu, 1).current.wallApproximate, true);
assert.equal(evidenceFrame(cpu, 2).samples.length, 3);
assert.equal(evidenceFrame(cpu, 2).current.user, 2.018397);
const restoredCPU = JSON.parse(JSON.stringify(cpu));
restoredCPU.steps[2].output =
  'cpu.max=100000 100000\nwallSeconds≈2.000\n' +
  restoredCPU.steps[2].output.replace(/^cpu.max=.*\n?|^wallSeconds.*\n?/gm, '');
assert.equal(evidenceFrame(restoredCPU, 2).current.quota.cores, 1);
assert.equal(evidenceFrame(restoredCPU, 2).current.wall, 2);
const missingCPU = JSON.parse(JSON.stringify(cpu));
missingCPU.steps[2].output = 'Δnr_throttled=0';
assert.equal(evidenceFrame(missingCPU, 2).current.quota, null);
const missingHost = host();
mountTrace(missingHost, missingCPU, 2, () => {});
assert(!/未记录\s*(s|ms|次|核)|未采集\s+(s|ms|次|核)/.test(missingHost.textContent));
const el = host();
mountTrace(el, cpu, 0, () => {});
assert(!el.textContent.includes('0.426671'));
assert(!el.textContent.includes('1632851'));
assert.equal(evidenceFrame(byId['linux-pid-proc'], 2).kind, 'cleanup');
assert.equal(evidenceFrame(byId['linux-overlay-copy'], 2).kind, 'overlay');
assert.equal(evidenceFrame(byId['linux-veth-bridge'], 3).rc, 0);
assert.equal(evidenceFrame(byId['linux-runc-life'], 0).states.join(','), 'created');
assert.equal(evidenceFrame(byId['linux-runtime-versions'], 0).versions.server, null);
const ready = evidenceFrame(byId['k8s-readiness'], 3);
assert.equal(ready.readyPods, 1);
assert.equal(ready.data.available, 2);
const mismatchHost = host();
mountTrace(mismatchHost, byId['k8s-readiness'], 3, () => {});
assert(mismatchHost.textContent.includes('Pod Ready 1/2'));
assert(mismatchHost.textContent.includes('端点 Ready 2/2'));
assert(mismatchHost.textContent.includes('分次读取'));
assert(!mismatchHost.textContent.includes('HTTP 200'));
assert.equal(ready.serviceHistory.length, 4);
const matrixButtons = all(mismatchHost).filter((x) => x.dataset.column !== undefined);
assert.equal(matrixButtons.length, 4);
matrixButtons[1].events.click();
const matrixCalls = [];
const matrixHost = host();
mountTrace(matrixHost, byId['k8s-readiness'], 3, (n) => matrixCalls.push(n));
all(matrixHost)
  .find((x) => x.dataset.column === '1')
  .events.click();
assert.deepEqual(matrixCalls, [1]);
const firstService = host();
mountTrace(firstService, byId['k8s-service-targetport'], 0, () => {});
assert.equal(all(firstService).filter((x) => x.dataset.column !== undefined).length, 1);
assert(!firstService.textContent.includes('× 1'));
const portService = host();
mountTrace(portService, byId['k8s-service-targetport'], 1, () => {});
assert(portService.textContent.includes('× 1'));
assert(portService.textContent.includes('2/2'));
assert.equal(all(portService).filter((x) => x.tagName === 'details').length, 1);
const appended = JSON.parse(JSON.stringify(byId['k8s-readiness']));
appended.steps = appended.steps.slice(0, 4);
const final = JSON.parse(appended.steps[3].output);
final.phase = 'final_healthy';
final.webPods.forEach((p) => (p.ready = true));
appended.steps.push({ ...appended.steps[3], output: JSON.stringify(final) });
assert.equal(evidenceFrame(appended, 4).total, 5);
assert.equal(evidenceFrame(appended, 4).readyPods, 2);
const extended = { ...cpu, steps: Array.from({ length: 205 }, () => cpu.steps[0]) };
assert.equal(evidenceFrame(extended, 204).total, 205);
const extendedHost = host();
mountTrace(extendedHost, extended, 204, () => {});
assert.equal(
  all(extendedHost).filter((n) => n.tagName === 'button' && n.dataset.step !== undefined).length,
  205
);
assert.equal(evidenceFrame(byId['k8s-service-selector'], 1).data.selected, 0);
assert.equal(evidenceFrame(byId['k8s-service-targetport'], 1).data.available, 2);
assert.equal(evidenceFrame(byId['k8s-service-targetport'], 1).data.targetPort, 80);
assert.equal(evidenceFrame(byId['k8s-pending-selector'], 1).data.bound, false);
const cases = [
  null,
  {},
  { id: 'unknown', steps: [{ output: 'hello' }] },
  { id: 'k8s-readiness', steps: [{ output: '{' }] },
  { id: 'linux-cpu-quota', steps: [{ output: 'x'.repeat(65537) }] },
];
for (const o of cases) {
  const el = host();
  assert.doesNotThrow(() => mountTrace(el, o, 0, null));
  assert(el.textContent.includes('原始证据'));
}
const futureRecord = { id: 'future-record', steps: [{ output: 'new-metric=7' }, { output: 'new-metric=8' }] };
assert.equal(evidenceFrame(futureRecord, 0).raw, 'new-metric=7');
const futureHost = host();
mountTrace(futureHost, futureRecord, 0, () => {});
assert(futureHost.textContent.includes('原始证据'));
if (byId['linux-pids-count']) {
  const record = byId['linux-pids-count'];
  assert.equal(evidenceFrame(record, 1).current.pids, 4);
  assert.equal(evidenceFrame(record, 1).current.procs, 1);
  assert.equal(evidenceFrame(record, 2).current.threads, 1);
  assert.equal(evidenceFrame(record, 3).current.pids, 0);
}
if (byId['linux-memory-kinds']) {
  const record = byId['linux-memory-kinds'];
  assert.equal(evidenceFrame(record, 1).current[0].anon, 16080896);
  assert.equal(evidenceFrame(record, 3).current[0].file, 8388608);
  const last = evidenceFrame(record, 4);
  assert.equal(last.current.length, 2);
  assert.equal(last.current[0]['memory.current'], 7999488);
  assert.equal(last.current[1]['memory.current'], 57344);
  assert.equal(last.current[1].anon, 0);
  assert.equal(last.current[1].file, 0);
  const view = host();
  mountTrace(view, record, 4, () => {});
  assert(view.textContent.includes('2 次采样'));
  assert(view.textContent.includes('memory.current'));
}
if (byId['linux-container-stack']) {
  const record = byId['linux-container-stack'];
  const first = evidenceFrame(record, 0);
  assert.equal(first.kind, 'stack');
  assert.equal(first.stackHistory.length, 1);
  assert.equal(first.data.outerNetDifferentFromHost, true);
  assert.equal(first.data.aggregateLimits['pids.max'], '64');
  const initial = host();
  mountTrace(initial, record, 0, () => {});
  assert.equal(all(initial).filter((n) => n.dataset.assembly !== undefined).length, 1);
  assert(!initial.textContent.includes('HTTP 200'));
  assert(!initial.textContent.includes('copy-up-marker'));
  assert(!initial.textContent.includes('bridge-port'));
  const rootfs = evidenceFrame(record, 1);
  assert.equal(rootfs.data.lowerMarker, 'base-marker');
  assert.equal(rootfs.data.upperMarker, rootfs.data.mergedMarker);
  const created = evidenceFrame(record, 2);
  assert.equal(created.data.runtimeStatus, 'created');
  assert.equal(created.data.containerLimits['memory.max'], '134217728');
  const network = evidenceFrame(record, 3);
  assert.deepEqual(network.data.bridgePorts, ['bridge-port']);
  assert.equal(network.data.outerHasDefaultRoute, false);
  assert.equal(network.data.containerHasDefaultRoute, false);
  const normal = evidenceFrame(record, 4);
  assert.equal(normal.data.client.httpStatus, 200);
  assert.equal(normal.data.client.response.pid, 1);
  assert.equal(normal.data.sameProcess, true);
  const normalView = host();
  mountTrace(normalView, record, 4, () => {});
  assert.equal(all(normalView).filter((n) => n.dataset.column !== undefined).length, 1);
  assert(!normalView.textContent.includes('i/o timeout'));
  const fault = evidenceFrame(record, 5);
  assert.equal(fault.data.runtimeStatus, 'running');
  assert.equal(fault.data.sameProcess, true);
  assert.equal(fault.data.client.exitCode, 2);
  assert.equal(fault.data.client.httpStatus, 0);
  assert.equal(fault.data.client.response, undefined);
  const faultView = host();
  const selected = [];
  mountTrace(faultView, record, 5, (n) => selected.push(n));
  assert(faultView.textContent.includes('未收到状态码'));
  assert(faultView.textContent.includes('宿主视角'));
  assert(!/HTTP\s*0|HTTP 状态码\s*0/.test(faultView.textContent));
  assert.equal(all(faultView).filter((n) => n.dataset.column !== undefined).length, 2);
  all(faultView)
    .find((n) => n.dataset.column === '4')
    .events.click();
  assert.deepEqual(selected, [4]);
  all(faultView)
    .find((n) => n.dataset.assembly === '2')
    .events.click();
  assert.deepEqual(selected, [4, 2]);
  const recovered = evidenceFrame(record, 6);
  assert.equal(recovered.data.client.response.marker, rootfs.data.mergedMarker);
  assert.equal(recovered.data.client.httpStatus, 200);
  assert.equal(recovered.data.sameProcess, true);
  const last = evidenceFrame(record, 7);
  assert.equal(last.data.stoppedBeforeDelete, true);
  assert.equal(last.data.deleteExitCode, 0);
  assert.equal(last.data.aggregateCgroupAbsent, true);
  assert.equal(last.data.hostOwnedMounts, 0);
  const cleaned = host();
  mountTrace(cleaned, record, 7, () => {});
  assert(cleaned.textContent.includes('独立只读复核'));
  assert(cleaned.textContent.includes('没有新的容器请求采样'));
  assert.equal(all(cleaned).filter((n) => n.dataset.column !== undefined).length, 3);
  assert(!all(cleaned).some((n) => n.className.split(' ').includes('ka-trace-stack-network')));
  const invalid = { ...record, steps: [{ output: '{"phase":"unknown"}' }] };
  assert.equal(evidenceFrame(invalid, 0).kind, 'fallback');
}
if (byId['k8s-rollout-stall']) {
  const record = byId['k8s-rollout-stall'];
  const baseline = evidenceFrame(record, 0),
    stall = evidenceFrame(record, 2),
    restored = evidenceFrame(record, 3),
    clean = evidenceFrame(record, 4);
  assert.equal(baseline.kind, 'rollout');
  assert.equal(baseline.rolloutHistory.length, 1);
  assert.equal(baseline.current.deployment.generation, 1);
  assert.equal(stall.current.deployment.generation, 2);
  assert.equal(stall.current.deployment.observedGeneration, 2);
  assert.equal(stall.current.progressing.status, 'False');
  assert.equal(stall.current.progressing.reason, 'ProgressDeadlineExceeded');
  assert.equal(stall.current.request.rc, 0);
  assert.equal(stall.current.deployment.updated, 1);
  assert.equal(stall.current.deployment.ready, 1);
  assert.equal(stall.current.deployment.replicas, 2);
  assert.equal(stall.current.sets.find((s) => s.original).ready, 1);
  assert.equal(stall.current.sets.find((s) => s.original === false).ready, 0);
  assert.equal(stall.current.readyTargets[0].podRole, 'original');
  assert.equal(stall.current.ownershipVerified, true);
  assert.equal(restored.current.deployment.generation, 3);
  assert.equal(restored.current.sets.length, 2);
  assert.equal(restored.current.sets.find((s) => s.original === false).replicas, 0);
  assert.equal(clean.current, null);
  assert.equal(clean.rolloutHistory.length, 4);
  assert.equal(clean.data.independentReadback.sandboxMetadataRemaining, 0);
  const first = host();
  mountTrace(first, record, 0, () => {});
  assert(!first.textContent.includes('ProgressDeadlineExceeded'));
  assert(!first.textContent.includes('复用原 ReplicaSet'));
  assert.equal(all(first).filter((n) => n.dataset.column !== undefined).length, 1);
  const requests = [];
  const stalled = host();
  mountTrace(stalled, record, 2, (n) => requests.push(n));
  assert(stalled.textContent.includes('Progressing=False'));
  assert(stalled.textContent.includes('atlas-rollout-ok'));
  assert(!stalled.textContent.includes('HTTP 200'));
  assert(!stalled.textContent.includes('复用原 ReplicaSet'));
  all(stalled)
    .find((n) => n.dataset.column === '1')
    .events.click();
  assert.deepEqual(requests, [1]);
  const recovered = host();
  mountTrace(recovered, record, 3, () => {});
  assert(recovered.textContent.includes('复用原 ReplicaSet'));
  const cleanup = host();
  mountTrace(cleanup, record, 4, () => {});
  assert(cleanup.textContent.includes('sandbox 元数据'));
  assert(cleanup.textContent.includes('不包含新的 Service 请求采样'));
  assert(!all(cleanup).some((n) => n.className.split(' ').includes('ka-trace-request')));
  const unverified = JSON.parse(JSON.stringify(record));
  const data = JSON.parse(unverified.steps[2].output);
  data.endpointSlices.ownerMatchesService = false;
  unverified.steps[2].output = JSON.stringify(data);
  assert.equal(evidenceFrame(unverified, 2).current.ownershipVerified, false);
  const unverifiedView = host();
  mountTrace(unverifiedView, unverified, 2, () => {});
  assert(unverifiedView.textContent.includes('?原'));
  const incomplete = { ...record, steps: [{ output: JSON.stringify({ deployment: { generation: 1 } }) }] };
  assert.equal(evidenceFrame(incomplete, 0).kind, 'fallback');
}
for (const i of [-1, 999, NaN, 1.5]) assert.equal(evidenceFrame(cpu, i).kind, 'fallback');
const old = host();
const cleanupOld = mountTrace(old, cpu, 0, () => {});
mountTrace(old, cpu, 1, () => {});
cleanupOld();
assert.equal(old.children.length, 1);
const malicious = JSON.parse(JSON.stringify(byId['k8s-service-selector']));
const badData = JSON.parse(malicious.steps[0].output);
badData.webPods[0].name = '<img src=x onerror=alert(1)>';
malicious.steps[0].output = JSON.stringify(badData);
const safe = host();
mountTrace(safe, malicious, 0, () => {});
assert(safe.textContent.includes('<img src=x onerror=alert(1)>'));
assert(!all(safe).some((n) => n.tagName === 'img'));
assert.equal(JSON.stringify(observations), before);
console.log(
  JSON.stringify(
    {
      result: 'pass',
      records: observations.length,
      frames,
      cases: [
        'adapted frames render; unknown records retain raw evidence',
        'stage and matrix callbacks',
        'no future CPU, service or rollout results',
        'CPU restored and missing fields',
        'separate Pod/EndpointSlice counts',
        'fifth step extension',
        'rc is not HTTP',
        'resource counts and two memory samples when present',
        'rollout stall and successful request coexist; original RS restored when present',
        'rollout ownership and independent cleanup when present',
        'container stack assembly and past-only navigation when present',
        'HTTP absent response, PID scopes and independent stack cleanup when present',
        'unknown and invalid data',
        'text-only output',
        'immutable inputs',
      ],
    },
    null,
    2
  )
);
