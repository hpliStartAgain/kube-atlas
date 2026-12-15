# 卷已绑定，Pod 却无处可去

新上线的报表缓存一直 Pending。它的 PVC 显示 Bound，batch 节点也有空闲资源，调度器却说没有可用节点。要找出卷和节点之间缺了哪一环。

值班演练 · 第 12 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/pvc-pending) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| Deployment report-cache | 节点约束允许哪些位置 |
| PVC report-cache-data | 绑定引用指向哪一个卷 |
| CSI 供应器 | 供应时是否已知消费节点 |
| PV 节点亲和 | 卷亲和与实际位置如何对应 |
| 调度器 | 过滤集合是否存在交集 |

## 现场问题

13:40 新服务 report-cache 上线，Deployment 要求运行在 batch 节点池。25 分钟后 Pod 仍是 Pending。它的 PVC report-cache-data 已经 Bound，batch 节点 CPU 与内存都有大量空闲。

影响：报表服务拿不到缓存，每次查询都直接访问数据库，汇总页响应从约 0.4 秒变为约 8 秒，数据库读负载明显上升。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看 report-cache 的 Pod

```bash
kubectl get pods -n cache -l app=report-cache -o wide
```

<details>
<summary>展开故障时观察</summary>

```text
NAME                            READY   STATUS    RESTARTS   AGE   IP       NODE     NOMINATED NODE   READINESS GATES
report-cache-6c9f7d8b5-k2v8n    0/1     Pending   0          25m   <none>   <none>   <none>           <none>
```

</details>

### 查看调度失败的原因

```bash
kubectl get events -n cache --field-selector involvedObject.name=report-cache-6c9f7d8b5-k2v8n,reason=FailedScheduling
```

<details>
<summary>展开故障时观察</summary>

```text
LAST SEEN   TYPE      REASON             OBJECT                             MESSAGE
2m          Warning   FailedScheduling   pod/report-cache-6c9f7d8b5-k2v8n   0/6 nodes are available: 3 node(s) didn't match Pod's node affinity/selector, 3 node(s) had volume node affinity conflict. no new claims to deallocate, preemption: 0/6 nodes are available: 6 Preemption is not helpful for scheduling.
```

</details>

### 查看 PVC 的绑定状态

```bash
kubectl get pvc -n cache report-cache-data
```

<details>
<summary>展开故障时观察</summary>

```text
NAME                STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
report-cache-data   Bound    pvc-3c1e7a92-5b4d-4f0e-9a61-d2b8c7e04f15   20Gi       RWO            fast-ssd       <unset>                 25m
```

</details>

### 查看卷的节点亲和

```bash
kubectl get pv $(kubectl get pvc -n cache report-cache-data -o jsonpath='{.spec.volumeName}') -o jsonpath='{.spec.nodeAffinity.required}{"\n"}'
```

<details>
<summary>展开故障时观察</summary>

```text
{"nodeSelectorTerms":[{"matchExpressions":[{"key":"topology.kubernetes.io/zone","operator":"In","values":["zone-a"]}]}]}
```

</details>

### 查看存储类的绑定模式

```bash
kubectl get sc -o custom-columns=NAME:.metadata.name,PROVISIONER:.provisioner,BINDING:.volumeBindingMode
```

<details>
<summary>展开故障时观察</summary>

```text
NAME            PROVISIONER         BINDING
fast-ssd        csi.atlas.example   Immediate
fast-ssd-wffc   csi.atlas.example   WaitForFirstConsumer
```

</details>

### 查看节点的可用区与节点池

```bash
kubectl get nodes -L topology.kubernetes.io/zone,pool
```

<details>
<summary>展开故障时观察</summary>

```text
NAME      STATUS   ROLES    AGE   VERSION    ZONE     POOL
node-a1   Ready    <none>   88d   v1.34.10   zone-a   general
node-a2   Ready    <none>   88d   v1.34.10   zone-a   general
node-a3   Ready    <none>   88d   v1.34.10   zone-a   general
node-b1   Ready    <none>   41d   v1.34.10   zone-b   batch
node-b2   Ready    <none>   41d   v1.34.10   zone-b   batch
node-b3   Ready    <none>   41d   v1.34.10   zone-b   batch
```

</details>

### 请求一次报表汇总页

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' https://report.atlas.example/api/summary
```

<details>
<summary>展开故障时观察</summary>

```text
200 7.926
```

</details>

## 提出判断与处置

### 判断候选

1. PVC 还没有绑定到卷
2. 卷建在了 Pod 去不了的可用区
3. CSI 挂载失败
4. batch 节点的 CPU 或内存不足

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 去掉 pool 节点选择

```bash
kubectl -n cache patch deployment report-cache --type=json -p '[{"op":"remove","path":"/spec/template/spec/nodeSelector"}]'
```

2. 按延迟绑定类重建空 PVC

```bash
kubectl -n cache scale deployment report-cache --replicas=0
kubectl -n cache delete pvc report-cache-data
kubectl -n cache apply -f report-cache-data.yaml   # 同名 PVC，storageClassName 改为 fast-ssd-wffc
kubectl -n cache scale deployment report-cache --replicas=1
```

3. 修改 PV 的节点亲和

```bash
kubectl patch pv pvc-3c1e7a92-5b4d-4f0e-9a61-d2b8c7e04f15 --type=merge -p '{"spec":{"nodeAffinity":{"required":{"nodeSelectorTerms":[{"matchExpressions":[{"key":"topology.kubernetes.io/zone","operator":"In","values":["zone-b"]}]}]}}}}'
```

4. 在 zone-a 新增 batch 节点

```bash
# 演练模拟：在 zone-a 扩出带 pool=batch 标签的节点
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- PVC 还没有绑定到卷（不成立）：推翻依据：PVC 已是 Bound，并能查到对应的 PV。何时再考虑：PVC 是 Pending，事件提示 waiting for first consumer 以外的供应失败，或调度消息里出现 unbound immediate PersistentVolumeClaims。
- 卷建在了 Pod 去不了的可用区（成立）：存储类是 Immediate，卷在 PVC 创建时就供应在 zone-a；Pod 要求的 batch 节点全部在 zone-b。调度消息中 3 个节点因节点选择被排除、3 个节点因卷的节点亲和冲突被排除，两者没有交集。
- CSI 挂载失败（不成立）：推翻依据：Pod 没有被分配到节点，挂载发生在调度之后，还没有开始；也没有 FailedMount 或 FailedAttachVolume 事件。何时再考虑：Pod 已分配到节点但停在 ContainerCreating，事件中出现挂载或附加失败。
- batch 节点的 CPU 或内存不足（不成立）：推翻依据：调度消息中没有 Insufficient cpu 或 Insufficient memory，3 个 batch 节点都是因为卷冲突被排除。何时再考虑：调度消息列出资源不足，或 batch 节点的已分配请求接近可分配量。

### 处置说明

- 去掉 pool 节点选择（不采用）：Pod 会被调度到 zone-a 的 general 节点并立即运行，但违背了把缓存放在 batch 节点池的部署要求，挤占在线业务的节点。何时适用：节点池约束只是临时偏好，可以接受运行在 general 节点上。
- 按延迟绑定类重建空 PVC（有效）：这个 PVC 随新服务创建，还没有被任何 Pod 使用，里面没有数据，缓存也可以重新预热，重建没有数据损失。延迟绑定让供应器等 Pod 调度到 batch 节点后，再在该节点所在的 zone-b 供应卷。改完复查 Pod 是否 Running、新 PV 的节点亲和是否为 zone-b，并请求汇总页。若卷里已有需要保留的数据，应先迁移数据，不能直接删除。
- 修改 PV 的节点亲和（不采用）：API 会拒绝修改：PV 的节点亲和在创建后不可变。即使能改，云盘实体仍在 zone-a，zone-b 的节点也无法附加它。何时适用：没有适用场景；节点亲和由供应器按卷的实际位置写入，需要换位置时应迁移数据或重建卷。
- 在 zone-a 新增 batch 节点（不采用）：能让 Pod 与卷相遇，但为一个缓存实例扩一组节点，代价和交付时间都远超问题本身；存储类不改，下一个 PVC 仍可能落在错误的可用区。何时适用：batch 池本来就计划跨可用区部署，且扩容已在进行。

### 证据解释

**查看 report-cache 的 Pod**：Pod 没有被分配到任何节点，还停在调度阶段，问题不在节点上的挂载或容器启动。修复后新 Pod 在 batch 节点 node-b2 上运行，这是状态复验。

**查看调度失败的原因**：6 个节点被分成两类：3 个不满足 Pod 的节点选择，3 个与卷的节点亲和冲突。没有一个节点是因为 CPU 或内存不足被排除。能满足 pool=batch 的恰好是另外 3 个节点，它们却与卷冲突。修复后旧 Pod 已不存在，该 Pod 没有新的调度失败事件。

**查看 PVC 的绑定状态**：PVC 是 Bound，看起来存储已就绪，这正是容易误判的地方：绑定只说明卷已经创建并与 PVC 配对，不说明卷所在位置与 Pod 能去的节点相容。修复后 PVC 绑定到新卷，存储类变为 fast-ssd-wffc。

**查看卷的节点亲和**：卷只能被 zone-a 的节点使用。修复后的新卷位于 zone-b，与 batch 节点所在的可用区一致。

**查看存储类的绑定模式**：fast-ssd 使用 Immediate：PVC 一创建就供应卷，此时还不知道 Pod 会去哪里，供应器按自己的规则选了 zone-a。fast-ssd-wffc 使用 WaitForFirstConsumer，会等 Pod 调度后再按所选节点的拓扑供应卷。存储类本身没有改动，修复前后一致。

**查看节点的可用区与节点池**：batch 节点全部在 zone-b，zone-a 只有 general 节点。Pod 的节点选择与卷的节点亲和没有交集，调度器无论如何都找不到节点。节点没有变化，修复前后一致。

**请求一次报表汇总页**：修复前每次都绕过缓存直接查库，约 8 秒返回。修复后缓存在线，0.4 秒返回，这是业务层复验。首次请求仍需预热，复验时应连续请求几次再看。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：events、pv、sc。处置生效后重新检查：pod、pv、business。

### 查看 report-cache 的 Pod

```bash
kubectl get pods -n cache -l app=report-cache -o wide
```

<details>
<summary>展开修复后观察</summary>

```text
NAME                            READY   STATUS    RESTARTS   AGE   IP              NODE      NOMINATED NODE   READINESS GATES
report-cache-6c9f7d8b5-w7q4m    1/1     Running   0          2m    198.51.100.142  node-b2   <none>           <none>
```

</details>

### 查看卷的节点亲和

```bash
kubectl get pv $(kubectl get pvc -n cache report-cache-data -o jsonpath='{.spec.volumeName}') -o jsonpath='{.spec.nodeAffinity.required}{"\n"}'
```

<details>
<summary>展开修复后观察</summary>

```text
{"nodeSelectorTerms":[{"matchExpressions":[{"key":"topology.kubernetes.io/zone","operator":"In","values":["zone-b"]}]}]}
```

</details>

### 请求一次报表汇总页

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' https://report.atlas.example/api/summary
```

<details>
<summary>展开修复后观察</summary>

```text
200 0.412
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看调度失败的原因

```text
No resources found in cache namespace.
```

### 查看 PVC 的绑定状态

```text
NAME                STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS    VOLUMEATTRIBUTESCLASS   AGE
report-cache-data   Bound    pvc-8b7d2f40-1e6c-4a93-b5d7-0c9e3a6f21d8   20Gi       RWO            fast-ssd-wffc   <unset>                 2m
```

### 查看存储类的绑定模式

```text
NAME            PROVISIONER         BINDING
fast-ssd        csi.atlas.example   Immediate
fast-ssd-wffc   csi.atlas.example   WaitForFirstConsumer
```

### 查看节点的可用区与节点池

```text
NAME      STATUS   ROLES    AGE   VERSION    ZONE     POOL
node-a1   Ready    <none>   88d   v1.34.10   zone-a   general
node-a2   Ready    <none>   88d   v1.34.10   zone-a   general
node-a3   Ready    <none>   88d   v1.34.10   zone-a   general
node-b1   Ready    <none>   41d   v1.34.10   zone-b   batch
node-b2   Ready    <none>   41d   v1.34.10   zone-b   batch
node-b3   Ready    <none>   41d   v1.34.10   zone-b   batch
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：存储类 fast-ssd 的 volumeBindingMode 是 Immediate。report-cache 上线时 PVC 先被创建，供应器在不知道 Pod 去向的情况下把卷建在 zone-a；Deployment 要求运行在 batch 节点池，而 batch 节点全部在 zone-b。卷的节点亲和与 Pod 的节点选择没有交集，Pod 一直无法调度。

**机制**：Immediate 模式下，PVC 创建即触发供应和绑定，PV 的节点亲和由供应器按卷的实际位置写入。调度器的卷绑定检查会排除与已绑定 PV 节点亲和不符的节点，报告 volume node affinity conflict。WaitForFirstConsumer 把供应推迟到 Pod 调度之后，供应器会使用所选节点的拓扑，两类约束因此能一起满足。

**预防**：对有拓扑限制的块存储，默认使用 WaitForFirstConsumer 的存储类；在评审中检查新服务的节点约束与存储类的绑定模式是否相容；监控长时间 Pending 且调度消息包含 volume node affinity conflict 的 Pod。

**边界与反例**：若 PVC 本身是 Pending，先查供应器和存储类；若 Pod 已分配到节点却停在 ContainerCreating，问题在附加或挂载阶段；若调度消息是资源不足，与卷无关。已有数据的卷不能用重建 PVC 的方式处理，需要先做跨可用区的数据迁移。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

PVC 已绑定时，卷与 Pod 的拓扑能相遇吗？

卷已 Bound 且有可用区亲和，两区各有资源充足的健康节点，无其他过滤或 CSI 故障。只判断调度拓扑交集，不把存在候选写成挂载或业务成功。

| 组别 | Pod 允许的可用区 | 已绑定卷所在区 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仅 zone-a | zone-a | zone-a 存在拓扑候选 | Pod 允许集合与卷亲和在 zone-a 相交。Bound 仅说明绑定关系，节点附加与文件系统挂载仍需后续确认。 | 比较 Pod 节点约束、PV 节点亲和及候选节点区标签，再看绑定节点。 |
| B | 仅 zone-a | zone-b | 无拓扑交集，调度等待 | Pod 只能去 zone-a，已绑定卷却限制 zone-b。其他区空闲资源再多，也不能满足这两个硬约束。 | 按节点列出 Pod 选择与卷亲和的过滤结果，并核对调度事件。 |
| C | 仅 zone-b | zone-a | 无拓扑交集，卷仍可 Bound | 卷在 zone-a，Pod 仅允许 zone-b。PVC 的绑定状态不会自动使卷迁区，也不会解除 Pod 的节点约束。 | 核对 PVC 对应的准确 PV、其区亲和与 Pod 允许区，避免比较错卷。 |
| D | 仅 zone-b | zone-b | zone-b 存在拓扑候选 | 两个约束在 zone-b 相交，调度可继续考虑该区节点。若仍在等待，应区分其他调度条件与随后附加挂载阶段。 | 查看调度绑定、卷附加与挂载事件各自的时间，不用 Bound 代替后两项。 |

</details>

## 独立复现与预检

kind 集群，包含 kind-worker 和 kind-worker2 两个工作节点，使用 kind 默认的 standard 存储类（local-path，WaitForFirstConsumer，回收策略 Delete）。第 2 条预检不符合时停止。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
kubectl get node kind-worker kind-worker2 -o name && kubectl get storageclass standard -o jsonpath='{.volumeBindingMode} {.reclaimPolicy}{"\n"}'
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NS=atlas-pvc-$RUN && kubectl create namespace "$NS" && kubectl label namespace "$NS" atlas.example/lab-run="$RUN"
printf '%s' '{"apiVersion":"v1","kind":"PersistentVolumeClaim","metadata":{"name":"data"},"spec":{"accessModes":["ReadWriteOnce"],"storageClassName":"standard","resources":{"requests":{"storage":"64Mi"}}}}' | kubectl apply -n "$NS" -f -
kubectl -n "$NS" run w1 --image=busybox:1.36.1 --restart=Never --overrides='{"spec":{"nodeSelector":{"kubernetes.io/hostname":"kind-worker"},"volumes":[{"name":"d","persistentVolumeClaim":{"claimName":"data"}}],"containers":[{"name":"w1","image":"busybox:1.36.1","command":["sleep","3600"],"volumeMounts":[{"name":"d","mountPath":"/data"}]}]}}'
kubectl -n "$NS" wait --for=condition=Ready pod/w1 --timeout=120s && export PV=$(kubectl -n "$NS" get pvc data -o jsonpath='{.spec.volumeName}') && kubectl get pv "$PV" -o jsonpath='{.spec.nodeAffinity.required}{"\n"}'
kubectl -n "$NS" delete pod w1 --wait=true && kubectl -n "$NS" run w2 --image=busybox:1.36.1 --restart=Never --overrides='{"spec":{"nodeSelector":{"kubernetes.io/hostname":"kind-worker2"},"volumes":[{"name":"d","persistentVolumeClaim":{"claimName":"data"}}],"containers":[{"name":"w2","image":"busybox:1.36.1","command":["sleep","3600"],"volumeMounts":[{"name":"d","mountPath":"/data"}]}]}}'
sleep 10; kubectl -n "$NS" get pod w2; kubectl -n "$NS" get events --field-selector involvedObject.name=w2,reason=FailedScheduling
```

预期与验证：预检输出两个节点名和 WaitForFirstConsumer Delete。w1 运行后，PV 的节点亲和是 kubernetes.io/hostname In \[kind-worker\]：延迟绑定按第一个使用者所在的节点供应卷。w2 被限定到 kind-worker2，保持 Pending，调度事件中出现 volume node affinity conflict。具体的节点计数与附加文本随集群而定，以冲突原因为判断依据。

## 清理

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。随后 kubectl get pv "$PV" 应返回 NotFound；若该 PV 仍以 Released 状态存在，先确认 kubectl get pv "$PV" -o jsonpath='{.spec.claimRef.namespace}' 输出等于 $NS，再执行 kubectl delete pv "$PV"，不删除其他 PV。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本案的集群、节点、卷名、事件与命令输出为教学推演，不是实测样本。调度消息的结构参照课程 Kubernetes 实验包在 v1.34.10 上实测的 FailedScheduling 文本（观察项 k8s-pending-selector，只覆盖节点选择不匹配），其中卷冲突部分为推演。Immediate 与 WaitForFirstConsumer 的语义以 Kubernetes 存储类文档为准。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

- [Kubernetes 文档：Storage Classes（Volume Binding Mode）](<https://kubernetes.io/docs/concepts/storage/storage-classes/#volume-binding-mode>)
- [Kubernetes 文档：Persistent Volumes（Node Affinity）](<https://kubernetes.io/docs/concepts/storage/persistent-volumes/#node-affinity>)
- [Kubernetes 文档：Topology-Aware Volume Provisioning](<https://kubernetes.io/blog/2018/10/11/topology-aware-volume-provisioning-in-kubernetes/>)

## 关联课程与演练

- [pvc-csi](pvc-csi.md)
- [scheduler](scheduler.md)
- [volume-mount](volume-mount.md)
- [pending-fit](pending-fit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
