# 声明式 API 与对象

第五部分 从一台机器到一个集群

同样是把一份 YAML 交给集群，create、replace、apply 背后到底发了什么请求？两个人同时改一个对象为什么不会悄悄互相覆盖？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/declarative-api) · 约 17 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

前面三课里，我们每次改动集群都在敲 `kubectl apply -f ...`。你可能已经用得很顺手了，可如果有人追问一句：同样是提交一份文件，`create`、`replace` 和 `apply` 到底有什么本质区别？

想真正看透这件事，不能只看终端那句 `created` 或 `configured`。我们要把 kubectl 和 API Server 之间真正发出去的 HTTP 请求截下来看。

## 所有对象都是一棵路径树

在 API Server 眼里，集群里根本没有神秘的「Kubernetes 指令」，只有一棵规规矩矩的 REST 路径树。所有的增删改查，本质上都是对某个 URL 发 GET、POST、PUT 或 PATCH。

看看 Deployment 对应的真实路径长什么样。

```text
/apis/apps/v1/namespaces/demo/deployments/notes
 │    │    │              │    │           └ 对象名字
 │    │    │              │    └ 资源名（复数、小写）
 │    │    │              └ 命名空间
 │    │    └ 版本（Version）
 │    └ 分组（Group）
 └ 核心组（Pod、Service、Node 等）没有组名，直接写成 /api/v1
```

这就引出了两个看报错时经常碰到的缩写。你在 YAML 开头写的那两行 `apiVersion: apps/v1` 和 `kind: Deployment`，合起来叫 GVK，也就是组、版本、类型，用来告诉程序它是什么对象。落到 HTTP 路径里，变成复数小写的 `deployments`，合起来叫 GVR，也就是组、版本、资源。

绝大多数时候两者一一对应，只有子资源例外。用 `kubectl get --raw /apis/apps/v1` 查询时，会看到 `deployments/scale` 和 `deployments/status` 这两个独立地址。拆成子资源后，权限系统就能只给自动扩缩容放行改份数，而不让它乱改容器镜像。

现在把 `kubectl apply -v=8` 的通信日志打开，看看连续两次 apply 实际发了什么请求。

```console
[node-1]$ kubectl apply -f notes.yaml -v=8
18:42:31.067920 "Request" verb="GET" url="https://192.0.2.11:6443/apis/apps/v1/namespaces/demo/deployments/notes"
18:42:31.069906 "Response" status="404 Not Found"
18:42:31.072346 "Request" verb="POST" url="https://192.0.2.11:6443/apis/apps/v1/namespaces/demo/deployments?..."
18:42:31.077715 "Response" status="201 Created"
deployment.apps/notes created
```

再把文件里的 `replicas` 从 3 改成 4，执行第二次 apply。

```console
18:42:31.808234 "Request" verb="GET" url="https://192.0.2.11:6443/apis/apps/v1/namespaces/demo/deployments/notes"
18:42:31.810680 "Response" status="200 OK"
18:42:31.907600 "Request" verb="PATCH" url="https://192.0.2.11:6443/apis/apps/v1/namespaces/demo/deployments/notes?..."
	Content-Type: application/strategic-merge-patch+json
18:42:31.912937 "Response" status="200 OK"
deployment.apps/notes configured
```

从日志看得很清楚，客户端 apply 并不是 API Server 发明的特殊动词，而是 kubectl 先发 GET 探路。收到 404 就 POST 新建，收到 200 就算出差异发 PATCH。

## 交上去的，和存下来的

刚才交上去的 `notes.yaml` 只有 18 行，可如果用 `kubectl get deploy notes -o yaml` 把服务器存下来的完整对象取回来，它会膨胀到七十多行。

多出来的东西整整齐齐地分成三块，由三个不同的角色分别写进去：

- `metadata` 里多出了服务器生成的身份和版本号：`uid`、`creationTimestamp`、`generation` 和 `resourceVersion`，外加 kubectl 塞进去的一条注解 `last-applied-configuration`。
- `spec` 里是我们写下的期望状态，服务器顺手补齐了一堆默认值，比如滚动更新默认的 25% 步长、退出宽限期 30 秒、`restartPolicy: Always`。
- 最底下多出一整段 `status`，记录当前就绪了几份、条件是否满足。这一块只能由控制器通过 `/status` 子资源来写。如果你手工改完 `status` 再用普通更新交上去，API Server 在更新前会直接用旧的 `status` 把你的改动覆盖掉，确保期望和事实各归其主。

## 三个容易混的数字，以及乐观并发

刚才 `metadata` 和 `status` 里冒出了三个长得像版本号的数字：`generation`、`observedGeneration` 和 `resourceVersion`。把它们混为一谈，是排障时最常踩的坑。

把刚才改到 4 的份数调回 3 后，因为已改过两次 `spec`，此时 `generation` 涨到了 3。

我们对着同一个 notes 依次做四件事：加标签、扩到 4 份、停掉 controller-manager 后缩回 3 份、再把 controller-manager 放回去。每步都用小脚本 `nums.sh` 把 `generation`、`observedGeneration`、`resourceVersion` 和副本数拼成一行打印出来。

```console
[node-1]$ ./nums.sh
generation=3 observedGeneration=3 resourceVersion=5589 spec.replicas=3 status.readyReplicas=3
[node-1]$ kubectl label deploy notes team=a; ./nums.sh
generation=3 observedGeneration=3 resourceVersion=5600 spec.replicas=3 status.readyReplicas=3
[node-1]$ kubectl scale deploy/notes --replicas=4; sleep 4; ./nums.sh
generation=4 observedGeneration=4 resourceVersion=5619 spec.replicas=4 status.readyReplicas=4
（停掉 controller-manager，把份数改回 3）
[node-1]$ kubectl scale deploy/notes --replicas=3; sleep 5; ./nums.sh; kubectl get deploy notes
generation=5 observedGeneration=4 resourceVersion=5629 spec.replicas=3 status.readyReplicas=4
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   4/3     4            4           17s
（放回 controller-manager）
[node-1]$ ./nums.sh
generation=5 observedGeneration=5 resourceVersion=5678 spec.replicas=3 status.readyReplicas=3
```

对照每一行变化，三个数字的分工立刻清清楚楚。

`generation` 是期望状态的版本号。给 Deployment 加标签不动期望，它留在 3；只要改了 spec 里的份数或模板，它就加一。

不过要留意一个 Deployment 的小特例：修改它的注解也会让 generation 加一，因为它的注解要同步抄给 ReplicaSet。

`observedGeneration` 是控制器回写的「我已经处理到第几版了」。停掉 controller-manager 后，generation 升到了 5，可 observedGeneration 一直停在 4，此时 `kubectl get` 打印出的 4/3 其实是旧账。判断一次改动有没有被控制器接手，先看这两个数是否相等。

顺带交代一个版本变化：从 v1.35 起，Pod 对象自己的 generation 与 observedGeneration 也成了正式功能，方便判断原地调整资源有没有生效。

`resourceVersion` 则是底层数据库的修改序号。不管加标签、改 spec 还是写 status，对象只要动一下它就往前跳，从 5589 跳到 5600 再跳到 5678。

查一眼 etcd 里的键就能对上号：`mod_revision` 正是 5678，那是全库的全局流水号。客户端必须把它当成不透明字符串原样带回，不要拿它做算术。

那 API Server 要这个序号干什么用？答案是乐观并发。

设想 Alice 和 Bob 同时导出同一份对象，两人手里的 `resourceVersion` 都是 5678。Alice 把份数改成 4 先交上去，服务器接受修改并推进到 5704。紧接着 Bob 把镜像改成 v1 交上去，手里带的还是旧的 5678。

```console
[node-1]$ kubectl replace -f alice.yaml; ./nums.sh
deployment.apps/notes replaced
generation=6 observedGeneration=6 resourceVersion=5704 spec.replicas=4 status.readyReplicas=3
[node-1]$ kubectl replace -f bob.yaml; echo "exit=$?"
Error from server (Conflict): error when replacing "bob.yaml": Operation cannot be fulfilled on deployments.apps "notes": the object has been modified; please apply your changes to the latest version and try again
exit=1
```

Bob 当场吃了一个 HTTP 409 Conflict。API Server 的检查简单得只有三行代码：

`staging/src/k8s.io/apiserver/pkg/registry/generic/registry/store.go:735-737`（Kubernetes v1.34.10）

```go
			if newResourceVersion != existingResourceVersion {
				return nil, nil, apierrors.NewConflict(qualifiedResource, name, fmt.Errorf(OptimisticLockErrorMsg))
			}
```

它不给对象加锁，谁都可以先读回去改，只在落盘前核对一句「你动笔前看到的还是不是最新版」。不是就直接拒掉，让 Bob 重新取回 5704 再把改动加上去。

409 不是故障，而是防止悄悄覆盖的正常保护。下一课的时间线里，你甚至能亲眼看到控制器自己触发并重试了两次 409。

## create、replace 与 apply 的本质差别

现在回头回答开篇的问题。清场重建 `notes` 后，手里有一份删掉了 `replicas` 行的 `no-replicas.yaml`，我们先用 `kubectl scale` 把份数调到 5，再依次对比三条命令的结果。

新建的 Pod 还没来得及就绪，所以第一段 `readyReplicas` 暂时是 0，到下一条 `replace` 时刚巧有 1 个就绪。

```console
[node-1]$ kubectl create -f notes.yaml
Error from server (AlreadyExists): ... deployments.apps "notes" already exists
[node-1]$ kubectl scale deploy/notes --replicas=5; kubectl apply -f no-replicas.yaml; ./nums.sh
deployment.apps/notes unchanged
... spec.replicas=5 status.readyReplicas=0
[node-1]$ kubectl replace -f no-replicas.yaml; ./nums.sh
deployment.apps/notes replaced
... spec.replicas=1 status.readyReplicas=1
```

`create` 是纯命令式的「新建一个」，已存在就报错。`replace` 是把整份文件原样盖上去，文件里没写 `replicas`，服务器就按默认值 1 算，把 5 份一巴掌打回 1 份。

<strong>只有 `apply` 真正面向终态：它靠三方比较算出差异，保留别人管的字段，只改和只删自己这份文件负责的部分。</strong>

这立刻引出一个问题：既然 apply 对文件里没写的字段一律不动，那我以后真的想从文件里删掉某个环境变量，它怎么分清我是「从来不管这个字段」，还是「上次写过、这次想删掉它」？

奥秘就在前面那条叫 `last-applied-configuration` 的注解里。每次客户端 apply 时，kubectl 会把这次提交的原文存进这条注解。下一次再 apply，它把三份内容摆在桌上比较：上次我交的、这次文件里的、服务器现在的。

上次没有、这次也没有，但服务器上有，比如别人用 `scale` 改的 5 份或手工加的 `EXTRA`，说明不归这份文件管，原样保留。

上次有、这次文件里删掉了，说明作者明确要删它，发 PATCH 删掉。

不过这套三方比较藏着一个真实的小坑。我们实验里先用文件交了 NOTES\_TITLE，再手工用 `kubectl set env` 加了 `EXTRA=by-hand`。只要文件里还留着 env 这一段，改 NOTES\_TITLE 不会伤到 EXTRA。

可如果把整段 env 从文件里全删掉再 apply，客户端看到上次有 env 列表、这次没了，就会把整个 env 删成 `null`，手工加的 EXTRA 也跟着没了。

另外，发 PATCH 时不同补丁格式对列表的理解天差地别。用 `--dry-run=server`（只让服务器算一遍、把结果返回来，不真的写进去）试发一个只写了 helper 容器的补丁，对照 `--type=strategic` 和 `--type=merge` 的返回结果：

```console
[node-1]$ kubectl patch deploy notes --type=strategic --dry-run=server -o json -p '{"spec":{"template":{"spec":{"containers":[{"name":"helper","image":"busybox"}]}}}}' | jq -c '[.spec.template.spec.containers[] | {name, image}]'
[{"name":"helper","image":"busybox"},{"name":"notes","image":"docker.io/library/notes:v2"}]
[node-1]$ kubectl patch deploy notes --type=merge --dry-run=server -o json -p '{"spec":{"template":{"spec":{"containers":[{"name":"helper","image":"busybox"}]}}}}' | jq -c '[.spec.template.spec.containers[] | {name, image}]'
[{"name":"helper","image":"busybox"}]
```

用 `--type=strategic` 发过去，服务器认识容器定义上的 `patchMergeKey:"name"` 标记，知道按名字合并，结果是 helper 和 notes 两个容器并存。

换成标准 JSON Merge 的 `--type=merge`，它把列表当整体覆盖，notes 直接被抹掉只剩 helper。需要提醒的是，自定义资源（用户自己给集群扩展的新对象类型，第九部分细讲）不支持 Strategic Merge，只能用 JSON Merge 或下面要讲的新办法。

## Server-Side Apply：每个字段记清楚归谁管

客户端 apply 把历史抄进注解里，还有个老毛病。如果研发 dev 用一份文件管应用，运维 ops 用另一份文件专门调 `replicas`，两边都用客户端 apply 往同一个注解里写，互相踩脚，谁也不知道哪个字段归谁。

Kubernetes 给出的长远解法叫做 Server-Side Apply，即服务端应用。开启 `--server-side` 后，算差异和记归属的活全搬到 API Server 头上，服务器在 `metadata.managedFields` 里精确记下哪个字段归哪个管理者。

我们实测一次 dev 和 ops 的交锋。先让 dev 用 `--server-side --field-manager=dev` 交上 `notes.yaml`，再让 ops 交一份只写了 `replicas: 5` 的文件。

```console
[node-1]$ kubectl apply --server-side --field-manager=ops -f ops.yaml; echo "exit=$?"
error: Apply failed with 1 conflict: conflict with "dev": .spec.replicas
...
exit=1
[node-1]$ kubectl apply --server-side --field-manager=ops --force-conflicts -f ops.yaml
deployment.apps/notes serverside-applied
```

服务器一把拦住了 ops，而且指明道姓地报错：你和 dev 在 `.spec.replicas` 上撞车了。

ops 确认自己就是要接管份数后，加上 `--force-conflicts` 再次提交。份数变成 5，managedFields 里 `.spec.replicas` 的归属从 dev 划到了 ops 名下，镜像和端口依然归 dev。

这时反过来 dev 再交原文件也会报冲突。正确做法是 dev 从自己文件里删掉 replicas，之后双方各改各的，井水不犯河水。

顺便记清一个边界：目前 `kubectl apply` 默认仍是客户端模式，想用服务端模式得显式加 `--server-side`，或者在 kubectl 自己的偏好文件 `kuberc` 里把它设为默认。而且字段归属冲突只拦另一个 Server-Side Apply，普通的 scale 或 edit 依然能改字段。

先猜一下：dev 之前用 Server-Side Apply 提交了包含 `replicas: 3` 的文件，现在 ops 用 `--force-conflicts` 接管了 `spec.replicas` 并改成 5。接下来哪种做法最合适？

1. dev 每次发布也加上 `--force-conflicts`，把份数改回 3
2. dev 从自己的 YAML 文件里删掉 `replicas` 这一行，以后只声明自己负责的镜像和配置
3. 删掉整个 Deployment 重新创建

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

既然运维或自动扩缩容已经接管了副本数，应用模板里就不该再声明 `replicas`。把该字段从 dev 清单里移除后，dev 发布新镜像不会再撞上冲突，也不会把线上的 5 份打回 3 份。

</details>

下面这张互动图拆成了两个视角：你可以切换看「乐观并发（409）」里 Alice 和 Bob 怎样围绕 5678 交锋，或者切换到「字段归属（SSA）」一步步看 dev 和 ops 怎样划分 `.spec.replicas`。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/declarative-api)

## 最后顺手分清：标签和注解

前面反复碰到 labels 和 annotations，两者都是键值对，容易混。记住一条分水岭就够了：标签是给机器筛选、分组和控制器认亲用的，字符和长度管得很严，带空格或中文的值会被当场拒收。

注解则是给人或工具留备注用的，大段 JSON 或中文说明随便塞，但不能用来做筛选。

## 总结

一份 YAML 交上去，就变成了一个对象。对象是 API Server 路径树上的一条记录，你写 `spec`，控制器写 `status`。看 `generation` 和 `observedGeneration` 是否相等，就知道控制器有没有跟上你的改动；带着旧的 `resourceVersion` 去写，会被 409 拒绝，不会悄悄盖掉别人的修改。

`create` 只管新建，`replace` 整份覆盖，`apply` 只改自己负责的字段。几个人共管一个对象时，Server-Side Apply 把每个字段归谁记在服务器上，撞车时当场说出来。

到这一步，我们已经看懂了声明式对象长什么样、写进去时怎么防冲突。可还有最后一个问题：当我把一份 Deployment 文件 apply 上去，终端不到一秒就打印出 created，这时 Pod 明明还没跑起来。

从声明落盘，到 node-2 上真正跑出 `/notes` 进程，中间到底经过了哪几站，停掉其中哪一个组件会卡在哪里？下一课我们把整趟旅程按毫秒拍成全景图。

## 换个地方想一想

你执行 `kubectl scale deploy/notes --replicas=3` 后立刻查看状态，发现 `generation=5`，但 `observedGeneration=4`，`kubectl get deploy` 显示 4/3。这说明什么？

1. 扩缩容请求写进 API Server 失败了，需要重新执行一次
2. 期望状态已经更新到第 5 版，但 Deployment 控制器还没处理到这一版，眼前看到的 4 份是旧状态
3. 集群里出现了 409 乐观并发冲突，对象被锁住了

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

`generation` 涨到 5 说明新期望已经成功落库；`observedGeneration` 停在 4 说明控制器还没来得及处理，此时 `status` 反映的还是第 4 版的旧事实。

</details>

## 来源

Kubernetes v1.34.10，kubectl v1.34.10

- [Kubernetes API Concepts](<https://v1-34.docs.kubernetes.io/docs/reference/using-api/api-concepts/>)：GVK/GVR、resourceVersion 与乐观并发的官方说明
- [Server-Side Apply](<https://v1-34.docs.kubernetes.io/docs/reference/using-api/server-side-apply/>)：managedFields 字段归属与冲突解决规则
- [Labels and Annotations](<https://v1-34.docs.kubernetes.io/docs/concepts/overview/working-with-objects/annotations/>)：注解与标签的设计分工
- [Kubernetes v1.34.10 registry/store.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiserver/pkg/registry/generic/registry/store.go#L735-L737>)：校验 resourceVersion 返回 409 Conflict 的源码
- [Kubernetes v1.34.10 deployment/strategy.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/registry/apps/deployment/strategy.go#L109-L124>)：普通更新丢弃用户 status 及递增 generation 的源码

上一篇：[Deployment 与 ReplicaSet：让 notes 不止一份](workload-basics.md) · 下一篇：[一次 apply 的全程](pod-journey.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
