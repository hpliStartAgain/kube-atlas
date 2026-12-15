# 集群运维检查

建立升级与维护前的检查顺序：版本偏差、证书有效期、控制面健康、PDB 与节点维护流程，理解 kubeadm 升级次序与恢复演练的边界，避免把维护变成故障。

从 API 对象到请求成功 · 第 17 项 · 预计 25 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/cluster-ops) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 版本偏差 | 组件版本差多少 |
| 证书 | 公开证书何时到期 |
| 控制面组件 | 就绪检查覆盖哪些依赖 |
| 节点维护 | 禁调度与驱逐分别看哪里 |
| PDB 与工作负载 | 预算对应哪些健康副本 |
| 备份与恢复 | 恢复还需验证哪些行为 |

## 本课问题

集群升级与节点维护前，按什么顺序检查才不会把维护变成故障？

## 步骤 1：核对版本偏差

升级前必须知道当前各组件版本与支持的偏差范围，否则升级本身会制造不支持状态。

### 操作

```bash
kubectl version
kubectl get nodes -o wide
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
Client Version: v1.34.x
Server Version: v1.34.x
nodes: VERSION v1.34.x（教学推演样例）
```

版本偏差策略：kubelet 不得新于 kube-apiserver，最多旧 3 个 minor（1.25 之前最多旧 2 个）；kube-controller-manager/scheduler 不得新于 apiserver，最多旧 1 个；HA 集群各 apiserver 相差最多 1 个 minor；kubectl 与 apiserver 相差最多 1 个 minor。升级一次跨一个 minor。输出为教学推演样例。

</details>

## 步骤 2：核对证书有效期

证书过期会让控制面或节点突然失联。升级前检查有效期是低成本高价值动作。

### 操作

```bash
# 仅在获准登录控制面节点时执行（只读）：
kubeadm certs check-expiration
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
CERTIFICATE AUTHORITY 各证书剩余有效期（教学推演样例）
kubeadm 默认证书有效期 1 年，CA 10 年
```

kubeadm 生成的客户端证书默认有效期 1 年，CA 默认 10 年（可由 certificateValidityPeriod/caCertificateValidityPeriod 配置）。check-expiration 只读列出剩余时间；renew 续期控制面证书，kubelet 客户端证书经 rotateCertificates 自动轮换（serving 证书需审批 CSR）。续期后要验证组件重新加载与信任链。本步为教学推演，节点侧命令需授权。

</details>

## 步骤 3：核对控制面健康

升级与维护要在健康基线上进行。先确认 API、etcd 与控制器都正常。

### 操作

```bash
kubectl get --raw '/readyz?verbose'
kubectl -n kube-system get pods -o wide
kubectl get --raw '/livez?verbose'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
readyz check passed
kube-system: apiserver/etcd/controller-manager/scheduler Pod Running
（教学推演样例）
```

readyz 汇总 API Server 就绪检查（含 etcd 连通），livez 反映存活；kube-system 组件 Pod 状态提供组件级视图。etcd 健康可另用 endpoint health/status 只读核对（见 etcd-watch 课）。不健康时先修复再升级。输出为教学推演样例。

</details>

## 步骤 4：走节点维护流程（dry-run）

维护的标准动作是 cordon → drain → 维护 → uncordon。用服务端 dry-run 安全演练 drain。

### 先预测

drain 遇到一个 disruptionsAllowed=0 的 PDB 保护的 Pod，先预测默认行为？

1. 强制删除该 Pod 后继续驱逐
2. 跳过该 Pod 并标记维护完成
3. 等待并重试，直到 PDB 允许
4. 把节点标记为 NotReady 状态

### 操作

```bash
kubectl get pdb -A
kubectl drain <node-name> --ignore-daemonsets --dry-run=server
kubectl get node <node-name> -o jsonpath='{.spec.unschedulable}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（教学推演样例：dry-run 列出将被驱逐的 Pod，不真正驱逐；PDB 不允许时报告等待）
```

cordon 标记 unschedulable（NoSchedule），阻止新绑定；drain 经 Eviction API 逐个驱逐，受 PDB 约束，disruptionsAllowed 为 0 时等待；DaemonSet Pod 默认不驱逐（--ignore-daemonsets），本地 emptyDir 数据需 --delete-emptydir-data 才会清除（有数据风险，要确认）。维护完成后 uncordon 恢复调度。本步用 --dry-run=server 模拟，不真正驱逐。输出为教学推演样例。

答案：第 3 项。

drain 默认经 Eviction API 驱逐并尊重 PDB，disruptionsAllowed 为 0 时等待副本恢复健康后重试，不会强删或静默跳过。如何区分其他选项：强制删除需要显式 --force 或 --disable-eviction（改用 delete），绕过 PDB 保护，属高风险动作而非默认；跳过并标记完成不符合 drain 语义，未驱逐的 Pod 仍在节点上；NotReady 是节点健康状态，与维护动作无关。验证方法是读 PDB 状态与 drain 输出。

</details>

## 步骤 5：明确升级与恢复演练的边界

升级与恢复都是集群级变更，顺序与回退点要在动手前确定。

### 操作

```bash
# 只读规划，不执行升级：
kubeadm upgrade plan
kubectl get nodes -o wide
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
（教学推演样例：upgrade plan 列出可用版本与组件升级建议，不改变集群）
```

kubeadm 升级顺序：先升级 kube-apiserver（upgrade apply），再升级 controller-manager/scheduler，然后逐节点升级 kubelet/kube-proxy（upgrade node），一次一个 minor。升级前备份 etcd 快照与关键配置；恢复演练用快照在维护窗口重建，验证 API 健康与工作负载恢复后再宣布完成。升级与恢复都不在本课实验中执行。输出为教学推演样例。

</details>

## 原理深读

### 版本偏差策略与升级次序

版本偏差策略规定组件间的支持范围：kubelet 不得新于 kube-apiserver，最多旧 3 个 minor（kubelet 1.25 之前最多旧 2 个）；kube-controller-manager、kube-scheduler、cloud-controller-manager 不得新于 apiserver，最多旧 1 个；

HA 集群最新与最旧 apiserver 相差最多 1 个 minor；kubectl 与 apiserver 相差最多 1 个 minor（新旧均可）。这决定了升级次序：先升 kube-apiserver，再升 controller-manager/scheduler，最后逐节点升 kubelet/kube-proxy，保证过程中任何组件都不新于 apiserver。

kubeadm upgrade plan 只读规划，upgrade apply 升级首个控制面节点，upgrade node 升级其余控制面与 worker 节点；一次跨一个 minor，不跳版本。

升级期间短暂偏差是预期的，长期超出偏差才是不支持状态。反例：先升 kubelet 再升 apiserver（kubelet 新于 apiserver 不支持）；跨多个 minor 升级；HA 集群 apiserver 版本差超过 1；升级前不备份 etcd。具体部署工具可能有额外限制，以工具文档为准。

### 证书、维护流程与恢复演练的检查顺序

证书：kubeadm 客户端证书默认 1 年、CA 默认 10 年，check-expiration 只读核对，renew 续期控制面证书，kubelet 客户端证书经 rotateCertificates 自动轮换、serving 证书 CSR 需审批；续期后验证组件加载与信任链，避免续期了但组件仍用旧证书。

维护流程：cordon（NoSchedule 阻止新绑定）→ drain（Eviction API 驱逐，尊重 PDB，DaemonSet 默认保留，emptyDir 数据清除需显式标志且有数据风险）→ 维护 → uncordon。drain 卡住先读 PDB 的 disruptionsAllowed 与 Pod 就绪数，而不是 --force 强推。

恢复演练：etcd 快照加 WAL 是时间点恢复的基础，restore 需停成员、重建数据目录、校验集群健康，属维护窗口内的集群级变更；演练要验证 API 健康、组件版本与工作负载端到端恢复，而不是只看成员列表。

检查顺序建议：版本偏差 → 证书有效期 → 控制面健康 → PDB 与 workload 分布 → 备份 → 变更 → 验证。反例：不查 PDB 就 drain；续期不验证；无快照就升级；把恢复演练当日常排障手段。

## 迁移练习

计划把集群从 1.34 升级到 1.35，下列哪个顺序符合版本偏差策略？

1. 先升 apiserver，再升控制器，最后升 kubelet
2. 先升所有节点的 kubelet，再升控制面组件
3. 先把 etcd 升到最新主版本，再升 Kubernetes 组件
4. 先把 kubectl 升到 1.36，再升其余组件

<details>
<summary>展开迁移题答案</summary>

答案：第 1 项。

升级中其他组件不得新于 apiserver，因此先升 apiserver，再升控制器与调度器，最后逐节点升 kubelet/kube-proxy，全程保持支持偏差。其他选项何时再考虑：先升 kubelet 会让 kubelet 新于 apiserver，违反策略，任何情况都不采用；etcd 主版本升级是独立变更，与 Kubernetes minor 升级无绑定关系，需单独评估；kubectl 1.36 相对 apiserver 1.34 差 2 个 minor，超出 ±1 支持范围，升级期间应使用与 apiserver 相差 1 以内的 kubectl。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

禁止新调度就代表可以驱逐已有 Pod 吗？

只比较新普通 Pod 的节点候选资格与一次健康 Pod 的驱逐。无直接绑定、特殊容忍或其他阻塞，PDB 状态新鲜且无并发驱逐。

| 组别 | 节点调度开关 | PDB 允许中断数 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 允许新调度 | 1 | 可作调度候选，允许一次驱逐 | 节点未禁调度，PDB 还有一次中断额度。新副本仍可能进入该节点，尚未建立维护隔离。 | 分别读取节点 unschedulable 与 PDB 的 disruptionsAllowed，核对被保护 Pod 的选择器。 |
| B | 允许新调度 | 0 | 可作调度候选，驱逐受阻 | 节点仍可承接新调度，但健康 Pod 的驱逐受零额度约束。调度资格与中断预算互不替代。 | 对照节点调度字段，以及 PDB 的 currentHealthy、desiredHealthy 与允许中断数。 |
| C | 禁止新调度 | 1 | 不作调度候选，允许一次驱逐 | 禁调度只排除新的普通调度，不直接删除已有 Pod。预算允许时一次驱逐可继续。 | 核对节点禁调度字段、已有 Pod 的绑定和 PDB 额度，区分候选排除与实际驱逐事件。 |
| D | 禁止新调度 | 0 | 不作调度候选，驱逐受阻 | 节点已经禁调度，但零预算仍会挡住健康 Pod 的驱逐。不能以禁调度成功推断 drain 已完成。 | 分别检查节点禁调度状态和 PDB 健康数缺口，再对照仍在节点上的受保护 Pod。 |

</details>

## 独立复现与预检

可丢弃测试集群与 kubectl 权限；本实验以只读检查与 dry-run 为主，不执行真实升级、续期或驱逐。节点侧 kubeadm 命令为可选且需授权。停止条件：无可用集群、权限不足或 readyz 失败时记录并停止。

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

预期与验证：读到客户端/服务端/节点版本并对照偏差策略；readyz 通过；PDB 清单可读；drain dry-run 列出将驱逐的 Pod 而不真正驱逐，节点 unschedulable 字段未被修改。可选节点侧 kubeadm certs check-expiration 与 upgrade plan 只读输出。

## 清理

本实验不创建对象、不修改节点状态（drain 为 dry-run），无需清理；确认节点 spec.unschedulable 仍为原值。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课命令输出（版本、证书、readyz、drain 模拟）为教学推演样例，未在真实集群执行；版本偏差范围、kubeadm 证书默认有效期与续期机制、升级次序、cordon/drain/uncordon 语义与 PDB 交互均依据所引官方文档。配套现场实验未覆盖升级与维护，真实升级、续期与恢复须按各自授权与维护窗口执行，本课不提供其执行命令。

- [Kubernetes 文档：版本偏差策略](<https://kubernetes.io/releases/version-skew-policy/>)
- [Kubernetes 文档：kubeadm 证书管理](<https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/>)
- [Kubernetes 文档：kubeadm 升级](<https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-upgrade/>)
- [Kubernetes 文档：中断与 PDB](<https://kubernetes.io/docs/concepts/workloads/pods/disruptions/>)
- [etcd v3.5 文档：灾难恢复](<https://etcd.io/docs/v3.5/op-guide/recovery/>)

## 关联课程与演练

- [etcd-watch](etcd-watch.md)
- [node-pressure](node-pressure.md)
- [hpa-pdb](hpa-pdb.md)
- [management-plane](management-plane.md)
- [api-admission](api-admission.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
