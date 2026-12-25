<a id="两个进程究竟共享什么"></a>

# 容器和宿主的 user 句柄一样，算没隔离吗？

把容器进程和宿主进程的 Namespace 句柄一类一类比过去。NSpid、UID 映射、cgroup 路径各回答一个问题，合起来才看得出隔离到了哪一步。

## 本课问题

/proc/PID/ns 下面那一排链接，每一个到底能告诉你什么，又有哪些事它说不了？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/ns-handles) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1枚举自身句柄"></a>

## 步骤 1：这台内核有哪几类句柄

先看这台内核提供了哪些入口，再去比进程，别把老系统上的类型数当成固定规则。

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

Linux 4.9 这台列出了 cgroup、ipc、mnt、net、pid、user、uts，一共 7 类。换一台机器、换个内核，列表可能不一样，到时候重新数一遍。

证据说明：2026-12-14，Linux 4.9 句柄枚举实录，节选不展示 inode 与文件时间。

</details>

<a id="步骤-2按类型比较两个进程"></a>

## 步骤 2：两个进程，一类一类比

拿到一个容器进程，先逐类看它和当前进程是不是共享同一个对象，再谈隔离了什么。

### 先预测

同一台主机上同时读 A 和 B，两者的 user 句柄相同。目前只读到 A 的 Uid 四个值都是 999，B 的 status 还没读。现在能下哪个结论？

1. 两个进程共用同一套 UID 映射
2. 两个进程的有效 UID 相同
3. 两个进程的资源组和内存上限相同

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

ipc、mnt、net、pid、uts 五类都不一样，user 和 cgroup 一样。这五类各自独立，并不要求 user 和 cgroup 也得跟着分开。

比的时候要在同一台主机上、同一种类型之间比，进程也得还活着。读的时候被拒绝了，就记「被拒绝」，别记成不同。

cgroup Namespace 只改路径怎么显示，资源到底怎么管，还得看实际层级和控制器。

答案：第 1 项。

user 句柄相同，说明两个进程在同一个 User Namespace 里，自然共用这个空间的 UID 映射。

有效 UID 是每个进程自己的凭据，同一个 User Namespace 里完全可以一个是 999、一个是别的，要读 B 的 status 才知道。资源组和内存上限得去查 cgroup 路径和控制文件，user 句柄回答不了。

证据说明：同次 Linux 4.9 实录中的容器与宿主句柄对照。

</details>

<a id="步骤-3对照身份与父进程"></a>

## 步骤 3：把里外两层的 PID 对上

句柄说了共享关系，接着读 status，把容器里的 PID 1 和外层真实的任务对应起来。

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

NSpid 有两个值，同一个任务在外层是 &lt;outer-pid&gt;，在子空间里是 1。Uid、Gid 四个值都是 999。

宿主把 999 翻译成哪个用户名，看的是宿主自己的账号表，不代表容器里有个同名账号。PPid 指向 shim，也只说明这个样本里谁是父进程；shim 具体做了什么，得看运行时版本和生命周期的证据。

证据说明：同次实录的目标进程 status，保留 UID/GID 与两层 PID 关系。

</details>

<details>
<summary>补充说明</summary>

名称和 PID 已替换成伪名。

</details>

<a id="步骤-4只改变-uts-做单变量对照"></a>

## 步骤 4：只换 UTS，别的都不动

单独改一次主机名，看 UTS 管到哪儿为止。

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

子空间里显示 atlas-uts，外面的 hostname 没变，PID 和 Mount 也没变。UTS 不管 IP、路由和 DNS 记录，主机名换了，网络不一定也隔离了。

证据说明：2026-12-14 的 UTS 单变量对照，仅回放这次主机名变化。

</details>

<details>
<summary>补充说明</summary>

这条命令只做历史回放，文末练习换成了不写主机名的探针。要另外复现，先准备可以丢的环境，权限被拒就停，别给正在用的主机加能力。

</details>

<a id="步骤-5读取映射和资源路径"></a>

## 步骤 5：同样是 UID 0，再看映射和资源路径

同样显示 UID 0，外层身份和资源限额可能完全不同。句柄看完，接着看映射和资源路径。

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

映射 0 100000 65536 的意思是，空间里的 UID 0 对应外层的 100000。空间里的 root 到了外面就是个非 0 的 UID。可其他 Namespace、挂载和权限边界设得对不对，还得各看各的。

资源路径也要结合挂载看。v1 是多棵树，v2 是一棵统一的树，别凭这一行的长短下判断。开了 cgroup Namespace，路径看起来还会变短。

证据说明：教学示例，用于说明 UID 映射与 v1/v2 路径格式。

</details>

<details>
<summary>补充说明</summary>

0 100000 65536 是没实测过的示例。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="句柄对应对象打开句柄也是引用"></a>

### 句柄留住的是对象，不一定还有进程

/proc/PID/ns 下的链接指向 nsfs 里的 Namespace 对象。想知道两个进程是否共享，就解引用同类型的链接，比设备号和 inode。采样时要保证任务没退出、PID 也没被复用，不然两次读的可能早就不是同一个任务了。

内核里没有一个把所有类型都装进去的「容器」字段。nsproxy 收着一部分 Namespace 引用，User Namespace 挂在凭据相关的结构上，PID 归属还牵扯到独立的编号对象。读某一种句柄，只回答这一种对象相不相同。

打开 Namespace 的文件描述符，或者留着对应的 bind mount，都会让对象活得更久。对象还在，不代表里面还有活进程，网络空间里的任务都退了，空间还可能被一个句柄攥着。诊断时先弄清进程和句柄归谁，再分清哪些是活着的负载、哪些是残留引用。来路不明的持久句柄，别直接删。

<a id="八种边界各自回答一个问题"></a>

### 视图、凭据、资源限额，分三次问

PID 隔离进程编号，UTS 隔离主机名和 NIS 域名。IPC 管 System V IPC 和 POSIX 消息队列的视图，Mount 管挂载列表，Network 管接口、协议栈和端口。User 管 UID/GID 映射和能力的作用范围，Cgroup 改的是层级根的视图，Time 只虚拟化一部分时钟偏移，别以为每个容器都能随意拥有一块独立的墙钟。

这些视图本身都不设 CPU、内存或任务数的上限。旧容器和宿主共用 user、cgroup 句柄，照样可能被放进独立的资源组。反过来，UTS 已经独立的进程，也照样能把共享的 CPU 吃光。

到了排障现场，分三次问：这个进程和谁共享哪个对象，用什么凭据去访问，又被哪个祖先资源组管着。每个问题都要自己的证据。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 普通进程 | UID 是在哪个空间读的 |
| Namespace 句柄 | 句柄是不是同一类型 |
| 容器进程 | 采到的是哪个实际任务 |
| UID 映射 | UID 映射到外层是多少 |
| 资源层级 | 资源控制路径是哪一条 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

同一个 Pod 的两个容器，net 句柄相同、pid 句柄不同。可能是配置本来就要求各自独立的 PID 空间，也可能是采样对错了任务。先拿哪组证据来分？

1. 容器的 hosts 内容和监听端口
2. 容器的数字身份和网络统计
3. Pod 的进程共享配置和容器到任务的映射

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

先看 shareProcessNamespace 这类配置，弄清期望是什么，再用运行时的映射找到容器现在对应的宿主 PID、启动时间和句柄，配置结果和采样错误就分开了。

hosts 和监听端口确实跟 net 句柄有关，所以容易被拿来查，可它们证明不了采到的 PID 属于当前容器。UID/GID 和流量统计也认不出 PID Namespace。如果任务对上了，配置和句柄还是矛盾，再去追运行时是怎么创建的。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

两个进程都显示 UID 0，外面看也是同一个身份吗？

以 Linux 初始 User Namespace 为外层基准，在目标所在的空间里读 UID。同类型句柄已经比过，UID 映射和能力集还没给出。

| 组别 | User Namespace | 空间内有效 UID | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 共享初始空间 | 0 | 初始空间里的 UID 0 | 共用初始 User Namespace，0 走的是同一套映射。可两边的能力集、挂载和资源限制是不是一样，这个读数看不出来。 | 读目标的有效 UID、user 句柄和能力集，再看各自归哪个资源组。 |
| B | 共享初始空间 | 999 | 初始空间里的 UID 999 | 共用映射不等于共用凭据。一个任务是 999，另一个照样可以是别的 UID。资源限额也看不出来。 | 比两个进程的有效 UID 和 user 句柄，资源控制路径另外读。 |
| C | 独立子空间 | 0 | 子空间里的 UID 0，要查外层映射 | 子空间的 0 要经过 UID 映射，不能直接当成外层的 0。能力也只在所属空间里算数。 | 顺着目标的 UID 映射一路查到初始空间，再弄清目标资源归哪个 User 空间管。 |
| D | 独立子空间 | 999 | 子空间里的 UID 999，要查外层映射 | 这个 999 是子空间里的编号，外层是多少看映射。它和共享空间里同样是 999 的任务，外层未必是同一个人。 | 读目标的映射和从外层看到的凭据，并保证采的是同一个还活着的任务。 |

</details>

## 独立复现与预检

在普通 Linux 终端运行，需要 procfs 和 Python 3。探针只建一个自己的短命子进程。没有 procfs 或读不了，就停。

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

预期与验证：普通 fork/exec 出来的子进程一般继承父进程的 Namespace，看打印出来的相等关系就知道。这个练习只看继承，没建容器；课里的容器句柄对照用的是另一套配置。


## 清理

finally 会终止本次子进程并 wait，没建挂载，也没写文件。权限不够就把错误留着，别转去查别人的进程。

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

- [自己是 PID 1，ps 却列出了一屏宿主进程](pid-proc.md)
- [drop ALL 写进去了，线程身上真的没能力了吗？](capabilities.md)
- [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)

下一篇：[自己是 PID 1，ps 却列出了一屏宿主进程](pid-proc.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
