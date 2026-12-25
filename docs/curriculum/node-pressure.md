<a id="节点压力与驱逐"></a>

# Pod 被驱逐了，是节点有压力还是失联了

节点赶走 Pod 有两条路，一条是 kubelet 看本地资源信号，一条是控制面收不到心跳。把 Ready、Lease、资源信号和 Pod 事件排到同一条时间线上，再分别算两边的计时。

## 本课问题

Pod 被标成 Evicted，和节点迟迟没有心跳，这两种情况各该顺着哪条线去查？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/node-pressure) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读节点条件与可分配资源"></a>

## 步骤 1：先记下节点条件和 allocatable

先看节点报了哪些条件，再记下调度能用的资源账本。节点健不健康和还剩多少可调度额度，是两件事。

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

样例里 Ready=True，MemoryPressure、DiskPressure、PIDPressure 都是 False，allocatable 是 cpu 1900m、memory 3Gi。

Ready 是节点的就绪条件，能不能接新 Pod，还要看有没有禁调度、污点和别的过滤条件。压力条件来自 kubelet 对各类资源的检查。allocatable 是容量扣掉系统预留和驱逐预留以后的数，调度器再拿它去减已经计入的 requests，它不是此刻的实时空闲量。

</details>

<details>
<summary>补充说明</summary>

这是一份教学状态，不是本次采集，以实际节点为准。

</details>

<a id="步骤-2读心跳与租约"></a>

## 步骤 2：按时间对 Node 状态和 Lease

读两条心跳的时间和来源，分清是节点自己报了未就绪，还是控制面已经收不到它的更新了。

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

节点健康靠 Node .status 和 kube-node-lease 里的 Lease 两条心跳来判断。Lease 由 kubelet 按节点名建、按时续约。

nodeStatusUpdateFrequency 的参考默认是 10 秒，实际的状态提交和租约周期按配置来看。node controller 在 node-monitor-grace-period（默认 50 秒）内一直收不到心跳，可以把 Ready 判成 Unknown，再按状态加上 unreachable 这类污点。Ready=False 则也可能是节点自己明确报了未就绪，这两种来源要分开。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。默认的 Lease 列表不一定直接列出 renewTime，摘要里的「近期续约」要读实际字段才算数。

</details>

<a id="步骤-3读驱逐信号与历史驱逐事件"></a>

## 步骤 3：从 Evicted 记录里找资源信号

先读已有的事件和 Pod 的 status.message，看是节点内存、文件系统字节还是 inode 出了问题。这个练习不制造压力。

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

资源信号有 memory.available、nodefs.available、nodefs.inodesFree、imagefs.available、imagefs.inodesFree 这几个。Linux 的参考硬阈值是 memory.available&lt;100Mi，nodefs.available&lt;10%，imagefs.available&lt;15%，两类 inodesFree&lt;5%。

memory.available 是拿容量减去 cgroup 的 workingSet（工作集，算的时候会扣掉被认为可回收的非活跃文件缓存），不是直接读 free。改阈值时要看完整配置和默认值是怎么合并的，只改一项，其余几项未必还按参考默认生效。

</details>

<details>
<summary>补充说明</summary>

健康集群可能查不到 Evicted 事件，样例消息里示意的是 DiskPressure 或 memory.available 阈值说明。事件会过期，查出来是空的，以前也可能驱逐过。实际的文件系统布局和阈值以节点配置为准。

</details>

<a id="步骤-4对照驱逐排序规则"></a>

## 步骤 4：把具体 Pod 的请求、用量和优先级对上

表格给出了 QoS 和 priority，requests 那条查询只列了第一个容器。先把同一个 Pod 的实际资源和用量补齐，再看这些字段在内存压力下怎么参与排序。

### 先预测

只看节点内存压力触发的驱逐。下面哪类 Pod 更可能先被赶走？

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

内存压力下的排序，先看用量有没有超过 requests，再看 Pod 优先级和超出了多少。超了 requests 的低优先级 Burstable，可能排在高优先级的 BestEffort 前面。Guaranteed 和用量没超 requests 的 Burstable，一般在后面那组。

QoS 名字本身不是排序的键，它只是反映资源怎么配的。BestEffort 的 requests 是 0，所以常落在超出请求的那组。但谁先被赶还要看优先级，不一定第一个就是它。其他压力信号各有各的排序规则。

答案：第 4 项。

先看落没落进超过 requests 的那组，再比优先级，低优先级的 Burstable 可能比高优先级的 BestEffort 先走。Guaranteed 和没超 requests 的 Burstable 一般在后面。

「BestEffort 永远第一」是最常见的记法，它确实常超出自己为 0 的请求，但这种说法把优先级漏掉了。用量的绝对值大、创建时间新，单拿出来都顶替不了这几个条件。真实的顺序要拿同一时刻的请求、用量、优先级和压力类型来排，光看 QoS 表说不准。

</details>

<details>
<summary>补充说明</summary>

这组命令没采实际用量，requests 也只投影了第一个容器，靠这份列表算不出全节点真实的驱逐顺序。

</details>

<a id="步骤-5分清失联驱逐与压力驱逐的时间窗口"></a>

## 步骤 5：污点容忍和本地压力，各算各的时间

读 Pod 的容忍和节点的污点，找出计时从哪儿开始，再拿来和 kubelet 的压力处理比。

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

普通 Pod 一般由默认准入加上 not-ready、unreachable 的 NoExecute 容忍，tolerationSeconds=300。这大约 5 分钟，从对应污点生效以后开始算。最后一次业务成功、断线的那一刻，都不是起点。显式写了容忍或者控制器另有配置，行为会变，DaemonSet 对这两类污点一般默认无限容忍。

压力驱逐由 kubelet 在本地处理，按硬阈值，或者软阈值加宽限期，不会去等上面那段失联容忍。NoSchedule 管的是新调度，NoExecute 会把已有的 Pod 赶走，两种效果也要分开看。

</details>

<details>
<summary>补充说明</summary>

输出为教学样例。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="心跳grace-period-与污点的时间线"></a>

### 失联的时间线：采样、判定、容忍各算各的

kubelet 用 Node .status 和 Lease 发心跳。nodeStatusUpdateFrequency 参考默认 10 秒，状态什么时候上报，还受实际的提交配置和状态变化影响。Lease 按节点名放在 kube-node-lease 里，时长由 nodeLeaseDurationSeconds 控制，用一个更轻的对象承接高频续约，减轻 Node 的写入负担。

node-monitor-period 参考默认 5 秒，node-monitor-grace-period 默认 50 秒。控制面一直收不到心跳，可以把 Ready 置成 Unknown，节点自己明确报的 False 是另一种未就绪证据。接下来按状态处理 node.kubernetes.io/not-ready 或 unreachable 这类污点，实际的 effect 和时间要记下来。

DefaultTolerationSeconds 一般给普通 Pod 加上这两类 NoExecute 污点的 300 秒容忍。容忍从对应污点生效以后算起，前面那段失联判定的时间省不掉。显式设置会改掉默认行为，DaemonSet 默认可以无限容忍这两类污点。

压力驱逐不走这条失联时间线，kubelet 看的是本地信号和阈值。NotReady 不等于所有 Pod 马上被删，压力事件也不能算到 node controller 头上。这些参考默认值只是读配置时拿来对照的，真实的时间线要每个阶段都有记录。

<a id="驱逐信号排序与-qos-的真实边界"></a>

### 压力信号和 Evicted，跟容器 OOM 怎么区分

memory.available 是容量减 workingSet，数据来自节点的 cgroup 统计。nodefs.available/inodesFree 看的是节点文件系统，imagefs 对应镜像等所在的文件系统，可写层具体放在哪，取决于节点布局。磁盘字节和 inode 是两种独立的资源，只看 df 的容量，可能漏掉 inode 耗尽。

Linux 参考硬阈值是 memory.available&lt;100Mi、nodefs.available&lt;10%、imagefs.available&lt;15%、nodefs.inodesFree&lt;5%、imagefs.inodesFree&lt;5%。自己定阈值时，要看完整阈值和默认值的合并配置，软阈值还可以设宽限期。kubelet 会先清理已退出的容器和没用的镜像，回收不够，再按对应的压力挑 Pod。

内存排序会看是否超 requests、优先级和超出了多少，QoS 本身不是直接的排序键。其他资源怎么排，要看是哪种信号，别照搬内存的规则。只列 QoS、priority 和第一个容器的 requests，也顶替不了完整的用量证据。

压力驱逐会让 Pod 进入 Failed、reason=Evicted，API 对象可能还留着。上层控制器可以建一个新 UID 的替代副本，再由调度器挑位置。OOMKilled 则是容器退出，会不会在原 Pod 里重启，看 restartPolicy，137 也要结合 reason 来判断。两者的对象身份、事件来源和后续动作，要分开记。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubelet | 资源读数是什么时候的 |
| Node 状态与 Lease | 条件和 Lease 是否同次采样 |
| node lifecycle 控制器 | 失联判定用了哪些记录 |
| 驱逐信号 | 哪个信号到了阈值 |
| Pod QoS 与优先级 | 实际用量超过请求量了吗 |
| 污点与容忍 | 污点和动作分别作用在谁身上 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

Pod 是 Failed、reason=Evicted，消息里有 The node had condition: \[DiskPressure\]。先查什么？

1. 查节点文件系统容量、inode 与驱逐事件
2. 查容器 lastState 的 exitCode 是否为 137
3. 原地重启这个 Pod 的容器并观察
4. 扩大该 Pod 使用的 PVC

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

先把节点文件系统的容量、inode、驱逐信号和阈值对起来，分清是 nodefs 还是 imagefs、实际缺的是哪样。Evicted 加 DiskPressure，已经直接指了这个方向。

137 属于容器 OOM 那条线，要看 lastState、reason 那一组证据，解释不了磁盘驱逐。Pod 已经终止了，原地重启容器也治不了节点压力。PVC 扩容只对那块卷的容量问题有用，得先证明它和受压的文件系统有关系，看到 DiskPressure 就扩卷是走错了方向。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

nodefs 的字节和 inode，是哪一项越过了阈值？

Linux 节点，只看 nodefs，其他驱逐信号正常，状态已经收敛。分别切换可用字节和空闲 inode 落在硬阈值的哪一侧。

| 组别 | 可用字节 | 空闲 inode | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 高于硬阈值 | 高于硬阈值 | 两项均未触发 nodefs 压力 | 可用字节和 inode 都在阈值上面，这两项不会触发 DiskPressure。 | 读同一个文件系统的两项数值和阈值，留意别混进别的文件系统的采样。 |
| B | 高于硬阈值 | 低于硬阈值 | 字节尚足，inode 已触发压力 | inode 低于阈值就能单独触发 DiskPressure。容量够用，inode 也可能不够。 | 把 nodefs.inodesFree、配置的阈值和压力条件对起来，可用字节也一并记下。 |
| C | 低于硬阈值 | 高于硬阈值 | 字节触发压力，inode 尚足 | nodefs.available 低于阈值就会触发，用不着 inode 也一起不够。 | 看同一时刻的可用字节、阈值、inode 余量和压力条件。 |
| D | 低于硬阈值 | 低于硬阈值 | 字节与 inode 都触发压力 | 两个信号都满足压力条件，腾出了字节以后，还要看 inode 有没有一起恢复。 | 两项缺口和条件的更新时间分开留，光看一个 DiskPressure，分不出是哪一项造成的。 |

</details>

## 独立复现与预检

在可丢弃的测试集群里，用获授权的只读 kubectl 身份观察，不建对象，不制造压力。节点侧的 kubelet 配置是可选读取，要单独授权。先选定具体的节点和命名空间里的 Pod，把占位符换掉。没有可用节点或权限不够时，记下来并停止。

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

预期与验证：把节点条件、allocatable、Lease 字段、Pod 的 QoS、优先级和容忍分别记下来。默认的 300 秒容忍要看实际 Pod 字段才算数，没看到 Evicted，只表示当前留存的记录里没有。要完整判断 QoS 或驱逐顺序，还需要所有容器的 requests/limits 和实际用量，这组只读命令没有采完整用量。


## 清理

本实验只读，不建对象，不用删资源。做了可选的节点读取的话，再看一眼有没有写过文件、改过配置。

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
- [Pod 一直 Pending，先看它绑没绑上节点](scheduler.md)
- [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)
- [进程以 137 退出，谁杀的？](memory-oom.md)

上一篇：[请求一直成功，发布却卡住了](rollout.md) · 下一篇：[告警面板上的预算和 p99，自己算一遍](observe-slo.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
