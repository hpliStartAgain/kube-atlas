<a id="vxlan-小包能通大包为何卡住"></a>

# 小包能过，大请求卡在哪？

沿 VXLAN 的内外两层路径核对包长，再用尺寸边界、PMTU 反馈和请求结果检验 MTU 假设。

## 本课问题

小 ping 能通，大请求却停住了。先查哪些字段，才能判断是否和 VXLAN 的包长有关？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/vxlan-mtu) · 约 29 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1列出两层路径"></a>

## 步骤 1：先找内层目的和远端 VTEP

把工作负载地址、隧道端点和底层出路径分开记，后面每次算包长都对应到同一层。

### 操作

```bash
ip -d link show vxlan0
ip route get 198.51.100.20
bridge fdb show dev vxlan0
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：VNI=42，dstport=4789，vxlan0 MTU=1450；本地底层接口 MTU=1500；远端 VTEP=198.51.100.20。内层流量为 192.0.2.10→192.0.2.20。
```

VTEP 是隧道端点。发送端把内层以太帧封入 UDP，外层 IP 在底层网络选路，远端再解封装。内层目的到远端 VTEP 的映射可由 FDB 或控制器提供。Linux 历史默认端口可能不同，实际端口要读当前配置，不能仅凭 VXLAN 名称写死。

</details>

<a id="步骤-2计算封装预算"></a>

## 步骤 2：逐项计算头部占用

先列清底层 IP MTU 包括哪些字节，再算这组封装还能容纳多大的内层 IP 包。

### 先预测

底层 IP MTU 仍为 1500 字节，只把外层 IPv4 换成没有扩展头的 IPv6，其余条件不变。内层 IP 还能使用多少字节？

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
<summary>看输出与解释</summary>

```text
教学计算：inner IP MTU=1450。假设外层 IPv4 无选项、无内层 VLAN、无额外隧道。
```

底层 IP MTU 本身不含外层以太网头。这里扣除外层 IP、UDP、VXLAN 与内层以太网头，共 50 字节。换用外层 IPv6 基本头还会多占 20 字节，VLAN、加密或额外隧道也会改变预算。这个数不能直接当作所有 CNI 的固定 MTU。

答案：第 3 项。

IPv6 基本头比原先 IPv4 头多 20 字节，可用预算从 1450 减到 1430。1450 没扣新增头部，1470 则把开销加回了预算。如果还有扩展头或其他封装，需要继续扣除。

</details>

<a id="步骤-3限定故障条件"></a>

## 步骤 3：给大包失败写清前提

把沿途链路、DF 和 ICMP 反馈的条件列出来，再判断这次超时是否符合 MTU 相关的表现。

### 操作

```bash
ping -n -c 2 -W 1 -M do -s 56 192.0.2.20
ping -n -c 2 -W 1 -M do -s 1422 192.0.2.20
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：小包成功，1422 字节负载超时。设定：中途链路 IP MTU=1400、外层 DF 置位、必要 ICMP 反馈被过滤。
```

1422 字节负载加 ICMP 头 8 字节、内层 IPv4 头 20 字节，得到内层 1450，再加 50 字节封装就是外层 1500。起点接口容得下，不代表沿途链路都容得下。外层 DF、分片策略和 PMTU 反馈会改变失败表现，允许正常分片或收到反馈时，不一定出现本题的超时。

</details>

<a id="步骤-4找尺寸边界"></a>

## 步骤 4：把尺寸挪到边界两侧

重复执行限次数、限时的请求，并结合路径观察，检查通过与失败是否落在计算出的尺寸附近。

### 操作

```bash
ping -n -c 2 -W 1 -M do -s 1322 192.0.2.20
ping -n -c 2 -W 1 -M do -s 1323 192.0.2.20
# 在隔离实验中结合底层路径 MTU、ICMP 与双向捕获核对
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：1322 通过，1323 在给定故障条件下失败。1322+28+50=1400。
```

1322 通过、1323 失败，与本题的 MTU 预算相符。还需检查长度相关过滤、丢包和应用行为，确认有没有其他解释。捕获位置的 GSO/GRO 等 offload 会影响所见包长，大于接口 MTU 的 skb 不一定是线上违规帧。一次 ping 或一张 tcpdump 截图还不能确定路径瓶颈。

</details>

<a id="步骤-5再验证业务"></a>

## 步骤 5：按相同方向复验原大请求

在对照模型中使用实际路径预算，再比较边界样本与原应用响应是否完成。

### 操作

```bash
# 教学模型：将内层预算设为 1350（底层路径 1400−50）
# 重做边界样本，并比较应用大响应是否完成
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：在相同路径假设下，内层 1350 可封装为外层 1400；边界样本和原大响应成功。
```

1350 来自这组路径和封装条件，不能作为通用修复值。实际处置前，还要确认路径设计、隧道配置、PMTU 反馈，以及工作负载接口是否一致。只改新建 Pod 的模板，已有接口可能不变。复验必须覆盖原业务的大小、方向与重传情况。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="转发与控制映射"></a>

### 内层、外层分别怎样找到对端

VNI 用来区分 VXLAN 覆盖网络，内层 MAC 到远端 VTEP 的映射可来自学习，也可来自静态或控制器配置。外层目的指向远端节点，内层目的仍指向工作负载，因此两层的路由、邻居和过滤要分别观察。Linux v5.14 的 vxlan 驱动按外层地址族计算 headroom，在发送路径处理 PMTU 和 DF。图中从封装到解封装表示正向数据路径，回包还需要独立的反向映射与可用底层路径。

<a id="mtu-与-pmtu-的证据差别"></a>

### 接口 MTU 与路径瓶颈要分开查

接口 MTU 是本地上限，PMTU 是到目标路径的瓶颈。即使按起点接口算好了包长，更小的中间链路仍可能容不下，底层路由变化也可能换掉瓶颈。本课只有在指定外层 IPv4、DF 和过滤条件后，才得到这组超时结果，不能把所有小包通、大包不通都归为同一根因。TCP MSS 只约束部分 TCP 分段，无法修复 UDP 等全部流量。关闭 offload、修改 MTU 或开放 ICMP 都需要明确影响范围，先用只读观察定位，再安排实验或配置变更。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| Pod A | 应用这次发送多少负载 |
| VTEP A | 外层实际采用哪种地址族 |
| 入口 | 封装增加了哪些头部 |
| 出口 | 哪段路径限制了包长 |
| VTEP B | 抓到的尺寸是否受卸载影响 |
| Pod B | 解封装后留下多大的包 |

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

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

路径 IP MTU 已确认是 1400，只有标准 IPv4 VXLAN 封装。内层 IPv4 ping 使用 1322 字节负载时，下列哪组包长算对了？

1. 内层 IP=1322，外层 IP=1372
2. 内层 IP=1350，外层 IP=1400
3. 内层 IP=1364，外层 IP=1414
4. 内层 IP=1350，外层 IP=1386

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

ping -s 指定负载，还要加 ICMP 头 8 字节和内层 IPv4 头 20 字节，再加封装的 50 字节，因此内层 IP 为 1350，外层 IP 为 1400。1322/1372 少算了内层头，1364/1414 把内层以太网头计进了内层 IP，1350/1386 则漏掉封装中的内层以太网头。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

外层地址族或路径 MTU 改变后，包长预算怎样变？

使用标准 VXLAN，外层 IP 没有选项或扩展头，内层没有 VLAN 和额外封装。路径 IP MTU 已核实。这里只算预算，不据此判断请求成功。

| 组别 | 外层地址族 | 路径 IP MTU | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | IPv4 | 1500 | 内层 IP 可用 1450 字节 | 从 1500 中扣掉外层 IPv4 头 20、UDP 头 8、VXLAN 头 8 和内层以太网头 14，剩下 1450。底层 IP MTU 原本就没有计入外层以太网头。 | 逐项核对地址族、路径瓶颈与封装头，再区分内层 IP 包长和应用负载。 |
| B | IPv4 | 1400 | 内层 IP 可用 1350 字节 | IPv4 封装仍占 50 字节，这次路径瓶颈却降为 1400。起点接口即使设为 1500，也无法消除中间的限制。 | 比较到同一 VTEP 的路径 IP MTU 和本地接口上限，再查尺寸边界证据。 |
| C | IPv6 | 1500 | 内层 IP 可用 1430 字节 | IPv6 基本头占 40 字节，比本模型的 IPv4 多 20。总开销是 70，从 1500 中扣掉后剩 1430。 | 读取实际外层 IPv6 头，确认有无扩展头，不能从内层地址族推测外层。 |
| D | IPv6 | 1400 | 内层 IP 可用 1330 字节 | 外层使用 IPv6，路径 IP MTU 又是 1400，扣除 70 后得到 1330。再增加封装，还要继续减少预算。 | 一起核对路径 MTU 和外层头部，主机上的大 skb 不能单独证明线上包长。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 路径 MTU（字节） | 1500 | 1400 | 1500 | 1400 |
| 内层 IP 上限（字节） | 1450 | 1350 | 1430 | 1330 |

</details>

## 独立复现与预检

本课只做尺寸计算和路径推演，已有实验没有建立 VXLAN，也没有测试 PMTU。离线计算就能完成对照。网络命令只用于另行获准的隔离双节点或虚拟拓扑，执行前核对内外地址族、DF、端口和路径。不要修改实际节点的 MTU 或 offload。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
for path,ip_header in [(1500,20),(1500,40),(1400,20)]:
 inner=path-ip_header-8-8-14
 print('path',path,'outer IP header',ip_header,'inner IP',inner,'IPv4 ping payload',inner-28)
PY
# 在自有隔离环境只读对照：ip -d link show vxlan0；ip route get "$REMOTE_VTEP"。
```

预期与验证：离线程序依次算得内层 IP 1450、1430、1350。对照应用负载、内层 IP、外层 IP 三种大小，说明各自包含哪些头部。是否真正能通信，还需要另行取得路径证据。


## 清理

离线计算与只读查询不创建资源。另建隧道实验时，由独占资源的创建脚本回收自有接口和命名空间，不清理已有 CNI 隧道，也不改变全局网络参数。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：地址、VNI、MTU、DF、过滤条件及包长结果均是教学设定，机制依据 Linux v5.14 的 VXLAN 文档和驱动解释。已有同节点 veth/bridge 实测没有覆盖跨节点通信或 VXLAN。

内容修订：1。

- [torvalds/linux v5.14: Documentation/networking/vxlan.rst](<https://raw.githubusercontent.com/torvalds/linux/v5.14/Documentation/networking/vxlan.rst>)
- [torvalds/linux v5.14: drivers/net/vxlan.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/drivers/net/vxlan.c>)
- [iproute2/iproute2 v6.11.0: man/man8/ip-route.8.in](<https://raw.githubusercontent.com/iproute2/iproute2/v6.11.0/man/man8/ip-route.8.in>)

</details>

## 关联课程与演练

- [沿一对 veth 查收发方向](veth-pair.md)
- [后端回包了，客户端为什么还在等？](route-nat.md)
- [给 client 加一条出站策略](network-policy.md)
- [沿 Service 查一次连接失败](service-path.md)

上一篇：[ADD 失败后，地址还占着吗？](cni-ipam.md) · 下一篇：[容器换了，文件该到哪里找？](volume-mount.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
