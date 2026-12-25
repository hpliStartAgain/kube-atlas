<a id="pvc-与-csi"></a>

# PVC 一直 Pending，卡在存储的哪一段

一块卷从申请到能读写，要走过供应、绑定、关联节点、节点挂载几段，删的时候还有回收。从 StorageClass 和 PVC 事件读起，顺着 PV、VolumeAttachment 和节点挂载一路查到文件读写。

## 本课问题

PVC 和 Pod 都在等存储。哪份状态能说明现在归谁处理，下一步还差什么？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pvc-csi) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读-storageclass-与-pvc-状态"></a>

## 步骤 1：先读绑定模式和 PVC 事件

把 StorageClass 的 volumeBindingMode、PVC 的阶段和 describe 出来的事件放在一起，看这个 Pending 对应的是哪个处理条件。

### 先预测

StorageClass 用的是 WaitForFirstConsumer，PVC 处在 Pending，暂时也没有错误事件。最先该验证哪一种解释？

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

样例的模式是 WaitForFirstConsumer，PVC 还是 Pending、VOLUME 为空，事件写着 waiting for first consumer。意思是在等消费者以及它的节点选择，并不是供应已经失败了。

延迟绑定让调度和供应互相配合，先考虑 Pod 能落在哪些节点的拓扑，再挑或建一块合适的卷，然后完成绑定。这里说的「等消费者调度」，等的只是节点选择。要是非等 Pod 完成所有绑定、跑起来才开始供应，两边会一直互相等下去。Immediate 则是 PVC 一建好就开始供应或匹配绑定，不等消费者选节点。

答案：第 3 项。

这种绑定模式会把供应或绑定推迟到消费者参与节点选择的时候，所以先看是不是还在等消费者。没有错误事件，后端不一定健康；光是 Pending，也不一定出了故障。

Pending 不一定是坏消息。接着看消费者、StorageClass 和 PVC 事件，ProvisioningFailed 才指向创建失败，StorageClass 名字对不上要去读实际对象。创建请求本身要是被拒了，一般也不会有这个已经存在的 PVC。在测试范围内，可以看看有 Pod 用上这个 PVC 以后，节点选择和绑定有没有往前走。但别为了排查随手拉一个真实业务进来当消费者。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。

</details>

<a id="步骤-2创建消费者-pod观察供应与绑定"></a>

## 步骤 2：让 writer 用上 data，再看绑定

给这个 PVC 建一个独立的消费者，接着看节点选择、卷供应和 PV/PVC 的关联，别把其中一个状态当成全都好了。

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

样例里 PVC 变成了 Bound，volumeName 对应 pvc-&lt;uid&gt;，PV 的 CLAIM 是 atlas-store/data。两边互相指着对方，这次供应和绑定算是成了，但挂载和文件访问还没读到。

动态供应时，外部 provisioner 按 StorageClass 的参数建卷、生成 PV，再由 PV 控制器完成绑定。WaitForFirstConsumer 是在调度过程中让节点选择和存储拓扑互相配合，免得卷先建在了消费者用不到的地方，不是等 Pod 跑起来以后才开始供应。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。

</details>

<a id="步骤-3区分-attach-与-mount"></a>

## 步骤 3：绑定之后，接着查节点关联和挂载

PVC 已经 Bound、容器还在等，就去读 VolumeAttachment、Pod 事件和条件，分清是卷没关联到节点，还是节点上没挂好。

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

这里的 VolumeAttachment 指向 pvc-&lt;uid&gt; 和 node-1，ATTACHED=true。这只说明这个需要 Attach 的驱动已经把卷关联到了节点，容器里的路径可不可读写还不知道。

kube-controller-manager 里的 Attach/Detach 控制路径管理需要的关联，CSI external-attacher 盯着 VolumeAttachment，调 ControllerPublishVolume，再回报关联结果。到了节点上，kubelet 的卷管理器调 CSI 节点插件，驱动支持的话先 NodeStageVolume 准备卷，再用 NodePublishVolume 发布到 Pod 使用的位置。

FailedAttachVolume 和 FailedMount 能帮你挑出该查哪一段，但还是要结合前后的依赖和日志。不是每个 CSI 驱动都需要 Attach，也不是每个都支持卷预备（staging，即 NodeStageVolume），没看到 VolumeAttachment 不等于出了故障。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。

</details>

<a id="步骤-4读写验证与保护-finalizer"></a>

## 步骤 4：读写一个文件，再看保护标记

先往 /data 写一个本课的测试文件再读回来，然后读 PVC 的 finalizer，一个看眼下可不可用，一个看删除保护。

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

命令返回 atlas，这次在容器的 /data/probe.txt 写入和读回都成功了。它验证的是当前这条路径能访问，后端有没有持久化、故障后可不可恢复、别的节点读不读得到，都还没验。

PVC 上的 kubernetes.io/pvc-protection 是使用保护。删一个还被 Pod 用着的 PVC，真正的移除会推迟到使用关系结束，PV 那边也有 pv-protection。有 finalizer 不代表卡死了。正路是等消费者退出，别强行把它摘掉。

</details>

<details>
<summary>补充说明</summary>

这里是教学输出。

</details>

<a id="步骤-5认清回收策略的数据边界"></a>

## 步骤 5：删之前，先弄清卷会怎么回收

先记下 PV 和 StorageClass 的回收策略和对象身份，再决定实验结束时要跟踪哪些资源，只删 Namespace 不等于数据处理完了。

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

Delete 的预期是申请释放以后，由控制器和存储实现把 PV 和底层卷一起回收。这是真删数据，不是临时卸载，删了就别指望还能找回来。Retain 会把卷留着，PV 一般进入 Released，要管理员看过以后再处理，它不会因为 PVC 删了，就自动变成新申请能用的数据。

两种策略都是异步控制器在处理，事后要回读状态。实验只用可丢弃的存储类和数据，删之前看清真正绑定的那个 PV 是什么策略、归谁。教学样例本身证明不了底层卷已经删掉。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="pvc-生命周期四个阶段与各自的控制器"></a>

### 从申请到回收，每一步归谁

供应分静态和动态两种。静态 PV 由管理员提前建好，动态 provisioner 则盯着 PVC，按 StorageClass 的 provisioner、parameters 等去调 CSI CreateVolume，再生成 PV。

绑定由 PV 控制器负责，把 PVC 和满足容量、访问模式、选择器等条件的 PV 配到一起。Immediate 是默认的绑定模式，PVC 建好就可以处理。WaitForFirstConsumer 把供应或绑定和消费者的调度选择放在一起协调，受拓扑约束的存储要先知道能用哪些节点，并不是等 Pod 已经跑完。

使用阶段，需要 Attach 的驱动通过 Attach/Detach 控制路径管理 VolumeAttachment，由 external-attacher 调 ControllerPublishVolume。之后 kubelet 驱动节点插件准备和发布卷。支持 staging 的文件系统驱动可以先 NodeStageVolume，再 NodePublishVolume，具体看驱动能力，别指望每个驱动都出现同一套对象和调用。

回收看实际 PV 的 reclaimPolicy。Retain 留着等人处理，Delete 会触发 PV 和底层卷的删除，Recycle 已经废弃。pvc-protection、pv-protection 防止还在用的相关对象被马上移除。供应、绑定、关联、挂载和回收各有各的状态，Pending 或 ContainerCreating 只能当起点，定位到哪一段还得接着查。

<a id="存储排障分层与常见反例"></a>

### 按段查事件，卷和消费者的身份留好

PVC Pending 时，先看 StorageClass 在不在、这份申请实际选没选它、provisioner 的状态和 PVC 事件。WaitForFirstConsumer 还要查消费者和节点选择，别把正常的等待当成后端故障。

已经 Bound、却还在 ContainerCreating，先看驱动需不需要 Attach，再查相关的 VolumeAttachment、CSI 节点插件、FailedMount 和 kubelet 日志。FailedMount 说明挂载流程没走完，原因也可能在前面的关联或节点条件上，要结合日志去找。读写失败，再往下查文件系统、权限和卷的健康。

ReadWriteOnce（RWO，只允许单节点读写）的多节点挂接（multi-attach）报错，要去看旧的消费者、节点和卷的关联，别直接强删。每节点卷数限制（node-specific volume limits）也可能在调度过滤这类阶段就限制了放置，不要一律说成 Attach 已经失败。拓扑、节点能挂几块卷、旧的引用，最好记在同一份身份记录里一起比。

想靠删 PVC 解开等待，可能触发 Delete 的数据回收，还会撞上使用保护。Retain 也不代表删了 Namespace 底层卷就清了，要把 Released 的 PV 记下来，交给有权限的管理员处理。PV、VolumeAttachment 是集群级对象，普通的命名空间权限不自动包含它们，节点和存储侧的修复也需要相应授权。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| PVC | 这份申请现在有哪些阶段的证据 |
| StorageClass 与 provisioner | 这种绑定模式什么时候开始供应 |
| PV | PVC 和 PV 是不是互相指着 |
| Attach 控制器 | 卷有没有关联到目标节点 |
| kubelet 卷管理器 | 挂载事件是谁报的 |
| CSI 节点插件 | 节点插件执行到了哪个调用 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

PVC 已经 Bound，writer 还卡在 ContainerCreating，事件是 FailedMount: timeout expired waiting for condition。先查哪一项最有用？

1. 更换 StorageClass，重新供应和绑定 PV
2. 查 CSI 插件与 VolumeAttachment
3. 删除并重建 PVC，重新绑定
4. 扩大 PVC 容量，再次挂载

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

先按驱动能力看关联有没有完成、节点上的 CSI 插件正不正常，再读 kubelet 的挂载错误和 NodePublish 这类调用的结果。Bound 只说明绑定建好了，挂载不一定完成。FailedMount 也要结合它的前置条件来判断。

已经 Bound 了，卡住的是挂载，不是绑定。卷已经绑好了，改 StorageClass 修不好它当前的挂载。重建 PVC 有丢数据的风险，还会被 finalizer 挡住。扩容是给容量不够用的，不是挂载超时的通用解法。要是另外还有 FailedAttachVolume，就把关联控制路径和存储后端一起查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样是 Pending，怎么看供应开始了没有？

驱动支持延迟动态供应，没有可复用的 PV。用 WaitForFirstConsumer，拓扑能满足，不另设绑定故障。只变消费者有没有选节点、卷建不建得成，看调谐收敛以后的状态。

| 组别 | 消费者节点选择 | 创建卷的能力 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 尚未选择节点 | 可以成功创建 | Pending，等待消费者选择节点 | 延迟供应的触发条件还没满足，后端就算建得出卷，也不会因此马上完成绑定。 | 看 PVC 的等待事件、消费者调度和节点选择记录，看卷是不是还没开始建。 |
| B | 尚未选择节点 | 创建持续失败 | Pending，等待消费者选择节点 | 节点还没选，建卷还没触发，后端藏着的问题不会在这次等待里露出来。 | 先读消费者和 PVC 的等待记录，同驱动以前的后端错误另外单独查。看到 Pending，别以为后端就是健康的。 |
| C | 已选择合适节点 | 可以成功创建 | PVC 变成 Bound | 选好节点以后触发供应，建成功了，也绑上了。但关联、挂载和文件读写都还没验。 | 对一下 PVC 的 volumeName 和 PV 的 claimRef，再分别读节点关联和挂载状态。 |
| D | 已选择合适节点 | 创建持续失败 | Pending，出现供应失败事件 | 节点已经选好了，建卷却一直失败，所以绑不上，这时候要去查建卷的过程。 | 针对同一份申请，看节点选择的时间、ProvisioningFailed 和 CSI 建卷的错误。 |

</details>

## 独立复现与预检

用可丢弃的测试集群，kubectl 要有权限建临时 Namespace atlas-store 及其中的 PVC 和 Pod，还要能读下面列出的集群级存储状态。先用 kubectl get storageclass 找到一个可用、数据可丢弃的默认 StorageClass，看清它的回收策略，因为当前的 PVC 命令没写 storageClassName。申请的是 1Gi，要符合存储类的要求，节点要能拉到 busybox:1.36.1 或等价镜像。Namespace 必须由本课独占创建。没有可用的存储类，就记一句不支持并停止。碰到这几种情况也先停下：同名对象不归本课，StorageClass 不可用，或者 PVC 65 秒还没 Bound。等 Pod Ready 的命令另有 120 秒超时，到点还没就绪也停下。弄清归属和回收策略以后再清理。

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

预期与验证：满足绑定条件以后，PVC 应当变成 Bound，WaitForFirstConsumer 模式下要结合消费者的节点选择来看。驱动需要 Attach 的话可以看 ATTACHED，不需要的就不一定有 VolumeAttachment。容器里的 /data/probe.txt 应当返回 atlas，PVC 上能看到使用保护的 finalizer。命令固定申请 1Gi，要是低于存储类的最小值，得先准备一份改过的实验。没做的调整，别算成这次的结果。


## 清理

看清 writer 和 atlas-store 都归本课以后，先执行 kubectl -n atlas-store delete pod writer --wait=true，再执行 kubectl delete namespace atlas-store --wait=true，最后执行 kubectl get namespace atlas-store --ignore-not-found，应当没有输出。然后按实际 PV 的回收策略继续查。Delete 要看 PV 和底层卷确实被回收了，Retain 要把 Released 的 PV 记下来交给管理员，不要手动强删，也不要摘保护标记。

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
- [容器重启以后，/data 里的文件有时还在、有时没了](volume-mount.md)
- [Pod 一直 Pending，先看它绑没绑上节点](scheduler.md)
- [Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md)

上一篇：[加了一条出站策略，DNS 还查得动吗](network-policy.md) · 下一篇：[请求一直成功，发布却卡住了](rollout.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
