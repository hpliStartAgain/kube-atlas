// ingress-tls：画 lab、Traefik、notes Pod 三条生命线上一次 HTTPS 请求的时间序列。
// 所有数值取自 content/course/ingress-tls.md：TCP 0.4ms、TLS 握手至 9.0ms（约 8.5ms）、首字节 10.4ms；
// 地址 lab 192.0.2.14、Traefik 192.0.2.11:30443（Pod 198.51.100.58）、notes Pod 198.51.100.73:8080。
import { frame, css, txt } from './_kit.js';

export const MODES = {
  ok: {
    label: '正常 HTTPS',
    sni: 'notes.example.com',
    host: 'notes.example.com',
    steps: [
      {
        stage: 1,
        name: '1. TCP 三次握手连上 192.0.2.11:30443（0.4 毫秒）',
        short: '1. TCP 建连（0.4ms）',
        say: 'lab 先与暴露在 192.0.2.11:30443 的 Traefik 完成普通 TCP 三次握手，用时 0.4 毫秒。此时还没有加密。',
      },
      {
        stage: 2,
        name: '2. Client hello：明文报出 SNI notes.example.com',
        short: '2. Client hello（明文 SNI）',
        say: 'lab 发出握手第一句 Client hello，用明文 SNI 字段说明要找 notes.example.com。网线上看得到这个域名，Traefik 靠它挑选对应证书。',
      },
      {
        stage: 3,
        name: '3. 证书链连到本地根，核对通过（8.5 毫秒）',
        short: '3. 证书链核对通过',
        say: 'Traefik 递出第 0 张网站证书与第 1 张中间证书并用私钥签名。lab 核对签发链连上本地根证书、域名一致、未过期，握手完成。',
      },
      {
        stage: 4,
        name: '4. 加密通道里发 HTTP 请求（外层密文，内含 Host）',
        short: '4. 发加密 HTTP 请求',
        say: '握手商量好对称密钥后，lab 才发出 GET / 和 Host: notes.example.com。网线上看到的是密文，抓不到路径和正文。',
      },
      {
        stage: 5,
        name: '5. Traefik 解密并明文转发给 notes Pod（首字节 10.4 毫秒）',
        short: '5. 解密后明文发给 Pod',
        say: 'Traefik 在入口解开加密（TLS 终止），按 Host 查到规则，以明文 HTTP/1.1 直连 198.51.100.73:8080 并添上 X-Forwarded-Proto: https，拿到响应再加密回给 lab。',
      },
    ],
  },
  unknown: {
    label: '未知签发者 ①',
    sni: 'notes.example.com',
    host: 'notes.example.com',
    stop: 'unknown',
    steps: [
      {
        stage: 1,
        name: '1. TCP 三次握手正常完成',
        short: '1. TCP 建连正常',
        say: 'lab 不带 --cacert 发起连接，TCP 建连阶段照常通过。',
      },
      {
        stage: 2,
        name: '2. Client hello 明文报出 SNI notes.example.com',
        short: '2. 明文 SNI: notes',
        say: 'lab 在 Client hello 里报出 notes.example.com，Traefik 按名选中 notes 的证书链。',
      },
      {
        stage: 3,
        name: '3. lab 在握手时拒绝：本地不信任 Lab Root CA（curl 60）',
        short: '3. lab 拒绝：未知根证书',
        say: 'Traefik 递出第 0 张和第 1 张证书，但 lab 本地信任库里没有 Lab Root CA，链条末端接不上。lab 主动断开并报 curl (60)，HTTP 请求未发出。',
      },
    ],
  },
  mismatch: {
    label: '域名不符 ②',
    sni: 'shop.example.com',
    host: 'shop.example.com',
    stop: 'mismatch',
    steps: [
      {
        stage: 1,
        name: '1. TCP 三次握手正常完成',
        short: '1. TCP 建连正常',
        say: 'lab 信任了实验根证书，请求没有配置证书的 shop.example.com，TCP 建连正常通过。',
      },
      {
        stage: 2,
        name: '2. Client hello 明文报出 SNI shop.example.com',
        short: '2. 明文 SNI: shop',
        say: 'lab 报出要找 shop.example.com。Traefik 查不到对应证书，只能拿出预设的 notes 默认证书。',
      },
      {
        stage: 3,
        name: '3. lab 在握手时拒绝：证书写的是 notes，不是 shop（curl 60）',
        short: '3. lab 拒绝：证书域名不符',
        say: '虽然证书链能连到受信任的 Lab Root CA，但第 0 张证书上的名字是 notes.example.com，与目标 shop.example.com 对不上。lab 在握手阶段断开，未发 HTTP。',
      },
    ],
  },
  host404: {
    label: 'Host 错 404 ③',
    sni: 'notes.example.com',
    host: 'shop.example.com',
    stop: 'host404',
    steps: [
      {
        stage: 1,
        name: '1. TCP 三次握手正常完成',
        short: '1. TCP 建连正常',
        say: 'lab 访问 https://notes.example.com:30443/，但手工把 HTTP 请求头里的 Host 改成 shop.example.com。TCP 建连正常。',
      },
      {
        stage: 2,
        name: '2. Client hello 按 URL 报出 SNI notes.example.com',
        short: '2. 明文 SNI: notes',
        say: '握手时用的 SNI 来自 URL 里的 notes.example.com，不是 HTTP 里的 Host 头。',
      },
      {
        stage: 3,
        name: '3. 证书链与域名全部核对通过，TLS 握手成功',
        short: '3. TLS 握手成功',
        say: 'Traefik 递出 notes 完整证书链，lab 核对签发者和域名全部通过，加密通道建立。',
      },
      {
        stage: 4,
        name: '4. Traefik 解开请求发现 Host 是 shop，无规则，回 404',
        short: '4. Traefik 查无规则回 404',
        say: '进门后 lab 发出的加密请求里写着 Host: shop.example.com。Traefik 解密后查 Ingress 找不到 shop 规则，直接回 404，没有转发给后端 Pod。',
      },
    ],
  },
  missing: {
    label: '缺中间证书 ④',
    sni: 'notes.example.com',
    host: 'notes.example.com',
    stop: 'missing',
    steps: [
      {
        stage: 1,
        name: '1. TCP 三次握手正常完成',
        short: '1. TCP 建连正常',
        say: '服务端 Secret 里只放了网站证书、漏掉了中间证书。lab 带着根证书连接，TCP 建连正常。',
      },
      {
        stage: 2,
        name: '2. Client hello 明文报出 SNI notes.example.com',
        short: '2. 明文 SNI: notes',
        say: 'lab 报出 notes.example.com，Traefik 准备拿出 notes-tls 里的证书。',
      },
      {
        stage: 3,
        name: '3. lab 拒绝：缺少第 1 张中间证书，链条断在半路（code 21）',
        short: '3. lab 拒绝：链条在中间断开',
        say: 'Traefik 只发了第 0 张网站证书，它的签发人是 Lab Intermediate CA，而 lab 本地只有 Lab Root CA，中间缺了一环。lab 报 curl (60) / code 21 断开，未发 HTTP。',
      },
    ],
  },
};

export const init = () => ({ mode: 'ok', step: 0 });

export function view(s) {
  const m = MODES[s.mode] ? s.mode : 'ok';
  const cfg = MODES[m];
  const idx = Math.max(0, Math.min(s.step, cfg.steps.length - 1));
  return {
    mode: m,
    sni: cfg.sni,
    host: cfg.host,
    stop: cfg.stop || null,
    step: idx,
    total: cfg.steps.length,
    done: idx === cfg.steps.length - 1,
    ...cfg.steps[idx],
  };
}

function pillW(text, z) {
  return Math.ceil([...text].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e00 ? z : z * 0.62), 0)) + 16;
}

export default function mount(host, ctx = {}) {
  css(
    'ingress-tls',
    '.fig-ingress-tls.is-narrow .fig-kit-seg{flex-wrap:wrap}.fig-ingress-tls.is-narrow .fig-kit-seg>div{flex-wrap:wrap;gap:4px}.fig-ingress-tls.is-narrow .fig-kit-seg button{margin-left:0;border-radius:3px}'
  );
  let s = init();
  const f = frame(host, 'ingress-tls', {
    label: 'HTTPS 一次请求在 lab、Traefik 与 notes Pod 三条生命线上的建连、握手、证书链核对与转发过程',
    render: draw,
    onSay: ctx.onSay,
  });

  f.seg('情形', Object.entries(MODES).map(([k, v]) => [k, v.label]), 'ok', (m) => {
    s.mode = m;
    s.step = 0;
    f.say(view(s).say);
    draw(true);
  });
  const bNext = f.btn('下一步', () => {
    const v = view(s);
    if (!v.done) {
      s.step++;
      f.say(view(s).say);
      draw(true);
    }
  });
  const bReset = f.btn('重来', () => {
    s.step = 0;
    f.say(view(s).say);
    draw();
  });

  function drawCertChain(N, xLeft, xRight, yTop, stopMode) {
    // 在 lab 与 Traefik 之间画出三级证书链：[0 网站] -> [1 中间 CA] -> [本地根 CA]
    const span = xRight - xLeft;
    const gap = N ? 10 : 28;
    const cw = Math.floor((span - gap * 2) / 3);
    const ch = N ? 44 : 46;
    const x0 = xLeft;
    const x1 = x0 + cw + gap;
    const x2 = x1 + cw + gap;

    const c0Bad = stopMode === 'mismatch';
    const c1Miss = stopMode === 'missing';
    const c2Bad = stopMode === 'unknown';

    const card = (x, title, sub, state) => {
      const stroke = state === 'bad' ? 'var(--bad)' : state === 'miss' ? 'var(--bad)' : 'var(--ok)';
      const fill = state === 'bad' ? 'var(--shoal-2)' : state === 'miss' ? 'var(--shoal)' : 'var(--sea)';
      const dash = state === 'miss' || state === 'bad' ? ' stroke-dasharray="4 3"' : '';
      const subCol = state === 'bad' || state === 'miss' ? 'var(--bad)' : 'var(--ink-2)';
      return (
        `<rect x="${x}" y="${yTop}" width="${cw}" height="${ch}" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="${state === 'ok' ? 1.3 : 1.8}"${dash}/>`
        + txt(x + cw / 2, yTop + 17, title, 's', { a: 'middle', f: state === 'ok' ? 'var(--ink)' : 'var(--bad)', w: 600, z: N ? 9.5 : 11 })
        + txt(x + cw / 2, yTop + 34, sub, 's', { a: 'middle', f: subCol, w: state === 'ok' ? 400 : 600, z: N ? 9 : 10.5 })
      );
    };

    const link = (ax1, ax2, broken) => {
      const my = yTop + ch / 2;
      if (broken) {
        const mx = (ax1 + ax2) / 2;
        return (
          `<line x1="${ax1}" y1="${my}" x2="${ax2}" y2="${my}" stroke="var(--bad)" stroke-width="1.5" stroke-dasharray="3 3"/>`
          + `<line x1="${mx - 4}" y1="${my - 4}" x2="${mx + 4}" y2="${my + 4}" stroke="var(--bad)" stroke-width="2"/>`
          + `<line x1="${mx + 4}" y1="${my - 4}" x2="${mx - 4}" y2="${my + 4}" stroke="var(--bad)" stroke-width="2"/>`
        );
      }
      return `<line x1="${ax1}" y1="${my}" x2="${ax2 - 4}" y2="${my}" stroke="var(--ok)" stroke-width="1.6" marker-end="${f.arrow('ok')}"/>`;
    };

    const s0 = N ? (c0Bad ? 'CN:notes≠shop' : 'notes') : (c0Bad ? 'CN=notes (≠ shop)' : 'CN=notes.example.com');
    const s1 = c1Miss ? (N ? '未发送' : '未随链发送') : (N ? 'Lab Mid' : 'Lab Intermediate CA');
    const s2 = c2Bad ? (N ? '未信任' : '本地未信任') : (N ? 'Root CA' : 'Lab Root CA');

    let o = `<rect x="${xLeft - 4}" y="${yTop - 4}" width="${span + 8}" height="${ch + 8}" rx="4" fill="var(--shoal)"/>`;
    o += card(x0, N ? '0 网站' : '0 网站证书', s0, c0Bad ? 'bad' : 'ok');
    o += link(x0 + cw + 1, x1 - 1, c1Miss);
    o += card(x1, c1Miss ? (N ? '1 缺失' : '1 中间证书缺失') : (N ? '1 中间' : '1 中间证书'), s1, c1Miss ? 'miss' : 'ok');
    o += link(x1 + cw + 1, x2 - 1, c1Miss || c2Bad);
    o += card(x2, N ? '本地根' : '本地根证书', s2, c2Bad ? 'bad' : 'ok');
    return o;
  }

  function draw(hot) {
    const N = !f.wide;
    const W = f.W;
    const v = view(s);
    bNext.set({ disabled: v.done, text: v.done ? '已是最后一步' : '下一步' });
    bReset.set({ disabled: v.step === 0 });

    const isStopped = Boolean(v.stop) && v.done;
    const titleCol = isStopped ? 'var(--bad)' : v.stage === 5 ? 'var(--ok)' : 'var(--route)';

    let o = txt(0, 20, N ? v.short : v.name, 'h', { f: titleCol, z: N ? 13 : 16 })
      + txt(W, 20, `${v.step + 1} / ${v.total}`, 's', { a: 'end' });

    // 图例：明文 vs 密文 vs 拦截
    const yLeg = 38;
    o += `<line x1="2" y1="${yLeg}" x2="22" y2="${yLeg}" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;
    o += txt(28, yLeg + 4, '明文', 's', { f: 'var(--ink-2)', z: N ? 10 : 11 });
    const xL2 = N ? 70 : 84;
    o += `<rect x="${xL2}" y="${yLeg - 6}" width="20" height="12" rx="2" fill="var(--route-wash)" stroke="var(--ok)" stroke-width="1.4"/>`;
    o += txt(xL2 + 26, yLeg + 4, 'TLS 密文', 's', { f: 'var(--ink-2)', z: N ? 10 : 11 });
    const xL3 = N ? 162 : 186;
    o += `<line x1="${xL3}" y1="${yLeg - 5}" x2="${xL3 + 10}" y2="${yLeg + 5}" stroke="var(--bad)" stroke-width="2"/>`;
    o += `<line x1="${xL3 + 10}" y1="${yLeg - 5}" x2="${xL3}" y2="${yLeg + 5}" stroke="var(--bad)" stroke-width="2"/>`;
    o += txt(xL3 + 16, yLeg + 4, '在此停止', 's', { f: 'var(--bad)', z: N ? 10 : 11 });

    // 三条竖向生命线：lab | Traefik | notes Pod
    const xL = N ? 34 : 92;
    const xT = N ? Math.round(W * 0.65) : Math.round(W * 0.58);
    const xP = N ? W - 34 : W - 92;
    const bwL = N ? 64 : 156;
    const bwT = N ? 82 : 186;
    const bwP = N ? 68 : 168;
    const yHead = 52;
    const hHead = 38;

    const headBox = (cx, bw, t1, t2) =>
      `<rect x="${cx - bw / 2}" y="${yHead}" width="${bw}" height="${hHead}" rx="3" fill="var(--sea)" stroke="var(--ink-2)"/>`
      + txt(cx, yHead + 15, t1, 'm', { a: 'middle', w: 600, z: N ? 11 : 12.5 })
      + txt(cx, yHead + 31, t2, 's', { a: 'middle', f: 'var(--ink-2)', z: N ? 9 : 10.5 });

    o += headBox(xL, bwL, 'lab', N ? '.2.14' : '192.0.2.14');
    o += headBox(xT, bwT, 'Traefik', N ? ':30443' : '192.0.2.11:30443');
    o += headBox(xP, bwP, N ? 'notes' : 'notes Pod', N ? '.73:8080' : '198.51.100.73:8080');

    // 五个阶段纵向位置
    const y1 = yHead + hHead + 22;   // 1. TCP 三次握手
    const y2 = y1 + 44;              // 2. Client hello (明文 SNI)
    const y3 = y2 + 48;              // 3. Server hello + 证书链 (含 46px 三卡)
    const y4 = y3 + 114;             // 4. 加密 HTTP 请求 (或 Traefik 404)
    const y5 = y4 + 78;              // 5. Traefik 解密后明文发给 notes Pod
    const bot = y5 + 68;

    // 生命线竖线
    [xL, xT, xP].forEach((x) => {
      o += `<line x1="${x}" y1="${yHead + hHead}" x2="${x}" y2="${bot}" stroke="var(--rule)" stroke-dasharray="3 4"/>`;
    });

    const midLT = (xL + xT) / 2;
    const midTP = (xT + xP) / 2;
    const pill = (cx, cy, text, col, bg, z = N ? 9.5 : 11) => {
      const pw = pillW(text, z);
      const ph = 20;
      return (
        `<rect x="${cx - pw / 2}" y="${cy - ph / 2}" width="${pw}" height="${ph}" rx="3" fill="${bg}" stroke="var(--${col})" stroke-width="1.3"/>`
        + txt(cx, cy + 4, text, 's', { a: 'middle', f: `var(--${col})`, w: 600, z })
      );
    };

    // 阶段 1：TCP 三次握手
    o += `<g${v.stage === 1 ? ' data-hot' : ''}>`;
    o += txt(midLT, y1 - 6, N ? 'TCP 三次握手 (0.4ms)' : 'TCP 三次握手：SYN / SYN-ACK / ACK（0.4 毫秒）', 's', {
      a: 'middle',
      f: v.stage === 1 ? 'var(--route)' : 'var(--ink-2)',
      w: v.stage === 1 ? 600 : 400,
      z: N ? 10 : 11.5,
    });
    o += `<line x1="${xL + 3}" y1="${y1 + 4}" x2="${xT - 5}" y2="${y1 + 4}" stroke="var(--route)" stroke-width="1.8" marker-end="${f.arrow('route')}"/>`;
    o += `<line x1="${xT - 3}" y1="${y1 + 14}" x2="${xL + 5}" y2="${y1 + 14}" stroke="var(--route)" stroke-width="1.5" stroke-dasharray="4 3" marker-end="${f.arrow('route')}"/>`;
    o += `</g>`;

    // 阶段 2：Client hello（明文 SNI）
    if (v.stage >= 2) {
      o += `<g${v.stage === 2 ? ' data-hot' : ''}>`;
      o += txt(midLT, y2 - 6, N ? `明文 SNI: ${v.sni}` : `Client hello · [明文] SNI = ${v.sni}`, 's', {
        a: 'middle',
        f: v.stage === 2 ? 'var(--route)' : 'var(--ink)',
        w: v.stage === 2 ? 600 : 500,
        z: N ? 9.5 : 11.5,
      });
      o += `<line x1="${xL + 3}" y1="${y2 + 6}" x2="${xT - 5}" y2="${y2 + 6}" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;
      o += `</g>`;
    } else {
      o += txt(midLT, y2 + 6, '2. Client hello（待发送）', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 10 : 11 });
    }

    // 阶段 3：Server hello + 证书链核对
    if (v.stage >= 3) {
      const certStop = v.stop === 'unknown' || v.stop === 'mismatch' || v.stop === 'missing';
      const cCol = certStop ? 'bad' : 'ok';
      const certHeader =
        v.stop === 'missing'
          ? (N ? '仅发第 0 张（漏中间证书）' : 'Server hello + 仅发第 0 张证书（缺少中间证书）')
          : v.stop === 'mismatch'
            ? (N ? '递出默认 notes 证书' : 'Server hello + 无 shop 证书，递出默认 notes 证书')
            : (N ? '发第 0+1 张证书 + 签名' : 'Server hello + 第 0 张、第 1 张证书 + CERT verify');
      o += `<g${v.stage === 3 ? ' data-hot' : ''}>`;
      o += txt(midLT, y3 - 6, certHeader, 's', { a: 'middle', f: `var(--${cCol})`, w: 600, z: N ? 9.5 : 11.5 });
      o += `<line x1="${xT - 3}" y1="${y3 + 5}" x2="${xL + 5}" y2="${y3 + 5}" stroke="var(--${cCol})" stroke-width="2" marker-end="${f.arrow(cCol)}"/>`;

      const chL = N ? 6 : xL + 16;
      const chR = N ? W - 6 : xT - 16;
      o += drawCertChain(N, chL, chR, y3 + 16, certStop ? v.stop : null);

      if (certStop) {
        const stopTxt =
          v.stop === 'unknown'
            ? (N ? 'lab 拒绝: 未知根 (curl 60)' : 'lab 在握手时拒绝：不认识签发者 (curl 60)，未发 HTTP')
            : v.stop === 'mismatch'
              ? (N ? 'lab 拒绝: 域名不符 (curl 60)' : 'lab 在握手时拒绝：证书域名不符 (curl 60)，未发 HTTP')
              : (N ? 'lab 拒绝: 链断开 (code 21)' : 'lab 在握手时拒绝：缺中间证书 (curl 60 / code 21)，未发 HTTP');
        o += `<circle cx="${xL}" cy="${y3 + 80}" r="6" fill="var(--bad)"/>`;
        o += txt(xL + 12, y3 + 84, stopTxt, 's', { f: 'var(--bad)', w: 600, z: N ? 9.5 : 11 });
      } else {
        o += txt(midLT, y3 + 82, N ? '证书链与域名通过（8.5ms）' : '签发链、域名、有效期全部核对通过（握手共约 8.5 毫秒）', 's', {
          a: 'middle',
          f: 'var(--ok)',
          w: 600,
          z: N ? 9.5 : 11,
        });
      }
      o += `</g>`;
    } else {
      o += txt(midLT, y3 + 30, '3. 证书链核对（待执行）', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 10 : 11 });
    }

    // 阶段 4：加密 HTTP 请求（或在 host404 时由 Traefik 拦截回 404）
    const certBlocked = v.stage >= 3 && (v.stop === 'unknown' || v.stop === 'mismatch' || v.stop === 'missing');
    if (v.stage >= 4) {
      const is404 = v.stop === 'host404';
      const boxW = N ? xT - xL - 18 : 340;
      const boxX = midLT - boxW / 2;
      o += `<g${v.stage === 4 ? ' data-hot' : ''}>`;
      // 密文信封：外层显示「密文」，内层显示 Host
      o += `<rect x="${boxX}" y="${y4 - 22}" width="${boxW}" height="32" rx="4" fill="var(--route-wash)" stroke="var(--${is404 ? 'route' : 'ok'})" stroke-width="1.5"/>`;
      o += txt(midLT, y4 - 10, N ? '密文外层（网线不可读）' : '外层：TLS 密文（网线上抓不到路径与正文）', 's', {
        a: 'middle',
        f: 'var(--ink-2)',
        z: N ? 9 : 10.5,
      });
      o += txt(midLT, y4 + 4, N ? `内: GET / Host:${v.host.replace('.example.com', '')}` : `内层明文：GET / HTTP/2 · Host: ${v.host}`, 's', {
        a: 'middle',
        f: is404 ? 'var(--bad)' : 'var(--ink)',
        w: 600,
        z: N ? 9.5 : 11,
      });
      o += `<line x1="${xL + 3}" y1="${y4 + 18}" x2="${xT - 5}" y2="${y4 + 18}" stroke="var(--${is404 ? 'route' : 'ok'})" stroke-width="2.2" marker-end="${f.arrow(is404 ? 'route' : 'ok')}"/>`;

      if (is404) {
        // Traefik 解密后查路由无 shop 规则，直接回 404
        o += `<circle cx="${xT}" cy="${y4 + 34}" r="6" fill="var(--bad)"/>`;
        o += `<line x1="${xT - 3}" y1="${y4 + 44}" x2="${xL + 5}" y2="${y4 + 44}" stroke="var(--bad)" stroke-width="2" marker-end="${f.arrow('bad')}"/>`;
        o += txt(midLT, y4 + 38, N ? 'Traefik 无 shop 规则 → 404' : 'Traefik 解密查 Ingress 无 shop 规则 → 密文回 404', 's', {
          a: 'middle',
          f: 'var(--bad)',
          w: 600,
          z: N ? 9.5 : 11,
        });
        o += txt(midTP, y4 + 38, N ? '未到 Pod' : '未转发到 notes Pod', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 9.5 : 11 });
      }
      o += `</g>`;
    } else if (certBlocked) {
      o += txt(midLT, y4 + 4, N ? '未进入 HTTP 阶段（访问日志为空）' : '握手已断开，HTTP 请求未发出（服务端访问日志为空）', 's', {
        a: 'middle',
        f: 'var(--ink-3)',
        z: N ? 9.5 : 11,
      });
    } else {
      o += txt(midLT, y4 + 4, '4. 加密 HTTP 请求（待发送）', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 10 : 11 });
    }

    // 阶段 5：Traefik 解密后明文转发给 notes Pod
    if (v.stage >= 5) {
      o += `<g data-hot>`;
      o += pill(xT, y5 - 18, N ? '解密终止' : '解密 · TLS 终止', 'ok', 'var(--sea)', N ? 9.5 : 10.5);
      // Traefik -> Pod 明文
      o += txt(midTP, y5 + 7, N ? '明文 GET /' : '[明文] GET / HTTP/1.1 · X-Forwarded-Proto: https', 's', {
        a: 'middle',
        f: 'var(--route)',
        w: 600,
        z: N ? 9.5 : 10.5,
      });
      o += `<line x1="${xT + 3}" y1="${y5 + 16}" x2="${xP - 5}" y2="${y5 + 16}" stroke="var(--route)" stroke-width="2" marker-end="${f.arrow('route')}"/>`;
      // Pod -> Traefik 明文 200
      o += `<line x1="${xP - 3}" y1="${y5 + 34}" x2="${xT + 5}" y2="${y5 + 34}" stroke="var(--ok)" stroke-width="1.8" marker-end="${f.arrow('ok')}"/>`;
      o += txt(midTP, y5 + 47, N ? '明文 200' : '明文 200 # 这里是 notes', 's', { a: 'middle', f: 'var(--ok)', w: 600, z: N ? 9.5 : 10.5 });
      // Traefik -> lab 密文 200
      o += `<line x1="${xT - 3}" y1="${y5 + 38}" x2="${xL + 5}" y2="${y5 + 38}" stroke="var(--ok)" stroke-width="2.2" marker-end="${f.arrow('ok')}"/>`;
      o += txt(midLT, y5 + 52, N ? '密文 200（首字节 10.4ms）' : '加密返回 200 # 这里是 notes（首字节共 10.4 毫秒）', 's', {
        a: 'middle',
        f: 'var(--ok)',
        w: 600,
        z: N ? 9.5 : 11,
      });
      o += `</g>`;
    } else if (certBlocked) {
      o += txt(midTP, y5 + 18, N ? '后端无流量' : '后端 notes Pod 未收到请求', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 9.5 : 11 });
    } else if (v.stop !== 'host404') {
      o += txt(midTP, y5 + 18, '5. 明文转发（待执行）', 's', { a: 'middle', f: 'var(--ink-3)', z: N ? 9.5 : 11 });
    }

    f.draw(o, bot + 10);
    if (hot) {
      const el = f.svg.querySelector('[data-hot]');
      if (el) f.anim(el, [{ opacity: 0.25 }, { opacity: 1 }], { duration: 360 });
    }
  }

  draw();
  f.say(view(s).say);
  return { update() {}, destroy: () => f.destroy() };
}
