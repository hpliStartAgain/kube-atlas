<a id="集群运维检查"></a>

# 维护前，逐项查版本、健康和预算

按组件版本、证书、控制面和维护对象逐项读取基线，再看 drain 预演覆盖了什么。区分禁调度、Eviction 与实际恢复，把升级顺序和回退材料提前核对。

## 本课问题

准备维护一个节点，哪些读数能支持继续，哪些结果需要先停下来核对？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cluster-ops) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1核对版本偏差"></a>

## 步骤 1：先列出各组件实际版本

将客户端、API Server 和节点版本放在一起，再与目标版本的支持范围比较，检查升级中间状态是否也满足条件。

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

教学样例的客户端、服务端和节点都是 v1.34.x。节点表给出的主要是 kubelet 版本，不能据此推断所有控制面组件或运行时版本一致。

本课版本范围中，kubelet 不得新于 kube-apiserver，可最多旧 3 个 minor，kubelet 1.25 之前最多旧 2 个。controller-manager、scheduler 不得新于 API Server，可最多旧 1 个。高可用（HA）部署中的 API Server 最多相差 1 个 minor，kubectl 则可相差正负 1 个。具体升级工具还有自己的约束，一次按一个 minor 规划。

</details>

<a id="步骤-2核对证书有效期"></a>

## 步骤 2：只读查看证书剩余时间

在获准的控制面节点读取 check-expiration，确认当前证书由谁签发、何时到期，暂不执行续期。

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

kubeadm 参考默认证书有效期为 1 年，CA 为 10 年，可由 certificateValidityPeriod、caCertificateValidityPeriod 等配置调整。check-expiration 展示剩余时间，仍应区分外部管理的证书和实际部署。

控制面 renew、kubelet 客户端 rotateCertificates 与 serving 证书的签名请求（CSR）是不同流程，不能仅凭文件已续期认定运行组件已加载。续期完成后还需核对信任链与实际使用证书。本步只有教学摘要，节点读取需要授权。

</details>

<a id="步骤-3核对控制面健康"></a>

## 步骤 3：分别读 API 就绪和组件状态

检查目标 API Server 的 readyz、livez 与 kube-system 组件状态，确认当前是否适合继续规划，再按需要单独查 etcd。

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

readyz 检查所访问 API Server 的就绪，包括它所配置的依赖检查，livez 关注存活。kube-system 的 Running 只是一层进程状态，不能独立证明组件调谐、所有 etcd 成员与业务都健康。

如需成员健康，另在授权范围内读 endpoint health/status，见 etcd-watch。API 健康、成员状态与业务请求分别记录。不健康时先定位，再决定是否继续升级，教学输出本身不是维护准入证据。

</details>

<a id="步骤-4走节点维护流程dry-run"></a>

## 步骤 4：读取预算，再看 drain 预演

这一步使用服务端 dry-run，不执行真实维护。先读 PDB、目标 Pod 与节点原状态，再对照预演输出，区分它与实际驱逐。

### 先预测

考虑正常实际执行的 drain：一个健康 Pod 受已更新到最新状态的 PDB 保护，disruptionsAllowed=0，未使用绕过 Eviction 的选项。默认会怎样？

1. 强行删除这个 Pod，再继续驱逐
2. 跳过这个 Pod，并宣布维护完成
3. 等待并重试，直到预算允许
4. 把节点 Ready 改为 NotReady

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

维护通常先 cordon，设置 spec.unschedulable，再通过 drain 处理符合条件的 Pod，维护与验证完成后 uncordon。禁调度不会直接删除现有 Pod，也不等同于设置 NodeReady。

真实 drain 默认使用 Eviction API，需结合 PDB、就绪和其他阻塞判断。--ignore-daemonsets 允许保留 DaemonSet Pod，emptyDir 清除涉及数据风险，--delete-emptydir-data 需按实际数据归属决定。

本步仅预演，输出不证明真实驱逐已经发生，也不能替代实际 Eviction 的全部准入、等待和并发条件。PDB 为零时的实际等待与重试要和当前 dry-run 分开理解，节点 unschedulable 应保留原值并回读。

答案：第 3 项。

这个真实驱逐请求经 Eviction API 检查预算，额度为 0 时通常等待并重试，不能静默跳过受保护 Pod 后宣布完成。

--force 允许 drain 处理部分没有控制器管理的 Pod，不等于绕过 PDB。--disable-eviction 会改用 delete，预算保护范围因而不同，不能把两者混称强制驱逐。NotReady 来自健康状态，不是 drain 的默认结果。这里判断实际行为，不以 dry-run 片段证明实际等待时长。

</details>

<a id="步骤-5明确升级与恢复演练的边界"></a>

## 步骤 5：先写清升级顺序与可恢复材料

只读取 upgrade plan，将版本路径、备份和验证目标列清楚。升级、续期与恢复都需要另外的执行范围，本课不运行它们。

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

kubeadm upgrade plan 提供规划信息。一般先处理控制面，使 API Server 版本能够容纳后续 controller-manager、scheduler 与节点组件，再按工具流程逐节点处理 kubelet、kube-proxy 等。

upgrade apply 用于首个控制面节点的升级步骤，upgrade node 处理其余节点相应配置，kubelet 等软件包更新还需按工具文档执行，不能把一个命令名称当作全部软件包升级。一次跨一个 minor，保持所有中间状态受支持。

事前核对 etcd 快照、预写日志（WAL）等实际保存材料和关键配置，恢复位置取决于备份与方法。恢复需验证 API、组件与工作负载请求，不能只看成员列表。这里为教学规划，不构成升级或恢复已完成的证据。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="版本偏差策略与升级次序"></a>

### 升级次序由支持范围决定

kubelet 不得新于 kube-apiserver，参考策略允许最多旧 3 个 minor，kubelet 1.25 之前最多旧 2 个。kube-controller-manager、kube-scheduler、cloud-controller-manager 不得新于所连接 API Server，最多旧 1 个 minor。

HA 最新与最旧 API Server 最多相差 1 个 minor。kubectl 与 API Server 可相差正负 1 个 minor。多版本 API Server 并存时，还应核对客户端连接到哪一个版本，不能只比较一个节点。

因此先规划控制面，再逐节点处理相关组件，避免先升 kubelet 使其新于 API Server。kubeadm upgrade plan 负责规划，upgrade apply、upgrade node 分别属于首个控制面与后续节点步骤，软件包与配置的完整操作以工具文档为准，一次跨一个 minor。

升级中的版本偏差也必须处于支持范围，不是等长期存在才算不支持。跨多个 minor、API Server 版本差过大或没有可恢复材料，都需要在执行前解决。

<a id="证书维护流程与恢复演练的检查顺序"></a>

### 证书、节点维护与备份，按对象分别验收

证书先查剩余有效期与管理方式。kubeadm 参考默认客户端证书 1 年、CA 10 年。renew、客户端 rotateCertificates、serving CSR 审批各自有条件，续期后还要确认运行组件加载了相应证书和信任链。

节点维护先禁调度，再通过 Eviction 处理工作负载，维护和验证完成后再恢复调度。PDB、DaemonSet、emptyDir 与无控制器 Pod 都有各自检查点。--force 不代表绕过 PDB，直接 delete 或禁用 Eviction 才改变预算检查路径，不能用选项名称代替语义。

备份需记录快照、WAL、关键配置及其时间。能恢复到哪个状态取决于实际材料和恢复方法，不存在只看这些文件名就能承诺的任意时点保证。restore 涉及停成员、重建数据目录与健康校验，应在授权维护窗口执行，并验证业务。

可按版本偏差、证书、控制面、PDB 与工作负载分布、备份材料、变更、验证的顺序准备。预演、受理、组件可用与业务恢复各自需要证据，不能相互代替。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 版本偏差 | 实际组件版本相差多少 |
| 证书 | 当前证书何时到期 |
| 控制面组件 | readyz 检查了哪些依赖 |
| 节点维护 | 禁调度和驱逐各看哪个字段 |
| PDB 与工作负载 | 预算选择了哪些健康 Pod |
| 备份与恢复 | 恢复后还需验证哪些请求 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

计划从 1.34 升到 1.35，以下哪种顺序符合本课版本偏差约束？

1. 先升 apiserver，再升控制器，最后升 kubelet
2. 先把所有 kubelet 升级，再处理控制面
3. 先将 etcd 升到最新主版本，再处理 Kubernetes
4. 先把 kubectl 升到 1.36，再升级其他组件

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

先使 API Server 的版本能够支持后续组件，再处理控制器与节点 kubelet，逐步保持支持范围。具体工具的完整步骤还需单独核对。

先升 kubelet 会使其新于 1.34 API Server。etcd 主版本不是 Kubernetes minor 的固定前置步骤，需要独立兼容性评估。kubectl 1.36 相对 1.34 API Server 跨 2 个 minor，也超出正负 1 的参考范围。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

新调度资格与健康 Pod 驱逐，分别受什么约束？

本模型比较普通新 Pod 的节点候选资格，以及一次健康 Pod 的 Eviction。固定无直接绑定、特殊容忍或其他阻塞，PDB 状态已更新到最新且无并发驱逐。

| 组别 | 节点是否禁调度 | PDB 可用中断数 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 允许新调度 | 1 | 可作调度候选，可执行一次驱逐 | 节点尚未禁调度，健康 Pod 的预算还有 1，新副本也仍可能选入该节点。 | 分别读 unschedulable 与 disruptionsAllowed，核对 PDB selector 和目标 Pod。 |
| B | 允许新调度 | 0 | 可作调度候选，驱逐等待 | 新调度资格仍在，但健康 Pod 没有本次可用中断额度。 | 比较节点字段与 PDB currentHealthy、desiredHealthy、disruptionsAllowed。 |
| C | 禁止新调度 | 1 | 排除新调度候选，可执行一次驱逐 | 禁调度本身不删除原 Pod，预算允许时相应 Eviction 可继续。 | 分别核对节点字段、已有 Pod 绑定与预算，再读实际驱逐记录。 |
| D | 禁止新调度 | 0 | 排除新调度候选，驱逐等待 | 节点已禁调度，健康 Pod 的零预算仍是另一项限制，不能由 cordon 推出 drain 完成。 | 读节点禁调度与 PDB 缺口，再对照仍留在节点上的目标 Pod。 |

</details>

## 独立复现与预检

在可丢弃测试集群用获授权 kubectl 身份读取状态与服务端 dry-run，不执行真实升级、续期或驱逐。先选定节点并记录其 spec.unschedulable 原值。节点侧 kubeadm 为可选项，需要单独授权。无可用集群、权限不足或 readyz 失败时记录并停止。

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

预期与验证：读取客户端、服务端与节点版本，按实际组件版本核对偏差。记录 readyz、PDB 和 drain 预演。预演不等于真实驱逐验证，不以其输出断言实际等待过程。执行后节点 unschedulable 应仍为原值。可选 kubeadm certs check-expiration、upgrade plan 只用于读取规划，未执行升级或续期。


## 清理

本实验不创建对象，drain 使用 dry-run。回读节点 spec.unschedulable 与原值一致，确认未改变节点或驱逐 Pod，无需删除资源。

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

- [WATCH 断了，旧版本还能接着用吗？](etcd-watch.md)
- [节点有压力，先读条件和时间](node-pressure.md)
- [HPA 在算什么，PDB 又在等什么](hpa-pdb.md)
- [管理界面的状态，去下游再核对](management-plane.md)
- [换个身份创建 Pod](api-admission.md)

上一篇：[HPA 在算什么，PDB 又在等什么](hpa-pdb.md) · 下一篇：[管理界面的状态，去下游再核对](management-plane.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
