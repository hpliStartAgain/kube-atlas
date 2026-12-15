<a id="hpa-与-pdb"></a>

# HPA 在算什么，PDB 又在等什么

先核对指标 API 和 CPU requests，用小样本计算原始推荐，再读行为限制与副本状态。维护侧单独检查 PDB 健康数和 Eviction API，分清两个控制过程。

## 本课问题

CPU 读数已经高于目标，副本却没变。节点维护又在等驱逐，应该分别从哪些状态查起？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/hpa-pdb) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1确认指标-api-可用"></a>

## 步骤 1：先确认资源指标能读到

读取 metrics API 与 top 的结果，确认本课 CPU 计算有没有输入，先把指标缺失和扩缩策略分开。

### 操作

```bash
kubectl get --raw /apis/metrics.k8s.io/v1beta1/namespaces/atlas-hpa/pods
kubectl -n atlas-hpa top pods
```

<details>
<summary>看输出与解释</summary>

```text
（教学推演样例：metrics-server 正常时返回 Pod 指标 JSON；缺失时返回 404 或 ServiceUnavailable）
```

metrics.k8s.io 常由独立安装的 Metrics Server 提供，读取成功后还需看指标覆盖的 Pod 与时间。404、ServiceUnavailable 等响应要按实际错误定位，不能当成业务容器 CPU 为零。

自定义和外部指标使用 custom.metrics.k8s.io、external.metrics.k8s.io 等 API。资源指标获取失败可在 HPA 中出现 FailedGetResourceMetric 等事件，当前示意没有实际指标样本。

</details>

<a id="步骤-2用公式算期望副本"></a>

## 步骤 2：用当前值与目标值算原始推荐

把 4 个当前副本、平均 200m 用量与 100m 目标代入公式。先看不考虑实际限制的推荐，再与集群状态比较。

### 先预测

先忽略窗口、策略与上下限。当前 4 副本，平均 CPU 用量 200m，目标 100m，公式给出的原始推荐是多少？

1. 保持 4，只有比值接近 1 才动作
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
<summary>看输出与解释</summary>

```text
ratio = 2.0 desiredReplicas = 8
tolerance skip? False
```

desiredReplicas=ceil(currentReplicas×currentMetricValue/desiredMetricValue)。这里 200/100=2，ceil(4×2)=8，tolerance skip? 为 False。这个结果是教学原始推荐，实际 HPA 目标还要经过后续限制。

默认容差为 0.1，比值在 0.9 至 1.1 附近可跳过动作，实际以配置为准。若指标使用 CPU 利用率，分母是 requests。本步直接比较平均用量与目标值，不能把 200m 混称为 200%。后续还要考虑缺失指标、就绪、behavior 与副本上下限。

答案：第 2 项。

平均值之比是 2，原始推荐 ceil(4×2)=8。保持 4 通常对应比值在容差范围，而 2 不在默认 0.9 至 1.1 内。

缩到 2 把这里的比例方向反了，若平均用量换成 50m、目标仍为 100m，才会得到那组原始推荐。6 也不是当前公式的结果。实际状态还需读 currentReplicas、desiredReplicas 与控制限制，原始算术不能替代最后决策。

</details>

<a id="步骤-3核对利用率分母与指标缺失"></a>

## 步骤 3：把 CPU 用量对到 requests 分母

先读容器 requests，再看 HPA 条件、事件和 Pod 覆盖，确认显示的利用率是在对哪些对象、哪个分母计算。

### 操作

```bash
kubectl -n atlas-hpa get deployment atlas-web -o jsonpath='{.spec.template.spec.containers[0].resources.requests}'
kubectl -n atlas-hpa describe hpa atlas-web
kubectl -n atlas-hpa get pods
```

<details>
<summary>看输出与解释</summary>

```text
requests: cpu 100m
HPA events: 正常时 ScalingActive；指标缺失时 FailedGetResourceMetric
（教学推演样例）
```

同样 200m 用量，requests=100m 时为 200%，requests=200m 时为 100%。分母改变会改变利用率，即使进程实际用量没变。

ScalingActive 属于 HPA 条件，FailedGetResourceMetric 等是可能出现的事件，教学摘要没有把两者作为同一种记录。删除中或失败 Pod、未就绪 Pod 与缺失指标会按规则影响计算，特别是缩容时可能采取保守判断。命令只投影首个容器 requests，实际利用率还需完整核对目标资源和相关容器。

</details>

<a id="步骤-4读稳定窗口与行为策略"></a>

## 步骤 4：原始推荐之外，再读窗口与限制

读 HPA YAML 和条件，看看哪项稳定窗口、步长或上下限决定这一轮同步能否动作，以及能改变多少副本。

### 操作

```bash
kubectl -n atlas-hpa get hpa atlas-web -o yaml
kubectl -n atlas-hpa get hpa atlas-web -o jsonpath='{.status.conditions}'
```

<details>
<summary>看输出与解释</summary>

```text
behavior: scaleDown.stabilizationWindowSeconds 默认 300
conditions: AbleToScale=True, ScalingActive=True
（教学推演样例）
```

参考同步周期为 15 秒，缩容稳定窗口默认 300 秒，即 5 分钟。窗口内采用较高的历史推荐，避免指标下降后立即反复缩容。

behavior 可以设置扩缩窗口和步长策略，扩容通常响应较快，但仍受配置和上下限约束。利用率高而副本未变时，结合 AbleToScale、ScalingActive 与 ScalingLimited 等条件或原因，核对限制来自哪里。

</details>

<a id="步骤-5读-pdb-与驱逐边界"></a>

## 步骤 5：用健康数核对一次可驱逐额度

这一步转到维护侧，读取 PDB 当前健康数、目标健康数和允许中断数，确认它保护哪些 Pod，是否适用于本次 Eviction。

### 操作

```bash
kubectl -n atlas-hpa get pdb atlas-web -o wide
kubectl -n atlas-hpa get pdb atlas-web -o jsonpath='{.status.disruptionsAllowed} {.status.currentHealthy} {.status.desiredHealthy}'
```

<details>
<summary>看输出与解释</summary>

```text
MIN AVAILABLE 1, ALLOWED DISRUPTIONS 1（示例，副本 2 时）
disruptionsAllowed=1, currentHealthy=2, desiredHealthy=1
（教学推演样例）
```

独立教学样例中副本为 2，currentHealthy=2，desiredHealthy=1，disruptionsAllowed=1。这个无并发、状态已收敛的例子可用两者之差解释额度，不能把差值当成所有时刻未经限制的实际允许数。

PDB 用 minAvailable 或 maxUnavailable 描述健康要求，约束经 Eviction API 发起的相关自愿驱逐。当 PDB 状态已更新到最新且 disruptionsAllowed=0 时，健康 Pod 通常无法继续该次驱逐，drain 可能等待，未健康 Pod 还要按其驱逐策略判断。直接 delete、删除控制器、工作负载滚动更新和节点故障不会因 PDB 自动获得同样保护。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="hpa-控制循环分母公式容差与窗口"></a>

### 推荐副本为什么可能不等于实际副本

HPA 通过 scale 子资源读写 Deployment、ReplicaSet、StatefulSet 等目标，参考同步周期为 15 秒。资源指标来自 metrics.k8s.io，自定义和外部指标来自相应聚合 API。

核心原始公式是 desiredReplicas=ceil(currentReplicas×currentMetricValue/desiredMetricValue)。默认容差 0.1，对应比值 0.9 至 1.1。利用率以 requests 为分母，不是 limits 或节点容量，过低或过高的请求量会改变利用率与扩缩判断。

原始推荐之后，还要处理指标缺失、就绪与删除状态、缩容稳定窗口和行为限制。默认缩容窗口为 5 分钟，可配置例如每 15 秒最多扩 4 个或 100% 等策略。minReplicas/maxReplicas 进一步限定目标。本课独立公式得到 8，而 lab 设置最大 6，两者条件不同，不能以 8 作为 lab 必须达到的实际数量。

GitOps 或手工固定 replicas 与 HPA 同时写入时，也可能覆盖目标。先核对所有写入者和事件，再判断是否控制故障。手动扩容不能代替修复缺失的指标来源，缩容稳定窗口也不应只凭等待就认定异常。

<a id="pdb-的保护边界与-drain-决策"></a>

### PDB 能约束哪种维护动作

PDB 约束通过 Eviction API 发起的相关自愿驱逐，例如 drain、集群缩容或节点维护。节点故障和内核崩溃不能被 PDB 阻止，直接 delete、删除控制器或工作负载自己的更新也不能当成同样受到保护的动作。

minAvailable 与 maxUnavailable 用于确定健康要求。教学样例在状态已收敛且无并发时，用 currentHealthy−desiredHealthy 解释 disruptionsAllowed，实际还需考虑状态代次、正在处理的驱逐及非负边界。minAvailable 等于当前健康副本时，可能没有健康 Pod 可用的中断额度，但未健康 Pod 的驱逐还需看相应策略，不能泛化为所有动作永远禁止。

drain 等待时，先核对 selector、currentHealthy、desiredHealthy、disruptionsAllowed，再看就绪与正在进行的驱逐。等待副本恢复、改期维护，或在授权下调整预算，都是需要结合服务容量判断的选择。

直接删除 Pod 会绕过 Eviction 的预算检查，删除 PDB 则改变整个保护范围，不能用来替代原因分析。滚动更新应看工作负载的更新策略，不能把其中的中断直接称为 PDB 失效。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| HPA 控制器 | 推荐使用哪次指标窗口 |
| metrics API | 指标覆盖了哪些 Pod |
| scale 子资源 | 哪个控制器写 scale |
| Deployment 与 RS | 当前与就绪副本各是多少 |
| PDB | 预算保护哪些健康 Pod |
| Eviction API | 走驱逐接口还是直接删除 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

HPA 目标 CPU 利用率 50%，当前显示 80%，副本长期没有变化。先检查哪一组信息？

1. 手动扩到预计副本数再观察
2. 将目标利用率提高到 90%
3. 删除并重新创建 HPA
4. 查 HPA 事件与指标状态

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

80%/50%=1.6，先读指标是否齐全、Pod 是否就绪，以及 FailedGetResourceMetric、FailedComputeMetricsReplicas、ScalingLimited 等事件或条件，结合 behavior 与 min/max 判断限制。

手动写副本可能与 HPA 交替覆盖，提高目标不解释原来的不动作，重建则可能丢掉已有事件。只有独立证据说明控制器失效并需应急，才考虑授权范围内的临时处置。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

相同 CPU 用量，换分母和目标会怎样？

模型固定 4 个已就绪 Pod，每 Pod 一个容器，各用 100m CPU，指标完整。仅比较原始推荐，暂不应用窗口、behavior 与副本上下限。

| 组别 | 单 Pod CPU 请求量 | 目标 CPU 利用率 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 100m | 50% | 当前利用率 100%，原始推荐 8 | 100m/100m=100%，4×100%/50%=8。 | 分别核对用量、requests、目标与当前副本，再复算原始比例。 |
| B | 100m | 100% | 当前利用率 100%，原始推荐 4 | 当前利用率等于 100% 目标，比值为 1，原始推荐为 4。 | 核对目标是 100%，再按请求分母计算当前利用率与实际容差。 |
| C | 200m | 50% | 当前利用率 50%，原始推荐 4 | 用量仍为 100m，requests=200m，使利用率为 50%，等于目标。 | 对应同一窗口的 100m 用量、200m 请求与 50% 目标，确认分母没有使用 limits。 |
| D | 200m | 100% | 当前利用率 50%，原始推荐 2 | 当前利用率是目标的一半，4×50%/100%=2，实际缩容还需独立处理限制。 | 手算后再读缩容窗口、历史推荐与最小副本数，核对实际期望。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 当前副本（个） | 4 | 4 | 4 | 4 |
| 原始推荐（个） | 8 | 4 | 4 | 2 |

</details>

## 独立复现与预检

在可丢弃测试集群创建独占 Namespace atlas-hpa 与 Deployment/HPA/PDB，kubectl 需有相应权限，节点缓存 busybox:1.36.1 或等价镜像。Metrics Server 为可选前提，缺失时记录指标分支不支持，仍可读公式与 PDB。已有同名对象不属于本课、镜像不可用、准入拒绝，或 90 秒未 Available 时停止，确认归属后清理。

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

预期与验证：指标 API 可用时应读取实际利用率与条件，无负载不扩容可以正常。指标缺失则保留获取失败事件。PDB 例子按当前健康数与目标健康数读额度，不能省略收敛前提。独立公式的 4×200/100 得 8，lab 的 HPA 最大值为 6，不期待其突破上限。本实验不制造负载、不执行 drain。


## 清理

核对 atlas-hpa 归属后，执行 kubectl delete namespace atlas-hpa --wait=true，再执行 kubectl get namespace atlas-hpa --ignore-not-found，确认没有输出。只删除本课 Namespace，不修改节点或执行真实驱逐。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：指标、HPA/PDB 状态及公式例子均为教学推演，未在真实集群执行。公式、默认容差 0.1、同步 15 秒、缩容窗口 5 分钟、requests 分母与 PDB 作用范围依据所列文档。

配套现场实验未覆盖扩缩与驱逐。8 副本是独立原始推荐，lab 的最大 6 是另一条件。disruptionsAllowed 差值只解释已收敛的简单样例，不代替实际状态与并发检查。

内容修订：1。

- [Kubernetes 文档：Horizontal Pod Autoscaling](<https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/>)
- [Kubernetes 文档：配置 PodDisruptionBudget](<https://kubernetes.io/docs/tasks/run-application/configure-pdb/>)
- [Kubernetes 文档：中断（自愿与非自愿）](<https://kubernetes.io/docs/concepts/workloads/pods/disruptions/>)

</details>

## 关联课程与演练

- [发布进度和业务响应，分别看](rollout.md)
- [ReplicaSet 怎样处理副本变化](controllers.md)
- [节点有压力，先读条件和时间](node-pressure.md)
- [把错误预算和尾延迟算一遍](observe-slo.md)
- [新租户刚上线，生产写入就开始大面积 503](priority-chain.md)

上一篇：[把错误预算和尾延迟算一遍](observe-slo.md) · 下一篇：[维护前，逐项查版本、健康和预算](cluster-ops.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
