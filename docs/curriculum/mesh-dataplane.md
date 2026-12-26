# 服务网格：Sidecar 怎样接管流量

第九部分 扩展 Kubernetes

集群里有几十个用不同语言写的服务，都要加上加密、重试和调用日志，挨个改业务代码根本改不动。这一课先用真正的 Envoy 和两条 iptables 规则亲手把流量拐进代理，再装上 Istio 核对它是不是做的同一件事，把三段连接、双向加密、证书轮换和启动次序的账算清楚。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/mesh-dataplane) · 约 36 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课的 Operator 解决的是控制面扩展：让集群学会管一种新对象。应用真正跑起来以后，还有另一类重复劳动藏在流量里。

假设集群里有二十个服务，用三种语言写成。要让它们之间全部加密、失败时按统一规矩重试、还能记录谁调了谁，就得给每种语言各写一套库，再把二十个服务全改一遍。

服务网格换了一个思路：这些事都发生在连接上，不如在每个 Pod 旁边放一个代理容器，业务代码一行不改，把进出流量全交代理处理。这种紧挨着业务容器跑在同一个 Pod 里的代理，叫 Sidecar。

## 两条规则，把明文流量拐进代理

先不装任何网格框架，在 node-3 上亲手复现一次。脚本 `space.sh` 建出 `web`（192.0.2.101）和 `notes`（192.0.2.102）两个网络空间，用一根 veth 直连，在 notes 里跑起我们熟悉的 notes 程序。

先看没有代理时，网线上的包是什么样：

```console
[node-3]$ cat space.sh; ./space.sh up; ip -n web -br addr; ip -n notes -br addr; ss -N notes -ltnp | tail -1
#!/bin/bash
# space.sh up|down：两个网络空间 web 与 notes，一根网线直连；notes 里跑着 notes 程序
M=/var/tmp/mesh-lab
if [ "$1" = down ]; then for n in web notes; do for p in $(ip netns pids $n 2>/dev/null); do kill -9 $p; done; ip netns del $n 2>/dev/null; done; rm -rf $M; exit; fi
mkdir -p $M && chmod 777 $M; cp -n /root/notes/bin/notes-v2 $M/notes; cp -n /root/mesh-bin/envoy $M/envoy; chmod 755 $M/notes $M/envoy
ip netns add web; ip netns add notes; ip link add v-web netns web type veth peer name v-notes netns notes
ip -n web addr add 192.0.2.101/24 dev v-web; ip -n notes addr add 192.0.2.102/24 dev v-notes
for n in web notes; do ip -n $n link set lo up; ip -n $n link set v-$n up; done
cd $M; export NOTES_DIR=$M NOTES_TITLE=notes
setsid ip netns exec notes setpriv --reuid=1000 --regid=1000 --clear-groups ./notes > app.log 2>&1 < /dev/null &
sleep 2
lo               UNKNOWN        127.0.0.1/8 
v-web@if2        UP             192.0.2.101/24 
lo               UNKNOWN        127.0.0.1/8 
v-notes@if2      UP             192.0.2.102/24 
LISTEN 0      4096         0.0.0.0:8080      0.0.0.0:*    users:(("notes",pid=267850,fd=3))
[node-3]$ (timeout 3 ip netns exec notes tcpdump -nn -A -l -i v-notes "tcp port 8080 and tcp[((tcp[12] & 0xf0) >> 2):4] != 0" 2>/dev/null | cut -c1-110 > cap.txt &); sleep 1; ip netns exec web curl -s -d 'buy milk' http://192.0.2.102:8080/; ip netns exec web curl -s http://192.0.2.102:8080/; sleep 3; cat cap.txt
# notes
buy milk
07:59:58.411055 IP 192.0.2.101.35580 > 192.0.2.102.8080: Flags [P.], seq 1118967454:1118967611, ack 3616021037
...
...V.3..POST / HTTP/1.1
Host: 192.0.2.102:8080
User-Agent: curl/7.76.1
Accept: */*
Content-Length: 8
Content-Type: application/x-www-form-urlencoded

buy milk
...
```

网线上清清楚楚全是明文，`buy milk` 谁在路上截一包都能看见。

接着在两边各起一个真正的 Envoy 代理（1.40.2）：web 侧监听 15001 端口管出站，notes 侧监听 15006 端口管入站并转给本机 8080。两个代理都用 1337 号用户来跑，后面要靠这个号把它们认出来。web 侧开了一个 `original_dst` 过滤器，接住连接后向内核问「它原来想去哪」。

此时代理只是坐在一旁，流量还不经过它。现在往两边的 nat 表各加一条 iptables 规则，再发一次同样的 curl，并看代理日志和连接跟踪表：

```console
[node-3]$ ip netns exec web iptables -t nat -A OUTPUT -p tcp -m owner ! --uid-owner 1337 -j REDIRECT --to-ports 15001; ip netns exec notes iptables -t nat -A PREROUTING -p tcp -j REDIRECT --to-ports 15006; ip netns exec web iptables -t nat -S OUTPUT; ip netns exec notes iptables -t nat -S PREROUTING
-P OUTPUT ACCEPT
-A OUTPUT -p tcp -m owner ! --uid-owner 1337 -j REDIRECT --to-ports 15001
-P PREROUTING ACCEPT
-A PREROUTING -p tcp -j REDIRECT --to-ports 15006
[node-3]$ ip netns exec web curl -sv http://192.0.2.102:8080/ 2>&1 | grep -vE "^\* (Request|Using|shutting|Conn)|^[{}]"; cat /var/tmp/mesh-lab/web.log /var/tmp/mesh-lab/notes.log
*   Trying 192.0.2.102:8080...
> GET / HTTP/1.1
> Host: 192.0.2.102:8080
> User-Agent: curl/7.76.1
> Accept: */*
> 
* Mark bundle as not supporting multiuse
< HTTP/1.1 200 OK
< x-served-by: node-3
< date: Sat, 26 Dec 2026 00:00:08 GMT
< content-length: 17
< content-type: text/plain; charset=utf-8
< x-envoy-upstream-service-time: 1
< server: envoy
< 
# notes
buy milk
00:00:08.140 outbound GET 200 from=192.0.2.101:41896 original_dst=192.0.2.102:8080 to=192.0.2.102:8080 3ms
00:00:08.142 inbound  GET 200 from=192.0.2.101:41910 peer=- to=127.0.0.1:8080 1ms
[node-3]$ ip netns exec web conntrack -L -p tcp --dport 8080 2>/dev/null | tail -3
tcp      6 119 TIME_WAIT src=192.0.2.101 dst=192.0.2.102 sport=41896 dport=8080 src=127.0.0.1 dst=192.0.2.101 sport=15001 dport=41896 [ASSURED] mark=0 use=1
tcp      6 431999 ESTABLISHED src=192.0.2.101 dst=192.0.2.102 sport=41910 dport=8080 src=192.0.2.102 dst=192.0.2.101 sport=8080 dport=41910 [ASSURED] mark=0 use=1
```

curl 一个字没改，打印的仍是 `Trying 192.0.2.102:8080`，完全不知道自己拐了弯。可响应头里多出了 `server: envoy`，两边代理日志也各记了一笔方法、状态码和耗时。

先看 web 侧那条。`-m owner` 是按发包的用户来挑，前面加感叹号表示取反，整条的意思是：只要不是 1337 号用户发出的 TCP，都拐到本机 15001。

这两条 `REDIRECT` 规则，本质就是第四部分和 Service 那一课讲过的改目的地址，只是改到了本机自己身上。

代理接住连接时目的地址已经变成 15001，怎么知道 `original_dst` 是 `192.0.2.102:8080`？答案就在连接跟踪表里：第一条去向是 192.0.2.102:8080，回向却是 127.0.0.1:15001。第二条是代理自己往外连的，它就是 1337 号，没有被拐弯，所以两个方向的地址对得上。

代理调用 `getsockopt` 查 `SO_ORIGINAL_DST`，内核就去连接跟踪表把原始方向的目的地抄给它：

`net/netfilter/nf_conntrack_proto.c:269-279`（Linux v5.14）

```c
	h = nf_conntrack_find_get(sock_net(sk), &nf_ct_zone_dflt, &tuple);
	if (h) {
		struct sockaddr_in sin;
		struct nf_conn *ct = nf_ct_tuplehash_to_ctrack(h);

		sin.sin_family = AF_INET;
		sin.sin_port = ct->tuplehash[IP_CT_DIR_ORIGINAL]
			.tuple.dst.u.tcp.port;
		sin.sin_addr.s_addr = ct->tuplehash[IP_CT_DIR_ORIGINAL]
			.tuple.dst.u3.ip;
		memset(sin.sin_zero, 0, sizeof(sin.sin_zero));
```

先猜一下：回头看 web 侧那条规则里的 `! --uid-owner 1337`。如果忘了写这条例外，发一次 curl 会怎样？

1. 代理把请求正常发出去，只是日志里少了调用方地址
2. 代理替 curl 往外连的新连接又被拐回 15001，形成自己连自己的死循环
3. iptables 直接拒绝加载这条规则

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

代理发出去的连接也是本机 OUTPUT 链上的 TCP，不按用户号放行，内核就会把它再次 REDIRECT 回 15001，代理以为来了新请求继续外连，瞬间堆满回环连接。

</details>

去掉例外试一下，限时 2 秒看连接数：

```console
[node-3]$ cat loop.sh; ./loop.sh
#!/bin/bash
# 去掉「放过代理自己」的那条例外，发一个请求，看 2 秒里发生了什么
M=/var/tmp/mesh-lab; $HOME/mesh-dataplane/proxy.sh web > /dev/null                # 换一个新的代理进程，免得它沿用之前连好的连接
ip netns exec web iptables -t nat -F OUTPUT
ip netns exec web iptables -t nat -A OUTPUT -p tcp -j REDIRECT --to-ports 15001
ip netns exec web timeout 2 curl -s -o /dev/null -w '%{http_code}\n' http://192.0.2.102:8080/; echo "curl 退出码 $?"
echo "代理自己连自己的连接数 $(ss -N web -tnp state established | grep -c envoy)"
ip netns exec web iptables -t nat -L OUTPUT -v -n | tail -1
curl 退出码 124
代理自己连自己的连接数 830
  580 34800 REDIRECT   tcp  --  *      *       0.0.0.0/0            0.0.0.0/0            redir ports 15001
```

2 秒里数出 830 个属于代理的连接端点。自己连自己的连接，两头都在这台机器上，各占一行，所以大约是 415 条。最后一行的 580，是新连接被这条规则拐回来的次数，比前一个数晚看了一眼，还算上了没建成的。

curl 等满 2 秒退出（124），请求根本没出这台机器。所以代理必须用一个独立用户号（Istio 约定 1337），规则才能分清谁的包要拐、谁的包要放。

## 不改应用，加上双向加密与身份

重建干净的两个空间，给 web、notes 和假冒者 thief 各签一张证书。证书里有一栏专门登记持有者是谁，叫 SAN，平时写域名。这里写的是一串身份名：`spiffe://atlas.example/ns/demo/sa/web`。

SPIFFE 是给服务起身份名的一套统一格式。这一串分三段：`atlas.example` 是由谁担保，`demo` 是哪个命名空间，`web` 是哪个 ServiceAccount。Pod 的地址随时会换，这个名字不会。

给两个 Envoy 换上带 TLS 的配置，要求双方互相验证书且只认对方身份，再抓包看：

```console
[node-3]$ (timeout 3 ip netns exec notes tcpdump -nn -A -l -i v-notes "tcp port 8080 and tcp[((tcp[12] & 0xf0) >> 2):4] != 0" 2>/dev/null | cut -c1-110 > cap.txt &); sleep 1; ip netns exec web curl -s http://192.0.2.102:8080/; sleep 3; cat cap.txt | head -12; grep -c milk cap.txt; tail -1 /var/tmp/mesh-lab/notes.log
# notes
buy milk
08:00:29.161593 IP 192.0.2.101.40092 > 192.0.2.102.8080: Flags [P.], seq 3105127694:3105127824, ack 767523328,
...
..atlas0...261226000022Z..261227000022Z0.0.."0..	*.H.............0..
...
Z..]...Py....I0.Q4O.i......y0w05..U......+0).'spiffe://atlas.example/ns/demo/sa/notes0...U.......+...I..O_..@.
...
0
00:00:29.165 inbound  GET 200 from=192.0.2.101:40092 peer=spiffe://atlas.example/ns/demo/sa/web to=127.0.0.1:8080 1ms
```

应用和 curl 都没动，网线上 `milk` 出现 0 次，只剩握手时亮出的证书名和密文。notes 日志里的 `peer` 从 `-` 变成了 `spiffe://atlas.example/ns/demo/sa/web`。

从集群外进来那一课的 HTTPS 只有服务端亮证件；这里两边都亮证件、互相查身份，叫双向 TLS，简称 mTLS。那一课留下过一段缺口：TLS 在入口就解开，后面走的是明文。集群内部这一段，现在有了补法。

现在切到 1337 号用户绕开本侧代理，试四次直连 notes：明文、不带证书、带同一个 CA 签给 thief 的证书、带 web 的证书：

```console
[node-3]$ R="ip netns exec web setpriv --reuid=1337 --regid=1337 --clear-groups"; cd /var/tmp/mesh-lab; $R curl -s http://192.0.2.102:8080/; echo "明文直连，curl 退出码 $?"; $R curl -s --cacert ca.crt -k https://192.0.2.102:8080/; echo "不带证书，退出码 $?"; $R curl -s -k --cert thief.crt --key thief.key https://192.0.2.102:8080/; echo "同一个 CA 签的 thief，退出码 $?"; $R curl -s -k --cert web.crt --key web.key https://192.0.2.102:8080/; echo "web 的证书，退出码 $?"
明文直连，curl 退出码 52
不带证书，退出码 55
同一个 CA 签的 thief，退出码 56
# notes
buy milk
web 的证书，退出码 0
```

前三种全被拒，连同一个 CA 签的 thief 也过不去，只有亮出 web 证件才行。

顺便也露出一个边界：能拿到 1337 用户或网络管理权限的进程能绕开本侧代理。所以网格不能替代网络策略那一课讲的 NetworkPolicy，两者各管各的。

那多走两个代理要付多少账？在同一条连接上连续发 3000 次请求，按 mTLS、不加密代理、直连三种状态各测一遍，并看两个 Envoy 占多少内存：

```console
[node-3]$ cat lat.py; echo 经过两个代理加 mTLS; ip netns exec web python3 lat.py 192.0.2.102 3000; ./proxy.sh web > /dev/null; ./proxy.sh notes > /dev/null; echo 经过两个代理，不加密; ip netns exec web python3 lat.py 192.0.2.102 3000; ip netns exec web iptables -t nat -F; ip netns exec notes iptables -t nat -F; echo 直连; ip netns exec web python3 lat.py 192.0.2.102 3000; ps -o rss=,args= -C envoy | grep -v bash | cut -c1-90
# lat.py <地址> <次数>：同一条连接上一个接一个地请求，看每次多久
import http.client, statistics, sys, time
c = http.client.HTTPConnection(sys.argv[1], 8080); t = []
for i in range(int(sys.argv[2]) + 200):
    a = time.perf_counter(); c.request("GET", "/"); c.getresponse().read(); t.append((time.perf_counter() - a) * 1e6)
t = sorted(t[200:]); print(f"{len(t)} 次：中位数 {statistics.median(t):.0f} 微秒，p99 {t[int(len(t)*.99)]:.0f} 微秒")
经过两个代理加 mTLS
3000 次：中位数 884 微秒，p99 1165 微秒
经过两个代理，不加密
3000 次：中位数 847 微秒，p99 1015 微秒
直连
3000 次：中位数 259 微秒，p99 387 微秒
69772 /var/tmp/mesh-lab/envoy -c /var/tmp/mesh-lab/web.yaml --use-dynamic-base-id --concur
70068 /var/tmp/mesh-lab/envoy -c /var/tmp/mesh-lab/notes.yaml --use-dynamic-base-id --conc
```

这是虚拟机内的同机对比，重点看差值：经过两个代理比直连多了约 0.6 毫秒，加密本身只占几十微秒，因为握手只在建连接时做一次。

慢在多进出两趟代理，不在加密。最后两行的第一列是内存，单位 KB，每个代理约占 70 MB。

如果 web 侧的代理突然死了，流量会自动退回直连吗？杀掉它试一次：

```console
[node-3]$ ip netns exec web iptables -t nat -A OUTPUT -p tcp -m owner ! --uid-owner 1337 -j REDIRECT --to-ports 15001; pkill -9 -f "[e]nvoy -c /var/tmp/mesh-lab/web.yaml"; sleep 0.5; ip netns exec web curl -sv http://192.0.2.102:8080/ 2>&1 | head -4; ip netns exec web ping -c1 -W1 192.0.2.102 | sed -n 2p
*   Trying 192.0.2.102:8080...
* connect to 192.0.2.102 port 8080 failed: Connection refused
* Failed to connect to 192.0.2.102 port 8080: Connection refused
* Closing connection 0
64 bytes from 192.0.2.102: icmp_seq=1 ttl=64 time=0.093 ms
```

不会。iptables 规则还在，TCP 照样拐给已经空了的 15001，报 `Connection refused`，很容易误以为是 notes 挂了。

而 `ping` 走 ICMP 不受规则管，照样通。排查网格故障时，ping 得通说明不了任何问题。

## 换成 Istio，做的是不是同一件事

手工拆掉了，现在到集群里装上 Istio 1.32.2（`minimal` 配置，只起控制面 `istiod`）。先看它往集群里注册的变更 Webhook：

```console
[node-1]$ kubectl -n istio-system get pods
NAME                      READY   STATUS    RESTARTS   AGE
istiod-765d585c8b-9sjjw   1/1     Running   0          6s
[node-1]$ kubectl get mutatingwebhookconfiguration istio-revision-tag-default -o json | jq -c '.webhooks[] | select(.name=="namespace.sidecar-injector.istio.io") | {name, rules, namespaceSelector, failurePolicy}'
{"name":"namespace.sidecar-injector.istio.io","rules":[{"apiGroups":[""],"apiVersions":["v1"],"operations":["CREATE"],"resources":["pods"],"scope":"*"}],"namespaceSelector":{"matchExpressions":[{"key":"istio-injection","operator":"In","values":["enabled"]}]},"failurePolicy":"Fail"}
```

这就是准入那一课讲的变更 Webhook：只要命名空间贴着 `istio-injection=enabled`，新建 Pod 都会先送给 istiod 改一遍。留意 `failurePolicy: Fail`，istiod 停摆时会挡住新 Pod 创建，下一课我们会亲手验证。

先在不贴标签的 demo 里部署 `app.yaml`（包含 web、notes 两个 Pod 和 notes Service，各自带 ServiceAccount），发一次请求并在 node-3 抓包；然后贴上标签，删掉重建同一份 YAML，对比变化：

```console
[node-1]$ kubectl get pods -o wide | cut -c1-80; kubectl exec web -- curl -s -d "buy milk" http://notes/; kubectl exec web -- curl -s http://notes/
NAME    READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED N
notes   1/1     Running   0          4s    198.51.100.141   node-3   <none>     
web     1/1     Running   0          4s    198.51.100.95    node-2   <none>     
# notes
buy milk
[node-3]$ cat cap.txt
08:01:08.942836 IP 198.51.100.95.53626 > 198.51.100.141.8080: Flags [P.], seq 924094582:924094651, ack 3303030
...
..&.i;T.GET / HTTP/1.1
Host: notes
User-Agent: curl/8.16.0
Accept: */*
...
# notes
buy milk
[node-1]$ kubectl label ns demo istio-injection=enabled; kubectl delete -f app.yaml > /dev/null; kubectl apply -f app.yaml > /dev/null; kubectl wait --for=condition=Ready pod web notes --timeout=90s; kubectl get pods -o wide | cut -c1-80
namespace/demo labeled
pod/web condition met
pod/notes condition met
NAME    READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED N
notes   2/2     Running   0          5s    198.51.100.142   node-3   <none>     
web     2/2     Running   0          5s    198.51.100.96    node-2   <none>     
[node-1]$ kubectl get pod notes -o json | jq -c '(.spec.initContainers[] | {name, restartPolicy, args: (.args|join(" ")), user: .securityContext.runAsUser}), (.spec.containers[] | {name, image})'
{"name":"istio-init","restartPolicy":null,"args":"istio-iptables -p 15001 -z 15006 -u 1337 -m REDIRECT -i * -x  -b * -d 15090,15021,15020 --log_output_level=default:info","user":0}
{"name":"istio-proxy","restartPolicy":"Always","args":"proxy sidecar --domain $(POD_NAMESPACE).svc.cluster.local --proxyLogLevel=warning --proxyComponentLogLevel=misc:error --log_output_level=default:info","user":1337}
{"name":"notes","image":"docker.io/library/notes:v2"}
```

未注入时 Pod 是 `1/1`，跨节点网线上全是明文。贴标签重建后变成 `2/2`（已在跑的 Pod 不会自动变）。

注入了两个 init 容器：`istio-init` 以 root 身份写完规则就退，参数里赫然是 `-p 15001 -z 15006 -u 1337`；`istio-proxy` 以 1337 号用户常驻。

钻进 notes Pod 的网络空间核对它的 iptables 和监听端口：

```console
[node-3]$ P=$(crictl inspect $(crictl ps -q --name "^notes$") | jq .info.pid); nsenter -t $P -n iptables-save -t nat 2>/dev/null | grep -E "^-A|^:ISTIO"; nsenter -t $P -n ss -ltnp | awk "{print \$4, \$6}"
...
-A PREROUTING -p tcp -j ISTIO_INBOUND
-A OUTPUT -j ISTIO_OUTPUT
-A ISTIO_INBOUND -p tcp -m tcp --dport 15008 -j RETURN
-A ISTIO_INBOUND -p tcp -m tcp --dport 15090 -j RETURN
-A ISTIO_INBOUND -p tcp -m tcp --dport 15021 -j RETURN
-A ISTIO_INBOUND -p tcp -m tcp --dport 15020 -j RETURN
-A ISTIO_INBOUND -p tcp -j ISTIO_IN_REDIRECT
-A ISTIO_IN_REDIRECT -p tcp -j REDIRECT --to-ports 15006
...
-A ISTIO_OUTPUT -m owner --uid-owner 1337 -j RETURN
...
-A ISTIO_OUTPUT -j ISTIO_REDIRECT
-A ISTIO_REDIRECT -p tcp -j REDIRECT --to-ports 15001
Local Peer
0.0.0.0:8080 users:(("notes",pid=269990,fd=3))
127.0.0.1:15000 users:(("envoy",pid=269866,fd=18))
0.0.0.0:15006 users:(("envoy",pid=269866,fd=38))
...
0.0.0.0:15001 users:(("envoy",pid=269866,fd=36))
...
0.0.0.0:15020 users:(("pilot-agent",pid=269842,fd=13))
```

和前面我们手写的一模一样：入站拐 15006，出站拐 15001，放过 1337 号用户，只是多排除了 15020、15021、15090 这几个健康检查和指标端口。Istio 源码里加 1337 放行规则时，注释第一句就是刚才做过的死循环实验：

`tools/istio-iptables/pkg/capture/run.go:353-358`（Istio 1.32.2）

```go
		// Avoid infinite loops. Don't redirect Envoy traffic directly back to
		// Envoy for non-loopback traffic.
		// Note that this rule is, unlike the others, protocol-independent - we want to unconditionally skip
		// all UDP/TCP packets from Envoy, regardless of dest.
		cfg.ruleBuilder.AppendRule(constants.ISTIOOUTPUT, "nat",
			"-m", "owner", "--uid-owner", uid, "-j", "RETURN")
```

先看重建后第一次访问时，在网线上抓到的包；再发一次 `curl http://notes/`，看两边代理的日志：

```console
[node-3]$ head -12 cap.txt; echo 出现 milk 的行数 $(grep -c milk cap.txt)
08:01:28.022655 IP 198.51.100.96.53098 > 198.51.100.142.8080: Flags [.], seq 1623338168:1623340964, ack 364522
...
.................#..... ...istio-http/1.1.istio.http/1.1.........................3........y.9..{..&X..[.....RL
...
出现 milk 的行数 0
[node-1]$ kubectl exec web -c web -- curl -si http://notes/; sleep 12; kubectl logs web -c istio-proxy | grep "GET /" | tail -1; kubectl logs notes -c istio-proxy | grep "GET /" | tail -1
HTTP/1.1 200 OK
x-served-by: notes
date: Sat, 26 Dec 2026 00:01:33 GMT
content-length: 17
content-type: text/plain; charset=utf-8
x-envoy-upstream-service-time: 1
server: envoy

# notes
buy milk
[2026-12-26T00:01:33.622Z] "GET / HTTP/1.1" 200 - via_upstream - "-" 0 17 2 1 "-" "curl/8.16.0" "22bce13a-bee9-45ea-8c66-39a6e400bffe" "notes" "198.51.100.142:8080" outbound|80||notes.demo.svc.cluster.local 198.51.100.96:53098 203.0.113.156:80 198.51.100.96:44096 - default
[2026-12-26T00:01:33.624Z] "GET / HTTP/1.1" 200 - via_upstream - "-" 0 17 0 0 "-" "curl/8.16.0" "22bce13a-bee9-45ea-8c66-39a6e400bffe" "notes" "198.51.100.142:8080" inbound|8080|| 127.0.0.6:56710 198.51.100.142:8080 198.51.100.96:53098 outbound_.80_._.notes.demo.svc.cluster.local default
```

网线上 `milk` 出现 0 次，已经自动加密。两行日志带着同一个请求编号 `22bce13a-...`，把一次请求清清楚楚分成三段连接。

日志末尾那一长串地址，就是这三段的两头。`198.51.100.96:44096` 到 `203.0.113.156:80`，是 curl 以为自己连上的；`198.51.100.96:53098` 到 `198.51.100.142:8080`，是两个代理之间的；`127.0.0.6:56710` 到 `198.51.100.142:8080`，是 notes 侧的代理交给程序的。

<strong>第一段在 web 的 Pod 内（明文），第二段是两个代理跨网线通信（mTLS 加密），第三段在 notes 的 Pod 内用 127.0.0.6 交给 8080（明文）。</strong> 127.0.0.6 也是本机回环地址，Istio 特意不用 `.1`，好把自己发的连接认出来。

还要注意一个关键变化：第二段目的地址直接是 notes 的 Pod IP `198.51.100.142:8080`，不再是 Service 地址 `203.0.113.156:80`。选哪个后端 Pod 改由代理亲自做主，节点的 Service 转发规则不再起作用。

## 证书怎样自动领来、自动轮换

我们没给 Istio 签过任何证书，它的证书从哪来？查一下 web 代理里的证书、Pod 挂载的令牌卷以及启动日志，再起一个把证书有效期缩成 60 秒的 `short` Pod 观察轮换：

```console
[node-1]$ /root/mesh-bin/istioctl proxy-config secret web -o json | jq -r '.dynamicActiveSecrets[] | select(.name=="default") | .secret.tlsCertificate.certificateChain.inlineBytes' | base64 -d | openssl x509 -noout -issuer -dates -ext subjectAltName
issuer=O=cluster.local
notBefore=Dec 25 23:59:19 2026 GMT
notAfter=Dec 27 00:01:19 2026 GMT
X509v3 Subject Alternative Name: critical
    URI:spiffe://cluster.local/ns/demo/sa/web
[node-1]$ kubectl get pod web -o json | jq -c ".spec.volumes[] | select(.name==\"istio-token\")"; kubectl logs web -c istio-proxy | grep -iE "certificate|SDS server|CA Endpoint|trust" | sed "s/^[^\t]*T//" | head
{"name":"istio-token","projected":{"defaultMode":420,"sources":[{"serviceAccountToken":{"audience":"istio-ca","expirationSeconds":43200,"path":"istio-token"}}]}}
00:01:19.227249Z	info	using credential fetcher of JWT type in cluster.local trust domain
00:01:19.429968Z	info	Starting default Istio SDS Server
00:01:19.430163Z	info	CA Endpoint istiod.istio-system.svc:15012, provider Citadel
00:01:19.448251Z	info	sds	Starting SDS server for workload certificates, will listen on "var/run/secrets/workload-spiffe-uds/socket"
00:01:19.573124Z	info	cache	generated new workload certificate	resourceName=default latency=137.450845ms ttl=23h59m59.42688237s
...
[node-1]$ cat short.yaml; kubectl apply -f short.yaml; kubectl wait --for=condition=Ready pod short --timeout=60s; for i in 1 2 3 4; do date +%T; /root/mesh-bin/istioctl proxy-config secret short | grep "^default" | tr -s " "; kubectl exec short -c short -- curl -s -o /dev/null -w "%{http_code}\n" http://notes/; sleep 25; done; kubectl get pod short
apiVersion: v1
kind: Pod
metadata:
  name: short
  namespace: demo
  annotations:                                             # 证件只要 1 分钟有效，好在一次实验里看到换证
    proxy.istio.io/config: '{"proxyMetadata": {"SECRET_TTL": "60s"}}'
spec:
  serviceAccountName: web
  terminationGracePeriodSeconds: 1
  containers: [{name: short, image: "quay.io/curl/curl:8.16.0", command: [sleep, "86400"]}]
pod/short created
pod/short condition met
08:01:52
default Cert Chain ACTIVE true 0a8cb17b2175c51bf6dc6c4d9de9d5a4 2026-12-26T00:02:50Z 2026-12-25T23:59:50Z
200
08:02:18
default Cert Chain ACTIVE true 0a8cb17b2175c51bf6dc6c4d9de9d5a4 2026-12-26T00:02:50Z 2026-12-25T23:59:50Z
200
08:02:43
default Cert Chain ACTIVE true 77fd3e8129f62cb1910656b40b792831 2026-12-26T00:03:20Z 2026-12-26T00:00:20Z
200
08:03:08
default Cert Chain ACTIVE true bd82fc91927b63a3f5dd8e8ad0518e8f 2026-12-26T00:03:49Z 2026-12-26T00:00:49Z
200
NAME    READY   STATUS    RESTARTS   AGE
short   2/2     Running   0          106s
```

领证全程走五步：kubelet 挂上受众为 `istio-ca` 的投影令牌；`istio-proxy` 容器里还有一个照看 Envoy 的管家进程 `pilot-agent`，它在内存里生成私钥，拿令牌找 `istiod:15012` 签出 `spiffe://cluster.local/ns/demo/sa/web`（耗时 137 毫秒）。

Envoy 再向 `pilot-agent` 取证，走的是 Unix socket，它也是套接字，只是用一个文件路径代替地址和端口，只能在本机用，日志里的 `.../socket` 就是它。取证用的接口叫 SDS，专门用来递送证书。私钥既不出 Pod 也不落盘 Secret。

看 `short` 的轮换：1 分钟证书每隔约 30 秒换一次序列号（`0a8c` → `77fd` → `bd82`），请求始终是 200，重启 0 次（换证时旧长连接是否保留本课未单独验证）。

每行末尾的两个时刻，先是到期，后是生效。它们相隔 3 分钟，是因为签发时把生效时间往前写了 2 分钟，免得两台机器时钟对不齐时，新证书被当成还没生效。

源码里换证时刻默认是到期前剩余一半有效期，再加一点抖动，避免全集群同时续证：

`security/pkg/nodeagent/cache/secretcache.go:858-871`（Istio 1.32.2）

```go
var rotateTime = func(secret security.SecretItem, graceRatio float64, graceRatioJitter float64) time.Duration {
	// stagger rotation times to prevent large fleets of clients from renewing at the same moment.
	jitter := (rand.Float64() * graceRatioJitter) * float64(rand.IntN(2)*2-1) // #nosec G404 -- crypto/rand not worth the cost
	jitterGraceRatio := graceRatio + jitter
	if jitterGraceRatio > 1 {
		jitterGraceRatio = 1
	}
	if jitterGraceRatio < 0 {
		jitterGraceRatio = 0
	}
	secretLifeTime := secret.ExpireTime.Sub(secret.CreatedTime)
	gracePeriod := time.Duration(jitterGraceRatio * float64(secretLifeTime))
	return max(time.Until(secret.ExpireTime.Add(-gracePeriod)), 0)
}
```

不过，装了 Istio 不等于集群里已经全是加密流量。我们在没注入的 `outside` 命名空间起一个普通 Pod `plain` 去访问 notes，再提交一份 `PeerAuthentication` 把模式收紧成 `STRICT`：

```console
[node-1]$ kubectl create ns outside > /dev/null; kubectl -n outside run plain --image=quay.io/curl/curl:8.16.0 --overrides="{\"spec\":{\"terminationGracePeriodSeconds\":1}}" --command -- sleep 86400 > /dev/null; kubectl -n outside wait --for=condition=Ready pod/plain; kubectl -n outside exec plain -- curl -s -m 3 -o /dev/null -w "%{http_code}\n" http://notes.demo/; cat strict.yaml; kubectl apply -f strict.yaml; sleep 3; kubectl -n outside exec plain -- curl -sS -m 3 -o /dev/null -w "%{http_code}\n" http://notes.demo/; kubectl exec web -c web -- curl -s -o /dev/null -w "%{http_code}\n" http://notes/
pod/plain condition met
200
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata: {name: default, namespace: demo}
spec: {mtls: {mode: STRICT}}
peerauthentication.security.istio.io/default created
000
curl: (56) Recv failure: Connection reset by peer
command terminated with exit code 56
200
```

默认是宽容模式，没注入的客户端发明文照样返回 200，这是为了方便业务逐个迁移。加上 `STRICT` 后，明文立刻被掐断（退出码 56），网格里的 web 照常 200。

把集群里同一次请求的三段连接，以及自动领证换证的六步放进图里看。先留在「三段连接」，点「下一步」看请求包在加网格前后怎样穿过代理与网线；再切到「领证与轮换」，一步步看令牌怎样换成证书、过半后怎样静默续证：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/mesh-dataplane)

## 启动退出次序、内存账单与无 Sidecar 路线

代理和应用住在同一个 Pod 里，谁先起、谁后走会惹出实打实的生产故障。我们跑两个完全一样的 Job：发一次 curl 到 notes 就退出。第一个用 Istio 默认的新式原生 Sidecar，第二个加上注解 `sidecar.istio.io/nativeSidecar: "false"` 退回旧式普通容器：

```console
[node-1]$ cat job.yaml; kubectl apply -f job.yaml; kubectl wait --for=condition=Complete job/once --timeout=60s; kubectl get pods -l app=once; kubectl logs -l app=once -c once
apiVersion: batch/v1
kind: Job
metadata: {name: once, namespace: demo}
spec:
  template:
    metadata: {labels: {app: once}}
    spec:
      restartPolicy: Never
      containers:
      - name: once
        image: quay.io/curl/curl:8.16.0
        command: [sh, -c, 'curl -s -o /dev/null -w "%{http_code}\n" http://notes/; echo "curl 退出码 $?"']
job.batch/once created
job.batch/once condition met
NAME         READY   STATUS      RESTARTS   AGE
once-f4hmp   0/2     Completed   0          9s
200
curl 退出码 0
[node-1]$ kubectl get pod -l app=once -o json | jq -r '.items[0].status | (.initContainerStatuses + .containerStatuses)[] | [.name, (.state.terminated.startedAt // .state.running.startedAt), (.state.terminated.finishedAt // "-"), (.state.terminated.exitCode|tostring)] | @tsv'
istio-init	2026-12-26T00:03:41Z	2026-12-26T00:03:41Z	0
istio-proxy	2026-12-26T00:03:42Z	2026-12-26T00:03:45Z	0
once	2026-12-26T00:03:44Z	2026-12-26T00:03:44Z	0
[node-1]$ diff job.yaml job-old.yaml; kubectl apply -f job-old.yaml; sleep 25; kubectl get job once-old; kubectl get pods -l app=once-old; kubectl logs -l app=once-old -c once; kubectl get pod -l app=once-old -o json | jq -c ".items[0] | {init: [.spec.initContainers[].name], containers: [.spec.containers[].name]}, (.status.containerStatuses[] | {name, state: (.state | keys[0])})"
3c3
< metadata: {name: once, namespace: demo}
---
> metadata: {name: once-old, namespace: demo}
6c6
<     metadata: {labels: {app: once}}
---
>     metadata: {labels: {app: once-old}, annotations: {sidecar.istio.io/nativeSidecar: "false"}}
job.batch/once-old created
NAME       STATUS    COMPLETIONS   DURATION   AGE
once-old   Running   0/1           25s        25s
NAME             READY   STATUS     RESTARTS   AGE
once-old-9wgd6   1/2     NotReady   0          26s
000
curl 退出码 7
{"init":["istio-init"],"containers":["once","istio-proxy"]}
{"name":"istio-proxy","state":"running"}
{"name":"once","state":"terminated"}
```

新旧对比很刺眼。旧式做法里 `once` 和 `istio-proxy` 同时起：curl 发请求时规则已生效但代理还没就绪，立刻失败（`000`，退出码 7）。

紧接着 `once` 跑完退出了，代理却不知道该走，Pod 永远卡在 `1/2 NotReady`，Job 永远不完成。

新式做法是 Pod 那一课提过的原生 Sidecar（Kubernetes v1.33 稳定，v1.38 无变化）：把代理放进 `initContainers` 并写 `restartPolicy: Always`。

kubelet 会等代理先起好（00:03:42）才启 `once`（00:03:44），业务退完以后再自动停掉代理（00:03:45），Job 顺利 `Completed`。

再看一眼节点上实测的内存账单：

```console
[node-3]$ crictl stats -o json --label io.kubernetes.pod.namespace=demo | jq -r ".stats[] | select(.memory.workingSetBytes) | [.attributes.labels[\"io.kubernetes.pod.name\"], .attributes.metadata.name, ((.memory.workingSetBytes.value|tonumber)/1048576|floor|tostring) + \" MiB\"] | @tsv"
once-old-9wgd6	istio-proxy	34 MiB
short	istio-proxy	37 MiB
notes	notes	4 MiB
notes	istio-proxy	37 MiB
short	short	0 MiB
```

<strong>每个 Pod 多配一个代理，换来的是透明接管，代价是每份都要多养几十 MB 内存。</strong> `notes` 自己才 4 MiB，`istio-proxy` 占了 37 MiB。它比前面手工跑的 70 MB 小，是因为两边的 Envoy 不是同一份构建，统计口径也不一样，不能直接比大小；流量压上来，它还会再涨。集群里要是有几千个小 Pod，这笔账很可观。

为了省下这份开销，Istio 提供了 Ambient 模式（本节未实测，架构与性能数字取自 Istio 1.32 官方文档及 1.24 性能报告）。

它不再给每个 Pod 塞代理，而是每台机器跑一个共用的 `ztunnel` 只管四层加密与身份；只有需要按 HTTP 路径或请求头治理的服务，才按命名空间加一个七层 `waypoint` 代理：

| 对比项 | Sidecar 模式 | Ambient 模式 |
| --- | --- | --- |
| 代理在哪 | 每个 Pod 塞一个 Envoy | 每台机器一个 ztunnel，按需加 waypoint |
| 业务 Pod 要不要重建 | 要，靠变更 Webhook 注入 | 不要 |
| 是否解析 HTTP | 总是 | 只有经过 waypoint 才解析 |
| 官方参考用量（1000 req/s、1 KB） | 约 0.20 vCPU、60 MB | ztunnel 约 0.06 vCPU、12 MB；waypoint 约 0.25 vCPU、60 MB |

此外留意版本边界：本课的 Istio 1.32 官方支持 Kubernetes 1.33 到 1.37，尚未将 v1.38 列入支持名单。

先猜一下：集群启用了 Istio（默认配置，未加 PeerAuthentication），某个带 sidecar 的批处理 Job 执行完业务脚本后一直停在 `1/2 NotReady`、不进入 Completed，而且日志里显示脚本一启动请求就报退出码 7。最可能的原因是？

1. istiod 证书过期了，拒绝给 Job 签发证书
2. 代理被按旧式普通容器注入，既没等代理就绪就跑了业务，业务退了代理也没跟着退出
3. 节点的 iptables 没开 IP 转发，导致出站包被丢弃

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

业务刚起就报退出码 7（连接被拒）叠加结束后 Pod 卡在 `1/2 NotReady`，正是旧式 sidecar 的典型双症状。启用 Kubernetes 原生 Sidecar（`initContainers` 加 `restartPolicy: Always`）可同时解决起停次序问题。

</details>

## 总结

服务网格的数据面并没有藏着黑魔法：靠变更 Webhook 塞进两个容器，用两条 iptables 规则把进出 TCP 拐到 15001 和 15006，靠 UID 1337 避开死循环，靠内核连接跟踪表查回原始目的地址，再由 `pilot-agent` 凭投影令牌向控制面自动领证、过半静默轮换。

透明接管的代价同样摆在明面上：每次请求多走约 0.6 毫秒，每个 Pod 多养几十 MB 内存，代理挂了流量不会退回直连，默认宽容模式也不会自动拒掉明文，起停次序则要靠原生 Sidecar 兜底。

到这里，每个 Pod 身边的代理已经能截住流量并自动加密。可代理手里「90% 给 v1、10% 给 v2」「失败后重试几次」的规则从哪来，控制面停了以后又还剩什么？下一课，我们拆开网格的控制面。

## 换个地方想一想

团队把一个服务接入 Istio 后，有人在 Pod 里直接 ping 对方的 Pod IP，发现延迟只有 0.1 毫秒且全部通畅，便断定网格代理运转正常；可业务进程连 `http://notes/` 却一直报 `Connection refused`。最合理的解释是？

1. `ping` 走的是 ICMP，不经过只截获 TCP 的 iptables 规则，因此即使本侧 `istio-proxy` 已经挂掉或未就绪，`ping` 照样通，TCP 却被拐向无人监听的 15001 端口而报连接被拒
2. mTLS 证书尚未生效，代理把 HTTP 降级成了 ICMP
3. kube-proxy 把 80 端口的 Service 规则删掉了，必须手工重建 Service

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

Istio 注入的 REDIRECT 规则只拦截 TCP，ICMP 和 UDP 不走代理。当本侧代理没起好或崩溃时，TCP 连接仍会被规则改到本机 15001，立刻得到 Connection refused，而 ping 仍然畅通。排查时应先看 `istio-proxy` 容器状态，不能拿 ping 当健康依据。

</details>

## 来源

2026-12-26 实测，Kubernetes v1.34.10，Linux 5.14，Envoy 1.40.2（手工复现），Istio 1.32.2（集群实测）。全部命令取自同一次会话，次序与课文一致；手工复现与 Istio 两部分读数分开呈现。Ambient 模式、ztunnel、waypoint 与大流量代理 CPU 用量只有官方文档依据、未实测，换证时旧连接是否保留未单独验证，正文已标明。实验集群已使用文档网段，未做地址替换。源码引自 Linux v5.14 与 Istio 1.32.2，省略处用「// ……」标出。

- [Istio Security](<https://istio.io/v1.32/docs/concepts/security/>)：SPIFFE 身份、mTLS、SDS 与 PeerAuthentication
- [Installing the Sidecar](<https://istio.io/v1.32/docs/setup/additional-setup/sidecar-injection/>)：变更 Webhook 注入机制与命名空间标签
- [Ambient Mode Overview](<https://istio.io/v1.32/docs/ambient/overview/>)：Ambient 模式定位与适用边界
- [Ambient Data Plane Architecture](<https://istio.io/v1.32/docs/ambient/architecture/data-plane/>)：ztunnel 与 waypoint 的四层七层分工
- [Performance and Scalability](<https://istio.io/v1.32/docs/ops/deployment/performance-and-scalability/>)：Sidecar 与 Ambient 官方资源用量参考（Istio 1.24 测量）
- [Sidecar Containers](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/>)：原生 Sidecar 启动与退出次序规范
- [SPIFFE Concepts](<https://spiffe.io/docs/latest/spiffe-about/spiffe-concepts/>)：SPIFFE 身份标识格式
- [Linux v5.14 nf\_nat\_redirect.c](<https://github.com/torvalds/linux/blob/v5.14/net/netfilter/nf_nat_redirect.c#L43-L62>)：REDIRECT 改写本机出站与入站目的地址
- [Linux v5.14 nf\_conntrack\_proto.c](<https://github.com/torvalds/linux/blob/v5.14/net/netfilter/nf_conntrack_proto.c#L269-L279>)：SO\_ORIGINAL\_DST 从连接跟踪表读回原始目的地
- [Istio 1.32.2 run.go](<https://github.com/istio/istio/blob/1.32.2/tools/istio-iptables/pkg/capture/run.go#L353-L358>)：放行 UID 1337 避免代理回环死循环
- [Istio 1.32.2 secretcache.go](<https://github.com/istio/istio/blob/1.32.2/security/pkg/nodeagent/cache/secretcache.go#L788-L871>)：本地生成私钥、CSR 签发与过半加抖动轮换算法

上一篇：[Operator：把运维经验写成控制器](operator.md) · 下一篇：[网格的控制面：规则怎样变成代理配置](mesh-control.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
