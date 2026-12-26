<a id="清晨一批节点陆续失联"></a>

# 清晨一批节点接连失联，新补的节点却没事

## 现场问题

06:18 UTC 起，node-b、node-c、node-e 先后变成 NotReady，这些节点上的 Pod 都访问不到。node-a 和 06:34 自动补建的 node-f 正常。失联节点还能从云平台的带外控制台登录，主机网卡是 UP。

影响：失联节点上的工作负载全部中断，控制面联系不上这些节点的 kubelet。自动伸缩已经在用新节点替换失联实例，本地盘上的数据会随实例删除一起丢掉。

<details>
<summary>看案情提要</summary>

06:18 UTC 起，3 个跑了 41 天的老节点接连 NotReady，06:34 新补的节点却正常。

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

按 NAME 对 READY 和 CREATED，看出问题的是不是同一批建的节点。Unknown 是控制面联系不上它，不知道它现在什么状态。这里看不出出事的时刻。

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

分开读默认路由、节点子网路由和指向 lxc 的 Pod 路由。表里有这条路由，不等于报文一定会查这张表。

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

行首数字是优先级，越小越先查；后面是匹配条件，lookup 是要查哪张表。拿它和一台正常节点的规则比一比。CNI 可能挪过 local 的位置，别只按 Linux 默认编号判断少了什么。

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

看结果里的路由类型、dev、table 和 src，分清是交给本机，还是从网卡送出去。没指定入接口，这是本机发起时的选路。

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

在 apt 记录里找 Start-Date、End-Date 和 Upgrade，再把 networkd 停止、启动的日志放到同一个时间窗里。先看清日志用的是哪个时区。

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

按 # / 后面的路径分清配置来自哪个文件，找没被注释掉的那两项 ManageForeign 设置。注释行不生效，默认值要查这个 systemd 版本的手册。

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

记下这次 NodePort 请求的状态码。000 是没拿到状态码，连不上和等不到响应都会这样。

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

- 云厂商可用区网络故障（不成立）：好几台节点同时失联，第一反应常是云厂商网络出了事。可失联的三台都是较早建的一批，当天新建的 node-a、node-f 好好的，node-b 上还有升级和 networkd 重启的日志，本地变更更可疑。
- networkd 重启清掉了策略路由规则（成立）：node-b 的 ip rule 只剩 main 和 default，本机查目的路由也没选中 local。升级和 networkd 重启在同一分钟，和本案给定的规则清除机制对得上。
- main 路由表被其他程序改写（不成立）：路由不对，最直观的是去看 main 表被谁改了。可 main 表前后一模一样，变了的是规则列表和本机的查询结果。规则决定查哪张表，表再完整，规则没了也用不上。
- kubelet 客户端证书过期（不成立）：节点 NotReady，kubelet 证书过期是常见原因。可证书问题解释不了策略规则的变化，也解释不了外部 NodePort 一起失败；网络理清以后，kubelet 日志里要是出现 x509 或认证错误，再查证书。

### 处置说明

- 终止失联实例，交给伸缩组替换（不采用）：伸缩组已经在替换了，顺手把失联实例都终止掉，看着恢复最快。可本地盘上的数据会跟着没了，批量替换还会给调度和镜像拉取加压。新节点没出事是因为启动时序不同，下次升级照样可能被清，规则风险一点没少。
- 在失联节点上重启 networkd（不采用）：网络配置乱了，重启 networkd 让它重新来一遍，是常见的思路。可在默认的管理行为下，重启可能再清一遍外来规则，CNI 的规则不会自己长回来；在健康节点上这么做，还会把它们也拖下水。
- 写入保留规则配置，重建 CNI 规则（有效）：先写保留外来规则的配置，再让 CNI 代理重建规则：前者防着以后再被清，后者补上眼下缺的。磁盘配置要等 networkd 重新读取才生效，别为了让它生效去重启网络服务。同一份配置也要评估下发到健康节点和节点镜像。
- 把 systemd 包降回上一版本（不采用）：升级一装就出事，退回上一版看着顺理成章。可降级也可能触发组件重启，规则照样被清，还丢掉了安全补丁。出事的是 networkd 管理外来规则的默认行为，补丁和故障赶在同一分钟，不等于补丁代码有缺陷。

### 证据解释

**看节点就绪状态和创建时间**：按 NAME 对 READY 和 CREATED，看出问题的是不是同一批建的节点。Unknown 是控制面联系不上它，不知道它现在什么状态。这里看不出出事的时刻。

**在 node-b 控制台看 main 路由表**：分开读默认路由、节点子网路由和指向 lxc 的 Pod 路由。表里有这条路由，不等于报文一定会查这张表。

**看策略路由规则**：行首数字是优先级，越小越先查；后面是匹配条件，lookup 是要查哪张表。拿它和一台正常节点的规则比一比。CNI 可能挪过 local 的位置，别只按 Linux 默认编号判断少了什么。

**问内核怎么处理发往本机的报文**：看结果里的路由类型、dev、table 和 src，分清是交给本机，还是从网卡送出去。没指定入接口，这是本机发起时的选路。

**查升级记录和 networkd 日志**：在 apt 记录里找 Start-Date、End-Date 和 Upgrade，再把 networkd 停止、启动的日志放到同一个时间窗里。先看清日志用的是哪个时区。

**看 networkd 怎么处理外来规则**：按 # / 后面的路径分清配置来自哪个文件，找没被注释掉的那两项 ManageForeign 设置。注释行不生效，默认值要查这个 systemd 版本的手册。

**从集群外请求 node-b 上的 NodePort**：记下这次 NodePort 请求的状态码。000 是没拿到状态码，连不上和等不到响应都会这样。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：06:17 无人值守升级装了 systemd 的安全更新，同一分钟 systemd-networkd 停止又启动。networkd 默认会接管它不认识的策略路由规则，重启时把 CNI 写进去的规则清掉了，其中就有被挪到优先级 100 的 lookup local。发往本机地址的报文找不到 local 表，按 main 表从 ens5 送了出去，节点就这样失联了。

**机制**：内核选路分两步：先按策略路由规则的优先级挑一张表，再在那张表里找路由。默认的第一条规则是优先级 0 的 lookup local，本机地址都靠它命中。本案给定 CNI 把这条挪到了优先级 100，前面插入 Pod 流量专用的规则。这套规则全是 CNI 写的，在 networkd 眼里都是「外来」的。

networkd 在默认行为下会管理外来的路由和规则。06:17 升级触发它重启，它把不认识的规则统统清掉，只剩 main 和 default。lookup local 也在其中，于是发往本机地址的报文直接查到 main 表，从网卡送走。node-b 上 ip route get 192.0.2.21 显示的就是 dev ens5，而 main 表本身一条没动。kubelet 的回包、外部打到 NodePort 的请求和健康检查都要用到本机地址，节点就成了 NotReady、外面也连不上。较早建的三台都经历了这次升级重启，当天新建的 node-a、node-f 启动时序不同，没有受影响。

处置分两步。先写 ManageForeignRoutes=no、ManageForeignRoutingPolicyRules=no，让 networkd 以后别再碰外来规则；再让 CNI 代理把规则重建出来。修完后 ip rule 恢复了 CNI 规则和 lookup local，同一条查询变成 local、dev lo、table local，节点 Ready 条件都是 True，外部对 node-b 的 NodePort 请求返回 200。

唯一要留心的是，ip route get 只回答这一组查询条件下的选路，它没指定源、入接口和标记，入站 NodePort 和 kubelet 回包要按各自的流向再补查。

**预防**：按节点实际的 systemd 版本配置 ManageForeignRoutes=no、ManageForeignRoutingPolicyRules=no，磁盘配置和加载状态都要看。会重启网络组件的升级分批做，留好带外恢复入口。回归测试覆盖运行中重启 networkd 的情形，原事故里新建和重启过的节点都没复现。

**边界与反例**：ip route get 只回答给定查询条件下的选路，本机发起、入站和转发的报文要分开看。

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

按 NAME 对 READY 和 CREATED，看出问题的是不是同一批建的节点。Unknown 是控制面联系不上它，不知道它现在什么状态。这里看不出出事的时刻。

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

看结果里的路由类型、dev、table 和 src，分清是交给本机，还是从网卡送出去。没指定入接口，这是本机发起时的选路。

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

记下这次 NodePort 请求的状态码。000 是没拿到状态码，连不上和等不到响应都会这样。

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

分开读默认路由、节点子网路由和指向 lxc 的 Pod 路由。表里有这条路由，不等于报文一定会查这张表。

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

行首数字是优先级，越小越先查；后面是匹配条件，lookup 是要查哪张表。拿它和一台正常节点的规则比一比。CNI 可能挪过 local 的位置，别只按 Linux 默认编号判断少了什么。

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

在 apt 记录里找 Start-Date、End-Date 和 Upgrade，再把 networkd 停止、启动的日志放到同一个时间窗里。先看清日志用的是哪个时区。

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

按 # / 后面的路径分清配置来自哪个文件，找没被注释掉的那两项 ManageForeign 设置。注释行不生效，默认值要查这个 systemd 版本的手册。

</details>

</details>

<details>
<summary>补充说明</summary>

三台节点都属于受影响的一批，这是场景背景。实际只采了 node-b 一台，其余节点还得各自检查。云厂商可用区网络问题要靠平台侧证据排除。配置输出展示的是磁盘上被注释的默认项和新加的设置；实际默认值看 systemd 249 的版本说明，是否已加载看进程和配置生效记录。ManageForeignRoutingPolicyRules 从 systemd 249 起提供，不同版本的默认行为按版本查。06:00 后带随机延迟的升级时序和其他节点的经过，属于案例给定的背景。本案假设 kubelet 手里有能拉起 CNI 代理的本地 Pod 规格，现场要先查清有没有这个条件。原复盘是通过云 API 重启实例恢复的，本演练改用节点内恢复，方便观察。终止实例只在节点内实在恢复不了、数据保留条件也查清时才考虑。确实要重读网络配置，先写好保留规则的设置、备好带外恢复手段。另有证据定位到版本缺陷、也评估过降级影响时，才考虑降级。复验的三样分别证明查询时的节点条件、本机路由选择和这一次外部请求，其他节点和别的流向要各自复验。健康检查可以顺带看 local 规则在不在，但还得有真实流量验证。规则完整却仍不走 local 时，再查接口地址、源、入接口和标记；只有 Pod 流量异常时，查 CNI 的专用表。证书状态这些输出里没展示。原复盘的摘要版写的是删除路由，深度复盘给出的关键证据是策略规则，本案按后者组织机制。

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
| C | 缺失 | 仍在 | 地址还在，却绕过了 local 表 | 没有规则把查询引到 local 表，地址还在，也可能不按本地路由交付。main 表没变，行为照样可能变。 | 对照接口地址、策略规则和目的路由结果，确认实际用的是哪张表、哪种路由类型。 |
| D | 缺失 | 已移除 | 规则和地址都不满足 | 两项缺失都会影响本地投递。只恢复规则，被移除的地址也不会回来。别把所有影响都算到一次组件重启头上。 | 分别核对地址变更和规则变更的时间，再检查 local 表和最终的目的路由。 |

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

- [路由与 NAT：让容器走出这台机器](route-nat.md)
- [CNI：Pod 的网络是谁接的](cni-ipam.md)
- [Network Namespace 与 veth：给容器接出第一根网线](veth-pair.md)
- [扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md)

</details>

上一篇：[多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md) · 下一篇：[偶尔有请求正好多等 5 秒](dns-delay.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
