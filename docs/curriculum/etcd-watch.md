<a id="etcd-与-watch"></a>

# 断线回来，拿旧的 resourceVersion 还接得上吗？

改一次 ConfigMap 看版本怎么变，再分别拿过期的和刚读到的版本去 WATCH。最后把历史压缩、存储配额和多数派分开看，各管哪一段。

## 本课问题

控制器重连时报 410 Gone，接着一窝蜂重新 LIST，API Server 负载跟着上来。这个版本号到底是什么，什么时候会失效？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/etcd-watch) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读对象的-resourceversion"></a>

## 步骤 1：改一次 ConfigMap，前后各读一次版本

建一个 ConfigMap，patch 一下，前后各读一次 resourceVersion，看它怎么变。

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

两次读到 12345 和 12389，中间只做了一次 patch。差了 44，不代表这个对象被改了 44 次，也说明不了两次写入隔了多久，它只告诉你对象变了。

客户端怎么用它，以 v1.34 为准，配套实测环境是 v1.34.10。把它当成一个看不懂的字符串，原样传回去，只比相不相等，别转数字，也别排序。

</details>

<details>
<summary>补充说明</summary>

这组数值是教学推演。v1.35 起，合规要求允许同 API 组、同资源类型的 resourceVersion 按单调递增整数排序，跨命名空间也能比。Pod 和 EndpointSlice 这种不同类型之间仍然不能比，它也从来不是时间戳。底层存储怎么实现修订号，和客户端在某个版本下能依赖什么，是两码事。

</details>

<a id="步骤-2用过旧的-resourceversion-发起-watch"></a>

## 步骤 2：拿一个很早的版本去 WATCH

把起点换成 resourceVersion=1 试试。它在你的集群里过没过期，看服务端怎么回。

### 先预测

这个 resourceVersion 早就被压缩掉了，服务端给不出那段历史。拿它发起 WATCH，会怎样？

1. 返回当前全部对象，相当于一次全量 LIST
2. 连接一直挂着，等下一条新事件
3. 返回 410 Gone，需要重新 LIST
4. 返回 403，不让访问这个旧版本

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

服务端回了 410 Gone，too old resource version。意思是从这个版本往后的历史它已经给不出来了，通常是被压缩掉了，或者 watch 缓存覆盖不到那么早。这跟权限、跟对象被删都没关系。

收到 410，客户端该做的是扔掉接不上的本地状态，重新 LIST，拿集合的新 resourceVersion，再从那儿 WATCH。给旧版本加一、借别的资源的版本、拿同一个旧值一直重试，都接不上。重新 LIST 能把当前状态拿全，中间已经丢掉的事件补不回来。

答案：第 3 项。

历史没了，API Server 就回 410 Gone，它不会自作主张替你换成全量 LIST。客户端清掉接不上的本地状态，重新 LIST 取集合的新版本，再开 WATCH。

挂着等的情况确实存在。只是断了线、手里的版本还有效，而之后恰好没有新事件，连接就会一直等，所以容易和这里混起来。403 是授权拒绝，看 forbidden 文本就分得清。收到 410 还拿原版本重试，只会一直失败；大量客户端同时重列又不退避，会加重控制面负载，见 api-storm 演练。

</details>

<details>
<summary>补充说明</summary>

错误响应是教学推演，HTTP 状态 410。新建的集群里，版本 1 未必已经过期，别光凭这个数字猜结果。

</details>

<a id="步骤-3从当前版本-watch-并观察事件"></a>

## 步骤 3：从刚读到的版本接着看，一改就有事件

条件不变，先读当前版本，拿它开 WATCH，再 patch 同一个 ConfigMap，和上一步的过期请求比一比。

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

收到一条 MODIFIED，data.k 已经是 v3，对象带着新的 resourceVersion。命令先读版本，再开 WATCH 和 patch。读取点之后的变化都能从有效历史里接上，所以 patch 赶在连接建立之前也不要紧。

informer 靠的就是这个。它把 ADDED、MODIFIED、DELETED 这些增量应用到本地缓存，控制器读缓存做调谐，不用一遍遍全量 LIST。

</details>

<details>
<summary>补充说明</summary>

输出是教学推演。要把一整个集合建成缓存，用 LIST 响应里集合的 resourceVersion，别拿某个对象的版本顶替。

</details>

<a id="步骤-4只读核对压缩与配额状态"></a>

## 步骤 4：410 和写不进去，查的不是一个地方

410 说的是历史接不上，写入被拒还可能是存储配额满了。用只读的状态和告警把两件事分开。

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

readyz 通过，只说明这次就绪检查过了。DB SIZE、RAFT TERM 和 alarm 是在 etcd 节点上另外查的，readyz 不会返回这些。

kube-apiserver 的 --etcd-compaction-interval 默认 5m0s，每 5 分钟发起一次压缩，丢掉旧修订，留下最新数据。压缩完，磁盘上的数据库文件不会马上变小。

另一头是配额。etcd 的 --quota-backend-bytes 默认 2 GiB，官方建议常规环境不超过 8 GiB。用满了会触发 NOSPACE，写入受限，得有人去维护。它和历史过期是两回事。

</details>

<details>
<summary>补充说明</summary>

节点侧输出是教学推演，数值以实际集群为准，而且要获准登录 etcd 节点才能查。本课只读，不做压缩、defrag，也不解除告警。

</details>

<a id="步骤-5分清法定多数与备份恢复的边界"></a>

## 步骤 5：API 就绪、成员健康、备份，各是各的事

readyz 管的是你连上的那台 API Server。etcd 成员健不健康要另查，备份能恢复到哪儿又是第三个问题。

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

readyz 只代表你访问的那台 API Server。members: 3, healthy: 3 得用 etcd 的成员和健康查询单独看，从 readyz 看不出所有成员的状态。

写入要超过 n/2 的成员同意。3 个成员能坏 1 个，5 个能坏 2 个，同样的容错，奇数个更省。多数派没了，API 写不进去，可已经绑定到节点上的 Pod 还可能被 kubelet 按本地期望继续跑，业务受没受影响要另外看。

备份能恢复到哪儿，取决于快照（snapshot）、预写日志（WAL）和恢复方法，要看实际存了什么、是什么时候的。API 就绪和成员健康，都替代不了一次真正的恢复验证。

</details>

<details>
<summary>补充说明</summary>

成员样例是教学推演。恢复要停成员、重建数据目录、做健康校验，得在获授权的维护窗口里做。本实验没有执行恢复。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="listwatchwatch-缓存与-410-的完整时序"></a>

### 从哪个版本续接，什么时候只能重新 LIST

完整的 LIST/WATCH 从集合开始。先 LIST 拿到对象集合和响应里的 resourceVersion X，再从 X 开 WATCH，后续事件逐条应用到本地缓存。X 是这次集合读取的续接位置，既不是对象数，也不是某个对象的修改次数或时间。客户端原样传回就好，别自己算一个「更新一点」的值。

普通断线和 410 走的是两条路。断线时，手里最后的版本只要服务端还认，就用它重连。回了 410 Gone，说明那个位置已经接不上了，标准做法是清缓存、重新 LIST、取新的集合版本、重新 WATCH。重列之后拿回的是当前状态，中间丢掉的历史不会回来，所以也别承诺每个事件恰好处理一次。

大多数 WATCH 其实由 API Server 的 watch 缓存服务。它留着近期事件，替 etcd 挡掉不少压力。历史已经被 etcd 压缩，或者缓存盖不住所需区间，都可能回 410。kube-apiserver 默认每 5 分钟发起压缩（--etcd-compaction-interval），etcd 自己也可以配置自动压缩。压缩去掉的是旧历史，最新数据还在，看到 410 别以为最新对象丢了。

大量客户端同时收到 410、同时全量重列，就是 api-storm 演练里的列举风暴。410 要处理对，重连要有退避。watch bookmark 帮客户端把已知版本往前推，分页 LIST（limit/continue）控制单次响应的大小，但这两样都找不回已经压缩的历史。反复请求同一个旧版本、把 410 当成 RBAC 问题、跨资源比版本推因果，都回答不了「历史还能不能接上」。

<a id="etcd-压缩配额法定多数与恢复边界"></a>

### 版本、配额、备份，分别管什么

etcd 给每次写入分配一个全局递增的修订号，WATCH 和历史读取都靠这些修订。压缩删掉不再保留的历史版本，相应的空间可以回收，但数据库文件在物理上的整理是另一件事。默认配额 2 GiB（--quota-backend-bytes），常规环境建议不超过 8 GiB。超了可能触发 NOSPACE，写入受限，管理员要结合空间、告警和维护方案来处理。defrag 会让成员短暂卡住，别一看数据库大就直接跑。

Raft 提交写入要多数派，也就是超过 n/2 的成员。3 个成员能容忍坏 1 个，多数派一丢，写入就提交不了。读还能不能成功、能不能接受陈旧数据，要看用的是哪种读法，没法一概说读都没事。

snapshot save 存的是某个时间点的快照，restore 用快照重建成员的数据目录。WAL 和快照覆盖到哪、能恢复到哪个位置，都看手上实际留着的材料。材料和恢复方法支持到哪个状态，恢复目标就只能定在那儿。正式恢复要停成员、逐个处理、再校验集群健康，这是集群级变更。

本课排查只读 endpoint status、alarm list、member list 这些信息。已绑定的 Pod 还可能被 kubelet 按本地期望跑着，节点租约和 NodeReady 过了 grace period 才会变，见 node-pressure 课。控制面能不能读写、业务请求成不成功，分开记。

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

控制器日志里 410 Gone 和全量重新列举一起变多，API Server 负载也上来了。先查哪一项，最能分清是什么触发的？

1. 查请求的过期版本和历史压缩频率
2. 重启 etcd 成员，释放内存和连接
3. 删掉控制器 Pod，重新选主再全量列举
4. 加大 etcd 配额，再解除 NOSPACE 告警

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

先弄清请求带的是哪个 resourceVersion、为什么没及时接上，再看客户端怎么处理 410、重连有没有退避、--etcd-compaction-interval 设的多少。收到 410 后重新 LIST 本来就是正常恢复，重列多了不等于客户端写错了，还得看断线、消费延迟和历史保留窗口。

重启 etcd 是很多人的第一反应，可已经压缩的历史不会因此回来，客户端的重试逻辑也不会变。删控制器 Pod 多半会再触发一轮全量列举，除非有证据表明控制器卡住了。加配额对付的是 NOSPACE 和写入受限，得先在 alarm list 里看到告警才有理由动，也解释不了所有的 410。成员异常、配额处理和恢复，各走各的维护流程。

</details>

## 独立复现与预检

在可以随便丢的测试集群里做，kubectl 要有权限建临时 Namespace atlas-watch 和 ConfigMap。动手前先看看这个 Namespace 是不是已经有人在用。etcd 节点那几条是可选的，要单独授权，全程只读，默认实验不碰 etcd 进程。碰到这几种情况就先停下：同名 Namespace 不归本课，raw 请求回了意料之外的状态，或者 8 秒内没等到事件。弄清归属以后再清理。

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

预期与验证：patch 之后再读，同一个 ConfigMap 的 resourceVersion 会变；v1.34 客户端只看它变没变，不拿它算差值。请求的版本要是真过期了，WATCH 回 410 Gone，至于版本 1 过没过期，看集群实际留了多少历史。用有效版本 WATCH 能收到 MODIFIED，readyz 通过。实验只建本课的 ConfigMap，不做压缩、defrag、告警解除或恢复。


## 清理

atlas-watch 只给本课用的话，执行 kubectl delete namespace atlas-watch --wait=true，再用 kubectl get namespace atlas-watch --ignore-not-found 看一眼，没有输出就清干净了。只删本课的 Namespace，etcd 的数据目录和成员配置都不碰。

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
- [删掉一个 Pod，怎么又冒出来一个？](controllers.md)
- [apply 成功后，Pod 还在等谁？](pod-journey.md)
- [动手维护之前，哪些读数让你停下来？](cluster-ops.md)
- [两次都是 Forbidden，拦下请求的是同一层吗？](api-admission.md)

上一篇：[两次都是 Forbidden，拦下请求的是同一层吗？](api-admission.md) · 下一篇：[删掉一个 Pod，怎么又冒出来一个？](controllers.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
