// SPDX-License-Identifier: MIT
// Run: node --test tests/figures-node.test.mjs
// 机制图的计算部分。只测算错会误导读者的不变量，不测文案；页面上的表现由 tests/ui_figures.py 检查。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { article, outputs } from './helpers/lessons.mjs';

const ROOT = new URL('../', import.meta.url);
const path = (p) => new URL(p, ROOT);
const load = (id) => import(path(`web/figures/${id}.js`));
const FILES = readdirSync(path('web/figures/')).filter((f) => f.endsWith('.js') && !f.startsWith('_')).map((f) => f.slice(0, -3));
const LESSONS = JSON.parse(readFileSync(path('content/course/syllabus.json'), 'utf8')).parts.flatMap((p) => p.lessons.map((l) => l.id));
const written = (id) => existsSync(path(`content/course/${id}.md`));
const cited = (id) => [...article(id).matchAll(/^::figure ([a-z0-9-]+)\s*$/gm)].map((m) => m[1]);
// 图里标为实测的数要能在课文或实测输出里找到
const has = (id, ...xs) => { const o = outputs(id); for (const x of xs) assert.ok(o.includes(String(x)), `${id} 的课文里应有 ${x}`); };
// 固定种子的随机数，出错时可以原样重放
const dice = (seed) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
const oneOf = (r, xs) => xs[Math.floor(r() * xs.length)];

test('每个图模块都能在 Node 导入，默认导出 mount', async () => {
  for (const id of FILES) assert.equal(typeof (await load(id)).default, 'function', id);
});

test('课与图对得上：引用的图都在，没有多余的图', () => {
  const used = new Set();
  for (const id of LESSONS) {
    if (written(id)) for (const f of cited(id)) { assert.ok(FILES.includes(f), `${id} 引用了不存在的图 ${f}`); used.add(f); }
    // 还没改写的旧课，页面按课 id 找图
    else if (existsSync(path(`content/revision-1/${id}.json`))) { assert.ok(FILES.includes(id), `旧课 ${id} 没有图`); used.add(id); }
  }
  assert.deepEqual(FILES.filter((f) => !used.has(f)), [], '没有课用到的图');
});

// 一课的图代码连同共用框架，压缩后要放得进 TCP 的初始窗口（RFC 6928：10 个报文段，每段 1460 字节），
// 这样一个来回就能取完。读者实际下载的是压缩后的大小，所以不限制源文件大小。
test('每课的图代码压缩后不超过 14600 字节', () => {
  const gz = (f) => gzipSync(readFileSync(path(`web/figures/${f}.js`)), { level: 6 }).length;
  for (const id of LESSONS) {
    const figs = written(id) ? cited(id) : FILES.filter((f) => f === id);
    const kits = new Set(figs.flatMap((f) => [...readFileSync(path(`web/figures/${f}.js`), 'utf8').matchAll(/from '\.\/(_[\w-]+)\.js/g)].map((m) => m[1])));
    const total = [...figs, ...kits].reduce((a, f) => a + gz(f), 0);
    assert.ok(total <= 14600, `${id} 的图共 ${total} 字节`);
  }
});

// ---- 进程、内核与容器 ----

test('process-birth：fork 多出进程，exec 不换编号，wait 之后子进程消失', async () => {
  const m = await load('process-birth');
  const at = m.STAGES.map((_, stage) => m.view({ stage }));
  assert.deepEqual(at.map((v) => v.child), [false, true, true, true, false]);
  assert.equal(at[1].program, '/usr/bin/bash');
  assert.equal(at[2].program, '/bin/true');
  assert.deepEqual(at.slice(1, 4).map((v) => v.memory), ['shared', 'own', 'none']);
  has('process-birth', m.PARENT, m.CHILD, 'execve("/bin/true"');
});

test('pid-proc：重挂 /proc 前后，/proc/self 与 getpid 的关系', async () => {
  const m = await load('pid-proc');
  const s = m.init();
  let v = m.psView(s);
  assert.ok(v.self !== v.getpid && v.rows.length > 2 && !v.proc1Same);
  s.remount = true;
  v = m.psView(s);
  assert.ok(v.self === 1 && v.selfEqualsGetpid && v.rows.length === 2);
  has('pid-proc', m.OUTER, m.OUTER_PS);
});

test('files-mounts：名字删光还不够，最后一个打开者关掉才释放', async () => {
  const m = await load('files-mounts');
  for (const forked of [false, true]) for (const unlinked of [false, true]) for (const closedAll of [false, true]) {
    const v = m.view({ ...m.init(), forked, unlinked, closedAll });
    assert.equal(v.freed, unlinked && closedAll);
    if (!closedAll) assert.equal(v.f1Refs + v.f2Refs, forked ? 6 : 3); // fork 只加引用
    assert.equal(v.openFiles, closedAll ? 0 : 2); // 不加打开对象
  }
  has('files-mounts', m.INODE, m.BLOCK);
});

test('ns-handles：改名只影响指着同一份的进程', async () => {
  const m = await load('ns-handles');
  const names = m.STEPS.map((s, k) => s.procs.map((_, i) => m.answer(k, i)));
  assert.deepEqual(names, [['node-1', 'node-1'], ['node-1', 'node-1'], ['node-1', 'notes-a'], ['node-1', 'notes-a', 'notes-a'], ['node-1', 'notes-a', 'notes-a', 'notes-a']]);
  has('ns-handles', m.HOST_UTS, m.NEW_UTS);
});

test('signals：1 号没有处理函数时 TERM 被丢掉，外面来的 KILL 挡不住', async () => {
  const { fate } = await load('signals');
  for (const from of ['same', 'outer']) for (const target of ['init', 'child']) {
    assert.equal(fate({ target, sig: 'TERM', from, handler: true }), 'handler');
    assert.equal(fate({ target, sig: 'TERM', from, handler: false }), target === 'init' ? 'drop' : 'exit');
    for (const handler of [true, false]) assert.equal(fate({ target, sig: 'KILL', from, handler }), target === 'init' && from === 'same' ? 'drop' : 'exit');
  }
});

test('mount-propagation：shared 双向，slave 只进不出，private 互不可见', async () => {
  const m = await load('mount-propagation');
  for (const [mode, L, R] of [['shared', true, true], ['slave', true, false], ['private', false, false]]) {
    const s = m.init(mode);
    assert.equal(m.mountOn(s, 'L'), L);
    assert.equal(m.mountOn(s, 'R'), R);
    assert.equal(s.L.length, 2 + (R ? 1 : 0));
    assert.equal(s.R.length, 2 + (L ? 1 : 0));
  }
});

test('capabilities：位图与能力名单互相换得回来', async () => {
  const m = await load('capabilities');
  for (const hex of Object.values(m.PRESETS)) { assert.equal(m.encode(m.decode(hex)), hex); has('capabilities', hex); }
  assert.equal(m.decode(m.PRESETS.host).length, m.CAPS.length);
  assert.equal(m.decode(m.PRESETS.docker).length, 14);
  const bit = (name) => m.CAPS.indexOf(name);
  // 编号取自 include/uapi/linux/capability.h
  assert.deepEqual(['chown', 'net_bind_service', 'net_raw', 'sys_module', 'sys_admin', 'sys_time'].map(bit), [0, 10, 13, 16, 21, 25]);
  for (const [, b] of m.OPS) assert.ok(b < m.CAPS.length);
});

test('oci-bundle：三份能力的位图就是第 0、5、10 位', async () => {
  const { view } = await load('oci-bundle');
  const { decode } = await load('capabilities');
  const all = view({ uts: 1, mem: 1, cap: 1, ro: 1 }), none = view({});
  assert.deepEqual(decode(all.cap.v), [0, 5, 10]);
  assert.equal(decode(none.cap.v).length, 41);
  assert.equal(Number(all.mem.v), 50 * 1024 * 1024);
  has('oci-bundle', all.cap.v, all.mem.v, all.ro.v, none.cap.v);
});

test('user-ns：换算只在 65536 个编号之内，时间永远改不了', async () => {
  const m = await load('user-ns');
  assert.equal(m.outside(0, false), 0);
  assert.equal(m.outside(0, true), m.BASE);
  assert.equal(m.outside(m.SIZE - 1, true), m.BASE + m.SIZE - 1);
  assert.equal(m.outside(m.SIZE, true), null);
  assert.deepEqual(m.OPS.map((_, op) => m.can(op, 0, false)), [true, true, false, false]);
  assert.deepEqual(m.OPS.map((_, op) => m.can(op, 0, true)), [true, false, true, false]);
  has('user-ns', m.BASE, m.SIZE);
});

test('cgroup-tree：上一级的账等于自己的加上各小组的', async () => {
  const { STEPS, MB, usage } = await load('cgroup-tree');
  STEPS.forEach((s, i) => {
    const alive = Object.keys(s.where).reduce((a, p) => a + MB[p], 0);
    assert.equal(usage(i, 'root').mb, alive);
    if (s.groups.includes('web')) assert.equal(usage(i, 'notes').mb, usage(i, 'web').mb + usage(i, 'job').mb);
    if (s.limit) assert.ok(usage(i, 'notes').mb <= s.limit);
  });
});

test('cpu-quota：全组共用一份配额，一个周期最多用这么多', async () => {
  const { plan, PERIOD, CPUS } = await load('cpu-quota');
  for (let quota = 10; quota <= 400; quota += 10) for (let n = 1; n <= CPUS; n++) {
    const p = plan(quota, n);
    assert.ok(p.run * n <= quota + 1e-9 && p.run <= PERIOD && Math.abs(p.run + p.wait - PERIOD) < 1e-9);
    assert.equal(p.wait > 0, quota < n * PERIOD); // 线程数乘周期超过配额才会被停
  }
  assert.equal(plan(20, 2).run, 10);
  has('cpu-quota', plan(20, 2).cpuMax);
});

test('memory-oom：总量不过上限，文件页够丢就不杀进程', async () => {
  const m = await load('memory-oom');
  const r = dice(1);
  for (let round = 0; round < 200; round++) {
    const s = m.init();
    for (let i = 0; i < 12; i++) {
      const file = s.file, over = s.anon + s.file + 10 - m.LIMIT, dead = s.dead;
      const how = m.take(s, oneOf(r, ['anon', 'file']));
      assert.equal(how, dead ? 'dead' : over <= 0 ? 'ok' : file >= over ? 'reclaim' : 'oom');
      assert.ok(s.anon + s.file <= m.LIMIT && s.file >= 0);
    }
  }
});

test('page-cache：占用不过上限，丢掉的只能是干净页', async () => {
  const m = await load('page-cache');
  const r = dice(2);
  for (let round = 0; round < 200; round++) {
    const s = m.init();
    for (let i = 0; i < 20; i++) {
      const dirty = s.dirty, act = oneOf(r, ['write', 'sync', 'eat']);
      m[act](s);
      assert.ok((s.w - s.lo) * m.CELL + s.anon <= m.LIMIT);
      assert.equal(s.dirty, act === 'sync' ? 0 : act === 'write' && s.dirty !== dirty ? 2 : dirty, '脏页没写回就丢了');
    }
  }
});

test('pids-limit：线程和僵尸都占名额，僵尸不在 cgroup.procs 里', async () => {
  const m = await load('pids-limit');
  const r = dice(3);
  const s = m.init();
  for (let i = 0; i < 2000; i++) {
    const before = m.current(s), seen = m.listed(s), full = before >= m.MAX, act = oneOf(r, ['addThread', 'fork', 'exitChild', 'reap']);
    const ok = m[act](s);
    if (act === 'addThread' || act === 'fork') assert.equal(ok, !full);
    if (act === 'exitChild') assert.deepEqual([m.current(s), m.listed(s)], [before, seen - ok]);
    if (act === 'reap') assert.deepEqual([m.current(s), m.listed(s)], [before - ok, seen]);
    assert.ok(m.current(s) <= m.MAX);
    if (s.ps[0].t > 4) Object.assign(s, m.init());
  }
});

test('overlay-copy：怎么改 merged，下层都不变', async () => {
  const m = await load('overlay-copy');
  const s = m.init(), low = JSON.stringify(s.low);
  assert.equal(m.append(s, 'motd'), 'copied');
  assert.equal(m.append(s, 'motd'), 'again');
  assert.equal(m.view(s, 'motd').from, 'upper');
  m.remove(s, 'busybox');
  assert.equal(m.view(s, 'busybox'), null);
  assert.equal(m.append(s, 'busybox'), 'blocked');
  m.recreate(s, 'busybox');
  assert.equal(m.view(s, 'busybox').from, 'upper');
  assert.equal(m.view(s, 'alpine-release').from, 'lower');
  assert.equal(JSON.stringify(s.low), low);
  has('overlay-copy', ...low.match(/\d[\d.]+/g), m.init().low['alpine-release']);
});

test('image-snapshot：第二个版本只下载不同的层', async () => {
  const m = await load('image-snapshot');
  const s = m.init();
  assert.deepEqual(m.pull(s, 'old').got, m.IMAGES.old.layers);
  const second = m.pull(s, 'neu');
  assert.deepEqual(second.got, ['neu']);
  assert.equal(second.bytes, m.LAYERS.neu.size + m.IMAGES.neu.extra);
  assert.equal(m.pull(s, 'neu').bytes, 0);
  has('image-snapshot', ...Object.values(m.LAYERS).flatMap((l) => [l.d, l.size]), ...Object.values(m.IMAGES).map((i) => i.name));
});

// ---- 网络 ----

test('bridge-fdb：不发回来路；没学到就泛洪，学到了只送一个口', async () => {
  const m = await load('bridge-fdb');
  const r = dice(4), ks = Object.keys(m.WHO);
  for (let round = 0; round < 50; round++) {
    let fdb = [];
    for (let i = 0; i < 10; i++) {
      const src = oneOf(r, ks), dst = oneOf(r, [...ks.filter((k) => k !== src), 'all']);
      const known = fdb.includes(dst), x = m.send(fdb, src, dst);
      assert.ok(!x.to.includes(src) && x.fdb.includes(src));
      assert.ok(dst === 'all' || x.to.includes(dst));
      assert.equal(x.to.length, known ? 1 : ks.length - 1);
      fdb = x.fdb;
    }
  }
});

test('route-nat：成功的走法里，回来的地址正好是去时的对调', async () => {
  const { FLOWS } = await load('route-nat');
  for (const [k, f] of Object.entries(FLOWS)) {
    const [first, last] = [f.on[0], f.on.at(-1)];
    assert.deepEqual([last[2], last[3], last[1]], [first[3], first[2], first[0]], `${k}：发起方认不出这个回答`);
    assert.ok(f.on.every((h) => !h[5]) && f.off.at(-1)[5]);
    for (const hops of [f.on, f.off]) for (let i = 1; i < hops.length; i++) assert.equal(hops[i][0], hops[i - 1][1], `${k} 第 ${i + 1} 跳接不上`);
    for (const h of [...f.on, ...f.off]) for (const end of [h[2], h[3]]) has('route-nat', ...end.split(':'));
  }
});

test('netfilter-conntrack：路过的包不进 INPUT，同网桥的一个关口也不过', async () => {
  const { count, HOOKS } = await load('netfilter-conntrack');
  assert.deepEqual(Object.keys(HOOKS), ['pre', 'in', 'fwd', 'out', 'post']);
  assert.deepEqual(['local', 'pass', 'self', 'bridge'].map(count), [[1, 1, 0, 0, 0], [1, 0, 1, 0, 1], [0, 0, 0, 1, 1], [0, 0, 0, 0, 0]]);
});

test('vxlan-mtu：套上 50 字节以后，刚好等于链路 MTU 能过，多一个字节都不行', async () => {
  const { GATE_STEPS } = await load('vxlan-mtu');
  for (const g of GATE_STEPS) { assert.equal(g.overhead, 8 + 8 + 20 + 14); assert.equal(g.pass, g.inner + g.overhead <= g.gate, g.name); }
  assert.ok(GATE_STEPS.some((g) => g.inner + g.overhead === g.gate) && GATE_STEPS.some((g) => !g.pass));
  has('vxlan-mtu', ...GATE_STEPS.map((g) => g.gate), 98, 148);
});

test('network-policy：两头的门都开才通，用名字还要 DNS 那道门', async () => {
  const { STAGES, PODS } = await load('network-policy');
  for (const s of STAGES) for (const p of PODS) {
    const d = s.doors[p], open = (x) => x !== 'closed';
    const addr = open(d.egNotes) && open(d.inNotes);
    assert.deepEqual(s.rows[p].slice(0, 2).map((x) => x === 'o'), [addr, addr && open(d.egDns)], `${s.name} ${p}`);
  }
});

// ---- 控制面 ----

test('raft：提交过的内容不能丢；当选要过半数', async () => {
  const { COMMON, RULE, NAMES } = await load('raft');
  const half = Math.floor(NAMES.length / 2) + 1;
  const have = (s, i, v) => s.logs.filter((l) => l[i]?.[0] === v[0] && l[i]?.[1] === v[1]).length;
  for (const s of COMMON) for (let i = 0; i < s.done; i++) assert.ok(have(s, i, s.logs[0][i]) >= half);
  for (const rule of ['own', 'count']) for (const s of RULE[rule]) if (s.votes) {
    assert.equal(s.leader !== null, s.votes.length >= half, `${rule}：票数与当选不符`);
    // 投票规矩：最后一条的任期不比候选人大才投
    const last = (k) => s.logs[k].at(-1)[1];
    for (const k of s.votes) assert.ok(last(k) <= last(4));
    for (const k of s.refuse ?? []) assert.ok(last(k) > last(4));
  }
  const kept = RULE.own.at(-1), lost = RULE.count.at(-1), blue = COMMON.at(-1).logs[0][1];
  assert.ok(have(kept, 1, blue) >= half && kept.leader === null);
  assert.ok(lost.bad && lost.done >= 2 && have(lost, 1, blue) < half);
});

test('raft-partition：少数派写不成，已提交的不会改，一个任期只有一个领导者', async () => {
  const { STEPS } = await load('raft-partition');
  const settled = new Map(), leaders = new Map();
  for (const s of STEPS) {
    s.logs.forEach((log, n) => { for (let i = 14; i <= s.done[n]; i++) {
      const v = log[i - 14].join();
      assert.ok(s.logs.filter((l) => l[i - 14]?.join() === v).length >= 3, `第 ${i} 条没过半数`);
      assert.equal(settled.get(i) ?? v, v, `第 ${i} 条提交后变了`); settled.set(i, v);
    } });
    s.roles.forEach((role, n) => { if (role === '领导者') { assert.equal(leaders.get(s.term[n]) ?? n, n); leaders.set(s.term[n], n); } });
  }
  assert.ok(![...settled.values()].some((v) => v.startsWith('红')));
  assert.equal(new Set(STEPS.at(-1).logs.map(String)).size, 1);
});

test('etcd-watch：从续上的地方起，自己的变化一条不漏；忘掉了就必须重新列', async () => {
  const m = await load('etcd-watch');
  const r = dice(5);
  for (const mark of [false, true]) for (let round = 0; round < 200; round++) {
    const s = m.init(mark), missed = [];
    for (let i = 0; i < 30; i++) {
      const act = oneOf(r, ['mine', 'other', 'other', 'cut', 'resume']);
      if (act === 'mine' || act === 'other') { if (!s.on && act === 'mine') missed.push(s.head + 1); m.change(s, act === 'mine'); }
      else if (act === 'cut') { if (!s.gone) m.cut(s); }
      else if (!s.on) {
        const lost = s.dropped && s.win[0].r > s.rv + 1, n = m.resume(s);
        assert.equal(n === -1, lost);
        if (n === -1) m.relist(s); else assert.equal(n, missed.length);
        missed.length = 0;
      }
      assert.ok(s.rv <= s.head && s.win.length <= m.CAP);
    }
  }
});

test('etcd-storage：压缩不缩文件，碎片整理才缩；最新一版不丢', async () => {
  const m = await load('etcd-storage');
  const r = dice(6);
  for (let round = 0; round < 200; round++) {
    const s = m.init();
    for (let i = 0; i < 20; i++) {
      const size = s.pages.length, last = s.idx.at(-1), act = oneOf(r, ['put', 'put', 'del', 'compact', 'defrag']);
      if ((act === 'put' || act === 'del') && m.full(s) || act === 'del' && (!last || last.t)) continue;
      m[act](s);
      if (act === 'compact') { assert.equal(s.pages.length, size); assert.deepEqual(s.idx, last && !last.t ? [last] : []); }
      if (act === 'defrag') assert.equal(s.pages.length, m.used(s));
      assert.ok(s.pages.length <= m.CAP);
      assert.deepEqual(s.pages.filter(Boolean).map((p) => p.r).sort((a, b) => a - b), s.idx.map((x) => x.r));
    }
  }
});

test('informer：名字不重复排队，正在做的不在队里，最后一次变化总会做到', async () => {
  const m = await load('informer');
  const r = dice(7);
  for (let round = 0; round < 300; round++) {
    const s = m.init(), done = { ...s.cache };
    const finish = () => { done[s.doing] = s.seen; m.done(s); };
    for (let i = 0; i < 30; i++) {
      const act = oneOf(r, ['change', 'change', 'get', 'done']);
      if (act === 'change') {
        const name = oneOf(r, m.NAMES), how = m.change(s, name);
        // 只有答「合并」「排上」时，名字才真的在队里；图按这个答案决定圆点落在哪一格
        assert.equal(s.queue.includes(name), how === 'queued' || how === 'merged', how);
      } else if (act === 'get') m.get(s); else if (s.doing) finish();
      assert.equal(new Set(s.queue).size, s.queue.length);
      assert.ok(!s.queue.includes(s.doing) && s.works <= s.events);
    }
    while (s.doing || s.queue.length) { if (s.doing) finish(); else m.get(s); }
    assert.deepEqual(done, s.cache);
  }
});

test('controllers：记一笔就不会多建', async () => {
  const m = await load('controllers');
  const most = (note) => { const s = m.init(note); let n = 0; for (let i = 0; i < m.LAST; i++) { m.next(s); n = Math.max(n, s.real.length); } return [n, s.real.length]; };
  assert.deepEqual(most(true), [3, 3]);
  assert.deepEqual(most(false), [4, 3]);
});

test('scheduler：选中的节点放得下，而且剩得最多', async () => {
  const m = await load('scheduler');
  for (const want of [0.5, 1, 2, 3, 4, 5]) {
    const nodes = m.NODES(), best = m.pick(nodes, want), fit = nodes.filter((n) => !m.why(n, want));
    if (!fit.length) { assert.equal(best, null); continue; }
    assert.ok(!best.off && m.sum(best.use) + want <= m.CPU);
    assert.equal(m.score(best, want), Math.max(...fit.map((n) => m.score(n, want))));
  }
});

test('scheduling-policy：放完以后各区相差不过 maxSkew，关掉的区仍算最少', async () => {
  const m = await load('scheduling-policy');
  const gap = (s) => Math.max(...s.c) - Math.min(...s.c);
  for (const max of [1, 2]) {
    const s = { ...m.init(), max };
    for (let i = 0; i < 9; i++) { assert.notEqual(m.put(s), -1); assert.ok(gap(s) <= max); }
    s.off = true;
    let n = 0;
    while (m.put(s) !== -1) { assert.ok(++n < 10); assert.ok(gap(s) <= max && s.last !== 2); }
    assert.deepEqual(s.c.slice(0, 2), [s.c[2] + max, s.c[2] + max]);
  }
});

test('hpa-pdb：图上写出的每个算式都算得对，读数出自实测', async () => {
  const { MODES } = await load('hpa-pdb');
  const sums = MODES.hpa.steps.flatMap((s) => [...`${s.name} ${s.formula} ${s.fShort}`.matchAll(/(\d+)\s*×\s*(\d+)%?\s*÷\s*(\d+)%?\s*=\s*(\d+(\.\d+)?)/g)].map((m) => ({ n: +m[1], use: +m[2], goal: +m[3], says: m[4] })));
  assert.ok(sums.length >= 6);
  for (const x of sums) {
    assert.equal(((x.n * x.use) / x.goal).toFixed(x.says.split('.')[1]?.length ?? 0), x.says, `${x.n} × ${x.use} ÷ ${x.goal}`);
    has('hpa-pdb', `${x.use}%`);
  }
});

test('control-plane-ha：只有冻住那种情形，两个副本会同时干活', async () => {
  const m = await load('control-plane-ha');
  assert.deepEqual(['kill', 'cut'].map(m.overlap), [[], []]);
  assert.deepEqual(m.overlap('freeze'), [[m.FAIL + m.FREEZE, m.FAIL + m.FREEZE + m.DEADLINE]]);
  assert.ok(m.DEADLINE < m.LEASE);
  for (const k of ['kill', 'cut', 'freeze']) assert.equal(m.plan(k).takeover - Math.max(...m.renews(k).filter((x) => x[1] === 'A').map((x) => x[0])), m.LEASE);
});

test('api-authn：有人报错又没人认识，就是 401，轮不到匿名', async () => {
  const { CASES } = await load('api-authn');
  for (const [k, c] of Object.entries(CASES)) {
    const known = c.v.slice(0, 3).indexOf('ok'), bad = c.v.includes('bad');
    assert.equal(c.stop === 0, known < 0 && bad, k);
    assert.equal(c.who === null, c.stop === 0, k);
    assert.equal(c.v[3], known < 0 && !bad ? 'ok' : 'skip', k);
    if (known >= 0) assert.ok(c.v.slice(known + 1).every((x) => x === 'skip'), k);
  }
});

test('api-rbac：规则只会叠加；没写的动作一律不行', async () => {
  const { ASKS, allowed } = await load('api-rbac');
  const pass = (on) => Object.keys(ASKS).filter((a) => allowed(on, ASKS[a]));
  assert.deepEqual(pass({}), []);
  assert.deepEqual(pass({ get: true }), ['get']);
  assert.deepEqual(pass({ scale: true }), ['scale']);
  assert.deepEqual(pass({ get: true, scale: true }), ['get', 'scale']);
});

test('api-admission：问不到时 Fail 拦下、Ignore 放行但没有标签', async () => {
  const { run, WAIT } = await load('api-admission');
  for (const p of ['Fail', 'Ignore']) {
    assert.deepEqual([run('up', p).ok, run('up', p).label], [true, true]);
    for (const st of ['down', 'hang']) {
      const x = run(st, p);
      assert.deepEqual([x.ok, x.label, x.wait], [p === 'Ignore', false, st === 'hang' ? WAIT : 0]);
    }
  }
});

test('kubelet-sync：冻住期间新 Pod 起不来，节点过了两分钟才报 NotReady，心跳一直没断', async () => {
  const { FROZEN, NOTREADY, SANDBOX, T0, T1, beats, state } = await load('kubelet-sync');
  assert.ok(NOTREADY - FROZEN[0] > 120 && NOTREADY < FROZEN[1] && SANDBOX >= FROZEN[1]);
  for (let t = T0; t <= T1; t++) {
    const s = state(t);
    if (s.frozen) assert.notEqual(s.late, 'run');
    if (!s.ready) assert.ok(t >= NOTREADY);
  }
  const at = beats().map((b) => b[0]);
  // 控制面默认 50 秒收不到续约才算失联，这里的间隔要远小于它
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] < 20, `${at[i - 1]} 到 ${at[i]}`);
});
