# 滚动发布：新旧交替，不丢请求，坏版本停在半路

<a id="滚动发布"></a>
<a id="步骤-1建立带就绪探针的基线"></a>
<a id="步骤-2触发更新观察新旧-replicaset"></a>
<a id="步骤-3核对可用下限与端点切换"></a>
<a id="步骤-4制造就绪失败观察发布停滞"></a>
<a id="步骤-5按证据回滚并验证业务"></a>
<a id="滚动更新的算术与时序"></a>
<a id="停滞判断回滚决策与验证"></a>
<a id="真实反例服务仍回包但发布停滞k8s-rollout-stall"></a>

第七部分 配置、数据与变更

点下发布以后，新旧副本按什么算式此消彼长？怎样做到升级期间一个请求都不丢，遇到起不来或几秒后才崩的坏版本又怎么挡住？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/rollout) · 约 23 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们看齐了五种工作负载背后的同一套控制循环。现在回到生产里用得最频繁的 Deployment，把一次发布从头到尾拆开。

在线上给业务发新版本，最怕两件事：一是把老的停掉换新的，期间请求全部报错；二是新版本有缺陷，一口气把线上所有好副本全换掉，整站跟着瘫痪。

Deployment 的默认解法叫滚动发布（RollingUpdate）：它不是原地修改老容器，而是同时维持新旧两个 ReplicaSet，一个慢慢加、一个慢慢减。

下面这份 4 副本的 notes 清单里，藏着让滚动发布既稳又不丢请求的几条关键设置：

```yaml
apiVersion: v1
kind: Service
metadata: {name: notes, namespace: demo}
spec: {selector: {app: notes}, ports: [{port: 80, targetPort: 8080}]}
---
apiVersion: apps/v1
kind: Deployment
metadata: {name: notes, namespace: demo}
spec:
  replicas: 4
  minReadySeconds: 3                 # 就绪后再稳 3 秒才算数
  progressDeadlineSeconds: 20        # 20 秒没有进展就报告（默认 600）
  strategy: {rollingUpdate: {maxSurge: 25%, maxUnavailable: 25%}}     # 这就是默认值
  selector: {matchLabels: {app: notes}}
  template:
    metadata: {labels: {app: notes}}
    spec:
      containers:
      - name: notes
        image: docker.io/library/notes:v2
        env: [{name: NOTES_TITLE, value: "第一版"}]
        readinessProbe: {httpGet: {path: /ready, port: 8080}, periodSeconds: 1, failureThreshold: 1}
        lifecycle: {preStop: {sleep: {seconds: 3}}}                    # 先等 3 秒，让各台机器把它摘掉，再开始退出
```

这里 `progressDeadlineSeconds` 写成 20 秒是为了少等，Kubernetes 默认值是 600 秒。`maxSurge` 和 `maxUnavailable` 都是 25%，也就是默认值。

## 一次发布，一步一步算清副本数

先搞懂两条边界。`maxSurge` 规定新旧加在一起最多能比期望多出几个；`maxUnavailable` 规定发布期间最多允许有几个不可用。

对于 4 副本、各 25%（正好等于 1），两条红线马上就能算出来：总副本数最多 4 + 1 = 5 个，可用副本数最少 4 − 1 = 3 个。

我们在第一版跑起来之后，把环境变量 `NOTES_TITLE` 改成「第二版」，同时用脚本 `steps.sh` 盯着新旧两个 ReplicaSet（每有数字变化就打印一行：要、有、就绪、可用，其中「可用」指就绪后再稳过 `minReadySeconds` 指定的 3 秒）：

```console
[node-1]$ sed -n "/^spec:/,/maxSurge/p" notes.yaml | tail -5; kubectl apply -f notes.yaml; kubectl rollout status deploy notes | tail -1; kubectl get rs
spec:
  replicas: 4
  minReadySeconds: 3                 # 就绪后再稳 3 秒才算数
  progressDeadlineSeconds: 20        # 20 秒没有进展就报告（默认 600）
  strategy: {rollingUpdate: {maxSurge: 25%, maxUnavailable: 25%}}     # 这就是默认值
service/notes created
deployment.apps/notes created
deployment "notes" successfully rolled out
NAME              DESIRED   CURRENT   READY   AGE
notes-f6b454f77   4         4         4       13s
[node-1]$ kubectl set env deploy/notes NOTES_TITLE=第二版; kubectl rollout status deploy notes | tail -1; kubectl get rs
deployment.apps/notes env updated
deployment "notes" successfully rolled out
NAME              DESIRED   CURRENT   READY   AGE
notes-7f657c879   4         4         4       16s
notes-f6b454f77   0         0         0       32s
[node-1]$ cat s.txt
时刻         旧：要 有 就绪 可用    新：要 有 就绪 可用    合计 可用
03:04:38.8      4  4   4    4          0  0   0    0        4    4
03:04:41.3      4  4   4    4          1  0   0    0        4    4
03:04:41.3      3  4   4    4          1  0   0    0        4    4
03:04:41.3      3  4   4    4          2  0   0    0        4    4
03:04:41.4      3  4   4    4          2  1   0    0        5    4
03:04:41.4      3  3   3    3          2  1   0    0        4    3
03:04:41.4      3  3   3    3          2  2   0    0        5    3
03:04:51.0      3  3   3    3          2  2   1    0        5    3
03:04:51.7      3  3   3    3          2  2   2    0        5    3
03:04:53.0      3  3   3    3          2  2   2    1        5    4
03:04:53.0      2  3   3    3          2  2   2    1        5    4
03:04:53.0      2  3   3    3          3  2   2    1        5    4
03:04:53.0      2  2   2    2          3  2   2    1        4    3
03:04:53.0      2  2   2    2          3  3   2    1        5    3
03:04:54.0      2  2   2    2          3  3   2    2        5    4
03:04:54.0      1  2   2    2          3  3   2    2        5    4
03:04:54.0      1  2   2    2          4  3   2    2        5    4
03:04:54.0      1  1   1    1          4  3   2    2        4    3
03:04:54.1      1  1   1    1          4  4   2    2        5    3
03:04:54.1      1  1   1    1          4  4   3    2        5    3
03:04:54.7      1  1   1    1          4  4   4    2        5    3
03:04:57.0      1  1   1    1          4  4   4    4        5    5
03:04:57.0      0  1   1    1          4  4   4    4        5    5
03:04:57.0      0  0   0    0          4  4   4    4        4    4
[node-1]$ kubectl get events --field-selector reason=ScalingReplicaSet --sort-by=.lastTimestamp -o custom-columns=内容:.message | tail -8
Scaled up replica set notes-7f657c879 from 0 to 1
Scaled down replica set notes-f6b454f77 from 4 to 3
Scaled up replica set notes-7f657c879 from 1 to 2
Scaled down replica set notes-f6b454f77 from 3 to 2
Scaled up replica set notes-7f657c879 from 2 to 3
Scaled down replica set notes-f6b454f77 from 2 to 1
Scaled up replica set notes-7f657c879 from 3 to 4
Scaled down replica set notes-f6b454f77 from 1 to 0
```

从头到尾盯住最右边两列：<strong>合计从未超过 5，可用从未低于 3。</strong> 看看控制器怎样一格一格往前挪：

- 03:04:41.3 发布刚启动：总数上限 5，当前 4，先给新的加 1；接着旧的可用有 4，下限是 3，所以旧的立刻减 1 变成 3；旧的空出一个名额，新的再加 1 变成 2。
- 到 03:04:41.4 时，总数已经顶到 5、可用压到 3，两边都动不了。之后约 12 秒控制器什么也没干，一直等到第一批新 Pod 就绪再稳满 3 秒（第一批新 Pod 约 10 秒才就绪，后面的不到 1 秒）。
- 03:04:53.0 新 ReplicaSet 终于有了 1 个可用副本，总可用升回 4，于是旧的立刻减到 2、新的顺势加到 3；1 秒后第 2 个新的也可用，旧的减到 1、新的加到 4。
- 03:04:57.0 四个新副本全部稳过 3 秒变成可用，最后一个旧副本才被缩成 0。

最后事件里的八行，正是这八次「加一个、减一个」的完整脚印。注意 `maxSurge` 只统计还没被删除的对象，正在优雅退出中的旧 Pod 不计入总数，所以短时间内节点上实际占用的资源可能略超 5 份；从 Kubernetes v1.35 起，Deployment 状态里新增了 `terminatingReplicas` 可以直接看到正在退出的个数。

翻开 Deployment 控制器源码 `pkg/controller/deployment/rolling.go`，计算「旧的最多能减几个」只有三行，先把新 ReplicaSet 里还不可用的扣掉：

`pkg/controller/deployment/rolling.go:127-129`（Kubernetes v1.34.10）

```go
	minAvailable := *(deployment.Spec.Replicas) - maxUnavailable
	newRSUnavailablePodCount := *(newRS.Spec.Replicas) - newRS.Status.AvailableReplicas
	maxScaledDown := allPodsCount - minAvailable - newRSUnavailablePodCount
```

拿 03:04:53.0 那一行代入验证：合计 5，最少可用 3，新的要 2 个、可用 1 个（即 1 个不可用），于是旧的能减 5 − 3 − 1 = 1 个，丝毫不差。

## 发布期间怎样一个请求都不丢

刚才发布的时候，集群的 client Pod 里一直跑着 `ask.sh`。它从发布前开始，前后跑了 38 秒，用新建连接不停访问 `http://notes/`，统计返回的状态码和页面标题。

同时为了对照，我们另建一套去掉了 `readinessProbe` 和 `preStop` 的 Deployment `bare`（4 副本，同样从第一版发到第二版），再跑一遍持续请求。先看看有保护的 `notes` 和没有保护的 `bare` 各自的结果：

```console
[node-1]$ cat a.txt
   1297 # 第一版  200  
   1955 # 第二版  200  
```

同样把去掉就绪探针和 preStop 的对照组 `bare` 从第一版升级到第二版并持续压测，再看请求统计：

```console
[node-1]$ cat b.txt
      1  000 Connection timed out after 2002 milliseconds 
      1  000 Failed to connect to bare port 80 after 14 ms: Could not connect to server 
      1  000 Failed to connect to bare port 80 after 4 ms: Could not connect to server 
    358 # 第一版  200  
    704 # 第二版  200  
```

对照一下。第一组 3252 次请求全部 200，一次也没失败，期间第一版和第二版混着响应。这也提醒了滚动发布的一个硬前提：新旧版本必须能和平共处，接口字段和数据库结构不能破坏老版本。

第二组在 1065 次请求里丢了 3 次，两次直接被拒绝连接，一次等到 2 秒超时。具体丢几次每次运行都不同，但这足以证明裸配滚动发布在切换窗口里确实会丢请求。

回扣第六部分探针一课和转发实现一课讲过的机制，不丢请求靠的是三步配合：

- 新的靠 `readinessProbe` 挡在门外，等端口真正能回 200 才写进 EndpointSlice 名单接客；
- 删除旧 Pod 时，控制面摘掉名单和 kubelet 发 `SIGTERM` 是两条并行线，各节点 kube-proxy 刷新转发规则需要一点时间；
- 旧 Pod 里的 `preStop: sleep 3` 让进程先原地多等 3 秒继续处理在途和刚转过来的请求，等各节点规则都更新干净再开始优雅退出。注意 `preStop` 的时间算在 `terminationGracePeriodSeconds`（默认 30 秒）以内，睡过头会被强杀。

## 百分比怎么取整，坏版本为什么停在半路

如果副本数不是 4，比如 3 份或 10 份，25% 算出来是 0.75 或 2.5，小数怎么处理？

先猜一下：一个 3 副本的 Deployment 采用默认策略（`maxSurge: 25%`、`maxUnavailable: 25%`），3 × 25% = 0.75。发布一个一直过不了就绪探针的坏版本时，旧的和新的会分别停在几个？

1. 旧 2、新 2，因为两个 0.75 都向上取整成 1
2. 旧 3、新 1，因为允许超出的向上取整成 1，允许不可用的向下取整成 0
3. 旧 3、新 0，因为两个 0.75 都向下取整成 0，发布动不了

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

两个取整方向都偏向安全：`maxSurge` 向上取整（0.75 变 1，宁可多起一个），`maxUnavailable` 向下取整（0.75 变 0，宁可一个可用副本都不少）。于是旧的 3 个一个都不能减，新的只能加 1 个。

</details>

我们用一直返回 503 的坏镜像 `notes:v3` 在 3 份、4 份、10 份三个临时 Deployment 上实测：

```console
[node-1]$ for n in 3 4 10; do kubectl create deploy round-$n --image=docker.io/library/notes:v2 --replicas=$n > /dev/null; kubectl rollout status deploy round-$n > /dev/null; kubectl patch deploy round-$n -p "{\"spec\":{\"template\":{\"spec\":{\"containers\":[{\"name\":\"notes\",\"image\":\"docker.io/library/notes:v3\",\"readinessProbe\":{\"httpGet\":{\"path\":\"/ready\",\"port\":8080}}}]}}}}" > /dev/null; sleep 4; echo "$n 份：$(kubectl get rs -l app=round-$n --sort-by=.metadata.creationTimestamp -o jsonpath="旧 {.items[0].spec.replicas}，新 {.items[1].spec.replicas}")"; kubectl delete deploy round-$n > /dev/null; done
3 份：旧 3，新 1
4 份：旧 3，新 2
10 份：旧 8，新 5
```

算一下 10 份（25% = 2.5）：最多多出向上取整成 3（总数 13），最多缺向下取整成 2（可用至少 8），所以旧的停在 8、新的停在 5（8 + 5 = 13）。

看一眼控制器源码 `pkg/controller/deployment/util/deployment_util.go` 的 `ResolveFenceposts`：第三个参数 `true` 表示向上取整，`false` 表示向下取整；万一两者凑巧都算成 0，代码会兜底把 `unavailable` 改成 1，防止发布卡死不动：

`pkg/controller/deployment/util/deployment_util.go:887-906`（Kubernetes v1.34.10）

```go
func ResolveFenceposts(maxSurge, maxUnavailable *intstrutil.IntOrString, desired int32) (int32, int32, error) {
	surge, err := intstrutil.GetScaledValueFromIntOrPercent(intstrutil.ValueOrDefault(maxSurge, intstrutil.FromInt32(0)), int(desired), true)
	if err != nil {
		return 0, 0, err
	}
	unavailable, err := intstrutil.GetScaledValueFromIntOrPercent(intstrutil.ValueOrDefault(maxUnavailable, intstrutil.FromInt32(0)), int(desired), false)
	if err != nil {
		return 0, 0, err
	}

	if surge == 0 && unavailable == 0 {
		// Validation should never allow the user to explicitly use zero values for both maxSurge
		// maxUnavailable. Due to rounding down maxUnavailable though, it may resolve to zero.
		// If both fenceposts resolve to zero, then we should set maxUnavailable to 1 on the
		// theory that surge might not work due to quota.
		unavailable = 1
	}

	return int32(surge), int32(unavailable), nil
}
```

现在把这个坏镜像 `notes:v3` 真正发给正在运行第二版的 `notes`（4 副本，`progressDeadlineSeconds: 20`），看值班演练 `rollout-stuck` 的现场：

```console
[node-1]$ kubectl set image deploy/notes notes=docker.io/library/notes:v3; kubectl rollout status deploy notes; echo "退出码 $?"; kubectl get rs; kubectl get pods -l app=notes
deployment.apps/notes image updated
Waiting for deployment "notes" rollout to finish: 2 out of 4 new replicas have been updated...
error: deployment "notes" exceeded its progress deadline
退出码 1
NAME               DESIRED   CURRENT   READY   AGE
notes-78779589f4   2         2         0       21s
notes-7f657c879    3         3         3       2m1s
notes-f6b454f77    0         0         0       2m17s
NAME                     READY   STATUS    RESTARTS   AGE
notes-78779589f4-8pv8n   0/1     Running   0          21s
notes-78779589f4-rrb4w   0/1     Running   0          21s
notes-7f657c879-gkqj5    1/1     Running   0          2m1s
notes-7f657c879-rcx8l    1/1     Running   0          109s
notes-7f657c879-txmvb    1/1     Running   0          108s
[node-1]$ kubectl get deploy notes -o json | jq -c ".status.conditions[] | {type, status, reason, message}"; kubectl exec client -- sh /tmp/ask.sh notes 4
{"type":"Available","status":"True","reason":"MinimumReplicasAvailable","message":"Deployment has minimum availability."}
{"type":"Progressing","status":"False","reason":"ProgressDeadlineExceeded","message":"ReplicaSet \"notes-78779589f4\" has timed out progressing."}
    270 # 第二版  200  
```

两个 v3 Pod 虽是 Running 但 `/ready` 一直 503，状态停在 `0/1`。控制器把发布死死卡在新 2、旧 3；超过设定的 20 秒进展期限（默认 600 秒）后，`Progressing` 条件转为 False、`ProgressDeadlineExceeded`，`kubectl rollout status` 以退出码 1 退出，方便发布流水线立刻告警。

<strong>注意 Deployment 只报告超时，不会自动回滚。</strong> 停在半路期间，三个老的第二版副本继续对外服务，270 次访问全部 200。

如果新版本要的 ConfigMap 或存储盘挂不上，新 Pod 同样无法就绪，发布也会这样停在半路保住老版本。

## 回滚就是再发一次，以及挡住几秒后才崩的短命版

发现坏版本卡住后，值班人执行 `kubectl rollout undo deploy notes` 止血。我们对比回滚前后的发布历史和 ReplicaSet 列表：

```console
[node-1]$ kubectl rollout history deploy notes; kubectl rollout undo deploy notes; kubectl rollout status deploy notes | tail -1; kubectl rollout history deploy notes; kubectl get rs -o custom-columns=NAME:.metadata.name,要:.spec.replicas,第几次:.metadata.annotations.deployment\\.kubernetes\\.io/revision,标题:.spec.template.spec.containers[0].env[0].value,镜像:.spec.template.spec.containers[0].image
deployment.apps/notes 
REVISION  CHANGE-CAUSE
1         <none>
2         <none>
3         <none>

deployment.apps/notes rolled back
deployment "notes" successfully rolled out
deployment.apps/notes 
REVISION  CHANGE-CAUSE
1         <none>
3         <none>
4         <none>

NAME               要     第几次   标题    镜像
notes-78779589f4   0     3     第二版   docker.io/library/notes:v3
notes-7f657c879    4     4     第二版   docker.io/library/notes:v2
notes-f6b454f77    0     1     第一版   docker.io/library/notes:v2
```

回滚没有神秘机制，就是把之前留着、副本数为 0 的旧 ReplicaSet（第 2 版模板）拿出来再滚动发布一次。所以历史记录里第 2 次消失了、编号往前推进成了第 4 次，复用的仍是原来的 `notes-7f657c879`。

这里有两个限制要留心：默认只保留最近 10 个历史 ReplicaSet（`revisionHistoryLimit`），更早的清掉就回不去了；而且回滚只恢复 Pod 模板，不会自动撤销改过的 ConfigMap 或数据库结构变更。

最后看一个更隐蔽的坑：如果坏版本启动很快、`/ready` 一上来也回 200，但运行 6 秒后进程就会崩掉退出，默认配置拦得住吗？

我们每次都先把 `notes` 删掉重建成第一版，再发布下面这份「能就绪、6 秒后 `exit 1`」的 `shortlived.yaml`，分别在 `minReadySeconds: 0`（默认）和 `minReadySeconds: 10` 下各等 25 秒观察：

```yaml
# 能启动、能就绪，但 6 秒后就退出的版本
spec:
  minReadySeconds: MIN
  template:
    spec:
      containers:
      - name: notes
        image: registry.k8s.io/e2e-test-images/busybox:1.36.1-1
        command: [sh, -c, "mkdir -p /tmp/w; echo ok > /tmp/w/ready; echo 短命版 > /tmp/w/index.html; httpd -p 8080 -h /tmp/w; sleep 6; exit 1"]
```

```console
[node-1]$ sed s/MIN/0/ shortlived.yaml > p.yaml; kubectl patch deploy notes --patch-file p.yaml; sleep 25; kubectl get rs; kubectl get pods -l app=notes; kubectl exec client -- sh /tmp/ask.sh notes 3
deployment.apps/notes patched
NAME               DESIRED   CURRENT   READY   AGE
notes-6684f8d796   4         4         0       25s
notes-f6b454f77    0         0         0       38s
NAME                     READY   STATUS   RESTARTS      AGE
notes-6684f8d796-25gjz   0/1     Error    1 (8s ago)    14s
notes-6684f8d796-g98mz   0/1     Error    1 (18s ago)   25s
notes-6684f8d796-t584b   0/1     Error    1 (18s ago)   25s
notes-6684f8d796-zf9px   0/1     Error    1 (8s ago)    15s
      5  000 Failed to connect to notes port 80 after 3 ms: Could not connect to server 
      1  000 Failed to connect to notes port 80 after 4 ms: Could not connect to server 
     82 短命版  200  
[node-1]$ sed s/MIN/10/ shortlived.yaml > p.yaml; kubectl patch deploy notes --patch-file p.yaml; sleep 25; kubectl get rs; kubectl get pods -l app=notes; kubectl exec client -- sh /tmp/ask.sh notes 3
deployment.apps/notes patched
NAME               DESIRED   CURRENT   READY   AGE
notes-6684f8d796   2         2         0       25s
notes-f6b454f77    3         3         3       38s
NAME                     READY   STATUS    RESTARTS      AGE
notes-6684f8d796-spm9s   0/1     Error     1 (18s ago)   25s
notes-6684f8d796-tdpf4   0/1     Error     1 (18s ago)   25s
notes-f6b454f77-mqqmq    1/1     Running   0             38s
notes-f6b454f77-qxhnn    1/1     Running   0             38s
notes-f6b454f77-skk9l    1/1     Running   0             38s
    151 # 第一版  200  
     32 短命版  200  
```

差别非常直白。默认 `minReadySeconds: 0` 时，短命版一就绪就被当成可用，老的 4 个好副本很快全部被替换掉，接着一起崩溃，请求开始报错。

改成 `minReadySeconds: 10` 后，短命版活不到第 10 秒就崩，凑不出任何「可用」副本，发布被稳稳拦在新 2、旧 3，3 个第一版老副本继续兜底。不过第二组里仍有 32 次命中短命版，因为 `minReadySeconds` 只挡住发布继续往后推，并不挡它在短暂就绪期间进 Service 名单接流量。

下面这张互动图画出了本次发布里新旧两个 ReplicaSet 按实测时刻此消彼长的轨迹，并对照了有准备的退出和坏版本停在半路；先点「下一步」看清总数上限 5、可用下限 3 怎样步步卡住节奏，再切换场景看坏版本停在何处。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/rollout)

## 总结

滚动发布靠新旧两个 ReplicaSet 并存交替推进，受 `maxSurge`（向上取整）与 `maxUnavailable`（向下取整）两条红线约束，确保总数不超顶、可用不破底。

发布期间不丢请求需要就绪探针拦住未准备好的新副本、删除时及时摘除端点，以及 `preStop` 留出各节点更新转发规则的缓冲时间。

遇到坏版本，就绪探针和 `minReadySeconds` 会把发布卡在半路保住老版本，超时后报告 `ProgressDeadlineExceeded` 但不会自动回滚；人工执行 `rollout undo` 本质是把保留的历史 ReplicaSet 模板再发布一次。

现在应用的升级和回滚已经站稳了。但如果流量突然翻倍，靠人手敲 `kubectl scale` 来不及；反过来集群要做节点维护排空机器时，又怎么防止把同一服务的最后几个副本一口气请光？下一课我们来看自动伸缩 HPA 与中断预算 PDB。

## 换个地方想一想

一个 10 副本的 Deployment 采用默认滚动发布策略（`maxSurge: 25%`、`maxUnavailable: 25%`）。新版本镜像有缺陷，所有新 Pod 都能 Running 但永远过不了 `readinessProbe`。发布最终会停在什么状态？

1. 旧 ReplicaSet 保留 8 个，新 ReplicaSet 停在 5 个未就绪；达到 `progressDeadlineSeconds` 后标记超时，不会自动回滚
2. 旧 ReplicaSet 缩成 0 个，新 ReplicaSet 有 10 个未就绪
3. 达到 `progressDeadlineSeconds` 后，控制器自动回滚回上一版本

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

10 的 25% 是 2.5：`maxSurge` 向上取整为 3（总上限 13），`maxUnavailable` 向下取整为 2（最少可用 8）。新 Pod 始终不就绪，所以旧的最多减到 8，新的最多加到 5；超时只改状态并让 `rollout status` 返回非 0，不自动回滚。

</details>

## 关联实测

- [请求成功了，最新发布完成了吗](observation-k8s-rollout-stall.md)：这是一次 Deployment 探针引用的现场对照。output 保留实际 JSON 的 generation、observedGeneration、条件、数量、就绪、重启、owner 相等校验、EndpointSlice 目标相等校验、请求退出码与正文，省略随机名称、UID、节点和地址。original/candidate 按同一 Deployment 下真实 ownerReferences 的相等关系映射，命令只是完整脚本阶段的阅读缩写。请求未独立采集 HTTP 状态码。恢复原模板时复用了原 ReplicaSet，未验证新镜像发布、跨节点、第三方控制器或生产业务。首个准备 Namespace 在 Deployment server dry-run 被拒绝后已回收，未创建工作负载，正式对照只有一次。

## 来源

2026-12-26 实测，同一次会话（03:04:24 至 03:09:52）；Kubernetes v1.34.10，progressDeadlineSeconds 为少等设为 20 秒（默认 600 秒），全部地址与读数为实验集群真实值。

- [Deployments (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/controllers/deployment/>)：Deployment 滚动发布、minReadySeconds、progressDeadlineSeconds 与回滚官方文档
- [Rolling Update Deployment (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-update-deployment>)：maxSurge 与 maxUnavailable 取整规则与步骤说明
- [deployment\_util.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/deployment/util/deployment_util.go#L887-L906>)：ResolveFenceposts 对 maxSurge 向上取整、maxUnavailable 向下取整的源码
- [rolling.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/deployment/rolling.go#L127-L129>)：滚动发布计算旧 ReplicaSet 最大可缩减副本数的源码

## 相关的值班

- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)
- [wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)

上一篇：[每台一个与跑完就走：DaemonSet、Job 与 CronJob](daemon-job.md) · 下一篇：[自动伸缩与中断预算：跟上流量，守住底线](hpa-pdb.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
