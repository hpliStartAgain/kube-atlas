# veth 发出去的帧，谁会收到？

通过接口归属、peer、状态与四端点计数辨认一条双向路径。

从手工容器到容器网络 · 第 6 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/veth-pair) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：peer-a
- 1：host-a
- 2：br-lab
- 3：host-b
- 4：peer-b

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

## 本课问题

左端发出的一个以太帧，到哪一端变成接收，链路 UP 又能证明什么？

## 步骤 1：建立接口归属

先确认「host」只是名称，各接口真正位于哪个网络空间。

### 操作

```bash
# 回放固定脚本：以下命令在外层私有 netns
ip link add host-a type veth peer name peer-a
ip link set peer-a netns "$LEFT_PID"
ip link set host-a master br-lab
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测拓扑节选：peer-a（左）→ host-a（外层）→ br-lab → host-b（外层）→ peer-b（右）。
```

veth 总是成对；移入新 netns 只改变该端的归属，不把另一端也移走。本实验的 host-a/host-b 仍在外层私有 netns，名称不是宿主默认网络的证据。每一对 veth 都有各自 peer，br-lab 把两对连成更长路径。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、iproute2 6.11.0。固定脚本运行于外层私有 netns，192.0.2.0/24 为隔离实验地址；仅节选链路、路由、计数和请求结果。

</details>

## 步骤 2：核对出接口

判断是直接邻居通信还是经网关转发。

### 先预测

左端 peer-a 的 TX 增加，对应 veth 链路上最先应关注哪一端的 RX？

1. peer-b 的 RX
2. host-b 的 RX
3. br-lab 的本地 RX
4. host-a 的 RX

### 操作

```bash
nsenter --target "$LEFT_PID" --net -- ip -j route get 192.0.2.2
# 同时检查两端地址和链路状态
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测投影：dev=peer-a；gateway absent；bridgePorts=[host-a,host-b]。
```

左 192.0.2.1/24 与右 192.0.2.2/24 位于同一前缀；左端需要解析目标邻居，不先发往网关。仅给接口配地址不自动打开链路，另一端、桥端口和桥的状态都影响结果。

答案：第 4 项。

peer-a 与 host-a 属于同一对。host-a 接收后是否经过网桥到 host-b、peer-b，是后续转发条件；br-lab 的本地接收也不等于每个转发帧都交到本机栈。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、iproute2 6.11.0。固定脚本运行于外层私有 netns，192.0.2.0/24 为隔离实验地址；仅节选链路、路由、计数和请求结果。

</details>

## 步骤 3：观察双向计数

用同一请求前后的差值定位活动范围。

### 操作

```bash
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
# 各 netns 读取 ip -j -s link show，比较前后差值
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：1 发 1 收；peer-a、host-a、host-b、peer-b 的 ΔRX=2、ΔTX=2。
```

peer-a 发到 host-a，host-b 发到 peer-b；应答反向经过两对接口。计数还包含 ARP 等流量，所以不能说「每个 ICMP 包都计了两次」，也不能由计数恢复逐包精确时间顺序。链路与路由关系共同支持路径解释。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、iproute2 6.11.0。固定脚本运行于外层私有 netns，192.0.2.0/24 为隔离实验地址；仅节选链路、路由、计数和请求结果。

</details>

## 步骤 4：改变一个条件

用一条桥端口状态变化检验路径依赖。

### 操作

```bash
# 仅在固定脚本的外层私有 netns
ip link set host-b down
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：faultPortUp=false；ping rc=1，1 发 0 收。
```

地址与请求保持不变，只关闭右侧桥端口。失败说明端口状态是这条路径的必要条件之一；单次 ping 丢失本身不能确认原因，本例还有状态读回与随后同变量恢复。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、iproute2 6.11.0。固定脚本运行于外层私有 netns，192.0.2.0/24 为隔离实验地址；仅节选链路、路由、计数和请求结果。

</details>

## 步骤 5：恢复并复测

用相同业务动作核对恢复，而非只看 UP。

### 操作

```bash
ip link set host-b up
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：ping rc=0，1 发 1 收；退出实验后 hostLinksEqual=true。
```

UP 是配置状态，请求成功是本例的通信证据。若 UP 后仍失败，下一步查桥成员、转发状态、邻居和过滤路径，而不是继续重复 up。容器 CNI 常创建类似 veth 附件，但本实验未验证任何 CNI 插件或集群。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、iproute2 6.11.0。固定脚本运行于外层私有 netns，192.0.2.0/24 为隔离实验地址；仅节选链路、路由、计数和请求结果。

</details>

## 原理深读

### veth 交付的是以太帧

Linux v5.14 的 veth\_xmit 获取对端 net\_device，将报文交给 peer 接收路径；对端不存在或不可用时可以丢弃。接口 ifindex 属于各 netns，移动后的编号与名称都可能变化；ip -d link 的 peer 提示、iflink 或 ethtool peer\_ifindex 需结合空间归属解释，不能只按一个编号找全机唯一接口。veth 没有替代路由、邻居解析和应用监听。

### 计数与故障方向

接口 TX 计数属于本端发送，RX 属于本端接收。双向通信可以分别画请求和返回箭头；一端 TX 有增量而目标无响应，可能断在 peer 接收、桥转发、目标栈或返回路径。初次请求还可能触发 ARP，后台报文和 offload 也会影响采样。实测四端点的 2/2 是特定窗口中的合计，不是 veth 的固定倍率。用状态、成员关系、路由和受控恢复形成可检验的判断。

## 迁移练习

peer-a 发包增加，host-a 收包增加，但 host-b 没有发送增量。下一步最有价值的是哪项？

1. 检查桥成员、端口与二层过滤
2. 检查左端掩码、路由与默认网关
3. 检查右端地址、邻居与返回路由
4. 检查目标监听、权限与应用日志

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

已观察到左侧 veth 交付，而右侧桥端没有发送增量，先核对两者之间的桥路径。若 host-b 已发出才无回复，则右端和返回路径更直接；应用监听需与具体请求协议匹配。

</details>

## 独立复现与预检

使用公开 Linux 实验包；在可丢弃 root Linux 阅读固定脚本后运行，需要 iproute2、ping、unshare/nsenter 及 cgroup v2。所有接口只在脚本的外层私有 netns 与子空间创建，课堂变量仅为回放记号。禁止在宿主默认 netns 手工执行建桥或 down 命令；身份、权限或依赖不符即停止。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 linux-lab.py
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -o lab-init lab-init.go
sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init
```

预期与验证：正常、关闭 host-b、恢复 host-b 的同一有界 ping 分别成功、失败、成功。四端点正常样本 RX/TX 都有增量；每次包数与时间不保证相同。

## 清理

固定脚本停止子进程并退出自有 netns；核对 hostLinksEqual=true、hostOwnedMounts=0、cgroupAbsent=true、workAbsent=true。若失败，保留回执按本次随机身份检查，不删除宿主接口。

## 关联实测

- [沿 veth 与网桥定位一次通信中断](observation-linux-veth-bridge.md)：端点计数包含 ARP 等协议，不是逐包抓包。未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。192.0.2.0/24 为隔离实验中的文档地址。
- [从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md)：单样本、一个自建固定服务及固定客户端；三次有界请求都在已验证的私有 netns。仅桥端口 down/up 的单变量对照，没有跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace；非 root、空能力、NNP、只读根与自有 cgroup 不代表已验收不可信负载的完整隔离。connected 表示本程序取得 HTTP 响应；httpStatus=0 表示未收到 HTTP 状态。未独立采集服务进程 wait 退出码。

## 来源

现场实测：拓扑、路由、四端点差值与故障恢复来自公开 Linux 实测；peer 交付机制按 Linux v5.14 源码解释。未进行逐包抓包，不覆盖跨节点或 CNI。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；cgroup v2；runc 1.3.3；containerd 1.7.29。

- [torvalds/linux v5.14: drivers/net/veth.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/drivers/net/veth.c>)
- [torvalds/linux v5.14: net/bridge/br\_input.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/net/bridge/br_input.c>)
- [iproute2/iproute2 v6.11.0: man/man8/ip-route.8.in](<https://raw.githubusercontent.com/iproute2/iproute2/v6.11.0/man/man8/ip-route.8.in>)

## 关联课程与演练

- [bridge-fdb](bridge-fdb.md)
- [cni-ipam](cni-ipam.md)
- [route-nat](route-nat.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
