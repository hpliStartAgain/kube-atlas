<a id="空闲机器为什么也会-cpu-节流"></a>

# 机器明明有空闲 CPU，任务却在等配额

同一段计算先在 1 核下跑，再压到 0.2 核，最后放回来。每次都看 CPU 时间和节流增量怎么变，顺便分清 v1、v2 的单位。

## 本课问题

每 100 ms 给 20 ms CPU 时间，两个线程同时跑，这 20 ms 怎么花？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cpu-quota) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先判定-cgroup-版本和路径"></a>

## 步骤 1：先看是 v1 还是 v2，进程到底在哪个组

v1 和 v2 的控制文件、时间单位都不一样，先弄清读的是哪套、进程实际挂在哪个目录。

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

v1 把配额和周期分成 cpu.cfs\_quota\_us、cpu.cfs\_period\_us 两个文件，v2 合进一个 cpu.max。

/proc 里看到的路径还要结合挂载根和 cgroup Namespace 才能找到真实目录，别直接拼到 /sys/fs/cgroup 后面就去读。

证据说明：v1 为 2026-12-14 / cgroup v1 实录，v2 行展示路径格式；目录仍需结合挂载定位。

</details>

<details>
<summary>补充说明</summary>

路径是教学名称。v1 那行来自 2026-12-14 的 cgroup v1 实录，v2 那行只是展示路径格式。

</details>

<a id="步骤-2把配额转成核当量"></a>

## 步骤 2：20 ms 一个周期，折合多少核

把周期预算换算成核数，再对着墙钟和 CPU 时间看，后面的节流统计才读得懂。

### 先预测

v2 设了 cpu.max=20000 100000，两个线程一直有活干，能同时占 2 核。不管祖先限制、调度开销和时间片，只算预算，会怎样？

1. 每个线程各有 20 ms，约 20 ms 墙钟后用完
2. 整组共用 100 ms，什么时候用完看权重
3. 整组共用 20 ms，约 10 ms 墙钟后用完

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

20000/100000 是 0.2，意思是这组任务每个周期一共能花 0.2 核的 CPU 时间。它不规定线程只能跑在哪颗 CPU 上。

旧样本跑了 5.05s 墙钟，CPU 只用了 cpu\_user=1.03s、cpu\_sys=0.01s，51 个周期全被节流。大约五分之一的时间在跑，其余时间在等下一个周期。

答案：第 3 项。

20000 是整组在每个 100000 微秒周期里共用的 20 ms。两个线程一起花，理想情况下大约 10 ms 墙钟就花完了。

按每个线程 20 ms 算，是把配额算了两遍。100 ms 是周期长度，不是预算；weight 决定抢的时候谁多谁少，也不会把硬预算变多。真实的耗尽和恢复还受运行队列、时间片和祖先组影响，这个理想值别当成实测的尾延迟。

证据说明：2026-12-14，Linux 4.9 的配额计算与计时记录。

</details>

<details>
<summary>补充说明</summary>

墙钟、进程 CPU 时间和组节流统计各有各的采样边界，数值大致对得上，但别写成严格的加减等式。

</details>

<a id="步骤-3记录-1-核基线"></a>

## 步骤 3：先跑一遍 1 核基线

受限之前，先用同一个程序、同样时长跑出基线，不然分不清是负载变了还是配额在起作用。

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

2 秒左右的循环，userSeconds=2.016603，一次节流都没有。用户态时间比 2 秒还多一点，是因为它从解释器启动就开始算，墙钟是从循环开始才算。

证据说明：2026-12-15，独立 v2 叶组的 1 核基线，从组外采样。

</details>

<details>
<summary>补充说明</summary>

命令取自 linux-lab.py。c 是脚本建好的独立叶组，采样进程在组外。

</details>

<a id="步骤-4只把配额降为-02-核"></a>

## 步骤 4：把预算压到 0.2 核

写进新配额，再读同一段计算前后的 cpu.stat 增量，看这次负载是不是真撞上了节流。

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

墙钟还是 2 秒左右，userSeconds 掉到约 0.426671。21 个周期里有 21 次节流，Δthrottled\_usec=1632851，配额实打实地卡住了这段计算。

线上看节流，nr\_throttled 除以 nr\_periods 是被节流的周期占比，不是慢请求的占比。

证据说明：同日另一叶组使用 0.2 核配额，记录相同计算前后的增量。

</details>

<details>
<summary>补充说明</summary>

v2 的 throttled\_usec 单位是微秒，v1 的 throttled\_time 是纳秒，数字一样也不能直接比。

</details>

<a id="步骤-5恢复配额再采样"></a>

## 步骤 5：把预算放回去，再跑一次

新建一个叶组跑同一段计算，看预算放回来以后 CPU 时间和节流计数是不是也跟着回来。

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

回到 1 核，userSeconds=2.018397，节流增量是 0。三个样本用的都是独立叶组，父组一直限在 1 核，所以放开叶组并没有把保护全拆掉。所有样本的 emptyAfter 都是 true。

这三组只跑了单线程。权重竞争、多线程的尾延迟、真实业务请求都没测，别据此说 P99 好了。

证据说明：同日恢复组与清理采样，父组始终保留 1 核限制。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="带宽和权重是两种调度条件"></a>

### 配额花完了，空闲 CPU 也补不上

cpu.max 的 quota/period 限的是一个周期里累计花掉的 CPU 时间。写 max 只表示这一层不设上限，祖先组可能更紧。v1 用两个 cfs 文件，写 -1 同样只取消本层配额。

权重管的是抢的时候怎么分。v1 的 cpu.shares 和 v2 的 cpu.weight 取值范围、映射方式都不一样，shares=1024 不能照抄成 weight=1024。权重调得再高，也不会让已经设好的周期预算变多。

想看内核怎么做，可以拿着受限组的 cpu.stat 去读 Linux v5.14 的 throttle\_cfs\_rq()。先找哪一段把时间花光的队列从可调度层级里摘掉，再找它靠哪个带宽周期恢复。主机明明有空闲 CPU，任务却还被节流，原因就在这条路径上。反过来，任务本身没多少活要跑，用量自然就低，这时别急着说配额没生效。

<a id="多线程共享预算但等待时间不是固定公式"></a>

### 线程能一起跑，预算还是整组共用

设想 4 个线程能同时在 4 核上跑，100 ms 的总预算大约 25 ms 墙钟就用光了。这是理想推演，实际还要看 CPU 亲和性、工作间隙、组层级和调度实现。quota 不直接限线程数，能并发跑也不等于能一直跑。

节流时间可能把好几个运行队列的等待都算进去，不能一概当成墙钟减 CPU 时间。业务请求慢，可能主要卡在锁、I/O、GC 或上游，看到节流不等于找到了主要延迟。

线上要判断配额和业务表现的关系，就把组配额、祖先限制、cpu.stat 增量、可运行负载和请求延迟放在同一段时间里采，再做一个限定资源和时长的单变量对照。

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

叶组 cpu.max=max 100000，父组 cpu.max=20000 100000。父组下只有这个叶组在持续跑，同期父组 Δnr\_throttled=18。能得出哪个判断？

1. 父组的预算仍然在卡这个叶组
2. 叶组设成 max 后就不受祖先带宽限制
3. 父组的计数只反映同级其他任务被限流

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

max 只取消了叶组这一层的配额，祖先的预算照样生效。父组下只有这一个叶组在跑，父组的节流增量就是它撞上了祖先的限制。

以为设了 max 就彻底放开，是最常见的误会。同级负载这个可能，题目已经排除了。至于这些节流是不是业务延迟的主因，没有同期请求时序和对照，还下不了结论。

</details>

## 独立复现与预检

在项目根目录用 Python 3 只读回放完整的三组数据。要在真机复现，先读一遍 Linux 实验包，再找一台独立、用完可丢的 Linux 按预检执行。别直接改正在用的 cgroup。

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

预期与验证：公开回放的三组节流增量依次是 0、21、0，默认脚本只预览计划。真跑时每组 2 秒，总上限 180 秒，读数会随环境浮动。


## 清理

回放不写资源配置。真跑时，固定脚本先看每个组的 cgroup.procs 已经空了，再删自己建的层级。组里还有任务、或者宿主压力不正常，就停下留着失败记录，别去挪别人的 PID。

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

- [进程以 137 退出，谁杀的？](memory-oom.md)
- [pids.max=5，为什么起不了五个子进程？](pids-limit.md)
- [自己是 PID 1，ps 却列出了一屏宿主进程](pid-proc.md)

上一篇：[挂载表分开了，新挂载还会传过去吗？](mount-propagation.md) · 下一篇：[进程以 137 退出，谁杀的？](memory-oom.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
