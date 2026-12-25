// SPDX-License-Identifier: MIT
// Run: node --test tests/figures-node.test.mjs
// 内核与运行时 22 课机制图：只测计算部分，并核对图中实测值与课程 JSON 一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const ROOT = new URL('../', import.meta.url);
const KERNEL = ['overlay-copy', 'page-cache', 'memory-oom', 'cpu-quota', 'pids-limit', 'pid-proc', 'ns-handles', 'mount-propagation', 'root-switch', 'signals', 'capabilities'];
const RUNTIME = ['oci-bundle', 'runc-life', 'image-snapshot', 'volume-mount', 'cri-sandbox', 'shim-task', 'veth-pair', 'bridge-fdb', 'cni-ipam', 'route-nat', 'vxlan-mtu'];
const load = (id) => import(new URL(`web/figures/${id}.js`, ROOT));
// 课程 JSON 里所有命令输出拼在一起，用来核对实测值
const outputs = (group, id) => JSON.parse(readFileSync(new URL(`content/${group}/${id}.json`, ROOT), 'utf8')).steps.map((s) => s.output).join('\n');
const has = (group, id, ...xs) => { const o = outputs(group, id); xs.forEach((x) => assert.ok(o.includes(x), `${id} 的课程输出里应有 ${x}`)); };

test('每个模块可在 Node 导入、默认导出 mount、压缩前不超过 14 KB', async () => {
  for (const id of [...KERNEL, ...RUNTIME, '_kit']) {
    const size = statSync(new URL(`web/figures/${id}.js`, ROOT)).size;
    assert.ok(size <= 14336, `${id}.js ${size} B`);
    const m = await load(id);
    if (id !== '_kit') assert.equal(typeof m.default, 'function', id);
  }
});

test('overlay-copy：copy-up、whiteout、重建、换容器', async () => {
  const m = await load('overlay-copy');
  const s = m.init();
  assert.equal(m.append(s, 'base.txt'), 'copied');
  assert.equal(m.append(s, 'base.txt'), 'again');
  assert.deepEqual(m.view(s, 'base.txt'), { v: 'base +changed', from: 'upper' });
  assert.equal(s.low['base.txt'], 'base');
  m.remove(s, 'gone.txt');
  assert.equal(m.view(s, 'gone.txt'), null);
  assert.equal(s.low['gone.txt'], 'keep lower');
  m.recreate(s, 'gone.txt');
  assert.deepEqual(m.view(s, 'gone.txt'), { v: 'keep lower', from: 'upper' });
  m.reset(s);
  assert.equal(m.view(s, 'base.txt').from, 'lower');
  has('kernel', 'overlay-copy', 'whiteout=character device 0:0', 'restoredMergedContent="keep lower\\n"');
});

test('page-cache：普通文件水位停在上限下，tmpfs 顶满', async () => {
  const m = await load('page-cache');
  const f = m.level('file', 80);
  assert.ok(f.measured && f.usage < m.LIMIT && Math.abs(f.usage * 1048576 - m.MEASURED.usage) < 1);
  assert.ok(f.dropped > 30 && f.disk + f.dirty === 80);
  assert.equal(m.MEASURED.usage - m.MEASURED.inactive, m.MEASURED.ws);
  const t = m.level('tmpfs', 80);
  assert.ok(t.full && t.usage <= m.LIMIT && t.dropped === 0);
  assert.equal(m.level('tmpfs', 40).full, false);
  has('kernel', 'page-cache', `usage=${m.MEASURED.usage}`, `cache ${m.MEASURED.cache}`, `inactive_file ${m.MEASURED.inactive}`, String(m.MEASURED.ws));
});

test('memory-oom：第 5 次申请触发组内 OOM，外部 kill 与 fork 失败痕迹不同', async () => {
  const m = await load('memory-oom');
  let s = m.init();
  for (let i = 0; i < 4; i++) assert.equal(m.alloc(s), 'ok');
  assert.equal(m.alloc(s), 'oom');
  assert.deepEqual(m.traces(s), { exit: 137, oomKill: 1, log: true, errno: null });
  s = m.init(); m.killOutside(s);
  assert.deepEqual(m.traces(s), { exit: 137, oomKill: 0, log: false, errno: null });
  s = m.init(); m.forkInDeadNs(s);
  assert.deepEqual(m.traces(s), { exit: null, oomKill: 0, log: false, errno: 'ENOMEM' });
  has('kernel', 'memory-oom', 'allocated 40 MB', 'exit_code=137', 'memory.limit_in_bytes=52428800');
});

test('cpu-quota：整组共享配额，两个线程 10 ms 用完', async () => {
  const m = await load('cpu-quota');
  assert.deepEqual([m.plan(20, 2).run, m.plan(20, 2).wait, m.plan(20, 2).throttled], [10, 90, true]);
  assert.equal(m.plan(20, 1).run, 20);
  assert.equal(m.plan(100, 1).throttled, false);
  assert.equal(m.plan(100, 2).throttled, true);
  assert.equal(m.plan(20, 1).cpuMax, '20000 100000');
  const q = m.MEASURED[20], b = m.MEASURED[100];
  has('kernel', 'cpu-quota', `userSeconds≈${q.user}`, `Δnr_throttled=${q.throttled}`, `Δthrottled_usec=${q.usec}`, `userSeconds=${b.user}`, `Δnr_throttled=${b.throttled}`);
});

test('pids-limit：线程也占名额', async () => {
  const m = await load('pids-limit');
  const s = m.init();
  for (let i = 0; i < 3; i++) m.addThread(s);
  assert.deepEqual([m.procs(s), m.current(s)], [1, 4]);
  assert.equal(m.fork(s), 'ok');
  assert.equal(m.runPs(s), 'EAGAIN');
  assert.equal(m.addThread(s), 'EAGAIN');
  m.joinThread(s);
  assert.equal(m.runPs(s), 'ok');
  m.psDone(s);
  assert.equal(m.current(s), 4);
  has('kernel', 'pids-limit', 'pids.current=4', 'cgroup.threads 行数=4', 'cgroup.procs 行数=1', 'pids.max=5');
});

test('pid-proc：重挂 /proc 前后，/proc/self 与 getpid 的关系', async () => {
  const m = await load('pid-proc');
  const s = m.init();
  let v = m.psView(s);
  assert.ok(v.self !== v.getpid && v.rows.length > 2 && !v.proc1Same);
  s.remount = true;
  v = m.psView(s);
  assert.ok(v.self === 1 && v.selfEqualsGetpid && v.rows.length === 2);
  has('kernel', 'pid-proc', 'proc1SamePidNamespace=false', 'procSelfEqualsGetpid=false', 'proc1SamePidNamespace=true', 'procSelfEqualsGetpid=true');
});

test('ns-handles：每类独立，改 UTS 只影响共用时的宿主', async () => {
  const m = await load('ns-handles');
  const s = m.init();
  assert.deepEqual(m.TYPES.filter((t) => s.shared[t]), ['cgroup', 'user']);
  assert.equal(m.setHost(s).outside, '原主机名');
  m.toggle(s, 'uts');
  assert.equal(m.setHost(s).outside, 'atlas-uts');
  assert.equal(m.inode(s, 'user', 'L'), m.inode(s, 'user', 'R'));
  assert.notEqual(m.inode(s, 'net', 'L'), m.inode(s, 'net', 'R'));
  has('kernel', 'ns-handles', 'ipc/mnt/net/pid/uts: different', 'user/cgroup: same', 'inside=atlas-uts');
});

test('mount-propagation：shared 双向、slave 单向、private 不传', async () => {
  const m = await load('mount-propagation');
  for (const [mode, l, r] of [['shared', true, true], ['slave', true, false], ['private', false, false]]) {
    const s = m.init(mode);
    assert.equal(m.mountOn(s, 'L'), l, mode);
    assert.equal(m.mountOn(s, 'R'), r, mode);
  }
  assert.equal(m.tag('slave', 'R'), 'master:12');
});

test('root-switch：缺加载器 ENOENT，缺 libc 由加载器报错，静态程序不需要它们', async () => {
  const m = await load('root-switch');
  assert.equal(m.exec({ kind: 'dyn', ld: false, libc: true }).stop, 'ld');
  assert.equal(m.exec({ kind: 'dyn', ld: true, libc: false }).stop, 'libc');
  assert.equal(m.exec({ kind: 'dyn', ld: true, libc: true }).ok, true);
  assert.equal(m.exec({ kind: 'static', ld: false, libc: false }).ok, true);
  has('kernel', 'root-switch', m.KERNEL, 'VERSION="18.04.5 LTS');
});

test('signals：PID 1 无 handler 丢弃 TERM，祖先发 KILL 照样结束', async () => {
  const { fate } = await load('signals');
  const o = (x) => ({ target: 'init', sig: 'TERM', from: 'same', handler: false, blocked: false, ...x });
  assert.equal(fate(o({})), 'drop');
  assert.equal(fate(o({ from: 'ancestor' })), 'drop');
  assert.equal(fate(o({ handler: true })), 'handler');
  assert.equal(fate(o({ blocked: true })), 'pending');
  assert.equal(fate(o({ sig: 'KILL' })), 'drop');
  assert.equal(fate(o({ sig: 'KILL', from: 'ancestor', blocked: true, handler: true })), 'exit');
  assert.equal(fate(o({ target: 'normal' })), 'exit');
  assert.equal(fate(o({ target: 'normal', sig: 'KILL', handler: true })), 'exit');
});

test('capabilities：位图解码与三个独立读数', async () => {
  const m = await load('capabilities');
  const d = m.decode(m.PRESETS.docker);
  assert.equal(d.length, 14);
  assert.deepEqual(d.map((i) => m.CAPS[i]).slice(0, 3), ['chown', 'dac_override', 'fowner']);
  assert.equal(m.decode(m.PRESETS.wide).length, 38);
  assert.equal(m.encode(d), m.PRESETS.docker);
  assert.deepEqual(m.status({ bits: [], nnp: true, seccomp: false }), { CapEff: '0000000000000000', NoNewPrivs: 1, Seccomp: 0 });
  has('kernel', 'capabilities', '00000000a80425fb', '0000003fffffffff', 'NoNewPrivs=1', 'Seccomp=0');
});

test('oci-bundle：读回值与实测一致', async () => {
  const m = await load('oci-bundle');
  assert.deepEqual(m.GROUPS, ['挂载', '进程', 'cgroup']);
  has('runtime', 'oci-bundle', `memory.max=${m.TARGET.mem[2]}`, `pids.max=${m.TARGET.pids[2]}`, 'pid=1、ppid=0');
});

test('runc-life：状态转换与错误', async () => {
  const { op, objects } = await load('runc-life');
  let st = 'none';
  for (const [cmd, to] of [['create', 'created'], ['start', 'running'], ['exit', 'stopped'], ['delete', 'deleted']]) {
    const r = op(st, cmd);
    assert.equal(r.rc, 0, cmd);
    assert.equal(r.to, to);
    st = r.to;
  }
  assert.equal(op('running', 'delete').rc, 1);
  assert.equal(op('stopped', 'start').rc, 1);
  assert.equal(op('deleted', 'state').rc, 1);
  assert.equal(objects('created')['/lab-init'], false);
  assert.equal(objects('created')['runc init（等 fifo）'], true);
  has('runtime', 'runc-life', 'status=created', 'status=running', 'status=stopped', 'state 返回码=1');
});

test('image-snapshot：下载齐了，解包可能停在半截', async () => {
  const m = await load('image-snapshot');
  const s = m.init();
  assert.equal(m.unpack(s), 'nothing');
  s.pulled = true; s.full = true;
  assert.equal(m.unpack(s), 'fail');
  assert.equal(s.unpacked, 1);
  assert.equal(m.run(s), false);
  s.full = false;
  assert.equal(m.unpack(s), 'ok');
  assert.equal(m.run(s), true);
  s.edited = true;
  assert.deepEqual([m.readDemo(s, 'A'), m.readDemo(s, 'B')], ['changed', 'original']);
  assert.ok(m.blobs('arm64').includes('manifest arm64'));
});

test('volume-mount：文件寿命跟着主人', async () => {
  const m = await load('volume-mount');
  const s = m.init();
  m.write(s);
  m.restart(s);
  assert.deepEqual(s.files.map((f) => m.alive(s, f)), [false, true, true]);
  m.replace(s);
  assert.deepEqual(s.files.map((f) => m.alive(s, f)), [false, false, true]);
});

test('cri-sandbox：重启只换容器 ID，重建换 sandbox 和 IP', async () => {
  const m = await load('cri-sandbox');
  const s = m.init(), a = m.ids(s);
  m.restartApp(s);
  const b = m.ids(s);
  assert.deepEqual([a['sandbox ID'] === b['sandbox ID'], a['Pod IP'] === b['Pod IP'], a['业务容器 ID'] === b['业务容器 ID']], [true, true, false]);
  m.recreateSandbox(s);
  const c = m.ids(s);
  assert.ok(c['sandbox ID'] !== b['sandbox ID'] && c['Pod IP'] !== b['Pod IP'] && c['Pod UID'] === a['Pod UID']);
  s.cniFail = true;
  assert.equal(m.recreateSandbox(s), 'FailedCreatePodSandBox');
  assert.equal(m.restartApp(s), false);
});

test('shim-task：containerd 重启不影响 Task；Task 没了记录还在', async () => {
  const m = await load('shim-task');
  const s = m.init();
  assert.equal(m.restartContainerd(s), 'running');
  assert.equal(m.taskDelete(s), false);
  m.appExit(s);
  assert.equal(m.containerRm(s), false);
  m.taskDelete(s);
  assert.deepEqual(m.lists(s), { containers: ['lab'], tasks: [] });
  m.containerRm(s);
  assert.deepEqual(m.lists(s), { containers: [], tasks: [] });
  has('runtime', 'shim-task', 'shimArgumentMatchesSandboxID=true', 'taskPIDEqualsContainerPID=true');
});

test('veth-pair：首次 ping 每个接口各 2 收 2 发；关掉 host-b 停在桥前', async () => {
  const m = await load('veth-pair');
  let s = m.init();
  assert.equal(m.ping(s).rc, 0);
  m.IFS.forEach((k) => assert.deepEqual(s.c[k], { rx: 2, tx: 2 }));
  m.ping(s);
  assert.deepEqual(s.c['peer-a'], { rx: 3, tx: 3 });
  s = m.init(); s.down = true;
  assert.deepEqual(m.ping(s), { sent: 1, recv: 0, rc: 1, reach: 1 });
  assert.deepEqual([s.c['host-b'].tx, s.c['peer-b'].rx], [0, 0]);
  assert.equal(m.flags(s, 'peer-b'), 'UP, NO-CARRIER');
  has('runtime', 'veth-pair', 'ΔRX=2、ΔTX=2', '1 发 0 收');
});

test('bridge-fdb：先学源 MAC，未知目的泛洪', async () => {
  const m = await load('bridge-fdb');
  const s = m.init();
  let r = m.send(s, 'A', 'B', false);
  assert.ok(r.learned && r.flood && r.out.length === 3);
  r = m.send(s, 'B', 'A', false);
  assert.deepEqual([r.learned, r.flood, r.out], [true, false, ['A']]);
  r = m.send(s, 'A', 'B', false);
  assert.deepEqual([r.learned, r.flood, r.out], [false, false, ['B']]);
  r = m.send(s, 'C', null, true);
  assert.ok(r.flood && r.out.length === 3);
});

test('cni-ipam：失败的 ADD 留下记录，只有原身份 DEL 能还回来', async () => {
  const m = await load('cni-ipam');
  const s = m.init();
  m.add(s, true);
  const bad = m.add(s, false);
  assert.equal(m.used(s), 2);
  assert.deepEqual(m.del(s, 'c-unknown'), { rc: 0, released: null });
  assert.equal(m.used(s), 2);
  s.nsIf = null;
  assert.equal(m.used(s), 2);
  assert.equal(m.del(s, bad.id).released, bad.ip);
  assert.equal(m.del(s, bad.id).rc, 0);
  assert.equal(m.used(s), 1);
  for (let i = 0; i < m.POOL - 1; i++) m.add(s, false);
  assert.ok(m.add(s, true).err);
});

test('route-nat：报文头逐跳改写与回程匹配', async () => {
  const m = await load('route-nat');
  const on = m.trace(true), off = m.trace(false);
  assert.deepEqual([on.at(-1).src, on.at(-1).dst, on.at(-1).ok], [m.VIP, m.C, true]);
  assert.deepEqual([off.at(-1).src, off.at(-1).ok], [m.B, false]);
  assert.equal(on.find((x) => x.note.startsWith('后端收到')).src, m.S);
  const ct = m.conntrack(true);
  has('runtime', 'route-nat', `original: ${ct.original}`, `reply: ${ct.reply}`, `${m.S} → ${m.B}`);
});

test('vxlan-mtu：1322 过，1323 停在中途，超过 vxlan0 本机报错', async () => {
  const { send } = await load('vxlan-mtu');
  assert.deepEqual([send(1322).stop, send(1322).outer], [null, 1400]);
  assert.equal(send(1323).stop, 'mid');
  assert.deepEqual([send(1422).stop, send(1422).outer], ['mid', 1500]);
  assert.equal(send(1423).stop, 'vtep');
  has('runtime', 'vxlan-mtu', '1322+28+50=1400', '1323 在给定故障条件下失败', 'vxlan0 MTU=1450');
});
