// Kube Atlas 场景模型入口。
// 具名导出：mountModel(el, ctx)、serviceSnapshot(values, fixed)、validateModelValues(item, values)、modelKind(item)。
// 按条目稳定 ID 选择专用模型；其他条目按 topology 或 scene 使用通用图形，不套用无关的专用模型。
import { mountWith, validateWith, isPlainObject } from './models/core.js';
import service, { serviceSnapshot } from './models/service.js';
import pid from './models/pid.js';
import cpu from './models/cpu.js';
import overlay from './models/overlay.js';
import veth from './models/veth.js';
import bridge from './models/bridge.js';
import oci from './models/oci.js';
import runc from './models/runc.js';
import shimTask from './models/shim-task.js';
import imageSnapshot from './models/image-snapshot.js';
import criSandbox from './models/cri-sandbox.js';
import journey from './models/journey.js';
import controllers from './models/controllers.js';
import scheduler from './models/scheduler.js';
import probes from './models/probes.js';
import rollout from './models/rollout.js';
import watch from './models/etcd-watch.js';
import topology, { generic } from './models/topology.js';

export { serviceSnapshot };

const BY_ID = new Map();
for (const def of [
  pid,
  cpu,
  overlay,
  veth,
  bridge,
  oci,
  runc,
  shimTask,
  imageSnapshot,
  criSandbox,
  journey,
  controllers,
  scheduler,
  probes,
  rollout,
  watch,
  service,
]) {
  for (const id of def.ids) BY_ID.set(id, def);
}

function hasTopology(item) {
  const t = item && item.topology;
  return Boolean(
    t && typeof t === 'object' && Array.isArray(t.edges) && Array.isArray(item.nodes) && item.nodes.length > 1
  );
}

function resolve(item) {
  const id = item && typeof item.id === 'string' ? item.id : '';
  if (BY_ID.has(id)) return BY_ID.get(id);
  if (hasTopology(item)) return topology;
  return generic;
}

// 返回模型种类，便于界面与测试确认选择结果。
export function modelKind(item) {
  return resolve(item && typeof item === 'object' ? item : {}).kind;
}

// 导入前校验：空对象合法；非对象、未识别键、越界值或不属于该条目的参数均返回 false。
export function validateModelValues(item, values) {
  if (!isPlainObject(values)) return false;
  const it = item && typeof item === 'object' ? item : {};
  return validateWith(resolve(it), it, values);
}

// 同步渲染到 el，返回清理函数。ctx = {item, focus, phase, revealed, fixed, seen, values, onChange}
export function mountModel(el, ctx = {}) {
  if (!el || typeof el.replaceChildren !== 'function') throw new TypeError('mountModel 需要一个 DOM 元素');
  const item = ctx && ctx.item && typeof ctx.item === 'object' ? ctx.item : {};
  return mountWith(resolve(item), el, { ...ctx, item });
}
