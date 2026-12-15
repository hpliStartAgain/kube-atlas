<a id="cni-创建失败ip-地址会归还吗"></a>

# ADD 失败后，地址还占着吗？

从一次网络附件的输入和返回结果出发，追查接口、地址分配记录与 DEL 的回执。

## 本课问题

一次 CNI ADD 没有完成。接口和地址分配记录现在各是什么状态，该从哪里查？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cni-ipam) · 约 27 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读取调用材料"></a>

## 步骤 1：先认这次调用的附件身份

把容器身份、接口名、netns 句柄与配置对应起来，后续查询都沿用同一附件。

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

运行时先准备隔离域，再调用插件，插件本身不是网络命名空间。本课对照 CNI spec 1.0.0 与 plugins v1.5.1，规范和插件二进制的版本要分别核对。普通 Linux Pod 使用 containerd CRI 时，附件通常围绕 sandbox 建立。

</details>

<a id="步骤-2展开网络配置"></a>

## 步骤 2：沿配置看主插件与 IPAM

先找出配置选了哪种网络插件和地址分配器，再分别检查它们负责的对象。

### 先预测

两个节点各自运行 host-local，又配置了完整相同的地址池。仅靠该插件，能保证两边不分到重复地址吗？

1. containerID 的全局唯一性就足够
2. CHECK 的附件核对过程就足够
3. 分配目录的本地加锁机制就足够
4. 还需跨节点规划地址池或协调分配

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

在这份配置中，host-local 返回地址与路由计划，bridge 主插件把网络配置应用到接口。host-local 的分配状态留在节点本地数据目录，不是分布式的全局地址控制器。多个节点若都使用未经规划的重叠地址池，各自分配成功仍可能发生集群地址重复。

答案：第 4 项。

host-local 的记录和锁只在本地。containerID 唯一不会自动把相同地址池分开，CHECK 也不提供跨节点分配账本。各节点使用不重叠的池，或采用分布式分配，都需要相应设计。

</details>

<a id="步骤-3读-add-结果"></a>

## 步骤 3：把 result 与 netns 里的配置对照

先看返回结果引用的是哪个接口，再到对应空间读取实际地址和路由。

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

ips\[\].interface 是 interfaces 数组的下标，sandbox 指出接口所在隔离域，不能把它们当作宿主全局 ifindex。接着在 netns 中读回地址、链路和路由，再查邻居、跨节点通信或用户请求。ADD 返回成功，不包含 DNS 和 Service 的端到端验证。

</details>

<a id="步骤-4检查附件"></a>

## 步骤 4：按已有结果检查附件

带上这次附件的配置与 prevResult，观察 CHECK 能回答哪些检查项。

### 操作

```bash
CNI_COMMAND=CHECK CNI_CONTAINERID="$SANDBOX_ID" CNI_NETNS="$NETNS" CNI_IFNAME=eth0 CNI_PATH="$PLUGINS" "$PLUGINS/bridge" < "$OWN_CHECK_CONFIG"
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：检查接口、地址、路由及 IPAM 状态；CHECK 使用上次完整结果的 prevResult。错误说明附件检查失败。
```

CHECK 用于已经 ADD 且尚未 DEL 的附件，规范不允许对尚未 ADD 或已经 DEL 的附件调用。配置可以禁用 CHECK，运行时也未必会周期执行。它负责检查，不是统一的自动修复协议。多插件链还需要遵守执行顺序与结果传递规则。

</details>

<a id="步骤-5清理同一附件"></a>

## 步骤 5：用原身份执行 DEL 并读回

失败回滚与正常删除都要找到原附件，再分别查接口和分配记录是否留下。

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

同一 CNI\_CONTAINERID/IFNAME 在尚未 DEL 时不应重复 ADD。DEL 要接受重复调用，插件也应尽力回收已经创建的部分。如果删除失败，就核对配置、附件身份、残留接口和分配记录，不要删除整个共享 IPAM 目录来重置。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="插件链是有顺序的协议"></a>

### 插件链怎样传结果、按什么顺序退出

CNI 规范 1.0.0 用环境变量和 stdin JSON 向插件传输入，用 stdout JSON 返回结果与错误。多插件配置依次执行 ADD，后继插件接收 prevResult，删除则按逆序解除后加的修改。主插件还可以委派 IPAM。containernetworking/plugins v1.5.1 的 bridge 和 host-local 源码分别展示链路配置与本地分配。规范版本、库版本、插件包版本是不同版本，不能看到一个 v1.x 就推定行为全部一致。

<a id="部分失败需要分别核对"></a>

### 接口和分配记录要分别验收

一次 ADD 可能先获得地址，随后在创建 veth、配置路由或后续插件处失败。回滚和运行时清理会尝试解除已经完成的修改，但进程中断、身份漂移或版本缺陷仍需要检查。接口没了，不证明地址已经回收。IPAM 记录没了，也不证明转发规则没有残留。用运行时保存的网络配置、附件 ID、IFNAME 和结果关联这些对象。生产上手工再跑 CNI 会与管理器竞争，本课只提供隔离阅读对照。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 运行时 | 这次调用属于哪个附件 |
| 插件 | 哪一层负责配置链路 |
| IPAM | 地址分配记录保存在何处 |
| netns | netns 句柄现在指向哪里 |
| 接口 | 接口怎样与附件身份对应 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

ADD 报错后 netns 被销毁，新 Pod 再试却提示地址池耗尽。要分清旧分配残留和地址确实在用，应查哪组材料？

1. 插件版本、CNI\_PATH 与执行权限
2. 分配记录、DEL 回执与存活对象
3. CIDR 掩码、网关与默认路由
4. ADD 结果、接口地址与 Pod IP

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

把分配记录、DEL 调用回执与活对象按附件身份关联，才能判断某项地址仍在使用，还是只留下了记录。版本和权限有助于解释调用失败，CIDR 有助于判断池容量，但这些都不能单独证明一项分配的实际占用。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

清理以后，接口和分配记录分别留下了吗？

对照 CNI 1.0.0 和 host-local v1.5.1。清理后 netns 仍可读取，附件身份已核对。只检查同一附件的接口与地址记录，不据此推断其他转发规则。

| 组别 | 附件接口 | IPAM 分配记录 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍存在 | 仍占用 | 接口、分配记录都还在 | 链路对象与本地地址记录分别需要回收。两项都残留时，一次清理调用返回不能证明资源已经释放。 | 用网络名、附件身份和接口名，把接口与本次分配记录对应起来。 |
| B | 仍存在 | 已释放 | 地址记录已释放，接口仍在 | IPAM 回收完成，不能代替链路删除的证据。此时要继续确认接口本身有没有移除。 | 核对该附件接口的实际归属及对应地址记录，只检查自有分配。 |
| C | 已消失 | 仍占用 | 接口已消失，地址记录仍占用 | 发生部分失败时，链路删除和本地分配释放可能没有一起完成。看不到接口，还排除不了地址池中的残留占用。 | 将 DEL 回执和同一附件的分配记录关联到活对象，辨别残留与真实使用。 |
| D | 已消失 | 已释放 | 接口和分配记录都已回收 | 这两项清理已经完成，但检查范围没有包括插件链可能配置的全部路由和转发规则。 | 复核同一身份的接口成员与分配记录，再按插件链的范围查其他自有资源。 |

</details>

## 独立复现与预检

离线核对 result 的接口下标，再按 CNI 协议和 plugins v1.5.1 源码比较 ADD/CHECK/DEL 的输入。本课没有在主机执行插件。若另行复现，必须准备可丢弃 netns、独立 IPAM 数据目录和插件配置，明确资源所有权，条件不足就停止。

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

预期与验证：离线程序输出地址属于 eth0。结合配置和源码，说明同一附件的 ID/IFNAME、prevResult、逆序 DEL 与 IPAM 本地记录各起什么作用。


## 清理

离线检查不创建资源。实际插件实验要用同一配置和附件身份执行 DEL，再确认接口、路由和自有分配记录已经消失。不要清空共享 IPAM 目录。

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

- [先有 sandbox，再启动业务容器](cri-sandbox.md)
- [沿一对 veth 查收发方向](veth-pair.md)
- [第一次通信时，网桥知道多少？](bridge-fdb.md)
- [扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md)

上一篇：[后端回包了，客户端为什么还在等？](route-nat.md) · 下一篇：[小包能过，大请求卡在哪？](vxlan-mtu.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
