<a id="镜像层如何变成可挂载的快照"></a>

# 镜像都拉完了，容器的根目录在哪？

从平台 manifest 一路追到 blob、解包和快照，看镜像内容走到哪一步，才成为容器能挂上的文件系统。

## 本课问题

content store 里该有的都有了，为什么容器还是可能拿不到根文件系统？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/image-snapshot) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1选择平台"></a>

## 步骤 1：先挑对节点的平台

先定下节点该用哪一份 manifest，再往下查配置和层，免得顺着错的平台查了半天。

### 先预测

一台 amd64 节点只缓存了 arm64 的 manifest 和它的全部层。这个程序现在能不能跑，怎么判断？

1. 内容都齐了，内核会转换指令集
2. 平台只影响索引，解包后就能执行
3. 还得看平台兼容性或有没有仿真支持

### 操作

```bash
uname -m
ctr -n "$CTRD_NS" content get "$INDEX_DIGEST"
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：index.manifests 有 linux/amd64 与 linux/arm64 两项；当前节点为 x86_64，选择 linux/amd64 descriptor。
```

index 里有 linux/amd64 和 linux/arm64 两项，这台节点是 x86\_64，就选 linux/amd64 那个 descriptor。x86\_64 在 OCI 里叫 amd64。

tag 是可以改指向的名字，digest 才标识具体内容。index 按 platform 指向对应的 manifest，manifest 再引用 config 和 layers。index 和它指向的子 manifest 是两个对象，摘要别混着用。

答案：第 3 项。

blob 齐了只说明缓存里有东西，普通的 exec 不会帮你转指令集。环境里明确注册了仿真能力的话，再去看仿真支持到什么程度、有什么限制。

「解包后就能执行」是把挑平台和解包当成了一件事，其实选到哪份平台内容在前，解包在后，两步各管各的。

</details>

<a id="步骤-2读清描述符"></a>

## 步骤 2：descriptor 到底指着什么

用 mediaType、digest 和 size 找到要查的那个具体对象，别按镜像名去猜存储目录。

### 操作

```bash
ctr -n "$CTRD_NS" content get "$MANIFEST_DIGEST"
ctr -n "$CTRD_NS" content get "$CONFIG_DIGEST"
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：manifest.config 指向配置 blob，layers 按应用顺序列出压缩层；config.rootfs.diff_ids 列出解压流摘要。
```

每个 descriptor 都带 mediaType、digest、size。manifest.config 指向配置 blob，layers 按应用顺序列出压缩过的层，config.rootfs.diff\_ids 列的是解压后层流的摘要。

两种摘要算的不是同一份字节。分发用的层 digest 一般按压缩后的字节算，DiffID 按没压缩的层流算。文件树一模一样，只换个压缩方式，blob digest 就可能变。先看清比的是不是同一种对象，再说摘要对不上是不是坏了。

</details>

<a id="步骤-3检查下载状态"></a>

## 步骤 3：下载完整了，解包是另一回事

这一步只问 content store 里的字节齐不齐，文件系统准备留到下一步看。

### 操作

```bash
ctr -n "$CTRD_NS" content ls
ctr -n "$CTRD_NS" images check
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：所需 manifest/config/layers 均 complete；镜像检查仍显示未 unpack 或指定 snapshotter 下未准备。
```

manifest、config、layers 全是 complete，镜像检查却显示还没 unpack，或者在指定的 snapshotter 下还没准备好。字节下载齐了，根目录还没有。

哪些 blob 会留着，还看 containerd 的镜像引用、内容引用关系、租约和垃圾回收。磁盘上有个 sha256 文件，不代表当前逻辑 namespace 里这个镜像就能用。清空间时，别直接去删 content store 里的文件。

</details>

<a id="步骤-4检查文件系统阶段"></a>

## 步骤 4：到 snapshotter 那边看层是怎么叠上去的

内容齐了，接着看层应用和快照准备有没有失败、停在了哪一步。

### 操作

```bash
ctr -n "$CTRD_NS" snapshots --snapshotter overlayfs ls
ctr -n "$CTRD_NS" containers info "$OWN_ID"
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：目标镜像 blob 已齐，但层应用报 no space left on device；目标 committed snapshot 不完整，无法准备 active snapshot。
```

blob 都在，层应用却报 no space left on device，目标的 committed snapshot 不完整，active snapshot 也就准备不出来。

snapshotter 提供 Prepare、Commit 这类操作，diff applier 把层应用到一个可写快照上再提交。解包这一步会被空间、inode、文件系统特性、权限或者坏层卡住。问题就出在这一步的话，把同样的 blob 再拉一遍多半没用。

</details>

<details>
<summary>补充说明</summary>

OverlayFS 只是 snapshotter 的一种实现，OCI 没规定只能用它。

</details>

<a id="步骤-5追到容器写入"></a>

## 步骤 5：两个实例，写入各落在哪

把共用的镜像父层和每个实例自己的可写视图分开，再判断一边写的另一边看不看得见。

### 操作

```bash
# 阅读同一镜像的两个容器信息及各自 rootfs 挂载
ctr -n "$CTRD_NS" containers info "$OWN_A"
ctr -n "$CTRD_NS" containers info "$OWN_B"
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：两者使用相同镜像与父 committed snapshots，各有不同 active snapshot key；A 修改 /etc/demo 后，B 仍读到原内容。
```

两个容器用的是同一个镜像、同一串父 committed snapshot，可各有各的 active snapshot key。A 改了 /etc/demo，B 读到的还是原来的。active snapshot 就是给每个实例一份自己的可写视图。

重建容器、复用已有容器、挂外部卷，数据表现都不一样。想知道文件写到了哪儿，要同时看 Container 关联的 snapshot 和进程的 mountinfo，光知道镜像相同不够。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="摘要沿哪种字节计算"></a>

### 摘要是对哪份字节算的，先问清楚

OCI image-spec v1.1.1 的 index 和 manifest 用 descriptor 连成一张有向的内容图，config.rootfs.diff\_ids 按顺序记着解压后的层标识。containerd 还用层链来关联，区分不同父链上的同一层。

压缩的 blob、没压缩的层流、合并后的文件树、运行时的 writable snapshot，是四种不同的对象。比摘要或者键之前，先记清楚是哪个对象、哪个逻辑 namespace、哪个平台、哪个 snapshotter，别拿一种标识去找另一种对象的路径。

<a id="下载解包与运行的边界"></a>

### 解包成功以后，还会在哪儿失败

containerd v1.7.29 的 content-flow 文档把三件事分开讲：下载内容，解包成 committed snapshot，为容器准备 active snapshot。overlayfs 会提前解包，远程或惰性的 snapshotter 取数据的策略可能不一样，一种插件的顺序别套到所有实现上。

根文件系统准备好以后，runc create/start 还可能因为 cgroup、挂载或执行依赖失败。一个阶段成功能帮你缩小范围，可镜像缓存正常，不等于 CRI CreateContainer 成功，更不等于应用请求成功。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- 索引
- manifest
- blob
- 快照
- rootfs

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

A、B 两个容器用同一个镜像。A 往根目录写了个文件，B 看不见。先查哪项，最能判断这是不是本来就该这样？

1. 两者的快照关联和目标路径的挂载来源
2. 镜像 tag 和 index 里的平台描述符
3. 两者的 cgroup 路径和资源控制文件
4. 进程 UID 和目标目录的读写权限

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

同一个镜像的容器一般各有一份 active snapshot，看不见是正常的。但目标路径也可能被一个共享卷盖住，那就该看得见了。先查快照和实际挂载，就知道这次写入该不该共享。

UID 和权限常被当成第一嫌疑，可它们解释的是访问失败，这里 A 写成功了。tag 和平台影响的是初始内容，cgroup 管的是资源，都跟写入落在哪儿无关。

</details>

## 独立复现与预检

本课终端里的内容都是教学推演，没有真的拉镜像或解包。只读练习要用获准的独立 containerd 测试环境，只看自己预先缓存的镜像。先弄清逻辑 namespace 和 snapshotter，缺镜像就停，别去拉取或清理共享内容。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
ctr version
ctr -n "$CTRD_NS" images check
ctr -n "$CTRD_NS" content get "$OWN_MANIFEST_DIGEST"
ctr -n "$CTRD_NS" snapshots --snapshotter "$SNAPSHOTTER" ls
```

预期与验证：顺着 descriptor 找到 config 和层，再分别说清 content complete、unpack 和 active snapshot 各是什么意思。命令字段按本机版本来看，本课没有可以比对的现场数值。


## 清理

只读检查不建资源，不用清。别手工删 blob、snapshot 目录或者别的容器的引用。要是另外建了实验对象，用管理器在独立 namespace 里回收本次自己的引用。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：字段与阶段依据 OCI image-spec v1.1.1、containerd v1.7.29 解释。平台选择、解包失败和双容器写入均为教学推演，本课没有执行下载、解包或创建 snapshot。

内容修订：1。

- [opencontainers/image-spec v1.1.1: image-index.md](<https://raw.githubusercontent.com/opencontainers/image-spec/v1.1.1/image-index.md>)
- [opencontainers/image-spec v1.1.1: manifest.md](<https://raw.githubusercontent.com/opencontainers/image-spec/v1.1.1/manifest.md>)
- [opencontainers/image-spec v1.1.1: config.md](<https://raw.githubusercontent.com/opencontainers/image-spec/v1.1.1/config.md>)
- [containerd/containerd v1.7.29: docs/content-flow.md](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/docs/content-flow.md>)
- [containerd/containerd v1.7.29: containers/containers.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/containers/containers.go>)

</details>

## 关联课程与演练

- [没有镜像，只有一个程序，能让 runc 跑起来吗？](oci-bundle.md)
- [从 merged 改文件，upper 里留下了什么？](overlay-copy.md)
- [容器重启以后，/data 里的文件有时还在、有时没了](volume-mount.md)
- [同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md)

上一篇：[容器配置查得到，Task 列表里却没有它](shim-task.md) · 下一篇：[业务容器重启了，Pod 的 IP 为什么没变？](cri-sandbox.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
