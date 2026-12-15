<a id="service-请求路径"></a>

# 沿 Service 查一次连接失败

两个 web 后端和一个 atlas-web Service，分别改变 selector 与 targetPort。对照 EndpointSlice 的地址、条件、端口，再用经 Service 和直连的请求判断哪一层发生变化。

## 本课问题

Pod 看起来都正常，经 Service 的请求却失败，先查哪些字段才能缩小范围？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/service-path) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1采集健康基线"></a>

## 步骤 1：把配置与成功请求放在一起

先记录 Pod 标签、Service 字段、端点条件和一次请求，后面每次只改一个字段，才有可比较的基线。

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

两行 Pod 都是 1/1 Running。Service 的 selector 是 app=web，port=80、targetPort=8080，EndpointSlice 列出两个 ready=true 地址和 8080/TCP，客户端收到 atlas-web-a。配置匹配与请求成功需要分别读取，不能只看 Pod 的状态。

EndpointSlice 保存控制信息。客户端请求 ClusterIP 后，由节点数据面选择后端并转发，不是把 HTTP 请求送进 API Server 或 EndpointSlice 对象。这里把现场 BusyBox wget 的访问行为渲染成 curl，地址为教学映射。正文与成功/失败保留实测含义，两个工具的退出码不能当作同一份原始值。

证据说明：公开实验观察 k8s-service-selector 第 1 步，采于 2026-12-15。环境为 Kubernetes v1.34.10、containerd 1.7.29、单节点测试集群。真实 Namespace、地址与 UID 已省略，IP 作教学映射，wget 访问以 curl 命令展示，端点计数与正文保留实测值。

</details>

<a id="步骤-2只改-selector观察控制信息先变"></a>

## 步骤 2：只把 selector 改为 app=api

保持 Pod 标签、进程和监听端口不变，只改 Service selector。接着读端点并从两条访问路径发请求，比较它们各自的变化。

### 先预测

两个 Pod 的标签仍是 app=web，均 Ready。只把 Service selector 从 app=web 改为 app=api，待更新收敛后会看到哪组结果？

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

这次 EndpointSlice 的 endpoints 变为空，经 Service 的连接失败，直连 192.0.2.11:8080 仍得到 atlas-web-a。Service 要找 app=api，而两个后端仍带 app=web，控制器没有计算出匹配地址。

节点数据面收到更新后，便没有这组 Service 的可用后端。空端点时具体采用拒绝还是丢弃等处理，取决于实现，不能仅凭 curl 失败定位某条内核规则。Pod 本身仍运行并就绪，selector 改动没有改 Pod 标签，也没有重启容器。

patch 成功只说明对象写入完成。端点与节点规则还需异步更新，通常可见秒级变化，实际取决于队列与 WATCH 等状态，本课没有实测收敛时长。

答案：第 2 项。

本实验没有 app=api 的后端，按新 selector 计算出的端点集合为空，经 Service 失败。Pod 进程和监听没有改变，直连仍成功，实测 restarts=0。

若马上读到的端点未变，先核对 patch 是否生效、是否尚未收敛，不能解释成控制器忽略 selector。kube-proxy 使用计算好的 Service/EndpointSlice 状态，不在每个请求中重新校验 Pod 标签。另一个端点非空却访问失败的例子是 targetPort 错误，后面会单独比较。Service 字段变更本身不触发容器重启，需用 restartCount 与退出事件核对其他原因。

证据说明：公开实验观察 k8s-service-selector 第 2 步，采于 2026-12-15，Kubernetes v1.34.10。原 wget 经 Service rc=1，直连 rc=0，直连各后端的正文为 atlas-web-a/b。课文的 curl 错误属于教学呈现，Pod IP 为映射值。

</details>

<a id="步骤-3修回-selector-并重新采证"></a>

## 步骤 3：改回 app=web，再取一组结果

对象字段恢复后，重新查端点和发请求，确认匹配集合与实际访问都已跟上，而不是只看 patch 的返回。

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

这次重新出现两个 ready=true 端点，端口仍为 8080，Service 请求返回 atlas-web-a。控制器重新计算匹配 Pod 并更新 EndpointSlice，节点数据面再据此维护转发。

判断后端数量要查端点状态，判断某次命中了谁再看该次响应。一次拿到 atlas-web-a 只记录这次选择，后续也未必轮流命中。

证据说明：公开实验观察 k8s-service-selector 第 3 步，采于 2026-12-15。端点数 2、原请求 rc=0 与正文 atlas-web-a 为实测值，地址和 curl 命令为教学渲染。

</details>

<a id="步骤-4只改-targetport端点仍-ready-但请求失败"></a>

## 步骤 4：保持 selector，只改 targetPort

把 targetPort 从 8080 改为 80，保持 Pod 与就绪检查不变。比较端点的地址、ready 和端口，再发两种路径的请求。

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

两个端点的 ready 仍为 true，但 ports 已变成 80/TCP。Service 请求失败，直连 Pod 的 8080 仍成功。这里的 readiness 检查 /work/ready 文件，并没有检查 Service 的端口映射。

数据面按新端口连接 PodIP:80，而进程仍监听 8080。这组单变量对照把本次故障指向 targetPort 映射。直连检查的是 PodIP:8080，接下来应核对 Service 所选的 PodIP:80 是否有进程监听。

证据说明：公开实验观察 k8s-service-targetport 第 2 步，采于 2026-12-15，Kubernetes v1.34.10。实测两个 Ready 端点、slice 端口 80，原 wget 经 Service rc=1、直连 8080 rc=0。curl 与 IP 是教学呈现。

</details>

<a id="步骤-5修回-targetport-并端到端验证"></a>

## 步骤 5：恢复 8080，重新发起 Service 请求

继续保留同样的观察项，读端点数、端口与就绪条件，再记录请求结果，验证这次恢复。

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

两个端点仍在，ready=true，端口回到 8080，客户端收到 atlas-web-b。本次返回的后端与前次不同，仍符合两个就绪后端都可被选择的条件。

修复后重新取得的端点数量、slice 端口、原请求退出码和正文，各自说明一部分结果。读到 targetPort=8080 后，再用客户端的退出码与正文确认实际访问。

证据说明：公开实验观察 k8s-service-targetport 第 3 步，采于 2026-12-15。正文 atlas-web-b 为实测值，一次响应仅说明该次命中的后端。

</details>

<a id="步骤-6区分控制信息与数据转发"></a>

## 步骤 6：到节点数据面核对转发配置

API 对象已经读过，若仍需解释 VIP 请求怎样转发，再先确认数据面模式，随后在授权范围内只读检查对应规则。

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

先读 kube-proxy 配置确定 mode，再选择对应检查方式。iptables 用规则选择后端并做 DNAT，IPVS 使用内核负载均衡器，nftables 使用自己的规则集。实际模式以集群配置为准。

Cilium 等替代实现可接管 kube-proxy 的职责，此时不能仅因没找到预期 iptables 链就认定规则丢失。headless Service 的 clusterIP 为 None，没有这条 VIP 转发路径，DNS 返回后端地址。

这里的 KUBE-SVC-\* 与概率 DNAT 描述是教学简化，未采集实际节点规则，具体链级关系需按目标实现核对。节点侧检查全程只读，不修改转发规则。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="endpointslice-控制器从-selector-到端点的控制循环"></a>

### selector 改动怎样变成 EndpointSlice 更新

EndpointSlice 控制器在 kube-controller-manager 中运行，调谐入口是 syncService（v1.34.0 pkg/controller/endpointslice/endpointslice\_controller.go 第 354 行）。informer 通过 LIST/WATCH 维护 Service 与 Pod，变化转成 key 进入工作队列。

调谐时，控制器按 Service selector 找 Pod，再根据地址类型、端口和就绪等条件计算期望端点，与现有 slice 比较并提交差异。默认每个 slice 最多 100 个端点，--max-endpoints-per-slice 可调整，上限 1000。较大的 Service 会拆成多个 slice，减少单个对象的体积。

Service key 对应的对象已经不存在时，也需要处理其名下 slice 的清理，删除同样是期望变化。对象是否存在、现有状态是否已符合期望，都要在本轮调谐中判断。

targetRef 关联 Pod，ports 来自 Service targetPort 的解析。conditions.ready 表达该端点的就绪资格，不应只由地址出现来推断。通常它随 Pod 就绪变化，publishNotReadyAddresses 等配置会改变相关语义。本课使用普通 Service：selector 对照改变地址集合，targetPort 对照改变端口，两种改动都不直接修改 Pod。默认表格能看地址与端口，conditions.ready 要读 YAML、JSON 或显式字段投影。

<a id="kube-proxy-与替代数据面控制信息如何变成转发"></a>

### API 对象更新之后，请求由谁转发

kube-proxy WATCH Service 与 EndpointSlice，在节点维护 VIP:port 到 PodIP:targetPort 的转发配置。iptables 模式可见 KUBE-SERVICES、KUBE-SVC-\* 等链，通过概率选择后端并执行 DNAT。规则规模随 Service 与端点数量增长，具体更新范围和链结构随版本实现变化，不能把教学示意当作节点实录。

IPVS 将 VIP 绑定在 dummy 接口，由内核 IPVS 做调度。nftables 用集合与 verdict map 等结构组织规则。先用 kubectl -n kube-system get cm kube-proxy 确认实际模式，再查相应配置。

在本课的 DNAT 模型中，conntrack 记录正向连接元组，回包再按反向关系还原，客户端看到 Service 地址。替代数据面如 Cilium 的 kube-proxy replacement 可通过 eBPF 接管转换，也可在 socket 层处理，检查方式要跟随实现，不能以 iptables 是否存在作为通用判据。

externalTrafficPolicy: Local 涉及外部流量保留客户端源 IP 与本地后端选择，节点缺少本地端点时可能丢弃该类流量，应按入口方式核对。headless Service 没有 VIP 转发。端点 ready=true 也不保证目标端口正确，本课 targetPort 对照保留了这两项相互独立的条件。

<a id="三层独立条件与排障顺序"></a>

### 从地址、就绪条件和端口缩小范围

本课普通 Service 的三个检查项是：selector 是否选到目标 Pod、targetPort 是否对应实际监听、端点是否具备就绪资格。核对这些字段后，还需检查客户端可达性、策略和数据面配置等连接前提。

先读 EndpointSlice 的地址、端口与 conditions.ready。kubectl get endpointslices 的默认表不展示 ready，不能从 ENDPOINTS 一列推出后端已就绪。再直连预期监听端口，比较应用路径与 VIP 路径，必要时继续核对节点模式和规则。

selector 对照中，端点集合为空而直连成功。targetPort 对照中，地址和 ready 保持，端口变化后经 Service 失败，直连 8080 仍成功。两组实验的变量不同，应按各自字段判断，并把 Pod 状态、请求与数据面配置对应到同一次排查记录。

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

EndpointSlice 有 3 个 ready=true 端点，端口为 8080。客户端直接访问 ClusterIP 超时，直连每个 Pod IP:8080 都成功。下一步先核对什么？

1. 在客户端节点抓包，观察 SYN 是否到达后端 Pod
2. 删除 EndpointSlice，让控制器重建
3. 核对 Service targetPort 和节点数据面规则
4. 核对 CoreDNS 解析结果是否等于 ClusterIP

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

同一客户端能直连被测端口，端点也非空且就绪，先比较 Service 的端口映射与实际节点转发配置，能直接检查 VIP 路径新增的条件。这是优先检查方向，并不能排除按路径生效的策略等其他问题。

抓包也能帮助定位 VIP 请求，应在确认模式、规则和采集范围后使用，不必等所有直连都失败才有价值。直接删除 slice 会改变现场，控制器也可能按相同期望重建。这里已经直接访问 ClusterIP，DNS 不参与这次寻址；若换成域名失败，再核对解析。

</details>

## 独立复现与预检

使用可丢弃的单节点测试集群，kubectl 需有创建 Namespace atlas-lab 及其中 Pod/Service 的权限。节点缓存 busybox:1.36.1 或等价镜像，包含 sh、httpd、wget。Namespace 必须由本课独占创建，不能与其他实验混用。镜像不可用、准入拒绝、已有同名 Namespace 不属于本课，或任何对象身份不符时停止，确认归属后清理。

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

预期与验证：基线 wget 应返回 atlas-web-a 或 atlas-web-b。selector 改成 app=api 并收敛后，端点集合为空，请求 rc 非 0，改回后恢复。targetPort=80 的对照预期地址仍在且 ready=true，经 Service 失败，直连监听端口 8080 成功，改回后恢复。下列命令没有逐步列出所有端点和直连检查，不能把未执行的检查当作 lab 已取得的证据。每个结论都需对应状态与请求读数。


## 清理

确认 atlas-lab 为本课创建且标签、对象身份匹配后，执行 kubectl delete namespace atlas-lab --wait=true，随后执行 kubectl get namespace atlas-lab --ignore-not-found，确认没有输出。发现额外对象或身份不符时停止删除并报告管理员。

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
- [一个 ready 文件，三处状态](probes.md)
- [查一次 DNS，先从 resolv.conf 看起](dns-path.md)
- [ReplicaSet 怎样处理副本变化](controllers.md)
- [后端回包了，客户端为什么还在等？](route-nat.md)

上一篇：[一个 ready 文件，三处状态](probes.md) · 下一篇：[查一次 DNS，先从 resolv.conf 看起](dns-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
