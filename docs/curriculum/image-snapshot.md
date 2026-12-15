# 镜像层如何变成可挂载的快照？

顺着 index、manifest、blob 与快照追踪「下载完却启动不了」的不同断点。

从手工容器到容器网络 · 第 4 项 · 预计 26 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/image-snapshot) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：索引
- 1：manifest
- 2：blob
- 3：快照
- 4：rootfs

## 本课问题

镜像摘要都在 content store 中，为什么仍可能没有可用的容器根文件系统？

## 步骤 1：选择平台

先确定本机真正要消费哪一份 manifest。

### 先预测

amd64 节点仅缓存 arm64 manifest 和全部层，哪项启动判断更合理？

1. 缓存齐备即可执行，由内核转换架构
2. 平台只用于索引，解包后即可运行
3. 能否执行还取决于平台或仿真支持

### 操作

```bash
uname -m
ctr -n "$CTRD_NS" content get "$INDEX_DIGEST"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：index.manifests 有 linux/amd64 与 linux/arm64 两项；当前节点为 x86_64，选择 linux/amd64 descriptor。
```

tag 是可变引用；digest 识别内容。index 按 platform 指向平台 manifest，manifest 再指向 config 和 layers。amd64 与 x86\_64 是这里的命名映射，不能把 index 的摘要当作任一子 manifest 的摘要。

答案：第 3 项。

blob 齐备只证明缓存内容存在。正常 exec 不会转换指令集；若有明确注册的仿真支持，要另核对该能力及其限制。平台选择与解包成功也分属两个阶段。

</details>

## 步骤 2：读清描述符

用字段定位损坏或缺失对象，而不是按镜像名猜目录。

### 操作

```bash
ctr -n "$CTRD_NS" content get "$MANIFEST_DIGEST"
ctr -n "$CTRD_NS" content get "$CONFIG_DIGEST"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：manifest.config 指向配置 blob，layers 按应用顺序列出压缩层；config.rootfs.diff_ids 列出解压流摘要。
```

descriptor 包含 mediaType、digest、size。分发层的 digest 常针对压缩字节，DiffID 针对未压缩层流。相同文件树采用不同压缩方式，blob digest 可以不同。不要用两个不同对象的摘要不相等判断内容损坏。

</details>

## 步骤 3：检查下载状态

把 content store 当作寻址字节库来检查。

### 操作

```bash
ctr -n "$CTRD_NS" content ls
ctr -n "$CTRD_NS" images check
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：所需 manifest/config/layers 均 complete；镜像检查仍显示未 unpack 或指定 snapshotter 下未准备。
```

完整下载回答 blob 是否齐备。containerd 的镜像引用、内容引用关系、租约与垃圾回收决定哪些 blob 被保留；磁盘上看见一堆 sha256 文件不代表当前 namespace 的镜像可用。避免直接删除 content store 文件来清理空间。

</details>

## 步骤 4：检查文件系统阶段

定位层应用与 snapshotter 的失败。

### 操作

```bash
ctr -n "$CTRD_NS" snapshots --snapshotter overlayfs ls
ctr -n "$CTRD_NS" containers info "$OWN_ID"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：目标镜像 blob 已齐，但层应用报 no space left on device；目标 committed snapshot 不完整，无法准备 active snapshot。
```

snapshotter 提供 Prepare、Commit 等操作；diff applier 将层应用到可写快照后再提交。OverlayFS 是一种实现，不是 OCI 要求的唯一格式。空间、inode、文件系统特性、权限或损坏层都可在 unpack 阶段失败；重拉相同 blob 未必改变结果。

</details>

## 步骤 5：追到容器写入

把镜像只读层与每个运行实例的修改分开。

### 操作

```bash
# 阅读同一镜像的两个容器信息及各自 rootfs 挂载
ctr -n "$CTRD_NS" containers info "$OWN_A"
ctr -n "$CTRD_NS" containers info "$OWN_B"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：两者使用相同镜像与父 committed snapshots，各有不同 active snapshot key；A 修改 /etc/demo 后，B 仍读到原内容。
```

活动快照提供各实例可写视图。重新创建容器、复用既有容器、挂入外部卷的语义不同。为判断数据去向，要同时查 Container 的 snapshot 关联与进程 mountinfo；「镜像相同」无法回答运行中写入是否共享。

</details>

## 原理深读

### 摘要沿哪种字节计算

OCI image-spec v1.1.1 的 index 与 manifest 使用 descriptor 构成有向内容图。config 的 rootfs.diff\_ids 记录按顺序解压后的层标识；containerd 还使用层链关联区分不同父链上的同层。压缩 blob、解压层流、合并文件树和运行时 writable snapshot 是四种对象。排障先标明对象及命名空间、平台、snapshotter，再比较摘要或键，避免把一种标识当成另一种路径。

### 下载、解包与运行的边界

containerd v1.7.29 的 content-flow 文档将下载内容、解包成 committed snapshots、为容器准备 active snapshot 分开。远程或惰性 snapshotter 可以采用不同取数策略，不能把 overlayfs 的提前解包顺序推广到所有插件。即使根文件系统已准备，runc create/start 仍可能因 cgroup、挂载、执行依赖失败。观察一个阶段通过，只能缩小检查范围；镜像缓存正常不等于 CRI CreateContainer 或应用请求成功。

## 迁移练习

两个容器引用相同镜像；A 在根目录写文件后，B 看不见。哪项观察最有助于判断这是预期行为？

1. 核对快照与目标路径的挂载来源
2. 核对 tag 与 index 的平台描述符
3. 核对 cgroup 路径与资源控制文件
4. 核对 UID 与目标目录的读写权限

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

相同镜像通常有独立 active snapshot，但共享卷可以覆盖目标路径。快照与实际挂载能直接解释写入是否共享；tag/平台主要解释初始内容，UID 和权限主要解释访问失败。

</details>

## 独立复现与预检

本课终端是教学推演，未运行镜像拉取或解包实验。可在获准的独立 containerd 测试环境只读核对自有预缓存镜像；确认逻辑 namespace 和 snapshotter，缺镜像即停止，不拉取或清理共享内容。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
ctr version
ctr -n "$CTRD_NS" images check
ctr -n "$CTRD_NS" content get "$OWN_MANIFEST_DIGEST"
ctr -n "$CTRD_NS" snapshots --snapshotter "$SNAPSHOTTER" ls
```

预期与验证：能从 descriptor 追到 config 与层，分清 content complete、unpack 和 active snapshot；命令字段按本机版本核对，本课没有现场数值。

## 清理

只读检查不创建资源，无需清理。不要手工删除 blob、snapshot 目录或其他容器引用；若另建实验，使用管理器和独立 namespace 回收其自有引用。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：字段与阶段按 OCI image-spec v1.1.1、containerd v1.7.29 阅读。平台、unpack 失败与双容器写入为教学推演，未执行下载、解包或 snapshot 创建。

- [opencontainers/image-spec v1.1.1: image-index.md](<https://raw.githubusercontent.com/opencontainers/image-spec/v1.1.1/image-index.md>)
- [opencontainers/image-spec v1.1.1: manifest.md](<https://raw.githubusercontent.com/opencontainers/image-spec/v1.1.1/manifest.md>)
- [opencontainers/image-spec v1.1.1: config.md](<https://raw.githubusercontent.com/opencontainers/image-spec/v1.1.1/config.md>)
- [containerd/containerd v1.7.29: docs/content-flow.md](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/docs/content-flow.md>)
- [containerd/containerd v1.7.29: containers/containers.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/containers/containers.go>)

## 关联课程与演练

- [oci-bundle](oci-bundle.md)
- [overlay-copy](overlay-copy.md)
- [volume-mount](volume-mount.md)
- [pull-fail](pull-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
