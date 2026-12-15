# 课程与实测覆盖

各项实测的适用范围见记录自身的日期、版本与边界。

| 条目 | 类型与来源 | 可回放记录 | 预检、操作、清理与限制 |
| --- | --- | --- | --- |
| [两个进程究竟共享什么？](ns-handles.md) | 课程 · 笔记实测 | [PID 1 与 procfs 的两个视图](observation-linux-pid-proc.md)、[一个进程的线程数怎样进入 pids 计数](observation-linux-pids-count.md) | 历史观察，先核对版本与本课改编范围；[预检与操作](ns-handles.md#独立复现与预检)、[清理](ns-handles.md#清理)、[来源与边界](ns-handles.md#来源) |
| [已经是 PID 1，ps 为什么还能看见别人？](pid-proc.md) | 课程 · 现场实测 | [PID 1 与 procfs 的两个视图](observation-linux-pid-proc.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](pid-proc.md#独立复现与预检)、[清理](pid-proc.md#清理)、[来源与边界](pid-proc.md#来源) |
| [谁收到停止信号，谁回收子进程？](signals.md) | 课程 · 笔记实测 | 阅读与自行验证 | 历史观察，先核对版本与本课改编范围；[预检与操作](signals.md#独立复现与预检)、[清理](signals.md#清理)、[来源与边界](signals.md#来源) |
| [新挂载会在哪些空间出现？](mount-propagation.md) | 课程 · 笔记实测 | [PID 1 与 procfs 的两个视图](observation-linux-pid-proc.md)、[OverlayFS 层序、复制写与删除](observation-linux-overlay-copy.md) | 历史观察，先核对版本与本课改编范围；[预检与操作](mount-propagation.md#独立复现与预检)、[清理](mount-propagation.md#清理)、[来源与边界](mount-propagation.md#来源) |
| [空闲机器为什么也会 CPU 节流？](cpu-quota.md) | 课程 · 现场实测 | [2 秒计算中的 CPU 配额与节流](observation-linux-cpu-quota.md)、[Pod、sandbox、task 与 cgroup 怎样对应](observation-k8s-cri-task-cgroup.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](cpu-quota.md#独立复现与预检)、[清理](cpu-quota.md#清理)、[来源与边界](cpu-quota.md#来源) |
| [137 能证明内存 OOM 吗？](memory-oom.md) | 课程 · 现场实测 | [区分匿名映射和小文件的内存记账](observation-linux-memory-kinds.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](memory-oom.md#独立复现与预检)、[清理](memory-oom.md#清理)、[来源与边界](memory-oom.md#来源) |
| [50 MiB 上限为什么能写完 80 MiB？](page-cache.md) | 课程 · 现场实测 | [区分匿名映射和小文件的内存记账](observation-linux-memory-kinds.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](page-cache.md#独立复现与预检)、[清理](page-cache.md#清理)、[来源与边界](page-cache.md#来源) |
| [只有一个进程，为什么还创建不了线程？](pids-limit.md) | 课程 · 现场实测 | [2 秒计算中的 CPU 配额与节流](observation-linux-cpu-quota.md)、[一个进程的线程数怎样进入 pids 计数](observation-linux-pids-count.md)、[区分匿名映射和小文件的内存记账](observation-linux-memory-kinds.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](pids-limit.md#独立复现与预检)、[清理](pids-limit.md#清理)、[来源与边界](pids-limit.md#来源) |
| [改写与删除最终落在哪一层？](overlay-copy.md) | 课程 · 现场实测 | [OverlayFS 层序、复制写与删除](observation-linux-overlay-copy.md)、[从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](overlay-copy.md#独立复现与预检)、[清理](overlay-copy.md#清理)、[来源与边界](overlay-copy.md#来源) |
| [换了根目录，内核也会变吗？](root-switch.md) | 课程 · 笔记实测 | [OverlayFS 层序、复制写与删除](observation-linux-overlay-copy.md)、[独立 OCI bundle 的 runc 生命周期](observation-linux-runc-life.md) | 历史观察，先核对版本与本课改编范围；[预检与操作](root-switch.md#独立复现与预检)、[清理](root-switch.md#清理)、[来源与边界](root-switch.md#来源) |
| [UID 0、能力集和 Seccomp 各管什么？](capabilities.md) | 课程 · 现场实测 | [独立 OCI bundle 的 runc 生命周期](observation-linux-runc-life.md)、[从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](capabilities.md#独立复现与预检)、[清理](capabilities.md#清理)、[来源与边界](capabilities.md#来源) |
| [怎样组装一个 OCI Bundle？](oci-bundle.md) | 课程 · 现场实测 | [独立 OCI bundle 的 runc 生命周期](observation-linux-runc-life.md)、[从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](oci-bundle.md#独立复现与预检)、[清理](oci-bundle.md#清理)、[来源与边界](oci-bundle.md#来源) |
| [runc create 和 start 各做了什么？](runc-life.md) | 课程 · 现场实测 | [独立 OCI bundle 的 runc 生命周期](observation-linux-runc-life.md)、[运行时的 client/server 版本对照](observation-linux-runtime-versions.md)、[从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](runc-life.md#独立复现与预检)、[清理](runc-life.md#清理)、[来源与边界](runc-life.md#来源) |
| [containerd 的 shim 在等谁退出？](shim-task.md) | 课程 · 现场实测 | [运行时的 client/server 版本对照](observation-linux-runtime-versions.md)、[Pod、sandbox、task 与 cgroup 怎样对应](observation-k8s-cri-task-cgroup.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](shim-task.md#独立复现与预检)、[清理](shim-task.md#清理)、[来源与边界](shim-task.md#来源) |
| [镜像层如何变成可挂载的快照？](image-snapshot.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](image-snapshot.md#独立复现与预检)、[清理](image-snapshot.md#清理)、[来源与边界](image-snapshot.md#来源) |
| [CRI 如何为 Pod 建立 sandbox？](cri-sandbox.md) | 课程 · 现场实测 | [运行时的 client/server 版本对照](observation-linux-runtime-versions.md)、[Pod、sandbox、task 与 cgroup 怎样对应](observation-k8s-cri-task-cgroup.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](cri-sandbox.md#独立复现与预检)、[清理](cri-sandbox.md#清理)、[来源与边界](cri-sandbox.md#来源) |
| [veth 发出去的帧，谁会收到？](veth-pair.md) | 课程 · 现场实测 | [沿 veth 与网桥定位一次通信中断](observation-linux-veth-bridge.md)、[从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](veth-pair.md#独立复现与预检)、[清理](veth-pair.md#清理)、[来源与边界](veth-pair.md#来源) |
| [网桥还没有 FDB 表项，第一帧怎么走？](bridge-fdb.md) | 课程 · 现场实测 | [沿 veth 与网桥定位一次通信中断](observation-linux-veth-bridge.md)、[从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](bridge-fdb.md#独立复现与预检)、[清理](bridge-fdb.md#清理)、[来源与边界](bridge-fdb.md#来源) |
| [DNAT 之后，回包去了哪里？](route-nat.md) | 课程 · 教学推演 | [沿 veth 与网桥定位一次通信中断](observation-linux-veth-bridge.md) | 模型与样例，手动复现须核对环境；[预检与操作](route-nat.md#独立复现与预检)、[清理](route-nat.md#清理)、[来源与边界](route-nat.md#来源) |
| [CNI 创建失败，IP 地址会归还吗？](cni-ipam.md) | 课程 · 教学推演 | [沿 veth 与网桥定位一次通信中断](observation-linux-veth-bridge.md) | 模型与样例，手动复现须核对环境；[预检与操作](cni-ipam.md#独立复现与预检)、[清理](cni-ipam.md#清理)、[来源与边界](cni-ipam.md#来源) |
| [VXLAN 小包能通，大包为何卡住？](vxlan-mtu.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](vxlan-mtu.md#独立复现与预检)、[清理](vxlan-mtu.md#清理)、[来源与边界](vxlan-mtu.md#来源) |
| [容器重启后，哪些文件能留下？](volume-mount.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](volume-mount.md#独立复现与预检)、[清理](volume-mount.md#清理)、[来源与边界](volume-mount.md#来源) |
| [Pod 创建之旅](pod-journey.md) | 课程 · 教学推演 | [没有节点能匹配的 Pod 如何恢复](observation-k8s-pending-selector.md) | 模型与样例，手动复现须核对环境；[预检与操作](pod-journey.md#独立复现与预检)、[清理](pod-journey.md#清理)、[来源与边界](pod-journey.md#来源) |
| [API 准入链路](api-admission.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](api-admission.md#独立复现与预检)、[清理](api-admission.md#清理)、[来源与边界](api-admission.md#来源) |
| [etcd 与 WATCH](etcd-watch.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](etcd-watch.md#独立复现与预检)、[清理](etcd-watch.md#清理)、[来源与边界](etcd-watch.md#来源) |
| [控制器调谐](controllers.md) | 课程 · 教学推演 | [Service 选择条件改变时，端点和请求如何变化](observation-k8s-service-selector.md)、[服务仍回包，滚动发布却停住了](observation-k8s-rollout-stall.md) | 模型与样例，手动复现须核对环境；[预检与操作](controllers.md#独立复现与预检)、[清理](controllers.md#清理)、[来源与边界](controllers.md#来源) |
| [调度与绑定](scheduler.md) | 课程 · 现场实测 | [没有节点能匹配的 Pod 如何恢复](observation-k8s-pending-selector.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](scheduler.md#独立复现与预检)、[清理](scheduler.md#清理)、[来源与边界](scheduler.md#来源) |
| [kubelet 调谐](kubelet-sync.md) | 课程 · 现场实测 | [运行时的 client/server 版本对照](observation-linux-runtime-versions.md)、[Pod、sandbox、task 与 cgroup 怎样对应](observation-k8s-cri-task-cgroup.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](kubelet-sync.md#独立复现与预检)、[清理](kubelet-sync.md#清理)、[来源与边界](kubelet-sync.md#来源) |
| [三种探针](probes.md) | 课程 · 现场实测 | [就绪数变化会重启容器吗](observation-k8s-readiness.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](probes.md#独立复现与预检)、[清理](probes.md#清理)、[来源与边界](probes.md#来源) |
| [Service 请求路径](service-path.md) | 课程 · 现场实测 | [Service 选择条件改变时，端点和请求如何变化](observation-k8s-service-selector.md)、[两个 Ready 端点为何仍无法提供请求](observation-k8s-service-targetport.md)、[就绪数变化会重启容器吗](observation-k8s-readiness.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](service-path.md#独立复现与预检)、[清理](service-path.md#清理)、[来源与边界](service-path.md#来源) |
| [DNS 请求路径](dns-path.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](dns-path.md#独立复现与预检)、[清理](dns-path.md#清理)、[来源与边界](dns-path.md#来源) |
| [Ingress 与 TLS](ingress-tls.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](ingress-tls.md#独立复现与预检)、[清理](ingress-tls.md#清理)、[来源与边界](ingress-tls.md#来源) |
| [网络策略](network-policy.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](network-policy.md#独立复现与预检)、[清理](network-policy.md#清理)、[来源与边界](network-policy.md#来源) |
| [PVC 与 CSI](pvc-csi.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](pvc-csi.md#独立复现与预检)、[清理](pvc-csi.md#清理)、[来源与边界](pvc-csi.md#来源) |
| [滚动发布](rollout.md) | 课程 · 教学推演 | [服务仍回包，滚动发布却停住了](observation-k8s-rollout-stall.md) | 模型与样例，手动复现须核对环境；[预检与操作](rollout.md#独立复现与预检)、[清理](rollout.md#清理)、[来源与边界](rollout.md#来源) |
| [节点压力与驱逐](node-pressure.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](node-pressure.md#独立复现与预检)、[清理](node-pressure.md#清理)、[来源与边界](node-pressure.md#来源) |
| [可观测性与 SLO](observe-slo.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](observe-slo.md#独立复现与预检)、[清理](observe-slo.md#清理)、[来源与边界](observe-slo.md#来源) |
| [HPA 与 PDB](hpa-pdb.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](hpa-pdb.md#独立复现与预检)、[清理](hpa-pdb.md#清理)、[来源与边界](hpa-pdb.md#来源) |
| [集群运维检查](cluster-ops.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](cluster-ops.md#独立复现与预检)、[清理](cluster-ops.md#清理)、[来源与边界](cluster-ops.md#来源) |
| [管理面与下游](management-plane.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](management-plane.md#独立复现与预检)、[清理](management-plane.md#清理)、[来源与边界](management-plane.md#来源) |
| [多个服务同时报错，kubectl 也超时](api-storm.md) | 演练 · 公开复盘 | 阅读与自行验证 | 原文事实与演练分支分别说明；[预检与操作](api-storm.md#独立复现与预检)、[清理](api-storm.md#清理)、[来源与边界](api-storm.md#来源) |
| [清晨一批节点陆续失联](missing-rule.md) | 演练 · 公开复盘 | 阅读与自行验证 | 原文事实与演练分支分别说明；[预检与操作](missing-rule.md#独立复现与预检)、[清理](missing-rule.md#清理)、[来源与边界](missing-rule.md#来源) |
| [偶发请求正好慢 5 秒](dns-delay.md) | 演练 · 公开复盘 | 阅读与自行验证 | 原文事实与演练分支分别说明；[预检与操作](dns-delay.md#独立复现与预检)、[清理](dns-delay.md#清理)、[来源与边界](dns-delay.md#来源) |
| [CPU 用量不高，尾延迟却很高](cpu-latency.md) | 演练 · 公开复盘 | [2 秒计算中的 CPU 配额与节流](observation-linux-cpu-quota.md) | 原文事实与演练分支分别说明；[预检与操作](cpu-latency.md#独立复现与预检)、[清理](cpu-latency.md#清理)、[来源与边界](cpu-latency.md#来源) |
| [新租户上线后，写入链路成片失败](priority-chain.md) | 演练 · 公开复盘 | 阅读与自行验证 | 原文事实与演练分支分别说明；[预检与操作](priority-chain.md#独立复现与预检)、[清理](priority-chain.md#清理)、[来源与边界](priority-chain.md#来源) |
| [两个副本都 Running，首页却连不上](service-selector.md) | 演练 · 教学推演 | [Service 选择条件改变时，端点和请求如何变化](observation-k8s-service-selector.md)、[两个 Ready 端点为何仍无法提供请求](observation-k8s-service-targetport.md) | 模型与样例，手动复现须核对环境；[预检与操作](service-selector.md#独立复现与预检)、[清理](service-selector.md#清理)、[来源与边界](service-selector.md#来源) |
| [监控显示内存充足，新副本却排不上](pending-fit.md) | 演练 · 教学推演 | [没有节点能匹配的 Pod 如何恢复](observation-k8s-pending-selector.md) | 模型与样例，手动复现须核对环境；[预检与操作](pending-fit.md#独立复现与预检)、[清理](pending-fit.md#清理)、[来源与边界](pending-fit.md#来源) |
| [发布后新版本反复重启](probe-loop.md) | 演练 · 教学推演 | [就绪数变化会重启容器吗](observation-k8s-readiness.md) | 模型与样例，手动复现须核对环境；[预检与操作](probe-loop.md#独立复现与预检)、[清理](probe-loop.md#清理)、[来源与边界](probe-loop.md#来源) |
| [图片任务每隔几十分钟中断一次](oom-restart.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](oom-restart.md#独立复现与预检)、[清理](oom-restart.md#清理)、[来源与边界](oom-restart.md#来源) |
| [扩容后一半副本起不来](pull-fail.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](pull-fail.md#独立复现与预检)、[清理](pull-fail.md#清理)、[来源与边界](pull-fail.md#来源) |
| [新 Pod 在一个节点上卡在创建](cni-fail.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](cni-fail.md#独立复现与预检)、[清理](cni-fail.md#清理)、[来源与边界](cni-fail.md#来源) |
| [卷已绑定，Pod 却无处可去](pvc-pending.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](pvc-pending.md#独立复现与预检)、[清理](pvc-pending.md#清理)、[来源与边界](pvc-pending.md#来源) |
| [渲染节点轮流亮起磁盘告警](disk-pressure.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](disk-pressure.md#独立复现与预检)、[清理](disk-pressure.md#清理)、[来源与边界](disk-pressure.md#来源) |
| [发布卡在第一个新副本](rollout-stuck.md) | 演练 · 教学推演 | [服务仍回包，滚动发布却停住了](observation-k8s-rollout-stall.md) | 模型与样例，手动复现须核对环境；[预检与操作](rollout-stuck.md#独立复现与预检)、[清理](rollout-stuck.md#清理)、[来源与边界](rollout-stuck.md#来源) |
| [加购物车开始报错，redis 却在线](policy-deny.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](policy-deny.md#独立复现与预检)、[清理](policy-deny.md#清理)、[来源与边界](policy-deny.md#来源) |
| [知识库升级卡在挂载](mount-fail.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](mount-fail.md#独立复现与预检)、[清理](mount-fail.md#清理)、[来源与边界](mount-fail.md#来源) |
| [超时之后，名字已被占用](cri-timeout.md) | 演练 · 公开复盘 | 阅读与自行验证 | 原文事实与演练分支分别说明；[预检与操作](cri-timeout.md#独立复现与预检)、[清理](cri-timeout.md#清理)、[来源与边界](cri-timeout.md#来源) |

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
