# 网格的控制面：规则怎样变成代理配置

第九部分 扩展 Kubernetes

上一课把 Envoy 代理塞进了每个 Pod，可代理自己并不知道要把 90% 的流量给 v1、失败后重试几次、谁能读谁不能写。这一课拆开控制面 istiod，跟踪一份 YAML 怎样翻译成代理手里的五张表、一次点击怎样被重试放大成 12 次，以及控制面停摆后集群还剩什么、悄悄坏了什么。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/mesh-control) · 约 31 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课每个 Pod 身边已经坐上了代理，进出流量也都加密了。可代理只是一个执行者，它自己不知道「九成给 v1、一成给 v2」「坏了先请出去」这些规矩。

告诉代理该怎么干活的，是控制面 `istiod`。它不经过任何一条业务请求，只盯着集群里的对象，翻译成代理看得懂的配置推下去——说到底，它还是一个控制循环。

## 90 比 10 的规则，怎样变成代理的五张表

实验里起好了两份 `notes-v1`、一份 `notes-v2`（同一镜像，靠标题区分），以及两个调用方 `web`（node-2）和 `web2`（node-3）。

先看什么规则都不写时，`web` 连发 300 次请求的结果，以及代理手里的默认路由配置：

```console
[node-1]$ cat sample.sh; ./sample.sh web 300
#!/bin/bash
# sample.sh <Pod> <次数> [curl 参数]：连着请求 notes，数一数各是谁答的
p=$1; n=$2; shift 2; kubectl exec $p -c web -- sh -c "for i in \$(seq $n); do curl -s $* http://notes/ | head -1; done" | sort | uniq -c
    203 # v1
     97 # v2
[node-1]$ /root/mesh-bin/istioctl proxy-config routes web --name 80 -o json | jq -c '.[].virtualHosts[] | select(.name=="notes.demo.svc.cluster.local:80") | .routes[].route | {cluster, retryPolicy}'
{"cluster":"outbound|80||notes.demo.svc.cluster.local","retryPolicy":{"retryOn":"connect-failure,refused-stream,unavailable,cancelled,retriable-status-codes","numRetries":2,"retryHostPredicate":[{"name":"envoy.retry_host_predicates.previous_hosts","typedConfig":{"@type":"type.googleapis.com/envoy.extensions.retry.host.previous_hosts.v3.PreviousHostsPredicate"}}],"hostSelectionRetryMaxAttempts":"5"}}
```

v1 有两个 Pod、v2 有一个，结果大约二比一，和普通 Service 一样按副本数均分。但留意第二段：就算一条规则没写，代理默认也带着最多 2 次重试，遇上连接失败会自动换一个 Pod 再试。

现在提交一份 `DestinationRule`（按标签把 Pod 分成 v1、v2 两组）和一份 `VirtualService`（九成给 v1、一成给 v2），连测 500 次。

然后直接打开 `web` 代理肚子里的路由、分组、端点和监听四张表：

```console
[node-1]$ cat split.yaml; kubectl apply -f split.yaml; sleep 3; ./sample.sh web 500
apiVersion: networking.istio.io/v1
kind: DestinationRule                # 把 notes 背后的 Pod 按标签分成两组
metadata: {name: notes, namespace: demo}
spec:
  host: notes
  subsets:
  - {name: v1, labels: {version: v1}}
  - {name: v2, labels: {version: v2}}
---
apiVersion: networking.istio.io/v1
kind: VirtualService                 # 去 notes 的请求，九成给 v1，一成给 v2
metadata: {name: notes, namespace: demo}
spec:
  hosts: [notes]
  http:
  - route:
    - {destination: {host: notes, subset: v1}, weight: 90}
    - {destination: {host: notes, subset: v2}, weight: 10}
destinationrule.networking.istio.io/notes created
virtualservice.networking.istio.io/notes created
    460 # v1
     40 # v2
[node-1]$ /root/mesh-bin/istioctl proxy-config routes web --name 80 -o json | jq '.[].virtualHosts[] | select(.name=="notes.demo.svc.cluster.local:80") | {domains, weightedClusters: .routes[].route.weightedClusters}'; /root/mesh-bin/istioctl proxy-config clusters web --fqdn notes.demo.svc.cluster.local; /root/mesh-bin/istioctl proxy-config endpoints web | grep -E 'ENDPOINT|8080.*notes'; kubectl get endpointslice -l kubernetes.io/service-name=notes -o jsonpath='{.items[0].endpoints[*].addresses[0]}{"\n"}'
{
  "domains": [
    "notes.demo.svc.cluster.local",
    "notes.demo.svc.cluster.local.",
    "notes",
    "notes.demo.svc",
    "notes.demo",
    "203.0.113.166"
  ],
  "weightedClusters": {
    "clusters": [
      {
        "name": "outbound|80|v1|notes.demo.svc.cluster.local",
        "weight": 90
      },
      {
        "name": "outbound|80|v2|notes.demo.svc.cluster.local",
        "weight": 10
      }
    ]
  }
}
SERVICE FQDN                     PORT     SUBSET     DIRECTION     TYPE     DESTINATION RULE
notes.demo.svc.cluster.local     80       -          outbound      EDS      notes.demo
notes.demo.svc.cluster.local     80       v1         outbound      EDS      notes.demo
notes.demo.svc.cluster.local     80       v2         outbound      EDS      notes.demo
ENDPOINT                                                STATUS      OUTLIER CHECK     CLUSTER
198.51.100.137:8080                                     HEALTHY     OK                outbound|80|v1|notes.demo.svc.cluster.local
198.51.100.137:8080                                     HEALTHY     OK                outbound|80||notes.demo.svc.cluster.local
198.51.100.90:8080                                      HEALTHY     OK                outbound|80|v1|notes.demo.svc.cluster.local
198.51.100.90:8080                                      HEALTHY     OK                outbound|80||notes.demo.svc.cluster.local
198.51.100.91:8080                                      HEALTHY     OK                outbound|80|v2|notes.demo.svc.cluster.local
198.51.100.91:8080                                      HEALTHY     OK                outbound|80||notes.demo.svc.cluster.local
198.51.100.137 198.51.100.91 198.51.100.90
[node-1]$ /root/mesh-bin/istioctl proxy-config listeners web | awk 'NR==1 || /15001|15006|0.0.0.0 .* 80 /'; ...
ADDRESSES     PORT  MATCH                                                   DESTINATION
0.0.0.0       80    Trans: raw_buffer; App: http/1.1,h2c                    Route: 80
0.0.0.0       80    ALL                                                     PassthroughCluster
0.0.0.0       15001 ALL                                                     PassthroughCluster
...
0.0.0.0       15006 Trans: tls; App: TCP TLS                                InboundPassthroughCluster
...
```

500 次里 460 次去了 v1、40 次去了 v2（随机加权，不会正好 450 比 50）。普通 Service 按 Pod 个数均分，想只放 1% 的流量，得凑够 100 个 Pod。现在比例写在规则里，三个 Pod 也能这样分。

istiod 推给 Envoy 的这套动态配置协议叫 xDS，拆成五张表，不用死背全称，记住每张表回答什么问题：

| 表名 | 回答什么 | 我们写的 YAML 对应到了哪里 |
| --- | --- | --- |
| LDS | 在哪个端口接、交给哪张路由 | 15001/15006 入口，80 端口指向 80 号路由表 |
| RDS | 这个域名分给哪几组、各占多少 | `hosts: [notes]` 展开成 `domains`，`weight` 变成 90 与 10 |
| CDS | 一共有哪些后端分组 | `subsets` 变成不分组、v1、v2 三个 cluster |
| EDS | 每组现在有哪些 Pod IP | 按标签从 EndpointSlice 分出 v1 两个 IP、v2 一个 IP |
| SDS | 用哪张身份证书 | 上一课的 `spiffe://.../sa/web` |

注意 EDS 里的三个 IP，和 `EndpointSlice` 那一行完全一致。istiod 也是靠 watch 监听 API Server，和 kube-proxy 用同一个数据源。

Istio 把 YAML 翻译成 `weightedClusters` 的代码非常直白，权重为 0 的直接跳过，其余塞进加权列表：

`pilot/pkg/networking/core/route/route.go:720-746`（Istio 1.32.2）

```go
	} else {
		weighted := make([]*route.WeightedCluster_ClusterWeight, 0)
		for _, dst := range in.Route {
			if dst.Weight == 0 {
				// Ignore 0 weighted clusters if there are other clusters in the route.
				continue
			}
			destinationweight, hostname := processWeightedDestination(dst, opts, listenerPort, action)
			// ……
			weighted = append(weighted, destinationweight)
			hostnames = append(hostnames, hostname)
		}
		action.ClusterSpecifier = &route.RouteAction_WeightedClusters{
			WeightedClusters: &route.WeightedCluster{
				Clusters: weighted,
			},
		}
```

## 推送差几十毫秒，冻住一个代理会怎样

改完规则，全集群是不是同一毫秒一起切换？让 `web` 和 `web2` 不停请求 notes，中途把权重从全给 v1 切到全给 v2，再切回来，同时看 istiod 日志（均为世界时 UTC）：

```console
[node-1]$ cat weight.sh flip.sh; ./flip.sh v1 v2; ./flip.sh v2 v1
#!/bin/bash
# weight.sh <v1|v2>：改规则，把流量全部给这一组
[ $1 = v1 ] && a=100 b=0 || a=0 b=100
kubectl patch vs notes --type=json -p "[{\"op\":\"replace\",\"path\":\"/spec/http/0/route/0/weight\",\"value\":$a},{\"op\":\"replace\",\"path\":\"/spec/http/0/route/1/weight\",\"value\":$b}]"
#!/bin/bash
# flip.sh <从> <到>：两个调用方一直在请求；把流量从一个版本全部改到另一个，看各自从哪一次开始变
for p in web web2; do kubectl exec $p -c web -- sh -c 'for i in $(seq 500); do curl -s -w "%time{%H:%M:%S.%f}\n" http://notes/ | tr "\n" " "; echo; done' > $p.txt & done
sleep 2; echo "$(date -u +%T.%3N) 开始提交规则"; ./weight.sh $2 > /dev/null; echo "$(date -u +%T.%3N) API Server 收下了"; wait
for p in web web2; do echo "$p：最后一次 $1 在 $(grep $1 $p.txt | tail -1 | awk '{print $NF}' | cut -c1-12)，第一次 $2 在 $(grep $2 $p.txt | head -1 | awk '{print $NF}' | cut -c1-12)，$1 共 $(grep -c $1 $p.txt) 次，$2 共 $(grep -c $2 $p.txt) 次"; done
23:54:07.877 开始提交规则
23:54:07.996 API Server 收下了
web：最后一次 v1 在 23:54:08.094，第一次 v2 在 23:54:08.117，v1 共 174 次，v2 共 326 次
web2：最后一次 v1 在 23:54:08.086，第一次 v2 在 23:54:08.125，v1 共 167 次，v2 共 333 次
23:54:14.196 开始提交规则
23:54:14.304 API Server 收下了
web：最后一次 v2 在 23:54:14.405，第一次 v1 在 23:54:14.420，v2 共 173 次，v1 共 327 次
web2：最后一次 v2 在 23:54:14.398，第一次 v1 在 23:54:14.416，v2 共 170 次，v1 共 330 次
[node-1]$ kubectl -n istio-system logs deploy/istiod --since=60s | grep -E 'Push debounce|XDS: Pushing|RDS: PUSH' | grep -E 'notes|RDS' | cut -c1-230 | tail -8
...
2026-12-25T23:54:14.401351Z	info	ads	Push debounce stable[13] 1 for config VirtualService/demo/notes: 100.346364ms since last change, 100.346259ms since last push, forced=false
2026-12-25T23:54:14.404354Z	info	delta	RDS: PUSH for node:notes-v1-5b7b4858fd-nmq98.demo resources:4 removed:0 size:3.7kB cached:0/4
2026-12-25T23:54:14.405094Z	info	delta	RDS: PUSH for node:notes-v1-5b7b4858fd-wmr4x.demo resources:4 removed:0 size:3.7kB cached:4/4
2026-12-25T23:54:14.407453Z	info	delta	RDS: PUSH for node:web.demo resources:4 removed:0 size:3.7kB cached:4/4
2026-12-25T23:54:14.408506Z	info	delta	RDS: PUSH for node:web2.demo resources:4 removed:0 size:3.7kB cached:4/4
2026-12-25T23:54:14.408709Z	info	delta	RDS: PUSH for node:notes-v2-654545ff5b-k6zfs.demo resources:4 removed:0 size:3.7kB cached:4/4
```

API Server 在 14.304 收下规则，istiod 故意等了 100.3 毫秒（防抖）才动手，随后逐个推给 5 个代理。整个切换约 0.12 秒，两个调用方生效时刻差了 4 到 8 毫秒。

为什么等 100 毫秒？看 istiod 的防抖逻辑：一次发版可能连续改动几十个 Endpoint 和规则，安静满 100 毫秒（最多等 10 秒）再合并算一次，省下大量重复计算：

`pilot/pkg/xds/discovery.go:416-439`（Istio 1.32.2）

```go
	pushWorker := func() {
		eventDelay := time.Since(startDebounce)
		quietTime := time.Since(lastConfigUpdateTime)
		// it has been too long or quiet enough
		if eventDelay >= opts.debounceMax || quietTime >= opts.DebounceAfter {
			if req != nil {
				pushCounter++
				// ……
				free = false
				go push(req, debouncedEvents, startDebounce)
				req = nil
				debouncedEvents = 0
			}
		} else {
			timeChan = time.After(opts.DebounceAfter - quietTime)
		}
```

<strong>xDS 协议是最终一致的，提交成功只表示 API Server 收下了，不等于每个代理同一刻切换完毕。</strong>

按 Envoy 规范，推送也有固定次序：先推分组（CDS）和地址（EDS），再改路由（RDS）。自己写 YAML 时也一样，先交 `DestinationRule` 再交 `VirtualService`，顺序反了可能短暂报 503。

更极端一点：如果某个代理收不到推送会怎样？istiod 推来的配置，要先经过同一个容器里的 `pilot-agent`，再转给 Envoy。所以在 node-3 上用 `kill -STOP` 把 `web2` 的 `pilot-agent` 冻住（下面状态里的 `T` 就是暂停），把规则改成全去 v2，两边各测 50 次，最后解冻：

```console
[node-3]$ P=$(pgrep -f "pilot-agent proxy sidecar.*" | while read p; do nsenter -t $p -u hostname 2>/dev/null | grep -q "^web2$" && echo $p; done | head -1); kill -STOP $P; ps -o pid,stat,args= -p $P | cut -c1-60; echo $P > stopped
    PID STAT 
 259329 Tsl  /usr/local/bin/pilot-agent proxy sidecar --doma
[node-1]$ ./weight.sh v2; sleep 5; for p in web web2; do echo "== $p"; ./sample.sh $p 50; /root/mesh-bin/istioctl proxy-config routes $p --name 80 -o json | jq -c '.[].virtualHosts[] | select(.name=="notes.demo.svc.cluster.local:80") | .routes[].route | .cluster // [.weightedClusters.clusters[]|[.name,.weight]]'; done; /root/mesh-bin/istioctl proxy-status | cut -c1-200
virtualservice.networking.istio.io/notes patched
== web
     50 # v2
[["outbound|80|v2|notes.demo.svc.cluster.local",100]]
== web2
     50 # v1
[["outbound|80|v1|notes.demo.svc.cluster.local",100]]
NAME                               CLUSTER        ISTIOD                      VERSION     SUBSCRIBED TYPES
...
web.demo                           Kubernetes     istiod-765d585c8b-pbdpd     1.32.2      4 (CDS,LDS,EDS,RDS)
web2.demo                          Kubernetes     istiod-765d585c8b-pbdpd     1.32.2      4 (CDS,LDS,EDS,RDS)
[node-3]$ kill -CONT $(cat stopped)
[node-1]$ ./sample.sh web2 50
     50 # v2
```

规则对象已经全指向 v2，`web` 50 次全走 v2，冻住的 `web2` 却还 50 次全走旧的 v1，连 `proxy-status` 列表里都看不出异常。

只有直接查代理自己的 `proxy-config routes`，才能一眼抓出两台配置不同。解冻以后它马上追平。

除了按比例，代理看得懂 HTTP，还能按请求头分流（iptables 只见地址和端口，做不到）。给测试用户加 `x-user: tester` 去 v2，其他人去 v1：

```console
[node-1]$ cat tester.yaml; kubectl apply -f tester.yaml; sleep 3; echo 普通人; ./sample.sh web 50; echo 测试的人; ./sample.sh web 50 -H x-user:tester
apiVersion: networking.istio.io/v1
kind: VirtualService
metadata: {name: notes, namespace: demo}
spec:
  hosts: [notes]
  http:
  - match: [{headers: {x-user: {exact: tester}}}]      # 测试的人全去 v2
    route: [{destination: {host: notes, subset: v2}}]
  - route: [{destination: {host: notes, subset: v1}}]  # 其他人全去 v1
virtualservice.networking.istio.io/notes configured
普通人
     50 # v1
测试的人
     50 # v2
```

## 重试怎样把 1 变成 12，以及把坏实例请出去

代理还能替业务做重试和踢出坏实例。先看重试的副作用：我们起一个故意坏掉的 Pod `bad`（数据目录指向不存在的 `/nowhere`，每次 POST 必回 500）和一个正常的 `good`，给 `bad` 配上代理重试 `attempts: 3, retryOn: 5xx`，这里的 3 是失败以后最多再试 3 次，不算第一次。

先猜一下：用户点击一次发起 POST，客户端 curl 带着 `--retry 2`（发 1 次加最多重 2 次），web 侧代理又配了 `attempts: 3, retryOn: 5xx`。后端 `bad` 一共会收到几次 POST？

1. 3 次，以客户端重试次数为准
2. 6 次，客户端 2 次加上代理 3 次再加首次
3. 12 次，客户端的 3 次尝试里，每一次都会被代理再放大成 4 次

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

重试在多层叠加时是乘法不是加法。curl 发 1 次加重试 2 次共 3 次，每次到代理又变成 1 次加重试 3 次共 4 次，3 乘 4 等于 12 次。

</details>

用实测验证这个算式：

```console
[node-1]$ kubectl exec web -c web -- curl -s -o /dev/null -w "%{http_code}\n" -d x http://bad/; sleep 2; echo "web 的代理记下 $(kubectl logs web -c istio-proxy | grep -c "POST / .*bad")"; kubectl logs bad -c istio-proxy | grep "POST /" | sed -E "s/ \"-\" \"curl[^\"]*\"//" | cut -c1-200
500
web 的代理记下 1
[2026-12-25T23:54:48.642Z] "POST / HTTP/1.1" 500 - via_upstream - "-" 1 51 1 0 "d7bcaf68-fe27-4e49-b125-a1657de885ea" "bad" "198.51.100.22:8080" inbound|8080|| 127.0.0.6:52406 198.51.100.22:8080 198.5
[2026-12-25T23:54:48.660Z] "POST / HTTP/1.1" 500 - via_upstream - "-" 1 51 0 0 "d7bcaf68-fe27-4e49-b125-a1657de885ea" "bad" "198.51.100.22:8080" inbound|8080|| 127.0.0.6:52406 198.51.100.22:8080 198.5
[2026-12-25T23:54:48.668Z] "POST / HTTP/1.1" 500 - via_upstream - "-" 1 51 0 0 "d7bcaf68-fe27-4e49-b125-a1657de885ea" "bad" "198.51.100.22:8080" inbound|8080|| 127.0.0.6:52406 198.51.100.22:8080 198.5
[2026-12-25T23:54:48.695Z] "POST / HTTP/1.1" 500 - via_upstream - "-" 1 51 0 0 "d7bcaf68-fe27-4e49-b125-a1657de885ea" "bad" "198.51.100.22:8080" inbound|8080|| 127.0.0.6:52406 198.51.100.22:8080 198.5
[node-1]$ B=$(kubectl logs bad -c istio-proxy | grep -c "POST /"); kubectl exec web -c web -- curl -s -o /dev/null -w "%{http_code}，curl 自己又重试了 %{num_retries} 次\n" --retry 2 --retry-delay 1 -d x http://bad/; sleep 2; echo "bad 又挨了 $(( $(kubectl logs bad -c istio-proxy | grep -c "POST /") - B )) 次"
500，curl 自己又重试了 2 次
bad 又挨了 12 次
```

客户端不重试时，web 日志只记 1 行，bad 已经挨了 4 次（同编号 `d7bcaf68-...`）；加上 `curl --retry 2`，bad 瞬间挨了 12 次。

如果下游原本就是因为过载才吐 500，这种乘法放大只会把它压垮，这就是重试风暴。

而且对 POST 这类写请求，盲目重试 5xx 还可能把已落盘的写入再写一遍。稳妥做法是只在一层重试、次数要少、且只对未发出的错误（如连接失败）重试。

那如果后端一好一坏（Service `mix` 同时选了 `good` 和 `bad`），怎样不把流量继续往坏实例上撞？用 `DestinationRule` 的 `outlierDetection`（异常点驱逐）：连续 3 次 5xx 就先请出去 10 秒（注：Istio 完整熔断还包括连接池上限限制，本课未实测连接池部分）：

```console
[node-1]$ cat persec.sh; echo 没有规则; ./persec.sh 24; cat eject.yaml; kubectl apply -f eject.yaml; sleep 3; ./persec.sh 160
#!/bin/bash
# persec.sh <次数>：每 0.25 秒写一条笔记到 mix，按秒汇总状态码。时间是 UTC
kubectl exec web -c web -- sh -c "for i in \$(seq $1); do curl -s -o /dev/null -w '%time{%H:%M:%S} %{http_code}\n' -d x http://mix/; sleep 0.25; done" | awk '{if($1!=t){if(t)print t, l; t=$1; l=""} l=l" "$2} END{print t, l}'
没有规则
23:54:56  200
23:54:57  500 500 200
23:54:58  200 500 200 200
...
apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata: {name: mix, namespace: demo}
spec:
  host: mix
  trafficPolicy:
    outlierDetection: {consecutive5xxErrors: 3, interval: 1s, baseEjectionTime: 10s, maxEjectionPercent: 100}
destinationrule.networking.istio.io/mix created
23:55:06  200 200
23:55:07  200 200 200 200
23:55:08  500 500 500 200
23:55:09  200 200 200
...
23:55:18  200 200 200
23:55:19  200 200 200 500
23:55:20  200 500 200 500
23:55:21  200 200 200 200
...
23:55:41  200 200 200 200
23:55:42  200 500 200
23:55:43  500 200 200 200
23:55:44  200 500 200 200
23:55:45  200 200 200 200
...
[node-1]$ /root/mesh-bin/istioctl proxy-config endpoints web --cluster 'outbound|80||mix.demo.svc.cluster.local'; kubectl get endpointslice -l kubernetes.io/service-name=mix -o json | jq -c '.items[].endpoints[] | [.targetRef.name, .conditions.ready]'
ENDPOINT               STATUS      OUTLIER CHECK     CLUSTER
198.51.100.22:8080     HEALTHY     FAILED            outbound|80||mix.demo.svc.cluster.local
198.51.100.93:8080     HEALTHY     OK                outbound|80||mix.demo.svc.cluster.local
["good",true]
["bad",true]
```

没规则时一半请求失败。加上规则后，23:55:08 凑齐 3 个 500 就立刻清净，约 11 秒后（55:19）放回来试探，还是坏的，于是再次请出去约 22 秒（直到 55:42）。

驱逐时长是基准时间乘以连续被踢次数（表现正常后会减回来），并非每次固定翻倍。到没到期，代理按 `interval` 每秒查一次，所以实际会比 10 秒、20 秒多出一点。每次放回试探也要牺牲几个请求。

看最后几行：Kubernetes 的 `EndpointSlice` 里 `bad` 仍是 `true`（探针没坏），只有 `web` 代理本地把它标成了 `FAILED`，既不写回集群也不通知别的代理。

把规则推送、1 变 12 的重试放大，以及坏实例被请出又放回的过程放进图里看。依次切上面三个场景，每个场景都按「下一步」走到头，留意推送时的毫秒差、重试怎样逐层翻倍，以及坏实例怎样从可用名单里移进移出：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/mesh-control)

## 控制面停了，还剩什么、没了什么

把分流换回 90 比 10，然后把 `istiod` 缩成 0 份。接着连做四件事：测存量请求、尝试改规则、删掉一个 `notes-v1` Pod 再连发 60 次请求统计耗时，最后把 `istiod` 拉回来：

```console
[node-1]$ kubectl apply -f split.yaml; sleep 3; kubectl -n istio-system scale deploy istiod --replicas=0; kubectl -n istio-system wait --for=delete pod -l app=istiod --timeout=60s; ./sample.sh web 200
destinationrule.networking.istio.io/notes unchanged
virtualservice.networking.istio.io/notes configured
deployment.apps/istiod scaled
pod/istiod-765d585c8b-pbdpd condition met
    187 # v1
     13 # v2
[node-1]$ ./weight.sh v2; sleep 5; ./sample.sh web 100
Error from server (InternalError): Internal error occurred: failed calling webhook "validation.istio.io": failed to call webhook: Post "https://istiod.istio-system.svc:443/validate?timeout=10s": dial tcp 203.0.113.72:443: connect: connection refused
     92 # v1
      8 # v2
[node-1]$ kubectl delete $(kubectl get pod -l app=notes,version=v1 -o name | head -1); sleep 4; kubectl get deploy notes-v1; kubectl get events --field-selector reason=FailedCreate -o custom-columns=内容:.message | tail -1; cat slow.sh; ./slow.sh 60
pod "notes-v1-5b7b4858fd-nmq98" deleted from demo namespace
NAME       READY   UP-TO-DATE   AVAILABLE   AGE
notes-v1   1/2     1            1           2m32s
Error creating: Internal error occurred: failed calling webhook "namespace.sidecar-injector.istio.io": failed to call webhook: Post "https://istiod.istio-system.svc:443/inject?timeout=10s": dial tcp 203.0.113.72:443: connect: connection refused
#!/bin/bash
# slow.sh <次数>：连着请求 notes，按状态码和快慢数一数
kubectl exec web -c web -- sh -c "for i in \$(seq $1); do curl -s -o /dev/null -w '%{http_code} %{time_total}\n' http://notes/; done" | awk '{k=$1 ($2<0.5?" 半秒以内":" 半秒以上"); n[k]++; if($2>m)m=$2} END{for(k in n)print "  " n[k] " 次 " k; print "  最慢 " m " 秒"}'
  24 次 200 半秒以上
  36 次 200 半秒以内
  最慢 10.028283 秒
[node-1]$ kubectl -n istio-system scale deploy istiod --replicas=1; kubectl -n istio-system rollout status deploy istiod | tail -1; sleep 8; ./sample.sh web 100; kubectl rollout status deploy notes-v1 --timeout=60s | tail -1
deployment.apps/istiod scaled
deployment "istiod" successfully rolled out
     89 # v1
     11 # v2
deployment "notes-v1" successfully rolled out
```

这份结果千万不能只记前半句「控制面停了流量照走」，一定要把两栏合起来看：

| 还在 | 已经坏了 |
| --- | --- |
| 存量请求照走，仍按 90 比 10 分流 | 规则改不了：校验 Webhook `validation.istio.io` 连不上 |
| mTLS 加密和重试照常，因配置已在代理手里 | 新 Pod 全建不出来：注入 Webhook `failurePolicy: Fail` 挡住所有新建 |
| 证书未过期前存量连接仍通 | 端点名单停在旧快照：删掉的 v1 Pod 仍留在代理 EDS 里 |

最隐蔽的是第三行。<strong>删掉一个 v1 Pod 后，60 次请求全是 200，可其中 24 次超过半秒，最慢拖到 10 秒。</strong>

死掉的 Pod IP 还留在代理的旧名单里，每次抽到它都要先等连接失败甚至等满 10 秒超时，再靠默认重试换到活 Pod 上。状态码全 200，不代表系统没在流血。

如果控制面停得再久、超过证书默认 24 小时有效期，旧证续不上，存量加密流量也会断（按上一课换证机制推论，本课未实测）。多副本 istiod 切换同样未实测，生产至少应跨节点部署两份。

## 换 Gateway API、按身份放行与何时不用网格

规则不一定非要写 Istio 专有的 `VirtualService`。删掉旧规则，换成从集群外进来那一课见过的标准 `HTTPRoute`（Gateway API 用 v1.6.1，这是 Istio 1.32 支持表里写的版本），只是把 `parentRefs` 从网关换成 `Service notes`，再给 v1、v2 各建一个 Service：

```console
[node-1]$ kubectl delete vs notes; kubectl delete dr notes; cat route.yaml; kubectl apply -f route.yaml; sleep 4; kubectl get httproute notes -o json | jq -c '.status.parents[] | {controllerName, conditions: [.conditions[] | .type + "=" + .status]}'; ./sample.sh web 500; /root/mesh-bin/istioctl proxy-config routes web --name 80 -o json | jq -c '.[].virtualHosts[] | select(.name|startswith("notes.demo")) | .routes[].route.weightedClusters.clusters'
virtualservice.networking.istio.io "notes" deleted from demo namespace
destinationrule.networking.istio.io "notes" deleted from demo namespace
apiVersion: v1
kind: Service
metadata: {name: notes-v1, namespace: demo}
spec: {selector: {app: notes, version: v1}, ports: [{name: http, port: 80, targetPort: 8080}]}
---
apiVersion: v1
kind: Service
metadata: {name: notes-v2, namespace: demo}
spec: {selector: {app: notes, version: v2}, ports: [{name: http, port: 80, targetPort: 8080}]}
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: {name: notes, namespace: demo}
spec:
  parentRefs: [{group: "", kind: Service, name: notes, port: 80}]   # 挂在 Service 上，不是挂在入口上
  rules:
  - backendRefs:
    - {name: notes-v1, port: 80, weight: 90}
    - {name: notes-v2, port: 80, weight: 10}
service/notes-v1 created
service/notes-v2 created
httproute.gateway.networking.k8s.io/notes created
{"controllerName":"istio.io/gateway-controller","conditions":["Accepted=True","ResolvedRefs=True"]}
    446 # v1
     54 # v2
[{"name":"outbound|80||notes-v1.demo.svc.cluster.local","weight":90},{"name":"outbound|80||notes-v2.demo.svc.cluster.local","weight":10}]
```

代理收到的 `weightedClusters` 还是 90 比 10，实测 446 比 54。换的是不绑定具体产品的标准写法，底层推送的配置没有变。

上一课每个代理拿到了 SPIFFE 身份证书，现在派上用场：写一条 `AuthorizationPolicy`，只放行 `sa/web` 的 `GET`，不许写、也不许 `web2` 进。提交后每隔半秒发 10 次 POST 看生效速度，再让两边各试读和写：

```console
[node-1]$ cat allow.yaml spread.sh try.sh; ./spread.sh; ./try.sh; kubectl exec web2 -c web -- curl -s http://notes/; echo
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata: {name: notes, namespace: demo}
spec:
  selector: {matchLabels: {app: notes}}
  action: ALLOW
  rules: [{from: [{source: {principals: [cluster.local/ns/demo/sa/web]}}], to: [{operation: {methods: [GET]}}]}]
...
23:59:01.1 提交策略
authorizationpolicy.security.istio.io/notes created
23:59:01.3  7 200 3 403 
23:59:02.1  10 403 
...
web GET： 20 200 
web POST： 20 403 
web2 GET： 20 403 
web2 POST： 20 403 
RBAC: access denied
```

结果完全符合规则，拒绝由 notes 侧代理拦在门外，notes 进程根本没收到请求。最后那句 `RBAC: access denied` 也是代理答的，和 API Server 的 RBAC 没有关系。

留意 01.3 秒那一行：刚提交完的 10 次 POST 里还有 7 次得了 200，不到 1 秒才全变 403。安全策略同样是推送、同样最终一致；它按身份与 HTTP 方法拦，网络策略按 Pod 与端口拦，两者互补。

走完两课网格，最后冷静算一笔「什么时候不需要网格」的账：

- 服务只有几个且语言统一：公共库写超时和重试更轻。
- 只想加密链路：先看 CNI 节点加密，或上一课提到的 Ambient 模式仅启用 ztunnel（无七层代理）。
- 只想入口灰度：入口网关就能按比例或请求头分流，不必给内部每个 Pod 塞 Sidecar。
- 没有人长期养得起：几十 MB 内存乘以 Pod 总数，外加控制面 Webhook 的故障面，都要团队背起来。

只有多团队、多语言、服务网状互调，且明确需要统一 mTLS 和按身份细粒度授权时，服务网格才值回票价。

## 总结

网格控制面不经过一字节业务流量，只是把规则与 EndpointSlice 经 100 毫秒防抖后，翻译成五张 xDS 表推给代理。规则和安全策略都只保证最终一致，排查部分调用方异常时必须直查代理手里的配置。

代理带来的治理能力也是双刃剑：重试叠加会把 1 次变成 12 次，异常点驱逐只保存在单代理本地，控制面停摆会挡住所有新 Pod 并在「全 200」的假象下把请求拖慢到 10 秒。

两课网格收紧了网络边界，可业务容器和代理底层跑的依然是同一台宿主机的 Linux 内核。如果节点要跑不可信代码，能不能把「共用内核」这道底线本身再加厚一层？下一课，我们看 gVisor 和 Kata。

## 换个地方想一想

线上 `istiod` 因为配置错误崩溃重启，持续停摆了 3 分钟。期间监控显示某核心服务 HTTP 返回码仍是 100% 的 200，但 P99 延迟从 20 毫秒飙到了 10 秒，扩容时新 Pod 一个也建不出来，事件里全是 `FailedCreate`。同时解释这两个现象的原因是？

1. istiod 停摆导致所有 Envoy 代理断开长连接并开始轮询 DNS
2. 注入 Webhook 依赖 istiod 且 `failurePolicy: Fail`，因此新 Pod 建不出来；同时期间有老后端 Pod 退出，因没有新 EDS 推送，调用方代理仍把部分请求打向已消失的 IP，等超时后再重试活节点，所以状态码仍是 200 但延迟飙升
3. 证书在 3 分钟内全部过期，触发了全集群重新握手

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

istiod 既是变更注入 Webhook 的后端（挂了直接挡住新 Pod 创建），也是 xDS 端点名单的推送源（挂了已删 Pod 会滞留在代理本地名单里）。打到死 IP 后靠默认重试换活节点才保住了 200，代价就是单次最长等到连接超时。默认证书有效期 24 小时，3 分钟不会过期。

</details>

## 来源

2026-12-26 实测，Kubernetes v1.34.10，Istio 1.32.2，Gateway API CRD v1.6.1 标准版。全部命令取自同一次会话，次序与课文一致；连接池上限熔断、多副本 istiod 切换与控制面停机超过证书有效期未实测，Ambient 分层仅有文档依据，正文已标明。实验集群已使用文档网段，未做地址替换。源码引自 Istio 1.32.2，省略处用「// ……」标出。

- [Envoy xDS REST and gRPC Protocol](<https://www.envoyproxy.io/docs/envoy/v1.40.2/api-docs/xds_protocol>)：xDS 五类资源与最终一致推送顺序
- [Istio Traffic Management Best Practices](<https://istio.io/v1.32/docs/ops/best-practices/traffic-management/>)：先提交分组再提交路由等避免短暂 503 的实践
- [Istio VirtualService Reference](<https://istio.io/v1.32/docs/reference/config/networking/virtual-service/>)：权重分流、请求头匹配与重试配置
- [Istio DestinationRule Reference](<https://istio.io/v1.32/docs/reference/config/networking/destination-rule/>)：subsets 分组与 outlierDetection 异常点驱逐参数
- [Istio Architecture](<https://istio.io/v1.32/docs/ops/deployment/architecture/>)：istiod 控制面与数据面职责分工
- [Gateway API Service Mesh Overview](<https://gateway-api.sigs.k8s.io/docs/mesh/mesh-overview/>)：HTTPRoute 挂载到 Service 的网格用法
- [Istio Supported Releases](<https://istio.io/latest/docs/releases/supported-releases/>)：Istio 1.32 支持的 Kubernetes 与 Gateway API 版本
- [Istio 1.32.2 discovery.go](<https://github.com/istio/istio/blob/1.32.2/pilot/pkg/xds/discovery.go#L416-L439>)：istiod 推送防抖（100 毫秒安静期与 10 秒上限）
- [Istio 1.32.2 tuning.go](<https://github.com/istio/istio/blob/1.32.2/pilot/pkg/features/tuning.go#L77-L93>)：PILOT\_DEBOUNCE\_AFTER 与 PILOT\_DEBOUNCE\_MAX 默认值
- [Istio 1.32.2 route.go](<https://github.com/istio/istio/blob/1.32.2/pilot/pkg/networking/core/route/route.go#L720-L746>)：权重为 0 跳过与构建 Envoy weightedClusters

上一篇：[服务网格：Sidecar 怎样接管流量](mesh-dataplane.md) · 下一篇：[更硬的边界：gVisor 与 Kata](secure-runtime.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
