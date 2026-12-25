<a id="两个副本都-running首页却连不上"></a>

# 两个 Pod 都是 Ready，为什么首页还打不开？

## 现场问题

atlas-lab 的探测客户端从 15:20 开始访问 http://atlas-web.atlas-lab.svc.cluster.local/ 全部失败，curl 返回码 7。web-a、web-b 都是 Running，READY 1/1，重启次数 0。这两个是直接创建的 Pod，没有控制器管。

影响：经 Service 访问首页的请求全部失败。监控没报进程退出，也没报 Pod 未就绪。

<details>
<summary>看案情提要</summary>

15:20 开始，客户端访问 atlas-web 一直连不上。两个 Pod 都在跑，一次也没重启过。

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

盯 READY、STATUS、RESTARTS 和最后的 LABELS，记下 app 的值，一会儿拿去跟 Service 对。READY 1/1 只说明容器就绪了，端口通不通是另一回事。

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

看 Selector、TargetPort 和 Endpoints 三行。Endpoints 是 Service 眼下认下的后端名单，Events 空着，配置照样可能有错。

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

ENDPOINTS 列是控制面记下的后端地址，PORTS 是端口。这张默认表格不显示每个端点 ready 没有。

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

看两次直连各自回了什么。这一步绕开了 Service，只说明此刻从 client 到这两个 Pod 的 8080 是通的。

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

先看 curl 的错误码。(6) 是名字解析不出来，(7) 是连接建不起来，两者指的方向不一样。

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

- 集群 DNS 解析不出服务名（不成立）：服务名访问不了，头一个想到的常常是 DNS。可 curl 报的是 (7)，卡在建连接这一步；名字解析不出来会报 (6)，也可能直接超时。selector 对不上标签、EndpointSlice 没有地址，这两条线索更直接。
- 应用没在 8080 上正常服务（不成立）：Pod 就绪了请求还失败，很容易怀疑应用自己没在服务。可从 client 直连两个 Pod 的 8080，都拿回了各自的正文，监听和这段网络都是好的，毛病出在 Service 这一层。
- Service 的 selector 选不中这两个 Pod（成立）：Service 的 Selector 是 app=api，两个 Pod 贴的是 app=web，对不上，EndpointSlice 表里也没有地址，几处现象都指向这里。
- Service 的 targetPort 和容器端口对不上（不成立）：describe 里同时看到 80 和 8080，难免怀疑端口映射写错了。可 TargetPort 就是 8080，直连 Pod 的 8080 也通；端口写错也解释不了 EndpointSlice 为什么整个是空的。

### 处置说明

- 删掉两个 Pod，让它们重建（不采用）：Pod 看着没坏，删了重建是很多人的第一反应。可 web-a、web-b 是直接创建的，没有控制器，删了就不会回来，首页会从连不上变成连后端都没有。就算有控制器拉起来，新 Pod 还是 app=web，selector 照样对不上。
- 把 selector 改成 app=web（有效）：改的是 Service 的 selector，Pod 的标签和进程都不用动。控制器收敛后，EndpointSlice 和 describe 里的 Endpoints 会填上两个 Pod 的地址，数据面再照这份名单转发。改完先看端点地址和 ready 条件，再从原来那个 client 请求一次。
- 把 targetPort 改成 80（不采用）：端口本来就是对的。改成 80，selector 还是 app=api，后端名单照样是空的；等 selector 修好了，请求反而会撞上一个没人提供服务的端口。
- 把两个 Pod 的 app 标签改成 api（不采用）：改 Pod 标签也能让 Service 选中它们，看着一步到位。可别的东西可能也认 app=web：网络策略、监控、PDB 都可能靠这个标签挑 Pod，当前输出里看不到这些依赖，改了就可能牵连一片。

### 证据解释

**看 Pod 标签和就绪状态**：盯 READY、STATUS、RESTARTS 和最后的 LABELS，记下 app 的值，一会儿拿去跟 Service 对。READY 1/1 只说明容器就绪了，端口通不通是另一回事。

**查 Service 配置**：看 Selector、TargetPort 和 Endpoints 三行。Endpoints 是 Service 眼下认下的后端名单，Events 空着，配置照样可能有错。

**查端点**：ENDPOINTS 列是控制面记下的后端地址，PORTS 是端口。这张默认表格不显示每个端点 ready 没有。

**直连 Pod**：看两次直连各自回了什么。这一步绕开了 Service，只说明此刻从 client 到这两个 Pod 的 8080 是通的。

**访问 Service**：先看 curl 的错误码。(6) 是名字解析不出来，(7) 是连接建不起来，两者指的方向不一样。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：Service atlas-web 的 selector 写成了 app=api，两个后端 Pod 的标签是 app=web，一个也没选中，EndpointSlice 里没有地址。请求打到 ClusterIP，找不到可转发的后端，curl 报 (7)。把 selector 改成 app=web 后，Endpoints 填上了两个 Pod 的地址，Pod 本身一点没动，经 Service 的请求拿到了正文。

**机制**：Service 只管两件事：选哪些 Pod，端口怎么映射。真正转发包的是 kube-proxy 这类数据面。两头靠 EndpointSlice 连起来：控制器按 selector 找出匹配的 Pod，把地址和就绪等条件写进去，数据面再照这份名单把 ClusterIP:80 转到 PodIP:8080。

selector 写错，链条在最前面就断了。web-a、web-b 照常 Running、Ready，可标签是 app=web，Service 要的是 app=api，一个也没选中。describe 的 Endpoints 是 &lt;none&gt;，EndpointSlice 表里也没有地址，数据面手里是一张空名单。走 Service 的请求连接建不起来，curl 报 (7)。这类错误最安静：Events 是空的，监控也没报警，Pod 看着全都健康。从 client 直连两个 Pod 的 8080 都有正文，正好说明应用和 Pod 网络没问题，断的是 Service 到 Pod 这一段。

改了 selector，控制器重新算端点，EndpointSlice 列出 198.51.100.21、198.51.100.37 和端口 8080，describe 的 Endpoints 也跟着变了。经 Service 再请求一次，返回 atlas-web-b，首页回来了。要留意的是，这一次请求只落到了一个后端上，另一个后端通不通，得逐个直连，或者把请求和后端记录对上。

**预防**：上线前把 Service 的 selector 和 Pod 模板的标签对一遍，盯住就绪端点数，留一个随时能看端点条件的入口。排障时把配置、地址、ready 条件和实际请求分开记，每条结果都写上从哪个客户端、什么时候发的。

**边界与反例**：EndpointSlice 里有地址，不等于每个端点都就绪了，默认表格看不到 ready 条件。几次请求成功，也不等于每个后端都通。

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

ENDPOINTS 列是控制面记下的后端地址，PORTS 是端口。这张默认表格不显示每个端点 ready 没有。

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

先看 curl 的错误码。(6) 是名字解析不出来，(7) 是连接建不起来，两者指的方向不一样。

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

盯 READY、STATUS、RESTARTS 和最后的 LABELS，记下 app 的值，一会儿拿去跟 Service 对。READY 1/1 只说明容器就绪了，端口通不通是另一回事。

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

看 Selector、TargetPort 和 Endpoints 三行。Endpoints 是 Service 眼下认下的后端名单，Events 空着，配置照样可能有错。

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

看两次直连各自回了什么。这一步绕开了 Service，只说明此刻从 client 到这两个 Pod 的 8080 是通的。

</details>

</details>

<details>
<summary>补充说明</summary>

默认情况下，没就绪的后端会留着地址、标成 ready=false，通常不参与转发；publishNotReadyAddresses 等设置会影响就绪条件怎么呈现。(7) 没告诉你名字解析到了哪个 IP，也指不出转发路径上具体断在哪个点。Events 空只代表这次输出里没有事件，看不出配置对不对。直连成功只覆盖这两次请求，别的客户端、别的时刻仍可能有问题，应用也可能时好时坏；READY、STATUS 和重启次数都正常，也还得发一次真实请求来验。端点地址出来了和请求通了是两件事，默认表格不显示 conditions.ready，每个端点就绪没有得另查。后端地址有了请求还失败，再回头查端口、就绪条件和转发。端口要不要改，看实际监听和请求结果。重建只在 Pod 自己出了问题、又有控制器托底时才有意义。查明写错的确实是 Pod 标签，并看过控制器模板和其他选择器，才改 Pod 标签。数据面怎么挑后端，还受版本、策略和会话保持影响。没有可用后端时，客户端看到的可能是拒绝，也可能是超时。本案的 curl 文本只是教学样例；历史上的 BusyBox wget 实测只记录了返回码 1，没有采集同样的 curl 错误。

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一个可以随时丢弃的 Kubernetes 集群（kind 或 minikube 都可以），kubectl 有创建命名空间的权限，节点能拉取 busybox:1.36.1。动手前先跑 kubectl config current-context，看清楚指向的是本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不要复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。需要身份校验、资源限额和回执恢复时，改用课程仓库里的 labs/kubernetes/lab.py。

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

- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [删掉一个 ready 文件，哪些状态会跟着变](probes.md)
- [外部域名偶尔慢，集群内名字却很快](dns-path.md)
- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

</details>

上一篇：[新租户刚上线，生产写入就开始大面积 503](priority-chain.md) · 下一篇：[内存还空着一大半，扩出来的副本却排不上](pending-fit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
