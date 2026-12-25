<a id="超时之后名字已被占用"></a>

# 刚报完创建超时，容器名又说被占了

## 现场问题

10:01 node-c 维护，report-api 的一个副本被重建到 node-d。10:04:11 新副本报 context deadline exceeded，10:04:23 又报 failed to reserve container name，状态是 CreateContainerError。node-d 上其他 Pod 运行正常。10:05 值班接到告警，有人提议重启运行时，或者干脆删掉那个容器。

影响：report-api 只剩 1 个副本对外，导出接口 P95 从约 0.9 秒涨到约 3.8 秒，还没有请求失败。

<details>
<summary>看案情提要</summary>

node-d 上新建的 report-api 副本 10:04:11 报创建超时，过了 12 秒又报容器名已被保留。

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

分开读 STATUS、READY、IP 和 RESTARTS。CreateContainerError 说的是业务容器卡在创建这一步；有 IP 只说明 API 记下了地址。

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

按 Age 把超时和名字保留两条记录排出先后，记下名字末尾的编号和容器 ID。Age 是相对这次查询的时间，换成钟点得记下查询时刻。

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

按 sandbox、Name、Attempt 把请求记录和带容器 ID 的返回记录配起来，用时间戳算每次花了多久。同一个 Attempt 可能被好几次请求用到，光按它配对会配错。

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

看 CONTAINER 前缀、ATTEMPT、STATE 和 CREATED。Created 是建好了还没启动；列表有几行，不等于进程跑过几次。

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

le="10" 是不超过 10 秒的累计次数，count 是累计总次数，两者相减就是超过 10 秒的次数；errors\_total 是累计错误数。前后两次读数，比的是增量。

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

看其他 Pod 的 STATUS、RESTARTS 和 AGE。它们早就在跑了，此刻新建容器顺不顺，从这里看不出来。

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

r\_await、w\_await 是读写平均等待，单位毫秒，aqu-sz 是队列长度，%util 是忙碌比例。这是现在的短时采样，回答不了 10:02 那会儿磁盘怎么样。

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

这是最近 5 分钟导出请求的 P95，单位秒。相邻窗口会重叠，前后比时留意请求量。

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

- 镜像拉取太慢导致超时（不成立）：刚调度到一台新节点，镜像拉取慢是常见的嫌疑。可事件显示镜像早在本地，CreateContainer 发生在拉取之后，containerd 日志里慢的是创建请求本身。
- attempt 计算缺陷让 Pod 永久卡住（不成立）：名字冲突加上 attempt，很容易让人想起上游那个 Pod 永久卡住的讨论。可第一次请求完成后，下一轮同步就改用 attempt 1，1.2 秒创建成功，Pod 已经恢复。上游维护者也认为这种冲突是慢调用之后的预期行为。
- 首次创建超时后仍在执行，重试撞名（成立）：第一次请求在 kubelet 一侧超时了，在 containerd 里却还在跑，2 分 37 秒后建出了容器 3f7a…。第二次请求发出时，kubelet 还看不到这个容器，沿用 attempt 0，撞上了被保留的名字。容器可见以后，第三次请求改用 attempt 1 成功。
- containerd 元数据损坏（不成立）：名字被占了却说不清被谁占，听着像元数据坏了。可保留名字的 3f7a… 在容器列表里有对应实例，containerd 的返回记录也指向这个 ID。首次创建当时还没完成，这样一想时序就通了，第三次创建随后也成功了。

### 处置说明

- 重启 node-d 的 containerd（不采用）：运行时报超时，重启它像是在治本。可这会打断节点上所有正在进行的运行时操作，几次请求的现场也跟着没了；containerd 并没有失去响应，第一次请求已经完成。
- 删除 Pod 让它重新调度（不采用）：删掉 Pod 换个地方重建，新 Pod 多半能直接成功，看着最省事。可旧容器、事件和时间线会一起消失，慢调用的证据也没了，而这个 Pod 下一轮同步本来就会自己恢复。
- 用 crictl 删除保留的容器（不采用）：名字被 3f7a… 占着，把它删了好像就腾出来了。可这是绕过 kubelet 直接改运行时状态，可能和 kubelet 正在做的同步撞车；3f7a… 本来就会在新实例启动后由 kubelet 回收。
- 只读取证后等待下一轮同步（有效）：首次创建已经返回，保留名字的 ID 也在列表里，这时先把证据存下来，等同步自己收敛。观察期间盯着 Pod 状态、各次创建耗时和导出延迟，冲突持续多轮再评估要不要干预；首次调用为什么慢，记为待查。

### 证据解释

**查看新副本的状态**：分开读 STATUS、READY、IP 和 RESTARTS。CreateContainerError 说的是业务容器卡在创建这一步；有 IP 只说明 API 记下了地址。

**查看新副本的事件**：按 Age 把超时和名字保留两条记录排出先后，记下名字末尾的编号和容器 ID。Age 是相对这次查询的时间，换成钟点得记下查询时刻。

**在 node-d 上查看 containerd 对这几次请求的记录**：按 sandbox、Name、Attempt 把请求记录和带容器 ID 的返回记录配起来，用时间戳算每次花了多久。同一个 Attempt 可能被好几次请求用到，光按它配对会配错。

**在 node-d 上列出这个容器的所有实例**：看 CONTAINER 前缀、ATTEMPT、STATE 和 CREATED。Created 是建好了还没启动；列表有几行，不等于进程跑过几次。

**查看 node-d 上 CreateContainer 的耗时分布与错误数**：le="10" 是不超过 10 秒的累计次数，count 是累计总次数，两者相减就是超过 10 秒的次数；errors\_total 是累计错误数。前后两次读数，比的是增量。

**查看 node-d 上其他 Pod**：看其他 Pod 的 STATUS、RESTARTS 和 AGE。它们早就在跑了，此刻新建容器顺不顺，从这里看不出来。

**在 node-d 上查看当前磁盘状态**：r\_await、w\_await 是读写平均等待，单位毫秒，aqu-sz 是队列长度，%util 是忙碌比例。这是现在的短时采样，回答不了 10:02 那会儿磁盘怎么样。

**查询导出接口的 P95 延迟**：这是最近 5 分钟导出请求的 P95，单位秒。相邻窗口会重叠，前后比时留意请求量。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：本案模拟中，node-d 上第一次 CreateContainer（R1）用了 2 分 37 秒，超过给定的 2 分钟调用时限。kubelet 这边报了超时，containerd 那边却继续把容器建完了。R1 还没返回时，第二次请求（R2）沿用 attempt 0，撞上了已经被保留的名字；R1 的结果可见后，第三次请求（R3）改用 attempt 1，1.2 秒完成，Pod 自己恢复了。R1 为什么慢，到最后也没查明。

**机制**：kubelet 通过 gRPC 调用 CRI，本案给 CreateContainer 设了 2 分钟调用时限，对应场景里的 runtime-request-timeout。时限到了，kubelet 收到 DeadlineExceeded，可这只是客户端不等了，运行时那边的操作不一定停。containerd 会给容器名做保留，名字里带着 attempt；kubelet 按自己看到的容器状态算 attempt，旧结果还看不见，就会复用同一个名字，撞上冲突。上游 #94085 的维护者就是用这个时序解释慢调用之后的冲突。

把三次请求排在一条时间线上就清楚了。10:02:11 R1 发出。10:04:11 kubelet 等满 2 分钟报超时，可 containerd 还在建。10:04:23 R2 发出，kubelet 还看不到 R1 建的容器，仍用 Attempt:0，于是记下名字 …\_0 已被 3f7a… 保留。10:04:48 R1 才返回这个 ID，前后约 2 分 37 秒。此时 crictl 里 3f7a… 是 Created、ATTEMPT 为 0。10:05:31 R3 看到了它，改用 Attempt:1，约 1.2 秒返回并启动，Pod 变成 Running，RESTARTS 为 1。attempt 0 那个实例仍是 Created，之后由 kubelet 回收。kubelet 指标里累计总数 414、10 秒桶 413，有 1 次调用超过 10 秒，错误数为 2。卡住的这几分钟，导出接口 P95 的样本约 3.8 秒，恢复后约 0.9 秒。

这件事里真正没坐实的只有一处：R1 为什么会慢 2 分多钟。其他 Pod 运行正常，稍后的磁盘等待不到 1 毫秒，都回答不了 10:02 到 10:04 运行时里发生了什么，现场的样本已经回溯不了。

**预防**：监控 kubelet 的 CRI 调用耗时和错误数，对超过时限的调用告警。出现超时，先保留 containerd 日志和容器列表，再决定要不要干预。runtime-request-timeout 保持默认值，别为了盖住慢调用随手调高。节点上留着足够细的 I/O 和运行时指标，慢调用发生后才回溯得了。

**边界与反例**：有两种情况，本案的时序解释不了：R1 早已返回，多轮同步却还在复用同一个 attempt 冲突；或者保留名字的 ID 找不到对应对象。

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

分开读 STATUS、READY、IP 和 RESTARTS。CreateContainerError 说的是业务容器卡在创建这一步；有 IP 只说明 API 记下了地址。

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

le="10" 是不超过 10 秒的累计次数，count 是累计总次数，两者相减就是超过 10 秒的次数；errors\_total 是累计错误数。前后两次读数，比的是增量。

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

这是最近 5 分钟导出请求的 P95，单位秒。相邻窗口会重叠，前后比时留意请求量。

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

按 Age 把超时和名字保留两条记录排出先后，记下名字末尾的编号和容器 ID。Age 是相对这次查询的时间，换成钟点得记下查询时刻。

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

按 sandbox、Name、Attempt 把请求记录和带容器 ID 的返回记录配起来，用时间戳算每次花了多久。同一个 Attempt 可能被好几次请求用到，光按它配对会配错。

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

看 CONTAINER 前缀、ATTEMPT、STATE 和 CREATED。Created 是建好了还没启动；列表有几行，不等于进程跑过几次。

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

看其他 Pod 的 STATUS、RESTARTS 和 AGE。它们早就在跑了，此刻新建容器顺不顺，从这里看不出来。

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

r\_await、w\_await 是读写平均等待，单位毫秒，aqu-sz 是队列长度，%util 是忙碌比例。这是现在的短时采样，回答不了 10:02 那会儿磁盘怎么样。

</details>

</details>

<details>
<summary>补充说明</summary>

时间按处置前的查询时刻 10:05:05 换算。本案给定了三次请求的对应时序；现场如果同一 sandbox、Name、Attempt 被并发复用，要靠请求标识和完整日志配对，光按 attempt 会配错。这组日志恰好记下了超时后创建仍然返回。换成别的 CRI 调用，时限和取消方式不一定也这样。Pod 有 IP 只说明 API 记下了地址，沙箱网络和创建步骤要看事件和运行时日志。3f7a… 有没有启动过、退出过，要看实例详情和启动终止记录。RESTARTS 为 1 要和实例的 attempt、历史一起看，不等于有进程崩溃过。节点级的累计指标没法唯一算到 R1 或 R2 头上，更看不出为什么慢。如果两份指标来自同一条没重置过的 kubelet 序列，总次数和 10 秒桶都加了 1、错误数没变，说明两次采样之间多了一次不超过 10 秒的调用。具体是哪一次，要靠日志。两个副本恢复服务是本案给定的恢复情景，现场要看副本和端点状态。后续样例里 attempt 1 成功了，不代表所有同名冲突都会在下一轮恢复。上游讨论里的永久卡住没能复现，原因也没查明，别拿本案的恢复去套它。第一次请求早已返回，之后多轮同步还在同一个 attempt 冲突、长时间不收敛，才考虑那一项。拉取慢的迹象是 Pulling 持续很久，或超时出在 PullImage 调用上。现场保留的 ID 查不到时，先理清运行时端点、Pod 与容器身份和回收记录，持续多轮不收敛再查元数据。连 crictl 这类只读命令都返回不了、containerd 确实没了响应、诊断信息也收齐了，才重启它。第一次请求返回后冲突还持续好几轮，并且日志、容器列表和指标都已保存，才删 Pod 重建。手动删除保留的容器，留给 kubelet 长时间收敛不了的情况，要先跟运行时维护者对好手工清理步骤。crictl 读取失败也可能是端点、权限或连接的问题，先分清是查询失败还是运行时失去响应。其他 CRI 操作的时限、流式调用和取消语义，按具体操作和实现版本去查，不能套用本案 2 分钟的设置。CreateContainerError 如果带着挂载、权限或配置错误，按对应阶段另查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

名字冲突能说明首次创建停在了哪一步吗？

沿用本案名字含 attempt 的实现，首次的名字仍被保留，后续创建没有别的故障。不同 attempt 只比较命名边界，不表示 kubelet 会在首次结果不可见时自动加一。

| 组别 | 首次创建进度 | 重试容器名 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍在执行 | 沿用同一名字 | 同名请求被拒 | 首次创建期间名字已经被保留，重试会在入口处冲突。调用超时了，服务端可能还在接着做。首次操作为什么慢，从这里也看不出来。 | 按沙箱、名字和容器 ID，对照首次请求的起点、重试冲突和后续返回。 |
| B | 仍在执行 | 使用不同 attempt | 换名请求可以进入创建 | 另一个 attempt 产生不同的名字，绕开的是同名保留检查。首次操作可能还在继续，别以为换名请求被受理了，旧操作就已经取消。 | 比较两次请求的完整名字、attempt 和各自返回的 ID，再跟踪首次操作的终态。 |
| C | 已创建未启动 | 沿用同一名字 | 同名请求仍被拒 | 首次创建成功后，容器还占着名字，同名冲突会继续出现。已创建也不代表已经有运行中的 Task。 | 把保留名字的 ID 和容器列表对上，再单独看这个 ID 的状态和启动记录。 |
| D | 已创建未启动 | 使用不同 attempt | 换名容器和旧容器并存 | 名字不同，就能再建一个容器，旧容器留待后续处理。第二个容器有没有启动、业务有没有恢复，要另外验证。 | 分别核对两个 ID 的创建和启动状态，再关联 Pod 状态和业务延迟。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要任意测试集群里的一个节点，有 kubectl 读权限，以及节点上 crictl、journalctl 的只读访问（通常要 root）。动手前先跑 kubectl config current-context，看清楚目标。全部是只读查询，不在实际服务中制造慢调用，也不删除或重启任何容器和服务。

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

- [业务容器重启了，Pod 的 IP 为什么没变？](cri-sandbox.md)
- [容器配置查得到，Task 列表里却没有它](shim-task.md)
- [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)
- [同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md)

</details>

上一篇：[wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
