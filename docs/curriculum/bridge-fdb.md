<a id="网桥还没有-fdb-表项第一帧怎么走"></a>

# 第一次通信，网桥还不认识对方，帧往哪儿走？

左端的邻居表和网桥的 FDB 分开读，再跟着 ARP 请求、回复和之后的数据帧，看两张表各自怎么长出来。

## 本课问题

右端的 MAC 还不在网桥的动态表里，左端第一次发包，网桥是丢掉、等着，还是另有办法？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/bridge-fdb) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1确认桥端口"></a>

## 步骤 1：哪些接口接在桥上

先看桥成员和端口条件，弄清帧能到哪些接口。IP 配置跟二层成员没关系，先放一边。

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

host-a、host-b 的 master 都是 br-lab，两个端口都挂在这个桥上了。网桥自己不配 IP，也能在允许转发的端口之间交换帧，本机 IP 只在本机要参与三层通信时才用得上。

接口接上桥也不等于能通。端口 down 了，或者 STP 还没放行，帧照样过不去。

证据说明：Linux 实测只覆盖 master 成员关系，forwarding、learning 和 flood 字段用于教学对照。

</details>

<details>
<summary>补充说明</summary>

实测只覆盖 master 成员关系，forwarding、learning、flood 这几个字段是教学对照。

</details>

<a id="步骤-2看尚未学习的时刻"></a>

## 步骤 2：两张表一开始各是什么样

分别看端点的邻居记录和桥的动态表项，弄清两边各缺什么。

### 先预测

一个普通的 ARP 广播从 host-a 进了桥，两个端口都在 forwarding，也允许泛洪。网桥这次怎么处理？

1. 先转发请求，等回复来了才学源 MAC
2. 先查目标的 FDB，查不到就不转发
3. 泛洪请求，同时记下源 MAC 的入端口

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

左端的邻居表记的是 IP 对应哪个 MAC，网桥的 FDB 记的是 MAC（有时还带 VLAN）该从哪个端口出去。一张归三层主机，一张归网桥，各自会老化，也都能静态配置。一张表里有，另一张表此刻不一定有。

这时左端还不知道 192.0.2.2 的 MAC，桥上也没有右端 MAC 的动态表项。已有的 self、permanent 项不算学到了右端。

答案：第 3 项。

广播可以往所有合格端口泛洪，源 MAC 是从这一帧进来的端口学到的，用不着等回复。

「查不到就不转发」是把网桥想成了路由器，它对不认识的目标会泛洪而不是丢。「等回复才学」则是把学习和应答绑在了一起，其实网桥学的是发送者，每一帧进来都在学。端口策略、VLAN 和过滤规则仍然可以改变实际的转发。

</details>

<details>
<summary>补充说明</summary>

初态是教学推演。

</details>

<a id="步骤-3推进地址解析"></a>

## 步骤 3：跟着一次 ARP 请求和回复走

同一组帧里有两件事，分开来看：目标 IP 是怎么解析出来的，发送者的位置又是怎么记下的。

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

广播请求问的是「谁有这个 IP」，网桥顺手从源 MAC 记下通往发送者的端口。请求从 host-a 进来，桥记住 MAC-A 在 host-a，再把它发给 host-b。回复从 host-b 回来，桥又记住 MAC-B 在 host-b。

同一帧上同时发生了两件事，一件给端点解析地址，一件给网桥学位置，用途完全不同。

</details>

<details>
<summary>补充说明</summary>

MAC-A、MAC-B 和事件顺序是按源码拆出来的教学过程，这次没有采 FDB 内容，也没抓 ARP 包。

</details>

<a id="步骤-4推进后继帧"></a>

## 步骤 4：解析完以后，数据帧怎么走

对着邻居表和 FDB 现在的内容，看后面的数据帧能用哪种方式转发。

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

桥上有了 MAC-B 在 host-b 的动态项，左端也拿到了 192.0.2.2 的 lladdr。后面的数据帧查 FDB 命中，就直接单播发往 host-b。

要是没命中，默认允许 flood 时就往合格端口泛洪。所以 FDB 缺一项，网络照样可能是通的。

</details>

<details>
<summary>补充说明</summary>

双端口模型只展示基本规则。端口多了，才好比较无关端口有没有收到第一帧。

</details>

<a id="步骤-5用状态对照验证"></a>

## 步骤 5：把端口关掉，再打开

回到这次真正采集的端口状态和请求结果，看转发条件，别把教学里的表项当成现场记录。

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

正常时 rc=0，关掉 host-b 变成 rc=1，再打开又是 rc=0。端口不转发，就算 FDB 里有 MAC-B 指向 host-b，帧也送不过去。

这次只动了端口状态，用同一条请求前后对照，给这类故障留了一个现成的证据。恢复以后还不通，就接着查端口状态、VLAN、过滤和目标有没有响应，一行 FDB 证明不了网络健康。

证据说明：Linux 实测只改变自有 host-b 状态，用同一条单次限时 ping 比较关闭前、关闭后与恢复后的结果。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="学习与查表发生在哪里"></a>

### 帧进来时怎么学，出去时怎么查

Linux v5.14 的 br\_handle\_frame\_finish 先结合端口和配置处理学习，再按目的地址决定走本地、单播还是泛洪。br\_fdb\_update 维护源 MAC 在哪个端口、什么时候看到的。动态表项会老化，同一个 MAC 换了个端口进来，记录也会跟着改。

fdb show 里还有本地、静态和外部学习的表项，不是每一行都是从流量里学来的。本课只讲普通以太网和 ARP，VLAN、STP、组播侦听和过滤都可能改变实际的出端口集合。

<a id="二层通不代表三层可用"></a>

### 两张表都查得到，还要看什么

网桥只管转发帧，不替端点选默认路由，也管不了 IP、掩码、rp\_filter、主机防火墙和应用有没有在监听。邻居表里有 MAC，只说明解析曾经成功过，目标现在未必还在。FDB 指向某个端口，也不代表回程没问题。

先把本课的二层条件查清楚，再顺着路由、NAT 和服务请求一层层往上看，把别的失败位置逐个排除。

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

左端还缓存着 MAC-B，可桥上 MAC-B 的动态表项已经老化了。已知允许往合格端口泛洪未知单播，下一帧会怎样？

1. 等 FDB 恢复以后再发数据
2. 按未知单播处理，转发到合格端口
3. 先重新发 ARP，才能继续发数据
4. 直接按邻居表选网桥的出端口

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

端点手里还有 IP 到 MAC 的映射，单播帧照样能构造出来。桥查不到目的记录，就按未知单播的规则处理。

「先重发 ARP」最容易选，因为它把两张表当成了一张。端点的邻居表不记桥的出端口，FDB 老化了也不会逼端点重新 ARP。网桥也不会停下来等表项恢复。

</details>

## 独立复现与预检

先在可以丢的 Linux 上读公开实验包的固定脚本，用 root 跑，需要 iproute2、ping、unshare/nsenter 和 cgroup v2。所有接口都只建在脚本外层的私有 netns 和子空间里，课里的变量只用于回放。不要在宿主默认 netns 手工建桥或执行 down。身份、权限、依赖有一项不对就停。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 linux-lab.py
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -o lab-init lab-init.go
sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init
```

预期与验证：同一条单次限时 ping，在正常、关掉 host-b、恢复 host-b 三个时刻，依次是成功、失败、成功。正常窗口里四个端点的 RX/TX 都有增量，包数和时序每次跑会有出入。


## 清理

固定脚本停掉子进程、退出自己的 netns 以后，读回 hostLinksEqual=true、hostOwnedMounts=0、cgroupAbsent=true、workAbsent=true。有失败就留着回执，按本次的随机身份去查，不删宿主接口。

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

- [左边发出去了，右边没收到，帧卡在了哪一段？](veth-pair.md)
- [后端已经回包了，客户端为什么还在等？](route-nat.md)
- [ADD 失败了，那个 IP 还占着吗？](cni-ipam.md)

上一篇：[左边发出去了，右边没收到，帧卡在了哪一段？](veth-pair.md) · 下一篇：[后端已经回包了，客户端为什么还在等？](route-nat.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
