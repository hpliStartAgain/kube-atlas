# DNAT 之后，回包去了哪里？

先计算路由，再把 NAT 前后元组和 conntrack 的回复方向逐项对上。

从手工容器到容器网络 · 第 8 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/route-nat) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 | 原始连接元组是什么 |
| 入站 | 目的地址在哪改变 |
| 路由 | 按哪些输入选路 |
| 出站 | 回复是否匹配原连接 |
| 后端 | 监听与回程怎样核对 |

| 区域 | 对象 |
| --- | --- |
| 请求侧 | 客户端 |
| 转发节点 | 入站、路由、出站 |
| 服务侧 | 后端 |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| 客户端 | 入站 | 请求转发 | 原始目的 |
| 入站 | 路由 | 请求转发 | DNAT 后查路由 |
| 路由 | 出站 | 请求转发 | 选定出接口 |
| 出站 | 后端 | 请求转发 | SNAT 后发出 |
| 后端 | 出站 | 返回 | 回复线上元组 |
| 出站 | 路由 | 返回 | 撤销源转换 |
| 路由 | 入站 | 返回 | 回复路由 |
| 入站 | 客户端 | 返回 | 撤销目的转换 |

## 本课问题

请求能到后端，为什么客户端仍可能等不到回复？

## 步骤 1：做一次路由查询

用目的前缀与源地址计算路径，不把默认路由当万能答案。

### 操作

```bash
ip route show table main
ip route get 203.0.113.20 from 192.0.2.10 iif client0
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：main 中 203.0.113.0/24 dev backend0；default via 198.51.100.1 dev uplink0。目标选 backend0，不走默认路由。
```

同一张表中按最长前缀匹配，再考虑同前缀的路由属性。/24 比 /0 更具体。route get 返回的是给定输入的一次内核查找；转发报文与本地生成报文不同，需带实际源、入接口和 mark 等条件，不能拿默认输入替代。

</details>

## 步骤 2：检查策略规则

找出到底查询了哪张表。

### 先预测

main 有目标 /24，高优先级 mark 规则在 table 100 找到有效默认路由。带该 mark 的流量怎样选路？

1. 按规则使用 table 100 的有效路由
2. 跨全部表选择最长的目标前缀
3. 先比较两张表里路由的 metric

### 操作

```bash
ip rule show
ip route show table 100
ip route get 203.0.113.20 from 192.0.2.10 iif client0 mark 0x1
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：100: fwmark 0x1 lookup 100；32766: from all lookup main。table 100 含经 uplink1 的路由；相同目标可能选 uplink1。
```

规则按优先级数值从小到大检查；某次 lookup 没有可用路由时可继续下一规则，特殊路由类型另有语义。最长前缀匹配发生在选中的表中，不是跨全部表挑最长。路由政策与 NAT 政策是不同对象。

答案：第 1 项。

RPDB 先决定查表顺序，表内再做前缀匹配；已匹配的高优先级规则有有效路由时，不跨表重新竞选。lookup 无结果或特殊路由类型时，才按其语义继续。

</details>

## 步骤 3：列出请求的四元组

给每次地址转换一个明确的前后位置。

### 操作

```bash
nft list ruleset
# 只读对照：DNAT 198.51.100.80:80 → 203.0.113.20:8080
# POSTROUTING SNAT 源 → 203.0.113.1:51000
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演，TCP：
客户端发送 192.0.2.10:41000 → 198.51.100.80:80
DNAT 后 192.0.2.10:41000 → 203.0.113.20:8080
SNAT 后 203.0.113.1:51000 → 203.0.113.20:8080
```

对经节点转发的典型流量，PREROUTING 的 DNAT 在转发路由选择前改变目的；POSTROUTING 的 SNAT 在出方向改变源。本例源端口 51000 为明确选定的教学值，实际 NAT 分配由规则、冲突与实现决定。不是每条请求都需要同时做 DNAT 和 SNAT。

</details>

## 步骤 4：解释 conntrack 两个方向

把 original/reply 表示与线上报文区分开。

### 操作

```bash
conntrack -L -p tcp
# 仅比对本次实验流对应记录
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：
original: src=192.0.2.10 dst=198.51.100.80 sport=41000 dport=80
reply: src=203.0.113.20 dst=203.0.113.1 sport=8080 dport=51000
```

original 表示原始连接方向，reply 元组用于匹配经转换后的回复。不能简单把 original 源目的互换，就认为得到了节点后端一侧看到的包。conntrack 状态与 NAT 映射关联，后继包通常复用该连接转换，不是重新抽取一个全新的后端。

</details>

## 步骤 5：检查返回路径

用同一条连接验证客户端最终看到的身份。

### 操作

```bash
ip route get 203.0.113.1
# 在隔离复现的客户端、转发点、后端比较同一连接的双向四元组
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：
后端回包 203.0.113.20:8080 → 203.0.113.1:51000
节点反向应用映射后，客户端收到 198.51.100.80:80 → 192.0.2.10:41000。
```

回复先经 conntrack 匹配，再在对应 hook 还原地址与端口。若去程经过 NAT 节点而回程绕开它，客户端可能收到意外源或没有可匹配回复。还需看后端路由、节点转发与过滤、连接状态和实际 ACK；一条 DNAT 规则存在无法证明请求成功。

</details>

## 原理深读

### 查表顺序是输入的一部分

Linux 的策略路由数据库按规则决定查哪个路由表。源、入接口、fwmark 等输入可能改变选表；同一 IP 在不同 netns 也有不同规则和表。路由项的 metric 不会让较短前缀在同一表里胜过较长前缀。排障先保存 ip rule 与相应表，再按实际包条件做 route get。存在 VRF、隧道或反向路径过滤时，还需要对应空间和方向的额外检查。

### NAT 不是请求代理

Linux v5.14 的 nf\_nat\_setup\_info 建立与 conntrack 关联的转换信息，nf\_nat\_packet 按连接方向和 hook 应用地址或端口修改。典型转发流的回复目的转换在路由前撤销请求 SNAT，回复源转换在出方向撤销请求 DNAT；图里的返回箭头表示这一逻辑路径。NAT 不负责为后端创建监听，也不等于七层代理。Kubernetes Service 可以由 iptables、IPVS、nftables 或其他数据面实现，本课元组练习不能用来断言现场一定有同名链。

## 迁移练习

只配置了 DNAT，后端收到请求并发出响应，客户端仍然超时。要判断回复是否绕开了 NAT 节点，哪项检查最有区分度？

1. 核对 VIP 邻居解析与链路状态
2. 核对 DNAT 匹配计数与规则顺序
3. 核对后端监听端口与进程状态
4. 核对后端回程与客户端回复元组

<details>
<summary>展开迁移题答案</summary>

答案：第 4 项。

同时检查后端的返回路由和客户端实际收到的源地址、端口。如果回复直接走向客户端，源地址可能仍是后端地址，与客户端发起连接时使用的虚拟地址不符。DNAT 命中只说明请求方向匹配了规则。若客户端抓不到回包，还要检查回程各跳。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

后端回了包，客户端就能建立 VIP 连接吗？

典型 Linux 状态 DNAT，无 SNAT。SYN 已到后端，过滤放行、连接映射有效。监听回 SYNACK，未监听回 RST，仅比较此流。

| 组别 | 后端端口 | 回包路径 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 有监听 | 经原 NAT 点 | 客户端收到 VIP 的 SYNACK | 回复经过原 NAT 点，反向映射恢复客户端所见的服务身份。还需最后 ACK 才完成握手。 | 将客户端接收元组、后端回复元组及同一 conntrack 记录对应。 |
| B | 有监听 | 直达客户端 | 后端回 SYNACK，VIP 尚未建连 | 直达回复保留后端源身份，不能匹配客户端面向 VIP 的原始元组。后端已响应不证明客户端接受。 | 核对后端返回路由与客户端实际接收源地址、端口，不只看 DNAT 命中。 |
| C | 无监听 | 经原 NAT 点 | 客户端收到 VIP 的 RST | 回包经过原映射，源身份恢复正确，但后端无监听造成拒绝。回程正确不等于服务已监听。 | 同时核对客户端 RST 元组、后端端口状态与 NAT 回复方向。 |
| D | 无监听 | 直达客户端 | 后端回 RST，VIP 尚未建连 | 无监听产生 RST，绕开映射又保留后端身份。仅看到连接未建立，不能区分这两条条件。 | 对照后端监听、返回路由及两端同一连接元组，分别核实两处条件。 |

</details>

## 独立复现与预检

本课地址、端口、路由规则和 conntrack 输出均为教学推演，未做现场 NAT 实验。可以离线计算元组；如在独立网络实验中只读查询，须有明确接口和自有流身份。不得向实际节点添加规则、清表或删除 conntrack。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
client=('192.0.2.10',41000); vip=('198.51.100.80',80)
backend=('203.0.113.20',8080); snat=('203.0.113.1',51000)
print('original',client,'->',vip)
print('wire to backend',snat,'->',backend)
print('wire reply',backend,'->',snat)
print('client sees',vip,'->',client)
PY
ip rule show
ip route show table main
```

预期与验证：离线得到四个方向清楚的元组；能解释 DNAT 后为何查后端路由、回程为何需要经过能应用反向映射的路径。

## 清理

离线计算与只读查询不创建网络对象。若另建隔离实验，应由其资源所有者按精确身份回收；不要 flush 路由、NAT 或 conntrack 表。

## 关联实测

- [沿 veth 与网桥定位一次通信中断](observation-linux-veth-bridge.md)：端点计数包含 ARP 等协议，不是逐包抓包。未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。192.0.2.0/24 为隔离实验中的文档地址。

## 来源

教学推演：本课为典型 Linux 转发与状态 NAT 的教学推演；输入、规则、端口分配与元组均为合成样例。固定版本源码支持转换机制，本轮 Linux 观察未覆盖 NAT、策略路由或 conntrack。

- [iproute2/iproute2 v6.11.0: man/man8/ip-route.8.in](<https://raw.githubusercontent.com/iproute2/iproute2/v6.11.0/man/man8/ip-route.8.in>)
- [iproute2/iproute2 v6.11.0: man/man8/ip-rule.8](<https://raw.githubusercontent.com/iproute2/iproute2/v6.11.0/man/man8/ip-rule.8>)
- [torvalds/linux v5.14: net/netfilter/nf\_nat\_core.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/net/netfilter/nf_nat_core.c>)

## 关联课程与演练

- [bridge-fdb](bridge-fdb.md)
- [service-path](service-path.md)
- [policy-deny](policy-deny.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
