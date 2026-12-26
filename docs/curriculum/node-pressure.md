# 节点压力与驱逐：机器自己撑不住的时候

<a id="节点压力与驱逐"></a>
<a id="步骤-1读节点条件与可分配资源"></a>
<a id="步骤-2读心跳与租约"></a>
<a id="步骤-3读驱逐信号与历史驱逐事件"></a>
<a id="步骤-4对照驱逐排序规则"></a>
<a id="步骤-5分清失联驱逐与压力驱逐的时间窗口"></a>
<a id="心跳grace-period-与污点的时间线"></a>
<a id="驱逐信号排序与-qos-的真实边界"></a>

第十部分 让集群长期运转

容器的上限管得住自己，却管不住整台机器被所有人一起吃光。这一课把节点逼到内存、进程编号和磁盘三条红线，看 kubelet 驱逐与 Linux 内核 OOM 怎样赛跑，再拉掉一台机器的电源，分清资源压力和节点失联两套完全不同的驱逐。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/node-pressure) · 约 49 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一部分我们给集群添了控制器、给 Pod 塞进代理，又给高风险应用套上了轻量虚拟机。多出来的每一兆内存和临时文件，最终都压在同一台节点的物理资源上。

申请与上限那一课看过单个容器撞上 `memory.max` 被内核杀掉，也留了一个问题：大家合起来把整台机器的内存、磁盘或进程编号吃光时，先赶走谁，又由谁来赶？

这其实是一场赛跑。一边是节点上的 kubelet，每十秒看一次整机水位，排好队、一次请走一个 Pod；另一边是 Linux 内核，在连一页内存都分不出来的那一刻直接按分数杀进程。谁先到，要看阈值留了多少余地，也要看资源涨得多快。

## 机器不会把全部家当都分出去

本课的动作都在 node-2（2 个 CPU、约 2.4 GiB 内存、19 GiB 根分区、swap 为 0）和 node-3 上，在 node-1 上观察。先查 node-2 报出的总量 `capacity`、可分配量 `allocatable` 和 kubelet 配置：

```console
[node-1]$ kubectl get node node-2 -o json | jq -c '.status | {capacity, allocatable}'; kubectl get --raw /api/v1/nodes/node-2/proxy/configz | jq '.kubeletconfig | {evictionHard, evictionSoft, systemReserved, kubeReserved, enforceNodeAllocatable, evictionPressureTransitionPeriod, imageGCHighThresholdPercent, imageGCLowThresholdPercent, imageMinimumGCAge}'
{"capacity":{"cpu":"2","ephemeral-storage":"19776492Ki","hugepages-1Gi":"0","hugepages-2Mi":"0","memory":"2512804Ki","pods":"50"},"allocatable":{"cpu":"2","ephemeral-storage":"18226014998","hugepages-1Gi":"0","hugepages-2Mi":"0","memory":"2410404Ki","pods":"50"}}
{
  "evictionHard": {
    "imagefs.available": "15%",
    "imagefs.inodesFree": "5%",
    "memory.available": "100Mi",
    "nodefs.available": "10%",
    "nodefs.inodesFree": "5%"
  },
  "evictionSoft": null,
  "systemReserved": null,
  "kubeReserved": null,
  "enforceNodeAllocatable": [
    "pods"
  ],
  "evictionPressureTransitionPeriod": "5m0s",
  "imageGCHighThresholdPercent": 85,
  "imageGCLowThresholdPercent": 80,
  "imageMinimumGCAge": "2m0s"
}
[node-2]$ echo $(($(cat /sys/fs/cgroup/kubepods.slice/memory.max) / 1024)) Ki; df -B1 --output=size / | tail -1; cat tune.sh; ./tune.sh default
2512804 Ki
20251127808
#!/bin/bash
# tune.sh <default|early|soft|pid|down>：在 node-2 上改 kubelet 的配置再重启它，每次都从原来那份改起。down 还原
f=/var/lib/kubelet/config.yaml; b=/root/kubelet.config.bak
[ -f $b ] || cp $f $b; cp $b $f
sed -i 's/^evictionPressureTransitionPeriod: .*/evictionPressureTransitionPeriod: 30s/' $f       # 压力解除后再观察多久，默认 5 分钟
rest='nodefs.available: 10%, nodefs.inodesFree: 5%, imagefs.available: 15%, imagefs.inodesFree: 5%'  # 只写一项的话，其余默认值会变成 0，所以要写全
case $1 in
early) echo "evictionHard: {memory.available: 500Mi, $rest}" >> $f;;
soft) echo "evictionHard: {memory.available: 100Mi, $rest}
evictionSoft: {memory.available: 900Mi}
evictionSoftGracePeriod: {memory.available: 20s}
evictionMaxPodGracePeriod: 5" >> $f;;
pid) echo "evictionHard: {pid.available: 18k, memory.available: 100Mi, $rest}" >> $f;;
down) mv $b $f;;
esac
grep '^eviction' $f; systemctl restart kubelet
evictionPressureTransitionPeriod: 30s
```

先比内存这一项。总量是 2512804 Ki，可分配只有 2410404 Ki，正好少了 102400 Ki，也就是 100 MiB。扣掉的就是上面 `evictionHard` 里写的 `memory.available`，它叫硬阈值，可用内存低于这条线，kubelet 就马上动手。

磁盘也一样：18226014998 字节正好是 19776492 Ki 的九成，扣掉的是 `nodefs.available` 的 10%。调度器算座位时看的是 `Allocatable`（可分配），不是机器总量。

翻看 kubelet 算保留量的源码，调度要扣掉的是三项之和：

pkg/kubelet/cm/node\_container\_manager\_linux.go:279-299（Kubernetes v1.34.10）

```go
func (cm *containerManagerImpl) GetNodeAllocatableReservation() v1.ResourceList {
	evictionReservation := hardEvictionReservation(cm.HardEvictionThresholds, cm.capacity)
	result := make(v1.ResourceList)
	for k := range cm.capacity {
		value := resource.NewQuantity(0, resource.DecimalSI)
		if cm.NodeConfig.SystemReserved != nil {
			value.Add(cm.NodeConfig.SystemReserved[k])
		}
		if cm.NodeConfig.KubeReserved != nil {
			value.Add(cm.NodeConfig.KubeReserved[k])
		}
		if evictionReservation != nil {
			value.Add(evictionReservation[k])
		}
		if !value.IsZero() {
			result[k] = *value
		}
	}
	return result
}
```

这里的 `systemReserved`（给系统服务）和 `kubeReserved`（给 kubelet 和容器运行时）在实验机上都为空，仅据源码与官方文档说明。生产节点应当写上这两项，免得系统进程和业务抢内存。

注意 `kubepods.slice` 的 `memory.max` 依然是 2512804 Ki。同文件里算总目录上限时只扣前两项、不扣硬阈值，所以这 100 MiB 只在调度时预留，真跑起来容器们照样能把机器吃满。

为后面少等，tune.sh 把压力解除后的观察期 `evictionPressureTransitionPeriod` 从默认 5 分钟改成 30 秒。

改 `evictionHard` 时只写一项会把其余默认项清零，所以脚本把五项写全（也可开 `mergeDefaultEvictionSettings: true`）。

kubelet 监控五类驱逐信号，各自对应节点上的条件：

| 信号 | 看哪里 | 默认硬阈值 | 节点条件 |
| --- | --- | --- | --- |
| memory.available | 总内存减去整机工作集 | 100Mi | MemoryPressure |
| nodefs.available / nodefs.inodesFree | kubelet 目录磁盘与 inode | 10% / 5% | DiskPressure |
| imagefs.available / imagefs.inodesFree | 镜像与可写层磁盘与 inode | 15% / 5% | DiskPressure |
| pid.available | 整机还能起多少进程 | 无默认值 | PIDPressure |

node-2 只有一个分区，两种磁盘信号看的是同一块盘，先撞上 15% 那条线。

那 `memory.available` 怎样算？页缓存那一课说过，节点压力依据的也是整机工作集。我们用 avail.sh 照 kubelet 的算法算「可用」，在清缓存、读 600 MiB 文件和再读三遍后与内核的 `MemAvailable` 对比：

```console
[node-2]$ cat avail.sh; ./avail.sh; dd if=/dev/urandom of=/root/big bs=1M count=600 2> /dev/null; sync; echo 3 > /proc/sys/vm/drop_caches; echo; echo "清掉页缓存以后："; ./avail.sh; cat /root/big > /dev/null; echo; echo "读一遍 600 MiB 的文件以后："; ./avail.sh; for i in 1 2 3; do cat /root/big > /dev/null; done; echo; echo "再读三遍以后："; ./avail.sh; rm /root/big; echo 3 > /proc/sys/vm/drop_caches
#!/bin/bash
# avail.sh：照 kubelet 的算法，用这台机器的两个文件算出「还有多少内存可用」，再和内核自己的估计比
g(){ awk -v k=$1 '$1==k {print $2}' /sys/fs/cgroup/memory.stat; }; m(){ awk -v k=$1: '$1==k {print $2*1024}' /proc/meminfo; }
T=$(m MemTotal); A=$(g anon); F=$(g file); I=$(g inactive_file); M=1048576
echo "总数 $((T/M))  匿名 $((A/M))  页缓存 $((F/M))（其中不活跃 $((I/M))）  工作集 = 匿名 + 页缓存 - 不活跃 = $(((A+F-I)/M))"
echo "kubelet 的可用 = 总数 - 工作集 = $(((T-A-F+I)/M)) MiB；  内核的 MemAvailable $(($(m MemAvailable)/M)) MiB，MemFree $(($(m MemFree)/M)) MiB"
总数 2453  匿名 193  页缓存 321（其中不活跃 9）  工作集 = 匿名 + 页缓存 - 不活跃 = 505
kubelet 的可用 = 总数 - 工作集 = 1948 MiB；  内核的 MemAvailable 1900 MiB，MemFree 1766 MiB

清掉页缓存以后：
总数 2453  匿名 193  页缓存 199（其中不活跃 5）  工作集 = 匿名 + 页缓存 - 不活跃 = 387
kubelet 的可用 = 总数 - 工作集 = 2066 MiB；  内核的 MemAvailable 1929 MiB，MemFree 1917 MiB

读一遍 600 MiB 的文件以后：
总数 2453  匿名 193  页缓存 800（其中不活跃 605）  工作集 = 匿名 + 页缓存 - 不活跃 = 387
kubelet 的可用 = 总数 - 工作集 = 2065 MiB；  内核的 MemAvailable 1966 MiB，MemFree 1354 MiB

再读三遍以后：
总数 2453  匿名 193  页缓存 800（其中不活跃 605）  工作集 = 匿名 + 页缓存 - 不活跃 = 387
kubelet 的可用 = 总数 - 工作集 = 2065 MiB；  内核的 MemAvailable 1965 MiB，MemFree 1353 MiB
```

读完 600 MiB 文件，`MemFree` 从 1917 掉到 1354 MiB，kubelet 的可用只从 2066 变到 2065 MiB。不活跃页缓存被扣掉了，所以顺序读大文件不会引来驱逐。但活跃页缓存仍算进工作集，不能把「页缓存不算」说死。

真正危险的是另一个落差：清缓存后 kubelet 报 2066 MiB，内核的 `MemAvailable` 只报 1929 MiB，差了 137 MiB。

原因在 cgroup v2 统计口径（`opencontainers/cgroups/fs2/memory.go`）：它只把 `anon + file` 算作内存用量，漏掉了内核自己占的那些：页表、内核栈、内核各种小对象（日志里的 slab），还有内核永远给自己留着应急的一小块。

另外据官方文档，有的节点会预先锁定一批大块的连续内存，留给特定程序用，这叫大页。从 v1.37 起，算可用内存时默认先把大页扣掉。

## 一场赛跑：kubelet 驱逐还是内核先杀

我们在 node-2 上放五个 Pod 测试内存耗尽。里面跑的 eat 程序收三个参数：先占多少 MiB、每秒再多要多少 MiB、涨到多少停：

- keep：申请等于上限（Guaranteed），申请 200 MiB，用 150 MiB；
- within：只写内存申请 200 MiB（Burstable），用 100 MiB，没超申请；
- quiet：没写任何资源（BestEffort），跑着 notes，只用几 MiB；
- vip：高优先级 1000，申请 50 MiB 却占 750 MiB，超出申请最多；
- over：普通优先级 0，申请 100 MiB，先占 200 MiB 再每秒涨 5 MiB，另挂 `minAvailable: 1` 的 PDB。

先用默认 100 MiB 硬阈值跑。watch.sh 每秒轮询 kubelet 算出的可用内存、条件、污点和各 Pod 状态，有变化才打印；ev.sh 挑出 kubelet 驱逐管理器的日志：

```console
[node-1]$ cat cast.yaml over.yaml; kubectl apply -f cast.yaml; kubectl wait --for=condition=Ready pod keep within quiet vip; sleep 12
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata: {name: vip}
value: 1000
---
apiVersion: v1
kind: Pod                                             # 申请等于上限，用 150
metadata: {name: keep, namespace: demo}
spec:
  nodeSelector: {kubernetes.io/hostname: node-2}
  containers: [{name: eat, image: "docker.io/library/eat:v1", args: ["150", "0", "150"], resources: {requests: {cpu: 10m, memory: 200Mi}, limits: {cpu: 10m, memory: 200Mi}}}]
---
apiVersion: v1
kind: Pod                                             # 申请 200，用 100，没超过申请
metadata: {name: within, namespace: demo}
spec:
  nodeSelector: {kubernetes.io/hostname: node-2}
  containers: [{name: eat, image: "docker.io/library/eat:v1", args: ["100", "0", "100"], resources: {requests: {memory: 200Mi}}}]
---
apiVersion: v1
kind: Pod                                             # 什么都没写，但只用几 MiB
metadata: {name: quiet, namespace: demo}
spec:
  nodeSelector: {kubernetes.io/hostname: node-2}
  containers: [{name: notes, image: "docker.io/library/notes:v2"}]
---
apiVersion: v1
kind: Pod                                             # 申请 50，用 750，超出最多；但优先级高
metadata: {name: vip, namespace: demo}
spec:
  priorityClassName: vip
  nodeSelector: {kubernetes.io/hostname: node-2}
  containers: [{name: eat, image: "docker.io/library/eat:v1", args: ["750", "0", "750"], resources: {requests: {memory: 50Mi}}}]
apiVersion: v1
kind: Pod                                             # 申请 100，先用 200，然后每秒多要 5
metadata: {name: over, namespace: demo, labels: {app: over}}
spec:
  nodeSelector: {kubernetes.io/hostname: node-2}
  containers: [{name: eat, image: "docker.io/library/eat:v1", args: ["200", "5", "3000"], resources: {requests: {memory: 100Mi}}}]
---
apiVersion: policy/v1
kind: PodDisruptionBudget                             # 要求 over 一个都不能少
metadata: {name: over, namespace: demo}
spec: {minAvailable: 1, selector: {matchLabels: {app: over}}}
priorityclass.scheduling.k8s.io/vip created
pod/keep created
pod/within created
pod/quiet created
pod/vip created
pod/keep condition met
pod/within condition met
pod/quiet condition met
pod/vip condition met
[node-1]$ kubectl apply -f over.yaml; ./watch.sh 170 memory
pod/over created
poddisruptionbudget.policy/over created
10:05:57 可用 1023 MiB  MemoryPressure=False 污点=  keep=running over=ContainerCreating quiet=running vip=running within=running
10:05:58 可用 966 MiB  MemoryPressure=False 污点=  keep=running over=running quiet=running vip=running within=running
...
10:07:28 可用 300 MiB  MemoryPressure=False 污点=  keep=running over=running quiet=running vip=running within=running
...
10:08:19 可用 270 MiB  MemoryPressure=False 污点=  keep=running over=running quiet=running vip=running within=running
10:08:41 可用 227 MiB  MemoryPressure=False 污点=  keep=running over=running quiet=running vip=running within=running
10:08:42 可用 1127 MiB  MemoryPressure=False 污点=  keep=running over=OOMKilled quiet=running vip=running within=running
10:08:43 可用 1127 MiB  MemoryPressure=False 污点=  keep=running over=running(重启1) quiet=running vip=running within=running
[node-2]$ cat ev.sh; ./ev.sh "$(cat t0)" 8; journalctl -k --since "$(cat t0)" -o short-precise --no-hostname | grep -E "Killed process|invoked oom" | cut -c8-260 | head -6; journalctl -k --since "$(cat t0)" -o cat | grep -m1 -A12 "^Mem-Info"; journalctl -u kubelet --since "$(cat t0)" -o cat | grep "Housekeeping took" | sort -t= -k4 | tail -2 | cut -c1-200
#!/bin/bash
# ev.sh <起始时刻>：从 kubelet 日志里挑出驱逐管理器的话
journalctl -u kubelet --since "$1" -o cat | grep -E 'eviction_manager|image_gc_manager|SystemOOM|oom' | grep -vE 'no resources are starved|Eviction manager: (synchronize|starting)' | sed -E 's/^.[0-9]{4} ([0-9:.]{12})[0-9]* +[0-9]+ ([a-z_]+\.go):[0-9]+\]/\1 \2/' | cut -c1-260 | awk '{k=substr($0,14)} !(k in s){s[k]=1; print}' | head -${2:-30}
10:08:40.681235 kernel: kubelet invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=-999
10:08:41.322649 kernel: Out of memory: Killed process 371608 (eat) total-vm:2266376kB, anon-rss:1040864kB, file-rss:0kB, shmem-rss:0kB, UID:0 pgtables:2120kB oom_score_adj:960
...
Mem-Info:
active_anon:312617 inactive_anon:268525 isolated_anon:0
 active_file:0 inactive_file:10 isolated_file:0
 unevictable:0 dirty:0 writeback:0
 slab_reclaimable:6317 slab_unreclaimable:9216
 mapped:147 shmem:2047 pagetables:2151
...
 free:19896 free_pcp:0 free_cma:0
...
E1226 10:08:41.049133  370666 kubelet.go:2623] "Housekeeping took longer than expected" err="housekeeping took too long" expected="1s" actual="5.32s"
```

可用内存刚掉到 227 MiB，离默认 100 MiB 还远，over 就被内核杀了。ev.sh 一行驱逐记录都没有，`MemoryPressure` 全程是 `False`。

内核账本把原因写明了：匿名页合 2270 MiB，页缓存只剩 10 页，空闲页落到 19896 页（约 78 MiB），撞上了内核保命底线。上一节那个一百多兆的统计盲区让 kubelet 以为还有余地，其实早分不出页了。

出事前机器已经很慢：页缓存挤光后代码页反复回读，kubelet 本该 1 秒做完的巡查花了 5.32 秒。最后整机 OOM 杀掉 over，容器在原 Pod 里原地重启。注意这是 2.4 GiB 小内存机器的实测，大内存节点表现不同。

既然 100 MiB 来不及，我们用 `./tune.sh early` 把硬阈值抬到 500 MiB，清空后重放五个 Pod。动手前先猜一下：

先猜一下：硬阈值抬高到 500 MiB，且走驱逐接口请 over 离开已被它的 PDB（minAvailable: 1）拒绝。现在 over 每秒涨 5 MiB 跌破 500 MiB，kubelet 第一个请走谁？

1. quiet，因为它是唯一没写申请的 BestEffort Pod
2. vip，因为它占了 750 MiB，超出申请最多
3. over，因为它优先级不如 vip，又比 quiet 超出得多

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

kubelet 排队不看 QoS 等级，依次比「是否超申请」「优先级」「超出量」。quiet、over、vip 都超了申请，vip 优先级高退后，同级里 over 超出约 270 MiB、quiet 只用几 MiB，因此 over 排第一。PDB 只在 API Server 的驱逐接口拦截，挡不住本机 kubelet。

</details>

看实测结果。先核对改完阈值后的 `allocatable`，再测试走驱逐接口请 over 走，然后让 over 把水位压过 500 MiB；污点一亮，就再提交一个不写申请、指定要去 node-2 的新 Pod late，看它进不进得来：

```console
[node-1]$ kubectl get node node-2 -o json | jq -c '.status | {capacity: .capacity.memory, allocatable: .allocatable.memory}'
{"capacity":"2512804Ki","allocatable":"2000804Ki"}
...
[node-1]$ cat evict.json; kubectl apply -f over.yaml; kubectl wait --for=condition=Ready pod/over > /dev/null; sleep 2; echo "走驱逐接口请 over 离开："; kubectl create --raw /api/v1/namespaces/demo/pods/over/eviction -f evict.json; (sleep 1; while ! kubectl get node node-2 -o jsonpath="{.spec.taints[*].key}" | grep -q memory; do sleep 1; done; kubectl apply -f late.yaml > /dev/null) & ./watch.sh 120 memory
{"apiVersion": "policy/v1", "kind": "Eviction", "metadata": {"name": "over", "namespace": "demo"}}
pod/over created
poddisruptionbudget.policy/over created
走驱逐接口请 over 离开：
Error from server (TooManyRequests): Cannot evict pod as it would violate the pod's disruption budget.
10:10:06 可用 929 MiB  MemoryPressure=False 污点=  keep=running over=running quiet=running vip=running within=running
10:10:19 可用 678 MiB  MemoryPressure=False 污点=  keep=running over=running quiet=running vip=running within=running
10:10:32 可用 581 MiB  MemoryPressure=False 污点=  keep=running over=running quiet=running vip=running within=running
10:10:45 可用 533 MiB  MemoryPressure=False 污点=  keep=running over=running quiet=running vip=running within=running
10:10:50 可用 481 MiB  MemoryPressure=False 污点=  keep=running over=Evicted quiet=running vip=running within=running
10:10:58 可用 921 MiB  MemoryPressure=False 污点=  keep=running over=Evicted quiet=running vip=running within=running
10:11:01 可用 921 MiB  MemoryPressure=True 污点=memory-pressure  keep=running late=Pending over=Evicted quiet=running vip=running within=running
...
10:11:32 可用 915 MiB  MemoryPressure=False 污点=  keep=running late=ContainerCreating over=Evicted quiet=running vip=running within=running
10:11:33 可用 915 MiB  MemoryPressure=False 污点=  keep=running late=running over=Evicted quiet=running vip=running within=running
```

再看 over 的状态、late 的调度事件，以及 node-2 上 kubelet 排出的整张名单：

```console
[node-1]$ ...; kubectl get pod over -o json | jq -c '.status | {phase, reason, message, conditions: [.conditions[] | select(.type=="DisruptionTarget") | {type, reason, message}]}'; kubectl get events --field-selector involvedObject.name=late -o custom-columns=原因:.reason,内容:.message; ...; kubectl get pods; kubectl get pdb
...
{"phase":"Failed","reason":"Evicted","message":"The node was low on resource: memory. Threshold quantity: 500Mi, available: 493128Ki. Container eat was using 379152Ki, request is 100Mi, has larger consumption of memory. ","conditions":[{"type":"DisruptionTarget","reason":"TerminationByKubelet","message":"The node was low on resource: memory. Threshold quantity: 500Mi, available: 493128Ki. Container eat was using 379152Ki, request is 100Mi, has larger consumption of memory. "}]}
原因                 内容
FailedScheduling   0/3 nodes are available: 1 node(s) had untolerated taint(s), 2 node(s) didn't match Pod's node affinity/selector. no new claims to deallocate, preemption: 0/3 nodes are available: 3 Preemption is not helpful for scheduling.
Scheduled          Successfully assigned demo/late to node-2
...
NAME     READY   STATUS    RESTARTS   AGE
keep     1/1     Running   0          2m28s
late     1/1     Running   0          67s
over     0/1     Error     0          2m4s
quiet    1/1     Running   0          2m28s
vip      1/1     Running   0          2m28s
within   1/1     Running   0          2m28s
NAME   MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
over   1               N/A               0                     2m5s
[node-2]$ ./ev.sh "$(cat t0)"; echo "内核杀了 $(journalctl -k --since "$(cat t0)" -o cat | grep -c "Killed process") 个"
10:10:50.032 eviction_manager.go "Eviction manager: attempting to reclaim" resourceName="memory"
10:10:50.032 eviction_manager.go "Eviction manager: must evict pod(s) to reclaim" resourceName="memory"
10:10:50.033 eviction_manager.go "Eviction manager: pods ranked for eviction" pods=["demo/over","demo/quiet","demo/vip","kube-system/kube-proxy-klrgn","demo/keep","demo/within","kube-system/coredns-c8ccb745-hkfl5","kube-flannel/kube-flannel-ds-phxz7"]
10:10:50.191 eviction_manager.go "Eviction manager: pod is evicted successfully" pod="demo/over"
10:10:50.191 eviction_manager.go "Eviction manager: pods evicted, waiting for pod to be cleaned up" pods=["demo/over"]
10:10:51.192 eviction_manager.go "Eviction manager: pods successfully cleaned up" pods=["demo/over"]
内核杀了 0 个
```

这次 kubelet 赢了，内核杀 0 个。代价也很直白：阈值抬到 500 MiB，可分配内存立刻降到 2000804 Ki，平时少分出 400 MiB。

开头走驱逐接口，API Server 尊重 PDB 回了 429；水位跌到 481 MiB 时，kubelet 直接把 over 请走，完全不问 PDB。

over 被赶走后停在 `Failed`，原因是 `Evicted`，不再原地重启（Deployment 管的会在别处补）。注意 `kubectl get pods` 只显示 `Error`，真要确认是不是被驱逐，得看 `.status.reason`。

kubelet 每轮只请走一个，清完后可用回到 921 MiB，其余四个不动。

十秒后节点才报出 `MemoryPressure=True` 与污点，把新来的 late 挡在 `Pending`，满 30 秒观察期（默认 5 分钟）撤掉污点后它才调度上去。

kubelet 排队的规则就在这十几行源码里：

pkg/kubelet/eviction/helpers.go:816-833（Kubernetes v1.34.10）

```go
// rankMemoryPressure orders the input pods for eviction in response to memory pressure.
// It ranks by whether or not the pod's usage exceeds its requests, then by priority, and
// finally by memory usage above requests.
func rankMemoryPressure(pods []*v1.Pod, stats statsFunc) {
	orderedBy(exceedMemoryRequests(stats), priority, memory(stats)).Sort(pods)
}

// rankPIDPressure orders the input pods by priority in response to PID pressure.
func rankPIDPressure(pods []*v1.Pod, stats statsFunc) {
	orderedBy(priority, process(stats)).Sort(pods)
}

// rankDiskPressureFunc returns a rankFunc that measures the specified fs stats.
func rankDiskPressureFunc(fsStatsToMeasure []fsStatsType, diskResource v1.ResourceName) rankFunc {
	return func(pods []*v1.Pod, stats statsFunc) {
		orderedBy(exceedDiskRequests(stats, fsStatsToMeasure, diskResource), priority, disk(stats, fsStatsToMeasure, diskResource)).Sort(pods)
	}
}
```

三种排法都是先比第一项，平手再比第二项。内存下超申请的排前半截，再按优先级和超出量排，并不直接看 QoS 等级——BestEffort 的 quiet 因为只用几 MiB，排在 over 后面。

阈值抬高到 500 MiB 就高枕无忧了吗？删掉 late 和 over，留着另外四个，放进一个叫 rush 的 Pod：申请 600 MiB，每秒涨 2000 MiB：

```console
[node-1]$ cat rush.yaml; kubectl get pods; kubectl apply -f rush.yaml; ./watch.sh 45 memory
apiVersion: v1
kind: Pod                                             # 申请 600，每秒多要 2000
metadata: {name: rush, namespace: demo}
spec:
  nodeSelector: {kubernetes.io/hostname: node-2}
  restartPolicy: Never
  containers: [{name: eat, image: "docker.io/library/eat:v1", args: ["10", "2000", "3000"], resources: {requests: {memory: 600Mi}}}]
...
pod/rush created
10:12:17 可用 909 MiB  MemoryPressure=False 污点=  keep=running quiet=running rush=ContainerCreating vip=running within=running
10:12:18 可用 909 MiB  MemoryPressure=False 污点=  keep=running quiet=running rush=running vip=running within=running
10:12:21 可用 1059 MiB  MemoryPressure=False 污点=  keep=running quiet=running rush=OOMKilled vip=OOMKilled within=running
10:12:22 可用 1059 MiB  MemoryPressure=False 污点=  keep=running quiet=running rush=OOMKilled vip=running(重启1) within=running
[node-2]$ journalctl -k --since "$(cat t1)" -o short-precise --no-hostname | grep -E "oom-kill:|Killed process|invoked oom" | cut -c8-330; ...
10:12:19.152959 kernel: kubelet invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=-999
...
10:12:19.549713 kernel: Out of memory: Killed process 373608 (eat) total-vm:1994760kB, anon-rss:770228kB, file-rss:128kB, shmem-rss:0kB, UID:0 pgtables:1588kB oom_score_adj:980
...
10:12:19.995037 kernel: systemd invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=100
...
10:12:20.113165 kernel: Out of memory: Killed process 375298 (eat) total-vm:3080456kB, anon-rss:1794604kB, file-rss:0kB, shmem-rss:0kB, UID:0 pgtables:3592kB oom_score_adj:756
```

不到 2 秒内存就空了。kubelet 默认每 10 秒看一次（文档里有 `kernelMemcgNotification` 可走内核实时通知，本课未实测），根本赶不上，还是内核先动手。

而且第一个死的是 373608 号 vip——它一动不动、优先级最高，反倒先挨刀；半秒后内核才杀 375298 号 rush。从同一份内核日志补读两次动手前各 eat 进程的页数和修正值：

```console
[node-2]$ journalctl -k --since "2026-12-26 10:12:15" --until "2026-12-26 10:12:22" -o short-precise --no-hostname | grep -E "invoked oom|total_vm|\] .* eat$" | cut -c1-150
Dec 26 10:12:19.152959 kernel: kubelet invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=-999
Dec 26 10:12:19.450339 kernel: [  pid  ]   uid  tgid total_vm      rss pgtables_bytes swapents oom_score_adj name
Dec 26 10:12:19.488731 kernel: [ 373608]     0 373608   498690   192589  1626112        0           980 eat
Dec 26 10:12:19.489401 kernel: [ 373639]     0 373639   332290    26183   294912        0           919 eat
Dec 26 10:12:19.490744 kernel: [ 373736]     0 373736   345154    39481   401408        0          -997 eat
Dec 26 10:12:19.532190 kernel: [ 375298]     0 375298   565314   256386  2138112        0           756 eat
Dec 26 10:12:19.995037 kernel: systemd invoked oom-killer: gfp_mask=0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP), order=0, oom_score_adj=100
Dec 26 10:12:20.087574 kernel: [  pid  ]   uid  tgid total_vm      rss pgtables_bytes swapents oom_score_adj name
Dec 26 10:12:20.109588 kernel: [ 373639]     0 373639   332290    26183   294912        0           919 eat
Dec 26 10:12:20.110124 kernel: [ 373736]     0 373736   345154    39481   401408        0          -997 eat
Dec 26 10:12:20.113050 kernel: [ 375298]     0 375298   770114   448651  3678208        0           756 eat
```

用内存上限与 OOM 和申请与上限两课的公式一算就清楚。第一次动手时，vip 占 192589 页（千分之 307）加 `oom_score_adj` 980 得 1287 分；rush 占 256386 页（千分之 408）加 756 只得 1164 分。

于是 vip 先死。半秒后 rush 涨到 448651 页（千分之 714 加 756 得 1470），这才轮到它。

<strong>优先级只对 kubelet 有用，对内核毫无用处；想让重要服务活下来，靠的是把内存申请写够，而不是把优先级写高。</strong>

## 软阈值与进程编号：给一点缓冲，别漏掉另一张账单

硬阈值跨线立刻动手，而且源码写死只给 1 秒退出。想要躲过短毛刺、真持续紧张时再体面请人走，就配软阈值 `evictionSoft`。

清场后我们用 `./tune.sh soft` 设软阈值 900 MiB、连续低于它满 20 秒才动手、最多给 5 秒退出，再放一个涨到 1250 MiB 的 Pod soft：

```console
[node-2]$ ./tune.sh soft; date "+%F %T" > t4
evictionPressureTransitionPeriod: 30s
evictionHard: {memory.available: 100Mi, nodefs.available: 10%, nodefs.inodesFree: 5%, imagefs.available: 15%, imagefs.inodesFree: 5%}
evictionSoft: {memory.available: 900Mi}
evictionSoftGracePeriod: {memory.available: 20s}
evictionMaxPodGracePeriod: 5
[node-1]$ cat soft.yaml; kubectl apply -f soft.yaml; ./watch.sh 80 memory; kubectl get pod soft -o jsonpath="{.status.message}{\"\n\"}"
apiVersion: v1
kind: Pod                                             # 先用 1000，每秒多要 20，到 1250 就停住
metadata: {name: soft, namespace: demo}
spec:
  nodeSelector: {kubernetes.io/hostname: node-2}
  containers: [{name: eat, image: "docker.io/library/eat:v1", args: ["1000", "20", "1250"]}]
pod/soft created
10:13:47 可用 1985 MiB  MemoryPressure=False 污点=  soft=ContainerCreating
10:13:49 可用 1985 MiB  MemoryPressure=False 污点=  soft=running
10:13:59 可用 800 MiB  MemoryPressure=True 污点=memory-pressure  soft=running
10:14:00 可用 800 MiB  MemoryPressure=True 污点=memory-pressure  soft=running
10:14:17 可用 716 MiB  MemoryPressure=True 污点=memory-pressure  soft=Evicted
10:14:30 可用 1973 MiB  MemoryPressure=True 污点=memory-pressure  soft=Evicted
...
10:14:49 可用 1973 MiB  MemoryPressure=False 污点=  soft=Evicted
...
The node was low on resource: memory. Threshold quantity: 900Mi, available: 733940Ki. Container eat was using 1257Mi, request is 0, has larger consumption of memory. 
```

soft 跑起来不久，可用内存就跌破 900 MiB。节点马上报了压力、挂上污点，挡住新的 Pod；soft 自己却又多留了一阵，10:14:17 才被请走。期间要是自己降回去，就当没发生过。

表面上看，从 10:13:59 到 10:14:17 只有 18 秒，不到 20。那是因为倒计时从 kubelet 自己发现越线算起，脚本看到节点状态变化，要晚上一两秒。

软阈值给的退出宽限，在 `eviction_manager.go` 里取 `evictionMaxPodGracePeriod` 和 Pod 自己宽限期的较小值；不写就是 0 秒。每轮同样最多只赶一个。

进程数与 fork 炸弹那一课说过，节点的进程编号快用完时 Kubernetes 也会赶人。这项 `pid.available` 没有默认值，我们用 `./tune.sh pid` 设成 18k，再放进 quiet 和一口气起 1200 个进程的 crowd：

```console
[node-2]$ ./tune.sh pid; cat /proc/sys/kernel/threads-max /proc/sys/kernel/pid_max /proc/loadavg; date "+%F %T" > t5
evictionPressureTransitionPeriod: 30s
evictionHard: {pid.available: 18k, memory.available: 100Mi, nodefs.available: 10%, nodefs.inodesFree: 5%, imagefs.available: 15%, imagefs.inodesFree: 5%}
19028
4194304
0.08 0.17 0.17 4/213 377361
[node-1]$ cat crowd.yaml; kubectl apply -f crowd.yaml; kubectl wait --for=condition=Ready pod crowd quiet; ./watch.sh 75 pid; kubectl get pods; kubectl get pod crowd -o jsonpath="{.status.message}{\"\n\"}"
apiVersion: v1
kind: Pod                                             # 起 1200 个什么也不干的进程
metadata: {name: crowd, namespace: demo}
spec:
  nodeSelector: {kubernetes.io/hostname: node-2}
  terminationGracePeriodSeconds: 1
  containers: [{name: box, image: "registry.k8s.io/e2e-test-images/busybox:1.36.1-1", command: [sh, -c, "sleep 15; for i in $(seq 1200); do sleep 3600 & done; wait"]}]
---
apiVersion: v1
kind: Pod
metadata: {name: quiet, namespace: demo}
spec:
  nodeSelector: {kubernetes.io/hostname: node-2}
  containers: [{name: notes, image: "docker.io/library/notes:v2"}]
...
10:15:52 可用 18772 个编号  PIDPressure=False 污点=  crowd=running quiet=running
10:16:04 可用 18777 个编号  PIDPressure=False 污点=  crowd=running quiet=running
10:16:11 可用 17577 个编号  PIDPressure=True 污点=pid-pressure  crowd=running quiet=running
10:16:12 可用 18789 个编号  PIDPressure=True 污点=pid-pressure  crowd=Evicted quiet=running
...
10:16:52 可用 18791 个编号  PIDPressure=False 污点=  crowd=Evicted quiet=running
...
NAME    READY   STATUS    RESTARTS   AGE
crowd   0/1     Error     0          77s
quiet   1/1     Running   0          77s
The node was low on resource: pids. Threshold quantity: 18k, available: 17577. 
```

这台机器最多 19028 个进程（取 `threads-max` 与 `pid_max` 的较小值）。1200 个进程一起起来，可用掉到 17577，立刻挂上 `pid-pressure` 污点。

按前面的 `rankPIDPressure`，进程编号没法申请，只看优先级和进程数，于是 crowd 被请走、quiet 没事。

不过生产里更该配单个 Pod 的 `podPidsLimit`，别等到整机告急才收拾。跑完后我们用 `./tune.sh default` 还原默认阈值。

## 磁盘告急：先清镜像，再查是谁占的

OverlayFS 那一课提醒过，容器可写层默认没有大小限制，写猛了能把整台机器的磁盘塞满。想先管住单个乱写的 Pod，可以给容器加 `limits.ephemeral-storage`：

```console
[node-1]$ cat limit.yaml; date +%T; kubectl apply -f limit.yaml; for i in $(seq 60); do [ "$(kubectl get pod diary -o jsonpath={.status.reason})" = Evicted ] && break; sleep 1; done; date +%T; kubectl get pod diary; kubectl get pod diary -o jsonpath="{.status.message}{\"\n\"}"
apiVersion: v1
kind: Pod                                             # 自己给自己定了 50Mi 的磁盘上限，却写 80
metadata: {name: diary, namespace: demo}
spec:
  nodeSelector: {kubernetes.io/hostname: node-2}
  terminationGracePeriodSeconds: 1
  containers: [{name: box, image: "registry.k8s.io/e2e-test-images/busybox:1.36.1-1", command: [sh, -c, "dd if=/dev/zero of=/diary bs=1M count=80; sleep 3600"], resources: {limits: {ephemeral-storage: 50Mi}}}]
10:17:51
pod/diary created
10:18:01
NAME    READY   STATUS   RESTARTS   AGE
diary   0/1     Error    0          10s
Pod ephemeral local storage usage exceeds the total limit of containers 50Mi. 
```

diary 定了 50 MiB 却写了 80 MiB，约 10 秒后被赶走，整台机器还很空。这笔账算可写层、容器日志和 `emptyDir` 的总和；与内存不同，写入当下不会拦住，等下一次检查才驱逐。

整机磁盘真跌破 15% 时，kubelet 先删镜像还是先赶 Pod？我们在 node-2 上放两个 Pod：hog 以后会往自己的可写层里写大文件，现在还一个字没写；quiet 照旧跑着 notes。

然后绕开它们，用 `fallocate` 直接在宿主机上占出一个大文件 `/var/filler`，把可用磁盘压到 2800 MiB（14.5%）：

```console
[node-2]$ date "+%F %T" > t2; df -m / | tail -1; crictl images -q | sort -u | wc -l; T=$(df -m / | tail -1 | awk "{print \$2}"); A=$(df -m / | tail -1 | awk "{print \$4}"); fallocate -l $((A - T*145/1000))M /var/filler; df -m / | tail -1
/dev/vda4          19313  5960     13354  31% /
27
/dev/vda4          19313 16514      2800  86% /
[node-1]$ ./watch.sh 60 nodefs
10:18:05 可用 13354 MiB  DiskPressure=False 污点=  diary=Evicted hog=running quiet=running
10:18:12 可用 2800 MiB  DiskPressure=False 污点=  diary=Evicted hog=running quiet=Completed
10:18:18 可用 2800 MiB  DiskPressure=False 污点=  diary=Evicted hog=running quiet=Completed
10:18:21 可用 2800 MiB  DiskPressure=True 污点=disk-pressure  diary=Evicted hog=running quiet=Completed
10:18:26 可用 2800 MiB  DiskPressure=True 污点=disk-pressure  diary=Evicted hog=Evicted quiet=Completed
...
[node-2]$ ./ev.sh "$(cat t2)" 24; df -m / | tail -1; crictl images -q | sort -u | wc -l; crictl images | cut -c1-90
10:18:11.833 eviction_manager.go "Eviction manager: attempting to reclaim" resourceName="ephemeral-storage"
10:18:11.836 image_gc_manager.go "Attempting to delete unused images"
10:18:11.847 eviction_manager.go "Eviction manager: must evict pod(s) to reclaim" resourceName="ephemeral-storage"
10:18:11.847 eviction_manager.go "Eviction manager: pods ranked for eviction" pods=["demo/quiet","kube-system/coredns-c8ccb745-hkfl5","kube-flannel/kube-flannel-ds-phxz7","kube-system/kube-proxy-klrgn","demo/hog"]
10:18:12.022 eviction_manager.go "Eviction manager: pod is evicted successfully" pod="demo/quiet"
...
10:18:23.097 eviction_manager.go "Eviction manager: cannot evict a critical pod" pod="kube-system/coredns-c8ccb745-hkfl5"
10:18:23.097 eviction_manager.go "Eviction manager: cannot evict a critical pod" pod="kube-flannel/kube-flannel-ds-phxz7"
10:18:23.097 eviction_manager.go "Eviction manager: cannot evict a critical pod" pod="kube-system/kube-proxy-klrgn"
10:18:25.277 eviction_manager.go "Eviction manager: pod is evicted successfully" pod="demo/hog"
...
10:18:26.337 eviction_manager.go "Eviction manager: unable to evict any pods from the node"
/dev/vda4          19313 16513      2801  86% /
27
```

这里连续撞出两件怪事。第一，10:18:11 它确实先试着删镜像，可 27 个一个都没删成。因为 `imageMinimumGCAge` 默认 2 分钟，发现时间记在 kubelet 内存里；刚才我们刚重启过 kubelet，在它眼里所有镜像都不满 2 分钟。

第二，镜像没清掉，它把无辜的 quiet 和 hog 都请走了（quiet 显示 `Completed`，是因为 notes 收到终止信号后自己正常退出，它同样是被驱逐的）。

系统关键 Pod 又赶不动（`cannot evict a critical pod`），磁盘还停在 2801 MiB——占地方的 `/var/filler` 根本不属于任何 Pod。

什么都不动，多等一分钟让镜像满 2 分钟，再看：

```console
10:19:08 可用 2800 MiB  DiskPressure=True 污点=disk-pressure  diary=Evicted hog=Evicted quiet=Completed
10:19:21 可用 4894 MiB  DiskPressure=True 污点=disk-pressure  diary=Evicted hog=Evicted quiet=Completed
...
10:19:53 可用 4894 MiB  DiskPressure=False 污点=  diary=Evicted hog=Evicted quiet=Completed
...
[node-2]$ ./ev.sh "$(cat t3)" 14; df -m / | tail -1
10:19:16.439 eviction_manager.go "Eviction manager: attempting to reclaim" resourceName="ephemeral-storage"
10:19:16.442 image_gc_manager.go "Attempting to delete unused images"
10:19:16.444 image_gc_manager.go "Removing image to free bytes" imageID="sha256:bd0113ae7561bd6e02be5c75906e9de1d8c3c21b7552e5eb0e73572025a9ae38" size=38592626 runtimeHandler=""
...
/dev/vda4          19313 14420      4894  75% /
```

10:19:16 同一轮镜像回收这次生效了，删完闲置镜像，可用空间从 2800 弹回 4894 MiB，30 秒后污点解除。

平时只要磁盘到 85%，kubelet 也会自动把闲置镜像清到 80%。删掉的镜像下次要重拉，所以压力过后新 Pod 往往启动变慢。

我们随后又做了一次补充实测，专门看容器把可写层写满的情况：让 hog 连续写 50 MiB 文件进它的 OverlayFS `upperdir`。

第一次跌破 15% 时，kubelet 先删掉 19 个闲置镜像（26 个剩 7 个），没有赶人就压住了压力。hog 继续写到 3000 MiB 再次破线，kubelet 把它排第一请走，可写层随容器一并删除，磁盘瞬间多出 3000 MiB，quiet 安然留下。

<strong>驱逐只能腾出 Pod 占的地方；磁盘报压时，先查 `df` 和 `du`，分清是闲置镜像、Pod 可写层与日志，还是不属于任何 Pod 的宿主机文件。</strong>

前两种 kubelet 能自救，第三种必须人工清理，而且清完还要等观察期满（默认 5 分钟）污点才会撤。inode 耗尽的原理相同，本课未实测。

## 机器整个没了：另一套时钟，另一套驱逐

如果整台机器突然断电，上面连 kubelet 都不在了，谁来处理它上面的 Pod？

我们部署三份分散在三台节点上的 notes，配好 Service 和一份 `minAvailable: 3` 的 PDB，再在 node-3 上多放一个没有控制器管的 Pod loner。先看一眼准入那一课自动加上的 300 秒容忍，以及 kubelet 那一课见过的租约心跳：

```console
[node-1]$ cat spread.yaml lost.sh; kubectl apply -f spread.yaml; kubectl rollout status deploy notes | tail -1; kubectl wait --for=condition=Ready pod/loner; kubectl get pods -o wide | cut -c1-75; kubectl get pod loner -o json | jq -c ".spec.tolerations[]"; ...; for i in 1 2 3; do kubectl -n kube-node-lease get lease node-3 -o jsonpath="{.spec.renewTime} {.spec.leaseDurationSeconds}{\"\n\"}"; sleep 10; done
...
#!/bin/bash
# lost.sh <秒数>：在 node-1 上每秒看一次 node-3 和 notes，有变化才打印。租约那一栏是「上次续约到现在几秒」，不算变化
end=$(($(date +%s)+$1)); last=
while [ $(date +%s) -lt $end ]; do
  l=$(kubectl -n kube-node-lease get lease node-3 -o jsonpath='{.spec.renewTime}'); age=$(( $(date +%s) - $(date -d "$l" +%s) ))
  n=$(kubectl get node node-3 -o json | jq -r '"Ready=" + (.status.conditions[]|select(.type=="Ready").status) + " 污点=" + ([.spec.taints[]? | (.key|split("/")[1]) + ":" + .effect] | join(","))')
  p=$(kubectl get pods -o json | jq -r '[.items[] | (.metadata.name|sub("notes-[0-9a-z]+-"; "")) + "@" + (.spec.nodeName // "-" | sub("node-"; "")) + (if .metadata.deletionTimestamp then "[要删]" else "" end) + (if any(.status.conditions[]?; .type=="Ready" and .status=="True") then "" else "[未就绪]" end)] | join(" ")')
  e=$(kubectl get endpointslice -l kubernetes.io/service-name=notes -o json | jq '[.items[].endpoints[]? | select(.conditions.ready)] | length')
  if [ "$n $p $e" != "$last" ]; then echo "$(date +%T) 续约在 $age 秒前  $n  可接请求 $e 个  $p"; last="$n $p $e"; fi; sleep 1
done
...
NAME                     READY   STATUS    RESTARTS   AGE   IP             
loner                    1/1     Running   0          2s    198.51.100.165 
notes-5c4d9d6ff7-fgcsr   1/1     Running   0          2s    198.51.100.164 
notes-5c4d9d6ff7-klv28   1/1     Running   0          2s    198.51.100.124 
notes-5c4d9d6ff7-snd4p   1/1     Running   0          2s    198.51.100.24  
{"effect":"NoExecute","key":"node.kubernetes.io/not-ready","operator":"Exists","tolerationSeconds":300}
{"effect":"NoExecute","key":"node.kubernetes.io/unreachable","operator":"Exists","tolerationSeconds":300}
2026-12-26T02:22:10.904559Z 40
2026-12-26T02:22:21.090082Z 40
2026-12-26T02:22:31.469528Z 40
```

接下来在 10:22:50 直接给 node-3 断电，同时每秒通过 Service 发一次请求（共 510 次），10:29:31 再通电。先猜一下结果：

先猜一下：node-3 断电时，notes 有 3 份且 PDB 要求 minAvailable: 3。通过 Service 发出的请求大约会失败多久？替补 Pod 又要等多久才会在别处启动？

1. 请求会失败近 6 分钟，而且 PDB 拦住了驱逐，别处不会补新 Pod
2. 请求大约在前 45 秒里间歇失败，之后剩余两份稳定服务；补出第三份要等 5 分多钟，且 PDB 不会拦住
3. 租约写着 40 秒，第 40 秒同时摘流并补出第三份

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

控制面等满自己的失联宽限期（默认 50 秒，不是租约上的 40 秒）就判节点 Unknown，把死节点上的 Pod 标未就绪并从 Service 摘除，因此业务只在头 45 秒左右间歇超时。补建替补要再等 300 秒 NoExecute 容忍期满，污点驱逐标上删除时间戳后 ReplicaSet 才补建，且不问 PDB。

</details>

看断电到通电的全程记录（`000` 是 curl 一秒超时没有收到应答）：

```console
[node-1]$ ./lost.sh 520 & (for i in $(seq 510); do c=$(curl -s -m 1 -o /dev/null -w "%{http_code}" http://203.0.113.50/); echo "$(date +%T) $c"; sleep 1; done > svc.txt); wait; grep -v " 200" svc.txt | head -20; echo "一共 $(wc -l < svc.txt) 次，不通 $(grep -vc " 200" svc.txt) 次"
10:22:46 续约在 5 秒前  Ready=True 污点=  可接请求 3 个  loner@3 fgcsr@3 klv28@2 snd4p@1
10:23:35 续约在 54 秒前  Ready=Unknown 污点=unreachable:NoSchedule,unreachable:NoExecute  可接请求 2 个  loner@3[未就绪] fgcsr@3[未就绪] klv28@2 snd4p@1
10:28:36 续约在 354 秒前  Ready=Unknown 污点=unreachable:NoSchedule,unreachable:NoExecute  可接请求 2 个  loner@3[要删][未就绪] fgcsr@3[要删][未就绪] klv28@2 snd4p@1 x7sb4@2[未就绪]
10:28:37 续约在 356 秒前  Ready=Unknown 污点=unreachable:NoSchedule,unreachable:NoExecute  可接请求 3 个  loner@3[要删][未就绪] fgcsr@3[要删][未就绪] klv28@2 snd4p@1 x7sb4@2
10:29:54 续约在 1 秒前  Ready=True 污点=unreachable:NoExecute  可接请求 3 个  loner@3[要删][未就绪] fgcsr@3[要删][未就绪] klv28@2 snd4p@1 x7sb4@2
10:29:55 续约在 3 秒前  Ready=True 污点=  可接请求 3 个  klv28@2 snd4p@1 x7sb4@2
10:22:52 000
10:22:54 000
...
10:23:31 000
10:23:35 000
一共 510 次，不通 12 次
10:22:50 断电
10:29:31 通电
[node-1]$ ...; kubectl get events --sort-by=.lastTimestamp -o custom-columns=时间:.lastTimestamp,对象:.involvedObject.name,原因:.reason,内容:.message | grep -iE 'taint|NotReady|loner' | cut -c1-150; ...; kubectl get pods -o wide | cut -c1-75; kubectl get pdb notes
...
2026-12-26T02:23:34Z   loner                    NodeNotReady           Node is not ready
2026-12-26T02:23:34Z   notes-5c4d9d6ff7-fgcsr   NodeNotReady           Node is not ready
2026-12-26T02:28:35Z   notes-5c4d9d6ff7-fgcsr   TaintManagerEviction   Marking for deletion Pod demo/notes-5c4d9d6ff7-fgcsr
2026-12-26T02:28:35Z   loner                    TaintManagerEviction   Marking for deletion Pod demo/loner
...
NAME                     READY   STATUS    RESTARTS   AGE     IP           
notes-5c4d9d6ff7-klv28   1/1     Running   0          9m25s   198.51.100.12
notes-5c4d9d6ff7-snd4p   1/1     Running   0          9m25s   198.51.100.24
notes-5c4d9d6ff7-x7sb4   1/1     Running   0          3m3s    198.51.100.12
NAME    MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
notes   3               N/A               0                     9m25s
```

事件里的 UTC 时刻加 8 小时，四步一环接一环：

- 10:22:41 最后一次续约，10:22:50 断电。头 45 秒里 Service 名单还留着 fgcsr，约三分之一请求撞上死节点，510 次里不通 12 次。
- 10:23:34（距最后续约 53 秒），节点控制器判 node-3 为 `Unknown`，打上两个 `unreachable` 污点，并把两个 Pod 标未就绪。Service 立刻只留 2 个后端，10:23:35 记下最后一次超时，之后全通。
- 10:28:35（满 300 秒容忍），污点驱逐控制器给两个 Pod 打上删除时间戳，没理会 PDB。ReplicaSet 立刻在 node-2 补出 x7sb4，1 秒就绪。
- 10:29:31 通电，10:29:55 node-3 的 kubelet 回来确认旧 Pod 不在了，对象才真正消失、污点撤掉。没有控制器管的 loner 就此没了。

判定失联看的不是租约上写的 40 秒，而是控制面自己的宽限期（默认 50 秒），且按控制面自己的时钟算：

pkg/controller/nodelifecycle/node\_lifecycle\_controller.go:915-927（Kubernetes v1.34.10）

```go
	// Always update the probe time if node lease is renewed.
	// Note: If kubelet never posted the node status, but continues renewing the
	// heartbeat leases, the node controller will assume the node is healthy and
	// take no action.
	observedLease, _ := nc.leaseLister.Leases(v1.NamespaceNodeLease).Get(node.Name)
	if observedLease != nil && (savedLease == nil || savedLease.Spec.RenewTime.Before(observedLease.Spec.RenewTime)) {
		nodeHealth.lease = observedLease
		nodeHealth.probeTimestamp = nc.now()
	}

	if nc.now().After(nodeHealth.probeTimestamp.Add(gracePeriod)) {
		// NodeReady condition or lease was last set longer ago than gracePeriod, so
		// update it to Unknown (regardless of its current value) in the master.
```

只要看到 `RenewTime` 往前走，控制面就记下自己的 `nc.now()`；两台机器系统时钟就算差了几分钟，也不会误判。

还要注意旧对象的去向：10:28:35 后 fgcsr 一直挂着删除时间戳等 node-3 回来确认。

如果机器再也不回来，它就会停在 `Terminating` 直到人工清理或删除节点；StatefulSet 更严格，在第七部分我们见过，不确认旧进程真停不会补同名新 Pod。

另外据官方文档，一旦大面积节点同时失联，控制面会放慢甚至暂停污点驱逐，免得网络抖一下把集群搬空。想让无状态服务断电后更快补建，可以把那两条 `tolerationSeconds` 写短。

## 四种「离开」并排看

平时大家把好几种事都叫「驱逐」，并排放在一张表里就能分清：

| 比较项 | 走驱逐接口（drain） | 节点压力驱逐 | 内核 OOM | 节点失联（污点驱逐） |
| --- | --- | --- | --- | --- |
| 谁动手 | API Server 审批后删除 | 本机 kubelet | 本机 Linux 内核 | 控制面控制器 |
| 凭什么 | 有人主动请走 | 跨过软或硬阈值 | 一页内存都分不出 | 约 50 秒无续约再满 300 秒 |
| 问不问 PDB | 问，不够回 429 | 不问 | 不问 | 不问 |
| 先走谁 | 指定的那一个 | 超申请、优先级、超出量 | 内存占比加 oom\_score\_adj | 那台机器上的全部 |
| 给多久退出 | Pod 自己写的宽限 | 硬 1 秒，软由配置定 | 0 秒 | 机器失联，无从送达 |
| Pod 对象 | 正常删除 | 留着，Failed / Evicted | 留着，容器原地重启 | 标要删，等机器回来确认 |

<strong>节点压力驱逐是本机 kubelet 救急，失联驱逐是控制面按污点善后，只有走驱逐接口的那一种才会问 PDB。</strong>

下面这张机制图把两条主线画成了过程。先留在「内存赛跑」里点「下一步」，看默认 100 MiB、500 MiB 慢涨和 500 MiB 突增时，水位线、排队和动手的人怎样切换；再切到「断电失联时间线」，走一遍 node-3 的 45 秒摘流、300 秒容忍与通电清理：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/node-pressure)

## 总结

节点撑不住时，台上其实有三道防线：调度靠扣掉硬阈值和预留量的 `Allocatable` 留余地，本机靠 kubelet 巡查与内核 OOM 赛跑兜底，整机断电则由控制面靠租约宽限、污点和 300 秒容忍接管。

排障时记住四条边界：默认 100 MiB 在这台 2.4 GiB 节点上跑不过内核；kubelet 排队不看 QoS，内核更不看 `PriorityClass`；磁盘压力下先清满 2 分钟的闲置镜像，却清不掉宿主机文件；节点断电只影响头约 45 秒流量，补建替补才要等 5 分多钟。

机器自救以后，往往已经有 Pod 被请走，甚至有几十秒请求超时。平时怎么判断服务算好还是不好、一次故障烧掉了多少容错空间、半夜哪条告警才值得叫醒人？下一课，我们用数字把「好不好」算清楚。

## 换个地方想一想

一台 2.4 GiB 内存的节点把 evictionHard 里的 memory.available 抬到了 500Mi。节点上跑着两个 Pod：A 挂着高优先级 PriorityClass（1000），内存申请 50Mi，稳定占着 750Mi；B 是普通优先级（0），内存申请 600Mi，突然以每秒 2000 MiB 申请内存，不到 2 秒把整机吃光。最可能先被结束的是谁，为什么？

1. kubelet 会按优先级保住 A，先把 B 驱逐掉
2. 内核 OOM 会先杀掉 A，因为不到 2 秒 kubelet 默认 10 秒巡查来不及出手，而内核不看 PriorityClass，按内存占比加 oom\_score\_adj 打分，申请小得多的 A 修正值更高、总分先超过 B
3. 内核 OOM 会先杀掉 B，因为 B 此刻占用的物理内存已经超过 A

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

kubelet 默认每 10 秒检查一次水位，2 秒吃光内存时通常是内核先触发整机 OOM。内核不认识 PriorityClass，只按「内存占比千分数 + oom\_score\_adj」打分；A 只申请 50 MiB，修正值高达 980，B 申请 600 MiB，修正值只有 756，因此第一次 OOM 时 A 的总分仍更高、先被杀掉。

</details>

## 来源

2026-12-26 实测，主会话（10:05:12 至 10:31:51），三节点集群，Kubernetes v1.34.10，内核 5.14.0-570.17.1.el9\_6，cgroup v2，swap 为 0；另有补充会话（10:34:57 至 10:38:38）验证可写层写满磁盘，正文以文字交代读数，未与主会话日志混排。压力解除后的观察期为少等由默认 5 分钟改为 30 秒，内存与进程编号阈值按各节需要调整。终端与日志时刻为北京时间，事件里带 Z 的时刻是 UTC，加 8 小时才是北京时间。集群已使用文档网段，未做地址替换。systemReserved、kubeReserved、kernelMemcgNotification、inode 用完与大内存生产节点表现未实测，仅据源码与文档说明。机制图按实测读数与源码规则绘制。源码引自 Kubernetes v1.34.10。

- [Node-pressure Eviction (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/>)：五类驱逐信号、默认阈值、工作集、软硬驱逐与排队规则
- [Node-pressure Eviction (latest)](<https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/>)：核对 v1.37/v1.38 大页扣减变化与默认规则稳定性
- [Nodes (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/architecture/nodes/>)：节点条件、租约心跳、失联宽限与污点
- [Reserve Compute Resources for System Daemons (v1.34)](<https://v1-34.docs.kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/>)：Capacity、Allocatable、systemReserved 与 kubeReserved 说明
- [Process ID Limits And Reservations (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/policy/pid-limiting/>)：pid.available 驱逐信号与 podPidsLimit
- [Garbage Collection (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/architecture/garbage-collection/>)：镜像回收的 85%/80% 阈值与 imageMinimumGCAge
- [Kubernetes v1.34.10 node\_container\_manager\_linux.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/cm/node_container_manager_linux.go#L252-L299>)：GetNodeAllocatableReservation 与总目录上限的计算差异
- [Kubernetes v1.34.10 eviction/helpers.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/eviction/helpers.go#L816-L833>)：内存、PID、磁盘三种驱逐排队函数
- [Kubernetes v1.34.10 eviction\_manager.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/eviction/eviction_manager.go#L415-L424>)：每轮最多驱逐一个 Pod 与软硬宽限期计算
- [Kubernetes v1.34.10 image\_gc\_manager.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/images/image_gc_manager.go#L485-L491>)：imageMinimumGCAge 与 firstDetected 保护逻辑
- [Kubernetes v1.34.10 node\_lifecycle\_controller.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/nodelifecycle/node_lifecycle_controller.go#L915-L927>)：节点控制器用自身时钟记录 Lease 续约并判断失联
- [Kubernetes v1.34.10 opencontainers/cgroups fs2/memory.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/vendor/github.com/opencontainers/cgroups/fs2/memory.go#L227-L234>)：cgroup v2 内存用量只加 anon 与 file 的原因

## 相关的值班

- [DiskPressure 在三台渲染节点之间来回跳](disk-pressure.md)

上一篇：[更硬的边界：gVisor 与 Kata](secure-runtime.md) · 下一篇：[用数字描述好不好：指标、直方图与错误预算](observe-slo.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
