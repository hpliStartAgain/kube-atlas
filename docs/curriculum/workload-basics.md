# Deployment 与 ReplicaSet：让 notes 不止一份

第五部分 从一台机器到一个集群

直接创建的单个 Pod 删掉就没了。是谁在背后数着份数、随时补位，又是谁让版本切换时不中断服务？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/workload-basics) · 约 17 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们把单个 Pod 拆开看清了：只要 pause 沙箱还在，业务容器 notes 崩溃退出，节点上的 kubelet 就会原地拉起新容器，Pod 的名字和 IP 都不变。

听起来单个 Pod 已经挺结实了？其实还差得远。如果出事的不是容器进程，而是这个 Pod 对象本身被人删掉，或者它所在的机器彻底坏掉，结果会完全不一样。

## 裸 Pod 有多脆弱

我们来试一下直接提交一份 `kind: Pod` 的文件，造一个叫 notes-bare 的裸 Pod，然后亲手把它删掉，等二十秒看看集群会不会补回来。

```console
[node-1]$ kubectl apply -f bare.yaml; kubectl get pods
pod/notes-bare created
NAME         READY   STATUS    RESTARTS   AGE
client       1/1     Running   0          5s
notes-bare   1/1     Running   0          2s
[node-1]$ kubectl delete pod notes-bare; sleep 20; kubectl get pods
pod "notes-bare" deleted from demo namespace
NAME     READY   STATUS    RESTARTS   AGE
client   1/1     Running   0          27s
```

二十秒过去，什么都没发生。notes-bare 彻底消失了，命名空间里只剩实验前预先建好、用来发测试请求的 `client` Pod。

请把这两件事严格分开：容器进程意外退出，节点上的 kubelet 会负责原地重启；可 Pod 对象一旦被删掉，集群里没有任何控制器认领它，它就永远没了。生产环境里几乎从不直接创建裸 Pod，正是因为这个原因。

想让 notes 始终保持三份、删掉一份自动补一份，我们需要在 Pod 上面加一个专门数数的管家。日常写得最多的是 Deployment。

## 一份 YAML，三种对象

把下面这份简短的 `notes.yaml` 交上去。先看清里面的三个核心块：`replicas` 写着想要三份，`selector` 写着贴着 `app: notes` 这张标签的算我的，`template` 是造每一份 Pod 用的图纸，叫做 Pod 模板。

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: notes
  namespace: demo
spec:
  replicas: 3
  selector:
    matchLabels: {app: notes}
  template:
    metadata:
      labels: {app: notes}
    spec:
      containers:
      - name: notes
        image: docker.io/library/notes:v2
        ports:
        - containerPort: 8080
```

把它交上去，看看集群里到底多出了什么。

```console
[node-1]$ kubectl apply -f notes.yaml; kubectl rollout status deploy/notes | tail -1
deployment.apps/notes created
deployment "notes" successfully rolled out
[node-1]$ kubectl get deploy,rs,pods
NAME                    READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/notes   3/3     3            3           2s

NAME                               DESIRED   CURRENT   READY   AGE
replicaset.apps/notes-6b4fd7d989   3         3         3       2s

NAME                         READY   STATUS    RESTARTS   AGE
pod/notes-6b4fd7d989-k7xrt   1/1     Running   0          2s
pod/notes-6b4fd7d989-rc6xg   1/1     Running   0          2s
pod/notes-6b4fd7d989-vcxw4   1/1     Running   0          2s
```

你只写了一份 Deployment，集群里却出现了三种对象：1 个 Deployment、1 个叫 notes-6b4fd7d989 的 ReplicaSet、以及 3 个 Pod。

中间那层 ReplicaSet 是我们没写过的。它们三个之间究竟是谁管谁？我们用小脚本 `tree.sh`，把每个对象里的归属记录 `ownerReferences` 和标签打印出来。

```console
[node-1]$ ./tree.sh
ReplicaSet/notes-6b4fd7d989  主人: Deployment/notes             标签: app=notes,pod-template-hash=6b4fd7d989
Pod/notes-6b4fd7d989-k7xrt   主人: ReplicaSet/notes-6b4fd7d989  标签: app=notes,pod-template-hash=6b4fd7d989
Pod/notes-6b4fd7d989-rc6xg   主人: ReplicaSet/notes-6b4fd7d989  标签: app=notes,pod-template-hash=6b4fd7d989
Pod/notes-6b4fd7d989-vcxw4   主人: ReplicaSet/notes-6b4fd7d989  标签: app=notes,pod-template-hash=6b4fd7d989
```

一条清清楚楚的三级归属链摆在眼前。Deployment 并不直接管 Pod，它只管 ReplicaSet；真正盯着 Pod 数量、缺了补多了删的，是 ReplicaSet。

你还会发现标签里多了一个我们没写过的键值对：`pod-template-hash=6b4fd7d989`。它是 Deployment 根据 Pod 模板算出来的一段指纹，同时放进了 ReplicaSet 的名字、标签和选择器里。后面换版本时，全靠这个指纹区分新旧两批 Pod。

每条 `ownerReferences` 里记的不只是主人的名字，还有主人的全局唯一编号 `uid`。以后执行 `kubectl delete deploy notes` 时，垃圾回收器正是顺着这条归属链，自动把底下的 ReplicaSet 和三个 Pod 一并清理干净。

## 删掉一份：名字、IP 和数据都留不住

既然有了三份 notes，我们从集群里的 client 逐个访问这三个 Pod 的 IP，看看它们各自怎么回答。

```console
[node-1]$ ./ask.sh
198.51.100.42 X-Served-By: notes-6b4fd7d989-k7xrt  | # notes
198.51.100.177 X-Served-By: notes-6b4fd7d989-rc6xg  | # notes
198.51.100.66 X-Served-By: notes-6b4fd7d989-vcxw4  | # notes
```

notes v2 在响应头 `X-Served-By` 里回传自己的主机名，也就是 Pod 名字。三份各有各的 IP，落在三台不同节点上。

现在往第一份 198.51.100.42 写一条记事 `buy milk`，然后把这份 Pod 删掉，盯紧毫秒级的状态变化。

```console
[node-1]$ kubectl exec client -- curl -s -d "buy milk" http://198.51.100.42:8080/
[node-1]$ kubectl delete pod notes-6b4fd7d989-k7xrt
[node-1]$ cat watch.txt
18:44:50.559 notes-6b4fd7d989-k7xrt   1/1     Terminating   0          9s
18:44:50.569 notes-6b4fd7d989-srddg   0/1     Pending       0          0s
...
18:44:50.741 notes-6b4fd7d989-k7xrt   0/1     Completed     0          9s
18:44:51.235 notes-6b4fd7d989-srddg   1/1     Running       0          1s
```

注意看时间戳。k7xrt 在 18:44:50.559 刚进入 Terminating，仅仅过了 10 毫秒，ReplicaSet 就造出了顶替它的 srddg（后面那行 `0/1 Completed` 表示旧进程优雅收尾、以退出码 0 正常结束，不是报错）。它不会傻等旧 Pod 彻底退出才动手，所以这不到一秒的空档里，集群里短暂存在过四份 Pod。

再跑一次 `ask.sh`，看补出来的新副本长什么样。

```console
[node-1]$ ./ask.sh
198.51.100.177 X-Served-By: notes-6b4fd7d989-rc6xg  | # notes
198.51.100.43 X-Served-By: notes-6b4fd7d989-srddg  | # notes
198.51.100.66 X-Served-By: notes-6b4fd7d989-vcxw4  | # notes
```

这就是使用集群必须立刻习惯的现实：<strong>在控制器手里，Pod 是一次性消耗品，随时会被整份替换掉。</strong>

对比前后，三样东西都没保住。名字从 k7xrt 换成了 srddg，IP 从 198.51.100.42 换成了 198.51.100.43，刚才写进去的 `buy milk` 也没了，因为它存在旧容器自己的可写层里，跟着旧 Pod 一起消失。

这两条现场事实直接抛出了后面两大章要解的问题：地址随时会变，调用方该找谁，这是第六部分的主线；数据不能跟着容器死，该存到哪，这是第七部分的主线。

顺手再试一下扩缩容。用 `kubectl scale deploy/notes --replicas=5` 把期望改成 5，大约 1.5 秒内就会冒出 hm6sr 和 sw6jf 两份新 Pod：

```console
[node-1]$ kubectl scale deploy/notes --replicas=5
[node-1]$ kubectl get deploy,rs; ./ask.sh
NAME                    READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/notes   5/5     5            5           30s

NAME                               DESIRED   CURRENT   READY   AGE
replicaset.apps/notes-6b4fd7d989   5         5         5       30s
198.51.100.67 X-Served-By: notes-6b4fd7d989-hm6sr  | # notes
198.51.100.177 X-Served-By: notes-6b4fd7d989-rc6xg  | # notes
198.51.100.43 X-Served-By: notes-6b4fd7d989-srddg  | # notes
198.51.100.178 X-Served-By: notes-6b4fd7d989-sw6jf  | # notes
198.51.100.66 X-Served-By: notes-6b4fd7d989-vcxw4  | # notes
```

再改回 3，ReplicaSet 会挑出两份删掉。

多说一句，缩容挑谁删不是瞎抽签，也不是简单地永远删最新建的。控制器有一套多级排序规则：没调度上的、没就绪的优先删；都就绪时依次比删除代价注解、同一台节点上的份数多寡、就绪时间档位和重启次数。这次因为 hm6sr 和 sw6jf 落在已经跑了两份的节点上、且就绪最晚，恰好先删了它们。

## 标签与选择器：ReplicaSet 到底靠什么认亲

很多初学者以为，ReplicaSet 是看 Pod 名字前面都带着 `notes-6b4fd7d989-` 才认领它们的。其实完全不是。它认亲只看两样东西：贴在 Pod 上的键值对标签，和写在 ReplicaSet 里的筛选条件选择器。

我们可以当场做个小实验：把正在运行的 notes-6b4fd7d989-rc6xg 的标签改成 `app=debug`，看看会发生什么。

```console
[node-1]$ kubectl label pod notes-6b4fd7d989-rc6xg app=debug --overwrite; sleep 4; ./tree.sh
pod/notes-6b4fd7d989-rc6xg labeled
ReplicaSet/notes-6b4fd7d989  主人: Deployment/notes             标签: app=notes,pod-template-hash=6b4fd7d989
Pod/notes-6b4fd7d989-fml24   主人: ReplicaSet/notes-6b4fd7d989  标签: app=notes,pod-template-hash=6b4fd7d989
Pod/notes-6b4fd7d989-rc6xg   主人: （没有）                     标签: app=debug,pod-template-hash=6b4fd7d989
Pod/notes-6b4fd7d989-srddg   主人: ReplicaSet/notes-6b4fd7d989  标签: app=notes,pod-template-hash=6b4fd7d989
Pod/notes-6b4fd7d989-vcxw4   主人: ReplicaSet/notes-6b4fd7d989  标签: app=notes,pod-template-hash=6b4fd7d989
```

结果非常有意思。rc6xg 的名字一个字母没变，但标签一旦对不上选择器，ReplicaSet 立刻抹掉了它里面的主人记录，把它放走成了一个无主孤儿。同时 ReplicaSet 一数，自己名下只剩两份了，马上按模板新造了一份 fml24 补齐三份。

这是线上值班非常实用的一招。如果某个 Pod 出了怪毛病你想留着现场慢慢排查，又不想拖累线上流量，只要改掉它的标签把它摘出来，它还会继续活在原地，集群会自动补个健康的顶上。

要是再把 rc6xg 的标签改回 `app=notes`，它因为没有主人且标签重新对上了选择器，立刻又会被 ReplicaSet 认领回去。这一来一回变成四份，多出一份，ReplicaSet 马上把最年轻的 fml24 删掉，回到三份。

这段「认领与放走」的判断，在控制器源码里干净得像几行伪代码。

`pkg/controller/controller_ref_manager.go:69-83`（Kubernetes v1.34.10）

```go
func (m *BaseControllerRefManager) ClaimObject(ctx context.Context, obj metav1.Object, match func(metav1.Object) bool, adopt, release func(context.Context, metav1.Object) error) (bool, error) {
	controllerRef := metav1.GetControllerOfNoCopy(obj)
	if controllerRef != nil {
		if controllerRef.UID != m.Controller.GetUID() {
			return false, nil
		}
		if match(obj) {
			return true, nil
		}
		if m.Controller.GetDeletionTimestamp() != nil {
			return false, nil
		}
		if err := release(ctx, obj); err != nil {
```

逐段读下来只有四种情况：有主人但不是我，不碰；主人是我且标签还匹配，继续管着；主人是我但标签不匹配了，调 `release` 放走；要是没有主人且标签匹配，后面的代码就调 `adopt` 认领回来。

也正因为控制器全靠标签和选择器对接，如果你手误把模板标签写成 `app: other`，却让选择器去选 `app: notes`，API Server 会当场拒绝创建，免得控制器不停地造 Pod，却一个也认不出来。另外，Deployment 一旦建好，它的 `spec.selector` 也不允许修改。

先猜一下：假如你执行 `kubectl delete deploy notes --cascade=orphan`，只把 Deployment 删掉、留下底下的 ReplicaSet 和三个 Pod，然后立刻再 `kubectl apply -f notes.yaml` 交回同一份文件，原来的三个 Pod 会被重建吗？

1. 会全部删掉重建，因为新 Deployment 的 uid 和旧的不同
2. 不会重建，新 Deployment 会认领原来的 ReplicaSet，三个 Pod 保持原样运行
3. 会再多造出三个新的，一共变成六个

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

认领同样发生在 Deployment 和 ReplicaSet 之间。只要原 ReplicaSet 成了无主孤儿，且它的标签与模板正好对得上新 Deployment，新 Deployment 就会直接收编它，底下的三个 Pod 名字和进程一个都不会动。

</details>

## 既然 ReplicaSet 这么能干，为什么还要包一层 Deployment

读到这里，你心里一定冒出一个疑问：补位、扩缩容、认领全都是 ReplicaSet 干的，那最外层这个 Deployment 到底在忙活什么？

试试改一下应用配置就明白了。刚才我们把 `replicas` 从 3 改成 5，只改了份数没改 Pod 模板，ReplicaSet 始终还是 notes-6b4fd7d989 那一个。

现在我们改一下 Pod 模板，给容器加一个环境变量 `NOTES_TITLE=team-notes`，看看集群里发生什么。

```console
[node-1]$ kubectl set env deploy/notes NOTES_TITLE=team-notes
[node-1]$ kubectl get rs
NAME               DESIRED   CURRENT   READY   AGE
notes-6b4fd7d989   0         0         0       66s
notes-85b8976888   3         3         3       10s
[node-1]$ kubectl describe deploy notes | sed -n "/^Events/,\$p"
Events:
  Type    Reason             Age   From                   Message
  ----    ------             ----  ----                   -------
  Normal  ScalingReplicaSet  12s   deployment-controller  Scaled up replica set notes-85b8976888 from 0 to 1
  Normal  ScalingReplicaSet  11s   deployment-controller  Scaled down replica set notes-6b4fd7d989 from 3 to 2
  Normal  ScalingReplicaSet  11s   deployment-controller  Scaled up replica set notes-85b8976888 from 1 to 2
  Normal  ScalingReplicaSet  11s   deployment-controller  Scaled down replica set notes-6b4fd7d989 from 2 to 1
  Normal  ScalingReplicaSet  11s   deployment-controller  Scaled up replica set notes-85b8976888 from 2 to 3
  Normal  ScalingReplicaSet  9s    deployment-controller  Scaled down replica set notes-6b4fd7d989 from 1 to 0
```

事件列表给出了答案。模板一变，Deployment 算出了一串新指纹 85b8976888，新建出第二个 ReplicaSet，然后像拧两个水龙头一样交替调它们的份数：新的从 0 拧到 1，等它就绪，再把旧的从 3 拧到 2，直到新的 3 份全部跑稳、旧的降到 0 份。真正动刀增删 Pod 的依然是两个 ReplicaSet。

而且你看第一段输出：旧的 notes-6b4fd7d989 并没有被删掉，它以 `DESIRED=0` 安静地留在原地，默认最多保留最近 10 个历史版本。

这样一来，回滚就变得极其轻巧。我们把份数先扩到 4，再执行 `kubectl rollout undo deploy/notes`，集群并没有新建第三个 ReplicaSet，而是直接把留着的旧 ReplicaSet notes-6b4fd7d989 从 0 拧回 4，把 85b8976888 拧回 0。模板没变，指纹一样，老伙计直接复岗。

<strong>一个 ReplicaSet 只负责守住某一个版本的数量；升级和回滚需要同时照看新旧两个版本此消彼长，这就是 Deployment 非得再包一层的原因。</strong>

下面这张互动图把这三层对象连在了一起。你可以依次点击「删 k7xrt」「扩到 5 份」「改标签摘出」「改模板发新版」和「回滚」，直观看到归属链和两个 ReplicaSet 怎样联动。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/workload-basics)

## 总结

这一课里，份数和版本分别有了人管。ReplicaSet 守着某一个版本的份数，靠标签认出哪些 Pod 归它，少了就补，多了就删。Deployment 管着新旧两个 ReplicaSet，换版本时一边加一边减，回滚时把旧的那个重新加回来。

代价是 Pod 不再是一台需要照料的机器，随时会被换掉，名字、IP 和写在容器里的数据都留不住。

到目前为止，我们一直把想要的东西写成 YAML，再敲 `kubectl apply` 交上去。可你有没有想过，为什么大家都在强调 Kubernetes 是「声明式 API」？同样是把一份 YAML 交上去，`create`、`replace` 和 `apply` 背后到底发了什么请求，两个人同时改一个对象又会怎样？下一课我们打开 `-v=8` 日志，把声明式 API 的底牌掀出来看。

## 换个地方想一想

下面哪种操作会让 Deployment 创建出一个新的 ReplicaSet？

1. 执行 `kubectl scale deploy/notes --replicas=5` 增加副本数
2. 执行 `kubectl label deploy notes team=a` 给 Deployment 对象本身加标签
3. 执行 `kubectl set env deploy/notes NOTES_TITLE=team-notes` 修改 Pod 模板里的环境变量

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

ReplicaSet 代表的是某一个具体版本的 Pod 模板。只改副本数或只改 Deployment 自身的标签都不会改变模板指纹，因此仍复用原 ReplicaSet；只有改动 `spec.template` 里的内容，才会算出新哈希并新建 ReplicaSet。

</details>

## 来源

Kubernetes v1.34.10，三个节点，notes v2

- [Deployments](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/controllers/deployment/>)：Deployment 通过管理 ReplicaSet 实现滚动更新与回滚的官方说明
- [ReplicaSet](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/controllers/replicaset/>)：ReplicaSet 按标签选择器维护副本数及缩容选择规则
- [Labels and Selectors](<https://v1-34.docs.kubernetes.io/docs/concepts/overview/working-with-objects/labels/>)：标签与选择器的匹配语义
- [Kubernetes v1.34.10 controller\_ref\_manager.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/controller_ref_manager.go#L69-L90>)：控制器认领与放走子对象的 ClaimObject 源码
- [Kubernetes v1.34.10 deployment/sync.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/deployment/sync.go#L196-L219>)：Deployment 计算模板哈希并生成新 ReplicaSet 的源码

## 相关的值班

- [两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md)

上一篇：[为什么是 Pod](cri-sandbox.md) · 下一篇：[声明式 API 与对象](declarative-api.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
