<a id="已经是-pid-1ps-为什么还能看见别人"></a>

# PID 是 1，进程列表却像在宿主机

子进程进入新 PID Namespace，/proc 仍沿用外层挂载。对照两次采样，查清进程编号与列表各从哪里来。

## 本课问题

getpid() 已经返回 1，怎样判断眼前的 /proc 属于哪一层 PID 空间？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pid-proc) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先固定版本和观察对象"></a>

## 步骤 1：核对版本和进程编号

先确认工具版本，再确认被观察进程的编号。否则，外层终端与隔离子进程的结果很容易被读成同一个现场。

### 先预测

外层只有一级 PID 空间。新子进程的 getpid()=1，/proc 沿用外层挂载，还没有重挂。此时比较 /proc/self 的编号与 getpid()，再读 NSpid，会得到哪组结果？

1. 两个编号相同，NSpid 显示一层
2. 两个编号不同，NSpid 显示两层
3. 两个编号不同，NSpid 显示一层

### 操作

```bash
# 外层 Linux 终端：版本探针
uname -r
unshare --version
# 固定实验脚本建立的 PID 1 子进程：编号采样
python3 -c "import os; print(os.getpid())"
```

<details>
<summary>看输出与解释</summary>

```text
5.14.0-570.25.1.el9_6.x86_64
unshare from util-linux 2.37.4
1
```

前两行分别是外层终端采集的内核版本与 unshare 版本，最后的 1 是受限 PID 1 子进程执行 print(os.getpid()) 的结果。版本和编号在两处采集，不能把外层终端当作这个 PID 1。

答案：第 2 项。

子进程在新空间中的编号是 1，继承的 procfs 仍按外层空间编号，所以 /proc/self 指向外层编号，NSpid 从外层起显示两级。在子空间内重新挂载 procfs，才会得到编号相同、只显示一层的对照结果。这里观察的是同一进程的两级空间，若编号不同却只有一层，应先核对读取对象与 procfs 归属。

证据说明：2026-12-15，Linux 5.14：外层版本探针与 PID 1 子进程分别采样。

</details>

<a id="步骤-2保留旧-procfs只隔离-pid"></a>

## 步骤 2：读取继承的 /proc

暂时保留旧 procfs，检查进入新 PID 空间后，进程自己的编号与 /proc 的编号能否对上。

### 操作

```bash
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-old --work "$WORK"
```

<details>
<summary>看输出与解释</summary>

```text
getpid=1
proc1SamePidNamespace=false
procSelfEqualsGetpid=false
nspidBeforeRemountDepth=2
```

getpid=1，两个相等判据却为 false，说明进程已在新 PID Namespace，而继承的 procfs 仍按外层空间编号。nspidBeforeRemountDepth=2 记录了从外层起算的两级编号。

这是 linux-lab.py 内部调用的节选，变量与受控子进程依赖父脚本，不能单独运行。

证据说明：2026-12-15，继承 procfs 的子进程采样；PID 与 inode 仅显示相等关系。

</details>

<a id="步骤-3由新空间内进程挂载-procfs"></a>

## 步骤 3：在子空间内挂载 procfs

上一组保留了旧挂载。这次只改变 procfs 的归属，再比较同样的两个判据。

### 操作

```bash
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-new --work "$WORK"
# pid-new 内执行：mount -t proc proc /proc -o nosuid,nodev,noexec
```

<details>
<summary>看输出与解释</summary>

```text
getpid=1
proc1SamePidNamespace=true
procSelfEqualsGetpid=true
```

本步同样是父脚本调用片段。getpid 仍是 1，proc1SamePidNamespace 和 procSelfEqualsGetpid 变为 true。变化来自新挂载的 procfs。私有 mount namespace 用于避免重挂操作传播到外层。

读取 /proc/self/status 时，还要留意是谁在读。cat、grep 自身也可能成为被观察进程，不能拿两个不同命令的 PID 逐值比较。

证据说明：同日另一组子进程在新 PID 空间内挂载 procfs 后的采样。

</details>

<a id="步骤-4回看漏掉-fork-的历史反例"></a>

## 步骤 4：回放不带 --fork 的启动

遇到 Cannot allocate memory，先核对是谁创建子进程、子空间的 PID 1 是否还在，再判断是否真是内存不足。

### 操作

```bash
unshare --pid /bin/bash -c 'echo "bash_pid=$$"; /bin/echo "first_child ok"; /bin/echo "second_child ok"; echo "done"'
```

<details>
<summary>看输出与解释</summary>

```text
bash_pid=<outer-pid>
first_child ok
/bin/bash: fork: Cannot allocate memory
```

这条历史命令仅用于回放。unshare 改的是后续子进程的 PID 空间，当前 bash 仍在外层。第一个外部 /bin/echo 进入子空间成为 PID 1，打印后退出，后续创建随即失败。bash 的 echo 内置命令不需要新建进程，外部 /bin/echo 才能形成这个对照。

ENOMEM 文本本身不足以判定 memcg OOM。还需要核对 PID 1 的生命周期、fork 返回值和内存事件。

证据说明：2026-12-14，Linux 4.9 / util-linux 2.23.2 的 fork 失败实录。

</details>

<a id="步骤-5按-syscall-还原视角形成顺序"></a>

## 步骤 5：沿 syscall 找挂载时点

已经看见两种 /proc 视图，再沿调用顺序确认：由哪个进程挂载，才能得到子空间的视图。

### 操作

```bash
strace -f -e trace=unshare,clone,mount,sethostname unshare --uts --pid --fork --mount-proc --propagation private /bin/bash -c 'hostname syscall-demo'
```

<details>
<summary>看输出与解释</summary>

```text
unshare(CLONE_NEWNS|CLONE_NEWUTS|CLONE_NEWPID) = 0
clone(...) = <child-pid>
[child] mount("none", "/", NULL, MS_REC|MS_PRIVATE, NULL) = 0
[child] mount("none", "/proc", NULL, MS_REC|MS_PRIVATE, NULL) = 0
[child] mount("proc", "/proc", "proc", MS_NOSUID|MS_NODEV|MS_NOEXEC, NULL) = 0
[child] sethostname("syscall-demo", 12) = 0
```

这份 util-linux 2.23.2 历史 trace 省略了地址、父子 PID 和退出通知。按行读：unshare 先设置隔离条件，clone 创建子进程，子进程调整挂载传播并挂载 procfs，最后设置主机名。

现代工具的 syscall 或实现顺序可能不同。需要核对的是这些动作之间的语义依赖，不能把这段 trace 当作所有版本的固定输出。

证据说明：同一 Linux 4.9 环境的 syscall trace 节选，省略地址、父子 PID 和退出通知。

</details>

<a id="步骤-6确认退出和卸载"></a>

## 步骤 6：检查进程和挂载是否回收

/proc 视图正确之后，还要分别确认实验进程已退出、实验挂载已清理。

### 操作

```bash
# 固定脚本的 pid-new 子进程内
umount /proc
# 父脚本检查本次叶组 cgroup.procs 与宿主挂载
```

<details>
<summary>看输出与解释</summary>

```text
groupEmptyAfter=true（两组）
hostOwnedMounts=0
```

groupEmptyAfter=true 表示两组受控工作负载均已退出，hostOwnedMounts=0 表示宿主没有遗留实验挂载。信号转发、孤儿回收和 ENOMEM 没有纳入这两组清理采样，需分别取证。

证据说明：2026-12-15，两组 PID/procfs 实验的退出与挂载清理读回。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="编号对象和后续子进程空间"></a>

### unshare 改的是下一次子进程出生的位置

回到那条没有 --fork 的命令：bash 为什么没变成 1？Linux v5.14 的 copy\_pid\_ns() 决定是否复制 PID Namespace，nsproxy-&gt;pid\_ns\_for\_children 指向后续子进程要进入的空间。unshare(CLONE\_NEWPID) 不会重写当前任务已经拥有的 PID 身份。可以带着这个问题读源码：没有设置 CLONE\_NEWPID 时，copy\_pid\_ns() 返回哪个对象，为什么不创建新编号空间？

一个任务也不只对应一个可见编号。struct pid 的 numbers\[\] 可以记录它在多层空间中的编号，外层 procfs 因而能显示多级 NSpid。getpid() 与继承的 /proc 给出不同编号时，先查各自的空间基准。

再看历史记录中的 ENOMEM。alloc\_pid() 在分配并发布 PID 时检查 PIDNS\_ADDING，空间终止后便不能继续添加任务，相应错误路径可以返回 ENOMEM。这解释了 PID 1 退出后的生命周期反例，却不表示内存充足时所有 ENOMEM 都与内存无关。排障时先定位失败调用、目标空间和 init 退出顺序，再交叉检查资源事件。

<a id="procfs-的视角有挂载时点"></a>

### ps 读到的视图取决于 procfs 在哪里挂载

两组实验的 getpid 都为 1，进程列表的基准却不同。procfs 挂载时采用挂载进程所属的 PID Namespace。fork 让子进程进入新 PID 空间，但不会自动换掉继承来的 procfs。新建 mount namespace 会复制挂载表，需要先调整传播属性，再挂载新的 procfs，才能让编号与列表使用同一视角。

ps 从 procfs 读取信息。它列出外层条目，能说明当前 procfs 仍提供那个视角，不能单凭列表判定任务没有进入新 PID 空间。反方向也一样：hidepid、权限限制或程序过滤都会减少条目，列表很短不等于隔离正确。

检查容器运行时时，把 getpid/NSpid、Namespace 句柄和目标 mountinfo 放在一起看。它们分别回答编号、空间归属和挂载视图的问题。

另一个 2026-12-14 的 Linux 4.9 实录记录了 bash\_pid=1、ps\_lines=397，体现的也是编号与 procfs 视图不同。397 只是那个样本的输出行数，不是进程总数，也不是复现时应得到的常量。这份历史对照与本课 Linux 5.14 的两个相等判据分别采集。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- 父进程
- 子 PID 空间
- PID 1
- 继承 procfs
- 新 procfs

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

一个工具的 getpid()=1，ps 仍列出外层任务。现在有两个解释：procfs 绑定外层空间，或 ps 的筛选条件不同。先做哪项检查，最直接检验 procfs 的归属？

1. ps -eo pid,ppid,args（记录进程选择参数）
2. stat -f /proc（确认挂载的文件系统类型）
3. readlink /proc/{1,self}/ns/pid

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

在这里继承的 procfs 中，/proc/1 指向外层 init，self 对应的新进程属于新 PID Namespace。比较两个 PID Namespace 句柄，可以直接核对空间是否相同。ps 参数解释筛选方式，stat -f 确认文件系统类型，二者都不能确定 procfs 的编号基准。应在同一观察进程与时刻读取，并处理权限拒绝或进程退出。

</details>

## 独立复现与预检

先在项目根目录用 Python 3 回放公开证据。需要真实比较 PID 与 procfs 时，在有权使用的可丢弃 Linux 上先读 labs/linux/README.md 和固定脚本。脚本要求既有 root、cgroup v2 cpu/memory/pids 控制器、所需依赖，以及可信本地编译的 lab-init。--internal 依赖父脚本，不能直接调用。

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

预期与验证：回放中，两组 PID 都是 1，两个视角判据从 false 变为 true。默认脚本只打印计划。独立 Linux 全包的执行方式见实验说明，资源上限为 1 核、256 MiB、64 tasks、180 秒。包内没有执行 ENOMEM 或信号实验。


## 清理

证据回放没有写入。真实执行时，固定脚本回收本次创建的进程、cgroup 和目录。若挂载无法卸载，或组内仍有进程，停止删除并保留失败记录。不要调整宿主 /proc，也不要扩大权限重试。

## 关联实测

- [进程成了 PID 1，/proc 变了吗](observation-linux-pid-proc.md)：本次只比较 PID 编号与 procfs 视图。PID 1 的信号处理、孤儿回收和退出后的 ENOMEM 都未测试。公开文件不保留 Namespace inode 或真实宿主 PID，只保留相等关系。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：两组 PID/procfs 及清理读数采自 2026-12-15，完整版本见实测环境。版本字段来自公开测量的 kernel、versions.unshare，编号来自 topics.pid-procfs.observations.inherited.pid，分别对应外层探针与子进程采样。

fork/ENOMEM、syscall 顺序及 bash/ps 对照来自 2026-12-14 实录，实验期为 2026-12-11 至 2026-12-14，未在 2026-12-15 重采。历史环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。公开文本保留数值，进程与路径使用中性名称，宿主 PID 和 Namespace inode 以相等关系呈现。命令变量由 linux-lab.py 提供。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3

- [PID Namespace 手册](<https://man7.org/linux/man-pages/man7/pid_namespaces.7.html>)
- [Linux v5.14 copy\_pid\_ns](<https://github.com/torvalds/linux/blob/v5.14/kernel/pid_namespace.c#L141>)
- [Linux v5.14 alloc\_pid](<https://github.com/torvalds/linux/blob/v5.14/kernel/pid.c#L159>)
- [unshare 工具手册](<https://man7.org/linux/man-pages/man1/unshare.1.html>)

</details>

## 关联课程与演练

- [先查两个进程共享哪些 Namespace](ns-handles.md)
- [TERM 发出之后，进程为什么还在？](signals.md)
- [挂载隔离之后，还要查传播方向](mount-propagation.md)

上一篇：[先查两个进程共享哪些 Namespace](ns-handles.md) · 下一篇：[TERM 发出之后，进程为什么还在？](signals.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
