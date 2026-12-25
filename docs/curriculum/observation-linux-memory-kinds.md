<a id="区分匿名映射和小文件的内存记账"></a>

# 同样 8 MiB，anon 和 file 怎么记账

向私有匿名映射逐页写入，再向 ext4 上的普通文件写入，memory.stat 里哪些数会变？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/linux-memory-kinds/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。

## 观察 1

```bash
# 新受测进程就绪，组外读取 memory.stat 与 memory.current
baseline = memory(leaf)
```

<details>
<summary>看实测输出与解释</summary>

```text
阶段=基线
anon=6680576
file=0
shmem=0
memory.current=8007680
```

受测进程刚就绪，anon 已为 6680576，因为 Python 解释器和运行开销也在组内。先把这组值留作基线。memory.stat 与 memory.current 分别读取，不能要求两次读取构成原子快照，也不能把 anon 单独当作全部内存。

</details>

## 观察 2

```bash
allocation = mmap.mmap(-1, 8 * 1024 * 1024, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS, prot=mmap.PROT_READ | mmap.PROT_WRITE)
for offset in range(0, 8 * 1024 * 1024, mmap.PAGESIZE):
    allocation[offset] = 1
# 握手后由组外采样
```

<details>
<summary>看实测输出与解释</summary>

```text
阶段=匿名映射逐页轻触后
anon=16080896
file=0
shmem=0
memory.current=16396288
相对基线：Δanon=9400320，Δfile=0，Δshmem=0
```

脚本向私有匿名映射的每一页写入一个字节后，anon 增加 9400320，file 和 shmem 增量都为 0，支持本阶段的匿名来源判断。申请量为 8388608 字节，anon 增量更大。本次未进一步分离解释器活动和采样窗口的影响，不能把整个增量写成映射的精确大小。

</details>

## 观察 3

```bash
allocation.close()
# 组外在固定有限窗口内读取 memory.stat
```

<details>
<summary>看实测输出与解释</summary>

```text
阶段=关闭匿名映射
anon=7692288
file=0
shmem=0
memory.current=8003584
```

关闭映射后，anon 降到 7692288，memory.current 也下降。两者并未恢复到最初读数，接下来文件阶段应与本步比较，避免把先前匿名映射造成的变化一起算入文件增量。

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
<summary>看实测输出与解释</summary>

```text
阶段=8 MiB 文件写入并 fsync 后
anon=7753728
file=8388608
shmem=0
memory.current=16654336
相对映射释放阶段：Δanon=61440，Δfile=8388608，Δshmem=0
```

文件以 O\_EXCL 在独占目录中新建，固定写入 8 MiB，fsync 并关闭后采样。相对上一步，file 增加 8388608，shmem 不变，anon 只增加 61440。结合已核对的 ext4，这支持普通文件页缓存的解释。fsync 后 file 仍在记账，写回完成不表示缓存已消失。

</details>

## 观察 5

```bash
file.unlink()
# 组外采样；受测进程退出后再次读取
```

<details>
<summary>看实测输出与解释</summary>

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

unlink 独占文件后，本次 file 降为 0。随后进程实际退出，workerExitCode=0，anon、file、shmem 均归零，但 memory.current 仍为 57344，包含仍在记账的内核开销。是否还有用户进程需看任务状态，不能单靠总内存非零判断。所有 memory.events 与 pids.events 增量均为 0。

</details>

## 适用边界

只申请 8 MiB 私有匿名映射、写入 8 MiB 自有普通文件，没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 也包含 tmpfs/shared memory，本次用 ext4 与 shmem=0 限定解释。各字段不是原子快照，anon+file 也不是完整总内存。

## 清理回读

匿名映射已关闭，独占文件已 unlink，受测进程已退出且任务数为 0。自有 cgroup 与唯一目录已删除，宿主相关挂载数为 0，独立健康回读通过。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [内存只给 50 MiB，怎么写完了 80 MiB 的文件？](page-cache.md)
- [进程以 137 退出，谁杀的？](memory-oom.md)
- [pids.max=5，为什么起不了五个子进程？](pids-limit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
