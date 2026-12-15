<a id="网络策略"></a>

# 给 client 加一条出站策略

从同一客户端分别做域名查询和 HTTP 请求，再逐项加入策略。读 Pod 标签、方向和允许规则，核对 API 声明怎样在支持策略的 CNI 上执行。

## 本课问题

业务请求与 DNS 查询都从 client 发出，改变 egress 规则后，怎样判断两条路径各自受到什么影响？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/network-policy) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1基线无策略时全部放行"></a>

## 步骤 1：记录没有隔离策略时的两次请求

先按 lab 创建 web、client 与 Service，再记录解析和 HTTP 基线。只在本课独占 Namespace 里做后续策略对照。

### 操作

```bash
kubectl create namespace atlas-policy
kubectl -n atlas-policy exec client -- wget -T 2 -q -O - http://web/
kubectl -n atlas-policy exec client -- nslookup web
```

<details>
<summary>看输出与解释</summary>

```text
atlas-web
web.atlas-policy.svc.cluster.local 解析到 ClusterIP
（教学推演样例；需先按 lab 创建 web 与 client）
```

教学样例中，nslookup 得到 web 的 ClusterIP，wget 收到 atlas-web。没有适用 NetworkPolicy 隔离某个方向时，该方向不受标准 NetworkPolicy 规则限制，但其他网络配置仍可能影响访问，不能把它当成任何环境都必然连通。

步骤命令只展示 Namespace 创建与访问，没有创建 Pod/Service，需使用 lab 的准备序列。Namespace 只创建一次，已有且归属不明时停止。策略实验还需要支持并实际执行 NetworkPolicy 的 CNI。

</details>

<a id="步骤-2对客户端应用空-egress-默认拒绝"></a>

## 步骤 2：给 client 应用空 egress 规则

保持客户端、DNS 和业务后端不变，只加入选中 app=client 的 Egress 策略，然后分别记录 wget 与 nslookup。

### 先预测

CNI 已确认执行策略，client 是普通 Pod，DNS 目标受出站策略约束。当前唯一适用出站策略为 policyTypes=\[Egress\]、egress=\[\]。新发起 DNS 查询会怎样？

1. 同样被拒绝，DNS 也是出站连接
2. 不受影响，系统 DNS 会自动放行
3. 只拒绝 TCP，UDP DNS 仍可用
4. 只拒绝跨命名空间的查询

### 操作

```bash
kubectl -n atlas-policy apply -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: client-deny-egress
spec:
  podSelector:
    matchLabels: {app: client}
  policyTypes: [Egress]
  egress: []
EOF
kubectl -n atlas-policy exec client -- wget -T 2 -q -O - http://web/ ; echo rc=$?
kubectl -n atlas-policy exec client -- nslookup web
```

<details>
<summary>看输出与解释</summary>

```text
wget rc 非 0（超时）
nslookup 超时或失败
（教学推演样例）
```

在本课模型里，client 被 policyTypes=\[Egress\] 选中，所有适用策略的出站允许并集为空，wget 与 nslookup 都失败。DNS 是出站流量，不因它是集群服务就自动获得这条业务 Pod 的放行。

这组结果以 CNI 已执行策略、Pod 标签正确且没有其他允许规则为前提。还需核对查询实际发往哪里，NodeLocal DNS、hostNetwork 或节点流量可能有不同处理。不能仅由一次未被阻断就断言整个 CNI 不支持策略。输出为教学推演。

答案：第 1 项。

当前出站方向已隔离，允许并集为空，所以新的 DNS 查询也没有放行规则，UDP/TCP 53 都不自动豁免。

协议、命名空间和目的地址只有在允许规则中匹配，才会改变这一判断。若现场另有允许策略、节点侧 DNS 或旧连接，应分别核对，它们的条件与这里不同。后面单独放行 DNS，再用同一客户端查询作对照。

</details>

<a id="步骤-3单独放行-dns-出站"></a>

## 步骤 3：加入一条 DNS 允许规则

仅增加到集群 DNS 的 UDP/TCP 53，保留原来的空 egress 策略，再分别测试解析与 HTTP。

### 操作

```bash
kubectl -n atlas-policy apply -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: client-allow-dns
spec:
  podSelector:
    matchLabels: {app: client}
  policyTypes: [Egress]
  egress:
  - to:
    - namespaceSelector:
        matchLabels: {kubernetes.io/metadata.name: kube-system}
      podSelector:
        matchLabels: {k8s-app: kube-dns}
    ports:
    - {protocol: UDP, port: 53}
    - {protocol: TCP, port: 53}
EOF
kubectl -n atlas-policy exec client -- nslookup web
kubectl -n atlas-policy exec client -- wget -T 2 -q -O - http://web/ ; echo rc=$?
```

<details>
<summary>看输出与解释</summary>

```text
nslookup 成功解析
wget 仍超时
（教学推演样例）
```

模型中 nslookup 恢复，wget 仍失败，说明新增规则只覆盖了 DNS 连接。多条标准 NetworkPolicy 的允许规则取并集，名字叫 deny 的对象也不会覆盖其他对象已允许的流量。

本规则在同一个 to 项里组合 namespaceSelector 与 podSelector，表示 kube-system 中同时匹配 k8s-app=kube-dns 的 Pod。拆成两个 to 项会变成二者之一满足即可。实际 DNS 若走 NodeLocal 地址、标签不同或 NAT 顺序不同，需要按部署核对，这条样例不能通用照抄。输出为教学推演。

</details>

<a id="步骤-4双向放行客户端到后端"></a>

## 步骤 4：补上业务连接两端的规则

读取客户端和后端各自适用的策略，加入到 app=web:8080 的出站规则与来自 app=client 的入站规则，再发同样的 HTTP 请求。

### 操作

```bash
kubectl -n atlas-policy apply -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: client-allow-web
spec:
  podSelector:
    matchLabels: {app: client}
  policyTypes: [Egress]
  egress:
  - to:
    - podSelector:
        matchLabels: {app: web}
    ports: [{protocol: TCP, port: 8080}]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: web-allow-client
spec:
  podSelector:
    matchLabels: {app: web}
  policyTypes: [Ingress]
  ingress:
  - from:
    - podSelector:
        matchLabels: {app: client}
    ports: [{protocol: TCP, port: 8080}]
EOF
kubectl -n atlas-policy exec client -- wget -T 2 -q -O - http://web/
```

<details>
<summary>看输出与解释</summary>

```text
atlas-web
（教学推演样例）
```

教学结果返回 atlas-web。client 的出站规则覆盖 app=web 的 TCP 8080，web 的入站规则覆盖 app=client 到 8080，两端的相应条件都满足，应答流量由已允许连接隐含放行。

前面的序列并没有预先把 web 入站设成隔离，所以不能把此步骤当成已经分别验证「缺少任意一端都失败」的实验。这里同时应用两份对象，web-allow-client 自身也会使其入站方向进入隔离。双向条件的独立四格比较见本课模型。

8080 是后端 Pod 的监听端口，Service 对外为 80。经 Service 时的 NAT 与策略匹配顺序由实现决定，需按 CNI 语义核对，不能仅由 Service port 推断实际匹配点。

</details>

<a id="步骤-5确认-cni-是否执行策略"></a>

## 步骤 5：核对声明是否真的被节点执行

读取 CNI 组件与策略对象，再回看受控拒绝对照，确认策略选中了谁、何时生效，而不是只看 apply 成功。

### 操作

```bash
kubectl -n kube-system get pods
kubectl -n atlas-policy get networkpolicy
```

<details>
<summary>看输出与解释</summary>

```text
（教学推演样例：Calico/Cilium 等支持策略的 CNI 组件可见；策略对象存在）
```

API Server 存储 NetworkPolicy 声明，支持策略的 CNI 或相应执行组件观察对象变化，并在节点数据面执行。业务报文不经过 API Server。Calico、Cilium 等可提供相关实现，但组件名称出现并不等于这次规则已经加载。

若空出站允许并集的受控新连接仍可用，先检查标签、适用方向、其他允许规则、收敛、连接状态与实际 DNS 路径。没有确认执行前，停止继续按规则解释结果，并记录不支持或未核实分支。hostNetwork 与节点自身流量的语义需按具体实现另查。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="双向允许模型隔离并集与选择器组合"></a>

### 隔离按方向生效，允许规则怎样合在一起

标准 NetworkPolicy 的起点是非隔离。没有适用策略隔离某方向时，该方向不受这些规则限制。策略选中 Pod 且包含相应 policyTypes 后，连接需属于所有适用策略在这个方向的允许并集。标准策略没有优先级，也没有覆盖其他允许规则的显式 deny，拒绝来自隔离后的允许并集未包含连接。

from/to 的不同项是 OR。同一个项中的 namespaceSelector 与 podSelector 是 AND，用来选某些命名空间中的某些 Pod。只写 podSelector 时，其命名空间范围是策略所在命名空间，空 podSelector {} 可选其中全部 Pod。ipBlock 用于地址网段并可带 except，它与标签选择器是不同的匹配方式，不能把所有字段任意混成一项。

新的 Pod 间连接需要源端出站与目的端入站分别满足条件，某方向没有隔离则该方向视为允许。允许连接的应答隐含放行，无需再建立一套相反方向的新连接规则。端口可以用数字或命名端口。

本课 8080 是后端监听，80 是 Service 端口。两者要与实际 NAT 和策略执行点一起核对。也要分清 ingress 只限制入站、策略名称不产生 deny 优先级、两个 selector 拆项会改变 AND/OR。逐条加入规则有助于观察允许并集怎样变化。

<a id="cni-执行边界与-dns-出站依赖"></a>

### 先确认执行前提，再解释 DNS 与业务差异

NetworkPolicy 对象与节点执行是两层事实。API Server 接受声明后，需要支持策略的 CNI 或执行组件把规则同步到节点数据面。对象存在不证明流量已被限制，受控拒绝实验需确认目标标签、方向、允许并集和新的连接条件。

当普通 Pod 的 DNS 目的受出站策略约束时，空允许并集也会阻止 DNS。样例用 kube-system 的 namespaceSelector 与 k8s-app=kube-dns 的 podSelector 组合，允许 UDP/TCP 53。NodeLocal DNS、hostNetwork、节点地址或不同的 Service/NAT 处理可能改变匹配方式，应先读 resolv.conf 和真实部署。

排查时依次核对执行支持、目标标签、policyTypes、from/to、端口与其他适用策略，再用同一客户端的新请求验证。没有按预期阻断时，不应继续把后续结果归因于这份规则，更不能仅凭一个结果断定 CNI 完全不支持。

尽量保留现场并逐项验证，删除全部策略会同时改变多项条件与访问范围。一个 CNI 对节点流量或 hostNetwork 的行为，也不能直接推广到其他实现。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 Pod | 源和目的各是哪一个 Pod |
| 客户端节点 CNI | 这条出站连接匹配什么规则 |
| API Server | 声明何时在节点生效 |
| 后端 Pod | 后端实际监听什么端口和标签 |
| 后端节点 CNI | 这条入站连接匹配什么规则 |
| CoreDNS | 查询实际送到哪个 DNS 地址 |

| 区域 | 对象 |
| --- | --- |
| 客户端节点 | 客户端 Pod、客户端节点 CNI |
| 控制面 | API Server |
| 后端节点 | 后端 Pod、后端节点 CNI |
| 集群 DNS | CoreDNS |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| API Server | 客户端节点 CNI | 控制信息 | WATCH NetworkPolicy（客户端节点） |
| API Server | 后端节点 CNI | 控制信息 | WATCH NetworkPolicy（后端节点） |
| 客户端 Pod | 客户端节点 CNI | 请求转发 | 出站请求 |
| 客户端节点 CNI | 后端节点 CNI | 请求转发 | 跨节点转发 |
| 后端节点 CNI | 后端 Pod | 请求转发 | 入站允许判定 |
| 客户端 Pod | CoreDNS | 请求转发 | DNS 查询（需 egress 放行） |
| 后端 Pod | 客户端 Pod | 返回 | 应答（策略隐含放行） |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

client 能解析 web 的名字，但 wget 超时。策略文本写着允许 from app=client 和 to app=web。下一步先查什么？

1. 重启 CoreDNS，刷新解析缓存和连接
2. 修改后端 Service 的 targetPort
3. 删除所有 NetworkPolicy 再试
4. 核对 selector、实际标签与 CNI 执行情况

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

先把 app=client/app=web 与实际标签对上，再查方向、端口、全部适用规则及 CNI 执行。策略文本看起来允许，不代表当前两个 Pod 的这条连接就已经匹配。解析成功也只说明这次 DNS 查询完成，可能涉及缓存或不同路径。

重启 CoreDNS 不能验证业务策略匹配。targetPort 要有端点和监听证据才能修改，超时与拒绝的差异也不能单独定位策略。删除所有规则会改变范围并丢失原对照条件，不适合作为第一步检查。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

两端都已隔离，这个新连接满足哪些规则？

本模型已确认 CNI 执行策略，源端出站与目的端入站均隔离。比较到健康 Pod IP、实际监听端口的新 TCP 连接，固定无 DNS、Service、节点流量和其他路径差异。

| 组别 | 源端出站允许并集 | 目的端入站允许并集 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 包含这个连接 | 包含这个连接 | 新连接成功，收到正文 | 模型中两端对应方向的允许并集都覆盖此连接，应答也随已允许连接放行。 | 分别核对源和目的的标签、命名空间、方向、监听端口与全部适用策略，再对照连接记录。 |
| B | 包含这个连接 | 不包含这个连接 | 源端允许，新连接失败 | 目的端入站允许并集没有这个连接，源端出站允许不能替代目的端条件。 | 读取目的 Pod 标签和全部入站规则，核对来源与实际监听端口的匹配。 |
| C | 不包含这个连接 | 包含这个连接 | 目的端允许，新连接失败 | 源端出站允许并集没有这个连接，目的端入站允许仍不足以完成这次访问。 | 读取源 Pod 全部出站规则，核对目的标签、命名空间与监听端口。 |
| D | 不包含这个连接 | 不包含这个连接 | 两端均缺少允许，新连接失败 | 两端条件都未满足，单次失败不能分配各自的影响，只满足一端仍不能建连。 | 分别列出两端适用规则，逐端检查此连接是否属于允许并集。 |

</details>

## 独立复现与预检

使用可丢弃测试集群，CNI 必须支持并执行 NetworkPolicy，kubectl 需获准创建临时 Namespace atlas-policy 及其中 Pod、Service、NetworkPolicy。节点缓存 busybox:1.36.1 或等价镜像。先确认 Namespace 为本课独占创建。已有同名对象不属于本课、镜像不可用，或 65 秒未 Ready 时停止。空 egress 对照未阻断预期的新连接时，也停止后续归因，记录执行不支持或尚未核实的分支，核对标签、其他允许规则和 DNS 路径后再判断。只清理本课对象。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-policy
kubectl -n atlas-policy apply -f - <<'EOF'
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
kind: Pod
metadata:
  name: client
  labels: {app: client}
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 3600"]
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports: [{port: 80, targetPort: 8080}]
EOF
kubectl -n atlas-policy wait --for=condition=Ready pod/web pod/client --timeout=65s
kubectl -n atlas-policy exec client -- wget -T 2 -q -O - http://web/
kubectl -n atlas-policy apply -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: client-deny-egress
spec:
  podSelector:
    matchLabels: {app: client}
  policyTypes: [Egress]
  egress: []
EOF
kubectl -n atlas-policy exec client -- wget -T 2 -q -O - http://web/ ; echo rc=$?
kubectl -n atlas-policy exec client -- nslookup web
kubectl -n atlas-policy apply -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: client-allow-dns
spec:
  podSelector:
    matchLabels: {app: client}
  policyTypes: [Egress]
  egress:
  - to:
    - namespaceSelector:
        matchLabels: {kubernetes.io/metadata.name: kube-system}
      podSelector:
        matchLabels: {k8s-app: kube-dns}
    ports:
    - {protocol: UDP, port: 53}
    - {protocol: TCP, port: 53}
EOF
kubectl -n atlas-policy exec client -- nslookup web
kubectl -n atlas-policy apply -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: client-allow-web
spec:
  podSelector:
    matchLabels: {app: client}
  policyTypes: [Egress]
  egress:
  - to:
    - podSelector:
        matchLabels: {app: web}
    ports: [{protocol: TCP, port: 8080}]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: web-allow-client
spec:
  podSelector:
    matchLabels: {app: web}
  policyTypes: [Ingress]
  ingress:
  - from:
    - podSelector:
        matchLabels: {app: client}
    ports: [{protocol: TCP, port: 8080}]
EOF
kubectl -n atlas-policy exec client -- wget -T 2 -q -O - http://web/
```

预期与验证：在已确认执行策略且符合样例 DNS 路径的条件下，基线应连通。加入唯一空 egress 后，新业务连接和 DNS 查询应失败，放行 DNS 后解析恢复，加入业务规则后收到正文。前序没有单独隔离 web 入站，最后两份业务策略同时应用，这条命令序列不能独立量出两端阻断各自的作用。结果不符合执行前提时，停止并记录不支持或未核实分支。


## 清理

核对 atlas-policy 归属后，执行 kubectl delete namespace atlas-policy --wait=true，再执行 kubectl get namespace atlas-policy --ignore-not-found，确认没有输出。只删除本课 Namespace，不修改 kube-system DNS 组件或全局策略。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：连通与解析结果均为教学推演，未在真实集群执行。非隔离、按方向隔离、允许并集与选择器语义依据已登记的 NetworkPolicy 文档。DNS 的出站匹配还需结合实际 nameserver、NodeLocal DNS 与 CNI 实现确认。

配套现场实验未覆盖 NetworkPolicy。本课的拒绝对照以支持并实际执行策略为前提，未按预期阻断时停止归因。两端方向都已隔离的四格条件见模型，lab 末步同时应用两份业务规则，没有独立完成这四格实验。

内容修订：1。

- [Kubernetes 文档：网络策略](<https://kubernetes.io/docs/concepts/services-networking/network-policies/>)
- [Kubernetes 文档：Service](<https://kubernetes.io/docs/concepts/services-networking/service/>)
- [Kubernetes 文档：NodeLocal DNS 缓存](<https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/>)

</details>

## 关联课程与演练

- [redis 好好的，加购物车却一直报 500](policy-deny.md)
- [沿 Service 查一次连接失败](service-path.md)
- [查一次 DNS，先从 resolv.conf 看起](dns-path.md)
- [ADD 失败后，地址还占着吗？](cni-ipam.md)
- [小包能过，大请求卡在哪？](vxlan-mtu.md)

上一篇：[HTTPS 没通，先把入口分段看](ingress-tls.md) · 下一篇：[从 PVC 追到容器里的 /data](pvc-csi.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
