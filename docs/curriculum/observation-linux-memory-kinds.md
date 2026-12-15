# 区分匿名映射和小文件的内存记账

相同的 8 MiB 动作分别使 memory.stat 的 anon、file 和 shmem 怎样变化？

实测日期：2026-12-15。环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。

## 观察 1

```bash
# 新受测进程就绪，组外读取 memory.stat 与 memory.current
baseline = memory(leaf)
```

<details>
<summary>展开实测输出与解释</summary>

```text
阶段=基线
anon=6680576
file=0
shmem=0
memory.current=8007680
```

基线包含 Python 解释器及其运行开销。各字段分别读取，并非一个原子快照。

</details>

## 观察 2

```bash
allocation = mmap.mmap(-1, 8 * 1024 * 1024, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS, prot=mmap.PROT_READ | mmap.PROT_WRITE)
for offset in range(0, 8 * 1024 * 1024, mmap.PAGESIZE):
    allocation[offset] = 1
# 握手后由组外采样
```

<details>
<summary>展开实测输出与解释</summary>

```text
阶段=匿名映射逐页轻触后
anon=16080896
file=0
shmem=0
memory.current=16396288
相对基线：Δanon=9400320，Δfile=0，Δshmem=0
```

匿名阶段主要表现为 anon 增长，file 和 shmem 保持 0。anon 增量大于申请的 8388608 字节；采样窗口与解释器活动未进一步分解，不能把整个差值视为映射的精确大小。

</details>

## 观察 3

```bash
allocation.close()
# 组外在固定有限窗口内读取 memory.stat
```

<details>
<summary>展开实测输出与解释</summary>

```text
阶段=关闭匿名映射
anon=7692288
file=0
shmem=0
memory.current=8003584
```

关闭映射后，anon 和 memory.current 下降；该阶段作为接下来文件动作的基线。

</details>

## 观察 4

```bash
# 全新独有普通文件，固定 64 KiB 块写入共 8 MiB
fd = os.open(str(file), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
# resource-lab.py 的固定块写入循环
os.fsync(fd)
os.close(fd)
# 组外采样
```

<details>
<summary>展开实测输出与解释</summary>

```text
阶段=8 MiB 文件写入并 fsync 后
anon=7753728
file=8388608
shmem=0
memory.current=16654336
相对映射释放阶段：Δanon=61440，Δfile=8388608，Δshmem=0
```

本次 ext4 文件动作使 file 增长 8 MiB，shmem 未增长，anon 只出现较小变化。fsync 完成时 file 仍然记账，说明写回不等同于页缓存消失。

</details>

## 观察 5

```bash
file.unlink()
# 组外采样；受测进程退出后再次读取
```

<details>
<summary>展开实测输出与解释</summary>

```text
阶段=文件 unlink 后
anon=7753728
file=0
shmem=0
memory.current=7999488
阶段=进程退出后
anon=0，file=0，shmem=0
memory.current=57344
workerExitCode=0
所有 memory.events 与 pids.events 增量=0
```

本样本删除独占文件后 file 降为 0；进程退出后 anon 也降为 0。无任务后仍有少量内核记账，memory.current 不要求立即精确为 0。

</details>

## 适用边界

只申请 8 MiB 私有匿名映射和写入 8 MiB 自有普通文件；没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 包含 tmpfs/shared memory，本例通过 ext4 与 shmem=0 限定解释；各字段非原子快照，不能用 anon+file 作为完整总内存。

## 清理回读

匿名映射已关闭，独占文件已 unlink，受测进程退出，任务为 0；自有 cgroup 与唯一目录已删除，宿主相关挂载为 0，独立健康回读通过。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [page-cache](page-cache.md)
- [memory-oom](memory-oom.md)
- [pids-limit](pids-limit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
