<a id="api-准入链路"></a>

# 换个身份创建 Pod

先确认请求身份和获准执行的动作，再读服务端响应。用 can-i、服务端 dry-run 与审计记录，区分授权判定和对象约束。

## 本课问题

管理员和 limited-sa 提交相同 Pod，应该怎样逐项检查两次请求的处理结果？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/api-admission) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1确认当前身份与权限清单"></a>

## 步骤 1：先查请求使用了谁的身份

修改角色之前，先确认当前身份，以及这个身份在 atlas-admit 中获准执行的动作。两项查询都不创建业务对象。

### 操作

```bash
kubectl auth whoami
kubectl auth can-i --list -n atlas-admit
```

<details>
<summary>看输出与解释</summary>

```text
USERNAME: kubernetes-admin
GROUPS: [system:masters system:authenticated]
（教学推演样例，实际身份以集群为准）
Resources   Verbs
pods        [get list watch create delete]
...
```

USERNAME 和 GROUPS 是认证后的身份。下方的 Resources 与 Verbs 列出授权查询的结果，只说明这个身份能做哪些动作，没有真的去创建 Pod。

auth can-i 用访问审查接口询问授权层，单项查询使用 SelfSubjectAccessReview，--list 使用 SelfSubjectRulesReview。这里展示的是管理员的教学样例，实际身份和权限以集群响应为准。下一步改用受限身份，才能对照一次授权拒绝。

</details>

<a id="步骤-2用无绑定的-serviceaccount-复现-403"></a>

## 步骤 2：以 limited-sa 发一次创建请求

使用有 impersonate 权限的管理员身份，模拟 limited-sa 请求创建 Pod。先看 can-i，再看 dry-run 响应，两次请求不改变角色绑定。

### 先预测

管理员有 impersonate 权限。limited-sa 已存在，本样例未给它授予创建 Pod 的权限。用 --as 发起创建请求，会先得到哪种结果？

1. 401 Unauthorized，无法识别请求身份
2. 准入 webhook 拒绝这个请求
3. 422 校验失败，Pod 的 spec 不合法
4. 403 Forbidden，授权层拒绝创建

### 操作

```bash
kubectl create namespace atlas-admit
kubectl -n atlas-admit create serviceaccount limited-sa
kubectl --as=system:serviceaccount:atlas-admit:limited-sa auth can-i create pods -n atlas-admit
kubectl --as=system:serviceaccount:atlas-admit:limited-sa -n atlas-admit run test --image=busybox:1.36.1 --dry-run=server --command -- sleep 1
```

<details>
<summary>看输出与解释</summary>

```text
no
Error from server (Forbidden): pods is forbidden: User "system:serviceaccount:atlas-admit:limited-sa" cannot create resource "pods" in API group "" in the namespace "atlas-admit"
```

can-i 返回 no，随后错误文本里的 cannot create resource 点明：system:serviceaccount:atlas-admit:limited-sa 不能在 atlas-admit 中创建 pods。本教学样例没有授予该动作的绑定，拒绝发生在授权层，返回 403 Forbidden。

这里用 --as 模拟身份，先认证的是发出请求的管理员，再检查其 impersonate 权限，不需要 limited-sa 自己提供令牌。--dry-run=server 会发送服务端请求，但本次已经被授权层挡住，还未走到准入，也不会持久化对象。401 Unauthorized 则要回头查认证。

答案：第 4 项。

管理员先完成认证并获准 impersonate，API Server 再按 limited-sa 的身份判断创建权限。样例没有授予 create pods，授权层返回 403，错误文本含 cannot create resource，后续准入与字段校验尚未执行。

401 要查无效、过期令牌或认证配置。webhook 拒绝会在文本中点名 admission webhook，这里没有配置相关 webhook。422 的 is invalid 和字段列表则指向对象校验。先读响应里的对象和拒绝原因，再决定查哪一层。

</details>

<a id="步骤-3服务端-dry-run-观察准入与校验"></a>

## 步骤 3：对照 restricted 请求与合规请求

本步并列两种条件不同的教学样例：一份启用 restricted 后读取拒绝字段，另一份表示已满足全部准入条件的请求。简写的 ok-test 未补齐安全字段时，应预期准入拒绝。Namespace 标签会真实写入，只在本课独占对象中设置。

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
<summary>看输出与解释</summary>

```text
Error from server (Forbidden): pods "privileged-test" is forbidden: violates PodSecurity "restricted:latest": privileged (container "app" must not set securityContext.privileged=true)
pod/ok-test created (server dry run)
```

第一段响应点名 PodSecurity restricted:latest，并指出 privileged=true。虽然同样显示 Forbidden，这次原因是对象字段违反准入规则，需要按错误文本核对字段。

后面的 created (server dry run) 是另一份独立样例，前提是请求已满足全部准入条件。展示命令中的 ok-test 未显式配置 restricted 所需的全部安全字段，在没有其他组件补齐字段的普通 Linux Pod 场景中，应预期它继续被拒绝。不能把这个成功行当作紧接前一条命令必然得到的结果。

服务端 dry-run 执行适用的变更与校验准入，但不写入 etcd。客户端 dry-run 只在本地处理，无法检验服务端准入。webhook 收到 dryRun 标志时应遵守副作用约定。

</details>

<a id="步骤-4用审计记录定位拒绝阶段"></a>

## 步骤 4：用审计记录核对同一次请求

客户端响应给出拒绝原因。若有读取审计日志的授权，再按身份、资源与时间找到对应记录，核对请求实际经过的阶段。

### 操作

```bash
# 仅在获准读取审计日志时执行（只读）：
# 在审计日志中按 user.username 与 objectRef 检索本次请求
kubectl -n atlas-admit get events
```

<details>
<summary>看输出与解释</summary>

```text
audit: stage=ResponseComplete, responseStatus.code=403, user.username=system:serviceaccount:atlas-admit:limited-sa, verb=create, objectRef.resource=pods
（教学推演样例）
```

示例审计行记录了 ResponseComplete、403、limited-sa、create 和 pods。它能把一次拒绝与具体请求关联起来，但 403 本身仍不足以区分 RBAC 和准入拒绝，需要结合响应文本。

审计阶段包括 RequestReceived（请求进入处理）、ResponseStarted（长请求已发送响应头）、ResponseComplete（响应完成）与 Panic（异常）。是否记录以及记录哪些字段，由审计策略决定。没有开启审计时，继续保留客户端错误，并在授权范围内查 API Server 日志。

本步的审计行是教学推演，不是 kubectl get events 的输出。Pod 事件与 API 审计是两类记录，查 events 不能代替读取审计日志。

</details>

<a id="步骤-5授予最小权限并重新验证"></a>

## 步骤 5：补齐授权后，再检查对象约束

本步改变的是 atlas-admit 中的授权。先读 can-i，再比较 dry-run 响应。前面的 restricted 标签仍有效，简写请求尚缺必要字段时预期被准入拒绝，独立成功样例的前提是这些字段已合规。

### 操作

```bash
kubectl -n atlas-admit create role pod-creator --verb=create,get,list --resource=pods
kubectl -n atlas-admit create rolebinding limited-sa-pods --role=pod-creator --serviceaccount=atlas-admit:limited-sa
kubectl --as=system:serviceaccount:atlas-admit:limited-sa auth can-i create pods -n atlas-admit
kubectl --as=system:serviceaccount:atlas-admit:limited-sa -n atlas-admit run test --image=busybox:1.36.1 --dry-run=server --command -- sleep 1
```

<details>
<summary>看输出与解释</summary>

```text
yes
pod/test created (server dry run)
```

Role 在本命名空间授予 create、get、list pods，RoleBinding 绑定到 limited-sa。can-i 从 no 变成 yes，只说明创建动作已获授权。

前一步的 restricted 标签并未移除。展示命令中的 test 仍未列出全部必要安全字段，因此授权通过后，普通 Linux Pod 仍应按实际缺项预期收到准入拒绝。下面的 created (server dry run) 是请求已满足全部准入条件时的独立成功对照，不是补一份 RoleBinding 就必然出现的下一行。

把授权修复与对象合规分别记录。本课以服务端 dry-run 为止，真实创建还需独立确认范围和所有条件，不能靠切换 cluster-admin 代替原身份检查。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="四道门的顺序错误码与错误文本"></a>

### 两个 Forbidden，为什么要查不同地方？

先看响应文本，再看状态码。认证确认请求是谁，常见方式有客户端证书、bearer token 和 OIDC。认证失败通常返回 401 Unauthorized。授权随后判断身份能否对资源执行动作，可使用 RBAC、Node、ABAC 或 webhook 等模式。RBAC 拒绝常返回 403 Forbidden，文本列出用户、动词、资源和命名空间。

授权通过后，对象写入请求还要经过准入与字段校验。内置准入插件或 webhook 可以修改、检查对象。mutating webhook 可注入 sidecar、补充字段，validating webhook 与 ValidatingAdmissionPolicy 则作校验判定。schema 或字段不合法通常返回 422，文本含 is invalid 并列出字段。通过相应检查后才会持久化到 etcd。

这些阶段需要结合响应内容区分，不能把整个过程当成只靠状态码就能识别的四个固定关卡。PodSecurity 拒绝也可能是 403，而文本会点出准入规则。RBAC 依据 user、group、verb、resource、namespace 等请求属性判定，Role 为命名空间级，ClusterRole 定义集群级规则，绑定决定实际作用范围。

webhook 超时也应查对应配置。调用失败时 failurePolicy=Fail 会拒绝，Ignore 可忽略调用错误继续处理。如果 webhook 已经明确返回拒绝对象的响应，Ignore 不会推翻这个决定。不要把两种情况混在一起，也不要靠网络重试或切换 cluster-admin 解释所有 Forbidden。审计中的时间、身份与阶段可用于交叉核对。

<a id="dry-runimpersonation-与最小权限取证"></a>

### can-i 为 yes，为什么 dry-run 还会失败？

can-i 只问授权层。单项检查使用 SelfSubjectAccessReview，列举权限使用 SelfSubjectRulesReview，不会拿待创建对象去执行完整准入。即使授权允许，准入规则或字段校验仍可能拒绝对象。

--dry-run=server 会把请求送到服务端执行适用的准入与校验，但不持久化。AdmissionReview 中包含 dryRun 标志，webhook 必须符合相应副作用约定。客户端 dry-run 留在本地，看不到服务端是否会拒绝，两者回答的问题不同。

--as 用于 impersonation，调用者必须先获准模拟目标身份，不能任意冒充。这里验证的是模拟身份的授权，不是目标 ServiceAccount 的令牌有效性。Pod 通常使用 ServiceAccount 身份，令牌可经 TokenRequest 投射，automountServiceAccountToken 可关闭自动挂载。

PodSecurity 通过命名空间上的 pod-security.kubernetes.io/enforce、audit、warn 及各自 version 标签控制级别。本课演示中，restricted 标签会延续到后续请求，所以修好 RoleBinding 后仍需读准入响应。排查时先保留错误原文，再用 can-i 查授权、服务端 dry-run 查对象约束。若另需真实创建，先确认范围并在结束后清理。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubectl | 请求使用哪个身份和范围 |
| API Server | 响应与审计是否属于同次请求 |
| 认证 | 凭据识别出了谁 |
| 授权 | 哪些规则允许执行这个动作 |
| 准入 | 对象需要满足哪些字段约束 |
| etcd | 对象是否已进入持久化 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

创建 Pod 时看到 admission webhook "inject.example.com" denied the request: timeout。先查哪一项，最能区分拒绝来自哪里？

1. 查这个用户是否缺少 RoleBinding
2. 更换镜像并修改拉取策略后重试
3. 重启 kube-apiserver，尝试恢复 webhook
4. 查 webhook 的端点和 failurePolicy

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

响应已经点名 admission webhook。先核对 webhook 后端的 Service、EndpointSlice 就绪端点和网络可达性，再查 timeoutSeconds 与 failurePolicy，判断是调用超时还是后端返回了包含 timeout 的拒绝文本。调用错误受 Fail/Ignore 控制，后端明确拒绝则不会因 Ignore 而放行。

缺少 RoleBinding 时，常见线索是 cannot create resource，才应转查 RBAC。镜像问题通常在容器启动阶段表现为 ErrImagePull，不能解释这里的准入拒绝。重启 API Server 既不能证明后端可达，也不能修复缺少端点。只有独立证据指向 API Server 自身异常时，才在相应维护流程中考虑。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同一个创建请求，为什么先看到的是这条拒绝？

本对照固定请求身份已认证、对象字段合法。创建权限由 RBAC 判定，准入中只有一条与身份无关的校验规则。只切换这两项规则是否允许请求。

| 组别 | RBAC 是否允许 | 准入是否允许 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 允许创建 Pod | 允许这个对象 | 请求通过，继续持久化 | 在这个模型中，授权与准入都允许，请求可以进入持久化阶段。Pod 是否已经运行，还要继续看绑定与节点状态。 | 按同一请求的身份、资源、命名空间和时间，核对授权、准入与对象创建记录。 |
| B | 允许创建 Pod | 拒绝这个对象 | 响应点名准入规则 | 请求先通过授权，再被准入规则拒绝。继续添加 RBAC 权限，不会改变对象违反规则的事实。 | 找到授权允许记录，再把响应点名的准入规则与对应对象字段放在一起核对。 |
| C | 拒绝创建 Pod | 允许这个对象 | 403，未获准创建 | 授权先拒绝，请求不会进入本模型的准入检查。准入规则允许对象，也补不上创建权限。 | 读拒绝文本中的身份、动词、资源和命名空间，检查匹配的角色与绑定。 |
| D | 拒绝创建 Pod | 拒绝这个对象 | 403，未获准创建 | 两层规则都存在拒绝条件，但响应先暴露授权拒绝。仅凭这一条响应，无法判断对象之后能否通过准入。 | 先核对授权拒绝，再只读检查这个对象适用的准入规则，把两项条件分别记下。 |

</details>

## 独立复现与预检

使用可丢弃测试集群和有 impersonate 权限的管理员 kubectl 身份，只创建临时 Namespace atlas-admit 及其中 SA/Role/RoleBinding/Pod。先确认 Namespace 由本课独占创建。同名 Namespace 不属于本课、集群不支持 impersonation、准入拒绝无法解释，或 dry-run 与预期不符时停止，核对归属后清理。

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

预期与验证：没有授予创建权限时，预期 can-i 为 no，dry-run 返回 403 Forbidden。设置 PodSecurity restricted 后，privileged Pod 应被拒绝。绑定 Role 后，can-i 应变为 yes，但简写 test 未补齐必要安全字段时，普通 Linux Pod 仍应被准入拒绝。满足全部准入条件的独立请求才对应教学成功行。本序列创建本课 Namespace、SA 与 RBAC 对象，不真实创建业务 Pod，不修改既有 RBAC。


## 清理

先核对 atlas-admit 为本课 Namespace，再执行 kubectl delete namespace atlas-admit --wait=true，然后执行 kubectl get namespace atlas-admit --ignore-not-found，确认没有输出。只清理本课对象，不改其他命名空间的标签、绑定或 webhook 配置。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：身份、错误文本与审计记录均为教学推演，未在真实集群执行。错误码、dry-run、impersonation、审计阶段和 PodSecurity 标签的依据见所列文档。

步骤 3、5 同时展示受限请求与满足全部准入条件的独立成功样例。原简写命令未显式配置 restricted 所需安全字段，不以成功行证明该序列必然通过。审计片段独立于 kubectl get events，配套现场实验没有覆盖本课准入过程。

内容修订：1。

- [Kubernetes 文档：控制对 Kubernetes API 的访问](<https://kubernetes.io/docs/reference/access-authn-authz/controlling-access/>)
- [Kubernetes 文档：认证](<https://kubernetes.io/docs/reference/access-authn-authz/authentication/>)
- [Kubernetes 文档：授权（含 auth can-i）](<https://kubernetes.io/docs/reference/access-authn-authz/authorization/>)
- [Kubernetes 文档：RBAC](<https://kubernetes.io/docs/reference/access-authn-authz/rbac/>)
- [Kubernetes 文档：准入控制器](<https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/>)
- [Kubernetes 文档：动态准入控制（webhook 与 dryRun）](<https://kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/>)
- [Kubernetes 文档：审计](<https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/>)
- [Kubernetes 文档：用命名空间标签执行 Pod Security 标准](<https://kubernetes.io/docs/tasks/configure-pod-container/enforce-standards-namespace-labels/>)

</details>

## 关联课程与演练

- [多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)
- [WATCH 断了，旧版本还能接着用吗？](etcd-watch.md)
- [apply 成功后，Pod 还在等谁？](pod-journey.md)
- [维护前，逐项查版本、健康和预算](cluster-ops.md)
- [管理界面的状态，去下游再核对](management-plane.md)

上一篇：[apply 成功后，Pod 还在等谁？](pod-journey.md) · 下一篇：[WATCH 断了，旧版本还能接着用吗？](etcd-watch.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
