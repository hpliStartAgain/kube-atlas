<a id="网桥还没有-fdb-表项第一帧怎么走"></a>

# 第一次通信时，网桥知道多少？

把左端邻居表和桥 FDB 分开读，再沿 ARP 请求、回复与后继帧检查两张表的变化。

## 本课问题

右端 MAC 还不在动态 FDB 中。左端第一次发起通信时，网桥会怎样处理这些帧？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/bridge-fdb) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1确认桥端口"></a>

## 步骤 1：查哪些接口接在桥上

先核对桥成员与端口条件，再看帧能走到哪些接口，不把 IP 配置混进二层成员判断。

### 操作

```bash
# 在实验的外层私有 netns 中回读
ip -j link show master br-lab
bridge link show
```

<details>
<summary>看输出与解释</summary>

```text
实测成员节选：host-a 与 host-b 的 master 都为 br-lab。
教学字段对照：port state=forwarding；learning=on；flood=on。
```

host-a、host-b 的 master 关系来自实测，forwarding、learning、flood 则是教学字段对照。网桥不用给自己配置 IP，也能在允许转发的端口间交换帧，本机 IP 用来参与本机三层通信。即使接口已经接桥，端口 down 或 STP 尚未允许转发，通信仍可能失败。

证据说明：Linux 实测只覆盖 master 成员关系，forwarding、learning 和 flood 字段用于教学对照。

</details>

<a id="步骤-2看尚未学习的时刻"></a>

## 步骤 2：先读两张表的初态

分别看端点的邻居记录与桥的动态表项，确定它们各缺哪项信息。

### 先预测

普通 ARP 广播从 host-a 入桥，两个端口都处于 forwarding 且允许泛洪。这次网桥会怎样处理？

1. 先转发请求，收到回复才学习源 MAC
2. 先查目标 FDB，未命中便停止转发
3. 泛洪请求，同时学习源 MAC 的入端口

### 操作

```bash
nsenter --target "$LEFT_PID" --net -- ip neigh show
bridge fdb show br br-lab
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：左端无 192.0.2.2 邻居；桥上无右端 MAC 的动态表项。已有 self/permanent 项不等于学到了右端。
```

左端邻居表保存 IP→MAC，网桥 FDB 保存 MAC（也可能带 VLAN）→出端口。两张表分别属于三层主机与网桥，各自可以老化，也可以静态配置。一张表里有记录，不要求另一张表此时也有对应项。

答案：第 3 项。

广播可向合格端口泛洪，源 MAC 的学习来自这次入帧，不用等回复。未知目标单播也可能泛洪，但端口策略、VLAN 和过滤仍能改变转发行为。

</details>

<a id="步骤-3推进地址解析"></a>

## 步骤 3：跟着一次 ARP 请求和回复走

在同一组帧中，分别追问目标 IP 如何解析、发送者的位置如何记下。

### 操作

```bash
# 教学回放：左端发 ARP who-has 192.0.2.2
# 外层读取 bridge fdb show；左右读取 ip neigh show
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：ARP request 从 host-a 进入；桥学习 MAC-A→host-a，向 host-b 发送。右端 ARP reply 从 host-b 返回；桥学习 MAC-B→host-b。
```

广播请求询问谁拥有目标 IP，网桥从源 MAC 记录通往发送者的端口。这两件事可以借同一帧发生，作用却不同。这里的 MAC-A、MAC-B 与事件顺序是依据源码拆出的教学过程，本次没有采集 FDB 内容或 ARP 抓包。

</details>

<a id="步骤-4推进后继帧"></a>

## 步骤 4：再看解析之后的数据帧

对照邻居表和 FDB 的当前内容，判断后继帧可以使用哪种转发方式。

### 操作

```bash
bridge fdb show br br-lab
nsenter --target "$LEFT_PID" --net -- ip neigh show 192.0.2.2
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：MAC-B dev host-b master br-lab（动态）；左端 192.0.2.2 lladdr MAC-B。后继数据帧按 FDB 发往 host-b。
```

目的 FDB 命中后，通常可以定向单播。未命中时，若默认允许 flood，就可向合格端口泛洪。因此缺一项 FDB 记录还不能直接判定网络不通。双端口模型展示基本规则，端口更多时，才更容易比较无关端口有没有收到首帧。

</details>

<a id="步骤-5用状态对照验证"></a>

## 步骤 5：用端口状态做一次对照

回到这次实际采集的端口和请求结果，检验转发条件，别把教学中的表项当成现场记录。

### 操作

```bash
# 固定脚本内依次 down/up 自有 host-b，并执行同一条 ping
ip link set host-b down
# 有界请求后恢复
ip link set host-b up
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：正常 rc=0；关闭 host-b 后 rc=1；恢复后 rc=0。
```

假设 FDB 已有 MAC-B→host-b，端口不能转发时，这条记录也无法让帧送达。本次实测只改变端口状态，再用同一请求检查恢复，为这个故障提供了对照证据。若恢复后仍失败，要继续查状态、VLAN、过滤和目标响应，不能只凭一行 FDB 报告网络健康。

证据说明：Linux 实测只改变自有 host-b 状态，用同一条单次限时 ping 比较关闭前、关闭后与恢复后的结果。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="学习与查表发生在哪里"></a>

### 入帧时怎样学习，转发时怎样查表

Linux v5.14 的 br\_handle\_frame\_finish 先结合端口和配置处理学习，再按目的地址选择本地、单播或泛洪路径。br\_fdb\_update 维护源 MAC 所在位置和时间。动态表项会老化，同一 MAC 从另一个端口进入也可能改变记录。fdb show 还会列出本地、静态和外部学习等表项，并非每行都来自流量学习。本课只讨论普通以太网和 ARP，VLAN、STP、组播侦听与过滤仍可能改变实际出端口集合。

<a id="二层通不代表三层可用"></a>

### 两张表都能查到，还需要看什么

桥转发帧，不会替端点选默认路由，也不能保证 IP、掩码、rp\_filter、主机防火墙或应用监听正确。邻居表里有 MAC，只能说明解析曾成功，目标此时未必仍可用。FDB 指向某端口，也不能保证回程正确。先核对本课的二层条件，再沿路由、NAT 和服务请求补充观察，逐层排除其他失败位置。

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

左端仍缓存着 MAC-B，但桥中的动态 MAC-B 表项已经老化。已知允许向合格端口泛洪未知单播，下一帧会怎样？

1. 等 FDB 恢复以后再发送数据
2. 按未知单播处理，转发到合格端口
3. 先重新发 ARP 才能继续发送数据
4. 直接按邻居表选择网桥出端口

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

端点还有 IP 到 MAC 的映射，可以构造单播帧。桥查不到目的记录，就按未知单播规则处理。端点邻居表不记录桥的出端口，FDB 老化也不要求端点一定重新 ARP。

</details>

## 独立复现与预检

先在可丢弃 Linux 中阅读公开实验包的固定脚本，以 root 权限运行，依赖 iproute2、ping、unshare/nsenter 和 cgroup v2。所有接口都只建在脚本外层私有 netns 与子空间，课中的变量仅用于回放。不要在宿主默认 netns 手工建桥或执行 down。身份、权限、依赖有任一不符就停止。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 linux-lab.py
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -o lab-init lab-init.go
sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init
```

预期与验证：同一条单次限时 ping 在正常、关闭 host-b、恢复 host-b 时，样本依次成功、失败、成功。正常窗口内四端点 RX/TX 都有增量，包数和时序可随运行变化。


## 清理

固定脚本停止子进程并退出自有 netns 后，读回 hostLinksEqual=true、hostOwnedMounts=0、cgroupAbsent=true、workAbsent=true。若有失败，保留回执，按本次随机身份检查，不删除宿主接口。

## 关联实测

- [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md)：192.0.2.0/24 只用于隔离实验中的文档地址。端点计数包含 ARP 等协议，本次没有逐包抓包，也未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：2026-12-15 的公开 Linux 实测覆盖桥成员与端口关闭、恢复的结果，使用 Linux 5.14、iproute2 6.11.0，其余环境版本见下方记录。脚本在外层私有 netns 中运行，192.0.2.0/24 为隔离实验地址。ARP、FDB 表项、逐帧顺序及老化分支属于教学推演，没有采集 FDB 或抓包。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；cgroup v2；runc 1.3.3；containerd 1.7.29。

- [torvalds/linux v5.14: net/bridge/br\_input.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/net/bridge/br_input.c>)
- [torvalds/linux v5.14: net/bridge/br\_fdb.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/net/bridge/br_fdb.c>)
- [torvalds/linux v5.14: drivers/net/veth.c](<https://raw.githubusercontent.com/torvalds/linux/v5.14/drivers/net/veth.c>)

</details>

## 关联课程与演练

- [沿一对 veth 查收发方向](veth-pair.md)
- [后端回包了，客户端为什么还在等？](route-nat.md)
- [ADD 失败后，地址还占着吗？](cni-ipam.md)

上一篇：[沿一对 veth 查收发方向](veth-pair.md) · 下一篇：[后端回包了，客户端为什么还在等？](route-nat.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
