# Watch：怎样不漏掉任何一次变化

<a id="etcd-与-watch"></a>
<a id="步骤-1读对象的-resourceversion"></a>
<a id="步骤-2用过旧的-resourceversion-发起-watch"></a>
<a id="步骤-3从当前版本-watch-并观察事件"></a>
<a id="步骤-4只读核对压缩与配额状态"></a>
<a id="步骤-5分清法定多数与备份恢复的边界"></a>
<a id="listwatchwatch-缓存与-410-的完整时序"></a>
<a id="etcd-压缩配额法定多数与恢复边界"></a>

第八部分 控制面与节点深潜

几千个 kubelet 都想第一时间知道有没有派给自己的 Pod。每秒来问一遍，谁也受不了；改成有变化就通知，断线时漏掉的那几个又怎么补？这一课用 curl 直接去听 API Server 的通知，断开它，再接上，看它凭什么敢说一个都没漏，又在什么时候只能承认自己忘了。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/etcd-watch) · 约 21 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课留了一个问题。Pod 被派到某台节点上，那台节点的 kubelet 是怎么知道的？

它不能等人来通知，因为第五部分说过，各个组件之间不直接通话，都只和 API Server 打交道。那就只能是它自己去 API Server 那里打听。问题在于，怎么打听才既及时，又不把对方累垮，还一次都不漏。

## 每秒问一遍，要付多少

最直接的办法是过一会儿就去问一遍，现在有哪些 Pod？这叫轮询。先算算它的开销。我把 notes 扩到 300 份，看问一次要传多少字节：

```console
[lab]$ kubectl get deploy notes
NAME    READY     UP-TO-DATE   AVAILABLE   AGE
notes   300/300   300          300         29s
[lab]$ kubectl proxy --port=8001 > /dev/null &
[lab]$ curl -s 'localhost:8001/api/v1/namespaces/demo/pods' | wc -c
2412062
```

中间那条命令在 lab 上开了一个代理，监听 8001 端口，它拿着我那份 kubeconfig 里的管理员证书去和 API Server 说话。这样后面就可以直接用 curl，省去了认证。

300 个 Pod，2.4 MB。五千个 Pod 就是几十 MB，几千个 kubelet 每秒都来要一遍，网卡和 CPU 先受不了。就算每个 kubelet 只要自己节点上的，API Server 也得为每个人、每一秒去挑一遍。

而且绝大部分是白做的。这一秒和上一秒相比，多半什么都没有变。

隔得久一点再问呢？隔 30 秒，压力小了，可是 Pod 派下来，平均要多等 15 秒才有人动手。快和省，轮询只能选一样。

换一个思路，有变化的时候再告诉我，没有就别说话。我先开始听，然后给其中一个 Pod 加了一个标签：

```console
[lab]$ curl -sN -m 5 'localhost:8001/api/v1/namespaces/demo/pods?watch=1&resourceVersion=1586' > one.txt &
[lab]$ kubectl label pod/notes-6d66f5b587-299bz x=1
pod/notes-6d66f5b587-299bz labeled
[lab]$ jq -r .type one.txt; wc -c < one.txt
MODIFIED
4229
```

地址后面的 `watch=1` 表示要听，1586 是我刚才那一刻的序号，表示从那里听起，这个数字后面会细讲。`-N` 让 curl 收到一点就给出一点，不要攒着，`-m 5` 是听五秒就停，听到的都存在 `one.txt` 里。这一回只传了 4 KB，就是那一个 Pod 现在的样子，而且是立刻送到的。这种做法叫 Watch。

听上去很好，但它带来了轮询没有的麻烦。轮询哪怕漏问一次，下一次照样能看到全部。通知要是漏掉一个，就永远漏掉了。

网络总会断，程序总会重启，所以真正难的是最后这一条：怎样保证不漏。

## etcd 能从过去的某一刻讲起

先看最底下的 etcd。上一课说，它把每次修改都留着，并且排好了序号，所以能回答「从某个序号以后都发生了什么」。现在就来问一次。我在 lab 那三台 etcd 上，把同一个键改三遍，然后才开始听：

```console
[lab]$ for c in blue red green; do cp-lab etcdctl put color $c; done; cp-lab etcdctl get color -w json | jq -c ".kvs[0] | {create_revision, mod_revision}"
OK
OK
OK
{"create_revision":1594,"mod_revision":1596}
[lab]$ timeout 2 cp-lab etcdctl watch color --rev=1594
PUT
color
blue
PUT
color
red
PUT
color
green
```

`timeout 2` 是听两秒就停。请注意，开始听的时候，三次修改都已经过去了，可是我说了从 1594 讲起，它就把三次按次序补给了我，一次不少。

<strong>所以不漏的办法，是听的人自己记住听到了哪个序号，断了以后，就从这个序号接着听。</strong>

通知的一方不需要记住有谁在听、谁听到了哪里，它只要留着历史就行。

不过上一课也说了，历史会被压缩。这时最新的序号是 1602，我把它以前的历史都清掉，再问同一句话：

```console
[lab]$ cp-lab etcdctl compact 1602
compacted revision 1602
[lab]$ timeout 2 cp-lab etcdctl watch color --rev=1594
watch was canceled (etcdserver: mvcc: required revision has been compacted)
Error: watch is canceled by the server
```

这正是上一课见过的那个错误，需要的版本已经被压缩掉了。这个情形后面还会遇到，先记着。

## 几百个人听，etcd 只讲一遍

既然 etcd 有这个本事，让几千个 kubelet 都直接去听它行不行？

不行。前几课的三道门都在 API Server 上，谁也不能绕过去。那么 API Server 替每个人都去 etcd 开一份监听呢？几千个人听同样的东西，etcd 就要把同一件事讲几千遍，它本来就是整个集群里最怕累的那个。

API Server 的做法是，每一种资源，自己只向 etcd 听一份，听到的都放在内存里，再由它分发给所有想听的人。放在内存里的这一份叫 watch cache。

来验证一下。这套环境里的 API Server 其实有两台，分别在 6443 和 6444 端口上，前面开的代理连着 6443 那一台；三台 etcd 又各自在 2381、2481、2581 上公布自己的运行指标。

`count.sh` 是我写的，数两个数字，一个是三台 etcd 上总共有多少个监听，另一个是两个 API Server 上有多少人正在听 Pod：

```console
[lab]$ cat count.sh; bash count.sh
# etcd 上的 watch 总数，和两个 API Server 上正在进行的 Pod watch 数
for p in 2381 2481 2581; do curl -s 127.0.0.1:$p/metrics; done | awk '/^etcd_debugging_mvcc_watcher_total/{s+=$2} END{print "etcd watchers:", s}'
for p in 6443 6444; do kubectl --server=https://192.0.2.14:$p get --raw /metrics; done | awk '/^apiserver_longrunning_requests.*resource="pods".*verb="WATCH"/{s+=$2} END{print "apiserver pod watches:", s}'
etcd watchers: 112
apiserver pod watches: 6
[lab]$ for i in $(seq 200); do curl -sN -m 20 'localhost:8001/api/v1/namespaces/demo/pods?watch=1&resourceVersion=1603' > /dev/null & done
[lab]$ bash count.sh
etcd watchers: 112
apiserver pod watches: 206
```

原来已经有 6 个在听 Pod，它们是调度器、控制器这些组件。我又开了 200 个，都从当时的序号 1603 听起，API Server 这边从 6 变成 206，而 etcd 那边始终是 112，一个都没有多。那 112 个是两个 API Server 为各种资源开的。

分发的时候也很省。一个 Pod 变了，要送给 200 个人，内容完全一样，所以只需要打包成 JSON 一次，后面的人直接用现成的。

要是其中一个人收得特别慢呢？总不能让其他人陪着它等。API Server 会给它很短的一点时间，还是送不进去，就直接断开它的连接。

这听起来有点无情，但是没有关系，因为断开的人可以从自己记下的序号接着听。能放心地断开，正是因为有办法补上。

## 用 curl 听一次扩容

现在到 API Server 这一层，完整地走一遍。听之前先要知道现在是什么样，所以第一步是把 Deployment 列出来。我先把份数改回 3，免得输出太长：

```console
[lab]$ curl -s 'localhost:8001/apis/apps/v1/namespaces/demo/deployments' | jq -c '{resourceVersion: .metadata.resourceVersion, items: [.items[] | {name: .metadata.name, resourceVersion: .metadata.resourceVersion, replicas: .spec.replicas}]}'
{"resourceVersion":"2577","items":[{"name":"notes","resourceVersion":"2561","replicas":3}]}
```

这里有两个 `resourceVersion`，含义不同。里面那个 2561，是 notes 这个对象最后一次被改的序号。外面那个 2577 属于整份列表，意思是这份列表是序号 2577 那一刻的样子。

它们都来自 etcd 的那个全局序号，前面第五部分用它防止两个人互相覆盖，现在它有了第二个用处：标记读到了哪里。

接下来就从 2577 开始听。返回的每个事件都是一个完整的对象，很长，我用 `short.sh` 挑出几样，然后给 notes 扩容到 4 份：

```console
[lab]$ cat short.sh
# 每个事件只留：类型、名字、resourceVersion、要几份、就绪几份
jq --unbuffered -c '[.type, (.object | .metadata.name, .metadata.resourceVersion, .spec.replicas, .status.readyReplicas)]'
[lab]$ curl -sN -m 18 'localhost:8001/apis/apps/v1/namespaces/demo/deployments?watch=1&resourceVersion=2577' | bash short.sh > events.txt &
[lab]$ kubectl scale deploy/notes --replicas=4
deployment.apps/notes scaled
[lab]$ cat events.txt
["MODIFIED","notes","2579",4,3]
["MODIFIED","notes","2582",4,3]
["MODIFIED","notes","2586",4,3]
["MODIFIED","notes","2590",4,3]
["MODIFIED","notes","2592",4,4]
```

一次扩容，来了五个事件。第一个是我改的，要 4 份，就绪 3 份。后面四个是控制器在写状态，一直到最后，要 4 份，就绪 4 份。序号不连续，因为中间那些号给了别的对象，比如新建的 Pod。

从列出到开始听，中间哪怕隔了几秒，也不会漏。在 API Server 这里，`resourceVersion=2577` 的意思是 2577 之后，不像前面 etcd 的 `--rev`，写明的那一个也包括在内。列表是 2577 那一刻的样子，监听从它之后讲起，两段正好接上。

<strong>先 List，得到当时的全部和一个序号；再从这个序号开始 Watch。</strong> Kubernetes 里每一个组件，都是这样开始工作的。

这条连接在 HTTP 上长什么样呢？我把份数又缩回 3，等到 `-m 18` 规定的 18 秒过去，刚才那条连接就断了，它收到的最后一个事件，序号是 2617。从这个序号再开一条，只看回答的头部：

```console
[lab]$ curl -sN -m 1 -i 'localhost:8001/apis/apps/v1/namespaces/demo/deployments?watch=1&resourceVersion=2617' | head -9 | cut -c1-230
HTTP/1.1 200 OK
Audit-Id: 8057cebb-2cfa-4d7e-a431-1f46d2bf9e8e
Cache-Control: no-cache, private
Content-Type: application/json
Date: Fri, 25 Dec 2026 17:58:17 GMT
X-Kubernetes-Pf-Flowschema-Uid: 80b77ead-2774-49b7-9a80-0ebe15ec4fbc
X-Kubernetes-Pf-Prioritylevel-Uid: 996911c0-348c-4a08-af73-65ca53357ca6
Transfer-Encoding: chunked
```

就是一个普通的 GET 请求，只是回答迟迟不结束。`Date` 是格林尼治时间，比北京时间晚 8 小时。`chunked` 的意思是，总长度我先不说，写一块算一块。每发生一件事，API Server 就往里写一行 JSON。

它也不会一直开着。如果听的人没有说自己要听多久，到了三十分钟到一小时之间的某个时刻，API Server 会主动把它结束掉，让大家重新连一次，免得连接总是集中在某一台上。所以对 Watch 来说，断开是每天都会发生很多次的平常事。

那断开的时候漏掉了怎么办？现在就没有人在听，手里最后的序号是 2617。趁这个时候，我改三次标签，然后从 2617 接上：

```console
[lab]$ kubectl label deploy notes team=a; kubectl label deploy notes team=b --overwrite; kubectl label deploy notes team-
deployment.apps/notes labeled
deployment.apps/notes labeled
deployment.apps/notes unlabeled
[lab]$ curl -sN -m 3 'localhost:8001/apis/apps/v1/namespaces/demo/deployments?watch=1&resourceVersion=2617' | bash short.sh
["MODIFIED","notes","2635",3,3]
["MODIFIED","notes","2636",3,3]
["MODIFIED","notes","2637",3,3]
```

三次修改，三个事件，一个没漏，次序也没乱。

而且续上的时候，不必连到原来那台 API Server。序号是 etcd 给的，每一台 API Server 用的都是同一套，换一台照样认得。一台 API Server 坏了，连在它上面的人转到另一台，报上手里的序号就能继续。

使用序号的时候有一条规矩，拿到什么就原样交回去，不要自己去加一减一。它的含义由服务器来解释，你只管保存。

先猜一下：一个程序正在 Watch 所有的 Pod，连接断了两秒。这两秒里，有一个 Pod 被创建，又被删除了。它从断开前的序号接着听，会看到什么？

1. 什么都看不到，因为这个 Pod 现在已经不存在了
2. 先看到 ADDED，再看到 DELETED，和没有断开过一样
3. 只看到 DELETED

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

接着听的时候，补发的是中间发生过的每一件事，不是现在的样子，所以创建和删除都会补给它。如果改成重新 List，就只能看到现在有哪些，这个 Pod 来过又走了，完全不会知道。这个差别马上就会变得重要。

</details>

## 它忘了，回答 410

API Server 的内存当然不能把历史永远留着。它为每种资源留最近的一批事件，起初最多 100 个，变化频繁的话会自动加大，满了就丢掉最早的。

要是断开太久，手里的序号比它留着的还早，就接不上了。代码里是这样写的：

`staging/src/k8s.io/apiserver/pkg/storage/cacher/watch_cache.go:915-917`（Kubernetes v1.34.10）

```go
	if resourceVersion < oldest-1 {
		return nil, errors.NewResourceExpired(fmt.Sprintf("too old resource version: %d (%d)", resourceVersion, oldest-1))
	}
```

`oldest` 是它最早能给出的那个事件。为什么要减一？因为你报的序号意思是「这之后」，手里是 `oldest-1`，正好从 `oldest` 接上。比它还小，中间就可能缺了几个，它不敢说没有漏。

亲眼看一次。刚才听到的最后一个序号是 2637，连接已经断开。我把 notes 的标签 `n` 从 1 改到 5，再查出 etcd 最新的序号，把它以前的历史全部压缩掉，然后从 2637 接着听：

```console
[lab]$ for i in 1 2 3 4 5; do kubectl label deploy notes n=$i --overwrite; done
deployment.apps/notes labeled
deployment.apps/notes labeled
deployment.apps/notes labeled
deployment.apps/notes labeled
deployment.apps/notes labeled
[lab]$ cp-lab etcdctl compact $(cp-lab etcdctl endpoint status -w json | jq ".[0].Status.header.revision")
compacted revision 2646
[lab]$ curl -sN -m 2 'localhost:8001/apis/apps/v1/namespaces/demo/deployments?watch=1&resourceVersion=2637' | jq -c '[.type, .object.metadata.resourceVersion, .object.metadata.labels.n]'
["MODIFIED","2642","1"]
["MODIFIED","2643","2"]
["MODIFIED","2644","3"]
["MODIFIED","2645","4"]
["MODIFIED","2646","5"]
```

有意思，etcd 那边的历史已经没有了，五个事件还是都补上了。因为补发靠的是 API Server 自己内存里的那一份，根本没有去问 etcd。

那就让它也忘掉。`kac-apiserver-1` 就是代理连着的那一台 API Server，重启它：

```console
[lab]$ systemctl restart kac-apiserver-1       # 重启后，它的内存缓存从头攒起
[lab]$ curl -sN -m 2 'localhost:8001/apis/apps/v1/namespaces/demo/deployments?watch=1&resourceVersion=2637'
{"type":"ERROR","object":{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Failure","message":"too old resource version: 2637 (2720)","reason":"Expired","code":410}}
```

内容是一个 ERROR 事件，代码 410，Gone，原因 Expired。你要听 2637 之后的，而我最早只能从 2720 之后讲起。

这时候怎么办？再试多少次都一样，忘了就是忘了。只有一个办法，从头再来，重新 List 一遍，拿到新的序号，再从那里开始听。

重新 List 能让你知道现在是什么样，但中间经过了什么，不得而知。尤其是被删掉的对象，它们不会出现在新的列表里，也不会有谁来通知你。你得自己拿新旧两份对比，少了谁，谁就是被删了。

这件事一个人做，不要紧。要是 API Server 重启，几千个人同时接不上，又同时来要全部的 Pod 呢？一份几 MB，乘以几千，刚刚启动的 API Server 可能又被压垮，大家再一次断开，再一次重来。

认证那一课提到的限流，就是为了挡住这种场面。即使如此，最好还是让大家尽量不要走到 410 这一步。

## 没有消息，也报一声进度

什么样的人最容易遇到 410 呢？一般会猜是断得最久的。其实还有一种，是听得最安静的。

想想 node-1 上的 kubelet，它只听自己节点上的 Pod。这台节点很平静，半天没有变化，它手里的序号就一直停在半天以前。

可是集群里别的 Pod 一直在变，API Server 内存里的那批事件换了一轮又一轮。这时候网络闪断一下，它报上半天前的序号，得到的是 410。它什么都没有错过，却被要求从头再来。

解决的办法是，就算没有它关心的变化，也隔一阵子告诉它一声，你已经看到这里了。这种事件叫 bookmark，书签，听的时候说一声要，就会有。我重新 List 拿到序号 2767，从那里听两分多钟，每收到一行就在前面标上时间。最后再问一次 notes 自己的序号：

```console
[lab]$ date +%T; curl -sN -m 130 'localhost:8001/apis/apps/v1/namespaces/demo/deployments?watch=1&resourceVersion=2767&allowWatchBookmarks=true' | while read -r l; do echo "$(date +%T) $l"; done
01:59:52
02:00:52 {"type":"BOOKMARK","object":{"kind":"Deployment","apiVersion":"apps/v1","metadata":{"resourceVersion":"2850"},"spec":{"replicas":0,"selector":null,"template":{"metadata":{},"spec":{"containers":null}},"strategy":{}},"status":{}}}
02:01:52 {"type":"BOOKMARK","object":{"kind":"Deployment","apiVersion":"apps/v1","metadata":{"resourceVersion":"2873"},"spec":{"replicas":0,"selector":null,"template":{"metadata":{},"spec":{"containers":null}},"strategy":{}},"status":{}}}
[lab]$ curl -s 'localhost:8001/apis/apps/v1/namespaces/demo/deployments' | jq -r '.items[0].metadata.resourceVersion'
2646
```

整整一分钟来一次。里面的对象是空的，唯一有用的是 `resourceVersion`，第一次是 2850，第二次是 2873。

而 notes 自己的序号还停在 2646，这两分钟里它没有变过，所以一个普通事件都没有来。没有书签，我手里的序号就一直是开始听时的 2767；有了书签，我可以放心地记下 2873，下次从那里接着听。

在图里试一试。先不要书签，把别处的 Pod 改上七次，断开再连上；然后打开书签，重做一遍：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/etcd-watch)

## 列表太长，分几次拿

最后回到 List。它是一切的起点，也是最贵的一步，所以还有几个细节值得知道。

第一个，几千个对象不必一次拿完，可以分页，每次只要 100 个。我把 notes 又扩到 300 份来试：

```console
[lab]$ curl -s 'localhost:8001/api/v1/namespaces/demo/pods?limit=100' | jq -c '{n: (.items|length), resourceVersion: .metadata.resourceVersion, remaining: .metadata.remainingItemCount, continue: .metadata.continue}' | tee page1
{"n":100,"resourceVersion":"4239","remaining":200,"continue":"eyJ2IjoibWV0YS5rOHMuaW8vdjEiLCJydiI6NDIzOSwic3RhcnQiOiIvbm90ZXMtNmQ2NmY1YjU4Ny1ibTRqaFx1MDAwMCJ9"}
[lab]$ jq -r .continue page1 | tr '_-' '/+' | base64 -d 2>/dev/null; echo
{"v":"meta.k8s.io/v1","rv":4239,"start":"/notes-6d66f5b587-bm4jh\u0000"}
[lab]$ kubectl delete $(kubectl get pods -o name | tail -1)
pod "notes-6d66f5b587-zq6nr" deleted from demo namespace
[lab]$ curl -s "localhost:8001/api/v1/namespaces/demo/pods?limit=100&continue=$(jq -r .continue page1)" | jq -c '{n: (.items|length), resourceVersion: .metadata.resourceVersion, remaining: .metadata.remainingItemCount}'
{"n":100,"resourceVersion":"4239","remaining":100}
```

第一页拿到 100 个，还剩 200 个，并且附上一个 `continue`，下次带着它来拿下一页。

解开看看，里面写着两件事，下一页从哪个名字开始，以及序号 4239。拿第二页之前，我特意删掉了一个 Pod，第二页的序号仍然是 4239，剩下的数目也对得上，不受刚才的删除影响。

所以分几次拿到的，拼起来仍是同一个时刻的样子。这又是多版本的功劳。当然，要是翻页翻得太慢，超过了 5 分钟，那个时刻的历史被压缩了，得到的也是 410。

第二个，List 的时候可以说明要多新的：

| resourceVersion 怎么写 | 你会得到 |
| --- | --- |
| 不写 | 最新的，不早于你发出请求的那一刻 |
| 写 0 | API Server 内存里现成的，最省力，但有可能旧一点 |
| 写某个序号 | 不早于那个序号的 |

不写的那一种，从前每次都要到 etcd 去读。从 1.31 起，API Server 默认换了一个省力的办法，先问一声 etcd 现在的序号是多少，等自己的内存追到这个序号，再从内存里回答。

是不是有点眼熟？Raft 那一课里，跟随者回答读请求，也是先去问提交到了哪里，等自己追上了再答。同一个办法，在上面一层又用了一次。

写 0 的那一种，适合只想大致了解情况的程序。它有一个容易忽略的后果：两个 API Server 的内存进度不会完全一样，从这一台换到另一台，有可能读到比刚才更旧的样子。

## 总结

Watch 能做到不漏，靠的是听的人自己记着序号。先 List 得到全部和一个序号，再从这个序号开始听；断开了，就从手里最后的序号接上，中间的一次不少。API Server 替大家向 etcd 只听一份，放在内存里分发。历史太久会被忘掉，这时回答 410，只能重新 List；书签让安静的听众也能跟上进度，少走这条回头路。

到这里，API Server 这一侧的事情就讲完了。请求怎样进来，怎样存下，存下以后又怎样通知出去，你都亲眼看过了。

可是听的那一侧，活也不少。要保存序号，要断线重连，要处理 410，重新 List 以后还要自己对比出少了谁。控制器、调度器、kubelet 每一个都要这样听，难道每一个都自己写一遍？还有，五个事件接连到来，真的要做五次吗？下一课，我们来看它们共用的那双耳朵，Informer。

## 换个地方想一想

一个自己写的程序，每隔一分钟就把全集群的 Pod 完整 List 一遍，在小集群里一直没有问题。现在要把它作为 DaemonSet 放到 1000 台节点上，最该先改什么？

1. 把间隔从一分钟改成五分钟
2. 改成先 List 一次再 Watch，并且只要自己节点上的 Pod
3. 给 API Server 多加几台，把压力分开

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

每台节点每分钟要一次全部 Pod，总量随节点数和 Pod 数一起往上涨，两者相乘。改成 Watch 以后，平时只传有变化的那几个，再加上只听自己节点的，每台节点收到的就很少了。拉长间隔和加机器只是推迟出事的时间。

</details>

## 来源

2026-12-26 实测。Kubernetes v1.34.10 与 etcd v3.6.5，独立控制面，节点和 Pod 由 kwok 模拟，两个 API Server。全部命令取自一段会话，次序与课文相同。源码引自 Kubernetes v1.34.10。

- [Kubernetes API Concepts](<https://v1-34.docs.kubernetes.io/docs/reference/using-api/api-concepts/>)：List 与 Watch、410、bookmark、分页、resourceVersion 的含义
- [etcd API](<https://etcd.io/docs/v3.6/learning/api/>)：etcd 的 Watch 与历史补发
- [API Priority and Fairness](<https://v1-34.docs.kubernetes.io/docs/concepts/cluster-administration/flow-control/>)：限流怎样对待 List 与 Watch
- [Kubernetes v1.34.10 cacher/watch\_cache.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiserver/pkg/storage/cacher/watch_cache.go#L875-L930>)：从哪个事件续起，以及 410 的来处
- [Kubernetes v1.34.10 cacher/cacher.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiserver/pkg/storage/cacher/cacher.go#L932-L1000>)：分发事件、只打包一次、断开过慢的监听者
- [Kubernetes v1.34.10 handlers/get.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiserver/pkg/endpoints/handlers/get.go#L259-L261>)：监听连接的随机时长
- [Feature Gates](<https://v1-34.docs.kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/>)：ConsistentListFromCache 从哪个版本起默认开启

## 相关的值班

- [多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)

上一篇：[etcd 怎样存下每一次修改](etcd-storage.md) · 下一篇：[Informer：控制器的耳朵](informer.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
