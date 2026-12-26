# 申请与上限：YAML 里的四个数去了哪里

第八部分 控制面与节点深潜

给容器写资源，一共就四个数：CPU 和内存，各有一个申请，一个上限。写下去以后它们变成了什么？这一课在机器上一个文件一个文件地对，再让几个程序去抢同一台机器，看申请什么时候作数，上限怎样让程序变慢，又怎样让它被杀。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pod-qos) · 约 24 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课找进程的时候，cgroup 的路径里有一个词，`kubepods-besteffort`，我没有解释。kubelet 为每个 Pod 建一层 cgroup，还要往里面填数，这个词就和填什么数有关。

数是从 YAML 里来的。给一个容器写资源，一共四个数：CPU 和内存，各有一个申请，也就是 requests；各有一个上限，也就是 limits。

这四个数，前面零零散散地碰到过。调度器只把申请加起来，看放不放得下；HPA 拿申请做分母。这一课把它们凑齐，看每一个最后写进了哪个文件，又在什么时候起作用。

## 等级是推出来的，不是选出来的

先准备三个 Pod，里面是同一个 notes，只有资源的写法不同：

```yaml
metadata: {name: gold, namespace: demo}
...
    resources: {requests: {cpu: 500m, memory: 128Mi}, limits: {cpu: 500m, memory: 128Mi}}
---
...
metadata: {name: silver, namespace: demo}
...
    resources: {requests: {cpu: 250m, memory: 64Mi}, limits: {cpu: "1", memory: 128Mi}}
---
...
metadata: {name: bronze, namespace: demo}
...
```

`500m` 里的 m 是千分之一，500m 就是半个 CPU，念作 500 毫核。gold 的申请和上限一样多；silver 申请得少，上限放得宽；bronze 什么也没有写。

它们都放在 node-2 上，这台机器有 2 个 CPU，2.4 GiB 内存。建好以后，看一个我没有写过的字段：

```console
[node-1]$ ... kubectl get pods gold silver bronze -o custom-columns='名字:.metadata.name,等级:.status.qosClass,...'
名字       等级           申请                           上限
gold     Guaranteed   map[cpu:500m memory:128Mi]   map[cpu:500m memory:128Mi]
silver   Burstable    map[cpu:250m memory:64Mi]    map[cpu:1 memory:128Mi]
bronze   BestEffort   <none>                       <none>
```

多出来一个等级，叫 QoS class。YAML 里没有地方可以填它，它是 Pod 创建的时候，从那四个数里推出来的，算好就不再变。

规则只有三条。每个容器的 CPU 和内存，申请和上限都写了，而且两两相等，就是 `Guaranteed`；一个数都没有写，就是 `BestEffort`；剩下的，都是 `Burstable`。

有一种写法容易看错。只写上限，不写申请，申请会自动补成和上限一样。你以为只加了一个盖子，其实也占下了同样大的座位。

## 四个数，写进了哪几个文件

到 node-2 上去看。`cg.sh` 是我写的脚本，从 `kubepods.slice` 往下走，把每一层的几个文件并排打印出来。太长的目录名，中间用「…」省掉了。

这几个文件，第二部分都讲过：`weight` 是 `cpu.weight`，`max` 是 `cpu.max`，最后的 `group` 是 `memory.oom.group`，写 1 就是要杀一起杀：

```console
[node-2]$ ./cg.sh gold silver bronze
kubepods.slice                                                     weight=79   max=max/100000     memory.max=2573111296  group=0
  kubepods-burstable.slice                                         weight=18   max=max/100000     memory.max=max         group=0
  kubepods-besteffort.slice                                        weight=1    max=max/100000     memory.max=max         group=0

gold
  Pod   kubepods-po…4a2d.slice                                   weight=20   max=50000/100000   memory.max=134217728   group=0
  容器  notes                                                    weight=59   max=50000/100000   memory.max=134217728   group=1
        pid=207655 oom_score_adj=-997
silver
  Pod   kubepods-burstable.slice/kubepods-burstable-po…50a9.slice weight=10   max=100000/100000  memory.max=134217728   group=0
  容器  notes                                                    weight=35   max=100000/100000  memory.max=134217728   group=1
        pid=207702 oom_score_adj=974
bronze
  Pod   kubepods-besteffort.slice/kubepods-besteffort-po…2584.slice weight=1    max=max/100000     memory.max=max         group=0
  容器  notes                                                    weight=1    max=max/100000     memory.max=max         group=1
        pid=207709 oom_score_adj=1000
```

先看这棵树的形状。最上面的 `kubepods.slice`，装着这台机器上所有的 Pod。下面有两个分组，`burstable` 和 `besteffort`。silver 在前一个里面，bronze 在后一个里面，gold 则直接挂在最上面，和这两个分组平级。

上一课路径里的那个词，就是这么来的：那个 notes 一个资源也没有写，被放进了 `besteffort` 这一组。

再看每个 Pod，都有两行。一行是 Pod 这一层，一行是容器那一层。Pod 和 Pod 之间怎么分，看 Pod 这一层；容器那一层，只管同一个 Pod 里几个容器怎么分。

两层的 `weight` 对不上，gold 是 20 和 59，这不是出错了。Pod 层由 kubelet 写，容器层由 runc 写，两边用的换算公式不是同一代的。v1.34 的 kubelet 还在用旧公式，runc 已经换成了新的，从 v1.35 起两边就一致了。我们只看 Pod 层。

现在拿 silver 来算，看 YAML 里的数怎样变成文件里的数：

| YAML 里写的 | 去了哪里 | 怎么算 | 结果 |
| --- | --- | --- | --- |
| CPU 上限 1 | `cpu.max` | 1000 毫核 × 100000 ÷ 1000 | 100000/100000 |
| 内存上限 128Mi | `memory.max` | 128 × 1024 × 1024 | 134217728 |
| CPU 申请 250m | `cpu.weight` | 先换成 256 份，再换成权重 | 10 |
| 内存申请 64Mi | 没有哪个 cgroup 文件，只用在 `oom_score_adj` 里 | 1000 − 1000 × 67108864 ÷ 2573111296 | 974 |

两个上限最直接。`cpu.max` 是每 100 毫秒一格，这一格里能用多少微秒，写 1 个 CPU 就给满 100 毫秒，gold 写半个，就是 50 毫秒。内存上限换成字节，原样写进去。

CPU 申请要绕两步。老版的 cgroup 用的是份数，1 个 CPU 算 1024 份，所以 250 × 1024 ÷ 1000，得 256 份。新版改用权重，从 1 到 10000，于是还要再换一次：

`opencontainers/cgroups v0.0.1，utils.go:421-426`

```go
func ConvertCPUSharesToCgroupV2Value(cpuShares uint64) uint64 {
	if cpuShares == 0 {
		return 0
	}
	return (1 + ((cpuShares-2)*9999)/262142)
}
```

把 256 代进去，254 × 9999 ÷ 262142，等于 9.69。整数除法丢掉小数，得 9，加上 1，就是 10。文件里写的也是 10。

你可能还记得，第三部分讲运行标准的时候，runc 把 1024 份换成了 100。那是新公式。这里的旧公式是一条直线，同样的 1024 份代进去，1022 × 9999 ÷ 262142，取整得 38，加上 1，只有 39。

剩下的是内存申请。你可以在刚才那棵树里找一找 64Mi，67108864，没有。在默认的配置下，<strong>你申请了多少内存，内核并不知道。</strong>

它只在两个地方有用。一个是调度，占座位；另一个是 `oom_score_adj`，内存那一课讲过，整台机器内存不够的时候，这个分越高越先被杀。kubelet 是这样定的：

`pkg/kubelet/qos/policy.go:51-88`，节选

```go
	switch v1qos.GetPodQOS(pod) {
	case v1.PodQOSGuaranteed:
		// Guaranteed containers should be the last to get killed.
		return guaranteedOOMScoreAdj
	case v1.PodQOSBestEffort:
		return besteffortOOMScoreAdj
	}
	// ……
		oomScoreAdjust = 1000 - (1000*containerMemReq)/memoryCapacity
```

前两种是定死的，gold 是 -997，bronze 是 1000。中间的按申请占整机的多少来减，silver 申请了 64Mi，占千分之 26，所以是 1000 减 26，得 974。申请得越多，越靠后。

整台机器的内存真的不够了，先赶走谁，又由谁来赶，这里面还有别的规矩，留给第十部分讲。

## 申请，在抢的时候才作数

silver 申请了 250m，是不是最多只能用 250m？

我把前三个删掉，换上 `burn-200`。它里面开着两个死循环，恨不得用满 2 个 CPU，申请是 200m，没有写上限。`share.sh` 隔几秒读两次 `cpu.stat`，算出这段时间平均用了几个 CPU：

```console
[node-2]$ ./share.sh 10
burn-200   cpu.weight=8   用了 1.98 个 CPU
```

1.98 个，整台机器都给它了，是申请量的将近十倍。没有别人要用，申请不会拦着它。

再放两个进来，一样的死循环，也各要 2 个 CPU。`burn-600` 申请 600m，`burn-none` 什么也没有写。

先猜一下：三个 Pod 都想用满 2 个 CPU，机器一共只有 2 个。它们各自能分到多少？

1. 平分，每个大约 0.67 个
2. burn-600 是 burn-200 的三倍，burn-none 几乎分不到
3. burn-200 拿 0.2 个，burn-600 拿 0.6 个，剩下的 1.2 个归 burn-none

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

申请换成了权重，200 对 600 就是 1 比 3。burn-none 没有写申请，落在权重最低的 besteffort 那一组里，抢起来几乎没有份。第三种说法是把申请当成了用量，剩下的也会按权重分，不会留给没有申请的。

</details>

等三个都跑起来，再量 20 秒，顺便读一下两个分组自己的 `cpu.weight`：

```console
[node-2]$ ./share.sh 20; cat /sys/fs/cgroup/kubepods.slice/kubepods-burstable.slice/cpu.weight /sys/fs/cgroup/kubepods.slice/kubepods-besteffort.slice/cpu.weight
burn-200   cpu.weight=8   用了 0.48 个 CPU
burn-600   cpu.weight=24  用了 1.44 个 CPU
burn-none  cpu.weight=1   用了 0.05 个 CPU
39
1
```

`burn-200` 的 0.48 和 `burn-600` 的 1.44，正好 1 比 3，和权重 8 比 24 一样，也和申请 200 比 600 一样。刚才还能用 1.98 的，现在退到了 0.48。

`burn-none` 只有 0.05。最后两行是 `burstable` 和 `besteffort` 两个分组的权重，39 和 1，答案就在这里，因为内核是一层一层分的。

先在上面一层分。两个分组按 39 比 1 来分 2 个 CPU，`besteffort` 那一组得到 2 ÷ 40，就是 0.05，里面只有 `burn-none` 一个，全归它。剩下的 1.95 再往下一层，由 `burn-200` 和 `burn-600` 按 8 比 24 分。

39 又从哪里来？它是把组里所有 Pod 的申请加起来再换算的：200 加 600，再加上两个系统 Pod 各 100，一共 1000m，换算出来就是 39。所以写了申请的 Pod 越多，这一组越重，没写申请的就越吃亏。

下面这张图按同样的两步来算，A、B、C 就是上面那三个 Pod，申请你都可以改。它把 2 个 CPU 全拿来分，实测时系统自己还要用掉一点，所以图上的 0.49 和 1.46，比刚才量到的 0.48 和 1.44 略高。

先点「A、B、C 都跑」，看两层怎样分；然后把 A 的申请往上加，看另外两个让出多少。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/pod-qos)

<strong>CPU 的申请，没有人抢的时候不拦你，抢起来的时候按它分。</strong>

## 用得不多，为什么还是慢

再看 CPU 的上限。用满了会怎样，`cpu.max` 那一课已经讲过：这一格的份额用完了，就停下来等下一格。它在 Kubernetes 里最容易骗人的样子，是用量看着很低。

我准备了两份一样的 notes，`capped` 的上限是 200m，`uncapped` 没有上限，其余都相同。它们各有一个 3 MB 的文件要读。

客户端 `lat.py` 开 10 个连接，凑齐了一起发请求，全部返回以后歇半秒，再来下一波，一共 20 波。前后各读一次 `cpu.stat`，Pod 那一层和容器那一层都读：

```console
[node-2]$ ./stat.sh uncapped; python3 lat.py 198.51.100.97; ./stat.sh uncapped
Pod	cpu.max=max/100000 usage_usec 224090 nr_periods 0 nr_throttled 0 throttled_usec 0 
容器	cpu.max=max/100000 usage_usec 18457 nr_periods 0 nr_throttled 0 throttled_usec 0 
200 requests in 10.9 s: median 29 ms, p95 48 ms, max 68 ms
Pod	cpu.max=max/100000 usage_usec 1021143 nr_periods 0 nr_throttled 0 throttled_usec 0 
容器	cpu.max=max/100000 usage_usec 815509 nr_periods 0 nr_throttled 0 throttled_usec 0 
[node-2]$ ./stat.sh capped; python3 lat.py 198.51.100.96; ./stat.sh capped
Pod	cpu.max=max/100000 usage_usec 227907 nr_periods 0 nr_throttled 0 throttled_usec 0 
容器	cpu.max=20000/100000 usage_usec 18391 nr_periods 3 nr_throttled 0 throttled_usec 0 
200 requests in 12.9 s: median 95 ms, p95 196 ms, max 205 ms
Pod	cpu.max=max/100000 usage_usec 1045903 nr_periods 0 nr_throttled 0 throttled_usec 0 
容器	cpu.max=20000/100000 usage_usec 836387 nr_periods 75 nr_throttled 30 throttled_usec 3465820 
```

`usage_usec` 是用掉的 CPU 时间，看容器那一层前后的差。两份都涨了 0.8 秒左右，做的事是一样多的。

请求却慢了很多。没有上限的，中位数 29 毫秒，95% 在 48 毫秒以内；上限 200m 的，是 95 毫秒和 196 毫秒。

奇怪的是它的用量。12.9 秒里用掉 0.82 秒，平均下来只有 64m，还不到上限的三分之一。在监控上看，这个服务闲得很。

道理和 `cpu.max` 那一课一样：请求一波一波地来，一波就把这一格的 20 毫秒用光，剩下的活只能等后面的格子。

证据就在 `cpu.stat` 里：容器那一层 `nr_periods` 是 75，`nr_throttled` 是 30，经过了 75 格，有 30 格被拦下来过。

还要留意看哪一层。Pod 那一层的 `nr_throttled` 是 0，`cpu.max` 写着 `max`。因为这个 Pod 还有一个准备文件的 init 容器，没有写上限，只要有一个容器没写，Pod 这一层就不设。查限速，要看到容器那一层。

## 内存超了，只有被杀

CPU 可以慢一点给，内存不行。占住的内存没有办法让它等下一格，所以超了上限，就只能杀。

`greedy` 里有两个容器，上限都是 64Mi。`eat` 每 0.2 秒多占 4 MB，边占边报；notes 什么也不做：

```console
[node-1]$ cat greedy.yaml; date +%T; kubectl apply -f greedy.yaml; ...
...
24 MB
28 MB
NAME     READY   STATUS   RESTARTS     AGE
greedy   1/2     Error    1 (6s ago)   10s
```

它说到 28 MB 就没有下文了，离 64 还远。因为它是用 shell 拼字符串，拼的时候，旧的和新的两份都在内存里，实际占的是它说的两倍多。看内核的日志：

```console
[node-2]$ journalctl -k --since "-20s" -o cat | grep -E ...
...
Memory cgroup out of memory: Killed process 210709 (sh) total-vm:94520kB, anon-rss:65084kB, file-rss:2304kB, shmem-rss:0kB, UID:0 pgtables:184kB oom_score_adj:987
...
```

`anon-rss:65084kB`，差一点就是 64Mi。开头写着 `Memory cgroup out of memory`，说明是这一组超了自己的上限，不是整台机器没有内存了。

再看 kubectl 这一边，它怎么说这件事：

```console
[node-1]$ kubectl get pod greedy -o json | jq -c '.status.containerStatuses[] | {name, restartCount, state, lastState}'
{"name":"eat","restartCount":1,"state":{"terminated":{...,"exitCode":137,"finishedAt":"2026-12-25T20:05:44Z","reason":"Error","startedAt":"2026-12-25T20:05:41Z"}},...}
{"name":"notes","restartCount":0,"state":{"running":{"startedAt":"2026-12-25T20:05:38Z"}},"lastState":{}}
```

`eat` 已经重启过一次，又死了。notes 的 `restartCount` 是 0，同在一个 Pod 里，它没有受牵连。上限是一个容器一个容器算的。

`exitCode` 是 137，128 加 9，被 `SIGKILL` 杀掉的。可是 `reason` 只写了 `Error`。很多资料会告诉你去找 `OOMKilled` 这个词，可是它在我这里前后死了两次，写的都是 `Error`。

原因在 containerd。进程退出是一条消息，内存超限是另一条，两条分开处理，哪条先到不一定。它的源码注释里就写着，可能先看到 `Error`，后来才改成 `OOMKilled`。

所以看到了 `OOMKilled`，可以信；没看到，也不能排除。137 只说明是被强行杀掉的，上一课的 deaf 也是 137。要确定是内存，再去找内核日志里那一行 `Memory cgroup out of memory`。

## 不重建 Pod，也能改

数写得不合适，要改。以前只能重建 Pod，从 v1.33 起，默认可以就地改，到 v1.35 这个功能稳定了。

`elastic` 的申请是 200m，上限 400m，内存上限 128Mi。它还多写了一行，说明改 CPU 不用重启，改内存要重启：

```yaml
    resizePolicy: [{resourceName: cpu, restartPolicy: NotRequired}, {resourceName: memory, restartPolicy: RestartContainer}]
    resources: {requests: {cpu: 200m, memory: 64Mi}, limits: {cpu: 400m, memory: 128Mi}}
```

先看它现在的样子，再改 CPU。注意命令里的 `--subresource resize`，这是一个单独的入口：

```console
[node-2]$ ./cg.sh elastic | sed -n "/^elastic/,/pid/p"
elastic
  Pod   kubepods-burstable.slice/kubepods-burstable-po…ff5f.slice weight=8    max=40000/100000   memory.max=134217728   group=0
...
        pid=211347 oom_score_adj=974
[node-1]$ kubectl patch pod elastic --subresource resize -p '{"spec":{"containers":[{"name":"notes","resources":{"requests":{"cpu":"500m"},"limits":{"cpu":"800m"}}}]}}'; sleep 4; kubectl get pod elastic -o json | jq -c '.status.containerStatuses[0] | {restartCount, resources}'
pod/elastic patched
{"restartCount":0,"resources":{"limits":{"cpu":"800m","memory":"128Mi"},"requests":{"cpu":"500m","memory":"64Mi"}}}
[node-2]$ ./cg.sh elastic | sed -n "/^elastic/,/pid/p"
elastic
  Pod   kubepods-burstable.slice/kubepods-burstable-po…ff5f.slice weight=20   max=80000/100000   memory.max=134217728   group=0
...
        pid=211347 oom_score_adj=974
```

`cpu.max` 从 40000 变成 80000，权重从 8 变成 20，进程号还是 211347，`restartCount` 是 0。原来改的就是那几个文件，程序都不知道。

再改内存，上限加到 256Mi：

```console
[node-1]$ kubectl patch pod elastic --subresource resize -p '{"spec":{"containers":[{"name":"notes","resources":{"limits":{"memory":"256Mi"}}}]}}'; sleep 6; kubectl get pod elastic -o json | jq -c '.status.containerStatuses[0] | {restartCount, resources}'
pod/elastic patched
{"restartCount":1,"resources":{"limits":{"cpu":"800m","memory":"256Mi"},"requests":{"cpu":"500m","memory":"64Mi"}}}
[node-2]$ ./cg.sh elastic | sed -n "/^elastic/,/pid/p"
elastic
  Pod   kubepods-burstable.slice/kubepods-burstable-po…ff5f.slice weight=20   max=80000/100000   memory.max=268435456   group=0
...
        pid=211903 oom_score_adj=974
```

`memory.max` 也变了，不过进程号成了 211903，`restartCount` 是 1，因为那一行里写了改内存要重启。很多程序只在启动时看一次自己有多少内存，不重启，加了也用不上。

也有改不成的。我又试了两次：

| 怎么改 | 结果 | 原因 |
| --- | --- | --- |
| CPU 申请和上限都改成 3 | `Infeasible`，原来的数继续用 | 机器一共只有 2 个 CPU |
| 把申请改成和上限一样 | 直接被拒绝 | 等级会从 Burstable 变成 Guaranteed |

等级一旦定下就不能改。它决定了这个 Pod 挂在树的哪一个分组下面，就地改数可以，就地搬家不行。

## 替一个命名空间立规矩

到这里，都是写 YAML 的人自己记得写。一个团队几十个人，总有人忘了写，也总有人写得很大。命名空间上可以放两样东西来管：

```yaml
kind: LimitRange                                       # 没写的替你填，写得离谱的不收
metadata: {name: defaults, namespace: team-a}
spec:
  limits:
  - type: Container
    defaultRequest: {cpu: 100m, memory: 64Mi}
    default: {memory: 128Mi}
    max: {memory: 256Mi}
---
...
kind: ResourceQuota                                    # 整个命名空间加起来不能超过
metadata: {name: budget, namespace: team-a}
spec: {hard: {requests.cpu: 250m, pods: "5"}}
```

`LimitRange` 管单个容器：没写的替你填，超过 `max` 的不收。`ResourceQuota` 管整个命名空间：所有 Pod 的申请加起来，不许超过 250m，Pod 也不能多于 5 个。

然后提交一个 Deployment，三份 notes，一个资源也不写：

```console
[node-1]$ ... kubectl -n team-a get deploy,pods
NAME                    READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/notes   2/3     2            2           5s
...
[node-1]$ kubectl -n team-a get pods -o json | jq -c ...
{"annotations":{"kubernetes.io/limit-ranger":"LimitRanger plugin set: cpu, memory request for container notes; memory limit for container notes"},"resources":{"limits":{"memory":"128Mi"},"requests":{"cpu":"100m","memory":"64Mi"}},"qos":"Burstable"}
(combined from similar events): Error creating: pods "notes-5f6df6cddb-l52fv" is forbidden: exceeded quota: budget, requested: requests.cpu=100m, used: requests.cpu=200m, limited: requests.cpu=250m
Resource      Used  Hard
--------      ----  ----
pods          2     5
requests.cpu  200m  250m
```

第一处，没写的数有了，注解里写着是 `LimitRanger` 填的。它就是准入那一课里，变更阶段名单上的一个插件。

第二处，要三份，只来了两份。每份补上 100m，两份是 200m，再来一份就是 300m，超过了 250m。Deployment 自己不会报错，只是一直停在 `2/3`，原因要到 `FailedCreate` 事件里去找。

`LimitRange` 里的 `max` 则更干脆。上限写成 1Gi 的 Pod，提交的时候就被退回来了：

```console
[node-1]$ kubectl -n team-a run fat --image=docker.io/library/notes:v2 --overrides='{"spec":{"containers":[{"name":"fat","image":"docker.io/library/notes:v2","resources":{"limits":{"memory":"1Gi"}}}]}}'
Error from server (Forbidden): pods "fat" is forbidden: maximum memory usage per Container is 256Mi, but limit is 1Gi
```

## 上限要不要设

常有人问，CPU 的上限到底该不该写。两边各有各的道理：

| 比什么 | 写 CPU 上限 | 不写 CPU 上限 |
| --- | --- | --- |
| 得到什么 | 每次表现差不多，谁也不会忽然多占，成本好算 | 机器空着的时候能用起来，一阵一阵的请求不会被拦 |
| 付出什么 | 用量不高，也可能一格一格地等 | 平时用惯了多的，邻居一忙，忽然退回到申请的那一份 |

所以没有一个答案适合所有人。对延迟敏感、请求一阵一阵的服务，不写上限往往更好受；很多团队合用一批机器，想要可以预期，写上更省心。

内存没有这样的余地。它不能慢慢给，漏起来会一直涨，所以上限要写，而且申请最好和上限一样。写得不一样，等于指望大家不会同时用到上限。

不管选哪一边，前提都是<strong>申请要写得接近真实的用量</strong>，因为看它的人太多了。调度器用它占座位，HPA 用它做分母，抢 CPU 的时候用它分，内存不够的时候用它排先后。

写大了，机器明明闲着，却再也放不进 Pod。我交过一个申请 2300m 的 Pod：node-1 有 3 个 CPU，平均负载只有 0.15，可是已经有 750m 被申请走了，剩下的不够，它就停在 Pending。

写小了，平时没事，一抢就吃亏。申请加起来不能超过机器，上限加起来可以，超出的那部分，赌的就是大家不会一起忙。

## 总结

四个数，三个写进了文件。CPU 申请成了权重，抢的时候按它分；CPU 上限成了每 100 毫秒的份额，用完就等；内存上限是一条硬线，过了就被杀。内存申请没有文件，它用来占座位、排先后。

等级不用你选，它是从这四个数里推出来的。所以与其记三个等级的名字，不如把四个数写对。

从提交一份 YAML，到一台机器上的进程跑得快还是慢，这一路每一步是谁做的，你现在都看过了。可是做这些事的 API Server、调度器和控制器，自己也是进程，也会坏。它们坏了会怎样？为了保险，每样多放一份就行了吗？下一课，我们回到控制面，一个一个地去弄坏它。

## 换个地方想一想

一个服务的 CPU 上限是 500m，监控上平均只用 120m，可是每到整点，一批请求同时进来，延迟就明显变高。机器并不忙。先查什么？

1. 查容器那一层 cpu.stat 里的 nr\_throttled，看整点前后涨了多少
2. 平均用量还不到上限的四分之一，不会是 CPU 上限，去查网络
3. 把 CPU 申请从 200m 提到 400m

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

平均值把一阵一阵的用量抹平了。500m 是每 100 毫秒里 50 毫秒，一批请求同时进来，很快就用完，剩下的要等下一格，nr\_throttled 会跟着涨。提高申请只会加大权重，机器并不忙，没有人和它抢，权重帮不上忙；真是被限速，要动的是上限，或者把那一批请求错开。

</details>

## 来源

2026-12-26 实测，连续一段会话（04:04:10 至 04:06:53）。Kubernetes v1.34.10，containerd v2.4.3，内核 5.14.0-570.17.1.el9\_6，cgroup v2；node-2 有 2 个 CPU、2512804 kB 内存。读数之外的分配比例按两层权重推算，机制图注明为推算。源码引自 Kubernetes v1.34.10 与它依赖的 opencontainers/cgroups v0.0.1。

- [Resource Management for Pods and Containers](<https://v1-34.docs.kubernetes.io/docs/concepts/configuration/manage-resources-containers/>)：申请与上限的含义、单位，只写上限时申请怎样补
- [Pod Quality of Service Classes](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/pods/pod-qos/>)：三个等级的判定规则
- [Resize CPU and Memory Resources assigned to Containers](<https://kubernetes.io/docs/tasks/configure-pod-container/resize-container-resources/>)：原地调整的版本、resizePolicy 与限制
- [Limit Ranges](<https://v1-34.docs.kubernetes.io/docs/concepts/policy/limit-range/>)：默认值与最大值
- [Resource Quotas](<https://v1-34.docs.kubernetes.io/docs/concepts/policy/resource-quotas/>)：命名空间的总量限制
- [Kubernetes v1.34.10 helpers\_linux.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/cm/helpers_linux.go#L59-L105>)：毫核换成份数与每格的微秒数
- [opencontainers/cgroups v0.0.1 utils.go](<https://github.com/opencontainers/cgroups/blob/v0.0.1/utils.go#L416-L426>)：份数换成权重的公式
- [Kubernetes v1.34.10 qos/policy.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/qos/policy.go#L45-L88>)：oom\_score\_adj 怎样按等级与申请来定
- [containerd v2.4.3 events.go](<https://github.com/containerd/containerd/blob/v2.4.3/internal/cri/server/events.go#L194-L208>)：退出原因可能先是 Error，后来才是 OOMKilled

## 相关的值班

- [CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md)
- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)
- [内存还空着一大半，扩出来的副本却排不上](pending-fit.md)

上一篇：[kubelet：把一行字变成一个进程](kubelet-sync.md) · 下一篇：[控制面也会坏，坏了以后还剩什么](control-plane-ha.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
