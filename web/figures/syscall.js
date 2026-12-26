// syscall：一步步看一次系统调用怎样穿过特权级边界；可切换「正常 write」「传错 fd=99」「vDSO」。
import { frame, css, txt } from './_kit.js';

export const MODES = ['ok', 'err', 'vdso'];
export const STEPS = {
  ok: [
    {
      ring: 3, where: 'user', regs: { rax: '1 (write)', rdi: '1 (stdout)', rsi: 'msg', rdx: '14' },
      ret: null,
      say: '程序在 3 级用户态，把调用号 1 和三个参数放进寄存器，还没敲门。',
    },
    {
      ring: 0, where: 'entry', regs: { rax: '1 (write)', rdi: '1 (stdout)', rsi: 'msg', rdx: '14' },
      ret: null,
      say: '执行 syscall：CPU 切到 0 级内核态，跳进内核开机定好的唯一入口，换上内核栈并把现场存成 pt_regs。',
    },
    {
      ring: 0, where: 'table', regs: { rax: '1 (write)', rdi: '1 (stdout)', rsi: 'msg', rdx: '14' },
      ret: null,
      say: '按 rax=1 查 sys_call_table 找到 write，依次核对 1 号描述符、写权限和地址范围，全部通过。',
    },
    {
      ring: 0, where: 'op', regs: { rax: '14', rdi: '1 (stdout)', rsi: 'msg', rdx: '14' },
      ret: '14',
      say: '按文件类型调用写函数写出 14 字节，把结果 14 放进 rax，准备离开内核。',
    },
    {
      ring: 3, where: 'ret', regs: { rax: '14', rdi: '1 (stdout)', rsi: 'msg', rdx: '14' },
      ret: '14',
      say: '恢复现场并降回 3 级用户态，程序从 rax 读到 14。全程还是同一个进程，只做了模式切换。',
    },
  ],
  err: [
    {
      ring: 3, where: 'user', regs: { rax: '1 (write)', rdi: '99 (无效 fd)', rsi: '"hi\\n"', rdx: '3' },
      ret: null,
      say: '程序把不存在的 99 号描述符放进参数寄存器，准备发起 write。',
    },
    {
      ring: 0, where: 'entry', regs: { rax: '1 (write)', rdi: '99 (无效 fd)', rsi: '"hi\\n"', rdx: '3' },
      ret: null,
      say: '执行 syscall 进入 0 级内核态，换上内核栈并保存现场 pt_regs。',
    },
    {
      ring: 0, where: 'table', regs: { rax: '-9', rdi: '99 (无效 fd)', rsi: '"hi\\n"', rdx: '3' },
      ret: '-9',
      say: '内核查描述符表找不到 99，当场拒绝，跳过写入，把负数错误码 -9 放进 rax。',
    },
    {
      ring: 3, where: 'ret', regs: { rax: '-9', rdi: '99 (无效 fd)', rsi: '"hi\\n"', rdx: '3' },
      ret: '-9',
      say: '回到用户态：内核原样返回 -9，C 库包装函数看到负数，才替你转成 -1 和 errno = 9。',
    },
  ],
  vdso: [
    {
      ring: 3, where: 'user', regs: { rax: '不填调用号', rdi: '读单调时钟', rsi: '&ts', rdx: '-' },
      ret: null,
      say: '程序调用 clock_gettime，准备读取当前时间。',
    },
    {
      ring: 3, where: 'vdso', regs: { rax: '留在用户态', rdi: '读 [vvar]', rsi: '加 CPU 计时器', rdx: '-' },
      ret: '0',
      say: '直接运行内核映射进来的 [vdso] 代码，从只读的 [vvar] 算出当前时间，全程不进内核（约 38.7 ns）。',
    },
  ],
};

export const init = () => ({ mode: 'ok', step: 0 });
export function view(s) {
  const list = STEPS[s.mode];
  const idx = Math.max(0, Math.min(s.step, list.length - 1));
  return { ...list[idx], step: idx, total: list.length, done: idx === list.length - 1 };
}

const NEXT_LABEL = {
  ok: ['执行 syscall 进内核', '查表并检查参数', '按类型写出字节', '返回用户态'],
  err: ['执行 syscall 进内核', '检查 99 号描述符', '返回用户态'],
  vdso: ['直接读 [vvar] 算时间'],
};

export default function mount(host, ctx = {}) {
  css('syscall', '');
  let s = init();
  const f = frame(host, 'syscall', { label: '一次系统调用穿过用户态与内核态的过程', render: draw, onSay: ctx.onSay });

  f.seg('情形', [
    ['ok', '正常 write'],
    ['err', '传错 fd=99'],
    ['vdso', 'vDSO'],
  ], 'ok', (m) => {
    s = { mode: m, step: 0 };
    f.say(view(s).say);
    draw();
  });
  const next = f.btn(NEXT_LABEL.ok[0], () => {
    const v = view(s);
    if (!v.done) {
      s.step++;
      f.say(view(s).say);
      draw();
      f.anim(f.svg.querySelector('[data-hot]'), [{ opacity: 0.25 }, { opacity: 1 }], { duration: 420 });
    }
  });
  const reset = f.btn('重来', () => {
    s.step = 0;
    f.say(view(s).say);
    draw();
  });

  function box(x, y, w, h, title, sub, active, warn) {
    const stroke = active ? (warn ? 'var(--bad)' : 'var(--route)') : 'var(--ink-3)';
    const fill = active ? (warn ? 'var(--bad-wash, var(--sea))' : 'var(--route-wash)') : 'var(--sea)';
    let m = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="${active ? 2 : 1}"${active ? ' data-hot' : ''}/>`;
    m += txt(x + 12, y + 21, title, 'm', { f: active && warn ? 'var(--bad)' : 'var(--ink)', w: active ? 600 : 400 });
    if (sub) m += txt(x + 12, y + 41, sub, 's', { f: 'var(--ink-2)' });
    return m;
  }

  function draw() {
    const N = !f.wide, W = f.W, v = view(s);
    const isErr = s.mode === 'err' && v.step >= 2;
    const isVdso = s.mode === 'vdso';
    let o = '';

    const ringLabel = v.ring === 0 ? '当前：0 级内核态（cs 低两位 = 0）' : '当前：3 级用户态（cs 低两位 = 3）';
    o += txt(0, 20, ringLabel, 'h', { f: v.ring === 0 ? 'var(--route)' : 'var(--ink)', z: N ? 14 : 16 });
    o += txt(W, 20, `步骤 ${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    if (N) {
      const uH = isVdso ? 152 : 138;
      o += `<rect x="1" y="32" width="${W - 2}" height="${uH}" fill="var(--sea)" stroke="${v.ring === 3 ? 'var(--route)' : 'var(--rule)'}" stroke-width="${v.ring === 3 ? 1.5 : 1}"/>`;
      o += txt(12, 52, '用户态（3 级）', 't', { f: 'var(--ink)', w: 600 });
      if (isVdso) {
        o += box(12, 62, W - 24, 54, 'clock_gettime → [vdso] + [vvar]', v.where === 'vdso' ? '读基准时间 + CPU 计时器，返回 0' : '不填调用号，直接调共享映射页', v.where === 'vdso', false);
        o += txt(12, 138, '实测耗时：38.7 ns（始终不跨边界）', 's', { f: 'var(--ok)' });
      } else {
        const rw = (W - 32) / 2;
        o += txt(12, 74, `rax: ${v.regs.rax}`, 's', { f: v.ret ? (isErr ? 'var(--bad)' : 'var(--ok)') : 'var(--ink)' });
        o += txt(12 + rw + 8, 74, `rdi: ${v.regs.rdi}`, 's', { f: 'var(--ink)' });
        o += txt(12, 94, `rsi: ${v.regs.rsi}`, 's');
        o += txt(12 + rw + 8, 94, `rdx: ${v.regs.rdx}`, 's');
        const uNote = v.where === 'ret'
          ? (isErr ? '返回：rax = -9（C 库转为 -1, errno=9）' : '返回：rax = 14（回到用户指令）')
          : '填好寄存器 → 执行 syscall 敲门';
        o += txt(12, 122, uNote, 's', { f: v.where === 'ret' ? (isErr ? 'var(--bad)' : 'var(--ok)') : 'var(--ink-2)' });
      }

      const by = 32 + uH + 22;
      o += `<line x1="0" x2="${W}" y1="${by}" y2="${by}" stroke="var(--ink-3)" stroke-dasharray="6 4"/>`;
      o += `<rect x="${W / 2 - 96}" y="${by - 11}" width="192" height="22" fill="var(--sea)"/>`;
      o += txt(W / 2, by + 4, isVdso ? '硬件特权边界（本次未跨越）' : '硬件特权边界：唯一入口', 's', { a: 'middle', f: v.ring === 0 ? 'var(--route)' : 'var(--ink-2)' });

      const ky = by + 22;
      const kH = isVdso ? 70 : 220;
      o += `<rect x="1" y="${ky}" width="${W - 2}" height="${kH}" fill="${f.hatch}" opacity=".18"/><rect x="1" y="${ky}" width="${W - 2}" height="${kH}" fill="none" stroke="${v.ring === 0 ? 'var(--route)' : 'var(--rule)'}" stroke-width="${v.ring === 0 ? 1.5 : 1}"/>`;
      o += txt(12, ky + 20, '内核态（0 级）', 't', { f: 'var(--ink)', w: 600 });
      if (isVdso) {
        o += txt(12, ky + 48, '内核平时定时更新 [vvar]，本次未被唤醒', 's');
      } else {
        o += box(12, ky + 30, W - 24, 54, '1. 唯一入口', '换上内核栈，把现场存成 pt_regs', v.where === 'entry', false);
        o += box(12, ky + 92, W - 24, 54, '2. 查表并安检', isErr ? 'fd=99 不存在 → rax = -9' : '查 sys_call_table，核对权限和地址', v.where === 'table', isErr);
        o += box(12, ky + 154, W - 24, 54, '3. 真正干活', s.mode === 'err' ? '已跳过（上一步被拒绝）' : '写出 14 字节 → rax = 14', v.where === 'op', false);
      }
      f.draw(o, ky + kH + 10);
    } else {
      const uY = 34, uH = 128;
      o += `<rect x="1" y="${uY}" width="${W - 2}" height="${uH}" fill="var(--sea)" stroke="${v.ring === 3 ? 'var(--route)' : 'var(--rule)'}" stroke-width="${v.ring === 3 ? 1.8 : 1}"/>`;
      o += txt(16, uY + 24, '用户态（3 级）', 't', { f: 'var(--ink)', w: 600 });

      const regW = 300;
      o += `<rect x="16" y="${uY + 36}" width="${regW}" height="78" fill="var(--shoal)" stroke="var(--rule)"/>`;
      o += txt(26, uY + 56, `rax: ${v.regs.rax}`, 's', { f: v.ret ? (isErr ? 'var(--bad)' : 'var(--ok)') : 'var(--ink)' });
      o += txt(176, uY + 56, `rdi: ${v.regs.rdi}`, 's', { f: 'var(--ink)' });
      o += txt(26, uY + 80, `rsi: ${v.regs.rsi}`, 's');
      o += txt(176, uY + 80, `rdx: ${v.regs.rdx}`, 's');
      o += txt(26, uY + 104, isVdso ? '不执行 syscall 指令' : '敲门指令：syscall', 's', { f: 'var(--ink-2)' });

      const rx = regW + 40, rw = W - rx - 16;
      if (isVdso) {
        o += box(rx, uY + 36, rw, 78, '[vdso] 共享代码 + [vvar] 只读数据', v.where === 'vdso' ? '读基准时间 + CPU 计时器，直接返回 0（约 38.7 ns）' : 'clock_gettime 直接调共享映射页，不跨特权边界', v.where === 'vdso', false);
      } else {
        const bw = (rw - 24) / 2;
        o += box(rx, uY + 36, bw, 78, '发出请求', s.mode === 'err' ? 'write(99, "hi\\n", 3)' : 'write(1, "hello, kernel\\n", 14)', v.where === 'user', false);
        o += box(rx + bw + 24, uY + 36, bw, 78, '拿回结果', v.where === 'ret' ? (isErr ? 'rax=-9 → C 库转为 -1, errno=9' : 'rax=14，接着跑下一条指令') : '等待内核返回', v.where === 'ret', isErr && v.where === 'ret');
      }

      const by = uY + uH + 28;
      o += `<line x1="0" x2="${W}" y1="${by}" y2="${by}" stroke="var(--ink-3)" stroke-dasharray="6 4"/>`;
      o += `<rect x="${W / 2 - 118}" y="${by - 12}" width="236" height="24" fill="var(--sea)"/>`;
      o += txt(W / 2, by + 4, isVdso ? '硬件特权边界（vDSO 未跨越）' : '硬件特权边界：内核定好的唯一入口', 's', { a: 'middle', f: v.ring === 0 ? 'var(--route)' : 'var(--ink-2)' });

      const kY = by + 28, kH = 136;
      o += `<rect x="1" y="${kY}" width="${W - 2}" height="${kH}" fill="${f.hatch}" opacity=".18"/><rect x="1" y="${kY}" width="${W - 2}" height="${kH}" fill="none" stroke="${v.ring === 0 ? 'var(--route)' : 'var(--rule)'}" stroke-width="${v.ring === 0 ? 1.8 : 1}"/>`;
      o += txt(16, kY + 24, '内核态（0 级），所有容器共用同一张系统调用表', 't', { f: 'var(--ink)', w: 600 });

      if (isVdso) {
        o += txt(16, kY + 72, '内核平时在时钟中断里更新 [vvar]；这次查询没有进内核，耗时不受安全防护影响。', 't', { f: 'var(--ink-2)' });
      } else {
        const gap = 22, cw = (W - 32 - gap * 2) / 3;
        const x1 = 16, x2 = x1 + cw + gap, x3 = x2 + cw + gap;
        o += box(x1, kY + 42, cw, 74, '1. 唯一入口', '换上内核栈，存好 pt_regs', v.where === 'entry', false);
        o += box(x2, kY + 42, cw, 74, '2. 查表并安检', isErr ? 'fd=99 不存在 → rax = -9' : '查 sys_call_table，核对权限和地址', v.where === 'table', isErr);
        o += box(x3, kY + 42, cw, 74, '3. 真正干活', s.mode === 'err' ? '已跳过（不会触碰设备）' : '按类型写出 14 字节 → rax = 14', v.where === 'op', false);
        o += `<line x1="${x1 + cw + 2}" y1="${kY + 79}" x2="${x2 - 4}" y2="${kY + 79}" stroke="var(--ink-3)" stroke-width="1.5" marker-end="${f.arrow('ink-3')}"/>`;
        if (s.mode === 'ok') o += `<line x1="${x2 + cw + 2}" y1="${kY + 79}" x2="${x3 - 4}" y2="${kY + 79}" stroke="var(--ink-3)" stroke-width="1.5" marker-end="${f.arrow('ink-3')}"/>`;
        const inX = 160, outX = W - 110;
        o += `<line x1="${inX}" y1="${uY + uH + 2}" x2="${inX}" y2="${kY - 4}" stroke="var(--${v.where === 'entry' ? 'route' : 'ink-3'})" stroke-width="${v.where === 'entry' ? 2 : 1.2}" marker-end="${f.arrow(v.where === 'entry' ? 'route' : 'ink-3')}"/>`;
        o += txt(inX + 8, by - 14, 'syscall', 's', { f: v.where === 'entry' ? 'var(--route)' : 'var(--ink-2)' });
        const retColor = v.where === 'ret' ? (isErr ? 'bad' : 'ok') : 'ink-3';
        o += `<line x1="${outX}" y1="${kY - 2}" x2="${outX}" y2="${uY + uH + 4}" stroke="var(--${retColor})" stroke-width="${v.where === 'ret' ? 2 : 1.2}" marker-end="${f.arrow(retColor)}"/>`;
        o += txt(outX + 8, by - 14, '返回用户态', 's', { f: `var(--${retColor})` });
      }
      f.draw(o, kY + kH + 10);
    }

    const labels = NEXT_LABEL[s.mode];
    next.set({ disabled: v.done, text: v.done ? '已完成本趟' : labels[v.step] });
    reset.set({ disabled: v.step === 0 });
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
