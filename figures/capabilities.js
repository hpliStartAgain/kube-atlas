// capabilities：CapEff 是一张位图；drop ALL、禁止 exec 增权、Seccomp 是三个开关，各改各的那一行。
import { frame, css, txt } from './_kit.js';

export const CAPS = ['chown', 'dac_override', 'dac_read_search', 'fowner', 'fsetid', 'kill', 'setgid', 'setuid', 'setpcap', 'linux_immutable', 'net_bind_service', 'net_broadcast', 'net_admin', 'net_raw', 'ipc_lock', 'ipc_owner', 'sys_module', 'sys_rawio', 'sys_chroot', 'sys_ptrace', 'sys_pacct', 'sys_admin', 'sys_boot', 'sys_nice', 'sys_resource', 'sys_time', 'sys_tty_config', 'mknod', 'lease', 'audit_write', 'audit_control', 'setfcap', 'mac_override', 'mac_admin', 'syslog', 'wake_alarm', 'block_suspend', 'audit_read', 'perfmon', 'bpf', 'checkpoint_restore'];
export const PRESETS = { docker: '00000000a80425fb', wide: '0000003fffffffff', none: '0000000000000000' };
export const decode = (hex) => { const v = BigInt('0x' + hex), out = []; for (let i = 0; i < 64; i++) if ((v >> BigInt(i)) & 1n) out.push(i); return out; };
export const encode = (bits) => bits.reduce((a, i) => a | (1n << BigInt(i)), 0n).toString(16).padStart(16, '0');
export const status = (s) => ({ CapEff: encode(s.bits), NoNewPrivs: s.nnp ? 1 : 0, Seccomp: s.seccomp ? 2 : 0 });

export default function mount(host, ctx = {}) {
  css('capabilities', '');
  const s = { bits: decode(PRESETS.docker), nnp: false, seccomp: false, pick: null };
  const f = frame(host, 'capabilities', { label: 'CapEff 能力位图与另外两个开关', tap, render: draw, onSay: ctx.onSay });
  function tap(k) {
    const i = +k;
    s.pick = i;
    s.bits = s.bits.includes(i) ? s.bits.filter((b) => b !== i) : [...s.bits, i].sort((a, b) => a - b);
    pre.set(null);
    f.say(`第 ${i} 位是 CAP_${(CAPS[i] || '').toUpperCase()}。${s.bits.includes(i) ? '置 1' : '清 0'} 之后十六进制跟着变，下面两行一个字没动。`);
    draw();
  }
  const pre = f.seg('能力', [['docker', '普通容器'], ['wide', '宽权限'], ['none', 'drop ALL']], 'docker', (v) => {
    s.bits = decode(PRESETS[v]);
    s.pick = null;
    f.say(v === 'docker' ? '旧普通容器：14 位是 1。' : v === 'wide' ? '更宽权限的两组样本：38 位是 1。那台 4.9 内核一共就认识 38 个能力。' : 'drop ALL 之后 CapEff 全是 0。NoNewPrivs 和 Seccomp 还是原样。');
    draw();
  });
  f.seg('allowPrivilegeEscalation', [[true, 'true'], [false, 'false']], true, (v) => { s.nnp = !v; f.say(v ? 'NoNewPrivs 回到 0。' : 'NoNewPrivs 变成 1，exec 再也拿不到更多权限。可 Seccomp 还是 0，它没有顺手装上过滤器。'); draw(); });
  f.seg('seccompProfile', [[false, 'Unconfined'], [true, 'RuntimeDefault']], false, (v) => { s.seccomp = v; f.say(v ? 'Seccomp 变成 2，过滤模式。具体拦哪些 syscall 由运行时和版本决定。' : 'Seccomp 回到 0。'); draw(); });

  function draw() {
    const N = !f.wide, W = f.W, st = status(s), hex = st.CapEff;
    const per = N ? 16 : 44, rows = N ? 3 : 1, gap = N ? 6 : 8, ng = per / 4;
    const cw = (W - gap * (ng - 1)) / per, chh = N ? 30 : 34, top = 22;
    let o = '';
    for (let r = 0; r < rows; r++) {
      const hi = (N ? 47 - r * 16 : 43), y = top + r * (chh + 52) + 24;
      for (let j = 0; j < per; j++) {
        const bit = hi - j, x = j * cw + Math.floor(j / 4) * gap, on = s.bits.includes(bit), real = bit < CAPS.length;
        if (j % 4 === 0) {
          const d = hex[15 - Math.floor(bit / 4)];
          o += txt(x + (cw * 4) / 2, y - 8, d, 'm', { a: 'middle', z: N ? 15 : 17, w: 500, f: d === '0' ? 'var(--ink-3)' : 'var(--route)' });
        }
        const sel = s.pick === bit;
        const g = `<rect class="fk-f" x="${x + 1}" y="${y}" width="${cw - 2}" height="${chh}" rx="2" fill="${on ? 'var(--route)' : real ? 'var(--sea)' : 'none'}" stroke="${sel ? 'var(--route)' : real ? 'var(--ink-3)' : 'var(--rule)'}" stroke-width="${sel ? 2.5 : 1}"/>` + txt(x + cw / 2, y + chh / 2 + 4, on ? '1' : '0', 's', { a: 'middle', f: on ? 'var(--sea)' : 'var(--ink-3)', z: N ? 11.5 : 12 });
        o += real ? f.hit(String(bit), `第 ${bit} 位 CAP_${CAPS[bit].toUpperCase()}，${on ? '1' : '0'}`, g, on) : g;
        if (bit % 8 === 0) o += txt(x + cw / 2, y + chh + 16, String(bit), 's', { a: 'middle', z: 11.5 });
      }
    }
    let y = top + rows * (chh + 52) + 6;
    const name = s.pick != null ? `第 ${s.pick} 位：CAP_${CAPS[s.pick].toUpperCase()}` : `${s.bits.length} 位是 1：${s.bits.slice(0, N ? 3 : 8).map((b) => CAPS[b]).join(' ')}${s.bits.length > (N ? 3 : 8) ? ' …' : ''}`;
    o += txt(0, y, name, 't', { f: 'var(--ink)' });
    // /proc/self/status 三行，各由一个字段决定
    y += 30;
    o += `<rect x="0" y="${y}" width="${W}" height="${N ? 96 : 98}" fill="var(--sea)" stroke="var(--rule)"/>`;
    const rowsS = [['CapEff:', hex, 'capabilities'], ['NoNewPrivs:', String(st.NoNewPrivs), 'allowPrivilegeEscalation'], ['Seccomp:', String(st.Seccomp), 'seccompProfile']];
    rowsS.forEach(([k, v, by], i) => {
      const yy = y + 26 + i * 26;
      o += txt(14, yy, k, 's') + txt(N ? 110 : 140, yy, v, 'm', { f: v !== '0' && v !== '0000000000000000' ? 'var(--route)' : 'var(--ink)' });
      if (!N) o += txt(W - 14, yy, `← 只由 ${by} 决定`, 't', { a: 'end' }).replace('← ', '');
    });
    f.draw(o, y + (N ? 96 : 98) + 2);
  }
  draw();
  f.say('点任意一格改一位，或者换个预设。三个开关分开改，看每一行跟谁走。');
  return { update() {}, destroy: () => f.destroy() };
}
