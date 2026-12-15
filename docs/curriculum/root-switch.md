# 换了根目录，内核也会变吗？

对照用户态版本、内核、根挂载和运行时创建路径，解释 rootfs 的作用与残留引用边界。

从进程到文件系统 · 第 10 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/root-switch) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 原根挂载 | 根挂载来自哪里 |
| 新 rootfs | 解释器与库从哪找 |
| 根目录切换 | 路径在哪个根解析 |
| 旧根引用 | 是否保留旧的打开引用 |
| 共享内核 | 调用由哪套内核实现 |

## 本课问题

RHEL 宿主上出现 Ubuntu 的 os-release，是否已经启动另一套内核？

## 步骤 1：分开读取用户态与内核身份

先定义每条命令实际询问的对象。

### 先预测

同一新根中静态程序能启动。动态 ELF 文件存在且可执行，但 execve 返回 ENOENT；其 PT\_INTERP 指定的解释器路径在新根中不存在。最先失败的是哪一环？

1. 应用的系统调用尚未实现
2. 内核打开 ELF 解释器失败
3. 动态加载器找不到共享库

### 操作

```bash
head -n 4 /etc/os-release
uname -r
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
旧实验新根中：
NAME="Ubuntu"
VERSION="18.04.5 LTS (Bionic Beaver)"
ID=ubuntu
ID_LIKE=debian
内核：4.9.99-31.el7.x86_64
```

os-release 是 rootfs 里的文件，uname 询问运行内核。两者来自同一个旧切根样本，但回答不同问题。这个历史组合不是当前推荐版本，用户态存在也不能证明所有依赖 syscall 都可用。

答案：第 2 项。

内核执行动态 ELF 时要先打开 PT\_INTERP 指定的解释器；路径缺失足以解释这次 execve 的 ENOENT，应用尚未开始执行自身 syscall。共享库缺失是加载器启动后可能遇到的问题，但这里解释器还未打开。静态程序能启动与该区别相容，因为它不依赖同一动态解释器路径。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 2：先辨认 new\_root 是否独立挂载

解释 pivot\_root 的前置条件，避免直接操作宿主根。

### 操作

```bash
# 历史私有 mount namespace 内的切根准备，仅回放
mount --bind "$ROOTFS" "$ROOTFS"
cd "$ROOTFS"
# ROOTFS 内已准备 put_old 目录
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
历史 ROOTFS 是导出的可信 Ubuntu 用户态
new_root 通过 bind 成为挂载点
外层 Mount Namespace 保持原状
```

这是旧实验中的准备顺序，实际复现不要求导出镜像；当前实验包使用可信静态程序组成极小 rootfs。new\_root、put\_old 的目录关系、挂载关系、传播属性和权限都必须满足 pivot\_root 的约束，不能靠提高全量权限试错。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 3：读切根和旧根解除的动作关系

区分根目录指针变化与挂载树变化。

### 操作

```bash
# 历史私有子空间片段，不作为宿主终端可执行教程
pivot_root . .old_root
# 进入新根后重挂 procfs，解除旧根挂载，再检查视图
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
历史结果：my_pid=1
/proc 数字条目节选：/proc/1
新用户态与旧内核同时可见
```

pivot\_root 把当前空间的旧根移到 put\_old，再把新挂载成为根。解除旧根入口不等于关闭全部已继承文件描述符，也不等于自动裁剪能力或 syscall。仅有 os-release 与短进程列表，不能证明所有旧根引用都已清除。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 4：对照最小可信 rootfs 的新实测

用不含完整发行版的程序证明 rootfs 不等于整套 OS。

### 操作

```bash
# 公开固定包建立独立 bundle，程序仅打印自身字段
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" start "$ID"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
runc=1.3.3
rootReadonly=true
hostKernelShared=true
init pid=1 ppid=0
程序 3 秒后自行退出，state=stopped
```

rootfs 只放可信静态 lab-init，仍可运行。这是 OCI 创建和执行的实测，不是本轮直接执行 pivot\_root syscall 的 trace；rootReadonly 与共享内核来自公开测量字段，不能据此声明不可信负载安全。应用打印 exitCode=0 也不等于另采 wait 退出状态。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 步骤 5：检查根、cwd 与打开引用

把根挂载失误转换成可排查的对象。

### 操作

```bash
# 仅读取本进程与自己创建的实验进程
readlink /proc/self/root
readlink /proc/self/cwd
cat /proc/self/mountinfo
# 对目标 P 可在有权读取时使用 /proc/$P/root、cwd、fd
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学检查清单：根路径、当前工作目录、挂载列表、继承 FD、运行身份
它们并非同一个字段
```

路径入口消失后，打开引用仍可能维持对象；lazy detach 只改变挂载可达关系，不应被写成完整隔离证明。排查文件来自哪里，要关联 root/cwd/FD 与 mountinfo；不操作未知描述符或试图访问边界外数据。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 原理深读

### pivot\_root 的条件与实现入口

pivot\_root(2) 改变调用者 Mount Namespace 的根挂载；new\_root 必须具备合适的挂载关系，put\_old 必须位于新根内，并限制 shared 传播关系。chroot 主要改变进程路径解析的根，二者不提供相同的挂载树操作，也都不自动完成权限与系统调用限制。

runc v1.3.3 prepareRootfs() 是版本化阅读入口。阅读题：它如何在切根前准备根挂载和容器所需挂载，何处根据配置选择后续根处理路径？no-pivot、已有 Namespace 和运行模式会影响路径；不能从函数名断言每一种运行配置都执行完全相同的 pivot\_root 序列。

### 根文件系统只决定一部分运行环境

程序通过新根寻找可执行文件、动态链接器、库和配置；静态程序可在极小 rootfs 中运行，动态程序还需要匹配的加载器与库。内核 syscall ABI 由实际运行内核提供，容器发行版版本不替代内核能力检查。反例是二进制文件确实存在却因缺动态加载器而报无法执行。

切根后还要处理 cwd、继承 FD、设备、挂载传播、UID/能力、no\_new\_privs、Seccomp 与 LSM 等边界。没有这组检查，不能把一次成功切根写成安全隔离验收。本课仅做正常执行与只读审计，排障目标是定位依赖和引用关系。

## 迁移练习

普通共享内核的 OCI 环境中，动态程序已正常启动；同架构的静态探针调用某 syscall 返回 ENOSYS，进程 Seccomp=0。下一步优先核对什么？

1. 该架构的 syscall 编号、内核实现与配置
2. 动态程序 PT\_INTERP 和共享库的查找路径
3. 新 rootfs 的发行版标签与镜像构建日期

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

ENOSYS 应沿实际系统调用入口查编号、架构和内核支持条件；Seccomp=0 排除了该进程已启用 Seccomp 过滤这一分支。动态程序已经启动，且报错来自独立静态探针，动态加载器与共享库不是这次调用的直接解释。发行版标签和构建日期描述用户态资产，不能证明实际内核实现了该调用；仍需查 uname 与内核配置。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

启动失败是在找解释器，还是在调用内核？

共享内核的动态 ELF。文件、权限与参数正常，解释器存在时库匹配。启动后调用指定 syscall，Seccomp 关闭，其他限制不参与。

| 组别 | 解释器路径 | 所需系统调用 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 存在且可加载 | 内核已实现 | exec 成功，指定调用可用 | 新根内的解释器能启动，实际内核也提供所需调用。只说明这两个环节通过，不代表全部业务完成。 | 核对新根中的解释器、原始 exec 结果与指定调用返回值。 |
| B | 存在且可加载 | 内核未实现 | exec 成功，调用返回 ENOSYS | 解释器加载成功不改变共享内核。程序进入用户态后，指定调用因内核未实现而失败。 | 区分 exec 与后续调用的时刻，核对架构编号、实际内核与配置。 |
| C | 缺失 | 内核已实现 | exec 返回 ENOENT | 缺失解释器足以使动态 ELF 启动失败。程序尚未执行，因此不能由这次结果评估指定 syscall。 | 核对 ELF 声明的解释器在新根中的路径及原始 exec 错误。 |
| D | 缺失 | 内核未实现 | 仍为 ENOENT，内核差异被遮住 | 解释器缺失使程序停在启动阶段。另一个条件虽然也不满足，却还没有机会表现为后续调用错误。 | 先定位加载阶段，并用已有独立证据核对内核支持，避免混淆两个失败点。 |

</details>

## 独立复现与预检

普通 Linux、Python 3，第一组命令只读自身环境。项目根目录可回放 runc 公共测量；不手动执行 pivot\_root 或导出存量镜像。真实最小 rootfs 复现按 Linux 包的独立身份、编译和预算前置完成。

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

预期与验证：自身命令分别返回用户态、内核和路径视图；回放为 created/running/stopped、只读根和共享内核，delete 后独立 list 为空。不能把回放写成当前终端已切根。

## 清理

只读练习无对象清理。真实包等待可信程序自行退出，删除本次 runc 对象并核对独立 state root 为空；根挂载或对象归属不明时停止，不到宿主根目录补执行切根命令。

## 关联实测

- [OverlayFS 层序、复制写与删除](observation-linux-overlay-copy.md)：本内核的 whiteout 为 0:0 字符设备；未测其他表示、元数据 copy-up、大文件性能或镜像导出。
- [独立 OCI bundle 的 runc 生命周期](observation-linux-runc-life.md)：仅运行随附可信静态程序；未配置 seccomp 或 user namespace，未验收不可信负载的安全边界。程序打印 exitCode=0，未另采集 wait 退出码。

## 来源

笔记实测：用户态/内核和手工切根来自 2026-12-14 原笔记；2026-12-15 独立 runc 的最小 rootfs 是新实测对照，未另采 pivot\_root trace。

事实日期：2026-12-14

适用环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1

- [pivot\_root 的条件和行为](<https://man7.org/linux/man-pages/man2/pivot_root.2.html>)
- [chroot 的语义和限制](<https://man7.org/linux/man-pages/man2/chroot.2.html>)
- [runc v1.3.3 prepareRootfs](<https://github.com/opencontainers/runc/blob/v1.3.3/libcontainer/rootfs_linux.go#L103>)
- [OCI Runtime Spec v1.2.1 配置](<https://github.com/opencontainers/runtime-spec/blob/v1.2.1/config.md>)

## 关联课程与演练

- [overlay-copy](overlay-copy.md)
- [mount-propagation](mount-propagation.md)
- [capabilities](capabilities.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
