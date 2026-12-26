// files-mounts：文件描述符表 → 打开文件对象（f_pos）→ inode（links 与块 34816）三层关系，以及删除时机。
import { frame, css, txt } from './_kit.js';

export const INODE = 13, BLOCK = 34816;
const CONTENT = 'buy milk\n';
export const init = () => ({
  posA: 0,
  posB: 0,
  readA: false,
  forked: false,
  unlinked: false,
  closedAll: false,
});

export function view(s) {
  const openFiles = s.closedAll ? 0 : 2;
  const f1Refs = s.closedAll ? 0 : (s.forked ? 4 : 2); // 父 a/c，fork 后加子 a/c
  const f2Refs = s.closedAll ? 0 : (s.forked ? 2 : 1); // 父 b，fork 后加子 b
  const links = s.unlinked ? 0 : 1;
  const freed = links === 0 && openFiles === 0;
  return { openFiles, f1Refs, f2Refs, links, freed, posA: s.posA, posB: s.posB };
}

export default function mount(host, ctx = {}) {
  css('files-mounts', '');
  let s = init();
  const f = frame(host, 'files-mounts', { label: '描述符表、打开文件对象与 inode 三层结构', render: draw, onSay: ctx.onSay });

  const bReadA = f.btn('从 a 读 3 字节', () => {
    const chunk = CONTENT.slice(s.posA, s.posA + 3).replace(/\n/g, '\\n');
    s.readA = true;
    s.posA = Math.min(9, s.posA + 3);
    f.say(`从 a 读走 "${chunk}"（3 字节）：a 和 c 指着同一个打开文件对象，两者 pos 一起变成 ${s.posA}；b 指着另一份，留在 0。`);
    draw('f1');
  });
  const bFork = f.btn('fork 后子进程读 a（2 字节）', () => {
    const chunk = CONTENT.slice(s.posA, s.posA + 2).replace(/\n/g, '\\n');
    s.forked = true;
    s.posA = Math.min(9, s.posA + 2);
    f.say(`子进程复制整张描述符表（a、b、c 全部继承，#1 引用数升到 4）。它从 a 读走 "${chunk}"（2 字节），父进程里的 a 和 c 同步变成 pos=${s.posA}。`);
    draw('f1');
  });
  const bRm = f.btn('rm notes.txt', () => {
    s.unlinked = true;
    f.say('rm 只去掉目录项，inode 13 的 links 降为 0。但还有打开文件对象在引用它，第 34816 块不会释放。');
    draw('ino');
  });
  const bClose = f.btn('关闭全部描述符', () => {
    s.closedAll = true;
    const v = view(s);
    f.say(v.freed
      ? '所有打开引用都归零，且 links=0：内核终于调用 iput_final 回收 inode 13 和第 34816 号磁盘块。'
      : '所有描述符都关掉了，打开文件对象被释放；因为目录里还有 notes.txt（links=1），磁盘块仍保留。');
    draw('ino');
  });
  const bReset = f.btn('重来', () => {
    s = init();
    f.say('open("notes.txt") 两次得到 a(3) 和 b(4)，dup(a) 得到 c(5)。三者指向同一个 13 号 inode。');
    draw();
  });

  function draw(hot) {
    const N = !f.wide, W = f.W, v = view(s);
    let o = '';

    if (N) {
      // 窄屏（390px）：自上而下四块（目录项 → 描述符表 → 打开文件 → inode）
      let y = 8;
      // 目录项
      const dStroke = s.unlinked ? 'var(--ink-3)' : 'var(--ink-2)';
      o += `<rect x="1" y="${y}" width="${W - 2}" height="52" fill="var(--sea)" stroke="${dStroke}"${s.unlinked ? ' stroke-dasharray="5 4"' : ''}/>`;
      o += txt(12, y + 20, '目录 /srv/notes（块 8737）', 't', { f: 'var(--ink)', w: 600 });
      o += txt(12, y + 40, s.unlinked ? 'notes.txt 已从目录项移除' : 'notes.txt  →  inode 13', 's', { f: s.unlinked ? 'var(--warn)' : 'var(--route)' });
      y += 66;

      // 第一层：描述符表
      const fdH = s.forked ? 104 : 78;
      o += `<rect x="1" y="${y}" width="${W - 2}" height="${fdH}" fill="var(--sea)" stroke="var(--ink-3)"/>`;
      o += txt(12, y + 20, '1. 进程文件描述符表', 't', { f: 'var(--ink)', w: 600 });
      if (s.closedAll) {
        o += txt(12, y + 46, '所有描述符已 close（表项清空）', 's', { f: 'var(--ink-3)' });
      } else {
        o += txt(12, y + 44, '父进程：a(fd 3) → #1   b(fd 4) → #2', 's', { f: 'var(--ink)' });
        o += txt(12, y + 64, '        c(fd 5) → #1（dup 复制）', 's', { f: 'var(--route)' });
        if (s.forked) o += txt(12, y + 88, '子进程：a(3)/c(5) → #1  b(4) → #2（继承）', 's', { f: 'var(--route)', z: 11 });
      }
      y += fdH + 14;

      // 第二层：打开文件对象
      const ofH = 104;
      o += `<rect x="1" y="${y}" width="${W - 2}" height="${ofH}" fill="${hot === 'f1' ? 'var(--route-wash)' : 'var(--sea)'}" stroke="${hot === 'f1' ? 'var(--route)' : 'var(--ink-3)'}"${hot === 'f1' ? ' data-hot' : ''}/>`;
      o += txt(12, y + 20, '2. 打开文件对象（struct file）', 't', { f: 'var(--ink)', w: 600 });
      if (s.closedAll) {
        o += txt(12, y + 52, '引用归零，#1 与 #2 均已释放', 's', { f: 'var(--ink-3)' });
      } else {
        o += txt(12, y + 46, `#1  f_pos=${v.posA}  f_count=${v.f1Refs}  → inode 13`, 's', { f: 'var(--route)', w: 600 });
        o += txt(12, y + 70, `#2  f_pos=${v.posB}  f_count=${v.f2Refs}  → inode 13`, 's', { f: 'var(--ink)' });
        o += txt(12, y + 90, '读写偏移记在 struct file，不记在描述符上', 's', { f: 'var(--ink-2)' });
      }
      y += ofH + 14;

      // 第三层：inode 与数据块
      const inH = 104;
      const iStroke = v.freed ? 'var(--bad)' : (hot === 'ino' ? 'var(--route)' : 'var(--ink-3)');
      o += `<rect x="1" y="${y}" width="${W - 2}" height="${inH}" fill="var(--sea)" stroke="${iStroke}" stroke-width="${hot === 'ino' || v.freed ? 2 : 1}"${v.freed ? ' stroke-dasharray="5 4"' : ''}/>`;
      o += txt(12, y + 20, '3. inode 13 与磁盘块 34816', 't', { f: 'var(--ink)', w: 600 });
      o += txt(12, y + 44, `链接数 = ${v.links}   打开引用 = ${v.openFiles}`, 's', { f: v.links === 0 ? 'var(--warn)' : 'var(--ink)' });
      o += txt(12, y + 66, v.freed ? '状态：已回收，块 34816 归还空闲空间' : '块 34816："buy milk\\n"（9 字节，仍占空间）', 's', { f: v.freed ? 'var(--ok)' : 'var(--ink)' });
      o += txt(12, y + 88, v.links === 0 && !v.freed ? 'ls/du 已看不到，df 仍计入已用空间' : '只有 links=0 且打开引用=0 才释放', 's', { f: v.links === 0 && !v.freed ? 'var(--warn)' : 'var(--ink-2)' });

      f.draw(o, y + inH + 10);
    } else {
      // 宽屏（≥640px）：三列并排（左：fdtable，中：struct file，右：目录 + inode + 数据块）
      const gap = 36, c1w = Math.round(W * 0.30), c2w = Math.round(W * 0.32), c3w = W - c1w - c2w - gap * 2;
      const x1 = 0, x2 = c1w + gap, x3 = x2 + c2w + gap;

      o += txt(x1, 20, '1. 进程描述符表', 'h') + txt(x2, 20, '2. 打开文件对象', 'h') + txt(x3, 20, '3. inode 与磁盘块', 'h');

      // 列 1：父进程（及可选子进程）fdtable
      const pY = 34, pH = 128;
      o += `<rect x="${x1 + 1}" y="${pY}" width="${c1w - 2}" height="${pH}" fill="var(--sea)" stroke="var(--ink-3)"/>`;
      o += txt(x1 + 12, pY + 24, '父进程描述符表', 't', { f: 'var(--ink)', w: 600 });
      const rows1 = [['fd 3 (a)', '#1', true], ['fd 4 (b)', '#2', false], ['fd 5 (c=dup)', '#1', true]];
      rows1.forEach(([label, tgt, isF1], i) => {
        const ry = pY + 38 + i * 28;
        o += `<rect x="${x1 + 10}" y="${ry}" width="${c1w - 20}" height="22" fill="${s.closedAll ? 'none' : (isF1 ? 'var(--route-wash)' : 'var(--shoal)')}" stroke="var(--rule)"/>`;
        o += txt(x1 + 18, ry + 15, label, 's', { f: s.closedAll ? 'var(--ink-3)' : 'var(--ink)' });
        o += txt(x1 + c1w - 18, ry + 15, s.closedAll ? '已关' : tgt, 's', { a: 'end', f: s.closedAll ? 'var(--ink-3)' : (isF1 ? 'var(--route)' : 'var(--ink-2)') });
      });

      const cY = pY + pH + 18, cH = 114;
      o += `<rect x="${x1 + 1}" y="${cY}" width="${c1w - 2}" height="${cH}" fill="var(--sea)" stroke="${s.forked ? 'var(--route)' : 'var(--rule)'}"${s.forked ? '' : ' stroke-dasharray="5 4"'}/>`;
      o += txt(x1 + 12, cY + 24, s.forked ? '子进程描述符表（fork 复制）' : '尚未 fork 子进程', 't', { f: s.forked ? 'var(--ink)' : 'var(--ink-3)', w: s.forked ? 600 : 400 });
      if (s.forked) {
        [['fd 3 (a)', '#1', true], ['fd 4 (b)', '#2', false], ['fd 5 (c)', '#1', true]].forEach(([label, tgt, isF1], i) => {
          const ry = cY + 36 + i * 24;
          o += txt(x1 + 16, ry + 14, `${label}  →  ${s.closedAll ? '已关' : tgt}`, 's', { f: s.closedAll ? 'var(--ink-3)' : (isF1 ? 'var(--route)' : 'var(--ink)') });
        });
      }

      // 列 2：两个 struct file
      const f1Y = 34, f1H = 104, f2Y = 156, f2H = 104;
      const f1Fill = !s.closedAll && hot === 'f1' ? 'var(--route-wash)' : 'var(--sea)';
      o += `<rect x="${x2 + 1}" y="${f1Y}" width="${c2w - 2}" height="${f1H}" fill="${f1Fill}" stroke="${s.closedAll ? 'var(--rule)' : 'var(--route)'}" stroke-width="${s.closedAll ? 1 : 1.8}"${s.closedAll ? ' stroke-dasharray="5 4"' : ''}${hot === 'f1' ? ' data-hot' : ''}/>`;
      o += txt(x2 + 14, f1Y + 24, 'struct file #1（第 1 次 open）', 't', { f: s.closedAll ? 'var(--ink-3)' : 'var(--ink)', w: 600 });
      if (s.closedAll) {
        o += txt(x2 + 14, f1Y + 56, '引用归零（已释放）', 's', { f: 'var(--ink-3)' });
      } else {
        o += txt(x2 + 14, f1Y + 50, `读写位置 = ${v.posA}（已读 ${v.posA} 字节）`, 's', { f: 'var(--route)', w: 600 });
        o += txt(x2 + 14, f1Y + 72, `引用次数 = ${v.f1Refs}（${s.forked ? '父子 a/c' : 'a、c'} 共用）`, 's', { f: 'var(--ink)' });
        o += txt(x2 + 14, f1Y + 92, '读写函数 = ext4 读写函数', 's', { f: 'var(--ink-2)' });
      }

      o += `<rect x="${x2 + 1}" y="${f2Y}" width="${c2w - 2}" height="${f2H}" fill="var(--sea)" stroke="${s.closedAll ? 'var(--rule)' : 'var(--ink-3)'}"${s.closedAll ? ' stroke-dasharray="5 4"' : ''}/>`;
      o += txt(x2 + 14, f2Y + 24, 'struct file #2（第 2 次 open）', 't', { f: s.closedAll ? 'var(--ink-3)' : 'var(--ink)', w: 600 });
      if (s.closedAll) {
        o += txt(x2 + 14, f2Y + 56, '引用归零（已释放）', 's', { f: 'var(--ink-3)' });
      } else {
        o += txt(x2 + 14, f2Y + 50, `读写位置 = ${v.posB}（独立偏移）`, 's', { f: 'var(--ink)' });
        o += txt(x2 + 14, f2Y + 72, `引用次数 = ${v.f2Refs}（${s.forked ? '父子 b' : '仅 b'} 使用）`, 's', { f: 'var(--ink)' });
        o += txt(x2 + 14, f2Y + 92, '读写函数 = ext4 读写函数', 's', { f: 'var(--ink-2)' });
      }

      // 列 3：目录项 + inode 13 + 磁盘块 34816
      const dY = 34, dH = 56;
      o += `<rect x="${x3 + 1}" y="${dY}" width="${c3w - 2}" height="${dH}" fill="var(--sea)" stroke="${s.unlinked ? 'var(--ink-3)' : 'var(--ink-2)'}"${s.unlinked ? ' stroke-dasharray="5 4"' : ''}/>`;
      o += txt(x3 + 12, dY + 22, '目录项（块 8737）', 't', { f: 'var(--ink)', w: 600 });
      o += txt(x3 + 12, dY + 44, s.unlinked ? 'notes.txt 已删（无目录入口）' : 'notes.txt  →  inode 13', 's', { f: s.unlinked ? 'var(--warn)' : 'var(--route)' });

      const iY = 104, iH = 98;
      o += `<rect x="${x3 + 1}" y="${iY}" width="${c3w - 2}" height="${iH}" fill="var(--sea)" stroke="${v.freed ? 'var(--ok)' : (hot === 'ino' ? 'var(--route)' : 'var(--ink-3)')}" stroke-width="${hot === 'ino' || v.freed ? 2 : 1}"${v.freed ? ' stroke-dasharray="5 4"' : ''}/>`;
      o += txt(x3 + 12, iY + 22, 'inode 13（不含文件名）', 't', { f: 'var(--ink)', w: 600 });
      o += txt(x3 + 12, iY + 46, `链接数 = ${v.links}   打开引用 = ${v.openFiles}`, 's', { f: v.links === 0 && !v.freed ? 'var(--warn)' : 'var(--ink)' });
      o += txt(x3 + 12, iY + 68, '大小 = 9 字节   权限 = 0644', 's', { f: 'var(--ink-2)' });
      o += txt(x3 + 12, iY + 86, v.freed ? '已销毁，释放磁盘块' : '数据块 → 第 34816 块', 's', { f: v.freed ? 'var(--ok)' : 'var(--ink)' });

      const bY = 214, bH = 64;
      o += `<rect x="${x3 + 1}" y="${bY}" width="${c3w - 2}" height="${bH}" fill="${v.freed ? 'none' : 'var(--shoal-2)'}" stroke="${v.freed ? 'var(--ok)' : 'var(--rule)'}"${v.freed ? ' stroke-dasharray="5 4"' : ''}/>`;
      o += txt(x3 + 12, bY + 24, v.freed ? '磁盘块 34816：已归还空闲' : '磁盘块 34816（4 KiB）', 't', { f: v.freed ? 'var(--ok)' : 'var(--ink)', w: 600 });
      o += txt(x3 + 12, bY + 48, v.freed ? 'df 已用空间立刻下降' : '"buy milk\\n"  (62 75 79 ... 0a)', 's', { f: v.links === 0 && !v.freed ? 'var(--warn)' : 'var(--ink-2)' });

      // 连线
      if (!s.closedAll) {
        // fd → struct file
        o += `<line x1="${x1 + c1w}" y1="${pY + 49}" x2="${x2 - 4}" y2="${f1Y + 40}" stroke="var(--route)" stroke-width="1.5" marker-end="${f.arrow('route')}"/>`;
        o += `<line x1="${x1 + c1w}" y1="${pY + 105}" x2="${x2 - 4}" y2="${f1Y + 66}" stroke="var(--route)" stroke-width="1.5" marker-end="${f.arrow('route')}"/>`;
        o += `<line x1="${x1 + c1w}" y1="${pY + 77}" x2="${x2 - 4}" y2="${f2Y + 42}" stroke="var(--ink-3)" stroke-width="1.3" marker-end="${f.arrow('ink-3')}"/>`;
        if (s.forked) {
          o += `<line x1="${x1 + c1w}" y1="${cY + 48}" x2="${x2 - 4}" y2="${f1Y + 84}" stroke="var(--route)" stroke-width="1.5" stroke-dasharray="4 3" marker-end="${f.arrow('route')}"/>`;
          o += `<line x1="${x1 + c1w}" y1="${cY + 72}" x2="${x2 - 4}" y2="${f2Y + 76}" stroke="var(--ink-3)" stroke-width="1.2" stroke-dasharray="4 3" marker-end="${f.arrow('ink-3')}"/>`;
          o += `<line x1="${x1 + c1w}" y1="${cY + 96}" x2="${x2 - 4}" y2="${f1Y + 96}" stroke="var(--route)" stroke-width="1.5" stroke-dasharray="4 3" marker-end="${f.arrow('route')}"/>`;
        }
        // struct file → inode 13
        o += `<line x1="${x2 + c2w}" y1="${f1Y + 52}" x2="${x3 - 4}" y2="${iY + 34}" stroke="var(--route)" stroke-width="1.5" marker-end="${f.arrow('route')}"/>`;
        o += `<line x1="${x2 + c2w}" y1="${f2Y + 52}" x2="${x3 - 4}" y2="${iY + 62}" stroke="var(--ink-3)" stroke-width="1.3" marker-end="${f.arrow('ink-3')}"/>`;
      }
      if (!s.unlinked) {
        o += `<line x1="${x3 + c3w / 2}" y1="${dY + dH}" x2="${x3 + c3w / 2}" y2="${iY - 4}" stroke="var(--route)" stroke-width="1.4" marker-end="${f.arrow('route')}"/>`;
      }

      f.draw(o, Math.max(cY + cH, bY + bH) + 12);
    }

    bReadA.set({ disabled: s.readA || s.closedAll });
    bFork.set({ disabled: s.forked || s.closedAll });
    bRm.set({ disabled: s.unlinked });
    bClose.set({ disabled: s.closedAll });
    bReset.set({ disabled: s.posA === 0 && !s.forked && !s.unlinked && !s.closedAll });
  }

  draw();
  f.say('open("notes.txt") 两次得到 a(3) 和 b(4)，dup(a) 得到 c(5)。先试着从 a 读 3 字节。');
  return { update() {}, destroy: () => f.destroy() };
}
