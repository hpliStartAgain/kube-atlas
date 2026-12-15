<a id="容器重启后哪些文件能留下"></a>

# 容器换了，文件该到哪里找？

先查同一路径实际挂载的是什么，再对照容器 ID、Pod UID 与卷的归属，判断文件的保存范围。

## 本课问题

应用换了实例，同一路径下的文件却有时还在、有时不见。怎样区分根层、卷和对象替换带来的变化？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/volume-mount) · 约 27 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先看路径来源"></a>

## 步骤 1：先查 /data 的实际挂载

把 Pod 配置与容器内 mountinfo 对照，确定这个路径此刻指向哪个存储对象。

### 先预测

镜像原有 /data/default.txt，给 /data 挂上空卷后，容器却看不到这个文件。怎样解释？

1. 可写层已经删除了镜像原文件
2. 挂载后此路径改为显示卷的内容
3. kubelet 把镜像原文件迁移到了卷里

### 操作

```bash
kubectl -n "$NS" get pod "$OWN_POD" -o yaml
# 读取同一容器内 /proc/self/mountinfo
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：镜像原含 /data/default.txt；运行配置将 emptyDir 挂到 /data，容器内最初看到空目录。
```

本例将 emptyDir 挂到 /data，路径查找便进入卷的视图，不需要先删除镜像内文件。先读 volumeMounts 的 name、mountPath、readOnly、subPath，再找 volumes 中对应的类型。mountinfo 可以核对当前挂载点与文件系统来源，光看镜像层列表还不能判断 /data 实际落在哪。

答案：第 2 项。

挂载改变路径解析，原文件仍在镜像下层。OverlayFS 的 whiteout 才涉及删除语义，kubelet 也不会因此自动把任意镜像目录复制进 emptyDir。确实需要复制时，要安排明确的初始化动作。

</details>

<a id="步骤-2比较两种写入"></a>

## 步骤 2：给两次写入分别找归属

根层路径和挂载内路径各留一个标记，再看它们属于哪个对象。

### 操作

```bash
# 仅在自有可丢弃实验中记录两个路径
# /tmp/root-marker：未挂卷的根层路径
# /data/volume-marker：emptyDir 挂载内路径
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：本次写入分别进入容器 active snapshot 与 Pod 卷；两个文件名相近，所有者和生命周期不同。
```

重建容器通常会使用新的可写层，不能依靠根层文件保证 Kubernetes 数据持久性。卷把数据与单个容器实例分开，但能否跨 Pod 保留还得看卷类型。readOnlyRootFilesystem 约束根文件系统，不会自动把所有 volumeMounts 也设成只读。

</details>

<a id="步骤-3只替换容器"></a>

## 步骤 3：记录 Pod UID 不变时的替换

本步只比较同一 Pod 下业务容器实例改变的情况，先把替换范围限定清楚。

### 操作

```bash
# 阅读替换前后 Pod UID、容器 ID、restartCount 与文件检查结果
kubectl -n "$NS" get pod "$OWN_POD" -o json
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：Pod UID 相同，容器 ID 改变；根层 marker 不再保证存在；同一 emptyDir 的 volume-marker 仍在。
```

普通应用崩溃后，kubelet 重建业务容器，不要求同时重建 Pod 卷。如果 Pod UID 也变了，就已经是 Pod 替换，不能把两种事件都用重启一词解释。前后检查文件时，还要确认挂载路径没有改变。

</details>

<a id="步骤-4再替换-pod"></a>

## 步骤 4：再看换成新 Pod UID 的情况

把新旧 UID、emptyDir 和 PVC 引用放在一起读，检查这次是否仍在使用原存储。

### 操作

```bash
# 阅读新旧 Pod 的 UID、volumes 与 PVC claimName
# 不在真实集群中为本课删除 Pod
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：新 Pod UID；新 emptyDir 初始为空。新 Pod 引用仍绑定的同一 PVC 时，数据可继续存在，前提是卷仍在且挂载成功。
```

emptyDir 跟随 Pod 生命周期，即使新 Pod 仍在同一节点，也不能按旧目录名期待找回它。PVC 的数据保存还依赖声明与后端存储的生命周期、访问模式、拓扑及回收策略。新 Pod 已 Running，不代表其中的数据已经验过。

</details>

<a id="步骤-5核对退出后的归属"></a>

## 步骤 5：分开查卸载与后端回收

进程结束后，继续看卷和来源目录归谁管理，别把一次卸载等同于数据删除。

### 操作

```bash
kubectl -n "$NS" get pvc "$OWN_CLAIM" -o yaml
kubectl get pv "$OWN_PV" -o yaml
# 只读检查 reclaimPolicy、claimRef 与挂载事件
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：Retain 与 Delete 对释放后的回收有不同含义；卸载容器 bind mount 本身不删除其来源目录。
```

bind 是挂载机制，不决定数据保存策略。hostPath 使用节点上的来源，带有节点依赖与权限风险，PVC 则由控制面和 CSI 等组件管理。验证保存范围前，先查所有权、备份、回收策略和读写证据，不要用删除声明或后端目录来试验。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="挂载引用与文件视图"></a>

### 路径查找遇到挂载点时发生什么

Linux 进程沿挂载树解析路径。bind mount 把已有目录或文件呈现在另一挂载点，mount namespace 决定可见挂载，OverlayFS 提供根层合并视图，卷还可覆盖其中的子路径。排查时要一起看 source、mountPath、subPath 和实际 mountinfo。unlink 文件、卸载挂载、删除容器快照、删除远端卷，操作的是不同对象。来源目录还在而容器路径看不到，可能只是没有挂载或挂载失败。

<a id="按身份定义生命周期"></a>

### 先用身份说清是哪一种重启

本课把容器重启限定为同一 Pod UID 下业务容器实例的替换，把 Pod 替换限定为出现新 UID。Kubernetes v1.34 的卷文档说明，emptyDir 在容器崩溃后保留，Pod 生命周期结束后则不提供持久保留保证。PVC 表达持久卷请求，数据还受 PV 回收策略与后端保留、快照、备份影响。emptyDir.medium=Memory 使用内存型文件系统，写入占用相应内存资源，分析 OOM 时也不能因为它名为卷就忽略。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 镜像 | 这条路径的初始内容在哪 |
| 可写层 | 写入实际改变哪个对象 |
| 挂载点 | 挂载覆盖了哪个路径 |
| 卷 | 前后使用的后端是否相同 |
| Pod | 这次替换改变了哪种身份 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

应用容器 ID 变了，/data 中的文件也没了。先查哪组信息，能区分容器重建和 Pod 替换的影响？

1. 镜像 tag、应用版本和启动参数
2. 节点空闲磁盘、inode 和目录权限
3. CPU limit、重启间隔和探针参数
4. Pod UID、卷类型和实际挂载来源

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

先用新旧 Pod UID 判断是哪种替换，再用卷类型和实际挂载确定文件所在对象。磁盘与权限适合检查写入失败，镜像和启动参数适合解释初始内容变化，本题先要确认身份与保存范围。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

只换容器或换成新 Pod，原文件还会在哪里？

标记文件已经写入卷并读回，挂载路径保持不变，替换后没有初始化复制或应用再写入。同一 PVC 持续绑定同一 PV，后端数据保留且挂载成功。

| 组别 | 卷类型 | 生命周期事件 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | emptyDir | 仅重建容器 | 仍能读到原 Pod 卷内文件 | 容器实例换了，Pod UID 没变，同一 emptyDir 不会因业务容器崩溃重建而重新初始化。 | 对照 Pod UID、容器 ID、卷名和实际挂载，然后读回文件内容。 |
| B | emptyDir | 换为新 Pod UID | 新的 emptyDir 中没有原文件 | 新 Pod UID 开始新的临时卷生命周期。节点相同或目录名相似，都不能让旧 emptyDir 成为数据保存保证。 | 比较前后 Pod UID 和 emptyDir 来源，确定读的是新卷还是原 Pod 的卷。 |
| C | 同一 PVC | 仅重建容器 | 仍能读到原 PVC 后端文件 | 容器重建没有改变持续绑定的外部卷。仍需实际读回数据，不能只凭容器运行状态判断文件存在。 | 核对同一 PVC、PV 与挂载来源，再比较文件内容和容器实例。 |
| D | 同一 PVC | 换为新 Pod UID | 新 Pod 读到同一后端的文件 | 这里保持同一 PVC、PV 和后端数据，且重新挂载成功。文件能留下取决于卷生命周期，而不是前后路径名称相同。 | 检查新 Pod 的 claimName、PV 身份与实际读写结果，不能只看 Running。 |

</details>

## 独立复现与预检

本课文件与生命周期场景都是教学推演，没有执行容器重建、Pod 替换或 PVC 实验。可以离线读自有的脱敏 Pod YAML，也可以在已获准的教学 Pod 内只读 mountinfo。只查询自有对象，缺少权限、卷归属或后端保留信息时停止。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl -n "$NS" get pod "$OWN_POD" -o yaml
# 已获准的自有容器内：cat /proc/self/mountinfo
kubectl -n "$NS" get pvc "$OWN_CLAIM" -o yaml
```

预期与验证：将待查路径逐个归到根层或具体卷，再结合 Pod UID、容器 ID 和卷类型说明保存范围。是否持久保留，还要联系后端条件与实际读写结果。


## 清理

只读查询不需要回收，离线阅读也不会创建 PVC。另建临时存储实验时，先按精确身份结束自有 Pod，再查卸载和 PV 回收策略。备份与后端归属尚未确认前，不删除 PVC、PV 或来源目录。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：机制依据 Kubernetes release-1.34 的卷和持久卷文档，以及 OCI、containerd 固定版本解释。文件覆盖、容器重建、Pod 替换、bind 与 PVC 都是教学对照，没有执行持久性实验。

内容修订：1。

- [kubernetes/website release-1.34: content/en/docs/concepts/storage/volumes.md](<https://raw.githubusercontent.com/kubernetes/website/release-1.34/content/en/docs/concepts/storage/volumes.md>)
- [kubernetes/website release-1.34: content/en/docs/concepts/storage/persistent-volumes.md](<https://raw.githubusercontent.com/kubernetes/website/release-1.34/content/en/docs/concepts/storage/persistent-volumes.md>)
- [opencontainers/runtime-spec v1.2.1: config.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/config.md>)
- [containerd/containerd v1.7.29: docs/content-flow.md](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/docs/content-flow.md>)

</details>

## 关联课程与演练

- [镜像下载完了，根目录在哪？](image-snapshot.md)
- [从 PVC 追到容器里的 /data](pvc-csi.md)
- [挂载隔离之后，还要查传播方向](mount-propagation.md)
- [wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)

上一篇：[小包能过，大请求卡在哪？](vxlan-mtu.md) · 下一篇：[apply 成功后，Pod 还在等谁？](pod-journey.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
