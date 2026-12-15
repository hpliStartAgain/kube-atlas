# 管理面与下游

划清单集群边界：管理面（Rancher/Helm）故障不等于下游工作负载故障。用直连 API、工作负载健康与业务请求三层证据证明下游是否受影响，再定位管理通道。

从 API 对象到请求成功 · 第 18 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/management-plane) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 管理面 | 查询是否经过管理代理 |
| cluster agent 与隧道 | 连接方向与重连时间是什么 |
| 下游 API Server | 直连使用哪个访问入口 |
| 下游控制器 | 期望状态由谁调谐 |
| 工作负载 Pod | 就绪和运行分别看哪里 |
| 业务请求 | 响应是否来自预期后端 |

## 本课问题

管理面故障时，如何证明下游集群与工作负载是否真的受影响？

## 步骤 1：区分管理面与下游上下文

排障先分清『通过管理面看』与『直连下游看』。两者结论可能完全不同。

### 操作

```bash
kubectl config get-contexts
kubectl config current-context
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（教学推演样例：列出管理面上下文与下游直连上下文，当前上下文以实际为准）
```

管理面（Rancher server、Helm、GitOps 控制器）是叠加在下游集群之上的管理层，经 API 或代理操作下游；下游集群有自己的 apiserver、etcd、控制器与 kubelet。Rancher 场景下可导出 kubeconfig 或用 ACE（Authorized Cluster Endpoint）直连下游，绕过管理面。输出为教学推演样例。

</details>

## 步骤 2：直连下游验证 API 与节点

管理面不可用时，直连下游是判断真实状态的第一手证据。

### 先预测

Rancher server 完全不可用，先预测下游已运行工作负载的状态？

1. 下游工作负载立即停止
2. 下游全部 Pod 被驱逐
3. 下游 API 变为只读，拒绝写入
4. 工作负载继续运行，管理受阻

### 操作

```bash
kubectl --context=<downstream> get --raw '/readyz?verbose'
kubectl --context=<downstream> get nodes
kubectl --context=<downstream> get pods -A --field-selector=status.phase!=Running
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
readyz check passed
nodes Ready
非 Running Pod 列表为空（教学推演样例）
```

直连 readyz 通过、节点 Ready、无异常 Pod，说明下游控制面与节点健康，管理面故障没有传导到运行层。这一步不依赖管理面是否在线。输出为教学推演样例。

答案：第 4 项。

下游集群有独立的控制面与 kubelet，本地调谐不依赖管理面在线；Rancher 经 cluster agent 隧道操作下游，管理面不可用阻断的是 provisioning、升级、UI 等管理操作，不是已运行工作负载。如何区分其他选项：工作负载停止需要下游自身故障（节点、控制面或应用），与管理面在线无直接因果；驱逐由下游控制器或 kubelet 触发；下游 API 只读通常源于 etcd 配额或授权，与管理面无关。验证就是直连 readyz、节点与业务请求。

</details>

## 步骤 3：用业务请求做最终判据

状态健康不等于业务可用。端到端请求是『下游是否受影响』的最终证据。

### 操作

```bash
kubectl --context=<downstream> -n atlas-mgmt exec client -- wget -T 2 -q -O - http://atlas-web/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
atlas-web
（教学推演样例；需先按 lab 创建后端与客户端）
```

从下游集群内的客户端真实请求 Service 并拿到正文，证明数据面端到端可用。三层证据齐全（API 健康、工作负载健康、业务成功）才能宣布下游未受影响；缺任何一层都要继续查。输出为教学推演样例。

</details>

## 步骤 4：核对 Helm release 状态

Helm 失败常表现为 release 状态异常，但工作负载可能仍在运行。两者要分开看。

### 操作

```bash
helm list -n atlas-mgmt
helm history atlas-web -n atlas-mgmt
helm upgrade atlas-web ./chart -n atlas-mgmt --dry-run
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（教学推演样例：release 状态 deployed/failed；dry-run 渲染清单不应用）
```

Helm 3 把 release 元数据存为 release 命名空间里的 Secret，名称按命名空间作用域；升级用三方战略合并补丁（旧清单、线上实际状态、新清单），能处理线上漂移。release failed 不等于工作负载已回滚或停止，要核对实际对象；--dry-run 只渲染不应用。输出为教学推演样例。

</details>

## 步骤 5：定位管理通道：agent 与隧道

确认下游健康后，管理面故障的嫌疑集中在管理通道本身。

### 操作

```bash
kubectl --context=<downstream> -n cattle-system get pods
kubectl --context=<downstream> -n cattle-system logs deploy/cattle-cluster-agent --tail=50
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（教学推演样例：cattle-cluster-agent Running 或异常；日志含隧道连接错误）
```

Rancher 为每个下游集群运行一个 cluster controller（管理面侧）与一个 cluster agent（cattle-cluster-agent，下游侧），agent 向 controller 开隧道；controller WATCH 下游资源并调谐期望状态。agent 不可用时，RKE2/K3s 节点上的 rancher-system-agent 可建立隧道兜底。agent 或隧道故障解释『UI 显示 Unavailable 但下游健康』。本步为教学推演，cattle-system 是否存在以集群为准。

</details>

## 原理深读

### 单集群边界与管理面分层

下游集群是自包含的 Kubernetes：apiserver、etcd、控制器、调度器与 kubelet 独立完成写入、调谐、调度与运行。管理面（Rancher server、Helm、GitOps 控制器）是叠加层，经下游 API 或代理施加期望，本身不在工作负载的请求路径上。因此管理面故障阻断的是管理操作（创建集群、升级、UI 展示、集中授权），不是已运行工作负载；下游本地调谐持续进行。

Rancher 的具体机制：每个下游集群对应管理面侧一个 cluster controller 与下游侧一个 cluster agent（cattle-cluster-agent），agent 向 controller 开隧道，controller WATCH 下游资源变化并把当前状态调谐到期望状态、配置访问控制；

cluster agent 不可用时，RKE2/K3s 每个节点上的 rancher-system-agent 可建隧道兜底。直连下游可导出 kubeconfig 或用 ACE（Authorized Cluster Endpoint），官方建议导出 kubeconfig 以便 Rancher 不可用时仍能访问集群。

反例：把管理面 Unavailable 直接当下游故障；为『修复』管理面去重启下游工作负载；认为管理面在线是工作负载运行的前提。证明下游状态必须用直连证据，而不是管理面 UI。

### Helm release 机制与影响证明顺序

Helm 3 把 release 元数据存为 release 命名空间中的 Secret（默认存储驱动），release 名按命名空间作用域；升级采用三方战略合并补丁，同时考虑旧清单、线上实际状态与新清单，因此能保留或处理线上漂移，而不是简单覆盖。

helm history 列出修订，rollback 回到指定修订，upgrade --dry-run 渲染而不应用。release 状态 failed 只说明 Helm 操作未完成，工作负载可能部分更新、可能仍在运行，必须核对实际 API 对象与业务请求，不能只看 release 状态。

证明『下游是否受影响』的顺序：直连下游 readyz 与节点健康 → 工作负载 Pod 状态与事件 → 端到端业务请求 → 最后才处理管理通道（agent、隧道、Rancher server、Helm release）。

反例：仅凭 Rancher UI 或 helm status 下结论；不查线上漂移就 rollback；删除 release Secret 来『修复』卡住的 release（丢失历史与回滚能力）；把管理面升级失败当成下游需要回滚。权限边界：管理面操作与下游直连使用不同凭据与授权，排障时确认所用上下文的权限范围，避免越权。

## 迁移练习

Rancher UI 显示集群 Unavailable，但直连下游 readyz 通过、业务请求正常。最合理的结论与下一步是什么？

1. 立即重启下游全部工作负载恢复
2. 判定下游已宕机并启动灾备切换流程
3. 判定管理通道故障，查 agent 与隧道
4. 升级下游 Kubernetes 版本修复

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

直连 API 健康且业务成功，证明下游运行层正常；Unavailable 反映的是管理面到下游的通道状态，嫌疑在 cattle-cluster-agent、隧道或 Rancher server，应查 agent Pod 与日志、隧道连通性。其他选项何时再考虑：重启工作负载适用于下游自身异常，本题无证据且会制造中断；灾备切换适用于下游确实不可用，直连证据已否定；升级下游与管理通道故障无因果，属无关变更。若 agent 正常，再查管理面侧 cluster controller 与 Rancher server 健康。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

管理通道的状态能代表下游业务状态吗？

已获授权的直连下游 API 可用，节点健康。业务请求不经过管理面。管理通道与应用异常独立，只比较同窗口观察。

| 组别 | 管理通道 | 下游业务请求 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 查询正常 | 返回预期正文 | 管理查询与业务请求均成功 | 本次管理查询和业务请求都成功，各自只证明所测路径与窗口，不代表所有管理或业务功能正常。 | 对齐管理查询、直连对象状态和业务正文的采样时间，确认请求命中预期下游集群。 |
| B | 查询正常 | 未返回预期正文 | 管理查询成功，业务验证失败 | 管理通道通畅不能排除应用或数据面故障。API 可用和 Pod 运行也不足以代替请求验证。 | 对照同窗口应用事件、后端就绪与业务响应，继续定位实际失败的请求路径。 |
| C | 查询失败 | 返回预期正文 | 管理查询失败，业务正文正常 | 管理路径受阻时，下游独立运行的业务仍可服务。不能用管理界面不可用代替业务中断证据。 | 核对直连下游状态和业务正文，再读取管理侧与 agent 的连接日志定位查询通道。 |
| D | 查询失败 | 未返回预期正文 | 管理与业务两项验证均失败 | 两项失败可同时存在，不能据同时发生就断言管理故障导致业务失败。仍需分别调查。 | 用直连下游 API 对照应用与后端事件，同时单独核对管理通道日志及两者开始失败的时间。 |

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限；helm 与 Rancher 为可选观察项，缺失时记录该分支不存在。允许创建临时 Namespace atlas-mgmt 及其中后端/客户端 Pod 用于业务验证。停止条件：Namespace 非本课所有、镜像不可用、直连 readyz 失败或 65 秒未 Ready 时停止并清理。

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

预期与验证：直连 readyz 通过、节点 Ready、业务请求返回正文，三层证据证明下游健康；helm 与 cattle-system 观察项按集群实际存在情况记录，缺失时标注分支不存在。本实验不修改管理面、不重启工作负载。

## 清理

kubectl delete namespace atlas-mgmt --wait=true，再 kubectl get namespace atlas-mgmt --ignore-not-found 确认为空。只删除本课 Namespace；不改动 Rancher、Helm release 或 cattle-system。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课命令输出（上下文、readyz、release、agent 状态）为教学推演样例，未在真实集群执行；Rancher cluster controller/cluster agent 隧道机制、rancher-system-agent 兜底与 ACE/kubeconfig 直连建议依据 Rancher 官方架构文档，Helm 3 Secret 存储与三方战略合并补丁依据 Helm 官方文档。配套现场实验未覆盖管理面，Rancher/Helm 观察项依赖读者环境，lab 已给出缺失分支。

- [Rancher 文档：与下游用户集群通信](<https://ranchermanager.docs.rancher.com/reference-guides/rancher-manager-architecture/communicating-with-downstream-user-clusters>)
- [Rancher 文档：Rancher Manager 架构](<https://ranchermanager.docs.rancher.com/reference-guides/rancher-manager-architecture>)
- [Helm 文档：Helm 3 变更（Secret 存储与三方合并）](<https://helm.sh/docs/faq/changes_since_helm2/>)
- [Kubernetes 文档：Kubernetes 组件](<https://kubernetes.io/docs/concepts/overview/components/>)

## 关联课程与演练

- [cluster-ops](cluster-ops.md)
- [service-path](service-path.md)
- [api-admission](api-admission.md)
- [rollout](rollout.md)
- [etcd-watch](etcd-watch.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
