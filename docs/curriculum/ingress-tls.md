<a id="ingress-与-tls"></a>

# HTTPS 不通，先看卡在握手还是路由

一次 HTTPS 请求过入口要走三段，握手选证书、按 Host/path 找路由、再转给后端。先找到认领它的控制器，再把证书、路由规则和后端访问拆开，一段一段验。

## 本课问题

Ingress 建好了，客户端还是拿不到正文。请求到底停在哪一段，是证书、路由，还是后端？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/ingress-tls) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1确认-ingressclass-与控制器存在"></a>

## 步骤 1：先找是谁在接这个 Ingress

看 IngressClass 和控制器 Pod，弄清这份声明该归哪个实现管，那个实现有没有在跑。

### 操作

```bash
kubectl get ingressclass
kubectl get pods -A -l app.kubernetes.io/name=ingress-nginx
```

<details>
<summary>看输出与解释</summary>

```text
NAME    CONTROLLER             PARAMETERS   AGE
nginx   k8s.io/ingress-nginx   <none>       10d
（教学推演样例；控制器标签因实现而异，以实际集群为准）
```

示例里 class 叫 nginx，controller 是 k8s.io/ingress-nginx。Ingress 的 ingressClassName 要和它对上，控制器才会认领这份配置。

Ingress 对象建出来，入口不一定能用。status.loadBalancer 的地址一般由控制器回填，长期是空的，就顺着认领、配置加载和入口发布往下查。但地址空着，控制器也可能在跑。有的部署回报地址的方式不一样，要结合日志和实际访问来看。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。控制器 Pod 的标签因实现而异，这条查询只对带这个标签的部署有效，查出来为空要回头看实际怎么部署的。

</details>

<a id="步骤-2读路由规则与-tls-声明"></a>

## 步骤 2：把 host、path 和证书引用分开读

TLS 段和 HTTP 规则各读各的，记下这份声明打算接什么请求、交给哪个 Service。

### 先预测

握手已经成功了，可请求的 Host 和哪条 rules.host 都对不上，也没有别的业务规则能接。按本课常见的控制器模型，这个请求会怎样？

1. 进入默认后端处理，或返回 404
2. TLS 握手失败
3. 返回 502 Bad Gateway
4. 随机转发到某个业务后端

### 操作

```bash
kubectl -n atlas-ingress get ingress atlas-web -o yaml
kubectl -n atlas-ingress describe ingress atlas-web
```

<details>
<summary>看输出与解释</summary>

```text
spec:
  ingressClassName: nginx
  tls:
  - hosts: [atlas.example.com]
    secretName: atlas-tls
  rules:
  - host: atlas.example.com
    http:
      paths:
      - path: /
        pathType: Prefix
        backend:
          service:
            name: atlas-web
            port:
              number: 80
（教学推演样例）
```

TLS 段引用 atlas-tls，声明 atlas.example.com。HTTP 规则也匹配这个 host，把 Prefix 类型的 / 交给 atlas-web 的 80 端口。

两段管的是不同的事。握手时选证书看 SNI（服务器名称指示，客户端在握手里报的目标主机名）和证书覆盖了哪些名字，握手完了路由才读 Host 和 path。所以只改一个 Host 头，测不出证书那一段。secretName 指的是同命名空间里 kubernetes.io/tls 类型的 Secret。

答案：第 1 项。

握手已经过了，接下来判断的是 HTTP 路由。没有匹配的业务 host，通常交给默认后端，最常见的就是 404，具体回什么看控制器配置。

Host 和证书很容易被搅在一起。Host 不匹配，不代表握手出了问题，也不代表后端连不上。502 一般是网关跟上游打交道时出了错，要看日志和后端状态。用 curl -v 能把握手和 HTTP 响应分开看，再拿控制器的访问记录对一下。

</details>

<details>
<summary>补充说明</summary>

pathType 有 Exact、Prefix、ImplementationSpecific 三种，最后一种由具体控制器解释。这里只是教学规则。

</details>

<a id="步骤-3核对证书-secret-的存在与类型"></a>

## 步骤 3：只读查证书对象和公开证书

先看 Secret 的类型和公开证书键，再在授权范围内看域名和有效期。私钥不展示、不导出。

### 操作

```bash
kubectl -n atlas-ingress get secret atlas-tls -o jsonpath='{.type} {.data.tls\.crt}' | cut -c1-40
kubectl -n atlas-ingress get secret atlas-tls -o jsonpath='{.type}'
```

<details>
<summary>看输出与解释</summary>

```text
kubernetes.io/tls
（教学推演样例；仅确认类型与 tls.crt 键存在，不输出私钥）
```

期望的类型是 kubernetes.io/tls，里面有 tls.crt 和 tls.key，并且和 Ingress 在同一个命名空间。证书的主题备用名称（SAN）列着它覆盖哪些名字，请求的主机名得在里面，证书链和有效期也要看。

第一条命令会带出类型和一段公开证书编码，第二条只读类型。两条都不碰私钥。tls.key 在不在、证书链完不完整、证书当前有没有效，这两条命令都回答不了。示例里只打出一行类型，后面几项还没查。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演。后续的只读校验也只到键在不在、公开证书这一层。

</details>

<a id="步骤-4分段请求定位故障层"></a>

## 步骤 4：先打后端，再打 HTTPS 入口

从同一个客户端发两次请求，一次直连 Service，一次走入口的握手和 HTTP，看入口多出来的那几段。

### 操作

```bash
kubectl -n atlas-ingress exec client -- wget -T 2 -q -O - http://atlas-web/
kubectl -n atlas-ingress exec client -- sh -c 'wget -T 2 -q -O - --no-check-certificate https://atlas.example.com/ --header "Host: atlas.example.com"'
# 或从可访问入口的机器：curl -vk --resolve atlas.example.com:443:<入口地址> https://atlas.example.com/
```

<details>
<summary>看输出与解释</summary>

```text
直连后端 Service：返回 atlas-web 正文
经入口 HTTPS：握手完成，返回 200 与正文
（教学推演样例；--no-check-certificate/-k 仅用于隔离证书校验，不代表生产可接受）
```

样例里后端 Service 回了正文，入口也握手成功、回了 200。这是两条路径各自通了，客户端能直连后端，控制器到后端却不一定通。

握手或证书校验报错，就去看 SNI、公开证书、信任链和时间。已经收到 HTTP 响应，再按 Host/path 和控制器日志看路由和上游。404、502 只是线索，单看状态码定不了原因，应用自己也可能回这些码。

</details>

<details>
<summary>补充说明</summary>

本课模型在入口终止 TLS，后端走 HTTP，别的实现也可能给上游另配 TLS。--no-check-certificate 和 -k 只是在隔离测试里把证书校验摘出去，证明不了信任链没问题，也不能拿来当正式访问的配置。

</details>

<a id="步骤-5对照-gateway-api-的资源分工"></a>

## 步骤 5：换成 Gateway API，同样分段看

集群用的是 Gateway API 的话，先认清监听和路由各写在哪类对象里，再按同样的分段去读状态。

### 操作

```bash
kubectl get gatewayclass
kubectl get gateway,httproute -A
```

<details>
<summary>看输出与解释</summary>

```text
（教学推演样例：未安装 Gateway API CRD 时命令返回 No resources found 或资源类型不存在）
```

GatewayClass 代表基础设施实现，Gateway 写监听端口、协议和证书引用，HTTPRoute 写 HTTP 的匹配和转发，GRPCRoute 管 gRPC 路由。Ingress 可以和它们并存，能用到哪些能力看控制器支持什么。

跨命名空间引用后端或证书，要按资源类型看 ReferenceGrant 这类授权。路由想挂到监听器上，还得看监听器允许哪些 Route。这两件事各有各的规则，别当成同一种引用。

</details>

<details>
<summary>补充说明</summary>

本步为教学推演。没装相应 CRD 时，kubectl 一般提示资源类型不存在。No resources found 也可能是类型装了、只是还没有对象，两种结果要分开读。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="ingress-控制器的控制循环与路由语义"></a>

### 一份声明，怎么变成入口在用的配置

Ingress 控制器 WATCH Ingress、IngressClass、Service、EndpointSlice 和 Secret 这些对象，生成自己的数据面配置。拿 nginx 实现来说，会生成 server/location 和 upstream，按实现加载或 reload，再按配置回填 status.loadBalancer。WATCH 走的是控制信息，真正的 HTTP/TLS 请求由入口数据面处理。

Exact 是精确匹配路径。Prefix 按路径段匹配，/foo 能匹配 /foo 和 /foo/bar，匹配不了 /foobar。ImplementationSpecific 怎么解释由控制器决定。判断时要看实际加载进去的配置，API 对象写成功了不算数。

本课在入口终止 TLS。secretName 指向同命名空间的 kubernetes.io/tls Secret，SAN 要覆盖请求的名字。SNI 决定多张证书里选哪张，HTTP 的 Host 和 path 决定后面的路由，一层出了问题，不能拿另一层的检查顶替。

annotations 一般是各家实现的扩展，支持范围和 TLS 行为都不一样。常见的坑有 class 对不上、控制器没认领、Secret 放错命名空间、把某家私有注解当成通用语义，这些都值得一项项过。Address 为空只是条线索，还得结合认领记录和入口发布配置来判断。

<a id="gateway-api-分工与分段排障方法"></a>

### 从 Gateway 监听器到后端，一段段验

GatewayClass 对应基础设施实现，Gateway 的监听器写端口、协议和证书，HTTPRoute/GRPCRoute 写匹配和转发。跨命名空间的目标引用按类型看 ReferenceGrant，Route 和监听器的绑定范围也单独看。迁移前要先看当前实现支持什么，光把资源名一一换掉是不够的。

概念上，请求从客户端出发，经过负载均衡器（LB）或 NodePort 这类入口，到网关数据面，再到后端 Service 对应的 Pod。实现也可能直接拿端点地址去连 Pod，所以别把每个逻辑对象都画成报文真的会经过的一层代理。

客户端直连后端只能算一组对照，控制器自己去连后端是另一条路。HTTP 测试要带对 Host，HTTPS 还要带对 SNI。curl -v 能把握手和 HTTP 响应分开，-k/--no-check-certificate 只在隔离测试里跳过证书校验，正式验证还是要把信任和域名都校验完。

404 常跟路由或默认后端有关，502 常跟上游交互失败有关，503 常跟没有可用后端有关，具体要读控制器和应用的记录。公开证书的有效期用 openssl x509 -enddate -noout 就能看，不用碰私钥。看到 502 就去换入口证书，看到 404 就重启后端，这两种反应都走错了层。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 | 这次请求用的是什么名字和路径 |
| Ingress 控制器 | 入口实际加载的是哪份配置 |
| Ingress 对象 | Host 和路径是怎么匹配的 |
| TLS Secret | 公开证书覆盖了哪些名字 |
| 后端 Service | 后端端口映射到了哪里 |
| 后端 Pod | 这次请求有没有拿到正文 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

访问 https://atlas.example.com 回了 502，从客户端直连后端 Service 却能拿到正文。先查哪一项最有用？

1. 查控制器到后端的可达性与端口映射
2. 更换 TLS 证书
3. 修改 Ingress host 规则
4. 重启 CoreDNS

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

502 已经是 HTTP 层的回应，先看入口的上游配置、选到的端点、端口，以及从控制器所在的位置能不能连到后端。客户端直连通了，控制器到后端这条路还是要单独查。单凭 502 也定不了是哪一项错。

证书的问题主要在握手校验阶段暴露，换入口证书对这个上游 502 帮不上忙。改 Host 规则要先有路由不匹配的证据，重启 CoreDNS 也代替不了解析和连接记录。把控制器错误日志和对应的 EndpointSlice 放在一起看，更容易分清是没端点、端口错了，还是路不通。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

入口已经能连上，证书和路径的问题怎么分开看？

入口可达、配置已加载，客户端严格校验证书，SNI 和 Host 不变，证书链和域名都对，后端健康。只变证书有效期，以及请求路径能不能匹配业务路由。

| 组别 | 证书有效期 | HTTP 请求路径 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 当前仍有效 | 匹配业务路由 | TLS 校验通过，收到业务正文 | 证书校验和路径匹配都满足，请求转给健康的后端，拿到了正文。 | 把证书校验、请求路径和正文分别记下来，再和入口加载的规则对一遍。 |
| B | 当前仍有效 | 没有业务路由匹配 | TLS 校验通过，收到默认处理响应 | 证书有效，可路径没匹配上业务规则，入口走了默认处理，回什么状态看配置。 | 先看 TLS 是否通过，再比 Host、pathType、请求路径和默认处理的记录。 |
| C | 已经过期 | 匹配业务路由 | 证书过期，HTTP 请求未发出 | 严格校验先因为过期失败了，路径虽然能匹配，这次也没走到 HTTP 业务转发。 | 只读看公开证书的有效期和客户端时间，路径匹配规则另外单独读。 |
| D | 已经过期 | 没有业务路由匹配 | 证书过期，HTTP 请求未发出 | 证书校验已经把请求拦住了，路径对不上的问题，这次 HTTP 请求还没机会暴露。 | 公开证书和已加载路径分开看、分开记，证书恢复以后还要再验一次 HTTP。 |

</details>

## 独立复现与预检

只在可丢弃的测试集群里建临时 Namespace atlas-ingress，以及里面的 Deployment、Service、Secret 和 Ingress。集群要有可用的 IngressClass 和控制器，入口怎么访问要先弄清楚，节点能拉到 busybox:1.36.1。命令用的是 nginx class，先对一下目标实现是不是它。Namespace 和 /tmp/atlas-tls.key、/tmp/atlas-tls.crt 必须能由本课独占创建，文件已经存在就停下，不覆盖也不删。临时私钥只留在本地受控的地方，用完清掉。没有控制器时，只能记一句完整验证不支持。服务端 dry-run 要另外准备，下面的序列里没有这一支。碰到这几种情况就先停下：Namespace 不归本课，没有 IngressClass，镜像拉不到，或者入口不可达。弄清归属以后再清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-ingress
kubectl get ingressclass
kubectl -n atlas-ingress apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: atlas-web
spec:
  replicas: 1
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: busybox:1.36.1
        command: ["/bin/sh","-ec","printf '%s\n' atlas-web > /work/index.html; exec httpd -f -p 8080 -h /work"]
        ports: [{containerPort: 8080}]
        volumeMounts: [{name: work, mountPath: /work}]
      volumes: [{name: work, emptyDir: {sizeLimit: 1Mi}}]
---
apiVersion: v1
kind: Service
metadata:
  name: atlas-web
spec:
  selector: {app: web}
  ports: [{port: 80, targetPort: 8080}]
EOF
openssl req -x509 -nodes -newkey rsa:2048 -keyout /tmp/atlas-tls.key -out /tmp/atlas-tls.crt -days 2 -subj '/CN=atlas.example.com' -addext 'subjectAltName=DNS:atlas.example.com'
kubectl -n atlas-ingress create secret tls atlas-tls --cert=/tmp/atlas-tls.crt --key=/tmp/atlas-tls.key
kubectl -n atlas-ingress apply -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: atlas-web
spec:
  ingressClassName: nginx
  tls:
  - hosts: [atlas.example.com]
    secretName: atlas-tls
  rules:
  - host: atlas.example.com
    http:
      paths:
      - path: /
        pathType: Prefix
        backend:
          service:
            name: atlas-web
            port:
              number: 80
EOF
kubectl -n atlas-ingress get ingress atlas-web
kubectl -n atlas-ingress run client --image=busybox:1.36.1 --restart=Never --command -- /bin/sh -ec 'exec sleep 600'
kubectl -n atlas-ingress wait --for=condition=Ready pod/client --timeout=65s
kubectl -n atlas-ingress exec client -- wget -T 2 -q -O - http://atlas-web/
rm -f /tmp/atlas-tls.key /tmp/atlas-tls.crt
```

预期与验证：有合适的控制器、入口也发布对了，就能看它的地址和状态，再分别验后端 Service 和 HTTPS 入口。下面的命令实际只请求了后端 Service，没有完整的入口请求，也没有服务端 dry-run，所以不能记成入口已验证。自签证书只给隔离实验用，有效期 2 天，跳过校验拿到正文，不代表证书可信。只删本课自己生成的证书和私钥。


## 清理

先看清归属，再执行 kubectl delete namespace atlas-ingress --wait=true，然后执行 kubectl get namespace atlas-ingress --ignore-not-found，应当没有输出。删掉本课生成的本地临时证书和私钥，事先就有的或归属不明的文件不要动。只清本课的 Namespace 和临时文件，控制器和全局配置一概不改。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：IngressClass、规则、Secret 类型和请求结果均为教学推演，未在真实集群执行。Ingress TLS 结构、pathType 和 Gateway API 模型依据已登记的官方文档，实际状态码、地址回报与数据面行为仍取决于控制器。

配套现场实验未覆盖入口和 TLS。此 lab 的现有序列只包含后端访问，没有完整 HTTPS 或无控制器 dry-run 命令，不能视作已经完成这些验证。证书排查限于公开证书与键存在性，不读取私钥内容，生成临时私钥的路径需预先独占检查。

内容修订：1。

- [Kubernetes 文档：Ingress（含 TLS）](<https://kubernetes.io/docs/concepts/services-networking/ingress/>)
- [Kubernetes 文档：Ingress 控制器](<https://kubernetes.io/docs/concepts/services-networking/ingress-controllers/>)
- [Kubernetes 文档：Gateway API](<https://kubernetes.io/docs/concepts/services-networking/gateway/>)
- [Gateway API 官方文档](<https://gateway-api.sigs.k8s.io/>)

</details>

## 关联课程与演练

- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [外部域名偶尔慢，集群内名字却很快](dns-path.md)
- [清晨一批节点接连失联，新补的节点却没事](missing-rule.md)
- [加了一条出站策略，DNS 还查得动吗](network-policy.md)
- [请求一直成功，发布却卡住了](rollout.md)

上一篇：[外部域名偶尔慢，集群内名字却很快](dns-path.md) · 下一篇：[加了一条出站策略，DNS 还查得动吗](network-policy.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
