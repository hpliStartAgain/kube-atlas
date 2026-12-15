# cgroup v2：线程数与两个内存来源

本包包含两项 2026 年 12 月 15 日完成的现场实测：一个进程创建 3 个等待线程时的任务计数，以及 8 MiB 私有匿名映射和 8 MiB 普通文件对应的内存记账。可先阅读 [逐步回放](observations.json) 和 [完整脱敏数值](resource-measurements.json)，再在独立 Linux 中运行 [resource-lab.py](resource-lab.py)。

## 运行条件与预览

需要可丢弃 Linux 的 root 权限、Python 3 标准库和 `stat`。cgroup v2 根层必须已经启用 `cpu memory pids`；脚本不会修改根层的控制器开关。`/opt` 需要普通文件系统和至少 512 MiB 可用空间，系统可用内存至少 1 GiB。

本轮环境为 RHEL 9.6、Linux `5.14.0-570.25.1.el9_6.x86_64`、x86_64、Python `3.9.21`，文件所在挂载为 ext4，页大小为 4096 字节。`stat -f` 的文件系统家族标签为 `ext2/ext3`；独立的挂载查询读回 ext4。

1. 阅读脚本，并执行默认预览。该命令只显示固定动作与预算。

   ```bash
   python3 resource-lab.py
   ```

2. 在有权操作的隔离 Linux 上明确同意执行。

   ```bash
   sudo python3 resource-lab.py --run --consent disposable-linux > resource-observations.json
   ```

3. 检查输出中的 `topics`、`checks`、`eventDeltas` 与 `cleanup`。两项主题本轮均为 `passed`，受测进程实际退出码均为 `0`。

脚本随机生成唯一目录与 cgroup 名称。整个受测子树上限为 1 核、128 MiB、16 tasks，swap 上限为 0。每个阶段最多等待 5 秒，每项受测进程最长 15 秒，总时限 60 秒；进程 CPU 时间另限 3 至 4 秒。每次只启动一个受测进程，线程以事件等待，不进行忙循环。文件总写入量固定为 8 MiB，单文件上限为 16 MiB。

## 1. 进程集合不变，任务数为什么从 1 变成 4

先预测：一个进程创建 3 个额外线程后，`cgroup.procs`、`cgroup.threads` 和 `pids.current` 会分别变成多少？

`cgroup.procs` 列出进程 ID，`cgroup.threads` 列出线程 ID；pids 控制器按内核任务计数，包含线程。接口语义见 [Linux cgroup v2 文档](https://docs.kernel.org/admin-guide/cgroup-v2.html)。

受测进程发出阶段握手后等待指令。父进程始终在受测组外，通过 Python 读取控制文件：

```python
int((group / "pids.current").read_text())
(group / "cgroup.procs").read_text().split()
(group / "cgroup.threads").read_text().split()
```

创建线程的固定动作如下，`idle` 只通知就绪并等待停止事件：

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

存活的三个阶段中，原始 `cgroup.procs` 列表始终只有同一个进程。公开文件保留数量与「集合相同」判据，移除真实 PID/TID。采样者不进入组，因此读取文件本身不会增加受测计数。

恢复动作是 `stop.set()`，随后对每个线程执行 `join(timeout=2)`。线程退出后再允许主进程退出。`pids.events` 的 `max` 增量为 `0`；本例没有触发任务数限额。

## 2. 匿名映射与文件分别改变哪些内存字段

先预测：同样的 8 MiB，私有匿名映射与普通文件写入会主要增加 `anon` 还是 `file`？文件经过 `fsync` 后，`file` 是否应立即为零？

`memory.stat.anon` 描述匿名映射等内存；`file` 包含文件系统缓存，也包含 tmpfs 和共享内存；`shmem` 可帮助识别 swap-backed 的共享内存。各键语义见 [Linux cgroup v2 内存接口](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files)。

本例使用全新进程和叶组，先读取基线。匿名阶段明确使用私有匿名映射，并按页轻触：

```python
allocation = mmap.mmap(
    -1, 8 * 1024 * 1024,
    flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS,
    prot=mmap.PROT_READ | mmap.PROT_WRITE,
)
for offset in range(0, 8 * 1024 * 1024, mmap.PAGESIZE):
    allocation[offset] = 1
```

组外采样后关闭映射。文件阶段在独占工作目录以 `O_EXCL` 新建 `cache.bin`，固定 64 KiB 块串行写入共 8 MiB，执行 `fsync` 并关闭文件，再从组外采样。完整写入循环见脚本 `worker`。

| 现场阶段 | anon（字节） | file（字节） | shmem（字节） | memory.current（字节） |
| --- | ---: | ---: | ---: | ---: |
| 新进程基线 | 6680576 | 0 | 0 | 8007680 |
| 8 MiB 匿名映射逐页轻触后 | 16080896 | 0 | 0 | 16396288 |
| 关闭匿名映射后 | 7692288 | 0 | 0 | 8003584 |
| 8 MiB 文件写入并 fsync 后 | 7753728 | 8388608 | 0 | 16654336 |
| 独占文件 unlink 后 | 7753728 | 0 | 0 | 7999488 |
| 进程实际退出后 | 0 | 0 | 0 | 57344 |

匿名阶段相对最初基线的 `anon` 增量为 `9400320` 字节，`file` 和 `shmem` 增量均为 `0`。关闭映射后，anon 与 memory.current 均下降。该结果支持本例的匿名来源判断。

文件阶段相对「关闭匿名映射后」的 `file` 增量为 `8388608` 字节，`anon` 增量为 `61440` 字节，`shmem` 增量为 `0`。在已核对的 ext4 环境中，这组对照支持普通文件页缓存的解释。`fsync` 后 file 仍为 8 MiB，说明写回完成与缓存仍被保留可以同时发生。

恢复动作是关闭匿名映射、关闭并 unlink 独占文件，最后退出受测进程。文件删除后的本次 file 读数为 `0`，退出后的 anon 也为 `0`。所有 `memory.events` 和 `pids.events` 字段增量均为 `0`。

## 清理与验收

本轮脚本耗时 `0.235219` 秒，受测父树峰值内存为 `17022976` 字节。两个受测进程都正常退出；线程和文件按阶段回收。

清理时，脚本先终止仍存活的本次进程；需要时只对已拥有的 cgroup 调用 `cgroup.kill`。组内无任务后删除父子组，确认无相关挂载后删除唯一工作目录。最终另一次现场回读确认：

```text
自有 cgroup 不存在
唯一实验目录不存在
宿主相关挂载数=0
保护服务状态、节点 Ready 与既有 HTTP 状态保持一致
```

同名冲突、控制器或权限不足、容量准入失败、阶段超时、前一项仍有进程、对象归属不明时停止对应动作。正常退出与 TERM/HUP/INT 会进入清理；清理不完整时保留相关对象并返回失败。应先根据输出核对所属对象与状态，再处理剩余资源。

## 方法与限制

- 线程结果来自一个普通叶组的固定握手阶段。`pids.current` 还包含后代组的任务，本例没有更深子组。未测试任务耗尽、创建失败或线程竞争。
- `memory.stat` 与 `memory.current` 分别读取，不是原子快照。anon 增量 `9400320` 字节大于申请的 `8388608` 字节；本轮没有进一步分离解释器活动与记账采样差异，不能把整个差值视为映射的精确大小。公开数值保留实读结果。
- `anon + file` 不是完整总内存。进程退出后的 `memory.current=57344` 包含仍被记账的内核开销，不能仅凭它非零判断仍有用户进程。
- 文件阶段使用 ext4 上的全新独有普通文件。换成 tmpfs、共享映射、已有缓存文件或其他文件系统时，需重新核对 `file`、`shmem` 和记账归属；不能套用本次数值。
- 本轮没有 OOM、任务耗尽、主动 reclaim、drop_caches、全局参数调整或持续压力测试。文件删除后的下降仅支持该样本，不保证所有文件操作都会立即释放缓存。
- 正常执行与缺少同意的拒绝路径已验证；未专门注入信号中断、SSH 断开或主机重启。最终健康检查覆盖服务状态、节点 Ready 和有限 HTTP，未覆盖全部业务路径。

代码与工程说明使用 MIT，原创教学内容使用 CC BY 4.0；内核文档归原作者。
