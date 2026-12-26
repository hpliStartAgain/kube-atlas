# 一次 apply 的全程

<a id="pod-创建之旅"></a>
<a id="步骤-1提交-deployment-并立即读回"></a>
<a id="步骤-2核对归属关系与期望副本"></a>
<a id="步骤-3跟踪调度绑定事件"></a>
<a id="步骤-4观察节点侧接管与状态回报"></a>
<a id="步骤-5删除一个-pod看控制器补位"></a>
<a id="syncdeployment一个-key-触发的完整调谐"></a>
<a id="从-api-对象到节点进程时序权限与静态-pod-例外"></a>

第五部分 从一台机器到一个集群

敲下回车不到一秒，终端就说 created，可 Pod 明明还没跑起来。从声明落盘到容器真正运行，中间经过了谁，停掉谁又会卡在哪里？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pod-journey) · 约 16 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

这是第五部分的最后一课。前四课里，我们已经把集群、Pod、ReplicaSet、Deployment 和声明式对象逐一摸清了。现在把镜头拉远，看一次最普通的 `kubectl apply` 在整个集群里走过的完整旅程。

你一定见过下面这个画面。按下回车，命令几乎立刻返回 `created`，可紧接着敲 `kubectl get` 一看，Pod 还没跑起来。

```console
[node-1]$ cat cmd.txt
20:51:35.757 按下回车
deployment.apps/notes created
20:51:35.909 命令返回
NAME                    READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/notes   0/1     1            0           1s

NAME                         READY   STATUS              RESTARTS   AGE
pod/notes-6b4fd7d989-njz68   0/1     ContainerCreating   0          1s
```

20:51:35.757 敲下回车，35.909 命令返回，全程只用了 152 毫秒，直到 36.919 这份 Pod 才真正变成 Running。

这说明一件事：<strong>终端打印的 `created`，只代表你的那份声明已经存进了数据库，真正的接力赛这时候才刚刚鸣枪。</strong>

接下来我们把四处真实记录拼在同一根毫秒时间轴上：API Server 的审计日志、etcd 的修改序号，以及落脚节点 node-2 上的程序启动追踪、containerd 日志和 kubelet 日志。为了看清整条链，实验只跑 1 份副本，并临时让 node-1 和 node-3 不可调度，把节点动作全部集中到 node-2。

## 一秒钟里的十站接力

以 API Server 答复 kubectl 创建成功的时刻为 0.0 ms，整趟旅程在大约一秒出头走完。我们把最关键的时间点拆成三段走读。

第一段从 0.0 ms 到 71.8 ms，全都在控制面里完成接力。

```console
     0.0 ms  kubectl            create deployments notes -> 201
    11.3 ms  Deployment 控制器  create replicasets notes-6b4fd7d989 -> 201
    26.0 ms  Deployment 控制器  update deployments/status notes -> 409
    42.6 ms  Deployment 控制器  update deployments/status notes -> 409
    45.8 ms  ReplicaSet 控制器  create pods （新建） -> 201
    46.2 ms  调度器             create pods/binding notes-6b4fd7d989-njz68 -> 201
    67.1 ms  kubelet            patch pods/status notes-6b4fd7d989-njz68 -> 200
```

只用了几十毫秒，对象就完成了三级接力。kubectl 存下 Deployment 后退出；Deployment 控制器建出 notes-6b4fd7d989；ReplicaSet 控制器建出 Pod njz68；紧接着调度器挑中 node-2，提交一条绑定记录写上机器名；node-2 上的 kubelet 立刻认领并回写状态。

你可能注意到了 26.0 ms 和 42.6 ms 那两行：Deployment 控制器写状态时自己先后撞上了两次 409。它完全不慌，重取最新版本再写一次就过了，正好印证上一课说的 409 是系统内部的日常。

多说明一句，审计日志记的是答复完成的时刻，而且 node-1 和 node-2 的时钟相差约 6 毫秒，差几毫秒的两行不能仅凭时间戳断先后。真正可靠的先后顺序要看 etcd 严格递增的修改序号：18663 新建 Deployment，18664 新建 ReplicaSet，18668 新建 Pod，18669 调度器给 Pod 写上 node-2，一步不乱。

第二段是真正耗时的大头，从 176.8 ms 到 699.7 ms，全都发生在 node-2 节点上。

```console
   176.8 ms  kubelet 日志       开始准备存储卷 kube-api-access-v895c
   353.8 ms  containerd         "RunPodSandbox for name:\"notes-6b4fd7d989-njz68\" ..."
   422.9 ms  node 上的程序      启动 /opt/cni/bin/flannel（pid 67006）
   423.3 ms  node 上的程序      启动 /opt/cni/bin/loopback（pid 67007）
   430.2 ms  node 上的程序      启动 /opt/cni/bin/bridge（pid 67018）
   446.4 ms  node 上的程序      启动 /opt/cni/bin/host-local（pid 67026）
   457.5 ms  node 上的程序      启动 /opt/cni/bin/portmap（pid 67033）
   480.0 ms  node 上的程序      启动 /usr/bin/containerd-shim-runc-v2（pid 67044）
   504.3 ms  node 上的程序      启动 /usr/bin/runc（pid 67067）
   601.1 ms  node 上的程序      启动 /pause（pid 67080）
   607.6 ms  containerd         "CreateContainer within sandbox \"30adbe958e03\" for container name:\"notes\""
   633.2 ms  containerd         "StartContainer for \"07ddc9c742f8\""
   694.4 ms  node 上的程序      启动 /notes（pid 67108）
```

把这段拆开读，前面四部分学过的所有零件在这里全聚齐了。

kubelet 先给 Pod 挂好默认自带的访问凭据卷，再调用 containerd 的 `RunPodSandbox`。containerd 建沙箱时，依次拉起五个 `/opt/cni/bin/` 下的独立可执行程序：flannel、loopback、bridge、host-local 和 portmap，替沙箱接好网线、分好 IP。

注意它们全都早于 601.1 ms 的 `/pause` 和 694.4 ms 的 `/notes`，再次印证网络先于容器存在。而且这次镜像已缓存在节点上，如果是第一次拉取大镜像，这一段还会更长。

第三段是结果传回控制面，从 1011.6 ms 到 1020.4 ms。

```console
  1011.6 ms  kubelet            patch pods/status notes-6b4fd7d989-njz68 -> 200
  1017.0 ms  ReplicaSet 控制器  update replicasets/status notes-6b4fd7d989 -> 200
  1020.4 ms  Deployment 控制器  update deployments/status notes -> 200
```

你看出来一个小时间差：694.4 ms 时 `/notes` 已经在节点上跑起来了，可直到 1011.6 ms 之后，`kubectl get` 里才看得到 Running。分布式系统里，你查到的状态永远比真实世界晚一小拍。

## 组件之间从不直接通话

读完上面十站，最容易产生一个误解：是不是 API Server 收到请求后，打电话通知 Deployment 控制器，调度器选完机器后再打电话告诉 node-2 上的 kubelet？

用 `ss` 按进程汇总 node-1 和 node-2 上所有建立好的 TCP 连接（每行开头的数字是连接条数，后面是目标地址和进程名），答案就在里面。

```console
[node-1]$ ss -tnp state established "dport = :6443" | awk "NR>1 {print \$4, \$5}" | sed -E "s/:[0-9]+ users/ users/; s/,pid=[0-9]+,fd=[0-9]+//" | sort | uniq -c
      1 127.0.0.1 users:(("kube-apiserver"))
      2 192.0.2.11 users:(("kube-controller"))
      1 192.0.2.11 users:(("kube-proxy"))
      2 192.0.2.11 users:(("kube-scheduler"))
      1 192.0.2.11 users:(("kubelet"))
[node-2]$ ss -tnp state established "dport = :6443" | awk "NR>1 {print \$4, \$5}" | sed -E "s/,pid=[0-9]+,fd=[0-9]+//"
192.0.2.11:6443 users:(("kubelet"))
192.0.2.11:6443 users:(("kube-proxy"))
[node-1]$ ss -tnp state established "dport = :2379" | grep -o "users.*" | sed -E "s/,pid=[0-9]+,fd=[0-9]+//" | sort | uniq -c
     58 users:(("kube-apiserver"))
```

连接表很短（第一行 `127.0.0.1` 是 kube-apiserver 自己连自己）。连着 2379 端口访问 etcd 的，整个集群只有 kube-apiserver 一家。而 controller-manager、scheduler、kubelet 和 kube-proxy，全部只连着 6443 端口的 kube-apiserver。组件两两之间没有直接连接，唯一常见例外是执行 `kubectl logs` 或 `exec` 时，API Server 会反连 kubelet。

那既然不打电话，调度器选完 node-2，node-2 上的 kubelet 怎么知道轮到自己干活了？看两处极短的源码就彻底懂了。

首先，调度器干的唯一一件事，就是给 API Server 交一条绑定记录，API Server 收到后先确认 Pod 未被删除、尚未分配节点且没有调度门闩（`SchedulingGates`，非空时暂缓调度），再把机器名写进 Pod 的 `spec.nodeName` 字段。

`pkg/registry/core/pod/storage/storage.go:233-243`（Kubernetes v1.34.10）

```go
		if pod.DeletionTimestamp != nil {
			return nil, fmt.Errorf("pod %s is being deleted, cannot be assigned to a host", pod.Name)
		}
		if pod.Spec.NodeName != "" {
			return nil, fmt.Errorf("pod %v is already assigned to node %q", pod.Name, pod.Spec.NodeName)
		}
		if len(pod.Spec.SchedulingGates) != 0 {
			return nil, fmt.Errorf("pod %v has non-empty .spec.schedulingGates", pod.Name)
		}
		pod.Spec.NodeName = machine
```

而每台节点上的 kubelet 启动时，都会向 API Server 订阅一条带过滤条件的变化通知：

`pkg/kubelet/config/apiserver.go:37-38`（Kubernetes v1.34.10）

```go
func NewSourceApiserver(c clientset.Interface, nodeName types.NodeName, nodeHasSynced func() bool, updates chan<- interface{}) {
	lw := cache.NewListWatchFromClient(c.CoreV1().RESTClient(), "pods", metav1.NamespaceAll, fields.OneTermEqualSelector("spec.nodeName", string(nodeName)))
```

到这里就连上了。<strong>整个 Kubernetes 里没有总指挥，API Server 就像一块公共黑板。每一站只盯着黑板上自己关心的那类变化，做完一件事把结果写回黑板，下一站自然就会接棒。</strong>

把这十站的「等什么、做什么、写回哪」收进一张总表，这就是第八部分逐站深潜的路线图。

| 站 | 盯着什么变化 | 只做一件事 | 写回哪里 |
| --- | --- | --- | --- |
| kubectl | 用户敲命令 | 读 YAML 发请求 | POST Deployment |
| API Server | 收到 HTTP 请求 | 认证、鉴权、补默认值、校验 | 写入 etcd |
| etcd | API Server 写入 | 持久化并给出全局修改序号 | 返回 revision |
| Deployment 控制器 | Deployment 变化 | 按模板哈希创建并调整 ReplicaSet | 创建或更新 ReplicaSet |
| ReplicaSet 控制器 | ReplicaSet 变化 | 算差值，数量不够就按模板建 Pod | 创建或删除 Pod |
| 调度器 | `nodeName` 为空的 Pod | 过滤打分挑出一台节点 | 写入 `pods/binding` |
| kubelet | `nodeName` 等于自己的 Pod | 准备卷并指挥运行时 | 回写 `pods/status` |
| containerd | kubelet 的 CRI 请求 | 建沙箱、调 CNI、建并启动容器 | 返回沙箱与容器状态 |
| CNI 插件 | containerd 调用 | 接通网卡并分配 Pod IP | 通过返回值交回 |
| runc | shim 调用 | 拉起 `/pause` 或 `/notes` 后退出 | 移交进程给 shim |

## 停掉谁，就卡在谁那里

检验你有没有真正看懂这张地图，最好的办法是做破坏实验：依次把四个关键组件停掉，再提交同一份 `notes.yaml`，看看分别会卡在什么画面。

第一次，停掉 kube-controller-manager，提交后等十秒。

```console
[node-1]$ kubectl apply -f notes.yaml; sleep 10; kubectl get deploy,rs,pods
deployment.apps/notes created
NAME                    READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/notes   0/1     0            0           10s
```

`created` 照常成功，可十秒过去，连 ReplicaSet 和 Pod 的影子都没有，终端也没报错。不是出错了，是没人把 Deployment 翻译成 ReplicaSet。把 controller-manager 放回去后，不用重新 apply，几十秒内它自己从停下的地方接续跑完。

第二次，停掉 kube-scheduler，提交后等十秒。

```console
[node-1]$ kubectl get pods -o wide
NAME                     READY   STATUS    RESTARTS   AGE   IP       NODE
notes-6b4fd7d989-wvh8k   0/1     Pending   0          10s   <none>   <none>
[node-1]$ kubectl get pods -o json | jq -c ".items[0] | {nodeName: .spec.nodeName, conditions: .status.conditions}"
{"nodeName":null,"conditions":null}
```

这次 Deployment、ReplicaSet 和 Pod 都建出来了，但 Pod 一直停在 Pending，节点为空，条件也为空。平时资源不够导致 Pending 时，事件里还能看到 `FailedScheduling`，那是调度器写的；调度器不在，连一句解释都不会有。

第三次，停掉 node-2 上的 kubelet，提交后等十秒。

```console
[node-1]$ kubectl get pods -o wide
NAME                     READY   STATUS    RESTARTS   AGE   IP       NODE
notes-6b4fd7d989-6cwgq   0/1     Pending   0          10s   <none>   node-2
[node-1]$ kubectl get pods -o json | jq -c ".items[0] | {nodeName: .spec.nodeName, conditions: .status.conditions}"
{"nodeName":"node-2","conditions":[{"status":"True","type":"PodScheduled",...}]}
```

请把第二次和第三次并排对比，这是值班排障 Pending 的第一条经验。同样是 Pending，这次 `nodeName` 已经填上了 node-2，`PodScheduled` 也是 True，说明调度器早干完活了，卡住的是 node-2 上的 kubelet 没来领活。以后遇到 Pod 卡在 Pending，第一眼永远先看 `nodeName` 有没有值。

把刚才停掉的 node-2 kubelet 恢复，让 `6cwgq` 真正跑起来拿到 IP `198.51.100.78` 后，我们再做最后一次实验。

先猜一下：第四次实验：现在 notes 已经在 node-2 上跑起来了，IP 是 198.51.100.78。我们直接把控制面的 kube-apiserver 停掉，此时用 `curl http://198.51.100.78:8080/` 访问记事本服务，结果会怎样？

1. 立刻连不上，因为所有发往 Pod 的请求都要先经过 API Server 转发
2. 无法响应新请求，已有的连接也会断开
3. kubectl 全部失灵，但直接访问 notes 依然正常返回 200 OK

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

控制面只管改变状态，不在业务流量的路径上。kube-apiserver 停掉后，你无法用 kubectl 查询或变更集群，但节点上已经跑起来的容器进程和网络转发规则完全不受影响。

</details>

看一眼第四次实测的结果，正好验证上面的判断。

```console
（kube-apiserver 已停）
[node-1]$ kubectl get pods 2>&1 | tail -1
The connection to the server 192.0.2.11:6443 was refused - did you specify the right host or port?
[node-1]$ curl -s -m 2 -i http://198.51.100.78:8080/ | grep -E 'HTTP|X-Served'
HTTP/1.1 200 OK
X-Served-By: notes-6b4fd7d989-6cwgq
```

记住这个分界：控制面负责把世界改造成期望的样子，数据面负责承载已经跑起来的业务流量。控制面短时间故障时，变更会冻结，但线上正在跑的业务不会跟着一起倒下。

下面这张互动图把刚才的毫秒时间线和四次停组件实验合在了一起。你可以先在「全部正常」下按步骤一站一站走完，再切换「停 controller」「停 scheduler」「停 kubelet」或「停 apiserver」，观察接力棒精准卡在哪一站。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/pod-journey)

## 总结

执行完 apply 看到的 `created` 只表示声明已经存好，之后由控制器、调度器、kubelet 和 containerd 一站一站接着做，大约一秒后 Pod 才跑起来。它们彼此不通话，每一站只看 API Server 上自己关心的那类对象，做完再写回去。

所以排障时可以按顺序问：该有的对象建出来了吗，`nodeName` 填了吗，节点上的 kubelet 动手了吗。答案在哪一步断掉，就去看哪个组件。控制面停了，变更会冻结，已经跑起来的业务照常工作。

到这里，第五部分就全部走完了，你的 notes 已经在一套三节点集群里稳稳跑起来了。

不过回头看时间线上 422 ms 到 457 ms 那五行一闪而过的 `/opt/cni/bin/` 程序，还有前面留下的悬念：Pod 跑起来了，它的网络究竟是怎么接通到跨主机的？它的 IP 随时会变，别的程序又怎么稳定找到它？从下一课开始，我们进入第六部分，把集群里的网络一寸一寸走通。

## 换个地方想一想

你提交了一个 Deployment，过了一分钟发现 Pod 一直处于 Pending 状态，检查详情看到 `spec.nodeName` 已经是 node-2，`PodScheduled` 为 True。最应当先排查哪个位置？

1. kube-scheduler，因为它还没有给这个 Pod 分配节点
2. kube-controller-manager，因为它还没有创建出 Pod 对象
3. node-2 上的 kubelet 与容器运行时，因为调度已经完成，但节点侧尚未把容器拉起来

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

Pod 对象已经存在说明控制器已完成工作，`spec.nodeName` 已填成 node-2 且 `PodScheduled` 为 True 说明调度器已完成绑定，问题出在 node-2 节点接手之后的环节。

</details>

## 关联实测

- [Pending 时，先确认 Pod 绑定了吗](observation-k8s-pending-selector.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。调度对照通过重建完成，各阶段的 Pod UID 不同，没有对已绑定 Pod 进行原地迁移。

## 来源

Kubernetes v1.34.10，containerd 2.4.3，bpftrace 0.22.1

- [Kubernetes Components](<https://v1-34.docs.kubernetes.io/docs/concepts/overview/components/>)：控制面与节点组件通过 API Server 协作的整体架构
- [Pod Lifecycle](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/>)：Pod 状态阶段与 Conditions 条件说明
- [Kubernetes v1.34.10 default\_binder.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/scheduler/framework/plugins/defaultbinder/default_binder.go#L52-L75>)：调度器向 API Server 提交 Binding 记录的源码
- [Kubernetes v1.34.10 pod/storage.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/registry/core/pod/storage/storage.go#L233-L243>)：API Server 处理绑定并写入 spec.nodeName 的源码
- [Kubernetes v1.34.10 kubelet/config/apiserver.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/config/apiserver.go#L37-L38>)：kubelet 按 spec.nodeName 订阅本节点 Pod 的源码

上一篇：[声明式 API 与对象](declarative-api.md) · 下一篇：[CNI：Pod 的网络是谁接的](cni-ipam.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
