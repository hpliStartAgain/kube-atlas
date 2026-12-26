# DNS：名字怎样变成地址

<a id="dns-请求路径"></a>
<a id="步骤-1读-pod-的-resolvconf"></a>
<a id="步骤-2对照短名与绝对名的查询"></a>
<a id="步骤-3读-coredns-配置与缓存参数"></a>
<a id="步骤-4确认是否有-nodelocal-dns"></a>
<a id="步骤-5区分解析延迟与连接延迟"></a>
<a id="resolvconf-的生成与-ndots-的时序代价"></a>
<a id="coredns-的控制循环与请求跟踪"></a>

第六部分 让应用互相找得到

程序只认 IP 地址，可我们在集群里只写一个短名字 notes 就能访问。这个名字怎么变成地址的，为什么查一次外部网站会发出 8 个问题，又为什么偶尔会恰好慢 5 秒？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/dns-path) · 约 23 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们一直在往 203.0.113.80 这样的数字地址发请求。写代码时没人会把 IP 写死在配置里，通常只写一个短名字 notes，或者一个外部域名 www.example.com。

可网卡和协议栈看不懂字母，它们只认识 IP 地址。把名字翻译成地址的这套系统叫做 DNS。

本课环境里，集群在 kube-system 命名空间跑着两份 CoreDNS v1.12.1（一份在 node-1 地址 198.51.100.50，一份在 node-3 地址 198.51.100.172），它们背后的 Service 叫 kube-dns，地址是 203.0.113.10，监听 53 端口的 UDP 和 TCP。

我们在 demo 命名空间起了一个基于 Debian（glibc 2.36）的 app Pod，还有 notes（ClusterIP 203.0.113.178）和 Headless 的 notes-all 两个 Service。

实验期间我们把 CoreDNS 的上游临时指到了 lab 上的一个小程序，由它扮演公网 DNS，把 www.example.com 固定回答成 192.0.2.80。

## 去问谁：kubelet 放进来的 resolv.conf

程序要问 DNS，总得先知道去问哪台机器。Linux 下这个地址写在 `/etc/resolv.conf` 里。我们在 app 里打开这个文件，再对照 node-1 上 kubelet 的配置：

```console
[node-1]$ kubectl exec app -- cat /etc/resolv.conf
search demo.svc.cluster.local svc.cluster.local cluster.local
nameserver 203.0.113.10
options ndots:5
[node-1]$ grep -A2 clusterDNS /var/lib/kubelet/config.yaml
clusterDNS:
- 203.0.113.10
clusterDomain: cluster.local
```

这个文件不是镜像自带的，而是 kubelet 在创建 Pod 时照着自己的 `clusterDNS` 配置写好挂进去的。

`nameserver 203.0.113.10` 正是 kube-dns 这个 Service 的 ClusterIP。发往它的包和其他 Service 一样，在节点上被换成某一份 CoreDNS Pod 的地址。

`search` 后面跟着三段备用后缀，第一段带着这个 Pod 自己的命名空间 demo。至于第三行的 `options ndots:5`，先记住它，马上就会看到它制造的麻烦。

kubelet 源码里直接把默认选项写成了 ndots:5，并按 Pod 所在命名空间拼出这三段后缀：

`pkg/kubelet/network/dns/dns.go:44, 170-172`（Kubernetes v1.34.10）

```go
	defaultDNSOptions = []string{"ndots:5"}
...
	nsSvcDomain := fmt.Sprintf("%s.svc.%s", pod.Namespace, c.ClusterDomain)
	svcDomain := fmt.Sprintf("svc.%s", c.ClusterDomain)
	clusterSearch := []string{nsSvcDomain, svcDomain, c.ClusterDomain}
```

## 查集群内短名字：一次访问发两个包

我们先看查一个短名字 notes 时，网线上到底发生了什么。

实验用两段小脚本配合：`ask.pl` 调用 glibc 标准的 `getaddrinfo` 同时请求 IPv4 和 IPv6 地址（这是大多数编程语言的默认做法）。`look.sh` 在 app 的网卡 eth0 上抓 53 端口的包。

```console
[node-1]$ ./look.sh app notes
203.0.113.178，用时 1 毫秒
共 2 个问题，2 个回答
01:56:37.418540 198.51.100.51.50634 > 203.0.113.10.53: 25038+ A? notes.demo.svc.cluster.local.
01:56:37.418603 198.51.100.51.50634 > 203.0.113.10.53: 52421+ AAAA? notes.demo.svc.cluster.local.
01:56:37.418985 203.0.113.10.53 > 198.51.100.51.50634: 52421*- 0/1/0
01:56:37.419079 203.0.113.10.53 > 198.51.100.51.50634: 25038*- 1/0/0 A 203.0.113.178
```

程序只传入了 notes，网线上发出去的名字自动变成了 `notes.demo.svc.cluster.local.`。补上第一段 search 后缀就命中了，1 毫秒拿到 203.0.113.178。

还要盯住抓包里的两个细节。第一，每次查询都不是一个包，而是两个：A 问 IPv4 地址，AAAA 问 IPv6 地址，这里没有 IPv6 地址所以返回空答案。

第二，这两个 UDP 包用同一个源端口 50634，间隔只有 63 微秒发了出去。记住这个紧挨着的发法，后面讲 5 秒延迟要用到它。

## 查外部域名：ndots:5 的四倍放大

现在换一个外部网站名字 www.example.com，同样在 app 的网卡上抓包，并顺便看一眼扮演公网 DNS 的 lab 收到了什么。

先猜一下：在默认的 `options ndots:5` 和三段 `search` 后缀下，程序在 `app` 里查一次 `www.example.com`（同时问 A 和 AAAA），`app` 的网卡上一共会发出几个 DNS 问题？

1. 2 个，因为 `www.example.com` 已经有两个点，解析库会直接按外部域名查
2. 4 个，先试一次集群内再查外部
3. 8 个，因为点数少于 5，解析库会先把三段后缀全试一遍，第四轮才按原名查，每轮两个问题

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

`ndots:5` 的规则是「名字里的点少于 5 个，就先当成短名字挨个补 search 后缀」。`www.example.com` 只有 2 个点，于是先白跑三轮后缀，第四轮才查真名，4 轮乘以每轮 A 和 AAAA 两个问题，一共 8 个包。

</details>

看实测抓包：

```console
[node-1]$ ./look.sh app www.example.com
192.0.2.80，用时 4 毫秒
共 8 个问题，8 个回答
01:56:41.045089 198.51.100.51.45526 > 203.0.113.10.53: 62723+ A? www.example.com.demo.svc.cluster.local.
01:56:41.045192 198.51.100.51.45526 > 203.0.113.10.53: 35599+ AAAA? www.example.com.demo.svc.cluster.local.
01:56:41.045912 203.0.113.10.53 > 198.51.100.51.45526: 35599 NXDomain*- 0/1/0
01:56:41.045926 203.0.113.10.53 > 198.51.100.51.45526: 62723 NXDomain*- 0/1/0
01:56:41.046377 198.51.100.51.43805 > 203.0.113.10.53: 54608+ A? www.example.com.svc.cluster.local.
01:56:41.046418 198.51.100.51.43805 > 203.0.113.10.53: 61522+ AAAA? www.example.com.svc.cluster.local.
01:56:41.046778 203.0.113.10.53 > 198.51.100.51.43805: 61522 NXDomain*- 0/1/0
01:56:41.046837 203.0.113.10.53 > 198.51.100.51.43805: 54608 NXDomain*- 0/1/0
01:56:41.046873 198.51.100.51.38561 > 203.0.113.10.53: 2801+ A? www.example.com.cluster.local.
01:56:41.046898 198.51.100.51.38561 > 203.0.113.10.53: 12019+ AAAA? www.example.com.cluster.local.
01:56:41.047187 203.0.113.10.53 > 198.51.100.51.38561: 12019 NXDomain*- 0/1/0
01:56:41.047230 203.0.113.10.53 > 198.51.100.51.38561: 2801 NXDomain*- 0/1/0
01:56:41.047264 198.51.100.51.54823 > 203.0.113.10.53: 59124+ A? www.example.com.
01:56:41.047285 198.51.100.51.54823 > 203.0.113.10.53: 60659+ AAAA? www.example.com.
01:56:41.048343 203.0.113.10.53 > 198.51.100.51.54823: 59124* 1/0/0 A 192.0.2.80
01:56:41.048354 203.0.113.10.53 > 198.51.100.51.54823: 60659* 0/0/0

[lab]$ grep example.com up.txt
01:56:41 问 www.example.com. A → 192.0.2.80
01:56:41 问 www.example.com. AAAA → 这个名字存在，但没有这种记录
```

前三轮拼出了三个不存在的名字，CoreDNS 自己就回了 NXDomain（没有这个名字），没有发往外网，所以 lab 上只收到最后 2 个问题。

有人会问，为什么默认偏偏定成 5？为了让 `_http._tcp.notes.demo.svc` 这样带 4 个点的跨命名空间名字也能自动补齐 `.cluster.local`。可代价是，绝大多数带两三个点的外部域名都要白跑三轮。

单次查询只多了两三毫秒，但绝大多数程序和 glibc 本身不缓存 DNS，高并发下每一次外部访问都把 CoreDNS 的查询量放大四倍。值班案例 api-storm 里 DNS 变慢，这是常见原因之一。

省掉前三轮有两种办法。第一种是在外部域名末尾加一个点 `www.example.com.`，明确告诉解析库这就是全名、不要补后缀。

第二种是在 Pod 的 `dnsConfig` 里把 ndots 改成 1，我们起了一个 app-ndots1 做对照。

```console
[node-1]$ ./look.sh app www.example.com.
192.0.2.80，用时 2 毫秒
共 2 个问题，2 个回答
01:56:45.193774 198.51.100.51.42838 > 203.0.113.10.53: 24111+ A? www.example.com.
01:56:45.193846 198.51.100.51.42838 > 203.0.113.10.53: 26154+ AAAA? www.example.com.
01:56:45.194789 203.0.113.10.53 > 198.51.100.51.42838: 24111* 1/0/0 A 192.0.2.80
01:56:45.194850 203.0.113.10.53 > 198.51.100.51.42838: 26154* 0/0/0

[node-1]$ kubectl exec app-ndots1 -- cat /etc/resolv.conf
search demo.svc.cluster.local svc.cluster.local cluster.local
nameserver 203.0.113.10
options ndots:1
[node-1]$ ./look.sh app-ndots1 www.example.com
192.0.2.80，用时 2 毫秒
共 2 个问题，2 个回答
01:56:49.502988 198.51.100.52.51862 > 203.0.113.10.53: 62303+ A? www.example.com.
01:56:49.503069 198.51.100.52.51862 > 203.0.113.10.53: 36955+ AAAA? www.example.com.
01:56:49.503725 203.0.113.10.53 > 198.51.100.52.51862: 62303* 1/0/0 A 192.0.2.80
01:56:49.504174 203.0.113.10.53 > 198.51.100.52.51862: 36955* 0/0/0
```

两种改法都把 8 个问题减成了 2 个。注意改 ndots:1 的边界：单段短名字 notes 没有点，依然先补后缀；但跨命名空间写 notes.demo 时有一个点，会先按全名查一次失败后再补后缀。

## 同一个 Service 的几种记录与 CoreDNS 的答案来源

除了最常见的 A 记录，集群里的 DNS 还会为一个 Service 生成几种不同用途的记录。我们在 client 里逐个查询 notes 和 Headless 的 notes-all：

```console
[node-1]$ kubectl exec client -- nslookup -type=a notes.demo.svc.cluster.local | grep -vE '^(Server|Address:.*:53)|^$'
Name:	notes.demo.svc.cluster.local
Address: 203.0.113.178
[node-1]$ kubectl exec client -- nslookup -type=a notes-all.demo.svc.cluster.local | grep -vE '^(Server|Address:.*:53)|^$'
Name:	notes-all.demo.svc.cluster.local
Address: 198.51.100.173
Name:	notes-all.demo.svc.cluster.local
Address: 198.51.100.68
[node-1]$ kubectl exec client -- nslookup -type=srv _http._tcp.notes.demo.svc.cluster.local | grep -vE '^(Server|Address:.*:53)|^$'
_http._tcp.notes.demo.svc.cluster.local	service = 0 100 80 notes.demo.svc.cluster.local
[node-1]$ kubectl exec client -- nslookup -type=srv _http._tcp.notes-all.demo.svc.cluster.local | grep -vE '^(Server|Address:.*:53)|^$'
_http._tcp.notes-all.demo.svc.cluster.local	service = 0 50 8080 198-51-100-68.notes-all.demo.svc.cluster.local
_http._tcp.notes-all.demo.svc.cluster.local	service = 0 50 8080 198-51-100-173.notes-all.demo.svc.cluster.local
[node-1]$ kubectl exec client -- nslookup -type=ptr 178.113.0.203.in-addr.arpa | grep -vE '^(Server|Address:.*:53)|^$'
178.113.0.203.in-addr.arpa	name = notes.demo.svc.cluster.local
[node-1]$ kubectl exec client -- nslookup -type=a 198-51-100-173.demo.pod.cluster.local | grep -vE '^(Server|Address:.*:53)|^$'
Name:	198-51-100-173.demo.pod.cluster.local
Address: 198.51.100.173
```

普通 Service 返回一个 ClusterIP；Headless 返回全部就绪 Pod 的地址。

以 `_http._tcp.` 开头的叫 SRV 记录，用来在不想把端口号写死时把端口（这里的 80 或 8080）连同目标名字一起查出来。Headless 的 SRV 会给每个 Pod 一条独立记录，这是后面第七部分有状态服务的基础。

反查地址的 PTR 记录用于把日志里的 IP 还原回服务名，把 Pod IP 的点换成横杠也能查出它自己。

那么 CoreDNS 是每次收到查询都去问 API Server 吗？我们用 `kill -STOP` 把 kube-apiserver（进程号 1890）冻住 2 秒，同时在 app（进程号 141681）里用 `burst.py` 连续发 100 对 DNS 查询。

解冻后再新建一个 Service fresh，测多久能查到它。

```console
[node-1]$ kill -STOP 1890; timeout 2 kubectl get svc notes; echo "kubectl 退出码 $?"; nsenter -t 141681 -n python3 burst.py 203.0.113.10 1 100; kill -CONT 1890
kubectl 退出码 124
100 对问题，0 对没有收齐回答
[node-1]$ kubectl create service clusterip fresh --tcp=80:80; A=$(date +%s%N); until nsenter -t 141681 -n -m getent hosts fresh.demo.svc.cluster.local.; do sleep 0.02; done; echo "$(( ($(date +%s%N)-A)/1000000 )) 毫秒后能查到"
service/fresh created
203.0.113.147   fresh.demo.svc.cluster.local
8 毫秒后能查到
```

kubectl 等满 2 秒超时（退出码 124），同一时刻 100 对 DNS 查询全部正常收齐回答。解冻后新建 Service，8 毫秒后就能查到。

原因在 CoreDNS 的 kubernetes 插件源码里：它并不是按需现查，而是启动时用 `ListFunc` 拉一次全量、再用 `WatchFunc` 一直盯着增量变化（第八部分 Informer 一课会细拆这套机制），把 Service、EndpointSlice 和 Namespace 缓存在自己内存里。

`plugin/kubernetes/controller.go:115-124`（CoreDNS v1.12.1）

```go
	dns.svcLister, dns.svcController = object.NewIndexerInformer(
		&cache.ListWatch{
			ListFunc:  serviceListFunc(ctx, dns.client, api.NamespaceAll, dns.selector),
			WatchFunc: serviceWatchFunc(ctx, dns.client, api.NamespaceAll, dns.selector),
		},
		&api.Service{},
		cache.ResourceEventHandlerFuncs{AddFunc: dns.Add, UpdateFunc: dns.Update, DeleteFunc: dns.Delete},
		cache.Indexers{svcNameNamespaceIndex: svcNameNamespaceIndexFunc, svcIPIndex: svcIPIndexFunc, svcExtIPIndex: svcExtIPIndexFunc},
		object.DefaultProcessor(object.ToService, nil),
	)
```

<strong>CoreDNS 从自己的内存缓存回答查询，API Server 暂时停摆不会影响已有服务的解析，但停摆期间的新建与变更也传不过来。</strong>

另外，CoreDNS 自身故障时，已经建立的 TCP 连接不受影响，只有新查询会失败。

## 为什么偶尔恰好慢 5 秒：丢包与连接跟踪竞争

现在来看值班 dns-delay 里最经典的毛病：平时 1 毫秒就能完成的请求，偶尔突然慢上整整 5 秒，而按 IP 访问同一服务却一直是几毫秒。

先看丢掉一个 DNS 包究竟会发生什么。我们在 node-1 上临时放一条 nftables 规则 `droptwo.nft`，专门丢掉 app 发出的第 2 个 DNS 包。

这个包在离开 Pod 网卡进入宿主机之后才被丢掉，Pod 自己无从得知。接着执行一次 `look.sh app notes`，做完马上删掉这条规则：

```console
[node-1]$ sed s/POD_IP/198.51.100.51/ droptwo.nft > d.nft; cat d.nft; nft -f d.nft; ./look.sh app notes 8; nft list table ip lab | grep drop; nft delete table ip lab
# 只丢掉这个 Pod 发出的第 2 个 DNS 包，在它离开网卡、进入主机之后丢，Pod 自己不知道
table ip lab { chain c { type filter hook prerouting priority -300; ip saddr 198.51.100.51 udp dport 53 numgen inc mod 1000 1 counter drop; }; }
203.0.113.178，用时 5005 毫秒
共 4 个问题，3 个回答
01:57:07.198745 198.51.100.51.52835 > 203.0.113.10.53: 41883+ A? notes.demo.svc.cluster.local.
01:57:07.198830 198.51.100.51.52835 > 203.0.113.10.53: 62367+ AAAA? notes.demo.svc.cluster.local.
01:57:07.199685 203.0.113.10.53 > 198.51.100.51.52835: 41883*- 1/0/0 A 203.0.113.178
01:57:12.201959 198.51.100.51.52835 > 203.0.113.10.53: 41883+ A? notes.demo.svc.cluster.local.
01:57:12.202978 203.0.113.10.53 > 198.51.100.51.52835: 41883*- 1/0/0 A 203.0.113.178
01:57:12.203022 198.51.100.51.52835 > 203.0.113.10.53: 62367+ AAAA? notes.demo.svc.cluster.local.
01:57:12.203397 203.0.113.10.53 > 198.51.100.51.52835: 62367*- 0/1/0

		ip saddr 198.51.100.51 udp dport 53 numgen inc mod 1000 1 counter packets 1 bytes 74 drop
```

看时间戳。01:57:07.198 同时发出 A 和 AAAA，1 毫秒不到，A 的答案 203.0.113.178 已经回来了。

但 AAAA 那一包被规则扔掉，UDP 没有重传和确认机制，glibc 又在等两个答案凑齐，只能干等。

直到 5 秒之后的 01:57:12.201（5 秒是 glibc 的默认超时），它把两个问题重新问了一遍。这次改成问完一个再问另一个，一毫秒多就收齐了回答，总用时 5005 毫秒。

上面是人为丢包，那现实中没人写丢包规则，这个包怎么会自己丢掉？

第四部分讲连接跟踪时，我们见过这个场面。glibc 用同一个端口紧挨着发出 A 和 AAAA，两颗 CPU 各建一条记录，登记时撞在一起。较旧的内核会丢掉后一个包，`insert_failed` 跟着上涨。

那一次用的是我自己搭的假域名服务器。这一次换成真的 CoreDNS。在 3 颗 CPU、Linux 5.14 的 node-1 上删掉刚才的规则，用 burst.py 开 16 个线程连发 48000 对同端口 A/AAAA 查询，前后用 `stat.sh`（把 `conntrack -S` 各 CPU 的三个计数器相加）汇总全部 CPU 的连接跟踪计数：

```console
[node-1]$ uname -r; nproc
5.14.0-570.17.1.el9_6.x86_64
3
[node-1]$ ./stat.sh; nsenter -t 141681 -n python3 burst.py 203.0.113.10 16 3000; ./stat.sh
insert_failed=0 drop=0 clash_resolve=49
48000 对问题，0 对没有收齐回答
insert_failed=0 drop=0 clash_resolve=56
```

48000 对查询一个包也没丢，insert\_failed 和 drop 都是 0。也就是说，我们在这台机器上没有复现出丢包。

但 `clash_resolve` 从 49 涨到了 56，撞车确实发生了 7 次，只是和第四部分看到的一样，5.14 内核把它们化解了。换成老内核，这 7 次里就可能有人要干等 5 秒。

需要注意边界：5 秒超时是 glibc 的默认行为，Alpine 用的 musl 解析库重试规则不同。此外，因为丢包发生在发起方节点上，给 CoreDNS 加副本数救不了连接跟踪竞争。

## 每台机器放一个本地缓存：NodeLocal DNSCache

即使新内核化解了大部分撞车，大量 DNS 查询依然要走连接跟踪和跨节点网络。于是社区给出了 NodeLocal DNSCache：在每台节点上用 DaemonSet（保证每台节点各跑一份的控制器，第七部分细讲）跑一个本地 DNS 缓存进程 node-cache。

我们在集群上装好 NodeLocal DNSCache 1.26.4，等规则就绪后查看它的网卡、监听端口和 raw 表（iptables 里排在连接跟踪之前执行的一张表）规则。接着跑 400 对查询检查连接跟踪表，并连问三次 notes-all 抓包看它往 CoreDNS 发了几次：

```console
[node-1]$ kubectl -n kube-system get ds node-local-dns; ip -br -4 addr show nodelocaldns; ss -lnup sport = :53; iptables-save -t raw | grep "p udp" | grep 203.0.113.10
NAME             DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE   NODE SELECTOR   AGE
node-local-dns   3         3         3       3            3           <none>          64s
nodelocaldns     DOWN           169.254.20.10/32 203.0.113.10/32 
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess                                 
UNCONN 0      0       203.0.113.10:53        0.0.0.0:*    users:(("node-cache",pid=144029,fd=11))
UNCONN 0      0      169.254.20.10:53        0.0.0.0:*    users:(("node-cache",pid=144029,fd=9)) 
-A PREROUTING -d 203.0.113.10/32 -p udp -m udp --dport 53 -m comment --comment "NodeLocal DNS Cache: skip conntrack" -j NOTRACK
-A OUTPUT -d 203.0.113.10/32 -p udp -m udp --dport 53 -m comment --comment "NodeLocal DNS Cache: skip conntrack" -j NOTRACK
-A OUTPUT -s 203.0.113.10/32 -p udp -m udp --sport 53 -m comment --comment "NodeLocal DNS Cache: skip conntrack" -j NOTRACK
[node-1]$ conntrack -D -p udp --dport 53 > /dev/null 2>&1; nsenter -t 141681 -n python3 burst.py 203.0.113.10 4 100; conntrack -L -p udp --dport 53 2>/dev/null | grep -c 203.0.113.10
400 对问题，0 对没有收齐回答
0
[node-1]$ timeout 6 tcpdump -nn -l -i any port 53 > up.txt 2> /dev/null & sleep 1; for i in 1 2 3; do kubectl exec -i app -- perl - notes-all < ask.pl; done; wait
198.51.100.173 198.51.100.68，用时 2 毫秒
198.51.100.173 198.51.100.68，用时 1 毫秒
198.51.100.173 198.51.100.68，用时 1 毫秒
[node-1]$ echo "app 问缓存："; grep -E "veth.*> 203.0.113.10.53.*A\? notes-all" up.txt | cut -c1-140; echo "缓存问 CoreDNS（TCP）："; grep -E "Out.*Flags.*A\? notes-all" up.txt | sed -E "s/Flags.*length/length/" | cut -c1-160
app 问缓存：
01:58:29.967909 veth9d27b032 P   IP 198.51.100.51.45564 > 203.0.113.10.53: 56118+ A? notes-all.demo.svc.cluster.local. (50)
01:58:29.967944 veth9d27b032 P   IP 198.51.100.51.45564 > 203.0.113.10.53: 31183+ AAAA? notes-all.demo.svc.cluster.local. (50)
01:58:30.117969 veth9d27b032 P   IP 198.51.100.51.41856 > 203.0.113.10.53: 49789+ A? notes-all.demo.svc.cluster.local. (50)
01:58:30.118001 veth9d27b032 P   IP 198.51.100.51.41856 > 203.0.113.10.53: 26177+ AAAA? notes-all.demo.svc.cluster.local. (50)
01:58:30.274060 veth9d27b032 P   IP 198.51.100.51.45869 > 203.0.113.10.53: 29007+ A? notes-all.demo.svc.cluster.local. (50)
01:58:30.274092 veth9d27b032 P   IP 198.51.100.51.45869 > 203.0.113.10.53: 52337+ AAAA? notes-all.demo.svc.cluster.local. (50)
缓存问 CoreDNS（TCP）：
01:58:29.968161 flannel.1 Out IP 198.51.100.0.63720 > 198.51.100.172.53: length 52 25796+ AAAA? notes-all.demo.svc.cluster.local. (50)
01:58:29.968178 cni0  Out IP 198.51.100.1.10837 > 198.51.100.50.53: length 52 29903+ A? notes-all.demo.svc.cluster.local. (50)
01:58:29.968195 veth3a4b77a0 Out IP 198.51.100.1.10837 > 198.51.100.50.53: length 52 29903+ A? notes-all.demo.svc.cluster.local. (50)
```

这套设计同时解决了三个问题。

第一，它在每台节点上建了一块 `nodelocaldns` 网卡，直接把 203.0.113.10/32 挂在上面并让 node-cache 监听 53 端口。虽然网卡状态显示 `DOWN`，但内核在给网卡加地址时（`net/ipv4/fib_frontend.c` 里的 `fib_add_ifaddr`）会先把它记进本机地址表（local 路由表），再检查网卡是否启用，所以发往这个地址的包照常收进本机协议栈。

在 iptables 模式下，Pod 里的 resolv.conf 一个字都不用改，发往 203.0.113.10 的包在本机就被接住了。按官方文档，IPVS 模式下则需要改 kubelet 的 DNS 地址指向 169.254.20.10。

第二，它在 raw 表加了三条 `NOTRACK` 规则，让这些包直接绕过连接跟踪。实测连查 400 对，conntrack 里相关记录是 0 条，既不再撞车，也不占表项。

第三，app 连续查了三次、发了六个问题，本地缓存只在第一次用 TCP 问了一趟 CoreDNS（cni0 和 veth 两行是同一个包经过两块网卡），后两次直接本地回答。改走 TCP 后，即使跨节点丢包也会毫秒级重传，不用干等 5 秒。

<strong>NodeLocal DNSCache 用本机接管、NOTRACK 跳过连接跟踪和 TCP 回源三步，把跨机 UDP 竞争移出了路径。</strong>

下面这张互动图画出了查外部域名时按 search 列表逐轮发问（每轮 A 和 AAAA 两个包）、末尾加点省掉六次查询，以及丢掉一个包后干等 5 秒的时间轴。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/dns-path)

## 总结

kubelet 把 nameserver、search 后缀和 ndots:5 写进 Pod 的 `/etc/resolv.conf`，让短名字自动补齐，却也让外部域名默认多跑三轮白查询；末尾加点或调小 ndots 可以消除放大。

CoreDNS 靠 List 加 Watch 把服务记录缓存在内存里。UDP 丢一个包就要等 glibc 默认的 5 秒超时，老内核上易由同端口 A/AAAA 触发连接跟踪竞争，升级内核或部署带 NOTRACK 的 NodeLocal DNSCache 可以绕开这一故障。

到这里，集群内部的全部通道都已经走通：跨节点网络能直连，Service 稳住后端，DNS 把名字变成 IP。

可真正使用业务的用户在集群外面，外面的浏览器敲下 `https://notes.example.com`，请求怎样进门、怎样按域名分给不同服务、加密又是怎么建立的？下一课我们从集群外走进来。

## 换个地方想一想

某 Pod 在默认 `ndots:5` 环境下反复请求外部接口 `https://api.example.com/v1`，监控显示 CoreDNS 的 QPS 极高，且大量响应都是 `NXDomain`。下面哪项调整最直接有效？

1. 把 CoreDNS 的副本数缩成 1 个，减少集群内部通信
2. 把程序配置里的域名改成带末尾点的 `api.example.com.`，或在 Pod 的 `dnsConfig` 中合理调小 `ndots`
3. 把 `/etc/resolv.conf` 里的 `search` 列表全部清空，同时继续在代码里用短名字访问集群内 Service

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

`api.example.com` 只有 2 个点，少于默认 `ndots:5`，因此每次解析都会先把三段 `search` 后缀全试一遍，产生三倍的 `NXDomain` 查询。加末尾点或把 `ndots` 调成 1 可直接省掉前三轮；清空 `search` 会破坏集群内短名字解析。

</details>

## 来源

2026-12-26 实测，同一次会话（01:56:32 至 01:58:59）；Linux 5.14（RHEL 9.6），Kubernetes v1.34.10，CoreDNS v1.12.1，glibc 2.36，NodeLocal DNSCache 1.26.4。实验期间 CoreDNS 上游临时指向 lab 上返回 192.0.2.80 的小程序，全部地址为文档网段真实值。源码引自 Kubernetes v1.34.10、CoreDNS v1.12.1 与 Linux v5.14。

- [DNS for Services and Pods (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/services-networking/dns-pod-service/>)：search、ndots:5 与各类 DNS 记录规范
- [Using NodeLocal DNSCache (v1.34)](<https://v1-34.docs.kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/#motivation>)：NodeLocal DNSCache 绕过 conntrack 与 TCP 回源的设计动机
- [resolv.conf(5) Linux manual page](<https://man7.org/linux/man-pages/man5/resolv.conf.5.html>)：glibc 解析库默认 5 秒超时与 ndots 语义
- [Kubernetes issue #56903](<https://github.com/kubernetes/kubernetes/issues/56903>)：并发 A/AAAA 查询触发 conntrack 竞争导致 5 秒延迟的经典讨论
- [Kubernetes v1.34.10 dns.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/network/dns/dns.go#L44>)：kubelet 默认写入 ndots:5 与三段 search 后缀的源码
- [CoreDNS v1.12.1 controller.go](<https://github.com/coredns/coredns/blob/v1.12.1/plugin/kubernetes/controller.go#L115-L124>)：CoreDNS 使用 ListWatch 缓存 Service 对象的源码

## 相关的值班

- [偶尔有请求正好多等 5 秒](dns-delay.md)
- [多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)

上一篇：[四种转发实现：iptables、nftables、IPVS 与 eBPF](service-dataplane.md) · 下一篇：[从集群外进来：Ingress、TLS 与 Gateway API](ingress-tls.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
