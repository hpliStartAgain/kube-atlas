<a id="发布后新版本反复重启"></a>

# 发布 3.8.0 后，订单服务一直在重启

## 现场问题

16:32 开始发布 orders-api 3.8.0，用的是 Recreate 策略。发布前的数据库结构迁移任务已经执行成功。9 分钟后 3 个副本都是 0/1，各重启了 6 次，状态在 Running 和 CrashLoopBackOff 之间来回切换。

影响：订单查询和下单接口全部返回 503。旧版本 3.7.2 读不了迁移后的新表结构，不能直接回滚。

<details>
<summary>看案情提要</summary>

16:32 发布 3.8.0 后，订单服务 3 个副本 9 分钟里各重启 6 次，接口全部 503。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/probe-loop) · 约 20 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看 orders-api 的 Pod

```bash
kubectl get pods -n shop -l app=orders-api
```

<details>
<summary>看检查线索</summary>

看 READY、STATUS 和 RESTARTS，RESTARTS 括号里是最近一次重启距今多久。几个副本的节奏是否一致，有助于分辨问题跟着版本走还是跟着节点走。这张表不带 NODE 列，副本分布在哪些节点，要加 -o wide 另查。STATUS 说明不了是谁让容器退出的。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME                         READY   STATUS             RESTARTS      AGE
orders-api-7b9c6d5f4-k8d2q   0/1     CrashLoopBackOff   6 (41s ago)   9m12s
orders-api-7b9c6d5f4-p4n7s   0/1     Running            6 (18s ago)   9m12s
orders-api-7b9c6d5f4-x2c9m   0/1     CrashLoopBackOff   6 (55s ago)   9m12s
```

</details>

<a id="查看上一次终止原因与事件"></a>

### 查看容器状态与事件

```bash
kubectl describe pod orders-api-7b9c6d5f4-k8d2q -n shop | sed -n '/Last State:/,/Restart Count:/p;/^Events:/,$p'
```

<details>
<summary>看检查线索</summary>

先看 Last State 是否有终止记录。有 Started 和 Finished 时可计算那次运行时长，再对照 Reason、Exit Code 与 Restart Count。事件按 Age、From、Reason 和 Message 关联探针类型、失败内容及终止动作。退出码需结合终止原因和事件解释，记录为空时不补算过去的运行过程。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
    Last State:     Terminated
      Reason:       Error
      Exit Code:    143
      Started:      Tue, 15 Dec 2026 16:41:07 +0800
      Finished:     Tue, 15 Dec 2026 16:41:29 +0800
    Ready:          False
    Restart Count:  6
Events:
  Type     Reason     Age                 From      Message
  ----     ------     ----                ----      -------
  Warning  Unhealthy  3m (x18 over 9m)    kubelet   Liveness probe failed: Get "http://198.51.100.52:8080/healthz": dial tcp 198.51.100.52:8080: connect: connection refused
  Normal   Killing    3m (x6 over 9m)     kubelet   Container orders-api failed liveness probe, will be restarted
  Warning  BackOff    41s (x14 over 7m)   kubelet   Back-off restarting failed container orders-api in pod orders-api-7b9c6d5f4-k8d2q_shop(5a1d7c3e-9b2f-4e8a-b6c4-1d0e9f8a7b6c)
```

</details>

<a id="查看上一次运行的日志"></a>

### 查看容器运行日志

```bash
kubectl logs orders-api-7b9c6d5f4-k8d2q -n shop --previous | tail -6
```

<details>
<summary>看检查线索</summary>

先核对本次命令的 Pod、容器和时间段。带 --previous 时看上一次运行，没带时看当前运行。再按时间戳读启动阶段、进度、监听及终止相关记录。这里只显示末尾 6 行，完整启动耗时和终止来源还需其他日志或事件。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
2026-12-15T16:41:07.512+08:00 INFO  starting orders-api 3.8.0
2026-12-15T16:41:08.031+08:00 INFO  schema version 412 ok
2026-12-15T16:41:08.044+08:00 INFO  preloading price cache (1,240,000 items)
2026-12-15T16:41:18.902+08:00 INFO  price cache 24%
2026-12-15T16:41:28.877+08:00 INFO  price cache 47%
2026-12-15T16:41:29.101+08:00 INFO  received SIGTERM, shutting down
```

</details>

### 查看探针配置

```bash
kubectl get deploy orders-api -n shop -o jsonpath='startup={.spec.template.spec.containers[0].startupProbe}{"\n"}liveness={.spec.template.spec.containers[0].livenessProbe}{"\n"}'
```

<details>
<summary>看检查线索</summary>

startup 和 liveness 分别对应启动与存活探针，等号后为空表示未配置。读 httpGet 的路径、端口，以及 initialDelaySeconds、periodSeconds、failureThreshold 和 timeoutSeconds，估计连续失败的判定窗口，再与实际启动时间比较。配置给出的是规则，真实检查和终止时刻仍需事件确认，存在启动探针时还要考虑它成功前其他探针不会执行。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
startup=
liveness={"failureThreshold":3,"httpGet":{"path":"/healthz","port":8080,"scheme":"HTTP"},"initialDelaySeconds":10,"periodSeconds":5,"successThreshold":1,"timeoutSeconds":1}
```

</details>

### 查看内存使用

```bash
kubectl top pod -n shop -l app=orders-api
```

<details>
<summary>看检查线索</summary>

MEMORY(bytes) 列展示采样时的内存用量，数值后缀说明单位，容器 limit 需要另查 resources。低读数或零读数不能排除采样间隙的峰值，也不能确认容器所处的退避阶段。是否发生过内存终止，还要对照 Last State 和同一时段的内核记录。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME                         CPU(cores)   MEMORY(bytes)
orders-api-7b9c6d5f4-k8d2q   812m         402Mi
orders-api-7b9c6d5f4-p4n7s   905m         377Mi
orders-api-7b9c6d5f4-x2c9m   0m           0Mi
```

</details>

### 查看发布前的数据库迁移任务

```bash
kubectl logs job/orders-migrate-412 -n shop | tail -2
```

<details>
<summary>看检查线索</summary>

两行分别记录应用过的迁移名及耗时、迁移后的 schema 版本。用这个版本与应用启动日志核对，不能只凭迁移日志判断应用可用。旧版能否读取这个结构，需要另看兼容说明或验证记录，版本号本身给不出答案。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
applied 0412_split_order_items (12.4s)
schema version 412
```

</details>

### 请求订单接口

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://shop.atlas.example/api/orders/recent
```

<details>
<summary>看检查线索</summary>

这条命令只打印一次 HTTP 状态码，记录它时同时记下请求入口和时间。503 表示收到服务不可用的响应，具体来自入口还是应用、为何不可用，都需要响应或日志补证。一次成功响应也只代表这次请求，持续性与副本状态要另外观察。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
503
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 存活探针在启动完成前判定失败
2. 容器内存超限被 OOM 终止
3. 新表结构让应用启动时崩溃
4. 节点资源争用导致启动过慢

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 回滚到上一版本 3.7.2

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl -n shop rollout undo deployment orders-api
```

</details>

2. 删除存活探针

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl -n shop patch deployment orders-api --type=json -p '[{"op":"remove","path":"/spec/template/spec/containers/0/livenessProbe"}]'
```

</details>

3. 增加启动探针，保留存活探针

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
kubectl -n shop patch deployment orders-api --type=strategic -p '{"spec":{"template":{"spec":{"containers":[{"name":"orders-api","startupProbe":{"httpGet":{"path":"/healthz","port":8080},"periodSeconds":5,"failureThreshold":24}}]}}}}'
```

</details>

4. 把内存 limit 提到 2Gi

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
kubectl -n shop set resources deployment orders-api --limits=memory=2Gi
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 存活探针在启动完成前判定失败（成立）：退出码 143 加上 Killing 事件，说明是 kubelet 按存活探针结果终止了容器。探针大约在第 20 秒达到失败阈值，3.8.0 的预热却要 44 秒，启动永远走不完。
- 容器内存超限被 OOM 终止（不成立）：退出码是 143 不是 137，Reason 是 Error 不是 OOMKilled，kubectl top 里内存约 400 Mi。容器的内存 limit 不在这几项输出里，可以从 Deployment 的 resources 补查。Last State 显示 OOMKilled，或者内核日志里有 cgroup OOM 记录时，再回头查内存。
- 新表结构让应用启动时崩溃（不成立）：迁移成功了，启动日志也打印了 schema version 412 ok，之后没有报错，进程是收到 SIGTERM 才退出的。日志里出现 SQL 错误，或者进程以 143 以外的退出码自己退出，才需要怀疑表结构。
- 节点资源争用导致启动过慢（不成立）：3 个副本 9 分钟里各重启 6 次，节奏一致。查过的那次运行只活了 22 秒，正好对上存活探针第 10 秒开始、每 5 秒一次、连续 3 次失败的参数，日志里预热也在匀速推进，没有卡顿。资源争用通常会让启动耗时随节点负载忽长忽短。副本分布在哪些节点，可以用 kubectl get pods -o wide 补查。只有部分节点上的副本失败，并且这些节点的 CPU 限流或 I/O 等待明显升高时，才往节点资源上查。

### 处置说明

- 回滚到上一版本 3.7.2（不采用）：数据库已经迁到 412，旧版本读不了新表结构，回滚只会把启动不了换成数据读不了。发布不带不可逆的数据变更，或者已有验证过的向下兼容方案，才能这样回滚。
- 删除存活探针（不采用）：副本能起来，但以后进程死锁或卡住时不会再被自动重启，为一个启动问题丢掉了运行期保护。应用确实没有可用的健康检查端点，并且有别的办法发现和恢复卡死，才这样做。
- 增加启动探针，保留存活探针（有效）：启动探针成功之前，存活和就绪探针都不执行。120 秒的启动预算盖得住 44 秒的预热，还留有余量，启动完成后原来的存活探针继续负责卡死检测。改完观察重启次数和订单接口。
- 把内存 limit 提到 2Gi（不采用）：内存不是终止原因。改动会触发一次新的发布，新副本照样在第 22 秒左右被存活探针终止。终止原因是 OOMKilled 时，提高 limit 才对路。

### 证据解释

**查看 orders-api 的 Pod**：看 READY、STATUS 和 RESTARTS，RESTARTS 括号里是最近一次重启距今多久。几个副本的节奏是否一致，有助于分辨问题跟着版本走还是跟着节点走。这张表不带 NODE 列，副本分布在哪些节点，要加 -o wide 另查。STATUS 说明不了是谁让容器退出的。

**查看容器状态与事件**：先看 Last State 是否有终止记录。有 Started 和 Finished 时可计算那次运行时长，再对照 Reason、Exit Code 与 Restart Count。事件按 Age、From、Reason 和 Message 关联探针类型、失败内容及终止动作。退出码需结合终止原因和事件解释，记录为空时不补算过去的运行过程。

**查看容器运行日志**：先核对本次命令的 Pod、容器和时间段。带 --previous 时看上一次运行，没带时看当前运行。再按时间戳读启动阶段、进度、监听及终止相关记录。这里只显示末尾 6 行，完整启动耗时和终止来源还需其他日志或事件。

**查看探针配置**：startup 和 liveness 分别对应启动与存活探针，等号后为空表示未配置。读 httpGet 的路径、端口，以及 initialDelaySeconds、periodSeconds、failureThreshold 和 timeoutSeconds，估计连续失败的判定窗口，再与实际启动时间比较。配置给出的是规则，真实检查和终止时刻仍需事件确认，存在启动探针时还要考虑它成功前其他探针不会执行。

**查看内存使用**：MEMORY(bytes) 列展示采样时的内存用量，数值后缀说明单位，容器 limit 需要另查 resources。低读数或零读数不能排除采样间隙的峰值，也不能确认容器所处的退避阶段。是否发生过内存终止，还要对照 Last State 和同一时段的内核记录。

**查看发布前的数据库迁移任务**：两行分别记录应用过的迁移名及耗时、迁移后的 schema 版本。用这个版本与应用启动日志核对，不能只凭迁移日志判断应用可用。旧版能否读取这个结构，需要另看兼容说明或验证记录，版本号本身给不出答案。

**请求订单接口**：这条命令只打印一次 HTTP 状态码，记录它时同时记下请求入口和时间。503 表示收到服务不可用的响应，具体来自入口还是应用、为何不可用，都需要响应或日志补证。一次成功响应也只代表这次请求，持续性与副本状态要另外观察。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：3.8.0 启动时先花约 44 秒预热价格缓存，之后才监听 8080。存活探针从第 10 秒开始、每 5 秒一次、连续 3 次失败就重启，kubelet 于是在第 20 到 22 秒发出 SIGTERM，容器永远启动不完。Recreate 策略已经停掉了全部旧副本，订单接口没有可用后端。

**机制**：存活探针失败达到阈值后，kubelet 会终止并重启容器。就绪探针失败只把 Pod 从 Service 端点里移出，不重启容器。启动探针成功之前，kubelet 不执行存活和就绪探针，它就是为启动慢的应用准备的。重启间隔按退避递增，所以状态在 Running 和 CrashLoopBackOff 之间来回切换。

回头看证据。Last State 的退出码 143 等于 128 加 15，进程是收到 SIGTERM 退出的，不是 OOM。Started 16:41:07 到 Finished 16:41:29，只活了 22 秒。事件里存活探针连续报 connection refused，6 次 Killing 都来自 kubelet。上一次运行的日志显示 3.8.0 新增了 124 万条价格缓存的预热，到 16:41:28 只完成 47%，一秒后收到 SIGTERM，全程没有错误日志。探针配置里没有启动探针，存活探针在第 10、15、20 秒连续失败，约第 20 到 22 秒发出终止信号，比约 44 秒的预热早得多。内存约 400 Mi，退避中的副本读数为 0。按场景设定，Deployment 里的内存 limit 是 1Gi，这个值不在探针输出中，现场可从 resources 补查。迁移任务成功，应用也确认了 schema version 412 ok，崩溃与新表结构无关，同时这条记录说明回滚到只认旧表结构的 3.7.2 会引出新故障。Recreate 先停掉了全部旧副本，新副本又一直不就绪，入口只能返回 503。

修复后的复验分两层。状态层：新增启动探针，最多允许 24 × 5 = 120 秒完成启动，存活探针保持原样。新 Pod 的启动探针在前 35 秒左右失败 8 次，这是预热期间的预期表现，通过之后存活探针接管，没有重启。日志显示预热 43.6 秒完成，随后开始监听并处理请求，3 个副本 1/1 Running，重启次数为 0。业务层：订单接口返回 200。另外，预热完成后内存升到约 870 Mi，仍低于 limit，但余量已经不多，要放进后续的容量评审。

**预防**：启动时间可能变长的服务都配上启动探针。发布评审时比较新旧版本的启动耗时。带不可逆迁移的发布，先在预发环境走一遍完整启动，并准备好向下兼容或前向修复方案。

**边界与反例**：退出码 143 只说明进程收到了 SIGTERM，发送方可能是 kubelet（探针、驱逐）、控制器缩容或人工删除，要结合事件判断。就绪探针失败不会重启容器，课程 Kubernetes 实验包的 k8s-readiness 观察记录了就绪数降到 0 时容器仍然没有重启。退出码 137 且 Reason 为 OOMKilled 时，应转查内存。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubelet 探针 | 每类探针会触发什么动作 |
| 容器进程 | 认定终止者要哪几项证据 |
| 启动预热 | 预热在第几秒结束 |
| HTTP 端口 8080 | 监听和检查的时刻对得上吗 |
| Service 后端 | 摘除后端和重启有何不同 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查看容器状态与事件、查看容器运行日志、查看探针配置。处置生效后重新检查：查看 orders-api 的 Pod、请求订单接口。

### 查看 orders-api 的 Pod

```bash
kubectl get pods -n shop -l app=orders-api
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                         READY   STATUS    RESTARTS   AGE
orders-api-6f8d4c7b9-2mz5k   1/1     Running   0          3m40s
orders-api-6f8d4c7b9-h7q1w   1/1     Running   0          3m40s
orders-api-6f8d4c7b9-v9r3d   1/1     Running   0          3m40s
```

看 READY、STATUS 和 RESTARTS，RESTARTS 括号里是最近一次重启距今多久。几个副本的节奏是否一致，有助于分辨问题跟着版本走还是跟着节点走。这张表不带 NODE 列，副本分布在哪些节点，要加 -o wide 另查。STATUS 说明不了是谁让容器退出的。

</details>

### 请求订单接口

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://shop.atlas.example/api/orders/recent
```

<details>
<summary>看修复后输出与读法</summary>

```text
200
```

这条命令只打印一次 HTTP 状态码，记录它时同时记下请求入口和时间。503 表示收到服务不可用的响应，具体来自入口还是应用、为何不可用，都需要响应或日志补证。一次成功响应也只代表这次请求，持续性与副本状态要另外观察。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

<a id="查看上一次终止原因与事件-1"></a>

### 查看容器状态与事件

故障时查询：

```bash
kubectl describe pod orders-api-7b9c6d5f4-k8d2q -n shop | sed -n '/Last State:/,/Restart Count:/p;/^Events:/,$p'
```

处置后查询：

```bash
kubectl describe pod orders-api-6f8d4c7b9-2mz5k -n shop | sed -n '/Last State:/,/Restart Count:/p;/^Events:/,$p'
```

<details>
<summary>看修复后输出与读法</summary>

```text
    Last State:     <none>
    Ready:          True
    Restart Count:  0
Events:
  Type     Reason     Age                 From      Message
  ----     ------     ----                ----      -------
  Warning  Unhealthy  3m21s (x8 over 3m56s)  kubelet   Startup probe failed: Get "http://198.51.100.58:8080/healthz": dial tcp 198.51.100.58:8080: connect: connection refused
  Normal   Started    3m56s               kubelet   Started container: orders-api
```

先看 Last State 是否有终止记录。有 Started 和 Finished 时可计算那次运行时长，再对照 Reason、Exit Code 与 Restart Count。事件按 Age、From、Reason 和 Message 关联探针类型、失败内容及终止动作。退出码需结合终止原因和事件解释，记录为空时不补算过去的运行过程。

</details>

<a id="查看上一次运行的日志-1"></a>

### 查看容器运行日志

故障时查询：

```bash
kubectl logs orders-api-7b9c6d5f4-k8d2q -n shop --previous | tail -6
```

处置后查询：

```bash
kubectl logs orders-api-6f8d4c7b9-2mz5k -n shop | tail -6
```

<details>
<summary>看修复后输出与读法</summary>

```text
2026-12-15T16:52:31.284+08:00 INFO  price cache 76%
2026-12-15T16:52:41.315+08:00 INFO  price cache 100%
2026-12-15T16:52:41.322+08:00 INFO  price cache ready in 43.6s
2026-12-15T16:52:41.330+08:00 INFO  http server listening on :8080
2026-12-15T16:53:02.115+08:00 INFO  GET /api/orders/recent 200 18ms
2026-12-15T16:53:02.977+08:00 INFO  GET /api/orders/recent 200 12ms
```

先核对本次命令的 Pod、容器和时间段。带 --previous 时看上一次运行，没带时看当前运行。再按时间戳读启动阶段、进度、监听及终止相关记录。这里只显示末尾 6 行，完整启动耗时和终止来源还需其他日志或事件。

</details>

### 查看探针配置

```bash
kubectl get deploy orders-api -n shop -o jsonpath='startup={.spec.template.spec.containers[0].startupProbe}{"\n"}liveness={.spec.template.spec.containers[0].livenessProbe}{"\n"}'
```

<details>
<summary>看修复后输出与读法</summary>

```text
startup={"failureThreshold":24,"httpGet":{"path":"/healthz","port":8080,"scheme":"HTTP"},"periodSeconds":5,"successThreshold":1,"timeoutSeconds":1}
liveness={"failureThreshold":3,"httpGet":{"path":"/healthz","port":8080,"scheme":"HTTP"},"initialDelaySeconds":10,"periodSeconds":5,"successThreshold":1,"timeoutSeconds":1}
```

startup 和 liveness 分别对应启动与存活探针，等号后为空表示未配置。读 httpGet 的路径、端口，以及 initialDelaySeconds、periodSeconds、failureThreshold 和 timeoutSeconds，估计连续失败的判定窗口，再与实际启动时间比较。配置给出的是规则，真实检查和终止时刻仍需事件确认，存在启动探针时还要考虑它成功前其他探针不会执行。

</details>

### 查看内存使用

```bash
kubectl top pod -n shop -l app=orders-api
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                         CPU(cores)   MEMORY(bytes)
orders-api-6f8d4c7b9-2mz5k   146m         871Mi
orders-api-6f8d4c7b9-h7q1w   151m         866Mi
orders-api-6f8d4c7b9-v9r3d   139m         880Mi
```

MEMORY(bytes) 列展示采样时的内存用量，数值后缀说明单位，容器 limit 需要另查 resources。低读数或零读数不能排除采样间隙的峰值，也不能确认容器所处的退避阶段。是否发生过内存终止，还要对照 Last State 和同一时段的内核记录。

</details>

### 查看发布前的数据库迁移任务

```bash
kubectl logs job/orders-migrate-412 -n shop | tail -2
```

<details>
<summary>看修复后输出与读法</summary>

```text
applied 0412_split_order_items (12.4s)
schema version 412
```

两行分别记录应用过的迁移名及耗时、迁移后的 schema 版本。用这个版本与应用启动日志核对，不能只凭迁移日志判断应用可用。旧版能否读取这个结构，需要另看兼容说明或验证记录，版本号本身给不出答案。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

启动变慢以后，探针是等它还是重启它？

预热完成才监听。存活探针约 20 秒达到失败阈值，启动探针预算 120 秒。进程不会自己崩溃，端口和路径都正确。就绪和业务仍需各自验证。

| 组别 | 完成启动所需时间 | 启动保护 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 5 秒 | 无启动探针 | 存活检查开始前已能响应 | 启动够快，赶在本组存活判定窗口之前完成，没有启动保护也能通过。这个结论只对这个启动耗时成立，换成更慢的版本就不一定了。 | 对照进程启动、端口监听和第一次存活检查的时刻，重启计数单独看。 |
| B | 5 秒 | 启动预算充足 | 启动探针通过后存活检查接管 | 有启动保护不等于一定要等满 120 秒。启动快的话，通过后马上转入运行期检查，预算只是允许的上限。 | 核对启动探针第一次成功的时间和之后的存活检查记录，别把预算当成实际耗时。 |
| C | 44 秒 | 无启动探针 | 预热没完就被要求重启 | 44 秒超出存活判定窗口，端口还没监听，失败次数一路累积。终止原因要和探针事件对上，单凭退出码认不出是谁发的信号。 | 把上次运行的日志、探针失败和 Killing 事件放到同一个容器的时间线上。 |
| D | 44 秒 | 启动预算充足 | 预热能走完，之后检查接管 | 44 秒在启动预算以内，启动成功前不做存活和就绪检查。能启动完成，也不自动说明服务已就绪、用户请求能成功。 | 对照预热完成和启动探针成功的时刻，再看就绪、重启次数和真实业务响应。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 启动耗时（秒） | 5 | 5 | 44 | 44 |
| 判定窗口约（秒） | 20 | 120 | 20 | 120 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一个可丢弃的 Kubernetes 集群（kind 即可），能拉取 busybox:1.36.1。动手前用 kubectl config current-context 确认当前指向本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NS=atlas-probe-$RUN && kubectl create namespace "$NS" && kubectl label namespace "$NS" atlas.example/lab-run="$RUN"
kubectl apply -n "$NS" -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: slow
spec:
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["sh", "-c", "sleep 40; mkdir -p /tmp/www; echo ok > /tmp/www/healthz; exec httpd -f -p 8080 -h /tmp/www"]
    livenessProbe:
      httpGet: {path: /healthz, port: 8080}
      initialDelaySeconds: 10
      periodSeconds: 5
      failureThreshold: 3
EOF
sleep 90; kubectl get pod slow -n "$NS"
kubectl describe pod slow -n "$NS" | sed -n '/Last State:/,/Restart Count:/p;/^Events:/,$p'
kubectl delete pod slow -n "$NS" --wait=true
kubectl apply -n "$NS" -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: slow
spec:
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["sh", "-c", "sleep 40; mkdir -p /tmp/www; echo ok > /tmp/www/healthz; exec httpd -f -p 8080 -h /tmp/www"]
    startupProbe:
      httpGet: {path: /healthz, port: 8080}
      periodSeconds: 5
      failureThreshold: 24
    livenessProbe:
      httpGet: {path: /healthz, port: 8080}
      initialDelaySeconds: 10
      periodSeconds: 5
      failureThreshold: 3
EOF
sleep 60; kubectl get pod slow -n "$NS"
```

预期与验证：只有存活探针时，容器约 20 秒后被重启，RESTARTS 递增并进入 CrashLoopBackOff。退出码取决于 BusyBox 的 sh 怎么处理 SIGTERM，可能是 143，也可能是宽限期过后被强制终止的 137。加上启动探针后，容器约 45 秒后就绪，RESTARTS 保持为 0。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

- [不 Ready 的 Pod，直连还能回包吗](observation-k8s-readiness.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的服务、日志、时间与命令输出为教学推演，不是实测样本。探针语义以 Kubernetes 官方文档为准。实验命令里 BusyBox 进程的退出码，可能和案例中 Java 风格应用的 143 不同。

就绪检查失败不重启容器的对照做过实测，见课程仓库 labs/kubernetes/lab.py（观察项 k8s-readiness）。本页存活探针与启动探针的实验命令未经课程作者在主机或集群上执行，属于未实测步骤，预期结果按官方文档与机制推演，实际输出以读者环境为准。

本案容器状态、事件及日志的故障时样本取自 orders-api-7b9c6d5f4-k8d2q，其中日志来自上一次容器运行。修后这三类样本统一约定取自 orders-api-6f8d4c7b9-2mz5k，日志来自当前容器运行。修后事件中的地址与该 Pod 的对应是教学采样约定，真实采集需核对 Pod UID、容器身份与时间。

内容修订：1。

- [Kubernetes 文档：Configure Liveness, Readiness and Startup Probes](<https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/>)
- [Kubernetes 文档：Pod Lifecycle](<https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/>)
- [Kubernetes 文档：Deployments（Recreate 策略）](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [一个 ready 文件，三处状态](probes.md)
- [沿着 Pod UID 找到节点上的进程](kubelet-sync.md)
- [TERM 发出之后，进程为什么还在？](signals.md)
- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

</details>

上一篇：[内存还空着一大半，扩出来的副本却排不上](pending-fit.md) · 下一篇：[内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
