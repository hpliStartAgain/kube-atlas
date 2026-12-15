<a id="pod-创建之旅"></a>

# apply 成功后，Pod 还在等谁？

提交 atlas-web Deployment 后，沿着副本、归属、绑定和容器状态往下查：同一次变更，怎样从 API 对象走到节点上的进程。

## 本课问题

终端已经显示 created，两个 Pod 却还没 Ready。这时该看哪个对象，由谁继续处理？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pod-journey) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1提交-deployment-并立即读回"></a>

## 步骤 1：提交后先看副本和 Pod 状态

把 apply 的返回和紧接着的查询放在一起看，分清 API 已接收变更、控制器已建对象和容器已运行这几件事。

### 操作

```bash
kubectl create namespace atlas-journey
kubectl -n atlas-journey apply -f - <<'EOF'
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
        command: ["/bin/sh","-ec","printf '%s\n' atlas-web > /work/index.html; exec httpd -f -p 8080 -h /work"]
        ports: [{containerPort: 8080}]
        volumeMounts: [{name: work, mountPath: /work}]
      volumes: [{name: work, emptyDir: {sizeLimit: 1Mi}}]
EOF
kubectl -n atlas-journey get deployment,replicaset,pods
```

<details>
<summary>看输出与解释</summary>

```text
deployment.apps/atlas-web created
NAME                        READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/atlas-web   0/2     2            0           1s
NAME                                   DESIRED   CURRENT   READY
replicaset.apps/atlas-web-6f7d9c8b5f   2         2         0
NAME                                       READY   STATUS              POD IP
pod/atlas-web-6f7d9c8b5f-k2x9p             0/1     ContainerCreating   <none>
pod/atlas-web-6f7d9c8b5f-t7m4q             0/1     Pending             <none>
```

先看 READY 的 0/2，再看下面已经出现的 ReplicaSet 和两个 Pod。样例里控制器已经开始工作，一个 Pod 在 ContainerCreating，另一个仍是 Pending。立即查询也可能赶上更早或更晚的阶段，不能预先认定控制器尚未动作。

请求先从 kubectl 到 API Server，通过认证、授权、准入与校验后提交到 etcd。随后 Deployment 控制器创建 ReplicaSet，ReplicaSet 控制器创建 Pod。各自的调谐异步进行，apply 返回时进度没有固定保证。这里的哈希、Pod 名和状态组合是教学推演，实际名称由控制器生成。

</details>

<a id="步骤-2核对归属关系与期望副本"></a>

## 步骤 2：沿 ownerReferences 找到负责补位的控制器

先认清 Pod 属于哪个 ReplicaSet、ReplicaSet 属于哪个 Deployment，再判断删除或更新对象后谁会继续处理。

### 操作

```bash
kubectl -n atlas-journey get replicaset -o custom-columns='NAME:.metadata.name,DESIRED:.spec.replicas,OWNER:.metadata.ownerReferences[0].kind'
kubectl -n atlas-journey get pods -o custom-columns='NAME:.metadata.name,OWNER:.metadata.ownerReferences[0].kind,NODE:.spec.nodeName'
kubectl -n atlas-journey get deployment atlas-web -o jsonpath='{.metadata.generation} {.status.observedGeneration}'
```

<details>
<summary>看输出与解释</summary>

```text
NAME                    DESIRED   OWNER
atlas-web-6f7d9c8b5f    2         Deployment
NAME                          OWNER        NODE
atlas-web-6f7d9c8b5f-k2x9p    ReplicaSet   node-1
atlas-web-6f7d9c8b5f-t7m4q    ReplicaSet   node-1
1 1
```

两张表的 OWNER 分别是 Deployment 和 ReplicaSet，归属从 Deployment 连到 ReplicaSet，再连到 Pod。控制器结合 ownerReferences 和 selector 判断对象是否由自己管理。

末行的 1 1 是 generation 与 observedGeneration：前者记录 spec 的代次，后者记录控制器已观察处理的代次。相等说明最新期望已被观察，不等于两个 Pod 都已可用。受控 Pod 被删除后，ReplicaSet 会补足副本。ReplicaSet 被删除后，Deployment 会重新建立所需的下级对象。

</details>

<a id="步骤-3跟踪调度绑定事件"></a>

## 步骤 3：找到 Pod 被分配节点的那一步

把 Scheduled 事件与 spec.nodeName 放在一起，确认 Pod 有没有交给具体节点。Pending 本身还不能回答这个问题。

### 先预测

只看到 apply 返回 deployment.apps/atlas-web created，还没有查询其他对象。此时能确定哪一项？

1. 两个 Pod 都已绑定节点，kubelet 已开始调谐
2. Deployment 对象已提交并持久化到 etcd
3. 目标节点已拉取完容器镜像
4. EndpointSlice 已列出这两个 Pod 的端点

### 操作

```bash
kubectl -n atlas-journey get events --sort-by=.lastTimestamp
kubectl -n atlas-journey get pod atlas-web-6f7d9c8b5f-t7m4q -o jsonpath='{.spec.nodeName} {.status.conditions[?(@.type=="PodScheduled")].status}'
```

<details>
<summary>看输出与解释</summary>

```text
LAST SEEN   TYPE     REASON              OBJECT
...         Normal   ScalingReplicaSet   deployment/atlas-web
...         Normal   SuccessfulCreate    replicaset/atlas-web-6f7d9c8b5f
...         Normal   Scheduled           pod/atlas-web-6f7d9c8b5f-t7m4q
...         Normal   Pulled/Created/Started  pod/atlas-web-6f7d9c8b5f-t7m4q

node-1 True
```

末行的 node-1 True 表示 spec.nodeName 已有值，PodScheduled 条件也为 True。事件里的 Scheduled 由调度器发出，Pulled、Created、Started 则来自 kubelet，可以据此接着查对应组件。

调度器 WATCH 尚未绑定的 Pod，过滤和打分后，通过绑定请求把节点名写回 API Server。目标节点的 kubelet 随后处理这个 Pod。事件顺序与读数均为教学推演样例。

答案：第 2 项。

这次 apply 已完成 API 写入，Deployment 对象已通过认证、授权、准入与校验并在 etcd 提交。调度绑定、镜像拉取和端点计算由不同组件异步处理，单看 created 无法判断它们的进度。

后续可分别用 kubectl wait、describe 和 get endpointslices 验证这些状态。绑定或拉取长期未完成时，再查调度或镜像事件。端点还需要对应 Service 的选择等条件，本课的 Deployment 命令本身没有创建 Service，等待也不会凭空生成端点。

</details>

<a id="步骤-4观察节点侧接管与状态回报"></a>

## 步骤 4：读容器状态，确认 kubelet 已接管

节点名只说明绑定已经发生。继续看容器的 State、Ready 和事件，才能判断节点把工作做到哪一步。

### 操作

```bash
kubectl -n atlas-journey describe pod atlas-web-6f7d9c8b5f-t7m4q
kubectl -n atlas-journey get pods -o wide
```

<details>
<summary>看输出与解释</summary>

```text
Conditions: PodScheduled=True, Initialized=True, Ready=True, ContainersReady=True
Containers: app, State Running, Ready True, Restart Count 0
Events: Scheduled → Pulled → Created → Started
NAME                          READY   STATUS    IP           NODE
atlas-web-6f7d9c8b5f-k2x9p    1/1     Running   192.0.2.21  node-1
atlas-web-6f7d9c8b5f-t7m4q    1/1     Running   192.0.2.22  node-1
```

这里两个 Pod 都是 1/1 Running，容器 State 为 Running，Restart Count 为 0。条件与事件补上了从绑定到启动的过程。样例没有配置就绪探针，Ready 反映当前容器的就绪判定，还不能证明业务请求成功。探针怎样改变 Ready，见《一个 ready 文件，三处状态》（probes）。

kubelet 观察到 spec.nodeName 指向本节点的 Pod 后，通过 SyncPod 比较期望与当前状态，经 CRI 创建 sandbox 和容器，再把容器状态、Pod IP 与条件写回 API Server。绑定和状态回报都是向 API Server 写入，执行者与所写字段不同。这里的输出为教学推演。

</details>

<a id="步骤-5删除一个-pod看控制器补位"></a>

## 步骤 5：比较删除前后的 Pod UID

删掉受控 Pod 后，观察新对象的名字和 UID，就能分清控制器补位与原容器重启。执行前先核对要删除的 Pod 名。

### 操作

```bash
kubectl -n atlas-journey delete pod atlas-web-6f7d9c8b5f-k2x9p
kubectl -n atlas-journey get pods -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,STATUS:.status.phase'
```

<details>
<summary>看输出与解释</summary>

```text
pod "atlas-web-6f7d9c8b5f-k2x9p" deleted
NAME                          UID                                   STATUS
atlas-web-6f7d9c8b5f-t7m4q    3f6b8c1e-...（原 UID）                Running
atlas-web-6f7d9c8b5f-w9z2r    8a2d4f7b-...（新 UID）                ContainerCreating
```

未删除的 Pod 保留原 UID，新出现的 Pod 换了名字后缀，也换了 UID。ReplicaSet 发现活跃副本少于期望后新建对象，原 Pod 并没有复活。配套调度实验同样通过删除重建改变条件，各阶段也有不同 UID。

本课用 Deployment 说明归属与补位，输出为教学推演，可用下面的实验复现。配套现场实验使用 API 直接创建的独立 Pod，没有控制器负责补位。直接创建且未被控制器认领的裸 Pod，删除后就会消失。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="syncdeployment一个-key-触发的完整调谐"></a>

### syncDeployment 为什么读缓存，还能继续调谐？

从 READY 的变化往实现里看，Deployment 控制器的入口是 syncDeployment（v1.34.0 pkg/controller/deployment/deployment\_controller.go 第 590 行）。informer 把对象变化转成 namespace/name 形式的 key，放入工作队列。syncDeployment 用 cache.SplitMetaNamespaceKey 拆开 key，从 informer 本地缓存取对象。对象已不存在时，进入删除清理分支。

接下来按策略处理。暂停（paused）时同步状态，回滚（rollbackTo）时处理修订。RollingUpdate 比较新旧 ReplicaSet 的副本数，按 maxSurge/maxUnavailable 逐步缩放。Recreate 先把旧副本缩到零，再扩起新副本。

为什么不在每轮调谐时直接 GET API Server？LIST/WATCH 已在维护本地缓存，反复 GET 会增加 API Server 压力。控制器读缓存、经 API Server 写入，用 generation/observedGeneration 跟踪代次，并通过 expectations 等机制处理下级对象事件尚未回到缓存的情况。缓存可能稍旧，不能把一次读取看成所有对象同时刻的全貌。

观察更新进度时，分开读 spec.replicas、status.updatedReplicas 和 status.availableReplicas：它们分别是期望、已更新和可用副本。可用还要求 Pod 就绪并满足相应时间条件。有就绪探针时，探针结果会影响判定，具体见《发布进度和业务响应，分别看》（rollout）与《一个 ready 文件，三处状态》（probes）。

<a id="从-api-对象到节点进程时序权限与静态-pod-例外"></a>

### 从 API 到进程，各组件分别写了什么

一次提交经过这些动作：kubectl 提交 Deployment，API Server 认证身份、授权动作、执行变更与校验准入，再提交到 etcd。Deployment 控制器创建 ReplicaSet，ReplicaSet 控制器创建 Pod。调度器选节点，经绑定写入 spec.nodeName。目标节点的 kubelet 经 CRI 启动 sandbox 与容器，并回报状态。

各组件使用自己的身份和权限。控制器有权创建对应的下级对象，调度器有权调用 pods/binding，kubelet 有权更新本节点 Pod 的状态。检查是否允许直接指定 nodeName，还要看对象创建权限与集群的准入策略，不能只由普通用户或管理员的称呼推断。

未绑定 Pod 不会交给某个目标节点的 kubelet，停在这里要先查调度。静态 Pod 则来自节点本地 manifest 目录，kubelet 直接启动，再在 API Server 创建只读的 mirror Pod 投影。通过 API 删除或修改投影不能移除节点上的静态 Pod，删除 mirror Pod 后 kubelet 还会重建投影。

配套现场实验的 Pod 由 API 直接创建，不是静态 Pod。另两个对照也要分清：未受控的裸 Pod 删除后无人补位；手写 nodeName 会跳过调度器的资源过滤和污点筛选，但节点侧仍有自己的准入、资源和污点处理，不能据此认为所有检查都消失。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- API Server
- etcd
- Deployment 控制器
- ReplicaSet 控制器
- 调度器
- kubelet

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

用 kubectl create 建了一个没有 ownerReferences、也未被控制器认领的裸 Pod。随后用 kubectl delete 删除它，会怎样？

1. Deployment 控制器会发现缺少副本并重建
2. ReplicaSet 控制器会按 selector 找到并重建
3. kubelet 会按本地缓存重新启动这个 Pod
4. 没有控制器负责重建，Pod 被删除后消失

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

这个 Pod 没有归属，也未被控制器认领。删除后没有对应控制器的期望需要补足，kubelet 也不会凭本地缓存复活已删除的 API 对象。

若 Pod 由 Deployment/ReplicaSet 管理，删除会触发补位，可查看 metadata.ownerReferences 确认归属。若只是容器退出而 Pod 对象仍在，则要看 restartPolicy，那是原 Pod 内的重启。配套现场实验选择独立 Pod，正是为了让删除重建的对照不被自动补位干扰。

</details>

## 独立复现与预检

在可丢弃测试集群执行，kubectl 需有创建临时 Namespace atlas-journey 及其中 Deployment/Pod 的权限。节点应能获取 busybox:1.36.1，或已有等价镜像缓存。先确认 Namespace 为本课独占创建。已有同名 Namespace 且不属于本课、准入拒绝、镜像不可用，或 90 秒内 Pod 未 Ready 时停止实验，确认对象归属后清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-journey
kubectl -n atlas-journey apply -f - <<'EOF'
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
        command: ["/bin/sh","-ec","printf '%s\n' atlas-web > /work/index.html; exec httpd -f -p 8080 -h /work"]
        ports: [{containerPort: 8080}]
        volumeMounts: [{name: work, mountPath: /work}]
      volumes: [{name: work, emptyDir: {sizeLimit: 1Mi}}]
EOF
kubectl -n atlas-journey get deployment,replicaset,pods -o wide
kubectl -n atlas-journey get events --sort-by=.lastTimestamp
kubectl -n atlas-journey wait --for=condition=Available deployment/atlas-web --timeout=90s
kubectl -n atlas-journey delete pod -l app=web --field-selector=status.phase=Running --wait=false ; kubectl -n atlas-journey get pods -o custom-columns='NAME:.metadata.name,UID:.metadata.uid'
kubectl -n atlas-journey get pods -o custom-columns='NAME:.metadata.name,OWNER:.metadata.ownerReferences[0].kind'
```

预期与验证：创建 Deployment 后，应出现一个 ReplicaSet 和两个 Pod，可沿 ScalingReplicaSet、SuccessfulCreate、Scheduled、Started 事件追踪处理过程。删除受控 Pod 后，应出现新名字、新 UID 的补位对象，副本数最终回到 2。下面的删除命令按标签选中全部 Running Pod，可能同时删除两个副本，需按实际选中数量读结果。事件到达与查询时机也会影响一次查询能看到的内容。


## 清理

先确认 atlas-journey 仍只包含本课对象。执行 kubectl delete namespace atlas-journey --wait=true，再执行 kubectl get namespace atlas-journey --ignore-not-found，确认没有输出。只删除本课 Namespace。身份不符或出现额外对象时停止并报告。

## 关联实测

- [Pending 时，先确认 Pod 绑定了吗](observation-k8s-pending-selector.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。调度对照通过重建完成，各阶段的 Pod UID 不同，没有对已绑定 Pod 进行原地迁移。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本课用教学推演展示 Deployment→ReplicaSet→Pod→绑定→kubelet 的过程。输出中的哈希、Pod 名、IP、UID 和事件时序为模拟样例，未在真实集群执行。机制与字段依据所列官方文档和 v1.34.0 源码。

配套现场实验于 2026-12-15 在 Kubernetes v1.34.10 上使用 API 直接创建的独立 Pod，未创建 Deployment。它的调度重建对照见《给 Pod 换一个选节点条件》（scheduler），不能用这组实测代替本课控制器补位的验证。步骤 5 说明了两种对象的差别。

内容修订：1。

- [Kubernetes 文档：Deployment](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/>)
- [Kubernetes 文档：ReplicaSet](<https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/>)
- [Kubernetes 文档：Kubernetes 组件](<https://kubernetes.io/docs/concepts/overview/components/>)
- [Kubernetes 文档：静态 Pod](<https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/>)
- [v1.34.0 源码：Deployment 控制器 syncDeployment](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/deployment/deployment_controller.go#L590>)

</details>

## 关联课程与演练

- [ReplicaSet 怎样处理副本变化](controllers.md)
- [给 Pod 换一个选节点条件](scheduler.md)
- [沿着 Pod UID 找到节点上的进程](kubelet-sync.md)
- [沿 Service 查一次连接失败](service-path.md)
- [内存还空着一大半，扩出来的副本却排不上](pending-fit.md)

上一篇：[容器换了，文件该到哪里找？](volume-mount.md) · 下一篇：[换个身份创建 Pod](api-admission.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
