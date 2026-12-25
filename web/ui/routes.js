// SPDX-License-Identifier: MIT
export const ROUTES = [
  {
    id: 'container',
    title: '自己搭一个容器',
    goal: '只有一个可执行文件，怎样给它单独的进程列表和根目录？',
    ids: [
      'ns-handles',
      'pid-proc',
      'mount-propagation',
      'overlay-copy',
      'root-switch',
      'oci-bundle',
      'runc-life',
    ],
  },
  {
    id: 'execution',
    title: '容器启动过程',
    goal: 'kubelet 发出了请求。在哪一步，节点上才有了业务进程？',
    ids: ['shim-task', 'image-snapshot', 'cri-sandbox', 'kubelet-sync', 'cri-timeout'],
  },
  {
    id: 'request',
    title: 'Pod 网络与 Service',
    goal: '两个 Pod 能互通，走 Service 却失败。你会到哪一层查？',
    ids: ['veth-pair', 'bridge-fdb', 'route-nat', 'cni-ipam', 'service-path', 'service-selector'],
  },
  {
    id: 'release',
    title: '调度与发布',
    goal: '新版本还没就绪，旧版本会继续接请求吗？',
    ids: ['pod-journey', 'controllers', 'scheduler', 'probes', 'rollout', 'pending-fit', 'rollout-stuck'],
  },
  {
    id: 'resources',
    title: 'CPU 和内存',
    goal: '节点还有空闲资源，容器为什么会变慢，甚至被终止？',
    ids: ['cpu-quota', 'memory-oom', 'page-cache', 'pids-limit', 'cpu-latency', 'oom-restart'],
  },
  {
    id: 'control',
    title: '控制面',
    goal: '连 kubectl 都开始超时了，还能从哪里看出集群的变化？',
    ids: ['api-admission', 'etcd-watch', 'dns-path', 'observe-slo', 'api-storm', 'priority-chain'],
  },
  {
    id: 'storage',
    title: '数据卷与磁盘',
    goal: 'PVC 已经绑定，Pod 为什么还在等？',
    ids: ['volume-mount', 'pvc-csi', 'node-pressure', 'pvc-pending', 'mount-fail', 'disk-pressure'],
  },
];
