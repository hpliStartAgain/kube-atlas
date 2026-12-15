# 扩容后一半副本起不来

报表 API 在早高峰由 2 个副本扩到 4 个，新增的 2 个一直拉不下镜像，而老副本用的是同一个镜像标签。要弄清这两个副本和其他副本差在哪里。

值班演练 · 第 10 项 · 预计 20 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/pull-fail) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| Deployment report-api | 模板引用哪个镜像标识 |
| 调度器 | 候选节点如何被选中 |
| arm64 节点 kubelet | 节点上报的平台是什么 |
| containerd | 错误停在拉取哪个阶段 |
| 镜像仓库 | 清单是可运行镜像还是证明 |

## 现场问题

09:30 HPA 把 report-api 从 2 个副本扩到 4 个。新增的 2 个副本停在 ImagePullBackOff，另外 2 个正常运行。镜像标签 2.3.1 已经稳定运行一周。前一天集群新加入了一个节点池。

影响：报表导出容量只有预期的一半，导出请求排队，部分超过网关 30 秒超时返回 504。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看 report-api 的 Pod 与所在节点

```bash
kubectl get pods -n report -l app=report-api -o wide
```

<details>
<summary>展开故障时观察</summary>

```text
NAME                         READY   STATUS             RESTARTS   AGE   IP              NODE         NOMINATED NODE   READINESS GATES
report-api-6b7f8c9d5-8hn2v   1/1     Running            0          6d    198.51.100.24   node-a       <none>           <none>
report-api-6b7f8c9d5-q4w2e   0/1     ImagePullBackOff   0          11m   198.51.100.201  node-arm-1   <none>           <none>
report-api-6b7f8c9d5-t7k5m   1/1     Running            0          6d    198.51.100.150  node-c       <none>           <none>
report-api-6b7f8c9d5-z3c8r   0/1     ImagePullBackOff   0          11m   198.51.100.230  node-arm-2   <none>           <none>
```

</details>

### 查看失败副本的事件

```bash
kubectl describe pod report-api-6b7f8c9d5-q4w2e -n report | sed -n '/^Events:/,$p'
```

<details>
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

```text
504 30.004
```

</details>

## 提出判断与处置

### 判断候选

1. 镜像仓库的拉取凭据失效
2. 镜像标签被覆盖或删除
3. 镜像只有 amd64 平台
4. 新节点磁盘空间不足以解包镜像

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 先限定 amd64 节点，再补多架构构建

```bash
kubectl -n report patch deployment report-api --type=merge -p '{"spec":{"template":{"spec":{"nodeSelector":{"kubernetes.io/arch":"amd64"}}}}}'
# 随后在构建流水线中同时产出 linux/amd64 与 linux/arm64，验证后移除该限制
```

2. 重建镜像仓库的拉取 Secret

```bash
# 演练模拟：删除并重新创建 report 命名空间的 imagePullSecret
```

3. 把 imagePullPolicy 改成 Always

```bash
kubectl -n report patch deployment report-api --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/imagePullPolicy","value":"Always"}]'
```

4. 下线整个 arm64 节点池

```bash
# 演练模拟：把 arm64 节点池缩容到 0
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 镜像仓库的拉取凭据失效（不成立）：推翻依据：错误码是 NotFound 而不是 401；在同一个 arm64 节点上，同仓库的多架构镜像可以拉取，amd64 节点上的副本也能正常启动。何时再考虑：错误中出现 unauthorized、401 或 denied。
- 镜像标签被覆盖或删除（不成立）：推翻依据：仓库找到了 2.3.1 的镜像索引，amd64 节点仍在使用同一标签；错误说的是平台不匹配。何时再考虑：所有节点都拉不到，错误指向 manifest unknown 或标签不存在。
- 镜像只有 amd64 平台（成立）：失败的副本全部在新加入的 arm64 节点上；镜像索引只有 linux/amd64；containerd 报告 no match for platform in manifest。调度器不感知镜像平台，同一 pool 标签让 arm64 节点也成了候选。
- 新节点磁盘空间不足以解包镜像（不成立）：推翻依据：错误发生在解析清单阶段，尚未开始下载镜像层；同节点上另一个镜像能拉取。何时再考虑：错误出现在解包阶段，提示 no space left on device，或节点有 DiskPressure。

### 处置说明

- 先限定 amd64 节点，再补多架构构建（有效）：nodeSelector 只影响 report-api，让副本回到能运行的节点，立刻恢复容量；多架构构建是长期修复，在 arm64 上验证通过后再移除限制。改完检查 4 个副本是否 Running，并重新请求导出。
- 重建镜像仓库的拉取 Secret（不采用）：凭据不是问题，重建后错误不变；处理凭据还会引入不必要的泄漏风险。何时适用：拉取错误明确为认证失败。
- 把 imagePullPolicy 改成 Always（不采用）：拉取策略只决定是否重新拉取，不改变平台匹配结果；在 amd64 节点上还会增加每次启动的拉取开销。何时适用：节点上缓存了被覆盖标签的旧镜像，需要强制获取新内容。
- 下线整个 arm64 节点池（不采用）：其他已支持多架构的工作负载也会失去这部分容量，代价远大于一个 Deployment 的调度约束。何时适用：arm64 节点本身存在问题，而不是个别镜像缺少平台。

### 证据解释

**查看 report-api 的 Pod 与所在节点**：两个失败的副本都在 node-arm-1、node-arm-2 上，两个正常的副本在 node-a、node-c 上。同一镜像标签按节点分成两组结果，这是最值得追的差异。修复后 4 个副本都在 node-a/b/c 上运行，这是状态复验。

**查看失败副本的事件**：错误码是 NotFound，原因是 no match for platform in manifest：仓库找到了这个标签，但其中没有适合本节点平台的镜像清单。认证失败会是 401 或 unauthorized，标签不存在会是 manifest unknown 或 not found 指向标签本身。修复后（另取新 Pod）在 amd64 节点上直接使用本地已有的镜像。

**查看节点的 CPU 架构标签**：新节点是 arm64，而且与老节点使用同一个 pool 标签，调度器认为它们等价。kubelet 拉镜像时会按节点自己的平台（linux/arm64）去镜像索引里找清单。修复前后节点不变。

**查看镜像标签包含哪些平台**：标签指向一个镜像索引，其中只有 linux/amd64 一个平台；另一项 unknown/unknown 是构建工具附带的证明清单，不能运行。arm64 节点找不到匹配项。本次止血没有改镜像，所以修复前后一致；长期修复是让构建流水线同时产出 linux/arm64。

**在 node-arm-1 上手动拉取两个镜像对比**：同一个仓库、同一套节点凭据下，多架构镜像 report-web 能拉取，report-api 不能。这排除了仓库连通性和凭据问题，把原因锁定在镜像本身的平台。修复后在 arm64 节点上仍然拉不下：止血方案是不再把 report-api 调度到这里，而不是让它能在这里运行。

**请求一次报表导出**：修复前请求在网关的 30 秒超时处返回 504。修复后 4.8 秒完成导出，这是业务层复验。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：events、nodes-arch、manifest。处置生效后重新检查：pods、business。

### 查看 report-api 的 Pod 与所在节点

```bash
kubectl get pods -n report -l app=report-api -o wide
```

<details>
<summary>展开修复后观察</summary>

```text
NAME                         READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED NODE   READINESS GATES
report-api-7d4c2b8f6-5mx9q   1/1     Running   0          4m    198.51.100.27   node-a   <none>           <none>
report-api-7d4c2b8f6-bk2w7   1/1     Running   0          4m    198.51.100.88   node-b   <none>           <none>
report-api-7d4c2b8f6-j6t4n   1/1     Running   0          3m    198.51.100.152  node-c   <none>           <none>
report-api-7d4c2b8f6-r8v1d   1/1     Running   0          3m    198.51.100.91   node-b   <none>           <none>
```

</details>

### 请求一次报表导出

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' 'https://report.atlas.example/api/export?day=2026-12-14'
```

<details>
<summary>展开修复后观察</summary>

```text
200 4.812
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看失败副本的事件

```text
Events:
  Type    Reason     Age   From               Message
  ----    ------     ----  ----               -------
  Normal  Scheduled  4m    default-scheduler  Successfully assigned report/report-api-7d4c2b8f6-bk2w7 to node-b
  Normal  Pulled     4m    kubelet            Container image "registry.example/atlas/report-api:2.3.1" already present on machine
  Normal  Created    4m    kubelet            Created container: report-api
  Normal  Started    4m    kubelet            Started container: report-api
```

### 查看节点的 CPU 架构标签

```text
NAME         STATUS   ROLES    AGE   VERSION   ARCH    POOL
node-a       Ready    <none>   96d   v1.33.5   amd64   general
node-arm-1   Ready    <none>   21h   v1.33.5   arm64   general
node-arm-2   Ready    <none>   21h   v1.33.5   arm64   general
node-b       Ready    <none>   96d   v1.33.5   amd64   general
node-c       Ready    <none>   96d   v1.33.5   amd64   general
```

### 查看镜像标签包含哪些平台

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

### 在 node-arm-1 上手动拉取两个镜像对比

```text
E1215 09:58:40.102655   24410 remote_image.go:180] "PullImage from image service failed" err="rpc error: code = NotFound desc = failed to pull and unpack image \"registry.example/atlas/report-api:2.3.1\": no match for platform in manifest: not found" image="registry.example/atlas/report-api:2.3.1"
FATA[0001] pulling image: rpc error: code = NotFound desc = failed to pull and unpack image "registry.example/atlas/report-api:2.3.1": no match for platform in manifest: not found
Image is up to date for sha256:4b5e57f6eb2f42b9039b3d1e13929295f231749c510cbe341cd68036d9af97e2
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：前一天加入的节点池是 arm64，并与老节点使用同一个 pool 标签。report-api 2.3.1 的镜像索引只包含 linux/amd64。HPA 扩容时，调度器把 2 个新副本放到 arm64 节点，containerd 在镜像索引中找不到 linux/arm64 的清单，拉取失败。

**机制**：镜像标签可以指向镜像索引（image index），索引按平台列出多个镜像清单。kubelet 通过 CRI 请求拉取，containerd 按节点平台选择匹配的清单；没有匹配项时返回 NotFound。调度器只看节点标签与资源，不检查镜像支持哪些平台，所以错误要到节点上拉取时才暴露。

**预防**：引入新架构节点池前，盘点工作负载镜像支持的平台；给新架构节点池加污点，由确认支持的工作负载显式容忍；在构建流水线中检查镜像索引的平台列表。

**边界与反例**：若错误是 401、unauthorized 或 denied，是凭据问题；manifest unknown 指向标签不存在；解包阶段的 no space left on device 是磁盘问题。若镜像是单平台清单而不是索引，不同 containerd 版本的报错文本可能不同，也可能拉取成功后在启动时报 exec format error。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同一镜像标签为何能在一组节点拉取？

Linux 节点从同一固定镜像索引冷拉取，仓库认证与连通性正常。两种清单均指可运行镜像，不把构建证明算作平台。只判断平台选择，不保证进程可启动。

| 组别 | 节点平台 | 索引可运行平台 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | linux/amd64 | 仅 amd64 | 可选择 amd64 清单 | 单平台索引与节点匹配，平台选择可以通过。后续下载、解包和进程启动仍有各自检查，不能仅凭匹配宣称副本健康。 | 核对节点架构、固定索引的平台项与运行时选择的清单摘要。 |
| B | linux/amd64 | amd64 与 arm64 | 从双平台索引选择 amd64 | 增加 arm64 清单不应改变 amd64 的匹配目标。平台列表齐全也不能替代对所选镜像内容的验证。 | 将节点平台与最终镜像摘要对应，确认未误选证明清单。 |
| C | linux/arm64 | 仅 amd64 | 索引无匹配的 arm64 清单 | 索引存在却没有本节点平台时，拉取可在平台选择阶段失败。不同版本的错误文本可能不同，应看失败阶段。 | 对照节点架构、索引可运行平台和拉取事件中的具体错误。 |
| D | linux/arm64 | amd64 与 arm64 | 可选择 arm64 清单 | 双平台索引提供匹配项，解决的是平台选择条件。认证、解包、程序架构与启动后的行为仍要各自验证。 | 核对 arm64 项对应的摘要与运行时所选结果，再查容器创建和启动记录。 |

</details>

## 独立复现与预检

安装了 docker buildx 或 crane 的工作站，能访问 registry.k8s.io；kubectl 指向任意可读集群，开始前用 kubectl config current-context 确认目标。全部为只读查询，不推送镜像，也不制造拉取失败。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
docker buildx imagetools inspect registry.k8s.io/pause:3.10
crane manifest registry.k8s.io/pause:3.10 | jq -r '.manifests[].platform | "\(.os)/\(.architecture)"'
kubectl config current-context && kubectl get nodes -L kubernetes.io/arch
```

预期与验证：pause:3.10 是镜像索引，列出 linux/amd64、linux/arm64 等多个平台；节点的 kubernetes.io/arch 标签说明 containerd 会为它选择哪一个清单。

## 清理

只读查询，无需清理。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本案的镜像、摘要、节点、事件与命令输出为教学推演，不是实测样本；镜像摘要是演示用的占位值。containerd 的报错文本随版本可能不同，以 NotFound 与平台不匹配这两个要素为判断依据。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

- [Kubernetes 文档：Images](<https://kubernetes.io/docs/concepts/containers/images/>)
- [OCI Image Spec v1.1.0：Image Index](<https://github.com/opencontainers/image-spec/blob/v1.1.0/image-index.md>)
- [Kubernetes 文档：Well-Known Labels, Annotations and Taints（kubernetes.io/arch）](<https://kubernetes.io/docs/reference/labels-annotations-taints/>)

## 关联课程与演练

- [image-snapshot](image-snapshot.md)
- [cri-sandbox](cri-sandbox.md)
- [scheduler](scheduler.md)
- [cri-timeout](cri-timeout.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
