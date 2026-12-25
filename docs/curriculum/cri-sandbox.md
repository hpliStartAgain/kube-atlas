<a id="cri-如何为-pod-建立-sandbox"></a>

# 业务容器重启了，Pod 的 IP 为什么没变？

顺着 kubelet 发出的 CRI 请求，把 Pod、sandbox 和业务容器的身份一一对上，再追到节点上的 Task 和网络设置。

## 本课问题

一个 Pod 身上有 Pod UID、sandbox ID、业务容器 ID 三个号。各指什么，Pod 共用的那份网络又挂在谁身上？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cri-sandbox) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1确认查询入口"></a>

## 步骤 1：这几个命令行工具，连的是谁

先分清每个查询入口走的是哪套 API，别拿一个管理器的结果去判断另一个管理器的状态。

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

crictl 走的是 CRI 的 RuntimeService 和 ImageService，ctr 走 containerd 自己的原生 API，docker 走 Docker Engine API。三个工具看到的是三本账。

节点上装了某个命令，不代表 kubelet 在用它。Docker Engine 本身不直接提供 CRI v1，接 Kubernetes 得靠合适的 CRI 适配层。ctr 能建 containerd 对象，可不会替你补上 kubelet 需要的 CRI 标签和 Pod 生命周期管理。

</details>

<details>
<summary>补充说明</summary>

三条对应关系是教学推演。

</details>

<a id="步骤-2核对三种身份"></a>

## 步骤 2：三个 ID，分别对上

只顺着这次自建 Pod 的 UID 去找运行时对象。同名的 Pod，也要先看是不是同一次创建的。

### 先预测

应用容器重启以后，业务容器 ID 变了，Pod UID 没变。这时候一定要重建网络吗？

1. 一定，业务 ID 一变就要重新 ADD
2. 不一定，先看 sandbox 有没有换
3. 一定，业务 Task 删除时接口会跟着删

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

Pod UID 标的是这一次创建出来的 Pod 对象，sandbox ID 指运行时为它建的 Pod 级环境，业务容器另有自己的 ID。实测里容器标签和 sandbox 元数据里的 Pod UID 都对得上，容器 ID 和 sandbox ID 不相等。

同名 Pod 被替换以后会换一个新 UID，再去关联运行时记录时，要重新对身份。

答案：第 2 项。

网络挂在 sandbox 上，业务容器只是加进去。业务容器重建了，原来的 sandbox 可能还在，网络也就还在，不一定要重新分地址。

以为接口跟着业务 Task 走，是把容器和 Pod 当成了一回事。sandbox 也换了，才去追网络附件的创建和清理。kubelet 管着的对象，别自己去执行 ADD。

证据说明：Kubernetes 实测的身份关联投影，保留 Pod UID 与容器标签、sandbox 元数据的匹配结果。

</details>

<details>
<summary>补充说明</summary>

公开投影只保留验证过的对应关系。

</details>

<a id="步骤-3找运行进程"></a>

## 步骤 3：从 CRI 追到 Task 和 shim

身份对上了，再看宿主上真正在跑的对象和它的父进程，看查的是不是同一个容器。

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

Pod 里的容器 ID 和匹配到的 Task ID 相等，Task PID 就是容器 PID，父 shim 的参数里带着 sandbox ID。这一串都对上了，查的就是同一个东西。

常见的 Linux Pod sandbox 会用 pause 当基础进程，但 sandbox 是 CRI 的抽象，不是所有运行时都固定用 pause 加 runc。Pod 里的普通容器一般共用网络，PID namespace 共不共用，要看 Pod 配置。

证据说明：Kubernetes 实测的 Task、PID 与父 shim 关联投影，未逐一采集全部网络空间句柄。

</details>

<details>
<summary>补充说明</summary>

本例是 containerd 1.7.29。没有逐个采集所有网络空间句柄。

</details>

<a id="步骤-4沿请求读源码"></a>

## 步骤 4：网络是在哪一步配上的

顺着 RunPodSandbox 的实现找到设置网络的位置，弄清是哪一层在调 CNI。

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

kubelet 先发 RunPodSandbox，运行时建好 sandbox 的网络环境并调用 CNI，接着 CreateContainer 带上 sandbox\_id 建业务容器，最后 StartContainer。网络在第一步就配好了，比任何业务容器都早。

在 containerd v1.7.29 的 Linux 实现里，CRI 插件先准备网络空间，再调 CNI 配接口、地址和路由。hostNetwork 这类配置会走别的分支。CNI 调用成功以后，DNS、Service、远端网络还得顺着真实的业务路径去看。

</details>

<a id="步骤-5对照失败阶段"></a>

## 步骤 5：同样没起来，先分清卡在哪个阶段

把 sandbox 建不起来和业务入口起不来放在一起比，各自先补哪项证据。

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

A 卡在 sandbox 和网络设置，FailedCreatePodSandBox、CNI ADD 失败、没有业务 Task，先查运行时对应的报错。B 已经过了 CreateContainer，sandbox 是 Ready 的，入口启动报错，先查 rootfs、入口、权限和资源。

业务容器没跑起来，不能直接怪到镜像头上，也别用手工 ctr run 去补 kubelet 的管理状态。调用超时的话，先查服务端最后到底做成了什么、对象是谁，再决定怎么重试。

</details>

<details>
<summary>补充说明</summary>

A、B 两组输出是教学推演。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="cri-把哪些职责分开"></a>

### 一次 Pod 创建，经过哪几层接口

CRI v1 把 RuntimeService 和 ImageService 分开，前者管 Pod sandbox、容器生命周期、执行和状态，后者管镜像。CreateContainer 明确引用 pod\_sandbox\_id，同时带着容器配置和 sandbox 配置，StartContainer 再把建好的对象跑起来。

kubelet 定期望、持续调谐，运行时完成 CRI 操作，CNI 规定网络附件的协议，真正的命名空间和转发由 Linux 提供。排查时顺着这个调用方向找卡在哪个阶段，别把每个接口名都当成一个常驻进程。

<a id="共享网络不等于所有东西共享"></a>

### 共用了网络，还有哪些要分开看

常见的 Linux Pod 里，业务容器都加入 sandbox 的网络空间，共用 IP 和端口。所以一个容器已经在某个地址上监听 8080，另一个一般就没法再占同一地址的 8080。

挂载命名空间和可写根层一般各管各的，卷共不共享看 Pod 配置。PID namespace 要结合 shareProcessNamespace、hostPID 这些选项判断，hostNetwork 和别的运行时也可能走不同的实现路径。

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

Pod 的业务容器已经 Running，请求却失败了。只看到 sandbox 是 Ready，能确定下面哪一项？

1. 地址池还能给新 Pod 分配地址
2. Pod 里的业务端口已经开始监听
3. sandbox 的创建阶段已经成功
4. 同节点的 Service 转发工作正常

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

sandbox Ready 只说明创建阶段过了。

其余三项都和网络沾边，看着像是 Ready 能顺带担保的，其实一项也担保不了：地址池有没有余量、业务有没有在监听、Service 数据面健不健康，都得另外查。下一步进对应的命名空间看监听、核对实际地址，再发请求验证。

</details>

## 独立复现与预检

可以先离线读 Kubernetes 实验包里的 k8s-cri-task-cgroup 观察。要在测试节点上只读核对，先从自建 Pod 的 UID 找到当前业务 ID 和 sandbox ID，还要有现成的 CRI endpoint 和读取权限。查询超时或身份对不上就停。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 -m json.tool observations.json
crictl --timeout 5s inspect "$OWN_CONTAINER_ID"
crictl --timeout 5s inspectp "$OWN_SANDBOX_ID"
```

预期与验证：讲清 Pod UID、sandbox ID 和业务 ID 各指向什么对象，再用节点样本把 Task PID 和父 shim 关联起来。源码里的创建分支和实测投影里采到的关系，分开判断。


## 清理

离线阅读和只读 inspect 都不会建对象。要是建了教学 Pod，按实验包的 UID 回执清理，只回收本次的 Namespace，然后再看一遍本次的 Task、sandbox 和业务容器记录都没了。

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

- [容器配置查得到，Task 列表里却没有它](shim-task.md)
- [ADD 失败了，那个 IP 还占着吗？](cni-ipam.md)
- [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)
- [刚报完创建超时，容器名又说被占了](cri-timeout.md)

上一篇：[镜像都拉完了，容器的根目录在哪？](image-snapshot.md) · 下一篇：[左边发出去了，右边没收到，帧卡在了哪一段？](veth-pair.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
