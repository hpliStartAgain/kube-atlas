# 改写与删除最终落在哪一层？

逐项比较 lower、upper 与 merged，验证同名遮蔽、复制写、whiteout 和恢复。

从进程到文件系统 · 第 9 项 · 预计 35 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/overlay-copy) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：lower-a
- 1：lower-b
- 2：upper
- 3：work
- 4：merged

## 本课问题

merged 中删掉文件后，lower 的字节为什么还在？

## 步骤 1：拆开现有挂载参数

先辨认层角色，禁止直接修改运行时存储目录。

### 操作

```bash
# 历史只读命令
mount | grep "type overlay" | tr "," "\n"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
旧挂载（路径伪名化）：
lowerdir=/image/layer-a:/image/layer-b:...（共 12 层）
upperdir=/container/diff
workdir=/container/work
目标=/container/merged
```

12 层只是历史容器样本。lower 提供底层内容，upper 记录修改，work 为内核工作目录，merged 是访问入口。运行时的实际目录归它管理，不能把教学操作直接指向这些存量路径。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 2：固定两层顺序，读取同名文件

从一个有冲突的名字观察优先级。

### 先预测

upper 初始为空，base.txt 只在 lower-b，内容为 base。通过 merged 追加 changed 后，哪组对照符合本课的数据 copy-up 样本？

1. lower 保持 base；upper 出现 base+changed
2. lower 变为 base+changed；upper 仍为空
3. lower 保持 base；只有 work 留下 base+changed

### 操作

```bash
# 固定脚本在私有 mount namespace 内创建本次目录
mount -t overlay overlay -o "lowerdir=$A:$B,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
cat "$MERGED/same.txt"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
upperWorkSameFilesystem=true
same.txt=A
upper/base.txt exists=false
```

同名文件先从左侧 lower-a 命中。upper 与 work 必须符合底层文件系统要求，work 初始应为空且不供应用写入。读取并不需要把 base.txt 复制到 upper；是否 copy-up 需要实际检查。

答案：第 1 项。

改写通过 merged 触发 lower 文件复制到可写 upper，再追加内容，所以 lower 保持原样、upper 与 merged 呈现完整新内容。原地修改 lower 的候选需要直接写 lower 等另一种操作，本题没有这样做。work 是内核中转目录，不是应用最终可见数据层；元数据专用 copy-up 的版本分支也不能替代本题已经进行的数据追加。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 步骤 3：追加一行，比较三个视图

用内容与存在性直接检验复制写。

### 操作

```bash
# 固定脚本 overlay_sample 中的实际文件操作
with (merged / "base.txt").open("a") as f: f.write("changed\n")
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
lower/base.txt="base\n"
upper/base.txt="base\nchanged\n"
merged/base.txt="base\nchanged\n"
```

lower 不变，upper 与 merged 一致，支持本样本发生 copy-up 后追加。旧笔记的另一组数据是 lower 10 字节、upper 32 字节；两组内容不同，不能把这些大小和本次字符串混成同一次采样。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。 10/32 字节是 2026-12-14 旧笔记对照。

</details>

## 步骤 4：删除合并视图文件

辨认逻辑遮蔽与物理数据删除。

### 操作

```bash
(merged / "gone.txt").unlink()
# 随后检查 merged、lower 与 upper 的类型和设备号
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
merged/gone.txt absent=true
lower/gone.txt present=true
whiteout=character device 0:0
```

本次用 0:0 字符设备 whiteout 遮住 lower 同名文件；lower 字节还在。其他版本或选项可用带 xattr 的不同表示，不以 ls 没看见字符设备就断言删除失败。不要手工在现用 upper 创建标记，运行时镜像层导出也有自己的 whiteout 格式。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 步骤 5：恢复内容并交换 lower 次序

用反向对照排除结果来自固定名字。

### 操作

```bash
(merged / "gone.txt").write_text((b / "gone.txt").read_text())
umount "$MERGED"
mount -t overlay overlay -o "lowerdir=$B:$A,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
restoredMergedContent="keep lower\n"
same.txt=B
```

重建文件恢复了可见内容，不等于清除了 upper 中所有历史修改。same.txt 在 lower 中有冲突且未被 upper 覆盖，换序后由 B 命中；若 upper 已有 same.txt，它仍会优先，不能以这次结果推广到每个名字。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 步骤 6：先卸载，再回读残留

防止把仍挂载的数据当成实验目录删除。

### 操作

```bash
umount "$MERGED"
# 固定脚本确认私有挂载移除与父侧相关挂载数
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
mountRemovedInsideNamespace=true
groupEmptyAfter=true
hostOwnedMounts=0
```

显式卸载、受控进程退出、宿主无相关挂载各有独立判据。卸载失败时停止目录清理；不要使用笼统递归删除去掩盖挂载残留。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 原理深读

### copy-up 的触发和数据复制范围

Linux v5.14 ovl\_copy\_up\_one() 是复制写入口之一，会围绕 lower 对象构造 upper 对象并处理元数据、数据与工作目录中的中间状态。源码阅读题：触发操作怎样决定是否需要复制数据，为什么不能仅凭一次 chmod 就断言复制了完整文件内容？metacopy 等特性允许先复制元数据，后续数据写入再完成相应工作。

本课追加内容的样本确实形成 upper 可写文件；没有测大文件延迟、reflink 或元数据专用复制路径。改一字节可能带来较大 copy-up 成本，但「任何内核的 chmod 都整文件复制」过于绝对。实际排障应记录内核、mount 选项、上下层文件大小和用量变化。

### whiteout 隐藏名字，不抹去旧层字节

合并查询按 upper、lower 从左到右确定可见项，whiteout 告诉查询逻辑遮住下层名字；不透明目录还可遮住更大范围。OverlayFS 的运行时标记与 OCI 镜像层归档格式不同，不能把某个 0:0 文件直接当作可分发镜像层的唯一表示。

因此后续镜像层删除旧层文件，一般不会抹去已经存在于底层 blob 的内容。反例是文件只在当前新层生成又在该层提交前清理，这时可能不进入最终层。容器内大文件改写引发 upper 增长时，应评估应用持久卷或专用数据路径，迁移前验证数据与停机语义，而非直接改运行时存储。

## 迁移练习

同一空间的实际挂载已确认 lowerdir=B:A，读取程序已关闭旧 fd 并重新打开；A 的 same.txt 为 old，B 为 new，merged 却仍读 old。哪个解释仍符合这些证据？

1. 读取程序沿用了换序前已打开的文件描述符
2. 这个空间实际仍使用换序前的 lowerdir=A:B
3. upper 存在同名旧文件

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

upper 优先于全部 lower，同名旧文件可以使重新打开后的结果仍为 old，下一步应核对 upper 对象与内容。旧 fd 确实可能维持旧对象，但题设已确认关闭并重开；未换挂载也能造成旧结果，但实际参数已核对为 B:A。whiteout 通常令下层名字不可见，不能独自解释仍能读到 old 文本。

</details>

## 独立复现与预检

项目根目录、Python 3，只读回放公开测量。需要真实复现时，在独立可丢弃 Linux 审阅固定包；须 root、受限 cgroup 和支持 OverlayFS 的文件系统，upper/work 同文件系统，不能指向运行时已有目录。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import json
from pathlib import Path
x=json.loads(Path("labs/linux/measurements.json").read_text())["topics"]["overlayfs"]["observations"]
for k in ("firstOrder","lowerAfterWrite","upperAfterWrite","deletedMergedAbsent","deletedLowerPresent","whiteoutDevice","restoredMergedContent","reversedOrder","mountRemovedInsideNamespace"):
 print(k,repr(x[k]))
PY
python3 labs/linux/linux-lab.py
```

预期与验证：回放层序 A→B、lower 不变、upper 与 merged 追加、删除只遮蔽、最后卸载。全包默认只预览；真实执行按 README，文件固定且每文件最多 16 MiB，外层总时限 180 秒。

## 清理

回放无写入。真实脚本先卸载私有挂载并核对受控组为空，再回收唯一目录；卸载失败停止删除，保留定位信息。

## 关联实测

- [OverlayFS 层序、复制写与删除](observation-linux-overlay-copy.md)：本内核的 whiteout 为 0:0 字符设备；未测其他表示、元数据 copy-up、大文件性能或镜像导出。
- [从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md)：单样本、一个自建固定服务及固定客户端；三次有界请求都在已验证的私有 netns。仅桥端口 down/up 的单变量对照，没有跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace；非 root、空能力、NNP、只读根与自有 cgroup 不代表已验收不可信负载的完整隔离。connected 表示本程序取得 HTTP 响应；httpStatus=0 表示未收到 HTTP 状态。未独立采集服务进程 wait 退出码。

## 来源

现场实测：2026-12-15 的层序、追加、whiteout、恢复和卸载实测为主体。12 层与 10/32 字节对照来自 2026-12-14 历史笔记；跨版本元数据行为为原理解释。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3

- [OverlayFS 官方文档](<https://docs.kernel.org/filesystems/overlayfs.html>)
- [Linux v5.14 ovl\_copy\_up\_one](<https://github.com/torvalds/linux/blob/v5.14/fs/overlayfs/copy_up.c#L868>)
- [OCI 镜像层与 whiteout](<https://github.com/opencontainers/image-spec/blob/v1.1.1/layer.md>)

## 关联课程与演练

- [root-switch](root-switch.md)
- [mount-propagation](mount-propagation.md)
- [page-cache](page-cache.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
