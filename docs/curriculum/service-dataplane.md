# 四种转发实现：iptables、nftables、IPVS 与 eBPF

第六部分 让应用互相找得到

上一课知道 ClusterIP 不在任何网卡上，全靠节点上的规则在查路由前把目的地址换成某个 Pod。如果有三个后端，规则怎么做到各分三分之一？成千上万条规则会带来什么代价，另外三种实现又各自换掉了哪一步？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/service-dataplane) · 约 32 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们看到，发往 ClusterIP 的包在离开 client 所在节点之前，就会被内核规则改成某个真实 Pod 的地址。这一课我们把规则本身打开，看看内核到底怎么查找、怎么选人、怎么改写。

实验集群还是三台虚拟机，我们在 demo 命名空间起了三份 notes，分别落在 node-1（198.51.100.60）、node-2（198.51.100.74）和 node-3（198.51.100.177）。

Service notes 固定用 203.0.113.80:80 指向容器的 8080 端口，客户端 Pod client 跑在 node-1 上。

下面命令里的 `nsenter -t 152638 -n` 表示进入 client 的网络空间执行命令，效果和进 Pod 里跑一样。`curl http://127.0.0.1:10249/proxyMode` 是向本机 kube-proxy 的状态端口询问它现在用的是哪一种转发实现。

```console
[node-1]$ uname -r; curl -s http://127.0.0.1:10249/proxyMode; echo
5.14.0-570.17.1.el9_6.x86_64
iptables
$ kubectl get pods -l app=notes -o wide
NAME                     READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED NODE   READINESS GATES
notes-54dd447f54-dmlgf   1/1     Running   0          5s    198.51.100.74    node-2   <none>           <none>
notes-54dd447f54-frkzd   1/1     Running   0          5s    198.51.100.177   node-3   <none>           <none>
notes-54dd447f54-g8zhs   1/1     Running   0          5s    198.51.100.60    node-1   <none>           <none>
$ kubectl get svc notes
NAME    TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE
notes   ClusterIP   203.0.113.80   <none>        80/TCP    6s
```

先记住一个前提：kube-proxy 不是流量代理进程，数据包不会经过它。它只负责盯着 API Server 里的 Service 和 EndpointSlice，把名单翻译成内核里的规则或映射表。

## iptables：一条条比对，掷骰子选后端

默认实现是 iptables。我们写了一个脚本 `chain.sh`，从总入口 `KUBE-SERVICES` 开始，沿着跳转目标把 `203.0.113.80` 用到的所有规则按执行次序挑出来。

```bash
#!/bin/bash
# 从入口规则出发，把 203.0.113.80 用到的 iptables 规则按执行次序打印出来
iptables-save -t nat > n.txt; grep "^-A KUBE-SERVICES -d 203.0.113.80/32" n.txt
SVC=$(grep "^-A KUBE-SERVICES -d 203.0.113.80/32" n.txt | grep -oE "KUBE-SVC-[A-Z0-9]+"); echo; grep "^-A $SVC " n.txt
for SEP in $(grep "^-A $SVC " n.txt | grep -oE "KUBE-SEP-[A-Z0-9]+"); do echo; grep "^-A $SEP " n.txt; done
```

执行它，看这三段用空行隔开的规则：

```console
[node-1]$ ./chain.sh
-A KUBE-SERVICES -d 203.0.113.80/32 -p tcp -m comment --comment "demo/notes cluster IP" -m tcp --dport 80 -j KUBE-SVC-GQ5HP5KYH2UAPMWG

-A KUBE-SVC-GQ5HP5KYH2UAPMWG ! -s 198.51.100.0/24 -d 203.0.113.80/32 -p tcp -m comment --comment "demo/notes cluster IP" -m tcp --dport 80 -j KUBE-MARK-MASQ
-A KUBE-SVC-GQ5HP5KYH2UAPMWG -m comment --comment "demo/notes -> 198.51.100.177:8080" -m statistic --mode random --probability 0.33333333349 -j KUBE-SEP-CXSEBAGITTV3URB7
-A KUBE-SVC-GQ5HP5KYH2UAPMWG -m comment --comment "demo/notes -> 198.51.100.60:8080" -m statistic --mode random --probability 0.50000000000 -j KUBE-SEP-UC5LCTAQAAW4XBZX
-A KUBE-SVC-GQ5HP5KYH2UAPMWG -m comment --comment "demo/notes -> 198.51.100.74:8080" -j KUBE-SEP-NSWUY2QE2F2VOLMO

-A KUBE-SEP-CXSEBAGITTV3URB7 -s 198.51.100.177/32 -m comment --comment "demo/notes" -j KUBE-MARK-MASQ
-A KUBE-SEP-CXSEBAGITTV3URB7 -p tcp -m comment --comment "demo/notes" -m tcp -j DNAT --to-destination 198.51.100.177:8080

-A KUBE-SEP-UC5LCTAQAAW4XBZX -s 198.51.100.60/32 -m comment --comment "demo/notes" -j KUBE-MARK-MASQ
-A KUBE-SEP-UC5LCTAQAAW4XBZX -p tcp -m comment --comment "demo/notes" -m tcp -j DNAT --to-destination 198.51.100.60:8080

-A KUBE-SEP-NSWUY2QE2F2VOLMO -s 198.51.100.74/32 -m comment --comment "demo/notes" -j KUBE-MARK-MASQ
-A KUBE-SEP-NSWUY2QE2F2VOLMO -p tcp -m comment --comment "demo/notes" -m tcp -j DNAT --to-destination 198.51.100.74:8080
```

按空行拆成三层来看。

第一层是总入口 `KUBE-SERVICES`。新连接的第一个包进来，目的地址是 203.0.113.80 且端口 80，就跳进这个 Service 自己的链 `KUBE-SVC-GQ5HP5KYH2UAPMWG`。

第二层是选人。第一条 `KUBE-MARK-MASQ` 只给来源不在 Pod 网段里的包打记号，让它稍后换掉源地址，本例用不到。

后面三条对应三个后端，靠 `--mode random` 掷骰子。第一条概率是 0.33333333349（约 1/3），第二条是 0.50000000000（1/2），第三条没有概率，留到这里的包必定命中。

为什么不是三个 1/3？因为规则是自上而下依次判断的。

第一条有 1/3 的机会选中；没选中的 2/3 走到第二条，再乘以 1/2，正好也是 1/3；最后剩下的 1/3 全部归第三条。

如果有四个后端，前三条概率就分别是 1/4、1/3、1/2。至于 0.33333333349 末尾多出的小数，是因为内核用 32 位整数保存概率，换算回来有一点舍入误差。

kube-proxy 计算这个概率的源码只有十几行：

`pkg/proxy/iptables/proxier.go:500-502, 1575-1588`（Kubernetes v1.34.10）

```go
func computeProbability(n int) string {
	return fmt.Sprintf("%0.10f", 1.0/float64(n))
}
...
		args = append(args[:0], "-A", string(svcChain))
		args = proxier.appendServiceCommentLocked(args, comment)
		if i < (numEndpoints - 1) {
			// Each rule is a probabilistic match.
			args = append(args,
				"-m", "statistic",
				"--mode", "random",
				"--probability", proxier.probability(numEndpoints-i))
		}
		// The final (or only if n == 1) rule is a guaranteed match.
		natRules.Write(args, "-j", string(epInfo.ChainName))
	}
}
```

第 i 个后端传入剩余个数 `numEndpoints - i`，算出 1.0 除以剩余个数。到最后一个后端时不加 `--probability`，兜底收走余下的连接。

第三层是每条 `KUBE-SEP-…` 链，里面最后那句 `DNAT --to-destination` 把目的地址和端口改成选中的 Pod IP 与 8080。

我们来实测一下分流是不是均匀。用脚本 `count.py` 在 client 的网络空间里连续建 3000 次新连接访问 203.0.113.80，统计每个副本回答了多少次。

```python
#!/usr/bin/env python3
# 访问同一个地址 3000 次，每次新建连接，数一数各由谁回答
import collections, urllib.request
c = collections.Counter(urllib.request.urlopen("http://203.0.113.80/").headers["X-Served-By"] for _ in range(3000))
for name, n in sorted(c.items()): print(name, n)
```

执行脚本，并马上查看这条链上的包计数：

```console
[node-1]$ nsenter -t 152638 -n python3 count.py
notes-54dd447f54-dmlgf 966
notes-54dd447f54-frkzd 1007
notes-54dd447f54-g8zhs 1027
[node-1]$ iptables -t nat -nvL KUBE-SVC-GQ5HP5KYH2UAPMWG
Chain KUBE-SVC-GQ5HP5KYH2UAPMWG (1 references)
 pkts bytes target     prot opt in     out     source               destination         
    0     0 KUBE-MARK-MASQ  tcp  --  *      *      !198.51.100.0/24      203.0.113.80         /* demo/notes cluster IP */ tcp dpt:80
 1007 60420 KUBE-SEP-CXSEBAGITTV3URB7  all  --  *      *       0.0.0.0/0            0.0.0.0/0            /* demo/notes -> 198.51.100.177:8080 */ statistic mode random probability 0.33333333349
 1027 61620 KUBE-SEP-UC5LCTAQAAW4XBZX  all  --  *      *       0.0.0.0/0            0.0.0.0/0            /* demo/notes -> 198.51.100.60:8080 */ statistic mode random probability 0.50000000000
  966 57960 KUBE-SEP-NSWUY2QE2F2VOLMO  all  --  *      *       0.0.0.0/0            0.0.0.0/0            /* demo/notes -> 198.51.100.74:8080 */
```

应用统计到的 966、1007、1027，和三条规则上的 pkts 计数完全相等。

因为规则只在每条新连接的第一个包上走一遍，后续报文全走连接跟踪表，所以包计数刚好等于连接数。

## 三千个服务端口：逐条比对的代价

只有几个 Service 时，iptables 的链很短，速度很快。可如果集群里装了上千个 Service，会发生什么？

我们在集群里额外造出 100 个 Service，每个开 30 个端口，一共增加 3000 个「地址加端口」，后端指向固定跑在 node-1 上的三个目标 Pod。

接着用脚本 `connect.py` 交替向三个目标各建 3000 次 TCP 连接，记录每次 connect 的耗时中位数。

三个目标分别是：直连 Pod IP 198.51.100.62:8080、排在入口链第 1 行的 203.0.113.183:1022、排在第 3005 行的 203.0.113.181:1007。

先猜一下：集群里挂了 3000 个 Service 端口后，在 iptables 模式下直接连一个 Pod IP（198.51.100.62:8080），建连耗时更接近排第 1 的 Service，还是排第 3005 的 Service？

1. 更接近排第 1 的 Service，因为连 Pod IP 不经过 Service 转发
2. 更接近排第 3005 的 Service，因为内核必须把 KUBE-SERVICES 链上的三千条全比完，才知道它不是任何 Service
3. 两者一样快，iptables 会跳过 Pod 网段

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

只要是新连接，包都要进 KUBE-SERVICES 链从头往下比对目的地址和端口。排第 1 的 Service 比 1 次就跳走了，而直连 Pod IP 一条也匹配不上，只能把全部三千多条比对完才能离开这条链。

</details>

看实测数字，以及用 `addone.sh`（再新加一个 Service 测可用延迟）和 `fullsync.sh`（重启本机 kube-proxy 测全量写入规则耗时）跑出的结果：

```console
[node-1]$ iptables-save -t nat | wc -l; iptables -t nat -nL KUBE-SERVICES --line-numbers | grep "p1[0-9]* cluster IP" > ks.txt; wc -l < ks.txt; head -1 ks.txt; tail -1 ks.txt
45088
3000
1    KUBE-SVC-SAAMWSJKXLQS52VJ  tcp  --  0.0.0.0/0            203.0.113.183        /* demo/filler-83:p1022 cluster IP */ tcp dpt:1022
3005 KUBE-SVC-H7F6RBHWUEAK65OF  tcp  --  0.0.0.0/0            203.0.113.181        /* demo/filler-81:p1007 cluster IP */ tcp dpt:1007
（198.51.100.62 是 target 的一个 Pod，203.0.113.183:1022 是第一条规则，203.0.113.181:1007 是最后一条）
[node-1]$ nsenter -t 152638 -n python3 connect.py 3000 198.51.100.62:8080 203.0.113.183:1022 203.0.113.181:1007
198.51.100.62:8080   中位数    156 微秒   最快的十分之一    150 微秒
203.0.113.183:1022   中位数     44 微秒   最快的十分之一     42 微秒
203.0.113.181:1007   中位数    162 微秒   最快的十分之一    157 微秒
[node-1]$ ./addone.sh; ./addone.sh; ./addone.sh; ./fullsync.sh
kubeproxy_sync_proxy_rules_duration_seconds_sum{ip_family="IPv4"} 9.817107508
```

整个 nat 表膨胀到了 45088 行。排第 1 的服务建连只要 44 微秒，排第 3005 的涨到 162 微秒，直接连 Pod 地址也要 156 微秒。

多出的一百微秒只发生在建连接的第一个包，单次访问感觉不到。

但在几千上万个服务且频繁发版的集群里，问题不只是建连延迟，还有规则同步本身：全量刷一遍这 45088 行规则用了 9.8 秒。

<strong>iptables 的瓶颈来自线性链表：查找规则和更新规则的代价都随 Service 数量线性增长。</strong>

## nftables：把链表换成映射表

既然毛病出在「一条条比」，最直接的办法就是改用哈希表，一次查到。

Linux 内核里新一代的包过滤框架叫 nftables，它原生支持把「地址、协议、端口」拼成键放进映射表 `vmap` 里。

我们先删掉那 3000 个临时端口，把 kube-proxy 配置里的 mode 改成 nftables 并重启 kube-proxy，看看它给 notes 写了什么。

由于宿主机自带的 nft 工具版本较旧读不全，下面用 kube-proxy 容器 ab780cf5a13bb 里自带的 nft 查看。

```console
[node-1]$ ./mode.sh nftables; iptables-save -t nat | grep -c KUBE-SVC
proxyMode: nftables
20
（ab780cf5a13bb 是 kube-proxy 的容器。用它自带的 nft，机器上的版本旧，读不全）
[node-1]$ crictl exec ab780cf5a13bb nft list map ip kube-proxy service-ips
table ip kube-proxy {
	map service-ips {
		type ipv4_addr . inet_proto . inet_service : verdict
		comment "ClusterIP, ExternalIP and LoadBalancer IP traffic"
		elements = { 203.0.113.10 . tcp . 53 : goto service-NWBZK7IH-kube-system/kube-dns/tcp/dns-tcp,
			     203.0.113.10 . udp . 53 : goto service-FY5PMXPG-kube-system/kube-dns/udp/dns,
			     203.0.113.80 . tcp . 80 : goto service-23FBPOWQ-demo/notes/tcp/,
			     203.0.113.1 . tcp . 443 : goto service-2QRHZV4L-default/kubernetes/tcp/https,
			     203.0.113.10 . tcp . 9153 : goto service-AS2KJYAD-kube-system/kube-dns/tcp/metrics }
	}
}
[node-1]$ crictl exec ab780cf5a13bb nft list chain ip kube-proxy services
table ip kube-proxy {
	chain services {
		ip daddr . meta l4proto . th dport vmap @service-ips
		ip daddr @nodeport-ips meta l4proto . th dport vmap @service-nodeports
	}
}
[node-1]$ crictl exec ab780cf5a13bb nft list chain ip kube-proxy service-23FBPOWQ-demo/notes/tcp/
table ip kube-proxy {
	chain service-23FBPOWQ-demo/notes/tcp/ {
		ip daddr 203.0.113.80 ip saddr != 198.51.100.0/24 jump mark-for-masquerade
		numgen random mod 3 vmap { 0 : goto endpoint-E7PXPZNL-demo/notes/tcp/__198.51.100.177/8080, 1 : goto endpoint-RTH742JT-demo/notes/tcp/__198.51.100.60/8080, 2 : goto endpoint-Y2WJRE3E-demo/notes/tcp/__198.51.100.74/8080 }
	}
}
[node-1]$ crictl exec ab780cf5a13bb nft list chain ip kube-proxy endpoint-E7PXPZNL-demo/notes/tcp/__198.51.100.177/8080
table ip kube-proxy {
	chain endpoint-E7PXPZNL-demo/notes/tcp/__198.51.100.177/8080 {
		ip saddr 198.51.100.177 jump mark-for-masquerade
		meta l4proto tcp dnat to 198.51.100.177:8080
	}
}
```

结构短了很多。总入口 `services` 链里只有两条规则，第一条拿包的「目的 IP、协议、目的端口」直接去 `service-ips` 映射表里查，命中就跳进 notes 自己的链。

选后端也不用再算 1/3、1/2 了：`numgen random mod 3` 直接生成一个 0 到 2 的随机整数，查一张小映射表跳去对应后端链做 dnat。

kube-proxy 生成这两条查表规则的源码只有几行：

`pkg/proxy/nftables/proxier.go:682-688, 1893-1900`（Kubernetes v1.34.10）

```go
	tx.Add(&knftables.Rule{
		Chain: servicesChain,
		Rule: knftables.Concat(
			ipX, "daddr", ".", "meta l4proto", ".", "th dport",
			"vmap", "@", serviceIPsMap,
		),
	})
...
		Chain: svcChain,
		Rule: knftables.Concat(
			"numgen random mod", len(endpoints), "vmap",
			"{", elements, "}",
		),
	})
}
```

先跑 3000 次请求确认随机分流正常，再把那 3000 个临时端口重新加回来，重测一次建连耗时（第一条命令末尾的 `20` 是刚切换瞬间还没清理完的旧规则，稍后会被清除）。

```console
[node-1]$ nsenter -t 152638 -n python3 count.py
notes-54dd447f54-dmlgf 986
notes-54dd447f54-frkzd 1037
notes-54dd447f54-g8zhs 977
[node-1]$ crictl exec ab780cf5a13bb nft list map ip kube-proxy service-ips | grep -o goto | wc -l; crictl exec ab780cf5a13bb nft list chain ip kube-proxy services
3005
table ip kube-proxy {
	chain services {
		ip daddr . meta l4proto . th dport vmap @service-ips
		ip daddr @nodeport-ips meta l4proto . th dport vmap @service-nodeports
	}
}
[node-1]$ nsenter -t 152638 -n python3 connect.py 3000 198.51.100.62:8080 203.0.113.183:1022 203.0.113.181:1007
198.51.100.62:8080   中位数     37 微秒   最快的十分之一     33 微秒
203.0.113.183:1022   中位数     39 微秒   最快的十分之一     35 微秒
203.0.113.181:1007   中位数     39 微秒   最快的十分之一     35 微秒
```

加完 3000 个端口后，services 链依然只有 2 行，变长的只是 service-ips 映射表（3005 项）。

无论直连 Pod、连第 1 个还是第 3005 个服务，建连中位数都稳定在 37 到 39 微秒，和排在第几无关。

## IPVS 与切换后的残留

在 nftables 成熟之前，社区更早引入的查表方案是 IPVS。它是 Linux 内核里专门做四层负载均衡的模块，底层也是哈希表，而且内置了轮询（rr）、最少连接数（lc）等多种调度算法。

我们删掉临时端口，把 kube-proxy 切到 ipvs 模式。先看本机网卡和 `ipvsadm` 虚拟服务表，再测 3000 次请求以及加回 3000 个端口后的建连耗时。

```console
[node-1]$ ./mode.sh ipvs
proxyMode: ipvs
[node-1]$ ip -br -4 addr show kube-ipvs0; ipvsadm -Ln -t 203.0.113.80:80
kube-ipvs0       DOWN           203.0.113.80/32 203.0.113.10/32 203.0.113.1/32 
Prot LocalAddress:Port Scheduler Flags
  -> RemoteAddress:Port           Forward Weight ActiveConn InActConn
TCP  203.0.113.80:80 rr
  -> 198.51.100.60:8080           Masq    1      0          0         
  -> 198.51.100.74:8080           Masq    1      0          0         
  -> 198.51.100.177:8080          Masq    1      0          0         
[node-1]$ iptables-save -t nat | grep -c KUBE-SVC; ping -c 1 -W 1 203.0.113.80 | sed -n 2p
0
From 203.0.113.80 icmp_seq=1 Destination Port Unreachable
[node-1]$ nsenter -t 152638 -n python3 count.py
notes-54dd447f54-dmlgf 1000
notes-54dd447f54-frkzd 1000
notes-54dd447f54-g8zhs 1000
[node-1]$ ipvsadm -Ln | grep -c "^TCP"; iptables-save | wc -l; ip -4 addr show kube-ipvs0 | grep -c inet
3004
90
103
[node-1]$ nsenter -t 152638 -n python3 connect.py 3000 198.51.100.62:8080 203.0.113.183:1022 203.0.113.181:1007
198.51.100.62:8080   中位数     39 微秒   最快的十分之一     35 微秒
203.0.113.183:1022   中位数     49 微秒   最快的十分之一     45 微秒
203.0.113.181:1007   中位数     49 微秒   最快的十分之一     47 微秒
```

留意两处细节。第一，节点上多了一块状态为 DOWN 的虚拟网卡 `kube-ipvs0`，所有 ClusterIP 都以 /32 挂在它上面。它不负责收发包，只是为了让内核路由把这些地址认成「本机地址」，从而把包送进挂在 INPUT 钩子上的 IPVS 模块（因此本机 `ping 203.0.113.80` 不像上一课 iptables 那样静默丢向默认网关，而是直接由本机返回端口不可达）。

第二，调度算法默认是 rr（轮询），3000 次请求正好分成了 1000、1000、1000，不像 iptables 和 nftables 那样掷骰子。加到 3004 个服务端口后，iptables 全表只有 90 行，建连稳定在 39 到 49 微秒。

不过 IPVS 有两个运维上必须知道的事实。一是版本演进：虽然在实验的 v1.34 里仍可用，但 Kubernetes 从 v1.35 起已正式弃用 IPVS 模式，后续计划逐步移除，新集群不再推荐选它。

二是切换模式时的残留问题。我们删掉 3000 个临时端口，把 kube-proxy 从 IPVS 切回 iptables，检查节点上剩下了什么：

```console
[node-1]$ ./mode.sh iptables; ip -br -4 addr show kube-ipvs0; ipvsadm -Ln | grep -c ^TCP; nft list tables | grep -c kube-proxy
proxyMode: iptables
kube-ipvs0       DOWN           203.0.113.80/32 203.0.113.10/32 203.0.113.1/32 
4
0
node-1：0 个 ip_vs 模块，0 块 kube-ipvs0
node-2：0 个 ip_vs 模块，0 块 kube-ipvs0
node-3：0 个 ip_vs 模块，0 块 kube-ipvs0
```

nftables 的表已经清成 0，但 `kube-ipvs0` 网卡和 4 个 IPVS 虚拟服务原封不动留了下来。这些旧条目没人再更新，里面记的后端迟早会过时，包一旦落到它们手里，就会被送往已经不存在的 Pod。

为什么 kube-proxy 不顺手清掉？看 `server_linux.go` 的清理逻辑：

`cmd/kube-proxy/app/server_linux.go:420-440`（Kubernetes v1.34.10）

```go
// platformCleanup removes stale kube-proxy rules that can be safely removed. If
// cleanupAndExit is true, it will attempt to remove rules from all known kube-proxy
// modes. If it is false, it will only remove rules that are definitely not in use by the
// currently-configured mode.
func platformCleanup(ctx context.Context, mode proxyconfigapi.ProxyMode, cleanupAndExit bool) error {
	var encounteredError bool

	// Clean up iptables and ipvs rules if switching to nftables, or if cleanupAndExit
	if !isIPTablesBased(mode) || cleanupAndExit {
		encounteredError = iptables.CleanupLeftovers(ctx) || encounteredError
		encounteredError = ipvs.CleanupLeftovers(ctx) || encounteredError
	}

	// Clean up nftables rules when switching to iptables or ipvs, or if cleanupAndExit
	if isIPTablesBased(mode) || cleanupAndExit {
		encounteredError = nftables.CleanupLeftovers(ctx) || encounteredError
	}

	if encounteredError {
		return errors.New("encountered an error while tearing down rules")
	}
```

因为 IPVS 模式本身也要搭配部分 iptables 规则，两者都满足 `isIPTablesBased(mode)`，互切时 kube-proxy 分不清哪些规则还在用，所以两边都不清。只有切到 nftables 才会把两边一起清掉。

上面输出最后三行是我们手工执行 `ipvsadm -C`、删 kube-ipvs0 和卸载模块后的结果。生产环境切换转发模式，最稳妥的做法是逐台排空并重启节点。

## 连接建好以后，后端没了会怎样

前面三种实现有一个共同前提：查表、选人、改地址，全都只在新连接建立的第一个包上做一次。

现在已经回到干净的 iptables 环境，我们测一个值班高频问题：一条 TCP 长连接已经建好，发完第一个请求后，先把后端从 Service 名单里摘掉，再直接拔掉那个 Pod 的网线模拟断电。

脚本 `keep.py` 建一条长连接（超时 8 秒），每收到一行输入就在同一条连接上再发一次 HTTP GET；脚本 `cut.sh` 把目标 Pod 对应的宿主机 veth 直接设成 down，模拟突然断电：

```python
#!/usr/bin/env python3
# 建一条连接，听到标准输入来一行就在同一条连接上再发一个请求，打印是谁回答的
import socket, sys, time, re
s = socket.create_connection((sys.argv[1], 80)); s.settimeout(8); t = lambda: time.strftime("%T") + f".{int(time.time()*1000)%1000:03d}"
for line in sys.stdin:
    a = time.time()
    try:
        s.sendall(b"GET / HTTP/1.1\r\nHost: notes\r\n\r\n"); d = s.recv(4096).decode()
        print(t(), line.strip(), "→", re.search(r"X-Served-By: (\S+)", d).group(1) if d else "对方关闭了连接", flush=True)
    except OSError as e: print(t(), line.strip(), "→", repr(e), f"（等了 {time.time()-a:.1f} 秒）", flush=True)
```

```bash
#!/bin/bash
# 在 Pod 所在的机器上拔掉它的网线：没有任何告别，等同于机器突然断电。用法：cut.sh <Pod 地址>
M=$(ip neigh show "$1" dev cni0 | grep -oE 'lladdr [0-9a-f:]+' | cut -d' ' -f2)
ip link set "$(bridge fdb show br cni0 | grep "^$M" | grep -oE 'veth[0-9a-f]+' | head -1)" down; ip neigh flush to "$1" dev cni0
```

```console
[node-1]$ cat x.txt; cat eps.txt; cat k.out
notes-54dd447f54-dmlgf
notes-qh7ps   IPv4   8080   198.51.100.60,198.51.100.177,198.51.100.75   7m1s
02:10:02.034 第一次请求 → notes-54dd447f54-dmlgf
02:10:06.095 改掉它的标签以后 → notes-54dd447f54-dmlgf
02:10:18.879 切断它的网卡以后 → timeout('timed out') （等了 8.0 秒）
```

结果分成两截。第一截：我们改掉了 dmlgf（198.51.100.74）的标签，EndpointSlice 里已经把它摘掉并补上了新副本 .75，但同一条长连接上的第二次请求，依然由 dmlgf 回答。名单变化只管新连接，不管老连接。

第二截：切断它的网卡后，同一条连接再发请求，内核照着连接跟踪表里的旧记录把包继续发往已断电的 .74，一直等满 8 秒超时，没有任何回音。

<strong>无论哪一种转发实现，都不会把已经建立的连接半路挪给别的后端；客户端必须设超时，并在超时后换新连接重试。</strong>

正常发版下线时，则要靠后端自己优雅退出关闭连接，这部分留到滚动发布那一课展开。

## eBPF：程序调用 connect 时就把地址换掉

前面三种实现，都是等包造出来、离开进程、进了内核网络协议栈以后，再去拦截改写。有没有更早一步的办法？

eBPF 允许把经过内核校验的小程序挂在系统调用和内核路径上。我们切换到另一套独立环境（同三台虚拟机换装了 Calico v3.31.7 并开启 eBPF 数据面，因此 Pod 名字和 IP 与前面不同），直接把 kube-proxy 缩成 0 个，看看流量怎么走。

```console
[node-1]$ uname -r; kubectl get felixconfiguration.crd.projectcalico.org default -o json | jq -c "{bpfEnabled: .spec.bpfEnabled}"; kubectl -n kube-system get ds
5.14.0-570.17.1.el9_6.x86_64
{"bpfEnabled":true}
NAME          DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE   NODE SELECTOR                            AGE
calico-node   3         3         3       3            3           kubernetes.io/os=linux                   15m
kube-proxy    0         0         0       0            0           kubernetes.io/os=linux,non-calico=true   16m
[node-1]$ pgrep -c kube-proxy; iptables-save | grep -c "203.0.113.80"; ipvsadm -Ln 2>/dev/null | grep -c 203.0.113; for i in $(seq 60); do kubectl exec client -- curl -s -m 2 -o /dev/null -D - http://203.0.113.80/ | grep X-Served; done | sort | uniq -c
0
0
0
     24 X-Served-By: notes-54dd447f54-cc5nh
     20 X-Served-By: notes-54dd447f54-ngnbt
     16 X-Served-By: notes-54dd447f54-nlgkc
```

机器上没有 kube-proxy 进程，iptables 和 IPVS 里关于 203.0.113.80 的规则都是 0，但 60 次访问依然分给了三个 notes 副本。

服务与后端的对应关系存在内核的 eBPF 映射表里。我们一边导出映射表，一边在 client 的网卡上抓一次访问 203.0.113.80:80 的包，同时让 curl 打印它自己以为连上的地址：

```console
[node-1]$ B=$(crictl ps -q --name calico-node); crictl exec $B calico-node -bpf nat dump 2>/dev/null | grep -A4 "203.0.113.80"
203.0.113.80 port 80 proto 6 id 4 count 3 local 1
	4:0	 198.51.100.132:8080
	4:1	 198.51.100.10:8080
	4:2	 198.51.100.69:8080
[node-1]$ kubectl exec client -- curl -s -o /dev/null -w "curl 以为自己连的是 %{remote_ip}:%{remote_port}\n" http://203.0.113.80/
curl 以为自己连的是 203.0.113.80:80
[node-1]$ cat cap.txt
22:23:03.083275 IP 198.51.100.133.53054 > 198.51.100.69.8080: Flags [S], seq 1989945633, win 64240, options [mss 1460,sackOK,TS val 215146033 ecr 0,nop,wscale 7], length 0
22:23:03.084832 IP 198.51.100.69.8080 > 198.51.100.133.53054: Flags [S.], seq 1545215242, ack 1989945634, win 65160, options [mss 1460,sackOK,TS val 36297339 ecr 215146033,nop,wscale 7], length 0
22:23:03.084855 IP 198.51.100.133.53054 > 198.51.100.69.8080: Flags [.], ack 1, win 502, options [nop,nop,TS val 215146035 ecr 36297339], length 0
[node-1]$ command -v bpftool >/dev/null || { B=$(crictl ps -q --name calico-node); crictl exec $B bpftool cgroup tree 2>/dev/null; } | grep -iE "calico|connect" | head -5; tc filter show dev eth0 ingress 2>/dev/null | head -3; tc filter show dev $(ip route | grep -oE "cali[0-9a-f]+" | head -1) ingress | head -3
431      cgroup_inet4_connect multi           calico_connect_v4                
435      cgroup_inet6_connect multi           calico_connect_v46                
```

对比上一课的抓包就能看出差别：上一课在 client 网卡上看到的第一个包目的地址还是 ClusterIP，过了宿主机才被改成 Pod 地址；而这里在 client 自己的网卡上，第一个 SYN 包的目的地址就已经是 198.51.100.69.8080。

原因在最后两行输出里：Calico 把 `calico_connect_v4` 挂在了 `cgroup_inet4_connect` 钩子上。

当 curl 调用 `connect` 系统调用传入 203.0.113.80:80 时，内核还没组出 TCP 包，eBPF 程序就查映射表把套接字的目标地址改成了 198.51.100.69:8080。

此后这条连接上的所有包从头到尾都是直接发给 Pod 的普通包，不用在协议栈里逐个做 DNAT 和反向翻译。

那从集群外面进来的流量怎么办？外部请求不会在本机调用 connect。上面最后两行 `tc filter show` 输出为空（实验只抓了本机发起的连接），按 Calico 官方文档说明，集群外进来的流量由挂在网卡 tc 层的 eBPF 程序负责查表并改写地址。

把四种实现放在一起对照，各自的位置、版本状态与值班排查命令就能对上号。

遇到 missing-rule 值班怀疑某台节点缺规则时，先 `curl http://127.0.0.1:10249/proxyMode` 看当前用的是哪一种，再去对应的工具里查，否则在 nftables 或 eBPF 集群里看到 `iptables-save` 是空的，会误以为规则丢了。

| 实现 | 查找方式 | 选后端算法 | 改写位置 | 版本状态与排查命令 |
| --- | --- | --- | --- | --- |
| iptables | 线性链表逐条比对 | 递进概率随机（1/n） | Netfilter nat 表 | v1.34 默认；`iptables-save -t nat` |
| nftables | 哈希映射表（vmap） | `numgen random mod N` | Netfilter nft 表 | v1.33 起稳定（需内核 ≥5.13）；容器内 `nft list map ip kube-proxy service-ips` |
| IPVS | 内核哈希表 | 轮询（rr）、最少连接等 | `kube-ipvs0` + IPVS 钩子 | v1.34 可用，v1.35 起弃用；`ipvsadm -Ln` |
| eBPF | 内核 eBPF Map | 插件实现 | `cgroup_inet4_connect`（及网卡 tc） | 由 Calico/Cilium 提供；`calico-node -bpf nat dump` |

下面这张互动图把一个发往 `203.0.113.80:80` 的请求放进四种实现里，你可以切换实现逐步看它怎样查表、怎样选后端，以及后端消失后老连接的命运。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/service-dataplane)

## 总结

同样是把 ClusterIP 换成某个 Pod 的地址，四种实现的查法各不相同。iptables 用链表逐条比对并按 1/3、1/2、1 概率分流，规模大了会拖慢建连和规则同步。

nftables 和 IPVS 都改成了哈希查表，其中 IPVS 已在 v1.35 弃用且切回 iptables 会留残留。eBPF 则前移到 connect 系统调用，在包还没离开 Pod 时就把目的地址换好。

无论选哪一种，分流都只在建连接那一刻做一次，后端摘除或断电都不会把老连接迁走。

不过，这两课我们一直直接往 203.0.113.80 这样的数字地址发请求。写业务代码时没人会写死一串 IP，大家写的是短名字 notes 或外部域名 www.example.com。

这个名字是怎样变成 IP 地址的，为什么查一次外部域名会发 8 个包，又为什么偶尔恰好卡住 5 秒？下一课我们拆开 DNS。

## 换个地方想一想

某集群有 4000 个 Service，使用默认 iptables 模式。运维为了排查一个 Service 的访问延迟，在某节点上直接 curl 一个本机 Pod 的 IP，发现新建 TCP 连接也比空集群慢了上百微秒。最合理的原因是什么？

1. 本机 Pod 之间通信必须先绕到 kube-proxy 进程转发
2. 新连接的首包都要进入 KUBE-SERVICES 链从头逐条比对，直连 Pod IP 匹配不上任何 Service，只能把数千条规则全比完才能离开
3. iptables 给每个 Pod IP 都生成了 4000 条独立链

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

kube-proxy 从不转发数据包。在 iptables 模式下，所有新建连接的首包都要穿过 KUBE-SERVICES 链；排在靠前的 Service 命中就跳走，直连 Pod IP 一条也不中，反而要走完最长的比对路径。换成基于哈希表的 nftables 或 eBPF 后，这一开销与 Service 数量无关。

</details>

## 来源

2026-12-26 实测。iptables、nftables 与 IPVS 部分来自同一次会话（02:03:10 至 02:11:07，Linux 5.14，Kubernetes v1.34.10，flannel VXLAN）；eBPF 部分为另一次独立会话（2026-12-25 22:22:45 至 22:23:36，换装 Calico v3.31.7 eBPF，Pod 名字与地址不同）。全部地址均为文档网段真实值。源码引自 Kubernetes v1.34.10。

- [Virtual IPs and Service Proxies (v1.34)](<https://v1-34.docs.kubernetes.io/docs/reference/networking/virtual-ips/>)：kube-proxy 的 iptables、nftables、IPVS 模式说明
- [Virtual IPs and Service Proxies (IPVS deprecation)](<https://kubernetes.io/docs/reference/networking/virtual-ips/#proxy-mode-ipvs>)：IPVS 在 v1.35 弃用及移除计划
- [Kubernetes v1.34.10 iptables proxier.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/proxy/iptables/proxier.go#L500-L502>)：iptables 随机概率计算与规则生成源码
- [Kubernetes v1.34.10 nftables proxier.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/proxy/nftables/proxier.go#L682-L688>)：nftables 使用 vmap 查表与 numgen 选后端的源码
- [Kubernetes v1.34.10 server\_linux.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/cmd/kube-proxy/app/server_linux.go#L420-L440>)：kube-proxy 切换模式时的残留清理逻辑
- [Calico About eBPF](<https://docs.tigera.io/calico/3.31/about/kubernetes-training/about-ebpf>)：Calico eBPF 在 connect 时与网卡层处理 Service 流量的说明

## 相关的值班

- [清晨一批节点接连失联，新补的节点却没事](missing-rule.md)

上一篇：[Service：给一群会变的 Pod 一个不变的地址](service-path.md) · 下一篇：[DNS：名字怎样变成地址](dns-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
