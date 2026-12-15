# Ingress 与 TLS

把 HTTPS 请求拆成入口、TLS 终止、主机路由与后端转发四段，理解 Ingress 只是声明、控制器才是实现，并用分段请求定位证书、路由与后端故障。

从 API 对象到请求成功 · 第 10 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/ingress-tls) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 客户端 | 核对请求名与路径 |
| Ingress 控制器 | 实际加载了哪些配置 |
| Ingress 对象 | 主机和路径如何匹配 |
| TLS Secret | 公开证书适用哪些域名 |
| 后端 Service | 端口映射通向哪里 |
| 后端 Pod | 请求能否取得业务正文 |

## 本课问题

Ingress 对象创建后，HTTPS 请求为什么仍然不通？

## 步骤 1：确认 IngressClass 与控制器存在

Ingress 是声明，控制器才是实现。没有控制器时对象创建成功也不会生效。

### 操作

```bash
kubectl get ingressclass
kubectl get pods -A -l app.kubernetes.io/name=ingress-nginx
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
NAME    CONTROLLER             PARAMETERS   AGE
nginx   k8s.io/ingress-nginx   <none>       10d
（教学推演样例；控制器标签因实现而异，以实际集群为准）
```

IngressClass 声明由哪个控制器负责；控制器 Pod 必须运行并监听入口。Ingress 的 spec.ingressClassName 要匹配对应 class，否则可能被忽略。status.loadBalancer 里的 Address 由控制器写回，长期为空通常说明没有控制器认领。输出为教学推演样例。

</details>

## 步骤 2：读路由规则与 TLS 声明

host、path、pathType 与 backend 决定请求去向，tls 段决定证书来源。逐字段核对。

### 先预测

请求的 Host 头与 Ingress 所有 rules.host 都不匹配，先预测控制器会怎么处理？

1. 交给默认后端或返回 404
2. TLS 握手失败
3. 返回 502 Bad Gateway
4. 转发到任意一个后端

### 操作

```bash
kubectl -n atlas-ingress get ingress atlas-web -o yaml
kubectl -n atlas-ingress describe ingress atlas-web
```

<details>
<summary>展开观察、解释与预测答案</summary>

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

tls.hosts 要覆盖请求的主机名，secretName 指向同命名空间的 kubernetes.io/tls 类型 Secret；rules.host 与请求 Host 头匹配后才进入 path 匹配。pathType 有 Exact（精确）、Prefix（按路径段前缀）与 ImplementationSpecific（由控制器解释）。输出为教学推演样例。

答案：第 1 项。

主机路由不匹配时请求落到控制器的默认后端（未配置则 404），TLS 终止在此之前已完成。如何区分其他选项：TLS 握手失败发生在证书与 SNI 不匹配或证书无效时，curl 报证书错误而不是 HTTP 状态码；502 表示控制器找到了路由但连不上后端；转发到任意后端不符合路由语义。用 curl -v 观察握手是否完成、返回码是多少，再对照控制器日志即可区分这三层。

</details>

## 步骤 3：核对证书 Secret 的存在与类型

证书问题要在握手层定位。只检查 Secret 类型与键存在，不读取私钥内容。

### 操作

```bash
kubectl -n atlas-ingress get secret atlas-tls -o jsonpath='{.type} {.data.tls\.crt}' | cut -c1-40
kubectl -n atlas-ingress get secret atlas-tls -o jsonpath='{.type}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
kubernetes.io/tls
（教学推演样例；仅确认类型与 tls.crt 键存在，不输出私钥）
```

TLS Secret 类型必须是 kubernetes.io/tls，含 tls.crt 与 tls.key 两个键，且与 Ingress 同命名空间。证书 SAN 要覆盖请求主机名，链要完整，有效期要覆盖当前时间。排查时只核对存在性、类型与公开证书的有效期，不导出私钥。输出为教学推演样例。

</details>

## 步骤 4：分段请求定位故障层

一次 HTTPS 请求经过入口、TLS、路由、后端四段，分段验证才能归因。

### 操作

```bash
kubectl -n atlas-ingress exec client -- wget -T 2 -q -O - http://atlas-web/
kubectl -n atlas-ingress exec client -- sh -c 'wget -T 2 -q -O - --no-check-certificate https://atlas.example.com/ --header "Host: atlas.example.com"'
# 或从可访问入口的机器：curl -vk --resolve atlas.example.com:443:<入口地址> https://atlas.example.com/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
直连后端 Service：返回 atlas-web 正文
经入口 HTTPS：握手完成，返回 200 与正文
（教学推演样例；--no-check-certificate/-k 仅用于隔离证书校验，不代表生产可接受）
```

直连后端 Service 成功说明应用正常；经入口请求若握手失败查证书与 SNI，若 404 查 host/path 路由，若 502 查控制器到后端的端点与端口。TLS 在控制器终止，后端通常是 HTTP，两段证书配置不同。输出为教学推演样例。

</details>

## 步骤 5：对照 Gateway API 的资源分工

Gateway API 是 Ingress 的演进方向，理解资源分工有助于读懂新集群的入口配置。

### 操作

```bash
kubectl get gatewayclass
kubectl get gateway,httproute -A
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（教学推演样例：未安装 Gateway API CRD 时命令返回 No resources found 或资源类型不存在）
```

Gateway API 把职责拆成 GatewayClass（基础设施提供方）、Gateway（监听端口、协议与证书）与 HTTPRoute（路由规则），角色分离更清晰，跨命名空间引用需要 ReferenceGrant 授权。它与 Ingress 可共存，迁移要按控制器支持情况评估。本步为教学推演，资源是否存在以集群为准。

</details>

## 原理深读

### Ingress 控制器的控制循环与路由语义

Ingress 控制器 WATCH Ingress、IngressClass、Service、EndpointSlice 与 Secret，把声明渲染成自身配置（如 nginx 的 server/location 与 upstream），reload 后生效，并把入口地址写回 Ingress 的 status.loadBalancer。这条 WATCH 链路是控制信息，实际请求由控制器进程在数据面转发。

pathType 语义：Exact 精确匹配路径，Prefix 按路径段前缀匹配（/foo 匹配 /foo 与 /foo/bar，不匹配 /foobar），ImplementationSpecific 交给控制器解释。TLS 在控制器终止：secretName 指向同命名空间的 kubernetes.io/tls Secret，证书 SAN 必须覆盖 host，SNI 决定多证书时选哪张。

注解（annotations）是控制器私有扩展，不同实现差异大，官方文档明确提示各控制器 TLS 特性存在差距。常见反例：创建了 Ingress 但没有控制器认领（Address 长期为空）；ingressClassName 写错被忽略；Secret 放在别的命名空间；把控制器特有注解当作通用语义。排障先确认控制器存在与认领，再读规则，最后分段请求。

### Gateway API 分工与分段排障方法

Gateway API 的资源模型是 GatewayClass（由基础设施提供方定义，类似 IngressClass）、Gateway（定义监听器：端口、协议、证书引用）与 HTTPRoute/GRPCRoute（定义匹配与转发），路由与监听分离，支持跨命名空间引用但需 ReferenceGrant 显式授权。请求路径仍是客户端 → 入口（LB/NodePort）→ 控制器/数据面 → 后端 Service → Pod。

分段排障：直连后端 Service 隔离应用层；带 Host 头请求入口隔离路由层；用 -k/--no-check-certificate 隔离证书校验层（仅测试用，生产必须修复证书而不是跳过校验）；curl -v 观察 TLS 握手与 HTTP 状态码的分界。

状态码语义：404 多为路由不匹配，502 多为控制器连不上后端，503 多为无可用端点，TLS 错误在握手层。证书有效期可用 openssl x509 -enddate -noout 从公开证书读取，不接触私钥。反例：把 502 当证书问题换证书；把 404 当后端宕机重启 Pod；在生产用跳过校验掩盖证书过期。

## 迁移练习

curl https://atlas.example.com 返回 502，直连后端 Service 正常。最有区分度的检查是什么？

1. 检查控制器到后端的端点可达性与端口映射
2. 更换 TLS 证书
3. 修改 Ingress 的 host 规则
4. 重启 CoreDNS

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

502 表示控制器已匹配路由但无法从后端取得响应，直连 Service 正常说明应用本身可用，嫌疑在控制器侧的 upstream 配置、端点选择或端口映射。其他选项何时再考虑：更换证书适用于握手层证书错误，502 是 HTTP 层状态码，TLS 已终止成功；修改 host 适用于 404 路由不匹配；重启 CoreDNS 适用于解析失败，本题域名已解析且请求到达控制器。查控制器错误日志与对应 EndpointSlice 可直接区分端点缺失与端口错误。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

入口失败发生在证书校验还是路由匹配？

入口可达，控制器已加载配置。客户端严格验证证书，SNI 与 Host 固定。链与域名正确，后端健康。只改变有效期与路径匹配。

| 组别 | 证书有效期 | 请求路径 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 当前有效 | 匹配业务路由 | TLS 通过并取得业务正文 | 证书校验通过后，HTTP 路径命中业务规则并转发到健康后端。 | 分开记录证书验证结果、请求路径和返回正文，再对照控制器已加载的路由。 |
| B | 当前有效 | 无业务路由匹配 | TLS 通过，返回默认路由响应 | 证书有效只证明 TLS 这一层。未命中业务路径时进入控制器默认处理，状态码依实现而定。 | 确认 TLS 已通过，再对照 Host、pathType 与请求路径，读取默认路由的访问记录。 |
| C | 已经过期 | 匹配业务路由 | 证书过期，未发送 HTTP 请求 | 严格校验在证书层失败，业务路径即使匹配也没有被本次 HTTP 请求验证。 | 只读检查入口公开证书的有效期与客户端时间，再独立核对业务路由匹配条件。 |
| D | 已经过期 | 无业务路由匹配 | 证书过期，未发送 HTTP 请求 | 证书校验先失败，未匹配的业务路径尚未暴露。修复证书后仍需单独验证 HTTP 路由。 | 分别读取公开证书有效期和已加载的路径规则，记录两项差异，不能只靠 TLS 错误归因。 |

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限，允许创建临时 Namespace atlas-ingress 及其中 Deployment/Service/Secret/Ingress；集群需有可用 IngressClass 与控制器（kubectl get ingressclass 核对），入口访问方式按环境确定。无控制器时只执行服务端 dry-run 分支并记录不支持。停止条件：Namespace 非本课所有、无 IngressClass、镜像不可用或入口不可达时停止并清理。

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

预期与验证：有控制器时 Ingress 获得 Address，直连后端 Service 返回正文，经入口 HTTPS（测试用跳过证书校验）返回正文；无控制器时 dry-run 通过但 Address 为空，记录该分支不支持完整验证。ingressClassName 按集群实际 class 调整。自签证书仅用于实验，2 天有效期，私钥文件用后删除。

## 清理

kubectl delete namespace atlas-ingress --wait=true，再 kubectl get namespace atlas-ingress --ignore-not-found 确认为空；删除本地临时证书与私钥文件。只删除本课 Namespace 与本地临时文件，不改动控制器与全局配置。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课命令输出（IngressClass、规则、Secret 类型、请求结果）为教学推演样例，未在真实集群执行；Ingress TLS 结构、pathType 语义、Gateway API 资源模型依据所引官方文档。配套现场实验未覆盖 Ingress 与 TLS，完整验证依赖读者集群的控制器与入口，lab 已给出无控制器时的不支持分支。证书排查只涉及公开证书与存在性检查，不读取私钥。

- [Kubernetes 文档：Ingress（含 TLS）](<https://kubernetes.io/docs/concepts/services-networking/ingress/>)
- [Kubernetes 文档：Ingress 控制器](<https://kubernetes.io/docs/concepts/services-networking/ingress-controllers/>)
- [Kubernetes 文档：Gateway API](<https://kubernetes.io/docs/concepts/services-networking/gateway/>)
- [Gateway API 官方文档](<https://gateway-api.sigs.k8s.io/>)

## 关联课程与演练

- [service-path](service-path.md)
- [dns-path](dns-path.md)
- [missing-rule](missing-rule.md)
- [network-policy](network-policy.md)
- [rollout](rollout.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
