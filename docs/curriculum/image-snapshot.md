<a id="镜像层如何变成可挂载的快照"></a>

# 镜像下载完了，根目录在哪？

从平台 manifest 追到 blob、解包和快照，逐段检查镜像内容什么时候才成为容器能挂载的文件系统。

## 本课问题

所需镜像内容已经放进 content store，为什么还可能没有可供容器使用的根文件系统？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/image-snapshot) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1选择平台"></a>

## 步骤 1：先选对节点平台

先确定节点要用哪一份 manifest，再查后面的配置和层，避免沿着错误平台一直查下去。

### 先预测

一台 amd64 节点只缓存了 arm64 manifest 及其全部层。现在能否运行这份程序，应怎样判断？

1. 内容已经齐全，内核会转换指令集
2. 平台只影响索引，解包后便能执行
3. 还要确认平台兼容性或仿真支持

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

tag 是可变引用，digest 标识具体内容。index 根据 platform 指向对应 manifest，manifest 再引用 config 和 layers。这里 x86\_64 对应 OCI 的 amd64，但 index 与它指向的子 manifest 仍是不同对象，不能混用摘要。

答案：第 3 项。

blob 齐全只证明所需缓存存在，普通 exec 不会转换指令集。如果环境明确注册了仿真能力，还要另查仿真支持和限制。选到平台内容与完成解包，也不能当作同一个阶段。

</details>

<a id="步骤-2读清描述符"></a>

## 步骤 2：看 descriptor 指向什么

用 mediaType、digest 和 size 找到待检查的具体对象，不按镜像名字猜它的存储目录。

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

descriptor 带有 mediaType、digest、size。分发层的 digest 常按压缩字节计算，config.rootfs.diff\_ids 中的 DiffID 则按未压缩层流计算。文件树相同，只换压缩方式，blob digest 也可能变化。先确认比较的是同一种对象，再判断摘要差异是否意味着损坏。

</details>

<a id="步骤-3检查下载状态"></a>

## 步骤 3：下载完整，还要查解包状态

先只回答 content store 里的字节是否齐备，把文件系统准备留给下一项检查。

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

content complete 说明所需 blob 下载完整。哪些 blob 会保留，还取决于 containerd 的镜像引用、内容引用关系、租约与垃圾回收。磁盘上有 sha256 文件，不代表当前逻辑 namespace 的镜像就可用。清理空间时，不要直接删除 content store 内的文件。

</details>

<a id="步骤-4检查文件系统阶段"></a>

## 步骤 4：到 snapshotter 查层应用

内容齐备后，继续找层应用与快照准备是否失败，以及失败停在哪一步。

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

snapshotter 提供 Prepare、Commit 等操作，diff applier 把层应用到可写快照，再提交。OverlayFS 只是其中一种实现，OCI 没有限定只能用它。解包仍可能受空间、inode、文件系统特性、权限或损坏层影响。如果问题就在这一阶段，重新拉取相同 blob 未必有用。

</details>

<a id="步骤-5追到容器写入"></a>

## 步骤 5：两个实例的写入落在哪里

把共同的镜像父层与各实例的可写视图区分开，再判断一份写入会不会被另一个实例看到。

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

active snapshot 给每个实例提供可写视图。重新创建容器、复用已有容器和挂入外部卷，会带来不同的数据表现。判断文件写到哪里，要同时查 Container 的 snapshot 关联和进程的 mountinfo，光知道镜像相同还不够。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="摘要沿哪种字节计算"></a>

### 先问清摘要计算的是哪份字节

OCI image-spec v1.1.1 的 index 和 manifest 用 descriptor 组成有向内容图，config.rootfs.diff\_ids 按顺序记录解压后的层标识。containerd 还会用层链关联，区分不同父链上的同一层。压缩 blob、未压缩层流、合并文件树、运行时 writable snapshot，分别是不同对象。比较摘要或键之前，先记清对象、逻辑 namespace、平台和 snapshotter，避免拿一种标识去找另一种对象的路径。

<a id="下载解包与运行的边界"></a>

### 解包成功后，还有哪些地方会失败

containerd v1.7.29 的 content-flow 文档分开描述下载内容、解包为 committed snapshots，以及为容器准备 active snapshot。overlayfs 会提前解包，远程或惰性 snapshotter 的取数策略可能不同，不能把一种插件的顺序套到所有实现上。根文件系统准备好后，runc create/start 还可能因 cgroup、挂载或执行依赖失败。一个阶段成功，可以帮助缩小排查范围，镜像缓存正常本身却不能证明 CRI CreateContainer 成功，更不能证明应用请求成功。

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

A、B 两个容器引用同一镜像。A 向根目录写入文件后，B 看不见。先查哪项，最有助于判断这是不是预期行为？

1. 两者的快照关联和目标路径挂载来源
2. 镜像 tag 和 index 中的平台描述符
3. 两者的 cgroup 路径和资源控制文件
4. 进程 UID 和目标目录的读写权限

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

同一镜像的容器通常各有 active snapshot，但目标路径也可能被共享卷覆盖。先查快照与实际挂载，就能判断写入是否应当共享。tag 和平台主要影响初始内容，UID 和权限主要用于解释访问失败。

</details>

## 独立复现与预检

本课终端内容均为教学推演，没有执行镜像拉取或解包。只读练习须使用已获准的独立 containerd 测试环境，且只检查自有预缓存镜像。先确认逻辑 namespace 与 snapshotter，缺镜像就停止，不拉取或清理共享内容。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
ctr version
ctr -n "$CTRD_NS" images check
ctr -n "$CTRD_NS" content get "$OWN_MANIFEST_DIGEST"
ctr -n "$CTRD_NS" snapshots --snapshotter "$SNAPSHOTTER" ls
```

预期与验证：沿 descriptor 找到 config 与层，再分别判断 content complete、unpack 和 active snapshot 的含义。命令字段要按本机版本核对，本课没有可比对的现场数值。


## 清理

只读检查不会创建资源，无需清理。不要手工删除 blob、snapshot 目录或其他容器的引用。如果另行创建实验对象，用管理器在独立 namespace 中回收本次自有引用。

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

- [从一个程序装出 OCI Bundle](oci-bundle.md)
- [从 merged 改文件，upper 里留下了什么](overlay-copy.md)
- [容器换了，文件该到哪里找？](volume-mount.md)
- [同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md)

上一篇：[沿 Task PID 找到父 shim](shim-task.md) · 下一篇：[先有 sandbox，再启动业务容器](cri-sandbox.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
