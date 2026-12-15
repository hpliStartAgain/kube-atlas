<a id="多个服务同时报错kubectl-也超时"></a>

# 多个服务同时报错，值班的 kubectl 也开始超时

## 现场问题

15:08 起，shop 命名空间的 checkout 健康检查约一半失败，失败的请求拿不到 HTTP 状态码，其他命名空间的服务也有类似报错。更早的 15:01 已经有一条 API Server 延迟告警。值班人员执行 kubectl 时多次收到 429 或超时，眼下只能靠集群内一个已经打开的调试容器和集群外的监控继续查。集群约有 1,200 个节点。

影响：多个服务之间的调用失败，用户请求的错误率上升。kubectl 有时收到 429，有时等到超时，值班人员很难及时回滚或扩容。

<details>
<summary>看案情提要</summary>

15:08 起，多个命名空间的服务调用失败，值班执行 kubectl 也频繁收到 429 或超时。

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

逐个数 HTTP 状态码，分开记录成功响应、5xx 和 000 的占比。5xx 表示收到了服务端错误响应，仍需查日志才能区分是应用还是中间代理返回的。000 是 curl 没拿到 HTTP 状态码的记号，单靠它分不清解析、连接或等待响应的失败，需另查退出码和分段耗时。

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

遇到 TooManyRequests，先记下请求的资源和发生时间，这是服务端拒绝请求的线索。仅凭这条错误，不能断定 APF（API 请求的优先级与公平性控制）的某个队列已满，也不知道其他身份的请求分到了哪里，需另查响应头中的分类信息和对应的 APF 指标。若返回节点表，STATUS 只反映所列节点的状态，这一次查询成功也不能代表 API 已持续恢复。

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

三段输出按命令顺序读取：LIST 速率按 verb、resource、scope 分组，429 是每秒速率，etcd 请求的 p99 以秒计。对照 @ 后的采样时刻和相同窗口的历史基线，分别比较请求量与存储延迟。这里没有按客户端或 APF 优先级分组，也没有 API 总延迟，来源和瓶颈还要另查。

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

左边是匹配条数，右边是客户端自报的 userAgent。先核对文件覆盖时段、请求范围和审计阶段去重口径，再把条数除以覆盖秒数，与同一时段的监控比较。命令用字符串 &gt; 比较时间下界，等于下界字符串的记录不计入。userAgent 还需和调用身份等记录核对。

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

逐次记录 status，NOERROR 表示 DNS 处理未报告错误，是否包含所需地址还要另看答案。SERVFAIL 表示这次解析未能完成，单看返回码分不清是哪一个副本或哪一段依赖出了问题。要和业务请求关联，需把名称、客户端和时间对上，不能把另一轮查询的结果直接算到某次 000 上。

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

用容器表中的 CREATED、ATTEMPT 和 POD 确认日志属于哪个副本、哪次运行，再读错误里的插件名、资源类型和 API 响应。若出现同步或 LIST、watch 失败，记录受影响的对象，区分容器在运行和服务数据已同步这两件事。这里只保留近 5 分钟日志的末尾，定位先后顺序或确认同步状态需要另查完整日志。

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

按提交时间、作者和主题整理变更，再与已知告警和调用失败的时间比较。提交时间不等于上线时间，候选变更是否已经影响集群，还要查部署生效记录。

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

- CoreDNS 副本不够或自身故障（不成立）：截取的 CoreDNS 日志显示向 API Server 列举数据失败，说明先要核查它的数据依赖，单凭 SERVFAIL 还不足以决定扩容 DNS。副本资源和完整日志没有展示，自身故障也不能完全排除。若 API 访问已恢复而解析仍失败，再继续查 CoreDNS。
- 13:12 的 checkout 发布带进了缺陷（不成立）：checkout 的提交在 13:12，业务报错从 15:08 开始，其他命名空间也受影响，因此这次单服务发布不是当前最有力的解释。但 000 只表示没有拿到 HTTP 状态码，没有 5xx 也排除不了应用或发布问题。还需核对实际部署时刻、请求阶段和对应日志。
- etcd 变慢拖垮了 API Server（不成立）：当前查询里 etcd 请求的 p99 约为 34 ms，全集群 Pod LIST 为每秒 20.8 次，相比给定基线约高 70 倍，优先支持核查请求负载。这里的倍数属于聚合指标，不能直接归到一个客户端。一次存储延迟读数也排除不了早先或局部的存储问题，还要比较同期历史。
- 新上线的客户端压垮了 API Server（成立）：Pod LIST 速率明显高于给定基线，匹配到的审计条目大多带 node-telemetry 的 userAgent，配置仓库也有启用它的提交。本案将这个客户端的高开销读取设为故障源。实际确认前，仍要核对审计区间、请求身份、读取范围与部署生效时间，429 本身不能证明某个 APF 队列已满。

### 处置说明

- 用应急身份删掉遥测 DaemonSet（有效）：先冻结配置同步，再移除本案设定的负载来源，避免 DaemonSet 被重新下发。本案假设 breakglass 身份已有可用的应急访问配置，context 的名字不会自动带来豁免或独立队列，实际要预先核对 FlowSchema、优先级配置与访问能力。入口仍不可达时，可参照原复盘评估 API 入口限流或扩容，再复查 API 指标、DNS 和业务请求，最后完成配置仓库回滚并恢复同步。
- 滚动重启 CoreDNS（不采用）：日志提示 CoreDNS 获取服务数据受阻，先重启它没有消除这项依赖。新副本可能再次无法同步，还可能替换掉已有可用记录的副本，重启命令本身也依赖 API Server。确认 API 访问正常而问题留在 CoreDNS 自身后，再评估重启。
- 扩容 API Server 实例（不采用）：扩容可能给控制面争取余量，原复盘也把它作为并行恢复措施。但本案设定的高开销客户端仍在持续发起请求，新实例还需要完成初始化，不能保证只扩容就结束故障。是否有效要看扩容后的请求负载、拒绝和延迟。
- 把 checkout 回滚到上一版（不采用）：目前的跨命名空间症状、API 请求负载和 DNS 日志，使单独回滚 checkout 缺少足够依据。回滚操作也可能被拥塞的 API 入口拒绝或拖延。若部署时间与受影响请求能够对应，且应用证据支持版本回归，再评估回滚。

### 证据解释

**在调试容器里连发 20 次请求**：逐个数 HTTP 状态码，分开记录成功响应、5xx 和 000 的占比。5xx 表示收到了服务端错误响应，仍需查日志才能区分是应用还是中间代理返回的。000 是 curl 没拿到 HTTP 状态码的记号，单靠它分不清解析、连接或等待响应的失败，需另查退出码和分段耗时。

**用 kubectl 读节点列表**：遇到 TooManyRequests，先记下请求的资源和发生时间，这是服务端拒绝请求的线索。仅凭这条错误，不能断定 APF（API 请求的优先级与公平性控制）的某个队列已满，也不知道其他身份的请求分到了哪里，需另查响应头中的分类信息和对应的 APF 指标。若返回节点表，STATUS 只反映所列节点的状态，这一次查询成功也不能代表 API 已持续恢复。

**在集群外的监控查 API 请求与存储延迟**：三段输出按命令顺序读取：LIST 速率按 verb、resource、scope 分组，429 是每秒速率，etcd 请求的 p99 以秒计。对照 @ 后的采样时刻和相同窗口的历史基线，分别比较请求量与存储延迟。这里没有按客户端或 APF 优先级分组，也没有 API 总延迟，来源和瓶颈还要另查。

**按客户端统计审计日志里的 Pod LIST**：左边是匹配条数，右边是客户端自报的 userAgent。先核对文件覆盖时段、请求范围和审计阶段去重口径，再把条数除以覆盖秒数，与同一时段的监控比较。命令用字符串 &gt; 比较时间下界，等于下界字符串的记录不计入。userAgent 还需和调用身份等记录核对。

**对集群 DNS 连查同一个服务名**：逐次记录 status，NOERROR 表示 DNS 处理未报告错误，是否包含所需地址还要另看答案。SERVFAIL 表示这次解析未能完成，单看返回码分不清是哪一个副本或哪一段依赖出了问题。要和业务请求关联，需把名称、客户端和时间对上，不能把另一轮查询的结果直接算到某次 000 上。

**在 CoreDNS 节点上看容器和日志**：用容器表中的 CREATED、ATTEMPT 和 POD 确认日志属于哪个副本、哪次运行，再读错误里的插件名、资源类型和 API 响应。若出现同步或 LIST、watch 失败，记录受影响的对象，区分容器在运行和服务数据已同步这两件事。这里只保留近 5 分钟日志的末尾，定位先后顺序或确认同步状态需要另查完整日志。

**翻配置仓库当天的提交**：按提交时间、作者和主题整理变更，再与已知告警和调用失败的时间比较。提交时间不等于上线时间，候选变更是否已经影响集群，还要查部署生效记录。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：本案将 14:49 启用的节点遥测 DaemonSet 设为负载来源：约 1,200 个节点每分钟各读取一次全集群 Pod，API Server 因高开销请求而过载。CoreDNS 冷启动副本无法完成服务数据同步，是演练用来解释 DNS 失败的机制。探针展示了请求负载、拒绝、同步失败和业务错误，但没有逐次关联到每一条失败请求。

**机制**：读取开销要同时考虑频率和返回对象量。本案给定约 1,200 个节点、每节点每分钟 1 次、全集群约 36,000 个 Pod，重复读取会带来很大的处理量。实际成本还取决于读取范围、缓存、分页和版本。APF 可以让过量请求排队，也可以直接拒绝，收到 429 并不能区分走了哪一种路径，更不能说明不同客户端共用一个队列。

监控中，全集群 Pod LIST 为每秒 20.8 次，给定基线约每秒 0.3 次，429 约每秒 37 次，etcd 请求 p99 约 34 ms。这组数据支持先查请求负载，但还不足以排除整个时段的存储异常。审计命令匹配到 6,114 条带 node-telemetry 名称的记录。命令本身只筛起点，不限定结束时间、集群范围，也不按 auditID 合并阶段。本案另给定两份教学日志的截止时刻、预先筛选范围和每请求一条的去重假设，具体口径见来源。不能只把 6,114 除以 300 秒就与全集群 LIST 速率等同。真实采集需核对同一时间窗、请求范围和重复阶段，再查认证身份与来源地址；userAgent 只用于缩小核查范围。

14:49 的提交、15:01 的延迟告警和 15:08 的调用失败构成候选时间线，提交何时生效仍需部署记录。本案另给定这个 CoreDNS 副本于 15:06 重建。日志里的未同步告警和 Service、EndpointSlice 列举失败，与冷启动副本尚未拿到服务数据的机制相符。kubernetes 插件未同步时可能对未同步记录返回 SERVFAIL，但这不代表所有 DNS 副本都会失效。

业务 20 次请求中有 10 次打印 000，独立的 DNS 查询有两次 SERVFAIL。000 没有标明失败阶段，DNS 查询也不是这些请求的逐次记录，因此不能把所有 000 都归到解析。5xx 若出现，只能证明收到了服务端错误响应，返回方还可能是中间代理。需要同一客户端、同一请求时段的分段耗时、退出码和日志，才能继续缩小范围。

复验中，Pod LIST 回到每秒 0.3 次，429 查询为 0，etcd p99 为 19 ms。四次 DNS 查询都是 NOERROR，业务 20 次均返回 200，说明这些复验样本改善。CoreDNS 表里 ATTEMPT 未变，截取范围内没有日志行，不能单凭这两项确认已同步或持续无错误。配置仓库出现回滚提交，是否已在集群生效还需部署回执。

**预防**：节点级组件上线前，按节点数、读取频率与对象量估算 API 负载，优先使用 watch、本地缓存和合适的过滤范围。分阶段发布时同时观察请求速率、延迟与拒绝。应急身份和 APF 分类要预先配置并演练，核对实际匹配的 FlowSchema 和优先级，不能靠 context 名称假定有恢复通道。

**边界与反例**：原复盘没有披露具体 API 操作、DNS 组件、APF 分类和缓存位置。高频 Pod LIST、CoreDNS 冷启动与应急身份配置均是本案的教学设定。若要核实现场原因，先补齐同窗口的审计、部署记录和客户端请求证据。存储延迟升高、只有个别名称失败或 API 正常而解析持续失败时，应分别沿对应证据继续查。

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

三段输出按命令顺序读取：LIST 速率按 verb、resource、scope 分组，429 是每秒速率，etcd 请求的 p99 以秒计。对照 @ 后的采样时刻和相同窗口的历史基线，分别比较请求量与存储延迟。这里没有按客户端或 APF 优先级分组，也没有 API 总延迟，来源和瓶颈还要另查。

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

逐次记录 status，NOERROR 表示 DNS 处理未报告错误，是否包含所需地址还要另看答案。SERVFAIL 表示这次解析未能完成，单看返回码分不清是哪一个副本或哪一段依赖出了问题。要和业务请求关联，需把名称、客户端和时间对上，不能把另一轮查询的结果直接算到某次 000 上。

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

逐个数 HTTP 状态码，分开记录成功响应、5xx 和 000 的占比。5xx 表示收到了服务端错误响应，仍需查日志才能区分是应用还是中间代理返回的。000 是 curl 没拿到 HTTP 状态码的记号，单靠它分不清解析、连接或等待响应的失败，需另查退出码和分段耗时。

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

遇到 TooManyRequests，先记下请求的资源和发生时间，这是服务端拒绝请求的线索。仅凭这条错误，不能断定 APF（API 请求的优先级与公平性控制）的某个队列已满，也不知道其他身份的请求分到了哪里，需另查响应头中的分类信息和对应的 APF 指标。若返回节点表，STATUS 只反映所列节点的状态，这一次查询成功也不能代表 API 已持续恢复。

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

左边是匹配条数，右边是客户端自报的 userAgent。先核对文件覆盖时段、请求范围和审计阶段去重口径，再把条数除以覆盖秒数，与同一时段的监控比较。命令用字符串 &gt; 比较时间下界，等于下界字符串的记录不计入。userAgent 还需和调用身份等记录核对。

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

用容器表中的 CREATED、ATTEMPT 和 POD 确认日志属于哪个副本、哪次运行，再读错误里的插件名、资源类型和 API 响应。若出现同步或 LIST、watch 失败，记录受影响的对象，区分容器在运行和服务数据已同步这两件事。这里只保留近 5 分钟日志的末尾，定位先后顺序或确认同步状态需要另查完整日志。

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

按提交时间、作者和主题整理变更，再与已知告警和调用失败的时间比较。提交时间不等于上线时间，候选变更是否已经影响集群，还要查部署生效记录。

</details>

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

一个可丢弃的 Kubernetes 集群（kind 即可），以及有集群管理员权限的 kubectl。开始前用 kubectl config current-context 确认目标。全部命令都是只读的，不制造请求压力，也不循环执行 LIST。这个实验只搭好观察入口，不复现过载。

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

- [WATCH 断了，旧版本还能接着用吗？](etcd-watch.md)
- [查一次 DNS，先从 resolv.conf 看起](dns-path.md)
- [维护前，逐项查版本、健康和预算](cluster-ops.md)
- [偶尔有请求正好多等 5 秒](dns-delay.md)

</details>

上一篇：[管理界面的状态，去下游再核对](management-plane.md) · 下一篇：[清晨一批节点接连失联，新补的节点却没事](missing-rule.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
