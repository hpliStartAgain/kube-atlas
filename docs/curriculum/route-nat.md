<a id="dnat-之后回包去了哪里"></a>

# 后端回包了，客户端为什么还在等？

给同一条连接记下转换前后的地址和端口，再查策略路由、conntrack 与返回路径。

## 本课问题

请求已经到达后端。要确认回复能回到客户端，还得沿途核对哪些信息？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/route-nat) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1做一次路由查询"></a>

## 步骤 1：带上实际输入查路由

先给出目的、源地址和入接口，看内核怎样选择这次路径，再与路由表对照。

### 操作

```bash
ip route show table main
ip route get 203.0.113.20 from 192.0.2.10 iif client0
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：main 中 203.0.113.0/24 dev backend0；default via 198.51.100.1 dev uplink0。目标选 backend0，不走默认路由。
```

同一张表内先按最长前缀匹配，再比较同前缀路由的属性，/24 比 /0 更具体。route get 是给定输入下的一次内核查找，本地生成的报文与转发报文输入不同。要按实际源地址、入接口、mark 等条件查询，不能用省略条件的结果代替真实路径。

</details>

<a id="步骤-2检查策略规则"></a>

## 步骤 2：看这次 mark 会查哪张表

路由表之外，再读规则优先级与查表结果，确认本次查询使用的条件。

### 先预测

main 有目标 /24，高优先级的 mark 规则在 table 100 中找到有效默认路由。带该 mark 的流量会使用哪条查找结果？

1. 使用该规则在 table 100 找到的有效路由
2. 跨所有路由表选择最长的目标前缀
3. 比较两张表的 metric 后再决定路径

### 操作

```bash
ip rule show
ip route show table 100
ip route get 203.0.113.20 from 192.0.2.10 iif client0 mark 0x1
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：100: fwmark 0x1 lookup 100；32766: from all lookup main。table 100 含经 uplink1 的路由；相同目标可能选 uplink1。
```

ip rule 按优先级数值从小到大检查。某次 lookup 找不到可用路由时可以继续下一条规则，特殊路由类型还要按各自语义判断。最长前缀是在所查表内比较，不会把所有表的前缀放在一起竞争。策略路由与 NAT 规则也要分开读。

答案：第 1 项。

RPDB 决定先查哪张表，表内再做前缀匹配。高优先级规则已找到有效路由，就不会跨表重新选择。lookup 无结果或遇到特殊路由类型时，才按相应语义继续。

</details>

<a id="步骤-3列出请求的四元组"></a>

## 步骤 3：逐处记下请求地址与端口

为客户端、DNAT 后和 SNAT 后各留一组四元组，看清每次转换发生在什么位置。

### 操作

```bash
nft list ruleset
# 只读对照：DNAT 198.51.100.80:80 → 203.0.113.20:8080
# POSTROUTING SNAT 源 → 203.0.113.1:51000
```

<details>
<summary>看输出与解释</summary>

```text
教学推演，TCP：
客户端发送 192.0.2.10:41000 → 198.51.100.80:80
DNAT 后 192.0.2.10:41000 → 203.0.113.20:8080
SNAT 后 203.0.113.1:51000 → 203.0.113.20:8080
```

对于典型的经节点转发流量，PREROUTING 的 DNAT 先改目的，再做转发路由选择。POSTROUTING 的 SNAT 则在出方向改源。51000 是本题明确选定的源端口，实际分配还受规则、冲突和实现影响。这里同时使用两种转换，不表示所有请求都需要 DNAT 加 SNAT。

</details>

<a id="步骤-4解释-conntrack-两个方向"></a>

## 步骤 4：把 conntrack 的两个方向对上

逐字段读 original 与 reply，再和节点两侧的报文比较，不只凭方向名称猜线上地址。

### 操作

```bash
conntrack -L -p tcp
# 仅比对本次实验流对应记录
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：
original: src=192.0.2.10 dst=198.51.100.80 sport=41000 dport=80
reply: src=203.0.113.20 dst=203.0.113.1 sport=8080 dport=51000
```

original 记录原始连接方向，reply 元组用于匹配转换后的回复。把 original 的源、目的简单互换，得不到本例后端一侧的实际报文。conntrack 状态与 NAT 映射相关联，后继包通常沿用这条连接的转换，不会每包重新选择全新的后端。

</details>

<a id="步骤-5检查返回路径"></a>

## 步骤 5：沿后端的回复往回查

对同一连接核对回程与客户端所见元组，确认地址身份在哪里恢复。

### 操作

```bash
ip route get 203.0.113.1
# 在隔离复现的客户端、转发点、后端比较同一连接的双向四元组
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：
后端回包 203.0.113.20:8080 → 203.0.113.1:51000
节点反向应用映射后，客户端收到 198.51.100.80:80 → 192.0.2.10:41000。
```

回复先匹配 conntrack，再在对应 hook 中还原地址和端口。若去程穿过 NAT 节点，回复却绕开它，客户端可能收到意外源身份，也可能等不到能匹配连接的回复。还得核对后端路由、节点转发与过滤、连接状态以及实际 ACK。仅有一条 DNAT 规则，不能证明请求完成。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="查表顺序是输入的一部分"></a>

### route get 的输入不能省错

Linux 策略路由数据库按规则决定查表顺序，源地址、入接口、fwmark 等都可能改变选表。同一个 IP 放在不同 netns 中，也可能使用不同规则和路由表。在同一张表内，metric 不能让较短前缀胜过较长前缀。排查时先保留 ip rule 和涉及的表，再按实际报文条件做 route get。有 VRF、隧道或反向路径过滤时，还需要到对应空间，按实际方向继续检查。

<a id="nat-不是请求代理"></a>

### 反向映射怎样恢复服务身份

Linux v5.14 的 nf\_nat\_setup\_info 建立与 conntrack 关联的转换信息，nf\_nat\_packet 再按方向和 hook 改写地址或端口。典型转发流中，回复在路由前做目的转换，撤销请求方向的 SNAT，在出方向做源转换，撤销请求方向的 DNAT。图中的回包箭头表示这条逻辑路径。NAT 不会替后端创建监听，也不是七层代理。Kubernetes Service 可使用 iptables、IPVS、nftables 或其他数据面，本题元组只能解释转换机制，不能据此认定现场存在同名链。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 | 客户端用什么元组发起连接 |
| 入站 | 目的地址在哪一步转换 |
| 路由 | 查路由时带了哪些条件 |
| 出站 | 回复能否匹配原始连接 |
| 后端 | 怎样分别验证监听和回程 |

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

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

只做 DNAT 时，后端收到请求并发出了响应，客户端却仍超时。要辨别回复有没有绕开 NAT 节点，先查哪组证据？

1. VIP 的邻居解析与链路状态
2. DNAT 的匹配计数与规则顺序
3. 后端的监听端口与进程状态
4. 后端的返回路由与客户端回复元组

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

把后端返回路由与客户端实际收到的源地址、端口一起核对。如果回复直达客户端，源可能仍是后端地址，与客户端连接时使用的虚拟地址不同。DNAT 命中只说明请求方向匹配规则。客户端没有捕获到回包时，还需要沿回程各跳继续检查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

后端已经发出回复，VIP 连接进行到哪一步了？

采用典型 Linux 状态 DNAT，不做 SNAT。SYN 已到后端，过滤放行且连接映射有效。后端有监听时回 SYNACK，无监听时回 RST。只比较这一条流。

| 组别 | 后端端口 | 回包路径 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 有监听 | 经原 NAT 点 | 收到源为 VIP 的 SYNACK | 回复穿过原 NAT 点，反向映射恢复了客户端原先连接的服务身份。握手还差最后的 ACK。 | 按同一连接关联客户端接收元组、后端回复元组和 conntrack 记录。 |
| B | 有监听 | 直达客户端 | 后端已回 SYNACK，VIP 连接尚未建立 | 回复直达客户端，源身份仍是后端，无法匹配面向 VIP 的原始连接元组。后端发出了响应，客户端也未必接受。 | 查后端返回路由，再读客户端收到的源地址和端口，不能只看 DNAT 计数。 |
| C | 无监听 | 经原 NAT 点 | 收到源为 VIP 的 RST | 原映射还原了回复身份，但后端没有监听，因而拒绝连接。回程正确也不能替代监听检查。 | 把客户端 RST 元组、后端端口状态和 NAT 回复方向放在一起核对。 |
| D | 无监听 | 直达客户端 | 后端已回 RST，VIP 连接尚未建立 | 后端无监听会产生 RST，回复又绕过映射，保留了后端源身份。仅看连接未建立，区分不了这两个条件。 | 关联同一连接在两端的元组，分别核对后端监听与返回路由。 |

</details>

## 独立复现与预检

本课的地址、端口、路由规则和 conntrack 输出都是教学设定，没有执行现场 NAT 实验。可以离线计算元组。如果在另行批准的独立网络实验中只读查询，要先确认接口和自有流身份。不要向实际节点加规则、清表或删除 conntrack。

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

预期与验证：离线列出四组方向明确的元组，说明 DNAT 后使用哪个目的查后端路由，以及回复为何要经过能应用反向映射的路径。


## 清理

离线计算和只读查询不创建网络对象。另行搭建的隔离实验由资源所有者按精确身份回收，不要 flush 路由、NAT 或 conntrack 表。

## 关联实测

- [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md)：192.0.2.0/24 只用于隔离实验中的文档地址。端点计数包含 ARP 等协议，本次没有逐包抓包，也未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本课用合成的输入、规则、端口分配和元组，推演典型 Linux 转发与状态 NAT。转换机制依据固定版本源码解释，已有 Linux 观察没有覆盖 NAT、策略路由或 conntrack。

内容修订：1。

- [iproute2/iproute2 v6.11.0: man/man8/ip-route.8.in](<https://raw.githubusercontent.com/iproute2/iproute2/v6.11.0/man/man8/ip-route.8.in>)
- [iproute2/iproute2 v6.11.0: man/man8/ip-rule.8](<https://raw.githubusercontent.com/iproute2/iproute2/v6.11.0/man/man8/ip-rule.8>)
- [torvalds/linux v5.14: net/netfilter/nf\_nat\_core.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/net/netfilter/nf_nat_core.c>)

</details>

## 关联课程与演练

- [第一次通信时，网桥知道多少？](bridge-fdb.md)
- [沿 Service 查一次连接失败](service-path.md)
- [redis 好好的，加购物车却一直报 500](policy-deny.md)

上一篇：[第一次通信时，网桥知道多少？](bridge-fdb.md) · 下一篇：[ADD 失败后，地址还占着吗？](cni-ipam.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
