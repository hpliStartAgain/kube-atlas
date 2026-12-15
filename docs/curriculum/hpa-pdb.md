# HPA 与 PDB

理解 HPA 的利用率分母是 requests、副本公式与容差、稳定窗口与指标缺失处理，以及 PDB 只约束经 Eviction API 的自愿驱逐，把扩容不动与 drain 卡住分别归因。

从 API 对象到请求成功 · 第 16 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/hpa-pdb) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| HPA 控制器 | 推荐值依据哪个窗口 |
| metrics API | 用量是否覆盖所有副本 |
| scale 子资源 | 谁写入目标副本数 |
| Deployment 与 RS | 期望与就绪相差多少 |
| PDB | 允许中断数如何计算 |
| Eviction API | 请求经过哪种删除接口 |

## 本课问题

利用率高了 HPA 为什么不扩容，有了 PDB 为什么 drain 还会卡住？

## 步骤 1：确认指标 API 可用

HPA 的输入来自指标 API。指标不可用时一切扩容判断都无从谈起。

### 操作

```bash
kubectl get --raw /apis/metrics.k8s.io/v1beta1/namespaces/atlas-hpa/pods
kubectl -n atlas-hpa top pods
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（教学推演样例：metrics-server 正常时返回 Pod 指标 JSON；缺失时返回 404 或 ServiceUnavailable）
```

metrics.k8s.io 通常由 Metrics Server 这个独立插件提供，需要单独部署；custom.metrics.k8s.io 与 external.metrics.k8s.io 提供自定义与外部指标。指标 API 不可用时 HPA 无法计算，事件出现 FailedGetResourceMetric 等。输出为教学推演样例。

</details>

## 步骤 2：用公式算期望副本

HPA 的扩缩是确定算术。手算一遍才能判断控制器行为是否符合预期。

### 先预测

currentReplicas=4，平均 CPU 用量 200m，目标 100m，先预测 HPA 的期望副本？

1. 保持 4，比值接近 1 才动作
2. 扩到 8
3. 缩到 2
4. 扩到 6

### 操作

```bash
python3 - <<'EOF'
import math
current, usage, target = 4, 200, 100
ratio = usage/target
desired = math.ceil(current*ratio)
print('ratio =', ratio, 'desiredReplicas =', desired)
print('tolerance skip?', 0.9 <= ratio <= 1.1)
EOF
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
ratio = 2.0 desiredReplicas = 8
tolerance skip? False
```

desiredReplicas = ceil(currentReplicas × currentMetricValue / desiredMetricValue)。当前 4 副本、平均用量 200m、目标 100m，比值 2，期望 8 副本。比值落在容差区间（默认 0.1，即 0.9 至 1.1）内才跳过动作。利用率的含义是用量相对 requests 的比值，分母是 requests 而不是 limits。样本为教学构造数据。

答案：第 2 项。

比值 200/100=2，期望 = ceil(4×2) = 8。如何区分其他选项：保持 4 只在比值落入容差区间（默认 0.9 至 1.1）时成立，2 远超区间；缩到 2 把比值方向弄反，那是用量 50m 的情形；6 没有公式依据，可能是把用量与目标做了加减。验证方法是读 HPA status 的 currentReplicas/desiredReplicas 与指标值复算。

</details>

## 步骤 3：核对利用率分母与指标缺失

requests 设置直接改变利用率读数；指标缺失与未就绪 Pod 会改变计算输入。

### 操作

```bash
kubectl -n atlas-hpa get deployment atlas-web -o jsonpath='{.spec.template.spec.containers[0].resources.requests}'
kubectl -n atlas-hpa describe hpa atlas-web
kubectl -n atlas-hpa get pods
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
requests: cpu 100m
HPA events: 正常时 ScalingActive；指标缺失时 FailedGetResourceMetric
（教学推演样例）
```

利用率 = 用量 / requests：requests 从 100m 改成 200m，同样 200m 用量的利用率从 200% 降到 100%，扩容压力随之变化。控制器计算前会考虑指标缺失与 Pod 就绪数：带删除时间戳与失败的 Pod 被忽略，未就绪 Pod 的指标按规则处理，缩容在指标不全时趋于保守。requests 过低会让利用率虚高、触发不必要扩容。输出为教学推演样例。

</details>

## 步骤 4：读稳定窗口与行为策略

HPA 不是每周期立即缩容。稳定窗口与 behavior 决定动作节奏。

### 操作

```bash
kubectl -n atlas-hpa get hpa atlas-web -o yaml
kubectl -n atlas-hpa get hpa atlas-web -o jsonpath='{.status.conditions}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
behavior: scaleDown.stabilizationWindowSeconds 默认 300
conditions: AbleToScale=True, ScalingActive=True
（教学推演样例）
```

控制器每 15 秒（--horizontal-pod-autoscaler-sync-period 默认）同步一次；缩容稳定窗口默认 5 分钟（--horizontal-pod-autoscaler-downscale-stabilization），窗口内取最高推荐值，避免抖动；behavior 可自定义窗口与每次扩缩的步长策略。扩容通常即时，缩容被窗口平滑。输出为教学推演样例。

</details>

## 步骤 5：读 PDB 与驱逐边界

PDB 保护的是自愿驱逐，不是所有中断。drain 卡住要先读 disruptionsAllowed。

### 操作

```bash
kubectl -n atlas-hpa get pdb atlas-web -o wide
kubectl -n atlas-hpa get pdb atlas-web -o jsonpath='{.status.disruptionsAllowed} {.status.currentHealthy} {.status.desiredHealthy}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
MIN AVAILABLE 1, ALLOWED DISRUPTIONS 1（示例，副本 2 时）
disruptionsAllowed=1, currentHealthy=2, desiredHealthy=1
（教学推演样例）
```

PDB 用 minAvailable 或 maxUnavailable 表达期望健康数，disruptionsAllowed = currentHealthy − desiredHealthy。kubectl drain 经 Eviction API 驱逐，受 PDB 约束；disruptionsAllowed 为 0 时 drain 等待。直接 delete Pod、删除控制器、滚动更新与节点故障不受 PDB 保护。minAvailable 等于副本数会禁止一切自愿驱逐。输出为教学推演样例。

</details>

## 原理深读

### HPA 控制循环：分母、公式、容差与窗口

HPA 控制器经 scale 子资源读写目标（Deployment/ReplicaSet/StatefulSet）的副本数，每 15 秒（--horizontal-pod-autoscaler-sync-period 默认）同步一次。资源指标来自 metrics.k8s.io（Metrics Server 独立部署），自定义与外部指标来自对应聚合 API。

核心公式 desiredReplicas = ceil(currentReplicas × currentMetricValue / desiredMetricValue)；比值落入容差（默认 0.1，即 0.9 至 1.1）内跳过动作。利用率的定义是用量相对 requests 的比值，分母是 requests 而非 limits 或节点容量，因此 requests 设置直接决定读数：requests 过低让利用率虚高、过高让扩容迟钝。

计算前控制器考虑指标缺失与就绪数：带删除时间戳与失败 Pod 被忽略，未就绪 Pod 按规则处理，缩容在指标不全时保守。缩容稳定窗口默认 5 分钟，窗口内取最高推荐值；behavior 可配置窗口与步长策略（如每 15 秒最多扩 4 个或 100%）。

反例：HPA 与 GitOps 同时写 replicas 互相覆盖（HPA 激活时不要在声明里固定 replicas）；把利用率分母当 limits；指标缺失时手动扩容掩盖 metrics-server 故障；把稳定窗口当故障。

### PDB 的保护边界与 drain 决策

中断分自愿与非自愿：自愿中断经 Eviction API 发起（kubectl drain、集群缩容、节点维护），PDB 只约束这类驱逐；非自愿中断（节点故障、内核崩溃）与直接 delete Pod、删除控制器、滚动更新不受 PDB 保护。

PDB 用 minAvailable 或 maxUnavailable 指定 desiredHealthy，status.disruptionsAllowed = currentHealthy − desiredHealthy；drain 逐个驱逐前检查该值，为 0 则等待，直到副本恢复健康。过严的 PDB（minAvailable 等于副本数）会禁止一切自愿驱逐，让节点维护无法进行；过松则失去保护。

drain 卡住的排查顺序：读 PDB 的 currentHealthy/desiredHealthy/disruptionsAllowed，再读目标 Pod 是否就绪（未就绪不计入 healthy），再查是否有其他驱逐正在进行。

处置要权衡：等待副本恢复、临时调整 PDB（需授权与记录）或改期维护，而不是删除 PDB 强推。反例：认为 PDB 能防节点故障影响；用直接 delete 绕过 PDB（失去保护且可能违反维护流程）；把滚动更新的中断归因于 PDB 失效。

## 迁移练习

HPA 目标 CPU 利用率 50%，当前读数 80%，但副本数长期不变。最有区分度的检查是什么？

1. 手动把副本扩到预期值并观察
2. 把目标利用率调高到 90%
3. 删除 HPA 重新创建
4. 查 HPA 事件与指标状态

<details>
<summary>展开迁移题答案</summary>

答案：第 4 项。

比值 1.6 远超容差却不动作，嫌疑在计算输入或控制器状态：读 HPA 事件（FailedGetResourceMetric、FailedComputeMetricsReplicas、ScalingLimited）、指标 API 是否可用、Pod 是否就绪、是否被 behavior 或 min/max 限制。其他选项何时再考虑：手动扩容会与 HPA 互相覆盖，只在确认 HPA 失效且需应急时临时使用；调高目标掩盖问题，只有确认 SLO 与目标本身定错时才修订；删除重建丢失事件证据，只有对象损坏时才考虑。若事件显示 ScalingLimited，再核对 minReplicas/maxReplicas 边界。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

CPU 用量不变，期望副本为什么不同？

4 个就绪 Pod，每个只有一个容器，CPU 都用掉 100m。指标齐全。只比较原始推荐，先不考虑稳定窗口、行为策略和副本上下限。

| 组别 | 每个 Pod 的请求量 | 目标 CPU 利用率 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 100m | 50% | 利用率 100%，原始推荐 8 | 100m 用量除以 100m 请求为 100%。4 乘以 100% 与 50% 的比值，向上取整得到 8。 | 对照每个容器 CPU requests 与同窗口用量，再核对 HPA 的目标利用率和当前副本数。 |
| B | 100m | 100% | 利用率 100%，原始推荐 4 | 利用率与目标都是 100%，比值为 1，原始推荐仍为 4。不能据高用量百分比直接认定要扩容。 | 读取目标是否为 100%，按请求量计算当前利用率，核对比值是否落入实际容差。 |
| C | 200m | 50% | 利用率 50%，原始推荐 4 | 用量不变，请求量增至 200m 后利用率为 50%。目标也是 50%，原始推荐保持 4。 | 对照 200m 请求量与 100m 用量，确认分母来自 requests，并核对目标利用率。 |
| D | 200m | 100% | 利用率 50%，原始推荐 2 | 当前利用率为目标的一半，公式原始推荐为 2。实际缩容仍受稳定窗口、行为策略和上下限约束。 | 手算原始推荐后，独立读取 HPA 的缩容窗口、历史推荐与最小副本数，核对实际期望值。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 当前副本（个） | 4 | 4 | 4 | 4 |
| 原始推荐（个） | 8 | 4 | 4 | 2 |

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，允许创建临时 Namespace atlas-hpa 及其中 Deployment/HPA/PDB；节点缓存 busybox:1.36.1 或等价镜像。metrics-server 可选：缺失时记录指标分支不支持，仍完成公式与 PDB 观察。停止条件：Namespace 非本课所有、镜像不可用、准入拒绝或 90 秒未 Available 时停止并清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-hpa
kubectl -n atlas-hpa apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: atlas-web
spec:
  replicas: 2
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: busybox:1.36.1
        command: ["/bin/sh","-ec","exec httpd -f -p 8080 -h /tmp"]
        resources:
          requests: {cpu: 100m, memory: 32Mi}
EOF
kubectl -n atlas-hpa wait --for=condition=Available deployment/atlas-web --timeout=90s
kubectl get --raw /apis/metrics.k8s.io/v1beta1/namespaces/atlas-hpa/pods
kubectl -n atlas-hpa autoscale deployment atlas-web --cpu-percent=50 --min=2 --max=6
kubectl -n atlas-hpa get hpa atlas-web -o wide
kubectl -n atlas-hpa describe hpa atlas-web
kubectl -n atlas-hpa create pdb atlas-web --min-available=1 --selector=app=web
kubectl -n atlas-hpa get pdb atlas-web -o jsonpath='{.status.disruptionsAllowed} {.status.currentHealthy} {.status.desiredHealthy}'
python3 -c 'import math; print("desiredReplicas =", math.ceil(4*200/100))'
```

预期与验证：metrics API 可用时 HPA 报告当前利用率并维持副本（无负载时利用率低，不扩容属正常）；缺失时 HPA 事件指向指标获取失败。PDB disruptionsAllowed = currentHealthy − desiredHealthy。公式手算 4 副本、200m/100m 得 8。本实验不制造负载、不执行 drain。

## 清理

kubectl delete namespace atlas-hpa --wait=true，再 kubectl get namespace atlas-hpa --ignore-not-found 确认为空。只删除本课 Namespace；不修改节点、不执行真实驱逐。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课命令输出（指标、HPA/PDB 状态）为教学推演样例，未在真实集群执行；副本公式、容差 0.1、同步 15 秒、缩容稳定窗口默认 5 分钟、利用率以 requests 为分母、PDB 仅约束 Eviction API 自愿驱逐与 disruptionsAllowed 计算均依据所引官方文档。配套现场实验未覆盖 HPA 与 PDB，相关观察以本课 lab 在读者自有隔离环境复现为准。

- [Kubernetes 文档：Horizontal Pod Autoscaling](<https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/>)
- [Kubernetes 文档：配置 PodDisruptionBudget](<https://kubernetes.io/docs/tasks/run-application/configure-pdb/>)
- [Kubernetes 文档：中断（自愿与非自愿）](<https://kubernetes.io/docs/concepts/workloads/pods/disruptions/>)

## 关联课程与演练

- [rollout](rollout.md)
- [controllers](controllers.md)
- [node-pressure](node-pressure.md)
- [observe-slo](observe-slo.md)
- [priority-chain](priority-chain.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
