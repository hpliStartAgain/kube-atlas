# 三种探针

用就绪标记文件实验区分 readiness 与 liveness 的作用面：readiness 改变流量资格而不重启容器，liveness 失败触发重启与退避，startup 为慢启动争取时间。

从 API 对象到请求成功 · 第 7 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/probes) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：kubelet
- 1：探针执行器
- 2：容器进程
- 3：Pod 状态
- 4：EndpointSlice 控制器
- 5：Service 数据面

## 本课问题

所有后端都不 Ready 时，容器会被重启吗，Pod IP 直连必然失败吗？

## 步骤 1：健康基线：两个后端都 Ready

readiness 探针检查容器内 /work/ready 文件。先记录两个后端都就绪时的端点与请求结果。

### 操作

```bash
kubectl -n atlas-lab get pods -o wide
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
web-a 1/1 Running, restarts 0；web-b 1/1 Running, restarts 0
endpointslice: web-a(ready=true), web-b(ready=true), ports 8080/TCP

atlas-web-b
```

基线中两个 Pod 的就绪探针都通过，EndpointSlice 两个端点 ready=true，Service 请求返回正文。restarts 计数为 0，后续每一步都要回看这个计数。输出为实测投影。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-readiness 第 1 步；Kubernetes v1.34.10、containerd 1.7.29。端点状态、重启计数与正文为实测值，地址省略。

</details>

## 步骤 2：只移除第一个后端的就绪标记

单变量改变一个后端的就绪状态，观察端点资格与流量分配，同时确认容器没有被重启。

### 先预测

删除 readiness 探针检查的 /work/ready 文件后，先预测容器与端点会发生什么？

1. 容器被 kubelet 重启，restartCount 增加后端点恢复
2. Pod 对象被删除并由控制器重建
3. 容器不重启，Pod NotReady，端点 ready=false
4. liveness 同时失败，容器进入 CrashLoopBackOff

### 操作

```bash
kubectl -n atlas-lab exec web-a -- rm /work/ready
kubectl -n atlas-lab get pods -o wide
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://<web-a-pod-ip>:8080/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
web-a 0/1 Running, ready=false, restarts 0；web-b 1/1 Running
endpointslice: web-a(ready=false), web-b(ready=true)

atlas-web-b（经 Service）
atlas-web-a（直连 web-a 的 8080 仍成功）
```

readiness 探针连续失败达到 failureThreshold 后，kubelet 把 Pod 的 Ready 条件置为 False；EndpointSlice 仍记录两个目标，但 web-a 的 ready=false，数据面不再把新请求转给它。容器进程没有退出，restartCount 保持 0，直连 Pod IP 仍返回正文：就绪状态影响的是流量资格，不是进程生存。

答案：第 3 项。

readiness 失败只改变 Ready 条件与端点资格，kubelet 不会因此杀容器；实测 restartCount 全程为 0，零就绪时直连仍成功。如何推翻其他选项：A 用 restartCount 证伪；当配置了 liveness 且它检查同一依赖时，重启确实会发生，那时 A 的机制成立，要用两种探针各自的失败事件区分。B 混淆就绪与生命周期，readiness 不删除对象；若 Pod 真的消失，查驱逐、手动删除或控制器缩容，而不是探针。D 在本实验不成立因为未配置 liveness；若两种探针检查同一文件，D 描述的现象会出现，这正是『用 liveness 检查依赖』反例的代价，区分证据是事件里 Unhealthy 属于哪种探针。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-readiness 第 2 步；ready=false、端点仍记录两个目标、restarts=0、直连成功均为实测值，Pod IP 以占位符表示。

</details>

## 步骤 3：再移除第二个后端的就绪标记

把可用端点降到零，检验『零就绪时直连是否必然失败』这一直觉。

### 操作

```bash
kubectl -n atlas-lab exec web-b -- rm /work/ready
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/ ; echo rc=$?
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://<web-a-pod-ip>:8080/
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://<web-b-pod-ip>:8080/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
endpointslice: web-a(ready=false), web-b(ready=false)
经 Service：rc=1（失败）
直连 web-a:8080：atlas-web-a
直连 web-b:8080：atlas-web-b
两个 Pod restarts 仍为 0
```

可用端点为零时经 Service 的请求失败，但两个 Pod 的进程与 HTTP 服务完全正常，直连都成功，重启计数仍为 0。这证伪了『不 Ready 就是进程坏了』：readiness 是流量开关，进程健康要另用直连或容器状态证明。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-readiness 第 3 步；零就绪时 Service rc=1、两端直连 rc=0、restarts=0 为实测值。

</details>

## 步骤 4：恢复就绪标记并重新验证业务

恢复条件后要重新采集端点与请求两项证据，确认流量资格与业务同时恢复。

### 操作

```bash
kubectl -n atlas-lab exec web-a -- touch /work/ready
kubectl -n atlas-lab exec web-b -- touch /work/ready
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
endpointslice: web-a(ready=true), web-b(ready=true)

atlas-web-b
```

探针重新通过后 Ready 条件恢复，端点 ready=true，数据面恢复转发。注意 Pod 状态里的 ready 字段与 slice 端点状态可能有秒级先后，这是状态回报与控制器调谐的异步时序，不是矛盾。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-readiness 第 4 步；端点恢复与请求正文为实测值。实测投影中 Pod 状态字段存在回报时序差，课文以端点与请求为准。

</details>

## 步骤 5：对照 liveness：失败才会重启，且有退避

readiness 不重启容器，那什么会？用一个持续退出的容器观察 liveness 与 restartPolicy 的行为。

### 操作

```bash
kubectl -n atlas-probes run crash-demo --image=busybox:1.36.1 --restart=Always --command -- /bin/sh -ec 'sleep 5; exit 1'
kubectl -n atlas-probes get pod crash-demo -o jsonpath='{.status.containerStatuses[0].restartCount} {.status.containerStatuses[0].state}'
kubectl -n atlas-probes describe pod crash-demo
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
restartCount 随时间递增；state 在 running 与 waiting(CrashLoopBackOff) 间交替
Events: BackOff  Back-off restarting failed container
（教学推演样例，退避间隔约 10s、20s、40s……上限 300s）
```

容器退出后 kubelet 按 restartPolicy 重启，重复失败进入指数退避：10s、20s、40s……上限 300 秒（5 分钟）；容器成功运行 10 分钟后退避计时重置。liveness 探针失败达到阈值时 kubelet 主动杀容器再走同一条重启路径。startup 探针成功一次之前，liveness 与 readiness 不生效，用 failureThreshold × periodSeconds 覆盖最坏启动时长。本步为教学推演，退避数值来自官方文档而非本次实测；1.35 起提供可配置重启延迟的新特性，本课按 v1.34 行为描述。

</details>

## 原理深读

### 三种探针的字段、默认值与作用面

探针由 kubelet 内的探针执行器按周期运行，方式有 exec（经 CRI 在容器内执行命令）、httpGet、tcpSocket 与 gRPC。关键默认值（Pod v1 API 参考）：periodSeconds 10、timeoutSeconds 1、failureThreshold 3、successThreshold 1（liveness 与 startup 必须为 1）、initialDelaySeconds 0。

三种探针的作用面完全不同：readiness 失败把 Pod 的 Ready 条件置 False，EndpointSlice 控制器随之把端点 conditions.ready 置 false，数据面摘除该后端，容器不重启；

liveness 失败达到阈值后 kubelet 杀容器，按 restartPolicy 重启并进入退避；startup 成功一次之前禁用 liveness 与 readiness，成功后不再运行。本课实测是 readiness 作用面的直接证据：就绪数 2→1→0→2 全程 restartCount=0，零就绪时直连仍成功。

常见反例：用 liveness 检查下游依赖，依赖抖动引发整批容器重启；readiness 检查过重导致端点频繁摘挂；给慢启动应用只配 liveness 而不配 startup，容器在初始化完成前被反复杀掉。探针结果不经过 API Server 写入对象，而是 kubelet 状态回报的一部分，这解释了 Pod 状态与端点状态之间的秒级时序差。

### 重启退避、restartCount 与故障分层

容器重启由 kubelet 本地执行，退避序列 10s、20s、40s……封顶 300s，成功运行 10 分钟后重置（官方 Pod 生命周期文档；1.35 起有 Beta 的可配置重启延迟，版本边界要注明）。

restartCount 记录在 status.containerStatuses，是区分『探针摘流量』与『容器真重启』的最直接字段；lastState.terminated 的 exitCode 与 reason 进一步区分 OOMKilled（137）、Error 与 Completed。

排障分层：先查 restartCount 是否增长，不增长而服务不可用，查 readiness 与端点资格（本课路径）；增长则查 lastState、事件与容器日志，再往下到运行时与内核（memory-oom、cpu-quota 课）。

restartPolicy=Never 的 Pod 容器退出后不重启，Phase 走向 Failed 或 Succeeded，适合一次性任务；Deployment 管理的 Pod 默认 Always。反例：把 CrashLoopBackOff 当作调度或网络故障（它发生在已绑定节点的容器层）；用删除 Pod 来『修复』崩溃循环（控制器会重建，根因仍在镜像或配置里）。

## 迁移练习

应用初始化需要约 120 秒。liveness 探针从容器启动后 10 秒开始检查，periodSeconds 10、failureThreshold 3，容器反复被重启。最合理的修复是什么？

1. 增加 startupProbe，覆盖 120 秒的初始化窗口
2. 把 liveness 的 timeoutSeconds 改成 120，等待初始化完成
3. 删除 readiness 探针，减少探针干扰
4. 把 restartPolicy 改成 Never，避免反复重启

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

startup 探针成功一次之前 liveness 与 readiness 不生效，正好为慢启动争取时间；窗口按 failureThreshold × periodSeconds 计算并留余量。其他选项何时再考虑：timeoutSeconds 是单次探针的超时，适合探针本身响应慢的情况，但不改变检查起点与失败阈值，初始化期间探针返回失败仍会累计；readiness 与重启无关，删除它只会让未就绪容器提前接流量；Never 适合一次性任务，容器退出后 Pod 直接终止，对需要长期在线的服务是更坏的结果。区分证据是事件里 Unhealthy 的时间点是否早于应用初始化完成。

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，允许创建临时 Namespace atlas-probes 及其中 Pod/Service；节点缓存 busybox:1.36.1 或等价镜像（含 sh、httpd、test、touch、rm）。停止条件：Namespace 非本课所有、镜像不可用、准入拒绝或状态 65 秒内不收敛时停止并清理。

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

预期与验证：删除 ready 文件后 Pod ready=false、restartCount 保持 0、端点 ready=false；恢复文件后重新 Ready；crash-demo 的 restartCount 随时间增长并出现 BackOff 事件。只操作本课自建 emptyDir 中的文件，不触碰其他对象。

## 清理

kubectl delete namespace atlas-probes --wait=true，再 kubectl get namespace atlas-probes --ignore-not-found 确认为空。身份不符或存在额外对象时停止删除并报告。

## 关联实测

- [就绪数变化会重启容器吗](observation-k8s-readiness.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。

## 来源

现场实测：步骤 1–4 来自公开实验观察 k8s-readiness（2026-12-15 现场实测节选），就绪数 2→1→0→2、restartCount 全程 0、零就绪时直连成功为实测值；真实 Namespace、地址与 UID 已省略，Pod IP 以占位符表示。步骤 5 的崩溃循环输出与退避间隔为教学推演，退避数值引自官方文档，未在本次实测。实验使用 API 直接创建的独立 Pod，未创建 Deployment。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点可丢弃测试集群

- [Kubernetes 文档：配置 liveness、readiness 与 startup 探针](<https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/>)
- [Kubernetes 文档：Pod 生命周期（重启策略与退避）](<https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/>)
- [Kubernetes API 参考：Pod v1（Probe 字段默认值）](<https://kubernetes.io/docs/reference/kubernetes-api/workload-resources/pod-v1/>)
- [Kubernetes 文档：EndpointSlice](<https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/>)

## 关联课程与演练

- [probe-loop](probe-loop.md)
- [service-path](service-path.md)
- [kubelet-sync](kubelet-sync.md)
- [rollout](rollout.md)
- [oom-restart](oom-restart.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
