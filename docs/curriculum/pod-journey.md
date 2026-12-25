<a id="pod-创建之旅"></a>

# apply 成功后，Pod 还在等谁？

提交一个两副本的 Deployment，顺着副本数、ownerReferences、绑定和容器状态往下查，看一次 apply 是怎么从 API 对象一路变成节点上的进程的。每一段都有自己负责的组件和字段。

## 本课问题

终端已经显示 created，两个 Pod 却还没 Ready。这时该看哪个对象，接下来轮到谁干活？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pod-journey) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1提交-deployment-并立即读回"></a>

## 步骤 1：提交以后，先看副本和 Pod 状态

把 apply 的返回和紧跟着的查询放在一起看，分清 API 收下了变更、控制器建出了对象、容器跑起来了，这是三件事。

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

先看 READY 的 0/2，再看下面已经冒出来的 ReplicaSet 和两个 Pod。样例里控制器已经动起来了，一个 Pod 在 ContainerCreating，另一个还是 Pending。马上去查，也可能赶上更早或更晚的阶段，别先入为主地认为控制器还没动。

请求先从 kubectl 到 API Server，过了认证、授权、准入和校验，再提交到 etcd。接着 Deployment 控制器建 ReplicaSet，ReplicaSet 控制器建 Pod。每一层的调谐都是异步的，apply 返回的时候进度到哪儿没有保证。

</details>

<details>
<summary>补充说明</summary>

哈希、Pod 名和状态组合是教学推演，实际名字由控制器生成。

</details>

<a id="步骤-2核对归属关系与期望副本"></a>

## 步骤 2：顺着 ownerReferences 找到负责补位的控制器

先认清 Pod 属于哪个 ReplicaSet、ReplicaSet 属于哪个 Deployment，再判断删了或改了对象以后谁会接着处理。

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

两张表的 OWNER 分别是 Deployment 和 ReplicaSet，归属是 Deployment 连到 ReplicaSet，再连到 Pod。控制器靠 ownerReferences 和 selector 判断一个对象归不归自己管。

最后一行的 1 1 是 generation 和 observedGeneration。前一个记的是 spec 的代次，后一个记的是控制器已经看过并处理的代次。两个相等，说明最新的期望已经被看到了，不代表两个 Pod 都已经可用。受控的 Pod 被删了，ReplicaSet 会补足副本。ReplicaSet 被删了，Deployment 会把需要的下级对象重新建出来。

</details>

<a id="步骤-3跟踪调度绑定事件"></a>

## 步骤 3：找到 Pod 被分到节点的那一步

把 Scheduled 事件和 spec.nodeName 放在一起，看 Pod 有没有交给具体的节点。光看 Pending 回答不了这个问题。

### 先预测

apply 只返回了 deployment.apps/atlas-web created，别的对象都还没查。这时候能确定的是哪一项？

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

最后一行的 node-1 True，说明 spec.nodeName 已经有值，PodScheduled 条件也是 True。事件里的 Scheduled 是调度器发的，Pulled、Created、Started 来自 kubelet，顺着这些来源就知道接着该查哪个组件。

调度器 WATCH 还没绑定的 Pod，过滤、打分以后，发一个绑定请求，把节点名写回 API Server。然后由目标节点上的 kubelet 接手这个 Pod。

答案：第 2 项。

这次 apply 完成的是 API 写入，Deployment 对象过了认证、授权、准入和校验，已经提交到 etcd。调度绑定、拉镜像和算端点由不同的组件异步去做，光看 created 判断不了它们走到哪了。

created 只是第一棒交了出去，整条链还远没走完。后面这些状态可以分别用 kubectl wait、describe 和 get endpointslices 去验。绑定或拉取迟迟不完成，再去查调度或镜像事件。端点还要有对应 Service 的选择等条件，本课的 Deployment 命令没有建 Service，等多久也不会凭空长出端点。

</details>

<details>
<summary>补充说明</summary>

事件顺序和读数都是教学推演样例。

</details>

<a id="步骤-4观察节点侧接管与状态回报"></a>

## 步骤 4：读容器状态，看 kubelet 接手了没有

有了节点名，只说明绑定已经发生。还得接着看容器的 State、Ready 和事件，才知道节点那边做到了哪一步。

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

两个 Pod 都是 1/1 Running，容器 State 是 Running，Restart Count 是 0。条件和事件补上了从绑定到启动的过程。样例没配就绪探针，Ready 只反映容器当前的就绪判定，证明不了业务请求能成功。探针怎么改变 Ready，见《一个 ready 文件，三处状态》（probes）。

kubelet 看到 spec.nodeName 指向本节点的 Pod，就通过 SyncPod 比较期望和当前状态，经 CRI 建 sandbox 和容器，再把容器状态、Pod IP 和条件写回 API Server。绑定和状态回报都是往 API Server 写，只是写的人和写的字段不一样。

</details>

<details>
<summary>补充说明</summary>

这里的输出为教学推演。

</details>

<a id="步骤-5删除一个-pod看控制器补位"></a>

## 步骤 5：删除前后，比一比 Pod UID

删掉一个受控 Pod，看新对象的名字和 UID，就能分清是控制器补了一个新的，还是原来的容器重启了。动手前先看准要删的 Pod 名。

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

没删的那个 Pod 还是原来的 UID，新冒出来的 Pod 换了名字后缀，UID 也换了。ReplicaSet 发现活跃副本少于期望，就新建了一个对象，原来的 Pod 并没有复活。配套的调度实验也是通过删除重建来改条件的，每个阶段的 UID 也都不同。

配套的现场实验用的是从 API 直接创建的独立 Pod，没有控制器负责补位。直接创建、又没被控制器认领的裸 Pod，删了就没了。

</details>

<details>
<summary>补充说明</summary>

本课用 Deployment 来讲归属和补位，输出为教学推演，可以用下面的实验复现。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="syncdeployment一个-key-触发的完整调谐"></a>

### syncDeployment 读的是缓存，凭什么还能接着调谐？

从 READY 的变化往实现里看，Deployment 控制器的入口是 syncDeployment（v1.34.0 pkg/controller/deployment/deployment\_controller.go 第 590 行）。informer 把对象变化转成 namespace/name 形式的 key，放进工作队列。syncDeployment 用 cache.SplitMetaNamespaceKey 拆开 key，从 informer 的本地缓存里取对象。对象已经不在了，就走删除清理的分支。

接下来按策略处理。暂停（paused）时只同步状态，回滚（rollbackTo）时处理修订。RollingUpdate 比较新旧 ReplicaSet 的副本数，按 maxSurge/maxUnavailable 一步步缩放。Recreate 先把旧副本缩到零，再把新副本扩起来。

为什么不每轮调谐都直接去 GET API Server？LIST/WATCH 已经在维护本地缓存了，反复 GET 只会给 API Server 加压。控制器读缓存、经 API Server 写，用 generation/observedGeneration 跟踪代次，再用 expectations 这类机制处理「下级对象的事件还没回到缓存」的情况。缓存可能稍微旧一点，一次读取不能当成所有对象在同一时刻的全貌。

看更新进度时，spec.replicas、status.updatedReplicas 和 status.availableReplicas 分开读，它们分别是期望、已更新和可用的副本数。可用还要求 Pod 就绪，并满足相应的时间条件。配了就绪探针的话，探针结果会影响判定，具体见《发布进度和业务响应，分别看》（rollout）和《一个 ready 文件，三处状态》（probes）。

<a id="从-api-对象到节点进程时序权限与静态-pod-例外"></a>

### 从 API 到进程，每个组件各写了什么

一次提交会经过这些动作。kubectl 提交 Deployment，API Server 认证身份、授权动作、执行变更和校验准入，再提交到 etcd。Deployment 控制器建 ReplicaSet，ReplicaSet 控制器建 Pod。调度器选节点，通过绑定写入 spec.nodeName。目标节点的 kubelet 经 CRI 启动 sandbox 和容器，再回报状态。

每个组件用自己的身份和权限。控制器能建对应的下级对象，调度器能调 pods/binding，kubelet 能更新本节点 Pod 的状态。能不能直接指定 nodeName，要看对象创建权限和集群的准入策略，光凭「普通用户」「管理员」这种叫法判断不了。

没绑定的 Pod 不会交给哪个节点的 kubelet，卡在这儿就先查调度。静态 Pod 不一样，它来自节点本地的 manifest 目录，由 kubelet 直接启动，再在 API Server 里建一个只读的 mirror Pod 投影。通过 API 删或改这个投影，去不掉节点上的静态 Pod。删了 mirror Pod，kubelet 还会把投影重建出来。

配套现场实验的 Pod 是从 API 直接创建的，不是静态 Pod。另外两个对照也要分清。没人管的裸 Pod 删了就没人补。手写 nodeName 会跳过调度器的资源过滤和污点筛选，但节点那边还有自己的准入、资源和污点处理，并不是所有检查都没了。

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

用 kubectl create 建了一个裸 Pod，没有 ownerReferences，也没被哪个控制器认领。接着用 kubectl delete 把它删了，会怎样？

1. Deployment 控制器会发现缺少副本并重建
2. ReplicaSet 控制器会按 selector 找到并重建
3. kubelet 会按本地缓存重新启动这个 Pod
4. 没有控制器负责重建，Pod 被删除后消失

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

这个 Pod 没有归属，也没被控制器认领。删了以后，没有哪个控制器的期望需要补足，kubelet 也不会凭本地缓存把一个已删除的 API 对象复活。

以为会被重建的，多半是习惯了 Deployment 管着的 Pod。那种 Pod 删了会触发补位，看 metadata.ownerReferences 就知道归谁。要是只是容器退出、Pod 对象还在，那就看 restartPolicy，属于原 Pod 里的重启。配套现场实验特意用独立 Pod，就是为了让删除重建的对照不被自动补位搅乱。

</details>

## 独立复现与预检

在可丢弃的测试集群里做，kubectl 要有权限建临时 Namespace atlas-journey 及其中的 Deployment 和 Pod。节点要能拉到 busybox:1.36.1，或者已经缓存了等价镜像。Namespace 必须由本课独占创建。碰到这几种情况就停止实验：已有同名 Namespace 又不归本课，准入拒绝，镜像拉不到，或者 90 秒内 Pod 还没 Ready。弄清对象归属以后再清理。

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

预期与验证：建好 Deployment 后，应当出现一个 ReplicaSet 和两个 Pod，可以顺着 ScalingReplicaSet、SuccessfulCreate、Scheduled、Started 这些事件追踪处理过程。删掉一个受控 Pod 后，会出现新名字、新 UID 的补位对象，副本数最后回到 2。下面的删除命令按标签选中所有 Running 的 Pod，可能把两个副本一起删掉，结果要按实际选中了几个来读。事件什么时候到、什么时候查，也会影响一次查询能看到什么。


## 清理

先看 atlas-journey 里是不是只有本课的对象。执行 kubectl delete namespace atlas-journey --wait=true，再执行 kubectl get namespace atlas-journey --ignore-not-found，应当没有输出。只删本课的 Namespace。身份对不上或者多出了别的对象，就停下来报告。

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

- [删掉一个 Pod，怎么又冒出来一个？](controllers.md)
- [Pod 一直 Pending，先看它绑没绑上节点](scheduler.md)
- [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)
- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [内存还空着一大半，扩出来的副本却排不上](pending-fit.md)

上一篇：[容器重启以后，/data 里的文件有时还在、有时没了](volume-mount.md) · 下一篇：[两次都是 Forbidden，拦下请求的是同一层吗？](api-admission.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
