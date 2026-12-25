<a id="新挂载会在哪些空间出现"></a>

# 挂载表分开了，新挂载还会传过去吗？

在私有子空间里重读 /proc 的挂载记录，看传播标记怎么变。再拿一个 bind 的小文件，把「改文件内容」和「挂载事件」分开。

## 本课问题

宿主后来挂进 volume 的子挂载，容器里有时看得见、有时看不见。两边明明各有一张挂载表，传不传到底由什么定？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/mount-propagation) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先定位-mountinfo-分隔符"></a>

## 步骤 1：在 mountinfo 里找 shared

先读外层挂载的传播标记，才知道新建空间以后还可能留着什么关系。

### 操作

```bash
grep " /proc " /proc/self/mountinfo
```

<details>
<summary>看输出与解释</summary>

```text
历史外层节选：<id> <parent> 0:4 / /proc rw,... shared:<group> - proc proc rw
```

看分隔符 - 前面的 shared:&lt;group&gt;，它说这个挂载属于某个 peer group，同组的挂载会互相传挂载事件。挂载 ID、父 ID、设备号和组号都只属于这一次挂载，别拿另一台主机上的组号来比。

一行里没有 shared，也别急着下结论。再看看有没有 unbindable，路径是不是完整，读到的是不是你想看的那个挂载。

证据说明：2026-12-14，Linux 4.9 的外层 /proc 挂载节选。

</details>

<a id="步骤-2比较私有子空间挂载"></a>

## 步骤 2：设成递归 private 以后，再看 /proc

子空间已经改了传播属性、重挂了 procfs。读 mountinfo，看继承来的挂载和新挂的各留下什么记录。

### 先预测

源目录已经 bind 到目标目录，两边所在的挂载都是 private。不换文件、不动挂载，只把源文件内容从 one 改成 two。这时从目标路径读，读到什么？

1. 读到 one，bind 留着创建时的文件快照
2. 读到 two，两条路径指向同一个文件
3. 读到 one，要等挂载事件传过去才更新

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

/proc 上有两行，一行是继承来的，一行是叠在上面的新 procfs，顶上能看见的是新的。两行都没有 shared 或 master，和外层的 shared 正好对照。

新建 Namespace 会复制一份挂载列表，可传播关系要另外处理。这个子空间事先设了递归 private，所以这个结果别全算到「新建空间」一个动作头上。

答案：第 2 项。

bind 只是给同一个对象多开了一条路，private 限的是挂载事件往哪儿传，跟数据复制没关系。没换文件、没重挂，目标那边读到的就是 two。

选「快照」的，是把 bind 想成了拷贝，那得另有副本或快照机制才行。选「等挂载事件」的，是把读写文件和挂载变化搅到了一起，这正是本课要拆开的。

证据说明：同次实录，子空间已递归设为 private，再挂载 procfs。

</details>

<a id="步骤-3在自有临时目录做-bind-对照"></a>

## 步骤 3：用 bind 看同一个小文件

这一步只改文件内容，看另一条路径读到什么，不新增也不拆挂载。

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

先读到 one，源那边写成 two 之后，view 也读到 two。bind 多开了一个挂载入口，背后是同一个文件，数据没被复制。

这和后面 shared/slave 的挂载事件是两类东西，别拿这一步的结果去推传播关系。

证据说明：教学 bind 对照，只改自建文件内容，不新增子挂载。

</details>

<details>
<summary>补充说明</summary>

写入只有几个字节，对象都是实验自己建的。下方练习在自建的 user+mount Namespace 里做；系统策略禁止 User Namespace 的话，把拒绝信息记下来就停，别提权。

</details>

<a id="步骤-4按方向解释-sharedslaveprivate"></a>

## 步骤 4：挂载事件往哪个方向传

文件内容共享已经单独看过了，现在换成挂载事件，分别问源到目标、目标到源传不传。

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

shared peers 之间互相传；slave 接收 master 的事件，但不往回传；private 两个方向都不传。一个挂载还可以既是 shared 又是 slave，对自己的 peer group 传，同时接收 master 的。

slave 不代表目录只读，private 也不拦普通的文件修改。光看文件内容两边都看得见，分不出传播关系是哪一种。findmnt 显示的也只是当前空间的视图。

证据说明：教学关系表，用于比较挂载事件的传播方向。

</details>

<a id="步骤-5卸载后再核对目录"></a>

## 步骤 5：先卸载，再删目录

收拾时先拆掉自己建的挂载，看它已经不是挂载点了，再删小文件和目录。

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

自建 bind 练习卸载后，view 应该不再是挂载点。另一份证据 hostOwnedMounts=0 来自 2026-12-15 的 PID/procfs 与 OverlayFS 实测，它们在私有 mount namespace 里回收完，宿主上没留下相关挂载。

这个清理结果覆盖不了所有 shared/slave 组合。卸载失败就留着目录，别对还挂着的数据做递归删除。

证据说明：view 卸载为教学预期；hostOwnedMounts=0 来自 2026-12-15 的关联清理实测。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="复制挂载表并不取消-peer-关系"></a>

### 挂载树分开了，peer 关系可能还在

Mount Namespace 有自己的挂载树，创建时复制一份现有的。shared subtree 机制仍会让新的挂载和卸载事件沿这些关系跨过去。所以挂载列表各自独立了，peer 关系可能还连着。

回到 mountinfo，shared:N 是 peer group，master:N 是单向接收的来源。递归 private 会把子挂载一起处理；只改根挂载、不管子树，可能还留着传播的路。排查时先确定在哪个 Namespace、哪个挂载点，再问事件从哪儿来、能到哪儿去。

常见的情形是文件内容照样同步，挂载事件却不传。这只是同一个底层文件在正常读写，不说明传播设置失败。只读标记、bind 和传播属性，管的是三个不同的维度。

<a id="隔离实验的停止点是挂载归属不明"></a>

### 先弄清权限和归属，再动挂载

挂载要在对应 User Namespace 里有权限，还受具体文件系统和系统策略的限制。能创建 User Namespace，不等于能挂任意宿主设备。

下方练习只在新建的 mount namespace 里 bind 自己的目录，第一步就把传播设成 private。父空间只建临时空目录和小文件。挂载归属说不清，实验就停在这儿。

线上碰到 volume 里看不见新加的子挂载，先查源和目标的传播属性、运行时配置、挂载是什么时候发生的，别去重挂整机的根目录。还要先排除更早的原因：容器压根没 bind 那个源，传播关系再对，目标里也不会有数据。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 父挂载 | 子挂载加在哪一边 |
| peer group | 两边是不是同一个 peer 组 |
| 子挂载表 | 新挂载属于哪个父挂载 |
| bind 视图 | 两条路径是不是同一个来源 |
| 私有实验 | 分别在哪个空间里读的结果 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

源和 bind 目标的相对路径已经对过，文件内容改了两边都看得见。可在源下面新加一个子挂载，目标对应位置没出现。先查哪组信息来判断传播方向？

1. 两侧 mountinfo 的 shared/master 和父子挂载关系
2. 两侧 stat 的设备号、inode 和文件修改时间
3. 两侧 findmnt 的文件系统类型和只读标记

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

peer/master 和挂载树关系能看出事件往哪个方向走，也能看新挂载是不是落在预期的子树里。

设备号和 inode 适合查两边是不是同一个文件，可内容互见已经说明了这点，问题在挂载事件上。文件系统类型和只读标记解释的是能做什么操作、能不能写，peer/master 关系不归它们管。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样新加一个子挂载，另一边看不看得见？

源和目标是同一目录的对应挂载，只比较下面新加的子挂载。源是 shared，目标要么是同组 peer，要么是源挂载的 slave。权限和挂载子树都已经对过。

| 组别 | 目标传播关系 | 事件发生位置 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 同一 peer 组 | 源侧 | 源侧新加，两边都看得见 | 这个模型里，同一 peer 组会收到源侧的挂载事件。两边挂载表各自独立，事件照样按 peer 关系传。 | 看两边 mountinfo 的 shared 组、父挂载，以及这次源侧事件的时刻。 |
| B | 同一 peer 组 | 目标侧 | 目标侧新加，两边都看得见 | peer 关系也会把目标侧发起的事件传回去。目标路径不是一个只收不发的副本。 | 看目标侧新加的子挂载和两边的 shared 组，再看源侧有没有出现。 |
| C | 源挂载的 slave | 源侧 | 源侧新加，传到了目标 | 目标是 slave 时，能收到 master 的挂载事件。这个方向通了，不代表反方向也通。 | 顺着目标 mountinfo 里的 master 关系，找源侧新加的子挂载。 |
| D | 源挂载的 slave | 目标侧 | 目标侧新加，只有目标看得见 | slave 里的事件不往 master 传。就算普通文件内容还共享着，这次挂载事件也不会因此传回去。 | 比较目标的子挂载、源侧对应位置和 master 关系，事件和文件内容分开看。 |

</details>

## 独立复现与预检

找一台可以丢的 Linux，用普通用户执行，需要 unshare、mount、umount、Python 3，并允许无特权 User Namespace。练习只建一个 4 字节文件，对自己的目录做 bind，不调用 sudo。权限被拒就停。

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

预期与验证：成功时依次打印 one、two，只说明 bind 两边共享数据。shared/slave 的方向靠本课的关系模型来比，没有算进现场传播实测。


## 清理

子空间的 trap 会尝试卸载，子进程退出后它的挂载空间随之销毁，父进程只回收本次的临时目录。超时或权限被拒就停，别跑到外层去执行 make-rprivate 或卸载。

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

- [自己是 PID 1，ps 却列出了一屏宿主进程](pid-proc.md)
- [从 merged 改文件，upper 里留下了什么？](overlay-copy.md)
- [文件就在新根里，execve 为什么报 ENOENT？](root-switch.md)

上一篇：[TERM 发出去了，进程怎么还在？](signals.md) · 下一篇：[机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
