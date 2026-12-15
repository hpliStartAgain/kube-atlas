# 空闲机器为什么也会 CPU 节流？

把配额除以周期，比较 cgroup v1 历史样本与 v2 的基线、受限、恢复三组实测。

从进程到文件系统 · 第 5 项 · 预计 35 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/cpu-quota) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：可运行任务
- 1：周期预算
- 2：CPU 执行
- 3：节流等待
- 4：统计采样

## 本课问题

20 ms / 100 ms 限制的是速度、总时间，还是可同时运行的线程数？

## 步骤 1：先判定 cgroup 版本和路径

控制文件与时间单位必须随版本解释。

### 操作

```bash
cat /proc/self/cgroup
findmnt -t cgroup,cgroup2
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
旧 v1：2:cpu,cpuacct:/atlas-demo
新 v2：0::/atlas-demo
v1：cpu.cfs_quota_us / cpu.cfs_period_us
v2：cpu.max
```

路径均为教学伪名；从 /proc 的路径到目录还需结合挂载根与 cgroup Namespace，不能直接把未知字符串拼到 /sys/fs/cgroup。旧容器 quota=-1、shares=1024，加入资源组不等于设置硬上限。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。 v2 行形态为教学示例；新实测确认为 cgroup v2。

</details>

## 步骤 2：把配额转成核当量

将 CPU 总时间预算与墙钟时间分开。

### 先预测

v2 cpu.max=20000 100000。两个持续可运行线程能同时占用 2 核；忽略祖先限制、调度开销和时间片细节，只按预算计算，哪个预测成立？

1. 每线程有 20 ms，约 20 ms 墙钟后耗尽
2. 整组有 100 ms，耗尽时刻由权重决定
3. 整组有 20 ms，约 10 ms 墙钟后耗尽

### 操作

```bash
python3 -c "print(20000/100000)"
# 历史组：cat cpu.cfs_quota_us cpu.cfs_period_us cpu.stat
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
0.2
历史：wall=5.05s cpu_user=1.03s cpu_sys=0.01s
nr_periods=51 nr_throttled=51
throttled_time=4024684812 ns
```

配额是每周期所有相关任务共享的 CPU 时间，0.2 是核当量，不要求线程只能运行在某一个指定 CPU。墙钟、进程 CPU 时间和组节流统计采样边界不同，数值近似相关，不能写成严格相加恒等式。

答案：第 3 项。

20 ms 是全组每个 100 ms 周期共享的 CPU 时间；两个线程同时消耗时，理想模型约 10 ms 墙钟用完。每线程各领 20 ms 会把总预算重复计算。100 ms 是周期长度，不是本组配额；weight 控制竞争份额，不能增加这个硬预算。实际耗尽与恢复时点还受运行队列、时间片和祖先组影响，不能把理想值当作实测尾延迟。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 3：记录 1 核基线

没有基线就难判断是负载变化还是配额作用。

### 操作

```bash
# 固定脚本建立独立叶组并从组外采样
(c / "cpu.max").write_text("100000 100000")
# 同一段 2 秒单线程计算
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
wallSeconds≈2.000
userSeconds=2.016603
Δnr_periods=21
Δnr_throttled=0
Δthrottled_usec=0
```

userSeconds 从解释器进程启动开始记，循环墙钟从循环前开始记，所以它可略大于 2。组与任务启动开销影响测量，iterations 只是相同程序在此条件下的工作量代理。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 步骤 4：只把配额降为 0.2 核

用实际增量而非配置存在证明节流发生。

### 操作

```bash
(c / "cpu.max").write_text("20000 100000")
# 同一计算前后读取 cpu.stat
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
wallSeconds≈2.000
userSeconds≈0.426671
Δnr_periods=21
Δnr_throttled=21
Δthrottled_usec=1632851
```

CPU 时间下降且节流计数增加，支持配额确实约束该有界单线程负载。v2 throttled\_usec 为微秒，旧 v1 throttled\_time 为纳秒；相同数字不能直接比较。nr\_throttled/periods 是发生节流的周期比例，不是请求延迟比例。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 步骤 5：恢复配额再采样

用恢复对照检验因果方向。

### 操作

```bash
(c / "cpu.max").write_text("100000 100000")
# 新叶组再跑相同 2 秒计算
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
userSeconds=2.018397
Δnr_periods=20
Δnr_throttled=0
Δthrottled_usec=0
emptyAfter=true（全部样本）
```

恢复组 CPU 时间回升且无节流增量。三个独立叶组的父组一直限制为 1 核，因此不是取消所有保护。没有实测权重竞争、多线程尾延迟或业务请求，不能把单线程结果写成 P99 改善。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 原理深读

### 带宽和权重是两种调度条件

cpu.max 的 quota/period 限制周期内累计 CPU 时间，max 表示该层没有配额上限；祖先组仍可更严格。v1 使用两个 cfs 文件，-1 表示该层不设配额。cpu.shares 与 v2 cpu.weight 表示竞争份额，值域和映射不同，不能把 shares=1024 原样写作 weight=1024。

源码阅读题：在 Linux v5.14 throttle\_cfs\_rq() 中，哪一段把耗尽运行时间的队列从可调度层级移开？恢复又依靠什么带宽周期？这条路径解释为何主机空闲仍可节流；如果任务根本没有持续可运行工作，低用量不能反证配额没有生效。

### 多线程共享预算，但等待时间不是固定公式

假设 4 个线程能同时在 4 核运行，100 ms 总 CPU 预算可在约 25 ms 墙钟内消耗，这是理想化推演；实际受 CPU 亲和性、工作间隙、组层级和调度实现影响。线程数不由 quota 直接限制，能并发不等于能持续运行。

节流时间可包含多个运行队列的等待，不能一般化为墙钟减 CPU 时间。业务延迟还可能由锁、I/O、GC 或上游等待主导。迁移到线上时，应同步采样组配额、祖先限制、cpu.stat 增量、可运行负载与请求延迟，再设计有界单变量对照。

## 迁移练习

叶组 cpu.max=max 100000，父组 cpu.max=20000 100000。父组下只有这个叶组有持续负载，同期父组 Δnr\_throttled=18。当前支持哪项判断？

1. 父组预算可约束这个叶组
2. 叶组写 max 后，祖先带宽限制不再参与调度
3. 父组计数只反映同级其他任务受到的限流

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

max 仅取消叶组这一层的配额，不能放宽父组预算；父组节流增量与唯一活跃叶组的负载相容。若有同级负载，确实需要分辨预算由谁消耗，但题设已排除该候选。此证据支持存在祖先约束，还没有请求时序或对照，不能单独判定它主导业务延迟。

</details>

## 独立复现与预检

项目根目录、Python 3，可只读回放完整三组数值。真实复现需审阅 Linux 实验包并在独立可丢弃 Linux 按其预检执行；不直接修改现用 cgroup。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import json
from pathlib import Path
a=json.loads(Path("labs/linux/measurements.json").read_text())["topics"]["cgroup-v2"]["observations"]
for x in a:
 print(x["cpuMax"],x["workload"]["userSeconds"],x["statDelta"]["nr_throttled"],x["statDelta"]["throttled_usec"])
PY
python3 labs/linux/linux-lab.py
```

预期与验证：三组分别出现 0、21、0 次节流增量，默认脚本仅预览；真实执行每组 2 秒、总上限 180 秒，值允许随环境变化。

## 清理

回放无资源写入。真实固定脚本检查每组 cgroup.procs 为空后删除自有层级；若组仍有任务或宿主压力异常，停止并保留失败，不移动他人 PID。

## 关联实测

- [2 秒计算中的 CPU 配额与节流](observation-linux-cpu-quota.md)：单线程、每组 2 秒；未验证 cpu.weight 竞争、多线程尾延迟、OOM、PID 耗尽或 cgroup v1。计数不是固定的跨环境期望值。
- [Pod、sandbox、task 与 cgroup 怎样对应](observation-k8s-cri-task-cgroup.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。 此项仅在实验所在节点获得授权后只读执行；普通集群实验不要求宿主权限。 containerd metadata 未单独采集，CRI 返回 status.id 的显式比较未单独归档；只展示已保存的关联关系。

## 来源

现场实测：主体为 2026-12-15 的 v2 单线程三组对照；v1 数值来自 2026-12-14 原笔记。权重竞争和多线程时间线仅作原理推演。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3

- [cgroup v2 CPU 控制器](<https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu>)
- [CFS 带宽控制](<https://docs.kernel.org/scheduler/sched-bwc.html>)
- [Linux v5.14 throttle\_cfs\_rq](<https://github.com/torvalds/linux/blob/v5.14/kernel/sched/fair.c#L4799>)

## 关联课程与演练

- [memory-oom](memory-oom.md)
- [pids-limit](pids-limit.md)
- [pid-proc](pid-proc.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
