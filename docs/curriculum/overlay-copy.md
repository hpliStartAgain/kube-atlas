<a id="改写与删除最终落在哪一层"></a>

# 从 merged 改文件，upper 里留下了什么

两层 lower 有同名文件，upper 初始为空。通过 merged 追加、删除并重建文件，逐项查看三处实际留下的内容。

## 本课问题

合并视图中的改写、删除和重建，分别怎样影响原来的层？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/overlay-copy) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1拆开现有挂载参数"></a>

## 步骤 1：认出 lower、upper、work 和 merged

读实验之前，先把层角色与应用入口对应起来，避免把运行时的存量目录当作练习目录。

### 操作

```bash
# 历史只读命令
mount | grep "type overlay" | tr "," "\n"
```

<details>
<summary>看输出与解释</summary>

```text
旧挂载（路径伪名化）：
lowerdir=/image/layer-a:/image/layer-b:...（共 12 层）
upperdir=/container/diff
workdir=/container/work
目标=/container/merged
```

旧挂载的 lowerdir 共 12 层，只是那个容器的样本，不是固定层数。lower 提供底层内容，upper 留下修改，work 是内核工作目录，应用通过 merged 访问合并结果。

实际存储目录由运行时管理。这里只读参数，教学操作不能指向这些已有路径。

证据说明：2026-12-14，Linux 4.9 / Docker 18.06.3-ce 的只读挂载节选，路径已脱敏。

</details>

<a id="步骤-2固定两层顺序读取同名文件"></a>

## 步骤 2：两层都有 same.txt，先读到谁

在本次自建目录里固定 lower 顺序，用同名文件检验优先级，并检查读取是否已经生成 upper 文件。

### 先预测

upper 最初为空，base.txt 只在 lower-b，内容为 base。现在通过 merged 追加 changed。按本课的数据 copy-up 条件，接下来应看到哪组结果？

1. lower 仍为 base，upper 变成 base+changed
2. lower 变成 base+changed，upper 仍为空
3. lower 仍为 base，只有 work 留下 base+changed

### 操作

```bash
# 固定脚本在私有 mount namespace 内创建本次目录
mount -t overlay overlay -o "lowerdir=$A:$B,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
cat "$MERGED/same.txt"
```

<details>
<summary>看输出与解释</summary>

```text
upperWorkSameFilesystem=true
same.txt=A
upper/base.txt exists=false
```

same.txt=A，对应 lowerdir 中左侧的 lower-a。upper/base.txt exists=false 说明这次读取不需要先把 base.txt 复制到 upper，是否发生 copy-up 仍要实际查看。

upperWorkSameFilesystem=true 核对了 upper 与 work 的文件系统关系，两者还须满足底层文件系统要求。work 初始应为空，不供应用写入。命令片段由固定脚本在私有 mount namespace 中提供目录和变量。

答案：第 1 项。

通过 merged 改写会将 lower 文件复制到可写 upper，再追加内容，所以 lower 不变，upper 与 merged 呈现完整新内容。直接写 lower 才可能让下层原地变化，这里没有这个动作。work 是内核中转目录，不是最终应用数据层。元数据专用 copy-up 的版本分支，也不能替代这里已经发生的数据追加。

证据说明：2026-12-15，私有 mount namespace 中的独占目录，先按 A:B 顺序挂载。

</details>

<a id="步骤-3追加一行比较三个视图"></a>

## 步骤 3：追加后同时读三份内容

通过 merged 写入之后，分别读 lower、upper 和 merged，判断修改最终落在哪一层。

### 操作

```bash
# 固定脚本 overlay_sample 中的实际文件操作
with (merged / "base.txt").open("a") as f: f.write("changed\n")
```

<details>
<summary>看输出与解释</summary>

```text
lower/base.txt="base\n"
upper/base.txt="base\nchanged\n"
merged/base.txt="base\nchanged\n"
```

lower/base.txt 仍是 base 加换行，upper 与 merged 则同时包含 base 和追加的 changed。三处内容表明这次数据 copy-up 后完成了追加。

证据说明：同一 OverlayFS 样本，通过 merged 追加后的三个内容读回。

</details>

<a id="步骤-4删除合并视图文件"></a>

## 步骤 4：删除 gone.txt，检查下层还在不在

合并视图里看不见文件之后，再查 lower 与 upper，分辨名字被遮住还是底层数据被删除。

### 操作

```bash
(merged / "gone.txt").unlink()
# 随后检查 merged、lower 与 upper 的类型和设备号
```

<details>
<summary>看输出与解释</summary>

```text
merged/gone.txt absent=true
lower/gone.txt present=true
whiteout=character device 0:0
```

merged/gone.txt 已不存在，lower/gone.txt 仍在，upper 留下 0:0 字符设备 whiteout 来遮住同名下层文件，lower 的字节没有被抹去。

其他版本或选项可能使用带 xattr 的不同表示，不能仅因 ls 没看到字符设备就认定删除失败。不要在现用 upper 手工创建标记，运行时镜像层导出也有自己的 whiteout 格式。

证据说明：同一样本删除后的存在性检查，whiteout 采用该环境的 0:0 字符设备表示。

</details>

<a id="步骤-5恢复内容并交换-lower-次序"></a>

## 步骤 5：重建文件，再交换 lower 的位置

用重建检查内容能否恢复，再对未被 upper 覆盖的同名文件换序，核对结果是否随优先级改变。

### 操作

```bash
(merged / "gone.txt").write_text((b / "gone.txt").read_text())
umount "$MERGED"
mount -t overlay overlay -o "lowerdir=$B:$A,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
```

<details>
<summary>看输出与解释</summary>

```text
restoredMergedContent="keep lower\n"
same.txt=B
```

重建后，merged 中恢复了 keep lower 内容，但这不表示 upper 的所有历史修改都已清除。卸载并将 lowerdir 换为 B:A 后，same.txt 读到 B。

本次 same.txt 在 lower 中重名、在 upper 中没有覆盖，才由 lower 顺序决定。如果 upper 已有 same.txt，它仍优先，不能把这次换序结果推广到所有名字。

证据说明：同一样本重建文件、卸载并改为 B:A 后的读回。

</details>

<a id="步骤-6先卸载再回读残留"></a>

## 步骤 6：卸载后，分别核对三项清理结果

删除实验目录前，先确认挂载已移除、受控进程已退出，宿主也没有相关遗留挂载。

### 操作

```bash
umount "$MERGED"
# 固定脚本确认私有挂载移除与父侧相关挂载数
```

<details>
<summary>看输出与解释</summary>

```text
mountRemovedInsideNamespace=true
groupEmptyAfter=true
hostOwnedMounts=0
```

mountRemovedInsideNamespace=true 记录私有空间内显式卸载成功，groupEmptyAfter=true 记录受控组为空，hostOwnedMounts=0 记录宿主相关挂载数。三项各有自己的检查。

卸载失败时停止目录清理，保留定位信息，不能用笼统的递归删除掩盖挂载残留。

证据说明：同一样本的私有卸载、空组与宿主相关挂载数检查。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="copy-up-的触发和数据复制范围"></a>

### 写数据与只改元数据，复制范围可能不同

Linux v5.14 的 ovl\_copy\_up\_one() 是 copy-up 入口之一，围绕 lower 对象构造 upper 对象，处理元数据、数据以及 work 目录中的中间状态。读这段源码时，可以继续问：触发操作如何决定是否复制数据，为什么只看一次 chmod 不能认定整个文件内容都已复制？

metacopy 等特性允许先复制元数据，后续写数据时再完成相应工作。本课追加内容后确实形成了 upper 可写文件，但没有测大文件延迟、reflink 或元数据专用复制路径。

改一字节可能带来较大的 copy-up 成本，却不能推广成任何内核上的 chmod 都复制整文件。排查 upper 用量增长，应记录内核、挂载选项、上下层文件大小和实际用量变化。

2026-12-14 的 Linux 4.9 实录还留有一组 lower 10 字节、upper 32 字节的追加对照。它与本课 Linux 5.14 的字符串样本使用不同内容，不能把 10/32 字节当作当前 base/changed 的文件大小。

<a id="whiteout-隐藏名字不抹去旧层字节"></a>

### 删除名字，不会擦掉已有下层 blob

合并查询先看 upper，再按 lower 从左到右找可见项。whiteout 让查询逻辑遮住下层同名文件，不透明目录还能遮住更大范围。OverlayFS 运行时的标记和 OCI 镜像层归档格式不同，一个 0:0 文件不是可分发镜像层唯一的 whiteout 表示。

因此，在后续镜像层删除旧文件，一般不会抹去底层 blob 中已有的内容。反例是文件只在当前新层创建，又在这一层提交前清理，它可能根本不进入最终层。

容器内改写大文件导致 upper 增长时，可以评估持久卷或专用数据路径。迁移前需验证数据与停机语义，不直接修改运行时存储目录。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- lower-a
- lower-b
- upper
- work
- merged

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

当前空间已确认 lowerdir=B:A，读取程序也关闭旧 fd 并重新打开。A 的 same.txt 是 old，B 是 new，merged 却仍读到 old。哪个解释还符合这些条件？

1. 读取程序继续使用换序前打开的文件描述符
2. 当前空间仍使用换序前的 lowerdir=A:B
3. upper 中留有同名的旧文件

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

upper 优先于全部 lower，留有同名旧文件时，重新打开仍可能读到 old，下一步就查 upper 的对象与内容。旧 fd 确实能维持旧对象，但这里已经关闭并重开。实际挂载参数也确认是 B:A，因而不再采用未换序的解释。whiteout 通常让名字不可见，无法单独解释仍能读出 old 文本。

</details>

## 独立复现与预检

在项目根目录用 Python 3 只读回放公开测量。真实复现需在独立可丢弃 Linux 上先审阅固定包，具备 root、受限 cgroup 和支持 OverlayFS 的文件系统。upper/work 位于同一文件系统，全部目录都不能指向运行时已有存储。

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

预期与验证：回放可看到层序从 A 换到 B、lower 内容不变、upper 与 merged 出现追加结果、删除仅遮住下层名字，最后完成卸载。全包默认只预览。真实执行按 README，文件固定，每文件最多 16 MiB，外层总时限 180 秒。


## 清理

回放没有写入。真实脚本先卸载私有挂载、确认受控组为空，再回收本次唯一目录。卸载失败就停止删除并保留定位信息。

## 关联实测

- [改了 merged，lower 里还剩什么](observation-linux-overlay-copy.md)：本内核把 whiteout 表示为 0:0 字符设备，本次没有核验其他表示。元数据 copy-up、大文件性能与镜像导出也未测试。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：层序、追加、whiteout、恢复和卸载读数来自 2026-12-15 实测，完整版本见实测环境。宿主 PID 与 Namespace inode 以相等关系公开，数值保留，目录与变量由 linux-lab.py 创建。

12 层挂载及 10/32 字节文件对照取自 2026-12-14 实录，原实验期为 2026-12-11 至 2026-12-14，未在 2026-12-15 重采。历史环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。进程、路径与 Namespace 标识采用中性名称或相等关系。跨版本的元数据复制行为是原理说明，未纳入这组实测。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3

- [OverlayFS 官方文档](<https://docs.kernel.org/filesystems/overlayfs.html>)
- [Linux v5.14 ovl\_copy\_up\_one](<https://github.com/torvalds/linux/blob/v5.14/fs/overlayfs/copy_up.c#L868>)
- [OCI 镜像层与 whiteout](<https://github.com/opencontainers/image-spec/blob/v1.1.1/layer.md>)

</details>

## 关联课程与演练

- [换了根目录，程序靠什么运行？](root-switch.md)
- [挂载隔离之后，还要查传播方向](mount-propagation.md)
- [文件写了 80 MiB，内存只限 50 MiB](page-cache.md)

上一篇：[一个进程，占了几个任务名额](pids-limit.md) · 下一篇：[换了根目录，程序靠什么运行？](root-switch.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
