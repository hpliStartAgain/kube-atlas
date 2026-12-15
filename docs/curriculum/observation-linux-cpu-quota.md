# 2 秒计算中的 CPU 配额与节流

同一段有界计算在 1 核、0.2 核与恢复 1 核时，哪些计数会变化？

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。

## 观察 1

```bash
# 脚本向独立子组写入，然后执行固定 2 秒 Python 循环
(c / "cpu.max").write_text("100000 100000")
before = stat_map(c / "cpu.stat")
```

<details>
<summary>展开实测输出与解释</summary>

```text
cpu.max=100000 100000
wallSeconds≈2.000
userSeconds=2.016603
Δnr_periods=21
Δnr_throttled=0
Δthrottled_usec=0
```

初始 1 核样本提供基线；用户态 CPU 时间包含解释器启动，循环墙钟从循环前开始。

</details>

## 观察 2

```bash
(c / "cpu.max").write_text("20000 100000")
# 同一固定 2 秒计算；从组外再次读取 cpu.stat
```

<details>
<summary>展开实测输出与解释</summary>

```text
cpu.max=20000 100000
wallSeconds≈2.000
userSeconds≈0.426671
Δnr_periods=21
Δnr_throttled=21
Δthrottled_usec=1632851
```

0.2 核配额样本消耗的 CPU 时间减少，并出现实际节流计数。

</details>

## 观察 3

```bash
(c / "cpu.max").write_text("100000 100000")
# 再次执行同一固定 2 秒计算并读回
```

<details>
<summary>展开实测输出与解释</summary>

```text
cpu.max=100000 100000
wallSeconds≈2.000
Δnr_periods=20
userSeconds=2.018397
Δnr_throttled=0
Δthrottled_usec=0
emptyAfter=true（全部样本）
```

恢复 1 核后的计数与 CPU 时间支持配额变化的受控对照。三个样本使用独立叶组，父组持续限制总资源。

</details>

## 适用边界

单线程、每组 2 秒；未验证 cpu.weight 竞争、多线程尾延迟、OOM、PID 耗尽或 cgroup v1。计数不是固定的跨环境期望值。

## 清理回读

每组计算结束后 cgroup.procs 为空；本次父子 cgroup 全部删除，实验目录已回收。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [cpu-quota](cpu-quota.md)
- [cpu-latency](cpu-latency.md)
- [pids-limit](pids-limit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
