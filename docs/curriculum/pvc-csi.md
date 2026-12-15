# PVC 与 CSI

沿 PVC 的生命周期跟踪供应、绑定、Attach 与 Mount 四个阶段，理解 WaitForFirstConsumer 与拓扑约束，用 VolumeAttachment 与事件把存储故障定位到具体控制器或节点插件。

从 API 对象到请求成功 · 第 12 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/pvc-csi) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| PVC | 申请当前停在哪个阶段 |
| StorageClass 与 provisioner | 绑定模式何时触发供应 |
| PV | 申请与卷如何相互引用 |
| Attach 控制器 | 卷与节点如何关联 |
| kubelet 卷管理器 | 挂载事件由谁上报 |
| CSI 节点插件 | 节点侧调用到了哪一步 |

## 本课问题

PVC 一直 Pending，卡在供应、绑定、Attach 还是 Mount？

## 步骤 1：读 StorageClass 与 PVC 状态

PVC Pending 有两种性质：正常等待与真实失败。先读绑定模式与事件再归因。

### 先预测

WaitForFirstConsumer 的 PVC 一直 Pending 且没有错误事件，先预测最可能的解释？

1. 存储后端故障，动态供应失败
2. PVC 创建权限不足被拒绝
3. 等第一个消费者 Pod 调度，正常等待
4. StorageClass 名字写错无法匹配

### 操作

```bash
kubectl get storageclass
kubectl -n atlas-store get pvc data -o wide
kubectl -n atlas-store describe pvc data
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
storageclass: provisioner=driver.example.csi, volumeBindingMode=WaitForFirstConsumer, reclaimPolicy=Delete
pvc/data: STATUS Pending, VOLUME <none>
Events: waiting for first consumer to be created before binding
（教学推演样例）
```

WaitForFirstConsumer 模式下，PVC 创建后不立即供应与绑定，要等第一个使用它的 Pod 被调度，以便按节点拓扑选择存储位置。事件里的 waiting for first consumer 是正常等待，不是故障。Immediate 模式则在 PVC 创建时即供应绑定。输出为教学推演样例。

答案：第 3 项。

WFC 的设计就是把绑定推迟到 Pod 调度之后，没有消费者时 Pending 且无错误事件是预期行为。如何区分其他选项：后端故障会产生 ProvisioningFailed 等错误事件；权限问题在创建 PVC 时就被拒绝，对象不会存在；SC 名字错误会有对应事件且 PVC 无法匹配 provisioner。创建一个使用该 PVC 的 Pod 并观察是否转为 Bound，即可验证。

</details>

## 步骤 2：创建消费者 Pod，观察供应与绑定

给 PVC 一个消费者，验证等待结束、供应完成、绑定建立。

### 操作

```bash
kubectl -n atlas-store apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: writer
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 3600"]
    volumeMounts: [{name: data, mountPath: /data}]
  volumes:
  - name: data
    persistentVolumeClaim:
      claimName: data
EOF
kubectl -n atlas-store get pvc data -o wide
kubectl get pv
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
pvc/data: STATUS Bound, VOLUME pvc-<uid>
pv/pvc-<uid>: STATUS Bound, CLAIM atlas-store/data, RECLAIM POLICY Delete
（教学推演样例）
```

Pod 调度后，外部 provisioner 按 StorageClass 参数创建卷，PV 控制器把 PVC 与 PV 绑定。拓扑约束的存储会按 Pod 所在节点选择可访问的位置。Bound 只说明供应与绑定完成，卷还没有挂载到容器。输出为教学推演样例。

</details>

## 步骤 3：区分 Attach 与 Mount

Bound 之后 Pod 仍可能 ContainerCreating。Attach 与 Mount 是不同控制器负责的两步。

### 操作

```bash
kubectl get volumeattachments
kubectl -n atlas-store describe pod writer
kubectl -n atlas-store get pod writer -o jsonpath='{.status.conditions}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
volumeattachment: ATTACHER driver.example.csi, PV pvc-<uid>, NODE node-1, ATTACHED true
pod events: SuccessfulAttachVolume（示例）→ Started
（教学推演样例）
```

Attach 由 Attach 控制器（CSI 场景为 external-attacher）通过 VolumeAttachment 对象驱动，调用 CSI ControllerPublishVolume 把卷挂到节点；Mount 由目标节点 kubelet 的卷管理器驱动，CSI 节点插件执行 NodeStageVolume（全局挂载）与 NodePublishVolume（绑定进 Pod 目录）。FailedAttachVolume 指向 Attach 层，FailedMount 指向节点 Mount 层。输出为教学推演样例。

</details>

## 步骤 4：读写验证与保护 finalizer

挂载成功要用真实读写证明；同时认识使用中的 PVC 为什么删不掉。

### 操作

```bash
kubectl -n atlas-store exec writer -- sh -c 'echo atlas > /data/probe.txt && cat /data/probe.txt'
kubectl -n atlas-store get pvc data -o jsonpath='{.metadata.finalizers}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
atlas
["kubernetes.io/pvc-protection"]
（教学推演样例）
```

读写成功是存储链路端到端可用的业务证据。使用中的 PVC 带 kubernetes.io/pvc-protection finalizer，删除会推迟到没有 Pod 使用它；PV 也有对应的 pv-protection。这是防数据丢失的保护，不是故障。输出为教学推演样例。

</details>

## 步骤 5：认清回收策略的数据边界

删除 PVC 不等于删除数据。回收策略决定 PV 与底层卷的去向，实验前必须确认。

### 操作

```bash
kubectl get pv -o custom-columns='NAME:.metadata.name,RECLAIM:.spec.persistentVolumeReclaimPolicy,STATUS:.status.phase'
kubectl get storageclass -o custom-columns='NAME:.metadata.name,RECLAIM:.reclaimPolicy'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
RECLAIM Delete：PVC 删除后 PV 与底层卷随之删除
RECLAIM Retain：PVC 删除后 PV 保留为 Released，需管理员手动回收
（教学推演样例）
```

Delete 策略下删除 PVC 会删除 PV 与底层卷，数据不可恢复；Retain 策略下 PV 保留为 Released，数据还在但不能被新 PVC 直接绑定，需管理员处理。实验只使用可丢弃的 StorageClass 与数据，删除前确认策略与对象归属。本步为教学推演，不在实验中删除非本课对象。

</details>

## 原理深读

### PVC 生命周期：四个阶段与各自的控制器

供应（Provisioning）：静态由管理员预建 PV，动态由外部 provisioner WATCH PVC，按 StorageClass 的 provisioner 与 parameters 调用 CSI CreateVolume 创建卷并生成 PV。

绑定（Binding）：PV 控制器把 PVC 与满足容量、访问模式与选择器的 PV 绑定；volumeBindingMode 为 Immediate（默认）时 PVC 创建即触发，WaitForFirstConsumer 时推迟到消费者 Pod 调度，拓扑约束存储借此避免绑到 Pod 无法访问的位置。

使用（Using）：Attach 控制器（CSI 为 external-attacher）创建 VolumeAttachment 并调用 ControllerPublishVolume 把卷挂到节点；kubelet 卷管理器再经 CSI 节点插件 NodeStageVolume 做全局挂载、NodePublishVolume 绑定进 Pod 目录。

回收（Reclaiming）：PVC 删除后按 reclaimPolicy 处理，Retain 保留 PV 为 Released 待手动回收，Delete 删除 PV 与底层卷，Recycle 已废弃。pvc-protection 与 pv-protection finalizer 保证使用中的对象不被立即删除。每个阶段是独立控制循环，Pending 与 ContainerCreating 要按阶段归因，不能笼统称为『存储坏了』。

### 存储排障分层与常见反例

分层定位：PVC Pending 先查 StorageClass 是否存在、provisioner Pod 是否健康、describe pvc 的事件，以及 WFC 是否在等消费者；

Bound 但 Pod ContainerCreating 查 VolumeAttachment 是否 ATTACHED、节点 CSI 插件是否运行、FailedMount 事件与 kubelet 日志；读写失败查文件系统、权限与卷健康。RWO 卷的 multi-attach 错误说明卷已挂到别的节点，要查旧 Pod 是否残留而不是强删。节点可挂卷数有上限（node-specific volume limits），超限时 Attach 失败。

常见反例：把 WFC 的正常 Pending 当故障去重启 provisioner；删除 PVC 来『修复』Pending（触发数据删除且有保护 finalizer）；认为 Delete 回收后数据还能找回；忽略拓扑把本地卷绑到无法访问的节点；在 Retain 策略下以为删 PVC 就清理了底层卷。权限边界：PV 与 VolumeAttachment 是集群级对象，普通命名空间用户通常只读，Attach/Mount 故障的修复多在节点与存储侧，需要相应授权。

## 迁移练习

PVC 已 Bound，Pod 一直 ContainerCreating，事件为 FailedMount: timeout expired waiting for condition。最有区分度的检查是什么？

1. 更换 StorageClass 重新供应与绑定 PV
2. 查 CSI 插件与 VolumeAttachment
3. 删除并重建 PVC 重新绑定
4. 扩容 PVC 容量并重新挂载

<details>
<summary>展开迁移题答案</summary>

答案：第 2 项。

Bound 说明供应与绑定已完成，FailedMount 把嫌疑定位到节点挂载层：查 VolumeAttachment 是否 ATTACHED、节点 CSI 插件 Pod 是否运行、kubelet 日志中的 NodePublish 错误。其他选项何时再考虑：更换 StorageClass 不影响已绑定的 PV，供应阶段才需要；重建 PVC 有数据风险且保护 finalizer 会推迟删除，只有确认 PVC 对象损坏时才考虑；扩容适用于容量不足，与挂载超时无关。若事件是 FailedAttachVolume 而非 FailedMount，则嫌疑上移到 Attach 控制器与存储后端。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

PVC 的 Pending 是等待消费者还是供应失败？

驱动支持延迟动态供应，无可复用 PV。StorageClass 为 WaitForFirstConsumer，拓扑可满足。观察调谐后状态，绑定无额外故障。

| 组别 | 消费者调度选择 | 卷创建能力 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 尚无节点选择 | 可成功创建 | Pending，等待消费者选择节点 | 尚未满足延迟供应的触发条件，即使后端能够创建卷，也不会据此立即绑定。 | 对照 PVC 等待事件、消费者调度事件与节点选择记录，确认尚未进入创建卷阶段。 |
| B | 尚无节点选择 | 创建持续失败 | Pending，等待消费者选择节点 | 没有节点选择时还未触发创建卷，后端潜在失败被正常等待遮住，不能从 Pending 判定后端健康。 | 先读消费者与 PVC 的等待记录，再独立读取该驱动同时段的已有后端错误记录。 |
| C | 已选定合适节点 | 可成功创建 | PVC 转为 Bound | 节点选择触发供应，卷创建成功并完成绑定。Bound 仍不证明 Attach、Mount 或读写成功。 | 核对 PVC 的 volumeName 与 PV 的 claimRef，然后分别读取卷关联和挂载阶段状态。 |
| D | 已选定合适节点 | 创建持续失败 | Pending，出现供应失败事件 | 调度已提供合适节点，但创建卷持续失败，绑定无法完成。此时不是单纯等待首个消费者。 | 对齐节点选择时间、PVC 的 ProvisioningFailed 事件与 CSI 创建卷错误，确认同一申请。 |

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，集群有可用且可丢弃的 StorageClass（kubectl get storageclass 核对，确认 reclaimPolicy 与数据可丢弃）；允许创建临时 Namespace atlas-store 及其中 PVC/Pod；节点缓存 busybox:1.36.1 或等价镜像。无可用 StorageClass 时记录不支持分支并停止。停止条件：Namespace 非本课所有、SC 不可用、PVC 65 秒未 Bound 或 Pod 未 Ready 时停止并清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-store
kubectl get storageclass
kubectl -n atlas-store apply -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 1Gi
EOF
kubectl -n atlas-store apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: writer
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 3600"]
    volumeMounts: [{name: data, mountPath: /data}]
  volumes:
  - name: data
    persistentVolumeClaim:
      claimName: data
EOF
kubectl -n atlas-store wait --for=condition=Ready pod/writer --timeout=120s
kubectl -n atlas-store get pvc data -o wide
kubectl get volumeattachments
kubectl -n atlas-store exec writer -- sh -c 'echo atlas > /data/probe.txt && cat /data/probe.txt'
kubectl -n atlas-store get pvc data -o jsonpath='{.metadata.finalizers}'
```

预期与验证：PVC 由 Pending 转 Bound（WFC 下在 Pod 调度后），VolumeAttachment 显示 ATTACHED，容器内读写 /data/probe.txt 成功，PVC 带 pvc-protection finalizer。容量按 StorageClass 允许的最小值调整。

## 清理

先 kubectl -n atlas-store delete pod writer --wait=true，再 kubectl delete namespace atlas-store --wait=true，最后 kubectl get namespace atlas-store --ignore-not-found 确认为空。PV 按 StorageClass 回收策略处理：Delete 随之删除，Retain 会留下 Released PV，需记录并交管理员回收，不手动强删。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课命令输出（SC、PVC/PV 状态、VolumeAttachment、读写结果）为教学推演样例，未在真实集群执行；绑定模式默认值、生命周期阶段、CSI 调用名与保护 finalizer 依据所引官方文档。配套现场实验未覆盖存储链路，完整验证依赖读者集群的 StorageClass 与 CSI 驱动，lab 已给出无可用 SC 的不支持分支。回收策略的数据边界已显式说明，实验不删除非本课对象。

- [Kubernetes 文档：Persistent Volume（生命周期与回收）](<https://kubernetes.io/docs/concepts/storage/persistent-volumes/>)
- [Kubernetes 文档：StorageClass（绑定模式）](<https://kubernetes.io/docs/concepts/storage/storage-classes/>)
- [Kubernetes 文档：Volumes（CSI 卷）](<https://kubernetes.io/docs/concepts/storage/volumes/>)

## 关联课程与演练

- [pvc-pending](pvc-pending.md)
- [mount-fail](mount-fail.md)
- [volume-mount](volume-mount.md)
- [scheduler](scheduler.md)
- [node-pressure](node-pressure.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
