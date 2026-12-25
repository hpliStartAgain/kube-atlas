<a id="veth-发出去的帧谁会收到"></a>

# 左边发出去了，右边没收到，帧卡在了哪一段？

两端 netns 之间隔着一个网桥，发一次请求，对着接口归属、路由和四个端点的计数一段段看。

## 本课问题

peer-a 发出的帧，第一个收到它的是哪个接口？把接口设成 UP，又只能说明到哪一步？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/veth-pair) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1建立接口归属"></a>

## 步骤 1：接口各在哪个空间

先弄清每个接口在哪个 netns、接在哪个桥上，再按实际归属去读这串名字。

### 操作

```bash
# 回放固定脚本：以下命令在外层私有 netns
ip link add host-a type veth peer name peer-a
ip link set peer-a netns "$LEFT_PID"
ip link set host-a master br-lab
```

<details>
<summary>看输出与解释</summary>

```text
实测拓扑节选：peer-a（左）→ host-a（外层）→ br-lab → host-b（外层）→ peer-b（右）。
```

peer-a 挪进左边的 netns 以后，和它配对的 host-a 还留在外层。veth 总是成对出现，挪走一头，另一头不会跟着走。br-lab 把 host-a 和 host-b 接在一起，两对 veth 就连成了一条更长的路，peer-a、host-a、br-lab、host-b、peer-b。

名字里的 host 不是说它在宿主默认网络里。本实验的 host-a、host-b 都在外层的私有 netns 中。

证据说明：Linux 实测的接口与桥成员关系，链路均建在外层私有 netns 及其子空间。

</details>

<a id="步骤-2核对出接口"></a>

## 步骤 2：从左端查这次请求的路由

拿目标地址查一次，看出接口和网关字段，就知道请求先交给谁。

### 先预测

左端 peer-a 的 TX 涨了。在和它配对的那条 veth 上，先看哪个接口的 RX？

1. 看 peer-b 的 RX
2. 看 host-b 的 RX
3. 看 br-lab 的本地 RX
4. 看 host-a 的 RX

### 操作

```bash
nsenter --target "$LEFT_PID" --net -- ip -j route get 192.0.2.2
# 同时检查两端地址和链路状态
```

<details>
<summary>看输出与解释</summary>

```text
实测投影：dev=peer-a；gateway absent；bridgePorts=[host-a,host-b]。
```

出接口是 peer-a，没有 gateway。左端 192.0.2.1/24 和右端 192.0.2.2/24 在同一个前缀里，所以左端会直接去解析目标的邻居，不经过网关。

地址配上了还不够，链路得打开，对端、桥端口和桥本身的状态，都会影响能不能通。

答案：第 4 项。

peer-a 的另一头是 host-a，帧先进 host-a 的接收路径。

直接看 peer-b，是把中间的桥跳过去了，帧能不能从桥走到 host-b、再到 peer-b，还得看后面的转发条件。br-lab 的本地 RX 也是个陷阱，转发过去的帧不一定都进了本机协议栈，它代表不了。

证据说明：Linux 实测的 route get 投影，保留出接口、网关字段与桥成员。

</details>

<a id="步骤-3观察双向计数"></a>

## 步骤 3：请求前后的计数，并排看

在同一个请求窗口里比差值，看哪些接口真有收发。

### 操作

```bash
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
# 各 netns 读取 ip -j -s link show，比较前后差值
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：1 发 1 收；peer-a、host-a、host-b、peer-b 的 ΔRX=2、ΔTX=2。
```

1 发 1 收，四个端点 peer-a、host-a、host-b、peer-b 都是 ΔRX=2、ΔTX=2。请求从 peer-a 到 host-a，再从 host-b 到 peer-b，应答原路返回。

每个都是 2，是因为里面还有 ARP 这类流量，不是每个 ICMP 包被算了两遍，也不能拿它去还原逐包的先后。计数要和接口配对、路由一起读。

证据说明：Linux 实测的同窗口四端点计数差值，未进行逐包抓包。

</details>

<details>
<summary>补充说明</summary>

这次没有逐包抓包。

</details>

<a id="步骤-4改变一个条件"></a>

## 步骤 4：只关掉右侧的桥端口

地址和请求都不动，只改 host-b 的状态，看这条路会怎样。

### 操作

```bash
# 仅在固定脚本的外层私有 netns
ip link set host-b down
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：faultPortUp=false；ping rc=1，1 发 0 收。
```

host-b 关掉以后，同样的请求变成 1 发 0 收，端口状态读回来是 faultPortUp=false。

一次 ping 丢了，本来定位不了原因。这里能下判断，是因为端口状态也读回来了，后面又只恢复这一个变量再测了一次。右侧端口可用，是这条路的必要条件之一。

证据说明：Linux 实测的端口状态读回与单次限时 ping，关闭的仅为自有 host-b。

</details>

<a id="步骤-5恢复并复测"></a>

## 步骤 5：打开原端口，再发同样的请求

端口恢复以后，还是用原来那个通信动作去验，配置读数代替不了请求结果。

### 操作

```bash
ip link set host-b up
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：ping rc=0，1 发 1 收；退出实验后 hostLinksEqual=true。
```

ping 回到 1 发 1 收，实验退出后宿主的链路也和开始时一样。端口 UP 只是配置状态，这次 ping 成功才是能通的证据。

要是打开了还不通，接着查桥成员、转发状态、邻居和过滤，反复执行 up 没用。CNI 经常会建类似的 veth 附件，但本实验没有验证任何具体的 CNI 插件或集群。

证据说明：Linux 实测的原端口恢复、同一请求复验与宿主链路清理核对。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="veth-交付的是以太帧"></a>

### 发送端怎么交给另一头

Linux v5.14 里，veth\_xmit 拿到对端的 net\_device，把报文交给它的接收路径。对端不存在或者不可用，报文就可能被丢掉。

ifindex 只在所属的 netns 里有意义，接口挪了空间，名字和编号都可能变。读 ip -d link 里的 peer 提示、iflink 或者 ethtool 的 peer\_ifindex 时，都要带上它在哪个空间，别拿一个编号在整台机器上找唯一的接口。veth 的配对查清了，路由、邻居解析和应用监听还是要分别看。

<a id="计数与故障方向"></a>

### 发送有增量，回复怎么没来

TX 是这个接口发出去的，RX 是这个接口收进来的，请求和回包要分别顺着方向看。一端 TX 涨了、目标没响应，可能卡在对端接收、网桥转发、目标协议栈，或者回程。

第一次请求可能带出 ARP，后台流量和 offload 也会影响统计。本次四个端点的 2/2 只是这个采样窗口里的合计，不是 veth 固定的收发倍率。再结合状态、桥成员、路由，和「只改一个变量再恢复」的对照，才能验证你对故障范围的判断。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- peer-a
- host-a
- br-lab
- host-b
- peer-b

| 区域 | 对象 |
| --- | --- |
| 左 netns | peer-a |
| 外层 netns | host-a、br-lab、host-b |
| 右 netns | peer-b |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| peer-a | host-a | 请求转发 | veth 发送 |
| host-a | br-lab | 请求转发 | 入桥 |
| br-lab | host-b | 请求转发 | 出桥 |
| host-b | peer-b | 请求转发 | peer 接收 |
| peer-b | host-b | 返回 | 回包发送 |
| host-b | br-lab | 返回 | 回包入桥 |
| br-lab | host-a | 返回 | 回包出桥 |
| host-a | peer-a | 返回 | 回包接收 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

peer-a 的发送量和 host-a 的接收量都涨了，host-b 却没有发送增量。接着查哪儿最直接？

1. 桥成员、端口状态和二层过滤
2. 左端掩码、路由和默认网关
3. 右端地址、邻居和返回路由
4. 目标监听、权限和应用日志

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

左边那对 veth 已经交付成功了，右侧桥端口却没往外发，问题就在两者之间的桥转发上。

host-a 已经收到帧，说明左端路由那一侧走通了。右端和回程要等 host-b 发出去了还没回复时再查。应用监听得结合请求用的具体协议去判断，现在还轮不到。

</details>

## 独立复现与预检

在可以丢的 Linux 上，用 root 跑公开的 Linux 实验包。先读固定脚本，看 iproute2、ping、unshare/nsenter 和 cgroup v2 都可用。接口只由脚本在外层私有 netns 和子空间里建，课里的变量只是回放的记号。别在宿主默认 netns 里手工建桥或执行 down。身份、权限或依赖不对就停。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 linux-lab.py
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -o lab-init lab-init.go
sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init
```

预期与验证：脚本用同一条单次限时 ping，依次查正常、关掉 host-b、恢复 host-b 三种状态，样本结果是成功、失败、成功。正常样本里四个端点都有 RX/TX 增量，每次包数和用时不要求一样。


## 清理

由固定脚本停掉子进程、退出自己的 netns。结束后看 hostLinksEqual=true、hostOwnedMounts=0、cgroupAbsent=true、workAbsent=true。检查不过就留着回执，按本次的随机身份查残留，不删宿主接口。

## 关联实测

- [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md)：192.0.2.0/24 只用于隔离实验中的文档地址。端点计数包含 ARP 等协议，本次没有逐包抓包，也未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：拓扑、路由、四端点计数差值及端口故障恢复采自 2026-12-15 的公开 Linux 实测，使用 Linux 5.14、iproute2 6.11.0，其余环境版本见下方记录。脚本在外层私有 netns 中运行，192.0.2.0/24 仅用于隔离实验。peer 交付按 Linux v5.14 源码解释，没有逐包抓包，也没有覆盖跨节点通信或 CNI。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；cgroup v2；runc 1.3.3；containerd 1.7.29。

- [torvalds/linux v5.14: drivers/net/veth.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/drivers/net/veth.c>)
- [torvalds/linux v5.14: net/bridge/br\_input.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/net/bridge/br_input.c>)
- [iproute2/iproute2 v6.11.0: man/man8/ip-route.8.in](<https://raw.githubusercontent.com/iproute2/iproute2/v6.11.0/man/man8/ip-route.8.in>)

</details>

## 关联课程与演练

- [第一次通信，网桥还不认识对方，帧往哪儿走？](bridge-fdb.md)
- [ADD 失败了，那个 IP 还占着吗？](cni-ipam.md)
- [后端已经回包了，客户端为什么还在等？](route-nat.md)

上一篇：[业务容器重启了，Pod 的 IP 为什么没变？](cri-sandbox.md) · 下一篇：[第一次通信，网桥还不认识对方，帧往哪儿走？](bridge-fdb.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
