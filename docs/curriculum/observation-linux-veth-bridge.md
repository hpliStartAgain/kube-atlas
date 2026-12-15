# 沿 veth 与网桥定位一次通信中断

关闭一个桥端口后，同一请求在哪里中断，恢复哪个条件可以重新成功？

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
<summary>展开实测输出与解释</summary>

```text
path=peer-a → host-a → br-lab → host-b → peer-b
bridgePorts=[host-a,host-b], master=br-lab
left route dev=peer-a, gateway absent
```

上述接口全部位于隔离 netns；两对 veth 经同一网桥连接，左右使用文档网段。

</details>

## 观察 2

```bash
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
# 从各自 netns 用 ip -j -s link show 采样四端点
```

<details>
<summary>展开实测输出与解释</summary>

```text
正常：rc=0，1 发 1 收
peer-a Δrx=2 Δtx=2
host-a Δrx=2 Δtx=2
host-b Δrx=2 Δtx=2
peer-b Δrx=2 Δtx=2
```

四端点都有双向计数，与桥成员关系和路由共同支持这条二层路径。

</details>

## 观察 3

```bash
ip link set host-b down
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
```

<details>
<summary>展开实测输出与解释</summary>

```text
faultPortUp=false
故障：rc=1，1 发 0 收
```

只关闭 host-b；同一有界请求随之失败。

</details>

## 观察 4

```bash
ip link set host-b up
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
```

<details>
<summary>展开实测输出与解释</summary>

```text
恢复：rc=0，1 发 1 收
groupEmptyAfter=true
hostLinksEqual=true
```

只恢复同一桥端口，请求成功；退出自有 netns 后宿主网卡名称集合保持一致。

</details>

## 适用边界

端点计数包含 ARP 等协议，不是逐包抓包。未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。192.0.2.0/24 为隔离实验中的文档地址。

## 清理回读

两个子 netns 进程已结束，外层 netns 退出，实验接口被回收；自有 cgroup 与目录已删除。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [veth-pair](veth-pair.md)
- [bridge-fdb](bridge-fdb.md)
- [route-nat](route-nat.md)
- [cni-ipam](cni-ipam.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
