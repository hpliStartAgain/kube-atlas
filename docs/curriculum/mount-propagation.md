<a id="新挂载会在哪些空间出现"></a>

# 挂载隔离之后，还要查传播方向

在私有子空间里重新检查 /proc 挂载，核对传播关系怎样变化。另用 bind 小文件区分普通内容修改与挂载事件。

## 本课问题

两个空间各有挂载表，新增子挂载还可能出现在另一侧吗？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/mount-propagation) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先定位-mountinfo-分隔符"></a>

## 步骤 1：在 mountinfo 里找 shared

先读外层挂载的传播标记，才能判断新建空间后还可能保留什么关系。

### 操作

```bash
grep " /proc " /proc/self/mountinfo
```

<details>
<summary>看输出与解释</summary>

```text
历史外层节选：<id> <parent> 0:4 / /proc rw,... shared:<group> - proc proc rw
```

看分隔符 - 前面的 shared:&lt;group&gt;，它表示这个挂载属于一个 peer group。挂载 ID、父 ID、设备信息与组号都属于这次挂载，不能拿其他主机上的 group 数字直接判等。

如果没有 shared/master，也别立即下结论。还要检查 unbindable 标记和完整路径，确认读到的是预期挂载。

证据说明：2026-12-14，Linux 4.9 的外层 /proc 挂载节选。

</details>

<a id="步骤-2比较私有子空间挂载"></a>

## 步骤 2：设为递归 private 后重查 /proc

子空间已调整传播属性并重挂 procfs，现在读 mountinfo，核对继承挂载与新挂载各自的记录。

### 先预测

源目录已经 bind 到目标目录，两侧所在挂载都是 private。不替换文件，也不改变挂载，只把源文件内容由 one 写成 two。此时从目标路径读取，会得到什么？

1. 读到 one，bind 保留创建时的文件快照
2. 读到 two，两条路径引用同一个文件
3. 读到 one，等挂载事件传播后才更新

### 操作

```bash
# 历史子空间已先设置递归 private，再重新挂 procfs
grep " /proc " /proc/self/mountinfo
```

<details>
<summary>看输出与解释</summary>

```text
<inherited> <parent> 0:4 / /proc rw,... - proc proc rw
<new> <inherited> 0:53 / /proc rw,... - proc proc rw
```

两行都挂在 /proc：一行来自继承挂载，另一行是叠在它上面的新 procfs，可见顶层是新挂载。两行都没有 shared/master，与外层的 shared 形成对照。

创建 Namespace 会复制挂载列表，但传播关系仍需要单独处理。这里的历史子空间已经先设为递归 private，不能把结果全归到新建空间这一个动作。

答案：第 2 项。

bind 为同一个对象提供另一条访问路径，private 限制挂载事件传播，不复制数据。这里没有替换文件或重新挂载，从目标路径会读到 two。读到 one 的快照解释需要另一个副本或快照机制，等待挂载事件的解释则把文件读写和挂载变化混在了一起。

证据说明：同次实录，子空间已递归设为 private，再挂载 procfs。

</details>

<a id="步骤-3在自有临时目录做-bind-对照"></a>

## 步骤 3：用 bind 查看同一个小文件

接下来只改文件内容，观察另一个路径读到什么，暂时不新增或移除挂载。

### 操作

```bash
# 下方 lab 在自己的 user+mount Namespace 执行此动作
mount --bind "$D/source" "$D/view"
cat "$D/view/value"
```

<details>
<summary>看输出与解释</summary>

```text
教学预期：value=one
从 source 写入 two 后，从 view 读取为 two
```

教学预期先读到 one，源路径写入 two 后，view 也读到 two。bind 提供另一个挂载入口，引用同一文件，没有复制文件数据。这次写入只有几个字节，对象都由实验创建，与 shared/slave 的挂载事件对照不同。

下方练习在自建 user+mount Namespace 内操作。若系统策略禁止 User Namespace，记录拒绝信息并停止，不提高权限。

证据说明：教学 bind 对照，只改自建文件内容，不新增子挂载。

</details>

<a id="步骤-4按方向解释-sharedslaveprivate"></a>

## 步骤 4：按事件方向读传播关系

文件内容共享已经单独说明，现在换成挂载事件，分别问源到目标、目标到源能否传播。

### 操作

```bash
findmnt -o TARGET,PROPAGATION /
# 教学模型：父 → 子的挂载事件，随后子 → 父的挂载事件
```

<details>
<summary>看输出与解释</summary>

```text
教学关系表：
shared peers：双向
slave：接收 master 的事件，不向 master 反传
private：两个方向均不传播
shared+slave：可向自己的 peer group 传播，同时接收 master
```

shared peers 互相传播挂载事件，slave 接收 master 的事件但不反传。一个挂载还可以同时是 shared 和 slave：向自己的 peer group 传播，同时接收 master。

slave 不代表目录只读，private 也不阻止普通文件修改。文件内容是否互见，不能单独用来判断传播关系。findmnt 显示的同样只是当前空间的视图。

证据说明：教学关系表，用于比较挂载事件的传播方向。

</details>

<a id="步骤-5卸载后再核对目录"></a>

## 步骤 5：先卸载，再检查目录

清理时先解除自己创建的挂载，确认不再是挂载点后，才能删除小文件与目录。

### 操作

```bash
# 自建 bind 对照，当前私有子空间内
umount "$D/view"
# 确认不再是挂载点，再删除本次小文件和空目录
```

<details>
<summary>看输出与解释</summary>

```text
教学预期：view 不再是挂载点
2026-12-15 实测关联：hostOwnedMounts=0
```

自建 bind 练习的预期是 view 不再作为挂载点。另一个证据 hostOwnedMounts=0 来自 2026-12-15：PID/procfs 与 OverlayFS 实测在私有 mount namespace 中完成回收，宿主没有相关遗留挂载。

这项清理结果不覆盖所有 shared/slave 组合。卸载失败就保留目录，避免递归删除仍挂载的数据。

证据说明：view 卸载为教学预期；hostOwnedMounts=0 来自 2026-12-15 的关联清理实测。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="复制挂载表并不取消-peer-关系"></a>

### 挂载树分开，peer 关系仍可能保留

Mount Namespace 有自己的挂载树，创建时会复制已有的树。shared subtree 机制仍能让新的挂载和卸载事件跨这些关系传播，因此挂载列表独立，并不等于取消 peer 关系。

回到 mountinfo，shared:N 表示 peer group，master:N 表示单向接收的来源。递归 private 会一并处理子挂载，只改根挂载而不处理子树，可能仍留下传播路径。检查时先确定 Namespace 和挂载点，再问事件从哪里来、能往哪里去。

一个常见反例是文件内容仍同步，挂载事件却不传播。这是同一底层文件的正常读写，不能作为传播设置失败的证据。只读标记、bind 和传播属性约束的分别是不同维度。

<a id="隔离实验的停止点是挂载归属不明"></a>

### 先确定权限与归属，再动挂载

挂载操作需要对应 User Namespace 中的权限，还受具体文件系统与系统策略限制。允许创建 User Namespace，不等于允许挂载任意宿主设备。

下方练习只在新建 mount namespace 内 bind 自有目录，第一步把传播设为 private。父空间只创建临时空目录和小文件。无法确认挂载归属时，实验应停在这里。

在线上排查 volume 看不见新增子挂载，先查源与目标的传播属性、运行时配置和挂载发生时刻，不要重新挂载整机根目录。还要排除更早的原因：若容器根本没有 bind 那个源，传播关系再正确也不会出现目标数据。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 父挂载 | 子挂载在哪一侧新增 |
| peer group | 两侧是否在同一 peer 组 |
| 子挂载表 | 新挂载属于哪个父挂载 |
| bind 视图 | 两条路径是否引用同一来源 |
| 私有实验 | 分别在哪个空间读取结果 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

源与 bind 目标的相对路径已经核对，文件内容修改也能互见。但在源下新增子挂载后，目标对应位置没有出现。先查哪组信息判断传播方向？

1. 两侧 mountinfo 的 shared/master 和父子挂载关系
2. 两侧 stat 的设备号、inode 和文件修改时间
3. 两侧 findmnt 的文件系统类型和只读标记

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

peer/master 与挂载树关系可以检验事件方向，也能核对新挂载是否落在预期子树。设备号和 inode 适合确认文件是否同源，但这里已经观察到内容互见，仍需检查事件方向。文件系统类型和只读标记解释可用操作与写入权限，不定义 peer/master 关系。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样新增一个子挂载，另一侧能不能看见？

源与目标是同一目录的对应挂载，只比较其下新增的子挂载。源是 shared，目标为同组 peer 或源挂载的 slave。权限和挂载子树已经核对。

| 组别 | 目标传播关系 | 事件发生位置 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 同一 peer 组 | 源侧 | 源侧新增，两侧可见 | 在这个模型中，同一 peer 组接收源侧的挂载事件。两侧挂载表独立，仍可按 peer 关系传播事件。 | 核对两侧 mountinfo 的 shared 组、父挂载，以及这次源侧事件的时刻。 |
| B | 同一 peer 组 | 目标侧 | 目标侧新增，两侧可见 | peer 关系也传播目标侧发起的事件。目标路径并不是一个只接收变化的副本。 | 查目标侧新增的子挂载和两侧 shared 组，再检查源侧是否可见。 |
| C | 源挂载的 slave | 源侧 | 源侧新增，传播至目标 | 目标为 slave 时，可以接收 master 的挂载事件。这个方向可见，还不能证明反方向会传播。 | 沿目标 mountinfo 的 master 关系，核对源侧新增子挂载。 |
| D | 源挂载的 slave | 目标侧 | 目标侧新增，仅目标可见 | slave 内的事件不向 master 反传。即使普通文件内容仍然共享，这次挂载事件也不会因此反传。 | 比较目标子挂载、源侧对应位置和 master 关系，分别检查事件与文件内容。 |

</details>

## 独立复现与预检

在可丢弃 Linux 上以普通用户执行，需要 unshare/mount/umount、Python 3，并允许无特权 User Namespace。练习只创建 4 字节文件和自有目录的 bind，不调用 sudo。权限被拒绝时停止。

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

预期与验证：成功时依次打印 one、two，只验证 bind 的数据共享。shared/slave 方向另由本课关系模型比较，没有计入现场传播实测。


## 清理

子空间的 trap 尝试卸载，子进程退出后销毁其挂载空间，父进程只回收本次临时目录。超时或权限被拒绝后停止，不到外层执行 make-rprivate 或卸载命令。

## 关联实测

- [进程成了 PID 1，/proc 变了吗](observation-linux-pid-proc.md)：本次只比较 PID 编号与 procfs 视图。PID 1 的信号处理、孤儿回收和退出后的 ENOMEM 都未测试。公开文件不保留 Namespace inode 或真实宿主 PID，只保留相等关系。
- [改了 merged，lower 里还剩什么](observation-linux-overlay-copy.md)：本内核把 whiteout 表示为 0:0 字符设备，本次没有核验其他表示。元数据 copy-up、大文件性能与镜像导出也未测试。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

笔记实测：外层与子空间 mountinfo 取自 2026-12-14 实录，实验期为 2026-12-11 至 2026-12-14，版本见实测环境，未在 2026-12-15 重采。进程、路径和 Namespace 标识采用中性名称或相等关系，数值保留。

2026-12-15 的关联清理读数来自私有空间内的 PID/procfs 与 OverlayFS 实测，环境为：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。宿主 PID 与 Namespace inode 以相等关系公开，变量由 linux-lab.py 提供。bind 与传播关系表是教学对照，没有现场传播采样。

内容修订：1。

事实日期：2026-12-14

适用环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1

- [Mount Namespace 与 shared subtree](<https://man7.org/linux/man-pages/man7/mount_namespaces.7.html>)
- [mountinfo 字段定义](<https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html>)
- [内核共享子树说明](<https://docs.kernel.org/filesystems/sharedsubtree.html>)

</details>

## 关联课程与演练

- [PID 是 1，进程列表却像在宿主机](pid-proc.md)
- [从 merged 改文件，upper 里留下了什么](overlay-copy.md)
- [换了根目录，程序靠什么运行？](root-switch.md)

上一篇：[TERM 发出之后，进程为什么还在？](signals.md) · 下一篇：[机器有空闲 CPU，任务却在等配额](cpu-quota.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
