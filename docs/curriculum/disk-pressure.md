# 渲染节点轮流亮起磁盘告警

三台渲染节点这几天轮流出现 DiskPressure，每次都有 Pod 被驱逐，过一阵又在另一台节点上重演。要找出是谁在吃磁盘，以及为什么压力会跟着走。

值班演练 · 第 13 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/disk-pressure) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| pdf-render 进程 | 文件何时创建与清理 |
| 容器可写层 | 哪些写入计入本层 |
| 节点磁盘 /var | 分别核对空间与 inode |
| kubelet 驱逐管理器 | 阈值来自哪一种信号 |
| 调度器 | 驱逐后副本去了哪里 |

## 现场问题

12 月 11 日 pdf-render 升级到 3.4.0。此后 node-r1、node-r2、node-r3 轮流出现 DiskPressure，每次持续数小时，然后消失，再出现在另一台节点上。render 命名空间里累积了十几个 Evicted 状态的 Pod。当前 node-r2 正处于 DiskPressure。

影响：被驱逐的 Pod 上正在执行的渲染任务失败，PDF 生成失败率约 18%；同节点上的其他工作负载也被驱逐过。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看 node-r2 的磁盘压力与污点

```bash
kubectl describe node node-r2 | grep -E 'DiskPressure|Taints'
```

<details>
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

```text
0.1842
```

</details>

## 提出判断与处置

### 判断候选

1. 镜像占满了磁盘
2. 容器日志没有轮转
3. 节点数据盘出现硬件或文件系统故障
4. 临时文件写进了容器可写层

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 清理节点上的无用镜像

```bash
crictl rmi --prune
```

2. 临时文件改写限额 emptyDir

```bash
kubectl -n render patch deployment pdf-render --type=strategic -p '{"spec":{"template":{"spec":{"volumes":[{"name":"tmp","emptyDir":{"sizeLimit":"2Gi"}}],"containers":[{"name":"pdf-render","volumeMounts":[{"name":"tmp","mountPath":"/tmp"}],"resources":{"requests":{"ephemeral-storage":"1Gi"},"limits":{"ephemeral-storage":"4Gi"}}}]}}}}'
kubectl -n render set image deployment/pdf-render pdf-render=registry.example/atlas/pdf-render:3.4.1   # 3.4.1 修复了失败路径的清理
```

3. 调低 kubelet 驱逐阈值

```bash
# 演练模拟：把 evictionHard 的 nodefs.available 从 10% 调到 1%
```

4. 给渲染节点换更大的磁盘

```bash
# 演练模拟：把渲染节点池的数据盘从 200 GiB 扩到 500 GiB
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 镜像占满了磁盘（不成立）：推翻依据：镜像内容只有 14 GiB，快照目录的增量来自 pdf-render 的可写层；驱逐后磁盘立即回落，而镜像并不会因驱逐被删除。何时再考虑：镜像内容目录持续增长，或节点上堆积了大量不再使用的镜像版本。
- 容器日志没有轮转（不成立）：推翻依据：/var/log/pods 只有 2.1 GiB，驱逐消息指向容器的临时存储用量。何时再考虑：/var/log/pods 或 /var/log 占用持续增长，某个容器日志文件远超轮转上限。
- 节点数据盘出现硬件或文件系统故障（不成立）：推翻依据：压力在三台节点间随 pdf-render 迁移，驱逐后空间立即释放；没有 I/O 错误或只读挂载。何时再考虑：内核日志出现 I/O error，或文件系统被重新挂载为只读。
- 临时文件写进了容器可写层（成立）：pdf-render 的 /tmp 在 overlay 可写层上，3.4.0 渲染失败时不删除临时目录，可写层增长到 131 GiB。Pod 没有临时存储限额，kubelet 只能在整个节点告急时才驱逐它，压力随 Pod 迁移。

### 处置说明

- 清理节点上的无用镜像（不采用）：只能释放未被使用的镜像，镜像内容总共才 14 GiB，pdf-render 的可写层会继续增长。何时适用：镜像内容目录确实是主要占用，且节点上有大量旧版本镜像。
- 临时文件改写限额 emptyDir（有效）：emptyDir 的 sizeLimit 与容器的临时存储限额让 kubelet 在 pdf-render 自己超限时只驱逐它，不必等整个节点告急、牵连邻居；请求值也让调度器能计入它的磁盘需求。3.4.1 修复清理逻辑，消除泄漏本身。改完复查节点压力、驱逐事件、可写层用量和渲染失败率。
- 调低 kubelet 驱逐阈值（不采用）：只是推迟驱逐，泄漏照旧；阈值过低时磁盘可能被写满，节点上的 kubelet、containerd 和所有 Pod 都会受影响。何时适用：阈值明显高于节点实际需要，并且已经确认没有持续增长的占用。
- 给渲染节点换更大的磁盘（不采用）：只能把下一次驱逐推迟几天，压力照样会轮流出现，成本也更高。何时适用：负载的正常临时数据量确实超过现有磁盘，并且已经设好限额。

### 证据解释

**查看 node-r2 的磁盘压力与污点**：kubelet 判定 node-r2 磁盘压力，并加上 NoSchedule 污点，新 Pod 不再调度过来。这个状态只说明「磁盘不够」，不说明是谁占的。修复后压力解除、污点移除，这是节点层的状态复验。

**查看 render 命名空间的驱逐事件**：三次驱逐都点名同一个容器 pdf-render，每次在节点资源告急时占用约 131 GiB 临时存储，请求为 0。驱逐后 Pod 换节点重建，旧容器的可写层被删除，原节点的压力随之消失，新节点上又从零开始累积，这就是「轮流」的来历。修复后近 1 小时没有驱逐事件。

**在 node-r2 上查看 /var 所在文件系统**：kubelet 的驱逐阈值是 nodefs.available&lt;10%，约 19.7 GiB；当前可用 17 GiB，已低于阈值。修复后可用 148 GiB。

**在 node-r2 上分项统计镜像、快照与日志**：镜像内容只有 14 GiB，容器日志 2.1 GiB，大头在 overlayfs 快照目录。快照目录同时包含镜像解包后的只读层和每个容器的可写层，需要再按容器拆分。修复后快照目录回到 27 GiB，镜像与日志基本不变。

**在 node-r2 上查看各容器的可写层用量**：DISK 列是容器可写层的用量。pdf-render 一个容器就写了 131 GiB、4.8 万个文件，其他容器只有几十 kB。修复后 pdf-render 的临时文件写到 emptyDir 卷，不再进入可写层。

**查看渲染容器的 /tmp**：/tmp 位于容器的根文件系统，也就是 overlay 可写层，里面积累了 4.8 万个渲染临时目录。3.4.0 在渲染失败时不再删除临时目录（演练设定），Pod 又没有临时存储限额，只能一直写到节点告急。修复后 /tmp 是单独挂载的 emptyDir，只剩正在处理的少量文件。

**查询 PDF 渲染失败率**：修复前约 18% 的渲染任务失败，主要来自驱逐时中断的任务。修复后降到 0.3%，回到升级前的水平，这是业务层复验。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：evictions、du、stats。处置生效后重新检查：node、stats、business。

### 查看 node-r2 的磁盘压力与污点

```bash
kubectl describe node node-r2 | grep -E 'DiskPressure|Taints'
```

<details>
<summary>展开修复后观察</summary>

```text
Taints:             <none>
  DiskPressure     False   Tue, 15 Dec 2026 11:52:30 +0800   Tue, 15 Dec 2026 11:08:14 +0800   KubeletHasNoDiskPressure     kubelet has no disk pressure
```

</details>

### 在 node-r2 上查看各容器的可写层用量

```bash
crictl stats
```

<details>
<summary>展开修复后观察</summary>

```text
CONTAINER           NAME                CPU %               MEM                 DISK                INODES
e8a4c1f7b3d60       pdf-render          198.72              1.79GB              36.9kB              11
a07e6c4b9d215       log-agent           1.08                86.1MB              41.0kB              12
c93b2d7f1e486       metrics-agent       0.91                52.3MB              28.7kB              9
```

</details>

### 查询 PDF 渲染失败率

```bash
curl -s https://prometheus.ops.example/api/v1/query --data-urlencode 'query=sum(rate(render_jobs_total{result="failed"}[10m])) / sum(rate(render_jobs_total[10m]))' | jq -r '.data.result[0].value[1]'
```

<details>
<summary>展开修复后观察</summary>

```text
0.0031
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看 render 命名空间的驱逐事件

```text
No resources found in render namespace.
```

### 在 node-r2 上查看 /var 所在文件系统

```text
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme1n1    197G   49G  148G  25% /var
```

### 在 node-r2 上分项统计镜像、快照与日志

```text
14G	/var/lib/containerd/io.containerd.content.v1.content
27G	/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs
1.9G	/var/log/pods
```

### 查看渲染容器的 /tmp

```text
3
2.4M	/tmp
/dev/nvme1n1            197.0G     49.0G    148.0G  25% /tmp
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：pdf-render 3.4.0 在渲染失败时不再删除 /tmp 下的临时目录（演练设定）。/tmp 位于容器的 overlay 可写层，Pod 没有临时存储请求与限额，可写层一路增长到 131 GiB，使节点可用空间低于 kubelet 的驱逐阈值。kubelet 按临时存储用量驱逐 pdf-render，Pod 换节点重建，压力随之转移。

**机制**：容器写入根文件系统的数据落在 overlayfs 的可写层，与镜像、日志共用节点的 /var 文件系统。kubelet 周期性统计 nodefs 可用空间；低于 evictionHard 阈值时设置 DiskPressure、加上污点，并按临时存储用量超出请求的程度挑选 Pod 驱逐。容器删除时可写层随之删除，所以压力在驱逐后消失。设置了限额时，kubelet 会在单个 Pod 超限时直接驱逐它，不必等到节点级压力。

**预防**：要求写临时文件的工作负载使用带 sizeLimit 的 emptyDir，并设置临时存储请求与限额；在升级验收中观察可写层用量；对单容器可写层增长和 Evicted 事件设置告警。

**边界与反例**：若镜像内容目录或日志目录是主要占用，应清理镜像或修复日志轮转；若 inode 耗尽而空间充足，驱逐信号是 inodesFree；若磁盘被只读重挂或出现 I/O 错误，属于硬件或文件系统问题。镜像与容器数据单独放在 imagefs 时，阈值与驱逐顺序按两个文件系统分别计算。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

临时文件增长会先影响单 Pod 还是整个节点？

临时文件计入节点文件系统，无其他增长。及时清理时用量低于限额。单 Pod 限额低于节点压力前余量，写入足够慢供 kubelet 采样。限额靠统计与驱逐执行。

| 组别 | 临时文件清理 | 单 Pod 存储限额 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 及时清理 | 未设置限额 | 文件用量回落，节点余量稳定 | 清理让暂存数据有界，未设限额也未必出现压力。一次空间充足只能描述当前窗口，不能证明未来不会增长。 | 按相同窗口比较临时目录、可写层用量和节点可用空间。 |
| B | 及时清理 | 已设置并被统计 | 用量低于限额，无超限驱逐 | 清理与限额独立存在。暂存量未越限时，保护不必触发。无驱逐也不能据此证明限额已经被正确统计。 | 核对限额字段与 kubelet 实际统计范围，再看该 Pod 用量是否持续低于阈值。 |
| C | 持续遗留 | 未设置限额 | 节点可用空间逐步下降 | 没有单 Pod 限额时，持续遗留可能先触及节点压力阈值，随后按节点驱逐规则处理。不能仅凭压力锁定占用者。 | 分项核对可写层、卷、镜像和日志增量，再关联节点压力与驱逐事件。 |
| D | 持续遗留 | 已设置并被统计 | 单 Pod 超限后被驱逐 | 在固定的余量和采样假设下，kubelet 可先发现单 Pod 超限并驱逐。限额不修复遗留逻辑，重建后仍可能重复增长。 | 对齐单 Pod 超限事件、统计值及节点剩余空间，并检查重建后的增长趋势。 |

</details>

## 独立复现与预检

kind 或任意一次性测试集群，节点开启临时存储隔离（Kubernetes 默认开启）；读取 configz 与 stats/summary 需要节点代理权限。前 4 条命令只读。第 5 条起创建一个 Pod，只向 1Mi 上限的 emptyDir 写入 2 MiB，用于观察单个 Pod 超限被驱逐；它不制造节点压力，但不能保证任何环境都不受影响：节点已有 DiskPressure 或可用空间接近驱逐阈值时跳过这一部分。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。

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

预期与验证：只读部分：节点 DiskPressure 为 False，evictionHard 列出 nodefs.available 等阈值，stats/summary 给出节点文件系统的可用与总容量，可据此算出距阈值的余量。Pod 部分：writer 向 emptyDir 写入 2 MiB，超过 1Mi 的 sizeLimit，kubelet 下一轮统计后驱逐它，Pod 状态为 Failed Evicted，事件说明 emptyDir 用量超过上限。统计周期因节点而异，可能需要 1 至 2 分钟；节点级 DiskPressure 不会因此出现。

## 清理

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。只做了前 4 条只读查询时无需清理。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本案的节点、容量、事件与命令输出为教学推演，不是实测样本；「3.4.0 失败路径不清理临时目录」是演练设定。驱逐消息的结构参照 kubelet 的驱逐提示格式，具体数值为推演。驱逐信号、阈值与选择顺序以 Kubernetes 文档为准。OverlayFS 复制写与删除的实测见课程仓库 labs/linux（观察项 linux-overlay-copy），它不涉及 kubelet 驱逐。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

- [Kubernetes 文档：Node-pressure Eviction](<https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/>)
- [Kubernetes 文档：Resource Management for Pods and Containers（Local ephemeral storage）](<https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#local-ephemeral-storage>)
- [Kubernetes 文档：Volumes（emptyDir）](<https://kubernetes.io/docs/concepts/storage/volumes/#emptydir>)

## 关联课程与演练

- [overlay-copy](overlay-copy.md)
- [node-pressure](node-pressure.md)
- [volume-mount](volume-mount.md)
- [oom-restart](oom-restart.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
