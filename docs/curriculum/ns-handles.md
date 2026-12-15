<a id="两个进程究竟共享什么"></a>

# 先查两个进程共享哪些 Namespace

逐类比较容器进程和宿主进程的 Namespace 句柄。NSpid、UID 映射与 cgroup 路径各回答一个问题，把它们放在一起核对隔离范围。

## 本课问题

user 和 cgroup 句柄相同，能说明容器与宿主机没有隔离吗？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/ns-handles) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1枚举自身句柄"></a>

## 步骤 1：列出当前系统的句柄

先看这台内核提供哪些入口，再比较进程，避免把历史系统的类型数当成固定规则。

### 操作

```bash
uname -r
ls -l /proc/$$/ns/
```

<details>
<summary>看输出与解释</summary>

```text
历史 4.9 样本：cgroup、ipc、mnt、net、pid、user、uts 共 7 类
各链接形如 pid:[<namespace-inode>]
```

Linux 4.9 样本列出了 cgroup、ipc、mnt、net、pid、user、uts 共 7 类，链接中的 inode 和文件时间未在节选中展开。这个列表描述的是采样内核，换一台机器时要重新核对它实际提供的入口。

证据说明：2026-12-14，Linux 4.9 句柄枚举实录，节选不展示 inode 与文件时间。

</details>

<a id="步骤-2按类型比较两个进程"></a>

## 步骤 2：逐类比较两个进程

看见一个容器进程后，先逐类判定它与当前进程是否共享对象，再讨论隔离了什么。

### 先预测

同一主机上同时读取 A、B，二者的 user 句柄相同。目前只读到 A 的 Uid 四个值都是 999，B 的 status 还没读。现在能确认哪一项？

1. 两进程共享 UID 映射
2. 两进程的有效 UID 相同
3. 两进程的资源组和内存上限相同

### 操作

```bash
# P 为自己创建且有权读取的实验进程 PID
for n in cgroup ipc mnt net pid user uts; do readlink "/proc/$$/ns/$n"; readlink "/proc/$P/ns/$n"; done
```

<details>
<summary>看输出与解释</summary>

```text
历史对照（伪名化）
ipc/mnt/net/pid/uts: different
user/cgroup: same
```

ipc/mnt/net/pid/uts 的标识不同，user/cgroup 相同。这五类空间各自独立，不要求 user 与 cgroup 也必须不同。比较要在同一主机上针对同一类型，并确认进程仍然有效。读取被拒绝时，记录拒绝结果，不把它记成标识不同。

cgroup Namespace 改变路径的呈现，资源控制仍要看实际层级与控制器。

答案：第 1 项。

同类型的 user 句柄相同，支持两进程共享 User Namespace，也就共享这个空间的 UID 映射。有效 UID 属于各进程的凭据，同一 User Namespace 内可以有不同 UID，需要继续读 B 的 status。资源组与内存上限还要分别查 cgroup 路径和控制文件，user 句柄不能回答这两个问题。

证据说明：同次 Linux 4.9 实录中的容器与宿主句柄对照。

</details>

<a id="步骤-3对照身份与父进程"></a>

## 步骤 3：把内外两层 PID 对起来

句柄给出共享关系，接着读 status，把容器里的 PID 1 与外层实际任务对应起来。

### 操作

```bash
grep -E '^(Name|Uid|Gid|Pid|PPid|NSpid):' "/proc/$P/status"
```

<details>
<summary>看输出与解释</summary>

```text
Name: lab-worker
Pid: <outer-pid>
PPid: <shim-pid>
Uid: 999 999 999 999
Gid: 999 999 999 999
NSpid: <outer-pid> 1
```

看 NSpid 的两个值：同一个任务在外层用 &lt;outer-pid&gt; 编号，在子空间内是 1。Uid 和 Gid 的四个值均保留为 999，名称和 PID 已替换。

宿主机把数字解析成什么用户名，取决于宿主自己的账号表，不能据此断言容器里存在同名账号。PPid 指向 shim 只证明这个样本的父子关系。要解释 shim 做了哪些工作，还需要运行时版本与生命周期证据。

证据说明：同次实录的目标进程 status，保留 UID/GID 与两层 PID 关系。

</details>

<a id="步骤-4只改变-uts-做单变量对照"></a>

## 步骤 4：单独改变一次 UTS

把主机名的变化与其他视图分开看，检查 UTS 的影响范围。

### 操作

```bash
# 历史回放；实际练习使用 lab 中的无主机名写入探针
unshare --uts /bin/bash -c 'hostname atlas-uts; hostname; readlink /proc/$$/ns/uts'
hostname
```

<details>
<summary>看输出与解释</summary>

```text
inside=atlas-uts
outside=<unchanged-hostname>
UTS changed；PID/Mount unchanged
```

子空间显示 atlas-uts，外层 hostname 保持不变，PID 与 Mount 也未改变。UTS 不管理 IP、路由或 DNS 记录，主机名变化没有验证网络隔离。

这条命令用于历史回放。文末练习采用不写主机名的探针。若另行复现，先准备可丢弃环境，权限被拒绝就停止，不给现用主机增加能力。

证据说明：2026-12-14 的 UTS 单变量对照，仅回放这次主机名变化。

</details>

<a id="步骤-5读取映射和资源路径"></a>

## 步骤 5：再读 UID 映射和资源路径

同样是 UID 0，外层身份和资源限额可能不同。句柄看完后，用映射与资源路径继续核对。

### 操作

```bash
cat /proc/self/uid_map
cat /proc/self/gid_map
cat /proc/self/cgroup
```

<details>
<summary>看输出与解释</summary>

```text
教学示例：UID 映射可为 0 100000 65536
v1 行形如 2:cpu,cpuacct:/atlas-demo
v2 行形如 0::/atlas-demo
```

这里的 0 100000 65536 是未实测的 UID 映射示例。空间内的 UID 0 可以映射到外层非 0 UID，但还不能由此断言其他 Namespace、挂载和权限边界都合适。

资源路径也要结合挂载来看。v1 使用多树，v2 使用统一树，不能只按行的长短判断。cgroup Namespace 虚拟化后，呈现的路径也可能变短。

证据说明：教学示例，用于说明 UID 映射与 v1/v2 路径格式。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="句柄对应对象打开句柄也是引用"></a>

### 句柄留住了对象，不一定留住进程

/proc/PID/ns 下的链接指向 nsfs Namespace 对象。要确认两个进程是否共享对象，可以解引用同类型链接，比较设备号和 inode。采样时还要确认任务没有退出，也没有发生 PID 重用，否则两次读取可能已经指向不同任务。

内核并没有一个囊括所有类型的统一容器字段。nsproxy 聚合部分 Namespace 引用，User Namespace 通过凭据相关结构关联，PID 归属还涉及独立的编号对象。读某一种句柄，只能回答这种对象是否相同。

打开 Namespace 文件描述符，或保留相应 bind mount，会延长对象的生命周期。对象存在不等于里面还有活进程：网络空间内的任务已经退出，空间仍可能被句柄持有。诊断时先核对进程和句柄的归属，再区分活动工作负载与残留引用。来源不明的持久句柄不要直接删除。

<a id="八种边界各自回答一个问题"></a>

### 视图、凭据和资源限额要分别查

PID 隔离进程编号，UTS 隔离主机名与 NIS 域名。IPC 管理 System V IPC 与 POSIX 消息队列的视图，Mount 管理挂载列表，Network 管理接口、协议栈和端口。User 管理 UID/GID 映射与能力的作用域，Cgroup 改变层级根的视图，Time 虚拟化部分时钟偏移。Time 并不让每个容器拥有任意独立的墙钟。

这些视图本身不提供 CPU、内存或任务数上限。旧容器即使与宿主共享 user/cgroup 句柄，也仍可能加入独立资源组。另一个反例是 UTS 已独立的进程，它仍能耗尽共享 CPU。

带到排障现场时，分三次问：进程共享哪个对象，以什么凭据访问，又受哪个祖先资源组约束。每个问题都需要自己的证据。

不同版本的入口还会有差异。新系统可能出现 time、time\_for\_children、pid\_for\_children 等文件，句柄文件数不等于 Namespace 类型数。Time Namespace 自 Linux 5.6 引入，是否可用还要核对内核配置与权限。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 普通进程 | UID 在哪个空间读取 |
| Namespace 句柄 | 句柄是否属于同一类型 |
| 容器进程 | 采到的是哪个实际任务 |
| UID 映射 | UID 映射到外层是多少 |
| 资源层级 | 资源控制路径是哪一条 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

同一 Pod 的两个容器，net 句柄相同、pid 句柄不同。可能是配置要求独立 PID 空间，也可能采样对应错了任务。先取哪组证据区分？

1. 容器的 hosts 内容与监听端口
2. 容器的数字身份与网络统计
3. Pod 的进程共享配置与容器到任务的映射

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

先用 shareProcessNamespace 等配置确定期望关系，再用运行时映射确认容器对应的当前宿主 PID、启动时间与句柄，才能区分配置结果和采样错误。hosts、监听端口能解释网络使用方式，却不能证明采到的 PID 属于当前容器。UID/GID 与流量统计也不能标识 PID Namespace。任务映射正确而配置与句柄仍矛盾时，再追查运行时创建过程。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

两个进程都显示 UID 0，外层身份也一定相同吗？

以 Linux 初始 User Namespace 作为外层基准，在目标所属空间读取 UID。同类型句柄已完成判等，尚未提供 UID 映射与能力集。

| 组别 | User Namespace | 空间内有效 UID | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 共享初始空间 | 0 | 初始空间里的 UID 0 | 共享初始 User Namespace 时，0 使用同一套映射。这个读数还没有说明两者的能力集、挂载与资源限制是否相同。 | 读取目标有效 UID、user 句柄和能力集，再检查各自的资源组归属。 |
| B | 共享初始空间 | 999 | 初始空间里的 UID 999 | 共享映射不等于共享凭据。一个任务使用 999，另一个任务仍可使用其他 UID，资源限额也不能由这个数推出。 | 比较两进程的有效 UID 与 user 句柄，另读各自的资源控制路径。 |
| C | 独立子空间 | 0 | 子空间里的 UID 0，需查外层映射 | 子空间的 0 需要经过 UID 映射，不能直接当作外层的 0。能力同样有空间作用域。 | 沿目标 UID 映射核对到初始空间，并查清目标资源由哪个 User 空间管理。 |
| D | 独立子空间 | 999 | 子空间里的 UID 999，需查外层映射 | 这里的 999 是子空间编号，外层数值取决于映射。它与共享空间中同为 999 的任务，未必是同一外层身份。 | 读取目标映射和外层观察到的凭据，并确认采样对应同一个存活任务。 |

</details>

## 独立复现与预检

在普通 Linux 终端运行，需要 procfs 和 Python 3。探针只创建自己的一次短子进程。procfs 不存在或读取受限时就停止。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import os,subprocess
from pathlib import Path
p=subprocess.Popen(["sleep","2"])
try:
 for n in ("pid","uts","ipc","mnt","net","user","cgroup","time"):
  a=Path(f"/proc/{os.getpid()}/ns/{n}"); b=Path(f"/proc/{p.pid}/ns/{n}")
  if a.exists() and b.exists():
   x,y=a.stat(),b.stat(); print(n,(x.st_dev,x.st_ino)==(y.st_dev,y.st_ino))
finally:
 p.terminate(); p.wait(timeout=3)
PY
cat /proc/self/uid_map
cat /proc/self/cgroup
```

预期与验证：普通 fork/exec 子进程通常继承父进程的 Namespace，可以用打印的相等关系核对。这个练习只检查继承，没有创建容器。课中的容器句柄对照使用另一组配置。


## 清理

finally 会终止本次子进程并 wait，没有创建挂载或文件。若权限不足，保留错误，不改为检查他人的进程。

## 关联实测

- [进程成了 PID 1，/proc 变了吗](observation-linux-pid-proc.md)：本次只比较 PID 编号与 procfs 视图。PID 1 的信号处理、孤儿回收和退出后的 ENOMEM 都未测试。公开文件不保留 Namespace inode 或真实宿主 PID，只保留相等关系。
- [只有一个进程，pids.current 在数什么](observation-linux-pids-count.md)：本例使用 cgroup v2 普通 domain 叶组，只包含一个进程及 3 个等待线程。pids.current 包含后代组任务，本例没有更深子组。读数来自固定握手阶段的组外快照，未制造耗尽、EAGAIN 或线程竞争。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

笔记实测：句柄、身份与 UTS 观察取自 2026-12-14 实录，实验期为 2026-12-11 至 2026-12-14，完整版本见实测环境。上述历史步骤未在 2026-12-15 重新采样。公开文本保留数值，进程、路径与 Namespace 标识采用中性名称或相等关系。User 映射及 v2 路径是教学示例。

内容修订：1。

事实日期：2026-12-14

适用环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1

- [Namespace 类型与 /proc 接口](<https://man7.org/linux/man-pages/man7/namespaces.7.html>)
- [User Namespace 与 UID 映射](<https://man7.org/linux/man-pages/man7/user_namespaces.7.html>)
- [Time Namespace 的时钟范围](<https://man7.org/linux/man-pages/man7/time_namespaces.7.html>)

</details>

## 关联课程与演练

- [PID 是 1，进程列表却像在宿主机](pid-proc.md)
- [能力集和 Seccomp，分别怎样核对？](capabilities.md)
- [机器有空闲 CPU，任务却在等配额](cpu-quota.md)

下一篇：[PID 是 1，进程列表却像在宿主机](pid-proc.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
