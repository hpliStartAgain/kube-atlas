// SPDX-License-Identifier: MIT
// The way back in from a fault: symptom first, then the lessons and cases that explain it.
export const ROUTES = [
  {
    id: 'container',
    title: '进程和文件不对劲',
    goal: '进程列表、文件或根目录，和你以为的不一样。',
    ids: ['process-birth', 'files-mounts', 'ns-handles', 'pid-proc', 'signals', 'mount-propagation', 'root-switch', 'overlay-copy'],
  },
  {
    id: 'execution',
    title: '容器建不起来',
    goal: '请求发到了节点上，业务进程却一直没有出现。',
    ids: ['kubelet-sync', 'cri-sandbox', 'cni-ipam', 'image-snapshot', 'shim-task', 'runc-life', 'cri-timeout', 'cni-fail', 'pull-fail'],
  },
  {
    id: 'request',
    title: '请求不通，偶尔超时',
    goal: '直连 Pod 是好的，换成服务名就失败，或者时好时坏。',
    ids: ['service-selector', 'service-path', 'dns-path', 'dns-delay', 'network-policy', 'policy-deny', 'route-nat', 'netfilter-conntrack', 'missing-rule'],
  },
  {
    id: 'release',
    title: '副本排不上，发布走不完',
    goal: 'Pod 一直等着，新版本卡在半路。',
    ids: ['workload-basics', 'scheduler', 'scheduling-policy', 'probes', 'rollout', 'pending-fit', 'probe-loop', 'rollout-stuck'],
  },
  {
    id: 'resources',
    title: '变慢，或突然被杀',
    goal: '节点还有空闲，容器却慢下来，甚至重启了。',
    ids: ['cgroup-tree', 'cpu-quota', 'memory-oom', 'page-cache', 'pids-limit', 'pod-qos', 'cpu-latency', 'oom-restart'],
  },
  {
    id: 'control',
    title: '很多服务一起出错',
    goal: '连 kubectl 都开始超时，几个团队同时来问。',
    ids: ['api-admission', 'etcd-storage', 'etcd-watch', 'controllers', 'control-plane-ha', 'observe-slo', 'api-storm', 'priority-chain'],
  },
  {
    id: 'storage',
    title: '卷挂不上，磁盘写满',
    goal: 'PVC 已经绑定，Pod 还在等；或者节点开始往外赶人。',
    ids: ['stateful-identity', 'pvc-pending', 'pvc-csi', 'mount-fail', 'volume-mount', 'node-pressure', 'disk-pressure'],
  },
];
// Lessons still being written stay out until their text is there.
export const readableRoutes = (ctx) => ROUTES.map((r) => ({ ...r, ids: r.ids.filter((id) => ctx.catalog.has(id)) }));
