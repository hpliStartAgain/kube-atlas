# 网桥：宿主机里的一台虚拟交换机

<a id="网桥还没有-fdb-表项第一帧怎么走"></a>
<a id="步骤-1确认桥端口"></a>
<a id="步骤-2看尚未学习的时刻"></a>
<a id="步骤-3推进地址解析"></a>
<a id="步骤-4推进后继帧"></a>
<a id="步骤-5用状态对照验证"></a>
<a id="学习与查表发生在哪里"></a>
<a id="二层通不代表三层可用"></a>

第四部分 容器网络

三个容器都插到同一台设备上，第一次通信时它谁也不认识，怎么知道该把帧送到哪个口？这一课看它从一张空表开始，把每个人的位置一个个记下来。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/bridge-fdb) · 约 19 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课末尾，我们算过一笔账。一根 veth 只能连两头，要让容器两两相通，十个容器得拉四十五根线。

机房里的机器也不是两两拉线的。每台机器一根网线，全都插到交换机上，谁要找谁，由交换机来转。所以我们也需要一台交换机，只不过它得是软件做的，就住在宿主机里。

Linux 早就有这个东西，叫作 bridge，网桥。它也是一块虚拟网卡，特别之处在于，别的网卡可以「插」到它身上。插上去的网卡，就成了它的一个端口。

这里的端口是插口的意思，和 8080 那种端口没有关系。为了不混淆，下面我都叫它插口。

## 把三个容器插到同一台设备上

这次我重新起了三个容器，notes-a、notes-b，再加一个什么也不做、只负责旁观的 client。它们各有自己的网络空间，进程编号如下：

```console
$ ps -C notes,sleep -o pid,args
  PID COMMAND
  330 notes
  331 sleep 1d
  332 notes
```

330 是 notes-a，332 是 notes-b，331 是 client。

接线的步骤和上一课几乎一样，我把它写成一个小脚本，后面几课都会用到：

```bash
# plug.sh 字母 进程号 地址 MAC：给一个容器拉一根网线，另一头插到 br0 上
ip link add veth-$1 type veth peer name tmp-$1
ip link set tmp-$1 netns $2 name eth0
ip link set veth-$1 master br0 up
nsenter -t $2 -n sh -c "
  ip link set lo up
  ip link set eth0 address $4 up
  ip addr add $3/24 dev eth0"
```

前两行造一对 veth，把一头送进容器。第三行是新的，`master br0` 就是插到网桥 br0 上。剩下几行在容器里启用网卡、配地址。

你可能注意到了，宿主机这头的 veth-a 不再配 IP。它现在只是交换机上的一个插口，插口是不需要地址的。

内核里也确实是这样处理的。一块网卡插上网桥以后，它收到的帧还没有走到 IP 层，就先被网桥接了过去，该转给谁由网桥决定。就算你给 veth-a 配上地址，宿主机也很难再靠它正常收发，所以地址要配在网桥身上，后面会看到。

建网桥，插上三根线：

```console
$ ip link add br0 address 02:00:00:00:00:01 type bridge; ip link set br0 up
$ bash plug.sh a 330 198.51.100.11 02:00:00:00:00:0a
$ bash plug.sh b 332 198.51.100.12 02:00:00:00:00:0b
$ bash plug.sh c 331 198.51.100.13 02:00:00:00:00:0c
$ ip link show master br0
5: veth-a@if4: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue master br0 state UP mode DEFAULT group default qlen 1000
...
7: veth-b@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue master br0 state UP mode DEFAULT group default qlen 1000
...
9: veth-c@if8: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue master br0 state UP mode DEFAULT group default qlen 1000
...
```

三块网卡都带上了 `master br0`。三个容器的 MAC 末尾分别是 `0a`、`0b`、`0c`，记住它们，这一课的主角就是这几个数字。

## 它手里有一张表

交换机收到一帧，要决定从哪个插口送出去。依据是一张表，记着哪个 MAC 在哪个插口后面。这张表叫作 FDB，全称 Forwarding Database，转发表。

刚插好线，先看看这张表。带 `permanent` 的是网桥给自己的网卡登记的，和容器无关，我把它们过滤掉：

```console
$ bridge fdb show br br0 | grep -v permanent
```

什么也没有。它现在不知道任何一个容器在哪里。

先猜一下：表是空的，这时 notes-a 去 curl notes-b。旁观的 client 会在自己的网卡上看到什么？

1. 什么也看不到，这是别人之间的通信
2. 整个过程都能看到，因为网桥不认识人，只好每一帧都群发
3. 只看到最开始的一句 ARP 询问

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

询问是广播，理应送到每一个插口。可就在转发这一帧的时候，网桥已经顺便记下了 notes-a 的位置；notes-b 一回答，它又记下了 notes-b。后面的帧都有表可查，不必再群发。

</details>

在 client 和 notes-b 上各开一个 tcpdump，只抓 ARP 和 TCP，然后从 notes-a 发请求：

```console
[notes-a]$ curl -si 198.51.100.12:8080 | head -2
HTTP/1.1 200 OK
X-Served-By: notes-b
[client]$ tcpdump -nn -e -i eth0 arp or tcp
14:13:39.785038 02:00:00:00:00:0a > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 198.51.100.12 tell 198.51.100.11, length 28
[notes-b]$ tcpdump -nn -e -i eth0 arp or tcp
14:13:39.785047 02:00:00:00:00:0a > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 198.51.100.12 tell 198.51.100.11, length 28
14:13:39.785058 02:00:00:00:00:0b > 02:00:00:00:00:0a, ethertype ARP (0x0806), length 42: Reply 198.51.100.12 is-at 02:00:00:00:00:0b, length 28
14:13:39.785067 02:00:00:00:00:0a > 02:00:00:00:00:0b, ethertype IPv4 (0x0800), length 74: 198.51.100.11.60384 > 198.51.100.12.8080: Flags [S], ... length 0
14:13:39.785086 02:00:00:00:00:0b > 02:00:00:00:00:0a, ethertype IPv4 (0x0800), length 74: 198.51.100.12.8080 > 198.51.100.11.60384: Flags [S.], ... length 0
...
```

上一课没能通的两个容器，现在通了。notes-b 那边是完整的一套，询问、回答、握手、请求。client 这边只有一行，就是那句广播。

再看转发表：

```console
$ bridge fdb show br br0 | grep -v permanent
02:00:00:00:00:0a dev veth-a master br0 
02:00:00:00:00:0b dev veth-b master br0 
```

多出两条，`0a` 在 veth-a 后面，`0b` 在 veth-b 后面。没有人配置过它们，client 没说过话，所以也没有它的记录。

## 看来源记位置，看去向定出口

网桥的做法可以概括成两句话。帧从哪个插口进来，就说明它的源 MAC 在那个插口后面，记下来。要送出去时，拿目的 MAC 去查表，查到就从那一个插口送，查不到就从其余所有插口都送一份。

第一件事叫学习，查不到时的群发叫泛洪。对照刚才的几帧，一步步走一遍：

| 帧 | 从哪进来，学到什么 | 目的 MAC | 往哪送 |
| --- | --- | --- | --- |
| ARP 询问 | veth-a，学到 0a | 广播 | 其余所有插口 |
| ARP 回答 | veth-b，学到 0b | 0a | 查到了，只送 veth-a |
| TCP SYN | veth-a，已经知道 | 0b | 查到了，只送 veth-b |
| TCP SYN+ACK | veth-b，已经知道 | 0a | 查到了，只送 veth-a |

这个办法巧在它不需要任何人来配置。以太网里要说话，几乎都得先广播一句 ARP，而这句广播正好把提问者的位置带给了网桥。<strong>网桥从来不打听谁在哪里，它只是记住每一帧是从哪个口进来的。</strong>

对应的内核代码也很短，下面是收到一帧之后的主干：

```c
// net/bridge/br_input.c，v5.14，br_handle_frame_finish 节选
	if (p->flags & BR_LEARNING)
		br_fdb_update(br, p, eth_hdr(skb)->h_source, vid, 0);
	...
	case BR_PKT_UNICAST:
		dst = br_fdb_find_rcu(br, eth_hdr(skb)->h_dest, vid);
		break;
	...
	if (dst) {
		...
		if (test_bit(BR_FDB_LOCAL, &dst->flags))
			return br_pass_frame_up(skb);
		...
		br_forward(dst->dst, skb, local_rcv, false);
	} else {
		if (!mcast_hit)
			br_flood(br, skb, pkt_type, local_rcv, false);
```

`p` 是帧进来的插口。`vid` 和 `mcast_hit` 这里用不到，跳过就好。先用源地址 `h_source` 更新转发表，这就是学习。再用目的地址 `h_dest` 查表，查到了就 `br_forward`，送给那一个插口；没查到就 `br_flood`，每个插口一份。

中间还有一个分支，`BR_FDB_LOCAL` 表示这个 MAC 是网桥自己的，那就不转发，往上交给宿主机。这一条，待会儿要用到。

还有一种情况代码里没有单独写出来：容器从一个插口搬到了另一个插口。它在新位置一开口，`br_fdb_update` 就会把那条记录里的插口改成新的，不用等旧记录过期。虚拟机搬家以后要主动广播一句，为的就是这个。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/bridge-fdb)

## 记性是有期限的

表里的记录不会永远留着。容器会被删掉，机器会换插口，过时的记录只会把帧送错地方。所以每条记录都带着一个时间，太久没有听到这个 MAC 说话，就把它删掉。这叫老化。

默认的期限可以查到，单位是百分之一秒，30000 就是 300 秒：

```console
$ cat /sys/class/net/br0/bridge/ageing_time
30000
```

那么，记录过期的一瞬间如果正好有人要通信，会发生什么？等五分钟太久，我直接把表清空，来模拟这一刻：

```console
$ ip link set br0 type bridge fdb_flush; bridge fdb show br br0 | grep -v permanent
[notes-a]$ ip neigh
198.51.100.12 dev eth0 lladdr 02:00:00:00:00:0b REACHABLE 
```

转发表空了，但 notes-a 自己的邻居表还在，它仍然记得 198.51.100.12 对应 `0b`。所以这次它不会再广播询问，会直接把 SYN 发出去。

再 curl 一次，看旁观的 client：

```console
[notes-a]$ curl -si 198.51.100.12:8080 | head -2
HTTP/1.1 200 OK
X-Served-By: notes-b
[client]$ tcpdump -nn -e -i eth0 arp or tcp
14:13:40.565504 02:00:00:00:00:0a > 02:00:00:00:00:0b, ethertype IPv4 (0x0800), length 74: 198.51.100.11.48006 > 198.51.100.12.8080: Flags [S], ... length 0
```

这一行很值得细看。目的 MAC 是 `0b`，明明白白写给 notes-b 的，却送到了 client 手里。这就是一次真正的泛洪：网桥不知道 `0b` 在哪，只好每个插口都送一份。

client 的网卡发现目的 MAC 不是自己，平时会直接丢掉，我们能看见，是因为 tcpdump 让网卡把不属于自己的帧也收了进来。

而且只有这一帧。notes-b 的回答一经过网桥，`0b` 的位置就被记住了，后面的帧不会再打扰别人。

还可以从内核里看同一件事。我换了个办法，把老化时间调到 5 秒，等记录自己过期，再调回来。然后用上一课的 `stack.sh`，只留下每次调用的第一行：

```console
$ bash stack.sh br_handle_frame br_fdb_update br_forward br_flood br_pass_frame_up veth_xmit tcp_v4_rcv -- nsenter -t 330 -n curl -s -o /dev/null 198.51.100.12:8080 | grep "<-" | head -24
            curl-474     [001] b......    15.476055: veth_xmit <-dev_hard_start_xmit
            curl-474     [001] ...s1..    15.476071: br_handle_frame <-__netif_receive_skb_core.constprop.0
            curl-474     [001] ...s1..    15.476078: br_fdb_update <-br_handle_frame_finish
            curl-474     [001] ...s1..    15.476088: br_flood <-br_handle_frame_finish
            curl-474     [001] b..s1..    15.476095: veth_xmit <-dev_hard_start_xmit
            curl-474     [001] b..s1..    15.476101: veth_xmit <-dev_hard_start_xmit
            curl-474     [001] ...s1..    15.476114: tcp_v4_rcv <-ip_protocol_deliver_rcu
            curl-474     [001] b..s1..    15.476130: veth_xmit <-dev_hard_start_xmit
            curl-474     [001] ...s1..    15.476136: br_handle_frame <-__netif_receive_skb_core.constprop.0
            curl-474     [001] ...s1..    15.476139: br_fdb_update <-br_handle_frame_finish
            curl-474     [001] ...s1..    15.476144: br_forward <-br_handle_frame_finish
            curl-474     [001] b..s1..    15.476147: veth_xmit <-dev_hard_start_xmit
            curl-474     [001] ...s1..    15.476153: tcp_v4_rcv <-ip_protocol_deliver_rcu
...
```

前七行是 SYN。notes-a 的 eth0 发出，网桥接住，学习，查不到，`br_flood`，于是有了连续两次 `veth_xmit`，一份给 notes-b，一份给 client。只有 notes-b 的那份走到了 TCP 层。

后六行是 SYN+ACK。同样是接住、学习，这次查到了，走的是 `br_forward`，只有一次 `veth_xmit`。从泛洪到精确转发，中间只隔了一个来回。

## 两张表，两个问题

到这里，MAC 地址出现在了两张表里，很容易弄混。放在一起比一比：

| 比什么 | 邻居表（ARP） | 转发表（FDB） |
| --- | --- | --- |
| 它在谁手里 | 每台要发 IP 包的机器，每个容器一张 | 交换机，这里就是网桥 |
| 回答什么 | 这个 IP 的 MAC 是多少 | 这个 MAC 在哪个插口后面 |
| 怎么填上 | 广播去问，等人回答 | 看经过的帧，不问任何人 |
| 查不到会怎样 | 先问，三秒没人应就报错 | 每个插口都送一份 |

发送方先查邻居表，把 MAC 填进帧头，帧到了网桥，网桥再查转发表，决定送哪个口。<strong>一个管写信封，一个管分拣。</strong>网桥分拣的时候只看最外面这层以太网头，里面装的是 IP 还是别的，它不关心。

所以有些故障要两张表一起看。邻居表里有记录，包却到不了，就该看看转发表里那个 MAC 是不是挂在了错误的插口下。

还有一个词要在这里交代。一句广播能传到的范围，叫广播域。插在同一个网桥上的三个容器，就在同一个广播域里，谁喊一声大家都听得见。人少的时候无所谓，成百上千台机器挤在一起，光是互相询问就会占掉不少流量，所以大的网络总要切成许多小段。

广播还怕绕圈。如果两台交换机之间接了两根线，一句广播就会顺着圈子一直转，越转越多。交换机之间有个协议叫 STP，会自动关掉多余的线路来避免成环。容器用的网桥通常只有一台，用不着它。

## 宿主机自己，反而进不来

三个容器互相都通了，宿主机呢？

```console
$ curl -m 3 198.51.100.11:8080; echo $?
curl: (28) Connection timed out after 3001 milliseconds
28
$ ip route get 198.51.100.11
198.51.100.11 via 192.0.2.1 dev eth0 src 192.0.2.14 uid 0 
...
```

`-m 3` 是最多等 3 秒，28 是 curl 的超时退出码。

网桥就在宿主机里，宿主机却够不着容器。看路由就明白了，它压根没往网桥那边走。node-1 有自己的物理网卡 eth0，地址 192.0.2.14，它不认识 198.51.100 这个网段，就按默认路由把包交给了机房的网关 192.0.2.1。

宿主机缺的是一个「在这个网段里」的身份。好在 br0 有两重身份，它是交换机，同时也是宿主机的一块网卡，就像交换机上有一个口，已经插好了宿主机自己。给它配上地址就行：

```console
$ ip addr add 198.51.100.1/24 dev br0
$ curl -s 198.51.100.11:8080
# notes
[notes-a]$ ip neigh
198.51.100.12 dev eth0 lladdr 02:00:00:00:00:0b REACHABLE 
198.51.100.1 dev eth0 lladdr 02:00:00:00:00:01 DELAY 
```

通了。配地址的同时，内核加上了一条去 198.51.100.0/24 走 br0 的路由，和上一课 veth-a 上的那条一样，只是这一条把整张网都管住了。上一课两根线同网段打架的问题，也就没有了。

在 notes-a 的邻居表里，宿主机就是 198.51.100.1，MAC 是 br0 的 `00:01`。行尾的 `DELAY` 是说这条记录有一阵没确认了，内核稍后会再核实一次，和网络快慢无关。

容器发往这个 MAC 的帧，网桥一查是自己，就走刚才那个 `BR_FDB_LOCAL` 分支，往上交给宿主机的 IP 层。

如果你用过 Docker，会在机器上见过一块叫 docker0 的网卡。现在你可以认出它了：它就是一个这样的网桥，Docker 默认会给它配一个内网地址，每起一个容器就拉一根 veth 插上去，做的正是 `plug.sh` 里的那几步。

## 门口就在 br0

容器要访问别的网段，比如机房里的另一台机器 node-2，地址 192.0.2.12，又该怎么办？

第一部分讲过，去别的网段要先交给网关。容器的网关是谁？同一张网里，既认识容器又连着外面的，只有宿主机。所以 br0 的地址，正好拿来当容器的网关：

```console
[notes-a]$ curl 192.0.2.12:8080; echo $?
curl: (7) Couldn't connect to server
7
[notes-a]$ ip route add default via 198.51.100.1
[notes-a]$ ip route; ip route get 192.0.2.12
default via 198.51.100.1 dev eth0 
198.51.100.0/24 dev eth0 proto kernel scope link src 198.51.100.11 
192.0.2.12 via 198.51.100.1 dev eth0 src 198.51.100.11 uid 0 
...
```

加路由之前，notes-a 立刻就失败了，因为它的路由表里没有一条能管 192.0.2.12。加上默认路由以后，它知道该把包交给 198.51.100.1。

先猜一下：路由有了，网关也有了。node-2 上确实有一个 notes 在监听 8080，从宿主机 node-1 访问它是通的。现在从 notes-a 去 curl 192.0.2.12:8080，会怎样？

1. 通了，宿主机会替它转过去
2. 不通，包到了 br0 就停下来，没有从宿主机的 eth0 出去
3. 不通，包出了 eth0，但 node-2 没有回答

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

包交到宿主机手里，目的 IP 却不是宿主机自己的。一台普通的 Linux 机器收到这样的包，默认是丢掉，不会替别人转交。

</details>

在 br0 和宿主机的 eth0 上同时抓包：

```console
[notes-a]$ curl -m 3 192.0.2.12:8080; echo $?
curl: (28) Connection timed out after 3001 milliseconds
28
$ tcpdump -nn -e -i br0
14:13:55.838634 02:00:00:00:00:0a > 02:00:00:00:00:01, ethertype IPv4 (0x0800), length 74: 198.51.100.11.44590 > 192.0.2.12.8080: Flags [S], ... length 0
14:13:56.841364 02:00:00:00:00:0a > 02:00:00:00:00:01, ethertype IPv4 (0x0800), length 74: 198.51.100.11.44590 > 192.0.2.12.8080: Flags [S], ... length 0
$ tcpdump -nn -e -i eth0
$ cat /proc/sys/net/ipv4/ip_forward
0
```

br0 上有两个 SYN，第二个是等了一秒没回音后的重发。注意它们的地址，目的 MAC 是网关 br0 的，目的 IP 却是 node-2 的，这正是「先交给网关」的样子。

eth0 上一个包也没有。宿主机收下了，看看目的 IP 不是自己，而 `ip_forward` 是 0，意思是不替别人转发，于是悄悄丢掉。

所以，网桥能管的只有同一张网里的事。它认 MAC，不认 IP，要跨出这张网，得靠宿主机这个网关在 IP 层接力。

网桥还有两个脾气。一个是帧从哪个插口进来，就不会再从同一个插口送回去，要破例，得在那个插口上打开一个叫 hairpin 的开关。这一部分的实验都用不着它，知道有这回事就行。

另一个很快就会碰到。宿主机的防火墙规则工作在 IP 层，网桥直接转走的帧，默认它是看不见的，除非加载一个叫 br\_netfilter 的模块。后面两课，我们会先看到它带来的麻烦，再用这个模块来解决。

## 总结

宿主机里现在多了一台软件交换机，三个容器都插在上面。

它从一张空表开始，看来源记位置，看去向定出口，不认识就每个口都送一份，太久没消息就忘掉。谁也不用配置它，几句话的工夫，它就把每个人的位置摸清楚了。给它自己配上地址，宿主机便加入了这张网，还顺便成了容器的网关。

可是包走到宿主机门口就停住了。把 `ip_forward` 改成 1 不难，难的是接下来：容器的包要在宿主机的内核里穿过，外面的包也要从这里进来，哪些放行，哪些拦下，哪些要改了地址再送？

这些事总得有个地方来做。下一课，我们就打开这条路，看一个包穿过内核的时候，会经过哪些关口。

## 换个地方想一想

一个容器被删掉，马上用同样的 IP 建了一个新容器，插在同一个网桥的另一个插口上，MAC 变了。其他容器在短时间内访问这个 IP 失败，过一会儿自己好了。最可能是哪里的旧记录？

1. 网桥的转发表，里面还写着旧插口
2. 其他容器的邻居表，里面还记着这个 IP 对应旧的 MAC
3. 宿主机的路由表，里面还是旧的网段

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

其他容器按邻居表填目的 MAC，填的是已经不存在的旧地址，帧自然没人收，等记录失效重新询问后才恢复。转发表按 MAC 记录，新容器的 MAC 是新的，一说话就会被学到，旧记录碍不着它。网段没有变，路由表与此无关。

</details>

## 关联实测

- [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md)：192.0.2.0/24 只用于隔离实验中的文档地址。端点计数包含 ARP 等协议，本次没有逐包抓包，也未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

2026-12-25 实测，同一段会话。一台一次性虚拟机充当 node-1，内核 5.14.0-570.25.1.el9\_6.x86\_64，2 个 CPU，关闭了 IPv6；node-2 与网关由同一虚拟机里的另外两个网络空间充当。地址全部是文档网段，容器与 br0 的 MAC 为便于辨认而指定。源码引自 Linux v5.14。个别互不影响的查看命令按讲解次序排列。STP、docker0 与插口的 hairpin 开关只作讲解。

- [Linux v5.14：net/bridge/br\_input.c](<https://github.com/torvalds/linux/blob/v5.14/net/bridge/br_input.c>)：收到一帧后的学习、查表、转发与泛洪
- [Linux v5.14：net/bridge/br\_fdb.c](<https://github.com/torvalds/linux/blob/v5.14/net/bridge/br_fdb.c>)：转发表的更新与老化
- [Linux v5.14：net/bridge/br\_forward.c](<https://github.com/torvalds/linux/blob/v5.14/net/bridge/br_forward.c>)：泛洪逐个插口发送，以及不送回来源插口的判断
- [bridge(8) — Linux manual page](<https://man7.org/linux/man-pages/man8/bridge.8.html>)：bridge fdb 命令与 hairpin、learning、flood 选项
- [Linux：Ethernet Bridging](<https://docs.kernel.org/networking/bridge.html>)：网桥的定义、STP
- [Docker：Bridge network driver](<https://docs.docker.com/engine/network/drivers/bridge/>)：默认网桥 docker0

上一篇：[Network Namespace 与 veth：给容器接出第一根网线](veth-pair.md) · 下一篇：[Netfilter 与连接跟踪：包穿过内核时要过的五道关](netfilter-conntrack.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
