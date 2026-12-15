<a id="veth-发出去的帧谁会收到"></a>

# 沿一对 veth 查收发方向

在两端 netns 与中间网桥之间发一次请求，对照接口归属、路由和四个端点的计数。

## 本课问题

peer-a 发出的帧会先在哪个接口被接收？把接口设为 UP，又能确认到哪一步？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/veth-pair) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1建立接口归属"></a>

## 步骤 1：把接口放回各自的空间

先核对接口在哪个 netns、接到哪个桥，再按实际归属阅读这组名称。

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

peer-a 移入左侧 netns 后，与它配对的 host-a 仍留在外层。veth 总是成对，移动一端不会把另一端一起带走。本实验的 host-a、host-b 都在外层私有 netns，名称里的 host 不表示宿主默认网络。br-lab 把这两对接口接成了一条更长的路径。

证据说明：Linux 实测的接口与桥成员关系，链路均建在外层私有 netns 及其子空间。

</details>

<a id="步骤-2核对出接口"></a>

## 步骤 2：从左端查这次请求的路由

用目标地址做一次查找，看出接口和网关字段，确定请求先交给谁。

### 先预测

左端 peer-a 的 TX 有了增量。在与它配对的 veth 链路上，先看哪个接口的 RX？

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

左端 192.0.2.1/24 与右端 192.0.2.2/24 属于同一前缀，route get 没有给出 gateway。因此左端先解析目标邻居，不先交给网关。配好地址还不够，链路要打开，对端、桥端口以及桥本身的状态也会影响通信。

答案：第 4 项。

peer-a 的对端是 host-a，帧先交到 host-a 的接收路径。能否再从网桥走到 host-b 和 peer-b，还取决于后面的转发条件。br-lab 的本地 RX 也不能代表每个转发帧都进入了本机协议栈。

证据说明：Linux 实测的 route get 投影，保留出接口、网关字段与桥成员。

</details>

<a id="步骤-3观察双向计数"></a>

## 步骤 3：把请求前后的计数并排看

在同一个请求窗口内比较差值，确认哪些接口确实有收发活动。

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

请求从 peer-a 到 host-a，再从 host-b 到 peer-b，应答沿反方向返回。这次四个端点都记录到 ΔRX=2、ΔTX=2，计数里还包括 ARP 等流量，不能解释成每个 ICMP 包被重复统计，也不能据此重建逐包时序。计数要与接口配对和路由一起读。

证据说明：Linux 实测的同窗口四端点计数差值，未进行逐包抓包。

</details>

<a id="步骤-4改变一个条件"></a>

## 步骤 4：只关闭右侧桥端口

保持地址和请求不变，只改变 host-b 的状态，观察这条路径随之发生什么。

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

host-b 被关闭后，同一请求变为 1 发 0 收。单看一次 ping 丢失还不能定位原因，本例还读回了端口状态，随后只恢复同一个变量再测。因此这里能判断，右侧端口可用是这条路径的必要条件之一。

证据说明：Linux 实测的端口状态读回与单次限时 ping，关闭的仅为自有 host-b。

</details>

<a id="步骤-5恢复并复测"></a>

## 步骤 5：打开原端口，再发同一请求

恢复端口后仍用原来的通信动作验证，不把配置读数代替请求结果。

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

端口 UP 是配置状态，本次 ping 成功才给出通信证据。若打开后仍不通，接着查桥成员、转发状态、邻居和过滤路径，不必反复执行 up。CNI 常会创建类似 veth 附件，但本实验没有验证具体 CNI 插件或集群。

证据说明：Linux 实测的原端口恢复、同一请求复验与宿主链路清理核对。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="veth-交付的是以太帧"></a>

### 发送端怎样交给 peer

Linux v5.14 中，veth\_xmit 取得对端 net\_device，把报文交给 peer 的接收路径。如果对端不存在或不可用，报文可能被丢弃。ifindex 只在所属 netns 中解释，接口移动后名称和编号也可能改变。读 ip -d link 的 peer 提示、iflink 或 ethtool peer\_ifindex 时，都要带上空间归属，不能用一个编号在整台机器上寻找唯一接口。查清 veth 配对之后，路由、邻居解析和应用监听仍需分别检查。

<a id="计数与故障方向"></a>

### 有发送增量，为什么还没有回复

TX 是本接口发送，RX 是本接口接收，请求和回包要分别沿方向看。一端 TX 增加而目标没有响应，仍可能停在 peer 接收、网桥转发、目标协议栈或返回路径。首次请求可能带出 ARP，后台流量与 offload 也会影响统计。本次四端点的 2/2 只是采样窗口里的合计，不是 veth 固定的收发倍率。再结合状态、桥成员、路由和同变量恢复，才能检验对故障范围的判断。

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

peer-a 的发送量和 host-a 的接收量都增加了，host-b 却没有发送增量。接着查哪一处最直接？

1. 桥成员、端口状态和二层过滤
2. 左端掩码、路由和默认网关
3. 右端地址、邻居和返回路由
4. 目标监听、权限和应用日志

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

左侧 veth 已有交付证据，右侧桥端还没有发送增量，先查两者之间的桥转发路径。若 host-b 已经发出而没有回复，再查右端和回程更直接。应用监听则需要结合请求使用的具体协议判断。

</details>

## 独立复现与预检

在可丢弃 Linux 中，以 root 权限使用公开 Linux 实验包。先读固定脚本，并确认 iproute2、ping、unshare/nsenter 和 cgroup v2 可用。接口只由脚本在外层私有 netns 与子空间中创建，课堂变量是回放记号。不要在宿主默认 netns 手工建桥或执行 down。身份、权限或依赖不符时停止。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 linux-lab.py
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -o lab-init lab-init.go
sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init
```

预期与验证：脚本用同一条单次限时 ping 依次检查正常、关闭 host-b、恢复 host-b 三种状态，样本结果为成功、失败、成功。正常样本的四个端点都有 RX/TX 增量，每次包数和用时不要求相同。


## 清理

由固定脚本停止子进程并退出自有 netns。结束后核对 hostLinksEqual=true、hostOwnedMounts=0、cgroupAbsent=true、workAbsent=true。检查失败就保留回执，按本次随机身份查残留，不删除宿主接口。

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

- [第一次通信时，网桥知道多少？](bridge-fdb.md)
- [ADD 失败后，地址还占着吗？](cni-ipam.md)
- [后端回包了，客户端为什么还在等？](route-nat.md)

上一篇：[先有 sandbox，再启动业务容器](cri-sandbox.md) · 下一篇：[第一次通信时，网桥知道多少？](bridge-fdb.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
