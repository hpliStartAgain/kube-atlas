# 控制循环：看一眼，补一点，再看一眼

<a id="控制器调谐"></a>
<a id="步骤-1建立期望与实际的基线"></a>
<a id="步骤-2删除一个-pod观察事件驱动补位"></a>
<a id="步骤-3扩容观察慢启动批量创建"></a>
<a id="步骤-4读失败事件与重试退避"></a>
<a id="步骤-5核对状态字段与已观测代次"></a>
<a id="syncreplicaset工作队列慢启动与-expectations"></a>
<a id="期望当前已观测代次与常见反例"></a>

第八部分 控制面与节点深潜

删掉一个 Pod，马上有新的补上，这件事你已经见过很多次。可是控制器的缓存总慢半拍，它刚建好的 Pod 自己还看不到，凭什么不会多建？配额满了，它会不会一口气撞墙十几次？删一个 Deployment，底下那些 Pod 又是谁去收拾的？这一课打开日志，跟着 ReplicaSet 控制器走完一圈。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/controllers) · 约 24 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们给控制器装上了耳朵。变化来了，它拿到一个名字，去缓存里看这个对象现在的样子。

看完以后呢？该动手了。第五部分已经从外面看过 ReplicaSet 控制器做的事：少了就补，多了就删，标签对不上就放走。这一课从里面再看一遍，看它每次动手之前想了些什么。

最要防的，是上一课末尾说的那件事。缓存慢半拍，自己刚建好的 Pod，回头一看还没有，于是又建一个。

## 一圈走下来做了什么

每一个控制器的核心，都是一个函数，拿到一个名字，把这个对象对齐一次。大家习惯叫它 Reconcile，意思就是对账。ReplicaSet 控制器的这个函数叫 `syncReplicaSet`，去掉错误处理，骨架是这样的：

`pkg/controller/replicaset/replica_set.go:702-768`（Kubernetes v1.34.10）

```go
func (rsc *ReplicaSetController) syncReplicaSet(ctx context.Context, key string) error {
	// …… 把 key 拆成命名空间和名字
	rs, err := rsc.rsLister.ReplicaSets(namespace).Get(name)
	// …… 找不到，说明已经删了，直接返回
	rsNeedsSync := rsc.expectations.SatisfiedExpectations(logger, key)
	// ……
	allRSPods, err := controller.FilterPodsByOwner(rsc.podIndexer, &rs.ObjectMeta, rsc.Kind, true)
	// ……
	activePods, err := rsc.claimPods(ctx, rs, selector, allActivePods)
	// ……
	if rsNeedsSync && rs.DeletionTimestamp == nil {
		manageReplicasErr = rsc.manageReplicas(ctx, activePods, rs)
	}
	// ……
	newStatus := calculateStatus(rs, activePods, terminatingPods, manageReplicasErr, rsc.controllerFeatures, now)
	// ……
	updatedRS, err := updateReplicaSetStatus(logger, rsc.kubeClient.AppsV1().ReplicaSets(rs.Namespace), rs, newStatus, rsc.controllerFeatures)
```

顺着读，一共五步。从缓存里取出 ReplicaSet；找出和它有关的 Pod；`claimPods` 决定哪些算自己的，这就是第五部分讲过的认领和放走；`manageReplicas` 数一数，补上或者删掉；最后把数到的结果写进 status。

函数的参数里没有一句话提到发生了什么。它不知道自己是因为 Pod 被删才被叫来的，还是因为有人改了份数，也不关心。

中间那个 `rsNeedsSync` 有点奇怪。它是假的时候，补和删这一步会整个跳过。先记着它，马上就用得上。旁边的 `rs.DeletionTimestamp == nil`，是确认这个 ReplicaSet 自己没有正在被删。

## 跟着日志走一圈

来看真的一次。我把两个 controller-manager 停掉一个，剩下的那个让它多打些日志。`rslog.sh` 是我写的小脚本，从日志里挑出 ReplicaSet 控制器做的事。然后删掉一个 Pod：

```console
[lab]$ since=$(date +%T); kubectl delete $(kubectl get pods -o name | head -1)
pod "notes-5488944ddb-76czb" deleted from demo namespace
[lab]$ bash rslog.sh $since
02:41:54.609462 "Pod deleted" pod="demo/notes-5488944ddb-76czb"
02:41:54.609695 "Setting expectations"
02:41:54.609749 "Too few replicas" need=3 creating=1
02:41:54.621796 "Pod deleted" pod="demo/notes-5488944ddb-76czb"
02:41:54.626767 "Pod deleted" pod="demo/notes-5488944ddb-76czb"
02:41:54.634282 "Lowered expectations"
02:41:54.634027 "Controller created pod" pod="demo/notes-5488944ddb-d25vl"
02:41:54.634435 "Updating status for : demo/notes-5488944ddb, replicas 3->2 (need 3), fullyLabeledReplicas 3->2, readyReplicas 3->2, availab
02:41:54.645011 "Finished syncing" duration="35.409349ms"
02:41:54.645145 "Updating status for : demo/notes-5488944ddb, replicas 2->3 (need 3), fullyLabeledReplicas 2->3, readyReplicas 2->2, availab
02:41:54.654272 "Finished syncing" duration="9.229258ms"
02:41:54.654383 "Updating status for : demo/notes-5488944ddb, replicas 3->3 (need 3), fullyLabeledReplicas 3->3, readyReplicas 2->3, availab
02:41:54.659473 "Finished syncing" duration="5.160158ms"
02:41:54.659599 "Finished syncing" duration="74.618µs"
```

第一行是听到了消息，这个 Pod 被打上了删除的记号，控制器从这时起就不再算它。同一个 Pod 后面又报了两次，一次是收尾时又变了一下，一次是真的没有了，它们都只会让控制器再来看一眼。

第三行，要 3 个，差 1 个，建一个。从听到消息到决定动手，不到 1 毫秒。

往下看，这一圈做完，写了一次 status，从 3 变成 2，写的是动手之前数到的数。紧接着又走了三圈：新 Pod 出现在缓存里，2 变成 3；新 Pod 就绪了，就绪数也变成 3；最后一圈什么都没有变，花了 74 微秒就回来了。

中间有两行的时间前后颠倒了一点，因为听消息和建 Pod 是同时进行的，各打各的日志。

控制器就是这样，一圈一圈地看，直到某一圈发现没有事可做。

最后那一圈看似白跑，其实很便宜，它只读了自己的内存。所以多叫它几次没有关系，怕的是漏叫。

## 动手之前，先记一笔

现在回到第二行，`Setting expectations`。它出现在建 Pod 之前。

我们来推演一下，没有它会怎样。控制器看到差一个，建了一个，API Server 说成功了。这时候消息还在路上，它的缓存里仍然只有两个。

偏偏这时，另一个 Pod 的状态变了一下，又把它叫来看。它一看缓存，还是两个，差一个，于是再建一个。等两个新 Pod 的消息都到了，就成了四个。

上一课量过，刚写完就去看缓存，四次里大约有一次看到的是旧的。集群大了、忙了，这个比例还会更高。

办法是在动手之前先记一笔：我正要建 1 个，还没看见。每从消息里看到一个，就划掉一个。日志里的 `Lowered expectations` 就是划掉的那一下。

没划完之前又被叫来看，怎么办？

`pkg/controller/controller_utils.go:195-206`（Kubernetes v1.34.10）

```go
func (r *ControllerExpectations) SatisfiedExpectations(logger klog.Logger, controllerKey string) bool {
	if exp, exists, err := r.GetExpectations(controllerKey); exists {
		if exp.Fulfilled() {
			logger.V(4).Info("Controller expectations fulfilled", "expectations", exp)
			return true
		} else if exp.isExpired() {
			logger.V(4).Info("Controller expectations expired", "expectations", exp)
			return true
		} else {
			logger.V(4).Info("Controller still waiting on expectations", "expectations", exp)
			return false
		}
```

划完了，回答真，可以动手。没划完，回答假，这一圈就只写 status，不补也不删。前面那个 `rsNeedsSync`，就是它的回答。

<strong>看得见的加上还在路上的，才是真正有的。</strong> 这一笔叫 expectations，意思是我预料会看到什么。

万一那个消息永远不来呢？记下的这一笔，过了五分钟就作废。

它只记在内存里，没有写进 etcd。那控制器重启以后，账不就丢了吗？丢了没关系，因为重启后要先 List 一遍，把缓存装满才开工，路上已经没有东西了。

你来按一遍，先选不记，再选记：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/controllers)

先猜一下：ReplicaSet 要 10 个 Pod，控制器刚发出创建 10 个的请求，消息只回来 4 个。这时有人把份数改成了 8。控制器被叫来，会怎么做？

1. 马上删掉 2 个
2. 现在先不动，等另外 6 个的消息也到了，再决定删哪 2 个
3. 缓存里只有 4 个，所以再建 4 个

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

还有 6 个没有划掉，这一圈不补也不删，只写 status。等 10 个都看到了，再被叫来，这时才看到要 8 个、有 10 个，删 2 个。如果只看缓存就动手，会以为还差 4 个，越补越多。

</details>

## 一批一批地建

要补的不止一个时，怎样建也有讲究。

假如要补 17 个，一口气发 17 个创建请求最快。可要是配额已经满了，或者准入那一关不让过，这 17 个会全部失败，还留下 17 条一样的事件。

我来造这个场面。先建一个配额，它在 Kubernetes 里叫 ResourceQuota，给一个命名空间的总量设上限，细节留到讲申请与上限的那一课。这里只限一样，demo 里最多 8 个 Pod。

再把 notes 从 3 份扩到 20 份。`rslog.sh` 后面的 125，是每行最多留多少个字：

```console
[lab]$ since=$(date +%T); kubectl create quota small --hard=pods=8
resourcequota/small created
[lab]$ kubectl scale deploy notes --replicas=20
deployment.apps/notes scaled
[lab]$ bash rslog.sh $since 125 | grep -E "Too|created|Slow|Failed"
02:41:58.913821 "Too few replicas" need=20 creating=17
02:41:58.922586 "Controller created pod" pod="demo/notes-5488944ddb-k7rn8"
02:41:58.943066 "Controller created pod" pod="demo/notes-5488944ddb-mlb4v"
02:41:58.946330 "Controller created pod" pod="demo/notes-5488944ddb-cnnfl"
02:41:58.970062 "Controller created pod" pod="demo/notes-5488944ddb-7trkr"
02:41:58.975445 "Event occurred" reason="FailedCreate" message="Error creating: pods \"notes-5488944ddb-rb56f\" is forbidden:
02:41:58.975767 "Event occurred" reason="FailedCreate" message="Error creating: pods \"notes-5488944ddb-4j5hl\" is forbidden:
02:41:58.977773 "Controller created pod" pod="demo/notes-5488944ddb-dxz4w"
02:41:58.977804 "Slow-start failure. Skipping creation of pods, decrementing expectations" podsSkipped=12
02:41:58.993619 "Too few replicas" need=20 creating=12
02:41:59.001049 "Slow-start failure. Skipping creation of pods, decrementing expectations" podsSkipped=12
02:41:59.001188 "Event occurred" reason="FailedCreate" message="Error creating: pods \"notes-5488944ddb-5lx55\" is forbidden:
02:41:59.007875 "Too few replicas" need=20 creating=12
02:41:59.009714 "Slow-start failure. Skipping creation of pods, decrementing expectations" podsSkipped=12
02:41:59.009855 "Event occurred" reason="FailedCreate" message="Error creating: pods \"notes-5488944ddb-99tzc\" is forbidden:
...
```

看它建的节奏。先建 1 个，成功。再建 2 个，也成功。下一批是 4 个，这时已经有 6 个 Pod 了，配额只剩两个位置，所以 4 个里成了 2 个，败了 2 个。

本来下一批是 8 个，但是这一批里有失败，它就停手了，后面 10 个连试都没有试。加上败掉的 2 个，一共 12 个没有建成，日志记作 `podsSkipped=12`。

`pkg/controller/replicaset/replica_set.go:815-839`（Kubernetes v1.34.10）

```go
func slowStartBatch(count int, initialBatchSize int, fn func() error) (int, error) {
	remaining := count
	successes := 0
	for batchSize := min(remaining, initialBatchSize); batchSize > 0; batchSize = min(2*batchSize, remaining) {
		errCh := make(chan error, batchSize)
		var wg sync.WaitGroup
		wg.Add(batchSize)
		// …… 同时发出这一批，等它们都回来
		curSuccesses := batchSize - len(errCh)
		successes += curSuccesses
		if len(errCh) > 0 {
			return successes, <-errCh
		}
		remaining -= batchSize
	}
	return successes, nil
}
```

从 1 开始，一批成功，下一批就翻倍；有一个失败，后面全部不做。这叫慢启动。顺利的时候，500 个也只要 9 批；撞墙的时候，只撞一两下。

没建成的这 12 个，要从刚才记的那一笔里划掉，因为它们的消息永远不会来，日志里的 `decrementing expectations` 就是这件事。

失败以后，这个名字按上一课的办法重新排队，越等越久。后面几次的时间是这样的：

```console
...
02:41:59.221737 "Too few replicas" need=20 creating=12
02:41:59.224307 "Slow-start failure. Skipping creation of pods, decrementing expectations" podsSkipped=12
02:41:59.224327 "Event occurred" reason="FailedCreate" message="Error creating: pods \"notes-5488944ddb-bpblp\" is forbidden:
02:41:59.545441 "Too few replicas" need=20 creating=12
02:41:59.548360 "Slow-start failure. Skipping creation of pods, decrementing expectations" podsSkipped=12
02:41:59.548525 "Event occurred" reason="FailedCreate" message="Error creating: pods \"notes-5488944ddb-hsdfx\" is forbidden:
02:42:00.189258 "Too few replicas" need=20 creating=12
02:42:00.191871 "Slow-start failure. Skipping creation of pods, decrementing expectations" podsSkipped=12
02:42:00.191900 "Event occurred" reason="FailedCreate" message="Error creating: pods \"notes-5488944ddb-z4bwl\" is forbidden:
02:42:01.472403 "Too few replicas" need=20 creating=12
02:42:01.474962 "Slow-start failure. Skipping creation of pods, decrementing expectations" podsSkipped=12
02:42:01.474983 "Event occurred" reason="FailedCreate" message="Error creating: pods \"notes-5488944ddb-tp8mf\" is forbidden:
02:42:04.036123 "Too few replicas" need=20 creating=12
02:42:04.038612 "Slow-start failure. Skipping creation of pods, decrementing expectations" podsSkipped=12
02:42:04.038662 "Event occurred" reason="FailedCreate" message="Error creating: pods \"notes-5488944ddb-tvtdb\" is forbidden:
```

每一次都只试 1 个，不行就回去。间隔从 0.3 秒翻到了 2.5 秒。

`kubectl get` 看到的就是 8/20，它会一直停在那里。这时去查 Deployment，看不出原因，原因写在 ReplicaSet 的事件里。然后我删掉配额，过了十几秒再看：

```console
[lab]$ kubectl get deploy notes
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   8/20    8            8           40s
[lab]$ kubectl delete quota small
resourcequota "small" deleted from demo namespace
[lab]$ kubectl get deploy notes
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   20/20   20           20          54s
[lab]$ kubectl scale deploy notes --replicas=3
deployment.apps/notes scaled
```

没有人去通知它配额删了，是下一次重试的时候自己发现可以了，剩下的 12 个也就补齐了。看完我又把份数改回了 3。

## 写回去的时候，被人抢了先

控制器除了建和删 Pod，还要把结果写进 status。写的时候会遇到第五部分讲过的 409：你手里的对象是旧的，别人已经改过了。

这在控制器身上是家常便饭。我把 notes 的份数来回改了八次，看 Deployment 控制器的日志：

```console
[lab]$ since=$(date +%T); for n in 6 3 6 3 6 3 6 3; do kubectl scale deploy notes --replicas=$n; done > /dev/null
[lab]$ journalctl -u kac-controller-manager-1 -o cat --since $since | grep -A1 'Error syncing deployment' | head -2 | cut -c 1-260
I1226 02:42:23.559787   57193 deployment_controller.go:512] "Error syncing deployment" logger="deployment-controller" deployment="demo/notes" err="Operation cannot be fulfilled on deployments.apps \"notes\": the object has been modified; please apply your chan
I1226 02:42:23.559815   57193 deployment_controller.go:599] "Started syncing deployment" logger="deployment-controller" deployment="demo/notes" startTime="2026-12-26 02:42:23.559811412 +0800 CST m=+51.147117452"
```

第一行说同步出错，对象已经被改过了。第二行，28 微秒以后，又开始同步同一个对象。

它没有去想办法合并，也没有报警。返回一个错误，让这个名字重新排队，下一圈从头看过就是了。能这么省事，是因为它做的事情本来就是对账，重做一次不会多出什么。

从头看过，也就是说它不记得从前。我把一个 Pod 的标签从 `app=notes` 改成 `app=debug`，过两秒又改了回去，再看它这段时间做了什么：

```console
[lab]$ pod=$(kubectl get pods -o name | head -1); echo $pod
pod/notes-5488944ddb-4xcsw
[lab]$ since=$(date +%T); kubectl label $pod app=debug --overwrite
pod/notes-5488944ddb-4xcsw labeled
...
[lab]$ kubectl label $pod app=notes --overwrite
pod/notes-5488944ddb-4xcsw labeled
...
[lab]$ bash rslog.sh $since 125 | grep -E "Too|created|Slow|Failed"
02:42:28.526107 "Too few replicas" need=3 creating=1
02:42:28.533354 "Controller created pod" pod="demo/notes-5488944ddb-ppm6q"
02:42:30.709143 "Too many replicas" need=3 deleting=1
```

标签一改，它数到的只有 2 个，补了 1 个。标签改回来，它数到了 4 个，又删掉 1 个。它没有想过，多出来的那个就是刚才走掉的。每一圈，它只看眼下。

那要是 status 被别人写错了呢？我用管理员的身份，硬把 notes 的 status 改成有 99 份：

```console
[lab]$ kubectl patch deploy notes --subresource=status --type=merge -p '{"status":{"replicas":99}}' -o jsonpath='{.status.replicas}'; echo
99
[lab]$ kubectl get deploy notes -o jsonpath='{.status.replicas}'; echo
3
```

改成功了，回答的确是 99。紧接着再读，已经是 3。我的修改也是一次变化，把控制器叫来了，它数了一遍，写了回去。

<strong>status 是数出来的，每一圈都重新数。</strong> 它从来不在旧的数字上加一减一。所以想靠改 status 骗过系统，是骗不长的。

## 主人没了，底下的谁来收

删掉一个 Deployment，它的 ReplicaSet 和 Pod 都会跟着消失。这不是 Deployment 控制器做的，它的代码里没有这一段。

做这件事的是另一个控制器，叫垃圾回收器。它听着集群里几乎所有的对象，只看每个对象的 `ownerReferences`，也就是主人是谁，在内存里连成一张图。哪个对象的主人不在了，就把它删掉。认主人认的是 uid，所以重新建一个同名的也不算。

不想让底下的一起走，可以在删的时候说明。我照着 notes 又建了一个 temp，两个副本，然后这样删：

```console
[lab]$ kubectl delete deploy temp --cascade=orphan
deployment.apps "temp" deleted from demo namespace
[lab]$ kubectl get rs,pods -l app=temp -o custom-columns='KIND:.kind,NAME:.metadata.name,OWNER:.metadata.ownerReferences[*].name'
KIND         NAME                    OWNER
ReplicaSet   temp-85d7cb7fcc         <none>
Pod          temp-85d7cb7fcc-mz6nm   temp-85d7cb7fcc
Pod          temp-85d7cb7fcc-sqq76   temp-85d7cb7fcc
```

`--cascade=orphan` 的意思是把底下的留作孤儿。Deployment 没了，ReplicaSet 还在，主人那一栏被清空了。两个 Pod 的主人是 ReplicaSet，没有受影响，业务一直在跑。

想换掉一个 Deployment，又不想动正在运行的 Pod，就可以用这一招。

剩下的两种方式都会把底下的带走，差别在于次序。为了看清次序，先要认识一样东西。

## 删不掉的对象

有些对象，删之前必须先做一件事。比如删一个存储卷，得先去把远处的磁盘释放掉。要是对象先没了，就再没有人记得有那块磁盘了。

所以 Kubernetes 允许在对象上挂一个名单，写着谁还有事没办完，叫 finalizer。来试一试，建一个 ConfigMap，给它挂上一个，再删：

```console
[lab]$ kubectl create configmap ledger --from-literal=pages=12
configmap/ledger created
[lab]$ kubectl patch configmap ledger -p '{"metadata":{"finalizers":["example.com/backup"]}}'
configmap/ledger patched
[lab]$ kubectl delete configmap ledger --timeout=5s
configmap "ledger" deleted from demo namespace
error: timed out waiting for the condition on configmaps/ledger
[lab]$ kubectl get configmap ledger -o json | jq -c '{data, metadata: (.metadata | {deletionTimestamp, finalizers})}'
{"data":{"pages":"12"},"metadata":{"deletionTimestamp":"2026-12-25T18:42:39Z","finalizers":["example.com/backup"]}}
[lab]$ kubectl patch configmap ledger --type=json -p '[{"op":"remove","path":"/metadata/finalizers"}]'
configmap/ledger patched
[lab]$ kubectl get configmap ledger
Error from server (NotFound): configmaps "ledger" not found
```

`example.com/backup` 是我随便起的名字，意思是有个备份程序还没办完事。

`kubectl` 说 deleted，却一直不返回，我让它最多等 5 秒，它就超时了。再看这个对象，数据都还在，只是多了一个 `deletionTimestamp`，记着是什么时候要求删的，用的是世界时，比北京时间晚 8 小时。

API Server 看到名单不空，就只打记号，不真删。谁办完了自己的事，就把自己的名字从名单上划掉。最后一个名字划掉的时候，对象才真的消失。

我最后那条命令就是在划名字，划完再查，已经没有了。

<strong>一个对象怎么也删不掉，就去看它的 finalizers，那里写着在等谁。</strong> 多半是那个该来划名字的程序已经被卸载了，再没有人会来。

手工划掉当然能立刻删掉，但那件没办完的事也就没有人办了。先弄清楚它原来要做什么，再动手。

## 先删主人，还是先删底下的

现在可以看那两种次序了。temp 的 ReplicaSet 和两个 Pod 还留着，我在其中一个 Pod 上挂了 finalizer，让它走不掉，然后用默认的方式删掉 ReplicaSet：

```console
[lab]$ pod=$(kubectl get pods -l app=temp -o name | head -1); kubectl patch $pod -p '{"metadata":{"finalizers":["example.com/backup"]}}'
pod/temp-85d7cb7fcc-mz6nm patched
[lab]$ kubectl delete rs -l app=temp
replicaset.apps "temp-85d7cb7fcc" deleted from demo namespace
[lab]$ kubectl get deploy,rs,pods -o custom-columns='KIND:.kind,NAME:.metadata.name,OWNER:.metadata.ownerReferences[*].name,DELETING:.metadata.deletionTimestamp,FINALIZERS:.metadata.finalizers' | grep -E 'KIND|temp'
KIND         NAME                     OWNER              DELETING               FINALIZERS
Pod          temp-85d7cb7fcc-mz6nm    temp-85d7cb7fcc    2026-12-25T18:42:45Z   [example.com/backup]
```

ReplicaSet 已经不在了，没挂 finalizer 的那个 Pod 也不在了。剩下的这个 Pod，主人那一栏还写着一个已经不存在的 ReplicaSet，它正在被删，只是走不掉。

这是默认的方式，叫后台删除：主人马上删，底下的随后由垃圾回收器去收。命令很快就返回，你却不能因此认为底下都干净了。

我划掉 finalizer，放走它，再建一个新的 temp，同样卡住一个 Pod，这次换成 `--cascade=foreground`：

```console
[lab]$ pod=$(kubectl get pods -l app=temp -o name | head -1); kubectl patch $pod -p '{"metadata":{"finalizers":["example.com/backup"]}}'
pod/temp-85d7cb7fcc-b2tww patched
[lab]$ kubectl delete deploy temp --cascade=foreground --wait=false
deployment.apps "temp" deleted from demo namespace
[lab]$ kubectl get deploy,rs,pods -o custom-columns='KIND:.kind,NAME:.metadata.name,OWNER:.metadata.ownerReferences[*].name,DELETING:.metadata.deletionTimestamp,FINALIZERS:.metadata.finalizers' | grep -E 'KIND|temp'
KIND         NAME                     OWNER              DELETING               FINALIZERS
Deployment   temp                     <none>             2026-12-25T18:42:53Z   [foregroundDeletion]
ReplicaSet   temp-85d7cb7fcc          temp               2026-12-25T18:42:53Z   [foregroundDeletion]
Pod          temp-85d7cb7fcc-b2tww    temp-85d7cb7fcc    2026-12-25T18:42:53Z   [example.com/backup]
[lab]$ kubectl patch $pod --type=json -p '[{"op":"remove","path":"/metadata/finalizers"}]'
pod/temp-85d7cb7fcc-b2tww patched
[lab]$ kubectl get deploy,rs,pods -o name
deployment.apps/notes
replicaset.apps/notes-5488944ddb
pod/notes-5488944ddb-4xcsw
pod/notes-5488944ddb-7nmfv
pod/notes-5488944ddb-vcqkj
```

三层都还在。Deployment 和 ReplicaSet 上都打了删除的记号，并且多了一个 finalizer，叫 `foregroundDeletion`。这一种叫前台删除：底下的没走完，主人就不能走。它要等的办法，用的正是 finalizer。

我把最底下那个 Pod 放走，三层就依次都没有了，只剩下原来的 notes。

| 方式 | 主人什么时候没 | 底下的怎么办 | 什么时候用 |
| --- | --- | --- | --- |
| 后台，默认 | 马上 | 随后自动删 | 平常删东西 |
| 前台 | 底下的都没了以后 | 先删 | 后面的步骤要求全部删干净 |
| 留作孤儿 | 马上 | 留着，主人一栏清空 | 换控制器，不动正在跑的 Pod |

## 总结

跟着 ReplicaSet 控制器走了这么多圈，你会发现每一圈都一样：看要什么，看有什么，补上差的，写回数到的。因为做的是对账，所以出了错重来一圈就行，被多叫几次也不怕。

为了不被慢半拍的缓存骗到，它动手前先记一笔；为了不撞墙，它从一个开始，成一批再翻倍；要等别人办完事才能删，就靠 finalizer。这些都不是 ReplicaSet 独有的，换一个控制器，你还会遇到。

不过有一件事它始终没管。日志里建 Pod 的时候，只说建一个，没有说建在哪里。新 Pod 的 `nodeName` 是空的。几百台机器，这个 Pod 该去哪一台，由另一个组件来决定。下一课，我们打开调度器。

## 换个地方想一想

有人删除一个命名空间，过了一小时它还是 Terminating。查下来，里面有一种自定义对象删不掉，而管理这种对象的控制器，在删命名空间之前就先被卸载了。最稳妥的处理办法是什么？

1. 重启 API Server，让它重新执行删除
2. 把控制器装回来，让它办完事、划掉自己的 finalizer
3. 直接把这些对象的 finalizers 全部清空

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

对象在等那个控制器来划名字，控制器不在，就永远等下去。装回来，它会把该收拾的外部资源收拾掉，再放行。直接清空也能删掉，但那些外部资源就没有人管了，应当在弄清楚留下什么以后，才当作最后的办法。重启 API Server 没有用，finalizers 是对象里的数据，重启不会改变。

</details>

## 关联实测

- [两个 Pod 都 Ready，再看 Service 选中了谁](observation-k8s-service-selector.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。
- [请求成功了，最新发布完成了吗](observation-k8s-rollout-stall.md)：这是一次 Deployment 探针引用的现场对照。output 保留实际 JSON 的 generation、observedGeneration、条件、数量、就绪、重启、owner 相等校验、EndpointSlice 目标相等校验、请求退出码与正文，省略随机名称、UID、节点和地址。original/candidate 按同一 Deployment 下真实 ownerReferences 的相等关系映射，命令只是完整脚本阶段的阅读缩写。请求未独立采集 HTTP 状态码。恢复原模板时复用了原 ReplicaSet，未验证新镜像发布、跨节点、第三方控制器或生产业务。首个准备 Namespace 在 Deployment server dry-run 被拒绝后已回收，未创建工作负载，正式对照只有一次。

## 来源

2026-12-26 实测。Kubernetes v1.34.10 独立控制面，节点和 Pod 由 kwok 模拟。为了看日志，controller-manager 只留一个，日志级别调到 4。全部命令取自一段会话，次序与课文相同。源码引自 Kubernetes v1.34.10，摘录中省略处用「// ……」标出。

- [Kubernetes v1.34.10 replica\_set.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/replicaset/replica_set.go#L593-L839>)：ReplicaSet 控制器的一圈与慢启动
- [Kubernetes v1.34.10 controller\_utils.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/controller_utils.go#L60-L260>)：expectations 的记账、作废时间和慢启动的初始批量
- [Kubernetes v1.34.10 garbagecollector.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/garbagecollector/garbagecollector.go#L498-L646>)：垃圾回收器怎样判断主人还在不在
- [Garbage Collection](<https://v1-34.docs.kubernetes.io/docs/concepts/architecture/garbage-collection/>)：后台删除、前台删除和留作孤儿
- [Finalizers](<https://v1-34.docs.kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/>)：对象删除的两个阶段
- [Controllers](<https://v1-34.docs.kubernetes.io/docs/concepts/architecture/controller/>)：控制循环的官方说明

上一篇：[Informer：控制器的耳朵](informer.md) · 下一篇：[调度器：给 Pod 找一台机器](scheduler.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
