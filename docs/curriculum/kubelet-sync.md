# kubelet 调谐

从 Pod 的 API 身份追到节点上的 sandbox、task 与 cgroup，理解 kubelet 如何用 PLEG 感知容器变化、经 CRI 调谐期望状态，并把状态回报给 API Server。

从 API 对象到请求成功 · 第 6 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/kubelet-sync) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| API Server | 状态来自哪个采样时刻 |
| kubelet | 期望与当前如何对齐 |
| PLEG | 如何获知容器变化 |
| CRI（containerd） | 用哪个标识关联对象 |
| shim 与容器进程 | 进程对应哪个容器 |
| cgroup | 限制属于哪层对象 |

## 本课问题

一个 Pod 的 API 身份如何关联到节点上的进程与资源限制？

## 步骤 1：从 Pod UID 关联到 CRI 对象

API 里的 Pod 与节点上的容器是两套身份。先用 Pod UID 把两者对上，才能谈调谐。

### 先预测

先预测：同一个 Pod 的 sandbox ID 与业务容器 ID 是什么关系？

1. 不同对象，业务容器加入先创建的 sandbox
2. 同一个 ID，CRI 用一个 sandbox 对象表示整个 Pod
3. sandbox ID 就是 Pod UID，只是同一身份的两个名字
4. 业务容器 ID 是节点上 pause 进程的 PID

### 操作

```bash
kubectl -n atlas-lab get pod web-a -o json
# 以下节点侧命令仅在获准登录实验节点时执行（只读）：
crictl --timeout 5s inspect <own-container-id>
crictl --timeout 5s inspectp <own-sandbox-id>
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
{
  "containerState": "CONTAINER_RUNNING",
  "sandboxState": "SANDBOX_READY",
  "podUIDMatchesContainerLabel": true,
  "podUIDMatchesSandboxMetadata": true,
  "containerIDEqualsSandboxID": false
}
```

kubelet 创建容器时把 Pod UID 写进 CRI 标签与 sandbox 元数据，这是两套身份的关联键。sandbox 与业务容器是不同对象：sandbox 持有 Pod 的网络命名空间，业务容器加入其中；containerID 不等于 sandboxID，也不等于 Pod UID。输出为实测投影，真实 ID 已省略。

答案：第 1 项。

CRI 的 RunPodSandbox 先创建 Pod 级 sandbox 并持有网络命名空间，CreateContainer 再创建业务容器加入其中，两者 ID 不同，实测 containerIDEqualsSandboxID=false。如何推翻其他选项：B 用 crictl inspect 与 inspectp 返回的不同 id 证伪；某些运行时（如 VM 类 sandbox）实现差异更大，但 CRI 对象分离一致。C 用 kubectl get pod 的 metadata.uid 与 CRI id 对比证伪，UID 通过标签关联而非相等；当标签缺失时关联会断，那是另一类故障。D 混淆进程身份与对象身份，PID 可用于定位 /proc 与 cgroup，但不是容器 ID；在 containerd 样本中 task PID 与容器宿主 PID 一致，这恰好用 PID 把两层连起来而不是等同。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-cri-task-cgroup 第 1 步；Kubernetes v1.34.10、containerd 1.7.29。节点侧只读检查在实验所在节点获授权后执行，普通集群实验不要求宿主权限。

</details>

## 步骤 2：从容器 ID 关联到 task 与 shim

容器最终是节点上的进程。确认 task PID 与宿主进程一致，才能用 /proc 与 cgroup 继续追查。

### 操作

```bash
# 节点侧只读，仅在获授权时执行：
ctr -n k8s.io tasks ls
# 仅投影本次容器对应的行，读取 /proc/<own-pid>/status 与父进程 cmdline
```

<details>
<summary>展开观察、解释与预测答案</summary>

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

containerd 用 task 表示运行中的容器进程，task PID 与 CRI 返回的容器宿主 PID 一致。本样本中父进程是 containerd-shim-runc-v2，其参数标识 sandbox ID 而非业务容器 ID。这是 containerd 1.7.29 的实测样本，不能推广为『每个容器都有独立 shim』或所有运行时的行为。输出为实测投影。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-cri-task-cgroup 第 2 步；task 状态、PID 一致性与 shim 参数关联为实测值，进程身份已省略。

</details>

## 步骤 3：读 cgroup 限额，对应 requests 与 limits

资源限额最终落在 cgroup 文件上。把 API 字段与内核数值对上，才能解释限流与 OOM。

### 操作

```bash
# 节点侧只读，仅在获授权时执行：
# 读取本次容器 /proc/<own-pid>/cgroup 与对应 cgroup v2 文件
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
{
  "hierarchy": "cgroup v2 / kubepods.slice / burstable Pod slice / container scope",
  "cpu.max": "10000 100000",
  "memory.max": "33554432",
  "pids.max": "1644765",
  "pids.current": "7"
}
```

cpu.max 的 10000/100000 表示每 100 ms 周期最多运行 10 ms，即 0.1 核，对应 limits.cpu=100m；memory.max 33554432 字节即 32 MiB，对应 limits.memory=32Mi。该 Pod requests 小于 limits，QoS 为 Burstable，所以落在 burstable Pod slice。pids.max 是节点继承值，实验没有施加每 Pod 64 PID 之类的限额，不能把 CPU/内存 limits 推断为 PID 限额。数值为实测。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-cri-task-cgroup 第 3 步；cgroup v2 层级与 cpu.max、memory.max、pids.max/current 为实测值。containerd metadata 未单独采集，只展示已保存的关联关系。

</details>

## 步骤 4：状态回报与故障分层

节点侧的事实要回到 API 对象才能被值班看到。理解回报路径，才能把故障定位到正确的层。

### 操作

```bash
kubectl -n atlas-lab describe pod web-a
kubectl -n atlas-lab get pod web-a -o jsonpath='{.status.conditions}'
kubectl -n atlas-lab get events --field-selector involvedObject.name=web-a
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Conditions: PodScheduled=True, Initialized=True, Ready=True, ContainersReady=True
Events: Scheduled（调度器）→ Pulled/Created/Started（kubelet）
（教学推演样例）
```

kubelet 的 PLEG 周期性 relist 容器状态（v1.34.0 通用 PLEG 为 1 秒，阈值 3 分钟），变化生成事件交给 pod worker，SyncPod 计算期望与当前差异并经 CRI 执行；状态管理器再把容器状态、Pod IP 与条件写回 API Server。故障分层：未绑定查调度器，已绑定未启动查 kubelet 事件与 CRI，容器反复退出查 lastState 与退避，节点失联查租约与 NodeReady。静态 Pod 是例外：kubelet 从本地 manifest 目录直接启动，API 中只有只读的 mirror Pod 投影，删除 mirror Pod 不会删除静态 Pod。本步输出为教学推演。

</details>

## 步骤 5：清理后回读：运行残留与元数据分开看

实验结束要证明节点上的进程与资源限制真的消失，而不是只看 API 对象没了。

### 操作

```bash
# 实验脚本清理后，节点侧只读复核：
# ctr tasks ls 中本次 task、/sys/fs/cgroup 中本次路径、crictl 中本次 sandbox/container
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
{
  "ownTaskRemaining": 0,
  "ownCgroupRemaining": false,
  "allAttemptSandboxesRemaining": 0,
  "allAttemptContainerMetadataRemaining": 0
}
```

Namespace 精确删除后，本次 task 与 cgroup 归零；CRI 中已停止容器的元数据可能由 kubelet 异步 GC，稍后的只读复核也归零。区分运行残留（进程、cgroup）与元数据残留（CRI 记录）能避免把 GC 延迟误判为清理失败。输出为实测投影。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-cri-task-cgroup 第 4 步；清理后 task、cgroup 与 CRI 元数据归零为实测值。

</details>

## 原理深读

### SyncPod：期望与当前的差异计算

kubelet 调谐入口是 SyncPod（v1.34.0 pkg/kubelet/kubelet.go 第 1899 行），输入是 Pod 期望对象、mirror Pod 与来自 PLEG/缓存的 podStatus。它先处理终止与静态 Pod 分支，再计算需要创建或杀掉的容器：sandbox 不就绪时先重建 sandbox，容器镜像缺失时先拉取。

容器创建走 startContainer（v1.34.0 pkg/kubelet/kuberuntime/kuberuntime\_container.go 第 199 行）：拉镜像、生成容器配置、经 CRI CreateContainer 与 StartContainer 启动。

CRI 之下，containerd 的 RunPodSandbox（v1.7.29 pkg/cri/server/sandbox\_run.go 第 59 行）创建并启动 Pod 级 sandbox。源码问题：SyncPod 为什么需要 podStatus 参数而不是自己向运行时查询？答案是状态由 PLEG 统一采集并缓存，调谐读缓存保证多个 Pod 的调谐不重复打运行时，也保证状态视图一致。

每个 Pod 的操作由 pod worker 串行化，同一 Pod 的并发更新不会交错执行；不同 Pod 可以并行。权限边界：kubelet 用自己的客户端证书向 API Server 回报本节点 Pod 状态，Node 授权器限制它只能改本节点对象。

### PLEG、状态回报与静态 Pod 的例外

PLEG（Pod Lifecycle Event Generator）是 kubelet 感知容器变化的来源。v1.34.0 中通用 PLEG 每 1 秒 relist 一次（kubelet.go 第 206 行 genericPlegRelistPeriod），两次 relist 间隔超过 3 分钟阈值会记录不健康；Evented PLEG 以 CRI 事件为主，relist 周期放宽到 300 秒、阈值 10 分钟（第 210–211 行）。

relist 发现容器出生/死亡后生成事件，触发对应 Pod 的 SyncPod，这就是『容器退出后 kubelet 很快知道』的机制。状态回报方向相反：kubelet 把容器状态、Pod IP、条件经 API Server 写回，kubectl 看到的 status 是这条上行链路的产物，存在秒级延迟。

节点心跳有两种：Node .status 更新（node-status-update-frequency 默认 10 秒）与 kube-node-lease 命名空间的 Lease 对象，node-pressure 课展开。

静态 Pod 不走调度与绑定：kubelet 从本地 manifest 目录读取并直接启动，向 API Server 创建 mirror Pod 供只读查看；API 侧删除 mirror Pod 后 kubelet 会重建它，真正删除要改节点上的 manifest 文件。

反例：把 mirror Pod 当作普通 Pod 去 patch（会被拒绝或覆盖）；把容器退出等同于 Pod 删除（restartPolicy=Always 时 kubelet 会重启）；在 Evented PLEG 集群用 1 秒 relist 的预期去判断状态延迟。

## 迁移练习

Pod 处于 Running，但应用无响应，restartCount 持续增长。第一优先查哪里？

1. 先查节点是否有 MemoryPressure 等压力条件
2. 查 Service 端点是否把该 Pod 摘除
3. 查镜像仓库是否限流导致拉取失败或超时
4. 查容器 lastState 与 kubelet 事件

<details>
<summary>展开迁移题答案</summary>

答案：第 4 项。

Pod 已绑定且 restartCount 增长，故障在节点容器层：lastState.terminated 的 exitCode 与 reason 区分 OOMKilled（137）、Error 与探针击杀，kubelet 事件给出 BackOff 与 Unhealthy 记录，这是最有区分度的第一手证据。其他选项何时再考虑：节点压力会导致驱逐，但驱逐是删除 Pod 而不是增加 restartCount，当 Pod 真的消失且事件有 Evicted 时再查压力条件；端点摘除解释流量丢失，不解释容器重启，当症状是不接流量而进程正常时再查；镜像拉取失败表现为 ErrImagePull/ImagePullBackOff，容器根本起不来，与 Running 且重启增长不符，当事件出现 Pull 失败时再查仓库。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

API 中仍在运行，节点进程也还在吗？

单业务容器此前已上报运行。同一 Pod UID，观察窗口内不重启、不替换。API 状态只比较容器状态字段。

| 组别 | 节点容器状态 | 状态回报 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 仍在运行 | 已同步最新状态 | 节点运行，API 显示运行 | 节点事实已同步到 API。两处一致只说明此容器在采样时运行，不保证业务成功。 | 把同一容器 ID 的 CRI 状态、task PID 与 API 的 containerStatuses 对齐时间比较。 |
| B | 仍在运行 | 回报中断 | 节点运行，API 保留旧运行态 | 回报中断不必然停止已运行进程。API 的旧运行态此时恰好仍与节点一致。 | 对照节点进程存活、CRI 采样时间和 kubelet 状态上报错误，不能只读 API 状态。 |
| C | 已经退出 | 已同步最新状态 | 节点退出，API 显示已终止 | 退出已被节点感知并成功上报。本窗口没有重启，API 可见终止状态。 | 核对 CRI 退出时间、退出码与 API 的 terminated 字段，确认属于同一容器 ID。 |
| D | 已经退出 | 回报中断 | 节点退出，API 仍显示运行 | 退出事实未能上报，旧运行态遮住节点变化。Pod phase 或旧状态不能证明进程存活。 | 比对节点 CRI 退出记录与 API 容器状态，并读取同时段 kubelet 上报失败记录。 |

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，允许创建临时 Namespace atlas-kubelet 及其中 Pod；节点缓存 busybox:1.36.1 或等价镜像。节点侧 crictl/ctr 观察为可选项，仅在获准登录实验节点时执行且全程只读；默认实验不要求宿主权限。停止条件：Namespace 非本课所有、镜像不可用、准入拒绝或 65 秒未 Ready 时停止并清理。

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

预期与验证：Pod Ready，qosClass=Burstable，containerID 形如 containerd://&lt;id&gt;；describe 事件按 Scheduled → Pulled → Created → Started；容器内自请求返回 atlas-web-a。可选节点侧观察中 Pod UID 与 CRI 标签一致、containerID 不等于 sandboxID、cpu.max 为 10000 100000、memory.max 为 33554432。

## 清理

kubectl delete namespace atlas-kubelet --wait=true，再 kubectl get namespace atlas-kubelet --ignore-not-found 确认为空。节点侧只读观察不产生写入；若执行了可选观察，清理后复核本次 task 与 cgroup 路径消失。

## 关联实测

- [运行时的 client/server 版本对照](observation-linux-runtime-versions.md)：未创建 containerd 任务或命名空间，未验证 CRI、kubelet 或应用生命周期。版本一致不等同业务链路验收。
- [Pod、sandbox、task 与 cgroup 怎样对应](observation-k8s-cri-task-cgroup.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。 此项仅在实验所在节点获得授权后只读执行；普通集群实验不要求宿主权限。 containerd metadata 未单独采集，CRI 返回 status.id 的显式比较未单独归档；只展示已保存的关联关系。

## 来源

现场实测：步骤 1–3 与步骤 5 来自公开实验观察 k8s-cri-task-cgroup（2026-12-15 现场实测节选），关联关系、task PID 一致性与 cgroup 数值为实测值；真实 Namespace、地址、UID、容器 ID 与进程身份已省略。节点侧检查仅在实验所在节点获授权后只读执行。步骤 4 的事件与条件输出为教学推演；PLEG 周期引自 v1.34.0 源码。shim 参数关联是 containerd 1.7.29 样本，不推广到所有运行时。实验 Pod 由 API 直接创建，不是 kubelet 静态 Pod；静态 Pod 机制为原理说明。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点可丢弃测试集群

- [Kubernetes 文档：容器运行时接口（CRI）](<https://kubernetes.io/docs/concepts/architecture/cri/>)
- [Kubernetes 文档：节点](<https://kubernetes.io/docs/concepts/architecture/nodes/>)
- [Kubernetes 文档：静态 Pod](<https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/>)
- [v1.34.0 源码：kubelet SyncPod](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/kubelet/kubelet.go#L1899>)
- [v1.34.0 源码：容器创建 startContainer](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/kubelet/kuberuntime/kuberuntime_container.go#L199>)
- [containerd v1.7.29 源码：RunPodSandbox](<https://github.com/containerd/containerd/blob/v1.7.29/pkg/cri/server/sandbox_run.go#L59>)

## 关联课程与演练

- [cri-sandbox](cri-sandbox.md)
- [shim-task](shim-task.md)
- [cpu-quota](cpu-quota.md)
- [pod-journey](pod-journey.md)
- [cri-timeout](cri-timeout.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
