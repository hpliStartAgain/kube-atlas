<a id="多个服务同时报错kubectl-也超时"></a>

# 多个服务同时报错，值班的 kubectl 也开始超时

## 现场问题

15:08 起，shop 的 checkout 健康检查掉了约一半，失败的请求连 HTTP 状态码都拿不到，别的命名空间也有类似报错。更早的 15:01 已经来过一条 API Server 延迟告警。值班跑 kubectl 屡次收到 429 或超时，眼下只剩集群里一个已经开着的调试容器和集群外的监控能用。集群约 1,200 个节点。

影响：多个服务之间的调用失败，用户请求的错误率在涨。kubectl 时而 429、时而等到超时，想回滚或扩容都下不去手。

<details>
<summary>看案情提要</summary>

15:08 起，好几个命名空间的服务调用失败，值班跑 kubectl 也频繁收到 429 或超时。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/api-storm) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

<a id="在调试容器里连续请求业务"></a>

### 在调试容器里连发 20 次请求

```bash
for i in $(seq 20); do curl -s -o /dev/null -m 2 -w '%{http_code} ' http://checkout.shop.svc.cluster.local/health; done; echo
```

<details>
<summary>看检查线索</summary>

数一数 200 和 000 各占多少。000 是 curl 没拿到状态码的记号，解析、连接、等响应哪一段失败它都这么记。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
200 000 200 200 000 000 200 000 200 200 000 200 000 000 200 200 000 200 000 000
```

</details>

<a id="用-kubectl-读取节点列表"></a>

### 用 kubectl 读节点列表

```bash
kubectl get nodes --request-timeout=10s | head -3
```

<details>
<summary>看检查线索</summary>

记下报错的资源和时刻。TooManyRequests 是服务端在拒绝请求，至于 APF（API Server 按优先级和公平性给请求排队的机制）哪个队列满了，这一行看不出来。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Error from server (TooManyRequests): the server has received too many requests and has asked us to try again later (get nodes)
```

</details>

<a id="在集群外的监控中查询-api-请求与存储延迟"></a>

### 在集群外的监控查 API 请求与存储延迟

```bash
promtool query instant http://prometheus.ops.example:9090 'topk(3, sum by (verb, resource, scope) (rate(apiserver_request_total{verb="LIST"}[5m])))'
promtool query instant http://prometheus.ops.example:9090 'sum(rate(apiserver_request_total{code="429"}[5m]))'
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(etcd_request_duration_seconds_bucket[5m])))'
```

<details>
<summary>看检查线索</summary>

三段依次是按 verb、resource、scope 分组的 LIST 速率、每秒 429 数、etcd 请求 p99（秒）。拿它们和平时的基线比，看是请求量涨了还是存储变慢了。这里没有按客户端分组。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
{resource="pods", scope="cluster", verb="LIST"} => 20.8 @[1797319440]
{resource="nodes", scope="cluster", verb="LIST"} => 0.4 @[1797319440]
{resource="endpointslices", scope="cluster", verb="LIST"} => 0.3 @[1797319440]
{} => 37.2 @[1797319440]
{} => 0.034 @[1797319440]
```

</details>

<a id="按客户端统计审计日志中的-pod-list"></a>

### 按客户端统计审计日志里的 Pod LIST

```bash
jq -r 'select(.verb=="list" and .objectRef.resource=="pods" and .requestReceivedTimestamp > "2026-12-15T07:19:00Z") | .userAgent' /var/log/kubernetes/audit/audit.log | sort | uniq -c | sort -rn | head -4
```

<details>
<summary>看检查线索</summary>

左边是条数，右边是客户端自报的 userAgent。看排第一的是谁，比第二名多出多少。条数要除以日志覆盖的秒数才能跟监控比。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
6114 node-telemetry/0.9.0 (linux/amd64) kubernetes/client-go
  41 kube-controller-manager/v1.31.4 (linux/amd64) kubernetes/3c1f2a7/system:serviceaccount:kube-system:replicaset-controller
  12 kube-scheduler/v1.31.4 (linux/amd64) kubernetes/3c1f2a7/scheduler
   7 kubectl/v1.31.4 (linux/amd64) kubernetes/3c1f2a7
```

</details>

<a id="对集群-dns-连续查询同一个服务名"></a>

### 对集群 DNS 连查同一个服务名

```bash
for i in 1 2 3 4; do dig +tries=1 +time=2 +noall +comments checkout.shop.svc.cluster.local @203.0.113.10 | grep -oE 'status: [A-Z]+'; done
```

<details>
<summary>看检查线索</summary>

逐次看 status。NOERROR 是这次解析没报错，SERVFAIL 是没解析成，数数四次里各占几次。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
status: NOERROR
status: SERVFAIL
status: SERVFAIL
status: NOERROR
```

</details>

<a id="在-coredns-所在节点查看容器与近期日志"></a>

### 在 CoreDNS 节点上看容器和日志

```bash
crictl ps --name coredns; crictl logs --since 5m $(crictl ps -q --name coredns) 2>&1 | tail -3
```

<details>
<summary>看检查线索</summary>

先看容器表的 CREATED 和 ATTEMPT，弄清是哪个副本、跑了多久；再看日志里是哪个插件、哪种资源、API 回了什么。只截了最近 5 分钟的末尾几行。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
CONTAINER       IMAGE           CREATED          STATE     NAME      ATTEMPT   POD ID          POD
5c1e0a7f2b9d4   c69fa2e9cbf5f   18 minutes ago   Running   coredns   0         d2a91c4e7f0b3   coredns-7d9c6b5f4-p2x8k
[WARNING] plugin/kubernetes: starting server with unsynced Kubernetes API
[ERROR] plugin/kubernetes: Failed to watch *v1.EndpointSlice: failed to list *v1.EndpointSlice: the server has received too many requests and has asked us to try again later (get endpointslices.discovery.k8s.io)
[ERROR] plugin/kubernetes: Failed to watch *v1.Service: failed to list *v1.Service: the server was unable to return a response in the time allotted, but may still be processing the request (get services)
```

</details>

<a id="查看配置仓库中当天的变更"></a>

### 翻配置仓库当天的提交

```bash
git -C ~/deploy-config log --since='2026-12-15 12:00' --date=format:'%H:%M' --format='%h %ad %an %s'
```

<details>
<summary>看检查线索</summary>

按时间看当天的提交，和 15:01、15:08 两个时刻摆在一起。提交时间不等于上线时间。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
a1c9e2f 14:49 platform-bot telemetry: enable node-telemetry DaemonSet in all clusters
7e30b11 13:12 shop-ci checkout: bump image to 4.12.0
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. CoreDNS 副本不够或自身故障
2. 13:12 的 checkout 发布带进了缺陷
3. etcd 变慢拖垮了 API Server
4. 新上线的客户端压垮了 API Server

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 用应急身份删掉遥测 DaemonSet

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
# 1. 暂停配置同步，避免删除后被重新下发（演练模拟）
# 2. 用不经普通优先级队列的应急管理身份删除遥测 DaemonSet
kubectl --context=breakglass -n observability delete daemonset node-telemetry --wait=false
# 3. 确认 LIST 速率回落后，在配置仓库回滚 a1c9e2f，再恢复同步
git -C ~/deploy-config revert --no-edit a1c9e2f
```

</details>

2. 滚动重启 CoreDNS

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl -n kube-system rollout restart deployment coredns
```

</details>

3. 扩容 API Server 实例

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
# 演练模拟：为控制面增加 2 个 API Server 实例
```

</details>

4. 把 checkout 回滚到上一版

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
kubectl -n shop rollout undo deployment checkout
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- CoreDNS 副本不够或自身故障（不成立）：解析出了 SERVFAIL，自然会想到 CoreDNS 副本不够或者自己坏了。可截到的日志里，CoreDNS 是在向 API Server 列数据时失败的，毛病出在它的数据来源上。API 访问恢复以后解析还失败，再回头查它自己。
- 13:12 的 checkout 发布带进了缺陷（不成立）：checkout 是当天唯一发过版的业务，嫌疑很自然。可它 13:12 就发了，报错 15:08 才开始，别的命名空间也一起出事，一个服务的发布撑不起这么大的面。
- etcd 变慢拖垮了 API Server（不成立）：API Server 慢，常见的原因是 etcd 慢。可 etcd 请求 p99 只有约 34 ms，倒是全集群 Pod LIST 到了每秒 20.8 次，比给定基线高约 70 倍，压力在请求这一侧。
- 新上线的客户端压垮了 API Server（成立）：Pod LIST 速率远高于基线，审计里的条目大多带 node-telemetry 的 userAgent，配置仓库也有 14:49 启用它的提交，几条线都指向同一个客户端。本案把它的高开销读取设为故障源。

### 处置说明

- 用应急身份删掉遥测 DaemonSet（有效）：先冻结配置同步，不然删掉的 DaemonSet 会被重新下发，再用应急身份把负载来源拿掉。应急通道要靠提前配好、验过的 FlowSchema 和优先级，context 叫 breakglass 不会自动带来豁免。删完复查 API 指标、DNS 和业务请求，最后在配置仓库里回滚、恢复同步。
- 滚动重启 CoreDNS（不采用）：DNS 在报错，重启 CoreDNS 看着最直接。可它报的是拿不到服务数据，新副本一样同步不上，还会顶掉手上有可用记录的老副本；rollout restart 本身也要过拥塞的 API Server。
- 扩容 API Server 实例（不采用）：API Server 扛不住就加实例，原复盘也把扩容当作并行的恢复手段，能给控制面争点余量。可 node-telemetry 还在一刻不停地发请求，新实例初始化也要时间，光靠扩容收不了场。
- 把 checkout 回滚到上一版（不采用）：checkout 当天发过版，回滚看着稳妥。可症状跨了好几个命名空间，API 负载和 DNS 日志都指向别处；回滚命令还得过拥塞的 API 入口，可能被拒，也可能一直拖着。

### 证据解释

**在调试容器里连发 20 次请求**：数一数 200 和 000 各占多少。000 是 curl 没拿到状态码的记号，解析、连接、等响应哪一段失败它都这么记。

**用 kubectl 读节点列表**：记下报错的资源和时刻。TooManyRequests 是服务端在拒绝请求，至于 APF（API Server 按优先级和公平性给请求排队的机制）哪个队列满了，这一行看不出来。

**在集群外的监控查 API 请求与存储延迟**：三段依次是按 verb、resource、scope 分组的 LIST 速率、每秒 429 数、etcd 请求 p99（秒）。拿它们和平时的基线比，看是请求量涨了还是存储变慢了。这里没有按客户端分组。

**按客户端统计审计日志里的 Pod LIST**：左边是条数，右边是客户端自报的 userAgent。看排第一的是谁，比第二名多出多少。条数要除以日志覆盖的秒数才能跟监控比。

**对集群 DNS 连查同一个服务名**：逐次看 status。NOERROR 是这次解析没报错，SERVFAIL 是没解析成，数数四次里各占几次。

**在 CoreDNS 节点上看容器和日志**：先看容器表的 CREATED 和 ATTEMPT，弄清是哪个副本、跑了多久；再看日志里是哪个插件、哪种资源、API 回了什么。只截了最近 5 分钟的末尾几行。

**翻配置仓库当天的提交**：按时间看当天的提交，和 15:01、15:08 两个时刻摆在一起。提交时间不等于上线时间。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：14:49 的一次提交启用了节点遥测 DaemonSet node-telemetry。约 1,200 个节点上的副本每分钟各读一次全集群的 Pod，API Server 被这些高开销请求压垮，开始用 429 拒绝请求。15:06 重建的 CoreDNS 副本向 API Server 同步不到服务数据，对还没同步的记录回 SERVFAIL，业务请求跟着失败。高频 LIST 和 CoreDNS 冷启动都是本案按公开复盘设定的机制。

**机制**：一次 LIST 有多贵，要看频率，也要看每次带回多少对象。本案给定约 1,200 个节点、每个节点每分钟读一次、全集群约 36,000 个 Pod，算下来每分钟要返回约 4,300 万个 Pod 对象。API Server 的 APF（API Priority and Fairness，按优先级排队的限流）扛不住，就对过量请求排队或直接回 429。

监控把这条线画得很清楚。全集群 Pod LIST 每秒 20.8 次，给定基线约每秒 0.3 次；429 约每秒 37 次；etcd 请求 p99 约 34 ms，存储不慢，慢的是请求太多。审计里匹配到 6,114 条带 node-telemetry 名字的记录。时间线也接得上：14:49 提交，15:01 延迟告警，15:08 调用开始失败。

DNS 是怎么被卷进来的？本案给定 15:06 有一个 CoreDNS 副本重建。新副本启动时要先向 API Server 列出 Service 和 EndpointSlice，这一步撞上了拥塞，日志里全是未同步告警和列举失败。CoreDNS 的 kubernetes 插件没同步完，就会对还没同步的记录回 SERVFAIL。业务 20 次请求里 10 次打印 000，独立的 DNS 查询有两次 SERVFAIL，一个出问题的 API 客户端就这样变成了大面积的业务报错。要留意的是 000 只说明没拿到状态码，没标明死在哪一段，这 10 次不能全算到解析头上。

处置先冻结配置同步，再用应急身份删掉 DaemonSet。复验时 Pod LIST 回到每秒 0.3 次，429 为 0，etcd p99 为 19 ms，四次 DNS 查询都是 NOERROR，业务 20 次全是 200。

**预防**：节点级组件上线前，按节点数、读取频率和对象量估一下它给 API 带来多少负载，能用 watch、本地缓存和更窄的过滤范围，就别做全量 LIST。分阶段发布时一起盯请求速率、延迟和拒绝。应急身份和 APF 分类提前配好、演练过，看清实际命中的是哪个 FlowSchema 和优先级。

**边界与反例**：高频 Pod LIST、CoreDNS 冷启动和应急身份配置都是本案的教学设定，原复盘没有披露具体的 API 操作、DNS 组件、APF 分类和缓存位置。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 节点遥测代理 | 每次读取覆盖多少对象 |
| kube-apiserver | 按身份分开请求与拒绝 |
| etcd | 同期存储耗时有无变化 |
| CoreDNS | 记录来自哪次同步 |
| 业务服务 | 失败停在哪个阶段 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：在集群外的监控查 API 请求与存储延迟、按客户端统计审计日志里的 Pod LIST、对集群 DNS 连查同一个服务名。处置生效后重新检查：在集群外的监控查 API 请求与存储延迟、对集群 DNS 连查同一个服务名、在调试容器里连发 20 次请求。

<a id="在集群外的监控中查询-api-请求与存储延迟-1"></a>

### 在集群外的监控查 API 请求与存储延迟

```bash
promtool query instant http://prometheus.ops.example:9090 'topk(3, sum by (verb, resource, scope) (rate(apiserver_request_total{verb="LIST"}[5m])))'
promtool query instant http://prometheus.ops.example:9090 'sum(rate(apiserver_request_total{code="429"}[5m]))'
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(etcd_request_duration_seconds_bucket[5m])))'
```

<details>
<summary>看修复后输出与读法</summary>

```text
{resource="nodes", scope="cluster", verb="LIST"} => 0.4 @[1797320460]
{resource="pods", scope="cluster", verb="LIST"} => 0.3 @[1797320460]
{resource="endpointslices", scope="cluster", verb="LIST"} => 0.3 @[1797320460]
{} => 0 @[1797320460]
{} => 0.019 @[1797320460]
```

三段依次是按 verb、resource、scope 分组的 LIST 速率、每秒 429 数、etcd 请求 p99（秒）。拿它们和平时的基线比，看是请求量涨了还是存储变慢了。这里没有按客户端分组。

</details>

<a id="对集群-dns-连续查询同一个服务名-1"></a>

### 对集群 DNS 连查同一个服务名

```bash
for i in 1 2 3 4; do dig +tries=1 +time=2 +noall +comments checkout.shop.svc.cluster.local @203.0.113.10 | grep -oE 'status: [A-Z]+'; done
```

<details>
<summary>看修复后输出与读法</summary>

```text
status: NOERROR
status: NOERROR
status: NOERROR
status: NOERROR
```

逐次看 status。NOERROR 是这次解析没报错，SERVFAIL 是没解析成，数数四次里各占几次。

</details>

<a id="在调试容器里连续请求业务-1"></a>

### 在调试容器里连发 20 次请求

```bash
for i in $(seq 20); do curl -s -o /dev/null -m 2 -w '%{http_code} ' http://checkout.shop.svc.cluster.local/health; done; echo
```

<details>
<summary>看修复后输出与读法</summary>

```text
200 200 200 200 200 200 200 200 200 200 200 200 200 200 200 200 200 200 200 200
```

数一数 200 和 000 各占多少。000 是 curl 没拿到状态码的记号，解析、连接、等响应哪一段失败它都这么记。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

<a id="用-kubectl-读取节点列表-1"></a>

### 用 kubectl 读节点列表

```bash
kubectl get nodes --request-timeout=10s | head -3
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME        STATUS   ROLES    AGE    VERSION
node-0001   Ready    <none>   212d   v1.31.4
node-0002   Ready    <none>   212d   v1.31.4
```

记下报错的资源和时刻。TooManyRequests 是服务端在拒绝请求，至于 APF（API Server 按优先级和公平性给请求排队的机制）哪个队列满了，这一行看不出来。

</details>

<a id="按客户端统计审计日志中的-pod-list-1"></a>

### 按客户端统计审计日志里的 Pod LIST

故障时查询：

```bash
jq -r 'select(.verb=="list" and .objectRef.resource=="pods" and .requestReceivedTimestamp > "2026-12-15T07:19:00Z") | .userAgent' /var/log/kubernetes/audit/audit.log | sort | uniq -c | sort -rn | head -4
```

处置后查询：

```bash
jq -r 'select(.verb=="list" and .objectRef.resource=="pods" and .requestReceivedTimestamp > "2026-12-15T07:36:00Z") | .userAgent' /var/log/kubernetes/audit/audit.log | sort | uniq -c | sort -rn | head -4
```

<details>
<summary>看修复后输出与读法</summary>

```text
43 kube-controller-manager/v1.31.4 (linux/amd64) kubernetes/3c1f2a7/system:serviceaccount:kube-system:replicaset-controller
12 kube-scheduler/v1.31.4 (linux/amd64) kubernetes/3c1f2a7/scheduler
 9 kubectl/v1.31.4 (linux/amd64) kubernetes/3c1f2a7
 3 coredns/1.11.3 (linux/amd64) kubernetes/client-go
```

左边是条数，右边是客户端自报的 userAgent。看排第一的是谁，比第二名多出多少。条数要除以日志覆盖的秒数才能跟监控比。

</details>

<a id="在-coredns-所在节点查看容器与近期日志-1"></a>

### 在 CoreDNS 节点上看容器和日志

```bash
crictl ps --name coredns; crictl logs --since 5m $(crictl ps -q --name coredns) 2>&1 | tail -3
```

<details>
<summary>看修复后输出与读法</summary>

```text
CONTAINER       IMAGE           CREATED          STATE     NAME      ATTEMPT   POD ID          POD
5c1e0a7f2b9d4   c69fa2e9cbf5f   35 minutes ago   Running   coredns   0         d2a91c4e7f0b3   coredns-7d9c6b5f4-p2x8k
```

先看容器表的 CREATED 和 ATTEMPT，弄清是哪个副本、跑了多久；再看日志里是哪个插件、哪种资源、API 回了什么。只截了最近 5 分钟的末尾几行。

</details>

<a id="查看配置仓库中当天的变更-1"></a>

### 翻配置仓库当天的提交

```bash
git -C ~/deploy-config log --since='2026-12-15 12:00' --date=format:'%H:%M' --format='%h %ad %an %s'
```

<details>
<summary>看修复后输出与读法</summary>

```text
c52d9a0 15:33 oncall Revert "telemetry: enable node-telemetry DaemonSet in all clusters"
a1c9e2f 14:49 platform-bot telemetry: enable node-telemetry DaemonSet in all clusters
7e30b11 13:12 shop-ci checkout: bump image to 4.12.0
```

按时间看当天的提交，和 15:01、15:08 两个时刻摆在一起。提交时间不等于上线时间。

</details>

</details>

<details>
<summary>补充说明</summary>

LIST 的实际成本还跟读取范围、缓存、分页和版本有关。收到 429 分不出是排队后被拒还是直接被拒，也看不出哪些客户端挤在同一个队列。一次 etcd 读数正常，更早或局部的存储问题也还可能有，要和同期历史比。审计命令只筛了起点，没限定结束时间和集群范围，也没按 auditID 合并阶段；本案另外给定了两份教学日志的截止时刻、预筛范围和每个请求一条的去重假设，所以 6,114 除以 300 秒并不等于全集群的 LIST 速率。真实采集要先对齐时间窗、请求范围和重复阶段，再查认证身份和来源地址，userAgent 只用来缩小范围。提交什么时候真正生效，要看部署记录。kubernetes 插件没同步完不代表所有 DNS 副本都会失效；CoreDNS 副本资源和完整日志没看到，它自身的毛病没有完全排除。出现 5xx 也只说明收到了服务端错误，回它的可能是中间代理；要继续缩小，得有同一客户端、同一时段的分段耗时、退出码和日志。checkout 要真查，看实际部署时刻、请求停在哪一段和对应日志；部署时间能和受影响的请求对上、应用证据也指向版本回归时，再评估回滚。复验时 CoreDNS 的 ATTEMPT 没变，截取范围内也没有日志行，看不出它之后会不会再出错。配置仓库里的回滚提交在集群里生效没有，要看部署回执。应急入口还是进不去时，可以照原复盘评估 API 入口限流或扩容，扩容有没有用看请求负载、拒绝数和延迟。要核实现场原因，先补齐同一窗口的审计、部署记录和客户端请求证据。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

API 请求拥塞时，所有 DNS 副本都会失效吗？

请求频率不变。按节点过滤时在 API 预算内，列举全集群时超出预算。只看没有变更的集群记录。已同步副本保有记录，冷启动副本要先完成首次同步。

| 组别 | LIST 范围 | DNS 副本起点 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 按节点过滤 | 已有同步记录 | API 在预算内，DNS 能应答 | 过滤后返回的对象变少，已有记录可以直接用来应答。API 正常和 DNS 能答是两件事，仍要分开观察。 | 核对审计里的过滤条件和返回对象数，再查这个 DNS 副本对同一名称的应答。 |
| B | 按节点过滤 | 冷启动无记录 | 首次同步完成后 DNS 能应答 | API 有余量，冷启动副本能完成同步。同步完成前可能短暂答不上来，这段启动间隙不能当成持续故障。 | 把副本启动时间、首次同步成功时间和同一名称的解析记录排到一条时间线上。 |
| C | 列举全集群 | 已有同步记录 | API 拒绝变多，DNS 仍可能能答 | LIST 超出预算，APF 可能排队或拒绝。已同步、没有变更的记录照样能答，控制面拥塞不等于每次解析都失败。 | 按客户端核对 LIST 量和 APF 拒绝的增量，再查已有副本的记录和应答。 |
| D | 列举全集群 | 冷启动无记录 | 冷启动副本可能返回 SERVFAIL | API 拥塞一直卡住首次同步时，已经开始服务的副本会对未同步记录返回 SERVFAIL。这是本组的假设，原复盘没有披露这层组件细节。 | 把这个副本的同步失败日志、API 响应和 DNS 返回码对起来看，只看全集群汇总不够。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

一个可丢弃的 Kubernetes 集群（kind 即可），以及有集群管理员权限的 kubectl。开始前先跑 kubectl config current-context，看清楚目标。全部命令都是只读的，不制造请求压力，也不循环执行 LIST。这个实验只搭好观察入口，不复现过载。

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

预期与验证：能看到请求被归到哪个 FlowSchema 和优先级（响应头 X-Kubernetes-Pf-Flowschema-Uid 和 X-Kubernetes-Pf-Prioritylevel-Uid），LIST 计数会随自己的查询增长，Corefile 里能找到 kubernetes 插件的配置。过载、429 和 SERVFAIL 只在演练中模拟，本实验不复现。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

只读查询，无需清理。-v=8 的输出含请求细节，只在本地终端查看，不要保存到共享日志。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

公开复盘：原复盘写明的事实：2024-12-11，一项新遥测服务的配置让每个集群的每个节点都执行一种开销随集群规模增长的 Kubernetes API 操作，API Server 因此过载。DNS 解析依赖 API Server，缓存记录在随后约 20 分钟内过期，服务开始失败。修复需要访问控制面，而控制面已经因负载无法访问。原作者同时缩小集群规模、阻断对管理 API 的网络访问并扩容 API Server，恢复后移除了遥测服务。

原文没有披露 Kubernetes 版本、具体 API 操作、DNS 组件或 APF 请求分类。正文和时间线对部署时刻的说法不一致，本演练不采用其中任何一个具体时刻。

演练里的集群规模、组件名、指标、日志、配置仓库、CoreDNS 冷启动机制与应急身份配置都是教学模拟。各探针是独立样本，没有提供业务请求与 DNS 查询的逐次关联。

审计对照另给定两份教学日志：故障时文件截止于 2026-12-15T07:24:00Z，查询下界为 07:19:00Z；修后文件截止于 2026-12-15T07:41:00Z，查询下界为 07:36:00Z。修后截止时刻对应监控时间戳 1797320460。文件已预先限定为集群范围的 Pod LIST，并将同一 auditID 的多阶段记录合并为每请求一条。这些是样本假设，jq 命令本身只筛起点，不能完成截止、范围限定和去重。

jq 用字符串 &gt; 比较时间下界，与下界字符串相等的记录不计入。截止时刻的记录若已包含在文件中并通过筛选，可以计入；含小数秒或其他时间表示时，需核对比较与边界口径。实际采集应先核对文件覆盖、请求范围和 auditID 去重，再与同窗口监控比较，不能仅把 6,114 除以 300 秒就认定口径相同。

实验命令没有经课程作者在主机或集群上执行，属于未实测步骤。预期结果按官方文档与机制推演，实际输出以读者环境为准。

内容修订：1。

事实日期：2024-12-11

适用环境：原文未披露 Kubernetes 版本与集群规模；演练输出为教学模拟

- [OpenAI 状态页：2024-12-11 事故复盘](<https://status.openai.com/incidents/ctrsv3lwd797/write-up>)
- [Kubernetes 文档：API Priority and Fairness](<https://kubernetes.io/docs/concepts/cluster-administration/flow-control/>)
- [CoreDNS 文档：kubernetes 插件（Startup 一节）](<https://coredns.io/plugins/kubernetes/>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [断线回来，拿旧的 resourceVersion 还接得上吗？](etcd-watch.md)
- [外部域名偶尔慢，集群内名字却很快](dns-path.md)
- [动手维护之前，哪些读数让你停下来？](cluster-ops.md)
- [偶尔有请求正好多等 5 秒](dns-delay.md)

</details>

上一篇：[管理界面说 Unavailable，下游集群未必出事](management-plane.md) · 下一篇：[清晨一批节点接连失联，新补的节点却没事](missing-rule.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
