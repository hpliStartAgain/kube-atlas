<a id="api-准入链路"></a>

# 两次都是 Forbidden，拦下请求的是同一层吗？

管理员和 limited-sa 提交同一个 Pod。先弄清请求是谁发的、被允许做什么，再读服务端的响应，用 can-i、服务端 dry-run 和审计把授权和对象约束分开。

## 本课问题

can-i 已经是 yes 了，dry-run 为什么还被拒？一个创建请求在 API Server 里要过几道关，每道关拒绝时长什么样？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/api-admission) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1确认当前身份与权限清单"></a>

## 步骤 1：先看请求用的是谁的身份

改角色之前，先弄清当前身份，以及它在 atlas-admit 里被允许做什么。两条查询都不建业务对象。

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

USERNAME 和 GROUPS 是认证之后的身份。下面的 Resources 和 Verbs 是授权查询的结果，只说明这个身份能做哪些动作，并没有真去创建 Pod。

auth can-i 走的是访问审查接口，单项查询用 SelfSubjectAccessReview，--list 用 SelfSubjectRulesReview。下一步换成受限身份，才看得到一次授权拒绝。

</details>

<details>
<summary>补充说明</summary>

这里是管理员的教学样例，实际身份和权限以集群的响应为准。

</details>

<a id="步骤-2用无绑定的-serviceaccount-复现-403"></a>

## 步骤 2：用 limited-sa 的身份发一次创建

用有 impersonate 权限的管理员，模拟 limited-sa 去创建 Pod。先看 can-i，再看 dry-run 的响应，两次请求都不动角色绑定。

### 先预测

管理员有 impersonate 权限，limited-sa 已经建好，样例没给它创建 Pod 的权限。用 --as 发创建请求，会先碰到哪种结果？

1. 401 Unauthorized，认不出请求身份
2. 准入 webhook 拒绝了这个请求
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

can-i 返回 no，接着报错里的 cannot create resource 说得很清楚，system:serviceaccount:atlas-admit:limited-sa 不能在 atlas-admit 里创建 pods。样例里没有给它这个动作的绑定，拒绝发生在授权层，返回 403 Forbidden。

--as 是模拟身份。先认证的是发请求的管理员，再查它有没有 impersonate 权限，不需要 limited-sa 自己的令牌。--dry-run=server 确实发到了服务端，但这次在授权层就被挡下了，还没走到准入，更不会落盘。要是看到 401 Unauthorized，那得回头查认证。

答案：第 4 项。

管理员先认证、拿到 impersonate 许可，API Server 再按 limited-sa 的身份判断能不能创建。样例没给 create pods，授权层回 403，报错带 cannot create resource，后面的准入和字段校验根本没执行。

401 容易被想到，因为 limited-sa 没提供令牌，可认证的是管理员。401 要查的是令牌无效、过期或认证配置。webhook 拒绝时报错里会点名 admission webhook，这里也没配 webhook。422 的 is invalid 和字段列表指向对象校验。先读响应里拦下的是什么、为什么，再决定去查哪一层。

</details>

<a id="步骤-3服务端-dry-run-观察准入与校验"></a>

## 步骤 3：restricted 下的拒绝，和一份合规请求放一起看

这一步并排放了两个教学样例，条件不同。一个开了 restricted，用来读拒绝字段；另一个代表已经满足全部准入条件的请求。Namespace 标签会真写进去，只在本课独占的对象上设。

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

第一段响应点名 PodSecurity restricted:latest，指出 privileged=true。同样是 Forbidden，这次是对象字段违反了准入规则，要对着报错去看字段。

后面那行 created (server dry run) 是另一个独立样例，前提是请求已经满足全部准入条件。展示命令里的 ok-test 并没有把 restricted 要的安全字段都写全，普通 Linux Pod 又没有别的组件替它补，按理它也会被拒。所以照着上面的命令跑，不一定会看到这行成功。

服务端 dry-run 会执行适用的变更和校验准入，只是不写 etcd。客户端 dry-run 只在本地处理，检验不了服务端准入。webhook 收到 dryRun 标志时，应当遵守副作用约定。

</details>

<a id="步骤-4用审计记录定位拒绝阶段"></a>

## 步骤 4：用审计记录对上同一次请求

客户端响应给了拒绝原因。有权限读审计日志的话，再按身份、资源和时间找到对应那条，看请求实际走到了哪个阶段。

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

审计行里有 ResponseComplete、403、limited-sa、create 和 pods，能把一次拒绝和具体请求挂上钩。但光一个 403 还是分不出是 RBAC 还是准入拒的，得结合响应文本。

审计阶段有 RequestReceived（请求进来了）、ResponseStarted（长请求已经发了响应头）、ResponseComplete（响应完成）和 Panic（出了异常）。记不记、记哪些字段，由审计策略决定。没开审计的话，就保留客户端拿到的报错，在授权范围内去查 API Server 日志。

</details>

<details>
<summary>补充说明</summary>

这行审计是教学推演，不是 kubectl get events 的输出。Pod 事件和 API 审计是两类记录，查 events 代替不了读审计日志。

</details>

<a id="步骤-5授予最小权限并重新验证"></a>

## 步骤 5：授权补上了，再看对象约束

这一步改的是 atlas-admit 里的授权。先读 can-i，再比 dry-run 的响应。前面的 restricted 标签还在。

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

Role 在本命名空间给了 create、get、list pods，RoleBinding 绑到 limited-sa。can-i 从 no 变成 yes，只说明创建这个动作被允许了。

restricted 标签没摘。展示命令里的 test 还是没写全必要的安全字段，授权过了，普通 Linux Pod 照样会按实际缺的项被准入拒掉。下面那行 created (server dry run) 是独立的对照，前提是请求已经完全合规。光补一个 RoleBinding，不一定能看到它。

授权修好了和对象合规了，分开记。本课到服务端 dry-run 为止，真要创建，范围和所有条件都要另外确认，别靠切到 cluster-admin 来代替原身份的检查。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="四道门的顺序错误码与错误文本"></a>

### 两个 Forbidden，为什么要去不同地方查

先读响应文本，再看状态码。认证回答「请求是谁」，常见的有客户端证书、bearer token 和 OIDC，认证失败一般是 401 Unauthorized。授权接着判断这个身份能不能对某个资源做某个动作，可以用 RBAC、Node、ABAC 或 webhook 这些模式。RBAC 拒绝常见是 403 Forbidden，文本里会列出用户、动词、资源和命名空间。

授权过了，写对象的请求还要过准入和字段校验。内置准入插件或 webhook 可以改对象、查对象。mutating webhook 能注入 sidecar、补字段，validating webhook 和 ValidatingAdmissionPolicy 负责校验判定。schema 或字段不合法一般是 422，文本里有 is invalid 和字段列表。这些都过了才落到 etcd。

这几个阶段要结合响应内容去分。别把它们当成四道固定关卡，以为光凭状态码就能认出来。PodSecurity 拒绝也可能是 403，只是文本会点名准入规则。RBAC 按 user、group、verb、resource、namespace 这些请求属性来判，Role 是命名空间级的，ClusterRole 定义集群级规则，绑定决定实际在哪儿生效。

webhook 超时也要去查它的配置。调用失败时，failurePolicy=Fail 会拒绝，Ignore 会忽略调用错误接着处理。可 webhook 要是明确回了一个拒绝对象的响应，Ignore 推翻不了这个决定。这两种情况别混，也别指望靠网络重试或者切 cluster-admin 来解释所有的 Forbidden。审计里的时间、身份和阶段可以拿来交叉对照。

<a id="dry-runimpersonation-与最小权限取证"></a>

### can-i 是 yes，dry-run 为什么还失败

can-i 只问授权层。单项检查用 SelfSubjectAccessReview，列权限用 SelfSubjectRulesReview，都不会拿要创建的对象去跑完整的准入。授权允许了，准入规则或字段校验照样可以拒绝这个对象。

--dry-run=server 会把请求送到服务端，执行适用的准入和校验，只是不落盘。AdmissionReview 里带着 dryRun 标志，webhook 必须遵守对应的副作用约定。客户端 dry-run 留在本地，看不到服务端会不会拒，两者回答的不是一个问题。

--as 是 impersonation，调用者得先被允许模拟目标身份，不能随便冒充。这里验证的是被模拟身份的授权，不是目标 ServiceAccount 的令牌有不有效。Pod 一般用 ServiceAccount 身份，令牌可以经 TokenRequest 投射进去，automountServiceAccountToken 能关掉自动挂载。

PodSecurity 靠命名空间上的 pod-security.kubernetes.io/enforce、audit、warn 以及各自的 version 标签来控制级别。本课演示里，restricted 标签一直带到后面的请求，所以 RoleBinding 修好了还得读准入响应。排查时先把报错原文留下，再用 can-i 查授权、用服务端 dry-run 查对象约束。另外要真创建，先确认范围，用完清理。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubectl | 请求用的哪个身份、什么范围 |
| API Server | 响应和审计是不是同一次请求 |
| 认证 | 凭据认出来的是谁 |
| 授权 | 哪些规则允许这个动作 |
| 准入 | 对象要满足哪些字段约束 |
| etcd | 对象有没有进入持久化 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

创建 Pod 时看到 admission webhook "inject.example.com" denied the request: timeout。先查哪一项，最能分清拒绝是从哪儿来的？

1. 查这个用户是不是缺了 RoleBinding
2. 换个镜像、改拉取策略后再试
3. 重启 kube-apiserver，试着恢复 webhook
4. 查 webhook 的端点和 failurePolicy

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

响应已经点名是 admission webhook。先看 webhook 后端的 Service、EndpointSlice 里有没有就绪端点、网络通不通，再看 timeoutSeconds 和 failurePolicy，分清是调用超时，还是后端回了一个带 timeout 字样的拒绝。调用错误受 Fail/Ignore 控制，后端明确拒绝的话，Ignore 也放不过去。

缺 RoleBinding 时，常见线索是 cannot create resource，看到那个才转去查 RBAC。镜像问题一般在容器启动阶段以 ErrImagePull 出现，解释不了这里的准入拒绝。重启 API Server 是很多人急了会做的事，可它证明不了后端可达，也变不出缺掉的端点。只有独立证据指向 API Server 自己出了问题，才在相应的维护流程里考虑。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同一个创建请求，为什么先看到的是这条拒绝？

这组对照里，请求身份已经认证，对象字段合法。创建权限由 RBAC 判定，准入里只有一条和身份无关的校验规则。只切换这两条规则允不允许。

| 组别 | RBAC 是否允许 | 准入是否允许 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 允许创建 Pod | 允许这个对象 | 请求通过，接着落盘 | 这个模型里授权和准入都放行，请求可以进入持久化阶段。Pod 跑没跑起来，还得接着看调度和节点状态。 | 按同一个请求的身份、资源、命名空间和时间，对授权、准入和对象创建的记录。 |
| B | 允许创建 Pod | 拒绝这个对象 | 响应点名了准入规则 | 请求先过了授权，再被准入规则拒绝。再加多少 RBAC 权限，对象违反规则这件事都不会变。 | 找到授权允许的记录，再把响应点名的准入规则和对应的对象字段放在一起看。 |
| C | 拒绝创建 Pod | 允许这个对象 | 403，没被允许创建 | 授权先拒了，请求进不了这个模型的准入检查。准入就算允许这个对象，也补不上创建权限。 | 读拒绝文本里的身份、动词、资源和命名空间，查匹配的角色和绑定。 |
| D | 拒绝创建 Pod | 拒绝这个对象 | 403，没被允许创建 | 两层都有拒绝条件，但响应先露出来的是授权拒绝。光凭这一条响应，判断不了对象之后能不能过准入。 | 先对授权拒绝，再只读地看这个对象适用的准入规则，两个条件分开记。 |

</details>

## 独立复现与预检

用可以丢的测试集群和有 impersonate 权限的管理员 kubectl 身份，只建临时 Namespace atlas-admit 以及里面的 SA、Role、RoleBinding、Pod。先看这个 Namespace 是不是本课独占新建的。碰到这几种情况就先停下：同名 Namespace 不归本课，集群不支持 impersonation，准入拒绝解释不通，或者 dry-run 和预期对不上。弄清归属以后再清理。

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

预期与验证：没给创建权限时，can-i 应是 no，dry-run 回 403 Forbidden。设了 PodSecurity restricted 后，privileged Pod 会被拒。绑上 Role 以后 can-i 变成 yes，但简写的 test 没补齐必要的安全字段，普通 Linux Pod 还是会被准入拒掉；完全合规的独立请求才对应教学里那行成功。整个序列只建本课的 Namespace、SA 和 RBAC 对象，不真建业务 Pod，也不改已有的 RBAC。


## 清理

先确认 atlas-admit 是本课的 Namespace，再执行 kubectl delete namespace atlas-admit --wait=true，然后用 kubectl get namespace atlas-admit --ignore-not-found 看一眼，没有输出就清干净了。只清本课的对象，别的命名空间的标签、绑定和 webhook 配置都不碰。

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
- [断线回来，拿旧的 resourceVersion 还接得上吗？](etcd-watch.md)
- [apply 成功后，Pod 还在等谁？](pod-journey.md)
- [动手维护之前，哪些读数让你停下来？](cluster-ops.md)
- [管理界面说 Unavailable，下游集群未必出事](management-plane.md)

上一篇：[apply 成功后，Pod 还在等谁？](pod-journey.md) · 下一篇：[断线回来，拿旧的 resourceVersion 还接得上吗？](etcd-watch.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
