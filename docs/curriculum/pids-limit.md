# 只有一个进程，为什么还创建不了线程？

对照 v1 的有限创建失败与 v2 一个进程的线程数升降，检查任务计数、祖先限额、EAGAIN 和组外采样。

从进程到文件系统 · 第 8 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/pids-limit) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 现有任务 | 原有多少内核任务 |
| 新线程或进程 | 这次新增几个任务 |
| 祖先限额 | 祖先链有哪些余量 |
| 创建拒绝 | 拒绝发生在哪个窗口 |
| 组外采样 | 采样者是否在组外 |

## 本课问题

pids.max=5 意味着业务还能再创建 5 个子进程吗？

## 步骤 1：定位任务组与限额

先识别进程级 PID 和内核任务数量的差别。

### 先预测

独占叶组中只有一个单线程进程，初始 pids.current=1。它再创建 3 个保持存活的线程，观察器在组外。以下 procs 指 cgroup.procs 的进程条目数，预期哪组计数？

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
<summary>展开观察、解释与预测答案</summary>

```text
历史 v1 独立组：pids.max=5
首批 v2 实验父树保护：pids.max=64
本课线程计数补测父树保护：pids.max=16
三个窗口分别记录，不互换路径或计数
```

pids 按任务计数，线程也占名额；组中还可能有 shell 或采样进程。v1 控制器可能独立挂载，v2 为统一层级。历史有限创建用 max=5；首批 v2 包 max=64；本次握手线程样本父树 max=16。这些是不同组与采样窗口。新样本验证了任务数变化，没有触发限额拒绝。

答案：第 3 项。

线程仍属于同一个进程，所以 cgroup.procs 的进程条目仍为 1；该进程 Threads 增为 4，pids 控制器也为这 4 个任务计数。procs=4 是把线程当作独立进程条目；pids.current=1 则漏算线程。题设排除了其他组内任务和采样器影响，实际共享组需按增量与完整归属判断。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。 新保护值来自 2026-12-15 实测。 2026-12-15 linux-pids-count 补充父树保护 pids.max=16；一个普通 domain 叶组，无更深子组。

</details>

## 步骤 2：观察历史创建失败

在有限次数中识别内核拒绝与 shell 重试。

### 操作

```bash
# 原笔记只运行有限 7 次、sleep 2 秒；此处回放输出
# 不在现用组制造任务耗尽
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
spawn #1 rc=0
spawn #2 rc=0
spawn #3 rc=0
spawn #4 rc=0
_: fork: retry: Resource temporarily unavailable
_: fork: retry: No child processes
稍后 #5 至 #7 成功，最终采样 pids.current=3
```

早先子进程退出会释放名额，因此后来的成功不推翻之前触顶。异步启动后的 rc=0、shell 退避文本与真正 fork 结果不是同一个采样点。旧笔记对 No child processes 的 Bash errno 解释缺源码/trace，本课只保留观察，不把它确定成内核 pids 根因。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 3：在组外取得单进程基线

同时固定进程、线程和任务三个计数的分母。

### 操作

```bash
# 组外观察者调用 members(group)
(group / "pids.current").read_text()
(group / "cgroup.procs").read_text()
(group / "cgroup.threads").read_text()
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
阶段=单进程基线
pids.current=1
cgroup.procs 行数=1
cgroup.threads 行数=1
```

受测进程就绪后等待握手，三个文件均由组外父进程读取。pids.current=1、一个进程条目和一个线程条目是同一普通 domain 叶组的阶段快照；本例没有更深子组。组外读取避免观察者自己挤占被测名额。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。 来源 linux-pids-count。命令为固定 resource-lab.py 的阶段片段，变量和组由脚本创建；真实 PID/TID 仅保留列表数量及集合相等关系。

</details>

## 步骤 4：只创建三个等待线程

用进程集合不变检验线程也计入任务预算。

### 操作

```bash
# 受测进程只创建 3 个等待事件的线程
for event in ready:
    task = threading.Thread(target=idle, args=(event,))
    task.start()
# 全部就绪后，组外再次读取三个控制文件
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
阶段=3 个附加线程均已就绪
pids.current=4
cgroup.procs 行数=1
cgroup.threads 行数=4
进程集合与基线相同=true
```

三个附加线程都发出就绪信号后再采样。cgroup.procs 仍为同一个进程，cgroup.threads 与 pids.current 同为 4，支持一个主线程加三个附加线程各占任务名额。它们只等待事件，不进行忙循环；结果没有测试限额耗尽、EAGAIN 或线程竞争。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。 来源 linux-pids-count。命令为固定 resource-lab.py 的阶段片段，变量和组由脚本创建；真实 PID/TID 仅保留列表数量及集合相等关系。

</details>

## 步骤 5：释放线程，保留主进程

把线程退出和整个进程退出分成两个恢复阶段。

### 操作

```bash
stop.set()
for task in tasks:
    task.join(timeout=2)
# 组外等待最多 1 秒并读回
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
阶段=附加线程 join 完成
pids.current=1
cgroup.procs 行数=1
cgroup.threads 行数=1
进程集合与基线相同=true
```

stop.set() 后逐个 join，组外在最多 1 秒窗口内读回。任务与线程数从 4 回到 1，进程集合仍与基线相同，说明减少来自附加线程退出，不能误写为主进程已经退出。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。 来源 linux-pids-count。命令为固定 resource-lab.py 的阶段片段，变量和组由脚本创建；真实 PID/TID 仅保留列表数量及集合相等关系。

</details>

## 步骤 6：让主进程退出，再检查组为空

把无任务与没有触发拒绝分别读回。

### 操作

```bash
# 向受测进程发送固定 exit 握手，wait 后从组外读回
self.proc.wait(timeout=3)
members(group)
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
阶段=进程退出
workerExitCode=0
pids.current=0
cgroup.procs 行数=0
cgroup.threads 行数=0
pids.events max 增量=0
```

固定 exit 握手后实际 wait 得到退出码 0，两个成员列表和任务计数同时归零；pids.events max 增量为 0。本样本的 1→4→1→0 验证了创建、释放和退出；创建失败仍由历史 v1 样本提供。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。 来源 linux-pids-count。命令为固定 resource-lab.py 的阶段片段，变量和组由脚本创建；真实 PID/TID 仅保留列表数量及集合相等关系。

</details>

## 步骤 7：给 EAGAIN 建立其他候选

不把一个 errno 固定绑定到一个控制器。

### 操作

```bash
grep '^Max processes' /proc/self/limits
cat /proc/sys/kernel/threads-max
cat /proc/sys/kernel/pid_max
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学检查维度：RLIMIT_NPROC、系统任务限制、PID 分配范围、pids 层级
每项都有自己的范围和计数
```

EAGAIN 可以来自多种创建约束。只读系统上限不证明哪一个触发；需要实际任务数、用户范围、组事件及 syscall 错误时间对应。不要提高全局上限来试错；先确认泄漏还是合理峰值，以及受害工作负载的边界。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 原理深读

### pids\_can\_fork 检查的是层级任务预算

Linux v5.14 pids\_can\_fork() 在新任务创建时尝试计数；失败会撤销相应记账并返回 EAGAIN。源码阅读题：pids\_try\_charge() 如何向祖先传播，失败后为什么要撤销已累加计数？它解释了叶组看起来有余量但祖先已经满的情况。

fork 与创建线程都产生任务，因此线程池失控也会触发 pids 上限。迁移已有任务或调低 max 等组织操作可能让 current 暂时超过 max，控制器主要拒绝后续创建，不能由 current&gt;max 推出内核失效或已有任务一定立刻被杀。

### 采样命令属于被测系统的一部分

在 max=5 的组里，shell、监控程序、短命外部命令和业务线程都可能竞争最后一个槽。用组外观察器可以减少扰动，但仍需承认采样是瞬时状态，子进程随时退出，current=3 无法反证前一秒满过。

反例是旧样本先打印创建重试，等 sleep 退出后又启动成功。可靠定位需把组事件增量、任务生命周期和 syscall 错误对齐。shell 的错误文本只是用户态观察，不能凭一条 No child processes 把 Bash 的具体版本 bug 当作已确认事实。

2026-12-15 的 v2 握手对照把观察者放在组外：同一进程集合下，附加线程令任务数从 1 到 4，join 后回到 1，主进程退出后归零。它提供固定阶段的直接对照；没有拒绝事件，不能替代 EAGAIN 或祖先限额触顶的实测。

## 迁移练习

叶组 pids.current=12、pids.max=32，创建任务返回 EAGAIN。要检验并排除「祖先 pids 上限触顶」这一候选，哪组观察最直接？

1. 当前 UID 的任务数和 RLIMIT\_NPROC 软上限
2. 完整祖先链的限额、任务数与拒绝事件增量
3. 系统总任务数、threads-max 和 pid\_max

<details>
<summary>展开迁移题答案</summary>

答案：第 2 项。

完整祖先链的限制及同期任务计数、相关 pids 拒绝事件，直接针对层级任务预算。UID 任务数与 RLIMIT\_NPROC 检验用户级限制；系统总量与两个 sysctl 检验全局约束，都是 EAGAIN 的可信候选，但没有检验祖先 pids 预算。瞬时 current 留有余量不能排除窗口内曾有峰值；事件采样不足时需更紧密的受控采样，不能用单个低值结案。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

叶组还有余量，为什么仍创建失败？

cgroup v2 普通 domain，新增一个任务。创建前计数稳定，无用户或全局任务限制。数值为 current/max，祖先计数包含此叶组。

| 组别 | 叶组任务数 | 祖先任务数 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 4/8 | 12/16 | 创建成功，叶组变为 5 | 叶组和祖先均至少有一个名额，新任务同时消耗两层预算。线程也属于这里的任务。 | 按同一创建时刻核对叶组与祖先计数增量，并区分进程及线程条目。 |
| B | 4/8 | 16/16 | EAGAIN，叶组仍为 4 | 叶组有余额，但祖先没有新任务名额。层级约束不能由叶组的空余抵消。 | 读取完整祖先链的任务数与上限，关联本次拒绝窗口的 pids 事件。 |
| C | 8/8 | 12/16 | EAGAIN，叶组仍为 8 | 祖先有余额，叶组自身已满，创建被拒。不能只核对父组就判定任务预算充足。 | 对照叶组的 current/max、拒绝事件及未成功新增的任务。 |
| D | 8/8 | 16/16 | EAGAIN，两层都无余量 | 两层同时达到上限。单个 errno 无法列出全部约束，放宽其中一层也未必让创建通过。 | 分别核对两层稳定计数与限制，并确认没有遗漏更高祖先的约束。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 叶组余量（个） | 4 | 4 | 0 | 0 |
| 祖先余量（个） | 4 | 0 | 4 | 0 |

</details>

## 独立复现与预检

普通 Linux 与 Python 3 的小脚本只创建 3 个线程、读取自身 task 数；完整组外计数复现另读 labs/linux/resources.md。固定包要求可丢弃 Linux 的既有 root、启用 cpu/memory/pids 的 v2 层级及容量准入；父树上限为 1 核、128 MiB、16 tasks、无 swap，总时限 60 秒。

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

预期与验证：本地小脚本通常观察到自身任务数增加 3 再回落；它不单独采集 cgroup 成员列表。resource-lab.py 默认只预览。按指南完整执行时，对照组外快照 1/1/1→4/1/4→1/1/1→0/0/0（依次为 pids.current/procs/threads），实际进程退出码为 0，拒绝事件增量为 0。

## 清理

小脚本 finally 释放 Event 并 join 本次线程。完整固定包按阶段 join、退出进程、确认组为空再删除自有层级与唯一目录；容量、权限、阶段超时或归属不明时停止，不扩大任务数重试。

## 关联实测

- [2 秒计算中的 CPU 配额与节流](observation-linux-cpu-quota.md)：单线程、每组 2 秒；未验证 cpu.weight 竞争、多线程尾延迟、OOM、PID 耗尽或 cgroup v1。计数不是固定的跨环境期望值。
- [一个进程的线程数怎样进入 pids 计数](observation-linux-pids-count.md)：本例为 cgroup v2 的普通 domain 叶组，一个进程及 3 个等待线程。pids.current 具有子树语义，本例没有更深子组。没有制造耗尽、EAGAIN 或线程竞争；数值比较来自握手阶段的组外快照。
- [区分匿名映射和小文件的内存记账](observation-linux-memory-kinds.md)：只申请 8 MiB 私有匿名映射和写入 8 MiB 自有普通文件；没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 包含 tmpfs/shared memory，本例通过 ext4 与 shmem=0 限定解释；各字段非原子快照，不能用 anon+file 作为完整总内存。

## 来源

现场实测：linux-pids-count 为 2026-12-15 的一个进程、三个等待线程、组外握手采样。有限创建失败来自 2026-12-14 RHEL 7.4 / Linux 4.9.99 / cgroup v1 历史笔记。两个窗口分别标记；本次没有任务耗尽或 EAGAIN 实验。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。

- [v1 pids 控制器](<https://docs.kernel.org/admin-guide/cgroup-v1/pids.html>)
- [v2 pids 控制器](<https://docs.kernel.org/admin-guide/cgroup-v2.html#pid>)
- [Linux v5.14 pids\_can\_fork](<https://github.com/torvalds/linux/blob/v5.14/kernel/cgroup/pids.c#L218>)
- [fork 的 EAGAIN 条件](<https://man7.org/linux/man-pages/man2/fork.2.html>)

## 关联课程与演练

- [signals](signals.md)
- [cpu-quota](cpu-quota.md)
- [memory-oom](memory-oom.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
