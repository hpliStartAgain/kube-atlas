// overlay-copy：改 merged 里的文件时，内核先把整份文件抄进 upper；删除只是在 upper 放遮挡记号。
import { frame, css, txt } from './_kit.js';

const NAMES = ['motd', 'alpine-release', 'busybox'];
export const init = () => ({ low: { motd: '284 字节', 'alpine-release': '3.22.2', busybox: '原来那份' }, up: {} });
// merged 里读到的内容和来源层；被 whiteout 挡住时返回 null。
export function view(s, n) {
  const u = s.up[n];
  if (u?.wh) return null;
  return u ? { v: u.v, from: 'upper' } : { v: s.low[n], from: 'lower' };
}
export function append(s, n) {
  const u = s.up[n];
  if (u?.wh) return 'blocked';
  if (u) return 'again';
  s.up[n] = { v: n === 'motd' ? '301 字节' : '整份抄来' };
  return 'copied';
}
export function remove(s, n) {
  if (s.up[n]?.wh) return false;
  s.up[n] = { wh: 1 };
  return true;
}
export function recreate(s, n) {
  if (!s.up[n]?.wh) return false;
  s.up[n] = { v: '新写的' };
  return true;
}
export const reset = (s) => { s.up = {}; };

export default function mount(host, ctx = {}) {
  css('overlay-copy', `.fig-overlay-copy .fig-overlay-copy-sheet{stroke:var(--rule)}`);
  let s = init(), pick = null, fly = null;
  const f = frame(host, 'overlay-copy', { label: 'OverlayFS 三层：lower、upper、merged', tap, render: draw, onSay: ctx.onSay });
  const say = (t) => f.say(t);
  function tap(n) {
    pick = n;
    const u = s.up[n];
    say(u?.wh ? `${n} 被 upper 里的记号挡住了。` : u ? `现在读到的是 upper 里那份 ${n}。` : `${n} 还在 lower 里，merged 只是把它透出来。`);
    draw();
  }
  const bAdd = f.btn('追加一行', () => {
    const r = append(s, pick);
    if (r === 'copied') fly = pick;
    say(r === 'copied' ? `内核先把整个 ${pick} 抄到 upper，再在抄本上加了一行。lower 一个字也没动。` : 'upper 里已经有抄本了，这次直接改它，不用再抄。');
    draw();
  });
  const bDel = f.btn('删掉', () => {
    remove(s, pick);
    say(`merged 里没了，lower 里的 ${pick} 还在。upper 只是放了一个记号把它挡住，磁盘一点也没省下来。`);
    draw();
  });
  const bNew = f.btn('重新写一份', () => {
    recreate(s, pick);
    fly = pick;
    say(`merged 里又能读到 ${pick}，可这是 upper 里新写的一份，lower 那份从头到尾没动过。`);
    draw();
  });
  const bReset = f.btn('换一个新容器', () => {
    reset(s);
    pick = null;
    say('upper 跟着容器走，换一个就是空的。原来的文件全都回来了，刚才的改动没了。');
    draw();
  });

  function draw() {
    const N = !f.wide, W = f.W, H = N ? 430 : 372, x0 = N ? 0 : 170;
    const cw = N ? (W - 10) / 3 : (W - x0 - 60) / 3, fw = N ? cw - 8 : cw - 44;
    const Y = { merged: N ? 26 : 10, upper: N ? 166 : 140, lower: N ? 306 : 270 }, h = N ? 92 : 88, sk = N ? 8 : 26;
    const fx = (i) => x0 + (N ? 6 : 44) + i * cw;
    const sheet = (k, t, d, fill) => {
      const y = Y[k];
      return `<path class="fig-overlay-copy-sheet" d="M${x0 + sk} ${y}H${W}L${W - sk} ${y + h}H${x0}Z" fill="${fill}"/>` +
        (N ? txt(0, y - 8, t, 'h') + txt(f.W - 2, y - 8, d, 't', { a: 'end' }) : txt(0, y + 38, t, 'h', { z: 17 }) + txt(0, y + 60, d));
    };
    const tile = (k, n, i, v, o = {}) => {
      const y = Y[k] + 20, x = fx(i), sel = pick === n && o.act;
      const stroke = sel ? 'var(--route)' : k === 'upper' ? 'var(--route)' : 'var(--ink-3)';
      const body = `<rect class="fk-f" x="${x}" y="${y}" width="${fw}" height="50" rx="2" fill="${o.ghost ? 'none' : k === 'upper' ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${stroke}"${o.ghost ? ' stroke-dasharray="4 4"' : ''} stroke-width="${sel ? 2.5 : 1.2}"/>` +
        txt(x + (N ? 6 : 14), y + 21, n, 'm', { w: 500, z: N ? 10.5 : 14 }) + txt(x + (N ? 6 : 14), y + 40, v, 's', { z: N ? 11.5 : 13 });
      return o.act ? f.hit(n, `${n}，${o.from}`, body, sel) : `<g data-fly="${k === 'upper' ? n : ''}">${body}</g>`;
    };
    let o = sheet('lower', 'lower', '大家共用，只读', 'var(--land)') + sheet('upper', 'upper', '这个容器自己的', 'var(--shoal-2)') + sheet('merged', 'merged', '容器看见的', 'var(--sea)');
    NAMES.forEach((n, i) => {
      const m = view(s, n), cx = fx(i) + fw / 2, src = s.up[n] ? 'upper' : 'lower';
      const gaps = N ? ['lower', 'upper'].filter((k) => Y[k] - 24 < Y[src] + 20).map((k) => Y[k]) : [];
      const d = gaps.reduce((a, g) => a + `V${g - 2}M${cx} ${g - 24}`, `M${cx} ${Y[src] + 20}`) + `V${Y.merged + 70}`;
      if (m) o += `<path d="${d}" stroke="var(--route)" stroke-width="1.6" stroke-dasharray="7 5" opacity="${pick === n || !pick ? 1 : 0.25}"/>`;
      o += tile('lower', n, i, s.low[n]);
      if (s.up[n]) o += tile('upper', n, i, s.up[n].wh ? '0, 0 遮挡' : s.up[n].v, { ghost: s.up[n].wh });
      o += m ? tile('merged', n, i, m.v, { act: 1, from: `来自 ${m.from}` }) : tile('merged', n, i, '看不见了', { act: 1, ghost: 1, from: '被 upper 的记号挡住' });
    });
    f.draw(o, H);
    if (fly) {
      f.anim(f.svg.querySelector(`[data-fly="${fly}"]`), [{ transform: `translateY(${Y.lower - Y.upper}px)`, opacity: 0.3 }, { transform: 'none', opacity: 1 }], { duration: 620 });
      fly = null;
    }
    const u = pick && s.up[pick];
    bAdd.set({ disabled: !pick || u?.wh });
    bDel.set({ disabled: !pick || u?.wh });
    bNew.el.hidden = !u?.wh;
    bDel.el.hidden = !!u?.wh;
    bReset.set({ disabled: !Object.keys(s.up).length });
  }
  draw();
  say('容器只看得见最上面的 merged。先点一个文件，再选一个动作。');
  return { update() {}, destroy: () => f.destroy() };
}
