<a id="137-能证明内存-oom-吗"></a>

# 进程以 137 退出，谁杀的？

一个小的匿名映射实验，一个一直分配到被杀的旧实验，限制各不相同。把记账、事件和退出状态一样样摆出来，看一次终止该从哪儿查起。

## 本课问题

看着都像内存不够，可能是组内 OOM，可能是外面有人发了 KILL，也可能是 fork 失败。怎么分？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/memory-oom) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读限制而非猜测可用容量"></a>

## 步骤 1：先看这次到底是哪组内存限制

看用量之前，先弄清组路径、cgroup 版本和 swap 条件，才知道哪一层的限制可能起作用。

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

普通容器那个大得离谱的数，是这套 v1 环境里「没设上限」的写法。独立实验组的 52428800 字节就是 50 MiB。

两组 v2 父组来自不同脚本，linux-lab.py 给了 256 MiB，resource-lab.py 给了 128 MiB，swap.max 都是 0。它们和旧实验是分开采的，组和基线别混着用。v2 的 swap 单独限，和 v1 里 memsw 那种内存加 swap 合计的上限不一样。

证据说明：限制对照：2026-12-14 的 v1 组、2026-12-15 的 linux-lab.py 父组及 resource-lab.py 父树，三个窗口分别记录。

</details>

<a id="步骤-2先看小规模匿名页如何记账"></a>

## 步骤 2：小块匿名内存，记在哪个账上

先用一个不会触发 OOM 的小样本，认清匿名页记在哪个字段，再回头看旧实验里的申请。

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

映射了 8 MiB（8388608 字节），每页写 1 个字节，涨的基本都是 anon，file 和 shmem 一动没动。

Δanon=9400320，比映射本身还大一点。解释器自己的活动和采样窗口都混在里面，没拆开，所以别把整个差值当成这块映射的精确开销。memory.stat 的各字段和 memory.current 也是分别读的，anon 加 file 凑不成总量。

证据说明：2026-12-15，linux-memory-kinds 的匿名映射阶段，Linux 5.14 / cgroup v2，组外采样。

</details>

<details>
<summary>补充说明</summary>

代码里的变量和组由 resource-lab.py 创建，握手之后从组外采样。

</details>

<a id="步骤-3关闭匿名映射后再采样"></a>

## 步骤 3：把映射关掉，账会退回去吗

申请时 anon 涨了。现在关掉同一块映射，看记账能不能落回来，顺便给后面的文件实验留个基线。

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

allocation.close() 之后，anon 落回 7692288，memory.current 落回 8003584，file 和 shmem 还是 0。这个状态就是同一进程接下来做文件操作的基线。

下一步换成另一组实验，Linux 4.9、cgroup v1 的旧记录，限制和采样窗口都和这里不同。

证据说明：同一进程关闭匿名映射后的阶段快照，也是文件操作前的基线。

</details>

<a id="步骤-4观察有界匿名分配的历史结果"></a>

## 步骤 4：一直分配不释放，打印到哪儿停了

换到持续持有匿名页的旧实验，看看禁用 swap、50 MiB 上限的组里，程序最后打印到了哪一步。

### 先预测

手上只有 shell 报的 exit\_code=137。想分清是应用自己返回了 137，还是真被 SIGKILL 杀了，先拿哪项证据？

1. memory.current 的单次用量
2. wait 原始终态里的退出字段和信号字段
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

最后一行是 allocated 40 MB，接着就是 Killed 和 exit\_code=137。解释器和临时分配也吃组里的内存，所以「打到 40」不能当成精确的安全线。

137 常见于 shell 把 128+SIGKILL 编成一个数，可管理员手动杀、超时工具杀，都能得到 137，应用自己也可以返回这个码。光看 137，还不知道是谁、用什么方式终止的。

答案：第 2 项。

原始 wait 状态把「正常退出、退出值多少」和「被信号终止、哪个信号」分得清清楚楚，是 shell 把两种情况编成了长得一样的数。

内存用量看着相关，可一次读数说不出进程是怎么死的。oom\_kill 累计值也容易拿来就用，但它可能来自别的时间、别的任务，得对上身份、取同一窗口的增量才算数。就算确认了 SIGKILL，还要再分 OOM、超时和别的发送者。

证据说明：2026-12-14，Linux 4.9 / cgroup v1 的 50 MiB 组分配实录，仅回放。

</details>

<details>
<summary>补充说明</summary>

程序每次申请 10\*1024\*1024 字节，打印的标签写的却是 MB。

</details>

<a id="步骤-5把日志和目标组对应起来"></a>

## 步骤 5：把内核日志和这个组对上

退出码只剩一个数。接着查同一次实验里的组和受害任务，看是不是真有 memcg OOM。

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

这几行把 /atlas-mem、被选中的 python3 和 Killed process 串在了一起，旧实验确实发生了 memcg OOM。

线上读这类日志要留心两点。触发 OOM 的任务不一定是被杀的那个；只看到一行 invoked oom-killer，也说明不了限制落在哪个范围。

证据说明：同一 v1 分配实验的内核日志，组名与受害 PID 已脱敏。

</details>

<details>
<summary>补充说明</summary>

组名和受害 PID 已做伪名化。不同内核版本的日志格式会变，采集时要看清组、任务和事件这几个字段之间的对应。

</details>

<a id="步骤-6对照事件和瞬时字段"></a>

## 步骤 6：事件计数和瞬时字段，读法不一样

已经有了 OOM 日志，再看事后的控制文件。哪些值说的是此刻状态，哪些要跟基线比，得分开。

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

OOM 日志都出来了，旧组读到的 failcnt 还是 0，under\_oom 也是 0。所以读到这两个零的时候，OOM 也可能刚刚发生过。

v2 里，oom 记的是出现了 OOM 条件，oom\_kill 记的是有进程被杀了。memory.events 可能把后代的事件也算进来，memory.events.local 的范围不一样，比的时候把路径和时间固定住，取增量。

证据说明：v1 控制文件来自同次实录，v2 事件值为独立教学示例。

</details>

<details>
<summary>补充说明</summary>

v1 的 memsw 计数还要另看，本次没有源码证据说明是哪个计数器为什么先到顶。v2 那组 oom=1、oom\_kill=1 是独立的教学示例，不是新实测。

</details>

<a id="步骤-7与-enomem-生命周期反例配对"></a>

## 步骤 7：fork 报 ENOMEM 和被杀退出，查法不同

fork 返回 ENOMEM、任务以 137 结束，都容易被一句「内存不够」带过，可下一步该查什么，取决于它到底是怎么失败的。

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

137-128 得 9，这只能翻译 shell 的常见编码，认不出是谁发的信号。

对照 A 是 fork 失败，先查子空间里的 init 什么时候退了。对照 B 是被杀，先查资源组的限制、记账和受害任务。两边都找不到对应日志或事件，原因就记成未知。直接加内存，可能把另一层的问题盖住。

证据说明：教学配对：PID Namespace 生命周期失败与 memcg OOM 使用不同证据。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="charge-失败后还有回收与-oom-的分支"></a>

### 一次页记账失败，结局不止一种

Linux v5.14 的 try\_charge\_memcg() 拿到目标 memcg 和页数，先试着计数，不够就回收再试，再不行才走 OOM 相关的路。分配上下文不同，允许做的事也不同。可以拿着旧实验接着读：函数里哪些条件会跳过回收、重试或 OOM 等待？看完这些分支就明白了，为什么光凭一个 limit 值，猜不准每次分配会是什么结局。

匿名页也有机会回收。有 swap、有能释放的映射、进程自己主动释放，都可能腾出来。本课的旧样本禁了 swap，又一直攥着匿名页，能腾挪的余地才那么小。

<a id="oom-条件杀进程和业务失败要分开"></a>

### 组里 OOM 了，Pod 不一定就挂了

v2 的 memory.max 是硬上限。memory.high 会带来回收和节流压力，但不会以同样的方式触发 OOM。memory.swap.max 另外管 swap。叶组看着没到顶，祖先也可能先到了，所以要从受害任务所在的组一路往上看。

比 memory.events 的层级累计和 local 计数时，路径、时间、基线都要固定。看见 OOM 条件、确认有受害进程被杀、判断业务挂了，是三件事。

memcg 里出了 OOM，不等于整个 Pod 退了。组策略、受害者怎么选、运行时会不会重启，都影响上层看到的状态。一个子进程被杀了，主服务还活着，只是部分功能坏了，这种情况就很常见。查容器重启，把运行时的 reason、wait 状态、内核受害日志和业务表现放在一起看，别只凭其中一样就去加大 limit。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 匿名页申请 | 这次申请的是什么页 |
| memcg 记账 | 限制落在哪一层 |
| 回收尝试 | 哪些页还能回收 |
| OOM 决策 | 受害记录对应哪个任务 |
| 退出证据 | 退出值和信号怎么记 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

同一个任务的原始 wait 状态显示是 SIGKILL。它所在的叶组和所有祖先的 memory.events.local 都没有 oom\_kill 增量，控制器却记着因为超时向这个 PID 成功发了 KILL。先信哪个解释？

1. 叶组 memory.max 到顶，触发了 memcg OOM
2. 祖先组内存硬上限到顶，触发了 memcg OOM
3. 超时控制器向这个任务发了终止信号

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

同一个 PID 的超时发送记录和原始终态正好对上，叶组和全部祖先又都没有 OOM kill 增量，先按超时终止来解释。

要说是 OOM，得补出对应层级、时间和受害任务的事件或内核日志。祖先 OOM 是个容易被漏掉的分支，不过只有光读了叶组计数时才要特别补查，这里祖先也都读过了。这些证据评估不了任务的内存余量，也替代不了整机的 OOM 日志检查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样是 SIGKILL，怎么看出是谁杀的？

模型里只有一个一直在跑的任务，其他退出原因都排除了。memcg OOM 一发生就会选中它，外部 KILL 记录也指向它。两件事可能在同一个窗口里抢着发生。

| 组别 | 组内 OOM kill | 外部超时 KILL | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 没发生 | 没发 | 任务还在跑 | 这段窗口里，组内 OOM kill 和外部超时 KILL 都没发生。现在活着，不代表以后没有内存压力或别的终止原因。 | 看同一个任务是否存活、组事件的基线，以及超时控制器记录覆盖的时间段。 |
| B | 没发生 | 已发出 | 被 SIGKILL 终止，组内杀进程计数没涨 | 外面有人发 KILL 也是 SIGKILL。这里组内 OOM kill 没有增量，接着把超时记录和同一个 PID 对上。 | 对上原始 wait 信号、同 PID 的超时发送记录，以及各层内存事件的增量。 |
| C | 发生了 | 没发 | 被 SIGKILL 终止，OOM 杀进程计数涨了 | 在这个模型里，是 OOM 选中了这个任务。可退出码本身不会告诉你受害者和组事件对不对得上，这一步要单独看。 | 把内核受害记录、任务身份和同一窗口的 oom\_kill 增量对上。 |
| D | 发生了 | 已发出 | 两种终止记录都有，谁先谁后待查 | OOM 和外部 KILL 可能撞在一起。两种事件都有，光看最终状态分不出是哪一个先让它退出的。 | 比受害日志、发送记录和原始退出的时间。时间精度不够，就照实记不确定。 |

</details>

## 独立复现与预检

在项目根目录用 Python 3 回放历史 OOM 日志和公开的 v2 小规模匿名页实测。要复现小规模那一段，先读 labs/linux/resources.md。父树限制 128 MiB、16 tasks，总时限 60 秒，不跑 OOM 压力实验。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import json
from pathlib import Path
x=json.loads(Path("content/kernel/memory-oom.json").read_text())
indices=(1,2,3,4,5)
selected=[x["steps"][i] for i in indices]
if len(selected)!=5 or any(not s.get("output", "").strip() for s in selected):
    raise SystemExit("expected five nonempty observation steps")
for s in selected:
    print(s["title"]); print(s["output"])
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

预期与验证：回放分两块，一块是 v2 匿名页的增长和释放，一块是 v1 OOM 日志里的证据。固定包默认只预览，完整执行能比较 8 MiB 的来源和恢复过程，但证明不了 v2 OOM 已经复现。


## 清理

回放不写资源。固定小规模包会关掉映射，关闭并 unlink 自建的文件，wait 本次进程，看组已经空了再回收自己的层级和目录。证据的身份、时间或对象归属说不清时，就别再往下归因，也别继续写。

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

- [内存只给 50 MiB，怎么写完了 80 MiB 的文件？](page-cache.md)
- [自己是 PID 1，ps 却列出了一屏宿主进程](pid-proc.md)
- [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)

上一篇：[机器明明有空闲 CPU，任务却在等配额](cpu-quota.md) · 下一篇：[内存只给 50 MiB，怎么写完了 80 MiB 的文件？](page-cache.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
