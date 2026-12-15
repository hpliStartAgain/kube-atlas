<a id="137-能证明内存-oom-吗"></a>

# 进程以 137 结束，从哪里查原因

小规模匿名映射与持续分配的实验使用不同限制。核对各自的记账、事件和退出证据，判断一次进程终止应从哪里查起。

## 本课问题

同样像内存不足，怎样查明是组内 OOM、外部终止，还是 fork 失败？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/memory-oom) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读限制而非猜测可用容量"></a>

## 步骤 1：核对本次用的是哪组内存限制

看用量之前，先确认组路径、cgroup 版本和 swap 条件，才能知道哪一层限制可能生效。

### 操作

```bash
# 仅从已确认归属的组目录读取；V1/V2 不混用
cat "$CG/memory.limit_in_bytes"
# v2 对照：cat "$CG/memory.max" "$CG/memory.swap.max"
```

<details>
<summary>看输出与解释</summary>

```text
旧普通容器：memory.limit_in_bytes=9223372036854771712
旧独立实验组：memory.limit_in_bytes=52428800
首批 v2 包保护父组：memory.max=268435456，memory.swap.max=0
资源来源补测父组：memory.max=134217728，memory.swap.max=0
```

普通容器的巨大数值是该 v1 环境的未限额表示，独立实验组的 52428800 字节对应 50 MiB。

两组 v2 保护边界来自不同脚本：linux-lab.py 的父组为 256 MiB，resource-lab.py 的父树为 128 MiB，两者都将 swap.max 设为 0。它们与旧实验分别采样，组和基线不能混用。v2 单独限制 swap，不同于 v1 的 memsw 合计上限。

证据说明：限制对照：2026-12-14 的 v1 组、2026-12-15 的 linux-lab.py 父组及 resource-lab.py 父树，三个窗口分别记录。

</details>

## 步骤 2：先看小规模匿名页如何记账

用没有触发 OOM 的小样本认清匿名页记在哪个字段，再判断旧实验中的内存申请。

### 操作

```bash
allocation = mmap.mmap(-1, 8 * 1024 * 1024, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS, prot=mmap.PROT_READ | mmap.PROT_WRITE)
for offset in range(0, 8 * 1024 * 1024, mmap.PAGESIZE):
    allocation[offset] = 1
# 握手后由组外采样
```

<details>
<summary>看输出与解释</summary>

```text
基线：anon=6680576，file=0，shmem=0，memory.current=8007680
8 MiB 私有匿名映射逐页轻触后：
anon=16080896，file=0，shmem=0，memory.current=16396288
Δanon=9400320，Δfile=0，Δshmem=0
```

mmap 大小为 8\*1024\*1024，即 8388608 字节。循环按页写入 1 字节，变化主要落在 anon，file 与 shmem 没有增长。代码中的变量和组由 resource-lab.py 创建，握手后从组外采样。

Δanon=9400320 大于映射大小。解释器活动与采样窗口的影响尚未拆开，不能把整段差值当作映射的精确费用。memory.stat 各字段和 memory.current 也是分别读取，anon+file 不等于总量。

证据说明：2026-12-15，linux-memory-kinds 的匿名映射阶段，Linux 5.14 / cgroup v2，组外采样。

</details>

## 步骤 3：关闭匿名映射后再采样

申请阶段已经看到 anon 增长，现在关闭同一映射，检查记账能否回落，并保留后续文件实验的基线。

### 操作

```bash
allocation.close()
# 组外在固定有限窗口内读取 memory.stat
```

<details>
<summary>看输出与解释</summary>

```text
阶段=关闭匿名映射
anon=7692288
file=0
shmem=0
memory.current=8003584
```

allocation.close() 后，anon 从申请阶段回落到 7692288，memory.current 回落到 8003584，file 和 shmem 仍为 0。这个阶段随后作为同一进程文件动作的基线。

下一个分配片段来自另一组 Linux 4.9 / cgroup v1 历史实验，限制与采样窗口都不同。

证据说明：同一进程关闭匿名映射后的阶段快照，也是文件操作前的基线。

</details>

## 步骤 4：观察有界匿名分配的历史结果

换到持续持有匿名页的旧实验，看看禁用 swap、50 MiB 上限下实际打印到了哪里。

### 先预测

目前只有 shell 报告的 exit\_code=137。要区分应用主动返回 137 和任务确实被 SIGKILL 终止，优先取哪项证据？

1. memory.current 的单次用量
2. wait 原始终态的退出字段与信号字段
3. oom\_kill 从启动以来的累计次数

### 操作

```bash
# 原笔记分配动作回放，不在现用机器执行
# 独立 50 MiB memory 组，禁 swap；每次追加 10 MiB，最多 9 块
# 每次申请后打印累计量
```

<details>
<summary>看输出与解释</summary>

```text
allocated 10 MB
allocated 20 MB
allocated 30 MB
allocated 40 MB
Killed
exit_code=137
```

程序每次申请 10\*1024\*1024 字节，输出标签却写成 MB。最后一次打印为 allocated 40 MB，随后出现 Killed 和 exit\_code=137。解释器和临时分配也占组内存，打印到 40 不能当作精确安全阈值。

137 常见于 shell 的 128+SIGKILL 编码，但管理员终止、超时工具也能造成这个数值，应用还可以主动返回同码。需要继续核对终止方式和来源。

答案：第 2 项。

原始 wait 状态能区分正常退出及退出值，与信号终止及信号号。shell 的数值表示会让两种情况看起来相似。单次内存用量不能确认终止方式，oom\_kill 累计值也可能来自其他时刻或任务，必须结合身份和同窗口增量。即使确认了 SIGKILL，仍需继续区分 OOM、超时和其他发送者。

证据说明：2026-12-14，Linux 4.9 / cgroup v1 的 50 MiB 组分配实录，仅回放。

</details>

## 步骤 5：把日志和目标组对应起来

退出码只留下一个数，接着查同一实验的组与受害任务，判断是否真有 memcg OOM。

### 操作

```bash
# LOG 是有权读取的历史实验日志摘录
grep -E 'Memory cgroup|Killed process' "$LOG"
```

<details>
<summary>看输出与解释</summary>

```text
Memory cgroup stats for /atlas-mem: cache:0KB rss:51100KB ... swap:0KB ...
Memory cgroup out of memory: Kill process <victim-pid> (python3) ...
Killed process <victim-pid> (python3) ... anon-rss:53940kB ...
```

这几行把 /atlas-mem、被选中的 python3 和 Killed process 对应起来，支持旧实验发生了 memcg OOM。组名与受害 PID 已做伪名化。

触发 OOM 的任务不必是受害者。单独一行 invoked oom-killer 也不能确定约束范围。内核版本之间日志格式会变，采集时要核对组、任务和事件的字段关系。

证据说明：同一 v1 分配实验的内核日志，组名与受害 PID 已脱敏。

</details>

## 步骤 6：对照事件和瞬时字段

有了 OOM 日志，再看事后的控制文件，检查哪些值描述当前状态，哪些值需要和基线比较。

### 操作

```bash
# 旧组只读历史摘录
cat "$CG/memory.failcnt" "$CG/memory.oom_control"
# v2 在受控采样中比较 memory.events 与 memory.events.local 前后差
```

<details>
<summary>看输出与解释</summary>

```text
旧：failcnt=0
oom_kill_disable 0
under_oom 0
教学 v2 对照：oom=1 oom_kill=1；需要与基线比较增量
```

旧组在出现 OOM 日志后仍读到 failcnt=0、under\_oom=0，因此这两个零值不能排除刚发生的 OOM。v1 的 memsw 计数还要另看，本次没有源码证据确定哪个计数器为何首先触顶。

教学 v2 示例中的 oom=1、oom\_kill=1 不是新实测。oom 记录 OOM 条件，oom\_kill 记录受害进程被杀。memory.events 可能包含后代事件，memory.events.local 的层级范围不同，比较时要固定路径和时间并取增量。

证据说明：v1 控制文件来自同次实录，v2 事件值为独立教学示例。

</details>

<a id="步骤-7与-enomem-生命周期反例配对"></a>

## 步骤 7：把 ENOMEM 与被杀退出分开查

fork 返回 ENOMEM 和任务以 137 结束都容易被叫作内存不足，但下一项检查应由具体失败方式决定。

### 操作

```bash
# 比较 pid-proc 的 fork 失败回放与本课日志
python3 -c "print(137-128)"
```

<details>
<summary>看输出与解释</summary>

```text
9
对照 A：子空间 PID 1 已退出，后续 fork 返回 ENOMEM
对照 B：memcg OOM 日志 + 受害进程 + 退出状态
```

137-128 得到 9，只能解释常见 shell 编码，不能识别发送者。对照 A 先查子空间 init 何时退出，对照 B 先查资源组限制、记账与受害任务。

缺少对应日志或事件时，原因仍需保留为未知。直接增加内存，可能掩盖另一个层面的错误。

证据说明：教学配对：PID Namespace 生命周期失败与 memcg OOM 使用不同证据。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="charge-失败后还有回收与-oom-的分支"></a>

### 页记账失败，不会只有一个结果

Linux v5.14 的 try\_charge\_memcg() 接收目标 memcg 与页数，先尝试资源计数，必要时回收并重试，再走 OOM 相关路径。分配上下文不同，允许采取的动作也不同。可以带着旧实验继续读：函数里哪些条件会跳过回收、重试或 OOM 等待？这些分支解释了为什么一个 limit 值不能预测每次分配的唯一结果。

匿名页也不是永久不可回收。有 swap、可释放的映射，或进程主动释放时，都可能回收。本课旧样本禁用 swap，还持续持有匿名页，能选择的空间才很小。

v5.14 源码用于解释机制，不能当作旧发行版 4.9 的准确调用栈。新 8 MiB 样本则只验证记账与释放，没有进入 OOM 分支。

<a id="oom-条件杀进程和业务失败要分开"></a>

### 组内 OOM 与 Pod 失败还隔着几层事实

v2 的 memory.max 是硬边界，memory.high 可带来回收和节流压力，却不以同样方式触发 OOM，memory.swap.max 另外约束 swap。叶组看起来没有到顶时，祖先也可能先触顶，应从受害任务的归属向上检查。

比较 memory.events 的层级累计与 local 计数时，要固定路径、时间和基线。看见 OOM 条件、确认受害进程被杀、判断业务失败，是三件不同的事。

memcg 内有 OOM，不等于整个 Pod 已退出。组策略、受害者选择和运行时重启都会影响上层状态。一个子进程被杀、主服务仍活着但部分功能受损，就是反例。调查容器重启时，要把运行时 reason、wait 状态、内核受害日志和业务行为放在一起看，不能只凭其中一项决定加大 limit。

2026-12-15 的 linux-memory-kinds 完整小规模采样中，memory.events 与 pids.events 增量均为 0，匿名页实验没有触发 OOM。linux-lab.py 的 256 MiB 保护父组也没有 OOM 事件。这些是各自样本的事件结果，不是 Linux 4.9 那次 50 MiB 分配与 137 退出的基线。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 匿名页申请 | 这次申请的是什么页 |
| memcg 记账 | 限制生效于哪一层 |
| 回收尝试 | 哪些页满足回收条件 |
| OOM 决策 | 受害记录对应哪个任务 |
| 退出证据 | 退出值与信号如何记录 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

同一目标任务的原始 wait 状态确认了 SIGKILL。唯一叶组及全部祖先的 memory.events.local 都没有 oom\_kill 增量，控制器却记录了因超时向该 PID 成功发送 KILL。优先采用哪个解释？

1. 叶组 memory.max 触顶，引发 memcg OOM
2. 祖先组内存硬上限触顶，引发 memcg OOM
3. 超时控制器向该任务发出终止信号

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

针对同一 PID 的超时发送记录与原始终态直接对应，已采样的叶组和全部祖先又没有 OOM kill 增量，因此优先采用超时终止解释。若要采用叶组或祖先 OOM 解释，仍需补对应层级、时间和受害任务的事件或内核日志。如果只读了叶组计数，祖先 OOM 才是特别需要补查的分支。这些证据不评估任务内存余量，也不代替整机 OOM 日志检查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样收到 SIGKILL，怎样核对是谁终止了任务？

模型中只有一个持续运行的任务，排除其他退出原因。memcg OOM 发生时会选中它，外部 KILL 记录也指向它。这两项可以在同一窗口竞争。

| 组别 | 组内 OOM kill | 外部超时 KILL | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 未发生 | 未发送 | 任务继续运行 | 在给定窗口内，组内 OOM kill 和外部超时 KILL 都没有发生。此刻存活，不代表以后没有内存压力或其他终止原因。 | 核对同一任务的存活状态、组事件基线和超时控制器记录的时间范围。 |
| B | 未发生 | 已发送 | 被 SIGKILL 终止，组内杀进程计数未增加 | 外部终止也会产生 SIGKILL。这里没有组内 OOM kill 增量，应继续把超时记录与同一 PID 对应起来。 | 对应原始 wait 信号、同 PID 的超时发送记录与各层内存事件增量。 |
| C | 发生 | 未发送 | 被 SIGKILL 终止，OOM 杀进程计数增加 | 本模型中的 OOM 选中了这个任务。退出码本身没有给出受害者与组事件的对应关系，还需单独核对。 | 将内核受害记录、任务身份和同一窗口的 oom\_kill 增量对应起来。 |
| D | 发生 | 已发送 | 两种终止记录都有，先后顺序待查 | OOM 与外部发送 KILL 可能竞争。两种事件都存在，仍不能仅按最终状态认定哪一种先导致退出。 | 比较受害日志、发送记录与原始退出时间。时间分辨率不够时，保留不确定。 |

</details>

## 独立复现与预检

在项目根目录使用 Python 3 回放历史 OOM 日志与公开的 v2 小规模匿名页实测。需要复现小规模阶段时，先读 labs/linux/resources.md。父树限制为 128 MiB、16 tasks，总时限 60 秒，不运行 OOM 压力实验。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import json
from pathlib import Path
x=json.loads(Path("content/kernel/memory-oom.json").read_text())
titles={"观察有界匿名分配的历史结果","把日志和目标组对应起来","对照事件和瞬时字段","先看小规模匿名页如何记账","关闭匿名映射后再采样"}
for s in x["steps"]:
 if s["title"] in titles: print(s["title"]); print(s["output"])
PY
python3 - <<'PY'
import json
from pathlib import Path
x=json.loads(Path("labs/linux/measurements.json").read_text())
print(x["limitsReadback"]["memory.max"],x["limitsReadback"]["memory.swap.max"])
print("OOM experiment not included")
PY
python3 labs/linux/resource-lab.py
```

预期与验证：回放分别展示 v2 匿名页增长与释放，以及 v1 OOM 日志的证据。固定包默认只预览，完整执行可比较 8 MiB 来源和恢复过程，不能作为 v2 OOM 已复现的证明。


## 清理

回放没有资源写入。固定小规模包会关闭映射、关闭并 unlink 自建文件、wait 本次进程，确认组为空后回收自有层级和目录。证据的身份、时间或对象归属不明时，停止归因和后续写入。

## 关联实测

- [同样 8 MiB，anon 和 file 怎么记账](observation-linux-memory-kinds.md)：只申请 8 MiB 私有匿名映射、写入 8 MiB 自有普通文件，没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 也包含 tmpfs/shared memory，本次用 ext4 与 shmem=0 限定解释。各字段不是原子快照，anon+file 也不是完整总内存。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：8 MiB 匿名映射的记账与释放来自 2026-12-15 的 linux-memory-kinds，无 OOM 事件。完整环境见实测环境，真实 PID/TID 仅公开列表数量及集合相等关系，变量与组由 resource-lab.py 创建。其父树 128 MiB、16 tasks、总时限 60 秒的限制来自公开资源指南与固定预算；linux-lab.py 的父组保护值为同日另一组实测。

50 MiB 组、137、内核日志和 v1 failcnt 来自 2026-12-14 实录，原实验期为 2026-12-11 至 2026-12-14，未在 2026-12-15 重采。历史环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。公开材料保留数值，进程、路径及 Namespace 标识采用中性名称或相等关系。v2 OOM 事件数值与 ENOMEM 配对是教学对照，没有计入匿名页实测。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。

- [Linux v5.14 try\_charge\_memcg](<https://github.com/torvalds/linux/blob/v5.14/mm/memcontrol.c#L2582>)
- [v2 memory 控制器与事件](<https://docs.kernel.org/admin-guide/cgroup-v2.html#memory>)
- [v1 memory 控制器](<https://docs.kernel.org/admin-guide/cgroup-v1/memory.html>)

</details>

## 关联课程与演练

- [文件写了 80 MiB，内存只限 50 MiB](page-cache.md)
- [PID 是 1，进程列表却像在宿主机](pid-proc.md)
- [机器有空闲 CPU，任务却在等配额](cpu-quota.md)

上一篇：[机器有空闲 CPU，任务却在等配额](cpu-quota.md) · 下一篇：[文件写了 80 MiB，内存只限 50 MiB](page-cache.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
