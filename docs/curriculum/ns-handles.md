# 两个进程究竟共享什么？

从 Namespace 句柄、NSpid、PPid 与 UID 数值开始，分清视图、身份、资源限额和对象生命周期。

从进程到文件系统 · 第 1 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/ns-handles) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 普通进程 | 在哪个空间采样 |
| Namespace 句柄 | 比较哪类句柄 |
| 容器进程 | 对应哪个实际任务 |
| UID 映射 | 映射到哪个外层身份 |
| 资源层级 | 使用哪条资源路径 |

## 本课问题

容器进程与宿主机的 user 和 cgroup 句柄相同，还算隔离吗？

## 步骤 1：枚举自身句柄

先确定系统实际暴露的类型，不预设固定数目。

### 操作

```bash
uname -r
ls -l /proc/$$/ns/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
历史 4.9 样本：cgroup、ipc、mnt、net、pid、user、uts 共 7 类
各链接形如 pid:[<namespace-inode>]
```

原笔记 7 类句柄已去掉 inode 和文件时间。新系统可能另有 time、time\_for\_children、pid\_for\_children 等入口；句柄文件数不等于 Namespace 类型数。Time Namespace 自 Linux 5.6 引入，配置和权限仍需检查。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 2：按类型比较两个进程

用相等关系替代「容器全都不同」的猜测。

### 先预测

同一主机同时采样，A、B 的 user 句柄相同；只读到 A 的 Uid 四个值均为 999。哪项已得到证据支持？

1. UID 映射相同
2. 有效 UID 相同
3. 资源组与内存上限相同

### 操作

```bash
# P 为自己创建且有权读取的实验进程 PID
for n in cgroup ipc mnt net pid user uts; do readlink "/proc/$$/ns/$n"; readlink "/proc/$P/ns/$n"; done
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
历史对照（伪名化）
ipc/mnt/net/pid/uts: different
user/cgroup: same
```

比较必须在同一主机、同一类型和有效进程上进行；拒绝访问不能记成不同。五种视图隔离不要求其余两种都隔离。cgroup Namespace 改变路径呈现，资源控制仍由实际层级和控制器决定。

答案：第 1 项。

同一类型的 user 句柄判等支持共享 User Namespace，因此共享其 UID 映射。有效 UID 属于各进程凭据，仍需读取 B 的 status；同一 User Namespace 内可以运行不同 UID。资源组归属和内存上限需要分别读取 cgroup 路径与控制文件，不能从 user 句柄推出。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 3：对照身份与父进程

把容器内 PID 1 与外层任务连到同一个对象。

### 操作

```bash
grep -E '^(Name|Uid|Gid|Pid|PPid|NSpid):' "/proc/$P/status"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Name: lab-worker
Pid: <outer-pid>
PPid: <shim-pid>
Uid: 999 999 999 999
Gid: 999 999 999 999
NSpid: <outer-pid> 1
```

名称和 PID 已替换；保留 UID 与两级编号的关系。宿主用户名来自宿主自己的账号表，不能证明容器使用同名账号。父进程是 shim 仅支持这个样本的进程关系；确认 shim 职责需要运行时版本和生命周期证据。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 4：只改变 UTS 做单变量对照

检查改主机名是否同时改变 PID、Mount 或 Network。

### 操作

```bash
# 历史回放；实际练习使用 lab 中的无主机名写入探针
unshare --uts /bin/bash -c 'hostname atlas-uts; hostname; readlink /proc/$$/ns/uts'
hostname
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
inside=atlas-uts
outside=<unchanged-hostname>
UTS changed；PID/Mount unchanged
```

旧笔记只修改 UTS，外层主机名不变。UTS 不管理 IP、路由或 DNS 记录；更改 hostname 不能验证网络隔离。复现前需要可丢弃环境，权限拒绝时直接停止，不向现用主机增加能力。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 5：读取映射和资源路径

为同一句「容器 root」补齐映射和限额两个维度。

### 操作

```bash
cat /proc/self/uid_map
cat /proc/self/gid_map
cat /proc/self/cgroup
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学示例：UID 映射可为 0 100000 65536
v1 行形如 2:cpu,cpuacct:/atlas-demo
v2 行形如 0::/atlas-demo
```

映射示例未实测。UID 0 可以映射到外层非 0 UID，但这不能证明所有 Namespace、挂载或权限边界都合适。v1 多树与 v2 统一树按实际挂载识别，资源路径短也可能是 cgroup Namespace 虚拟化后的结果。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 原理深读

### 句柄对应对象，打开句柄也是引用

/proc/PID/ns 下的链接指向 nsfs Namespace 对象。对同类型链接解引用后的设备号和 inode 进行比较，可确认是否为同一对象；实际诊断还需处理 PID 重用和采样期间退出。内核 nsproxy 聚合部分 Namespace 引用，User Namespace 由凭据相关结构关联，PID 归属另有编号对象，不能把所有类型都想成一个统一容器字段。

打开 Namespace 文件描述符或保留相应 bind mount 可以延长对象生命周期；对象仍存在不等于里面仍有活进程。反例是已经退出的网络空间仍被句柄持有。日常诊断先查进程和句柄归属，再决定是活动工作负载还是残留引用，不删除来源不明的持久句柄。

### 八种边界各自回答一个问题

PID 隔离编号；UTS 隔离主机名与 NIS 域名；IPC 隔离 System V IPC 与 POSIX 消息队列；Mount 隔离挂载列表；Network 隔离接口、协议栈和端口；User 管理 UID/GID 映射及能力作用域；Cgroup 隔离层级根视图；Time 虚拟化部分时钟偏移。Time 不负责让每个容器拥有任意独立的墙钟。

这些视图并不提供 CPU、内存或任务数上限。反例是 user/cgroup 句柄相同的旧容器仍可能加入独立资源组，而 UTS 独立的进程仍能耗尽共享 CPU。转向排障时，把「共享哪一个对象」「以什么凭据访问」「被哪个祖先资源组约束」作为三组问题。

## 迁移练习

同一 Pod 的两个容器 net 句柄相同、pid 句柄不同。要区分「按配置保留独立 PID 空间」与「采样时对应错了任务」，先取哪组证据？

1. 容器内 hosts 与监听端口
2. 容器的数字身份与网络统计
3. Pod 进程共享配置与容器到任务的映射

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

shareProcessNamespace 等配置给出期望关系，运行时容器到当前宿主 PID 的映射、启动时间和句柄给出实际关系，二者合起来能检验这两个候选。hosts 和监听端口有助于解释网络使用方式，却不能确认采样 PID 是否对应当前容器；UID/GID 与流量统计同样不标识 PID Namespace。若任务映射正确而配置与句柄矛盾，再查运行时创建过程。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样显示 UID 0，能推断相同的外层身份吗？

Linux，以初始 User Namespace 为外层基准。UID 在目标所属空间中读取。句柄已按同类型判等，未提供映射及能力集。

| 组别 | User Namespace | 空间内有效 UID | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 共享初始空间 | 0 | 初始空间中的 UID 0 | 共享初始 User Namespace，数值 0 使用同一映射。它没有同时证明能力集、挂载和资源限制相同。 | 读目标有效 UID、user 句柄与能力集，再分别核对资源组归属。 |
| B | 共享初始空间 | 999 | 初始空间中的 UID 999 | 共享映射不要求两个任务使用相同凭据。999 仍可与其他进程的 UID 不同，也不能据此推导资源限额。 | 对照两进程有效 UID 与 user 句柄，另读各自资源控制路径。 |
| C | 独立子空间 | 0 | 子空间 UID 0，外层身份待查 | 子空间中的 0 需经 UID 映射转换，不能仅凭该数字认定外层也为 0。能力还具有空间作用域。 | 沿目标 UID 映射核对到初始空间，并查看目标资源由哪个 User 空间管理。 |
| D | 独立子空间 | 999 | 子空间 UID 999，外层身份待查 | 999 也是子空间编号。外层数值仍取决于映射。与共享空间中同为 999 的任务，未必对应同一外层身份。 | 读取目标映射及外层观察到的凭据，核对采样是否属于同一存活任务。 |

</details>

## 独立复现与预检

普通 Linux 终端、procfs、Python 3；只创建自己的一次短子进程。读取受限或 procfs 不存在时停止。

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

预期与验证：普通 fork/exec 子进程通常继承父进程的 Namespace，相等关系应能复核；这只验证继承，不创建容器。历史五异两同是另一组配置。

## 清理

子进程在 finally 中终止并 wait，未创建挂载或文件；权限不足时保留错误，不检查他人进程。

## 关联实测

- [PID 1 与 procfs 的两个视图](observation-linux-pid-proc.md)：本轮验证 PID 与 procfs 的可见视图；没有测试 PID 1 信号处理、孤儿回收或退出后的 ENOMEM。Namespace inode 与真实宿主 PID 仅保留相等关系。
- [一个进程的线程数怎样进入 pids 计数](observation-linux-pids-count.md)：本例为 cgroup v2 的普通 domain 叶组，一个进程及 3 个等待线程。pids.current 具有子树语义，本例没有更深子组。没有制造耗尽、EAGAIN 或线程竞争；数值比较来自握手阶段的组外快照。

## 来源

笔记实测：2026-12-11 至 2026-12-14 的句柄、身份和 UTS 历史观察经伪名化改编。User 映射和 v2 路径是教学示例。

事实日期：2026-12-14

适用环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1

- [Namespace 类型与 /proc 接口](<https://man7.org/linux/man-pages/man7/namespaces.7.html>)
- [User Namespace 与 UID 映射](<https://man7.org/linux/man-pages/man7/user_namespaces.7.html>)
- [Time Namespace 的时钟范围](<https://man7.org/linux/man-pages/man7/time_namespaces.7.html>)

## 关联课程与演练

- [pid-proc](pid-proc.md)
- [capabilities](capabilities.md)
- [cpu-quota](cpu-quota.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
