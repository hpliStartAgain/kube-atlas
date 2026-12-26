# Netfilter 与连接跟踪：包穿过内核时要过的五道关

第四部分 容器网络

一个包从网卡进来，到交给进程或者转走，中间有哪些地方能拦下它、改写它？这一课在五个关口各放一个计数器，把三条路走一遍，再看内核怎样记住每一条连接。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/netfilter-conntrack) · 约 24 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课停在宿主机门口。notes-a 要访问机房里的 node-2，包已经交到了宿主机手里，宿主机一看目的 IP 不是自己，而 `ip_forward` 又是 0，就丢掉了。

把这个开关打开，包就能过去。可是一旦打开，宿主机就成了一台路由器，什么包都帮着转。你多半会想管一管：外面的人不许随便碰我的容器，某个端口只对某些人开放。

所以这一课的问题是：一个包穿过内核，有哪些地方可以拦下它、改写它？

先把路打通，再来看关口。沿用上一课的那张网：三个容器插在 br0 上，默认路由指向 198.51.100.1；node-1 的 eth0 是 192.0.2.14，旁边有一台 node-2，192.0.2.12，上面也跑着一个 notes。

打通需要两步。node-1 打开转发，node-2 加一条路由，告诉它去 198.51.100 网段要找 192.0.2.14：

```console
$ echo 1 > /proc/sys/net/ipv4/ip_forward
[node-2]$ ip route add 198.51.100.0/24 via 192.0.2.14
[notes-a]$ curl -si 192.0.2.12:8080 | head -2
HTTP/1.1 200 OK
X-Served-By: node-2
[node-2]$ curl -si 198.51.100.11:8080 | head -2
HTTP/1.1 200 OK
X-Served-By: notes-a
```

两个方向都通了。第二步其实有点赖皮，因为现实里你没法要求机房的每一台机器都为你的容器加路由。这个问题留给下一课，今天先用着，好让各种方向的包都能从 node-1 经过。

## 五个关口，三条路

一个包进了宿主机，接下来只有几种可能。目的地就是本机，那就往上交给进程；目的地是别人，那就转出去；还有一种包不是进来的，是本机进程自己发的。

内核在这几条路上，一共设了五个可以插手的位置，这套机制叫 Netfilter。它们的名字就说明了位置：

- PREROUTING：刚进来，还没查路由，不知道要去哪
- INPUT：查过路由，是给本机的
- FORWARD：查过路由，是要转给别人的
- OUTPUT：本机进程刚发出来的
- POSTROUTING：马上就要从网卡离开的

我们实际走一遍看看。工具是 iptables，它能在这些位置上放规则，规则可以拦，可以放，也可以什么都不做，只数一数经过了几个包。先放五个计数器，只数 ping 的请求，不数回答：

```console
$ cat five.sh count.sh; bash five.sh
# five.sh：在五个关口各放一条只数数、不动手的规则，数 ping 的请求包
for c in PREROUTING INPUT FORWARD OUTPUT POSTROUTING; do
  iptables -t mangle -A $c -p icmp --icmp-type echo-request
done
# count.sh：打印五个关口各数到几个，然后清零
iptables -t mangle -L -nvx | awk '/^Chain/ {c = $2} /icmp/ {printf "%s=%s  ", c, $1} END {print ""}'
iptables -t mangle -Z
```

`-t mangle` 的意思一会儿再说。现在从不同的地方各 ping 一次，每次之后看看计数：

```console
[node-2]$ ping -c 1 192.0.2.14 | grep ttl
64 bytes from 192.0.2.14: icmp_seq=1 ttl=64 time=0.067 ms
$ bash count.sh
PREROUTING=1  INPUT=1  FORWARD=0  OUTPUT=0  POSTROUTING=0  
[node-2]$ ping -c 1 198.51.100.11 | grep ttl
64 bytes from 198.51.100.11: icmp_seq=1 ttl=63 time=0.072 ms
$ bash count.sh
PREROUTING=1  INPUT=0  FORWARD=1  OUTPUT=0  POSTROUTING=1  
$ ping -c 1 192.0.2.12 | grep ttl
64 bytes from 192.0.2.12: icmp_seq=1 ttl=64 time=0.059 ms
$ bash count.sh
PREROUTING=0  INPUT=0  FORWARD=0  OUTPUT=1  POSTROUTING=1  
```

三次正好是三条路。node-2 来找 node-1，走的是 PREROUTING、INPUT。node-2 去找 notes-a，只是路过，走的是 PREROUTING、FORWARD、POSTROUTING。node-1 自己发出去的，走的是 OUTPUT、POSTROUTING。

很多人写防火墙规则，会把拦容器流量的规则放进 INPUT，然后奇怪为什么不起作用。看第二组数字就明白了，<strong>去往容器的包对宿主机来说是路过，根本不经过 INPUT。</strong>

先猜一下：再来一次，这回从 notes-a 去 ping notes-b，两个都是插在 br0 上的容器。五个计数器会是多少？

1. PREROUTING、FORWARD、POSTROUTING 各 1，因为宿主机在替它们转
2. 五个全是 0
3. PREROUTING 和 INPUT 各 1，因为网桥就在宿主机里

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

同一个网桥上的两个容器，帧由网桥按 MAC 直接转走，还没到 IP 层就离开了。五个关口都设在 IP 层，自然一个也没碰到。

</details>

```console
[notes-a]$ ping -c 1 198.51.100.12 | grep ttl
64 bytes from 198.51.100.12: icmp_seq=1 ttl=64 time=0.243 ms
$ bash count.sh
PREROUTING=0  INPUT=0  FORWARD=0  OUTPUT=0  POSTROUTING=0  
```

通了，却没有惊动任何一个关口。上一课说宿主机的防火墙默认看不见网桥直接转走的帧，指的就是这件事。这也是下一课里一个怪现象的根源，先记着。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/netfilter-conntrack)

## 关口上挂的是什么

在内核里，一个关口其实就是一次函数调用。比如收包函数 `ip_rcv` 的最后一句：

```c
// net/ipv4/ip_input.c，v5.14，ip_rcv 的结尾
	return NF_HOOK(NFPROTO_IPV4, NF_INET_PRE_ROUTING,
		       net, NULL, skb, dev, NULL,
		       ip_rcv_finish);
```

意思是，先把包拿给挂在 PRE\_ROUTING 上的那些函数过一遍，都放行了，再继续执行 `ip_rcv_finish`，去查路由。其他四个关口的写法一模一样。

所以，<strong>Netfilter 本身不做任何判断，它只是在五个地方停一下，问一圈，有没有人要管。</strong> 防火墙、改地址、连接跟踪，都是来登记的人。

同一个关口可以登记很多人，谁先谁后靠一个数字来排，越小越先。这些数字写在内核头文件里，我只留下常用的几个：

```c
// include/uapi/linux/netfilter_ipv4.h，v5.14，节选
	NF_IP_PRI_RAW = -300,
	NF_IP_PRI_CONNTRACK = -200,
	NF_IP_PRI_MANGLE = -150,
	NF_IP_PRI_NAT_DST = -100,
	NF_IP_PRI_FILTER = 0,
	NF_IP_PRI_NAT_SRC = 100,
	NF_IP_PRI_CONNTRACK_CONFIRM = INT_MAX,
```

有了这张清单，iptables 里那几个总是让人混淆的词就好解释了。

关口在 iptables 里叫链，每条链上按顺序排着规则。规则写的是「什么样的包，怎么处理」，从上往下比对，碰到一条明确放行或丢弃的，就不再往下看。

表则是按用途给规则分的类。只想拦或放，写在 filter 表；要改地址，写在 nat 表；要改包上别的字段，写在 mangle 表。我刚才选 mangle 放计数器，是因为只有它在五个关口上都有位置。

表之间的先后，就是上面那串数字。一个关口上挂着好几张表时，数字小的先执行。改目的地址和改源地址都写在 nat 表里，却不在同一个关口上做：外面来的包，进门时在 PREROUTING 改目的，出门时在 POSTROUTING 改源。

现在的系统里还多了一层。你敲的命令叫 iptables，后面的引擎可能已经换了：

```console
$ iptables -V
iptables v1.8.10 (nf_tables)
```

括号里的 nf\_tables，指的是内核里新一代的规则引擎，配套的命令是 `nft`，习惯上叫它 nftables。它用的还是那五个关口，换掉的是规则的存放和比对方式。iptables 命令在这里只当翻译，把你写的规则转成新格式放进去。

## 只看单个包，会拦错人

来写一条真正有用的规则。目标很朴素：容器可以主动访问外面，外面不能主动来找容器。

最直接的写法，是把从 eth0 进来、要往 br0 去的包都丢掉。`-A FORWARD` 是在这条链末尾加一条，`-i` 和 `-o` 分别是进来和出去的网卡：

```console
$ iptables -A FORWARD -i eth0 -o br0 -j DROP
[node-2]$ curl -m 3 198.51.100.11:8080; echo $?
curl: (28) Connection timed out after 3001 milliseconds
28
[notes-a]$ curl -m 3 192.0.2.12:8080; echo $?
curl: (28) Connection timed out after 3000 milliseconds
28
```

外面确实进不来了，可是容器也出不去了。看计数：

```console
$ iptables -L FORWARD -nv
Chain FORWARD (policy ACCEPT 2 packets, 120 bytes)
 pkts bytes target     prot opt in     out     source               destination         
    5   300 DROP       all  --  eth0   br0     0.0.0.0/0            0.0.0.0/0           
```

没有命中任何规则的包，按默认策略放行，有 2 个，它们是 notes-a 发出去的 SYN，第一个没等到回音，过一秒又发了一次。被丢掉的 5 个里也有重发的，除了 node-2 主动来敲门的，还有 node-2 回给 notes-a 的 SYN+ACK。

麻烦就在这里。「别人主动来找我」和「别人回答我」，单看一个包，都是从 eth0 进、往 br0 去，长得一样。要分清楚，就得记得这条连接当初是谁先开口的。

所以内核需要一个记性。这个记性就叫连接跟踪，conntrack。它在很靠前的位置看每一个包，认出它属于哪条连接、处在什么阶段，后面的规则就可以拿来用了。加一条规则，放在最前面：

```console
$ iptables -I FORWARD 1 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
[notes-a]$ curl -m 3 192.0.2.12:8080; echo $?
# notes
0
[node-2]$ curl -m 3 198.51.100.11:8080; echo $?
curl: (28) Connection timed out after 3000 milliseconds
28
```

两边都符合要求了。`ESTABLISHED` 是指这条连接已经见过两个方向的包，`RELATED` 是指虽然是另一条连接，但由已有的某条引出来，比如报告出错的 ICMP。node-2 主动发来的 SYN 属于 `NEW`，不在放行之列，落到下一条，丢掉。

几乎每一份防火墙配置的头一条都是它，现在你知道为什么了。

## 一条记录里写了什么

开一条连接占着不放，看看内核记下的内容：

```console
$ conntrack -L
tcp      6 431999 ESTABLISHED src=198.51.100.11 dst=192.0.2.12 sport=39374 dport=8080 src=192.0.2.12 dst=198.51.100.11 sport=8080 dport=39374 [ASSURED] mark=0 use=1
conntrack v1.4.7 (conntrack-tools): 1 flow entries have been shown.
```

逐项来读。开头的 tcp 和 6 是同一个意思，6 是 TCP 的协议号。431999 是这条记录还能活多少秒，每来一个包就重新计时。`ESTABLISHED` 是连接所处的阶段。

接下来是两组地址，这是最要紧的部分。第一组是发起方向：从 198.51.100.11 的 39374，到 192.0.2.12 的 8080。第二组是期待的回包：从 192.0.2.12 的 8080，回到 198.51.100.11 的 39374。

每一组都是协议加上源地址、源端口、目的地址、目的端口，常叫五元组。为什么要存两组？因为回包的地址是反过来的，内核要凭它也能找到同一条记录。在 `nf_conn` 这个结构体里，就是一个长度为 2 的数组：

```c
// include/net/netfilter/nf_conntrack.h，v5.14，struct nf_conn 节选
	/* These are my tuples; original and reply */
	struct nf_conntrack_tuple_hash tuplehash[IP_CT_DIR_MAX];

	/* Have we seen traffic both ways yet? (bitset) */
	unsigned long status;
```

所有记录放在一张哈希表里，每条记录用两组五元组各登记一次，来的包无论哪个方向，算一下哈希就能找到。

现在第二组只是第一组倒过来，看着多余。等到下一课开始改地址，两组就不再对称了，那时你会看到它真正的用处。

末尾的 `[ASSURED]` 表示双方确实说上了话，表里紧张的时候，不会先拿它开刀。再往后的 `mark` 和 `use` 是内核自己用的，可以不看。

再看一次 curl 从头到尾，这条记录怎样变化。`conntrack -E` 会把变化实时打出来，我只留下阶段和剩余秒数，方括号里的长数字是时间戳，看小数部分就够了：

```console
$ conntrack -E -o timestamp
[1798208348.245971]	    [NEW] tcp      6 120 SYN_SENT ... [UNREPLIED] ...
[1798208348.246072]	 [UPDATE] tcp      6 60 SYN_RECV ...
[1798208348.246123]	 [UPDATE] tcp      6 432000 ESTABLISHED ... [ASSURED]
[1798208348.246527]	 [UPDATE] tcp      6 120 FIN_WAIT ... [ASSURED]
[1798208348.246698]	 [UPDATE] tcp      6 30 LAST_ACK ... [ASSURED]
[1798208348.246717]	 [UPDATE] tcp      6 120 TIME_WAIT ... [ASSURED]
```

第一个 SYN 建立记录，对方回应，进入 `SYN_RECV`，握手完成就是 `ESTABLISHED`，挥手时再一步步走向 `TIME_WAIT`。

注意剩余时间。握手没完成最多给 120 秒，连接建好给到 432000 秒，也就是五天，而连接关掉以后，记录还要再留 120 秒。UDP 没有握手，只能靠时间猜：发出去没人回应，留 30 秒，来往多了延长到 120 秒。

连接建好后的五天很宽裕，但别处未必如此。许多云上的负载均衡几分钟没有动静就会忘掉一条连接，这时程序以为连接还在，一发数据就石沉大海。长连接要定期发点心跳，原因就在这里。

## 改地址的规则，只看第一个包

还有一件事和连接跟踪绑在一起。在 mangle 和 nat 两张表的 POSTROUTING 上，各放一条一模一样的计数规则，再 curl 一次：

先猜一下：这次 curl，从 notes-a 发往 node-2 的包一共 6 个，全都经过 POSTROUTING。两张表的计数器各是多少？

1. 都是 6
2. mangle 是 6，nat 是 1
3. mangle 是 6，nat 是 0，因为没有真的改地址

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

nat 表的规则只对新连接的第一个包执行。怎么改，第一个包就定下来了，写进连接记录，后面的包照着记录办，不再看规则。

</details>

```console
$ iptables -t mangle -A POSTROUTING -p tcp --dport 8080; iptables -t nat -A POSTROUTING -p tcp --dport 8080
[notes-a]$ curl -s 192.0.2.12:8080
# notes
$ iptables -t mangle -L POSTROUTING -nv; iptables -t nat -L POSTROUTING -nv
...
    6   399            tcp  --  *      *       0.0.0.0/0            0.0.0.0/0            tcp dpt:8080
...
    1    60            tcp  --  *      *       0.0.0.0/0            0.0.0.0/0            tcp dpt:8080
```

一个数到 6，一个只数到 1。

这么设计很有必要。同一条连接的包，地址必须从头到尾改得一样，要是每个包都重新比对一遍规则，中途有人改了规则，这条连接就断成两截了。

它也带来一个常见的困惑：明明改了 nat 规则，为什么老连接还是走原来的路？因为老连接早就有了记录，根本不会再去看规则。要等它断开重连，或者用 `conntrack -D` 把记录删掉。

## 表满了，新来的就进不了门

记录要占内存，所以表有上限。上限是 `nf_conntrack_max`，当前用了多少看 `nf_conntrack_count`。

我把上限改成 20，再写一个脚本占满它，看看会发生什么：

```console
$ conntrack -F; echo 20 > /proc/sys/net/netfilter/nf_conntrack_max
conntrack v1.4.7 (conntrack-tools): connection tracking table has been emptied.
$ cat hold.sh
# hold.sh 条数 地址：开这么多条连接，占着十秒，最后在第一条上发一个请求
for i in $(seq $1); do exec {fd}<>/dev/tcp/$2/8080; [ $i = 1 ] && first=$fd; done
sleep 10
printf 'GET /healthz HTTP/1.0\r\n\r\n' >&$first; tail -1 <&$first
```

`/dev/tcp/地址/端口` 是 bash 的一个小功能，打开它就等于建一条 TCP 连接。最后请求的 `/healthz`，是 notes 自带的一个健康检查接口，正常就回一个 `ok`。

我在 notes-a 里把它放到后台运行，命令是 `bash hold.sh 20 192.0.2.12`，占住 20 条。趁它们还在，再从别处试着建新连接：

```console
$ cat /proc/sys/net/netfilter/nf_conntrack_count
20
[client]$ curl -m 3 192.0.2.12:8080; echo $?
curl: (28) Connection timed out after 3001 milliseconds
28
$ curl -m 3 192.0.2.12:8080; echo $?
curl: (28) Connection timed out after 3001 milliseconds
28
$ dmesg | tail -3
[   23.691660] nf_conntrack: nf_conntrack: table full, dropping packet
[   25.641051] nf_conntrack: nf_conntrack: table full, dropping packet
[   26.699628] nf_conntrack: nf_conntrack: table full, dropping packet
```

占满表的是 notes-a，倒霉的却是 client，连宿主机自己也连不出去。整台机器共用这一个上限，谁把它用光，所有人都建不了新连接。

内核日志里那句 `table full, dropping packet`，就是它的标志。包是被直接丢掉的，没有任何回应，所以程序看到的只是超时。

已有的连接却不受影响。十秒之后，后台的脚本在第一条连接上发请求，照样打印出了 `ok`。这种故障因此很有迷惑性：老连接好好的，新连接时好时坏，监控上看机器又很闲。

还有一点容易漏掉。那 20 条连接关闭之后，我立刻又看了一眼：

```console
$ cat /proc/sys/net/netfilter/nf_conntrack_count
20
[notes-a]$ curl -m 3 192.0.2.12:8080; echo $?
curl: (28) Connection timed out after 3001 milliseconds
28
```

还是 20，还是连不上。记录都进了 `TIME_WAIT`，要再等将近两分钟才会清掉。所以这张表被撑爆的时候，同时在线的连接未必多，多半是短连接建得太快。每秒新建 1000 条，每条关闭后多留 120 秒，光是等着过期的就有 12 万条。

处理的办法也就有了两个方向，把上限调大，或者让程序复用连接。

## 两个包同时来登记

最后看一个更隐蔽的情况，它和域名解析变慢有关。

记录是分两步写进表里的。包到 PREROUTING 时，内核查表没找到，就先造一条，但只挂在这个包自己身上。等它走完所有关口，确定没有被丢，才在最后一刻正式放进表里。前面那张清单里的 `CONNTRACK_CONFIRM`，优先级是最大的整数，说的就是这最后一步。

两步之间有个空隙。如果同一个 UDP 套接字上，两个包几乎同时发出，分在两个 CPU 上处理，它们都查表，都没找到，各造一条。先走完的那个登记成功，后一个去登记时发现，一样的五元组已经在表里了。

这种事真的会发生。很多程序解析域名时，会用同一个套接字同时问两个问题，一个问 IPv4 地址，一个问 IPv6 地址。

我照这个样子写了个小程序 twins，核心是下面几行。两个线程各占一个 CPU，约好一起出发，每次各发一个包：

```c
static void *ask(void *cpu) {
    cpu_set_t one; CPU_ZERO(&one); CPU_SET((long)cpu, &one);
    sched_setaffinity(0, sizeof one, &one);      // 两个线程各占一个 CPU
    for (;;) {
        pthread_barrier_wait(&line);             // 一起出发
        send(fd, cpu ? "AAAA" : "A", cpu ? 4 : 1, 0);
        pthread_barrier_wait(&line);
    }
}
```

程序的其余部分只是换端口、收回答、数一数有几轮没收齐。回答的一方也从简，我在 node-2 和网关 192.0.2.1 的 53 端口上各跑了一个小程序，收到什么就原样送回什么，充当两台域名服务器。

另外再做一个假的服务地址 203.0.113.10，发给它的查询，会被 nat 规则随机改寄给这两台服务器之一。规则里的 `DNAT` 就是改目的地址，下一课会细讲，这里只要知道，两个包可能被改去不同的地方：

```console
$ cat dns.sh; bash dns.sh
# dns.sh：203.0.113.10 是一个不存在的地址，发给它的查询，随机改寄给两台真正的服务器
iptables -t nat -A PREROUTING -d 203.0.113.10 -p udp --dport 53 \
  -m statistic --mode random --probability 0.5 -j DNAT --to-destination 192.0.2.12
iptables -t nat -A PREROUTING -d 203.0.113.10 -p udp --dport 53 -j DNAT --to-destination 192.0.2.1
```

先直接问一台服务器，再问那个假地址，各 2000 轮。每次之后看两个计数器，`clash_resolve` 是撞上了但处理好了，`insert_failed` 是登记失败、包被丢掉，每个 CPU 各有一份：

```console
[notes-a]$ ./twins 192.0.2.12 53 2000
2000 rounds, 0 short of an answer
$ conntrack -S | tr " " "\n" | grep -E "insert_failed|clash"
insert_failed=0
clash_resolve=112
insert_failed=0
clash_resolve=127
[notes-a]$ ./twins 203.0.113.10 53 2000
2000 rounds, 0 short of an answer
$ conntrack -S | tr " " "\n" | grep -E "insert_failed|clash"
insert_failed=0
clash_resolve=474
insert_failed=0
clash_resolve=287
```

这两个计数器只增不减，所以第二次看到的数里包含了第一次的。第一轮两个 CPU 加起来是 239 次，第二轮结束时涨到 761 次，减一减，这一轮新撞了 522 次，大约是一成和四分之一。但是一个回答都没少，`insert_failed` 也一直是 0。

没改地址时好办，两条记录内容相同，后来的那条作废，包挂到先登记的那条上就行。改了地址就麻烦了，一条说要寄给 192.0.2.12，另一条说要寄给 192.0.2.1，没法合并。

较早的内核在这里会直接把后一个包丢掉，`insert_failed` 加一。UDP 不会重发，解析程序只能干等，默认要等 5 秒才再问一次。很多人在 Kubernetes 上遇到过的「偶尔慢 5 秒」，有一类就是这么来的。

Linux 从 5.6 版开始，只要两条记录期待的回包不一样，就把两条都留下。这里一条等 192.0.2.12 回答，一条等 192.0.2.1 回答，正好满足，所以我在这台机器上只看到冲突，没看到丢包。要是期待的回包也重复了，后一个包还是会丢。

所以遇到这类现象，不管内核新旧，都值得去看一眼 `insert_failed` 有没有在涨，老内核上尤其要看。域名解析那一课，我们会再回到这里。

## 总结

包经过宿主机内核时，每一站都有人可以看它、改它、扔掉它。

五个关口分在三条路上，进本机的、路过的、本机发出的，各走各的。Netfilter 只负责停下来问一圈，真正做事的是登记在上面的规则。连接跟踪替内核记住每条连接是谁先开的口、走到了哪一步，规则因此能分清「来找我」和「回答我」，改地址也只需要在第一个包上做一次决定。

这份记性是有代价的，它占内存，有上限，满了就丢包，两个包同时来登记还会撞车。

现在工具都齐了，可以回头解决那条赖皮的路由。我让 node-2 专门加了一条去容器网段的路，现实里，机房的机器不认识 198.51.100.11，也不会为你去认识。包发得出去，回包却找不到家。

既然外面只认识宿主机的地址，那就让容器的包都用宿主机的地址出门。下一课，我们来改地址。

## 换个地方想一想

一台节点上，已经建立的数据库连接一切正常，新建连接却大量超时，CPU 和内存都很空闲。内核日志里反复出现 table full, dropping packet。下面哪个做法最能对症？

1. 重启数据库，让它释放旧连接
2. 在 INPUT 链最前面加一条放行规则
3. 调大 nf\_conntrack\_max，同时排查谁在大量新建短连接

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

连接跟踪表满了，新连接的第一个包在建立记录时就被丢弃，已有记录的连接不受影响，和现象一致。放行规则没有用，因为丢包发生在更靠前的连接跟踪那一步，还轮不到 INPUT 链。短连接关闭后，记录还要保留一段时间，所以要从新建的速度入手。

</details>

## 来源

2026-12-25 实测，同一段会话。一台一次性虚拟机充当 node-1，内核 5.14.0-570.25.1.el9\_6.x86\_64，2 个 CPU，关闭了 IPv6；iptables 1.8.10（nf\_tables）、conntrack-tools 1.4.7。node-2 与网关由同一虚拟机里的另外两个网络空间充当。地址全部是文档网段。源码引自 Linux v5.14，冲突处理的起始版本由 v5.5 与 v5.6 源码对照得出。个别互不影响的查看命令按讲解次序排列。丢包的旧行为没有实测。

- [Linux v5.14：netfilter\_ipv4.h](<https://github.com/torvalds/linux/blob/v5.14/include/uapi/linux/netfilter_ipv4.h>)：五个挂载点与各类处理的优先级
- [Linux v5.14：net/ipv4/ip\_input.c](<https://github.com/torvalds/linux/blob/v5.14/net/ipv4/ip_input.c>)：PRE\_ROUTING 与 LOCAL\_IN 所在位置
- [Linux v5.14：nf\_conntrack\_core.c](<https://github.com/torvalds/linux/blob/v5.14/net/netfilter/nf_conntrack_core.c>)：表满丢包、确认登记、冲突处理
- [Linux v5.14：nf\_nat\_core.c](<https://github.com/torvalds/linux/blob/v5.14/net/netfilter/nf_nat_core.c>)：nat 规则只对新连接执行
- [Linux：nf\_conntrack sysctl](<https://docs.kernel.org/networking/nf_conntrack-sysctl.html>)：上限与各阶段的超时
- [iptables(8) — Linux manual page](<https://man7.org/linux/man-pages/man8/iptables.8.html>)：表、链、规则，各表包含哪些链
- [nft(8) — netfilter.org](<https://www.netfilter.org/projects/nftables/manpage.html>)：nftables 使用的挂载点与各自的优先级

## 相关的值班

- [偶尔有请求正好多等 5 秒](dns-delay.md)

上一篇：[网桥：宿主机里的一台虚拟交换机](bridge-fdb.md) · 下一篇：[路由与 NAT：让容器走出这台机器](route-nat.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
