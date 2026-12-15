# 多个服务同时报错，kubectl 也超时

一个约 1,200 节点的集群里，多个服务在同一时段出现调用失败，值班人员的 kubectl 也频繁超时。修复通道本身受到影响时，先确认控制面的负载来源，再选择不依赖拥塞路径的处置。

值班演练 · 第 1 项 · 预计 35 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/api-storm) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 节点遥测代理 | 每次读取覆盖哪些对象 |
| kube-apiserver | 按身份看请求与拒绝 |
| etcd | 比较同期存储耗时 |
| CoreDNS | 记录来自哪个同步时刻 |
| 业务服务 | 失败发生在哪个阶段 |

## 现场问题

15:08 起，shop 命名空间的 checkout 健康检查约一半失败，失败请求没有 HTTP 状态码；其他命名空间的服务也有类似报错。15:01 已有 API Server 延迟告警。值班人员执行 kubectl 时多次收到 429 或超时，只能借助集群内已打开的调试容器和集群外的监控继续排查。

影响：多个服务间调用失败，用户请求错误率上升。控制面过载使常规的 kubectl 回滚与扩缩容无法执行。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 在调试容器里连续请求业务

```bash
for i in $(seq 20); do curl -s -o /dev/null -m 2 -w '%{http_code} ' http://checkout.shop.svc.cluster.local/health; done; echo
```

<details>
<summary>展开故障时观察</summary>

```text
200 000 200 200 000 000 200 000 200 200 000 200 000 000 200 200 000 200 000 000
```

</details>

### 用 kubectl 读取节点列表

```bash
kubectl get nodes --request-timeout=10s | head -3
```

<details>
<summary>展开故障时观察</summary>

```text
Error from server (TooManyRequests): the server has received too many requests and has asked us to try again later (get nodes)
```

</details>

### 在集群外的监控中查询 API 请求与存储延迟

```bash
promtool query instant http://prometheus.ops.example:9090 'topk(3, sum by (verb, resource, scope) (rate(apiserver_request_total{verb="LIST"}[5m])))'
promtool query instant http://prometheus.ops.example:9090 'sum(rate(apiserver_request_total{code="429"}[5m]))'
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(etcd_request_duration_seconds_bucket[5m])))'
```

<details>
<summary>展开故障时观察</summary>

```text
{resource="pods", scope="cluster", verb="LIST"} => 20.8 @[1797319440]
{resource="nodes", scope="cluster", verb="LIST"} => 0.4 @[1797319440]
{resource="endpointslices", scope="cluster", verb="LIST"} => 0.3 @[1797319440]
{} => 37.2 @[1797319440]
{} => 0.034 @[1797319440]
```

</details>

### 按客户端统计审计日志中的 Pod LIST

```bash
jq -r 'select(.verb=="list" and .objectRef.resource=="pods" and .requestReceivedTimestamp > "2026-12-15T07:19:00Z") | .userAgent' /var/log/kubernetes/audit/audit.log | sort | uniq -c | sort -rn | head -4
```

<details>
<summary>展开故障时观察</summary>

```text
6114 node-telemetry/0.9.0 (linux/amd64) kubernetes/client-go
  41 kube-controller-manager/v1.31.4 (linux/amd64) kubernetes/3c1f2a7/system:serviceaccount:kube-system:replicaset-controller
  12 kube-scheduler/v1.31.4 (linux/amd64) kubernetes/3c1f2a7/scheduler
   7 kubectl/v1.31.4 (linux/amd64) kubernetes/3c1f2a7
```

</details>

### 对集群 DNS 连续查询同一个服务名

```bash
for i in 1 2 3 4; do dig +tries=1 +time=2 +noall +comments checkout.shop.svc.cluster.local @203.0.113.10 | grep -oE 'status: [A-Z]+'; done
```

<details>
<summary>展开故障时观察</summary>

```text
status: NOERROR
status: SERVFAIL
status: SERVFAIL
status: NOERROR
```

</details>

### 在 CoreDNS 所在节点查看容器与近期日志

```bash
crictl ps --name coredns; crictl logs --since 5m $(crictl ps -q --name coredns) 2>&1 | tail -3
```

<details>
<summary>展开故障时观察</summary>

```text
CONTAINER       IMAGE           CREATED          STATE     NAME      ATTEMPT   POD ID          POD
5c1e0a7f2b9d4   c69fa2e9cbf5f   18 minutes ago   Running   coredns   0         d2a91c4e7f0b3   coredns-7d9c6b5f4-p2x8k
[WARNING] plugin/kubernetes: starting server with unsynced Kubernetes API
[ERROR] plugin/kubernetes: Failed to watch *v1.EndpointSlice: failed to list *v1.EndpointSlice: the server has received too many requests and has asked us to try again later (get endpointslices.discovery.k8s.io)
[ERROR] plugin/kubernetes: Failed to watch *v1.Service: failed to list *v1.Service: the server was unable to return a response in the time allotted, but may still be processing the request (get services)
```

</details>

### 查看配置仓库中当天的变更

```bash
git -C ~/deploy-config log --since='2026-12-15 12:00' --date=format:'%H:%M' --format='%h %ad %an %s'
```

<details>
<summary>展开故障时观察</summary>

```text
a1c9e2f 14:49 platform-bot telemetry: enable node-telemetry DaemonSet in all clusters
7e30b11 13:12 shop-ci checkout: bump image to 4.12.0
```

</details>

## 提出判断与处置

### 判断候选

1. CoreDNS 副本不足或自身故障
2. 13:12 的 checkout 发布引入缺陷
3. etcd 存储变慢拖垮 API Server
4. 新上线的客户端请求压垮 API Server

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 用应急身份删除遥测 DaemonSet

```bash
# 1. 暂停配置同步，避免删除后被重新下发（演练模拟）
# 2. 用不经普通优先级队列的应急管理身份删除遥测 DaemonSet
kubectl --context=breakglass -n observability delete daemonset node-telemetry --wait=false
# 3. 确认 LIST 速率回落后，在配置仓库回滚 a1c9e2f，再恢复同步
git -C ~/deploy-config revert --no-edit a1c9e2f
```

2. 滚动重启 CoreDNS

```bash
kubectl -n kube-system rollout restart deployment coredns
```

3. 扩容 API Server 实例

```bash
# 演练模拟：为控制面增加 2 个 API Server 实例
```

4. 回滚 checkout 到上一版本

```bash
kubectl -n shop rollout undo deployment checkout
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- CoreDNS 副本不足或自身故障（不成立）：推翻依据：CoreDNS 的报错全部是向 API Server 列举数据失败，DNS 失败是下游结果。何时再考虑：API Server 请求量与延迟正常，而 CoreDNS 仍报错或资源耗尽。
- 13:12 的 checkout 发布引入缺陷（不成立）：推翻依据：checkout 发布后正常运行近两小时；失败请求是 000 而不是 5xx，其他命名空间同时受影响，DNS 查询出现 SERVFAIL。何时再考虑：错误只出现在 checkout，且返回码是应用层的 5xx。
- etcd 存储变慢拖垮 API Server（不成立）：推翻依据：etcd 请求 p99 约 34 ms，没有明显恶化；单一客户端的 Pod LIST 是基线的约 70 倍，负载来自请求侧。何时再考虑：请求量正常而 etcd 延迟或磁盘同步耗时显著升高。
- 新上线的客户端请求压垮 API Server（成立）：审计日志显示 node-telemetry 贡献了绝大多数 Pod LIST，时间与 14:49 的变更吻合。LIST 开销随集群规模增长，APF 开始以 429 拒绝请求；CoreDNS 无法同步而返回 SERVFAIL，业务请求在解析阶段失败。

### 处置说明

- 用应急身份删除遥测 DaemonSet（有效）：直接移除负载来源。应急管理身份的请求不与过载客户端共用同一个优先级队列，过载时仍有机会被处理；如果仍不可达，按原文做法在 API 入口限流或扩容控制面，为删除操作争取通道。先冻结同步再删除，否则配置系统会把 DaemonSet 重新建回来。完成后重新查看 API 请求指标、DNS 和业务请求。
- 滚动重启 CoreDNS（不采用）：控制面仍过载，新副本启动后同样无法同步，会对集群内记录返回 SERVFAIL；原本还能应答的副本被替换后，解析失败面会扩大。这条命令本身也要经过拥塞的 API Server。何时适用：API Server 正常，而 CoreDNS 副本自身异常。
- 扩容 API Server 实例（不采用）：能争取时间，但负载与集群规模成正比，来源仍在；新实例还要先建立监视缓存才能分担读请求。原文把扩容作为并行措施之一，单独使用不能结束事故。何时适用：与移除负载来源同时进行，或负载来自正常增长。
- 回滚 checkout 到上一版本（不采用）：checkout 不是故障源，回滚请求同样会被 API Server 拒绝或超时，还会引入新的变量。何时适用：错误集中在 checkout 且与其发布时间吻合。

### 证据解释

**在调试容器里连续请求业务**：20 次里 10 次返回 000，表示连 HTTP 响应都没拿到（解析或连接阶段失败），而不是业务返回 5xx。这说明问题在请求到达 checkout 之前。修复后同一命令 20 次全部为 200，这是业务层复验。

**用 kubectl 读取节点列表**：429 来自 API Server 的优先级与公平性（API Priority and Fairness，APF）：请求所在的优先级队列已满，被直接拒绝。这条证据只能说明控制面过载，不能说明谁造成了过载，下一步要看请求来源。普通身份的 kubectl 也在同一拥塞路径上，这正是修复受阻的原因。

**在集群外的监控中查询 API 请求与存储延迟**：全集群范围的 Pod LIST 达到每秒 20.8 次，看板上的基线约为每秒 0.3 次；每次 LIST 要序列化约 36,000 个 Pod，开销与集群规模成正比。429 每秒 37 次。etcd 的 p99 约 34 ms，没有明显恶化，存储层不是首要瓶颈。修复后 Pod LIST 回到基线，429 归零，这是控制面的状态复验。

**按客户端统计审计日志中的 Pod LIST**：近 5 分钟有 6,114 次 Pod LIST 来自 node-telemetry，约每秒 20.4 次，与监控中的 20.8 吻合。1,200 个节点各自每分钟列举一次全集群 Pod，正好是这个量级。来源确定后，处置对象就从「控制面」收窄到「这个客户端」。

**对集群 DNS 连续查询同一个服务名**：同一个名称时而成功时而 SERVFAIL，说明 DNS 服务的部分副本无法给出集群内记录。业务里的 000 与这里的 SERVFAIL 对应：解析失败的请求根本没有发出。修复后 4 次都是 NOERROR。

**在 CoreDNS 所在节点查看容器与近期日志**：这个副本在 15:06 重建（演练设定），启动时无法从 API Server 完成同步，以「未同步」状态开始服务。CoreDNS 文档说明：kubernetes 插件在未同步时会对尚未同步的 Kubernetes 记录返回 SERVFAIL。CoreDNS 的报错指向 API Server，它是受害者而不是源头。修复后近 5 分钟没有新日志，副本没有重启。

**查看配置仓库中当天的变更**：14:49 启用了节点遥测 DaemonSet，与 LIST 激增的起点吻合；13:12 的 checkout 发布之后运行了近两个小时才出现错误，时间上不吻合。变更与业务报错之间隔了约 20 分钟，按「最近一次变更」排查容易漏掉真正的变更。修复后多了一条回滚提交，防止配置同步把遥测重新下发。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：api-metrics、audit-ua、dns。处置生效后重新检查：api-metrics、dns、svc-errors。

### 在集群外的监控中查询 API 请求与存储延迟

```bash
promtool query instant http://prometheus.ops.example:9090 'topk(3, sum by (verb, resource, scope) (rate(apiserver_request_total{verb="LIST"}[5m])))'
promtool query instant http://prometheus.ops.example:9090 'sum(rate(apiserver_request_total{code="429"}[5m]))'
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(etcd_request_duration_seconds_bucket[5m])))'
```

<details>
<summary>展开修复后观察</summary>

```text
{resource="nodes", scope="cluster", verb="LIST"} => 0.4 @[1797320460]
{resource="pods", scope="cluster", verb="LIST"} => 0.3 @[1797320460]
{resource="endpointslices", scope="cluster", verb="LIST"} => 0.3 @[1797320460]
{} => 0 @[1797320460]
{} => 0.019 @[1797320460]
```

</details>

### 对集群 DNS 连续查询同一个服务名

```bash
for i in 1 2 3 4; do dig +tries=1 +time=2 +noall +comments checkout.shop.svc.cluster.local @203.0.113.10 | grep -oE 'status: [A-Z]+'; done
```

<details>
<summary>展开修复后观察</summary>

```text
status: NOERROR
status: NOERROR
status: NOERROR
status: NOERROR
```

</details>

### 在调试容器里连续请求业务

```bash
for i in $(seq 20); do curl -s -o /dev/null -m 2 -w '%{http_code} ' http://checkout.shop.svc.cluster.local/health; done; echo
```

<details>
<summary>展开修复后观察</summary>

```text
200 200 200 200 200 200 200 200 200 200 200 200 200 200 200 200 200 200 200 200
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 用 kubectl 读取节点列表

```text
NAME        STATUS   ROLES    AGE    VERSION
node-0001   Ready    <none>   212d   v1.31.4
node-0002   Ready    <none>   212d   v1.31.4
```

### 按客户端统计审计日志中的 Pod LIST

```text
43 kube-controller-manager/v1.31.4 (linux/amd64) kubernetes/3c1f2a7/system:serviceaccount:kube-system:replicaset-controller
12 kube-scheduler/v1.31.4 (linux/amd64) kubernetes/3c1f2a7/scheduler
 9 kubectl/v1.31.4 (linux/amd64) kubernetes/3c1f2a7
 3 coredns/1.11.3 (linux/amd64) kubernetes/client-go
```

### 在 CoreDNS 所在节点查看容器与近期日志

```text
CONTAINER       IMAGE           CREATED          STATE     NAME      ATTEMPT   POD ID          POD
5c1e0a7f2b9d4   c69fa2e9cbf5f   35 minutes ago   Running   coredns   0         d2a91c4e7f0b3   coredns-7d9c6b5f4-p2x8k
```

### 查看配置仓库中当天的变更

```text
c52d9a0 15:33 oncall Revert "telemetry: enable node-telemetry DaemonSet in all clusters"
a1c9e2f 14:49 platform-bot telemetry: enable node-telemetry DaemonSet in all clusters
7e30b11 13:12 shop-ci checkout: bump image to 4.12.0
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：14:49 启用的节点遥测 DaemonSet 让约 1,200 个节点每分钟各做一次全集群 Pod LIST，请求开销随集群规模增长，API Server 过载并开始以 429 拒绝请求。CoreDNS 依赖 API Server 获取服务数据，重建的副本无法同步，对集群内名称返回 SERVFAIL，业务调用在解析阶段失败。

**机制**：LIST 的成本约等于对象数量乘以请求频率：1,200 节点 × 每分钟 1 次 × 约 36,000 个 Pod。APF 把超出容量的请求排队或拒绝，CoreDNS 的列举请求也在其中；按 CoreDNS 文档，kubernetes 插件在未同步时对尚未同步的记录返回 SERVFAIL。控制面过载还锁住了 kubectl 这条修复通道，处置必须走不依赖拥塞路径的方式。

**预防**：节点级组件上线前，按节点数推算对 API Server 的请求量，优先使用 watch 和本地缓存，并按节点过滤列举范围；分阶段发布并观察控制面指标；为值班保留不与业务流量共享队列的应急访问路径并定期演练；用 APF 为非关键客户端设置独立的优先级。

**边界与反例**：原文没有披露具体 API 操作、DNS 组件和缓存位置。本演练用「CoreDNS 副本重建后无法同步」解释解析失败，这只是可能机制之一。反例：如果 API 请求量正常而 etcd 延迟升高，应转查存储层；如果只有个别名称解析失败而 API Server 正常，应按 DNS 路径排查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

API 请求拥塞一定会让所有 DNS 副本失效吗？

请求频率不变，按节点过滤后在 API 预算内，全量列举超预算。只看未变更的集群记录。已同步副本仍保有记录，冷启动副本需要首次同步。

| 组别 | LIST 范围 | DNS 副本起点 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 按节点过滤 | 已有同步记录 | API 在预算内，DNS 可答 | 过滤缩小返回对象集合。已有记录可直接用于应答。API 正常与 DNS 可答仍需分别观察。 | 核对审计中的过滤条件、返回对象数，以及该 DNS 副本对同一名称的应答。 |
| B | 按节点过滤 | 冷启动无记录 | 首次同步后 DNS 可答 | API 有余量时，冷启动副本可完成同步。同步前仍可能短暂不能回答，不能把启动间隙写成持续故障。 | 对齐副本启动、首次同步成功的时间与同一名称的解析记录。 |
| C | 列举全集群 | 已有同步记录 | API 拒绝增加，DNS 仍可能可答 | LIST 超预算可使 APF 排队或拒绝。已同步的未变更记录仍可被回答。控制面拥塞不等于每次解析都失败。 | 按客户端核对 LIST 量与 APF 拒绝增量，再查已有副本的记录和应答。 |
| D | 列举全集群 | 冷启动无记录 | 冷启动副本可能返回 SERVFAIL | 若 API 拥塞持续阻碍首次同步，开始服务后的副本会对未同步记录返回 SERVFAIL。这是本组假设，不是原复盘披露的组件细节。 | 关联该副本的同步失败日志、API 响应和 DNS 返回码，不能只看全集群汇总。 |

</details>

## 独立复现与预检

可丢弃的 Kubernetes 集群（kind 即可），具有集群管理员权限的 kubectl。开始前用 kubectl config current-context 确认目标。全部命令只读，不制造请求压力，不循环执行 LIST；本实验只建立观察入口，不复现过载。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
kubectl get flowschemas
kubectl get prioritylevelconfigurations
kubectl get pods -A -v=8 2>&1 | grep -i 'X-Kubernetes-Pf'
kubectl get --raw /metrics | grep -E '^apiserver_request_total\{.*verb="LIST"' | head -5
kubectl get --raw /debug/api_priority_and_fairness/dump_priority_levels
kubectl -n kube-system get configmap coredns -o jsonpath='{.data.Corefile}'
```

预期与验证：能看到请求被归入的 FlowSchema 与优先级（响应头 X-Kubernetes-Pf-Flowschema-Uid 和 X-Kubernetes-Pf-Prioritylevel-Uid），LIST 计数随自己的查询增长，Corefile 中可找到 kubernetes 插件配置。过载、429 与 SERVFAIL 的现象只在演练中模拟，本实验不复现。

## 清理

只读查询，无需清理。-v=8 的输出含请求细节，只在本地终端查看，不要保存到共享日志。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

公开复盘：原文事实：2024-12-11，一项新遥测服务的配置让每个集群的每个节点执行开销随集群规模增长的 Kubernetes API 操作，API Server 过载；DNS 解析依赖 API Server，缓存记录在随后约 20 分钟内过期后服务开始失败；修复需要访问控制面，但控制面因负载无法访问。原作者并行缩小集群规模、阻断对管理 API 的网络访问并扩容 API Server，恢复后移除遥测服务。原文未披露 Kubernetes 版本、具体 API 操作和 DNS 组件；正文与时间线对部署时刻的表述不一致，本演练不采用其中任一具体时刻。演练中的集群规模、组件名、指标、日志、配置仓库与应急身份均为教学模拟，不是原事故现场数据。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

事实日期：2024-12-11

适用环境：原文未披露 Kubernetes 版本与集群规模；演练输出为教学模拟

- [OpenAI 状态页：2024-12-11 事故复盘](<https://status.openai.com/incidents/ctrsv3lwd797/write-up>)
- [Kubernetes 文档：API Priority and Fairness](<https://kubernetes.io/docs/concepts/cluster-administration/flow-control/>)
- [CoreDNS 文档：kubernetes 插件（Startup 一节）](<https://coredns.io/plugins/kubernetes/>)

## 关联课程与演练

- [etcd-watch](etcd-watch.md)
- [dns-path](dns-path.md)
- [cluster-ops](cluster-ops.md)
- [dns-delay](dns-delay.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
