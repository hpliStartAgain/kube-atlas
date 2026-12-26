# 每台一个与跑完就走：DaemonSet、Job 与 CronJob

第七部分 配置、数据与变更

网络插件要求每台机器恰好跑一份，数据迁移要求跑完就退出而不是死循环重启，定时任务撞车了怎么办？拆开看它们背后其实是同一套控制循环。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/daemon-job) · 约 27 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

前面我们已经认识了 Deployment 和 StatefulSet，它们管的是持续在线的长跑服务。可一个生产集群里，还有两类同样常见的工作，套进 Deployment 怎么都不合身。

第一类要的不是「跑 3 份」，而是「每台机器上恰好跑 1 份」，比如每台节点都要有的 flannel、kube-proxy、日志采集器和监控探针。

机器扩容到 50 台，它们要自动跟到 50 份；某台机器即使暂时不接收业务 Pod，这些基础设施依然要在上面守着。负责这件事的控制器叫 DaemonSet。

第二类要的不是「一直活着」，而是「把活干完就退出」，比如建表迁移、离线算账、每天凌晨两点做一次备份。

放进 Deployment 里，程序干完活、退出码是 0，kubelet 照样会把它拉起来重跑，因为 Deployment 的 Pod 只允许一种重启策略：无论怎么退出，都要重启。负责跑完就走的控制器叫 Job，按时间表定期创建 Job 的则是 CronJob。

这一课我们按顺序做六个实验，把它们各自的机制和常见坑看透，最后再把五种工作负载摆在一起，看看它们底下怎样共用同一套控制循环。

## 每台机器一份：DaemonSet 怎样逐节点创建与容忍污点

先看 DaemonSet。实验开始前，我们给 node-3 打了一个临时污点 `lab=busy:NoSchedule`，表示不希望普通 Pod 调度到这台机器上。污点和它的另一半容忍，第八部分会完整拆开，这里知道它能拦人就够了。

然后提交一份很短的 DaemonSet agent（清单里没有 `replicas` 字段），观察 `DESIRED` 是多少，拆开 Pod 看看控制器给它自动加了哪些字段，接着去掉污点。最后执行 `kubectl cordon node-3`，把这台机器标成不再接新 Pod，再删掉上面那一份，看它会不会补回来：

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata: {name: agent, namespace: demo}
spec:
  selector: {matchLabels: {app: agent}}
  template:
    metadata: {labels: {app: agent}}
    spec:
      terminationGracePeriodSeconds: 1
      containers: [{name: agent, image: "registry.k8s.io/e2e-test-images/busybox:1.36.1-1", command: [sh, -c, "echo 我在 $NODE 上; sleep 86400"], env: [{name: NODE, valueFrom: {fieldRef: {fieldPath: spec.nodeName}}}]}]
```

看四步连贯的实测输出：

```console
[node-1]$ kubectl get nodes -o custom-columns=NAME:.metadata.name,TAINTS:.spec.taints; kubectl apply -f ds.yaml; kubectl rollout status ds agent | tail -1; kubectl get ds agent; kubectl get pods -o wide | cut -c1-90; kubectl logs -l app=agent
NAME     TAINTS
node-1   <none>
node-2   <none>
node-3   [map[effect:NoSchedule key:lab value:busy]]
daemonset.apps/agent created
daemon set "agent" successfully rolled out
NAME    DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE   NODE SELECTOR   AGE
agent   2         2         2       2            2           <none>          2s
NAME          READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED NODE  
agent-94q27   1/1     Running   0          2s    198.51.100.77   node-2   <none>          
agent-pm6lj   1/1     Running   0          2s    198.51.100.15   node-1   <none>          
我在 node-2 上
我在 node-1 上
[node-1]$ kubectl get pod -l app=agent -o json | jq -c ".items[0].spec | {tolerations: [.tolerations[] | .key + \":\" + .effect], affinity: .affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchFields}"
{"tolerations":["node.kubernetes.io/not-ready:NoExecute","node.kubernetes.io/unreachable:NoExecute","node.kubernetes.io/disk-pressure:NoSchedule","node.kubernetes.io/memory-pressure:NoSchedule","node.kubernetes.io/pid-pressure:NoSchedule","node.kubernetes.io/unschedulable:NoSchedule"],"affinity":[{"key":"metadata.name","operator":"In","values":["node-2"]}]}
[node-1]$ kubectl taint node node-3 lab-; sleep 3; kubectl get ds agent; kubectl get pods -o wide | cut -c1-90
node/node-3 untainted
NAME    DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE   NODE SELECTOR   AGE
agent   3         3         3       3            3           <none>          6s
NAME          READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED NODE 
agent-94q27   1/1     Running   0          7s    198.51.100.77    node-2   <none>         
agent-pm6lj   1/1     Running   0          7s    198.51.100.15    node-1   <none>         
agent-r77zd   1/1     Running   0          4s    198.51.100.137   node-3   <none>         
[node-1]$ kubectl cordon node-3; kubectl delete pod -l app=agent --field-selector spec.nodeName=node-3; sleep 3; kubectl get pods -o wide | cut -c1-90; kubectl uncordon node-3; kubectl delete ds agent
node/node-3 cordoned
pod "agent-r77zd" deleted from demo namespace
NAME          READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED NODE 
agent-94q27   1/1     Running   0          13s   198.51.100.77    node-2   <none>         
agent-kwdb8   1/1     Running   0          4s    198.51.100.138   node-3   <none>         
agent-pm6lj   1/1     Running   0          13s   198.51.100.15    node-1   <none>         
node/node-3 uncordoned
daemonset.apps "agent" deleted from demo namespace
```

这里面藏着三个关键机制。

第一，DESIRED 不是人手写的，是控制器按「符合调度条件的节点数」实时算出来的。一开始 node-3 有自定义污点 `lab=busy`，agent 不容忍它，所以 DESIRED 是 2。

去掉污点 3 秒后，控制器自动在 node-3 上补出了第 3 个 Pod。往集群里新加节点也是同样的过程。

第二，很多人误以为 DaemonSet 的 Pod 不经过调度器。看第二段 JSON 里的 affinity：控制器并没有绕过调度器，而是为每台缺席的节点各建一个 Pod，在 `nodeAffinity` 里写死 `metadata.name In [node-2]`，再交由默认调度器去检查资源和污点并绑定。

看一眼 DaemonSet 控制器源码 `pkg/controller/daemon/daemon_controller.go`：

`pkg/controller/daemon/daemon_controller.go:1014-1022`（Kubernetes v1.34.10）

```go
				podTemplate := template.DeepCopy()
				// The pod's NodeAffinity will be updated to make sure the Pod is bound
				// to the target node by default scheduler. It is safe to do so because there
				// should be no conflicting node affinity with the target node.
				podTemplate.Spec.Affinity = util.ReplaceDaemonSetPodNodeNameNodeAffinity(
					podTemplate.Spec.Affinity, nodesNeedingDaemonPods[ix])

				err := dsc.podControl.CreatePods(ctx, ds.Namespace, podTemplate,
					ds, metav1.NewControllerRef(ds, controllerKind))
```

第三，看自动注入的那 6 条 tolerations：not-ready、unreachable、disk-pressure、memory-pressure、pid-pressure、unschedulable。正因自动容忍了 unschedulable，cordon 过 node-3 并删掉 `agent-r77zd` 之后，控制器照样在 node-3 上补回了 `agent-kwdb8`。

想想也合理：网络插件 flannel 和 kube-proxy 本身就是 DaemonSet，如果节点没就绪就不让它们跑，网络就起不来，节点也就没法就绪。

规模大了以后也有一个要留意的边界：每台节点都跑一份守护进程，如果它们都要监听或查询集群对象，几千个节点上的守护进程同时去问 API Server，就会在控制面集中放大请求压力（这正是值班案例 api-storm 里会遇到的问题）。

## 跑完就走：Job 的重试退避、TTL、索引分片与失败策略

接下来看一次性的批处理任务 Job。

我们写一个故意前两次失败、第三次才成功的 Job twice（借 node-2 上的一个小文件记住跑到了第几次）。

清单里设 `backoffLimit: 4` 最多容忍失败 4 次，`restartPolicy: Never` 失败后换新 Pod 保留现场日志，`ttlSecondsAfterFinished: 30` 完成后 30 秒自动清理。

```yaml
# 前两次失败，第三次成功
apiVersion: batch/v1
kind: Job
metadata: {name: twice, namespace: demo}
spec:
  backoffLimit: 4                 # 最多容忍失败 4 次
  ttlSecondsAfterFinished: 30     # 完成 30 秒后自动清掉
  template:
    spec:
      restartPolicy: Never        # 失败了换新 Pod，不在原地重启
      containers:
      - name: work
        image: registry.k8s.io/e2e-test-images/busybox:1.36.1-1
        command: [sh, -c, "n=$(cat /state/n 2>/dev/null || echo 0); n=$((n+1)); echo $n > /state/n; echo 第 $n 次; [ $n -ge 3 ]"]
        volumeMounts: [{name: state, mountPath: /state}]
      nodeName: node-2
      volumes: [{name: state, hostPath: {path: /var/tmp/job-lab, type: DirectoryOrCreate}}]   # 记住这是第几次
```

用 `watch.sh` 同步盯着 Job 计数和它的每一个 Pod，看整条时间线：

```console
[node-1]$ cat twice.yaml | sed -n "/^spec/,/restartPolicy/p"; cat w.txt
spec:
  backoffLimit: 4                 # 最多容忍失败 4 次
  ttlSecondsAfterFinished: 30     # 完成 30 秒后自动清掉
  template:
    spec:
      restartPolicy: Never        # 失败了换新 Pod，不在原地重启
02:49:29.7  Job  正在跑=1  成功=0  失败=0  
02:49:29.7  Pod  twice-jqfg9  Pending
02:49:31.4  Pod  twice-jqfg9  Failed
02:49:32.4  Job  正在跑=0  成功=0  失败=0  
02:49:32.4  Job  正在跑=0  成功=0  失败=1  
02:49:40.0  Pod  twice-sb6s9  Pending
02:49:40.0  Job  正在跑=1  成功=0  失败=1  
02:49:42.4  Pod  twice-sb6s9  Failed
02:49:43.4  Job  正在跑=0  成功=0  失败=1  
02:49:43.4  Job  正在跑=0  成功=0  失败=2  
02:50:00.0  Pod  twice-r8d8x  Pending
02:50:00.0  Job  正在跑=1  成功=0  失败=2  
02:50:02.5  Pod  twice-r8d8x  Succeeded
02:50:03.5  Job  正在跑=0  成功=0  失败=2  SuccessCriteriaMet(CompletionsReached)
02:50:03.5  Job  正在跑=0  成功=1  失败=2  SuccessCriteriaMet(CompletionsReached) Complete(CompletionsReached)
02:50:33.0  Pod  twice-jqfg9  Failed
02:50:33.0  Pod  twice-sb6s9  Failed
02:50:33.0  Pod  twice-jqfg9  Failed
02:50:33.0  Pod  twice-r8d8x  Succeeded
02:50:33.0  Pod  twice-sb6s9  Failed
[node-1]$ kubectl get job twice; kubectl get pods -l job-name=twice
Error from server (NotFound): jobs.batch "twice" not found
No resources found in demo namespace.
```

按时刻算一下间隔，规律非常清晰：

- 02:49:29.7 第一个 Pod `twice-jqfg9` 启动，31.4 失败（失败计数记为 1）；
- 02:49:40.0 建出第二个 Pod `twice-sb6s9`，从容器失败算起约等了 10 秒，42.4 再次失败（失败计数 2）；
- 02:50:00.0 建出第三个 Pod `twice-r8d8x`，这一次约等了 20 秒，02.5 成功，03.5 Job 标记 Complete；
- 02:50:33.0 恰好过了设定的 30 秒，TTL 控制器把 Job 连同它的三个 Pod（含失败留底的两个）一并清理干净（输出末尾 02:50:33.0 连续刷出的几行旧状态，正是删除对象时 watch 收到的删除事件）。如果不写 `ttlSecondsAfterFinished`，跑完的 Job 和 Pod 会一直留在 etcd 里越积越多。

重试间隔从 10 秒翻倍到 20 秒、40 秒，上限 10 分钟（如果把 restartPolicy 改成 OnFailure，则是在同一个 Pod 里原地重启容器而不是换新 Pod）。看 Job 退避计算的源码 `pkg/controller/job/backoff_utils.go`：

`pkg/controller/job/backoff_utils.go:263-270`（Kubernetes v1.34.10）

```go
	backoffDuration := defaultBackoff
	for i := 1; i < int(failuresCount); i++ {
		backoffDuration = backoffDuration * 2
		if backoffDuration >= maxBackoff {
			backoffDuration = maxBackoff
			break
		}
	}
```

其中初始退避和上限在 `job_controller.go` 里定义为常量 DefaultJobPodFailureBackOff（10 秒）和 MaxJobPodFailureBackOff（10 分钟），传入 `backoff_utils.go` 后对应这里的形参 defaultBackoff 与 maxBackoff。

此外务必记住：<strong>Job 保证的是「至少成功一次」，而不是「恰好执行一次」</strong>（节点失联或网络抖动时可能跑重），所以批处理业务代码本身要写成可重复执行的幂等逻辑。

接下来看批处理里两个高频需求：并行分片和快速止损。

第一，如果有 6 页数据要处理，每次并发 2 个，怎么让每个 Pod 知道自己该领哪一页？

给 Job 加上 `completions: 6`、`parallelism: 2` 和 `completionMode: Indexed`，每个 Pod 启动时会自动注入环境变量 `JOB_COMPLETION_INDEX`：

```yaml
# 六份活，每次两份，各领一个编号
apiVersion: batch/v1
kind: Job
metadata: {name: pages, namespace: demo}
spec:
  completions: 6
  parallelism: 2
  completionMode: Indexed
  template:
    spec:
      restartPolicy: Never
      containers: [{name: work, image: "registry.k8s.io/e2e-test-images/busybox:1.36.1-1", command: [sh, -c, "echo 处理第 $JOB_COMPLETION_INDEX 页; sleep 3"]}]
```

提交后看完成进度、Pod 名字和各分片输出：

```console
[node-1]$ grep Job w.txt; kubectl get pods -l job-name=pages; for p in $(kubectl get pods -l job-name=pages -o name); do kubectl logs $p; done; kubectl get job pages -o jsonpath="{.status.completedIndexes}{\"\n\"}"
02:50:47.7  Job  正在跑=2  成功=0  失败=0  
02:50:53.5  Job  正在跑=2  成功=2  失败=0  
02:50:59.5  Job  正在跑=2  成功=4  失败=0  
02:51:05.5  Job  正在跑=0  成功=6  失败=0  SuccessCriteriaMet(CompletionsReached)
02:51:05.5  Job  正在跑=0  成功=6  失败=0  SuccessCriteriaMet(CompletionsReached) Complete(CompletionsReached)
NAME            READY   STATUS      RESTARTS   AGE
pages-0-cfzzd   0/1     Completed   0          21s
pages-1-z2zqm   0/1     Completed   0          21s
pages-2-p96r6   0/1     Completed   0          15s
pages-3-6lhv7   0/1     Completed   0          15s
pages-4-cvdfk   0/1     Completed   0          9s
pages-5-f9xb8   0/1     Completed   0          9s
处理第 0 页
处理第 1 页
处理第 2 页
处理第 3 页
处理第 4 页
处理第 5 页
0-5
```

成功数按 2、4、6 稳步推进，Pod 名字里自带 0 到 5 的序号，每个 Pod 认领各自那一页，完全不用自己再去搭消息队列分发任务。

第二，如果程序是因为输入参数写错退出的，哪怕默认允许重试 6 次，重跑六遍也是白白浪费时间。

通过 `podFailurePolicy` 可以按退出码定制规则：遇到退出码 42 直接判定整个 Job 失败（FailJob），反过来也能把「节点被排空」造成的失败设为忽略、不扣重试次数。

```yaml
# 退出码 42 表示「输入就是错的，重试也没用」
apiVersion: batch/v1
kind: Job
metadata: {name: bad-input, namespace: demo}
spec:
  backoffLimit: 6
  podFailurePolicy:
    rules: [{action: FailJob, onExitCodes: {containerName: work, operator: In, values: [42]}}]
  template:
    spec:
      restartPolicy: Never
      containers: [{name: work, image: "registry.k8s.io/e2e-test-images/busybox:1.36.1-1", command: [sh, -c, "echo 输入有错; exit 42"]}]
```

提交后只等 5 秒就出结果：

```console
[node-1]$ kubectl apply -f policy.yaml; sleep 5; kubectl get job bad-input; kubectl get pods -l job-name=bad-input; kubectl get job bad-input -o json | jq -c ".status.conditions[] | {type, reason, message}"
job.batch/bad-input created
NAME        STATUS   COMPLETIONS   DURATION   AGE
bad-input   Failed   0/1           5s         5s
NAME              READY   STATUS   RESTARTS   AGE
bad-input-gqvsc   0/1     Error    0          5s
{"type":"FailureTarget","reason":"PodFailurePolicy","message":"Container work for pod demo/bad-input-gqvsc failed with exit code 42 matching FailJob rule at index 0"}
{"type":"Failed","reason":"PodFailurePolicy","message":"Container work for pod demo/bad-input-gqvsc failed with exit code 42 matching FailJob rule at index 0"}
```

尽管 `backoffLimit` 是 6，但只跑了一个 Pod `bad-input-gqvsc`，命中退出码 42 后立刻止损，Job 直接转为 `Failed`。

## 定时任务：CronJob 的并发撞车与错过调度

现在把 Job 交给时间表：CronJob 负责按 cron 表达式到点创建一个 Job。它最容易出线上事故的地方有两个：上一次还没跑完、下一次的点又到了怎么办，以及集群或任务停了一阵后错过的点补不补？

先猜一下：三个 CronJob 都按 `* * * * *` 每分钟触发一次，每次任务需要运行 90 秒，唯一的区别是 `concurrencyPolicy` 分别设为 `Allow`、`Forbid` 和 `Replace`。连续运行 3 分钟后，哪一个会一个任务都完不成？

1. `Allow`，因为并发太多互相抢占
2. `Forbid`，因为前一个一直挡着后面的任务
3. `Replace`，因为每过 60 秒新任务就会把还没跑满 90 秒的旧任务删掉重来

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

任务需要 90 秒才能完成，但调度周期只有 60 秒。`Replace` 到第 60 秒就删掉正在跑的旧 Job 换上新的，于是每次都活不到第 90 秒，一个也完不成。

</details>

我们在同一分钟用下面的模板 `cron.yaml` 同时创建 `allow`、`forbid`、`replace` 三个 CronJob，后台每 10 秒记录一次各自在跑的 Job 数（存进 `c.txt`），跑满 3 分多钟后查看汇总：

```yaml
# 每分钟一次，每次要跑 90 秒
apiVersion: batch/v1
kind: CronJob
metadata: {name: POLICY, namespace: demo}
spec:
  schedule: "* * * * *"
  concurrencyPolicy: POLICY_NAME
  jobTemplate: {spec: {template: {spec: {restartPolicy: Never, terminationGracePeriodSeconds: 1, containers: [{name: work, image: "registry.k8s.io/e2e-test-images/busybox:1.36.1-1", command: [sleep, "90"]}]}}}}
```

```console
[node-1]$ for p in Allow Forbid Replace; do sed "s/POLICY_NAME/$p/; s/name: POLICY/name: ${p,,}/" cron.yaml | kubectl apply -f -; done
cronjob.batch/allow created
cronjob.batch/forbid created
cronjob.batch/replace created
[node-1]$ awk "{k=\$0; sub(/^[^ ]+ /,\"\",k)} k!=last{print} {last=k}" c.txt; kubectl get jobs; kubectl get events --field-selector reason=JobAlreadyActive -o custom-columns=次数:.count,内容:.message
02:51:16  allow：0 个在跑   forbid：0 个在跑   replace：0 个在跑   
02:52:08  allow：1 个在跑   forbid：1 个在跑   replace：1 个在跑   
02:53:09  allow：2 个在跑   forbid：1 个在跑   replace：1 个在跑   
02:53:40  allow：1 个在跑   forbid：1 个在跑   replace：1 个在跑   
02:54:01  allow：2 个在跑   forbid：1 个在跑   replace：1 个在跑   
02:54:32  allow：1 个在跑   forbid：1 个在跑   replace：1 个在跑   
02:55:03  allow：2 个在跑   forbid：1 个在跑   replace：1 个在跑   
NAME               STATUS     COMPLETIONS   DURATION   AGE
allow-29970412     Complete   1/1           93s        3m27s
allow-29970413     Complete   1/1           93s        2m27s
allow-29970414     Running    0/1           87s        87s
allow-29970415     Running    0/1           27s        27s
bad-input          Failed     0/1           4m18s      4m18s
forbid-29970412    Complete   1/1           92s        3m27s
forbid-29970413    Complete   1/1           94s        115s
forbid-29970415    Running    0/1           21s        21s
pages              Complete   6/6           18s        4m40s
replace-29970415   Running    0/1           27s        27s
次数    内容
7     Not starting job because prior execution is running and concurrency policy is Forbid
```

仔细看每一列的数字，里面有三个非常具体的细节：

- `Allow`（默认策略）每分钟照建不误，经常有 2 个同时在跑。如果一次任务要跑 10 分钟，很快就会在集群里堆出 10 个并发。
- `Replace` 始终只剩最新的 `replace-29970415` 在跑，前面三次全都在跑满 90 秒前被删掉了，<strong>一次都没有完成</strong>。
- `Forbid` 同样始终只有 1 个在跑，但细看 `forbid-29970413` 的年龄：Job 名字末尾的数字是自 1970 年起的分钟号，它的计划时刻在 147 秒前（02:53:00），但实际 AGE 是 115 秒（约 02:53:32 创建）。因为 `forbid-29970412` 跑完后，控制器立刻补起了最近错过的 413，而 414 则在 413 跑完时已被更新的 415 顶掉。可见 `Forbid` 并不是把错过的直接丢弃，而是等上一个完成后补最近那一次。

再看第二个问题：如果 CronJob 被暂停了两分钟（或者控制面停了一阵），恢复后错过的计划怎么办？

我们在 02:55:28 删掉另外两个 CronJob，给 `forbid` 加上 `suspend: true` 和 `startingDeadlineSeconds: 30`（允许迟到最多 30 秒），两分钟后在 02:57:38 恢复运行：

```console
[node-1]$ kubectl delete cronjob allow replace; kubectl patch cronjob forbid -p '{"spec":{"suspend":true,"startingDeadlineSeconds":30}}'; kubectl delete job --all > /dev/null; date +%T
cronjob.batch "allow" deleted from demo namespace
cronjob.batch "replace" deleted from demo namespace
cronjob.batch/forbid patched
02:55:28
[node-1]$ date +%T; kubectl patch cronjob forbid -p '{"spec":{"suspend":false}}'; sleep 3; kubectl get jobs; kubectl get cronjob forbid
02:57:38
cronjob.batch/forbid patched
No resources found in demo namespace.
NAME     SCHEDULE    TIMEZONE   SUSPEND   ACTIVE   LAST SCHEDULE   AGE
forbid   * * * * *   <none>     False     0        2m42s           6m27s
[node-1]$ sleep $((62 - $(date +%-S))); sleep 3; date +%T; kubectl get jobs
02:58:05
NAME              STATUS    COMPLETIONS   DURATION   AGE
forbid-29970418   Running   0/1           5s         5s
```

02:57:38 恢复时，最近错过的计划是 02:57:00，已经迟到 38 秒，超过了 30 秒期限，所以控制器放弃补跑，一直等到下一个整点 02:58:00 才建出 `forbid-29970418`。

关于错过调度，还有三条边界需要记牢。

第一，不设 `startingDeadlineSeconds` 时，恢复瞬间最多只补最近那一次，不会把错过的几十次全补上。

第二，期限不能设得比 10 秒还小，因为 CronJob 控制器大约每 10 秒检查一次，设太小可能每次看都已经迟到而一直跑不起来。

第三，旧版 v1.34 文档里曾说「错过超过 100 次就不再启动」，但核对 v1.34.10 源码 `pkg/controller/cronjob/utils.go:219-224` 会发现，超过 100 次只是记一条告警，依然会补最近那一次（新版 v1.38 文档已更正这一表述）。

下面这张互动图画出了刚才两个最核心的时间线：先按实测时刻走完失败两次的 Job twice（看清 10 秒、20 秒退避与 30 秒 TTL 清理），再切换到 CronJob 并发策略对照，直观比较 Allow、Forbid 和 Replace 在三分钟里的不同走向。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/daemon-job)

## 它们底下是同一套控制循环

学到这里，五个核心工作负载控制器已经全部亮相。把它们并排摆在一张表里看，会发现它们其实没有那么多神秘差异：

| 控制器 | 「应该有几个」怎么算 |
| --- | --- |
| ReplicaSet | 清单里写死的 `replicas` 数字 |
| DaemonSet | 集群里符合调度与污点条件的节点数 |
| StatefulSet | 清单里的 `replicas`，但按编号逐个对齐并绑定专属 PVC |
| Job | 距离目标 `completions` 还差几次成功，且不超过 `parallelism` |
| CronJob | 当前时间越过计划点且未超期、未被并发策略挡住时，多建一个 Job |

剩下的骨架几乎一模一样：持续监听现状，把现状和目标相减算出差值，缺了就建、多了就删，然后继续等下一次事件。理解了这个骨架，以后遇到任何新控制器，只需先问它「目标数量按什么规则算」，整套行为就能猜出八成。

## 总结

DaemonSet 通过为每台符合条件的节点注入指定节点名的 `nodeAffinity` 与六条系统容忍，交由默认调度器保证基础设施每机一份；哪怕节点被 cordon 标记不可调度，它的守护 Pod 仍会就地重建。

Job 按成功次数驱动任务完成，失败时按 10 秒起跳、逐次翻倍至最高 10 分钟的指数退避重建 Pod，靠 Indexed 给并行分片发序号，靠 `podFailurePolicy` 跳过无意义重试，靠 `ttlSecondsAfterFinished` 避免历史对象堆积；同时要记住它只保证至少成功一次。

CronJob 按时间表创建 Job，选好 `concurrencyPolicy`（Allow 易堆积、Forbid 完成后补最近一次、Replace 周期短于耗时会导致一直完不成）和合理的 `startingDeadlineSeconds`（不小于 10 秒）才能避开定时任务常见事故。

归根结底，五种工作负载运行的都是「看现状、算差值、补或删」的同一套控制循环。下一课我们回到最常用的 Deployment，把一次滚动发布期间的新旧 ReplicaSet 交替、副本数计算、不丢请求和坏版本拦截一步步拆开。

## 换个地方想一想

运维对 `node-3` 执行了 `kubectl cordon node-3` 禁止新 Pod 调度上去，然后删掉了 `node-3` 上一个属于 DaemonSet `agent` 的 Pod。几秒钟后最可能发生什么？

1. 因为节点已被 `cordon`，`agent` 不会再在 `node-3` 上重建
2. DaemonSet 控制器会很快在 `node-3` 上重建一个新的 `agent` Pod，因为它自动注入了对 `node.kubernetes.io/unschedulable` 污点的容忍
3. `agent` 会被调度到 `node-2` 上，导致 `node-2` 跑两个 `agent`

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

`cordon` 本质是给节点加上 `node.kubernetes.io/unschedulable:NoSchedule` 污点。DaemonSet 会自动给它的 Pod 加上该污点及 `not-ready`、`unreachable` 等系统污点的容忍，并指名绑定回 `node-3`，因此仍会在原地重建。

</details>

## 来源

2026-12-26 实测，同一次会话（02:49:12 至 02:58:45）；Kubernetes v1.34.10，节点 node-1 至 node-3，CronJob 并发与暂停实验均为真实分钟级观测。

- [DaemonSet (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/controllers/daemonset/>)：DaemonSet 逐节点调度与默认污点容忍官方文档
- [Jobs (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/controllers/job/>)：Job 完成数、并行度、Indexed 模式、退避与 podFailurePolicy 说明
- [Automatic Cleanup for Finished Jobs (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/controllers/ttlafterfinished/>)：ttlSecondsAfterFinished 自动清理机制
- [CronJob (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/>)：CronJob 并发策略与 startingDeadlineSeconds 说明
- [daemon\_controller.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/daemon/daemon_controller.go#L1014-L1022>)：DaemonSet 控制器为目标节点注入 NodeAffinity 交由调度器绑定的源码
- [backoff\_utils.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/job/backoff_utils.go#L263-L270>)：Job 失败退避从 10 秒起每次翻倍至上限 10 分钟的源码
- [cronjob/utils.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/cronjob/utils.go#L219-L224>)：CronJob 错过超过 100 次调度时仅记录告警并继续按最近一次调度的源码

## 相关的值班

- [多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)

上一篇：[有身份的应用：StatefulSet、稳定身份与边界](stateful-identity.md) · 下一篇：[滚动发布：新旧交替，不丢请求，坏版本停在半路](rollout.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
