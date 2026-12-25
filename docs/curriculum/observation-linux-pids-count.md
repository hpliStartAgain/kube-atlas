<a id="一个进程的线程数怎样进入-pids-计数"></a>

# 只有一个进程，pids.current 在数什么

一个进程创建 3 个等待线程时，怎样把进程集合、线程列表和 pids.current 的变化对起来？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/linux-pids-count/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。

## 观察 1

```bash
# 组外观察者调用 members(group)
(group / "pids.current").read_text()
(group / "cgroup.procs").read_text()
(group / "cgroup.threads").read_text()
```

<details>
<summary>看实测输出与解释</summary>

```text
阶段=单进程基线
pids.current=1
cgroup.procs 行数=1
cgroup.threads 行数=1
```

受测进程发出就绪握手后等待，三个文件都由组外父进程读取，因此采样者不会被算进受测组。先记下 pids.current=1，cgroup.procs 与 cgroup.threads 也各有一行，这是创建附加线程前的基线。

</details>

## 观察 2

```bash
# 受测进程只创建 3 个等待事件的线程
for event in ready:
    task = threading.Thread(target=idle, args=(event,))
    task.start()
# 全部就绪后，组外再次读取三个控制文件
```

<details>
<summary>看实测输出与解释</summary>

```text
阶段=3 个附加线程均已就绪
pids.current=4
cgroup.procs 行数=1
cgroup.threads 行数=4
进程集合与基线相同=true
```

三个附加线程全部就绪后，先看进程集合与基线相同=true，再比较两个列表。cgroup.procs 仍只有一个进程，cgroup.threads 却有四行，pids.current 也为 4。主线程和三个附加线程都进入任务计数，进程数没有随之变成 4。

</details>

## 观察 3

```bash
stop.set()
for task in tasks:
    task.join(timeout=2)
# 组外等待最多 1 秒并读回
```

<details>
<summary>看实测输出与解释</summary>

```text
阶段=附加线程 join 完成
pids.current=1
cgroup.procs 行数=1
cgroup.threads 行数=1
进程集合与基线相同=true
```

stop.set() 释放等待线程，join 完成后，线程列表和 pids.current 都回到 1。cgroup.procs 的集合仍与基线相同，说明附加线程退出时，同一个主进程还在等待下一阶段，尚未退出。

</details>

## 观察 4

```bash
# 向受测进程发送固定 exit 握手，wait 后从组外读回
self.proc.wait(timeout=3)
members(group)
```

<details>
<summary>看实测输出与解释</summary>

```text
阶段=进程退出
workerExitCode=0
pids.current=0
cgroup.procs 行数=0
cgroup.threads 行数=0
pids.events max 增量=0
```

本步先等待受测进程真正退出，再从组外读回。workerExitCode=0 与三个计数归零分别回答退出结果和组内残留任务。pids.events 的 max 增量为 0，说明这次没有触发任务数限额，不能用它证明耗尽分支。

</details>

## 适用边界

本例使用 cgroup v2 普通 domain 叶组，只包含一个进程及 3 个等待线程。pids.current 包含后代组任务，本例没有更深子组。读数来自固定握手阶段的组外快照，未制造耗尽、EAGAIN 或线程竞争。

## 清理回读

附加线程已 join，受测进程实际退出码为 0，组内任务计数归零。自有父子 cgroup 和唯一目录已删除，最终独立回读确认保护服务、节点 Ready 与既有 HTTP 状态一致。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [pids.max=5，为什么起不了五个子进程？](pids-limit.md)
- [容器和宿主的 user 句柄一样，算没隔离吗？](ns-handles.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
