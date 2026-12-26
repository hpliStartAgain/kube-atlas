# 不封包的方案：直接路由与 BGP

第六部分 让应用互相找得到

每发一个包都要套 50 字节信封，能不能不封包？两台节点直接写路由需要什么前提，机器多了靠谁自动传话，Calico 的假网关 169.254.1.1 又是怎么工作的？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cni-routing) · 约 18 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们看到，VXLAN 为了让 Pod 的包穿过物理网络，每个包都要多背 50 字节信封，还得把可用 MTU 压低到 1450。

可如果两台节点本来就接在同一台交换机下面呢？还记得第四部分讲网桥时那条规律吗：二层交换机转发只看 MAC 地址，根本不关心里面的 IP 是谁。既然这样，只要让节点把目的 MAC 写成对端节点的网卡 MAC，包不就能原样走过去，一个多余字节都不用加？

## 下一跳就是宿主机：不封包的前提

我们还是在 lab 上用 Network Namespace 搭一套实验网络。脚本 `build.sh` 建出两台接在同一台交换机 sw 上的主机 h1 和 h2，地址分别是 192.0.2.11 和 192.0.2.12。

交换机连着一台路由器 r，左侧 192.0.2.1，右侧 192.0.2.129，路由器另一侧是另一个机柜的主机 h3，地址 192.0.2.213。三台主机各自带着一个 Pod 网段：h1 管 198.51.100.0/26，h2 管 198.51.100.64/26，h3 管 198.51.100.128/26。

先试同交换机上的 h1 和 h2。刚建好时 pod-1 ping 不通 pod-2，因为 h1 不认识 198.51.100.64/26。我们在两边各加一条普通路由，把下一跳 `via` 直接写成对方宿主机的 IP，再抓包并测一个 1480 字节的大 ping，加上 20 字节 IP 头正好 1500。

```console
[lab]$ ip -n h1 route add 198.51.100.64/26 via 192.0.2.12; ip -n h2 route add 198.51.100.0/26 via 192.0.2.11; ip -n h1 route; ip netns exec pod-1 ping -c 1 -W 1 198.51.100.66 | sed -n 2p
default via 192.0.2.1 dev eth0 
192.0.2.0/25 dev eth0 proto kernel scope link src 192.0.2.11 
198.51.100.0/26 dev cni0 proto kernel scope link src 198.51.100.1 
198.51.100.64/26 via 192.0.2.12 dev eth0 
64 bytes from 198.51.100.66: icmp_seq=1 ttl=62 time=0.098 ms
[lab]$ cat cap.txt; for h in h1 h2; do echo "$h eth0 $(ip netns exec $h cat /sys/class/net/eth0/address)"; done; sed -n 2p ping.txt
22:01:20.992952 86:8d:41:c8:7a:df > 4a:cd:8b:42:ef:29, ethertype IPv4 (0x0800), length 1514: 198.51.100.2 > 198.51.100.66: ICMP echo request, id 15061, seq 1, length 1480
h1 eth0 86:8d:41:c8:7a:df
h2 eth0 4a:cd:8b:42:ef:29
1480 bytes from 198.51.100.66: icmp_seq=1 ttl=62 time=0.086 ms
```

没有隧道网卡，也没有 50 字节头。抓包里外层 MAC 是 h1 和 h2 的物理口，里面原封不动是 Pod 的 198.51.100.2 发给 198.51.100.66，1500 字节的 IP 包完整通过。

flannel 里也有这种直接把对方节点当下一跳的模式，叫做 host-gw。

既然这么干净，为什么不所有集群都用直接路由？试一下路由器另一侧的 h3 就撞墙了。

```console
[lab]$ ip -n h1 route add 198.51.100.128/26 via 192.0.2.213; ip -n h1 route add 198.51.100.128/26 via 192.0.2.1; ip netns exec pod-1 ping -c 1 -W 1 198.51.100.130 | sed -n 2p
Error: Nexthop has invalid gateway.

[lab]$ ip netns exec r ip route; ip -n r route add 198.51.100.128/26 via 192.0.2.213; ip -n r route add 198.51.100.0/26 via 192.0.2.11; ip netns exec pod-1 ping -c 1 -W 1 198.51.100.130 | sed -n 2p
192.0.2.0/25 dev left proto kernel scope link src 192.0.2.1 
192.0.2.128/25 dev right proto kernel scope link src 192.0.2.129 
64 bytes from 198.51.100.130: icmp_seq=1 ttl=61 time=0.100 ms
```

想在 h1 上直接把下一跳写成 h3，内核当场拒收：`Nexthop has invalid gateway`。因为下一跳必须是在同一个二层网络里、伸手就能通过 ARP 问到 MAC 的直连邻居。

退一步把下一跳写成路由器 r 的 192.0.2.1，路由加得上，但 ping 依然没有回答，因为路由器 r 的表里只认识两段机器网段，不认识 Pod 网段。只有把路由器 r 自己也加上两条路由，才终于通了，TTL 变成 61。

这就是直接路由的硬门槛：<strong>节点必须在同一个二层网络，或者中间的物理路由器也归你管、肯学习 Pod 网段。</strong> 公有云的底层虚拟网络通常不让你改它的路由器，所以云上默认还是封包方案更省心。

## 让机器自己传话：BGP、邻居与撤回

就算都在同一个二层机房里，几十上百台节点总不能一台台手工 `ip route add`，新增节点、摘除节点时更是管不过来。

于是引入了 BGP，全称边界网关协议。在互联网上它用来在运营商之间交换路由。

在集群里它做的事情很简单：每台节点跑一个路由程序，和邻居建一条 TCP 连接，互相通告自己管着哪段 Pod 地址，邻居收到后自动写进内核路由表。

我们用 Calico 同款的路由程序 BIRD 来试。先看 h1 的 BIRD 配置，只要读懂最后一行：它说明自己是谁、邻居是谁。再启动 h2 的 BIRD，看 h1 路由表的变化。

配置后面的三行记录来自两个脚本：第一行是启动 h2 的时刻，后两行是一直盯着 h1 路由表的脚本记下的，它先开始盯，所以「没有这条路由」的时刻比启动还早半秒。配置里的 64512 是 AS，即自治系统编号，可以理解成组织编号，两边相同表示同一个组织内部。

```console
[lab]$ cat run/h1.conf; cat start.txt w.txt
router id 192.0.2.11;
filter pods { if net ~ 198.51.100.0/24 then accept; reject; }      # 只对外说 Pod 网段
protocol device { scan time 1; }
protocol direct { }                                               # 本机直连的网段，从这里得知自己的 Pod 网段
protocol static {  }
protocol kernel { scan time 1; import none; export where source != RTS_DEVICE && net ~ 198.51.100.0/24; }   # 学到的路由写进内核路由表
protocol bgp to_192_0_2_12 { local 192.0.2.11 as 64512; neighbor 192.0.2.12 as 64512; import all; export filter pods; hold time 9; keepalive time 3; connect retry time 2;  }
22:01:25.795  启动 h2 的 BIRD
22:01:25.290  （没有这条路由）
22:01:29.815  198.51.100.64/26 via 192.0.2.12 dev eth0 proto bird 
[lab]$ birdcl -s run/h1.ctl show protocols | grep -v BIRD; birdcl -s run/h1.ctl show route all for 198.51.100.66 | grep -v BIRD; ip -n h1 route; ip netns exec pod-1 ping -c 1 -W 1 198.51.100.66 | sed -n 2p
name     proto    table    state  since       info
device1  Device   master   up     22:01:25    
direct1  Direct   master   up     22:01:25    
static1  Static   master   up     22:01:25    
kernel1  Kernel   master   up     22:01:25    
to_192_0_2_12 BGP      master   up     22:01:29    Established   
198.51.100.64/26   via 192.0.2.12 on eth0 [to_192_0_2_12 22:01:29] * (100/0) [i]
	Type: BGP unicast univ
	BGP.origin: IGP
	BGP.as_path: 
	BGP.next_hop: 192.0.2.12
	BGP.local_pref: 100
default via 192.0.2.1 dev eth0 
192.0.2.0/25 dev eth0 proto kernel scope link src 192.0.2.11 
198.51.100.0/26 dev cni0 proto kernel scope link src 198.51.100.1 
198.51.100.64/26 via 192.0.2.12 dev eth0 proto bird 
64 bytes from 198.51.100.66: icmp_seq=1 ttl=62 time=0.061 ms
```

邻居状态变成 `Established`，表示连接建好并开始交换路由，这是线上排查 BGP 最先要看的词。h1 内核路由表里自动出现了 `proto bird` 标记的路由，和前面手写的那条完全一样。

<strong>BIRD 只负责写路由表，真正转发数据包的是 Linux 内核。</strong>

如果 h2 上新分出一段地址 198.51.100.192/28，不到一秒 h1 的路由表就会自动同步出现。可要是 h2 出故障了，这条错误路由会在 h1 上留多久？我们对比两种故障：强杀 h2 的 BIRD 进程，和直接把交换机上的 h2 网线设成 down。

```console
[lab]$ (./watch.sh h1 198.51.100.64/26 3 & sleep 1; echo "$(date +%T.%N | cut -c1-12)  杀掉 h2 的 BIRD"; kill -9 $(cat run/h2.pid); wait); ip netns exec h2 ping -c 1 -W 1 192.0.2.11 | sed -n 2p
22:01:36.552  198.51.100.64/26 via 192.0.2.12 dev eth0 proto bird 
22:01:37.546  杀掉 h2 的 BIRD
22:01:37.571  （没有这条路由）
64 bytes from 192.0.2.11: icmp_seq=1 ttl=64 time=0.070 ms
[lab]$ (./watch.sh h1 198.51.100.64/26 13 & sleep 1; echo "$(date +%T.%N | cut -c1-12)  拔掉 h2 的网线（交换机那一端）"; ip -n sw link set h2-eth0 down; wait)
22:01:45.135  198.51.100.64/26 via 192.0.2.12 dev eth0 proto bird 
22:01:46.129  拔掉 h2 的网线（交换机那一端）
22:01:54.595  （没有这条路由）
```

结果差别很大。杀掉 BIRD 进程时，h2 内核立刻关掉 TCP 连接，h1 在 25 毫秒内就撤掉了路由。此时 h2 机器本身还能 ping 通，但 Pod 路由已经没了。

为了避免升级或重启路由进程时引发断网，真实集群里会给 BIRD 加 `-R` 参数开启平滑重启，让对端宽限一小会儿。

而拔掉网线没有任何告别，h1 等了约 8.5 秒才撤掉路由。这是因为配置里把 `hold time` 调成了 9 秒，RFC 4271 建议的默认值是 90 秒。连续这么久收不到对方心跳才判定失联，这段空窗期里发往 h2 的包都会丢失。

## 全互联与路由反射器

现在把路由器 r 也加进来：让 h1、h2、h3 三台主机都只和路由器 r 建 BGP 邻居，互不直连。看看各自学到了什么。

先猜一下：h1、h2、h3 和路由器 r 的 AS 都是 64512，三台主机都只和 r 建了 BGP 邻居，且邻居状态全都是 Established。此时 h1 能从 r 那里学到 h2 和 h3 的 Pod 网段吗？

1. 能，r 会把自己学到的所有路由转告给其他邻居
2. 不能，同一个 AS 内部，从邻居学来的路由默认不再转告给另一个邻居
3. 能学到同交换机的 h2，学不到 h3

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

为了防止路由消息在同一个 AS 内部无限绕圈，BGP 规范（RFC 4271）规定同一个 AS 内学来的路由不准再转告给其他内部邻居。要让 r 代为转告，必须把它配置成路由反射器。

</details>

看实测验证：先用普通邻居（注意下面 `h1 学到的：` 一行下面是空的，紧跟着的三行是 `r` 上 `birdcl` 查出的邻居状态），再把 r 改成路由反射器（配置里加 `rr client`）。

```console
[lab]$ echo "r 学到的："; ip -n r route show proto bird; echo "h1 学到的："; ip -n h1 route show proto bird; birdcl -s run/r.ctl show protocols | grep BGP
r 学到的：
198.51.100.0/26 via 192.0.2.11 dev left 
198.51.100.64/26 via 192.0.2.12 dev left 
198.51.100.128/26 via 192.0.2.213 dev right 
198.51.100.192/28 via 192.0.2.12 dev left 
h1 学到的：
to_192_0_2_11 BGP      master   up     22:02:08    Established   
to_192_0_2_12 BGP      master   up     22:02:08    Established   
to_192_0_2_213 BGP      master   up     22:02:08    Established   
[lab]$ echo "r 改当反射器之后，h1 学到的："; ip -n h1 route show proto bird; birdcl -s run/h1.ctl show route all for 198.51.100.66 | grep -E "via|BGP"; for d in 66 130; do ip netns exec pod-1 ping -c 1 -W 1 198.51.100.$d | sed -n 2p; done
r 改当反射器之后，h1 学到的：
198.51.100.64/26 via 192.0.2.12 dev eth0 
198.51.100.128/26 via 192.0.2.1 dev eth0 
198.51.100.192/28 via 192.0.2.12 dev eth0 
198.51.100.64/26   via 192.0.2.12 on eth0 [to_192_0_2_1 22:02:15 from 192.0.2.1] * (100/0) [i]
	Type: BGP unicast univ
	BGP.origin: IGP
	BGP.as_path: 
	BGP.next_hop: 192.0.2.12
	BGP.local_pref: 100
	BGP.originator_id: 192.0.2.12
	BGP.cluster_list: 192.0.2.1
64 bytes from 198.51.100.66: icmp_seq=1 ttl=62 time=0.077 ms
64 bytes from 198.51.100.130: icmp_seq=1 ttl=61 time=0.064 ms
```

没有反射器时，r 学全了四段，h1 一条没学到。这就是默认全互联的由来：每台节点和其他所有节点两两建邻居。

3 台节点只要 3 对连接，100 台节点就是 4950 对，1000 台则是近 50 万对。因此 Calico 文档建议超过 100 节点左右就改用路由反射器。

注意反射器转告之后，h1 去 h2 的下一跳依然是 `192.0.2.12` 而不是 r。路由反射器只传路由消息，数据流量不经过它。去 h3 的下一跳写着 192.0.2.1，那是因为 r 恰好也是两段网络之间的路由器，本来就要从它那里过。

多出来的 `originator_id` 和 `cluster_list` 专门用来防止反射器之间绕圈。

## 32 位掩码与假网关：真实的 Calico

最后把刚才的零件全部接到真实集群里。前面我们用 `cni0` 网桥连着本机所有 Pod，还要在网桥上占掉一个网关 IP。Calico 走的是另一条路：连网桥都省了。

在 lab 上我们先手工复现 Calico 的单机接法：给 pod-x 配 `/32` 掩码 198.51.100.40/32，意思是我的网段里只有我自己。再把默认网关指到一个根本不存在的地址 169.254.1.1，并在宿主机那头网卡 `cali-x` 上打开内核开关 `proxy_arp=1`。

```console
[lab]$ ip netns exec pod-x ping -c 1 -W 1 198.51.100.66 | sed -n "2p;5p"; ip -n pod-x neigh; ip netns exec h1 sysctl -w net.ipv4.conf.cali-x.proxy_arp=1; ip netns exec h1 sysctl -qw net.ipv4.neigh.cali-x.proxy_delay=0; ip -n pod-x neigh flush all; ip netns exec pod-x ping -c 1 -W 1 198.51.100.66 | sed -n 2p; ip -n pod-x neigh; echo "cali-x 的 MAC $(ip netns exec h1 cat /sys/class/net/cali-x/address)"

169.254.1.1 dev eth0 INCOMPLETE 
net.ipv4.conf.cali-x.proxy_arp = 1
64 bytes from 198.51.100.66: icmp_seq=1 ttl=62 time=0.071 ms
169.254.1.1 dev eth0 lladdr 2a:e1:58:c8:e1:16 REACHABLE 
cali-x 的 MAC 2a:e1:58:c8:e1:16
```

没开 `proxy_arp` 时，pod-x 问「谁是 169.254.1.1」，宿主机不搭理。打开以后，宿主机替这个不存在的地址回答「是我」，把 `cali-x` 的 MAC 交给 pod-x。

因为网关地址从头到尾只用来换一个 MAC，根本不会写进 IP 包里，所以它是假的也照样通。

现在切换到一个独立会话：我们在同三台虚拟机上换装了 Calico v3.31.7 集群。Calico 自己把地址池按需切成 `/26` 块，不直接沿用 Node 的 `podCIDR`，所以 node-3 这次分到了 198.51.100.0/26。

我们在 node-3 看进程、在集群里起好 client 和 notes，再看 node-3 路由表，最后把 IPPool 改成 `ipipMode: Always` 看 IPIP 兜底。

```console
[node-3]$ ps -eo pid,args | grep -E "calico-node -|bird " | grep -v grep
   3390 calico-node -complete-startup
   3391 calico-node -allocate-tunnel-addrs
   3392 calico-node -monitor-addresses
   3393 calico-node -felix
   3394 calico-node -status-reporter
   3396 calico-node -confd
   3397 calico-node -monitor-token
   3560 bird -R -s /var/run/calico/bird.ctl -d -c /etc/calico/confd/config/bird.cfg
[node-1]$ kubectl apply -f pods.yaml >/dev/null; kubectl wait --for=condition=Ready pod/notes pod/client --timeout=60s >/dev/null; sleep 3; kubectl get pods -o wide
NAME     READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED NODE   READINESS GATES
client   1/1     Running   0          5s    198.51.100.0    node-3   <none>           <none>
notes    1/1     Running   0          5s    198.51.100.64   node-2   <none>           <none>
[node-3]$ ip route
default via 192.0.2.1 dev eth0 proto static metric 100 
192.0.2.0/24 dev eth0 proto kernel scope link src 192.0.2.13 metric 100 
198.51.100.0 dev cali0e8ee4fc632 scope link 
blackhole 198.51.100.0/26 proto bird 
198.51.100.64/26 via 192.0.2.12 dev eth0 proto bird 
198.51.100.128/26 via 192.0.2.11 dev eth0 proto bird 
```

Calico 容器里的三个主力分工明确：Felix 管本机，给每个本机 Pod 写一条 `/32` 路由指到 `cali…` 网卡，后面的网络策略规则也是它写；confd 把集群里的节点与邻居变化写成配置文件。

BIRD 把路由传给别的节点，还加了一条 `blackhole` 路由把本段里未分配的地址直接丢掉，防止包绕圈。因为每个 Pod 都是 `/32`，像 `198.51.100.0` 这种普通网段里不能用的地址也能直接分给 client。

要是遇到跨路由器、直接路由走不通的环境，Calico 还可以退回封包，用 IPIP 在原 IP 包外面再套一层 20 字节的节点 IP 头，出口换成虚拟隧道 `tunl0`，MTU 为 1480。

```console
[node-1]$ kubectl patch ippool.crd.projectcalico.org default-ipv4-ippool --type=merge -p "{\"spec\":{\"ipipMode\":\"Always\"}}"
ippool.crd.projectcalico.org/default-ipv4-ippool patched
[node-3]$ cat cap.txt; ip route | grep "via 192.0.2.1"; ip -d link show tunl0 | grep -oE "mtu [0-9]+|ipip"
22:11:37.968518 IP (tos 0x0, ttl 63, id 41305, offset 0, flags [DF], proto IPIP (4), length 104)
    192.0.2.13 > 192.0.2.12: IP (tos 0x0, ttl 63, id 11265, offset 0, flags [DF], proto ICMP (1), length 84)
    198.51.100.0 > 198.51.100.64: ICMP echo request, id 3, seq 0, length 64
default via 192.0.2.1 dev eth0 proto static metric 100 
198.51.100.64/26 via 192.0.2.12 dev tunl0 proto bird onlink 
198.51.100.128/26 via 192.0.2.11 dev tunl0 proto bird onlink 
mtu 1480
ipip
...
```

原包 84 字节变成了 104 字节，正好多了 20 字节外层 IP 头。把三种跨主机方案放在一张表里比较，选型取舍就清楚了。另外，Calico 还支持 `CrossSubnet` 模式：同网段走直接路由，跨网段才包 IPIP。

| 对比项 | 直接路由（BGP / host-gw） | IPIP | VXLAN |
| --- | --- | --- | --- |
| 每包额外开销 | 0 字节（MTU 1500） | 20 字节（MTU 1480） | 50 字节（MTU 1450） |
| 底层网络要求 | 同二层可达，或物理路由器参与学习 | 节点间 IP 互通且不拦协议号 4 | 节点间 UDP 8472 / 4789 互通 |
| 适用场景 | 自管机房交换机和路由器 | 混合机柜、部分跨子网 | 云上环境、底层网络不可控 |

下面这张互动图把同交换机直接路由、跨路由器受阻、BGP 反射器与 IPIP 兜底放进同一张拓扑里，你可以切换模式观察包头与路由变化。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/cni-routing)

## 总结

只要节点在同一二层，一条以对方宿主机为下一跳的路由就能让 Pod 报文零开销直达。

机器多了以后，靠 BIRD 用 BGP 自动传话、规模大了用路由反射器替节点转告，再用 `/32` 与 `proxy_arp` 省去本机网桥。遇到跨子网又管不了物理路由器时，退一步套上 20 字节的 IPIP 或 50 字节的 VXLAN。

到这里，集群里任意两个 Pod 无论隔了多少台机器都已经能直接互通了。可网络通了，并不代表这个 Pod 里的程序现在就能接流量。如果进程卡死、或者刚启动还没加载完，集群该怎么知道别往它这里派活？下一课我们来看探针。

## 换个地方想一想

在一个 200 台节点的 Calico BGP 集群里，运维把某台路由器配置成了路由反射器（RR），让所有节点都只和这台 RR 建 iBGP 邻居。两个同交换机节点 h1 和 h2 上的 Pod 互相通信时，数据包实际走哪条路？

1. 数据包全部先发给 RR，由 RR 转发到对端节点，所以 RR 很快成为带宽瓶颈
2. 数据包直接从 h1 的 eth0 发往 h2 的 eth0，RR 只负责传播路由，不在数据路径上
3. 同 AS 内 RR 不会转发路由，h1 和 h2 之间无法通信

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

路由反射器只解决控制面的路由通告问题（避免 200 台节点两两全互联），它通告给 h1 的下一跳依然是 h2 的节点 IP，所以同二层节点间的数据包直接点对点转发，不经过 RR。

</details>

## 来源

2026-12-25 实测。前面的路由实验在 lab 上以 Network Namespace 模拟 h1、h2、路由器 r 与 h3（22:01:16 至 22:02:22，BIRD v0.3.3+birdv1.6.8）；最后的 Calico 集群一节为另一次会话（22:11:12 至 22:12:17）在同三台虚拟机换装 Calico v3.31.7 集群后实测，Pod 地址段分配与 flannel 不同。均使用文档网段，读数为真实值。

- [RFC 4271: BGP-4](<https://www.rfc-editor.org/rfc/rfc4271#section-9.2>)：iBGP 水平分割（同 AS 不转告）及 Hold Time 建议值（第 10 节）
- [RFC 4456: BGP Route Reflection](<https://www.rfc-editor.org/rfc/rfc4456>)：路由反射器及防环属性 ORIGINATOR\_ID、CLUSTER\_LIST
- [Calico Component Architecture](<https://docs.tigera.io/calico/3.31/reference/architecture/overview>)：Felix、BIRD 与 confd 的职责分工
- [Calico Configure BGP Peering](<https://docs.tigera.io/calico/3.31/networking/configuring/bgp>)：全互联规模建议与路由反射器配置说明
- [Calico FAQ: 169.254.1.1](<https://docs.tigera.io/calico/3.31/reference/faq>)：Pod 默认网关 169.254.1.1 与 proxy ARP 的原理解释

## 相关的值班

- [清晨一批节点接连失联，新补的节点却没事](missing-rule.md)

上一篇：[跨主机网络：VXLAN 与 MTU](vxlan-mtu.md) · 下一篇：[探针：活着不等于能干活](probes.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
