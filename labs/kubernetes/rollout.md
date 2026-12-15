# 服务仍回包，滚动发布为何没有完成

本实验只改变自建 Deployment 的 readiness 探针文件路径，比较 API 已接受更新、控制器已观测代次、Pod 就绪、发布完成和用户请求这五个状态。脚本默认输出 JSON 清单，不访问集群；显式选择执行后，在全新独占 Namespace 中创建一个单副本 Deployment、一个 ClusterIP 和一个轻量客户端，完成一次对照并回收。

## 运行前提

使用经明确授权的可丢弃单节点教学环境。需要 Linux、Python 3 标准库、kubectl、已经配置的访问身份，以及节点已缓存的 `docker.io/library/busybox:1.36.1`。容器使用 `imagePullPolicy=Never`，镜像缺失时不会拉取。需要查询节点和 Namespace、发现并列举该 Namespace 内资源，以及创建与删除本次 Namespace、创建测试对象、patch 自有 Deployment 和 exec 自有客户端的权限。没有所需权限时先停止。

每容器 requests 为 `10m/16Mi`、limits 为 `100m/32Mi`，临时存储 limit 为 `8Mi`，emptyDir 为 `1Mi`。最多两个服务端 Pod 和一个客户端，同时运行的容器 limits 总量为 `300m/96Mi`。服务端使用 UID 65534、只读根文件系统、`drop ALL`、`RuntimeDefault`、禁提权与令牌挂载。只提供 Namespace 内的 ClusterIP，客户端只请求本次自建服务。

执行前人工检查节点健康、空闲容量、缓存镜像和已有工作；出现压力、未知对象或身份漂移时停止。本实验不访问已有业务。实验主体最多 300 秒，回收核对最多另用 150 秒，每个 kubectl 请求超时 6 秒，客户端 wget 超时 2 秒。客户端还有 600 秒 `activeDeadlineSeconds`；Deployment 模板不支持这个字段，生命周期依赖脚本的回收和回执恢复入口。

## 先审阅清单

```bash
python3 rollout-lab.py
python3 rollout-lab.py --help
```

清单内包含全部资源和安全配置。默认 Namespace 与 owner 每次随机生成。预览不会创建、查询或删除对象；执行时生成的新身份写入 JSONL 回执。回执可能含执行环境的对象身份，保存在本地。

## 明确目标后执行

先用既有身份只读检查目标，不读取或展示 kubeconfig 内容：

```bash
CONTEXT='REVIEW_CONTEXT'
CONFIG='/path/to/reviewed-kubeconfig'
kubectl --kubeconfig "$CONFIG" --context "$CONTEXT" --request-timeout=6s get nodes
kubectl --kubeconfig "$CONFIG" --context "$CONTEXT" --request-timeout=6s   get nodes -o jsonpath='{.items[*].metadata.uid}'
```

核对集群只有一个节点，并把读回的节点 UID 填入确认值。执行标记表示已经审阅目标、清单、限额和本次临时写入授权。

```bash
NODE_UID='REVIEWED_SINGLE_NODE_UID'
python3 rollout-lab.py --execute   --context "$CONTEXT" --kubeconfig "$CONFIG"   --confirm-target "$CONTEXT" --confirm-node-uid "$NODE_UID"   --accept-temporary-namespace | tee rollout-receipt.jsonl
```

脚本拒绝复用已有 Namespace，并在每次探针修改前检查 Namespace、Deployment UID、resourceVersion 和原探针值。server dry-run 通过后才写入。故障只将 `/work/ready` 改为 `/work/not-ready`，恢复时改回原值，镜像、进程命令和 Service 保持原配置。

## 逐步读证据

1. `healthy`：generation 与 observedGeneration 相同，desired、updated、ready、available 均为 1；EndpointSlice 有一个 Ready 端点，请求正文为 `atlas-rollout-ok`。
2. `candidate_not_ready`：更新后的 generation 已被观测，两个 ReplicaSet 的 controller ownerReference 都指向本次 Deployment；旧副本 Ready，新副本 Running、未 Ready。旧副本仍在 EndpointSlice 的可用集合中，请求正文正确。
3. `progress_deadline_exceeded`：30 秒进度期限之后，观察 `Progressing=False`、`reason=ProgressDeadlineExceeded` 和 `Available=True` 是否同时出现。脚本最多等待 70 秒；若未取得该条件，记录 `observation_timeout`，继续恢复，并把这一分支标为本次未观察到。
4. `recovered`：恢复原探针引用后，新的 generation 已被观测；期望、总副本、最新、Ready、Available 均为 1。原 ReplicaSet 被复用，故障 ReplicaSet 的期望与实际副本均缩为 0，最终只剩一个服务端 Pod 和一个 Ready 端点，再次请求成功。
5. `cleanup`：核对自有对象与父子关系，对全部可发现的 Namespace 资源只读列名，未知对象阻止删除。删除精确 Namespace 后再次查询不存在。

`Available=True` 描述最低可用性；它不能独自证明最新发布完成。`ProgressDeadlineExceeded` 是进度状态，本实验是在显式恢复探针引用后收敛。可用性、发布进度和用户请求分别取证。机制依据见 [Deployment 状态](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#deployment-status) 和 [就绪探针](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)。

## 中断后的精确回收

正常结束和可处理异常都会尝试回收。SSH 断开、进程被强制杀死或 API 不可用后，先检查本地回执和目标状态；不保证这类中断下自动完成回收。先只预览：

```bash
python3 rollout-lab.py --cleanup-receipt rollout-receipt.jsonl
```

人工核对回执中的 Namespace、UID、owner、节点及 context，确认仍是本次实验后执行：

```bash
NAMESPACE_UID='REVIEWED_NAMESPACE_UID'
python3 rollout-lab.py --execute   --context "$CONTEXT" --kubeconfig "$CONFIG"   --confirm-target "$CONTEXT" --confirm-node-uid "$NODE_UID"   --accept-temporary-namespace   --cleanup-receipt rollout-receipt.jsonl   --confirm-namespace-uid "$NAMESPACE_UID"
```

回收遇未知对象或 UID 漂移时停止，不修改 finalizer，不强删，也不清理镜像、共享主机或其他 Namespace。UID 回读和 Namespace 删除是独立 API 请求，必须保持 Namespace 独占，不允许其他操作者复用名称。

## 记录与使用边界

[observations.json](observations.json) 中的 `k8s-rollout-stall` 保留本次现场记录的字段投影。真实随机名称和 UID 已省略；`original`、`candidate` 仅代表同一 Deployment 下实际 ownerReferences 的相等关系。命令按脚本阶段缩写，用于阅读回放；需要复现时使用完整脚本。每次请求的退出码和校验正文均保留，未单独采集 HTTP 状态码。样本只覆盖一个单节点、一个副本、一个探针引用故障；不能外推到跨节点网络、其他更新策略或生产业务。关联课程为 controllers、rollout 和 rollout-stuck。

脚本按仓库 MIT 许可分发，原创说明按 CC BY 4.0 分发；署名为 hpliStartAgain 与贡献者。Kubernetes 和 BusyBox 文档及软件沿用各自原许可。


## 包内入口与许可

[实验目录](README.md) · [完整脚本](rollout-lab.py) · [现场观察数组](observations.json) · [MIT](LICENSE) · [CC BY 4.0](LICENSE-CONTENT) · [署名与归属](ATTRIBUTION.md)。
