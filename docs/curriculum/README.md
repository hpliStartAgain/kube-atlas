# Kube Atlas 课程书

10 个部分连成一条线，跟着同一个小程序，从一个进程读到一群集群。共 70 课，现在可以读 70 课。演练从影响开始，自选检查，再判断和复验。

[程序与进程：按下回车以后发生了什么](process-birth.md) · [两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md) · [覆盖与实测](coverage.md)

完整脚本包：[Linux](../../labs/linux/README.md)、[Kubernetes](../../labs/kubernetes/README.md)。

## 第一部分 一个程序怎样跑起来

按下回车以后，内核做了什么？

- [程序与进程：按下回车以后发生了什么](process-birth.md) · 19 分钟
- [系统调用：程序怎样请内核办事](syscall.md) · 32 分钟
- [文件、目录树与挂载：名字怎样变成磁盘上的字节](files-mounts.md) · 28 分钟
- [一个请求怎样到达进程：从网线、协议栈到 read](socket-path.md) · 24 分钟

## 第二部分 容器的本质

怎样让一个进程以为自己独占机器？

- [容器到底是什么：一个被改了视野、限了用量、换了根目录的进程](container-idea.md) · 21 分钟
- [Namespace：同一个问题，内核为什么给出不同的答案](ns-handles.md) · 23 分钟
- [PID Namespace：让一个进程以为自己是 1 号](pid-proc.md) · 18 分钟
- [1 号进程与信号：为什么停一个容器总要等十秒](signals.md) · 26 分钟
- [Mount Namespace：挂载表复制了一份，为什么还会漏到外面](mount-propagation.md) · 22 分钟
- [换一个根目录：从 chroot 到 pivot\_root](root-switch.md) · 22 分钟
- [OverlayFS：很多容器怎样共用同一份文件](overlay-copy.md) · 21 分钟
- [Cgroups：给一组进程记账和设限](cgroup-tree.md) · 22 分钟
- [CPU 限额：为什么机器很闲，容器却很慢](cpu-quota.md) · 25 分钟
- [内存上限与 OOM：退出码 137 是谁留下的](memory-oom.md) · 26 分钟
- [页缓存：不算占用的占用](page-cache.md) · 23 分钟
- [进程数上限：一行脚本怎样拖垮整台机器](pids-limit.md) · 20 分钟
- [把 root 拆开：容器里的 root 为什么改不了时间](capabilities.md) · 21 分钟
- [User Namespace：里面是 root，外面谁也不是](user-ns.md) · 20 分钟
- [亲手拼一个容器：一百行的 box](handmade-container.md) · 26 分钟

学到这里可以接的班：[CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md)、[内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

## 第三部分 从手工到标准

手工拼的容器，怎样变成人人可用的工具？

- [镜像：把整个根目录变成别人能用的一份文件](image-snapshot.md) · 28 分钟
- [运行标准：一个目录加一份 config.json，谁来跑都一样](oci-bundle.md) · 20 分钟
- [runc 的一生：创建和启动，为什么是两件事](runc-life.md) · 22 分钟
- [containerd 与 shim：容器身后的守门人](shim-task.md) · 17 分钟

学到这里可以接的班：[同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md)

## 第四部分 容器网络

关进独立网络的进程，怎样重新和外界通信？

- [Network Namespace 与 veth：给容器接出第一根网线](veth-pair.md) · 25 分钟
- [网桥：宿主机里的一台虚拟交换机](bridge-fdb.md) · 19 分钟
- [Netfilter 与连接跟踪：包穿过内核时要过的五道关](netfilter-conntrack.md) · 24 分钟
- [路由与 NAT：让容器走出这台机器](route-nat.md) · 21 分钟

学到这里可以接的班：[清晨一批节点接连失联，新补的节点却没事](missing-rule.md)

## 第五部分 从一台机器到一个集群

谁来决定程序在哪跑，坏了谁来补？

- [为什么需要编排](why-orchestrate.md) · 26 分钟
- [为什么是 Pod](cri-sandbox.md) · 22 分钟
- [Deployment 与 ReplicaSet：让 notes 不止一份](workload-basics.md) · 17 分钟
- [声明式 API 与对象](declarative-api.md) · 17 分钟
- [一次 apply 的全程](pod-journey.md) · 16 分钟

学到这里可以接的班：[刚报完创建超时，容器名又说被占了](cri-timeout.md)

## 第六部分 让应用互相找得到

实例一直在变，怎样稳定访问？

- [CNI：Pod 的网络是谁接的](cni-ipam.md) · 26 分钟
- [跨主机网络：VXLAN 与 MTU](vxlan-mtu.md) · 19 分钟
- [不封包的方案：直接路由与 BGP](cni-routing.md) · 18 分钟
- [探针：活着不等于能干活](probes.md) · 18 分钟
- [Service：给一群会变的 Pod 一个不变的地址](service-path.md) · 18 分钟
- [四种转发实现：iptables、nftables、IPVS 与 eBPF](service-dataplane.md) · 32 分钟
- [DNS：名字怎样变成地址](dns-path.md) · 23 分钟
- [从集群外进来：Ingress、TLS 与 Gateway API](ingress-tls.md) · 27 分钟
- [网络策略：默认全通，怎样收紧](network-policy.md) · 23 分钟

学到这里可以接的班：[两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md)、[扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md)、[发布 3.8.0 后，订单服务一直在重启](probe-loop.md)、[偶尔有请求正好多等 5 秒](dns-delay.md)、[redis 好好的，加购物车却一直报 500](policy-deny.md)

## 第七部分 配置、数据与变更

怎样升级，数据怎样留下？

- [配置与密钥：把环境差异从镜像里拆出来](config-secret.md) · 29 分钟
- [卷：让数据活得比容器久](volume-mount.md) · 28 分钟
- [持久卷与 CSI：让存储脱离单台机器](pvc-csi.md) · 29 分钟
- [有身份的应用：StatefulSet、稳定身份与边界](stateful-identity.md) · 27 分钟
- [每台一个与跑完就走：DaemonSet、Job 与 CronJob](daemon-job.md) · 27 分钟
- [滚动发布：新旧交替，不丢请求，坏版本停在半路](rollout.md) · 23 分钟
- [自动伸缩与中断预算：跟上流量，守住底线](hpa-pdb.md) · 25 分钟

学到这里可以接的班：[卷已经绑好了，报表缓存还是排不上节点](pvc-pending.md)、[wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)、[发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

## 第八部分 控制面与节点深潜

一次 apply 背后，每个组件怎样工作？

- [认证：API Server 怎么知道你是谁](api-authn.md) · 37 分钟
- [鉴权：给 alice 刚好够用的权限](api-rbac.md) · 25 分钟
- [准入：请求被改写和拒绝的地方](api-admission.md) · 34 分钟
- [Raft：几台机器怎样对一件事达成一致](raft.md) · 26 分钟
- [etcd 怎样存下每一次修改](etcd-storage.md) · 21 分钟
- [Watch：怎样不漏掉任何一次变化](etcd-watch.md) · 21 分钟
- [Informer：控制器的耳朵](informer.md) · 30 分钟
- [控制循环：看一眼，补一点，再看一眼](controllers.md) · 24 分钟
- [调度器：给 Pod 找一台机器](scheduler.md) · 21 分钟
- [让 Pod 去该去的地方](scheduling-policy.md) · 22 分钟
- [kubelet：把一行字变成一个进程](kubelet-sync.md) · 32 分钟
- [申请与上限：YAML 里的四个数去了哪里](pod-qos.md) · 24 分钟
- [控制面也会坏，坏了以后还剩什么](control-plane-ha.md) · 27 分钟

学到这里可以接的班：[内存还空着一大半，扩出来的副本却排不上](pending-fit.md)、[多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)、[新租户刚上线，生产写入就开始大面积 503](priority-chain.md)

## 第九部分 扩展 Kubernetes

内置能力不够用时，怎样长出新能力？

- [CRD：给 API 增加一种对象](crd.md) · 30 分钟
- [Operator：把运维经验写成控制器](operator.md) · 39 分钟
- [服务网格：Sidecar 怎样接管流量](mesh-dataplane.md) · 36 分钟
- [网格的控制面：规则怎样变成代理配置](mesh-control.md) · 31 分钟
- [更硬的边界：gVisor 与 Kata](secure-runtime.md) · 26 分钟

## 第十部分 让集群长期运转

机器和集群本身出了问题，怎么办？

- [节点压力与驱逐：机器自己撑不住的时候](node-pressure.md) · 49 分钟
- [用数字描述好不好：指标、直方图与错误预算](observe-slo.md) · 30 分钟
- [升级、证书与备份：给跑着的集群动手术](cluster-ops.md) · 29 分钟
- [管理很多个集群：上面再加一层，还是那个循环](management-plane.md) · 23 分钟

学到这里可以接的班：[DiskPressure 在三台渲染节点之间来回跳](disk-pressure.md)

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

内容版本：`24dbe6edaab80f62d8c8ce7a1f830215cd7c10e03fcc0b96670457b13b804ba3`。

</details>

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
