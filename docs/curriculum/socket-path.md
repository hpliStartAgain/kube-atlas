# 一个请求怎样到达进程：从网线、协议栈到 read

第一部分 一个程序怎样跑起来

敲下 curl 回车以后，那一串 buy milk 怎样从另一台机器出发，穿过路由、ARP、网卡中断与内核协议栈，最后出现在 notes 的 read 返回值里？这一课把收包的全程逐步拆开。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/socket-path) · 约 24 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课，我们在 notes 打开的文件描述符里，看到了一个不属于磁盘、也不在目录树里的成员：`3 -> socket:[...]`。

这一课我们顺着它走完第一部分最后一条线。当你在另一台机器上敲下 `curl -d 'buy milk' http://192.0.2.14:8080/` 并按下回车，这几个字符究竟经过了哪些关口，才最终出现在 notes 的 read 返回值里？

先认识两台实验机，它们接在同一个局域网里（同一局域网里的 IP 范围叫网段，负责把发往其他网段的包转出去的出口机器叫网关）。

服务端叫 node-1，地址 192.0.2.14，网卡硬件地址 `02:00:00:00:02:14`，上面跑着监听 8080 端口的 notes，编号 9383；客户端叫 node-2，地址 192.0.2.12，硬件地址 `02:00:00:00:02:12`；这个网段的网关是 192.0.2.1。下面命令前的 `[node-1]` 和 `[node-2]` 表示这条命令在哪台机器上执行。

## 先看谁在等，以及报文怎样一层层包起来

请求发出去之前，先去 node-1 上看看 notes 是怎么等着收包的。`ss -ltnp` 的四个字母分别表示看监听、看 TCP、保留数字不翻域名、显示进程名：

```console
[node-1]$ ss -ltnp "sport = :8080"
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
LISTEN 0      4096         0.0.0.0:8080      0.0.0.0:*    users:(("notes",pid=9383,fd=3))
[node-1]$ ls -l /proc/9383/fd | grep socket
lrwx------ 1 root root 64 Dec 25 18:01 3 -> socket:[59255]
```

两处看到的是同一个东西：9383 号进程的 3 号描述符，它背后是一个编号 59255 的套接字，也就是 socket。监听地址写着 `0.0.0.0:8080`，表示接受发往本机任意地址 8080 端口的连接；对端写着 `0.0.0.0:*`，因为监听套接字只管接新连接，本身不属于某一次通话。

还要留心 `Recv-Q` 和 `Send-Q` 这两列。对已经建好的连接，它们记的是收发缓冲区里的字节数；但对处于 LISTEN 状态的监听套接字，含义变了：`Send-Q` 里的 4096 是排队等 accept 的连接上限，`Recv-Q` 里的 0 是眼下已经排在队列里的连接数。过一会儿我们会亲眼看着它从 0 变成 1。

现在把视线移到客户端 node-2。curl 要把 `POST / HTTP/1.1` 连同 `buy milk` 一共 156 个字节送给 node-1，它不能把这 156 字节直接扔上网线。

网线上跑着许许多多发往不同机器、不同程序的流量。为了把这 156 字节准确交到 9383 号进程手里，内核必须像套信封一样，在它外面一层一层包上三个头：

- 最里层套上 TCP 头，这次用了 32 字节，里面写着源端口 45678、目的端口 8080、序号和确认号。它回答的是：送到那台机器以后，交给哪个 socket？
- 中间层套上 IP 头，20 字节，里面写着源地址 192.0.2.12、目的地址 192.0.2.14，以及上层协议号 6 代表 TCP。它回答的是：最终送到哪台机器？
- 最外层套上以太网帧头，14 字节，里面写着这一跳的源 MAC 地址、目的 MAC 地址，以及里面装的是 IPv4。它回答的是：顺着眼前这根网线，这一跳交给谁？

四个部分加起来，14 加 20 加 32 加 156，正好是一帧 222 字节的数据。前三层谁也不看 HTTP 正文里写的到底是 buy milk 还是别的什么，各层只认自己那一层信封上的地址。

## 发包之前：查路由，再用 ARP 问对方在哪里

信封怎么套清楚了，可 node-2 的内核真要填这三个头时，立刻会遇到两个实际问题。

第一个问题：这个包该从哪张网卡发出去，下一跳交给谁？内核去翻自己的路由表，我们可以用 `ip route get` 直接替它问三个不同目的地怎么走：

```console
[node-2]$ ip route get 192.0.2.14
192.0.2.14 dev eth0 src 192.0.2.12 uid 0
[node-2]$ ip route get 198.51.100.7
198.51.100.7 via 192.0.2.1 dev eth0 src 192.0.2.12 uid 0
[node-2]$ ip route get 127.0.0.1
local 127.0.0.1 dev lo src 127.0.0.1 uid 0
```

三个答案各不一样。去同网段的 192.0.2.14，直接从 `eth0` 送过去；去别的网段的 198.51.100.7，得先交给网关 192.0.2.1；去 127.0.0.1，走本机的回环接口 `lo`。

紧接着是第二个问题：知道从 `eth0` 直送 192.0.2.14 了，可最外层的以太网头需要填对方的 MAC 地址，node-2 还不知道 192.0.2.14 的网卡硬件地址是什么。

内核先翻本地的邻居表 `ip neigh show`，里面起初只有网关。于是当我们敲下 curl，node-1 上的 `tcpdump` 抓到了完整的一轮对话，这里只挑出最关键的几行，`-e` 打印每帧两头的 MAC 地址：

```console
[node-2]$ curl -s --local-port 45678 -d "buy milk" http://192.0.2.14:8080/
[node-1]$ tcpdump -r req.pcap -nn -e -tttt 2>/dev/null
2026-12-25 18:01:47.915913 02:00:00:00:02:12 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 192.0.2.14 tell 192.0.2.12, length 28
2026-12-25 18:01:47.915973 02:00:00:00:02:14 > 02:00:00:00:02:12, ethertype ARP (0x0806), length 42: Reply 192.0.2.14 is-at 02:00:00:00:02:14, length 28
2026-12-25 18:01:47.916091 02:00:00:00:02:12 > 02:00:00:00:02:14, ethertype IPv4 (0x0800), length 74: 192.0.2.12.45678 > 192.0.2.14.8080: Flags [S], ... length 0
2026-12-25 18:01:47.916131 02:00:00:00:02:14 > 02:00:00:00:02:12, ethertype IPv4 (0x0800), length 74: 192.0.2.14.8080 > 192.0.2.12.45678: Flags [S.], ... length 0
2026-12-25 18:01:47.916236 02:00:00:00:02:12 > 02:00:00:00:02:14, ethertype IPv4 (0x0800), length 66: 192.0.2.12.45678 > 192.0.2.14.8080: Flags [.], ... length 0
2026-12-25 18:01:47.916275 02:00:00:00:02:12 > 02:00:00:00:02:14, ethertype IPv4 (0x0800), length 222: 192.0.2.12.45678 > 192.0.2.14.8080: Flags [P.], ... length 156: HTTP: POST / HTTP/1.1
2026-12-25 18:01:47.916282 02:00:00:00:02:14 > 02:00:00:00:02:12, ethertype IPv4 (0x0800), length 66: 192.0.2.14.8080 > 192.0.2.12.45678: Flags [.], ack 157, ... length 0
2026-12-25 18:01:47.918459 02:00:00:00:02:14 > 02:00:00:00:02:12, ethertype IPv4 (0x0800), length 141: 192.0.2.14.8080 > 192.0.2.12.45678: Flags [P.], ... length 75: HTTP: HTTP/1.1 200 OK
...
```

先看前两行。这就是 ARP，地址解析协议。node-2 查不到对方 MAC，先把待发的包按住，往全网段广播地址 `ff:ff:ff:ff:ff:ff` 喊了一嗓子「谁是 192.0.2.14，请告诉我」。60 微秒后，node-1 单播回答「是我，我的 MAC 是 `02:00:00:00:02:14`」。答案存进邻居表后，后面所有包直接拿来填，不再重复问。

如果目的地在别的网段，比如刚才问过的 198.51.100.7，发出去的第一帧长这样：

```console
18:02:00.647431 02:00:00:00:02:12 > 6e:00:d3:97:85:c8, ethertype IPv4 (0x0800), length 74: 192.0.2.12.48602 > 198.51.100.7.8080: Flags [S], ...
```

对照着看两个地址：目的 IP 是 198.51.100.7，而外层目的 MAC 写的却是网关 `6e:00:d3:97:85:c8`。因为这根网线上够不到另一个网段，只能先把帧交给网关，由网关拆开外层、再查下一跳。

<strong>在不做地址转换时，IP 地址决定最终送到哪台机器，一路不变；MAC 地址决定这一跳交给谁，每过一个路由器换一次。</strong>

## 握手是内核做的，不是 notes 做的

再看上面抓包的第 3 到第 8 行。

发 POST 之前，先走了三个不带应用数据的包，也就是 TCP 三次握手：node-2 发 `[S]` 请求建立连接，node-1 回 `[S.]` 同意并确认，node-2 再回 `[.]` 确认收到。第 6 行才发来 222 字节的 POST 请求，其中的 `[P.]` 表示带着正文数据并立刻推送。

请注意第 7 行和第 8 行的时间差。第 7 行的确认包 `[.]` 比请求只晚了 7 微秒，那是 node-1 的内核一收到数据就替 TCP 回的；第 8 行的 `HTTP/1.1 200 OK` 晚了 2.2 毫秒，那才是 notes 醒来、写完文件后发出的应答。

这引出了一个很多工程师都会想反的问题：三次握手的时候，notes 这个进程到底参没参与？

我们来做个极端实验。在 node-1 上用 `kill -STOP` 把 notes 彻底冻住，让它进入停止状态，调度器一条指令都不给它跑。

先猜一下：现在 notes 已经被彻底冻住，既不能调用 accept，也不能调用 read。此时从 node-2 执行 curl 连接 192.0.2.14:8080，TCP 连接能建起来吗？

1. 建不起来，curl 立刻报 Connection refused
2. 建不起来，curl 一直超时
3. TCP 连接毫秒内就能建好，连请求数据都会被对方内核收下，只是等不到 HTTP 应答

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

三次握手和把请求数据放进接收队列，全都由服务端内核协议栈代劳，不需要业务进程参与。只要监听 socket 还在、连接队列没满，握手立刻完成，只是没人来 accept 和应答。

</details>

冻住 notes 后，在 node-2 后台执行 `curl http://192.0.2.14:8080/`，随即在两边用 `ss` 查看连接状态：

```console
[node-1]$ kill -STOP 9383; grep State /proc/9383/status
State:	T (stopped)
[node-2]$ ss -tnp "dport = :8080"
State Recv-Q Send-Q Local Address:Port  Peer Address:PortProcess
ESTAB 0      0         192.0.2.12:45680   192.0.2.14:8080 users:(("curl",pid=8133,fd=5))
[node-1]$ ss -ltn "sport = :8080"; ss -tnp state established "sport = :8080"
State  Recv-Q Send-Q Local Address:Port Peer Address:Port
LISTEN 1      4096         0.0.0.0:8080      0.0.0.0:*
Recv-Q Send-Q Local Address:Port Peer Address:Port Process
79     0         192.0.2.14:8080   192.0.2.12:45680
```

notes 冻成冰块，node-2 的 curl 却在 0.35 毫秒内建好了连接，状态已经是 ESTAB。

再看 node-1 这一边：监听 8080 的 `Recv-Q` 从 0 变成了 1，说明队列里已经躺着一条建好、等着被 accept 领走的连接；下面那条连接自己的 `Recv-Q` 已经是 79，说明 GET 请求的 79 字节数据都已经被内核收下了，而最右边 `Process` 一列是空的，因为还没有进程认领它。

2 秒多后我们用 `kill -CONT` 解冻 notes，它才醒来 accept、read、吐出 buy milk，客户端总耗时 2.606 秒，几乎全花在等它醒来。

<strong>三次握手和收数据都由内核协议栈代劳，accept 只是从全连接队列领走建好的连接；能连上端口只能说明内核在，说明不了程序还活着。</strong>

这顺便也能解释为什么到第六部分讲健康检查时，只测端口能不能连上往往靠不住。

既然内核会替应用排队，那队伍排满了会怎样？简单说，收到第一个 SYN 后，内核先记下一条半连接状态并回 SYN-ACK，等不到第三次 ACK 就停在 SYN-RECV 定时重发；收到第三次 ACK 后，内核才建好完整的连接 socket，挂进监听 socket 的全连接队列末尾，等应用调用 accept 取走。

全连接队列的上限，由程序传给 `listen` 的参数和内核参数 `net.core.somaxconn` 两者取小值决定。我们写一个只 `listen(2)`、从不 accept 的小程序听在 9000 端口，再在 node-2 上跑下面这段 9 行脚本 `connect.py` 连续发 5 个连接，每个 `connect` 最多等 1.5 秒，超时报错后并不立刻关闭套接字，而是留在 `keep` 里多等 12 秒才退出：

```python
# 依次发起 5 个连接，每个最多等 1.5 秒
import socket
keep = []
for i in range(1, 6):
    c = socket.socket(); c.settimeout(1.5)
    try: c.connect(("192.0.2.14", 9000)); keep.append(c); print(f"第 {i} 个: 连接成功, 本地端口 {c.getsockname()[1]}", flush=True)
    except OSError as e: print(f"第 {i} 个: {e}", flush=True); keep.append(c)
import time; time.sleep(12)
```

看运行结果和 node-1 上的队列与溢出统计：

```console
[node-2]$ python3 connect.py
第 1 个: 连接成功, 本地端口 38822
第 2 个: 连接成功, 本地端口 38838
第 3 个: 连接成功, 本地端口 38848
第 4 个: timed out
第 5 个: timed out
[node-1]$ ss -ltn "sport = :9000"
State  Recv-Q Send-Q Local Address:Port Peer Address:Port
LISTEN 3      2            0.0.0.0:9000      0.0.0.0:*
[node-1]$ nstat -s TcpExtListenOverflows TcpExtListenDrops
#kernel
TcpExtListenOverflows           6                  0.0
TcpExtListenDrops               6                  0.0
```

这里有两个很容易想岔的细节。

第一，上限设的明明是 2，却成功排进了 3 个。打开 Linux v5.14 的 `include/net/sock.h` 第 944 行一看就明白了：

```c
static inline bool sk_acceptq_is_full(const struct sock *sk)
{
	return READ_ONCE(sk->sk_ack_backlog) > READ_ONCE(sk->sk_max_ack_backlog);
}
```

它用的是大于号，不是大于等于。排到第 2 个时还不算满，第 3 个照样放进来，超过 2 才算满。

第二，第 4、5 个连接没有立刻报错，而是慢慢超时。队列满时，Linux 默认直接把新来的 SYN 丢掉，并把 `TcpExtListenOverflows` 加 1。

脚本在 1.5 秒超时后没有关闭套接字，客户端内核就在后台继续重传 SYN。到我们查看计数时，两个连接各发过三次：首发、约 1 秒后、约 3 秒后，合起来正好 6 次溢出。反过来，如果你去连一个没人监听的 8081 端口，服务端 35 微秒就回一个 RST 重置包，客户端瞬间报 Connection refused。

记住这个对照：瞬间被拒绝，说明网络是通的、只是没人听；迟迟不动直到超时，多半是包被半路丢了，不是防火墙就是全连接队列溢出。

## 同一个 8080 端口，怎么分清两条连接

再纠正一个常见误解。有人以为 8080 只用来监听，一旦 accept 建好连接，内核会给它换一个新端口。

我们从 node-2 同时向 8080 保持两条活跃连接，看 node-1 上的记录：

```console
[node-1]$ ss -tnp state established "sport = :8080"
Recv-Q Send-Q Local Address:Port Peer Address:Port Process
0      0         192.0.2.14:8080   192.0.2.12:39742 users:(("notes",pid=9383,fd=7))
0      0         192.0.2.14:8080   192.0.2.12:39730 users:(("notes",pid=9383,fd=4))
[node-1]$ ls -l /proc/9383/fd | grep socket
lrwx------ 1 root root 64 Dec 25 18:01 3 -> socket:[59255]
lrwx------ 1 root root 64 Dec 25 18:02 4 -> socket:[64587]
lrwx------ 1 root root 64 Dec 25 18:02 7 -> socket:[64588]
```

两条连接的本地端口全都是 8080，根本没有换端口。notes 进程里有三个 socket 描述符：3 号继续监听，4 号和 7 号各自负责一条已经建好的连接。

那一个数据包飞进来，目的端口都是 8080，内核怎么知道该放进 4 号还是 7 号？

靠四个数一起定身份：源 IP、源端口、目的 IP、目的端口，合起来叫四元组。上面两条连接的对端端口分别是 39742 和 39730，只要四个数里有一个不同，就是另一条连接。

在 Linux v5.14 的 `net/ipv4/inet_hashtables.c` 里，TCP 收到包后查表的顺序很简单：先用四元组去已建立连接的哈希表里精确匹配，绝大多数数据包在这里一步命中；找不到，比如新连接的第一个 SYN，再去监听表里找谁在听 8080；两处都落空，就回一个 RST。

## 从网卡中断到 read：跟着一个包走完全程

现在把最关键的一段完整拼起来：一帧数据飞到 node-1 网卡上，一直到睡着的 notes 醒来调用 read 拿走字节，中间每一步是谁在干活？

先从 node-2 连发 200 次 curl，看 node-1 上网卡接收中断（`/proc/interrupts`）和收包软中断（`/proc/softirqs`）的变化。三列依次是 CPU0、CPU1、CPU2：

```console
# 发 200 次 curl 之前：
 33:       8030          0        924  PCI-MSIX-0000:00:01.0   1-edge      virtio0-input.0
      NET_RX:       8141        102       7231
# 发 200 次 curl 之后：
 33:       8030          0       2163  PCI-MSIX-0000:00:01.0   1-edge      virtio0-input.0
      NET_RX:       8960        102       8445
```

网卡硬中断从 924 涨到 2163，全落在 CPU2 上；同时 CPU2 上的收包软中断 `NET_RX` 也从 7231 涨到 8445。这台虚拟机用的是单队列虚拟网卡，物理网卡一般有多个队列，会把中断分散到多颗 CPU 上，但收包的逻辑一样。

为什么要把收包拆成硬中断和软中断两段，不能在硬中断里一口气拆完包呢？

系统调用那一课讲过，硬件中断会强行打断当前 CPU，而且硬中断运行期间这个 CPU 不能响应别的中断，必须极短。如果每秒来几十万个包，每个包都在硬中断里跑完整个 IP 和 TCP 协议栈，CPU 连时钟都顾不过来了。

所以 Linux 用了一套叫 NAPI 的机制把工作劈成两半。

上半段是硬中断。网卡把包写进内存后发中断，驱动里的中断处理函数只干两件极快的事：先关掉这个队列的网卡中断，免得后面的包继续打断自己；再把这个队列登记到本 CPU 的待轮询列表，给 `NET_RX` 软中断打个记号，立刻退出硬中断。

下半段是软中断。硬中断退出前顺手触发收包软中断，内核开始轮询网卡，一次把队列里积攒的一批包取出来，逐层剥掉以太网头、IP 头、TCP 头。为了不让网络流量把 CPU 彻底霸占，每一轮限制最多处理的包数和时间，干不完就先让出 CPU 下轮再来，全收完才重新打开网卡中断。

接下来，我们用内核追踪工具实测盯住一个 `GET / HTTP/1.0` 请求（先到的是第一行 `GET / HTTP/1.0\r\n`，正好 16 字节，后面的空行另发 2 字节）。为了把握手和收数据彻底分开，先建好连接让 notes 安静睡在 `epoll_pwait` 里，等 1 秒后再发这 16 个字节。下面是抓到的真实时间线，微秒数含追踪开销，只用来看先后顺序：

```console
    0.0 us  cpu2  swapper/2        网卡中断 vring_interrupt
    7.1 us  cpu2  swapper/2        软中断里轮询网卡 virtnet_poll
   20.2 us  cpu2  swapper/2        IP 层 ip_list_rcv
   39.6 us  cpu2  swapper/2        TCP 层 tcp_v4_rcv，带 16 字节数据
   54.1 us  cpu2  swapper/2        数据已入队，通知等待者 sock_def_readable
   98.5 us  cpu2  swapper/2        唤醒 notes（线程 9383）
  126.6 us  cpu1  swapper/1        调度器切到 notes（线程 9383）
  138.3 us  cpu1  notes            epoll_pwait 返回 1
  180.8 us  cpu1  notes            read 返回 16 字节
```

盯着第三列从头看到尾，会发现一个颠覆直觉的事实。

从 0.0 微秒到 98.5 微秒的前六步，占着 CPU2 的全是 `swapper/2`，那是 CPU 空闲时跑的占位任务。整个过程没有 notes 参与，也没有一个专门的「收包后台进程」。<strong>网卡收包和跑完整个 IP、TCP 协议栈，借用的是当时占着那个 CPU 的时间，直到数据放进接收队列才唤醒业务进程。</strong>

那数据放进接收队列以后，睡着的 notes 是怎么被叫醒的？

在 54.1 微秒那一刻，TCP 层刚把这 16 个字节挂到这条连接的接收队列末尾，紧接着就调用了 Linux v5.14 `net/core/sock.c` 里的 `sock_def_readable`：

```c
void sock_def_readable(struct sock *sk)
{
	struct socket_wq *wq;

	rcu_read_lock();
	wq = rcu_dereference(sk->sk_wq);
	if (skwq_has_sleeper(wq))
		wake_up_interruptible_sync_poll(&wq->wait, EPOLLIN | EPOLLPRI |
						EPOLLRDNORM | EPOLLRDBAND);
	sk_wake_async(sk, SOCK_WAKE_WAITD, POLL_IN);
	rcu_read_unlock();
}
```

谁睡在这个 socket 的等待队列 `sk->sk_wq` 上呢？就是第二课里 notes 用 epoll 登记进去的等待者。`wake_up` 一调用，epoll 把这条连接标成可读，在 98.5 微秒把睡在 `epoll_pwait` 里的 notes 标成可以运行。

126.6 微秒时，空闲的 CPU1 调度器切到 notes；138.3 微秒，`epoll_pwait` 返回 1，告诉 notes 有一个描述符可读；180.8 微秒，notes 发起 read 系统调用，内核把那 16 个字节从接收队列抄进用户内存。这趟跨越两台机器、两颗 CPU 的接力才算真正走完。

用下面这张图把这 7 步一步步按下去，看外层三张信封怎样逐层剥掉，接力棒怎样从 CPU2 交到 CPU1 的 notes 手里。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/socket-path)

## 自己访问自己：回环地址为什么不经过网卡

最后补一个每天都在用的场景：在 node-1 本机直接 curl 自己。

大家知道访问 127.0.0.1 会走回环接口 `lo`。但如果我们在 node-1 上访问的不是 127.0.0.1，而是它自己 `eth0` 网卡的地址 `192.0.2.14:8080`，这些包会从 `eth0` 发出去再绕一圈回来吗？

先猜一下：在 node-1 本机执行 curl http://192.0.2.14:8080/，访问的是本机 eth0 网卡的 IP。数据包会怎么走？

1. 经过 eth0 网卡发出去，再由交换机转回 eth0
2. 根本不碰 eth0，走回环接口 lo，eth0 上一个包都抓不到，但完整走完 IP 和 TCP 协议栈
3. 跳过 IP 和 TCP，内核直接内存拷贝给 notes

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

内核有一张 local 路由表，把本机所有网卡的地址都标成本机。查路由的结果全是 dev lo，数据包经 lo 的发送函数直接投回本机收包入口，绕开了网卡硬件，但 IP 和 TCP 协议栈一步不少。

</details>

在 node-1 本机查路由，再 curl 自己的 192.0.2.14，同时在 `lo` 和 `eth0` 上抓包：

```console
[node-1]$ ip route get 192.0.2.14
local 192.0.2.14 dev lo src 192.0.2.14 uid 0
[node-1]$ curl -s -o /dev/null --local-port 45700 http://192.0.2.14:8080/
[node-1]$ cat lo.txt | head -4
18:03:11.424996 00:00:00:00:00:00 > 00:00:00:00:00:00, ethertype IPv4 (0x0800), length 74: 192.0.2.14.45700 > 192.0.2.14.8080: Flags [S], ... options [mss 65495,...], length 0
18:03:11.425014 00:00:00:00:00:00 > 00:00:00:00:00:00, ethertype IPv4 (0x0800), length 74: 192.0.2.14.8080 > 192.0.2.14.45700: Flags [S.], ... options [mss 65495,...], length 0
18:03:11.425029 00:00:00:00:00:00 > 00:00:00:00:00:00, ethertype IPv4 (0x0800), length 66: 192.0.2.14.45700 > 192.0.2.14.8080: Flags [.], ...
18:03:11.425099 00:00:00:00:00:00 > 00:00:00:00:00:00, ethertype IPv4 (0x0800), length 145: 192.0.2.14.45700 > 192.0.2.14.8080: Flags [P.], ... HTTP: GET / HTTP/1.1
eth0 上抓到 0 个包
```

`ip route get 192.0.2.14` 直接指向 `dev lo`。`lo` 上抓到了完整的三次握手、请求和应答，`eth0` 上则是 0 个包。`lo` 没有真实的硬件网卡，所以 MAC 全是 0，不需要 ARP，单次能装下 65536 字节的大包。

它的实现非常干脆。在 `drivers/net/loopback.c` 里，`lo` 的发送函数做的事就是把包直接塞回本 CPU 的收包队列，触发软中断。所以在 curl 发送数据的系统调用末尾，内核顺手就把接收路径一起跑完了，没有硬件中断，但 IP 层和 TCP 层一步没省。

## 总结

到这里，第一部分的四课全部走完了。

这一课我们跟着一个 HTTP 请求走完了全程。发包前，内核套上 TCP、IP、以太网三层信封，查路由表选出路，靠 ARP 问到下一跳的 MAC。包到了对方网卡，硬中断只登记 NAPI，软中断批量拆包并按四元组找到对应 socket，挂进接收队列后叫醒睡在 epoll 里的 notes，最后由 notes 调用 read 拿走字节。三次握手由内核代劳，accept 只是领走建好的连接；本机访问自己走回环接口，绕开网卡但不绕开协议栈。

现在，我们回到第一课结尾的那个动作，在 node-1 上再启动第二份 notes：

```console
[node-1]$ ./notes; echo "exit=$?"
2026/12/25 18:03:26 notes: pid=11314, listening on :8080
2026/12/25 18:03:26 listen tcp :8080: bind: address already in use
exit=1
```

它依然死在 8080 端口上。

把第一部分四课的结论放在一起，问题就全露出来了：进程虽然隔开了虚拟内存，但一台机器上的系统调用入口、文件目录树、8080 端口、进程编号，以及 CPU 和物理内存总量，全是大家共用的。两份 notes 住在一起必然打架；想把它们搬到另一台系统不一样的机器上，又可能因为周围的文件不对而跑不起来。

怎样才能让两份 notes 互不打扰，还能连同整个环境一起搬走？从下一课开始，我们进入第二部分，先正面回答最根本的一个问题：容器到底是什么？

## 换个地方想一想

线上排查时，客户端连服务端 8080 频繁卡住 1 秒或 3 秒，甚至 timed out，客户端 ss 看到大量连接停在 SYN-SENT，却没有收到 Connection refused。在服务端做哪项检查最能直接确认是不是全连接队列溢出了？

1. 检查服务进程是不是只监听了 127.0.0.1
2. 检查 ss -ltn 里 8080 的 Recv-Q 是否接近或超过 Send-Q，以及 nstat 里的 TcpExtListenOverflows 是否在持续增长
3. 检查 eth0 上能不能抓到 127.0.0.1 的包
4. 检查 /proc/PID/fd 里是不是每条连接换了不同的本地端口

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

没监听或只监听 127.0.0.1 时，外部连接会立刻收到 RST 报 Connection refused，不会停在 SYN-SENT 超时。全连接队列溢出时 Linux 默认丢弃 SYN 并累加 TcpExtListenOverflows，表现为客户端反复重传 SYN，且 LISTEN 状态的 Recv-Q 会打满 Send-Q。

</details>

## 来源

2026-12-25 18:01–18:03 实测。两台同网段独立虚拟机（Rocky Linux 9.6，内核 5.14.0-570.17.1.el9\_6，tcpdump 4.99.0，bpftrace 0.22.1，已关闭 IPv6），地址原样使用文档网段 192.0.2.0/24 未替换，服务端主机名由 lab 统一写作 node-1，客户端为 node-2，notes PID 9383。源码引自 Linux v5.14。

- [net/ipv4/ip\_output.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/net/ipv4/ip_output.c>)：查邻居表与发送 ARP
- [drivers/net/virtio\_net.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/drivers/net/virtio_net.c>)：硬中断关中断并登记 NAPI
- [net/core/dev.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/net/core/dev.c>)：触发 NET\_RX 软中断与批量轮询收包
- [net/ipv4/inet\_hashtables.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/net/ipv4/inet_hashtables.c>)：按四元组查已建连接哈希表与监听表
- [include/net/sock.h（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/include/net/sock.h>)：sk\_acceptq\_is\_full 判断全连接队列溢出（大于号）
- [net/core/sock.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/net/core/sock.c>)：sock\_def\_readable 唤醒等待在 socket 上的 epoll
- [drivers/net/loopback.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/drivers/net/loopback.c>)：回环接口直接投递到本机接收路径
- [RFC 9293 — Transmission Control Protocol](<https://www.rfc-editor.org/rfc/rfc9293>)：TCP 报文头与三次握手规范

上一篇：[文件、目录树与挂载：名字怎样变成磁盘上的字节](files-mounts.md) · 下一篇：[容器到底是什么：一个被改了视野、限了用量、换了根目录的进程](container-idea.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
