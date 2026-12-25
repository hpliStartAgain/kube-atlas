<a id="cni-创建失败ip-地址会归还吗"></a>

# ADD 失败了，那个 IP 还占着吗？

从一次网络附件的输入和返回结果出发，一路追到接口、地址分配记录和 DEL 的回执。

## 本课问题

新 Pod 起不来，报地址池耗尽，可节点上明明没几个 Pod。之前失败的那几次 CNI ADD，到底留下了什么？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cni-ipam) · 约 27 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读取调用材料"></a>

## 步骤 1：先认准这次调用是哪个附件

把容器身份、接口名、netns 句柄和配置对上，后面每一步都沿着同一个附件查。

### 操作

```bash
# 教学调用形态；只在已定义独占资源的实验中才可执行
CNI_COMMAND=ADD CNI_CONTAINERID="$SANDBOX_ID" CNI_NETNS="$NETNS" CNI_IFNAME=eth0 CNI_PATH="$PLUGINS" "$PLUGINS/bridge" < "$OWN_CONFIG"
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：stdin 为网络 JSON；CNI_CONTAINERID=本次附件身份；CNI_NETNS=已存在的 netns 句柄；CNI_IFNAME=eth0。
```

运行时先准备好隔离域，再调用插件，插件自己不是网络命名空间。CNI\_CONTAINERID 加上 CNI\_IFNAME，就是这个附件的身份证，后面 CHECK、DEL 都要带着它。

普通 Linux Pod 走 containerd CRI 时，附件一般围绕 sandbox 来建。

</details>

<details>
<summary>补充说明</summary>

本课对照 CNI spec 1.0.0 和 plugins v1.5.1，规范版本和插件二进制的版本要分开看。

</details>

<a id="步骤-2展开网络配置"></a>

## 步骤 2：配置里谁管接口，谁管地址

先从配置里找出用的是哪个网络插件、哪个地址分配器，再分别看它们各管哪些对象。

### 先预测

两个节点各跑一个 host-local，地址池配得一模一样。只靠这个插件，能保证两边分不到重复的地址吗？

1. 靠 containerID 全局唯一就够了
2. 靠 CHECK 的附件检查就够了
3. 靠分配目录的本地加锁就够了
4. 还得跨节点规划地址池或协调分配

### 操作

```bash
# 阅读教学配置，不执行插件
# cniVersion=1.0.0, name=atlas-net, type=bridge
# bridge=br-atlas, ipam.type=host-local
# ipam.ranges=[[{subnet:192.0.2.0/24}]]
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：bridge 插件创建 veth 并接桥；host-local 分配 192.0.2.10/24 与网关信息；插件把地址和路由配置到接口。
```

这份配置里，host-local 给出地址和路由计划，bridge 主插件建 veth、接桥，再把这些配置落到接口上。一个管地址，一个管链路。

host-local 的分配记录就放在节点本地的数据目录里，它不是一个全集群的地址控制器。几个节点用了没规划过、互相重叠的地址池，各自都分配成功，集群里照样会撞地址。

答案：第 4 项。

host-local 的记录和锁都只在本机有效。

「加锁」最像正确答案，可那把锁只锁得住本节点的并发。containerID 唯一，不会把两份相同的地址池自动分开；CHECK 也没有跨节点的分配账本。要么每个节点用不重叠的池，要么换分布式分配，都得专门设计。

</details>

<a id="步骤-3读-add-结果"></a>

## 步骤 3：拿 result 和 netns 里的实际配置对一对

先看返回结果说的是哪个接口，再进对应的空间读实际地址和路由。

### 操作

```bash
# 查看本次 ADD 返回的 result，再与空间内观察比较
nsenter --net="$NETNS" -- ip -j addr show dev eth0
nsenter --net="$NETNS" -- ip -j route
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：result.interfaces 含桥端与容器端；ips[].interface 指向容器端下标；ips[].address=192.0.2.10/24；routes 含约定路由。
```

result.interfaces 里有桥端和容器端两项，ips\[\].interface 是这个数组的下标，指向容器端；sandbox 字段说明接口在哪个隔离域里。这些都不是宿主全局的 ifindex，别拿去宿主上找。

接着进 netns 读地址、链路和路由，再往外查邻居、跨节点通信和用户请求。ADD 返回成功，只说明这一段配好了，DNS 和 Service 的端到端没验。

</details>

<a id="步骤-4检查附件"></a>

## 步骤 4：CHECK 能查什么

带上这次附件的配置和 prevResult 跑一次 CHECK，看它能回答哪些检查项。

### 操作

```bash
CNI_COMMAND=CHECK CNI_CONTAINERID="$SANDBOX_ID" CNI_NETNS="$NETNS" CNI_IFNAME=eth0 CNI_PATH="$PLUGINS" "$PLUGINS/bridge" < "$OWN_CHECK_CONFIG"
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：检查接口、地址、路由及 IPAM 状态；CHECK 使用上次完整结果的 prevResult。错误说明附件检查失败。
```

CHECK 拿上次完整的结果当 prevResult，检查接口、地址、路由和 IPAM 状态是不是还对得上，报错就是附件检查没过。

它只能用在已经 ADD、还没 DEL 的附件上，规范不允许对没 ADD 过或已经 DEL 的附件调。配置可以把 CHECK 关掉，运行时也未必定期跑。它是检查，不负责修。

</details>

<details>
<summary>补充说明</summary>

多插件链还要遵守执行顺序和结果传递的规则。

</details>

<a id="步骤-5清理同一附件"></a>

## 步骤 5：用原来的身份 DEL，再读回来

失败回滚也好，正常删除也好，都得找到原来的附件，再分别看接口和分配记录有没有留下。

### 操作

```bash
CNI_COMMAND=DEL CNI_CONTAINERID="$SANDBOX_ID" CNI_NETNS="$NETNS" CNI_IFNAME=eth0 CNI_PATH="$PLUGINS" "$PLUGINS/bridge" < "$OWN_DELETE_CONFIG"
# 读取自有 IPAM 记录与接口，确认已释放
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：同一附件 DEL 成功；再次 DEL 对已不存在的资源仍成功。netns 已消失时，IPAM 仍应按身份释放可释放记录。
```

同一个附件 DEL 成功；再 DEL 一次，资源已经没了，也还是返回成功。netns 已经销毁的话，IPAM 仍然应该按身份把能释放的记录放掉。

同一个 CNI\_CONTAINERID 加 IFNAME，没 DEL 之前不该重复 ADD。DEL 要能被重复调用，插件也应尽量把已经建了一半的东西收回来。删除失败时，查配置、附件身份、残留接口和分配记录，别把整个共享的 IPAM 目录删掉来「重置」。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="插件链是有顺序的协议"></a>

### 插件链怎么传结果，按什么顺序退

CNI 规范 1.0.0 用环境变量和 stdin 里的 JSON 给插件传输入，插件用 stdout 的 JSON 返回结果和错误。多插件配置按顺序执行 ADD，后面的插件拿到前面的 prevResult；删除时倒过来，先撤后加的修改。主插件还可以把地址分配委派给 IPAM。

containernetworking/plugins v1.5.1 里，bridge 和 host-local 的源码分别展示了链路怎么配、地址怎么在本地分。规范版本、库版本、插件包版本是三个不同的东西，别看到都是 v1.x，就认定行为全都一样。

<a id="部分失败需要分别核对"></a>

### 接口和地址记录，要分开验收

一次 ADD 可能先拿到了地址，接着在建 veth、配路由或者后面的插件那里失败了。回滚和运行时清理会尽量撤掉已经做完的修改，可进程被打断、身份对不上、版本有缺陷时，还是会漏。

接口没了，不代表地址收回了；IPAM 记录没了，也不代表转发规则没残留。用运行时保存的网络配置、附件 ID、IFNAME 和结果，把这些对象一个个关联起来。生产上手工再跑一遍 CNI，会和管理器抢着改，本课只做隔离环境里的阅读对照。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 运行时 | 这次调用属于哪个附件 |
| 插件 | 哪一层负责配链路 |
| IPAM | 地址分配记录存在哪儿 |
| netns | netns 句柄现在指向哪 |
| 接口 | 接口怎么和附件身份对上 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

ADD 报错后 netns 被销毁了，新 Pod 再试，却提示地址池耗尽。想分清是旧分配残留，还是地址真被占着，查哪组材料？

1. 插件版本、CNI\_PATH 和执行权限
2. 分配记录、DEL 回执和存活对象
3. CIDR 掩码、网关和默认路由
4. ADD 结果、接口地址和 Pod IP

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

把分配记录、DEL 的回执和还活着的对象按附件身份对起来，就能看出某个地址是真有人在用，还是只剩一条记录。

版本和权限能解释调用为什么失败，CIDR 能算出池子有多大，ADD 结果和 Pod IP 只覆盖成功的那部分。它们都证明不了某一条分配到底有没有人占着。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

清理以后，接口和分配记录各留没留下？

对照 CNI 1.0.0 和 host-local v1.5.1。清理后 netns 还能读，附件身份已经对过。只看同一个附件的接口和地址记录，不拿它推断别的转发规则。

| 组别 | 附件接口 | IPAM 分配记录 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍存在 | 仍占用 | 接口、分配记录都还在 | 链路对象和本地地址记录要分别回收。两样都还在时，清理调用返回得再干脆，也说明不了资源已经放了。 | 用网络名、附件身份和接口名，把接口和本次分配记录对上。 |
| B | 仍存在 | 已释放 | 地址记录放了，接口还在 | IPAM 回收完成，代替不了链路删除的证据。接着看接口本身有没有被移除。 | 看这个附件接口实际归谁、对应的地址记录是什么，只查自己的分配。 |
| C | 已消失 | 仍占用 | 接口没了，地址记录还占着 | 部分失败时，链路删除和本地分配释放可能没一起完成。看不到接口，地址池里也可能还有残留占用。 | 把 DEL 回执和同一附件的分配记录对到活对象上，分清是残留还是真在用。 |
| D | 已消失 | 已释放 | 接口和分配记录都收回了 | 这两项清理做完了，但插件链可能配的全部路由和转发规则不在这次检查范围里。 | 再看一遍同一身份的接口成员和分配记录，然后按插件链的范围查其他自有资源。 |

</details>

## 独立复现与预检

离线看 result 里的接口下标，再对着 CNI 协议和 plugins v1.5.1 的源码比较 ADD、CHECK、DEL 的输入。本课没有在主机上执行插件。要另外复现，得准备可以丢的 netns、独立的 IPAM 数据目录和插件配置，还要说得清资源归谁。条件不够就停。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
result={'interfaces':[{'name':'host-a'},{'name':'eth0','sandbox':'teaching-netns'}], 'ips':[{'interface':1,'address':'192.0.2.10/24'}]}
for ip in result['ips']:
 i=ip['interface']; assert 0 <= i < len(result['interfaces'])
 print(ip['address'], 'belongs to', result['interfaces'][i]['name'])
PY
# 阅读所列 CNI SPEC 与 bridge、host-local 的 cmdAdd/cmdCheck/cmdDel，逐项对应输入、结果和回收。
```

预期与验证：离线程序输出这个地址属于 eth0。结合配置和源码，讲清楚同一个附件的 ID/IFNAME、prevResult、逆序 DEL 和 IPAM 本地记录各起什么作用。


## 清理

离线检查不建资源。真跑插件实验时，用同一份配置和附件身份执行 DEL，再看接口、路由和自己的分配记录都没了。共享的 IPAM 目录不要清。

## 关联实测

- [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md)：192.0.2.0/24 只用于隔离实验中的文档地址。端点计数包含 ARP 等协议，本次没有逐包抓包，也未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：终端和地址分配示例全部是教学推演，阅读版本为 CNI spec 1.0.0、plugins v1.5.1 与 containerd v1.7.29。已有 Linux 实验仅验证手工 veth/bridge，没有运行 CNI 或 IPAM。

内容修订：1。

- [containernetworking/cni spec-v1.0.0: SPEC.md](<https://raw.githubusercontent.com/containernetworking/cni/spec-v1.0.0/SPEC.md>)
- [containernetworking/plugins v1.5.1: plugins/ipam/host-local/main.go](<https://raw.githubusercontent.com/containernetworking/plugins/v1.5.1/plugins/ipam/host-local/main.go>)
- [containernetworking/plugins v1.5.1: plugins/main/bridge/bridge.go](<https://raw.githubusercontent.com/containernetworking/plugins/v1.5.1/plugins/main/bridge/bridge.go>)
- [containerd/containerd v1.7.29: pkg/cri/server/sandbox\_run.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/pkg/cri/server/sandbox_run.go>)

</details>

## 关联课程与演练

- [业务容器重启了，Pod 的 IP 为什么没变？](cri-sandbox.md)
- [左边发出去了，右边没收到，帧卡在了哪一段？](veth-pair.md)
- [第一次通信，网桥还不认识对方，帧往哪儿走？](bridge-fdb.md)
- [扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md)

上一篇：[后端已经回包了，客户端为什么还在等？](route-nat.md) · 下一篇：[小包能通，大请求怎么就卡住了？](vxlan-mtu.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
