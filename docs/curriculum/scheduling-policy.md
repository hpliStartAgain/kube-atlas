# 让 Pod 去该去的地方

第八部分 控制面与节点深潜

数据库要放在有固态盘的机器上，三个副本不能挤在同一个可用区，要维修的机器别再放新的，重要的服务放不下时让别人让一让。这些要求怎样告诉调度器？这一课在三个可用区里一样一样地试，最后让一个支付服务连抢三次地方，看它每次赶走谁，为什么是那一个。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/scheduling-policy) · 约 22 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课里，选哪台机器全由调度器自己做主。它喜欢空的，喜欢用得匀的，可是它不知道你的打算。

你有几类打算要告诉它：要去哪种机器，离谁远一点，哪些机器别碰，放不下的时候谁先谁后。我们一样一样来。

这一课用六台假节点，分在三个可用区：

```console
[lab]$ kubectl get nodes -L topology.kubernetes.io/zone
NAME     STATUS   ROLES    AGE   VERSION       ZONE
fake-1   Ready    <none>   17s   kwok-v0.8.0   zone-1
fake-2   Ready    <none>   17s   kwok-v0.8.0   zone-2
fake-3   Ready    <none>   17s   kwok-v0.8.0   zone-3
fake-4   Ready    <none>   5s    kwok-v0.8.0   zone-1
fake-5   Ready    <none>   5s    kwok-v0.8.0   zone-2
fake-6   Ready    <none>   5s    kwok-v0.8.0   zone-3
```

可用区就是一片不会同时出事的机器，比如各有各的供电和网络。集群并不真的懂这个，它只看节点上的标签，`zone` 写着什么就算什么。

## 我只要有固态盘的机器

最简单的一类，是挑节点。给节点贴上标签，然后在 Pod 里写要什么标签。上一课 report 用的 `nodeSelector` 就是这样，一句话，对得上就行，对不上就不行。

想说得更细，可以写节点亲和，比如标签等于这几个里的任何一个，或者大于某个数。我给 fake-4 贴上 `disk=ssd`，再让 db 去找它：

```console
[lab]$ kubectl label node fake-4 disk=ssd
node/fake-4 labeled
[lab]$ sed -n '/affinity/,/values/p' db.yaml; kubectl apply -f db.yaml
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
        - matchExpressions:
          - {key: disk, operator: In, values: [ssd]}
pod/db created
[lab]$ kubectl get pod db -o wide | cut -c 1-80
NAME   READY   STATUS    RESTARTS   AGE   IP             NODE     NOMINATED NODE
db     1/1     Running   0          4s    198.51.100.1   fake-4   <none>        
```

中间那个字段名特别长，`requiredDuringSchedulingIgnoredDuringExecution`，其实是把两件事拼在了一起。前半截说，调度的时候必须满足。后半截说，已经在运行的，就不管了。

真的不管吗？我把标签摘掉，过一会儿再看：

```console
[lab]$ kubectl label node fake-4 disk-
node/fake-4 unlabeled
[lab]$ kubectl get pod db -o wide | cut -c 1-80
NAME   READY   STATUS    RESTARTS   AGE   IP             NODE     NOMINATED NODE
db     1/1     Running   0          7s    198.51.100.1   fake-4   <none>        
```

db 还在 fake-4 上，照常运行。<strong>这些要求只在选节点的那一刻起作用，选完以后条件变了，Pod 不会搬家。</strong> 后面几节都是这样，只有一种例外，到时候会指出来。

除了必须，还有一种写法是最好，字段名以 `preferred` 开头，还可以带上权重。它不参与过滤，只在打分的时候加分，所以没有合适的机器也不会卡住。

怎么选？没有就不能工作的，写必须；只是希望的，写最好。把希望写成必须，是 Pending 最常见的来历之一。

## 三份副本，别挤在一起

第二类，是看别的 Pod 在哪里。notes 有三份副本，就是为了坏掉一份还有两份。要是三份都在同一个可用区，那里一停电，就全没了。

Pod 反亲和可以写成：同一个可用区里，要是已经有一个 `app=notes`，我就不去。我先删掉 db，再这样部署三份 notes：

```console
[lab]$ sed -n '/affinity/,/labelSelector/p' anti.yaml; kubectl apply -f anti.yaml
      affinity:
        podAntiAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
          - topologyKey: topology.kubernetes.io/zone
            labelSelector: {matchLabels: {app: notes}}
deployment.apps/notes created
```

`topologyKey` 是说，多大的范围算在一起。写可用区的标签，就是一个区只能有一个；写主机名，就是一台机器只能有一个。

`zones.sh` 是我写的，数一数各个区、各台节点上有几个 notes。看看放得怎样，然后再多要一份：

```console
[lab]$ bash zones.sh notes
zone-1: 1 个， fake-1=1 fake-4=0
zone-2: 1 个， fake-2=1 fake-5=0
zone-3: 1 个， fake-3=0 fake-6=1
[lab]$ kubectl scale deploy notes --replicas=4
deployment.apps/notes scaled
[lab]$ bash zones.sh notes
zone-1: 1 个， fake-1=1 fake-4=0
zone-2: 1 个， fake-2=1 fake-5=0
zone-3: 1 个， fake-3=0 fake-6=1
还没有去处: 1 个
[lab]$ kubectl get events --field-selector reason=FailedScheduling -o jsonpath='{.items[-1:].message}'; echo
0/6 nodes are available: 6 node(s) didn't match pod anti-affinity rules. no new claims to deallocate, preemption: 0/6 nodes are available: 6 No preemption victims found for incoming pod.
```

三份正好一区一个。第四份没有地方去，六台机器都有同样的理由，不满足反亲和。

话说得太死了。三个区，每区最多一个，那就永远只能有三份，流量涨了也扩不上去。

它还有一个代价。节点亲和只要看节点自己的标签，而这一种，要看所有节点上所有的 Pod，才知道哪个区已经有了。Pod 越多，算得越慢，官方文档不建议在几百台节点以上的集群里大量使用。

反过来的写法叫 Pod 亲和，意思是要和谁在一起，比如想和缓存放在同一台机器上，少走一段网络。它的代价也一样。

## 差得不要太多就行

我真正想要的，其实不是每区最多一个，是放得均匀。拓扑分布约束就是说这个的：

```console
[lab]$ kubectl delete deploy notes
deployment.apps "notes" deleted from demo namespace
[lab]$ sed -n '/topologySpread/,/labelSelector/p' spread.yaml; kubectl apply -f spread.yaml; kubectl scale deploy notes --replicas=7
      topologySpreadConstraints:
      - topologyKey: topology.kubernetes.io/zone
        maxSkew: 1
        whenUnsatisfiable: DoNotSchedule
        labelSelector: {matchLabels: {app: notes}}
deployment.apps/notes created
deployment.apps/notes scaled
[lab]$ bash zones.sh notes
zone-1: 2 个， fake-1=1 fake-4=1
zone-2: 3 个， fake-2=1 fake-5=2
zone-3: 2 个， fake-3=1 fake-6=1
```

我把刚才那个删掉，换成新的写法，要了 7 份。7 份分到三个区，2、3、2，差得最多的两个区，也只差 1。

`maxSkew: 1` 限制的就是这个差。每放一个之前，调度器拿每个区去算：

`pkg/scheduler/framework/plugins/podtopologyspread/filtering.go:348-349`（Kubernetes v1.34.10）

```go
		skew := matchNum + selfMatchNum - minMatchNum
		if skew > int(c.MaxSkew) {
```

`matchNum` 是这个区里已经有几个，`selfMatchNum` 是新来的这一个，`minMatchNum` 是所有的区里，最少的那个区有几个。前两个加起来，减去第三个，超过 `maxSkew` 的区就不能放。

拿 2、3、2 来算第八个。放第一个区，2 加 1 减 2，等于 1，可以。放第二个区，3 加 1 减 2，等于 2，超过了，不行。

现在来为难它一下。我把第三个区的两台都关掉，不让再放，然后要 9 份：

```console
[lab]$ kubectl cordon fake-3 fake-6
node/fake-3 cordoned
node/fake-6 cordoned
[lab]$ kubectl scale deploy notes --replicas=9
deployment.apps/notes scaled
[lab]$ bash zones.sh notes
zone-1: 3 个， fake-1=2 fake-4=1
zone-2: 3 个， fake-2=1 fake-5=2
zone-3: 2 个， fake-3=1 fake-6=1
还没有去处: 1 个
[lab]$ kubectl get events --field-selector reason=FailedScheduling -o jsonpath='{.items[-1:].message}'; echo
0/6 nodes are available: 2 node(s) were unschedulable, 4 node(s) didn't match pod topology spread constraints. no new claims to deallocate, preemption: 0/6 nodes are available: 2 Preemption is not helpful for scheduling, 4 No preemption victims found for incoming pod.
```

第八个去了第一个区，变成 3、3、2。第九个呢？放前两个区，都是 3 加 1 减 2，等于 2，不行。第三个区倒是可以，偏偏关着。所以它没有去处。

事件里把这两种原因分开写了：2 台不再接收，4 台不满足分布约束。

这就是要留心的地方。明明前两个区还空得很，却因为第三个区放不了，整个服务都扩不上去。算最小值的时候，关着的区照样算在里面。

如果宁可不匀，也要先放下，就把 `whenUnsatisfiable` 从 `DoNotSchedule` 改成 `ScheduleAnyway`，它就只影响打分。你什么都不写的时候，默认就有这样一条很松的约束，上一课日志里的 `PodTopologySpread` 就是它在打分。

我把那两台重新打开，第九个马上补到了第三个区：

```console
[lab]$ kubectl uncordon fake-3 fake-6
node/fake-3 uncordoned
node/fake-6 uncordoned
[lab]$ bash zones.sh notes
zone-1: 3 个， fake-1=2 fake-4=1
zone-2: 3 个， fake-2=1 fake-5=2
zone-3: 3 个， fake-3=2 fake-6=1
```

你也来放放看。先点几次「放一个」，看 2、3、2 怎样补齐；再点「关掉 zone-3」接着放，留意黄色虚线，它标着最少的那个区有几个：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/scheduling-policy)

先猜一下：三个可用区，maxSkew 是 1，DoNotSchedule，现在的分布是 4、4、4。第一个区整个断电，上面 4 个 Pod 没了，节点对象还在，但是不能再放。控制器要补 4 个新的，会怎样？

1. 补在另外两个区，变成 0、6、6
2. 另外两个区各补一个，变成 0、5、5，剩下两个 Pending
3. 一个也放不下，4 个都 Pending

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

第一个区还算在内，最小值变成了 0。往第二个区放，4 加 1 减 0，等于 5，远远超过 1，一个也不行。越是需要补的时候越补不上，这是把约束写成硬性要求的代价。想在坏掉一个区时还能补，就用 ScheduleAnyway。

</details>

## 这台机器，别来

前面几种，都是 Pod 在挑节点。第三类反过来，由节点来拒绝 Pod。

一台机器要维修，或者装着显卡，不想让普通的 Pod 占了去。总不能去改所有 Pod 的文件，让它们都写上不去这台。于是把话写在节点上，这就是污点。能不能忍，由 Pod 自己声明，叫容忍。没有声明能忍的，就不能来。

DaemonSet 那一课见过一回：控制器给它的 Pod 自动加了 6 条容忍，所以节点被标成不可调度，它照样能补上去。

我给 fake-2 打上一个，看它上面原来的那个 notes：

```console
[lab]$ kubectl taint node fake-2 repair=yes:NoSchedule
node/fake-2 tainted
[lab]$ bash zones.sh notes | grep fake-2
zone-2: 3 个， fake-2=1 fake-5=2
[lab]$ kubectl taint node fake-2 repair=yes:NoExecute
node/fake-2 tainted
[lab]$ bash zones.sh notes
zone-1: 3 个， fake-1=2 fake-4=1
zone-2: 3 个， fake-2=0 fake-5=3
zone-3: 3 个， fake-3=2 fake-6=1
[lab]$ kubectl get events | grep Taint | head -2
6s          Normal    TaintManagerEviction   pod/notes-6b4485c4d7-ngsgz    Marking for deletion Pod demo/notes-6b4485c4d7-ngsgz
```

第一次用的是 `NoSchedule`，不许新的来，原来的那个还在。第二次换成 `NoExecute`，原来的也待不住了，被赶走，在同一个区的 fake-5 上补了一个。

这就是前面说的例外，`NoExecute` 会影响已经在运行的 Pod。赶人的不是调度器，是 controller-manager 里的一个控制器，事件里的 `TaintManagerEviction` 就是它。节点失联以后，上面的 Pod 过一阵子会被清走，用的也是这种污点，由系统自动打上。

还有一种 `PreferNoSchedule`，意思是最好别来，只影响打分。

容忍经常被误会。声明了能忍显卡机器的污点，只表示不会被拦住，并不表示一定会去那里。想让训练任务只去显卡机器，污点和节点亲和得一起用，一个把别人挡在外面，一个把自己引过来。

最后我把污点撤掉：

```console
[lab]$ kubectl taint node fake-2 repair-
node/fake-2 untainted
[lab]$ bash zones.sh notes
zone-1: 3 个， fake-1=2 fake-4=1
zone-2: 3 个， fake-2=0 fake-5=3
zone-3: 3 个， fake-3=2 fake-6=1
```

fake-2 空着，fake-5 上挤着 3 个。没有谁会搬回去。集群跑得久了，会越来越不匀。有一个叫 descheduler 的独立项目，会定期挑出放得不好的 Pod，把它们驱逐掉，让控制器重新建、调度器重新选。它不在默认的组件里，需要的话要自己装。

## 放不下的时候，谁先谁后

最后一类打算，是满了怎么办。支付服务要扩容，机器却被一堆报表任务占着，这时候应该让报表让一让。让谁不让谁，要先排个高低。Kubernetes 用 PriorityClass 给每个等级定一个数，数越大越重要。

换一个小一点的场面。我删掉 notes，只留三台节点，定三个等级，low 是 100，middle 是 200，high 是 100000。然后把三台都占住，`pod.sh` 是我写的，按给定的名字、等级和核数写出一个 Pod：

```console
[lab]$ (bash pod.sh a low 3 fake-1; bash pod.sh b middle 3 fake-2; bash pod.sh c1 low 1.5 fake-3; bash pod.sh c2 low 1.5 fake-3) | kubectl apply -f -
pod/a created
pod/b created
pod/c1 created
pod/c2 created
[lab]$ kubectl create pdb a --selector=app=a --min-available=1
poddisruptionbudget.policy/a created
[lab]$ echo "kubectl get pods -o custom-columns='NAME:.metadata.name,CLASS:.spec.priorityClassName,CPU:.spec.containers[0].resources.requests.cpu,NODE:.spec.nodeName,NOMINATED:.status.nominatedNodeName,DELETING:.metadata.deletionTimestamp'" > show.sh; bash show.sh
NAME   CLASS    CPU     NODE     NOMINATED   DELETING
a      low      3       fake-1   <none>      <none>
b      middle   3       fake-2   <none>      <none>
c1     low      1500m   fake-3   <none>      <none>
c2     low      1500m   fake-3   <none>      <none>
```

每台 4 核。a 和 b 各占 3 核，c1 和 c2 各占一核半，挤在同一台上。a 还多了一样东西，就是第七部分讲过的中断预算 PDB，规定带 `app=a` 标签的 Pod 至少要有一个在运行。

现在来了 pay1，等级 high，要 3 核。三台都放不下。你猜它会赶走谁？

a 和 b 都只要赶一个，c1、c2 要赶两个。看结果。我事先在 c1 上挂了一个 finalizer，让它走得慢一点，好看清楚中间的样子：

```console
[lab]$ bash pod.sh pay1 high 3 | kubectl apply -f -
pod/pay1 created
[lab]$ bash show.sh
NAME   CLASS    CPU     NODE     NOMINATED   DELETING
a      low      3       fake-1   <none>      <none>
b      middle   3       fake-2   <none>      <none>
c1     low      1500m   fake-3   <none>      2026-12-25T18:59:52Z
pay1   high     3       <none>   fake-3      <none>
[lab]$ kubectl get events -o custom-columns='REASON:.reason,OBJECT:.involvedObject.name,MESSAGE:.message' | grep -E 'Preempted|pay1'
Preempted              c1                       Preempted by pod 0c1cbc4e-c3f1-4c7c-a625-a28a49f1274e on node fake-3
Preempted              c1                       Preempted by pod 0c1cbc4e-c3f1-4c7c-a625-a28a49f1274e on node fake-3
Preempted              c2                       Preempted by pod 0c1cbc4e-c3f1-4c7c-a625-a28a49f1274e on node fake-3
FailedScheduling       pay1                     0/3 nodes are available: 3 Insufficient cpu.
FailedScheduling       pay1                     0/3 nodes are available: 3 Insufficient cpu.
```

它赶走了 c1 和 c2 两个，留下了 b。

这叫抢占。看那一行 pay1，它还没有 `NODE`，但是 `NOMINATED` 写着 fake-3，这叫提名节点。

赶人不是一下子的事。c2 已经走了，c1 收到了通知，还在收尾。提名的意思是，这个地方是我腾出来的，先给我留着。别的等级不如它的 Pod，就不会趁机占了去。

我把 finalizer 划掉，c1 走了，pay1 就落了下来。落下以后，`NOMINATED` 还写着原来的提名，要知道 Pod 在哪台，看 `NODE`：

```console
[lab]$ bash show.sh
NAME   CLASS    CPU   NODE     NOMINATED   DELETING
a      low      3     fake-1   <none>      <none>
b      middle   3     fake-2   <none>      <none>
pay1   high     3     fake-3   fake-3      <none>
```

提名不是保证。等的这段时间里，要是别的机器先空了出来，它也会去那里；要是来了一个等级更高的，还可能把这个位置抢走。

## 赶走谁，有一套次序

为什么宁可赶两个，也不赶 b 一个？它先在每台机器上算出，至少要赶走哪几个才放得下。然后在这些机器之间比，一条一条地比，前一条分出了高低，就不看后一条：

| 次序 | 比什么 | 这一次 |
| --- | --- | --- |
| 1 | 违反 PDB 的个数，越少越好 | a 有 PDB 护着，fake-1 先出局 |
| 2 | 被赶的里面，等级最高的那个，越低越好 | fake-2 是 200，fake-3 是 100，选 fake-3 |
| 3 | 被赶的等级加起来，越小越好 | 没有用到 |
| 4 | 被赶的个数，越少越好 | 没有用到 |
| 5 | 等级最高的那几个里，最早启动的那个，越新越好 | 没有用到 |

个数排在第四条，所以赶两个低等级的，胜过赶一个中等级的。

接着再来一个 pay2，也要 3 核。c1、c2 已经不在了，fake-3 上是同等级的 pay1，不能赶。剩下 a 和 b：

```console
[lab]$ bash pod.sh pay2 high 3 | kubectl apply -f -
pod/pay2 created
[lab]$ bash show.sh
NAME   CLASS   CPU   NODE     NOMINATED   DELETING
a      low     3     fake-1   <none>      <none>
pay1   high    3     fake-3   fake-3      <none>
pay2   high    3     fake-2   fake-2      <none>
```

这回赶的是 b。b 的等级比 a 高，可是 a 有 PDB，第一条就分出来了。

那是不是有 PDB 就安全了？再来一个 pay3，这时只剩 a 可以赶。先看一眼它的 PDB：

```console
[lab]$ kubectl get pdb a
NAME   MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
a      1               N/A               0                     14s
[lab]$ bash pod.sh pay3 high 3 | kubectl apply -f -
pod/pay3 created
[lab]$ bash show.sh
NAME   CLASS   CPU   NODE     NOMINATED   DELETING
pay1   high    3     fake-3   fake-3      <none>
pay2   high    3     fake-2   fake-2      <none>
pay3   high    3     fake-1   fake-1      <none>
```

`ALLOWED DISRUPTIONS` 是 0，一个都不许动。a 还是被赶走了。

<strong>抢占的时候，PDB 只是排在前面的一条考虑，不是挡得住的墙。</strong> 有别的选择，就绕开它；没有别的选择，照赶不误。它真正挡得住的，是走驱逐接口的操作，第七部分排空节点时，被它一次次挡回来的就是这种。

再来第四个，就没有人可赶了，都是同一个等级：

```console
[lab]$ bash pod.sh pay4 high 3 | kubectl apply -f -
pod/pay4 created
[lab]$ kubectl get events --field-selector involvedObject.name=pay4 -o jsonpath='{.items[-1:].message}'; echo
0/3 nodes are available: 3 Insufficient cpu. no new claims to deallocate, preemption: 0/3 nodes are available: 3 No preemption victims found for incoming pod.
```

抢占只能往低处抢，同级之间，先来的留着，后来的等。

所以等级要少而清楚。要是人人都把自己写成 high，就等于谁也没有优先。而一个写错的 PriorityClass，会在集群满的那一天，把不该赶的赶走。

想要排在前面、却又不想赶别人，可以在 PriorityClass 里写 `preemptionPolicy: Never`，它只在排队时靠前。

## 该用哪一种

| 你的打算 | 用什么 | 小心什么 |
| --- | --- | --- |
| 必须在某种机器上 | nodeSelector 或节点亲和 | 标签摘了也不会搬走 |
| 最好在某种机器上 | 节点亲和的 preferred | 只加分，不保证 |
| 每个范围最多一个 | Pod 反亲和 | 扩不过范围的个数，大集群里算得慢 |
| 放得均匀 | 拓扑分布约束 | 硬性的会在坏掉一片时扩不出来 |
| 机器不让随便来 | 污点加容忍 | 能忍不等于会去 |
| 满了先保谁 | PriorityClass | 会赶走别人，PDB 不一定挡得住 |

几条要求写在一起，必须全部满足才行。每加一条，能去的机器就少一些，所以能用最好的，就别用必须。写完以后，也不妨想一想，坏掉一台机器、坏掉一个区的时候，剩下的地方还够不够放。

## 总结

你有什么打算，现在都能告诉调度器了。挑节点看标签，挑邻居看别的 Pod，放得均匀靠 `maxSkew` 那一道减法，不想让人来就打上污点。满了的时候，等级高的可以赶走等级低的，赶谁有一套固定的次序。

它们都只在选节点的那一刻说了算。选完以后标签变了、机器空了，已经放好的不会动。

到这里，Pod 终于有了去处，`nodeName` 填上了。可是到现在为止，什么都还没有运行。etcd 里只是多了一行字，说这个 Pod 应该在 fake-2 上。那台机器上的 kubelet 看到这行字以后，要做些什么，才能把它变成一个真正的进程？下一课，我们回到一台真的机器上去看。

## 换个地方想一想

一个服务平时有 6 份副本，这时要求任何一台机器坏掉，最多损失一份；流量高峰时还要能扩到 20 份。集群有 12 台节点，都能正常接收 Pod，分在三个可用区。哪一种写法合适？

1. 按主机名写必须满足的 Pod 反亲和
2. 按主机名写 maxSkew 为 1 的分布约束，必须满足
3. 按可用区写必须满足的 Pod 反亲和

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

6 份分到 12 台，总有机器是空的，最小值是 0，所以每台最多一份，满足前一个要求；扩到 20 份时，每台都有了一个，最小值变成 1，就可以放第二个。不过要是有一台一直关着，最小值会停在 0，又扩不上去了，维修的时候要留意。按主机名的反亲和，前一个要求也满足，但最多只能有 12 份，第 13 份就没有地方去了。按可用区的反亲和更严，最多只有 3 份。

</details>

## 来源

2026-12-26 实测。Kubernetes v1.34.10 独立控制面，节点由 kwok 模拟，每台 4 核 CPU、8 GiB 内存，按次序分到三个可用区。全部命令取自连续的两段会话，次序与课文相同。源码引自 Kubernetes v1.34.10。

- [Assigning Pods to Nodes](<https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/>)：nodeSelector、节点亲和、Pod 亲和与反亲和，以及对大集群的提醒
- [Pod Topology Spread Constraints](<https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/>)：maxSkew 的含义、默认约束与已知的限制
- [Taints and Tolerations](<https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/>)：三种效果，以及按污点驱逐
- [Pod Priority and Preemption](<https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/>)：抢占、提名节点、PDB 只尽力而为
- [Kubernetes v1.34.10 podtopologyspread/filtering.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/scheduler/framework/plugins/podtopologyspread/filtering.go#L311-L357>)：每个区能不能放的算法
- [Kubernetes v1.34.10 preemption.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/scheduler/framework/preemption/preemption.go#L579-L665>)：在几台机器之间选谁的次序
- [descheduler](<https://github.com/kubernetes-sigs/descheduler>)：定期驱逐放得不好的 Pod 的独立项目

## 相关的值班

- [卷已经绑好了，报表缓存还是排不上节点](pvc-pending.md)
- [新租户刚上线，生产写入就开始大面积 503](priority-chain.md)

上一篇：[调度器：给 Pod 找一台机器](scheduler.md) · 下一篇：[kubelet：把一行字变成一个进程](kubelet-sync.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
