# 路由与 NAT：让容器走出这台机器

<a id="dnat-之后回包去了哪里"></a>
<a id="步骤-1做一次路由查询"></a>
<a id="步骤-2检查策略规则"></a>
<a id="步骤-3列出请求的四元组"></a>
<a id="步骤-4解释-conntrack-两个方向"></a>
<a id="步骤-5检查返回路径"></a>
<a id="查表顺序是输入的一部分"></a>
<a id="nat-不是请求代理"></a>

第四部分 容器网络

机房里的机器不认识容器的地址，包发得出去，回答却找不到路。这一课在宿主机上改写地址，让容器借它的名义出门，再把它的端口借给容器，最后看回包绕开它时会出什么事。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/route-nat) · 约 21 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课为了把路打通，我在 node-2 上加了一条路由，让它知道去 198.51.100 网段要找 node-1。

这在现实里行不通。容器的网段是我随手定的，机房的路由器从没听说过它，隔壁机器上也许正好用着同一个网段。我总不能每起一个容器，就去请网络管理员改一遍配置。

所以这一次，node-2 什么也不改。我们只在 node-1 上动手。

## 包出得去，回不来

先看看不改会怎样。node-1 打开转发，从 notes-a 访问 node-2，同时在 br0 和 node-2 的网卡上抓包：

```console
$ echo 1 > /proc/sys/net/ipv4/ip_forward
[notes-a]$ curl -m 2 192.0.2.12:8080; echo $?
curl: (28) Connection timed out after 2001 milliseconds
28
$ tcpdump -nn -e -i br0 tcp or icmp
14:19:58.858188 02:00:00:00:00:0a > 02:00:00:00:00:01, ethertype IPv4 (0x0800), length 74: 198.51.100.11.59854 > 192.0.2.12.8080: Flags [S], ... length 0
...
[node-2]$ tcpdump -nn -e -i eth0 tcp or icmp
14:19:58.858402 02:00:00:00:02:14 > 02:00:00:00:02:12, ethertype IPv4 (0x0800), length 74: 198.51.100.11.59854 > 192.0.2.12.8080: Flags [S], ... length 0
14:19:58.858467 02:00:00:00:02:12 > 6e:00:d3:97:85:c8, ethertype IPv4 (0x0800), length 74: 192.0.2.12.8080 > 198.51.100.11.59854: Flags [S.], ... length 0
...
```

对照同一个 SYN 在两处的样子。IP 和端口完全一样，MAC 换了一对：在容器网里，是 `0a` 发给 br0 的 `00:01`；到了机房的网里，是 node-1 的 `02:14` 发给 node-2 的 `02:12`。

这就是第一部分说过的那条规律，IP 管整段旅程，MAC 只管眼前这一跳。

SYN 到了 node-2，node-2 也回答了，这是最后一行。可是看它的目的 MAC，`6e:00:d3:97:85:c8`，那是机房网关的地址，不是 node-1 的。

node-2 的路由表里只有自己的网段和一条默认路由。198.51.100.11 不在自己网段，它就照规矩交给了网关。网关也不认识这个地址，包就在那里没了下文。

```console
[node-2]$ ip route
default via 192.0.2.1 dev eth0 
192.0.2.0/24 dev eth0 proto kernel scope link src 192.0.2.12 
```

<strong>网络不通的时候，去的路和回的路要分开查。</strong> 这一次，去的路好好的，断的是回来的路。

## 出门时，换上宿主机的名字

node-2 不认识 198.51.100.11，但它认识 192.0.2.14，那是 node-1，就在同一个网段里。

那么，容器的包从 node-1 出门的时候，把源地址改成 192.0.2.14，回包不就能送到 node-1 了吗？等回包到了，node-1 再把地址改回来，交给容器。

这种改写地址的做法，叫作 NAT，网络地址转换。改源地址的叫 SNAT，S 是 source。该在哪个关口改，上一课已经有了答案，在 POSTROUTING，包马上要离开的时候。因为要先查完路由，才知道从哪块网卡走、该换成谁的地址。

规则写出来只有一行：

```console
$ iptables -t nat -A POSTROUTING -s 198.51.100.0/24 -o eth0 -j MASQUERADE
```

源地址在容器网段、要从 eth0 出去的包，执行 `MASQUERADE`。它是 SNAT 的一种省事的写法，字面意思是戴上面具：不用写明换成哪个地址，出口网卡现在是什么地址，就用什么。

再试一次。这回我用 `--local-port` 固定源端口为 40000，方便辨认，抓包时加了 `-v`，好把 TTL 也打出来，`-K` 是不检查校验和，后面那串条件表示只抓握手的头两个包：

```console
[notes-a]$ curl -s --local-port 40000 192.0.2.12:8080
# notes
$ tcpdump -nn -e -v -K -i br0 'tcp[tcpflags] & tcp-syn != 0'
14:20:01.603751 02:00:00:00:00:0a > 02:00:00:00:00:01, ethertype IPv4 (0x0800), length 74: (tos 0x0, ttl 64, id 62846, ... length 60)
    198.51.100.11.40000 > 192.0.2.12.8080: Flags [S], ... length 0
14:20:01.604096 02:00:00:00:00:01 > 02:00:00:00:00:0a, ethertype IPv4 (0x0800), length 74: (tos 0x0, ttl 63, id 0, ... length 60)
    192.0.2.12.8080 > 198.51.100.11.40000: Flags [S.], ... length 0
$ tcpdump -nn -e -v -K -i eth0 'tcp[tcpflags] & tcp-syn != 0'
14:20:01.603806 02:00:00:00:02:14 > 02:00:00:00:02:12, ethertype IPv4 (0x0800), length 74: (tos 0x0, ttl 63, id 62846, ... length 60)
    192.0.2.14.40000 > 192.0.2.12.8080: Flags [S], ... length 0
14:20:01.604066 02:00:00:00:02:12 > 02:00:00:00:02:14, ethertype IPv4 (0x0800), length 74: (tos 0x0, ttl 64, id 0, ... length 60)
    192.0.2.12.8080 > 192.0.2.14.40000: Flags [S.], ... length 0
```

通了。按时间顺序，把这两个包走过的四处摆在一起：

| 在哪里 | 源 | 目的 | TTL |
| --- | --- | --- | --- |
| SYN，在 br0 上 | 198.51.100.11:40000 | 192.0.2.12:8080 | 64 |
| SYN，在 eth0 上 | 192.0.2.14:40000 | 192.0.2.12:8080 | 63 |
| SYN+ACK，在 eth0 上 | 192.0.2.12:8080 | 192.0.2.14:40000 | 64 |
| SYN+ACK，在 br0 上 | 192.0.2.12:8080 | 198.51.100.11:40000 | 63 |

从 br0 到 eth0，源地址换成了宿主机的。node-2 从头到尾只看见 192.0.2.14 在和它说话，不知道背后有个容器。

回来时再看最后一行，目的地址又变回了 198.51.100.11。容器也从头到尾不知道自己被改过名字。

TTL 是包的剩余寿命，每经过一台路由器减一，减到零就丢弃，用来防止包在错误的路由里无限绕圈。它从 64 变成 63，说明 node-1 现在确实在当路由器。转发函数里，除去各种检查，主要就是这几步：

```c
// net/ipv4/ip_forward.c，v5.14，ip_forward 节选
	if (ip_hdr(skb)->ttl <= 1)
		goto too_many_hops;
	...
	/* Decrease ttl after skb cow done */
	ip_decrease_ttl(iph);
	...
	return NF_HOOK(NFPROTO_IPV4, NF_INET_FORWARD,
		       net, NULL, skb, skb->dev, rt->dst.dev,
		       ip_forward_finish);
```

检查寿命，减一，然后去过 FORWARD 那道关。

我们只写了一条改源地址的规则，回来时改目的地址，是谁做的？答案在连接跟踪的记录里：

```console
$ conntrack -L -p tcp
tcp      6 119 TIME_WAIT src=198.51.100.11 dst=192.0.2.12 sport=40000 dport=8080 src=192.0.2.12 dst=192.0.2.14 sport=8080 dport=40000 [ASSURED] mark=0 use=1
...
```

上一课说第二组地址看着多余，现在不多余了。第一组是容器发出时的原样，第二组是期待的回包：从 192.0.2.12 来，寄给 192.0.2.14。两组不再对称，差别恰好就是改过的地方。

回包一到，内核用它的地址查表，对上第二组，便知道它属于这条连接，再照第一组把目的地址改回 198.51.100.11。<strong>NAT 真正的凭据是这条记录，规则只负责在第一个包上决定怎么写它。</strong>

## 两个容器用了同一个端口

你可能会担心一件事。容器们出门都用同一个地址，万一两个容器恰好用了同一个源端口，回包来了，该给谁？

先猜一下：紧接着让 notes-b 也用源端口 40000 去访问同一个 192.0.2.12:8080，此时上一条记录还在表里。会怎样？

1. 失败，端口 40000 已经被 notes-a 占用
2. 成功，两条连接在 node-2 看来都来自 192.0.2.14 的 40000 端口
3. 成功，内核给其中一条换了一个源端口

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

如果都叫 192.0.2.14:40000，回包就分不清是谁的，所以内核登记之前会检查期待的回包有没有和别人重复，重复了就换一个端口。改地址的时候，端口也是可以一起改的。

</details>

```console
[notes-b]$ curl -s --local-port 40000 192.0.2.12:8080
# notes
$ conntrack -L -p tcp
tcp      6 119 TIME_WAIT src=198.51.100.12 dst=192.0.2.12 sport=40000 dport=8080 src=192.0.2.12 dst=192.0.2.14 sport=8080 dport=27230 [ASSURED] mark=0 use=1
tcp      6 119 TIME_WAIT src=198.51.100.11 dst=192.0.2.12 sport=40000 dport=8080 src=192.0.2.12 dst=192.0.2.14 sport=8080 dport=40000 [ASSURED] mark=0 use=1
...
```

第一行是 notes-b。它自己以为用的是 40000，出门时被换成了 27230。

这里藏着一个上限。访问同一个目的地址和端口时，能用来区分连接的只有源端口，而端口号总共才六万多个。一台机器上的容器如果都拼命对同一个数据库建短连接，端口会被用光，再加上关闭后的记录还要留两分钟，就更容易不够用。

## 把宿主机的端口借给容器

出门解决了，进门呢？node-2 想访问 notes-a，可它只认识 192.0.2.14。直接访问，宿主机的 8080 上没有人：

```console
[node-2]$ curl -m 3 192.0.2.14:8080; echo $?
curl: (7) Failed to connect to 192.0.2.14 port 8080: Connection refused
7
```

思路反过来就行。寄给 192.0.2.14:8080 的包，一进门就把目的地址改成 198.51.100.11:8080。改目的地址叫 DNAT，D 是 destination。

它必须在 PREROUTING 做，赶在查路由之前。晚了的话，内核一查，目的地是本机，就会送去 INPUT，再改就来不及了。

宿主机的端口可以随意分配，我把 8080 给 notes-a，8081 给 notes-b：

```console
$ iptables -t nat -A PREROUTING -d 192.0.2.14 -p tcp --dport 8080 -j DNAT --to-destination 198.51.100.11:8080
$ iptables -t nat -A PREROUTING -d 192.0.2.14 -p tcp --dport 8081 -j DNAT --to-destination 198.51.100.12:8080
[node-2]$ curl -si --local-port 45678 192.0.2.14:8080 | head -2
HTTP/1.1 200 OK
X-Served-By: notes-a
[node-2]$ curl -si 192.0.2.14:8081 | head -2
HTTP/1.1 200 OK
X-Served-By: notes-b
```

两个容器里监听的都是 8080，外面用 8080 和 8081 分别找到了它们。这就是常说的端口映射，`docker run -p 8081:8080` 背后加的，主要就是这样一条规则。

看第一个请求的前两个包，先是 eth0，后是 br0：

```console
$ tcpdump -nn -e -i eth0 tcp
14:20:02.378186 02:00:00:00:02:12 > 02:00:00:00:02:14, ethertype IPv4 (0x0800), length 74: 192.0.2.12.45678 > 192.0.2.14.8080: Flags [S], ... length 0
14:20:02.378265 02:00:00:00:02:14 > 02:00:00:00:02:12, ethertype IPv4 (0x0800), length 74: 192.0.2.14.8080 > 192.0.2.12.45678: Flags [S.], ... length 0
...
$ tcpdump -nn -e -i br0 tcp
14:20:02.378221 02:00:00:00:00:01 > 02:00:00:00:00:0a, ethertype IPv4 (0x0800), length 74: 192.0.2.12.45678 > 198.51.100.11.8080: Flags [S], ... length 0
14:20:02.378255 02:00:00:00:00:0a > 02:00:00:00:00:01, ethertype IPv4 (0x0800), length 74: 198.51.100.11.8080 > 192.0.2.12.45678: Flags [S.], ... length 0
...
```

SYN 进门时，目的地址从 192.0.2.14 变成了 198.51.100.11。源地址没有动，所以 notes-a 看得见真正的客户是 192.0.2.12。

回答从 notes-a 出发，目的地是 192.0.2.12，不在自己网段，于是交给默认网关，也就是 node-1。node-1 查到记录，把源地址改回 192.0.2.14，node-2 才认得这是自己等的那个回答。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/route-nat)

顺便说一句，这条规则挂在 PREROUTING 上，只管从外面进来的包。宿主机自己去访问 192.0.2.14:8080，走的是 OUTPUT，碰不到它，仍然会被拒绝。要让本机也能用，得在 OUTPUT 上再加一条同样的。

## 回包绕开了宿主机，会怎样

到目前为止，去的包和回的包都从 node-1 经过。如果回包走了别的路呢？

不用特意去造，下面这个再平常不过的访问就会碰上。从 notes-a 里面，访问 notes-b 对外公布的地址 192.0.2.14:8081：

```console
[notes-a]$ curl -m 2 192.0.2.14:8081; echo $?
curl: (28) Connection timed out after 2001 milliseconds
28
[notes-a]$ tcpdump -nn -e -i eth0 tcp
14:20:03.225744 02:00:00:00:00:0a > 02:00:00:00:00:01, ethertype IPv4 (0x0800), length 74: 198.51.100.11.36510 > 192.0.2.14.8081: Flags [S], ... length 0
14:20:03.225885 02:00:00:00:00:0b > 02:00:00:00:00:0a, ethertype IPv4 (0x0800), length 74: 198.51.100.12.8080 > 198.51.100.11.36510: Flags [S.], ... length 0
14:20:03.225891 02:00:00:00:00:0a > 02:00:00:00:00:0b, ethertype IPv4 (0x0800), length 54: 198.51.100.11.36510 > 198.51.100.12.8080: Flags [R], ... length 0
...
```

外面的机器能访问，同一台机器上的邻居反而不能。三行抓包把原因说清楚了。

第一行，notes-a 给 192.0.2.14:8081 发 SYN。node-1 把目的地址改成 198.51.100.12:8080，转给 notes-b。

第二行，notes-b 回答。它看到来客是 198.51.100.11，和自己同一个网段，于是不找网关，经过网桥直接送给了 notes-a，源 MAC 是 `0b`，不是 br0。上一课我们数过，网桥直接转走的包，五个关口一个也不经过，自然没有人把源地址改回去。

第三行，notes-a 收到一个来自 198.51.100.12:8080 的 SYN+ACK。可它找的是 192.0.2.14:8081，从没和 198.51.100.12 打过招呼。它不认，回了一个 `[R]`，意思是立即中止。

所以 NAT 有一个硬性的前提：<strong>谁改的地址，回包就必须再经过谁。</strong>

修法是让回包不得不回来。既然 notes-b 看到同网段的来客就会抄近路，那就把来客也换掉，去和回都落在容器网段的包，源地址改成宿主机：

```console
$ iptables -t nat -A POSTROUTING -s 198.51.100.0/24 -d 198.51.100.0/24 -j MASQUERADE
[notes-a]$ curl -si -m 2 192.0.2.14:8081 | head -2
HTTP/1.1 200 OK
X-Served-By: notes-b
[notes-b]$ tcpdump -nn -e -i eth0 tcp
14:20:05.614417 02:00:00:00:00:01 > 02:00:00:00:00:0b, ethertype IPv4 (0x0800), length 74: 198.51.100.1.36524 > 198.51.100.12.8080: Flags [S], ... length 0
14:20:05.614451 02:00:00:00:00:0b > 02:00:00:00:00:01, ethertype IPv4 (0x0800), length 74: 198.51.100.12.8080 > 198.51.100.1.36524: Flags [S.], ... length 0
...
```

在 notes-b 看来，来访的是 198.51.100.1，也就是 br0，回答自然交给它。node-1 收到以后，照着记录把两头的地址都改回来。

包从容器出来，到宿主机转个身，又回到同一张网里，像发卡一样折返，所以这种做法叫 hairpin NAT。代价也看到了，notes-b 不再知道真正的客人是谁。

网桥那一课提过一个也叫 hairpin 的开关，两者不是一回事。那个开关管的是一帧能不能从进来的插口再出去，这里改的是 IP 地址，而且 notes-a 和 notes-b 本来就在两个插口上。

还有另一条路，就是那一课也提过的 br\_netfilter 模块。加载以后，网桥转发一帧的中途，会把里面的 IP 包也拿去过一遍 iptables 的关口。notes-b 的回答照旧抄近路，可是路上多了一次查连接记录的机会，内核照着记录，把源地址改回 192.0.2.14:8081，notes-a 就认得了。

我删掉刚才那条规则，清空连接记录，换成这个办法：

```console
$ modprobe br_netfilter; cat /proc/sys/net/bridge/bridge-nf-call-iptables
1
[notes-a]$ curl -si -m 2 192.0.2.14:8081 | head -2
HTTP/1.1 200 OK
X-Served-By: notes-b
```

也通了。安装 Kubernetes 时，许多教程要你加载这个模块，并把 `bridge-nf-call-iptables` 设成 1，原因就在这里：同一节点上的两个 Pod 通过服务地址互访时，回包不能抄近路。

## 两根线：从哪根回去

回包走错路，不只发生在容器之间。宿主机自己有两块网卡时，也会遇到。

给 node-1 和 node-2 之间再接一根线，新网卡叫 eth1，网段是 203.0.113.0/24，node-1 是 .14，node-2 是 .12。在 node-1 上也直接跑一个 notes，不放进容器。

它同样监听 8080，和前面的端口映射并不冲突。映射只是一条改地址的规则，没有进程占着宿主机的 8080。而且那条规则只管寄给 192.0.2.14 的包，寄给 203.0.113.14 的，它不碰。

现在让 node-2 用旧地址 192.0.2.12 作源地址，去访问 node-1 的新地址 203.0.113.14：

```console
[node-2]$ curl -s -m 2 --interface 192.0.2.12 --local-port 46000 203.0.113.14:8080; echo $?
# notes
0
$ tcpdump -nn -e -i eth0 tcp
14:20:06.456624 02:00:00:00:02:14 > 02:00:00:00:02:12, ethertype IPv4 (0x0800), length 74: 203.0.113.14.8080 > 192.0.2.12.46000: Flags [S.], ... length 0
...
$ tcpdump -nn -e -i eth1 tcp
14:20:06.456576 02:00:00:00:03:12 > 02:00:00:00:03:14, ethertype IPv4 (0x0800), length 74: 192.0.2.12.46000 > 203.0.113.14.8080: Flags [S], ... length 0
...
```

SYN 从 eth1 进来，回答却从 eth0 出去。因为查路由默认只看目的地址，要回给 192.0.2.12，自然选直连的 eth0。来去走不同的路，叫非对称路由。

这次侥幸通了，但很多环境不允许这样。有人会伪造源地址发包，内核提供了一个检查，叫 rp\_filter，全称是反向路径过滤：收到包时倒过来想，如果要回给这个源地址，会不会从收到它的这块网卡出去？不会，就当作可疑的包丢掉。

先猜一下：把 eth1 的 rp\_filter 设为 1，也就是严格模式，再做同样的访问，会怎样？

1. 照样通，检查的是源地址是否存在，192.0.2.12 是真实存在的
2. 不通，node-1 会回一个拒绝
3. 不通，SYN 在 node-1 上被悄悄丢掉，node-2 只能等到超时

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

回给 192.0.2.12 应该走 eth0，包却是从 eth1 来的，严格模式判定不符，直接丢弃，不回任何消息。另有宽松模式，值是 2，只要求这个源地址有路可回，不管从哪块网卡。

</details>

```console
$ echo 1 > /proc/sys/net/ipv4/conf/eth1/rp_filter
[node-2]$ curl -s -m 2 --interface 192.0.2.12 203.0.113.14:8080; echo $?
28
$ nstat | grep -i Reverse
TcpExtIPReversePathFilter       2                  0.0
```

超时了。没有日志，抓包还能看到 SYN 到了网卡，只有这个计数器告诉你，有 2 个包因为反向路径不符被丢掉，一个是最初的 SYN，一个是隔了一秒的重发。

正经的解决办法，是让回答从来的那根线回去。目的地址相同，却想走不同的路，就得让查路由时多看一个条件，比如源地址。这叫策略路由。

其实内核里的路由表一直不止一张。查哪张，由一组规则决定，从编号小的开始问：

```console
$ ip rule
0:	from all lookup local
32766:	from all lookup main
32767:	from all lookup default
```

local 表记着本机自己的地址，main 就是平时 `ip route` 看到的那张。我加一条规则，凡是源地址为 203.0.113.14 的，去查 100 号表，而那张表里只写着一条，从 eth1 走。这里没有写 `via` 网关，是因为 eth1 那头直接连着 node-2，它会在这根线上应答对 192.0.2.12 的 ARP 询问。真实的机房里，通常要写上那个网段的网关：

```console
$ ip rule add from 203.0.113.14 table 100; ip route add default dev eth1 table 100
$ ip rule; ip route show table 100
0:	from all lookup local
32765:	from 203.0.113.14 lookup 100
32766:	from all lookup main
32767:	from all lookup default
default dev eth1 scope link 
$ ip route get 192.0.2.12 from 203.0.113.14; ip route get 192.0.2.12
192.0.2.12 from 203.0.113.14 dev eth1 table 100 uid 0 
    cache 
192.0.2.12 dev eth0 src 192.0.2.14 uid 0 
    cache 
[node-2]$ curl -s -m 2 --interface 192.0.2.12 203.0.113.14:8080; echo $?
# notes
0
```

同样是去 192.0.2.12，用哪个地址当源，就走哪块网卡。来去走了同一根线。

rp\_filter 的严格检查也通过了。它倒过来想的时候，用的是假想的回包：源地址是收到的包的目的地址 203.0.113.14，目的地址是 192.0.2.12。照这个去查，正好命中新加的规则，出口是 eth1，和包进来的网卡一致。

以后你会看到，不少容器网络方案都会往这里加规则、加路由表。看到陌生的 `ip rule`，按编号从小到大读一遍，就知道包会听谁的。

## 总结

容器现在能走出这台机器，外面的人也能找到它了。

出门时在 POSTROUTING 换上宿主机的源地址，进门时在 PREROUTING 换成容器的目的地址，回程照着连接跟踪的记录改回来。这一切都要求回包再次经过改地址的那台机器。绕开了，对方收到的就是一个不认识的回答。

回头看整个第四部分，我们从一根线开始，接上网桥，打开转发，摸清了五个关口，最后用两种 NAT 连通内外。Docker 在单台机器上做的容器网络，主要就是这些东西，没有一样是它发明的。

现在，一台机器上的事情基本齐了。notes 有自己的视野、限额、根目录和网络，用标准的镜像分发，有守门人看着，外面也能访问它。

可是，这台机器要是坏了呢？它上面的 notes 全都会消失。就算不坏，用的人多了，一台也不够。于是你又找来两台机器，准备跑上十份 notes。

那么，哪一份放在哪台机器上？端口怎么分才不会撞？某台机器半夜断电，谁来发现，谁把少掉的几份补到别处？补过去以后，地址变了，访问的人又怎么知道？

这些问题，前面学过的任何一个系统调用都回答不了。下一部分，我们离开单台机器，去看怎样管理一群机器。

## 换个地方想一想

节点上用 DNAT 把 192.0.2.14:8081 转给容器。外面的机器访问正常，同一个网桥上的另一个容器访问 192.0.2.14:8081 却总是超时。在它的网卡上抓包，能看到 SYN+ACK 回来了，源地址却是目标容器自己的地址。原因是什么？

1. 目标容器没有监听端口
2. DNAT 规则没有命中，包没有被改写
3. 回包由网桥直接送达，没有经过宿主机改回源地址

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

能收到来自目标容器的 SYN+ACK，说明 DNAT 生效了，端口也有人听。问题在于两个容器同网段，回包抄了近路，源地址没有被改回 192.0.2.14，发起方不认。让回包经过宿主机即可，例如对这类流量再做一次 MASQUERADE。

</details>

## 关联实测

- [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md)：192.0.2.0/24 只用于隔离实验中的文档地址。端点计数包含 ARP 等协议，本次没有逐包抓包，也未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。

## 来源

2026-12-25 实测，同一段会话。一台一次性虚拟机充当 node-1，内核 5.14.0-570.25.1.el9\_6.x86\_64，2 个 CPU，关闭了 IPv6；iptables 1.8.10（nf\_tables）。node-2 与网关由同一虚拟机里的另外两个网络空间充当。地址全部是文档网段，MAC 为便于辨认而指定。换了规则再做新实验之前，都清空过连接记录，正文没有逐次写出。虚拟机里没有模块目录，\`modprobe\` 实际由 \`insmod\` 代为加载同一个模块。源码引自 Linux v5.14。

- [Linux v5.14：net/ipv4/ip\_forward.c](<https://github.com/torvalds/linux/blob/v5.14/net/ipv4/ip_forward.c>)：转发时检查并递减 TTL，再过 FORWARD
- [Linux v5.14：nf\_nat\_core.c](<https://github.com/torvalds/linux/blob/v5.14/net/netfilter/nf_nat_core.c>)：选取不重复的地址与端口，依据连接记录改写后续的包
- [Linux：ip-sysctl](<https://docs.kernel.org/networking/ip-sysctl.html>)：ip\_forward 与 rp\_filter 的取值
- [RFC 3704](<https://www.rfc-editor.org/rfc/rfc3704>)：严格与宽松两种反向路径检查
- [iptables-extensions(8) — Linux manual page](<https://man7.org/linux/man-pages/man8/iptables-extensions.8.html>)：MASQUERADE、SNAT、DNAT
- [ip-rule(8) — Linux manual page](<https://man7.org/linux/man-pages/man8/ip-rule.8.html>)：三条默认规则与按优先级查表
- [Docker：Port publishing and mapping](<https://docs.docker.com/engine/network/port-publishing/>)：端口映射

## 相关的值班

- [清晨一批节点接连失联，新补的节点却没事](missing-rule.md)

上一篇：[Netfilter 与连接跟踪：包穿过内核时要过的五道关](netfilter-conntrack.md) · 下一篇：[为什么需要编排](why-orchestrate.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
