# Operator：把运维经验写成控制器

第九部分 扩展 Kubernetes

上一课的 NoteBook 建好了，却什么也没有发生，status 里的 2 份还是手写的假数。这一课写一个 331 行的控制器盯着它：拆开看它怎样建出三份笔记本、重跑七遍为什么一个字都不改、缩容前搬笔记在半路死掉怎么接上，以及它手里的权限有多大。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/operator) · 约 39 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课结束时，集群里已经能建出 NoteBook 对象，但底下一个 Pod 都没有，表格里的 READY 也是我们手写进去的假数。

要让它活过来，需要一个一直盯着 NoteBook 的程序。这种「自定义对象，加上管它的控制器」的组合，就是 Operator。它听着神秘，其实还是第八部分学过的同一套控制循环，只是这次由我们自己来写。

## 控制器来了，对象才活过来

先重新装好上一课的 CRD，提交要求 3 份副本、标题为 `my diary` 的 diary.yaml，等 5 秒看集群动静，再部署控制器。

后面的输出里，终端打印的是北京时间，控制器日志和对象里的是世界时（UTC），比北京时间晚 8 小时：

```console
[node-1]$ kubectl apply -f diary.yaml; sleep 5; kubectl get nb,sts,pods
notebook.atlas.example.com/diary created
NAME                               TITLE      WANT   READY   AGE
notebook.atlas.example.com/diary   my diary   3              5s
[node-1]$ kubectl apply -f deploy.yaml; date +%T; kubectl rollout status deploy notebook-operator | tail -1; for i in $(seq 60); do [ "$(kubectl get nb diary -o jsonpath={.status.readyReplicas})" = 3 ] && break; sleep 1; done; date +%T; kubectl get nb,sts,svc,cm,pods | grep -v kube-root
serviceaccount/notebook-operator created
role.rbac.authorization.k8s.io/notebook-operator created
rolebinding.rbac.authorization.k8s.io/notebook-operator created
deployment.apps/notebook-operator created
07:19:39
deployment "notebook-operator" successfully rolled out
07:19:43
NAME                               TITLE      WANT   READY   AGE
notebook.atlas.example.com/diary   my diary   3      3       11s

NAME                     READY   AGE
statefulset.apps/diary   3/3     4s

NAME            TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
service/diary   ClusterIP   203.0.113.234   <none>        80/TCP    4s

NAME                         DATA   AGE
configmap/diary              1      4s

NAME                                     READY   STATUS    RESTARTS   AGE
pod/diary-0                              1/1     Running   0          4s
pod/diary-1                              1/1     Running   0          3s
pod/diary-2                              1/1     Running   0          2s
pod/notebook-operator-6b8b47b668-2fpxj   1/1     Running   0          5s
```

控制器没装之前等了 5 秒，什么也没长出来。装上以后，从 07:19:39 到 07:19:43 只用了 4 秒，三份笔记本就绪，Service 和存标题的 ConfigMap 也都齐了。

接着看控制器日志，以及 diary 和 StatefulSet 身上的元数据。日志命令里用 `sed` 裁掉了框架附带的一长串字段，只留报错本身：

```console
[node-1]$ kubectl logs deploy/notebook-operator | grep -E "^20../|ERROR" | sed "s/{.*error.: //; s/}$//"
2026/12/25 23:19:39 notebook-operator 启动
2026/12/25 23:19:40 diary: *v1.ConfigMap created
2026/12/25 23:19:40 diary: *v1.Service created
2026/12/25 23:19:40 diary: *v1.StatefulSet created
[node-1]$ kubectl get nb diary -o json | jq -c '{finalizers: .metadata.finalizers, generation: .metadata.generation, status}'; kubectl get sts diary -o json | jq -c '.metadata.ownerReferences'
{"finalizers":["atlas.example.com/final-backup"],"generation":1,"status":{"conditions":[{"lastTransitionTime":"2026-12-25T23:19:43Z","message":"3/3","observedGeneration":1,"reason":"AllReady","status":"True","type":"Ready"}],"observedGeneration":1,"readyReplicas":3,"replicas":3,"selector":"notebook=diary"}}
[{"apiVersion":"atlas.example.com/v1","blockOwnerDeletion":true,"controller":true,"kind":"NoteBook","name":"diary","uid":"870b9faf-4e39-4576-a5ed-240b2b0eef0b"}]
```

有四处细节值得记下来。第一，diary 是在控制器启动前建的，控制器照样发现了它，因为它启动时先 List 一遍全部对象，不是只等新通知。

第二，我们的控制器只建了 ConfigMap、Service 和 StatefulSet 三样，三个 Pod 是内置 StatefulSet 控制器建的。Operator 站在内置控制器之上，一层管一层。

第三，StatefulSet 的 `ownerReferences` 写着主人是 `NoteBook diary`，而 diary 自己多了一条我们没写过的 finalizer：`atlas.example.com/final-backup`。

第四，status 不再是假数，Ready 为 True，`observedGeneration` 是 1，意思是「第 1 版要求我已经对齐」。

## 拆开这个 331 行的小程序

这个控制器不是特殊组件，就是一个普通 Go 程序，跑在普通 Pod 里，全文只有 331 行：270 行在 main.go，61 行在 types.go（把 CRD 字段写成 Go 结构）。

它用的库叫 `controller-runtime`（v0.22.5），帮我们包办了第八部分讲过的 Informer、本地缓存、工作队列和限速重试。

我们把它拆成「看见什么、想要什么、差多少、怎么补」四段来读。先看程序入口和 `Reconcile` 的主干：

```go
package main
// ……
// Reconcile 只收到一个名字。它不知道发生了什么，也不需要知道：重新看一遍，差什么补什么。
func (r *Reconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	nb := &NoteBook{}
	if err := r.Get(ctx, req.NamespacedName, nb); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err) // 已经没了，什么都不用做
	}

	// 一、正在被删除：先留一份备份，再放行
	if !nb.DeletionTimestamp.IsZero() {
		if !controllerutil.ContainsFinalizer(nb, finalizer) {
			return ctrl.Result{}, nil
		}
		if err := r.backup(ctx, nb, nb.Name+"-final", false); err != nil {
			return ctrl.Result{}, err // 备份不成就不放行，过一会儿自动再试
		}
		r.events.Event(nb, corev1.EventTypeNormal, "FinalBackup", "笔记已存进 ConfigMap "+nb.Name+"-final")
		controllerutil.RemoveFinalizer(nb, finalizer)
		return ctrl.Result{}, r.Update(ctx, nb)
	}
	// 二、动手建东西之前，先把「删之前叫我一声」挂上
	if controllerutil.AddFinalizer(nb, finalizer) {
		return ctrl.Result{}, r.Update(ctx, nb) // 对象变了，马上会再来一次
	}

	// 三、现在有几份？这一轮该是几份？
	current := &appsv1.StatefulSet{}
	err := r.Get(ctx, req.NamespacedName, current)
	if client.IgnoreNotFound(err) != nil {
		return ctrl.Result{}, err
	}
	want := nb.Spec.Replicas
	if err == nil && want < *current.Spec.Replicas {
		last := *current.Spec.Replicas - 1
		if err := r.moveNotes(ctx, nb, last); err != nil { // 先搬走，再缩掉
			return ctrl.Result{}, err
		}
		want = last // 一轮只缩一份
	}

	// 四、把标题、名单和副本都摆成想要的样子；已经一样就什么也不写
	if err := r.apply(ctx, nb, want); err != nil {
		return ctrl.Result{}, err
	}

	// 五、到点了就备份
	next := time.Duration(0)
	if every := time.Duration(nb.Spec.BackupSeconds) * time.Second; every > 0 && current.Status.ReadyReplicas > 0 {
		if last := nb.Status.LastBackup; last == nil || time.Since(last.Time) >= every {
			if err := r.backup(ctx, nb, nb.Name+"-backup", true); err != nil {
				return ctrl.Result{}, err
			}
			nb.Status.LastBackup = &metav1.Time{Time: time.Now()}
		}
		next = time.Until(nb.Status.LastBackup.Add(every))
	}

	// 六、把看到的结果写回 status
	return ctrl.Result{RequeueAfter: next}, r.report(ctx, nb, current)
}
// ……
func main() {
	// ……
	err = ctrl.NewControllerManagedBy(mgr).
		For(&NoteBook{}).            // NoteBook 变了，把它的名字放进队列
		Owns(&appsv1.StatefulSet{}). // 它名下的东西变了，也把主人的名字放进队列
		Owns(&corev1.Service{}).
		Owns(&corev1.ConfigMap{}).
		Complete(r)
	// ……
}
```

先看它「看见什么」。`main()` 里一行 `For` 加三行 `Owns`，只要 NoteBook 或它名下的 StatefulSet、Service、ConfigMap 变了，框架就把主人名字 `demo/diary` 塞进队列。

`Reconcile` 收到的永远只有一个名字，它不知道发生了什么事，全靠重新看一遍现状。

再看「想要什么」和「差多少」。第一步查 `DeletionTimestamp` 判断是否在删除；第二步挂上 finalizer；第三步比对 StatefulSet 现有份数和 `nb.Spec.Replicas`，只要要缩容就先搬笔记，且一轮只缩一份。

最后看「怎么补」。第四步 `apply` 对齐三样对象；第五步检查备份间隔并算下次醒来时间；第六步把份数、条件和 `observedGeneration` 写回 `/status`。

这里给每个 Pod 挂的是 emptyDir，只是为了让演示更轻：Pod 一删，里面的笔记就没了，正好用来说明「缩掉之前为什么必须先搬」。生产环境通常会用第七部分讲过的持久卷 PVC。

写出来的 331 行代码里，建对象、写状态都只是骨架，真正只有 Operator 会做、内置控制器不会做的，其实是「缩容前搬笔记」和「备份」这两件事。

## 重跑七遍不改一个字，动了它的东西会改回去

控制器会被各种变化反复叫醒。重跑会不会把东西建重、把 etcd 写爆？我们用 `again.sh` 实测：先记下三个子对象的 `resourceVersion` 和已执行次数，接着连续改 5 次无关注解，再把控制器整个重启，前后对比：

```console
[node-1]$ cat again.sh; ./again.sh
#!/bin/bash
# 让控制器多跑几遍：改 5 次无关的注解，再重启它一次。前后各记一次它名下三样东西的版本号，和它跑了多少遍
look(){ kubectl get cm,svc,sts diary -o json | jq -r '.items[] | "  " + .kind + " resourceVersion=" + .metadata.resourceVersion' ; }
runs(){ curl -s http://$(kubectl get pod -l app=notebook-operator -o jsonpath='{.items[0].status.podIP}'):8080/metrics | grep '^controller_runtime_reconcile_total' | grep -v ' 0$'; }
runs; look
for i in 1 2 3 4 5; do kubectl annotate nb diary poke=$i --overwrite > /dev/null; sleep 0.5; done
echo "--- 改了 5 次注解之后"; runs; look
kubectl rollout restart deploy notebook-operator > /dev/null; kubectl rollout status deploy notebook-operator | tail -1; sleep 4
echo "--- 重启之后（计数从头开始）"; runs; look; kubectl logs deploy/notebook-operator | grep '^20../'
controller_runtime_reconcile_total{controller="notebook",result="success"} 15
  ConfigMap resourceVersion=84444
  Service resourceVersion=84446
  StatefulSet resourceVersion=84513
--- 改了 5 次注解之后
controller_runtime_reconcile_total{controller="notebook",result="success"} 20
  ConfigMap resourceVersion=84444
  Service resourceVersion=84446
  StatefulSet resourceVersion=84513
deployment "notebook-operator" successfully rolled out
--- 重启之后（计数从头开始）
controller_runtime_reconcile_total{controller="notebook",result="success"} 2
  ConfigMap resourceVersion=84444
  Service resourceVersion=84446
  StatefulSet resourceVersion=84513
2026/12/25 23:19:50 notebook-operator 启动
```

刚装好时它就已经跑了 15 遍，因为三个对象建出来、Pod 一个个就绪，每次变化都会叫它一次。

改五次注解，执行次数从 15 涨到 20；重启后又跑了 2 遍。一共多跑七遍，三个对象的版本号自始至终是 84444、84446、84513，一个字都没改写。

能做到这一点，靠的是第四步 `apply` 里反复调用的 `CreateOrUpdate`。看 `controller-runtime` v0.22.5 的源码：

`pkg/controller/controllerutil/controllerutil.go:320-354`（controller-runtime v0.22.5）

```go
func CreateOrUpdate(ctx context.Context, c client.Client, obj client.Object, f MutateFn) (OperationResult, error) {
	key := client.ObjectKeyFromObject(obj)
	if err := c.Get(ctx, key, obj); err != nil {
		if !apierrors.IsNotFound(err) {
			return OperationResultNone, err
		}
		// ……
		return OperationResultCreated, nil
	}

	existing := obj.DeepCopyObject()
	if f != nil {
		if err := mutate(f, key, obj); err != nil {
			return OperationResultNone, err
		}
	}

	if equality.Semantic.DeepEqual(existing, obj) {
		return OperationResultNone, nil
	}

	if err := c.Update(ctx, obj); err != nil {
		return OperationResultNone, err
	}
	return OperationResultUpdated, nil
}
```

它先把现有对象拷贝一份，再改副本，最后用 `DeepEqual` 一比，没变就不发 `Update`。<strong>幂等的意思不是只执行一次，而是执行多少次结果都一样。</strong>

写 Operator 有一个常见坑：如果每次把整个 StatefulSet 模板重新赋值，漏掉 API Server 填的默认值，`DeepEqual` 永远不相等，双方会来回改写停不下来。所以 main.go 对已建好的 StatefulSet 只改份数。

那如果有人绕过 NoteBook，手工删了 Service、把 StatefulSet 缩成 1 份，会怎样？

```console
[node-1]$ date +%T; kubectl delete svc diary; kubectl scale sts diary --replicas=1; sleep 4; kubectl get svc,sts diary; kubectl logs deploy/notebook-operator | grep -E "^20../|ERROR" | sed "s/{.*error.: //; s/}$//" | tail -3
07:19:55
service "diary" deleted from demo namespace
statefulset.apps/diary scaled
NAME            TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
service/diary   ClusterIP   203.0.113.121   <none>        80/TCP    4s

NAME                     READY   AGE
statefulset.apps/diary   3/3     19s
2026/12/25 23:19:55 diary: *v1.StatefulSet updated
2026-12-25T23:19:56Z	ERROR	Reconciler error	"Operation cannot be fulfilled on notebooks.atlas.example.com \"diary\": the object has been modified; please apply your changes to the latest version and try again"
2026-12-25T23:19:56Z	ERROR	Reconciler error	"Operation cannot be fulfilled on notebooks.atlas.example.com \"diary\": the object has been modified; please apply your changes to the latest version and try again"
```

不到 4 秒，Service 带着新 ClusterIP 回来了，StatefulSet 也改回 3 份。因为 `Owns` 盯着子对象，它们一动，框架就顺着 `ownerReferences` 找到 diary 塞回队列。排查「改了 StatefulSet 又变回去」，先查主人是谁。

日志末尾那两条 `ERROR` 不是 bug，而是控制循环那一课见过的 409 冲突：缓存里的 diary 旧了，写 status 时被拒。框架过一会儿自动重来一遍，有上面的幂等保证，重来不会坏事。

## 缩容搬笔记，半路死掉怎么办

接下来看内置控制器做不到的事。我们往三份 Pod 里各写一条自己的笔记，然后用 `kubectl scale nb diary --replicas=2` 缩掉一份：

```console
[node-1]$ cat write.sh read.sh; ./write.sh; ./read.sh
#!/bin/bash
# 往每一份里各写一条自己的笔记
for i in 0 1 2; do ip=$(kubectl get pod diary-$i -o jsonpath='{.status.podIP}'); curl -s -d "note written to diary-$i" http://$ip:8080/; done
#!/bin/bash
# 读出每一份的内容
for p in $(kubectl get pods -l notebook=diary -o name); do echo "== $p"; curl -s http://$(kubectl get $p -o jsonpath='{.status.podIP}'):8080/; done
== pod/diary-0
# my diary
note written to diary-0
== pod/diary-1
# my diary
note written to diary-1
== pod/diary-2
# my diary
note written to diary-2
[node-1]$ date +%T; kubectl scale nb diary --replicas=2; sleep 6; kubectl get pods -l notebook=diary; ./read.sh; kubectl get events --field-selector involvedObject.kind=NoteBook -o custom-columns=原因:.reason,内容:.message; kubectl logs deploy/notebook-operator | grep -E "^20../|ERROR" | sed "s/{.*error.: //; s/}$//" | tail -2
07:20:02
notebook.atlas.example.com/diary scaled
NAME      READY   STATUS    RESTARTS   AGE
diary-0   1/1     Running   0          28s
diary-1   1/1     Running   0          27s
== pod/diary-0
# my diary
note written to diary-0
[from diary-2 83a9fd13-59a8-4b81-aca4-3d4193979de1]
note written to diary-2
== pod/diary-1
# my diary
note written to diary-1
原因           内容
NotesMoved   diary-2 的笔记已搬到 diary-0
2026/12/25 23:20:02 diary: *v1.StatefulSet updated
2026-12-25T23:20:02Z	ERROR	Reconciler error	"Operation cannot be fulfilled on notebooks.atlas.example.com \"diary\": the object has been modified; please apply your changes to the latest version and try again"
```

diary-2 删掉了，可它的笔记稳稳出现在 diary-0 里，前面带着记号 `[from diary-2 83a9fd13-...]`，还留下了一条给人看的 `NotesMoved` 事件。

StatefulSet 只懂得把序号最大的 Pod 删掉，它既不知道里面装着笔记，也不知道该搬给谁。把值班手册里「缩容前先把数据迁走」写进代码，这就是 Operator 存在的理由。

但更刁钻的问题来了：如果笔记刚刚搬到 diary-0，StatefulSet 的份数还没来得及改，控制器在这个最尴尬的瞬间崩掉了，重启后会不会把 diary-1 的笔记再搬一遍？

先看 `moveNotes` 是怎么写的：

```go
package main
// ……
// moveNotes 把第 i 份里的笔记搬到第 0 份。内置控制器做不了这件事，因为它不知道笔记是什么
func (r *Reconciler) moveNotes(ctx context.Context, nb *NoteBook, i int32) error {
	// ……
	mark := fmt.Sprintf("[from %s %s]", from.Name, from.UID) // 记号里带 UID：同名的新 Pod 不会被当成已经搬过
	if strings.Contains(there, mark) {
		log.Printf("%s: %s 已经搬过，跳过", nb.Name, from.Name)
		return nil
	}
	resp, err := http.Post(toURL, "text/plain", strings.NewReader(mark+"\n"+strings.TrimSpace(text)))
	// ……
	if os.Getenv("CRASH") == "after-move" {
		log.Fatal("故意死在这里：笔记已经搬完，份数还没有改") // 实验用
	}
	return nil
}
```

现在打开环境变量 `CRASH=after-move`，把 diary 从 2 份缩到 1 份，让它在搬完的瞬间立刻退出，再对照前世和今生的日志：

```console
[node-1]$ kubectl set env deploy/notebook-operator CRASH=after-move; kubectl rollout status deploy notebook-operator | tail -1; sleep 3; date +%T; kubectl scale nb diary --replicas=1; sleep 9; kubectl get pods; echo "--- 上一次"; kubectl logs deploy/notebook-operator --previous | grep -E "^20../|ERROR" | sed "s/{.*error.: //; s/}$//" | tail -3; echo "--- 这一次"; kubectl logs deploy/notebook-operator | grep -E "^20../|ERROR" | sed "s/{.*error.: //; s/}$//"; ./read.sh
deployment.apps/notebook-operator env updated
deployment "notebook-operator" successfully rolled out
07:20:13
notebook.atlas.example.com/diary scaled
NAME                                 READY   STATUS    RESTARTS     AGE
diary-0                              1/1     Running   0            42s
notebook-operator-77d9ddb646-x6kst   1/1     Running   1 (9s ago)   13s
--- 上一次
2026/12/25 23:20:10 notebook-operator 启动
2026/12/25 23:20:13 diary: diary-1 的笔记已搬到 diary-0
2026/12/25 23:20:13 故意死在这里：笔记已经搬完，份数还没有改
--- 这一次
2026/12/25 23:20:14 notebook-operator 启动
2026/12/25 23:20:14 diary: diary-1 已经搬过，跳过
2026/12/25 23:20:14 diary: *v1.StatefulSet updated
== pod/diary-0
# my diary
note written to diary-0
[from diary-2 83a9fd13-59a8-4b81-aca4-3d4193979de1]
note written to diary-2
[from diary-1 c2afa0b1-1978-48c4-b93d-fc5ae44b881f]
note written to diary-1
```

上一次在 23:20:13 搬完立刻退出。1 秒后容器拉起，它不保存「做到第几步」的进度文件，只是从头再看现状。

一看 diary-0 里已有带 UID 的记号，它直接跳过搬运，把份数改成 1。diary-1 的笔记只出现了一次。

记号里特意带上 UID，是因为以后扩容还会长出同名的新 diary-1。只按名字判断，就会把新 Pod 误认成已经搬过。

这里必须老实交代一个漏洞。<strong>在「搬完笔记」和「缩掉 diary-1」之间有一小段空隙；这期间新写进 diary-1 的笔记会跟着 Pod 一起丢掉。</strong> 真要不丢，得先把目标副本摘出读写入口、停写后再搬。

这种「每一步都看现状、随时能重入」的做法，生产里的真 Operator 也是同一套路。有身份的应用那一课说过，StatefulSet 只认序号，不懂多数派，直接改份数管不好 etcd。

补上这块知识的，是管理 Raft 成员的 `etcd-operator`（v0.3.0）。本节只读它的源码，没有实际运行。

它在扩缩容时同样一次只动一个成员，缩容永远先删最大序号，靠 finalizer 先安全移出集群再删 Pod 和盘：

`internal/controller/etcdcluster_controller.go:645-682`（etcd-operator v0.3.0）

```go
func (r *EtcdClusterReconciler) scaleCluster(ctx context.Context, s *reconcileState) (ctrl.Result, error) {
	// ……
	if currentCount == desiredSize {
		logger.Info("EtcdCluster is at desired size", "size", desiredSize)
		return ctrl.Result{}, nil
	}

	if currentCount < desiredSize {
		ordinal := nextOrdinal(memberOrdinals(s.members))
		logger.Info("[Scale out] creating a new EtcdMember", "ordinal", ordinal)
		if _, err := createEtcdMember(ctx, r.Client, s.cluster, ordinal, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}
		// ……
		return ctrl.Result{RequeueAfter: requeueDuration}, nil
	}

	// Scale in: always the highest ordinal (requirement 2).
	highest := s.members[len(s.members)-1]
	logger.Info("[Scale in] deleting the highest-ordinal EtcdMember", "member", highest.Name)
	if err := r.Delete(ctx, &highest); err != nil {
		return ctrl.Result{}, err
	}
	// ……
	return ctrl.Result{RequeueAfter: requeueDuration}, nil
}
```

上面这段只管一次加减一个成员对象，单个成员怎样加进集群，写在另一份源码 `etcdmember.go` 里：先登记成不投票的 learner，追上日志再升级为正式成员。如果在登记成员和建 Pod 之间崩溃，重启后核对现网名单就能认出已登记过，直接建 Pod。

把两者摆在一起看，套路完全一样：

| 运维规矩 | etcd Operator | NoteBook Operator |
| --- | --- | --- |
| 一次只动一个 | 有，每次只加或减一个成员 | 有，CRD 校验加一轮只缩一份 |
| 先交接再删 | 先移出成员名单，再删 Pod 与盘 | 先搬笔记，再改份数 |
| 新节点追上再算数 | learner 追上日志才升级 | 没有，业务本身无共识要求 |

## 控制器停了、定时备份，以及删不掉的代价

现在把 `CRASH` 环境变量清掉，把控制器缩成 0 份，验证两件事：控制器停了，笔记本还能不能读；这时改要求，status 会显示什么。然后再把控制器拉回来：

```console
[node-1]$ kubectl set env deploy/notebook-operator CRASH-; kubectl scale deploy notebook-operator --replicas=0; kubectl wait --for=delete pod -l app=notebook-operator; curl -s http://$(kubectl get pod diary-0 -o jsonpath={.status.podIP}):8080/ | head -2; kubectl scale nb diary --replicas=2; kubectl patch nb diary --type=merge -p "{\"spec\":{\"title\":\"renamed\"}}"; sleep 5; kubectl get nb,sts; kubectl get nb diary -o json | jq -c "{generation: .metadata.generation, observed: .status.observedGeneration, ready: .status.conditions[0].status}"
deployment.apps/notebook-operator env updated
deployment.apps/notebook-operator scaled
pod/notebook-operator-77d9ddb646-x6kst condition met
# my diary
note written to diary-0
notebook.atlas.example.com/diary scaled
notebook.atlas.example.com/diary patched
NAME                               TITLE     WANT   READY   AGE
notebook.atlas.example.com/diary   renamed   2      1       57s

NAME                     READY   AGE
statefulset.apps/diary   1/1     50s
{"generation":5,"observed":3,"ready":"True"}
[node-1]$ kubectl scale deploy notebook-operator --replicas=1; sleep 9; kubectl get nb,sts; kubectl get nb diary -o json | jq -c "{generation: .metadata.generation, observed: .status.observedGeneration, ready: .status.conditions[0]}"
deployment.apps/notebook-operator scaled
NAME                               TITLE     WANT   READY   AGE
notebook.atlas.example.com/diary   renamed   2      2       66s

NAME                     READY   AGE
statefulset.apps/diary   2/2     59s
{"generation":5,"observed":5,"ready":{"lastTransitionTime":"2026-12-25T23:20:32Z","message":"2/2","observedGeneration":5,"reason":"AllReady","status":"True","type":"Ready"}}
```

diary-0 照常应答，控制器不在业务请求的路上。不过看最后那行 JSON：要求已经改到第 5 版（2 份、标题 `renamed`），底下的 StatefulSet 还是 1 份，可 `ready` 仍然写着 `True`。

它不是撒谎，是旧账。`generation` 是 5、`observed` 是 3，两个数对不上，说明状态还没跟上最新要求。看任何自定义对象的 Ready 之前，都先核对这两个数。控制器一回来，不靠别人重发通知，看一眼现状就一次补齐到 `2/2` 和 `observed: 5`。

再看定时备份。没有任何对象变化时，控制器怎么自己醒来干活？给 diary 设上每 10 秒备份一次：

```console
[node-1]$ kubectl patch nb diary --type=merge -p '{"spec":{"backupSeconds":10}}'; sleep 33; kubectl logs deploy/notebook-operator | grep -E "^20../|ERROR" | sed "s/{.*error.: //; s/}$//" | grep 备份; kubectl get cm diary-backup -o json | jq .data; kubectl get nb diary -o jsonpath='{.status.lastBackup}{"\n"}'
notebook.atlas.example.com/diary patched
2026/12/25 23:20:40 diary: 备份 2 份到 diary-backup（created）
2026/12/25 23:20:50 diary: 备份 2 份到 diary-backup（unchanged）
2026/12/25 23:21:00 diary: 备份 2 份到 diary-backup（unchanged）
2026/12/25 23:21:10 diary: 备份 2 份到 diary-backup（unchanged）
{
  "diary-0": "note written to diary-0\n[from diary-2 83a9fd13-59a8-4b81-aca4-3d4193979de1]\nnote written to diary-2\n[from diary-1 c2afa0b1-1978-48c4-b93d-fc5ae44b881f]\nnote written to diary-1\n",
  "diary-1": ""
}
2026-12-25T23:21:10Z
```

四次备份精准相隔 10 秒，后三次内容没变直接打印 `unchanged` 不写 etcd。靠的是 `Reconcile` 返回的 `RequeueAfter`，让框架到点再把名字放回队列。

现在删掉 diary，看开头挂上去的 finalizer 怎么保住最后一笔数据：

```console
[node-1]$ date +%T; time kubectl delete nb diary; kubectl logs deploy/notebook-operator | grep -E "^20../|ERROR" | sed "s/{.*error.: //; s/}$//" | tail -2; sleep 3; kubectl get nb,sts,svc,pods; kubectl get cm diary-final -o json | jq '{owner: .metadata.ownerReferences, data}'
07:21:14
notebook.atlas.example.com "diary" deleted from demo namespace

real	0m0.188s
user	0m0.086s
sys	0m0.013s
2026/12/25 23:21:10 diary: 备份 2 份到 diary-backup（unchanged）
2026/12/25 23:21:14 diary: 备份 2 份到 diary-final（created）
NAME                                    READY   STATUS    RESTARTS   AGE
pod/notebook-operator-97dc584dc-6gx9p   1/1     Running   0          47s
{
  "owner": null,
  "data": {
    "diary-0": "note written to diary-0\n[from diary-2 83a9fd13-59a8-4b81-aca4-3d4193979de1]\nnote written to diary-2\n[from diary-1 c2afa0b1-1978-48c4-b93d-fc5ae44b881f]\nnote written to diary-1\n",
    "diary-1": ""
  }
}
```

整条命令只花了 0.188 秒，背后走了三步：API Server 先打上 `deletionTimestamp`；控制器把笔记存进 `diary-final` 并去掉 finalizer；diary 这才消失，垃圾回收随后清掉子对象。

留意 `diary-final` 的 `owner` 是 `null`，所以留了下来；定时备份 `diary-backup` 挂在 diary 名下，跟着一起没了。写删除前留底时，切记不要把留底也挂到被删对象的名下。

接下来看 finalizer 的反面。清掉 `diary-final` 重新建好 diary，这次先把控制器缩成 0，再删 diary，最多等 6 秒；随后把控制器拉回来：

```console
[node-1]$ kubectl delete cm diary-final; kubectl apply -f diary.yaml; for i in $(seq 60); do [ "$(kubectl get nb diary -o jsonpath={.status.readyReplicas})" = 3 ] && break; sleep 1; done; kubectl scale deploy notebook-operator --replicas=0; kubectl wait --for=delete pod -l app=notebook-operator; timeout 6 kubectl delete nb diary; echo 退出码 $?; kubectl get nb diary -o json | jq -c "{deletionTimestamp: .metadata.deletionTimestamp, finalizers: .metadata.finalizers}"; kubectl get pods -l notebook=diary
configmap "diary-final" deleted from demo namespace
notebook.atlas.example.com/diary created
deployment.apps/notebook-operator scaled
pod/notebook-operator-97dc584dc-6gx9p condition met
notebook.atlas.example.com "diary" deleted from demo namespace
退出码 124
{"deletionTimestamp":"2026-12-25T23:21:22Z","finalizers":["atlas.example.com/final-backup"]}
NAME      READY   STATUS    RESTARTS   AGE
diary-0   1/1     Running   0          11s
diary-1   1/1     Running   0          10s
diary-2   1/1     Running   0          8s
[node-1]$ kubectl scale deploy notebook-operator --replicas=1; sleep 6; kubectl get nb; kubectl get cm diary-final -o name
deployment.apps/notebook-operator scaled
No resources found in demo namespace.
configmap/diary-final
```

`kubectl delete` 照样打印了 `deleted`，可命令死活不返回，6 秒后被 `timeout` 掐断（退出码 124）。打印 `deleted` 只代表 API Server 收下了删除请求。因为没人替它划掉 finalizer，对象和三个 Pod 就一直挂着；控制器一回来，马上补完备份并放行。

把缩容半路死掉，和删除时控制器在不在的两条过程放在一张图里走一遍。先留在「缩容半路死掉」，点「下一步」看笔记卡片怎样搬进 `diary-0`、控制器重启后怎样认出记号跳过重复搬运；再切到「删除与 finalizer」，对比控制器在与不在时的两条结果：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/operator)

先猜一下：如果把 `diary` 和控制器一起卸载时，先把控制器删掉，再去删 CRD，会发生什么？

1. CRD 立刻删掉，只是 `diary` 的 Pod 变成孤儿留下来
2. CRD 会卡在 Terminating，因为删 CRD 前要先清完所有 NoteBook，而 `diary` 的 finalizer 没人划掉
3. API Server 会自动清空所有对象上的 finalizer，强制删掉 CRD

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

CRD 自己也带着 `customresourcecleanup.apiextensions.k8s.io` 保护，必须等名下所有自定义对象都彻底删干净才放行。先拆了控制器，`diary` 没人划掉 finalizer，CRD 就跟着一起卡死。

</details>

## 权限有多大，以及什么时候不该写

先查一眼我们给这个控制器开了多大权限，再演示刚才猜过的「拆错次序」：

```console
[node-1]$ for v in "create sts -n demo" "delete sts -n demo" "get secrets -n demo" "list pods -n kube-system"; do echo "$v: $(kubectl auth can-i $v --as=system:serviceaccount:demo:notebook-operator)"; done
create sts -n demo: yes
delete sts -n demo: no
get secrets -n demo: no
list pods -n kube-system: no
```

它只在 `demo` 命名空间里用普通 `Role` 拿到最小权限，连删除 StatefulSet 的权都没有（删除交给垃圾回收），也读不到 Secret、碰不到 `kube-system`。

但别因此低估它的权力。<strong>只要控制器有权在命名空间里建 Pod 或 StatefulSet，哪怕自己不能读 Secret，也能在 Pod 里挂载该命名空间的任何 Secret、借用那里的 ServiceAccount。</strong>

这一点在鉴权那一课讲过。不少现成 Operator 动辄要求全集群 `ClusterRole`，装之前一定要审权限清单，能限定命名空间绝不给全集群。

最后看一眼卸载次序反了的真实后果。重造 diary 后先删掉控制器，再删 CRD：

```console
[node-1]$ kubectl delete cm diary-final; kubectl apply -f diary.yaml; for i in $(seq 60); do [ "$(kubectl get nb diary -o jsonpath={.status.readyReplicas})" = 3 ] && break; sleep 1; done; kubectl delete -f deploy.yaml; timeout 8 kubectl delete crd notebooks.atlas.example.com; echo 退出码 $?; kubectl get crd notebooks.atlas.example.com -o json | jq -c ".metadata.finalizers, (.status.conditions[] | select(.type==\"Terminating\") | {status, reason, message})"; kubectl get nb diary -o json | jq -c "{deletionTimestamp: .metadata.deletionTimestamp, finalizers: .metadata.finalizers}"
configmap "diary-final" deleted from demo namespace
notebook.atlas.example.com/diary created
serviceaccount "notebook-operator" deleted from demo namespace
role.rbac.authorization.k8s.io "notebook-operator" deleted from demo namespace
rolebinding.rbac.authorization.k8s.io "notebook-operator" deleted from demo namespace
deployment.apps "notebook-operator" deleted from demo namespace
customresourcedefinition.apiextensions.k8s.io "notebooks.atlas.example.com" deleted
退出码 124
["customresourcecleanup.apiextensions.k8s.io"]
{"status":"True","reason":"InstanceDeletionInProgress","message":"CustomResource deletion is in progress"}
{"deletionTimestamp":"2026-12-25T23:21:42Z","finalizers":["atlas.example.com/final-backup"]}
[node-1]$ kubectl patch nb diary --type=merge -p '{"metadata":{"finalizers":null}}'; sleep 3; kubectl get crd; kubectl get cm diary-final
notebook.atlas.example.com/diary patched
No resources found
Error from server (NotFound): configmaps "diary-final" not found
```

CRD 卡在 `InstanceDeletionInProgress`，直到我们手工把 diary 的 finalizers 清空才解开，代价是 `diary-final` 没了，收尾动作被直接跳过。正确的卸载次序永远是：先删自定义对象、等它们清空、再删 CRD、最后删控制器。

为了简单，这个小程序只跑 1 个副本，发布策略设成 `strategy: Recreate`，升级时先停旧的、再起新的，避免两个控制器同时动手；生产多副本还要打开选主（机制同控制面选主那一课的 Lease）并按需配准入 Webhook，本课未实测。

学完写法，更重要的问题是：什么时候不该写 Operator？

- 只是给几份 YAML 套不同环境的参数：用 Helm 或 Kustomize 就够，没有需要持续盯着的事。
- 内置对象已经够用：无状态服务用 Deployment，定时备份用 CronJob。
- 社区已有成熟方案：先去 OperatorHub 看看，别重复造轮子。

判断标准很朴素：翻开你们团队的值班手册，看有没有「先做 A、检查状态、再做 B」这种必须看着实时状态推进的步骤。没有，就不该背上一套额外代码、CRD 版本和集群权限的长期债。

## 总结

Operator 的骨架并不新鲜：它就是一张自定义对象，配上一个和内置控制器同源的对账循环。331 行代码能稳稳扛住重跑七遍、409 冲突和半路崩溃，靠的是不记进度、每次从现状推导下一步，以及每一步都能认出「已经做过」。

把值班经验写进代码的同时，也背上了新的边界：搬完与缩掉之间若有空隙会丢新写入，finalizer 在控制器缺席时会卡住对象甚至卡住 CRD，能建 Pod 的控制器在命名空间里权力极大。

CRD 和 Operator 扩展的是控制面，让集群学会管新对象。应用跑起来后，请求在 Pod 之间来来去去，加密、重试、观测如果每份业务代码各写一遍，迟早改不动。

能不能不改业务代码，在进程外面把流量接管下来？下一课，我们看服务网格的 Sidecar。

## 换个地方想一想

某团队写了一个数据库 Operator，在删除实例前用 finalizer 把最后一份数据快照传到对象存储。某天运维想彻底下线这套系统，先卸载了 Operator 的 Deployment，随后发现数据库对象和 CRD 都卡在 Terminating。此时最稳妥的做法是？

1. 直接用 patch 清空所有数据库对象的 finalizers，让它们立刻消失
2. 先把 Operator 重新部署起来，让它完成最后快照并自动划掉 finalizer，等对象清空后再删 CRD，最后卸载 Operator
3. 重启 kube-apiserver 和 etcd，强制回收卡住的 CRD

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

控制器回来后，会自动发现带有 deletionTimestamp 的对象，执行完最后快照并安全摘掉 finalizer，既解开卡死又保住数据。直接清空 finalizers 会跳过快照，只适合已经确认不需要收尾时的最后手段；重启控制面不会改变 etcd 里已经写上的 finalizers。

</details>

## 来源

2026-12-26 实测，Kubernetes v1.34.10，controller-runtime v0.22.5，client-go v0.34.3。全部命令取自同一次会话，次序与课文一致；etcd Operator v0.3.0 只有源码依据、未实际运行，多副本选主与准入 Webhook 未实测，正文已标明。实验集群已使用文档网段，未做地址替换。源码引自 Kubernetes v1.34.10、controller-runtime v0.22.5 与 etcd-operator v0.3.0，省略处用「// ……」标出。

- [Operator pattern](<https://v1-34.docs.kubernetes.io/docs/concepts/extend-kubernetes/operator/>)：Operator 的定位、典型职责与使用边界
- [Finalizers](<https://v1-34.docs.kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/>)：删除保护的两阶段流程
- [Garbage Collection](<https://v1-34.docs.kubernetes.io/docs/concepts/architecture/garbage-collection/>)：ownerReferences 与垃圾回收清理子对象
- [OperatorHub](<https://operatorhub.io/>)：现成开源 Operator 目录
- [Kubernetes v1.34.10 stateful\_set.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/statefulset/stateful_set.go#L432-L473>)：内置 StatefulSet 控制器的队列处理与按名查缓存
- [controller-runtime v0.22.5 controller.go](<https://github.com/kubernetes-sigs/controller-runtime/blob/v0.22.5/pkg/internal/controller/controller.go#L460-L494>)：Reconcile 出错退避、RequeueAfter 与 Forget 逻辑
- [controller-runtime v0.22.5 controllerutil.go](<https://github.com/kubernetes-sigs/controller-runtime/blob/v0.22.5/pkg/controller/controllerutil/controllerutil.go#L320-L354>)：CreateOrUpdate 的 DeepEqual 对比与零写入幂等
- [etcd-operator v0.3.0 etcdcluster\_controller.go](<https://github.com/etcd-io/etcd-operator/blob/v0.3.0/internal/controller/etcdcluster_controller.go#L645-L682>)：生产 Operator 一次只扩缩一个成员与按最大序号缩容
- [etcd-operator v0.3.0 etcdmember.go](<https://github.com/etcd-io/etcd-operator/blob/v0.3.0/internal/controller/etcdmember.go#L389-L443>)：learner 加入、崩溃后幂等重入与升级投票成员

上一篇：[CRD：给 API 增加一种对象](crd.md) · 下一篇：[服务网格：Sidecar 怎样接管流量](mesh-dataplane.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
