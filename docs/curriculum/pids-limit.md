<a id="只有一个进程为什么还创建不了线程"></a>

# 一个进程，占了几个任务名额

组里已有的 shell、业务线程和观察命令都会占用任务名额。用组外快照核对创建与退出，再沿祖先链查可用额度。

## 本课问题

pids.max=5，为什么不一定还能创建五个子进程？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pids-limit) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1定位任务组与限额"></a>

## 步骤 1：看组里已经有多少任务

创建之前先核对组与版本，分清进程数、线程数和可用名额。

### 先预测

一个独占叶组里只有一个单线程进程，初始 pids.current=1。它再创建三个保持存活的线程，观察器留在组外。procs 表示 cgroup.procs 的进程条目数，预期读到哪组计数？

1. procs=4，Threads=4，pids.current=4
2. procs=1，Threads=4，pids.current=1
3. procs=1，Threads=4，pids.current=4

### 操作

```bash
cat /proc/self/cgroup
# 已确认归属的 v1 或 v2 pids 组
cat "$CG/pids.current" "$CG/pids.max"
```

<details>
<summary>看输出与解释</summary>

```text
历史 v1 独立组：pids.max=5
首批 v2 实验父树保护：pids.max=64
本课线程计数补测父树保护：pids.max=16
三个窗口分别记录，不互换路径或计数
```

pids 按内核任务计数，线程也占名额，组内还可能有 shell 或采样进程。v1 的 pids 控制器可能独立挂载，v2 使用统一层级。

三个限制分别属于不同实验：Linux 4.9 的有限创建组为 max=5，linux-lab.py 的 v2 父树为 max=64，resource-lab.py 的握手线程父树为 max=16。路径与计数不能互换，线程样本只检查任务数变化，没有触发限额拒绝。

答案：第 3 项。

附加线程仍属于同一个进程，所以 cgroup.procs 的进程条目为 1，Threads 与 pids.current 都为 4。procs=4 把线程算成独立进程，pids.current=1 则漏算线程。这里没有其他组内任务或采样器，共享组仍需结合增量与完整归属判断。

证据说明：组限制分别来自 Linux 4.9 的 v1 实验、linux-lab.py 与 resource-lab.py 的 v2 父树。

</details>

<a id="步骤-2观察历史创建失败"></a>

## 步骤 2：读旧实验的创建重试

创建报错以后又成功，先按时间读有限实验，检查期间是否已有子进程退出。

### 操作

```bash
# 原笔记只运行有限 7 次、sleep 2 秒；此处回放输出
# 不在现用组制造任务耗尽
```

<details>
<summary>看输出与解释</summary>

```text
spawn #1 rc=0
spawn #2 rc=0
spawn #3 rc=0
spawn #4 rc=0
_: fork: retry: Resource temporarily unavailable
_: fork: retry: No child processes
稍后 #5 至 #7 成功，最终采样 pids.current=3
```

这个实验限定 7 次创建，每个 sleep 2 秒。早先子进程退出释放名额，后面的 #5 至 #7 才能继续成功，因此最终 pids.current=3 不能排除之前触顶。

异步启动后打印的 rc=0、shell 退避文本与实际 fork 结果不在同一采样点。No child processes 的 Bash errno 解释缺少源码或 trace，单凭这条文本还无法确认内核 pids 根因。

证据说明：2026-12-14 的有限创建实录，保留 shell 重试文本与最终计数。

</details>

<a id="步骤-3在组外取得单进程基线"></a>

## 步骤 3：让观察器留在组外

换到新样本时，先固定一个进程、一个线程的基线，避免观察命令也占用被测名额。

### 操作

```bash
# 组外观察者调用 members(group)
(group / "pids.current").read_text()
(group / "cgroup.procs").read_text()
(group / "cgroup.threads").read_text()
```

<details>
<summary>看输出与解释</summary>

```text
阶段=单进程基线
pids.current=1
cgroup.procs 行数=1
cgroup.threads 行数=1
```

受测进程就绪后等待握手，组外父进程读取三个文件：pids.current=1，cgroup.procs 与 cgroup.threads 各有一行。这是同一个普通 domain 叶组的阶段快照，没有更深子组。

members(group) 与 group 由固定 resource-lab.py 提供，片段依赖脚本上下文。组外读取让观察者不挤占被测名额。

证据说明：2026-12-15，linux-pids-count 的单线程基线，普通 domain 叶组、组外读取。

</details>

<a id="步骤-4只创建三个等待线程"></a>

## 步骤 4：等三个附加线程都就绪

基线已经取得，只增加等待线程，再比较进程列表、线程列表与任务数的变化。

### 操作

```bash
# 受测进程只创建 3 个等待事件的线程
for event in ready:
    task = threading.Thread(target=idle, args=(event,))
    task.start()
# 全部就绪后，组外再次读取三个控制文件
```

<details>
<summary>看输出与解释</summary>

```text
阶段=3 个附加线程均已就绪
pids.current=4
cgroup.procs 行数=1
cgroup.threads 行数=4
进程集合与基线相同=true
```

三个附加线程都发出就绪信号后，cgroup.procs 仍只有原来那个进程，cgroup.threads 和 pids.current 都变成 4。主线程与三个附加线程各占一个任务名额。

这些线程只等待事件，不忙循环。本次没有测任务耗尽、EAGAIN 或线程竞争，不能用这组结果代替创建拒绝实验。

证据说明：同组等待线程全部就绪后的快照，保留成员数量和进程集合判等。

</details>

<a id="步骤-5释放线程保留主进程"></a>

## 步骤 5：结束附加线程，主进程继续等

把线程退出与进程退出分开，确认任务数下降到底来自哪一次操作。

### 操作

```bash
stop.set()
for task in tasks:
    task.join(timeout=2)
# 组外等待最多 1 秒并读回
```

<details>
<summary>看输出与解释</summary>

```text
阶段=附加线程 join 完成
pids.current=1
cgroup.procs 行数=1
cgroup.threads 行数=1
进程集合与基线相同=true
```

stop.set() 后逐个 join，组外在最多 1 秒窗口内读回。线程数和任务数从 4 回到 1，进程集合仍与基线相同。

此时退出的是三个附加线程，主进程还在，不能把这一步记作整个进程已经结束。

证据说明：同组附加线程 join 后、主进程仍存活时的快照。

</details>

<a id="步骤-6让主进程退出再检查组为空"></a>

## 步骤 6：wait 主进程，核对成员归零

线程已回到基线，再让主进程退出，分别检查组是否为空和有没有发生拒绝事件。

### 操作

```bash
# 向受测进程发送固定 exit 握手，wait 后从组外读回
self.proc.wait(timeout=3)
members(group)
```

<details>
<summary>看输出与解释</summary>

```text
阶段=进程退出
workerExitCode=0
pids.current=0
cgroup.procs 行数=0
cgroup.threads 行数=0
pids.events max 增量=0
```

固定 exit 握手后，wait 实际取得 workerExitCode=0。pids.current、进程列表和线程列表都归零，pids.events max 增量为 0。

从 1 到 4、回到 1、最后到 0，验证的是任务创建、释放和进程退出。创建失败的证据仍来自旧 v1 样本。

证据说明：同一进程退出握手并 wait 后的成员与 pids.events 读回。

</details>

<a id="步骤-7给-eagain-建立其他候选"></a>

## 步骤 7：EAGAIN 还可能来自哪里

任务创建返回 EAGAIN 时，还需检查用户与系统范围的约束，不能直接认定是 pids 控制器。

### 操作

```bash
grep '^Max processes' /proc/self/limits
cat /proc/sys/kernel/threads-max
cat /proc/sys/kernel/pid_max
```

<details>
<summary>看输出与解释</summary>

```text
教学检查维度：RLIMIT_NPROC、系统任务限制、PID 分配范围、pids 层级
每项都有自己的范围和计数
```

RLIMIT\_NPROC、系统任务总量、PID 分配范围与 pids 层级都可能限制创建。只读上限还不够，需把实际任务数、用户范围、组事件和 syscall 错误的时间对应起来。

先辨认是泄漏还是合理峰值，并确认受影响工作负载的边界，不提高全局上限来试错。

证据说明：教学检查维度，用户、系统与 cgroup 限制各有自己的范围。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="pids_can_fork-检查的是层级任务预算"></a>

### 新任务要向叶组和祖先申请名额

Linux v5.14 的 pids\_can\_fork() 在创建新任务时尝试计数，失败后撤销相应记账并返回 EAGAIN。可以继续追 pids\_try\_charge()：它如何向祖先传播，为什么失败后要撤销此前累加的计数？这条路径解释了叶组还有余量、祖先却已经满了的情况。

fork 与线程创建都会产生任务，所以线程池失控也可能撞上 pids 上限。进程条目少，不表示任务名额充足。

还要留意已有任务的组织操作。迁移任务或调低 max，可能让 current 暂时大于 max。控制器主要拒绝后续创建，不能据 current&gt;max 判定内核失效，也不能推断已有任务一定会立即被杀。

<a id="采样命令属于被测系统的一部分"></a>

### 观察命令也可能占掉最后一个名额

max=5 的组里，shell、监控程序、短命外部命令和业务线程都可能争用最后的名额。组外观察器能减少这种扰动，但快照仍只代表一个时刻，子进程随时可能退出。current=3 并不能证明前一秒没有满过。

旧样本就先打印创建重试，等 sleep 退出后又创建成功。定位时要把组事件增量、任务生命周期和 syscall 错误放在同一时间窗口。shell 文本只是用户态观察，一条 No child processes 不足以确认某个 Bash 版本 bug。

2026-12-15 的 v2 对照把观察者留在组外，并通过握手固定阶段。同一个进程集合中，任务数随附加线程从 1 变 4，join 后回到 1，主进程退出后归零。这个样本没有拒绝事件，仍不能替代 EAGAIN 或祖先触顶的实测。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 现有任务 | 原有任务数是多少 |
| 新线程或进程 | 本次要新增几个任务 |
| 祖先限额 | 祖先链还有多少名额 |
| 创建拒绝 | 哪个窗口发生了拒绝 |
| 组外采样 | 观察器是否位于组外 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

叶组 pids.current=12、pids.max=32，创建任务却返回 EAGAIN。要检验并排除祖先 pids 上限触顶这一解释，优先取哪组数据？

1. 当前 UID 的任务数与 RLIMIT\_NPROC 软上限
2. 完整祖先链的限额、任务数与拒绝事件增量
3. 系统总任务数与 threads-max、pid\_max

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

先读完整祖先链的限额、同期任务数和 pids 拒绝事件，才能直接判断祖先预算。UID 任务数与 RLIMIT\_NPROC 用来查用户限制，系统总任务数与两个 sysctl 用来查全局限制，它们都可能引起 EAGAIN，但没有回答祖先是否触顶。瞬时 current 有余量，也排除不了窗口内的峰值，事件采样不足时要补更紧密的受控采样。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

新增任务前，叶组和祖先各剩几个名额？

模型采用 cgroup v2 普通 domain，只新增一个任务。创建前计数稳定，没有用户或全局任务限制。数值写作 current/max，祖先计数包含这个叶组。

| 组别 | 叶组任务数 | 祖先任务数 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 4/8 | 12/16 | 创建成功，叶组计数增至 5 | 叶组和祖先都至少还有一个名额，新任务会同时占用两层预算。这里的任务也包括线程。 | 在同一创建时刻核对叶组与祖先的计数增量，分别看进程和线程条目。 |
| B | 4/8 | 16/16 | 返回 EAGAIN，叶组仍为 4 | 叶组还有名额，祖先却已满。叶组的空余不能抵消祖先限制。 | 读完整祖先链的任务数和上限，关联本次拒绝窗口的 pids 事件。 |
| C | 8/8 | 12/16 | 返回 EAGAIN，叶组仍为 8 | 祖先还有名额，叶组自身已经满了。只看父组不能确认任务预算足够。 | 核对叶组 current/max、拒绝事件和未成功创建的任务。 |
| D | 8/8 | 16/16 | 返回 EAGAIN，两层都已满 | 两层同时达到上限，一个 errno 不会列出全部约束。只放宽其中一层，也未必能创建成功。 | 分别读取两层稳定计数与限制，并检查更高祖先是否还有约束。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 叶组余量（个） | 4 | 4 | 0 | 0 |
| 祖先余量（个） | 4 | 0 | 4 | 0 |

</details>

## 独立复现与预检

普通 Linux 与 Python 3 的小脚本只创建三个线程并读取自身 task 数。完整组外计数复现见 labs/linux/resources.md：需要可丢弃 Linux 的既有 root、启用 cpu/memory/pids 的 v2 层级及容量准入。父树上限为 1 核、128 MiB、16 tasks、无 swap，总时限 60 秒。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import threading
from pathlib import Path
def count(): return len(list(Path("/proc/self/task").iterdir()))
e=threading.Event(); ts=[]; print("before",count())
try:
 for _ in range(3):
  t=threading.Thread(target=lambda:e.wait(2)); t.start(); ts.append(t)
 print("during",count())
finally:
 e.set()
 for t in ts: t.join(timeout=3)
print("after",count())
PY
python3 labs/linux/resource-lab.py
```

预期与验证：小脚本通常看到自身任务数增加 3 后回落，但没有单独采集 cgroup 成员列表。resource-lab.py 默认只预览。按指南完整执行，可对照组外快照 1/1/1→4/1/4→1/1/1→0/0/0，顺序为 pids.current/procs/threads；实际进程退出码为 0，拒绝事件增量为 0。


## 清理

小脚本在 finally 释放 Event 并 join 本次线程。固定包依次 join、退出进程，确认组为空后删除自有层级与唯一目录。容量、权限、阶段超时或归属不明时停止，不增加任务数重试。

## 关联实测

- [同样计算 2 秒，CPU 时间去了哪里](observation-linux-cpu-quota.md)：这是单线程、每组 2 秒的有界对照，计数会随环境变化。未验证 cpu.weight 竞争、多线程尾延迟、OOM、PID 耗尽或 cgroup v1，不能用本组数字推算业务性能。
- [只有一个进程，pids.current 在数什么](observation-linux-pids-count.md)：本例使用 cgroup v2 普通 domain 叶组，只包含一个进程及 3 个等待线程。pids.current 包含后代组任务，本例没有更深子组。读数来自固定握手阶段的组外快照，未制造耗尽、EAGAIN 或线程竞争。
- [同样 8 MiB，anon 和 file 怎么记账](observation-linux-memory-kinds.md)：只申请 8 MiB 私有匿名映射、写入 8 MiB 自有普通文件，没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 也包含 tmpfs/shared memory，本次用 ext4 与 shmem=0 限定解释。各字段不是原子快照，anon+file 也不是完整总内存。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：2026-12-15 的 linux-pids-count 记录一个进程与三个等待线程，由组外观察者握手采样，完整版本见实测环境。一个普通 domain 叶组下没有更深子组，父树 pids.max=16，真实 PID/TID 仅保留列表数量与集合相等关系，变量及组由 resource-lab.py 创建。没有任务耗尽或 EAGAIN 实验。linux-lab.py 的 pids.max=64 来自同日另一组保护配置。

max=5 的有限创建失败取自 2026-12-14 实录，原实验期为 2026-12-11 至 2026-12-14，未在 2026-12-15 重采。历史环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径及 Namespace 标识采用中性名称或相等关系。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。

- [v1 pids 控制器](<https://docs.kernel.org/admin-guide/cgroup-v1/pids.html>)
- [v2 pids 控制器](<https://docs.kernel.org/admin-guide/cgroup-v2.html#pid>)
- [Linux v5.14 pids\_can\_fork](<https://github.com/torvalds/linux/blob/v5.14/kernel/cgroup/pids.c#L218>)
- [fork 的 EAGAIN 条件](<https://man7.org/linux/man-pages/man2/fork.2.html>)

</details>

## 关联课程与演练

- [TERM 发出之后，进程为什么还在？](signals.md)
- [机器有空闲 CPU，任务却在等配额](cpu-quota.md)
- [进程以 137 结束，从哪里查原因](memory-oom.md)

上一篇：[文件写了 80 MiB，内存只限 50 MiB](page-cache.md) · 下一篇：[从 merged 改文件，upper 里留下了什么](overlay-copy.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
