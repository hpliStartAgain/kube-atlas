# 新挂载会在哪些空间出现？

读 mountinfo 的可选字段，区分挂载列表隔离、传播方向和 bind 目录内容共享。

从进程到文件系统 · 第 4 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/mount-propagation) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 父挂载 | 事件从哪侧产生 |
| peer group | 观察哪些同组关系 |
| 子挂载表 | 对应哪个父子挂载 |
| bind 视图 | 两条路径是否同源 |
| 私有实验 | 在哪个空间核对 |

## 本课问题

已经创建 mount namespace，为什么还要处理 shared 挂载？

## 步骤 1：先定位 mountinfo 分隔符

区分挂载 ID、父 ID、传播字段和文件系统类型。

### 操作

```bash
grep " /proc " /proc/self/mountinfo
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
历史外层节选：<id> <parent> 0:4 / /proc rw,... shared:<group> - proc proc rw
```

shared 位于分隔符 - 之前，说明它是 peer group 成员。编号与设备信息仅属于该次挂载，不能拿别的主机 group 数字直接比较。没有 shared/master 字段还需留意 unbindable 标记及完整路径。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 2：比较私有子空间挂载

检验同一 procfs 实例的传播属性可以改变。

### 先预测

源目录已经 bind 到目标目录，两侧所在挂载均为 private。之后没有替换文件或改变挂载，只把源文件内容从 one 改成 two。目标路径预期读到什么？

1. 读 one；bind 取得文件快照
2. 读到 two；两条路径引用同一文件
3. 读 one；需等挂载事件传播后更新

### 操作

```bash
# 历史子空间已先设置递归 private，再重新挂 procfs
grep " /proc " /proc/self/mountinfo
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
<inherited> <parent> 0:4 / /proc rw,... - proc proc rw
<new> <inherited> 0:53 / /proc rw,... - proc proc rw
```

旧挂载和新叠挂同时可出现在 mountinfo，新的 procfs 是可见顶层。缺少 shared/master 与外层 shared 构成对照；单独创建 Namespace 会复制挂载列表，传播关系还需要单独考虑。

答案：第 2 项。

bind 提供同一对象的另一条访问路径，private 约束的是挂载事件传播，不复制文件数据。题设排除了文件替换和重新挂载，因此从目标读到 two。读到 one 的快照解释需要另一个副本或快照机制；等挂载事件后才更新，则把普通文件读写与挂载传播混在了一起。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 3：在自有临时目录做 bind 对照

只用一个小文件观察「路径不同、内容相同」。

### 操作

```bash
# 下方 lab 在自己的 user+mount Namespace 执行此动作
mount --bind "$D/source" "$D/view"
cat "$D/view/value"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学预期：value=one
从 source 写入 two 后，从 view 读取为 two
```

bind 是另一个挂载入口，不复制文件。这里的写入只有几个字节且对象完全自建；与 shared/slave 的挂载传播实验不同。若 user Namespace 被系统策略禁用，保留拒绝信息并停止，不提高权限。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 步骤 4：按方向解释 shared、slave、private

给传播故障一个能证伪的方向判断。

### 操作

```bash
findmnt -o TARGET,PROPAGATION /
# 教学模型：父 → 子的挂载事件，随后子 → 父的挂载事件
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学关系表：
shared peers：双向
slave：接收 master 的事件，不向 master 反传
private：两个方向均不传播
shared+slave：可向自己的 peer group 传播，同时接收 master
```

一个挂载可以同时具有 shared 和 slave 角色。标成 slave 不等于目录只读；标成 private 不等于阻止普通文件修改。不能用数据可见性作为挂载传播的唯一判据。findmnt 的显示也是当前空间视图。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 步骤 5：卸载后再核对目录

把挂载解除和删除自建文件的顺序固定。

### 操作

```bash
# 自建 bind 对照，当前私有子空间内
umount "$D/view"
# 确认不再是挂载点，再删除本次小文件和空目录
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学预期：view 不再是挂载点
2026-12-15 实测关联：hostOwnedMounts=0
```

新实测的 PID/procfs 与 OverlayFS 都在私有 mount namespace 内回收，宿主相关挂载为零。这能支持本轮未残留挂载，不能证明所有 shared/slave 组合都已实测。卸载失败时保留目录，避免递归删除仍挂载的数据。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。 bind 与传播关系表为教学模拟，未在本轮运行。

</details>

## 原理深读

### 复制挂载表并不取消 peer 关系

Mount Namespace 拥有自己的挂载树；创建时复制既有树，shared subtree 机制仍可传播新的挂载和卸载事件。mountinfo 的 shared:N 表示 peer group，master:N 表示单向接收来源。递归 private 同时处理子挂载；只改根挂载而不处理子树可能留下传播路径。

检查时先界定 Namespace 与挂载点，再判断事件方向。反例是文件内容仍同步但挂载事件不传播：这是同一底层文件的正常读写，不是传播设置失败。只读标记、bind 和传播属性分别约束不同维度。

### 隔离实验的停止点是挂载归属不明

挂载操作需要对应 User Namespace 中的权限，且具体文件系统和系统策略会限制可用操作。允许创建 user Namespace 不代表允许挂载任意宿主设备。下面复现只在新建 mount namespace 内做自有目录 bind，第一步把传播设为 private，父空间只创建临时空目录与小文件。

排障若遇到 volume 看不见新增子挂载，应核对源、目标的传播属性、运行时配置以及挂载发生时刻，而不是重新挂载整机根目录。反例是容器根本没有 bind 那个源：传播再正确也不会出现目标数据。

## 迁移练习

源与 bind 目标的相对路径已核对，文件内容修改互见；随后在源下新增子挂载，目标对应位置却没有。先取哪组证据检验传播方向？

1. 两侧 mountinfo 的 shared/master 与父子挂载关系
2. 两侧 stat 的设备号、inode 与文件修改时间
3. 两侧 findmnt 的文件系统类型和只读标记

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

mountinfo 的 peer/master 及挂载树关系可检验事件沿哪个方向传播，并检查新挂载是否落在预期子树。设备号和 inode 适合核对文件是否同源，题设已用内容互见支持这一层关系，却未回答事件方向。文件系统类型和只读标记有助于解释可用操作或写入权限，也不定义 peer/master 关系。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

新增子挂载会在哪一侧可见？

源和目标为同一目录的对应挂载，仅比较其下新增子挂载。源为 shared，目标为其 peer 或 slave。权限与挂载子树已核对。

| 组别 | 目标传播关系 | 事件发生位置 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 同一 peer 组 | 源侧 | 源与目标都见新子挂载 | 同一 peer 组接收源侧的挂载事件。两侧有独立挂载表，并不阻止符合关系的事件传播。 | 对照两侧 mountinfo 的 shared 组、父挂载及这次源侧事件时刻。 |
| B | 同一 peer 组 | 目标侧 | 目标与源都见新子挂载 | peer 传播也适用于目标侧发起的事件，不能把目标路径理解成只接收的副本。 | 核对目标事件对应的子挂载及两侧 shared 组，检查反向可见性。 |
| C | 源挂载的 slave | 源侧 | 源事件传播到目标 | slave 可接收 master 的挂载事件。此方向可见不证明反方向也会传播。 | 沿目标 mountinfo 的 master 关系对照源侧新子挂载。 |
| D | 源挂载的 slave | 目标侧 | 仅目标见新子挂载 | slave 内部的事件不反传给 master。普通文件内容仍可能共享，与事件方向是不同问题。 | 比对目标子挂载、源侧对应位置与 master 关系，不以文件内容互见代替。 |

</details>

## 独立复现与预检

可丢弃 Linux、普通用户、unshare/mount/umount、Python 3，允许无特权 User Namespace。拒绝时停止。只产生 4 字节文件和自建 bind；不调用 sudo。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import os,subprocess,tempfile
from pathlib import Path
with tempfile.TemporaryDirectory(prefix="atlas-bind-") as d:
 p=Path(d); (p/"source").mkdir(); (p/"view").mkdir(); (p/"source/value").write_text("one\n")
 code="set -eu; mount --make-rprivate /; mount --bind \"$D/source\" \"$D/view\"; trap 'umount \"$D/view\"' EXIT; cat \"$D/view/value\"; printf 'two\n' > \"$D/source/value\"; cat \"$D/view/value\""
 r=subprocess.run(["unshare","--user","--map-root-user","--mount","--propagation","private","--","sh","-c",code],env=dict(os.environ,D=d),timeout=5)
 print("child_rc",r.returncode)
PY
```

预期与验证：成功时依次读到 one、two；只验证 bind 数据共享。shared/slave 的方向在本课用关系模型比较，未作为现场传播实测。

## 清理

子空间 trap 尝试卸载，子进程退出销毁其挂载空间，父进程仅回收自己创建的临时目录。超时或权限拒绝后停止，不到外层执行 make-rprivate 或卸载命令。

## 关联实测

- [PID 1 与 procfs 的两个视图](observation-linux-pid-proc.md)：本轮验证 PID 与 procfs 的可见视图；没有测试 PID 1 信号处理、孤儿回收或退出后的 ENOMEM。Namespace inode 与真实宿主 PID 仅保留相等关系。
- [OverlayFS 层序、复制写与删除](observation-linux-overlay-copy.md)：本内核的 whiteout 为 0:0 字符设备；未测其他表示、元数据 copy-up、大文件性能或镜像导出。

## 来源

笔记实测：外层 shared 与实验 private 的 mountinfo 来自 2026-12-14；2026-12-15 的清理结果为关联实测。bind 对照和完整传播关系表为教学实验。

事实日期：2026-12-14

适用环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1

- [Mount Namespace 与 shared subtree](<https://man7.org/linux/man-pages/man7/mount_namespaces.7.html>)
- [mountinfo 字段定义](<https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html>)
- [内核共享子树说明](<https://docs.kernel.org/filesystems/sharedsubtree.html>)

## 关联课程与演练

- [pid-proc](pid-proc.md)
- [overlay-copy](overlay-copy.md)
- [root-switch](root-switch.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
