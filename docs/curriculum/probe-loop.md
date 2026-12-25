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

看 READY、STATUS 和 RESTARTS，括号里是上次重启距今多久。三个副本的节奏一不一致，能帮你分辨问题跟着版本走还是跟着节点走。这张表没有 NODE 列。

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

先看 Last State：Reason、Exit Code，再用 Started 和 Finished 算出这一次活了多久。然后看事件里是哪种探针在失败、失败的是什么、谁发出了 Killing。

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

带了 --previous，看的是上一次运行。按时间戳读启动、预热进度、开始监听和收到信号的那几行。只显示了末尾 6 行。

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

等号后面空着，说明没配这种探针。读 initialDelaySeconds、periodSeconds 和 failureThreshold，算出连续失败多久会被判死，再和实际启动要多久比。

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

看 MEMORY(bytes) 列，单位看后缀。容器的 limit 不在这里，要另查 resources；退避中的副本读数是 0。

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

两行是应用过的迁移及耗时、迁移后的 schema 版本，可以拿去和应用启动日志里的版本对一对。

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

只打印了一次状态码，同时记下请求入口和时间。503 是从入口来的还是应用回的，这里看不出来。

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

- 存活探针在启动完成前判定失败（成立）：退出码 143 加上 Killing 事件，是 kubelet 按存活探针结果终止了容器。探针大约在第 20 秒达到失败阈值，3.8.0 的预热却要 44 秒，启动永远走不完。
- 容器内存超限被 OOM 终止（不成立）：重启得这么勤，有人会先猜内存超限。可退出码是 143 不是 137，Reason 是 Error 不是 OOMKilled，kubectl top 里内存约 400 Mi，离 1Gi 的 limit 远着呢。
- 新表结构让应用启动时崩溃（不成立）：刚做完迁移就起不来，表结构是头号嫌疑。可迁移成功了，启动日志也打印了 schema version 412 ok，之后没有报错，进程是收到 SIGTERM 才退出的。
- 节点资源争用导致启动过慢（不成立）：启动慢，也可能是节点忙。可 3 个副本 9 分钟里各重启 6 次，节奏整齐划一；查过的那次只活了 22 秒，正好对上存活探针的参数，日志里预热也在匀速推进。节点忙的话，启动耗时会随负载忽长忽短，不会这么准。

### 处置说明

- 回滚到上一版本 3.7.2（不采用）：发布出事先回滚，几乎是肌肉记忆。可数据库已经迁到 412，3.7.2 读不了新表结构，回滚只会把启动不了换成数据读不了。
- 删除存活探针（不采用）：存活探针把容器杀了，那就删掉它，副本确实能起来。可以后进程死锁或卡住，也没人自动重启它了，为一个启动问题丢掉了运行期保护。
- 增加启动探针，保留存活探针（有效）：启动探针成功之前，存活和就绪探针都不执行。120 秒的启动预算盖得住 44 秒的预热，还有余量；启动完成后，原来的存活探针继续管卡死检测。改完看重启次数和订单接口。
- 把内存 limit 提到 2Gi（不采用）：多给点内存，启动也许能快些。可内存不是终止原因，改动还会触发一次新的发布，新副本照样在第 22 秒左右被存活探针杀掉。

### 证据解释

**查看 orders-api 的 Pod**：看 READY、STATUS 和 RESTARTS，括号里是上次重启距今多久。三个副本的节奏一不一致，能帮你分辨问题跟着版本走还是跟着节点走。这张表没有 NODE 列。

**查看容器状态与事件**：先看 Last State：Reason、Exit Code，再用 Started 和 Finished 算出这一次活了多久。然后看事件里是哪种探针在失败、失败的是什么、谁发出了 Killing。

**查看容器运行日志**：带了 --previous，看的是上一次运行。按时间戳读启动、预热进度、开始监听和收到信号的那几行。只显示了末尾 6 行。

**查看探针配置**：等号后面空着，说明没配这种探针。读 initialDelaySeconds、periodSeconds 和 failureThreshold，算出连续失败多久会被判死，再和实际启动要多久比。

**查看内存使用**：看 MEMORY(bytes) 列，单位看后缀。容器的 limit 不在这里，要另查 resources；退避中的副本读数是 0。

**查看发布前的数据库迁移任务**：两行是应用过的迁移及耗时、迁移后的 schema 版本，可以拿去和应用启动日志里的版本对一对。

**请求订单接口**：只打印了一次状态码，同时记下请求入口和时间。503 是从入口来的还是应用回的，这里看不出来。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：3.8.0 启动时要先花约 44 秒预热价格缓存，之后才监听 8080。存活探针从第 10 秒开始、每 5 秒一次、连续 3 次失败就重启，kubelet 于是在第 20 到 22 秒发出 SIGTERM，预热还没过半就被打断，容器永远启动不完。发布用的是 Recreate，旧副本早已全部停掉，订单接口没有可用后端。

**机制**：存活探针失败达到阈值，kubelet 就终止并重启容器；就绪探针失败只把 Pod 从 Service 端点里摘掉，不重启。启动探针是给启动慢的应用准备的：它成功之前，kubelet 不跑存活和就绪探针。重启间隔按退避递增，所以状态在 Running 和 CrashLoopBackOff 之间来回切。

3.8.0 新增了 124 万条价格缓存的预热，整个过程约 44 秒，这段时间 8080 还没监听。探针配置里没有启动探针，存活探针第 10、15、20 秒去敲门，三次都是 connection refused，阈值一到，kubelet 在第 20 到 22 秒发 SIGTERM。上一次运行的记录对得严丝合缝：Started 16:41:07，Finished 16:41:29，只活了 22 秒；日志里预热到 16:41:28 只完成 47%，一秒后收到 SIGTERM，全程没有一行错误。退出码 143 等于 128 加 15，就是 SIGTERM，6 次 Killing 都来自 kubelet。容器被杀、退避、再起、再被杀，每次都卡在同一个地方。

容易被带偏的两条线也能从这里看清。内存约 400 Mi，退避中的副本读数为 0，离 1Gi 的 limit 很远，跟 OOM 无关。迁移任务成功，应用也打印了 schema version 412 ok，跟新表结构也无关；反过来，这条记录说明回滚到只认旧表结构的 3.7.2 会引出新故障。Recreate 先停掉了全部旧副本，新副本又一直不就绪，入口只能返回 503。

处置加了一个启动探针，最多允许 24 × 5 = 120 秒完成启动，存活探针保持原样。新 Pod 的启动探针在前 35 秒左右失败 8 次，这是预热期间的正常表现；日志显示预热 43.6 秒完成，随后开始监听，启动探针通过，存活探针接管。3 个副本 1/1 Running，重启次数为 0，订单接口返回 200。预热完以后内存升到约 870 Mi，还在 limit 以内，但余量不多了，要放进后续的容量评审。

**预防**：启动时间可能变长的服务，都配上启动探针。发布评审时比较新旧版本的启动耗时。带不可逆迁移的发布，先在预发环境走一遍完整启动，并准备好向下兼容或前向修复方案。

**边界与反例**：退出码 143 只说明进程收到了 SIGTERM，发信号的可能是 kubelet（探针、驱逐）、控制器缩容或人工删除，要结合事件判断。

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

看 READY、STATUS 和 RESTARTS，括号里是上次重启距今多久。三个副本的节奏一不一致，能帮你分辨问题跟着版本走还是跟着节点走。这张表没有 NODE 列。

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

只打印了一次状态码，同时记下请求入口和时间。503 是从入口来的还是应用回的，这里看不出来。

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

先看 Last State：Reason、Exit Code，再用 Started 和 Finished 算出这一次活了多久。然后看事件里是哪种探针在失败、失败的是什么、谁发出了 Killing。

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

带了 --previous，看的是上一次运行。按时间戳读启动、预热进度、开始监听和收到信号的那几行。只显示了末尾 6 行。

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

等号后面空着，说明没配这种探针。读 initialDelaySeconds、periodSeconds 和 failureThreshold，算出连续失败多久会被判死，再和实际启动要多久比。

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

看 MEMORY(bytes) 列，单位看后缀。容器的 limit 不在这里，要另查 resources；退避中的副本读数是 0。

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

两行是应用过的迁移及耗时、迁移后的 schema 版本，可以拿去和应用启动日志里的版本对一对。

</details>

</details>

<details>
<summary>补充说明</summary>

按场景设定，Deployment 里的内存 limit 是 1Gi，这个值不在探针输出中，现场可从 resources 补查。副本分布在哪些节点，可以用 kubectl get pods -o wide 补查；只有部分节点上的副本失败、这些节点的 CPU 限流或 I/O 等待又明显升高时，才往节点资源上查。日志里出现 SQL 错误，或者进程以 143 以外的退出码自己退出，才需要怀疑表结构。Last State 显示 OOMKilled，或内核日志里有 cgroup OOM 记录，再回头查内存；终止原因是 OOMKilled 时，提高 limit 才对路。发布不带不可逆的数据变更，或已有验证过的向下兼容方案，才能直接回滚。应用确实没有可用的健康检查端点、又有别的办法发现和恢复卡死，才删存活探针。就绪探针失败不会重启容器，课程 Kubernetes 实验包的 k8s-readiness 观察记录了就绪数降到 0 时容器仍然没有重启。退出码 137 且 Reason 为 OOMKilled 时，应转查内存。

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
| D | 44 秒 | 启动预算充足 | 预热能走完，之后检查接管 | 44 秒在启动预算以内，启动成功前不做存活和就绪检查。启动完成了，服务不一定已经就绪，用户请求也不一定能成功。 | 对照预热完成和启动探针成功的时刻，再看就绪、重启次数和真实业务响应。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 启动耗时（秒） | 5 | 5 | 44 | 44 |
| 判定窗口约（秒） | 20 | 120 | 20 | 120 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一个可丢弃的 Kubernetes 集群（kind 即可），能拉取 busybox:1.36.1。动手前先跑 kubectl config current-context，看清楚指向的是本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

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

- [删掉一个 ready 文件，哪些状态会跟着变](probes.md)
- [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)
- [TERM 发出去了，进程怎么还在？](signals.md)
- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

</details>

上一篇：[内存还空着一大半，扩出来的副本却排不上](pending-fit.md) · 下一篇：[内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
