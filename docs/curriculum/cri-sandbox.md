# 为什么是 Pod

<a id="cri-如何为-pod-建立-sandbox"></a>
<a id="步骤-1确认查询入口"></a>
<a id="步骤-2核对三种身份"></a>
<a id="步骤-3找运行进程"></a>
<a id="步骤-4沿请求读源码"></a>
<a id="步骤-5对照失败阶段"></a>
<a id="cri-把哪些职责分开"></a>
<a id="共享网络不等于所有东西共享"></a>

第五部分 从一台机器到一个集群

业务容器崩溃重启了，Pod 的 IP 为什么没有变？在容器外面再包一层 Pod，究竟是多了什么东西？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cri-sandbox) · 约 22 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课里，我们在声明文件中写的是容器镜像 notes:v2，可 `kubectl get pods` 列出来的却叫 Pod。刚接触 Kubernetes 时，你大概会觉得多此一举：机器上跑的明明是容器，集群直接管容器不就行了？

要想明白为什么非得有 Pod 这一层，先把一个真实需求摆在桌上。

## 一组拆不开的进程

现在给 notes 配两个帮手。第一个叫 title，负责在 notes 启动前花几秒把标题写进 `/etc/notes/NOTES_TITLE`。第二个叫 backup，负责在 notes 运行期间一直陪在旁边，每五秒把 `/data/notes.txt` 备份成 `notes.bak`，还能随时访问 notes 的接口。

这三个程序天生拆不开。它们要读写同一块目录，最好还能直接用本机地址互相访问，谁也不能被调度到另一台机器上。

你可能会问，把三个程序塞进同一个容器里一起跑不行吗？在第二部分讲容器本质时我们见过，一个容器只盯着一个 1 号进程。硬把三个程序塞进去，其中一个挂了谁来拉起？只改两行备份脚本却得重打整个主镜像，日志也会混成一团。

反过来，如果把它们做成三个彻底独立的容器，又会撞上另一堵墙。调度器可能把 notes 放到 node-1，把 backup 放到 node-2。哪怕碰巧落在同一台机器，它们的网络空间和目录也是彼此隔开的，没法直接当成同一台机子上的邻居。

<strong>Pod 就是为了解开这个两难：它不是一个大容器，而是把几个紧密协作的容器绑在一起的最小调度单位，让它们落在同一台节点上，共享选定的上下文。</strong>

我们把这三个角色写成一份真实的 Pod 清单，固定放到 node-2 上跑起来，然后登录 node-2 掀开盖子看。

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: notes
  namespace: demo
spec:
  nodeSelector: {kubernetes.io/hostname: node-2}   # 固定在一台机器上，方便到节点上看
  volumes:
  - {name: data, emptyDir: {}}
  - {name: config, emptyDir: {}}
  initContainers:
  - name: title
    image: registry.k8s.io/e2e-test-images/busybox:1.36.1-1
    command: [sh, -c, "sleep 3; echo my notes > /etc/notes/NOTES_TITLE"]
    volumeMounts: [{name: config, mountPath: /etc/notes}]
  - name: backup
    image: registry.k8s.io/e2e-test-images/busybox:1.36.1-1
    restartPolicy: Always
    command: [sh, -c, "trap exit TERM; while true; do cp /data/notes.txt /data/notes.bak 2>/dev/null; sleep 5 & wait; done"]
    volumeMounts: [{name: data, mountPath: /data}]
  containers:
  - name: notes
    image: docker.io/library/notes:v2
    env: [{name: NOTES_DIR, value: /data}]
    volumeMounts: [{name: data, mountPath: /data}, {name: config, mountPath: /etc/notes}]
```

这份清单里出现了两类新角色，另外 `volumes` 里用 `emptyDir` 声明了两个随 Pod 存在、供容器共享的临时空目录卷。

写在 `initContainers` 里的 title 叫做 init 容器，它必须先跑完并成功退出，下一个容器才会启动。

紧跟在下面的 backup 虽然也写在 `initContainers` 里，却多了一行 `restartPolicy: Always`。这一行让它变成了原生 sidecar，也就是常说的边车容器。

它不需要退出，只要启动成功就放行主容器 notes，然后一路陪跑到最后，等整个 Pod 结束时才最后退出。这套原生 sidecar 写法在 Kubernetes v1.33 转为正式稳定功能，本课的 v1.34.10 可以直接用。

把这份清单交上去，盯紧它的启动过程。

```console
[node-1]$ cat apply.txt; cat watch.txt
pod/notes created
18:35:52 NAME    READY   STATUS    RESTARTS   AGE
18:35:52 notes   0/2     Pending   0          0s
18:35:52 notes   0/2     Init:0/2   0          0s
18:35:55 notes   0/2     Init:1/2   0          3s
18:35:56 notes   1/2     PodInitializing   0          4s
18:35:57 notes   2/2     Running           0          5s
```

时间线一目了然。前三秒停在 `Init:0/2`，是在等 title 睡完三秒写好标题；第四秒 backup 起好了，变成 `1/2 PodInitializing`；第五秒 notes 启动完毕，变成 `2/2 Running`。注意分母是 2 不是 3，因为 title 是干完就走的，不计入长期运行的容器。

## 登录节点：多出一个看不见的第四号人物

现在登录到 node-2，用两套工具分别查看刚才那个 Pod。一套是 `crictl`，它是给 kubelet 用的容器运行时客户端；另一套是 `ctr`，它直接看 containerd 底层登记了什么。

```console
[node-2]$ crictl pods --name notes
POD ID              CREATED             STATE               NAME                NAMESPACE           ATTEMPT
2473e967e27a9       14 seconds ago      Ready               notes               demo                0
[node-2]$ crictl ps -a | grep -E "CONTAINER|notes"
CONTAINER           IMAGE               CREATED             STATE               NAME                 ATTEMPT             POD ID
c59d8fb029a24       d03492aa16a6d       10 seconds ago      Running             notes                0                   2473e967e27a9
26c1dc3bb0570       3e0d913866990       11 seconds ago      Running             backup               0                   2473e967e27a9
776c79175a3e7       3e0d913866990       14 seconds ago      Exited              title                0                   2473e967e27a9
```

到这一步还很符合直觉：一个编号为 2473e967e27a9 的 Pod 沙箱，下面挂着三个容器，notes 和 backup 在跑，title 已经 Exited。

再往底层翻一层，用 `ctr` 看 containerd 自己记下的容器和正在运行的进程 Task，你会发现多出了第四个东西。

```console
[node-2]$ ctr -n k8s.io containers ls | grep -E "2473e|26c1d|776c7|c59d8"
2473e967e27a9cc0...    registry.k8s.io/pause:3.10.1
26c1dc3bb0570b97...    registry.k8s.io/e2e-test-images/busybox:1.36.1-1
776c79175a3e7c21...    registry.k8s.io/e2e-test-images/busybox:1.36.1-1
c59d8fb029a24959...    docker.io/library/notes:v2
[node-2]$ ctr -n k8s.io tasks ls | grep -E "2473e|26c1d|c59d8"
2473e967e27a9cc0...    20787    RUNNING
26c1dc3bb0570b97...    20888    RUNNING
c59d8fb029a24959...    20916    RUNNING
```

把编号对起来看。2473e967e27a9 既是上面看到的 Pod 沙箱编号，在 containerd 里它自己就是一个跑着 `pause:3.10.1` 镜像的容器，宿主机进程号是 20787。

理清这三层编号，以后到节点排障就不会晕。最外层是沙箱，就是那个 pause 容器；中间层是容器记录，对应 notes、backup 和 title；最里层是正在跑的 Task 进程，title 退出了所以没有 Task。它们在宿主机上还归在同一个 Pod 级 cgroup 目录下，下面每个容器各自占一个子目录，方便整体做资源限制。

## 谁和谁共享：一张 Namespace 对照表

在第二部分手工造容器时，我们把 `/proc/PID/ns/` 里的编号比喻成进程进入隔离空间的「入场券」。现在用 `view.sh` 读取 pause、backup、notes 和宿主机 1 号进程各自的 `/proc/PID/ns/` 编号，并排摆出来看。

```console
[node-2]$ ./view.sh
NAME     ID             ATTEMPT  PID     net         ipc         uts         mnt         pid         user
pause    2473e967e27a9  0        20787   4026532261  4026532310  4026532309  4026532308  4026532311  4026531837
backup   26c1dc3bb0570  0        20888   4026532261  4026532310  4026532309  4026532312  4026532313  4026531837
notes    c59d8fb029a24  0        20916   4026532261  4026532310  4026532309  4026532315  4026532316  4026531837
宿主机   -              -        1       4026531840  4026531839  4026531838  4026531841  4026531836  4026531837
Pod IP: 198.51.100.97
```

Pod 究竟是什么，看这张表就够了。

先看前三列 net、ipc 和 uts。pause、backup、notes 三个进程的数字一模一样，而且和宿主机不同。它们拿的是同一张网络入场券 4026532261，共享同一个 IP 198.51.100.97、同一套端口表、同一份进程间通信空间，以及同一个主机名 notes。

再看 mnt 和 pid 两列。三个容器的数字各不相同。这说明它们的文件系统默认各看各的，想共享文件必须明确挂同一个卷。它们也各自守着独立的 PID 花名册，每个容器里敲 `ps` 都觉得自己是 1 号进程，看不到隔壁容器，除非显式打开 `shareProcessNamespace: true`。最右边的 `user` 列四行完全相同，说明默认没有开启用户命名空间隔离。

这个默认分工在 kubelet 源码里写得清清楚楚。

`pkg/kubelet/kuberuntime/util/util.go:80-102`（Kubernetes v1.34.10）

```go
func NetworkNamespaceForPod(pod *v1.Pod) runtimeapi.NamespaceMode {
	if pod != nil && pod.Spec.HostNetwork {
		return runtimeapi.NamespaceMode_NODE
	}
	return runtimeapi.NamespaceMode_POD
}

func PidNamespaceForPod(pod *v1.Pod) runtimeapi.NamespaceMode {
	if pod != nil {
		if pod.Spec.HostPID {
			return runtimeapi.NamespaceMode_NODE
		}
		if pod.Spec.ShareProcessNamespace != nil && *pod.Spec.ShareProcessNamespace {
			return runtimeapi.NamespaceMode_POD
		}
	}
	return runtimeapi.NamespaceMode_CONTAINER
}
```

规则非常直接：网络默认选 `POD` 级共享，除非用户要求用宿主机网络；PID 默认选 `CONTAINER` 级各自独立，除非用户主动开启共享进程空间。

到 backup 容器里实测一下，就能立刻感受到这种「半共享、半隔离」的效果。

```console
[node-1]$ kubectl exec notes -c backup -- wget -q --post-data="buy milk" -O- http://127.0.0.1:8080/
[node-1]$ kubectl exec notes -c backup -- sh -c "hostname; ls -l /data; ps"
notes
total 8
-rw-r--r--    1 root     root             9 Dec 25 10:36 notes.bak
-rw-r--r--    1 root     root             9 Dec 25 10:36 notes.txt
PID   USER     TIME  COMMAND
    1 root      0:00 sh -c trap exit TERM; ...
```

backup 直接访问 `127.0.0.1:8080` 就给 notes 写进了一条 `buy milk`。它在 `/data` 里看到了 `notes.txt` 并做出了备份，可它在自己的 `ps` 里压根看不到 notes 进程。

共享网络空间也有代价：同一套端口表容不下两个程序监听同一个端口。如果把两份 notes 硬塞进同一个 Pod，第二份启动时会直接报错 `bind: address already in use`。所以想把 notes 扩成三份，绝不是在一个 Pod 里放三个 notes 容器，而是造三个 Pod。

## 杀掉 notes 与杀掉 pause：为什么 IP 一次没变、一次变了

现在可以回答本课开头的问题了。为什么平白无故要多跑一个 pause 进程？直接让 backup 加入 notes 的网络空间不行吗？

试想一下，如果网络空间归 notes 所有，notes 一崩溃退出，网络空间就会跟着销毁，backup 瞬间断网，Pod 的 IP 也保不住。反过来归 backup 也一样，谁都不适合当这个房东。

于是 Kubernetes 找来一个极简的占位进程 pause 专门当房东。它的全部 C 源码只有几十行，注册好信号处理，然后永远睡觉。

`build/pause/linux/pause.c:56-68`（Kubernetes v1.34.10）

```c
  if (sigaction(SIGINT, &(struct sigaction){.sa_handler = sigdown}, NULL) < 0)
    return 1;
  if (sigaction(SIGTERM, &(struct sigaction){.sa_handler = sigdown}, NULL) < 0)
    return 2;
  if (sigaction(SIGCHLD, &(struct sigaction){.sa_handler = sigreap,
                                             .sa_flags = SA_NOCLDSTOP},
                NULL) < 0)
    return 3;

  for (;;)
    pause();
```

它只有一个线程，在节点上只占 512 kB 内存。平时什么业务都不干，唯一的工作就是把沙箱的 Namespace 稳稳撑住。如果开启了共享 PID 空间，它还兼职做 1 号进程，靠上面的 `sigreap` 替退出的子进程收尸。

先猜一下：现在到 node-2 上执行 `pkill -9 -x notes`，只强杀业务进程 notes。等 kubelet 把它重新拉起来以后，Pod 的 IP 198.51.100.97 和 notes 的容器编号，哪个会变？

1. 两个都会变，重启相当于整个 Pod 重建
2. 两个都不变，kubelet 只是把原来的容器进程重新启动
3. Pod IP 不变，但 notes 的容器编号会换成一个全新的

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

网络空间由沙箱持有，业务容器只是加入进来，所以杀掉 notes 不会影响 Pod IP。但容器并不是原地重启旧进程，kubelet 会留下已退出的旧容器供查日志，再新建一个全新容器并把 ATTEMPT 加 1。

</details>

动手验证。先只杀 notes 进程，五秒后再看对照表。

```console
[node-2]$ pkill -9 -x notes; sleep 5; ./view.sh
NAME     ID             ATTEMPT  PID     net
pause    2473e967e27a9  0        20787   4026532261
backup   26c1dc3bb0570  0        20888   4026532261
notes    0d05308d8c6b9  1        21991   4026532261
Pod IP: 198.51.100.97
```

看清楚哪些没变、哪些变了。pause 的 PID 依然是 20787，网络入场券依然是 4026532261，Pod IP 依然是 198.51.100.97。

换掉的只有 notes 自己。旧容器 c59d8fb029a24 以 Exited 状态留着供你查日志，新容器换成了 0d05308d8c6b9，`ATTEMPT` 变成 1，PID 变成 21991。刚才写进卷里的 `buy milk` 还在，因为它存在共享卷里，不在容器自己的可写层。

现在反过来试一次：直接杀掉 pause 进程 20787。

```console
[node-2]$ kill -9 20787
[node-2]$ ./view.sh
NAME     ID             ATTEMPT  PID     net
pause    5bbd52dc1d60f  1        22588   4026532282
backup   9804f8c15bff7  0        22689   4026532282
notes    4f159e7117447  2        22785   4026532282
Pod IP: 198.51.100.98
```

整个世界重来了一遍。沙箱换成了新的 5bbd52dc1d60f，`ATTEMPT` 变成 1，网络入场券换成了 4026532282，Pod IP 从 198.51.100.97 变成了 198.51.100.98。

连已经跑完的 init 容器 title 也被事件记录证实重新跑了一遍。这就是为什么写 init 容器时，必须保证它重复执行也不会出错。

再顺手看清上面对照表里的两个细节。

第一，事件记录里 notes 晚了约 15 秒才起来，原因是它刚在前面重启过一次，kubelet 会先等一会儿再试，这叫退避（BackOff），第八部分 kubelet 一课会细讲。

第二，重建沙箱时，kubelet 会先把 `initContainers` 里的旧容器（含 `backup`）和日志一并清掉再重跑，所以重新建出的 `backup` 仍从 `ATTEMPT 0` 起算；普通容器 `notes` 的旧记录留着，加上刚才已重启过一次，这次累计到 2。

不过这里藏着一个很隐蔽的细节：pause 死掉以后，业务容器并不是被内核「连坐」杀死的。

为了证明这一点，我们在另一台没有 kubelet 的实验机上，直接用 `crictl` 自己走一遍流程。kubelet 和 containerd 之间的这套标准对话协议叫做 CRI，也就是容器运行时接口。它把建 Pod 拆成两步：先发 `RunPodSandbox` 建沙箱，再发 `CreateContainer` 和 `StartContainer` 建并启动业务容器。

```console
[lab]$ crictl runp sandbox.json > pod.id; crictl inspectp $(cat pod.id) | jq -c "{state: .status.state, ip: .status.network.ip, pid: .info.pid}"
{"state":"SANDBOX_READY","ip":"198.51.100.196","pid":5229}
[lab]$ crictl create $(cat pod.id) notes.json sandbox.json > c.id; crictl start $(cat c.id) > /dev/null
[lab]$ crictl stop $(cat c.id) >/dev/null; crictl rm $(cat c.id) >/dev/null; crictl create $(cat pod.id) notes-again.json sandbox.json > c.id; crictl start $(cat c.id) >/dev/null; crictl ps -a; crictl inspectp $(cat pod.id) | jq -c "{ip: .status.network.ip, pid: .info.pid}"
CONTAINER           IMAGE                        CREATED                  STATE               NAME                ATTEMPT             POD ID              POD                 NAMESPACE
0cae678db64a5       docker.io/library/notes:v2   Less than a second ago   Running             notes               1                   0b3e258f87ff8       unknown             unknown
{"ip":"198.51.100.196","pid":5229}
[lab]$ echo "--- 杀掉 pause"; kill -9 $(crictl inspectp $(cat pod.id) | jq .info.pid); sleep 1; crictl pods; crictl ps -a; ls /var/run/netns
--- 杀掉 pause
POD ID              CREATED             STATE               NAME                NAMESPACE           ATTEMPT             RUNTIME
0b3e258f87ff8       4 seconds ago       NotReady            notes               demo                0                   (default)
CONTAINER           IMAGE                        CREATED             STATE               NAME                ATTEMPT             POD ID              POD                 NAMESPACE
0cae678db64a5       docker.io/library/notes:v2   2 seconds ago       Running             notes               1                   0b3e258f87ff8       unknown             unknown
cni-e0c7f18f-ac51-fece-13fd-e791bf89f3b8
```

第一步 `runp` 刚做完，一个业务容器还没影，IP 198.51.100.196 就已经分好了，说明网络先于业务容器存在。中间我们手动停删第一个容器、用 `attempt: 1` 的配置再建一个，pause 的 PID（5229）和 IP 依然纹丝不动。

最后在没有 kubelet 的情况下把 pause 杀掉，沙箱状态变成了 NotReady，但 notes 进程还在 Running，最后一行 `/var/run/netns` 下那个绑定挂载的网络文件 `cni-e0c7f18f-...` 也还在。

这就把「谁持有」和「谁决定」彻底分清了。在 containerd 里，网络空间另有一份挂载文件在帮着保活，并不是全靠 pause 吊着一口气。<strong>杀掉 pause 之所以导致整个 Pod 重来，是因为 kubelet 巡检看到沙箱变成了 NotReady，主动决定推倒沙箱、从第一个 init 容器重头拉起。</strong>

看一眼 node-2 上 containerd 的真实日志，kubelet 平时就是按这套顺序发请求的。

```console
Dec 25 18:35:52.443066 "RunPodSandbox for name:\"notes\" ... returns sandbox id \"2473e967e27a\""
Dec 25 18:35:52.618317 "CreateContainer within sandbox \"2473e967e27a\" for container name:\"title\""
Dec 25 18:35:52.638108 "StartContainer for \"776c79175a3e\""
Dec 25 18:35:55.832639 "CreateContainer within sandbox \"2473e967e27a\" for container name:\"backup\""
Dec 25 18:35:56.838368 "CreateContainer within sandbox \"2473e967e27a\" for container name:\"notes\""
```

顺序和手敲 `crictl` 时完全一样。先建沙箱拿到编号，再把 title、backup、notes 逐个放进沙箱里创建并启动。title 启动后等了三秒才建 backup，backup 启动后不到一秒就建了 notes。其他运行时实现沙箱的手段可以不同，比如有的运行时会用微型虚拟机当沙箱，但对外暴露的 CRI 协议一模一样。

下面这张互动图把刚才三次实验做成了按钮，你可以分别点击「杀掉 notes」「杀掉 pause」和「无 kubelet 杀 pause」，对比沙箱、网络编号、IP 和三个容器的变化。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/cri-sandbox)

## 调度时也拆不开：Pod 是不可分割的整体

最后再确认一件事。既然 Pod 里的容器必须住在一起，安排机器时自然也得按整个 Pod 一起算账。

我们三台节点的可用 CPU 分别是 3 核、2 核、2 核。提交一个叫 big 的 Pod，里面放两个容器，每个要 1.5 核。

```console
[node-1]$ kubectl get nodes -o custom-columns=NAME:.metadata.name,CPU:.status.allocatable.cpu
NAME     CPU
node-1   3
node-2   2
node-3   2
[node-1]$ kubectl get pod big; kubectl get events --field-selector involvedObject.name=big -o custom-columns=REASON:.reason,MESSAGE:.message
NAME   READY   STATUS    RESTARTS   AGE
big    0/2     Pending   0          3s
REASON             MESSAGE
FailedScheduling   0/3 nodes are available: 3 Insufficient cpu. ...
```

单看任何一个容器，1.5 核在三台机器里都能放下。可它们在同一个 Pod 里，加起来要 3 核，每台节点除去系统组件剩下的都凑不够 3 核，结果整个 Pod 卡在 Pending。调度器绝不会把一个容器放 node-1、另一个放 node-2。

## 总结

Pod 是几个必须住在一起的容器，共用同一套网络、主机名和进程间通信空间，各自保留自己的文件系统和进程编号。替大家占住网络的是 pause，它几乎什么都不做，所以也几乎不会出事。

业务容器崩溃，只换那一个容器，IP 不变；沙箱没了，kubelet 会把整个 Pod 重做一遍，IP 也跟着换。调度时同样不能拆，几个容器的资源要加在一起，找一台都放得下的机器。

集群管理的最小单位为什么是 Pod 而不是容器，到这里就有了完整的答案。不过刚才直接交上去的这一个孤零零的 Pod，如果有人手滑把它删了，或者 node-2 彻底坏了，谁来再造一个补上去？下一课我们来看 ReplicaSet 和 Deployment 怎样把一个 Pod 变成能按期望数量自动补齐的一组 Pod。

## 换个地方想一想

在同一个默认配置的 Pod 里有 notes 和 backup 两个容器，下面哪项说法是正确的？

1. backup 里执行 `ps` 可以直接看到 notes 进程，因为它们共享 PID Namespace
2. notes 崩溃重启后，pause 进程和 Pod IP 保持不变，但 notes 的容器编号会换新
3. 把 pause 进程杀掉，内核会立刻自动杀死 notes，不需要 kubelet 介入

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

默认配置下，Pod 内共享 net、ipc、uts，但 pid 和 mnt 各自独立，所以 backup 的 `ps` 看不到 notes。只杀 notes 时沙箱不动、IP 不变、容器换新；杀 pause 则是 kubelet 发现沙箱 NotReady 后主动重建整个 Pod。

</details>

## 关联实测

- [版本命令分别问到了谁](observation-linux-runtime-versions.md)：本组未创建 containerd 任务或命名空间，也未验证 CRI、kubelet 与应用生命周期。客户端和服务端版本一致，只能用于版本与接口对照。
- [从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。此项只在实验所在节点获得授权后只读执行，普通集群实验不要求宿主权限。containerd metadata 未单独采集，CRI 返回 status.id 的显式比较也未单独归档，只展示已保存的关联关系。

## 来源

Kubernetes v1.34.10，containerd 2.4.3，crictl 1.34.0，runc 1.5.3，pause 3.10.1

- [Pods](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/pods/>)：Pod 作为同宿同调度的共享上下文单位的官方定义
- [Sidecar Containers](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/>)：原生 sidecar 写法及 v1.33 稳定版本说明
- [Kubernetes v1.34.10 pause.c](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/build/pause/linux/pause.c#L32-L68>)：pause 进程注册信号与无限休眠的全部源码
- [Kubernetes v1.34.10 util.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/kuberuntime/util/util.go#L71-L102>)：kubelet 决定网络与 PID Namespace 共享模式的源码
- [Kubernetes v1.34.10 CRI api.proto](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/cri-api/pkg/apis/runtime/v1/api.proto#L28-L55>)：RunPodSandbox、CreateContainer 与 StartContainer 接口定义

## 相关的值班

- [同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md)
- [刚报完创建超时，容器名又说被占了](cri-timeout.md)

上一篇：[为什么需要编排](why-orchestrate.md) · 下一篇：[Deployment 与 ReplicaSet：让 notes 不止一份](workload-basics.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
