# CRI 如何为 Pod 建立 sandbox？

从 kubelet 的 CRI 请求追到 sandbox、业务容器、Task 与网络空间。

从手工容器到容器网络 · 第 5 项 · 预计 26 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/cri-sandbox) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：kubelet
- 1：CRI
- 2：sandbox
- 3：业务容器
- 4：网络

## 本课问题

Pod UID、sandbox ID 和业务容器 ID 为什么不同，哪个对象承载共享网络？

## 步骤 1：确认查询入口

先明确不同 CLI 请求了哪个 API。

### 操作

```bash
crictl version
ctr version
docker version
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：crictl → CRI RuntimeService/ImageService；ctr → containerd 原生 API；docker → Docker Engine API。
```

命令是否存在不能证明 kubelet 使用它。Docker Engine 自身不直接提供 CRI v1，接入 Kubernetes 需要合适的 CRI 适配层；ctr 能创建 containerd 对象，但不会自动生成 kubelet 所需的全部 CRI 标签与 Pod 生命周期。

</details>

## 步骤 2：核对三种身份

只关联自建 Pod，避免由相似名称串错对象。

### 先预测

应用容器重启后换了容器 ID，但 Pod UID 未变，是否必须重建网络？

1. 需要，业务 ID 变化就要重新 ADD
2. 不一定，先核对 sandbox 是否更换
3. 需要，接口跟随业务 Task 一起删除

### 操作

```bash
kubectl -n "$NS" get pod web-a -o json
crictl --timeout 5s inspect "$OWN_CONTAINER_ID"
crictl --timeout 5s inspectp "$OWN_SANDBOX_ID"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测投影：CONTAINER_RUNNING；SANDBOX_READY；podUIDMatchesContainerLabel=true；podUIDMatchesSandboxMetadata=true；containerIDEqualsSandboxID=false。
```

Pod UID 标记 API 对象的一次生命；sandbox 是运行时创建的 Pod 级环境；业务容器有自己的 ID。名字相同的替换 Pod 具有新 UID，不能继续引用旧 sandbox 证据。公开投影仅保留已验证关系。

答案：第 2 项。

同一 sandbox 可继续承载网络，业务容器重建不必然重新分配地址。若 sandbox 也更换，才继续追其网络附件创建与清理；不要直接对 kubelet 管理对象手工 ADD。

证据说明：2026-12-15 公开 Kubernetes 实测投影；Kubernetes v1.34.10、containerd 1.7.29、Linux 5.14、cgroup v2、BusyBox 1.36.1。真实 ID、PID 和路径替换为相等关系。

</details>

## 步骤 3：找运行进程

把 CRI 对象追到原生 Task 和 shim。

### 操作

```bash
ctr -n k8s.io tasks ls
# 核对本次 Task PID 与其父 shim
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测投影：podContainerIDEqualsMatchedTaskID=true；taskPIDEqualsContainerPID=true；shimArgumentMatchesSandboxID=true。
```

本例 containerd 1.7.29 的父 shim 标识 sandbox。pause 是常见 Linux Pod sandbox 的基础进程，但 sandbox 是 CRI 的抽象，不应把所有运行时都画成固定的 pause+runc 组合。Pod 的普通容器通常共享网络；PID namespace 是否共享由 Pod 配置决定。

证据说明：2026-12-15 公开 Kubernetes 实测投影；Kubernetes v1.34.10、containerd 1.7.29、Linux 5.14、cgroup v2、BusyBox 1.36.1。真实 ID、PID 和路径替换为相等关系。

</details>

## 步骤 4：沿请求读源码

定位网络设置发生在哪一层，而不是把 CNI 画在 API Server 后面。

### 操作

```bash
# 阅读 CRI v1 api.proto 的三个 RPC
# RunPodSandbox / CreateContainer / StartContainer
# 对照 containerd v1.7.29 RunPodSandbox 中 setupPodNetwork
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：kubelet → RunPodSandbox → 建立 sandbox 网络环境并调用 CNI → CreateContainer(sandbox_id) → StartContainer。
```

在本课所读的 containerd Linux 实现中，CRI 插件准备网络空间并通过 CNI 设置接口、地址和路由。hostNetwork 等分支不同。CNI 调用成功也不证明 DNS、Service 或远端网络全部可用；随后仍要验证实际业务路径。

</details>

## 步骤 5：对照失败阶段

让同样的「容器没起来」拥有不同下一项证据。

### 操作

```bash
crictl --timeout 5s pods
crictl --timeout 5s ps -a
kubectl -n "$NS" describe pod "$OWN_POD"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演 A：FailedCreatePodSandBox，CNI ADD 失败，无业务 Task。
教学推演 B：sandbox Ready，CreateContainer 成功，StartContainer 入口报错。
```

A 先看运行时 sandbox 和网络设置错误；B 先查 rootfs、入口、权限与资源。不能因业务容器未运行就归因镜像，也不能通过手工 ctr run 来修补 kubelet 管理状态。若调用超时，先核对服务端最终结果与对象身份，再讨论重试。

</details>

## 原理深读

### CRI 把哪些职责分开

CRI v1 的 RuntimeService 管理 Pod sandbox、容器生命周期、执行与状态等，ImageService 管理镜像。CreateContainer 显式引用 pod\_sandbox\_id，并带容器配置与 sandbox 配置；StartContainer 再启动创建对象。kubelet 决定期望和调谐，运行时实现 CRI 操作，CNI 负责网络附件协议，Linux 提供实际命名空间与转发机制。这条调用方向有助于找故障边界，而不是把每个名字都当成一个固定常驻进程。

### 共享网络不等于所有东西共享

常见 Linux Pod 中，各业务容器加入 sandbox 对应的网络空间，因此共享 IP 与端口空间；一个容器监听 8080，另一个通常不能再占同地址的 8080。挂载命名空间与可写根层通常独立，卷按 Pod 配置共享；PID namespace 默认语义与 shareProcessNamespace、hostPID 等选项有关。hostNetwork 及其他运行时有不同实现路径。本次实测确认身份、Task、shim 与 cgroup 对应，没有单独采集全部 netns 句柄或 ctr Container 元数据。

## 迁移练习

一个 Pod 的业务容器已经 Running，但访问失败。仅凭 sandbox Ready，可以确认哪件事？

1. 确认地址池仍能分配给新 Pod
2. 确认 Pod 内业务端口已经监听
3. 确认 sandbox 创建阶段已成功
4. 确认同节点 Service 转发可用

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

Ready 支持 sandbox 创建阶段已通过，不能证明新附件的地址余量、业务监听或 Service 数据面健康。应继续用命名空间内监听、实际地址和请求来检验这些假设。

</details>

## 独立复现与预检

可单独阅读 Kubernetes 实验包的 k8s-cri-task-cgroup 观察。若在测试节点只读核对，先由自建 Pod UID 找到当前业务 ID 和 sandbox ID；须已有 CRI endpoint 与读取权限，超时或身份不符即停止。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 -m json.tool observations.json
crictl --timeout 5s inspect "$OWN_CONTAINER_ID"
crictl --timeout 5s inspectp "$OWN_SANDBOX_ID"
```

预期与验证：能解释 Pod UID、sandbox ID、业务 ID 的区别；节点样本可关联到 Task PID 和父 shim；源码阅读分支与实际投影分开。

## 清理

离线阅读和只读 inspect 不创建对象。创建教学 Pod 时使用实验包的 UID 回执清理，仅回收本次 Namespace，并重新确认 task、sandbox 和业务容器记录消失。

## 关联实测

- [运行时的 client/server 版本对照](observation-linux-runtime-versions.md)：未创建 containerd 任务或命名空间，未验证 CRI、kubelet 或应用生命周期。版本一致不等同业务链路验收。
- [Pod、sandbox、task 与 cgroup 怎样对应](observation-k8s-cri-task-cgroup.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。 此项仅在实验所在节点获得授权后只读执行；普通集群实验不要求宿主权限。 containerd metadata 未单独采集，CRI 返回 status.id 的显式比较未单独归档；只展示已保存的关联关系。

## 来源

现场实测：Pod、sandbox、业务 Task 与 shim 关系来自公开 Kubernetes 实测。CRI 到 CNI 的创建顺序按 v1.34 API 与 containerd v1.7.29 源码解释；失败分支和重启对照为教学推演。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点隔离教学工作负载。

- [kubernetes/cri-api v0.34.0: pkg/apis/runtime/v1/api.proto](<https://raw.githubusercontent.com/kubernetes/cri-api/v0.34.0/pkg/apis/runtime/v1/api.proto>)
- [containerd/containerd v1.7.29: pkg/cri/server/sandbox\_run.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/pkg/cri/server/sandbox_run.go>)
- [containerd/containerd v1.7.29: runtime/v2/README.md](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/runtime/v2/README.md>)
- [kubernetes/website release-1.34: content/en/docs/concepts/containers/cri.md](<https://raw.githubusercontent.com/kubernetes/website/release-1.34/content/en/docs/concepts/containers/cri.md>)
- [kubernetes/website release-1.34: content/en/docs/setup/production-environment/container-runtimes.md](<https://raw.githubusercontent.com/kubernetes/website/release-1.34/content/en/docs/setup/production-environment/container-runtimes.md>)

## 关联课程与演练

- [shim-task](shim-task.md)
- [cni-ipam](cni-ipam.md)
- [kubelet-sync](kubelet-sync.md)
- [cri-timeout](cri-timeout.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
