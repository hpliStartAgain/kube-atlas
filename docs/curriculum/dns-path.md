# DNS 请求路径

从 Pod 的 resolv.conf 出发，跟踪一次域名查询经过搜索域展开、节点缓存、CoreDNS 与上游 DNS 的路径，区分控制信息与查询转发，理解 ndots 与 TTL 的时序影响。

从 API 对象到请求成功 · 第 9 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/dns-path) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 Pod | 读取解析器的搜索配置 |
| 节点 DNS 缓存 | 查询先经过哪一层 |
| CoreDNS | 对照查询与转发记录 |
| API Server | 记录如何同步到解析器 |
| 上游 DNS | 最终查询发往哪里 |

| 区域 | 对象 |
| --- | --- |
| 请求发起节点 | 客户端 Pod、节点 DNS 缓存 |
| 集群 DNS | CoreDNS |
| 控制面 | API Server |
| 集群外 | 上游 DNS |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| 客户端 Pod | 节点 DNS 缓存 | 请求转发 | A/AAAA 查询（搜索域展开） |
| 节点 DNS 缓存 | CoreDNS | 请求转发 | 缓存未命中时转发 |
| CoreDNS | API Server | 控制信息 | WATCH Service 与 EndpointSlice |
| CoreDNS | 上游 DNS | 请求转发 | 外部域名转发 |
| 上游 DNS | CoreDNS | 返回 | 外部应答 |
| CoreDNS | 节点 DNS 缓存 | 返回 | 集群应答（TTL 内可缓存） |
| 节点 DNS 缓存 | 客户端 Pod | 返回 | 应答返回客户端 |

## 本课问题

同一个域名为什么有时解析快有时慢，查询到底走了哪条路？

## 步骤 1：读 Pod 的 resolv.conf

解析行为由客户端配置决定。先确认 nameserver、search 与 ndots，才能解释后续查询次数。

### 操作

```bash
kubectl -n atlas-dns exec client -- cat /etc/resolv.conf
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
nameserver 198.51.100.10
search atlas-dns.svc.cluster.local svc.cluster.local cluster.local
options ndots:5
（教学推演样例，nameserver 为集群 DNS 的 ClusterIP）
```

dnsPolicy 为 ClusterFirst（默认）时，kubelet 把集群 DNS 的 ClusterIP 写入 nameserver，search 依次是本命名空间、svc 与集群域，ndots:5。nameserver 指向的是 kube-dns Service，背后是 CoreDNS Pod；解析请求不经过 API Server。输出为教学推演样例。

</details>

## 步骤 2：对照短名与绝对名的查询

ndots 与 search 决定短名要尝试多少次查询。用两个名字对照，观察展开差异。

### 先预测

给域名末尾加一个点（如 kubernetes.default.svc.cluster.local.），先预测解析行为的变化？

1. 跳过搜索域展开，直接查询这个绝对名
2. 触发更多搜索域拼接尝试
3. 把解析结果从 ClusterIP 变成 Pod IP
4. 绕过集群 DNS 直接查询上游

### 操作

```bash
kubectl -n atlas-dns exec client -- nslookup kubernetes.default
kubectl -n atlas-dns exec client -- nslookup kubernetes.default.svc.cluster.local.
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
短名：依次尝试 kubernetes.default.atlas-dns.svc.cluster.local、kubernetes.default.svc.cluster.local、kubernetes.default.cluster.local，命中搜索域后返回 ClusterIP
绝对名（末尾带点）：直接查询该绝对名，一次命中
（教学推演样例）
```

名字中的点数少于 ndots 时，解析器先按 search 列表逐个拼接尝试，每次尝试都是一轮查询；末尾带点的绝对名跳过搜索域展开。集群内短名因此可能产生多轮查询与 NXDOMAIN，外部短域名尤其吃亏。输出为教学推演样例。

答案：第 1 项。

末尾的点是 DNS 绝对名（FQDN）标记，resolv.conf 语义下它跳过 search 列表，直接查询该名字。如何区分其他选项：B 方向相反，展开只发生在点数不足 ndots 的相对名上；C 混淆了记录类型与名字形式，headless Service 才返回 Pod IP，与末尾点无关；D 不改变 nameserver 指向，查询仍发给配置的集群 DNS，只是名字不再拼接。验证方法是对照两次 nslookup 的查询次数与耗时。

</details>

## 步骤 3：读 CoreDNS 配置与缓存参数

CoreDNS 是集群域名的权威来源，它的插件配置决定 TTL、缓存与转发行为。

### 操作

```bash
kubectl -n kube-system get configmap coredns -o yaml
kubectl -n kube-system get endpointslices -l kubernetes.io/service-name=kube-dns
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Corefile: kubernetes cluster.local ... { ttl 30 }（示例配置，以实际为准）
cache 30
forward . /etc/resolv.conf
endpointslice: CoreDNS Pod 端点 ready=true
（教学推演样例）
```

CoreDNS 的 kubernetes 插件 WATCH Service 与 EndpointSlice，把集群对象变成 DNS 记录，这是控制信息；查询应答走 UDP/TCP 53 的数据面。kubernetes 插件的 ttl 参数可配置，插件文档给出的默认值为 5 秒，集群 Corefile 常显式覆盖；cache 插件在 TTL 内缓存应答。kube-dns Service 的端点必须就绪，否则解析整体失败。输出为教学推演样例，Corefile 内容以集群实际为准。

</details>

## 步骤 4：确认是否有 NodeLocal DNS

节点级缓存改变查询路径与延迟特征，排障前要先知道它是否存在。

### 操作

```bash
kubectl -n kube-system get daemonsets
kubectl -n atlas-dns exec client -- cat /etc/resolv.conf
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（教学推演样例：若部署了 node-local-dns DaemonSet，resolv.conf 的 nameserver 可能指向链路本地地址）
```

NodeLocal DNS 在每个节点运行缓存，官方文档建议用IPv4 链路本地段（169.254 前缀）的地址，具体地址由部署清单决定。它把缓存放到客户端同节点，减少跨节点跳数与 conntrack 表压力；缓存未命中才转发到 CoreDNS。没有部署时查询直接到 kube-dns ClusterIP。本步为教学推演，是否存在以实际集群为准。

</details>

## 步骤 5：区分解析延迟与连接延迟

『请求慢』可能是解析慢也可能是连接慢，两者要分开测量再归因。

### 操作

```bash
kubectl -n atlas-dns exec client -- sh -c 'time nslookup atlas-web.atlas-dns.svc.cluster.local.'
kubectl -n atlas-dns exec client -- sh -c 'time wget -T 2 -q -O - http://atlas-web.atlas-dns.svc.cluster.local./'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
nslookup 耗时与 wget 总耗时分别记录
（教学推演样例；差值近似连接与传输时间）
```

先单独测解析，再测完整请求，差值帮助定位慢在解析还是连接。解析慢的嫌疑包括搜索域展开、缓存未命中、CoreDNS 负载或上游转发；连接慢则转向 Service 数据面与后端。边界：单次延迟样本不能判定特定历史竞态（如 dns-delay 案例的 conntrack 竞态），那需要可复现的对照与版本证据。输出为教学推演。

</details>

## 原理深读

### resolv.conf 的生成与 ndots 的时序代价

kubelet 按 Pod 的 dnsPolicy 生成 resolv.conf：ClusterFirst（默认）指向集群 DNS 并带命名空间搜索域；Default 继承节点配置；None 配合 dnsConfig 完全自定义。

ndots:5 的含义是名字中点数少于 5 时先按 search 列表拼接尝试，因此 atlas-web 这样的短名会依次尝试 atlas-web.&lt;ns&gt;.svc.cluster.local、atlas-web.svc.cluster.local、atlas-web.cluster.local，命中前的每次尝试都是一轮查询，可能伴随 NXDOMAIN；外部短域名如 api.example.com（2 个点）同样先试集群后缀，产生额外往返。

末尾带点的绝对名跳过展开，dnsConfig 可把 ndots 调低。A 与 AAAA 双栈查询会进一步放大次数。CoreDNS kubernetes 插件的应答 TTL 由 ttl 参数决定，插件文档默认 5 秒，Corefile 常覆盖为 30 秒；cache 插件在 TTL 内缓存。NodeLocal DNS 把缓存下沉到节点链路本地地址，减少跨节点跳数与 conntrack 竞争。

反例：把外部域名解析慢归因为 CoreDNS 故障（实际是搜索域展开的 NXDOMAIN 往返）；用单次 5 秒延迟样本断言特定历史竞态（dns-delay 案例是特定版本与条件下的 conntrack 竞态，需要可复现对照）。

### CoreDNS 的控制循环与请求跟踪

CoreDNS 以 Deployment 运行在 kube-dns Service 之后，kubernetes 插件 WATCH Service 与 EndpointSlice，把对象状态变成集群域名记录：普通 Service 的 A 记录是 ClusterIP，headless Service（clusterIP: None）返回就绪端点的 Pod IP，SRV 记录暴露命名端口。

这条 WATCH 链路是控制信息，查询应答是 UDP/TCP 53 的数据面，两者分开排障。跟踪一次请求：从客户端 Pod 用 nslookup 或 dig 确认解析结果与耗时；查 kube-dns 的 EndpointSlice 确认 CoreDNS 端点就绪；

查 CoreDNS 日志（log 插件）确认是否收到查询、返回 NOERROR 还是 NXDOMAIN；外部域名查 forward 上游与节点 resolv.conf；有 NodeLocal DNS 时先查节点缓存再查 CoreDNS。

解析失败（NXDOMAIN、SERVFAIL、超时）与连接失败（解析成功但请求不通）是两类故障，前者留在 DNS 路径，后者转 service-path 与 network-policy。权限与配置边界：Corefile 修改影响全集群解析，属于控制面变更，本课只读核对，不在实验中修改。

## 迁移练习

Pod 解析外部短域名 api.example.com 明显偏慢，集群内域名正常。最有区分度的检查是什么？

1. 重启 CoreDNS Pod
2. 核对该 Service 的 selector 与端点
3. 观察查询是否先按搜索域拼接集群后缀，再查绝对名
4. 增加 CoreDNS 副本数

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

ndots:5 加搜索域会让点数不足的外部名字先尝试集群后缀，产生 NXDOMAIN 往返，集群内域名反而正常命中——这与题设症状完全吻合。用末尾带点的绝对名或 dnsConfig 调低 ndots 做对照即可验证。其他选项何时再考虑：重启 CoreDNS 适用于进程异常或缓存污染，不改变客户端展开行为；selector 与端点影响的是 Service 转发，与解析耗时无关；扩副本缓解 CoreDNS 容量不足，症状应是集群内外域名都慢且 CoreDNS 负载高，本题不符。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

加末尾点能消除所有解析超时吗？

外部域名点数少于 ndots。无缓存命中，集群 DNS 正常。搜索后缀均快速返回 NXDOMAIN，最终查询走同一上游。

| 组别 | 查询名形式 | 上游应答 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 不带末尾点 | 正常返回记录 | 多轮查询后解析成功 | 相对名先尝试搜索后缀，再查询原名。上游正常，额外查询不等于解析故障。 | 对照客户端 search 与 ndots，按同一次解析的查询名序列核对后缀查询和最终应答。 |
| B | 不带末尾点 | 始终无应答 | 多轮查询后最终超时 | 搜索后缀先返回不存在，最终外部查询仍因上游无应答失败。展开与上游故障可同时存在。 | 分别核对后缀查询的 NXDOMAIN 与原名转发的超时记录，保留两段时间。 |
| C | 带末尾点 | 正常返回记录 | 直接查询绝对名并成功 | 末尾点跳过搜索域展开，但不改变 nameserver。最终仍由相同 DNS 路径取得记录。 | 对照实际查询名与应答地址，确认没有后缀拼接，同时核对 nameserver 未改变。 |
| D | 带末尾点 | 始终无应答 | 绝对名查询仍超时 | 减少搜索尝试不能修复上游无应答。绝对名仍需经集群 DNS 转发到上游。 | 核对绝对名的转发超时与上游应答记录，确认失败发生在最终查询而非后缀展开。 |

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，允许创建临时 Namespace atlas-dns 及其中 client Pod；节点缓存 busybox:1.36.1 或等价镜像（含 nslookup、wget）。集群 DNS 正常工作。停止条件：Namespace 非本课所有、镜像不可用、集群 DNS 不可达或 65 秒未 Ready 时停止并清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-dns
kubectl -n atlas-dns run client --image=busybox:1.36.1 --restart=Never --command -- /bin/sh -ec 'exec sleep 3600'
kubectl -n atlas-dns wait --for=condition=Ready pod/client --timeout=65s
kubectl -n atlas-dns exec client -- cat /etc/resolv.conf
kubectl -n atlas-dns exec client -- nslookup kubernetes.default
kubectl -n atlas-dns exec client -- nslookup kubernetes.default.svc.cluster.local.
kubectl -n kube-system get configmap coredns -o yaml
kubectl -n kube-system get endpointslices -l kubernetes.io/service-name=kube-dns
kubectl -n atlas-dns exec client -- sh -c 'time nslookup kubernetes.default.svc.cluster.local.'
```

预期与验证：resolv.conf 含集群 DNS nameserver、命名空间搜索域与 ndots:5；短名解析经搜索域命中，绝对名直接命中；Corefile 可读，kube-dns 端点就绪。全程只读集群 DNS 配置，不修改 Corefile。

## 清理

kubectl delete namespace atlas-dns --wait=true，再 kubectl get namespace atlas-dns --ignore-not-found 确认为空。只删除本课 Namespace；不改动 kube-system 对象。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课命令输出（resolv.conf、解析过程、Corefile、耗时）为教学推演样例，未在真实集群执行；resolv.conf 结构与 ndots 语义、NodeLocal DNS 链路本地建议、CoreDNS kubernetes 插件 TTL 默认值依据所引官方文档与插件文档。配套现场实验未覆盖 DNS 路径，相关观察以本课 lab 在读者自有隔离环境复现为准。dns-delay 历史竞态只作边界说明，不由单次延迟样本判定。

- [Kubernetes 文档：Service 与 Pod 的 DNS](<https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/>)
- [Kubernetes 文档：自定义 DNS 服务（dnsConfig）](<https://kubernetes.io/docs/tasks/administer-cluster/dns-custom-nameservers/>)
- [Kubernetes 文档：NodeLocal DNS 缓存](<https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/>)
- [Kubernetes 文档：DNS 调试与解析](<https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/>)
- [CoreDNS 官方文档：kubernetes 插件（ttl 默认值）](<https://coredns.io/plugins/kubernetes/>)

## 关联课程与演练

- [dns-delay](dns-delay.md)
- [service-path](service-path.md)
- [network-policy](network-policy.md)
- [missing-rule](missing-rule.md)
- [vxlan-mtu](vxlan-mtu.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
