# 调度器：给 Pod 找一台机器

<a id="调度与绑定"></a>
<a id="步骤-1健康样本基线"></a>
<a id="步骤-2重建并加入一个不存在的节点标签值"></a>
<a id="步骤-3确认故障范围只限于该-pod"></a>
<a id="步骤-4去掉调度条件并重建验证恢复"></a>
<a id="步骤-5读懂-failedscheduling-事件与节点资源视图"></a>
<a id="scheduleone调度周期与绑定周期为什么分开"></a>
<a id="requests可分配资源污点与亲和性的判定边界"></a>

第八部分 控制面与节点深潜

新建的 Pod 没有写要去哪里，由调度器来选。它看得见几百台机器，却不看它们现在忙不忙；它一次只挑一个 Pod，却能把几十个同时送出去。找不到的时候，它会留下一行很长的话，读懂它，多数 Pending 当场就有答案。这一课把调度器的日志开到最细，看它给每台机器打多少分。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/scheduler) · 约 21 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课的控制器建好了 Pod，可是没说建在哪里。`nodeName` 这一栏空着。

第五部分你已经知道，填这一栏的是调度器。它也有一双 Informer 的耳朵，听着所有还没有去处的 Pod，也听着所有的节点。

它是怎么选的？几台机器都行的时候，凭什么是这一台？都不行的时候，它又会说什么？

## 先划掉不行的，再给剩下的打分

调度器选节点分两步。第一步叫过滤，把放不下、不允许放的划掉。第二步叫打分，给剩下的每台打一个分数，挑最高的。

为什么要分开？因为这是两类不同的问题。CPU 不够，就是放不下，差一点也不行。而放在哪台更好，只是个倾向，没有对错。混在一起算总分，就可能因为别的方面得分高，选中一台放不下的机器。

来看一次真的。lab 上有三台假节点，每台报自己有 4 核、8 GiB。我先在 fake-1 上放一个占地方的 Pod，叫 batch，要 2 核、1 GiB。再建一份 notes，要半核、1 GiB，半核在文件里写作 `500m`，也就是 500 毫核：

```console
[lab]$ tail -4 batch.yaml; kubectl apply -f batch.yaml
  containers:
  - name: batch
    image: batch:v1
    resources: {requests: {cpu: "2", memory: 1Gi}}
pod/batch created
[lab]$ tail -4 notes.yaml
      containers:
      - name: notes
        image: notes:v2
        resources: {requests: {cpu: 500m, memory: 1Gi}}
[lab]$ since=$(date +%T); sed 's/replicas: 3/replicas: 1/' notes.yaml | kubectl apply -f -
deployment.apps/notes created
```

batch 的文件里直接写了 `nodeName: fake-1`，所以它不经过调度器，这是手工指定的办法。

调度器只剩一个在运行，日志开到了最细的一级。`slog.sh` 是我写的，从它的日志里挑几行出来。看它给 notes 打分：

```console
[lab]$ bash slog.sh $since 'Attempting to schedule|Plugin scored|final score' | sed 's/ pod=[^ ]*//'
02:52:54.544616 "Attempting to schedule pod"
02:52:54.545471 "Plugin scored node for pod" plugin="TaintToleration" node="fake-1" score=300
02:52:54.545485 "Plugin scored node for pod" plugin="NodeResourcesFit" node="fake-1" score=56
02:52:54.545510 "Plugin scored node for pod" plugin="PodTopologySpread" node="fake-1" score=200
02:52:54.545525 "Plugin scored node for pod" plugin="NodeResourcesBalancedAllocation" node="fake-1" score=81
02:52:54.545533 "Plugin scored node for pod" plugin="ImageLocality" node="fake-1" score=0
02:52:54.545567 "Plugin scored node for pod" plugin="TaintToleration" node="fake-3" score=300
02:52:54.545575 "Plugin scored node for pod" plugin="NodeResourcesFit" node="fake-3" score=87
02:52:54.545582 "Plugin scored node for pod" plugin="PodTopologySpread" node="fake-3" score=200
02:52:54.545590 "Plugin scored node for pod" plugin="NodeResourcesBalancedAllocation" node="fake-3" score=100
02:52:54.545599 "Plugin scored node for pod" plugin="ImageLocality" node="fake-3" score=0
02:52:54.545606 "Plugin scored node for pod" plugin="TaintToleration" node="fake-2" score=300
02:52:54.545615 "Plugin scored node for pod" plugin="NodeResourcesFit" node="fake-2" score=87
02:52:54.545636 "Plugin scored node for pod" plugin="PodTopologySpread" node="fake-2" score=200
02:52:54.545643 "Plugin scored node for pod" plugin="NodeResourcesBalancedAllocation" node="fake-2" score=100
02:52:54.545651 "Plugin scored node for pod" plugin="ImageLocality" node="fake-2" score=0
02:52:54.545662 "Calculated node's final score for pod" node="fake-1" score=637
02:52:54.545671 "Calculated node's final score for pod" node="fake-3" score=687
02:52:54.545679 "Calculated node's final score for pod" node="fake-2" score=687
```

三台都通过了过滤，所以三台都有分。每一台被打了五次分，每次由一个插件来打，最后加起来。fake-2 和 fake-3 都是 687，fake-1 是 637。

差的 50 分在哪里？全在 `NodeResourcesFit` 和 `NodeResourcesBalancedAllocation` 上，这两个和资源有关。其余三项，三台都一样。

## 自己算一遍

`NodeResourcesFit` 默认喜欢空的机器。它把这个 Pod 也算进去，看还剩多少，剩得越多，分越高。

拿 fake-1 来算。batch 要了 2 核，加上 notes 的半核，一共 2.5 核。4 核还剩 1.5 核，占 37.5%，去掉小数，记 37 分。内存用了 2 GiB，还剩 6 GiB，占 75%，记 75 分。两项平均，56 分。正是日志里的那个数。

fake-2 是空的，放上 notes 以后，CPU 和内存都剩 87.5%，所以是 87 分。

另一个 `NodeResourcesBalancedAllocation`，看的是 CPU 和内存用得是否均匀。fake-1 的 CPU 用了六成多，内存只用了四分之一，偏得厉害，81 分。fake-2 两样都是 12.5%，一点不偏，100 分。

为什么要在意这个？要是一台机器的 CPU 用光了，内存还空着一大半，那一半就谁也用不上了。

每个插件自己打出来的，都是 0 到 100 分，这叫归一化，免得有的插件用一万分制，把别人都淹没。然后再乘上权重，表示哪个更要紧。`TaintToleration` 的权重是 3，所以满分是 300；`PodTopologySpread` 的权重是 2，满分 200。这两个留到下一课讲。

有两台同样是 687 分，选谁呢？在最高分里随机挑一台，这次是 fake-3。

## 它看的是申请，不是用量

刚才算 fake-1 的时候，说它已经用掉了 2 核。这 2 核从哪里来的？

```console
[lab]$ kubectl describe node fake-1 | sed -n '/^Allocated/,/memory/p'
Allocated resources:
  (Total limits may be over 100 percent, i.e., overcommitted.)
  Resource           Requests   Limits
  --------           --------   ------
  cpu                2 (50%)    0 (0%)
  memory             1Gi (12%)  0 (0%)
```

2 核，占一半，正是 batch 文件里写的那个数。旁边的 `Limits` 是运行时的上限，调度器不看它。

可是这些节点都是假的，上面没有任何程序在运行，真实的 CPU 用量是零。调度器却认为它已经用掉了一半。

<strong>调度器只把各个 Pod 写在 requests 里的数字加起来，从来不看机器真正有多忙。</strong>

这样做有道理。用量每一秒都在变，这一刻空闲，不等于下一刻也空闲。requests 是事先说好要给多少，加起来不超过机器的总量，每个人才都有保证。

代价你也看得到。申请写得太大，机器明明闲着，新的 Pod 却放不进来。不写申请，调度器就以为它几乎不占地方，全往上堆，最后一起挤爆。所以排查放不下的时候，要看的是 `describe node` 里的这一段，看监控上的 CPU 曲线没有用。

## 选得快，写得慢

选好以后，要把结果写回去。看同一个 Pod 的时间：

```console
[lab]$ bash slog.sh $since 'Attempting|POST.*binding|Successfully'
02:52:54.544616 "Attempting to schedule pod" pod="demo/notes-56668d4d87-gcxrf"
02:52:54.545828 "Attempting to bind pod to node" pod="demo/notes-56668d4d87-gcxrf" node="fake-3"
02:52:54.550168 "Response" pod="demo/notes-56668d4d87-gcxrf" verb="POST" url=".../pods/notes-56668d4d87-gcxrf/binding" status="201 Created"
02:52:54.550362 "Successfully bound pod to node" pod="demo/notes-56668d4d87-gcxrf" node="fake-3" evaluatedNodes=3 feasibleNodes=3
```

从开始选到选好，用了 1.2 毫秒。可是从开始写到确认写好，又花了 4.5 毫秒，将近四倍。写入就是一次普通的 POST 请求，发到这个 Pod 的 `binding`，走的还是那三道门，还要等 etcd 的多数派落盘。

要是每选一个，都等写完再选下一个，大部分时间就都花在等上面了。

所以调度器把这件事分成两半。选节点的一半叫调度周期，一次只做一个，因为后一个要在前一个的结果上再算。写回去的一半叫绑定周期，交给另一个线程去做，自己马上去选下一个：

`pkg/scheduler/schedule_one.go:117-136`（Kubernetes v1.34.10）

```go
	scheduleResult, assumedPodInfo, status := sched.schedulingCycle(schedulingCycleCtx, state, fwk, podInfo, start, podsToActivate)
	if !status.IsSuccess() {
		sched.FailureHandler(schedulingCycleCtx, fwk, assumedPodInfo, status, scheduleResult.nominatingInfo, start)
		return
	}

	// bind the pod to its host asynchronously (we can do this b/c of the assumption step above).
	go func() {
		bindingCycleCtx, cancel := context.WithCancel(ctx)
		// ……
		status := sched.bindingCycle(bindingCycleCtx, state, fwk, scheduleResult, assumedPodInfo, start, podsToActivate)
		if !status.IsSuccess() {
			sched.handleBindingCycleError(bindingCycleCtx, state, fwk, assumedPodInfo, start, scheduleResult, status)
			return
		}
	}()
```

我把 notes 从 1 份扩到 4 份，来看它们怎样交错：

```console
[lab]$ since=$(date +%T); kubectl scale deploy notes --replicas=4
deployment.apps/notes scaled
[lab]$ bash slog.sh $since 'Attempting|Successfully'
02:52:57.780482 "Attempting to schedule pod" pod="demo/notes-56668d4d87-cbsgl"
02:52:57.782144 "Attempting to bind pod to node" pod="demo/notes-56668d4d87-cbsgl" node="fake-2"
02:52:57.790357 "Successfully bound pod to node" pod="demo/notes-56668d4d87-cbsgl" node="fake-2" evaluatedNodes=3 feasibleNodes=3
02:52:57.790875 "Attempting to schedule pod" pod="demo/notes-56668d4d87-4n2xc"
02:52:57.791575 "Attempting to bind pod to node" pod="demo/notes-56668d4d87-4n2xc" node="fake-1"
02:52:57.796027 "Attempting to schedule pod" pod="demo/notes-56668d4d87-5jrjh"
02:52:57.796701 "Attempting to bind pod to node" pod="demo/notes-56668d4d87-5jrjh" node="fake-3"
02:52:57.804942 "Successfully bound pod to node" pod="demo/notes-56668d4d87-5jrjh" node="fake-3" evaluatedNodes=3 feasibleNodes=3
02:52:57.805356 "Successfully bound pod to node" pod="demo/notes-56668d4d87-4n2xc" node="fake-1" evaluatedNodes=3 feasibleNodes=3
```

看后两个 Pod。4n2xc 选了 fake-1，从 .791 开始写，到 .805 才写好。而 5jrjh 在 .796 就已经开始选了，没有等它，最后反而比它先写完。

这里有一个窟窿。4n2xc 还没有写进 API Server，听到的消息里也就没有它。那么给 5jrjh 算账的时候，不就漏了它占的半核吗？

和上一课一样，也是自己的结果还在路上。调度器的办法是，选好的那一刻，先在自己的缓存里把它当成已经放好了，这一步叫 assume。后面的 Pod 算账时，就能看到它占了地方。万一写入失败，再把这一笔撤掉，重新排队。

<strong>先记到自己的账上，再慢慢去写。</strong> 正是这一步，让选和写可以同时进行。

把这几步连起来走一遍。下面的图只算 CPU 剩余这一项，另外多了一台不再接收 Pod 的 fake-4。从「过滤」一路点到「写回去」，留意选定时出现的虚线框；再换一个 4 核的 Pod，看它放不放得下：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/scheduler)

## 读懂那一行 Pending

现在来看都不行的时候。我把节点加到 6 台，然后给新来的三台各找一点麻烦：fake-4 设成不再接收 Pod，fake-5 打上一个维修的污点，除了 fake-6，都贴上标签 `disk=ssd`。

再来一个叫 report 的 Pod，它要 4 核，还要求节点有 `disk=ssd`：

```console
[lab]$ kubectl cordon fake-4
node/fake-4 cordoned
[lab]$ kubectl taint node fake-5 repair=yes:NoSchedule
node/fake-5 tainted
[lab]$ kubectl label nodes fake-1 fake-2 fake-3 fake-4 fake-5 disk=ssd
node/fake-1 labeled
node/fake-2 labeled
node/fake-3 labeled
node/fake-4 labeled
node/fake-5 labeled
[lab]$ sed -n '/^spec/,$p' report.yaml
spec:
  nodeSelector: {disk: ssd}
  tolerations:
  - {key: kwok.x-k8s.io/node, operator: Exists}
  containers:
  - name: report
    image: report:v1
    resources: {requests: {cpu: "4", memory: 1Gi}}
[lab]$ since=$(date +%T); kubectl apply -f report.yaml
pod/report created
[lab]$ kubectl get events --field-selector involvedObject.name=report -o jsonpath='{.items[*].message}'; echo
0/6 nodes are available: 1 node(s) didn't match Pod's node affinity/selector, 1 node(s) had untolerated taint(s), 1 node(s) were unschedulable, 3 Insufficient cpu. no new claims to deallocate, preemption: 0/6 nodes are available: 3 No preemption victims found for incoming pod, 3 Preemption is not helpful for scheduling.
```

污点就是贴在节点上的拒收牌子，第七部分 DaemonSet 那一课见过，下一课把它和容忍完整拆开，这里知道它会拦住 Pod 就够了。report 的文件里有一条 `tolerations`，只对得上模拟节点自带的污点，管不到 fake-5 上的 `repair=yes`。

这一行很长，拆开来读。开头 `0/6`，6 台里 0 台可用。冒号后面，每一台归到一个原因下面，加起来正好 6 台：

| 原文 | 是哪一台 | 意思 |
| --- | --- | --- |
| 1 node(s) didn't match Pod's node affinity/selector | fake-6 | 没有 disk=ssd 这个标签 |
| 1 node(s) had untolerated taint(s) | fake-5 | 有污点，这个 Pod 没有说能忍 |
| 1 node(s) were unschedulable | fake-4 | 被设成了不再接收 |
| 3 Insufficient cpu | fake-1、2、3 | 剩下的 CPU 不到 4 核 |

读它的时候有一点要小心。过滤是一个插件接一个插件地问，有一个说不行，这台就不再往下问了。所以每台机器通常只露出第一个毛病。你把这个修好，它可能又冒出下一个。

比如 fake-6，日志说它没有标签。要是它的 CPU 也不够，得等你补上标签以后，才会查到那一步。

后半段 `preemption` 说的是另一件事：能不能赶走别人腾出地方来。这里的回答是不能，下一课会讲什么时候能。中间那句 `no new claims to deallocate` 与显卡一类的设备有关，这里用不到。

先猜一下：一个 Pod 要 2 核，事件里写着 0/10 nodes are available: 10 Insufficient cpu。监控上看，这 10 台机器的 CPU 用量都不到 20%。最先该看什么？

1. 调度器是不是坏了，因为机器明明空着
2. 每台节点上所有 Pod 的 requests 加起来是多少
3. 等一会儿，用量降下来就能调度了

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

调度器不看用量，只看申请。用量 20%，申请却可能已经写到 95% 了。看 describe node 里 Allocated resources 那一段就清楚。等用量下降没有用，要么把虚高的申请改小，要么加机器。

</details>

## 没找到，在哪里等

report 找不到地方，调度器不会一直替它反复试。那它在哪里等，又是谁来叫它？

```console
[lab]$ bash slog.sh $since 'report.*queue=' 160
02:53:02.269457 "Pod moved to an internal scheduling queue" pod="demo/report" event="UnschedulablePodAdd" queue="Active"
02:53:02.270111 "Pod moved to an internal scheduling queue" pod="demo/report" event="ScheduleAttemptFailure" queue="Unschedulable" schedulingCycle=5 hint=0 unsc
```

调度器里面有三个等的地方。`Active` 是马上要试的，按优先级和先来后到排。试过不行的，放进 `Unschedulable`，在那里不会动，直到有事情发生。还有一个 `Backoff`，刚失败过的要在这里歇一歇，第一次 1 秒，以后翻倍，最多 10 秒。

发生什么事才叫醒它？要是集群里随便一点动静都把所有等着的 Pod 叫起来试一遍，几千个 Pending 就能把调度器累死。来试两件无关的事，建一个 ConfigMap，给 fake-6 随便贴个标签：

```console
[lab]$ since=$(date +%T); kubectl create configmap color --from-literal=a=b; kubectl label node fake-6 color=red
configmap/color created
node/fake-6 labeled
[lab]$ bash slog.sh $since 'report'
02:53:05.574201 "node was created or updated, but the pod's NodeAffinity doesn't match" pod="demo/report" node="fake-6"
02:53:05.574228 "Event is not making pod schedulable" pod="demo/report" event="NodeUpdateNodeLabel"
```

ConfigMap 它根本不理会。节点的标签变了，倒是值得一看，因为 report 正是卡在标签上的。于是去问那个插件，插件说，这台还是没有 `disk=ssd`，叫醒它也没有用。

再来一件有用的，把 fake-4 重新打开：

```console
[lab]$ since=$(date +%T); kubectl uncordon fake-4
node/fake-4 uncordoned
[lab]$ bash slog.sh $since 'report.*queue=|Unable|Successfully'
02:53:07.688441 "Pod moved to an internal scheduling queue" pod="demo/report" event="NodeUpdateNodeTaint" queue="Active"
02:53:07.688458 "Pod moved to an internal scheduling queue" pod="demo/report" event="NodeUpdateNodeTaint" queue="Active" hint=1
02:53:07.688995 "Unable to schedule pod; no fit; waiting" pod="demo/report" err="0/6 nodes are available: 1 node(s) didn't match Pod's node affinity/selector, 2 node(s) had untolerated taint(s), 3 Insufficient cpu. no new claims t
02:53:07.689078 "Pod moved to an internal scheduling queue" pod="demo/report" event="ScheduleAttemptFailure" queue="Unschedulable" schedulingCycle=6 hint=0 unschedulable plugins={"NodeAffinity":{},"NodeResourcesFit":{},"TaintToler
02:53:07.697652 "Pod moved to an internal scheduling queue" pod="demo/report" event="NodeUpdateNodeTaint" queue="Backoff"
02:53:07.697671 "Pod moved to an internal scheduling queue" pod="demo/report" event="NodeUpdateNodeTaint" queue="Backoff" hint=1
02:53:07.712058 "Successfully bound pod to node" pod="demo/report" node="fake-4" evaluatedNodes=6 feasibleNodes=1
```

这回马上就叫醒了。有意思的是它试了两次。第一次还是不行，因为不再接收的节点上，除了那个开关，还另有一个污点，这时候还没有来得及撤。9 毫秒以后污点撤掉，又叫醒一次，这次成功了，落到了 fake-4。

<strong>Pending 的 Pod 不用你去重试，把挡住它的东西挪开，调度器自己会来。</strong> 万一有哪件事漏了没叫，最多过五分钟，也会把它们全部拿出来再试一遍。

> 第二次它进的是 Backoff，却没有等满 1 秒。从 Kubernetes 1.33 起，要是没有别的 Pod 在排队，调度器就会提前把歇着的拿出来试，闲着也是闲着。按失败原因精确叫醒的做法，则是从 1.32 起默认开启的。

## 机器太多，不必都看

最后一个问题。三台机器，每台都问一遍很快。五千台呢？为了一个 Pod 问五千台，再给几千台打分，就太慢了。

其实不需要最好的那台，够好就行。所以找到的可用节点到了一定数目，就不再往下找了：

`pkg/scheduler/schedule_one.go:698-722`（Kubernetes v1.34.10）

```go
	if numAllNodes < minFeasibleNodesToFind {
		return numAllNodes
	}
	// ……
	if percentage == 0 {
		percentage = int32(50) - numAllNodes/125
		if percentage < minFeasibleNodesPercentageToFind {
			percentage = minFeasibleNodesPercentageToFind
		}
	}

	numNodes = numAllNodes * percentage / 100
	if numNodes < minFeasibleNodesToFind {
		return minFeasibleNodesToFind
	}

	return numNodes
```

不到 100 台，全看。超过 100 台，按比例看一部分，节点越多，比例越低，最低 5%，但是至少找 100 台。

我把假节点加到 300 台，再多要一份 notes。先自己算一下，300 除以 125，只取整数，得 2；50 减去 2，比例就是 48%；300 台的 48% 是 144：

```console
[lab]$ cp-lab nodes 300 | grep -c created
294
[lab]$ since=$(date +%T); kubectl scale deploy notes --replicas=5
deployment.apps/notes scaled
[lab]$ bash slog.sh $since 'Successfully'
02:53:28.533838 "Successfully bound pod to node" pod="demo/notes-56668d4d87-k2xfw" node="fake-122" evaluatedNodes=145 feasibleNodes=144
```

`feasibleNodes=144`，和算出来的一样。`evaluatedNodes=145`，说明问到第 145 台就停手了，其中有一台没有通过。

下一个 Pod 会从这次停下的地方接着往后问，这样每台机器轮得到的机会才差不多。

## 每一步都能插手

前面出现过好几个插件的名字。调度器的骨架是固定的，每一步具体做什么，都由插件来做，这套骨架叫调度框架，可以插手的地方叫扩展点：

| 扩展点 | 在问什么 | 例子 |
| --- | --- | --- |
| PreEnqueue | 现在能不能进队列 | 带着门闩（schedulingGates）的 Pod 先不进 |
| PreFilter、Filter | 这台行不行 | 资源够不够，标签对不对 |
| PostFilter | 一台都不行，怎么办 | 抢占 |
| PreScore、Score | 这台打几分 | 前面看到的五个插件 |
| Reserve | 先占住，不成再退 | 给存储卷留位置 |
| Permit | 放行，还是再等等 | 一组任务凑齐了再一起走 |
| PreBind、Bind、PostBind | 写回去的前、中、后 | 先把存储卷绑好，再写 nodeName |

有特别的需要，比如一组训练任务必须同时开始，或者要按显卡的位置来放，就写一个插件挂在相应的地方，不必重写调度器。

## 总结

调度器选节点，靠的是两步。先划掉不行的，再给剩下的打分，分数可以自己算出来。它只认 requests，不看用量。选得快、写得慢，所以先记到自己的账上，再同时去写。选不到的 Pod 在一旁等着，有用的事情发生了才会被叫醒。

调度到这里就完了吗？对这个 Pod 来说，是的。写上 `nodeName` 以后，它一辈子都在这台机器上。哪怕后来别的机器空了出来，调度器也不会回头来挪它。

这一课里，所有的选择都是调度器自己做的。可是你常常有自己的打算：数据库要放在有固态盘的机器上，两个副本不能在同一台，三个可用区要放得均匀，重要的服务放不下时，该让别人让一让。这些怎样告诉它？下一课，我们来给它提要求。

## 换个地方想一想

集群有 50 台节点，管理员发现新 Pod 总是被放到刚加进来的几台空机器上，老机器上的 Pod 却一直很挤。他希望加了机器以后，老机器能自己松下来。应该怎样理解？

1. 调度器出了问题，它应该会定期把 Pod 挪到空的机器上
2. 调度器只管新来的 Pod，已经放好的不会动，要松下来，得让旧的 Pod 重新创建
3. 把打分的权重调大，老机器上的 Pod 就会被挪走

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

打分默认喜欢空机器，所以新 Pod 去了新机器，这是正常的。调度只在 Pod 还没有去处的时候发生一次，之后不再重排，改权重也影响不到已经放好的。可以滚动重建工作负载，或者用专门的重排工具，由它驱逐一些 Pod，再由控制器补建、调度器重选。

</details>

## 关联实测

- [Pending 时，先确认 Pod 绑定了吗](observation-k8s-pending-selector.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。调度对照通过重建完成，各阶段的 Pod UID 不同，没有对已绑定 Pod 进行原地迁移。

## 来源

2026-12-26 实测。Kubernetes v1.34.10 独立控制面，节点由 kwok 模拟，每台报 4 核 CPU、8 GiB 内存，上面没有真正的进程。为了看日志，调度器只留一个，日志级别调到 10。全部命令取自一段会话，次序与课文相同。源码引自 Kubernetes v1.34.10，摘录中省略处用「// ……」标出。

- [Kubernetes Scheduler](<https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/>)：过滤与打分两步
- [Scheduling Framework](<https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/scheduling-framework/>)：调度周期、绑定周期和各个扩展点
- [Scheduler Performance Tuning](<https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/scheduler-perf-tuning/>)：节点采样的比例与轮转
- [Kubernetes v1.34.10 schedule\_one.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/scheduler/schedule_one.go#L66-L722>)：选与写分开、assume、采样的算法
- [Kubernetes v1.34.10 default\_plugins.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/scheduler/apis/config/v1/default_plugins.go#L30-L55>)：默认插件的次序与权重
- [Kubernetes v1.34.10 least\_allocated.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/scheduler/framework/plugins/noderesources/least_allocated.go#L29-L61>)：剩得越多分越高的算法
- [Kubernetes v1.34.10 scheduling\_queue.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/scheduler/backend/queue/scheduling_queue.go#L58-L90>)：三个等待的地方、退避时间和五分钟兜底
- [Kubernetes v1.34.10 kube\_features.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/features/kube_features.go#L1696-L1703>)：提前取出和按原因叫醒从哪个版本起默认开启

## 相关的值班

- [内存还空着一大半，扩出来的副本却排不上](pending-fit.md)

上一篇：[控制循环：看一眼，补一点，再看一眼](controllers.md) · 下一篇：[让 Pod 去该去的地方](scheduling-policy.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
