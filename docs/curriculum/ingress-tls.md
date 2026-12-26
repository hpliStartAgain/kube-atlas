# 从集群外进来：Ingress、TLS 与 Gateway API

<a id="ingress-与-tls"></a>
<a id="步骤-1确认-ingressclass-与控制器存在"></a>
<a id="步骤-2读路由规则与-tls-声明"></a>
<a id="步骤-3核对证书-secret-的存在与类型"></a>
<a id="步骤-4分段请求定位故障层"></a>
<a id="步骤-5对照-gateway-api-的资源分工"></a>
<a id="ingress-控制器的控制循环与路由语义"></a>
<a id="gateway-api-分工与分段排障方法"></a>

第六部分 让应用互相找得到

集群内部的路已经全部通了，但用户在集群外面。多个网站怎样共用一个固定入口，HTTPS 在看到网页前做了什么，证书错和路由错又该怎么分清？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/ingress-tls) · 约 27 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

前面几课，集群内部的路都铺通了：跨节点网络能直连，Service 给会变的 Pod 挂上稳定地址，DNS 把名字翻译成 IP。

现在只剩最后一个方向：用户在集群外面。浏览器里敲下 `https://notes.example.com`，请求怎么走进集群？

本课我们在集群里部署两个网站：notes（返回 `# 这里是 notes`）和 blog（返回 `# 这里是 blog`），从集群外的实验机 lab（192.0.2.14）向集群发请求。

实验域名都用文档域名 example.com，curl 里加 `--resolve` 直接指定目标节点地址，相当于替 DNS 作答。

## 三级台阶：NodePort、LoadBalancer 与 Ingress

讲 Service 时我们见过第一级台阶：NodePort 在每台节点上开一个高位端口（比如 30080）对外接活。可没人会让用户记 192.0.2.11:30080，节点坏了还得换 IP。

于是有了第二级台阶：把 Service 的 type 写成 LoadBalancer，希望云厂商自动配一个固定公网地址并把流量转到各个节点的 NodePort 上。

我们在自建实验集群里建一个 LoadBalancer 类型的 notes-lb 看看：

```console
[node-1]$ kubectl apply -f lb.yaml; sleep 5; kubectl get svc notes-lb; kubectl describe svc notes-lb | grep -A3 Events
service/notes-lb created
NAME       TYPE           CLUSTER-IP      EXTERNAL-IP   PORT(S)        AGE
notes-lb   LoadBalancer   203.0.113.253   <pending>     80:31947/TCP   6s
Events:                   <none>
[lab]$ curl -s http://192.0.2.11:31947/
# 这里是 notes
```

EXTERNAL-IP 一直停在 `<pending>`，也没有报错事件。Kubernetes 自己不会造负载均衡器，它只把愿望记在对象里，等云厂商的控制器来认领；自建集群里没有这个控制器，就一直等。

但同时它照常分到了 NodePort 31947，直接连节点端口是通的，说明 LoadBalancer 建立在 NodePort 之上。

就算在公有云上拿到了外部地址，新的问题也来了：如果集群里有五十个网站，给每个 Service 都买一个 LoadBalancer 太浪费，证书也没法统一管。

于是有了第三级台阶：Ingress。它让集群只暴露一个统一入口，收到 HTTP 请求后按域名和路径分给不同的 Service。

实验前我们自己签了一套证书：根证书签中间证书，中间证书再签网站证书。删掉 notes-lb 后，先把两个网站的证书连同中间证书存成 Secret（专门存密钥一类内容的对象，第七部分细讲），再创建一份 Ingress 对象 sites，把 notes.example.com 交给 notes、把 blog.example.com 交给 blog：

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: {name: sites, namespace: demo}
spec:
  ingressClassName: traefik                 # 交给哪个控制器
  tls:
  - {hosts: [notes.example.com], secretName: notes-tls}
  - {hosts: [blog.example.com],  secretName: blog-tls}
  rules:
  - host: notes.example.com
    http: {paths: [{path: /, pathType: Prefix, backend: {service: {name: notes, port: {number: 80}}}}]}
  - host: blog.example.com
    http: {paths: [{path: /, pathType: Prefix, backend: {service: {name: blog, port: {number: 80}}}}]}
```

提交证书和 Ingress，然后从 lab 访问 node-1 的 30080 端口：

```console
[node-1]$ kubectl create secret tls notes-tls --cert=pki/notes-chain.crt --key=pki/notes.key; kubectl create secret tls blog-tls --cert=pki/blog-chain.crt --key=pki/blog.key
secret/notes-tls created
secret/blog-tls created
[node-1]$ kubectl apply -f ingress.yaml; sleep 3; kubectl get ingress
ingress.networking.k8s.io/sites created
NAME    CLASS     HOSTS                                ADDRESS   PORTS     AGE
sites   traefik   notes.example.com,blog.example.com             80, 443   3s
[lab]$ curl -sS -m 2 http://192.0.2.11:30080/
curl: (7) Failed to connect to 192.0.2.11 port 30080: Connection refused
```

Ingress 创建成功了，域名也列得清清楚楚，但访问却直接被拒绝。原因和前面 LoadBalancer 一样：<strong>Ingress 本身只是一张写着转发愿望的声明，没有入口控制器去读它，集群里什么也不会发生。</strong>

## 装上控制器：七层路由按 Host 分流

我们装上入口控制器 Traefik v3.8.3（大家以前熟悉的 ingress-nginx 已宣布退役，维护至 2026 年 3 月）。

看一眼 `traefik.yaml` 里的清单：它就是一个普通的 Deployment，加上一份 ClusterRole（授予读取这些对象的集群权限声明，第八部分细讲）允许它 watch Ingress、Service、EndpointSlice 和 Secret。

外面再配一个把 80/443 映射到 30080/30443 的 NodePort Service 让集群外能连进来，没有任何内核特权。

不改刚才那份 Ingress 的一个字，装完 Traefik 后直接从 lab 连同一个地址和端口，只换请求头里的 Host：

```console
[node-1]$ kubectl apply -f traefik.yaml 2>/dev/null; kubectl -n ingress rollout status deploy traefik | tail -1
namespace/ingress configured
serviceaccount/traefik created
clusterrole.rbac.authorization.k8s.io/traefik created
clusterrolebinding.rbac.authorization.k8s.io/traefik created
ingressclass.networking.k8s.io/traefik created
deployment.apps/traefik created
configmap/traefik created
service/traefik created
deployment "traefik" successfully rolled out
[node-1]$ kubectl -n ingress get pod,svc
NAME                           READY   STATUS    RESTARTS   AGE
pod/traefik-5c95d67998-jz7lq   1/1     Running   0          3s

NAME              TYPE       CLUSTER-IP      EXTERNAL-IP   PORT(S)                      AGE
service/traefik   NodePort   203.0.113.140   <none>        80:30080/TCP,443:30443/TCP   3s
[lab]$ curl -s -w '[%{http_code}]\n' -H 'Host: notes.example.com' http://192.0.2.11:30080/
# 这里是 notes
[200]
[lab]$ curl -s -w '[%{http_code}]\n' -H 'Host: blog.example.com' http://192.0.2.11:30080/
# 这里是 blog
[200]
[lab]$ curl -s -w '[%{http_code}]\n' -H 'Host: other.example.com' http://192.0.2.11:30080/
404 page not found
[404]
```

三次访问的 IP 和端口完全一样，只有 HTTP 里的 Host 不同：notes 和 blog 各自到达对应服务，other.example.com 没有匹配规则，由入口自己直接回了一个 404。

像这样拆开 HTTP 报文、按域名或路径分流，叫做七层路由。前面两课讲的 Service 只看 IP 和端口（四层），看不到 HTTP 里的域名。

## 一次 HTTPS 请求：先握手，再说话

上面走的是明文 HTTP，网线上谁都能看清内容。换到 HTTPS（30443 端口），我们用 `curl -sv` 带着实验根证书 `--cacert pki/root.crt` 访问一次 notes.example.com，把看到正文之前的过程拆开看。

输出里的 Dec 25 18:01 是 UTC 时间，对应本地 12 月 26 日 02:01。

```console
[lab]$ curl --cacert pki/root.crt --resolve notes.example.com:30443:192.0.2.11 -sv https://notes.example.com:30443/ 2>&1 | grep -vE 'TLS header|bytes data|^[{}]|stream|Stream'
* Added notes.example.com:30443:192.0.2.11 to DNS cache
* Hostname notes.example.com was found in DNS cache
*   Trying 192.0.2.11:30443...
* Connected to notes.example.com (192.0.2.11) port 30443 (#0)
...
* TLSv1.3 (OUT), TLS handshake, Client hello (1):
* TLSv1.3 (IN), TLS handshake, Server hello (2):
* TLSv1.3 (IN), TLS handshake, Encrypted Extensions (8):
* TLSv1.3 (IN), TLS handshake, Certificate (11):
* TLSv1.3 (IN), TLS handshake, CERT verify (15):
* TLSv1.3 (IN), TLS handshake, Finished (20):
* TLSv1.3 (OUT), TLS change cipher, Change cipher spec (1):
* TLSv1.3 (OUT), TLS handshake, Finished (20):
...
* Server certificate:
*  subject: CN=notes.example.com
*  start date: Dec 25 18:01:05 2026 GMT
*  expire date: Jan  4 18:01:05 2027 GMT
*  subjectAltName: host "notes.example.com" matched cert's "notes.example.com"
*  issuer: CN=Lab Intermediate CA
*  SSL certificate verify ok.
...
> GET / HTTP/2
> Host: notes.example.com:30443
...
< HTTP/2 200 
< content-type: text/plain; charset=utf-8
< date: Fri, 25 Dec 2026 18:01:31 GMT
< x-served-by: notes-566ddd4df-6hcvh
< content-length: 18
< 
* Connection #0 to host notes.example.com left intact
# 这里是 notes
[lab]$ curl --cacert pki/root.crt --resolve notes.example.com:30443:192.0.2.11 -s -o /dev/null -w 'TCP 连上 %{time_connect}  握手完 %{time_appconnect}  首字节 %{time_starttransfer} 秒\n' https://notes.example.com:30443/
TCP 连上 0.000433  握手完 0.008979  首字节 0.010424 秒
```

按时间顺序，这次请求清晰地分成三段。

第一段是普通的 TCP 三次握手，0.4 毫秒连上 192.0.2.11:30443。

第二段是 TLS 握手：客户端发 `Client hello` 报出自己支持的加密方式和要找的域名；服务器回 `Server hello`、拿出证书并用私钥签名（`CERT verify`），证明证书确实归自己。

客户端核对三件事：谁签的（issuer）、名字对不对（subjectAltName matched）、有没有过期（expire date），全部通过才完成握手。

第三段才在建好的加密通道里发 `GET /` 并拿到 `# 这里是 notes`。注意证书的作用是证明身份，真正加密网页内容的是握手期间临时商量出来的对称密钥。

看最后那行耗时：TCP 连上只花了 0.4 毫秒，TLS 握手花了约 8.5 毫秒，总首字节 10.4 毫秒。这两台虚拟机离得很近，握手仍比建连慢得多，所以生产环境要尽量复用 HTTPS 长连接。

## 证书链与 SNI：同端口怎么选证书

这里有一个很自然的问题：notes.example.com 和 blog.example.com 共用同一个 IP 和 30443 端口，而且 HTTP 里的 Host 头要等加密建立之后才发。那在握手阶段，Traefik 怎么知道该递出哪一张证书？

办法是在握手第一句 Client hello 里加一个字段，叫 SNI（Server Name Indication），由客户端提前报出自己要访问哪个域名。

我们用 `openssl s_client` 换不同的 `-servername` 连同一个 192.0.2.11:30443，再把一次完整 HTTPS 请求在网线上的包抓下来，搜索里面有没有可读的明文字符串：

```console
[lab]$ openssl s_client -connect 192.0.2.11:30443 -CAfile pki/root.crt -servername notes.example.com < /dev/null 2>/dev/null | grep -E '^ *[0-9] s:|^ +i:|^Verify return code'
 0 s:CN=notes.example.com
   i:CN=Lab Intermediate CA
 1 s:CN=Lab Intermediate CA
   i:CN=Lab Root CA
Verify return code: 0 (ok)
[lab]$ openssl s_client -connect 192.0.2.11:30443 -CAfile pki/root.crt -servername blog.example.com < /dev/null 2>/dev/null | grep -E '^ *[0-9] s:|^ +i:|^Verify return code'
 0 s:CN=blog.example.com
   i:CN=Lab Intermediate CA
 1 s:CN=Lab Intermediate CA
   i:CN=Lab Root CA
Verify return code: 0 (ok)
[lab]$ openssl s_client -connect 192.0.2.11:30443 -CAfile pki/root.crt -noservername < /dev/null 2>/dev/null | grep -E '^ *[0-9] s:|^ +i:|^Verify return code'
 0 s:CN=notes.example.com
   i:CN=Lab Intermediate CA
 1 s:CN=Lab Intermediate CA
   i:CN=Lab Root CA
Verify return code: 0 (ok)
[lab]$ grep -aoE "[a-z]+\.example\.com|这里是|GET /" wire.txt | sort | uniq -c
      1 notes.example.com
```

先看证书链。s: 是证书主人，i: 是签发人。Traefik 一次给了两张证书：第 0 张是网站证书，由 Lab Intermediate CA 签发；第 1 张是中间机构证书，由 Lab Root CA 签发。

Lab Root CA 正是客户端 `-CAfile` 手里信任的根证书，这样从网站到中间再到根连成一条链，校验返回 0 (ok)。

再看 SNI。换一个 `-servername`，Traefik 就换出对应的证书。用 `-noservername` 什么都不说时，则拿出我们配的默认证书（不同控制器处理方式不同，有的会直接拒绝握手）。

最后一行抓包结果值得记住：网页正文「这里是」和 GET / 都加密成了乱码，但 notes.example.com 在网线上明文出现了一次，那就是 Client hello 里的 SNI。

HTTPS 藏得住请求路径和内容，但普通配置下藏不住你访问了哪个域名。

## 四种常见报错：分清停在握手还是停在路由

实际排查 HTTPS 故障时，很多人看到报错就去改 Ingress 规则。下面四个实验把最常见的四种错放在一起对照：

- 不给 `--cacert`，客户端不认识自签根证书；
- 信任了根证书，但访问没有配证书的 shop.example.com（Traefik 拿出默认的 notes 证书）；
- 握手时用 notes.example.com，进门后在 HTTP 头里故意写 `Host: shop.example.com`；
- 临时把 notes-tls Secret 换成不带中间证书的那一份（实验完再换回完整证书链并重启 Traefik）。

先猜一下：在情形 3 中，curl 用 `https://notes.example.com:30443/` 建立连接（所以 SNI 是 `notes.example.com`），但额外加了 `-H 'Host: shop.example.com'`。这次请求会报证书错误，还是返回 HTTP 404？

1. 会报证书错误，因为 Host 和证书上的名字不一致
2. 握手通过，进入加密通道后入口按 Host 找不到 shop 的规则，返回 404
3. 正常返回 `# 这里是 notes`，因为 SNI 已经选定了 notes

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

SNI 发生在 TLS 握手阶段，客户端用 URL 里的 `notes.example.com` 核对证书通过了；进门后发出的 HTTP 请求里 `Host` 是 `shop.example.com`，入口按 `Host` 查路由表找不到规则，返回 404。

</details>

看四种情形的真实输出：

```console
# ① 不认识这个签发者
[lab]$ curl -sS --resolve notes.example.com:30443:192.0.2.11 https://notes.example.com:30443/ 2>&1 | head -1
curl: (60) SSL certificate problem: unable to get local issuer certificate
# ② 证书上的名字对不上
[lab]$ curl --cacert pki/root.crt --resolve shop.example.com:30443:192.0.2.11 -sS https://shop.example.com:30443/ 2>&1 | head -1
curl: (60) SSL: no alternative certificate subject name matches target host name 'shop.example.com'
# ③ 证书没问题，但没有这个网站的规则
[lab]$ curl --cacert pki/root.crt --resolve notes.example.com:30443:192.0.2.11 -s -w '[%{http_code}]\n' -H 'Host: shop.example.com' https://notes.example.com:30443/
404 page not found
[404]
# ④ 把证书换成不带中间证书的那一份，再访问
[lab]$ curl --cacert pki/root.crt --resolve notes.example.com:30443:192.0.2.11 -sS https://notes.example.com:30443/ 2>&1 | head -1
curl: (60) SSL certificate problem: unable to get local issuer certificate
[lab]$ openssl s_client -connect 192.0.2.11:30443 -CAfile pki/root.crt -servername notes.example.com < /dev/null 2>/dev/null | grep -E '^ *[0-9] s:|^ +i:|^Verify return code'
 0 s:CN=notes.example.com
   i:CN=Lab Intermediate CA
Verify return code: 21 (unable to verify the first certificate)
```

这四类报错的分界线很清晰。

①、②、④ 全部停在 TLS 握手阶段，都是客户端自己拒绝的（curl 退出码 60），HTTP 请求还没有发出去，服务端访问日志里什么也看不到。

其中 ① 和 ④ 的 curl 报错一字不差，用 `openssl s_client` 看服务器递了几张证书就能分辨：④ 只递了第 0 张，少了中间证书，链条断在半路。

浏览器有时缓存过中间证书或会自动补齐，所以 ④ 经常表现为「浏览器打得开，程序里 curl 报错」。

③ 则是握手完全通过，进入 HTTP 阶段后，入口按 Host 找不到规则返回的 404。<strong>证书不对是客户端在握手时拒绝，改证书或信任链；返回 404 是入口路由没匹配上，改 Ingress 规则。</strong>

## 加密到哪里为止，以及控制器的控制循环

把完整证书链换回并重启 Traefik 后，我们追问一个关键问题：客户端到 Traefik 之间是加密的，那 Traefik 到后端 notes Pod 这一段也是加密的吗？

我们在 Traefik 所在节点的网卡上抓它发往后端的包（存进 back.txt），再对照 notes Pod 和 Service 的 IP：

```console
[lab]$ curl --cacert pki/root.crt --resolve notes.example.com:30443:192.0.2.11 -s https://notes.example.com:30443/
# 这里是 notes
[node-1]$ grep -aoE "IP [0-9.]+ > [0-9.]+|GET / HTTP.*|(Host|X-Forwarded-[A-Za-z]+|X-Real-Ip): .*" back.txt
IP 198.51.100.58.37794 > 198.51.100.73.8080
GET / HTTP/1.1
GET / HTTP/1.1
Host: notes.example.com:30443
X-Forwarded-For: 198.51.100.1
X-Forwarded-Host: notes.example.com:30443
X-Forwarded-Port: 30443
X-Forwarded-Proto: https
X-Forwarded-Server: traefik-5c95d67998-qkw5s
X-Real-Ip: 198.51.100.1
[node-1]$ kubectl get pods -l app=notes -o custom-columns=NAME:.metadata.name,IP:.status.podIP; kubectl get svc notes; kubectl -n ingress get pod -o custom-columns=NAME:.metadata.name,IP:.status.podIP
NAME                    IP
notes-566ddd4df-6hcvh   198.51.100.176
notes-566ddd4df-qdkzg   198.51.100.73
NAME    TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE
notes   ClusterIP   203.0.113.89   <none>        80/TCP    61s
NAME                       IP
traefik-5c95d67998-qkw5s   198.51.100.58
```

这段输出里藏着三条重要事实。

第一，在 Traefik 发往后端的网线上，直接读出了明文 `GET / HTTP/1.1`。加密在入口处就解开了，这种常见做法叫做 TLS 终止（TLS Termination）。如果想让后半段也加密，需要应用自己启 HTTPS，或留到第九部分的服务网格处理。

第二，Traefik 添上了 `X-Forwarded-Proto: https` 告诉应用用户侧是加密的，但 `X-Forwarded-For` 和 `X-Real-Ip` 写的却是 198.51.100.1（node-1 的 cni0），不是 lab 的 192.0.2.14。

因为 Traefik 自己走的是默认 Cluster 模式的 NodePort，进门前源地址已被 SNAT 改写，这正是 Service 一课讲过的 `externalTrafficPolicy`。生产里要保留真实源 IP，需改用 Local 或由前端负载均衡器透传。

第三，Traefik 发包的目的地是 198.51.100.73:8080（notes Pod IP），而不是 Service 的 ClusterIP 203.0.113.89。它自己盯着 EndpointSlice 挑后端，Service 在这里只起提供名单的作用。

另外，入口控制器同样是一个标准的控制循环。我们新增一份 `extra.yaml` 把 new.example.com 指给 notes，计时看多久生效、控制器有没有重启：

```console
[node-1]$ cat extra.yaml; kubectl apply -f extra.yaml; A=$(date +%s%N); until curl -sf -o /dev/null -H "Host: new.example.com" http://192.0.2.11:30080/; do sleep 0.02; done; echo "$(( ($(date +%s%N)-A)/1000000 )) 毫秒后生效"
# 新增一条规则：new.example.com 也去 notes
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: {name: extra, namespace: demo}
spec:
  ingressClassName: traefik
  rules:
  - host: new.example.com
    http: {paths: [{path: /, pathType: Prefix, backend: {service: {name: notes, port: {number: 80}}}}]}
ingress.networking.k8s.io/extra created
19 毫秒后生效
[node-1]$ kubectl -n ingress get pod
NAME                       READY   STATUS    RESTARTS   AGE
traefik-5c95d67998-qkw5s   1/1     Running   0          18s
```

几十毫秒后新域名就通了，Traefik 的重启次数依然是 0。它盯着 API Server 里的 Ingress 变化，在内存里实时更新转发表。

## Gateway API：把一张纸拆给三种人

Ingress 足够好用，但它有两个历史包袱。一是端口、证书、域名和转发规则全挤在同一份对象里，集群管理员和应用开发者不好分权。

二是按比例灰度分流这类常见需求没写进标准字段，只能靠各家控制器自己的注解，换控制器就得重写。

Kubernetes 官方已宣布 Ingress API 冻结不再加新功能（仍是稳定版，无移除计划），推荐的新一代标准是 Gateway API。

它把原来的一份 Ingress 拆成三种对象，对应三种角色：基础设施提供者建 `GatewayClass`，集群管理员在 ingress 命名空间建 `Gateway`（管开哪些端口、用哪张证书、允许哪些命名空间挂路由）。

应用开发者在自己的 demo 命名空间只写 `HTTPRoute`，专门管域名和分流权重。

我们装上 Gateway API v1.7.0 的 CRD（自定义资源定义，用来给集群扩充新对象类型，第九部分细讲），给 Traefik 打开 `--providers.kubernetesgateway` 参数，准备一份把 canary.example.com 按 90 比 10 分给 notes 和 blog 的配置。Traefik 容器内部把 HTTP 入口听在 8000 端口，前面的 NodePort Service 把节点的 30080 转到它的 8000，所以下面 `listeners` 写 8000、外部访问仍走 30080：

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: GatewayClass                 # 基础设施提供者：用哪种实现
metadata: {name: traefik}
spec: {controllerName: traefik.io/gateway-controller}
---
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway                      # 集群管理员：开哪些端口、用哪张证书、谁可以挂上来
metadata: {name: front, namespace: ingress}
spec:
  gatewayClassName: traefik
  listeners:
  - {name: web, port: 8000, protocol: HTTP, allowedRoutes: {namespaces: {from: All}}}
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute                    # 应用开发者：哪个域名去哪个 Service，各占多少
metadata: {name: canary, namespace: demo}
spec:
  parentRefs: [{name: front, namespace: ingress}]
  hostnames: [canary.example.com]
  rules:
  - backendRefs: [{name: notes, port: 80, weight: 90}, {name: blog, port: 80, weight: 10}]
```

提交这份配置，查看三类对象的状态，再从 lab 连续请求 200 次验证分流比例：

```console
[node-1]$ kubectl apply -f gateway.yaml; sleep 5; kubectl get gatewayclass; kubectl -n ingress get gateway; kubectl get httproute canary -o json | jq -c ".status.parents[0].conditions[] | {type,status,reason}"
gatewayclass.gateway.networking.k8s.io/traefik created
gateway.gateway.networking.k8s.io/front created
httproute.gateway.networking.k8s.io/canary created
NAME      CONTROLLER                      ACCEPTED   AGE
traefik   traefik.io/gateway-controller   True       5s
NAME    CLASS     ADDRESS   PROGRAMMED   AGE
front   traefik             True         5s
{"type":"Accepted","status":"True","reason":"Accepted"}
{"type":"ResolvedRefs","status":"True","reason":"ResolvedRefs"}
[lab]$ for i in $(seq 200); do curl -s -H "Host: canary.example.com" http://192.0.2.11:30080/ | head -1; done | sort | uniq -c
     20 # 这里是 blog
    180 # 这里是 notes
```

除了权限切分和标准权重字段（Traefik 按权重轮流，200 次恰好 180 比 20），每种对象还有清晰的 status 条件（Accepted、ResolvedRefs、Programmed）。写错引用或被权限拒绝时就能直接看到原因，而 Ingress 出了错，对象上往往看不出来。

下面这张互动图把一次 HTTPS 请求依次走过的 TCP 建连、TLS 握手（SNI 与证书链核对）、加密 HTTP 请求（Host 查路由）与明文转发到 Pod 串成四段：先点「下一步」走完正常流程，再切换不同故障逐步推进，看请求分别停在哪一段。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/ingress-tls)

## 总结

LoadBalancer 搭在 NodePort 之上，入口控制器自己也要靠它们暴露到集群外；Ingress 本身只是一份声明，靠普通 Deployment 跑起来的入口控制器以控制循环把规则翻译成七层路由。

HTTPS 在发 HTTP 之前先做 TLS 握手，靠第一句里的明文 SNI 挑选证书并核对完整证书链，加密通常在入口终止再以明文 HTTP 直连 Pod。

排障时先分清是客户端握手报错（证书链、签发者或域名不符）还是入口回 404（Host 没命中规则）。面向未来，Gateway API 把职责拆给了三类角色并补齐了标准权重与状态反馈。

到这里，集群内外的所有网络通路都已经打通：Pod 跨节点直连，Service 稳住后端，DNS 解析名字，外部请求也能按域名加密进来。

可全部打通之后，新的麻烦马上出现：如果测试命名空间里的程序也能直接连上生产服务甚至数据库，怎么把入口和出口收紧？下一课我们来看网络策略。

## 换个地方想一想

运维刚给 `notes.example.com` 换了一张新证书。用浏览器打开网页正常，但集群外的监控脚本用 `curl https://notes.example.com/` 却报 `curl: (60) SSL certificate problem: unable to get local issuer certificate`，而 Ingress 的访问日志里查不到这条请求。最可能的原因是什么？

1. Ingress 里的 `host` 规则拼错了，入口把请求拦掉了
2. 服务器 Secret 里只放了网站证书、漏掉了中间证书，导致证书链不完整，curl 在 TLS 握手阶段就拒绝了连接
3. notes Pod 没有启 HTTPS，导致入口转发失败

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

退出码 60 且服务端访问日志里没有任何记录，说明连接停在 TLS 握手阶段被客户端拒绝，还没到 Ingress 路由或后端转发这一步。浏览器有时会缓存或自动补全中间证书，而 curl 严格依赖服务器递出完整证书链，用 `openssl s_client` 检查服务器返回的证书张数即可确认。

</details>

## 来源

2026-12-26 实测，同一次会话（02:01:06 至 02:02:38）；Kubernetes v1.34.10，Traefik v3.8.3，Gateway API v1.7.0，lab 使用 curl 7.76.1 与 OpenSSL 3.2.2。实验使用临时自签三级证书与 example.com 文档域名，全部地址为文档网段真实值。

- [Ingress (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/services-networking/ingress/>)：Ingress 七层路由概念与 API 冻结说明
- [Gateway API (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/services-networking/gateway/>)：Gateway API 概念及从 Ingress 迁移指引
- [Gateway API Roles and Personas](<https://gateway-api.sigs.k8s.io/docs/concepts/roles-and-personas/>)：GatewayClass、Gateway 与 HTTPRoute 三种角色分工
- [Ingress NGINX Retirement](<https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/>)：ingress-nginx 退役与维护终止公告
- [RFC 8446: TLS 1.3](<https://www.rfc-editor.org/rfc/rfc8446#section-2>)：TLS 1.3 握手次序与证书验证规范
- [RFC 6066: TLS Extensions (SNI)](<https://www.rfc-editor.org/rfc/rfc6066#section-3>)：ClientHello 中明文 SNI 扩展的定义
- [Traefik Kubernetes Ingress Provider v3.8](<https://doc.traefik.io/traefik/v3.8/reference/install-configuration/providers/kubernetes/kubernetes-ingress/>)：Traefik 作为 Ingress 控制器的配置与默认证书机制

上一篇：[DNS：名字怎样变成地址](dns-path.md) · 下一篇：[网络策略：默认全通，怎样收紧](network-policy.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
