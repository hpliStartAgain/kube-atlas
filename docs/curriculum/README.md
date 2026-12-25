# Kube Atlas 课程书

从 Linux 进程、文件系统和容器网络，读到 Kubernetes 对象与值班排障。每课先提问题，预测后再看命令与输出。演练从影响开始，自选检查，再判断和复验。

[自己是 PID 1，ps 却列出了一屏宿主进程](pid-proc.md) · [两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md) · [覆盖与实测](coverage.md)

完整脚本包：[Linux](../../labs/linux/README.md)、[Kubernetes](../../labs/kubernetes/README.md)。课文预检、执行与清理按各课说明。

## 从进程到文件系统

1. [容器和宿主的 user 句柄一样，算没隔离吗？](ns-handles.md) · 25 分钟
2. [自己是 PID 1，ps 却列出了一屏宿主进程](pid-proc.md) · 35 分钟
3. [TERM 发出去了，进程怎么还在？](signals.md) · 30 分钟
4. [挂载表分开了，新挂载还会传过去吗？](mount-propagation.md) · 30 分钟
5. [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md) · 35 分钟
6. [进程以 137 退出，谁杀的？](memory-oom.md) · 35 分钟
7. [内存只给 50 MiB，怎么写完了 80 MiB 的文件？](page-cache.md) · 30 分钟
8. [pids.max=5，为什么起不了五个子进程？](pids-limit.md) · 30 分钟
9. [从 merged 改文件，upper 里留下了什么？](overlay-copy.md) · 35 分钟
10. [文件就在新根里，execve 为什么报 ENOENT？](root-switch.md) · 30 分钟
11. [drop ALL 写进去了，线程身上真的没能力了吗？](capabilities.md) · 35 分钟

## 从手工容器到容器网络

1. [没有镜像，只有一个程序，能让 runc 跑起来吗？](oci-bundle.md) · 28 分钟
2. [create 之后，程序启动了吗？](runc-life.md) · 23 分钟
3. [容器配置查得到，Task 列表里却没有它](shim-task.md) · 25 分钟
4. [镜像都拉完了，容器的根目录在哪？](image-snapshot.md) · 26 分钟
5. [业务容器重启了，Pod 的 IP 为什么没变？](cri-sandbox.md) · 26 分钟
6. [左边发出去了，右边没收到，帧卡在了哪一段？](veth-pair.md) · 25 分钟
7. [第一次通信，网桥还不认识对方，帧往哪儿走？](bridge-fdb.md) · 25 分钟
8. [后端已经回包了，客户端为什么还在等？](route-nat.md) · 30 分钟
9. [ADD 失败了，那个 IP 还占着吗？](cni-ipam.md) · 27 分钟
10. [小包能通，大请求怎么就卡住了？](vxlan-mtu.md) · 29 分钟
11. [容器重启以后，/data 里的文件有时还在、有时没了](volume-mount.md) · 27 分钟

## 从 API 对象到请求成功

1. [apply 成功后，Pod 还在等谁？](pod-journey.md) · 25 分钟
2. [两次都是 Forbidden，拦下请求的是同一层吗？](api-admission.md) · 25 分钟
3. [断线回来，拿旧的 resourceVersion 还接得上吗？](etcd-watch.md) · 25 分钟
4. [删掉一个 Pod，怎么又冒出来一个？](controllers.md) · 25 分钟
5. [Pod 一直 Pending，先看它绑没绑上节点](scheduler.md) · 25 分钟
6. [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md) · 30 分钟
7. [删掉一个 ready 文件，哪些状态会跟着变](probes.md) · 25 分钟
8. [Pod 都好好的，经 Service 就是连不上](service-path.md) · 25 分钟
9. [外部域名偶尔慢，集群内名字却很快](dns-path.md) · 25 分钟
10. [HTTPS 不通，先看卡在握手还是路由](ingress-tls.md) · 25 分钟
11. [加了一条出站策略，DNS 还查得动吗](network-policy.md) · 25 分钟
12. [PVC 一直 Pending，卡在存储的哪一段](pvc-csi.md) · 30 分钟
13. [请求一直成功，发布却卡住了](rollout.md) · 30 分钟
14. [Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md) · 25 分钟
15. [告警面板上的预算和 p99，自己算一遍](observe-slo.md) · 30 分钟
16. [CPU 早就超了目标，HPA 怎么一动不动？](hpa-pdb.md) · 25 分钟
17. [动手维护之前，哪些读数让你停下来？](cluster-ops.md) · 25 分钟
18. [管理界面说 Unavailable，下游集群未必出事](management-plane.md) · 25 分钟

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

内容版本：`b5c037c49f14402191ae898b0a68f856c7cd28294d6cb679202c60689c58e531`。

</details>

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
