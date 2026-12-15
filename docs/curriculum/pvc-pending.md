<a id="卷已绑定pod-却无处可去"></a>

# 卷已经绑好了，报表缓存还是排不上节点

## 现场问题

13:40 新服务 report-cache 上线，Deployment 要求运行在 batch 节点池。25 分钟后 Pod 仍是 Pending。它的 PVC report-cache-data 已经 Bound，batch 节点的 CPU 和内存都空着一大截。

影响：报表服务拿不到缓存，每次查询都直接打到数据库，汇总页响应从约 0.4 秒变成约 8 秒，数据库读负载明显上升。

<details>
<summary>看案情提要</summary>

13:40 上线的 report-cache 25 分钟后仍是 Pending，PVC 已 Bound，batch 节点也很空。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/pvc-pending) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看 report-cache 的 Pod

```bash
kubectl get pods -n cache -l app=report-cache -o wide
```

<details>
<summary>看检查线索</summary>

STATUS 和 NODE 要一起看，Pending 本身不能区分所有等待阶段。NODE 尚未分配时，应从调度事件缩小范围。有了节点名后，附加、挂载和启动是否完成仍要分别查。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

MESSAGE 中逐项列出调度遇到的限制，先区分 Pod 节点选择、卷亲和与资源条件。各原因的节点计数可能重叠，不能一律相加当作互斥分组。具体哪些节点同时满足约束，还需查询标签和对象配置。此命令固定查询一个旧 Pod 名，空结果不说明其他 Pod 没有调度失败。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

看 STATUS、VOLUME 和 STORAGECLASS，先确认 PVC 当前对应哪个 PV。Bound 只表示绑定关系成立，卷的位置和 Pod 的候选节点是否相容，还需查看 PV 亲和与节点标签。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

读取 matchExpressions 时，把 key、operator 和 values 连在一起看，它们共同定义可用节点的条件。命令每次都从 PVC 取当前卷名，前后比较前先确认是否还是同一个 PV。节点是否符合条件还需另查标签。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
{"nodeSelectorTerms":[{"matchExpressions":[{"key":"topology.kubernetes.io/zone","operator":"In","values":["zone-a"]}]}]}
```

</details>

### 查看存储类的绑定模式

```bash
kubectl get sc -o custom-columns=NAME:.metadata.name,PROVISIONER:.provisioner,BINDING:.volumeBindingMode
```

<details>
<summary>看检查线索</summary>

NAME 对应存储类，BINDING 表示何时处理卷的供应与绑定。Immediate 会尽早处理，WaitForFirstConsumer 会延后到调度器结合使用卷的 Pod 选择节点时处理，并非等 Pod 已完成调度再开始。当前 PVC 使用哪一类，需要另查 PVC 的 STORAGECLASS。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

按 NAME 逐行读 ZONE 和 POOL，找出同时符合 Pod 节点约束与 PV 亲和的节点。这张表只给标签和节点状态，不包含 Pod 的选择条件、卷亲和或资源余量，缺哪一项就另查哪一项。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

第一列是 HTTP 状态码，第二列是这次请求的总耗时，单位为秒。用相同请求连续观察延迟变化。要确认是否命中缓存，还需缓存指标或应用日志，耗时本身不能证明。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
200 7.926
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. PVC 还没有绑定到卷
2. 卷建在了 Pod 去不了的可用区
3. CSI 挂载失败
4. batch 节点的 CPU 或内存不足

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 去掉 pool 节点选择

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl -n cache patch deployment report-cache --type=json -p '[{"op":"remove","path":"/spec/template/spec/nodeSelector"}]'
```

</details>

2. 按延迟绑定类重建空 PVC

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl -n cache scale deployment report-cache --replicas=0
kubectl -n cache delete pvc report-cache-data
kubectl -n cache apply -f report-cache-data.yaml   # 同名 PVC，storageClassName 改为 fast-ssd-wffc
kubectl -n cache scale deployment report-cache --replicas=1
```

</details>

3. 修改 PV 的节点亲和

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
kubectl patch pv pvc-3c1e7a92-5b4d-4f0e-9a61-d2b8c7e04f15 --type=merge -p '{"spec":{"nodeAffinity":{"required":{"nodeSelectorTerms":[{"matchExpressions":[{"key":"topology.kubernetes.io/zone","operator":"In","values":["zone-b"]}]}]}}}}'
```

</details>

4. 在 zone-a 新增 batch 节点

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
# 演练模拟：在 zone-a 扩出带 pool=batch 标签的节点
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- PVC 还没有绑定到卷（不成立）：PVC 已经是 Bound，也查得到对应的 PV。PVC 停在 Pending、事件提示的是 waiting for first consumer 以外的供应失败，或者调度消息里出现 unbound immediate PersistentVolumeClaims 时，才回到绑定上查。
- 卷建在了 Pod 去不了的可用区（成立）：存储类是 Immediate，卷在 PVC 创建时就供应到了 zone-a，Pod 要求的 batch 节点却全在 zone-b。调度消息里 3 个节点因节点选择被排除，另外 3 个因卷的节点亲和被排除，两边没有交集。
- CSI 挂载失败（不成立）：Pod 还没分到节点，挂载发生在调度之后，根本还没开始，也没有 FailedMount 或 FailedAttachVolume 事件。等 Pod 已经分到节点却停在 ContainerCreating、事件里出现挂载或附加失败，才轮到 CSI。
- batch 节点的 CPU 或内存不足（不成立）：调度消息里没有 Insufficient cpu 或 Insufficient memory，3 个 batch 节点都是因为卷冲突被排除的。调度消息列出资源不足，或者 batch 节点的已分配请求接近可分配量时，才查资源。

### 处置说明

- 去掉 pool 节点选择（不采用）：Pod 会被调度到 zone-a 的 general 节点并马上运行，但违背了缓存要放在 batch 节点池的部署要求，还会挤占在线业务的节点。节点池约束只是临时偏好、可以接受跑在 general 节点上时，才这样做。
- 按延迟绑定类重建空 PVC（有效）：这个 PVC 随新服务创建，还没被任何 Pod 用过，里面没有数据，缓存也能重新预热，重建不丢数据。延迟绑定让调度器结合 Pod 的 batch 节点要求选择可用拓扑，供应器据此在 zone-b 供应卷，卷的供应与绑定要和调度过程协调，并非等 Pod 完成节点绑定后才开始。改完复查 Pod 是否 Running、新 PV 的节点亲和是不是 zone-b，再请求汇总页。卷里已有要保留的数据时，要先迁移，不能直接删。
- 修改 PV 的节点亲和（不采用）：API 会拒绝，PV 的节点亲和创建后不可变。就算改得动，云盘实体还在 zone-a，zone-b 的节点也挂不上。这个做法没有适用的场景，节点亲和由供应器按卷的实际位置写入，要换位置就迁移数据或重建卷。
- 在 zone-a 新增 batch 节点（不采用）：能让 Pod 和卷碰到一起，但为一个缓存实例扩一组节点，花费和交付时间都远超问题本身。存储类不改，下一个 PVC 照样可能落错可用区。如果 batch 池本来就计划跨可用区部署，扩容也已经在进行，可以顺势这样做。

### 证据解释

**查看 report-cache 的 Pod**：STATUS 和 NODE 要一起看，Pending 本身不能区分所有等待阶段。NODE 尚未分配时，应从调度事件缩小范围。有了节点名后，附加、挂载和启动是否完成仍要分别查。

**查看调度失败的原因**：MESSAGE 中逐项列出调度遇到的限制，先区分 Pod 节点选择、卷亲和与资源条件。各原因的节点计数可能重叠，不能一律相加当作互斥分组。具体哪些节点同时满足约束，还需查询标签和对象配置。此命令固定查询一个旧 Pod 名，空结果不说明其他 Pod 没有调度失败。

**查看 PVC 的绑定状态**：看 STATUS、VOLUME 和 STORAGECLASS，先确认 PVC 当前对应哪个 PV。Bound 只表示绑定关系成立，卷的位置和 Pod 的候选节点是否相容，还需查看 PV 亲和与节点标签。

**查看卷的节点亲和**：读取 matchExpressions 时，把 key、operator 和 values 连在一起看，它们共同定义可用节点的条件。命令每次都从 PVC 取当前卷名，前后比较前先确认是否还是同一个 PV。节点是否符合条件还需另查标签。

**查看存储类的绑定模式**：NAME 对应存储类，BINDING 表示何时处理卷的供应与绑定。Immediate 会尽早处理，WaitForFirstConsumer 会延后到调度器结合使用卷的 Pod 选择节点时处理，并非等 Pod 已完成调度再开始。当前 PVC 使用哪一类，需要另查 PVC 的 STORAGECLASS。

**查看节点的可用区与节点池**：按 NAME 逐行读 ZONE 和 POOL，找出同时符合 Pod 节点约束与 PV 亲和的节点。这张表只给标签和节点状态，不包含 Pod 的选择条件、卷亲和或资源余量，缺哪一项就另查哪一项。

**请求一次报表汇总页**：第一列是 HTTP 状态码，第二列是这次请求的总耗时，单位为秒。用相同请求连续观察延迟变化。要确认是否命中缓存，还需缓存指标或应用日志，耗时本身不能证明。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：存储类 fast-ssd 的 volumeBindingMode 是 Immediate。report-cache 上线时先创建了 PVC，供应器在不知道 Pod 去向的情况下把卷建在了 zone-a。Deployment 要求运行在 batch 节点池，而 batch 节点全在 zone-b。卷的节点亲和和 Pod 的节点选择没有交集，Pod 一直调度不出去。

**机制**：Immediate 模式下，PVC 一创建就触发供应和绑定，PV 的节点亲和由供应器按卷的实际位置写入。调度器做卷绑定检查时，会排除与已绑定 PV 的节点亲和不符的节点，报 volume node affinity conflict。WaitForFirstConsumer 让卷的供应与绑定结合使用它的 Pod 的调度约束进行。调度器先据这些约束选择合适的节点拓扑，供应器据此建卷，再协调卷绑定与 Pod 的节点绑定，避免卷先落在 Pod 去不了的位置。

回头看证据。Pod 没有分到任何节点，停在调度阶段，问题不在节点上的挂载或容器启动。调度消息把 6 个节点分成两组，3 个不满足 Pod 的节点选择，3 个和卷的节点亲和冲突，没有一个是因为 CPU 或内存不够被排除的。PVC 是 Bound，用的存储类是 fast-ssd，这正是容易看走眼的地方。PV 的节点亲和只允许 zone-a。fast-ssd 是 Immediate，卷在 PVC 创建时就由供应器按自己的规则建在了 zone-a。节点表显示 batch 节点全在 zone-b，zone-a 只有 general 节点，满足 pool=batch 的恰好是与卷冲突的那 3 台，两个圈没有交集，调度器无论如何也找不到节点。缓存不可用期间，汇总页每次直接查库，约 8 秒才返回。

修复后的复验分两层。状态层：新 Pod 在 batch 节点 node-b2 上运行。PVC 绑定到了新卷，存储类变为 fast-ssd-wffc，新 PV 的节点亲和是 zone-b，和 batch 节点所在的可用区一致。存储类和节点本身都没改动。旧 Pod 已不存在，所以按旧 Pod 名查不到新的调度失败事件，这一条只能算辅助。业务层：汇总页 0.4 秒返回，首次请求要预热，连续请求几次后再下结论。

**预防**：有拓扑限制的块存储，默认使用 WaitForFirstConsumer 的存储类。评审新服务时，检查它的节点约束和存储类的绑定模式是否相容。对长时间 Pending、调度消息含 volume node affinity conflict 的 Pod 告警。

**边界与反例**：PVC 本身是 Pending 时，先查供应器和存储类。Pod 已分配到节点却停在 ContainerCreating，问题在附加或挂载阶段。调度消息说的是资源不足时，与卷无关。已有数据的卷不能用重建 PVC 的方式处理，要先做跨可用区的数据迁移。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| Deployment report-cache | 节点约束允许去哪里 |
| PVC report-cache-data | 绑定的到底是哪个卷 |
| CSI 供应器 | 供应时知道消费节点吗 |
| PV 节点亲和 | 卷亲和对应的实际位置 |
| 调度器 | 两类过滤有没有交集 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查看调度失败的原因、查看卷的节点亲和、查看存储类的绑定模式。处置生效后重新检查：查看 report-cache 的 Pod、查看卷的节点亲和、请求一次报表汇总页。

### 查看 report-cache 的 Pod

```bash
kubectl get pods -n cache -l app=report-cache -o wide
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                            READY   STATUS    RESTARTS   AGE   IP              NODE      NOMINATED NODE   READINESS GATES
report-cache-6c9f7d8b5-w7q4m    1/1     Running   0          2m    198.51.100.142  node-b2   <none>           <none>
```

STATUS 和 NODE 要一起看，Pending 本身不能区分所有等待阶段。NODE 尚未分配时，应从调度事件缩小范围。有了节点名后，附加、挂载和启动是否完成仍要分别查。

</details>

### 查看卷的节点亲和

```bash
kubectl get pv $(kubectl get pvc -n cache report-cache-data -o jsonpath='{.spec.volumeName}') -o jsonpath='{.spec.nodeAffinity.required}{"\n"}'
```

<details>
<summary>看修复后输出与读法</summary>

```text
{"nodeSelectorTerms":[{"matchExpressions":[{"key":"topology.kubernetes.io/zone","operator":"In","values":["zone-b"]}]}]}
```

读取 matchExpressions 时，把 key、operator 和 values 连在一起看，它们共同定义可用节点的条件。命令每次都从 PVC 取当前卷名，前后比较前先确认是否还是同一个 PV。节点是否符合条件还需另查标签。

</details>

### 请求一次报表汇总页

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' https://report.atlas.example/api/summary
```

<details>
<summary>看修复后输出与读法</summary>

```text
200 0.412
```

第一列是 HTTP 状态码，第二列是这次请求的总耗时，单位为秒。用相同请求连续观察延迟变化。要确认是否命中缓存，还需缓存指标或应用日志，耗时本身不能证明。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

### 查看调度失败的原因

```bash
kubectl get events -n cache --field-selector involvedObject.name=report-cache-6c9f7d8b5-k2v8n,reason=FailedScheduling
```

<details>
<summary>看修复后输出与读法</summary>

```text
No resources found in cache namespace.
```

MESSAGE 中逐项列出调度遇到的限制，先区分 Pod 节点选择、卷亲和与资源条件。各原因的节点计数可能重叠，不能一律相加当作互斥分组。具体哪些节点同时满足约束，还需查询标签和对象配置。此命令固定查询一个旧 Pod 名，空结果不说明其他 Pod 没有调度失败。

</details>

### 查看 PVC 的绑定状态

```bash
kubectl get pvc -n cache report-cache-data
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS    VOLUMEATTRIBUTESCLASS   AGE
report-cache-data   Bound    pvc-8b7d2f40-1e6c-4a93-b5d7-0c9e3a6f21d8   20Gi       RWO            fast-ssd-wffc   <unset>                 2m
```

看 STATUS、VOLUME 和 STORAGECLASS，先确认 PVC 当前对应哪个 PV。Bound 只表示绑定关系成立，卷的位置和 Pod 的候选节点是否相容，还需查看 PV 亲和与节点标签。

</details>

### 查看存储类的绑定模式

```bash
kubectl get sc -o custom-columns=NAME:.metadata.name,PROVISIONER:.provisioner,BINDING:.volumeBindingMode
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME            PROVISIONER         BINDING
fast-ssd        csi.atlas.example   Immediate
fast-ssd-wffc   csi.atlas.example   WaitForFirstConsumer
```

NAME 对应存储类，BINDING 表示何时处理卷的供应与绑定。Immediate 会尽早处理，WaitForFirstConsumer 会延后到调度器结合使用卷的 Pod 选择节点时处理，并非等 Pod 已完成调度再开始。当前 PVC 使用哪一类，需要另查 PVC 的 STORAGECLASS。

</details>

### 查看节点的可用区与节点池

```bash
kubectl get nodes -L topology.kubernetes.io/zone,pool
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME      STATUS   ROLES    AGE   VERSION    ZONE     POOL
node-a1   Ready    <none>   88d   v1.34.10   zone-a   general
node-a2   Ready    <none>   88d   v1.34.10   zone-a   general
node-a3   Ready    <none>   88d   v1.34.10   zone-a   general
node-b1   Ready    <none>   41d   v1.34.10   zone-b   batch
node-b2   Ready    <none>   41d   v1.34.10   zone-b   batch
node-b3   Ready    <none>   41d   v1.34.10   zone-b   batch
```

按 NAME 逐行读 ZONE 和 POOL，找出同时符合 Pod 节点约束与 PV 亲和的节点。这张表只给标签和节点状态，不包含 Pod 的选择条件、卷亲和或资源余量，缺哪一项就另查哪一项。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

PVC 已经绑定时，卷和 Pod 的拓扑还能碰上吗？

卷已 Bound 且带可用区亲和，两个区都有资源充足的健康节点，没有其他过滤条件或 CSI 故障。只判断调度拓扑有没有交集，有候选不等于挂载或业务成功。

| 组别 | Pod 允许的可用区 | 已绑定卷所在区 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仅 zone-a | zone-a | zone-a 有拓扑候选 | Pod 允许的范围和卷的亲和在 zone-a 相交。Bound 只说明绑定关系，节点附加和文件系统挂载还要另外确认。 | 比较 Pod 的节点约束、PV 节点亲和和候选节点的区标签，再看绑定到了哪个节点。 |
| B | 仅 zone-a | zone-b | 拓扑无交集，调度等待 | Pod 只能去 zone-a，已绑定的卷却限定 zone-b。另一个区空闲资源再多，也满足不了这两个硬约束。 | 逐个节点列出 Pod 选择和卷亲和的过滤结果，再核对调度事件。 |
| C | 仅 zone-b | zone-a | 拓扑无交集，卷仍是 Bound | 卷在 zone-a，Pod 只允许 zone-b。PVC 的绑定状态不会让卷换区，也不会解除 Pod 的节点约束。 | 核对 PVC 实际对应的 PV、它的区亲和和 Pod 允许的区，别比错了卷。 |
| D | 仅 zone-b | zone-b | zone-b 有拓扑候选 | 两个约束在 zone-b 相交，调度可以继续考虑这个区的节点。还在等待的话，要分清是其他调度条件，还是后面的附加挂载阶段。 | 分别看调度绑定、卷附加和挂载事件的时间，不用 Bound 代替后两项。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一个 kind 集群，包含 kind-worker 和 kind-worker2 两个工作节点，使用 kind 默认的 standard 存储类（local-path，WaitForFirstConsumer，回收策略 Delete）。第 2 条预检的结果对不上时，停止实验。动手前用 kubectl config current-context 确认当前指向本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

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

预期与验证：预检输出两个节点名和 WaitForFirstConsumer Delete。w1 运行后，PV 的节点亲和是 kubernetes.io/hostname In \[kind-worker\]，延迟绑定按第一个使用者所在的节点供应了卷。w2 被限定到 kind-worker2，停在 Pending，调度事件里出现 volume node affinity conflict。具体的节点计数和附加文本随集群而定，以冲突原因为准。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。随后 kubectl get pv "$PV" 应返回 NotFound；若该 PV 仍以 Released 状态存在，先确认 kubectl get pv "$PV" -o jsonpath='{.spec.claimRef.namespace}' 输出等于 $NS，再执行 kubectl delete pv "$PV"，不删除其他 PV。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的集群、节点、卷名、事件与命令输出为教学推演，不是实测样本。调度消息的结构参照课程 Kubernetes 实验包在 v1.34.10 上实测的 FailedScheduling 文本（观察项 k8s-pending-selector，只覆盖节点选择不匹配），其中卷冲突的部分为推演。Immediate 与 WaitForFirstConsumer 的语义以 Kubernetes 存储类文档为准。

实验命令未经课程作者在主机或集群上执行，属于未实测步骤，预期结果按官方文档与机制推演，实际输出以读者环境为准。

内容修订：1。

- [Kubernetes 文档：Storage Classes（Volume Binding Mode）](<https://kubernetes.io/docs/concepts/storage/storage-classes/#volume-binding-mode>)
- [Kubernetes 文档：Persistent Volumes（Node Affinity）](<https://kubernetes.io/docs/concepts/storage/persistent-volumes/#node-affinity>)
- [Kubernetes 文档：Topology-Aware Volume Provisioning](<https://kubernetes.io/blog/2018/10/11/topology-aware-volume-provisioning-in-kubernetes/>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [从 PVC 追到容器里的 /data](pvc-csi.md)
- [给 Pod 换一个选节点条件](scheduler.md)
- [容器换了，文件该到哪里找？](volume-mount.md)
- [内存还空着一大半，扩出来的副本却排不上](pending-fit.md)

</details>

上一篇：[扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md) · 下一篇：[DiskPressure 在三台渲染节点之间来回跳](disk-pressure.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
