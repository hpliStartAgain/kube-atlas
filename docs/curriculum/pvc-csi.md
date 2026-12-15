<a id="pvc-与-csi"></a>

# 从 PVC 追到容器里的 /data

先读 StorageClass 与 PVC 事件，再沿 PV、VolumeAttachment 和节点挂载找到文件读写。每一步分别确认供应、绑定、节点关联与实际使用。

## 本课问题

PVC 和 Pod 都在等存储，哪份状态能说明现在由谁处理，下一步还缺什么？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pvc-csi) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读-storageclass-与-pvc-状态"></a>

## 步骤 1：先读绑定模式和 PVC 事件

把 StorageClass 的 volumeBindingMode、PVC 阶段和 describe 事件放在一起，看看 Pending 对应哪一个处理条件。

### 先预测

StorageClass 使用 WaitForFirstConsumer，PVC 处于 Pending，暂时没有错误事件。最先应核对哪一种解释？

1. 存储后端故障，导致动态供应失败
2. 创建 PVC 的权限不足，请求被拒绝
3. 等待首个消费者的调度选择，可能是正常等待
4. StorageClass 名称错误，无法匹配

### 操作

```bash
kubectl get storageclass
kubectl -n atlas-store get pvc data -o wide
kubectl -n atlas-store describe pvc data
```

<details>
<summary>看输出与解释</summary>

```text
storageclass: provisioner=driver.example.csi, volumeBindingMode=WaitForFirstConsumer, reclaimPolicy=Delete
pvc/data: STATUS Pending, VOLUME <none>
Events: waiting for first consumer to be created before binding
（教学推演样例）
```

这份教学样例的模式是 WaitForFirstConsumer，PVC 仍 Pending、VOLUME 为空，事件写着 waiting for first consumer。它表达的是等待消费者及其节点选择，不等于已经出现供应失败。

延迟绑定让调度与供应协调，先考虑 Pod 的节点拓扑，再选择或创建适合的卷，并完成绑定。这里的「消费者调度」不是说 Pod 必须先完成所有绑定、运行起来才会供应，否则双方会互等。Immediate 则在 PVC 创建后开始供应或匹配绑定，不等待这个消费者节点选择。

答案：第 3 项。

这种绑定模式会把供应或绑定推迟到消费者参与节点选择，因此先核对是否还在等消费者。无错误事件本身不证明后端健康，也不能只凭 Pending 认定故障。

继续看消费者、StorageClass 和 PVC 事件：ProvisioningFailed 可指向创建失败，StorageClass 名称不匹配则需核对实际对象。若创建请求本身被拒，通常不会得到这个已存在的 PVC。确认测试范围后，可观察使用该 PVC 的 Pod 能否推动节点选择和绑定，不能为排查随意引入真实业务消费者。

</details>

<a id="步骤-2创建消费者-pod观察供应与绑定"></a>

## 步骤 2：让 writer 使用 data，再看绑定

为这份 PVC 创建独立消费者，继续观察节点选择、卷供应与 PV/PVC 关联，不把其中一个状态当成全部完成。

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
<summary>看输出与解释</summary>

```text
pvc/data: STATUS Bound, VOLUME pvc-<uid>
pv/pvc-<uid>: STATUS Bound, CLAIM atlas-store/data, RECLAIM POLICY Delete
（教学推演样例）
```

样例的 PVC 变为 Bound，volumeName 对应 pvc-&lt;uid&gt;，PV 的 CLAIM 为 atlas-store/data。两边引用相符，说明这次供应与绑定已建立，但这里没有读到挂载或文件访问结果。

动态供应时，外部 provisioner 按 StorageClass 参数创建卷并生成 PV，PV 控制器完成相应绑定。WaitForFirstConsumer 会在调度过程中协调节点选择与存储拓扑，避免先创建到消费者无法使用的位置，不应理解成 Pod 已经运行后才开始供应。

</details>

<a id="步骤-3区分-attach-与-mount"></a>

## 步骤 3：绑定之后，继续查节点关联与挂载

若 PVC 已 Bound 而容器还在等待，读取 VolumeAttachment、Pod 事件和条件，区分卷关联节点与节点挂载。

### 操作

```bash
kubectl get volumeattachments
kubectl -n atlas-store describe pod writer
kubectl -n atlas-store get pod writer -o jsonpath='{.status.conditions}'
```

<details>
<summary>看输出与解释</summary>

```text
volumeattachment: ATTACHER driver.example.csi, PV pvc-<uid>, NODE node-1, ATTACHED true
pod events: SuccessfulAttachVolume（示例）→ Started
（教学推演样例）
```

这里的 VolumeAttachment 指向 pvc-&lt;uid&gt; 和 node-1，ATTACHED=true。它只说明这个需要 Attach 的驱动已确认卷关联到节点，不证明容器内的路径已经可读写。

kube-controller-manager 中的 Attach/Detach 控制路径管理所需关联，CSI external-attacher 观察 VolumeAttachment 并调用 ControllerPublishVolume，回报关联结果。节点上由 kubelet 卷管理器调用 CSI 节点插件，在驱动支持时通过 NodeStageVolume 准备卷，再由 NodePublishVolume 发布到 Pod 使用位置。

FailedAttachVolume 与 FailedMount 可帮助选取调查阶段，但仍需结合前后依赖和日志。不是所有 CSI 驱动都要求 Attach 或支持卷预备（staging，即 NodeStageVolume），未出现 VolumeAttachment 不能直接当故障。输出为教学推演。

</details>

<a id="步骤-4读写验证与保护-finalizer"></a>

## 步骤 4：读写一个文件，再看保护标记

先在 /data 写入并读回本课测试文件，再读取 PVC finalizer，分别检查当前使用和删除保护。

### 操作

```bash
kubectl -n atlas-store exec writer -- sh -c 'echo atlas > /data/probe.txt && cat /data/probe.txt'
kubectl -n atlas-store get pvc data -o jsonpath='{.metadata.finalizers}'
```

<details>
<summary>看输出与解释</summary>

```text
atlas
["kubernetes.io/pvc-protection"]
（教学推演样例）
```

命令返回 atlas，说明这次在容器的 /data/probe.txt 写入与读回成功。它验证当前路径的访问，不单独证明后端持久化、故障恢复或其他节点也能读取。

PVC 上的 kubernetes.io/pvc-protection 表示使用保护。删除正在被 Pod 使用的 PVC 时，移除会推迟到使用关系结束，PV 也有 pv-protection。finalizer 的存在不是卡死证据，不能靠强行移除来代替确认消费者已结束。这里是教学输出。

</details>

<a id="步骤-5认清回收策略的数据边界"></a>

## 步骤 5：删除前，核对卷会怎样回收

先记录 PV 与 StorageClass 的回收策略和对象身份，再决定实验结束时要跟踪哪些资源，不能只删 Namespace 就认为数据已处理完。

### 操作

```bash
kubectl get pv -o custom-columns='NAME:.metadata.name,RECLAIM:.spec.persistentVolumeReclaimPolicy,STATUS:.status.phase'
kubectl get storageclass -o custom-columns='NAME:.metadata.name,RECLAIM:.reclaimPolicy'
```

<details>
<summary>看输出与解释</summary>

```text
RECLAIM Delete：PVC 删除后 PV 与底层卷随之删除
RECLAIM Retain：PVC 删除后 PV 保留为 Released，需管理员手动回收
（教学推演样例）
```

Delete 的预期是申请释放后，由控制器和存储实现回收 PV 与底层卷。这会涉及数据删除，不是临时卸载，不能假定之后还能找回。Retain 会保留卷，PV 通常进入 Released，需要管理员确认后再处理，不会因为 PVC 删除就自动成为新申请可用的数据。

两者都要结合异步控制器状态回读。实验仅使用可丢弃的存储类和数据，删除前核对真正绑定的 PV 策略与对象归属。教学样例不构成底层卷已经删除的实际证据。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="pvc-生命周期四个阶段与各自的控制器"></a>

### 从申请到回收，各组件负责哪一步

供应可静态或动态进行。静态 PV 由管理员预建，动态 provisioner 观察 PVC，按 StorageClass 的 provisioner、parameters 等调用 CSI CreateVolume，并生成 PV。

绑定由 PV 控制器协调 PVC 与满足容量、访问模式、选择器等条件的 PV。Immediate 是默认绑定模式，PVC 创建后即可处理。WaitForFirstConsumer 将供应或绑定与消费者的调度选择协调，受拓扑约束的存储需要知道可用节点范围，而不是等 Pod 已经完成运行。

使用阶段中，需要 Attach 的驱动通过 Attach/Detach 控制路径管理 VolumeAttachment，external-attacher 调用 ControllerPublishVolume。kubelet 再驱动节点插件进行卷准备与发布。支持 staging 的文件系统驱动可先 NodeStageVolume，再 NodePublishVolume，具体取决于驱动能力，不能要求所有驱动都出现同一套对象和调用。

回收依实际 PV 的 reclaimPolicy：Retain 保留并待人工处理，Delete 触发 PV 与底层卷删除，Recycle 已废弃。pvc-protection、pv-protection 防止使用中的相关对象立即移除。供应、绑定、关联、挂载和回收各有独立状态，Pending 或 ContainerCreating 只能作为起点，不能代替阶段定位。

<a id="存储排障分层与常见反例"></a>

### 按阶段查事件，保留卷和消费者的身份

PVC Pending 时，先读 StorageClass 是否存在、是否实际被这份申请选用、provisioner 状态与 PVC 事件。WaitForFirstConsumer 还要查消费者与节点选择，避免把正常等待误认成后端故障。

Bound 后仍在 ContainerCreating，先确认驱动是否需要 Attach，再查相关 VolumeAttachment、CSI 节点插件、FailedMount 与 kubelet 日志。FailedMount 表示挂载流程没有完成，原因仍可能涉及前置关联或节点条件，需结合日志定位。读写失败则进一步检查文件系统、权限与卷健康。

ReadWriteOnce（RWO，允许单节点读写）的多节点挂接（multi-attach）错误需要核对旧消费者、节点与卷关联，不能直接强删。每节点卷数限制（node-specific volume limits）还可能在调度过滤等阶段限制放置，不应一律描述成已经发生 Attach 失败。拓扑、节点可挂卷数和旧引用应放在同一份身份记录里比较。

删除 PVC 来处理等待可能触发 Delete 数据回收，还会遇到使用保护。Retain 也不代表删除 Namespace 后底层卷已清理，需记录 Released PV 并交有权限的管理员处理。PV、VolumeAttachment 为集群级对象，普通命名空间权限不自动包含它们，节点与存储侧修复需要相应授权。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| PVC | 申请当前有哪些阶段证据 |
| StorageClass 与 provisioner | 此绑定模式何时开始供应 |
| PV | PVC 与 PV 的引用是否对应 |
| Attach 控制器 | 卷是否已关联目标节点 |
| kubelet 卷管理器 | 谁报告了挂载事件 |
| CSI 节点插件 | 节点插件执行到了哪个调用 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

PVC 已 Bound，writer 仍在 ContainerCreating，事件为 FailedMount: timeout expired waiting for condition。先查哪项最有帮助？

1. 更换 StorageClass，重新供应和绑定 PV
2. 查 CSI 插件与 VolumeAttachment
3. 删除并重建 PVC，重新绑定
4. 扩大 PVC 容量，再次挂载

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

先按驱动能力核对关联是否完成、节点 CSI 插件是否正常，再读 kubelet 的挂载错误与 NodePublish 等调用结果。Bound 说明绑定已建立，但不保证挂载完成，FailedMount 也需要结合它的前置条件判断。

改 StorageClass 不能直接修好已绑定卷的当前挂载，重建 PVC 有数据风险并受 finalizer 保护。扩容针对容量需求，不是挂载超时的通用修复。若另有 FailedAttachVolume，应把关联控制路径与存储后端一起纳入调查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样是 Pending，怎样判断供应有没有开始？

驱动支持延迟动态供应，无可复用 PV。采用 WaitForFirstConsumer，拓扑可满足，不另设绑定故障。只改变消费者的节点选择和卷创建能力，观察调谐收敛后的状态。

| 组别 | 消费者节点选择 | 创建卷的能力 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 尚未选择节点 | 可以成功创建 | Pending，等待消费者选择节点 | 还未满足模型的延迟供应触发条件，即使后端能够创建卷，也没有因此立即完成绑定。 | 核对 PVC 等待事件、消费者调度与节点选择记录，确认尚未开始创建卷。 |
| B | 尚未选择节点 | 创建持续失败 | Pending，等待消费者选择节点 | 节点尚未选择，创建卷还没触发，潜在后端问题并不会通过本次等待状态显现。 | 先读消费者和 PVC 等待记录，再独立核对已有的同驱动后端错误，不能由 Pending 证明其健康。 |
| C | 已选择合适节点 | 可以成功创建 | PVC 变成 Bound | 节点选择后触发供应，创建成功并绑定。但模型还没有验证关联、挂载或文件读写。 | 核对 PVC volumeName 与 PV claimRef，再分别读取节点关联和挂载状态。 |
| D | 已选择合适节点 | 创建持续失败 | Pending，出现供应失败事件 | 已选择合适节点，创建却持续失败，因而不能绑定，此时需要查创建过程。 | 按同一申请核对节点选择时间、ProvisioningFailed 与 CSI 创建卷错误。 |

</details>

## 独立复现与预检

使用可丢弃测试集群，kubectl 需获准创建临时 Namespace atlas-store 及其中 PVC/Pod，并读取所列集群级存储状态。先用 kubectl get storageclass 确认可用、数据可丢弃的默认 StorageClass 及其回收策略，因为当前 PVC 命令未指定 storageClassName。申请值为 1Gi，需符合存储类要求，节点可获取 busybox:1.36.1 或等价镜像。Namespace 必须本课独占创建。无可用存储类时记录不支持并停止。同名对象不属于本课、StorageClass 不可用，或 PVC 65 秒未 Bound 时停止。Pod Ready 命令另设 120 秒超时，到期仍未就绪也停止，核对归属与回收策略后清理。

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

预期与验证：PVC 应在满足绑定条件后转为 Bound，WaitForFirstConsumer 模式下需结合消费者节点选择。驱动需要 Attach 时可查 ATTACHED，支持情况不同则不能强求 VolumeAttachment 存在。容器内 /data/probe.txt 应返回 atlas，PVC 可见使用保护 finalizer。命令固定申请 1Gi，若不符合存储类最小值，需先准备适配后的实验，不能把未执行的调整当成本次结果。


## 清理

确认 writer 与 atlas-store 均属本课后，先执行 kubectl -n atlas-store delete pod writer --wait=true，再执行 kubectl delete namespace atlas-store --wait=true，最后执行 kubectl get namespace atlas-store --ignore-not-found，确认没有输出。继续按实际 PV 回收策略检查：Delete 需确认 PV 与底层卷回收，Retain 需记录 Released PV 并交管理员处理，不手动强删或移除保护标记。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：StorageClass、PVC/PV、VolumeAttachment 和文件读写均为教学推演，未在真实集群执行。绑定模式、生命周期、CSI 调用与保护 finalizer 的依据见已登记官方文档。

配套现场实验未覆盖存储，本课需要合适的默认 StorageClass 与 CSI 驱动。WaitForFirstConsumer 的节点选择、是否需要 Attach/Stage、节点卷上限与回收完成时间，都按驱动和环境核对。Namespace 删除不是底层卷已清理的证明，实验只处理本课独占、可丢弃的数据。

内容修订：1。

- [Kubernetes 文档：Persistent Volume（生命周期与回收）](<https://kubernetes.io/docs/concepts/storage/persistent-volumes/>)
- [Kubernetes 文档：StorageClass（绑定模式）](<https://kubernetes.io/docs/concepts/storage/storage-classes/>)
- [Kubernetes 文档：Volumes（CSI 卷）](<https://kubernetes.io/docs/concepts/storage/volumes/>)

</details>

## 关联课程与演练

- [卷已经绑好了，报表缓存还是排不上节点](pvc-pending.md)
- [wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)
- [容器换了，文件该到哪里找？](volume-mount.md)
- [给 Pod 换一个选节点条件](scheduler.md)
- [节点有压力，先读条件和时间](node-pressure.md)

上一篇：[给 client 加一条出站策略](network-policy.md) · 下一篇：[发布进度和业务响应，分别看](rollout.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
