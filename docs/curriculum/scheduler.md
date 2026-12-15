# 调度与绑定

用独立 Pod schedule-check 的重建对照，观察过滤失败时 Pod 停在 Pending 的确切状态，理解 requests、可分配资源、污点与亲和性如何参与决策，以及绑定为什么是一次独立写入。

从 API 对象到请求成功 · 第 5 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/scheduler) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：API Server
- 1：调度队列
- 2：过滤
- 3：打分
- 4：绑定
- 5：kubelet

## 本课问题

没有节点能匹配的 Pod 停在哪里，改什么才能让它运行？

## 步骤 1：健康样本基线

先确认无额外调度限制的 Pod 能正常绑定，作为后续单变量对照的基线。

### 操作

```bash
kubectl -n atlas-lab get pod schedule-check -o json
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
{
  "phase": "Running",
  "bound": true
}
```

schedule-check 是直接创建的独立 Pod，不属于任何控制器。Running 且已绑定说明调度链路正常。输出为公开实验的字段投影，完整 JSON 含 spec.nodeName 与 PodScheduled 条件。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-pending-selector 第 1 步；Kubernetes v1.34.10、containerd 1.7.29、单节点测试集群。真实 Namespace 与 UID 已省略。

</details>

## 步骤 2：重建并加入一个不存在的节点标签值

Pod 的调度字段不能原地修改，实验用相同规格重建并只增加一个 nodeSelector 条件，制造可归因的过滤失败。

### 先预测

给重建的 Pod 加上一个集群中不存在的节点标签值，先预测调度器会怎么做？

1. 调度器自动给某个节点补上该标签后完成绑定
2. Pod 被绑定，但容器启动失败进入 CrashLoopBackOff
3. 停在 Pending，Unschedulable，不绑定节点
4. 等待超时后强制绑定到负载最低的节点上

### 操作

```bash
kubectl -n atlas-lab delete pod schedule-check
kubectl -n atlas-lab apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: schedule-check
spec:
  restartPolicy: Never
  nodeSelector:
    atlas.example/zone: nonexistent
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 600"]
EOF
kubectl -n atlas-lab get pod schedule-check -o json
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
{
  "phase": "Pending",
  "bound": false,
  "condition": {
    "type": "PodScheduled",
    "status": "False",
    "reason": "Unschedulable",
    "message": "0/1 nodes are available: 1 node(s) didn't match Pod's node affinity/selector. no new claims to deallocate, preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling."
  }
}
```

过滤阶段没有任何节点满足 nodeSelector，Pod 停在 Pending，PodScheduled=False、reason=Unschedulable，spec.nodeName 为空。消息同时说明抢占也无帮助：标签不匹配不是资源竞争，驱逐低优先级 Pod 不会让标签出现。实验没有修改任何节点标签，新 Pod 与基线是不同 UID。

答案：第 3 项。

调度器只读节点信息做决策，不修改节点标签；过滤失败就不进入打分与绑定，Pod 保持 Pending、nodeName 为空，容器阶段根本没有开始。实测条件消息还写明抢占无帮助：标签不匹配不是资源竞争，驱逐低优先级 Pod 不会让标签出现。如何推翻其他选项：A 用实验前后 kubectl get nodes --show-labels 对比证伪，标签保持不变；若标签真的变了，说明有外部操作者或节点管理组件介入，那是另一条调查线。B 混淆调度失败与启动失败，区分证据是 spec.nodeName 是否为空——CrashLoopBackOff 发生在已绑定节点上；当 nodeName 已有值而容器反复退出时再考虑 B 的方向。D 不存在这样的兜底机制，FailedScheduling 事件会持续重试而不是超时强绑；若看到 Pod 未经调度器出现在节点上，应怀疑手写 nodeName 或静态 Pod。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-pending-selector 第 2 步；条件消息为实测原文，重建由实验脚本执行，各阶段为不同 Pod UID。

</details>

## 步骤 3：确认故障范围只限于该 Pod

值班时要先界定影响面。一个 Pod 调度失败不应影响已绑定的工作负载，用证据确认而不是假设。

### 操作

```bash
kubectl -n atlas-lab get pods -o wide
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
web-a   1/1   Running   192.0.2.11
web-b   1/1   Running   192.0.2.12
schedule-check   0/1   Pending   <none>
endpointslice: web-a(ready=true), web-b(ready=true)

atlas-web-b
```

schedule-check Pending 的同时，两个 web 后端仍 Ready，Service 请求返回正文。调度失败的影响范围是该 Pod 自身；已绑定 Pod 的 kubelet 调谐、端点与数据面都不依赖它。输出为实测投影，IP 为教学映射。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-pending-selector 第 3 步；端点计数、Ready 状态与请求正文为实测值。

</details>

## 步骤 4：去掉调度条件并重建，验证恢复

修复必须同时验证状态与业务：新 Pod 绑定运行，并且能真实访问 Service。

### 操作

```bash
kubectl -n atlas-lab delete pod schedule-check
kubectl -n atlas-lab apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: schedule-check
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 600"]
EOF
kubectl -n atlas-lab wait --for=condition=Ready pod/schedule-check --timeout=65s
kubectl -n atlas-lab exec schedule-check -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
{
  "phase": "Running",
  "bound": true,
  "rc": 0,
  "body": "atlas-web-a"
}
```

去掉 nodeSelector 后重建的 Pod 通过过滤与打分被绑定，进入 Running；从该 Pod 请求 Service 返回正确正文，证明调度恢复且 Pod 网络可用。新 Pod 的 UID 与故障阶段不同：这是重建，不是对已绑定 Pod 的原地迁移。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-pending-selector 第 4 步；Running、绑定与请求正文 atlas-web-a 为实测值。

</details>

## 步骤 5：读懂 FailedScheduling 事件与节点资源视图

条件消息给出结论，事件与节点视图给出可核对的依据：资源是否足够、污点是否容忍。

### 操作

```bash
kubectl -n atlas-lab describe pod schedule-check
kubectl describe node <node-name>
kubectl get node <node-name> -o jsonpath='{.status.allocatable}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Events: Warning  FailedScheduling  0/1 nodes are available: 1 node(s) didn't match Pod's node affinity/selector.
node: Taints <none>（教学样例）
allocatable: cpu 1900m, memory 3Gi（教学样例，以实际节点为准）
```

FailedScheduling 事件由调度器发出，消息按插件归因：Insufficient cpu/memory 对应资源过滤，didn't match node affinity/selector 对应标签，had untolerated taint 对应污点。allocatable 是容量减去 kube-reserved、system-reserved 与驱逐预留后的可分配量；过滤比较的是 Pod requests 之和与 allocatable 的差值，不是 limits。本步输出为教学推演样例，未在现场采集。

</details>

## 原理深读

### ScheduleOne：调度周期与绑定周期为什么分开

调度循环入口是 ScheduleOne（v1.34.0 pkg/scheduler/schedule\_one.go 第 66 行）：从调度队列取一个 Pod，进入 schedulingCycle（同文件第 150 行）执行 PreFilter/Filter/PostFilter/PreScore/Score/Reserve/Permit 等扩展点，选出节点后进入 bindingCycle（第 278 行）异步执行 PreBind/Bind/PostBind。

源码问题：为什么绑定不放在调度周期里同步完成？答案之一是绑定是一次 API 写入，可能慢或失败；分开后调度器可以继续处理下一个 Pod，绑定失败再把 Pod 放回队列重试，吞吐与正确性都更好。

默认绑定插件 DefaultBinder 通过 pods/binding 子资源把节点名写回 API Server，这不是普通用户可用的字段写入路径。过滤失败时 PostFilter 尝试抢占：只有驱逐低优先级 Pod 能腾出资源时才有效；本课实测的标签不匹配场景里，抢占消息明确为 not helpful。percentageOfNodesToScore 控制打分阶段评估的节点比例，大集群不必给每个节点打分。

### requests、可分配资源、污点与亲和性的判定边界

资源过滤插件比较的是『节点 allocatable 减去已绑定 Pod 的 requests 总和』是否容纳新 Pod 的 requests；limits 不参与调度决策，只影响节点上的实际限流与 OOM 行为，这连接 cpu-quota 与 memory-oom 两课。allocatable = capacity - kube-reserved - system-reserved - 驱逐预留，因此『节点看起来还有内存』与『还能调度』是两回事。

nodeSelector 与节点亲和性在过滤阶段做硬匹配；污点要求 Pod 显式容忍，NoSchedule 阻止新绑定，NoExecute 还会驱逐已运行 Pod。优先级与抢占只改变资源竞争的结果，不能创造标签或消除污点。

常见反例：把 Pending 归因为 kubelet 或运行时故障（未绑定 Pod 根本不会到达 kubelet）；手写 spec.nodeName 绕过调度器（资源与污点检查全部跳过，节点可能过载）；认为 Pending Pod 占用节点资源（未绑定就不计入该节点的 requests 总和）。本课实测还给出范围边界：单个 Pod 调度失败不影响其他已绑定工作负载与 Service 转发。

## 迁移练习

Pod Pending，事件为 0/3 nodes are available: 3 Insufficient cpu。下列哪个动作最可能让它可调度？

1. 重启目标节点的 kubelet，让它重新上报资源容量
2. 把容器的 imagePullPolicy 改成 IfNotPresent
3. 降低 Pod 的 CPU requests，或释放已被请求的额度
4. 把容器的 CPU limits 调小，减少资源占用

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

Insufficient cpu 是资源过滤失败：节点 allocatable 减去已绑定 Pod 的 requests 总和后，容不下新 Pod 的 requests。降低 requests 或释放已请求额度直接改变判定输入。其他选项何时再考虑：重启 kubelet 不改变资源账本，allocatable 由容量与预留计算；只有节点状态确实陈旧（租约过期、容量上报异常）时重启才有意义，那会先表现为 NodeReady 异常而不是 Insufficient cpu。imagePullPolicy 影响拉镜像，与调度判定无关；当事件是 ErrImagePull 时再考虑它。limits 不参与过滤，调小不能让它可调度；当目标是降低实际用量、限流或 OOM 风险时才调整 limits。

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，允许创建临时 Namespace atlas-sched 及其中独立 Pod；节点缓存 busybox:1.36.1 或等价镜像。节点标签只读，本实验不修改任何节点。停止条件：Namespace 非本课所有、镜像不可用、准入拒绝或 65 秒内未达预期状态时停止并清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-sched
kubectl -n atlas-sched run schedule-check --image=busybox:1.36.1 --restart=Never --command -- /bin/sh -ec 'exec sleep 600'
kubectl -n atlas-sched wait --for=condition=Ready pod/schedule-check --timeout=65s
kubectl -n atlas-sched get pod schedule-check -o jsonpath='{.metadata.uid} {.spec.nodeName} {.status.phase}'
kubectl -n atlas-sched delete pod schedule-check --wait=true
kubectl -n atlas-sched apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: schedule-check
spec:
  restartPolicy: Never
  nodeSelector:
    atlas.example/zone: nonexistent
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 600"]
EOF
kubectl -n atlas-sched get pod schedule-check -o jsonpath='{.status.phase} {.status.conditions[?(@.type=="PodScheduled")].reason}'
kubectl get nodes --show-labels
kubectl -n atlas-sched delete pod schedule-check --wait=true
kubectl -n atlas-sched run schedule-check --image=busybox:1.36.1 --restart=Never --command -- /bin/sh -ec 'exec sleep 600'
kubectl -n atlas-sched wait --for=condition=Ready pod/schedule-check --timeout=65s
kubectl -n atlas-sched exec schedule-check -- nslookup kubernetes.default
```

预期与验证：基线 Pod Running 且绑定；加入不存在的 nodeSelector 重建后 Pending、PodScheduled reason=Unschedulable、nodeName 为空；节点标签与实验前一致；去掉条件重建后 Running，UID 与前一阶段不同，nslookup 返回 kubernetes.default 的解析结果。

## 清理

kubectl delete namespace atlas-sched --wait=true，再 kubectl get namespace atlas-sched --ignore-not-found 确认为空。只删除本课 Namespace；不修改节点标签、污点或任何既有对象。

## 关联实测

- [没有节点能匹配的 Pod 如何恢复](observation-k8s-pending-selector.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。 调度字段使用重建对照，各阶段为不同 Pod UID；不是对已绑定 Pod 原地迁移。

## 来源

现场实测：步骤 1–4 来自公开实验观察 k8s-pending-selector（2026-12-15 现场实测节选），输出为实际 JSON 的字段投影，真实 Namespace、地址与 UID 已省略；调度条件用删除重建对照，各阶段为不同 Pod UID，不是原地迁移，节点标签保持只读。步骤 5 的事件与节点资源输出为教学推演样例。实验使用 API 直接创建的独立 Pod，未创建 Deployment，也不是 kubelet 静态 Pod。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点可丢弃测试集群

- [Kubernetes 文档：kube-scheduler](<https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/>)
- [Kubernetes 文档：将 Pod 指派给节点](<https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/>)
- [Kubernetes 文档：污点与容忍](<https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/>)
- [Kubernetes 文档：Pod 优先级与抢占](<https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/>)
- [v1.34.0 源码：调度循环 ScheduleOne](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/scheduler/schedule_one.go#L66>)

## 关联课程与演练

- [pending-fit](pending-fit.md)
- [pod-journey](pod-journey.md)
- [kubelet-sync](kubelet-sync.md)
- [node-pressure](node-pressure.md)
- [cpu-quota](cpu-quota.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
