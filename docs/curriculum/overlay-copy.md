<a id="改写与删除最终落在哪一层"></a>

# 从 merged 改文件，upper 里留下了什么？

自己搭一套 OverlayFS，两层 lower 里放同名文件，upper 一开始是空的。追加、删除、再重建，每做一步就去 lower、upper、merged 各看一眼。

## 本课问题

容器里改了镜像自带的配置，换个新容器又变回原样。改动到底落在了哪儿，镜像那层动没动？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/overlay-copy) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1拆开现有挂载参数"></a>

## 步骤 1：一个容器的根目录，是四个目录拼起来的

先在一台老机器上只读地看一眼现成容器的 overlay 挂载参数，把几个目录认清楚。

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

lowerdir 是镜像的各层，只读，这个容器有 12 层，换个镜像就是另一个数。upperdir 收这个容器自己的改动，workdir 是内核搬东西时用的中转站。应用只从 merged 进出，看到的是几层叠起来的结果。

这些目录归运行时管，看看可以。后面动手的实验一律另起目录，别往这里写。

证据说明：2026-12-14，Linux 4.9 / Docker 18.06.3-ce 的只读挂载节选，路径已脱敏。

</details>

<a id="步骤-2固定两层顺序读取同名文件"></a>

## 步骤 2：两层都有 same.txt，读到的是谁的

自己挂一套，lower 按 A:B 的顺序排。读一次同名文件，顺手看看读完以后 upper 里多没多东西。

### 先预测

upper 现在是空的，base.txt 只在 lower-b 里，内容是 base。从 merged 往它后面追加一行 changed，三个地方会变成什么样？

1. lower 还是 base，upper 变成 base+changed
2. lower 变成 base+changed，upper 还是空的
3. lower 还是 base，只有 work 留下 base+changed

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

读到 A，也就是 lowerdir 里排在左边那层。左边的离 merged 更近，同名时它说了算。

读完以后 upper 里还是没有 base.txt。光读文件用不着往上抄，会不会 copy-up，要等下一步真写的时候看。

答案：第 1 项。

从 merged 写，内核先把 lower 的文件整份抄进 upper，再在抄本上追加，所以 lower 不变，upper 和 merged 都是新内容。

以为 lower 会被改，多半是把 merged 当成了 lower 的快捷方式，只有直接写 lower 目录才会动到它。work 听着像「写的地方」，其实只是内核搬运时的中转，数据不会停在那儿。有些版本只改元数据时可以只抄元数据，可这里改的是内容，这条路走不了。

证据说明：2026-12-15，私有 mount namespace 中的独占目录，先按 A:B 顺序挂载。

</details>

<details>
<summary>补充说明</summary>

upperWorkSameFilesystem=true 是在查 upper 和 work 是否在同一个文件系统上，内核要求两者在一起，底层文件系统本身也得满足 OverlayFS 的要求。work 开始时应为空，也不给应用写。命令里的目录和变量由固定脚本在私有 mount namespace 里准备。

</details>

<a id="步骤-3追加一行比较三个视图"></a>

## 步骤 3：追加一行，再看三个地方

往 merged 里的 base.txt 追加一行，然后分别去读 lower、upper 和 merged。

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

lower 里还是老样子，upper 多出了一份完整的文件。内核先把整个文件抄上来，再在抄本上改，这就是 copy-up。所以改大文件的一个字节，第一次也要付整个文件的代价。

线上见到某个容器的 upper 越长越大，先想想是不是有进程在改镜像里自带的大文件。

证据说明：同一 OverlayFS 样本，通过 merged 追加后的三个内容读回。

</details>

<details>
<summary>补充说明</summary>

只改元数据（比如 chmod）时，有些内核版本和挂载选项不会把数据也抄上来，见深读第一节。

</details>

<a id="步骤-4删除合并视图文件"></a>

## 步骤 4：删掉 gone.txt，lower 里那份还在吗

从 merged 删掉一个文件，再去 lower 和 upper 里找它，看删掉的是名字还是数据。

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

merged 里没了，lower 里那份原封不动。upper 里多了一个设备号 0:0 的字符设备，这就是 whiteout。它像一块挡板，告诉内核这个名字到这儿为止，别往下层找了。

所以在容器里删镜像自带的文件，镜像一个字节也不会少。

证据说明：同一样本删除后的存在性检查，whiteout 采用该环境的 0:0 字符设备表示。

</details>

<details>
<summary>补充说明</summary>

这台环境的 whiteout 是 0:0 字符设备。别的版本或挂载选项可能改用带 xattr 的标记，ls 里没看到字符设备，不代表删除没生效。别在正在用的 upper 里手工造标记；运行时导出镜像层时用的也是另一套 whiteout 格式。

</details>

<a id="步骤-5恢复内容并交换-lower-次序"></a>

## 步骤 5：把文件重建回来，再给两层 lower 换个位置

先把 gone.txt 照原样写回去，再卸载、把 lowerdir 改成 B:A 重新挂，看同名文件跟着谁走。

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

gone.txt 回来了，内容还是 keep lower。upper 里攒下的其他改动都还在，重建只管这一个名字。

换成 B:A 以后，same.txt 读到了 B。这是因为 upper 里没有 same.txt，才轮到 lower 的顺序做主。upper 里要是有一份，lower 怎么换，读到的都是 upper 那份。

证据说明：同一样本重建文件、卸载并改为 B:A 后的读回。

</details>

<a id="步骤-6先卸载再回读残留"></a>

## 步骤 6：卸载以后，三样东西各看一眼

删实验目录之前，看挂载卸掉没有、受控进程退干净没有、宿主上有没有留下相关挂载。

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

三项都干净。私有空间里的挂载卸掉了，受控组里没有进程，宿主上的相关挂载是 0 个。每一项都单独查过，谁也不顶替谁。

卸载失败就停手，把现场留着查。别拿一个递归删除把挂载残留糊过去。

证据说明：同一样本的私有卸载、空组与宿主相关挂载数检查。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="copy-up-的触发和数据复制范围"></a>

### 只改权限和改内容，抄上去的东西不一样多

Linux v5.14 里，ovl\_copy\_up\_one() 是 copy-up 的入口之一。它照着 lower 里的对象在 upper 造一个新的，元数据、数据，还有 work 目录里的中间状态都在这里处理。读这段源码时可以带着一个问题：是哪种操作决定了要不要抄数据？为什么看到一次 chmod 抄了东西，还不等于整个文件内容都抄上去了？

metacopy 这类特性允许先只抄元数据，等真要写数据时再补。本课追加了内容，upper 里确实出现了一份可写的完整文件。大文件的延迟、reflink、只抄元数据的那条路，这次都没测。

所以「改一个字节可能付出很大的 copy-up 代价」是对的，「任何内核上 chmod 都抄整个文件」就说过头了。线上查 upper 用量为什么涨，把内核版本、挂载选项、上下层文件大小和用量的实际变化都记下来，才有得比。

<a id="whiteout-隐藏名字不抹去旧层字节"></a>

### 删掉的是名字，镜像层里的数据还在

合并查找时先看 upper，再从左到右挨个看 lower。whiteout 让查找在这一层停下，遮住下层的同名文件；不透明目录能把一整个目录都遮住。运行时 OverlayFS 用的标记和 OCI 镜像层归档里的格式是两回事，0:0 文件只是其中一种表示。

这就是为什么在后面的镜像层里删掉前面层的大文件，前面那层 blob 里的内容一般还在。反过来，文件如果就是在当前这层创建的，又在这层提交前清掉了，它可能根本进不了最终的层。

容器里改大文件把 upper 撑大，可以考虑换成持久卷或专门的数据路径。迁移前先把数据和停机的影响验证清楚，别直接动运行时的存储目录。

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

已经查过，当前挂载是 lowerdir=B:A，读文件的程序也关掉旧 fd 重新打开了。A 里的 same.txt 是 old，B 里是 new，merged 读出来却还是 old。哪种解释还说得通？

1. 程序还在用换序之前打开的文件描述符
2. 挂载其实还是换序之前的 lowerdir=A:B
3. upper 里留着一份同名的旧文件

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

upper 压在所有 lower 上面。它里面要是有一份 same.txt，lower 怎么换序都轮不到，重新打开读到的还是 old，下一步就去 upper 里看这个文件。

旧 fd 确实会一直指着旧对象，很多人第一反应就是它，可题目里已经关掉重开了。挂载参数也查过，是 B:A。whiteout 只会让名字消失，解释不了还能读出 old。

</details>

## 独立复现与预检

在项目根目录用 Python 3 回放公开测量，只读。要在真机上复现，找一台用完就能丢的独立 Linux，先把固定包读一遍；需要 root、受限 cgroup 和支持 OverlayFS 的文件系统，upper 和 work 放在同一个文件系统上，所有目录都别指向运行时已有的存储。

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

预期与验证：回放里能看到层序从 A 换到 B、lower 内容没变、upper 和 merged 出现追加结果、删除只遮住了下层的名字，最后卸载完成。整个包默认只预览。真跑按 README 来，文件是固定的，每个最多 16 MiB，外层总时限 180 秒。


## 清理

回放不写任何东西。真实脚本先卸载私有挂载、看受控组已经空了，再回收本次的唯一目录。卸载失败就不删，留着现场。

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

- [文件就在新根里，execve 为什么报 ENOENT？](root-switch.md)
- [挂载表分开了，新挂载还会传过去吗？](mount-propagation.md)
- [内存只给 50 MiB，怎么写完了 80 MiB 的文件？](page-cache.md)

上一篇：[pids.max=5，为什么起不了五个子进程？](pids-limit.md) · 下一篇：[文件就在新根里，execve 为什么报 ENOENT？](root-switch.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
