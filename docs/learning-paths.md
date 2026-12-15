# 学习路线

[课程地图](https://hplistartagain.github.io/kube-atlas/#/courses) 提供七条路线，串起 32 节课和 11 起演练。每一站都能直接开始。点题名读课文，点「动手试」或「接手排查」进入网页。想看实验时的原始输出，去[实测回放目录](curriculum/README.md#实测回放)。

## 如何使用

- 有具体的报错？从[症状表](#按症状速查全部-17-案)找相似的现场，或者直接试试[两个 Pod 都是 Ready，为什么首页还打不开？](curriculum/service-selector.md)。
- 想弄懂容器？从 [PID 是 1，进程列表却像在宿主机](curriculum/pid-proc.md) 开始。看看同一个进程在两处各叫什么，哪个位置的 `/proc` 能看见它。
- 想练排障？先写下两个可能的解释。下一条命令要出现什么结果，才能排除其中一个？把预测记在「记录」里，等修复后再回头读。

## 路线 1：自己搭一个容器

只有一个可执行文件，怎样给它单独的进程列表和根目录？从 `/proc` 里的进程号查起，再去 OverlayFS 的不同目录里找同一个文件。最后把程序装进 OCI Bundle，比较 `create` 和 `start` 之后的状态。

| 顺序 | 课文 | 互动练习 | 材料来源 |
| --- | --- | --- | --- |
| 1 | [先查两个进程共享哪些 Namespace](curriculum/ns-handles.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/ns-handles) | 笔记实测 |
| 2 | [PID 是 1，进程列表却像在宿主机](curriculum/pid-proc.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/pid-proc) | 现场实测 |
| 3 | [挂载隔离之后，还要查传播方向](curriculum/mount-propagation.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/mount-propagation) | 笔记实测 |
| 4 | [从 merged 改文件，upper 里留下了什么](curriculum/overlay-copy.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/overlay-copy) | 现场实测 |
| 5 | [换了根目录，程序靠什么运行？](curriculum/root-switch.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/root-switch) | 笔记实测 |
| 6 | [从一个程序装出 OCI Bundle](curriculum/oci-bundle.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/oci-bundle) | 现场实测 |
| 7 | [create 之后，程序启动了吗？](curriculum/runc-life.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/runc-life) | 现场实测 |

完成本路线后，试试综合实测 [把文件层、进程和私有网络接起来](https://hplistartagain.github.io/kube-atlas/#/labs/linux-container-stack/0)。把写入的文件变成 HTTP 响应的一部分，再让一侧桥端口停止转发。先预测容器和客户端各自会看到什么，再翻到课程书中的 [把文件层、进程和私有网络接起来](curriculum/observation-linux-container-stack.md) 核对。

若要逐项排查，可以对照 [进程成了 PID 1，/proc 变了吗](curriculum/observation-linux-pid-proc.md)、[改了 merged，lower 里还剩什么](curriculum/observation-linux-overlay-copy.md) 与 [进程退出以后，runc 还保留什么](curriculum/observation-linux-runc-life.md)，核对 `getpid()` 与挂载时点的 `procfs` 视图、层序与 copy-up/whiteout 落点，以及 `runc` 从 `created`、`running` 到 `stopped` 和回收的状态切换。Linux 实验包仅覆盖其中列出的观察步骤，未重跑信号转发或 `ENOMEM` 历史反例。

---

## 路线 2：容器启动过程

kubelet 发出了请求。在哪一步，节点上才有了业务进程？在节点上沿着 Pod UID 找到 sandbox、容器和 Task，再从 PID 查到它的父进程。

| 顺序 | 课文 | 互动练习 | 材料来源 |
| --- | --- | --- | --- |
| 1 | [沿 Task PID 找到父 shim](curriculum/shim-task.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/shim-task) | 现场实测 |
| 2 | [镜像下载完了，根目录在哪？](curriculum/image-snapshot.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/image-snapshot) | 教学推演 |
| 3 | [先有 sandbox，再启动业务容器](curriculum/cri-sandbox.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/cri-sandbox) | 现场实测 |
| 4 | [沿着 Pod UID 找到节点上的进程](curriculum/kubelet-sync.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/kubelet-sync) | 现场实测 |
| 5 | [刚报完创建超时，容器名又说被占了](curriculum/cri-timeout.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/cri-timeout) | 公开复盘 |

验证时结合 [从 Pod UID 追到节点进程与限额](curriculum/observation-k8s-cri-task-cgroup.md) 和 [版本命令分别问到了谁](curriculum/observation-linux-runtime-versions.md)，分别核对 Pod UID、CRI sandbox ID、业务容器 ID、Task PID、父 shim 与对应 cgroup 字段。`cri-timeout` 改编自上游讨论 `kubernetes/kubernetes#94085` 的超时重试时序，原讨论未披露慢调用根因，排障中同样须把未证实原因保留为未知。

---

## 路线 3：Pod 网络与 Service

两个 Pod 能互通，走 Service 却失败。你会到哪一层查？沿 veth、网桥和路由走一遍，再查 CNI 分配的地址。最后比较客户端直连 Pod 与访问 Service 的结果。

| 顺序 | 课文 | 互动练习 | 材料来源 |
| --- | --- | --- | --- |
| 1 | [沿一对 veth 查收发方向](curriculum/veth-pair.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/veth-pair) | 现场实测 |
| 2 | [第一次通信时，网桥知道多少？](curriculum/bridge-fdb.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/bridge-fdb) | 现场实测 |
| 3 | [后端回包了，客户端为什么还在等？](curriculum/route-nat.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/route-nat) | 教学推演 |
| 4 | [ADD 失败后，地址还占着吗？](curriculum/cni-ipam.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/cni-ipam) | 教学推演 |
| 5 | [沿 Service 查一次连接失败](curriculum/service-path.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/service-path) | 现场实测 |
| 6 | [两个 Pod 都是 Ready，为什么首页还打不开？](curriculum/service-selector.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/service-selector) | 教学推演 |

练习重点是在后端 8080 端口可直连的前提下，分别比较 `selector`、就绪探针与 `targetPort` 对 `EndpointSlice` 及端到端请求的影响，对照 [关闭桥端口后，再发同一个 ping](curriculum/observation-linux-veth-bridge.md)、[两个 Pod 都 Ready，再看 Service 选中了谁](curriculum/observation-k8s-service-selector.md)、[端点 Ready，还要对照目标端口](curriculum/observation-k8s-service-targetport.md) 与 [不 Ready 的 Pod，直连还能回包吗](curriculum/observation-k8s-readiness.md)。`service-selector` 正文为教学推演，对应单变量实测单独收在实验回放中。

---

## 路线 4：调度与发布

新版本还没就绪，旧版本会继续接请求吗？先看哪个 ReplicaSet 还在接请求，再对照 Deployment 期望的版本和控制器已经处理的版本。

| 顺序 | 课文 | 互动练习 | 材料来源 |
| --- | --- | --- | --- |
| 1 | [apply 成功后，Pod 还在等谁？](curriculum/pod-journey.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/pod-journey) | 教学推演 |
| 2 | [ReplicaSet 怎样处理副本变化](curriculum/controllers.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/controllers) | 教学推演 |
| 3 | [给 Pod 换一个选节点条件](curriculum/scheduler.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/scheduler) | 现场实测 |
| 4 | [一个 ready 文件，三处状态](curriculum/probes.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/probes) | 现场实测 |
| 5 | [发布进度和业务响应，分别看](curriculum/rollout.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/rollout) | 教学推演 |
| 6 | [内存还空着一大半，扩出来的副本却排不上](curriculum/pending-fit.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/pending-fit) | 教学推演 |
| 7 | [发布等了 18 分钟，线上还是旧版本](curriculum/rollout-stuck.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/rollout-stuck) | 教学推演 |

核对时同时检查 `ownerReferences`、Deployment conditions、新旧 ReplicaSet 副本数与真实请求，区分「旧副本仍在回包」与「本次变更已完成」。可对照 [Pending 时，先确认 Pod 绑定了吗](curriculum/observation-k8s-pending-selector.md) 和 [请求成功了，最新发布完成了吗](curriculum/observation-k8s-rollout-stall.md)。其中 `k8s-rollout-stall` 是单节点单副本、仅改动 readiness 探针引用路径的独立实测样本，独立于 `rollout` 课步骤与 `rollout-stuck` 模拟演练，不涉及新镜像发布。

---

## 路线 5：CPU 和内存

节点还有空闲资源，容器为什么会变慢，甚至被终止？看到退出码 137，你还要查到哪条记录才能说进程遇到了 OOM？

| 顺序 | 课文 | 互动练习 | 材料来源 |
| --- | --- | --- | --- |
| 1 | [机器有空闲 CPU，任务却在等配额](curriculum/cpu-quota.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/cpu-quota) | 现场实测 |
| 2 | [进程以 137 结束，从哪里查原因](curriculum/memory-oom.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/memory-oom) | 现场实测 |
| 3 | [文件写了 80 MiB，内存只限 50 MiB](curriculum/page-cache.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/page-cache) | 现场实测 |
| 4 | [一个进程，占了几个任务名额](curriculum/pids-limit.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/pids-limit) | 现场实测 |
| 5 | [CPU 只用了三成，p99 为什么快到 2 秒？](curriculum/cpu-latency.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/cpu-latency) | 公开复盘 |
| 6 | [内存没到上限，图片 worker 却隔一阵就重启](curriculum/oom-restart.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/oom-restart) | 教学推演 |

可对照 [同样计算 2 秒，CPU 时间去了哪里](curriculum/observation-linux-cpu-quota.md)、[只有一个进程，pids.current 在数什么](curriculum/observation-linux-pids-count.md) 与 [同样 8 MiB，anon 和 file 怎么记账](curriculum/observation-linux-memory-kinds.md)，将周期配额、节流统计、`anon` / `file` / `shmem`、OOM 事件和线程数分开核实。Linux 资源补充样本未触发 OOM 或任务耗尽；课文中的 cgroup v1 历史样本与本次 cgroup v2 实测须按各自版本环境分别解读。

---

## 路线 6：控制面

连 kubectl 都开始超时了，还能从哪里看出集群的变化？从一条已建立的业务连接、一次新的 DNS 查询和一次 API 调用分别取证，判断谁先受到影响。

| 顺序 | 课文 | 互动练习 | 材料来源 |
| --- | --- | --- | --- |
| 1 | [换个身份创建 Pod](curriculum/api-admission.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/api-admission) | 教学推演 |
| 2 | [WATCH 断了，旧版本还能接着用吗？](curriculum/etcd-watch.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/etcd-watch) | 教学推演 |
| 3 | [查一次 DNS，先从 resolv.conf 看起](curriculum/dns-path.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/dns-path) | 教学推演 |
| 4 | [把错误预算和尾延迟算一遍](curriculum/observe-slo.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/observe-slo) | 教学推演 |
| 5 | [多个服务同时报错，值班的 kubectl 也开始超时](curriculum/api-storm.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/api-storm) | 公开复盘 |
| 6 | [新租户刚上线，生产写入就开始大面积 503](curriculum/priority-chain.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/priority-chain) | 公开复盘 |

重点观察重试风暴或默认 `PriorityClass` 抢占如何把局部变更放大为全集群故障，并优先选择能缩小扩散面的止损动作。两起值班演练均依据公开事故复盘机制改编，对象规模与日志输出为教学模拟。

---

## 路线 7：数据卷与磁盘

PVC 已经绑定，Pod 为什么还在等？从绑定记录一路查到容器里的 `/data`。如果容器还没读到文件，哪一步还没完成？

| 顺序 | 课文 | 互动练习 | 材料来源 |
| --- | --- | --- | --- |
| 1 | [容器换了，文件该到哪里找？](curriculum/volume-mount.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/volume-mount) | 教学推演 |
| 2 | [从 PVC 追到容器里的 /data](curriculum/pvc-csi.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/pvc-csi) | 教学推演 |
| 3 | [节点有压力，先读条件和时间](curriculum/node-pressure.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/node-pressure) | 教学推演 |
| 4 | [卷已经绑好了，报表缓存还是排不上节点](curriculum/pvc-pending.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/pvc-pending) | 教学推演 |
| 5 | [wiki 升级了 22 分钟，新 Pod 还没建起来](curriculum/mount-fail.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/mount-fail) | 教学推演 |
| 6 | [DiskPressure 在三台渲染节点之间来回跳](curriculum/disk-pressure.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/disk-pressure) | 教学推演 |

排障时逐段核对 PVC/PV 绑定状态、StorageClass 拓扑、VolumeAttachment、节点事件与实际读写内容，在执行清理或重建前明确数据保留边界。

---

## 按症状速查全部 17 案与其余专题

下面列出全部案例，以及七条路线之外的 8 节专题课。

### 按症状速查全部 17 案

| 现场症状 | 课文 | 互动练习 |
| --- | --- | --- |
| 请求不通或偶发超时 | [两个 Pod 都是 Ready，为什么首页还打不开？](curriculum/service-selector.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/service-selector) |
| 请求不通或偶发超时 | [偶尔有请求正好多等 5 秒](curriculum/dns-delay.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/dns-delay) |
| 请求不通或偶发超时 | [redis 好好的，加购物车却一直报 500](curriculum/policy-deny.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/policy-deny) |
| 请求不通或偶发超时 | [清晨一批节点接连失联，新补的节点却没事](curriculum/missing-rule.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/missing-rule) |
| 新 Pod 起不来 | [内存还空着一大半，扩出来的副本却排不上](curriculum/pending-fit.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/pending-fit) |
| 新 Pod 起不来 | [同一个镜像标签，为什么只有一半副本拉得下来？](curriculum/pull-fail.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/pull-fail) |
| 新 Pod 起不来 | [刚报完创建超时，容器名又说被占了](curriculum/cri-timeout.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/cri-timeout) |
| 新 Pod 起不来 | [扩容后，只有 node-b 上的新 Pod 一直起不来](curriculum/cni-fail.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/cni-fail) |
| 反复重启或响应变慢 | [CPU 只用了三成，p99 为什么快到 2 秒？](curriculum/cpu-latency.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/cpu-latency) |
| 反复重启或响应变慢 | [内存没到上限，图片 worker 却隔一阵就重启](curriculum/oom-restart.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/oom-restart) |
| 反复重启或响应变慢 | [发布 3.8.0 后，订单服务一直在重启](curriculum/probe-loop.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/probe-loop) |
| 发布或存储卡住 | [发布等了 18 分钟，线上还是旧版本](curriculum/rollout-stuck.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/rollout-stuck) |
| 发布或存储卡住 | [卷已经绑好了，报表缓存还是排不上节点](curriculum/pvc-pending.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/pvc-pending) |
| 发布或存储卡住 | [wiki 升级了 22 分钟，新 Pod 还没建起来](curriculum/mount-fail.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/mount-fail) |
| 发布或存储卡住 | [DiskPressure 在三台渲染节点之间来回跳](curriculum/disk-pressure.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/disk-pressure) |
| 多个服务同时失败 | [多个服务同时报错，值班的 kubectl 也开始超时](curriculum/api-storm.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/api-storm) |
| 多个服务同时失败 | [新租户刚上线，生产写入就开始大面积 503](curriculum/priority-chain.md) | [接手排查](https://hplistartagain.github.io/kube-atlas/#/case/priority-chain) |

### 其余 8 节专题原理课

| 课文 | 互动练习 |
| --- | --- |
| [TERM 发出之后，进程为什么还在？](curriculum/signals.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/signals) |
| [能力集和 Seccomp，分别怎样核对？](curriculum/capabilities.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/capabilities) |
| [小包能过，大请求卡在哪？](curriculum/vxlan-mtu.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/vxlan-mtu) |
| [HTTPS 没通，先把入口分段看](curriculum/ingress-tls.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/ingress-tls) |
| [给 client 加一条出站策略](curriculum/network-policy.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/network-policy) |
| [HPA 在算什么，PDB 又在等什么](curriculum/hpa-pdb.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/hpa-pdb) |
| [维护前，逐项查版本、健康和预算](curriculum/cluster-ops.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/cluster-ops) |
| [管理界面的状态，去下游再核对](curriculum/management-plane.md) | [动手试](https://hplistartagain.github.io/kube-atlas/#/learn/management-plane) |

完整清单见 [课程书目录](curriculum/README.md) 与 [课程与实测覆盖表](curriculum/coverage.md)，网页操作与实验包运行细则见 [使用与运维指南](guide.md)。
