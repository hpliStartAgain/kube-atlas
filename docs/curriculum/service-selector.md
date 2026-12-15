# 两个副本都 Running，首页却连不上

atlas-web 的两个 Pod 都在运行且就绪，经 Service 访问却立刻连接失败。沿对象配置、EndpointSlice 控制信息和真实请求三层定位断点，再用同一组观察确认修复。

值班演练 · 第 6 项 · 预计 15 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/service-selector) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：客户端 Pod
- 1：Service atlas-web
- 2：EndpointSlice
- 3：Pod web-a
- 4：Pod web-b

## 现场问题

15:20 起，atlas-lab 命名空间内的探测客户端访问 http://atlas-web.atlas-lab.svc.cluster.local/ 连续失败，curl 返回码为 7。同一时间 web-a、web-b 均为 Running、1/1 就绪，重启次数为 0。

影响：经 Service 访问 atlas-web 的请求全部失败。Pod 进程和就绪探针都正常，进程级告警没有触发。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看 Pod 标签与就绪

```bash
kubectl get pods -n atlas-lab -o wide --show-labels
```

<details>
<summary>展开故障时观察</summary>

```text
NAME     READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED NODE   READINESS GATES   LABELS
client   1/1     Running   0          16m   198.51.100.12   node-a   <none>           <none>            run=client
web-a    1/1     Running   0          16m   198.51.100.21   node-a   <none>           <none>            app=web
web-b    1/1     Running   0          16m   198.51.100.37   node-b   <none>           <none>            app=web
```

</details>

### 查看 Service 配置

```bash
kubectl describe service atlas-web -n atlas-lab
```

<details>
<summary>展开故障时观察</summary>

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

### 查看 EndpointSlice

```bash
kubectl get endpointslices -n atlas-lab -l kubernetes.io/service-name=atlas-web
```

<details>
<summary>展开故障时观察</summary>

```text
NAME              ADDRESSTYPE   PORTS     ENDPOINTS   AGE
atlas-web-7xk2p   IPv4          <unset>   <unset>     16m
```

</details>

### 绕过 Service 直连 Pod

```bash
kubectl exec -n atlas-lab client -- sh -c 'for ip in 198.51.100.21 198.51.100.37; do curl -sS -m 3 http://$ip:8080/; done'
```

<details>
<summary>展开故障时观察</summary>

```text
atlas-web-a
atlas-web-b
```

</details>

### 经 Service 发起真实请求

```bash
kubectl exec -n atlas-lab client -- curl -sS -m 3 http://atlas-web.atlas-lab.svc.cluster.local/
```

<details>
<summary>展开故障时观察</summary>

```text
curl: (7) Failed to connect to atlas-web.atlas-lab.svc.cluster.local port 80 after 2 ms: Couldn't connect to server
command terminated with exit code 7
```

</details>

## 提出判断与处置

### 判断候选

1. 集群 DNS 解析不到服务名
2. 应用没有在 8080 上正常服务
3. Service 的选择条件选不中这两个 Pod
4. Service 的 targetPort 与容器端口不一致

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 删除两个 Pod，让它们重建

```bash
kubectl delete pod web-a web-b -n atlas-lab
```

2. 把 Service 的 selector 改为 app=web

```bash
kubectl patch service atlas-web -n atlas-lab --type=merge -p '{"spec":{"selector":{"app":"web"}}}'
```

3. 把 Service 的 targetPort 改为 80

```bash
kubectl patch service atlas-web -n atlas-lab --type=json -p '[{"op":"replace","path":"/spec/ports/0/targetPort","value":80}]'
```

4. 把两个 Pod 的 app 标签改为 api

```bash
kubectl label pod web-a web-b -n atlas-lab app=api --overwrite
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 集群 DNS 解析不到服务名（不成立）：推翻依据：curl 报的是 (7) 连接失败并给出了端口 80，名称已经解析出 ClusterIP；更直接的是 EndpointSlice 为空，即使 DNS 正常也没有后端可转发。何时再考虑：curl 报 (6) Could not resolve host，或 dig 对该名称没有应答。
- 应用没有在 8080 上正常服务（不成立）：推翻依据：直连两个 Pod IP 的 8080 都返回正文，Pod 为 1/1 Ready、重启为 0。何时再考虑：直连 Pod IP 失败，或 Pod 未就绪、反复重启。
- Service 的选择条件选不中这两个 Pod（成立）：Service 的 selector 是 app=api，Pod 标签是 app=web，EndpointSlice 没有端点。EndpointSlice 是数据面编排转发规则的依据，它为空时，Pod 和网络都正常，请求仍然没有去处。
- Service 的 targetPort 与容器端口不一致（不成立）：推翻依据：TargetPort 为 8080，直连 8080 成功；端口不一致时 EndpointSlice 仍会列出就绪端点，只是请求失败，本案 EndpointSlice 是空的。何时再考虑：EndpointSlice 有就绪端点，但经 Service 的请求失败。

### 处置说明

- 删除两个 Pod，让它们重建（不采用）：web-a、web-b 是直接创建的 Pod，没有控制器，删除后不会重建，站点从「连不上」变成「没有后端」。即使由控制器重建，新 Pod 的标签仍是 app=web，selector 依旧不匹配。何时适用：Pod 本身状态异常且由控制器管理时，重建才有意义。
- 把 Service 的 selector 改为 app=web（有效）：只修改出错的对象，Pod 不受影响。修改后控制器重新计算 EndpointSlice，数据面随之更新。必须重新查看 EndpointSlice 和真实请求，确认两个后端都已加入并且请求成功。
- 把 Service 的 targetPort 改为 80（不采用）：端口不是断点，修改后 EndpointSlice 依然为空，请求照样失败。之后即便修正 selector，流量也会被转到 Pod 没有监听的 80 端口，引入第二个故障。何时适用：EndpointSlice 有端点而端口与容器实际监听不符时。
- 把两个 Pod 的 app 标签改为 api（不采用）：请求会恢复，但改错了对象：其他按 app=web 选择这两个 Pod 的对象（网络策略、监控抓取、PodDisruptionBudget）会同时失去目标；若 Pod 由控制器管理，模板仍是 app=web，新建的 Pod 又会脱离 Service。何时适用：确认 Pod 标签才是写错的一方，并且同步修改了工作负载模板。

### 证据解释

**查看 Pod 标签与就绪**：两个后端都是 1/1 Ready，重启为 0，标签都是 app=web。修复前后这一项没有变化：问题不在 Pod 本身。记下标签值，下一步拿它和 Service 的 selector 比较。

**查看 Service 配置**：Selector 是 app=api，而两个 Pod 的标签是 app=web，没有任何 Pod 被选中，所以 Endpoints 为 &lt;none&gt;。端口映射 80 → 8080 与容器监听端口一致，不是本次断点。Service 的 Events 为空并不代表配置正确：选择器不匹配不会产生事件。

**查看 EndpointSlice**：EndpointSlice 是控制信息，由控制器按 Service 的 selector 和 Pod 就绪状态计算，kube-proxy 等数据面据此编排转发规则。它为空，说明问题出在「选中哪些 Pod」，而不是数据包在网络上丢失。修复后同一条命令列出两个 Pod IP 和端口 8080，这是状态层复验。

**绕过 Service 直连 Pod**：两个 Pod 在 8080 上都能直接返回各自的正文，客户端到 Pod 的网络和应用进程都正常。这条证据排除了「应用没监听」和「Pod 网络不通」，把范围收窄到 Service 与后端的关联。

**经 Service 发起真实请求**：在这段教学输出里，curl 返回码 7 表示连接阶段失败，名称已经解析成功；DNS 问题会报 (6) Could not resolve host。无后端时的报错形式取决于 kube-proxy 模式和 CNI，可能是立即拒绝，也可能是超时；同一情境的实测客户端 BusyBox wget 只记录到失败返回码 1。判据是 EndpointSlice 为空，不是报错文本。修复后请求返回某个后端的正文，这是业务层复验；多次请求会在两个后端之间分布。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：pods、svc、slice。处置生效后重新检查：slice、request。

### 查看 EndpointSlice

```bash
kubectl get endpointslices -n atlas-lab -l kubernetes.io/service-name=atlas-web
```

<details>
<summary>展开修复后观察</summary>

```text
NAME              ADDRESSTYPE   PORTS   ENDPOINTS                     AGE
atlas-web-7xk2p   IPv4          8080    198.51.100.21,198.51.100.37   19m
```

</details>

### 经 Service 发起真实请求

```bash
kubectl exec -n atlas-lab client -- curl -sS -m 3 http://atlas-web.atlas-lab.svc.cluster.local/
```

<details>
<summary>展开修复后观察</summary>

```text
atlas-web-b
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看 Pod 标签与就绪

```text
NAME     READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED NODE   READINESS GATES   LABELS
client   1/1     Running   0          19m   198.51.100.12   node-a   <none>           <none>            run=client
web-a    1/1     Running   0          19m   198.51.100.21   node-a   <none>           <none>            app=web
web-b    1/1     Running   0          19m   198.51.100.37   node-b   <none>           <none>            app=web
```

### 查看 Service 配置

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

### 绕过 Service 直连 Pod

```text
atlas-web-a
atlas-web-b
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：Service atlas-web 的 selector 写成了 app=api，而两个后端 Pod 的标签是 app=web。没有 Pod 被选中，EndpointSlice 为空，经 Service 的请求在连接阶段被拒绝。

**机制**：Service 不直接转发流量。EndpointSlice 控制器按 selector 选出 Pod，并按就绪状态写入端点；kube-proxy 等数据面再按 EndpointSlice 编排 ClusterIP:80 → PodIP:8080 的转发规则。配置路径（Service → EndpointSlice）断开时，Pod 和网络都正常，请求仍然失败。

**预防**：发布前检查每个 Service 的 selector 至少匹配一个 Pod 模板；对「就绪端点数为 0」的 Service 告警；排障手册把 kubectl get endpointslices 放在直连 Pod 之前。

**边界与反例**：反例一：EndpointSlice 有端点但请求失败，应转查 targetPort、就绪条件和网络策略。反例二：后端未就绪时，端点会以 ready=false 留在 EndpointSlice 中，现象与本案不同。不同 kube-proxy 模式或替代数据面在无后端时可能表现为拒绝或超时，不能只凭报错文本判断。

</details>

## 独立复现与预检

可丢弃的 Kubernetes 集群（建议 kind 或 minikube），kubectl 有创建命名空间的权限，节点能拉取 busybox:1.36.1。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。需要身份核对、资源限额和回执恢复时，使用课程仓库 labs/kubernetes/lab.py。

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

预期与验证：selector 为 app=api 时，EndpointSlice 没有端点，wget 失败并以非零返回码退出；改为 app=web 后，EndpointSlice 列出两个 Pod IP，wget 返回 atlas-web-a 或 atlas-web-b。失败时的报错文本和耗时随 kube-proxy 模式与 CNI 不同，以 EndpointSlice 的变化为主要判据。

## 清理

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

## 关联实测

- [Service 选择条件改变时，端点和请求如何变化](observation-k8s-service-selector.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。
- [两个 Ready 端点为何仍无法提供请求](observation-k8s-service-targetport.md)：2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。

## 来源

教学推演：本案的命令输出为教学推演，不是实测样本。地址取自文档保留段 198.51.100.0/24 与 203.0.113.0/24，对象名、标签和端口按课程接口固定。同一情境的单变量实测见课程 Kubernetes 实验包（2026-12-15，Kubernetes v1.34.10、containerd 1.7.29、Linux 5.14、cgroup v2、BusyBox 1.36.1，单节点测试集群）：selector 从 app=web 改为 app=api 时，两个 Pod 保持 Ready，EndpointSlice 端点数 2 → 0，经 ClusterIP 的 wget 请求失败（返回码 1），直连 Pod IP 仍返回 atlas-web-a 与 atlas-web-b；改回后端点恢复为 2，请求返回正文。实测客户端是 BusyBox wget，没有记录 curl 的错误文本；本案 curl 输出只示意一种可能表现，不代表所有 CNI 都给出相同错误。预期结果按官方文档与机制推演。本页实验命令是简化版，没有单独实测；经过实测、带身份核对与精确回收的入口是课程仓库 labs/kubernetes/lab.py（观察项 k8s-service-selector）。预期结果按官方文档与机制推演。

- [Kubernetes 文档：Service](<https://kubernetes.io/docs/concepts/services-networking/service/>)
- [Kubernetes 文档：EndpointSlices](<https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/>)
- [Kubernetes 文档：Debug Services](<https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/>)
- [Kubernetes v1.34.0 源码：EndpointSlice 控制器 syncService](<https://github.com/kubernetes/kubernetes/blob/v1.34.0/pkg/controller/endpointslice/endpointslice_controller.go#L354>)

## 关联课程与演练

- [service-path](service-path.md)
- [probes](probes.md)
- [dns-path](dns-path.md)
- [rollout-stuck](rollout-stuck.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
