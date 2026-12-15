# 偶发请求正好慢 5 秒

购物车服务的 p99 延迟偶尔跳到 5 秒多一点，而平均值和 CoreDNS 自身的指标都很平稳。一次慢样本不足以下结论，需要把计数器、抓包和服务端指标放在一起看。

值班演练 · 第 3 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/dns-delay) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 应用 Pod 解析器 | 区分首轮查询与重试 |
| 节点 conntrack/DNAT | 计数属于哪个时间窗 |
| kube-dns Service | 地址转换前后如何关联 |
| CoreDNS 副本 1 | 核对同一查询的收发 |
| CoreDNS 副本 2 | 比较副本的采样范围 |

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

## 现场问题

11:00 起，cart 调用 inventory 的 p99 延迟反复出现 5.0x 秒的尖峰，p50 保持在 5 ms 以内。慢请求在集群内名称和外部名称上都出现过，没有固定的 Pod 或时刻。

影响：约 1% 的下单请求多等 5 秒，部分前端请求超时重试，放大了对后端的压力。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 记录 cart 的 200 次解析，比较最慢的 4 次

```bash
kubectl exec -n shop deploy/cart -- sh -c 'for i in $(seq 200); do t=$(date +%T); curl -s -o /dev/null -w "$t %{time_namelookup}\n" http://inventory.shop.svc.cluster.local./ping; done | sort -nk2 | tail -4'
```

<details>
<summary>展开故障时观察</summary>

```text
11:38:01 0.004211
11:38:02 0.004978
11:37:56 5.004512
11:38:02 5.006103
```

</details>

### 查看 CoreDNS 的服务端延迟与错误应答

```bash
promtool query instant http://prometheus.ops.example:9090 'histogram_quantile(0.99, sum by (le) (rate(coredns_dns_request_duration_seconds_bucket[10m])))'
promtool query instant http://prometheus.ops.example:9090 'sum(rate(coredns_dns_responses_total{rcode="SERVFAIL"}[10m]))'
```

<details>
<summary>展开故障时观察</summary>

```text
{} => 0.0021 @[1797306000]
{} => 0 @[1797306000]
```

</details>

### 查看 Pod 的解析配置与基础镜像

```bash
kubectl exec -n shop deploy/cart -- sh -c 'cat /etc/resolv.conf; grep PRETTY_NAME /etc/os-release'
```

<details>
<summary>展开故障时观察</summary>

```text
search shop.svc.cluster.local svc.cluster.local cluster.local
nameserver 203.0.113.10
options ndots:5
PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"
```

</details>

### 在 cart 所在节点比较 60 秒内的 conntrack 插入失败计数

```bash
date +%T; conntrack -S | grep -o 'insert_failed=[0-9]*' | paste -sd' '; sleep 60; date +%T; conntrack -S | grep -o 'insert_failed=[0-9]*' | paste -sd' '
```

<details>
<summary>展开故障时观察</summary>

```text
11:37:30
insert_failed=412 insert_failed=397 insert_failed=455 insert_failed=388
11:38:30
insert_failed=419 insert_failed=405 insert_failed=461 insert_failed=396
```

</details>

### 在节点上抓取 cart 的 DNS 报文

```bash
tcpdump -ni any -c 6 'udp port 53 and host 198.51.100.45'
```

<details>
<summary>展开故障时观察</summary>

```text
11:38:02.114201 lxc3f2a In  IP 198.51.100.45.41873 > 203.0.113.10.53: 7713+ A? inventory.shop.svc.cluster.local. (50)
11:38:02.114236 lxc3f2a In  IP 198.51.100.45.41873 > 203.0.113.10.53: 1290+ AAAA? inventory.shop.svc.cluster.local. (50)
11:38:02.115089 lxc3f2a Out IP 203.0.113.10.53 > 198.51.100.45.41873: 7713*- 1/0/0 A 203.0.113.61 (98)
11:38:07.119402 lxc3f2a In  IP 198.51.100.45.41873 > 203.0.113.10.53: 7713+ A? inventory.shop.svc.cluster.local. (50)
11:38:07.119455 lxc3f2a In  IP 198.51.100.45.41873 > 203.0.113.10.53: 1290+ AAAA? inventory.shop.svc.cluster.local. (50)
11:38:07.120311 lxc3f2a Out IP 203.0.113.10.53 > 198.51.100.45.41873: 7713*- 1/0/0 A 203.0.113.61 (98)
```

</details>

### 查看节点内核版本

```bash
uname -r
```

<details>
<summary>展开故障时观察</summary>

```text
4.4.65-k8s
```

</details>

## 提出判断与处置

### 判断候选

1. CoreDNS 负载过高，处理变慢
2. ndots:5 引起的搜索域放大
3. 优先核实节点上的 conntrack 插入竞态
4. 上游 DNS 对集群限速

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. CoreDNS 扩到 6 个副本

```bash
kubectl -n kube-system scale deployment coredns --replicas=6
```

2. Pod 加 single-request-reopen 选项

```bash
kubectl -n shop patch deployment cart --type=merge -p '{"spec":{"template":{"spec":{"dnsConfig":{"options":[{"name":"single-request-reopen"}]}}}}}'
```

3. kube-proxy SNAT 启用 --random-fully

```bash
# 演练模拟：修改 kube-proxy 配置，为 SNAT 启用 --random-fully
```

4. 部署 NodeLocal DNSCache

```bash
# 按 Kubernetes 文档部署 NodeLocal DNSCache（演练模拟）
kubectl apply -f nodelocaldns.yaml
kubectl -n kube-system rollout status daemonset node-local-dns
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- CoreDNS 负载过高，处理变慢（不成立）：推翻依据有多强？10 分钟内服务侧 p99 约 2 ms，SERVFAIL 速率为 0。整体过载的可能性降低，单个请求的长尾仍需核实。

何时再考虑？同一查询在 CoreDNS 内部停留很久，或同期出现明显的排队和限流。
- ndots:5 引起的搜索域放大（不成立）：推翻依据是绝对名称的慢样本。域名末尾的点让本次查询跳过搜索域，5 秒的台阶依然存在。

何时再考虑？只有短名称慢时，比较展开前后的查询次数和解析耗时。
- 优先核实节点上的 conntrack 插入竞态（成立）：慢请求时段内，同一源端口的并发查询约 5 秒后重试，节点插入失败计数也在增长。把它列为优先假设，仍需按时钟、查询 ID、域名和类型关联客户端与服务端两侧的记录，才能缩小缺口所在的范围。
- 上游 DNS 对集群限速（不成立）：推翻依据来自集群内的慢样本。这个服务名在本案配置中由 CoreDNS 直接应答，请求无需访问外部上游。

何时再考虑？只有外部名称变慢，且上游出现限流响应或超时增加。

### 处置说明

- CoreDNS 扩到 6 个副本（不采用）：目前没有 CoreDNS 整体容量不足的证据。扩容还会改变端点集合，让对照多一个变量。

何时适用？若有持续排队和 CPU 饱和，再评估扩容。
- Pod 加 single-request-reopen 选项（不采用）：只调整 cart 无法覆盖整台节点的解析路径。使用 musl 的应用也不能依靠这个 glibc 选项。

何时适用？已核对解析器和影响范围，且仅需给个别 glibc 工作负载做临时缓解时。
- kube-proxy SNAT 启用 --random-fully（不采用）：补丁作者明确说明 --random-fully 修复的是另一种 SNAT 端口分配竞态，对本问题无效；修改 kube-proxy 还会影响整个节点的出站流量。何时适用：出站连接超时与 SNAT 端口冲突有关，而不是 DNS 的 DNAT。
- 部署 NodeLocal DNSCache（有效）：在本案的 iptables 模式中，先让试点流量走本机缓存，避开 Pod 到 DNS Service 的 DNAT 和连接跟踪。对比节点计数增量、成对查询的响应及解析尾延迟。缓存会同时改变命中率和上游负载，缓解有效仍需继续核实原因。

### 证据解释

**记录 cart 的 200 次解析，比较最慢的 4 次**：第一列是发起请求的时间，第二列是 curl 的解析秒数。域名末尾有点，直接查询绝对名称。200 次里有两次超过 5 秒，其他样本都在 5 ms 内。拿 11:38:02 的慢样本对照报文。这个时间只精确到秒，同秒还有快请求。处置后最慢的样本也在 2 ms 内。

**查看 CoreDNS 的服务端延迟与错误应答**：CoreDNS 收到的请求在 10 分钟窗口内 p99 约为 2 ms，SERVFAIL 速率为 0。这个汇总值降低了服务整体过载的可能性。它看不到未到达的查询，也可能掩盖单次长尾。

**查看 Pod 的解析配置与基础镜像**：cart 使用 Debian 的 glibc 解析器。默认重试等待约为 5 秒，单次调用的总耗时还受查询组合和重试影响。ndots:5 可能增加搜索域查询，带尾点的绝对名称可以绕开这一步。本案采用 kube-proxy 的 iptables 模式，节点缓存也监听 kube-dns 的 ClusterIP，因而 nameserver 可以保持不变。

**在 cart 所在节点比较 60 秒内的 conntrack 插入失败计数**：处置前 60 秒的增量是 7 + 8 + 6 + 8 = 29。窗口覆盖了 11:38:02 的慢样本，但这是整台节点的计数，无法从中读出 Pod、查询 ID 或报文方向。处置后同样长度的窗口增量为 0。

**在节点上抓取 cart 的 DNS 报文**：11:38:02，同一源端口间隔 35 微秒发出 A（7713）和 AAAA（1290）查询。这里先看到了 A 的应答，约 5 秒后两条查询再次出现。第 6 个包是另一个 A 应答，采样至此停止。我们不知道之后有没有收到 AAAA，也无法从单侧记录定位缺失发生在哪一段。处置后，第一对查询都在 1 ms 内获得响应。AAAA 返回零条答案，仍是有效响应。

**查看节点内核版本**：4.4.65-k8s 早于上游合入相关改动的版本。发行版可能回移补丁，需再对照构建记录。两组样本的内核版本相同，可排除这次对照中的版本切换。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：latency、coredns、conntrack、tcpdump。处置生效后重新检查：conntrack、tcpdump、latency。

### 在 cart 所在节点比较 60 秒内的 conntrack 插入失败计数

```bash
date +%T; conntrack -S | grep -o 'insert_failed=[0-9]*' | paste -sd' '; sleep 60; date +%T; conntrack -S | grep -o 'insert_failed=[0-9]*' | paste -sd' '
```

<details>
<summary>展开修复后观察</summary>

```text
12:21:00
insert_failed=1806 insert_failed=1752 insert_failed=1810 insert_failed=1744
12:22:00
insert_failed=1806 insert_failed=1752 insert_failed=1810 insert_failed=1744
```

</details>

### 在节点上抓取 cart 的 DNS 报文

```bash
tcpdump -ni any -c 6 'udp port 53 and host 198.51.100.45'
```

<details>
<summary>展开修复后观察</summary>

```text
12:21:15.402117 lxc3f2a In  IP 198.51.100.45.52206 > 203.0.113.10.53: 4410+ A? inventory.shop.svc.cluster.local. (50)
12:21:15.402150 lxc3f2a In  IP 198.51.100.45.52206 > 203.0.113.10.53: 9925+ AAAA? inventory.shop.svc.cluster.local. (50)
12:21:15.402611 lxc3f2a Out IP 203.0.113.10.53 > 198.51.100.45.52206: 4410*- 1/0/0 A 203.0.113.61 (98)
12:21:15.402689 lxc3f2a Out IP 203.0.113.10.53 > 198.51.100.45.52206: 9925*- 0/1/0 (143)
12:21:15.731804 lxc3f2a In  IP 198.51.100.45.39114 > 203.0.113.10.53: 2203+ A? inventory.shop.svc.cluster.local. (50)
12:21:15.731822 lxc3f2a In  IP 198.51.100.45.39114 > 203.0.113.10.53: 5172+ AAAA? inventory.shop.svc.cluster.local. (50)
```

</details>

### 记录 cart 的 200 次解析，比较最慢的 4 次

```bash
kubectl exec -n shop deploy/cart -- sh -c 'for i in $(seq 200); do t=$(date +%T); curl -s -o /dev/null -w "$t %{time_namelookup}\n" http://inventory.shop.svc.cluster.local./ping; done | sort -nk2 | tail -4'
```

<details>
<summary>展开修复后观察</summary>

```text
12:21:15 0.001102
12:21:15 0.001215
12:21:15 0.001387
12:21:15 0.001954
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看 CoreDNS 的服务端延迟与错误应答

```text
{} => 0.0019 @[1797308700]
{} => 0 @[1797308700]
```

### 查看 Pod 的解析配置与基础镜像

```text
search shop.svc.cluster.local svc.cluster.local cluster.local
nameserver 203.0.113.10
options ndots:5
PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"
```

### 查看节点内核版本

```text
4.4.65-k8s
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：节点 DNS 路径上的 conntrack 插入竞态是优先假设。11:38:02 的慢请求、同源端口成对重试和节点计数增长在时间上相符。客户端单侧的 6 个包无法确认具体丢包位置，也无法把 29 次插入失败归给某一条查询。试点切换到本机缓存后，三项复验均改善。本案可以确认缓解效果，单次请求的根因仍待验证。

**机制**：在历史实现中，同一五元组的两条并发 UDP 查询可能分别建立尚未确认的连接跟踪条目。确认时若发生无法合并的冲突，其中一个请求可能到不了 DNS 端点。解析器等待超时后再发查询，就可能出现约 5 秒的台阶。A 和 AAAA 的查询类型及 DNS ID 不在传输层五元组里。

本案用 NodeLocal DNSCache 改变 Pod 的第一跳。命中时由节点直接回答，未命中时由本机缓存查询 CoreDNS，上游可使用 TCP。因此处置同时影响转发路径、请求量和传输方式。

**预防**：按节点跟踪解析耗时分布和 insert\_failed 增量，并与同负载的健康节点对照。变更前先记录样本，选择少量节点试点，核对缓存就绪、错误率和尾延迟，异常时恢复原解析路径。内核升级前核对发行版的实际补丁。

**边界与反例**：先校准两端时钟，再用源端口、DNS ID、名称和类型关联同一轮查询，同时考虑地址转换。如果目标端收到查询并及时发出响应，就应继续检查回程和客户端。如果查询没有到达目标端，还需区分转发、丢包与采集遗漏。内核版本号和单个节点计数都不能独立确认竞态。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

解析等待来自查询未到，还是服务端未答？

glibc 查询绝对名称，传输耗时忽略、回程正常、缓存不命中，等待预算不变。额外假设两端采集完整且时钟已校准，四格不是本案已有抓包的新增发现。

| 组别 | 首轮前向路径 | 目标端处理耗时 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 送达目标端 | 低于等待预算 | 首轮查询及时获得应答 | 查询到达且处理、回程均在预算内，本轮不需要因缺失应答而重试。节点计数有增量也不能归给这条查询。 | 按端口、DNS ID、名称和类型关联两端收发时间，并考虑地址转换。 |
| B | 送达目标端 | 超过等待预算 | 目标端已收，响应晚于等待 | 前向送达不等于解析及时。完整记录若显示处理跨过等待预算，可解释客户端等待，不应据此判成前向丢包。 | 比较同一查询在服务端的接收与发送时刻，再对齐客户端重试。 |
| C | 途中丢弃 | 低于等待预算 | 首轮未达，处理耗时不可见 | 本轮在服务端处理前已丢弃，服务端本可快速处理也无从体现。两端缺口仍不足以单独确认 conntrack 竞态。 | 核对同一查询两端完整记录与采集丢包计数，再检查中间转发位置。 |
| D | 途中丢弃 | 超过等待预算 | 首轮未达，下游慢也被遮住 | 首轮未送达时，服务端慢无法从该轮观察中辨别。重试抵达后的处理时间需另行关联，不能把两轮报文混为一条。 | 分别标记首轮与重试，核对每轮两端时刻。节点累计计数只作同期线索。 |

</details>

## 独立复现与预检

可丢弃的 Kubernetes 集群，能以 root 身份登录运行客户端 Pod 的节点，节点已安装 conntrack 与 tcpdump；节点上的两条命令只读。客户端只在本次新建的命名空间内循环 200 次解析，不对共享 DNS 施压。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。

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

预期与验证：对照客户端耗时、查询与应答的时间，以及同节点计数的增量。这个实验可能观察不到慢样本。insert\_failed 是节点级计数，可能来自其他流量，单侧采样也可能漏包。用一致的时间窗口建立假设，再用服务端独立观察核实。

## 清理

先在节点上停止 tcpdump（Ctrl+C），再在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

公开复盘：Kubernetes #56903 记录了间歇性的 5 秒 DNS 延迟。Martynas Pumputis 的历史分析解释了并发 UDP 查询与 conntrack/NAT 的竞态。原文通过 Web Archive 查阅。内核 4.4.65-k8s 取自原报告，发行版的补丁状态需要单独核对。

本演练按同一时区构造服务名、时间、地址、计数、单侧报文和客户端样本。假设 cart 使用 glibc，另有受影响的 musl 工作负载。节点缓存的效果是教学推演。这里保留了证据的缺口，无法据此确认某个报文的去向。复现命令未经本课程现场实测，观察以读者的隔离环境为准。

事实日期：2017-12-06（issue 创建）至 2019-02-22（issue 关闭）

适用环境：原报告者：Kubernetes v1.7.10、Weave CNI、Ubuntu 16.04.3、内核 4.4.65-k8s；修复进入 Linux 5.0-rc6；演练输出为教学模拟

- [kubernetes/kubernetes#56903：DNS intermittent delays of 5s](<https://github.com/kubernetes/kubernetes/issues/56903>)
- [Martynas Pumputis：Racy conntrack and DNS lookup timeouts（Web Archive 快照）](<https://web.archive.org/web/20191212062504/https://www.weave.works/blog/racy-conntrack-and-dns-lookup-timeouts>)
- [Linux 提交 4e35c1cb：netfilter: nf\_nat: skip nat clash resolution for same-origin entries](<https://github.com/torvalds/linux/commit/4e35c1cb9460240e983a01745b5f29fe3a4d8e39>)
- [Kubernetes 文档：Using NodeLocal DNSCache in Kubernetes Clusters](<https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/>)
- [Linux 手册 resolv.conf(5) 中的 timeout、ndots 和 single-request-reopen](<https://man7.org/linux/man-pages/man5/resolv.conf.5.html>)

## 关联课程与演练

- [dns-path](dns-path.md)
- [route-nat](route-nat.md)
- [service-path](service-path.md)
- [policy-deny](policy-deny.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
