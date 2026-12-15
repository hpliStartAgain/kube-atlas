# CNI 创建失败，IP 地址会归还吗？

用 CNI 环境变量、结果对象和 IPAM 记录追踪网络附件的创建与回收。

从手工容器到容器网络 · 第 9 项 · 预计 27 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/cni-ipam) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 运行时 | 调用对应哪个附件 |
| 插件 | 链路由哪一层配置 |
| IPAM | 分配记录存在哪里 |
| netns | 句柄指向哪个空间 |
| 接口 | 接口属于哪个附件 |

## 本课问题

CNI ADD 报错后，为什么既要查接口，又要查地址分配记录？

## 步骤 1：读取调用材料

把 CNI 的容器身份、接口名和空间句柄分开。

### 操作

```bash
# 教学调用形态；只在已定义独占资源的实验中才可执行
CNI_COMMAND=ADD CNI_CONTAINERID="$SANDBOX_ID" CNI_NETNS="$NETNS" CNI_IFNAME=eth0 CNI_PATH="$PLUGINS" "$PLUGINS/bridge" < "$OWN_CONFIG"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：stdin 为网络 JSON；CNI_CONTAINERID=本次附件身份；CNI_NETNS=已存在的 netns 句柄；CNI_IFNAME=eth0。
```

运行时先准备隔离域，再调用插件；插件不是网络命名空间本身。CNI 规范与插件二进制版本分别核对，本课采用 spec 1.0.0 与 plugins v1.5.1。使用 containerd CRI 的普通 Linux Pod 时，这个附件通常围绕 sandbox 建立。

</details>

## 步骤 2：展开网络配置

定位「地址谁分配、链路谁创建」。

### 先预测

两个节点分别用 host-local，各自配置完整相同地址池，能否仅靠该插件保证不分配重复地址？

1. 由 containerID 的全局唯一性保证
2. 由 CHECK 的附件核对过程保证
3. 由分配目录的本地加锁机制保证
4. 还需节点之间的地址池规划或协调

### 操作

```bash
# 阅读教学配置，不执行插件
# cniVersion=1.0.0, name=atlas-net, type=bridge
# bridge=br-atlas, ipam.type=host-local
# ipam.ranges=[[{subnet:192.0.2.0/24}]]
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：bridge 插件创建 veth 并接桥；host-local 分配 192.0.2.10/24 与网关信息；插件把地址和路由配置到接口。
```

IPAM 返回地址与路由计划，主插件负责应用网络。host-local 的状态存放在节点本地数据目录，不是分布式全局地址控制器；多个节点若未经规划使用重叠地址池，本地成功并不保证集群地址唯一。

答案：第 4 项。

host-local 的记录和分配锁在本地，containerID 唯一不能把相同地址池自动切开。CHECK 核对已有附件，不提供跨节点地址账本；节点池不重叠或分布式分配需由相应设计保证。

</details>

## 步骤 3：读 ADD 结果

不把返回 JSON 误当作网络全链路健康。

### 操作

```bash
# 查看本次 ADD 返回的 result，再与空间内观察比较
nsenter --net="$NETNS" -- ip -j addr show dev eth0
nsenter --net="$NETNS" -- ip -j route
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：result.interfaces 含桥端与容器端；ips[].interface 指向容器端下标；ips[].address=192.0.2.10/24；routes 含约定路由。
```

result 中 interface 是数组下标，sandbox 标明接口所在隔离域；它们不是宿主全局 ifindex。需要在 netns 内读回地址、链路和路由，再验证邻居、跨节点或用户请求。ADD 成功没有替 DNS 和 Service 做端到端检查。

</details>

## 步骤 4：检查附件

让 CHECK 回答配置是否符合已有附件预期。

### 操作

```bash
CNI_COMMAND=CHECK CNI_CONTAINERID="$SANDBOX_ID" CNI_NETNS="$NETNS" CNI_IFNAME=eth0 CNI_PATH="$PLUGINS" "$PLUGINS/bridge" < "$OWN_CHECK_CONFIG"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：检查接口、地址、路由及 IPAM 状态；CHECK 使用上次完整结果的 prevResult。错误说明附件检查失败。
```

规范不允许对尚未 ADD 或已 DEL 的附件调用 CHECK；配置可禁用 CHECK，实际运行时也未必周期执行。CHECK 是检查，不是统一自动修复协议。插件链还需遵守结果传递和执行顺序。

</details>

## 步骤 5：清理同一附件

把失败回滚与正常删除都关联到同一身份。

### 操作

```bash
CNI_COMMAND=DEL CNI_CONTAINERID="$SANDBOX_ID" CNI_NETNS="$NETNS" CNI_IFNAME=eth0 CNI_PATH="$PLUGINS" "$PLUGINS/bridge" < "$OWN_DELETE_CONFIG"
# 读取自有 IPAM 记录与接口，确认已释放
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：同一附件 DEL 成功；再次 DEL 对已不存在的资源仍成功。netns 已消失时，IPAM 仍应按身份释放可释放记录。
```

同一 CNI\_CONTAINERID/IFNAME 组合在未 DEL 前不应重复 ADD。DEL 需接受重复调用；插件应尽力回收已创建部分。失败时不通过删除整个共享 IPAM 目录来「重置」，而要核对配置、附件身份、残留接口与分配记录。

</details>

## 原理深读

### 插件链是有顺序的协议

CNI 规范 1.0.0 定义通过环境变量与 stdin JSON 调用插件、以 stdout JSON 返回结果和错误。多插件配置按顺序 ADD，后继接收 prevResult；删除按逆序处理以解除后加的修改。主插件也可委派 IPAM，containernetworking/plugins v1.5.1 的 bridge 与 host-local 源码分别显示链路配置和本地分配。规范版本、库发布版本和插件包版本不同，不能从一个 v1.x 字符串推断所有行为一致。

### 部分失败需要分别核对

一个 ADD 可能已拿到地址，却在创建 veth、配置路由或后续插件阶段失败。CNI 的回滚与运行时清理旨在解除已做修改，但进程中断、身份漂移和版本缺陷仍需观察。接口消失不证明地址已回收，IPAM 记录消失也不证明转发规则全无残留。由运行时保存的网络配置、附件 ID、IFNAME 与结果来定位；生产上手工再跑 CNI 会与管理器竞争，本课只给隔离阅读对照。

## 迁移练习

ADD 返回错误，netns 随后被销毁，重试新 Pod 时提示地址池耗尽。哪组证据最能区分残留分配与真实占用？

1. 核对插件版本、CNI\_PATH 与执行权限
2. 核对分配记录、DEL 回执与活对象
3. 核对 CIDR 掩码、网关与默认路由
4. 核对 ADD 结果、接口地址与 Pod IP

<details>
<summary>展开迁移题答案</summary>

答案：第 2 项。

要区别残留记录与真实占用，需把分配、回收调用和存活对象按附件身份连接。版本/权限可解释调用失败，CIDR 可解释池容量，但都不能单独证明某个分配是否仍被占用。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

接口消失，是否就证明地址已经回收？

CNI 1.0.0、host-local v1.5.1。只看同一附件清理后的两个残留项，netns 可读，附件身份已核对，不推导其他转发规则。

| 组别 | 附件接口 | IPAM 分配记录 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍存在 | 仍占用 | 接口与分配记录均残留 | 链路对象和本地地址账本是不同对象。两个都留下，不能把一次清理返回当作资源已回收。 | 按网络名、附件身份和接口名关联接口与自有分配记录。 |
| B | 仍存在 | 已释放 | 接口残留，分配记录已释放 | IPAM 回收不自动证明链路已移除。地址记录释放不能作为接口清理的替代证据。 | 核对该附件接口的实际归属及对应地址记录，不查看无关分配。 |
| C | 已消失 | 仍占用 | 接口消失，地址记录仍占用 | 链路删除与本地分配解除可在部分失败中不一致。接口不见不能排除地址池残留占用。 | 将 DEL 回执、同一附件分配记录与活对象对应，区分残留和真实使用。 |
| D | 已消失 | 已释放 | 接口与分配记录均已清理 | 这两个残留项已经回收，但没有覆盖插件链可能设置的全部路由或转发规则。 | 复核同一身份的成员与分配记录，并按插件链范围另查其他自有资源。 |

</details>

## 独立复现与预检

本课为 CNI 协议与 plugins v1.5.1 的阅读对照，未在主机运行插件。离线检查 result 中接口下标，并将 ADD/CHECK/DEL 的输入与源码对照。实际复现必须另有可丢弃 netns、独立 IPAM 数据目录、插件配置与资源所有权；条件不足即停止。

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

预期与验证：离线输出地址归属 eth0；能解释同一附件的 ID/IFNAME、prevResult、逆序 DEL 与 IPAM 本地状态。

## 清理

离线检查不创建资源。实际插件实验只能按同一配置与附件身份 DEL，确认接口、路由和自有分配记录消失；禁止清空共享 IPAM 目录。

## 关联实测

- [沿 veth 与网桥定位一次通信中断](observation-linux-veth-bridge.md)：端点计数包含 ARP 等协议，不是逐包抓包。未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。192.0.2.0/24 为隔离实验中的文档地址。

## 来源

教学推演：全部终端与分配样例为教学推演；按 CNI spec 1.0.0、plugins v1.5.1 与 containerd v1.7.29 阅读。现有 Linux 实验只验证手工 veth/bridge，未运行 CNI 或 IPAM。

- [containernetworking/cni spec-v1.0.0: SPEC.md](<https://raw.githubusercontent.com/containernetworking/cni/spec-v1.0.0/SPEC.md>)
- [containernetworking/plugins v1.5.1: plugins/ipam/host-local/main.go](<https://raw.githubusercontent.com/containernetworking/plugins/v1.5.1/plugins/ipam/host-local/main.go>)
- [containernetworking/plugins v1.5.1: plugins/main/bridge/bridge.go](<https://raw.githubusercontent.com/containernetworking/plugins/v1.5.1/plugins/main/bridge/bridge.go>)
- [containerd/containerd v1.7.29: pkg/cri/server/sandbox\_run.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/pkg/cri/server/sandbox_run.go>)

## 关联课程与演练

- [cri-sandbox](cri-sandbox.md)
- [veth-pair](veth-pair.md)
- [bridge-fdb](bridge-fdb.md)
- [cni-fail](cni-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
