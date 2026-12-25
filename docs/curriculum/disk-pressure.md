<a id="渲染节点轮流亮起磁盘告警"></a>

# DiskPressure 在三台渲染节点之间来回跳

## 现场问题

12 月 11 日 pdf-render 升到 3.4.0。此后 node-r1、node-r2、node-r3 轮流出现 DiskPressure，每次持续几个小时就消失，接着出现在另一台节点上。render 命名空间里已经积了十几个 Evicted 的 Pod。眼下 node-r2 正处于 DiskPressure。

影响：被驱逐的 Pod 上正在跑的渲染任务全部失败，PDF 生成失败率约 18%。同一节点上的其他工作负载也被驱逐过。

<details>
<summary>看案情提要</summary>

12 月 11 日升级后，三台渲染节点轮流出现 DiskPressure，已经有十几个 Pod 被驱逐。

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

看 DiskPressure 是 True 还是 False，再看 Taints 里有没有调度限制。表头被过滤掉了，两个时间列哪个是起点，要回完整的 Conditions 里看。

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

看 OBJECT 和 LAST SEEN，再读 MESSAGE 里的资源、阈值、可用量、容器用量和 request。阈值是裸字节，可用量带 Ki，先换成同一个单位。只留了末尾三行。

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

看 Avail 和 Use%，先看清 Mounted on 是不是要查的那块。df 不统计 inode，也不告诉你空间是谁占的。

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

三行分别是镜像内容、overlayfs 快照和 Pod 日志。快照目录里既有镜像解开的只读层，也有每个容器的可写层，大头落在这里，就再按容器拆。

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

按 NAME 对 DISK 和 INODES，看谁的可写层大得离谱。挂进来的卷不算在这一列里。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
CONTAINER           NAME                CPU %               MEM                 DISK                INODES
5d1f8a3c7e92b       pdf-render          212.40              1.83GB              140.9GB             48309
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

三行依次是 /tmp 顶层的条目数、du 算出的目录用量、df 给出的所在文件系统。看 df 的挂载点是 / 还是单独挂的。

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

这是最近 10 分钟的渲染失败比例，用小数表示。要和驱逐挂上钩，得把失败时段和驱逐事件对上。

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

- 镜像占满了磁盘（不成立）：磁盘满了，头一个想到的往往是镜像越积越多。可镜像内容只有 14 GiB，快照目录里的大头是 pdf-render 的可写层；驱逐后磁盘马上回落，镜像可不会因为驱逐被删掉。
- 容器日志没有轮转（不成立）：日志没轮转也常把盘撑满。可 /var/log/pods 只有 2.1 GiB，驱逐消息点名的是容器的临时存储用量。
- 节点数据盘出现硬件或文件系统故障（不成立）：三台节点都出了事，难免怀疑这批盘有毛病。可压力跟着 pdf-render 换位置，驱逐后空间立刻释放，硬件或文件系统故障不会跟着 Pod 搬家。
- 临时文件写进了容器可写层（成立）：按演练设定，3.4.0 的失败路径留下了临时文件，/tmp 在容器可写层里，Pod 没有临时存储限额，request 为 0。crictl 显示可写层 140.9GB，折算约 131.2 GiB，容器内 du 显示 /tmp 为 131.1G，两边对得上。驱逐消息点名的也是它。

### 处置说明

- 清理节点上的无用镜像（不采用）：清镜像是腾空间最常见的一招。可它只释放没在用的镜像，镜像内容总共才 14 GiB，pdf-render 的可写层还会接着涨。
- 临时目录改挂限额 emptyDir（有效）：emptyDir 的 sizeLimit 加上容器的临时存储限额，让 kubelet 在 pdf-render 自己超限时只驱逐它，不必等整台节点告急、连累邻居；request 也让调度器把它的磁盘需求算进去。3.4.1 修了清理逻辑，泄漏本身也止住了。改完复查节点压力、驱逐事件、可写层用量和渲染失败率。
- 调低 kubelet 驱逐阈值（不采用）：阈值调低，驱逐就没那么容易触发，看着能先止血。可泄漏照旧，只是把驱逐往后推；阈值压得太低，磁盘真被写满，kubelet、containerd 和节点上所有 Pod 都要跟着遭殃。
- 给渲染节点换更大的磁盘（不采用）：盘大了自然不容易满。可这只能把下一次驱逐推后几天，压力照样轮着出现，成本还更高。

### 证据解释

**查看 node-r2 的磁盘压力与污点**：看 DiskPressure 是 True 还是 False，再看 Taints 里有没有调度限制。表头被过滤掉了，两个时间列哪个是起点，要回完整的 Conditions 里看。

**查看 render 命名空间的驱逐事件**：看 OBJECT 和 LAST SEEN，再读 MESSAGE 里的资源、阈值、可用量、容器用量和 request。阈值是裸字节，可用量带 Ki，先换成同一个单位。只留了末尾三行。

**在 node-r2 上查看 /var 所在文件系统**：看 Avail 和 Use%，先看清 Mounted on 是不是要查的那块。df 不统计 inode，也不告诉你空间是谁占的。

**在 node-r2 上分项统计镜像、快照与日志**：三行分别是镜像内容、overlayfs 快照和 Pod 日志。快照目录里既有镜像解开的只读层，也有每个容器的可写层，大头落在这里，就再按容器拆。

**在 node-r2 上查看各容器的可写层用量**：按 NAME 对 DISK 和 INODES，看谁的可写层大得离谱。挂进来的卷不算在这一列里。

**查看渲染容器的 /tmp**：三行依次是 /tmp 顶层的条目数、du 算出的目录用量、df 给出的所在文件系统。看 df 的挂载点是 / 还是单独挂的。

**查询 PDF 渲染失败率**：这是最近 10 分钟的渲染失败比例，用小数表示。要和驱逐挂上钩，得把失败时段和驱逐事件对上。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：pdf-render 3.4.0 渲染失败时不再删除 /tmp 下的临时目录（演练设定）。/tmp 落在容器的 overlay 可写层，Pod 又没设临时存储的 request 和 limit，文件越积越多，直到节点可用空间跌破 kubelet 的驱逐阈值。pdf-render 被驱逐、空间释放，新 Pod 换到别的节点接着积，压力就这样在几台渲染节点之间轮转。

**机制**：本案把容器可写层、镜像和日志都放在节点的 /var 文件系统上。容器往自己根文件系统里写的东西，落在 overlayfs 可写层，和节点共用同一块盘。kubelet 定期统计磁盘余量，低于驱逐阈值就给节点打上 DiskPressure 和 NoSchedule 污点，再挑 Pod 驱逐，挑的时候先看用量是否超过 request，再看优先级，最后看超出多少。容器被清理，可写层也就跟着删了。

pdf-render 正好是那个最显眼的。它的临时存储 request 为 0，失败一次就在 /tmp 留一个目录。容器内 /tmp 顶层已经有 48296 个条目，du 为 131.1G。crictl 看到它的可写层 DISK 140.9GB、INODES 48309。node-r2 的 /var 只剩 17G，驱逐阈值是 21152713932 字节，约 19.7 GiB，已经跌破。对比其他几项：镜像内容 14G，日志 2.1G，overlayfs 快照目录 158G，大头都在这个可写层上。三条驱逐消息都点名 pdf-render，它一走，可写层释放，空间回来；补建的新 Pod 落到别的节点，从零开始再积，同样的事换个地方再来一次。这段时间渲染失败率的样例约 18%。

这里唯一要多看一眼的是那两个数。140.9GB 来自 crictl，131.1G 来自容器内 du，看着差了将近 10，主要是进位不同。crictl 按 1000 进位，du 按 1024 进位，140.9GB 折算约 131.2 GiB。两边的统计范围也不完全一样，要归到同一份占用，还得先对上 exec 选中的 Pod、节点和容器 ID。

处置把临时目录改挂带 sizeLimit 的 emptyDir，加上临时存储的 request 和 limit，同时升到修了清理逻辑的 3.4.1。修复后 DiskPressure 为 False，污点移除，df 可用 148G，快照目录降到 27G，镜像和日志几乎没变。新容器的可写层只有 36.9kB，/tmp 为 2.4M、条目数 3，df 显示的挂载点从 / 变成了 /tmp。业务失败率约 0.3%。

**预防**：写临时文件的工作负载，统一用带 sizeLimit 的 emptyDir，设好临时存储的 request 和 limit。升级验收时看一眼可写层用量。对单个容器可写层的增长和 Evicted 事件告警。

**边界与反例**：DiskPressure 不一定是可写层撑出来的：镜像或日志目录是大头时，该清镜像、修日志轮转；空间够而 inode 用光时，驱逐信号是 inodesFree。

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

看 DiskPressure 是 True 还是 False，再看 Taints 里有没有调度限制。表头被过滤掉了，两个时间列哪个是起点，要回完整的 Conditions 里看。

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

按 NAME 对 DISK 和 INODES，看谁的可写层大得离谱。挂进来的卷不算在这一列里。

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

这是最近 10 分钟的渲染失败比例，用小数表示。要和驱逐挂上钩，得把失败时段和驱逐事件对上。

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

看 OBJECT 和 LAST SEEN，再读 MESSAGE 里的资源、阈值、可用量、容器用量和 request。阈值是裸字节，可用量带 Ki，先换成同一个单位。只留了末尾三行。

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

看 Avail 和 Use%，先看清 Mounted on 是不是要查的那块。df 不统计 inode，也不告诉你空间是谁占的。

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

三行分别是镜像内容、overlayfs 快照和 Pod 日志。快照目录里既有镜像解开的只读层，也有每个容器的可写层，大头落在这里，就再按容器拆。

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

三行依次是 /tmp 顶层的条目数、du 算出的目录用量、df 给出的所在文件系统。看 df 的挂载点是 / 还是单独挂的。

</details>

</details>

<details>
<summary>补充说明</summary>

快照目录里还包括镜像只读层，158G 不能全算给一个容器。crictl 的 DISK 按工具的显示单位读，INODES 是 inode 用量，目录等对象也算在内；GB 和 G 不能直接当成同一组 GiB。/tmp 里的条目是不是都是渲染临时目录、数据是不是都出自 node-r2 上这个容器，现有片段没有完整证明，要补查挂载信息和文件类型。现场验证压力随 Pod 迁移，要连续比较同一容器、目录和文件系统的增量，看旧容器清理和空间释放的时间是否吻合。18% 的失败率是不是驱逐中断造成的，要把失败任务和事件按时间对上。设了限额以后，kubelet 也是按统计周期驱逐超限的 Pod，不是写入时当场拒绝的硬配额。修复后事件查询没返回记录，只描述这一次查询；要说清连续无驱逐的时段，得记下查询时间、覆盖对象和事件保留范围。修复后 /tmp 的具体卷来源要看挂载信息。0.3% 的复验还应覆盖后续任务和新的统计窗口。镜像内容目录持续增长、节点上积了大量旧版本镜像时，才回头查镜像、清镜像。/var/log/pods 或 /var/log 持续增长、某个容器日志远超轮转上限时，才是日志问题。内核日志里出现 I/O error，或文件系统被重新挂成只读，再查磁盘本身。阈值明显高于实际需要、又查明没有持续增长的占用时，才考虑调低阈值。正常负载的临时数据量确实超过现有磁盘、限额也设好时，扩盘才有意义。镜像和容器数据单独放在 imagefs 时，阈值和驱逐顺序按两个文件系统分别计算。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

临时文件越积越多，先出事的是单个 Pod 还是整台节点？

临时文件计入节点文件系统，没有别的增长。及时清理时用量低于限额。单 Pod 限额小于节点压力前的余量，写入够慢，kubelet 来得及采样。限额靠统计和驱逐执行。

| 组别 | 临时文件清理 | 单 Pod 存储限额 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 及时清理 | 未设置限额 | 用量回落，节点余量稳定 | 及时清理让暂存数据有了上限，没设限额也不一定出现压力。一次看到空间充足，说的只是当前窗口，以后照样可能涨。 | 按同一个时间窗比较临时目录、可写层用量和节点可用空间。 |
| B | 及时清理 | 已设置并被统计 | 用量低于限额，没有超限驱逐 | 清理和限额各管各的。暂存量没越过限额时，保护机制用不着触发。没有驱逐，也不等于限额已经被正确统计。 | 核对限额字段和 kubelet 实际统计的范围，再看这个 Pod 的用量是否一直低于阈值。 |
| C | 持续遗留 | 未设置限额 | 节点可用空间一路下降 | 没有单 Pod 限额时，持续遗留可能先碰到节点压力阈值，再按节点驱逐规则处理。单凭节点压力认不出是谁占的。 | 分项核对可写层、卷、镜像和日志的增量，再关联节点压力和驱逐事件。 |
| D | 持续遗留 | 已设置并被统计 | 单个 Pod 超限后被驱逐 | 在固定的余量和采样假设下，kubelet 能先发现单 Pod 超限并驱逐它。限额修不了遗留逻辑，重建后还可能接着涨。 | 对照单 Pod 超限事件、统计值和节点剩余空间，再看重建后的增长趋势。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要 kind 或任意一次性测试集群，节点开启临时存储隔离（Kubernetes 默认开启）。读取 configz 和 stats/summary 需要节点代理权限。前 4 条命令只读。第 5 条起会创建一个 Pod，只往 1Mi 上限的 emptyDir 写 2 MiB，用来观察单个 Pod 超限被驱逐。它不制造节点压力，但有些环境里仍可能有影响：节点已有 DiskPressure，或可用空间接近驱逐阈值时，跳过这一部分。动手前先跑 kubectl config current-context，看清楚指向的是本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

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

- [从 merged 改文件，upper 里留下了什么？](overlay-copy.md)
- [Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md)
- [容器重启以后，/data 里的文件有时还在、有时没了](volume-mount.md)
- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

</details>

上一篇：[卷已经绑好了，报表缓存还是排不上节点](pvc-pending.md) · 下一篇：[发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
