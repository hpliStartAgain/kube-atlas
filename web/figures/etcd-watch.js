// etcd-watch：一条修订时间线。压缩吃掉左边一段，WATCH 从被吃掉的位置续接就是 410。
import { frame, T, R, L, P, act, tip, HATCH } from './_kit-cluster.js';

export const CAP = 10;
const STEP = [16, 9, 23, 12, 7];
// 计算部分：状态是普通对象，函数都返回新状态。
export const model = {
  init: () => ({ revs: [12301, 12318, 12345, 12362, 12389, 12397, 12420, 12436], compact: 12318, saved: 12389, lost: null }),
  head: (s) => s.revs[s.revs.length - 1],
  write(s) {
    if (s.revs.length >= CAP) return s;
    return { ...s, revs: [...s.revs, model.head(s) + STEP[s.revs.length % STEP.length]] };
  },
  // 压缩到倒数第二次写入：只留最近一小段历史。
  compact(s) {
    const c = s.revs[Math.max(0, s.revs.length - 2)];
    return { ...s, compact: Math.max(s.compact, c) };
  },
  // 从 saved 续接：被压缩就 410，否则补发 saved 之后的事件。
  resume(s) {
    if (s.saved < s.compact) return { code: 410, events: [] };
    return { code: 200, events: s.revs.filter((r) => r > s.saved) };
  },
  // 重新 LIST：拿到当前集合与版本，中间变化只剩结果。
  relist: (s) => ({ ...s, lost: [s.saved, model.head(s)], saved: model.head(s) }),
  pick: (s, rv) => ({ ...s, saved: rv, lost: null }),
};

const CSS = `.fig-etcd-watch-tk{font-family:var(--mono)}`;

export default function mount(host, ctx = {}) {
  let s = model.init(), hit = null, fail = false, done = [];
  const k = frame(host, 'etcd-watch', CSS, draw, ctx);
  const bRes = k.btn('从断点续接', () => resume());
  const bCmp = k.btn('压缩一次', () => {
    const before = s.saved < s.compact;
    s = model.compact(s);
    fail = false; hit = null; done = [];
    k.say(`压缩把 ${s.compact} 以前的历史删了。最新数据还在，只是没法再从更早的位置往后补。` +
      (!before && s.saved < s.compact ? `客户端存的 ${s.saved} 掉进去了。` : ''));
    draw();
  });
  const bW = k.btn('再写一次', () => {
    s = model.write(s);
    done = []; fail = false;
    k.say(`又写了一次，修订到了 ${model.head(s)}。客户端还断着，手里仍是 ${s.saved}。`);
    draw();
  });
  const bList = k.btn('重新 LIST', () => {
    s = model.relist(s);
    fail = false; hit = null; done = [];
    k.say(`重新 LIST 拿到现在的全部对象和集合版本 ${s.saved}，从这里接着 WATCH。中间那几次变化只剩结果，过程拿不回来。`);
    draw();
  });
  k.on('rv', (v) => {
    if (k.busy()) return;
    s = model.pick(s, +v);
    fail = false; hit = null; done = [];
    k.say(+v < s.compact ? `${v} 在压缩线左边。现在续接试试。` : `客户端断线前记下的是 ${v}。现在续接试试。`);
    draw();
  });

  function resume() {
    const r = model.resume(s);
    done = []; hit = null;
    if (r.code === 410) {
      fail = true;
      k.say(`${s.compact} 以前的历史已经压缩掉了，服务端没法从 ${s.saved} 往后补，回了 410 Gone。拿这个版本再试多少次都一样，只能重新 LIST。`);
      return draw();
    }
    fail = false;
    if (!r.events.length) {
      k.say('客户端已经跟到最新，连接挂着等下一次写入。');
      return draw();
    }
    const from = s.saved;
    k.seq(r.events.map((e) => () => { hit = e; done.push(e); s = { ...s, saved: e }; draw(); }), 380, () => {
      hit = null;
      k.say(`${from} 之后的 ${r.events.length} 次变更按顺序补发过来，一个没漏。只要这段历史还在，断线重连就能接上。`);
      draw();
    });
    draw();
  }

  function draw() {
    const W = k.W(), n = W < 600, x0 = n ? 18 : 150, x1 = W - (n ? 22 : 40), st = (x1 - x0) / (CAP - 1);
    const ay = n ? 92 : 96, cy = n ? 206 : 204, H = n ? 270 : 244, head = model.head(s);
    const xi = (rv) => x0 + s.revs.indexOf(rv) * st;
    let o = '';
    // 行标题
    o += n ? T(0, 18, 'etcd 修订', 'h') + T(84, 18, '数字为示意', 't3') + T(0, H - 4, '刻度只标后三位，前缀都是 12', 't3') : T(0, ay - 4, 'etcd 修订', 'h') + T(0, ay + 16, '数字为示意', 't3');
    o += n ? '' : T(0, cy + 4, 'informer', 'h') + T(0, cy + 24, '断线前记下的版本', 't3');
    // 已压缩区
    const cx = xi(s.compact) + st / 2;
    o += R(x0 - 14, ay - 44, cx - x0 + 14, 62, HATCH, 'none');
    o += T(x0 - 8, ay - 52, '已压缩，这段历史没了', 't2');
    // 时间轴：已写的实线，未来虚线
    o += L(x0 - 14, ay, xi(head), ay, 'var(--ink-2)', 'stroke-width="1.5"');
    o += L(xi(head), ay, x1 + 12, ay, 'var(--ink-3)', 'stroke-dasharray="3 5"');
    o += T(xi(head), ay - 52, '现在', 'c t2');
    if (s.lost) {
      const a = xi(s.lost[0]), b = xi(s.lost[1]);
      if (b > a) o += P(`M${a} ${ay + 22}v6H${b}v-6`, 'var(--warn)') + T((a + b) / 2, ay + 46, '只拿到结果', 'c warn');
    }
    s.revs.forEach((rv, i) => {
      const x = x0 + i * st, gone = rv < s.compact, on = rv === s.saved, h = hit === rv, got = done.includes(rv);
      const c = h || on ? 'var(--route)' : got ? 'var(--ink)' : gone ? 'var(--ink-3)' : 'var(--ink-2)';
      const ly = ay - 22 - (n && i % 2 ? 14 : 0);
      o += act(`rv:${rv}`, `把客户端的版本设为 ${rv}${gone ? '（已压缩）' : ''}`,
        R(x - st / 2 + 2, ay - (n ? 50 : 38), st - 4, n ? 66 : 54, 'transparent', 'none', 'class="hit" rx="2"') +
        L(x, ay - 12, x, ay + 12, c, `stroke-width="${on || h ? 3 : 1.6}"`) +
        T(x, ly, n ? String(rv).slice(-3) : rv, `c fig-etcd-watch-tk ${on ? 'r' : gone ? 't3' : 't2'}`), on);
    });
    // 客户端与请求线
    const sx = xi(s.saved), py = cy - 22;
    const label = `informer · ${s.saved}`, lw = n ? 150 : 156, lx = Math.min(Math.max(sx - lw / 2, 0), W - lw);
    if (fail) {
      o += P(`M${sx} ${py}V${ay + 14}`, 'var(--route)', 'none', 'stroke-width="2"') + tip(sx, ay + 14, 'u');
      const tx = sx + 146 < W ? sx + 14 : sx - 146;
      o += R(tx - 6, ay + 34, 132, 26, 'var(--sea)', 'var(--bad)', 'rx="2"') + T(tx + 60, ay + 52, '410 Gone', 'c bad m');
    } else {
      const live = hit || done.length;
      o += P(`M${sx} ${py}V${ay + 16}`, live ? 'var(--route)' : 'var(--ink-3)', 'none', `stroke-width="${live ? 2 : 1.2}" stroke-dasharray="${live ? '' : '3 4'}"`);
      if (live) o += tip(sx, ay + 16, 'u');
    }
    o += R(lx, py, lw, 40, 'var(--land)', fail ? 'var(--bad)' : 'var(--land-line)', 'rx="2"');
    o += T(lx + lw / 2, py + 25, label, 'c m');
    k.paint(W, H, o, `etcd 修订时间线，压缩到 ${s.compact}，客户端版本 ${s.saved}`);
    bRes.textContent = `从 ${s.saved} 续接`;
    bRes.disabled = k.busy();
    bList.disabled = !fail;
    bW.disabled = s.revs.length >= CAP || k.busy();
    bCmp.disabled = s.compact >= s.revs[s.revs.length - 2] || k.busy();
  }
  k.say('控制器断线前记下了 12389，左边灰掉的那段已经被压缩。先续接一次，再压缩后续接，对比一下。也可以点刻度换个起点。', false);
  draw();
  return { update() {}, destroy: k.destroy };
}
