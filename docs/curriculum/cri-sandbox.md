<a id="cri-如何为-pod-建立-sandbox"></a>

# 先有 sandbox，再启动业务容器

沿 kubelet 的 CRI 请求，核对 Pod、sandbox 和业务容器的身份，再追到节点上的 Task 与网络设置。

## 本课问题

一个 Pod 有 Pod UID、sandbox ID 和业务容器 ID。它们分别指向什么，Pod 的共享网络由哪个对象承载？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cri-sandbox) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1确认查询入口"></a>

## 步骤 1：这些 CLI 连接的是谁

先分清查询入口使用的 API，避免用一个管理器的结果判断另一个管理器的状态。

### 操作

```bash
crictl version
ctr version
docker version
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：crictl → CRI RuntimeService/ImageService；ctr → containerd 原生 API；docker → Docker Engine API。
```

命令装在节点上，不代表 kubelet 就使用它。Docker Engine 自身不直接提供 CRI v1，接入 Kubernetes 需要合适的 CRI 适配层。ctr 能创建 containerd 对象，但这不会自动补齐 kubelet 所需的 CRI 标签和 Pod 生命周期管理。

</details>

<a id="步骤-2核对三种身份"></a>

## 步骤 2：把三种 ID 分别对上

只沿本次自建 Pod 的 UID 关联运行时对象，同名 Pod 也要先确认是不是同一次创建。

### 先预测

应用容器重启后，业务容器 ID 变了，Pod UID 没变。此时一定要重新建立网络吗？

1. 一定，业务 ID 变化就要重新执行 ADD
2. 不一定，先看 sandbox 有没有更换
3. 一定，业务 Task 删除时接口随之删除

### 操作

```bash
kubectl -n "$NS" get pod web-a -o json
crictl --timeout 5s inspect "$OWN_CONTAINER_ID"
crictl --timeout 5s inspectp "$OWN_SANDBOX_ID"
```

<details>
<summary>看输出与解释</summary>

```text
实测投影：CONTAINER_RUNNING；SANDBOX_READY；podUIDMatchesContainerLabel=true；podUIDMatchesSandboxMetadata=true；containerIDEqualsSandboxID=false。
```

Pod UID 标识这一次创建的 Pod 对象，sandbox ID 指向运行时创建的 Pod 级环境，业务容器另有自己的 ID。同名 Pod 被替换后会有新 UID，关联运行时记录时要重新核对身份。公开投影只保留已经验证的对应关系。

答案：第 2 项。

业务容器重建时，原 sandbox 仍可能承载网络，不一定需要重新分配地址。如果 sandbox 也已更换，再追查网络附件的创建和清理。不要对 kubelet 管理的对象自行执行 ADD。

证据说明：Kubernetes 实测的身份关联投影，保留 Pod UID 与容器标签、sandbox 元数据的匹配结果。

</details>

<a id="步骤-3找运行进程"></a>

## 步骤 3：从 CRI 追到 Task 和 shim

身份对上之后，再看宿主上的执行对象与父进程，确认查的是同一个容器。

### 操作

```bash
ctr -n k8s.io tasks ls
# 核对本次 Task PID 与其父 shim
```

<details>
<summary>看输出与解释</summary>

```text
实测投影：podContainerIDEqualsMatchedTaskID=true；taskPIDEqualsContainerPID=true；shimArgumentMatchesSandboxID=true。
```

本例使用 containerd 1.7.29，父 shim 的参数标识 sandbox。常见 Linux Pod sandbox 会使用 pause 基础进程，但 sandbox 是 CRI 抽象，不代表所有运行时都固定采用 pause+runc。Pod 的普通容器通常共享网络，PID namespace 是否共享还要看 Pod 配置。

证据说明：Kubernetes 实测的 Task、PID 与父 shim 关联投影，未逐一采集全部网络空间句柄。

</details>

<a id="步骤-4沿请求读源码"></a>

## 步骤 4：看 sandbox 请求何时设置网络

沿 RunPodSandbox 的实现找到网络设置位置，先弄清由哪一层调用 CNI。

### 操作

```bash
# 阅读 CRI v1 api.proto 的三个 RPC
# RunPodSandbox / CreateContainer / StartContainer
# 对照 containerd v1.7.29 RunPodSandbox 中 setupPodNetwork
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：kubelet → RunPodSandbox → 建立 sandbox 网络环境并调用 CNI → CreateContainer(sandbox_id) → StartContainer。
```

在 containerd v1.7.29 的 Linux 实现中，CRI 插件准备网络空间，再调用 CNI 设置接口、地址和路由。hostNetwork 等配置会进入不同分支。CNI 调用成功后，仍需沿实际业务路径检查 DNS、Service 或远端网络。

</details>

<a id="步骤-5对照失败阶段"></a>

## 步骤 5：同样没启动，先分清失败阶段

把 sandbox 创建失败与业务入口启动失败放在一起比较，选出各自最该补查的证据。

### 操作

```bash
crictl --timeout 5s pods
crictl --timeout 5s ps -a
kubectl -n "$NS" describe pod "$OWN_POD"
```

<details>
<summary>看输出与解释</summary>

```text
教学推演 A：FailedCreatePodSandBox，CNI ADD 失败，无业务 Task。
教学推演 B：sandbox Ready，CreateContainer 成功，StartContainer 入口报错。
```

A 停在 sandbox 和网络设置阶段，先查运行时对应的错误。B 已经完成 CreateContainer，先查 rootfs、入口、权限和资源。业务容器没有运行，不足以直接归因镜像，也不要用手工 ctr run 修补 kubelet 的管理状态。如果调用超时，先查服务端最终结果和对象身份，再决定如何重试。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="cri-把哪些职责分开"></a>

### 一次 Pod 创建经过哪些接口

CRI v1 把 RuntimeService 与 ImageService 分开：前者管理 Pod sandbox、容器生命周期、执行和状态等，后者管理镜像。CreateContainer 显式引用 pod\_sandbox\_id，同时携带容器配置与 sandbox 配置，StartContainer 再启动创建好的对象。kubelet 决定期望并持续调谐，运行时完成 CRI 操作，CNI 规定网络附件协议，实际命名空间与转发由 Linux 提供。排查时沿这个调用方向找失败阶段，不要把每个接口名称都当成一个固定常驻进程。

<a id="共享网络不等于所有东西共享"></a>

### 共享了网络，还要分别查什么

在常见 Linux Pod 中，业务容器加入 sandbox 对应的网络空间，共享 IP 和端口空间。因此一个容器已监听某地址的 8080 时，另一个通常不能再占用同地址的 8080。挂载命名空间与可写根层通常各自独立，卷是否共享由 Pod 配置决定。PID namespace 则要结合 shareProcessNamespace、hostPID 等选项判断，hostNetwork 和其他运行时也可能走不同实现路径。本次实测核对了身份、Task、shim 与 cgroup 的对应关系，没有单独采集全部 netns 句柄或 ctr Container 元数据。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- kubelet
- CRI
- sandbox
- 业务容器
- 网络

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

Pod 的业务容器已经 Running，请求却失败了。只看到 sandbox Ready，能确认下面哪一项？

1. 地址池仍可为新 Pod 分配地址
2. Pod 中的业务端口已经开始监听
3. sandbox 的创建阶段已经成功
4. 同节点的 Service 转发工作正常

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

sandbox Ready 可以支持创建阶段已通过这个判断，却不能证明新附件还有地址可分、业务已经监听或 Service 数据面健康。接下来要在相应命名空间内查监听、核对实际地址，再发请求检验这些假设。

</details>

## 独立复现与预检

可以先离线阅读 Kubernetes 实验包的 k8s-cri-task-cgroup 观察。如果要在测试节点只读核对，须先从自建 Pod UID 找到当前业务 ID 和 sandbox ID，并具备已有 CRI endpoint 与读取权限。查询超时或身份不符时停止。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 -m json.tool observations.json
crictl --timeout 5s inspect "$OWN_CONTAINER_ID"
crictl --timeout 5s inspectp "$OWN_SANDBOX_ID"
```

预期与验证：分别说明 Pod UID、sandbox ID 和业务 ID 指向的对象，再用节点样本关联 Task PID 与父 shim。源码中的创建分支，与实测投影中采到的关系分别判断。


## 清理

离线阅读和只读 inspect 都不会创建对象。若创建了教学 Pod，按实验包的 UID 回执执行清理，仅回收本次 Namespace，之后再次确认本次 Task、sandbox 和业务容器记录都已消失。

## 关联实测

- [版本命令分别问到了谁](observation-linux-runtime-versions.md)：本组未创建 containerd 任务或命名空间，也未验证 CRI、kubelet 与应用生命周期。客户端和服务端版本一致，只能用于版本与接口对照。
- [从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。此项只在实验所在节点获得授权后只读执行，普通集群实验不要求宿主权限。containerd metadata 未单独采集，CRI 返回 status.id 的显式比较也未单独归档，只展示已保存的关联关系。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：Pod、sandbox、业务 Task 和 shim 的对应关系采自 2026-12-15 的公开 Kubernetes 实测，环境版本见下方记录。真实 ID、PID 和路径以已核对的相等关系呈现。CRI 调用到 CNI 的创建顺序依据 v1.34 API 与 containerd v1.7.29 源码说明。失败分支和容器重启对照是教学推演。

内容修订：1。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点隔离教学工作负载。

- [kubernetes/cri-api v0.34.0: pkg/apis/runtime/v1/api.proto](<https://raw.githubusercontent.com/kubernetes/cri-api/v0.34.0/pkg/apis/runtime/v1/api.proto>)
- [containerd/containerd v1.7.29: pkg/cri/server/sandbox\_run.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/pkg/cri/server/sandbox_run.go>)
- [containerd/containerd v1.7.29: runtime/v2/README.md](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/runtime/v2/README.md>)
- [kubernetes/website release-1.34: content/en/docs/concepts/containers/cri.md](<https://raw.githubusercontent.com/kubernetes/website/release-1.34/content/en/docs/concepts/containers/cri.md>)
- [kubernetes/website release-1.34: content/en/docs/setup/production-environment/container-runtimes.md](<https://raw.githubusercontent.com/kubernetes/website/release-1.34/content/en/docs/setup/production-environment/container-runtimes.md>)

</details>

## 关联课程与演练

- [沿 Task PID 找到父 shim](shim-task.md)
- [ADD 失败后，地址还占着吗？](cni-ipam.md)
- [沿着 Pod UID 找到节点上的进程](kubelet-sync.md)
- [刚报完创建超时，容器名又说被占了](cri-timeout.md)

上一篇：[镜像下载完了，根目录在哪？](image-snapshot.md) · 下一篇：[沿一对 veth 查收发方向](veth-pair.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
