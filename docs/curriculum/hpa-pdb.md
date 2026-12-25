<a id="hpa-与-pdb"></a>

# CPU 早就超了目标，HPA 怎么一动不动？

先看指标 API 和 CPU requests，用一个小样本算出原始推荐，再读行为限制和副本状态。维护那边单独看 PDB 的健康数和 Eviction API，两个控制过程别搅在一起。

## 本课问题

HPA 那条公式算出来的数，为什么常常不是最后的副本数？drain 卡在等驱逐时，PDB 又在等什么？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/hpa-pdb) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1确认指标-api-可用"></a>

## 步骤 1：先看资源指标读不读得到

读 metrics API 和 top 的结果，看本课的 CPU 计算有没有输入，先把「没指标」和「扩缩策略」分开。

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

metrics.k8s.io 一般由单独安装的 Metrics Server 提供。读到了，还要看指标覆盖了哪些 Pod、是什么时候的。回的是 404 或 ServiceUnavailable，就按实际报错去定位，别当成业务容器 CPU 为零。

自定义和外部指标走 custom.metrics.k8s.io、external.metrics.k8s.io 这些 API。资源指标拿不到时，HPA 里会出现 FailedGetResourceMetric 这类事件。

</details>

<details>
<summary>补充说明</summary>

这里是示意，没有实际的指标样本。

</details>

<a id="步骤-2用公式算期望副本"></a>

## 步骤 2：用当前值和目标值，算出原始推荐

把 4 个副本、平均用量 200m、目标 100m 代进公式，先看不考虑任何限制时推荐多少，再和集群状态比。

### 先预测

先不管窗口、策略和上下限。现在 4 个副本，平均 CPU 用量 200m，目标 100m，公式给的原始推荐是多少？

1. 保持 4，比值接近 1 时才会动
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

desiredReplicas=ceil(currentReplicas×currentMetricValue/desiredMetricValue)。200/100=2，ceil(4×2)=8，比值不在容差范围里，所以不会跳过。8 只是原始推荐，实际的 HPA 目标还要经过后面一串限制。

默认容差是 0.1，比值落在 0.9 到 1.1 之间就可能不动作，实际以配置为准。这一步直接拿平均用量和目标值比，200m 别说成 200%。用 CPU 利用率时，分母是 requests。

答案：第 2 项。

平均值的比是 2，原始推荐 ceil(4×2)=8。保持 4 对应的是比值在容差里，2 远不在默认的 0.9 到 1.1 之间。

缩到 2 是把比例倒过来了，平均用量换成 50m、目标还是 100m，才会算出这个数。6 也不是这条公式的结果，它可能让人想起 lab 里的上限。实际状态还得读 currentReplicas、desiredReplicas 和控制限制，原始算术替代不了最后的决策。

</details>

<details>
<summary>补充说明</summary>

后面还要考虑缺失的指标、就绪状态、behavior 和副本上下限。

</details>

<a id="步骤-3核对利用率分母与指标缺失"></a>

## 步骤 3：CPU 用量对上 requests 这个分母

先读容器的 requests，再看 HPA 的条件、事件和覆盖了哪些 Pod，弄清利用率是对哪些对象、拿哪个分母算的。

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

同样是 200m 的用量，requests=100m 就是 200%，requests=200m 就是 100%。进程实际用多少没变，分母一换，利用率就跟着变，HPA 的判断也跟着变。

ScalingActive 是 HPA 的条件，FailedGetResourceMetric 是可能出现的事件，两者不是同一种记录。正在删除或失败的 Pod、没就绪的 Pod、缺指标的 Pod，都会按规则影响计算，缩容时尤其可能保守。

</details>

<details>
<summary>补充说明</summary>

命令只取了第一个容器的 requests，实际利用率要把目标资源和相关容器都看全。

</details>

<a id="步骤-4读稳定窗口与行为策略"></a>

## 步骤 4：原始推荐之后，还有窗口和限制

读 HPA 的 YAML 和条件，看是哪个稳定窗口、步长或上下限，决定了这一轮同步能不能动、能动多少。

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

参考同步周期是 15 秒，缩容稳定窗口默认 300 秒，也就是 5 分钟。窗口里取较高的那个历史推荐，免得指标一降就马上来回缩。

behavior 可以设扩缩窗口和步长，扩容一般反应快些，但同样受配置和上下限约束。利用率高、副本却不变时，结合 AbleToScale、ScalingActive、ScalingLimited 这些条件或原因，找出限制是从哪儿来的。

</details>

<a id="步骤-5读-pdb-与驱逐边界"></a>

## 步骤 5：用健康数算一次能驱逐几个

这一步换到维护那边，读 PDB 的当前健康数、目标健康数和允许中断数，看它护着哪些 Pod、管不管这次 Eviction。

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

样例里副本是 2，currentHealthy=2，desiredHealthy=1，disruptionsAllowed=1。在这个没有并发、状态已经稳定的例子里，额度可以用两者之差来解释。换个时刻，实际额度可能还受别的限制，别直接套这个差值。

PDB 用 minAvailable 或 maxUnavailable 描述健康要求，管的是经 Eviction API 发起的自愿驱逐。PDB 状态已经是最新、disruptionsAllowed=0 时，健康 Pod 这次一般驱逐不了，drain 可能就等着。没就绪的 Pod 还要看它的驱逐策略。直接 delete、删控制器、负载自己滚动更新、节点故障，这些情况有 PDB 也得不到同样的保护。

</details>

<details>
<summary>补充说明</summary>

这是独立的教学样例。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="hpa-控制循环分母公式容差与窗口"></a>

### 推荐副本，为什么可能不等于实际副本

HPA 通过 scale 子资源去读写 Deployment、ReplicaSet、StatefulSet 这些目标，参考同步周期 15 秒。资源指标来自 metrics.k8s.io，自定义和外部指标来自对应的聚合 API。

核心公式是 desiredReplicas=ceil(currentReplicas×currentMetricValue/desiredMetricValue)。默认容差 0.1，对应比值 0.9 到 1.1。利用率以 requests 为分母，不是 limits，也不是节点容量，requests 设得过低或过高，都会改变利用率和扩缩判断。

原始推荐之后，还要处理缺指标、就绪和删除状态、缩容稳定窗口和行为限制。默认缩容窗口 5 分钟，可以配成比如每 15 秒最多扩 4 个或 100% 这样的策略。minReplicas、maxReplicas 再把目标框住。本课独立公式算出 8，lab 里最大值设的是 6，条件不一样，别指望 lab 真到 8。

GitOps 或者手工固定的 replicas 和 HPA 同时在写，也可能把目标盖掉。先把所有写入者和事件看清楚，再判断是不是控制出了问题。缺了指标来源，就去把它修好，手动扩容替代不了。缩容本来就有稳定窗口，别等了一会儿没动就当成异常。

<a id="pdb-的保护边界与-drain-决策"></a>

### PDB 拦得住哪种维护动作

PDB 管的是经 Eviction API 发起的自愿驱逐，比如 drain、集群缩容、节点维护。节点故障、内核崩溃它拦不住，直接 delete、删控制器、负载自己的更新，也别当成受到了同样的保护。

minAvailable 和 maxUnavailable 用来定健康要求。教学样例在状态稳定、没有并发时，用 currentHealthy−desiredHealthy 来解释 disruptionsAllowed，实际还要考虑状态代次、正在处理的驱逐和不能为负的边界。minAvailable 等于当前健康副本数时，健康 Pod 可能一个额度都没有，但没就绪的 Pod 怎么驱逐，还要看对应策略。别以为所有动作从此都被禁止了。

drain 等着的时候，先看 selector、currentHealthy、desiredHealthy、disruptionsAllowed，再看就绪状态和正在进行的驱逐。等副本恢复、改期维护、或者在授权下调预算，都要结合服务容量来选。

直接删 Pod 会绕过 Eviction 的预算检查，删 PDB 则改变了整个保护范围，都不能用来代替原因分析。滚动更新要看负载自己的更新策略，其中的中断别说成 PDB 失效。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| HPA 控制器 | 推荐用的是哪个指标窗口 |
| metrics API | 指标覆盖了哪些 Pod |
| scale 子资源 | 哪个控制器在写 scale |
| Deployment 与 RS | 当前和就绪副本各多少 |
| PDB | 预算护着哪些健康 Pod |
| Eviction API | 走的是驱逐接口还是直接删除 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

HPA 目标 CPU 利用率 50%，现在显示 80%，副本一直没变。先查哪一组信息？

1. 手动扩到预计的副本数再观察
2. 把目标利用率提到 90%
3. 删掉 HPA 再重新创建
4. 查 HPA 的事件和指标状态

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

80%/50%=1.6，该动却没动。先看指标齐不齐、Pod 就没就绪，以及有没有 FailedGetResourceMetric、FailedComputeMetricsReplicas、ScalingLimited 这类事件或条件，再结合 behavior 和 min/max 判断是谁在限。

手动写副本是最快的止血手段，可它会和 HPA 来回覆盖。提高目标解释不了原来为什么不动，重建 HPA 还可能把已有的事件弄丢。只有独立证据表明控制器失效、又必须应急，才在授权范围里考虑临时处置。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样的 CPU 用量，换个分母、换个目标会怎样？

模型固定 4 个已就绪的 Pod，每个 Pod 一个容器，各用 100m CPU，指标完整。只比较原始推荐，暂时不套窗口、behavior 和副本上下限。

| 组别 | 单 Pod CPU 请求量 | 目标 CPU 利用率 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 100m | 50% | 当前利用率 100%，原始推荐 8 | 100m/100m=100%，4×100%/50%=8。 | 用量、requests、目标和当前副本分别看一遍，再把原始比例重算一次。 |
| B | 100m | 100% | 当前利用率 100%，原始推荐 4 | 当前利用率正好等于 100% 的目标，比值是 1，原始推荐还是 4。 | 看目标确实是 100%，再按 requests 分母算当前利用率和实际容差。 |
| C | 200m | 50% | 当前利用率 50%，原始推荐 4 | 用量还是 100m，requests 换成 200m，利用率就成了 50%，正好等于目标。 | 对上同一窗口的 100m 用量、200m 请求和 50% 目标，看分母是不是误用了 limits。 |
| D | 200m | 100% | 当前利用率 50%，原始推荐 2 | 当前利用率只有目标的一半，4×50%/100%=2，真要缩容还得另外过限制。 | 手算完，再读缩容窗口、历史推荐和最小副本数，看实际的期望是多少。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 当前副本（个） | 4 | 4 | 4 | 4 |
| 原始推荐（个） | 8 | 4 | 4 | 2 |

</details>

## 独立复现与预检

在可以丢的测试集群里建独占的 Namespace atlas-hpa 以及 Deployment、HPA、PDB，kubectl 要有对应权限，节点上要有 busybox:1.36.1 或等价镜像。Metrics Server 可有可无，没有的话就记下指标这一支不支持，公式和 PDB 照样能读。碰到这几种情况就先停下：同名对象不归本课，镜像不可用，准入拒了，或者 90 秒还没 Available。弄清归属以后再清理。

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

预期与验证：指标 API 可用时，读实际利用率和条件，没负载不扩容是正常的。指标缺失就把获取失败的事件留下。PDB 的例子按当前健康数和目标健康数读额度，状态稳定这个前提不能省。独立公式 4×200/100 得 8，lab 里 HPA 的最大值是 6，别指望它突破上限。实验不造负载，也不执行 drain。


## 清理

确认 atlas-hpa 归本课以后，执行 kubectl delete namespace atlas-hpa --wait=true，再用 kubectl get namespace atlas-hpa --ignore-not-found 看一眼，没有输出就清干净了。只删本课的 Namespace，不改节点，也不做真实驱逐。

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

- [请求一直成功，发布却卡住了](rollout.md)
- [删掉一个 Pod，怎么又冒出来一个？](controllers.md)
- [Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md)
- [告警面板上的预算和 p99，自己算一遍](observe-slo.md)
- [新租户刚上线，生产写入就开始大面积 503](priority-chain.md)

上一篇：[告警面板上的预算和 p99，自己算一遍](observe-slo.md) · 下一篇：[动手维护之前，哪些读数让你停下来？](cluster-ops.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
