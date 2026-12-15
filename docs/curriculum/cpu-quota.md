<a id="空闲机器为什么也会-cpu-节流"></a>

# 机器有空闲 CPU，任务却在等配额

同一段计算分别在 1 核基线、0.2 核受限和恢复条件下运行。对照 CPU 时间与节流增量，并核对 v1、v2 的统计单位。

## 本课问题

每 100 ms 给 20 ms CPU 时间，两个线程同时运行时，这份预算怎样使用？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cpu-quota) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先判定-cgroup-版本和路径"></a>

## 步骤 1：确认控制器版本和实际路径

先确认读的是 v1 还是 v2，以及进程实际属于哪个目录，后面才不会用错控制文件和时间单位。

### 操作

```bash
cat /proc/self/cgroup
findmnt -t cgroup,cgroup2
```

<details>
<summary>看输出与解释</summary>

```text
旧 v1：2:cpu,cpuacct:/atlas-demo
新 v2：0::/atlas-demo
v1：cpu.cfs_quota_us / cpu.cfs_period_us
v2：cpu.max
```

v1 的配额与周期分别使用 cpu.cfs\_quota\_us、cpu.cfs\_period\_us，v2 则合在 cpu.max。这里的路径是教学名称。从 /proc 路径定位实际目录，还需结合挂载根与 cgroup Namespace，不能直接把未知字符串拼到 /sys/fs/cgroup。

证据说明：v1 为 2026-12-14 / cgroup v1 实录，v2 行展示路径格式；目录仍需结合挂载定位。

</details>

<a id="步骤-2把配额转成核当量"></a>

## 步骤 2：算出 20 ms 对应多少 CPU

先把周期预算换成核当量，再看墙钟与 CPU 时间，才能读懂后面的节流统计。

### 先预测

v2 的 cpu.max=20000 100000，两个持续可运行线程可以同时占用 2 核。忽略祖先限制、调度开销和时间片细节，只计算预算，会发生什么？

1. 每个线程各有 20 ms，约 20 ms 墙钟后耗尽
2. 整组共享 100 ms，耗尽时刻由权重决定
3. 整组共享 20 ms，约 10 ms 墙钟后耗尽

### 操作

```bash
python3 -c "print(20000/100000)"
# 历史组：cat cpu.cfs_quota_us cpu.cfs_period_us cpu.stat
```

<details>
<summary>看输出与解释</summary>

```text
0.2
历史：wall=5.05s cpu_user=1.03s cpu_sys=0.01s
nr_periods=51 nr_throttled=51
throttled_time=4024684812 ns
```

20000/100000 得到 0.2，表示这组任务每周期共享的 CPU 时间预算所对应的核当量。它不要求线程只能在某一个指定 CPU 上运行。

旧样本用去 5.05s 墙钟，记录 cpu\_user=1.03s、cpu\_sys=0.01s，51 个周期都发生了节流。墙钟、进程 CPU 时间和组节流统计各有采样边界，数值虽近似相关，却不能写成严格的相加恒等式。

答案：第 3 项。

20000 是整组在每个 100000 微秒周期内共享的 20 ms CPU 时间。两个线程同时消耗，理想模型中约 10 ms 墙钟就会用完。给每线程各算 20 ms，重复计算了配额。100 ms 是周期长度，weight 决定竞争份额，并不增加硬预算。实际耗尽和恢复还受运行队列、时间片与祖先组影响，理想值不能当作实测尾延迟。

证据说明：2026-12-14，Linux 4.9 的配额计算与计时记录。

</details>

<a id="步骤-3记录-1-核基线"></a>

## 步骤 3：先测 1 核基线

受限组要有同程序、同运行时长的基线，才能区分负载变化与配额作用。

### 操作

```bash
# 固定脚本建立独立叶组并从组外采样
(c / "cpu.max").write_text("100000 100000")
# 同一段 2 秒单线程计算
```

<details>
<summary>看输出与解释</summary>

```text
wallSeconds≈2.000
userSeconds=2.016603
Δnr_periods=21
Δnr_throttled=0
Δthrottled_usec=0
```

约 2 秒的循环墙钟内，userSeconds=2.016603，节流增量为 0。userSeconds 从解释器进程启动开始计时，wallSeconds 从循环前开始计时，所以两者起点不同，用户态 CPU 时间可以略大于 2 秒。

这段命令取自 linux-lab.py。c 由脚本建立的独立叶组提供，采样进程位于组外。

证据说明：2026-12-15，独立 v2 叶组的 1 核基线，从组外采样。

</details>

<a id="步骤-4只把配额降为-02-核"></a>

## 步骤 4：把预算降到 0.2 核

配置写入后，再读相同计算前后的 cpu.stat 增量，确认这次负载有没有真正遇到节流。

### 操作

```bash
(c / "cpu.max").write_text("20000 100000")
# 同一计算前后读取 cpu.stat
```

<details>
<summary>看输出与解释</summary>

```text
wallSeconds≈2.000
userSeconds≈0.426671
Δnr_periods=21
Δnr_throttled=21
Δthrottled_usec=1632851
```

同样约 2 秒墙钟，userSeconds 降至约 0.426671，21 个周期出现 21 次节流增量，Δthrottled\_usec=1632851。配额确实约束了这次限时单线程计算。

v2 的 throttled\_usec 以微秒计，v1 的 throttled\_time 以纳秒计，相同数字不能直接比较。nr\_throttled/periods 是发生节流的周期比例，不是请求延迟比例。

证据说明：同日另一叶组使用 0.2 核配额，记录相同计算前后的增量。

</details>

<a id="步骤-5恢复配额再采样"></a>

## 步骤 5：恢复预算后再跑一次

再用新叶组跑同一计算，检查恢复预算后 CPU 时间和节流计数是否随之变化。

### 操作

```bash
(c / "cpu.max").write_text("100000 100000")
# 新叶组再跑相同 2 秒计算
```

<details>
<summary>看输出与解释</summary>

```text
userSeconds=2.018397
Δnr_periods=20
Δnr_throttled=0
Δthrottled_usec=0
emptyAfter=true（全部样本）
```

恢复到 1 核后，userSeconds 回到 2.018397，节流增量为 0，全部样本的 emptyAfter 都是 true。三个样本使用独立叶组，父组始终限制为 1 核，因此恢复操作没有取消所有保护。

这三组没有测权重竞争、多线程尾延迟或业务请求，单线程恢复结果不能写成 P99 已改善。

证据说明：同日恢复组与清理采样，父组始终保留 1 核限制。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="带宽和权重是两种调度条件"></a>

### 有配额时，空闲 CPU 也不能补预算

cpu.max 的 quota/period 约束周期内累计 CPU 时间。写 max 只表示这一层没有配额上限，祖先组仍可能更严格。v1 分别使用两个 cfs 文件，-1 同样只取消本层配额。

权重回答的是竞争时怎样分配份额。v1 的 cpu.shares 与 v2 的 cpu.weight 值域、映射都不同，不能把 shares=1024 直接改写成 weight=1024。提高权重也不能增加已经设定的周期预算。

带着受限组的 cpu.stat 再读 Linux v5.14 的 throttle\_cfs\_rq()：哪一段把运行时间耗尽的队列移出可调度层级，恢复又依靠什么带宽周期？这条路径能解释主机有空闲 CPU 时为什么仍可节流。反过来，任务没有持续可运行工作时，用量低也不能证明配额没生效。

2026-12-14 的另一个 cgroup v1 容器样本记录 quota=-1、shares=1024，表示加入资源组并不等于设了硬上限。这两个值来自容器配置对照，不是路径识别那一步的读数。

<a id="多线程共享预算但等待时间不是固定公式"></a>

### 线程可以并发，预算仍由整组共享

假设 4 个线程能同时在 4 核运行，100 ms 总 CPU 预算可以在约 25 ms 墙钟内用完。这是理想化推演，实际结果还取决于 CPU 亲和性、工作间隙、组层级和调度实现。quota 不直接限制线程数，能并发运行也不等于能持续运行。

节流时间可能包含多个运行队列的等待，不能一般化为墙钟减去 CPU 时间。业务请求还可能主要在等锁、I/O、GC 或上游响应，看到节流不等于找到主要延迟来源。

在线上同时采样组配额、祖先限制、cpu.stat 增量、可运行负载和请求延迟，再设计限定资源与时长的单变量对照，才能判断预算与业务表现之间的关系。

完整实验脚本还记录循环计数 iterations，用作相同程序、相同条件下完成工作量的代理。解释器与任务启动也有开销，循环计数不能脱离这些条件比较。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- 可运行任务
- 周期预算
- CPU 执行
- 节流等待
- 统计采样

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

叶组 cpu.max=max 100000，父组 cpu.max=20000 100000。父组下只有这个叶组持续产生负载，同期父组 Δnr\_throttled=18。现在能支持哪项判断？

1. 父组的预算仍可约束这个叶组
2. 叶组设为 max 后不再受祖先带宽限制
3. 父组计数只反映同级其他任务的限流

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

max 只取消叶组这一层的配额，祖先预算仍然生效。当前只有这个叶组持续产生负载，父组的节流增量符合祖先约束的判断。如果还有同级负载，需要继续区分谁消耗了预算，这里已明确排除同级负载。没有同期请求时序和对照，还不能确定它是否主导业务延迟。

</details>

## 独立复现与预检

在项目根目录用 Python 3 可以只读回放完整三组数据。需要真实复现时，先审阅 Linux 实验包，再在独立可丢弃 Linux 上按预检执行。不直接修改现用 cgroup。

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

预期与验证：公开回放的三组节流增量依次为 0、21、0，默认脚本只预览计划。真实执行每组 2 秒，总上限 180 秒，读数可以随环境变化。


## 清理

回放不写资源配置。真实执行时，固定脚本先确认各组 cgroup.procs 为空，再删除自有层级。组内仍有任务或宿主压力异常时，停止并保留失败记录，不移动他人的 PID。

## 关联实测

- [同样计算 2 秒，CPU 时间去了哪里](observation-linux-cpu-quota.md)：这是单线程、每组 2 秒的有界对照，计数会随环境变化。未验证 cpu.weight 竞争、多线程尾延迟、OOM、PID 耗尽或 cgroup v1，不能用本组数字推算业务性能。
- [从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。此项只在实验所在节点获得授权后只读执行，普通集群实验不要求宿主权限。containerd metadata 未单独采集，CRI 返回 status.id 的显式比较也未单独归档，只展示已保存的关联关系。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：v2 单线程基线、受限与恢复三组对照采自 2026-12-15，完整版本见实测环境。宿主 PID 与 Namespace inode 以相等关系公开，数值保留，组与变量由 linux-lab.py 创建。

v1 计时、配置与容器配额对照来自 2026-12-14 实录，原实验期为 2026-12-11 至 2026-12-14，未在 2026-12-15 重采。历史环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。进程、路径及 Namespace 标识使用中性名称或相等关系。v2 路径格式、权重竞争与多线程时间线另作教学示例或原理推演。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3

- [cgroup v2 CPU 控制器](<https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu>)
- [CFS 带宽控制](<https://docs.kernel.org/scheduler/sched-bwc.html>)
- [Linux v5.14 throttle\_cfs\_rq](<https://github.com/torvalds/linux/blob/v5.14/kernel/sched/fair.c#L4799>)

</details>

## 关联课程与演练

- [进程以 137 结束，从哪里查原因](memory-oom.md)
- [一个进程，占了几个任务名额](pids-limit.md)
- [PID 是 1，进程列表却像在宿主机](pid-proc.md)

上一篇：[挂载隔离之后，还要查传播方向](mount-propagation.md) · 下一篇：[进程以 137 结束，从哪里查原因](memory-oom.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
