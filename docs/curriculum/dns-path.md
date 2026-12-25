<a id="dns-请求路径"></a>

# 外部域名偶尔慢，集群内名字却很快

短名和带末尾点的名字对照着查，顺着客户端配置、节点缓存、CoreDNS 和上游，看一次解析走过哪里。查询应答、对象同步和完整 HTTP 请求的时间分开看。

## 本课问题

api.example.com 只有两个点，为什么会先去查一串 cluster.local？一次慢查询，到底停在了哪一层？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/dns-path) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1读-pod-的-resolvconf"></a>

## 步骤 1：读客户端实际用的解析配置

先把 nameserver、search 和 ndots 记下来。后面的命令走哪个 DNS、查询名怎么拼，都从这里来。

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

nameserver 是 198.51.100.10，search 有 atlas-dns.svc.cluster.local、svc.cluster.local、cluster.local 三个，ndots 是 5。这是 ClusterFirst 的配置，kubelet 按集群 DNS 的设置生成容器里的 resolv.conf。

这个 nameserver 是 kube-dns Service 的 ClusterIP，后面是 CoreDNS，DNS 查询不会先去 API Server。有 NodeLocal DNS、换了 dnsPolicy、或者自定义了 dnsConfig 的话，地址和搜索配置都可能不同，以这个 Pod 里的文件为准。

</details>

<details>
<summary>补充说明</summary>

这是教学推演的配置。

</details>

<a id="步骤-2对照短名与绝对名的查询"></a>

## 步骤 2：两种写法，查一次比一比

分别查 kubernetes.default 和带末尾点的完整名字，对照它们用没用 search，结果有什么不同。

### 先预测

nameserver 和别的配置都不变，把查询名写成 kubernetes.default.svc.cluster.local.，末尾带个点。按 resolv.conf 的搜索规则，会有什么变化？

1. 直接查绝对名，跳过搜索域拼接
2. 会多出几轮搜索域拼接查询
3. 结果从 ClusterIP 变成 Pod IP
4. 绕开集群 DNS，直接去问上游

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

ndots:5 的意思是，名字里的点少于 5 个，就先当相对名，挨个拼上 search 后缀去试。kubernetes.default 只有一个点，于是依次试 kubernetes.default.atlas-dns.svc.cluster.local、kubernetes.default.svc.cluster.local……命中搜索域就返回 ClusterIP。

带末尾点的名字从 DNS 根开始算，不再拼后缀，一次命中，nameserver 也没换。搜索尝试可能产生 NXDOMAIN 和额外的往返，外部域名尤其吃亏。

答案：第 1 项。

末尾的点标明这是绝对名，解析器不再拼 search 后缀，问的还是配置里的那个 nameserver。

「绕开集群 DNS」是最常见的误解，点只改查询名，不改问谁。普通 Service 的地址也不会因为这个点变成 Pod IP，记录内容要看 headless 这类资源配置。想验证，就对照实际查询名的序列看还有没有后缀尝试，再分别记耗时。一次命令快了，别就此认定原因只有这一个。

</details>

<details>
<summary>补充说明</summary>

样例列的是短名可能拼出来的候选，以及绝对名的查法，不是 nslookup 采到的逐包记录。成功以后还会不会接着试，取决于客户端实现，别把所有候选都当成每次一定会发。想知道实际查了几次，得拿客户端的查询记录或 DNS 日志，nslookup 的普通结果一般不会把尝试都列出来。

</details>

<a id="步骤-3读-coredns-配置与缓存参数"></a>

## 步骤 3：读 Corefile，再找 kube-dns 后面是谁

把插件的 TTL、缓存、上游配置和 kube-dns 的后端地址放在一起读，弄清服务配置和查询入口各是什么。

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

示例 Corefile 把 kubernetes 插件的 ttl 设成 30，另外有 cache 30 和 forward . /etc/resolv.conf。kubernetes 插件文档里默认 TTL 是 5 秒，这份示例显式改了，实际以 Corefile 为准。cache 按相关 TTL 和插件配置留应答，forward 决定要转发的查询送去哪儿。

CoreDNS WATCH Service、EndpointSlice 这些对象来生成集群记录，这是控制信息。客户端的查询和应答走 UDP/TCP 53，并不是每次查询都去读 API Server。

</details>

<details>
<summary>补充说明</summary>

get endpointslices 的默认表能看到后端地址和端口，不显示 conditions.ready，输出里的 ready=true 是教学摘要。要看就绪条件，得读 YAML、JSON 或指定字段。地址在，也不代表 DNS 进程此刻能正常应答。

</details>

<a id="步骤-4确认是否有-nodelocal-dns"></a>

## 步骤 4：这个节点上有没有 DNS 缓存

先看 DaemonSet 和 Pod 的 nameserver，弄清走不走 NodeLocal DNS，再决定去哪一层找这次查询。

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

部署了 node-local-dns 的话，Pod 的 nameserver 可能指向一个链路本地地址。节点缓存命中就直接回，没命中再按配置转给 CoreDNS，能少几跳跨节点，也减轻 conntrack 压力。没部署时，就像本例这样直接访问 kube-dns 的 ClusterIP。

图里画了缓存这一层，实际经过哪些组件，按集群的部署来看。

</details>

<details>
<summary>补充说明</summary>

官方部署建议 IPv4 可以选 169.254 前缀的链路本地段，具体地址由清单决定，别看到一个长得像的地址就推断路径。

</details>

<a id="步骤-5区分解析延迟与连接延迟"></a>

## 步骤 5：解析和完整请求，各记各的时间

先单独跑 nslookup，再跑完整的 wget，两条命令的时间和结果分别留下，看慢是不是在解析阶段就已经出现了。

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

nslookup 量的是一次解析，wget 的总时间里有它自己的解析、连接和传输，两条命令不是同一个请求。前一条还可能改变缓存状态，所以别把两个数一减就当成精确的连接耗时。

想追搜索展开、缓存命中、CoreDNS 负载或上游延迟，按查询名、客户端和时间去对日志。节点级的累计查询数、丢包数、连接计数能帮你圈范围，要定位这一次慢查询，还得接着找对应的记录。

如果解析已经正常完成，是连接慢，再去查 Service、策略和后端。dns-delay 里那个 conntrack 竞态，只在特定版本、特定条件下出现。光看一次延迟认不出它，还需要能复现的对照和版本证据。

</details>

<details>
<summary>补充说明</summary>

这一步只有教学占位说明，没有实际的耗时样本。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="resolvconf-的生成与-ndots-的时序代价"></a>

### 短名怎么被展开，TTL 又管哪一段

kubelet 按 Pod 的 dnsPolicy 生成 resolv.conf。ClusterFirst 用集群 DNS 和命名空间搜索域，Default 继承节点的配置，None 配合 dnsConfig 自定义。具体怎么解析还取决于容器里的客户端和解析库，实际发了多少报文要结合查询记录来看。

ndots:5 下，atlas-web 这种相对名一般先拼 search 候选：atlas-web.&lt;ns&gt;.svc.cluster.local、atlas-web.svc.cluster.local、atlas-web.cluster.local。命中之前可能有好几轮查询或 NXDOMAIN，找到以后怎么处理看客户端实现。api.example.com 只有 2 个点，也可能先去试集群后缀。

末尾带点就是绝对名。dnsConfig 也能调 ndots，但先用对照确认问题在这儿再改。A 和 AAAA 分开查，请求还可能再多出一批，候选名的个数不能直接当成实际报文数。CoreDNS kubernetes 插件的 TTL 默认 5 秒，示例 Corefile 显式设成 30 秒，缓存还受 cache 配置影响。NodeLocal DNS 把缓存放到节点边上，能减少远端查询和 conntrack 竞争。

搜索展开能解释一部分外部域名的额外往返，但上游没应答的可能也还在。光凭一次 5 秒的延迟，也认不出是不是历史上那个 conntrack 竞态，要把名字、应答、重试和版本条件放在一起比。

<a id="coredns-的控制循环与请求跟踪"></a>

### 对象同步和 DNS 查询，是两条不同的路

本课常见的部署里，CoreDNS 以 Deployment 跑在 kube-dns Service 后面。kubernetes 插件靠 WATCH Service 和 EndpointSlice 这些对象维护 DNS 记录。普通 Service 的 A 记录对应 ClusterIP，headless Service（clusterIP: None）可以返回符合条件的端点 Pod IP，一般受就绪状态影响，SRV 记录表达命名端口。

WATCH 是控制信息，查询和应答走 UDP/TCP 53 的数据面。先在客户端用 nslookup 或 dig 记下结果和时间，再查 kube-dns 的地址、端口和实际的就绪条件。默认的 EndpointSlice 表证明不了 ready=true，更替代不了查询应答。

开了 log 插件的话，可以在授权范围内按客户端、查询名和时间去查 CoreDNS 收没收到请求，回的是 NOERROR 还是 NXDOMAIN。外部域名还要看 forward 的上游和节点的 resolv.conf。有 NodeLocal DNS 时先看本节点的缓存，缓存命中的请求不一定到得了 CoreDNS。用汇总指标圈范围，再用单次查询记录确认具体过程。

NXDOMAIN、SERVFAIL 和超时是不同的响应或失败方式。解析成功以后连接失败，就转到《沿 Service 查一次连接失败》（service-path）、《给 client 加一条出站策略》（network-policy）这些课接着查。Corefile 影响整个集群的解析，本课只读，不改全局 DNS 配置。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 Pod | 客户端配了哪些搜索规则 |
| 节点 DNS 缓存 | 这次查询先到了哪个解析器 |
| CoreDNS | 查询和转发记录对不对得上 |
| API Server | 对象怎么同步成 DNS 记录 |
| 上游 DNS | 最后的查询送到了哪个上游 |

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

Pod 查外部域名 api.example.com 比较慢，集群内的名字都正常。下一步先查什么？

1. 重启 CoreDNS Pod
2. 查这个 Service 的 selector 和端点
3. 看是不是先拼了搜索后缀才查绝对名
4. 增加 CoreDNS 副本数

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

先记下实际的查询名，再拿带末尾点的绝对名做对照，就能验证 ndots:5 和搜索域是不是带来了额外查询。外部名字慢、集群内名字正常，正好指向这个方向。之后再用日志和多次对照确认是不是真由名字展开造成的。

重启和扩容 CoreDNS 是最顺手的两招，可重启改变不了客户端的展开规则。扩副本也得先有 CoreDNS 容量不足的证据，上游慢或者后缀尝试，都不会因为多几个副本就消失。普通业务 Service 的 selector 和外部名字的展开无关，DNS 服务自己的端点状态倒可以另外查一下。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

名字的写法和上游的应答，各会改变查询的哪一段？

模型里外部域名的点数少于 ndots，没有缓存命中，集群 DNS 正常。所有搜索后缀都很快返回 NXDOMAIN，最后的请求转给同一个上游。只改末尾带不带点、上游回不回。

| 组别 | 查询名写法 | 最终上游应答 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 末尾不带点 | 正常返回记录 | 查了几轮，最后解析成功 | 按模型设定，相对名先试后缀，之后原名拿到了上游的应答。多出来的查询加了几步，但这次还是拿到了记录。 | 按同一次解析的记录，看 search、ndots、实际查询名的序列和最终应答。 |
| B | 末尾不带点 | 始终没有应答 | 查了几轮，还是超时 | 后缀都很快回了 NXDOMAIN，最后那次查询却等不到上游的应答，这两段要分别计时。 | 把后缀查询的 NXDOMAIN 和最后转发的超时对到同一个客户端、同一时间，分别留记录。 |
| C | 末尾带点 | 正常返回记录 | 直接查绝对名，成功了 | 末尾的点跳过了后缀拼接，nameserver 没变，还是走同一条 DNS 路径，从正常的上游拿到记录。 | 看发出去的是不是绝对名、应答和 nameserver，确认没有搜索后缀的尝试。 |
| D | 末尾带点 | 始终没有应答 | 查绝对名，还是超时 | 后缀尝试少了，可模型里的上游一直不回，最后那次查询照样失败。 | 看绝对名的转发和超时记录，把失败的位置和客户端的后缀展开分开。 |

</details>

## 独立复现与预检

在可以丢的测试集群里建临时 Namespace atlas-dns 和 client Pod，kubectl 要有对应权限，还要能读所列的 kube-system DNS 对象。节点上缓存 busybox:1.36.1 或者等价的镜像，里面要有 nslookup 和 wget，集群 DNS 要正常。先看 Namespace 是不是本课独占新建的。碰到这几种情况就先停下：同名对象不归本课，镜像不可用，DNS 不通，或者 65 秒还没 Ready。弄清归属以后再清理。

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

预期与验证：在本课的 ClusterFirst 示例里，resolv.conf 里有集群 DNS 的 nameserver、命名空间搜索域和 ndots:5。短名和绝对名都能解析出 kubernetes.default 的地址，实际试了几次要另有查询记录才知道。Corefile 读得到，默认 EndpointSlice 表只显示地址和端口，就绪条件要另查字段。实验只读 DNS 配置，不改 Corefile。


## 清理

确认 atlas-dns 归本课以后，执行 kubectl delete namespace atlas-dns --wait=true，再用 kubectl get namespace atlas-dns --ignore-not-found 看一眼，没有输出就清干净了。只删本课的 Namespace，kube-system 里的对象不动。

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
- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [加了一条出站策略，DNS 还查得动吗](network-policy.md)
- [清晨一批节点接连失联，新补的节点却没事](missing-rule.md)
- [小包能通，大请求怎么就卡住了？](vxlan-mtu.md)

上一篇：[Pod 都好好的，经 Service 就是连不上](service-path.md) · 下一篇：[HTTPS 不通，先看卡在握手还是路由](ingress-tls.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
