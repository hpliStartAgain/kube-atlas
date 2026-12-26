# 控制面也会坏，坏了以后还剩什么

第八部分 控制面与节点深潜

控制面的每个组件都多放一份，就能不怕坏了吗？API Server 可以，控制器却不行，两个一起干活会把 Pod 建出双份。它们靠一张条子决定谁上场。这一课把领导者杀掉、断网、冻住，看备用的那个多久接手，再看一个睡醒的旧领导者会惹出什么事。最后停掉 etcd，看整个控制面怎样一个接一个停下来。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/control-plane-ha) · 约 27 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

这一课回到 lab 上那套独立的控制面。前面在它上面做实验，为了看清日志，我常常把 controller-manager 和 scheduler 停到只剩一个，现在都已经启动回来了。真的集群不敢只留一个，坏一台机器就全停了。

那就多放几份。我现在的控制面有三个 etcd，其余每样两个。etcd 坏了怎么办，Raft 那一课已经讲清楚了。剩下的这三样，多放一份就行了吗？

## API Server 可以随便多开

先看 API Server。两个分别听在 6443 和 6444 上，我从前一个写，从后一个读：

```console
[lab]$ kubectl --server=https://192.0.2.14:6443 create configmap memo --from-literal=text=hello
configmap/memo created
[lab]$ kubectl --server=https://192.0.2.14:6444 get configmap memo -o jsonpath='{.data}{"\n"}'
{"text":"hello"}
[lab]$ for p in 6443 6444; do curl -sk https://192.0.2.14:$p/readyz; echo; done
ok
ok
```

马上就读到了。API Server 自己不存东西，数据都在 etcd 里，所以问哪一个都一样，再多开几个也不用互相商量。

两个人同时改一个对象怎么办？第五部分讲过，写入时要对序号，后到的那个得到 409。这个比较是在 etcd 里做的，从哪个 API Server 进来都躲不过。

剩下的问题是客户端该连谁。通常的做法是在它们前面放一个负载均衡器，所有人只记它的地址。刚才的 `/readyz` 是用来问好不好的，回答不是 `ok`，就先别往那里送。

有两样东西例外。用 kubeadm 建的集群，每台控制面机器上的 controller-manager 和 scheduler，只连同一台机器上的那个 API Server。我的也是这样接的，1 号连 6443，2 号连 6444。后面会用到这一点。

## 控制器为什么不能一起上

再看 controller-manager。它也不存东西，那两个能不能一起干活？

平时有个开关不让它们这样。我把它关掉，两个都带着 `--leader-elect=false` 重新启动，然后把 notes 从 3 份扩到 10 份。`cmlog.sh` 是我写的，把两个的日志合起来看，`cm-1` 和 `cm-2` 是它们的编号：

```console
[lab]$ cat /etc/kac/controller-manager-*.env
EXTRA=--leader-elect=false --v=4
EXTRA=--leader-elect=false --v=4
[lab]$ since=$(date +%T); kubectl scale deploy notes --replicas=10
deployment.apps/notes scaled
[lab]$ bash cmlog.sh $since "Too (few|many)"
03:21:21.063557 cm-1 "Too few replicas" need=10 creating=7
03:21:21.065085 cm-2 "Too few replicas" need=10 creating=7
03:21:21.158568 cm-2 "Too many replicas" need=10 deleting=5
03:21:21.213598 cm-1 "Too many replicas" need=10 deleting=7
03:21:21.283646 cm-2 "Too many replicas" need=10 deleting=1
03:21:21.322862 cm-2 "Too few replicas" need=10 creating=2
[lab]$ for n in 1 2; do bash cmlog.sh $since "Controller created pod" | grep -c cm-$n; done
7
9
[lab]$ kubectl get deploy notes
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   10/10   10           10          26s
[lab]$ kubectl scale deploy notes --replicas=3
deployment.apps/notes scaled
```

头两行只差了一两毫秒。两个都看到差 7 个，都去建 7 个。接着又都发现多了，争着删，删过了头，再补 2 个。

本来只要建 7 个，它们一共建了 16 个。最后的确是 10 份，可是中间有一堆 Pod 白白来过一趟。

讲控制循环那一课，我们说过它动手前会记一笔，免得建重。可是那一笔记在自己的内存里，另一个看不见。

所以控制器要多放几份，但是同一时刻只能有一个干活，其余的等着。scheduler 也一样，它把放过的 Pod 先记在自己的账上，两个各记各的，就会把同一块地方许给两家。

## 一张条子决定谁干活

谁来干？让它们去抢一张条子。这张条子叫 Lease，就是 API 里的一个普通对象，上面写着现在归谁，最近一次续期是什么时候。我把开关恢复原样，两个都停掉，过了十几秒再一起启动，然后马上看条子：

```console
[lab]$ since=$(date +%T); cp-lab start controller-manager-1 controller-manager-2
[lab]$ date -u +%T; kubectl get lease kube-controller-manager -n kube-system -o yaml | sed -n "/^spec/,\$p"
19:21:49
spec:
  acquireTime: "2026-12-25T19:20:58.107453Z"
  holderIdentity: lab_e4669cbb-2319-49ee-8e16-d94722bb8233
  leaseDurationSeconds: 15
  leaseTransitions: 0
  renewTime: "2026-12-25T19:21:08.163878Z"
```

`holderIdentity` 是归谁，机器名后面跟着一串随机数。`leaseDurationSeconds` 是说，15 秒没有续期就算过期。条子上的时间是世界时，比北京时间晚 8 小时。

这上面写的还是最早那一个的名字，它早就被我停掉了，条子却没有人收走。它最后一次续期是 19:21:08，现在是 19:21:49，已经过去 41 秒。

再想一件事。真的集群里，这两个副本在不同的机器上，各看各的钟，几台机器的钟未必对得准。

先猜一下：条子上写着 15 秒过期，现在已经过了 41 秒。刚启动的这两个会怎么做？

1. 一看已经过期，立刻去抢
2. 从自己第一眼看到这张条子算起，再等 15 秒，它还没有动静才去抢
3. 条子上有名字，就一直等那个人回来

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

条子上的时间是别人的钟写的，不能拿来和自己的钟比。两台机器的钟要是差了一分钟，刚续过的条子也会被当成早已过期。所以它只看条子有没有变，从自己看到它变的那一刻起，用自己的钟数 15 秒。

</details>

看它们实际做了什么：

```console
[lab]$ bash cmlog.sh $since "lock is held|acquired"
03:21:48.059394 cm-2 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:21:48.222796 cm-1 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:21:50.929375 cm-1 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:21:51.445929 cm-2 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:21:54.939507 cm-2 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:21:55.157022 cm-1 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:21:58.418795 cm-1 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:21:58.600312 cm-2 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:22:00.985763 cm-1 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:22:01.880299 cm-2 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:22:03.062399 cm-1 lock is held by lab_e4669cbb-2319-49ee-8e16-d94722bb8233 and has not yet expired
03:22:04.741793 cm-2 successfully acquired lease kube-system/kube-controller-manager
03:22:05.396353 cm-1 lock is held by lab_d3a208ea-396c-4a59-90a9-03bfd326f0f6 and has not yet expired
03:22:09.261054 cm-1 lock is held by lab_d3a208ea-396c-4a59-90a9-03bfd326f0f6 and has not yet expired
[lab]$ kubectl get lease kube-controller-manager -n kube-system -o yaml | sed -n "/^spec/,\$p"
spec:
  acquireTime: "2026-12-25T19:22:04.736280Z"
  holderIdentity: lab_d3a208ea-396c-4a59-90a9-03bfd326f0f6
  leaseDurationSeconds: 15
  leaseTransitions: 1
  renewTime: "2026-12-25T19:22:08.751473Z"
```

两个都从 48 秒开始，隔两到四秒看一次，每次都说还没有过期。到了 04 秒，也就是十六七秒以后，2 号先抢到了，1 号接着等。源码里的判断只有一行：

`staging/src/k8s.io/client-go/tools/leaderelection/leaderelection.go:518-520`（Kubernetes v1.34.10）

```go
func (le *LeaderElector) isLeaseValid(now time.Time) bool {
	return le.observedTime.Add(time.Second * time.Duration(le.getObservedRecord().LeaseDurationSeconds)).After(now)
}
```

`observedTime` 是自己看到条子变化的时刻，条子上的 `renewTime` 根本没有参加计算。

要是两个刚好同时去抢呢？抢就是改这个对象，把名字换成自己。改的时候带着刚才读到的序号，只有一个能成，另一个得到 409。前面学过的东西，在这里又用了一次。

抢到以后要不停地续：

```console
[lab]$ timeout 9 kubectl get lease kube-controller-manager -n kube-system -w -o custom-columns='RENEW:.spec.renewTime,VERSION:.metadata.resourceVersion'
RENEW                         VERSION
2026-12-25T19:22:08.751473Z   584
2026-12-25T19:22:10.757069Z   589
2026-12-25T19:22:12.763149Z   591
2026-12-25T19:22:14.768468Z   593
2026-12-25T19:22:16.774795Z   598
2026-12-25T19:22:18.780627Z   601
```

每 2 秒写一次，只为了告诉别人我还在。

## 领导者不见了，要等多久

现在 2 号在干活。我把它强行杀掉，同时删掉一个 Pod，过 3 秒看一眼：

```console
[lab]$ since=$(date +%T); cp-lab kill controller-manager-2; kubectl delete $(kubectl get pods -o name | head -1)
pod "notes-5488944ddb-6qvxg" deleted from demo namespace
[lab]$ kubectl get deploy notes; kubectl get pods
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   3/3     3            3           81s
NAME                     READY   STATUS    RESTARTS   AGE
notes-5488944ddb-8jb6j   1/1     Running   0          61s
notes-5488944ddb-jl75d   1/1     Running   0          79s
```

这两个答案对不上。Pod 只剩两个了，Deployment 还说 3/3。

status 是控制器数出来写上去的，现在没有人在数，它就停在最后一次的样子。<strong>控制器不在的时候，status 里写的都是旧账。</strong>

再过一阵，看 1 号的日志：

```console
[lab]$ bash cmlog.sh $since "lock is held|acquired|Too few|Controller created"
03:22:19.625889 cm-1 lock is held by lab_d3a208ea-396c-4a59-90a9-03bfd326f0f6 and has not yet expired
03:22:23.162866 cm-1 lock is held by lab_d3a208ea-396c-4a59-90a9-03bfd326f0f6 and has not yet expired
03:22:26.262719 cm-1 lock is held by lab_d3a208ea-396c-4a59-90a9-03bfd326f0f6 and has not yet expired
03:22:29.471964 cm-1 lock is held by lab_d3a208ea-396c-4a59-90a9-03bfd326f0f6 and has not yet expired
03:22:31.529645 cm-1 lock is held by lab_d3a208ea-396c-4a59-90a9-03bfd326f0f6 and has not yet expired
03:22:34.008909 cm-1 lock is held by lab_d3a208ea-396c-4a59-90a9-03bfd326f0f6 and has not yet expired
03:22:36.741671 cm-1 successfully acquired lease kube-system/kube-controller-manager
03:22:37.913491 cm-1 "Too few replicas" need=3 creating=1
03:22:37.954026 cm-1 "Controller created pod" pod="demo/notes-5488944ddb-mh4qf"
[lab]$ kubectl get lease kube-controller-manager -n kube-system -o jsonpath='{.spec.leaseTransitions}{"\n"}'
2
```

上一次续期在 22 分 18 秒，1 号在 36 秒抢到，隔了 18 秒。15 秒是死等，剩下的是因为它隔两到四秒才来看一次，未必刚好赶上。

抢到以后又过了 1 秒多，它发现少一个，补上了。`leaseTransitions` 从 1 变成 2，这是换过几次手。如果你看到这个数天天在涨，就说明领导者总是站不住，该去查 API Server 是不是太慢。

所以领导者突然没了，会有将近二十秒，运气不好时二十多秒，没有人管补 Pod 的事。已经在跑的不受影响。

## 自己先停手，别人再上场

领导者被杀掉，是最干脆的一种。更麻烦的是，它还活着，却连不上了。

它续不了期，别人就会来接手。可它自己还在干活，那不就有两个了吗？所以它得在别人上场之前，自己先停下来。

我把 2 号重新启动，让它等着，现在干活的是 1 号。1 号只连 6443 那个 API Server，我就把那个杀掉：

```console
[lab]$ since=$(date +%T.%3N); echo $since; cp-lab kill apiserver-1
03:22:46.592
[lab]$ bash cmlog.sh $since 'lease .*(renew|acquired)|renew lease|acquired lease|leaderelection lost' 175
03:22:56.766794 cm-1 failed to renew lease kube-system/kube-controller-manager: context deadline exceeded
03:22:56.766905 cm-1 "leaderelection lost"
03:23:06.100703 cm-2 successfully acquired lease kube-system/kube-controller-manager
[lab]$ cp-lab status | grep -E 'apiserver|manager'
apiserver-1            failed
apiserver-2            active
controller-manager-1   failed
controller-manager-2   active
```

出事是在 46 秒。10 秒以后，1 号说续不上，记下一句 `leaderelection lost`，然后整个进程退出了。又过了 9 秒，2 号才上场。

退出，而不是停下来等一等。因为停手很难停干净，它有几十个控制器在跑，手上还有做了一半的事，退出是最可靠的停法。再启动一个，从头 List 一遍，什么都不缺。

这里用到了三个时间：

| 参数 | 默认 | 谁在用 | 做什么 |
| --- | --- | --- | --- |
| retryPeriod | 2 秒 | 两边 | 隔多久续一次，或者看一次 |
| renewDeadline | 10 秒 | 干活的 | 续了这么久都不成，就自己退出 |
| leaseDuration | 15 秒 | 等着的 | 条子这么久没有变，就去抢 |

<strong>10 比 15 小，中间差的 5 秒，就是留给它停手的。</strong> 程序启动时会检查这个大小关系，写反了不让启动。

把三个数都调小，接手就快，但是 API Server 稍微慢一下，领导者就会被换掉。反过来，调大了站得稳，接手就慢。

等着的一方，每次还会随机多等一会儿，免得几个一起去抢，所以前面看到的是隔两到四秒。

## 一个睡醒的旧领导者

这套安排有个漏洞。它要求领导者能及时发现自己续不上。要是它连这个都做不了呢？

比如整台虚拟机被冻住了几十秒，迁移的时候、磁盘卡死的时候，都会这样。对它来说，时间就像没有走过。

我把 6443 和 1 号都拉起来，现在干活的是 2 号。用 `STOP` 信号把它冻住 25 秒，第二部分讲过，这个信号谁都躲不开，再用 `CONT` 让它接着跑。放开后等 1 秒，把 notes 从 3 份扩到 10 份。

先猜一下：2 号冻住 25 秒，这期间 1 号已经接手。2 号醒来后的几秒里会怎样？

1. 它一醒就发现条子换了人，什么都不做，马上退出
2. 它的写入会被 API Server 拒绝，因为条子上已经不是它
3. 它会继续干活，和 1 号一起各建各的

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

API Server 不知道谁是领导者，它只看证件和权限，2 号的证件照样有效。而 2 号自己要连着 10 秒续不上才肯退出，这 10 秒里它的控制器都还在跑。

</details>

```console
[lab]$ since=$(date +%T); systemctl kill -s STOP kac-controller-manager-2; sleep 25; date +%T.%3N; systemctl kill -s CONT kac-controller-manager-2
03:24:03.862
[lab]$ kubectl scale deploy notes --replicas=10
deployment.apps/notes scaled
[lab]$ bash cmlog.sh $since 'acquired lease|Too (few|many)|renew lease|leaderelection lost' 175
03:23:55.588363 cm-1 successfully acquired lease kube-system/kube-controller-manager
03:24:04.995440 cm-1 "Too few replicas" need=10 creating=7
03:24:04.995675 cm-2 "Too few replicas" need=10 creating=7
03:24:05.069945 cm-2 "Too many replicas" need=10 deleting=3
03:24:05.125174 cm-2 "Too many replicas" need=10 deleting=1
03:24:05.148634 cm-2 "Too many replicas" need=10 deleting=2
03:24:05.192282 cm-2 "Too many replicas" need=10 deleting=1
03:24:13.874568 cm-2 failed to renew lease kube-system/kube-controller-manager: context deadline exceeded
03:24:13.874697 cm-2 "leaderelection lost"
[lab]$ bash cmlog.sh $since 'lock is held' | grep cm-2
03:24:03.877098 cm-2 lock is held by lab_496a681c-22c3-4552-80be-42d437ee9983 and has not yet expired
03:24:05.877129 cm-2 lock is held by lab_496a681c-22c3-4552-80be-42d437ee9983 and has not yet expired
03:24:07.877314 cm-2 lock is held by lab_496a681c-22c3-4552-80be-42d437ee9983 and has not yet expired
03:24:09.877005 cm-2 lock is held by lab_496a681c-22c3-4552-80be-42d437ee9983 and has not yet expired
03:24:11.877420 cm-2 lock is held by lab_496a681c-22c3-4552-80be-42d437ee9983 and has not yet expired
[lab]$ for n in 1 2; do bash cmlog.sh $since "Controller created pod" | grep -c cm-$n; done
7
7
```

1 号在 23 分 55 秒接手。2 号在 24 分 03 秒醒来，第 05 秒，两个一起发现差 7 个，各建了 7 个。

更有意思的是，后来多出来的 7 个，全是 2 号删的。真正的领导者还没来得及动手，事情已经让一个卸了任的干完了。

2 号并不是不知道。它自己的日志里写得清清楚楚，条子在别人手上。可是续期的代码是这样写的：

`staging/src/k8s.io/client-go/tools/leaderelection/leaderelection.go:283-298`（Kubernetes v1.34.10）

```go
		err := wait.PollUntilContextTimeout(ctx, le.config.RetryPeriod, le.config.RenewDeadline, true, func(ctx context.Context) (done bool, err error) {
			if !le.config.Coordinated {
				return le.tryAcquireOrRenew(ctx), nil
			} else {
				return le.tryCoordinatedRenew(ctx), nil
			}
		})
		// ……
		if err == nil {
			klog.V(5).Infof("successfully renewed lease %v", desc)
			return
		}
		le.metrics.leaderOff(le.config.Name)
		klog.Infof("failed to renew lease %v: %v", desc, err)
		cancel()
```

不管是网络不通，还是条子换了人，都算这一次没成，隔 2 秒再试，试满 10 秒才放弃。这 10 秒里，控制器在另一边照常运转。

就算改成一看到换人就退出，也只是把这段时间缩短。从它醒来到看见条子，总有那么一会儿，手上的请求已经发出去了。

写这段代码的人很清楚这一点，在文件开头就说明了：

`staging/src/k8s.io/client-go/tools/leaderelection/leaderelection.go:17-20`（Kubernetes v1.34.10）

```go
// Package leaderelection implements leader election of a set of endpoints.
// It uses an annotation in the endpoints object to store the record of the
// election state. This implementation does not guarantee that only one
// client is acting as a leader (a.k.a. fencing).
```

这个实现不保证只有一个客户端在当领导者。注释里的 endpoints 是早年放条子的地方，现在放在 Lease 上。

你会想到 Raft。那里也有睡醒的旧领导者，可是它一开口，别人就看到它的任期旧了，不听它的。差别就在这里：Raft 里每一次写入都要带着任期，让多数派来认；Lease 只管谁该上场，写入的时候没有人再查一次。

那为什么 Kubernetes 敢用？因为控制器做的是对账。多建了，下一圈就会删掉，最后还是 10 份。<strong>Lease 用来减少重复劳动，结果对不对，靠的是对账本身。</strong>

把三种出事的方式放在一起比一比。依次选「杀掉 A」「断开 A」「冻住 A」，每一种都用「往前走」走到底，看哪一种会让两条线叠在一起：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/control-plane-ha)

## 账本没了，大家都停下来

最后来看最严重的一种。我把 notes 改回 3 份，倒下的都拉起来，十个进程都在，然后先停一个 etcd，再停一个：

```console
[lab]$ cp-lab stop etcd-3; kubectl create configmap one-down --from-literal=a=1
configmap/one-down created
[lab]$ cp-lab stop etcd-2; date +%T; kubectl create configmap two-down --from-literal=a=1 --request-timeout=5s
03:24:43
error: failed to create configmap: Post "https://192.0.2.14:6443/api/v1/namespaces/demo/configmaps?fieldManager=kubectl-create&fieldValidation=Strict&timeout=5s": context deadline exceeded
[lab]$ kubectl get pods --request-timeout=5s
Unable to connect to the server: net/http: request canceled (Client.Timeout exceeded while awaiting headers)
[lab]$ kubectl get --raw '/api/v1/namespaces/demo/pods?resourceVersion=0' | jq -r '.items[].metadata.name'
notes-5488944ddb-jl75d
notes-5488944ddb-mh4qf
notes-5488944ddb-t86t4
[lab]$ cp-lab status
etcd-1                 active
etcd-2                 inactive
etcd-3                 inactive
apiserver-1            active
apiserver-2            active
controller-manager-1   failed
controller-manager-2   active
scheduler-1            active
scheduler-2            failed
kwok                   active
[lab]$ journalctl -u kac-scheduler-1 -u kac-scheduler-2 -u kac-controller-manager-1 -u kac-controller-manager-2 --since -40s | grep -i "election lost" | sed -E "s/.* lab (kube-[a-z-]+).* E[0-9]+ ([0-9:.]+) .*\] /\2 \1 /"
03:24:53.712232 kube-controller-manager "leaderelection lost"
03:24:59.213992 kube-scheduler "Leaderelection lost"
```

停一个的时候，一切照常。停到第二个，三个里只剩一个，凑不够多数派，写不进去了。

读也不行。普通的 `kubectl get` 要的是最新的数据，API Server 得去问过 etcd 才敢回答。我明说 `resourceVersion=0`，意思是旧一点也可以，它就把自己缓存里的拿出来了。

然后看下面。我只停了 etcd，`controller-manager-1` 和 `scheduler-2` 却也倒了。续期也是一次写入，写不进去，过了十几秒，两个领导者先后退出。等着的那两个没有倒，因为它们本来就没在干活，只是接着等。

把两个 etcd 拉起来，等 12 秒再看：

```console
[lab]$ cp-lab start etcd-2 etcd-3; sleep 12; kubectl get pods; kubectl get configmap
NAME                     READY   STATUS    RESTARTS   AGE
notes-5488944ddb-jl75d   1/1     Running   0          4m13s
notes-5488944ddb-mh4qf   1/1     Running   0          2m39s
notes-5488944ddb-t86t4   1/1     Running   0          71s
NAME               DATA   AGE
kube-root-ca.crt   1      4m13s
memo               1      4m8s
one-down           1      41s
two-down           1      33s
[lab]$ cp-lab status | grep -E 'manager|scheduler'
controller-manager-1   failed
controller-manager-2   active
scheduler-1            active
scheduler-2            failed
```

三个 Pod 一个没少。等着的那两个活下来了，自然会去接手。

不过请留意 `two-down`。创建它的时候，命令明明报了超时，现在它却在那里。

剩下的那个 etcd 已经把它记成了草稿，等同伴回来，这条草稿成了正式的。Raft 那一课里，断网时写的红色也是超时，后来却被覆盖了。

<strong>超时的意思是不知道成没成，并不是没成。</strong> 最后生效还是消失，两种都有可能。所以写脚本的时候，超时以后要先查一下，再决定要不要重来。

把这一课和第五部分看到的放在一起，就是一张清单：

| 坏了什么 | 还能做什么 | 做不了什么 |
| --- | --- | --- |
| 一个 API Server | 改连另一个，一切照常 | 只连它的组件会停手 |
| 全部 API Server | 在跑的照跑，服务照样能访问 | 查不了，也改不了 |
| 全部 controller-manager | 能查能改，建好的 Pod 会有去处 | 少了没人补，扩容没有动静，status 是旧的 |
| 全部 scheduler | 在跑的照跑，控制器照样建 Pod | 新的 Pod 一直 Pending |
| 三个 etcd 里的一个 | 一切照常 | 不能再坏了 |
| 三个 etcd 里的两个 | 在跑的照跑 | 写不进，普通的读也不行，领导者会陆续退出 |

中间那一栏有一句话反复出现。控制面管的是改变，机器上已经跑起来的进程不靠它活着。所以控制面坏了，先别慌着重启业务的机器，这时候倒下的 Pod 没有人会补。

## 倒下的谁来拉起

我的实验里，进程退出就停在那里，等我手工拉起来。真的集群里，领导者一退出，很快就会有人把它重新启动，它再回去排队等条子。

谁来做这件事？控制面的组件本身也是容器，按理说该由 Kubernetes 来管。可是 API Server 还没起来的时候，又去哪里提交一个 API Server 的 Pod？

办法你已经见过了，就是 kubelet 那一课的静态 Pod。往它盯着的那个目录里放一份文件，它就把 Pod 跑起来，用不着问 API Server。kubeadm 正是这样，把控制面的几个组件交给了本机的 kubelet。

我让 kubeadm 演练一遍，只把文件写到我指定的地方，不真的安装，然后挑几行出来看：

```console
[lab]$ mkdir -p dry; KUBEADM_INIT_DRYRUN_DIR=$PWD/dry kubeadm init phase control-plane all --dry-run --config kubeadm.yaml
[control-plane] Using manifest folder "/root/part8/dry"
[control-plane] Creating static Pod manifest for "kube-apiserver"
[control-plane] Creating static Pod manifest for "kube-controller-manager"
[control-plane] Creating static Pod manifest for "kube-scheduler"
[lab]$ sed -n '1,2p;/^  name/,/- kube-/p;/leader-elect/p;/livenessProbe/,/port:/p;/hostNetwork/p;/priorityClass/p' dry/kube-controller-manager.yaml
apiVersion: v1
kind: Pod
  name: kube-controller-manager
  namespace: kube-system
spec:
  containers:
  - command:
    - kube-controller-manager
    - --leader-elect=true
    livenessProbe:
      failureThreshold: 8
      httpGet:
        host: 127.0.0.1
        path: /healthz
        port: probe-port
  hostNetwork: true
  priorityClassName: system-node-critical
```

它就是一份普通的 Pod。选主的开关打开了，有一个存活检查，用的是宿主机的网络，优先级是最高的那一档，机器再挤，也几乎轮不到它让位。

平时这几份文件放在 `/etc/kubernetes/manifests`。想改 API Server 的参数，就改那里的文件，kubelet 看到变了，会重建它。

于是整个次序就清楚了。systemd 拉起 kubelet，kubelet 把这几个 Pod 都拉起来。etcd 和 API Server 好了以后，controller-manager 和 scheduler 才有地方抢条子，在那之前它们会退出、再被拉起，试上几次。

这样的机器放三台，每台各一套，前面加一个负载均衡器，就是最常见的高可用控制面。坏掉任何一台，etcd 还有两个，API Server 还有两个，条子换个人拿。放两台不行，etcd 的多数派还是两个，坏一台就停了。

## 总结

控制面的组件，我们一个个都弄坏过了。API Server 不存东西，可以一起上；etcd 靠多数派；控制器和调度器会打架，所以抢一张条子，抢到的干活，10 秒续不上就退出，别人 15 秒看不到动静才接手。

这张条子挡不住一个刚睡醒的旧领导者。Kubernetes 不怕，是因为多做了可以改回来。

到这里，内置的控制器都看过了，它们怎样听、怎样对账、怎样选主，用的是同一套办法，而且这套办法都放在公开的库里。那么，能不能写一个自己的，让它来照看 notes 的备份？第一步，要先让 API Server 认识一种它从来没有见过的对象。这是下一部分的开头。

## 换个地方想一想

你写了一个控制器，每月给每个用户发一封账单邮件，放了三个副本，用 Lease 选主。有个月，几位用户收到了两封。查下来，当时旧领导者所在的机器冻住过半分钟。哪一种改法管用？

1. 把 leaseDuration 从 15 秒调到 60 秒
2. 发之前先创建一个名字固定的记录对象，比如用户加月份，创建成功的才去发
3. 把副本减到两个，争抢的就少了

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

同一个名字只能创建成功一次，这是 API Server 和 etcd 把关的，谁睡醒了都绕不过去。它也有代价，要是创建之后、发出之前倒下了，这一封就会漏掉，所以记录里还要写明发出没有，留给人去核对。调大 leaseDuration 只是让冻住半分钟的这一次不出事，冻得更久照样会重。邮件发出去收不回来，不能指望对账来补救。

</details>

## 来源

2026-12-26 实测。Kubernetes v1.34.10 独立控制面，三个 etcd、两个 API Server、两个 controller-manager、两个 scheduler，都在同一台虚拟机上，由 systemd 启动，倒下后不会自动重启；节点和 Pod 由 kwok 模拟。全部命令取自一段会话，次序与课文相同。源码引自 Kubernetes v1.34.10，摘录中省略处用「// ……」标出。

- [Leases](<https://v1-34.docs.kubernetes.io/docs/concepts/architecture/leases/>)：Lease 对象的用途，控制面组件用它选主
- [Kubernetes v1.34.10 leaderelection.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/client-go/tools/leaderelection/leaderelection.go#L17-L520>)：选主的实现，以及不保证只有一个领导者的说明
- [Kubernetes v1.34.10 kubeconfig.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/cmd/kubeadm/app/phases/kubeconfig/kubeconfig.go#L460-L525>)：kubeadm 让 controller-manager 和 scheduler 连本机的 API Server
- [kube-controller-manager](<https://v1-34.docs.kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/>)：三个选主参数的含义与默认值
- [Options for Highly Available Topology](<https://v1-34.docs.kubernetes.io/docs/setup/production-environment/tools/kubeadm/ha-topology/>)：三台控制面机器加负载均衡器的摆法
- [Create static Pods](<https://v1-34.docs.kubernetes.io/docs/tasks/configure-pod-container/static-pod/>)：kubelet 怎样运行目录里的 Pod
- [Operating etcd clusters for Kubernetes](<https://v1-34.docs.kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/>)：etcd 失去多数派时的影响与成员数建议

上一篇：[申请与上限：YAML 里的四个数去了哪里](pod-qos.md) · 下一篇：[CRD：给 API 增加一种对象](crd.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
