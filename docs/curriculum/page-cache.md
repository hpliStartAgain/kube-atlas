<a id="50-mib-上限为什么能写完-80-mib"></a>

# 内存只给 50 MiB，怎么写完了 80 MiB 的文件？

文件累计写了多长、此刻有多少页留在内存、working set 估出来多少，三样分开读。再用一个 ext4 小样本，看 fsync、unlink 和进程退出各一步之后记账怎么变。

## 本课问题

写的文件比内存上限还大，进程却正常退出了。是页缓存没算进内存，还是另有原因？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/page-cache) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先确认文件字节数与上限"></a>

## 步骤 1：先把两个数换成同一个单位

弄清 50 MiB 和 80 MiB 各指什么，别把文件累计长度当成同一时刻占着的内存。

### 先预测

50 MiB 的组，禁用 swap，匿名内存占得不多，顺序写完了 80 MiB 的普通磁盘文件，后端回写正常。哪种机制能解释它顺利写完？

1. 超出上限的那部分文件页不再记账
2. 旧文件页回写后可回收，新文件页照常记账
3. 文件页虽然记账，但不受这个上限约束

### 操作

```bash
# 历史组 52428800 字节，文件写入 bs=1M count=80
python3 -c "print(52428800/2**20, 83886080/2**20)"
```

<details>
<summary>看输出与解释</summary>

```text
50.0 80.0
历史 dd：83886080 bytes copied
exit_code=0
```

换算出来是 50.0 和 80.0，dd 写完了 83886080 字节，exit\_code=0。80 MiB 是文件一共写了多长，并不需要同一时刻有 80 MiB 的页待在内存里。

答案：第 2 项。

80 MiB 是累计长度，不是同时驻留的量。旧的文件页写回磁盘以后可以回收，腾出位置给后面还要记账的新页。

另外两个选项都在说「文件缓存逃过了限制」，这是最常见的误会。文件缓存是算在 memcg 里的，每一页都记账，也都受上限约束。换成 tmpfs、回写堵住、或者匿名页把组占满，这个「能写完」的预测就不成立了。

证据说明：2026-12-14，Linux 4.9 / cgroup v1：50 MiB 上限与 80 MiB 普通文件写入。

</details>

<details>
<summary>补充说明</summary>

这里的后端是能回写的普通文件系统。换成内存文件系统，回收条件要重新看。

</details>

<a id="步骤-2在写入完成后读页类型"></a>

## 步骤 2：写完以后，内存里还剩什么

dd 已经退出，接着读同一个旧组的页类型，看快到上限的这些用量主要是什么。

### 操作

```bash
# 历史采样：dd 已退出，再读取 memory.stat 与 usage
cat "$CG/memory.usage_in_bytes"
grep -E '^(cache|rss|inactive_file|active_file) ' "$CG/memory.stat"
```

<details>
<summary>看输出与解释</summary>

```text
usage=51138560
cache 50720768
rss 0
inactive_file 50716672
active_file 4096
```

usage=51138560，贴着 50 MiB，大头是 inactive\_file=50716672，也就是刚写过、已经变冷的文件页。rss=0 只说明采样那一刻匿名驻留不是主体，不代表之前没有进程，更不代表缓存不计费。

这只是 dd 退出后的一张快照，还原不出每页是什么时候被回收的，也没记下每次分配花了多久。

证据说明：同一 v1 样本，dd 退出后读取 usage 和 memory.stat。

</details>

<a id="步骤-3算一次-working-set-估计"></a>

## 步骤 3：减出一个 working set，看它能说明什么

拿同一个组的 usage 减 inactive\_file，看这个结果能帮你判断什么，又保证不了什么。

### 操作

```bash
python3 -c "print(51138560-50716672); print((51138560-50716672)/2**20)"
```

<details>
<summary>看输出与解释</summary>

```text
421888
0.40234375
```

51138560-50716672 得 421888 字节，约 0.402 MiB（0.40234375 MiB）。这是把一部分较冷的文件缓存剔掉以后的估计，不是内核承诺的安全余量。

线上用这个数时，两个数一定要来自同一个层级。本组的 usage 不能拿去减另一个层级的 inactive\_file。

证据说明：根据同组历史数值计算，usage 与 inactive\_file 使用相同范围。

</details>

<details>
<summary>补充说明</summary>

实际的采集器可能用 total\_inactive\_file 或 v2 的字段，还会处理负值和层级范围。

</details>

<a id="步骤-4检查回收压力计数的反例"></a>

## 步骤 4：memory.failcnt 是 0，memsw 那边却有 2513

接着看同一个旧组的失败计数，只看 memory.failcnt 会漏掉什么。

### 操作

```bash
# 历史摘录；不要复位现用组计数器
cat "$CG/memory.failcnt" "$CG/memory.memsw.failcnt"
```

<details>
<summary>看输出与解释</summary>

```text
memory.failcnt=0
memory.memsw.failcnt=2513
```

memory.failcnt=0，memory.memsw.failcnt=2513。只看前一个，会以为这个组从没撞过上限。

2513 也别直接翻译成回收、缺页或 OOM 的精确次数。没有 trace，就没法说恰好发生了 2513 次 direct reclaim。

证据说明：同一 v1 实录的两个累计计数，不等同于逐次回收 trace。

</details>

<details>
<summary>补充说明</summary>

v2 没有同名的 memsw 文件，要结合事件、memory.stat 和压力信息来判断。

</details>

<a id="步骤-5用映射释放状态固定文件基线"></a>

## 步骤 5：换到新实验，从映射释放后开始读

换实验之前先拿到文件操作前的基线，才分得清后面 file 涨的是从哪儿来的。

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

匿名映射关掉以后，anon=7692288、file=0、shmem=0。这是同一个进程开始写文件之前的基线，来自 2026-12-15 的 v2 样本，和 50 MiB/80 MiB 那组旧数据是分开采的。

证据说明：2026-12-15，linux-memory-kinds 的映射释放阶段，从 v2 组外分别读字段。

</details>

<details>
<summary>补充说明</summary>

allocation 由 resource-lab.py 创建，字段在组外分别读，不是一次原子快照。

</details>

<a id="步骤-6写入并-fsync-后检查-file"></a>

## 步骤 6：fsync 都做完了，file 怎么还在

有了基线，再看写入并 fsync 之后的 file，判断「写回磁盘」和「从内存里释放」是不是一回事。

### 操作

```bash
# 全新独有普通文件，固定 64 KiB 块写入共 8 MiB
fd = os.open(str(file), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
# resource-lab.py 的固定块写入循环
os.fsync(fd)
os.close(fd)
# 组外采样
```

<details>
<summary>看输出与解释</summary>

```text
阶段=8 MiB 文件写入并 fsync 后
anon=7753728
file=8388608
shmem=0
memory.current=16654336
相对映射释放阶段：Δanon=61440，Δfile=8388608，Δshmem=0
```

一个全新的、只有本实验在用的 ext4 文件，写 8 MiB 再 fsync，file 涨了 8388608，anon 只多了 61440，shmem 没动。数据已经落盘了，页还留在缓存里，照样记在账上。

写回和释放是两件事。fsync 只保证数据到了磁盘，页走不走由回收决定。

证据说明：同一 ext4 样本，独占新建文件写入 8 MiB 并 fsync 后采样。

</details>

<details>
<summary>补充说明</summary>

看到 file 别马上认定是磁盘缓存，memory.stat 的 file 里也包括 tmpfs 和共享内存。这里能这么判断，是因为同时满足 ext4、shmem=0、全新独占文件这几个条件。代码是 resource-lab.py 里的固定片段，脱离脚本变量跑不起来。

</details>

<a id="步骤-7删除独占文件观察文件页下降"></a>

## 步骤 7：把这个文件删了，file 回到多少

只删实验自己独占的那个文件，看刚才涨上去的文件页记账会不会跟着降。

### 操作

```bash
file.unlink()
# 固定 resource-lab.py 在组外读取阶段快照
```

<details>
<summary>看输出与解释</summary>

```text
anon=7753728
file=0
shmem=0
memory.current=7999488
```

unlink 之后，file 从 8388608 回到 0，anon 还是 7753728。刚才 file 的增长确实来自这个文件。

换成别的文件就不一定了。文件还被别人打开着、页被共享、或者记账归在别的组，unlink 之后缓存都可能不马上走。

证据说明：同一文件关闭并 unlink 后的组外快照。

</details>

<a id="步骤-8任务归零后检查残余内核记账"></a>

## 步骤 8：进程退出以后，账清干净了吗

文件删了，再等进程退出，看任务数、各类页和 memory.current 是不是一起落下来。

### 操作

```bash
# 受测进程完成 exit 握手后，组外 wait 并读回
self.proc.wait(timeout=3)
# 读取 memory.stat、memory.current 与事件增量
```

<details>
<summary>看输出与解释</summary>

```text
workerExitCode=0
任务数=0
anon=0，file=0，shmem=0
memory.current=57344
所有 memory.events 与 pids.events 增量=0
```

wait 拿到 workerExitCode=0，任务数、anon、file、shmem 全部归零，memory.current 还剩 57344 字节，是内核自己的记账。总量不一定马上精确到零。

所有 memory.events 和 pids.events 增量都是 0。这组样本没加压力，来源、释放和退出都对上了。它没触发主动回收、OOM 或任务耗尽，也复现不了旧 50/80 MiB 那组的回收过程。

证据说明：同一进程完成退出握手并 wait 后，读取任务数、页类型与事件增量。

</details>

<a id="步骤-9换一个不可直接类比的存储条件"></a>

## 步骤 9：换成 tmpfs，这套结论还能照搬吗

前面的文件背后有 ext4。换文件系统、换回写条件之前，先看哪些回收前提已经不在了。

### 操作

```bash
# 只读实际实验目录的文件系统类型；D 是自己选择的临时目录
findmnt -T "$D" -o FSTYPE,OPTIONS
# v2 有条件时只读 memory.stat、memory.pressure
```

<details>
<summary>看输出与解释</summary>

```text
教学分支：ext4/xfs 普通文件 ≠ tmpfs/shmem
高 dirty/writeback 或压力等待也可能拖慢写入
```

普通文件背后有磁盘，页又已经是干净的，才好回收。脏页得先写回去；shmem 要回收，还牵扯到 swap。

所以 working set 估出来很低、请求却很慢时，还得查 I/O、回写和 PSI。光做这一次减法，还看不出内存到底有没有问题。

证据说明：教学分支，比较磁盘文件、tmpfs/shmem 与回写受阻的条件。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="页缓存的寿命短于累计文件长度"></a>

### 内容留在磁盘上，缓存页可以一批换一批

普通的缓冲写先改页缓存，脏页随后写回后端存储。写回之后，干净页可以被回收，文件内容还在磁盘上。memcg 给这些页记账，所以持续顺序写的时候，新页可能不停地替换旧页。

这解释了 50 MiB 上限下为什么写得完 80 MiB，但旧输出并没有逐页证明每一次回写和回收。想追到实现，可以读 Linux v5.14 的 shrink\_node()：它怎么围绕目标 lruvec 扫描和回收，为什么扫过的页数不等于回收成功的页数？锁定页、脏页、写回状态和访问热度，都会让回收的代价不一样。

回收算法也一直在变，旧版 LRU 的字段别直接套到所有新内核上。

<a id="working-set-不是可回收性的精确证明"></a>

### working set 很低，请求还可能在等回写

usage 减 inactive\_file，是想从总量里去掉一部分较冷的文件缓存，好看清匿名页这些主体。可 inactive 不保证下一刻就能零成本释放，active 以后也可能被回收。内核内存、shmem、祖先组的压力、采样时差，都会改变这个数的意思。

两种情况最容易骗人。一种是脏页多、存储慢，理论上能回收的文件缓存照样把请求堵住。另一种是工作集刚降下去，马上又被访问回来，造成 refault。要把同一范围的 memory.stat、事件、压力、I/O 和业务延迟放在一起看趋势，别拿一次减法去预测 OOM。

2026-12-15 的 ext4 小样本把写回和释放分开记了下来。8 MiB 文件 fsync 后 file 还是 8388608，unlink 独占文件后才降到 0。所有内存事件增量都是 0，没做压力回收，所以量化不了回收成本。各字段也不是原子读取，加起来不能当 memory.current 用。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 文件写入 | 写的是哪类文件 |
| 脏页缓存 | 页现在是脏是净 |
| 回写存储 | 这批页写回了没有 |
| 回收旧页 | 还差哪些回收条件 |
| 内存统计 | 字段是不是同一个范围 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

业务写入变慢，usage 快到上限，inactive\_file 也很多。手上有三个猜测：回写堵了、匿名内存涨了、文件读缓存失效了。哪组同期数据最直接地检验「回写堵了」？

1. dirty/writeback、块设备写延迟和 PSI
2. anon、匿名缺页和应用内存分配速率
3. file、inactive\_file 和文件读取命中情况

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

脏页、回写页、存储写延迟和压力等待，正好对应「页要写回、存储或回收跟不上」这条路。要看同期趋势，一个高值不够。

inactive\_file 很多，容易让人去盯 file 这一组，可它检验的是读缓存失效。anon 和分配速率检验的是匿名增长。它们各有用处，回写路径的证据只能从回写那边拿。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样是文件缓存，什么情况下回收要等？

模型只讨论普通磁盘文件页。页没有被锁定，也没有别的不可回收引用，匿名占用稳定，回收需求一样。满足回收条件，也不保证采样后马上释放。

| 组别 | 文件页状态 | 后备存储写入 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 已回写的干净页 | 及时完成 | 干净页能回收，file 仍可能不是 0 | 干净页在磁盘上已经有一份，不用先写回。内核什么时候真去回收是另一回事，file 不为零不代表回收不了。 | 比较脏页和回写页的数量、file 的趋势和实际的回收压力。 |
| B | 已回写的干净页 | 持续受阻 | 已有的干净页不用等再次写回 | 存储现在写不动，不会让本来干净的页重新变脏。存储慢，不等于所有文件缓存都放不掉。 | 把已有的干净页和新增的脏页分开，对照文件页下降和写入等待的采样窗口。 |
| C | 尚未回写的脏页 | 及时完成 | 脏页写回以后，才够得上回收 | 存储写得及时，脏页就能变成干净页。可写回完成，不要求缓存立刻消失。 | 按顺序看脏页、回写页、写入完成的时刻和 file，看阶段怎么变。 |
| D | 尚未回写的脏页 | 持续受阻 | 脏页积着，回写等待可能变长 | 脏页的内容还得保存下来，存储写不动，就迟迟够不上释放条件。working set 估得再低，这种等待也可能存在。 | 看脏页和回写的积压、块设备写延迟，以及同期的压力等待。 |

</details>

## 独立复现与预检

普通 Linux 加 Python 3，可以跑一个自建 1 MiB 小文件的脚本，只当缩小版的教学对照。已经验收的 8 MiB 组外分阶段实验见 labs/linux/resources.md 和 resource-lab.py，固定包父树上限 1 核、128 MiB、16 tasks，总时限 60 秒。50/80 MiB 的压力场景仍然只做历史回放。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import os,tempfile
from pathlib import Path
with tempfile.TemporaryDirectory(prefix="atlas-cache-") as d:
 p=Path(d)/"sample"
 with p.open("wb") as f:
  f.write(b"x"*1048576); f.flush(); os.fsync(f.fileno())
 print("fileBytes",p.stat().st_size)
 print("historicalWorkingSet",51138560-50716672)
PY
cat /proc/self/cgroup
python3 labs/linux/resource-lab.py
```

预期与验证：小脚本得到 fileBytes=1048576，历史减法得到 421888，两者都不在 8 MiB 实测窗口里。固定包默认只预览。按指南完整跑，能分别看到 anon 和 file 的来源、fsync 后仍记账的 file，以及 unlink 和进程退出后的回落。总内存别指望逐字节一样。


## 清理

小脚本只删自己的 sample 和临时目录。固定包关掉映射和文件、unlink 独占文件、wait 本次进程，看任务数归零后再回收自己的层级和目录。碰到容量、权限、超时或归属不明就停，不清宿主缓存，也不调全局参数。

## 关联实测

- [同样 8 MiB，anon 和 file 怎么记账](observation-linux-memory-kinds.md)：只申请 8 MiB 私有匿名映射、写入 8 MiB 自有普通文件，没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 也包含 tmpfs/shared memory，本次用 ext4 与 shmem=0 限定解释。各字段不是原子快照，anon+file 也不是完整总内存。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：8 MiB 普通 ext4 文件的 fsync、unlink 与退出阶段来自 2026-12-15 的 linux-memory-kinds，无压力回收或 OOM 事件，完整版本见实测环境。命令片段中的组与变量由 resource-lab.py 创建，真实 PID/TID 仅保留列表数量和集合相等关系。

50 MiB/80 MiB、working set 减法与 memsw\_failcnt 来自 2026-12-14 实录，原实验期为 2026-12-11 至 2026-12-14，未在 2026-12-15 重采。历史环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径和 Namespace 标识采用中性名称或相等关系。两个样本使用各自基线，文末 1 MiB 小脚本另作教学练习。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。

- [v1 memory.stat 及记账](<https://docs.kernel.org/admin-guide/cgroup-v1/memory.html>)
- [Linux v5.14 shrink\_node](<https://github.com/torvalds/linux/blob/v5.14/mm/vmscan.c#L2890>)
- [压力信息 PSI](<https://docs.kernel.org/accounting/psi.html>)

</details>

## 关联课程与演练

- [进程以 137 退出，谁杀的？](memory-oom.md)
- [从 merged 改文件，upper 里留下了什么？](overlay-copy.md)
- [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)

上一篇：[进程以 137 退出，谁杀的？](memory-oom.md) · 下一篇：[pids.max=5，为什么起不了五个子进程？](pids-limit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
