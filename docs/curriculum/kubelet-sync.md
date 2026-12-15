<a id="kubelet-调谐"></a>

# 沿着 Pod UID 找到节点上的进程

把 API 中的 Pod 与节点上的 sandbox、业务容器、task 和 cgroup 逐一关联。读完实际限额，再看 kubelet 如何感知退出、执行调谐并回报状态。

## 本课问题

API 里看到一个 Running Pod，怎样确认节点上哪个进程属于它，CPU 和内存限额又在哪里？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/kubelet-sync) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1从-pod-uid-关联到-cri-对象"></a>

## 步骤 1：用 Pod UID 核对容器和 sandbox

把 API 中的 Pod UID 与节点 CRI 检查结果放在一起，核对标签和元数据怎样关联，确认后续该查哪些对象。

### 先预测

检查同一个 Pod 的 CRI sandbox 与业务容器。两者的 ID 应是什么关系？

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

两个 Matches 字段都是 true，说明 API Pod UID 分别与业务容器标签、sandbox 元数据关联上了。containerIDEqualsSandboxID=false 则说明容器与 sandbox 是不同的 CRI 对象，它们的 ID 也不等于 Pod UID。

本样本的 sandbox 先持有 Pod 网络命名空间，业务容器再加入其中。关联依赖标签和元数据，不能把几种 ID 当成同一个值。这里展示实测字段投影，真实 ID 已省略，节点侧命令只检查已确认属于本实验的对象。

答案：第 1 项。

RunPodSandbox 先建立 Pod 级 sandbox，CreateContainer 再建立业务容器并加入相应环境。实测 containerIDEqualsSandboxID=false，两个 CRI 对象并不合一。可分别用 crictl inspect 与 inspectp 读取自己的对象核对。VM 类 sandbox 等运行时实现会不同，但不应因此混淆 CRI 对象身份。

Pod UID 通过标签和元数据关联到 CRI 对象，数值不需要相等，标签缺失时要另查关联信息。PID 是进程身份，用于定位 /proc 和 cgroup，也不是容器 ID。后一步会用 task PID 与容器宿主 PID 的一致性，把进程再接到这组对象上。

证据说明：公开实验观察 k8s-cri-task-cgroup 第 1 步，采于 2026-12-15。环境为 Kubernetes v1.34.10、containerd 1.7.29。节点检查已在该实验节点获授权后只读执行，普通集群实验不要求宿主权限。

</details>

<a id="步骤-2从容器-id-关联到-task-与-shim"></a>

## 步骤 2：从容器 ID 找到 task PID 和父进程

找到对应 task，再核对它的 PID 与父进程，才能继续沿 /proc 查到这个容器实际使用的 cgroup。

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

taskStatus=RUNNING，taskPIDEqualsContainerPID=true，说明匹配到的 containerd task 正在运行，task PID 与 CRI 返回的容器宿主 PID 相同。podContainerIDEqualsMatchedTaskID=true 则把 API 里的容器 ID 关联到了这条 task。

这个样本的父进程为 containerd-shim-runc-v2，参数匹配 sandbox ID，不匹配业务容器 ID。它描述的是 containerd 1.7.29 的这次观察，不能据此认为每个容器都有独立 shim，或所有运行时都使用相同父进程结构。真实进程身份已省略。

证据说明：公开实验观察 k8s-cri-task-cgroup 第 2 步，采于 2026-12-15。task 状态、PID 一致性和 shim 参数关联均为实测值，只展示本次匹配对象的字段。

</details>

<a id="步骤-3读-cgroup-限额对应-requests-与-limits"></a>

## 步骤 3：把 API 的 limits 对到 cgroup 文件

读完容器身份，再读它自己的 cpu.max、memory.max 和 PID 读数，把 API 资源配置与内核实际限制对应起来。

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

cpu.max 的 10000 100000 表示每 100 ms 周期最多获得 10 ms CPU 时间，即 0.1 核，对应 limits.cpu=100m。memory.max=33554432 是 32 MiB，对应 limits.memory=32Mi。这两项是实测读数。

配套实验模板给 web-a 配置了 CPU requests=10m、memory requests=16Mi，以及 CPU limits=100m、memory limits=32Mi，本课 lab 的清单也列出了这些值。requests 小于 limits，对应 Burstable QoS 和这里的 burstable Pod slice。

pids.current=7 记录当时任务数，pids.max=1644765 是这次容器 cgroup 的读数。CPU 和内存 limits 不定义 PID 限额，单看这个 pids.max 也无法推断节点的全局配置。要判断 PID 限额来自哪里，还需核对各层 cgroup、kubelet 的 podPidsLimit 与节点配置。

证据说明：公开实验观察 k8s-cri-task-cgroup 第 3 步，采于 2026-12-15。cgroup v2 层级、cpu.max、memory.max、pids.max 与 pids.current 均为保存的实测值。containerd metadata 没有单独采集，这里仅保留已有的对象关联。

</details>

<a id="步骤-4状态回报与故障分层"></a>

## 步骤 4：节点状态怎样变成 kubectl 看到的 status

对照容器状态、Pod 条件和事件来源，区分节点已经发生的变化，以及 API 里最近一次收到的回报。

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

这组条件与事件是教学推演。Scheduled 来自调度器，Pulled、Created、Started 来自 kubelet，Ready 与 ContainersReady 是 API 中显示的条件。不能仅由旧的 Running 状态证明进程此刻仍存活。

kubelet 的 PLEG 感知容器变化，生成事件交给 pod worker。SyncPod 根据期望与当前状态经 CRI 执行动作，状态管理器再把容器状态、Pod IP 与条件回报 API Server。v1.34.0 通用 PLEG 的 relist 周期为 1 秒，健康阈值为 3 分钟，Evented PLEG 的时序另见深读。

排查时先看绑定：未绑定查调度，已绑定未启动查 kubelet 事件与 CRI，反复退出查 lastState 和退避，节点失联查 Lease 与 NodeReady。静态 Pod 来自本地 manifest，API 里是只读 mirror Pod 投影，删掉投影不会移除节点上的静态 Pod。

</details>

<a id="步骤-5清理后回读运行残留与元数据分开看"></a>

## 步骤 5：清理之后，再查进程和元数据

删除 API 对象之后，分别核对本次 task、cgroup 和 CRI 记录，确认运行资源与异步清理的元数据各自到了哪一步。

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

清理后，ownTaskRemaining=0、ownCgroupRemaining=false，说明本次进程任务和 cgroup 已消失。稍后的复核中，allAttemptSandboxesRemaining 与 allAttemptContainerMetadataRemaining 也都为 0。这里是同一实验保存的清理观察。

已停止容器的 CRI 元数据可能等 kubelet 异步 GC 才消失。进程、cgroup 仍在运行与已停止对象的记录尚在，不是同一种残留，需按对象身份和采样时刻分别判断，不能只看 Namespace 已不存在。

证据说明：公开实验观察 k8s-cri-task-cgroup 第 4 步，采于 2026-12-15。本实验 Namespace 精确清理后，只读复核确认 task、cgroup，以及全部尝试对应的 sandbox 和容器元数据最终归零。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="syncpod期望与当前的差异计算"></a>

### SyncPod 如何把期望交给运行时

kubelet 的调谐入口是 SyncPod（v1.34.0 pkg/kubelet/kubelet.go 第 1899 行），接收 Pod 期望对象、mirror Pod，以及来自 PLEG 或缓存的 podStatus。它处理终止、静态 Pod 等状态与前置工作，再把容器同步交给运行时管理器：当前 sandbox 不就绪时需要重建，所需镜像不存在时先拉取，随后才创建和启动容器。

容器启动过程可沿 startContainer 查看（v1.34.0 pkg/kubelet/kuberuntime/kuberuntime\_container.go 第 199 行）：拉取镜像、生成配置，再经 CRI CreateContainer、StartContainer 启动。更下面的 containerd RunPodSandbox（v1.7.29 pkg/cri/server/sandbox\_run.go 第 59 行）负责建立并启动 Pod 级 sandbox。

为什么 SyncPod 接收 podStatus，不在每次调谐时自行查询所有运行时状态？PLEG 等状态采集路径维护缓存，调谐复用已获取的状态，减少重复查询。API、缓存与容器状态各有采样时刻，排查时应按对象和时间分别核对。

同一个 Pod 的动作由 pod worker 串行处理，避免并发更新交错，不同 Pod 可以并行。kubelet 使用自己的客户端证书向 API Server 写回本节点 Pod 状态，Node 授权器等规则限定它可访问的对象与动作。

<a id="pleg状态回报与静态-pod-的例外"></a>

### 容器退出后，节点和 API 为什么可能暂时不同步

PLEG 是 Pod Lifecycle Event Generator，负责让 kubelet 感知容器生命周期变化。v1.34.0 通用 PLEG 的 genericPlegRelistPeriod 为 1 秒（kubelet.go 第 206 行），健康检查阈值为 3 分钟。Evented PLEG 以 CRI 事件为主，relist 周期为 300 秒，阈值为 10 分钟（第 210–211 行）。不能在使用 Evented PLEG 的集群里，仅按 1 秒轮询来解释所有状态延迟。

relist 发现容器产生或退出后生成事件，触发对应 Pod 的调谐。节点上的执行结果还要经状态管理器写回 API Server，kubectl 才能读到，期间可能有秒级延迟，回报失败时也可能保留更久的旧值。状态来自哪次采样，与进程现在是否存活，需要分别核对。

节点心跳还包括 Node .status 更新和 kube-node-lease 命名空间里的 Lease。node-status-update-frequency 默认值为 10 秒，具体节点失联行为见 node-pressure 课。这些心跳与容器状态回报有关联，但不是同一个字段。

静态 Pod 绕过调度绑定，来自节点本地 manifest 目录。kubelet 启动它，再建立 mirror Pod 供 API 侧查看。删除 mirror Pod 后投影会重建，真正移除静态 Pod 需要处理本地 manifest，属于节点侧操作。

不要把 patch mirror Pod 当成修改静态 Pod 的方法，修改可能被拒绝或覆盖。也不要把容器退出当成 Pod 删除：restartPolicy=Always 时，kubelet 可以在原 Pod 中重新启动容器，Pod UID 不变。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| API Server | 这条状态何时采样 |
| kubelet | 当前状态怎样与期望比较 |
| PLEG | 谁感知了容器变化 |
| CRI（containerd） | 用哪个 ID 核对同一容器 |
| shim 与容器进程 | 哪个进程属于这个容器 |
| cgroup | 限额写在哪一层 cgroup |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

Pod 仍显示 Running，应用没有响应，restartCount 还在增长。先读哪组信息最能解释这些重启？

1. 先查节点是否有 MemoryPressure 等压力条件
2. 查 Service 端点是否已移除这个 Pod
3. 查镜像仓库是否限流，造成拉取失败或超时
4. 查容器 lastState 和 kubelet 事件

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

先看 lastState.terminated 的 reason、exitCode，以及 kubelet 的 BackOff、Unhealthy 等事件，区分 OOMKilled、普通退出和探针触发的终止。137 常与被杀死有关，但不能只凭退出码就判定 OOM，需要 reason 与其他证据配合。

节点压力可引起驱逐，但驱逐不是原 Pod 内 restartCount 增长的同义词，应结合 Evicted、Pod 终态与节点条件另查。端点变化能解释流量资格，不能单独说明容器为什么重启。镜像拉取失败则常见 ErrImagePull/ImagePullBackOff，需要相应事件支持。这里优先拿到退出与重启的直接证据，再沿原因扩展检查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

API 仍显示运行，节点上的容器一定还在吗？

这个模型固定同一 Pod UID 和一个业务容器，容器此前已上报运行。观察窗口内不重启、不替换，API 仅比较容器状态字段。只改变节点容器是否退出，以及最新状态能否回报。

| 组别 | 节点上的容器 | 最新状态回报 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍在运行 | 已同步最新状态 | 节点仍运行，API 也显示运行 | 当前节点事实已经回报，两处在本次采样中一致。它只说明这个容器仍运行，不能代替业务请求验证。 | 用同一容器 ID 核对 CRI 状态、task PID 与 API containerStatuses，并记录各自采样时间。 |
| B | 仍在运行 | 回报中断 | 节点仍运行，API 留着旧运行态 | 回报中断没有使这个已运行进程停止。API 保留的旧值恰好与此刻节点一致，但看不出回报是否仍正常。 | 同时查节点进程、CRI 采样时间和 kubelet 上报错误，不能只看 API 的运行字段。 |
| C | 已经退出 | 已同步最新状态 | 节点已退出，API 已显示终止 | kubelet 已感知退出并成功回报。模型固定此窗口内不重启，因此 API 可见终止状态。 | 核对同一容器 ID 的 CRI 退出时间、退出码和 API terminated 字段。 |
| D | 已经退出 | 回报中断 | 节点已退出，API 还显示运行 | 退出尚未成功回报，旧运行态遮住了节点变化。旧容器状态或 Pod phase 都不能证明进程此刻存活。 | 把节点 CRI 退出记录与 API 容器状态放在一起，再查同一时段 kubelet 的上报失败记录。 |

</details>

## 独立复现与预检

使用可丢弃测试集群，kubectl 需获准创建临时 Namespace atlas-kubelet 和 Pod。节点已有 busybox:1.36.1 或等价镜像缓存。crictl/ctr 观察是可选项，只在获准登录的实验节点执行，且全程只读，默认实验不要求宿主权限。先确认 Namespace 为本课独占创建。同名 Namespace 不属于本课、镜像不可用、准入拒绝，或 65 秒未 Ready 时停止，核对归属后清理。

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

预期与验证：应看到 Pod Ready、qosClass=Burstable。使用本课 containerd 环境时，containerID 形如 containerd://&lt;id&gt;，describe 中可追踪 Scheduled、Pulled、Created、Started，容器内自请求返回 atlas-web-a。获准执行节点侧观察后，可核对 Pod UID 与 CRI 标签一致、containerID 不同于 sandboxID，cpu.max 为 10000 100000、memory.max 为 33554432。其他运行时或节点配置下的值，应结合环境记录核对，不能直接套用这个样本。


## 清理

先确认 atlas-kubelet 只属于本课，再执行 kubectl delete namespace atlas-kubelet --wait=true，然后执行 kubectl get namespace atlas-kubelet --ignore-not-found，确认没有输出。节点侧观察只读，不创建额外对象。执行过可选观察时，清理后继续只读核对本次 task 与 cgroup 路径已消失，CRI 已停止对象的元数据则结合异步 GC 分开记录。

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

- [先有 sandbox，再启动业务容器](cri-sandbox.md)
- [沿 Task PID 找到父 shim](shim-task.md)
- [机器有空闲 CPU，任务却在等配额](cpu-quota.md)
- [apply 成功后，Pod 还在等谁？](pod-journey.md)
- [刚报完创建超时，容器名又说被占了](cri-timeout.md)

上一篇：[给 Pod 换一个选节点条件](scheduler.md) · 下一篇：[一个 ready 文件，三处状态](probes.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
