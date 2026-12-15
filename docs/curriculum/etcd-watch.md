<a id="etcd-与-watch"></a>

# WATCH 断了，旧版本还能接着用吗？

从 ConfigMap 写入前后的 resourceVersion 读数入手，对照不同起点的 WATCH。再看客户端怎样跟上后续变更，以及历史压缩、存储配额和多数派各自影响什么。

## 本课问题

控制器断开一段时间后，还能从上次保存的位置继续接收变更吗？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/etcd-watch) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读对象的-resourceversion"></a>

## 步骤 1：改一次 ConfigMap，读两次版本

观察同一个对象写入前后的 resourceVersion，先确认读数怎样变化，再讨论客户端可以拿它做哪些判断。

### 操作

```bash
kubectl create namespace atlas-watch
kubectl -n atlas-watch create configmap demo --from-literal=k=v
kubectl -n atlas-watch get configmap demo -o jsonpath='{.metadata.resourceVersion}'
kubectl -n atlas-watch patch configmap demo -p '{"data":{"k":"v2"}}'
kubectl -n atlas-watch get configmap demo -o jsonpath='{.metadata.resourceVersion}'
```

<details>
<summary>看输出与解释</summary>

```text
12345
12389
（教学推演样例，数值为示意；客户端应把 resourceVersion 当作不透明串）
```

样例中两次读取分别是 12345 和 12389，中间执行了一次 patch。它们表明对象版本变化，不表示这个对象被修改了 44 次，也不表示两次写入相隔多久。数值为教学推演。

配套实测环境是 v1.34.10，本课以 v1.34 的客户端约定为基线：resourceVersion 是不透明字符串，应原样传回，只比较是否相等，不假设它能转成数字或排序。

v1.35 起，合规要求允许同 API 组、同资源类型的 resourceVersion 按单调递增整数排序，跨命名空间也可比较。这个范围不包括 Pod 与 EndpointSlice 等不同类型，更不能把版本当时间戳。底层存储修订如何实现，与客户端在具体版本下能依赖什么，是两件事。

</details>

<a id="步骤-2用过旧的-resourceversion-发起-watch"></a>

## 步骤 2：从一个较早的版本发起 WATCH

把请求起点换成较早的 resourceVersion，观察服务端响应。这里用 resourceVersion=1 演示，是否仍可用要由实际响应确认。

### 先预测

已确认请求的 resourceVersion 早已被压缩，服务端无法提供这段历史。用它发起 WATCH，会得到什么？

1. 返回当前全部对象，等同于全量 LIST
2. 保持连接挂起，等下一条新事件
3. 返回 410 Gone，需要重新 LIST
4. 返回 403，禁止访问这个旧版本

### 操作

```bash
kubectl get --raw '/api/v1/namespaces/atlas-watch/pods?resourceVersion=1&watch=true' --request-timeout=5s
```

<details>
<summary>看输出与解释</summary>

```text
Error from server (Gone): too old resource version: 1 (current revision is much newer)
（教学推演样例，HTTP 状态为 410）
```

教学输出里的 too old resource version 和 410 Gone 表示：服务端已无法从请求版本继续提供所需历史。常见原因是历史被压缩，或 watch 缓存已无法覆盖，不能把它解释为权限不足或目标对象被删除。新建集群中的版本 1 未必已经过期，不应只凭这个数字预判结果。

确认是 410 后，客户端需丢弃无法续接的本地状态，重新 LIST 得到对象集合及集合的 resourceVersion，再从这个新版本 WATCH。不能给旧版本加一、套用别的资源的版本，或把同一个旧值原样重试到成功。重新列举能建立当前状态，不能补回已不再保留的全部中间事件。这里的错误响应为教学推演。

答案：第 3 项。

所需历史已不可用，API Server 返回 410 Gone，不会把 WATCH 自动换成全量 LIST。标准恢复方式是清除不能续接的本地状态，重新 LIST，取集合的新 resourceVersion，再建立 WATCH。

如果只是连接断开，而已保存的版本仍有效，可以从它重连；若有效版本暂时没有新事件，连接可能等待。确认 410 后继续使用原版本，只会重复失败。403 则属于授权等拒绝，需要结合 forbidden 文本定位。大量客户端同时重新 LIST，或毫无退避地反复重试，会增加控制面负载，见 api-storm 演练。

</details>

<a id="步骤-3从当前版本-watch-并观察事件"></a>

## 步骤 3：从刚读到的版本观察一次更新

保持对象和集群条件不变，用当前有效版本 WATCH，再 patch 同一个 ConfigMap，对照上一条过期版本请求。

### 操作

```bash
RV=$(kubectl -n atlas-watch get configmap demo -o jsonpath='{.metadata.resourceVersion}')
kubectl get --raw "/api/v1/namespaces/atlas-watch/configmaps?resourceVersion=$RV&watch=true" --request-timeout=8s &
kubectl -n atlas-watch patch configmap demo -p '{"data":{"k":"v3"}}'
wait
```

<details>
<summary>看输出与解释</summary>

```text
{"type":"MODIFIED","object":{"kind":"ConfigMap","metadata":{"name":"demo","resourceVersion":"12420"},"data":{"k":"v3"}}}
（教学推演样例）
```

这一行是 type=MODIFIED 的事件，data.k 已成为 v3，对象携带新的 resourceVersion。命令先读取 ConfigMap 的版本，再启动 WATCH 和 patch，读取点之后的变更可通过有效历史续接，不要求 patch 一定晚于连接建立。输出为教学推演。

正常 WATCH 可返回 ADDED、MODIFIED、DELETED 等对象事件。informer 将增量应用到本地缓存，控制器再读缓存调谐，减少反复全量 LIST 的需要。完整建立集合缓存时，应使用 LIST 响应中集合的 resourceVersion，不能用某个对象的版本代替所有集合读取语义。

</details>

<a id="步骤-4只读核对压缩与配额状态"></a>

## 步骤 4：把历史过期与存储配额分开查

410 指向所需历史不可用，写入被拒还可能涉及存储配额。先用只读状态与告警检查区分这两类现象。

### 操作

```bash
kubectl get --raw '/readyz?verbose'
# 仅在获准登录 etcd 节点时执行（只读）：
# etcdctl endpoint status --write-out=table
# etcdctl alarm list
```

<details>
<summary>看输出与解释</summary>

```text
readyz check passed
（教学推演样例）
etcd endpoint: DB SIZE 约数十 MiB，RAFT TERM 一致，无 alarm
（教学推演样例，数值以实际集群为准）
```

readyz check passed 只能说明这次就绪检查通过。后面的 DB SIZE、RAFT TERM 和 alarm 是另列的节点侧教学样例，不是 readyz 会返回的字段，需要在获准访问 etcd 节点后分别核对。

kube-apiserver 的 --etcd-compaction-interval 默认是 5m0s，每 5 分钟发起一次历史压缩。压缩丢弃旧修订，保留最新数据，不等于立即缩小磁盘上的数据库文件。etcd 的 --quota-backend-bytes 默认配额为 2 GiB，官方对常规环境建议不超过 8 GiB。

配额耗尽可触发 NOSPACE，限制写入并要求维护处理。它与历史版本过期不同。本课只读核对，不执行压缩、defrag 或告警解除，具体状态以实际集群为准。

</details>

<a id="步骤-5分清法定多数与备份恢复的边界"></a>

## 步骤 5：分别读 API 就绪、成员状态与备份时点

本步的 readyz 只检查所访问 API Server 的就绪，成员数量与健康是独立的 etcd 教学样例。备份材料又回答能恢复到哪里，三个问题应分别核对。

### 操作

```bash
# 只读核对成员与健康（获授权时）：
# etcdctl member list --write-out=table
# etcdctl endpoint health
kubectl get --raw '/readyz?verbose'
```

<details>
<summary>看输出与解释</summary>

```text
members: 3, healthy: 3（教学推演样例）
```

readyz 的结果来自所访问的 API Server。members: 3, healthy: 3 则是独立成员样例，需要用获准的 etcd 成员与健康查询核对，不能从 readyz 推出所有成员的状态。

写入需要超过 n/2 的成员同意。3 成员可容忍 1 个失效，5 成员可容忍 2 个，同等容错下奇数成员更节省资源。多数派丢失会影响 API 写入，已绑定节点上的 kubelet 仍可能按本地期望运行容器，业务请求需另行检查。

快照（snapshot）、预写日志（WAL）与恢复方法决定备份能恢复到的状态，应核对实际保存内容和时间。恢复涉及停成员、重建数据目录与健康校验，需要获授权的维护窗口。本实验没有执行恢复，API 就绪和成员健康均不能替代备份可恢复性验证。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="listwatchwatch-缓存与-410-的完整时序"></a>

### 从哪一个版本续接，什么时候必须重新 LIST

完整的 LIST/WATCH 过程从集合开始：先 LIST 获取对象集合和响应中的 resourceVersion X，再从 X 建立 WATCH，把后续事件应用到本地缓存。X 表示这次集合读取的续接位置，不是对象数、对象自己的修改次数或时间。客户端应原样传回服务端，不能自行计算一个看似更新的值。

v1.34 要求把 resourceVersion 作为不透明字符串，只允许相等比较，不依赖数字或排序。v1.35 起，Certified Kubernetes 合规要求同 API 组、同资源类型的版本可按单调递增整数排序，跨命名空间可比。Pod 与 EndpointSlice 等不同类型仍不能互比，版本也始终不是时间戳。配套实验环境为 v1.34.10，读取该组记录时沿用不透明字符串的约定。

普通断线与 410 的选择不同。断线时，若最后保存的版本仍在服务端可用，可以用它重连。若返回 410 Gone，说明请求的历史位置已无法续接，标准客户端处理是清缓存、重新 LIST、取新集合版本并重新 WATCH。重列后恢复的是当前状态，消失的中间历史不会重新出现，不能据此承诺每个事件恰好处理一次。

API Server 的 watch 缓存保留近期事件，为多数 WATCH 提供服务，减少 etcd 压力。历史已被 etcd 压缩，或缓存无法覆盖所需区间时，可能返回 410。kube-apiserver 默认每 5 分钟发起压缩（--etcd-compaction-interval），etcd 也可配置自动压缩。压缩去掉旧历史而保留最新数据，不能把它直接解释为最新对象丢失。

大量客户端同时收到 410 后全量重列，会形成 api-storm 演练里的列举风暴。应正确处理 410，并采用合理的重连退避。watch bookmark 可帮助客户端推进已知版本位置，分页 LIST（limit/continue）可控制单次响应规模，但它们都不能找回已经压缩的历史。反复请求固定旧版本、把 410 当 RBAC 问题、跨资源比较版本来推断因果，都回答不了历史是否仍可续接。

<a id="etcd-压缩配额法定多数与恢复边界"></a>

### 读版本、查配额与恢复数据，分别解决什么问题

etcd 为写入维护全局递增修订，历史修订支撑 WATCH 与历史读取。压缩删除不再保留的历史版本，使相应空间可回收，但数据库文件的物理整理是另一件事。默认存储配额是 2 GiB（--quota-backend-bytes），常规环境建议不超过 8 GiB。超过配额可能触发 NOSPACE，写入受限，需要管理员结合空间、告警和维护方案处理。defrag 会短暂阻塞成员，不能看到数据库大就直接执行。

Raft 写入提交依赖多数派，也就是超过 n/2 的成员。3 成员容忍 1 个失效，多数派丢失时写入不能正常提交。读取是否还能完成、是否允许陈旧数据，则取决于读取方式，不能笼统地认为所有读取仍然健康。

snapshot save 保存某个时间点的快照，restore 用快照重建成员数据目录。WAL、快照覆盖范围与可恢复位置都要按实际保留材料核对，只有材料和恢复方法支持的状态才可作为恢复目标。正式恢复需要停成员、逐成员处理并校验集群健康，是集群级变更。

本课排查只读 endpoint status、alarm list、member list 等信息。已绑定 Pod 的 kubelet 仍可能依据本地期望运行，节点租约与 NodeReady 会在 grace period 后发生变化，见 node-pressure 课。控制面的读写状态与业务请求结果应分别记录。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- 控制器 informer
- API Server
- watch 缓存
- etcd
- 备份与恢复

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

控制器日志里 410 Gone 和全量重新列举同时增多，API Server 负载也上来了。先查什么，最能区分触发条件？

1. 查请求的过期版本与历史压缩频率
2. 重启 etcd 成员，释放内存和连接
3. 删除控制器 Pod，重新选主并全量列举
4. 增加 etcd 配额，然后解除 NOSPACE 告警

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

先确认请求用了哪个 resourceVersion、为何没能及时续接，再查客户端处理 410 的方式、重连退避与 --etcd-compaction-interval。重新 LIST 本身是收到 410 后的正常恢复动作，重列很多不能单独证明客户端实现有错，还要核对断线、消费延迟与历史保留窗口。

重启 etcd 不会让已压缩的历史回来，也不会改变客户端重试逻辑。删除控制器可能再触发一次全量列举，只有证据指向控制器卡住时才另作判断。增加配额针对的是 NOSPACE 与写入限制，需先有 alarm list 等证据，不能用它解释所有 410。成员异常、配额处理或恢复都应进入对应维护流程。

</details>

## 独立复现与预检

在可丢弃测试集群中执行，kubectl 需获准创建临时 Namespace atlas-watch 和 ConfigMap。先核对 Namespace 归属。etcd 节点侧检查为可选项，需要单独授权且全程只读，默认实验不接触 etcd 进程。同名 Namespace 不属于本课、raw 请求返回非预期状态，或 8 秒内没有事件时停止，核对归属后清理。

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

预期与验证：patch 后再读取，同一 ConfigMap 的 resourceVersion 应发生变化。v1.34 客户端只比较是否相等，不据此计算增量。若请求版本确已过期，WATCH 应返回 410 Gone，版本 1 是否过期取决于实际历史保留。有效版本的 WATCH 应收到 MODIFIED，readyz 应通过。实验只创建本课 ConfigMap，不执行压缩、defrag、告警解除或恢复。


## 清理

确认 atlas-watch 仅为本课所用后，执行 kubectl delete namespace atlas-watch --wait=true，再执行 kubectl get namespace atlas-watch --ignore-not-found，确认没有输出。只删除本课 Namespace，不触碰 etcd 数据目录和成员配置。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：修订号、WATCH 事件和 etcd 状态输出均为教学推演，未在真实集群执行。410、压缩间隔默认值、配额默认值与建议上限、法定多数的依据见所列官方文档与参数参考。

客户端语义以配套实测环境 v1.34.10 对应的 v1.34 文档为基线：resourceVersion 是不透明串，只比较相等。v1.35+ 的同组同资源排序合规要求另行说明，跨类型比较与时间解释均不允许。配套现场实验没有覆盖 etcd 层，本课 lab 也未验证备份恢复与 defrag。恢复仅说明操作边界，不提供执行命令，更不能由快照与 WAL 的名称推断任意时间点恢复能力。

内容修订：1。

- [Kubernetes v1.34 文档：API 概念（resourceVersion 不透明语义）](<https://v1-34.docs.kubernetes.io/docs/reference/using-api/api-concepts/>)
- [Kubernetes 文档：API 概念（resourceVersion 与 410 Gone，含 1.35+ 排序要求）](<https://kubernetes.io/docs/reference/using-api/api-concepts/>)
- [Kubernetes 文档：Kubernetes API](<https://kubernetes.io/docs/concepts/overview/kubernetes-api/>)
- [etcd v3.5 文档：API 与 WATCH（压缩修订）](<https://etcd.io/docs/v3.5/learning/api/>)
- [etcd v3.5 文档：系统限制（存储配额）](<https://etcd.io/docs/v3.5/dev-guide/limit/>)
- [etcd v3.5 文档：FAQ（法定多数）](<https://etcd.io/docs/v3.5/faq/>)
- [etcd v3.5 文档：灾难恢复](<https://etcd.io/docs/v3.5/op-guide/recovery/>)
- [Kubernetes 文档：为 Kubernetes 配置 etcd](<https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/>)
- [Kubernetes 参数参考：kube-apiserver（etcd-compaction-interval）](<https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/>)

</details>

## 关联课程与演练

- [多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)
- [ReplicaSet 怎样处理副本变化](controllers.md)
- [apply 成功后，Pod 还在等谁？](pod-journey.md)
- [维护前，逐项查版本、健康和预算](cluster-ops.md)
- [换个身份创建 Pod](api-admission.md)

上一篇：[换个身份创建 Pod](api-admission.md) · 下一篇：[ReplicaSet 怎样处理副本变化](controllers.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
