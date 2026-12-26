# Network Namespace 与 veth：给容器接出第一根网线

<a id="veth-发出去的帧谁会收到"></a>
<a id="步骤-1建立接口归属"></a>
<a id="步骤-2核对出接口"></a>
<a id="步骤-3观察双向计数"></a>
<a id="步骤-4改变一个条件"></a>
<a id="步骤-5恢复并复测"></a>
<a id="veth-交付的是以太帧"></a>
<a id="计数与故障方向"></a>

第四部分 容器网络

给 notes 一个自己的网络空间，8080 就不用抢了，可它也从此谁都找不到。这一课亲手拉一根虚拟网线进去，再跟着一个包，看它怎样从这一头到那一头。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/veth-pair) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

到现在为止，凡是能用 `curl` 访问到的 notes，都和宿主机共用一套网络。代价我们早就见过：第二个 notes 想要 8080，内核直接告诉它，这个地址有人占了。

再往前一点，手工做 `box` 的时候，那九件事里没有一件和网络有关。当时我说过，网络要单独讲。现在就从这里补上。

起容器的活儿，上一部分已经交给了 containerd。不过这一部分只想看网络，所以换回手工做的 `box`，它够轻便，改起来也方便。根目录还是第二部分那一份，网页标题也就还是 `# notes`。

办法你应该能猜到。主机名打架，就给每人一份主机名；编号打架，就给每人一本花名册。网络打架，那就给每个容器一份自己的网络。

## 加一个标志，两个 8080 都起来了

改动只有一处。`box.c` 里调用 `clone` 的那一行，再多带一个标志 `CLONE_NEWNET`：

```c
                  CLONE_NEWPID | CLONE_NEWNS | CLONE_NEWUTS | CLONE_NEWIPC | CLONE_NEWNET | SIGCHLD, NULL);
```

重新编译，然后连着起两个 notes。注意看第二个还会不会报错：

```console
$ ./box notes-a image notes &
2026/12/25 14:12:27 notes v2: pid=1 host=notes-a, listening on :8080
$ ./box notes-b image notes &
2026/12/25 14:12:28 notes v2: pid=1 host=notes-b, listening on :8080
$ ps -C notes -o pid,ppid,args
  PID  PPID COMMAND
  289   287 notes
  300   298 notes
```

两个都在监听 8080，谁也没有抱怨。那个从第一部分拖到现在的麻烦，一个标志就解决了。

记住两个编号，289 是 notes-a，300 是 notes-b，后面要靠它们找到各自的网络空间。

这份新的网络叫作 Network Namespace，网络空间。它和前面几种空间一样，也有一张入场券，放在 `/proc/PID/ns/net`。比一下宿主机的 shell 和这两个进程：

```console
$ readlink /proc/self/ns/net /proc/289/ns/net /proc/300/ns/net
net:[4026531840]
net:[4026532003]
net:[4026532044]
```

三个号码各不相同，说明三者各在各的空间里。

先猜一下：现在回到宿主机的终端，敲 curl localhost:8080，会得到什么？

1. 得到 notes-a 的回答，因为它先启动
2. 连接被拒绝，宿主机的 8080 上没有人在监听
3. 随机得到其中一个的回答

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

端口是各个网络空间自己的东西。两个 notes 占的是各自空间里的 8080，宿主机的 8080 依然空着，所以内核直接回绝。

</details>

```console
$ curl localhost:8080; echo $?
curl: (7) Failed to connect to localhost port 8080: Connection refused
7
```

端口不打架了，可是连宿主机都找不到它们了。隔离做得太干净，也是个问题。

## 新的网络空间里有什么

我们走进 notes-a 的网络空间看一看。用的还是 `nsenter`，`-t 289` 指定目标进程，`-n` 表示只换网络空间，别的都不换。这样一来，手里的工具仍是宿主机的，看到的网络却是容器的：

```console
$ nsenter -t 289 -n ip addr
1: lo: <LOOPBACK> mtu 65536 qdisc noop state DOWN group default qlen 1000
    link/loopback 00:00:00:00:00:00 brd 00:00:00:00:00:00
```

只有一块回环网卡，状态还是 DOWN，连地址都没有。同一行里的 mtu、qdisc、group、qlen 说的是包长和排队，后面还会反复出现，这一课都可以跳过。

这条命令后面要反复用，我做个约定。提示符写成 `[notes-a]$` 的命令，都是这样用 `nsenter` 进到 notes-a 的网络空间里执行的，`[notes-b]$` 同理。只写 `$` 的，照旧是宿主机 node-1。

```console
[notes-a]$ ip route; ip neigh
[notes-a]$ curl localhost:8080; echo $?
curl: (7) Couldn't connect to server
7
[notes-a]$ ip link set lo up; curl localhost:8080
# notes
```

第一行查路由表和邻居表，什么都没打印，两张表都是空的。

第二条更有意思。notes 明明就在这个空间里监听着，它自己访问自己居然也不通。原因是回环网卡没有启用，127.0.0.1 这个地址还不存在。用 `ip link set lo up` 把它打开，马上就有了回答。平时你感觉不到这一步，是因为开机时系统替你做了。

所以，新的网络空间是一套从零开始的网络。网卡、地址、路由表、邻居表、监听着的端口，每一样都是自己的一份。后面会讲到的防火墙规则和连接记录也一样，连 `/proc/sys/net` 下面的许多内核开关，也是各管各的。

<strong>端口冲突消失，是因为「端口被谁占着」这张表，每个网络空间各有一张。</strong>

## 虚拟的网线：一次创建两块网卡

要让容器和外面说话，得有一块网卡，而且这块网卡的另一头要通向外面。

先弄清楚网卡在内核里是什么。对内核来说，一块网卡就是一个叫 `net_device` 的结构体，里面记着名字、MAC 地址、收发计数，还有一个最要紧的东西，发送函数。上层要发包，就调用它。至于这个函数是去驱动一块真的硬件，还是做点别的什么，上层并不关心。

结构体里还有一项，记着这块网卡属于哪个网络空间。<strong>一块网卡在任何时刻只能属于一个网络空间。</strong> 这就有点为难了：把网卡放在容器里，宿主机就看不见它；留在宿主机，容器又用不上。

既然一块不行，那就用两块，一边放一块，中间连起来。Linux 里真有这么一种设备，叫 veth，v 是 virtual，虚拟的以太网卡。它从来不单独出现，一创建就是一对：

```console
$ ip link add veth-a type veth peer name tmp-a
$ ip link show type veth
2: tmp-a@veth-a: <BROADCAST,MULTICAST,M-DOWN> mtu 1500 qdisc noop state DOWN mode DEFAULT group default qlen 1000
    link/ether 0e:cf:82:58:93:8a brd ff:ff:ff:ff:ff:ff
3: veth-a@tmp-a: <BROADCAST,MULTICAST,M-DOWN> mtu 1500 qdisc noop state DOWN mode DEFAULT group default qlen 1000
    link/ether 0a:b7:d0:79:d5:64 brd ff:ff:ff:ff:ff:ff
```

一条命令，多出两块网卡，编号 2 和 3。名字里的 `@` 后面写着它的对端是谁，你可以把它们看成一根网线的两个插头。

现在两个插头都在宿主机这边。把其中一个送进 notes-a 的网络空间，顺便改名叫 eth0，再两边各看一眼：

```console
$ ip link set tmp-a netns 289 name eth0
$ ip link show type veth
3: veth-a@if2: <BROADCAST,MULTICAST> mtu 1500 qdisc noop state DOWN mode DEFAULT group default qlen 1000
    link/ether 0a:b7:d0:79:d5:64 brd ff:ff:ff:ff:ff:ff link-netnsid 0
[notes-a]$ ip link show type veth
2: eth0@if3: <BROADCAST,MULTICAST> mtu 1500 qdisc noop state DOWN mode DEFAULT group default qlen 1000
    link/ether 0e:cf:82:58:93:8a brd ff:ff:ff:ff:ff:ff link-netnsid 0
```

宿主机上只剩 veth-a，另一块到了容器里。`@` 后面的名字变成了 `if2`、`if3`，因为对端已经不在同一个空间，报名字没有意义，只好报编号。行尾多出来的 `link-netnsid`，是对端所在空间的代号，不用管它。

这个编号很实用。以后你在容器里看到 `eth0@if3`，到宿主机上找编号为 3 的网卡，就是这根线的另一头。

## 只插好一头，线是不通的

接下来给两头配地址，然后启用。为了后面读抓包方便，我还把两头的 MAC 改成了好认的样子，宿主机这头以 `01:0a` 结尾，容器那头以 `00:0a` 结尾。

先只动宿主机这一头：

```console
$ ip addr add 198.51.100.1/24 dev veth-a; ip link set veth-a up
$ ip addr show veth-a
3: veth-a@if2: <NO-CARRIER,BROADCAST,MULTICAST,UP> mtu 1500 qdisc noqueue state LOWERLAYERDOWN group default qlen 1000
    link/ether 02:00:00:00:01:0a brd ff:ff:ff:ff:ff:ff link-netnsid 0
    inet 198.51.100.1/24 scope global veth-a
       valid_lft forever preferred_lft forever
```

尖括号里有 `UP`，说明我们已经启用了它。可前面还有一个 `NO-CARRIER`，意思是没有载波，也就是线路不通。

真的网卡没插网线时也会这样。veth 没有线可插，它的规矩是，两头都启用了才算接通。这时去访问容器，只会失败：

```console
$ curl 198.51.100.11:8080; echo $?
curl: (7) Failed to connect to 198.51.100.11 port 8080: No route to host
7
```

再把容器那一头也启用，线就通了：

```console
[notes-a]$ ip addr add 198.51.100.11/24 dev eth0; ip link set eth0 up
$ ip addr show veth-a
3: veth-a@if2: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000
...
[notes-a]$ ip addr show eth0; ip route
2: eth0@if3: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000
    link/ether 02:00:00:00:00:0a brd ff:ff:ff:ff:ff:ff link-netnsid 0
    inet 198.51.100.11/24 scope global eth0
       valid_lft forever preferred_lft forever
198.51.100.0/24 dev eth0 proto kernel scope link src 198.51.100.11 
```

`NO-CARRIER` 没了，换成 `LOWER_UP`，表示底下的线路也好了。以后排查容器网络，看到一块 veth 挂着 `NO-CARRIER`，先去看对端：它可能没启用。

最后一行是新出现的路由。我们没有写过它，是配地址的时候内核自动加的。地址写成 198.51.100.11/24，等于告诉内核，前 24 位相同的那些地址都和我在同一根线上，不用找网关。`proto kernel` 就是「内核自己加的」。

## 跟着一个包，看两头

终于可以访问了。我在线的两头各开一个 tcpdump，先清空宿主机的邻居表，再从宿主机发一个请求：

```console
$ ip neigh flush all
$ curl -si 198.51.100.11:8080
HTTP/1.1 200 OK
X-Served-By: notes-a
...
```

回答来自 notes-a。先看宿主机这头抓到的前几个包，后面的我略去了：

```console
$ tcpdump -nn -e -i veth-a
14:12:31.910379 02:00:00:00:01:0a > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 198.51.100.11 tell 198.51.100.1, length 28
14:12:31.910406 02:00:00:00:00:0a > 02:00:00:00:01:0a, ethertype ARP (0x0806), length 42: Reply 198.51.100.11 is-at 02:00:00:00:00:0a, length 28
14:12:31.910408 02:00:00:00:01:0a > 02:00:00:00:00:0a, ethertype IPv4 (0x0800), length 74: 198.51.100.1.58008 > 198.51.100.11.8080: Flags [S], ... length 0
14:12:31.910431 02:00:00:00:00:0a > 02:00:00:00:01:0a, ethertype IPv4 (0x0800), length 74: 198.51.100.11.8080 > 198.51.100.1.58008: Flags [S.], ... length 0
...
```

这套流程你在第一部分见过。宿主机要给 198.51.100.11 发包，查路由，知道从 veth-a 直接送出去。可是以太网头里要填对方的 MAC，邻居表里没有，只好先广播一句 ARP：谁是 198.51.100.11，请告诉 198.51.100.1。

容器那头回答：是我，我的 MAC 是 `02:00:00:00:00:0a`。拿到答案，第三行的 SYN 才发出去，目的 MAC 正是刚问来的那个。

再看容器那头的 eth0，同样的四个包：

```console
[notes-a]$ tcpdump -nn -e -i eth0
14:12:31.910392 02:00:00:00:01:0a > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 198.51.100.11 tell 198.51.100.1, length 28
14:12:31.910405 02:00:00:00:00:0a > 02:00:00:00:01:0a, ethertype ARP (0x0806), length 42: Reply 198.51.100.11 is-at 02:00:00:00:00:0a, length 28
14:12:31.910411 02:00:00:00:01:0a > 02:00:00:00:00:0a, ethertype IPv4 (0x0800), length 74: 198.51.100.1.58008 > 198.51.100.11.8080: Flags [S], ... length 0
14:12:31.910429 02:00:00:00:00:0a > 02:00:00:00:01:0a, ethertype IPv4 (0x0800), length 74: 198.51.100.11.8080 > 198.51.100.1.58008: Flags [S.], ... length 0
...
```

一个字节都没有变，MAC、IP、端口全都一样，只有时间差了几微秒。只看末三位，第一行的询问在 veth-a 上是 379，到 eth0 上是 392；第二行的回答反过来，eth0 先看到，是 405，veth-a 后看到，是 406。

两边的计数也对得上。看宿主机这头的发送 TX，和容器那头的接收 RX：

```console
$ ip -s link show veth-a
...
    RX:  bytes packets errors dropped  missed   mcast           
           460       5      0       0       0       0 
    TX:  bytes packets errors dropped carrier collsns           
           528       7      0       4       0       0 
[notes-a]$ ip -s link show eth0
...
    RX:  bytes packets errors dropped  missed   mcast           
           528       7      0       0       0       0 
    TX:  bytes packets errors dropped carrier collsns           
           460       5      0       0       0       0 
```

我发出 7 个包 528 字节，你收到 7 个包 528 字节，反方向也一样。TX 一栏还有 4 个 dropped，那是前面线路没通时发出去的，当场就被丢掉了。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/veth-pair)

有问有答的样子看过了。要是问一个不存在的地址呢？比如 198.51.100.99：

```console
$ time curl 198.51.100.99:8080; echo $?
curl: (7) Failed to connect to 198.51.100.99 port 8080: No route to host

real	0m3.100s
...
7
$ tcpdump -nn -e -i veth-a arp
14:12:32.684973 02:00:00:00:01:0a > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 198.51.100.99 tell 198.51.100.1, length 28
14:12:33.728140 02:00:00:00:01:0a > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 198.51.100.99 tell 198.51.100.1, length 28
14:12:34.752124 02:00:00:00:01:0a > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 198.51.100.99 tell 198.51.100.1, length 28
...
```

内核每隔一秒左右问一次，连问三次没人应，就放弃了，前后正好三秒。报的错是 `No route to host`，字面上是没有路由，其实路由有，是找不到人。

邻居表里也留下了痕迹。刚访问过的 198.51.100.11 标着 `REACHABLE`，意思是不久前才确认过它在。198.51.100.99 先是 `INCOMPLETE`，表示正在问，过几秒再看，变成了 `FAILED`：

```console
$ ip neigh
198.51.100.99 dev veth-a INCOMPLETE 
198.51.100.11 dev veth-a lladdr 02:00:00:00:00:0a REACHABLE 
$ ip neigh
198.51.100.99 dev veth-a FAILED 
198.51.100.11 dev veth-a lladdr 02:00:00:00:00:0a REACHABLE 
```

这三秒很有用。同样是连不上，立刻被拒绝，说明机器找到了，只是端口没人听；等三秒左右报 `No route to host`，多半是同一网段里没有这个地址；一直等到超时，那就是包送出去了却没有回音。三种失败，对应三个不同的排查方向。

## 发送，就是让对面接收

那么 veth 的发送函数里，到底写了什么？下面是主干，略去了和高速模式有关的分支：

```c
// drivers/net/veth.c，v5.14，节选
static netdev_tx_t veth_xmit(struct sk_buff *skb, struct net_device *dev)
{
	...
	rcv = rcu_dereference(priv->peer);
	...
	if (likely(veth_forward_skb(rcv, skb, rq, use_napi) == NET_RX_SUCCESS)) {
	...
}
static int veth_forward_skb(struct net_device *dev, struct sk_buff *skb,
			    struct veth_rq *rq, bool xdp)
{
	return __dev_forward_skb(dev, skb) ?: xdp ?
		veth_xdp_rx(rq, skb) :
		netif_rx(skb);
}
```

`skb` 就是那个包在内核里的样子。`priv->peer` 是对端网卡，创建时就互相记下了。发送函数取出对端，把包的主人改成它，然后调用 `netif_rx`。

`netif_rx` 我们在讲回环网卡时见过，它的意思是「有一块网卡收到了一个包，请处理」。也就是说，这里没有电信号，也没有把数据再抄一份，内核只是改了一下包的归属，然后声称是对面那块网卡收到的。

<strong>veth 的本质，就是把一块网卡的「发送」，直接变成另一块网卡的「接收」。</strong> 两块网卡恰好在两个网络空间里，包就这样过了界。

过界时还有一次清理。`__dev_forward_skb` 发现两块网卡分属不同的空间，会把包上附带的本地信息擦掉，比如它在原来那边查到的路由。到了对面，一切重新查起。

接下来是谁在处理这个包呢？第一部分讲过，收包的后半程由软中断来做。这里没有硬件来打断 CPU，软中断是谁触发的？

内核自带的跟踪功能可以给出答案。下面的小脚本，会在内核走到指定函数时，记下是谁一层层调用过来的：

```bash
# stack.sh 函数... -- 命令：命令运行期间，每当内核走到这些函数，就记下是谁一层层调用到它的
cd /sys/kernel/tracing
while [ "$1" != -- ]; do echo $1; shift; done > set_ftrace_filter; shift
echo function > current_tracer; echo 1 > options/func_stack_trace; echo > trace
echo 1 > tracing_on; "$@"; echo 0 > tracing_on
grep -v -e '^#' -e 0xffff -e '<stack trace>' trace
echo nop > current_tracer
```

我们盯住两个函数：发送用的 `veth_xmit`，和 TCP 收包的入口 `tcp_v4_rcv`。跟踪之前先空跑一次 curl，让邻居表里有对方的 MAC，这样抓到的第一个包就是 SYN，不会是 ARP。

输出里每一组的第一行，依次是进程名和编号、方括号里的 CPU 编号、一串可以跳过的状态标记、开机以来的秒数，最后是走到了哪个函数。下面带箭头的几行要从下往上读，越往下越早。先看 SYN 发出去的那一刻：

```console
$ curl -s -o /dev/null 198.51.100.11:8080; bash stack.sh veth_xmit tcp_v4_rcv -- curl -s -o /dev/null 198.51.100.11:8080 | head -64
            curl-423     [001] b......    15.513702: veth_xmit <-dev_hard_start_xmit
 => veth_xmit
 => dev_hard_start_xmit
 => __dev_queue_xmit
 => ip_finish_output2
 => __ip_queue_xmit
 => __tcp_transmit_skb
 => tcp_connect
 => tcp_v4_connect
...
 => __sys_connect
 => __x64_sys_connect
 => do_syscall_64
 => entry_SYSCALL_64_after_hwframe
```

最底下是 curl 发起的系统调用 connect。往上走，TCP 层造出 SYN，IP 层查路由，`ip_finish_output2` 查邻居表填好 MAC，最后落到 `veth_xmit` 手里。

紧接着是第二条，同一个 SYN 已经到了容器那边的 TCP 层：

```console
            curl-423     [001] ...s1..    15.513732: tcp_v4_rcv <-ip_protocol_deliver_rcu
 => tcp_v4_rcv
 => ip_protocol_deliver_rcu
 => ip_local_deliver_finish
 => __netif_receive_skb_one_core
 => process_backlog
 => __napi_poll
 => net_rx_action
 => handle_softirqs
 => do_softirq
 => __local_bh_enable_ip
 => ip_finish_output2
 => __ip_queue_xmit
...
 => entry_SYSCALL_64_after_hwframe
```

看最左边，进程还是 curl，编号 423，CPU 也没换。中间的 `net_rx_action` 就是收包的软中断，再往下，仍旧是 curl 的那次 connect。

原来 `netif_rx` 把包放进当前 CPU 的待收队列，记下「有软中断要做」。发送这边刚一收尾，内核发现有活儿，就借着 curl 正占用的 CPU，当场把接收也做了。从发出到收到，隔了 30 微秒，这个过程里 notes 的进程还没有醒过来。

这也解释了容器网络的开销在哪里。没有多出来的拷贝，但包要多走一遍协议栈，花的是发送方的 CPU。

## 第二根线，麻烦来了

一根线通了，照样子给 notes-b 也拉一根。宿主机这头叫 veth-b，用 198.51.100.2，容器里是 198.51.100.12：

```console
$ ip link add veth-b type veth peer name tmp-b
$ ip link set tmp-b netns 300 name eth0
$ ip addr add 198.51.100.2/24 dev veth-b; ip link set veth-b up
[notes-b]$ ip link set lo up; ip addr add 198.51.100.12/24 dev eth0; ip link set eth0 up
$ ip route
198.51.100.0/24 dev veth-a proto kernel scope link src 198.51.100.1 
198.51.100.0/24 dev veth-b proto kernel scope link src 198.51.100.2 
```

先猜一下：看最后两条路由，目的网段一模一样。现在从宿主机访问 198.51.100.12，也就是 notes-b，会怎样？

1. 通，内核会在两根线上都问一遍，谁答应就发给谁
2. 不通，内核只挑其中一条路由，包从 veth-a 出去，那头只有 notes-a
3. 时通时不通，两条路由轮流使用

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

查路由的结果只有一条。两条同样具体时，内核用排在前面的那条，于是 ARP 只在 veth-a 上问，notes-b 在另一根线上，根本听不见。

</details>

```console
$ curl 198.51.100.12:8080; echo $?
curl: (7) Failed to connect to 198.51.100.12 port 8080: No route to host
7
$ ip route get 198.51.100.12
198.51.100.12 dev veth-a src 198.51.100.1 uid 0 
...
```

果然选了 veth-a。补救的办法有一个，专门给 notes-b 写一条更具体的路由，只管它一个地址。`/32` 表示 32 位全部要对上，内核总是优先用更具体的：

```console
$ ip route add 198.51.100.12/32 dev veth-b
$ curl -si 198.51.100.12:8080
HTTP/1.1 200 OK
X-Served-By: notes-b
...
```

宿主机到两个容器都通了。可是两个容器之间呢？

```console
[notes-a]$ curl 198.51.100.12:8080; echo $?
curl: (7) Failed to connect to 198.51.100.12 port 8080: No route to host
7
$ tcpdump -nn -e -i veth-a arp
14:12:50.242361 02:00:00:00:00:0a > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 198.51.100.12 tell 198.51.100.11, length 28
...
```

notes-a 以为 198.51.100.12 和自己在同一根线上，便在自己的 eth0 上喊。可这根线的另一头只有宿主机，宿主机听见了，发现问的不是自己，就不吭声。

最后收一下场。让 notes-b 退出，再看宿主机上的网卡：

```console
$ kill -TERM 300; sleep 1; ip link show type veth
2026/12/25 14:12:53 notes: got terminated, no new requests
2026/12/25 14:12:53 notes: bye
3: veth-a@if2: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP mode DEFAULT group default qlen 1000
    link/ether 02:00:00:00:01:0a brd ff:ff:ff:ff:ff:ff link-netnsid 0
```

veth-b 也不见了。notes-b 是那个网络空间里唯一的进程，它一走，空间没人用了，内核就把空间和里面的网卡一起回收。veth 总是成对的，一头没了，另一头也跟着消失。

## 总结

notes 有了自己的网络空间，也接通了第一根线。

网络空间是一整套从零开始的网络，网卡、地址、路由表、邻居表、端口都各有一份，所以两个 8080 可以相安无事。代价是它一开始与世隔绝。veth 一次创建两块网卡，一头留在宿主机，一头送进容器，这头发送就等于那头接收，包便跨过了边界。

Kubernetes 给每个 Pod 接网络，第一步做的就是你刚才敲的这几条命令，只不过由一个叫 CNI 插件的程序来敲。如果新建的容器迟迟起不来，报错里提到网络，就可以从网卡在不在、两头启用没有、地址配了没有查起。

但是这一课留了个尾巴。一根线只能连两头，两个容器各拉一根线到宿主机，彼此仍然听不见。难道要在每两个容器之间都拉一根？三个容器要三根，十个就要四十五根，每个容器里还得插九块网卡。

现实中的机房不是这样布线的。大家都把网线插到同一台设备上，由它来转。下一课，我们就在宿主机里造一台这样的设备。

## 换个地方想一想

一个容器访问不了同网段的另一个容器。你在宿主机上看它的 veth，显示 NO-CARRIER 和 UP。最可能的情况是？

1. 宿主机的防火墙拦住了它
2. 容器里那一头的网卡没有启用，这根线还没有接通
3. 对方容器里没有程序监听端口

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

UP 说明宿主机这头已经启用，NO-CARRIER 说明线路没通，而 veth 要两头都启用才算接通，所以该去看容器里的那一头。防火墙和端口的问题都不会影响线路状态，而且端口没人监听时，会立刻得到「连接被拒绝」。

</details>

## 关联实测

- [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md)：192.0.2.0/24 只用于隔离实验中的文档地址。端点计数包含 ARP 等协议，本次没有逐包抓包，也未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

2026-12-25 实测，同一段会话。一台一次性虚拟机充当 node-1，内核 5.14.0-570.25.1.el9\_6.x86\_64，2 个 CPU，关闭了 IPv6；iproute2、tcpdump 4.99.0，容器用第二部分的 box。地址全部是文档网段，部分网卡的 MAC 为便于辨认而指定。源码引自 Linux v5.14。

- [network\_namespaces(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/network_namespaces.7.html>)：网络空间隔离的内容，以及物理网卡和 veth 在空间销毁时的去向
- [veth(4) — Linux manual page](<https://man7.org/linux/man-pages/man4/veth.4.html>)：成对创建、发送即对端接收、一端关闭则两端都不通
- [Linux v5.14：drivers/net/veth.c](<https://github.com/torvalds/linux/blob/v5.14/drivers/net/veth.c>)：veth\_xmit、veth\_forward\_skb 与 veth\_open
- [Linux v5.14：include/linux/netdevice.h](<https://github.com/torvalds/linux/blob/v5.14/include/linux/netdevice.h>)：net\_device，以及跨空间转交时擦除包上的附带信息
- [arp(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/arp.7.html>)：邻居表与重试次数
- [Linux：ftrace](<https://docs.kernel.org/trace/ftrace.html>)：function 跟踪器与 func\_stack\_trace 选项

## 相关的值班

- [扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md)

上一篇：[containerd 与 shim：容器身后的守门人](shim-task.md) · 下一篇：[网桥：宿主机里的一台虚拟交换机](bridge-fdb.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
