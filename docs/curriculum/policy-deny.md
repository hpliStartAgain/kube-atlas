# 加购物车开始报错，redis 却在线

上午安全加固之后，cart 服务连不上 redis，加购物车接口返回 500。redis 本身健康，放行规则也写了。要找出被拦下的到底是哪一段流量。

值班演练 · 第 15 项 · 预计 20 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/policy-deny) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 加购物车 API | 业务错误对应哪个阶段 |
| cart Pod | 解析与连接各自如何记录 |
| 出口策略 | 选中哪些来源与目的 |
| CoreDNS（kube-system） | 名称查询使用哪种传输 |
| redis（shop） | 比较地址与端口的观测 |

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

## 现场问题

10:00 安全团队在 shop 命名空间启用了出口默认拒绝，并为 cart 访问 redis 单独加了放行策略。10:05 起加购物车接口大量 500，cart 日志反复出现 redis 连接失败。redis 的监控显示连接数下降、延迟正常。

影响：加购物车成功率从 99.9% 降到 3% 左右，下单转化随之下跌。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看 cart 最近的错误日志

```bash
kubectl logs -n shop deploy/cart --since=5m | tail -n 2
```

<details>
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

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
<summary>展开故障时观察</summary>

```text
198.51.100.84 (198.51.100.84:6379) open
```

</details>

### 调用一次加购物车接口

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' -X POST https://shop.atlas.example/api/cart/items -H 'Content-Type: application/json' -d '{"sku":"A-1001","qty":1}'
```

<details>
<summary>展开故障时观察</summary>

```text
500 10.021
```

</details>

## 提出判断与处置

### 判断候选

1. redis 放行规则写错了
2. 默认拒绝出口挡住了 DNS 查询
3. CoreDNS 出现故障
4. redis 连接数打满，拒绝新连接

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 删除默认拒绝出口策略

```bash
kubectl -n shop delete networkpolicy default-deny-egress
```

2. 放行到 CoreDNS 的 53 端口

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

3. 把 redis 地址改成 Pod IP

```bash
kubectl -n shop set env deployment/cart REDIS_ADDR=198.51.100.84:6379
```

4. 重启 CoreDNS

```bash
kubectl -n kube-system rollout restart deployment/coredns
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- redis 放行规则写错了（不成立）：推翻依据：从 cart 直接连接 redis Pod 的 6379 可以建立连接，日志中的失败发生在名字解析阶段。何时再考虑：直接用 Pod 地址连接 6379 也超时，或策略的 podSelector 与 redis 的标签不一致。
- 默认拒绝出口挡住了 DNS 查询（成立）：default-deny-egress 让 shop 的所有 Pod 只能访问被明确放行的目标，而唯一的放行规则只覆盖 redis 的 6379。cart 到 CoreDNS 的 53 端口没有放行，名字解析超时，日志表现为 redis 连接失败。
- CoreDNS 出现故障（不成立）：推翻依据：从 tools 命名空间解析同一个名字正常，只有 shop 命名空间的 Pod 超时。何时再考虑：所有命名空间都解析失败，或 CoreDNS Pod 不就绪、日志中有大量错误。
- redis 连接数打满，拒绝新连接（不成立）：推翻依据：失败发生在 DNS 查询阶段，还没有连到 redis；redis 的延迟正常、连接数反而下降。何时再考虑：连接已建立但命令超时，或 redis 报告 max number of clients reached。

### 处置说明

- 删除默认拒绝出口策略（不采用）：业务会立刻恢复，但撤掉了安全团队要求的出口控制，shop 的 Pod 重新可以访问任意目标。何时适用：默认拒绝是误操作，并且安全负责人同意先回退、补齐规则后再启用。
- 放行到 CoreDNS 的 53 端口（有效）：保留默认拒绝，只补上命名空间内所有 Pod 都需要的 DNS 出口：目标限定为 kube-system 中带 k8s-app=kube-dns 标签的 Pod，同时放行 UDP 与 TCP，覆盖应答被截断后改用 TCP 的情况。改完复查 cart 的解析、日志与加购物车接口。
- 把 redis 地址改成 Pod IP（不采用）：绕开了 DNS，但 Pod 重建后地址会变；cart 访问的其他名字仍然解析失败，问题只是被推迟。何时适用：只在排查时临时验证直连路径，验证后应改回 Service 名字。
- 重启 CoreDNS（不采用）：CoreDNS 工作正常，重启不会改变 shop 命名空间的出口策略，cart 的查询仍会被拦下；重启期间还会影响全集群的解析。何时适用：所有命名空间都解析失败，且 CoreDNS 自身报错或不就绪。

### 证据解释

**查看 cart 最近的错误日志**：失败发生在 lookup 阶段：cart 向 DNS 服务 203.0.113.10:53 发出 UDP 查询后超时，还没有走到 TCP 连接 redis 这一步。日志里写着「redis 连接失败」，真正失败的却是名字解析。修复后连接池建立，加购物车耗时 4 毫秒。

**列出 shop 命名空间的网络策略**：default-deny-egress 选中命名空间内全部 Pod，只声明 Egress 类型、不含任何规则，意味着所有出口流量默认拒绝，只有其他策略明确放行的才能通过。修复后多出一条覆盖全部 Pod 的 DNS 放行策略。

**查看 cart 的放行策略内容**：这条策略只放行 cart 到 app=redis 的 TCP 6379。NetworkPolicy 的规则是叠加放行：Pod 被某条出口策略选中后，只有所有策略的放行规则之和能出去。这里没有任何规则放行到 kube-system 的 53 端口。策略本身没有改动，修复前后一致。

**分别从 cart 和其他命名空间解析 redis**：同一个名字，从 tools 命名空间解析正常，从 cart 超时。CoreDNS 在工作，差别在发出查询的一侧：shop 命名空间的出口策略。修复后两边都能解析。

**从 cart 直接连接 redis Pod 的 6379**：绕开名字、直接用 redis Pod 的地址，6379 端口可以建立连接，说明 allow-cart-to-redis 生效、redis 正常监听。这一项在修复前后一致，用来排除「放行规则写错」和「redis 不可用」。

**调用一次加购物车接口**：修复前请求在 cart 的 10 秒 redis 超时后返回 500。修复后 87 毫秒返回 200，这是业务层复验。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：app-logs、dns、direct。处置生效后重新检查：dns、netpol、business。

### 分别从 cart 和其他命名空间解析 redis

```bash
kubectl exec -n shop deploy/cart -- nslookup -timeout=2 redis.shop.svc.cluster.local; kubectl exec -n tools deploy/toolbox -- nslookup -timeout=2 redis.shop.svc.cluster.local
```

<details>
<summary>展开修复后观察</summary>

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

</details>

### 列出 shop 命名空间的网络策略

```bash
kubectl get networkpolicy -n shop
```

<details>
<summary>展开修复后观察</summary>

```text
NAME                  POD-SELECTOR   AGE
allow-cart-to-redis   app=cart       53m
allow-dns-egress      <none>         2m
default-deny-egress   <none>         53m
```

</details>

### 调用一次加购物车接口

```bash
curl -s -o /dev/null -w '%{http_code} %{time_total}\n' -X POST https://shop.atlas.example/api/cart/items -H 'Content-Type: application/json' -d '{"sku":"A-1001","qty":1}'
```

<details>
<summary>展开修复后观察</summary>

```text
200 0.087
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看 cart 最近的错误日志

```text
level=info msg="redis connected" addr=redis.shop.svc.cluster.local:6379 pool=16
level=info msg="add item" sku=A-1001 latency_ms=4
```

### 查看 cart 的放行策略内容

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

### 从 cart 直接连接 redis Pod 的 6379

```text
198.51.100.84 (198.51.100.84:6379) open
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：安全加固在 shop 命名空间加了出口默认拒绝策略，同时只为 cart 放行了到 redis 的 TCP 6379。cart 通过 Service 名字访问 redis，需要先向 CoreDNS 发出 UDP 53 查询，这段流量没有放行规则，被默认拒绝。名字解析超时，cart 日志表现为 redis 连接失败。

**机制**：NetworkPolicy 按 Pod 选择：一个 Pod 被任何一条 Egress 类型的策略选中后，它的出口流量只允许所有相关策略放行规则的并集。只声明类型、不含规则的策略即默认拒绝。策略由支持 NetworkPolicy 的网络插件在节点数据面实施，被拒绝的包通常直接丢弃，所以客户端看到的是超时而不是拒绝。

**预防**：启用出口默认拒绝时，把 DNS 放行作为同一变更的一部分；在预发环境用解析、直连、业务请求三类检查验证策略；为解析超时和 NetworkPolicy 丢包设置可观测指标。

**边界与反例**：若直接用 Pod 地址连接 redis 也失败，问题在 redis 放行规则或 redis 本身；若所有命名空间都解析失败，问题在 CoreDNS。集群使用 NodeLocal DNSCache 时，Pod 的 DNS 目标是节点上的链路本地地址，按 Pod 选择的放行规则不一定匹配，需要改用 ipBlock 或按插件文档处理。网络插件不支持 NetworkPolicy 时，策略会被静默忽略，不会出现本案现象。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

名字解析成功就表示后端端口可达吗？

插件实施出口默认拒绝，目标服务健康且入口放行。DNS 直达 CoreDNS，放行包含 UDP 与 TCP 53。不含节点本机缓存，按解析后再连后端的顺序观察。

| 组别 | DNS 出口 | 后端 TCP 出口 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 放行 | 放行 | 可解析，后端 TCP 可建立 | 两个目标分别有放行规则，名字与连接两阶段都可通过。TCP 可建立仍不能代替应用命令或用户请求验证。 | 分别核对解析响应、后端连接记录与业务响应，确认来自同一源 Pod。 |
| B | 放行 | 未放行 | 可解析，后端连接超时 | DNS 放行不包含后端端口，解析成功后仍可在 TCP 阶段被丢弃。不能把连接阶段的失败归给解析器。 | 核对日志中解析完成时刻、目标地址端口与该 Pod 的出口规则并集。 |
| C | 未放行 | 放行 | 解析超时，直连路径可通过 | 后端端口放行不会隐含放行 DNS。使用名称时先在解析阶段等待，直接地址的观测可独立说明后端通路。 | 比较同源 Pod 的解析记录与直接地址连接记录，并核对 DNS 目标选择条件。 |
| D | 未放行 | 未放行 | 解析先超时，后端也未获放行 | 前置解析失败会遮住后续 TCP 尝试。即使放开 DNS，后端出口规则仍需核对，不能将一次修复推为全程恢复。 | 分别读取 DNS 与后端端口的策略选择结果，再用分阶段记录验证两段路径。 |

</details>

## 独立复现与预检

支持 NetworkPolicy 的一次性测试集群（例如安装了 Calico 或 Cilium 的 kind），集群 DNS 的 Pod 带 k8s-app=kube-dns 标签。两条策略都只在本次新建的命名空间内生效，不影响其他命名空间。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。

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

预期与验证：第 2 条至少列出一个 DNS Pod。第一次解析成功；加上默认拒绝后解析超时；再加上 DNS 放行后恢复。如果第二次解析仍然成功，说明当前网络插件没有实施 NetworkPolicy，这也是一个需要记住的结果。

## 清理

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。两条 NetworkPolicy 随命名空间一并删除。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本案的服务、地址、日志与命令输出为教学推演，不是实测样本。被拒绝流量表现为超时还是拒绝，取决于网络插件的实现；本案按常见的丢包行为推演。NetworkPolicy 的选择与叠加语义以 Kubernetes 文档为准。实验命令未经课程作者在主机或集群上执行，属于未实测步骤；预期结果按官方文档与机制推演，实际输出以读者环境为准。

- [Kubernetes 文档：Network Policies](<https://kubernetes.io/docs/concepts/services-networking/network-policies/>)
- [Kubernetes 文档：DNS for Services and Pods](<https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/>)
- [Kubernetes 文档：Well-Known Labels, Annotations and Taints（kubernetes.io/metadata.name）](<https://kubernetes.io/docs/reference/labels-annotations-taints/>)

## 关联课程与演练

- [network-policy](network-policy.md)
- [dns-path](dns-path.md)
- [service-path](service-path.md)
- [dns-delay](dns-delay.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
