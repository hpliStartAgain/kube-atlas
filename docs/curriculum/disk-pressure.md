<a id="渲染节点轮流亮起磁盘告警"></a>

# DiskPressure 在三台渲染节点之间来回跳

## 现场问题

12 月 11 日 pdf-render 升级到 3.4.0。此后 node-r1、node-r2、node-r3 轮流出现 DiskPressure，每次持续几个小时后消失，又出现在另一台节点上。render 命名空间里已经积了十几个 Evicted 状态的 Pod。眼下 node-r2 正处于 DiskPressure。

影响：被驱逐的 Pod 上正在跑的渲染任务全部失败，PDF 生成失败率约 18%。同一节点上的其他工作负载也被驱逐过。

<details>
<summary>看案情提要</summary>

12 月 11 日升级后，三台渲染节点轮流出现 DiskPressure，已有十几个 Pod 被驱逐。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/disk-pressure) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看 node-r2 的磁盘压力与污点

```bash
kubectl describe node node-r2 | grep -E 'DiskPressure|Taints'
```

<details>
<summary>看检查线索</summary>

先看 DiskPressure 的 True 或 False，再读 Taints 中的调度限制。过滤结果省略了表头，两个时间列的含义要回到完整 Conditions 核对，不能都当成故障起点。磁盘压力还可能涉及 inode 余量，具体信号和占用来源需要另查。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Taints:             node.kubernetes.io/disk-pressure:NoSchedule
  DiskPressure     True    Tue, 15 Dec 2026 10:36:12 +0800   Tue, 15 Dec 2026 10:21:47 +0800   KubeletHasDiskPressure       kubelet has disk pressure
```

</details>

### 查看 render 命名空间的驱逐事件

```bash
kubectl get events -n render --field-selector reason=Evicted --sort-by=.lastTimestamp | tail -n 3
```

<details>
<summary>看检查线索</summary>

按 OBJECT 和 LAST SEEN 区分对象与时段，再读 MESSAGE 中的资源、阈值、可用量、容器用量和 request。比较前先统一单位，裸阈值按字节读，带 Ki 的量按对应单位读。命令只保留末尾三行，空结果或少量事件都不能证明某段时间完全没有驱逐。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
LAST SEEN   TYPE      REASON    OBJECT                           MESSAGE
2d          Warning   Evicted   pod/pdf-render-7b8c6d9f5-m4x2q   The node was low on resource: ephemeral-storage. Threshold quantity: 21152713932, available: 17825792Ki. Container pdf-render was using 136839168Ki, request is 0, has larger consumption of ephemeral storage.
19h         Warning   Evicted   pod/pdf-render-7b8c6d9f5-t9k7w   The node was low on resource: ephemeral-storage. Threshold quantity: 21152713932, available: 17825792Ki. Container pdf-render was using 137101312Ki, request is 0, has larger consumption of ephemeral storage.
14m         Warning   Evicted   pod/pdf-render-7b8c6d9f5-h2v6n   The node was low on resource: ephemeral-storage. Threshold quantity: 21152713932, available: 17825792Ki. Container pdf-render was using 137363456Ki, request is 0, has larger consumption of ephemeral storage.
```

</details>

### 在 node-r2 上查看 /var 所在文件系统

```bash
df -h /var
```

<details>
<summary>看检查线索</summary>

Avail 是剩余空间，Use% 是已用比例，先确认 Mounted on 对应要查的文件系统。与驱逐阈值比较时统一单位并核对采样时刻。这次 df 不统计 inode 余量，也不列出空间由谁占用。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme1n1    197G  180G   17G  92% /var
```

</details>

### 在 node-r2 上分项统计镜像、快照与日志

```bash
du -sh /var/lib/containerd/io.containerd.content.v1.content /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs /var/log/pods
```

<details>
<summary>看检查线索</summary>

三行分别是镜像内容、overlayfs 快照和 Pod 日志的占用。快照目录里既有镜像解包后的只读层，也有每个容器的可写层，大头落在这里时，还要按容器拆开看。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
14G	/var/lib/containerd/io.containerd.content.v1.content
158G	/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs
2.1G	/var/log/pods
```

</details>

### 在 node-r2 上查看各容器的可写层用量

```bash
crictl stats
```

<details>
<summary>看检查线索</summary>

按 CONTAINER 和 NAME 对应 DISK 与 INODES，分别比较可写层占用和 inode 用量。inode 也包含目录等对象，不能直接当成普通文件数。卷内数据不在这项可写层统计中，另查卷用量。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
CONTAINER           NAME                CPU %               MEM                 DISK                INODES
5d1f8a3c7e92b       pdf-render          212.40              1.83GB              131.2GB             48309
a07e6c4b9d215       log-agent           1.12                86.4MB              41.0kB              12
c93b2d7f1e486       metrics-agent       0.86                52.7MB              28.7kB              9
```

</details>

### 查看渲染容器的 /tmp

```bash
kubectl exec -n render deploy/pdf-render -- sh -c 'ls /tmp | wc -l; du -sh /tmp; df -h /tmp | tail -n 1'
```

<details>
<summary>看检查线索</summary>

三行依次是 ls 列出的 /tmp 顶层非隐藏条目数、du 统计的目录用量，以及 df 给出的所在文件系统。条目数不代表目录树内的文件总数，df 的首列也不能代替挂载类型和来源查询。若要判断大小分布或是否独立挂载，还需分项统计和挂载信息。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
48296
131.1G	/tmp
overlay                 197.0G    180.0G     17.0G  92% /
```

</details>

### 查询 PDF 渲染失败率

```bash
curl -s https://prometheus.ops.example/api/v1/query --data-urlencode 'query=sum(rate(render_jobs_total{result="failed"}[10m])) / sum(rate(render_jobs_total[10m]))' | jq -r '.data.result[0].value[1]'
```

<details>
<summary>看检查线索</summary>

输出是按最近 10 分钟计数器增长速率计算的渲染失败比例，以小数表示。连续观察时要考虑窗口仍包含较早的任务。把失败时段与任务日志、驱逐事件对应起来后，才能判断它们是否有关。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
0.1842
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 镜像占满了磁盘
2. 容器日志没有轮转
3. 节点数据盘出现硬件或文件系统故障
4. 临时文件写进了容器可写层

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 清理节点上的无用镜像

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
crictl rmi --prune
```

</details>

2. 临时目录改挂限额 emptyDir

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl -n render patch deployment pdf-render --type=strategic -p '{"spec":{"template":{"spec":{"volumes":[{"name":"tmp","emptyDir":{"sizeLimit":"2Gi"}}],"containers":[{"name":"pdf-render","volumeMounts":[{"name":"tmp","mountPath":"/tmp"}],"resources":{"requests":{"ephemeral-storage":"1Gi"},"limits":{"ephemeral-storage":"4Gi"}}}]}}}}'
kubectl -n render set image deployment/pdf-render pdf-render=registry.example/atlas/pdf-render:3.4.1   # 3.4.1 修复了失败路径的清理
```

</details>

3. 调低 kubelet 驱逐阈值

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
# 演练模拟：把 evictionHard 的 nodefs.available 从 10% 调到 1%
```

</details>

4. 给渲染节点换更大的磁盘

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
# 演练模拟：把渲染节点池的数据盘从 200 GiB 扩到 500 GiB
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 镜像占满了磁盘（不成立）：镜像内容只有 14 GiB，快照目录里的大头是 pdf-render 的可写层。驱逐后磁盘马上回落，而镜像不会因为驱逐被删掉。镜像内容目录持续增长，或者节点上堆了大量不再使用的镜像版本时，再回头查镜像。
- 容器日志没有轮转（不成立）：/var/log/pods 只有 2.1 GiB，驱逐消息点名的是容器的临时存储用量。/var/log/pods 或 /var/log 持续增长，某个容器的日志文件远超轮转上限时，才是日志的问题。
- 节点数据盘出现硬件或文件系统故障（不成立）：压力跟着 pdf-render 在三台节点之间换位置，驱逐后空间立刻释放，硬件或文件系统故障不会这样随 Pod 迁移。内核日志里出现 I/O error，或者文件系统被重新挂载为只读时，再查磁盘本身，这两项可以从内核日志和挂载信息补查。
- 临时文件写进了容器可写层（成立）：按演练设定，3.4.0 的失败路径留下临时文件，/tmp 位于容器可写层，Pod 没有临时存储限额，request 为 0。样例中 crictl 的可写层显示 131.2GB，容器内 du 显示 /tmp 为 131.1G，两个工具的单位与统计范围要分别读。把它们关联前，还要核对所选 Pod、节点和容器 ID，不能只凭 Deployment 名与大小相近认定是同一份占用。

### 处置说明

- 清理节点上的无用镜像（不采用）：只能释放没在用的镜像，而镜像内容总共才 14 GiB，pdf-render 的可写层还会接着涨。镜像内容目录确实是主要占用，并且节点上积了大量旧版本镜像时，清理镜像才对路。
- 临时目录改挂限额 emptyDir（有效）：emptyDir 的 sizeLimit 和容器的临时存储限额，让 kubelet 在 pdf-render 自己超限时只驱逐它，不必等到整台节点告急、连累邻居。request 也让调度器能把它的磁盘需求算进去。3.4.1 修复了清理逻辑，泄漏本身也就止住了。改完复查节点压力、驱逐事件、可写层用量和渲染失败率。
- 调低 kubelet 驱逐阈值（不采用）：只是推迟驱逐，泄漏照旧。阈值压得太低，磁盘可能被写满，节点上的 kubelet、containerd 和所有 Pod 都会受牵连。阈值明显高于节点实际需要，并且已经确认没有持续增长的占用时，才考虑调低。
- 给渲染节点换更大的磁盘（不采用）：只能把下一次驱逐推后几天，压力照样轮着出现，成本还更高。负载正常的临时数据量确实超过现有磁盘，并且已经设好限额时，扩盘才有意义。

### 证据解释

**查看 node-r2 的磁盘压力与污点**：先看 DiskPressure 的 True 或 False，再读 Taints 中的调度限制。过滤结果省略了表头，两个时间列的含义要回到完整 Conditions 核对，不能都当成故障起点。磁盘压力还可能涉及 inode 余量，具体信号和占用来源需要另查。

**查看 render 命名空间的驱逐事件**：按 OBJECT 和 LAST SEEN 区分对象与时段，再读 MESSAGE 中的资源、阈值、可用量、容器用量和 request。比较前先统一单位，裸阈值按字节读，带 Ki 的量按对应单位读。命令只保留末尾三行，空结果或少量事件都不能证明某段时间完全没有驱逐。

**在 node-r2 上查看 /var 所在文件系统**：Avail 是剩余空间，Use% 是已用比例，先确认 Mounted on 对应要查的文件系统。与驱逐阈值比较时统一单位并核对采样时刻。这次 df 不统计 inode 余量，也不列出空间由谁占用。

**在 node-r2 上分项统计镜像、快照与日志**：三行分别是镜像内容、overlayfs 快照和 Pod 日志的占用。快照目录里既有镜像解包后的只读层，也有每个容器的可写层，大头落在这里时，还要按容器拆开看。

**在 node-r2 上查看各容器的可写层用量**：按 CONTAINER 和 NAME 对应 DISK 与 INODES，分别比较可写层占用和 inode 用量。inode 也包含目录等对象，不能直接当成普通文件数。卷内数据不在这项可写层统计中，另查卷用量。

**查看渲染容器的 /tmp**：三行依次是 ls 列出的 /tmp 顶层非隐藏条目数、du 统计的目录用量，以及 df 给出的所在文件系统。条目数不代表目录树内的文件总数，df 的首列也不能代替挂载类型和来源查询。若要判断大小分布或是否独立挂载，还需分项统计和挂载信息。

**查询 PDF 渲染失败率**：输出是按最近 10 分钟计数器增长速率计算的渲染失败比例，以小数表示。连续观察时要考虑窗口仍包含较早的任务。把失败时段与任务日志、驱逐事件对应起来后，才能判断它们是否有关。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：演练设定：pdf-render 3.4.0 在渲染失败时不再删除 /tmp 下的临时目录。临时文件写入容器的 overlay 可写层，Pod 没有临时存储的 request 和 limit，持续增长使节点可用空间跌破 kubelet 的驱逐阈值。旧容器清理后空间释放，新 Pod 在其他节点上继续累积，压力随之转移。样例中可写层与 /tmp 的用量来自不同工具，归因时需先核对采样对象和单位。

**机制**：本案把容器可写层、镜像和日志放在节点的 /var 文件系统上。容器写进根文件系统的数据落在 overlayfs 可写层。kubelet 周期性统计磁盘余量，节点压力达到驱逐条件后会出现 DiskPressure 与相应污点，驱逐排序会考虑用量相对 request 的情况。容器清理会释放可写层。设置限额后，kubelet 也可按单个 Pod 的超限情况驱逐，但这仍依赖统计周期，不能当成写入时立即拒绝的硬配额。

先分开读各项证据。node-r2 的 DiskPressure 为 True，带 NoSchedule 污点。三条驱逐消息点名 pdf-render，request 为 0，容器用量用 Ki 表示。阈值 21152713932 字节约为 19.7 GiB，df 的 /var 剩余量显示为 17G。du 显示镜像内容 14G、日志 2.1G、overlayfs 快照目录 158G，快照还包括镜像只读层，不能全部归给一个容器。crictl 中 pdf-render 的 DISK 是 131.2GB、INODES 是 48309，前者按工具的显示单位读，后者是 inode 用量，包含目录等对象。容器内 ls 列出 /tmp 顶层非隐藏条目 48296 个，du 为 131.1G，df 显示其挂载点为 /。这些条目是否都是渲染临时目录、数据是否都来自 node-r2 的这个容器，现有片段没有完整证明。需记录 kubectl exec 实际选中的 Pod，核对其 UID、节点与容器 ID，再与节点统计对应，并补查挂载信息和文件类型。大小相近不能替代对象核对，GB 与 G 也不能直接写成同一组 GiB。

演练给定的临时文件遗留解释了压力随 Pod 迁移的过程。现场要验证这个解释，还应连续比较同一容器、目录与文件系统的增量，检查旧容器清理与空间释放的时间。渲染失败率样例约为 18%，是否由驱逐中断导致，还需把失败任务与事件按时间对应。

修复后，DiskPressure 为 False、污点移除，df 的可用量为 148G，快照目录为 27G，镜像与日志变化较小。事件查询没有返回记录，这只描述本次查询，不能推出近 1 小时没有驱逐。要确认连续无驱逐的时段，需记录查询时间、覆盖对象与事件保留范围，持续采集。新容器可写层显示 36.9kB，/tmp 为 2.4M，条目数为 3，df 的挂载点变为 /tmp，具体卷来源仍需挂载信息确认。业务失败率约为 0.3%，复验还应覆盖后续任务和新的统计窗口。

**预防**：要求写临时文件的工作负载使用带 sizeLimit 的 emptyDir，并设置临时存储的 request 和 limit。升级验收时观察可写层用量。对单容器可写层增长和 Evicted 事件设告警。

**边界与反例**：镜像内容目录或日志目录是主要占用时，应清理镜像或修复日志轮转。inode 耗尽而空间充足时，驱逐信号是 inodesFree。磁盘被只读重挂或出现 I/O 错误，属于硬件或文件系统问题。镜像和容器数据单独放在 imagefs 时，阈值和驱逐顺序按两个文件系统分别计算。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| pdf-render 进程 | 文件何时创建何时清理 |
| 容器可写层 | 哪些写入算在这一层 |
| 节点磁盘 /var | 空间和 inode 分开查 |
| kubelet 驱逐管理器 | 阈值来自哪种信号 |
| 调度器 | 驱逐后副本去了哪里 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查看 render 命名空间的驱逐事件、在 node-r2 上分项统计镜像、快照与日志、在 node-r2 上查看各容器的可写层用量。处置生效后重新检查：查看 node-r2 的磁盘压力与污点、在 node-r2 上查看各容器的可写层用量、查询 PDF 渲染失败率。

### 查看 node-r2 的磁盘压力与污点

```bash
kubectl describe node node-r2 | grep -E 'DiskPressure|Taints'
```

<details>
<summary>看修复后输出与读法</summary>

```text
Taints:             <none>
  DiskPressure     False   Tue, 15 Dec 2026 11:52:30 +0800   Tue, 15 Dec 2026 11:08:14 +0800   KubeletHasNoDiskPressure     kubelet has no disk pressure
```

先看 DiskPressure 的 True 或 False，再读 Taints 中的调度限制。过滤结果省略了表头，两个时间列的含义要回到完整 Conditions 核对，不能都当成故障起点。磁盘压力还可能涉及 inode 余量，具体信号和占用来源需要另查。

</details>

### 在 node-r2 上查看各容器的可写层用量

```bash
crictl stats
```

<details>
<summary>看修复后输出与读法</summary>

```text
CONTAINER           NAME                CPU %               MEM                 DISK                INODES
e8a4c1f7b3d60       pdf-render          198.72              1.79GB              36.9kB              11
a07e6c4b9d215       log-agent           1.08                86.1MB              41.0kB              12
c93b2d7f1e486       metrics-agent       0.91                52.3MB              28.7kB              9
```

按 CONTAINER 和 NAME 对应 DISK 与 INODES，分别比较可写层占用和 inode 用量。inode 也包含目录等对象，不能直接当成普通文件数。卷内数据不在这项可写层统计中，另查卷用量。

</details>

### 查询 PDF 渲染失败率

```bash
curl -s https://prometheus.ops.example/api/v1/query --data-urlencode 'query=sum(rate(render_jobs_total{result="failed"}[10m])) / sum(rate(render_jobs_total[10m]))' | jq -r '.data.result[0].value[1]'
```

<details>
<summary>看修复后输出与读法</summary>

```text
0.0031
```

输出是按最近 10 分钟计数器增长速率计算的渲染失败比例，以小数表示。连续观察时要考虑窗口仍包含较早的任务。把失败时段与任务日志、驱逐事件对应起来后，才能判断它们是否有关。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

### 查看 render 命名空间的驱逐事件

```bash
kubectl get events -n render --field-selector reason=Evicted --sort-by=.lastTimestamp | tail -n 3
```

<details>
<summary>看修复后输出与读法</summary>

```text
No resources found in render namespace.
```

按 OBJECT 和 LAST SEEN 区分对象与时段，再读 MESSAGE 中的资源、阈值、可用量、容器用量和 request。比较前先统一单位，裸阈值按字节读，带 Ki 的量按对应单位读。命令只保留末尾三行，空结果或少量事件都不能证明某段时间完全没有驱逐。

</details>

### 在 node-r2 上查看 /var 所在文件系统

```bash
df -h /var
```

<details>
<summary>看修复后输出与读法</summary>

```text
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme1n1    197G   49G  148G  25% /var
```

Avail 是剩余空间，Use% 是已用比例，先确认 Mounted on 对应要查的文件系统。与驱逐阈值比较时统一单位并核对采样时刻。这次 df 不统计 inode 余量，也不列出空间由谁占用。

</details>

### 在 node-r2 上分项统计镜像、快照与日志

```bash
du -sh /var/lib/containerd/io.containerd.content.v1.content /var/lib/containerd/io.containerd.snapshotter.v1.overlayfs /var/log/pods
```

<details>
<summary>看修复后输出与读法</summary>

```text
14G	/var/lib/containerd/io.containerd.content.v1.content
27G	/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs
1.9G	/var/log/pods
```

三行分别是镜像内容、overlayfs 快照和 Pod 日志的占用。快照目录里既有镜像解包后的只读层，也有每个容器的可写层，大头落在这里时，还要按容器拆开看。

</details>

### 查看渲染容器的 /tmp

```bash
kubectl exec -n render deploy/pdf-render -- sh -c 'ls /tmp | wc -l; du -sh /tmp; df -h /tmp | tail -n 1'
```

<details>
<summary>看修复后输出与读法</summary>

```text
3
2.4M	/tmp
/dev/nvme1n1            197.0G     49.0G    148.0G  25% /tmp
```

三行依次是 ls 列出的 /tmp 顶层非隐藏条目数、du 统计的目录用量，以及 df 给出的所在文件系统。条目数不代表目录树内的文件总数，df 的首列也不能代替挂载类型和来源查询。若要判断大小分布或是否独立挂载，还需分项统计和挂载信息。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

临时文件越积越多，先出事的是单个 Pod 还是整台节点？

临时文件计入节点文件系统，没有别的增长。及时清理时用量低于限额。单 Pod 限额小于节点压力前的余量，写入够慢，kubelet 来得及采样。限额靠统计和驱逐执行。

| 组别 | 临时文件清理 | 单 Pod 存储限额 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 及时清理 | 未设置限额 | 用量回落，节点余量稳定 | 及时清理让暂存数据有了上限，没设限额也不一定出现压力。一次空间充足只描述当前窗口，证明不了以后不会增长。 | 按同一个时间窗比较临时目录、可写层用量和节点可用空间。 |
| B | 及时清理 | 已设置并被统计 | 用量低于限额，没有超限驱逐 | 清理和限额各管各的。暂存量没越过限额时，保护机制用不着触发。没有驱逐，也证明不了限额已经被正确统计。 | 核对限额字段和 kubelet 实际统计的范围，再看这个 Pod 的用量是否一直低于阈值。 |
| C | 持续遗留 | 未设置限额 | 节点可用空间一路下降 | 没有单 Pod 限额时，持续遗留可能先碰到节点压力阈值，再按节点驱逐规则处理。单凭节点压力认不出是谁占的。 | 分项核对可写层、卷、镜像和日志的增量，再关联节点压力和驱逐事件。 |
| D | 持续遗留 | 已设置并被统计 | 单个 Pod 超限后被驱逐 | 在固定的余量和采样假设下，kubelet 能先发现单 Pod 超限并驱逐它。限额修不了遗留逻辑，重建后还可能接着涨。 | 对照单 Pod 超限事件、统计值和节点剩余空间，再看重建后的增长趋势。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要 kind 或任意一次性测试集群，节点开启临时存储隔离（Kubernetes 默认开启）。读取 configz 和 stats/summary 需要节点代理权限。前 4 条命令只读。第 5 条起会创建一个 Pod，只往 1Mi 上限的 emptyDir 写 2 MiB，用来观察单个 Pod 超限被驱逐。它不制造节点压力，但不能保证在任何环境都毫无影响：节点已有 DiskPressure，或可用空间接近驱逐阈值时，跳过这一部分。动手前用 kubectl config current-context 确认当前指向本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
export NODE=$(kubectl get nodes -o jsonpath='{.items[0].metadata.name}') && kubectl describe node "$NODE" | grep -E 'DiskPressure|ephemeral-storage'
kubectl get --raw "/api/v1/nodes/$NODE/proxy/configz" | jq '.kubeletconfig.evictionHard'
kubectl get --raw "/api/v1/nodes/$NODE/proxy/stats/summary" | jq '.node.fs | {availableBytes, capacityBytes}'
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NS=atlas-disk-$RUN && kubectl create namespace "$NS" && kubectl label namespace "$NS" atlas.example/lab-run="$RUN"
kubectl apply -n "$NS" -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: writer
spec:
  restartPolicy: Never
  activeDeadlineSeconds: 600
  containers:
  - name: writer
    image: busybox:1.36.1
    command: ["sh", "-c", "dd if=/dev/zero of=/scratch/fill bs=1M count=2; sleep 600"]
    resources:
      limits: {ephemeral-storage: 16Mi}
    volumeMounts:
    - {name: scratch, mountPath: /scratch}
  volumes:
  - name: scratch
    emptyDir: {sizeLimit: 1Mi}
EOF
sleep 120; kubectl -n "$NS" get pod writer -o jsonpath='{.status.phase} {.status.reason}{"\n"}'; kubectl -n "$NS" get events --field-selector involvedObject.name=writer,reason=Evicted
```

预期与验证：只读部分：节点 DiskPressure 为 False，evictionHard 列出 nodefs.available 等阈值，stats/summary 给出节点文件系统的可用量和总容量，可以据此算出离阈值还有多少余量。Pod 部分：writer 往 emptyDir 写入 2 MiB，超过 1Mi 的 sizeLimit，kubelet 下一轮统计后驱逐它，Pod 状态为 Failed Evicted，事件说明 emptyDir 用量超过上限。统计周期因节点而异，可能要等 1 到 2 分钟。节点级 DiskPressure 不会因此出现。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。只做了前 4 条只读查询时无需清理。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的节点、容量、事件与命令输出为教学推演，不是实测样本。3.4.0 失败路径不清理临时目录，是演练设定。驱逐消息的结构参照 kubelet 的驱逐提示格式，具体数值为推演。节点统计与通过 Deployment 执行的 /tmp 查询是待关联的片段，未列出实际选中的 Pod、节点和容器 ID，不能把采样对象一致视为已经核实。目录用途与文件类型需另查，统计值保留各工具的原始单位。驱逐信号、阈值与挑选顺序以 Kubernetes 文档为准。

OverlayFS 复制写与删除做过实测，见课程仓库 labs/linux（观察项 linux-overlay-copy），它不涉及 kubelet 驱逐。本页实验命令未经课程作者在主机或集群上执行，属于未实测步骤，预期结果按官方文档与机制推演，实际输出以读者环境为准。

内容修订：1。

- [Kubernetes 文档：Node-pressure Eviction](<https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/>)
- [Kubernetes 文档：Resource Management for Pods and Containers（Local ephemeral storage）](<https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#local-ephemeral-storage>)
- [Kubernetes 文档：Volumes（emptyDir）](<https://kubernetes.io/docs/concepts/storage/volumes/#emptydir>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [从 merged 改文件，upper 里留下了什么](overlay-copy.md)
- [节点有压力，先读条件和时间](node-pressure.md)
- [容器换了，文件该到哪里找？](volume-mount.md)
- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

</details>

上一篇：[卷已经绑好了，报表缓存还是排不上节点](pvc-pending.md) · 下一篇：[发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
