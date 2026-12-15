<a id="节点压力与驱逐"></a>

# 节点有压力，先读条件和时间

把 Ready、Lease、资源信号和 Pod 事件放到同一时间线上，再比较压力驱逐与失联后的污点处理。用 requests、用量和优先级判断排序，分别核对磁盘字节与 inode。

## 本课问题

Pod 被标成 Evicted，或者节点迟迟没有心跳，分别该沿哪一条路径查？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/node-pressure) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读节点条件与可分配资源"></a>

## 步骤 1：记录节点条件和 allocatable

先确定节点报告了哪些条件，再记录调度可使用的资源账本。健康状态与剩余可调度额度需要分开读。

### 操作

```bash
kubectl describe node <node-name>
kubectl get node <node-name> -o jsonpath='{.status.conditions}'
```

<details>
<summary>看输出与解释</summary>

```text
Conditions: Ready=True, MemoryPressure=False, DiskPressure=False, PIDPressure=False
Allocatable: cpu 1900m, memory 3Gi（教学推演样例，以实际节点为准）
```

样例中 Ready=True，MemoryPressure、DiskPressure、PIDPressure 都是 False，allocatable 为 cpu 1900m、memory 3Gi。它们是一份教学状态，不是本次采集。

Ready 是节点就绪条件，还需结合禁调度、污点与其他过滤条件判断能否接收新 Pod。压力条件来自 kubelet 的相应资源检查。allocatable 由容量扣除系统与驱逐等预留形成，调度再结合已计入的 requests 判断，不等于实时空闲量。

</details>

<a id="步骤-2读心跳与租约"></a>

## 步骤 2：按时间核对 Node 状态和 Lease

读取两条心跳的时间与来源，区分节点明确报告未就绪，还是控制面已经收不到更新。

### 操作

```bash
kubectl get leases -n kube-node-lease
kubectl get node <node-name> -o jsonpath='{.status.conditions[?(@.type=="Ready")].lastHeartbeatTime}'
```

<details>
<summary>看输出与解释</summary>

```text
lease/<node-name> 持有者为对应节点，renewTime 近期
lastHeartbeatTime 近期
（教学推演样例）
```

Node .status 与 kube-node-lease 中的 Lease 都用于节点健康判断。Lease 由 kubelet 按节点名称创建并续约。命令的默认 Lease 表未必直接列出 renewTime，教学摘要中的近期续约仍需读实际字段确认。

nodeStatusUpdateFrequency 的参数参考默认是 10 秒，具体状态提交与租约周期应按配置核对。node controller 在 node-monitor-grace-period 默认 50 秒内持续未收到心跳时，可将 Ready 判为 Unknown，并据状态添加 unreachable 等污点。Ready=False 则也可能由节点明确上报未就绪，不能把两者的来源混为一谈。

</details>

<a id="步骤-3读驱逐信号与历史驱逐事件"></a>

## 步骤 3：从 Evicted 记录找资源信号

先读已有事件与 Pod status.message，判断是节点内存、文件系统字节还是 inode 信号。这个练习不制造压力。

### 操作

```bash
kubectl get events -A --field-selector reason=Evicted
kubectl get pods -A -o jsonpath='{range .items[?(@.status.reason=="Evicted")]}{.metadata.namespace}/{.metadata.name}: {.status.message}{"\n"}{end}'
```

<details>
<summary>看输出与解释</summary>

```text
（健康集群无 Evicted 事件；教学推演样例：若有则消息含 The node had condition: [DiskPressure] 或 memory.available 阈值说明）
```

健康集群可能查不到 Evicted 事件，教学消息示意包括 DiskPressure 或 memory.available 的阈值。事件可能过期，空结果也不能证明历史上从未驱逐。

资源信号包括 memory.available、nodefs.available、nodefs.inodesFree、imagefs.available、imagefs.inodesFree。Linux 的参考硬阈值为 memory.available&lt;100Mi，nodefs.available&lt;10%，imagefs.available&lt;15%，两类 inodesFree&lt;5%。

memory.available 按容量减 cgroup workingSet（工作集，计算时扣除被视为可回收的非活跃文件缓存）计算，不是直接读取 free。修改阈值后要核对完整配置及默认值合并方式，不能只改一项就假定其余参考默认仍生效。实际文件系统布局与阈值以节点配置为准。

</details>

<a id="步骤-4对照驱逐排序规则"></a>

## 步骤 4：把具体 Pod 的请求、用量和优先级对上

表格给出 QoS 与 priority，requests 查询只展示首个容器。先补全同一 Pod 的实际资源与用量，再判断这些字段在内存压力下如何参与排序。

### 先预测

只考虑节点内存压力触发的驱逐。下面哪类 Pod 更可能被优先驱逐？

1. BestEffort 永远排第一，不考虑优先级
2. 用量最高的 Guaranteed Pod
3. 最近创建的 Pod，按创建时间排序
4. 用量超 requests 的低优先级 Burstable

### 操作

```bash
kubectl get pods -A -o custom-columns='NS:.metadata.namespace,NAME:.metadata.name,QOS:.status.qosClass,PRIORITY:.spec.priority'
kubectl get pods -A -o jsonpath='{range .items[*]}{.metadata.name}: requests={.spec.containers[0].resources.requests}{"\n"}{end}'
```

<details>
<summary>看输出与解释</summary>

```text
（教学推演样例：列出各 Pod 的 QoS、优先级与 requests，用于排序对照）
```

内存压力的排序先区分用量是否超过 requests，再看 Pod 优先级与相对超出程度。超过 requests 的低优先级 Burstable 可能先于高优先级 BestEffort；Guaranteed 与用量未超 requests 的 Burstable 通常位于后组。

QoS 名称本身不是这套排序的直接键，它反映资源配置。BestEffort 的 requests 为 0，常在超出请求的一组，但不能因此断定它无论优先级如何都第一个被驱逐。其他压力信号要核对各自排序规则。当前命令没有采集实际用量，也只投影首个容器 requests，这份列表不足以算出全节点的实际驱逐顺序。

答案：第 4 项。

先落入超过 requests 的一组，再比较优先级，低优先级 Burstable 可能早于高优先级 BestEffort。Guaranteed 与未超 requests 的 Burstable 通常在后组。

BestEffort 常超出其为 0 的请求，但「永远第一」忽略了优先级。用量绝对值大与创建时间都不能单独替代这几个判定条件。实际排序还需同一时刻的请求、用量、优先级和压力类型，不能只凭 QoS 表断言。

</details>

<a id="步骤-5分清失联驱逐与压力驱逐的时间窗口"></a>

## 步骤 5：分别计算污点容忍与本地压力窗口

读取 Pod 容忍与节点污点，找出计时从哪里开始，再与 kubelet 的压力处理比较。

### 操作

```bash
kubectl get pod <pod-name> -o jsonpath='{.spec.tolerations}'
kubectl get node <node-name> -o jsonpath='{.spec.taints}'
```

<details>
<summary>看输出与解释</summary>

```text
tolerations: node.kubernetes.io/not-ready 与 unreachable，effect NoExecute，tolerationSeconds 300（默认自动添加）
（教学推演样例）
```

普通 Pod 常由默认准入获得 not-ready、unreachable 的 NoExecute 容忍，tolerationSeconds=300。这个约 5 分钟的窗口针对相应污点开始生效后的容忍，不是从最后一次业务成功或断线瞬间统一计时。显式容忍和控制器配置会改变行为，DaemonSet 对这两类污点通常默认无限容忍。

压力驱逐由 kubelet 本地处理，按硬阈值或软阈值宽限期执行，并非等待上述失联容忍。NoSchedule 影响新调度，NoExecute 可导致现有 Pod 被驱逐，两种效果也要分别核对。输出为教学样例。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="心跳grace-period-与污点的时间线"></a>

### 失联时间线：采样、判定与容忍分别计时

kubelet 用 Node .status 与 Lease 提供心跳。nodeStatusUpdateFrequency 的参考默认值为 10 秒，状态上报还受实际提交配置与变化影响。Lease 在 kube-node-lease 中按节点名存在，时长由 nodeLeaseDurationSeconds 控制，用较轻对象承接高频续约，减少 Node 写入负担。

node-monitor-period 参考默认 5 秒，node-monitor-grace-period 默认 50 秒。控制面持续收不到心跳时可将 Ready 置为 Unknown，节点明确报告的 False 则是另一种未就绪证据。随后按状态处理 node.kubernetes.io/not-ready 或 unreachable 等污点，需记录其实际 effect 与时间。

DefaultTolerationSeconds 通常为普通 Pod 加入这两类 NoExecute 污点的 300 秒容忍。容忍从相应污点生效后的时段看，不能省去前面的失联判定时间。显式设置会改变默认行为，DaemonSet 默认可无限容忍这两类污点。

压力驱逐不走这条失联时间线，kubelet 依据本地信号与阈值处理。NotReady 不表示所有 Pod 立即被删除，压力事件也不能直接归因于 node controller。参考默认值仅供读配置时对照，实际时间线需要各阶段记录。

<a id="驱逐信号排序与-qos-的真实边界"></a>

### 压力信号与 Evicted，怎样区别于容器 OOM

memory.available 按容量减 workingSet 计算，来自节点的 cgroup 统计。nodefs.available/inodesFree 关注节点文件系统，imagefs 对应镜像等所在文件系统，具体可写层位置取决于节点布局。磁盘字节与 inode 是独立资源，只看 df 容量可能漏掉 inode 耗尽。

Linux 参考硬阈值为 memory.available&lt;100Mi、nodefs.available&lt;10%、imagefs.available&lt;15%、nodefs.inodesFree&lt;5%、imagefs.inodesFree&lt;5%。自定义时核对完整阈值与默认合并配置，软阈值还可设宽限期。kubelet 可先清理已退出容器或无用镜像，回收不足再按对应压力选择 Pod。

内存排序会考虑是否超 requests、优先级与相对超出程度，QoS 本身不是直接排序键。其他资源的排序不能不看信号就照搬内存规则。只列 QoS、priority 和首个容器 requests，也不能替代完整用量证据。

压力驱逐可使 Pod 进入 Failed、reason=Evicted，API 对象可能仍保留。上层控制器可创建新 UID 的替代副本，再由调度器选位置。OOMKilled 则属于容器退出，是否在原 Pod 重启还取决于 restartPolicy，137 也需结合 reason 判断。两者的对象身份、事件来源和后续动作应分别记录。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubelet | 资源读数是什么时刻的 |
| Node 状态与 Lease | 条件与 Lease 是否同次采样 |
| node lifecycle 控制器 | 失联判定用了哪些记录 |
| 驱逐信号 | 哪个信号达到阈值 |
| Pod QoS 与优先级 | 实际用量超过请求量了吗 |
| 污点与容忍 | 污点和动作分别作用于谁 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

Pod 为 Failed、reason=Evicted，消息含 The node had condition: \[DiskPressure\]。先检查什么？

1. 查节点文件系统容量、inode 与驱逐事件
2. 查容器 lastState 的 exitCode 是否为 137
3. 原地重启这个 Pod 的容器并观察
4. 扩大该 Pod 使用的 PVC

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

先把节点文件系统的容量、inode、驱逐信号和阈值对应起来，区分 nodefs、imagefs 及实际资源缺口。Evicted 与 DiskPressure 已提供这条方向的直接线索。

容器 OOM 需要 lastState、reason 等另一组证据，137 本身不能解释磁盘驱逐。已终止 Pod 也不是靠原地重启容器修复节点压力。PVC 扩容只对相应卷的容量问题有意义，需先证明它与受压文件系统的关系，不能看到 DiskPressure 就扩卷。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

nodefs 的字节与 inode，哪项越过了阈值？

本模型固定 Linux 节点，仅观察 nodefs，其他驱逐信号正常且状态已收敛。分别切换可用字节与空闲 inode 相对已配置硬阈值的位置。

| 组别 | 可用字节 | 空闲 inode | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 高于硬阈值 | 高于硬阈值 | 两项均未触发 nodefs 压力 | 固定条件下，可用字节与 inode 都在阈值之上，不会由这两项触发 DiskPressure。 | 读取同一文件系统的两项值与阈值，确认没有混入其他文件系统采样。 |
| B | 高于硬阈值 | 低于硬阈值 | 字节尚足，inode 已触发压力 | inode 低于阈值可独立触发 DiskPressure，容量充足不排除这一类缺口。 | 对照 nodefs.inodesFree、配置阈值与压力条件，同时记录可用字节。 |
| C | 低于硬阈值 | 高于硬阈值 | 字节触发压力，inode 尚足 | nodefs.available 低于阈值即可触发，不需要 inode 同时不足。 | 核对同一时刻的可用字节、阈值、inode 余量与压力条件。 |
| D | 低于硬阈值 | 低于硬阈值 | 字节与 inode 都触发压力 | 两个信号都满足压力条件，释放字节后仍需确认 inode 也恢复。 | 分别保留两项缺口和条件更新时间，不能由一个 DiskPressure 值反推唯一原因。 |

</details>

## 独立复现与预检

在可丢弃测试集群中用获授权的只读 kubectl 身份观察，不创建对象、不制造压力。节点侧 kubelet 配置为可选读取，需要单独授权。先选定具体节点与命名空间中的 Pod，替换占位符。无可用节点或权限不足时记录并停止。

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

预期与验证：分别记录节点条件、allocatable、Lease 字段、Pod QoS、优先级与容忍。默认 300 秒容忍需按实际 Pod 字段确认，未见 Evicted 只表示当前保留记录中没有该项。完整判断 QoS 或驱逐顺序还需要所有容器的 requests/limits 与实际用量，当前只读序列没有采集完整用量。


## 清理

本实验只读，不创建对象，无需删除资源。若执行可选节点读取，确认没有写入文件或修改配置。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：节点条件、租约、事件、容忍和用量表述均为教学推演，未在真实集群执行。心跳、阈值、内存排序和默认容忍依据所列文档与参数参考。阈值默认合并、具体文件系统布局和实际时间线需按节点配置读取。

配套现场实验未制造节点压力，本课只读序列不验证真实驱逐顺序，也没有故意中断心跳。容忍计时、Unknown 与 False、Evicted 与容器重启分别解释，不将示例数值作为当前环境结论。

内容修订：1。

- [Kubernetes 文档：节点（心跳与 node controller）](<https://kubernetes.io/docs/concepts/architecture/nodes/>)
- [Kubernetes 文档：节点压力驱逐](<https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/>)
- [Kubernetes 文档：污点与容忍](<https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/>)
- [Kubernetes 文档：Pod QoS 类](<https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/>)
- [Kubernetes 参数参考：kube-controller-manager](<https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/>)
- [Kubernetes 参数参考：kubelet](<https://kubernetes.io/docs/reference/command-line-tools-reference/kubelet/>)
- [Kubernetes API 参考：KubeletConfiguration v1beta1](<https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/>)

</details>

## 关联课程与演练

- [DiskPressure 在三台渲染节点之间来回跳](disk-pressure.md)
- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)
- [给 Pod 换一个选节点条件](scheduler.md)
- [沿着 Pod UID 找到节点上的进程](kubelet-sync.md)
- [进程以 137 结束，从哪里查原因](memory-oom.md)

上一篇：[发布进度和业务响应，分别看](rollout.md) · 下一篇：[把错误预算和尾延迟算一遍](observe-slo.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
