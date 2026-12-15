# Pod 创建之旅

以 atlas-web Deployment 为例，跟踪一次 API 写入如何经 etcd 提交、Deployment 与 ReplicaSet 控制器调谐、调度器绑定，最终由 kubelet 在节点上启动进程。

从 API 对象到请求成功 · 第 1 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/pod-journey) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：API Server
- 1：etcd
- 2：Deployment 控制器
- 3：ReplicaSet 控制器
- 4：调度器
- 5：kubelet

## 本课问题

一次 Deployment 提交后，谁把它变成节点上运行的进程？

## 步骤 1：提交 Deployment 并立即读回

apply 返回成功只说明 API 写入完成。立即读回对象，可以看到控制器还没有动作时的原始状态。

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
<summary>展开观察、解释与预测答案</summary>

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

写入路径是 kubectl → API Server（认证、授权、准入、校验）→ etcd 提交。Deployment 控制器观察到新对象后创建 ReplicaSet，ReplicaSet 控制器再创建 Pod；这些是各自独立的异步调谐，apply 返回时它们可能已经发生，也可能还没发生。输出中的哈希与 Pod 名为教学推演样例，实际值由控制器生成。

</details>

## 步骤 2：核对归属关系与期望副本

控制器靠 ownerReferences 与 selector 认领对象。确认归属，才能解释后续谁负责补位、谁负责滚动。

### 操作

```bash
kubectl -n atlas-journey get replicaset -o custom-columns='NAME:.metadata.name,DESIRED:.spec.replicas,OWNER:.metadata.ownerReferences[0].kind'
kubectl -n atlas-journey get pods -o custom-columns='NAME:.metadata.name,OWNER:.metadata.ownerReferences[0].kind,NODE:.spec.nodeName'
kubectl -n atlas-journey get deployment atlas-web -o jsonpath='{.metadata.generation} {.status.observedGeneration}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
NAME                    DESIRED   OWNER
atlas-web-6f7d9c8b5f    2         Deployment
NAME                          OWNER        NODE
atlas-web-6f7d9c8b5f-k2x9p    ReplicaSet   node-1
atlas-web-6f7d9c8b5f-t7m4q    ReplicaSet   node-1
1 1
```

ReplicaSet 的 ownerReferences 指向 Deployment，Pod 的 ownerReferences 指向 ReplicaSet，形成三级归属链。generation 是 spec 的代次，observedGeneration 是控制器已处理的代次；两者相等说明最新期望已被观察。删除 Pod 时 ReplicaSet 控制器会补位，删除 ReplicaSet 时 Deployment 控制器会重建，这正是归属链的作用。

</details>

## 步骤 3：跟踪调度绑定事件

Pending 到 Running 之间隔着一次绑定。事件与 spec.nodeName 能证明绑定发生的时间点。

### 先预测

kubectl apply 返回 deployment.apps/atlas-web created 的那一刻，下列哪项一定已经发生？

1. 两个 Pod 都已绑定节点并开始被 kubelet 调谐
2. Deployment 对象已持久化到 etcd
3. 容器镜像已在目标节点上拉取完成
4. EndpointSlice 已包含这两个 Pod 的端点

### 操作

```bash
kubectl -n atlas-journey get events --sort-by=.lastTimestamp
kubectl -n atlas-journey get pod atlas-web-6f7d9c8b5f-t7m4q -o jsonpath='{.spec.nodeName} {.status.conditions[?(@.type=="PodScheduled")].status}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
LAST SEEN   TYPE     REASON              OBJECT
...         Normal   ScalingReplicaSet   deployment/atlas-web
...         Normal   SuccessfulCreate    replicaset/atlas-web-6f7d9c8b5f
...         Normal   Scheduled           pod/atlas-web-6f7d9c8b5f-t7m4q
...         Normal   Pulled/Created/Started  pod/atlas-web-6f7d9c8b5f-t7m4q

node-1 True
```

调度器 WATCH 未绑定的 Pod，经过滤与打分选定节点后，通过绑定把 spec.nodeName 写回 API Server；此后该 Pod 才被目标节点的 kubelet 认领。Scheduled 事件来自调度器，Pulled、Created、Started 来自 kubelet，事件来源不同正好划分了责任边界。输出为教学推演样例。

答案：第 2 项。

apply 成功的语义是 API 写入完成：请求通过认证、授权、准入与校验，对象在 etcd 提交。绑定、镜像拉取、端点计算分别由调度器、kubelet、EndpointSlice 控制器异步完成，都可能尚未发生；Pending 且未绑定的 Pod 就是反例。其他选项何时再考虑：A、C、D 在等待收敛后都会成立，适合作为后续验收检查点（kubectl wait、describe、get endpointslices），但不能当作 apply 返回那一刻的保证；若等待后仍不成立，再分别沿调度、镜像、控制器三条链路排查。

</details>

## 步骤 4：观察节点侧接管与状态回报

绑定之后，Pod 的状态由 kubelet 维护。读回容器状态与条件，确认进程真的在节点上运行。

### 操作

```bash
kubectl -n atlas-journey describe pod atlas-web-6f7d9c8b5f-t7m4q
kubectl -n atlas-journey get pods -o wide
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Conditions: PodScheduled=True, Initialized=True, Ready=True, ContainersReady=True
Containers: app, State Running, Ready True, Restart Count 0
Events: Scheduled → Pulled → Created → Started
NAME                          READY   STATUS    IP           NODE
atlas-web-6f7d9c8b5f-k2x9p    1/1     Running   192.0.2.21  node-1
atlas-web-6f7d9c8b5f-t7m4q    1/1     Running   192.0.2.22  node-1
```

kubelet WATCH 到 spec.nodeName 等于本节点的 Pod 后，SyncPod 计算期望与当前容器状态差异，经 CRI 创建 sandbox 与容器，再把容器状态、Pod IP 与条件写回 API Server。状态回报是 kubelet → API Server 的上行写入，与调度器的绑定写入方向相反。本例未配置就绪探针，Ready 只反映容器运行；探针如何改变 Ready 见 probes 课。输出为教学推演样例。

</details>

## 步骤 5：删除一个 Pod，看控制器补位

控制循环的本质是持续调谐期望与实际。删除一个 Pod 制造偏差，观察谁在多久内补位。

### 操作

```bash
kubectl -n atlas-journey delete pod atlas-web-6f7d9c8b5f-k2x9p
kubectl -n atlas-journey get pods -o custom-columns='NAME:.metadata.name,UID:.metadata.uid,STATUS:.status.phase'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
pod "atlas-web-6f7d9c8b5f-k2x9p" deleted
NAME                          UID                                   STATUS
atlas-web-6f7d9c8b5f-t7m4q    3f6b8c1e-...（原 UID）                Running
atlas-web-6f7d9c8b5f-w9z2r    8a2d4f7b-...（新 UID）                ContainerCreating
```

ReplicaSet 控制器发现实际副本少于期望，创建一个新 Pod；新 Pod 名字后缀与 UID 都不同，不是原 Pod 复活。这与配套调度实验的重建对照一致：调度条件变化通过删除重建生效，各阶段是不同 UID。直接创建的裸 Pod 没有控制器归属，删除后不会补位；配套现场实验使用的正是这种独立 Pod，而本课 Deployment 链路为教学推演，可在 lab 中复现。

</details>

## 原理深读

### syncDeployment：一个 key 触发的完整调谐

Deployment 控制器的调谐入口是 syncDeployment（v1.34.0 pkg/controller/deployment/deployment\_controller.go 第 590 行）。

informer 把 Deployment 变化转成 namespace/name 形式的 key 放入工作队列，syncDeployment 先用 cache.SplitMetaNamespaceKey 拆 key，再从 informer 本地缓存取对象；对象不存在时走删除清理分支。

随后它按策略分派：暂停（paused）只同步状态，回滚（rollbackTo）处理修订，滚动更新（RollingUpdate）比较新旧 ReplicaSet 的副本数并按 maxSurge/maxUnavailable 逐步缩放，重建（Recreate）先缩到零再扩。

源码问题：为什么 syncDeployment 从 informer 缓存而不是直接向 API Server GET 对象？答案是缓存由 LIST/WATCH 维护，调谐读缓存避免打爆 API Server，写入仍走 API Server；缓存可能略旧，控制器用 generation/observedGeneration 与 expectations 机制容忍这种滞后。

期望副本、已更新副本、可用副本分别对应 spec.replicas、status.updatedReplicas、status.availableReplicas，可用以就绪探针通过为前提，这连接了 rollout 与 probes 两课。

### 从 API 对象到节点进程：时序、权限与静态 Pod 例外

完整时序是：kubectl 提交 → API Server 认证（身份）、授权（RBAC 等）、准入（变更与校验）、etcd 提交 → Deployment 控制器创建 ReplicaSet → ReplicaSet 控制器创建 Pod → 调度器过滤打分后经绑定写回 spec.nodeName → 目标节点 kubelet 调谐并经 CRI 启动 sandbox 与容器 → kubelet 回报状态。

每一跳使用各自的服务账号与 RBAC 权限：控制器有权创建下级对象，调度器有权写 pods/binding，kubelet 有权更新本节点 Pod 状态；普通用户通常没有直接写 nodeName 的权限，这防止绕过调度。

两个重要边界：其一，kubelet 只处理绑定到本节点的 Pod，未绑定 Pod 停在 Pending 不是 kubelet 故障；其二，静态 Pod 是例外，kubelet 从本地 manifest 目录直接读取并启动，再向 API Server 创建只读的 mirror Pod 投影，静态 Pod 不能经 API 删除或更新，删除 mirror Pod 会被 kubelet 重建。

配套现场实验的 Pod 全部由 API 直接创建，不是静态 Pod；区分两者能避免『API 里删不掉节点上的进程』这类误判。反例：直接创建的裸 Pod 删除后无人补位；给 Pod 手写 nodeName 会跳过调度器，资源与污点检查都不再执行。

## 迁移练习

用 kubectl create 直接创建一个没有 ownerReferences 的裸 Pod，随后 kubectl delete 删除它。会发生什么？

1. Deployment 控制器检测到副本缺失并重建
2. ReplicaSet 控制器按 selector 匹配并重建
3. kubelet 依据本地缓存重新拉起容器
4. 没有任何控制器重建它，Pod 消失

<details>
<summary>展开迁移题答案</summary>

答案：第 4 项。

控制器通过 ownerReferences 与自身 selector 认领对象；裸 Pod 不属于任何 ReplicaSet，删除后期望状态里没有它，不会补位。kubelet 只调谐 API 中仍存在的 Pod，不会凭缓存复活已删除对象。其他选项何时再考虑：A、B 在 Pod 带 ownerReferences（由 Deployment/ReplicaSet 创建）时成立，删除会触发补位，区分证据是 metadata.ownerReferences 是否存在；C 在容器退出而 Pod 对象仍在时成立，那是 restartPolicy 的重启而不是对象重建。这正是配套现场实验使用独立 Pod 的原因：单变量对照不受控制器补位干扰。

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，允许创建临时 Namespace atlas-journey 及其中 Deployment/Pod；节点可获取 busybox:1.36.1 或已缓存等价镜像。停止条件：Namespace 已存在且非本课所有、准入拒绝、镜像不可用或 90 秒内 Pod 未 Ready 时停止并清理。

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

预期与验证：Deployment 创建后出现一个 ReplicaSet 与两个 Pod；事件按 ScalingReplicaSet → SuccessfulCreate → Scheduled → Started 顺序出现；删除一个 Pod 后 ReplicaSet 补位一个新名字、新 UID 的 Pod，副本数回到 2。

## 清理

kubectl delete namespace atlas-journey --wait=true，再 kubectl get namespace atlas-journey --ignore-not-found 确认为空。只删除本课 Namespace；身份不符或存在额外对象时停止并报告。

## 关联实测

- [没有节点能匹配的 Pod 如何恢复](observation-k8s-pending-selector.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。 调度字段使用重建对照，各阶段为不同 Pod UID；不是对已绑定 Pod 原地迁移。

## 来源

教学推演：本课 Deployment→ReplicaSet→Pod→绑定→kubelet 链路为教学推演，命令输出（哈希、Pod 名、IP、UID、事件时序）为模拟样例，未在真实集群执行；机制与字段依据所引官方文档与 v1.34.0 源码。配套现场实验（2026-12-15，Kubernetes v1.34.10）使用 API 直接创建的独立 Pod，未创建 Deployment，其调度重建对照见 scheduler 课；两者边界已在步骤 5 说明。

- [Kubernetes 文档：Deployment](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/>)
- [Kubernetes 文档：ReplicaSet](<https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/>)
- [Kubernetes 文档：Kubernetes 组件](<https://kubernetes.io/docs/concepts/overview/components/>)
- [Kubernetes 文档：静态 Pod](<https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/>)
- [v1.34.0 源码：Deployment 控制器 syncDeployment](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/deployment/deployment_controller.go#L590>)

## 关联课程与演练

- [controllers](controllers.md)
- [scheduler](scheduler.md)
- [kubelet-sync](kubelet-sync.md)
- [service-path](service-path.md)
- [pending-fit](pending-fit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
