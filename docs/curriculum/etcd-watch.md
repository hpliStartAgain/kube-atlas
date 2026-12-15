# etcd 与 WATCH

理解 resourceVersion 的不透明客户端契约与它背后的存储修订机制，WATCH 从哪里开始、410 Gone 为什么触发重新列举，以及压缩、配额与法定多数各自的边界。

从 API 对象到请求成功 · 第 3 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/etcd-watch) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：控制器 informer
- 1：API Server
- 2：watch 缓存
- 3：etcd
- 4：备份与恢复

## 本课问题

控制器为什么突然重新列举全部对象，410 Gone 与 etcd 压缩是什么关系？

## 步骤 1：读对象的 resourceVersion

resourceVersion 是连接 API 对象与 etcd 修订号的钥匙，先确认它存在且随写入变化。

### 操作

```bash
kubectl create namespace atlas-watch
kubectl -n atlas-watch create configmap demo --from-literal=k=v
kubectl -n atlas-watch get configmap demo -o jsonpath='{.metadata.resourceVersion}'
kubectl -n atlas-watch patch configmap demo -p '{"data":{"k":"v2"}}'
kubectl -n atlas-watch get configmap demo -o jsonpath='{.metadata.resourceVersion}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
12345
12389
（教学推演样例，数值为示意；客户端应把 resourceVersion 当作不透明串）
```

每次成功写入后对象的 resourceVersion 会变化。客户端契约是把它当作不透明字符串原封传回服务端：v1.34 文档明确不得假设它是数字或可排序，只允许比较相等。实测环境为 v1.34.10，本课按 1.34 行为讲解。1.35 起合规要求规定同 API 组、同资源类型的 resourceVersion 可按单调递增整数排序，但跨资源类型（如 Pod 与 EndpointSlice）仍不可比，也不能当作时间戳。输出数值为教学推演。

</details>

## 步骤 2：用过旧的 resourceVersion 发起 WATCH

410 Gone 是理解 informer 重新列举的关键。用一个必然过期的修订号安全复现它。

### 先预测

用一个早已被压缩的 resourceVersion 发起 WATCH，先预测 API Server 的行为？

1. 返回当前全部对象，相当于一次全量 LIST
2. 挂起连接，持续等待新事件出现
3. 返回 410 Gone，需重新 LIST
4. 返回 403，拒绝过旧版本的访问请求

### 操作

```bash
kubectl get --raw '/api/v1/namespaces/atlas-watch/pods?resourceVersion=1&watch=true' --request-timeout=5s
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Error from server (Gone): too old resource version: 1 (current revision is much newer)
（教学推演样例，HTTP 状态为 410）
```

resourceVersion=1 对应的历史早已被压缩，API Server 返回 410 Gone。客户端的正确处理是清空本地缓存、重新 LIST 拿到新的 resourceVersion，再从该版本重新 WATCH。这不是权限错误，也不是对象被删除。输出为教学推演，状态码语义来自官方 API 概念文档。

答案：第 3 项。

历史修订被压缩后不可恢复，API Server 用 410 Gone 明确告知版本不可用；informer 的标准处理是清缓存、重新 LIST、从新 resourceVersion 重新 WATCH。如何区分其他选项：返回全部对象是不带 resourceVersion 的 LIST 语义，不是 WATCH 对过旧版本的回应；挂起等待发生在版本仍有效但暂无新事件时，用一个刚读到的 resourceVersion 做对照即可验证；403 是授权拒绝，错误文本为 forbidden，与版本无关。若客户端不处理 410 而是反复用旧版本重试，会形成重新列举风暴，这正是 api-storm 演练的机理。

</details>

## 步骤 3：从当前版本 WATCH 并观察事件

与过旧版本对照，确认有效版本的 WATCH 会持续推送增量事件。

### 操作

```bash
RV=$(kubectl -n atlas-watch get configmap demo -o jsonpath='{.metadata.resourceVersion}')
kubectl get --raw "/api/v1/namespaces/atlas-watch/configmaps?resourceVersion=$RV&watch=true" --request-timeout=8s &
kubectl -n atlas-watch patch configmap demo -p '{"data":{"k":"v3"}}'
wait
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
{"type":"MODIFIED","object":{"kind":"ConfigMap","metadata":{"name":"demo","resourceVersion":"12420"},"data":{"k":"v3"}}}
（教学推演样例）
```

从有效修订号开始的 WATCH 返回 ADDED/MODIFIED/DELETED 事件流，每个事件携带对象的新 resourceVersion。informer 把事件应用到本地缓存，控制器调谐读缓存而不反复 LIST，这是控制面能支撑大量对象的基础。输出为教学推演。

</details>

## 步骤 4：只读核对压缩与配额状态

410 的频率与压缩策略相关，写入失败可能与配额相关。两者都有只读检查入口。

### 操作

```bash
kubectl get --raw '/readyz?verbose'
# 仅在获准登录 etcd 节点时执行（只读）：
# etcdctl endpoint status --write-out=table
# etcdctl alarm list
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
readyz check passed
（教学推演样例）
etcd endpoint: DB SIZE 约数十 MiB，RAFT TERM 一致，无 alarm
（教学推演样例，数值以实际集群为准）
```

kube-apiserver 默认每 5 分钟向 etcd 发起压缩（--etcd-compaction-interval，默认 5m0s），压缩丢弃历史修订但保留最新数据；etcd 默认存储配额 2 GiB（--quota-backend-bytes），官方建议常规环境不超过 8 GiB。配额耗尽触发 NOSPACE 告警后集群进入只读维护，写入被拒绝。这些是只读核对项，本课不执行压缩、碎片整理或告警解除。输出为教学推演。

</details>

## 步骤 5：分清法定多数与备份恢复的边界

值班要知道什么时候该停手：多数派丢失与数据损坏是不同级别的故障，恢复不是排障的默认下一步。

### 操作

```bash
# 只读核对成员与健康（获授权时）：
# etcdctl member list --write-out=table
# etcdctl endpoint health
kubectl get --raw '/readyz?verbose'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
members: 3, healthy: 3（教学推演样例）
```

etcd 以多数派（n/2+1）提交写入，3 成员容忍 1 个失效，5 成员容忍 2 个；奇数成员在同等容错下更省资源。备份的边界是 snapshot：定期快照加 WAL 才能恢复到时间点；恢复需要停成员、用快照重建数据目录，是集群级高风险操作，必须在维护窗口按官方恢复文档执行，不属于本课实验。多数派丢失时 API 写入不可用，但已绑定节点的 kubelet 仍按本地缓存运行容器，控制面失联不等于业务立即中断。输出为教学推演。

</details>

## 原理深读

### LIST/WATCH、watch 缓存与 410 的完整时序

informer 的标准时序是：先 LIST 拿到一组对象与集合的 resourceVersion X，再从 X 发起 WATCH，把后续事件增量应用到本地缓存；resourceVersion 必须原封传回，不做解析或改写。

v1.34 的客户端契约是把它当不透明串，只允许相等比较，不得假设数字或可排序；1.35 起 Certified Kubernetes 合规要求同 API 组、同资源类型可按单调递增整数排序（跨命名空间可比），但 Pod 与 EndpointSlice 这类跨类型比较仍不允许，也不能当作时间。

API Server 的 watch 缓存保存近期事件，多数 WATCH 由缓存服务，减轻 etcd 压力；当请求的 resourceVersion 已被 etcd 压缩或缓存无法覆盖时，返回 410 Gone。客户端必须清缓存、重新 LIST、从新版本重新 WATCH，这是官方 API 概念文档规定的处理方式，1.34 与新版一致。

压缩由 kube-apiserver 周期性发起（--etcd-compaction-interval 默认 5 分钟），etcd 也可配置自动压缩；压缩只丢弃历史修订，不删除最新数据，因此『压缩导致数据丢失』是错误归因。大量客户端同时 410 并重新 LIST 会形成列举风暴，压垮 API Server 与 etcd，api-storm 演练重建的就是这个机理。

缓解手段包括客户端正确处理 410、使用 watch bookmark 减少重列成本、分页 LIST（limit/continue）以及合理的重连退避。反例：把 410 当权限问题去查 RBAC；用固定旧 resourceVersion 重试；把对象的 resourceVersion 当作对象自身的修改计数；拿 Pod 的 resourceVersion 与 EndpointSlice 的比先后来判断因果。

### etcd 压缩、配额、法定多数与恢复边界

etcd 把每次写入记为全局递增修订，历史修订供 WATCH 与一致性读使用；压缩释放历史占用的空间。存储配额默认 2 GiB（--quota-backend-bytes），官方建议常规环境上限 8 GiB；超过配额触发 NOSPACE 告警，集群拒绝写入进入维护状态，需要管理员在维护窗口解除告警并整理空间，碎片整理（defrag）会短暂阻塞成员，不是值班默认动作。

写入经 Raft 多数派（n/2+1）提交，3 成员容忍 1 失效；多数派丢失时写入不可用，读可能陈旧。备份恢复的边界要分清：snapshot save 生成时间点快照，配合 WAL 可恢复到任意时间点；restore 用快照重建成员数据目录，需要停成员、逐成员执行并校验集群健康，属于集群级变更。

值班排障只做只读核对（endpoint status、alarm list、member list），把恢复决策交给有授权与维护窗口的流程。控制面失联时，已绑定 Pod 的 kubelet 仍按本地期望运行容器，节点租约与 NodeReady 会在 grace period 后变化，这连接 node-pressure 课；业务是否受影响要单独验证，不能从 etcd 状态直接推断。

## 迁移练习

控制器日志出现大量 410 Gone 与全量重新列举，API Server 负载骤增。最有区分度的第一检查是什么？

1. 查过期 resourceVersion 与压缩频率
2. 重启 etcd 成员以释放内存与连接
3. 删除控制器 Pod 触发重新选主与全量列举
4. 调大 etcd 存储配额并解除 NOSPACE 告警

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

410 的直接原因是请求的修订号不可用，大量重列说明客户端没有正确处理 410 或压缩过于激进；先核对客户端重连逻辑与 --etcd-compaction-interval，才能区分是客户端缺陷还是服务端策略。其他选项何时再考虑：重启 etcd 是高风险动作且不改变客户端行为，只有成员自身异常（如延迟飙升、健康检查失败）时才在维护窗口考虑；删除控制器 Pod 会触发重新选主与新一轮全量 LIST，可能加重风暴，只有控制器本身卡死时才考虑；调大配额针对 NOSPACE 告警与写入拒绝，与 410 无直接关系，先查 alarm list 再决定。

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，允许创建临时 Namespace atlas-watch 及其中 ConfigMap。etcd 节点侧检查为可选且全程只读，需单独授权；默认实验不接触 etcd 进程。停止条件：Namespace 非本课所有、raw 请求返回非预期状态或 8 秒内无事件时停止并清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-watch
kubectl -n atlas-watch create configmap demo --from-literal=k=v
kubectl -n atlas-watch get configmap demo -o jsonpath='{.metadata.resourceVersion}'
kubectl get --raw '/api/v1/namespaces/atlas-watch/pods?resourceVersion=1&watch=true' --request-timeout=5s
RV=$(kubectl -n atlas-watch get configmap demo -o jsonpath='{.metadata.resourceVersion}')
kubectl get --raw "/api/v1/namespaces/atlas-watch/configmaps?resourceVersion=$RV&watch=true" --request-timeout=8s & kubectl -n atlas-watch patch configmap demo -p '{"data":{"k":"v3"}}' ; wait
kubectl get --raw '/readyz?verbose'
```

预期与验证：resourceVersion 随 patch 递增；过旧版本 WATCH 返回 410 Gone；当前版本 WATCH 收到 MODIFIED 事件；readyz 通过。全程只创建本课 ConfigMap，不执行压缩、defrag、告警解除或恢复。

## 清理

kubectl delete namespace atlas-watch --wait=true，再 kubectl get namespace atlas-watch --ignore-not-found 确认为空。只删除本课 Namespace；不触碰 etcd 数据目录与成员配置。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课命令输出（修订号、事件、etcd 状态）为教学推演样例，未在真实集群执行；410 语义、压缩间隔默认值、配额默认值与建议上限、法定多数公式均依据所引官方文档与参数参考。resourceVersion 语义优先按实测版本 v1.34.10 对应的 v1.34 文档讲解（不透明串、只比相等），1.35+ 的同组同资源排序合规要求单独标注，跨类型比较与时间解释始终不允许。配套现场实验未覆盖 etcd 层，相关观察以本课 lab 在读者自有隔离环境复现为准。恢复与 defrag 只说明边界，不提供执行命令。

- [Kubernetes v1.34 文档：API 概念（resourceVersion 不透明语义）](<https://v1-34.docs.kubernetes.io/docs/reference/using-api/api-concepts/>)
- [Kubernetes 文档：API 概念（resourceVersion 与 410 Gone，含 1.35+ 排序要求）](<https://kubernetes.io/docs/reference/using-api/api-concepts/>)
- [Kubernetes 文档：Kubernetes API](<https://kubernetes.io/docs/concepts/overview/kubernetes-api/>)
- [etcd v3.5 文档：API 与 WATCH（压缩修订）](<https://etcd.io/docs/v3.5/learning/api/>)
- [etcd v3.5 文档：系统限制（存储配额）](<https://etcd.io/docs/v3.5/dev-guide/limit/>)
- [etcd v3.5 文档：FAQ（法定多数）](<https://etcd.io/docs/v3.5/faq/>)
- [etcd v3.5 文档：灾难恢复](<https://etcd.io/docs/v3.5/op-guide/recovery/>)
- [Kubernetes 文档：为 Kubernetes 配置 etcd](<https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/>)
- [Kubernetes 参数参考：kube-apiserver（etcd-compaction-interval）](<https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/>)

## 关联课程与演练

- [api-storm](api-storm.md)
- [controllers](controllers.md)
- [pod-journey](pod-journey.md)
- [cluster-ops](cluster-ops.md)
- [api-admission](api-admission.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
