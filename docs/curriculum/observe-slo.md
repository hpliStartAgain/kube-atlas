# 用数字描述好不好：指标、直方图与错误预算

<a id="可观测性与-slo"></a>
<a id="步骤-1从样本算可用性-sli"></a>
<a id="步骤-2算错误预算与消耗"></a>
<a id="步骤-3用最近秩法算分位数"></a>
<a id="步骤-4读懂直方图分位数的插值"></a>
<a id="步骤-5用-reduse-与燃烧率组织调查"></a>
<a id="slislo错误预算与燃烧率的算术"></a>
<a id="分位数直方图与-reduse-的适用边界"></a>

第十部分 让集群长期运转

节点自救了、Pod 列表也全绿，用户却说偶尔保存不了。这一课把监控里的数字从头拆开：从 /metrics 原文算速率与分位数误差，用一场真实故障演练错误预算和双窗口燃烧率，再理清指标、日志、追踪的分工以及半夜告警的底线。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/observe-slo) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课的最后，node-3 断电后的 45 秒里，有 12 次请求撞上死节点超时。更常见的情况是集群风平浪静、所有 Pod 都是绿的，用户却说「刚点保存失败了」或者「今天比平时慢」。

要判断服务现在到底好不好、有多糟、半夜值不值得叫醒人，不能凭感觉，得靠数字。前面在 CPU 限额、服务网格那几课里，我们自己写过小脚本，一条条地量耗时。真到线上，不可能守着脚本去量，得有东西一直替我们数。

这一课我们把监控数字从源头拆一遍：先看程序吐出的原始计数怎样被抄走、算出速率和 95% 分位数，再放进一个坏 Pod 演练错误预算和双窗口燃烧率，最后沿着指标查到日志，定下值班排障的次序。

## 数字从哪里来：程序只报总数，别人定时来抄

notes 自己没有写监控接口，我们在它前面放上入口那一课用过的代理 Traefik（v3.8.3），由代理替它数请求；另在 node-1 上跑起 Prometheus（v3.17.0），每 5 秒去抄一次表。它一起加载的 `rules.yml` 是告警规则，后面用到时再拆开看。

先直接访问代理的 `/metrics` 网页，发三次写笔记请求，再读一遍它吐出的原文；顺带看一眼 kubelet 和 API Server 报出来的格式：

```console
[node-1]$ curl -s http://203.0.113.80:8080/metrics | grep "^traefik_service_requests_total"; for i in 1 2 3; do curl -s -o /dev/null -w "%{http_code} " -d x -H "Host: notes.example.com" http://203.0.113.80/; done; echo; curl -s http://203.0.113.80:8080/metrics | grep "^traefik_service_requests_total\|^# .*traefik_service_requests_total\|^traefik_service_request_duration_seconds"; curl -s http://203.0.113.80:8080/metrics | grep -c .
traefik_service_requests_total{code="200",method="POST",protocol="http",service="demo-notes-80@kubernetes"} 1
200 200 200 
traefik_service_request_duration_seconds_bucket{code="200",method="POST",protocol="http",service="demo-notes-80@kubernetes",le="0.1"} 4
traefik_service_request_duration_seconds_bucket{code="200",method="POST",protocol="http",service="demo-notes-80@kubernetes",le="0.3"} 4
traefik_service_request_duration_seconds_bucket{code="200",method="POST",protocol="http",service="demo-notes-80@kubernetes",le="1.2"} 4
traefik_service_request_duration_seconds_bucket{code="200",method="POST",protocol="http",service="demo-notes-80@kubernetes",le="5"} 4
traefik_service_request_duration_seconds_bucket{code="200",method="POST",protocol="http",service="demo-notes-80@kubernetes",le="+Inf"} 4
traefik_service_request_duration_seconds_sum{code="200",method="POST",protocol="http",service="demo-notes-80@kubernetes"} 0.004553471
traefik_service_request_duration_seconds_count{code="200",method="POST",protocol="http",service="demo-notes-80@kubernetes"} 4
# HELP traefik_service_requests_total How many HTTP requests processed on a service, partitioned by status code, protocol, and method.
# TYPE traefik_service_requests_total counter
traefik_service_requests_total{code="200",method="POST",protocol="http",service="demo-notes-80@kubernetes"} 4
176
[node-1]$ kubectl get --raw /api/v1/nodes/node-2/proxy/metrics/resource | grep "^# HELP container_memory\|^container_memory.*traefik\|^node_memory"; kubectl get --raw /metrics | grep -c .
# HELP container_memory_working_set_bytes [STABLE] Current working set of the container in bytes
container_memory_working_set_bytes{container="traefik",namespace="ingress",pod="traefik-5b4b499df6-bf8r6"} 2.3076864e+07 1798253437665
node_memory_working_set_bytes 4.81816576e+08 1798253434668
51390
[node-1]$ cat prometheus.yml rules.yml; mkdir -p /var/tmp/prom; (setsid /root/prom/prometheus --config.file=prometheus.yml --storage.tsdb.path=/var/tmp/prom --web.listen-address=127.0.0.1:19090 > /var/tmp/prom/log 2>&1 < /dev/null &); sleep 8; curl -s "http://127.0.0.1:19090/api/v1/targets" | jq -c ".data.activeTargets[] | {scrapeUrl, health, lastScrapeDuration}"
global: {scrape_interval: 5s, evaluation_interval: 5s}
rule_files: [rules.yml]
scrape_configs:
- {job_name: front, static_configs: [{targets: ["203.0.113.80:8080"]}]}
...
{"scrapeUrl":"http://203.0.113.80:8080/metrics","health":"unknown","lastScrapeDuration":0}
```

监控数字并不神秘，原文就是每行一个数的纯文本。发三次请求，`traefik_service_requests_total` 从 1 变成 4，大括号里是用来区分维度的标签（状态码、方法、服务名）。

这种只增不减的总数叫计数器（Counter）。程序不用自己算「每秒几次」，只管来一个请求加一。还要留心一个细节：一次也没失败过，所以根本没有 `code="500"` 这一行，「没有这条序列」和「值为 0」在写告警时不是一回事。

耗时也没有逐条记，而是放进五个累计格子（直方图，Histogram）：`le="0.1"` 代表不超过 0.1 秒的有 4 个，`le="0.3"` 同样是 4 个，每一格都包含前面所有格，外加总耗时 `_sum` 和总次数 `_count`。

Kubernetes 自己的组件也用同一套格式。页缓存和上一课反复提到的工作集，就是 kubelet 的 `container_memory_working_set_bytes`。而 API Server 一家就吐出 51390 行，抄表是有成本的，标签不能无限膨胀。

Prometheus 用的是拉取模型（Pull）：它照着 `scrape_configs` 名单每 5 秒上门抓一次。刚启动完第一轮还没来得及去，所以 `health` 暂时还是 `unknown`。

## 从总数算出速度，以及进程重启的坑

程序只报总数，图表上的「每秒 20 次」是谁算出来的？

我们写一个压测脚本 load.py，按每秒 20 次的固定节奏发写笔记请求，并把每次的时刻、状态码、耗时全记进日志文件当「真账」；再写 rate.py 取最近 30 秒的原始读数，按 Prometheus 的规矩手算一遍 `rate()`，和它自己的答案核对：

```console
[node-1]$ cat load.py rate.py; (setsid python3 load.py 20 75 a.log > /dev/null 2>&1 < /dev/null &); sleep 45; python3 rate.py
# load.py <每秒几次> <多少秒> <记录文件>：按固定的节奏写笔记，不等上一个回来；逐条记下时刻、状态码、耗时
import http.client, sys, threading, time
rps, secs, out = int(sys.argv[1]), int(sys.argv[2]), open(sys.argv[3], "w"); lock = threading.Lock()
def one():
    t = time.time(); code = 0
    try:
        c = http.client.HTTPConnection("203.0.113.80", 80, timeout=5); c.request("POST", "/", b"x", {"Host": "notes.example.com"}); code = c.getresponse().status; c.close()
    except OSError: pass
    with lock: out.write(f"{t:.3f} {code} {(time.time()-t)*1000:.3f}\n")
t0 = time.time()
for i in range(rps * secs):
    time.sleep(max(0, t0 + i / rps - time.time())); threading.Thread(target=one).start()
time.sleep(6); out.close()
# rate.py：把 rate() 用手算一遍。取 30 秒内的原始读数，按 Prometheus 的规则补齐两头，再和它自己的答案对照
import time
from prom import q
M = 'traefik_service_requests_total{code="200",method="POST"}'; W = 30; T = round(time.time(), 3)
v = [(float(t), float(x)) for t, x in q(f"{M}[{W}s]", T)[0]["values"]]
for t, x in v: print(f"  {time.strftime('%T', time.localtime(t))}  {x:.0f}")
inc = sum(b[1] - a[1] if b[1] >= a[1] else b[1] for a, b in zip(v, v[1:]))      # 变小了就当作从 0 重新开始
span = v[-1][0] - v[0][0]; gap = span / (len(v) - 1); head, tail = v[0][0] - (T - W), T - v[-1][0]
print(f"涨了 {inc:.0f}，头尾两次读数相隔 {span:.1f} 秒：{inc:.0f} / {span:.1f} = {inc/span:.3f} 次每秒")
if head >= gap * 1.1: head = gap / 2
if tail >= gap * 1.1: tail = gap / 2
print(f"窗口是 {W} 秒，头上空着 {head:.1f} 秒、尾上空着 {tail:.1f} 秒，按同样的速度补上：涨了 {inc*(span+head+tail)/span:.1f}")
print(f"手算 rate = {inc*(span+head+tail)/span/W:.4f}    Prometheus 的 rate = {float(q(f'rate({M}[{W}s])', T)[0]['value'][1]):.4f}")
  10:51:02  305
  10:51:07  405
  10:51:12  505
  10:51:17  605
  10:51:22  705
  10:51:27  805
涨了 500，头尾两次读数相隔 25.0 秒：500 / 25.0 = 20.000 次每秒
窗口是 30 秒，头上空着 0.0 秒、尾上空着 5.0 秒，按同样的速度补上：涨了 600.0
手算 rate = 20.0000    Prometheus 的 rate = 20.0000
```

六次抄表依次是 305 到 805，每 5 秒多 100。头尾相减是 500，隔了 25 秒，速率正好每秒 20 次。

留意那个「补齐两头」的动作：窗口写 30 秒，可六次抄表首尾只跨了 25 秒，尾上空着 5 秒。Prometheus 会按同样速度把空缺外推补齐，算出 30 秒涨了 600.0，再除以 30 秒得 `rate = 20.0000`。

也因此，窗口里至少要落进两次读数才能算速度。每 5 秒抄一次表，窗口通常取 4 倍以上（至少 20 秒），免得偶发一次超时就断档。

可要是负责计数的代理中途重启了，总数从一千多突然掉回几十，会怎么样？先猜一下：

先猜一下：负载一直是每秒 20 次。中途我们突然停掉入口代理，它马上又起来了，计数器从 1992 掉回 34。Prometheus 算出来的速率会是多少？

1. 是负数，后一次减前一次，得到负的
2. 还是 20，归零的地方它会自己补上
3. 比 20 低，归零补得回来，漏数的补不回来

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

计数器只增不减，变小只可能是重新数起。所以 Prometheus 把 34 当作新涨出来的，不会得到负数。可是最后一次抄表以后数到的那些，跟着旧进程一起没了；代理不在的那一小会儿，请求也没有人数。这些它无从知道，算出来就偏低。

</details>

我们在压测中途用 `crictl stop` 把 node-2 上的 Traefik 强行停掉，等容器重启后立刻核对 rate.py、客户端真账和 Prometheus 看到的失败数与 `up`（表示那次抄表通不通）：

```console
[node-1]$ (setsid python3 load.py 20 60 b.log > /dev/null 2>&1 < /dev/null &); sleep 25; date +%T
10:52:37
[node-2]$ crictl stop -t 0 $(crictl ps -q --name traefik) > /dev/null; date +%T
10:52:38
[node-1]$ python3 rate.py; sleep 25; echo "客户端：$(awk "{print \$2}" b.log | sort | uniq -c | tr "\n" ";")（0 是没连上）"; python3 -c "
from prom import q
print(\"Prometheus 看到的失败：\", [(r[\"metric\"].get(\"code\"), r[\"value\"][1]) for r in q(\"sum by (code) (increase(traefik_service_requests_total{code!=\\\"200\\\"}[70s]))\")])
print(\"up：\", \" \".join(v[1] for v in q(\"up{job=\\\"front\\\"}[70s]\")[0][\"values\"]))"
  10:52:27  1792
  10:52:32  1892
  10:52:37  1992
  10:52:42  34
  10:52:47  134
  10:52:52  234
涨了 434，头尾两次读数相隔 25.0 秒：434 / 25.0 = 17.360 次每秒
窗口是 30 秒，头上空着 3.7 秒、尾上空着 1.3 秒，按同样的速度补上：涨了 520.8
手算 rate = 17.3600    Prometheus 的 rate = 17.3600
客户端：     36 0;    948 200;（0 是没连上）
Prometheus 看到的失败： []
up： 1 1 1 1 1 1 1 1 1 1 1 1 1 1
```

1992 之后变成 34，Prometheus 按「从 0 重数」累加出 `200 + 34 + 200 = 434`，速率 17.3600。

翻看 Prometheus 源码，归零补偿就在这几行里。它换了个算法：先用末值减初值，再把归零前的高点补回来，`234 - 1792 + 1992`，同样是 434：

promql/functions.go:735-737（Prometheus v3.17.0）

```go
			if currPoint.F < prevPoint.F || (i+1 < len(startTimestamps) && isStartTimestampReset(startTimestamps[i], prevPoint.T, startTimestamps[i+1], currPoint.T)) {
				resultFloat += prevPoint.F
			}
```

如果首尾离窗口边缘太远（超过平均采样间隔的 1.1 倍），源码（同文件 792–794 行与 819–821 行）只会外推半个间隔，避免过分夸大。所以 `increase()` 算出 520.8 这样的小数很正常，它天生是估算，不能拿来对财务账。

把真账翻开看更有意思。这 25 秒里客户端发了 500 次，计数器只记到 434 次，少了 66 次：其中 36 次是代理不在时根本没连上（客户端记为 0），另外约 30 次是代理数过、还没等到下一次抄表就随进程没了。

注意底下两行结果：Prometheus 看到的失败是空的，连 `up` 也清一色是 1，因为容器在 10:52:38 停掉、10:52:42 抄表前已经起来了。

只看服务端自己报的数，永远看不见「根本连不上」的故障，生产里必须从更靠近用户的地方再测一遍。另外统计客户端结果时 60 秒压测还没跑完，所以总数是 984 而不是 1200。

## 95% 的请求有多快：直方图是估出来的

算完吞吐和错误，再看耗时。监控面板上写着「p95 = 95 毫秒」，是不是真的有请求花了 95 毫秒？

我们用 quantile.py 拿同一批 1200 个请求对比三种答案：客户端逐条量的、代理访问日志逐条记的（和直方图量的是同一段），以及 Prometheus `histogram_quantile` 算出来的。先用代理默认的分桶跑 60 秒，再把桶分细重跑 60 秒：

```console
[node-1]$ cat quantile.py; S=$(date +%s); python3 load.py 20 60 c.log; kubectl -n ingress logs deploy/traefik > c.front; python3 quantile.py c.log c.front $S $((S+66))
# quantile.py <客户端的记录> <代理的日志> <起> <止>：同一批请求，三种答案。
# 客户端逐条量的；代理自己逐条记的（和直方图量的是同一段）；直方图估出来的
import calendar, json, sys, time
from prom import q
f, g, a, b = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]); W = int(b - a)
ms = sorted(float(l.split()[2]) for l in open(f) if a <= float(l.split()[0]) < b and l.split()[1] == "200")
at = lambda s: calendar.timegm(time.strptime(s[:19], "%Y-%m-%dT%H:%M:%S"))
log = [json.loads(l) for l in open(g) if l.startswith("{") and "OriginDuration" in l]
fr = sorted(x["OriginDuration"] / 1e6 for x in log if a <= at(x["StartUTC"]) < b and x.get("OriginStatus") == 200)
B = sorted(((float(r["metric"]["le"].replace("+Inf", "inf")), float(r["value"][1])) for r in q(f'sum by (le) (increase(traefik_service_request_duration_seconds_bucket{{code="200"}}[{W}s]))', b)))
print("桶（不超过多少秒：多少个）", "  ".join(f"{le:g}: {n:.0f}" for le, n in B))
def est(p):
    want = p * B[-1][1]; lo, below = 0, 0
    for le, n in B:
        if n >= want: return lo if le == float("inf") else lo + (le - lo) * (want - below) / (n - below)
        lo, below = le, n
print(f"客户端记了 {len(ms)} 个，代理记了 {len(fr)} 个")
for p in (.5, .95, .99):
    real = float(q(f'histogram_quantile({p}, sum by (le) (increase(traefik_service_request_duration_seconds_bucket{{code="200"}}[{W}s])))', b)[0]["value"][1])
    print(f"p{p*100:g}  客户端量到 {ms[int(len(ms)*p)]:.2f} 毫秒   代理逐条记的 {fr[int(len(fr)*p)]:.2f} 毫秒   手工插值 {est(p)*1000:.2f} 毫秒   histogram_quantile {real*1000:.2f} 毫秒")
print(f"平均  客户端量到 {sum(ms)/len(ms):.2f} 毫秒   代理逐条记的 {sum(fr)/len(fr):.2f} 毫秒   总耗时除以次数 {float(q(f'sum(increase(traefik_service_request_duration_seconds_sum[{W}s])) / sum(increase(traefik_service_request_duration_seconds_count[{W}s]))', b)[0]['value'][1])*1000:.2f} 毫秒")
桶（不超过多少秒：多少个） 0.1: 1255  0.3: 1255  1.2: 1255  5: 1255  inf: 1255
客户端记了 1200 个，代理记了 1200 个
p50  客户端量到 1.89 毫秒   代理逐条记的 0.60 毫秒   手工插值 50.00 毫秒   histogram_quantile 50.00 毫秒
p95  客户端量到 2.38 毫秒   代理逐条记的 0.80 毫秒   手工插值 95.00 毫秒   histogram_quantile 95.00 毫秒
p99  客户端量到 3.43 毫秒   代理逐条记的 1.12 毫秒   手工插值 99.00 毫秒   histogram_quantile 99.00 毫秒
平均  客户端量到 1.94 毫秒   代理逐条记的 0.60 毫秒   总耗时除以次数 0.62 毫秒
[node-1]$ kubectl -n ingress patch deploy traefik --type=json -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--metrics.prometheus.buckets=0.0005,0.001,0.0015,0.002,0.003,0.004,0.006,0.01,0.03,0.1,0.3,1.2,5"}]'; kubectl -n ingress rollout status deploy traefik | tail -1; sleep 12; S=$(date +%s); python3 load.py 20 60 d.log; kubectl -n ingress logs deploy/traefik > d.front; python3 quantile.py d.log d.front $S $((S+66))
deployment.apps/traefik patched
deployment "traefik" successfully rolled out
桶（不超过多少秒：多少个） 0.0005: 251  0.001: 1267  0.0015: 1282  0.002: 1286  0.003: 1289  0.004: 1291  0.006: 1293  0.01: 1293  0.03: 1293  0.1: 1293  0.3: 1293  1.2: 1293  5: 1293  inf: 1293
客户端记了 1200 个，代理记了 1200 个
p50  客户端量到 1.95 毫秒   代理逐条记的 0.61 毫秒   手工插值 0.69 毫秒   histogram_quantile 0.69 毫秒
p95  客户端量到 2.45 毫秒   代理逐条记的 0.84 毫秒   手工插值 0.98 毫秒   histogram_quantile 0.98 毫秒
p99  客户端量到 3.68 毫秒   代理逐条记的 1.45 毫秒   手工插值 1.46 毫秒   histogram_quantile 1.46 毫秒
平均  客户端量到 2.00 毫秒   代理逐条记的 0.64 毫秒   总耗时除以次数 0.65 毫秒
```

对比第一轮的数字，反差一眼就能看出来：代理自己逐条记的 p95 只有 0.80 毫秒，可 `histogram_quantile` 报了整整 95.00 毫秒，差了一百多倍。

客户端量到的 2.38 毫秒比代理多一毫秒多，那是建连接和 Python 自身的耗时，代理看不到。拿来核对直方图的，必须是代理逐条记的那一列。

先说一个小地方：实发 1200 次，直方图里却是 1255 和 1293。这是上一节讲过的两头外推，`increase()` 本来就是估算，各格一起放大，占比不受影响。

破绽就在 50.00、95.00、99.00 这三个过分整齐的数字上。默认第一格是 0 到 100 毫秒，1200 个请求全都落进去了。直方图只记得格子里有几个，不记得每个具体是多少，于是假定格内均匀排开做线性插值：

promql/quantile.go:153-172（Prometheus v3.17.0）

```go
	rank := q * observations
	b := sort.Search(len(buckets)-1, func(i int) bool { return buckets[i].Count >= rank })

	switch {
	case b == len(buckets)-1:
		quantile = buckets[len(buckets)-2].UpperBound
	case b == 0 && buckets[0].UpperBound <= 0:
		quantile = buckets[0].UpperBound
	default:
		var (
			bucketStart float64
			bucketEnd   = buckets[b].UpperBound
			count       = buckets[b].Count
		)
		if b > 0 {
			bucketStart = buckets[b-1].UpperBound
			count -= buckets[b-1].Count
			rank -= buckets[b-1].Count
		}
		quantile = bucketStart + (bucketEnd-bucketStart)*(rank/count)
```

落在第一格时，下界按 0 算，第 95% 个自然落在 `0.95 × 100 = 95` 毫秒，和真实快慢毫无关系；落在最后一格 `+Inf` 时则直接答倒数第二条边界，再慢也封顶。

第二轮把桶细化到 0.5ms、1ms、1.5ms 后，p95 落在 `[0.5ms, 1ms]` 一格里，估出 0.98 毫秒，和真值 0.84 毫秒的误差压回了一格之内；p99 甚至贴到 1.46 对 1.45 毫秒。

记住两条规矩。第一，分位数不是量出来的，而是插值估出来的，误差上限就是所在桶的宽度。如果延迟目标是 300 毫秒，就把一条桶边界正好设成 0.3，这样「不超过 300 毫秒的占比」就是精确计数。

第二，各台机器的 p95 绝对不能取平均，必须先把同名的桶计数加起来，再估一次。

至于平均耗时，因为 `_sum` 和 `_count` 都是准的，两轮算出来（0.62、0.65）都贴近真值，只是平均数看不见最慢的尾巴。

## 错误预算与双窗口燃烧率：一场真实事故

会算错误率和耗时以后，最难的问题来了：错误率涨到多少、持续多久，才值得半夜把人叫醒？

先分清三个常混在一起的词：

- SLI（服务水平指标）：拿来衡量的具体比例，比如成功请求占总请求的百分比；
- SLO（服务水平目标）：团队答应自己的达标线，比如 30 天内 99% 的请求成功；
- SLA（服务水平协议）：写进合同、违约要赔偿的红线，通常比 SLO 更宽一点留余地。

有了 SLO，立刻就能算出错误预算（Error Budget）：答应 99% 成功，等于允许 1% 失败。如果一段时间内错误率刚好是 1%，就叫 1 倍燃烧率（Burn Rate）——照这个速度，整月预算正好 30 天耗光。

错误率 14.4% 就是 14.4 倍，50 小时就会烧光，连续 1 小时花掉整月预算的 2%。

我们制造一场真实事故来验证。在三份好 notes 旁边放进一个坏 Pod `bad`：它的目录设成不存在的 `/nowhere`，每次写笔记都回 500，可它的 `/ready` 探针照样回 200。

四个后端里坏一个，每四次请求失败一次，错误率 25%。在 99% 目标下正好是 25 倍燃烧率；注意两个数碰巧一样只是因为目标恰好是 99%，别把燃烧率当成错误率。

为了不用干等一小时，我们按比例把正式的「1 小时配 5 分钟」缩短成「2 分钟配 20 秒」，告警线同为 14.4 倍：第一条 `LongOnly` 只看 2 分钟长窗口，第二条 `LongAndShort` 要求长短两个窗口同时过线。写成 Prometheus 的规则，就是开头跳过的那份 `rules.yml`：

```yaml
# 目标：99% 的请求成功。实验把时间缩短了：2 分钟当作长窗口，20 秒当作短窗口
groups:
- name: slo
  rules:
  - {record: "notes:errors:ratio2m", expr: 'sum(rate(traefik_service_requests_total{code=~"5.."}[2m])) / sum(rate(traefik_service_requests_total[2m]))'}
  - {record: "notes:errors:ratio20s", expr: 'sum(rate(traefik_service_requests_total{code=~"5.."}[20s])) / sum(rate(traefik_service_requests_total[20s]))'}
  - {alert: LongOnly, expr: 'notes:errors:ratio2m > 14.4 * 0.01'}
  - {alert: LongAndShort, expr: 'notes:errors:ratio2m > 14.4 * 0.01 and notes:errors:ratio20s > 14.4 * 0.01'}
```

前两行各记一个错误率，拿返回 5 开头状态码的速率，除以全部请求的速率。后两行是告警，`0.01` 是允许失败的 1%，乘以 14.4 就是那条线。先猜一猜故障恢复后谁先安静：

先猜一下：坏 Pod 导致 25% 失败，两条告警都响了。10:59:35 我们把坏 Pod 撤下，用户请求马上全通。LongOnly 和 LongAndShort 谁会先停止告警？

1. LongOnly 先停，因为它条件更少
2. LongAndShort 先停，因为 20 秒短窗口很快掉到 14.4 倍以下，而 2 分钟长窗口里还背着过去将近两分钟的历史错误
3. 两条在同一秒一起停，因为此时已经没有新的 500

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

故障结束后，新请求全都是 200，但 2 分钟长窗口里仍然包着前面几十秒攒下的大量 500，要再过近一分钟才会稀释到 14.4 倍以下；而 20 秒短窗口只需十几秒就滑出错误区间，因此带短窗口的 LongAndShort 会迅速安静下来。

</details>

看实测过程：10:57:58 放进 `bad`，10:58:02 出现第一次失败，93 秒以后（10:59:35）撤下。burn.py 每 5 秒打印一次两个窗口的燃烧率与正在响的告警：

```console
[node-1]$ cat bad.yaml burn.py; (setsid python3 load.py 20 330 e.log > /dev/null 2>&1 < /dev/null &); sleep 130; date +%T; kubectl apply -f bad.yaml; kubectl wait --for=condition=Ready pod bad; (sleep 60; { date +%T; kubectl get pods -l app=notes; kubectl logs bad | tail -2; } > during; sleep 35; kubectl delete pod bad --wait=false > /dev/null; echo "$(date +%T) 坏的撤下") & python3 burn.py 200
apiVersion: v1
kind: Pod                                   # 目录不存在，每次写笔记都答 500；探针照样通过
metadata: {name: bad, namespace: demo, labels: {app: notes}}
spec:
  terminationGracePeriodSeconds: 1
  containers: [{name: notes, image: "docker.io/library/notes:v2", env: [{name: NOTES_DIR, value: /nowhere}], readinessProbe: {httpGet: {path: /ready, port: 8080}, periodSeconds: 1}}]
# burn.py <秒数>：每 5 秒问一次两个窗口的错误率，除以 1% 就是燃烧率；同时看两条告警响不响
import sys, time
from prom import q
def one(e): r = q(e); return float(r[0]["value"][1]) if r and r[0]["value"][1] != "NaN" else 0
end = time.time() + int(sys.argv[1])
while time.time() < end:
    al = sorted(r["metric"]["alertname"] for r in q('ALERTS{alertstate="firing"}'))
    print(f"{time.strftime('%T')}  2 分钟窗口 {one('notes:errors:ratio2m')/.01:5.1f} 倍   20 秒窗口 {one('notes:errors:ratio20s')/.01:5.1f} 倍   {' '.join(al)}", flush=True); time.sleep(5)
10:57:58
pod/bad created
pod/bad condition met
10:58:00  2 分钟窗口   0.0 倍   20 秒窗口   0.0 倍   
...
10:58:15  2 分钟窗口   1.8 倍   20 秒窗口  11.4 倍   
10:58:20  2 分钟窗口   2.8 倍   20 秒窗口  18.0 倍   
10:58:25  2 分钟窗口   3.9 倍   20 秒窗口  25.3 倍   
...
10:59:10  2 分钟窗口  13.3 倍   20 秒窗口  24.7 倍   
10:59:15  2 分钟窗口  14.4 倍   20 秒窗口  25.3 倍   LongAndShort LongOnly
...
10:59:35  2 分钟窗口  18.6 倍   20 秒窗口  25.3 倍   LongAndShort LongOnly
10:59:35 坏的撤下
10:59:40  2 分钟窗口  19.4 倍   20 秒窗口  22.7 倍   LongAndShort LongOnly
10:59:45  2 分钟窗口  19.4 倍   20 秒窗口  14.7 倍   LongAndShort LongOnly
10:59:50  2 分钟窗口  19.3 倍   20 秒窗口   6.0 倍   LongOnly
10:59:55  2 分钟窗口  19.3 倍   20 秒窗口   0.0 倍   LongOnly
...
11:00:25  2 分钟窗口  15.0 倍   20 秒窗口   0.0 倍   LongOnly
11:00:30  2 分钟窗口  13.8 倍   20 秒窗口   0.0 倍   
```

这组时间线把双窗口的用意写透了。10:58:02 第一次失败；仅 18 秒后（10:58:20）短窗口就冲到 18.0 倍，如果只看短窗口，一场十几秒的小抖动就会吵醒人。

直到 10:59:15，长窗口才跨过 14.4 倍，两条告警同时拉响。理论上 2 分钟里坏占 `14.4 ÷ 25 = 58%` 约 69 秒，实测 73 秒，多出来的几秒是抄表和规则评估间隔。

期间短窗口在 24.7 和 25.3 之间微晃，是因为每 5 秒 100 次请求里撞上坏 Pod 的次数有时多一个少一个。

真正分出高下是在 10:59:35 撤下坏 Pod 之后。15 秒后（10:59:50）短窗口跌到 6.0 倍，`LongAndShort` 立刻停响；而 `LongOnly` 一直响到 11:00:30，这时用户那边已经好了 55 秒。

放到正式的 1 小时配 5 分钟，差别就是修好后只多响几分钟，而不是继续响几十分钟。

据 Google SRE 实践，线上常配三组规则：1 小时配 5 分钟（14.4 倍，叫醒人）、6 小时配 30 分钟（6 倍，叫醒人）、3 天配 6 小时（1 倍，开白天工单）。

如果把目标从 99% 提到 99.9%，同样坏四分之一就是 250 倍燃烧率，长窗口 7 秒就过线，允许出错的余地也跟着缩成十分之一。

再拿客户端 330 秒的真账算算这 93 秒故障到底花掉了多少预算：

```console
[node-1]$ cat budget.py; sleep 5; python3 budget.py e.log
# budget.py <记录文件>：用逐条记录算错误预算
import sys
r = [l.split() for l in open(sys.argv[1])]; n = len(r); bad = sum(x[1] != "200" for x in r)
print(f"一共 {n} 次，失败 {bad} 次，成功率 {100*(n-bad)/n:.2f}%；目标 99% 允许失败 {n*.01:.0f} 次，用掉了预算的 {bad/(n*.01)*100:.0f}%")
print("放到 30 天里：目标    允许的失败时间    1 倍烧完    14.4 倍烧完    6 倍烧完")
for slo in (.99, .999, .9999):
    m = 30*24*60*(1-slo); print(f"               {slo*100:g}%   {m:7.1f} 分钟      30 天       {30*24/14.4:.0f} 小时        {30/6:.0f} 天")
print(f"14.4 倍烧 1 小时，花掉整月预算的 {14.4*1/(30*24)*100:.0f}%；6 倍烧 6 小时，花掉 {6*6/(30*24)*100:.0f}%；1 倍烧 3 天，花掉 {3/30*100:.0f}%")
一共 6600 次，失败 467 次，成功率 92.92%；目标 99% 允许失败 66 次，用掉了预算的 708%
放到 30 天里：目标    允许的失败时间    1 倍烧完    14.4 倍烧完    6 倍烧完
               99%     432.0 分钟      30 天       50 小时        5 天
               99.9%      43.2 分钟      30 天       50 小时        5 天
               99.99%       4.3 分钟      30 天       50 小时        5 天
14.4 倍烧 1 小时，花掉整月预算的 2%；6 倍烧 6 小时，花掉 5%；1 倍烧 3 天，花掉 10%
```

这 5 分半里一共 6600 次，失败 467 次，按 99% 目标允许 66 次，直接花掉这段预算的 708%。可放到 30 天里，同等流量允许失败 51.8 万次，467 次只占 0.09%——谈预算必须带时间窗口。

还要认真看那张允许宕机表：99.9% 一个月只有 43.2 分钟，99.99% 只有 4.3 分钟，比人半夜惊醒开电脑还短。定目标前先想想你的恢复机制赶不赶得上。

<strong>先定用户能接受的目标，再算允许失败的预算，最后按预算烧得多快决定叫不叫醒人；长窗口防抖动误报，短窗口让告警快停。</strong>

下面这张机制图有两个场景。先点「下一步」看双窗口燃烧率怎样跨过 14.4 倍红线、撤下坏 Pod 后短窗口如何迅速停响；再切到「直方图插值误差」，看默认宽桶把 0.80 毫秒估成 95 毫秒、换细桶后误差怎样缩回一格以内：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/observe-slo)

## 数字之后看什么：指标、日志、追踪与排障次序

指标已经告诉我们「10:58:02 起有四分之一请求回 500」，但它说不出是哪一次请求、落在哪个 Pod 上。现在看事故进行中留下的 Pod 列表、坏 Pod 日志，以及代理的访问日志：

```console
[node-1]$ cat during; echo; kubectl logs bad | tail -1; kubectl -n ingress logs deploy/traefik --since=6m > front.log; grep "\"DownstreamStatus\":500" front.log | head -1 | jq -c "{StartUTC, RequestMethod, RequestPath, DownstreamStatus, ServiceName, ServiceURL, OriginDuration}"; jq -r "select(.OriginStatus==500)|.ServiceURL" front.log | sort | uniq -c; jq -r "select(.OriginStatus==200)|.ServiceURL" front.log | sort | uniq -c
10:59:00
NAME                     READY   STATUS    RESTARTS   AGE
bad                      1/1     Running   0          61s
notes-57b4f7694b-jhtjf   1/1     Running   0          8m27s
notes-57b4f7694b-pbz8d   1/1     Running   0          8m27s
notes-57b4f7694b-rbl4v   1/1     Running   0          8m27s
2026/12/26 02:57:59 notes v2: pid=1 host=bad, listening on :8080

error: error from server (NotFound): pods "bad" not found in namespace "demo"
{"StartUTC":"2026-12-26T02:58:02.662562644Z","RequestMethod":"POST","RequestPath":"/","DownstreamStatus":500,"ServiceName":"demo-notes-80@kubernetes","ServiceURL":"http://198.51.100.169:8080","OriginDuration":1197320}
    467 http://198.51.100.169:8080
   2141 http://198.51.100.168:8080
   2141 http://198.51.100.27:8080
   2142 http://198.51.100.72:8080
```

事故最烈的时候，四个 Pod 全是 `1/1 Running`、重启 0 次。探针那一课看过，notes 的 `/ready` 只看一个内部开关，没有检查能不能写目录，Kubernetes 就以为一切正常，四分之一用户却在失败。只有站在用户一边数数才看得见。

接着翻代理日志，467 次 500 全压在 `198.51.100.169` 这一个后端上，其余三个各两千多次全都是 200（取最近 6 分钟含前一段尾巴）。「集中在一个后端」立刻给出一线止血法：先改标签把它从 Service 名单摘掉、留着现场，再慢慢查原因。

再看坏 Pod 自己的日志：只有启动那一行，一句报错都没有，因为 notes 只把错误回在响应体里；而且一旦删掉 Pod，再查直接 `NotFound`，日志跟着容器没了。所以写程序答 500 时自己也要打日志，集群里也要把日志及时收走。

把观测常用的三种记录并排看（分布式追踪本课未实测，仅据官方文档说明）：

| 记录 | 记的是什么 | 能回答什么 | 回答不了什么 |
| --- | --- | --- | --- |
| 指标（Metrics） | 每隔几秒一个数 | 从何时开始、有多少、涨还是落 | 具体是哪一次请求 |
| 日志（Logs） | 每件事一行原文 | 这一次发生了什么、错在哪台 | 全局占多少（得全量翻） |
| 追踪（Traces） | 单次请求经过各站的耗时 | 跨越多个服务时慢在哪一站 | 没被抽样采中的请求 |

值班排障按固定次序最省事。先对服务看 RED（Rate 速率、Errors 错误、Duration 耗时），站在用户角度定影响面和起始时刻。

再对机器和内核资源看 USE（Utilization 利用率、Saturation 排队饱和度、Errors 错误），把前面课里的读数直接串起来：

| 资源 | 利用率（U） | 饱和度与排队（S） | 对应前课 |
| --- | --- | --- | --- |
| CPU | `usage_usec` | `throttled_usec`、运行队列 | CPU 限额 |
| 内存 | 工作集 | `memory.events` 里 `max` 一直在涨（反复撞线、被迫回收） | 内存上限与 OOM、页缓存 |
| TCP 连接 | 已建立连接数 | 监听套接字 `Recv-Q` | 一个请求怎样到达进程 |
| 连接跟踪表 | `nf_conntrack_count` 与上限 | 满了直接丢包 | Netfilter 与连接跟踪 |

最后再看日志和最近的变更记录。

<strong>半夜叫醒人的告警只看用户正在受损且预算快速消耗的症状；磁盘用到 80% 或某个 Pod 重启一次，留给白天开单处理。</strong>

## 总结

判断服务好不好，要沿着用户视角把四件事连成一条线：程序报只增不减的原始计数，Prometheus 定时拉取并估算速率和分位数，团队用 SLO 换算出错误预算和双窗口燃烧率，真响告警时再顺着「指标定影响 → 日志找根因 → 资源核瓶颈」一步步收窄。

带走几条最容易踩的坑：计数器重启会丢死前最后几秒，`up` 全是 1 不代表没重启过，单看服务端会漏掉连不上；直方图分位数是线性插值估算，误差受桶宽制约，且多机分位数绝不能取平均；Pod 全绿、探针通过也不等于用户没在报错。

有了这套可靠的观测和告警兜底，服务出一点毛病几分钟内就能发现，我们才敢在正在承载流量的集群上动大手术。下一课，我们动手做集群升级、证书轮换和 etcd 备份恢复。

## 换个地方想一想

团队答应用户，99% 的请求在 300 毫秒以内。直方图的格子边界是 0.1、0.5、1 秒，面板上的 p99 显示 480 毫秒，有人说目标没有达到。你怎么看？

1. 没有达到，480 比 300 大，而且超出很多，应该马上叫醒人
2. 说不准，真的 p99 只知道在 100 到 500 毫秒之间，要加一条 0.3 的边界再数
3. 已经达到，直方图估出来的总是偏大，真的 p99 一定比它小

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

480 是在 0.1 到 0.5 秒这一格里，假定大家均匀排开推出来的。格子里的请求可能大多是 150 毫秒，也可能大多是 450 毫秒，估得偏大偏小都有可能。把一条边界设在目标上，就不用估了，不超过 0.3 秒的个数除以总数，就是答案。

</details>

## 来源

2026-12-26 实测（10:50:30 至 11:01:42），同一段会话。三节点集群，Kubernetes v1.34.10，Prometheus v3.17.0，入口代理 Traefik v3.8.3。为缩短等待，多窗口告警将正式的 1 小时配 5 分钟按比例缩短为 2 分钟配 20 秒，倍数与规则保持一致。实验集群已使用文档网段，未做地址替换。分布式追踪与告警通知投递未搭建，仅据官方文档说明。机制图依据实测读数绘制。源码引自 Prometheus v3.17.0。

- [Prometheus Querying Functions](<https://prometheus.io/docs/prometheus/latest/querying/functions/>)：rate()、increase() 外推、计数器归零处理与 histogram\_quantile() 说明
- [Prometheus Metric Types](<https://prometheus.io/docs/concepts/metric_types/>)：Counter 与 Histogram 累计桶语义
- [Prometheus Histograms and Summaries](<https://prometheus.io/docs/practices/histograms/>)：直方图分位数插值误差、桶边界设计与多实例聚合
- [Google SRE Book: Service Level Objectives](<https://sre.google/sre-book/service-level-objectives/>)：SLI、SLO、SLA 与错误预算定义
- [Google SRE Workbook: Alerting on SLOs](<https://sre.google/workbook/alerting-on-slos/>)：多窗口燃烧率告警、14.4 倍/6 倍/1 倍规则与复位时间权衡
- [Google SRE Book: Monitoring Distributed Systems](<https://sre.google/sre-book/monitoring-distributed-systems/>)：黑盒/白盒观测与基于症状的可操作告警原则
- [The USE Method (Brendan Gregg)](<https://www.brendangregg.com/usemethod.html>)：利用率、饱和度、错误（USE）资源排查方法
- [Kubernetes Observability (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/cluster-administration/observability/>)：Kubernetes 集群可观测性总览
- [Kubernetes System Metrics (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/cluster-administration/system-metrics/>)：组件 /metrics 格式与指标体系
- [Kubernetes System Traces (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/cluster-administration/system-traces/>)：分布式追踪语义（文档参考）
- [Prometheus v3.17.0 promql/functions.go](<https://github.com/prometheus/prometheus/blob/v3.17.0/promql/functions.go#L735-L821>)：rate() 计数器归零补偿与首尾外推上限
- [Prometheus v3.17.0 promql/quantile.go](<https://github.com/prometheus/prometheus/blob/v3.17.0/promql/quantile.go#L153-L172>)：histogram\_quantile() 桶内线性插值实现

上一篇：[节点压力与驱逐：机器自己撑不住的时候](node-pressure.md) · 下一篇：[升级、证书与备份：给跑着的集群动手术](cluster-ops.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
