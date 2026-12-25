<a id="换了根目录内核也会变吗"></a>

# 文件就在新根里，execve 为什么报 ENOENT？

在私有挂载空间里准备一个可信 rootfs，分别读用户态文件、内核版本和路径视图。程序加载时依赖什么、切根之后手里还攥着什么，分两头看。

## 本课问题

换了根目录，换掉的到底是什么？程序跑起来靠的哪些东西来自新根，哪些还是原来的？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/root-switch) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1分开读取用户态与内核身份"></a>

## 步骤 1：同一个终端，问文件和问内核，答案不一样

看到发行版变了，先弄清 os-release 和 uname 各读的是什么，别把用户态的标签当成内核版本。

### 先预测

新根里的静态程序能启动。另一个动态 ELF 也在、也有执行权限，execve 却返回 ENOENT。已知它的 PT\_INTERP 路径在新根里不存在，最先断的是哪一环？

1. 应用调用了内核还没实现的系统调用
2. 内核去打开 ELF 解释器的路径失败
3. 动态加载器起来后找不到共享库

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

os-release 是新 rootfs 里的一个文件，写的是 Ubuntu 18.04.5 LTS。uname 问的是正在跑的内核，回答还是 4.9.99-31.el7.x86\_64。两条结果出自同一次切根实验，问的是两件事。

用户态换成了 Ubuntu，内核一个字没换。容器里看到的发行版，只是一堆文件。

答案：第 2 项。

内核启动动态 ELF 时，第一件事是打开 PT\_INTERP 指定的解释器。这个路径在新根里没有，execve 就直接返回 ENOENT，应用自己一行都还没跑。

「找不到共享库」是很多人的第一反应，可那要等加载器起来以后才会发生，这里加载器根本没打开。ENOENT 指的是解释器不在，不是你执行的那个文件不在，这正是它让人迷惑的地方。静态程序不走这条解释器路径，所以能正常启动。

证据说明：2026-12-14，同一 Linux 4.9 切根实验中的用户态文件与内核版本。

</details>

<details>
<summary>补充说明</summary>

这个历史组合不是推荐版本。用户态文件都在，也不代表程序要用的 syscall 内核全都有。

</details>

<a id="步骤-2先辨认-new_root-是否独立挂载"></a>

## 步骤 2：新根得先是个挂载点

读 pivot\_root 之前，先看新根、旧根放哪儿、挂载关系对不对，别直接拿宿主根去试命令。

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

旧实验拿可信的 Ubuntu 用户态准备好 ROOTFS，再 bind 一下自己，让 new\_root 变成挂载点，外层 Mount Namespace 不受影响。

pivot\_root 对 new\_root 和 put\_old 有约束，目录关系、挂载关系、传播属性和权限都得满足。别靠放开全部权限去试错。

证据说明：同次实验在私有 mount namespace 内准备 new\_root，仅回放。

</details>

<details>
<summary>补充说明</summary>

这只是历史上的准备顺序。现在的实验包不导出镜像，只用一个可信静态程序搭极小的 rootfs。

</details>

<a id="步骤-3读切根和旧根解除的动作关系"></a>

## 步骤 3：根切过去了，旧的引用还在吗

根目录和挂载树变了。但「旧根的入口拆掉了」和「旧对象的引用全都关了」是两回事，要分开看。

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

pivot\_root 把当前空间的旧根挪到 put\_old，再让新挂载当根。新根里重挂了 procfs、拆掉旧根入口以后，读到 my\_pid=1，新用户态和原来的内核同时在场。

拆掉入口不会顺手关掉继承来的文件描述符，也不会削减能力或 syscall。旧根的引用清没清干净，要分别查 root、cwd、fd 和挂载关系。

证据说明：同次实验的切根与 procfs 视图，未检查全部继承 FD。

</details>

<details>
<summary>补充说明</summary>

这次实验没有检查所有继承的 FD。

</details>

<a id="步骤-4对照最小可信-rootfs-的新实测"></a>

## 步骤 4：一个只有一个程序的 rootfs

拿一个独立 runc 的最小样本看看，程序要跑起来，是不是非得有一整套发行版。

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

rootfs 里只放了一个可信的静态 lab-init，runc 1.3.3 照样 create、start 了。init 是 pid=1、ppid=0，3 秒后自己退出，state=stopped，还顺带读到了根只读、和宿主共享内核两个判据。

静态程序什么都不用找，所以一个文件就够了。动态程序还得带上加载器和库。

证据说明：2026-12-15，runc 1.3.3 最小可信 rootfs 的创建、程序输出与状态采样。

</details>

<details>
<summary>补充说明</summary>

这次记录的是 OCI 的创建和执行，没采直接调用 pivot\_root 的 syscall trace。跑的是可信固定程序，不可信负载的安全边界要另外验。

</details>

<a id="步骤-5检查根cwd-与打开引用"></a>

## 步骤 5：root、cwd、fd 一起看

路径看着已经切到新根了，还得查当前目录和打开的引用，才说得清文件到底是从哪儿访问的。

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

根路径、cwd、mountinfo、继承的 FD、运行身份，各管各的，不是同一个字段。路径入口没了，打开的引用照样可能把对象留着。lazy detach 改的只是从这边还走不走得到那个挂载，别拿它当完整隔离的证明。

查文件从哪儿来，把 root、cwd、FD 和 mountinfo 对起来看。归属不明的描述符别去动，边界外的数据也别去试。

证据说明：教学只读清单，分别核对路径入口、打开引用与挂载关系。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="pivot_root-的条件与实现入口"></a>

### pivot\_root 和 chroot 动的不是一个东西

pivot\_root(2) 改的是调用者所在 Mount Namespace 的根挂载。new\_root 必须满足挂载关系，put\_old 必须在新根里面，shared 传播关系也有限制。chroot 主要改的是进程解析路径时从哪儿开始。两者对挂载树的操作不一样，也都不会替你限制权限和系统调用。

想看运行时是怎么准备的，可以读 runc v1.3.3 的 prepareRootfs()：切根前怎么准备根挂载和容器要用的挂载，又在哪儿按配置选后面的根处理路径？no-pivot、已有的 Namespace 和运行模式都会改变走哪条路。

函数名能帮你在源码里找到位置，但证明不了所有配置都走同一套 pivot\_root 序列。

<a id="根文件系统只决定一部分运行环境"></a>

### 依赖从新根里找，系统调用还是那个内核给

程序在新根里找可执行文件、动态链接器、共享库和配置。静态程序在极小的 rootfs 里就能跑，动态程序还得有配套的加载器和库。二进制明明在，却因为缺动态加载器跑不起来，就属于后一种。

系统调用 ABI 由正在跑的内核提供，容器里的发行版标签替代不了内核能力检查。一个程序能启动，也不等于它以后要调的接口内核全都支持。

切完根，cwd、继承的 FD、设备、挂载传播、UID 和能力、no\_new\_privs、Seccomp、LSM 这些边界还得一样样处理。少了这些检查，一次切根成功算不上安全隔离验收。本课只做正常执行和只读审计，用来定位依赖和引用关系。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 原根挂载 | 根挂载来自哪个对象 |
| 新 rootfs | 解释器和库在哪儿 |
| 根目录切换 | 路径按哪个根解析 |
| 旧根引用 | 还有没有旧的打开引用 |
| 共享内核 | syscall 由哪个内核实现 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

普通共享内核的 OCI 环境里，动态程序已经正常起来了。同架构的一个独立静态探针调某个 syscall，却返回 ENOSYS，进程 Seccomp=0。下一步先查什么？

1. 这个架构的 syscall 编号、内核实现和配置
2. 动态程序 PT\_INTERP 和共享库的查找路径
3. 新 rootfs 的发行版标签和镜像构建日期

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

ENOSYS 要顺着实际的系统调用入口去查编号、架构和内核支持条件。Seccomp=0 已经排除了过滤器这条线。

刚学完解释器，容易又往 PT\_INTERP 上想。可动态程序已经起来了，报错的又是一个独立的静态探针，解释器和共享库解释不了这次调用。发行版标签和构建日期说的是用户态资产，证明不了内核实现了这个调用，还是得读 uname 和内核配置。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

是程序没起来，还是起来以后调用失败？

模型用共享内核的动态 ELF。文件、权限和参数都正常，解释器在的时候库也匹配。程序启动后会调用指定的 syscall，Seccomp 关闭，别的限制不参与。

| 组别 | 解释器路径 | 所需系统调用 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 存在且可加载 | 内核已实现 | exec 成功，指定 syscall 也能用 | 新根里的解释器加载得了，实际内核也实现了这个调用。要继续验应用，就看业务要用的调用和输出对不对。 | 分别看新根里的解释器、原始 exec 结果和指定 syscall 的返回值。 |
| B | 存在且可加载 | 内核未实现 | exec 成功，之后的调用返回 ENOSYS | 解释器已经起来了，可它改变不了共享的内核。程序进了用户态，才在没实现的那个 syscall 上失败。 | 分清 exec 和后续调用各在什么时刻，查架构编号、实际内核和配置。 |
| C | 缺失 | 内核已实现 | exec 直接返回 ENOENT | 解释器路径不在，动态 ELF 停在启动阶段。程序还没跑，判断不了指定 syscall 能不能用。 | 对照 ELF 声明的解释器路径在新根里在不在，再看原始的 exec 错误。 |
| D | 缺失 | 内核未实现 | 先返回 ENOENT，还没走到 syscall | 解释器缺失先把启动挡住了。内核没实现那个 syscall 也是个问题，只是还没机会以调用失败的样子出现。 | 先定位到加载阶段，再用别的独立证据查内核支持，两个失败点分开记。 |

</details>

## 独立复现与预检

普通 Linux 加 Python 3，就能跑第一组只读自身环境的命令。在项目根目录可以回放 runc 的公开测量，不手动执行 pivot\_root，也不导出现有镜像。要真做最小 rootfs 复现，得按 Linux 包先准备好独立身份、编译和预算。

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

预期与验证：自己的命令分别返回用户态文件、内核版本和路径视图。回放里有 created、running、stopped，有根只读和共享内核，delete 之后独立 list 为空。这些回放结果不代表你现在的终端已经切了根。


## 清理

只读练习没东西要清。真实包等可信程序自己退出，删掉本次的 runc 对象，再看独立 state root 已经空了。根挂载或对象归属说不清时就停，别跑到宿主根目录去补执行切根命令。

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

- [从 merged 改文件，upper 里留下了什么？](overlay-copy.md)
- [挂载表分开了，新挂载还会传过去吗？](mount-propagation.md)
- [drop ALL 写进去了，线程身上真的没能力了吗？](capabilities.md)

上一篇：[从 merged 改文件，upper 里留下了什么？](overlay-copy.md) · 下一篇：[drop ALL 写进去了，线程身上真的没能力了吗？](capabilities.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
