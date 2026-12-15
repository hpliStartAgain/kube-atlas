# 滚动发布

用 maxSurge 与 maxUnavailable 控制发布节奏，观察新旧 ReplicaSet 的缩放与端点切换，制造一次就绪失败导致的停滞，再按证据回滚并验证业务恢复。

从 API 对象到请求成功 · 第 13 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/rollout) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：Deployment
- 1：新 ReplicaSet
- 2：旧 ReplicaSet
- 3：就绪探针
- 4：Service 端点
- 5：修订历史

## 本课问题

滚动更新如何保证可用副本不低于下限，卡住时该等待还是回滚？

## 步骤 1：建立带就绪探针的基线

发布节奏由就绪状态驱动。先部署一个就绪探针真实生效的基线。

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
<summary>展开观察、解释与预测答案</summary>

```text
deployment.apps/atlas-web created
Waiting for deployment "atlas-web" rollout to finish: 0 of 2 updated replicas are available...
deployment "atlas-web" successfully rolled out
（教学推演样例）
```

maxSurge=1 允许临时多 1 个 Pod，maxUnavailable=0 要求可用副本始终不低于期望。就绪探针通过才算可用，这是发布节奏的输入。输出为教学推演样例。

</details>

## 步骤 2：触发更新，观察新旧 ReplicaSet

模板变更产生新修订与新 ReplicaSet。用环境变量变更触发，避免镜像拉取干扰。

### 操作

```bash
kubectl -n atlas-rollout set env deployment/atlas-web RELEASE=v2
kubectl -n atlas-rollout get replicaset -o wide
kubectl -n atlas-rollout get deployment atlas-web -o jsonpath='{.metadata.annotations.deployment\.kubernetes\.io/revision}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
NAME                    DESIRED   CURRENT   READY
atlas-web-6f7d9c8b5f    0         0         0     （旧）
atlas-web-7c8d9e0f1a    2         2         2     （新）
revision: 2
（教学推演样例，哈希为示意）
```

模板哈希变化产生新 ReplicaSet，修订注解递增。控制器按策略逐步扩新缩旧：先 surge 出新 Pod，就绪后再缩旧 Pod。旧 ReplicaSet 缩到 0 但保留，供回滚使用。输出为教学推演样例。

</details>

## 步骤 3：核对可用下限与端点切换

发布期间可用副本与端点必须持续满足下限，用状态与端点两项证据确认。

### 操作

```bash
kubectl -n atlas-rollout get deployment atlas-web -o jsonpath='{.spec.replicas} {.status.updatedReplicas} {.status.availableReplicas}'
kubectl -n atlas-rollout get endpointslices -l kubernetes.io/service-name=atlas-web
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
2 2 2
endpointslice: 两个 ready=true 端点（发布过程中短暂出现 3 个）
（教学推演样例；需先按 lab 创建 Service）
```

maxUnavailable=0 时 availableReplicas 不低于 2；maxSurge=1 允许瞬时总数到 3。 terminating 的 Pod 不计入 availableReplicas，端点随就绪状态摘挂。minReadySeconds 可要求就绪后稳定一段时间才算可用，默认 0。输出为教学推演样例。

</details>

## 步骤 4：制造就绪失败，观察发布停滞

新版本就绪失败是发布停滞的典型原因。安全地制造它，观察控制器如何保护旧版本。

### 先预测

maxUnavailable=0 时新版本 Pod 一直不 Ready，先预测旧 Pod 与服务的状态？

1. 旧 Pod 保持，服务继续由旧版本提供
2. 旧 Pod 被立即删除以强制切换
3. Deployment 自动回滚到上一修订
4. 全部 Pod 被重启以重新就绪

### 操作

```bash
kubectl -n atlas-rollout patch deployment atlas-web --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/readinessProbe/exec/command","value":["test","-f","/nonexistent"]}]'
kubectl -n atlas-rollout rollout status deployment/atlas-web --timeout=20s
kubectl -n atlas-rollout get deployment atlas-web -o jsonpath='{.status.conditions}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Waiting for deployment "atlas-web" rollout to finish: 1 of 2 updated replicas are available...
error: timed out waiting for the condition
conditions: Progressing=False, reason=ProgressDeadlineExceeded（示例）
旧 ReplicaSet 副本保持，Service 仍返回旧版本正文
（教学推演样例）
```

新 Pod 运行但就绪探针永远失败，新 ReplicaSet 无法扩到全量，旧 ReplicaSet 按 maxUnavailable=0 保持服务。超过 progressDeadlineSeconds（默认 600 秒）后 Progressing 条件报 ProgressDeadlineExceeded。这是报告而不是自动回滚：控制器继续调谐，回滚是人的决策。输出为教学推演样例。

答案：第 1 项。

maxUnavailable=0 要求可用副本不低于期望，新 Pod 不就绪时控制器保留旧 Pod，端点仍指向旧版本，服务不中断。如何区分其他选项：B 违反 maxUnavailable 语义，只有把它设为大于 0 才允许提前缩旧；C 不存在自动回滚，ProgressDeadlineExceeded 只是状态报告，rollout undo 需要显式执行；D 重启不解决就绪失败的根因，控制器也不会因此重启全部 Pod。验证方法是同时读新旧 ReplicaSet 副本数与端点就绪状态。

</details>

## 步骤 5：按证据回滚并验证业务

确认新版本就绪失败后回滚，回滚的验收是状态加业务两项。

### 操作

```bash
kubectl -n atlas-rollout rollout history deployment/atlas-web
kubectl -n atlas-rollout rollout undo deployment/atlas-web
kubectl -n atlas-rollout rollout status deployment/atlas-web --timeout=90s
kubectl -n atlas-rollout exec client -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
REVISION  CHANGE-CAUSE
1         <none>
2         <none>
3         <none>（回滚产生新修订，模板回到修订 1）
deployment "atlas-web" successfully rolled out
atlas-web
（教学推演样例）
```

rollout undo 把旧模板作为新修订发布，而不是抹掉历史；修订号继续递增。回滚后新 ReplicaSet 就绪、端点恢复、请求返回正文，三项齐全才算完成。旧 ReplicaSet 按 revisionHistoryLimit（默认 10）保留，超出在 Deployment 完成后清理。输出为教学推演样例。

</details>

## 原理深读

### 滚动更新的算术与时序

RollingUpdate 策略用 maxSurge 与 maxUnavailable 控制节奏，默认均为 25%。百分比换算时 surge 向上取整、unavailable 向下取整：replicas=2 时 25% 对应 surge 1、unavailable 0，因此默认策略在小副本数下也保证不中断。

发布过程是控制器反复调谐：先扩新 ReplicaSet 到允许的上限，等新 Pod 就绪（readiness 通过，且满足 minReadySeconds，默认 0），再缩旧 ReplicaSet，直到新 RS 达到期望、旧 RS 归零。availableReplicas 不计入 terminating 的 Pod，因此发布期间瞬时总数可能超过 replicas+maxSurge，直到旧 Pod 终止宽限期结束。

修订由模板哈希驱动，注解 deployment.kubernetes.io/revision 标记当前修订，旧 ReplicaSet 按 revisionHistoryLimit（默认 10）保留供回滚，清理只在 Deployment 达到 complete 后开始。

progressDeadlineSeconds（默认 600 秒）内无进展则 Progressing 条件报 ProgressDeadlineExceeded；暂停（paused）期间不估算进展。多次更新叠加（rollover）时控制器把中间 ReplicaSet 一并收敛，按比例缩放（proportional scaling）在扩容时按新旧比例分配。反例：把 terminating Pod 计入可用导致误判中断；把 progressDeadline 当作自动回滚。

### 停滞判断、回滚决策与验证

发布停滞的第一证据是新 ReplicaSet 的 Pod 状态：Running 但 0/1 Ready 指向就绪探针或应用初始化，CrashLoopBackOff 指向容器退出，Pending 指向调度或镜像。查新 Pod 的探针失败事件与容器日志，再决定等待（慢启动可配 startupProbe）还是回滚。

maxUnavailable=0 时旧版本保持服务，停滞不中断业务，这给决策留出时间；maxUnavailable 大于 0 时停滞可能已经降低容量，要更快处置。ProgressDeadlineExceeded 是报告不是动作，控制器继续调谐，不会自动回滚。

回滚用 kubectl rollout undo（可 --to-revision 指定），它把旧模板作为新修订发布，修订号递增而不是回退；回滚后必须重新验证状态（rollout status、新旧 RS 副本、端点）与业务（真实请求）。

常见反例：手动删除新 Pod（ReplicaSet 会重建，根因仍在）；直接 scale 旧 ReplicaSet（Deployment 控制器会调回）；把 pause 当作修复（只是冻结调谐）；未确认根因就连续回滚多个修订。金丝雀与蓝绿需要额外流量切分能力，原生 Deployment 不提供按比例导流。

### 真实反例：服务仍回包但发布停滞（k8s-rollout-stall）

独立真实反例 k8s-rollout-stall：2026-12-15 现场实测，单节点 Kubernetes v1.34.10、containerd 1.7.29、BusyBox 1.36.1。Deployment 期望 1 副本，maxSurge=1、maxUnavailable=0，progressDeadlineSeconds 显式设为 30 秒。本课步骤仍为教学模拟（replicas=2、默认 600 秒、rollout undo），与该单节点实测源分开。

健康基线 generation=observedGeneration=1，Available=True、Progressing=True（NewReplicaSetAvailable），原 ReplicaSet 一个 Ready Pod，Service 一个 Ready 端点，请求返回 atlas-rollout-ok。

用 JSON Patch 把就绪探针从 /work/ready 改为 /work/not-ready：generation=observedGeneration=2，surge 使 replicas=2，updated=1、ready=1、available=1；候选 Pod Running 但 ready=false，旧 ReplicaSet 仍 1 Ready。

Progressing 先 True（ReplicaSetUpdated），约 30 秒后转 False、reason=ProgressDeadlineExceeded，Available 保持 True。Service 唯一 Ready 端点属原副本，请求始终 rc=0、正文 atlas-rollout-ok——服务仍回包不等于发布完成。

改回 /work/ready 后 generation=observedGeneration=3，原 ReplicaSet 复用、故障 RS 缩到 0，Progressing 恢复 True。边界：单次探针引用对照，output 为实际 JSON 投影（省略随机名称/UID/地址，ownerReferences 相等映射），未采集独立 HTTP 状态码，未验证新镜像/跨节点/生产；详见公开实验 k8s-rollout-stall。

## 迁移练习

rollout status 持续等待，新 ReplicaSet 的 Pod Running 但 0/1 Ready，旧 ReplicaSet 仍满副本。最有区分度的下一步是什么？

1. 立即 rollout undo 回到上一修订
2. 调大 maxSurge 加速发布
3. 检查新 Pod 的就绪探针失败事件与容器日志
4. 删除旧 ReplicaSet 的 Pod 强制切换

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

Running 但未就绪把嫌疑定位到探针或应用初始化，先读探针失败事件与日志才能区分慢启动、配置错误与依赖故障，再决定等待或回滚。其他选项何时再考虑：确认新版本本身损坏后 rollout undo 是合理处置，但证据先行；调大 maxSurge 只增加并发新 Pod，不解决就绪失败；删除旧 Pod 违反可用下限且旧 RS 会补位，属于扩大故障的动作。若事件显示探针检查的依赖未就绪，修复依赖比回滚更对症。

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，允许创建临时 Namespace atlas-rollout 及其中 Deployment/Service/Pod；节点缓存 busybox:1.36.1 或等价镜像。停止条件：Namespace 非本课所有、镜像不可用、准入拒绝或 90 秒未 rollout 完成时停止并清理。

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

预期与验证：基线与 v2 更新成功；就绪探针改为检查不存在文件后发布停滞、rollout status 超时、旧版本继续返回正文；undo 后 rollout 完成且请求恢复。停滞期间 availableReplicas 不低于 2。

## 清理

kubectl delete namespace atlas-rollout --wait=true，再 kubectl get namespace atlas-rollout --ignore-not-found 确认为空。只删除本课 Namespace；不改动其他工作负载。

## 关联实测

- [服务仍回包，滚动发布却停住了](observation-k8s-rollout-stall.md)：现场实测，单次 Deployment 探针引用对照。output 是实际 JSON 字段投影，省略随机名称、UID、节点与地址；original/candidate 由同一 Deployment 下真实 ownerReferences 相等关系映射。命令为完整脚本阶段的阅读缩写。保留 generation、observedGeneration、条件、数量、就绪、重启、owner 相等校验、EndpointSlice 目标相等校验、请求退出码与正文；未采集独立 HTTP 状态码。恢复原模板时复用了原 ReplicaSet。未验证新镜像发布、跨节点、第三方控制器或生产业务。首个准备 Namespace 在 Deployment server dry-run 拒绝后已回收，没有创建工作负载；正式对照仅一次。

## 来源

教学推演：本课命令输出（修订、哈希、状态、请求结果）为教学推演样例，未在真实集群执行；maxSurge/maxUnavailable 默认值与取整、minReadySeconds 默认 0、progressDeadlineSeconds 默认 600 秒、revisionHistoryLimit 默认 10、修订注解与 terminating 不计入可用副本均依据所引官方文档与 API 参考。配套现场实验 k8s-rollout-stall（2026-12-15，单节点 v1.34.10，progressDeadlineSeconds=30）已在深读作为独立真实反例引入，注明 generation、Progressing=False、旧版单副本回包与恢复复用原 ReplicaSet；本课步骤仍为教学模拟（replicas=2、默认 600 秒、rollout undo），与实测源分开。

- [Kubernetes 文档：Deployment（滚动更新与回滚）](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/>)
- [Kubernetes API 参考：Deployment v1（策略与默认值）](<https://kubernetes.io/docs/reference/kubernetes-api/workload-resources/deployment-v1/>)
- [Kubernetes 文档：配置探针](<https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/>)

## 关联课程与演练

- [rollout-stuck](rollout-stuck.md)
- [controllers](controllers.md)
- [probes](probes.md)
- [service-path](service-path.md)
- [hpa-pdb](hpa-pdb.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
