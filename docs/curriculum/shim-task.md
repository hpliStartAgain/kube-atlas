# containerd 的 shim 在等谁退出？

沿 Pod 身份、Task PID 与父 shim 找到活进程，再区分配置对象和执行对象。

从手工容器到容器网络 · 第 3 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/shim-task) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：配置
- 1：containerd
- 2：shim
- 3：Task
- 4：进程

## 本课问题

同一个容器名称为什么能存在于元数据中，却没有正在执行的 Task？

## 步骤 1：先认接口

把可执行文件版本与 daemon 接口连通分开核对。

### 操作

```bash
containerd --version
ctr version
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：containerd=1.7.29；ctr Client Version=v1.7.29；Server Version=v1.7.29；rc=0。
```

二进制版本回答「运行哪个程序」，server 版本回答「目标服务接口是否响应」。containerd 的逻辑 namespace 与 Linux network namespace 是不同概念；查询 k8s.io 之外的 namespace 可能看不见 Kubernetes 对象。

证据说明：2026-12-15 公开 Linux 实测；仅节选 containerd 与 ctr 的版本接口。未由这次版本查询创建 Task。

</details>

## 步骤 2：关联自有 Task

从同一教学容器的身份找到节点进程。

### 操作

```bash
kubectl -n "$NS" get pod web-a -o json
ctr -n k8s.io tasks ls
# 仅核对自有容器对应行与 /proc/$OWN_PID/status
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测投影：taskStatus=RUNNING；podContainerIDEqualsMatchedTaskID=true；taskPIDEqualsContainerPID=true。
```

先从 Pod.status.containerStatuses 的 containerID 取运行时 ID，去掉 containerd:// 前缀后定位本次 Task。Task PID 是宿主视角进程；Task 并非线程名，也不是镜像摘要。公开样本保留匹配关系，省略真实 ID 与 PID。

证据说明：2026-12-15 公开 Kubernetes 实测投影；Kubernetes v1.34.10、containerd 1.7.29、Linux 5.14、cgroup v2、BusyBox 1.36.1。真实 ID、PID 和路径替换为相等关系。

</details>

## 步骤 3：找到父进程

用父子关系而非二进制名字数量判断托管关系。

### 先预测

同一 sandbox 的两个业务容器父 shim 相同。哪项判断更有依据？

1. 共享父进程说明业务 PID 空间相同
2. shim 参数应逐一等于业务容器 ID
3. 同一 shim 可以管理多份 Task

### 操作

```bash
# 只读本次进程的 PPid，再读取该父进程 cmdline
cat /proc/"$OWN_PID"/status
tr '\0' ' ' < /proc/"$OWN_PPID"/cmdline
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测投影：shimBinary=containerd-shim-runc-v2；shimArgumentMatchesSandboxID=true；shimArgumentMatchesContainerID=false。
```

本样本业务进程的父 shim 参数使用 sandbox ID。一个 shim 可服务一组相关容器；不要据此给每个业务容器强配一个 shim。runc 子命令在生命周期操作期间出现，shim 提供长期运行时接口和监督。

答案：第 3 项。

Runtime v2 可按组提供服务，本样本 shim 参数使用 sandbox ID。父子进程关系不能证明 PID namespace 共享；只有相关 namespace 句柄与配置才能进一步核对。

证据说明：2026-12-15 公开 Kubernetes 实测投影；Kubernetes v1.34.10、containerd 1.7.29、Linux 5.14、cgroup v2、BusyBox 1.36.1。真实 ID、PID 和路径替换为相等关系。

</details>

## 步骤 4：对照配置与执行

理解同 ID 的对象为何回答不同问题。

### 操作

```bash
ctr -n "$CTRD_NS" containers info "$OWN_ID"
ctr -n "$CTRD_NS" tasks ls
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：containers info 仍有 Spec、Runtime、SnapshotKey；tasks ls 无该 ID。
```

这是合法的元数据与执行状态分离样例，未在本次实测中采集 containers info。containerd Container 保存运行配置、镜像或快照关联等信息；Task 表示执行生命周期。已有 Container 不等于已有运行进程；先确认退出事件与预期，不直接重复创建。

</details>

## 步骤 5：回读资源与回收

把上层 limits 追到进程所属 cgroup。

### 操作

```bash
# 只读本次容器 /proc/$OWN_PID/cgroup，再读对应 v2 控制文件
cat "$OWN_CGROUP/cpu.max" "$OWN_CGROUP/memory.max"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：cpu.max=10000 100000；memory.max=33554432；实验清理后 ownTaskRemaining=0，ownCgroupRemaining=false。
```

0.1 核和 32 MiB 与本次教学容器 limits 对应。资源文件证据与 Task 存在性一起说明「哪个进程受哪个限制」。元数据、Task、镜像与 snapshot 有不同回收生命周期；本次清理投影不用于声称单独采集了 ctr Container 元数据。

证据说明：2026-12-15 公开 Kubernetes 实测投影；Kubernetes v1.34.10、containerd 1.7.29、Linux 5.14、cgroup v2、BusyBox 1.36.1。真实 ID、PID 和路径替换为相等关系。

</details>

## 原理深读

### Runtime v2 的接口边界

containerd 通过 Runtime v2 shim 协议管理任务，shim 调用 runc 完成低层操作。shim 提供创建、启动、等待、删除及 I/O、事件等接口，使 daemon 与业务进程的生命周期可分离。containerd v1.7.29 的 runtime/v2/README.md 说明 shim 启动、地址和分组约定。服务重启后的恢复能力依赖 shim、状态和配置，不应通过在真实节点停止 daemon 来验证一张进程树。

### 元数据不是一份进程表

containers.Container 的 Spec、Runtime、SnapshotKey 等字段表达如何运行，Task API 的 PID、Status、Wait 表达执行状态。镜像可以被许多 Container 引用，Container 可以暂时没有 Task，退出后也可保留配置供后续管理。本课实际验证的是一个教学容器与 sandbox、Task PID、父 shim 的关联，以及资源读回。containers info 字段属于版本源码阅读对照；没有把未采样的元数据当作现场结果。

## 迁移练习

containers info 成功而 Task 查询无对象，镜像也仍在。哪项行动能最直接减少判断盲区？

1. 核对退出记录与当前运行期望
2. 核对镜像 blob 与摘要的完整性
3. 核对 snapshotter 的插件支持项
4. 核对容器地址与默认路由记录

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

当前差异是配置存在而 Task 不存在，退出记录与管理器期望最直接区分已退出、未启动和异常。若创建记录指向缺层或 snapshotter 错误，再查镜像与文件系统；路由则需要已运行进程和网络症状。

</details>

## 独立复现与预检

优先离线阅读 Kubernetes 实验包 observations.json 的 k8s-cri-task-cgroup。节点侧命令只适用于已经获准的自建教学容器，先确认 Pod UID、sandbox、业务 ID 与承载节点；只读权限不足即停止。不得查询或重启其他工作负载。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 -m json.tool observations.json
# 获准的教学节点：只读本次 ID
crictl --timeout 5s inspect "$OWN_CONTAINER_ID"
ctr -n k8s.io tasks ls
```

预期与验证：离线投影显示业务 ID 与 Task ID 对应，PID 一致，父 shim 使用 sandbox ID。元数据字段分离只作源码与推演对照。

## 清理

离线阅读不创建对象；节点只读查询无需回收。若使用 Kubernetes 实验包创建对象，按其回执核对 UID 并执行专属清理，最后确认本次 task 与 cgroup 消失。

## 关联实测

- [运行时的 client/server 版本对照](observation-linux-runtime-versions.md)：未创建 containerd 任务或命名空间，未验证 CRI、kubelet 或应用生命周期。版本一致不等同业务链路验收。
- [Pod、sandbox、task 与 cgroup 怎样对应](observation-k8s-cri-task-cgroup.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。 此项仅在实验所在节点获得授权后只读执行；普通集群实验不要求宿主权限。 containerd metadata 未单独采集，CRI 返回 status.id 的显式比较未单独归档；只展示已保存的关联关系。

## 来源

现场实测：版本接口与一个 Kubernetes 教学容器的 Task、shim、cgroup 关联为现场节选。Container 元数据字段及「有配置无 Task」为固定版本源码和教学推演。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点隔离教学工作负载。

- [containerd/containerd v1.7.29: runtime/v2/README.md](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/runtime/v2/README.md>)
- [containerd/containerd v1.7.29: task.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/task.go>)
- [containerd/containerd v1.7.29: containers/containers.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/containers/containers.go>)
- [containerd/containerd v1.7.29: pkg/cri/server/sandbox\_run.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/pkg/cri/server/sandbox_run.go>)
- [containerd/containerd v1.7.29: runtime/v2/runc/manager/manager\_linux.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/runtime/v2/runc/manager/manager_linux.go>)

## 关联课程与演练

- [runc-life](runc-life.md)
- [cri-sandbox](cri-sandbox.md)
- [image-snapshot](image-snapshot.md)
- [kubelet-sync](kubelet-sync.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
