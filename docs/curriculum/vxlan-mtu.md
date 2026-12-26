# 跨主机网络：VXLAN 与 MTU

<a id="vxlan-小包能通大包为何卡住"></a>
<a id="步骤-1列出两层路径"></a>
<a id="步骤-2计算封装预算"></a>
<a id="步骤-3限定故障条件"></a>
<a id="步骤-4找尺寸边界"></a>
<a id="步骤-5再验证业务"></a>
<a id="转发与控制映射"></a>
<a id="mtu-与-pmtu-的证据差别"></a>

第六部分 让应用互相找得到

物理网络只认识节点的 IP，不认识 Pod 的地址。跨主机的包怎样原封不动穿过机房网络，为什么 ping 得通、小请求也通，大一点的网页却会一直卡住？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/vxlan-mtu) · 约 19 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课末尾，node-3 上的 client 直接访问了 node-2 上的 notes，源地址和目的地址都是 Pod 自己的 IP，中间没做过地址转换。同时抓包里留了一个线索：TCP 握手里的 `mss 1410` 比常见的 1460 小了 50 个字节。

先想一个问题。机房里的物理交换机和路由器只认识节点地址 192.0.2.11 和 192.0.2.12，根本没听说过 198.51.100.10 这个 Pod 网段。一个带着 Pod 源地址和目的地址的包，是怎么安然穿过物理网络的？

## 装进信封寄过去：同一个包的三次抓包

办法很朴素：既然物理网络只认识节点地址，那就把 Pod 的整个以太网帧当成普通数据，塞进一个「192.0.2.11 发给 192.0.2.12」的 UDP 包里寄出去。到了对端，拆开信封，把原封不动的 Pod 帧交上去。

这种在现有网络之上再叠一层虚拟网络的思路，叫做 Overlay，即覆盖网络。把内层以太网帧装进外层 UDP 的这套标准协议，叫做 VXLAN。

负责装信封和拆信封的那块虚拟网卡叫做 VTEP，即隧道端点。本集群里它叫 `flannel.1`，后面的数字 1 是虚拟网络编号 VNI，用来区分不同隧道。

我们在集群里放两个 Pod：client 在 node-1，地址 198.51.100.10；notes 在 node-2，地址 198.51.100.92。让 client ping 一次 notes，同时在 node-1 的三块网卡 `cni0`、`flannel.1`、`eth0` 上抓同一个包。

```console
[node-1]$ kubectl exec client -- ping -c 1 $(kubectl get pod notes -o jsonpath="{.status.podIP}") > /dev/null; echo "exit=$?"
exit=0
[node-1]$ for d in cni0 flannel.1 eth0; do echo "--- $d"; cat cap-$d.txt; done
--- cni0
21:51:08.482357 f2:c3:48:c9:40:24 > e6:1e:27:c4:73:fe, ethertype IPv4 (0x0800), length 98: (tos 0x0, ttl 64, id 57332, offset 0, flags [DF], proto ICMP (1), length 84)
    198.51.100.10 > 198.51.100.92: ICMP echo request, id 5, seq 0, length 64
--- flannel.1
21:51:08.482381 d2:50:49:37:1c:05 > 6a:28:a4:d2:ac:a7, ethertype IPv4 (0x0800), length 98: (tos 0x0, ttl 63, id 57332, offset 0, flags [DF], proto ICMP (1), length 84)
    198.51.100.10 > 198.51.100.92: ICMP echo request, id 5, seq 0, length 64
--- eth0
21:51:08.482437 02:00:00:00:02:11 > 02:00:00:00:02:12, ethertype IPv4 (0x0800), length 148: (tos 0x0, ttl 64, id 38072, offset 0, flags [none], proto UDP (17), length 134)
    192.0.2.11.34127 > 192.0.2.12.8472: VXLAN, flags [I] (0x08), vni 1
d2:50:49:37:1c:05 > 6a:28:a4:d2:ac:a7, ethertype IPv4 (0x0800), length 98: (tos 0x0, ttl 63, id 57332, offset 0, flags [DF], proto ICMP (1), length 84)
    198.51.100.10 > 198.51.100.92: ICMP echo request, id 5, seq 0, length 64
```

三次抓包里内层 IP 的 `id` 都是 57332，是同一个包。沿着网卡看它的变化：

- 在 `cni0` 上，它刚从 client 出来，源和目的都是 Pod 地址，TTL 是 64，整帧长 98 字节。
- 进了 `flannel.1`，经过一次宿主机路由转发，TTL 减到 63，MAC 地址换成了两端隧道网卡的 MAC。
- 到了物理网卡 `eth0`，外面套了一层新信封：192.0.2.11 发给 192.0.2.12，目的端口是 UDP 8472（RFC 7348 标准端口是 4789，flannel 沿用了 Linux 内核旧默认值 8472），写着 `vni 1`。信封里面就是刚才那 98 字节的内层帧，一个字节都没改。整帧长度从 98 涨到 148，正好多了 50 字节。

路上的物理交换机和路由器只看最外层，以为这是两台节点在用 UDP 通信。

顺便提一下历史：flannel 最早的 UDP 模式是把包从内核拷贝给用户态 flannel 进程封包再交回内核，每个包要多跨两次用户态边界。换成内核自带的 VXLAN 后，封包拆包全在内核里一次完成，flannel 从 v0.29.0 起已经弃用 UDP 模式。

## 三张表：节点怎么知道把信封寄给谁

包进了 `flannel.1` 以后，node-1 必须依次回答三个问题：198.51.100.92 归哪台机器管？那台机器隧道网卡的 MAC 是什么？外层 UDP 信封该寄到哪个节点 IP？

在 node-1 上同时查路由表、邻居表和转发表，再对照 Node 对象上的注解。

```console
[node-1]$ P=$(kubectl get pod notes -o jsonpath="{.status.podIP}"); echo "Pod $P"; echo "--- 路由表：下一跳是谁"; ip route get $P; ip route show dev flannel.1; echo "--- 邻居表：下一跳的 MAC"; ip neigh show dev flannel.1; echo "--- 转发表 FDB：这个 MAC 在哪台机器"; bridge fdb show dev flannel.1
Pod 198.51.100.92
--- 路由表：下一跳是谁
198.51.100.92 via 198.51.100.64 dev flannel.1 src 198.51.100.0 uid 0 
    cache 
198.51.100.64/26 via 198.51.100.64 proto 77 onlink 
198.51.100.128/26 via 198.51.100.128 proto 77 onlink 
--- 邻居表：下一跳的 MAC
198.51.100.64 lladdr 6a:28:a4:d2:ac:a7 PERMANENT 
198.51.100.128 lladdr 36:8a:81:48:46:4c PERMANENT 
--- 转发表 FDB：这个 MAC 在哪台机器
36:8a:81:48:46:4c dst 192.0.2.13 self permanent
6a:28:a4:d2:ac:a7 dst 192.0.2.12 self permanent
[node-1]$ kubectl get nodes -o json | jq -r ".items[] | [.metadata.name, .spec.podCIDR, .metadata.annotations[\"flannel.alpha.coreos.com/public-ip\"], (.metadata.annotations[\"flannel.alpha.coreos.com/backend-data\"] | fromjson | .VtepMAC)] | @tsv"
node-1	198.51.100.0/26	192.0.2.11	d2:50:49:37:1c:05
node-2	198.51.100.64/26	192.0.2.12	6a:28:a4:d2:ac:a7
node-3	198.51.100.128/26	192.0.2.13	36:8a:81:48:46:4c
```

把三张表连起来念，就是整套查表路径：

- 路由表告诉内核：去 198.51.100.64/26，下一跳是 198.51.100.64（node-2 上 `flannel.1` 的地址），从 `flannel.1` 发出去。`onlink` 的意思是不用检查它是不是同一网段，直接当成直连的邻居。
- 邻居表告诉内核：198.51.100.64 的 MAC 是 `6a:28:a4:d2:ac:a7`，用来填内层以太网头的目的 MAC。
- 转发表 FDB 告诉 `flannel.1`：找 `6a:28:a4:d2:ac:a7` 时，把外层 UDP 信封寄给节点地址 192.0.2.12。

注意邻居表和转发表里全写着 `PERMANENT`，而且 `flannel.1` 建的时候开了 `nolearning` 参数。它们不是靠广播 ARP 或监听流量学来的，而是每台节点上的 flannel 进程把自己的节点 IP 和 `VtepMAC` 写进 Node 对象注解，再读回其他节点的注解，替内核把三张表一条条填好。

<strong>数据包全程在内核里转发，不经过 flannel 进程；flannel 只负责填表。</strong>

为了验证缺了哪一张表会怎么坏，我们转到独立的 lab 机器上，用 Network Namespace 模拟两台主机 h1 和 h2，中间用网桥 sw 当交换机。h1 沿用 192.0.2.11 带 pod-1（198.51.100.2），h2 沿用 192.0.2.12 带 pod-2（198.51.100.66）。手工建的网卡 MAC 是自己指定的 `02:00:00:00:0f:01` 和 `02`，与真实集群不同。

我们用 `build.sh` 搭好两台主机（其中 h1 的 `cni0` 网关地址是 `198.51.100.1`），用 `vtep.sh` 建出 `flannel.1`，但不填任何表。

接着一张一张往里加，每次加完都从 pod-1 ping 一次 pod-2。命令里 `-n h1` 表示在 h1 空间执行，`-W 1` 表示等 1 秒超时。

```console
[lab]$ ./vtep.sh; ip netns exec pod-1 ping -c 1 -W 1 198.51.100.66 | sed -n 2p
From 198.51.100.1 icmp_seq=1 Destination Net Unreachable
[lab]$ ip -n h1 route add 198.51.100.64/26 via 198.51.100.64 dev flannel.1 onlink; ip -n h2 route add 198.51.100.0/26 via 198.51.100.0 dev flannel.1 onlink; echo "填了路由："; ip netns exec pod-1 ping -c 1 -W 2 198.51.100.66 | sed -n "2p;4,5p"; ip -n h1 neigh show dev flannel.1
填了路由：

1 packets transmitted, 0 received, 100% packet loss, time 0ms

198.51.100.64 INCOMPLETE 
[lab]$ ip -n h1 neigh replace 198.51.100.64 lladdr 02:00:00:00:0f:02 dev flannel.1; ip -n h2 neigh replace 198.51.100.0 lladdr 02:00:00:00:0f:01 dev flannel.1; echo "再填邻居："; ip netns exec pod-1 ping -c 1 -W 1 198.51.100.66 | sed -n "2p;4,5p"; ip -s -n h1 link show flannel.1 | tail -2
再填邻居：

1 packets transmitted, 0 received, 100% packet loss, time 0ms

    TX:  bytes packets errors dropped carrier collsns           
             0       0      0       5       0       0 
[lab]$ bridge -n h1 fdb append 02:00:00:00:0f:02 dev flannel.1 dst 192.0.2.12; bridge -n h2 fdb append 02:00:00:00:0f:01 dev flannel.1 dst 192.0.2.11; echo "再填 FDB："; ip netns exec pod-1 ping -c 1 -W 1 198.51.100.66 | sed -n 2p
再填 FDB：
64 bytes from 198.51.100.66: icmp_seq=1 ttl=62 time=0.135 ms
```

每缺一张表，症状都不一样。没路由时网关立刻回 `Destination Net Unreachable`；有路由没邻居时，邻居表停在 `INCOMPLETE`。

有邻居没 FDB 时，包交到了 `flannel.1` 却找不到寄往哪台机器，`TX dropped` 计数器涨起来。这里的 5 个丢包里包含前一步的 ARP 探测包。Linux v5.14 内核里查不到转发表项的源码只有这几行：

`drivers/net/vxlan.c:2927-2949`（Linux v5.14，节选）

```c
	f = vxlan_find_mac(vxlan, eth->h_dest, vni);
...
	if (f == NULL) {
		f = vxlan_find_mac(vxlan, all_zeros_mac, vni);
		if (f == NULL) {
			dev->stats.tx_dropped++;
			kfree_skb(skb);
			return NETDEV_TX_OK;
		}
	}
```

用内层目的 MAC 查表，查不到也没有全零兜底项，直接 `tx_dropped++` 并释放数据包。三张表补齐之后，ping 立刻通了。

## 50 字节的开销与 MTU

现在来算那 50 个字节。以太网的 MTU 是最大传输单元，通常是 1500 字节，它限制的是 IP 包的最大长度，不含最外层以太网头。

把 VXLAN 封完包后的外层 IP 包拆开，里面多塞了四段头：外层 IP 头 20 字节、外层 UDP 头 8 字节、VXLAN 头 8 字节、内层以太网头 14 字节，加起来正好 50 字节。内核头文件 `include/net/vxlan.h` 里直接写成了常量 `VXLAN_HEADROOM (20 + 8 + 8 + 14)`。

物理网卡最多发 1500 字节的外层 IP 包，扣掉 50 字节信封，内层 IP 包最多只能装 1450 字节。建完 `flannel.1` 时，内核已经自动把 `flannel.1` 的 MTU 设成了 1450，可手工建的 pod-1 网卡默认还是 1500。

我们在 pod-1 里用 `ping -M do -s <数据长度>` 踩一下边界。`-M do` 表示在 IP 头里打上 DF 不许分片标记；加上 20 字节 IP 头和 8 字节 ICMP 头，数据 1422 字节对应的 IP 包正好 1450，1423 对应 1451。

```console
[lab]$ for n in 1422 1423; do echo "数据 $n 字节，IP 包 $((n + 28)) 字节："; ip netns exec pod-1 ping -c 1 -W 1 -M do -s $n 198.51.100.66 2>&1 | sed -n 2p; done
数据 1422 字节，IP 包 1450 字节：
1430 bytes from 198.51.100.66: icmp_seq=1 ttl=62 time=0.096 ms
数据 1423 字节，IP 包 1451 字节：
From 198.51.100.1 icmp_seq=1 Frag needed and DF set (mtu = 1450)
```

1450 字节顺利通过，多出 1 字节就被本机网关 198.51.100.1 拦下，并回了一条 ICMP 消息：`Frag needed and DF set (mtu = 1450)`。

收到这条提醒以后，pod-1 的内核会把 `mtu 1450` 记进通往 198.51.100.66 的路由缓存里。紧接着再发 1500 字节的大包，内核还没把包送出门就直接本地报错。

这套撞墙收到提醒、记住较小 MTU、以后按新尺寸发的机制，叫做路径 MTU 发现，简写 PMTUD。

```console
[lab]$ ip netns exec pod-1 ping -c 2 -i 0.3 -W 1 -M do -s 1472 198.51.100.66 | sed -n 2,3p; ip -n pod-1 route get 198.51.100.66; ip -n pod-1 route flush cache
ping: local error: message too long, mtu=1450
ping: local error: message too long, mtu=1450

--- 198.51.100.66 ping statistics ---
198.51.100.66 via 198.51.100.1 dev eth0 src 198.51.100.2 uid 0 
    cache expires 598sec mtu 1450 
```

## PMTUD 黑洞：ping 通、小包通，大包永远卡住

路径 MTU 发现有一个前提：路上那个「门太窄」的节点，得肯回一条 ICMP 告诉你门有多宽。

真实机房和云环境里，这个前提经常不成立。防火墙可能拦掉了 ICMP，或者云底座网络自己又套了一层封装，导致物理链路实际只收得下 1450 字节，而二层交换机遇到超长帧直接静默扔掉，不会回任何消息。

我们在 lab 上复现这个故障：把 Pod 和隧道网卡都按 1450 配好，但把交换机接 h2 的口 `port2` 的 MTU 改成 1450。这意味着里面装不下 1450 加 50 等于 1500 的 VXLAN 包。

然后在 pod-2 上跑一个 HTTP 服务，`/5` 返回 5 字节正文，`/20000` 返回 20000 字节正文。

```console
[lab]$ ip -n sw link set port2 mtu 1450; ip -n sw -o link show port2 | grep -o "port2.*mtu [0-9]*" 
port2@if2: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1450
[lab]$ for n in 56 1372 1400; do echo "ping 数据 $n 字节："; ip netns exec pod-1 ping -c 1 -W 1 -M do -s $n 198.51.100.66 | sed -n "2p;4p"; done
ping 数据 56 字节：
64 bytes from 198.51.100.66: icmp_seq=1 ttl=62 time=0.109 ms
--- 198.51.100.66 ping statistics ---
ping 数据 1372 字节：
1380 bytes from 198.51.100.66: icmp_seq=1 ttl=62 time=0.061 ms
--- 198.51.100.66 ping statistics ---
ping 数据 1400 字节：

1 packets transmitted, 0 received, 100% packet loss, time 0ms
```

先猜一下：现在从 pod-1 分别用 curl 请求 pod-2 的 `/5`（返回 5 字节）和 `/20000`（返回 20000 字节），5 秒超时，各自会看到什么结果？

1. 两个请求都会直接连不上，超时返回 000
2. `/5` 正常返回 200 和 5 字节；`/20000` 拿到状态码 200，但收到 0 字节正文，5 秒后超时
3. 两个请求都能成功，TCP 会自动把大包切小重试

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

TCP 握手、GET 请求和 115 字节的 HTTP 响应头都很小，能顺利穿过 1450 的链路，所以 curl 拿到了 200 状态码。但两端网卡 MTU 都是 1450，扣掉 20 字节 IP 头、20 字节 TCP 头和 12 字节时间戳选项，每个 TCP 大段最多装 1398 字节正文：装满后整包顶满 1450，套上 50 字节外壳变成 1500，撞上 1450 的窄链路被静默丢弃，又没人回 ICMP 提醒，发送端只能反复重传同一个大段直到超时。

</details>

看实测结果和用 `seg.py` 把抓包整理出的每段尺寸（1450 的 MTU 扣掉 20 字节 IP 头、20 字节 TCP 头和 12 字节时间戳选项，每段正文正好顶满 1398 字节）：

```console
[lab]$ C="ip netns exec pod-1 curl -s -m 5 -o /dev/null -w %{http_code}:%{size_download}字节:%{time_total}秒\n"; echo "小回答："; $C http://198.51.100.66:8080/5; echo "大回答："; $C http://198.51.100.66:8080/20000
小回答：
200:5字节:0.001482秒
大回答：
200:0字节:5.000138秒
[lab]$ python3 seg.py < cap2.txt
 0.000  对方 → notes  [S]  seq 1008598178   数据 0 字节
 0.000  notes → 对方  [S.]  seq 3081405638   数据 0 字节
 0.000  对方 → notes  [.]  seq -            数据 0 字节
 0.000  对方 → notes  [P.]  seq 1:88         数据 87 字节
 0.000  notes → 对方  [.]  seq -            数据 0 字节
 0.001  notes → 对方  [P.]  seq 1:116        数据 115 字节
 0.001  对方 → notes  [.]  seq -            数据 0 字节
 0.001  notes → 对方  [.]  seq 116:1514     数据 1398 字节
...
 0.213  notes → 对方  [.]  seq 116:1514     数据 1398 字节
 0.621  notes → 对方  [.]  seq 116:1514     数据 1398 字节
 1.485  notes → 对方  [.]  seq 116:1514     数据 1398 字节
```

<strong>普通 ping 默认只有 84 字节，它通绝不代表网络没问题。</strong> 遇到能连上、能拿到响应头、正文卡死的现象，第一反应就该用 `ping -M do -s` 逐级试探 MTU。

这种包被静默丢弃、发送端始终以为路径 MTU 还是 1450 的现象，叫做 PMTUD 黑洞。在 pod-2 上用 `ss -tin` 查看连接内部状态，会看到 `pmtu:1450` 纹丝不动，`backoff` 已经翻倍到 5 和 6，重传间隔 `rto` 拉长到了几秒。

## 两种修法与边界

知道了病因，修法有两个。第一种是根治：把 Pod 网卡的 MTU 调小到 1400，这样套上 50 字节后刚好 1450。

TCP 建连接时会在 SYN 里通告自己的 MSS，也就是单段最大载荷，等于 MTU 减 40 字节 IP 与 TCP 头，带时间戳选项时再减 12。网卡 MTU 对了，握手那一刻尺寸就谈妥了。

第二种是折中办法：不动容器网卡，在宿主机的 `forward` 钩子上放一条 `nftables` 规则 `clamp.nft`，专门把经过的 TCP SYN 包里的 MSS 强行改小成 1360：

```text
# 转发经过本机的 TCP 握手包，把里面声明的「我一段最多收多少」改小成 1360
table ip fix {
  chain clamp {
    type filter hook forward priority mangle
    tcp flags syn tcp option maxseg size set 1360
  }
}
```

```console
[lab]$ for i in 1 2; do ip -n pod-$i link set eth0 mtu 1400; done; echo "把 Pod 的 MTU 调到 1400："; ip netns exec pod-1 curl -s -m 5 -o /dev/null -w "%{http_code} %{size_download} 字节 %{time_total} 秒\n" http://198.51.100.66:8080/20000; for i in 1 2; do ip -n pod-$i link set eth0 mtu 1450; done
把 Pod 的 MTU 调到 1400：
200 20000 字节 0.001359 秒
[lab]$ for i in 1 2; do ip netns exec h$i nft -f clamp.nft; done; echo "只在主机上改写 MSS："; ip netns exec pod-1 curl -s -m 5 -o /dev/null -w "%{http_code} %{size_download} 字节 %{time_total} 秒\n" http://198.51.100.66:8080/20000; echo "ping 不受 MSS 管："; ip netns exec pod-1 ping -c 1 -W 1 -M do -s 1400 198.51.100.66 | sed -n "4p"
只在主机上改写 MSS：
200 20000 字节 0.001359 秒
ping 不受 MSS 管：
1 packets transmitted, 0 received, 100% packet loss, time 0ms
```

两种修法都让 20000 字节的 HTTP 在 1.4 毫秒内完成了。但差别也很明显：改写 MSS 只救得了需要握手的 TCP，对 ICMP、UDP 这类没有 SYN 握手的协议毫无作用。

真正干净的修法，还是让 CNI 从一开始就把 Pod 网卡的 MTU 配成实际底层链路减去 50 字节。

下面这张互动图把 VXLAN 封包的三张表查表、50 字节头结构，以及链路收窄后的 PMTUD 黑洞与调小 Pod MTU 演示做在一起：先点「下一步」看套信封过程，再切上方「过门（对比链路 MTU）」对比小包、大包与降到 1400 后的变化。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/vxlan-mtu)

## 总结

物理网络不认识 Pod 地址，内核通过 `flannel.1` 查路由表、邻居表和 FDB 三张表，把内层帧装进外层 UDP 8472 寄往对端节点，而这三张表全由 flannel 进程照 Node 注解填好。

封包带来的 50 字节开销把可用 MTU 压到了 1450。一旦底层链路更窄且静默丢包，就会落入小包通、大包卡死的 PMTUD 黑洞。

不过封包要背 50 字节的头，还要做封装和解封装。如果两台节点本来就接在同一台交换机下、二层直接可达，能不能干脆不装信封，直接把 Pod 的包原样送过去？flannel 源码注释里顺带提过一个 `directRouting` 选项，正是下一课要讲的不封包方案。

## 换个地方想一想

某集群跑在底层 MTU 为 1450 的云网络上，集群里的 VXLAN 插件仍按默认把 Pod 网卡 MTU 配成 1450。排障时同事发现跨节点 ping 得通、访问健康检查接口返回 200，但拉取 20 KB 的列表接口总是超时且收不到正文。下面哪项解释最准确？

1. VXLAN 隧道丢包率高，需要把 flannel 进程重启
2. 1450 字节的内层包套上 50 字节 VXLAN 头后达到 1500，超过云网络 1450 上限被静默丢弃，形成 PMTUD 黑洞；应把 Pod MTU 调小到 1400
3. flannel 进程只转发小包，大包被进程内存限制拦截

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

flannel 进程不转发数据，重启进程无济于事。根本原因是底层链路 1450 扣掉 50 字节封装头后内层最多 1400；健康检查和 ping 包很小能通过，20 KB 响应里的 1398 字节 TCP 段封装后超过 1450 被静默丢弃。

</details>

## 来源

2026-12-25 实测，同一次会话（21:51:02 至 21:51:54）；集群使用 flannel v0.29.0 VXLAN，手工实验在 lab 上以 Network Namespace 模拟 h1、h2（沿用 192.0.2.11/12 与 198.51.100.0/24 文档网段，MAC 与集群不同）。源码引自 Linux v5.14 与 flannel v0.29.0。

- [RFC 7348: VXLAN](<https://www.rfc-editor.org/rfc/rfc7348>)：VXLAN 封包格式（第 5 节）及不分片要求（第 4.3 节）
- [Flannel Backends](<https://github.com/flannel-io/flannel/blob/v0.29.0/Documentation/backends.md#udp>)：Flannel VXLAN 与 UDP 模式弃用说明
- [Flannel vxlan.go](<https://github.com/flannel-io/flannel/blob/v0.29.0/pkg/backend/vxlan/vxlan.go#L42-L54>)：Flannel 静态写入路由、ARP 与 FDB 三张表的设计注释
- [Linux v5.14 vxlan.c](<https://github.com/torvalds/linux/blob/v5.14/drivers/net/vxlan.c#L2927-L2949>)：VXLAN 查 FDB 表失败直接计数丢包的内核源码
- [Linux v5.14 vxlan.h](<https://github.com/torvalds/linux/blob/v5.14/include/net/vxlan.h#L330-L331>)：VXLAN 50 字节封装开销 VXLAN\_HEADROOM 定义

上一篇：[CNI：Pod 的网络是谁接的](cni-ipam.md) · 下一篇：[不封包的方案：直接路由与 BGP](cni-routing.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
