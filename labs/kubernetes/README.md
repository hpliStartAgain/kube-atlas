# Kubernetes 单变量排障实验

想分清 Service 选错后端、目标端口不对、Pod 未就绪和 Pod 尚未调度，先从本页的 `lab.py` 开始。它用两个 BusyBox HTTP 后端、一个探测客户端和一个调度对照 Pod，记录 Service selector、targetPort、readiness、调度与节点运行时关联五组观察。若要看服务仍可用时发布为什么停住，另读 [Deployment 滚动发布实验](rollout.md)。

[`observations.json`](observations.json) 保存 2026 年 12 月 15 日的现场观察节选，不必连接原集群即可阅读。需要复现时，使用获准操作的单节点测试集群，并按下文预检和保存回执。

可对照的课程与演练为 `service-selector`、`service-path`、`probes`、`pending-fit`、`scheduler`、`cri-sandbox`、`shim-task`、`cpu-quota`、`pod-journey`、`controllers`、`rollout`、`rollout-stuck`。

## 先读观察

| 实验 | 单一条件 | 应观察的差别 |
| --- | --- | --- |
| selector | `app=web` → `app=api` → `app=web` | 两个 Ready 后端保持运行；EndpointSlice 端点数 2→0→2；Service 请求成功→失败→成功 |
| targetPort | `8080` → `80` → `8080` | 两个端点仍 Ready；Service 请求失败时，Pod IP 的 8080 直连仍返回正确正文 |
| readiness | 就绪标记存在→删除一份→删除两份→恢复 | 可用端点 2→1→0→2；零就绪时，Pod 进程和 HTTP 直连仍正常，无容器重启 |
| 调度 | 无限制→不存在的节点标签值→恢复 | 新 Pod Pending、`PodScheduled=False/Unschedulable`、没有绑定节点；修正后 Running，并成功请求 Service |
| 运行时 | 只读检查自建后端 | Pod UID 关联 CRI sandbox 与业务容器；containerd task PID 对应宿主进程，父进程为 shim；cgroup 字段对应该容器限额 |

每次健康与修复验证都核对返回正文 `atlas-web-a` 或 `atlas-web-b`，不会只看命令退出。实际实验用 BusyBox `wget` 请求 ClusterIP，浏览器课程可能用 `curl` 和教学名称讲同一机制。EndpointSlice 保存控制信息，实际请求由服务数据面转发，不能把它画成请求经过的设备。

## 运行前提

- 目标须为已明确授权的可丢弃单节点测试集群，权限覆盖临时 Namespace 及其中教学对象的创建。脚本拒绝多节点目标。本次已验证 Kubernetes v1.34.10、containerd 1.7.29、Linux 5.14、cgroup v2、BusyBox 1.36.1。
- 本地需有 Python 3 和 `kubectl`，执行时显式指定已有 kubeconfig 路径、context、节点 UID。访问身份由操作者现有安全机制提供，认证材料不写入实验文件。
- 节点须预先缓存经过确认的 BusyBox 镜像，内含 `/bin/sh`、`httpd`、`wget`、`sleep`、`test`、`touch`、`rm`。脚本固定使用 `imagePullPolicy: Never`，不下载镜像。缓存缺失就停止并清理，不能换用业务镜像。
- 集群须允许普通非 root Pod 与 `emptyDir`，同一 Namespace 的 ClusterIP、Pod IP 访问须被服务网络允许。节点应为 Ready，且无 Memory、Disk 或 PID Pressure。

四个 Pod 每个请求 10m CPU、16 MiB 内存，每个限制为 100m CPU、32 MiB 内存、8 MiB 临时存储。每个 `emptyDir` 上限 1 MiB。Pod 使用 UID 65534、只读根文件系统、`RuntimeDefault` seccomp、`drop: ALL`，禁权限提升和令牌自动挂载。Pod 最长存活 1200 秒，到期仍需清理 Namespace。

## 预览

先运行默认预览，只向标准输出打印完整 JSON 清单，不连接集群，也不自行写本地文件。下面的重定向用于保存清单：

```bash
python3 lab.py > manifest-preview.json
```

确定实际参数后，再用同一组参数预览清单。以下占位值须由操作者按授权目标填写：

```bash
CFG=/path/to/authorized-kubeconfig
CTX=authorized-test-context
IMAGE=docker.io/library/busybox:1.36.1
NS="atlas-lab-$(python3 -c 'import uuid; print(uuid.uuid4().hex[:10])')"
OWNER="$(python3 -c 'import uuid; print(uuid.uuid4().hex)')"

kubectl --kubeconfig "$CFG" --context "$CTX" --request-timeout=6s get nodes
NODE_UID="$(kubectl --kubeconfig "$CFG" --context "$CTX" --request-timeout=6s \
  get nodes -o jsonpath='{.items[0].metadata.uid}')"

python3 lab.py --kubeconfig "$CFG" --context "$CTX" --image "$IMAGE" \
  --namespace "$NS" --owner "$OWNER" > manifest-preview.json
```

对照清单核对目标、镜像、资源、命令、网络和回收条件。预览没有检查镜像缓存，不能用预览成功替代运行前提。`lab.py` 实际执行先对 Namespace 和对象做服务端 dry-run，再创建，任何已有同名 Namespace 都拒绝复用。

## 执行与回收

确认目标和临时写入范围后，在 Bash 中执行并保存 JSONL 回执：

```bash
set -o pipefail
python3 lab.py --execute --kubeconfig "$CFG" --context "$CTX" --image "$IMAGE" \
  --namespace "$NS" --owner "$OWNER" \
  --confirm-target "$CTX" --confirm-node-uid "$NODE_UID" \
  --accept-temporary-namespace | tee receipt.jsonl
```

脚本按健康、故障、单变量修正、业务验证的顺序运行。readiness 只删除自建 `emptyDir` 内的 `/work/ready`，恢复则重建该文件。调度对照会重建同规格 `schedule-check`，每次得到不同 UID，只增删一个 `nodeSelector` 条件，始终不改节点标签。

每次变更前都核对 Namespace UID、所有权标签和目标对象 UID。正常结束或遇可处理异常，脚本都会进入清理，清理前再次核对身份。有额外工作负载、额外配置或未知 UID 时拒绝删除。身份与清单吻合后，精确删除本次 Namespace，再查询确认不存在。默认 ServiceAccount 与自动生成的根 CA ConfigMap 是正常附属对象。脚本不强删、不改 finalizer，也不清理其他 Namespace。

API 请求超时 6 秒，单次 `wget` 超时 2 秒，Pod Ready 最多等 65 秒，收敛最多观察 35 秒，Namespace 清理最多等 65 秒，各子进程另有超时。Namespace 身份漂移、出现意外对象、权限被拒，或无法确认操作结果时，停止并检查回执。`activeDeadlineSeconds` 只终止 Pod，不自动删除 Namespace。

终端退出、连接中断或进程被强制终止后，先用保存的回执预览补充清理，不凭名称直接删除：

```bash
python3 lab.py --cleanup-receipt receipt.jsonl
```

从回执的 `namespace_created` 行取出并核对 UID，确认目标后再明确执行清理：

```bash
NS_UID=uid-from-namespace_created
python3 lab.py --execute --kubeconfig "$CFG" --context "$CTX" \
  --cleanup-receipt receipt.jsonl --confirm-namespace-uid "$NS_UID" \
  --confirm-target "$CTX" --confirm-node-uid "$NODE_UID" \
  --accept-temporary-namespace
```

保留本机回执以便核对。里面含当前实验的地址与对象身份，分享前须脱敏。若缺少创建回执、出现额外对象或 UID 不符，交由集群管理员核对，不按名称批量删除。

## 可选的节点侧只读观察

只有已获节点侧授权、且直接位于承载实验 Pod 的 Linux 节点，才在执行命令中增加 `--runtime-readback`。需有 `crictl`、`ctr`，以及读取本次容器 `/proc` 和 cgroup 的权限。脚本只从自建 `web-a` 的容器 ID 向下查，先核对 CRI 中的 Pod UID，再投影 sandbox 状态、task PID、父 shim 和 cgroup 白名单字段。普通集群实验不要求宿主权限。

本次 containerd 1.7.29 的 shim 参数匹配 sandbox ID，业务 task PID 则与容器宿主 PID 一致。这些关联须逐项比较，不能认为 sandbox ID、业务容器 ID、Pod UID 是同一个身份，也不能据此认定每个容器都有独立 shim。

## 适用边界与依据

公开观察保留实际返回码、正文、状态、计数和资源值，真实地址与唯一身份已省略，命令中的 Namespace 统一为 `$NS`。阅读这些结果不要求原集群仍在线。浏览器里改 selector、端口或就绪数所生成的结果是教学模拟，与这份现场观察分开展示。

`lab.py` 通过 Kubernetes API 直接创建独立 Pod，实测范围是单节点调度与同一 Namespace 内的 Service 访问。它们由 API 管理，不属于 [kubelet 直接管理的静态 Pod](https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/)。`rollout-lab.py` 则另建 Deployment，观察发布停滞与恢复。两组都未验证跨节点转发、DNS、Ingress、NetworkPolicy、PVC 或生产业务。

容器的 `pids.max` 记录这一层的任务数上限。要确认整个 Pod 能创建多少任务，还要沿 cgroup 层级向上核对，并查看 kubelet 的 `podPidsLimit` 配置。CPU 和内存限额回答不了这个问题。

清理前核对 UID 与实际删除是两次 API 请求。请在实验结束前保持 Namespace 独占。

机制定义参见 [EndpointSlice](https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/)、[readiness 与其他探针](https://kubernetes.io/docs/concepts/workloads/pods/probes/)、[节点选择与调度](https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/)和 [CRI](https://kubernetes.io/docs/concepts/containers/cri/)。上游文档可能随版本更新，本次现场版本仍以观察记录为准。

## 滚动发布补充

[rollout.md](rollout.md) 提供独立 `rollout-lab.py`，列出预检、预算、执行确认、恢复与清理。先用 `python3 rollout-lab.py` 看预览。它只改变自建 Deployment 的 readiness 引用，分别读发布进度、原副本、候选副本、端点和用户请求。恢复后复用了原 ReplicaSet。全部观察仍汇总在 [observations.json](observations.json)，每条保留自己的适用范围和限制。

## 许可与署名

本目录可在源码仓库直接阅读，也可解压下载包后阅读。代码与示例按 [MIT](LICENSE) 提供，原创说明与观察叙述按 [CC BY 4.0](LICENSE-CONTENT) 提供。作者为 hpliStartAgain 与贡献者。外部资料归原作者，详见 [署名说明](ATTRIBUTION.md)。
