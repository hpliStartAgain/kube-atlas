# Service：给一群会变的 Pod 一个不变的地址

<a id="service-请求路径"></a>
<a id="步骤-1采集健康基线"></a>
<a id="步骤-2只改-selector观察控制信息先变"></a>
<a id="步骤-3修回-selector-并重新采证"></a>
<a id="步骤-4只改-targetport端点仍-ready-但请求失败"></a>
<a id="步骤-5修回-targetport-并端到端验证"></a>
<a id="步骤-6区分控制信息与数据转发"></a>
<a id="endpointslice-控制器从-selector-到端点的控制循环"></a>
<a id="kube-proxy-与替代数据面控制信息如何变成转发"></a>
<a id="三层独立条件与排障顺序"></a>

第六部分 让应用互相找得到

Pod 删掉重建后名字和 IP 全都变了。Service 的 ClusterIP 找不到属于哪块网卡，请求是怎么跨节点转到后端的，从集群外进来又为什么会丢掉真实源地址？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/service-path) · 约 18 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课冻住一份 notes，它的地址几秒之后就从 EndpointSlice 里标成了不可用，转发规则也跟着改了。请求方什么都没做，流量就绕开了它。

这套东西要解决的，是第五部分留下的一个难题：在 Deployment 手里，Pod 随时会被整份替换，旧的删掉、新的补上，名字和 IP 全都换掉。

如果客户端直接记住 Pod 的 IP，每次发版或节点故障都要改配置。为了解开这个死结，集群提供了 Service。它给出一张不变的门牌号，背后挂着一份随时更新的名单，把流量转给所有带指定标签且已经就绪的 Pod。

## Pod 换了，Service 没换

先看这份最常见的 Service 声明：

```yaml
apiVersion: v1
kind: Service
metadata: {name: notes, namespace: demo}
spec:
  selector: {app: notes}                  # 把活派给带这个标签、并且就绪的 Pod
  ports: [{port: 80, targetPort: 8080}]   # 对外 80，转给 Pod 的 8080
```

这里有两组端口：`port` 是 Service 对外接活的端口 80，`targetPort` 是背后 Pod 真正监听的端口 8080，两者不需要相同。

我们把现有的 notes Pod 删掉，4 秒后再同时查看 Pod、Service 和 EndpointSlice。旧版 `Endpoints` 接口从 v1.33 起已弃用，现在统一看 EndpointSlice。

```console
[node-1]$ kubectl get pods -l app=notes -o custom-columns=NAME:.metadata.name,IP:.status.podIP,NODE:.spec.nodeName --no-headers; kubectl get svc notes --no-headers; kubectl get endpointslice -l kubernetes.io/service-name=notes --no-headers
notes-598688b8fb-25mhm   198.51.100.110   node-2
notes   ClusterIP   203.0.113.252   <none>   80/TCP   3s
notes-ggqmd   IPv4   8080   198.51.100.110   3s
[node-1]$ kubectl delete pod -l app=notes --wait=false; sleep 4; kubectl get pods -l app=notes -o custom-columns=NAME:.metadata.name,IP:.status.podIP,NODE:.spec.nodeName --no-headers; kubectl get svc notes --no-headers; kubectl get endpointslice -l kubernetes.io/service-name=notes --no-headers
pod "notes-598688b8fb-25mhm" deleted from demo namespace
notes-598688b8fb-4mcfh   198.51.100.156   node-3
notes   ClusterIP   203.0.113.252   <none>   80/TCP   8s
notes-ggqmd   IPv4   8080   198.51.100.156   8s
```

4 秒之后，Pod 从 node-2 的 `198.51.100.110` 换成了 node-3 的 `198.51.100.156`。Service 的 ClusterIP 纹丝不动，还是 `203.0.113.252`，而 EndpointSlice 名单里的地址已经自动换成了 `198.51.100.156`。

整条联动分成三棒：Service 声明选择器 `app: notes`；控制面的 EndpointSlice 控制器找出符合标签且就绪的 Pod 写进名单；每台节点上的 kube-proxy 盯着这份名单，把地址写进本机的内核转发规则。

## 一个不在任何网卡上的地址

既然 `203.0.113.252` 能接流量，那它配在哪台机器的哪块网卡上？我们在三台节点上全查一遍网卡和路由表，再试着从 client 去 ping 它和 curl 它。

```console
[node-1]$ ip -br addr | grep -c 203.0.113.252; ip route | grep -c 203.0.113
0
0
[node-2]$ ip -br addr | grep -c 203.0.113.252; ip route | grep -c 203.0.113
0
0
[node-3]$ ip -br addr | grep -c 203.0.113.252; ip route | grep -c 203.0.113
0
0
[node-1]$ ip route get 203.0.113.252; kubectl exec client -- ping -c 1 -W 1 203.0.113.252 | tail -2; kubectl exec client -- curl -s -o /dev/null -w '%{http_code}\n' http://203.0.113.252/
203.0.113.252 via 192.0.2.1 dev eth0 src 192.0.2.11 uid 0 
    cache 
command terminated with exit code 1
--- 203.0.113.252 ping statistics ---
1 packets transmitted, 0 packets received, 100% packet loss
200
```

三台节点上全是 0。没有任何一块网卡配着 `203.0.113.252`，路由表里也没提过 `203.0.113.0/24`，照路由表走它甚至会被扔给默认网关。ping 它 100% 丢包，因为规则只管声明过的 TCP 80 端口，不管 ICMP。可 curl 80 端口却顺利拿到了 200。

<strong>ClusterIP 是一个不存在于任何网卡上的虚拟地址；包在查路由之前，就在发起方节点上被内核规则改写成了真实的 Pod 地址。</strong>

## 一次请求的 DNAT 全程

我们在第四部分讲过改目的地址的 DNAT 和连接跟踪 `conntrack`。现在追踪一次跨节点访问：client 在 node-1，地址 198.51.100.18；notes 在 node-3，地址 198.51.100.156，访问 `203.0.113.252:80`。

我们在四处同时抓第一个包和它的回包，并看一眼 node-1 上的连接跟踪表。两台节点时钟相差约 3 毫秒，不要跨节点直接比对时刻。

```console
client 在 node-1；notes 在 node-3，地址 198.51.100.156；Service 203.0.113.252
（时刻、源地址.端口 > 目的地址.端口）
client 的 eth0   22:47:17.624348 IP 198.51.100.18.34190 > 203.0.113.252.80:
client 的 eth0   22:47:17.624590 IP 203.0.113.252.80 > 198.51.100.18.34190:
node-1 cni0       22:47:17.624364 IP 198.51.100.18.34190 > 198.51.100.156.8080:
node-1 cni0       22:47:17.624587 IP 203.0.113.252.80 > 198.51.100.18.34190:
node-1 flannel.1  22:47:17.624373 IP 198.51.100.18.34190 > 198.51.100.156.8080:
node-1 flannel.1  22:47:17.624581 IP 198.51.100.156.8080 > 198.51.100.18.34190:
notes 的 eth0    22:47:17.621076 IP 198.51.100.18.34190 > 198.51.100.156.8080:
notes 的 eth0    22:47:17.621096 IP 198.51.100.156.8080 > 198.51.100.18.34190:
[node-1]$ conntrack -L -d 203.0.113.252 2>/dev/null
tcp      6 119 TIME_WAIT src=198.51.100.18 dst=203.0.113.252 sport=34190 dport=80 src=198.51.100.156 dst=198.51.100.18 sport=8080 dport=34190 [ASSURED] mark=0 use=1
```

把四元组沿路摆在一张表里，换地址的位置就清楚了：

| 抓包位置 | 去程目的 | 回程来源 |
| --- | --- | --- |
| client 网卡 | 203.0.113.252:80 | 203.0.113.252:80 |
| node-1 的 flannel.1 | 198.51.100.156:8080 | 198.51.100.156:8080 |
| notes 网卡（node-3） | 198.51.100.156:8080 | 198.51.100.156:8080 |

包还没离开 node-1，目的地址和端口就已经被 DNAT 改成了 `198.51.100.156:8080`。输出里 `node-1 cni0` 那两行看到的目的地址也已经改成了 `.156:8080`，是因为节点启用了第四部分路由与 NAT 一课讲过的 `br_netfilter`，包经过二层网桥时就已经触发 netfilter 钩子完成了 DNAT。后面的 VXLAN 隧道和 node-3 根本不知道有 Service 这回事，看到的只是普通的 Pod 到 Pod 通信，源地址全程保持 `198.51.100.18` 不变。

回包原路回到 node-1 后，内核对照连接跟踪表里最后那条记录，把来源 `198.51.100.156:8080` 改回 `203.0.113.252:80` 再交给 client。

规则只对新连接的第一个包做一次选择，后续报文全按这条记录走，所以一条长连接上的请求都会去同一个后端。

## 两种写错：都是连接被拒，怎么区分

值班 `service-selector` 里最常遇到两种配置笔误：把 `selector` 写错成少了个 `s` 的 `app: note`，或者把 `targetPort` 写错成 `80`，而容器实际听在 8080。

两种写法都是合法的 YAML，`kubectl apply` 不会报任何错，client 访问时也都是大约 4 毫秒后报 `Could not connect to server`。怎么分辨？先看 EndpointSlice，再看谁拒绝了连接。

```console
[node-1]$ kubectl patch svc notes -p '{"spec":{"selector":{"app":"note"}}}'; sleep 1; kubectl exec client -- curl -s -S -m 3 -o /dev/null -w '%{http_code} 用时 %{time_total}s\n' http://notes/; kubectl get endpointslice -l kubernetes.io/service-name=notes -o json | jq -c '.items[] | {ports: [.ports[]?.port], endpoints: [.endpoints[]? | .addresses[0]]}'
service/notes patched
000 用时 0.003714s
curl: (7) Failed to connect to notes port 80 after 3 ms: Could not connect to server
command terminated with exit code 7
{"ports":[],"endpoints":[]}
[node-1]$ cut -c1-150 cap.txt; iptables-save -t filter | grep 203.0.113.252
22:47:22.274534 IP 198.51.100.18.34200 > 203.0.113.252.80: Flags [S], seq 1416767050, win 64860, options [mss 1410,sackOK,TS val 3786273321 ecr 0,nop,
22:47:22.274588 IP 198.51.100.1 > 198.51.100.18: ICMP 203.0.113.252 tcp port 80 unreachable, length 68

-A KUBE-SERVICES -d 203.0.113.252/32 -p tcp -m comment --comment "demo/notes has no endpoints" -m tcp --dport 80 -j REJECT --reject-with icmp-port-unreachable
[node-1]$ kubectl patch svc notes -p '{"spec":{"selector":{"app":"notes"},"ports":[{"port":80,"targetPort":80}]}}'; sleep 1; kubectl exec client -- curl -s -S -m 3 -o /dev/null -w '%{http_code} 用时 %{time_total}s\n' http://notes/; kubectl get endpointslice -l kubernetes.io/service-name=notes -o json | jq -c '.items[] | {ports: [.ports[]?.port], endpoints: [.endpoints[]? | .addresses[0]]}'
service/notes patched
000 用时 0.003637s
curl: (7) Failed to connect to notes port 80 after 3 ms: Could not connect to server
command terminated with exit code 7
{"ports":[80],"endpoints":["198.51.100.156"]}
[node-1]$ cut -c1-150 cap.txt
22:47:29.237930 IP 198.51.100.18.46440 > 203.0.113.252.80: Flags [S], seq 707454096, win 64860, options [mss 1410,sackOK,TS val 3786280285 ecr 0,nop,w
22:47:29.238145 IP 203.0.113.252.80 > 198.51.100.18.46440: Flags [R.], seq 0, ack 707454097, win 0, length 0
```

差别非常明确：

- 标签写错（或者 Pod 全部没就绪）时，EndpointSlice 是空的。kube-proxy 在 `filter` 表里专门写了一条带注释 `has no endpoints` 的 REJECT 规则，包刚到 node-1 就被本机回了一个 ICMP 端口不可达。
- `targetPort` 写错时，EndpointSlice 里有地址 `198.51.100.156`，只是端口写着 80。包被 DNAT 送到了 node-3 的 notes Pod，对端内核发现 80 端口没人监听，回了一个 TCP RST（`Flags [R.]`）。

kube-proxy 生成那条拒绝规则的源码就在 `proxier.go` 里：

`pkg/proxy/iptables/proxier.go:1001-1011`（Kubernetes v1.34.10）

```go
		if !hasEndpoints {
			// The service has no endpoints at all; hasInternalEndpoints and
			// hasExternalEndpoints will also be false, and we will not
			// generate any chains in the "nat" table for the service; only
			// rules in the "filter" table rejecting incoming packets for
			// the service's IPs.
			internalTrafficFilterTarget = "REJECT"
			internalTrafficFilterComment = fmt.Sprintf(`"%s has no endpoints"`, svcPortNameString)
			externalTrafficFilterTarget = "REJECT"
			externalTrafficFilterComment = internalTrafficFilterComment
		} else {
```

## 会话保持、集群外入口与 Headless

把两处笔误都改回来，接下来看三个常用的用法。

第一个是会话保持 `sessionAffinity`。扩成两份 notes 后，默认从 client 发 20 次请求，9 次落给 `4mcfh`，11 次落给 `qd5x5`。

把 `sessionAffinity` 改成 `ClientIP` 后，同一个源地址的 20 次请求全部落给 `4mcfh`，默认保持 10800 秒，也就是 3 小时。它按源 IP 认人，如果很多外部用户经过同一个代理进来，会被全塞给同一个后端。

```console
[node-1]$ kubectl exec client -- sh -c "for i in \$(seq 20); do curl -s -D - -o /dev/null http://notes/ | grep -i served; done" | sort | uniq -c; kubectl patch svc notes -p '{"spec":{"sessionAffinity":"ClientIP"}}'; sleep 1; kubectl exec client -- sh -c "for i in \$(seq 20); do curl -s -D - -o /dev/null http://notes/ | grep -i served; done" | sort | uniq -c; kubectl get svc notes -o jsonpath='{.spec.sessionAffinityConfig}{"\n"}'
      9 X-Served-By: notes-598688b8fb-4mcfh
     11 X-Served-By: notes-598688b8fb-qd5x5
service/notes patched
     20 X-Served-By: notes-598688b8fb-4mcfh
{"clientIP":{"timeoutSeconds":10800}}
```

第二个是从集群外面进来。把 notes 缩回 1 份留在 node-3，建一个 NodePort 类型的 Service `notes-np`，把每台节点的 30080 端口映射到容器 8080。

然后从集群外的 lab（192.0.2.14）分别访问三台节点的 30080，并把 `externalTrafficPolicy` 切换成 `Local` 再试一次。

先猜一下：notes 只跑在 node-3 上。默认配置（`externalTrafficPolicy: Cluster`）下，集群外的 lab（192.0.2.14）访问 node-1 的 `192.0.2.11:30080` 能成功吗？notes 看到的客户端源地址会是谁？

1. 访问失败，因为 node-1 上没有 notes Pod
2. 访问成功，但 notes 看到的源地址是 node-1 的隧道网卡地址（198.51.100.0），不再是 192.0.2.14
3. 访问成功，且 notes 看到的源地址仍是 192.0.2.14

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

默认 Cluster 模式下任意节点都能接活并跨节点转发，但入口节点必须顺手做一次 SNAT 把源地址改成自己，否则 node-3 会把回包直接寄给 lab，lab 发现回信人不是自己找的 node-1 就会丢弃。代价是后端丢失了真实的外部源 IP。

</details>

看实测对照：

```console
[lab]$ for i in 11 12 13; do echo "访问 192.0.2.$i:30080 → $(curl -s -m 1.5 -o /dev/null -w "%{http_code}" http://192.0.2.$i:30080/)"; done
访问 192.0.2.11:30080 → 200
访问 192.0.2.12:30080 → 200
访问 192.0.2.13:30080 → 200
notes 看到的来源：198.51.100.0 198.51.100.64 
...
[node-1]$ kubectl patch svc notes-np -p '{"spec":{"externalTrafficPolicy":"Local"}}'
service/notes-np patched
[lab]$ for i in 11 12 13; do echo "访问 192.0.2.$i:30080 → $(curl -s -m 1.5 -o /dev/null -w "%{http_code}" http://192.0.2.$i:30080/)"; done
访问 192.0.2.11:30080 → 000
访问 192.0.2.12:30080 → 000
访问 192.0.2.13:30080 → 200
notes 看到的来源：192.0.2.14 
```

默认 `Cluster` 模式下，三台节点都返回 200，可 notes 看到的源地址变成了 node-1 的 `198.51.100.0` 和 node-2 的 `198.51.100.64`。连 node-3 本地进来的，在 conntrack 里也换成了本机 `cni0` 地址（198.51.100.129，因为健康检查也用这个来源，上面统计行过滤时一起滤掉了）。

改成 `Local` 后，notes 看到了真实的 `192.0.2.14`，但没有 Pod 的 node-1 和 node-2 直接不回应。使用 `Local` 时，外面的负载均衡器必须配合健康检查，只把流量发给有 Pod 的节点。

第三个是无头服务，叫 Headless Service。有些有状态程序比如数据库主从，不要代理随机转发，而是想自己拿到全部 Pod 的名单去挑主库。

我们把 notes 再扩回两份，把 `clusterIP` 设成 `None` 建出 `notes-all`，再对比完整域名（`notes.demo.svc.cluster.local`，服务在集群里的完整写法，后面 DNS 一课细讲）的解析结果和 iptables 规则数：

```console
[node-1]$ kubectl get svc notes notes-all; kubectl exec client -- nslookup -type=a notes.demo.svc.cluster.local | grep -E "^Name|^Address: "; kubectl exec client -- nslookup -type=a notes-all.demo.svc.cluster.local | grep -E "^Name|^Address: "; iptables-save | grep -c notes-all
NAME        TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)    AGE
notes       ClusterIP   203.0.113.252   <none>        80/TCP     76s
notes-all   ClusterIP   None            <none>        8080/TCP   7s
Name:	notes.demo.svc.cluster.local
Address: 203.0.113.252
Name:	notes-all.demo.svc.cluster.local
Address: 198.51.100.112
Name:	notes-all.demo.svc.cluster.local
Address: 198.51.100.156
0
```

普通 Service 解析出一个 ClusterIP；Headless Service 直接把两个 Pod 的真实地址全返回给客户端，节点上没有为它生成任何一条转发规则。

## 只有一台机器不通

最后看一个经典的值班现象：同一个 ClusterIP，在 node-2 和 node-3 上访问全返回 200，唯独在 node-1 上访问超时返回 `000`。

我们在 node-1 上手工删掉 `KUBE-SERVICES` 里匹配 `203.0.113.252` 的入口规则，模拟规则缺失。

```console
[node-1]$ curl -s -m 2 -o /dev/null -w '%{http_code}\n' http://203.0.113.252/
000
[node-2]$ curl -s -m 2 -o /dev/null -w '%{http_code}\n' http://203.0.113.252/
200
[node-3]$ curl -s -m 2 -o /dev/null -w '%{http_code}\n' http://203.0.113.252/
200
[node-1]$ for i in $(seq 1 30); do iptables-save -t nat | grep -qE '^-A KUBE-SERVICES -d 203.0.113.252/32' && { echo "$((i*3)) 秒内规则自己回来了"; break; }; sleep 3; done; iptables-save -t nat | grep -cE '^-A KUBE-SERVICES -d 203.0.113.252/32'
0
[node-1]$ kubectl annotate svc notes touched=1 --overwrite; kubectl -n kube-system delete pod -l k8s-app=kube-proxy --field-selector spec.nodeName=node-1; sleep 6; iptables-save -t nat | grep -cE '^-A KUBE-SERVICES -d 203.0.113.252/32'; curl -s -m 2 -o /dev/null -w '%{http_code}\n' http://203.0.113.252/
service/notes annotated
pod "kube-proxy-stbhk" deleted from kube-system namespace
1
200
```

对照一下前面实验里的「没有后端」：没有后端时是规则明确发 REJECT，几毫秒就拒绝；缺规则时包按默认路由扔向了网关，表现是沉默超时。

而且等了 90 秒规则也没自己回来，因为 kube-proxy 平时只做增量更新，不会频繁全量重写。最后我们给 Service 加了个注解，又重启了 node-1 的 kube-proxy，新启动的进程做了一次全量同步，规则才补回来。

下面这张互动图演示了跨节点访问 ClusterIP 时的四元组变化、三种排障情形以及 NodePort 的 `Cluster` 与 `Local` 对比。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/service-path)

## 总结

ClusterIP 不挂在任何网卡上，EndpointSlice 负责维护就绪后端名单，每台节点上的 kube-proxy 把名单写成转发规则。

请求刚离开 client 就在发起方节点被 DNAT 改写目的地址和端口，回包靠 `conntrack` 改回。外部流量在 `Cluster` 模式下跨节点转发并伴随 SNAT，切到 `Local` 可保留真实源 IP；Headless Service 则跳过规则直接通过 DNS 暴露全部 Pod IP。

到这里，我们已经知道每台节点上靠规则改写地址，但还没有打开规则本身看看它长什么样。如果有三个后端，iptables 怎么把流量按三分之一分出去？节点里成千上万条规则会带来什么代价，IPVS、nftables 和 eBPF 又是怎么替代它的？这些留到下一课拆解转发实现。

## 换个地方想一想

集群内从 client 访问 `http://notes/` 在 4 毫秒内报 `Connection refused`，查看 `kubectl get endpointslice -l kubernetes.io/service-name=notes` 看到里面有健康的 Pod IP `198.51.100.156`，端口列显示 `80`，而 notes 容器实际监听在 `8080`。这说明问题出在哪里？

1. Service 的 `selector` 写错了，没有选中任何 Pod
2. Service 的 `targetPort` 写成了 `80` 而不是 `8080`，包已经送达 Pod 但被对端内核回了 TCP RST
3. client 所在节点的 kube-proxy 漏写了该 Service 的入口规则

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

EndpointSlice 里已经出现了后端 IP，说明 `selector` 和探针都正常，也不是漏写规则（漏写规则会表现为沉默超时而非 4 毫秒拒绝）。端口列显示 80 说明 `targetPort` 错写成了 80，包送到 Pod 的 80 端口后被对端内核直接回 RST 拒绝。

</details>

## 关联实测

- [两个 Pod 都 Ready，再看 Service 选中了谁](observation-k8s-service-selector.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。
- [端点 Ready，还要对照目标端口](observation-k8s-service-targetport.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。
- [不 Ready 的 Pod，直连还能回包吗](observation-k8s-readiness.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。

## 来源

2026-12-25 实测，同一次会话（22:46:59 至 22:50:39）；Kubernetes v1.34.10，flannel VXLAN，kube-proxy iptables 模式，全部地址为文档网段真实值。各节点时钟相差数毫秒，不跨节点直接比较时间戳。源码引自 Kubernetes v1.34.10。

- [Service](<https://v1-34.docs.kubernetes.io/docs/concepts/services-networking/service/>)：ClusterIP、NodePort、Headless 与 externalTrafficPolicy 官方说明
- [EndpointSlices](<https://v1-34.docs.kubernetes.io/docs/concepts/services-networking/endpoint-slices/>)：EndpointSlice 维护就绪后端名单的机制
- [Virtual IPs and Service Proxies](<https://v1-34.docs.kubernetes.io/docs/reference/networking/virtual-ips/>)：kube-proxy 将虚拟 IP 转为内核转发规则与会话保持说明
- [Using Source IP](<https://v1-34.docs.kubernetes.io/docs/tutorials/services/source-ip/>)：Cluster 与 Local 模式下外部源地址变化与 SNAT 原因
- [Kubernetes v1.34.10 proxier.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/proxy/iptables/proxier.go#L1001-L1011>)：无端点时写入 REJECT 规则的源码

## 相关的值班

- [两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md)

上一篇：[探针：活着不等于能干活](probes.md) · 下一篇：[四种转发实现：iptables、nftables、IPVS 与 eBPF](service-dataplane.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
