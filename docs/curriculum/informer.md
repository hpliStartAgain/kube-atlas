# Informer：控制器的耳朵

第八部分 控制面与节点深潜

一次扩容会引来五个事件，十次修改会引来十个。控制器难道要一个一个地做？断线时少掉的那个对象，又由谁来发现？这一课写一个不到一百行的小程序，听着 notes 的变化，看它怎样把十个事件并成两次活，做失败了怎样越等越久，断线回来又怎样补出一个没人通知过它的删除。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/informer) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课最后留了两个问题。

听的那一侧要做的事很多：保存序号，断线重连，遇到 410 要重新 List，还得自己对比出少了谁。这些事每个组件都要做，总不能每个都写一遍。这是第一个。

第二个，给 notes 扩容一次，来了五个事件。如果每来一个就做一次，那五次里有四次是多余的，可是哪四次多余，当时又看不出来。

这一课就来看它们共用的那双耳朵。看懂它最快的办法，是自己用它写一个小程序。

## 一个会听的小程序

Kubernetes 把听的那一套写成了一个 Go 语言的库，叫 client-go。控制器、调度器、kubelet 用的都是它，我也用它来写。

程序叫 `ear`，它只做一件事：听着 demo 里的 Deployment，谁变了，就去看看它要几份、有几份。最要紧的是登记的这一段：

`ear.go:44-54`，我写的小程序

```go
	deploys.Informer().AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc: func(obj any) {
			enqueue(queue, "新增", obj)
		},
		UpdateFunc: func(_, obj any) {
			enqueue(queue, "更新", obj)
		},
		DeleteFunc: func(obj any) {
			enqueue(queue, "删除", obj)
		},
	})
```

`deploys.Informer()` 就是那双耳朵。我告诉它，有新增、更新、删除的时候，分别来叫我一声。

叫到以后做什么呢？看 `enqueue`：

`ear.go:71-79`，我写的小程序

```go
func enqueue(queue workqueue.TypedInterface[string], what string, obj any) {
	key, _ := cache.DeletionHandlingMetaNamespaceKeyFunc(obj)
	if d, ok := obj.(*appsv1.Deployment); ok {
		say("%s %s 序号 %s", what, key, d.ResourceVersion)
	} else {
		say("%s %s，听的时候错过了，手里只有 %T", what, key, obj)
	}
	queue.Add(key)
}
```

它打印一行，然后把一个 `key` 放进了一个队列。这个 key 就是「命名空间/名字」，比如 `demo/notes`。请记住这一点，放进去的只有名字。`else` 那一支先不管，断线那一节会用到。

真正做事的是另一头。那里有一个循环，从队列里取出一个名字，去看它现在的样子，打印出来，再睡一秒，假装这件活要花一秒钟。

程序编译好放在了 lab 上。我让它在后台跑起来，然后给 notes 扩容：

```console
[lab]$ ./ear > ear.log 2>&1 &
[lab]$ kubectl scale deploy/notes --replicas=4
deployment.apps/notes scaled
[lab]$ cat ear.log
02:27:46.344 新增 demo/notes 序号 312
02:27:46.434 缓存已装满，开始处理
02:27:46.434   处理 demo/notes：序号 312，要 3 份，就绪 3 份
02:27:49.401 更新 demo/notes 序号 328
02:27:49.401   处理 demo/notes：序号 328，要 4 份，就绪 3 份
02:27:49.420 更新 demo/notes 序号 332
02:27:49.439 更新 demo/notes 序号 339
02:27:49.450 更新 demo/notes 序号 341
02:27:49.455 更新 demo/notes 序号 342
02:27:50.401   处理 demo/notes：序号 342，要 4 份，就绪 4 份
```

顶格的是听到的事件，缩进两格的是真正做的活。第一行虽然写着新增，notes 却早就在那里了，程序启动时会把已有的对象都先报一遍。

扩容以后，仍然是五个事件，序号 328 到 342。可是活只做了两次。第一次看到要 4 份、就绪 3 份；第二次就是要 4 份、就绪 4 份，已经齐了。中间那三个事件，没有单独做过。

省下来的是怎么省的，这一课会一步步拆开。这里面有两条队列，先分清它们各管什么。

一条在库的里面，老文章里叫 DeltaFIFO，它管的是把听到的变化稳妥地送进本地缓存。另一条是我放名字的那个，叫工作队列，它管的是去掉重复的名字，做失败的隔一会儿再排，然后交给干活的那个循环。

先看听的这一半。

## 听的一半：先记进缓存，再告诉你

我的程序里没有一行写到 List、Watch，也没有保存过序号。这些都在 Informer 里面，它由几个部件接力：

| 部件 | 做什么 |
| --- | --- |
| Reflector | 先 List，再从得到的序号开始 Watch；断了重连，遇到 410 就重新 List |
| 内部队列 | 把听到的变化按次序排好，等着一个一个地处理 |
| Indexer | 内存里的一份缓存，存着每个对象最新的样子 |
| 处理函数 | 就是我登记的那三个，有变化时被叫到 |

次序很要紧。从内部队列里取出一个变化以后，它是这样做的：

`staging/src/k8s.io/client-go/tools/cache/controller.go:561-583`（Kubernetes v1.34.10）

```go
	// from oldest to newest
	for _, d := range deltas {
		obj := d.Object

		switch d.Type {
		case Sync, Replaced, Added, Updated:
			if old, exists, err := clientState.Get(obj); err == nil && exists {
				if err := clientState.Update(obj); err != nil {
					return err
				}
				handler.OnUpdate(old, obj)
			} else {
				if err := clientState.Add(obj); err != nil {
					return err
				}
				handler.OnAdd(obj, isInInitialList)
			}
		case Deleted:
			if err := clientState.Delete(obj); err != nil {
				return err
			}
			handler.OnDelete(obj)
		}
```

`clientState` 就是那份缓存。每一种情况都是先改缓存，再调用 `handler`，也就是通知我。

<strong>所以等我听到消息的时候，缓存里已经是那个样子了，或者比那更新。</strong> 这就是后面只传名字也够用的前提。

缓存还有一个好处，查东西不用再去找 API Server。我的程序处理的时候，用的是 `lister.Deployments(namespace).Get(name)`，这个 Lister 就是缓存的查询窗口，读的是自己的内存。

它还能建索引，比如按归属的主人来分，这样要问某个 ReplicaSet 名下有哪些 Pod，就不用把几万个 Pod 翻一遍。

这样一份缓存并不便宜，最好不要每人一份。controller-manager 这个程序里有很多控制器，它们大多都关心 Pod。每个都自己听一份、自己存一份，内存和连接都要翻几十倍。

所以 Informer 可以共用，全名叫 SharedInformer。同一种资源，一个程序里只听一份、只存一份，谁关心就来登记一个处理函数。

来数一数。`watchers.sh` 去问两个 API Server，正有多少条连接在听 Pod 和 Deployment。我先关掉自己的小程序，再把两个 controller-manager 都停下，然后只启动其中一个。`cp-lab` 还是前面用过的那个工具，负责启停各个组件：

```console
[lab]$ cat watchers.sh; bash watchers.sh
# 两个 API Server 上，一共有多少条连接正在听 Pod、听 Deployment
for port in 6443 6444; do
  kubectl --server https://192.0.2.14:$port get --raw /metrics
done | awk '/^apiserver_longrunning_requests.*verb="WATCH"/ && /version="v1"/ {
  if (/resource="pods"/) p += $2; if (/resource="deployments"/) d += $2 }
  END { print "听 Pod 的连接", p, "条，听 Deployment 的", d, "条" }'
听 Pod 的连接 6 条，听 Deployment 的 2 条
[lab]$ pkill -x ear
[lab]$ bash watchers.sh
听 Pod 的连接 6 条，听 Deployment 的 1 条
[lab]$ cp-lab stop controller-manager-1 controller-manager-2
[lab]$ bash watchers.sh
听 Pod 的连接 5 条，听 Deployment 的 0 条
[lab]$ cp-lab start controller-manager-1
[lab]$ bash watchers.sh
听 Pod 的连接 6 条，听 Deployment 的 1 条
[lab]$ journalctl -u kac-controller-manager-1 --since -40s -o cat | grep -c 'Started controller'
38
```

`ear` 关掉，听 Deployment 的少了一条。controller-manager 停下，听 Pod 的从 6 条变成 5 条；再启动，又变回 6 条。

停掉的是两个，为什么只少一条？因为它们同一时刻只有一个在干活，另一个等着接手，怎样分出来，讲控制面高可用的时候再说。剩下的 5 条不是它们的，是调度器这些别的程序在听。

干活的这一个，启动了 38 个控制器，听 Pod 的连接只多了一条。

这里有一条规矩要守。既然大家看的是同一份缓存，拿到手的对象就只能看，不能改。要改，先复制一份。不然你改了一个字段，另外三十几个控制器就会看到一件从来没有发生过的事。

## 做的一半：为什么只传名字

现在看另一半。刚才说，`enqueue` 往队列里放的只有名字，事件的内容，我一个字都没有放进去。

为什么不把事件整个传过去呢？设想你拿到一个事件，上面写着要 4 份、就绪 3 份。可是等轮到你做的时候，已经过了一秒，说不定早就是 4 份了。照着这张旧纸条去做，就会做错。

只给名字，你就只能自己去缓存里看。看到的，就是动手那一刻它最新的样子。

还有第二个好处。五个事件的内容各不相同，名字却是同一个。同一个名字在队列里排一次就够了。

把它推到底试试。上面做完以后，我把 controller-manager 都启动了回来，重新开一个 `ear`，再连着给 notes 改十次标签：

```console
[lab]$ ./ear > ten.log 2>&1 &
[lab]$ for i in 1 2 3 4 5 6 7 8 9 10; do kubectl label deploy notes try=$i --overwrite; done > /dev/null
[lab]$ cat ten.log
02:28:27.831 新增 demo/notes 序号 342
02:28:27.920 缓存已装满，开始处理
02:28:27.920   处理 demo/notes：序号 342，要 4 份，就绪 4 份
02:28:30.895 更新 demo/notes 序号 408
02:28:30.895   处理 demo/notes：序号 408，要 4 份，就绪 4 份
02:28:30.993 更新 demo/notes 序号 409
02:28:31.088 更新 demo/notes 序号 410
02:28:31.181 更新 demo/notes 序号 411
02:28:31.279 更新 demo/notes 序号 412
02:28:31.372 更新 demo/notes 序号 413
02:28:31.473 更新 demo/notes 序号 414
02:28:31.565 更新 demo/notes 序号 415
02:28:31.654 更新 demo/notes 序号 416
02:28:31.745 更新 demo/notes 序号 417
02:28:31.896   处理 demo/notes：序号 417，要 4 份，就绪 4 份
```

十个事件，做了两次。第一个事件来的时候手里没活，马上就做了，这一做要一秒。后面九个都落在这一秒之内，它们全是 `demo/notes`，于是并成了一次待办，等手里这一次做完，才排进队列。再取出来，看到的直接就是最后的样子，序号 417。

改十次和改一百次，对它来说差别不大。来得越密，并得越多，累不垮。

先猜一下：有一个控制器，处理一次要 1 秒，有两个工人。一个正在处理 notes，另一个闲着，这时 notes 又被改了一次。应该怎么办？

1. 队列里没有 notes，所以放进去，马上交给闲着的那个工人
2. 先记下来，等手里这一次做完，再排进队列
3. 正在处理的就是 notes，这次修改可以忽略

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

不能忽略，因为手里这一次可能在修改之前就已经读过缓存了。也不能同时交给两个人，两个人一起动同一个对象，可能各补一个 Pod，就多出来一个。所以要先记下，做完再排。下面就看队列怎样做到这一点。

</details>

这个队列叫工作队列，每一个控制器都有。它里面记着三样东西：排队的次序 `queue`，需要做的名字 `dirty`，正在做的名字 `processing`。放进来的时候：

`staging/src/k8s.io/client-go/util/workqueue/queue.go:218-242`（Kubernetes v1.34.10）

```go
func (q *Typed[T]) Add(item T) {
	q.cond.L.Lock()
	defer q.cond.L.Unlock()
	if q.shuttingDown {
		return
	}
	if q.dirty.Has(item) {
		// the same item is added again before it is processed, call the Touch
		// function if the queue cares about it (for e.g, reset its priority)
		if !q.processing.Has(item) {
			q.queue.Touch(item)
		}
		return
	}

	q.metrics.add(item)

	q.dirty.Insert(item)
	if q.processing.Has(item) {
		return
	}

	q.queue.Push(item)
	q.cond.Signal()
}
```

已经在 `dirty` 里的，直接返回，这就是去重，九个事件并成一个就在这里。

不在 `dirty` 里，就记上。但是如果它正在 `processing` 里，也就是有人正在做，那么记上就走，先不排队。

名字也会从 `dirty` 里划掉，那是工人把它取走的时候，同时记进 `processing`。所以做的期间 `dirty` 里又有了它，就说明中途来过新的变化。

什么时候才排呢？等那个人做完，来说一声 `Done`：

`staging/src/k8s.io/client-go/util/workqueue/queue.go:280-293`（Kubernetes v1.34.10）

```go
func (q *Typed[T]) Done(item T) {
	q.cond.L.Lock()
	defer q.cond.L.Unlock()

	q.metrics.done(item)

	q.processing.Delete(item)
	if q.dirty.Has(item) {
		q.queue.Push(item)
		q.cond.Signal()
	} else if q.processing.Len() == 0 {
		q.cond.Signal()
	}
}
```

做完的时候发现它又脏了，就再排一次。

<strong>同一个名字，任何时候最多只有一个人在做；做的过程中来的变化，也一定会再做一次。</strong> 有了这两条保证，控制器就可以放心地开五个、十个工人同时干活，互相不会撞到同一个对象上。

你来试试。先改几次 notes，看它排队；让工人取走，趁他没做完再改一次：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/informer)

## 做失败了，越等越久

活不会每次都成功。API Server 忙，写入冲突，配额不够，都会失败。失败了就要重试，难处在于隔多久试一次。

马上就试，对方要是正忙，你就成了添乱的那一个。隔很久再试，本来一眨眼就能好的事，又白白等着。

工作队列的做法是，头一次几乎马上就试，往后每失败一次，等的时间就翻一倍。

我给小程序留了一个机关，看到标签 `broken=yes` 就报告失败。重新启动它，这回做活不用等一秒，然后打上标签，过十几秒再摘掉：

```console
[lab]$ ./ear -work 0s > retry.log 2>&1 &
[lab]$ kubectl label deploy notes broken=yes
deployment.apps/notes labeled
[lab]$ kubectl label deploy notes broken-
deployment.apps/notes unlabeled
[lab]$ cat retry.log
02:28:35.789 新增 demo/notes 序号 417
02:28:35.881 缓存已装满，开始处理
02:28:35.881   处理 demo/notes：序号 417，要 4 份，就绪 4 份
02:28:37.854 更新 demo/notes 序号 431
02:28:37.854   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:37.854   失败 demo/notes：我故意的，第 1 次
02:28:37.859   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:37.859   失败 demo/notes：我故意的，第 2 次
02:28:37.869   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:37.869   失败 demo/notes：我故意的，第 3 次
02:28:37.890   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:37.890   失败 demo/notes：我故意的，第 4 次
02:28:37.930   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:37.930   失败 demo/notes：我故意的，第 5 次
02:28:38.010   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:38.010   失败 demo/notes：我故意的，第 6 次
02:28:38.170   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:38.170   失败 demo/notes：我故意的，第 7 次
02:28:38.491   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:38.491   失败 demo/notes：我故意的，第 8 次
02:28:39.132   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:39.132   失败 demo/notes：我故意的，第 9 次
02:28:40.412   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:40.412   失败 demo/notes：我故意的，第 10 次
02:28:42.972   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:42.973   失败 demo/notes：我故意的，第 11 次
02:28:48.094   处理 demo/notes：序号 431，要 4 份，就绪 4 份
02:28:48.094   失败 demo/notes：我故意的，第 12 次
02:28:49.951 更新 demo/notes 序号 451
02:28:49.951   处理 demo/notes：序号 451，要 4 份，就绪 4 份
```

对着时间看。第 1 次失败以后，隔了 5 毫秒就重试，接着是 10、20、40、80、160 毫秒，到第 11 次失败以后，已经要等 5 秒多了。

规则就是 5 毫秒乘以 2 的若干次方，封顶 1000 秒，大约十七分钟：

`staging/src/k8s.io/client-go/util/workqueue/default_rate_limiters.go:50-56`（Kubernetes v1.34.10）

```go
func DefaultTypedControllerRateLimiter[T comparable]() TypedRateLimiter[T] {
	return NewTypedMaxOfRateLimiter(
		NewTypedItemExponentialFailureRateLimiter[T](5*time.Millisecond, 1000*time.Second),
		// 10 qps, 100 bucket size.  This is only for retry speed and its only the overall factor (not per item)
		&TypedBucketRateLimiter[T]{Limiter: rate.NewLimiter(rate.Limit(10), 100)},
	)
}
```

第二行是另一道限制，针对所有名字加在一起，攒着 100 次的余量，用完以后每秒只放行 10 次。两道限制取等得更久的那个。

摘掉标签以后，来了一个新事件，它马上就重新做了，没有等完剩下的时间。因为 `Add` 是直接排队，只有失败重试才走限速这条路。做成了，要调用 `Forget`，把这个名字的失败次数清掉，下次再失败，又从 5 毫秒算起。

这件事在值班的时候很有用。一个对象卡住很久，你把根本的问题修好了，它却迟迟没有动静，多半是正等在一次很长的退避里。随便给它改一个标签，就能把它叫醒。

## 断了很久，少掉的那个谁来发现

接下来是最难的一关。上一课说，断得太久，序号接不上，只能重新 List。可是 List 只会告诉你现在有谁，不会告诉你少了谁。

来造一次。先把 notes 缩到 2 份，再建一个叫 temp 的 Deployment。然后让 `ear` 去连第二个 API Server，也就是 6444 端口的那个。`-v 4` 会让 client-go 自己也多说几句，`sed` 去掉了每行都一样的两段：

```console
[lab]$ kubectl scale deploy/notes --replicas=2
deployment.apps/notes scaled
[lab]$ kubectl create deploy temp --image=temp:v1
deployment.apps/temp created
[lab]$ ./ear -server https://192.0.2.14:6444 -v 4 > gap.log 2>&1 &
[lab]$ grep -v feature gap.log | sed 's/ reflector="[^"]*"//; s/ type="[^"]*"//'
I1226 02:28:58.181533   55531 reflector.go:358] "Starting reflector" resyncPeriod="0s"
I1226 02:28:58.181571   55531 reflector.go:404] "Listing and watching"
I1226 02:28:58.190597   55531 reflector.go:436] "Caches populated"
02:28:58.191 新增 demo/notes 序号 470
02:28:58.191 新增 demo/temp 序号 481
02:28:58.281 缓存已装满，开始处理
02:28:58.281   处理 demo/notes：序号 470，要 2 份，就绪 2 份
02:28:59.282   处理 demo/temp：序号 481，要 1 份，就绪 0 份
```

上面三行是 Reflector 打的日志，开始 List 和 Watch，把缓存装满。启动的时候，每个对象都当作新增通知一次。我的程序不需要区分哪些是本来就有的，照样一个个地看过去就行。

现在停掉它连着的那个 API Server。趁它听不见，删掉 temp，把 notes 扩到 3 份，再把 API Server 启动回来：

```console
[lab]$ cp-lab stop apiserver-2
[lab]$ kubectl delete deploy temp
deployment.apps "temp" deleted from demo namespace
[lab]$ kubectl scale deploy/notes --replicas=3
deployment.apps/notes scaled
[lab]$ cp-lab start apiserver-2
[lab]$ sed -n '/Watch close/,$p' gap.log | sed 's/ reflector="[^"]*"//; s/ type="[^"]*"//' | cut -c 1-180
I1226 02:30:03.227316   55531 reflector.go:981] "Watch close" totalItems=1
I1226 02:30:03.227685   55531 reflector.go:530] "Watch failed - backing off" err="Get \"https://192.0.2.14:6444/apis/apps/v1/namespaces/demo/deployments?allowWatchBookmarks=true&re
I1226 02:30:04.687620   55531 reflector.go:530] "Watch failed - backing off" err="Get \"https://192.0.2.14:6444/apis/apps/v1/namespaces/demo/deployments?allowWatchBookmarks=true&re
I1226 02:30:07.303139   55531 reflector.go:530] "Watch failed - backing off" err="Get \"https://192.0.2.14:6444/apis/apps/v1/namespaces/demo/deployments?allowWatchBookmarks=true&re
I1226 02:30:13.117472   55531 reflector.go:555] "Watch closed" err="too old resource version: 494 (617)"
I1226 02:30:19.992989   55531 reflector.go:404] "Listing and watching"
I1226 02:30:19.995257   55531 reflector.go:436] "Caches populated"
02:30:19.995 删除 demo/temp，听的时候错过了，手里只有 cache.DeletedFinalStateUnknown
02:30:19.995 更新 demo/notes 序号 611
02:30:19.995   处理 demo/temp：缓存里没有了
02:30:19.995   处理 demo/notes：序号 611，要 3 份，就绪 3 份
```

一行行地看。先是连不上，隔一会儿再试，间隔也在拉长。后来连上了，它报上手里的序号 494，回答是 `too old resource version`，这就是上一课的 410。新启动的 API Server 内存里没有那么早的历史。

于是重新 List。拿到的列表里只有 notes，而自己的缓存里还有一个 temp。

列表里没有、缓存里却有的，就是断线期间被删掉的。Informer 自己补出一个删除事件来通知我。

不过它没有听到过那次删除，不知道 temp 被删之前最后是什么样，手里只有缓存里的旧样子。所以交给我的不是一个 Deployment，而是一个专门的类型，名字叫 `DeletedFinalStateUnknown`，意思是删除了，但最后的状态不清楚。写控制器的人常常忘了这种情况，一碰上就崩溃。

notes 也一样，中间从 2 份改到 3 份，它一次都没听到，但最后看到的是要 3 份、就绪 3 份，一点没耽误。

## 看差距，不看经过

把前面几件事放在一起，会发现它们有一个共同的道理。

十次修改并成两次，中间八次什么样，控制器没有看过。断线期间的变化，它也没有听到。它却始终没有做错，因为它每次做的都是同一件事：看看现在要什么、有什么，把差的补上。经过了什么，它不需要知道。

这种做法叫水平触发。与它相对的叫边沿触发，听到「加一份」就加一份，听到「减一份」就减一份。后一种只要漏掉一个，数目就永远是错的，再也没有机会纠正。

<strong>事件只用来告诉控制器该去看一眼了，看到的才算数。</strong> 所以事件可以合并、可以重复、可以迟到，甚至可以漏掉几个，结果仍然是对的。

既然这样，不等事件，定时去看一眼行不行？也可以，这叫 resync。我让它每 10 秒来一次：

```console
[lab]$ ./ear -resync 10s > resync.log 2>&1 &
[lab]$ cat resync.log
02:30:58.511 新增 demo/notes 序号 611
02:30:58.600 缓存已装满，开始处理
02:30:58.600   处理 demo/notes：序号 611，要 3 份，就绪 3 份
02:31:08.512 更新 demo/notes 序号 611
02:31:08.512   处理 demo/notes：序号 611，要 3 份，就绪 3 份
02:31:18.513 更新 demo/notes 序号 611
02:31:18.513   处理 demo/notes：序号 611，要 3 份，就绪 3 份
```

没有人动过 notes，每隔 10 秒还是来了一个更新，序号也没有变，一直是 611。

很多人以为 resync 是去 API Server 重新 List 一遍，不是的。它只是把自己缓存里的对象重放一遍，不产生任何请求。要是缓存本身漏了什么，resync 也补不回来。它防的是另一种情况，控制器自己有毛病，某次该做的没做，那就过一会儿再看一眼。

## 缓存会慢半拍

用缓存省了很多，也有代价。缓存里的东西，要等 Watch 把变化送过来才更新，所以总会比 API Server 上的晚一点。

晚多少？我另写了一个小程序 `lag`。它给 notes 改一次标签，写成功以后，马上去看自己的缓存，看到的序号是不是刚写进去的那个。这样连做 200 次：

```console
[lab]$ ./lag
改了 200 次，有 51 次马上去看缓存，看到的还是旧的，最久的一次等了 1.4 毫秒
```

大约四分之一的时候，看到的是旧的，最久也不过一两毫秒。这是一台很闲的机器，忙起来会更久。

一两毫秒够不够出事？自己刚写进去的东西，回头就看不到，这很容易出事。要是照着旧样子去改，写入的时候会被 409 挡回来，这在第五部分已经见过，重新看一遍再做就行。

更麻烦的是新建。控制器刚建好一个 Pod，回头一看，缓存里还没有，以为没建，就又建了一个。这一次可没有 409 来拦，两个 Pod 名字不同，都会成功。

怎么防，留到下一课。

## 新版换掉了里面的队列

你要是看过讲 client-go 的老文章，会读到一个叫 DeltaFIFO 的部件，就是前面表里的那个内部队列。从 client-go v0.33 起，对应 Kubernetes 1.33，默认换成了新的实现，叫 RealFIFO。

差别可以直接看到。程序 `fifo` 把同样的四次变化分别放进两种队列，再取出来：

```console
[lab]$ ./fifo
旧的 DeltaFIFO
  第 1 次取出：Added a 序号 101  Updated a 序号 103  
  第 2 次取出：Added b 序号 102  Updated b 序号 104  
新的 RealFIFO
  第 1 次取出：Added a 序号 101  
  第 2 次取出：Added b 序号 102  
  第 3 次取出：Updated a 序号 103  
  第 4 次取出：Updated b 序号 104  
```

旧的按对象分堆，a 的两次变化放在一起，所以取出来的是 a、a、b、b，和真正发生的次序不同。新的老老实实，先来的先出。

对只看名字的控制器来说，两种都一样，反正最后看的是缓存。但如果一个程序同时盯着好几个对象，还要讲究谁先谁后，旧的次序就会误导它。

另外，启动时的那次 List，以后也可能并进 Watch 里，先把现有的对象当作事件一个个送来，再接着送新的，免得 API Server 一次准备一大份列表。API Server 在 1.34 里已经支持，client-go 这一侧默认还没有打开。

## 总结

一个不到一百行的小程序，已经够我们看清控制器怎样听。Reflector 负责 List 和 Watch，断了会接，接不上会重新来，还能对比出少了谁。变化先进缓存，再来通知，而通知的内容只剩一个名字。名字进了工作队列，重复的并成一个，同一个名字同时只有一个人在做，失败了越等越久。

做这一切都是为了一件事，让后面做事的人可以只看现在，不管经过。

耳朵有了，手还没有。我的小程序看到差了一份，只是打印出来，并没有去补。真要补，马上就会撞上刚才留下的那个问题：缓存慢了半拍，看不到自己刚建的 Pod，会不会越补越多？下一课，我们来看 ReplicaSet 的控制器是怎样动手的。

## 换个地方想一想

有人写了一个控制器，每收到一个 Pod 新增事件，就给计数器加一，收到删除就减一，用它来判断副本够不够。平时很准，某次 API Server 重启之后，数目就一直偏大。最好的改法是什么？

1. 把 resync 设成 10 秒，让漏掉的事件补发回来
2. 收到事件只当作提醒，每次都从缓存里数一遍现在有几个
3. 在重连的时候把计数器清零

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

按事件加减，漏掉一个删除，就一直多算一个，这就是边沿触发的毛病。每次重新数，漏了多少、重复多少都不要紧。resync 重放的是缓存里现有的对象，会以更新的形式到来，不会补发当时的删除；清零以后，那些原本就在的 Pod 又没有算进去。

</details>

## 来源

2026-12-26 实测。Kubernetes v1.34.10，独立控制面，两个 API Server，节点和 Pod 由 kwok 模拟。小程序用 client-go v0.34.3 编译，源码在实测记录的 src/informer 目录。全部命令取自连续的两段会话，次序与课文相同。源码引自 Kubernetes v1.34.10。

- [client-go 官方示例 workqueue](<https://github.com/kubernetes/client-go/tree/v0.34.3/examples/workqueue>)：Informer 与工作队列的标准写法
- [Kubernetes v1.34.10 client-go controller.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/client-go/tools/cache/controller.go#L554-L586>)：先更新缓存，再调用处理函数
- [Kubernetes v1.34.10 workqueue/queue.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/client-go/util/workqueue/queue.go#L189-L293>)：工作队列的去重与重新排队
- [Kubernetes v1.34.10 default\_rate\_limiters.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/client-go/util/workqueue/default_rate_limiters.go#L50-L135>)：重试间隔的算法与上限
- [Kubernetes v1.34.10 the\_real\_fifo.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/client-go/tools/cache/the_real_fifo.go#L28-L33>)：新队列的次序，以及重新 List 时补出删除
- [client-go v0.33.0 known\_features.go](<https://github.com/kubernetes/client-go/blob/v0.33.0/features/known_features.go#L51-L83>)：新队列从哪个版本起默认使用，流式 List 的默认值
- [Kubernetes API Concepts](<https://v1-34.docs.kubernetes.io/docs/reference/using-api/api-concepts/#streaming-lists>)：把 List 并进 Watch 的做法

## 相关的值班

- [多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)

上一篇：[Watch：怎样不漏掉任何一次变化](etcd-watch.md) · 下一篇：[控制循环：看一眼，补一点，再看一眼](controllers.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
