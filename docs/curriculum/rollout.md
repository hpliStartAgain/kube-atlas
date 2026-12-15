<a id="滚动发布"></a>

# 发布进度和业务响应，分别看

给 atlas-web 变更模板与就绪检查，跟踪新旧 ReplicaSet、可用副本和端点。再读一次停滞记录，区分客户端等待、控制器进展期限与回滚后的验证。

## 本课问题

一次模板变更后，怎样对照发布进度与请求结果，确认当前容量和新版本状态？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/rollout) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1建立带就绪探针的基线"></a>

## 步骤 1：先部署可读到就绪状态的基线

让两个副本通过文件探针，再记录发布策略与完成状态。后面只改模板和探针，比较同一组字段。

### 操作

```bash
kubectl create namespace atlas-rollout
kubectl -n atlas-rollout apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: atlas-web
spec:
  replicas: 2
  strategy:
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: busybox:1.36.1
        command: ["/bin/sh","-ec","touch /work/ready; exec httpd -f -p 8080 -h /work"]
        readinessProbe: {exec: {command: ["test","-f","/work/ready"]}, periodSeconds: 2}
        volumeMounts: [{name: work, mountPath: /work}]
      volumes: [{name: work, emptyDir: {sizeLimit: 1Mi}}]
EOF
kubectl -n atlas-rollout rollout status deployment/atlas-web --timeout=90s
```

<details>
<summary>看输出与解释</summary>

```text
deployment.apps/atlas-web created
Waiting for deployment "atlas-web" rollout to finish: 0 of 2 updated replicas are available...
deployment "atlas-web" successfully rolled out
（教学推演样例）
```

样例从 0 of 2 available 等到 successfully rolled out。配置中的 maxSurge=1 允许为更新临时增加一个副本，maxUnavailable=0 限制滚动更新主动缩减可用副本的幅度。

就绪通过并满足 minReadySeconds 才计入可用，本课未设置该字段，默认是 0。这个策略约束发布动作，不能保证节点或应用另有故障时业务永不中断。输出为教学推演。

</details>

<a id="步骤-2触发更新观察新旧-replicaset"></a>

## 步骤 2：改一个环境变量，读 ReplicaSet 与修订

使用 RELEASE=v2 改变模板，不更换镜像，观察 ReplicaSet 身份、数量和 revision，减少镜像拉取条件的变化。

### 操作

```bash
kubectl -n atlas-rollout set env deployment/atlas-web RELEASE=v2
kubectl -n atlas-rollout get replicaset -o wide
kubectl -n atlas-rollout get deployment atlas-web -o jsonpath='{.metadata.annotations.deployment\.kubernetes\.io/revision}'
```

<details>
<summary>看输出与解释</summary>

```text
NAME                    DESIRED   CURRENT   READY
atlas-web-6f7d9c8b5f    0         0         0     （旧）
atlas-web-7c8d9e0f1a    2         2         2     （新）
revision: 2
（教学推演样例，哈希为示意）
```

这里展示更新已完成时的独立状态：旧 ReplicaSet 缩到 0，新 ReplicaSet 为 2/2/2，revision 为 2。紧接 set env 查询时，也可能看到仍在推进的中间状态，不能要求立即得到这张表。

Pod 模板变化会形成相应的模板哈希与修订。控制器在策略范围内扩新、等可用、再缩旧。旧 ReplicaSet 可保留用于回滚，缩到 0 不表示它已经删除。哈希和读数均为教学样例。

</details>

<a id="步骤-3核对可用下限与端点切换"></a>

## 步骤 3：分别核对可用副本与端点条件

先读期望、已更新、可用副本，再读 Service 对应端点。不同对象的数量和采样时刻需要分别记录。

### 操作

```bash
kubectl -n atlas-rollout get deployment atlas-web -o jsonpath='{.spec.replicas} {.status.updatedReplicas} {.status.availableReplicas}'
kubectl -n atlas-rollout get endpointslices -l kubernetes.io/service-name=atlas-web
```

<details>
<summary>看输出与解释</summary>

```text
2 2 2
endpointslice: 两个 ready=true 端点（发布过程中短暂出现 3 个）
（教学推演样例；需先按 lab 创建 Service）
```

2 2 2 表示本次状态样例的期望、已更新与可用副本均为 2。maxSurge=1 允许滚动中的活跃副本临时增加到 3，正在终止的 Pod 仍可能占资源，使看到的总对象数超过这个值，不能把总对象数与可用数混用。

本步命令的默认 EndpointSlice 表不显示 conditions.ready。两个 ready=true 及过程中短暂 3 个端点是教学摘要，需要用 YAML、JSON 或显式字段核对，地址出现不等于就绪。还需先按 lab 创建 Service，前一步只有 Deployment。minReadySeconds 默认 0，配置后可要求就绪稳定一段时间再计入可用。

</details>

<a id="步骤-4制造就绪失败观察发布停滞"></a>

## 步骤 4：改探针目标，再对照两种等待时间

将新模板的文件检查改为 /nonexistent，记录新旧副本与条件。本步的 20 秒是客户端等待上限，控制器有独立的进展期限，按各自采样时间阅读。

### 先预测

期望为 2、maxUnavailable=0，新模板的 Pod 持续不 Ready。旧副本原本可用且保持健康，没有其他故障。控制器会怎样处理旧副本？

1. 保留旧 Pod，由旧版本继续提供服务
2. 立即删除旧 Pod，强制切到新版本
3. 自动回滚 Deployment 到上一修订
4. 重启全部 Pod，使它们重新就绪

### 操作

```bash
kubectl -n atlas-rollout patch deployment atlas-web --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/readinessProbe/exec/command","value":["test","-f","/nonexistent"]}]'
kubectl -n atlas-rollout rollout status deployment/atlas-web --timeout=20s
kubectl -n atlas-rollout get deployment atlas-web -o jsonpath='{.status.conditions}'
```

<details>
<summary>看输出与解释</summary>

```text
Waiting for deployment "atlas-web" rollout to finish: 1 of 2 updated replicas are available...
error: timed out waiting for the condition
conditions: Progressing=False, reason=ProgressDeadlineExceeded（示例）
旧 ReplicaSet 副本保持，Service 仍返回旧版本正文
（教学推演样例）
```

命令把新模板的 readiness 改为检查不存在文件，新容器可以 Running，却无法通过这项就绪条件。在旧副本持续健康且没有额外故障的模型中，控制器受 maxUnavailable=0 约束，保留旧副本提供服务。

rollout status --timeout=20s 到期只说明客户端这次没有等到完成，不会把默认 600 秒的 progressDeadlineSeconds 缩成 20 秒。条件中的 ProgressDeadlineExceeded 是另一份达到进展期限后的独立样例，不是这条 20 秒等待必然生成的下一行。首行的 1 of 2 updated replicas are available 也是一份通用等待提示的示意，不能当成本步故障探针的状态投影。按本步检查不存在文件的条件，新副本无法就绪，这一行中的 1 不能据此计作已可用的新副本。

Progressing=False 报告进展超期，控制器仍会调谐，不会因此自动回滚。是否等待、改配置或回滚，要先读新 Pod 事件和日志。

答案：第 1 项。

在这个固定条件下，新副本没有增加可用数量，控制器不会靠删除健康旧副本来推进切换。可同时读新旧 ReplicaSet 数量、可用数和端点条件验证。

maxUnavailable 允许的范围不同，会影响主动缩旧的空间。ProgressDeadlineExceeded 只报告进展，不执行自动回滚。探针失败也不会让 Deployment 重启所有 Pod，需按探针类型与失败事件判断容器动作。这里的业务持续成功仍以旧副本和转发路径保持健康为前提。

</details>

<a id="步骤-5按证据回滚并验证业务"></a>

## 步骤 5：核对目标修订，再执行回滚验证

先用 history 确认当前修订与待恢复模板，再读 undo 后的状态和业务请求。所列修订表和正文为独立教学样例，应与实际历史、监听内容分别核对。

### 操作

```bash
kubectl -n atlas-rollout rollout history deployment/atlas-web
kubectl -n atlas-rollout rollout undo deployment/atlas-web
kubectl -n atlas-rollout rollout status deployment/atlas-web --timeout=90s
kubectl -n atlas-rollout exec client -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>看输出与解释</summary>

```text
REVISION  CHANGE-CAUSE
1         <none>
2         <none>
3         <none>（回滚产生新修订，模板回到修订 1）
deployment "atlas-web" successfully rolled out
atlas-web
（教学推演样例）
```

undo 将选定的历史模板作为新的修订处理，修订号继续递增，也可能复用与该模板相符的旧 ReplicaSet。它不会把原历史抹掉。可用 --to-revision 明确目标，执行前需核对历史。

显示的「修订 3 回到模板 1」是独立修订示意，不能直接套用前面的 RELEASE=v2 与探针变更序列。按那条序列，默认 undo 应针对实际上一修订，最终编号以对象历史为准。

rollout 完成后还需重新读副本、端点并请求业务。当前 manifest 没有创建返回 atlas-web 的 index.html，展示的正文也是独立业务样例，不保证这些命令原样产生该正文。revisionHistoryLimit 默认 10，历史清理在 Deployment 完成后按规则进行。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="滚动更新的算术与时序"></a>

### 可用下限怎样约束扩新与缩旧

RollingUpdate 的 maxSurge 与 maxUnavailable 默认均为 25%。百分比换算时，surge 向上取整，unavailable 向下取整：replicas=2 时分别为 1 和 0。这给控制器的更新动作设定容量范围，不能代替对应用、节点和请求路径的可用性验证。

控制器反复比较新旧 ReplicaSet，扩新、等待就绪与 minReadySeconds，再缩旧。minReadySeconds 默认 0。终止中的 Pod 不计为可用，却可能尚未释放资源，因此 Pod 总数可暂时超过 replicas+maxSurge，直到宽限期结束。

模板哈希识别模板，deployment.kubernetes.io/revision 记录修订。revisionHistoryLimit 默认 10，保留的 ReplicaSet 可供回滚，清理在更新达到 complete 后进行。

progressDeadlineSeconds 默认 600 秒，进展超过期限后可报告 ProgressDeadlineExceeded，暂停期间不估算这段进展期限。连续触发多次更新时的滚动叠加（rollover）会一并处理旧与中间 ReplicaSet，扩缩时也可能按比例分配（proportional scaling）。读取 total、available、updated 与 revision 时，要把它们各自的含义和时刻分开。

<a id="停滞判断回滚决策与验证"></a>

### 什么时候继续等，什么时候准备回滚

先看新 ReplicaSet 的 Pod。Running 但 0/1 Ready 时，查就绪探针、初始化与依赖。CrashLoopBackOff 时查退出和退避。Pending 则先看是否绑定，再区分调度与启动阶段，镜像拉取也应读具体容器状态和事件。

maxUnavailable=0 会约束控制器保留可用旧副本，但旧副本仍可能遭遇独立故障，所以服务是否正常要发请求。maxUnavailable 大于 0 时，允许的更新动作可能已经降低可用容量。进展超期本身不自动回滚。

rollout undo 可用 --to-revision 指定历史模板，结果作为新修订处理。回滚后重新核对 rollout status、新旧 ReplicaSet 数量、端点条件与真实请求，不能只看受理成功。

删新 Pod 会由 ReplicaSet 再建，直接 scale 旧 ReplicaSet 也可能被 Deployment 调回。pause 是暂停更新过程，不会修复已经出错的容器或冻结所有下级调谐。连续切换多个修订前应读清故障与目标。金丝雀或蓝绿的流量比例需要额外路由能力，Deployment 本身不提供按比例导流。

<a id="真实反例服务仍回包但发布停滞k8s-rollout-stall"></a>

### 一份独立实测：服务回包，发布仍停滞

公开实验《请求成功了，最新发布完成了吗》（k8s-rollout-stall）采于 2026-12-15，环境为单节点 Kubernetes v1.34.10、containerd 1.7.29、BusyBox 1.36.1。它使用 1 个期望副本、maxSurge=1、maxUnavailable=0，并显式设置 progressDeadlineSeconds=30 秒。课堂步骤使用 2 副本、默认 600 秒和 rollout undo，两个样本的条件与恢复方式分别读取。

实测基线 generation=observedGeneration=1，Available=True，Progressing=True，reason=NewReplicaSetAvailable。原 ReplicaSet 有 1 个 Ready Pod，Service 有 1 个 Ready 端点，请求返回 atlas-rollout-ok。

JSON Patch 将探针从 /work/ready 改为 /work/not-ready 后，generation=observedGeneration=2，surge 使 replicas=2，updated=1、ready=1、available=1。候选 Pod Running 但 ready=false，原 ReplicaSet 保持 1 个 Ready 副本。

Progressing 先为 True、reason=ReplicaSetUpdated，约 30 秒后变为 False、reason=ProgressDeadlineExceeded，Available 仍为 True。唯一 Ready 端点属于原副本，请求一直 rc=0、正文为 atlas-rollout-ok。业务响应与发布进度在这里回答了不同问题。

改回 /work/ready 后，generation=observedGeneration=3，原 ReplicaSet 被复用，故障 ReplicaSet 缩到 0，Progressing 恢复 True。这是单次探针引用对照，实际 JSON 投影省略随机名称、UID、地址，并保留 ownerReferences 的相等映射。未采集独立 HTTP 状态码，未验证新镜像、跨节点或生产。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- Deployment
- 新 ReplicaSet
- 旧 ReplicaSet
- 就绪探针
- Service 端点
- 修订历史

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

rollout status 一直等待，新 ReplicaSet 的 Pod 为 Running、0/1 Ready，旧 ReplicaSet 仍满副本。下一步先查什么？

1. 立即 rollout undo，回到上一修订
2. 增大 maxSurge，让发布更快
3. 查新 Pod 就绪探针失败事件和容器日志
4. 删除旧 ReplicaSet 的 Pod，强制切换

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

先读失败事件和日志，区分初始化、配置或依赖问题，再决定等待或回滚。状态是 Running，但尚未就绪，正好需要补这部分证据。

确认新版本有问题后，undo 可以是处置选择。增加 surge 只会增加可创建数量，不能修复相同失败条件。删除健康旧 Pod 会损失当前容量，且 ReplicaSet 可能补位。若根因在依赖，回滚也未必解决，需按证据判断。

</details>

## 独立复现与预检

只在可丢弃测试集群创建独占 Namespace atlas-rollout 与其中 Deployment/Service/Pod，kubectl 需有相应权限，节点缓存 busybox:1.36.1 或等价镜像。已有同名对象不属于本课、镜像不可用、准入拒绝，或正常基线/恢复阶段 90 秒未 rollout 完成时停止，确认归属后清理。故障对照的 20 秒超时是预期观察，不等于默认 600 秒进展期限已到。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-rollout
kubectl -n atlas-rollout apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: atlas-web
spec:
  replicas: 2
  strategy:
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: busybox:1.36.1
        command: ["/bin/sh","-ec","touch /work/ready; exec httpd -f -p 8080 -h /work"]
        readinessProbe: {exec: {command: ["test","-f","/work/ready"]}, periodSeconds: 2}
        volumeMounts: [{name: work, mountPath: /work}]
      volumes: [{name: work, emptyDir: {sizeLimit: 1Mi}}]
---
apiVersion: v1
kind: Service
metadata:
  name: atlas-web
spec:
  selector: {app: web}
  ports: [{port: 80, targetPort: 8080}]
---
apiVersion: v1
kind: Pod
metadata:
  name: client
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 3600"]
EOF
kubectl -n atlas-rollout rollout status deployment/atlas-web --timeout=90s
kubectl -n atlas-rollout set env deployment/atlas-web RELEASE=v2
kubectl -n atlas-rollout get replicaset -o wide
kubectl -n atlas-rollout patch deployment atlas-web --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/readinessProbe/exec/command","value":["test","-f","/nonexistent"]}]'
kubectl -n atlas-rollout rollout status deployment/atlas-web --timeout=20s
kubectl -n atlas-rollout get deployment atlas-web -o jsonpath='{.status.conditions}'
kubectl -n atlas-rollout exec client -- wget -T 2 -q -O - http://atlas-web/
kubectl -n atlas-rollout rollout undo deployment/atlas-web
kubectl -n atlas-rollout rollout status deployment/atlas-web --timeout=90s
kubectl -n atlas-rollout exec client -- wget -T 2 -q -O - http://atlas-web/
```

预期与验证：预期基线与 RELEASE=v2 更新完成，改探针后新副本无法就绪，20 秒等待可超时。旧副本保持健康时，控制器不会主动把可用数缩到 2 以下，但需分别核对实际副本与端点条件。undo 后应重新验证完成状态与请求。manifest 没有写入 atlas-web 正文，不能把示意正文当成必然结果，也不能把独立修订表当成这条序列的实际历史。


## 清理

确认 atlas-rollout 只含本课对象后，执行 kubectl delete namespace atlas-rollout --wait=true，再执行 kubectl get namespace atlas-rollout --ignore-not-found，确认没有输出。不改动其他工作负载。

## 关联实测

- [请求成功了，最新发布完成了吗](observation-k8s-rollout-stall.md)：这是一次 Deployment 探针引用的现场对照。output 保留实际 JSON 的 generation、observedGeneration、条件、数量、就绪、重启、owner 相等校验、EndpointSlice 目标相等校验、请求退出码与正文，省略随机名称、UID、节点和地址。original/candidate 按同一 Deployment 下真实 ownerReferences 的相等关系映射，命令只是完整脚本阶段的阅读缩写。请求未独立采集 HTTP 状态码。恢复原模板时复用了原 ReplicaSet，未验证新镜像发布、跨节点、第三方控制器或生产业务。首个准备 Namespace 在 Deployment server dry-run 被拒绝后已回收，未创建工作负载，正式对照只有一次。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：课堂步骤中的修订、哈希、条件与请求正文为教学推演，未在真实集群执行。策略取整、minReadySeconds 默认 0、进展期限默认 600 秒、历史默认 10，以及终止中副本的处理依据所列文档。进展超期条件、修订表和正文各是独立示例，不能直接视为相邻命令的连续输出。

独立实测《请求成功了，最新发布完成了吗》（k8s-rollout-stall）采于 2026-12-15，单节点 v1.34.10，期望 1 副本、进展期限 30 秒，恢复方式为改回探针并复用原 ReplicaSet。条件、代次与请求正文见深读，未采集独立 HTTP 状态码，不能与课堂的 2 副本、600 秒、undo 序列合并。

内容修订：1。

- [Kubernetes 文档：Deployment（滚动更新与回滚）](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/>)
- [Kubernetes API 参考：Deployment v1（策略与默认值）](<https://kubernetes.io/docs/reference/kubernetes-api/workload-resources/deployment-v1/>)
- [Kubernetes 文档：配置探针](<https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/>)

</details>

## 关联课程与演练

- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)
- [ReplicaSet 怎样处理副本变化](controllers.md)
- [一个 ready 文件，三处状态](probes.md)
- [沿 Service 查一次连接失败](service-path.md)
- [HPA 在算什么，PDB 又在等什么](hpa-pdb.md)

上一篇：[从 PVC 追到容器里的 /data](pvc-csi.md) · 下一篇：[节点有压力，先读条件和时间](node-pressure.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
