<a id="偶发请求正好慢-5-秒"></a>

# 偶尔有请求正好多等 5 秒

## 现场问题

11:00 起，cart 调用 inventory 的 p99 延迟反复出现 5.0x 秒的尖峰，p50 一直在 5 ms 以内。集群内名称和外部名称都出现过慢请求，没有固定的 Pod，也没有固定的时刻。

影响：约 1% 的下单请求要多等 5 秒，部分前端请求超时后重试，后端压力跟着被放大。

<details>
<summary>看案情提要</summary>

11:00 起，cart 调用 inventory 的 p99 反复出现 5 秒多的尖峰，p50 一直在 5 ms 以内。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/dns-delay) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

<a id="记录-cart-的-200-次解析比较最慢的-4-次"></a>

### 记录 200 次解析耗时，看最慢 4 次

```bash
kubectl exec -n shop deploy/cart -- sh -c 'for i in $(seq 200); do t=$(date +%T); curl -s -o /dev/null -w "$t %{time_namelookup}\n" http://inventory.shop.svc.cluster.local./ping; done | sort -nk2 | tail -4'
```

<details>
<summary>看检查线索</summary>

第一列是请求开始的时刻，精确到秒，第二列是 time\_namelookup，单位为秒，排序后只保留最慢的 4 次。名称末尾的点表示绝对名称，可避免搜索域展开，读数若接近某个固定等待间隔，也只能提示去查重试。关联报文和节点计数时先校准时钟，同一秒内可能有多次查询，还需靠端口、DNS ID 和名称进一步核对。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
11:38:01 0.004211
11:38:02 0.004978
11:37:56 5.004512
11:38:02 5.006103
```

</details>

<a id="查看-coredns-的服务端延迟与错误应答"></a>

### 看 CoreDNS 服务端延迟和错误应答

```bash
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(coredns_dns_request_duration_seconds_bucket[10m])))'
promtool query instant http://prometheus.ops.example:9090 'sum(rate(coredns_dns_responses_total{rcode="SERVFAIL"}[10m]))'
```

<details>
<summary>看检查线索</summary>

第一段是 CoreDNS 请求处理耗时的 p99，单位为秒，第二段是每秒 SERVFAIL 响应数，两条查询都用 10 分钟窗口。与客户端耗时比较前，确认采样窗口和实例范围一致。汇总值不包含未到达 CoreDNS 的请求，也可能掩盖个别副本或单次请求的长尾。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
{} => 0.0021 @[1797306000]
{} => 0 @[1797306000]
```

</details>

<a id="查看-pod-的解析配置与基础镜像"></a>

### 看 Pod 的解析配置和基础镜像

```bash
kubectl exec -n shop deploy/cart -- sh -c 'cat /etc/resolv.conf; grep PRETTY_NAME /etc/os-release'
```

<details>
<summary>看检查线索</summary>

nameserver 是 DNS 目标，search 和 ndots 共同影响不带尾点的名称怎样展开。PRETTY\_NAME 只说明发行版，实际用的解析器、C 库和重试参数仍需另查。若等待接近解析器的超时设置，再用报文核对是否真的发生重试，不能只凭约 5 秒的耗时定位故障。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
search shop.svc.cluster.local svc.cluster.local cluster.local
nameserver 203.0.113.10
options ndots:5
PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"
```

</details>

<a id="在-cart-所在节点比较-60-秒内的-conntrack-插入失败计数"></a>

### 比较节点 60 秒内的 conntrack 插入失败

```bash
date +%T; conntrack -S | grep -o 'insert_failed=[0-9]*' | paste -sd' '; sleep 60; date +%T; conntrack -S | grep -o 'insert_failed=[0-9]*' | paste -sd' '
```

<details>
<summary>看检查线索</summary>

每组 insert\_failed 都是节点上各 CPU 的累计计数，在相同 CPU 顺序下逐项相减，再相加得到这 60 秒内的增量。先检查两次时间是否覆盖慢查询，重启或计数重置时不能直接相减。增量没有 Pod、DNS ID 或方向信息，只能作为同期线索，确认某条查询的去向还需两端报文。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
11:37:30
insert_failed=412 insert_failed=397 insert_failed=455 insert_failed=388
11:38:30
insert_failed=419 insert_failed=405 insert_failed=461 insert_failed=396
```

</details>

<a id="在节点上抓取-cart-的-dns-报文"></a>

### 在节点上抓 cart 的 DNS 报文

```bash
tcpdump -ni any -c 6 'udp port 53 and host 198.51.100.45'
```

<details>
<summary>看检查线索</summary>

每行依次是时间、接口、方向、源和目的、DNS ID 和查询类型。先找同一源端口发出的 A 和 AAAA 查询，看两个 DNS ID 各自有没有对应的应答，再看隔多久同一对查询又出现。这里只抓了 6 个包，又只在一侧，没看到的应答可能还在后面，单侧记录也定位不了缺失发生在哪一段。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
11:38:02.114201 lxc3f2a In  IP 198.51.100.45.41873 > 203.0.113.10.53: 7713+ A? inventory.shop.svc.cluster.local. (50)
11:38:02.114236 lxc3f2a In  IP 198.51.100.45.41873 > 203.0.113.10.53: 1290+ AAAA? inventory.shop.svc.cluster.local. (50)
11:38:02.115089 lxc3f2a Out IP 203.0.113.10.53 > 198.51.100.45.41873: 7713*- 1/0/0 A 203.0.113.61 (98)
11:38:07.119402 lxc3f2a In  IP 198.51.100.45.41873 > 203.0.113.10.53: 7713+ A? inventory.shop.svc.cluster.local. (50)
11:38:07.119455 lxc3f2a In  IP 198.51.100.45.41873 > 203.0.113.10.53: 1290+ AAAA? inventory.shop.svc.cluster.local. (50)
11:38:07.120311 lxc3f2a Out IP 203.0.113.10.53 > 198.51.100.45.41873: 7713*- 1/0/0 A 203.0.113.61 (98)
```

</details>

<a id="查看节点内核版本"></a>

### 看节点内核版本

```bash
uname -r
```

<details>
<summary>看检查线索</summary>

把版本号和上游合入相关修复的版本比一比。发行版常把补丁回移到旧版本号里，版本号低不等于没有修复，要对照构建记录。前后两组样本对照时，也要确认内核有没有换过。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
4.4.65-k8s
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. CoreDNS 负载过高，处理变慢
2. ndots:5 放大了搜索域查询
3. 节点 conntrack 插入出现竞态
4. 上游 DNS 对集群限速

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. CoreDNS 扩到 6 个副本

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl -n kube-system scale deployment coredns --replicas=6
```

</details>

2. 给 cart 加 single-request-reopen

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl -n shop patch deployment cart --type=merge -p '{"spec":{"template":{"spec":{"dnsConfig":{"options":[{"name":"single-request-reopen"}]}}}}}'
```

</details>

3. kube-proxy SNAT 启用 --random-fully

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
# 演练模拟：修改 kube-proxy 配置，为 SNAT 启用 --random-fully
```

</details>

4. 部署 NodeLocal DNSCache

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
# 按 Kubernetes 文档部署 NodeLocal DNSCache（演练模拟）
kubectl apply -f nodelocaldns.yaml
kubectl -n kube-system rollout status daemonset node-local-dns
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- CoreDNS 负载过高，处理变慢（不成立）：10 分钟窗口里，服务侧 p99 约 2 ms，SERVFAIL 速率为 0。整体过载的可能因此变小，单个请求的长尾还没核实。

同一条查询在 CoreDNS 内部停留很久，或者同期出现明显的排队和限流，再回来看这一条。
- ndots:5 放大了搜索域查询（不成立）：慢样本里有绝对名称。域名末尾的点让查询跳过了搜索域，5 秒的台阶还在。

如果只有短名称慢，就比较展开前后的查询次数和解析耗时。
- 节点 conntrack 插入出现竞态（成立）：慢请求那段时间里，同一源端口发出的并发查询约 5 秒后重试，节点的插入失败计数也在增长。可以把它列为优先假设，但还要按时钟、查询 ID、域名和类型把客户端和服务端两侧的记录对上，才能缩小缺口所在的范围。
- 上游 DNS 对集群限速（不成立）：集群内名称也出现了慢样本。这个服务名在本案配置里由 CoreDNS 直接应答，不需要访问外部上游。

只有外部名称变慢，同时上游出现限流响应或超时增多时，才考虑这一条。

### 处置说明

- CoreDNS 扩到 6 个副本（不采用）：目前没有 CoreDNS 整体容量不够的证据。扩容还会改变端点集合，给对照多加一个变量。

看到持续排队和 CPU 饱和时，再评估扩容。
- 给 cart 加 single-request-reopen（不采用）：只改 cart，覆盖不了整台节点的解析路径。用 musl 的应用也不能靠这个 glibc 选项。

已经核对过解析器和影响范围，只需要给个别 glibc 工作负载做临时缓解时，可以用它。
- kube-proxy SNAT 启用 --random-fully（不采用）：补丁作者明确说过，--random-fully 修的是另一种 SNAT 端口分配竞态，对这个问题无效。改 kube-proxy 还会影响整个节点的出站流量。

出站连接超时和 SNAT 端口冲突有关，而不是 DNS 的 DNAT 时，才轮到它。
- 部署 NodeLocal DNSCache（有效）：本案是 kube-proxy 的 iptables 模式。先让试点节点的流量走本机缓存，绕开 Pod 到 DNS Service 的 DNAT 和连接跟踪，再对比节点计数增量、成对查询的响应和解析尾延迟。缓存同时会改变命中率和上游负载，缓解见效之后，原因仍要继续核实。

### 证据解释

**记录 200 次解析耗时，看最慢 4 次**：第一列是请求开始的时刻，精确到秒，第二列是 time\_namelookup，单位为秒，排序后只保留最慢的 4 次。名称末尾的点表示绝对名称，可避免搜索域展开，读数若接近某个固定等待间隔，也只能提示去查重试。关联报文和节点计数时先校准时钟，同一秒内可能有多次查询，还需靠端口、DNS ID 和名称进一步核对。

**看 CoreDNS 服务端延迟和错误应答**：第一段是 CoreDNS 请求处理耗时的 p99，单位为秒，第二段是每秒 SERVFAIL 响应数，两条查询都用 10 分钟窗口。与客户端耗时比较前，确认采样窗口和实例范围一致。汇总值不包含未到达 CoreDNS 的请求，也可能掩盖个别副本或单次请求的长尾。

**看 Pod 的解析配置和基础镜像**：nameserver 是 DNS 目标，search 和 ndots 共同影响不带尾点的名称怎样展开。PRETTY\_NAME 只说明发行版，实际用的解析器、C 库和重试参数仍需另查。若等待接近解析器的超时设置，再用报文核对是否真的发生重试，不能只凭约 5 秒的耗时定位故障。

**比较节点 60 秒内的 conntrack 插入失败**：每组 insert\_failed 都是节点上各 CPU 的累计计数，在相同 CPU 顺序下逐项相减，再相加得到这 60 秒内的增量。先检查两次时间是否覆盖慢查询，重启或计数重置时不能直接相减。增量没有 Pod、DNS ID 或方向信息，只能作为同期线索，确认某条查询的去向还需两端报文。

**在节点上抓 cart 的 DNS 报文**：每行依次是时间、接口、方向、源和目的、DNS ID 和查询类型。先找同一源端口发出的 A 和 AAAA 查询，看两个 DNS ID 各自有没有对应的应答，再看隔多久同一对查询又出现。这里只抓了 6 个包，又只在一侧，没看到的应答可能还在后面，单侧记录也定位不了缺失发生在哪一段。

**看节点内核版本**：把版本号和上游合入相关修复的版本比一比。发行版常把补丁回移到旧版本号里，版本号低不等于没有修复，要对照构建记录。前后两组样本对照时，也要确认内核有没有换过。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：节点 DNS 路径上的 conntrack 插入竞态是优先假设。11:38:02 的慢请求、同源端口的成对重试和节点计数的增长，在时间上对得上。可是客户端一侧的 6 个包确认不了具体在哪里丢包，也没法把 29 次插入失败算到某一条查询上。试点切到本机缓存后，三项复验都有改善。本案能确认的是缓解有效，单次请求的根因还待验证。

**机制**：在历史实现里，同一五元组的两条并发 UDP 查询，可能各自建立一条尚未确认的连接跟踪条目。确认时如果发生无法合并的冲突，其中一个请求可能到不了 DNS 端点。解析器等到超时再重发，就可能出现约 5 秒的台阶。A 和 AAAA 的查询类型以及 DNS ID 都不在传输层五元组里。

回到本案的证据。200 次解析里有两次超过 5 秒，其余都在 5 ms 以内。11:38:02 那次，同一源端口间隔 35 微秒发出 A（7713）和 AAAA（1290）查询，先看到了 A 的应答，约 5 秒后这两条查询又出现了一次。第 6 个包是另一个 A 应答，采样到此为止，之后有没有收到 AAAA 并不知道。同一节点 60 秒内的 insert\_failed 增量是 7 + 8 + 6 + 8 = 29，窗口覆盖了 11:38:02 的慢样本，但这是整台节点的计数。CoreDNS 侧 10 分钟 p99 约 2 ms，SERVFAIL 为 0，这降低了服务整体过载的可能，却看不到没到达的查询。cart 用 Debian 的 glibc 解析器，默认重试等待约 5 秒。内核 4.4.65-k8s 早于上游合入相关改动的版本，发行版可能回移了补丁，还要对照构建记录。两组样本的内核版本相同，这次对照里没有版本切换。

本案用 NodeLocal DNSCache 改变 Pod 的第一跳。在 kube-proxy 的 iptables 模式下，节点缓存也监听 kube-dns 的 ClusterIP，所以 Pod 的 nameserver 可以保持不变。命中时由节点直接回答，未命中时由本机缓存去查 CoreDNS，上游可以用 TCP。因此这项处置同时改变了转发路径、请求量和传输方式。

处置后，最慢的解析样本也在 2 ms 以内，同样长度的计数窗口增量为 0，第一对查询都在 1 ms 内得到响应。AAAA 返回零条答案，这仍然是一个有效响应。

**预防**：按节点跟踪解析耗时分布和 insert\_failed 增量，和同等负载的健康节点对照。变更前先留好样本，挑少量节点试点，核对缓存就绪、错误率和尾延迟，出现异常就恢复原来的解析路径。升级内核前，核对发行版实际带了哪些补丁。

**边界与反例**：先校准两端时钟，再用源端口、DNS ID、名称和类型把同一轮查询关联起来，同时考虑地址转换。如果目标端收到了查询并及时发出响应，就继续查回程和客户端。如果查询没到目标端，还要分清是转发、丢包还是采集遗漏。内核版本号和单个节点的计数，都不能单独确认竞态。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 应用 Pod 解析器 | 首轮查询和重试分开 |
| 节点 conntrack/DNAT | 计数落在哪个时间窗 |
| kube-dns Service | 地址转换前后怎么对 |
| CoreDNS 副本 1 | 同一查询的收和发 |
| CoreDNS 副本 2 | 各副本的采样范围 |

| 区域 | 对象 |
| --- | --- |
| 应用 Pod | 应用 Pod 解析器 |
| 节点 netfilter | 节点 conntrack/DNAT、kube-dns Service |
| CoreDNS Pods | CoreDNS 副本 1、CoreDNS 副本 2 |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| 应用 Pod 解析器 | 节点 conntrack/DNAT | 请求转发 | 同源端口并发查询 A 与 AAAA |
| kube-dns Service | 节点 conntrack/DNAT | 控制信息 | Service 规则：VIP → 两个端点 |
| 节点 conntrack/DNAT | CoreDNS 副本 1 | 请求转发 | 可能转发到副本 1 |
| 节点 conntrack/DNAT | CoreDNS 副本 2 | 请求转发 | 可能转发到副本 2 |
| CoreDNS 副本 1 | 应用 Pod 解析器 | 返回 | 可能的 A 应答路径 |
| CoreDNS 副本 2 | 应用 Pod 解析器 | 返回 | 可能的 AAAA 应答路径 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：记录 200 次解析耗时，看最慢 4 次、看 CoreDNS 服务端延迟和错误应答、比较节点 60 秒内的 conntrack 插入失败、在节点上抓 cart 的 DNS 报文。处置生效后重新检查：比较节点 60 秒内的 conntrack 插入失败、在节点上抓 cart 的 DNS 报文、记录 200 次解析耗时，看最慢 4 次。

<a id="在-cart-所在节点比较-60-秒内的-conntrack-插入失败计数-1"></a>

### 比较节点 60 秒内的 conntrack 插入失败

```bash
date +%T; conntrack -S | grep -o 'insert_failed=[0-9]*' | paste -sd' '; sleep 60; date +%T; conntrack -S | grep -o 'insert_failed=[0-9]*' | paste -sd' '
```

<details>
<summary>看修复后输出与读法</summary>

```text
12:21:00
insert_failed=1806 insert_failed=1752 insert_failed=1810 insert_failed=1744
12:22:00
insert_failed=1806 insert_failed=1752 insert_failed=1810 insert_failed=1744
```

每组 insert\_failed 都是节点上各 CPU 的累计计数，在相同 CPU 顺序下逐项相减，再相加得到这 60 秒内的增量。先检查两次时间是否覆盖慢查询，重启或计数重置时不能直接相减。增量没有 Pod、DNS ID 或方向信息，只能作为同期线索，确认某条查询的去向还需两端报文。

</details>

<a id="在节点上抓取-cart-的-dns-报文-1"></a>

### 在节点上抓 cart 的 DNS 报文

```bash
tcpdump -ni any -c 6 'udp port 53 and host 198.51.100.45'
```

<details>
<summary>看修复后输出与读法</summary>

```text
12:21:15.402117 lxc3f2a In  IP 198.51.100.45.52206 > 203.0.113.10.53: 4410+ A? inventory.shop.svc.cluster.local. (50)
12:21:15.402150 lxc3f2a In  IP 198.51.100.45.52206 > 203.0.113.10.53: 9925+ AAAA? inventory.shop.svc.cluster.local. (50)
12:21:15.402611 lxc3f2a Out IP 203.0.113.10.53 > 198.51.100.45.52206: 4410*- 1/0/0 A 203.0.113.61 (98)
12:21:15.402689 lxc3f2a Out IP 203.0.113.10.53 > 198.51.100.45.52206: 9925*- 0/1/0 (143)
12:21:15.731804 lxc3f2a In  IP 198.51.100.45.39114 > 203.0.113.10.53: 2203+ A? inventory.shop.svc.cluster.local. (50)
12:21:15.731822 lxc3f2a In  IP 198.51.100.45.39114 > 203.0.113.10.53: 5172+ AAAA? inventory.shop.svc.cluster.local. (50)
```

每行依次是时间、接口、方向、源和目的、DNS ID 和查询类型。先找同一源端口发出的 A 和 AAAA 查询，看两个 DNS ID 各自有没有对应的应答，再看隔多久同一对查询又出现。这里只抓了 6 个包，又只在一侧，没看到的应答可能还在后面，单侧记录也定位不了缺失发生在哪一段。

</details>

<a id="记录-cart-的-200-次解析比较最慢的-4-次-1"></a>

### 记录 200 次解析耗时，看最慢 4 次

```bash
kubectl exec -n shop deploy/cart -- sh -c 'for i in $(seq 200); do t=$(date +%T); curl -s -o /dev/null -w "$t %{time_namelookup}\n" http://inventory.shop.svc.cluster.local./ping; done | sort -nk2 | tail -4'
```

<details>
<summary>看修复后输出与读法</summary>

```text
12:21:15 0.001102
12:21:15 0.001215
12:21:15 0.001387
12:21:15 0.001954
```

第一列是请求开始的时刻，精确到秒，第二列是 time\_namelookup，单位为秒，排序后只保留最慢的 4 次。名称末尾的点表示绝对名称，可避免搜索域展开，读数若接近某个固定等待间隔，也只能提示去查重试。关联报文和节点计数时先校准时钟，同一秒内可能有多次查询，还需靠端口、DNS ID 和名称进一步核对。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

<a id="查看-coredns-的服务端延迟与错误应答-1"></a>

### 看 CoreDNS 服务端延迟和错误应答

```bash
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(coredns_dns_request_duration_seconds_bucket[10m])))'
promtool query instant http://prometheus.ops.example:9090 'sum(rate(coredns_dns_responses_total{rcode="SERVFAIL"}[10m]))'
```

<details>
<summary>看修复后输出与读法</summary>

```text
{} => 0.0019 @[1797308700]
{} => 0 @[1797308700]
```

第一段是 CoreDNS 请求处理耗时的 p99，单位为秒，第二段是每秒 SERVFAIL 响应数，两条查询都用 10 分钟窗口。与客户端耗时比较前，确认采样窗口和实例范围一致。汇总值不包含未到达 CoreDNS 的请求，也可能掩盖个别副本或单次请求的长尾。

</details>

<a id="查看-pod-的解析配置与基础镜像-1"></a>

### 看 Pod 的解析配置和基础镜像

```bash
kubectl exec -n shop deploy/cart -- sh -c 'cat /etc/resolv.conf; grep PRETTY_NAME /etc/os-release'
```

<details>
<summary>看修复后输出与读法</summary>

```text
search shop.svc.cluster.local svc.cluster.local cluster.local
nameserver 203.0.113.10
options ndots:5
PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"
```

nameserver 是 DNS 目标，search 和 ndots 共同影响不带尾点的名称怎样展开。PRETTY\_NAME 只说明发行版，实际用的解析器、C 库和重试参数仍需另查。若等待接近解析器的超时设置，再用报文核对是否真的发生重试，不能只凭约 5 秒的耗时定位故障。

</details>

<a id="查看节点内核版本-1"></a>

### 看节点内核版本

```bash
uname -r
```

<details>
<summary>看修复后输出与读法</summary>

```text
4.4.65-k8s
```

把版本号和上游合入相关修复的版本比一比。发行版常把补丁回移到旧版本号里，版本号低不等于没有修复，要对照构建记录。前后两组样本对照时，也要确认内核有没有换过。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

解析等待是因为查询没到，还是服务端没答？

glibc 查询绝对名称，忽略传输耗时，回程正常，缓存未命中，等待预算不变。另假设两端采集完整、时钟已校准，四格不是本案已有抓包的新发现。

| 组别 | 首轮前向路径 | 目标端处理耗时 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 送达目标端 | 低于等待预算 | 首轮查询及时拿到应答 | 查询到了，处理和回程都在预算内，这一轮不会因为缺应答而重试。节点计数就算有增量，也不能算到这条查询头上。 | 按端口、DNS ID、名称和类型关联两端的收发时间，并考虑地址转换。 |
| B | 送达目标端 | 超过等待预算 | 目标端收到，响应晚于等待 | 送到不等于解析及时。完整记录如果显示处理时间跨过了等待预算，就能解释客户端的等待，不应判成前向丢包。 | 比较同一查询在服务端的接收和发送时刻，再对上客户端的重试。 |
| C | 途中丢弃 | 低于等待预算 | 首轮没送到，处理耗时看不见 | 这一轮在服务端处理之前就被丢了，服务端处理得再快也体现不出来。两端的缺口仍不足以单独确认 conntrack 竞态。 | 核对同一查询两端的完整记录和采集丢包计数，再查中间的转发位置。 |
| D | 途中丢弃 | 超过等待预算 | 首轮没送到，服务端慢也被遮住 | 首轮没送到时，从这一轮看不出服务端慢不慢。重试到达后的处理时间要另外关联，不能把两轮报文混成一条。 | 分别标出首轮和重试，核对每一轮两端的时刻。节点累计计数只当同期线索。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

一个可丢弃的 Kubernetes 集群，能以 root 身份登录运行客户端 Pod 的节点，节点上装好了 conntrack 和 tcpdump。节点上的两条命令都是只读的。客户端只在本次新建的命名空间里循环解析 200 次，不给共享 DNS 加压。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 变量才能保留。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NS=atlas-dns-$RUN && kubectl create namespace "$NS" && kubectl label namespace "$NS" atlas.example/lab-run="$RUN"
kubectl run dnsclient -n "$NS" --image=debian:12-slim --command -- sleep 3600 && kubectl wait -n "$NS" --for=condition=Ready pod/dnsclient --timeout=120s
kubectl get pod dnsclient -n "$NS" -o jsonpath='{.status.podIP} {.spec.nodeName}{"\n"}'
# 在 dnsclient 所在节点执行，记录循环前的计数（各 CPU 一行）
conntrack -S | grep -o 'insert_failed=[0-9]*' | paste -sd' '
# 在同一节点另开终端，只抓 dnsclient 的 DNS 包，最多 400 个；POD_IP 取上一步输出
tcpdump -ni any -c 400 "udp port 53 and host $POD_IP"
kubectl exec -n "$NS" dnsclient -- sh -c 'for i in $(seq 200); do s=$(date +%s%N); getent ahosts kubernetes.default.svc.cluster.local >/dev/null; e=$(date +%s%N); echo "$(date +%T) $(( (e-s)/1000000 ))"; done | sort -k2 -n | tail -5'
# 循环结束后再次记录计数
conntrack -S | grep -o 'insert_failed=[0-9]*' | paste -sd' '
```

预期与验证：把客户端耗时、查询和应答的时间、同一节点计数的增量放在一起对照。这个实验不一定能观察到慢样本。insert\_failed 是节点级计数，可能来自别的流量，单侧采样也可能漏包。先用一致的时间窗口提出假设，再用服务端的独立观察去核实。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

先在节点上停止 tcpdump（Ctrl+C），再在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

公开复盘：Kubernetes #56903 记录了间歇性的 5 秒 DNS 延迟。Martynas Pumputis 的历史分析解释了并发 UDP 查询与 conntrack/NAT 之间的竞态，原文通过 Web Archive 查阅。内核版本 4.4.65-k8s 取自原报告，发行版的补丁状态需要另行核对。

本演练按同一时区构造了服务名、时间、地址、计数、单侧报文和客户端样本，并假设 cart 使用 glibc，另有受影响的 musl 工作负载。节点缓存的效果属于教学推演。演练有意保留了证据缺口，据此无法确认某个报文的去向。复现命令没有经本课程现场实测，观察结果以读者的隔离环境为准。

内容修订：1。

事实日期：2017-12-06（issue 创建）至 2019-02-22（issue 关闭）

适用环境：原报告者：Kubernetes v1.7.10、Weave CNI、Ubuntu 16.04.3、内核 4.4.65-k8s；修复进入 Linux 5.0-rc6；演练输出为教学模拟

- [kubernetes/kubernetes#56903：DNS intermittent delays of 5s](<https://github.com/kubernetes/kubernetes/issues/56903>)
- [Martynas Pumputis：Racy conntrack and DNS lookup timeouts（Web Archive 快照）](<https://web.archive.org/web/20191212062504/https://www.weave.works/blog/racy-conntrack-and-dns-lookup-timeouts>)
- [Linux 提交 4e35c1cb：netfilter: nf\_nat: skip nat clash resolution for same-origin entries](<https://github.com/torvalds/linux/commit/4e35c1cb9460240e983a01745b5f29fe3a4d8e39>)
- [Kubernetes 文档：Using NodeLocal DNSCache in Kubernetes Clusters](<https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/>)
- [Linux 手册 resolv.conf(5) 中的 timeout、ndots 和 single-request-reopen](<https://man7.org/linux/man-pages/man5/resolv.conf.5.html>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [查一次 DNS，先从 resolv.conf 看起](dns-path.md)
- [后端回包了，客户端为什么还在等？](route-nat.md)
- [沿 Service 查一次连接失败](service-path.md)
- [redis 好好的，加购物车却一直报 500](policy-deny.md)

</details>

上一篇：[清晨一批节点接连失联，新补的节点却没事](missing-rule.md) · 下一篇：[CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
