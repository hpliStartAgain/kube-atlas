<a id="三种探针"></a>

# 一个 ready 文件，三处状态

在两个 HTTP 后端上改变 /work/ready 文件，逐步比较 Pod 状态、EndpointSlice 与请求结果。再对照容器退出、存活探针和启动探针各自负责的事。

## 本课问题

Ready、容器进程和请求结果，哪些会随着就绪标记一起变化？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/probes) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1健康基线两个后端都-ready"></a>

## 步骤 1：先记录就绪、端点和请求

实验用 readiness 检查容器内 /work/ready 文件。先保存两个后端的基线，再分别改变这个条件。

### 操作

```bash
kubectl -n atlas-lab get pods -o wide
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>看输出与解释</summary>

```text
web-a 1/1 Running, restarts 0；web-b 1/1 Running, restarts 0
endpointslice: web-a(ready=true), web-b(ready=true), ports 8080/TCP

atlas-web-b
```

两个 Pod 都是 1/1 Running，重启计数为 0。EndpointSlice 中两个地址的 ready 都是 true，端口为 8080/TCP，客户端收到 atlas-web-b 正文。这几项分别说明 Pod 就绪、端点资格和这次请求结果，不是同一条状态的重复显示。

这里是实测投影。后面继续看地址是否还在、conditions.ready 怎样变化，以及 restartCount 有没有增长。

证据说明：公开实验观察 k8s-readiness 第 1 步，采于 2026-12-15。环境为 Kubernetes v1.34.10、containerd 1.7.29，端点状态、重启计数与正文保留实测值，地址省略。

</details>

<a id="步骤-2只移除第一个后端的就绪标记"></a>

## 步骤 2：移除 web-a 的就绪标记

只改 web-a 的 /work/ready，随后读取两边状态，并分别经 Service 和 Pod IP 发请求，比较同一处变化对应的结果。

### 先预测

本实验只配置 readiness，检查 /work/ready。删除 web-a 的这个文件，等待探针达到失败阈值后，哪组结果符合这种配置？

1. kubelet 重启容器，restartCount 增长后端点恢复
2. Pod 被删除，再由控制器创建一个新对象
3. 容器不重启，Pod NotReady，端点 ready=false
4. liveness 也失败，容器进入 CrashLoopBackOff

### 操作

```bash
kubectl -n atlas-lab exec web-a -- rm /work/ready
kubectl -n atlas-lab get pods -o wide
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://<web-a-pod-ip>:8080/
```

<details>
<summary>看输出与解释</summary>

```text
web-a 0/1 Running, ready=false, restarts 0；web-b 1/1 Running
endpointslice: web-a(ready=false), web-b(ready=true)

atlas-web-b（经 Service）
atlas-web-a（直连 web-a 的 8080 仍成功）
```

先看 web-a：READY 变成 0/1，STATUS 仍是 Running，restarts 仍为 0。EndpointSlice 没有丢掉这个地址，而是把它的 ready 标成 false，web-b 仍为 true。经 Service 得到 atlas-web-b，直连 web-a:8080 则仍收到 atlas-web-a。

readiness 连续失败达到 failureThreshold 后，kubelet 更新 Pod 的 Ready 条件，EndpointSlice 控制器再更新 conditions.ready。这个实验的普通 Service 据此选择就绪后端，新的请求不再选 web-a。进程继续运行，就绪变化本身没有触发容器重启。实际是否能直连，还要由请求验证，不能只从 NotReady 推断。

答案：第 3 项。

readiness 的失败改变就绪条件，不会因此杀死容器。本次实测中 web-a 的端点 ready=false，restartCount 仍为 0，直连请求也成功。

若另配了检查同一文件的 liveness，才需继续判断其失败是否达到阈值，并按 restartPolicy 处理终止后的容器。readiness 不会删除 Pod，且本实验没有 liveness。Pod 对象消失应另查驱逐、删除或缩容，容器发生重启则查各自探针的 Unhealthy 事件与退出记录。

证据说明：公开实验观察 k8s-readiness 第 2 步，采于 2026-12-15。ready=false、两个目标地址仍在、restarts=0 与直连成功均为实测值，Pod IP 使用占位符。

</details>

<a id="步骤-3再移除第二个后端的就绪标记"></a>

## 步骤 3：再移除 web-b 的标记

保持进程和端口配置不变，把第二个就绪条件也改掉，再比较经 Service 与逐个直连的结果。

### 操作

```bash
kubectl -n atlas-lab exec web-b -- rm /work/ready
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/ ; echo rc=$?
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://<web-a-pod-ip>:8080/
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://<web-b-pod-ip>:8080/
```

<details>
<summary>看输出与解释</summary>

```text
endpointslice: web-a(ready=false), web-b(ready=false)
经 Service：rc=1（失败）
直连 web-a:8080：atlas-web-a
直连 web-b:8080：atlas-web-b
两个 Pod restarts 仍为 0
```

两个地址都还在 EndpointSlice 中，但 ready 都是 false。经 Service 请求的 rc=1，两个 Pod 的 8080 直连却各自返回了正文，重启计数也仍为 0。地址数为 2，并不表示有两个可供普通 Service 选择的就绪后端。

这组读数说明本次失败发生在就绪资格变化之后，不能把 NotReady 直接当成进程已退出。直连成功只证明这两次 HTTP 请求能完成，也不能代替就绪探针所检查的条件。

证据说明：公开实验观察 k8s-readiness 第 3 步，采于 2026-12-15。零就绪时 Service rc=1，两端直连 rc=0，restarts=0，均为实际观察。

</details>

<a id="步骤-4恢复就绪标记并重新验证业务"></a>

## 步骤 4：恢复文件，再读端点与请求

把两个文件恢复后，重新读取 conditions.ready 并发业务请求，确认这次恢复是否已传播到端点选择和实际访问。

### 操作

```bash
kubectl -n atlas-lab exec web-a -- touch /work/ready
kubectl -n atlas-lab exec web-b -- touch /work/ready
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>看输出与解释</summary>

```text
endpointslice: web-a(ready=true), web-b(ready=true)

atlas-web-b
```

两个端点重新变为 ready=true，客户端再次收到 atlas-web-b。探针通过、Pod 状态回报、EndpointSlice 更新、节点转发配置更新是异步过程，刚执行 touch 就查询，可能看到不同阶段。

完整实测《不 Ready 的 Pod，直连还能回包吗》（k8s-readiness）第 4 步还记录了本步未节选的 Pod 列表：先读到 web-b 的 ready=false，后读到两个端点的 ready=true，随后 Service 请求成功。这些 API 请求依次执行，记录本身不足以确定差异原因或精确延迟。完整记录的第 5 步再次检查时，两份 Pod 均已 Ready，端点与请求也正常。

证据说明：公开实验观察《不 Ready 的 Pod，直连还能回包吗》（k8s-readiness）第 4 步，采于 2026-12-15。本步只节选端点与请求，Pod 列表在完整记录中。各项按先后采样读取，后续第 5 步的复查另行记录。

</details>

<a id="步骤-5对照-liveness失败才会重启且有退避"></a>

## 步骤 5：用持续退出的容器观察重启退避

换一个会自行退出、restartPolicy=Always 的容器，单独观察 restartCount 与 BackOff，再解释 liveness 怎样进入容器重启流程。

### 操作

```bash
kubectl -n atlas-probes run crash-demo --image=busybox:1.36.1 --restart=Always --command -- /bin/sh -ec 'sleep 5; exit 1'
kubectl -n atlas-probes get pod crash-demo -o jsonpath='{.status.containerStatuses[0].restartCount} {.status.containerStatuses[0].state}'
kubectl -n atlas-probes describe pod crash-demo
```

<details>
<summary>看输出与解释</summary>

```text
restartCount 随时间递增；state 在 running 与 waiting(CrashLoopBackOff) 间交替
Events: BackOff  Back-off restarting failed container
（教学推演样例，退避间隔约 10s、20s、40s……上限 300s）
```

教学样例中，restartCount 随重复退出增长，状态在 running 与 waiting(CrashLoopBackOff) 间变化，事件提示 Back-off restarting failed container。命令没有配置 liveness，重启由 exit 1 与 restartPolicy=Always 触发。

练习沿用传统退避序列 10s、20s、40s……，上限 300 秒，即 5 分钟，成功运行 10 分钟后重置。liveness 达到失败阈值时由 kubelet 终止容器，随后按重启策略处理。startup 成功一次之前，liveness 与 readiness 暂不运行，可用 failureThreshold × periodSeconds 规划启动窗口。此崩溃循环是教学样例，版本和节点配置差异见深读。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="三种探针的字段默认值与作用面"></a>

### 三种探针分别改变哪个状态

探针由 kubelet 的探针执行器运行，可使用 exec、httpGet、tcpSocket 或 gRPC。exec 经 CRI 在容器内执行命令。Pod v1 API 参考中，periodSeconds 默认 10，timeoutSeconds 默认 1，failureThreshold 默认 3，successThreshold 默认 1，initialDelaySeconds 默认 0。liveness 与 startup 的 successThreshold 必须为 1。

readiness 失败会改变 Pod Ready，EndpointSlice 控制器据此更新端点 conditions.ready，普通 Service 的数据面再按就绪资格选择后端。地址仍可保留在 slice 中，因此要把地址存在与 ready=true 分开读。readiness 失败本身不重启容器。本课的端点就绪数 2→1→0→2、restartCount 全程为 0，以及零就绪时直连成功，描述的是这一组实验。

liveness 失败达到阈值后，kubelet 终止容器，再按 restartPolicy 判断是否重启。startup 成功一次之前，liveness 与 readiness 暂停，成功后 startup 不再运行。给慢启动应用安排 startup 窗口，可以避免初始化尚未完成就被 liveness 反复终止。

探针执行留在节点侧，结果通过 kubelet 状态回报进入 API 对象，EndpointSlice 控制器随后处理，所以几处状态可能有先后。若用 liveness 检查下游依赖，依赖抖动可能引发容器重启。readiness 检查过重则可能使资格反复变化。两者该检查什么，需要按失败后希望采取的动作来设计。

<a id="重启退避restartcount-与故障分层"></a>

### 先看重启次数，再找退出原因

容器重启由 kubelet 本地执行。练习使用传统退避序列 10s、20s、40s……，上限 300s，成功运行 10 分钟后重置。

KubeletCrashLoopBackOffMax 允许通过节点的 kubelet 配置调整重试间隔上限。它在 v1.32–v1.34 为 Alpha，默认关闭，v1.35 起为 Beta，默认开启。开关启用表示允许配置这项能力，并不表示上限数值已经改变。要判断实际退避，需同时读取特性开关与节点上限配置。ReduceDefaultCrashLoopBackOffDecay 控制另一组默认退避值，不能与这个节点级上限开关混用。

restartCount 位于 status.containerStatuses。计数增长时，再读 lastState.terminated 的 exitCode、reason、kubelet 事件与容器日志。OOMKilled、Error、Completed 对应不同退出结果，137 需结合 reason 与其他证据判断。

如果计数不增长而 Service 不可用，查 readiness、端点与转发。如果计数增长，则继续追到运行时和内核，见 memory-oom 与 cpu-quota。restartPolicy=Never 的容器退出后不重启，Pod 可能进入 Failed 或 Succeeded。Deployment 管理的 Pod 使用 Always。

CrashLoopBackOff 表示节点上的容器重启受到退避。删除受控 Pod 后，上层控制器可能重建对象，但相同镜像和配置仍可能触发原来的退出原因。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- kubelet
- 探针执行器
- 容器进程
- Pod 状态
- EndpointSlice 控制器
- Service 数据面

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

应用初始化约需 120 秒。liveness 在启动后 10 秒开始检查，periodSeconds=10、failureThreshold=3，初始化期间反复被终止。哪项改动最合适？

1. 增加 startupProbe，覆盖 120 秒的初始化窗口
2. 把 liveness 的 timeoutSeconds 改为 120，等待初始化
3. 删除 readiness，减少探针干扰
4. 把 restartPolicy 改成 Never，停止反复重启

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

startup 成功之前，liveness 与 readiness 不运行，可以给初始化留出窗口。按 failureThreshold × periodSeconds 规划时还应留余量，并核对 Unhealthy 发生时应用是否仍在初始化。

timeoutSeconds 限制单次检查等待多久，适用于检查响应慢，不能阻止快速返回失败的检查继续累计失败。readiness 不负责终止容器，删除它可能使尚未准备好的进程提前接到流量。Never 用于退出后不再启动的任务，不能满足长期服务的运行目标。

</details>

## 独立复现与预检

在可丢弃测试集群执行，kubectl 需有创建临时 Namespace atlas-probes 及其中 Pod/Service 的权限。节点缓存 busybox:1.36.1 或等价镜像，包含 sh、httpd、test、touch、rm。先确认 Namespace 为本课独占创建。同名对象不属于本课、镜像不可用、准入拒绝，或状态 65 秒内不收敛时停止，确认归属后清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-probes
kubectl -n atlas-probes apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: web
  labels: {app: web}
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","printf '%s\n' atlas-web > /work/index.html; touch /work/ready; exec httpd -f -p 8080 -h /work"]
    ports: [{containerPort: 8080}]
    readinessProbe: {exec: {command: ["test","-f","/work/ready"]}, periodSeconds: 2, failureThreshold: 2}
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
EOF
kubectl -n atlas-probes wait --for=condition=Ready pod/web --timeout=65s
kubectl -n atlas-probes exec web -- rm /work/ready
kubectl -n atlas-probes get pod web -o jsonpath='{.status.containerStatuses[0].ready} {.status.containerStatuses[0].restartCount}'
kubectl -n atlas-probes get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-probes exec web -- touch /work/ready
kubectl -n atlas-probes run crash-demo --image=busybox:1.36.1 --restart=Always --command -- /bin/sh -ec 'sleep 5; exit 1'
kubectl -n atlas-probes get pod crash-demo -o jsonpath='{.status.containerStatuses[0].restartCount}'
kubectl -n atlas-probes describe pod crash-demo
```

预期与验证：删除 ready 文件并等探针判定后，预期 Pod ready=false、restartCount 仍为 0，EndpointSlice 对应地址的 ready=false。恢复文件后应重新就绪。crash-demo 应随重复退出增加 restartCount，出现 BackOff。独立 lab 只有一个 web，正文的两个后端对照来自公开实测。文件操作仅限本课 emptyDir，不触碰其他对象。


## 清理

确认 atlas-probes 的归属后，执行 kubectl delete namespace atlas-probes --wait=true，再执行 kubectl get namespace atlas-probes --ignore-not-found，确认没有输出。身份不符或存在额外对象时停止删除并报告。

## 关联实测

- [不 Ready 的 Pod，直连还能回包吗](observation-k8s-readiness.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：步骤 1–4 来自公开实验观察《不 Ready 的 Pod，直连还能回包吗》（k8s-readiness），事实日期为 2026-12-15。端点就绪数 2→1→0→2、restartCount 全程 0、零就绪时直连成功为实测值。真实 Namespace、地址与 UID 已省略，Pod IP 使用占位符。

步骤 5 为教学构造的退出与重启样例，没有配置 liveness，退避间隔不是本次实测。传统默认参数与可配置特性的版本、开关约定依据官方 Pod 生命周期和特性门控表，区别见深读。实验使用 API 直接创建的独立 Pod，未创建 Deployment。

内容修订：1。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点可丢弃测试集群

- [Kubernetes 文档：配置 liveness、readiness 与 startup 探针](<https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/>)
- [Kubernetes 文档：Pod 生命周期（重启策略与退避）](<https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/>)
- [Kubernetes API 参考：Pod v1（Probe 字段默认值）](<https://kubernetes.io/docs/reference/kubernetes-api/workload-resources/pod-v1/>)
- [Kubernetes 文档：EndpointSlice](<https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/>)

</details>

## 关联课程与演练

- [发布 3.8.0 后，订单服务一直在重启](probe-loop.md)
- [沿 Service 查一次连接失败](service-path.md)
- [沿着 Pod UID 找到节点上的进程](kubelet-sync.md)
- [发布进度和业务响应，分别看](rollout.md)
- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

上一篇：[沿着 Pod UID 找到节点上的进程](kubelet-sync.md) · 下一篇：[沿 Service 查一次连接失败](service-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
