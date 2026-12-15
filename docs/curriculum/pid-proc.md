# 已经是 PID 1，ps 为什么还能看见别人？

把进程编号、子进程的出生空间和 procfs 的挂载视角分开，用两组实测解释同一个 PID 1 的不同观察。

从进程到文件系统 · 第 2 项 · 预计 35 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/pid-proc) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：父进程
- 1：子 PID 空间
- 2：PID 1
- 3：继承 procfs
- 4：新 procfs

## 本课问题

getpid() 返回 1，是否足以证明 /proc 只展示这个容器？

## 步骤 1：先固定版本和观察对象

排除把工具行为、进程编号和挂载视角混成一个条件。

### 先预测

外层只有一级 PID 空间。新子进程 getpid()=1，却继承外层 procfs，尚未重挂。用这个进程比较 /proc/self 编号与 getpid，并读 NSpid，预期哪组结果？

1. 两个编号相等；NSpid 只有一层
2. 两个编号不同；NSpid 包含两层
3. 两个编号不同；NSpid 只有一层

### 操作

```bash
# 外层 Linux 终端：版本探针
uname -r
unshare --version
# 固定实验脚本建立的 PID 1 子进程：编号采样
python3 -c "import os; print(os.getpid())"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
5.14.0-570.25.1.el9_6.x86_64
unshare from util-linux 2.37.4
1
```

前两行分别对应外层终端的 uname -r 与 unshare --version；最后一行是隔离子进程中 print(os.getpid()) 的十进制输出。固定脚本先建立受限 PID 1 子进程，再在其中采样编号。版本行和编号从公开测量按各自命令的输出形态投影，分别属于外层探针与子进程采样点。

答案：第 2 项。

任务在子空间的编号为 1，但继承的 procfs 以外层 PID 空间为编号基准，因此 /proc/self 指向外层编号，NSpid 从外层开始显示两级。两个编号相等且只有一层，是在子空间内挂载 procfs 后的对照。编号不同却只剩一层不符合题设中同一进程、两级空间和继承挂载的组合；采样时若出现，应先核对读取对象和 procfs 归属。

证据说明：2026-12-15 现场实测公开测量的命令对应投影：版本来自 kernel 与 versions.unshare；1 来自 topics.pid-procfs.observations.inherited.pid。版本探针与子进程采样分别进行，输出按对应命令的标准输出形态展示。

</details>

## 步骤 2：保留旧 procfs，只隔离 PID

给出已经是 PID 1 却仍读到外层视图的反例。

### 操作

```bash
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-old --work "$WORK"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
getpid=1
proc1SamePidNamespace=false
procSelfEqualsGetpid=false
nspidBeforeRemountDepth=2
```

这是实验包内部调用摘录，不能脱离父脚本直接运行。进程出生在新 PID Namespace，继承的 procfs 却仍以外层空间编号。旧笔记中 bash\_pid=1 而 ps\_lines=397 是同类观察；397 是样本行数，不能当作进程总数或预期常量。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。 另对照旧笔记 2026-12-14：bash\_pid=1、ps\_lines=397，未重跑。

</details>

## 步骤 3：由新空间内进程挂载 procfs

只改变 procfs 归属，检查两个视角是否一致。

### 操作

```bash
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-new --work "$WORK"
# pid-new 内执行：mount -t proc proc /proc -o nosuid,nodev,noexec
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
getpid=1
proc1SamePidNamespace=true
procSelfEqualsGetpid=true
```

两组 getpid 都为 1，差别来自新 procfs。私有 mount namespace 避免把重挂操作传播到外层。读取 /proc/self/status 时，cat、grep 自身也可能成为被观察进程；因此不要拿两个不同命令的 PID 做逐值相等断言。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 步骤 4：回看漏掉 fork 的历史反例

区分 PID Namespace 生命周期失败和真实内存不足。

### 操作

```bash
unshare --pid /bin/bash -c 'echo "bash_pid=$$"; /bin/echo "first_child ok"; /bin/echo "second_child ok"; echo "done"'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
bash_pid=<outer-pid>
first_child ok
/bin/bash: fork: Cannot allocate memory
```

历史命令只用于回放。unshare 设置后续子进程的 PID 空间，当前 bash 仍在外层；第一个外部 echo 成为子空间 PID 1 后退出，后续创建失败。echo 内置命令不要求新建进程，外部 /bin/echo 才制造这个对照。仅凭 ENOMEM 文本不能判为 memcg OOM；应补 PID 1 生命周期、fork 返回值和内存事件证据。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 5：按 syscall 还原视角形成顺序

找出新 procfs 必须由哪个进程挂载。

### 操作

```bash
strace -f -e trace=unshare,clone,mount,sethostname unshare --uts --pid --fork --mount-proc --propagation private /bin/bash -c 'hostname syscall-demo'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
unshare(CLONE_NEWNS|CLONE_NEWUTS|CLONE_NEWPID) = 0
clone(...) = <child-pid>
[child] mount("none", "/", NULL, MS_REC|MS_PRIVATE, NULL) = 0
[child] mount("none", "/proc", NULL, MS_REC|MS_PRIVATE, NULL) = 0
[child] mount("proc", "/proc", "proc", MS_NOSUID|MS_NODEV|MS_NOEXEC, NULL) = 0
[child] sethostname("syscall-demo", 12) = 0
```

这是 util-linux 2.23.2 历史 trace 的节选；省略地址、父子 PID 和退出通知。先 unshare，再创建子进程，再调整传播并挂 procfs，最后改主机名。现代工具可能使用不同 syscall 或实现顺序，应核对语义依赖，不背 trace 文本。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 6：确认退出和卸载

把视图修复与实验回收分别验证。

### 操作

```bash
# 固定脚本的 pid-new 子进程内
umount /proc
# 父脚本检查本次叶组 cgroup.procs 与宿主挂载
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
groupEmptyAfter=true（两组）
hostOwnedMounts=0
```

组为空说明受控工作负载已退出；相关挂载为零说明没有留下实验挂载。没有覆盖信号转发、孤儿回收或 ENOMEM 的新实测，不能用这两项清理结果替代那些验证。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 原理深读

### 编号对象和后续子进程空间

Linux v5.14 的 copy\_pid\_ns() 解释了是否复制 PID Namespace；nsproxy-&gt;pid\_ns\_for\_children 指向后续子进程的目标。任务已有的 PID 身份不会因 unshare(CLONE\_NEWPID) 改成 1。struct pid 的 numbers\[\] 可记录多层编号，因此外层 procfs 能显示多级 NSpid。源码阅读题：copy\_pid\_ns() 在未设置 CLONE\_NEWPID 时返回哪一个对象，为什么不创建新编号空间？

alloc\_pid() 在分配并发布 PID 时检查 PIDNS\_ADDING；空间终止后不能再往其中添加任务，对应的错误路径可以返回 ENOMEM。这是生命周期反例，并不说明机器内存充足时 ENOMEM 永远与内存无关。排障先定位调用、目标空间和 init 退出顺序，再与资源事件交叉核对。

### procfs 的视角有挂载时点

procfs 挂载使用挂载进程所属的 PID Namespace 作为进程列表的基准。fork 后进入新 PID 空间，并不会自动替换已经继承的 procfs 挂载。新建 mount namespace 复制挂载表，改变传播属性后再挂载新的 procfs，才能把编号与列表视角统一。

ps 从 procfs 获取信息，ps 看见外层条目只说明当前 procfs 仍有那个视角，不能单独推出任务没有进入新 PID 空间。反过来，hidepid、权限或程序过滤也会减少条目，列表很短同样不能单独证明正确隔离。迁移到运行时排障时，同时检查 getpid/NSpid、Namespace 句柄和目标 mountinfo。

## 迁移练习

工具 getpid()=1，ps 列表仍含外层任务。候选为「procfs 绑定外层空间」或「ps 的筛选条件不同」。哪项最直接检验前一个候选？

1. ps -eo pid,ppid,args（记录进程选择参数）
2. stat -f /proc（确认挂载的文件系统类型）
3. readlink /proc/{1,self}/ns/pid

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

在题设的旧 procfs 中，/proc/1 是外层 init，自身句柄指向新的 PID Namespace；比较两者能直接检查两个对象是否属于同一空间。ps 参数能解释列表筛选，却不能确定 procfs 的 PID 基准。文件系统类型为 proc 也不能区分它绑定哪一层 PID 空间。需在同一观察进程和时刻读取，并处理权限拒绝或进程退出。

</details>

## 独立复现与预检

先做公开证据回放：在项目根目录、Python 3 可用。需要真实 PID/procfs 对照时，另在有权使用的可丢弃 Linux 审阅 labs/linux/README.md 和固定脚本；脚本需既有 root、cgroup v2 cpu/memory/pids、依赖和可信本地编译的 lab-init，不能直接调用 --internal。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import json
from pathlib import Path
p=json.loads(Path("labs/linux/measurements.json").read_text())["topics"]["pid-procfs"]["observations"]
for name,x in p.items():
 print(name, "pid",x["pid"],"procSelfEqualsGetpid",x["procSelfEqualsGetpid"],"proc1SamePidNamespace",x["proc1SamePidNamespace"])
PY
python3 labs/linux/linux-lab.py
```

预期与验证：回放两组 PID 均为 1，两个视角判据从 false 变为 true；默认脚本只打印计划。独立 Linux 全包执行方法见实验说明，其上限为 1 核、256 MiB、64 tasks、180 秒；其中未执行 ENOMEM 或信号实验。

## 清理

回放无写入。真实执行由固定脚本回收本次进程、cgroup 和目录；挂载不能卸载或组不为空时停止删除并保留失败记录，不调整宿主 /proc，不扩大权限重试。

## 关联实测

- [PID 1 与 procfs 的两个视图](observation-linux-pid-proc.md)：本轮验证 PID 与 procfs 的可见视图；没有测试 PID 1 信号处理、孤儿回收或退出后的 ENOMEM。Namespace inode 与真实宿主 PID 仅保留相等关系。

## 来源

现场实测：2026-12-15 的两组 PID/procfs 与清理实测为主体。fork/ENOMEM 和 syscall 顺序来自 2026-12-14 旧笔记，环境为 RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1；各步独立标记，旧样本未在本轮重跑。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3

- [PID Namespace 手册](<https://man7.org/linux/man-pages/man7/pid_namespaces.7.html>)
- [Linux v5.14 copy\_pid\_ns](<https://github.com/torvalds/linux/blob/v5.14/kernel/pid_namespace.c#L141>)
- [Linux v5.14 alloc\_pid](<https://github.com/torvalds/linux/blob/v5.14/kernel/pid.c#L159>)
- [unshare 工具手册](<https://man7.org/linux/man-pages/man1/unshare.1.html>)

## 关联课程与演练

- [ns-handles](ns-handles.md)
- [signals](signals.md)
- [mount-propagation](mount-propagation.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
