<a id="换了根目录内核也会变吗"></a>

# 换了根目录，程序靠什么运行？

在私有挂载空间准备可信 rootfs，分别读取用户态、内核与路径信息。把加载时的依赖和切根后仍持有的引用分开核对。

## 本课问题

文件明明在新根里，为什么 execve 仍可能返回 ENOENT？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/root-switch) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1分开读取用户态与内核身份"></a>

## 步骤 1：同一终端里，分别问文件和内核

看到发行版变了，先确认 os-release 与 uname 各自读取什么，避免把用户态标签当成内核版本。

### 先预测

新根中的静态程序能启动。另一个动态 ELF 文件也存在且可执行，但 execve 返回 ENOENT。已知它的 PT\_INTERP 路径在新根中不存在，最先失败的是哪一环？

1. 应用发起了内核尚未实现的系统调用
2. 内核打开 ELF 解释器的路径失败
3. 动态加载器启动后找不到共享库

### 操作

```bash
head -n 4 /etc/os-release
uname -r
```

<details>
<summary>看输出与解释</summary>

```text
旧实验新根中：
NAME="Ubuntu"
VERSION="18.04.5 LTS (Bionic Beaver)"
ID=ubuntu
ID_LIKE=debian
内核：4.9.99-31.el7.x86_64
```

os-release 是新 rootfs 里的文件，写着 Ubuntu 18.04.5 LTS。uname 询问实际运行的内核，仍返回 4.9.99-31.el7.x86\_64。两条结果来自同一次旧切根实验，回答的是不同问题。

这个历史组合不表示当前推荐版本。用户态文件存在，也不能证明程序依赖的全部 syscall 都可用。

答案：第 2 项。

内核启动动态 ELF 时要先打开 PT\_INTERP 指定的解释器。这个路径在新根中不存在，足以解释 execve 的 ENOENT，应用还没开始执行自身 syscall。共享库缺失是加载器启动后才可能遇到的问题，而这里加载器尚未打开。静态程序不依赖同一动态解释器路径，因而可以正常启动。

证据说明：2026-12-14，同一 Linux 4.9 切根实验中的用户态文件与内核版本。

</details>

<a id="步骤-2先辨认-new_root-是否独立挂载"></a>

## 步骤 2：检查新根是不是挂载点

读 pivot\_root 之前，先核对新根、旧根存放位置与挂载关系，不能直接对宿主根试命令。

### 操作

```bash
# 历史私有 mount namespace 内的切根准备，仅回放
mount --bind "$ROOTFS" "$ROOTFS"
cd "$ROOTFS"
# ROOTFS 内已准备 put_old 目录
```

<details>
<summary>看输出与解释</summary>

```text
历史 ROOTFS 是导出的可信 Ubuntu 用户态
new_root 通过 bind 成为挂载点
外层 Mount Namespace 保持原状
```

旧实验用可信 Ubuntu 用户态准备 ROOTFS，再通过 bind 让 new\_root 成为挂载点，外层 Mount Namespace 保持原状。这只是历史准备顺序，当前实验包不要求导出镜像，而是用可信静态程序构成极小 rootfs。

new\_root、put\_old 的目录关系、挂载关系、传播属性和权限都须满足 pivot\_root 约束，不能靠提高全量权限试错。

证据说明：同次实验在私有 mount namespace 内准备 new\_root，仅回放。

</details>

<a id="步骤-3读切根和旧根解除的动作关系"></a>

## 步骤 3：根切过去后，旧引用是否还在

根目录和挂载树发生变化后，还需区分旧根入口已解除，与旧对象引用全部关闭。

### 操作

```bash
# 历史私有子空间片段，不作为宿主终端可执行教程
pivot_root . .old_root
# 进入新根后重挂 procfs，解除旧根挂载，再检查视图
```

<details>
<summary>看输出与解释</summary>

```text
历史结果：my_pid=1
/proc 数字条目节选：/proc/1
新用户态与旧内核同时可见
```

pivot\_root 将当前空间的旧根移到 put\_old，再让新挂载成为根。这里的新根内重新挂载了 procfs、解除旧根入口，读到 my\_pid=1，并看到新用户态与原内核同时存在。

解除入口不会自动关闭继承的文件描述符，也不会裁剪能力或 syscall。要确认旧根引用是否清空，还需分别查 root、cwd、fd 与挂载关系。

证据说明：同次实验的切根与 procfs 视图，未检查全部继承 FD。

</details>

<a id="步骤-4对照最小可信-rootfs-的新实测"></a>

## 步骤 4：启动最小可信 rootfs

再看独立 runc 的最小样本，确认运行 rootfs 是否一定需要完整发行版。

### 操作

```bash
# 公开固定包建立独立 bundle，程序仅打印自身字段
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" start "$ID"
```

<details>
<summary>看输出与解释</summary>

```text
runc=1.3.3
rootReadonly=true
hostKernelShared=true
init pid=1 ppid=0
程序 3 秒后自行退出，state=stopped
```

rootfs 只放可信静态 lab-init，runc 1.3.3 完成 create、start。输出中 init 为 pid=1、ppid=0，3 秒后自行退出，state=stopped，另读到只读根与共享内核两个判据。

这次采样记录了 OCI 创建与执行，没有采集直接执行 pivot\_root syscall 的 trace。运行对象是可信固定程序，不可信负载还需要独立检查其安全边界。

证据说明：2026-12-15，runc 1.3.3 最小可信 rootfs 的创建、程序输出与状态采样。

</details>

<a id="步骤-5检查根cwd-与打开引用"></a>

## 步骤 5：把 root、cwd 和 fd 一起核对

路径看起来已经切到新根，仍要查当前目录和打开引用，才能解释文件究竟从哪里访问。

### 操作

```bash
# 仅读取本进程与自己创建的实验进程
readlink /proc/self/root
readlink /proc/self/cwd
cat /proc/self/mountinfo
# 对目标 P 可在有权读取时使用 /proc/$P/root、cwd、fd
```

<details>
<summary>看输出与解释</summary>

```text
教学检查清单：根路径、当前工作目录、挂载列表、继承 FD、运行身份
它们并非同一个字段
```

检查清单里的根路径、cwd、mountinfo、继承 FD 和运行身份各有用途，并不是同一个字段。路径入口消失后，打开引用仍可能留住对象。lazy detach 只改变挂载的可达关系，不能当作完整隔离证明。

定位文件来源时，关联 root/cwd/FD 与 mountinfo。不操作归属不明的描述符，也不尝试访问边界外数据。

证据说明：教学只读清单，分别核对路径入口、打开引用与挂载关系。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="pivot_root-的条件与实现入口"></a>

### pivot\_root 与 chroot 改变的对象不同

pivot\_root(2) 改变调用者 Mount Namespace 的根挂载。new\_root 必须满足挂载关系，put\_old 必须在新根内，shared 传播关系也受到限制。chroot 主要改变进程路径解析的根，两者的挂载树操作不同，也都不会自动完成权限与系统调用限制。

要看运行时怎样准备，可以读 runc v1.3.3 的 prepareRootfs()：切根前如何准备根挂载与容器所需挂载，又在哪里按配置选择后续根处理路径？no-pivot、已有 Namespace 和运行模式都会影响路径。

函数名可以帮助定位源码，却不能证明所有运行配置都执行同一套 pivot\_root 序列。

<a id="根文件系统只决定一部分运行环境"></a>

### 新根提供依赖，系统调用仍由实际内核实现

程序在新根内查找可执行文件、动态链接器、共享库与配置。静态程序可以在极小 rootfs 里运行，动态程序则还需匹配的加载器和库。二进制文件明明存在，却因缺少动态加载器而无法执行，就是要区分的一类反例。

系统调用 ABI 由实际运行内核提供，容器发行版的标签不能替代内核能力检查。一个用户态程序能启动，也还没有覆盖它以后会调用的全部接口。

切根之后仍需处理 cwd、继承 FD、设备、挂载传播、UID/能力、no\_new\_privs、Seccomp 与 LSM 等边界。缺少这些检查，一次成功切根不能写成安全隔离验收。本课只涉及正常执行和只读审计，用于定位依赖与引用关系。

2026-12-15 的 runc 完整测量中，lab-init 还自行打印了 exitCode=0。这是应用的标准输出，与独立 wait 取得的内核退出状态不同。该测量没有另外采集 wait 退出码，所以应将应用自报、运行时 state=stopped 与原始退出状态分别记录。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 原根挂载 | 根挂载来自哪个对象 |
| 新 rootfs | 解释器和库在哪里 |
| 根目录切换 | 路径依据哪个根解析 |
| 旧根引用 | 是否仍有旧的打开引用 |
| 共享内核 | syscall 由哪套内核实现 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

普通共享内核的 OCI 环境里，动态程序已经正常启动。同架构的独立静态探针调用某 syscall 却返回 ENOSYS，且进程 Seccomp=0。下一步先核对什么？

1. 该架构的 syscall 编号、内核实现与配置
2. 动态程序 PT\_INTERP 与共享库的查找路径
3. 新 rootfs 的发行版标签与镜像构建日期

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

ENOSYS 应沿实际系统调用入口核对编号、架构和内核支持条件。Seccomp=0 排除了该进程已启用 Seccomp 过滤的分支。动态程序已经启动，报错又来自独立静态探针，解释器和共享库不是这次调用的直接解释。发行版标签及构建日期描述用户态资产，不能证明实际内核实现了该调用，仍要读 uname 与内核配置。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

程序没启动，还是启动后调用失败？

模型采用共享内核的动态 ELF。文件、权限与参数正常，解释器存在时库也匹配。程序启动后会调用指定 syscall，Seccomp 关闭，其他限制不参与。

| 组别 | 解释器路径 | 所需系统调用 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 存在且可加载 | 内核已实现 | exec 成功，指定 syscall 也可用 | 新根中的解释器可以加载，实际内核也实现了所需调用。若要继续验证应用，应检查业务所需调用和输出是否符合预期。 | 分别检查新根解释器、原始 exec 结果与指定 syscall 返回值。 |
| B | 存在且可加载 | 内核未实现 | exec 成功，后续调用返回 ENOSYS | 解释器已经启动，但它不会改变共享内核。程序进入用户态后，才在未实现的指定 syscall 上失败。 | 区分 exec 与后续调用的时刻，核对架构编号、实际内核和配置。 |
| C | 缺失 | 内核已实现 | exec 直接返回 ENOENT | 解释器路径缺失，动态 ELF 停在启动阶段。程序尚未执行，不能用这次结果判断指定 syscall 是否可用。 | 对照 ELF 声明的解释器路径在新根中是否存在，并核对原始 exec 错误。 |
| D | 缺失 | 内核未实现 | 先返回 ENOENT，尚未走到 syscall | 解释器缺失先挡住了启动。内核没有实现所需 syscall，虽然也是一个问题，却还没有机会表现为后续调用错误。 | 先定位加载阶段，再用已有独立证据核对内核支持，分别保留两个失败点。 |

</details>

## 独立复现与预检

普通 Linux 与 Python 3 即可运行第一组只读自身环境的命令。在项目根目录可回放 runc 公开测量，不手动执行 pivot\_root，也不导出存量镜像。真实最小 rootfs 复现须按 Linux 包完成独立身份、编译与预算前置。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
head -n 4 /etc/os-release
uname -r
readlink /proc/self/root
readlink /proc/self/cwd
python3 - <<'PY'
import json
from pathlib import Path
x=json.loads(Path("labs/linux/measurements.json").read_text())["topics"]["runc"]["observations"]
print("states",x["states"]); print("rootReadonly",x["rootReadonly"]); print("hostKernelShared",x["hostKernelShared"])
print("deleted",x["stateAfterDeleteRc"],x["ownRuntimeListAfterDelete"])
PY
```

预期与验证：自身命令分别返回用户态文件、内核版本和路径视图。回放包含 created/running/stopped、只读根与共享内核，delete 后独立 list 为空。这些回放结果不代表当前终端已经切根。


## 清理

只读练习没有对象待清理。真实包等待可信程序自行退出，删除本次 runc 对象，再确认独立 state root 为空。根挂载或对象归属不明时停止，不到宿主根目录补执行切根命令。

## 关联实测

- [改了 merged，lower 里还剩什么](observation-linux-overlay-copy.md)：本内核把 whiteout 表示为 0:0 字符设备，本次没有核验其他表示。元数据 copy-up、大文件性能与镜像导出也未测试。
- [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)：只运行随附的可信静态程序。实验未配置 seccomp 或 user namespace，也未验收不可信负载的安全边界。exitCode=0 来自程序打印，未另采集 wait 退出码。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

笔记实测：用户态/内核读数与手工切根取自 2026-12-14 实录，实验期为 2026-12-11 至 2026-12-14，版本见实测环境，未在 2026-12-15 重采。数值保留，进程、路径与 Namespace 标识采用中性名称或相等关系。

2026-12-15 的独立 runc 最小 rootfs 对照使用：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。宿主 PID 与 Namespace inode 以相等关系公开，变量由 linux-lab.py 创建。它只运行可信 lab-init，没有另采 pivot\_root trace，也没有独立采集 wait 退出码。

内容修订：1。

事实日期：2026-12-14

适用环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1

- [pivot\_root 的条件和行为](<https://man7.org/linux/man-pages/man2/pivot_root.2.html>)
- [chroot 的语义和限制](<https://man7.org/linux/man-pages/man2/chroot.2.html>)
- [runc v1.3.3 prepareRootfs](<https://github.com/opencontainers/runc/blob/v1.3.3/libcontainer/rootfs_linux.go#L103>)
- [OCI Runtime Spec v1.2.1 配置](<https://github.com/opencontainers/runtime-spec/blob/v1.2.1/config.md>)

</details>

## 关联课程与演练

- [从 merged 改文件，upper 里留下了什么](overlay-copy.md)
- [挂载隔离之后，还要查传播方向](mount-propagation.md)
- [能力集和 Seccomp，分别怎样核对？](capabilities.md)

上一篇：[从 merged 改文件，upper 里留下了什么](overlay-copy.md) · 下一篇：[能力集和 Seccomp，分别怎样核对？](capabilities.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
