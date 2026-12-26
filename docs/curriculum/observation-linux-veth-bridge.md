<a id="沿-veth-与网桥定位一次通信中断"></a>

# 关闭桥端口后，再发同一个 ping

两对 veth 经私有网桥连接，只改变一个桥端口的状态，成员关系、计数和请求结果能支持什么判断？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/linux-veth-bridge/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。

## 观察 1

```bash
ip link add br-lab type bridge
ip link add host-a type veth peer name peer-a
ip link set peer-a netns "$LEFT_PID"
ip link set host-a master br-lab
# 右侧同样建立 host-b/peer-b；固定脚本配置文档地址和链路状态
```

<details>
<summary>看实测输出与解释</summary>

```text
path=peer-a → host-a → br-lab → host-b → peer-b
bridgePorts=[host-a,host-b], master=br-lab
left route dev=peer-a, gateway absent
```

先沿 path 对照接口归属。host-a 和 host-b 都是 br-lab 的桥端，各自通过 veth 连接子 netns 中的 peer。左端路由选择 peer-a，且没有 gateway。全部接口都在隔离 netns 中，左右使用文档网段，不连接宿主网络。

</details>

## 观察 2

```bash
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
# 从各自 netns 用 ip -j -s link show 采样四端点
```

<details>
<summary>看实测输出与解释</summary>

```text
正常：rc=0，1 发 1 收
peer-a Δrx=2 Δtx=2
host-a Δrx=2 Δtx=2
host-b Δrx=2 Δtx=2
peer-b Δrx=2 Δtx=2
```

这次 ping 为 1 发 1 收，四个端点的 RX/TX 增量都为 2。结合前一步的桥成员和路由，可以支持这条二层连接关系。计数还包含 ARP 等协议，不能把每个增量都当作 ICMP，也不能据此还原逐包转发过程。

</details>

## 观察 3

```bash
ip link set host-b down
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
```

<details>
<summary>看实测输出与解释</summary>

```text
faultPortUp=false
故障：rc=1，1 发 0 收
```

本步只把 host-b 置 down。faultPortUp=false 与 ping 的 rc=1、1 发 0 收同时出现，记录了改动后的失败。此时先保留这个对照，下一步还需恢复同一端口再请求，不能仅凭一次失败推断所有网络环节。

</details>

## 观察 4

```bash
ip link set host-b up
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
```

<details>
<summary>看实测输出与解释</summary>

```text
恢复：rc=0，1 发 1 收
groupEmptyAfter=true
hostLinksEqual=true
```

只把 host-b 恢复为 up，同一个有界 ping 又变成 rc=0、1 发 1 收，支持本次桥端口故障的定位。groupEmptyAfter=true 确认样本无残留进程，hostLinksEqual=true 只说明宿主网卡名称集合与实验前相同。

</details>

## 适用边界

192.0.2.0/24 只用于隔离实验中的文档地址。端点计数包含 ARP 等协议，本次没有逐包抓包，也未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。

## 清理回读

两个子 netns 进程已结束，随后外层 netns 退出，实验接口随之回收。自有 cgroup 和唯一实验目录已删除。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [Network Namespace 与 veth：给容器接出第一根网线](veth-pair.md)
- [网桥：宿主机里的一台虚拟交换机](bridge-fdb.md)
- [路由与 NAT：让容器走出这台机器](route-nat.md)
- [CNI：Pod 的网络是谁接的](cni-ipam.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
