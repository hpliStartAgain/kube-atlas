<a id="50-mib-上限为什么能写完-80-mib"></a>

# 文件写了 80 MiB，内存只限 50 MiB

把累计文件长度、驻留页和 working set 分开读。另一个 ext4 小样本记录 fsync、unlink 与进程退出各阶段，检查页记账怎样变化。

## 本课问题

文件写入量超过内存上限，成功退出是不是说明页缓存没被记账？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/page-cache) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先确认文件字节数与上限"></a>

## 步骤 1：把写入量和内存上限换成同一单位

先确认 50 MiB 与 80 MiB 分别指什么，避免把文件累计长度当作同时驻留的内存。

### 先预测

禁用 swap 的 50 MiB 组，匿名占用较小，顺序写完了 80 MiB 普通磁盘文件，后备存储可以正常回写。哪种机制能解释成功完成？

1. 超过上限的文件页不再记账
2. 旧文件页回写后可回收，新文件页继续记账
3. 文件页虽被记账，但不受该上限约束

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

换算得到 50.0 和 80.0，dd 完成了 83886080 字节写入，exit\_code=0。80 MiB 是累计文件长度，不要求同一时刻有 80 MiB 页驻留内存。

这里的后端是可回写文件系统。换成内存文件系统时，要重新判断回收条件。

答案：第 2 项。

80 MiB 是累计文件长度，不是同时驻留量。旧文件页回写后可以被回收，为后续仍需记账的新页腾出空间。文件缓存参与 memcg 记账，不能解释为超额部分绕过控制，或文件页不受上限约束。换成 tmpfs、回写拥塞或匿名页占满的条件，就不能沿用这个成功预测。

证据说明：2026-12-14，Linux 4.9 / cgroup v1：50 MiB 上限与 80 MiB 普通文件写入。

</details>

<a id="步骤-2在写入完成后读页类型"></a>

## 步骤 2：写完后，看看内存里剩了什么

文件写入已经完成，接着读同一旧组的页类型，检查接近上限的用量主要来自哪里。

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

usage=51138560 接近 50 MiB，其中 inactive\_file=50716672 占大部分。rss=0 表示采样时，这个统计中的匿名驻留已不是主体，不代表之前没有进程，也不代表缓存不计费。

这是 dd 退出后的一个快照。它不能还原每页何时回收，也没有记录每次分配花了多少时间。

证据说明：同一 v1 样本，dd 退出后读取 usage 和 memory.stat。

</details>

<a id="步骤-3算一次-working-set-估计"></a>

## 步骤 3：算一次 working set，再看它的范围

用同一组的 usage 与 inactive\_file 做减法，确认结果能辅助判断什么，又不能保证什么。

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

51138560-50716672 得到 421888 字节，即 0.40234375 MiB，约为 0.402 MiB。这是剔除部分较冷文件缓存后的估计，不是内核承诺的安全可用量。

实际采集器可能采用 total\_inactive\_file 或 v2 字段，还会处理负值和层级范围。本组 usage 不能减去另一个层级的 inactive\_file。

证据说明：根据同组历史数值计算，usage 与 inactive\_file 使用相同范围。

</details>

<a id="步骤-4检查回收压力计数的反例"></a>

## 步骤 4：对照 memory.failcnt 与 memsw 计数

继续查同一旧组的计数，看看只读 memory.failcnt 会漏掉什么。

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

旧样本的 memory.failcnt=0，memory.memsw.failcnt=2513。memsw 失败计数增加，不能直接解释成回收、缺页或 OOM 的精确次数。没有 trace，也不能断言恰好发生了 2513 次 direct reclaim 循环。

v2 没有同名 memsw 文件，需要结合事件、memory.stat 与压力信息判断。

证据说明：同一 v1 实录的两个累计计数，不等同于逐次回收 trace。

</details>

<a id="步骤-5用映射释放状态固定文件基线"></a>

## 步骤 5：从关闭匿名映射的阶段开始读

换到新实验时，先确认文件操作之前的基线，才能分清后面的 file 增量来自哪里。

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

关闭匿名映射后，anon=7692288、file=0、shmem=0。这些值是同一进程开始文件操作前的基线，来自 2026-12-15 的 v2 样本，与 50 MiB/80 MiB 历史组分别采集。

allocation 由 resource-lab.py 创建，字段在组外分别读取，不是一次原子快照。

证据说明：2026-12-15，linux-memory-kinds 的映射释放阶段，从 v2 组外分别读字段。

</details>

<a id="步骤-6写入并-fsync-后检查-file"></a>

## 步骤 6：fsync 完成，file 还有多少

已经取得文件阶段基线，现在查看写入并 fsync 后的 file，判断写回与释放是否是同一件事。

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

全新独有的 ext4 文件写入 8 MiB 并 fsync 后，file 增加 8388608，anon 仅增加 61440，shmem 不变。写回已经完成，文件页仍然可以留在缓存并继续记账。

不能看到 file 就认定是磁盘缓存，因为 memory.stat.file 还包含 tmpfs/shared memory。本样本需要同时结合 ext4、shmem=0 和全新独有文件的条件判断。代码是 resource-lab.py 的固定阶段片段，不能脱离脚本变量单独运行。

证据说明：同一 ext4 样本，独占新建文件写入 8 MiB 并 fsync 后采样。

</details>

<a id="步骤-7删除独占文件观察文件页下降"></a>

## 步骤 7：删除本次文件，再读一次 file

只删除实验独占的那个文件，检查刚才增加的文件页记账是否随之下降。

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

本次 unlink 后，file 从 8388608 回到 0，anon 仍为 7753728，支持此前 file 增长来自这个独占文件。

这个结果不表示任意已有文件在 unlink 后都会立刻释放缓存。文件仍被打开、页被共享，或记账归属不同，都可能改变结果。

证据说明：同一文件关闭并 unlink 后的组外快照。

</details>

<a id="步骤-8任务归零后检查残余内核记账"></a>

## 步骤 8：进程退出后检查各项记账

文件已删除，再等待本次进程退出，核对用户任务、各类页与 memory.current 是否同时变化。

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

wait 得到 workerExitCode=0，任务数以及 anon、file、shmem 都归零，memory.current 却还留下 57344 字节内核记账。总量不必立即精确为零。

全部 memory.events 和 pids.events 增量为 0。这组无压力样本对应了来源、释放与退出，没有触发主动回收、OOM 或任务耗尽，也不能复现旧 50/80 MiB 组的回收过程。

证据说明：同一进程完成退出握手并 wait 后，读取任务数、页类型与事件增量。

</details>

<a id="步骤-9换一个不可直接类比的存储条件"></a>

## 步骤 9：换成 tmpfs，还能照搬结论吗

前面的文件有 ext4 后备存储。换一种文件系统或回写条件前，先核对哪些回收前提已经变了。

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

普通文件有磁盘后备且页已经干净，才更容易回收。脏页需要先回写，shmem 的回收还涉及 swap 条件。

如果 working set 估计很低，请求却很慢，仍要查 I/O、回写和 PSI。不能只凭这条减法宣布内存没有问题。

证据说明：教学分支，比较磁盘文件、tmpfs/shmem 与回写受阻的条件。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="页缓存的寿命短于累计文件长度"></a>

### 文件内容留在磁盘，缓存页可以换一批

普通缓冲写先修改页缓存，脏页随后写回后备存储。写回后，干净页可以被回收，文件内容仍在磁盘上。memcg 会给这些页记账，持续顺序写入因而可能不断用新页替换旧页。

这解释了 50 MiB 上限下写完 80 MiB 的可能性，但历史输出没有逐页证明每一次回写与回收。要继续追实现，可以读 Linux v5.14 的 shrink\_node()：它怎样围绕目标 lruvec 扫描和回收，为什么扫描过的页数不等于成功回收的页数？锁定页、脏页、写回状态和访问热度都会影响成本。

回收算法还随版本演进，旧版 LRU 字段不能直接套在所有新内核上。

2026-12-14 的 dd 完整实录还把 83886080 字节显示为十进制的 84 MB。这是同一文件长度的另一种单位，不是额外的驻留内存读数，换算时要与 80 MiB 区分。

<a id="working-set-不是可回收性的精确证明"></a>

### working set 很低，还可能在等回写

usage 减去 inactive\_file，尝试从总量中去掉一部分较冷文件缓存，帮助辨认匿名页等主体。inactive 不保证下一刻能零成本释放，active 也不表示永远无法回收。内核内存、shmem、祖先组压力与采样时差，都可能改变读数的含义。

一个反例是脏页多、存储延迟高：理论上可以回收的文件缓存，仍然会让请求阻塞。另一个反例是工作集短暂下降后很快又被访问，造成 refault。需要比较同范围的 memory.stat、事件、压力、I/O 和业务延迟趋势，不能用一次减法预测 OOM。

2026-12-15 的 ext4 小样本将写回与释放分开记录：8 MiB 文件 fsync 后，file 仍为 8388608，unlink 独占文件后才降为 0。所有内存事件增量都是 0，没有压力回收实验，因此不能量化回收成本。各字段也不是原子读取，不能相加后当作 memory.current。

这份 v2 样本在文件阶段之前，先由同一进程申请并关闭 8 MiB 私有匿名映射。映射释放后的快照用作后续文件动作的基线，不能与 Linux 4.9 的 50 MiB/80 MiB 组互换。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 文件写入 | 写入的是哪类文件 |
| 脏页缓存 | 页当前是脏是净 |
| 回写存储 | 这批页是否完成回写 |
| 回收旧页 | 还缺哪些回收条件 |
| 内存统计 | 字段是否来自同一范围 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

业务写入变慢，usage 接近上限，inactive\_file 也很多。现在考虑回写阻塞、匿名增长和文件读缓存失效三个解释。哪组同期数据最直接检验回写阻塞？

1. dirty/writeback、块设备写延迟和 PSI
2. anon、匿名缺页和应用内存分配速率
3. file、inactive\_file 和文件读取命中情况

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

脏页、回写页、存储写延迟与压力等待，能检验页需要回写、存储或回收却跟不上的路径。要对照同期趋势，单个高值还不够。anon 和分配速率适合检验匿名增长，读取命中情况适合检验读缓存失效。它们各有用途，但不能替代回写路径的证据。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样是文件缓存，哪些条件会让回收等待？

模型只讨论普通磁盘文件页。页没有锁定或额外不可回收引用，匿名占用稳定，回收需求相同。满足回收条件，也不保证采样后立即释放。

| 组别 | 文件页状态 | 后备存储写入 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 已回写的干净页 | 及时完成 | 干净页可回收，file 仍可能非零 | 干净页已有后备内容，不必先写回。内核是否执行回收是另一个问题，file 非零并不说明无法回收。 | 比较脏页与回写页数量、file 趋势和实际回收压力。 |
| B | 已回写的干净页 | 持续受阻 | 已有干净页不必等待再次写回 | 当前存储写入受阻，不会让原本干净的页重新变脏。不能由存储慢推出所有文件缓存都无法释放。 | 区分已有干净页与新增脏页，对照文件页下降和写入等待的采样窗口。 |
| C | 尚未回写的脏页 | 及时完成 | 脏页完成回写后，才具备回收条件 | 后备存储能及时回写，脏页就可以转为干净页。但写回完成不要求缓存立刻消失。 | 依次看脏页、回写页、写入完成时刻和 file，检查阶段变化。 |
| D | 尚未回写的脏页 | 持续受阻 | 脏页滞留，回写等待可能增加 | 脏页内容仍需保存，后备写入受阻会延后满足释放条件。working set 估计低，也排除不了这种等待。 | 核对脏页和回写积压、块设备写延迟及同期压力等待。 |

</details>

## 独立复现与预检

普通 Linux 与 Python 3 可运行 1 MiB 自建小文件脚本，只作缩小教学对照。已验收的 8 MiB 组外阶段实验见 labs/linux/resources.md 和 resource-lab.py，固定包父树上限为 1 核、128 MiB、16 tasks，总时限 60 秒。50/80 MiB 压力场景仍采用历史回放。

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

预期与验证：小脚本得到 fileBytes=1048576，历史减法得到 421888，它们都不属于 8 MiB 实测窗口。固定包默认只预览。按指南完整执行，可分别查看 anon 与 file 来源、fsync 后仍被记账的 file，以及 unlink 和进程退出后的回落。总内存不应期待逐字相同。


## 清理

小脚本只删除自己的 sample 与临时目录。固定包关闭映射和文件、unlink 独占文件、wait 本次进程，确认任务归零后回收自有层级与目录。遇到容量、权限、超时或归属不明时停止，不清理宿主缓存，也不调全局参数。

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

- [进程以 137 结束，从哪里查原因](memory-oom.md)
- [从 merged 改文件，upper 里留下了什么](overlay-copy.md)
- [机器有空闲 CPU，任务却在等配额](cpu-quota.md)

上一篇：[进程以 137 结束，从哪里查原因](memory-oom.md) · 下一篇：[一个进程，占了几个任务名额](pids-limit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
