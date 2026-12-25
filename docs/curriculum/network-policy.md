<a id="网络策略"></a>

# 加了一条出站策略，DNS 还查得动吗

同一个 client 发 DNS 查询和 HTTP 请求，先记基线，再一条条往上加出站和入站策略。每加一条，就看两条路各自通不通，读懂允许规则是怎么合起来的。

## 本课问题

业务请求和 DNS 查询都从 client 发出。改了 egress 规则以后，两条路各自受了什么影响，怎么分开看？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/network-policy) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1基线无策略时全部放行"></a>

## 步骤 1：没有隔离策略时，先记两次请求

先按 lab 把 web、client 和 Service 建好，再记下解析和 HTTP 的基线。后面的策略对照只在本课独占的 Namespace 里做。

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

教学样例里，nslookup 拿到 web 的 ClusterIP，wget 收到 atlas-web。某个方向没有被 NetworkPolicy 隔离，标准策略的规则就管不到它，但别的网络配置照样可能影响访问，别当成哪里都一定通。

策略实验的前提是 CNI 支持并且真的在执行 NetworkPolicy。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。步骤命令只有建 Namespace 和发请求，没有建 Pod 和 Service，要用 lab 的准备序列。Namespace 只建一次，已经存在又说不清归属，就停下。

</details>

<a id="步骤-2对客户端应用空-egress-默认拒绝"></a>

## 步骤 2：给 client 套一条空 egress 规则

客户端、DNS 和业务后端都不动，只加一条选中 app=client 的 Egress 策略，然后分别记 wget 和 nslookup 的结果。

### 先预测

CNI 已经在执行策略，client 是普通 Pod，DNS 的目的地址受出站策略约束。现在唯一适用的出站策略是 policyTypes=\[Egress\]、egress=\[\]。新发一次 DNS 查询会怎样？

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

本课模型里，client 被 policyTypes=\[Egress\] 选中，所有适用策略的出站允许并集是空的，wget 和 nslookup 都失败了。DNS 是出站流量，集群服务也一样，这个业务 Pod 没有放行它，它就过不去。

这组结果有几个前提，CNI 在执行策略，Pod 标签对，也没有别的允许规则。查询实际发到哪儿也要看，NodeLocal DNS、hostNetwork 或节点流量可能另有处理。一次没被拦住，也别就此认定这个 CNI 不支持策略。

答案：第 1 项。

出站方向已经隔离，允许并集是空的，新的 DNS 查询也找不到放行规则，UDP 和 TCP 的 53 都没有豁免。

很多人以为集群自己的 DNS 会被系统放行，其实标准策略里没有这种特例。协议、命名空间和目的地址，只有写进了允许规则并且匹配上，才会改变结果。现场要是另有允许策略、走节点侧 DNS 或者用着旧连接，要分开看，那些条件跟这里不一样。下一步单独放行 DNS，再用同一个客户端查一次作对照。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。

</details>

<a id="步骤-3单独放行-dns-出站"></a>

## 步骤 3：加一条 DNS 允许规则

只放行到集群 DNS 的 UDP/TCP 53，原来那条空 egress 策略留着，再分别测解析和 HTTP。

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

模型里 nslookup 恢复了，wget 还是失败，新加的规则只放行了 DNS 连接。多条标准 NetworkPolicy 的允许规则取并集，名字里带 deny 的对象，也盖不住别的对象已经放行的流量。

这条规则在同一个 to 项里同时写了 namespaceSelector 和 podSelector，意思是 kube-system 里、同时带 k8s-app=kube-dns 标签的 Pod。拆成两个 to 项，就变成满足其中一个即可。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。实际 DNS 要是走 NodeLocal 地址、标签不同或 NAT 顺序不同，要按部署去对，这份样例不能直接照抄。

</details>

<a id="步骤-4双向放行客户端到后端"></a>

## 步骤 4：把业务连接两头的规则都补上

读一下客户端和后端各自适用的策略，加上到 app=web:8080 的出站规则和来自 app=client 的入站规则，再发一样的 HTTP 请求。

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

教学结果返回 atlas-web。client 的出站规则覆盖了到 app=web 的 TCP 8080，web 的入站规则覆盖了 app=client 到 8080，两头的条件都满足，应答流量跟着已放行的连接一起过。

前面的序列并没有先把 web 的入站单独隔离，所以这一步不算验证过「少任何一头都会失败」。这里两份对象是一起应用的，web-allow-client 本身也会把 web 的入站方向隔离起来。两头条件各自的四格对照，见本课模型。

8080 是后端 Pod 的监听端口，Service 对外是 80。经过 Service 时 NAT 和策略匹配的先后由实现决定，要按 CNI 的语义去对，光看 Service port，看不出实际在哪儿匹配。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。

</details>

<a id="步骤-5确认-cni-是否执行策略"></a>

## 步骤 5：声明在节点上真的执行了吗

读 CNI 组件和策略对象，再回头看受控的拒绝对照，弄清策略选中了谁、什么时候生效。apply 成功只说明对象写进去了。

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

API Server 存的是 NetworkPolicy 声明，支持策略的 CNI 或对应的执行组件盯着对象变化，在节点数据面上执行。业务报文不经过 API Server。Calico、Cilium 这些都能实现，但看到组件名，不代表这次的规则已经加载。

出站允许并集为空，受控的新连接却还能通，先查标签、适用方向、其他允许规则、收敛、连接状态和实际的 DNS 路径。执行情况没弄清之前，就别再拿这份规则去解释结果了，把不支持或未核实的分支记下来。hostNetwork 和节点自身流量怎么算，要按具体实现另查。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演，能看到 Calico/Cilium 这类支持策略的 CNI 组件，策略对象也在。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="双向允许模型隔离并集与选择器组合"></a>

### 隔离按方向算，允许规则怎么合

标准 NetworkPolicy 的起点是不隔离。一个方向没有被适用的策略隔离，这些规则就管不到它。策略选中 Pod、policyTypes 里也包含这个方向以后，连接必须落在所有适用策略在这个方向的允许并集里。标准策略没有优先级，也没有能覆盖别的允许规则的显式 deny，所谓拒绝，就是隔离以后允许并集里没有这条连接。

from/to 里不同的项是 OR。同一项里的 namespaceSelector 和 podSelector 是 AND，用来选某些命名空间里的某些 Pod。只写 podSelector 时，范围就是策略所在的命名空间，空的 podSelector {} 选中其中全部 Pod。ipBlock 按地址网段匹配，可以带 except，它和标签选择器是两种匹配方式，没法随便混写在一项里。

一条新的 Pod 间连接，要源端出站和目的端入站各自满足条件，哪个方向没隔离，那个方向就算放行。已放行连接的应答会跟着过，不用再写一套反方向的规则。端口可以写数字，也可以写命名端口。

本课里 8080 是后端监听端口，80 是 Service 端口，两者要和实际的 NAT 和策略执行点一起看。还有几处容易搞混：ingress 只限制入站，策略名字不会带来 deny 优先级，两个 selector 拆成两项会把 AND 变成 OR。一条条加规则，能看清允许并集是怎么变的。

<a id="cni-执行边界与-dns-出站依赖"></a>

### 先看在不在执行，再解释 DNS 和业务的差别

NetworkPolicy 对象存在和节点上执行了，是两回事。API Server 接受声明后，要靠支持策略的 CNI 或执行组件把规则同步到节点数据面。对象在，不代表流量已经受限，做受控拒绝实验时要看目标标签、方向、允许并集和新连接的条件。

普通 Pod 的 DNS 目的地址受出站策略约束时，空的允许并集也会把 DNS 拦掉。样例用 kube-system 的 namespaceSelector 加 k8s-app=kube-dns 的 podSelector，放行 UDP/TCP 53。NodeLocal DNS、hostNetwork、节点地址，或者不同的 Service/NAT 处理，都可能改变匹配方式，先读 resolv.conf 和真实部署。

排查时按顺序看执行支持、目标标签、policyTypes、from/to、端口和其他适用策略，再用同一个客户端发新请求去验。没按预期拦住，就别再把后面的结果算到这份规则头上，也别凭一次结果就说 CNI 完全不支持。

尽量保留现场，一项项验。把策略全删了，会同时改掉好几个条件和访问范围。一个 CNI 对节点流量或 hostNetwork 的处理，也套不到别的实现上。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 Pod | 源和目的各是哪个 Pod |
| 客户端节点 CNI | 这条出站连接匹配了什么规则 |
| API Server | 声明什么时候在节点上生效 |
| 后端 Pod | 后端实际监听什么端口、带什么标签 |
| 后端节点 CNI | 这条入站连接匹配了什么规则 |
| CoreDNS | 查询实际发到了哪个 DNS 地址 |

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

client 能解析出 web 的名字，wget 却超时。策略文本里写着允许 from app=client、to app=web。下一步先查什么？

1. 重启 CoreDNS，刷新解析缓存和连接
2. 修改后端 Service 的 targetPort
3. 删除所有 NetworkPolicy 再试
4. 核对 selector、实际标签与 CNI 执行情况

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

先拿 app=client/app=web 去对实际的标签，再查方向、端口、全部适用规则和 CNI 执行。策略文本看着是允许的，不代表眼前这两个 Pod 的这条连接已经匹配上。解析成功也只说明这次 DNS 查询完成了，可能用了缓存或走了别的路。

「能解析」容易把人往 CoreDNS 上带，可重启它验证不了业务策略匹不匹配。改 targetPort 要先有端点和监听的证据，光凭超时还是被拒也定位不到策略。把规则全删了会改掉范围，原来的对照条件也没了，不适合当第一步。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

两头都隔离了，这条新连接满足了哪些规则？

CNI 在执行策略，源端出站和目的端入站都已隔离。比的是一条到健康 Pod IP、实际监听端口的新 TCP 连接，不涉及 DNS、Service、节点流量和其他路径。

| 组别 | 源端出站允许并集 | 目的端入站允许并集 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 包含这个连接 | 包含这个连接 | 新连接成功，收到正文 | 两头对应方向的允许并集都包含这条连接，应答也跟着已放行的连接回来。 | 源和目的的标签、命名空间、方向、监听端口和全部适用策略分别看一遍，再对一下连接记录。 |
| B | 包含这个连接 | 不包含这个连接 | 源端允许，新连接失败 | 目的端的入站允许并集里没有这条连接，源端出站放行了也顶替不了目的端的条件。 | 读目的 Pod 的标签和全部入站规则，看来源和实际监听端口匹不匹配。 |
| C | 不包含这个连接 | 包含这个连接 | 目的端允许，新连接失败 | 源端的出站允许并集里没有这条连接，目的端入站放行了，这次访问还是完不成。 | 读源 Pod 的全部出站规则，看目的标签、命名空间和监听端口。 |
| D | 不包含这个连接 | 不包含这个连接 | 两端均缺少允许，新连接失败 | 两头的条件都没满足，一次失败分不出各占多少，只补一头也还是连不上。 | 把两头适用的规则分别列出来，一头一头看这条连接在不在允许并集里。 |

</details>

## 独立复现与预检

用可丢弃的测试集群，CNI 必须支持并且在执行 NetworkPolicy，kubectl 要有权限建临时 Namespace atlas-policy 及里面的 Pod、Service、NetworkPolicy。节点上缓存了 busybox:1.36.1 或等价镜像。Namespace 必须由本课独占创建。已有同名对象不归本课、镜像拉不到，或者 65 秒还没 Ready，就停下。空 egress 对照没拦住预期的新连接时，也先别往下归因。把执行不支持或尚未核实的分支记下来，看过标签、其他允许规则和 DNS 路径再下判断。只清理本课的对象。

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

预期与验证：策略确实在执行、DNS 路径也和样例一致时，基线应当是通的。加上唯一一条空 egress 后，新的业务连接和 DNS 查询都应失败，放行 DNS 后解析恢复，加上业务规则后收到正文。前面没有单独隔离 web 的入站，最后两份业务策略是一起应用的，这条命令序列量不出两头各自拦截的作用。结果不符合执行前提时，停下，记成不支持或未核实的分支。


## 清理

看清 atlas-policy 的归属后，执行 kubectl delete namespace atlas-policy --wait=true，再执行 kubectl get namespace atlas-policy --ignore-not-found，应当没有输出。只删本课的 Namespace，不改 kube-system 里的 DNS 组件，也不碰全局策略。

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
- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [外部域名偶尔慢，集群内名字却很快](dns-path.md)
- [ADD 失败了，那个 IP 还占着吗？](cni-ipam.md)
- [小包能通，大请求怎么就卡住了？](vxlan-mtu.md)

上一篇：[HTTPS 不通，先看卡在握手还是路由](ingress-tls.md) · 下一篇：[PVC 一直 Pending，卡在存储的哪一段](pvc-csi.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
