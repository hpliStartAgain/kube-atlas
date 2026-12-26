# 学习路线

整门课是一条线，从头往下读就行。[课程页](https://hplistartagain.github.io/kube-atlas/#/courses)记着读到哪里；[课程书](curriculum/README.md)是同一份内容的 Markdown 版。标为「正在写」的课，链接打开后会说明还没写好。

- 第一次来：从[第一课](https://hplistartagain.github.io/kube-atlas/#/learn/process-birth)开始，不需要 Linux 或 Kubernetes 基础。
- 手上有故障：先看[按故障回来查课](#按故障回来查课)，或者从[症状表](#按症状速查全部-17-案)里找一个相似的现场练手。
- 学过一部分：直接打开那部分末尾的值班，接不住时再回来读课。

## 十部分

notes 是贯穿全课的主角，一个三十来行的记事服务。每一部分都从它遇到的一个新麻烦开始。

| 部分 | 这一部分在回答什么 | 读完以后能做到 | 学到这里可以接的班 |
| --- | --- | --- | --- |
| 一、一个程序怎样跑起来（4 课） | 按下回车以后，内核做了什么？ | 说清一条命令从回车到退出经过了什么，知道文件、挂载和 socket 各是什么。 | — |
| 二、容器的本质（15 课） | 怎样让一个进程以为自己独占机器？ | 用内核自带的能力拼出一个容器，并说清它隔开了什么、没隔开什么。 | [CPU 只用了三成，p99 为什么快到 2 秒？](https://hplistartagain.github.io/kube-atlas/#/case/cpu-latency)<br>[内存没到上限，图片 worker 却隔一阵就重启](https://hplistartagain.github.io/kube-atlas/#/case/oom-restart) |
| 三、从手工到标准（4 课） | 手工拼的容器，怎样变成人人可用的工具？ | 看懂镜像、runc、containerd 和 shim 各管哪一段。 | [同一个镜像标签，为什么只有一半副本拉得下来？](https://hplistartagain.github.io/kube-atlas/#/case/pull-fail) |
| 四、容器网络（4 课） | 关进独立网络的进程，怎样重新和外界通信？ | 沿 veth、网桥、路由和 NAT 逐跳跟一个包。 | [清晨一批节点接连失联，新补的节点却没事](https://hplistartagain.github.io/kube-atlas/#/case/missing-rule) |
| 五、从一台机器到一个集群（5 课） | 谁来决定程序在哪跑，坏了谁来补？ | 说清 Pod、Deployment 和一次 `apply` 里每个角色做了什么。 | [刚报完创建超时，容器名又说被占了](https://hplistartagain.github.io/kube-atlas/#/case/cri-timeout) |
| 六、让应用互相找得到（9 课） | 实例一直在变，怎样稳定访问？ | 判断一次访问断在名字解析、Service 转发、策略还是后端。 | [两个 Pod 都是 Ready，为什么首页还打不开？](https://hplistartagain.github.io/kube-atlas/#/case/service-selector)<br>[扩容后，只有 node-b 上的新 Pod 一直起不来](https://hplistartagain.github.io/kube-atlas/#/case/cni-fail)<br>[发布 3.8.0 后，订单服务一直在重启](https://hplistartagain.github.io/kube-atlas/#/case/probe-loop)<br>[偶尔有请求正好多等 5 秒](https://hplistartagain.github.io/kube-atlas/#/case/dns-delay)<br>[redis 好好的，加购物车却一直报 500](https://hplistartagain.github.io/kube-atlas/#/case/policy-deny) |
| 七、配置、数据与变更（7 课） | 怎样升级，数据怎样留下？ | 改配置、换版本、扩副本时，知道数据和流量会怎样。 | [卷已经绑好了，报表缓存还是排不上节点](https://hplistartagain.github.io/kube-atlas/#/case/pvc-pending)<br>[wiki 升级了 22 分钟，新 Pod 还没建起来](https://hplistartagain.github.io/kube-atlas/#/case/mount-fail)<br>[发布等了 18 分钟，线上还是旧版本](https://hplistartagain.github.io/kube-atlas/#/case/rollout-stuck) |
| 八、控制面与节点深潜（13 课） | 一次 apply 背后，每个组件怎样工作？ | 从请求进入 API server，一直跟到节点上的进程和 cgroup。 | [内存还空着一大半，扩出来的副本却排不上](https://hplistartagain.github.io/kube-atlas/#/case/pending-fit)<br>[多个服务同时报错，值班的 kubectl 也开始超时](https://hplistartagain.github.io/kube-atlas/#/case/api-storm)<br>[新租户刚上线，生产写入就开始大面积 503](https://hplistartagain.github.io/kube-atlas/#/case/priority-chain) |
| 九、扩展 Kubernetes（5 课） | 内置能力不够用时，怎样长出新能力？ | 看懂 CRD、Operator、服务网格和安全运行时各在哪里接入。 | — |
| 十、让集群长期运转（4 课） | 机器和集群本身出了问题，怎么办？ | 处理节点压力，用指标描述好坏，升级、备份并管理多个集群。 | [DiskPressure 在三台渲染节点之间来回跳](https://hplistartagain.github.io/kube-atlas/#/case/disk-pressure) |

## 按故障回来查课

课程页末尾和首页海图用的是同一份清单。每一行按建议的阅读先后排列。

| 遇到什么 | 回来读 | 拿来练手 |
| --- | --- | --- |
| **进程和文件不对劲**<br>进程列表、文件或根目录，和你以为的不一样。 | [程序与进程](https://hplistartagain.github.io/kube-atlas/#/learn/process-birth)、[文件、目录树与挂载](https://hplistartagain.github.io/kube-atlas/#/learn/files-mounts)、[Namespace](https://hplistartagain.github.io/kube-atlas/#/learn/ns-handles)、[PID Namespace](https://hplistartagain.github.io/kube-atlas/#/learn/pid-proc)、[1 号进程与信号](https://hplistartagain.github.io/kube-atlas/#/learn/signals)、[Mount Namespace 与挂载传播](https://hplistartagain.github.io/kube-atlas/#/learn/mount-propagation)、[换一个根目录](https://hplistartagain.github.io/kube-atlas/#/learn/root-switch)、[OverlayFS](https://hplistartagain.github.io/kube-atlas/#/learn/overlay-copy) | — |
| **容器建不起来**<br>请求发到了节点上，业务进程却一直没有出现。 | [kubelet](https://hplistartagain.github.io/kube-atlas/#/learn/kubelet-sync)、[为什么是 Pod](https://hplistartagain.github.io/kube-atlas/#/learn/cri-sandbox)、[CNI](https://hplistartagain.github.io/kube-atlas/#/learn/cni-ipam)、[镜像](https://hplistartagain.github.io/kube-atlas/#/learn/image-snapshot)、[containerd 与 shim](https://hplistartagain.github.io/kube-atlas/#/learn/shim-task)、[runc](https://hplistartagain.github.io/kube-atlas/#/learn/runc-life) | [刚报完创建超时，容器名又说被占了](https://hplistartagain.github.io/kube-atlas/#/case/cri-timeout)<br>[扩容后，只有 node-b 上的新 Pod 一直起不来](https://hplistartagain.github.io/kube-atlas/#/case/cni-fail)<br>[同一个镜像标签，为什么只有一半副本拉得下来？](https://hplistartagain.github.io/kube-atlas/#/case/pull-fail) |
| **请求不通，偶尔超时**<br>直连 Pod 是好的，换成服务名就失败，或者时好时坏。 | [Service](https://hplistartagain.github.io/kube-atlas/#/learn/service-path)、[DNS](https://hplistartagain.github.io/kube-atlas/#/learn/dns-path)、[网络策略](https://hplistartagain.github.io/kube-atlas/#/learn/network-policy)、[路由与 NAT](https://hplistartagain.github.io/kube-atlas/#/learn/route-nat)、[Netfilter 与连接跟踪](https://hplistartagain.github.io/kube-atlas/#/learn/netfilter-conntrack) | [两个 Pod 都是 Ready，为什么首页还打不开？](https://hplistartagain.github.io/kube-atlas/#/case/service-selector)<br>[偶尔有请求正好多等 5 秒](https://hplistartagain.github.io/kube-atlas/#/case/dns-delay)<br>[redis 好好的，加购物车却一直报 500](https://hplistartagain.github.io/kube-atlas/#/case/policy-deny)<br>[清晨一批节点接连失联，新补的节点却没事](https://hplistartagain.github.io/kube-atlas/#/case/missing-rule) |
| **副本排不上，发布走不完**<br>Pod 一直等着，新版本卡在半路。 | [Deployment 与 ReplicaSet](https://hplistartagain.github.io/kube-atlas/#/learn/workload-basics)、[调度框架](https://hplistartagain.github.io/kube-atlas/#/learn/scheduler)、[让 Pod 去该去的地方](https://hplistartagain.github.io/kube-atlas/#/learn/scheduling-policy)、[探针](https://hplistartagain.github.io/kube-atlas/#/learn/probes)、[滚动发布](https://hplistartagain.github.io/kube-atlas/#/learn/rollout) | [内存还空着一大半，扩出来的副本却排不上](https://hplistartagain.github.io/kube-atlas/#/case/pending-fit)<br>[发布 3.8.0 后，订单服务一直在重启](https://hplistartagain.github.io/kube-atlas/#/case/probe-loop)<br>[发布等了 18 分钟，线上还是旧版本](https://hplistartagain.github.io/kube-atlas/#/case/rollout-stuck) |
| **变慢，或突然被杀**<br>节点还有空闲，容器却慢下来，甚至重启了。 | [Cgroups](https://hplistartagain.github.io/kube-atlas/#/learn/cgroup-tree)、[CPU 限额](https://hplistartagain.github.io/kube-atlas/#/learn/cpu-quota)、[内存上限与 OOM](https://hplistartagain.github.io/kube-atlas/#/learn/memory-oom)、[页缓存](https://hplistartagain.github.io/kube-atlas/#/learn/page-cache)、[进程数与 fork 炸弹](https://hplistartagain.github.io/kube-atlas/#/learn/pids-limit)、[requests 与 limits 怎样落到 cgroup](https://hplistartagain.github.io/kube-atlas/#/learn/pod-qos) | [CPU 只用了三成，p99 为什么快到 2 秒？](https://hplistartagain.github.io/kube-atlas/#/case/cpu-latency)<br>[内存没到上限，图片 worker 却隔一阵就重启](https://hplistartagain.github.io/kube-atlas/#/case/oom-restart) |
| **很多服务一起出错**<br>连 kubectl 都开始超时，几个团队同时来问。 | [准入](https://hplistartagain.github.io/kube-atlas/#/learn/api-admission)、[etcd 怎样存下每一次修改](https://hplistartagain.github.io/kube-atlas/#/learn/etcd-storage)、[Watch](https://hplistartagain.github.io/kube-atlas/#/learn/etcd-watch)、[控制循环](https://hplistartagain.github.io/kube-atlas/#/learn/controllers)、[控制面多副本与选主](https://hplistartagain.github.io/kube-atlas/#/learn/control-plane-ha)、[用数字描述好不好](https://hplistartagain.github.io/kube-atlas/#/learn/observe-slo) | [多个服务同时报错，值班的 kubectl 也开始超时](https://hplistartagain.github.io/kube-atlas/#/case/api-storm)<br>[新租户刚上线，生产写入就开始大面积 503](https://hplistartagain.github.io/kube-atlas/#/case/priority-chain) |
| **卷挂不上，磁盘写满**<br>PVC 已经绑定，Pod 还在等；或者节点开始往外赶人。 | [有身份的应用](https://hplistartagain.github.io/kube-atlas/#/learn/stateful-identity)、[持久卷与 CSI](https://hplistartagain.github.io/kube-atlas/#/learn/pvc-csi)、[卷](https://hplistartagain.github.io/kube-atlas/#/learn/volume-mount)、[节点压力与驱逐](https://hplistartagain.github.io/kube-atlas/#/learn/node-pressure) | [卷已经绑好了，报表缓存还是排不上节点](https://hplistartagain.github.io/kube-atlas/#/case/pvc-pending)<br>[wiki 升级了 22 分钟，新 Pod 还没建起来](https://hplistartagain.github.io/kube-atlas/#/case/mount-fail)<br>[DiskPressure 在三台渲染节点之间来回跳](https://hplistartagain.github.io/kube-atlas/#/case/disk-pressure) |

## 按症状速查全部 17 案

先写下两个可能的解释，再想下一条命令要出现什么结果，才能排除其中一个。修好以后，复盘里会列出这一案用到的课。

| 现场症状 | 案例 | 读法 |
| --- | --- | --- |
| 请求不通或偶发超时 | [两个 Pod 都是 Ready，为什么首页还打不开？](https://hplistartagain.github.io/kube-atlas/#/case/service-selector) | [课程书](curriculum/service-selector.md) |
| 请求不通或偶发超时 | [偶尔有请求正好多等 5 秒](https://hplistartagain.github.io/kube-atlas/#/case/dns-delay) | [课程书](curriculum/dns-delay.md) |
| 请求不通或偶发超时 | [redis 好好的，加购物车却一直报 500](https://hplistartagain.github.io/kube-atlas/#/case/policy-deny) | [课程书](curriculum/policy-deny.md) |
| 请求不通或偶发超时 | [清晨一批节点接连失联，新补的节点却没事](https://hplistartagain.github.io/kube-atlas/#/case/missing-rule) | [课程书](curriculum/missing-rule.md) |
| 新 Pod 起不来 | [内存还空着一大半，扩出来的副本却排不上](https://hplistartagain.github.io/kube-atlas/#/case/pending-fit) | [课程书](curriculum/pending-fit.md) |
| 新 Pod 起不来 | [同一个镜像标签，为什么只有一半副本拉得下来？](https://hplistartagain.github.io/kube-atlas/#/case/pull-fail) | [课程书](curriculum/pull-fail.md) |
| 新 Pod 起不来 | [刚报完创建超时，容器名又说被占了](https://hplistartagain.github.io/kube-atlas/#/case/cri-timeout) | [课程书](curriculum/cri-timeout.md) |
| 新 Pod 起不来 | [扩容后，只有 node-b 上的新 Pod 一直起不来](https://hplistartagain.github.io/kube-atlas/#/case/cni-fail) | [课程书](curriculum/cni-fail.md) |
| 反复重启或响应变慢 | [CPU 只用了三成，p99 为什么快到 2 秒？](https://hplistartagain.github.io/kube-atlas/#/case/cpu-latency) | [课程书](curriculum/cpu-latency.md) |
| 反复重启或响应变慢 | [内存没到上限，图片 worker 却隔一阵就重启](https://hplistartagain.github.io/kube-atlas/#/case/oom-restart) | [课程书](curriculum/oom-restart.md) |
| 反复重启或响应变慢 | [发布 3.8.0 后，订单服务一直在重启](https://hplistartagain.github.io/kube-atlas/#/case/probe-loop) | [课程书](curriculum/probe-loop.md) |
| 发布或存储卡住 | [发布等了 18 分钟，线上还是旧版本](https://hplistartagain.github.io/kube-atlas/#/case/rollout-stuck) | [课程书](curriculum/rollout-stuck.md) |
| 发布或存储卡住 | [卷已经绑好了，报表缓存还是排不上节点](https://hplistartagain.github.io/kube-atlas/#/case/pvc-pending) | [课程书](curriculum/pvc-pending.md) |
| 发布或存储卡住 | [wiki 升级了 22 分钟，新 Pod 还没建起来](https://hplistartagain.github.io/kube-atlas/#/case/mount-fail) | [课程书](curriculum/mount-fail.md) |
| 发布或存储卡住 | [DiskPressure 在三台渲染节点之间来回跳](https://hplistartagain.github.io/kube-atlas/#/case/disk-pressure) | [课程书](curriculum/disk-pressure.md) |
| 多个服务同时失败 | [多个服务同时报错，值班的 kubectl 也开始超时](https://hplistartagain.github.io/kube-atlas/#/case/api-storm) | [课程书](curriculum/api-storm.md) |
| 多个服务同时失败 | [新租户刚上线，生产写入就开始大面积 503](https://hplistartagain.github.io/kube-atlas/#/case/priority-chain) | [课程书](curriculum/priority-chain.md) |

## 对照实测

[实测回放](curriculum/README.md#实测回放)收着 15 组原始观察，每组说明环境、版本和清理方法。读课时可以这样对照：

| 正在读 | 对照哪一组 |
| --- | --- |
| 容器的本质 | [进程成了 PID 1，/proc 变了吗](curriculum/observation-linux-pid-proc.md)<br>[改了 merged，lower 里还剩什么](curriculum/observation-linux-overlay-copy.md)<br>[同样计算 2 秒，CPU 时间去了哪里](curriculum/observation-linux-cpu-quota.md)<br>[只有一个进程，pids.current 在数什么](curriculum/observation-linux-pids-count.md)<br>[同样 8 MiB，anon 和 file 怎么记账](curriculum/observation-linux-memory-kinds.md)<br>[把文件层、进程和私有网络接起来](curriculum/observation-linux-container-stack.md) |
| 从手工到标准 | [进程退出以后，runc 还保留什么](curriculum/observation-linux-runc-life.md)<br>[版本命令分别问到了谁](curriculum/observation-linux-runtime-versions.md) |
| 容器网络 | [关闭桥端口后，再发同一个 ping](curriculum/observation-linux-veth-bridge.md) |
| 从一台机器到一个集群 | [从 Pod UID 追到节点进程与限额](curriculum/observation-k8s-cri-task-cgroup.md) |
| 让应用互相找得到 | [两个 Pod 都 Ready，再看 Service 选中了谁](curriculum/observation-k8s-service-selector.md)<br>[端点 Ready，还要对照目标端口](curriculum/observation-k8s-service-targetport.md)<br>[不 Ready 的 Pod，直连还能回包吗](curriculum/observation-k8s-readiness.md) |
| 配置、数据与变更 | [请求成功了，最新发布完成了吗](curriculum/observation-k8s-rollout-stall.md) |
| 控制面与节点深潜 | [Pending 时，先确认 Pod 绑定了吗](curriculum/observation-k8s-pending-selector.md) |

读数只对各组列出的环境和版本成立。分别读取的几项数据不是同一时刻的快照，不能拿来推算先后耗时。

网页操作与实验包的运行方法见[使用指南](guide.md)，每课的来源与实测对应关系见[覆盖表](curriculum/coverage.md)。
