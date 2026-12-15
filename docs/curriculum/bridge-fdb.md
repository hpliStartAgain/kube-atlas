# 网桥还没有 FDB 表项，第一帧怎么走？

分别观察 ARP 邻居表与桥 FDB，用首包和后继包解释学习、泛洪与单播。

从手工容器到容器网络 · 第 7 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/bridge-fdb) · [课程目录](README.md) · [覆盖与实测](coverage.md)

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

左端第一次发给右端时，网桥还没有 MAC 表项，帧为什么仍可能到达？

## 步骤 1：确认桥端口

把二层交换范围与 IP 配置分开。

### 操作

```bash
# 在实验的外层私有 netns 中回读
ip -j link show master br-lab
bridge link show
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测成员节选：host-a 与 host-b 的 master 都为 br-lab。
教学字段对照：port state=forwarding；learning=on；flood=on。
```

成员关系来自实测，端口 forwarding/learning/flood 字段为阅读对照。网桥本身不必配置 IP，就能在允许转发的端口间交换帧；桥的本机 IP 用于本机三层通信。端口为 down 或 STP 未转发时，有成员关系也不保证通信。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、iproute2 6.11.0。固定脚本运行于外层私有 netns，192.0.2.0/24 为隔离实验地址；仅节选链路、路由、计数和请求结果。 仅 master 关系为实测，额外端口策略字段为教学推演。

</details>

## 步骤 2：看尚未学习的时刻

分清目标 IP 未解析和目标 MAC 未学习两个问题。

### 先预测

普通 ARP 广播从 host-a 入桥，两个端口都 forwarding 且允许泛洪时，网桥会怎样？

1. 转发请求，等回复后才学习源 MAC
2. 查目标 FDB，未命中就停止转发
3. 泛洪请求，并学习源 MAC 所在端口

### 操作

```bash
nsenter --target "$LEFT_PID" --net -- ip neigh show
bridge fdb show br br-lab
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：左端无 192.0.2.2 邻居；桥上无右端 MAC 的动态表项。已有 self/permanent 项不等于学到了右端。
```

邻居表由三层主机维护 IP→MAC，FDB 由网桥维护 MAC（可含 VLAN）→出端口。二者不在同一个对象内。一个表有项并不要求另一个表必然有项；条目可以分别老化，也可以静态配置。

答案：第 3 项。

普通 ARP 广播可从合格端口泛洪，学习来自入帧源 MAC，无需先收到回复。未知目标单播也可泛洪，但端口策略、VLAN 或过滤可以改变该行为。

</details>

## 步骤 3：推进地址解析

追踪源地址学习与广播去向。

### 操作

```bash
# 教学回放：左端发 ARP who-has 192.0.2.2
# 外层读取 bridge fdb show；左右读取 ip neigh show
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：ARP request 从 host-a 进入；桥学习 MAC-A→host-a，向 host-b 发送。右端 ARP reply 从 host-b 返回；桥学习 MAC-B→host-b。
```

请求广播解决「谁拥有目标 IP」，学习源 MAC 解决「哪个桥端通往这个发送者」。两者在同一帧上同时发生，但职责不同。此处事件顺序是源码支持的教学分解，本轮未采集 FDB 或 ARP 抓包。

</details>

## 步骤 4：推进后继帧

对照已知目的与未知目的的转发。

### 操作

```bash
bridge fdb show br br-lab
nsenter --target "$LEFT_PID" --net -- ip neigh show 192.0.2.2
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：MAC-B dev host-b master br-lab（动态）；左端 192.0.2.2 lladdr MAC-B。后继数据帧按 FDB 发往 host-b。
```

FDB 命中后通常定向单播；未知单播在默认允许 flood 的合格端口上泛洪，不能把「FDB 没有项」直接等同「网络不通」。更多端口时才能明显看到无关端口收到首帧与否，双端口模型只展示这条基本规则。

</details>

## 步骤 5：用状态对照验证

回到实际可核对的断点，不把学习模型当作故障实录。

### 操作

```bash
# 固定脚本内依次 down/up 自有 host-b，并执行同一条 ping
ip link set host-b down
# 有界请求后恢复
ip link set host-b up
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：正常 rc=0；关闭 host-b 后 rc=1；恢复后 rc=0。
```

即使教学 FDB 已有 MAC-B→host-b，端口不可转发也不能靠表项完成送达。单变量状态与请求恢复支持本次故障结论。若恢复未成功，要继续查端口状态、VLAN、过滤与目标响应，不能单凭 FDB 行就报告健康。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、iproute2 6.11.0。固定脚本运行于外层私有 netns，192.0.2.0/24 为隔离实验地址；仅节选链路、路由、计数和请求结果。

</details>

## 原理深读

### 学习与查表发生在哪里

Linux v5.14 的 br\_handle\_frame\_finish 先按端口与配置处理学习，再按目的地址选择本地、单播或泛洪路径；br\_fdb\_update 维护源 MAC 的位置和时间。动态表项会老化，同一个 MAC 从另一端口进入时也可能更新位置。FDB 还存在本地、静态、外部学习等项，不能把 fdb show 每一行都当作流量学习。课程只讨论普通以太网与 ARP，保留 VLAN、STP、组播侦听和过滤可能改变出端口集合的条件。

### 二层通不代表三层可用

桥能转发帧，不负责替端点选择默认路由，也不保证 IP 地址、子网掩码、rp\_filter、主机防火墙和应用监听正确。邻居表有 MAC 说明解析曾成功，不保证目标当前活着；FDB 有端口说明桥知道转发方向，不保证返回路径正确。先确认本课的二层条件，再进入路由、NAT 和服务路径，才能用额外观察逐步排除不同层的失败。

## 迁移练习

左端邻居表仍有 MAC-B，但网桥动态 MAC-B 表项已老化。默认允许未知单播泛洪时，第一帧最可能怎样？

1. 等待 FDB 恢复后再发出数据
2. 按未知单播规则向合格端口转发
3. 改发 ARP 后才可继续发送数据
4. 按邻居表记录选择网桥出端口

<details>
<summary>展开迁移题答案</summary>

答案：第 2 项。

端点仍有邻居映射，因此可直接构造单播帧；桥未命中则按未知单播规则处理。端点邻居表不保存网桥出端口，重新 ARP 也不是 FDB 老化后的必要前置。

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

现场实测：桥成员与端口关闭/恢复为公开 Linux 实测；ARP、FDB 内容、帧顺序与老化分支为教学推演，未宣称本轮采集 FDB 或抓包。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；cgroup v2；runc 1.3.3；containerd 1.7.29。

- [torvalds/linux v5.14: net/bridge/br\_input.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/net/bridge/br_input.c>)
- [torvalds/linux v5.14: net/bridge/br\_fdb.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/net/bridge/br_fdb.c>)
- [torvalds/linux v5.14: drivers/net/veth.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/drivers/net/veth.c>)

## 关联课程与演练

- [veth-pair](veth-pair.md)
- [route-nat](route-nat.md)
- [cni-ipam](cni-ipam.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
