<a id="dns-请求路径"></a>

# 查一次 DNS，先从 resolv.conf 看起

比较短名与带末尾点的名字，沿客户端配置、节点缓存、CoreDNS 和上游读取解析过程。把查询应答、对象同步和完整 HTTP 请求的时间分开看。

## 本课问题

一个域名偶尔慢，先查名字怎样展开，还是先看 CoreDNS？怎样找到这次查询经过的地方？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/dns-path) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读-pod-的-resolvconf"></a>

## 步骤 1：读客户端实际使用的解析配置

先记下 nameserver、search 和 ndots。后面的命令使用什么 DNS、怎样组织查询名，都要从这里判断。

### 操作

```bash
kubectl -n atlas-dns exec client -- cat /etc/resolv.conf
```

<details>
<summary>看输出与解释</summary>

```text
nameserver 198.51.100.10
search atlas-dns.svc.cluster.local svc.cluster.local cluster.local
options ndots:5
（教学推演样例，nameserver 为集群 DNS 的 ClusterIP）
```

示例 nameserver 为 198.51.100.10，search 有 atlas-dns.svc.cluster.local、svc.cluster.local、cluster.local，ndots 为 5。这是 ClusterFirst 的教学配置，kubelet 按集群 DNS 配置生成容器中的 resolv.conf。

此处 nameserver 是 kube-dns Service 的 ClusterIP，后端为 CoreDNS，DNS 查询不会先到 API Server。若有 NodeLocal DNS、其他 dnsPolicy 或自定义 dnsConfig，实际地址和搜索配置可能不同，应继续读本 Pod 的文件。

</details>

<a id="步骤-2对照短名与绝对名的查询"></a>

## 步骤 2：比较两种查询名写法

分别查询 kubernetes.default 和带末尾点的完整名字，对照它们使用的 search 配置与返回结果。

### 先预测

nameserver 与其他配置不变，把查询名写成 kubernetes.default.svc.cluster.local.，末尾带点。按 resolv.conf 的搜索语义，会发生什么变化？

1. 直接查询绝对名，跳过搜索域拼接
2. 产生更多搜索域拼接查询
3. 结果从 ClusterIP 改为 Pod IP
4. 跳过集群 DNS，直接查询上游

### 操作

```bash
kubectl -n atlas-dns exec client -- nslookup kubernetes.default
kubectl -n atlas-dns exec client -- nslookup kubernetes.default.svc.cluster.local.
```

<details>
<summary>看输出与解释</summary>

```text
短名：依次尝试 kubernetes.default.atlas-dns.svc.cluster.local、kubernetes.default.svc.cluster.local、kubernetes.default.cluster.local，命中搜索域后返回 ClusterIP
绝对名（末尾带点）：直接查询该绝对名，一次命中
（教学推演样例）
```

样例列出短名可能拼接的候选名称，以及绝对名的查询方式，不是 nslookup 已采集的逐包记录。ndots:5 下，点数不足的相对名通常先尝试 search 后缀，成功后的继续行为还取决于客户端实现，不能把所有候选都当成每次必然发出的请求。

带末尾点的名字明确从 DNS 根开始，不再拼接 search 后缀，nameserver 并没有随之改变。搜索尝试可能产生 NXDOMAIN 与额外往返。要确认实际查询次数，需取得对应客户端的查询记录或 DNS 日志，nslookup 的普通结果页本身通常不列出所有尝试。

答案：第 1 项。

末尾点标明绝对名，解析器无需再拼接 search 后缀，仍向配置的 nameserver 查询。普通 Service 的地址不会因这个点变成 Pod IP，headless 等资源配置才会影响记录内容。

可以对照实际查询名序列确认是否还有后缀尝试，再分别记录耗时。一次命令耗时更短不足以证明只有这一个原因，也不能据此说查询绕过了集群 DNS。

</details>

<a id="步骤-3读-coredns-配置与缓存参数"></a>

## 步骤 3：读 Corefile，再找 kube-dns 后端

把插件的 TTL、缓存、上游配置与 kube-dns 的后端地址一起读取，确认服务配置和查询入口各是什么。

### 操作

```bash
kubectl -n kube-system get configmap coredns -o yaml
kubectl -n kube-system get endpointslices -l kubernetes.io/service-name=kube-dns
```

<details>
<summary>看输出与解释</summary>

```text
Corefile: kubernetes cluster.local ... { ttl 30 }（示例配置，以实际为准）
cache 30
forward . /etc/resolv.conf
endpointslice: CoreDNS Pod 端点 ready=true
（教学推演样例）
```

Corefile 示意把 kubernetes 插件的 ttl 设为 30，另有 cache 30 和 forward . /etc/resolv.conf。kubernetes 插件文档的默认 TTL 为 5 秒，这份示例显式覆盖，实际以 Corefile 为准。cache 按相关 TTL 与插件配置保留应答，forward 决定需转发的查询送到哪里。

CoreDNS WATCH Service、EndpointSlice 等对象形成集群记录，这属于控制信息。DNS 客户端的应答走 UDP/TCP 53，不是每次查询都去读取 API Server。

本步的 get endpointslices 默认表可以看到后端地址和端口，不显示 conditions.ready。输出里的 ready=true 是教学摘要，要确认就绪条件需进一步读 YAML、JSON 或显式字段。地址出现也不证明 DNS 进程此刻能正常应答。

</details>

<a id="步骤-4确认是否有-nodelocal-dns"></a>

## 步骤 4：确认本节点有没有 DNS 缓存

先核对 DaemonSet 和 Pod 的 nameserver，确定是否经过 NodeLocal DNS，再决定到哪一层找这次查询。

### 操作

```bash
kubectl -n kube-system get daemonsets
kubectl -n atlas-dns exec client -- cat /etc/resolv.conf
```

<details>
<summary>看输出与解释</summary>

```text
（教学推演样例：若部署了 node-local-dns DaemonSet，resolv.conf 的 nameserver 可能指向链路本地地址）
```

若部署了 node-local-dns，Pod 的 nameserver 可能指向链路本地地址。官方部署建议可选 IPv4 的 169.254 前缀链路本地段，具体地址由清单决定，不能只看到一个相似地址就推断路径。

节点缓存命中时可直接应答，未命中再按配置转发到 CoreDNS，有助于减少跨节点跳数与 conntrack 压力。没有部署时，此示例直接访问 kube-dns ClusterIP。图示包含缓存这一层，实际经过哪些组件应按集群部署核对。

</details>

<a id="步骤-5区分解析延迟与连接延迟"></a>

## 步骤 5：分别记录解析与完整请求耗时

先运行单独的 nslookup，再运行完整 wget，保留两次命令各自的时间与结果，检查慢是否已经出现在解析阶段。

### 操作

```bash
kubectl -n atlas-dns exec client -- sh -c 'time nslookup atlas-web.atlas-dns.svc.cluster.local.'
kubectl -n atlas-dns exec client -- sh -c 'time wget -T 2 -q -O - http://atlas-web.atlas-dns.svc.cluster.local./'
```

<details>
<summary>看输出与解释</summary>

```text
nslookup 耗时与 wget 总耗时分别记录
（教学推演样例；差值近似连接与传输时间）
```

这一步只有教学占位说明，没有实际耗时样本。nslookup 测一次解析，wget 的总时间包含它自己的解析、连接和传输，两次命令不是同一个请求。前一次还可能改变缓存状态，因此不能把二者简单相减当成精确连接耗时。

若要追查搜索展开、缓存命中、CoreDNS 负载或上游延迟，应按查询名、客户端和时间对应日志。节点级累计查询数、丢包数或连接计数可帮助选择调查范围，定位这次慢查询则要继续查对应记录。

解析已正确完成但连接慢时，再查 Service、策略和后端。单次延迟不能确认 dns-delay 中特定版本、特定条件的 conntrack 竞态，仍需要可复现对照与版本证据。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="resolvconf-的生成与-ndots-的时序代价"></a>

### 短名怎样被展开，TTL 又影响哪一段

kubelet 根据 Pod dnsPolicy 生成 resolv.conf。ClusterFirst 使用集群 DNS 和命名空间搜索域，Default 继承节点配置，None 配合 dnsConfig 自定义。具体解析行为还取决于容器内客户端和解析库，实际报文数应结合查询记录核对。

ndots:5 下，atlas-web 这样的相对名通常先拼接 search 候选：atlas-web.&lt;ns&gt;.svc.cluster.local、atlas-web.svc.cluster.local、atlas-web.cluster.local。命中前可能出现多轮查询或 NXDOMAIN，找到结果后的处理则依客户端实现。api.example.com 只有 2 个点，也可能先尝试集群后缀。

末尾带点明确为绝对名。dnsConfig 也能调整 ndots，但应先通过对照确认问题。A 与 AAAA 查询可能进一步增加请求数量，不能把候选名称数直接当成实际报文数。CoreDNS kubernetes 插件的 TTL 默认是 5 秒，示例 Corefile 显式设为 30 秒，缓存还受 cache 配置影响。NodeLocal DNS 把缓存放到节点附近，可减少远端查询与 conntrack 竞争。

搜索展开能解释部分外部域名的额外往返，却不能据此排除上游无应答。一次 5 秒延迟也不能确认历史 conntrack 竞态，要把名称、应答、重试与版本条件放在一起比较。

<a id="coredns-的控制循环与请求跟踪"></a>

### 对象同步与 DNS 查询，是两条不同的路径

在本课常见部署中，CoreDNS 以 Deployment 运行在 kube-dns Service 之后。kubernetes 插件通过 WATCH Service 与 EndpointSlice 等对象维护 DNS 记录。普通 Service 的 A 记录对应 ClusterIP，headless Service（clusterIP: None）可返回符合条件的端点 Pod IP，通常受就绪状态影响，SRV 记录表达命名端口。

WATCH 是控制信息，查询与应答走 UDP/TCP 53 的数据面。先从客户端的 nslookup 或 dig 记录结果和时间，再检查 kube-dns 地址、端口与实际就绪条件。默认 EndpointSlice 表不能直接证明 ready=true，更不能替代查询应答。

若已启用 log 插件，可在授权范围内按客户端、查询名和时间查 CoreDNS 是否收到请求，以及 NOERROR、NXDOMAIN 等返回。外部域名还需看 forward 上游与节点 resolv.conf。有 NodeLocal DNS 时先核对本节点缓存，缓存命中不一定到达 CoreDNS。用汇总指标选取调查范围，再以单次查询记录确认具体过程。

NXDOMAIN、SERVFAIL 与超时是不同响应或失败方式，解析成功后的连接失败则转到《沿 Service 查一次连接失败》（service-path）、《给 client 加一条出站策略》（network-policy）等课继续排查。Corefile 会影响集群解析，本课只读检查，不修改全局 DNS 配置。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 Pod | 客户端配置了哪些搜索规则 |
| 节点 DNS 缓存 | 这次查询先到哪个解析器 |
| CoreDNS | 查询与转发记录能否对应 |
| API Server | 对象怎样同步为 DNS 记录 |
| 上游 DNS | 最终查询送到哪个上游 |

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

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

Pod 查询外部域名 api.example.com 比较慢，集群内名字正常。下一步先查什么？

1. 重启 CoreDNS Pod
2. 查这个 Service 的 selector 和端点
3. 观察是否先拼接搜索后缀，再查询绝对名
4. 增加 CoreDNS 副本数

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

先记录实际查询名，再用带末尾点的绝对名作对照，可以检验 ndots:5 与搜索域是否带来额外查询。外部名字慢、集群内名字正常，符合这个调查方向。再用日志与多次对照确认是否确由名称展开造成。

重启 CoreDNS 不改变客户端展开规则。普通业务 Service 的 selector 不是外部名字展开的输入，DNS 服务自身的端点状态则可作为另一个检查项。增加副本需有 CoreDNS 容量不足的证据，上游慢或后缀尝试不会仅靠扩副本消失。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

名字写法和上游应答，各会改变哪一段查询？

本模型固定外部域名点数少于 ndots，没有缓存命中，集群 DNS 正常。所有搜索后缀都快速返回 NXDOMAIN，最终请求转给同一上游。只改变末尾点和上游是否应答。

| 组别 | 查询名写法 | 最终上游应答 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 末尾不带点 | 正常返回记录 | 多轮查询后成功解析 | 按模型设定，相对名先尝试后缀，随后原名得到上游应答。额外查询增加了步骤，但本次仍能取得记录。 | 按同一次解析记录核对 search、ndots、实际查询名序列和最终应答。 |
| B | 末尾不带点 | 始终没有应答 | 多轮查询后仍超时 | 后缀已经快速返回 NXDOMAIN，最终查询却等不到上游应答，两个阶段应分别计时。 | 把后缀查询的 NXDOMAIN 与最终转发超时对应到同一客户端和时间，分别保留记录。 |
| C | 末尾带点 | 正常返回记录 | 直接查询绝对名并成功 | 末尾点跳过后缀拼接，nameserver 不变，仍通过同一 DNS 路径从正常上游取得记录。 | 核对发送的绝对名、应答与 nameserver，确认没有搜索后缀尝试。 |
| D | 末尾带点 | 始终没有应答 | 绝对名查询仍然超时 | 后缀尝试减少了，但模型中的上游始终无应答，最终查询仍失败。 | 查看绝对名的转发与超时记录，区分失败位置和客户端后缀展开。 |

</details>

## 独立复现与预检

在可丢弃测试集群中创建临时 Namespace atlas-dns 和 client Pod，kubectl 需有相应权限，以及读取所列 kube-system DNS 对象的权限。节点缓存 busybox:1.36.1 或等价镜像，包含 nslookup、wget，集群 DNS 应正常。先确认 Namespace 为本课独占创建。同名对象不属于本课、镜像不可用、DNS 不可达，或 65 秒未 Ready 时停止，确认归属后清理。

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

预期与验证：在本课 ClusterFirst 示例中，resolv.conf 应有集群 DNS nameserver、命名空间搜索域与 ndots:5。短名和绝对名都应解析出 kubernetes.default 的地址，实际尝试次数需另有查询记录才能确认。Corefile 应可读，默认 EndpointSlice 表仅显示地址和端口，就绪条件需另查字段。本实验只读 DNS 配置，不修改 Corefile。


## 清理

核对 atlas-dns 归属后，执行 kubectl delete namespace atlas-dns --wait=true，再执行 kubectl get namespace atlas-dns --ignore-not-found，确认没有输出。只删除本课 Namespace，不改动 kube-system 对象。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：resolv.conf、展开候选、Corefile 和耗时说明均为教学推演，未在真实集群执行。配置结构、ndots 语义、NodeLocal DNS 地址建议和 kubernetes 插件默认 TTL，依据已登记的官方与插件文档。

配套现场实验没有覆盖 DNS。示例没有保存逐包查询记录、缓存命中记录或真实耗时，不能把候选列表、命令耗时差或节点累计计数当作单次查询原因的实测证据。dns-delay 仅用于说明特定版本竞态的验证边界。

内容修订：1。

- [Kubernetes 文档：Service 与 Pod 的 DNS](<https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/>)
- [Kubernetes 文档：自定义 DNS 服务（dnsConfig）](<https://kubernetes.io/docs/tasks/administer-cluster/dns-custom-nameservers/>)
- [Kubernetes 文档：NodeLocal DNS 缓存](<https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/>)
- [Kubernetes 文档：DNS 调试与解析](<https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/>)
- [CoreDNS 官方文档：kubernetes 插件（ttl 默认值）](<https://coredns.io/plugins/kubernetes/>)

</details>

## 关联课程与演练

- [偶尔有请求正好多等 5 秒](dns-delay.md)
- [沿 Service 查一次连接失败](service-path.md)
- [给 client 加一条出站策略](network-policy.md)
- [清晨一批节点接连失联，新补的节点却没事](missing-rule.md)
- [小包能过，大请求卡在哪？](vxlan-mtu.md)

上一篇：[沿 Service 查一次连接失败](service-path.md) · 下一篇：[HTTPS 没通，先把入口分段看](ingress-tls.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
