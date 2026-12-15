# 知识库升级卡在挂载

单副本知识库升级到 2.12.0，新 Pod 一直 ContainerCreating，旧 Pod 还在服务。要弄清新 Pod 卡在挂载的哪一步，以及怎样安全地完成升级。

值班演练 · 第 16 项 · 预计 20 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/mount-fail) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| Deployment wiki | 策略允许新旧对象如何共存 |
| 新旧 Pod | 分别核对位置与终止阶段 |
| attach/detach 控制器 | 先分清附加与挂载 |
| VolumeAttachment | 记录对应哪个节点与卷 |
| 块存储卷 wiki-data | 访问模式限制哪一种并用 |

## 现场问题

20:15 wiki 从 2.11.3 升级到 2.12.0。新 Pod 被调度到 node-c，22 分钟仍是 ContainerCreating；旧 Pod 在 node-a 上正常运行。存储类 block-ssd 一直工作正常，同一节点上其他使用块存储的 Pod 没有异常。

影响：2.11.3 存在附件上传缺陷，2.12.0 是它的修复版本。升级卡住期间，用户上传附件持续失败，浏览与编辑页面不受影响。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看 wiki 的 Pod 与所在节点

```bash
kubectl get pods -n wiki -o wide
```

<details>
<summary>展开故障时观察</summary>

```text
NAME                   READY   STATUS              RESTARTS   AGE    IP              NODE     NOMINATED NODE   READINESS GATES
wiki-5c8d7f6b9-k4m2x   1/1     Running             0          31d    198.51.100.19   node-a   <none>           <none>
wiki-7d9f4b8c6-p2w9t   0/1     ContainerCreating   0          22m    <none>          node-c   <none>           <none>
```

</details>

### 查看新 Pod 的事件

```bash
kubectl describe pod wiki-7d9f4b8c6-p2w9t -n wiki | sed -n '/^Events:/,$p'
```

<details>
<summary>展开故障时观察</summary>

```text
Events:
  Type     Reason              Age                 From                     Message
  ----     ------              ----                ----                     -------
  Normal   Scheduled           22m                 default-scheduler        Successfully assigned wiki/wiki-7d9f4b8c6-p2w9t to node-c
  Warning  FailedAttachVolume  22m                 attachdetach-controller  Multi-Attach error for volume "pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40" Volume is already used by pod(s) wiki-5c8d7f6b9-k4m2x
  Warning  FailedMount         2m (x10 over 20m)   kubelet                  Unable to attach or mount volumes: unmounted volumes=[data], unattached volumes=[data], failed to process volumes=[]: timed out waiting for the condition
```

</details>

### 查看卷的访问模式

```bash
kubectl get pvc -n wiki wiki-data
```

<details>
<summary>展开故障时观察</summary>

```text
NAME        STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
wiki-data   Bound    pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40   50Gi       RWO            block-ssd      <unset>                 214d
```

</details>

### 查看卷当前附加在哪个节点

```bash
kubectl get volumeattachment -o custom-columns=PV:.spec.source.persistentVolumeName,NODE:.spec.nodeName,ATTACHED:.status.attached | grep -E '^PV|pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40'
```

<details>
<summary>展开故障时观察</summary>

```text
PV                                         NODE     ATTACHED
pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40   node-a   true
```

</details>

### 查看副本数与发布策略

```bash
kubectl get deployment wiki -n wiki -o jsonpath='{.spec.replicas} {.spec.strategy}{"\n"}'
```

<details>
<summary>展开故障时观察</summary>

```text
1 {"rollingUpdate":{"maxSurge":"25%","maxUnavailable":"25%"},"type":"RollingUpdate"}
```

</details>

### 上传一个测试附件并查看版本

```bash
curl -s -o /dev/null -w '%{http_code}\n' -F 'file=@atlas-sample.pdf' https://wiki.atlas.example/api/pages/42/attachments; curl -sI https://wiki.atlas.example/ | grep -i '^x-wiki-version'
```

<details>
<summary>展开故障时观察</summary>

```text
500
x-wiki-version: 2.11.3
```

</details>

## 提出判断与处置

### 判断候选

1. 新旧 Pod 争用同一块 RWO 卷
2. CSI 驱动在 node-c 上故障
3. 卷的文件系统损坏
4. node-c 的卷数量达到上限

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 删除旧节点的卷附加记录

```bash
# 演练模拟：删除 pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40 在 node-a 上的 VolumeAttachment
```

2. 把 PVC 改成 ReadWriteMany

```bash
kubectl -n wiki patch pvc wiki-data -p '{"spec":{"accessModes":["ReadWriteMany"]}}'
```

3. 改用 Recreate 策略完成发布

```bash
# 在已通知的维护窗口内执行，预计停服约 1 分钟
kubectl -n wiki patch deployment wiki --type=merge -p '{"spec":{"strategy":{"type":"Recreate","rollingUpdate":null}}}'
kubectl -n wiki rollout status deployment/wiki
```

4. 把副本数扩到 2

```bash
kubectl -n wiki scale deployment wiki --replicas=2
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 新旧 Pod 争用同一块 RWO 卷（成立）：卷附加在旧 Pod 所在的 node-a，控制器报告 Multi-Attach；默认滚动参数在单副本下要求先启动新 Pod 再删除旧 Pod，新 Pod 被调度到另一节点，只能等卷释放，而旧 Pod 要等新 Pod 就绪才会删除。
- CSI 驱动在 node-c 上故障（不成立）：推翻依据：失败发生在控制器决定是否附加的阶段，还没有调用驱动；node-c 上其他块存储 Pod 正常。何时再考虑：事件或 VolumeAttachment 中出现驱动返回的 rpc error，或 node-c 上的 CSI 节点插件不就绪。
- 卷的文件系统损坏（不成立）：推翻依据：旧 Pod 仍在正常读写这个卷；新 Pod 连附加都没有完成，还没有到挂载文件系统的步骤。何时再考虑：附加成功后挂载报错，提示文件系统需要修复或类型不符。
- node-c 的卷数量达到上限（不成立）：推翻依据：调度器已把 Pod 放到 node-c，事件是 Multi-Attach 而不是附加数量超限。何时再考虑：调度消息提示 exceed max volume count，或附加时存储后端报告设备数量上限。

### 处置说明

- 删除旧节点的卷附加记录（不采用）：旧 Pod 仍在写这个卷，强制解除附加可能导致数据损坏；只要旧 Pod 还在使用，控制器也会重新建立附加记录。何时适用：旧节点已确认关机或失联，卷无法正常解除附加，并且已按存储后端的流程确认没有写入。
- 把 PVC 改成 ReadWriteMany（不采用）：已绑定 PVC 的访问模式不能修改，API 会拒绝；块存储也不支持多节点读写。何时适用：在设计阶段为需要多副本共享的数据选用支持 RWX 的文件存储。
- 改用 Recreate 策略完成发布（有效）：Recreate 先删除旧 Pod，卷从 node-a 解除附加后，正在等待的新 Pod 就能附加并启动。单副本加 RWO 卷的组合本来就无法做到无中断替换，接受一次短暂停服比强行解除附加安全。改完复查 Pod、卷的附加位置与附件上传。
- 把副本数扩到 2（不采用）：多出的副本同样需要这块 RWO 卷，会多一个卡住的 Pod，问题不变。何时适用：应用的每个副本使用各自的卷（例如 StatefulSet 的卷模板），或共享卷支持多节点读写。

### 证据解释

**查看 wiki 的 Pod 与所在节点**：新旧两个 Pod 同时存在，分别在 node-a 和 node-c。单副本应用在滚动更新时会短暂出现两个副本，这本身是策略的结果。修复后只剩新 Pod 在 node-c 上运行，这是状态复验。

**查看新 Pod 的事件**：attach/detach 控制器拒绝把卷附加到 node-c，原因是它仍被旧 Pod 使用；kubelet 随后等待挂载超时。超时只是结果，第一条 Multi-Attach 才是原因。修复后同一个 Pod 的事件出现附加成功和容器启动。

**查看卷的访问模式**：访问模式是 RWO（ReadWriteOnce）：同一时间只能被一个节点以读写方式挂载。块存储类 block-ssd 的卷同一时间只能附加到一台机器上。修复前后不变。

**查看卷当前附加在哪个节点**：卷附加在旧 Pod 所在的 node-a。只要旧 Pod 还在使用它，控制器就不会解除附加，也不会再附加到 node-c。修复后附加记录转到 node-c。

**查看副本数与发布策略**：默认滚动参数作用在 1 个副本上：maxSurge 向上取整为 1，maxUnavailable 向下取整为 0。控制器必须先让新 Pod 就绪才会删除旧 Pod，而新 Pod 要等旧 Pod 释放卷才能启动，两者互相等待。修复后策略改为 Recreate。

**上传一个测试附件并查看版本**：修复前请求仍由 2.11.3 处理，附件上传失败。修复后版本为 2.12.0，上传返回 201，这是业务层复验。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：events、va、strategy。处置生效后重新检查：pods、va、business。

### 查看 wiki 的 Pod 与所在节点

```bash
kubectl get pods -n wiki -o wide
```

<details>
<summary>展开修复后观察</summary>

```text
NAME                   READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED NODE   READINESS GATES
wiki-7d9f4b8c6-p2w9t   1/1     Running   0          27m   198.51.100.147   node-c   <none>           <none>
```

</details>

### 查看卷当前附加在哪个节点

```bash
kubectl get volumeattachment -o custom-columns=PV:.spec.source.persistentVolumeName,NODE:.spec.nodeName,ATTACHED:.status.attached | grep -E '^PV|pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40'
```

<details>
<summary>展开修复后观察</summary>

```text
PV                                         NODE     ATTACHED
pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40   node-c   true
```

</details>

### 上传一个测试附件并查看版本

```bash
curl -s -o /dev/null -w '%{http_code}\n' -F 'file=@atlas-sample.pdf' https://wiki.atlas.example/api/pages/42/attachments; curl -sI https://wiki.atlas.example/ | grep -i '^x-wiki-version'
```

<details>
<summary>展开修复后观察</summary>

```text
201
x-wiki-version: 2.12.0
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看新 Pod 的事件

```text
Events:
  Type     Reason                  Age                 From                     Message
  ----     ------                  ----                ----                     -------
  Normal   Scheduled               27m                 default-scheduler        Successfully assigned wiki/wiki-7d9f4b8c6-p2w9t to node-c
  Warning  FailedAttachVolume      27m                 attachdetach-controller  Multi-Attach error for volume "pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40" Volume is already used by pod(s) wiki-5c8d7f6b9-k4m2x
  Normal   SuccessfulAttachVolume  2m                  attachdetach-controller  AttachVolume.Attach succeeded for volume "pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40"
  Normal   Pulled                  2m                  kubelet                  Container image "registry.example/atlas/wiki:2.12.0" already present on machine
  Normal   Started                 2m                  kubelet                  Started container: wiki
```

### 查看卷的访问模式

```text
NAME        STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
wiki-data   Bound    pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40   50Gi       RWO            block-ssd      <unset>                 214d
```

### 查看副本数与发布策略

```text
1 {"type":"Recreate"}
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：wiki 是单副本 Deployment，使用一块 RWO 块存储卷，发布策略沿用默认滚动参数。升级时控制器先创建新 Pod，新 Pod 被调度到 node-c；卷仍附加在旧 Pod 所在的 node-a，attach/detach 控制器拒绝多节点附加。新 Pod 不就绪，旧 Pod 就不会被删除，卷也就不会释放，发布停住。

**机制**：Deployment 在单副本下按 maxSurge 1、maxUnavailable 0 滚动，新旧 Pod 会短暂共存。RWO 块存储卷同一时间只能附加到一个节点，attach/detach 控制器在卷仍被其他节点上的 Pod 使用时报告 Multi-Attach，kubelet 等待附加超时后报告 FailedMount。只有旧 Pod 终止、卷解除附加后，新节点才能附加。

**预防**：单副本且使用 RWO 卷的 Deployment 使用 Recreate 策略，或改为 StatefulSet；在发布评审中检查副本数、卷访问模式与发布策略的组合；需要无中断升级的应用改用支持多副本的数据架构。

**边界与反例**：若新 Pod 恰好调度到旧 Pod 所在的节点，RWO 卷允许同节点多个 Pod 共用，发布会成功，问题会以偶发形式出现。若旧节点已失联，卷会卡在附加状态，需要按节点失联流程处理，例如节点关机后使用 out-of-service 污点。若附加成功后挂载失败，问题在文件系统或节点侧挂载。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

RWO 卷限制的是 Pod 数，还是节点并用？

沿用本案只允许单节点读写附加的块存储，访问模式为 RWO。驱动与文件系统正常。仅比较存储准入，同节点挂载不证明应用支持多进程并发写。

| 组别 | 旧 Pod 卷占用 | 新旧节点关系 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍在使用 | 同一节点 | 同节点可共用挂载 | RWO 不等同于单 Pod 独占，同节点多个 Pod 可使用该卷。存储允许不能推出应用并发写安全或版本升级成功。 | 核对新旧 Pod 的节点、卷访问模式及挂载记录，应用并发约束另查。 |
| B | 仍在使用 | 不同节点 | 跨节点附加受阻 | 旧节点仍使用这块单节点附加卷时，新节点不能同时取得读写附加。后续挂载超时需回到较早的附加事件判断。 | 对齐新旧 Pod 节点、VolumeAttachment 和最早附加错误，不只看末尾超时。 |
| C | 已卸载并解除附加 | 同一节点 | 同节点可重新附加挂载 | 旧占用已释放后，同节点重用不再受旧 Pod 阻挡。是否完成附加、挂载、启动，应分别确认。 | 核对旧 Pod 终止与解除附加时刻，再查新 Pod 的附加和挂载状态。 |
| D | 已卸载并解除附加 | 不同节点 | 新节点可获得附加 | 旧节点已正常释放卷，新节点可按流程附加。卷可附加不代表数据已验证，也不意味着允许强制摘除仍在写入的卷。 | 核对旧附加解除、新节点附加成功及挂载结果，再独立验证应用读写。 |

</details>

## 独立复现与预检

第 1、2 条只读，可在任意集群执行。其余步骤只在一次性测试集群中执行，需要至少两个可调度的工作节点，以及一个 attachRequired 为 true 的块存储 CSI（例如云盘 CSI）；会动态创建一块 1Gi 的卷，可能产生费用。local-path、hostPath 这类驱动没有附加步骤，复现不了 Multi-Attach。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
kubectl get csidriver -o custom-columns=NAME:.metadata.name,ATTACH:.spec.attachRequired && kubectl get storageclass -o custom-columns=NAME:.metadata.name,PROVISIONER:.provisioner,RECLAIM:.reclaimPolicy
export SC=block-ssd   # 替换为上一步中 ATTACH 为 true、RECLAIM 为 Delete 的块存储类
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NS=atlas-attach-$RUN && kubectl create namespace "$NS" && kubectl label namespace "$NS" atlas.example/lab-run="$RUN"
printf '%s' '{"apiVersion":"v1","kind":"PersistentVolumeClaim","metadata":{"name":"data"},"spec":{"accessModes":["ReadWriteOnce"],"storageClassName":"'"$SC"'","resources":{"requests":{"storage":"1Gi"}}}}' | kubectl apply -n "$NS" -f -
kubectl -n "$NS" create deployment wiki-lab --image=busybox:1.36.1 -- sleep 3600 && kubectl -n "$NS" patch deployment wiki-lab --type=strategic -p '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":1,"maxUnavailable":0}},"template":{"spec":{"volumes":[{"name":"data","persistentVolumeClaim":{"claimName":"data"}}],"containers":[{"name":"busybox","volumeMounts":[{"name":"data","mountPath":"/data"}]}]}}}}' && kubectl -n "$NS" rollout status deployment/wiki-lab --timeout=180s && export PV=$(kubectl -n "$NS" get pvc data -o jsonpath='{.spec.volumeName}') && echo "$PV"
NODE=$(kubectl -n "$NS" get pod -l app=wiki-lab -o jsonpath='{.items[0].spec.nodeName}'); OTHER=$(kubectl get nodes -l '!node-role.kubernetes.io/control-plane' -o jsonpath='{.items[*].metadata.name}' | tr ' ' '\n' | grep -vx "$NODE" | head -n 1); echo "$NODE -> $OTHER"; kubectl -n "$NS" patch deployment wiki-lab -p "{\"spec\":{\"template\":{\"spec\":{\"nodeSelector\":{\"kubernetes.io/hostname\":\"$OTHER\"}}}}}"
sleep 90; kubectl -n "$NS" get pods -o wide; kubectl -n "$NS" get events --field-selector reason=FailedAttachVolume
kubectl -n "$NS" patch deployment wiki-lab --type=merge -p '{"spec":{"strategy":{"type":"Recreate","rollingUpdate":null}}}' && kubectl -n "$NS" rollout status deployment/wiki-lab --timeout=300s && kubectl -n "$NS" get pods -o wide
```

预期与验证：第 2 条中 ATTACH 为 true 的驱动才适合本实验。把新版本限定到另一节点后，新 Pod 停在 ContainerCreating，事件出现 Multi-Attach error，旧 Pod 保持运行。改为 Recreate 后旧 Pod 被删除，卷解除附加，新 Pod 在另一节点上启动。只有一个工作节点时 OTHER 为空，补丁不会生效，此时停止并清理。

## 清理

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。随后确认 kubectl get pv "$PV" 与 kubectl get volumeattachment | grep "$PV" 都查不到本次的卷；若 PV 仍以 Released 状态存在，先确认 kubectl get pv "$PV" -o jsonpath='{.spec.claimRef.namespace}' 输出等于 $NS，再执行 kubectl delete pv "$PV"，并在存储后端确认卷已删除。不删除其他 PV 或附加记录。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本案的应用、卷名、事件与命令输出为教学推演，不是实测样本；「2.11.3 存在附件上传缺陷」是演练设定。Multi-Attach 与 FailedMount 的事件文本随 Kubernetes 版本略有差异，以事件原因和「卷已被其他 Pod 使用」这一要素为判断依据。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

- [Kubernetes 文档：Persistent Volumes（Access Modes）](<https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes>)
- [Kubernetes 文档：Deployments（Strategy）](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy>)
- [Kubernetes API 参考：VolumeAttachment](<https://kubernetes.io/docs/reference/kubernetes-api/config-and-storage-resources/volume-attachment-v1/>)

## 关联课程与演练

- [pvc-csi](pvc-csi.md)
- [volume-mount](volume-mount.md)
- [rollout](rollout.md)
- [rollout-stuck](rollout-stuck.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
