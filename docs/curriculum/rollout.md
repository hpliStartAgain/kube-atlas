<a id="滚动发布"></a>

# 请求一直成功，发布却卡住了

给 atlas-web 改一次模板、再改坏一次就绪检查，跟着新旧 ReplicaSet、可用副本和端点看发布走到哪了。业务请求的结果另外记，最后再读一份停滞的实测记录。

## 本课问题

改了一次模板，怎么把发布进度和请求结果对照着看，弄清现在的容量和新版本到底怎样了？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/rollout) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1建立带就绪探针的基线"></a>

## 步骤 1：先部署一个能读到就绪状态的基线

让两个副本通过文件探针，再记下发布策略和完成状态。后面只改模板和探针，比的是同一组字段。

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

样例从 0 of 2 available 一直等到 successfully rolled out。配置里 maxSurge=1，允许更新时临时多起一个副本，maxUnavailable=0 限制滚动更新时主动缩掉可用副本的幅度。

就绪通过、再满足 minReadySeconds，才算可用，本课没设这个字段，默认是 0。这套策略约束的是发布动作。节点或应用另有故障时，业务照样可能中断。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。

</details>

<a id="步骤-2触发更新观察新旧-replicaset"></a>

## 步骤 2：改一个环境变量，读 ReplicaSet 和修订

用 RELEASE=v2 改模板，不换镜像，看 ReplicaSet 的身份、数量和 revision，也免得把拉镜像的变数带进来。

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

这里展示的是更新完成以后的状态，旧 ReplicaSet 缩到 0，新 ReplicaSet 是 2/2/2，revision 是 2。set env 之后马上查，也可能看到还在推进的中间状态，不一定立刻就是这张表。

Pod 模板一变，就会有新的模板哈希和修订。控制器在策略允许的范围内扩新、等可用、再缩旧。旧 ReplicaSet 会留着给回滚用，缩到 0 不代表删了。

</details>

<details>
<summary>补充说明</summary>

哈希和读数都是教学样例。

</details>

<a id="步骤-3核对可用下限与端点切换"></a>

## 步骤 3：可用副本和端点条件，分开看

先读期望、已更新和可用的副本数，再读 Service 对应的端点。不同对象的数量和采样时间要分开记。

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

2 2 2 是这份样例里期望、已更新和可用的副本数，都是 2。maxSurge=1 允许滚动中的活跃副本临时涨到 3，正在终止的 Pod 还可能占着资源，看到的对象总数会比这个还多。总数和可用数别混着用。

minReadySeconds 默认 0，配上以后，可以要求就绪稳定一段时间再算可用。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。这条命令默认的 EndpointSlice 表不显示 conditions.ready，「两个 ready=true」和「过程中短暂出现 3 个端点」是教学摘要，要用 YAML、JSON 或指定字段去读，地址出现了也不等于就绪。还要先按 lab 建好 Service，前一步只有 Deployment。

</details>

<a id="步骤-4制造就绪失败观察发布停滞"></a>

## 步骤 4：改坏探针，再分清两种等待时间

把新模板的文件检查改成 /nonexistent，记下新旧副本和条件。这一步的 20 秒是客户端最多等多久，控制器有自己的进展期限，两者按各自的采样时间读。

### 先预测

期望 2 个副本、maxUnavailable=0，新模板的 Pod 一直不 Ready。旧副本本来可用，也一直健康，没有别的故障。控制器会怎么对待旧副本？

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

命令把新模板的 readiness 改成检查一个不存在的文件，新容器能 Running，却过不了这项就绪检查。只要旧副本一直健康、也没有别的故障，控制器受 maxUnavailable=0 约束，就会留着旧副本继续服务。

rollout status --timeout=20s 到点，只说明客户端这次没等到完成，默认 600 秒的 progressDeadlineSeconds 并没有因此缩成 20 秒。条件里的 ProgressDeadlineExceeded 是另一份到了进展期限的独立样例，不是这次 20 秒等待之后一定会出的下一行。

Progressing=False 是在报告进展超期，控制器还在调谐，也不会因此自动回滚。等下去、改配置还是回滚，先读新 Pod 的事件和日志再定。

答案：第 1 项。

在这组条件下，新副本没让可用数增加，控制器不会靠删掉健康的旧副本来推进切换。同时读新旧 ReplicaSet 的数量、可用数和端点条件就能看出来。

选自动回滚的人最多，可 ProgressDeadlineExceeded 只报告进展，不执行回滚。maxUnavailable 允许的范围不同，主动缩旧的空间也会不同。探针失败也不会让 Deployment 把所有 Pod 重启一遍，容器怎么动要看探针类型和失败事件。这里业务一直成功，前提是旧副本和转发路径都还健康。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。首行的 1 of 2 updated replicas are available 是一句通用等待提示的示意，不是本步坏探针状态的投影。按本步检查不存在文件的条件，新副本根本就绪不了，这行里的 1 不能算成已经可用的新副本。

</details>

<a id="步骤-5按证据回滚并验证业务"></a>

## 步骤 5：看准目标修订，再回滚并验证

先用 history 看清当前修订和要恢复的模板，再读 undo 之后的状态和业务请求。下面列的修订表和正文是独立的教学样例，要和实际历史、监听内容分开看。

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

undo 会把选中的历史模板当成一个新修订来处理，修订号接着往上涨，也可能复用跟那个模板一致的旧 ReplicaSet。原来的历史不会被抹掉。可以用 --to-revision 明确指定目标，执行前先读一遍历史。

rollout 完成以后，还要重新读副本、端点，再发业务请求。revisionHistoryLimit 默认 10，Deployment 完成以后按规则清理历史。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。「修订 3 回到模板 1」是独立的修订示意，不能直接套到前面 RELEASE=v2 加改探针的那串操作上。按那串操作，默认 undo 针对的是实际的上一个修订，最终编号以对象历史为准。当前 manifest 也没有建返回 atlas-web 的 index.html，展示的正文是独立的业务样例，这些命令原样跑不一定得到它。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="滚动更新的算术与时序"></a>

### 可用下限怎么约束扩新和缩旧

RollingUpdate 的 maxSurge 和 maxUnavailable 默认都是 25%。换算百分比时，surge 向上取整，unavailable 向下取整，replicas=2 时分别是 1 和 0。这给控制器的更新动作划了容量范围，应用、节点和请求路径可不可用，还得另外验证。

控制器反复比较新旧 ReplicaSet，扩新、等就绪和 minReadySeconds，再缩旧。minReadySeconds 默认 0。终止中的 Pod 不算可用，却可能还没释放资源，所以 Pod 总数可能暂时超过 replicas+maxSurge，一直到宽限期结束。

模板哈希用来认模板，deployment.kubernetes.io/revision 记修订。revisionHistoryLimit 默认 10，留下的 ReplicaSet 可以拿来回滚，清理在更新达到 complete 以后进行。

progressDeadlineSeconds 默认 600 秒，进展超过期限后可以报 ProgressDeadlineExceeded，暂停期间不计这段进展期限。连续触发好几次更新时的滚动叠加（rollover）会把旧的和中间的 ReplicaSet 一起处理，扩缩时也可能按比例分配（proportional scaling）。读 total、available、updated 和 revision 时，各自的含义和时间要分开。

<a id="停滞判断回滚决策与验证"></a>

### 什么时候接着等，什么时候准备回滚

先看新 ReplicaSet 的 Pod。Running 但 0/1 Ready，查就绪探针、初始化和依赖。CrashLoopBackOff，查退出和退避。Pending 就先看绑没绑定，再分调度和启动两段，拉镜像的问题也要读具体的容器状态和事件。

maxUnavailable=0 会让控制器留着可用的旧副本，但旧副本自己也可能出故障，服务正不正常还是要发请求。maxUnavailable 大于 0 时，允许的更新动作可能已经把可用容量降下来了。进展超期本身不会自动回滚。

rollout undo 可以用 --to-revision 指定历史模板，结果按新修订处理。回滚以后要重新看 rollout status、新旧 ReplicaSet 的数量、端点条件和真实请求，光看命令受理成功不够。

删新 Pod，ReplicaSet 会再建一个。直接 scale 旧 ReplicaSet，也可能被 Deployment 调回去。pause 只是暂停更新过程，修不好已经出错的容器，也冻结不了所有下级调谐。连着切好几个修订之前，先把故障和目标弄清楚。金丝雀或蓝绿的流量比例要靠额外的路由能力，Deployment 本身不提供按比例导流。

<a id="真实反例服务仍回包但发布停滞k8s-rollout-stall"></a>

### 一份独立实测：服务照常回包，发布却停住了

公开实验《请求成功了，最新发布完成了吗》（k8s-rollout-stall）采于 2026-12-15，环境是单节点 Kubernetes v1.34.10、containerd 1.7.29、BusyBox 1.36.1。它用 1 个期望副本、maxSurge=1、maxUnavailable=0，显式设了 progressDeadlineSeconds=30 秒。课堂步骤用的是 2 副本、默认 600 秒和 rollout undo，两个样本的条件和恢复方式要分开读。

实测基线 generation=observedGeneration=1，Available=True，Progressing=True，reason=NewReplicaSetAvailable。原 ReplicaSet 有 1 个 Ready Pod，Service 有 1 个 Ready 端点，请求返回 atlas-rollout-ok。

用 JSON Patch 把探针从 /work/ready 改成 /work/not-ready 以后，generation=observedGeneration=2，surge 让 replicas=2，updated=1、ready=1、available=1。候选 Pod 是 Running 但 ready=false，原 ReplicaSet 还保持 1 个 Ready 副本。

Progressing 先是 True、reason=ReplicaSetUpdated，大约 30 秒后变成 False、reason=ProgressDeadlineExceeded，Available 还是 True。唯一的 Ready 端点属于原副本，请求一直 rc=0，正文是 atlas-rollout-ok。业务响应和发布进度，在这里回答的是两个不同的问题。

改回 /work/ready 以后，generation=observedGeneration=3，原 ReplicaSet 被复用，出故障的 ReplicaSet 缩到 0，Progressing 恢复成 True。这是一次探针引用的对照，实际的 JSON 投影省掉了随机名字、UID 和地址，保留了 ownerReferences 的相等映射。没有单独采 HTTP 状态码，也没验证换镜像、跨节点或生产环境。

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

rollout status 一直在等，新 ReplicaSet 的 Pod 是 Running、0/1 Ready，旧 ReplicaSet 还是满副本。下一步先查什么？

1. 立即 rollout undo，回到上一修订
2. 增大 maxSurge，让发布更快
3. 查新 Pod 就绪探针失败事件和容器日志
4. 删除旧 ReplicaSet 的 Pod，强制切换

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

先读失败事件和日志，分清是初始化、配置还是依赖的问题，再决定等还是回滚。状态是 Running、却还没就绪，缺的正是这部分证据。

想马上 undo 的，是还没弄清原因就先处置了。确认新版本有问题以后，undo 才是一个选项，根因要是在依赖上，回滚也不一定管用。加大 surge 只是能多建几个，失败条件一样，修不好。删掉健康的旧 Pod 会损失眼下的容量，ReplicaSet 还可能再补回来。

</details>

## 独立复现与预检

只在可丢弃的测试集群里建独占 Namespace atlas-rollout 及其中的 Deployment、Service 和 Pod，kubectl 要有对应权限，节点缓存了 busybox:1.36.1 或等价镜像。碰到这几种情况就先停下：已有同名对象不归本课，镜像拉不到，准入拒绝，或者正常基线、恢复阶段 90 秒内 rollout 还没完成。弄清归属以后再清理。故障对照里的 20 秒超时是预期中的观察，不等于默认 600 秒的进展期限已经到了。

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

预期与验证：预期基线和 RELEASE=v2 的更新能完成，改坏探针以后新副本就绪不了，20 秒的等待可能超时。旧副本保持健康时，控制器不会主动把可用数缩到 2 以下，但实际的副本和端点条件还是要分别读。undo 以后要重新验证完成状态和请求。manifest 没有写 atlas-web 正文，示意正文不是必然结果，独立的修订表也不是这串操作的实际历史。


## 清理

看清 atlas-rollout 里只有本课的对象以后，执行 kubectl delete namespace atlas-rollout --wait=true，再执行 kubectl get namespace atlas-rollout --ignore-not-found，应当没有输出。别的工作负载一概不动。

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
- [删掉一个 Pod，怎么又冒出来一个？](controllers.md)
- [删掉一个 ready 文件，哪些状态会跟着变](probes.md)
- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [CPU 早就超了目标，HPA 怎么一动不动？](hpa-pdb.md)

上一篇：[PVC 一直 Pending，卡在存储的哪一段](pvc-csi.md) · 下一篇：[Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
