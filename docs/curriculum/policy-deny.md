<a id="加购物车开始报错redis-却在线"></a>

# redis 好好的，加购物车却一直报 500

## 现场问题

10:00 安全团队在 shop 命名空间启用了出口默认拒绝，并为 cart 访问 redis 单独加了一条放行策略。10:05 起加购物车接口大量返回 500，cart 日志反复报 redis 连接失败。redis 的监控显示连接数在降，延迟正常。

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

msg 是应用自己起的名字，真正的原因在 err 里：看它在做什么动作、连的是哪个地址和端口、用什么协议。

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

NAME 是策略名，POD-SELECTOR 是选中哪些源 Pod，&lt;none&gt; 表示本命名空间全部 Pod。方向和放行目标要另读策略内容。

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

先看顶层 PodSelector 和 Policy Types，再看放行的协议、端口和目标。一个 Pod 被几条出口策略选中，能去的地方是这几条规则的并集。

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

按命令顺序分开 cart 和 toolbox 两段结果，看同一个名字从两个源 Pod 查出来有没有差别。Server 是用的 DNS 服务器，Name 下的 Address 是解析结果。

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

看是不是 open。这只测了从 cart 到这个 Pod IP 和端口的 TCP 建连，没经过名字解析，也没走 Service 地址。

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

- redis 放行规则写错了（不成立）：新加的规则就是 cart 到 redis，redis 又连不上，第一个怀疑它写错了很自然。可从 cart 直连 redis Pod 的 6379 能建立连接，日志里的失败发生在名字解析阶段。
- 默认拒绝出口挡住了 DNS 查询（成立）：按演练给定的完整策略配置，default-deny-egress 选中 shop 全部 Pod 并隔离出口，allow-cart-to-redis 只允许 cart 到 redis 的 TCP 6379，没有覆盖 DNS 的 53 端口。日志里的失败正好发生在解析阶段。
- CoreDNS 出现故障（不成立）：解析超时，CoreDNS 坏了是最常见的猜测。可从 tools 查同一个名字收到了应答，只有 cart 查不到，问题更像出在 cart 这一侧的路径上。
- redis 连接数打满，拒绝新连接（不成立）：redis 连接数在降，乍看像连接被打满后被拒。可失败发生在 DNS 查询阶段，根本还没连到 redis，redis 延迟正常，连接数也没涨。

### 处置说明

- 删除默认拒绝出口策略（不采用）：默认拒绝一开就出事，删掉它看起来能马上回到原样。可 cart 还被 allow-cart-to-redis 这条 Egress 策略选中，出口照样被隔离，DNS 照样不在允许范围里，删了也恢复不了；对没被其他出口策略选中的 Pod，反倒撤掉了出口限制。
- 放行到 CoreDNS 的 53 端口（有效）：保留默认拒绝，只补上命名空间里所有 Pod 都要用的 DNS 出口。目标限定为 kube-system 里带 k8s-app=kube-dns 标签的 Pod，UDP 和 TCP 都放行，应答被截断后改走 TCP 也能覆盖。改完复查 cart 的解析、日志和加购物车接口。
- 把 redis 地址改成 Pod IP（不采用）：名字解析不了，那就绕开名字直接写 Pod IP，cart 立刻能连上 redis。可 Pod 一重建地址就变，cart 访问的其他名字照样解析失败，问题只是被推后了。
- 重启 CoreDNS（不采用）：解析出问题，重启 CoreDNS 是老习惯。可重启改不了 cart 的出口规则，DNS 查询还是出不去，还可能短暂影响别的查询。

### 证据解释

**查看 cart 最近的错误日志**：msg 是应用自己起的名字，真正的原因在 err 里：看它在做什么动作、连的是哪个地址和端口、用什么协议。

**列出 shop 命名空间的网络策略**：NAME 是策略名，POD-SELECTOR 是选中哪些源 Pod，&lt;none&gt; 表示本命名空间全部 Pod。方向和放行目标要另读策略内容。

**查看 cart 的放行策略内容**：先看顶层 PodSelector 和 Policy Types，再看放行的协议、端口和目标。一个 Pod 被几条出口策略选中，能去的地方是这几条规则的并集。

**分别从 cart 和其他命名空间解析 redis**：按命令顺序分开 cart 和 toolbox 两段结果，看同一个名字从两个源 Pod 查出来有没有差别。Server 是用的 DNS 服务器，Name 下的 Address 是解析结果。

**从 cart 直接连接 redis Pod 的 6379**：看是不是 open。这只测了从 cart 到这个 Pod IP 和端口的 TCP 建连，没经过名字解析，也没走 Service 地址。

**调用一次加购物车接口**：看状态码和耗时。耗时接近某个固定值时，往往是请求在某一步等满了超时，可以和应用里配置的超时对一对。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：演练给定的策略配置把 shop 里所有 Pod 的出口都隔离了，只为 cart 放行到 redis 的 TCP 6379。cart 按 Service 名访问 redis，要先查 DNS，可 53 端口不在任何一条允许规则里。网络插件把这些查询丢掉，解析超时，应用把它记成了 redis 连接失败，加购物车跟着报 500。

**机制**：NetworkPolicy 按 Pod 来选。一个 Pod 只要被任意一条 Egress 类型的策略选中，出口就被隔离，能去的地方只剩所有选中它的出口策略规则的并集。只声明 Egress、不带放行规则的策略，一个目标也不给；反过来，删掉其中一条，也不一定解除隔离，只要还有别的策略选中它。规则由支持 NetworkPolicy 的网络插件执行，被拒的流量可能表现为丢包超时，本案采用的就是这种行为。

套到 cart 身上：default-deny-egress 选中 shop 全部 Pod、不带放行规则，allow-cart-to-redis 只覆盖 app=redis 的 TCP 6379。两条合起来，cart 能去的只有 redis 的 6379，DNS 不在里面。cart 访问 redis 用的是 Service 名，第一步要解析 redis.shop.svc.cluster.local。查询走 UDP 发往 203.0.113.10:53，被丢掉，只能等到超时。这时还没走到和 redis 的 TCP 建连。cart 日志里写着 redis connect，那只是应用给这个操作起的名字，真正失败的是 lookup。加购物车返回 500，总耗时 10.021 秒。

几条对照把方向钉住了。cart 直连 redis Pod IP 的 6379 能建连，说明 cart 到 redis 的这段路是通的；从 tools 查同一个名字有应答，说明 CoreDNS 能正常回答。毛病只在 cart 去 DNS 的这一段。也正因为 cart 还被 allow-cart-to-redis 选中，删掉默认拒绝也救不回来。

处置补了一条 allow-dns-egress：选中全部 Pod，目标是 kube-system 里带 k8s-app=kube-dns 标签的 Pod，放行 UDP 和 TCP 53。之后两处解析都收到应答，redis 直连前后一致，cart 日志记下连接池建立和一次 4 毫秒的加购物车，接口 87 毫秒返回 200。

**预防**：启用出口默认拒绝时，把 DNS 放行当作同一个变更的一部分。在预发环境用解析、直连、业务请求三类检查验证策略。给解析超时和 NetworkPolicy 丢包建好可观测指标。

**边界与反例**：用了 NodeLocal DNSCache 时，Pod 实际的 DNS 目标可能是节点本地地址，按 CoreDNS Pod 选择的放行规则未必匹配得上，要照网络插件文档去对。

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

按命令顺序分开 cart 和 toolbox 两段结果，看同一个名字从两个源 Pod 查出来有没有差别。Server 是用的 DNS 服务器，Name 下的 Address 是解析结果。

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

NAME 是策略名，POD-SELECTOR 是选中哪些源 Pod，&lt;none&gt; 表示本命名空间全部 Pod。方向和放行目标要另读策略内容。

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

msg 是应用自己起的名字，真正的原因在 err 里：看它在做什么动作、连的是哪个地址和端口、用什么协议。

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

先看顶层 PodSelector 和 Policy Types，再看放行的协议、端口和目标。一个 Pod 被几条出口策略选中，能去的地方是这几条规则的并集。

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

看是不是 open。这只测了从 cart 到这个 Pod IP 和端口的 TCP 建连，没经过名字解析，也没走 Service 地址。

</details>

</details>

<details>
<summary>补充说明</summary>

本案结论依赖完整的策略和实际的 DNS 路径，光凭策略名字或一次对照查询定不下来；现场要读全所有选中 cart 的出口策略和 Pod 标签，查清实际的 DNS 目标和协议。tools 成功了一次，某个 CoreDNS 副本或路径仍可能有局部故障，要接着比源 Pod 的节点、解析配置、查询目标和网络规则，再查 CoreDNS 的就绪、日志和对应的查询。直连 6379 得到 open，只证明这一次 TCP 连接建起来了，看不出是哪条规则在起作用，也没验证 Redis 命令。10.021 秒是不是等满了应用的某项超时，要读对应的配置和请求日志。修复后的策略列表看不出规则内容和执行情况，要结合策略回读和查询结果。直连 Pod 地址也超时，或策略的 podSelector 和 redis 标签对不上时，才回头查 redis 放行规则；直连也失败时，要分清是源侧策略、路由、目的侧入口还是 Redis 监听的问题。连接已建立而命令超时，或 redis 报 max number of clients reached 时，才是连接数问题。默认拒绝要真属误操作，回退得安全负责人同意，并看清全部选中策略合起来的效果。直写 Pod IP 只适合排查时临时验证直连路径，验证完改回 Service 名字。真怀疑解析服务本身，先看目标副本、就绪状态、日志和查询路径，再决定怎么恢复。多个命名空间都解析失败时，DNS 服务、共同路径和策略都要查。插件没有实施 NetworkPolicy 时，规则对象存在不代表有流量限制，拿它解释不了本案的阻断。修复后的几项都是单次观测，恢复情况要看实际用户请求和后续采样。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

名字能解析，就说明后端端口能连上吗？

插件实施出口默认拒绝，目标服务健康，入口也放行。DNS 直达 CoreDNS，放行包含 UDP 和 TCP 53。不含节点本机缓存，按先解析、再连后端的顺序观察。

| 组别 | DNS 出口 | 后端 TCP 出口 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 放行 | 放行 | 能解析，后端 TCP 能建立 | 两个目标各有放行规则，名字和连接两个阶段都能通过。TCP 能建立了，应用命令和用户请求还要另外验证。 | 分别核对解析应答、后端连接记录和业务响应，确认都来自同一个源 Pod。 |
| B | 放行 | 未放行 | 能解析，后端连接超时 | DNS 放行不包括后端端口，解析成功后照样可能在 TCP 阶段被丢弃。别把连接阶段的失败算到解析器头上。 | 核对日志里解析完成的时刻、目标地址和端口，以及这个 Pod 出口规则的并集。 |
| C | 未放行 | 放行 | 解析超时，直连能通 | 放行后端端口不等于放行 DNS。用名字访问时会先卡在解析阶段，直接用地址的观测能单独说明后端通路。 | 比较同一源 Pod 的解析记录和直连记录，再核对放行 DNS 目标的选择条件。 |
| D | 未放行 | 未放行 | 解析先超时，后端也没放行 | 前面的解析失败会遮住后面的 TCP 尝试。就算放开 DNS，后端出口规则还要另外核对，别把一次修复当成全程恢复。 | 分别读出 DNS 和后端端口的策略选择结果，再按阶段验证两段路径。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一个支持 NetworkPolicy 的一次性测试集群（例如装了 Calico 或 Cilium 的 kind），集群 DNS 的 Pod 带 k8s-app=kube-dns 标签。两条策略都只在本次新建的命名空间里生效，不影响其他命名空间。动手前先跑 kubectl config current-context，看清楚指向的是本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。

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

- [加了一条出站策略，DNS 还查得动吗](network-policy.md)
- [外部域名偶尔慢，集群内名字却很快](dns-path.md)
- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [偶尔有请求正好多等 5 秒](dns-delay.md)

</details>

上一篇：[发布等了 18 分钟，线上还是旧版本](rollout-stuck.md) · 下一篇：[wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
