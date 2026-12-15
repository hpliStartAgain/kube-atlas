<a id="管理面与下游"></a>

# 管理界面的状态，去下游再核对

先识别管理代理与下游直连入口，再分别检查 API、工作负载和业务请求。Helm release、agent 与隧道放在各自层面读取，按实际证据判断影响范围。

## 本课问题

管理界面显示 Unavailable，怎样直接核对目标集群与应用此刻的状态？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/management-plane) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1区分管理面与下游上下文"></a>

## 步骤 1：先确认上下文指向哪条访问路径

读取已有 context 与当前选择，核对入口是管理代理还是下游直连，确定后续读取属于哪个集群与身份。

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

context 的名字只是标签，还需在授权范围内确认它所用的入口与凭据。管理代理 context 与下游直连 context 可能访问同一个集群，却依赖不同通道，不能按名字认定已绕过管理面。

Rancher、Helm、GitOps 是不同的管理工具或控制层，经 API 等方式施加期望。下游集群有自己的 API Server、etcd、控制器与 kubelet。Rancher 场景可事先准备合适的 kubeconfig 或 ACE（Authorized Cluster Endpoint），是否真正直连、当前是否有权限要分别确认，不展示凭据内容。

</details>

<a id="步骤-2直连下游验证-api-与节点"></a>

## 步骤 2：从已确认的直连入口读下游

确认 downstream 是获授权的直连入口后，分别读 readyz、Node 状态和 Pod 列表。先保存采样结果，再与管理界面比较。

### 先预测

只发生 Rancher server 不可用，下游控制面、节点与应用没有其他故障，业务请求不经过管理面。在这个模型中，已有工作负载会怎样？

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

教学输出中，目标 API Server 的 readyz 通过，节点 Ready，非 Running Pod 的筛选结果为空。这些只覆盖相应采样与字段：Running 不等于 Ready，筛选还会遗漏 Running 中的容器重启或未就绪，Completed 等非 Running 也未必是异常。

继续按目标工作负载查看条件、事件、重启和端点，再发业务请求，判断被测路径的影响。管理查询失败时，仍需沿直连路径取得这组下游证据。

答案：第 4 项。

这里限定下游没有独立故障，其控制器与 kubelet 可继续处理本地期望。Rancher 不可用会影响依赖它的 UI、provisioning、升级或集中管理，但不会仅凭管理面离线就停止已有进程。

驱逐要查下游自己的控制器、节点或 kubelet 事件。权限拒绝查具体身份，写入限制查 API/etcd 状态，不能由管理界面状态代替这些证据。实际环境中，继续用直连对象状态与业务请求核对下游是否存在独立故障。

</details>

<a id="步骤-3用业务请求做最终判据"></a>

## 步骤 3：从下游客户端发一次业务请求

在已有状态之外，使用本课客户端访问目标 Service，确认本次请求是否取得预期正文。先按 lab 准备该组独占对象。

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

这次教学请求返回 atlas-web，表示模型中这条集群内访问路径成功。API 就绪、工作负载状态和一次业务响应各提供一层证据，不是一个结论的重复证明。

把三者按同一时间窗口核对，可判断所测目标与路径的情况。若外部入口或其他业务也在报错，再按对应路径核对。管理通道与业务可能同时有问题，各自需要继续定位。

</details>

<a id="步骤-4核对-helm-release-状态"></a>

## 步骤 4：单独读取 Helm 的 release 记录

先确认 Helm 所用上下文、命名空间与 release。history 和 ./chart 的 dry-run 是独立示例，不属于 lab 创建裸 Pod 后必然存在的对象。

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

Helm 3 默认把 release 元数据存成其命名空间内的 Secret，名称按命名空间作用域。升级可结合旧清单、线上实际状态与新清单，采用相应三方合并处理，而不是简单把整个线上对象覆盖。

release=failed 只说明 Helm 操作未成功，工作负载可能仍运行或部分更新，要继续读实际对象。--dry-run 渲染而不应用，但渲染内容仍可能包含敏感清单，需受控处理。没有相应 release 或合法 ./chart 时，应记录该观察不适用，不临时创建或修改它们。

</details>

<a id="步骤-5定位管理通道agent-与隧道"></a>

## 步骤 5：再查 agent 与管理侧连接记录

用同一目标与时间窗口读取下游 agent 状态及日志，核对查询通道。cattle-system 不存在时记录该分支不适用。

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

Rancher 架构中的管理侧 cluster controller 与下游 cattle-cluster-agent 参与资源观察和管理通道。agent 主动建立连接，具体隧道、认证与重连状态需要对应日志，Running 本身不能证明通道正常。

Rancher 的下游通信文档还描述了一条备用路径。在文档所述的 RKE2 或 K3s 部署中，cluster agent 不可用时，节点上的 rancher-system-agent 可以向 cluster controller 建立隧道。要判断眼前这次请求走了哪条路，得看对应时段的连接日志。

agent、隧道或 Rancher server 的错误可以作为管理查询失败的调查方向，但仍应与直连下游结果对照，不因怀疑管理面就重启无证据异常的业务。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="单集群边界与管理面分层"></a>

### 下游本地控制与管理通道，分别依赖什么

下游 Kubernetes 的 API Server、etcd、控制器、调度器与 kubelet 承担写入、调谐、调度和运行。Rancher、Helm、GitOps 等工具或系统向它施加期望，但不同管理产品的身份与依赖不能混称为同一套服务。

在业务路径不经管理面、下游自身无其他故障的模型中，管理面失败影响相关管理操作，本地进程与调谐仍可继续。实际应用也可能依赖集中身份、配置或外部管理服务，是否受影响要沿具体路径发请求验证。

先核对 Rancher 版本和下游集群的管理方式。正常情况下，cattle-cluster-agent 主动向管理侧的 cluster controller 打开隧道。若要查备用路径，先确认该部署支持 rancher-system-agent 接管连接，再把节点端的建连、重试时间与管理侧日志放在一起看。只看进程是否存活，分不清请求经过哪条通道。

预先准备获授权的 kubeconfig 或 ACE，可在管理面有问题时提供独立访问选择。仍需确认 endpoint 确实直连、凭据当前可用和身份范围，不输出凭据内容。先查上下文与真实请求，不凭管理 UI 就判定所有工作负载状态。

<a id="helm-release-机制与影响证明顺序"></a>

### release 修订与业务状态，不共用一个结论

Helm 3 的默认 Secret 存储保存 release 元数据，release 名以命名空间为范围。升级三方合并参考旧清单、线上状态与新清单。遇到线上漂移时，按对象类型与实际合并结果核对哪些字段被保留。

history 读取修订，rollback 指向历史修订，upgrade --dry-run 渲染不应用。failed 可能留下部分更新或仍运行的旧对象，读 release 状态后，还要对照 API 对象、事件与业务请求。不能删除 release Secret 来处理等待，这会损失历史与回滚信息。

从直连 API、节点、目标工作负载与请求取得证据，再将它们与管理通道、Rancher server、Helm 记录按时间对应。两条调查可以分别进行，业务成功不能代替管理通道健康，管理通道失败也不能代替业务影响证据。

管理面和下游直连可能使用不同权限。把入口、身份、目标、时间和读数一同记录，后续即可按相同条件复查。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 管理面 | 查询实际经过哪个代理 |
| cluster agent 与隧道 | 连接方向和重连时刻是什么 |
| 下游 API Server | 直连使用哪个 endpoint |
| 下游控制器 | 哪个控制器处理期望 |
| 工作负载 Pod | 运行和就绪分别看哪里 |
| 业务请求 | 正文是否来自目标后端 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

Rancher UI 显示 Unavailable，同一时段直连下游 readyz 通过，目标业务请求也成功。先按哪个方向继续？

1. 立即重启全部下游工作负载
2. 认定下游宕机，开始灾备切换
3. 优先定位管理通道，查 agent 与隧道
4. 升级下游 Kubernetes 来修复

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

当前直连与业务证据支持先查管理查询通道，核对 cattle-cluster-agent、隧道与 Rancher server。它们解释了两条路径表现不同的可能性，尚需日志定位具体原因。

这些证据没有支持重启全部业务、灾备切换或升级下游。若 agent 记录正常，再查管理侧 controller 与 server，若后续业务证据出现异常，也要按新的时间与路径调查实际影响。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

管理查询和业务请求，各自得到了什么？

模型固定获授权的下游直连 API 可用、节点健康，业务请求不经过管理面。管理通道与应用异常可独立变化，只比较同一窗口。

| 组别 | 管理查询通道 | 下游业务请求 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 查询正常 | 返回预期正文 | 管理查询与业务请求都成功 | 管理查询与目标业务请求各自成功，按所测路径和窗口记录即可。 | 核对管理记录、直连对象和业务响应的时间及目标集群。 |
| B | 查询正常 | 未返回预期正文 | 管理查询成功，业务请求失败 | 管理能读到集群，并不排除应用或数据面问题。 | 对照同一时段的应用事件、端点条件与失败响应，继续查实际业务路径。 |
| C | 查询失败 | 返回预期正文 | 管理查询失败，业务正文正常 | 管理通道受阻时，模型中的下游业务仍可独立响应。 | 先保留直连与正文，再按同一时段的管理侧和 agent 日志核对通道。 |
| D | 查询失败 | 未返回预期正文 | 管理与业务请求都失败 | 两项失败可同时出现，时间相近也不能单独证明管理故障导致业务失败。 | 分别读取下游应用、端点与管理通道记录，比较各自开始失败的时间。 |

</details>

## 独立复现与预检

只在可丢弃测试集群使用获授权的 kubectl 身份，先确认当前上下文确为本课目标下游直连入口。可创建独占 Namespace atlas-mgmt 与其中后端、客户端 Pod 和 Service。Helm、Rancher 为可选观察，没有相应组件或 release 时记录不适用。已有同名对象不属于本课、镜像不可用、直连 readyz 失败，或 65 秒未 Ready 时停止，确认归属后清理。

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

预期与验证：分别记录所访问 API 的 readyz、节点与目标 Pod 条件，以及本课 Service 的正文。非 Running 筛选不能替代 Ready、重启和事件检查。Helm 与 cattle-system 按实际存在情况记录，lab 不创建 Helm release，也不制造管理面中断，因此不证明真实故障期间所有业务无影响。只创建本课测试对象，不重启既有工作负载或修改管理面。


## 清理

核对 atlas-mgmt 归属后，执行 kubectl delete namespace atlas-mgmt --wait=true，再执行 kubectl get namespace atlas-mgmt --ignore-not-found，确认没有输出。只删除本课 Namespace，不修改 Rancher、Helm release 或 cattle-system。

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

- [维护前，逐项查版本、健康和预算](cluster-ops.md)
- [沿 Service 查一次连接失败](service-path.md)
- [换个身份创建 Pod](api-admission.md)
- [发布进度和业务响应，分别看](rollout.md)
- [WATCH 断了，旧版本还能接着用吗？](etcd-watch.md)

上一篇：[维护前，逐项查版本、健康和预算](cluster-ops.md) · 下一篇：[多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
