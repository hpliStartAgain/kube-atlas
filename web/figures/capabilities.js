// capabilities：CapEff 是一张位图。换一套能力，看同一个 root 能做成哪几件事。
import { frame, css, txt } from './_kit.js';

export const CAPS = ['chown', 'dac_override', 'dac_read_search', 'fowner', 'fsetid', 'kill', 'setgid', 'setuid', 'setpcap', 'linux_immutable', 'net_bind_service', 'net_broadcast', 'net_admin', 'net_raw', 'ipc_lock', 'ipc_owner', 'sys_module', 'sys_rawio', 'sys_chroot', 'sys_ptrace', 'sys_pacct', 'sys_admin', 'sys_boot', 'sys_nice', 'sys_resource', 'sys_time', 'sys_tty_config', 'mknod', 'lease', 'audit_write', 'audit_control', 'setfcap', 'mac_override', 'mac_admin', 'syslog', 'wake_alarm', 'block_suspend', 'audit_read', 'perfmon', 'bpf', 'checkpoint_restore'];
export const PRESETS = { host: '000001ffffffffff', docker: '00000000a80425fb', none: '0000000000000000' };
export const OPS = [['改系统时间', 25], ['改主机名、挂载', 21], ['装内核模块', 16], ['改文件的主人', 0], ['发底层网络包', 13], ['监听 80 端口', 10]];
export const decode = (hex) => { const v = BigInt('0x' + hex), out = []; for (let i = 0; i < 64; i++) if ((v >> BigInt(i)) & 1n) out.push(i); return out; };
export const encode = (bits) => bits.reduce((a, i) => a | (1n << BigInt(i)), 0n).toString(16).padStart(16, '0');

export default function mount(host, ctx = {}) {
  css('capabilities', '');
  let bits = decode(PRESETS.docker), pick = null;
  const f = frame(host, 'capabilities', { label: 'CapEff 位图和它允许做的事', tap, render: draw, onSay: ctx.onSay });
  function tap(k) {
    const i = +k; pick = i;
    bits = bits.includes(i) ? bits.filter((b) => b !== i) : [...bits, i].sort((a, b) => a - b);
    seg.set(null);
    f.say(`第 ${i} 位是 CAP_${CAPS[i].toUpperCase()}，现在${bits.includes(i) ? '有了' : '没有了'}。`);
    draw();
  }
  const SAY = { host: '宿主机上的 root，41 份全有，什么都能做。', docker: '容器里默认的 root，只剩 14 份。编号还是 0。', none: '一份都不剩。编号仍然是 0，却和普通用户差不多了。' };
  const seg = f.seg('这个 root', [['host', '宿主机上'], ['docker', '容器里'], ['none', '全部去掉']], 'docker', (v) => { bits = decode(PRESETS[v]); pick = null; f.say(SAY[v]); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, hex = encode(bits), per = N ? 16 : 44, rows = N ? 3 : 1, gap = N ? 6 : 8, ng = per / 4;
    const cw = (W - gap * (ng - 1)) / per, ch = N ? 30 : 32, top = 26;
    let o = '';
    for (let r = 0; r < rows; r++) {
      const hi = N ? 47 - r * 16 : 43, y = top + r * (ch + 44) + 20;
      for (let j = 0; j < per; j++) {
        const b = hi - j, x = j * cw + Math.floor(j / 4) * gap, on = bits.includes(b), real = b < CAPS.length;
        if (j % 4 === 0) { const d = hex[15 - Math.floor(b / 4)]; o += txt(x + (cw * 4) / 2, y - 8, d, 'm', { a: 'middle', z: 16, w: 500, f: d === '0' ? 'var(--ink-3)' : 'var(--route)' }); }
        const g = `<rect class="fk-f" x="${x + 1}" y="${y}" width="${cw - 2}" height="${ch}" fill="${on ? 'var(--route)' : real ? 'var(--sea)' : 'none'}" stroke="${pick === b ? 'var(--ink)' : real ? 'var(--ink-3)' : 'var(--rule)'}" stroke-width="${pick === b ? 2.5 : 1}"/>`;
        o += real ? f.hit(String(b), `第 ${b} 位 CAP_${CAPS[b].toUpperCase()}，${on ? '有' : '没有'}`, g, on) : g;
        if (b % 8 === 0) o += txt(x + cw / 2, y + ch + 15, String(b), 's', { a: 'middle', z: 11.5 });
      }
    }
    const y0 = top + rows * (ch + 44) + 26, cols = N ? 1 : 3, w = W / cols;
    OPS.forEach(([t, b], i) => {
      const x = (i % cols) * w, y = y0 + Math.floor(i / cols) * 30, ok = bits.includes(b);
      o += `<circle cx="${x + 7}" cy="${y - 5}" r="5" fill="${ok ? 'var(--ok)' : 'none'}" stroke="${ok ? 'var(--ok)' : 'var(--ink-3)'}" stroke-width="1.5"/>`;
      o += txt(x + 22, y, t, 't', { f: ok ? 'var(--ink)' : 'var(--ink-3)' }) + txt(x + (N ? 134 : 134), y, ok ? '可以' : '被拒绝', 't', { f: ok ? 'var(--ok)' : 'var(--bad)' });
      if (N) o += txt(W, y, CAPS[b], 's', { a: 'end' }); else o += txt(x + 188, y, CAPS[b], 's');
    });
    f.draw(o, y0 + Math.ceil(OPS.length / cols) * 30 - 16);
  }
  draw();
  f.say(SAY.docker + '点任意一格，可以加上或拿走那一份。');
  return { update() {}, destroy: () => f.destroy() };
}
