<a id="扩容后一半副本起不来"></a>

# 同一个镜像标签，为什么只有一半副本拉得下来？

## 现场问题

09:30 HPA 把 report-api 从 2 个副本扩到 4 个。新增的 2 个副本停在 ImagePullBackOff，另外 2 个正常运行。镜像标签 2.3.1 已经稳定跑了一周。前一天集群新加入了一个节点池。

影响：报表导出容量只有预期的一半，导出请求排队，一部分超过网关 30 秒的超时，返回 504。

<details>
<summary>看案情提要</summary>

09:30 扩容新增的 2 个副本停在 ImagePullBackOff，老副本用的是同一个镜像标签。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/pull-fail) · 约 20 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看 report-api 的 Pod 与所在节点

```bash
kubectl get pods -n report -l app=report-api -o wide
```

<details>
<summary>看检查线索</summary>

加了 -o wide，除了 STATUS 还能看到 NODE 列。把正常和失败的副本按节点分组，看失败是不是集中在某几台节点上。AGE 能分出哪些是这次扩出来的。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME                         READY   STATUS             RESTARTS   AGE   IP              NODE         NOMINATED NODE   READINESS GATES
report-api-6b7f8c9d5-8hn2v   1/1     Running            0          6d    198.51.100.24   node-a       <none>           <none>
report-api-6b7f8c9d5-q4w2e   0/1     ImagePullBackOff   0          11m   198.51.100.201  node-arm-1   <none>           <none>
report-api-6b7f8c9d5-t7k5m   1/1     Running            0          6d    198.51.100.150  node-c       <none>           <none>
report-api-6b7f8c9d5-z3c8r   0/1     ImagePullBackOff   0          11m   198.51.100.230  node-arm-2   <none>           <none>
```

</details>

<a id="查看失败副本的事件"></a>

### 查看副本的镜像与启动事件

```bash
kubectl describe pod report-api-6b7f8c9d5-q4w2e -n report | sed -n '/^Events:/,$p'
```

<details>
<summary>看检查线索</summary>

沿 Message 找到具体失败动作与错误文本，再用 Age 和重复次数区分单次失败与持续重试。BackOff 描述重试等待，并不解释最初为什么失败。缓存命中或启动记录也不能代替一次仓库拉取的验证。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Events:
  Type     Reason     Age                 From               Message
  ----     ------     ----                ----               -------
  Normal   Scheduled  11m                 default-scheduler  Successfully assigned report/report-api-6b7f8c9d5-q4w2e to node-arm-1
  Normal   Pulling    8m (x5 over 11m)    kubelet            Pulling image "registry.example/atlas/report-api:2.3.1"
  Warning  Failed     8m (x5 over 11m)    kubelet            Failed to pull image "registry.example/atlas/report-api:2.3.1": rpc error: code = NotFound desc = failed to pull and unpack image "registry.example/atlas/report-api:2.3.1": no match for platform in manifest: not found
  Warning  Failed     8m (x5 over 11m)    kubelet            Error: ErrImagePull
  Normal   BackOff    52s (x41 over 11m)  kubelet            Back-off pulling image "registry.example/atlas/report-api:2.3.1"
  Warning  Failed     52s (x41 over 11m)  kubelet            Error: ImagePullBackOff
```

</details>

### 查看节点的 CPU 架构标签

```bash
kubectl get nodes -L kubernetes.io/arch,pool
```

<details>
<summary>看检查线索</summary>

ARCH 是节点架构，POOL 是节点池标签，AGE 可帮助识别新加入的节点。若已查过 Pod 的 NODE 列，按节点名逐一对应，比较不同状态的副本分布。节点名字本身不能代替架构标签。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME         STATUS   ROLES    AGE   VERSION   ARCH    POOL
node-a       Ready    <none>   96d   v1.33.5   amd64   general
node-arm-1   Ready    <none>   21h   v1.33.5   arm64   general
node-arm-2   Ready    <none>   21h   v1.33.5   arm64   general
node-b       Ready    <none>   96d   v1.33.5   amd64   general
node-c       Ready    <none>   96d   v1.33.5   amd64   general
```

</details>

### 查看镜像标签包含哪些平台

```bash
docker buildx imagetools inspect registry.example/atlas/report-api:2.3.1
```

<details>
<summary>看检查线索</summary>

先用 MediaType 确认读到的是镜像索引，再逐项看 Platform 和 Annotations。标为 attestation-manifest 的项是构建证明，不能算作可运行平台。核对节点是否匹配时，还需要节点架构的查询结果。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Name:      registry.example/atlas/report-api:2.3.1
MediaType: application/vnd.oci.image.index.v1+json
Digest:    sha256:c66a8eb7e6a7e395bf000e8884c7de131a5cf32a9f42de44a1b9ceaf47c8900e

Manifests:
  Name:        registry.example/atlas/report-api:2.3.1@sha256:240389f4b730bad41f218a56c250ee7d82f42297ce7b9d0b6eb4f1cb3282c480
  MediaType:   application/vnd.oci.image.manifest.v1+json
  Platform:    linux/amd64

  Name:        registry.example/atlas/report-api:2.3.1@sha256:f745a15153c4dacf0ea4bbf57265e73283941f8335939b33c693975315cf5916
  MediaType:   application/vnd.oci.image.manifest.v1+json
  Platform:    unknown/unknown
  Annotations:
    vnd.docker.reference.digest: sha256:240389f4b730bad41f218a56c250ee7d82f42297ce7b9d0b6eb4f1cb3282c480
    vnd.docker.reference.type:   attestation-manifest
```

</details>

### 在 node-arm-1 上手动拉取两个镜像对比

```bash
crictl pull registry.example/atlas/report-api:2.3.1; crictl pull registry.example/atlas/report-web:5.0.2
```

<details>
<summary>看检查线索</summary>

两条拉取命令顺序执行，按镜像名分清各自的错误或返回结果。结果不同只能说明这台节点对两个镜像的拉取表现不同，仍要分别核对平台、访问权限和缓存，不能用其中一次拉取概括整个仓库。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
E1215 09:41:12.338201   23817 remote_image.go:180] "PullImage from image service failed" err="rpc error: code = NotFound desc = failed to pull and unpack image \"registry.example/atlas/report-api:2.3.1\": no match for platform in manifest: not found" image="registry.example/atlas/report-api:2.3.1"
FATA[0001] pulling image: rpc error: code = NotFound desc = failed to pull and unpack image "registry.example/atlas/report-api:2.3.1": no match for platform in manifest: not found
Image is up to date for sha256:4b5e57f6eb2f42b9039b3d1e13929295f231749c510cbe341cd68036d9af97e2
```

</details>

### 请求一次报表导出

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' 'https://report.atlas.example/api/export?day=2026-12-14'
```

<details>
<summary>看检查线索</summary>

两列依次是 HTTP 状态码和本次请求总耗时，耗时单位为秒。把多次请求放在相近负载下比较，单次返回不能说明全部导出请求的成功率，也不能单独解释延迟来源。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
504 30.004
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 镜像仓库的拉取凭据失效
2. 镜像标签被覆盖或删除
3. 镜像只有 amd64 平台
4. 新节点磁盘空间不足以解包镜像

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 先限定 amd64 节点，再补多架构构建

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl -n report patch deployment report-api --type=merge -p '{"spec":{"template":{"spec":{"nodeSelector":{"kubernetes.io/arch":"amd64"}}}}}'
# 随后在构建流水线中同时产出 linux/amd64 与 linux/arm64，验证后移除该限制
```

</details>

2. 重建镜像仓库的拉取 Secret

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
# 演练模拟：删除并重新创建 report 命名空间的 imagePullSecret
```

</details>

3. 把 imagePullPolicy 改成 Always

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
kubectl -n report patch deployment report-api --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/imagePullPolicy","value":"Always"}]'
```

</details>

4. 下线整个 arm64 节点池

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
# 演练模拟：把 arm64 节点池缩容到 0
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 镜像仓库的拉取凭据失效（不成立）：错误码是 NotFound 不是 401。同一台 arm64 节点上，同仓库的多架构镜像拉得下来，amd64 节点上的副本也正常启动。错误里出现 unauthorized、401 或 denied 时，再查凭据。
- 镜像标签被覆盖或删除（不成立）：仓库找到了 2.3.1 的镜像索引，amd64 节点还在用这个标签，错误说的是平台不匹配。要是所有节点都拉不到，错误又指向 manifest unknown 或标签不存在，就该怀疑标签被动过。
- 镜像只有 amd64 平台（成立）：失败的副本全在新加入的 arm64 节点上，镜像索引只有 linux/amd64，containerd 报 no match for platform in manifest。调度器不看镜像平台，同一个 pool 标签让 arm64 节点也成了候选。
- 新节点磁盘空间不足以解包镜像（不成立）：错误发生在解析清单的阶段，镜像层还没开始下载，同一节点上另一个镜像也拉得下来。错误出在解包阶段、提示 no space left on device，或者节点有 DiskPressure 时，才查磁盘。

### 处置说明

- 先限定 amd64 节点，再补多架构构建（有效）：nodeSelector 只作用于 report-api，副本回到能运行的节点，容量马上恢复。多架构构建是长期修复，在 arm64 上验证通过后再去掉这个限制。改完看 4 个副本是否 Running，再请求一次导出。
- 重建镜像仓库的拉取 Secret（不采用）：问题不在凭据，重建以后错误照旧，动凭据还平添泄漏风险。拉取错误明确是认证失败时，才需要重建 Secret。
- 把 imagePullPolicy 改成 Always（不采用）：拉取策略只决定要不要重新拉，改变不了平台匹配的结果，amd64 节点上反而每次启动都多一次拉取。节点缓存了被覆盖标签的旧镜像、需要强制拿新内容时，才这样改。
- 下线整个 arm64 节点池（不采用）：已经支持多架构的其他工作负载也会一起失去这部分容量，代价远大于给一个 Deployment 加调度约束。下线节点池针对的是 arm64 节点本身出问题，个别镜像缺平台用不着这么大动作。

### 证据解释

**查看 report-api 的 Pod 与所在节点**：加了 -o wide，除了 STATUS 还能看到 NODE 列。把正常和失败的副本按节点分组，看失败是不是集中在某几台节点上。AGE 能分出哪些是这次扩出来的。

**查看副本的镜像与启动事件**：沿 Message 找到具体失败动作与错误文本，再用 Age 和重复次数区分单次失败与持续重试。BackOff 描述重试等待，并不解释最初为什么失败。缓存命中或启动记录也不能代替一次仓库拉取的验证。

**查看节点的 CPU 架构标签**：ARCH 是节点架构，POOL 是节点池标签，AGE 可帮助识别新加入的节点。若已查过 Pod 的 NODE 列，按节点名逐一对应，比较不同状态的副本分布。节点名字本身不能代替架构标签。

**查看镜像标签包含哪些平台**：先用 MediaType 确认读到的是镜像索引，再逐项看 Platform 和 Annotations。标为 attestation-manifest 的项是构建证明，不能算作可运行平台。核对节点是否匹配时，还需要节点架构的查询结果。

**在 node-arm-1 上手动拉取两个镜像对比**：两条拉取命令顺序执行，按镜像名分清各自的错误或返回结果。结果不同只能说明这台节点对两个镜像的拉取表现不同，仍要分别核对平台、访问权限和缓存，不能用其中一次拉取概括整个仓库。

**请求一次报表导出**：两列依次是 HTTP 状态码和本次请求总耗时，耗时单位为秒。把多次请求放在相近负载下比较，单次返回不能说明全部导出请求的成功率，也不能单独解释延迟来源。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：前一天加入的节点池是 arm64，和老节点用同一个 pool 标签。report-api 2.3.1 的镜像索引只有 linux/amd64。HPA 扩容时，调度器把 2 个新副本放到了 arm64 节点上，containerd 在索引里找不到 linux/arm64 的清单，拉取失败。

**机制**：镜像标签可以指向镜像索引（image index），索引按平台列出多份镜像清单。kubelet 通过 CRI 请求拉取，containerd 按节点平台挑选匹配的清单，找不到就返回 NotFound。调度器只看节点标签和资源，不检查镜像支持哪些平台，所以这类错误要到节点上拉取时才暴露。

回头看证据。两个失败的副本在 node-arm-1 和 node-arm-2，两个正常的在 node-a 和 node-c，同一个标签按节点分成了两组结果。事件里的错误码是 NotFound，原因是 no match for platform in manifest，仓库找到了这个标签，里面却没有适合本节点平台的清单，既不是认证失败，也不是标签不存在。两台新节点是 arm64，AGE 21 小时，和老节点用同一个 pool 标签，调度器把它们当成等价的候选。镜像索引里只有 linux/amd64 一个可运行平台，另一项 unknown/unknown 是证明清单。在 node-arm-1 上，report-web:5.0.2 拉得下来，report-api 拉不下来，仓库连通性和节点凭据可以排除。导出请求在网关 30 秒处返回 504，是容量减半后排队的结果。

修复后的复验分两层。状态层：4 个副本都在 node-a、node-b、node-c 上运行，新 Pod 在 amd64 节点上直接用本地已有的镜像启动。镜像索引和 node-arm-1 上的手动拉取结果都没有变，这次止血只是不再把 report-api 调度到 arm64 节点，并没有让它能在那里运行，长期修复要靠构建流水线同时产出 linux/arm64。业务层：导出 4.8 秒完成，返回 200。

**预防**：引入新架构的节点池之前，先盘点各工作负载镜像支持哪些平台。给新架构节点池加污点，由确认支持的工作负载显式容忍。构建流水线里检查镜像索引的平台列表。

**边界与反例**：错误是 401、unauthorized 或 denied 时，是凭据问题。manifest unknown 指向标签不存在。解包阶段的 no space left on device 是磁盘问题。镜像如果是单平台清单而不是索引，不同 containerd 版本的报错文本可能不一样，也可能拉取成功，到启动时才报 exec format error。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| Deployment report-api | 模板引用哪个镜像 |
| 调度器 | 候选节点怎么选出来的 |
| arm64 节点 kubelet | 节点上报的是什么平台 |
| containerd | 错误停在拉取哪一步 |
| 镜像仓库 | 清单能运行还是只是证明 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查看副本的镜像与启动事件、查看节点的 CPU 架构标签、查看镜像标签包含哪些平台。处置生效后重新检查：查看 report-api 的 Pod 与所在节点、请求一次报表导出。

### 查看 report-api 的 Pod 与所在节点

```bash
kubectl get pods -n report -l app=report-api -o wide
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                         READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED NODE   READINESS GATES
report-api-7d4c2b8f6-5mx9q   1/1     Running   0          4m    198.51.100.27   node-a   <none>           <none>
report-api-7d4c2b8f6-bk2w7   1/1     Running   0          4m    198.51.100.88   node-b   <none>           <none>
report-api-7d4c2b8f6-j6t4n   1/1     Running   0          3m    198.51.100.152  node-c   <none>           <none>
report-api-7d4c2b8f6-r8v1d   1/1     Running   0          3m    198.51.100.91   node-b   <none>           <none>
```

加了 -o wide，除了 STATUS 还能看到 NODE 列。把正常和失败的副本按节点分组，看失败是不是集中在某几台节点上。AGE 能分出哪些是这次扩出来的。

</details>

### 请求一次报表导出

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' 'https://report.atlas.example/api/export?day=2026-12-14'
```

<details>
<summary>看修复后输出与读法</summary>

```text
200 4.812
```

两列依次是 HTTP 状态码和本次请求总耗时，耗时单位为秒。把多次请求放在相近负载下比较，单次返回不能说明全部导出请求的成功率，也不能单独解释延迟来源。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

<a id="查看失败副本的事件-1"></a>

### 查看副本的镜像与启动事件

故障时查询：

```bash
kubectl describe pod report-api-6b7f8c9d5-q4w2e -n report | sed -n '/^Events:/,$p'
```

处置后查询：

```bash
kubectl describe pod report-api-7d4c2b8f6-bk2w7 -n report | sed -n '/^Events:/,$p'
```

<details>
<summary>看修复后输出与读法</summary>

```text
Events:
  Type    Reason     Age   From               Message
  ----    ------     ----  ----               -------
  Normal  Scheduled  4m    default-scheduler  Successfully assigned report/report-api-7d4c2b8f6-bk2w7 to node-b
  Normal  Pulled     4m    kubelet            Container image "registry.example/atlas/report-api:2.3.1" already present on machine
  Normal  Created    4m    kubelet            Created container: report-api
  Normal  Started    4m    kubelet            Started container: report-api
```

沿 Message 找到具体失败动作与错误文本，再用 Age 和重复次数区分单次失败与持续重试。BackOff 描述重试等待，并不解释最初为什么失败。缓存命中或启动记录也不能代替一次仓库拉取的验证。

</details>

### 查看节点的 CPU 架构标签

```bash
kubectl get nodes -L kubernetes.io/arch,pool
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME         STATUS   ROLES    AGE   VERSION   ARCH    POOL
node-a       Ready    <none>   96d   v1.33.5   amd64   general
node-arm-1   Ready    <none>   21h   v1.33.5   arm64   general
node-arm-2   Ready    <none>   21h   v1.33.5   arm64   general
node-b       Ready    <none>   96d   v1.33.5   amd64   general
node-c       Ready    <none>   96d   v1.33.5   amd64   general
```

ARCH 是节点架构，POOL 是节点池标签，AGE 可帮助识别新加入的节点。若已查过 Pod 的 NODE 列，按节点名逐一对应，比较不同状态的副本分布。节点名字本身不能代替架构标签。

</details>

### 查看镜像标签包含哪些平台

```bash
docker buildx imagetools inspect registry.example/atlas/report-api:2.3.1
```

<details>
<summary>看修复后输出与读法</summary>

```text
Name:      registry.example/atlas/report-api:2.3.1
MediaType: application/vnd.oci.image.index.v1+json
Digest:    sha256:c66a8eb7e6a7e395bf000e8884c7de131a5cf32a9f42de44a1b9ceaf47c8900e

Manifests:
  Name:        registry.example/atlas/report-api:2.3.1@sha256:240389f4b730bad41f218a56c250ee7d82f42297ce7b9d0b6eb4f1cb3282c480
  MediaType:   application/vnd.oci.image.manifest.v1+json
  Platform:    linux/amd64

  Name:        registry.example/atlas/report-api:2.3.1@sha256:f745a15153c4dacf0ea4bbf57265e73283941f8335939b33c693975315cf5916
  MediaType:   application/vnd.oci.image.manifest.v1+json
  Platform:    unknown/unknown
  Annotations:
    vnd.docker.reference.digest: sha256:240389f4b730bad41f218a56c250ee7d82f42297ce7b9d0b6eb4f1cb3282c480
    vnd.docker.reference.type:   attestation-manifest
```

先用 MediaType 确认读到的是镜像索引，再逐项看 Platform 和 Annotations。标为 attestation-manifest 的项是构建证明，不能算作可运行平台。核对节点是否匹配时，还需要节点架构的查询结果。

</details>

### 在 node-arm-1 上手动拉取两个镜像对比

```bash
crictl pull registry.example/atlas/report-api:2.3.1; crictl pull registry.example/atlas/report-web:5.0.2
```

<details>
<summary>看修复后输出与读法</summary>

```text
E1215 09:58:40.102655   24410 remote_image.go:180] "PullImage from image service failed" err="rpc error: code = NotFound desc = failed to pull and unpack image \"registry.example/atlas/report-api:2.3.1\": no match for platform in manifest: not found" image="registry.example/atlas/report-api:2.3.1"
FATA[0001] pulling image: rpc error: code = NotFound desc = failed to pull and unpack image "registry.example/atlas/report-api:2.3.1": no match for platform in manifest: not found
Image is up to date for sha256:4b5e57f6eb2f42b9039b3d1e13929295f231749c510cbe341cd68036d9af97e2
```

两条拉取命令顺序执行，按镜像名分清各自的错误或返回结果。结果不同只能说明这台节点对两个镜像的拉取表现不同，仍要分别核对平台、访问权限和缓存，不能用其中一次拉取概括整个仓库。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同一个镜像标签，为什么只在部分节点上拉得下来？

Linux 节点从同一个固定的镜像索引冷拉取，仓库认证和连通性正常。两种清单都指向可运行镜像，构建证明不算平台。只判断平台选择，不保证进程能启动。

| 组别 | 节点平台 | 索引可运行平台 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | linux/amd64 | 仅 amd64 | 能选中 amd64 清单 | 单平台索引和节点匹配，平台选择这一关能过。后面的下载、解包和进程启动各有各的检查，不能只凭匹配就说副本健康。 | 核对节点架构、固定索引里的平台项和运行时选中的清单摘要。 |
| B | linux/amd64 | amd64 与 arm64 | 从双平台索引里选中 amd64 | 多了 arm64 清单，不应改变 amd64 的匹配目标。平台列表齐全，也替代不了对选中镜像内容的验证。 | 把节点平台和最终的镜像摘要对上，确认没有误选证明清单。 |
| C | linux/arm64 | 仅 amd64 | 索引里没有 arm64 清单 | 索引存在，却没有本节点的平台，拉取会在平台选择阶段失败。不同版本的报错文本可能不同，要看失败停在哪个阶段。 | 对照节点架构、索引里可运行的平台和拉取事件中的具体错误。 |
| D | linux/arm64 | amd64 与 arm64 | 能选中 arm64 清单 | 双平台索引提供了匹配项，解决的只是平台选择。认证、解包、程序架构和启动后的行为仍要各自验证。 | 核对 arm64 那一项的摘要和运行时的选择结果，再查容器创建和启动记录。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一台能访问 registry.k8s.io 的工作站：第 1 条命令用 docker buildx，第 2 条用 crane 和 jq，缺哪个工具就跳过对应的那条。kubectl 指向任意可读的集群，动手前用 kubectl config current-context 确认目标。全部是只读查询，不推送镜像，也不制造拉取失败。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
docker buildx imagetools inspect registry.k8s.io/pause:3.10
crane manifest registry.k8s.io/pause:3.10 | jq -r '.manifests[].platform | "\(.os)/\(.architecture)"'
kubectl config current-context && kubectl get nodes -L kubernetes.io/arch
```

预期与验证：pause:3.10 是一个镜像索引，列出 linux/amd64、linux/arm64 等多个平台。节点的 kubernetes.io/arch 标签说明 containerd 会给它挑哪一份清单。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

只读查询，无需清理。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的镜像、摘要、节点、事件与命令输出为教学推演，不是实测样本，镜像摘要是演示用的占位值。containerd 的报错文本随版本可能不同，判断时看 NotFound 和平台不匹配这两个要素。实验命令未经课程作者在主机或集群上执行，属于未实测步骤，预期结果按官方文档与机制推演，实际输出以读者环境为准。

本案镜像与启动事件的故障时样本取自 report-api-6b7f8c9d5-q4w2e，修后样本取自 report-api-7d4c2b8f6-bk2w7；两个 Scheduled 消息分别给出对应 Pod 与节点。节点手动拉取的样本仍来自题设的 node-arm-1。

内容修订：1。

- [Kubernetes 文档：Images](<https://kubernetes.io/docs/concepts/containers/images/>)
- [OCI Image Spec v1.1.0：Image Index](<https://github.com/opencontainers/image-spec/blob/v1.1.0/image-index.md>)
- [Kubernetes 文档：Well-Known Labels, Annotations and Taints（kubernetes.io/arch）](<https://kubernetes.io/docs/reference/labels-annotations-taints/>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [镜像下载完了，根目录在哪？](image-snapshot.md)
- [先有 sandbox，再启动业务容器](cri-sandbox.md)
- [给 Pod 换一个选节点条件](scheduler.md)
- [刚报完创建超时，容器名又说被占了](cri-timeout.md)

</details>

上一篇：[内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md) · 下一篇：[扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
