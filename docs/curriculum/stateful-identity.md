# 有身份的应用：StatefulSet、稳定身份与边界

第七部分 配置、数据与变更

数据库的三个副本不能互相顶替：每个有自己的名字、域名和专属磁盘。StatefulSet 怎样守住这份身份，机器断网时为什么宁可卡住也不自动补，它的边界又在哪里？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/stateful-identity) · 约 27 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们让一块持久盘脱离了单台机器，Pod 删掉重建也能把数据接回来。但那是单副本的情形。换成三个副本的 Deployment，麻烦马上就来。

第五部分讲过，Deployment 背后是一个不停看差额、补差额的循环。从这一课起会接连遇到几种新的工作负载，循环还是那个循环，换的是补的时候守什么规矩。

Deployment 守的规矩最松。它把所有副本都看成一模一样、可以随时互换的工人：随机起名、共享同一份模板、谁坏了随便补一个新名字的替补。

对于无状态的 notes 接口，这正好合适；但对于数据库或分布式存储，三个副本各存不同的分片或者分担主从角色，谁也不能随便顶替谁。

如果拿 Deployment 去管三副本数据库，麻烦会接连出现：它们共用一张 PVC 会直接抢盘；Pod 一重建名字就换了，其他成员认不出新来的是几号；主节点还没起来，从节点一窝蜂同时启动也会互相找不到对方。

Kubernetes 专门为这类「有身份的应用」准备了 StatefulSet。

为了贴近真实场景，本课把上一课的教学 CSI 驱动铺到了全部三台节点（StorageClass 叫 local-disk，每块盘落在对应节点本地，和自带本地盘的数据库行为一致；同样只用于演示真实 CSI 流程，生产环境不要用这个教学驱动存数据）。

我们先准备两套应用：一套 3 副本的 StatefulSet notes，配一个 `clusterIP: None` 的 Headless Service，以及 `volumeClaimTemplates` 为每个副本各申领一张 100Mi 的 PVC；另一套 2 副本的普通 Deployment web 作为对照组。

注意清单里有一行为了缩短实验等待而改小的参数：把节点失联后的驱逐等待 `tolerationSeconds` 从 Kubernetes 默认的 300 秒改成了 10 秒，后面让机器失联时，我们会特别对照这个默认值。

```yaml
apiVersion: v1
kind: Service
metadata: {name: notes, namespace: demo}
spec: {clusterIP: None, selector: {app: notes}, ports: [{port: 8080}]}   # headless：给每个 Pod 一个名字
---
apiVersion: apps/v1
kind: StatefulSet
metadata: {name: notes, namespace: demo}
spec:
  serviceName: notes
  replicas: 3
  selector: {matchLabels: {app: notes}}
  template:
    metadata: {labels: {app: notes}}
    spec:
      terminationGracePeriodSeconds: 5
      affinity: {podAntiAffinity: {requiredDuringSchedulingIgnoredDuringExecution: [{topologyKey: kubernetes.io/hostname, labelSelector: {matchLabels: {app: notes}}}]}}   # 把三个副本打散到三台节点（反亲和，第八部分细讲）
      tolerations: [{key: node.kubernetes.io/unreachable, operator: Exists, effect: NoExecute, tolerationSeconds: 10}]   # 默认 300，为了少等
      containers:
      - name: notes
        image: docker.io/library/notes:v2
        env: [{name: NOTES_DIR, value: /data}, {name: NOTES_TITLE, value: "旧版"}]
        readinessProbe: {httpGet: {path: /ready, port: 8080}, periodSeconds: 1}
        volumeMounts: [{name: data, mountPath: /data}]
  volumeClaimTemplates:                                                  # 每个 Pod 各要一块盘
  - metadata: {name: data}
    spec: {storageClassName: local-disk, accessModes: [ReadWriteOnce], resources: {requests: {storage: 100Mi}}}
```

## 编号建仓、固定域名与专属磁盘

同时提交 StatefulSet `notes` 和对照 Deployment `web`，并用脚本 `watch.sh` 记下每个 `notes` Pod 状态变化的时间（存进 `w.txt`）：

```console
[node-1]$ kubectl apply -f notes.yaml -f web.yaml; kubectl rollout status sts notes --timeout=90s | tail -1
service/notes created
statefulset.apps/notes created
deployment.apps/web created
partitioned roll out complete: 3 new pods have been updated...
[node-1]$ cat w.txt
02:41:06.8  notes-0  <none>  Pending  Ready=<none>
02:41:07.8  notes-0  node-2  Pending  Ready=<none>
02:41:07.8  notes-0  node-2  Pending  Ready=False
02:41:09.1  notes-0  node-2  Running  Ready=False
02:41:18.1  notes-0  node-2  Running  Ready=True
02:41:18.1  notes-1  <none>  Pending  Ready=<none>
02:41:19.1  notes-1  node-3  Pending  Ready=<none>
02:41:19.1  notes-1  node-3  Pending  Ready=False
02:41:20.3  notes-1  node-3  Running  Ready=False
02:41:20.3  notes-1  node-3  Running  Ready=True
02:41:20.3  notes-2  <none>  Pending  Ready=<none>
02:41:21.4  notes-2  node-1  Pending  Ready=<none>
02:41:21.4  notes-2  node-1  Pending  Ready=False
02:41:22.3  notes-2  node-1  Running  Ready=False
02:41:22.3  notes-2  node-1  Running  Ready=True
[node-1]$ kubectl get pods -o wide | cut -c1-90; kubectl get pvc
NAME                  READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINAT
client                1/1     Running   0          28s   198.51.100.8     node-1   <none> 
notes-0               1/1     Running   0          17s   198.51.100.71    node-2   <none> 
notes-1               1/1     Running   0          5s    198.51.100.131   node-3   <none> 
notes-2               1/1     Running   0          3s    198.51.100.10    node-1   <none> 
web-565c8655f-qz8f2   1/1     Running   0          17s   198.51.100.70    node-2   <none> 
web-565c8655f-tnqdx   1/1     Running   0          17s   198.51.100.130   node-3   <none> 
NAME           STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
data-notes-0   Bound    pvc-5425f1f8-8268-45a5-a36f-6f1ef0fd22fc   100Mi      RWO            local-disk     <unset>                 17s
data-notes-1   Bound    pvc-dfe76771-e873-4fc1-8150-4bc981367f28   100Mi      RWO            local-disk     <unset>                 5s
data-notes-2   Bound    pvc-1d0588a3-8855-4414-9d0d-b60359831ab8   100Mi      RWO            local-disk     <unset>                 3s
```

对照看时间线和清单：

第一，创建严格有序。02:41:18.1 `notes-0` 变成 `Ready=True`，同一刻 `notes-1` 才出现；02:41:20.3 `notes-1` 就绪，`notes-2` 才出现。而 `web` 的两个 Pod 名字带随机后缀，同一时间一起拉起。

第二，三张 PVC 的名字是按固定公式拼出来的：`data-notes-0`、`data-notes-1`、`data-notes-2`（模板名 + StatefulSet 名 + 编号）。每个副本的盘靠这个固定命名规则认主。

第三，有了 `serviceName: notes` 指向的 Headless Service，每个副本还获得了一条独立域名 `<Pod名>.<Service名>`。从 `client` Pod 分别指名往 0、1、2 号写字并查询 DNS：

```console
[node-1]$ for i in 0 1 2; do kubectl exec client -- curl -s -d "我是 $i 号" http://notes-$i.notes:8080/; done; for i in 0 1 2; do kubectl exec client -- curl -s http://notes-$i.notes:8080/ | tail -1; done; kubectl exec client -- nslookup -type=a notes-0.notes.demo.svc.cluster.local | tail -3
我是 0 号
我是 1 号
我是 2 号
Name:	notes-0.notes.demo.svc.cluster.local
Address: 198.51.100.71
```

通过 `notes-0.notes` 访问，请求就固定落到 0 号副本的盘上，不会像普通 ClusterIP Service 那样随机打散。

## 删掉 0 号、缩容再扩容与 partition 灰度

现在验证这份身份到底稳不稳。我们分别删掉 `notes-0` 和一个 `web` Pod，看补回来的长什么样：

```console
[node-1]$ kubectl get pod notes-0 -o wide | cut -c1-80; kubectl delete pod notes-0; kubectl wait --for=condition=Ready pod notes-0 --timeout=60s; kubectl get pod notes-0 -o wide | cut -c1-80; kubectl exec client -- curl -s http://notes-0.notes:8080/ | tail -1
NAME      READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED 
notes-0   1/1     Running   0          20s   198.51.100.71   node-2   <none>    
pod "notes-0" deleted from demo namespace
pod/notes-0 condition met
NAME      READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED 
notes-0   1/1     Running   0          10s   198.51.100.72   node-2   <none>    
我是 0 号
[node-1]$ P=$(kubectl get pod -l app=web -o name | head -1); echo $P; kubectl delete $P > /dev/null; sleep 3; kubectl get pods -l app=web
pod/web-565c8655f-qz8f2
NAME                  READY   STATUS    RESTARTS   AGE
web-565c8655f-kjllj   1/1     Running   0          4s
web-565c8655f-tnqdx   1/1     Running   0          36s
```

notes-0 重建后，名字仍是 notes-0，域名仍是 `notes-0.notes`，盘仍是 `data-notes-0`，读出来的仍是「我是 0 号」。

唯一变了的是 Pod IP（从 `.71` 变成 `.72`）。所以有状态集群里的成员互相配置地址时，必须记域名，不要写死 Pod IP。

对照组的 `web-565c8655f-qz8f2` 删掉后，补上来的是毫无关系的随机新名字 `web-565c8655f-kjllj`。

接着把 notes 从 3 副本缩到 1 副本，再扩回 3 副本，看删掉的副本对应的盘去哪了：

```console
[node-1]$ kubectl scale sts notes --replicas=1; sleep 14; kubectl get pods -l app=notes; kubectl get pvc
statefulset.apps/notes scaled
NAME      READY   STATUS    RESTARTS   AGE
notes-0   1/1     Running   0          30s
NAME           STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
data-notes-0   Bound    pvc-5425f1f8-8268-45a5-a36f-6f1ef0fd22fc   100Mi      RWO            local-disk     <unset>                 51s
data-notes-1   Bound    pvc-dfe76771-e873-4fc1-8150-4bc981367f28   100Mi      RWO            local-disk     <unset>                 39s
data-notes-2   Bound    pvc-1d0588a3-8855-4414-9d0d-b60359831ab8   100Mi      RWO            local-disk     <unset>                 37s
[node-1]$ kubectl scale sts notes --replicas=3; kubectl rollout status sts notes --timeout=90s | tail -1; kubectl exec client -- curl -s http://notes-2.notes:8080/ | tail -1
statefulset.apps/notes scaled
partitioned roll out complete: 3 new pods have been updated...
我是 2 号
```

缩容按最大编号倒着停，最后留下 notes-0，但三张 PVC 默认一张也不会删。

扩回 3 副本后，notes-2 按名字重新接上 `data-notes-2`，之前写的「我是 2 号」完整回来。这种设计为了防误操作丢数据，代价是长期缩容后闲置盘需要人清理（也可以通过 `persistentVolumeClaimRetentionPolicy` 配置自动回收）。

更新版本时，StatefulSet 还支持一项灰度开关：`partition`。把它设成 2，意思是「编号小于 2 的副本先不动，只更新编号大于等于 2 的」。

我们设 `partition: 2` 后把标题从「旧版」改成「新版」，确认 2 号没问题后再把 `partition` 改回 0：

```console
[node-1]$ kubectl patch sts notes -p "{\"spec\":{\"updateStrategy\":{\"rollingUpdate\":{\"partition\":2}}}}"; kubectl set env sts/notes NOTES_TITLE=新版; sleep 12; for i in 0 1 2; do echo "$i 号：$(kubectl exec client -- curl -s http://notes-$i.notes:8080/ | head -1)"; done
statefulset.apps/notes patched
statefulset.apps/notes env updated
0 号：# 旧版
1 号：# 旧版
2 号：# 新版
[node-1]$ kubectl patch sts notes -p "{\"spec\":{\"updateStrategy\":{\"rollingUpdate\":{\"partition\":0}}}}"; sleep 32; grep -E "正在删除|Ready=True" w.txt; for i in 0 1 2; do echo "$i 号：$(kubectl exec client -- curl -s http://notes-$i.notes:8080/ | head -1)"; done
statefulset.apps/notes patched
02:42:14.4  notes-0  node-2  Running  Ready=True
02:42:14.4  notes-1  node-3  Running  Ready=True
02:42:14.4  notes-2  node-1  Running  Ready=True
02:42:15.9  notes-1  node-3  Running  Ready=True  正在删除
02:42:16.1  notes-1  node-3  Succeeded  Ready=False  正在删除
02:42:17.5  notes-1  node-3  Running  Ready=True
02:42:17.5  notes-0  node-2  Running  Ready=True  正在删除
02:42:17.6  notes-0  node-2  Succeeded  Ready=False  正在删除
02:42:19.3  notes-0  node-2  Running  Ready=True
0 号：# 新版
1 号：# 新版
2 号：# 新版
```

看 `w.txt` 的时刻：放开 `partition: 0` 后，先删 1 号，等 02:42:17.5 1 号新 Pod 就绪，同一刻才开始删 0 号。更新是从最大编号倒着来的。很多主从架构习惯把 0 号当主节点，这样它就会最后一个被动到。

看一眼控制器源码 `pkg/controller/statefulset/stateful_set_control.go`，倒序循环到 `updateMin`（即 `partition`）为止的逻辑非常直白：

`pkg/controller/statefulset/stateful_set_control.go:726-746`（Kubernetes v1.34.10）

```go
	// we compute the minimum ordinal of the target sequence for a destructive update based on the strategy.
	updateMin := 0
	if set.Spec.UpdateStrategy.RollingUpdate != nil {
		updateMin = int(*set.Spec.UpdateStrategy.RollingUpdate.Partition)
	}
	// we terminate the Pod with the largest ordinal that does not match the update revision.
	for target := len(replicas) - 1; target >= updateMin; target-- {

		// delete the Pod if it is not already terminating and does not match the update revision.
		if getPodRevision(replicas[target]) != updateRevision.Name && !isTerminating(replicas[target]) {
			logger.V(2).Info("Pod of StatefulSet is terminating for update",
				"statefulSet", klog.KObj(set), "pod", klog.KObj(replicas[target]))
			if err := ssc.podControl.DeleteStatefulPod(set, replicas[target]); err != nil {
				if !errors.IsNotFound(err) {
					return &status, err
				}
			}
			status.CurrentReplicas--
			return &status, err
		}

```

顺带提一句后续版本的扩展：Kubernetes v1.37 起 `maxUnavailable` 默认开启允许一次滚动更新多个副本，v1.38 新增了先全停再建的 `Recreate` 更新策略，但默认的逐个倒序行为保持不变。

## 一台机器失联时，为什么 StatefulSet 宁可卡住也不补

现在来到 StatefulSet 最容易让新手困惑、值班时也最危险的一幕：运行着 `notes-1` 和一个 `web` Pod 的 node-3 突然和 node-1 控制面失联了。

先猜一下：node-3 在 02:42:53 与控制面断网，但节点本身和上面的进程并没有停。等 node-3 变成 NotReady 并过了驱逐等待期后，`web` 和 `notes-1` 会怎样？

1. 两者都会在 node-2 上迅速补出一个新 Pod 恢复服务
2. `web` 会在 node-2 上立刻补出新 Pod，`notes-1` 会一直停在 `Terminating` 不建替补，直到确认旧 Pod 消失
3. 两者都会一直停在 `Terminating` 等网络恢复

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

控制面区分不了「节点断电」和「网线断了」。`web` 可以多跑一份，所以 Deployment 马上补位；但 StatefulSet 必须保证同一时刻最多只有一个 `notes-1`，在没收到旧 Pod 确实退出的汇报前，绝不另建新副本。

</details>

我们在 node-3 上用 `lost.sh 120` 通过 nftables 丢弃它与控制面 node-1（192.0.2.11）的所有通信，120 秒后自动恢复。中途（02:44:33）在 node-1 看集群状态，02:44:34 直接在 node-3 看 `notes-1` 进程（118493）活没活着，最后汇总整个过程的时间线：

```console
[node-3]$ date +%T; bash lost.sh 120
02:42:53
[node-1]$ date +%T; kubectl get nodes; kubectl get pods -o wide -l "app in (notes,web)" | cut -c1-95
02:44:33
NAME     STATUS     ROLES           AGE     VERSION
node-1   Ready      control-plane   5h38m   v1.34.10
node-2   Ready      <none>          5h36m   v1.34.10
node-3   NotReady   <none>          5h36m   v1.34.10
NAME                  READY   STATUS        RESTARTS   AGE     IP               NODE     NOMINA
notes-0               1/1     Running       0          2m15s   198.51.100.74    node-2   <none>
notes-1               1/1     Terminating   0          2m17s   198.51.100.133   node-3   <none>
notes-2               1/1     Running       0          2m30s   198.51.100.12    node-1   <none>
web-565c8655f-ghlcz   1/1     Running       0          38s     198.51.100.75    node-2   <none>
web-565c8655f-kjllj   1/1     Running       0          2m55s   198.51.100.73    node-2   <none>
web-565c8655f-tnqdx   1/1     Terminating   0          3m27s   198.51.100.130   node-3   <none>
[node-3]$ date +%T; ps -o pid,etime,comm -p 118493
02:44:34
    PID     ELAPSED COMMAND
 118493       02:17 notes
[node-1]$ cat n.txt | cut -c1-60; cat w.txt
...
02:42:50  node-3   Ready   <none>   5h35m   v1.34.10
02:43:45  node-3   NotReady   <none>   5h35m   v1.34.10
...
02:44:53  node-3   NotReady   <none>   5h37m   v1.34.10
02:45:03  node-3   Ready      <none>   5h37m   v1.34.10
...
02:43:45.5  web-565c8655f-tnqdx  node-3  Running  Ready=False
02:43:45.6  notes-1  node-3  Running  Ready=False
02:43:55.6  notes-1  node-3  Running  Ready=False  正在删除
02:43:55.6  web-565c8655f-tnqdx  node-3  Running  Ready=False  正在删除
02:43:55.6  web-565c8655f-ghlcz  <none>  Pending  Ready=<none>
02:43:55.6  web-565c8655f-ghlcz  node-2  Pending  Ready=<none>
02:43:55.6  web-565c8655f-ghlcz  node-2  Pending  Ready=False
02:43:56.5  web-565c8655f-ghlcz  node-2  Running  Ready=True
02:44:53.4  web-565c8655f-tnqdx  node-3  Running  Ready=True  正在删除
02:44:53.5  notes-1  node-3  Running  Ready=True  正在删除
02:44:53.7  notes-1  node-3  Succeeded  Ready=False  正在删除
02:44:53.7  web-565c8655f-tnqdx  node-3  Succeeded  Ready=False  正在删除
02:44:54.1  notes-1  <none>  Pending  Ready=<none>
02:45:03.6  notes-1  node-3  Pending  Ready=<none>
02:45:03.6  notes-1  node-3  Pending  Ready=False
02:45:04.8  notes-1  node-3  Running  Ready=False
02:45:04.9  notes-1  node-3  Running  Ready=True
```

对着时间一行一行读：

- 02:42:53 断网；52 秒后（02:43:45）控制面收不到 node-3 心跳，标记 NotReady，两个 Pod 同时变为未就绪，Service 立刻摘流。
- 又过 10 秒（02:43:55，实验里改短的驱逐等待；默认是 300 秒，加上心跳超时总共约 6 分钟），控制面给两个 Pod 打上删除时间戳。web 的控制器不管旧的走没走，1 秒后（02:43:56.5）就在 node-2 上补齐了新 Pod `web-565c8655f-ghlcz`。
- 但 notes-1 一直停在 Terminating。02:44:34 直接在 node-3 上查进程，118493 还在稳稳运行，已经跑了 2 分 17 秒。
- 直到 02:44:53 网络恢复，node-3 上的 kubelet 才收到删除指令停掉旧进程，旧对象消失后新的 notes-1 才被建出来，并在 02:45:04.9 重新就绪。

这里还要说明一个细节：本实验用的本地盘绑在 node-3 上，但 notes-1 卡在 Terminating 不是因为盘，换成可以跨节点漂移的云盘也一样。

翻开 StatefulSet 控制器的源码，只要发现同名 Pod 正在终止，控制器就立刻返回、不往下推进：

`pkg/controller/statefulset/stateful_set_control.go:468-484`（Kubernetes v1.34.10）

```go
	// If we find a Pod that is currently terminating, we must wait until graceful deletion
	// completes before we continue to make progress.
	if isTerminating(replicas[i]) && monotonic {
		logger.V(4).Info("StatefulSet is waiting for Pod to Terminate",
			"statefulSet", klog.KObj(set), "pod", klog.KObj(replicas[i]))
		return true, nil
	}

	// If we have a Pod that has been created but is not running and ready we can not make progress.
	// We must ensure that all for each Pod, when we create it, all of its predecessors, with respect to its
	// ordinal, are Running and Ready.
	if !isRunningAndReady(replicas[i]) && monotonic {
		logger.V(4).Info("StatefulSet is waiting for Pod to be Running and Ready",
			"statefulSet", klog.KObj(set), "pod", klog.KObj(replicas[i]))
		return true, nil
	}

```

<strong>机器断电和网线断了在控制面看来一模一样。</strong> 如果此时另起一个 notes-1，而旧进程还在 node-3 上活着，集群里就会同时出现两个 1 号往同一份业务数据里写。

因此值班时看到 StatefulSet Pod 卡在 Terminating，千万不要一上来就 `--force --grace-period=0` 强删。

污点是贴在节点上的特殊标记，这里用来告诉控制面节点已确认停机、可以安全释放卷并重建 Pod（污点机制在下一课和第八部分细讲）。必须先通过机房管理口或云控制台确认节点真的关机或电源切断，再给节点打上 `node.kubernetes.io/out-of-service` 污点（或再强制删除 Pod）让系统安全重建。

下面这张互动图包含两个场景：先看「删掉 0 号」里名字、域名、PVC 怎样原封不动跟着回来，再切换到「node-3 失联」对照 `web` 和 `notes-1` 在实测时间线上的分叉。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/stateful-identity)

## StatefulSet 的边界：它不懂业务，引出 Operator

既然 StatefulSet 给了稳定名字、专属磁盘、有序启停和防脑裂保护，那把数据库放进 StatefulSet 是不是就能随便扩缩容了？

我们把刚才的 notes 和 web 清掉，换一套真实的三节点 etcd（3.6.5-0）跑在 StatefulSet 里。

清单里设了 `podManagementPolicy: Parallel`，因为三节点 etcd 必须同时启动互相握手才能凑够多数，不能一个一个等。先写入一条键值 `lesson=42` 验证读写正常，再直接执行 `kubectl scale sts etcd --replicas=1`：

```console
[node-1]$ kubectl apply -f etcd.yaml; kubectl rollout status sts etcd --timeout=90s | tail -1; sleep 3; kubectl exec etcd-0 -- etcdctl put lesson 42; kubectl exec etcd-2 -- etcdctl get lesson; kubectl exec etcd-0 -- etcdctl member list -w table
service/etcd created
statefulset.apps/etcd created
partitioned roll out complete: 3 new pods have been updated...
OK
lesson
42
+------------------+---------+--------+-------------------------+-------------------------+------------+
|        ID        | STATUS  |  NAME  |       PEER ADDRS        |      CLIENT ADDRS       | IS LEARNER |
+------------------+---------+--------+-------------------------+-------------------------+------------+
| 63cdb3774b98cc2e | started | etcd-2 | http://etcd-2.etcd:2380 | http://etcd-2.etcd:2379 |      false |
| 69691ed70da97612 | started | etcd-0 | http://etcd-0.etcd:2380 | http://etcd-0.etcd:2379 |      false |
| 7e44220b60d58d6a | started | etcd-1 | http://etcd-1.etcd:2380 | http://etcd-1.etcd:2379 |      false |
+------------------+---------+--------+-------------------------+-------------------------+------------+
[node-1]$ kubectl scale sts etcd --replicas=1; sleep 45; kubectl get sts etcd; kubectl get pods -l app=etcd; kubectl exec etcd-0 -- etcdctl --command-timeout=5s get lesson; kubectl exec etcd-0 -- etcdctl member list
statefulset.apps/etcd scaled
NAME   READY   AGE
etcd   1/1     53s
NAME     READY   STATUS    RESTARTS   AGE
etcd-0   1/1     Running   0          53s
Error: context deadline exceeded
command terminated with exit code 1
Error: context deadline exceeded
command terminated with exit code 1
[node-1]$ kubectl scale sts etcd --replicas=3; kubectl rollout status sts etcd --timeout=90s | tail -1; sleep 5; kubectl exec etcd-0 -- etcdctl get lesson
statefulset.apps/etcd scaled
partitioned roll out complete: 3 new pods have been updated...
lesson
42
```

缩到 1 副本后，StatefulSet 显示 1/1，etcd-0 状态是 `1/1 Running`，看起来风平浪静。可一执行 `etcdctl get lesson`，请求超时失败。

因为 etcd-0 账本里还记着「这个集群一共有三个成员」，现在只剩它自己，凑不够多数派（至少两个），拒绝提供读写服务。

正确的缩容必须先调 etcd 接口把退出的成员正式移出成员列表，再停 Pod。扩回 3 副本后，三个老成员带着原来的盘和身份回来重新凑够多数，42 才又读了出来。

这就是 StatefulSet 的清晰边界：<strong>它只懂通用基础设施层的编号命名、专属 PVC 和有序操作，不懂里面跑的到底是 MySQL、Kafka 还是 etcd。</strong>

像成员增删、主从切换、冷热备份这类与具体数据库绑定的运维动作，需要把领域知识写成专门的自定义控制器，这一层叫做 Operator（Raft 为什么需要多数派，第八部分专门讲；控制器和 Operator 的原理也在第八、九部分展开）。

## 总结

StatefulSet 为不可互换的副本提供三项稳定契约：按序号拼出的名字、由 Headless Service 提供的固定域名，以及按模板一一绑定的专属 PVC；重建后这三项不变，只有 Pod IP 会变。

创建从 0 号依次向前推进，缩容与更新从最大编号倒序执行，借 `partition` 可以只放行高编号副本做灰度，且缩容默认不删 PVC 以免丢数据。

节点失联时 StatefulSet 故意把 Pod 停在 Terminating 而不另起替补，是宁可暂时少一份也决不允许同一编号双写数据的保护机制；同时它不懂应用内部的一致性协议，真正管好数据库扩缩容和主从切换需要上一层的 Operator。

到这里，长跑型服务不管有没有身份都有了归宿。不过集群里还有另外两类截然不同的工作：一类像网络插件和日志采集器，要求每台机器上都必须恰好跑一份；另一类像数据清洗和定时备份，要求跑完就退出而不是一直占着资源。下一课我们来看 DaemonSet、Job 和 CronJob。

## 换个地方想一想

生产环境三节点 StatefulSet `db` 中，`db-1` 所在的物理机突然网络失联，过了默认驱逐等待时间后 `db-1` 一直停在 `Terminating` 状态。下面哪种处置顺序最安全？

1. 立刻执行 `kubectl delete pod db-1 --force --grace-period=0` 让它尽快在别的节点重建
2. 先通过机房管理口或云控制台确认该物理机确实已经关机或断电，再给节点加 `node.kubernetes.io/out-of-service` 污点或强制删除 `db-1`
3. 把 StatefulSet 缩容到 1 再扩容回 3

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

控制面分不清机器断电还是断网。若旧机器上的 `db-1` 进程其实还在跑，未确认关机就强制删除会导致集群里同时出现两个 `db-1` 争抢身份或写坏数据。必须先确认节点已停止运行再介入。

</details>

## 来源

2026-12-26 实测，同一次会话（02:41:03 至 02:48:01）；Kubernetes v1.34.10，三节点均安装教学 CSI 驱动 local-disk，驱逐容忍时间由默认 300 秒缩短为 10 秒以便观察；实验 7 使用 etcd 3.6.5-0。

- [StatefulSets (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/controllers/statefulset/>)：StatefulSet 稳定身份、有序启停、partition 灰度与限制官方文档
- [Force Delete StatefulSet Pods (v1.34)](<https://v1-34.docs.kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/>)：节点失联时为何不自动重建以及强制删除前的安全前提
- [Non-Graceful Node Shutdown (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#non-graceful-node-shutdown>)：node.kubernetes.io/out-of-service 污点协助节点异常关机后安全释放卷与重建 Pod
- [stateful\_set\_control.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/statefulset/stateful_set_control.go#L468-L484>)：StatefulSet 控制器遇 Terminating 或未就绪副本即暂停推进的源码
- [stateful\_set\_control.go partition (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/statefulset/stateful_set_control.go#L726-L746>)：StatefulSet 按编号倒序滚动更新直至 partition 下限的源码

上一篇：[持久卷与 CSI：让存储脱离单台机器](pvc-csi.md) · 下一篇：[每台一个与跑完就走：DaemonSet、Job 与 CronJob](daemon-job.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
