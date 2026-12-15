# Service 请求路径

沿 atlas-web 示例区分配置路径与网络路径：selector 决定端点集合，targetPort 决定连接目标，readiness 决定后端资格，kube-proxy 或替代数据面完成实际转发。

从 API 对象到请求成功 · 第 8 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/service-path) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：客户端 Pod
- 1：节点数据面
- 2：API Server
- 3：EndpointSlice 控制器
- 4：后端 web-a
- 5：后端 web-b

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

## 本课问题

两个 Pod 都 Ready，为什么经 Service 的请求仍可能失败？

## 步骤 1：采集健康基线

先同时拿到配置对象与真实请求结果，后续每次只改一个条件，才能把失败归因到具体字段。

### 操作

```bash
kubectl -n atlas-lab get pods -l app=web -o wide
kubectl -n atlas-lab get service atlas-web -o yaml
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://atlas-web.atlas-lab.svc.cluster.local/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
NAME    READY   STATUS    IP           NODE
web-a   1/1     Running   192.0.2.11  node-1
web-b   1/1     Running   192.0.2.12  node-1

service/atlas-web: selector app=web, port 80, targetPort 8080, clusterIP 198.51.100.21
endpointslice: endpoints web-a(ready=true), web-b(ready=true), ports 8080/TCP

atlas-web-a
```

基线包含三层事实：selector app=web 匹配两个 Pod；EndpointSlice 记录两个 ready=true 端点、端口 8080；经 Service 的请求返回正文。EndpointSlice 是控制信息，请求本身不经过 API Server，而由节点数据面转发。输出为教学渲染：现场客户端是 BusyBox wget，这里按接口约定用 curl 呈现同一行为，返回码与正文一致。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-service-selector 第 1 步；Kubernetes v1.34.10、containerd 1.7.29、单节点测试集群。真实 Namespace、地址与 UID 已省略，IP 为教学映射；wget 输出渲染为 curl，端点计数与正文保持实测值。

</details>

## 步骤 2：只改 selector，观察控制信息先变

selector 是 Service 与 Pod 之间唯一的集合条件。只改这一个字段，可以分离『端点集合变化』与『Pod 自身状态』。

### 先预测

把 selector 从 app=web 改成 app=api，两个 Pod 仍 Ready。先预测：EndpointSlice 端点数与请求结果会怎样？

1. 端点仍为 2，控制器忽略不匹配的 selector
2. 端点归零，Service 请求失败，直连 Pod 仍成功
3. 端点仍为 2，但 kube-proxy 因标签不匹配拒绝请求
4. 端点归零，kubelet 随之重启两个 Pod

### 操作

```bash
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"selector":{"app":"api"}}}'
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://atlas-web.atlas-lab.svc.cluster.local/
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://192.0.2.11:8080/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
service/atlas-web patched
endpointslice: endpoints []（空）

curl: (7) Failed to connect（经 Service 失败）
atlas-web-a（直连 Pod IP:8080 成功）
```

app=api 不匹配任何 Pod，EndpointSlice 控制器把端点清空，节点数据面随之撤掉转发规则，经 ClusterIP 的请求失败。两个 Pod 仍 Running 且 Ready，直连 Pod IP 成功：改 selector 不会重启 Pod，也不会修改 Pod 标签。控制信息的收敛是异步的，patch 返回成功不等于各节点规则已更新，通常秒级完成，具体延迟取决于控制器队列与 watch 链路，本课未实测该延迟。

答案：第 2 项。

selector 决定匹配集合：app=api 无匹配，控制器把端点清空，数据面没有可转发目标；Pod 生命周期不受 Service selector 影响，直连仍成功，实测 restarts=0。如何推翻其他选项：A 用 patch 后的 endpointslice 直接证伪，端点不会保持 2；若端点真的没变，先确认 patch 是否生效、观察是否早于控制器收敛，那时再考虑 A 的方向。C 的前半句在另一类故障里成立——targetPort 错误时端点保持 Ready 而请求失败（本课第 4 步），但端点数由控制器计算，kube-proxy 不校验标签，用 slice 端口字段即可区分这两种解释。D 用 restartCount 证伪；只有 liveness 失败、驱逐或手动删除才会重启，Service 字段变更不在其列。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-service-selector 第 2 步；Kubernetes v1.34.10。实测端点归零、经 Service 请求 rc=1、直连 rc=0 且正文分别为 atlas-web-a/b；课文渲染为 curl 错误文本，Pod IP 为教学映射。

</details>

## 步骤 3：修回 selector 并重新采证

修复后必须同时验证状态与业务，不能只看对象改回来了。

### 操作

```bash
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"selector":{"app":"web"}}}'
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://atlas-web.atlas-lab.svc.cluster.local/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
service/atlas-web patched
endpointslice: endpoints web-a(ready=true), web-b(ready=true), ports 8080/TCP

atlas-web-a
```

selector 恢复后控制器重新列举匹配 Pod 并写回端点，数据面恢复转发，请求再次返回正文。注意返回可能是 atlas-web-a 或 atlas-web-b：负载均衡在两个就绪端点间选择，单次请求的正文不能用来断言『只有一个后端工作』。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-service-selector 第 3 步；端点 2、请求 rc=0、正文 atlas-web-a 为实测值，IP 与客户端命令为教学渲染。

</details>

## 步骤 4：只改 targetPort，端点仍 Ready 但请求失败

就绪探针通过不代表端口映射正确。把 targetPort 从 8080 改成 80，可以证伪『端点 Ready 就能排除端口问题』。

### 操作

```bash
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"ports":[{"port":80,"targetPort":80}]}}'
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://atlas-web.atlas-lab.svc.cluster.local/
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://192.0.2.11:8080/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
service/atlas-web patched
endpointslice: endpoints web-a(ready=true), web-b(ready=true), ports 80/TCP

curl: (7) Failed to connect（经 Service 失败）
atlas-web-a（直连 Pod IP:8080 成功）
```

EndpointSlice 的端口跟随 targetPort 变为 80，两个端点仍 ready=true，因为就绪探针检查的是容器内 /work/ready 文件，与 Service 端口无关。数据面把请求 DNAT 到 PodIP:80，而进程监听 8080，连接失败。直连 8080 成功证明应用与 Pod 网络正常，故障被定位在端口映射这一层。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-service-targetport 第 2 步；Kubernetes v1.34.10。实测两个 Ready 端点、slice 端口 80、经 Service 请求 rc=1、直连 8080 rc=0；课文渲染为 curl，IP 为教学映射。

</details>

## 步骤 5：修回 targetPort 并端到端验证

与 selector 实验一样，修复的验收是状态加业务两项证据。

### 操作

```bash
kubectl -n atlas-lab patch service atlas-web --type=merge -p '{"spec":{"ports":[{"port":80,"targetPort":8080}]}}'
kubectl -n atlas-lab get endpointslices -l kubernetes.io/service-name=atlas-web -o yaml
kubectl -n atlas-lab exec client -- curl -s --max-time 2 http://atlas-web.atlas-lab.svc.cluster.local/
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
service/atlas-web patched
endpointslice: endpoints web-a(ready=true), web-b(ready=true), ports 8080/TCP

atlas-web-b
```

端口恢复后请求成功，本次返回 atlas-web-b。与修复前相比，端点计数、slice 端口、请求返回码和正文四项都要重新采集；只确认对象字段改回 8080 不构成完成。

证据说明：2026-12-15 现场实测节选，公开实验观察 k8s-service-targetport 第 3 步；正文 atlas-web-b 为实测值，说明负载均衡可能命中任一后端。

</details>

## 步骤 6：区分控制信息与数据转发

排障时要能回答『请求现在停在哪一层』。控制信息在 API 对象里，转发规则在节点内核或替代数据面里，两者要分别核对。

### 操作

```bash
kubectl -n kube-system get configmap kube-proxy -o yaml
# 仅在获准登录实验节点时执行（只读）：
iptables-save | grep -i atlas-web
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
kube-proxy configmap: mode 字段以集群实际配置为准（iptables / ipvs / nftables）
节点侧（教学推演样例）：KUBE-SVC-* 链包含两条概率 DNAT 规则，分别指向 192.0.2.11:8080 与 192.0.2.12:8080
```

kube-proxy 以 Service 与 EndpointSlice 为输入，在节点上维护转发规则；模式由配置决定，可选 iptables、IPVS、nftables，以集群实际配置为准。iptables 模式用概率 DNAT 选择后端，IPVS 用内核负载均衡器，nftables 用 nftables 规则集。替代数据面（如 Cilium 的 kube-proxy replacement）可以完全绕过 kube-proxy，此时查 iptables 规则没有意义，应查对应数据面的状态命令。headless Service（clusterIP: None）没有 VIP 转发，DNS 直接返回 Pod IP。本步节点侧输出为教学推演，未在现场采集；只读检查不修改任何规则。

</details>

## 原理深读

### EndpointSlice 控制器：从 selector 到端点的控制循环

EndpointSlice 控制器在 kube-controller-manager 内运行，入口是 syncService（v1.34.0 pkg/controller/endpointslice/endpointslice\_controller.go 第 354 行）。

它通过 informer LIST/WATCH Service 与 Pod，把 key 放入工作队列；调谐时列举 Service selector 匹配的 Pod，按就绪条件、地址类型与端口计算期望端点，再与现有 EndpointSlice 比较，只提交差异。

默认每个 slice 最多 100 个端点，可用 kube-controller-manager 的 --max-endpoints-per-slice 调整，上限 1000；大 Service 因此拆成多个 slice，避免单个 Endpoints 对象过大。

源码问题：syncService 收到一个不存在的 Service key 时会走哪条分支，为什么删除 Service 也要触发调谐？答案是删除分支会清理该 Service 名下的 slice，控制器以『期望状态减当前状态』驱动，删除同样是期望变化。

端点字段中 conditions.ready 来自 Pod 的 readiness 状态，targetRef 指向 Pod，ports 来自 Service 的 targetPort 解析。这解释了本课实测：selector 变化先反映为 slice 端点归零，targetPort 变化先反映为 slice 端口字段，两者都不触碰 Pod。

### kube-proxy 与替代数据面：控制信息如何变成转发

kube-proxy 在每个节点 WATCH Service 与 EndpointSlice，把 VIP:port 翻译成后端 PodIP:targetPort 的转发规则。iptables 模式为每个 Service 生成 KUBE-SERVICES 链入口，按概率跳转到 KUBE-SVC-\* 链再 DNAT 到具体端点；规则数随 Service 与端点线性增长，更新是整链替换。

IPVS 模式把 VIP 绑在 dummy 接口上用内核 IPVS 做调度，规则查找复杂度更低。nftables 模式用 nftables 集合与 verdict map 组织规则。模式由 kube-proxy 配置决定，不要假设某个默认值，用 kubectl -n kube-system get cm kube-proxy 核对。

请求的回程依赖 conntrack：DNAT 建立的正向元组被记录，响应按反向元组还原源地址，客户端看到的始终是 ClusterIP。替代数据面如 Cilium 的 kube-proxy replacement 用 eBPF 在 socket 层做转换，节点上可能没有 iptables 规则；排障命令必须跟随实际数据面。

反例与边界：externalTrafficPolicy: Local 保留客户端源 IP，但节点无本地端点时流量被丢弃；headless Service 不经过 VIP 转发；EndpointSlice ready=true 只说明探针通过，targetPort 错误时请求照样失败，本课第 4 步是实测证据。

### 三层独立条件与排障顺序

经 Service 的请求成功需要三层条件同时成立：selector 匹配出非空集合（控制信息），targetPort 与容器实际监听端口一致（配置映射），端点 ready=true（就绪资格）。

三层各自独立失败，症状却都是『连接失败』，因此排障顺序应当是：先 get endpointslices 看端点数与端口，再直连 Pod IP:targetPort 分离应用层，最后核对节点转发规则与数据面模式。本课实测给出两个可证伪对照：selector 错误时端点归零而直连成功；targetPort 错误时端点仍 Ready 而直连 8080 成功。缺少任何一层证据都不能结案。

常见反例：把『Pod 都 Running』当作 Service 健康的证据（Running 不等于 Ready，更不等于端口映射正确）；用单次请求正文断言后端数量（负载均衡会轮换）；在替代数据面集群里查 iptables 规则得出『规则丢失』的错误结论。

## 迁移练习

某 Service 的 EndpointSlice 有 3 个 ready=true 端点、端口 8080。客户端经 ClusterIP 请求超时，直连任一 Pod IP:8080 都成功。下一步最有区分度的检查是什么？

1. 在客户端节点抓包，确认 SYN 是否到达后端 Pod
2. 删除该 EndpointSlice，让控制器重建端点
3. 核对 Service 的 targetPort 与节点数据面转发规则
4. 核对 CoreDNS 对该 Service 的解析结果与 ClusterIP 是否一致

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

直连 Pod IP:8080 成功，说明应用与 Pod 网络路径正常；端点非空且 Ready，说明 selector 与就绪资格正常。剩下能同时解释『经 VIP 失败、直连成功』的只有端口映射与节点转发规则，核对 targetPort 与数据面最有区分度。其他选项何时再考虑：抓包在直连也失败时才有区分度，能分清报文没出客户端、没到后端还是后端没回；删除 slice 会被控制器按原样重建，还破坏现场证据，只有对比控制器日志确认 slice 本身损坏时才考虑；DNS 核对适用于症状为域名解析失败或解析到错误地址时，本题症状是连接超时且已用 ClusterIP 语义，解析不在嫌疑链上。

</details>

## 独立复现与预检

可丢弃的单节点测试集群与 kubectl 权限，允许创建临时 Namespace 及其中 Pod/Service；节点缓存 busybox:1.36.1 或等价小镜像（含 sh、httpd、wget）。只使用本课独立 Namespace atlas-lab，不触碰既有工作负载。停止条件：镜像不可用、准入拒绝、Namespace 已存在且非本课所有、或任何对象身份不符时立即停止并清理。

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

预期与验证：健康时 wget 返回 atlas-web-a 或 atlas-web-b；selector 改为 app=api 后端点归零、请求 rc 非 0；修回后恢复；targetPort=80 时两个端点仍 Ready 但请求失败，直连 Pod IP:8080 成功；修回 8080 后请求恢复。每一步都同时记录端点状态与请求结果。

## 清理

kubectl delete namespace atlas-lab --wait=true，随后 kubectl get namespace atlas-lab --ignore-not-found 确认为空。只删除本课创建且标签确认的 Namespace；发现额外对象或身份不符时停止删除并报告管理员。

## 关联实测

- [Service 选择条件改变时，端点和请求如何变化](observation-k8s-service-selector.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。
- [两个 Ready 端点为何仍无法提供请求](observation-k8s-service-targetport.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。
- [就绪数变化会重启容器吗](observation-k8s-readiness.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。

## 来源

现场实测：步骤 1–5 的端点计数、端口、返回码与正文来自公开实验观察 k8s-service-selector 与 k8s-service-targetport（2026-12-15 现场实测节选）；课文把 BusyBox wget 渲染为 curl，真实 Namespace、地址与 UID 以教学映射替代。步骤 6 的节点规则输出与收敛时间描述为教学推演，未实测。浏览器中修改 selector、端口或就绪数产生的输出属教学模拟，与现场观察分开展示。实验未创建 Deployment，后端为直接创建的独立 Pod。

事实日期：2026-12-15

适用环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点可丢弃测试集群

- [Kubernetes 文档：EndpointSlice](<https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/>)
- [Kubernetes 文档：Service](<https://kubernetes.io/docs/concepts/services-networking/service/>)
- [Kubernetes 文档：虚拟 IP 与 kube-proxy 模式](<https://kubernetes.io/docs/reference/networking/virtual-ips/>)
- [Kubernetes 文档：调试 Service](<https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/>)
- [v1.34.0 源码：EndpointSlice 控制器 syncService](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/endpointslice/endpointslice_controller.go#L354>)

## 关联课程与演练

- [service-selector](service-selector.md)
- [probes](probes.md)
- [dns-path](dns-path.md)
- [controllers](controllers.md)
- [route-nat](route-nat.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
