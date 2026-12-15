// SPDX-License-Identifier: MIT
import { el } from './dom.js';

// These labels describe the saved observation; the archive keeps its original kind.
export function observationLabel(kind) {
  return (
    {
      '处置前证据': '故障时的检查',
      '处置后复验': '修复后的复查',
      '处置反馈': '修复反馈',
      '课堂回放': '实验记录',
      '教学对照': '条件推演',
      '教学对照 · 不计证据': '条件推演 · 不计进度',
    }[kind] ?? kind
  );
}
const errors = {
  '先返回练习，再记录课堂操作或调查结果。': '先回到实验或排查，再运行操作。',
  '本次记录已达事件上限，请导出后重练。': '这次练习的操作次数已满。先导出 JSON，再开始新练习。',
  '尝试字段不完整或包含未知字段。': '这次练习的字段不完整，或含有本版不认识的字段。',
  '条目或课文修订不兼容；原档保留。': '这份记录使用了不同的课程修订，暂时无法恢复。',
  '尝试时间或笔记不合法。': '记录中的时间或笔记格式不正确。',
  '事件参数字段不合法。': '记录中的操作参数不完整，或含有未知字段。',
  '选项超出范围。': '这个选项不在当前题目中。',
  '事件序号或时间不连续。': '操作顺序或时间不正确，无法恢复这份记录。',
  '事件参数必须为对象。': '记录中的操作参数格式不正确。',
  '未知阅读位置。': '这个阅读位置不存在。',
  '步骤越界。': '这一步不在当前课程中。',
  '预测不存在。': '这一步没有预测题。',
  '先还原课堂再作答。': '先回到实验，再回答预测题。',
  '课堂操作无效。': '当前无法运行这一步，请先回到实验。',
  '先完成前面的操作。': '先运行前面的步骤，再继续这一步。',
  '先给出预测，再观察结果。': '先选一个预测，再运行这一步。',
  '先完成步骤和预测。': '先完成所有步骤和预测，再回答课后题。',
  '检查项不存在。': '这个检查项不在当前演练中。',
  '先还原调查现场再取证。': '先回到排查，再运行检查。',
  '先还原调查现场。': '先回到排查，再判断或修复。',
  '未知演练阶段。': '这个排查阶段不存在。',
  '提示目标不存在。': '这个检查项的提示暂时不可用。',
  '读图位置无效。': '这个图中位置暂时不可用。',
  '条件对照尚未开放。': '先补齐关键检查，再试改条件。',
  '对照条件越界。': '这组条件不在当前对照中。',
  '本条目使用条件对照。': '请从「试改条件」进入这项对照。',
  '模型输入不合法。': '这个条件值无法用于当前模型。',
  '对照观察无效。': '当前无法运行这项推演，请先核对所选检查。',
  '档案超出 2 MiB 上限。': '文件超过 2 MiB，未导入。',
  '文件不是有效 JSON；现有记录保持原状。': '文件不是有效的 JSON。本机记录没有改动。',
  '档案格式或版本不兼容；现有记录保持原状。': '文件格式或版本与本站不兼容。本机记录没有改动。',
  '档案结构或尝试数量超限。': '文件结构不正确，或练习次数超过 300。',
  '档案导航位置无效。': '文件里的页面地址无效。',
  '档案含未知课程或案例。': '文件含有本站没有的课程或演练。',
  '档案含重复尝试 ID。': '文件中有重复的练习编号。',
  '档案总事件数超过 20000。': '文件中的操作总数超过 20000，未导入。',
  '当前尝试指向无效记录。': '文件指定的当前练习不存在。',
  '相同尝试 ID 内容冲突；请选择整体替换，或先分别导出备份。':
    '同一次练习在文件和本机有不同内容，无法合并。先备份两份记录，再决定是否替换。',
};
export function displayError(error) {
  const message = String(error?.message ?? error);
  if (message.startsWith('未知事件类型：')) return `文件含有本版不认识的操作：${message.slice(7)}`;
  return errors[message] ?? message;
}

// Keep the original text intact. Only recognizable identifiers receive a code node.
export function technicalText(value) {
  const text = String(value);
  const pattern =
    /`[^`\n]+`|\b(?:struct\s+pid|[A-Za-z_]\w*\([^()\n]*\)|[A-Za-z_]\w*\[\]|[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+|NSpid|PID|procfs|cgroup|CLONE_[A-Z_]+)|\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.*:-]+)*/g;
  const parts = [];
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(start, match.index));
    parts.push(el('code', { class: 'inline-code' }, match[0]));
    start = match.index + match[0].length;
  }
  parts.push(text.slice(start));
  return parts;
}
export function readingProse(value, attrs = {}) {
  return el(
    'div',
    { class: 'prose', ...attrs },
    String(value)
      .split(/\n\s*\n/)
      .map((p) => el('p', {}, technicalText(p)))
  );
}
export function probeHint(item, probe) {
  return String(probe.interpret ?? '');
}
