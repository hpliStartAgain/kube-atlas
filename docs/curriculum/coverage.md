# 课程与实测覆盖

各项实测的适用范围见记录自身的日期、版本与边界。

| 条目 | 类型与来源 | 可回放记录 | 预检、操作、清理与限制 |
| --- | --- | --- | --- |
| [容器和宿主的 user 句柄一样，算没隔离吗？](ns-handles.md) | 课程 · 笔记实测 | [进程成了 PID 1，/proc 变了吗](observation-linux-pid-proc.md)、[只有一个进程，pids.current 在数什么](observation-linux-pids-count.md) | 历史观察，先核对版本与本课改编范围；[预检与操作](ns-handles.md#独立复现与预检)、[清理](ns-handles.md#清理)、[来源与边界](ns-handles.md#来源) |
| [自己是 PID 1，ps 却列出了一屏宿主进程](pid-proc.md) | 课程 · 现场实测 | [进程成了 PID 1，/proc 变了吗](observation-linux-pid-proc.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](pid-proc.md#独立复现与预检)、[清理](pid-proc.md#清理)、[来源与边界](pid-proc.md#来源) |
| [TERM 发出去了，进程怎么还在？](signals.md) | 课程 · 笔记实测 | 阅读与自行验证 | 历史观察，先核对版本与本课改编范围；[预检与操作](signals.md#独立复现与预检)、[清理](signals.md#清理)、[来源与边界](signals.md#来源) |
| [挂载表分开了，新挂载还会传过去吗？](mount-propagation.md) | 课程 · 笔记实测 | [进程成了 PID 1，/proc 变了吗](observation-linux-pid-proc.md)、[改了 merged，lower 里还剩什么](observation-linux-overlay-copy.md) | 历史观察，先核对版本与本课改编范围；[预检与操作](mount-propagation.md#独立复现与预检)、[清理](mount-propagation.md#清理)、[来源与边界](mount-propagation.md#来源) |
| [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md) | 课程 · 现场实测 | [同样计算 2 秒，CPU 时间去了哪里](observation-linux-cpu-quota.md)、[从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](cpu-quota.md#独立复现与预检)、[清理](cpu-quota.md#清理)、[来源与边界](cpu-quota.md#来源) |
| [进程以 137 退出，谁杀的？](memory-oom.md) | 课程 · 现场实测 | [同样 8 MiB，anon 和 file 怎么记账](observation-linux-memory-kinds.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](memory-oom.md#独立复现与预检)、[清理](memory-oom.md#清理)、[来源与边界](memory-oom.md#来源) |
| [内存只给 50 MiB，怎么写完了 80 MiB 的文件？](page-cache.md) | 课程 · 现场实测 | [同样 8 MiB，anon 和 file 怎么记账](observation-linux-memory-kinds.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](page-cache.md#独立复现与预检)、[清理](page-cache.md#清理)、[来源与边界](page-cache.md#来源) |
| [pids.max=5，为什么起不了五个子进程？](pids-limit.md) | 课程 · 现场实测 | [同样计算 2 秒，CPU 时间去了哪里](observation-linux-cpu-quota.md)、[只有一个进程，pids.current 在数什么](observation-linux-pids-count.md)、[同样 8 MiB，anon 和 file 怎么记账](observation-linux-memory-kinds.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](pids-limit.md#独立复现与预检)、[清理](pids-limit.md#清理)、[来源与边界](pids-limit.md#来源) |
| [从 merged 改文件，upper 里留下了什么？](overlay-copy.md) | 课程 · 现场实测 | [改了 merged，lower 里还剩什么](observation-linux-overlay-copy.md)、[把文件层、进程和私有网络接起来](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](overlay-copy.md#独立复现与预检)、[清理](overlay-copy.md#清理)、[来源与边界](overlay-copy.md#来源) |
| [文件就在新根里，execve 为什么报 ENOENT？](root-switch.md) | 课程 · 笔记实测 | [改了 merged，lower 里还剩什么](observation-linux-overlay-copy.md)、[进程退出以后，runc 还保留什么](observation-linux-runc-life.md) | 历史观察，先核对版本与本课改编范围；[预检与操作](root-switch.md#独立复现与预检)、[清理](root-switch.md#清理)、[来源与边界](root-switch.md#来源) |
| [drop ALL 写进去了，线程身上真的没能力了吗？](capabilities.md) | 课程 · 现场实测 | [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)、[把文件层、进程和私有网络接起来](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](capabilities.md#独立复现与预检)、[清理](capabilities.md#清理)、[来源与边界](capabilities.md#来源) |
| [没有镜像，只有一个程序，能让 runc 跑起来吗？](oci-bundle.md) | 课程 · 现场实测 | [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)、[把文件层、进程和私有网络接起来](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](oci-bundle.md#独立复现与预检)、[清理](oci-bundle.md#清理)、[来源与边界](oci-bundle.md#来源) |
| [create 之后，程序启动了吗？](runc-life.md) | 课程 · 现场实测 | [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)、[版本命令分别问到了谁](observation-linux-runtime-versions.md)、[把文件层、进程和私有网络接起来](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](runc-life.md#独立复现与预检)、[清理](runc-life.md#清理)、[来源与边界](runc-life.md#来源) |
| [容器配置查得到，Task 列表里却没有它](shim-task.md) | 课程 · 现场实测 | [版本命令分别问到了谁](observation-linux-runtime-versions.md)、[从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](shim-task.md#独立复现与预检)、[清理](shim-task.md#清理)、[来源与边界](shim-task.md#来源) |
| [镜像都拉完了，容器的根目录在哪？](image-snapshot.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](image-snapshot.md#独立复现与预检)、[清理](image-snapshot.md#清理)、[来源与边界](image-snapshot.md#来源) |
| [业务容器重启了，Pod 的 IP 为什么没变？](cri-sandbox.md) | 课程 · 现场实测 | [版本命令分别问到了谁](observation-linux-runtime-versions.md)、[从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](cri-sandbox.md#独立复现与预检)、[清理](cri-sandbox.md#清理)、[来源与边界](cri-sandbox.md#来源) |
| [左边发出去了，右边没收到，帧卡在了哪一段？](veth-pair.md) | 课程 · 现场实测 | [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md)、[把文件层、进程和私有网络接起来](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](veth-pair.md#独立复现与预检)、[清理](veth-pair.md#清理)、[来源与边界](veth-pair.md#来源) |
| [第一次通信，网桥还不认识对方，帧往哪儿走？](bridge-fdb.md) | 课程 · 现场实测 | [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md)、[把文件层、进程和私有网络接起来](observation-linux-container-stack.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](bridge-fdb.md#独立复现与预检)、[清理](bridge-fdb.md#清理)、[来源与边界](bridge-fdb.md#来源) |
| [后端已经回包了，客户端为什么还在等？](route-nat.md) | 课程 · 教学推演 | [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md) | 模型与样例，手动复现须核对环境；[预检与操作](route-nat.md#独立复现与预检)、[清理](route-nat.md#清理)、[来源与边界](route-nat.md#来源) |
| [ADD 失败了，那个 IP 还占着吗？](cni-ipam.md) | 课程 · 教学推演 | [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md) | 模型与样例，手动复现须核对环境；[预检与操作](cni-ipam.md#独立复现与预检)、[清理](cni-ipam.md#清理)、[来源与边界](cni-ipam.md#来源) |
| [小包能通，大请求怎么就卡住了？](vxlan-mtu.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](vxlan-mtu.md#独立复现与预检)、[清理](vxlan-mtu.md#清理)、[来源与边界](vxlan-mtu.md#来源) |
| [容器重启以后，/data 里的文件有时还在、有时没了](volume-mount.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](volume-mount.md#独立复现与预检)、[清理](volume-mount.md#清理)、[来源与边界](volume-mount.md#来源) |
| [apply 成功后，Pod 还在等谁？](pod-journey.md) | 课程 · 教学推演 | [Pending 时，先确认 Pod 绑定了吗](observation-k8s-pending-selector.md) | 模型与样例，手动复现须核对环境；[预检与操作](pod-journey.md#独立复现与预检)、[清理](pod-journey.md#清理)、[来源与边界](pod-journey.md#来源) |
| [两次都是 Forbidden，拦下请求的是同一层吗？](api-admission.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](api-admission.md#独立复现与预检)、[清理](api-admission.md#清理)、[来源与边界](api-admission.md#来源) |
| [断线回来，拿旧的 resourceVersion 还接得上吗？](etcd-watch.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](etcd-watch.md#独立复现与预检)、[清理](etcd-watch.md#清理)、[来源与边界](etcd-watch.md#来源) |
| [删掉一个 Pod，怎么又冒出来一个？](controllers.md) | 课程 · 教学推演 | [两个 Pod 都 Ready，再看 Service 选中了谁](observation-k8s-service-selector.md)、[请求成功了，最新发布完成了吗](observation-k8s-rollout-stall.md) | 模型与样例，手动复现须核对环境；[预检与操作](controllers.md#独立复现与预检)、[清理](controllers.md#清理)、[来源与边界](controllers.md#来源) |
| [Pod 一直 Pending，先看它绑没绑上节点](scheduler.md) | 课程 · 现场实测 | [Pending 时，先确认 Pod 绑定了吗](observation-k8s-pending-selector.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](scheduler.md#独立复现与预检)、[清理](scheduler.md#清理)、[来源与边界](scheduler.md#来源) |
| [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md) | 课程 · 现场实测 | [版本命令分别问到了谁](observation-linux-runtime-versions.md)、[从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](kubelet-sync.md#独立复现与预检)、[清理](kubelet-sync.md#清理)、[来源与边界](kubelet-sync.md#来源) |
| [删掉一个 ready 文件，哪些状态会跟着变](probes.md) | 课程 · 现场实测 | [不 Ready 的 Pod，直连还能回包吗](observation-k8s-readiness.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](probes.md#独立复现与预检)、[清理](probes.md#清理)、[来源与边界](probes.md#来源) |
| [Pod 都好好的，经 Service 就是连不上](service-path.md) | 课程 · 现场实测 | [两个 Pod 都 Ready，再看 Service 选中了谁](observation-k8s-service-selector.md)、[端点 Ready，还要对照目标端口](observation-k8s-service-targetport.md)、[不 Ready 的 Pod，直连还能回包吗](observation-k8s-readiness.md) | 关联限于记录内步骤，其他分支按课文另验；[预检与操作](service-path.md#独立复现与预检)、[清理](service-path.md#清理)、[来源与边界](service-path.md#来源) |
| [外部域名偶尔慢，集群内名字却很快](dns-path.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](dns-path.md#独立复现与预检)、[清理](dns-path.md#清理)、[来源与边界](dns-path.md#来源) |
| [HTTPS 不通，先看卡在握手还是路由](ingress-tls.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](ingress-tls.md#独立复现与预检)、[清理](ingress-tls.md#清理)、[来源与边界](ingress-tls.md#来源) |
| [加了一条出站策略，DNS 还查得动吗](network-policy.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](network-policy.md#独立复现与预检)、[清理](network-policy.md#清理)、[来源与边界](network-policy.md#来源) |
| [PVC 一直 Pending，卡在存储的哪一段](pvc-csi.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](pvc-csi.md#独立复现与预检)、[清理](pvc-csi.md#清理)、[来源与边界](pvc-csi.md#来源) |
| [请求一直成功，发布却卡住了](rollout.md) | 课程 · 教学推演 | [请求成功了，最新发布完成了吗](observation-k8s-rollout-stall.md) | 模型与样例，手动复现须核对环境；[预检与操作](rollout.md#独立复现与预检)、[清理](rollout.md#清理)、[来源与边界](rollout.md#来源) |
| [Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](node-pressure.md#独立复现与预检)、[清理](node-pressure.md#清理)、[来源与边界](node-pressure.md#来源) |
| [告警面板上的预算和 p99，自己算一遍](observe-slo.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](observe-slo.md#独立复现与预检)、[清理](observe-slo.md#清理)、[来源与边界](observe-slo.md#来源) |
| [CPU 早就超了目标，HPA 怎么一动不动？](hpa-pdb.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](hpa-pdb.md#独立复现与预检)、[清理](hpa-pdb.md#清理)、[来源与边界](hpa-pdb.md#来源) |
| [动手维护之前，哪些读数让你停下来？](cluster-ops.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](cluster-ops.md#独立复现与预检)、[清理](cluster-ops.md#清理)、[来源与边界](cluster-ops.md#来源) |
| [管理界面说 Unavailable，下游集群未必出事](management-plane.md) | 课程 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](management-plane.md#独立复现与预检)、[清理](management-plane.md#清理)、[来源与边界](management-plane.md#来源) |
| [多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md) | 演练 · 公开复盘 | 阅读与自行验证 | 原文事实与演练分支分别说明；[预检与操作](api-storm.md#独立复现与预检)、[清理](api-storm.md#清理)、[来源与边界](api-storm.md#来源) |
| [清晨一批节点接连失联，新补的节点却没事](missing-rule.md) | 演练 · 公开复盘 | 阅读与自行验证 | 原文事实与演练分支分别说明；[预检与操作](missing-rule.md#独立复现与预检)、[清理](missing-rule.md#清理)、[来源与边界](missing-rule.md#来源) |
| [偶尔有请求正好多等 5 秒](dns-delay.md) | 演练 · 公开复盘 | 阅读与自行验证 | 原文事实与演练分支分别说明；[预检与操作](dns-delay.md#独立复现与预检)、[清理](dns-delay.md#清理)、[来源与边界](dns-delay.md#来源) |
| [CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md) | 演练 · 公开复盘 | [同样计算 2 秒，CPU 时间去了哪里](observation-linux-cpu-quota.md) | 原文事实与演练分支分别说明；[预检与操作](cpu-latency.md#独立复现与预检)、[清理](cpu-latency.md#清理)、[来源与边界](cpu-latency.md#来源) |
| [新租户刚上线，生产写入就开始大面积 503](priority-chain.md) | 演练 · 公开复盘 | 阅读与自行验证 | 原文事实与演练分支分别说明；[预检与操作](priority-chain.md#独立复现与预检)、[清理](priority-chain.md#清理)、[来源与边界](priority-chain.md#来源) |
| [两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md) | 演练 · 教学推演 | [两个 Pod 都 Ready，再看 Service 选中了谁](observation-k8s-service-selector.md)、[端点 Ready，还要对照目标端口](observation-k8s-service-targetport.md) | 模型与样例，手动复现须核对环境；[预检与操作](service-selector.md#独立复现与预检)、[清理](service-selector.md#清理)、[来源与边界](service-selector.md#来源) |
| [内存还空着一大半，扩出来的副本却排不上](pending-fit.md) | 演练 · 教学推演 | [Pending 时，先确认 Pod 绑定了吗](observation-k8s-pending-selector.md) | 模型与样例，手动复现须核对环境；[预检与操作](pending-fit.md#独立复现与预检)、[清理](pending-fit.md#清理)、[来源与边界](pending-fit.md#来源) |
| [发布 3.8.0 后，订单服务一直在重启](probe-loop.md) | 演练 · 教学推演 | [不 Ready 的 Pod，直连还能回包吗](observation-k8s-readiness.md) | 模型与样例，手动复现须核对环境；[预检与操作](probe-loop.md#独立复现与预检)、[清理](probe-loop.md#清理)、[来源与边界](probe-loop.md#来源) |
| [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](oom-restart.md#独立复现与预检)、[清理](oom-restart.md#清理)、[来源与边界](oom-restart.md#来源) |
| [同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](pull-fail.md#独立复现与预检)、[清理](pull-fail.md#清理)、[来源与边界](pull-fail.md#来源) |
| [扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](cni-fail.md#独立复现与预检)、[清理](cni-fail.md#清理)、[来源与边界](cni-fail.md#来源) |
| [卷已经绑好了，报表缓存还是排不上节点](pvc-pending.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](pvc-pending.md#独立复现与预检)、[清理](pvc-pending.md#清理)、[来源与边界](pvc-pending.md#来源) |
| [DiskPressure 在三台渲染节点之间来回跳](disk-pressure.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](disk-pressure.md#独立复现与预检)、[清理](disk-pressure.md#清理)、[来源与边界](disk-pressure.md#来源) |
| [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md) | 演练 · 教学推演 | [请求成功了，最新发布完成了吗](observation-k8s-rollout-stall.md) | 模型与样例，手动复现须核对环境；[预检与操作](rollout-stuck.md#独立复现与预检)、[清理](rollout-stuck.md#清理)、[来源与边界](rollout-stuck.md#来源) |
| [redis 好好的，加购物车却一直报 500](policy-deny.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](policy-deny.md#独立复现与预检)、[清理](policy-deny.md#清理)、[来源与边界](policy-deny.md#来源) |
| [wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md) | 演练 · 教学推演 | 阅读与自行验证 | 模型与样例，手动复现须核对环境；[预检与操作](mount-fail.md#独立复现与预检)、[清理](mount-fail.md#清理)、[来源与边界](mount-fail.md#来源) |
| [刚报完创建超时，容器名又说被占了](cri-timeout.md) | 演练 · 公开复盘 | 阅读与自行验证 | 原文事实与演练分支分别说明；[预检与操作](cri-timeout.md#独立复现与预检)、[清理](cri-timeout.md#清理)、[来源与边界](cri-timeout.md#来源) |

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
