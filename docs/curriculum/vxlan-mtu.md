# VXLAN 小包能通，大包为何卡住？

把内层帧、外层 UDP 与路径 MTU 分开，计算封装预算并验证大包失败的其他解释。

从手工容器到容器网络 · 第 10 项 · 预计 29 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/vxlan-mtu) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| Pod A | 应用负载有多大 |
| VTEP A | 外层使用哪个地址族 |
| 入口 | 封装加入哪些头部 |
| 出口 | 路径瓶颈在哪一段 |
| VTEP B | 捕获是否受卸载影响 |
| Pod B | 解封装后有多少字节 |

| 区域 | 对象 |
| --- | --- |
| 节点 A | Pod A、VTEP A |
| 底层网络 | 入口、出口 |
| 节点 B | VTEP B、Pod B |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| Pod A | VTEP A | 请求转发 | 内层以太帧 |
| VTEP A | 入口 | 请求转发 | 封装 UDP |
| 入口 | 出口 | 请求转发 | 外层 IP 路由 |
| 出口 | VTEP B | 请求转发 | 接收 UDP |
| VTEP B | Pod B | 请求转发 | 解封装 |
| Pod B | VTEP B | 返回 | 内层回包 |
| VTEP B | 出口 | 返回 | 反向封装 |
| 出口 | 入口 | 返回 | 反向外层路由 |
| 入口 | VTEP A | 返回 | 接收回包 |
| VTEP A | Pod A | 返回 | 反向解封装 |

## 本课问题

小 ping 正常、大请求停住时，哪些证据能支持 MTU 假设，又有哪些还不足？

## 步骤 1：列出两层路径

先区分 Pod 地址与隧道端点地址。

### 操作

```bash
ip -d link show vxlan0
ip route get 198.51.100.20
bridge fdb show dev vxlan0
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：VNI=42，dstport=4789，vxlan0 MTU=1450；本地底层接口 MTU=1500；远端 VTEP=198.51.100.20。内层流量为 192.0.2.10→192.0.2.20。
```

VTEP 是隧道端点。内层以太帧被封入 UDP，外层 IP 在底层网络选路，远端再解封装。FDB 或控制器提供内层目的到远端 VTEP 的映射。Linux 的历史默认端口可能不同，不能只凭协议名写死端口，须读当前配置。

</details>

## 步骤 2：计算封装预算

明确减去了哪些字节，避免混淆以太网帧与 IP MTU。

### 先预测

同样 1500 字节底层 IP MTU，仅把外层 IPv4 换成无扩展头 IPv6，内层 IP 预算是多少？

1. 1450 字节
2. 1470 字节
3. 1430 字节

### 操作

```bash
python3 - <<'PY'
underlay=1500
outer_ipv4=20; udp=8; vxlan=8; inner_eth=14
print(underlay-(outer_ipv4+udp+vxlan+inner_eth))
PY
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学计算：inner IP MTU=1450。假设外层 IPv4 无选项、无内层 VLAN、无额外隧道。
```

底层 IP MTU 不包含外层以太网头；这里减去的是外层 IP/UDP/VXLAN 加内层以太网头，共 50 字节。外层 IPv6 基本头多 20 字节；VLAN、加密、其他封装会改变预算。这不是所有 CNI 的固定 MTU。

答案：第 3 项。

外层 IPv6 基本头比 IPv4 多 20 字节，预算从 1450 降为 1430。1450 忽略新增头部；1470 把额外开销加回了可用预算。额外扩展头或封装还需继续扣除。

</details>

## 步骤 3：限定故障条件

把「大包失败」转成可被反例推翻的假设。

### 操作

```bash
ping -n -c 2 -W 1 -M do -s 56 192.0.2.20
ping -n -c 2 -W 1 -M do -s 1422 192.0.2.20
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：小包成功，1422 字节负载超时。设定：中途链路 IP MTU=1400、外层 DF 置位、必要 ICMP 反馈被过滤。
```

1422+8 字节 ICMP 头+20 字节内层 IPv4 头=1450，再加 50 字节封装=1500。起点接口允许，不等于整条底层路径允许。外层 DF、分片策略、PMTU 反馈决定具体错误形态；若能正常分片或收到反馈，表现会不同。

</details>

## 步骤 4：找尺寸边界

用重复有界样本和路径观察检验模型。

### 操作

```bash
ping -n -c 2 -W 1 -M do -s 1322 192.0.2.20
ping -n -c 2 -W 1 -M do -s 1323 192.0.2.20
# 在隔离实验中结合底层路径 MTU、ICMP 与双向捕获核对
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：1322 通过，1323 在给定故障条件下失败。1322+28+50=1400。
```

尺寸阈值与预算相符支持 MTU 假设，但仍应排除长度相关过滤、丢包和应用行为。真实捕获受到 GSO/GRO 等 offload 影响，看到大于接口 MTU 的 skb 不等于线上帧违规。单次 ping 或单个 tcpdump 截图不能确定路径瓶颈。

</details>

## 步骤 5：再验证业务

在对照模型中匹配实际路径预算，并验证同一大请求。

### 操作

```bash
# 教学模型：将内层预算设为 1350（底层路径 1400−50）
# 重做边界样本，并比较应用大响应是否完成
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：在相同路径假设下，内层 1350 可封装为外层 1400；边界样本和原大响应成功。
```

1350 是这组输入的结果，不是通用修复值。实际处置要核实路径设计、隧道配置、PMTU 反馈和工作负载接口一致性；只改变新建 Pod 的模板可能无法改变已有接口。验证必须包含原业务大小、方向与重传情况。

</details>

## 原理深读

### 转发与控制映射

VXLAN VNI 区分覆盖网络，内层 MAC 到远端 VTEP 的映射可以来自学习或静态/控制器配置。外层目标是远端节点地址，内层目标仍是工作负载；两层的路由、邻居与过滤应分别观察。Linux v5.14 的 vxlan 驱动按外层地址族计算 headroom，并在发送路径处理 PMTU 与 DF。图中正向封装到解封装是一条数据路径，回包需要独立的反向映射和可用底层路径。

### MTU 与 PMTU 的证据差别

接口 MTU 是本地上限，PMTU 是到目标路径上的瓶颈。更小的中间链路会让已按本地接口计算的预算仍偏大；底层路由改变也会改变瓶颈。本课指定外层 IPv4、DF 与过滤条件才得到超时模型，不把所有「小包通大包不通」归为相同根因。TCP MSS 仅约束部分 TCP 分段，不能修复 UDP 等全部流量；关闭 offload、改 MTU 或开放 ICMP 都是需要明确影响范围的实验或配置变更，先用可读观察定位。

## 迁移练习

已知路径 IP MTU=1400，只有标准 IPv4 VXLAN 封装；计划用内层 IPv4 ping 负载 1322 测边界。哪项计算正确？

1. 内层 IP=1322，外层 IP=1372
2. 内层 IP=1350，外层 IP=1400
3. 内层 IP=1364，外层 IP=1414
4. 内层 IP=1350，外层 IP=1386

<details>
<summary>展开迁移题答案</summary>

答案：第 2 项。

ping -s 为负载，另有 ICMP 8 字节与内层 IPv4 20 字节；外层还需 50 字节。选项 A 漏内层头，C 错把以太网头计入内层 IP，D 漏掉封装中的内层以太网头。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

内层 IP 尺寸预算随哪两个条件变化？

标准 VXLAN，外层无 IP 选项或扩展头，内层无 VLAN 及额外封装。路径 IP MTU 已核实。仅计算预算，不推断请求成功。

| 组别 | 外层地址族 | 路径 IP MTU | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | IPv4 | 1500 | 内层 IP 上限 1450 字节 | 1500 减外层 IPv4 20、UDP 8、VXLAN 8 和内层以太网头 14，得到 1450。底层 IP MTU 本来不含外层以太网头。 | 核对地址族、路径瓶颈与封装头，区分内层 IP 大小和应用负载。 |
| B | IPv4 | 1400 | 内层 IP 上限 1350 字节 | 相同 IPv4 封装占 50 字节，但路径瓶颈变为 1400。起点接口为 1500 也不能覆盖中间瓶颈。 | 对照到同一 VTEP 的路径 IP MTU 与接口上限，并检查尺寸边界证据。 |
| C | IPv6 | 1500 | 内层 IP 上限 1430 字节 | IPv6 基本头为 40 字节，比本模型 IPv4 多 20。总开销 70，1500 减后得到 1430。 | 核对实际外层 IPv6 头及是否存在扩展头，不从内层地址族猜外层。 |
| D | IPv6 | 1400 | 内层 IP 上限 1330 字节 | 外层 IPv6 与较小路径预算同时存在，1400 减 70 得 1330。任何额外封装还需继续扣除。 | 联合核对路径 MTU 与外层头部。主机大 skb 不能独自证明线上包长。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 路径 MTU（字节） | 1500 | 1400 | 1500 | 1400 |
| 内层 IP 上限（字节） | 1450 | 1350 | 1430 | 1330 |

</details>

## 独立复现与预检

本课为尺寸计算与路径推演，本轮实验未建立 VXLAN 或测试 PMTU。离线计算即可完成对照；网络命令仅用于另行获准的隔离双节点或虚拟拓扑，须先确认内外地址族、DF、端口与路径，不向实际节点更改 MTU 或 offload。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
for path,ip_header in [(1500,20),(1500,40),(1400,20)]:
 inner=path-ip_header-8-8-14
 print('path',path,'outer IP header',ip_header,'inner IP',inner,'IPv4 ping payload',inner-28)
PY
# 在自有隔离环境只读对照：ip -d link show vxlan0；ip route get "$REMOTE_VTEP"。
```

预期与验证：离线结果依次为内层 IP 1450、1430、1350；能解释负载、内层 IP 与外层 IP 的三个大小。具体通信成功需要另行路径证据。

## 清理

离线计算和只读查询不创建资源。若另建隧道实验，由独占资源的创建脚本回收其接口与命名空间；不要清理现存 CNI 隧道或改变全局网络参数。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：地址、VNI、MTU、DF、过滤和包长结果均为教学推演。按 Linux v5.14 的 VXLAN 文档与驱动阅读；未将现有同节点 veth/bridge 实测扩称跨节点或 VXLAN 验证。

- [torvalds/linux v5.14: Documentation/networking/vxlan.rst](<https://raw.githubusercontent.com/torvalds/linux/v5.14/Documentation/networking/vxlan.rst>)
- [torvalds/linux v5.14: drivers/net/vxlan.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/drivers/net/vxlan.c>)
- [iproute2/iproute2 v6.11.0: man/man8/ip-route.8.in](<https://raw.githubusercontent.com/iproute2/iproute2/v6.11.0/man/man8/ip-route.8.in>)

## 关联课程与演练

- [veth-pair](veth-pair.md)
- [route-nat](route-nat.md)
- [network-policy](network-policy.md)
- [service-path](service-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
