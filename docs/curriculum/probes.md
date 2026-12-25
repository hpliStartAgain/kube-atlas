<a id="三种探针"></a>

# 删掉一个 ready 文件，哪些状态会跟着变

两个 HTTP 后端用 /work/ready 文件做就绪检查，一个个删掉再放回，每一步都对照 Pod 状态、EndpointSlice 和请求结果。最后用一个反复退出的容器，看重启和退避归谁管。

## 本课问题

就绪标记一变，Ready、容器进程和请求结果里，哪些会跟着变，哪些不会？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/probes) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1健康基线两个后端都-ready"></a>

## 步骤 1：先把就绪、端点和请求记下来

实验用 readiness 检查容器里的 /work/ready 文件。先把两个后端的基线存下来，再一个个改这个条件。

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

两个 Pod 都是 1/1 Running，重启次数是 0。EndpointSlice 里两个地址的 ready 都是 true，端口 8080/TCP，客户端收到了 atlas-web-b 的正文。这三项说的是三件事，Pod 就绪、端点资格和这一次请求的结果。

接下来盯三样东西，地址还在不在、conditions.ready 怎么变、restartCount 有没有涨。

证据说明：公开实验观察 k8s-readiness 第 1 步，采于 2026-12-15。环境是 Kubernetes v1.34.10、containerd 1.7.29，端点状态、重启次数和正文保留实测值，地址已省略。

</details>

<details>
<summary>补充说明</summary>

这里是实测投影。

</details>

<a id="步骤-2只移除第一个后端的就绪标记"></a>

## 步骤 2：拿掉 web-a 的就绪标记

只改 web-a 的 /work/ready，然后读两边的状态，再分别经 Service 和 Pod IP 发请求，看同一处变化各自带来什么结果。

### 先预测

这个实验只配了 readiness，检查的是 /work/ready。把 web-a 的这个文件删掉，等探针失败次数到了阈值，会看到哪一组结果？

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

先看 web-a，READY 变成 0/1，STATUS 还是 Running，restarts 还是 0。EndpointSlice 没把这个地址删掉，只是把它的 ready 标成了 false，web-b 还是 true。经 Service 拿到 atlas-web-b，直连 web-a:8080 照样收到 atlas-web-a。

readiness 连续失败到 failureThreshold 以后，kubelet 更新 Pod 的 Ready 条件，EndpointSlice 控制器再去改 conditions.ready。这个实验里的普通 Service 按它选就绪后端，新请求就不再落到 web-a 上。进程一直在跑，就绪变化本身没触发容器重启。能不能直连要发请求去验，光看 NotReady 看不出来。

答案：第 3 项。

readiness 失败改的是就绪条件，不会因此把容器杀掉。这次实测里 web-a 的端点 ready=false，restartCount 还是 0，直连请求也成功了。

选重启的，是把 readiness 和 liveness 当成了一回事。要是另外配了检查同一个文件的 liveness，才需要接着看它的失败有没有到阈值，再按 restartPolicy 处理终止的容器。readiness 也不会删 Pod，这个实验里也没有 liveness。Pod 对象没了，要另查驱逐、删除或缩容。容器重启了，就查对应探针的 Unhealthy 事件和退出记录。

证据说明：公开实验观察 k8s-readiness 第 2 步，采于 2026-12-15。ready=false、两个目标地址都还在、restarts=0 和直连成功都是实测值，Pod IP 用的是占位符。

</details>

<a id="步骤-3再移除第二个后端的就绪标记"></a>

## 步骤 3：再拿掉 web-b 的标记

进程和端口配置都不动，把第二个就绪条件也改掉，再比较经 Service 和逐个直连的结果。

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

两个地址都还在 EndpointSlice 里，但 ready 都是 false。经 Service 请求 rc=1，两个 Pod 的 8080 直连却各自回了正文，重启次数也还是 0。地址有 2 个，不代表普通 Service 有 2 个就绪后端可选。

这次失败出在就绪资格变了之后，NotReady 不等于进程已经退出。反过来，直连成功只说明这两次 HTTP 请求能完成，代替不了就绪探针检查的那个条件。

证据说明：公开实验观察 k8s-readiness 第 3 步，采于 2026-12-15。零就绪时 Service rc=1，两端直连 rc=0，restarts=0，都是实际观察。

</details>

<a id="步骤-4恢复就绪标记并重新验证业务"></a>

## 步骤 4：把文件放回去，再读端点和请求

两个文件都恢复以后，重新读 conditions.ready、发业务请求，看这次恢复有没有传到端点选择和实际访问上。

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

两个端点重新变回 ready=true，客户端又收到了 atlas-web-b。探针通过、Pod 状态回报、EndpointSlice 更新、节点转发配置更新，这几步是异步的，刚 touch 完就去查，可能看到不同的阶段。

完整实测《不 Ready 的 Pod，直连还能回包吗》（k8s-readiness）第 4 步还记了本步没节选的 Pod 列表，先读到 web-b 的 ready=false，后读到两个端点的 ready=true，随后 Service 请求成功。这些 API 请求是依次执行的，光凭记录定不了差异的原因，也算不出精确的延迟。完整记录的第 5 步再查时，两个 Pod 都已 Ready，端点和请求也正常。

证据说明：公开实验观察《不 Ready 的 Pod，直连还能回包吗》（k8s-readiness）第 4 步，采于 2026-12-15。本步只节选端点和请求，Pod 列表在完整记录里。各项按先后采样读取，后面第 5 步的复查另有记录。

</details>

<a id="步骤-5对照-liveness失败才会重启且有退避"></a>

## 步骤 5：用一个反复退出的容器看重启退避

换一个会自己退出、restartPolicy=Always 的容器，单独看 restartCount 和 BackOff，再讲 liveness 是怎么进到容器重启流程里的。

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

教学样例里，restartCount 随着反复退出往上涨，状态在 running 和 waiting(CrashLoopBackOff) 之间来回切，事件提示 Back-off restarting failed container。命令没配 liveness，重启是 exit 1 加上 restartPolicy=Always 触发的。

练习沿用传统的退避序列 10s、20s、40s……，上限 300 秒，也就是 5 分钟，成功跑满 10 分钟后重置。liveness 失败到阈值时，由 kubelet 终止容器，再按重启策略处理。startup 成功一次之前，liveness 和 readiness 都先不跑，启动窗口可以按 failureThreshold × periodSeconds 来规划。

</details>

<details>
<summary>补充说明</summary>

这个崩溃循环是教学样例，不同版本和节点配置的差异见深读。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="三种探针的字段默认值与作用面"></a>

### 三种探针，各改哪个状态

探针由 kubelet 的探针执行器跑，可以用 exec、httpGet、tcpSocket 或 gRPC。exec 是经 CRI 在容器里执行命令。按 Pod v1 API 参考，periodSeconds 默认 10，timeoutSeconds 默认 1，failureThreshold 默认 3，successThreshold 默认 1，initialDelaySeconds 默认 0。liveness 和 startup 的 successThreshold 必须是 1。

readiness 失败会改 Pod 的 Ready，EndpointSlice 控制器据此更新端点的 conditions.ready，普通 Service 的数据面再按就绪资格挑后端。地址可以一直留在 slice 里，所以「地址在」和「ready=true」要分开读。readiness 失败本身不会重启容器。本课端点就绪数 2→1→0→2、restartCount 全程为 0、零就绪时直连成功，说的都是这一组实验。

liveness 失败到阈值以后，kubelet 终止容器，再按 restartPolicy 决定要不要重启。startup 成功一次之前，liveness 和 readiness 暂停，成功以后 startup 就不再跑。给启动慢的应用留一个 startup 窗口，免得初始化还没完就被 liveness 反复杀掉。

探针在节点上执行，结果通过 kubelet 的状态回报进到 API 对象，EndpointSlice 控制器随后处理，所以几处状态可能有先有后。liveness 要是去检查下游依赖，依赖一抖，容器就可能被重启。readiness 查得太重，资格可能来回翻。两种探针该查什么，要看失败以后你希望发生什么动作。

<a id="重启退避restartcount-与故障分层"></a>

### 先看重启次数，再找退出原因

容器重启由 kubelet 在本地执行。练习用的是传统退避序列 10s、20s、40s……，上限 300s，成功跑满 10 分钟后重置。

KubeletCrashLoopBackOffMax 允许通过节点的 kubelet 配置调整重试间隔的上限。它在 v1.32–v1.34 是 Alpha，默认关闭，v1.35 起是 Beta，默认开启。开关打开只表示允许配置这项能力，上限的数值并没有因此改变。实际退避多长，要同时读特性开关和节点上的上限配置。ReduceDefaultCrashLoopBackOffDecay 管的是另一组默认退避值，和这个节点级上限开关不是一回事。

restartCount 在 status.containerStatuses 里。计数在涨，就接着读 lastState.terminated 的 exitCode、reason、kubelet 事件和容器日志。OOMKilled、Error、Completed 是不同的退出结果，137 要结合 reason 和别的证据判断。

计数不涨、Service 却不可用，就查 readiness、端点和转发。计数在涨，就继续追到运行时和内核，见 memory-oom 和 cpu-quota。restartPolicy=Never 的容器退出后不重启，Pod 可能进入 Failed 或 Succeeded。Deployment 管的 Pod 用的是 Always。

CrashLoopBackOff 说的是节点上的容器重启正在退避。删掉受控 Pod，上层控制器可能会重建一个新对象，但镜像和配置不变，原来的退出原因可能还会再来一遍。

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

应用初始化要 120 秒左右。liveness 在启动 10 秒后开始检查，periodSeconds=10、failureThreshold=3，结果初始化期间一直被反复杀掉。改哪一项最合适？

1. 增加 startupProbe，覆盖 120 秒的初始化窗口
2. 把 liveness 的 timeoutSeconds 改为 120，等待初始化
3. 删除 readiness，减少探针干扰
4. 把 restartPolicy 改成 Never，停止反复重启

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

startup 成功之前，liveness 和 readiness 都不跑，正好给初始化留出窗口。按 failureThreshold × periodSeconds 规划时要留点余量，也要看 Unhealthy 发生时应用是不是确实还在初始化。

改 timeoutSeconds 是最容易想到的，可它只限制单次检查等多久，适合检查本身响应慢的情况。检查要是很快就返回失败，次数照样一直累计，它挡不住。readiness 不负责杀容器，删了它，还没准备好的进程可能提前接到流量。Never 是给退出后就不再启动的任务用的，长期运行的服务用不了。

</details>

## 独立复现与预检

在可丢弃的测试集群里做，kubectl 要有权限建临时 Namespace atlas-probes 及其中的 Pod 和 Service。节点缓存了 busybox:1.36.1 或等价镜像，里面要有 sh、httpd、test、touch、rm。Namespace 必须由本课独占创建。碰到这几种情况就先停下：同名对象不归本课，镜像拉不到，准入拒绝，或者状态 65 秒内没收敛。弄清归属以后再清理。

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

预期与验证：删掉 ready 文件、等探针判定以后，预期 Pod ready=false、restartCount 还是 0，EndpointSlice 里对应地址的 ready=false。文件放回去后应重新就绪。crash-demo 应当随反复退出涨 restartCount，并出现 BackOff。独立 lab 只有一个 web，正文里两个后端的对照来自公开实测。文件操作只在本课的 emptyDir 里，不碰别的对象。


## 清理

看清 atlas-probes 的归属后，执行 kubectl delete namespace atlas-probes --wait=true，再执行 kubectl get namespace atlas-probes --ignore-not-found，应当没有输出。身份对不上或者多出了别的对象，就别删，停下来报告。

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
- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)
- [请求一直成功，发布却卡住了](rollout.md)
- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

上一篇：[API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md) · 下一篇：[Pod 都好好的，经 Service 就是连不上](service-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
