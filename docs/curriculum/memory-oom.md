# 137 能证明内存 OOM 吗？

把分配、memcg 记账、回收、事件与退出证据连起来，区分 SIGKILL、组 OOM 和 PID 空间生命周期失败。

从进程到文件系统 · 第 6 项 · 预计 35 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/memory-oom) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 匿名页申请 | 本次申请来自哪类页 |
| memcg 记账 | 限制在哪一层生效 |
| 回收尝试 | 哪些页具备回收条件 |
| OOM 决策 | 受害任务如何对应 |
| 退出证据 | 原始终态怎样编码 |

## 本课问题

内存不足文本、退出码与内核 OOM 日志，哪一项能定位被杀任务和约束范围？

## 步骤 1：读限制，而非猜测可用容量

区分 v1 的巨大哨兵值、v2 max 与真实硬限额。

### 操作

```bash
# 仅从已确认归属的组目录读取；V1/V2 不混用
cat "$CG/memory.limit_in_bytes"
# v2 对照：cat "$CG/memory.max" "$CG/memory.swap.max"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
旧普通容器：memory.limit_in_bytes=9223372036854771712
旧独立实验组：memory.limit_in_bytes=52428800
首批 v2 包保护父组：memory.max=268435456，memory.swap.max=0
资源来源补测父组：memory.max=134217728，memory.swap.max=0
```

旧巨大数是该环境的未限额表示。首批 v2 包父组为 256 MiB；匿名映射与文件来源补测使用另一个 128 MiB 父树，均禁用 swap 且未触发 OOM。两个采样窗口的组和限额分别解释。v2 swap.max=0 与 v1 memsw 合计上限语义不同，不能互换文件或基线。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。 新父组保护值：2026-12-15 现场实测。 资源来源补测父树 128 MiB 来自 2026-12-15 linux-memory-kinds 的公开指南与固定预算。

</details>

## 步骤 2：先看小规模匿名页如何记账

用独立 v2 样本识别页来源，再回到历史 OOM 证据。

### 操作

```bash
allocation = mmap.mmap(-1, 8 * 1024 * 1024, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS, prot=mmap.PROT_READ | mmap.PROT_WRITE)
for offset in range(0, 8 * 1024 * 1024, mmap.PAGESIZE):
    allocation[offset] = 1
# 握手后由组外采样
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
基线：anon=6680576，file=0，shmem=0，memory.current=8007680
8 MiB 私有匿名映射逐页轻触后：
anon=16080896，file=0，shmem=0，memory.current=16396288
Δanon=9400320，Δfile=0，Δshmem=0
```

映射大小为 8388608 字节，主要变化落在 anon，file/shmem 未增长。anon 增量 9400320 大于映射大小；解释器活动与采样窗口尚未分解，不能把整段差值当作映射的精确费用。memory.stat 各字段与 memory.current 分别读取，也不能由 anon+file 代替总量。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。 来源 linux-memory-kinds。命令为固定 resource-lab.py 的阶段片段，变量和组由脚本创建；真实 PID/TID 仅保留列表数量及集合相等关系。

</details>

## 步骤 3：关闭匿名映射后再采样

观察释放能否降低匿名记账，保留与文件实验共同的基线。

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

anon 与 memory.current 均下降；这个阶段随后作为同一进程文件动作的基线。完整小规模样本的 memory.events 与 pids.events 增量均为 0，没有触发 OOM。接下来的 50 MiB 分配和 137 来自另一个 v1 历史窗口，不能拿这组新数字代入它。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。 来源 linux-memory-kinds。命令为固定 resource-lab.py 的阶段片段，变量和组由脚本创建；真实 PID/TID 仅保留列表数量及集合相等关系。

</details>

## 步骤 4：观察有界匿名分配的历史结果

用具体页类型解释为什么文件缓存对照可能不同。

### 先预测

只拿到 shell 报告 exit\_code=137。要先区分「应用主动返回 137」与「任务实际收到 SIGKILL」，哪项证据最直接？

1. memory.current 的单次用量
2. wait 原始终态中的退出与信号字段
3. oom\_kill 的累计次数

### 操作

```bash
# 原笔记分配动作回放，不在现用机器执行
# 独立 50 MiB memory 组，禁 swap；每次追加 10 MiB，最多 9 块
# 每次申请后打印累计量
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
allocated 10 MB
allocated 20 MB
allocated 30 MB
allocated 40 MB
Killed
exit_code=137
```

输出标签写 MB，程序实际使用 10\*1024\*1024 字节。Python 解释器和临时分配也占组内存，不能由「打印到 40」推导精确安全阈值。137 常是 shell 的 128+SIGKILL 编码；管理员终止、超时工具或应用主动返回同码都是反例。

答案：第 2 项。

原始 wait 状态能区分正常退出及其退出值，与因信号终止及其信号号；shell 的数值编码把这些情况压到相似表示。单次内存用量不能确定终止方式。累计 oom\_kill 可能来自其他时刻或任务，需身份与时间增量才能关联；即使确认 SIGKILL，也仍需区分 OOM、超时和其他发送者。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 5：把日志和目标组对应起来

用独立证据确认历史 OOM，而非仅凭退出码。

### 操作

```bash
# LOG 是有权读取的历史实验日志摘录
grep -E 'Memory cgroup|Killed process' "$LOG"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Memory cgroup stats for /atlas-mem: cache:0KB rss:51100KB ... swap:0KB ...
Memory cgroup out of memory: Kill process <victim-pid> (python3) ...
Killed process <victim-pid> (python3) ... anon-rss:53940kB ...
```

组名与受害 PID 已伪名化。这组日志把 memcg、受害任务与事件联系起来，才支持旧实验发生 memcg OOM。触发者不必等于受害者；只有 invoked oom-killer 一行不能判范围。不同内核的日志格式变化，采集应按字段关系而不是完整固定文案。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 6：对照事件和瞬时字段

说明事后看 under\_oom=0 并不能排除刚发生 OOM。

### 操作

```bash
# 旧组只读历史摘录
cat "$CG/memory.failcnt" "$CG/memory.oom_control"
# v2 在受控采样中比较 memory.events 与 memory.events.local 前后差
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
旧：failcnt=0
oom_kill_disable 0
under_oom 0
教学 v2 对照：oom=1 oom_kill=1；需要与基线比较增量
```

旧 failcnt 为零仍有 OOM 日志；这否定「failcnt=0 即没有 OOM」。v1 memsw 计数另看，但未以源码证实本次为何首先触顶哪一个计数器。v2 oom 表示 OOM 条件，oom\_kill 表示受害进程被杀；events 可能含后代事件，local 的层级语义不同。示例值不属于新实测。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。 v2 事件值为教学模拟。

</details>

## 步骤 7：与 ENOMEM 生命周期反例配对

要求同样像内存不足的现象使用不同证据链。

### 操作

```bash
# 比较 pid-proc 的 fork 失败回放与本课日志
python3 -c "print(137-128)"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
9
对照 A：子空间 PID 1 已退出，后续 fork 返回 ENOMEM
对照 B：memcg OOM 日志 + 受害进程 + 退出状态
```

计算 9 只解释常见 shell 编码，不确认发送者。A 的优先检查是 Namespace init 生命周期；B 的优先检查是资源组限制与记账。没有对应日志或事件时保留原因未知，避免通过增内存掩盖另一个层面的错误。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 原理深读

### charge 失败后还有回收与 OOM 的分支

Linux v5.14 try\_charge\_memcg() 的输入包括目标 memcg 与页数，先尝试资源计数，必要时回收并重试，随后才走 OOM 相关路径；不同分配上下文允许的动作不同。匿名页并非永久不可回收：有 swap、可释放映射或进程释放时可回收；本历史样本禁用 swap 且持续持有匿名页，因此选择空间很小。

源码阅读题：try\_charge\_memcg() 中哪几个条件会跳过回收、重试或 OOM 等待？这些条件说明为什么单个 limit 值不能预测每次分配的唯一结果。v5.14 用于解释机制，不充当旧发行版 4.9 的准确调用栈。

### OOM 条件、杀进程和业务失败要分开

v2 memory.max 是硬边界；memory.high 可造成回收和节流压力而不以同样方式触发 OOM；memory.swap.max 单独约束 swap。祖先组也可先触顶，因此应从受害任务归属向上检查。memory.events 的层级累计与 local 计数适用范围不同，比较增量时需固定路径、时间和基线。

memcg 内出现 OOM 并不自动说明整个 Pod 已退出，组策略、受害任务选择和运行时重启会影响上层状态。反例是一个子进程被杀，主服务仍活但功能受损。迁移到容器重启调查时，应结合运行时 reason、wait 状态、内核受害日志和实际业务行为，而不是只选择「加大 limit」。

## 迁移练习

同一目标任务的原始 wait 状态确认 SIGKILL；本次唯一叶组及全部祖先的 memory.events.local 中 oom\_kill 无增量，控制器记录因超时向该 PID 成功发送 KILL。当前优先采用哪个解释？

1. 叶组 memory.max 触顶触发了 memcg OOM
2. 祖先组的内存硬上限触发了 memcg OOM
3. 超时控制器终止了该任务

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

针对同一 PID 的超时发信号记录与原始终态直接对应，而题设采样到的叶组和祖先 OOM kill 计数都没有增量，因此优先采用超时终止解释。叶组或祖先 OOM 候选需补对应层级、时间和受害任务的事件或内核日志；只有叶组计数时，祖先 OOM 才仍是特别需要补查的分支。这不评估任务的内存余量，也不替代整机 OOM 日志检查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同为 SIGKILL，哪条证据能区分终止来源？

唯一任务持续运行，排除其他退出原因。memcg OOM 若发生则选中它。外部 KILL 记录也指向此任务。两项可在同一窗口竞争。

| 组别 | 组内 OOM kill | 外部超时 KILL | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 未发生 | 未发送 | 任务仍在运行 | 给定窗口内两种终止条件都未发生。当前存活不能证明以后没有内存压力或其他终止原因。 | 读取同一任务存活状态、组事件基线与超时控制器记录的时间范围。 |
| B | 未发生 | 已发送 | SIGKILL，组内无杀进程增量 | 外部终止可产生与 OOM 相同的原始终止信号。没有组内 OOM 增量与该候选相容。 | 核对原始 wait 信号、同 PID 的超时发送记录及各层内存事件增量。 |
| C | 发生 | 未发送 | SIGKILL，OOM 杀进程计数增加 | 本模型中内存 OOM 选中了该任务。单个退出码没有给出这个对应关系，还需受害任务和组事件证据。 | 将内核受害记录、任务身份与同窗口 oom\_kill 增量对应。 |
| D | 发生 | 已发送 | 两种终止证据并存，先后待查 | OOM 与外部发送 KILL 可竞争。事件存在不等于已经确定哪一路先造成退出，不能仅凭终态选择来源。 | 比较受害日志、发送记录和原始退出时序。时间分辨率不足时保留不确定。 |

</details>

## 独立复现与预检

项目根目录与 Python 3；历史 OOM 部分采用日志回放，匿名来源部分采用已公开的 v2 小规模实测。完整小规模复现先读 labs/linux/resources.md，父树 128 MiB、16 tasks，总时限 60 秒；不执行 OOM 压力。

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

预期与验证：回放能分别识别 v2 匿名页增长/释放与 v1 OOM 日志的证据链。固定包默认只预览；完整执行可比较 8 MiB 来源与恢复，不能作为 v2 OOM 复现。

## 清理

回放无资源写入。固定小规模包关闭映射、关闭并 unlink 自建文件、wait 本次进程并检查组为空，再回收自有层级和目录。证据身份、时间或对象归属不明时停止归因与后续写入。

## 关联实测

- [区分匿名映射和小文件的内存记账](observation-linux-memory-kinds.md)：只申请 8 MiB 私有匿名映射和写入 8 MiB 自有普通文件；没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 包含 tmpfs/shared memory，本例通过 ext4 与 shmem=0 限定解释；各字段非原子快照，不能用 anon+file 作为完整总内存。

## 来源

现场实测：2026-12-15 linux-memory-kinds 验证 8 MiB 私有匿名映射的记账与释放，未触发 OOM。50 MiB 组、137、日志与 v1 failcnt 仍来自 2026-12-14 RHEL 7.4 / Linux 4.9.99 历史笔记，逐步分别标记。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。

- [Linux v5.14 try\_charge\_memcg](<https://github.com/torvalds/linux/blob/v5.14/mm/memcontrol.c#L2582>)
- [v2 memory 控制器与事件](<https://docs.kernel.org/admin-guide/cgroup-v2.html#memory>)
- [v1 memory 控制器](<https://docs.kernel.org/admin-guide/cgroup-v1/memory.html>)

## 关联课程与演练

- [page-cache](page-cache.md)
- [pid-proc](pid-proc.md)
- [cpu-quota](cpu-quota.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
