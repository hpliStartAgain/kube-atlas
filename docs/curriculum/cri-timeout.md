<a id="超时之后名字已被占用"></a>

# 刚报完创建超时，容器名又说被占了

## 现场问题

10:01 node-c 维护，report-api 的一个副本被重建到 node-d。10:04:11 新副本报 context deadline exceeded，10:04:23 又报 failed to reserve container name，状态为 CreateContainerError。node-d 上其他 Pod 运行正常。10:05 值班同事接到告警，有人提议重启运行时，或者直接删掉那个容器。

影响：report-api 只剩 1 个副本对外服务，导出接口 P95 延迟从约 0.9 秒升到约 3.8 秒，没有请求失败。

<details>
<summary>看案情提要</summary>

node-d 上新建的 report-api 副本 10:04:11 报创建超时，12 秒后又报容器名已被保留。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/cri-timeout) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看新副本的状态

```bash
kubectl get pod report-api-6f7d9c8b5-x4k2m -n report -o wide
```

<details>
<summary>看检查线索</summary>

把 STATUS、READY、IP 和 RESTARTS 分开读，区分等待状态、就绪数量、已记录地址与重启计数。已有 IP 不能证明沙箱网络和所有创建步骤正常，也不能单独确定业务容器为何等待。计数变化是否涉及进程退出，要结合实例状态与日志核对。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

读 Age、From 和 Message，把超时与名字保留等记录按发生先后排列，并记下完整名字、末尾编号及容器 ID。Age 是相对本次查询的时间，换算时需记录各次查询时刻。聚合事件的重复次数也不是独立的完整日志。事件描述的是报告方观察到的结果，运行时内部进度还需另查。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

按 sandbox、Name、Attempt 和返回的容器 ID 关联创建与启动记录，再用时间戳计算候选请求的耗时。同一个 Attempt 可能被多次请求复用，不能仅按它配对起止。缺少唯一请求标识时，需结合完整日志消除歧义。返回 ID 与启动成功是两个阶段，日志片段也不能解释慢调用的原因。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

用 CONTAINER 的 ID 前缀、POD ID、NAME 和 ATTEMPT 核对实例身份，再读 STATE 与 CREATED。Created 和 Running 表示当前状态，列表行数与 attempt 都不能直接当作已执行进程的次数。要确认某个实例是否曾启动、退出，还需它的详情或启动终止记录。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

le="10" 是耗时不超过 10 秒的累计次数，+Inf 与 count 表示累计总次数，errors\_total 是累计错误数。先确认同一 kubelet 指标序列未重置，再比较两次读取的增量：总次数增量减去 10 秒桶增量，才是间隔内超过 10 秒的次数。指标覆盖该节点的创建调用，具体归属和慢因还需日志。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

比较其他 Pod 的 READY、STATUS、RESTARTS 和 AGE，了解本次列表覆盖的运行情况。已运行较久的 Pod 不能证明当前创建请求顺畅，AGE 也不记录这段时间是否有过容器重建。判断创建路径还需对应事件或运行时记录。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

r\_await、w\_await 是读写请求的平均等待时间，单位毫秒，aqu-sz 是平均队列长度，%util 是设备忙碌时间比例。这条命令末尾保留的是一次短时采样，比较故障时段前先核对采样时间和设备。当前样本不能回溯此前的 I/O，追查历史慢调用还需当时的监控或日志。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

输出是最近 5 分钟导出请求延迟的 P95 估计值，单位秒，表示按这组直方图估算的 95% 分位。连续窗口可能包含相同的较早请求，比较时留意窗口与请求量。副本数、错误率和延迟变化的原因，需要各自的证据。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
3.812
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 镜像拉取太慢导致超时
2. attempt 计算缺陷让 Pod 永久卡住
3. 首次创建超时后仍在执行，重试撞名
4. containerd 元数据损坏

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 重启 node-d 的 containerd

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
# 演练模拟：在 node-d 上重启 containerd 服务
```

</details>

2. 删除 Pod 让它重新调度

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl -n report delete pod report-api-6f7d9c8b5-x4k2m
```

</details>

3. 用 crictl 删除保留的容器

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
# 演练模拟：在 node-d 上执行 crictl rm 3f7a8e2c91d4b
```

</details>

4. 只读取证后等待下一轮同步

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
crictl ps -a --name report-api
journalctl -u containerd --since '10:00' --no-pager > /tmp/containerd-1000.log
kubectl get --raw /api/v1/nodes/node-d/proxy/metrics > /tmp/kubelet-metrics-1005.txt
kubectl -n report get pod report-api-6f7d9c8b5-x4k2m -w
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 镜像拉取太慢导致超时（不成立）：事件显示镜像已在本地，CreateContainer 发生在拉取之后，containerd 日志里慢的是创建请求本身。镜像拉取要查的迹象是 Pulling 持续很久，或者超时发生在 PullImage 调用上，这两样这里都没有。
- attempt 计算缺陷让 Pod 永久卡住（不成立）：第一次请求完成后，下一轮同步改用 attempt 1，1.2 秒就创建成功，Pod 已经恢复。上游讨论中，维护者认为这种冲突是慢调用之后的预期行为，永久卡住没有被复现，原因也没查明。第一次请求早已返回、之后多轮同步仍用同一个 attempt 冲突、长时间不收敛时，再考虑这一项。
- 首次创建超时后仍在执行，重试撞名（成立）：第一次请求在 kubelet 一侧超时，但在 containerd 里继续执行，2 分 37 秒后建出了容器 3f7a…。第二次请求发出时，kubelet 还看不到这个容器，沿用 attempt 0，撞上了被保留的名字。容器可见后，第三次请求改用 attempt 1 成功。第一次为什么慢，现有证据定不下来。
- containerd 元数据损坏（不成立）：保留名字的 3f7a… 在容器列表里有对应实例，containerd 的返回记录也指向这个 ID，本案时序能用尚未完成的首次创建解释。第三次创建随后成功，不需要用元数据损坏解释冲突。现场若保留的 ID 查不到，还需先核对运行时端点、Pod 与容器身份及回收记录，持续多轮不收敛后再调查元数据。

### 处置说明

- 重启 node-d 的 containerd（不采用）：会打断节点上所有正在进行的运行时操作，也会丢掉前后几次请求的现场。containerd 并没有失去响应，第一次请求已经完成。crictl 这类只读命令也返回不了、containerd 确实失去响应，并且诊断信息已经收集好时，才重启。
- 删除 Pod 让它重新调度（不采用）：新 Pod 多半能直接成功，但旧容器、事件和时间线跟着消失，慢调用的证据也没了，而当前 Pod 在下一轮同步时本来就会自己恢复。第一次请求返回后冲突仍持续多轮，并且日志、容器列表和指标都已保存时，才这样做。
- 用 crictl 删除保留的容器（不采用）：绕过 kubelet 直接改运行时状态，可能和 kubelet 正在进行的同步撞车，而 3f7a… 本来就会在新实例启动后由 kubelet 回收。手动删除留给 kubelet 长时间无法自行收敛的情况，而且要先和运行时维护者确认手工清理步骤。
- 只读取证后等待下一轮同步（有效）：本案日志显示首次创建已经返回，保留名字的 ID 也能在列表中找到，适合先保存证据并观察同步能否收敛。后续样例中 attempt 1 成功，不表示所有同名冲突都会在下一轮恢复。观察时继续核对 Pod 状态、各次创建耗时和导出延迟，若冲突持续多轮再评估干预，首次调用的慢因仍保留待查。

### 证据解释

**查看新副本的状态**：把 STATUS、READY、IP 和 RESTARTS 分开读，区分等待状态、就绪数量、已记录地址与重启计数。已有 IP 不能证明沙箱网络和所有创建步骤正常，也不能单独确定业务容器为何等待。计数变化是否涉及进程退出，要结合实例状态与日志核对。

**查看新副本的事件**：读 Age、From 和 Message，把超时与名字保留等记录按发生先后排列，并记下完整名字、末尾编号及容器 ID。Age 是相对本次查询的时间，换算时需记录各次查询时刻。聚合事件的重复次数也不是独立的完整日志。事件描述的是报告方观察到的结果，运行时内部进度还需另查。

**在 node-d 上查看 containerd 对这几次请求的记录**：按 sandbox、Name、Attempt 和返回的容器 ID 关联创建与启动记录，再用时间戳计算候选请求的耗时。同一个 Attempt 可能被多次请求复用，不能仅按它配对起止。缺少唯一请求标识时，需结合完整日志消除歧义。返回 ID 与启动成功是两个阶段，日志片段也不能解释慢调用的原因。

**在 node-d 上列出这个容器的所有实例**：用 CONTAINER 的 ID 前缀、POD ID、NAME 和 ATTEMPT 核对实例身份，再读 STATE 与 CREATED。Created 和 Running 表示当前状态，列表行数与 attempt 都不能直接当作已执行进程的次数。要确认某个实例是否曾启动、退出，还需它的详情或启动终止记录。

**查看 node-d 上 CreateContainer 的耗时分布与错误数**：le="10" 是耗时不超过 10 秒的累计次数，+Inf 与 count 表示累计总次数，errors\_total 是累计错误数。先确认同一 kubelet 指标序列未重置，再比较两次读取的增量：总次数增量减去 10 秒桶增量，才是间隔内超过 10 秒的次数。指标覆盖该节点的创建调用，具体归属和慢因还需日志。

**查看 node-d 上其他 Pod**：比较其他 Pod 的 READY、STATUS、RESTARTS 和 AGE，了解本次列表覆盖的运行情况。已运行较久的 Pod 不能证明当前创建请求顺畅，AGE 也不记录这段时间是否有过容器重建。判断创建路径还需对应事件或运行时记录。

**在 node-d 上查看当前磁盘状态**：r\_await、w\_await 是读写请求的平均等待时间，单位毫秒，aqu-sz 是平均队列长度，%util 是设备忙碌时间比例。这条命令末尾保留的是一次短时采样，比较故障时段前先核对采样时间和设备。当前样本不能回溯此前的 I/O，追查历史慢调用还需当时的监控或日志。

**查询导出接口的 P95 延迟**：输出是最近 5 分钟导出请求延迟的 P95 估计值，单位秒，表示按这组直方图估算的 95% 分位。连续窗口可能包含相同的较早请求，比较时留意窗口与请求量。副本数、错误率和延迟变化的原因，需要各自的证据。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：本案模拟中，首次 CreateContainer（R1）用了 2 分 37 秒，超过给定的 2 分钟调用时限。kubelet 报告超时后，containerd 仍继续完成创建。R1 返回前，第二次请求（R2）沿用 attempt 0，撞上已保留的名字。R1 的结果可见后，第三次请求（R3）用 attempt 1，1.2 秒完成，Pod 恢复。R1 为什么慢仍未确认，稍后的磁盘样本不能回溯当时情况。

**机制**：kubelet 通过 gRPC 调用 CRI。本案为 CreateContainer 设置 2 分钟调用时限，对应场景中的 runtime-request-timeout。客户端收到 DeadlineExceeded 不保证运行时操作已经停止，这组日志恰好记录了超时后的创建返回，不能把它推广成所有 CRI 调用的时限或取消方式。containerd 为容器名做保留，名字包含 attempt。kubelet 按观察到的容器状态计算 attempt，在旧结果尚不可见时可能复用同一名字而冲突。上游 #94085 的维护者用这一时序解释了慢调用后的冲突。

已有 Pod IP 只表示 API 记录了地址，不能证明沙箱网络及所有创建步骤正常。把问题定位到 CreateContainer，要看事件与运行时日志。按本案处置前查询时刻 10:05:05 换算，kubelet 在 10:04:11 报超时，12 秒后记录名字 …\_0 已被 3f7a… 保留。containerd 日志中，R1 从 10:02:11 到 10:04:48 返回该 ID，约 2 分 37 秒，R2 在 10:04:23 用的仍是 Attempt:0。本案给定三次请求的对应时序，现场若同一 sandbox、Name、Attempt 被并发复用，还要用请求标识和完整日志核对，不能只按 attempt 配对。

crictl 里的 3f7a… 当前为 Created、ATTEMPT 为 0，表明有对应容器对象。它是否曾启动或退出，还需该实例详情和启动终止记录，状态快照不能替代历史。kubelet 指标累计总数为 414，10 秒桶为 413，相减得到累计 1 次超过 10 秒，错误数为 2。节点级累计值不能唯一归给 R1 或 R2，更不能由此推定慢因。其他 Pod 的运行状态与稍后不到 1 毫秒的磁盘等待样本，也回答不了 10:02 到 10:04 的运行时情况。导出接口这次 P95 样本约为 3.8 秒。

后续日志显示，10:05:31 的 R3 用 Attempt:1，约 1.2 秒返回并启动，同一 Pod 变为 Running。RESTARTS 为 1，需与实例的 attempt 和历史并读，不能直接认定曾有进程崩溃。容器列表里 attempt 1 在运行，attempt 0 仍是 Created，旧实例由 kubelet 后续回收。若两份指标来自同一条未重置的 kubelet 序列，总次数和 10 秒桶都增加 1、错误数不变，说明两次采样间新增一次不超过 10 秒的调用，具体归属仍靠日志。业务 P95 后续样本约为 0.9 秒，两个副本恢复服务是本案给定的恢复情景，现场还需查副本及端点状态。

**预防**：监控 kubelet 的 CRI 调用耗时和错误数，对超过时限的调用告警。出现超时时，先保留 containerd 日志和容器列表，再决定要不要干预。runtime-request-timeout 保持默认值，不要为了掩盖慢调用随意调高。给节点保留足够细的 I/O 和运行时指标，以便回溯慢调用发生的时段。

**边界与反例**：R1 早已返回后，多轮同步仍复用同一 attempt 冲突，或保留名字的 ID 没有可核实的对应对象时，本案时序不足以解释问题。上游报告中的长时间卡住未得到完整解释，不能把本案的恢复推广过去。crictl 读取失败也可能涉及端点、权限或连接，应先分清查询失败与运行时失去响应。其他 CRI 操作的时限、流式调用和取消语义需按操作与实现版本核对，不能套用本案 2 分钟的设置。CreateContainerError 若带挂载、权限或配置错误，应按对应阶段另查。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubelet SyncPod | 本轮同步看到了什么 |
| CRI 客户端（2 分钟时限） | 时限约束的是哪一侧 |
| containerd CRI 服务 | 按请求身份配对起止 |
| 容器名保留表 | 保留名字属于哪个 ID |
| 容器与 Task | 创建和启动分开看 |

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

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查看新副本的事件、在 node-d 上查看 containerd 对这几次请求的记录、在 node-d 上列出这个容器的所有实例。处置生效后重新检查：查看新副本的状态、查看 node-d 上 CreateContainer 的耗时分布与错误数、查询导出接口的 P95 延迟。

### 查看新副本的状态

```bash
kubectl get pod report-api-6f7d9c8b5-x4k2m -n report -o wide
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                         READY   STATUS    RESTARTS   AGE    IP              NODE     NOMINATED NODE   READINESS GATES
report-api-6f7d9c8b5-x4k2m   1/1     Running   1          4m42s  198.51.100.212  node-d   <none>           <none>
```

把 STATUS、READY、IP 和 RESTARTS 分开读，区分等待状态、就绪数量、已记录地址与重启计数。已有 IP 不能证明沙箱网络和所有创建步骤正常，也不能单独确定业务容器为何等待。计数变化是否涉及进程退出，要结合实例状态与日志核对。

</details>

### 查看 node-d 上 CreateContainer 的耗时分布与错误数

```bash
kubectl get --raw /api/v1/nodes/node-d/proxy/metrics | grep -E '^kubelet_runtime_operations_(duration_seconds_(bucket|count)|errors_total)\{operation_type="create_container"' | grep -E 'le="10"|le="\+Inf"|_count|errors'
```

<details>
<summary>看修复后输出与读法</summary>

```text
kubelet_runtime_operations_duration_seconds_bucket{operation_type="create_container",le="10"} 414
kubelet_runtime_operations_duration_seconds_bucket{operation_type="create_container",le="+Inf"} 415
kubelet_runtime_operations_duration_seconds_count{operation_type="create_container"} 415
kubelet_runtime_operations_errors_total{operation_type="create_container"} 2
```

le="10" 是耗时不超过 10 秒的累计次数，+Inf 与 count 表示累计总次数，errors\_total 是累计错误数。先确认同一 kubelet 指标序列未重置，再比较两次读取的增量：总次数增量减去 10 秒桶增量，才是间隔内超过 10 秒的次数。指标覆盖该节点的创建调用，具体归属和慢因还需日志。

</details>

### 查询导出接口的 P95 延迟

```bash
curl -s https://prometheus.ops.example/api/v1/query --data-urlencode 'query=histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{service="report-api",route="/api/export"}[5m])))' | jq -r '.data.result[0].value[1]'
```

<details>
<summary>看修复后输出与读法</summary>

```text
0.917
```

输出是最近 5 分钟导出请求延迟的 P95 估计值，单位秒，表示按这组直方图估算的 95% 分位。连续窗口可能包含相同的较早请求，比较时留意窗口与请求量。副本数、错误率和延迟变化的原因，需要各自的证据。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

### 查看新副本的事件

```bash
kubectl describe pod report-api-6f7d9c8b5-x4k2m -n report | sed -n '/^Events:/,$p'
```

<details>
<summary>看修复后输出与读法</summary>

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

读 Age、From 和 Message，把超时与名字保留等记录按发生先后排列，并记下完整名字、末尾编号及容器 ID。Age 是相对本次查询的时间，换算时需记录各次查询时刻。聚合事件的重复次数也不是独立的完整日志。事件描述的是报告方观察到的结果，运行时内部进度还需另查。

</details>

### 在 node-d 上查看 containerd 对这几次请求的记录

```bash
journalctl -u containerd --since '10:02' --until '10:06' --no-pager | grep -E 'CreateContainer within sandbox|StartContainer'
```

<details>
<summary>看修复后输出与读法</summary>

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

按 sandbox、Name、Attempt 和返回的容器 ID 关联创建与启动记录，再用时间戳计算候选请求的耗时。同一个 Attempt 可能被多次请求复用，不能仅按它配对起止。缺少唯一请求标识时，需结合完整日志消除歧义。返回 ID 与启动成功是两个阶段，日志片段也不能解释慢调用的原因。

</details>

### 在 node-d 上列出这个容器的所有实例

```bash
crictl ps -a --name report-api
```

<details>
<summary>看修复后输出与读法</summary>

```text
CONTAINER           IMAGE               CREATED              STATE               NAME                ATTEMPT             POD ID
8c2e5f91a3d7b       7e3a9c1f2d8b4       About a minute ago   Running             report-api          1                   a91d4c7e2f6b
3f7a8e2c91d4b       7e3a9c1f2d8b4       About a minute ago   Created             report-api          0                   a91d4c7e2f6b
```

用 CONTAINER 的 ID 前缀、POD ID、NAME 和 ATTEMPT 核对实例身份，再读 STATE 与 CREATED。Created 和 Running 表示当前状态，列表行数与 attempt 都不能直接当作已执行进程的次数。要确认某个实例是否曾启动、退出，还需它的详情或启动终止记录。

</details>

### 查看 node-d 上其他 Pod

```bash
kubectl get pods -A --field-selector spec.nodeName=node-d
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAMESPACE     NAME                          READY   STATUS    RESTARTS   AGE
kube-system   kube-proxy-9vq2d              1/1     Running   0          41d
monitoring    node-exporter-6kz8w           1/1     Running   0          41d
report        report-api-6f7d9c8b5-x4k2m    1/1     Running   1          4m42s
shop          cart-6f8b9c7d5-2nq7l          1/1     Running   0          5d
shop          inventory-5d9c7b6f4-7hv3p     1/1     Running   0          5d
```

比较其他 Pod 的 READY、STATUS、RESTARTS 和 AGE，了解本次列表覆盖的运行情况。已运行较久的 Pod 不能证明当前创建请求顺畅，AGE 也不记录这段时间是否有过容器重建。判断创建路径还需对应事件或运行时记录。

</details>

### 在 node-d 上查看当前磁盘状态

```bash
iostat -dx nvme0n1 5 2 | tail -n 3
```

<details>
<summary>看修复后输出与读法</summary>

```text
Device            r/s     w/s     rkB/s     wkB/s   rrqm/s   wrqm/s  %rrqm  %wrqm r_await w_await aqu-sz rareq-sz wareq-sz  svctm  %util
nvme0n1          2.80   39.20     44.80    861.60     0.00    16.80   0.00  30.00    0.38    0.91   0.04    16.00    21.98   0.21   0.92
```

r\_await、w\_await 是读写请求的平均等待时间，单位毫秒，aqu-sz 是平均队列长度，%util 是设备忙碌时间比例。这条命令末尾保留的是一次短时采样，比较故障时段前先核对采样时间和设备。当前样本不能回溯此前的 I/O，追查历史慢调用还需当时的监控或日志。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

名字冲突能说明首次创建停在了哪一步吗？

沿用本案名字含 attempt 的实现，首次的名字仍被保留，后续创建没有别的故障。不同 attempt 只比较命名边界，不表示 kubelet 会在首次结果不可见时自动加一。

| 组别 | 首次创建进度 | 重试容器名 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍在执行 | 沿用同一名字 | 同名请求被拒 | 首次创建期间名字已经被保留，重试会在入口处冲突。调用超时证明不了服务端已经停下，也说明不了首次操作为什么慢。 | 按沙箱、名字和容器 ID，对照首次请求的起点、重试冲突和后续返回。 |
| B | 仍在执行 | 使用不同 attempt | 换名请求可以进入创建 | 另一个 attempt 产生不同的名字，绕开的是同名保留检查。首次操作可能还在继续，不能把换名请求被受理理解成旧操作已取消。 | 比较两次请求的完整名字、attempt 和各自返回的 ID，再跟踪首次操作的终态。 |
| C | 已创建未启动 | 沿用同一名字 | 同名请求仍被拒 | 首次创建成功后，容器还占着名字，同名冲突会继续出现。已创建也不代表已经有运行中的 Task。 | 把保留名字的 ID 和容器列表对上，再单独看这个 ID 的状态和启动记录。 |
| D | 已创建未启动 | 使用不同 attempt | 换名容器和旧容器并存 | 名字不同，就能再建一个容器，旧容器留待后续处理。第二个容器有没有启动、业务有没有恢复，要另外验证。 | 分别核对两个 ID 的创建和启动状态，再关联 Pod 状态和业务延迟。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要任意测试集群里的一个节点，有 kubectl 读权限，以及节点上 crictl、journalctl 的只读访问（通常要 root）。动手前用 kubectl config current-context 确认目标。全部是只读查询，不在实际服务中制造慢调用，也不删除或重启任何容器和服务。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
crictl ps -a -o json | jq -r '.containers[] | "\(.metadata.name) attempt=\(.metadata.attempt) state=\(.state)"' | head -n 5
NODE=$(kubectl get nodes -o jsonpath='{.items[0].metadata.name}'); kubectl get --raw "/api/v1/nodes/$NODE/proxy/configz" | jq -r .kubeletconfig.runtimeRequestTimeout
NODE=$(kubectl get nodes -o jsonpath='{.items[0].metadata.name}'); kubectl get --raw "/api/v1/nodes/$NODE/proxy/metrics" | grep -E '^kubelet_runtime_operations_(duration_seconds_count|errors_total)\{operation_type="create_container"'
journalctl -u containerd --since '-30min' --no-pager | grep -E 'CreateContainer within sandbox' | tail -n 4
```

预期与验证：每个容器实例都带 attempt，容器重启一次，attempt 加一。configz 里的 runtimeRequestTimeout 通常是 2m0s。指标里能看到 CreateContainer 的调用总数和错误数。metrics 和 configz 查的是第一个节点，crictl 和 journalctl 在登录的节点上执行，两者要选同一个节点。containerd 日志里每次创建都有一条请求记录和一条带容器 ID 的返回记录，两者的时间差就是创建耗时。本节点没有慢调用时看不到本案的冲突，这是预期结果。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

只读查询，无需清理。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

公开复盘：来源事实：kubernetes/kubernetes#94085 报告了 CreateContainer 先返回 DeadlineExceeded、随后出现 failed to reserve container name 的现象。维护者的分析是：重试时上一次操作的状态还不可见，kubelet 沿用 attempt 0 而冲突，上一次操作完成后，下一次重试使用 attempt 1，在时限内即可成功。维护者在 dockershim 与 containerd 中加入人为延迟复现了冲突，认为这不是缺陷，同时表示无法解释报告中 Pod 长时间卡住的情况。报告者提到 containerd 的延迟问题另行处理，慢调用的根因没有在 issue 中披露。

教学模拟：本案的服务、节点、时间线、容器 ID、日志与指标，都是按上述时序构造的演练输出，不是实测样本，也不是原始报告的现场数据。R1、R2、R3 是本案对三次 CreateContainer 的编号，日志对应关系按给定时序组织。2 分钟只用于本案的 CreateContainer，不代表所有 CRI 操作。节点累计指标用于练习读桶与比较增量，不能单独证明具体哪次请求出错或变慢。Pod、sandbox、容器与 task 之间对应关系的只读实测，见课程仓库 labs/kubernetes/lab.py（观察项 k8s-cri-task-cgroup），它不涉及超时与同名冲突。

实验命令未经课程作者在主机或集群上执行，属于未实测步骤，预期结果按官方文档与机制推演，实际输出以读者环境为准。

内容修订：1。

事实日期：2020-08-18（issue 创建）至 2021-02-14（issue 关闭）

适用环境：Kubernetes 1.17.8、AWS、Ubuntu 18.04.5、内核 4.15.0-1079-aws、containerd（版本未披露）；演练输出为教学时序模拟

- [kubernetes/kubernetes#94085](<https://github.com/kubernetes/kubernetes/issues/94085>)
- [containerd CRI：container\_create.go（名字保留）](<https://github.com/containerd/containerd/blob/99cb62f23302c06e993fbacb4c707803d2ca784f/pkg/cri/server/container_create.go#L50>)
- [Kubernetes v1.17.8：kuberuntime\_container.go（attempt 计算）](<https://github.com/kubernetes/kubernetes/blob/v1.17.8/pkg/kubelet/kuberuntime/kuberuntime_container.go#L113-L116>)
- [Kubernetes 文档：kubelet 命令行参考（--runtime-request-timeout）](<https://kubernetes.io/docs/reference/command-line-tools-reference/kubelet/>)
- [kubernetes/kubernetes#94085：维护者的分析总结（2021-02-14）](<https://github.com/kubernetes/kubernetes/issues/94085#issuecomment-778738166>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [先有 sandbox，再启动业务容器](cri-sandbox.md)
- [沿 Task PID 找到父 shim](shim-task.md)
- [沿着 Pod UID 找到节点上的进程](kubelet-sync.md)
- [同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md)

</details>

上一篇：[wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
