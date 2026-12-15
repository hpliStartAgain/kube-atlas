# 发布后新版本反复重启

订单服务发布 3.8.0 后，3 个副本都在 20 秒左右退出并反复重启，订单接口全部 503。日志里没有错误，退出码也不是 137。要从「谁发出了终止信号」入手。

值班演练 · 第 8 项 · 预计 20 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/probe-loop) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubelet 探针 | 每类探针分别触发什么动作 |
| 容器进程 | 终止者需要哪几项证据 |
| 启动预热 | 预热结束在什么时刻 |
| HTTP 端口 8080 | 监听时刻与检查时刻如何对齐 |
| Service 后端 | 后端资格与重启如何区分 |

## 现场问题

16:32 开始发布 orders-api 3.8.0（Recreate 策略）。发布前的数据库结构迁移任务已成功执行。9 分钟后 3 个副本均为 0/1，重启 6 次，状态在 Running 与 CrashLoopBackOff 之间切换。

影响：订单查询与下单接口全部返回 503。旧版本 3.7.2 无法读取迁移后的新表结构，不能直接回滚。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看 orders-api 的 Pod

```bash
kubectl get pods -n shop -l app=orders-api
```

<details>
<summary>展开故障时观察</summary>

```text
NAME                         READY   STATUS             RESTARTS      AGE
orders-api-7b9c6d5f4-k8d2q   0/1     CrashLoopBackOff   6 (41s ago)   9m12s
orders-api-7b9c6d5f4-p4n7s   0/1     Running            6 (18s ago)   9m12s
orders-api-7b9c6d5f4-x2c9m   0/1     CrashLoopBackOff   6 (55s ago)   9m12s
```

</details>

### 查看上一次终止原因与事件

```bash
kubectl describe pod orders-api-7b9c6d5f4-k8d2q -n shop | sed -n '/Last State:/,/Restart Count:/p;/^Events:/,$p'
```

<details>
<summary>展开故障时观察</summary>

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

### 查看上一次运行的日志

```bash
kubectl logs orders-api-7b9c6d5f4-k8d2q -n shop --previous | tail -6
```

<details>
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

```text
503
```

</details>

## 提出判断与处置

### 判断候选

1. 存活探针在启动完成前判定失败
2. 容器内存超限被 OOM 终止
3. 新表结构让应用启动时崩溃
4. 节点资源争用导致启动过慢

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 回滚到上一版本 3.7.2

```bash
kubectl -n shop rollout undo deployment orders-api
```

2. 删除存活探针

```bash
kubectl -n shop patch deployment orders-api --type=json -p '[{"op":"remove","path":"/spec/template/spec/containers/0/livenessProbe"}]'
```

3. 增加启动探针，保留存活探针

```bash
kubectl -n shop patch deployment orders-api --type=merge -p '{"spec":{"template":{"spec":{"containers":[{"name":"orders-api","startupProbe":{"httpGet":{"path":"/healthz","port":8080},"periodSeconds":5,"failureThreshold":24}}]}}}}'
```

4. 把内存 limit 提到 2Gi

```bash
kubectl -n shop set resources deployment orders-api --limits=memory=2Gi
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 存活探针在启动完成前判定失败（成立）：退出码 143 和 Killing 事件说明是 kubelet 按存活探针结果终止了容器；探针在第 20 秒左右达到失败阈值，而 3.8.0 的预热要 44 秒，启动永远完不成。
- 容器内存超限被 OOM 终止（不成立）：推翻依据：退出码是 143 而不是 137，Reason 是 Error 而不是 OOMKilled，内存约 400 Mi，低于 1Gi。何时再考虑：Last State 显示 OOMKilled 或内核日志有 cgroup OOM 记录。
- 新表结构让应用启动时崩溃（不成立）：推翻依据：迁移成功，启动日志打印 schema version 412 ok，之后没有错误，进程是收到 SIGTERM 后正常退出。何时再考虑：日志中出现 SQL 错误或进程以非 143 的退出码自行退出。
- 节点资源争用导致启动过慢（不成立）：推翻依据：3 个副本分布在不同节点，终止时刻都在第 22 秒左右，与探针参数精确对应，而不是随节点负载变化。何时再考虑：只有部分节点上的副本失败，且这些节点的 CPU 限流或 I/O 等待明显升高。

### 处置说明

- 回滚到上一版本 3.7.2（不采用）：数据库已迁移到 412，旧版本无法读取新表结构，回滚会把「启动不了」换成「数据读不了」。何时适用：发布没有不可逆的数据变更，或已有经验证的向下兼容方案。
- 删除存活探针（不采用）：副本能启动，但之后发生死锁或卡死时不会再被自动重启，等于为一个启动问题放弃运行期保护。何时适用：应用确实没有可用的健康检查端点，且有其他手段发现并恢复卡死。
- 增加启动探针，保留存活探针（有效）：启动探针成功之前，存活与就绪探针都不执行；120 秒的启动预算覆盖 44 秒的预热并留有余量，启动完成后原有存活探针继续提供卡死检测。改完重新观察重启次数和订单接口。
- 把内存 limit 提到 2Gi（不采用）：内存不是终止原因，改动会触发一次新的滚动，但新副本仍在第 22 秒左右被存活探针终止。何时适用：终止原因是 OOMKilled。

### 证据解释

**查看 orders-api 的 Pod**：3 个副本分布在不同节点，表现一致：启动、退出、退避后再启动。STATUS 不说明谁让容器退出，下一步看上一次终止的原因和事件。修复后 3 个副本 1/1 Running、重启为 0，这是状态复验。

**查看上一次终止原因与事件**：退出码 143 = 128 + 15，即进程收到 SIGTERM 后退出，不是 OOM（OOM 为 137 且 Reason 为 OOMKilled）。事件说明 kubelet 因存活探针连续失败而重启容器：容器在第 22 秒左右被终止。修复后（另取新 Pod）启动探针在前 35 秒失败 8 次属于预期，之后通过，存活探针接管，没有重启。

**查看上一次运行的日志**：3.8.0 新增了价格缓存预热，HTTP 服务要等预热完成才开始监听，预热约需 44 秒；而进程在 22 秒时收到 SIGTERM，那时只完成了 47%。没有任何错误日志，进程是被动终止的。修复后预热 43.6 秒完成，随后开始监听并处理请求。

**查看探针配置**：没有启动探针。存活探针从第 10 秒开始、每 5 秒一次，连续 3 次失败即重启：第 10、15、20 秒失败后，约第 20 至 22 秒发出终止信号，比 44 秒的预热早得多。修复后增加了启动探针，最多允许 24 × 5 = 120 秒完成启动，存活探针保持原样。

**查看内存使用**：内存约 400 Mi，limit 为 1Gi，与 OOM 无关；处于退避中的副本读数为 0。修复后预热完成，内存升到约 870 Mi，仍低于 limit，但余量已不大，应在后续容量评审中跟进。

**查看发布前的数据库迁移任务**：迁移已成功，应用启动日志也确认 schema version 412 ok，所以崩溃与新表结构无关。这条记录同时说明：回滚到只认识旧表结构的 3.7.2 会带来新的故障。

**请求订单接口**：Recreate 策略在发布时先停掉全部旧副本，新副本一直没有就绪，Service 没有可用后端，入口返回 503。修复后返回 200，这是业务层复验。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：describe、logs-prev、probe-spec。处置生效后重新检查：pods、business。

### 查看 orders-api 的 Pod

```bash
kubectl get pods -n shop -l app=orders-api
```

<details>
<summary>展开修复后观察</summary>

```text
NAME                         READY   STATUS    RESTARTS   AGE
orders-api-6f8d4c7b9-2mz5k   1/1     Running   0          3m40s
orders-api-6f8d4c7b9-h7q1w   1/1     Running   0          3m40s
orders-api-6f8d4c7b9-v9r3d   1/1     Running   0          3m40s
```

</details>

### 请求订单接口

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://shop.atlas.example/api/orders/recent
```

<details>
<summary>展开修复后观察</summary>

```text
200
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看上一次终止原因与事件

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

### 查看上一次运行的日志

```text
2026-12-15T16:52:31.284+08:00 INFO  price cache 76%
2026-12-15T16:52:41.315+08:00 INFO  price cache 100%
2026-12-15T16:52:41.322+08:00 INFO  price cache ready in 43.6s
2026-12-15T16:52:41.330+08:00 INFO  http server listening on :8080
2026-12-15T16:53:02.115+08:00 INFO  GET /api/orders/recent 200 18ms
2026-12-15T16:53:02.977+08:00 INFO  GET /api/orders/recent 200 12ms
```

### 查看探针配置

```text
startup={"failureThreshold":24,"httpGet":{"path":"/healthz","port":8080,"scheme":"HTTP"},"periodSeconds":5,"successThreshold":1,"timeoutSeconds":1}
liveness={"failureThreshold":3,"httpGet":{"path":"/healthz","port":8080,"scheme":"HTTP"},"initialDelaySeconds":10,"periodSeconds":5,"successThreshold":1,"timeoutSeconds":1}
```

### 查看内存使用

```text
NAME                         CPU(cores)   MEMORY(bytes)
orders-api-6f8d4c7b9-2mz5k   146m         871Mi
orders-api-6f8d4c7b9-h7q1w   151m         866Mi
orders-api-6f8d4c7b9-v9r3d   139m         880Mi
```

### 查看发布前的数据库迁移任务

```text
applied 0412_split_order_items (12.4s)
schema version 412
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：3.8.0 在启动时先预热价格缓存约 44 秒，再开始监听 8080。存活探针从第 10 秒开始、每 5 秒一次、连续 3 次失败即重启，于是 kubelet 在第 20 至 22 秒发出 SIGTERM，容器永远完不成启动。Recreate 策略已停掉全部旧副本，订单接口没有可用后端。

**机制**：存活探针失败达到阈值后，kubelet 终止并重启容器；就绪探针失败只把 Pod 从 Service 端点中移出，不重启容器。启动探针成功之前，kubelet 不执行存活与就绪探针，专门用于启动时间长的应用。重启间隔按退避递增，所以状态在 Running 与 CrashLoopBackOff 之间切换。

**预防**：启动时间可能变长的服务一律配置启动探针；发布评审中比较新旧版本的启动耗时；包含不可逆迁移的发布先在预发环境验证完整启动过程，并准备向下兼容或前向修复方案。

**边界与反例**：退出码 143 只说明收到了 SIGTERM，发送者可能是 kubelet（探针、驱逐）、控制器缩容或人工删除，要结合事件判断。就绪探针失败不会重启容器：课程 Kubernetes 实验包的 k8s-readiness 观察记录了就绪数降到 0 时容器仍无重启。若退出码为 137 且 Reason 为 OOMKilled，应转查内存。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

启动耗时变长时，探针会等待还是重启？

预热完成才监听。存活探针约在 20 秒达到失败阈值，启动探针预算 120 秒。进程不自行崩溃，端口与路径正确。就绪和业务仍需分别验证。

| 组别 | 完成启动所需时间 | 启动保护 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 5 秒 | 无启动探针 | 存活检查开始前已能响应 | 快速启动先于本组存活判定窗口完成，无启动保护也可通过。此结果只覆盖该启动耗时，不能推广到更慢版本。 | 对齐进程启动、端口监听与首次存活检查时刻，独立查看重启计数。 |
| B | 5 秒 | 启动预算充足 | 启动探针通过后存活检查接管 | 启动保护存在不表示必然要等待全部 120 秒。快速启动通过后即可转入运行期检查，预算是容许窗口。 | 核对启动探针首次成功与后续存活检查记录，不以预算当实际耗时。 |
| C | 44 秒 | 无启动探针 | 预热完成前被要求重启 | 44 秒超过存活判定窗口，端口未监听使失败累积。终止原因应与探针事件关联，退出码本身不足以识别发送者。 | 把前次日志、探针失败与 Killing 事件按同一容器时间线对齐。 |
| D | 44 秒 | 启动预算充足 | 预热可完成，随后检查接管 | 44 秒在启动预算内，启动成功前不执行存活与就绪检查。能完成启动仍不自动证明服务已就绪或用户请求成功。 | 对齐预热完成与启动探针成功，再核对就绪、重启数和实际业务响应。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 启动耗时（秒） | 5 | 5 | 44 | 44 |
| 判定窗口约（秒） | 20 | 120 | 20 | 120 |

</details>

## 独立复现与预检

可丢弃的 Kubernetes 集群（kind 即可），能拉取 busybox:1.36.1。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。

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

预期与验证：只有存活探针时，容器在约 20 秒后被重启，RESTARTS 递增并进入 CrashLoopBackOff；BusyBox 的 sh 对 SIGTERM 的处理决定了退出码，可能是 143 或 137（宽限期后被强制终止）。加上启动探针后，容器在约 45 秒后就绪，RESTARTS 保持为 0。

## 清理

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

## 关联实测

- [就绪数变化会重启容器吗](observation-k8s-readiness.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。

## 来源

教学推演：本案的服务、日志、时间与命令输出为教学推演，不是实测样本。探针语义以 Kubernetes 官方文档为准。实验命令中 BusyBox 进程的退出码可能与案例中 Java 风格应用的 143 不同。就绪检查失败不重启容器的对照已实测，见课程仓库 labs/kubernetes/lab.py（观察项 k8s-readiness）；存活与启动探针的实验命令没有实测。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

- [Kubernetes 文档：Configure Liveness, Readiness and Startup Probes](<https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/>)
- [Kubernetes 文档：Pod Lifecycle](<https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/>)
- [Kubernetes 文档：Deployments（Recreate 策略）](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/>)

## 关联课程与演练

- [probes](probes.md)
- [kubelet-sync](kubelet-sync.md)
- [signals](signals.md)
- [rollout-stuck](rollout-stuck.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
