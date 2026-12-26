# 探针：活着不等于能干活

<a id="三种探针"></a>
<a id="步骤-1健康基线两个后端都-ready"></a>
<a id="步骤-2只移除第一个后端的就绪标记"></a>
<a id="步骤-3再移除第二个后端的就绪标记"></a>
<a id="步骤-4恢复就绪标记并重新验证业务"></a>
<a id="步骤-5对照-liveness失败才会重启且有退避"></a>
<a id="三种探针的字段默认值与作用面"></a>
<a id="重启退避restartcount-与故障分层"></a>

第六部分 让应用互相找得到

容器状态明明写着 Running，请求发过去却一直超时。Kubernetes 怎样判断一个进程能不能干活，删掉 Pod 时又为什么可能丢请求？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/probes) · 约 18 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

前面三课我们把跨节点的 Pod 网络打通了。现在集群里任何地方都能把请求直接送到 notes 进程手里。

可网络能通、进程也在 `ps` 里，并不等于它真的能干活。程序可能陷入了死锁，一条请求都答不上来；或者刚启动还在加载大字典，二十秒后才能听端口；或者它正准备退出。

如果集群只看容器是不是 `Running`，就会把流量源源不断送进一个卡死的进程。为了把「活着」和「能干活」分开，Kubernetes 提供了探针。

## 谁在问，从哪里问

我们先看一个最基础的问题：探针请求到底是谁发出来的？控制面，还是 Service？

我们在集群里准备了两个后端 Pod，分别是 node-2 上的 notes-a 和 node-3 上的 notes-b，给 notes-a 配了就绪探针，指向它的 `/ready` 接口。

notes v2 自己提供两个检查路径：`/healthz` 只要进程能响应就返回 200；`/ready` 看一个内部开关，开始监听时打开，收到终止信号时关上。前面见过的坏版本 v3 就是故意没开这个开关。

到 node-2 上，直接进 notes-a 的网络空间抓 8080 端口的包，8633 是它的进程在 node-2 上的编号，顺便看一眼 node-2 上 `cni0` 的地址。

```console
[node-2]$ nsenter -t 8633 -n timeout 5 tcpdump -nn -A -i eth0 -c 4 'tcp dst port 8080' 2>/dev/null | grep -aE 'IP |GET|User-Agent|Host'; ip -br -4 addr show cni0
22:38:09.934163 IP 198.51.100.65.54810 > 198.51.100.101.8080: Flags [S], seq 2210781960, win 64860, options [mss 1410,sackOK,TS val 2222249144 ecr 0,nop,wscale 7], length 0
22:38:09.934252 IP 198.51.100.65.54810 > 198.51.100.101.8080: Flags [.], ack 2157340544, win 507, options [nop,nop,TS val 2222249144 ecr 1299132695], length 0
22:38:09.934612 IP 198.51.100.65.54810 > 198.51.100.101.8080: Flags [P.], seq 0:111, ack 1, win 507, options [nop,nop,TS val 2222249145 ecr 1299132695], length 111: HTTP: GET /ready HTTP/1.1
.t..Mo1.GET /ready HTTP/1.1
Host: 198.51.100.101:8080
User-Agent: kube-probe/1.34
22:38:09.934861 IP 198.51.100.65.54810 > 198.51.100.101.8080: Flags [.], ack 142, win 506, options [nop,nop,TS val 2222249145 ecr 1299132696], length 0
cni0             UP             198.51.100.65/26 
```

源地址 `198.51.100.65` 正是 node-2 本机 `cni0` 网桥的地址，请求头里写着 `User-Agent: kube-probe/1.34`。

探针除了 HTTP GET，还可以用 exec 进容器执行命令、连 TCP 端口或发 gRPC 请求。但无论哪种方式，发起检查的都是同一台节点上的 kubelet。

记住这个位置带来的边界：探针通过，只说明本机 kubelet 连得上这个容器，不证明跨节点网络是通的。

## 冻住进程：看清三处状态与摘流时间

现在我们给 notes-a 的进程 8633 发 `kill -STOP`，把它冻住。被冻住的进程还在，但一条指令都不执行，效果和程序死锁一样。

先看 notes-a 的就绪探针配置。默认配置是每 10 秒问一次、等 1 秒、连续失败 3 次，这里调短是为了方便观察：

```console
[node-1]$ cat notes.yaml | sed -n "/name: notes-a/,/successThreshold/p"
    readinessProbe:
      httpGet: {path: /ready, port: 8080}
      periodSeconds: 2          # 每 2 秒问一次
      timeoutSeconds: 1         # 1 秒不答算失败
      failureThreshold: 3       # 连续失败 3 次才认定
      successThreshold: 1       # 成功 1 次就恢复
```

冻住它，等十几秒再发 `kill -CONT` 解冻。整个过程中，我们在 node-1 上同时盯着三处状态：Pod 自己的 Ready 条件、记录可用后端名单的 EndpointSlice、以及 node-1 上的 iptables 转发规则，并持续通过 Service 发请求。

```console
[node-2]$ echo "$(date +%T.%N | cut -c1-12)  冻住 notes-a"; kill -STOP 8633; sleep 2; ps -o pid,stat,comm -p 8633
22:38:15.131  冻住 notes-a
    PID STAT COMMAND
   8633 Tsl  notes
$ kubectl get pod notes-a
NAME      READY   STATUS    RESTARTS   AGE
notes-a   0/1     Running   0          23s
[node-2]$ echo "$(date +%T.%N | cut -c1-12)  解冻"; kill -CONT 8633
22:38:28.572  解冻
[node-1]$ cat w.txt
22:38:10.965  node-1 iptables   后端：198.51.100.101:8080 198.51.100.153:8080 
22:38:11.062  EndpointSlice    notes-a ready=true serving=true terminating=false；notes-b ready=true serving=true terminating=false
22:38:11.069  Pod Ready        True
22:38:21.001  EndpointSlice    notes-a ready=false serving=false terminating=false；notes-b ready=true serving=true terminating=false
22:38:21.000  Pod Ready        False
22:38:21.042  node-1 iptables   后端：198.51.100.153:8080 
22:38:29.000  Pod Ready        True
22:38:29.003  EndpointSlice    notes-a ready=true serving=true terminating=false；notes-b ready=true serving=true terminating=false
22:38:29.025  node-1 iptables   后端：198.51.100.101:8080 198.51.100.153:8080 
[node-1]$ echo "冻住前后 9 秒内访问 Service 的结果（次数 状态码，000 是 1 秒内没有回答）："; cat load.txt; echo "其后（只剩一个后端时）："; cat load2.txt
冻住前后 9 秒内访问 Service 的结果（次数 状态码，000 是 1 秒内没有回答）：
      5 000
     14 200
其后（只剩一个后端时）：
     22 200
```

把这组时间线拆开算一笔账，里面全是值班时用得上的数字。

先看状态本身：`ps` 显示进程 8633 是 `T` 已暂停，可 `kubectl get pod` 的 `STATUS` 依然写着 `Running`，重启次数还是 0，只有 `READY` 从 `1/1` 变成了 `0/1`。

<strong>就绪探针失败不会重启容器，它只负责把这份 Pod 从转发名单里摘出去。</strong>

再看时间怎么算出来的。从 22:38:15.131 冻住，到 22:38:21.000 判定 `Ready=False`，一共经过了 5.87 秒。

每 2 秒问一次、等 1 秒算超时、连续失败 3 次：最快是冻住瞬间刚好赶上一次提问，需要 2 + 2 + 1 = 5 秒；最慢是刚问完才冻住，多等一个间隔，需要 7 秒。实测 5.87 秒正好落在这个区间里。按默认参数算，这个窗口是 21 到 31 秒。

在这 5.87 秒的识别窗口里，流量照样会被派给已经冻住的 notes-a，所以压测统计里出现了 5 次 `000` 超时。

而一旦 kubelet 把 Pod 的 Ready 改成 `False`，后面三步接力快得多：EndpointSlice 控制器在几毫秒内把 `ready` 改成 `false`，node-1 上的 kube-proxy 在 42 毫秒后就把 198.51.100.101 从 iptables 规则里摘干净了，随后的 22 次请求全部返回 200。解冻之后因为 `successThreshold: 1`，成功一次便在不到半秒内恢复。

这里用的是 HTTP 探针。要是只测端口连不连得上呢？第一部分讲过，三次握手由内核代劳，进程冻住了，连接照样能建起来。按这个道理，只连端口的探针会一直说它没事，流量也就一直派过来。

上面几路观察脚本同时在打印，时刻会有几十毫秒的抖动，所以 `21.001` 那行排在了 `21.000` 前面；真正的先后仍是 Pod、EndpointSlice、iptables。

kubelet 源码里的计数逻辑很直白：只有连续相同的结果才累加，只要中间成功一次就归 1 重数，不到阈值不改状态。

`pkg/kubelet/prober/worker.go:329-342`（Kubernetes v1.34.10）

```go
	if w.lastResult == result {
		w.resultRun++
	} else {
		w.lastResult = result
		w.resultRun = 1
	}

	if (result == results.Failure && w.resultRun < int(w.spec.FailureThreshold)) ||
		(result == results.Success && w.resultRun < int(w.spec.SuccessThreshold)) {
		// Success or failure is below threshold - leave the probe state unchanged.
		return true
	}

	w.resultsManager.Set(w.containerID, result, w.pod)
```

## 三种探针各管什么，以及启动慢的程序

如果程序真的死锁了，只靠就绪探针把它摘掉流量还不够，它永远不会自己恢复，需要有人重启它。管重启的叫做存活探针，对应字段 `livenessProbe`。

可存活探针立刻会撞上一个新麻烦：有些程序启动要花 20 秒加载数据，加载完之前根本没开始监听端口。我们把同一个启动耗时 20 秒的程序放进两个 Pod 对比。

`slow-1` 只配了存活探针，3 秒一次、失败 3 次就杀。`slow-2` 额外配了启动探针 `startupProbe`，3 秒一次、允许失败 20 次，最多给 60 秒。

```console
[node-1]$ grep -vE "^#|^---" slow.yaml | grep -E "name: slow|command|Probe"; kubectl apply -f slow.yaml
metadata: {name: slow-1, namespace: demo}
    command: [sh, -c, "echo $(date +%T) 开始加载; sleep 20; echo $(date +%T) 加载完成; echo ok > /tmp/index.html; exec httpd -f -p 8080 -h /tmp"]
    livenessProbe:  {httpGet: {path: /, port: 8080}, periodSeconds: 3, failureThreshold: 3}
metadata: {name: slow-2, namespace: demo}
    command: [sh, -c, "echo $(date +%T) 开始加载; sleep 20; echo $(date +%T) 加载完成; echo ok > /tmp/index.html; exec httpd -f -p 8080 -h /tmp"]
    startupProbe:   {httpGet: {path: /, port: 8080}, periodSeconds: 3, failureThreshold: 20}   # 最多给 60 秒
    livenessProbe:  {httpGet: {path: /, port: 8080}, periodSeconds: 3, failureThreshold: 3}
pod/slow-1 created
pod/slow-2 created
$ kubectl get pod slow-1 slow-2
NAME     READY   STATUS    RESTARTS      AGE
slow-1   1/1     Running   3 (16s ago)   45s
slow-2   1/1     Running   0             45s
[node-1]$ for p in slow-1 slow-2; do echo "$p：$(kubectl get pod $p -o jsonpath="{.status.containerStatuses[0].restartCount}") 次重启"; kubectl logs $p --previous 2>/dev/null; echo "--- 当前"; kubectl logs $p; done; kubectl get events --field-selector involvedObject.name=slow-1 -o custom-columns=时间:.lastTimestamp,次数:.count,原因:.reason,内容:.message | cut -c1-150
slow-1：3 次重启
14:39:07 开始加载
--- 当前
14:39:28 开始加载
slow-2：0 次重启
--- 当前
14:38:47 开始加载
14:39:07 加载完成
时间                     次数    原因          内容
...
2026-12-25T14:39:32Z   11    Unhealthy   Liveness probe failed: Get "http://198.51.100.102:8080/": dial tcp 198.51.100.102:8080: connect: connection r
2026-12-25T14:39:14Z   3     Killing     Container app failed liveness probe, will be restarted
2026-12-25T14:39:17Z   2     BackOff     Back-off restarting failed container app in pod slow-1_demo(768c5495-8fee-4f4d-8c8e-50ef4351bad0)
```

注意容器日志和事件的时间是 UTC，14:38 就是本地的 22:38。`slow-1` 陷入了典型的值班循环 `probe-loop`：每次刚加载几秒，存活探针就失败三次，容器被杀掉，日志永远停在「开始加载」，重启次数一路涨并进入 `BackOff` 退避。

顺便留意 `slow-1` 的 `READY` 居然写着 `1/1`：因为没配就绪探针，容器一启动就被当成已就绪。

`slow-2` 则在 20 秒顺利加载完，0 次重启。启动探针通过之前，存活探针和就绪探针都不会开始工作；启动探针一旦通过，另外两个探针才开始问。

不要用把存活探针失败次数调大的办法来凑合，那样启动虽过了，运行中真的死锁也要等同样久才重启。

有时候容器自己就绪了还不够，比如外部负载均衡还没把它的 IP 登记好。Pod 允许配一个 `readinessGates`，写上自定义条件名如 `example.com/registered`。

在外部控制器把这条状态 patch 成 `True` 之前，哪怕容器已经 `1/1`，Pod 的 `Ready` 条件依然是 `False`，端点里不会放它进来。

```console
[node-1]$ kubectl get pod gated -o wide | cut -c1-100; kubectl get pod gated -o json | jq -r ".status.conditions[] | \"\(.type)=\(.status) \(.reason // \"\")\""
NAME    READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED NODE   READINESS GATE
gated   1/1     Running   0          7s    198.51.100.104   node-2   <none>           0/1
PodReadyToStartContainers=True 
Initialized=True 
Ready=False ReadinessGatesNotReady
ContainersReady=True 
PodScheduled=True 
[node-1]$ kubectl patch pod gated --subresource=status --type=strategic -p '{"status":{"conditions":[{"type":"example.com/registered","status":"True"}]}}'; sleep 2; kubectl get pod gated -o json | jq -r ".status.conditions[] | \"\(.type)=\(.status) \(.reason // \"\")\""; kubectl get pod gated -o wide | cut -c1-100
pod/gated patched
example.com/registered=True 
PodReadyToStartContainers=True 
Initialized=True 
Ready=True 
ContainersReady=True 
PodScheduled=True 
NAME    READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED NODE   READINESS GATE
gated   1/1     Running   0          10s   198.51.100.104   node-2   <none>           1/1
```

## 删除 Pod 时：摘流量和停进程是两条并行的线

搞懂了运行中的健康检查，再来看退场。很多人直觉上以为，删除 Pod 时 Kubernetes 会先把它从所有节点的转发规则里摘干净，等确定没流量了，再给容器发 `SIGTERM`。

真实顺序并不是一前一后，而是同时出发的两条独立线。我们给新起的 `notes-c` 配了一个终止前钩子 `preStop.sleep`，让 kubelet 发 `SIGTERM` 之前先等 5 秒，然后执行 `kubectl delete` 盯着全过程。

```console
[node-1]$ sort w5.txt l5.txt d5.txt
22:39:49.292  node-1 iptables   后端：198.51.100.105:8080 198.51.100.153:8080 
22:39:49.382  EndpointSlice    notes-b ready=true serving=true terminating=false；notes-c ready=true serving=true terminating=false
22:39:49.403  Pod Ready        True
22:39:50.355  容器日志         14:39:46 notes v2: pid=1 host=notes-c, listening on :8080
22:39:53.267  kubectl delete
22:39:53.364  EndpointSlice    notes-b ready=true serving=true terminating=false；notes-c ready=false serving=true terminating=true
22:39:53.424  node-1 iptables   后端：198.51.100.153:8080 
22:39:58.367  容器日志         14:39:58 notes: got terminated, no new requests
22:39:58.370  容器日志         14:39:58 notes: bye
22:39:58.527  Pod Ready        False
22:39:58.531  EndpointSlice    notes-b ready=true serving=true terminating=false
22:39:59.295  对象消失
```

看清两个时间戳的赛跑。22:39:53.267 删除命令发出，一条线走控制面：约 0.1 秒后 EndpointSlice 把 notes-c 标成 `ready=false serving=true terminating=true`，提醒别再派新请求；0.16 秒时 node-1 的转发规则里已经没有它。

另一条线走节点 kubelet：因为配了 `preStop` 睡 5 秒，直到 22:39:58.367 进程才收到 `SIGTERM`，几毫秒后优雅退出。

如果没有那 5 秒等待，kubelet 会立刻发 `SIGTERM`。如果 notes 收到信号后马上关掉监听端口，而别的节点上 kube-proxy 还没删完规则，那段时间里发过来的新请求就会直接撞上连接拒绝。

同时，Pod 开始删除后，kubelet 源码里会立刻停掉存活探针和启动探针，避免在优雅退场期间误杀进程。

## 存活探针最大的坑：查了外部依赖

最后看影响面最大的一类探针事故。我们部署三份 notes，它们都依赖一个数据库 Pod `db`，地址是 198.51.100.15。

如果有人图省事，在 notes 的存活探针里顺手检查了 `db` 能不能通（实验里参数是 `periodSeconds: 2`、`timeoutSeconds: 1`、`failureThreshold: 3`，也就是大约 6 秒判定一次失败），然后把 `db` 冻住 45 秒会怎样？实验里用 `httpGet.host` 指向 db 的 IP 来模拟应用在 `/healthz` 里查数据库，这不是常规用法。

先猜一下：三份 notes 的存活探针都去检查同一个 `db`。现在 `db` 卡住 45 秒，三份 notes 自己没有任何毛病。接下来集群里会出现什么局面？

1. 只有一份 notes 重启，另外两份继续接流量
2. 三份 notes 全部连续探针失败、一起重启，再一起陷进越等越久的重启等待，整个服务失去全部后端，且 db 恢复后还要等退避时间
3. 三份 notes 只是变成 0/1，不会被重启

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

存活探针失败的动作就是重启容器。三份 notes 问的是同一个卡住的 db，三份同时不通过，于是全部被 kubelet 重启并滚入退避循环；重启 notes 治不好 db，反而把 db 的一次卡顿放大成了整个服务不可用。

</details>

看实测记录，22:40:18 冻住 db，22:41:03 解冻 db：

```console
[node-1]$ echo "$(date +%T)  db 卡住"; kill -STOP 24583; for i in 1 2 3 4 5 6 7 8 9; do sleep 5; echo "$(date +%T)  $(kubectl get pods -l app=notes --no-headers | awk '{printf "%s %s 重启%s   ", $2,$3,$4}')"; done; kill -CONT 24583; echo "$(date +%T)  db 恢复"; for i in 1 2 3; do sleep 5; echo "$(date +%T)  $(kubectl get pods -l app=notes --no-headers | awk '{printf "%s %s 重启%s   ", $2,$3,$4}')"; done
22:40:18  db 卡住
22:40:23  1/1 Running 重启0   1/1 Running 重启0   1/1 Running 重启0   
22:40:28  1/1 Running 重启1   1/1 Running 重启1   1/1 Running 重启1   
22:40:33  1/1 Running 重启2   1/1 Running 重启2   1/1 Running 重启2   
22:40:38  0/1 CrashLoopBackOff 重启2   0/1 CrashLoopBackOff 重启2   0/1 CrashLoopBackOff 重启2   
...
22:41:03  db 恢复
22:41:08  1/1 Running 重启4   0/1 CrashLoopBackOff 重启4   1/1 Running 重启4   
22:41:14  1/1 Running 重启4   0/1 CrashLoopBackOff 重启4   1/1 Running 重启4   
22:41:19  1/1 Running 重启4   0/1 CrashLoopBackOff 重启4   1/1 Running 重启4   
```

10 秒内三份全重启，20 秒时三份一起掉进 `CrashLoopBackOff`。这个状态的意思是，反复重启的容器，下一次要等更久才让它起来，第八部分 kubelet 一课会细讲。

db 恢复 16 秒后，还有一份卡在退避等待里起不来。

<strong>存活探针只能检查「重启我自己就能治好的毛病」，绝不能把数据库或下游服务的死活写进去。</strong> 就绪探针里写公共依赖也要谨慎，因为下游一抖同样会让所有副本一起摘光。

下面这张互动图把冻住进程三处状态联动、慢启动、删除时 preStop 赛跑和存活探针误查 db 四个场景放在一起，你可以切换并逐步推进。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/probes)

## 总结

活着不等于能干活，所以要分成三道检查。就绪探针决定能不能进 EndpointSlice 接流量，存活探针决定要不要原地重启，启动探针在慢启动期间替另外两个挡枪。

三者都由本机 kubelet 发出，识别窗口大约是间隔乘以次数。删除 Pod 时摘流量和发信号并行推进，需要靠 `preStop` 留出退场缓冲。

在这一课的时间线里，你已经反复见到两个名字：EndpointSlice 和转发规则里的后端 IP。下一课我们专门拆开 Service，看它怎样给一群随时会换 IP 的 Pod 套上一个不变的地址。

## 换个地方想一想

一个 Java 应用启动需要 35 秒，正常运行时 `/healthz` 在 10 毫秒内响应。如果给它同时配置 `livenessProbe`（每 5 秒一次、失败 3 次）和 `startupProbe`（每 5 秒一次、失败 12 次），下面哪种说法是对的？

1. 应用会在第 15 秒被 `livenessProbe` 重启，因为还没监听端口
2. 启动阶段只有 `startupProbe` 在问，最多宽限 60 秒；第 35 秒启动成功后，才交由 `livenessProbe` 接管，运行中若死锁约 15 秒内即可触发重启
3. `startupProbe` 会一直和 `livenessProbe` 并行检查直到 Pod 删除

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

`startupProbe` 成功之前，`livenessProbe` 和 `readinessProbe` 都会被挂起，因此 35 秒的启动过程不会被误杀；一旦启动探针通过，它便停止工作，由 `livenessProbe` 保持 15 秒左右的快速故障检测。

</details>

## 关联实测

- [不 Ready 的 Pod，直连还能回包吗](observation-k8s-readiness.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。

## 来源

2026-12-25 实测，同一次会话（22:38:03 至 22:42:05）；Kubernetes v1.34.10，flannel VXLAN，kube-proxy iptables 模式，全部地址为文档网段真实值。事件与容器日志时间为 UTC（14:38 对应 22:38）。源码引自 Kubernetes v1.34.10。

- [Pod Lifecycle: Types of probe](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#types-of-probe>)：三种探针、readinessGates 与 Pod 终止流程的官方说明
- [Configure Liveness, Readiness and Startup Probes](<https://v1-34.docs.kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/#configure-probes>)：探针默认周期、超时与阈值参数及注意事项
- [Kubernetes v1.34.10 prober/worker.go (threshold)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/prober/worker.go#L329-L342>)：连续成功或失败次数达到阈值才更新探针状态的源码
- [Kubernetes v1.34.10 prober/worker.go (termination)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/prober/worker.go#L279-L292>)：Pod 进入删除阶段后停止存活与启动探针的源码

## 相关的值班

- [发布 3.8.0 后，订单服务一直在重启](probe-loop.md)
- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

上一篇：[不封包的方案：直接路由与 BGP](cni-routing.md) · 下一篇：[Service：给一群会变的 Pod 一个不变的地址](service-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
