<a id="管理面与下游"></a>

# 管理界面说 Unavailable，下游集群未必出事

先认清手里的 context 走的是管理代理还是下游直连，再从直连入口读 API、看工作负载、发一次业务请求。Helm release、agent 和隧道各属一层，放到最后分开读。

## 本课问题

管理界面显示 Unavailable。目标集群和上面的应用此刻到底怎样，怎么绕开管理面直接看？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/management-plane) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1区分管理面与下游上下文"></a>

## 步骤 1：先看清 context 走的是哪条路

读一下已有的 context 和当前选的是哪个，弄清入口是管理代理还是下游直连，后面的读取属于哪个集群、用的谁的身份。

### 操作

```bash
kubectl config get-contexts
kubectl config current-context
```

<details>
<summary>看输出与解释</summary>

```text
（教学推演样例：列出管理面上下文与下游直连上下文，当前上下文以实际为准）
```

context 的名字只是个标签，它到底走哪个入口、用哪份凭据，要在授权范围内另外看。管理代理 context 和下游直连 context 可能连的是同一个集群，但走的通道不一样，光看名字说明不了已经绕开了管理面。

Rancher、Helm、GitOps 是不同的管理工具或控制层，通过 API 等方式往下游施加期望。下游集群有自己的 API Server、etcd、控制器和 kubelet。Rancher 场景可以提前备好合适的 kubeconfig 或 ACE（Authorized Cluster Endpoint），是不是真的直连、眼下有没有权限，要分开看，凭据内容不展示。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演，列的是管理面和下游直连两类 context，当前 context 以实际为准。

</details>

<a id="步骤-2直连下游验证-api-与节点"></a>

## 步骤 2：从直连入口读下游

先看清 downstream 确实是获授权的直连入口，再分别读 readyz、Node 状态和 Pod 列表。先把采样结果存下来，再去和管理界面比。

### 先预测

只是 Rancher server 挂了，下游控制面、节点和应用都没别的问题，业务请求也不经过管理面。这时候已经在跑的工作负载会怎样？

1. 下游工作负载立即停止
2. 所有下游 Pod 都被驱逐
3. 下游 API 自动变成只读并拒绝写入
4. 工作负载继续运行，相关管理操作受阻

### 操作

```bash
kubectl --context=<downstream> get --raw '/readyz?verbose'
kubectl --context=<downstream> get nodes
kubectl --context=<downstream> get pods -A --field-selector=status.phase!=Running
```

<details>
<summary>看输出与解释</summary>

```text
readyz check passed
nodes Ready
非 Running Pod 列表为空（教学推演样例）
```

教学输出里，目标 API Server 的 readyz 通过，节点 Ready，筛出来的非 Running Pod 是空的。这几项只覆盖各自的采样和字段。Running 不等于 Ready，这个筛选也漏掉了 Running 里容器在重启或未就绪的情况，Completed 这类非 Running 也不一定是异常。

接着看目标工作负载的条件、事件、重启和端点，再发业务请求，判断被测的这条路有没有受影响。管理查询失败了，这组下游证据照样要从直连路径拿。

答案：第 4 项。

题目限定了下游没有自己的故障，它的控制器和 kubelet 照常处理本地的期望。Rancher 挂了，依赖它的 UI、provisioning、升级和集中管理会受影响，但已经在跑的进程不会因为管理面离线就停下。

管理面不是下游的控制面，它停了，下游的控制器照样干活。驱逐要去查下游自己的控制器、节点或 kubelet 事件，权限被拒查具体身份，写入受限查 API/etcd 状态，这些都不能拿管理界面的状态顶替。在真实环境里，还是要用直连读到的对象状态和业务请求，看下游是不是另有故障。

</details>

<a id="步骤-3用业务请求做最终判据"></a>

## 步骤 3：从下游客户端发一次业务请求

光看状态还不够，用本课的客户端打一次目标 Service，看这次请求能不能拿到预期的正文。先按 lab 把这组独占对象建好。

### 操作

```bash
kubectl --context=<downstream> -n atlas-mgmt exec client -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>看输出与解释</summary>

```text
atlas-web
（教学推演样例；需先按 lab 创建后端与客户端）
```

这次教学请求返回 atlas-web，模型里这条集群内的访问路径是通的。API 就绪、工作负载状态和一次业务响应各管一层，不是把同一个结论证了三遍。

三者放在同一个时间窗口里对，就能判断所测目标和路径的情况。外部入口或别的业务也在报错的话，再按各自的路径去查。管理通道和业务可能同时出问题，那就各查各的。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演，要先按 lab 建好后端和客户端。

</details>

<a id="步骤-4核对-helm-release-状态"></a>

## 步骤 4：Helm 的 release 记录单独读

先看清 Helm 用的是哪个上下文、命名空间和 release。history 和 ./chart 的 dry-run 是独立的示例，lab 建完裸 Pod 以后不会自动有这些对象。

### 操作

```bash
helm list -n atlas-mgmt
helm history atlas-web -n atlas-mgmt
helm upgrade atlas-web ./chart -n atlas-mgmt --dry-run
```

<details>
<summary>看输出与解释</summary>

```text
（教学推演样例：release 状态 deployed/failed；dry-run 渲染清单不应用）
```

Helm 3 默认把 release 元数据存成所在命名空间里的 Secret，名字按命名空间划分。升级时会拿旧清单、线上实际状态和新清单做三方合并，并不是把线上对象整个覆盖掉。

release=failed 只说明这次 Helm 操作没成功，工作负载可能还在跑，或者只更新了一部分，要接着读实际对象。--dry-run 只渲染不应用，但渲染出来的东西可能含敏感清单，要受控处理。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演，release 状态是 deployed 或 failed，dry-run 只渲染清单。没有对应的 release 或合法的 ./chart 时，记一句这项观察不适用，不要临时去建或改。

</details>

<a id="步骤-5定位管理通道agent-与隧道"></a>

## 步骤 5：再查 agent 和管理侧的连接记录

用同一个目标、同一个时间窗口，去读下游 agent 的状态和日志，看查询通道怎么样了。没有 cattle-system 的话，记下这一支不适用。

### 操作

```bash
kubectl --context=<downstream> -n cattle-system get pods
kubectl --context=<downstream> -n cattle-system logs deploy/cattle-cluster-agent --tail=50
```

<details>
<summary>看输出与解释</summary>

```text
（教学推演样例：cattle-cluster-agent Running 或异常；日志含隧道连接错误）
```

Rancher 架构里，管理侧的 cluster controller 和下游的 cattle-cluster-agent 一起负责资源观察和管理通道。连接是 agent 主动建的，隧道、认证和重连的情况都要看对应日志，agent 是 Running 说明不了通道正常。

Rancher 的下游通信文档里还写了一条备用路径。在文档说的 RKE2 或 K3s 部署里，cluster agent 不可用时，节点上的 rancher-system-agent 可以向 cluster controller 建隧道。眼前这次请求走的是哪条，得看那个时段的连接日志。

agent、隧道或 Rancher server 报错，可以当作管理查询失败的调查方向，但还是要和直连下游的结果对照。只是怀疑管理面，就别去重启没有异常证据的业务。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演，cattle-cluster-agent 可能是 Running 或异常，日志里带隧道连接错误。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="单集群边界与管理面分层"></a>

### 下游自己的控制和管理通道，各靠什么

下游 Kubernetes 的 API Server、etcd、控制器、调度器和 kubelet 负责写入、调谐、调度和运行。Rancher、Helm、GitOps 这些工具或系统往下游施加期望，但不同管理产品的身份和依赖各不相同，不能混成一套服务来说。

业务路径不经过管理面、下游本身也没别的故障时，管理面失败只影响相关的管理操作，本地进程和调谐照常。实际的应用也可能依赖集中身份、配置或外部管理服务，受没受影响要沿具体路径发请求去验。

先看 Rancher 版本和下游集群是怎么被管的。正常情况下，cattle-cluster-agent 主动向管理侧的 cluster controller 打开隧道。要查备用路径，先确认这个部署支持 rancher-system-agent 接管连接，再把节点端的建连、重试时间和管理侧日志放在一起看。只看进程活没活着，分不清请求走了哪条通道。

提前备好获授权的 kubeconfig 或 ACE，管理面出问题时就多一条独立的访问路。用之前还要看 endpoint 是不是真的直连、凭据眼下能不能用、身份能管到哪，凭据内容不输出。先查上下文和真实请求，不要凭管理 UI 就给所有工作负载下结论。

<a id="helm-release-机制与影响证明顺序"></a>

### release 修订和业务状态，各下各的结论

Helm 3 默认用 Secret 存 release 元数据，release 名在命名空间内唯一。升级时的三方合并参考旧清单、线上状态和新清单。线上有漂移时，按对象类型和实际合并结果去看哪些字段保留了下来。

history 读修订，rollback 指向某个历史修订，upgrade --dry-run 只渲染不应用。failed 可能留下一部分更新，或者旧对象还在跑，所以读完 release 状态，还要对照 API 对象、事件和业务请求。别为了解开等待去删 release Secret，那会把历史和回滚信息一起丢掉。

直连 API、节点、目标工作负载和业务请求拿到的证据，再和管理通道、Rancher server、Helm 记录按时间对齐。两条线可以分头查，业务成功，管理通道不一定健康；管理通道失败，业务也不一定受了影响。

管理面和下游直连用的权限可能不一样。把入口、身份、目标、时间和读数一起记下来，以后就能按同样的条件复查。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 管理面 | 这次查询实际经过哪个代理 |
| cluster agent 与隧道 | 连接方向和重连时刻是什么 |
| 下游 API Server | 直连用的是哪个 endpoint |
| 下游控制器 | 哪个控制器在处理期望 |
| 工作负载 Pod | 运行和就绪分别看哪里 |
| 业务请求 | 正文是不是来自目标后端 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

Rancher UI 显示 Unavailable，同一时段从直连入口读下游，readyz 通过，目标业务请求也成功。接下来先往哪个方向查？

1. 立即重启全部下游工作负载
2. 认定下游宕机，开始灾备切换
3. 优先定位管理通道，查 agent 与隧道
4. 升级下游 Kubernetes 来修复

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

直连和业务两边的证据都指向管理查询通道，先看 cattle-cluster-agent、隧道和 Rancher server。两条路径表现不一样，多半是这一段的原因，具体是什么还要看日志。

UI 上的 Unavailable 说的是管理通道，手上的直连证据并不支持去动下游。agent 记录要是正常，再去查管理侧的 controller 和 server。后面业务证据要是出了异常，也要按新的时间和路径去查实际影响。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

管理查询和业务请求，各自拿到了什么？

获授权的下游直连 API 可用、节点健康，业务请求不经过管理面。管理通道和应用异常可以各自变化，只在同一个窗口里比。

| 组别 | 管理查询通道 | 下游业务请求 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 查询正常 | 返回预期正文 | 管理查询与业务请求都成功 | 管理查询和目标业务请求都通了，按所测的路径和窗口记下来就行。 | 对一下管理记录、直连对象和业务响应的时间，以及是不是同一个目标集群。 |
| B | 查询正常 | 未返回预期正文 | 管理查询成功，业务请求失败 | 管理面能读到集群，不代表应用和数据面没问题。 | 把同一时段的应用事件、端点条件和失败响应放在一起，接着查实际的业务路径。 |
| C | 查询失败 | 返回预期正文 | 管理查询失败，业务正文正常 | 管理通道断了，模型里的下游业务照样能自己响应。 | 先把直连结果和正文留好，再拿同一时段的管理侧和 agent 日志去查通道。 |
| D | 查询失败 | 未返回预期正文 | 管理与业务请求都失败 | 两边可能同时出问题，时间挨得近，也证明不了是管理故障拖垮了业务。 | 下游应用、端点和管理通道的记录分开读，比一比各自从什么时候开始失败。 |

</details>

## 独立复现与预检

只在可丢弃的测试集群里，用获授权的 kubectl 身份操作，先确认当前上下文确实是本课目标下游的直连入口。可以建独占 Namespace atlas-mgmt，以及里面的后端、客户端 Pod 和 Service。Helm、Rancher 是可选观察，没有对应组件或 release 时记为不适用。碰到这几种情况就先停下：已有同名对象不归本课，镜像拉不到，直连 readyz 失败，或者 65 秒还没 Ready。弄清归属以后再清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config get-contexts
kubectl get --raw '/readyz?verbose'
kubectl get nodes
kubectl get pods -A --field-selector=status.phase!=Running
kubectl create namespace atlas-mgmt
kubectl -n atlas-mgmt apply -f - <<'EOF'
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
    command: ["/bin/sh","-ec","printf '%s\n' atlas-web > /work/index.html; exec httpd -f -p 8080 -h /work"]
    ports: [{containerPort: 8080}]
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
---
apiVersion: v1
kind: Pod
metadata:
  name: client
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 3600"]
EOF
kubectl -n atlas-mgmt wait --for=condition=Ready pod/web pod/client --timeout=65s
kubectl -n atlas-mgmt exec client -- wget -T 2 -q -O - http://atlas-web/
helm list -n atlas-mgmt
kubectl -n cattle-system get pods
```

预期与验证：把所访问 API 的 readyz、节点和目标 Pod 的条件、本课 Service 的正文分别记下来。非 Running 的筛选代替不了 Ready、重启和事件检查。Helm 和 cattle-system 有什么记什么。lab 不建 Helm release，也不制造管理面中断。真实故障时业务会不会受影响，它回答不了。只建本课的测试对象，不重启已有的工作负载，也不改管理面。


## 清理

看清 atlas-mgmt 的归属后，执行 kubectl delete namespace atlas-mgmt --wait=true，再执行 kubectl get namespace atlas-mgmt --ignore-not-found，应当没有输出。只删本课的 Namespace，不改 Rancher、Helm release 或 cattle-system。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：上下文、API、release、agent 与业务响应均为教学推演，未在真实集群执行。Rancher 管理通道和独立访问依据所列架构资料，Helm 3 默认 Secret 存储与三方合并依据所列文档。

配套现场实验未覆盖管理面故障，lab 不制造 Rancher 中断，也不创建 Helm release。备用路径见下方 Rancher 的下游通信文档，课堂没有采集切换日志。健康结论限于实际检查的目标、路径和窗口。

内容修订：1。

- [Rancher 文档：与下游用户集群通信](<https://ranchermanager.docs.rancher.com/reference-guides/rancher-manager-architecture/communicating-with-downstream-user-clusters>)
- [Rancher 文档：Rancher Manager 架构](<https://ranchermanager.docs.rancher.com/reference-guides/rancher-manager-architecture>)
- [Helm 文档：Helm 3 变更（Secret 存储与三方合并）](<https://helm.sh/docs/faq/changes_since_helm2/>)
- [Kubernetes 文档：Kubernetes 组件](<https://kubernetes.io/docs/concepts/overview/components/>)

</details>

## 关联课程与演练

- [动手维护之前，哪些读数让你停下来？](cluster-ops.md)
- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [两次都是 Forbidden，拦下请求的是同一层吗？](api-admission.md)
- [请求一直成功，发布却卡住了](rollout.md)
- [断线回来，拿旧的 resourceVersion 还接得上吗？](etcd-watch.md)

上一篇：[动手维护之前，哪些读数让你停下来？](cluster-ops.md) · 下一篇：[多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
