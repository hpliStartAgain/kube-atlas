# 清晨一批节点陆续失联

06:00 到 07:00 UTC 之间，一批运行了 41 天的节点陆续 NotReady，新建节点却一切正常。主路由表看起来没有变化，需要换一个层次寻找丢失的状态。

值班演练 · 第 2 项 · 预计 35 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/missing-rule) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 外部客户端 | 请求目的地址属于哪个接口 |
| 节点网卡 ens5 | 链路状态与地址是否分开看 |
| 策略路由规则 | 按优先级查下一张表 |
| local 路由表 | 目标是否有本地类型路由 |
| Pod 网络空间 | 节点流量与 Pod 流量如何区分 |

| 区域 | 对象 |
| --- | --- |
| 集群网络 | 外部客户端 |
| node-b 主机网络栈 | 节点网卡 ens5、策略路由规则、local 路由表 |
| Pod 网络空间 | Pod 网络空间 |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| 外部客户端 | 节点网卡 ens5 | 请求转发 | TCP 到 192.0.2.21 |
| 节点网卡 ens5 | 策略路由规则 | 请求转发 | 按优先级匹配 ip rule |
| 策略路由规则 | local 路由表 | 请求转发 | 优先级 100：lookup local（已丢失） |
| 策略路由规则 | 节点网卡 ens5 | 返回 | 无 local 规则时经 main 表送回网络 |
| 策略路由规则 | Pod 网络空间 | 请求转发 | Pod 流量查表 11 |

## 现场问题

06:18 UTC 起，node-b、node-c、node-e 先后变为 NotReady，节点上的 Pod 无法访问；node-a 和 06:34 自动补建的 node-f 正常。通过云平台带外控制台可以登录失联节点，主机网卡为 UP。

影响：失联节点上的工作负载全部中断，控制面无法与这些节点的 kubelet 通信。自动伸缩开始用新节点替换失联实例，本地盘数据随实例删除而丢失。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看节点就绪状态与创建时间

```bash
kubectl get nodes -o custom-columns='NAME:.metadata.name,READY:.status.conditions[?(@.type=="Ready")].status,CREATED:.metadata.creationTimestamp'
```

<details>
<summary>展开故障时观察</summary>

```text
NAME     READY     CREATED
node-a   True      2023-03-08T03:41:09Z
node-b   Unknown   2023-01-26T02:10:44Z
node-c   Unknown   2023-01-26T02:10:47Z
node-d   True      2023-01-26T02:10:51Z
node-e   Unknown   2023-01-26T02:11:02Z
node-f   True      2023-03-08T06:34:20Z
```

</details>

### 在 node-b 带外控制台查看 main 路由表

```bash
ip route show table main
```

<details>
<summary>展开故障时观察</summary>

```text
default via 192.0.2.1 dev ens5 proto dhcp src 192.0.2.21 metric 100
192.0.2.0/24 dev ens5 proto kernel scope link src 192.0.2.21 metric 100
192.0.2.1 dev ens5 proto dhcp scope link src 192.0.2.21 metric 100
198.51.100.66 dev lxc5e1d scope link
198.51.100.71 dev lxc9a40 scope link
```

</details>

### 查看策略路由规则

```bash
ip rule show
```

<details>
<summary>展开故障时观察</summary>

```text
32766:	from all lookup main
32767:	from all lookup default
```

</details>

### 询问内核如何处理发往本机地址的报文

```bash
ip route get 192.0.2.21
```

<details>
<summary>展开故障时观察</summary>

```text
192.0.2.21 dev ens5 src 192.0.2.21 uid 0
    cache
```

</details>

### 查看软件包升级记录与网络服务日志

```bash
grep -A3 'Start-Date: 2023-03-08' /var/log/apt/history.log; journalctl -u systemd-networkd --since '2023-03-08 06:00' --no-pager | tail -4
```

<details>
<summary>展开故障时观察</summary>

```text
Start-Date: 2023-03-08  06:17:40
Commandline: /usr/bin/unattended-upgrade
Upgrade: systemd:amd64 (249.11-0ubuntu3.6, 249.11-0ubuntu3.7), libsystemd0:amd64 (249.11-0ubuntu3.6, 249.11-0ubuntu3.7)
End-Date: 2023-03-08  06:17:52
Mar 08 06:17:49 node-b systemd[1]: Stopping Network Configuration...
Mar 08 06:17:49 node-b systemd[1]: systemd-networkd.service: Deactivated successfully.
Mar 08 06:17:49 node-b systemd[1]: Starting Network Configuration...
Mar 08 06:17:49 node-b systemd[1]: Started Network Configuration.
```

</details>

### 查看 networkd 对外来规则的处理配置

```bash
systemd-analyze cat-config systemd/networkd.conf | grep -E '^# /|^\[|Foreign'
```

<details>
<summary>展开故障时观察</summary>

```text
# /etc/systemd/networkd.conf
[Network]
#ManageForeignRoutingPolicyRules=yes
#ManageForeignRoutes=yes
```

</details>

### 从集群外请求 node-b 上的 NodePort 服务

```bash
curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://192.0.2.21:30080/healthz
```

<details>
<summary>展开故障时观察</summary>

```text
000
```

</details>

## 提出判断与处置

### 判断候选

1. 云厂商可用区网络故障
2. networkd 重启清掉了策略路由规则
3. main 路由表被改写
4. kubelet 客户端证书过期

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 终止失联实例，由伸缩组替换

```bash
# 演练模拟：在云平台终止 node-b、node-c、node-e 实例
```

2. 在失联节点上重启 networkd

```bash
systemctl restart systemd-networkd
```

3. 写入保留规则配置，重建 CNI 规则

```bash
# 在 node-b 的带外控制台逐台执行（演练模拟）
mkdir -p /etc/systemd/networkd.conf.d
printf '[Network]\nManageForeignRoutes=no\nManageForeignRoutingPolicyRules=no\n' > /etc/systemd/networkd.conf.d/10-keep-cni.conf
crictl stop $(crictl ps -q --name cni-agent)
# kubelet 重新拉起 cni-agent 后，由它重建策略路由规则
```

4. 把 systemd 包降回上一版本

```bash
apt-get install systemd=249.11-0ubuntu3.6 libsystemd0=249.11-0ubuntu3.6
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 云厂商可用区网络故障（不成立）：推翻依据：同一子网里新建的 node-a、node-f 正常；失联节点有统一的时间特征（06:00 后一小时内）和相同的升级记录，指向节点本地变化。何时再考虑：新老节点同时失联，或带外控制台显示网卡、链路异常。
- networkd 重启清掉了策略路由规则（成立）：ip rule 只剩 main 和 default，lookup local 随之消失；ip route get 显示发往本机地址的报文不走 local；升级与 networkd 重启时间吻合，配置保持默认的清除行为。
- main 路由表被改写（不成立）：推翻依据：main 表在修复前后完全一致。报文走错是因为在查 main 之前缺少了 lookup local 规则。何时再考虑：ip rule 完整，而 main 表缺少默认路由或子网路由。
- kubelet 客户端证书过期（不成立）：推翻依据：证书过期只影响 kubelet 与 API Server 的认证，不会让发往节点 IP 的 NodePort 请求失败，也不会改变 ip route get 的结果。何时再考虑：节点网络正常，kubelet 日志出现 x509 或 Unauthorized。

### 处置说明

- 终止失联实例，由伸缩组替换（不采用）：新节点启动时 networkd 早于 CNI 写入规则，看似恢复，但本地盘数据随实例删除而丢失，大规模替换还会造成调度与镜像拉取高峰。其余老节点在下一次升级时仍会出同样的问题。何时适用：节点无法登录、无法在节点内恢复，且本地盘没有需要保留的数据。
- 在失联节点上重启 networkd（不采用）：重启正是清除规则的触发点，再次重启不会恢复 CNI 规则；在健康节点上执行会把正常节点也打掉。何时适用：已写入保留外来规则的配置，并确认需要 networkd 重新应用自己的配置。
- 写入保留规则配置，重建 CNI 规则（有效）：先写配置再恢复，确保之后任何一次 networkd 重启都不再清除规则；配置在 networkd 下次启动时生效，不要为让它生效而重启 networkd。kubelet 按本地 Pod 规格重启 CNI 代理容器，不依赖与 API Server 的连接。同一配置还要下发到健康节点和节点镜像。原文的恢复方式是通过云 API 重启实例，本演练改为节点内恢复以便观察规则变化。
- 把 systemd 包降回上一版本（不采用）：降级同样会重启 systemd 组件，再清一次规则；还会让节点重新暴露在被补丁修复的安全问题之下。问题在默认的清除行为，而不是某个补丁版本本身。何时适用：新版本本身被证实有缺陷，且已确认降级过程不会触发同样的副作用。

### 证据解释

**查看节点就绪状态与创建时间**：Ready 为 Unknown 表示控制面已经收不到这些节点的心跳。失联的都是运行了较长时间的节点；当天新建的 node-a、node-f 正常，node-d 暂时正常。这种「老节点陆续出问题、新节点没事」的分布提示与节点上的运行时状态或定时任务有关，而不是共享网络。

**在 node-b 带外控制台查看 main 路由表**：main 表在修复前后完全相同，默认路由、子网路由和 Pod 路由都在。只看这张表会得出「路由正常」的结论。内核在查任何路由表之前，先按策略路由规则决定查哪张表，下一步要看规则。

**查看策略路由规则**：正常节点上，CNI 把 lookup local 从优先级 0 移到 100，并在前后插入自己的规则。node-b 上只剩 main 和 default 两条，lookup local 一并消失。没有 local 规则，内核就不会把发往本机地址的报文交给本机。

**询问内核如何处理发往本机地址的报文**：修复前，发往 node-b 自己地址的报文被当作普通目的地，从 ens5 送回网络；修复后命中 table local，交给本机。这条证据直接说明了「节点失联」的机制：kubelet 与 API Server 的回包、健康检查和 NodePort 流量都无法在本机终止。

**查看软件包升级记录与网络服务日志**：无人值守升级在 06:17 安装了 systemd 安全更新，安装过程重启了 systemd-networkd，时间与节点失联吻合。Ubuntu 的每日升级定时器在 06:00 后加随机延迟运行，所以各节点在一小时内陆续出问题。这项记录修复前后不变，它是原因的时间证据，不是状态复验。

**查看 networkd 对外来规则的处理配置**：两个选项都处于默认值 yes。按 systemd 手册，ManageForeignRoutingPolicyRules 为 yes 时，networkd 启动时会删除不由它配置的策略路由规则（protocol 为 kernel 的除外）。CNI 写入的规则对 networkd 来说就是「外来」规则。修复后增加了一个保留外来规则与路由的配置片段。

**从集群外请求 node-b 上的 NodePort 服务**：000 表示 3 秒内没有建立连接。修复后返回 200，这是业务层复验。同时确认 kubectl get nodes 中 node-b 回到 True，才说明控制面通信与业务流量都已恢复。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：ip-rule、route-get、journal。处置生效后重新检查：nodes、route-get、business。

### 查看节点就绪状态与创建时间

```bash
kubectl get nodes -o custom-columns='NAME:.metadata.name,READY:.status.conditions[?(@.type=="Ready")].status,CREATED:.metadata.creationTimestamp'
```

<details>
<summary>展开修复后观察</summary>

```text
NAME     READY   CREATED
node-a   True    2023-03-08T03:41:09Z
node-b   True    2023-01-26T02:10:44Z
node-c   True    2023-01-26T02:10:47Z
node-d   True    2023-01-26T02:10:51Z
node-e   True    2023-01-26T02:11:02Z
node-f   True    2023-03-08T06:34:20Z
```

</details>

### 询问内核如何处理发往本机地址的报文

```bash
ip route get 192.0.2.21
```

<details>
<summary>展开修复后观察</summary>

```text
local 192.0.2.21 dev lo table local src 192.0.2.21 uid 0
    cache <local>
```

</details>

### 从集群外请求 node-b 上的 NodePort 服务

```bash
curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://192.0.2.21:30080/healthz
```

<details>
<summary>展开修复后观察</summary>

```text
200
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 在 node-b 带外控制台查看 main 路由表

```text
default via 192.0.2.1 dev ens5 proto dhcp src 192.0.2.21 metric 100
192.0.2.0/24 dev ens5 proto kernel scope link src 192.0.2.21 metric 100
192.0.2.1 dev ens5 proto dhcp scope link src 192.0.2.21 metric 100
198.51.100.66 dev lxc5e1d scope link
198.51.100.71 dev lxc9a40 scope link
```

### 查看策略路由规则

```text
10:	from all fwmark 0x200/0xf00 lookup 2004
100:	from all lookup local
110:	from all to 198.51.100.64/26 lookup main
120:	from 198.51.100.64/26 lookup 11
32766:	from all lookup main
32767:	from all lookup default
```

### 查看软件包升级记录与网络服务日志

```text
Start-Date: 2023-03-08  06:17:40
Commandline: /usr/bin/unattended-upgrade
Upgrade: systemd:amd64 (249.11-0ubuntu3.6, 249.11-0ubuntu3.7), libsystemd0:amd64 (249.11-0ubuntu3.6, 249.11-0ubuntu3.7)
End-Date: 2023-03-08  06:17:52
Mar 08 06:17:49 node-b systemd[1]: Stopping Network Configuration...
Mar 08 06:17:49 node-b systemd[1]: systemd-networkd.service: Deactivated successfully.
Mar 08 06:17:49 node-b systemd[1]: Starting Network Configuration...
Mar 08 06:17:49 node-b systemd[1]: Started Network Configuration.
```

### 查看 networkd 对外来规则的处理配置

```text
# /etc/systemd/networkd.conf
[Network]
#ManageForeignRoutingPolicyRules=yes
#ManageForeignRoutes=yes
# /etc/systemd/networkd.conf.d/10-keep-cni.conf
[Network]
ManageForeignRoutes=no
ManageForeignRoutingPolicyRules=no
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：无人值守升级在 06:00 后的随机延迟窗口内安装 systemd 安全更新并重启 systemd-networkd。networkd 启动时删除了不由它配置的策略路由规则，其中包括 CNI 移到优先级 100 的 lookup local。节点不再把发往自身地址的报文当作本地流量，与控制面和外部的连接全部中断。

**机制**：内核按 ip rule 的优先级逐条匹配，再去对应路由表查路由。CNI 为让 Pod 流量走专用表，把 lookup local 从优先级 0 移到 100，并插入自己的规则。规则被清空后只剩 main 与 default，发往本机地址的报文命中 main 表的子网或默认路由，被送回网络。main 表本身没有变化，所以只看路由表会误判。

**预防**：在节点镜像和现网统一下发 ManageForeignRoutes=no、ManageForeignRoutingPolicyRules=no；关闭或分批控制会重启网络组件的自动升级；把「ip rule 中存在 lookup local」加入节点健康检查。新建和重启的节点不会复现该问题，回归测试要覆盖「运行中重启 networkd」。

**边界与反例**：反例：ip rule 完整而 ip route get 仍不走 local 时，应检查地址是否还在接口上；只有 Pod 流量异常而节点自身可达时，问题可能在 CNI 的 Pod 规则或专用路由表。systemd 版本不同，默认行为与可用选项不同：手册标注 ManageForeignRoutingPolicyRules 自 249 起提供。Datadog 的摘要复盘写的是删除路由，深度复盘的证据是策略路由规则，课程以深度复盘为准。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

规则存在就能保证本机地址被本地投递吗？

目标原为附加地址，同子网主地址保留，main 表和链路不变。无替代策略或额外本地路由。仅判断该 IPv4 地址的本地投递，规则与地址可独立变化。

| 组别 | local 表查询规则 | 接口上的目标地址 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 存在 | 仍在 | 可命中对应本地路由 | 规则把查询引向 local 表，接口地址产生的本地路由可用于交付本机。网络层可投递不代表应用端口一定监听。 | 核对接口地址、规则顺序、local 表项与该目的地址的路由查询结果。 |
| B | 存在 | 已移除 | 规则在，但目标不再本地 | 规则仅决定查询哪张表，不能凭空制造接口地址。目标地址移除后，相应自动本地路由也消失，需要继续匹配后续规则。 | 把接口地址与 local 表的目标主机路由对应，再检查最终路由类型。 |
| C | 缺失 | 仍在 | 地址仍在，却绕过 local 表 | 没有规则引导到 local 表时，地址存在也不能保证该目标按本地路由交付。main 表未变仍可出现行为变化。 | 对照接口地址、策略规则和目的路由结果，确认实际采用的表与类型。 |
| D | 缺失 | 已移除 | 规则与地址两项均不满足 | 两项缺失均可影响本地投递，只恢复规则不足以让已移除的地址重新出现。不能把所有影响都归给一个组件重启。 | 分别核对地址变更与规则变更的时间，再检查 local 表和最终目的路由。 |

</details>

## 独立复现与预检

前 3 条命令只读，可在任意由 systemd-networkd 管理的 Linux 上执行。复现步骤要求 systemd 249 或更高版本（ManageForeignRoutingPolicyRules 自该版本起提供），只能在专门新建、不承担任何网络服务、可通过虚拟化平台控制台登录的一次性虚拟机中执行：重启 networkd 会删除它不管理的全部策略路由规则，并短暂影响整机网络。不要在集群节点、共享主机或经 SSH 远程登录的机器上执行。第 4 条预检必须输出 PRECHECK-OK，否则停止。网络异常时在控制台执行清理；比对不一致或无法恢复时直接销毁虚拟机，不在原机上继续排障。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
systemctl --version | head -n 1
systemd-analyze cat-config systemd/networkd.conf | grep -n 'ManageForeignRoutingPolicyRules' || echo '未显式设置，使用默认值 yes'
ip rule show
# 以下仅限一次性离线虚拟机，在控制台的同一会话中执行。预检：只有默认 3 条规则，优先级 32100 与路由表 32100 未被使用，实验配置文件不存在
test "$(ip rule show | wc -l)" -eq 3 && ! ip rule show | grep -q '^32100:' && test -z "$(ip route show table 32100)" && test ! -e /etc/systemd/networkd.conf.d/90-atlas-lab.conf && echo PRECHECK-OK
B=$(mktemp -d /tmp/atlas-rule.XXXXXX) && ip rule show > "$B/before.txt" && { test -d /etc/systemd/networkd.conf.d && touch "$B/dir-existed"; true; } && sudo ip rule add from 198.51.100.0/24 lookup 32100 priority 32100 && ip rule show | grep '^32100:'
sudo systemctl restart systemd-networkd && sleep 2 && { ip rule show | grep '^32100:' || echo '规则 32100 已被 networkd 清除'; }
sudo mkdir -p /etc/systemd/networkd.conf.d && printf '[Network]\nManageForeignRoutingPolicyRules=no\n' | sudo tee /etc/systemd/networkd.conf.d/90-atlas-lab.conf
sudo ip rule add from 198.51.100.0/24 lookup 32100 priority 32100 && sudo systemctl restart systemd-networkd && sleep 2 && ip rule show | grep '^32100:'
```

预期与验证：只读部分说明当前是否显式设置了 ManageForeignRoutingPolicyRules（未设置时默认 yes）。复现部分：默认配置下重启 networkd 后，优先级 32100 的规则消失；写入 ManageForeignRoutingPolicyRules=no 后再重启，规则保留。实验只复现 networkd 的规则管理行为，不包含 CNI、云厂商实例替换和大规模节点。

## 清理

在同一控制台会话中依次执行：sudo ip rule del from 198.51.100.0/24 lookup 32100 priority 32100；sudo rm -f /etc/systemd/networkd.conf.d/90-atlas-lab.conf；test -e "$B/dir-existed" || sudo rmdir /etc/systemd/networkd.conf.d；sudo systemctl restart systemd-networkd；sleep 2；ip rule show | diff "$B/before.txt" - &amp;&amp; rm -r -- "$B"。只删除本次添加的规则和本次写入的文件；diff 有输出或网络未恢复时销毁虚拟机。预检未通过时没有任何写入，无需清理。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

公开复盘：原文事实：2023-03-08 06:00 UTC 起，Datadog 多个区域的 Ubuntu 22.04（systemd 249）节点在安装 systemd 安全补丁时重启 systemd-networkd，后者清除了 Cilium 写入的策略路由规则，节点失联；使用 systemd 245 的 Ubuntu 20.04 未受影响；新建和重启的节点不出现该问题。本演练沿用原文的日期、发行版和触发补丁包版本 249.11-0ubuntu3.7，升级前的版本号 249.11-0ubuntu3.6 为示意；单集群 6 个节点、CNI 代理名称、地址、规则编号和命令输出均为教学模拟，规则清单是简化示意，不是原文逐条复制。Kubernetes 版本原文未披露。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

事实日期：2023-03-08

适用环境：Ubuntu 22.04、systemd 249（触发补丁 249.11-0ubuntu3.7）、Cilium；Kubernetes 版本未披露；演练输出为教学模拟

- [Datadog：2023-03-08 多区域基础设施连通性事故](<https://www.datadoghq.com/blog/2023-03-08-multiregion-infrastructure-connectivity-issue/>)
- [Datadog Engineering：平台层影响的深度复盘](<https://www.datadoghq.com/blog/engineering/2023-03-08-deep-dive-into-platform-level-impact/>)
- [systemd 手册：networkd.conf](<https://www.freedesktop.org/software/systemd/man/latest/networkd.conf.html>)

## 关联课程与演练

- [route-nat](route-nat.md)
- [cni-ipam](cni-ipam.md)
- [veth-pair](veth-pair.md)
- [cni-fail](cni-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
