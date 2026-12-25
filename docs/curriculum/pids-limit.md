<a id="只有一个进程为什么还创建不了线程"></a>

# pids.max=5，为什么起不了五个子进程？

组里原有的 shell、业务线程，连同观察命令自己，都会占任务名额。用组外快照看创建和退出，再顺着祖先链看还剩多少额度。

## 本课问题

一个进程开了几个线程，在 pids 控制器眼里算几个？叶组还有余量，fork 为什么照样报 EAGAIN？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pids-limit) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1定位任务组与限额"></a>

## 步骤 1：组里已经有多少任务

创建之前先弄清是哪个组、哪个版本，进程数、线程数和剩余名额分开看。

### 先预测

一个独占叶组里只有一个单线程进程，起始 pids.current=1。它再开三个一直活着的线程，观察器在组外。procs 指 cgroup.procs 的进程条目数，预计读到哪组数？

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

pids 数的是内核任务，线程也占一个名额，组里还可能本来就有 shell 或采样进程。v1 的 pids 控制器可能单独挂载，v2 是统一层级。

这三个上限分属三个实验，Linux 4.9 那个创建有限次的组是 max=5，linux-lab.py 的 v2 父树是 max=64，resource-lab.py 跑线程握手的父树是 max=16。路径和计数别互相换用。线程那组样本只看任务数变化，没撞到上限。

答案：第 3 项。

新开的线程还是同一个进程的，所以 cgroup.procs 只有 1 条，Threads 和 pids.current 都是 4。

procs=4 是把线程当成了独立进程；pids.current=1 是忘了线程也算任务，这一条最容易踩。这里组里没有别的任务和采样器，共享的组还得结合增量和完整的归属来看。

证据说明：组限制分别来自 Linux 4.9 的 v1 实验、linux-lab.py 与 resource-lab.py 的 v2 父树。

</details>

<a id="步骤-2观察历史创建失败"></a>

## 步骤 2：旧实验里，创建报错了又成功

先报错、后成功，按时间顺序读这个有限次实验，看中间是不是有子进程退出了。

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

实验限定创建 7 次，每个子进程 sleep 2 秒。前面的子进程退出、腾出名额，后面的 #5 到 #7 才能接着成功。所以最后读到 pids.current=3，之前也可能满过。

异步启动后打印的 rc=0、shell 的退避文本，和实际的 fork 结果不是同一个采样点。至于 No child processes 这条 Bash 报错，手上没有源码或 trace，光凭文本还说不清内核 pids 那边的根因。

证据说明：2026-12-14 的有限创建实录，保留 shell 重试文本与最终计数。

</details>

<a id="步骤-3在组外取得单进程基线"></a>

## 步骤 3：观察器放在组外

换新样本之前，先固定一个进程、一个线程的基线，别让观察命令也去抢被测的名额。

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

受测进程准备好以后等握手，组外的父进程去读三个文件。pids.current=1，cgroup.procs 和 cgroup.threads 各一行。这是同一个普通 domain 叶组的阶段快照，下面没有更深的子组。

证据说明：2026-12-15，linux-pids-count 的单线程基线，普通 domain 叶组、组外读取。

</details>

<details>
<summary>补充说明</summary>

members(group) 和 group 由固定的 resource-lab.py 提供，片段离开脚本跑不了。

</details>

<a id="步骤-4只创建三个等待线程"></a>

## 步骤 4：三个附加线程都就绪以后

有了基线，只加几个等着的线程，看进程列表、线程列表和任务数各怎么变。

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

三个线程都报了就绪，cgroup.procs 里还是原来那一个进程，cgroup.threads 和 pids.current 都变成 4。主线程加三个附加线程，一人一个名额。

线上线程池失控时，进程列表看着一切正常，名额却早就被线程吃光了，就是这个原因。

证据说明：同组等待线程全部就绪后的快照，保留成员数量和进程集合判等。

</details>

<details>
<summary>补充说明</summary>

这些线程只等事件，不空转。这次没测任务耗尽、EAGAIN 和线程竞争，这组结果替代不了创建被拒的实验。

</details>

<a id="步骤-5释放线程保留主进程"></a>

## 步骤 5：附加线程退了，主进程还在

把线程退出和进程退出分开，看任务数下降到底是哪一步造成的。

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

stop.set() 之后逐个 join，组外在 1 秒内读回。线程数和任务数从 4 回到 1，进程集合和基线一样。

这一步退的是三个附加线程，主进程还活着，别记成整个进程结束了。

证据说明：同组附加线程 join 后、主进程仍存活时的快照。

</details>

<a id="步骤-6让主进程退出再检查组为空"></a>

## 步骤 6：wait 主进程，成员归零

线程已经回到基线，再让主进程退出，分别看组空没空、有没有发生拒绝。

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

发出固定的 exit 握手后，wait 拿到 workerExitCode=0。pids.current、进程列表、线程列表全部归零，pids.events 的 max 增量是 0。

1、4、1、0，这一路验证的是任务的创建、释放和进程退出。至于创建失败长什么样，证据还是那组旧 v1 样本。

证据说明：同一进程退出握手并 wait 后的成员与 pids.events 读回。

</details>

<a id="步骤-7给-eagain-建立其他候选"></a>

## 步骤 7：EAGAIN 还可能是谁给的

创建任务返回 EAGAIN，用户级、系统级的限制也要看，别直接算到 pids 控制器头上。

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

RLIMIT\_NPROC、系统任务总数、PID 分配范围、pids 层级，这四样都可能拦住创建。光读上限不够，要把实际任务数、用户范围、组事件和 syscall 报错的时间对到一起。

先分清是泄漏还是正常的峰值，弄清受影响的负载边界在哪，别靠调高全局上限来试错。

证据说明：教学检查维度，用户、系统与 cgroup 限制各有自己的范围。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="pids_can_fork-检查的是层级任务预算"></a>

### 新任务要同时向叶组和每一层祖先要名额

Linux v5.14 的 pids\_can\_fork() 在创建新任务时尝试计数，失败就撤掉相应记账，返回 EAGAIN。可以接着追 pids\_try\_charge()：它怎么一层层往祖先加，为什么失败以后要把之前加上去的再减回来？这条路径解释了叶组还有余量、祖先却满了的情况。

fork 和开线程都会产生任务，线程池失控一样会撞上 pids 上限。进程条目少，不代表名额够。

已有任务的调整也要留意。迁移任务或者调低 max，都可能让 current 暂时比 max 还大。控制器主要拦的是之后的创建，看到 current&gt;max 别以为内核出了问题，也别推断已有任务马上会被杀。

<a id="采样命令属于被测系统的一部分"></a>

### 观察命令自己，也可能占掉最后一个名额

max=5 的组里，shell、监控程序、短命的外部命令和业务线程都在抢最后那几个名额。观察器放在组外能少点干扰，可快照终究只代表一个时刻，子进程随时会退。现在读到 current=3，前一秒可能刚满过。

旧样本就是这样，先打出创建重试，等 sleep 退出后又创建成功了。定位时把组事件增量、任务生命周期和 syscall 报错放在同一个时间窗口里看。shell 文本只是用户态看到的，一条 No child processes 不足以说明某个 Bash 版本有 bug。

2026-12-15 的 v2 对照把观察者放在组外，用握手把每个阶段固定住。同一个进程集合里，任务数随附加线程从 1 变成 4，join 后回到 1，主进程退出后归零。这组样本没有拒绝事件，替代不了 EAGAIN 或祖先触顶的实测。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 现有任务 | 原来有多少任务 |
| 新线程或进程 | 这次要加几个任务 |
| 祖先限额 | 祖先链还剩多少名额 |
| 创建拒绝 | 哪个窗口发生了拒绝 |
| 组外采样 | 观察器在不在组外 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

叶组 pids.current=12、pids.max=32，创建任务却返回 EAGAIN。想验证或排除「祖先 pids 上限满了」这个解释，先拿哪组数据？

1. 当前 UID 的任务数和 RLIMIT\_NPROC 软上限
2. 完整祖先链的限额、任务数和拒绝事件增量
3. 系统总任务数和 threads-max、pid\_max

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

把完整祖先链的限额、同期任务数和 pids 拒绝事件读出来，才能直接判断祖先的预算。

另外两组也确实能导致 EAGAIN，所以看着都像对的。UID 任务数和 RLIMIT\_NPROC 查的是用户限制，系统总任务数和那两个 sysctl 查的是全局限制，都回答不了祖先满没满。另外，瞬时的 current 有余量，窗口里也可能冲过峰值。事件采得不够密，就补一次更紧的受控采样。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

加一个任务之前，叶组和祖先各还剩几个名额？

模型用 cgroup v2 普通 domain，只新加一个任务。创建前计数是稳的，没有用户或全局的任务限制。数值写成 current/max，祖先计数里包含这个叶组。

| 组别 | 叶组任务数 | 祖先任务数 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 4/8 | 12/16 | 创建成功，叶组计数变成 5 | 叶组和祖先都还至少有一个名额，新任务两层预算都占。这里的任务也包括线程。 | 在同一个创建时刻看叶组和祖先的计数增量，进程条目和线程条目分开看。 |
| B | 4/8 | 16/16 | 返回 EAGAIN，叶组还是 4 | 叶组有名额，祖先满了。叶组再空也抵不了祖先的限制。 | 读完整祖先链的任务数和上限，对上这次拒绝窗口里的 pids 事件。 |
| C | 8/8 | 12/16 | 返回 EAGAIN，叶组还是 8 | 祖先还有名额，叶组自己满了。只看父组，判断不了预算够不够。 | 看叶组的 current/max、拒绝事件，以及没建成的那个任务。 |
| D | 8/8 | 16/16 | 返回 EAGAIN，两层都满了 | 两层同时到顶，一个 errno 不会把所有约束都列出来。只放宽其中一层，也不一定能建成。 | 分别读两层稳定的计数和上限，再看更上面的祖先还有没有约束。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 叶组余量（个） | 4 | 4 | 0 | 0 |
| 祖先余量（个） | 4 | 0 | 4 | 0 |

</details>

## 独立复现与预检

普通 Linux 加 Python 3，小脚本只开三个线程、读自己的 task 数。完整的组外计数复现见 labs/linux/resources.md，需要一台可以丢的 Linux，已经是 root，有启用了 cpu、memory、pids 的 v2 层级，并通过容量准入。父树上限 1 核、128 MiB、16 tasks、无 swap，总时限 60 秒。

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

预期与验证：小脚本一般会看到自己的任务数涨 3 再落回来，但它没有单独采 cgroup 成员列表。resource-lab.py 默认只预览。按指南完整跑，能看到组外快照 1/1/1→4/1/4→1/1/1→0/0/0，顺序是 pids.current/procs/threads；进程实际退出码 0，拒绝事件增量 0。


## 清理

小脚本在 finally 里释放 Event、join 本次线程。固定包依次 join、退出进程，看组空了再删自己的层级和唯一目录。碰到容量、权限、阶段超时或归属不明就停，别加任务数重试。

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

- [TERM 发出去了，进程怎么还在？](signals.md)
- [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)
- [进程以 137 退出，谁杀的？](memory-oom.md)

上一篇：[内存只给 50 MiB，怎么写完了 80 MiB 的文件？](page-cache.md) · 下一篇：[从 merged 改文件，upper 里留下了什么？](overlay-copy.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
