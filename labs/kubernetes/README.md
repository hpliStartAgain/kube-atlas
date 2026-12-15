# Kubernetes 单变量排障实验

基础 `lab.py` 使用两个 BusyBox HTTP 后端、一个探测客户端和一个调度对照 Pod，覆盖 Service selector、targetPort、readiness、调度和节点运行时关联五组观察。另有独立的 [Deployment 滚动发布实验](rollout.md)，观察发布停滞与恢复。`observations.json` 保存 2026 年 12 月 15 日的现场观察节选，可直接阅读。`lab.py` 可在获准使用的单节点测试集群中复现。

关联课程与演练：`service-selector`、`service-path`、`probes`、`pending-fit`、`scheduler`、`cri-sandbox`、`shim-task`、`cpu-quota`、`pod-journey`、`controllers`、`rollout`、`rollout-stuck`。

## 先读观察

| 实验 | 单一条件 | 应观察的差别 |
| --- | --- | --- |
| selector | `app=web` → `app=api` → `app=web` | 两个 Ready 后端保持运行；EndpointSlice 端点数 2→0→2；Service 请求成功→失败→成功 |
| targetPort | `8080` → `80` → `8080` | 两个端点仍 Ready；Service 请求失败时，Pod IP 的 8080 直连仍返回正确正文 |
| readiness | 就绪标记存在→删除一份→删除两份→恢复 | 可用端点 2→1→0→2；零就绪时，Pod 进程和 HTTP 直连仍正常，无容器重启 |
| 调度 | 无限制→不存在的节点标签值→恢复 | 新 Pod Pending、`PodScheduled=False/Unschedulable`、没有绑定节点；修正后 Running，并成功请求 Service |
| 运行时 | 只读检查自建后端 | Pod UID 关联 CRI sandbox 与业务容器；containerd task PID 对应宿主进程，父进程为 shim；cgroup 字段对应该容器限额 |

健康和修复后的业务验证均检查返回正文 `atlas-web-a` 或 `atlas-web-b`。实验客户端使用 BusyBox `wget`，请求实际 ClusterIP；浏览器课程可以用 `curl` 和教学名称表现同一机制。EndpointSlice 是控制信息，实际请求经过服务数据面。

## 运行前提

- 使用可丢弃的单节点测试集群，并明确获得创建临时 Namespace 和其中教学对象的权限。脚本拒绝多节点目标。已验证版本为 Kubernetes v1.34.10、containerd 1.7.29、Linux 5.14、cgroup v2、BusyBox 1.36.1。
- 本地具备 Python 3 和 `kubectl`。显式指定已有的 kubeconfig 路径、context 和节点 UID。认证材料由操作者现有的安全机制提供，不写入实验文件。
- 节点预先缓存经过确认的 BusyBox 镜像，具有 `/bin/sh`、`httpd`、`wget`、`sleep`、`test`、`touch` 和 `rm`。脚本始终使用 `imagePullPolicy: Never`，不下载镜像。未缓存时停止并清理，不更换为业务镜像。
- 集群应允许普通非 root Pod 和 `emptyDir`。服务网络应允许同一 Namespace 内的 ClusterIP 与 Pod IP 访问。节点必须 Ready，且没有 Memory、Disk 或 PID Pressure。

四个 Pod 各请求 10m CPU、16 MiB 内存；各限制 100m CPU、32 MiB 内存和 8 MiB 临时存储。每个 `emptyDir` 的大小上限为 1 MiB。Pod 使用 UID 65534、只读根文件系统、`RuntimeDefault` seccomp、`drop: ALL`，关闭权限提升和令牌自动挂载。Pod 最长存活 1200 秒，仍须执行 Namespace 清理。

## 预览

默认只打印完整 JSON 清单，不连接集群、不写本地文件：

```bash
python3 lab.py > manifest-preview.json
```

准备实际参数后，先以相同参数预览。以下占位值必须由操作者确定：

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

阅读清单，核对目标、镜像、资源、命令、网络和回收条件。预览不会验证镜像缓存。实际执行先做 Namespace 与对象的服务端 dry-run，再创建对象；拒绝复用任何已有同名 Namespace。

## 执行与回收

确认目标后，在 Bash 中执行：

```bash
set -o pipefail
python3 lab.py --execute --kubeconfig "$CFG" --context "$CTX" --image "$IMAGE" \
  --namespace "$NS" --owner "$OWNER" \
  --confirm-target "$CTX" --confirm-node-uid "$NODE_UID" \
  --accept-temporary-namespace | tee receipt.jsonl
```

脚本依次执行健康、故障、单变量修正和业务验证。readiness 故障只删除自建 `emptyDir` 中的 `/work/ready`，恢复时重新创建这个文件。调度实验用相同规格重建 `schedule-check`，每次 UID 会变化；只增加或删除一个 `nodeSelector` 条件，节点标签保持原状。

每次变更前核对 Namespace 的 UID、所有权标签和目标对象 UID。正常结束及可处理异常均进入清理。清理前再次核对身份，拒绝额外工作负载、额外配置或未知 UID，精确删除本次 Namespace，随后确认查无对象。默认 ServiceAccount 和自动生成的根 CA ConfigMap 属于 Namespace 的正常附属对象。不会强删、修改 finalizer 或清理其他 Namespace。

API 请求超时为 6 秒，单次 `wget` 超时为 2 秒，Pod Ready 等待最多 65 秒，收敛观察最多 35 秒，Namespace 清理等待最多 65 秒。各子进程另有超时。Namespace 身份漂移、意外对象、权限拒绝或无法确认操作结果时，停止并检查回执。`activeDeadlineSeconds` 只终止 Pod，不会自动删除 Namespace。

终端退出、连接中断或进程被强制终止后，使用保存的回执预览补充清理：

```bash
python3 lab.py --cleanup-receipt receipt.jsonl
```

从回执的 `namespace_created` 行核对 UID，然后显式执行：

```bash
NS_UID=uid-from-namespace_created
python3 lab.py --execute --kubeconfig "$CFG" --context "$CTX" \
  --cleanup-receipt receipt.jsonl --confirm-namespace-uid "$NS_UID" \
  --confirm-target "$CTX" --confirm-node-uid "$NODE_UID" \
  --accept-temporary-namespace
```

保留本机回执用于核对。回执含当前实验的地址和对象身份，分享前应脱敏。缺少创建回执、额外对象或 UID 不符时，交由集群管理员核对，不凭名称批量删除。

## 可选的节点侧只读观察

只有在已获授权且直接位于承载实验 Pod 的 Linux 节点时，才给执行命令增加 `--runtime-readback`。需要 `crictl`、`ctr` 和读取本次容器 `/proc`、cgroup 字段的权限。脚本只按自建 `web-a` 的容器 ID 查询，先核对 CRI 中的 Pod UID，再投影 sandbox 状态、task PID、父 shim 和 cgroup 白名单字段。默认实验不要求宿主权限。

本次 containerd 1.7.29 样本的 shim 参数标识 sandbox ID，业务 task PID 与容器宿主 PID 一致。不要据此假定每个容器都有独立 shim，或把 sandbox ID、业务容器 ID 和 Pod UID 当作同一个 ID。

## 适用边界与依据

公开观察保留实际返回码、正文、状态、计数和资源值，省略真实地址及唯一身份；命令中的 Namespace 统一使用 `$NS`。这些观察不依赖原实验集群在线。浏览器中修改 selector、端口或就绪数生成的结果属于教学模拟，与现场观察分开展示。

基础脚本 `lab.py` 通过 Kubernetes API 直接创建独立 Pod，验证单节点调度和同一 Namespace 内的 Service 访问。这些 Pod 由 API 管理，与 [kubelet 直接管理的静态 Pod](https://kubernetes.io/docs/tasks/configure-pod-container/static-pod/) 有别。补充脚本 `rollout-lab.py` 另建 Deployment，观察发布停滞和恢复。两组样本均未验证跨节点转发、DNS、Ingress、NetworkPolicy、PVC 或生产业务。

本次读取的 `pids.max` 是继承值。CPU 和内存 limits 无法说明 Pod 的 PID 上限。清理前的 UID 核对和实际删除分属两个 API 请求，执行期间应保持 Namespace 独占。

一手资料：[EndpointSlice](https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/)、[readiness 与其他探针](https://kubernetes.io/docs/concepts/workloads/pods/probes/)、[节点选择与调度](https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/)、[CRI](https://kubernetes.io/docs/concepts/containers/cri/)。文档可能随版本更新，现场版本单独标注在观察中。

## 滚动发布补充

[rollout.md](rollout.md) 给出独立的 `rollout-lab.py`、预检、预算、执行确认、恢复与清理。先运行 `python3 rollout-lab.py` 阅读预览。该组只改变自建 Deployment 的 readiness 引用，分别核对发布进度、原副本与候选副本、端点和用户请求；恢复后原 ReplicaSet 被复用。全部观察汇总在 [observations.json](observations.json)，每条记录保留自己的范围和限制。

## 许可与署名

本目录可在源码仓库直接阅读，也可解压下载包后阅读。代码与示例按 [MIT](LICENSE) 提供，原创说明与观察叙述按 [CC BY 4.0](LICENSE-CONTENT) 提供。作者为 hpliStartAgain 与贡献者。外部资料归原作者，详见 [署名说明](ATTRIBUTION.md)。
