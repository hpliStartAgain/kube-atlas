# Kube Atlas 课程书

从 Linux 进程、文件系统和容器网络，读到 Kubernetes 对象与值班排障。每课先提问题，预测后再看命令与输出。演练从影响开始，自选检查，再判断和复验。

[PID 是 1，进程列表却像在宿主机](pid-proc.md) · [两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md) · [覆盖与实测](coverage.md)

完整脚本包：[Linux](../../labs/linux/README.md)、[Kubernetes](../../labs/kubernetes/README.md)。课文预检、执行与清理按各课说明。

## 从进程到文件系统

1. [先查两个进程共享哪些 Namespace](ns-handles.md) · 25 分钟
2. [PID 是 1，进程列表却像在宿主机](pid-proc.md) · 35 分钟
3. [TERM 发出之后，进程为什么还在？](signals.md) · 30 分钟
4. [挂载隔离之后，还要查传播方向](mount-propagation.md) · 30 分钟
5. [机器有空闲 CPU，任务却在等配额](cpu-quota.md) · 35 分钟
6. [进程以 137 结束，从哪里查原因](memory-oom.md) · 35 分钟
7. [文件写了 80 MiB，内存只限 50 MiB](page-cache.md) · 30 分钟
8. [一个进程，占了几个任务名额](pids-limit.md) · 30 分钟
9. [从 merged 改文件，upper 里留下了什么](overlay-copy.md) · 35 分钟
10. [换了根目录，程序靠什么运行？](root-switch.md) · 30 分钟
11. [能力集和 Seccomp，分别怎样核对？](capabilities.md) · 35 分钟

## 从手工容器到容器网络

1. [从一个程序装出 OCI Bundle](oci-bundle.md) · 28 分钟
2. [create 之后，程序启动了吗？](runc-life.md) · 23 分钟
3. [沿 Task PID 找到父 shim](shim-task.md) · 25 分钟
4. [镜像下载完了，根目录在哪？](image-snapshot.md) · 26 分钟
5. [先有 sandbox，再启动业务容器](cri-sandbox.md) · 26 分钟
6. [沿一对 veth 查收发方向](veth-pair.md) · 25 分钟
7. [第一次通信时，网桥知道多少？](bridge-fdb.md) · 25 分钟
8. [后端回包了，客户端为什么还在等？](route-nat.md) · 30 分钟
9. [ADD 失败后，地址还占着吗？](cni-ipam.md) · 27 分钟
10. [小包能过，大请求卡在哪？](vxlan-mtu.md) · 29 分钟
11. [容器换了，文件该到哪里找？](volume-mount.md) · 27 分钟

## 从 API 对象到请求成功

1. [apply 成功后，Pod 还在等谁？](pod-journey.md) · 25 分钟
2. [换个身份创建 Pod](api-admission.md) · 25 分钟
3. [WATCH 断了，旧版本还能接着用吗？](etcd-watch.md) · 25 分钟
4. [ReplicaSet 怎样处理副本变化](controllers.md) · 25 分钟
5. [给 Pod 换一个选节点条件](scheduler.md) · 25 分钟
6. [沿着 Pod UID 找到节点上的进程](kubelet-sync.md) · 30 分钟
7. [一个 ready 文件，三处状态](probes.md) · 25 分钟
8. [沿 Service 查一次连接失败](service-path.md) · 25 分钟
9. [查一次 DNS，先从 resolv.conf 看起](dns-path.md) · 25 分钟
10. [HTTPS 没通，先把入口分段看](ingress-tls.md) · 25 分钟
11. [给 client 加一条出站策略](network-policy.md) · 25 分钟
12. [从 PVC 追到容器里的 /data](pvc-csi.md) · 30 分钟
13. [发布进度和业务响应，分别看](rollout.md) · 30 分钟
14. [节点有压力，先读条件和时间](node-pressure.md) · 25 分钟
15. [把错误预算和尾延迟算一遍](observe-slo.md) · 30 分钟
16. [HPA 在算什么，PDB 又在等什么](hpa-pdb.md) · 25 分钟
17. [维护前，逐项查版本、健康和预算](cluster-ops.md) · 25 分钟
18. [管理界面的状态，去下游再核对](management-plane.md) · 25 分钟

## 值班演练

1. [多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md) · 35 分钟
2. [清晨一批节点接连失联，新补的节点却没事](missing-rule.md) · 35 分钟
3. [偶尔有请求正好多等 5 秒](dns-delay.md) · 30 分钟
4. [CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md) · 30 分钟
5. [新租户刚上线，生产写入就开始大面积 503](priority-chain.md) · 25 分钟
6. [两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md) · 15 分钟
7. [内存还空着一大半，扩出来的副本却排不上](pending-fit.md) · 20 分钟
8. [发布 3.8.0 后，订单服务一直在重启](probe-loop.md) · 20 分钟
9. [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md) · 25 分钟
10. [同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md) · 20 分钟
11. [扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md) · 30 分钟
12. [卷已经绑好了，报表缓存还是排不上节点](pvc-pending.md) · 25 分钟
13. [DiskPressure 在三台渲染节点之间来回跳](disk-pressure.md) · 25 分钟
14. [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md) · 15 分钟
15. [redis 好好的，加购物车却一直报 500](policy-deny.md) · 20 分钟
16. [wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md) · 20 分钟
17. [刚报完创建超时，容器名又说被占了](cri-timeout.md) · 35 分钟

## 实测回放

- [进程成了 PID 1，/proc 变了吗](observation-linux-pid-proc.md) · 2026-12-15
- [同样计算 2 秒，CPU 时间去了哪里](observation-linux-cpu-quota.md) · 2026-12-15
- [改了 merged，lower 里还剩什么](observation-linux-overlay-copy.md) · 2026-12-15
- [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md) · 2026-12-15
- [进程退出以后，runc 还保留什么](observation-linux-runc-life.md) · 2026-12-15
- [版本命令分别问到了谁](observation-linux-runtime-versions.md) · 2026-12-15
- [只有一个进程，pids.current 在数什么](observation-linux-pids-count.md) · 2026-12-15
- [同样 8 MiB，anon 和 file 怎么记账](observation-linux-memory-kinds.md) · 2026-12-15
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md) · 2026-12-15
- [两个 Pod 都 Ready，再看 Service 选中了谁](observation-k8s-service-selector.md) · 2026-12-15
- [端点 Ready，还要对照目标端口](observation-k8s-service-targetport.md) · 2026-12-15
- [不 Ready 的 Pod，直连还能回包吗](observation-k8s-readiness.md) · 2026-12-15
- [Pending 时，先确认 Pod 绑定了吗](observation-k8s-pending-selector.md) · 2026-12-15
- [从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md) · 2026-12-15
- [请求成功了，最新发布完成了吗](observation-k8s-rollout-stall.md) · 2026-12-15

<details>
<summary>查看内容标识</summary>

内容版本：`03fe0fe4ae19a404b35ceac822bf6921346f8b86f4cecb3123b3ce8caba9a68b`。

</details>

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
