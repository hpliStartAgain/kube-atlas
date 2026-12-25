<a id="集群运维检查"></a>

# 动手维护之前，哪些读数让你停下来？

组件版本、证书、控制面健康、维护对象，一项项读出基线，再看 drain 预演到底覆盖了什么。禁调度、驱逐和真正恢复分开看，升级顺序和回退材料提前备好。

## 本课问题

要升一个 minor、顺手维护几台节点。升级的先后顺序由什么定，drain 卡住了又是谁在拦？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cluster-ops) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1核对版本偏差"></a>

## 步骤 1：先把各组件的实际版本列出来

把客户端、API Server、节点的版本放在一起，再和目标版本的支持范围比。升级过程中的中间状态也要满足条件。

### 操作

```bash
kubectl version
kubectl get nodes -o wide
```

<details>
<summary>看输出与解释</summary>

```text
Client Version: v1.34.x
Server Version: v1.34.x
nodes: VERSION v1.34.x（教学推演样例）
```

样例里客户端、服务端、节点都是 v1.34.x。节点表上那一列主要是 kubelet 的版本，控制面各组件和运行时是什么版本，从这里看不出来。

本课的版本范围是这样的。kubelet 不能比 kube-apiserver 新，最多可以旧 3 个 minor，kubelet 1.25 之前最多旧 2 个。controller-manager、scheduler 也不能比 API Server 新，最多旧 1 个。高可用（HA）部署里几台 API Server 最多差 1 个 minor，kubectl 可以差正负 1 个。具体的升级工具还有自己的约束，一次只跨一个 minor 来规划。

</details>

<a id="步骤-2核对证书有效期"></a>

## 步骤 2：只读看证书还剩多久

在获准的控制面节点上跑 check-expiration，看当前证书是谁签的、什么时候到期，先不续。

### 操作

```bash
# 仅在获准登录控制面节点时执行（只读）：
kubeadm certs check-expiration
```

<details>
<summary>看输出与解释</summary>

```text
CERTIFICATE AUTHORITY 各证书剩余有效期（教学推演样例）
kubeadm 默认证书有效期 1 年，CA 10 年
```

kubeadm 的参考默认是证书 1 年、CA 10 年，可以用 certificateValidityPeriod、caCertificateValidityPeriod 这些配置调整。check-expiration 给的是剩余时间，外部管理的证书和实际部署要另外分清。

控制面的 renew、kubelet 客户端的 rotateCertificates、serving 证书的签名请求（CSR），是三条不同的流程。文件续好了，不代表运行中的组件已经加载了新证书，续期之后还要看信任链和实际在用的证书。

</details>

<details>
<summary>补充说明</summary>

本步只有教学摘要，到节点上读需要授权。

</details>

<a id="步骤-3核对控制面健康"></a>

## 步骤 3：API 就绪和组件状态，分开读

看目标 API Server 的 readyz、livez 和 kube-system 里的组件状态，判断现在适不适合接着规划，etcd 按需单独查。

### 操作

```bash
kubectl get --raw '/readyz?verbose'
kubectl -n kube-system get pods -o wide
kubectl get --raw '/livez?verbose'
```

<details>
<summary>看输出与解释</summary>

```text
readyz check passed
kube-system: apiserver/etcd/controller-manager/scheduler Pod Running
（教学推演样例）
```

readyz 查的是你访问的那台 API Server 就没就绪，包括它配置的依赖检查；livez 看的是活没活着。kube-system 里一片 Running 只是进程这一层，证明不了组件在正常调谐，更证明不了所有 etcd 成员和业务都健康。

要看成员健康，在授权范围内另读 endpoint health/status，见 etcd-watch。API 健康、成员状态、业务请求分开记。不健康就先定位，再决定还升不升。教学输出本身不能当维护准入的证据。

</details>

<a id="步骤-4走节点维护流程dry-run"></a>

## 步骤 4：先读预算，再看 drain 预演

这一步用服务端 dry-run，不做真实维护。先读 PDB、目标 Pod 和节点原来的状态，再对照预演输出，把它和真正的驱逐分开。

### 先预测

说的是正常、真实地执行 drain。一个健康 Pod 受 PDB 保护，PDB 状态已经是最新的，disruptionsAllowed=0，也没用绕开 Eviction 的选项。默认会怎样？

1. 强行删掉这个 Pod，再接着驱逐
2. 跳过这个 Pod，宣布维护完成
3. 等着重试，直到预算允许
4. 把节点的 Ready 改成 NotReady

### 操作

```bash
kubectl get pdb -A
kubectl drain <node-name> --ignore-daemonsets --dry-run=server
kubectl get node <node-name> -o jsonpath='{.spec.unschedulable}'
```

<details>
<summary>看输出与解释</summary>

```text
（教学推演样例：dry-run 列出将被驱逐的 Pod，不真正驱逐；PDB 不允许时报告等待）
```

维护一般是先 cordon，把 spec.unschedulable 设上，再用 drain 处理符合条件的 Pod，维护和验证做完再 uncordon。禁调度不会删掉现有的 Pod，也不等于改 NodeReady。

真正的 drain 默认走 Eviction API，要结合 PDB、就绪和其他阻塞条件来判断。--ignore-daemonsets 允许留着 DaemonSet 的 Pod；清掉 emptyDir 有数据风险，加不加 --delete-emptydir-data 要看数据归谁。

这一步只是预演，有输出不等于真驱逐发生过。实际 Eviction 的全部准入、等待和并发条件，它也替代不了。节点的 unschedulable 要保持原值并读回确认。

答案：第 3 项。

真实的驱逐请求经 Eviction API 检查预算，额度是 0 时一般会等着重试，不会悄悄跳过受保护的 Pod 就说完成了。

最容易混的是 --force。它允许 drain 处理一部分没有控制器管着的 Pod，并不是绕过 PDB。--disable-eviction 才是改用 delete，预算保护的范围因此不同，两者别都叫「强制驱逐」。NotReady 来自健康状态，不是 drain 的默认结果。这里判断的是实际行为，dry-run 片段证明不了实际要等多久。

</details>

<details>
<summary>补充说明</summary>

PDB 为零时实际怎么等、怎么重试，和这次 dry-run 要分开理解。

</details>

<a id="步骤-5明确升级与恢复演练的边界"></a>

## 步骤 5：升级顺序和回退材料，先写清楚

只读 upgrade plan，把版本路径、备份和验证目标列清楚。升级、续期、恢复都要另外的执行范围，本课不跑。

### 操作

```bash
# 只读规划，不执行升级：
kubeadm upgrade plan
kubectl get nodes -o wide
```

<details>
<summary>看输出与解释</summary>

```text
（教学推演样例：upgrade plan 列出可用版本与组件升级建议，不改变集群）
```

kubeadm upgrade plan 给的是规划。一般先处理控制面，让 API Server 的版本能兜住后面的 controller-manager、scheduler 和节点组件，再按工具流程逐节点处理 kubelet、kube-proxy 这些。

upgrade apply 用在第一个控制面节点上，upgrade node 处理其余节点的对应配置，kubelet 这些软件包的更新还得按工具文档另做，别以为跑完这一个命令，全部软件包就都升了。一次跨一个 minor，让每个中间状态都在支持范围里。

动手前，把 etcd 快照、预写日志（WAL）这些实际留着的材料和关键配置都看一遍，能恢复到哪儿取决于备份和方法。恢复以后要验 API、组件和工作负载的请求，只看成员列表不够。这里是教学规划，不是升级或恢复完成的证据。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="版本偏差策略与升级次序"></a>

### 升级先后，是支持范围逼出来的

kubelet 不能比 kube-apiserver 新，参考策略允许最多旧 3 个 minor，kubelet 1.25 之前最多旧 2 个。kube-controller-manager、kube-scheduler、cloud-controller-manager 不能比它连的 API Server 新，最多旧 1 个 minor。

HA 里最新和最旧的 API Server 最多差 1 个 minor。kubectl 和 API Server 可以差正负 1 个 minor。几个版本的 API Server 同时在跑时，还要看客户端连的是哪一台，只比一个节点不够。

所以先规划控制面，再逐节点处理相关组件，免得先升了 kubelet，让它比 API Server 还新。kubeadm upgrade plan 管规划，upgrade apply、upgrade node 分别对应第一个控制面和后续节点，软件包和配置的完整操作以工具文档为准，一次跨一个 minor。

升级过程中的版本偏差也必须在支持范围内，哪怕只是短暂超出，也算不支持。要跨好几个 minor、API Server 版本差太大、或者手里没有能恢复的材料，都得在动手前先解决。

<a id="证书维护流程与恢复演练的检查顺序"></a>

### 证书、节点维护、备份，各验各的

证书先看剩余有效期和是谁在管。kubeadm 的参考默认是客户端证书 1 年、CA 10 年。renew、客户端 rotateCertificates、serving CSR 审批各有各的条件，续完以后还要看运行中的组件确实加载了对应的证书和信任链。

节点维护先禁调度，再通过 Eviction 处理负载，维护和验证都做完才恢复调度。PDB、DaemonSet、emptyDir、没有控制器的 Pod，各有各的检查点。--force 不代表绕过 PDB，直接 delete 或禁用 Eviction 才会改变预算检查的路径，别光看选项名猜意思。

备份要记下快照、WAL、关键配置以及它们的时间。能恢复到哪个状态，取决于实际的材料和恢复方法，光看这些文件名，承诺不了任意时间点都能恢复。restore 要停成员、重建数据目录、做健康校验，得在授权的维护窗口里做，并且验证业务。

可以按版本偏差、证书、控制面、PDB 和负载分布、备份材料、变更、验证这个顺序准备。预演过了、请求被受理了、组件起来了、业务恢复了，每一步都要自己的证据，谁也替代不了谁。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 版本偏差 | 实际组件版本差多少 |
| 证书 | 当前证书什么时候到期 |
| 控制面组件 | readyz 查了哪些依赖 |
| 节点维护 | 禁调度和驱逐各看哪个字段 |
| PDB 与工作负载 | 预算选中了哪些健康 Pod |
| 备份与恢复 | 恢复以后还要验哪些请求 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

计划从 1.34 升到 1.35，下面哪种顺序符合本课的版本偏差约束？

1. 先升 apiserver，再升控制器，最后升 kubelet
2. 先把所有 kubelet 升完，再处理控制面
3. 先把 etcd 升到最新主版本，再处理 Kubernetes
4. 先把 kubectl 升到 1.36，再升其他组件

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

先让 API Server 的版本能支撑后面的组件，再处理控制器和节点上的 kubelet，一步步都留在支持范围里。具体工具的完整步骤还要单独看。

先升 kubelet 听着稳妥，节点一台台来，可它会让 kubelet 比 1.34 的 API Server 新，直接越界。etcd 主版本不是 Kubernetes 升 minor 的固定前置步骤，要单独评估兼容性。kubectl 1.36 对 1.34 的 API Server 差了 2 个 minor，也超出了正负 1 的参考范围。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

新 Pod 能不能调度过来，健康 Pod 能不能被驱逐走，分别受什么约束？

这个模型比较两件事：普通新 Pod 能不能把这个节点当候选，以及对一个健康 Pod 做一次 Eviction。假定没有直接绑定、特殊容忍或别的阻塞，PDB 状态是最新的，也没有并发驱逐。

| 组别 | 节点是否禁调度 | PDB 可用中断数 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 允许新调度 | 1 | 可以当调度候选，可以驱逐一次 | 节点还没禁调度，健康 Pod 的预算还剩 1，新副本也可能被选到这个节点上。 | 分别读 unschedulable 和 disruptionsAllowed，看 PDB 的 selector 和目标 Pod。 |
| B | 允许新调度 | 0 | 可以当调度候选，驱逐要等 | 新调度的资格还在，可健康 Pod 这次没有能用的中断额度。 | 比较节点字段，以及 PDB 的 currentHealthy、desiredHealthy、disruptionsAllowed。 |
| C | 禁止新调度 | 1 | 不再接新调度，可以驱逐一次 | 禁调度本身不删原来的 Pod，预算允许时，对应的 Eviction 可以接着做。 | 分别看节点字段、已有 Pod 的绑定和预算，再读实际的驱逐记录。 |
| D | 禁止新调度 | 0 | 不再接新调度，驱逐要等 | 节点已经禁调度了，健康 Pod 的零预算是另一道限制。cordon 了，不等于 drain 已经完成。 | 读节点的禁调度状态和 PDB 的缺口，再对照还留在节点上的目标 Pod。 |

</details>

## 独立复现与预检

在可以丢的测试集群里，用获授权的 kubectl 身份读状态、跑服务端 dry-run，不做真实的升级、续期或驱逐。先选好节点，把它 spec.unschedulable 的原值记下来。节点侧的 kubeadm 是可选的，要单独授权。没有可用集群、权限不够、或者 readyz 失败，就记下来停手。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl version
kubectl get nodes -o wide
kubectl get --raw '/readyz?verbose'
kubectl -n kube-system get pods -o wide
kubectl get pdb -A
kubectl drain <node-name> --ignore-daemonsets --dry-run=server
kubectl get node <node-name> -o jsonpath='{.spec.unschedulable}'
```

预期与验证：读出客户端、服务端和节点的版本，按实际组件版本对偏差。记下 readyz、PDB 和 drain 预演。预演不等于真驱逐验证，别拿它的输出去断言实际的等待过程。做完以后节点的 unschedulable 应该还是原值。可选的 kubeadm certs check-expiration、upgrade plan 只用来读规划，没做升级或续期。


## 清理

实验不建对象，drain 用的是 dry-run。读回节点的 spec.unschedulable，和原值一致，就说明节点没被改、Pod 也没被驱逐，不用删资源。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：版本、证书、API 健康与 drain 预演均为教学推演，未在真实集群执行。版本范围、证书默认值、kubeadm 流程和 PDB 语义依据所列文档，具体版本、工具限制和 dry-run 覆盖需结合环境核对。

配套现场实验未覆盖升级维护。实际升级、续期、恢复与驱逐不属于本实验。快照与 WAL 保留技术脉络，不作为任意时间点恢复承诺，预演也不作为实际 Eviction 成功的证明。

内容修订：1。

- [Kubernetes 文档：版本偏差策略](<https://kubernetes.io/releases/version-skew-policy/>)
- [Kubernetes 文档：kubeadm 证书管理](<https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/>)
- [Kubernetes 文档：kubeadm 升级](<https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-upgrade/>)
- [Kubernetes 文档：中断与 PDB](<https://kubernetes.io/docs/concepts/workloads/pods/disruptions/>)
- [etcd v3.5 文档：灾难恢复](<https://etcd.io/docs/v3.5/op-guide/recovery/>)

</details>

## 关联课程与演练

- [断线回来，拿旧的 resourceVersion 还接得上吗？](etcd-watch.md)
- [Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md)
- [CPU 早就超了目标，HPA 怎么一动不动？](hpa-pdb.md)
- [管理界面说 Unavailable，下游集群未必出事](management-plane.md)
- [两次都是 Forbidden，拦下请求的是同一层吗？](api-admission.md)

上一篇：[CPU 早就超了目标，HPA 怎么一动不动？](hpa-pdb.md) · 下一篇：[管理界面说 Unavailable，下游集群未必出事](management-plane.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
