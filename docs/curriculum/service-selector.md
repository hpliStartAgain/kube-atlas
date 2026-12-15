<a id="两个副本都-running首页却连不上"></a>

# 两个 Pod 都是 Ready，为什么首页还打不开？

## 现场问题

15:20 起，atlas-lab 里的探测客户端每次访问 http://atlas-web.atlas-lab.svc.cluster.local/ 都失败，curl 返回码是 7。web-a 和 web-b 是直接创建的 Pod，没有控制器管理。出错时，两个 Pod 的 STATUS 都是 Running，READY 都是 1/1，重启次数为 0。

影响：这个客户端经 Service 访问首页，每次都失败。监控里没有进程退出或 Pod 未就绪的告警。

<details>
<summary>看案情提要</summary>

15:20 起，客户端访问 atlas-web 一直连不上。两个 Pod 都在运行，重启次数为 0。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/service-selector) · 约 15 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

<a id="查看-pod-标签与就绪"></a>

### 看 Pod 标签和就绪状态

```bash
kubectl get pods -n atlas-lab -o wide --show-labels
```

<details>
<summary>看检查线索</summary>

对照 READY、STATUS、RESTARTS，再记录 LABELS 里的 app 值，准备与 Service 的选择条件比较。READY 是就绪容器数与容器总数，不能据此认定应用端口可达，也不等于 Pod 的完整 Ready 条件。READINESS GATES 可能额外影响 Pod 就绪，确认条件需另查 Conditions。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME     READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED NODE   READINESS GATES   LABELS
client   1/1     Running   0          16m   198.51.100.12   node-a   <none>           <none>            run=client
web-a    1/1     Running   0          16m   198.51.100.21   node-a   <none>           <none>            app=web
web-b    1/1     Running   0          16m   198.51.100.37   node-b   <none>           <none>            app=web
```

</details>

<a id="查看-service-配置"></a>

### 查 Service 配置

```bash
kubectl describe service atlas-web -n atlas-lab
```

<details>
<summary>看检查线索</summary>

沿 Selector、Port、TargetPort 和 Endpoints 读出选择条件、入口端口、目标端口及后端地址。判断选择条件是否匹配、目标端口是否真在监听，需要分别核对 Pod 标签和实际请求。Endpoints 或 Events 的一行记录都不能独自说明配置正确，端点条件还需另查。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Name:                     atlas-web
Namespace:                atlas-lab
Labels:                   <none>
Annotations:              <none>
Selector:                 app=api
Type:                     ClusterIP
IP Family Policy:         SingleStack
IP Families:              IPv4
IP:                       203.0.113.40
IPs:                      203.0.113.40
Port:                     http  80/TCP
TargetPort:               8080/TCP
Endpoints:                <none>
Session Affinity:         None
Internal Traffic Policy:  Cluster
Events:                   <none>
```

</details>

<a id="查看-endpointslice"></a>

### 查端点

```bash
kubectl get endpointslices -n atlas-lab -l kubernetes.io/service-name=atlas-web
```

<details>
<summary>看检查线索</summary>

ENDPOINTS 列出地址，PORTS 列出端口，默认表格没有显示每个端点的 conditions.ready。无论是否有地址，都要把选择条件、Pod 状态和端点条件分开核对，缺少哪项就另查哪项。这里记录的是控制面保存的后端信息，不能代替真实请求的结果。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAME              ADDRESSTYPE   PORTS     ENDPOINTS   AGE
atlas-web-7xk2p   IPv4          <unset>   <unset>     16m
```

</details>

<a id="绕过-service-直连-pod"></a>

### 直连 Pod

```bash
kubectl exec -n atlas-lab client -- sh -c 'for ip in 198.51.100.21 198.51.100.37; do curl -sS -m 3 http://$ip:8080/; done'
```

<details>
<summary>看检查线索</summary>

循环按 IP 顺序直连两个 Pod 的 8080，观察每次返回的正文或 curl 错误。成功只说明这次从 client 到对应 Pod 的请求完成，不能推到所有客户端或其他时刻。若要比较与 Service 访问的差异，需核对两边的来源、目标端口和时间。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
atlas-web-a
atlas-web-b
```

</details>

<a id="经-service-发起真实请求"></a>

### 访问 Service

```bash
kubectl exec -n atlas-lab client -- curl -sS -m 3 http://atlas-web.atlas-lab.svc.cluster.local/
```

<details>
<summary>看检查线索</summary>

先分清正文、curl 错误和退出码，(6) 指向名称解析失败，(7) 指向连接建立失败。错误阶段能缩小范围，但不能单凭它判断端点是否存在或数据面哪里中断。若返回正文，也只证明这次经 Service 的请求成功，后端列表和就绪条件仍需各自查询。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
curl: (7) Failed to connect to atlas-web.atlas-lab.svc.cluster.local port 80 after 2 ms: Couldn't connect to server
command terminated with exit code 7
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 集群 DNS 解析不出服务名
2. 应用没在 8080 上正常服务
3. Service 的 selector 选不中这两个 Pod
4. Service 的 targetPort 和容器端口对不上

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 删掉两个 Pod，让它们重建

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl delete pod web-a web-b -n atlas-lab
```

</details>

2. 把 selector 改成 app=web

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl patch service atlas-web -n atlas-lab --type=merge -p '{"spec":{"selector":{"app":"web"}}}'
```

</details>

3. 把 targetPort 改成 80

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
kubectl patch service atlas-web -n atlas-lab --type=json -p '[{"op":"replace","path":"/spec/ports/0/targetPort","value":80}]'
```

</details>

4. 把两个 Pod 的 app 标签改成 api

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
kubectl label pod web-a web-b -n atlas-lab app=api --overwrite
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 集群 DNS 解析不出服务名（不成立）：这次 curl 报 (7)，表示连接建立失败，输出并没有展示解析得到的具体 IP，不能只凭它认定拿到了预期 ClusterIP。配置与标签不匹配、EndpointSlice 无地址，给出了更直接的排查依据。(6) 表示无法解析主机，解析过程也可能超时，现场还应按具体错误和解析记录判断。
- 应用没在 8080 上正常服务（不成立）：从 client 直连两个 Pod 的 8080 都拿到各自正文，说明这两次请求的监听与网络路径可用，因此优先核对 Service 配置。它不能排除其他时刻、其他客户端或间歇性应用问题。READY、STATUS 和重启次数也不能替代真实请求。
- Service 的 selector 选不中这两个 Pod（成立）：Service 的 Selector 为 app=api，两个 Pod 的标签为 app=web，选择条件对不上，EndpointSlice 表格也没有地址。这些观察支持本案的配置错误。端点地址、就绪条件和请求成功仍是不同证据，不能因为改对了选择条件就省去复查。
- Service 的 targetPort 和容器端口对不上（不成立）：这里的数字 TargetPort 是 8080，client 对两个 Pod 的同一端口直连均成功，未发现这项端口配置与监听不符的证据。数字端口写错并不必然使端点地址消失，因此解释不了已见的标签不匹配。若已有后端地址仍访问失败，再核对实际端口、就绪条件与转发。

### 处置说明

- 删掉两个 Pod，让它们重建（不采用）：web-a、web-b 是直接创建的 Pod，没有控制器管，删了不会再回来，首页会从连不上变成彻底没有后端。就算有控制器重建，新 Pod 的标签还是 app=web，selector 照样对不上。Pod 本身状态异常、又由控制器管理时，重建才有意义。
- 把 selector 改成 app=web（有效）：主动修改的是 Service 的 selector，Pod 的标签和进程不用跟着变。控制器收敛后，EndpointSlice 地址与 describe 里的 Endpoints 行也会更新，数据面再按这些信息编排转发。需要重新查看端点地址和 ready 条件，并从原客户端发请求，分别确认控制状态和实际访问。
- 把 targetPort 改成 80（不采用）：改 targetPort 不会改变当前 app=api 的选择条件，因而没有处理标签不匹配。之后即使选中了 Pod，若 80 端口没有提供同样服务，还会引入新的失败。端口是否需要改，应由实际监听和请求证据决定。
- 把两个 Pod 的 app 标签改成 api（不采用）：改 Pod 标签也可能让 Service 选中它们，但同时会改变其他选择器对这些 Pod 的匹配。若网络策略、监控或 PDB 依赖 app=web，也可能受影响，当前输出没有列出这些依赖。只有确认写错的是 Pod 标签，并核对控制器模板与其他选择器后，才适合走这条路径。

### 证据解释

**看 Pod 标签和就绪状态**：对照 READY、STATUS、RESTARTS，再记录 LABELS 里的 app 值，准备与 Service 的选择条件比较。READY 是就绪容器数与容器总数，不能据此认定应用端口可达，也不等于 Pod 的完整 Ready 条件。READINESS GATES 可能额外影响 Pod 就绪，确认条件需另查 Conditions。

**查 Service 配置**：沿 Selector、Port、TargetPort 和 Endpoints 读出选择条件、入口端口、目标端口及后端地址。判断选择条件是否匹配、目标端口是否真在监听，需要分别核对 Pod 标签和实际请求。Endpoints 或 Events 的一行记录都不能独自说明配置正确，端点条件还需另查。

**查端点**：ENDPOINTS 列出地址，PORTS 列出端口，默认表格没有显示每个端点的 conditions.ready。无论是否有地址，都要把选择条件、Pod 状态和端点条件分开核对，缺少哪项就另查哪项。这里记录的是控制面保存的后端信息，不能代替真实请求的结果。

**直连 Pod**：循环按 IP 顺序直连两个 Pod 的 8080，观察每次返回的正文或 curl 错误。成功只说明这次从 client 到对应 Pod 的请求完成，不能推到所有客户端或其他时刻。若要比较与 Service 访问的差异，需核对两边的来源、目标端口和时间。

**访问 Service**：先分清正文、curl 错误和退出码，(6) 指向名称解析失败，(7) 指向连接建立失败。错误阶段能缩小范围，但不能单凭它判断端点是否存在或数据面哪里中断。若返回正文，也只证明这次经 Service 的请求成功，后端列表和就绪条件仍需各自查询。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：Service atlas-web 的 selector 为 app=api，两个后端 Pod 的标签却是 app=web，没有匹配对象，EndpointSlice 表格没有地址。本案修复主动改的是 selector。随后 Endpoints 也从空值变为后端地址，Pod 的 READY、STATUS、RESTARTS 和标签保持不变，经 Service 的复验请求拿到正文。

**机制**：Service 定义选择条件与端口映射，实际转发由 kube-proxy 等数据面实现。EndpointSlice 控制器按 selector 建立后端地址，并分别记录就绪等条件。默认情况下，未就绪后端可以保留地址而标记 ready=false，通常不参与就绪后端转发。数据面再依据适用条件编排 ClusterIP:80 到 PodIP:8080 的转发。

本案的 Selector 与 Pod 标签不匹配，describe 的 Endpoints 为 &lt;none&gt;，EndpointSlice 默认表格也没有地址，支持从选择关系排查。Events 为空只说明这次输出没有事件，既不能证明配置正确，也不能保证这类配置变化永远不会产生事件。

从 client 直连两个 Pod 的 8080 都有正文，缩小了这两次请求的排查范围，但不能证明整个 Pod 网络或所有时刻的应用都正常。访问 Service 时，curl 的 (7) 表示连接建立失败，(6) 表示无法解析主机。解析还可能以超时结束，错误码不能单独证明实际解析地址，更不能定位到转发路径上的具体断点。

修改 selector 后，控制器更新了端点信息，describe 的 Endpoints 行也随之变化。复验的 EndpointSlice 表格列出 198.51.100.21、198.51.100.37 和端口 8080，但不显示 conditions.ready，确认每个端点的条件仍需另查。经 Service 返回 atlas-web-b，证明这一次请求拿到了一个后端的正文。多次请求也不保证覆盖所有后端，若要逐个确认，应关联请求与后端记录，或分别直接检查。

**预防**：发布前核对 Service 的 selector 与 Pod 模板标签，观察就绪端点数，并保留端点条件的检查入口。排障时把配置、地址、ready 条件和实际请求分开记录。直接请求后端可以缩小范围，经 Service 的请求则验证另一条访问路径，两种结果都要注明客户端和采样时刻。

**边界与反例**：EndpointSlice 有地址不等于每个端点已就绪，默认表格也看不到 ready 条件。publishNotReadyAddresses 等设置会影响就绪条件的呈现，数据面的选择还受版本、策略和会话等条件影响，不能用有限次成功请求证明每个后端都可达。没有可用后端时可能表现为拒绝或超时。本案 curl 文本只是一种教学样例，历史 BusyBox wget 实测只记录返回码 1，没有采集相同 curl 错误。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

- 客户端 Pod
- Service atlas-web
- EndpointSlice
- Pod web-a
- Pod web-b

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：看 Pod 标签和就绪状态、查 Service 配置、查端点。处置生效后重新检查：查端点、访问 Service。

<a id="查看-endpointslice-1"></a>

### 查端点

```bash
kubectl get endpointslices -n atlas-lab -l kubernetes.io/service-name=atlas-web
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME              ADDRESSTYPE   PORTS   ENDPOINTS                     AGE
atlas-web-7xk2p   IPv4          8080    198.51.100.21,198.51.100.37   19m
```

ENDPOINTS 列出地址，PORTS 列出端口，默认表格没有显示每个端点的 conditions.ready。无论是否有地址，都要把选择条件、Pod 状态和端点条件分开核对，缺少哪项就另查哪项。这里记录的是控制面保存的后端信息，不能代替真实请求的结果。

</details>

<a id="经-service-发起真实请求-1"></a>

### 访问 Service

```bash
kubectl exec -n atlas-lab client -- curl -sS -m 3 http://atlas-web.atlas-lab.svc.cluster.local/
```

<details>
<summary>看修复后输出与读法</summary>

```text
atlas-web-b
```

先分清正文、curl 错误和退出码，(6) 指向名称解析失败，(7) 指向连接建立失败。错误阶段能缩小范围，但不能单凭它判断端点是否存在或数据面哪里中断。若返回正文，也只证明这次经 Service 的请求成功，后端列表和就绪条件仍需各自查询。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

<a id="查看-pod-标签与就绪-1"></a>

### 看 Pod 标签和就绪状态

```bash
kubectl get pods -n atlas-lab -o wide --show-labels
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME     READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED NODE   READINESS GATES   LABELS
client   1/1     Running   0          19m   198.51.100.12   node-a   <none>           <none>            run=client
web-a    1/1     Running   0          19m   198.51.100.21   node-a   <none>           <none>            app=web
web-b    1/1     Running   0          19m   198.51.100.37   node-b   <none>           <none>            app=web
```

对照 READY、STATUS、RESTARTS，再记录 LABELS 里的 app 值，准备与 Service 的选择条件比较。READY 是就绪容器数与容器总数，不能据此认定应用端口可达，也不等于 Pod 的完整 Ready 条件。READINESS GATES 可能额外影响 Pod 就绪，确认条件需另查 Conditions。

</details>

<a id="查看-service-配置-1"></a>

### 查 Service 配置

```bash
kubectl describe service atlas-web -n atlas-lab
```

<details>
<summary>看修复后输出与读法</summary>

```text
Name:                     atlas-web
Namespace:                atlas-lab
Labels:                   <none>
Annotations:              <none>
Selector:                 app=web
Type:                     ClusterIP
IP Family Policy:         SingleStack
IP Families:              IPv4
IP:                       203.0.113.40
IPs:                      203.0.113.40
Port:                     http  80/TCP
TargetPort:               8080/TCP
Endpoints:                198.51.100.21:8080,198.51.100.37:8080
Session Affinity:         None
Internal Traffic Policy:  Cluster
Events:                   <none>
```

沿 Selector、Port、TargetPort 和 Endpoints 读出选择条件、入口端口、目标端口及后端地址。判断选择条件是否匹配、目标端口是否真在监听，需要分别核对 Pod 标签和实际请求。Endpoints 或 Events 的一行记录都不能独自说明配置正确，端点条件还需另查。

</details>

<a id="绕过-service-直连-pod-1"></a>

### 直连 Pod

```bash
kubectl exec -n atlas-lab client -- sh -c 'for ip in 198.51.100.21 198.51.100.37; do curl -sS -m 3 http://$ip:8080/; done'
```

<details>
<summary>看修复后输出与读法</summary>

```text
atlas-web-a
atlas-web-b
```

循环按 IP 顺序直连两个 Pod 的 8080，观察每次返回的正文或 curl 错误。成功只说明这次从 client 到对应 Pod 的请求完成，不能推到所有客户端或其他时刻。若要比较与 Service 访问的差异，需核对两边的来源、目标端口和时间。

</details>

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一个可以随时丢弃的 Kubernetes 集群（kind 或 minikube 都可以），kubectl 有创建命名空间的权限，节点能拉取 busybox:1.36.1。动手前先用 kubectl config current-context 确认当前指向本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不要复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。需要身份核对、资源限额和回执恢复时，改用课程仓库里的 labs/kubernetes/lab.py。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NS=atlas-svc-$RUN && kubectl create namespace "$NS" && kubectl label namespace "$NS" atlas.example/lab-run="$RUN"
kubectl run web-a -n "$NS" --image=busybox:1.36.1 --labels=app=web --port=8080 --command -- sh -c 'mkdir -p /tmp/www && echo atlas-web-a > /tmp/www/index.html && exec httpd -f -p 8080 -h /tmp/www'
kubectl run web-b -n "$NS" --image=busybox:1.36.1 --labels=app=web --port=8080 --command -- sh -c 'mkdir -p /tmp/www && echo atlas-web-b > /tmp/www/index.html && exec httpd -f -p 8080 -h /tmp/www'
kubectl run client -n "$NS" --image=busybox:1.36.1 --command -- sleep 3600
kubectl create service clusterip atlas-web -n "$NS" --tcp=80:8080 && kubectl set selector service atlas-web -n "$NS" app=api
kubectl wait -n "$NS" --for=condition=Ready pod/web-a pod/web-b pod/client --timeout=120s
kubectl get endpointslices -n "$NS" -l kubernetes.io/service-name=atlas-web
kubectl exec -n "$NS" client -- wget -T 2 -q -O - "http://atlas-web.$NS.svc.cluster.local/"; echo rc=$?
kubectl set selector service atlas-web -n "$NS" app=web
kubectl get endpointslices -n "$NS" -l kubernetes.io/service-name=atlas-web
kubectl exec -n "$NS" client -- wget -T 2 -q -O - "http://atlas-web.$NS.svc.cluster.local/"; echo rc=$?
```

预期与验证：selector 为 app=api 时，EndpointSlice 没有端点，wget 失败并以非零返回码退出。改成 app=web 后，EndpointSlice 列出两个 Pod IP，wget 返回 atlas-web-a 或 atlas-web-b。失败时的报错文本和耗时随 kube-proxy 模式与 CNI 而不同，判断以 EndpointSlice 的变化为准。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

- [两个 Pod 都 Ready，再看 Service 选中了谁](observation-k8s-service-selector.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。
- [端点 Ready，还要对照目标端口](observation-k8s-service-targetport.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的命令输出是教学推演，不是实测样本。地址取自文档保留网段 198.51.100.0/24 与 203.0.113.0/24，对象名、标签和端口按课程接口固定。

同一情境做过单变量实测，见课程 Kubernetes 实验包（2026-12-15，Kubernetes v1.34.10、containerd 1.7.29、Linux 5.14、cgroup v2、BusyBox 1.36.1，单节点测试集群）。selector 从 app=web 改为 app=api 后，两个 Pod 保持 Ready，EndpointSlice 端点数 2 → 0，经 ClusterIP 的 wget 请求失败（返回码 1），直连 Pod IP 仍返回 atlas-web-a 与 atlas-web-b。改回后端点恢复为 2，请求返回正文。实测客户端是 BusyBox wget，没有记录 curl 的错误文本。本案的 curl 输出只示意一种可能的表现，不代表所有 CNI 都给出相同错误。

本页的实验命令是简化版，没有单独实测，预期结果按官方文档与机制推演。经过实测、带身份核对与精确回收的入口是课程仓库 labs/kubernetes/lab.py（观察项 k8s-service-selector）。

内容修订：1。

- [Kubernetes 文档：Service](<https://kubernetes.io/docs/concepts/services-networking/service/>)
- [Kubernetes 文档：EndpointSlices](<https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/>)
- [Kubernetes 文档：Debug Services](<https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/>)
- [Kubernetes v1.34.0 源码：EndpointSlice 控制器 syncService](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/endpointslice/endpointslice_controller.go#L354>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [沿 Service 查一次连接失败](service-path.md)
- [一个 ready 文件，三处状态](probes.md)
- [查一次 DNS，先从 resolv.conf 看起](dns-path.md)
- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

</details>

上一篇：[新租户刚上线，生产写入就开始大面积 503](priority-chain.md) · 下一篇：[内存还空着一大半，扩出来的副本却排不上](pending-fit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
