// SPDX-License-Identifier: MIT
// containerd 1.7.29 的提前解包流程；L1 / L2 是层的教学代号。
import { h, opsOf, legend } from './core.js';
import { lessonDiagram, lessonFrameOf, lessonLegend } from './journey.js';

const OPS = [
  'platform:amd64',
  'platform:arm64',
  'cache:content',
  'cache:snapshots',
  'fault:platform',
  'fault:space',
  'fault:none',
  'select',
  'fetch',
  'unpack',
  'prepare',
  'write-a',
];
const accept = (op) => OPS.includes(op);
const MAX = 48;

export function imageSnapshotModel(p = {}) {
  let platform = 'amd64';
  let fault = 'none';
  let selected = false;
  let content = false;
  let committed = 0;
  let active = false;
  let written = false;
  let failed = false;
  let bad = -1;
  let error = '';
  let last = '索引包含 linux/amd64 与 linux/arm64；先选择节点对应的 manifest。';
  const history = [];
  for (const [i, op] of (p.ops || []).entries()) {
    error = '';
    failed = false;
    if (!accept(op)) {
      bad = i;
      error = '无法识别的镜像阶段操作。';
      break;
    }
    if (op.startsWith('platform:')) {
      const next = op.slice(9);
      if (selected || content) error = '平台和初始缓存需在选择 manifest 前设置；可回退或还原后对照。';
      else if (platform === next) error = '节点已使用这个平台。';
      else {
        platform = next;
        last = `节点切换为 linux/${platform}，后续选择该平台的 manifest。`;
      }
    } else if (op.startsWith('cache:')) {
      if (selected || content) error = '初始缓存已确定；请还原后比较另一组缓存条件。';
      else {
        content = true;
        committed = op === 'cache:snapshots' ? 2 : 0;
        last = `为 linux/${platform} 预置完整内容缓存，committed=${committed}，active=0。`;
      }
    } else if (op.startsWith('fault:')) {
      const next = op.slice(6);
      if (next === fault) error = '当前已是这个故障条件。';
      else if (next === 'platform' && selected) error = 'manifest 已选定；请还原后模拟平台缺项。';
      else {
        fault = next;
        last =
          next === 'none'
            ? '故障条件已解除，已有内容和快照保留；重新尝试失败阶段。'
            : next === 'space'
              ? '模拟 snapshotter 空间不足，内容缓存保持原状。'
              : `模拟索引缺少 linux/${platform}，已有 blob 也不能补出平台描述符。`;
      }
    } else if (op === 'select') {
      if (selected) error = 'manifest 已选定，可继续获取内容。';
      else if (fault === 'platform') {
        failed = true;
        last = `选择失败：no match for platform linux/${platform}；先核对 index 的平台描述符。`;
      } else {
        selected = true;
        last = `已按节点选择 linux/${platform} manifest；tag 本身不能说明根文件系统可用。`;
      }
    } else if (op === 'fetch') {
      if (!selected) error = '先选定平台 manifest。';
      else {
        const hit = content;
        content = true;
        last = hit
          ? '内容缓存命中：manifest、config 和 L1 / L2 均已齐备；快照状态不因此改变。'
          : '内容获取完成：manifest、config 和 L1 / L2 已齐备；尚未自动解包。';
      }
    } else if (op === 'unpack') {
      if (!selected || !content) error = '先选择 manifest 并获取完整内容。';
      else if (committed === 2) last = '两层 committed snapshot 已可复用；无需重新展开。';
      else if (fault === 'space') {
        failed = true;
        last = `展开 L${committed + 1} 失败：no space left on device；已提交的 ${committed} 层保留。检查 snapshotter 空间与 inode。`;
      } else {
        committed += 1;
        last = `L${committed}：Prepare → 应用层差异 → Commit；共 ${committed} / 2 层可复用。`;
      }
    } else if (op === 'prepare') {
      if (!selected || committed !== 2) error = '需要已选平台的两层 committed snapshot。';
      else if (active) error = 'A、B 的 active snapshot 已存在。';
      else if (fault === 'space') {
        failed = true;
        last = '准备可写快照失败：空间不足；父 committed snapshots 仍在。';
      } else {
        active = true;
        last = '从同一父链分别 Prepare active-A 和 active-B；两份根目录可写视图已准备。';
      }
    } else if (op === 'write-a') {
      if (!active) error = '先准备 A、B 的可写快照。';
      else if (written) error = 'A 已写入这个值；可回退后重做。';
      else {
        written = true;
        last = 'A 写入 /etc/demo=changed；B 仍读 original；父 committed 层保持只读。';
      }
    } else error = '无法识别的镜像阶段操作。';
    if (error) {
      bad = i;
      break;
    }
    history.push({ text: last, failed });
  }
  return {
    platform,
    fault,
    selected,
    content,
    committed,
    active,
    written,
    failed,
    bad,
    error,
    last,
    history,
    contentObjects: content ? 4 : 0,
    activeCount: active ? 2 : 0,
    a: active ? (written ? 'changed' : 'original') : '未准备',
    b: active ? 'original' : '未准备',
  };
}

export function imageSnapshotLessonFrame(index, item) {
  const r = (k, label, value, tone = 'blue') => ({ k, label, value, tone });
  return lessonFrameOf(index, item, 'image-snapshot', [
    {
      values: { ops: ['select'] },
      caption: '教学推演：聚焦平台选择；本步尚未核对层是否下载齐备或已解包。',
      readouts: [
        r('node', '节点架构', 'x86_64'),
        r('index', 'index 平台项', 'linux/amd64、linux/arm64'),
        r('manifest', '选中 descriptor', 'linux/amd64', 'green'),
      ],
    },
    {
      values: { ops: ['select'] },
      caption: '教学推演：对照 manifest 与 config 的字段含义，未据此判断全部层或快照的完成状态。',
      readouts: [
        r('config', 'manifest.config', '指向配置 blob'),
        r('layers', 'manifest.layers', '按应用顺序列出层'),
        r('diffids', 'rootfs.diff_ids', '未压缩层流摘要'),
      ],
    },
    {
      values: { ops: ['select', 'fetch'] },
      caption: '教学推演：选取「内容 complete、未 unpack」的分支；课文未给出层数和内容对象计数。',
      readouts: [
        r('content', 'manifest / config / layers', 'complete', 'green'),
        r('snapshot', '文件系统阶段', '未 unpack', 'amber'),
      ],
    },
    {
      values: { ops: ['select', 'fetch', 'fault:space', 'unpack'] },
      caption: '教学失败对照：内容已齐、展开空间不足；已提交层数未披露，仅表示目标父链不完整。',
      readouts: [
        r('content', '所需 blob', '已齐备', 'green'),
        r('unpack', '层应用错误', 'no space left on device', 'red'),
        r('snapshot', '目标快照链', 'committed 不完整；active 不可准备', 'amber'),
      ],
    },
    {
      values: { ops: ['select', 'fetch', 'unpack', 'unpack', 'prepare', 'write-a'] },
      caption:
        '独立的教学成功对照：A、B 使用同一只读父链和不同 active key；本步没有实测上一步失败后的修复过程。',
      readouts: [
        r('parent', '只读父链 / active key', '父链相同；A、B 的 key 不同'),
        r('a', 'A 的 /etc/demo', '已修改', 'amber'),
        r('b', 'B 的 /etc/demo', '仍为原内容', 'green'),
      ],
    },
  ]);
}

function draw(R, variant) {
  if (R.projected) return lessonDiagram(R, variant);
  const m = R.state;
  const k = R.kit(variant);
  const wide = variant === 'w';
  const kids = [];
  const boxes = wide
    ? [
        [12, 30, 180, 76],
        [230, 30, 180, 76],
        [448, 30, 180, 76],
      ]
    : [
        [8, 26, 294, 64],
        [8, 118, 294, 64],
        [8, 210, 294, 64],
      ];
  kids.push(
    k.box(...boxes[0], {
      title: '平台 manifest',
      sub: [`linux/${m.platform}`, m.selected ? '已选定' : m.fault === 'platform' ? '索引缺项' : '等待选择'],
      tone: m.selected ? 'blue' : m.fault === 'platform' ? 'red' : 'gray',
      key: 'manifest',
    })
  );
  kids.push(
    k.box(...boxes[1], {
      title: 'Content store',
      sub: [m.content ? '所需内容 4 / 4' : '所需内容 0 / 4', 'manifest / config / 2 层'],
      tone: m.content ? 'blue' : 'gray',
      key: 'content',
    })
  );
  kids.push(
    k.box(...boxes[2], {
      title: 'Committed 父链',
      sub: [`${m.committed} / 2 层`, m.fault === 'space' ? '空间不足' : '只读、可复用'],
      tone: m.fault === 'space' ? 'red' : m.committed === 2 ? 'green' : 'gray',
      key: 'committed',
    })
  );
  if (wide) {
    kids.push(
      k.arrow('M192 68H226', m.selected ? 'forward' : 'muted'),
      k.arrow('M410 68H444', m.fault === 'space' ? 'fail' : 'forward')
    );
    kids.push(
      k.box(674, 14, 174, 70, {
        title: 'active-A',
        sub: [`/etc/demo: ${m.a}`],
        tone: m.written ? 'amber' : m.active ? 'green' : 'gray',
        key: 'a',
      })
    );
    kids.push(
      k.box(674, 110, 174, 70, {
        title: 'active-B',
        sub: [`/etc/demo: ${m.b}`],
        tone: m.active ? 'green' : 'gray',
        key: 'b',
      })
    );
    kids.push(
      k.arrow('M628 68H648V49H670', m.active ? 'forward' : 'muted'),
      k.arrow('M648 68V145H670', m.active ? 'forward' : 'muted')
    );
    kids.push(k.text(12, 146, '获取字节 ≠ 解包完成 ≠ 可写根目录已准备', { cls: 'ka-model-t-zone' }));
    kids.push(
      k.text(12, 172, '层代号 L1 / L2 按顺序应用；两个实例共享同一只读父链。', { cls: 'ka-model-t-sub' })
    );
  } else {
    kids.push(
      k.arrow('M155 90V114', m.selected ? 'forward' : 'muted'),
      k.arrow('M155 182V206', m.fault === 'space' ? 'fail' : 'forward')
    );
    kids.push(
      k.box(8, 312, 138, 72, {
        title: 'active-A',
        sub: ['/etc/demo', m.a],
        tone: m.written ? 'amber' : m.active ? 'green' : 'gray',
        key: 'a',
      })
    );
    kids.push(
      k.box(164, 312, 138, 72, {
        title: 'active-B',
        sub: ['/etc/demo', m.b],
        tone: m.active ? 'green' : 'gray',
        key: 'b',
      })
    );
    kids.push(
      k.arrow('M155 274V290H77V308', m.active ? 'forward' : 'muted'),
      k.arrow('M155 290H233V308', m.active ? 'forward' : 'muted')
    );
  }
  return k.root(
    wide ? 860 : 310,
    wide ? 198 : 398,
    `linux/${m.platform}；manifest ${m.selected ? '已选' : '未选'}；内容 ${m.contentObjects}/4；committed ${m.committed}/2；active ${m.activeCount}；A ${m.a}，B ${m.b}。`,
    kids
  );
}

export default {
  kind: 'image-snapshot',
  ids: ['image-snapshot'],
  title: '让内容逐层成为根文件系统',
  previewLabels: ['平台 manifest', 'Content store', 'Committed 父链', 'active-A', 'active-B'],
  schema: () => ({ ops: opsOf(accept, MAX) }),
  defaults: () => ({ ops: [] }),
  lessonFrame: imageSnapshotLessonFrame,
  check: (_, v) => imageSnapshotModel(v).bad < 0,
  compute: imageSnapshotModel,
  op(op, p) {
    if (op === 'pop')
      return p.ops.length
        ? { params: { ops: p.ops.slice(0, -1) }, text: '已回退一步。' }
        : { error: '当前没有可回退的操作。' };
    if (!accept(op)) return null;
    if (p.ops.length >= MAX) return { error: '操作记录已达 48 步，请回退或还原。' };
    const params = { ops: [...p.ops, op] };
    const m = imageSnapshotModel(params);
    return m.bad < 0 ? { params, text: m.last } : { error: m.error };
  },
  render(R) {
    const m = R.state;
    const condition = (op, text, disabled = false) => R.act(op, text, { disabled });
    return {
      wide: draw(R, 'w'),
      narrow: draw(R, 'n'),
      legend: R.projected
        ? lessonLegend()
        : legend([
            { tone: 'blue', text: '描述符与内容' },
            { tone: 'green', text: '已准备的文件系统' },
            { tone: 'amber', text: 'A 的独立写入' },
            { line: 'fail', text: '展开或准备失败' },
          ]),
      controls: [
        h(
          'div',
          { class: 'ka-model-acts' },
          R.act('select', '选择平台'),
          R.act('fetch', '获取内容'),
          R.act('unpack', '应用下一层', { primary: true }),
          R.act('prepare', '准备 A / B 根目录'),
          R.act('write-a', 'A 写入文件'),
          R.act('pop', '回退一步', { disabled: !R.params.ops.length })
        ),
        h(
          'details',
          { class: 'ka-model-more' },
          h('summary', { text: '改变平台、初始缓存与失败条件' }),
          h(
            'div',
            { class: 'ka-model-acts' },
            condition(
              `platform:${m.platform === 'amd64' ? 'arm64' : 'amd64'}`,
              `节点改为 ${m.platform === 'amd64' ? 'arm64' : 'amd64'}`,
              m.selected || m.content
            ),
            condition('cache:content', '预置内容缓存', m.selected || m.content),
            condition('cache:snapshots', '预置内容与快照', m.selected || m.content),
            condition('fault:platform', '索引缺少当前平台', m.selected || m.fault === 'platform'),
            condition('fault:space', '展开空间不足', m.fault === 'space'),
            condition('fault:none', '恢复条件', m.fault === 'none')
          )
        ),
      ],
      readouts: [
        {
          k: 'content',
          label: '选中平台所需内容',
          value: `${m.contentObjects} / 4 个对象`,
          tone: m.content ? 'blue' : 'gray',
        },
        {
          k: 'snapshot',
          label: '父链 / 可写快照',
          value: `committed ${m.committed} / 2；active ${m.activeCount}`,
          tone: m.active ? 'green' : 'gray',
        },
        {
          k: 'file',
          label: '/etc/demo 对照',
          value: `A：${m.a}；B：${m.b}`,
          tone: m.written ? 'amber' : 'gray',
        },
        { k: 'last', label: '最近观察', value: m.last, tone: m.failed ? 'red' : 'blue' },
      ],
      extra: R.projected
        ? null
        : h(
            'details',
            { class: 'ka-model-more' },
            h('summary', { text: '如何核实与阶段记录' }),
            h('p', {
              text: '分别核对 index.platform、manifest/config/layers、images check 与指定 snapshotter 的快照，再读容器快照关联及 mountinfo。4 个对象仅计选中平台 manifest、config、两层，不含 index。',
            }),
            h(
              'ol',
              { class: 'ka-model-log' },
              m.history.map((x) => h('li', { text: x.text }))
            )
          ),
      boundary: R.projected
        ? '本课均为教学推演，课堂图只呈现当前步骤的对象和结果。层数、内容对象计数、active key 与文件值未作为实测提供；调整控件后采用两层、A/B 独立可写快照的可计算示例。'
        : '教学推演，依据 OCI image-spec 1.1.1 与 containerd 1.7.29。固定两层、提前解包的 snapshotter；每次应用一层，失败层的临时资源假定清理成功。A、B 无外部卷、各有可写快照。省略 GC、租约与惰性取数；根目录就绪仍需另行验证 create / start。',
    };
  },
};
