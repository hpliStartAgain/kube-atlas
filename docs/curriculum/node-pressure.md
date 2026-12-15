# 节点压力与驱逐

分清节点心跳、租约与 node controller 的失联判定，理解 kubelet 驱逐信号、阈值与排序规则，以及污点容忍的 300 秒窗口，把驱逐与 OOM、重启区分开。

从 API 对象到请求成功 · 第 14 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/node-pressure) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubelet | 资源信号采样于何时 |
| Node 状态与 Lease | 条件与续约是否同一时刻 |
| node lifecycle 控制器 | 失联判定依据是什么 |
| 驱逐信号 | 哪项资源达到阈值 |
| Pod QoS 与优先级 | 用量与请求如何比较 |
| 污点与容忍 | 效果作用于哪类对象 |

## 本课问题

节点 NotReady 或磁盘不足时，哪些 Pod 先被驱逐，时间窗口有多长？

## 步骤 1：读节点条件与可分配资源

节点健康由条件表达，资源账本由 allocatable 表达。先读两者建立基线。

### 操作

```bash
kubectl describe node <node-name>
kubectl get node <node-name> -o jsonpath='{.status.conditions}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Conditions: Ready=True, MemoryPressure=False, DiskPressure=False, PIDPressure=False
Allocatable: cpu 1900m, memory 3Gi（教学推演样例，以实际节点为准）
```

Ready 表示节点可接收 Pod；MemoryPressure、DiskPressure、PIDPressure 表示 kubelet 检测到对应资源压力。allocatable 是容量减去系统预留与驱逐预留，调度按它计算。输出为教学推演样例。

</details>

## 步骤 2：读心跳与租约

节点失联的判定依赖心跳。区分状态更新与 Lease 两条心跳，才能读懂 NotReady 的时间线。

### 操作

```bash
kubectl get leases -n kube-node-lease
kubectl get node <node-name> -o jsonpath='{.status.conditions[?(@.type=="Ready")].lastHeartbeatTime}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
lease/<node-name> 持有者为对应节点，renewTime 近期
lastHeartbeatTime 近期
（教学推演样例）
```

节点心跳有两种：Node .status 更新（nodeStatusUpdateFrequency 参数参考默认 10 秒）与 kube-node-lease 命名空间里以节点命名的 Lease，由 kubelet 创建并周期性续约。node controller 在 node-monitor-grace-period（参数参考默认 50 秒）内未收到心跳，把 Ready 置为 False（失联时为 Unknown），并打上 not-ready 或 unreachable 污点。实际值以集群配置为准。输出为教学推演样例。

</details>

## 步骤 3：读驱逐信号与历史驱逐事件

压力驱逐由 kubelet 本地触发，与节点失联是两条路径。历史事件是最直接的证据。

### 操作

```bash
kubectl get events -A --field-selector reason=Evicted
kubectl get pods -A -o jsonpath='{range .items[?(@.status.reason=="Evicted")]}{.metadata.namespace}/{.metadata.name}: {.status.message}{"\n"}{end}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（健康集群无 Evicted 事件；教学推演样例：若有则消息含 The node had condition: [DiskPressure] 或 memory.available 阈值说明）
```

kubelet 的驱逐信号包括 memory.available（容量减 workingSet）、nodefs.available、nodefs.inodesFree、imagefs.available、imagefs.inodesFree。默认硬阈值：memory.available&lt;100Mi（Linux）、nodefs.available&lt;10%、imagefs.available&lt;15%、nodefs.inodesFree&lt;5%、imagefs.inodesFree&lt;5%；任一参数被修改后其余默认不再自动套用。memory.available 用 cgroup 的 workingSet 而非 free 命令。输出为教学推演样例。

</details>

## 步骤 4：对照驱逐排序规则

『谁先被驱逐』有明确排序，不是按 QoS 名字直觉。用规则对照具体 Pod。

### 先预测

内存压力触发驱逐时，先预测哪类 Pod 更可能先被驱逐？

1. BestEffort 永远第一个被驱逐，与优先级无关
2. 用量最高的 Guaranteed Pod
3. 最近创建的那个 Pod，按时间排序
4. 超 requests 的低优先级 Burstable

### 操作

```bash
kubectl get pods -A -o custom-columns='NS:.metadata.namespace,NAME:.metadata.name,QOS:.status.qosClass,PRIORITY:.spec.priority'
kubectl get pods -A -o jsonpath='{range .items[*]}{.metadata.name}: requests={.spec.containers[0].resources.requests}{"\n"}{end}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（教学推演样例：列出各 Pod 的 QoS、优先级与 requests，用于排序对照）
```

kubelet 排序依次看：用量是否超过 requests、Pod 优先级、用量相对 requests 的程度。超过 requests 的 BestEffort 与 Burstable 先被驱逐，按优先级再按超出量排序；Guaranteed 与用量低于 requests 的 Burstable 最后按优先级驱逐。官方文档明确：kubelet 不用 QoS 类本身决定顺序，QoS 只是 requests/limits 配置的反映。输出为教学推演样例。

答案：第 4 项。

排序第一键是『用量是否超过 requests』，第二键是优先级。超过 requests 的低优先级 Burstable 会先于高优先级 BestEffort 被驱逐；Guaranteed 与用量低于 requests 的 Burstable 排在最后。如何区分其他选项：BestEffort 的 requests 为 0，用量通常超过 requests，所以经常靠前，但『永远第一』不成立，优先级可以改变顺序；Guaranteed 用量再高也排在超过 requests 的 Pod 之后；创建时间不在排序键里。验证方法是对照各 Pod 的 requests、实际用量与优先级。

</details>

## 步骤 5：分清失联驱逐与压力驱逐的时间窗口

两条驱逐路径的时间窗口不同，值班要能分别估算影响。

### 操作

```bash
kubectl get pod <pod-name> -o jsonpath='{.spec.tolerations}'
kubectl get node <node-name> -o jsonpath='{.spec.taints}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
tolerations: node.kubernetes.io/not-ready 与 unreachable，effect NoExecute，tolerationSeconds 300（默认自动添加）
（教学推演样例）
```

节点失联路径：node controller 打 not-ready/unreachable 的 NoExecute 污点，未显式设置容忍的 Pod 自动获得 tolerationSeconds=300 的容忍，即失联后约 5 分钟才被控制器驱逐；DaemonSet Pod 对这两种污点默认无限容忍。压力路径：kubelet 本地达到驱逐阈值即驱逐，不等待失联窗口。NoSchedule 污点只阻止新绑定，NoExecute 才驱逐已运行 Pod。输出为教学推演样例。

</details>

## 原理深读

### 心跳、grace period 与污点的时间线

kubelet 以两种心跳上报健康：Node .status 更新（nodeStatusUpdateFrequency 参数参考默认 10 秒，状态变化或到期时上报）与 kube-node-lease 命名空间的 Lease 对象（kubelet 创建并周期性续约，租约时长由 nodeLeaseDurationSeconds 设置）。Lease 把高频心跳从 Node 对象解耦，减轻 API 与 etcd 负担。

node controller 以 node-monitor-period（参数参考默认 5 秒）检查心跳，超过 node-monitor-grace-period（参数参考默认 50 秒）未收到则把 Ready 置 False（网络分区时为 Unknown），并打上 node.kubernetes.io/not-ready 或 unreachable 污点，effect 为 NoExecute。

DefaultTolerationSeconds 准入默认为 Pod 添加这两种污点的 300 秒容忍，因此失联后约 5 分钟 Pod 才被控制器驱逐；显式设置容忍会覆盖默认，DaemonSet Pod 默认无限容忍。

压力驱逐是另一条路径：kubelet 本地监测驱逐信号，达到阈值即驱逐，不依赖失联窗口。时间线数值均为参数参考默认，实际集群可能调整，排障时先读配置再估算。反例：把 NotReady 立即等同于 Pod 被删（还有容忍窗口）；把压力驱逐归因于 node controller。

### 驱逐信号、排序与 QoS 的真实边界

驱逐信号与计算：memory.available = capacity - workingSet（来自 cgroup，不是 free 命令）；nodefs.available/inodesFree 来自节点根文件系统；imagefs.available/inodesFree 来自镜像与容器可写层文件系统。

默认硬阈值 memory.available&lt;100Mi（Linux）、nodefs.available&lt;10%、imagefs.available&lt;15%、nodefs.inodesFree&lt;5%、imagefs.inodesFree&lt;5%；修改任一参数后其余默认不再自动套用。软阈值可配宽限期，超过宽限期才驱逐。驱逐前 kubelet 先尝试回收：终止已退出容器、清理无用镜像，回收不足才驱逐 Pod。

排序三键：用量是否超过 requests、Pod 优先级、用量相对 requests 的程度；官方明确 QoS 类本身不是排序键，Guaranteed 与用量低于 requests 的 Burstable 最后驱逐。

驱逐是删除 Pod（状态 Failed、reason Evicted），控制器会在别处重建，与容器 OOMKilled（exitCode 137、原地重启）是不同机制。inode 耗尽与磁盘容量耗尽都触发 DiskPressure，df 正常但 inodes 满同样驱逐。反例：把 Evicted 当 OOM 去调内存 limits；用 free 判断 memory.available；认为 BestEffort 永远先死；忽略 inode 只查容量。

## 迁移练习

Pod 状态 Failed、reason Evicted，消息为 The node had condition: \[DiskPressure\]。最有区分度的下一步检查是什么？

1. 查节点文件系统容量与 inode 及驱逐事件
2. 检查容器 lastState 的 exitCode 是否 137
3. 原地重启该 Pod 的容器并观察
4. 扩容该 Pod 使用的 PVC 容量

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

Evicted 加 DiskPressure 把原因定位到节点文件系统压力：查 df 与 inode 使用、kubelet 驱逐事件与阈值配置，才能区分容量耗尽与 inode 耗尽、nodefs 与 imagefs。其他选项何时再考虑：exitCode 137 对应容器 OOMKilled，是原地重启而非删除 Pod，当状态是 CrashLoopBackOff 且 lastState 为 OOMKilled 时再查；原地重启不解决节点压力，Pod 会再次被驱逐；PVC 扩容针对存储卷容量，与节点根文件系统压力无关，除非压力恰由该卷所在文件系统引起且已确认归属。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

磁盘字节充足，为什么仍可能有压力？

Linux 节点仅观察 nodefs。分别比较可用字节与空闲 inode 是否越过已配置的硬阈值。其他驱逐信号正常，状态更新已收敛。

| 组别 | 可用字节 | 空闲 inode | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 高于硬阈值 | 高于硬阈值 | 字节与 inode 均未触发压力 | 这两项信号都未越过阈值，固定前提下不会由 nodefs 触发 DiskPressure。不能推广到其他文件系统。 | 将 nodefs 的可用字节和空闲 inode 与各自阈值逐项对照，确认采样文件系统一致。 |
| B | 高于硬阈值 | 低于硬阈值 | 字节充足，inode 触发压力 | inode 不足也能触发 DiskPressure。只看磁盘容量会漏掉独立的元数据资源约束。 | 核对 nodefs.inodesFree 与阈值，同时读取同一文件系统的可用字节和节点压力条件。 |
| C | 低于硬阈值 | 高于硬阈值 | 字节不足，inode 尚充足 | nodefs 可用字节越过硬阈值即可触发 DiskPressure，不要求 inode 同时不足。 | 核对 nodefs.available 与阈值，并对照同一采样时刻的 inode 余量与压力条件。 |
| D | 低于硬阈值 | 低于硬阈值 | 字节与 inode 同时触发压力 | 同一压力条件可由两项信号共同触发。回收字节后若 inode 仍不足，压力仍可能持续。 | 分别记录两项阈值缺口和压力更新时间，避免只凭 DiskPressure 条件反推唯一原因。 |

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 只读权限即可；本实验不创建对象、不制造压力。节点侧 kubelet 配置读取为可选且需单独授权。停止条件：无可用节点或权限不足时记录并停止。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl get nodes -o wide
kubectl describe node <node-name>
kubectl get node <node-name> -o jsonpath='{.status.conditions}'
kubectl get leases -n kube-node-lease
kubectl get events -A --field-selector reason=Evicted
kubectl get pods -A -o custom-columns='NS:.metadata.namespace,NAME:.metadata.name,QOS:.status.qosClass,PRIORITY:.spec.priority'
kubectl get pod <pod-name> -o jsonpath='{.spec.tolerations}'
```

预期与验证：读到节点条件、allocatable、Lease 续约时间、QoS 与优先级分布、默认 300 秒容忍；健康集群无 Evicted 事件。将观测到的 requests/limits 与 QoS 对照，验证 Guaranteed/Burstable/BestEffort 的判定规则。

## 清理

本实验全程只读，不创建对象，无需清理；若执行了可选节点侧读取，确认未写入任何文件。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课命令输出（条件、租约、事件、容忍）为教学推演样例，未在真实集群执行；心跳与 grace period 默认值、驱逐信号公式与硬阈值默认、排序三键与 QoS 非排序键、300 秒默认容忍与 DaemonSet 无限容忍均依据所引官方文档与参数参考。配套现场实验未制造节点压力，相关观察以本课只读 lab 在读者自有环境核对为准。

- [Kubernetes 文档：节点（心跳与 node controller）](<https://kubernetes.io/docs/concepts/architecture/nodes/>)
- [Kubernetes 文档：节点压力驱逐](<https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/>)
- [Kubernetes 文档：污点与容忍](<https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/>)
- [Kubernetes 文档：Pod QoS 类](<https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/>)
- [Kubernetes 参数参考：kube-controller-manager](<https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/>)
- [Kubernetes 参数参考：kubelet](<https://kubernetes.io/docs/reference/command-line-tools-reference/kubelet/>)
- [Kubernetes API 参考：KubeletConfiguration v1beta1](<https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/>)

## 关联课程与演练

- [disk-pressure](disk-pressure.md)
- [oom-restart](oom-restart.md)
- [scheduler](scheduler.md)
- [kubelet-sync](kubelet-sync.md)
- [memory-oom](memory-oom.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
