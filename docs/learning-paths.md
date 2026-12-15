# 学习路线

本页用 7 条能力路线串联 Kube Atlas 的 40 节原理实验与 17 起值班演练，帮助准备承担 Kubernetes 值班工作的读者把 Linux 容器底层、运行时、控制面与故障定位连成整体。路线顺序仅表示推荐学习路径，不是数据流向，也不设解锁门槛，全部条目均可直接进入。

## 如何使用

- **按现场现象应急切入**：直接从文末「按症状速查全部 17 案」或网页「值班演练」筛选症状进入现场。
- **快速体验完整流程**：先做默认入口演练 [两个副本都 Running，首页却连不上](curriculum/service-selector.md)（值班演练第 6 案），或从目录第 2 课 [已经是 PID 1，ps 为什么还能看见别人？](curriculum/pid-proc.md) 开始体验先预测、后操作、再迁移检验的节奏。
- **系统建立知识网络**：沿下方 7 条路线逐条推进，每条都从底层原理走到排障案例与可核对的验证动作。

建议练习时先在「本次笔记」写下两个候选解释及各自预期输出，优先采集能区分二者的证据；读完「原理与讲解」后思考换一个内核或 Kubernetes 版本原结论是否依然成立；处置完成后用修复前相同的检查动作复验业务请求，并在「学习记录」的「需要复习」视图中定期复盘曾出现的误判或错题。

下表同时列出 GitHub Markdown 课文链接与网页路由。将网页路由拼在在线入口 `https://hplistartagain.github.io/kube-atlas/` 或本地 `http://127.0.0.1:8000/` 之后即可打开对应互动页面。各条目关联的全部实测回放与当前数量分布，统一以 [实测回放目录](curriculum/README.md#实测回放) 与 [课程与实测覆盖表](curriculum/coverage.md) 为准。

---

## 路线 1：从进程到容器

这条路线聚焦 Linux 内核视角与最小容器构造，帮助读者区分哪些进程列表由命名空间决定、哪些文件来自 rootfs 与 OverlayFS 分层，以及 OCI 容器的创建与启动为何分为两步。

| 顺序 | 条目（Markdown 课文） | 网页路由 | 来源类型 |
| --- | --- | --- | --- |
| 1 | [两个进程究竟共享什么？](curriculum/ns-handles.md) | `#/learn/ns-handles` | 笔记实测 |
| 2 | [已经是 PID 1，ps 为什么还能看见别人？](curriculum/pid-proc.md) | `#/learn/pid-proc` | 现场实测 |
| 3 | [新挂载会在哪些空间出现？](curriculum/mount-propagation.md) | `#/learn/mount-propagation` | 笔记实测 |
| 4 | [改写与删除最终落在哪一层？](curriculum/overlay-copy.md) | `#/learn/overlay-copy` | 现场实测 |
| 5 | [换了根目录，内核也会变吗？](curriculum/root-switch.md) | `#/learn/root-switch` | 笔记实测 |
| 6 | [怎样组装一个 OCI Bundle？](curriculum/oci-bundle.md) | `#/learn/oci-bundle` | 现场实测 |
| 7 | [runc create 和 start 各做了什么？](curriculum/runc-life.md) | `#/learn/runc-life` | 现场实测 |

完成本路线后，试试[综合实验](https://hplistartagain.github.io/kube-atlas/#/labs/linux-container-stack/0)。把写入的文件变成 HTTP 响应的一部分，再让一侧桥端口停止转发。先预测容器和客户端各自会看到什么，再翻到[实测过程](curriculum/observation-linux-container-stack.md)核对。

若要逐项排查，可以对照 [PID 1 与 procfs 的两个视图](curriculum/observation-linux-pid-proc.md)、[OverlayFS 层序、复制写与删除](curriculum/observation-linux-overlay-copy.md) 与 [独立 OCI bundle 的 runc 生命周期](curriculum/observation-linux-runc-life.md)，核对 `getpid()` 与挂载时点的 `procfs` 视图、层序与 copy-up/whiteout 落点，以及 `runc` 从 `created`、`running` 到 `stopped` 和回收的状态切换。Linux 实验包仅覆盖其中列出的观察步骤，未重跑信号转发或 `ENOMEM` 历史反例。

---

## 路线 2：找到节点上真实执行的对象

这条路线把 Pod 抽象落回宿主机进程，梳理镜像快照、CRI sandbox、containerd Task 与 kubelet 同步循环，并演练客户端超时之后如何继续取证。

| 顺序 | 条目（Markdown 课文） | 网页路由 | 来源类型 |
| --- | --- | --- | --- |
| 1 | [containerd 的 shim 在等谁退出？](curriculum/shim-task.md) | `#/learn/shim-task` | 现场实测 |
| 2 | [镜像层如何变成可挂载的快照？](curriculum/image-snapshot.md) | `#/learn/image-snapshot` | 教学推演 |
| 3 | [CRI 如何为 Pod 建立 sandbox？](curriculum/cri-sandbox.md) | `#/learn/cri-sandbox` | 现场实测 |
| 4 | [kubelet 调谐](curriculum/kubelet-sync.md) | `#/learn/kubelet-sync` | 现场实测 |
| 5 | [超时之后，名字已被占用](curriculum/cri-timeout.md) | `#/case/cri-timeout` | 公开复盘 |

验证时结合 [Pod、sandbox、task 与 cgroup 怎样对应](curriculum/observation-k8s-cri-task-cgroup.md) 和 [运行时的 client/server 版本对照](curriculum/observation-linux-runtime-versions.md)，分别核对 Pod UID、CRI sandbox ID、业务容器 ID、Task PID、父 shim 与对应 cgroup 字段。`cri-timeout` 改编自上游讨论 `kubernetes/kubernetes#94085` 的超时重试时序，原讨论未披露慢调用根因，排障中同样须把未证实原因保留为未知。

---

## 路线 3：从网卡到请求

这条路线沿二层网桥、三层路由与 NAT、CNI 地址分配走到 Kubernetes Service，把控制面配置与真实数据转发拆开排查。

| 顺序 | 条目（Markdown 课文） | 网页路由 | 来源类型 |
| --- | --- | --- | --- |
| 1 | [veth 发出去的帧，谁会收到？](curriculum/veth-pair.md) | `#/learn/veth-pair` | 现场实测 |
| 2 | [网桥还没有 FDB 表项，第一帧怎么走？](curriculum/bridge-fdb.md) | `#/learn/bridge-fdb` | 现场实测 |
| 3 | [DNAT 之后，回包去了哪里？](curriculum/route-nat.md) | `#/learn/route-nat` | 教学推演 |
| 4 | [CNI 创建失败，IP 地址会归还吗？](curriculum/cni-ipam.md) | `#/learn/cni-ipam` | 教学推演 |
| 5 | [Service 请求路径](curriculum/service-path.md) | `#/learn/service-path` | 现场实测 |
| 6 | [两个副本都 Running，首页却连不上](curriculum/service-selector.md) | `#/case/service-selector` | 教学推演 |

练习重点是在后端 8080 端口可直连的前提下，分别比较 `selector`、就绪探针与 `targetPort` 对 `EndpointSlice` 及端到端请求的影响，对照 [沿 veth 与网桥定位一次通信中断](curriculum/observation-linux-veth-bridge.md)、[Service 选择条件改变时，端点和请求如何变化](curriculum/observation-k8s-service-selector.md)、[两个 Ready 端点为何仍无法提供请求](curriculum/observation-k8s-service-targetport.md) 与 [就绪数变化会重启容器吗](curriculum/observation-k8s-readiness.md)。`service-selector` 正文为教学推演，对应单变量实测单独收在实验回放中。

---

## 路线 4：发布与调度

这条路线区分期望配置（`spec`）、控制器已观测代次（`observedGeneration`）、就绪副本与实际业务请求，解决「服务看似在线但发布停住」或「新副本排不上节点」的问题。

| 顺序 | 条目（Markdown 课文） | 网页路由 | 来源类型 |
| --- | --- | --- | --- |
| 1 | [Pod 创建之旅](curriculum/pod-journey.md) | `#/learn/pod-journey` | 教学推演 |
| 2 | [控制器调谐](curriculum/controllers.md) | `#/learn/controllers` | 教学推演 |
| 3 | [调度与绑定](curriculum/scheduler.md) | `#/learn/scheduler` | 现场实测 |
| 4 | [三种探针](curriculum/probes.md) | `#/learn/probes` | 现场实测 |
| 5 | [滚动发布](curriculum/rollout.md) | `#/learn/rollout` | 教学推演 |
| 6 | [监控显示内存充足，新副本却排不上](curriculum/pending-fit.md) | `#/case/pending-fit` | 教学推演 |
| 7 | [发布卡在第一个新副本](curriculum/rollout-stuck.md) | `#/case/rollout-stuck` | 教学推演 |

核对时同时检查 `ownerReferences`、Deployment conditions、新旧 ReplicaSet 副本数与真实请求，区分「旧副本仍在回包」与「本次变更已完成」。可对照 [没有节点能匹配的 Pod 如何恢复](curriculum/observation-k8s-pending-selector.md) 和 [服务仍回包，滚动发布却停住了](curriculum/observation-k8s-rollout-stall.md)。其中 `k8s-rollout-stall` 是单节点单副本、仅改动 readiness 探针引用路径的独立实测样本，独立于 `rollout` 课步骤与 `rollout-stuck` 模拟案例，不涉及新镜像发布。

---

## 路线 5：资源与故障定位

这条路线针对 CPU 节流、退出码 137、页缓存记账与线程上限，训练读者用精确指标和一条能推翻首要假设的反证限定结论。

| 顺序 | 条目（Markdown 课文） | 网页路由 | 来源类型 |
| --- | --- | --- | --- |
| 1 | [空闲机器为什么也会 CPU 节流？](curriculum/cpu-quota.md) | `#/learn/cpu-quota` | 现场实测 |
| 2 | [137 能证明内存 OOM 吗？](curriculum/memory-oom.md) | `#/learn/memory-oom` | 现场实测 |
| 3 | [50 MiB 上限为什么能写完 80 MiB？](curriculum/page-cache.md) | `#/learn/page-cache` | 现场实测 |
| 4 | [只有一个进程，为什么还创建不了线程？](curriculum/pids-limit.md) | `#/learn/pids-limit` | 现场实测 |
| 5 | [CPU 用量不高，尾延迟却很高](curriculum/cpu-latency.md) | `#/case/cpu-latency` | 公开复盘 |
| 6 | [图片任务每隔几十分钟中断一次](curriculum/oom-restart.md) | `#/case/oom-restart` | 教学推演 |

可对照 [2 秒计算中的 CPU 配额与节流](curriculum/observation-linux-cpu-quota.md)、[一个进程的线程数怎样进入 pids 计数](curriculum/observation-linux-pids-count.md) 与 [区分匿名映射和小文件的内存记账](curriculum/observation-linux-memory-kinds.md)，将周期配额、节流统计、`anon` / `file` / `shmem`、OOM 事件和线程数分开核实。Linux 资源补充样本未触发 OOM 或任务耗尽；课文中的 cgroup v1 历史样本与本次 cgroup v2 实测须按各自版本环境分别解读。

---

## 路线 6：控制面与失效范围

这条路线分析管理 API、etcd WATCH、DNS 解析与可观测性，在多服务同时异常时先划分管理面、服务发现与存量业务请求各自的受损边界。

| 顺序 | 条目（Markdown 课文） | 网页路由 | 来源类型 |
| --- | --- | --- | --- |
| 1 | [API 准入链路](curriculum/api-admission.md) | `#/learn/api-admission` | 教学推演 |
| 2 | [etcd 与 WATCH](curriculum/etcd-watch.md) | `#/learn/etcd-watch` | 教学推演 |
| 3 | [DNS 请求路径](curriculum/dns-path.md) | `#/learn/dns-path` | 教学推演 |
| 4 | [可观测性与 SLO](curriculum/observe-slo.md) | `#/learn/observe-slo` | 教学推演 |
| 5 | [多个服务同时报错，kubectl 也超时](curriculum/api-storm.md) | `#/case/api-storm` | 公开复盘 |
| 6 | [新租户上线后，写入链路成片失败](curriculum/priority-chain.md) | `#/case/priority-chain` | 公开复盘 |

重点观察重试风暴或默认 `PriorityClass` 抢占如何把局部变更放大为全集群故障，并优先选择能缩小扩散面的止损动作。两起值班演练均依据公开事故复盘机制改编，对象规模与日志输出为教学模拟。

---

## 路线 7：存储与恢复

这条路线沿卷挂载、PVC/CSI 到节点磁盘压力，帮助读者定位阻塞发生在调度选择、卷绑定、节点附加、挂载还是容器读写阶段。

| 顺序 | 条目（Markdown 课文） | 网页路由 | 来源类型 |
| --- | --- | --- | --- |
| 1 | [容器重启后，哪些文件能留下？](curriculum/volume-mount.md) | `#/learn/volume-mount` | 教学推演 |
| 2 | [PVC 与 CSI](curriculum/pvc-csi.md) | `#/learn/pvc-csi` | 教学推演 |
| 3 | [节点压力与驱逐](curriculum/node-pressure.md) | `#/learn/node-pressure` | 教学推演 |
| 4 | [卷已绑定，Pod 却无处可去](curriculum/pvc-pending.md) | `#/case/pvc-pending` | 教学推演 |
| 5 | [知识库升级卡在挂载](curriculum/mount-fail.md) | `#/case/mount-fail` | 教学推演 |
| 6 | [渲染节点轮流亮起磁盘告警](curriculum/disk-pressure.md) | `#/case/disk-pressure` | 教学推演 |

排障时逐段核对 PVC/PV 绑定状态、StorageClass 拓扑、VolumeAttachment、节点事件与实际读写内容，在执行清理或重建前明确数据保留边界。

---

## 按症状速查全部 17 案与其余专题

上述 7 条路线串联了 32 课与 11 案；其余 8 节专题课与 6 起值班演练按同样结构收录在完整目录中。

### 按症状速查全部 17 案

| 现场症状 | 对应演练（Markdown 课文） |
| --- | --- |
| 请求不通或偶发超时 | [两个副本都 Running，首页却连不上](curriculum/service-selector.md)、[偶发请求正好慢 5 秒](curriculum/dns-delay.md)、[加购物车开始报错，redis 却在线](curriculum/policy-deny.md)、[清晨一批节点陆续失联](curriculum/missing-rule.md) |
| 新 Pod 起不来 | [监控显示内存充足，新副本却排不上](curriculum/pending-fit.md)、[扩容后一半副本起不来](curriculum/pull-fail.md)、[超时之后，名字已被占用](curriculum/cri-timeout.md)、[新 Pod 在一个节点上卡在创建](curriculum/cni-fail.md) |
| 反复重启或响应变慢 | [CPU 用量不高，尾延迟却很高](curriculum/cpu-latency.md)、[图片任务每隔几十分钟中断一次](curriculum/oom-restart.md)、[发布后新版本反复重启](curriculum/probe-loop.md) |
| 发布或存储卡住 | [发布卡在第一个新副本](curriculum/rollout-stuck.md)、[卷已绑定，Pod 却无处可去](curriculum/pvc-pending.md)、[知识库升级卡在挂载](curriculum/mount-fail.md)、[渲染节点轮流亮起磁盘告警](curriculum/disk-pressure.md) |
| 多个服务同时失败 | [多个服务同时报错，kubectl 也超时](curriculum/api-storm.md)、[新租户上线后，写入链路成片失败](curriculum/priority-chain.md) |

### 其余 8 节专题原理课

- 进程与安全边界包含 [谁收到停止信号，谁回收子进程？](curriculum/signals.md) 和 [UID 0、能力集和 Seccomp 各管什么？](curriculum/capabilities.md)。
- 网络隧道与访问控制包含 [VXLAN 小包能通，大包为何卡住？](curriculum/vxlan-mtu.md)、[Ingress 与 TLS](curriculum/ingress-tls.md) 和 [网络策略](curriculum/network-policy.md)。
- 弹性、运维与控制面边界包含 [HPA 与 PDB](curriculum/hpa-pdb.md)、[集群运维检查](curriculum/cluster-ops.md) 和 [管理面与下游](curriculum/management-plane.md)。

完整清单见 [课程书目录](curriculum/README.md) 与 [课程与实测覆盖表](curriculum/coverage.md)，网页操作与实验包运行细则见 [使用与运维指南](guide.md)。
