<a id="已经是-pid-1ps-为什么还能看见别人"></a>

# 自己是 PID 1，ps 却列出了一屏宿主进程

子进程进了新的 PID Namespace，/proc 还是外层那份挂载。两次采样对照着看，编号从哪儿来，列表又从哪儿来。

## 本课问题

getpid() 都返回 1 了，眼前这个 /proc 是哪一层 PID 空间的？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pid-proc) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先固定版本和观察对象"></a>

## 步骤 1：先分清是谁在报版本、谁在报编号

版本和编号是在两个地方采的。外层终端和隔离出来的子进程，很容易被当成同一个现场。

### 先预测

外层只有一级 PID 空间。新子进程的 getpid()=1，/proc 还是外层那份挂载，没重挂。这时比 /proc/self 的编号和 getpid()，再读 NSpid，会看到什么？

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

前两行是外层终端读到的内核和 unshare 版本，最后那个 1 是受限的 PID 1 子进程自己 print(os.getpid()) 打出来的。外层终端不是这个 PID 1，两边的结果别混着读。

答案：第 2 项。

子进程在新空间里是 1，可继承来的 procfs 还按外层空间编号，所以 /proc/self 指向的是外层编号，NSpid 从外层数起有两级。

选「相同、一层」的，是默认 /proc 会跟着进程一起换空间，其实要在子空间里重挂一次 procfs 才会这样。编号不同却只有一层，这个组合本身就不太对劲，碰到时先看看读的是不是同一个进程、procfs 归谁。

证据说明：2026-12-15，Linux 5.14：外层版本探针与 PID 1 子进程分别采样。

</details>

<a id="步骤-2保留旧-procfs只隔离-pid"></a>

## 步骤 2：先不动 /proc，看继承来的那份

保留旧的 procfs，看进了新 PID 空间以后，进程自己的编号和 /proc 里的编号对不对得上。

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

getpid=1，两个相等判据却都是 false。进程已经在新 PID Namespace 里了，继承来的 procfs 还在按外层空间编号。nspidBeforeRemountDepth=2，说明从外层数起有两级编号。

证据说明：2026-12-15，继承 procfs 的子进程采样；PID 与 inode 仅显示相等关系。

</details>

<details>
<summary>补充说明</summary>

这是 linux-lab.py 内部调用的节选，变量和受控子进程都靠父脚本准备，单独跑不起来。PID 和 inode 只公开相等关系。

</details>

<a id="步骤-3由新空间内进程挂载-procfs"></a>

## 步骤 3：在子空间里重挂一次 procfs

上一组留着旧挂载。这次只换 procfs 的归属，再比同样两个判据。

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

getpid 还是 1，proc1SamePidNamespace 和 procSelfEqualsGetpid 都变成了 true。唯一的变化是 procfs 换成了在新空间里挂的那份。用私有 mount namespace，是为了这次重挂不传到外层去。

读 /proc/self/status 时留意是谁在读。cat、grep 自己也会变成被观察的进程，两个不同命令打出来的 PID 不能逐个比。

证据说明：同日另一组子进程在新 PID 空间内挂载 procfs 后的采样。

</details>

<details>
<summary>补充说明</summary>

这一步同样是父脚本调用的片段。

</details>

<a id="步骤-4回看漏掉-fork-的历史反例"></a>

## 步骤 4：不带 --fork，第二个子进程就起不来了

看到 Cannot allocate memory，先看是谁在创建子进程、子空间的 PID 1 还在不在，再说是不是真缺内存。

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

unshare 改的是之后的子进程进哪个 PID 空间，当前这个 bash 还留在外层。第一个外部 /bin/echo 进了子空间，成了 PID 1，打印完就退出了。PID 1 一走，这个空间就不再接收新任务，后面的创建全部失败。

这里特意用外部的 /bin/echo。bash 内置的 echo 不新建进程，做不出这个对照。

所以看到 ENOMEM 别马上想 memcg OOM，先查 PID 1 什么时候没的、fork 返回了什么，再对一下内存事件。

证据说明：2026-12-14，Linux 4.9 / util-linux 2.23.2 的 fork 失败实录。

</details>

<details>
<summary>补充说明</summary>

这条历史命令只用来回放。

</details>

<a id="步骤-5按-syscall-还原视角形成顺序"></a>

## 步骤 5：顺着 syscall，看 procfs 是谁、在什么时候挂的

两种 /proc 视图都见过了。再按调用顺序看一遍，由哪个进程来挂，才能得到子空间的视图。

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

一行行往下读：unshare 先定好隔离条件，clone 造出子进程，子进程先把挂载传播改成私有，再挂 procfs，最后设主机名。procfs 是子进程在新空间里挂的，所以它看到的是子空间。

证据说明：同一 Linux 4.9 环境的 syscall trace 节选，省略地址、父子 PID 和退出通知。

</details>

<details>
<summary>补充说明</summary>

这份 util-linux 2.23.2 的历史 trace 省略了地址、父子 PID 和退出通知。现代工具的 syscall 和实现顺序可能不一样，要抓住的是这几个动作之间谁依赖谁，别把它当成所有版本的固定输出。

</details>

<a id="步骤-6确认退出和卸载"></a>

## 步骤 6：进程退了没有，挂载清了没有

/proc 的视图对了，再看两件事：实验进程退出没有，实验挂载清掉没有。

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

groupEmptyAfter=true，两组受控负载都退干净了。hostOwnedMounts=0，宿主上没留下实验挂载。

信号转发、孤儿回收和 ENOMEM 不在这两组清理采样里，要另外取证。

证据说明：2026-12-15，两组 PID/procfs 实验的退出与挂载清理读回。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="编号对象和后续子进程空间"></a>

### unshare 改的是下一个子进程出生在哪儿

回到那条没带 --fork 的命令，bash 为什么没变成 1？Linux v5.14 的 copy\_pid\_ns() 决定要不要复制 PID Namespace，nsproxy-&gt;pid\_ns\_for\_children 指向后续子进程要进的空间。unshare(CLONE\_NEWPID) 不会改写当前任务已有的 PID 身份。读源码时可以带个问题：没设 CLONE\_NEWPID 时，copy\_pid\_ns() 返回的是哪个对象，为什么不新建编号空间？

一个任务也不只有一个编号。struct pid 的 numbers\[\] 能记下它在多层空间里各自的编号，所以外层 procfs 能显示多级 NSpid。getpid() 和继承的 /proc 给出的编号对不上，先看两边各以哪个空间为准。

再看历史记录里的 ENOMEM。alloc\_pid() 分配并发布 PID 时会检查 PIDNS\_ADDING，空间一旦进入终止状态就不能再加任务，对应的错误路径可以返回 ENOMEM。PID 1 退出后的那个反例就是这么来的。但也别反过来认定，只要内存充足，ENOMEM 就和内存无关。排障时先定位是哪个调用失败、目标是哪个空间、init 是什么时候退的，再去对资源事件。

<a id="procfs-的视角有挂载时点"></a>

### ps 看到什么，取决于 procfs 在哪儿挂的

两组实验的 getpid 都是 1，进程列表的基准却不一样。procfs 挂载时，用的是挂载它的那个进程所在的 PID Namespace。fork 把子进程送进了新 PID 空间，继承来的 procfs 不会自己换掉。新建 mount namespace 会复制一份挂载表，得先改传播属性，再挂新的 procfs，编号和列表才是同一个视角。

ps 是从 procfs 读的。它列出外层的条目，只说明当前 procfs 还是那个视角，光凭列表判断不了任务有没有进新 PID 空间。反过来也一样，hidepid、权限限制、程序自己过滤都会让条目变少，列表短不代表隔离对了。

查容器运行时，把 getpid/NSpid、Namespace 句柄和目标的 mountinfo 放在一起看，它们分别回答编号、空间归属和挂载视图三个问题。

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

某个工具的 getpid()=1，ps 照样列出外层任务。有两种解释：procfs 绑在外层空间上，或者 ps 的筛选条件不一样。先做哪个检查，最直接地看出 procfs 归谁？

1. ps -eo pid,ppid,args（记录进程选择参数）
2. stat -f /proc（看挂载的文件系统类型）
3. readlink /proc/{1,self}/ns/pid

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

在继承来的 procfs 里，/proc/1 指向外层的 init，self 却是新空间里的进程。读这两个 PID Namespace 句柄一比，空间是不是同一个就清楚了。

ps 的参数解释的是怎么筛，stat -f 告诉你这是 proc 文件系统，两样都说不出 procfs 按哪个空间编号。两次读要在同一个观察进程、同一时刻做，权限拒绝或进程退出要照实处理。

</details>

## 独立复现与预检

先在项目根目录用 Python 3 回放公开证据。要真比 PID 和 procfs，找一台有权使用、可以丢的 Linux，先读 labs/linux/README.md 和固定脚本。脚本要求已经是 root，有 cgroup v2 的 cpu、memory、pids 控制器和所需依赖，以及本地可信编译的 lab-init。--internal 靠父脚本调用，别直接跑。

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

预期与验证：回放里两组 PID 都是 1，两个视角判据从 false 变成 true。默认脚本只打印计划。在独立 Linux 上跑全包的方法见实验说明，资源上限 1 核、256 MiB、64 tasks、180 秒。包里没有做 ENOMEM 或信号实验。


## 清理

证据回放不写东西。真跑时，固定脚本回收本次建的进程、cgroup 和目录。挂载卸不掉、或者组里还有进程，就停下不删，留着失败记录。别去动宿主的 /proc，也别放大权限重试。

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

- [容器和宿主的 user 句柄一样，算没隔离吗？](ns-handles.md)
- [TERM 发出去了，进程怎么还在？](signals.md)
- [挂载表分开了，新挂载还会传过去吗？](mount-propagation.md)

上一篇：[容器和宿主的 user 句柄一样，算没隔离吗？](ns-handles.md) · 下一篇：[TERM 发出去了，进程怎么还在？](signals.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
