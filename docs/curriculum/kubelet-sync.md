<a id="kubelet-调谐"></a>

# API 里的 Running Pod，在节点上是哪个进程

从 API 里的 Pod UID 出发，在节点上找到 sandbox、业务容器、task 和 cgroup，看这几样靠什么串起来。最后对照 kubelet 的回报链路，弄清 API 里的状态是什么时候的。

## 本课问题

API 里有个 Running 的 Pod。节点上哪个进程是它的，CPU 和内存限额又写在哪儿？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/kubelet-sync) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1从-pod-uid-关联到-cri-对象"></a>

## 步骤 1：用 Pod UID 去对容器和 sandbox

把 API 里的 Pod UID 和节点上 CRI 的检查结果摆在一起，看标签和元数据怎么把它们连起来，也就知道后面该查哪些对象。

### 先预测

同一个 Pod，分别去查 CRI 的 sandbox 和业务容器。这两个的 ID 是什么关系？

1. 两者是不同对象，业务容器加入先创建的 sandbox
2. 两者 ID 相同，一个 sandbox 对象就表示整个 Pod
3. sandbox ID 与 Pod UID 相同，只是名称不同
4. 业务容器 ID 就是节点上 pause 进程的 PID

### 操作

```bash
kubectl -n atlas-lab get pod web-a -o json
# 以下节点侧命令仅在获准登录实验节点时执行（只读）：
crictl --timeout 5s inspect <own-container-id>
crictl --timeout 5s inspectp <own-sandbox-id>
```

<details>
<summary>看输出与解释</summary>

```text
{
  "containerState": "CONTAINER_RUNNING",
  "sandboxState": "SANDBOX_READY",
  "podUIDMatchesContainerLabel": true,
  "podUIDMatchesSandboxMetadata": true,
  "containerIDEqualsSandboxID": false
}
```

两个 Matches 字段都是 true，API 里的 Pod UID 分别和业务容器的标签、sandbox 的元数据挂上了。containerIDEqualsSandboxID=false，说明容器和 sandbox 是两个 CRI 对象，它们的 ID 也都不是 Pod UID。

这个样本里，sandbox 先占住 Pod 的网络命名空间，业务容器再加进去。几种 ID 靠标签和元数据关联，数值本身各是各的。

答案：第 1 项。

RunPodSandbox 先建 Pod 级的 sandbox，CreateContainer 再建业务容器、加进对应的环境。实测 containerIDEqualsSandboxID=false，两个 CRI 对象没有合成一个。用 crictl inspect 和 inspectp 各读各的就能看出来。VM 类 sandbox 之类的运行时实现会不一样，但 CRI 对象的身份照样分得开。

觉得 sandbox ID 就是 Pod UID 的，是把「能关联」当成了「相等」。Pod UID 靠标签和元数据挂到 CRI 对象上，数值不用相等，标签缺了还得另找关联信息。PID 是进程的身份，用来找 /proc 和 cgroup，也不是容器 ID。下一步会拿 task PID 和容器宿主 PID 对上，把进程接到这组对象上。

证据说明：公开实验观察 k8s-cri-task-cgroup 第 1 步，采于 2026-12-15。环境是 Kubernetes v1.34.10、containerd 1.7.29。节点侧检查是在这台实验节点拿到授权后只读执行的，普通集群实验不需要宿主权限。

</details>

<details>
<summary>补充说明</summary>

这里展示的是实测字段的投影，真实 ID 已省略。节点侧命令只查已经认定属于本实验的对象。

</details>

<a id="步骤-2从容器-id-关联到-task-与-shim"></a>

## 步骤 2：从容器 ID 找到 task PID 和它的父进程

找到对应的 task，再看它的 PID 和父进程，后面才能顺着 /proc 找到这个容器实际用的 cgroup。

### 操作

```bash
# 节点侧只读，仅在获授权时执行：
ctr -n k8s.io tasks ls
# 仅投影本次容器对应的行，读取 /proc/<own-pid>/status 与父进程 cmdline
```

<details>
<summary>看输出与解释</summary>

```text
{
  "taskStatus": "RUNNING",
  "taskPIDEqualsContainerPID": true,
  "shimBinary": "containerd-shim-runc-v2",
  "shimArgumentMatchesSandboxID": true,
  "shimArgumentMatchesContainerID": false,
  "podContainerIDEqualsMatchedTaskID": true
}
```

taskStatus=RUNNING、taskPIDEqualsContainerPID=true，匹配到的 containerd task 正在跑，task PID 和 CRI 给出的容器宿主 PID 是同一个。podContainerIDEqualsMatchedTaskID=true，API 里的容器 ID 也挂到了这条 task 上。

这个样本的父进程是 containerd-shim-runc-v2，参数里对得上 sandbox ID，对不上业务容器 ID。这个 shim 是按 sandbox 起的，别由此以为每个容器都有自己的 shim。

证据说明：公开实验观察 k8s-cri-task-cgroup 第 2 步，采于 2026-12-15。task 状态、PID 一致性和 shim 参数的关联都是实测值，只展示本次匹配对象的字段。

</details>

<details>
<summary>补充说明</summary>

这只是 containerd 1.7.29 下的一次观察，换了运行时，父进程结构不一定一样。真实进程身份已省略。

</details>

<a id="步骤-3读-cgroup-限额对应-requests-与-limits"></a>

## 步骤 3：把 API 的 limits 对到 cgroup 文件上

身份对上了，再读这个容器自己的 cpu.max、memory.max 和 PID 读数，看 API 里写的资源配置在内核里变成了什么。

### 操作

```bash
# 节点侧只读，仅在获授权时执行：
# 读取本次容器 /proc/<own-pid>/cgroup 与对应 cgroup v2 文件
```

<details>
<summary>看输出与解释</summary>

```text
{
  "hierarchy": "cgroup v2 / kubepods.slice / burstable Pod slice / container scope",
  "cpu.max": "10000 100000",
  "memory.max": "33554432",
  "pids.max": "1644765",
  "pids.current": "7"
}
```

cpu.max 是 10000 100000，每 100 ms 周期最多拿 10 ms CPU，也就是 0.1 核，对应 limits.cpu=100m。memory.max=33554432 是 32 MiB，对应 limits.memory=32Mi。这两项是实测读数。

配套的实验模板给 web-a 配的是 CPU requests=10m、memory requests=16Mi，CPU limits=100m、memory limits=32Mi，本课 lab 的清单里也是这些值。requests 小于 limits，所以是 Burstable QoS，落在这里的 burstable Pod slice 下面。

pids.current=7 是当时的任务数，pids.max=1644765 是这个容器 cgroup 当时的读数。CPU 和内存的 limits 管不到 PID，单看这个 pids.max，也看不出节点的全局配置。PID 限额从哪来，要去看各层 cgroup、kubelet 的 podPidsLimit 和节点配置。

证据说明：公开实验观察 k8s-cri-task-cgroup 第 3 步，采于 2026-12-15。cgroup v2 层级、cpu.max、memory.max、pids.max 和 pids.current 都是保存下来的实测值。containerd metadata 没有单独采，这里只保留已有的对象关联。

</details>

<a id="步骤-4状态回报与故障分层"></a>

## 步骤 4：节点上的状态，怎么变成 kubectl 看到的 status

把容器状态、Pod 条件和事件的来源对照着看，分清节点上已经发生了什么，API 最近一次收到的回报又是什么。

### 操作

```bash
kubectl -n atlas-lab describe pod web-a
kubectl -n atlas-lab get pod web-a -o jsonpath='{.status.conditions}'
kubectl -n atlas-lab get events --field-selector involvedObject.name=web-a
```

<details>
<summary>看输出与解释</summary>

```text
Conditions: PodScheduled=True, Initialized=True, Ready=True, ContainersReady=True
Events: Scheduled（调度器）→ Pulled/Created/Started（kubelet）
（教学推演样例）
```

Scheduled 来自调度器，Pulled、Created、Started 来自 kubelet，Ready 和 ContainersReady 是 API 里显示的条件。一个旧的 Running 证明不了进程此刻还活着。

kubelet 靠 PLEG 感知容器变化，生成事件交给 pod worker。SyncPod 拿期望和当前状态比，经 CRI 去执行动作，状态管理器再把容器状态、Pod IP 和条件回报给 API Server。v1.34.0 通用 PLEG 每 1 秒 relist 一次，健康阈值是 3 分钟，Evented PLEG 的时序见深读。

排查时先看有没有绑定。没绑定查调度，绑了没起来查 kubelet 事件和 CRI，反复退出查 lastState 和退避，节点失联查 Lease 和 NodeReady。静态 Pod 来自本地 manifest，API 里那个是只读的 mirror Pod 投影，删了投影，节点上的静态 Pod 还在。

</details>

<details>
<summary>补充说明</summary>

这组条件和事件是教学推演。

</details>

<a id="步骤-5清理后回读运行残留与元数据分开看"></a>

## 步骤 5：清理以后，进程和元数据各走到哪一步

删掉 API 对象后，分别去看本次的 task、cgroup 和 CRI 记录，看运行资源和异步清理的元数据各自清到了哪一步。

### 操作

```bash
# 实验脚本清理后，节点侧只读复核：
# ctr tasks ls 中本次 task、/sys/fs/cgroup 中本次路径、crictl 中本次 sandbox/container
```

<details>
<summary>看输出与解释</summary>

```text
{
  "ownTaskRemaining": 0,
  "ownCgroupRemaining": false,
  "allAttemptSandboxesRemaining": 0,
  "allAttemptContainerMetadataRemaining": 0
}
```

清理后 ownTaskRemaining=0、ownCgroupRemaining=false，本次的进程任务和 cgroup 都没了。稍后再看，allAttemptSandboxesRemaining 和 allAttemptContainerMetadataRemaining 也都是 0。

已停止容器的 CRI 元数据可能要等 kubelet 异步 GC 才消失。进程和 cgroup 还在，跟已停止对象的记录还在，是两种不一样的残留，要按对象身份和采样时间分开判断。Namespace 没了，不代表这些都清干净了。

证据说明：公开实验观察 k8s-cri-task-cgroup 第 4 步，采于 2026-12-15。本实验的 Namespace 精确清理后，只读复核看到 task、cgroup，以及所有尝试对应的 sandbox 和容器元数据最终都归零。

</details>

<details>
<summary>补充说明</summary>

这是同一次实验保存下来的清理观察。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="syncpod期望与当前的差异计算"></a>

### SyncPod 怎么把期望交给运行时

kubelet 调谐的入口是 SyncPod（v1.34.0 pkg/kubelet/kubelet.go 第 1899 行），它拿到 Pod 的期望对象、mirror Pod，以及来自 PLEG 或缓存的 podStatus。先处理终止、静态 Pod 这类状态和前置工作，再把容器同步交给运行时管理器。当前 sandbox 不就绪就重建，镜像不在就先拉，然后才创建、启动容器。

容器启动可以顺着 startContainer 往下看（v1.34.0 pkg/kubelet/kuberuntime/kuberuntime\_container.go 第 199 行），拉镜像、生成配置，再经 CRI 的 CreateContainer、StartContainer 启动。再往下，containerd 的 RunPodSandbox（v1.7.29 pkg/cri/server/sandbox\_run.go 第 59 行）负责建立并启动 Pod 级的 sandbox。

SyncPod 为什么要接一个 podStatus 进来，而不是每次调谐自己去查一遍运行时？因为 PLEG 这些采集路径维护着缓存，调谐直接复用拿到的状态，省掉重复查询。代价是 API、缓存和容器状态各有各的采样时间，排查时要按对象和时间分开看。

同一个 Pod 的动作由 pod worker 串行处理，免得并发更新互相穿插，不同的 Pod 可以并行。kubelet 用自己的客户端证书向 API Server 写回本节点 Pod 的状态，能碰哪些对象、做哪些动作，由 Node 授权器等规则限定。

<a id="pleg状态回报与静态-pod-的例外"></a>

### 容器退了，API 为什么可能还没跟上

PLEG 全称 Pod Lifecycle Event Generator，让 kubelet 知道容器生命周期起了变化。v1.34.0 通用 PLEG 的 genericPlegRelistPeriod 是 1 秒（kubelet.go 第 206 行），健康检查阈值 3 分钟。Evented PLEG 以 CRI 事件为主，relist 周期 300 秒，阈值 10 分钟（第 210–211 行）。集群开了 Evented PLEG 的话，状态延迟就不能都拿 1 秒轮询来解释。

relist 发现容器起来或退出，就生成事件，触发对应 Pod 的调谐。节点上的执行结果还要经状态管理器写回 API Server，kubectl 才读得到，中间可能差几秒，回报失败时旧值还会留得更久。状态是哪次采样得来的，和进程现在活不活着，是两个问题。

节点心跳还包括 Node .status 的更新，以及 kube-node-lease 命名空间里的 Lease。node-status-update-frequency 默认 10 秒，节点失联后的具体行为在 node-pressure 课里讲。这些心跳和容器状态回报有关系，但不是同一个字段。

静态 Pod 不经过调度绑定，来自节点本地的 manifest 目录。kubelet 把它起起来，再建一个 mirror Pod 给 API 那边看。删了 mirror Pod，投影会重建，要真正去掉静态 Pod 得去处理本地 manifest，这是节点侧的操作。

有人想改静态 Pod，就去 patch mirror Pod，结果修改可能被拒，也可能被覆盖回去。容器退出也不等于 Pod 被删，restartPolicy=Always 时，kubelet 可以在原 Pod 里把容器重新拉起来，Pod UID 不变。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| API Server | 这条状态是什么时候采的 |
| kubelet | 当前状态怎么和期望比 |
| PLEG | 谁发现了容器的变化 |
| CRI（containerd） | 用哪个 ID 对同一个容器 |
| shim 与容器进程 | 哪个进程属于这个容器 |
| cgroup | 限额写在哪一层 cgroup |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

Pod 一直显示 Running，应用却不响应，restartCount 还在往上涨。要解释这些重启，先读哪组信息最直接？

1. 先查节点是否有 MemoryPressure 等压力条件
2. 查 Service 端点是否已移除这个 Pod
3. 查镜像仓库是否限流，造成拉取失败或超时
4. 查容器 lastState 和 kubelet 事件

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

先看 lastState.terminated 的 reason、exitCode，再看 kubelet 的 BackOff、Unhealthy 这些事件，分清是 OOMKilled、普通退出，还是探针触发的终止。137 常跟被杀有关，但光凭退出码定不了 OOM，要有 reason 和别的证据配合。

想到节点压力的人，是把驱逐和重启混在了一起。节点压力会引起驱逐，但驱逐不会让原 Pod 里的 restartCount 往上涨，要看 Evicted、Pod 终态和节点条件。端点变化只解释流量资格，说明不了容器为什么重启。镜像拉取失败一般表现为 ErrImagePull/ImagePullBackOff，得有对应事件。先拿到退出和重启的直接证据，再顺着原因往外查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

API 里还显示在跑，节点上的容器就一定还在吗？

同一个 Pod UID、一个业务容器，容器之前已经报过运行。观察窗口内不重启、不替换，API 这边只比容器状态字段。变的只有两样：节点上的容器退没退出，最新状态能不能报上去。

| 组别 | 节点上的容器 | 最新状态回报 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍在运行 | 已同步最新状态 | 节点仍运行，API 也显示运行 | 节点上的现状已经报上去了，这次采样两边一致。这只说明容器还在跑，业务请求通不通还得另验。 | 用同一个容器 ID 去对 CRI 状态、task PID 和 API 的 containerStatuses，各自的采样时间也记下来。 |
| B | 仍在运行 | 回报中断 | 节点仍运行，API 留着旧运行态 | 回报断了，但进程没因此停。API 里的旧值碰巧和节点眼下一致，看不出回报还正不正常。 | 节点进程、CRI 采样时间和 kubelet 的上报错误一起查，光看 API 的运行字段不够。 |
| C | 已经退出 | 已同步最新状态 | 节点已退出，API 已显示终止 | kubelet 已经发现退出，也报上去了。这个窗口内设定不重启，所以 API 能看到终止状态。 | 用同一个容器 ID 对 CRI 的退出时间、退出码和 API 的 terminated 字段。 |
| D | 已经退出 | 回报中断 | 节点已退出，API 还显示运行 | 退出还没报上去，旧的运行态盖住了节点上的变化。旧的容器状态也好，Pod phase 也好，都证明不了进程此刻还活着。 | 把节点上 CRI 的退出记录和 API 的容器状态放在一起，再找同一时段 kubelet 的上报失败记录。 |

</details>

## 独立复现与预检

用可丢弃的测试集群，kubectl 要有权限建临时 Namespace atlas-kubelet 和 Pod。节点上已经缓存了 busybox:1.36.1 或等价镜像。crictl/ctr 观察是可选的，只在获准登录的实验节点上做，全程只读，默认实验不需要宿主权限。Namespace 必须由本课独占创建。碰到这几种情况就先停下：同名 Namespace 不归本课，镜像拉不到，准入拒绝，或者 65 秒还没 Ready。弄清归属以后再清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-kubelet
kubectl -n atlas-kubelet apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: web-a
  labels: {app: web}
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","printf '%s\n' atlas-web-a > /work/index.html; exec httpd -f -p 8080 -h /work"]
    ports: [{containerPort: 8080}]
    resources:
      requests: {cpu: 10m, memory: 16Mi}
      limits: {cpu: 100m, memory: 32Mi}
    volumeMounts: [{name: work, mountPath: /work}]
  volumes: [{name: work, emptyDir: {sizeLimit: 1Mi}}]
EOF
kubectl -n atlas-kubelet wait --for=condition=Ready pod/web-a --timeout=65s
kubectl -n atlas-kubelet get pod web-a -o jsonpath='{.metadata.uid} {.status.containerStatuses[0].containerID} {.status.qosClass}'
kubectl -n atlas-kubelet describe pod web-a
kubectl -n atlas-kubelet exec web-a -- wget -T 2 -q -O - http://127.0.0.1:8080/
# 可选（仅获授权的实验节点，只读）：crictl inspect <container-id>；crictl inspectp <sandbox-id>；ctr -n k8s.io tasks ls；读取本次容器 /proc/<pid>/cgroup 与 cpu.max、memory.max
```

预期与验证：应看到 Pod Ready、qosClass=Burstable。用本课的 containerd 环境时，containerID 形如 containerd://&lt;id&gt;，describe 里能看到 Scheduled、Pulled、Created、Started，容器里自己请求一次会返回 atlas-web-a。获准做节点侧观察后，可以看到 Pod UID 和 CRI 标签一致、containerID 和 sandboxID 不同，cpu.max 是 10000 100000，memory.max 是 33554432。换了运行时或节点配置，值要结合环境记录来看，不能直接套这个样本。


## 清理

先看清 atlas-kubelet 只归本课，再执行 kubectl delete namespace atlas-kubelet --wait=true，然后执行 kubectl get namespace atlas-kubelet --ignore-not-found，应当没有输出。节点侧观察只读，不建额外对象。做过可选观察的话，清理后再只读看一眼本次的 task 和 cgroup 路径是不是没了，CRI 里已停止对象的元数据要考虑异步 GC，单独记录。

## 关联实测

- [版本命令分别问到了谁](observation-linux-runtime-versions.md)：本组未创建 containerd 任务或命名空间，也未验证 CRI、kubelet 与应用生命周期。客户端和服务端版本一致，只能用于版本与接口对照。
- [从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。此项只在实验所在节点获得授权后只读执行，普通集群实验不要求宿主权限。containerd metadata 未单独采集，CRI 返回 status.id 的显式比较也未单独归档，只展示已保存的关联关系。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：步骤 1–3 和步骤 5 来自公开实验观察《从 Pod UID 追到节点进程与限额》（k8s-cri-task-cgroup），事实日期为 2026-12-15。对象关联、task PID 一致性和 cgroup 数值为实测值，真实 Namespace、地址、UID、容器 ID 与进程身份已省略。节点侧检查在该实验节点获授权后只读执行。

步骤 4 的事件与条件为教学推演，PLEG 周期依据 v1.34.0 源码。shim 参数关联只描述 containerd 1.7.29 的本次样本，不推广到所有运行时。实验 Pod 经 API 直接创建，不是静态 Pod，静态 Pod 部分仅解释机制。containerd metadata 没有单独采集，不据现有投影补造其他观察。

内容修订：1。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点可丢弃测试集群

- [Kubernetes 文档：容器运行时接口（CRI）](<https://kubernetes.io/docs/concepts/architecture/cri/>)
- [Kubernetes 文档：节点](<https://kubernetes.io/docs/concepts/architecture/nodes/>)
- [Kubernetes 文档：静态 Pod](<https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/>)
- [v1.34.0 源码：kubelet SyncPod](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/kubelet/kubelet.go#L1899>)
- [v1.34.0 源码：容器创建 startContainer](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/kubelet/kuberuntime/kuberuntime_container.go#L199>)
- [containerd v1.7.29 源码：RunPodSandbox](<https://github.com/containerd/containerd/blob/v1.7.29/pkg/cri/server/sandbox_run.go#L59>)

</details>

## 关联课程与演练

- [业务容器重启了，Pod 的 IP 为什么没变？](cri-sandbox.md)
- [容器配置查得到，Task 列表里却没有它](shim-task.md)
- [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)
- [apply 成功后，Pod 还在等谁？](pod-journey.md)
- [刚报完创建超时，容器名又说被占了](cri-timeout.md)

上一篇：[Pod 一直 Pending，先看它绑没绑上节点](scheduler.md) · 下一篇：[删掉一个 ready 文件，哪些状态会跟着变](probes.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
