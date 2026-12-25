// cni-ipam：地址记录按附件身份（CNI_CONTAINERID + IFNAME）存。接口没了，记录还占着；只有原身份 DEL 才能还回来。
import { frame, css, txt } from './_kit.js';

export const POOL = 24; // 192.0.2.10 起，示意
export const init = () => ({ rec: {}, n: 0, nsIf: null, pick: null });
const ipOf = (i) => `192.0.2.${10 + i}`;
const free = (s) => { for (let i = 0; i < POOL; i++) if (!s.rec[i]) return i; return -1; };
// 一次 ADD：分到地址后，成功则接口配好；失败（插件被中断，没来得及回滚）则只留下记录。
export function add(s, ok) {
  const i = free(s);
  if (i < 0) return { err: 'no IP addresses available' };
  const id = `c${++s.n}`;
  s.rec[i] = { id, ok };
  if (ok) s.nsIf = { id, ip: ipOf(i) };
  s.pick = i;
  return { id, ip: ipOf(i), ok };
}
// DEL 按身份找记录；找不到也返回成功
export function del(s, id) {
  let hit = null;
  for (const k in s.rec) if (s.rec[k].id === id) { hit = +k; delete s.rec[k]; }
  if (s.nsIf?.id === id) s.nsIf = null;
  return { rc: 0, released: hit == null ? null : ipOf(hit) };
}
export const used = (s) => Object.keys(s.rec).length;

export default function mount(host, ctx = {}) {
  css('cni-ipam', '');
  let s = init();
  const f = frame(host, 'cni-ipam', { label: 'host-local 地址池和每格的附件身份', tap, render: draw, onSay: ctx.onSay });
  function tap(k) { s.pick = +k; const r = s.rec[k]; f.say(r ? `${ipOf(+k)} 记在 ${r.id}/eth0 名下${r.ok ? '，接口也在用它' : '，可这个附件的接口从来没配好'}。` : `${ipOf(+k)} 空着。`); draw(); }
  f.btn('ADD', () => { const r = add(s, true); f.say(r.err ? `ADD 失败：${r.err}。池子被占满了。` : `${r.id} 拿到 ${r.ip}，netns 里的 eth0 配上了这个地址。`); draw(); });
  f.btn('ADD 中途失败', () => { const r = add(s, false); f.say(r.err ? `ADD 失败：${r.err}。` : `IPAM 已经把 ${r.ip} 记给 ${r.id}，配路由时插件被中断，没来得及回滚。运行时下次会换个新 ID 重试。`); draw(); });
  f.btn('用选中格的身份 DEL', () => {
    const r = s.rec[s.pick];
    if (!r) { f.say('先点一个被占的格子。'); return; }
    const d = del(s, r.id);
    f.say(`DEL ${r.id}/eth0 返回 0，${d.released} 还回池子了。netns 有没有都不影响，IPAM 按身份找记录。`);
    draw();
  });
  f.btn('换个 ID 去 DEL', () => { const d = del(s, 'c-unknown'); f.say(`DEL 一样返回 ${d.rc}，可它按这个 ID 一条记录也找不到，池子一格没少。`); draw(); });
  f.btn('删掉 netns', () => { const had = s.nsIf; s.nsIf = null; f.say(had ? `netns 没了，eth0 跟着消失。可 ${had.ip} 还记在 ${had.id} 名下，接口没了不代表地址回收了。` : 'netns 里本来就没有配好的接口。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, top = 24, gx = N ? 0 : 0, gw = N ? W : W * 0.6, cols = N ? 4 : 6, gap = 6;
    const cw = (gw - (cols - 1) * gap) / cols, ch = N ? 40 : 46;
    let o = txt(0, 16, `host-local 地址池 · 已用 ${used(s)} / ${POOL}`, 'h');
    for (let i = 0; i < POOL; i++) {
      const x = gx + (i % cols) * (cw + gap), y = top + 14 + Math.floor(i / cols) * (ch + gap), r = s.rec[i], sel = s.pick === i;
      const fill = r ? (r.ok ? 'var(--land)' : f.hatch) : 'none', st = sel ? 'var(--route)' : r ? (r.ok ? 'var(--land-line)' : 'var(--warn)') : 'var(--rule)';
      const g = `<rect class="fk-f" x="${x}" y="${y}" width="${cw}" height="${ch}" rx="2" fill="${fill}" stroke="${st}" stroke-width="${sel ? 2.5 : 1}"/>` + txt(x + 7, y + 17, `.${10 + i}`, 's', { f: r ? 'var(--ink)' : 'var(--ink-3)' }) + (r ? txt(x + 7, y + 35, `${r.id}/eth0`, 's', { f: 'var(--ink)', z: 11.5 }) : '');
      o += f.hit(String(i), `${ipOf(i)}${r ? `，记在 ${r.id}/eth0 名下` : '，空闲'}`, g, sel);
    }
    const gh = top + 14 + Math.ceil(POOL / cols) * (ch + gap);
    // netns
    const nx = N ? 0 : gw + 40, ny = N ? gh + 20 : top + 14, nw = N ? W : W - nx, nh = 110;
    o += `<rect x="${nx}" y="${ny}" width="${nw}" height="${nh}" fill="var(--shoal-2)" stroke="var(--rule)"/>` + txt(nx + 10, ny + 20, '容器的 netns', 't');
    if (s.nsIf) o += `<rect x="${nx + 14}" y="${ny + 38}" width="${nw - 28}" height="52" rx="2" fill="var(--sea)" stroke="var(--ink-2)"/>` + txt(nx + 26, ny + 60, 'eth0', 'm', { w: 500 }) + txt(nx + 26, ny + 79, `${s.nsIf.ip}/24 · ${s.nsIf.id}`, 's');
    else o += txt(nx + 14, ny + 66, '没有配好的接口', 't', { f: 'var(--ink-3)' });
    // 图例
    const ly = N ? ny + nh + 26 : ny + nh + 30;
    [['var(--land)', 'var(--land-line)', '在用'], [f.hatch, 'var(--warn)', '有记录，没接口']].forEach(([fl, st, t], i) => {
      const y = ly + i * 22;
      o += `<rect x="${nx}" y="${y - 11}" width="14" height="14" rx="2" fill="${fl}" stroke="${st}"/>` + txt(nx + 22, y + 1, t, 't');
    });
    const fy = Math.max(gh, ly + 44) + 16;
    o += txt(0, fy, N ? '地址段与 ID 为示意，流程按 CNI 规范推演' : '地址段与 ID 为示意，流程按 CNI 规范推演。DEL 要求可重复调用，找不到记录也返回成功', 's', { f: 'var(--ink-3)', z: N ? 11.5 : 12 });
    f.draw(o, fy + 8);
  }
  draw();
  f.say('地址池是空的。先 ADD 一次，再试试中途失败。');
  return { update() {}, destroy: () => f.destroy() };
}
