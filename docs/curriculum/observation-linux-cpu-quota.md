<a id="2-秒计算中的-cpu-配额与节流"></a>

# 同样计算 2 秒，CPU 时间去了哪里

单线程循环都运行约 2 秒，把配额从 1 核改成 0.2 核再恢复，怎样用 cpu.stat 判断是否发生节流？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/linux-cpu-quota/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。

## 观察 1

```bash
# 脚本向独立子组写入，然后执行固定 2 秒 Python 循环
(c / "cpu.max").write_text("100000 100000")
before = stat_map(c / "cpu.stat")
```

<details>
<summary>看实测输出与解释</summary>

```text
cpu.max=100000 100000
wallSeconds≈2.000
userSeconds=2.016603
Δnr_periods=21
Δnr_throttled=0
Δthrottled_usec=0
```

先把 cpu.max 的两个数读成每 100000 微秒最多使用 100000 微秒 CPU 时间。基线的节流增量均为 0。userSeconds=2.016603 包含解释器启动以来的用户态 CPU 时间，wallSeconds 却从循环前计时，不能把两者当作起止完全相同的测量。

</details>

## 观察 2

```bash
(c / "cpu.max").write_text("20000 100000")
# 同一固定 2 秒计算；从组外再次读取 cpu.stat
```

<details>
<summary>看实测输出与解释</summary>

```text
cpu.max=20000 100000
wallSeconds≈2.000
userSeconds≈0.426671
Δnr_periods=21
Δnr_throttled=21
Δthrottled_usec=1632851
```

循环的墙钟仍约为 2 秒，但配额变成每周期 20000 微秒，userSeconds 降到约 0.426671。再对照 Δnr\_throttled=21 和 Δthrottled\_usec=1632851，才能确认本次确实出现节流。只看到 CPU 时间变少，还不足以作出同样判断。

</details>

## 观察 3

```bash
(c / "cpu.max").write_text("100000 100000")
# 再次执行同一固定 2 秒计算并读回
```

<details>
<summary>看实测输出与解释</summary>

```text
cpu.max=100000 100000
wallSeconds≈2.000
Δnr_periods=20
userSeconds=2.018397
Δnr_throttled=0
Δthrottled_usec=0
emptyAfter=true（全部样本）
```

恢复 100000 100000 后，userSeconds 回到 2.018397，节流次数和时长增量都归零。这与受限样本形成配额对照。三个样本使用独立叶组，父组始终限制总资源。emptyAfter=true 另行确认每个样本结束后组内无进程。

</details>

## 适用边界

这是单线程、每组 2 秒的有界对照，计数会随环境变化。未验证 cpu.weight 竞争、多线程尾延迟、OOM、PID 耗尽或 cgroup v1，不能用本组数字推算业务性能。

## 清理回读

每组计算结束后均读到空的 cgroup.procs。本次父子 cgroup 全部删除，唯一实验目录已回收。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)
- [CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md)
- [pids.max=5，为什么起不了五个子进程？](pids-limit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
