# Kube Atlas 课程书

从 Linux 容器到 Kubernetes 排障的中文实验课程。先预测、操作和观察，再展开解答。

内容版本：`01be1a913ee2df365e25b25d2792d9f3fcd23cf2a619122ad923ea2daff19525`。

[从 PID 视角开始](pid-proc.md) · [调查 Service 故障](service-selector.md) · [覆盖与实测](coverage.md)

完整脚本包：[Linux](../../labs/linux/README.md)、[Kubernetes](../../labs/kubernetes/README.md)。课文预检、执行与清理按各课说明。

## 从进程到文件系统

1. [两个进程究竟共享什么？](ns-handles.md) · 25 分钟 · 笔记实测
2. [已经是 PID 1，ps 为什么还能看见别人？](pid-proc.md) · 35 分钟 · 现场实测
3. [谁收到停止信号，谁回收子进程？](signals.md) · 30 分钟 · 笔记实测
4. [新挂载会在哪些空间出现？](mount-propagation.md) · 30 分钟 · 笔记实测
5. [空闲机器为什么也会 CPU 节流？](cpu-quota.md) · 35 分钟 · 现场实测
6. [137 能证明内存 OOM 吗？](memory-oom.md) · 35 分钟 · 现场实测
7. [50 MiB 上限为什么能写完 80 MiB？](page-cache.md) · 30 分钟 · 现场实测
8. [只有一个进程，为什么还创建不了线程？](pids-limit.md) · 30 分钟 · 现场实测
9. [改写与删除最终落在哪一层？](overlay-copy.md) · 35 分钟 · 现场实测
10. [换了根目录，内核也会变吗？](root-switch.md) · 30 分钟 · 笔记实测
11. [UID 0、能力集和 Seccomp 各管什么？](capabilities.md) · 35 分钟 · 现场实测

## 从手工容器到容器网络

1. [怎样组装一个 OCI Bundle？](oci-bundle.md) · 28 分钟 · 现场实测
2. [runc create 和 start 各做了什么？](runc-life.md) · 23 分钟 · 现场实测
3. [containerd 的 shim 在等谁退出？](shim-task.md) · 25 分钟 · 现场实测
4. [镜像层如何变成可挂载的快照？](image-snapshot.md) · 26 分钟 · 教学推演
5. [CRI 如何为 Pod 建立 sandbox？](cri-sandbox.md) · 26 分钟 · 现场实测
6. [veth 发出去的帧，谁会收到？](veth-pair.md) · 25 分钟 · 现场实测
7. [网桥还没有 FDB 表项，第一帧怎么走？](bridge-fdb.md) · 25 分钟 · 现场实测
8. [DNAT 之后，回包去了哪里？](route-nat.md) · 30 分钟 · 教学推演
9. [CNI 创建失败，IP 地址会归还吗？](cni-ipam.md) · 27 分钟 · 教学推演
10. [VXLAN 小包能通，大包为何卡住？](vxlan-mtu.md) · 29 分钟 · 教学推演
11. [容器重启后，哪些文件能留下？](volume-mount.md) · 27 分钟 · 教学推演

## 从 API 对象到请求成功

1. [Pod 创建之旅](pod-journey.md) · 25 分钟 · 教学推演
2. [API 准入链路](api-admission.md) · 25 分钟 · 教学推演
3. [etcd 与 WATCH](etcd-watch.md) · 25 分钟 · 教学推演
4. [控制器调谐](controllers.md) · 25 分钟 · 教学推演
5. [调度与绑定](scheduler.md) · 25 分钟 · 现场实测
6. [kubelet 调谐](kubelet-sync.md) · 30 分钟 · 现场实测
7. [三种探针](probes.md) · 25 分钟 · 现场实测
8. [Service 请求路径](service-path.md) · 25 分钟 · 现场实测
9. [DNS 请求路径](dns-path.md) · 25 分钟 · 教学推演
10. [Ingress 与 TLS](ingress-tls.md) · 25 分钟 · 教学推演
11. [网络策略](network-policy.md) · 25 分钟 · 教学推演
12. [PVC 与 CSI](pvc-csi.md) · 30 分钟 · 教学推演
13. [滚动发布](rollout.md) · 30 分钟 · 教学推演
14. [节点压力与驱逐](node-pressure.md) · 25 分钟 · 教学推演
15. [可观测性与 SLO](observe-slo.md) · 30 分钟 · 教学推演
16. [HPA 与 PDB](hpa-pdb.md) · 25 分钟 · 教学推演
17. [集群运维检查](cluster-ops.md) · 25 分钟 · 教学推演
18. [管理面与下游](management-plane.md) · 25 分钟 · 教学推演

## 值班演练

1. [多个服务同时报错，kubectl 也超时](api-storm.md) · 35 分钟 · 公开复盘
2. [清晨一批节点陆续失联](missing-rule.md) · 35 分钟 · 公开复盘
3. [偶发请求正好慢 5 秒](dns-delay.md) · 30 分钟 · 公开复盘
4. [CPU 用量不高，尾延迟却很高](cpu-latency.md) · 30 分钟 · 公开复盘
5. [新租户上线后，写入链路成片失败](priority-chain.md) · 25 分钟 · 公开复盘
6. [两个副本都 Running，首页却连不上](service-selector.md) · 15 分钟 · 教学推演
7. [监控显示内存充足，新副本却排不上](pending-fit.md) · 20 分钟 · 教学推演
8. [发布后新版本反复重启](probe-loop.md) · 20 分钟 · 教学推演
9. [图片任务每隔几十分钟中断一次](oom-restart.md) · 25 分钟 · 教学推演
10. [扩容后一半副本起不来](pull-fail.md) · 20 分钟 · 教学推演
11. [新 Pod 在一个节点上卡在创建](cni-fail.md) · 30 分钟 · 教学推演
12. [卷已绑定，Pod 却无处可去](pvc-pending.md) · 25 分钟 · 教学推演
13. [渲染节点轮流亮起磁盘告警](disk-pressure.md) · 25 分钟 · 教学推演
14. [发布卡在第一个新副本](rollout-stuck.md) · 15 分钟 · 教学推演
15. [加购物车开始报错，redis 却在线](policy-deny.md) · 20 分钟 · 教学推演
16. [知识库升级卡在挂载](mount-fail.md) · 20 分钟 · 教学推演
17. [超时之后，名字已被占用](cri-timeout.md) · 35 分钟 · 公开复盘

## 实测回放

- [PID 1 与 procfs 的两个视图](observation-linux-pid-proc.md) · 2026-12-15
- [2 秒计算中的 CPU 配额与节流](observation-linux-cpu-quota.md) · 2026-12-15
- [OverlayFS 层序、复制写与删除](observation-linux-overlay-copy.md) · 2026-12-15
- [沿 veth 与网桥定位一次通信中断](observation-linux-veth-bridge.md) · 2026-12-15
- [独立 OCI bundle 的 runc 生命周期](observation-linux-runc-life.md) · 2026-12-15
- [运行时的 client/server 版本对照](observation-linux-runtime-versions.md) · 2026-12-15
- [一个进程的线程数怎样进入 pids 计数](observation-linux-pids-count.md) · 2026-12-15
- [区分匿名映射和小文件的内存记账](observation-linux-memory-kinds.md) · 2026-12-15
- [从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md) · 2026-12-15
- [Service 选择条件改变时，端点和请求如何变化](observation-k8s-service-selector.md) · 2026-12-15
- [两个 Ready 端点为何仍无法提供请求](observation-k8s-service-targetport.md) · 2026-12-15
- [就绪数变化会重启容器吗](observation-k8s-readiness.md) · 2026-12-15
- [没有节点能匹配的 Pod 如何恢复](observation-k8s-pending-selector.md) · 2026-12-15
- [Pod、sandbox、task 与 cgroup 怎样对应](observation-k8s-cri-task-cgroup.md) · 2026-12-15
- [服务仍回包，滚动发布却停住了](observation-k8s-rollout-stall.md) · 2026-12-15

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
