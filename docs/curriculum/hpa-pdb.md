# 自动伸缩与中断预算：跟上流量，守住底线

<a id="hpa-与-pdb"></a>
<a id="步骤-1确认指标-api-可用"></a>
<a id="步骤-2用公式算期望副本"></a>
<a id="步骤-3核对利用率分母与指标缺失"></a>
<a id="步骤-4读稳定窗口与行为策略"></a>
<a id="步骤-5读-pdb-与驱逐边界"></a>
<a id="hpa-控制循环分母公式容差与窗口"></a>
<a id="pdb-的保护边界与-drain-决策"></a>

第七部分 配置、数据与变更

流量涨了怎么按公式自动加副本、撤压后为什么迟迟不减？维护机器排空时怎样用中断预算守住最低可用数，为什么它有时又会让排空一直卡住？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/hpa-pdb) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们让应用发版不再丢请求、坏版本不再拖垮线上。但线上还有两个日常难题：白天大促流量突然涨了几倍，靠人盯着监控手工改 `replicas` 太慢；半夜要升级节点系统把机器排空，又怕把某个核心服务仅剩的副本一口气全请走。

这一课解决这两个一加一减的问题：先看水平自动扩缩容（HorizontalPodAutoscaler，简称 HPA）怎样按真实 CPU 用量把副本从 1 扩到 8 再缩回 1；再看中断预算（PodDisruptionBudget，简称 PDB）怎样在维护机器时守住可用底线。

我们准备一份带 `requests: {cpu: 50m}` 的 notes 清单。requests 是申请量，这里是说每份 notes 向机器要 0.05 个核，50m 就是千分之五十。HPA 算利用率，拿它当分母。

再给它挂上一份 HPA：最少 1 份，最多 8 份，目标是平均 CPU 利用率 60%。为少等，实验把缩容观察窗口 `stabilizationWindowSeconds` 设为 60 秒（Kubernetes 默认值是 300 秒）：

```console
2026-12-26 03:10:01 +0800
Server Version: v1.34.10
[node-1]$ cat notes.yaml | sed -n "/containers/,\$p"; cat hpa.yaml
      containers:
      - name: notes
        image: docker.io/library/notes:v2
        readinessProbe: {httpGet: {path: /ready, port: 8080}, periodSeconds: 1}
        lifecycle: {preStop: {sleep: {seconds: 2}}}
        resources: {requests: {cpu: 50m}}          # 利用率的分母
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: {name: notes, namespace: demo}
spec:
  scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: notes}
  minReplicas: 1
  maxReplicas: 8
  metrics: [{type: Resource, resource: {name: cpu, target: {type: Utilization, averageUtilization: 60}}}]   # 平均用到申请量的 60%
  behavior:
    scaleDown: {stabilizationWindowSeconds: 60}    # 默认 300，为了少等
```

另外提醒一个常踩的坑：挂上 HPA 后，不要再把固定的 `replicas` 写死在 Deployment YAML 里反复 `kubectl apply`，否则人和 HPA 两个写者会互相覆盖副本数（字段归属见第五部分声明式接口一课）。

## 没有指标链路，HPA 什么也做不了

直接把这份 HPA 提交进刚建好的集群，先敲 `kubectl top pod`，等 20 秒再看 HPA 状态和事件：

```console
[node-1]$ kubectl apply -f client.yaml -f notes.yaml -f hpa.yaml; kubectl rollout status deploy notes | tail -1; kubectl top pod; sleep 20; kubectl get hpa; kubectl get events --field-selector involvedObject.name=notes,type=Warning -o custom-columns=内容:.message | tail -1
pod/client created
service/notes created
deployment.apps/notes created
horizontalpodautoscaler.autoscaling/notes created
deployment "notes" successfully rolled out
error: Metrics API not available
NAME    REFERENCE          TARGETS              MINPODS   MAXPODS   REPLICAS   AGE
notes   Deployment/notes   cpu: <unknown>/60%   1         8         1          22s
invalid metrics (1 invalid out of 1), first error is: failed to get cpu resource metric value: failed to get cpu utilization: unable to get metrics for resource cpu: unable to fetch metrics from resource metrics API: the server could not find the requested resource (get pods.metrics.k8s.io)
```

`kubectl top` 报错 `Metrics API not available`，HPA 目标列一直显示 `<unknown>/60%`。因为标准 Kubernetes 集群默认不自带指标采集服务，HPA 不会自己去连每台机器的 kubelet，它只会向 API Server 询问约定好的指标接口。

现在装上官方组件 `metrics-server`（v0.8.1），然后从底层的 kubelet 原始读数一路查到 API Server 的聚合接口：

```console
[node-1]$ kubectl apply -f metrics-server.yaml | tail -2; kubectl -n kube-system rollout status deploy metrics-server --timeout=120s | tail -1; for i in $(seq 90); do kubectl top pod > /dev/null 2>&1 && break; sleep 1; done; kubectl top pod; kubectl get apiservice v1beta1.metrics.k8s.io
deployment.apps/metrics-server created
apiservice.apiregistration.k8s.io/v1beta1.metrics.k8s.io created
deployment "metrics-server" successfully rolled out
NAME                    CPU(cores)   MEMORY(bytes)   
client                  0m           0Mi             
notes-c47d76fd4-v9ppm   1m           4Mi             
NAME                     SERVICE                      AVAILABLE   AGE
v1beta1.metrics.k8s.io   kube-system/metrics-server   True        28s
[node-1]$ N=$(kubectl get pod -l app=notes -o jsonpath="{.items[0].spec.nodeName}"); echo $N; for i in 1 2; do kubectl get --raw /api/v1/nodes/$N/proxy/metrics/resource | grep "^container_cpu.*pod=\"notes"; sleep 16; done; kubectl get --raw /apis/metrics.k8s.io/v1beta1/namespaces/demo/pods | jq -c ".items[] | select(.metadata.name | startswith(\"notes\")) | {timestamp, window, containers}"
node-3
container_cpu_usage_seconds_total{container="notes",namespace="demo",pod="notes-c47d76fd4-v9ppm"} 0.042386 1798225849277
container_cpu_usage_seconds_total{container="notes",namespace="demo",pod="notes-c47d76fd4-v9ppm"} 0.048157 1798225859959
{"timestamp":"2026-12-25T19:10:59Z","window":"27.632s","containers":[{"name":"notes","usage":{"cpu":"466126n","memory":"4852Ki"}}]}
```

整条指标链路一共三跳：

- 第一跳，每台节点的 kubelet 从 cgroup 读出容器累计消耗的 CPU 秒数（这里间隔 10.68 秒，从 0.042386 涨到 0.048157，两数相减除以间隔约 0.0005 核）；
- 第二跳，`metrics-server` 每 15 秒向所有节点拉一次读数做减法，只在内存里留最新结果（所以刚装好头二三十秒没数，且它不存历史，不能替代监控系统）；
- 第三跳，`metrics-server` 把自己注册成 API Server 的一条聚合接口 `v1beta1.metrics.k8s.io`。之后不管是 `kubectl top` 还是 HPA，只要问 API Server 要 `/apis/metrics.k8s.io/...`，请求就会转给它。

## 加压与撤压：按公式算清 1、2、6、8、4、1

现在在 03:11:33 启动一个限制在 200m CPU 的压测 Deployment `load` 不停请求 notes（因为压测端自身有上限，总压力大致固定），在 03:14:04 撤掉压力，期间每秒采集 HPA 指标并按公式重算一遍。

先看压测到顶时的快照，再看加压前半段的逐秒变化（集群事件里的时间是 UTC，加 8 小时才是北京时间）：

```console
[node-1]$ date +%T; kubectl apply -f load.yaml
03:11:33
deployment.apps/load created
[node-1]$ date +%T; kubectl top pod; kubectl get hpa
03:14:04
NAME                    CPU(cores)   MEMORY(bytes)   
client                  0m           0Mi             
load-6bf55cfb54-6psdf   201m         40Mi            
notes-c47d76fd4-9vff8   36m          10Mi            
notes-c47d76fd4-g2vl2   35m          10Mi            
notes-c47d76fd4-gptld   35m          10Mi            
notes-c47d76fd4-mx6j5   32m          8Mi             
notes-c47d76fd4-smtw5   35m          8Mi             
notes-c47d76fd4-v66jq   35m          10Mi            
notes-c47d76fd4-v9ppm   33m          10Mi            
notes-c47d76fd4-vcbpr   33m          8Mi             
NAME    REFERENCE          TARGETS        MINPODS   MAXPODS   REPLICAS   AGE
notes   Deployment/notes   cpu: 68%/60%   1         8         8          4m1s
```

下面是曲线前半段，每次数字变化打印一行，最后一列是按「现有份数 × 当前利用率 ÷ 目标 60」算出的理论值：

```console
03:11:27  平均 1m 核（申请量的 2%）  现有 1 份（就绪 1）  想要 1 份   1 × 2 ÷ 60 = 0.03
03:11:49  平均 54m 核（申请量的 108%）  现有 1 份（就绪 1）  想要 2 份   1 × 108 ÷ 60 = 1.80
03:11:59  平均 54m 核（申请量的 108%）  现有 1 份（就绪 2）  想要 2 份   1 × 108 ÷ 60 = 1.80
03:12:04  平均 169m 核（申请量的 338%）  现有 2 份（就绪 2）  想要 6 份   2 × 338 ÷ 60 = 11.27
03:12:05  平均 169m 核（申请量的 338%）  现有 2 份（就绪 5）  想要 6 份   2 × 338 ÷ 60 = 11.27
03:12:14  平均 169m 核（申请量的 338%）  现有 2 份（就绪 6）  想要 6 份   2 × 338 ÷ 60 = 11.27
03:12:19  平均 136m 核（申请量的 272%）  现有 6 份（就绪 6）  想要 8 份   6 × 272 ÷ 60 = 27.20
...
03:12:29  平均 136m 核（申请量的 272%）  现有 6 份（就绪 8）  想要 8 份   6 × 272 ÷ 60 = 27.20
03:12:34  平均 46m 核（申请量的 93%）  现有 8 份（就绪 8）  想要 8 份   8 × 93 ÷ 60 = 12.40
...
03:13:50  平均 34m 核（申请量的 68%）  现有 8 份（就绪 8）  想要 8 份   8 × 68 ÷ 60 = 9.07
```

HPA 默认每 15 秒计算一次，核心公式很朴素：<strong>期望份数 = 向上取整（当前份数 × 当前利用率 ÷ 目标利用率）</strong>。对照三次扩容：

- 03:11:48：1 × 108 ÷ 60 = 1.80，向上取整成 2（加压刚过十几秒，平均窗口刚抬起来）。
- 03:12:03：2 × 338 ÷ 60 = 11.27，公式想要 12，但实际只加到 6。因为默认扩容速率限制是「每 15 秒最多加 4 个或翻倍，取较大值」，2 + 4 = 6。
- 03:12:18：6 × 272 ÷ 60 = 27.20，直接撞上 `maxReplicas: 8` 封顶。到 03:12:29 八份全就绪，总耗时 56 秒；最终停在 68%/60%，说明 8 份已经顶满，值班看到这种情况该调大上限或查热点。

接着看 03:14:04 撤掉压力后的曲线后半段与全部 HPA 伸缩事件：

```console
03:14:04
03:14:19  平均 34m 核（申请量的 69%）  现有 8 份（就绪 8）  想要 8 份   8 × 69 ÷ 60 = 9.20
03:14:34  平均 14m 核（申请量的 29%）  现有 8 份（就绪 8）  想要 8 份   8 × 29 ÷ 60 = 3.87
03:14:49  平均 2m 核（申请量的 4%）  现有 8 份（就绪 8）  想要 8 份   8 × 4 ÷ 60 = 0.53
03:15:05  平均 1m 核（申请量的 2%）  现有 8 份（就绪 8）  想要 8 份   8 × 2 ÷ 60 = 0.27
03:15:19  平均 1m 核（申请量的 2%）  现有 8 份（就绪 4）  想要 4 份   8 × 2 ÷ 60 = 0.27
03:15:34  平均 1m 核（申请量的 2%）  现有 4 份（就绪 1）  想要 1 份   4 × 2 ÷ 60 = 0.13
03:15:50  平均 1m 核（申请量的 2%）  现有 1 份（就绪 1）  想要 1 份   1 × 2 ÷ 60 = 0.03
时间                     内容
2026-12-25T19:11:48Z   New size: 2; reason: cpu resource utilization (percentage of request) above target
2026-12-25T19:12:03Z   New size: 6; reason: cpu resource utilization (percentage of request) above target
2026-12-25T19:12:18Z   New size: 8; reason: cpu resource utilization (percentage of request) above target
2026-12-25T19:15:19Z   New size: 4; reason: All metrics below target
2026-12-25T19:15:34Z   New size: 1; reason: All metrics below target
```

03:14:49 时利用率已跌到 4%，按公式 1 份就够，为什么一直按兵不动，直到 03:15:19 才先缩成 4、03:15:34 再缩成 1？

因为缩容有稳定窗口（本实验设为 60 秒，默认是 300 秒）：每次要缩容时，控制器回看过去 60 秒里算出的所有建议值，取最大的那个。

- 03:15:04 时，60 秒内还包含 03:14:19 那次算出的 10（封顶 8），所以不动；
- 03:15:19 时，03:14:19 过期了，窗口里最大的是 03:14:34 那次的 3.87（向上取整为 4），于是缩到 4；
- 03:15:34 时，03:14:34 也过期了，窗口里剩下的都是 1，于是缩回 1。

加得快、减得慢是故意的：扩容慢了用户直接超时，缩容太急则会随短时波动反复震荡。

再补充两点仅来自源码和文档、本次没有单独做实验的保护机制。打开 `pkg/controller/podautoscaler/replica_calculator.go` 可以看到容差与缺数回退：

`pkg/controller/podautoscaler/replica_calculator.go:110-135`（Kubernetes v1.34.10）

```go
	scaleUpWithUnready := len(unreadyPods) > 0 && usageRatio > 1.0
	if !scaleUpWithUnready && len(missingPods) == 0 {
		if tolerances.isWithin(usageRatio) {
			// return the current replicas if the change would be too small
			return currentReplicas, utilization, rawUtilization, timestamp, nil
		}

		// if we don't have any unready or missing pods, we can calculate the new replica count now
		return int32(math.Ceil(usageRatio * float64(readyPodCount))), utilization, rawUtilization, timestamp, nil
	}

	if len(missingPods) > 0 {
		if usageRatio < 1.0 {
			// on a scale-down, treat missing pods as using 100% (all) of the resource request
			// or the utilization target for targets higher than 100%
			fallbackUtilization := int64(max(100, targetUtilization))
			for podName := range missingPods {
				metrics[podName] = metricsclient.PodMetric{Value: requests[podName] * fallbackUtilization / 100}
			}
		} else if usageRatio > 1.0 {
			// on a scale-up, treat missing pods as using 0% of the resource request
			for podName := range missingPods {
				metrics[podName] = metricsclient.PodMetric{Value: 0}
			}
		}
	}
```

代码表达得非常清楚：第一，默认容差是 ±10%（比值落在 0.9 到 1.1 之间时不动作，目标 60% 时即 54% 到 66% 之间不动；从 v1.37 起容差支持在单个 HPA 上单独配置，同时自定义或外部指标支持缩容到 0，但按 CPU 和内存仍不能缩到 0）。

第二，如果个别 Pod 暂时拿不到指标，控制器朝保守方向补数：准备缩容时当它用满 100%（不轻易缩），准备扩容时当它用 0%（不盲目扩）。

## 分母是申请量 requests，不是机器大小

很多人把「利用率 60%」误当成机器 CPU 用到 60%。其实刚才曲线里已经出现过「338%」，那并不是机器炸了，而是相对 `requests.cpu: 50m` 用了三倍多。

我们把 Deployment 里的 `resources` 字段直接删掉，等 45 秒再看 HPA：

```console
[node-1]$ kubectl patch deploy notes --type=json -p '[{"op":"remove","path":"/spec/template/spec/containers/0/resources"}]'; sleep 45; kubectl get hpa; kubectl get events --field-selector involvedObject.kind=HorizontalPodAutoscaler,type=Warning --sort-by=.lastTimestamp -o custom-columns=内容:.message | tail -1
deployment.apps/notes patched
NAME    REFERENCE          TARGETS              MINPODS   MAXPODS   REPLICAS   AGE
notes   Deployment/notes   cpu: <unknown>/60%   1         8         1          7m49s
invalid metrics (1 invalid out of 1), first error is: failed to get cpu resource metric value: failed to get cpu utilization: missing request for cpu in container notes of Pod notes-6988dddcf5-mbg5m
```

HPA 立刻变回 `<unknown>/60%`，事件明写着 `missing request for cpu`。没有申请量就没有分母，算不出百分比。

申请量写得太小，稍微来点流量利用率就飙升、HPA 扩得过猛；写得太大，程序快扛不住了利用率还没到目标线。申请量与限额如何落到 Linux cgroup，我们留到第八部分申请与上限一课细讲。

HPA 讲到这里就够用了：用量从哪来，多久算一次，拿什么做分母，为什么加得快、减得慢。它管的是「要几份」。下面换一个问题：已经在跑的这几份，别人要动它们的时候，谁来拦一下？

## 中断预算 PDB：请走与直接删除的差别

删掉 HPA，按原清单重建 3 份 notes，来看后半课的主题：机器要升级内核或下线维护，执行 `kubectl drain` 排空节点时，怎样保证业务不断？

Kubernetes 把 Pod 被停掉分成两类：维护排空、节点缩容这类「商量着请走」叫自愿中断；机器断电、内核崩溃、节点资源耗尽这类「拦不住的意外」叫非自愿中断。

<strong>PDB 只在 API Server 的驱逐接口上约束自愿中断，管不了直接删除、机器断电或进程崩溃。</strong> 下面给 3 副本的 notes 建一份 `minAvailable: 2` 的 PDB（要求至少留 2 个可用），然后排空 node-3：

```console
[node-1]$ cat pdb.yaml; kubectl apply -f pdb.yaml; sleep 2; kubectl get pdb; kubectl get pods -l app=notes -o wide | cut -c1-90
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: {name: notes, namespace: demo}
spec: {minAvailable: 2, selector: {matchLabels: {app: notes}}}
poddisruptionbudget.policy/notes created
NAME    MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
notes   2               N/A               1                     2s
NAME                    READY   STATUS    RESTARTS   AGE   IP               NODE     NOMIN
notes-c47d76fd4-kxs99   1/1     Running   0          13s   198.51.100.141   node-3   <none
notes-c47d76fd4-mxf9k   1/1     Running   0          13s   198.51.100.77    node-2   <none
notes-c47d76fd4-plzgf   1/1     Running   0          13s   198.51.100.52    node-1   <none
[node-1]$ kubectl drain node-3 --ignore-daemonsets --pod-selector=app=notes; kubectl get pods -l app=notes -o wide | cut -c1-90; kubectl uncordon node-3
node/node-3 cordoned
evicting pod demo/notes-c47d76fd4-kxs99
pod/notes-c47d76fd4-kxs99 evicted
node/node-3 drained
NAME                    READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINA
notes-c47d76fd4-mxf9k   1/1     Running   0          17s   198.51.100.77   node-2   <none>
notes-c47d76fd4-plzgf   1/1     Running   0          17s   198.51.100.52   node-1   <none>
notes-c47d76fd4-wqgxf   0/1     Running   0          3s    198.51.100.78   node-2   <none>
node/node-3 uncordoned
```

3 份减 2 份，`ALLOWED DISRUPTIONS` 是 1，说明预算够请走 1 个。`drain` 先给 node-3 标上不可调度，再请走 `kxs99`；替补 `wqgxf` 在 node-2 上刚起还 `0/1` 时，场上正好还稳稳留着 2 个可用。

但如果把 notes 缩成 2 份，PDB 仍然要求 `minAvailable: 2`（预算归 0），再去排空 node-2 呢？

```console
[node-1]$ kubectl scale deploy notes --replicas=2; sleep 5; kubectl get pdb; N=$(kubectl get pods -l app=notes -o jsonpath='{.items[0].spec.nodeName}'); time kubectl drain $N --ignore-daemonsets --pod-selector=app=notes --timeout=12s; kubectl get nodes; kubectl get pods -l app=notes
deployment.apps/notes scaled
NAME    MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
notes   2               N/A               0                     12s
node/node-2 cordoned
evicting pod demo/notes-c47d76fd4-mxf9k
error when evicting pods/"notes-c47d76fd4-mxf9k" -n "demo" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.
...
error when evicting pods/"notes-c47d76fd4-mxf9k" -n "demo": global timeout reached: 12s

real	0m15.116s
user	0m0.087s
sys	0m0.013s
NAME     STATUS                     ROLES           AGE     VERSION
node-1   Ready                      control-plane   6h12m   v1.34.10
node-2   Ready,SchedulingDisabled   <none>          6h10m   v1.34.10
node-3   Ready                      <none>          6h10m   v1.34.10
NAME                    READY   STATUS    RESTARTS   AGE
notes-c47d76fd4-mxf9k   1/1     Running   0          39s
notes-c47d76fd4-plzgf   1/1     Running   0          39s
```

`ALLOWED DISRUPTIONS` 是 0，`drain` 每 5 秒重试一次都被拒，直到 12 秒超时退出，node-2 留在 `SchedulingDisabled`，Pod 纹丝不动。集群半夜升级排空卡死，最常见的元凶就是这种没有余地的 PDB（尤其是 1 副本服务配了 `minAvailable: 1`）。正确解法是先扩出一份再排空，而不是顺手删掉 PDB。

那 PDB 到底拦在哪个接口？我们来做个直接对比：先手工向同一个 Pod 的 `eviction` 子资源发起驱逐请求，紧接着直接执行 `kubectl delete pod`：

先猜一下：此时 `notes` 只有 2 份且 PDB 要求 `minAvailable: 2`（预算为 0）。对 `notes-c47d76fd4-mxf9k` 先发一次 Eviction 请求，再直接执行 `kubectl delete pod`，结果分别是什么？

1. 两次都会被 PDB 拒绝，返回 429
2. Eviction 请求被 PDB 拒绝（429），紧接着 `kubectl delete pod` 立刻成功
3. 两次都会成功，因为只有 `drain` 会看 PDB

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

PDB 只在 API Server 的 `eviction` 子资源入口校验预算，返回 429 TooManyRequests；普通 `delete pod` 不走驱逐接口，PDB 不会拦它。

</details>

看实测结果：

```console
[node-1]$ P=$(kubectl get pods -l app=notes -o jsonpath='{.items[0].metadata.name}'); echo "{\"apiVersion\":\"policy/v1\",\"kind\":\"Eviction\",\"metadata\":{\"name\":\"$P\",\"namespace\":\"demo\"}}" > e.json; cat e.json; kubectl create --raw /api/v1/namespaces/demo/pods/$P/eviction -f e.json; kubectl delete pod $P; kubectl get pods -l app=notes
{"apiVersion":"policy/v1","kind":"Eviction","metadata":{"name":"notes-c47d76fd4-mxf9k","namespace":"demo"}}
Error from server (TooManyRequests): Cannot evict pod as it would violate the pod's disruption budget.
pod "notes-c47d76fd4-mxf9k" deleted from demo namespace
NAME                    READY   STATUS    RESTARTS   AGE
notes-c47d76fd4-57cjn   1/1     Running   0          3s
notes-c47d76fd4-plzgf   1/1     Running   0          42s
```

对照一下 API Server 里 `eviction` 子资源的源码 `pkg/registry/core/pod/storage/eviction.go`：

`pkg/registry/core/pod/storage/eviction.go:435-441`（Kubernetes v1.34.10）

```go
	if pdb.Status.DisruptionsAllowed == 0 {
		err := errors.NewTooManyRequests("Cannot evict pod as it would violate the pod's disruption budget.", 0)
		err.ErrStatus.Details.Causes = append(err.ErrStatus.Details.Causes, metav1.StatusCause{Type: policyv1.DisruptionBudgetCause, Message: fmt.Sprintf("The disruption budget %s needs %d healthy pods and has %d currently", pdb.Name, pdb.Status.DesiredHealthy, pdb.Status.CurrentHealthy)})
		return err
	}

	pdb.Status.DisruptionsAllowed--
```

预算为 0 时直接返回 HTTP 429（TooManyRequests），否则把可用预算减 1 再放行删除。而 `kubectl delete`、Deployment 滚动更新（走 `maxUnavailable`）以及节点断电都不走这个入口，PDB 拦不住它们。

还有一个排空时很隐蔽的陷阱：如果节点上跑的是一组已经坏掉、一直不就绪的 Pod（`0/1`），按理说请走它无所谓，可默认 PDB 会放行吗？

我们把 notes 换成一直不就绪的 `v3` 重建 2 份（健康数为 0），先直接排空 node-3，再给 PDB 加上 `unhealthyPodEvictionPolicy: AlwaysAllow` 后重排：

```console
[node-1]$ kubectl set image deploy/notes notes=docker.io/library/notes:v3 > /dev/null; kubectl scale deploy notes --replicas=0 > /dev/null; sleep 6; kubectl scale deploy notes --replicas=2 > /dev/null; sleep 6; kubectl get pods -l app=notes; kubectl get pdb; N=$(kubectl get pods -l app=notes -o jsonpath='{.items[0].spec.nodeName}'); kubectl drain $N --ignore-daemonsets --pod-selector=app=notes --timeout=8s 2>&1 | cut -c1-200 | tail -3; kubectl patch pdb notes -p '{"spec":{"unhealthyPodEvictionPolicy":"AlwaysAllow"}}'; kubectl drain $N --ignore-daemonsets --pod-selector=app=notes --timeout=20s | tail -3
NAME                     READY   STATUS    RESTARTS   AGE
notes-79d5444977-4lr6p   0/1     Running   0          6s
notes-79d5444977-ftxzt   0/1     Running   0          6s
NAME    MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
notes   2               N/A               0                     50s
There are pending nodes to be drained:
 node-3
error when evicting pods/"notes-79d5444977-4lr6p" -n "demo": global timeout reached: 8s
poddisruptionbudget.policy/notes patched
evicting pod demo/notes-79d5444977-4lr6p
pod/notes-79d5444977-4lr6p evicted
node/node-3 drained
```

默认策略下，健康数 0 小于要求 2，连坏掉的 Pod 都不让请走，直接卡死排空。加上 `unhealthyPodEvictionPolicy: AlwaysAllow` 后，不健康的 Pod 可以随时请走，排空顺利完成。

再往外看一层（这一段仅依据官方文档，本课未做实测）：HPA 扩的是 Pod，当集群里所有节点的资源都被占满时，HPA 扩出来的新 Pod 会停在 Pending。

这时由集群节点伸缩器（例如 Cluster Autoscaler）盯住 Pending 的 Pod 自动向云厂商申请新节点；反过来它要缩掉空闲节点时，同样要走驱逐接口排空上面的 Pod，也会受 PDB 约束。

下面这张互动图有两个场景：先在「HPA 曲线与公式」里点「下一步」，看清 1、2、6、8、4、1 每一步如何套公式、撞速率限制和 60 秒窗口；再切换到「PDB 请走 vs 删除」，对照自愿驱逐怎样经过闸门，以及 `kubectl delete` 为什么能从旁边绕开它。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/hpa-pdb)

## 总结

HPA 依赖 `metrics-server` 经聚合 API 提供的实时指标，按「现有份数 × 当前利用率 ÷ 目标利用率」向上取整计算目标副本，以容器的 `requests` 为分母，并刻意设计成快速扩容、借稳定窗口慢速缩容以防震荡。

PDB 在 API Server 的 `eviction` 子资源入口守住最低可用底线，约束 `drain` 和节点缩容这类自愿中断，不拦截 `kubectl delete` 和硬件故障等非自愿中断；配置时要留出大于 0 的余地，并推荐打开 `unhealthyPodEvictionPolicy: AlwaysAllow` 避免坏 Pod 卡死排空。

到这里，第七部分全部走完，你已经把一个应用在 Kubernetes 上从打包、运行、联网、配配置、存数据、有状态部署、滚发布、扩缩容到防中断的整套用法摸清了。

会用了，但每敲一次 `kubectl apply`，控制面和节点背后到底是怎么协作的？请求进门第一关怎样核对「你是谁」，etcd 怎样把数据稳稳存住，控制器、调度器和 kubelet 又怎样接力？从第八部分开始，我们推开控制面的门，从第一关认证拆起。

## 换个地方想一想

集群里已经装好并正常运行 `metrics-server`，`kubectl top pod` 也能看到 CPU 数值，但新建的 CPU 利用率 HPA 一直显示 `cpu: <unknown>/60%`，事件报 `missing request for cpu`。应该改哪里？

1. 重启 `metrics-server` 并调大采集间隔
2. 在目标 Deployment 的容器模板里补上 `resources.requests.cpu`，给利用率计算提供分母
3. 把 HPA 的缩容窗口 `stabilizationWindowSeconds` 改小

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

HPA 的 CPU 利用率百分比是以容器的 `resources.requests.cpu` 为分母算出来的，不是以宿主机总核数为分母。容器没写 `requests.cpu` 就没有分母，补上后 HPA 即可正常计算。

</details>

## 来源

2026-12-26 实测，同一次会话（03:10:01 至 03:19:51）；Kubernetes v1.34.10，metrics-server v0.8.1，HPA 缩容观察窗口为少等设为 60 秒（默认 300 秒）。容差、缺指标回退与节点伸缩无实测，仅据源码与文档。

- [Horizontal Pod Autoscaling (v1.34)](<https://v1-34.docs.kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/>)：HPA 期望副本公式、容差、稳定窗口与速率限制官方文档
- [Resource Metrics Pipeline (v1.34)](<https://v1-34.docs.kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/>)：kubelet、metrics-server 与聚合 API 指标链路说明
- [Pod Disruptions and PDB (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/pods/disruptions/>)：自愿与非自愿中断、PDB 与 unhealthyPodEvictionPolicy 说明
- [API-initiated Eviction (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/api-eviction/>)：eviction 子资源与 429 TooManyRequests 行为说明
- [Node Autoscaling (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/cluster-administration/node-autoscaling/>)：HPA 与集群节点伸缩器的衔接关系
- [replica\_calculator.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/podautoscaler/replica_calculator.go#L110-L135>)：HPA 容差判断、向上取整公式与缺失指标保守回退源码
- [eviction.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/registry/core/pod/storage/eviction.go#L435-L441>)：API Server 校验 PDB 预算并返回 429 TooManyRequests 的源码

上一篇：[滚动发布：新旧交替，不丢请求，坏版本停在半路](rollout.md) · 下一篇：[认证：API Server 怎么知道你是谁](api-authn.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
