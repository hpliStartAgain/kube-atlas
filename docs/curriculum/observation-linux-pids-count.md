# 一个进程的线程数怎样进入 pids 计数

cgroup.procs 始终只有一个进程时，为什么 pids.current 会升降？

实测日期：2026-12-15。环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2；Python 3.9.21；ext4；页大小 4096 字节。

## 观察 1

```bash
# 组外观察者调用 members(group)
(group / "pids.current").read_text()
(group / "cgroup.procs").read_text()
(group / "cgroup.threads").read_text()
```

<details>
<summary>展开实测输出与解释</summary>

```text
阶段=单进程基线
pids.current=1
cgroup.procs 行数=1
cgroup.threads 行数=1
```

受测进程先发出就绪握手并等待。三个控制文件由组外父进程读取，采样者不进入受测组。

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
<summary>展开实测输出与解释</summary>

```text
阶段=3 个附加线程均已就绪
pids.current=4
cgroup.procs 行数=1
cgroup.threads 行数=4
进程集合与基线相同=true
```

一个主线程加 3 个附加线程形成 4 个任务。进程集合不变，pids 与线程列表同时增加。

</details>

## 观察 3

```bash
stop.set()
for task in tasks:
    task.join(timeout=2)
# 组外等待最多 1 秒并读回
```

<details>
<summary>展开实测输出与解释</summary>

```text
阶段=附加线程 join 完成
pids.current=1
cgroup.procs 行数=1
cgroup.threads 行数=1
进程集合与基线相同=true
```

释放等待事件并 join 后，附加线程退出；同一个主进程仍在等待下一阶段。

</details>

## 观察 4

```bash
# 向受测进程发送固定 exit 握手，wait 后从组外读回
self.proc.wait(timeout=3)
members(group)
```

<details>
<summary>展开实测输出与解释</summary>

```text
阶段=进程退出
workerExitCode=0
pids.current=0
cgroup.procs 行数=0
cgroup.threads 行数=0
pids.events max 增量=0
```

进程退出后任务数和两个列表同时归零，本次没有触发任务数限额。

</details>

## 适用边界

本例为 cgroup v2 的普通 domain 叶组，一个进程及 3 个等待线程。pids.current 具有子树语义，本例没有更深子组。没有制造耗尽、EAGAIN 或线程竞争；数值比较来自握手阶段的组外快照。

## 清理回读

线程已 join，受测进程实际退出码为 0；组内计数归零，自有父子 cgroup 和唯一目录已删除。最终独立回读保护服务、节点 Ready 与既有 HTTP 状态一致。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [pids-limit](pids-limit.md)
- [ns-handles](ns-handles.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
