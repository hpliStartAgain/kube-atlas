# 服务仍回包，滚动发布为何没有完成

请求还能返回正文，最新发布却可能没有完成。本实验只改变自建 Deployment 的 readiness 探针文件路径，逐项比较 API 是否接受更新、控制器是否观测到新代次、Pod 是否就绪、发布是否完成，以及用户请求是否成功。

脚本默认只输出 JSON 清单，不访问集群。明确选择执行后，才在全新独占 Namespace 内创建单副本 Deployment、ClusterIP 和轻量客户端，完成一次对照，再回收本次对象。

## 运行前提

目标须为经明确授权的可丢弃单节点教学环境。运行需要 Linux、Python 3 标准库、kubectl、已配置的访问身份，以及节点已缓存的 `docker.io/library/busybox:1.36.1`。容器固定使用 `imagePullPolicy=Never`，缺镜像不会拉取。

先确认身份有权查询节点和 Namespace、发现并列举该 Namespace 内资源，创建与删除本次 Namespace、创建测试对象、patch 自有 Deployment，并 exec 自有客户端。任何所需权限缺失，都先停止。

每容器 requests 为 `10m/16Mi`，limits 为 `100m/32Mi`，临时存储 limit 为 `8Mi`，emptyDir 为 `1Mi`。最多同时存在两个服务端 Pod 和一个客户端，运行容器的 limits 总量为 `300m/96Mi`。服务端采用 UID 65534、只读根文件系统、`drop ALL`、`RuntimeDefault`，禁提权和令牌挂载。只提供 Namespace 内的 ClusterIP，客户端只请求本次自建服务。

执行前人工核对节点健康、空闲容量、缓存镜像与已有工作。出现压力、未知对象或身份漂移就停止，实验不访问已有业务。主体最多 300 秒，回收核对最多另用 150 秒。每个 kubectl 请求超时 6 秒，客户端 wget 超时 2 秒。客户端另有 600 秒 `activeDeadlineSeconds`，Deployment 模板不支持这个字段，须靠脚本回收和回执恢复入口管理生命周期。

## 先审阅清单

```bash
python3 rollout-lab.py
python3 rollout-lab.py --help
```

清单给出全部资源与安全配置，默认 Namespace、owner 每次随机生成。预览不创建、查询或删除对象。实际执行时生成的新身份会写入 JSONL 回执，其中可能包含执行环境的对象身份，应保存在本地供回收核对。

## 明确目标后执行

先通过既有身份只读查看目标节点，不读取或展示 kubeconfig 内容：

```bash
CONTEXT='REVIEW_CONTEXT'
CONFIG='/path/to/reviewed-kubeconfig'
kubectl --kubeconfig "$CONFIG" --context "$CONTEXT" --request-timeout=6s get nodes
kubectl --kubeconfig "$CONFIG" --context "$CONTEXT" --request-timeout=6s   get nodes -o jsonpath='{.items[*].metadata.uid}'
```

确认只有一个节点，再把刚读到的节点 UID 填入确认值。执行标记表示目标、清单、限额和本次临时写入授权均已审阅，不能使用未经核对的占位值。

```bash
NODE_UID='REVIEWED_SINGLE_NODE_UID'
python3 rollout-lab.py --execute   --context "$CONTEXT" --kubeconfig "$CONFIG"   --confirm-target "$CONTEXT" --confirm-node-uid "$NODE_UID"   --accept-temporary-namespace | tee rollout-receipt.jsonl
```

脚本不复用已有 Namespace。每次改探针前，先检查 Namespace、Deployment UID、resourceVersion 和原探针值，server dry-run 通过后才写入。故障只把 `/work/ready` 改成 `/work/not-ready`，恢复时改回，镜像、进程命令与 Service 都保持原配置。

## 逐步读证据

1. `healthy`：先确认 generation 和 observedGeneration 一致，再看 desired、updated、ready、available 都为 1。EndpointSlice 有一个 Ready 端点，客户端读到 `atlas-rollout-ok`。请求正文是独立取证，不能从副本就绪推算。
2. `candidate_not_ready`：更新后的 generation 已被控制器观测。两份 ReplicaSet 的 controller ownerReference 都指向本次 Deployment，但候选只是 Running、尚未 Ready，旧副本仍 Ready。EndpointSlice 的可用集合保留旧副本，所以这时请求仍能返回正确正文。
3. `progress_deadline_exceeded`：30 秒进度期限之后，同时查看 `Progressing=False`、`reason=ProgressDeadlineExceeded` 和 `Available=True`。脚本最多等 70 秒，未取得该条件就记 `observation_timeout`，继续恢复，并把此分支标为本次未观察到，不能补写为已发生。
4. `recovered`：显式恢复原探针引用后，核对新 generation 已被观测，期望、总副本、最新、Ready、Available 都为 1。原 ReplicaSet 被复用，故障 ReplicaSet 的期望和实际副本都降为 0。最后只剩一个服务端 Pod、一个 Ready 端点，请求也再次成功。
5. `cleanup`：先核对自有对象与父子关系，再只读列出所有可发现的 Namespace 资源名称。存在未知对象就不能删除。精确 Namespace 删除后，还要再次查询确认不存在。

读到 `Available=True` 时，先把结论限制为最低可用性成立。发布进度还要另读 `ProgressDeadlineExceeded` 等条件，本实验是在明确恢复探针引用之后才收敛。可用性、发布进度和用户请求各有证据，不能互相替代。机制定义见 [Deployment 状态](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#deployment-status)和[就绪探针](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)。

## 中断后的精确回收

正常结束和可处理异常都会尝试回收。SSH 断开、进程被强制杀死或 API 不可用时，不保证自动回收完成。先核对本地回执和目标状态，再运行下面的只读清理预览：

```bash
python3 rollout-lab.py --cleanup-receipt rollout-receipt.jsonl
```

人工核对回执中的 Namespace、UID、owner、节点、context，确认仍属于本次实验，才执行精确回收：

```bash
NAMESPACE_UID='REVIEWED_NAMESPACE_UID'
python3 rollout-lab.py --execute   --context "$CONTEXT" --kubeconfig "$CONFIG"   --confirm-target "$CONTEXT" --confirm-node-uid "$NODE_UID"   --accept-temporary-namespace   --cleanup-receipt rollout-receipt.jsonl   --confirm-namespace-uid "$NAMESPACE_UID"
```

清理中发现未知对象或 UID 漂移就停止。不修改 finalizer、不强删，不清理镜像、共享主机或其他 Namespace。UID 回读和 Namespace 删除分别是独立 API 请求，整个过程须保持 Namespace 独占，不能由其他操作者复用名称。

## 记录与使用边界

[observations.json](observations.json) 的 `k8s-rollout-stall` 保存本次现场 JSON 的字段投影，真实随机名称与 UID 已省略。`original`、`candidate` 只表示同一 Deployment 下实际 ownerReferences 的相等关系。回放命令是脚本阶段的阅读缩写，复现须用完整脚本。每次请求保留退出码及校验正文，没有单独采集 HTTP 状态码。

样本只涉及单节点、单副本和一次探针引用故障，不能推广到跨节点网络、其他更新策略或生产业务。可对照课程 controllers、rollout 和 rollout-stuck。

脚本按仓库 MIT 许可分发，原创说明按 CC BY 4.0 分发；署名为 hpliStartAgain 与贡献者。Kubernetes 和 BusyBox 文档及软件沿用各自原许可。


## 包内入口与许可

[实验目录](README.md) · [完整脚本](rollout-lab.py) · [现场观察数组](observations.json) · [MIT](LICENSE) · [CC BY 4.0](LICENSE-CONTENT) · [署名与归属](ATTRIBUTION.md)。
