<a id="service-请求路径"></a>

# Pod 都好好的，经 Service 就是连不上

两个 web 后端挂在 atlas-web Service 下面，先改 selector、再改 targetPort，每次只动一个字段。每一步都对照 EndpointSlice 的地址、ready 和端口，再从 Service 和直连两条路各发一次请求。

## 本课问题

Pod 看着都正常，经 Service 的请求却失败了。先查哪几个字段，能最快缩小范围？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/service-path) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1采集健康基线"></a>

## 步骤 1：把配置和一次成功请求放在一起

先记下 Pod 标签、Service 字段、端点条件和一次请求，后面每次只改一个字段，才有基线可比。

### 操作

```bash
kubectl -n atlas-lab get pods -l app=web -o wide
kubectl -n atlas-lab get service atlas-web -o yaml
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://atlas-web.atlas-lab.svc.cluster.local/
```

<details>
<summary>看输出与解释</summary>

```text
NAME    READY   STATUS    IP           NODE
web-a   1/1     Running   192.0.2.11  node-1
web-b   1/1     Running   192.0.2.12  node-1

service/atlas-web: selector app=web, port 80, targetPort 8080, clusterIP 198.51.100.21
endpointslice: endpoints web-a(ready=true), web-b(ready=true), ports 8080/TCP

atlas-web-a
```

两个 Pod 都是 1/1 Running。Service 的 selector 是 app=web，port=80、targetPort=8080，EndpointSlice 列出两个 ready=true 的地址和 8080/TCP，客户端收到了 atlas-web-a。配置对不对、请求成没成功要分开读，光看 Pod 状态不够。

EndpointSlice 存的是控制信息。客户端请求 ClusterIP 以后，是节点的数据面挑一个后端转过去，HTTP 请求并不会送进 API Server 或者 EndpointSlice 对象。

证据说明：公开实验观察 k8s-service-selector 第 1 步，采于 2026-12-15。环境是 Kubernetes v1.34.10、containerd 1.7.29、单节点测试集群。真实 Namespace、地址和 UID 已省略，IP 做了教学映射，wget 的访问用 curl 命令展示，端点计数和正文保留实测值。

</details>

<details>
<summary>补充说明</summary>

这里把现场 BusyBox wget 的访问渲染成了 curl，地址是教学映射。正文和成功/失败保留实测的含义，但两个工具的退出码不是同一份原始值。

</details>

<a id="步骤-2只改-selector观察控制信息先变"></a>

## 步骤 2：只把 selector 改成 app=api

Pod 标签、进程和监听端口都不动，只改 Service 的 selector。然后读端点，从两条路各发一次请求，看各自怎么变。

### 先预测

两个 Pod 的标签还是 app=web，都 Ready。只把 Service 的 selector 从 app=web 改成 app=api，等更新收敛以后，会看到哪一组结果？

1. 端点仍为 2，控制器忽略不匹配的 selector
2. 端点归零，经 Service 失败，直连 Pod 仍成功
3. 端点仍为 2，kube-proxy 因标签不匹配拒绝请求
4. 端点归零，kubelet 随后重启两个 Pod

### 操作

```bash
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"selector":{"app":"api"}}}'
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://atlas-web.atlas-lab.svc.cluster.local/
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://192.0.2.11:8080/
```

<details>
<summary>看输出与解释</summary>

```text
service/atlas-web patched
endpointslice: endpoints []（空）

curl: (7) Failed to connect（经 Service 失败）
atlas-web-a（直连 Pod IP:8080 成功）
```

这次 EndpointSlice 的 endpoints 变成空的，经 Service 连不上，直连 192.0.2.11:8080 还是拿到 atlas-web-a。Service 要找的是 app=api，两个后端带的还是 app=web，控制器算不出能匹配的地址。

节点数据面收到更新以后，这个 Service 就没有可用的后端了。端点为空时是拒绝还是丢弃，取决于实现，光凭 curl 失败定位不到哪条内核规则。Pod 本身还在跑、也还就绪，改 selector 既没改 Pod 标签，也没重启容器。

patch 成功只说明对象写进去了。端点和节点规则还要异步更新，一般几秒内能看到变化，具体看队列和 WATCH 的状态，本课没有实测收敛要多久。

答案：第 2 项。

本实验里没有 app=api 的后端，按新 selector 算出来的端点集合是空的，经 Service 就失败了。Pod 的进程和监听都没变，直连照样成功，实测 restarts=0。

改完马上去读，端点可能还没变，这时候先看 patch 有没有生效、是不是还没收敛，别解释成控制器无视了 selector。kube-proxy 也不会每个请求都去查一遍 Pod 标签，它用的是算好的 Service/EndpointSlice 状态。端点不空、访问却失败的例子是 targetPort 写错，后面单独比。Service 字段的变更本身不会触发容器重启，要看 restartCount 和退出事件找别的原因。

证据说明：公开实验观察 k8s-service-selector 第 2 步，采于 2026-12-15，Kubernetes v1.34.10。原始 wget 经 Service rc=1，直连 rc=0，直连各后端的正文是 atlas-web-a/b。课文里的 curl 报错是教学呈现，Pod IP 是映射值。

</details>

<a id="步骤-3修回-selector-并重新采证"></a>

## 步骤 3：改回 app=web，再取一组结果

对象字段恢复以后，重新查端点、发请求，看匹配集合和实际访问是不是都跟上了，只看 patch 的返回不算。

### 操作

```bash
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"selector":{"app":"web"}}}'
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://atlas-web.atlas-lab.svc.cluster.local/
```

<details>
<summary>看输出与解释</summary>

```text
service/atlas-web patched
endpointslice: endpoints web-a(ready=true), web-b(ready=true), ports 8080/TCP

atlas-web-a
```

这次又出现了两个 ready=true 的端点，端口还是 8080，Service 请求返回 atlas-web-a。控制器重新算出匹配的 Pod、更新了 EndpointSlice，节点数据面再据此维护转发。

后端有几个，看端点状态。某次落到了谁，看那次的响应。一次拿到 atlas-web-a 只记录了这一次的选择，后面也不一定轮着来。

证据说明：公开实验观察 k8s-service-selector 第 3 步，采于 2026-12-15。端点数 2、原始请求 rc=0 和正文 atlas-web-a 是实测值，地址和 curl 命令是教学渲染。

</details>

<a id="步骤-4只改-targetport端点仍-ready-但请求失败"></a>

## 步骤 4：selector 不动，只改 targetPort

把 targetPort 从 8080 改成 80，Pod 和就绪检查都不动。比较端点的地址、ready 和端口，再从两条路各发一次请求。

### 操作

```bash
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"ports":[{"port":80,"targetPort":80}]}}'
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://atlas-web.atlas-lab.svc.cluster.local/
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://192.0.2.11:8080/
```

<details>
<summary>看输出与解释</summary>

```text
service/atlas-web patched
endpointslice: endpoints web-a(ready=true), web-b(ready=true), ports 80/TCP

curl: (7) Failed to connect（经 Service 失败）
atlas-web-a（直连 Pod IP:8080 成功）
```

两个端点的 ready 还是 true，但 ports 已经变成了 80/TCP。Service 请求失败，直连 Pod 的 8080 照样成功。这里的 readiness 检查的是 /work/ready 文件，管不到 Service 的端口映射。

数据面按新端口去连 PodIP:80，进程却还在 8080 上监听。这组只改了一个变量的对照，把这次故障指向了 targetPort 映射。直连测的是 PodIP:8080，下一步该去看 Service 选中的 PodIP:80 上有没有进程在听。

证据说明：公开实验观察 k8s-service-targetport 第 2 步，采于 2026-12-15，Kubernetes v1.34.10。实测两个 Ready 端点、slice 端口 80，原始 wget 经 Service rc=1、直连 8080 rc=0。curl 和 IP 是教学呈现。

</details>

<a id="步骤-5修回-targetport-并端到端验证"></a>

## 步骤 5：改回 8080，重新发 Service 请求

观察项和前面一样，读端点数、端口和就绪条件，再记下请求结果，验证这次恢复。

### 操作

```bash
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"ports":[{"port":80,"targetPort":8080}]}}'
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://atlas-web.atlas-lab.svc.cluster.local/
```

<details>
<summary>看输出与解释</summary>

```text
service/atlas-web patched
endpointslice: endpoints web-a(ready=true), web-b(ready=true), ports 8080/TCP

atlas-web-b
```

两个端点都在，ready=true，端口回到 8080，客户端收到 atlas-web-b。这次落到的后端和上次不一样，正说明两个就绪后端都可能被选中。

修好以后重新拿到的端点数、slice 端口、原始请求的退出码和正文，各说明一部分结果。读到 targetPort=8080 之后，还要拿客户端的退出码和正文去验实际访问。

证据说明：公开实验观察 k8s-service-targetport 第 3 步，采于 2026-12-15。正文 atlas-web-b 是实测值，一次响应只说明那一次落到了哪个后端。

</details>

<a id="步骤-6区分控制信息与数据转发"></a>

## 步骤 6：到节点数据面看转发配置

API 对象已经读过了，要是还想弄清 VIP 请求是怎么转发的，先看数据面是哪种模式，再在授权范围内只读检查对应的规则。

### 操作

```bash
kubectl -n kube-system get configmap kube-proxy -o yaml
# 仅在获准登录实验节点时执行（只读）：
iptables-save | grep -i atlas-web
```

<details>
<summary>看输出与解释</summary>

```text
kube-proxy configmap: mode 字段以集群实际配置为准（iptables / ipvs / nftables）
节点侧（教学推演样例）：KUBE-SVC-* 链包含两条概率 DNAT 规则，分别指向 192.0.2.11:8080 与 192.0.2.12:8080
```

先读 kube-proxy 的配置看 mode，再挑对应的检查方式。iptables 用规则挑后端、做 DNAT，IPVS 用内核负载均衡器，nftables 用它自己的规则集。实际模式以集群配置为准。

Cilium 这类替代实现可以接管 kube-proxy 的活，这时候没找到预期的 iptables 链，并不说明规则丢了。headless Service 的 clusterIP 是 None，没有这条 VIP 转发路径，DNS 直接返回后端地址。

</details>

<details>
<summary>补充说明</summary>

这里的 KUBE-SVC-\* 和概率 DNAT 是教学简化，没有采实际节点的规则，具体的链级关系要按目标实现去看。节点侧检查全程只读，不改转发规则。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="endpointslice-控制器从-selector-到端点的控制循环"></a>

### 改了 selector，EndpointSlice 是怎么跟着变的

EndpointSlice 控制器跑在 kube-controller-manager 里，调谐入口是 syncService（v1.34.0 pkg/controller/endpointslice/endpointslice\_controller.go 第 354 行）。informer 通过 LIST/WATCH 维护 Service 和 Pod，有变化就转成 key 放进工作队列。

调谐时，控制器按 Service 的 selector 找 Pod，再按地址类型、端口和就绪等条件算出期望的端点，和现有的 slice 比，提交差异。默认每个 slice 最多 100 个端点，可以用 --max-endpoints-per-slice 调，上限 1000。大一点的 Service 会拆成好几个 slice，单个对象就不会太大。

Service key 对应的对象已经没了，也要把它名下的 slice 清掉，删除同样算一种期望变化。对象还在不在、现状是不是已经符合期望，都在这一轮调谐里判断。

targetRef 关联到 Pod，ports 来自 Service targetPort 的解析。conditions.ready 表示这个端点有没有就绪资格，不能光凭地址出现了就推断出来。它一般跟着 Pod 就绪变，publishNotReadyAddresses 这类配置会改变它的语义。本课用的是普通 Service，selector 对照改的是地址集合，targetPort 对照改的是端口，两种改动都不直接动 Pod。默认表格能看到地址和端口，conditions.ready 要读 YAML、JSON 或指定字段。

<a id="kube-proxy-与替代数据面控制信息如何变成转发"></a>

### API 对象更新以后，请求由谁来转

kube-proxy WATCH Service 和 EndpointSlice，在节点上维护 VIP:port 到 PodIP:targetPort 的转发配置。iptables 模式下能看到 KUBE-SERVICES、KUBE-SVC-\* 这些链，按概率挑后端、执行 DNAT。规则规模随 Service 和端点数量一起涨，具体的更新范围和链结构随版本实现变化，教学示意不是节点实录。

IPVS 把 VIP 绑在 dummy 接口上，由内核 IPVS 做调度。nftables 用集合和 verdict map 这类结构组织规则。先用 kubectl -n kube-system get cm kube-proxy 看清实际模式，再去查对应的配置。

在本课的 DNAT 模型里，conntrack 记下正向连接的元组，回包再按反向关系还原，客户端看到的还是 Service 地址。替代数据面，比如 Cilium 的 kube-proxy replacement，可以用 eBPF 接管转换，也可以在 socket 层处理，检查方式要跟着实现走，iptables 在不在不能当通用的判断标准。

externalTrafficPolicy: Local 涉及外部流量保留客户端源 IP 和优先选本地后端，节点上没有本地端点时，这类流量可能被丢掉，要按入口方式去看。headless Service 没有 VIP 转发。端点 ready=true，目标端口照样可能写错。本课的 targetPort 对照就把这两个互不相干的条件分开了。

<a id="三层独立条件与排障顺序"></a>

### 从地址、就绪条件和端口缩小范围

本课的普通 Service 有三个检查项：selector 有没有选中目标 Pod，targetPort 和实际监听对不对得上，端点有没有就绪资格。这几项都看过以后，还要查客户端可达性、策略和数据面配置这些连接前提。

先读 EndpointSlice 的地址、端口和 conditions.ready。kubectl get endpointslices 的默认表不显示 ready，从 ENDPOINTS 那一列看不出后端有没有就绪。再直连预期的监听端口，比一比应用路径和 VIP 路径，需要的话接着看节点模式和规则。

selector 对照里，端点集合是空的，直连却成功。targetPort 对照里，地址和 ready 都没变，端口一改经 Service 就失败，直连 8080 照样成功。两组实验改的变量不同，要按各自的字段判断，Pod 状态、请求和数据面配置最好记在同一份排查记录里对着看。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- 客户端 Pod
- 节点数据面
- API Server
- EndpointSlice 控制器
- 后端 web-a
- 后端 web-b

| 区域 | 对象 |
| --- | --- |
| 请求发起节点 | 客户端 Pod、节点数据面 |
| 控制面 | API Server、EndpointSlice 控制器 |
| 后端节点 | 后端 web-a、后端 web-b |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| EndpointSlice 控制器 | API Server | 控制信息 | WATCH Service/Pod 并写入 EndpointSlice |
| 节点数据面 | API Server | 控制信息 | WATCH Service 与 EndpointSlice |
| 客户端 Pod | 节点数据面 | 请求转发 | 请求 ClusterIP:80 |
| 节点数据面 | 后端 web-a | 请求转发 | DNAT 到 PodIP:8080 |
| 节点数据面 | 后端 web-b | 请求转发 | DNAT 到 PodIP:8080（另一后端） |
| 后端 web-a | 客户端 Pod | 返回 | 响应沿 conntrack 原路返回 |
| 后端 web-b | 客户端 Pod | 返回 | 响应沿 conntrack 原路返回 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

EndpointSlice 里有 3 个 ready=true 的端点，端口 8080。客户端直接访问 ClusterIP 超时，直连每个 Pod IP:8080 却都成功。下一步先查什么？

1. 在客户端节点抓包，观察 SYN 是否到达后端 Pod
2. 删除 EndpointSlice，让控制器重建
3. 核对 Service targetPort 和节点数据面规则
4. 核对 CoreDNS 解析结果是否等于 ClusterIP

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

同一个客户端能直连被测端口，端点也不空、也就绪，那就先比 Service 的端口映射和节点上实际的转发配置，直接查 VIP 路径多出来的那几个条件。这是优先方向，按路径生效的策略这类问题还没排除。

抓包也能帮着定位 VIP 请求，不用等所有直连都失败才有用，但要先弄清模式、规则和采集范围再抓。直接删 slice 会改掉现场，控制器也可能按同样的期望再建回来。选 DNS 的，是没注意这次直接访问的就是 ClusterIP，解析根本没参与，换成域名失败了再去查解析。

</details>

## 独立复现与预检

用可丢弃的单节点测试集群，kubectl 要有权限建 Namespace atlas-lab 及其中的 Pod 和 Service。节点缓存了 busybox:1.36.1 或等价镜像，里面要有 sh、httpd、wget。Namespace 必须由本课独占创建，不和别的实验混用。碰到这几种情况就先停下：镜像拉不到，准入拒绝，已有同名 Namespace 不归本课，或者任何对象身份对不上。弄清归属以后再清理。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl create namespace atlas-lab
kubectl -n atlas-lab apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: web-a
  labels: {app: web}
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","printf '%s\n' atlas-web-a > /work/index.html; touch /work/ready; exec httpd -f -p 8080 -h /work"]
    ports: [{containerPort: 8080}]
    readinessProbe: {exec: {command: ["test","-f","/work/ready"]}, periodSeconds: 2}
    volumeMounts: [{name: work, mountPath: /work}]
  volumes: [{name: work, emptyDir: {sizeLimit: 1Mi}}]
---
apiVersion: v1
kind: Pod
metadata:
  name: web-b
  labels: {app: web}
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","printf '%s\n' atlas-web-b > /work/index.html; touch /work/ready; exec httpd -f -p 8080 -h /work"]
    ports: [{containerPort: 8080}]
    readinessProbe: {exec: {command: ["test","-f","/work/ready"]}, periodSeconds: 2}
    volumeMounts: [{name: work, mountPath: /work}]
  volumes: [{name: work, emptyDir: {sizeLimit: 1Mi}}]
---
apiVersion: v1
kind: Pod
metadata:
  name: client
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: busybox:1.36.1
    command: ["/bin/sh","-ec","exec sleep 3600"]
---
apiVersion: v1
kind: Service
metadata:
  name: atlas-web
spec:
  selector: {app: web}
  ports: [{port: 80, targetPort: 8080}]
EOF
kubectl -n atlas-lab wait --for=condition=Ready pod/web-a pod/web-b pod/client --timeout=90s
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"selector":{"app":"api"}}}'
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/ ; echo rc=$?
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"selector":{"app":"web"}}}'
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"ports":[{"port":80,"targetPort":80}]}}'
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/ ; echo rc=$?
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"ports":[{"port":80,"targetPort":8080}]}}'
kubectl -n atlas-lab exec client -- wget -T 2 -q -O - http://atlas-web/
```

预期与验证：基线 wget 应当返回 atlas-web-a 或 atlas-web-b。selector 改成 app=api 并收敛以后，端点集合是空的，请求 rc 非 0，改回去以后恢复。targetPort=80 的对照里，预期地址还在、ready=true，经 Service 失败，直连监听端口 8080 成功，改回去以后恢复。下面的命令没有每一步都列出全部端点和直连检查，没执行的检查不能算成 lab 已经拿到的证据。每个结论都要有对应的状态和请求读数。


## 清理

看清 atlas-lab 是本课建的、标签和对象身份都对得上以后，执行 kubectl delete namespace atlas-lab --wait=true，然后执行 kubectl get namespace atlas-lab --ignore-not-found，应当没有输出。发现多出来的对象或身份对不上，就别删，停下来报告管理员。

## 关联实测

- [两个 Pod 都 Ready，再看 Service 选中了谁](observation-k8s-service-selector.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。
- [端点 Ready，还要对照目标端口](observation-k8s-service-targetport.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。
- [不 Ready 的 Pod，直连还能回包吗](observation-k8s-readiness.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：步骤 1–5 的端点计数、端口、原请求退出码和正文取自公开实验观察《两个 Pod 都 Ready，再看 Service 选中了谁》（k8s-service-selector）与《端点 Ready，还要对照目标端口》（k8s-service-targetport），事实日期为 2026-12-15。实际客户端为 BusyBox wget，课文以 curl 呈现访问行为，地址、Namespace 与 UID 作教学映射。curl 错误码与 wget 的原 rc 分别解释，不视为逐字相同的工具输出。

步骤 6 的节点规则与收敛描述为教学推演，未现场采集。浏览器修改 selector、端口或就绪数的结果属于教学模拟。现场后端是 API 直接创建的独立 Pod，未创建 Deployment。

内容修订：1。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点可丢弃测试集群

- [Kubernetes 文档：EndpointSlice](<https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/>)
- [Kubernetes 文档：Service](<https://kubernetes.io/docs/concepts/services-networking/service/>)
- [Kubernetes 文档：虚拟 IP 与 kube-proxy 模式](<https://kubernetes.io/docs/reference/networking/virtual-ips/>)
- [Kubernetes 文档：调试 Service](<https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/>)
- [v1.34.0 源码：EndpointSlice 控制器 syncService](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/endpointslice/endpointslice_controller.go#L354>)

</details>

## 关联课程与演练

- [两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md)
- [删掉一个 ready 文件，哪些状态会跟着变](probes.md)
- [外部域名偶尔慢，集群内名字却很快](dns-path.md)
- [删掉一个 Pod，怎么又冒出来一个？](controllers.md)
- [后端已经回包了，客户端为什么还在等？](route-nat.md)

上一篇：[删掉一个 ready 文件，哪些状态会跟着变](probes.md) · 下一篇：[外部域名偶尔慢，集群内名字却很快](dns-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
