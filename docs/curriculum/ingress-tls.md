<a id="ingress-与-tls"></a>

# HTTPS 没通，先把入口分段看

从 IngressClass、路由规则和公开证书开始核对，再比较后端 Service 与 HTTPS 入口的请求。把 TLS、Host/path 匹配和后端访问分别定位。

## 本课问题

Ingress 已经创建，客户端还拿不到正文。怎样判断请求停在入口、证书校验、路由还是后端？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/ingress-tls) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1确认-ingressclass-与控制器存在"></a>

## 步骤 1：先找负责这个 Ingress 的控制器

读取 IngressClass 与控制器 Pod，确认哪个实现应接收这份声明，再检查它是否运行并提供入口。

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

示例 class 名为 nginx，controller 为 k8s.io/ingress-nginx。Ingress 的 ingressClassName 需要与目标 class 相符，控制器才会按其配置认领。标签因实现而异，这条 Pod 查询只适用于对应标签，查询为空还要核对实际部署。

Ingress 对象存在不表示入口已经可用。status.loadBalancer 的地址通常由控制器回报，长期为空是继续查认领、配置和入口发布的线索，单凭它不能断定控制器不存在。有些部署的地址回报方式也不同，需结合日志和实际入口访问。输出为教学推演。

</details>

<a id="步骤-2读路由规则与-tls-声明"></a>

## 步骤 2：逐项读 host、path 和证书引用

把 TLS 主机名、Secret 引用与 HTTP 的 Host/path 规则分开读，记录这份声明预期接收什么请求、交给哪个 Service。

### 先预测

TLS 已完成，HTTP 请求的 Host 与所有 rules.host 都不匹配，且没有其他匹配业务规则。在本课常见控制器模型中，会怎样处理？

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

这份规则使用 nginx class。TLS 段引用 atlas-tls，声明 atlas.example.com。HTTP 规则也匹配这个 host，将 Prefix 类型的 / 路径交给 atlas-web 的 80 端口。

TLS 选证书涉及 SNI（服务器名称指示，客户端在 TLS 握手中告知目标主机名）与证书覆盖范围，HTTP 路由才读取 Host 和 path，两者不能只靠修改一个 Host 头混为一谈。secretName 指向同命名空间的 kubernetes.io/tls Secret。pathType 可为 Exact、Prefix 或 ImplementationSpecific，后者由具体控制器解释。这里仅展示教学规则。

答案：第 1 项。

这里 TLS 已完成，判断的是后面的 HTTP 路由。没有匹配业务 host 时，通常交给默认后端，常见结果为 404，具体默认响应依控制器配置而定。

Host 不匹配本身不能倒推 TLS 已失败，也不表示后端连接失败。502 常提示网关在处理上游时出错，需要看日志与后端状态。可用 curl -v 分开观察握手和 HTTP 响应，再核对控制器访问记录。

</details>

<a id="步骤-3核对证书-secret-的存在与类型"></a>

## 步骤 3：只读核对证书对象与公开证书

先检查 Secret 类型和公开证书键，再在授权范围内核对域名与有效期。私钥内容不用于展示或导出。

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

期望类型为 kubernetes.io/tls，包含 tls.crt 与 tls.key，且 Secret 与 Ingress 位于同一命名空间。证书的主题备用名称（SAN）列出其覆盖的名称，应包含请求主机名，还要检查证书链与有效期。

第一条命令会显示类型和部分公开证书编码，第二条只读类型。这两条命令不输出私钥，也没有独立证明 tls.key 键存在、证书链完整或证书当前有效，不能把示例的一行类型当成所有检查都已完成。后续只读校验仍限于键存在性与公开证书。输出为教学推演。

</details>

<a id="步骤-4分段请求定位故障层"></a>

## 步骤 4：先访后端，再访 HTTPS 入口

从固定客户端分别发两次请求，记录直连 Service 的结果，以及入口握手和 HTTP 响应，比较多出来的处理环节。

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

教学样例里，后端 Service 返回正文，入口也完成握手并返回 200。它们分别验证两条访问路径，不能由客户端直连成功推断控制器到后端也必然可达。

握手或证书校验报错时，先核对 SNI、公开证书、信任链与时间。收到 HTTP 响应后，再按 Host/path 与控制器日志判断路由和上游。404、502 等是定位线索，不能仅靠状态码断定唯一原因，应用本身也可能返回这些状态。

本课模型在入口终止 TLS，后端使用 HTTP，其他实现也可能另配上游 TLS。--no-check-certificate 与 -k 只用于隔离测试中的证书校验问题，不证明信任链有效，也不能作为正式访问的配置。

</details>

<a id="步骤-5对照-gateway-api-的资源分工"></a>

## 步骤 5：在 Gateway API 中找到对应职责

若集群采用 Gateway API，先识别监听与路由分别存在哪些对象，再用相同的分段思路读取状态。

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

GatewayClass 表达基础设施实现，Gateway 定义监听端口、协议与证书引用，HTTPRoute 表达 HTTP 匹配与转发。GRPCRoute 则用于相应的 gRPC 路由。Ingress 与它们可以共存，具体能力由控制器支持情况决定。

跨命名空间后端或证书引用要按资源类型核对 ReferenceGrant 等授权，路由挂到监听器还要检查允许的 Route 范围，不能把所有跨命名空间关系都当成同一种引用。

没有安装相应 CRD 时，kubectl 通常提示资源类型不存在。No resources found 也可能只是资源类型已安装但还没有对象，两个结果需要分别读取。本步为教学推演。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="ingress-控制器的控制循环与路由语义"></a>

### 声明怎样成为入口正在使用的配置

Ingress 控制器 WATCH Ingress、IngressClass、Service、EndpointSlice 与 Secret 等对象，生成它所用的数据面配置。例如 nginx 实现会形成 server/location、upstream，按实现加载或 reload，并按配置回报 status.loadBalancer。WATCH 属于控制信息，实际 HTTP/TLS 请求由入口数据面处理。

Exact 精确匹配路径。Prefix 按路径段匹配，/foo 可匹配 /foo 与 /foo/bar，不匹配 /foobar。ImplementationSpecific 的解释由控制器决定。判断时要看实际已加载的配置，不能只看 API 对象写入成功。

本课采用入口 TLS 终止。secretName 指向同命名空间 kubernetes.io/tls Secret，SAN 需覆盖请求名。SNI 参与多证书选择，HTTP Host 与 path 参与后续路由，不能用一个层面的失败代替另一个层面的检查。

annotations 通常是实现扩展，不同控制器的支持范围与 TLS 行为存在差异。class 不匹配、控制器未认领、Secret 命名空间错误、把私有注解当通用语义，都值得逐项核对。Address 为空只是线索，仍要结合认领记录和入口发布配置判断。

<a id="gateway-api-分工与分段排障方法"></a>

### 从 Gateway 监听器到后端，逐段验证

GatewayClass 对应基础设施实现，Gateway 的监听器描述端口、协议和证书，HTTPRoute/GRPCRoute 描述匹配与转发。跨命名空间的目标引用按类型核对 ReferenceGrant，Route 与监听器的绑定范围也要分别检查。迁移前应核对当前实现的支持，不能只把资源名称一一替换。

请求在概念上经过客户端、负载均衡器（LB）或 NodePort 等入口、网关数据面、后端 Service 对应的 Pod。实现可能直接使用端点地址访问 Pod，不能把所有逻辑对象都画成报文实际经过的独立代理。

客户端直连后端可作一组对照，控制器自身访问后端是另一条路径。HTTP 测试带合适 Host，HTTPS 还需使用正确 SNI。curl -v 可区分握手与 HTTP 响应，-k/--no-check-certificate 仅在隔离测试中跳过证书校验，正式验证仍须完成信任与域名校验。

404 常与路由或默认后端有关，502 常与上游交互失败有关，503 常与无可用后端有关，具体需读控制器和应用记录。公开证书的有效期可用 openssl x509 -enddate -noout 查看，不接触私钥。不要仅因 502 就更换证书，也不要只看 404 就重启后端。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 | 这次请求使用什么名字和路径 |
| Ingress 控制器 | 入口实际加载了哪份配置 |
| Ingress 对象 | Host 与路径如何匹配 |
| TLS Secret | 公开证书覆盖哪些名字 |
| 后端 Service | 后端端口映射到了哪里 |
| 后端 Pod | 这次请求是否取得正文 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

访问 https://atlas.example.com 收到 502，从客户端直连后端 Service 能拿到正文。先核对哪项最有帮助？

1. 查控制器到后端的可达性与端口映射
2. 更换 TLS 证书
3. 修改 Ingress host 规则
4. 重启 CoreDNS

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

已经拿到 HTTP 层的 502，优先查入口的上游配置、端点选择、端口，以及控制器所在位置到后端的访问。客户端直连成功，不能代替控制器到后端路径的验证，也不能单凭 502 就确认是哪一项出错。

证书错误主要在 TLS 校验阶段检查，Host 改动需有路由不匹配的证据，重启 CoreDNS 则不能替代解析与连接记录。结合控制器错误日志和对应 EndpointSlice，更能区分缺少端点、端口错误或路径不可达。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

入口已经可达，怎样分开判断证书和路径？

本模型固定入口可达、配置已加载，客户端严格校验证书，SNI 与 Host 不变。证书链和域名正确，后端健康。只改变证书有效期与业务路径是否匹配。

| 组别 | 证书有效期 | HTTP 请求路径 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 当前仍有效 | 匹配业务路由 | TLS 校验通过，收到业务正文 | 模型中证书校验与路径匹配均满足，HTTP 请求转给健康后端并取得正文。 | 分别记录证书校验、请求路径和正文，再与入口已加载的规则核对。 |
| B | 当前仍有效 | 没有业务路由匹配 | TLS 校验通过，收到默认处理响应 | 证书有效，但请求未匹配业务路径，入口执行默认处理，响应状态依配置而定。 | 先确认 TLS 通过，再比较 Host、pathType、请求路径与默认处理记录。 |
| C | 已经过期 | 匹配业务路由 | 证书过期，HTTP 请求未发出 | 严格校验先因过期失败，路径虽然匹配，本次也没有验证 HTTP 业务转发。 | 只读核对公开证书有效期和客户端时间，再独立读取路径匹配规则。 |
| D | 已经过期 | 没有业务路由匹配 | 证书过期，HTTP 请求未发出 | 证书校验已经阻止请求继续，路径未匹配的问题尚未通过本次 HTTP 请求呈现。 | 分别核对公开证书与已加载路径，记录各自状态，证书恢复后还需验证 HTTP。 |

</details>

## 独立复现与预检

只在可丢弃测试集群创建临时 Namespace atlas-ingress 及其中 Deployment/Service/Secret/Ingress。需有可用 IngressClass 和控制器，并确认入口访问方式，节点可获取 busybox:1.36.1。命令使用 nginx class，必须先核对目标实现。先确认 Namespace 与 /tmp/atlas-tls.key、/tmp/atlas-tls.crt 路径可由本课独占创建，文件已存在时停止，不覆盖也不删除。临时私钥需保持本地受控、用后清理。无控制器时只能记录完整验证不支持。服务端 dry-run 需单独准备，下列序列没有该分支。Namespace 不属于本课、无 IngressClass、镜像不可用或入口不可达时停止，确认归属后清理。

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

预期与验证：有适用控制器并正确发布入口时，可检查其地址与状态，再分别验证后端 Service 和 HTTPS 入口。下列命令实际包含后端 Service 请求，没有完整入口请求，也没有服务端 dry-run，不能据此记为入口已验证。自签证书仅供隔离实验，有效期 2 天，跳过校验取得正文不证明证书可信。仅删除本课独占生成的证书和私钥。


## 清理

先核对归属，再执行 kubectl delete namespace atlas-ingress --wait=true，然后执行 kubectl get namespace atlas-ingress --ignore-not-found，确认没有输出。删除本课生成的本地临时证书与私钥，不能删除事先存在或归属不明的文件。只清理本课 Namespace 与临时文件，不修改控制器和全局配置。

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

- [沿 Service 查一次连接失败](service-path.md)
- [查一次 DNS，先从 resolv.conf 看起](dns-path.md)
- [清晨一批节点接连失联，新补的节点却没事](missing-rule.md)
- [给 client 加一条出站策略](network-policy.md)
- [发布进度和业务响应，分别看](rollout.md)

上一篇：[查一次 DNS，先从 resolv.conf 看起](dns-path.md) · 下一篇：[给 client 加一条出站策略](network-policy.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
