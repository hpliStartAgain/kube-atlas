<a id="containerd-的-shim-在等谁退出"></a>

# 沿 Task PID 找到父 shim

从 Pod 的容器 ID 找到 Task，再查宿主 PID 和父进程，看看配置记录与正在运行的进程如何对应。

## 本课问题

containerd 里还能查到容器配置，为什么 Task 列表中却可能没有它？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/shim-task) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先认接口"></a>

## 步骤 1：版本号要分两处读

先分清本机二进制的版本与目标 daemon 的接口响应，免得只看到命令存在就继续判断。

### 操作

```bash
containerd --version
ctr version
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：containerd=1.7.29；ctr Client Version=v1.7.29；Server Version=v1.7.29；rc=0。
```

containerd --version 读取二进制版本，ctr version 还会查询目标服务端。另一个容易查错的位置是逻辑 namespace：它与 Linux network namespace 无关，在 k8s.io 之外查询，可能看不见 Kubernetes 的对象。

证据说明：Linux 实测的 containerd 与 ctr 版本查询；这项检查没有创建 Task。

</details>

<a id="步骤-2关联自有-task"></a>

## 步骤 2：用容器 ID 对上 Task

先用同一个教学 Pod 的身份定位节点进程，不按名称相似程度猜对象。

### 操作

```bash
kubectl -n "$NS" get pod web-a -o json
ctr -n k8s.io tasks ls
# 仅核对自有容器对应行与 /proc/$OWN_PID/status
```

<details>
<summary>看输出与解释</summary>

```text
实测投影：taskStatus=RUNNING；podContainerIDEqualsMatchedTaskID=true；taskPIDEqualsContainerPID=true。
```

从 Pod.status.containerStatuses 中对应容器的 containerID 取出运行时 ID，去掉 containerd:// 前缀，再在列表中找对应 Task。Task PID 是宿主视角的进程号，Task 既不是线程名，也不是镜像摘要。公开样本只保留匹配结果，没有给出真实 ID 和 PID。

证据说明：Kubernetes 实测的身份匹配投影，只公开容器 ID、Task ID 与 PID 的相等关系。

</details>

<a id="步骤-3找到父进程"></a>

## 步骤 3：查这个进程的父 shim

先查 PPid，再看父进程参数，才能判断谁在管理这个进程。数二进制名称还不够。

### 先预测

同一 sandbox 中，两个业务容器的父 shim 是同一个进程。仅凭这项观察，哪种判断成立？

1. 业务容器共享同一个 PID namespace
2. shim 参数应分别等于两个业务容器 ID
3. 同一个 shim 可以管理多个 Task

### 操作

```bash
# 只读本次进程的 PPid，再读取该父进程 cmdline
cat /proc/"$OWN_PID"/status
tr '\0' ' ' < /proc/"$OWN_PPID"/cmdline
```

<details>
<summary>看输出与解释</summary>

```text
实测投影：shimBinary=containerd-shim-runc-v2；shimArgumentMatchesSandboxID=true；shimArgumentMatchesContainerID=false。
```

这份样本中，业务进程的父 shim 使用 sandbox ID 作为参数。一个 shim 可以管理一组相关容器，不能按业务容器数量硬凑 shim 数量。runc 子命令只在生命周期操作期间出现，长期运行时接口和监督由 shim 提供。

答案：第 3 项。

Runtime v2 允许按组服务，样本里的 shim 参数就是 sandbox ID。相同父进程还不能证明两个容器共享 PID namespace，需要继续核对 namespace 句柄与配置。

证据说明：Kubernetes 实测的父进程参数匹配投影，区分 sandbox ID 与业务容器 ID。

</details>

<a id="步骤-4对照配置与执行"></a>

## 步骤 4：配置记录还在，Task 呢

把同一 ID 放到两类查询中，看清配置与执行状态各自回答什么。

### 操作

```bash
ctr -n "$CTRD_NS" containers info "$OWN_ID"
ctr -n "$CTRD_NS" tasks ls
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：containers info 仍有 Spec、Runtime、SnapshotKey；tasks ls 无该 ID。
```

这里是假设的合法状态，本次实测没有采集 containers info。containerd Container 保存运行配置以及镜像、快照等关联，Task 则表示执行生命周期。有 Container 配置，不一定有正在运行的进程。遇到这个差异，先查退出事件和管理器的运行期望，不要直接重复创建。

</details>

<a id="步骤-5回读资源与回收"></a>

## 步骤 5：追到进程实际使用的限额

从进程所属 cgroup 读取控制文件，再和上层 limits 对照，确认限制加在了谁身上。

### 操作

```bash
# 只读本次容器 /proc/$OWN_PID/cgroup，再读对应 v2 控制文件
cat "$OWN_CGROUP/cpu.max" "$OWN_CGROUP/memory.max"
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：cpu.max=10000 100000；memory.max=33554432；实验清理后 ownTaskRemaining=0，ownCgroupRemaining=false。
```

cpu.max 与 memory.max 对应这次教学容器的 0.1 核和 32 MiB limits。把 cgroup 归属与 Task 对上后，才能说明哪个进程受到这些限制。元数据、Task、镜像和 snapshot 各有回收时机。本次清理记录只给出自有 Task 与 cgroup 的结果，没有单独采集 ctr Container 元数据。

证据说明：Kubernetes 实测的自有 cgroup 读数与清理结果，未单独采集 Container 元数据。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="runtime-v2-的接口边界"></a>

### shim 如何连接 daemon 与业务进程

containerd 经 Runtime v2 shim 协议管理任务，shim 再调用 runc 完成底层操作。shim 提供创建、启动、等待、删除，以及 I/O 和事件等接口，让 daemon 与业务进程拥有不同的生命周期。containerd v1.7.29 的 runtime/v2/README.md 说明了 shim 的启动、地址与分组约定。daemon 重启后能否恢复管理，还取决于 shim、状态和配置。阅读进程树时，不要通过停止真实节点的 daemon 来试验恢复能力。

<a id="元数据不是一份进程表"></a>

### Container 和 Task 各存什么

containers.Container 中的 Spec、Runtime、SnapshotKey 描述如何运行，Task API 中的 PID、Status、Wait 描述执行状态。许多 Container 可以引用同一镜像，一个 Container 也可以暂时没有 Task，退出后仍保留配置供管理器使用。本课实际核对的是一个教学容器与 sandbox 的关联、Task PID、父 shim，以及资源控制文件。containers info 字段来自固定版本源码阅读，配置存在却没有 Task 的场景是教学推演，不能当作这次现场采样。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- 配置
- containerd
- shim
- Task
- 进程

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

containers info 查到配置，Task 查询却没有对应对象，镜像也还在。接下来先查什么，最能解释这处差异？

1. 退出记录与管理器当前的运行期望
2. 镜像 blob 是否齐全且摘要一致
3. snapshotter 插件具备哪些支持能力
4. 容器地址和默认路由是否有记录

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

先查退出记录与运行期望，能直接区分还没启动、已经退出和异常缺失。如果创建记录指向缺层或 snapshotter 错误，再查镜像与文件系统。查路由则还需要运行中的进程和具体网络症状。

</details>

## 独立复现与预检

优先离线阅读 Kubernetes 实验包 observations.json 中的 k8s-cri-task-cgroup。只有已经获准的自建教学容器，才使用节点侧命令。执行前核对 Pod UID、sandbox、业务 ID 和承载节点，读取权限不足就停止。不要查询或重启其他工作负载。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 -m json.tool observations.json
# 获准的教学节点：只读本次 ID
crictl --timeout 5s inspect "$OWN_CONTAINER_ID"
ctr -n k8s.io tasks ls
```

预期与验证：离线投影可以核对业务 ID 与 Task ID、两侧 PID 的对应关系，以及父 shim 的 sandbox ID 参数。配置字段与执行状态的分离，仅作源码阅读和教学推演对照。


## 清理

离线阅读不创建对象，节点上的只读查询也无需回收。如果另外使用 Kubernetes 实验包创建了对象，要按回执核对 UID 后执行专属清理，最后确认本次 Task 和 cgroup 都已消失。

## 关联实测

- [版本命令分别问到了谁](observation-linux-runtime-versions.md)：本组未创建 containerd 任务或命名空间，也未验证 CRI、kubelet 与应用生命周期。客户端和服务端版本一致，只能用于版本与接口对照。
- [从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。此项只在实验所在节点获得授权后只读执行，普通集群实验不要求宿主权限。containerd metadata 未单独采集，CRI 返回 status.id 的显式比较也未单独归档，只展示已保存的关联关系。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：版本接口，以及一个 Kubernetes 教学容器的 Task、shim、cgroup 对应关系，采自 2026-12-15 的现场实测。环境版本见下方记录，真实 ID、PID 与路径以已核对的相等关系呈现。Container 元数据字段按固定版本源码解释，有配置却没有 Task 的场景为教学推演。

内容修订：1。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点隔离教学工作负载。

- [containerd/containerd v1.7.29: runtime/v2/README.md](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/runtime/v2/README.md>)
- [containerd/containerd v1.7.29: task.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/task.go>)
- [containerd/containerd v1.7.29: containers/containers.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/containers/containers.go>)
- [containerd/containerd v1.7.29: pkg/cri/server/sandbox\_run.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/pkg/cri/server/sandbox_run.go>)
- [containerd/containerd v1.7.29: runtime/v2/runc/manager/manager\_linux.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/runtime/v2/runc/manager/manager_linux.go>)

</details>

## 关联课程与演练

- [create 之后，程序启动了吗？](runc-life.md)
- [先有 sandbox，再启动业务容器](cri-sandbox.md)
- [镜像下载完了，根目录在哪？](image-snapshot.md)
- [沿着 Pod UID 找到节点上的进程](kubelet-sync.md)

上一篇：[create 之后，程序启动了吗？](runc-life.md) · 下一篇：[镜像下载完了，根目录在哪？](image-snapshot.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
