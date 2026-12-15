# 发布卡在第一个新副本

web 1.8.0 发布 18 分钟仍未完成，流水线停在 rollout status。线上请求一切正常，但新功能没有上线。要找出发布停住的位置和原因。

值班演练 · 第 14 项 · 预计 15 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/case/rollout-stuck) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 发布流水线 | 等待的是进度还是业务恢复 |
| Deployment 控制器 | 可用预算怎样限制下一步 |
| 新 ReplicaSet | 区分新旧对象的副本数 |
| 就绪检查 | 失败会影响就绪还是重启 |
| ConfigMap web-config | 键是否映射到容器可见文件 |

## 现场问题

15:02 发布流水线把 shop 命名空间的 web 从 1.7.4 更新到 1.8.0。流水线一直等待 rollout status，15:12 报 progress deadline exceeded。线上 4 个副本都在服务，响应正常，返回的版本仍是 1.7.4。

影响：16:00 上线的冬季促销页依赖 1.8.0，目前访问返回 404；同一条流水线上的其他发布排队等待。

## 自由取证

在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。

### 查看发布进度

```bash
kubectl rollout status deployment/web -n shop --timeout=10s
```

<details>
<summary>展开故障时观察</summary>

```text
Waiting for deployment "web" rollout to finish: 1 out of 4 new replicas have been updated...
error: deployment "web" exceeded its progress deadline
```

</details>

### 对比新旧 ReplicaSet

```bash
kubectl get rs -n shop -l app=web
```

<details>
<summary>展开故障时观察</summary>

```text
NAME             DESIRED   CURRENT   READY   AGE
web-6d5f8c7b9    4         4         4       12d
web-7f9b6c4d8    1         1         0       18m
```

</details>

### 查看 Deployment 的状态条件

```bash
kubectl get deployment web -n shop -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.reason}{"\n"}{end}'
```

<details>
<summary>展开故障时观察</summary>

```text
Available=True MinimumReplicasAvailable
Progressing=False ProgressDeadlineExceeded
```

</details>

### 查看新副本的事件

```bash
kubectl describe pod web-7f9b6c4d8-qx5lt -n shop | sed -n '/^Events:/,$p'
```

<details>
<summary>展开故障时观察</summary>

```text
Events:
  Type     Reason     Age                  From               Message
  ----     ------     ----                 ----               -------
  Normal   Scheduled  18m                  default-scheduler  Successfully assigned shop/web-7f9b6c4d8-qx5lt to node-c
  Normal   Pulled     18m                  kubelet            Container image "registry.example/atlas/web:1.8.0" already present on machine
  Normal   Created    18m                  kubelet            Created container: web
  Normal   Started    18m                  kubelet            Started container: web
  Warning  Unhealthy  3s (x214 over 18m)   kubelet            Readiness probe failed: HTTP probe failed with statuscode: 503
```

</details>

### 查看新副本的日志

```bash
kubectl logs -n shop web-7f9b6c4d8-qx5lt --tail=3
```

<details>
<summary>展开故障时观察</summary>

```text
level=error msg="load feature flags" path=/etc/web/features.yaml err="open /etc/web/features.yaml: no such file or directory"
level=warn msg="not ready" reason="feature flags not loaded" retry_in=5s
level=error msg="load feature flags" path=/etc/web/features.yaml err="open /etc/web/features.yaml: no such file or directory"
```

</details>

### 查看 ConfigMap 中有哪些键

```bash
kubectl get configmap web-config -n shop -o json | jq '.data | keys'
```

<details>
<summary>展开故障时观察</summary>

```text
[
  "app.yaml",
  "log.yaml"
]
```

</details>

### 检查促销页与线上版本

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://shop.atlas.example/promo/winter; curl -sI https://shop.atlas.example/ | grep -i '^x-version'
```

<details>
<summary>展开故障时观察</summary>

```text
404
x-version: 1.7.4
```

</details>

## 提出判断与处置

### 判断候选

1. 集群资源不足，新副本无法调度
2. 新镜像启动后反复崩溃
3. 新版本缺少配置键，就绪检查不通过
4. maxUnavailable 为 0 让新旧副本互相等待

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 补齐配置键后继续滚动

```bash
kubectl -n shop apply -f web-config.yaml   # 补上 1.8.0 发布说明要求的 features.yaml 键
kubectl -n shop delete pod web-7f9b6c4d8-qx5lt         # 新副本由 ReplicaSet 重建，挂载完整的配置
kubectl -n shop rollout status deployment/web
```

2. 重新触发一次滚动

```bash
kubectl -n shop rollout restart deployment/web
```

3. 放开 maxUnavailable 到 100%

```bash
kubectl -n shop patch deployment web -p '{"spec":{"strategy":{"rollingUpdate":{"maxUnavailable":"100%"}}}}'
```

4. 去掉新版本的就绪检查

```bash
kubectl -n shop patch deployment web --type=json -p '[{"op":"remove","path":"/spec/template/spec/containers/0/readinessProbe"}]'
```

<details>
<summary>展开判断、处置与证据解释</summary>

### 判断说明

- 集群资源不足，新副本无法调度（不成立）：推翻依据：新副本已调度到 node-c 并处于 Running，事件中没有 FailedScheduling。何时再考虑：新副本停在 Pending，调度事件提示资源不足。
- 新镜像启动后反复崩溃（不成立）：推翻依据：新副本 RESTARTS 为 0，容器一直在运行，只有就绪检查失败。何时再考虑：新副本进入 CrashLoopBackOff，或事件中出现 Back-off restarting failed container。
- 新版本缺少配置键，就绪检查不通过（成立）：新副本日志反复报告找不到 /etc/web/features.yaml，ConfigMap 中没有这个键；应用在配置加载前让就绪检查返回 503。maxUnavailable 为 0 时，新副本不就绪，旧副本就不会被缩减，发布停在第一步。
- maxUnavailable 为 0 让新旧副本互相等待（不成立）：推翻依据：maxSurge 为 1，新副本已经创建；如果它就绪，控制器就会缩掉一个旧副本继续推进。唯一的阻塞是新副本不就绪。何时再考虑：新 ReplicaSet 一个副本都没有创建，例如资源配额阻止了多出的副本。

### 处置说明

- 补齐配置键后继续滚动（有效）：补齐缺失的配置后，新副本能通过就绪检查，控制器按原策略逐个替换旧副本，全程不减少可用副本。改完复查发布状态、新旧 ReplicaSet 的副本数、促销页与线上版本。如果配置短时间内无法确定，用 kubectl rollout undo 回到 1.7.4 同样安全，等配置准备好再重新发布。
- 重新触发一次滚动（不采用）：只会再生成一个模板相同、仍缺少配置的 ReplicaSet，新副本依然不就绪。何时适用：模板正确，只是需要让 Pod 重新读取已更新的外部配置或证书。
- 放开 maxUnavailable 到 100%（不采用）：控制器会立即缩掉所有旧副本，而新副本都不就绪，Service 失去全部端点，线上从正常变为不可用。何时适用：可以接受短暂停服、需要尽快完成替换的场景，并且新版本已确认能就绪。
- 去掉新版本的就绪检查（不采用）：新副本会立刻被视为就绪并接收流量，但它没有加载功能配置，会把错误直接暴露给用户，发布也会把有缺陷的版本推完。何时适用：就绪检查本身写错，而应用确实已经可以服务。

### 证据解释

**查看发布进度**：只有 1 个新副本被创建，之后没有进展，超过了默认 600 秒的进度期限。progress deadline 只是一个状态标记，控制器并没有放弃或回滚。修复后发布完成，这是状态复验。

**对比新旧 ReplicaSet**：策略是 maxSurge 25%（向上取整为 1）、maxUnavailable 0：先多起 1 个新副本，等它就绪后才缩掉 1 个旧副本。新 ReplicaSet 有 1 个副本但 READY 为 0，于是旧副本一个也不会缩，发布停在第一步。修复后新 ReplicaSet 4 个就绪，旧的缩到 0。

**查看 Deployment 的状态条件**：Available=True 说明旧副本仍满足可用数量，所以线上不受影响；Progressing=False 说明发布没有进展。两个条件同时看，才能区分「发布卡住」和「服务故障」。

**查看新副本的事件**：新副本已调度、已启动，也没有重启，只是就绪检查一直返回 503。问题在应用自己的就绪判断上，要看它为什么认为自己没准备好。修复后的新副本（另一个 Pod）没有就绪失败。

**查看新副本的日志**：1.8.0 需要读取 /etc/web/features.yaml，文件不存在，应用不断重试，并在加载成功前让就绪检查返回 503。它没有退出，所以不会重启。修复后配置加载成功，应用报告就绪。

**查看 ConfigMap 中有哪些键**：ConfigMap 以卷挂载到 /etc/web，每个键对应一个文件。当前没有 features.yaml 这个键，对应 1.8.0 发布说明中新增的配置项。修复后键已补齐。

**检查促销页与线上版本**：修复前促销页不存在，线上仍是 1.7.4。修复后促销页可访问，版本为 1.8.0，这是业务层复验。

</details>

## 修复后验证

以下为案例回放的复验命令。关键证据：rs、newpod、logs。处置生效后重新检查：status、rs、business。

### 查看发布进度

```bash
kubectl rollout status deployment/web -n shop --timeout=10s
```

<details>
<summary>展开修复后观察</summary>

```text
deployment "web" successfully rolled out
```

</details>

### 对比新旧 ReplicaSet

```bash
kubectl get rs -n shop -l app=web
```

<details>
<summary>展开修复后观察</summary>

```text
NAME             DESIRED   CURRENT   READY   AGE
web-6d5f8c7b9    0         0         0       12d
web-7f9b6c4d8    4         4         4       24m
```

</details>

### 检查促销页与线上版本

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://shop.atlas.example/promo/winter; curl -sI https://shop.atlas.example/ | grep -i '^x-version'
```

<details>
<summary>展开修复后观察</summary>

```text
200
x-version: 1.8.0
```

</details>

<details>
<summary>查看其他检查的修复后观察</summary>

### 查看 Deployment 的状态条件

```text
Available=True MinimumReplicasAvailable
Progressing=True NewReplicaSetAvailable
```

### 查看新副本的事件

```text
Events:
  Type    Reason     Age   From               Message
  ----    ------     ----  ----               -------
  Normal  Scheduled  6m    default-scheduler  Successfully assigned shop/web-7f9b6c4d8-m8r2c to node-c
  Normal  Pulled     6m    kubelet            Container image "registry.example/atlas/web:1.8.0" already present on machine
  Normal  Created    6m    kubelet            Created container: web
  Normal  Started    6m    kubelet            Started container: web
```

### 查看新副本的日志

```text
level=info msg="config loaded" path=/etc/web/app.yaml
level=info msg="feature flags loaded" path=/etc/web/features.yaml count=12
level=info msg="ready" version=1.8.0
```

### 查看 ConfigMap 中有哪些键

```text
[
  "app.yaml",
  "features.yaml",
  "log.yaml"
]
```

</details>

<details>
<summary>展开复盘</summary>

**原因**：web 1.8.0 新增了对 /etc/web/features.yaml 的依赖，但同批发布的 ConfigMap 变更没有合入（演练设定），web-config 缺少 features.yaml 键。新副本找不到配置，就绪检查持续返回 503。滚动策略 maxUnavailable 为 0，新副本不就绪时控制器不会缩减旧副本，发布停在第一步，600 秒后报告 ProgressDeadlineExceeded。

**机制**：Deployment 控制器按 maxSurge 与 maxUnavailable 计算每一步能多建和能缩减的副本数，只有新副本就绪后才继续替换。就绪检查失败不会重启容器，只会让 Pod 不进入 Service 的端点。progressDeadlineSeconds 到期后，控制器把 Progressing 条件置为 False，但不会自动回滚。

**预防**：把应用配置与镜像版本放在同一次发布中提交和评审；在发布前校验 ConfigMap 是否包含新版本要求的键；流水线在 ProgressDeadlineExceeded 时告警并给出新副本的就绪失败原因。

**边界与反例**：若新副本 Pending，先查调度；若新副本 CrashLoopBackOff，先查进程退出原因；若新副本已就绪但发布仍不推进，检查 Deployment 是否处于暂停状态（spec.paused）。ConfigMap 通过 subPath 挂载时，更新不会传播到已运行的容器，必须重建 Pod。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

发布没有进展，业务也一定不可用吗？

期望 4 副本，maxSurge 为 1，maxUnavailable 为 0。发布未暂停，无其他启动故障。新版本只有读到所需配置才就绪，旧副本的就绪状况独立变化。

| 组别 | 新副本所需配置 | 旧副本就绪状况 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 可读取 | 4 个均就绪 | 新副本就绪，替换可推进 | 新副本通过就绪门槛后，控制器可按可用预算缩减旧副本。业务可用和目标版本全部上线仍是两个验收点。 | 比较新旧 ReplicaSet 的就绪数、发布条件与响应中的版本。 |
| B | 可读取 | 均未就绪 | 新副本就绪，可用数回升 | 旧副本不可用时，新版本仍可能逐步补回容量。一个新副本就绪不代表期望的 4 个可用副本已全部恢复。 | 核对可用副本数随时间的变化，并独立观察错误率与版本分布。 |
| C | 缺失 | 4 个均就绪 | 发布停滞，旧副本仍可服务 | 新副本不就绪阻止正常替换，旧副本可以维持服务。进度超时只报告状态，不会自动把发布回滚。 | 同时核对发布进度、旧副本就绪数、新副本日志与线上版本。 |
| D | 缺失 | 均未就绪 | 发布停滞，业务无就绪后端 | 新旧副本都未就绪时，业务影响扩大。新版本的配置缺口并不能解释旧副本失去就绪，两个问题需分别取证。 | 分别核对新旧副本的就绪原因、服务端点与业务请求，不以单一发布状态代替。 |

</details>

## 独立复现与预检

kind 或任意一次性测试集群，能拉取 busybox:1.36.1。开始前用 kubectl config current-context 确认目标是本次新建的一次性集群，不要在共享或生产集群执行。命名空间名带本次运行编号，由 kubectl create 新建；名字已被占用时创建会失败，此时停止实验，不复用已有命名空间。所有命令在同一个终端中依次执行，以保留 RUN 与 NS 变量。需要身份核对、资源限额和回执恢复时，使用课程仓库 labs/kubernetes/rollout-lab.py。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl config current-context && kubectl get nodes -o wide
export RUN=${RUN:-$(date +%Y%m%d%H%M%S)} && export NS=atlas-rollout-$RUN && kubectl create namespace "$NS" && kubectl label namespace "$NS" atlas.example/lab-run="$RUN"
kubectl -n "$NS" create deployment web --image=busybox:1.36.1 --replicas=2 -- sh -c 'touch /tmp/ready; sleep 3600'
kubectl -n "$NS" patch deployment web --type=strategic -p '{"spec":{"progressDeadlineSeconds":60,"strategy":{"rollingUpdate":{"maxSurge":1,"maxUnavailable":0}},"template":{"spec":{"containers":[{"name":"busybox","readinessProbe":{"exec":{"command":["cat","/tmp/ready"]},"periodSeconds":2}}]}}}}' && kubectl -n "$NS" rollout status deployment/web
kubectl -n "$NS" patch deployment web --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/command","value":["sh","-c","sleep 3600"]}]'
sleep 75; kubectl -n "$NS" get rs; kubectl -n "$NS" get deployment web -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.reason}{"\n"}{end}'
kubectl -n "$NS" rollout undo deployment/web && kubectl -n "$NS" rollout status deployment/web
```

预期与验证：第二次修改后的副本不再创建 /tmp/ready，就绪检查失败。新 ReplicaSet 停在 1 个未就绪副本，旧 ReplicaSet 保持 2 个就绪副本；60 秒后 Progressing=False ProgressDeadlineExceeded，Available 仍为 True。rollout undo 后发布完成。

## 清理

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

## 关联实测

- [服务仍回包，滚动发布却停住了](observation-k8s-rollout-stall.md)：现场实测，单次 Deployment 探针引用对照。output 是实际 JSON 字段投影，省略随机名称、UID、节点与地址；original/candidate 由同一 Deployment 下真实 ownerReferences 相等关系映射。命令为完整脚本阶段的阅读缩写。保留 generation、observedGeneration、条件、数量、就绪、重启、owner 相等校验、EndpointSlice 目标相等校验、请求退出码与正文；未采集独立 HTTP 状态码。恢复原模板时复用了原 ReplicaSet。未验证新镜像发布、跨节点、第三方控制器或生产业务。首个准备 Namespace 在 Deployment server dry-run 拒绝后已回收，没有创建工作负载；正式对照仅一次。

## 来源

教学推演：本案的应用、版本、日志与命令输出为教学推演，不是实测样本；「同批 ConfigMap 变更未合入」是演练设定。滚动参数的取整规则与 progress deadline 的语义以 Kubernetes Deployment 文档为准。预期结果按官方文档与机制推演。本页实验命令没有实测。已实测的同类对照是课程仓库 labs/kubernetes/rollout-lab.py（观察项 k8s-rollout-stall，v1.34.10 单节点）：它改变的是就绪探针引用的文件路径，不是 ConfigMap 键，结论只覆盖发布停滞与恢复的状态差别。预期结果按官方文档与机制推演。

- [Kubernetes 文档：Deployments（Rolling Update Deployment）](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-update-deployment>)
- [Kubernetes 文档：Deployments（Failed Deployment）](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#failed-deployment>)
- [Kubernetes 文档：Configure Liveness, Readiness and Startup Probes](<https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/>)

## 关联课程与演练

- [rollout](rollout.md)
- [probes](probes.md)
- [controllers](controllers.md)
- [probe-loop](probe-loop.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
