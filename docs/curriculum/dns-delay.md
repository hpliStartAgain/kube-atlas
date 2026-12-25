<a id="偶发请求正好慢-5-秒"></a>

# 偶尔有请求正好多等 5 秒

## 现场问题

cart 调 inventory，11:00 开始 p99 反复出现 5.0x 秒的尖峰，p50 一直压在 5 ms 以内。集群内的名字和外部名字都慢过，不挑 Pod，也不挑时间点。

影响：大约 1% 的下单请求要多等 5 秒。部分前端请求超时后重试，后端压力跟着被放大。

<details>
<summary>看案情提要</summary>

11:00 起，cart 调 inventory 的 p99 隔一阵就冲到 5 秒多，p50 一直在 5 ms 以内。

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

第一列是请求开始的时刻，第二列是解析耗时，单位秒，只留了最慢的 4 次。看慢的那几次是不是都贴着同一个数。名字末尾带了点，不会按搜索域展开。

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

第一个数是 CoreDNS 处理请求的 p99，单位秒；第二个是每秒 SERVFAIL 数。两条都是 10 分钟窗口，只算到了 CoreDNS 的请求。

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

看 nameserver、search 和 ndots，再看基础镜像是哪个发行版。PRETTY\_NAME 只说明发行版，用的哪套解析器、重试等多久还得另看。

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

每组四个数是各 CPU 上 insert\_failed 的累计值。两次按相同顺序逐个相减再加起来，就是这 60 秒的增量。再看这一分钟有没有盖住慢请求的时刻。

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

每行依次是时间、接口、方向、源和目的、DNS ID 和查询类型。找同一个源端口发出的 A 和 AAAA，看两个 ID 各自有没有应答，隔多久同一对查询又出现。只抓了 6 个包，没看到的应答可能还在后面。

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

拿这个版本号去和上游合入修复的版本比。发行版常把补丁回移到旧版本号上，版本号低不一定没修。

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

- CoreDNS 负载过高，处理变慢（不成立）：解析慢，最先怀疑的往往是 CoreDNS 忙不过来。可 CoreDNS 这边 p99 才 2 ms，一个 SERVFAIL 都没有，不像过载。不过它只统计收到的请求，丢在半路的这里看不见。要是看到同一条查询在 CoreDNS 里停了很久，或者同期有明显的排队、限流，再回头看这一条。
- ndots:5 放大了搜索域查询（不成立）：ndots:5 会让短名字按搜索域挨个试一遍，确实常把解析拖慢。但慢样本里查的是带尾点的绝对名称，搜索域根本没展开，5 秒的台阶照样在。要是只有短名字慢，再比较展开前后的查询次数和解析耗时。
- 节点 conntrack 插入出现竞态（成立）：慢请求那段时间，同一个源端口发出的并发查询约 5 秒后重发，节点的 insert\_failed 也在涨，几样东西在时间上对得上，可以列为头号假设。想把缺口落到具体哪一段，还得按时钟、查询 ID、名字和类型，把客户端和服务端两侧的记录一条条对上。
- 上游 DNS 对集群限速（不成立）：外部名字也慢过，容易想到上游 DNS 在给集群限速。可集群内的名字一样慢，而这个服务名在本案配置里由 CoreDNS 直接应答，根本不出集群。只有外部名字变慢，同时上游出现限流响应或超时变多，才轮到这一条。

### 处置说明

- CoreDNS 扩到 6 个副本（不采用）：解析慢就加副本，是最顺手的一招。可眼下没有 CoreDNS 容量不够的迹象，扩容还会改变端点集合，给前后对照平白多出一个变量。看到持续排队和 CPU 饱和，再来评估扩容。
- 给 cart 加 single-request-reopen（不采用）：single-request-reopen 让 glibc 在同一端口的两条查询没处理好时，关掉套接字换个新的再发，常被拿来绕开这类问题。可它只改了 cart，整台节点的解析路径没变；用 musl 的应用也不认这个 glibc 选项。已经查清解析器和影响范围、只想给个别 glibc 工作负载临时止血时，可以用它。
- kube-proxy SNAT 启用 --random-fully（不采用）：SNAT 端口冲突也是 conntrack 里的老问题，听着很像。可补丁作者明确说过，--random-fully 修的是另一种 SNAT 端口分配竞态，对这个问题没用；改 kube-proxy 还会牵动整个节点的出站流量。出站连接超时、而且跟 SNAT 端口冲突有关时才轮到它，这次 DNS 走的是 DNAT。
- 部署 NodeLocal DNSCache（有效）：本案是 kube-proxy 的 iptables 模式。先挑试点节点，让 Pod 的 DNS 查询落到本机缓存，绕开 Pod 到 DNS Service 的 DNAT 和连接跟踪，再对比节点计数的增量、成对查询有没有都回来、解析尾延迟降没降。缓存也会改变命中率和上游负载，见效说明缓解管用，原因本身还要接着查。

### 证据解释

**记录 200 次解析耗时，看最慢 4 次**：第一列是请求开始的时刻，第二列是解析耗时，单位秒，只留了最慢的 4 次。看慢的那几次是不是都贴着同一个数。名字末尾带了点，不会按搜索域展开。

**看 CoreDNS 服务端延迟和错误应答**：第一个数是 CoreDNS 处理请求的 p99，单位秒；第二个是每秒 SERVFAIL 数。两条都是 10 分钟窗口，只算到了 CoreDNS 的请求。

**看 Pod 的解析配置和基础镜像**：看 nameserver、search 和 ndots，再看基础镜像是哪个发行版。PRETTY\_NAME 只说明发行版，用的哪套解析器、重试等多久还得另看。

**比较节点 60 秒内的 conntrack 插入失败**：每组四个数是各 CPU 上 insert\_failed 的累计值。两次按相同顺序逐个相减再加起来，就是这 60 秒的增量。再看这一分钟有没有盖住慢请求的时刻。

**在节点上抓 cart 的 DNS 报文**：每行依次是时间、接口、方向、源和目的、DNS ID 和查询类型。找同一个源端口发出的 A 和 AAAA，看两个 ID 各自有没有应答，隔多久同一对查询又出现。只抓了 6 个包，没看到的应答可能还在后面。

**看节点内核版本**：拿这个版本号去和上游合入修复的版本比。发行版常把补丁回移到旧版本号上，版本号低不一定没修。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：头号嫌疑是节点 DNS 路径上的 conntrack 插入竞态。11:38:02 的慢请求、同一源端口的成对重发和节点计数的增长，在时间上对得上。但客户端一侧只有 6 个包，看不出具体丢在哪，那 29 次插入失败也没法算到某一条查询头上。试点切到本机缓存后，三项复验都好了。本案坐实的是缓解有效，单次请求的根因还待验证。

**机制**：在历史实现里，同一五元组上并发的两条 UDP 查询，可能各自建一条还没确认的连接跟踪条目。确认时撞上无法合并的冲突，其中一个请求就可能到不了 DNS 端点，解析器只能等到超时再重发，于是出现约 5 秒的台阶。A 和 AAAA 的查询类型、DNS ID 都不在传输层五元组里，在 conntrack 眼里，这两条查询长得一模一样。

回到本案。200 次解析里有两次超过 5 秒，其余都在 5 ms 以内。11:38:02 那次，同一源端口隔 35 微秒发出 A（7713）和 AAAA（1290），先看到了 A 的应答，约 5 秒后这一对查询又出现了一次。第 6 个包是另一个 A 应答，采样到此为止，AAAA 后来有没有回来不知道。同一节点 60 秒内 insert\_failed 涨了 7 + 8 + 6 + 8 = 29，窗口盖住了 11:38:02 的慢样本，但这是整台节点的计数。

再看旁证。CoreDNS 侧 10 分钟 p99 约 2 ms，SERVFAIL 为 0，服务整体不像过载，只是看不到没到达的查询。cart 用的是 Debian 的 glibc 解析器，默认重试等待约 5 秒。内核 4.4.65-k8s 早于上游合入相关改动的版本，但发行版可能回移了补丁，要看构建记录才知道。前后两组样本内核版本相同，这次对照里没换过内核。

处置用 NodeLocal DNSCache 换掉 Pod 的第一跳。在 kube-proxy 的 iptables 模式下，节点缓存也监听 kube-dns 的 ClusterIP，Pod 的 nameserver 不用改。命中时节点直接回答，没命中时由本机缓存去问 CoreDNS，上游可以走 TCP。这一刀同时改了转发路径、请求量和传输方式。处置后最慢的解析也在 2 ms 以内，同样长度的计数窗口增量为 0，第一对查询都在 1 ms 内得到响应。AAAA 返回零条答案，这也是一个有效响应。

**预防**：按节点盯解析耗时分布和 insert\_failed 增量，拿同等负载的健康节点作对照。变更前先留样本，挑少量节点试点，看缓存就绪、错误率和尾延迟，有异常就切回原来的解析路径。升级内核前，查清发行版实际带了哪些补丁。

**边界与反例**：内核版本号和单台节点的计数，单独拿出来都坐实不了竞态。要把同一轮查询两端对上，先校准时钟，再用源端口、DNS ID、名字和类型去关联，别忘了中间还有地址转换。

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

每组四个数是各 CPU 上 insert\_failed 的累计值。两次按相同顺序逐个相减再加起来，就是这 60 秒的增量。再看这一分钟有没有盖住慢请求的时刻。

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

每行依次是时间、接口、方向、源和目的、DNS ID 和查询类型。找同一个源端口发出的 A 和 AAAA，看两个 ID 各自有没有应答，隔多久同一对查询又出现。只抓了 6 个包，没看到的应答可能还在后面。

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

第一列是请求开始的时刻，第二列是解析耗时，单位秒，只留了最慢的 4 次。看慢的那几次是不是都贴着同一个数。名字末尾带了点，不会按搜索域展开。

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

第一个数是 CoreDNS 处理请求的 p99，单位秒；第二个是每秒 SERVFAIL 数。两条都是 10 分钟窗口，只算到了 CoreDNS 的请求。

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

看 nameserver、search 和 ndots，再看基础镜像是哪个发行版。PRETTY\_NAME 只说明发行版，用的哪套解析器、重试等多久还得另看。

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

拿这个版本号去和上游合入修复的版本比。发行版常把补丁回移到旧版本号上，版本号低不一定没修。

</details>

</details>

<details>
<summary>补充说明</summary>

两端对上以后，如果目标端收到了查询并及时发出响应，就接着查回程和客户端；如果查询没到目标端，还要分清是转发、丢包还是采集遗漏。本案的报文、计数和时间按公开复盘重建，客户端一侧只抓了 6 个包，节点计数没有 Pod 和查询粒度。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

解析等待是因为查询没到，还是服务端没答？

glibc 查询绝对名称，忽略传输耗时，回程正常，缓存未命中，等待预算不变。另假设两端采集完整、时钟已校准，四格不是本案已有抓包的新发现。

| 组别 | 首轮前向路径 | 目标端处理耗时 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 送达目标端 | 低于等待预算 | 首轮查询及时拿到应答 | 查询到了，处理和回程都在预算内，这一轮不会因为缺应答而重试。节点计数就算有增量，也不能算到这条查询头上。 | 按端口、DNS ID、名称和类型关联两端的收发时间，并考虑地址转换。 |
| B | 送达目标端 | 超过等待预算 | 目标端收到，响应晚于等待 | 送到不等于解析及时。完整记录如果显示处理时间跨过了等待预算，客户端的等待就有了解释，别判成前向丢包。 | 比较同一查询在服务端的接收和发送时刻，再对上客户端的重试。 |
| C | 途中丢弃 | 低于等待预算 | 首轮没送到，处理耗时看不见 | 这一轮在服务端处理之前就被丢了，服务端处理得再快也体现不出来。光凭两端的缺口，还定不了就是 conntrack 竞态。 | 核对同一查询两端的完整记录和采集丢包计数，再查中间的转发位置。 |
| D | 途中丢弃 | 超过等待预算 | 首轮没送到，服务端慢也被遮住 | 首轮没送到时，从这一轮看不出服务端慢不慢。重试到达后的处理时间要另外关联，别把两轮报文混成一条。 | 分别标出首轮和重试，核对每一轮两端的时刻。节点累计计数只当同期线索。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

一个可丢弃的 Kubernetes 集群，能以 root 身份登录运行客户端 Pod 的节点，节点上装好了 conntrack 和 tcpdump。节点上的两条命令都是只读的。客户端只在本次新建的命名空间里循环解析 200 次，不给共享 DNS 加压。开始前先跑 kubectl config current-context，看清楚目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 变量才能保留。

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

预期与验证：把客户端耗时、查询和应答的时间、同一节点计数的增量放在一起看。这个实验不一定能观察到慢样本。insert\_failed 是节点级计数，可能来自别的流量，单侧采样也可能漏包。先用一致的时间窗口提出假设，再用服务端的独立观察去验证。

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

- [外部域名偶尔慢，集群内名字却很快](dns-path.md)
- [后端已经回包了，客户端为什么还在等？](route-nat.md)
- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [redis 好好的，加购物车却一直报 500](policy-deny.md)

</details>

上一篇：[清晨一批节点接连失联，新补的节点却没事](missing-rule.md) · 下一篇：[CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
