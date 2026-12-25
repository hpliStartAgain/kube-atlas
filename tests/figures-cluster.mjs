// cluster 课机制图的计算部分。运行：node --test tests/figures-cluster.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const F = (id) => import(`../web/figures/${id}.js`);
const lesson = (id) => JSON.parse(readFileSync(new URL(`../content/cluster/${id}.json`, import.meta.url)));
const outputs = (id) => lesson(id).steps.map((s) => s.output || '').join('\n');
export const IDS = ['pod-journey', 'api-admission', 'etcd-watch', 'controllers', 'scheduler', 'kubelet-sync', 'probes', 'service-path', 'dns-path', 'ingress-tls', 'network-policy', 'pvc-csi', 'rollout', 'node-pressure', 'observe-slo', 'hpa-pdb', 'cluster-ops', 'management-plane'];

test('每课一个模块，默认导出 mount，压缩前不超过 14 KB', async () => {
  for (const id of IDS) {
    const m = await F(id);
    assert.equal(typeof m.default, 'function', id);
    assert.ok(statSync(new URL(`../web/figures/${id}.js`, import.meta.url)).size <= 14 * 1024, id);
  }
});

test('pod-journey：apply 之后的接力与删除补位', async () => {
  const { CREATE, DELETE, podsAt } = await F('pod-journey');
  const open = podsAt(CREATE, 4);
  assert.deepEqual(open.map((p) => [p.name, p.status]), [['k2x9p', 'ContainerCreating'], ['t7m4q', 'Pending']]);
  assert.ok(podsAt(CREATE, CREATE.length).every((p) => p.status === 'Running' && p.node === 'node-1'));
  const after = podsAt([...CREATE, ...DELETE], CREATE.length + DELETE.length);
  assert.deepEqual(after.map((p) => p.name), ['t7m4q', 'w9z2r']);
  assert.notEqual(after[1].uid, podsAt(CREATE, 7)[0].uid);
});

test('api-admission：授权与准入各拦一次，can-i 只问授权', async () => {
  const { admit } = await F('api-admission');
  const base = { who: 'sa', pod: 'priv', label: 'restricted', dry: 'server' };
  const a = admit(base);
  assert.equal(a.stop, 1); assert.equal(a.code, 403); assert.equal(a.canI, false);
  assert.match(a.text, /cannot create resource "pods"/);
  const b = admit({ ...base, who: 'sa-bound' });
  assert.equal(b.stop, 2); assert.equal(b.code, 403); assert.equal(b.canI, true);
  assert.match(b.text, /PodSecurity "restricted:latest"/);
  const ok = admit({ ...base, who: 'sa-bound', pod: 'full' });
  assert.equal(ok.text, 'pod/ok-test created (server dry run)');
  assert.equal(admit({ ...base, who: 'admin', label: 'none', dry: 'real' }).stop, 4);
  for (const t of [a.text, b.text, ok.text]) assert.ok(outputs('api-admission').includes(t), t);
});

test('etcd-watch：压缩线以左续接得 410，重新 LIST 后从最新版本继续', async () => {
  const { model } = await F('etcd-watch');
  let s = model.init();
  assert.deepEqual(model.resume(s), { code: 200, events: [12397, 12420, 12436] });
  s = model.compact(s);
  assert.equal(s.compact, 12420);
  assert.equal(model.resume(s).code, 410);
  s = model.relist(s);
  assert.equal(s.saved, 12436);
  assert.deepEqual(s.lost, [12389, 12436]);
  assert.deepEqual(model.resume(model.write(s)).events, [model.head(model.write(s))]);
  for (const rv of [12345, 12389, 12420]) assert.ok(outputs('etcd-watch').includes(String(rv)) && s.revs.includes(rv));
});

test('controllers：慢启动批次 1、2、4，配额失败后跳过余下批次', async () => {
  const { reconcile } = await F('controllers');
  assert.deepEqual(reconcile(5, 2).map((r) => r.add), [1, 2]);
  assert.deepEqual(reconcile(8, 2).map((r) => r.add), [1, 2, 3]);
  const q = reconcile(5, 2, 3);
  assert.equal(q[q.length - 1].a, 3);
  assert.equal(q.filter((r) => r.note === 'FailedCreate').length, 2);
  assert.deepEqual(reconcile(2, 8), [{ d: 2, a: 2, rm: 6, note: '删 6' }]);
});

test('scheduler：按污点、标签、requests 过滤后打分', async () => {
  const { schedule } = await F('scheduler');
  const r = schedule({ zone: '', cpu: 500, tolerate: false });
  assert.equal(r.win, 'node-6');
  assert.deepEqual(r.nodes.filter((x) => x.reason).map((x) => [x.name, x.reason]), [['node-1', 'cpu'], ['node-4', 'taint'], ['node-5', 'cpu']]);
  const none = schedule({ zone: 'nonexistent', cpu: 500, tolerate: false });
  assert.equal(none.win, null);
  assert.equal(none.message, "0/6 nodes are available: 1 node(s) had untolerated taint {gpu: true}, 5 node(s) didn't match Pod's node affinity/selector.");
  assert.ok(outputs('scheduler').includes("didn't match Pod's node affinity/selector"));
  assert.equal(schedule({ zone: 'b', cpu: 500, tolerate: true }).win, 'node-4');
  assert.equal(schedule({ zone: '', cpu: 2000, tolerate: true }).win, 'node-4');
});

test('kubelet-sync：limits 落成 cpu.max 与 memory.max，QoS 决定目录分支', async () => {
  const { PRESETS, cgroup, UID } = await F('kubelet-sync');
  const lab = cgroup(PRESETS.lab);
  assert.equal(lab.qos, 'Burstable');
  assert.equal(lab.cpuMax, '10000 100000');
  assert.equal(lab.memMax, '33554432');
  const out = outputs('kubelet-sync');
  assert.ok(out.includes('"cpu.max": "10000 100000"') && out.includes('"memory.max": "33554432"'));
  assert.ok(lab.path[2].includes(UID.replace(/-/g, '_')));
  assert.equal(cgroup(PRESETS.equal).qos, 'Guaranteed');
  assert.equal(cgroup(PRESETS.equal).path.length, 3);
  const none = cgroup(PRESETS.none);
  assert.deepEqual([none.qos, none.cpuMax, none.memMax], ['BestEffort', 'max 100000', 'max']);
  assert.equal(cgroup(PRESETS.reqOnly).memMax, 'max');
});

test('probes：连续失败到阈值才改 Ready，端点随后跟上，重启数不变', async () => {
  const { model, FAIL } = await F('probes');
  let s = model.toggle(model.init(), 0);
  for (let i = 1; i < FAIL; i++) s = model.sync(model.tick(s));
  assert.equal(s.pods[0].ready, true);
  s = model.tick(s);
  assert.equal(s.pods[0].ready, false);
  assert.equal(s.pods[0].ep, true);
  s = model.sync(s);
  assert.equal(s.pods[0].ep, false);
  assert.equal(model.request(s).body, 'atlas-web-b');
  s = model.sync(model.tick(model.sync(model.tick(model.sync(model.tick(model.toggle(s, 1)))))));
  assert.deepEqual(model.request(s), { rc: 1, body: null });
  assert.ok(s.pods.every((p) => p.restarts === 0));
  s = model.sync(model.tick(model.toggle(model.toggle(s, 0), 1)));
  assert.ok(s.pods.every((p) => p.ready && p.ep));
});

test('service-path：名单和转发表晚于 Service 更新，请求只看转发表', async () => {
  const { timeline, LAG_EP, LAG_RULE } = await F('service-path');
  const t = timeline([{ t: -20, sel: 'web', port: 8080 }, { t: 7, sel: 'api', port: 8080 }], 14);
  const at = (x) => t.reqs.find((r) => r.t === x);
  assert.equal(at(7 + LAG_EP + LAG_RULE - 1).ok, true);
  assert.equal(at(7 + LAG_EP + LAG_RULE).ok, false);
  assert.deepEqual(t.eps[t.eps.length - 1].pods, []);
  const p = timeline([{ t: -20, sel: 'web', port: 8080 }, { t: 2, sel: 'web', port: 80 }], 9);
  assert.equal(p.eps[p.eps.length - 1].pods.length, 2);
  assert.equal(p.reqs.find((r) => r.t === 8).ok, false);
});

test('dns-path：ndots 与 search 决定候选顺序', async () => {
  const { candidates, resolve } = await F('dns-path');
  assert.deepEqual(candidates('kubernetes.default', 5), ['kubernetes.default.atlas-dns.svc.cluster.local', 'kubernetes.default.svc.cluster.local', 'kubernetes.default.cluster.local', 'kubernetes.default']);
  assert.equal(resolve('kubernetes.default', 5).asked.length, 2);
  assert.equal(resolve('api.example.com', 5).asked.length, 4);
  assert.equal(resolve('api.example.com', 2).asked.length, 1);
  assert.deepEqual(candidates('atlas-web.atlas-dns.svc.cluster.local.', 5), ['atlas-web.atlas-dns.svc.cluster.local']);
  assert.ok(outputs('dns-path').includes('ndots:5'));
});

test('ingress-tls：SNI 选证书，Host 与 path 选路由', async () => {
  const { enter, prefix } = await F('ingress-tls');
  assert.equal(enter('atlas.example.com', '/', false).code, 200);
  assert.equal(enter('www.example.com', '/', false).tlsOk, false);
  assert.equal(enter('www.example.com', '/', true).code, 404);
  assert.equal(enter('atlas.example.com', '/api/v1', false).ri, 1);
  assert.equal(enter('atlas.example.com', '/apix', false).ri, 0);
  assert.equal(prefix('/foo/bar', '/foo'), true);
  assert.equal(prefix('/foobar', '/foo'), false);
});

test('network-policy：方向隔离与允许并集，连接要两头都允许', async () => {
  const { verdict, CONN } = await F('network-policy');
  const v = (on) => CONN.map((c) => verdict(on, c).ok);
  assert.deepEqual(v([]), [true, true]);
  assert.deepEqual(v(['deny']), [false, false]);
  assert.deepEqual(v(['deny', 'dns']), [true, false]);
  assert.deepEqual(v(['deny', 'dns', 'web', 'in']), [true, true]);
  assert.deepEqual(v(['dns']), [true, false]);
  assert.deepEqual(v(['in']), [true, true]);
  assert.equal(verdict(['deny', 'dns', 'web', 'in'], CONN[1]).ing, 'allow');
});

test('pvc-csi：延迟绑定按消费者选区，保护与回收', async () => {
  const { run } = await F('pvc-csi');
  assert.equal(run('wffc', []).pvc, 'Pending');
  const w = run('wffc', ['pod']);
  assert.deepEqual([w.disk, w.stage], ['a', 3]);
  assert.ok(run('immediate', ['pod']).pod.pending);
  assert.ok(run('wffc', ['pod', 'delpvc']).term);
  const g = run('wffc', ['pod', 'delpvc', 'delpod']);
  assert.deepEqual([g.pvc, g.disk], ['Deleted', null]);
  assert.equal(run('wffc', ['pod', 'delpod']).pvc, 'Bound');
});

test('rollout：可用不低于下限、总数不超过上限；探针坏时停住', async () => {
  const { simulate } = await F('rollout');
  const r = simulate(2, 1, 0);
  assert.deepEqual(r.rows.map((x) => [x.old, x.nr, x.nn]), [[2, 0, 0], [2, 0, 1], [1, 1, 0], [1, 1, 1], [0, 2, 0]]);
  assert.ok(r.done);
  for (const rep of [2, 4, 6]) for (const su of [0, 1, 2]) for (const un of [0, 1, 2]) for (const ok of [true, false]) {
    const s = simulate(rep, su, un, ok);
    if (!su && !un) { assert.ok(s.invalid); continue; }
    for (const x of s.rows) {
      assert.ok(x.old + x.nr >= rep - un, `${rep}/${su}/${un}`);
      assert.ok(x.old + x.nr + x.nn <= rep + su, `${rep}/${su}/${un}`);
    }
    assert.ok(ok ? s.done : s.stuck);
  }
  const bad = simulate(2, 1, 0, false);
  assert.equal(bad.rows[bad.rows.length - 1].old, 2);
});

test('node-pressure：超 requests、优先级、超出量排序，驱逐到水位回到阈值以上', async () => {
  const { base, rank, pressure, LINE } = await F('node-pressure');
  assert.deepEqual(rank(base(1000, 0)).map((p) => p.n), ['batch', 'cache', 'api']);
  const r = pressure(base(1750, 0));
  assert.deepEqual(r.evicted, ['batch']);
  assert.ok(r.before < LINE && r.after >= LINE);
  assert.deepEqual(pressure(base(1750, 2000)).evicted, ['cache']);
  assert.deepEqual(pressure(base(1000, 0)).evicted, []);
});

test('observe-slo：允许失败数、剩余预算与燃烧率', async () => {
  const { budget } = await F('observe-slo');
  const b = budget(10, 0.995);
  assert.deepEqual([b.allowed, b.remaining, b.burn, b.sli, b.days, b.hour], [5, -5, 2, 0.99, 15, 0.28]);
  const out = outputs('observe-slo');
  assert.ok(out.includes('allowed errors = 5.0') && out.includes('burn rate = 2.0') && out.includes('budget remaining = -5.0'));
  assert.equal(budget(5, 0.995).remaining, 0);
  assert.equal(budget(0, 0.999).burn, 0);
});

test('hpa-pdb：比例推荐、容差、上下限、缩容窗口与驱逐额度', async () => {
  const { hpa, pdb } = await F('hpa-pdb');
  const h = hpa(100, 100);
  assert.deepEqual([h.util, h.ratio, h.raw, h.clamped, h.final], [100, 2, 8, 6, 6]);
  assert.ok(outputs('hpa-pdb').includes('desiredReplicas = 8'));
  assert.equal(hpa(100, 200).skip, true);
  assert.equal(hpa(100, 200).final, 4);
  const d = hpa(20, 100);
  assert.deepEqual([d.raw, d.clamped, d.wait, d.final], [2, 2, true, 4]);
  assert.equal(pdb(2, 0).allowed, 1);
  assert.equal(pdb(2, 1).allowed, 0);
  assert.equal(pdb(6, 0).allowed, 5);
});

test('cluster-ops：版本窗口跟着 apiserver 走，按计划逐个升级不越界', async () => {
  const { check, PLAN, FROM, TO, COMP } = await F('cluster-ops');
  const v = Object.fromEntries(COMP.map(([id]) => [id, FROM]));
  assert.deepEqual(check(v), []);
  assert.deepEqual(check({ ...v, k1: TO }).map((b) => b.id), ['k1']);
  assert.deepEqual(check({ ...v, cm: TO }).map((b) => b.id), ['cm']);
  assert.deepEqual(check({ ...v, api1: FROM + 2 }).map((b) => b.id).sort(), ['api1', 'api2', 'cm', 'ctl', 'sch']);
  assert.deepEqual(check({ ...v, k1: FROM - 3 }), []);
  assert.equal(check({ ...v, k1: FROM - 4 }).length, 1);
  let x = { ...v };
  for (const id of PLAN) { x = { ...x, [id]: TO }; assert.deepEqual(check(x), [], id); }
});

test('management-plane：断在哪里，只有经过那里的读数变', async () => {
  const { readings } = await F('management-plane');
  const pick = (b) => { const r = readings(b); return [r.ui, r.direct, r.biz]; };
  assert.deepEqual(pick(['agent']), ['Unavailable', 'readyz passed', 'atlas-web']);
  assert.deepEqual(pick(['rancher']), ['打不开', 'readyz passed', 'atlas-web']);
  assert.deepEqual(pick(['api']), ['Unavailable', '连不上', 'atlas-web']);
  assert.deepEqual(pick(['web']), ['Active', 'readyz passed', 'wget 超时']);
  assert.deepEqual(pick([]), ['Active', 'readyz passed', 'atlas-web']);
});
