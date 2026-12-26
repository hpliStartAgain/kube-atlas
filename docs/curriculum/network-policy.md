# 网络策略：默认全通，怎样收紧

<a id="网络策略"></a>
<a id="步骤-1基线无策略时全部放行"></a>
<a id="步骤-2对客户端应用空-egress-默认拒绝"></a>
<a id="步骤-3单独放行-dns-出站"></a>
<a id="步骤-4双向放行客户端到后端"></a>
<a id="步骤-5确认-cni-是否执行策略"></a>
<a id="双向允许模型隔离并集与选择器组合"></a>
<a id="cni-执行边界与-dns-出站依赖"></a>

第六部分 让应用互相找得到

集群里任意两个 Pod 默认畅通无阻，哪怕跨着命名空间。网络策略怎样把入口和出口一步步收紧，为什么一收紧出口最先坏的往往是名字解析？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/network-policy) · 约 23 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

到目前为止，我们一直在想办法把网络打通：Pod 之间跨节点直连，Service 稳定找后端，DNS 解析名字，集群外流量进得来。

全通之后，一个新的麻烦马上来了。在一个多人共用的集群里，如果 guest 命名空间里的测试程序能直接连上 demo 命名空间里的生产服务，甚至直接连上数据库，这显然不能接受。

Kubernetes 给出的办法是 NetworkPolicy，也就是网络策略。本课需要能执行策略的网络插件，所以我们先在那三台虚拟机上换装了 Calico v3.31.7 集群，Pod 地址段与前面 flannel 集群不同。

## 从全通到选中即隔离

实验里我们在 `demo` 命名空间放了 notes、client 和 other，其中 notes 在 node-2，地址 198.51.100.67；又在 `guest` 命名空间放了同名同标签的 client 和 other。

脚本 `matrix.sh` 依次从这四个 Pod 出发，测三件事：按 Pod IP 连 notes、按 Service 名字连 notes、连集群外的 lab。`o` 表示通，`x` 表示 1 秒内无回答。

先看什么策略都没写时的初始连通表，再提交第一份策略 `1-deny-in.yaml`：用 `podSelector: {}` 选中 demo 里的全部 Pod，用 `policyTypes: [Ingress]` 声明要管入口，但一条允许规则都不写。下面每一步都在已有策略上继续叠加，不删前面提交的旧策略。

```console
[node-1]$ ./matrix.sh
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      o              o              o            
demo/other       o              o              o            
guest/client     o              o              o            
guest/other      o              o              o            
[node-1]$ cat 1-deny-in.yaml; kubectl apply -f 1-deny-in.yaml
# demo 里的所有 Pod：没有任何人可以进来
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: deny-in, namespace: demo}
spec:
  podSelector: {}            # 空 = 这个命名空间里的全部 Pod
  policyTypes: [Ingress]
networkpolicy.networking.k8s.io/deny-in created
[node-1]$ ./matrix.sh
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      x              x              o            
demo/other       x              x              o            
guest/client     x              x              o            
guest/other      x              x              o            
[node-2]$ curl -s -m 1 -o /dev/null -w '%{http_code}\n' http://198.51.100.67:8080/
200
[node-1]$ curl -s -m 1 -o /dev/null -w '%{http_code}\n' http://198.51.100.67:8080/
000
```

这组输出交待了三个基本事实。第一，命名空间本身不隔离网络，策略生效前 guest 里的 Pod 一样能连 demo。

第二，<strong>NetworkPolicy 只有「允许」，没有「拒绝」；只要有一条策略选中了某个 Pod 并声明了方向，它在该方向就立刻从全放行变成默认全拦截，只放行白名单。</strong> 这种规则叫「选中即隔离」。

第三，看最后两条 curl：从 notes 所在的 node-2 访问它照常返回 200，从 node-1 访问却被拦成 000。规范要求 Pod 所在宿主机与它之间的流量总是放行，否则本机 kubelet 的探针会被自己拦住。

同时第三列连集群外全是 `o`，说明只管入口 Ingress 不影响主动往外连的出口 Egress。

## 放行一个来源：端口写 Pod 的，不是 Service 的

现在给 notes 开一个小口，只放行 demo 里带 `app=client` 的 Pod。我们先故意把端口写成 Service 的 80，再改成容器监听的 8080 对比。

```console
[node-1]$ cat 2-allow-client.yaml; kubectl apply -f 2-allow-client.yaml
# 允许 app=client 访问 notes
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: allow-client, namespace: demo}
spec:
  podSelector: {matchLabels: {app: notes}}
  policyTypes: [Ingress]
  ingress:
  - from:
    - podSelector: {matchLabels: {app: client}}
    ports: [{port: 80}]      # 先故意写成 Service 的端口
networkpolicy.networking.k8s.io/allow-client created
[node-1]$ ./matrix.sh
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      x              x              o            
demo/other       x              x              o            
guest/client     x              x              o            
guest/other      x              x              o            
[node-1]$ sed -i "s/port: 80}\].*/port: 8080}]/" 2-allow-client.yaml; grep ports: 2-allow-client.yaml; kubectl apply -f 2-allow-client.yaml
    ports: [{port: 8080}]
networkpolicy.networking.k8s.io/allow-client configured
[node-1]$ ./matrix.sh
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      o              o              o            
demo/other       x              x              o            
guest/client     x              x              o            
guest/other      x              x              o            
```

写 80 时连按 Service 名字访问都不通；改成 8080 后两列一起通了。原因在讲 Service 时已经见过：包离开 client 所在节点时，DNAT 早就把目的端口从 80 改成了 8080，包到达 notes 门口过策略时，策略看见的只有 8080。

另外，我们没有删掉刚才的 `deny-in`。多条策略的允许规则只加不减、互相叠加，没有优先级覆盖一说。

## 收紧出口：双向答应，以及最先坏掉的 DNS

入口管好了，现在把出口 Egress 也收紧。先交一份 `3-deny-out.yaml` 禁止 demo 里所有 Pod 主动外连，看连通表变成什么样：

```console
[node-1]$ cat 3-deny-out.yaml; kubectl apply -f 3-deny-out.yaml
# demo 里的所有 Pod：也不许主动连出去
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: deny-out, namespace: demo}
spec:
  podSelector: {}
  policyTypes: [Egress]
networkpolicy.networking.k8s.io/deny-out created
[node-1]$ ./matrix.sh
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      x              x              x            
demo/other       x              x              x            
guest/client     x              x              o            
guest/other      x              x              o            
```

`demo/client` 和 `demo/other` 的三列立刻全变成了 `x`。接下来再交一份 `4-client-out.yaml` 明确允许 client 连 notes 的 8080 端口：

```console
[node-1]$ cat 4-client-out.yaml; kubectl apply -f 4-client-out.yaml
# client 可以连 notes
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: client-out, namespace: demo}
spec:
  podSelector: {matchLabels: {app: client}}
  policyTypes: [Egress]
  egress:
  - to:
    - podSelector: {matchLabels: {app: notes}}
    ports: [{port: 8080}]
networkpolicy.networking.k8s.io/client-out created
[node-1]$ ./matrix.sh
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      o              x              x            
demo/other       x              x              x            
guest/client     x              x              o            
guest/other      x              x              o            
[node-1]$ kubectl exec client -- curl -sS -m 3 http://notes.demo/
curl: (28) Resolving timed out after 3001 milliseconds
command terminated with exit code 28
```

停下来看两件非常关键的事。

第一，加上 `deny-out` 后 client 到 notes 曾一度全断，直到加上 `client-out` 才恢复按地址通信。<strong>一次连接成立，必须发起方的出口和接收方的入口同时答应，缺一不可。</strong>

可你仔细想：notes 也在 demo 里，它的出口同样被 `deny-out` 关着，也没给它写过放行出口的规则，为什么它的 HTTP 回答能送回 client？因为回答属于已经建立好的连接，由连接跟踪自动放行，不算主动发起连接。

第二，看按名字访问那一列：按地址明明是 `o`，按名字 `http://notes.demo/` 却是 `x`，报错 `Resolving timed out after 3001 milliseconds`。

这是线上值班 `policy-deny` 最高频的坑：一收紧出口，忘了放行去往 CoreDNS 的 53 端口，查询包被策略静默丢弃，表现成漫长超时。

补上一份放行 `kube-system` 里 `k8s-app: kube-dns` 53 端口的策略，UDP 和 TCP 都放行，按名字访问立刻恢复。其中 `kubernetes.io/metadata.name` 是集群自动给每个命名空间打上的内置标签。

```console
[node-1]$ cat 5-dns-out.yaml; kubectl apply -f 5-dns-out.yaml
# 所有 Pod 都可以查 DNS
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: dns-out, namespace: demo}
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
  - to:
    - namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: kube-system}}
      podSelector: {matchLabels: {k8s-app: kube-dns}}
    ports: [{port: 53, protocol: UDP}, {port: 53, protocol: TCP}]
networkpolicy.networking.k8s.io/dns-out created
[node-1]$ ./matrix.sh
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      o              o              x            
demo/other       x              x              x            
guest/client     x              x              o            
guest/other      x              x              o            
```

## 差一个横杠：最容易写错的选择器组合

现在想加一条跨命名空间规则：只放行 `guest` 命名空间里的 `client` 来访问 notes，不放行 `guest/other`。下面两段 YAML 只差一个 `-` 横杠，结果却差了一大片。

先猜一下：在 `ingress[0].from` 下，如果写成两项（每项前各带一个 `-`）：第一项 `namespaceSelector` 选 `guest`，第二项 `podSelector` 选 `app: client`。那么 `guest/other` 能访问 notes 吗？

1. 不能，两个条件必须同时满足
2. 能，两项之间是「或者」关系，满足「在 guest 命名空间」或者「在 demo 命名空间且 app=client」任意一条就会放行
3. API Server 会拒绝创建，认为语法不合法

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

YAML 列表里的多个 `-` 条目是 OR 关系；只有把 `namespaceSelector` 和 `podSelector` 写在同一个 `-` 条目下面，才是 AND 关系。而且单独写的 `podSelector` 只匹配策略所在的命名空间。

</details>

看实测和 `kubectl describe netpol` 的对照：

```console
[node-1]$ cat 6-guest-or.yaml; kubectl apply -f 6-guest-or.yaml
# 本意：只放行 guest 里的 client。写成了列表里的两项
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: allow-guest, namespace: demo}
spec:
  podSelector: {matchLabels: {app: notes}}
  policyTypes: [Ingress]
  ingress:
  - from:
    - namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: guest}}
    - podSelector: {matchLabels: {app: client}}
    ports: [{port: 8080}]
networkpolicy.networking.k8s.io/allow-guest created
[node-1]$ ./matrix.sh
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      o              o              x            
demo/other       x              x              x            
guest/client     o              o              o            
guest/other      o              o              o            
[node-1]$ kubectl describe netpol allow-guest | sed -n "/Allowing ingress/,/Not affecting/p"
  Allowing ingress traffic:
    To Port: 8080/TCP
    From:
      NamespaceSelector: kubernetes.io/metadata.name=guest
    From:
      PodSelector: app=client
  Not affecting egress traffic
[node-1]$ cat 7-guest-and.yaml; kubectl apply -f 7-guest-and.yaml
# 本意：只放行 guest 里的 client。写成一项里的两个条件
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: allow-guest, namespace: demo}
spec:
  podSelector: {matchLabels: {app: notes}}
  policyTypes: [Ingress]
  ingress:
  - from:
    - namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: guest}}
      podSelector: {matchLabels: {app: client}}
    ports: [{port: 8080}]
networkpolicy.networking.k8s.io/allow-guest configured
[node-1]$ ./matrix.sh
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      o              o              x            
demo/other       x              x              x            
guest/client     o              o              o            
guest/other      x              x              o            
```

多一个横杠，两项变成「或者」，`guest/other` 就被放了进来；去掉第二个横杠、合并到同一个条目后，`guest/other` 变回 `x`。每次写完策略，随手敲一句 `kubectl describe netpol` 看里面是一个 `From:` 还是两个 `From:`，就能看出自己写的是「或者」还是「并且」。

## 老连接不断、底层规则与插件边界

接下来看三个常被忽略的边界。

第一，如果一条长连接已经建立好了，中途把放行它的策略删掉，这条连接会立刻断吗？

我们让一条 HTTP 长连接先发一次请求，中间在 22:19:15 删掉 `allow-client` 和 `client-out`，6 秒后再在同一条连接上发第二次请求。容器打印的 14:19 为 UTC，对应本地 22:19。

```console
[node-1]$ cat mark.txt; head -2 m.txt; echo "--- 之前就建立的那条连接："; cat long.txt; kubectl get netpol
22:19:15 删掉放行 client 的策略
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      x              x              x            
--- 之前就建立的那条连接：
14:19:13 HTTP/1.1 200 OK
14:19:21 HTTP/1.1 200 OK
14:19:21 ok
```

新建连接全被拦成了 `x`，但 6 秒后老连接依然拿到了 200。原因就在 node-2 上 Calico Felix 生成的 iptables 规则里。

我们把 `allow-client` 重新加回来，用 `rules.sh` 查进入 notes 网卡 `cali9395b5b0718` 前的那一串规则：

```console
[node-2]$ bash rules.sh 198.51.100.67
notes 的网卡是 cali9395b5b0718
-A cali-tw-cali9395b5b0718 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
-A cali-tw-cali9395b5b0718 -m conntrack --ctstate INVALID -j DROP
-A cali-tw-cali9395b5b0718 -m mark --mark 0x0/0x20000 -j cali-gi-RvqUkMwhrM4CbDmHnAIA
-A cali-tw-cali9395b5b0718 -m mark --mark 0x0/0x20000 -j cali-pi-_zak2nRm215l2EduZmpt
-A cali-tw-cali9395b5b0718 -m mark --mark 0x0/0x20000 -j DROP
-A cali-tw-cali9395b5b0718 -j DROP
-A cali-gi-RvqUkMwhrM4CbDmHnAIA -j cali-pi-_iGoG5TJK3tvCHLWPFYw
-A cali-gi-RvqUkMwhrM4CbDmHnAIA -m mark --mark 0x0/0x30000 -j cali-pi-_BlgYl-w-Rk3th3GBn0D
-A cali-pi-_zak2nRm215l2EduZmpt
-A cali-pi-_BlgYl-w-Rk3th3GBn0D -p tcp -m set --match-set cali40s:Flvg9p5V-rmIEy-zHseM3Az src -m multiport --dports 8080 -j MARK --set-xmark 0x10000/0x10000
-A cali-pi-_iGoG5TJK3tvCHLWPFYw -p tcp -m set --match-set cali40s:N7qB4dD1ts0--qbzE-HjtMk src -m multiport --dports 8080 -j MARK --set-xmark 0x10000/0x10000
集合 cali40s:Flvg9p5V-rmIEy-zHseM3Az：198.51.100.8 
集合 cali40s:N7qB4dD1ts0--qbzE-HjtMk：198.51.100.6 
```

排在第一行的就是 `conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT`：凡是已有连接的包，直接放行，根本不往下查策略。

这同时解释了回包为什么不用写出口规则，以及为什么删策略后老连接还能活。官方说明各插件对老连接的处理不做统一规定，应急止损时加完策略还要重建 Pod 断开存量连接。

往下看，策略组链 `cali-gi-` 依次跳往每条允许策略对应的链，把标签实时翻译成 `ipset`（Linux 内核专门存成批 IP 的高效集合），命中了就打一个允许标记；所有策略过完还没有标记，最后兜底 `DROP`。

Calico Felix 源码 `felix/rules/endpoints.go` 里正是按这个次序生成规则：先追加 `RELATED,ESTABLISHED` 放行规则，最后追加无标记即丢弃的兜底规则。

`felix/rules/endpoints.go:793-806`（Calico v3.31.7）

```go
	rules = append(rules,
		generictables.Rule{
			Match:  r.NewMatch().ConntrackState("RELATED,ESTABLISHED"),
			Action: allowAction,
		},
	)
	if !r.DisableConntrackInvalid {
		// Drop packets that aren't either a valid handshake or part of an established
		// connection.
		rules = append(rules, generictables.Rule{
			Match:  r.NewMatch().ConntrackState("INVALID"),
			Action: r.IptablesFilterDenyAction(),
		})
	}
```

最后也是最容易踩空的边界：NetworkPolicy 只是存进 API Server 的一份声明，真正写规则拦包的是 CNI 插件。

下面换回只装了 flannel、没有装任何策略组件的集群，做一次独立对照，交上同一份 `1-deny-in.yaml`。这次对照没有启动 lab 上的测试程序，所以第三列显示 `x`，与策略无关：

```console
[node-1]$ kubectl -n kube-flannel get ds; kubectl apply -f pods.yaml >/dev/null 2>&1; kubectl wait --for=condition=Ready pod --all --timeout=60s >/dev/null; kubectl wait --for=condition=Ready pod --all -n guest --timeout=60s >/dev/null; kubectl apply -f 1-deny-in.yaml; sleep 5; kubectl get netpol; ./matrix.sh
NAME              DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE   NODE SELECTOR   AGE
kube-flannel-ds   3         3         3       3            3           <none>          80m
networkpolicy.networking.k8s.io/deny-in created
NAME      POD-SELECTOR   AGE
deny-in   <none>         5s
从哪里来   notes按地址 notes按名字 集群外的lab
demo/client      o              o              x            
demo/other       o              o              x            
guest/client     o              o              x            
guest/other      o              o              x            
```

API Server 照单全收，没有任何报错或警告，但前两列依然全是 `o`，一个包都没拦。检验策略是否生效，唯一靠谱的办法就是真的连一次。

另外，原生 NetworkPolicy 做不到四件事：写显式拒绝规则、记录被拦的包日志、按 Service 名字写规则、强制流量加密。需要这些能力时，要借助插件扩展策略或第九部分的服务网格。

下面这张互动图把刚才逐步收紧的几个阶段做成了可点击矩阵：先切上方阶段，再点矩阵里的不同 Pod 行，看右侧发起方出口、接收方入口与 DNS 出口三道门禁的开合变化（最后一步可切到 flannel 对照未执行状态）。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/network-policy)

## 总结

集群网络默认全通。要收紧它，NetworkPolicy 采用选中即隔离、只加不减、双向答应的白名单模型，规则里的端口写 Pod 端口，收紧出口时别忘了放行 53 端口的 DNS。

写跨命名空间选择器时留心一个横杠决定的 AND 与 OR，并且永远记得它依赖 CNI 插件落地执行。

到这里，第六部分里应用互相找得到、又能管住谁能找谁的链路就走通了。不过前面几课里配置全写死在 YAML 里，往 notes 里写的 `buy milk` 随 Pod 重建就丢了。从下一部分开始，我们来给应用的配置和数据找安身之处。

## 换个地方想一想

在安装了 Calico 的集群里，运维给 `demo` 命名空间加上了默认禁止全部 Egress 的策略，随后又放行了 `client` 到 `notes:8080` 的出口和 `notes` 的入口。结果从 `client` 访问 `http://198.51.100.67:8080/` 返回 200，访问 `http://notes.demo/` 却在 3 秒后报 `Resolving timed out`。最可能的原因是什么？

1. `notes` 没有配允许回包的 Egress 规则
2. `client` 的 Egress 策略没有放行到 CoreDNS（kube-system 的 53 端口 UDP/TCP）的流量
3. NetworkPolicy 里的端口应该写成 Service 端口 80 而不是 8080

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

按 IP 直接访问能通，说明 `client` 出口、`notes` 入口以及回包（由 conntrack 自动放行）和 8080 端口全都没有问题。报错 `Resolving timed out` 是典型的 DNS 查询包被出口策略静默丢弃，补上放行 53 端口的 Egress 规则即可恢复。

</details>

## 来源

2026-12-25 实测。主体部分在同名三台虚拟机换装的 Calico v3.31.7 集群同会话采集（22:17:06 至 22:20:49，Pod 地址与 flannel 集群不同，容器日志时间为 UTC）；flannel 不执行策略的那次对照为独立会话（22:27:53 至 22:29:19）。地址均为文档网段真实值。源码引自 Calico v3.31.7。

- [Network Policies](<https://v1-34.docs.kubernetes.io/docs/concepts/services-networking/network-policies/>)：选中即隔离、规则叠加、双向放行与原生能力边界官方说明
- [NetworkPolicy impact on existing connections](<https://v1-34.docs.kubernetes.io/docs/concepts/services-networking/network-policies/#networkpolicy-s-impact-on-existing-connections>)：策略变更对已建立连接的影响由插件自行决定
- [Calico Felix endpoints.go (conntrack)](<https://github.com/projectcalico/calico/blob/v3.31.7/felix/rules/endpoints.go#L781-L811>)：Calico 在策略链最前生成 RELATED,ESTABLISHED 放行规则的源码
- [Calico Felix endpoints.go (default drop)](<https://github.com/projectcalico/calico/blob/v3.31.7/felix/rules/endpoints.go#L700-L708>)：所有策略未放行时在链末尾默认丢弃的源码

## 相关的值班

- [redis 好好的，加购物车却一直报 500](policy-deny.md)

上一篇：[从集群外进来：Ingress、TLS 与 Gateway API](ingress-tls.md) · 下一篇：[配置与密钥：把环境差异从镜像里拆出来](config-secret.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
