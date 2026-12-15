# 容器重启后，哪些文件能留下？

通过实际挂载与对象身份判断根层、bind、emptyDir 与 PVC 的保存范围。

从手工容器到容器网络 · 第 11 项 · 预计 27 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/volume-mount) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 镜像 | 初始内容来自哪里 |
| 可写层 | 修改写入哪个对象 |
| 挂载点 | 实际挂载覆盖哪条路径 |
| 卷 | 后端身份是否一致 |
| Pod | 此次改变的是哪种身份 |

## 本课问题

容器重启或 Pod 被替换后，同一路径下的文件为什么会有不同结果？

## 步骤 1：先看路径来源

区分「路径相同」与「底层存储相同」。

### 先预测

将空卷挂到镜像已有文件的 /data，为什么 default.txt 不见了？

1. 可写层删除了镜像中的原文件
2. 挂载覆盖了原目录的可见视图
3. kubelet 将原文件迁移到卷内

### 操作

```bash
kubectl -n "$NS" get pod "$OWN_POD" -o yaml
# 读取同一容器内 /proc/self/mountinfo
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：镜像原含 /data/default.txt；运行配置将 emptyDir 挂到 /data，容器内最初看到空目录。
```

挂载覆盖该路径的可见视图，不需要删除镜像里的文件。先看 volumeMounts 的 name/mountPath/readOnly/subPath，再看 volumes 的实际类型。mountinfo 的挂载点与文件系统来源能证明当前视图；镜像层列表不能单独回答 /data 落在哪。

答案：第 2 项。

挂载改变路径解析，原镜像文件仍在下层。whiteout 是 OverlayFS 删除语义，kubelet 也不会据此把任意镜像目录自动复制到 emptyDir；需要复制时应有明确初始化动作。

</details>

## 步骤 2：比较两种写入

把可写层修改与卷修改放到不同对象上。

### 操作

```bash
# 仅在自有可丢弃实验中记录两个路径
# /tmp/root-marker：未挂卷的根层路径
# /data/volume-marker：emptyDir 挂载内路径
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：本次写入分别进入容器 active snapshot 与 Pod 卷；两个文件名相近，所有者和生命周期不同。
```

容器重建时通常使用新可写层，根层文件不可作为 Kubernetes 持久数据保证。卷让数据独立于单个容器实例；但是卷类型决定是否跨 Pod 存活。readOnlyRootFilesystem 不会自动让所有 volumeMounts 只读。

</details>

## 步骤 3：只替换容器

以 Pod UID 不变、容器 ID 改变定义本课的「重启」。

### 操作

```bash
# 阅读替换前后 Pod UID、容器 ID、restartCount 与文件检查结果
kubectl -n "$NS" get pod "$OWN_POD" -o json
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：Pod UID 相同，容器 ID 改变；根层 marker 不再保证存在；同一 emptyDir 的 volume-marker 仍在。
```

普通应用崩溃后 kubelet 重建容器，不要求重新创建 Pod 卷。若 Pod UID 也改变，这已经是 Pod 替换，不能把丢文件归因于同一种「重启」。容器重启前后的文件检查也要确认挂载路径没被修改。

</details>

## 步骤 4：再替换 Pod

用新 UID 区分 emptyDir 与外部持久存储。

### 操作

```bash
# 阅读新旧 Pod 的 UID、volumes 与 PVC claimName
# 不在真实集群中为本课删除 Pod
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：新 Pod UID；新 emptyDir 初始为空。新 Pod 引用仍绑定的同一 PVC 时，数据可继续存在，前提是卷仍在且挂载成功。
```

emptyDir 与 Pod 生命周期绑定，即使调度到同一节点也不能按旧目录名找回。PVC 持久性取决于声明和后端存储的生命周期、访问模式、拓扑与回收策略；新 Pod Running 不代表卷数据已验证。

</details>

## 步骤 5：核对退出后的归属

把进程回收、卸载与删除后端数据分开。

### 操作

```bash
kubectl -n "$NS" get pvc "$OWN_CLAIM" -o yaml
kubectl get pv "$OWN_PV" -o yaml
# 只读检查 reclaimPolicy、claimRef 与挂载事件
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：Retain 与 Delete 对释放后的回收有不同含义；卸载容器 bind mount 本身不删除其来源目录。
```

bind 是挂载机制，不是数据保存策略。hostPath 的来源在节点，具有节点依赖和权限风险；PVC 由控制面和 CSI 等组件管理。不要为了验证保存范围而删除声明或后端目录，应先核对所有权、备份、回收策略和读写证据。

</details>

## 原理深读

### 挂载引用与文件视图

Linux 进程沿挂载树解析路径。bind mount 把已有目录或文件暴露到另一挂载点，mount namespace 决定哪些挂载可见；OverlayFS 决定根层合并视图，卷可以覆盖根层中的某个子路径。source 路径、mountPath、subPath 和实际 mountinfo 要一起看。对文件执行 unlink、卸载挂载、删除容器快照和删除远端卷，作用对象不同。源目录仍在但容器路径不可见，可能只是未挂载或挂载失败。

### 按身份定义生命周期

本课将「容器重启」限定为同一 Pod UID 下业务容器实例替换，将「Pod 替换」限定为新 UID。Kubernetes v1.34 的卷文档说明 emptyDir 在容器崩溃后保留，Pod 生命周期结束则不能保留为持久保证；PVC 表达对持久卷的请求，数据还受 PV 回收策略和后端保留、快照、备份影响。emptyDir.medium=Memory 使用内存型文件系统，其写入会占用相应内存资源，不能因为名字是卷就从 OOM 判断中排除。

## 迁移练习

应用换了容器 ID，/data 文件也丢了。哪组检查最能区分容器重建与 Pod 替换导致的结果？

1. 镜像 tag、应用版本与启动参数
2. 节点空闲磁盘、inode 与目录权限
3. CPU limit、重启间隔与探针参数
4. Pod UID、卷类型与实际挂载来源

<details>
<summary>展开迁移题答案</summary>

答案：第 4 项。

新旧 Pod UID 区分 Pod 替换与容器重建，卷类型与实际挂载决定文件所在。磁盘和权限适用于写入失败，镜像和启动参数适用于初始内容变化；本题先确认身份与保存范围。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同一路径的文件能跨过哪一种替换？

标记文件已写入卷并读回。替换后无初始化复制或应用写入，挂载路径不变。同一 PVC 持续绑定同一 PV，后端保留且挂载成功。

| 组别 | 卷类型 | 生命周期事件 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | emptyDir | 仅重建容器 | 原 Pod 卷内文件仍在 | 容器实例改变但 Pod UID 不变，同一 emptyDir 不随业务容器的崩溃重建而重新初始化。 | 对照 Pod UID、容器 ID、卷名与实际挂载，再读回该文件。 |
| B | emptyDir | 换为新 Pod UID | 新 emptyDir 不含原文件 | 新 Pod UID 对应新的临时卷生命周期。即使节点或目录名相似，也不能依赖旧 emptyDir 保存数据。 | 核对新旧 Pod UID 与 emptyDir 来源，区分新卷和原 Pod 的卷。 |
| C | 同一 PVC | 仅重建容器 | 原 PVC 后端文件仍在 | 容器重建不改变这项持续绑定的外部卷。容器运行状态本身仍不能代替数据读回。 | 核对同一 PVC、PV 及挂载来源，再比较文件内容与容器实例。 |
| D | 同一 PVC | 换为新 Pod UID | 新 Pod 仍读同一后端文件 | 本格已固定 PVC、PV 和后端保留，且重新挂载成功。保存来自卷生命周期，而非新旧 Pod 路径相同。 | 核对新 Pod 的 claimName、PV 身份和实际读写结果，不只看 Running。 |

</details>

## 独立复现与预检

本课文件和生命周期对照为教学推演，未做容器重建、Pod 替换或 PVC 实验。可离线阅读自己的脱敏 Pod YAML，或在已有授权的教学 Pod 内只读 mountinfo；只对自有对象查询，缺权限、卷归属或后端保留信息即停止。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl -n "$NS" get pod "$OWN_POD" -o yaml
# 已获准的自有容器内：cat /proc/self/mountinfo
kubectl -n "$NS" get pvc "$OWN_CLAIM" -o yaml
```

预期与验证：能将每个待检查路径归到根层或具体卷，并根据 Pod UID、容器 ID、卷类型写出保存范围；持久性结论需结合后端和实际读写验证。

## 清理

只读检查无需清理。离线阅读不会创建 PVC。另行创建临时存储实验时，先按精确身份结束自有 Pod，再核对卸载和 PV 回收策略；未确认备份与后端归属前不要删除 PVC、PV 或源目录。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：按 Kubernetes release-1.34 卷与持久卷文档、OCI 与 containerd 固定版本解释。文件覆盖、容器重建、Pod 替换、bind 与 PVC 行为均为教学对照，未声称执行持久性实验。

- [kubernetes/website release-1.34: content/en/docs/concepts/storage/volumes.md](<https://raw.githubusercontent.com/kubernetes/website/release-1.34/content/en/docs/concepts/storage/volumes.md>)
- [kubernetes/website release-1.34: content/en/docs/concepts/storage/persistent-volumes.md](<https://raw.githubusercontent.com/kubernetes/website/release-1.34/content/en/docs/concepts/storage/persistent-volumes.md>)
- [opencontainers/runtime-spec v1.2.1: config.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/config.md>)
- [containerd/containerd v1.7.29: docs/content-flow.md](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/docs/content-flow.md>)

## 关联课程与演练

- [image-snapshot](image-snapshot.md)
- [pvc-csi](pvc-csi.md)
- [mount-propagation](mount-propagation.md)
- [mount-fail](mount-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
