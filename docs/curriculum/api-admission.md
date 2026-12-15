# API 准入链路

把一次 kubectl 请求拆成认证、授权、准入与校验四道门，用错误码与错误文本区分拒绝来源，并用服务端 dry-run 与 impersonation 安全复现。

从 API 对象到请求成功 · 第 2 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/api-admission) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubectl | 核对请求身份与范围 |
| API Server | 对照响应与审计时间 |
| 认证 | 身份由何种凭据识别 |
| 授权 | 哪些规则授予此动作 |
| 准入 | 对象字段受哪些约束 |
| etcd | 请求是否进入持久化 |

## 本课问题

kubectl 请求被拒绝时，如何区分是哪一道门拒绝的？

## 步骤 1：确认当前身份与权限清单

排障先回答『我是谁、我被允许做什么』。这两个查询不创建任何对象。

### 操作

```bash
kubectl auth whoami
kubectl auth can-i --list -n atlas-admit
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
USERNAME: kubernetes-admin
GROUPS: [system:masters system:authenticated]
（教学推演样例，实际身份以集群为准）
Resources   Verbs
pods        [get list watch create delete]
...
```

auth whoami 显示认证后的身份；auth can-i 通过 SelfSubjectAccessReview 询问授权层，不真正执行动作。管理员身份通常全权限，因此下一步要换一个受限身份才能看到拒绝。输出为教学推演样例。

</details>

## 步骤 2：用无绑定的 ServiceAccount 复现 403

授权拒绝需要真实证据。impersonation 让管理员以受限身份发请求，不改变任何绑定。

### 先预测

用一个存在但没有 RoleBinding 的 ServiceAccount  impersonation 创建 Pod，先预测 API 返回什么？

1. 401 Unauthorized，身份无法识别
2. 准入 webhook 拒绝请求
3. 422 校验失败，spec 不合法
4. 403 Forbidden，授权层拒绝

### 操作

```bash
kubectl create namespace atlas-admit
kubectl -n atlas-admit create serviceaccount limited-sa
kubectl --as=system:serviceaccount:atlas-admit:limited-sa auth can-i create pods -n atlas-admit
kubectl --as=system:serviceaccount:atlas-admit:limited-sa -n atlas-admit run test --image=busybox:1.36.1 --dry-run=server --command -- sleep 1
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
no
Error from server (Forbidden): pods is forbidden: User "system:serviceaccount:atlas-admit:limited-sa" cannot create resource "pods" in API group "" in the namespace "atlas-admit"
```

ServiceAccount 存在，认证通过；没有任何 RoleBinding 授予 create pods，授权层拒绝，返回 403 Forbidden，错误文本点名用户、动词、资源与命名空间。这与认证失败的 401 Unauthorized 是两道不同的门。--dry-run=server 让请求走完准入链路但不持久化。输出为教学推演样例，错误文本格式来自官方文档。

答案：第 4 项。

SA 对象存在且令牌有效，认证通过；没有绑定授予权限，授权层拒绝，返回 403，错误文本含 cannot create resource。如何区分其他选项：401 出现在令牌无效、过期或匿名被拒时，错误文本是 Unauthorized，此时先查令牌与认证配置；webhook 拒绝的错误文本会点名 admission webhook 名称，本题没有配置相关 webhook；422 出现在对象 schema 或字段校验失败时，错误文本是 is invalid 并列出字段，与权限无关。拿到错误先读文本里的门名，再决定查 RBAC、webhook 还是 spec。

</details>

## 步骤 3：服务端 dry-run 观察准入与校验

准入与校验的拒绝不需要真正创建对象就能复现，dry-run=server 是低风险取证手段。

### 操作

```bash
kubectl label namespace atlas-admit pod-security.kubernetes.io/enforce=restricted
kubectl -n atlas-admit apply --dry-run=server -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: privileged-test
spec:
  containers:
  - name: app
    image: busybox:1.36.1
    securityContext:
      privileged: true
EOF
kubectl -n atlas-admit run ok-test --image=busybox:1.36.1 --dry-run=server --command -- sleep 1
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Error from server (Forbidden): pods "privileged-test" is forbidden: violates PodSecurity "restricted:latest": privileged (container "app" must not set securityContext.privileged=true)
pod/ok-test created (server dry run)
```

PodSecurity 准入按命名空间标签执行 restricted 级别，privileged 容器被拒绝；合规 Pod 的 dry-run 通过。注意 dry-run=server 会经过变更与校验准入，但不写入 etcd；客户端 dry-run 只做本地校验，看不到准入结果。带副作用的 webhook 应尊重请求中的 dryRun 标志。输出为教学推演样例。

</details>

## 步骤 4：用审计记录定位拒绝阶段

错误文本给出门名，审计记录给出时间、身份与阶段，两者互相印证。

### 操作

```bash
# 仅在获准读取审计日志时执行（只读）：
# 在审计日志中按 user.username 与 objectRef 检索本次请求
kubectl -n atlas-admit get events
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
audit: stage=ResponseComplete, responseStatus.code=403, user.username=system:serviceaccount:atlas-admit:limited-sa, verb=create, objectRef.resource=pods
（教学推演样例）
```

审计按阶段记录请求：RequestReceived（进入处理链）、ResponseStarted（长请求响应头已发）、ResponseComplete（响应完成）、Panic（异常）。403 拒绝会留下 ResponseComplete 事件，含身份、动词、资源与响应码，可据此区分认证、授权与准入拒绝。审计策略决定记录哪些级别，未开启审计时只能依赖客户端错误与 API Server 日志。本步为教学推演。

</details>

## 步骤 5：授予最小权限并重新验证

修复权限要用最小范围验证：先 can-i，再 dry-run，最后真实创建并清理。

### 操作

```bash
kubectl -n atlas-admit create role pod-creator --verb=create,get,list --resource=pods
kubectl -n atlas-admit create rolebinding limited-sa-pods --role=pod-creator --serviceaccount=atlas-admit:limited-sa
kubectl --as=system:serviceaccount:atlas-admit:limited-sa auth can-i create pods -n atlas-admit
kubectl --as=system:serviceaccount:atlas-admit:limited-sa -n atlas-admit run test --image=busybox:1.36.1 --dry-run=server --command -- sleep 1
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
yes
pod/test created (server dry run)
```

Role 限定在本命名空间，只授予所需动词与资源；RoleBinding 把它绑到指定 SA。can-i 变 yes、dry-run 通过，说明授权门已修复。真实创建前仍要确认准入与校验也通过。排障时不要直接换 cluster-admin 绕过问题，那会掩盖真实的权限缺口。输出为教学推演样例。

</details>

## 原理深读

### 四道门的顺序、错误码与错误文本

请求进入 API Server 后依次经过：认证（确认身份，方式有客户端证书、bearer token、OIDC 等；失败返回 401 Unauthorized）、授权（判断该身份能否执行该动作，模式有 RBAC、Node、ABAC、webhook；拒绝返回 403 Forbidden，错误文本含 cannot 与资源动词）、

准入（内置插件与 webhook 对对象做变更和校验；拒绝文本点名插件或 admission webhook）、schema 与字段校验（不合法返回 422，文本为 is invalid 并列出字段），最后才写入 etcd。RBAC 的判定输入是请求属性：user、group、verb、resource、namespace 等；Role 是命名空间级，ClusterRole 是集群级，绑定决定作用范围。

准入内部先变更后校验：mutating webhook 可以修改对象（注入 sidecar、补默认字段），validating webhook 与 ValidatingAdmissionPolicy 做拒绝判定。

常见反例：把 403 当网络故障重试；把 webhook 超时当授权失败——webhook 的 failurePolicy 为 Fail 时超时拒绝请求，为 Ignore 时放行，两者要查 webhook 配置而不是 RBAC；用 cluster-admin 排障掩盖真实权限缺口。错误文本里的门名是第一定位线索，审计记录提供时间、身份与阶段的独立印证。

### dry-run、impersonation 与最小权限取证

--dry-run=server 把请求送进完整准入链路但不持久化，是复现准入拒绝的安全手段；webhook 收到的 AdmissionReview 含 dryRun 标志，带副作用的 webhook 必须据此跳过外部动作。客户端 dry-run 只做本地校验，看不到服务端准入，两者不能互相替代。

--as  impersonation 让有权 impersonate 的用户以其他身份发请求，适合验证 RBAC 缺口；impersonation 本身需要授权，普通身份不能随意冒充。kubectl auth can-i 使用 SelfSubjectAccessReview，只询问授权层，不触发准入，因此 can-i 为 yes 不代表对象一定能创建——准入与校验仍可能拒绝。

ServiceAccount 是 Pod 的默认身份，令牌经 TokenRequest 投射，automountServiceAccountToken 可关闭；

PodSecurity 准入用命名空间标签 pod-security.kubernetes.io/enforce、audit、warn 及对应 version 控制级别。取证顺序建议：先读错误文本定门，再 can-i 查授权，再 dry-run=server 查准入与校验，最后才真实创建；每一步都保留错误原文，避免凭印象归因。

## 迁移练习

创建 Pod 时返回 admission webhook "inject.example.com" denied the request: timeout。下一步最有区分度的检查是什么？

1. 检查该用户的 RoleBinding 是否缺失
2. 更换 Pod 镜像并调整拉取策略后重试
3. 重启 kube-apiserver 恢复 webhook
4. 查 webhook 端点与 failurePolicy

<details>
<summary>展开迁移题答案</summary>

答案：第 4 项。

错误文本点名 admission webhook 且原因是 timeout，嫌疑在 webhook 后端可达性与超时配置：查对应 Service 的 EndpointSlice 是否有就绪端点、网络是否可达、webhook 配置的 timeoutSeconds 与 failurePolicy（Fail 拒绝、Ignore 放行）。其他选项何时再考虑：RoleBinding 缺失的错误是 forbidden 而非 webhook denied，那时查 RBAC；更换镜像适用于 ErrImagePull，与准入无关；重启 kube-apiserver 是高风险动作且不解决后端不可达，只有 API Server 自身异常且有维护窗口时才考虑。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样被拒绝，停在授权还是准入？

同一个创建请求，身份已认证，对象字段合法。权限由 RBAC 判定。准入阶段只有一条与身份无关的校验规则。

| 组别 | RBAC 判定 | 准入规则 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 允许创建 | 允许对象 | 创建请求通过 | 授权与准入都放行，对象可进入持久化阶段。通过这些门不代表 Pod 已运行。 | 按请求身份、资源和命名空间核对授权记录，再对照准入判定与对象创建时间。 |
| B | 允许创建 | 拒绝对象 | 拒绝文本点名准入规则 | 授权通过后才进入准入。规则拒绝对象，补充 RBAC 权限不会改变这项拒绝。 | 对照授权记录中的允许判定，以及响应中点名的准入规则与对象字段。 |
| C | 拒绝创建 | 允许对象 | 403，缺少创建权限 | 授权先拒绝，本次不会进入准入。准入允许也无法弥补缺少的资源权限。 | 核对拒绝文本中的身份、动词、资源和命名空间，查看匹配的角色与绑定。 |
| D | 拒绝创建 | 拒绝对象 | 403，缺少创建权限 | 授权与准入都有拒绝条件，但本次只暴露授权拒绝。不能据此认定准入会通过。 | 先对照授权拒绝记录，再只读核对该对象适用的准入规则，分别记录两层条件。 |

</details>

## 独立复现与预检

可丢弃测试集群与管理员 kubectl 权限（需 impersonate 权限），允许创建临时 Namespace atlas-admit 及其中 SA/Role/RoleBinding/Pod。停止条件：Namespace 非本课所有、集群不支持 impersonation、准入拒绝无法解释或 dry-run 行为与预期不符时停止并清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-admit
kubectl -n atlas-admit create serviceaccount limited-sa
kubectl --as=system:serviceaccount:atlas-admit:limited-sa auth can-i create pods -n atlas-admit
kubectl --as=system:serviceaccount:atlas-admit:limited-sa -n atlas-admit run test --image=busybox:1.36.1 --dry-run=server --command -- sleep 1
kubectl label namespace atlas-admit pod-security.kubernetes.io/enforce=restricted
kubectl -n atlas-admit apply --dry-run=server -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: privileged-test
spec:
  containers:
  - name: app
    image: busybox:1.36.1
    securityContext:
      privileged: true
EOF
kubectl -n atlas-admit create role pod-creator --verb=create,get,list --resource=pods
kubectl -n atlas-admit create rolebinding limited-sa-pods --role=pod-creator --serviceaccount=atlas-admit:limited-sa
kubectl --as=system:serviceaccount:atlas-admit:limited-sa auth can-i create pods -n atlas-admit
kubectl --as=system:serviceaccount:atlas-admit:limited-sa -n atlas-admit run test --image=busybox:1.36.1 --dry-run=server --command -- sleep 1
```

预期与验证：无绑定时 can-i 为 no、dry-run 返回 403 Forbidden；privileged Pod 的 dry-run 被 PodSecurity restricted 拒绝；授予 Role 后 can-i 为 yes、合规 Pod dry-run 通过。全程不真实创建业务 Pod，不修改既有 RBAC。

## 清理

kubectl delete namespace atlas-admit --wait=true，再 kubectl get namespace atlas-admit --ignore-not-found 确认为空。只删除本课 Namespace；不改动其他命名空间的标签、绑定或 webhook 配置。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课命令输出（身份、错误文本、审计记录）为教学推演样例，未在真实集群执行；错误码与错误文本格式、dry-run 与 impersonation 语义、审计阶段、PodSecurity 标签均依据所引官方文档。配套现场实验未覆盖 API 准入链路，相关观察以本课 lab 在读者自有隔离环境复现为准。

- [Kubernetes 文档：控制对 Kubernetes API 的访问](<https://kubernetes.io/docs/reference/access-authn-authz/controlling-access/>)
- [Kubernetes 文档：认证](<https://kubernetes.io/docs/reference/access-authn-authz/authentication/>)
- [Kubernetes 文档：授权（含 auth can-i）](<https://kubernetes.io/docs/reference/access-authn-authz/authorization/>)
- [Kubernetes 文档：RBAC](<https://kubernetes.io/docs/reference/access-authn-authz/rbac/>)
- [Kubernetes 文档：准入控制器](<https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/>)
- [Kubernetes 文档：动态准入控制（webhook 与 dryRun）](<https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/>)
- [Kubernetes 文档：审计](<https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/>)
- [Kubernetes 文档：用命名空间标签执行 Pod Security 标准](<https://kubernetes.io/docs/tasks/configure-pod-container/enforce-standards-namespace-labels/>)

## 关联课程与演练

- [api-storm](api-storm.md)
- [etcd-watch](etcd-watch.md)
- [pod-journey](pod-journey.md)
- [cluster-ops](cluster-ops.md)
- [management-plane](management-plane.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
