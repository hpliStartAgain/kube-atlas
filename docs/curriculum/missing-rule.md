<a id="清晨一批节点陆续失联"></a>

# 清晨一批节点接连失联，新补的节点却没事

## 现场问题

06:18 UTC 起，node-b、node-c、node-e 先后变为 NotReady，这些节点上的 Pod 都访问不到。node-a 和 06:34 自动补建的 node-f 正常。失联节点还能通过云平台的带外控制台登录，主机网卡是 UP。

影响：失联节点上的工作负载全部中断，控制面联系不上这些节点的 kubelet。自动伸缩已经开始用新节点替换失联实例，本地盘上的数据会随实例删除一起丢失。

<details>
<summary>看案情提要</summary>

06:18 UTC 起，3 个运行了 41 天的老节点接连 NotReady，06:34 新补的节点却正常。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/missing-rule) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

<a id="查看节点就绪状态与创建时间"></a>

### 看节点就绪状态和创建时间

```bash
kubectl get nodes -o custom-columns='NAME:.metadata.name,READY:.status.conditions[?(@.type=="Ready")].status,CREATED:.metadata.creationTimestamp'
```

<details>
<summary>看检查线索</summary>

按 NAME 对照 READY 和 CREATED，观察异常是否集中在某一批创建的节点。READY 是 Ready 条件的状态，Unknown 表示控制面无法确认当前就绪情况，CREATED 则是对象创建时间。这里没有故障发生时刻，判断是否先后失联还需查条件变更时间或监控历史。

</details>

<details>
<summary>看当时的原始输出</summary>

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

<a id="在-node-b-带外控制台查看-main-路由表"></a>

### 在 node-b 控制台看 main 路由表

```bash
ip route show table main
```

<details>
<summary>看检查线索</summary>

把 main 表里的默认路由、节点子网路由和指向 lxc 接口的 Pod 路由分开读，核对目的网段、下一跳和设备。表项存在不代表本次报文一定使用它，策略路由规则会决定先查哪张表，实际选择需另看规则和目的路由查询。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
default via 192.0.2.1 dev ens5 proto dhcp src 192.0.2.21 metric 100
192.0.2.0/24 dev ens5 proto kernel scope link src 192.0.2.21 metric 100
192.0.2.1 dev ens5 proto dhcp scope link src 192.0.2.21 metric 100
198.51.100.66 dev lxc5e1d scope link
198.51.100.71 dev lxc9a40 scope link
```

</details>

<a id="查看策略路由规则"></a>

### 看策略路由规则

```bash
ip rule show
```

<details>
<summary>看检查线索</summary>

行首数字是优先级，数值越小越先检查，后面的 from、to、fwmark 是匹配条件，lookup 指定要查的路由表。沿顺序找出哪些规则适用于目标报文，再与这个节点的 CNI 规则基线比较。Linux 的默认规则可作参照，CNI 可能调整 local 表的位置，不能只按默认编号判断缺失。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
32766:	from all lookup main
32767:	from all lookup default
```

</details>

<a id="询问内核如何处理发往本机地址的报文"></a>

### 问内核怎么处理发往本机的报文

```bash
ip route get 192.0.2.21
```

<details>
<summary>看检查线索</summary>

对照结果中的路由类型、dev、table 和 src，分清查询选择的是本地投递还是经接口转发。命令没有指定入接口，显示的是本机发起查询时的路由选择，不能直接代表外部报文入站的全部处理。若要追查入站流量，还需带上对应的源地址、入接口和标记核对。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
192.0.2.21 dev ens5 src 192.0.2.21 uid 0
    cache
```

</details>

<a id="查看软件包升级记录与网络服务日志"></a>

### 查升级记录和 networkd 日志

```bash
grep -A3 'Start-Date: 2023-03-08' /var/log/apt/history.log; journalctl -u systemd-networkd --since '2023-03-08 06:00' --no-pager | tail -4
```

<details>
<summary>看检查线索</summary>

在 apt 记录里找 Start-Date、End-Date 和 Upgrade，再把 networkd 的停止、启动日志放进同一时间窗。比较节点异常时间之前，先确认日志使用的时区。时间接近只能建立关联，哪些规则曾被修改还需其他记录，这段历史也不能用来判断当前是否恢复。

</details>

<details>
<summary>看当时的原始输出</summary>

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

<a id="查看-networkd-对外来规则的处理配置"></a>

### 看 networkd 怎么处理外来规则

```bash
systemd-analyze cat-config systemd/networkd.conf | grep -E '^# /|^\[|Foreign'
```

<details>
<summary>看检查线索</summary>

按 # / 后的文件路径区分配置来源，找出未被注释的 ManageForeignRoutingPolicyRules 和 ManageForeignRoutes 设置。注释行不生效，默认行为需核对本机 systemd 版本的手册，不能只凭注释认定。cat-config 展示的是磁盘配置，是否已被当前进程加载还要另查。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
# /etc/systemd/networkd.conf
[Network]
#ManageForeignRoutingPolicyRules=yes
#ManageForeignRoutes=yes
```

</details>

<a id="从集群外请求-node-b-上的-nodeport-服务"></a>

### 从集群外请求 node-b 上的 NodePort

```bash
curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://192.0.2.21:30080/healthz
```

<details>
<summary>看检查线索</summary>

记录这次 NodePort 请求的状态码，和同一时段的节点状态分开判断。200 表示这次请求收到成功响应，000 表示没有拿到 HTTP 状态码，不能据此分清连接失败或等待响应失败。命令没有打印 curl 的退出码和分段耗时，定位失败阶段需要另查。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
000
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 云厂商可用区网络故障
2. networkd 重启清掉了策略路由规则
3. main 路由表被其他程序改写
4. kubelet 客户端证书过期

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 终止失联实例，交给伸缩组替换

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
# 演练模拟：在云平台终止 node-b、node-c、node-e 实例
```

</details>

2. 在失联节点上重启 networkd

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
systemctl restart systemd-networkd
```

</details>

3. 写入保留规则配置，重建 CNI 规则

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
# 在 node-b 的带外控制台逐台执行（演练模拟）
mkdir -p /etc/systemd/networkd.conf.d
printf '[Network]\nManageForeignRoutes=no\nManageForeignRoutingPolicyRules=no\n' > /etc/systemd/networkd.conf.d/10-keep-cni.conf
crictl stop $(crictl ps -q --name cni-agent)
# kubelet 重新拉起 cni-agent 后，由它重建策略路由规则
```

</details>

4. 把 systemd 包降回上一版本

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
apt-get install systemd=249.11-0ubuntu3.6 libsystemd0=249.11-0ubuntu3.6
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 云厂商可用区网络故障（不成立）：三台失联节点都属于较早创建的一批，而当天新建的 node-a、node-f 正常。node-b 的升级和 networkd 重启日志给出了本地变更线索，值得先查，但这种分布本身排除不了共享网络问题。其他失联节点还要独立核对规则与日志，可用区网络则需平台侧证据。
- networkd 重启清掉了策略路由规则（成立）：node-b 的 ip rule 只剩 main 和 default，本机目的路由查询也没有选中 local。升级与 networkd 重启发生在同一分钟，符合本案给定的规则清除机制。配置是否已被当时进程采用，以及入站报文实际受影响的位置，仍需版本配置记录与对应流向的观察。
- main 路由表被其他程序改写（不成立）：给出的 main 表前后相同，缺少它被改写的直接证据，规则列表和本机查询结果反而发生了变化。策略规则决定查哪张表，表项完整不代表每种报文都会使用它。若规则适用且 main 表确有缺项，再沿路由表变更查。
- kubelet 客户端证书过期（不成立）：kubelet 证书问题解释不了这里的策略规则变化，也不能单独解释外部 NodePort 失败，因此不是当前最吻合的解释。证书状态没有在这些输出里展示，不能据此宣布它正常。节点网络路径核对后，若 kubelet 日志出现 x509 或认证错误，再查证书。

### 处置说明

- 终止失联实例，交给伸缩组替换（不采用）：替换节点可能恢复服务，但会删除实例上的本地盘数据，批量替换还会增加调度和镜像拉取压力。本案把新节点的启动时序与老节点升级时的状态区别作为背景，不能保证任意新节点都避开问题。只有无法在节点内恢复、数据保留条件已确认时，再评估替换，并继续处理其余节点的规则风险。
- 在失联节点上重启 networkd（不采用）：在本案给定的默认管理行为下，重启 networkd 可能再次清理外来规则，不会自动重建 CNI 规则。健康节点也可能受影响。确需重读网络配置时，要先确认保留规则设置、带外恢复能力与实际加载结果，再评估重启。
- 写入保留规则配置，重建 CNI 规则（有效）：先写保留外来规则的配置，再让 CNI 代理重建规则，分别处理后续清除风险和当前缺失。磁盘配置要在 networkd 重新读取后才生效，不要为了应用它贸然重启网络服务。本案假设 kubelet 保有可用于恢复 CNI 代理的本地 Pod 规格，实际需确认该恢复条件。同一配置还需评估下发到健康节点和节点镜像。原复盘通过云 API 重启实例恢复，本演练采用节点内恢复以便观察。
- 把 systemd 包降回上一版本（不采用）：降级可能触发组件重启，也会失去新补丁提供的修复，不能仅凭升级与故障同一时刻就认定补丁代码有缺陷。本案采用的是 networkd 管理外来规则的行为机制。只有另有证据定位到版本缺陷，并评估降级的网络与安全影响后，再考虑这条路径。

### 证据解释

**看节点就绪状态和创建时间**：按 NAME 对照 READY 和 CREATED，观察异常是否集中在某一批创建的节点。READY 是 Ready 条件的状态，Unknown 表示控制面无法确认当前就绪情况，CREATED 则是对象创建时间。这里没有故障发生时刻，判断是否先后失联还需查条件变更时间或监控历史。

**在 node-b 控制台看 main 路由表**：把 main 表里的默认路由、节点子网路由和指向 lxc 接口的 Pod 路由分开读，核对目的网段、下一跳和设备。表项存在不代表本次报文一定使用它，策略路由规则会决定先查哪张表，实际选择需另看规则和目的路由查询。

**看策略路由规则**：行首数字是优先级，数值越小越先检查，后面的 from、to、fwmark 是匹配条件，lookup 指定要查的路由表。沿顺序找出哪些规则适用于目标报文，再与这个节点的 CNI 规则基线比较。Linux 的默认规则可作参照，CNI 可能调整 local 表的位置，不能只按默认编号判断缺失。

**问内核怎么处理发往本机的报文**：对照结果中的路由类型、dev、table 和 src，分清查询选择的是本地投递还是经接口转发。命令没有指定入接口，显示的是本机发起查询时的路由选择，不能直接代表外部报文入站的全部处理。若要追查入站流量，还需带上对应的源地址、入接口和标记核对。

**查升级记录和 networkd 日志**：在 apt 记录里找 Start-Date、End-Date 和 Upgrade，再把 networkd 的停止、启动日志放进同一时间窗。比较节点异常时间之前，先确认日志使用的时区。时间接近只能建立关联，哪些规则曾被修改还需其他记录，这段历史也不能用来判断当前是否恢复。

**看 networkd 怎么处理外来规则**：按 # / 后的文件路径区分配置来源，找出未被注释的 ManageForeignRoutingPolicyRules 和 ManageForeignRoutes 设置。注释行不生效，默认行为需核对本机 systemd 版本的手册，不能只凭注释认定。cat-config 展示的是磁盘配置，是否已被当前进程加载还要另查。

**从集群外请求 node-b 上的 NodePort**：记录这次 NodePort 请求的状态码，和同一时段的节点状态分开判断。200 表示这次请求收到成功响应，000 表示没有拿到 HTTP 状态码，不能据此分清连接失败或等待响应失败。命令没有打印 curl 的退出码和分段耗时，定位失败阶段需要另查。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：本案以无人值守升级触发 systemd-networkd 重启、清除 CNI 策略路由规则作为故障机制，其中包括被挪到优先级 100 的 lookup local。node-b 的规则列表、本机目的路由结果和升级日志支持这个解释。三台节点同时属于受影响的一批是场景背景，不能用 node-b 一台的采样替代其余节点的检查。

**机制**：内核按策略路由规则的优先级和匹配条件选择路由表。本案给定 CNI 把 lookup local 从优先级 0 挪到 100，并插入 Pod 流量使用的规则。规则被清除后，本机地址的路由选择也可能变化，即使 main 表本身没变。

node-b 的 main 表前后相同，ip rule 从仅剩 main、default 变为包含 CNI 规则和 lookup local。本机执行 ip route get 192.0.2.21，修复前显示 dev ens5，修复后显示 local、dev lo、table local，证明这次本机查询的选择发生了变化。命令没有指定源、入接口或标记，它不能直接证明入站 NodePort、kubelet 回包和健康检查的全部路径。实际需要按流向补查适用规则和路由，配合接口上的收发记录。

apt 记录显示 06:17 安装 systemd 安全更新，同一分钟 networkd 停止后启动。这为触发时序提供线索，配置输出则展示了磁盘上的注释默认项与后来新增的设置。实际默认值要结合 systemd 249 的版本说明，是否已加载还需进程与配置生效记录。06:00 后带随机延迟的升级时序和其他节点受影响的经过属于案例给定背景。

复验里，节点 Ready 条件都为 True，本机路由查询命中 local，外部对 node-b 的 NodePort 请求返回 200。这分别证明查询时的节点条件、本机路由选择和这一次外部请求。覆盖其他节点与业务流向，需要各自的复验，不能由一次成功外推整个网络。

**预防**：按节点实际的 systemd 版本评估并配置 ManageForeignRoutes=no、ManageForeignRoutingPolicyRules=no，确认磁盘配置与加载状态。会重启网络组件的升级应分批进行，并保留带外恢复入口。健康检查可以核对适用的 local 查询规则，但仍需真实流量验证。原事故中新建和重启过的节点没有复现，回归还应覆盖运行中重启 networkd。

**边界与反例**：目的路由查询只回答给定查询条件下的选择，现场需区分本机发起、入站与转发报文。规则完整仍不走 local 时，再核对接口地址、源、入接口和标记。只有 Pod 流量异常时，还应查 CNI 的专用表。ManageForeignRoutingPolicyRules 从 systemd 249 起提供，不同版本的默认行为需核对。原摘要复盘写删除路由，深度复盘给出的关键证据是策略规则，本案据后者组织机制。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 外部客户端 | 目的地址在哪个接口上 |
| 节点网卡 ens5 | 链路和地址分开看 |
| 策略路由规则 | 按优先级找下一张表 |
| local 路由表 | 目标有无本地类型路由 |
| Pod 网络空间 | 节点和 Pod 流量怎么分 |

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

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：看策略路由规则、问内核怎么处理发往本机的报文、查升级记录和 networkd 日志。处置生效后重新检查：看节点就绪状态和创建时间、问内核怎么处理发往本机的报文、从集群外请求 node-b 上的 NodePort。

<a id="查看节点就绪状态与创建时间-1"></a>

### 看节点就绪状态和创建时间

```bash
kubectl get nodes -o custom-columns='NAME:.metadata.name,READY:.status.conditions[?(@.type=="Ready")].status,CREATED:.metadata.creationTimestamp'
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME     READY   CREATED
node-a   True    2023-03-08T03:41:09Z
node-b   True    2023-01-26T02:10:44Z
node-c   True    2023-01-26T02:10:47Z
node-d   True    2023-01-26T02:10:51Z
node-e   True    2023-01-26T02:11:02Z
node-f   True    2023-03-08T06:34:20Z
```

按 NAME 对照 READY 和 CREATED，观察异常是否集中在某一批创建的节点。READY 是 Ready 条件的状态，Unknown 表示控制面无法确认当前就绪情况，CREATED 则是对象创建时间。这里没有故障发生时刻，判断是否先后失联还需查条件变更时间或监控历史。

</details>

<a id="询问内核如何处理发往本机地址的报文-1"></a>

### 问内核怎么处理发往本机的报文

```bash
ip route get 192.0.2.21
```

<details>
<summary>看修复后输出与读法</summary>

```text
local 192.0.2.21 dev lo table local src 192.0.2.21 uid 0
    cache <local>
```

对照结果中的路由类型、dev、table 和 src，分清查询选择的是本地投递还是经接口转发。命令没有指定入接口，显示的是本机发起查询时的路由选择，不能直接代表外部报文入站的全部处理。若要追查入站流量，还需带上对应的源地址、入接口和标记核对。

</details>

<a id="从集群外请求-node-b-上的-nodeport-服务-1"></a>

### 从集群外请求 node-b 上的 NodePort

```bash
curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://192.0.2.21:30080/healthz
```

<details>
<summary>看修复后输出与读法</summary>

```text
200
```

记录这次 NodePort 请求的状态码，和同一时段的节点状态分开判断。200 表示这次请求收到成功响应，000 表示没有拿到 HTTP 状态码，不能据此分清连接失败或等待响应失败。命令没有打印 curl 的退出码和分段耗时，定位失败阶段需要另查。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

<a id="在-node-b-带外控制台查看-main-路由表-1"></a>

### 在 node-b 控制台看 main 路由表

```bash
ip route show table main
```

<details>
<summary>看修复后输出与读法</summary>

```text
default via 192.0.2.1 dev ens5 proto dhcp src 192.0.2.21 metric 100
192.0.2.0/24 dev ens5 proto kernel scope link src 192.0.2.21 metric 100
192.0.2.1 dev ens5 proto dhcp scope link src 192.0.2.21 metric 100
198.51.100.66 dev lxc5e1d scope link
198.51.100.71 dev lxc9a40 scope link
```

把 main 表里的默认路由、节点子网路由和指向 lxc 接口的 Pod 路由分开读，核对目的网段、下一跳和设备。表项存在不代表本次报文一定使用它，策略路由规则会决定先查哪张表，实际选择需另看规则和目的路由查询。

</details>

<a id="查看策略路由规则-1"></a>

### 看策略路由规则

```bash
ip rule show
```

<details>
<summary>看修复后输出与读法</summary>

```text
10:	from all fwmark 0x200/0xf00 lookup 2004
100:	from all lookup local
110:	from all to 198.51.100.64/26 lookup main
120:	from 198.51.100.64/26 lookup 11
32766:	from all lookup main
32767:	from all lookup default
```

行首数字是优先级，数值越小越先检查，后面的 from、to、fwmark 是匹配条件，lookup 指定要查的路由表。沿顺序找出哪些规则适用于目标报文，再与这个节点的 CNI 规则基线比较。Linux 的默认规则可作参照，CNI 可能调整 local 表的位置，不能只按默认编号判断缺失。

</details>

<a id="查看软件包升级记录与网络服务日志-1"></a>

### 查升级记录和 networkd 日志

```bash
grep -A3 'Start-Date: 2023-03-08' /var/log/apt/history.log; journalctl -u systemd-networkd --since '2023-03-08 06:00' --no-pager | tail -4
```

<details>
<summary>看修复后输出与读法</summary>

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

在 apt 记录里找 Start-Date、End-Date 和 Upgrade，再把 networkd 的停止、启动日志放进同一时间窗。比较节点异常时间之前，先确认日志使用的时区。时间接近只能建立关联，哪些规则曾被修改还需其他记录，这段历史也不能用来判断当前是否恢复。

</details>

<a id="查看-networkd-对外来规则的处理配置-1"></a>

### 看 networkd 怎么处理外来规则

```bash
systemd-analyze cat-config systemd/networkd.conf | grep -E '^# /|^\[|Foreign'
```

<details>
<summary>看修复后输出与读法</summary>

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

按 # / 后的文件路径区分配置来源，找出未被注释的 ManageForeignRoutingPolicyRules 和 ManageForeignRoutes 设置。注释行不生效，默认行为需核对本机 systemd 版本的手册，不能只凭注释认定。cat-config 展示的是磁盘配置，是否已被当前进程加载还要另查。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

规则还在，就能保证本机地址被本地投递吗？

目标原本是附加地址，同子网的主地址保留，main 表和链路不变，没有替代策略或额外的本地路由。只判断这个 IPv4 地址能否本地投递，规则和地址可以分别变化。

| 组别 | local 表查询规则 | 接口上的目标地址 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 存在 | 仍在 | 命中对应的本地路由 | 规则把查询引到 local 表，接口地址生成的本地路由可以把报文交给本机。网络层能投递，不代表应用端口一定在监听。 | 核对接口地址、规则顺序、local 表项，以及这个目的地址的路由查询结果。 |
| B | 存在 | 已移除 | 规则还在，目标已不算本地 | 规则只决定查哪张表，变不出接口地址。目标地址移除后，对应的自动本地路由也没了，查询会继续匹配后面的规则。 | 把接口地址和 local 表里的目标主机路由一一对上，再看最终的路由类型。 |
| C | 缺失 | 仍在 | 地址还在，却绕过了 local 表 | 没有规则把查询引到 local 表，地址还在也不保证按本地路由交付。main 表没变，行为照样可能变。 | 对照接口地址、策略规则和目的路由结果，确认实际用的是哪张表、哪种路由类型。 |
| D | 缺失 | 已移除 | 规则和地址都不满足 | 两项缺失都会影响本地投递。只恢复规则，被移除的地址也不会回来。不能把所有影响都算到一次组件重启头上。 | 分别核对地址变更和规则变更的时间，再检查 local 表和最终的目的路由。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

前 3 条命令只读，可以在任何由 systemd-networkd 管理的 Linux 上执行。复现步骤要求 systemd 249 或更高版本（ManageForeignRoutingPolicyRules 从这个版本开始提供），而且只能在专门新建的一次性虚拟机里做：这台虚拟机不承担任何网络服务，可以通过虚拟化平台的控制台登录。重启 networkd 会删除它不管理的全部策略路由规则，整机网络也会短暂受影响。不要在集群节点、共享主机或经 SSH 远程登录的机器上执行。第 4 条预检必须输出 PRECHECK-OK，否则停止。网络出现异常时，在控制台执行清理。比对不一致或者恢复不了，直接销毁虚拟机，不要在原机上继续排障。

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

预期与验证：只读部分能看出当前有没有显式设置 ManageForeignRoutingPolicyRules（没设置时默认为 yes）。复现部分：默认配置下重启 networkd，优先级 32100 的规则会消失。写入 ManageForeignRoutingPolicyRules=no 后再重启，规则会保留下来。实验只复现 networkd 的规则管理行为，不涉及 CNI、云厂商的实例替换和大规模节点。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一控制台会话中依次执行：sudo ip rule del from 198.51.100.0/24 lookup 32100 priority 32100；sudo rm -f /etc/systemd/networkd.conf.d/90-atlas-lab.conf；test -e "$B/dir-existed" || sudo rmdir /etc/systemd/networkd.conf.d；sudo systemctl restart systemd-networkd；sleep 2；ip rule show | diff "$B/before.txt" - &amp;&amp; rm -r -- "$B"。只删除本次添加的规则和本次写入的文件；diff 有输出或网络未恢复时销毁虚拟机。预检未通过时没有任何写入，无需清理。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

公开复盘：原复盘写明的事实：2023-03-08 06:00 UTC 起，Datadog 多个区域的 Ubuntu 22.04（systemd 249）节点在安装 systemd 安全补丁时重启了 systemd-networkd，networkd 清除了 Cilium 写入的策略路由规则，节点因此失联。使用 systemd 245 的 Ubuntu 20.04 没有受影响，新建和重启过的节点也不出现这个问题。

本演练沿用原文的日期、发行版和触发补丁的包版本 249.11-0ubuntu3.7。升级前的版本号 249.11-0ubuntu3.6 是示意。单集群 6 个节点、CNI 代理名称、地址、规则编号和命令输出都是教学模拟，规则清单是简化示意，不是逐条照抄原文。原文没有披露 Kubernetes 版本。

实验命令没有经课程作者在主机或集群上执行，属于未实测步骤。预期结果按官方文档与机制推演，实际输出以读者环境为准。

内容修订：1。

事实日期：2023-03-08

适用环境：Ubuntu 22.04、systemd 249（触发补丁 249.11-0ubuntu3.7）、Cilium；Kubernetes 版本未披露；演练输出为教学模拟

- [Datadog：2023-03-08 多区域基础设施连通性事故](<https://www.datadoghq.com/blog/2023-03-08-multiregion-infrastructure-connectivity-issue/>)
- [Datadog Engineering：平台层影响的深度复盘](<https://www.datadoghq.com/blog/engineering/2023-03-08-deep-dive-into-platform-level-impact/>)
- [systemd 手册：networkd.conf](<https://www.freedesktop.org/software/systemd/man/latest/networkd.conf.html>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [后端回包了，客户端为什么还在等？](route-nat.md)
- [ADD 失败后，地址还占着吗？](cni-ipam.md)
- [沿一对 veth 查收发方向](veth-pair.md)
- [扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md)

</details>

上一篇：[多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md) · 下一篇：[偶尔有请求正好多等 5 秒](dns-delay.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
