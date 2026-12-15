# 从 Linux 机制组装一个可访问的 runc 容器

本实验把 OverlayFS、Namespace、cgroup v2、OCI/runc、veth 与 bridge 连接到同一个固定应用。先读 [逐步实测回放](observations.json) 中的 `linux-container-stack`，预测「请求失败时，容器进程一定已经退出吗」，再在有权操作的独立 Linux 中复现。

实测日期为 2026 年 12 月 15 日。一个固定服务和固定客户端完成了正常、桥端口关闭、恢复三个阶段；没有使用容器镜像或外部依赖包。

## 前置条件与源码

| 组件 | 本轮实测版本或条件 |
| --- | --- |
| Linux | RHEL 9.6，`5.14.0-570.25.1.el9_6.x86_64`，x86_64 |
| cgroup | v2，根层已启用 `cpu memory pids` |
| 文件系统 | ext4 |
| runc | `1.3.3`，报告 OCI spec `1.2.1`，bundle 的 `ociVersion=1.2.0` |
| util-linux / iproute2 | `2.37.4` / `6.11.0` |
| Python / 固定 Go 程序 | `3.9.21` / `1.27.2` |
| 权限与空间 | root、可创建独立 mount/net namespace；内存可用至少 1 GiB，`/opt` 可用至少 512 MiB |

文件包括 [container-lab.py](container-lab.py)、[container-init.go](container-init.go) 和 [observations.json](observations.json)。程序只接受固定的 `serve` 或 `client` 模式，固定目标为隔离域内的 `192.0.2.2:8080/state`，并拒绝 root 身份。服务只读取固定 marker、自身状态与本容器 cgroup 限额。客户端不使用代理或重定向。

需要 `runc`、`unshare`、`nsenter`、`ip`、`mount`、`umount` 和 Python 3 标准库。现有 cgroup 控制器、Namespace 权限或挂载能力不满足时，停止该实验。脚本不会修改根层控制器、宿主网络、sysctl、防火墙或既有运行时对象。

## 构建、预览与明确执行

1. 审阅两份源码，在源码目录使用已有 Go 工具链交叉编译。代码只使用标准库；本轮使用以下低并发构建方式，目标为 Linux amd64。

   ```bash
   CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOMAXPROCS=2 GOPROXY=off GOTOOLCHAIN=local \
     go build -p 1 -trimpath -ldflags='-s -w' -o container-init container-init.go
   ```

2. 默认预览只输出动作、预算和条件，不创建实验对象。

   ```bash
   python3 container-lab.py
   ```

3. 在可丢弃 Linux 中明确同意运行固定实验。

   ```bash
   sudo python3 container-lab.py --run --consent disposable-linux --binary ./container-init > container-observation.json
   ```

4. 检查 `private.checks`、`private.cleanup`、`cleanup` 和 `eventDeltas`。本轮全部判据通过，脚本退出码为 `0`。网页回放的每个 `output` 都是可解析的 JSON 字符串，字段取自实测；最终清理字段还结合了独立现场回读。

脚本创建 `/opt/kube-atlas-capstone-<随机值>`、同名自有 cgroup 及私有 Namespace。父树上限为 1 核、256 MiB、64 tasks，swap 上限为 0。控制组为 64 MiB/32 tasks，容器为 128 MiB/32 tasks，客户端为 64 MiB/16 tasks，三者共同受父树总上限约束。应用和控制域内 Go runtime 均使用 `GOMAXPROCS=2`。

单文件上限为 16 MiB，固定文件总预算为 256 MiB。总时限 90 秒，私有控制阶段限 60 秒；服务自行在 20 秒到期退出，单次客户端总时限 1.5 秒。本轮只发送三次固定请求，没有额外探测请求。

## 1. 先证明操作位于独立 Namespace

控制进程通过 `unshare --mount --net --propagation unchanged` 进入新空间。执行任何实验挂载或网络写入前，先比较自身与宿主父进程的 net/mnt Namespace 句柄，并读取新网络中的链路。

```json
{
  "outerNetDifferentFromHost": true,
  "outerMountDifferentFromHost": true,
  "initialOnlyLoopback": true,
  "initialLinkNames": ["lo"],
  "mountPropagationPrivate": true
}
```

只有隔离门通过，脚本才在新 mount namespace 内执行 `mount --make-rprivate /`，并检查没有 shared/master 传播标志。随后建立的挂载和网卡都属于该隔离域。原始 Namespace inode 不进入公开文件，只保留相等关系。

## 2. 让文件变化进入 upper，再作为容器根

脚本在 lower 中放入自编译程序和 `base-marker`。lower 在私有 mount namespace 内被 bind-remount 为只读，然后创建 OverlayFS 的 upper、work 和 merged。

以下为完整脚本中实际动作的摘录。变量来自唯一实验目录，应由脚本核对并执行。

```bash
mount --bind "$LOWER" "$LOWER"
mount -o remount,bind,ro "$LOWER"
mount -t overlay overlay -o "lowerdir=$LOWER,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
```

脚本仅向 merged 的 `state/marker.txt` 写入固定新值。实测结果为：

```json
{
  "lowerMarker": "base-marker",
  "upperMarker": "copy-up-marker",
  "mergedMarker": "copy-up-marker",
  "lowerReadOnly": true
}
```

写操作使 upper 形成可写副本，lower 仍保留原值。后续 runc 的 root 指向 merged，并以只读方式交给应用。这一行为对应 [OverlayFS 的 copy-up](https://docs.kernel.org/filesystems/overlayfs.html)。

## 3. OCI bundle 把文件、进程与资源限制连接起来

配置指定 UID/GID `65534`、空 capabilities、`noNewPrivileges=true`、只读根，以及新的 PID/mount/UTS/IPC/network/cgroup namespaces。`/proc` 为独立 procfs；只把本容器 cgroup 叶目录只读绑定到 `/sys/fs/cgroup`。

```bash
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" state "$ID"
```

`create` 后状态为 `created`。脚本比较实际 Namespace 句柄，确认容器 net/mnt 与外层不同，PID/cgroup Namespace 也不同；读取新叶组的限额：

```json
{
  "cpu.max": "100000 100000",
  "memory.max": "134217728",
  "memory.swap.max": "0",
  "pids.max": "32"
}
```

配置字段见 [OCI Linux 配置规范](https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/config-linux.md)，状态含义见 [OCI 生命周期规范](https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/runtime.md)。限额的层级约束见 [cgroup v2 文档](https://docs.kernel.org/admin-guide/cgroup-v2.html)。

## 4. 私有网桥连接客户端与容器

```text
外层私有 netns                              容器 netns
client → br-lab → bridge-port ↔ container-port → server
       192.0.2.1/24             192.0.2.2/24:8080
```

客户端继承已经验证的外层私有 netns。一个 veth 端口作为 `br-lab` 的桥端，另一个端口进入已核对的新容器 netns。两端没有默认路由，没有 NAT，也不连接宿主网卡。图中的路径由固定地址配置、实际桥成员和请求结果支持。

```bash
ip link add br-lab type bridge
ip link add bridge-port type veth peer name container-port
ip link set container-port netns "$CONTAINER_PID"
ip link set bridge-port master br-lab
```

脚本配置并启动上述私有链路后再 `runc start`。veth 的成对连接语义见 [veth(4)](https://man7.org/linux/man-pages/man4/veth.4.html)。

## 5. 在同一个进程上比较请求正常、故障与恢复

服务先发出就绪标记。固定客户端以 UID/GID `65534`、空有效能力和 NNP 运行；它通过已经打开的可信可执行文件描述符启动，因此不需要放宽唯一工作目录的访问权限。

| 阶段 | 自有桥端口 | runc 状态 | 同一进程 | 客户端退出码 | HTTP 结果 |
| --- | --- | --- | --- | ---: | --- |
| 正常 | up | running | true | 0 | 200，读到 copy-up-marker |
| 故障 | down | running | true | 2 | 连接超时，未收到状态码 |
| 恢复 | up | running | true | 0 | 200，再次读到同一 marker |

故障和恢复只分别执行以下一个变更，随后发送同一固定请求：

```bash
ip link set bridge-port down
ip link set bridge-port up
```

成功响应同时包含以下真实读回字段：

```json
{
  "marker": "copy-up-marker",
  "pid": 1,
  "ppid": 0,
  "uid": 65534,
  "gid": 65534,
  "capEff": "0000000000000000",
  "noNewPrivs": "1",
  "rootReadOnly": true,
  "cgroupReadOnly": true
}
```

响应还包含实际 cgroup 限额，与创建后从组外读取的值完全一致。`sameProcess` 比较的是各阶段 runc state 中的宿主视角 PID 与最初创建时的 PID；仅看到容器内 `pid=1` 不足以证明进程相同。

故障阶段 `connected=false`，错误为 `dial tcp ... i/o timeout`。输出中的 `httpStatus=0` 表示没有收到 HTTP 状态；它与客户端进程的退出码 `2` 是两个字段。容器进程存活和用户请求成功需要分别验证。

## 回收与独立回读

```bash
runc --root "$STATE" kill "$ID" TERM
runc --root "$STATE" state "$ID"
runc --root "$STATE" delete --force "$ID"
runc --root "$STATE" list --format json
umount "$MERGED"
umount "$LOWER"
```

本轮服务输出 `server-stopped`，runc 在 delete 前为 `stopped`。delete 退出码为 `0`，独立 state root 的 list 为空；容器 cgroup 消失，私有网卡回到仅有 lo，overlay 和 lower 均卸载。控制进程退出后父组也被回收。

最终另一次现场回读确认：

```json
{
  "directoryAbsent": true,
  "aggregateCgroupAbsent": true,
  "hostOwnedMounts": 0,
  "hostNetworkLinksSame": true,
  "hostNetworkRoutesSame": true,
  "hostRootMountSame": true,
  "protectedServicesSame": true,
  "nodeConditionsSame": true,
  "protectedHttpSame": true
}
```

同名冲突、权限或容量不足、隔离身份不符、存在默认路由、阶段超时、状态或 marker 不一致时停止；需要改变宿主能力或存量对象的分支不执行。异常恢复仅引用本次独立 state root、ID、目录和 cgroup，必要时终止本次进程。存在相关挂载或 cgroup 时保留目录并报告失败，先核对归属再处理。

## 方法与限制

- 本轮只运行一个样本，共三次有界请求。实际脚本耗时 `1.719351` 秒，父组内存峰值 `36724736` 字节；工作目录文件 `7121036` 字节，不含暂存输入。所有 memory.events 与 pids.events 增量均为 `0`。没有执行压力、OOM、PID 耗尽或带宽测试。
- 拓扑由配置、Namespace、桥成员、无默认路由和请求对照验证，没有逐包抓包、FDB 学习过程、跨节点 CNI、Service、DNS 或 NetworkPolicy 实测。
- 程序是可信固定教学负载；本次 `Seccomp=0`，没有 User Namespace。非 root、空能力、NNP、只读根和限额不等于已验收不可信负载的完整隔离。
- 服务停止由应用日志与 runc `stopped` 状态支持，未另采集服务进程 wait 退出码。客户端退出码 `0/2/0` 为实际进程结果。
- 正常路径、单链路失败和恢复、默认预览与缺少同意拒绝已验证。未专门注入脚本信号中断、SSH 断开或主机重启；SIGKILL/重启不能保证自动清理。
- 最终保护检查涵盖有限服务状态、节点条件、既有 HTTP 和宿主网络/根挂载的稳定投影，未覆盖全业务端到端验收。公开值保留版本与观察，实际 inode、宿主 PID、主机地址和工作身份均不分发。

代码与工程说明使用 MIT，原创教学内容使用 CC BY 4.0；外部文档归原作者。


## 包内入口与许可

[实验目录](README.md) · [控制脚本](container-lab.py) · [固定应用与客户端源码](container-init.go) · [MIT](LICENSE) · [CC BY 4.0](LICENSE-CONTENT) · [署名与归属](ATTRIBUTION.md)。
