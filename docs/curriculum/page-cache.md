# 50 MiB 上限为什么能写完 80 MiB？

比较累计文件写入量和某时刻的驻留页，计算 working set 估计值，再检查它不能解释的压力。

从进程到文件系统 · 第 7 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/page-cache) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 文件写入 | 字节写到哪类文件 |
| 脏页缓存 | 页是否已经变脏 |
| 回写存储 | 写回是否完成 |
| 回收旧页 | 页面有哪些回收条件 |
| 内存统计 | 各字段是否同一口径 |

## 本课问题

usage 接近 limit 就一定马上 OOM 吗？

## 步骤 1：先确认文件字节数与上限

用同一单位比较实验输入。

### 先预测

禁 swap 的 50 MiB 组在匿名占用较小时，顺序写完 80 MiB 普通磁盘文件；后备存储可正常回写。哪个机制能解释成功完成？

1. 超过上限的文件页绕过记账
2. 旧文件页回写后可回收，新文件页继续记账
3. 文件页计入内存但不受此上限约束

### 操作

```bash
# 历史组 52428800 字节，文件写入 bs=1M count=80
python3 -c "print(52428800/2**20, 83886080/2**20)"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
50.0 80.0
历史 dd：83886080 bytes copied
exit_code=0
```

80 MiB 是累计写入文件的长度，不要求同时有 80 MiB 页留在内存。旧 dd 输出同时使用 84 MB 的十进制标签，换算时不能混用。存储后端为可回写文件系统是关键条件，不能把此结果推广到内存文件系统。

答案：第 2 项。

累计文件长度不等于同时驻留的内存；已回写的旧文件页可以回收，为后续仍要记账的新页腾空间。文件缓存也参与 memcg 记账，所以不是超额部分绕过控制，也不是文件页不受限制。若改为 tmpfs、回写拥塞或匿名页占满，不能沿用题设中的成功预测。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 2：在写入完成后读页类型

检查近满用量主要由什么构成。

### 操作

```bash
# 历史采样：dd 已退出，再读取 memory.stat 与 usage
cat "$CG/memory.usage_in_bytes"
grep -E '^(cache|rss|inactive_file|active_file) ' "$CG/memory.stat"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
usage=51138560
cache 50720768
rss 0
inactive_file 50716672
active_file 4096
```

rss=0 表示采样时这个统计中的匿名驻留已不构成主体，不代表之前没有进程或缓存不收费。usage 仍接近 50 MiB，inactive\_file 占大部。单次采样不能分辨每一页的回收时点或每次分配的延迟。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 3：算一次 working set 估计

把减法结果和它的意义同时保留。

### 操作

```bash
python3 -c "print(51138560-50716672); print((51138560-50716672)/2**20)"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
421888
0.40234375
```

对这组同范围的 usage 与 inactive\_file，估计剩余约 0.402 MiB。它是观测启发，不是内核承诺的安全可用量；实际采集器可能使用 total\_inactive\_file 或 v2 字段，并处理负值与层级口径。不能拿本组 usage 减另一个层级的 inactive\_file。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。 减法为基于历史数值的可重复计算。

</details>

## 步骤 4：检查回收压力计数的反例

避免把 failcnt=0 等同于无压力。

### 操作

```bash
# 历史摘录；不要复位现用组计数器
cat "$CG/memory.failcnt" "$CG/memory.memsw.failcnt"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
memory.failcnt=0
memory.memsw.failcnt=2513
```

memsw 失败计数在这个旧版本样本中增长，但它不是回收次数、缺页次数或 OOM 次数的精确计数。没有 trace 不能把 2513 解释成恰好 2513 次 direct reclaim 循环。v2 没有同名 memsw 文件，应查看事件、memory.stat 与压力信息。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 5：用映射释放状态固定文件基线

把同一个进程的两个内存来源按阶段区分。

### 操作

```bash
allocation.close()
# 组外在固定有限窗口内读取 memory.stat
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
阶段=关闭匿名映射
anon=7692288
file=0
shmem=0
memory.current=8003584
```

2026-12-15 的新样本先申请并关闭 8 MiB 私有匿名映射，再开始普通文件阶段。此处 anon=7692288、file=0、shmem=0 是文件动作的基线，不是旧 50 MiB/80 MiB 组的统计。采样来自组外，字段分别读取。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。 来源 linux-memory-kinds。命令为固定 resource-lab.py 的阶段片段，变量和组由脚本创建；真实 PID/TID 仅保留列表数量及集合相等关系。

</details>

## 步骤 6：写入并 fsync 后检查 file

检验写回完成是否要求页缓存同时消失。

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
<summary>展开观察、解释与预测答案</summary>

```text
阶段=8 MiB 文件写入并 fsync 后
anon=7753728
file=8388608
shmem=0
memory.current=16654336
相对映射释放阶段：Δanon=61440，Δfile=8388608，Δshmem=0
```

全新独有 ext4 文件写入 8 MiB 并 fsync 后，file 增长 8388608，anon 增长 61440，shmem 不变；写回完成与文件页继续被记账可以同时发生。memory.stat.file 也包含 tmpfs/shared memory，必须结合 ext4、shmem=0 和新建文件条件判断来源，而不是见 file 就认定磁盘缓存。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。 来源 linux-memory-kinds。命令为固定 resource-lab.py 的阶段片段，变量和组由脚本创建；真实 PID/TID 仅保留列表数量及集合相等关系。

</details>

## 步骤 7：删除独占文件，观察文件页下降

只对本次固定文件做恢复，对照来源是否随操作消失。

### 操作

```bash
file.unlink()
# 固定 resource-lab.py 在组外读取阶段快照
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
anon=7753728
file=0
shmem=0
memory.current=7999488
```

本样本 file 从 8388608 回到 0，anon 保持相同读数，支持刚才 file 增长来自这次独占文件。不能推出任意已有文件的 unlink 都立即释放缓存：仍有打开引用、共享页或其他记账归属时，结果可能不同。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。 来源 linux-memory-kinds。命令为固定 resource-lab.py 的阶段片段，变量和组由脚本创建；真实 PID/TID 仅保留列表数量及集合相等关系。

</details>

## 步骤 8：任务归零后检查残余内核记账

避免把 memory.current 非零误判成残留用户进程。

### 操作

```bash
# 受测进程完成 exit 握手后，组外 wait 并读回
self.proc.wait(timeout=3)
# 读取 memory.stat、memory.current 与事件增量
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
workerExitCode=0
任务数=0
anon=0，file=0，shmem=0
memory.current=57344
所有 memory.events 与 pids.events 增量=0
```

用户任务和 anon/file/shmem 已归零，memory.current 仍有 57344 字节内核记账；总量不要求立即精确为零。这个无压力样本验证了来源、释放和退出的对应关系，没有触发主动回收、OOM 或任务耗尽，不能据此复现旧 50/80 MiB 组的回收过程。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。 来源 linux-memory-kinds。命令为固定 resource-lab.py 的阶段片段，变量和组由脚本创建；真实 PID/TID 仅保留列表数量及集合相等关系。

</details>

## 步骤 9：换一个不可直接类比的存储条件

用反例检查对缓存可回收性的理解。

### 操作

```bash
# 只读实际实验目录的文件系统类型；D 是自己选择的临时目录
findmnt -T "$D" -o FSTYPE,OPTIONS
# v2 有条件时只读 memory.stat、memory.pressure
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学分支：ext4/xfs 普通文件 ≠ tmpfs/shmem
高 dirty/writeback 或压力等待也可能拖慢写入
```

文件在磁盘上有后备且已干净，才更容易被回收；脏页要先完成回写，shmem 回收还涉及 swap 条件。working set 很低而请求很慢时，下一步应检查 I/O、回写和 PSI，不能直接宣称内存无问题。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 原理深读

### 页缓存的寿命短于累计文件长度

普通缓冲写先修改页缓存，脏页随后写回后备存储，干净页可回收而文件内容仍在磁盘上。memcg 为这些页记账，所以持续顺序写入可以不断用新页替换旧页。它解释了 50/80 的可能性，但历史输出本身没有逐页证明回写与回收的每个时点。

Linux v5.14 shrink\_node() 是回收路径阅读入口。阅读题：它如何围绕目标 lruvec 扫描与回收，为什么被扫描页数不等于成功回收页数？锁定页、脏页、写回和访问热度都可能改变成本。具体算法随内核版本演进，不能把旧版 LRU 字段推广到全部新内核。

### working set 不是可回收性的精确证明

usage 减 inactive\_file 尝试从总量中剔除一部分较冷文件缓存，便于识别匿名页等主体；inactive 并不保证下一瞬间能零成本释放，active 也不保证永远不能回收。内核内存、shmem、祖先组压力和采样时差都可能影响判断。

反例是脏页很多、存储延迟高，理论上可回收的文件缓存仍让请求阻塞；另一个反例是工作集短暂下降后又被迅速访问，造成 refault。应对照同范围 memory.stat、事件、压力、I/O 与业务延迟趋势，避免把一条减法变成 OOM 预言。

2026-12-15 的 ext4 小样本中，8 MiB 文件 fsync 后 file 仍为 8388608；unlink 独占文件后降为 0。该观察把写回与缓存释放分开。所有内存事件增量为 0，没有压力回收实验，因此它不能量化回收成本，也不能把非原子字段相加当作 memory.current。

## 迁移练习

业务写入延迟升高，usage 接近上限且 inactive\_file 很多。候选有回写阻塞、匿名增长和文件读缓存失效。哪组同期观察最直接检验回写阻塞？

1. dirty/writeback、块设备写延迟与 PSI
2. anon、匿名缺页与应用的内存分配速率
3. file、inactive\_file 与文件读取命中情况

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

脏页及回写页、存储写入延迟和压力等待能检验「页需要回写但存储或回收跟不上」的路径，要比较同期趋势而非单个高值。匿名页与分配速率更适合检验匿名增长；文件读命中情况更适合检验读缓存失效。这两组在相应候选成立时有价值，但不能直接替代回写路径证据。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

有文件缓存，是否就能及时回收？

只讨论普通磁盘文件页。页未锁定且无额外不可回收引用，匿名占用稳定，回收需求相同。具备条件不保证采样后立即释放。

| 组别 | 文件页状态 | 后备存储写入 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 已回写的干净页 | 及时完成 | 页具备回收条件，file 可仍非零 | 干净页已有后备内容，不需先写回。回收是否执行还由内核决定，file 非零不等于不可回收。 | 对照脏页与回写页数量、file 趋势以及实际回收压力。 |
| B | 已回写的干净页 | 持续受阻 | 干净页回收不需再次写回 | 当前写入阻塞不让已有干净页重新变脏。不能仅凭存储慢认定所有文件缓存都无法释放。 | 区分已干净页和新增脏页，比较文件页下降与写入等待的采样窗口。 |
| C | 尚未回写的脏页 | 及时完成 | 脏页先回写，再具备回收条件 | 存储能完成写回时，脏页可转成干净页。写回结束本身并不要求缓存立即消失。 | 观察脏页、回写页、写入完成时刻与 file 变化，检查是否按阶段转移。 |
| D | 尚未回写的脏页 | 持续受阻 | 脏页滞留，回写等待可增加 | 脏页仍需保存内容，后备写入受阻会推迟释放条件。低 working set 估计也不能排除这条等待路径。 | 对照脏页和回写积压、块设备写延迟及同期压力等待。 |

</details>

## 独立复现与预检

普通 Linux、Python 3，1 MiB 自建小文件脚本只做缩小教学对照。已验收的 8 MiB 组外阶段实验另见 labs/linux/resources.md 与 resource-lab.py；固定包父树上限 1 核、128 MiB、16 tasks，总时限 60 秒。50/80 MiB 压力场景仍采用历史回放。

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

预期与验证：小脚本得到 fileBytes=1048576，历史减法为 421888；两者不属于 8 MiB 实测窗口。固定包默认只预览，按指南完整执行可对照 anon 与 file 的来源、fsync 后 file 仍存在、unlink 和进程退出后的回落，不应期待逐字相同的总内存。

## 清理

小脚本只删除自己的 sample 与临时目录。固定包关闭映射及文件、unlink 独占文件、wait 本次进程、检查任务归零后回收自有层级与目录；出现容量、权限、超时或归属不明时停止，不清理宿主缓存或调全局参数。

## 关联实测

- [区分匿名映射和小文件的内存记账](observation-linux-memory-kinds.md)：只申请 8 MiB 私有匿名映射和写入 8 MiB 自有普通文件；没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 包含 tmpfs/shared memory，本例通过 ext4 与 shmem=0 限定解释；各字段非原子快照，不能用 anon+file 作为完整总内存。

## 来源

现场实测：2026-12-15 linux-memory-kinds 提供 8 MiB 普通 ext4 文件、fsync、unlink 与进程退出的 v2 实测。50 MiB/80 MiB、working set 减法和 memsw\_failcnt 来自 2026-12-14 RHEL 7.4 / Linux 4.9.99 / cgroup v1 历史样本；两组不混用基线。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。

- [v1 memory.stat 及记账](<https://docs.kernel.org/admin-guide/cgroup-v1/memory.html>)
- [Linux v5.14 shrink\_node](<https://github.com/torvalds/linux/blob/v5.14/mm/vmscan.c#L2890>)
- [压力信息 PSI](<https://docs.kernel.org/accounting/psi.html>)

## 关联课程与演练

- [memory-oom](memory-oom.md)
- [overlay-copy](overlay-copy.md)
- [cpu-quota](cpu-quota.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
