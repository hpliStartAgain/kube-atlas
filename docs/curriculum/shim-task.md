<a id="containerd-的-shim-在等谁退出"></a>

# 容器配置查得到，Task 列表里却没有它

从 Pod 的容器 ID 找到 Task，再看宿主 PID 和它的父进程，弄清 containerd 里的配置记录和正在跑的进程怎么对上。

## 本课问题

在节点上找一个容器的业务进程，它的父进程是谁？containerd 里的 Container 和 Task，各记的是什么？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/shim-task) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先认接口"></a>

## 步骤 1：版本号，要在两个地方读

本机二进制的版本和目标 daemon 的接口响应是两回事，看到命令在，不代表连得上。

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

containerd --version 读的是二进制自己的版本，ctr version 还会去问服务端，这次两边都是 v1.7.29。

还有一个地方容易查错，就是 containerd 的逻辑 namespace。它和 Linux 的 network namespace 毫无关系，不在 k8s.io 下面查，就看不见 Kubernetes 的对象。

证据说明：Linux 实测的 containerd 与 ctr 版本查询；这项检查没有创建 Task。

</details>

<details>
<summary>补充说明</summary>

这项检查没有建 Task。

</details>

<a id="步骤-2关联自有-task"></a>

## 步骤 2：拿容器 ID 去对 Task

用同一个教学 Pod 的身份去找节点上的进程，别按名字像不像来猜。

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

Task 状态是 RUNNING，Pod 里的容器 ID 和 Task ID 相等，Task PID 就是容器进程的 PID。

做法是从 Pod.status.containerStatuses 里取对应容器的 containerID，去掉 containerd:// 前缀，再去列表里找。Task PID 是宿主视角的进程号，Task 既不是线程名，也不是镜像摘要。

证据说明：Kubernetes 实测的身份匹配投影，只公开容器 ID、Task ID 与 PID 的相等关系。

</details>

<details>
<summary>补充说明</summary>

公开样本只保留匹配结果，没有给出真实的 ID 和 PID。

</details>

<a id="步骤-3找到父进程"></a>

## 步骤 3：它的父进程是 shim

先查 PPid，再看父进程的参数，才能判断是谁在管这个进程。光数二进制名不够。

### 先预测

同一个 sandbox 里，两个业务容器的父 shim 是同一个进程。单凭这一点，哪个判断成立？

1. 两个业务容器共用同一个 PID namespace
2. shim 参数应该分别等于两个业务容器的 ID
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

父进程是 containerd-shim-runc-v2，参数里带的是 sandbox ID，不是这个业务容器的 ID。一个 shim 可以管一组相关的容器，别按业务容器的个数去数 shim。

runc 只在做生命周期操作的那一会儿出现，干完就走。长期在旁边提供接口、看着业务进程的，是 shim。

答案：第 3 项。

Runtime v2 允许一个 shim 服务一组任务，样本里的 shim 参数就是 sandbox ID。

父进程一样，很容易让人联想到「它们在同一个 PID 空间」，可父子关系和 PID namespace 是两件事，要另外看 namespace 句柄和配置。shim 参数等于业务 ID 的说法，样本已经推翻了。

证据说明：Kubernetes 实测的父进程参数匹配投影，区分 sandbox ID 与业务容器 ID。

</details>

<a id="步骤-4对照配置与执行"></a>

## 步骤 4：配置记录还在，Task 呢

同一个 ID 放进两种查询里，看清配置和执行状态各回答什么。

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

containers info 里 Spec、Runtime、SnapshotKey 都在，tasks ls 里却没有这个 ID。这是合法的状态。containerd 的 Container 存的是运行配置，以及和镜像、快照的关联；Task 才代表执行的那一次。有配置，不一定有进程在跑。

碰到这种差异，先查退出事件和管理器希望它处于什么状态，别急着再建一个。

</details>

<details>
<summary>补充说明</summary>

这是假设的状态，本次实测没有采 containers info。

</details>

<a id="步骤-5回读资源与回收"></a>

## 步骤 5：追到进程实际受的限额

从进程所属的 cgroup 读控制文件，再和上层的 limits 对照，看限制到底加在了谁身上。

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

cpu.max=10000 100000，memory.max=33554432，正好对上这个教学容器的 0.1 核和 32 MiB limits。cgroup 归属和 Task 对上了，才能说是这个进程受着这些限制。实验清理以后，自有的 Task 和 cgroup 都不在了。

元数据、Task、镜像和 snapshot 各有各的回收时机。

证据说明：Kubernetes 实测的自有 cgroup 读数与清理结果，未单独采集 Container 元数据。

</details>

<details>
<summary>补充说明</summary>

本次清理记录只给了自有 Task 和 cgroup 的结果，没有单独采 ctr Container 元数据。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="runtime-v2-的接口边界"></a>

### shim 怎么把 daemon 和业务进程连起来

containerd 通过 Runtime v2 shim 协议管任务，shim 再调用 runc 去做底层操作。shim 提供创建、启动、等待、删除，以及 I/O 和事件这些接口，这样 daemon 和业务进程就各有各的生命周期。

containerd v1.7.29 的 runtime/v2/README.md 讲了 shim 怎么启动、地址怎么定、怎么分组。daemon 重启后还能不能接着管，要看 shim、状态和配置。读进程树时，别去停真实节点上的 daemon 来试它能不能恢复。

<a id="元数据不是一份进程表"></a>

### Container 和 Task，各存什么

containers.Container 里的 Spec、Runtime、SnapshotKey 描述的是「怎么跑」，Task API 里的 PID、Status、Wait 描述的是「跑成什么样了」。很多 Container 可以引用同一个镜像，一个 Container 也可以暂时没有 Task，退出以后配置还留着给管理器用。

本课实际对过的是一个教学容器和 sandbox 的关联、Task PID、父 shim，以及资源控制文件。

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

containers info 查得到配置，Task 里却没有对应的对象，镜像也还在。接下来先查什么，最能解释这个差异？

1. 退出记录和管理器当前的运行期望
2. 镜像 blob 是否齐全、摘要是否一致
3. snapshotter 插件具备哪些支持能力
4. 容器地址和默认路由有没有记录

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

先看退出记录和运行期望，就能直接分出是还没启动、已经退出，还是不正常地丢了。

镜像和快照是容易先想到的方向，可题目里镜像还在。等创建记录指向缺层，或者 snapshotter 报错，再去翻它们也不迟。查路由的前提是有进程在跑、又有具体的网络症状，这里两样都没有。

</details>

## 独立复现与预检

优先离线读 Kubernetes 实验包 observations.json 里的 k8s-cri-task-cgroup。只有获准的自建教学容器，才用节点侧的命令。动手前对好 Pod UID、sandbox、业务 ID 和所在节点，读取权限不够就停。别去查或重启别的负载。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 -m json.tool observations.json
# 获准的教学节点：只读本次 ID
crictl --timeout 5s inspect "$OWN_CONTAINER_ID"
ctr -n k8s.io tasks ls
```

预期与验证：离线投影能对上业务 ID 和 Task ID、两侧 PID 的对应关系，以及父 shim 的 sandbox ID 参数。配置字段和执行状态分开这一点，只做源码阅读和教学推演的对照。


## 清理

离线阅读不建对象，节点上的只读查询也不用回收。另外用 Kubernetes 实验包建了对象的话，按回执对好 UID 再执行专属清理，最后看本次的 Task 和 cgroup 都没了。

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
- [业务容器重启了，Pod 的 IP 为什么没变？](cri-sandbox.md)
- [镜像都拉完了，容器的根目录在哪？](image-snapshot.md)
- [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)

上一篇：[create 之后，程序启动了吗？](runc-life.md) · 下一篇：[镜像都拉完了，容器的根目录在哪？](image-snapshot.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
