<a id="知识库升级卡在挂载"></a>

# wiki 升级了 22 分钟，新 Pod 还没建起来

## 现场问题

20:15 wiki 从 2.11.3 升级到 2.12.0。新 Pod 被调度到 node-c，22 分钟了仍是 ContainerCreating，旧 Pod 在 node-a 上正常运行。存储类 block-ssd 一直工作正常，同一节点上其他使用块存储的 Pod 也没有异常。

影响：2.11.3 有附件上传缺陷，2.12.0 是修复版本。升级卡住期间，用户上传附件一直失败，浏览和编辑页面不受影响。

<details>
<summary>看案情提要</summary>

20:15 wiki 升级到 2.12.0，新 Pod 22 分钟仍在 ContainerCreating，旧 Pod 照常服务。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/mount-fail) · 约 20 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看 wiki 的 Pod 与所在节点

```bash
kubectl get pods -n wiki -o wide
```

<details>
<summary>看检查线索</summary>

比较各 Pod 的 AGE、READY、STATUS 和 NODE，辨认它们所处的阶段与位置。ContainerCreating 只是等待状态的展示，具体卡在附加、挂载还是容器创建，需要事件和容器状态来区分。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

把同一卷的事件按 Age 还原先后，结合 From 区分控制器附加与节点侧挂载的记录。读清 Message 中的卷名、占用对象及失败动作，再查对应对象验证。历史 Warning 可以保留在列表里，应结合后续记录判断当前进展，不能只挑第一条或最后一条。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

用 VOLUME 确认卷身份，再读 ACCESS MODES 和 STORAGECLASS。RWO 限制同一时间的读写挂载节点数，不等于只能有一个 Pod 使用。同节点共用也不保证应用并发写安全，驱动附加限制仍需按实际存储核对。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

按 PV 对应 NODE 与 ATTACHED，核对控制面记录的附加位置和状态，再与 Pod 所在节点比较。ATTACHED 不代表卷已挂进容器，也不说明哪个进程正在写入，挂载和应用使用情况仍需另查。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

输出依次是副本数和发布策略。RollingUpdate 的 maxSurge 按副本数向上取整，maxUnavailable 向下取整，算出来的两个数决定控制器能先多建几个新 Pod、能先删几个旧 Pod。Recreate 则是先删掉全部旧 Pod 再建新的。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
1 {"rollingUpdate":{"maxSurge":"25%","maxUnavailable":"25%"},"type":"RollingUpdate"}
```

</details>

### 上传一个测试附件并查看版本

```bash
curl -s -o /dev/null -w '%{http_code}\n' -F 'file=@atlas-sample.pdf' https://wiki.atlas.example/api/pages/42/attachments; curl -sI https://wiki.atlas.example/ | grep -i '^x-wiki-version'
```

<details>
<summary>看检查线索</summary>

第一行来自附件上传请求，版本头来自随后独立的首页请求，不能把两次请求认作同一次处理。状态码描述本次上传响应。附件是否可读取、各副本是否使用目标版本，还需分别验证。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
500
x-wiki-version: 2.11.3
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 新旧 Pod 争用同一块 RWO 卷
2. CSI 驱动在 node-c 上故障
3. 卷的文件系统损坏
4. node-c 的卷数量达到上限

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 删除旧节点的卷附加记录

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
# 演练模拟：删除 pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40 在 node-a 上的 VolumeAttachment
```

</details>

2. 把 PVC 改成 ReadWriteMany

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl -n wiki patch pvc wiki-data -p '{"spec":{"accessModes":["ReadWriteMany"]}}'
```

</details>

3. 改用 Recreate 策略完成发布

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
# 在已通知的维护窗口内执行，预计停服约 1 分钟
kubectl -n wiki patch deployment wiki --type=merge -p '{"spec":{"strategy":{"type":"Recreate","rollingUpdate":null}}}'
kubectl -n wiki rollout status deployment/wiki
```

</details>

4. 把副本数扩到 2

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
kubectl -n wiki scale deployment wiki --replicas=2
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 新旧 Pod 争用同一块 RWO 卷（成立）：卷附加在旧 Pod 所在的 node-a，控制器报 Multi-Attach。默认滚动参数在单副本下要求先起新 Pod、再删旧 Pod，新 Pod 被调度到另一个节点，只能等卷释放，旧 Pod 却要等新 Pod 就绪才会被删。
- CSI 驱动在 node-c 上故障（不成立）：失败发生在控制器决定要不要附加的阶段，还没调用驱动，node-c 上其他用块存储的 Pod 也都正常。事件或 VolumeAttachment 里出现驱动返回的 rpc error，或者 node-c 上的 CSI 节点插件不就绪时，再查驱动。
- 卷的文件系统损坏（不成立）：旧 Pod 还在正常读写这个卷，新 Pod 连附加都没完成，根本没走到挂载文件系统那一步。附加成功之后挂载报错，提示文件系统需要修复或类型不符时，再查文件系统。
- node-c 的卷数量达到上限（不成立）：调度器已经把 Pod 放到了 node-c，事件报的是 Multi-Attach，不是附加数量超限。调度消息提示 exceed max volume count，或者附加时存储后端报告设备数到了上限，才是这个问题。

### 处置说明

- 删除旧节点的卷附加记录（不采用）：旧 Pod 还在往这个卷里写，强行解除附加可能损坏数据。只要旧 Pod 还在用，控制器也会重新建起附加记录。旧节点已经确认关机或失联、卷解除不了附加，并且已按存储后端的流程确认没有写入时，才这样处理。
- 把 PVC 改成 ReadWriteMany（不采用）：已绑定 PVC 的访问模式改不了，API 会拒绝，块存储也不支持多节点读写。在设计阶段，给需要多副本共享的数据选用支持 RWX 的文件存储，才是这个思路的用武之地。
- 改用 Recreate 策略完成发布（有效）：Recreate 先删旧 Pod，卷从 node-a 解除附加后，等着的新 Pod 就能附加并启动。单副本加 RWO 卷的组合本来就做不到无中断替换，接受一次短暂停服，比强行解除附加安全。改完复查 Pod、卷的附加位置和附件上传。
- 把副本数扩到 2（不采用）：多出来的副本同样要用这块 RWO 卷，只会多一个卡住的 Pod，问题不变。每个副本用各自的卷（例如 StatefulSet 的卷模板），或者共享卷支持多节点读写时，扩副本才行得通。

### 证据解释

**查看 wiki 的 Pod 与所在节点**：比较各 Pod 的 AGE、READY、STATUS 和 NODE，辨认它们所处的阶段与位置。ContainerCreating 只是等待状态的展示，具体卡在附加、挂载还是容器创建，需要事件和容器状态来区分。

**查看新 Pod 的事件**：把同一卷的事件按 Age 还原先后，结合 From 区分控制器附加与节点侧挂载的记录。读清 Message 中的卷名、占用对象及失败动作，再查对应对象验证。历史 Warning 可以保留在列表里，应结合后续记录判断当前进展，不能只挑第一条或最后一条。

**查看卷的访问模式**：用 VOLUME 确认卷身份，再读 ACCESS MODES 和 STORAGECLASS。RWO 限制同一时间的读写挂载节点数，不等于只能有一个 Pod 使用。同节点共用也不保证应用并发写安全，驱动附加限制仍需按实际存储核对。

**查看卷当前附加在哪个节点**：按 PV 对应 NODE 与 ATTACHED，核对控制面记录的附加位置和状态，再与 Pod 所在节点比较。ATTACHED 不代表卷已挂进容器，也不说明哪个进程正在写入，挂载和应用使用情况仍需另查。

**查看副本数与发布策略**：输出依次是副本数和发布策略。RollingUpdate 的 maxSurge 按副本数向上取整，maxUnavailable 向下取整，算出来的两个数决定控制器能先多建几个新 Pod、能先删几个旧 Pod。Recreate 则是先删掉全部旧 Pod 再建新的。

**上传一个测试附件并查看版本**：第一行来自附件上传请求，版本头来自随后独立的首页请求，不能把两次请求认作同一次处理。状态码描述本次上传响应。附件是否可读取、各副本是否使用目标版本，还需分别验证。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：wiki 是单副本 Deployment，用一块 RWO 块存储卷，发布策略沿用默认滚动参数。升级时控制器先建新 Pod，新 Pod 被调度到 node-c，卷却还附加在旧 Pod 所在的 node-a，attach/detach 控制器拒绝多节点附加。新 Pod 不就绪，旧 Pod 就不会被删，卷也就不会释放，发布停住。

**机制**：Deployment 在单副本下按 maxSurge 1、maxUnavailable 0 滚动，新旧 Pod 会短暂并存。RWO 块存储卷同一时间只能附加到一个节点，卷还被其他节点上的 Pod 使用时，attach/detach 控制器报告 Multi-Attach，kubelet 等附加超时后报告 FailedMount。只有旧 Pod 终止、卷解除附加后，新节点才能附加。

回头看证据。新旧两个 Pod 并存，旧的在 node-a，新的在 node-c。新 Pod 的第一条 Warning 来自 attachdetach-controller，Multi-Attach error，卷已被旧 Pod wiki-5c8d7f6b9-k4m2x 使用。之后 kubelet 反复报等待挂载超时，那只是结果。PVC 的访问模式是 RWO。VolumeAttachment 显示卷附加在 node-a。副本数 1，默认滚动参数 25% 作用在 1 个副本上，maxSurge 向上取整为 1，maxUnavailable 向下取整为 0：控制器得先等新 Pod 就绪才删旧 Pod，新 Pod 却要等旧 Pod 释放卷才能启动，两边互相等。请求仍由 2.11.3 处理，附件上传失败。

修复后的复验分两层。状态层：策略改为 Recreate，只剩新 Pod 在 node-c 上运行，同一个 Pod 的事件里出现了附加成功和容器启动，VolumeAttachment 转到 node-c，PVC 修复前后不变。业务层：版本为 2.12.0，上传返回 201。

**预防**：单副本并使用 RWO 卷的 Deployment，改用 Recreate 策略或 StatefulSet。发布评审时检查副本数、卷访问模式和发布策略的组合。需要无中断升级的应用，改用支持多副本的数据架构。

**边界与反例**：新 Pod 碰巧调度到旧 Pod 所在的节点时，RWO 卷允许同一节点上的多个 Pod 共用，发布会成功，问题就成了偶发。旧节点已经失联时，卷会卡在附加状态，要按节点失联的流程处理，例如节点关机后使用 out-of-service 污点。附加成功而挂载失败时，问题在文件系统或节点侧的挂载。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| Deployment wiki | 策略允许新旧怎样共存 |
| 新旧 Pod | 位置和终止阶段分开核对 |
| attach/detach 控制器 | 先分清附加和挂载 |
| VolumeAttachment | 记录对应哪个节点和卷 |
| 块存储卷 wiki-data | 访问模式限制哪种并用 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查看新 Pod 的事件、查看卷当前附加在哪个节点、查看副本数与发布策略。处置生效后重新检查：查看 wiki 的 Pod 与所在节点、查看卷当前附加在哪个节点、上传一个测试附件并查看版本。

### 查看 wiki 的 Pod 与所在节点

```bash
kubectl get pods -n wiki -o wide
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                   READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED NODE   READINESS GATES
wiki-7d9f4b8c6-p2w9t   1/1     Running   0          27m   198.51.100.147   node-c   <none>           <none>
```

比较各 Pod 的 AGE、READY、STATUS 和 NODE，辨认它们所处的阶段与位置。ContainerCreating 只是等待状态的展示，具体卡在附加、挂载还是容器创建，需要事件和容器状态来区分。

</details>

### 查看卷当前附加在哪个节点

```bash
kubectl get volumeattachment -o custom-columns=PV:.spec.source.persistentVolumeName,NODE:.spec.nodeName,ATTACHED:.status.attached | grep -E '^PV|pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40'
```

<details>
<summary>看修复后输出与读法</summary>

```text
PV                                         NODE     ATTACHED
pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40   node-c   true
```

按 PV 对应 NODE 与 ATTACHED，核对控制面记录的附加位置和状态，再与 Pod 所在节点比较。ATTACHED 不代表卷已挂进容器，也不说明哪个进程正在写入，挂载和应用使用情况仍需另查。

</details>

### 上传一个测试附件并查看版本

```bash
curl -s -o /dev/null -w '%{http_code}\n' -F 'file=@atlas-sample.pdf' https://wiki.atlas.example/api/pages/42/attachments; curl -sI https://wiki.atlas.example/ | grep -i '^x-wiki-version'
```

<details>
<summary>看修复后输出与读法</summary>

```text
201
x-wiki-version: 2.12.0
```

第一行来自附件上传请求，版本头来自随后独立的首页请求，不能把两次请求认作同一次处理。状态码描述本次上传响应。附件是否可读取、各副本是否使用目标版本，还需分别验证。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

### 查看新 Pod 的事件

```bash
kubectl describe pod wiki-7d9f4b8c6-p2w9t -n wiki | sed -n '/^Events:/,$p'
```

<details>
<summary>看修复后输出与读法</summary>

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

把同一卷的事件按 Age 还原先后，结合 From 区分控制器附加与节点侧挂载的记录。读清 Message 中的卷名、占用对象及失败动作，再查对应对象验证。历史 Warning 可以保留在列表里，应结合后续记录判断当前进展，不能只挑第一条或最后一条。

</details>

### 查看卷的访问模式

```bash
kubectl get pvc -n wiki wiki-data
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME        STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
wiki-data   Bound    pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40   50Gi       RWO            block-ssd      <unset>                 214d
```

用 VOLUME 确认卷身份，再读 ACCESS MODES 和 STORAGECLASS。RWO 限制同一时间的读写挂载节点数，不等于只能有一个 Pod 使用。同节点共用也不保证应用并发写安全，驱动附加限制仍需按实际存储核对。

</details>

### 查看副本数与发布策略

```bash
kubectl get deployment wiki -n wiki -o jsonpath='{.spec.replicas} {.spec.strategy}{"\n"}'
```

<details>
<summary>看修复后输出与读法</summary>

```text
1 {"type":"Recreate"}
```

输出依次是副本数和发布策略。RollingUpdate 的 maxSurge 按副本数向上取整，maxUnavailable 向下取整，算出来的两个数决定控制器能先多建几个新 Pod、能先删几个旧 Pod。Recreate 则是先删掉全部旧 Pod 再建新的。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

RWO 卷限制的是 Pod 个数，还是多个节点同时用？

沿用本案只允许单节点读写附加的块存储，访问模式为 RWO，驱动和文件系统正常。只比较存储准入，同节点能挂载不代表应用支持多进程并发写。

| 组别 | 旧 Pod 卷占用 | 新旧节点关系 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍在使用 | 同一节点 | 同节点可以共用挂载 | RWO 不等于单个 Pod 独占，同一节点上的多个 Pod 可以用这个卷。存储允许，推不出应用并发写安全，也推不出升级会成功。 | 核对新旧 Pod 的节点、卷访问模式和挂载记录，应用的并发约束另查。 |
| B | 仍在使用 | 不同节点 | 跨节点附加被挡 | 旧节点还在用这块单节点附加的卷，新节点就拿不到读写附加。后面的挂载超时，要回到更早的附加事件去判断。 | 对照新旧 Pod 的节点、VolumeAttachment 和最早的附加错误，别只看末尾的超时。 |
| C | 已卸载并解除附加 | 同一节点 | 同节点可重新附加挂载 | 旧的占用释放后，同节点重新使用不再受旧 Pod 阻挡。附加、挂载、启动是否完成，要分别确认。 | 核对旧 Pod 终止和解除附加的时刻，再查新 Pod 的附加和挂载状态。 |
| D | 已卸载并解除附加 | 不同节点 | 新节点能拿到附加 | 旧节点已经正常释放卷，新节点可以按流程附加。卷能附加不代表数据已经验证过，也不意味着可以强行摘除还在写入的卷。 | 核对旧附加已解除、新节点附加成功和挂载结果，再单独验证应用读写。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

第 1、2 条只读，可以在任意集群执行。其余步骤只在一次性测试集群中执行，需要至少两个可调度的工作节点，以及一个 attachRequired 为 true 的块存储 CSI（例如云盘 CSI）。实验会动态创建一块 1Gi 的卷，可能产生费用。local-path、hostPath 这类驱动没有附加步骤，复现不了 Multi-Attach。动手前用 kubectl config current-context 确认当前指向本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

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

预期与验证：第 2 条里 ATTACH 为 true 的驱动才适合这个实验。把新版本限定到另一个节点后，新 Pod 停在 ContainerCreating，事件出现 Multi-Attach error，旧 Pod 继续运行。改成 Recreate 后旧 Pod 被删除，卷解除附加，新 Pod 在另一个节点上启动。只有一个工作节点时 OTHER 为空，补丁不会生效，这时停止并清理。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。随后确认 kubectl get pv "$PV" 与 kubectl get volumeattachment | grep "$PV" 都查不到本次的卷；若 PV 仍以 Released 状态存在，先确认 kubectl get pv "$PV" -o jsonpath='{.spec.claimRef.namespace}' 输出等于 $NS，再执行 kubectl delete pv "$PV"，并在存储后端确认卷已删除。不删除其他 PV 或附加记录。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的应用、卷名、事件与命令输出为教学推演，不是实测样本。2.11.3 存在附件上传缺陷，是演练设定。Multi-Attach 与 FailedMount 的事件文本随 Kubernetes 版本略有差异，判断时看事件原因，以及卷已被其他 Pod 使用这一要素。实验命令未经课程作者在主机或集群上执行，属于未实测步骤，预期结果按官方文档与机制推演，实际输出以读者环境为准。

内容修订：1。

- [Kubernetes 文档：Persistent Volumes（Access Modes）](<https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes>)
- [Kubernetes 文档：Deployments（Strategy）](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy>)
- [Kubernetes API 参考：VolumeAttachment](<https://kubernetes.io/docs/reference/kubernetes-api/config-and-storage-resources/volume-attachment-v1/>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [从 PVC 追到容器里的 /data](pvc-csi.md)
- [容器换了，文件该到哪里找？](volume-mount.md)
- [发布进度和业务响应，分别看](rollout.md)
- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

</details>

上一篇：[redis 好好的，加购物车却一直报 500](policy-deny.md) · 下一篇：[刚报完创建超时，容器名又说被占了](cri-timeout.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
