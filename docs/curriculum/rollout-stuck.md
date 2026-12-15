<a id="发布卡在第一个新副本"></a>

# 发布等了 18 分钟，线上还是旧版本

## 现场问题

15:02 发布流水线把 shop 命名空间的 web 从 1.7.4 更新到 1.8.0。流水线一直等在 rollout status，15:12 报 progress deadline exceeded。线上 4 个副本都在服务，响应正常，返回的版本仍是 1.7.4。web 期望 4 个副本，滚动参数为 maxSurge 25%、maxUnavailable 0，配置来自 ConfigMap web-config，以卷的方式挂载到容器的 /etc/web。

影响：16:00 要上线的冬季促销页依赖 1.8.0，现在访问返回 404。同一条流水线上的其他发布都在排队。

<details>
<summary>看案情提要</summary>

15:02 起 web 发布到 1.8.0，十分钟后报进度超时，线上 4 个副本仍在跑 1.7.4。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/rollout-stuck) · 约 15 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看发布进度

```bash
kubectl rollout status deployment/web -n shop --timeout=10s
```

<details>
<summary>看检查线索</summary>

读进度行与最后的状态，区分命令的等待时限和 Deployment 自己的进度期限。发布完成描述的是部署状态，业务响应与实际版本还需单独检查。进度超时也不表示已经自动回滚。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

用 NAME 和 AGE 辨认各 ReplicaSet，再比较 DESIRED、CURRENT、READY，区分期望、已建与就绪的副本数。按当前期望副本数换算滚动参数，maxSurge 向上取整，maxUnavailable 向下取整。表中没有镜像版本，若要确定哪组属于目标发布，还需核对模板。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

把每行的条件类型、布尔值和 reason 连起来读：Available 描述可用副本条件，Progressing 描述发布进展。可用副本满足条件不代表本次业务请求成功，进展条件也不能代替新旧 ReplicaSet 的副本检查。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

沿 Age、Reason 和 Message 区分调度、拉取、创建、启动与探针检查，并留意重复次数。若有 Unhealthy，读清探针类型及失败文本。这个事件片段不能完整证明重启历史，确认是否反复退出还需容器状态和终止记录。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

沿 level、msg 及出现的 err、path、reason 等字段，分清应用记录了什么动作和错误。涉及文件时，另查配置键与实际挂载路径是否对应。--tail=3 只有末尾三行，不能代替完整启动日志。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

输出是 web-config 里所有键的名字。按本案的挂载方式，每个键会在 /etc/web 下成为一个同名文件。拿这张列表和应用要读的文件对照。

</details>

<details>
<summary>看当时的原始输出</summary>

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
<summary>看检查线索</summary>

第一条请求返回促销页状态码，第二条请求读取首页的 x-version 响应头，两次观察要分开记录。它们可能落到不同副本，一组结果不能说明所有副本版本一致，也不能把首页版本直接归给前一次促销请求。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
404
x-version: 1.7.4
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. 集群资源不足，新副本无法调度
2. 新镜像启动后反复崩溃
3. 新版本缺少配置键，就绪检查不通过
4. maxUnavailable 为 0 让新旧副本互相等待

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 补齐配置键后继续滚动

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
kubectl -n shop apply -f web-config.yaml   # 补上 1.8.0 发布说明要求的 features.yaml 键
kubectl -n shop delete pod web-7f9b6c4d8-qx5lt         # 新副本由 ReplicaSet 重建，挂载完整的配置
kubectl -n shop rollout status deployment/web
```

</details>

2. 重新触发一次滚动

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
kubectl -n shop rollout restart deployment/web
```

</details>

3. 放开 maxUnavailable 到 100%

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
kubectl -n shop patch deployment web -p '{"spec":{"strategy":{"rollingUpdate":{"maxUnavailable":"100%"}}}}'
```

</details>

4. 去掉新版本的就绪检查

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
kubectl -n shop patch deployment web --type=json -p '[{"op":"remove","path":"/spec/template/spec/containers/0/readinessProbe"}]'
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- 集群资源不足，新副本无法调度（不成立）：新副本已经调度到 node-c 并启动，事件里没有 FailedScheduling。新副本停在 Pending、调度事件提示资源不足时，才查集群容量。
- 新镜像启动后反复崩溃（不成立）：当前事件显示容器启动和持续的 readiness 失败，应用日志直接指向配置加载，现有证据不支持把反复崩溃作为本案原因。事件只截取了一段，没有 Back-off 或 Killing 不能证明从未退出。要确认或排除重启，需对照同一 Pod UID 下的 restartCount、lastState.terminated 和运行时启动终止记录，再读上一实例日志。
- 新版本缺少配置键，就绪检查不通过（成立）：新副本的日志反复报找不到 /etc/web/features.yaml，ConfigMap 里也没有这个键，应用在配置加载成功前让就绪检查返回 503。maxUnavailable 为 0，新副本不就绪，旧副本就一个也不缩，发布停在第一步。
- maxUnavailable 为 0 让新旧副本互相等待（不成立）：maxSurge 换算后是 1，新副本已经建出来了，只要它就绪，控制器就会缩掉一个旧副本接着推进。真正挡住发布的是新副本不就绪。新 ReplicaSet 一个副本都没建出来，比如资源配额挡住了多出的副本时，才是这两个参数互相卡住。

### 处置说明

- 补齐配置键后继续滚动（有效）：补齐缺的配置后，新副本能通过就绪检查，控制器按原策略逐个替换旧副本，全程不减少可用副本。改完复查发布状态、新旧 ReplicaSet 的副本数、促销页和线上版本。配置一时定不下来时，用 kubectl rollout undo 回到 1.7.4 同样安全，等配置备好再重新发布。
- 重新触发一次滚动（不采用）：只会再生成一个模板相同、照样缺配置的 ReplicaSet，新副本还是不就绪。模板本身正确，只是需要让 Pod 重新读取已经更新的外部配置或证书时，才用它。
- 放开 maxUnavailable 到 100%（不采用）：控制器会马上缩掉所有旧副本，新副本又都不就绪，Service 一个端点都不剩，线上从正常变成不可用。能接受短暂停服、需要尽快完成替换，并且新版本已经确认能就绪时，才这样放开。
- 去掉新版本的就绪检查（不采用）：新副本会立刻被当成就绪并接收流量，但它没加载功能配置，错误会直接暴露给用户，发布也会把有缺陷的版本推完。去掉就绪检查，只适合检查本身写错、应用其实已经能服务的情况。

### 证据解释

**查看发布进度**：读进度行与最后的状态，区分命令的等待时限和 Deployment 自己的进度期限。发布完成描述的是部署状态，业务响应与实际版本还需单独检查。进度超时也不表示已经自动回滚。

**对比新旧 ReplicaSet**：用 NAME 和 AGE 辨认各 ReplicaSet，再比较 DESIRED、CURRENT、READY，区分期望、已建与就绪的副本数。按当前期望副本数换算滚动参数，maxSurge 向上取整，maxUnavailable 向下取整。表中没有镜像版本，若要确定哪组属于目标发布，还需核对模板。

**查看 Deployment 的状态条件**：把每行的条件类型、布尔值和 reason 连起来读：Available 描述可用副本条件，Progressing 描述发布进展。可用副本满足条件不代表本次业务请求成功，进展条件也不能代替新旧 ReplicaSet 的副本检查。

**查看新副本的事件**：沿 Age、Reason 和 Message 区分调度、拉取、创建、启动与探针检查，并留意重复次数。若有 Unhealthy，读清探针类型及失败文本。这个事件片段不能完整证明重启历史，确认是否反复退出还需容器状态和终止记录。

**查看新副本的日志**：沿 level、msg 及出现的 err、path、reason 等字段，分清应用记录了什么动作和错误。涉及文件时，另查配置键与实际挂载路径是否对应。--tail=3 只有末尾三行，不能代替完整启动日志。

**查看 ConfigMap 中有哪些键**：输出是 web-config 里所有键的名字。按本案的挂载方式，每个键会在 /etc/web 下成为一个同名文件。拿这张列表和应用要读的文件对照。

**检查促销页与线上版本**：第一条请求返回促销页状态码，第二条请求读取首页的 x-version 响应头，两次观察要分开记录。它们可能落到不同副本，一组结果不能说明所有副本版本一致，也不能把首页版本直接归给前一次促销请求。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：web 1.8.0 新增了对 /etc/web/features.yaml 的依赖，同批发布的 ConfigMap 变更却没有合入（演练设定），web-config 缺少 features.yaml 这个键。新副本找不到配置，就绪检查一直返回 503。滚动参数 maxUnavailable 为 0，新副本不就绪时控制器不缩旧副本，发布停在第一步，600 秒后报 ProgressDeadlineExceeded。

**机制**：Deployment 控制器按 maxSurge 和 maxUnavailable 算出每一步能多建、能缩减几个副本，新副本就绪后才继续替换。就绪检查失败不会重启容器，只是让 Pod 进不了 Service 的端点。progressDeadlineSeconds 到期后，控制器把 Progressing 条件置为 False，但不会自动回滚。

回头看证据。发布只更新了 1 个新副本，之后再无进展，超过默认 600 秒的进度期限。4 个副本下 maxSurge 25% 向上取整为 1，maxUnavailable 0 就是一个都不能少：先多建 1 个新副本，等它就绪再缩 1 个旧副本。新 ReplicaSet 有 1 个副本但 READY 为 0，旧 ReplicaSet 4 个全部就绪，一个也没缩。Available=True 说明仍满足可用副本条件，Progressing=False 说明发布进度异常，业务功能要另看请求结果。新副本已有调度与启动记录，就绪检查在 18 分钟里记录了 214 次失败，返回 503。这个事件片段没有给出完整退出历史，不能由此断定没有重启。日志显示 1.8.0 要读 /etc/web/features.yaml，文件不存在，应用日志给出的重试间隔为 5 秒，配置加载前报告未就绪。这描述了应用重试，是否另有进程退出，需要以同一 Pod UID、容器实例的 restartCount、lastState.terminated 和运行时记录确认或排除。web-config 里只有 app.yaml 和 log.yaml 两个键，缺的正是 1.8.0 发布说明新增的 features.yaml。促销页 404，线上版本仍是 1.7.4。

修复后的复验分两层。状态层：web-config 补上了 features.yaml，新副本日志显示配置加载成功并报告就绪，重建的新副本事件片段展示了启动记录，就绪情况还要与副本状态一起看。新 ReplicaSet 4 个全部就绪，旧的缩到 0，发布显示完成。业务层：促销页返回 200，线上版本为 1.8.0。

**预防**：应用配置和镜像版本放在同一次发布里提交、评审。发布前校验 ConfigMap 是否包含新版本要求的键。流水线遇到 ProgressDeadlineExceeded 时告警，并附上新副本的就绪失败原因。

**边界与反例**：新副本 Pending 时，先查调度。新副本 CrashLoopBackOff 时，先查进程为什么退出。新副本已就绪而发布仍不推进时，检查 Deployment 是否处于暂停状态（spec.paused）。ConfigMap 通过 subPath 挂载时，更新不会传到已经运行的容器，必须重建 Pod。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 发布流水线 | 等的是进度还是业务恢复 |
| Deployment 控制器 | 可用预算如何限制下一步 |
| 新 ReplicaSet | 新旧对象的副本数分开数 |
| 就绪检查 | 失败影响就绪还是重启 |
| ConfigMap web-config | 键有没有变成容器里的文件 |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：对比新旧 ReplicaSet、查看新副本的事件、查看新副本的日志。处置生效后重新检查：查看发布进度、对比新旧 ReplicaSet、检查促销页与线上版本。

### 查看发布进度

```bash
kubectl rollout status deployment/web -n shop --timeout=10s
```

<details>
<summary>看修复后输出与读法</summary>

```text
deployment "web" successfully rolled out
```

读进度行与最后的状态，区分命令的等待时限和 Deployment 自己的进度期限。发布完成描述的是部署状态，业务响应与实际版本还需单独检查。进度超时也不表示已经自动回滚。

</details>

### 对比新旧 ReplicaSet

```bash
kubectl get rs -n shop -l app=web
```

<details>
<summary>看修复后输出与读法</summary>

```text
NAME             DESIRED   CURRENT   READY   AGE
web-6d5f8c7b9    0         0         0       12d
web-7f9b6c4d8    4         4         4       24m
```

用 NAME 和 AGE 辨认各 ReplicaSet，再比较 DESIRED、CURRENT、READY，区分期望、已建与就绪的副本数。按当前期望副本数换算滚动参数，maxSurge 向上取整，maxUnavailable 向下取整。表中没有镜像版本，若要确定哪组属于目标发布，还需核对模板。

</details>

### 检查促销页与线上版本

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://shop.atlas.example/promo/winter; curl -sI https://shop.atlas.example/ | grep -i '^x-version'
```

<details>
<summary>看修复后输出与读法</summary>

```text
200
x-version: 1.8.0
```

第一条请求返回促销页状态码，第二条请求读取首页的 x-version 响应头，两次观察要分开记录。它们可能落到不同副本，一组结果不能说明所有副本版本一致，也不能把首页版本直接归给前一次促销请求。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

### 查看 Deployment 的状态条件

```bash
kubectl get deployment web -n shop -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.reason}{"\n"}{end}'
```

<details>
<summary>看修复后输出与读法</summary>

```text
Available=True MinimumReplicasAvailable
Progressing=True NewReplicaSetAvailable
```

把每行的条件类型、布尔值和 reason 连起来读：Available 描述可用副本条件，Progressing 描述发布进展。可用副本满足条件不代表本次业务请求成功，进展条件也不能代替新旧 ReplicaSet 的副本检查。

</details>

### 查看新副本的事件

故障时查询：

```bash
kubectl describe pod web-7f9b6c4d8-qx5lt -n shop | sed -n '/^Events:/,$p'
```

处置后查询：

```bash
kubectl describe pod web-7f9b6c4d8-m8r2c -n shop | sed -n '/^Events:/,$p'
```

<details>
<summary>看修复后输出与读法</summary>

```text
Events:
  Type    Reason     Age   From               Message
  ----    ------     ----  ----               -------
  Normal  Scheduled  6m    default-scheduler  Successfully assigned shop/web-7f9b6c4d8-m8r2c to node-c
  Normal  Pulled     6m    kubelet            Container image "registry.example/atlas/web:1.8.0" already present on machine
  Normal  Created    6m    kubelet            Created container: web
  Normal  Started    6m    kubelet            Started container: web
```

沿 Age、Reason 和 Message 区分调度、拉取、创建、启动与探针检查，并留意重复次数。若有 Unhealthy，读清探针类型及失败文本。这个事件片段不能完整证明重启历史，确认是否反复退出还需容器状态和终止记录。

</details>

### 查看新副本的日志

故障时查询：

```bash
kubectl logs -n shop web-7f9b6c4d8-qx5lt --tail=3
```

处置后查询：

```bash
kubectl logs -n shop web-7f9b6c4d8-m8r2c --tail=3
```

<details>
<summary>看修复后输出与读法</summary>

```text
level=info msg="config loaded" path=/etc/web/app.yaml
level=info msg="feature flags loaded" path=/etc/web/features.yaml count=12
level=info msg="ready" version=1.8.0
```

沿 level、msg 及出现的 err、path、reason 等字段，分清应用记录了什么动作和错误。涉及文件时，另查配置键与实际挂载路径是否对应。--tail=3 只有末尾三行，不能代替完整启动日志。

</details>

### 查看 ConfigMap 中有哪些键

```bash
kubectl get configmap web-config -n shop -o json | jq '.data | keys'
```

<details>
<summary>看修复后输出与读法</summary>

```text
[
  "app.yaml",
  "features.yaml",
  "log.yaml"
]
```

输出是 web-config 里所有键的名字。按本案的挂载方式，每个键会在 /etc/web 下成为一个同名文件。拿这张列表和应用要读的文件对照。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

发布不动了，业务就一定不可用吗？

期望 4 个副本，maxSurge 为 1，maxUnavailable 为 0。发布没有暂停，也没有别的启动故障。新版本读到所需配置才就绪，旧副本的就绪情况独立变化。

| 组别 | 新副本所需配置 | 旧副本就绪状况 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 可读取 | 4 个均就绪 | 新副本就绪，替换能推进 | 新副本过了就绪这一关，控制器就能按可用预算缩减旧副本。业务可用和目标版本全部上线，仍是两个要分别验收的点。 | 比较新旧 ReplicaSet 的就绪数、发布条件和响应里的版本号。 |
| B | 可读取 | 均未就绪 | 新副本就绪，可用数回升 | 旧副本不可用时，新版本仍能一点点补回容量。一个新副本就绪，不代表期望的 4 个可用副本已经全部回来。 | 看可用副本数随时间的变化，错误率和版本分布单独观察。 |
| C | 缺失 | 4 个均就绪 | 发布停住，旧副本照常服务 | 新副本不就绪，挡住了正常替换，旧副本还能撑住服务。进度超时只报告状态，不会自动回滚。 | 一起核对发布进度、旧副本就绪数、新副本日志和线上版本。 |
| D | 缺失 | 均未就绪 | 发布停住，业务没有就绪后端 | 新旧副本都不就绪时，影响面就大了。新版本缺配置解释不了旧副本为什么失去就绪，两个问题要分别取证。 | 分别核对新旧副本的就绪原因、服务端点和业务请求，别拿一个发布状态顶替。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要 kind 或任意一次性测试集群，能拉取 busybox:1.36.1。动手前用 kubectl config current-context 确认当前指向本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。需要身份核对、资源限额和回执恢复时，改用课程仓库里的 labs/kubernetes/rollout-lab.py。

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

预期与验证：第二次修改后，新副本不再创建 /tmp/ready，就绪检查失败。新 ReplicaSet 停在 1 个未就绪副本，旧 ReplicaSet 保持 2 个就绪副本。60 秒后出现 Progressing=False ProgressDeadlineExceeded，Available 仍为 True。rollout undo 之后发布完成。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端执行：test "$(kubectl get namespace "$NS" -o jsonpath='{.metadata.labels.atlas\\.example/lab-run}')" = "$RUN" &amp;&amp; kubectl delete namespace "$NS" --wait=true；随后 kubectl get namespace "$NS" 应返回 NotFound。清理只在运行编号标签与 $RUN 一致时删除；标签不一致、变量丢失，或第一步创建命名空间就失败时，不执行删除，直接结束。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

- [请求成功了，最新发布完成了吗](observation-k8s-rollout-stall.md)：这是一次 Deployment 探针引用的现场对照。output 保留实际 JSON 的 generation、observedGeneration、条件、数量、就绪、重启、owner 相等校验、EndpointSlice 目标相等校验、请求退出码与正文，省略随机名称、UID、节点和地址。original/candidate 按同一 Deployment 下真实 ownerReferences 的相等关系映射，命令只是完整脚本阶段的阅读缩写。请求未独立采集 HTTP 状态码。恢复原模板时复用了原 ReplicaSet，未验证新镜像发布、跨节点、第三方控制器或生产业务。首个准备 Namespace 在 Deployment server dry-run 被拒绝后已回收，未创建工作负载，正式对照只有一次。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的应用、版本、日志与命令输出为教学推演，不是实测样本。同批 ConfigMap 变更没有合入，是演练设定。滚动参数的取整规则与 progress deadline 的语义以 Kubernetes Deployment 文档为准。

已实测的同类对照是课程仓库 labs/kubernetes/rollout-lab.py（观察项 k8s-rollout-stall，v1.34.10 单节点）。它改的是就绪探针引用的文件路径，不是 ConfigMap 的键，结论只覆盖发布停滞与恢复的状态差别。本页实验命令没有实测，预期结果按官方文档与机制推演。

本案新副本事件与日志的故障时样本取自 web-7f9b6c4d8-qx5lt，修后样本统一取自补建的 web-7f9b6c4d8-m8r2c。修后 Scheduled 消息给出补建 Pod 的名称，日志归属沿用这项教学采样约定。

内容修订：1。

- [Kubernetes 文档：Deployments（Rolling Update Deployment）](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-update-deployment>)
- [Kubernetes 文档：Deployments（Failed Deployment）](<https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#failed-deployment>)
- [Kubernetes 文档：Configure Liveness, Readiness and Startup Probes](<https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [发布进度和业务响应，分别看](rollout.md)
- [一个 ready 文件，三处状态](probes.md)
- [ReplicaSet 怎样处理副本变化](controllers.md)
- [发布 3.8.0 后，订单服务一直在重启](probe-loop.md)

</details>

上一篇：[DiskPressure 在三台渲染节点之间来回跳](disk-pressure.md) · 下一篇：[redis 好好的，加购物车却一直报 500](policy-deny.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
