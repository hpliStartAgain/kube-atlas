# 网络策略

用默认拒绝与逐条放行实验理解 NetworkPolicy 的双向允许模型：连接需要源端 egress 与目的端 ingress 同时放行，DNS 出站不豁免，策略由 CNI 数据面执行。

从 API 对象到请求成功 · 第 11 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/network-policy) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 Pod | 连接的源和目标是什么 |
| 客户端节点 CNI | 出站匹配哪些规则 |
| API Server | 声明何时同步到数据面 |
| 后端 Pod | 监听端口与标签是什么 |
| 后端节点 CNI | 入站匹配哪些规则 |
| CoreDNS | 解析查询发往哪里 |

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

## 本课问题

应用默认拒绝策略后，Pod 为什么连域名都解析不了？

## 步骤 1：基线：无策略时全部放行

NetworkPolicy 默认不隔离任何 Pod。先确认基线连通，后续拒绝才能归因到策略。

### 操作

```bash
kubectl create namespace atlas-policy
kubectl -n atlas-policy exec client -- wget -T 2 -q -O - http://web/
kubectl -n atlas-policy exec client -- nslookup web
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
atlas-web
web.atlas-policy.svc.cluster.local 解析到 ClusterIP
（教学推演样例；需先按 lab 创建 web 与 client）
```

没有任何 NetworkPolicy 选中 Pod 时，ingress 与 egress 都非隔离，所有连接允许。这一步也验证 CNI 数据面基本连通。输出为教学推演样例。

</details>

## 步骤 2：对客户端应用空 egress 默认拒绝

空 egress 规则是最小拒绝实验，能同时暴露业务与 DNS 的出站依赖。

### 先预测

给客户端应用 policyTypes=\[Egress\]、egress=\[\] 的策略后，先预测 DNS 查询会怎样？

1. 同样被拒绝，DNS 也是出站连接
2. 不受影响，DNS 属于系统服务自动放行
3. 只有 TCP 被拒绝，UDP 查询仍可用
4. 只有跨命名空间的查询被拒绝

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
<summary>展开观察、解释与预测答案</summary>

```text
wget rc 非 0（超时）
nslookup 超时或失败
（教学推演样例）
```

策略选中 client 且 policyTypes 含 Egress，egress 为空列表表示拒绝全部出站。DNS 查询也是出站连接，同样被拒绝——集群 DNS 不豁免。这解释了『应用默认拒绝后连域名都解析不了』。输出为教学推演样例。

答案：第 1 项。

egress 空列表拒绝所有出站，DNS 的 UDP/TCP 53 不例外；官方文档明确提示默认拒绝 egress 会阻断 DNS，需要单独放行。如何区分其他选项：B 不存在系统服务豁免，放行必须显式写规则；C 协议区分只在规则里显式声明时存在，空规则不分协议；D 命名空间区分同样来自规则，空规则拒绝所有目的。验证方法是放行 DNS 前后各测一次 nslookup。

</details>

## 步骤 3：单独放行 DNS 出站

把 DNS 与业务分开放行，证明两者是独立的出站条件。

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
<summary>展开观察、解释与预测答案</summary>

```text
nslookup 成功解析
wget 仍超时
（教学推演样例）
```

多条策略的允许规则取并集：DNS 放行后解析恢复，但到后端的出站仍未允许，业务请求继续失败。namespaceSelector 与 podSelector 写在同一个 to 项里是 AND（kube-system 命名空间里带 kube-dns 标签的 Pod），分开写在不同项则是 OR。输出为教学推演样例。

</details>

## 步骤 4：双向放行客户端到后端

一条连接需要源端 egress 与目的端 ingress 同时允许。只放一边仍然不通。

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
<summary>展开观察、解释与预测答案</summary>

```text
atlas-web
（教学推演样例）
```

客户端 egress 允许到 app=web 的 8080，后端 ingress 允许来自 app=client 的 8080，连接恢复。应答流量由已允许连接隐含放行，不需要反向规则。注意目标是 Pod 端口 8080：经 Service 访问时策略作用于 Pod 端点，端口按 targetPort 理解。输出为教学推演样例。

</details>

## 步骤 5：确认 CNI 是否执行策略

NetworkPolicy 是 API 对象，执行在 CNI 数据面。不支持的 CNI 上策略创建成功却不生效。

### 操作

```bash
kubectl -n kube-system get pods
kubectl -n atlas-policy get networkpolicy
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（教学推演样例：Calico/Cilium 等支持策略的 CNI 组件可见；策略对象存在）
```

策略由 CNI 插件（如 Calico、Cilium）WATCH 并在数据面执行；仅创建对象不代表生效。验证方法就是本课的拒绝实验：空 egress 若没有阻断流量，说明当前 CNI 不执行 NetworkPolicy，应记录该分支不支持而不是继续归因到规则。hostNetwork Pod 与节点流量的策略语义也有实现差异。本步为教学推演。

</details>

## 原理深读

### 双向允许模型：隔离、并集与选择器组合

NetworkPolicy 的默认状态是非隔离：没有任何策略选中 Pod 时，ingress 与 egress 全部允许。一旦某策略选中 Pod 且 policyTypes 含某方向，该方向变为隔离，只允许所有适用策略在该方向规则的并集；策略之间没有优先级，也没有显式 deny，拒绝来自『隔离后不在允许并集内』。

from/to 的每个项可组合 podSelector、namespaceSelector 与 ipBlock：同一项内是 AND（如某命名空间里带某标签的 Pod），不同项之间是 OR；空 podSelector {} 选中本命名空间全部 Pod，ipBlock 可带 except 排除子网。连接成立需要源 Pod 的 egress 允许且目的 Pod 的 ingress 允许（任一方向非隔离时该方向视为允许），应答流量隐含放行。端口可写数字或命名端口。

常见反例：以为 ingress 策略会限制出站；以为 deny 规则优先（实际是允许并集）；把 namespaceSelector 与 podSelector 拆成两项误以为 AND；经 Service 访问时按 Service port 而非 targetPort 写端口。本课实验逐步验证了 DNS 不豁免、并集生效与双向条件。

### CNI 执行边界与 DNS 出站依赖

NetworkPolicy 对象由 API Server 存储，执行完全依赖 CNI 数据面：Calico、Cilium 等实现会 WATCH 策略并下发到节点 datapath；不支持 NetworkPolicy 的 CNI 上对象创建成功但流量不受影响，因此『策略存在』不等于『策略生效』，要用拒绝实验验证执行。

默认拒绝 egress 会同时阻断 DNS，官方文档明确要求单独放行集群 DNS：典型规则是 namespaceSelector 匹配 kube-system 加 podSelector 匹配 k8s-app=kube-dns，端口 53 的 UDP 与 TCP 都放行。部署 NodeLocal DNS 时查询目的变成节点链路本地地址，放行规则要按实际 DNS 架构调整。

排障顺序：先确认 CNI 支持并执行（拒绝实验），再核对 podSelector 是否真的选中目标 Pod（标签拼写），再核对 policyTypes 与方向，最后核对 from/to 与端口；用逐条放行而不是删除全部策略来定位，删除策略会扩大暴露面且丢失证据。hostNetwork Pod、节点自身流量与不同 CNI 的实现差异要单独确认，不能把某一 CNI 的行为推广为通用语义。

## 迁移练习

客户端能解析域名，但 wget 后端超时。后端 ingress 策略写明允许 from app=client，客户端 egress 策略写明允许 to app=web。最有区分度的检查是什么？

1. 重启 CoreDNS 刷新解析缓存与连接
2. 修改后端 Service 的 targetPort
3. 删除全部 NetworkPolicy 后重试
4. 核对 selector 与标签及 CNI 执行

<details>
<summary>展开迁移题答案</summary>

答案：第 4 项。

解析正常说明 DNS 出站已放行，超时集中在业务连接；策略文本存在不代表生效，先核对 podSelector 与 Pod 实际标签是否一致（app=client/app=web 拼写）、policyTypes 方向是否齐全，再用拒绝实验确认 CNI 执行。其他选项何时再考虑：重启 CoreDNS 适用于解析失败，本题解析正常；改 targetPort 适用于端点端口映射错误，症状通常是连接拒绝而非策略超时，且要先有端点证据；删除全部策略会扩大暴露面并丢失现场，只有确认策略对象本身损坏且在维护窗口时才考虑。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

连接失败，只检查源端出站够吗？

CNI 已确认执行策略，两端对应方向均已隔离。比较到健康 Pod IP 与监听端口的新 TCP 连接，无 DNS、Service 或节点流量差异。

| 组别 | 源端出站并集 | 目的端入站并集 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 包含此连接 | 包含此连接 | 新连接建立并返回正文 | 源端出站和目的端入站同时允许，符合双向允许条件。应答流量由该连接隐含放行。 | 核对两端适用策略的标签、方向、端口与允许并集，再对照连接和正文记录。 |
| B | 包含此连接 | 不含此连接 | 源端允许，新连接仍失败 | 目的端入站并集缺少允许，即使源端出站已放行也无法建立连接。 | 读取目的 Pod 的标签及全部入站策略，确认源 Pod 与目的监听端口是否同时匹配。 |
| C | 不含此连接 | 包含此连接 | 目的端允许，新连接仍失败 | 源端出站并集缺少允许，目的端放行不能代替源端出站权限。 | 读取源 Pod 的全部出站策略，核对目的 Pod 标签、命名空间和目的监听端口。 |
| D | 不含此连接 | 不含此连接 | 两端均无允许，新连接失败 | 两端都缺少允许，单次连接失败无法量出两个阻断各自的贡献。只补一端仍不满足条件。 | 分别列出源端出站与目的端入站的适用规则，逐端核对此连接是否属于允许并集。 |

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，CNI 必须支持 NetworkPolicy（Calico/Cilium 等）；允许创建临时 Namespace atlas-policy 及其中 Pod/NetworkPolicy；节点缓存 busybox:1.36.1 或等价镜像。停止条件：Namespace 非本课所有、空 egress 未阻断流量（CNI 不执行策略，记录不支持分支）、镜像不可用或 65 秒未 Ready 时停止并清理。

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

预期与验证：基线连通；空 egress 后业务与 DNS 都失败；放行 DNS 后解析恢复而业务仍失败；双向放行后业务恢复。若空 egress 未阻断流量，说明 CNI 不执行策略，记录不支持分支并停止归因。

## 清理

kubectl delete namespace atlas-policy --wait=true，再 kubectl get namespace atlas-policy --ignore-not-found 确认为空。只删除本课 Namespace；不修改 kube-system 的 DNS 组件或全局策略。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课命令输出（连通结果、解析结果）为教学推演样例，未在真实集群执行；默认非隔离、方向隔离、允许并集、DNS 不豁免与选择器组合语义依据官方 NetworkPolicy 文档。配套现场实验未覆盖 NetworkPolicy，完整验证依赖支持策略的 CNI，lab 已给出不支持分支的判定方法。

- [Kubernetes 文档：网络策略](<https://kubernetes.io/docs/concepts/services-networking/network-policies/>)
- [Kubernetes 文档：Service](<https://kubernetes.io/docs/concepts/services-networking/service/>)
- [Kubernetes 文档：NodeLocal DNS 缓存](<https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/>)

## 关联课程与演练

- [policy-deny](policy-deny.md)
- [service-path](service-path.md)
- [dns-path](dns-path.md)
- [cni-ipam](cni-ipam.md)
- [vxlan-mtu](vxlan-mtu.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
