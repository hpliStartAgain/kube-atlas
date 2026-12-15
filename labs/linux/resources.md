# cgroup v2：线程数与两个内存来源

任务数和内存占用都在 cgroup 里计数，但需要读不同的文件。本页对应 2026 年 12 月 15 日的两项实测：一个进程创建 3 个等待线程，以及分别使用 8 MiB 私有匿名映射、8 MiB 普通文件。先读[逐步回放](observations.json)，需要逐项核对时看[完整脱敏数值](resource-measurements.json)。复现使用独立 Linux 中的 [resource-lab.py](resource-lab.py)。

## 运行条件与预览

运行需要可丢弃 Linux 的 root 权限、Python 3 标准库和 `stat`。先确认 cgroup v2 根层已启用 `cpu memory pids`，脚本不会打开根层控制器。`/opt` 须为普通文件系统，至少有 512 MiB 可用空间，系统可用内存至少 1 GiB。

本次环境为 RHEL 9.6、Linux `5.14.0-570.25.1.el9_6.x86_64`、x86_64、Python `3.9.21`，页大小为 4096 字节。文件所在挂载经独立查询确认为 ext4。`stat -f` 显示的 `ext2/ext3` 是文件系统家族标签，不能只根据这一行把挂载类型认成 ext2 或 ext3。

1. 先阅读脚本，再运行默认预览。这里只显示固定动作和预算，不开始受测工作负载。

   ```bash
   python3 resource-lab.py
   ```

2. 确认隔离 Linux 已获授权且条件满足后，明确同意执行，并保存本次观察。

   ```bash
   sudo python3 resource-lab.py --run --consent disposable-linux > resource-observations.json
   ```

3. 按 `topics` 找到两项主题，再核对 `checks`、`eventDeltas` 与 `cleanup`。本次两项均为 `passed`，受测进程的实际退出码均为 `0`。自己复现时，以保存的输出逐项判断。

目录和 cgroup 名称均随机生成，供本次独占使用。受测子树总上限为 1 核、128 MiB、16 tasks，swap 为 0。各阶段最多等待 5 秒，每项受测进程最长 15 秒，总时限 60 秒，进程 CPU 时间另限 3 至 4 秒。每次只启动一个受测进程，线程等待事件，不做忙循环。文件总写入固定为 8 MiB，单文件上限为 16 MiB。

## 1. 进程集合不变，任务数为什么从 1 变成 4

一个进程再创建 3 个线程，`cgroup.procs` 会增加几行？`cgroup.threads` 与 `pids.current` 又会怎样变化？

读数前先分清接口：`cgroup.procs` 列进程 ID，`cgroup.threads` 列线程 ID，pids 控制器按内核任务计数，线程也计算在内。定义见 [Linux cgroup v2 文档](https://docs.kernel.org/admin-guide/cgroup-v2.html)。

受测进程在每阶段发出握手后等待。父进程始终留在受测组外，通过 Python 读三个控制文件，避免采样者进入组内改变计数：

```python
int((group / "pids.current").read_text())
(group / "cgroup.procs").read_text().split()
(group / "cgroup.threads").read_text().split()
```

固定动作只创建下面这些等待线程。`idle` 发出就绪通知后，等待停止事件：

```python
for event in ready:  # 恰好 3 个 event
    task = threading.Thread(target=idle, args=(event,))
    task.start()
    tasks.append(task)
```

| 现场阶段 | pids.current | cgroup.procs 行数 | cgroup.threads 行数 |
| --- | ---: | ---: | ---: |
| 单个进程就绪 | 1 | 1 | 1 |
| 3 个附加线程均就绪 | 4 | 1 | 4 |
| 设置停止事件并 join 全部线程 | 1 | 1 | 1 |
| 进程实际退出后 | 0 | 0 | 0 |

按行比较时，先确认存活的三个阶段里 `cgroup.procs` 始终是同一个进程。线程就绪后，另外两个计数变成 4，join 后回到 1，主进程退出后才归零。公开文件移除了真实 PID/TID，保留数量和「集合相同」判据。采样者不进入组，读文件不会增加受测计数。

回收附加线程时，先 `stop.set()`，再逐一 `join(timeout=2)`，全部线程退出后才允许主进程退出。本次 `pids.events` 的 `max` 增量为 `0`，没有触发任务数限额。

## 2. 匿名映射与文件分别改变哪些内存字段

都是 8 MiB，私有匿名映射与普通文件分别更可能增加 `anon` 还是 `file`？文件执行 `fsync` 后，`file` 会立刻归零吗？

`memory.stat.anon` 包含匿名映射等内存。`file` 包含文件系统缓存，也包含 tmpfs 和共享内存，所以仅凭 file 非零不能认定为普通文件页缓存。还要结合文件系统与 `shmem`，后者帮助识别 swap-backed 共享内存。各键定义见 [Linux cgroup v2 内存接口](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files)。

这一项另用全新进程和叶组，先保存基线。下面的代码先建立私有匿名映射，再向每页写入一个字节。把这两步分开，才能分清申请映射和实际写入的时点。

```python
allocation = mmap.mmap(
    -1, 8 * 1024 * 1024,
    flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS,
    prot=mmap.PROT_READ | mmap.PROT_WRITE,
)
for offset in range(0, 8 * 1024 * 1024, mmap.PAGESIZE):
    allocation[offset] = 1
```

组外采样后关闭匿名映射，再进入文件阶段。脚本在独占目录以 `O_EXCL` 新建 `cache.bin`，按固定 64 KiB 块串行写入共 8 MiB，执行 `fsync`、关闭文件后，从组外采样。完整循环见脚本 `worker`，下面的表按实际阶段排列。

| 现场阶段 | anon（字节） | file（字节） | shmem（字节） | memory.current（字节） |
| --- | ---: | ---: | ---: | ---: |
| 新进程基线 | 6680576 | 0 | 0 | 8007680 |
| 8 MiB 匿名映射逐页写入后 | 16080896 | 0 | 0 | 16396288 |
| 关闭匿名映射后 | 7692288 | 0 | 0 | 8003584 |
| 8 MiB 文件写入并 fsync 后 | 7753728 | 8388608 | 0 | 16654336 |
| 独占文件 unlink 后 | 7753728 | 0 | 0 | 7999488 |
| 进程实际退出后 | 0 | 0 | 0 | 57344 |

先用最初基线比较匿名阶段：`anon` 增加 `9400320` 字节，`file` 与 `shmem` 增量均为 `0`。关闭映射后，anon 和 memory.current 都下降，支持本次匿名来源的解释，但不能把完整 anon 增量当成映射的精确大小。

文件阶段换用「关闭匿名映射后」作基线。`file` 增加 `8388608` 字节，`anon` 增加 `61440` 字节，`shmem` 增量为 `0`。结合已确认的 ext4，这支持普通文件页缓存的解释。注意 `fsync` 已完成，file 仍为 8 MiB，写回与保留缓存可以同时发生。

回收按阶段进行：关闭匿名映射，关闭并 unlink 独占文件，最后让受测进程退出。本次删文件后 file 为 `0`，进程退出后 anon 也为 `0`。所有 `memory.events` 与 `pids.events` 字段增量均为 `0`。总内存是否归零，需要另外看下文的记账边界。

## 清理与验收

本次脚本耗时 `0.235219` 秒，受测父树峰值内存 `17022976` 字节。两个受测进程均正常退出，线程与文件按各阶段回收。

清理先终止仍存活的本次进程。必要时，只对已拥有的 cgroup 调用 `cgroup.kill`。确认无任务后删除父子组，再确认无相关挂载，最后删除唯一工作目录。以下结果来自另一次独立现场回读：

```text
自有 cgroup 不存在
唯一实验目录不存在
宿主相关挂载数=0
保护服务状态、节点 Ready 与既有 HTTP 状态保持一致
```

出现同名冲突、控制器或权限不足、容量准入失败、阶段超时、前一项仍有进程，或对象归属不明，立即停止对应动作。正常退出和 TERM/HUP/INT 会进入清理。清理不完整时，保留相关对象并返回失败，先按输出核对所属对象及状态，再处理剩余资源。

## 方法与限制

- 线程观察来自普通叶组的固定握手阶段。本例无更深子组，但 `pids.current` 的语义还包括后代组任务。任务耗尽、创建失败和线程竞争均未测试。
- `memory.stat` 与 `memory.current` 分别读取，不是原子快照。anon 增量 `9400320` 字节大于申请的 `8388608` 字节，本次没有进一步区分解释器活动和采样差异，不能把整个差值视为映射的精确大小。公开数值保留实际读数。
- `anon + file` 不代表完整总内存。进程退出后，`memory.current=57344` 还包含内核记账，不能单靠它非零判断仍有用户进程。
- 文件对照只适用于 ext4 上的全新独有普通文件。换成 tmpfs、共享映射、已有缓存文件或其他文件系统，需重新核对 `file`、`shmem` 与记账归属，不能照搬本次数值。
- OOM、任务耗尽、主动 reclaim、drop_caches、全局参数调整和持续压力测试均未执行。删文件后 file 下降是这个样本的结果，不保证所有文件操作都立即释放缓存。
- 正常执行和缺少同意时的拒绝路径已有验证。信号中断、SSH 断开和主机重启未专门注入。最终健康检查只覆盖服务状态、节点 Ready 与有限 HTTP，没有验收全部业务路径。

代码与工程说明使用 MIT，原创教学内容使用 CC BY 4.0；内核文档归原作者。
