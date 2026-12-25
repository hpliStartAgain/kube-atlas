<a id="发布卡在第一个新副本"></a>

# 发布等了 18 分钟，线上还是旧版本

## 现场问题

15:02 发布流水线把 shop 命名空间的 web 从 1.7.4 更新到 1.8.0。流水线一直等在 rollout status，15:12 报 progress deadline exceeded。线上 4 个副本都在服务，响应正常，返回的版本还是 1.7.4。web 期望 4 个副本，滚动参数为 maxSurge 25%、maxUnavailable 0，配置来自 ConfigMap web-config，以卷的方式挂载到容器的 /etc/web。

影响：16:00 要上线的冬季促销页依赖 1.8.0，现在访问返回 404。同一条流水线上的其他发布都在排队。

<details>
<summary>看案情提要</summary>

15:02 起 web 发布到 1.8.0，十分钟后报进度超时，线上 4 个副本还在跑 1.7.4。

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

看进度行和最后一行。progress deadline 是 Deployment 自己的进度期限，跟命令的 --timeout 不是一回事；超时了也不会自动回滚。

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

按 NAME 和 AGE 分清新旧两个 ReplicaSet，再比 DESIRED、CURRENT、READY。按 4 个副本换算滚动参数：maxSurge 向上取整，maxUnavailable 向下取整。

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

每行是条件类型、真假和 reason。Available 说的是可用副本够不够，Progressing 说的是发布有没有在推进。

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

按 Age 和 Reason 区分调度、拉取、创建、启动和探针检查，留意 Unhealthy 的重复次数和失败文本。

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

看 msg、err 和 path：应用在读哪个文件、为什么失败、报的是不是未就绪。只取了末尾三行。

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

第一行是促销页的状态码，第二行是首页响应头里的版本。两次请求可能落到不同副本，分开记。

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

- 集群资源不足，新副本无法调度（不成立）：新版本迟迟上不来，可能是没地方放新副本。可新副本已经调度到 node-c 并启动，事件里没有 FailedScheduling。
- 新镜像启动后反复崩溃（不成立）：新镜像一启动就崩，也是卡发布的常见原因。可事件里是容器启动后持续的就绪失败，日志里是应用每 5 秒重试一次配置加载，撑不起反复崩溃这个说法。
- 新版本缺少配置键，就绪检查不通过（成立）：新副本的日志反复报找不到 /etc/web/features.yaml，ConfigMap 里也没有这个键，应用在配置加载成功前让就绪检查返回 503。maxUnavailable 为 0，新副本不就绪，旧副本就一个也不缩，发布停在第一步。
- maxUnavailable 为 0 让新旧副本互相等待（不成立）：maxUnavailable 设成 0，看着像新旧副本会互相等。可 maxSurge 换算后是 1，新副本已经建出来了，只要它就绪，控制器就会缩掉一个旧副本接着推进，挡住发布的是新副本不就绪。

### 处置说明

- 补齐配置键后继续滚动（有效）：补齐缺的配置后，新副本能通过就绪检查，控制器按原策略逐个替换旧副本，全程不少一个可用副本。改完看发布状态、新旧 ReplicaSet 的副本数、促销页和线上版本。配置一时定不下来，用 kubectl rollout undo 回到 1.7.4 同样安全。
- 重新触发一次滚动（不采用）：卡住了就再触发一次滚动，碰碰运气。可这只会再生成一个模板相同、照样缺配置的 ReplicaSet，新副本还是不就绪。
- 放开 maxUnavailable 到 100%（不采用）：既然 maxUnavailable 0 不让缩，放开它，发布就能往下走。可控制器会马上缩掉所有旧副本，新副本又都不就绪，Service 一个端点都不剩，线上从正常变成不可用。
- 去掉新版本的就绪检查（不采用）：就绪检查拦着，去掉它，新副本立刻就算就绪。可它没加载功能配置，错误会直接甩给用户，发布也会把有缺陷的版本一路推完。

### 证据解释

**查看发布进度**：看进度行和最后一行。progress deadline 是 Deployment 自己的进度期限，跟命令的 --timeout 不是一回事；超时了也不会自动回滚。

**对比新旧 ReplicaSet**：按 NAME 和 AGE 分清新旧两个 ReplicaSet，再比 DESIRED、CURRENT、READY。按 4 个副本换算滚动参数：maxSurge 向上取整，maxUnavailable 向下取整。

**查看 Deployment 的状态条件**：每行是条件类型、真假和 reason。Available 说的是可用副本够不够，Progressing 说的是发布有没有在推进。

**查看新副本的事件**：按 Age 和 Reason 区分调度、拉取、创建、启动和探针检查，留意 Unhealthy 的重复次数和失败文本。

**查看新副本的日志**：看 msg、err 和 path：应用在读哪个文件、为什么失败、报的是不是未就绪。只取了末尾三行。

**查看 ConfigMap 中有哪些键**：输出是 web-config 里所有键的名字。按本案的挂载方式，每个键会在 /etc/web 下成为一个同名文件。拿这张列表和应用要读的文件对照。

**检查促销页与线上版本**：第一行是促销页的状态码，第二行是首页响应头里的版本。两次请求可能落到不同副本，分开记。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：web 1.8.0 新增了对 /etc/web/features.yaml 的依赖，同批的 ConfigMap 变更却没合入（演练设定），web-config 里少了 features.yaml 这个键。新副本读不到配置，就绪检查一直回 503。滚动参数 maxUnavailable 为 0，新副本不就绪，控制器就不缩旧副本，发布停在第一步，600 秒后报 ProgressDeadlineExceeded。

**机制**：Deployment 控制器按 maxSurge 和 maxUnavailable 算出每一步能多建几个、能缩几个副本，新副本就绪了才接着往下换。就绪检查失败不会重启容器，只是让 Pod 进不了 Service 的端点。progressDeadlineSeconds 到期，控制器把 Progressing 条件置为 False，但不会自动回滚。

按这次的参数算，4 个副本下 maxSurge 25% 向上取整是 1，maxUnavailable 0 就是一个都不能少：先多建 1 个新副本，等它就绪，再缩 1 个旧副本。15:02 发布开始，新 ReplicaSet web-7f9b6c4d8 建出了 1 个副本。可它启动后要读 /etc/web/features.yaml，文件不存在，日志里每 5 秒重试一次。配置加载前它一直报未就绪，就绪检查 18 分钟里失败了 214 次，回的都是 503。web-config 里只有 app.yaml 和 log.yaml，缺的正是 1.8.0 发布说明新增的 features.yaml。新副本 READY 为 0，旧 ReplicaSet web-6d5f8c7b9 的 4 个副本就一个也不缩，发布卡在第一步，15:12 超过默认 600 秒的进度期限。

所以状态看起来是矛盾的：Available=True，因为 4 个旧副本还在扛，线上照常服务；Progressing=False，因为发布不动了。促销页依赖 1.8.0，访问 /promo/winter 是 404，线上返回的版本还是 1.7.4。好在 maxUnavailable 是 0，卡住的这段时间老页面照常能用。

处置给 web-config 补上 features.yaml，删掉卡住的新副本，让它重建时挂上完整配置。新副本日志显示配置加载成功并报告就绪，控制器接着把滚动走完：新 ReplicaSet 4 个全部就绪，旧的缩到 0，发布显示完成，促销页返回 200，线上版本变成 1.8.0。

**预防**：应用配置和镜像版本放在同一次发布里提交、评审。发布前检查 ConfigMap 里有没有新版本要求的键。流水线遇到 ProgressDeadlineExceeded 时告警，附上新副本的就绪失败原因。

**边界与反例**：新副本已经就绪而发布仍不推进时，看看 Deployment 是不是处于暂停状态（spec.paused）。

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

看进度行和最后一行。progress deadline 是 Deployment 自己的进度期限，跟命令的 --timeout 不是一回事；超时了也不会自动回滚。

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

按 NAME 和 AGE 分清新旧两个 ReplicaSet，再比 DESIRED、CURRENT、READY。按 4 个副本换算滚动参数：maxSurge 向上取整，maxUnavailable 向下取整。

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

第一行是促销页的状态码，第二行是首页响应头里的版本。两次请求可能落到不同副本，分开记。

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

每行是条件类型、真假和 reason。Available 说的是可用副本够不够，Progressing 说的是发布有没有在推进。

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

按 Age 和 Reason 区分调度、拉取、创建、启动和探针检查，留意 Unhealthy 的重复次数和失败文本。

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

看 msg、err 和 path：应用在读哪个文件、为什么失败、报的是不是未就绪。只取了末尾三行。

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

<details>
<summary>补充说明</summary>

这次的事件片段没有完整的退出历史，没看到 Back-off 或 Killing，容器也可能退出过；要确认或排除重启，对照同一 Pod UID 下的 restartCount、lastState.terminated 和运行时的启动终止记录，再读上一个实例的日志。Available 和 Progressing 只描述部署状态，业务功能要另看请求结果。修复后重建的新副本事件片段只展示了启动记录，就绪情况要和副本状态一起看。新副本停在 Pending、调度事件提示资源不足时，才查集群容量。新 ReplicaSet 一个副本都建不出来，比如资源配额挡住了多出来的那个，才是 maxSurge 和 maxUnavailable 互相卡住。rollout restart 适合模板没问题、只需要让 Pod 重新读取已更新的外部配置或证书的情况。能接受短暂停服、新版本也确认能就绪时，才放开 maxUnavailable。去掉就绪检查，只适合检查本身写错、应用其实已经能服务的情况。新副本 CrashLoopBackOff 时，先查进程为什么退出。ConfigMap 通过 subPath 挂载时，更新不会传到已经运行的容器，必须重建 Pod。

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

需要 kind 或任意一次性测试集群，能拉取 busybox:1.36.1。动手前先跑 kubectl config current-context，看清楚指向的是本次新建的一次性集群，共享集群和生产集群都不要碰。命名空间名带本次运行编号，由 kubectl create 新建。名字已被占用时创建会失败，这时停止实验，不复用已有的命名空间。所有命令在同一个终端里按顺序执行，RUN 和 NS 两个变量才不会丢。需要身份校验、资源限额和回执恢复时，改用课程仓库里的 labs/kubernetes/rollout-lab.py。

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

- [请求一直成功，发布却卡住了](rollout.md)
- [删掉一个 ready 文件，哪些状态会跟着变](probes.md)
- [删掉一个 Pod，怎么又冒出来一个？](controllers.md)
- [发布 3.8.0 后，订单服务一直在重启](probe-loop.md)

</details>

上一篇：[DiskPressure 在三台渲染节点之间来回跳](disk-pressure.md) · 下一篇：[redis 好好的，加购物车却一直报 500](policy-deny.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
