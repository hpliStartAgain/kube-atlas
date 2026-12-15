<a id="加购物车开始报错redis-却在线"></a>

# redis 好好的，加购物车却一直报 500

## 现场问题

10:00 安全团队在 shop 命名空间启用了出口默认拒绝，并为 cart 访问 redis 单独加了一条放行策略。10:05 起加购物车接口大量返回 500，cart 日志反复出现 redis 连接失败。redis 的监控显示连接数下降，延迟正常。

影响：加购物车成功率从 99.9% 跌到 3% 左右，下单转化跟着下滑。

<details>
<summary>看案情提要</summary>

10:00 shop 命名空间启用出口默认拒绝，10:05 起加购物车接口大量 500，redis 监控却正常。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/policy-deny) · 约 20 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看 cart 最近的错误日志

```bash
kubectl logs -n shop deploy/cart --since=5m | tail -n 2
```

<details>
<summary>看检查线索</summary>

沿 err 里的动作、目标地址、协议和端口，辨认记录涉及名字解析、TCP 建连还是后续操作。msg 是应用给日志起的名称，不能代替内层错误。末尾两行也不足以概括整个服务的失败情况。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
level=error msg="redis connect" addr=redis.shop.svc.cluster.local:6379 err="dial tcp: lookup redis.shop.svc.cluster.local on 203.0.113.10:53: read udp 198.51.100.37:41822->203.0.113.10:53: i/o timeout"
level=error msg="add item failed" sku=A-1001 err="redis unavailable"
```

</details>

### 列出 shop 命名空间的网络策略

```bash
kubectl get networkpolicy -n shop
```

<details>
<summary>看检查线索</summary>

NAME 标识策略，POD-SELECTOR 表示选择哪些源 Pod，&lt;none&gt; 在这张表中表示未限定标签、选中本命名空间全部 Pod。这里只列名称和选择条件，方向及放行目标要另读策略内容，并结合 Pod 标签核对。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME                  POD-SELECTOR   AGE
allow-cart-to-redis   app=cart       47m
default-deny-egress   <none>         47m
```

</details>

### 查看 cart 的放行策略内容

```bash
kubectl describe networkpolicy allow-cart-to-redis -n shop
```

<details>
<summary>看检查线索</summary>

先读顶层 PodSelector 和 Policy Types，再读放行方向下的协议、端口及目标选择条件。对出口已隔离的 Pod，允许范围取所有选中它的出口策略规则的并集。这次只 describe 一条策略，判断完整出口范围还需读取其他策略。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Name:         allow-cart-to-redis
Namespace:    shop
Created on:   2026-12-15 10:02:41 +0800 CST
Labels:       <none>
Annotations:  <none>
Spec:
  PodSelector:     app=cart
  Not affecting ingress traffic
  Allowing egress traffic:
    To Port: 6379/TCP
    To:
      PodSelector: app=redis
  Policy Types: Egress
```

</details>

### 分别从 cart 和其他命名空间解析 redis

```bash
kubectl exec -n shop deploy/cart -- nslookup -timeout=2 redis.shop.svc.cluster.local; kubectl exec -n tools deploy/toolbox -- nslookup -timeout=2 redis.shop.svc.cluster.local
```

<details>
<summary>看检查线索</summary>

按命令顺序分开 cart 和 toolbox 的结果，Server 是使用的 DNS 服务器，Name 下的 Address 是解析结果。比较同一名字在两个源 Pod 上的表现，可帮助缩小差异范围，但单次成功或失败都不足以确认整个 DNS 服务的状态。两处来源的节点、配置与策略可能不同，差异原因还需分别核对。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
;; connection timed out; no servers could be reached

command terminated with exit code 1
Server:		203.0.113.10
Address:	203.0.113.10:53

Name:	redis.shop.svc.cluster.local
Address: 203.0.113.57
```

</details>

### 从 cart 直接连接 redis Pod 的 6379

```bash
kubectl exec -n shop deploy/cart -- nc -zv -w 2 198.51.100.84 6379
```

<details>
<summary>看检查线索</summary>

这次 nc 只测试从 cart 到指定 Pod IP 和端口的 TCP 建连。若显示 open，说明此次连接能够建立，不能据此确认某条策略生效或 Redis 命令可用。名字解析和 Service 地址都需要另外验证。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
198.51.100.84 (198.51.100.84:6379) open
```

</details>

### 调用一次加购物车接口

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' -X POST https://shop.atlas.example/api/cart/items -H 'Content-Type: application/json' -d '{"sku":"A-1001","qty":1}'
```

<details>
<summary>看检查线索</summary>

看状态码和耗时。耗时接近某个固定值时，往往是请求在某一步等满了超时，可以和应用里配置的超时对一对。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
500 10.021
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. redis 放行规则写错了
2. 默认拒绝出口挡住了 DNS 查询
3. CoreDNS 出现故障
4. redis 连接数打满，拒绝新连接

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 删除默认拒绝出口策略

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl -n shop delete networkpolicy default-deny-egress
```

</details>

2. 放行到 CoreDNS 的 53 端口

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl apply -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-dns-egress
  namespace: shop
spec:
  podSelector: {}
  policyTypes: ["Egress"]
  egress:
  - to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: kube-system
      podSelector:
        matchLabels:
          k8s-app: kube-dns
    ports:
    - {protocol: UDP, port: 53}
    - {protocol: TCP, port: 53}
EOF
```

</details>

3. 把 redis 地址改成 Pod IP

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
kubectl -n shop set env deployment/cart REDIS_ADDR=198.51.100.84:6379
```

</details>

4. 重启 CoreDNS

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
kubectl -n kube-system rollout restart deployment/coredns
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- redis 放行规则写错了（不成立）：从 cart 直接连 redis Pod 的 6379 能建立连接，日志里的失败发生在名字解析阶段。直接用 Pod 地址连 6379 也超时，或者策略的 podSelector 和 redis 的标签对不上时，再查这条放行规则。
- 默认拒绝出口挡住了 DNS 查询（成立）：按演练给定的完整策略配置，default-deny-egress 选中 shop 全部 Pod 并隔离出口，allow-cart-to-redis 只允许 cart 到 redis 的 TCP 6379，没有覆盖到 DNS 的 53 端口。日志中的失败发生在解析阶段。确认现场也符合这个解释，需要读全所有选中 cart 的出口策略，并核对实际 DNS 目标与协议。
- CoreDNS 出现故障（不成立）：tools 的一次查询成功，说明这次查询收到了应答，不能排除其他 CoreDNS 副本或路径的局部故障。本案按 DNS 服务可用、出口规则遗漏 DNS 来推演。现场应比较两个源 Pod 的解析配置、节点与目标，再查 CoreDNS 就绪、日志和对应查询，区分服务端故障与源侧路径问题。
- redis 连接数打满，拒绝新连接（不成立）：失败发生在 DNS 查询阶段，还没连到 redis，redis 的延迟正常，连接数反而下降了。连接已经建立而命令超时，或者 redis 报 max number of clients reached 时，才是连接数的问题。

### 处置说明

- 删除默认拒绝出口策略（不采用）：cart 仍被 allow-cart-to-redis 这条 Egress 策略选中，删除 default-deny-egress 后出口依然受隔离，DNS 也没有进入允许范围，不能靠删这一条恢复。对没有被其他出口策略选中的 Pod，这样删除还会撤掉出口限制。若默认拒绝确属误操作，回退也需安全负责人同意，并核对全部选中策略的共同效果。
- 放行到 CoreDNS 的 53 端口（有效）：保留默认拒绝，只补上命名空间里所有 Pod 都要用的 DNS 出口。目标限定为 kube-system 里带 k8s-app=kube-dns 标签的 Pod，同时放行 UDP 和 TCP，应答被截断后改走 TCP 的情况也能覆盖。改完复查 cart 的解析、日志和加购物车接口。
- 把 redis 地址改成 Pod IP（不采用）：绕开了 DNS，但 Pod 一重建地址就变，cart 访问的其他名字照样解析失败，问题只是被推后了。只在排查时临时验证直连路径，验证完要改回 Service 名字。
- 重启 CoreDNS（不采用）：重启不会改变 cart 的出口规则，解决不了本案设定的 DNS 放行遗漏，还可能短暂影响其他查询。tools 的一次成功不能证明所有 CoreDNS 副本健康，但也没有提供需要重启的证据。若怀疑解析服务本身异常，应先核对目标副本、就绪状态、日志及查询路径，再决定恢复办法。

### 证据解释

**查看 cart 最近的错误日志**：沿 err 里的动作、目标地址、协议和端口，辨认记录涉及名字解析、TCP 建连还是后续操作。msg 是应用给日志起的名称，不能代替内层错误。末尾两行也不足以概括整个服务的失败情况。

**列出 shop 命名空间的网络策略**：NAME 标识策略，POD-SELECTOR 表示选择哪些源 Pod，&lt;none&gt; 在这张表中表示未限定标签、选中本命名空间全部 Pod。这里只列名称和选择条件，方向及放行目标要另读策略内容，并结合 Pod 标签核对。

**查看 cart 的放行策略内容**：先读顶层 PodSelector 和 Policy Types，再读放行方向下的协议、端口及目标选择条件。对出口已隔离的 Pod，允许范围取所有选中它的出口策略规则的并集。这次只 describe 一条策略，判断完整出口范围还需读取其他策略。

**分别从 cart 和其他命名空间解析 redis**：按命令顺序分开 cart 和 toolbox 的结果，Server 是使用的 DNS 服务器，Name 下的 Address 是解析结果。比较同一名字在两个源 Pod 上的表现，可帮助缩小差异范围，但单次成功或失败都不足以确认整个 DNS 服务的状态。两处来源的节点、配置与策略可能不同，差异原因还需分别核对。

**从 cart 直接连接 redis Pod 的 6379**：这次 nc 只测试从 cart 到指定 Pod IP 和端口的 TCP 建连。若显示 open，说明此次连接能够建立，不能据此确认某条策略生效或 Redis 命令可用。名字解析和 Service 地址都需要另外验证。

**调用一次加购物车接口**：看状态码和耗时。耗时接近某个固定值时，往往是请求在某一步等满了超时，可以和应用里配置的超时对一对。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：演练给定的策略配置在 shop 隔离全部 Pod 的出口，只为 cart 放行到 redis 的 TCP 6379。cart 按 Service 名访问 redis，先发往 DNS 的查询不在允许规则的并集中。网络插件在本案按丢包处理，解析超时，应用把它记为 redis 连接失败。这个原因依赖完整策略和实际 DNS 路径，不能由策略名称或一次对照查询单独确认。

**机制**：NetworkPolicy 按 Pod 选择。一个 Pod 被任意一条 Egress 类型策略选中后，出口就受到隔离，允许范围取所有选中它的出口策略规则的并集。对这些 Pod，只声明 Egress、不含放行规则的策略不增加任何允许目标。删除其中一条策略，也不一定解除隔离。规则由支持 NetworkPolicy 的网络插件实施，被拒绝的流量可能表现为丢包超时，本案采用这一行为。

cart 的错误包含 lookup redis.shop.svc.cluster.local on 203.0.113.10:53，记录的是 UDP 解析超时，未走到该次访问的 redis TCP 建连。msg 中的 redis connect 是应用的操作名称。演练给定的 default-deny-egress 选中全部 Pod 且不含出口放行规则，展示的 allow-cart-to-redis 只覆盖 app=redis 的 TCP 6379。两者合起来没有允许 DNS，cart 即使删掉默认拒绝，仍被另一条出口策略隔离。现场需读完整规则并核对 Pod 标签，列表中的名称不能代替这些内容。

同一个名字从 tools 查询收到应答，从 cart 查询超时，只能说明这两次观测存在差异。它不能排除某个 DNS 副本或路径的局部故障，需继续比对源 Pod 的节点、解析配置、查询目标与网络规则。cart 直连 redis Pod IP 的 6379 得到 open，只证明这次 TCP 连接建立，不证明具体哪条规则生效，也没有验证 Redis 命令。加购物车请求返回 500，总耗时为 10.021 秒，要确认是否等满应用的某项超时，还需读取相应配置与请求日志。

修复后，shop 列表增加 allow-dns-egress。按提交的策略，它选中全部 Pod，目标是 kube-system 中带 k8s-app=kube-dns 标签的 Pod，放行 UDP 与 TCP 53。列表本身不能验证规则内容和实施情况，需结合策略回读与查询结果。两处解析都收到应答，redis 直连的前后结果一致，cart 日志记录连接池建立和一次加购物车耗时 4 毫秒，接口请求 87 毫秒返回 200。这些是各次观测的结果，完整恢复还应覆盖实际用户请求和后续采样。

**预防**：启用出口默认拒绝时，把 DNS 放行作为同一个变更的一部分。在预发环境用解析、直连、业务请求三类检查验证策略。为解析超时和 NetworkPolicy 丢包建立可观测指标。

**边界与反例**：直连 Pod IP 也失败时，应继续区分源侧策略、路由、目的侧入口与 Redis 监听，不能只归给一条放行规则。多个命名空间都解析失败时，DNS 服务、共同路径与策略都需检查，不能直接认定 CoreDNS 故障。某个源查询成功也不能排除其他副本的局部故障。使用 NodeLocal DNSCache 时，实际 DNS 目标可能是节点本地地址，按 CoreDNS Pod 选择的规则未必匹配，要按网络插件文档核对。插件未实施 NetworkPolicy 时，规则对象的存在不代表有流量限制，不能用它解释本案的阻断。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 加购物车 API | 业务错误对应哪个阶段 |
| cart Pod | 解析和连接各留什么记录 |
| 出口策略 | 选中了哪些来源和目的 |
| CoreDNS（kube-system） | 名字查询走哪种协议 |
| redis（shop） | 比较地址和端口的观测 |

| 区域 | 对象 |
| --- | --- |
| shop 命名空间 | 加购物车 API、cart Pod、redis（shop） |
| 节点数据面 | 出口策略 |
| kube-system | CoreDNS（kube-system） |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| 加购物车 API | cart Pod | 请求转发 | 加购物车请求 |
| cart Pod | 出口策略 | 请求转发 | DNS 查询 UDP 53 |
| 出口策略 | CoreDNS（kube-system） | 请求转发 | 无放行规则，默认拒绝 |
| cart Pod | redis（shop） | 请求转发 | TCP 6379，已放行 |
| redis（shop） | cart Pod | 返回 | redis 响应 |
| CoreDNS（kube-system） | cart Pod | 返回 | DNS 应答（修复后） |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查看 cart 最近的错误日志、分别从 cart 和其他命名空间解析 redis、从 cart 直接连接 redis Pod 的 6379。处置生效后重新检查：分别从 cart 和其他命名空间解析 redis、列出 shop 命名空间的网络策略、调用一次加购物车接口。

### 分别从 cart 和其他命名空间解析 redis

```bash
kubectl exec -n shop deploy/cart -- nslookup -timeout=2 redis.shop.svc.cluster.local; kubectl exec -n tools deploy/toolbox -- nslookup -timeout=2 redis.shop.svc.cluster.local
```

<details>
<summary>看修复后输出与读法</summary>

```text
Server:		203.0.113.10
Address:	203.0.113.10:53

Name:	redis.shop.svc.cluster.local
Address: 203.0.113.57

Server:		203.0.113.10
Address:	203.0.113.10:53

Name:	redis.shop.svc.cluster.local
Address: 203.0.113.57
```

按命令顺序分开 cart 和 toolbox 的结果，Server 是使用的 DNS 服务器，Name 下的 Address 是解析结果。比较同一名字在两个源 Pod 上的表现，可帮助缩小差异范围，但单次成功或失败都不足以确认整个 DNS 服务的状态。两处来源的节点、配置与策略可能不同，差异原因还需分别核对。

</details>

### 列出 shop 命名空间的网络策略

```bash
kubectl get networkpolicy -n shop
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME                  POD-SELECTOR   AGE
allow-cart-to-redis   app=cart       53m
allow-dns-egress      <none>         2m
default-deny-egress   <none>         53m
```

NAME 标识策略，POD-SELECTOR 表示选择哪些源 Pod，&lt;none&gt; 在这张表中表示未限定标签、选中本命名空间全部 Pod。这里只列名称和选择条件，方向及放行目标要另读策略内容，并结合 Pod 标签核对。

</details>

### 调用一次加购物车接口

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' -X POST https://shop.atlas.example/api/cart/items -H 'Content-Type: application/json' -d '{"sku":"A-1001","qty":1}'
```

<details>
<summary>看修复后输出与读法</summary>

```text
200 0.087
```

看状态码和耗时。耗时接近某个固定值时，往往是请求在某一步等满了超时，可以和应用里配置的超时对一对。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

### 查看 cart 最近的错误日志

```bash
kubectl logs -n shop deploy/cart --since=5m | tail -n 2
```

<details>
<summary>看修复后输出与读法</summary>

```text
level=info msg="redis connected" addr=redis.shop.svc.cluster.local:6379 pool=16
level=info msg="add item" sku=A-1001 latency_ms=4
```

沿 err 里的动作、目标地址、协议和端口，辨认记录涉及名字解析、TCP 建连还是后续操作。msg 是应用给日志起的名称，不能代替内层错误。末尾两行也不足以概括整个服务的失败情况。

</details>

### 查看 cart 的放行策略内容

```bash
kubectl describe networkpolicy allow-cart-to-redis -n shop
```

<details>
<summary>看修复后输出与读法</summary>

```text
Name:         allow-cart-to-redis
Namespace:    shop
Created on:   2026-12-15 10:02:41 +0800 CST
Labels:       <none>
Annotations:  <none>
Spec:
  PodSelector:     app=cart
  Not affecting ingress traffic
  Allowing egress traffic:
    To Port: 6379/TCP
    To:
      PodSelector: app=redis
  Policy Types: Egress
```

先读顶层 PodSelector 和 Policy Types，再读放行方向下的协议、端口及目标选择条件。对出口已隔离的 Pod，允许范围取所有选中它的出口策略规则的并集。这次只 describe 一条策略，判断完整出口范围还需读取其他策略。

</details>

### 从 cart 直接连接 redis Pod 的 6379

```bash
kubectl exec -n shop deploy/cart -- nc -zv -w 2 198.51.100.84 6379
```

<details>
<summary>看修复后输出与读法</summary>

```text
198.51.100.84 (198.51.100.84:6379) open
```

这次 nc 只测试从 cart 到指定 Pod IP 和端口的 TCP 建连。若显示 open，说明此次连接能够建立，不能据此确认某条策略生效或 Redis 命令可用。名字解析和 Service 地址都需要另外验证。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

名字能解析，就说明后端端口能连上吗？

插件实施出口默认拒绝，目标服务健康，入口也放行。DNS 直达 CoreDNS，放行包含 UDP 和 TCP 53。不含节点本机缓存，按先解析、再连后端的顺序观察。

| 组别 | DNS 出口 | 后端 TCP 出口 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 放行 | 放行 | 能解析，后端 TCP 能建立 | 两个目标各有放行规则，名字和连接两个阶段都能通过。TCP 能建立，仍替代不了应用命令或用户请求的验证。 | 分别核对解析应答、后端连接记录和业务响应，确认都来自同一个源 Pod。 |
| B | 放行 | 未放行 | 能解析，后端连接超时 | DNS 放行不包括后端端口，解析成功后照样可能在 TCP 阶段被丢弃。连接阶段的失败不能算到解析器头上。 | 核对日志里解析完成的时刻、目标地址和端口，以及这个 Pod 出口规则的并集。 |
| C | 未放行 | 放行 | 解析超时，直连能通 | 放行后端端口不等于放行 DNS。用名字访问时会先卡在解析阶段，直接用地址的观测能单独说明后端通路。 | 比较同一源 Pod 的解析记录和直连记录，再核对放行 DNS 目标的选择条件。 |
| D | 未放行 | 未放行 | 解析先超时，后端也没放行 | 前面的解析失败会遮住后面的 TCP 尝试。就算放开 DNS，后端出口规则还要另外核对，不能把一次修复当成全程恢复。 | 分别读出 DNS 和后端端口的策略选择结果，再按阶段验证两段路径。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一个支持 NetworkPolicy 的一次性测试集群（例如装了 Calico 或 Cilium 的 kind），集群 DNS 的 Pod 带 k8s-app=kube-dns 标签。两条策略都只在本次新建的命名空间里生效，不影响其他命名空间。动手前用 kubectl config current-context 确认当前指向本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
kubectl -n kube-system get pods -l k8s-app=kube-dns -o name
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NS=atlas-netpol-$RUN && kubectl create namespace "$NS" && kubectl label namespace "$NS" atlas.example/lab-run="$RUN"
kubectl -n "$NS" run client --image=busybox:1.36.1 --restart=Never -- sleep 3600 && kubectl -n "$NS" wait --for=condition=Ready pod/client --timeout=60s
kubectl -n "$NS" exec client -- nslookup -timeout=2 kubernetes.default.svc.cluster.local
printf '%s' '{"apiVersion":"networking.k8s.io/v1","kind":"NetworkPolicy","metadata":{"name":"default-deny-egress"},"spec":{"podSelector":{},"policyTypes":["Egress"]}}' | kubectl apply -n "$NS" -f - && sleep 5 && kubectl -n "$NS" exec client -- nslookup -timeout=2 kubernetes.default.svc.cluster.local
printf '%s' '{"apiVersion":"networking.k8s.io/v1","kind":"NetworkPolicy","metadata":{"name":"allow-dns-egress"},"spec":{"podSelector":{},"policyTypes":["Egress"],"egress":[{"to":[{"namespaceSelector":{"matchLabels":{"kubernetes.io/metadata.name":"kube-system"}},"podSelector":{"matchLabels":{"k8s-app":"kube-dns"}}}],"ports":[{"protocol":"UDP","port":53},{"protocol":"TCP","port":53}]}]}}' | kubectl apply -n "$NS" -f - && sleep 5 && kubectl -n "$NS" exec client -- nslookup -timeout=2 kubernetes.default.svc.cluster.local
```

预期与验证：第 2 条至少列出一个 DNS Pod。第一次解析成功，加上默认拒绝后解析超时，再加上 DNS 放行后恢复。第二次解析如果仍然成功，说明当前网络插件没有实施 NetworkPolicy，这个结果同样值得记下来。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。两条 NetworkPolicy 随命名空间一并删除。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的服务、地址、日志与命令输出为教学推演，不是实测样本。本案按网络插件实施 NetworkPolicy、Pod 查询直达 CoreDNS、展示的两条策略构成 cart 的完整出口限制来推演，DNS 服务可用属于场景前提。default-deny-egress 的无放行规则配置是演练给定条件，并非策略列表的名称就能证明。实际排查需读完整规则，核对源 Pod、DNS 目标和插件实施情况。被拒绝的流量表现为超时还是拒绝，取决于网络插件的实现，本案按常见的丢包行为推演。NetworkPolicy 的选择与叠加语义以 Kubernetes 文档为准。实验命令未经课程作者在主机或集群上执行，属于未实测步骤，预期结果按官方文档与机制推演，实际输出以读者环境为准。

内容修订：1。

- [Kubernetes 文档：Network Policies](<https://kubernetes.io/docs/concepts/services-networking/network-policies/>)
- [Kubernetes 文档：DNS for Services and Pods](<https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/>)
- [Kubernetes 文档：Well-Known Labels, Annotations and Taints（kubernetes.io/metadata.name）](<https://kubernetes.io/docs/reference/labels-annotations-taints/>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [给 client 加一条出站策略](network-policy.md)
- [查一次 DNS，先从 resolv.conf 看起](dns-path.md)
- [沿 Service 查一次连接失败](service-path.md)
- [偶尔有请求正好多等 5 秒](dns-delay.md)

</details>

上一篇：[发布等了 18 分钟，线上还是旧版本](rollout-stuck.md) · 下一篇：[wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
