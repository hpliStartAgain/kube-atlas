# 超时之后，名字已被占用

一个新副本先报创建超时，紧接着报容器名已被保留。值班同事想重启运行时或删掉容器。要先分清：超时的是调用，还是操作本身；冲突是新的故障，还是上一次操作的余波。

值班演练 · 第 17 项 · 预计 35 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/cri-timeout) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubelet SyncPod | 本轮同步看到了哪些状态 |
| CRI 客户端（2 分钟时限） | 时限约束哪一侧等待 |
| containerd CRI 服务 | 按请求身份对齐起止 |
| 容器名保留表 | 保留名字对应哪个 ID |
| 容器与 Task | 分开查看创建与启动 |

| 区域 | 对象 |
| --- | --- |
| kubelet | kubelet SyncPod、CRI 客户端（2 分钟时限） |
| containerd | containerd CRI 服务、容器名保留表、容器与 Task |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| kubelet SyncPod | CRI 客户端（2 分钟时限） | 控制信息 | 按观察到的状态计算 attempt |
| CRI 客户端（2 分钟时限） | containerd CRI 服务 | 控制信息 | CreateContainer（R1 attempt 0） |
| containerd CRI 服务 | 容器名保留表 | 控制信息 | 保留名字 …\_0 |
| CRI 客户端（2 分钟时限） | kubelet SyncPod | 返回 | 2 分钟到期：DeadlineExceeded |
| containerd CRI 服务 | 容器与 Task | 请求转发 | R1 在超时后继续完成：容器 3f7a 已创建 |
| 容器名保留表 | containerd CRI 服务 | 返回 | R2 attempt 0：名字已被 3f7a 保留 |

## 现场问题

10:01 node-c 维护，report-api 的一个副本被重建到 node-d。10:04:11 新副本报 context deadline exceeded，10:04:23 又报 failed to reserve container name，状态为 CreateContainerError。node-d 上其他 Pod 运行正常。10:05 值班同事接到告警。

影响：report-api 只剩 1 个副本对外服务，导出接口 P95 延迟从约 0.9 秒升到约 3.8 秒，没有请求失败。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看新副本的状态

```bash
kubectl get pod report-api-6f7d9c8b5-x4k2m -n report -o wide
```

<details>
<summary>展开故障时观察</summary>

```text
NAME                         READY   STATUS                 RESTARTS   AGE    IP              NODE     NOMINATED NODE   READINESS GATES
report-api-6f7d9c8b5-x4k2m   0/1     CreateContainerError   0          3m7s   198.51.100.212  node-d   <none>           <none>
```

</details>

### 查看新副本的事件

```bash
kubectl describe pod report-api-6f7d9c8b5-x4k2m -n report | sed -n '/^Events:/,$p'
```

<details>
<summary>展开故障时观察</summary>

```text
Events:
  Type     Reason     Age                 From               Message
  ----     ------     ----                ----               -------
  Normal   Scheduled  3m7s                default-scheduler  Successfully assigned report/report-api-6f7d9c8b5-x4k2m to node-d
  Normal   Pulled     42s (x2 over 2m54s) kubelet, node-d    Container image "registry.example/atlas/report-api:2.3.1" already present on machine
  Warning  Failed     54s                 kubelet, node-d    Error: context deadline exceeded
  Warning  Failed     42s                 kubelet, node-d    Error: failed to reserve container name "report-api_report-api-6f7d9c8b5-x4k2m_report_5b1c9e47-2a8d-4f36-b0e2-9d7c61a4f830_0": name "report-api_report-api-6f7d9c8b5-x4k2m_report_5b1c9e47-2a8d-4f36-b0e2-9d7c61a4f830_0" is reserved for "3f7a8e2c91d4b6057e3a9c1f2d8b4e60a7c35f9e1b2d4c86f0a3e7d5c9b1f428"
```

</details>

### 在 node-d 上查看 containerd 对这几次请求的记录

```bash
journalctl -u containerd --since '10:02' --until '10:06' --no-pager | grep -E 'CreateContainer within sandbox|StartContainer'
```

<details>
<summary>展开故障时观察</summary>

```text
Dec 15 10:02:11 node-d containerd[1187]: time="2026-12-15T10:02:11.402871233+08:00" level=info msg="CreateContainer within sandbox \"a91d4c7e2f6b30d58e4a1c97b2f60e3d8a5c4b19e7f2d06a3c8b5e1f4d9a7c20\" for container &ContainerMetadata{Name:report-api,Attempt:0,}"
Dec 15 10:04:23 node-d containerd[1187]: time="2026-12-15T10:04:23.511046982+08:00" level=info msg="CreateContainer within sandbox \"a91d4c7e2f6b30d58e4a1c97b2f60e3d8a5c4b19e7f2d06a3c8b5e1f4d9a7c20\" for container &ContainerMetadata{Name:report-api,Attempt:0,}"
Dec 15 10:04:23 node-d containerd[1187]: time="2026-12-15T10:04:23.512338417+08:00" level=error msg="CreateContainer within sandbox \"a91d4c7e2f6b30d58e4a1c97b2f60e3d8a5c4b19e7f2d06a3c8b5e1f4d9a7c20\" for &ContainerMetadata{Name:report-api,Attempt:0,} failed" error="failed to reserve container name \"report-api_report-api-6f7d9c8b5-x4k2m_report_5b1c9e47-2a8d-4f36-b0e2-9d7c61a4f830_0\": name \"report-api_report-api-6f7d9c8b5-x4k2m_report_5b1c9e47-2a8d-4f36-b0e2-9d7c61a4f830_0\" is reserved for \"3f7a8e2c91d4b6057e3a9c1f2d8b4e60a7c35f9e1b2d4c86f0a3e7d5c9b1f428\""
Dec 15 10:04:48 node-d containerd[1187]: time="2026-12-15T10:04:48.773519604+08:00" level=info msg="CreateContainer within sandbox \"a91d4c7e2f6b30d58e4a1c97b2f60e3d8a5c4b19e7f2d06a3c8b5e1f4d9a7c20\" for &ContainerMetadata{Name:report-api,Attempt:0,} returns container id \"3f7a8e2c91d4b6057e3a9c1f2d8b4e60a7c35f9e1b2d4c86f0a3e7d5c9b1f428\""
```

</details>

### 在 node-d 上列出这个容器的所有实例

```bash
crictl ps -a --name report-api
```

<details>
<summary>展开故障时观察</summary>

```text
CONTAINER           IMAGE               CREATED             STATE               NAME                ATTEMPT             POD ID
3f7a8e2c91d4b       7e3a9c1f2d8b4       17 seconds ago      Created             report-api          0                   a91d4c7e2f6b
```

</details>

### 查看 node-d 上 CreateContainer 的耗时分布与错误数

```bash
kubectl get --raw /api/v1/nodes/node-d/proxy/metrics | grep -E '^kubelet_runtime_operations_(duration_seconds_(bucket|count)|errors_total)\{operation_type="create_container"' | grep -E 'le="10"|le="\+Inf"|_count|errors'
```

<details>
<summary>展开故障时观察</summary>

```text
kubelet_runtime_operations_duration_seconds_bucket{operation_type="create_container",le="10"} 413
kubelet_runtime_operations_duration_seconds_bucket{operation_type="create_container",le="+Inf"} 414
kubelet_runtime_operations_duration_seconds_count{operation_type="create_container"} 414
kubelet_runtime_operations_errors_total{operation_type="create_container"} 2
```

</details>

### 查看 node-d 上其他 Pod

```bash
kubectl get pods -A --field-selector spec.nodeName=node-d
```

<details>
<summary>展开故障时观察</summary>

```text
NAMESPACE     NAME                          READY   STATUS                 RESTARTS   AGE
kube-system   kube-proxy-9vq2d              1/1     Running                0          41d
monitoring    node-exporter-6kz8w           1/1     Running                0          41d
report        report-api-6f7d9c8b5-x4k2m    0/1     CreateContainerError   0          3m7s
shop          cart-6f8b9c7d5-2nq7l          1/1     Running                0          5d
shop          inventory-5d9c7b6f4-7hv3p     1/1     Running                0          5d
```

</details>

### 在 node-d 上查看当前磁盘状态

```bash
iostat -dx nvme0n1 5 2 | tail -n 3
```

<details>
<summary>展开故障时观察</summary>

```text
Device            r/s     w/s     rkB/s     wkB/s   rrqm/s   wrqm/s  %rrqm  %wrqm r_await w_await aqu-sz rareq-sz wareq-sz  svctm  %util
nvme0n1          3.20   41.60     51.20    912.80     0.00    18.40   0.00  30.67    0.41    0.88   0.04    16.00    21.94   0.22   0.98
```

</details>

### 查询导出接口的 P95 延迟

```bash
curl -s https://prometheus.ops.example/api/v1/query --data-urlencode 'query=histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{service="report-api",route="/api/export"}[5m])))' | jq -r '.data.result[0].value[1]'
```

<details>
<summary>展开故障时观察</summary>

```text
3.812
```

</details>

## 提出判断与处置

### 判断候选

1. 镜像拉取太慢导致超时
2. attempt 计算缺陷让 Pod 永久卡住
3. 首次创建超时后仍在运行，重试撞上同名保留
4. containerd 元数据损坏

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 重启 node-d 的 containerd

```bash
# 演练模拟：在 node-d 上重启 containerd 服务
```

2. 删除 Pod 让它重新调度

```bash
kubectl -n report delete pod report-api-6f7d9c8b5-x4k2m
```

3. 用 crictl 删除保留的容器

```bash
# 演练模拟：在 node-d 上执行 crictl rm 3f7a8e2c91d4b
```

4. 只读取证后等待下一轮同步

```bash
crictl ps -a --name report-api
journalctl -u containerd --since '10:00' --no-pager > /tmp/containerd-1000.log
kubectl get --raw /api/v1/nodes/node-d/proxy/metrics > /tmp/kubelet-metrics-1005.txt
kubectl -n report get pod report-api-6f7d9c8b5-x4k2m -w
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 镜像拉取太慢导致超时（不成立）：推翻依据：事件显示镜像已在本地，CreateContainer 发生在拉取之后；containerd 日志中慢的是创建请求本身。何时再考虑：事件中 Pulling 持续很久，或超时发生在 PullImage 调用上。
- attempt 计算缺陷让 Pod 永久卡住（不成立）：推翻依据：R1 完成后，下一轮同步改用 attempt 1，1.2 秒创建成功，Pod 已经恢复。上游讨论中维护者认为这种冲突是慢调用后的预期行为，「永久卡住」没有被复现，原因也未查明。何时再考虑：R1 早已返回，后续多轮同步仍以同一 attempt 冲突，长时间不能收敛。
- 首次创建超时后仍在运行，重试撞上同名保留（成立）：R1 在 kubelet 一侧超时，但在 containerd 中继续执行，2 分 37 秒后创建出容器 3f7a…。R2 发出时 kubelet 还看不到这个容器，沿用 attempt 0，撞上 R1 保留的名字。R1 的容器可见后，R3 使用 attempt 1 成功。R1 为什么慢，现有证据无法确定。
- containerd 元数据损坏（不成立）：推翻依据：保留名字的 3f7a… 是一个真实存在、可以列出的容器，正是 R1 的产物；R3 创建成功，节点上其他 Pod 正常。何时再考虑：名字被一个 crictl 查不到的 ID 保留，并且冲突在多轮同步后依然存在。

### 处置说明

- 重启 node-d 的 containerd（不采用）：会打断节点上所有正在进行的运行时操作，也会丢掉 R1 前后的现场；containerd 并没有失去响应，R1 已经完成。何时适用：crictl 等只读命令也无法返回，containerd 失去响应，并已收集好诊断信息。
- 删除 Pod 让它重新调度（不采用）：新 Pod 很可能直接成功，但旧容器、事件和时间线随之消失，慢调用的证据也没了；而当前 Pod 在下一轮同步时本来就会自行恢复。何时适用：R1 已返回后冲突仍持续多轮，并且已经保存好日志、容器列表和指标。
- 用 crictl 删除保留的容器（不采用）：绕过 kubelet 直接修改运行时状态，可能与 kubelet 正在进行的同步竞争；而 3f7a… 本来就会在新实例启动后由 kubelet 回收。何时适用：kubelet 已长时间无法自行收敛，并已与运行时维护者确认手工清理步骤。
- 只读取证后等待下一轮同步（有效）：containerd 日志已显示 R1 完成、容器 3f7a… 已存在，kubelet 下一轮同步会改用 attempt 1。先保存日志、容器列表和指标，再观察 Pod 是否自行恢复，不做破坏现场的操作。恢复后复查 Pod 状态、attempt 1 的创建耗时与导出延迟，并把「R1 为什么慢」作为待查项记录下来。

### 证据解释

**查看新副本的状态**：Pod 已有 IP，说明沙箱和网络已就绪，卡在业务容器的创建。修复后同一个 Pod 进入 Running，这是状态复验。RESTARTS 为 1 并不是进程崩溃：kubelet 用 attempt 记录容器的第几次创建，第二次创建使用 attempt 1，就会显示为 1。

**查看新副本的事件**：此刻是 10:05:05。镜像已在本地，第一次创建请求从 10:02:11 发出，10:04:11 在 kubelet 一侧到达 2 分钟时限。12 秒后的第二次请求没有等待，立即报告名字 …\_0 已被容器 3f7a… 保留。超时只说明 kubelet 不再等待，不说明 containerd 中的操作已经失败。修复后出现 Created 与 Started。

**在 node-d 上查看 containerd 对这几次请求的记录**：这是判断的关键：10:02:11 收到的第一次请求（R1）在 10:04:48 才返回容器 ID 3f7a…，用时 2 分 37 秒，晚于 kubelet 10:04:11 的超时。10:04:23 的第二次请求（R2）仍是 Attempt:0，撞上 R1 保留的名字。修复后的记录中，10:05:31 的第三次请求（R3）改用 Attempt:1，1.2 秒返回，随后启动成功。日志能证明 R1 慢，不能说明它为什么慢。

**在 node-d 上列出这个容器的所有实例**：R1 的终态是一个已创建但从未启动的容器 3f7a…，ATTEMPT 为 0。它存在，说明保留名字的正是 R1 本身，而不是丢失的元数据。kubelet 下一轮同步看到这个容器后，会按 attempt 1 创建新实例。修复后 attempt 1 的实例在运行，attempt 0 的实例留待 kubelet 垃圾回收。

**查看 node-d 上 CreateContainer 的耗时分布与错误数**：节点启动以来 414 次 CreateContainer 中只有 1 次超过 10 秒，就是 R1；2 次错误分别是 R1 的超时和 R2 的冲突。修复后多出的 1 次（R3）在 10 秒内完成，错误数没有增加：后续调用已回到时限内。这些计数只记录 kubelet 一侧看到的耗时，不包含慢的原因。

**查看 node-d 上其他 Pod**：其他 Pod 一直在运行，节点没有整体失效。但这是一条弱反证：这些 Pod 在 10:02 至 10:04 之间没有发起创建请求，它们正常运行不能证明 containerd 当时处理创建请求不慢。

**在 node-d 上查看当前磁盘状态**：现在磁盘延迟不到 1 毫秒、利用率约 1%，看不出压力。但这是此刻的状态，不能回溯 10:02 至 10:04 的情况；节点上也没有保留那段时间的细粒度 I/O 记录。慢调用的触发因素因此无法从这里确认，也不能排除。

**查询导出接口的 P95 延迟**：修复前只有一个副本处理导出，P95 约 3.8 秒。修复后两个副本都在服务，回到约 0.9 秒，这是业务层复验。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：events、containerd-log、crictl。处置生效后重新检查：pod、latency、business。

### 查看新副本的状态

```bash
kubectl get pod report-api-6f7d9c8b5-x4k2m -n report -o wide
```

<details>
<summary>展开修复后观察</summary>

```text
NAME                         READY   STATUS    RESTARTS   AGE    IP              NODE     NOMINATED NODE   READINESS GATES
report-api-6f7d9c8b5-x4k2m   1/1     Running   1          4m42s  198.51.100.212  node-d   <none>           <none>
```

</details>

### 查看 node-d 上 CreateContainer 的耗时分布与错误数

```bash
kubectl get --raw /api/v1/nodes/node-d/proxy/metrics | grep -E '^kubelet_runtime_operations_(duration_seconds_(bucket|count)|errors_total)\{operation_type="create_container"' | grep -E 'le="10"|le="\+Inf"|_count|errors'
```

<details>
<summary>展开修复后观察</summary>

```text
kubelet_runtime_operations_duration_seconds_bucket{operation_type="create_container",le="10"} 414
kubelet_runtime_operations_duration_seconds_bucket{operation_type="create_container",le="+Inf"} 415
kubelet_runtime_operations_duration_seconds_count{operation_type="create_container"} 415
kubelet_runtime_operations_errors_total{operation_type="create_container"} 2
```

</details>

### 查询导出接口的 P95 延迟

```bash
curl -s https://prometheus.ops.example/api/v1/query --data-urlencode 'query=histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{service="report-api",route="/api/export"}[5m])))' | jq -r '.data.result[0].value[1]'
```

<details>
<summary>展开修复后观察</summary>

```text
0.917
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看新副本的事件

```text
Events:
  Type     Reason     Age                 From               Message
  ----     ------     ----                ----               -------
  Normal   Scheduled  4m42s               default-scheduler  Successfully assigned report/report-api-6f7d9c8b5-x4k2m to node-d
  Normal   Pulled     69s (x3 over 4m29s) kubelet, node-d    Container image "registry.example/atlas/report-api:2.3.1" already present on machine
  Warning  Failed     2m29s               kubelet, node-d    Error: context deadline exceeded
  Warning  Failed     2m17s               kubelet, node-d    Error: failed to reserve container name "report-api_report-api-6f7d9c8b5-x4k2m_report_5b1c9e47-2a8d-4f36-b0e2-9d7c61a4f830_0": name "report-api_report-api-6f7d9c8b5-x4k2m_report_5b1c9e47-2a8d-4f36-b0e2-9d7c61a4f830_0" is reserved for "3f7a8e2c91d4b6057e3a9c1f2d8b4e60a7c35f9e1b2d4c86f0a3e7d5c9b1f428"
  Normal   Created    68s                 kubelet, node-d    Created container report-api
  Normal   Started    67s                 kubelet, node-d    Started container report-api
```

### 在 node-d 上查看 containerd 对这几次请求的记录

```text
Dec 15 10:02:11 node-d containerd[1187]: time="2026-12-15T10:02:11.402871233+08:00" level=info msg="CreateContainer within sandbox \"a91d4c7e2f6b30d58e4a1c97b2f60e3d8a5c4b19e7f2d06a3c8b5e1f4d9a7c20\" for container &ContainerMetadata{Name:report-api,Attempt:0,}"
Dec 15 10:04:23 node-d containerd[1187]: time="2026-12-15T10:04:23.511046982+08:00" level=info msg="CreateContainer within sandbox \"a91d4c7e2f6b30d58e4a1c97b2f60e3d8a5c4b19e7f2d06a3c8b5e1f4d9a7c20\" for container &ContainerMetadata{Name:report-api,Attempt:0,}"
Dec 15 10:04:23 node-d containerd[1187]: time="2026-12-15T10:04:23.512338417+08:00" level=error msg="CreateContainer within sandbox \"a91d4c7e2f6b30d58e4a1c97b2f60e3d8a5c4b19e7f2d06a3c8b5e1f4d9a7c20\" for &ContainerMetadata{Name:report-api,Attempt:0,} failed" error="failed to reserve container name \"report-api_report-api-6f7d9c8b5-x4k2m_report_5b1c9e47-2a8d-4f36-b0e2-9d7c61a4f830_0\": name \"report-api_report-api-6f7d9c8b5-x4k2m_report_5b1c9e47-2a8d-4f36-b0e2-9d7c61a4f830_0\" is reserved for \"3f7a8e2c91d4b6057e3a9c1f2d8b4e60a7c35f9e1b2d4c86f0a3e7d5c9b1f428\""
Dec 15 10:04:48 node-d containerd[1187]: time="2026-12-15T10:04:48.773519604+08:00" level=info msg="CreateContainer within sandbox \"a91d4c7e2f6b30d58e4a1c97b2f60e3d8a5c4b19e7f2d06a3c8b5e1f4d9a7c20\" for &ContainerMetadata{Name:report-api,Attempt:0,} returns container id \"3f7a8e2c91d4b6057e3a9c1f2d8b4e60a7c35f9e1b2d4c86f0a3e7d5c9b1f428\""
Dec 15 10:05:31 node-d containerd[1187]: time="2026-12-15T10:05:31.624907315+08:00" level=info msg="CreateContainer within sandbox \"a91d4c7e2f6b30d58e4a1c97b2f60e3d8a5c4b19e7f2d06a3c8b5e1f4d9a7c20\" for container &ContainerMetadata{Name:report-api,Attempt:1,}"
Dec 15 10:05:32 node-d containerd[1187]: time="2026-12-15T10:05:32.841266093+08:00" level=info msg="CreateContainer within sandbox \"a91d4c7e2f6b30d58e4a1c97b2f60e3d8a5c4b19e7f2d06a3c8b5e1f4d9a7c20\" for &ContainerMetadata{Name:report-api,Attempt:1,} returns container id \"8c2e5f91a3d7b40e6c18f2a9d5b3e7c04f6a1d8e3b9c2f57a0d4e6b8c1f3a925\""
Dec 15 10:05:32 node-d containerd[1187]: time="2026-12-15T10:05:32.903174452+08:00" level=info msg="StartContainer for \"8c2e5f91a3d7b40e6c18f2a9d5b3e7c04f6a1d8e3b9c2f57a0d4e6b8c1f3a925\""
Dec 15 10:05:33 node-d containerd[1187]: time="2026-12-15T10:05:33.271589630+08:00" level=info msg="StartContainer for \"8c2e5f91a3d7b40e6c18f2a9d5b3e7c04f6a1d8e3b9c2f57a0d4e6b8c1f3a925\" returns successfully"
```

### 在 node-d 上列出这个容器的所有实例

```text
CONTAINER           IMAGE               CREATED              STATE               NAME                ATTEMPT             POD ID
8c2e5f91a3d7b       7e3a9c1f2d8b4       About a minute ago   Running             report-api          1                   a91d4c7e2f6b
3f7a8e2c91d4b       7e3a9c1f2d8b4       About a minute ago   Created             report-api          0                   a91d4c7e2f6b
```

### 查看 node-d 上其他 Pod

```text
NAMESPACE     NAME                          READY   STATUS    RESTARTS   AGE
kube-system   kube-proxy-9vq2d              1/1     Running   0          41d
monitoring    node-exporter-6kz8w           1/1     Running   0          41d
report        report-api-6f7d9c8b5-x4k2m    1/1     Running   1          4m42s
shop          cart-6f8b9c7d5-2nq7l          1/1     Running   0          5d
shop          inventory-5d9c7b6f4-7hv3p     1/1     Running   0          5d
```

### 在 node-d 上查看当前磁盘状态

```text
Device            r/s     w/s     rkB/s     wkB/s   rrqm/s   wrqm/s  %rrqm  %wrqm r_await w_await aqu-sz rareq-sz wareq-sz  svctm  %util
nvme0n1          2.80   39.20     44.80    861.60     0.00    16.80   0.00  30.00    0.38    0.91   0.04    16.00    21.98   0.21   0.92
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：已确认：第一次 CreateContainer（R1）用时 2 分 37 秒，超过 kubelet 的 2 分钟调用时限；kubelet 停止等待并报告超时，但 containerd 继续执行并创建出容器。R1 完成前，kubelet 的第二次请求沿用 attempt 0，撞上 R1 保留的名字。R1 的容器可见后，第三次请求使用 attempt 1，1.2 秒完成，Pod 恢复。未确认：R1 为什么慢。当前磁盘指标正常，但无法回溯当时的情况，触发因素保留为待查项。

**机制**：kubelet 通过 gRPC 调用 CRI，每次调用带 runtime-request-timeout（默认 2 分钟）的时限。时限到期只取消 kubelet 一侧的等待，不保证运行时中的操作随之停止。containerd 为每个容器名做保留，名字包含 attempt，以防同名容器被重复创建。kubelet 按它观察到的容器状态计算 attempt；在上一次操作的结果可见之前重试，就会使用相同的名字，引发冲突。上游 #94085 的讨论中，维护者用这一时序解释了冲突，并认为这是慢调用后的预期行为。

**预防**：监控 kubelet 的 CRI 调用耗时与错误数，对超过时限的调用告警；出现超时时先保留 containerd 日志和容器列表，再决定是否干预；把 runtime-request-timeout 保持为默认值，不要为掩盖慢调用而随意调高；为节点保留足够细粒度的 I/O 与运行时指标，以便回溯慢调用发生的时段。

**边界与反例**：若 R1 早已返回、后续多轮同步仍以同一 attempt 冲突，或保留名字的 ID 查不到，本案的时序解释不足以说明问题；上游 issue 报告过 Pod 长时间卡住的情况，维护者表示无法解释其原因，不能把本案的恢复推广到那种情况。若 crictl 也无法返回，问题是 containerd 失去响应。若 CreateContainerError 带有挂载、权限或配置错误，属于其他原因。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同名冲突能说明首次创建停在哪一步吗？

沿用本案名字含 attempt 的实现，首次名字仍被保留，后续创建无其他故障。不同 attempt 仅比较命名边界，不表示 kubelet 会在首次结果不可见时自动递增。

| 组别 | 首次创建进度 | 重试容器名 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍在执行 | 沿用同一名字 | 同名请求被拒绝 | 名字在首次创建期间已被保留，重试可在入口处冲突。调用超时不能证明服务端已停止，也不能说明首次操作为何慢。 | 按沙箱、名字和容器 ID 对齐首次请求起点、重试冲突与后续返回。 |
| B | 仍在执行 | 使用不同 attempt | 另名请求可进入创建 | 另一个 attempt 产生不同名字，绕开的是同名保留检查。首次操作仍可能继续，不能把另名受理解释为旧操作取消。 | 比较两次请求的完整名字、attempt 与各自返回 ID，并跟踪首次操作终态。 |
| C | 已创建未启动 | 沿用同一名字 | 同名请求仍被拒绝 | 首次创建成功后容器仍占用名字，同名冲突可以继续出现。已创建也不表示已有运行中的 Task。 | 把保留的 ID 与容器列表对应，再独立查看该 ID 的状态和启动记录。 |
| D | 已创建未启动 | 使用不同 attempt | 另名容器可与旧容器并存 | 名字不同允许创建另一个容器，旧容器仍待后续管理。第二个容器是否启动和业务是否恢复，需要另外验证。 | 分别核对两个 ID 的创建与启动状态，再关联 Pod 状态和业务延迟。 |

</details>

## 独立复现与预检

任意测试集群的一个节点，具备 kubectl 读权限和节点上的 crictl、journalctl 只读访问（通常需要 root）。开始前用 kubectl config current-context 确认目标。全部为只读查询，不在实际服务中制造慢调用，不删除或重启任何容器与服务。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
crictl ps -a -o json | jq -r '.containers[] | "\(.metadata.name) attempt=\(.metadata.attempt) state=\(.state)"' | head -n 5
NODE=$(kubectl get nodes -o jsonpath='{.items[0].metadata.name}'); kubectl get --raw "/api/v1/nodes/$NODE/proxy/configz" | jq -r .kubeletconfig.runtimeRequestTimeout
NODE=$(kubectl get nodes -o jsonpath='{.items[0].metadata.name}'); kubectl get --raw "/api/v1/nodes/$NODE/proxy/metrics" | grep -E '^kubelet_runtime_operations_(duration_seconds_count|errors_total)\{operation_type="create_container"'
journalctl -u containerd --since '-30min' --no-pager | grep -E 'CreateContainer within sandbox' | tail -n 4
```

预期与验证：每个容器实例都带有 attempt，容器重启一次 attempt 加一；configz 中的 runtimeRequestTimeout 通常为 2m0s；指标中可以看到 CreateContainer 的调用总数和错误数（metrics 与 configz 查询的是第一个节点，crictl 与 journalctl 在登录的节点上执行，二者应选同一节点）；containerd 日志中每次创建都有一条请求记录和一条带容器 ID 的返回记录，二者的时间差就是创建耗时。本节点没有慢调用时，看不到本案的冲突，这是预期结果。

## 清理

只读查询，无需清理。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

公开复盘：来源事实：kubernetes/kubernetes#94085 报告了 CreateContainer 先返回 DeadlineExceeded、随后出现 failed to reserve container name 的现象。维护者的分析是：重试时上一次操作的状态尚不可见，kubelet 沿用 attempt 0 而冲突；上一次操作完成后，下一次重试使用 attempt 1，若在时限内即可成功。维护者在 dockershim 与 containerd 中加入人为延迟复现了冲突，认为这不是缺陷，同时表示无法解释报告中 Pod 长时间卡住的情况。报告者提到 containerd 的延迟问题另行处理，慢调用的根因没有在 issue 中披露。教学模拟：本案的服务、节点、时间线、容器 ID、日志与指标均为按上述时序构造的演练输出，不是实测样本，也不是原始报告的现场数据。Pod、sandbox、容器与 task 之间对应关系的只读实测见课程仓库 labs/kubernetes/lab.py（观察项 k8s-cri-task-cgroup），它不涉及超时与同名冲突。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

事实日期：2020-08-18（issue 创建）至 2021-02-14（issue 关闭）

适用环境：Kubernetes 1.17.8、AWS、Ubuntu 18.04.5、内核 4.15.0-1079-aws、containerd（版本未披露）；演练输出为教学时序模拟

- [kubernetes/kubernetes#94085](<https://github.com/kubernetes/kubernetes/issues/94085>)
- [containerd CRI：container\_create.go（名字保留）](<https://github.com/containerd/containerd/blob/99cb62f23302c06e993fbacb4c707803d2ca784f/pkg/cri/server/container_create.go#L50>)
- [Kubernetes v1.17.8：kuberuntime\_container.go（attempt 计算）](<https://github.com/kubernetes/kubernetes/blob/v1.17.8/pkg/kubelet/kuberuntime/kuberuntime_container.go#L113-L116>)
- [Kubernetes 文档：kubelet 命令行参考（--runtime-request-timeout）](<https://kubernetes.io/docs/reference/command-line-tools-reference/kubelet/>)
- [kubernetes/kubernetes#94085：维护者的分析总结（2021-02-14）](<https://github.com/kubernetes/kubernetes/issues/94085#issuecomment-778738166>)

## 关联课程与演练

- [cri-sandbox](cri-sandbox.md)
- [shim-task](shim-task.md)
- [kubelet-sync](kubelet-sync.md)
- [pull-fail](pull-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
