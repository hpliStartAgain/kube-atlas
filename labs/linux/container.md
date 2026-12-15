# 从 Linux 机制组装一个可访问的 runc 容器

这个实验用一个固定服务，把 OverlayFS 文件层、Namespace、cgroup v2、OCI/runc 和 veth/bridge 接到同一次请求上。在[实测回放](observations.json)中找到「把文件层、进程和私有网络接起来」（`linux-container-stack`）。先想一想，请求失败时，容器进程一定已经退出了吗？需要动手时，再按本页在有权操作的独立 Linux 中复现。

下面的读数采于 2026 年 12 月 15 日。固定服务和固定客户端先正常通信，再关闭桥端口，最后恢复。实验不使用容器镜像或外部依赖包。

## 前置条件与源码

| 组件 | 实测版本与条件 |
| --- | --- |
| Linux | RHEL 9.6，`5.14.0-570.25.1.el9_6.x86_64`，x86_64 |
| cgroup | v2，根层已启用 `cpu memory pids` |
| 文件系统 | ext4 |
| runc | `1.3.3`，报告 OCI spec `1.2.1`，bundle 的 `ociVersion=1.2.0` |
| util-linux / iproute2 | `2.37.4` / `6.11.0` |
| Python / 固定 Go 程序 | `3.9.21` / `1.27.2` |
| 权限与空间 | root、可创建独立 mount/net namespace；内存可用至少 1 GiB，`/opt` 可用至少 512 MiB |

先阅读 [container-lab.py](container-lab.py)、[container-init.go](container-init.go) 和 [observations.json](observations.json)。程序只接受固定的 `serve` 或 `client` 模式，拒绝 root 身份，目标固定为隔离域内的 `192.0.2.2:8080/state`。服务只读固定 marker、自身状态及本容器 cgroup 限额。客户端不用代理，也不跟随重定向。

环境须提供 `runc`、`unshare`、`nsenter`、`ip`、`mount`、`umount` 和 Python 3 标准库。cgroup 控制器、Namespace 权限或挂载能力任一不满足，就停止本实验。脚本不会修改根层控制器、宿主网络、sysctl、防火墙或既有运行时对象。

## 构建、预览与明确执行

1. 先审阅两份源码，再用源码目录中的已有 Go 工具链交叉编译。代码只依赖标准库。本次使用下面的低并发命令，目标为 Linux amd64。

   ```bash
   CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOMAXPROCS=2 GOPROXY=off GOTOOLCHAIN=local \
     go build -p 1 -trimpath -ldflags='-s -w' -o container-init container-init.go
   ```

2. 运行默认预览，核对动作、预算和条件。这一步不创建实验对象。

   ```bash
   python3 container-lab.py
   ```

3. 确认可丢弃 Linux 的条件满足后，明确同意运行固定实验，并保存输出。

   ```bash
   sudo python3 container-lab.py --run --consent disposable-linux --binary ./container-init > container-observation.json
   ```

4. 先看 `private.checks` 的各项判断，再看 `private.cleanup`、`cleanup` 与 `eventDeltas`。本次全部判据通过，脚本退出码为 `0`。网页每步的 `output` 都是可解析的 JSON 字符串，来自实测字段。最终清理记录还结合了另一次独立现场回读。

本次对象限定在 `/opt/kube-atlas-capstone-<随机值>`、同名自有 cgroup 和私有 Namespace 内。父树总上限为 1 核、256 MiB、64 tasks，swap 为 0。其下控制组为 64 MiB/32 tasks，容器为 128 MiB/32 tasks，客户端为 64 MiB/16 tasks，仍共同受父树总量约束。应用与控制域内的 Go runtime 均设置 `GOMAXPROCS=2`。

单文件上限 16 MiB，固定文件总预算 256 MiB。脚本总时限 90 秒，其中私有控制阶段限 60 秒，服务在 20 秒到期自行退出。单次客户端总时限 1.5 秒。本次只发三次固定请求，没有额外探测请求。

## 1. 先证明操作位于独立 Namespace

任何实验挂载或网络写入之前，先确认操作所在空间。控制进程由 `unshare --mount --net --propagation unchanged` 进入新空间，比较自身与宿主父进程的 net/mnt Namespace 句柄，再读取新网络的链路：

```json
{
  "outerNetDifferentFromHost": true,
  "outerMountDifferentFromHost": true,
  "initialOnlyLoopback": true,
  "initialLinkNames": ["lo"],
  "mountPropagationPrivate": true
}
```

先看两个 Namespace 比较值和 initialLinkNames，确认自身与宿主不同，网络只有 lo。隔离检查通过后，脚本才在新 mount namespace 中执行 `mount --make-rprivate /`，并检查没有 shared/master 传播标志。随后创建的挂载和网卡都在这个隔离域。公开文件只保留比较关系，不保留原始 Namespace inode。

## 2. 让文件变化进入 upper，再作为容器根

lower 放入自编译程序和 `base-marker`。脚本在私有 mount namespace 中将 lower bind-remount 为只读，再创建 OverlayFS 的 upper、work 与 merged。接下来比较三个位置，区分基础内容与可写副本。

下面是完整脚本中实际动作的摘录，变量均来自唯一实验目录，须由脚本核对后执行：

```bash
mount --bind "$LOWER" "$LOWER"
mount -o remount,bind,ro "$LOWER"
mount -t overlay overlay -o "lowerdir=$LOWER,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
```

脚本只向 merged 的 `state/marker.txt` 写固定新值，再读三个位置：

```json
{
  "lowerMarker": "base-marker",
  "upperMarker": "copy-up-marker",
  "mergedMarker": "copy-up-marker",
  "lowerReadOnly": true
}
```

lower 仍为 base-marker，upper 与 merged 都变为 copy-up-marker，支持写操作在 upper 形成副本。随后 runc 的 root 指向 merged，并以只读方式交给应用，服务读取的是这个根中的 marker。机制见 [OverlayFS 的 copy-up](https://docs.kernel.org/filesystems/overlayfs.html)。

## 3. OCI bundle 把文件、进程与资源限制连接起来

OCI 配置先确定进程身份与可见范围：UID/GID `65534`、空 capabilities、`noNewPrivileges=true`、只读根，及新的 PID/mount/UTS/IPC/network/cgroup namespaces。`/proc` 使用独立 procfs，`/sys/fs/cgroup` 只绑定本容器 cgroup 叶目录，且为只读。

```bash
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" state "$ID"
```

此时只执行了 `create`，状态应读为 `created`，程序还没有 start。脚本用实际句柄比较容器与外层 net/mnt，另查 PID/cgroup Namespace 均不同。再从新叶组读取限额：

```json
{
  "cpu.max": "100000 100000",
  "memory.max": "134217728",
  "memory.swap.max": "0",
  "pids.max": "32"
}
```

这些配置字段的含义见 [OCI Linux 配置规范](https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/config-linux.md)，created 等状态见 [OCI 生命周期规范](https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/runtime.md)。读叶组限额时，还须考虑父组约束，依据见 [cgroup v2 文档](https://docs.kernel.org/admin-guide/cgroup-v2.html)。

## 4. 私有网桥连接客户端与容器

```text
外层私有 netns                              容器 netns
client → br-lab → bridge-port ↔ container-port → server
       192.0.2.1/24             192.0.2.2/24:8080
```

图中客户端继承已验证的外层私有 netns。veth 一端接入 `br-lab`，另一端进入已核对的新容器 netns。两端没有默认路由、不做 NAT，也不接宿主网卡。固定地址配置、实际桥成员和后续请求结果共同支持图中的连接关系。

```bash
ip link add br-lab type bridge
ip link add bridge-port type veth peer name container-port
ip link set container-port netns "$CONTAINER_PID"
ip link set bridge-port master br-lab
```

脚本先配置并启用私有链路，再 `runc start`。veth 两端如何成对连接，见 [veth(4)](https://man7.org/linux/man-pages/man4/veth.4.html)。

## 5. 在同一个进程上比较请求正常、故障与恢复

服务发出就绪标记后，才启动固定客户端。客户端使用 UID/GID `65534`、空有效能力和 `NoNewPrivs=1`，通过已打开的可信可执行文件描述符启动，无须放宽唯一工作目录的访问权限。

| 阶段 | 自有桥端口 | runc 状态 | 同一进程 | 客户端退出码 | HTTP 结果 |
| --- | --- | --- | --- | ---: | --- |
| 正常 | up | running | true | 0 | 200，读到 copy-up-marker |
| 故障 | down | running | true | 2 | 连接超时，未收到状态码 |
| 恢复 | up | running | true | 0 | 200，再次读到同一 marker |

故障阶段只关闭桥端口，恢复阶段只打开同一端口，每次变更后都发送同一个固定请求：

```bash
ip link set bridge-port down
ip link set bridge-port up
```

请求成功后，再读响应中的自身状态，核对文件、身份和只读属性：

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

响应也返回实际 cgroup 限额，与创建后从组外读到的值完全一致。判断是否为同一服务进程，要看 `sameProcess`：它比较各阶段 runc state 的宿主视角 PID 与最初创建时的 PID。每个容器都可能显示 `pid=1`，仅凭这个值无法识别同一进程。

故障时先读 `connected=false` 和 `dial tcp ... i/o timeout`，确认这次连接超时。再读 `httpStatus=0`，它表示没有收到 HTTP 状态，不能当作服务器返回的状态码。客户端退出码为 `2`，是另一个字段。runc 仍运行与请求成功与否，需要分别取证。

## 回收与独立回读

```bash
runc --root "$STATE" kill "$ID" TERM
runc --root "$STATE" state "$ID"
runc --root "$STATE" delete --force "$ID"
runc --root "$STATE" list --format json
umount "$MERGED"
umount "$LOWER"
```

本次服务先输出 `server-stopped`，runc 在 delete 前读到 `stopped`。delete 退出码为 `0`，独立 state root 的 list 为空，容器 cgroup 已消失。私有网卡只剩 lo，overlay 和 lower 均卸载。控制进程退出后，父组也被回收。

最后另起一次现场回读，核对目录、自有 cgroup、宿主挂载、网络和有限保护状态：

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

同名冲突、权限或容量不足、隔离身份不符、存在默认路由、阶段超时，以及状态或 marker 不一致，任一出现即停止。需要改变宿主能力或存量对象的分支不执行。异常恢复只引用本次独立 state root、ID、目录和 cgroup，必要时终止本次进程。若相关挂载或 cgroup 仍存在，保留目录并报告失败，先核对归属再处理。

## 方法与限制

- 本次是单样本、三次有界请求。脚本耗时 `1.719351` 秒，父组内存峰值 `36724736` 字节，工作目录文件 `7121036` 字节，不含暂存输入。所有 memory.events 与 pids.events 增量均为 `0`。压力、OOM、PID 耗尽和带宽均未测试。
- 拓扑由配置、Namespace、桥成员、无默认路由及请求对照支持。逐包抓包、FDB 学习过程、跨节点 CNI、Service、DNS 和 NetworkPolicy 均未实测。
- 程序是可信固定教学负载，本次 `Seccomp=0`，没有 User Namespace。非 root、空能力、`NoNewPrivs=1`、只读根和限额，不能证明不可信负载的完整隔离已验收。
- 服务停止的依据是应用日志和 runc `stopped`，未另采服务进程 wait 退出码。客户端的 `0/2/0` 则是实际进程退出码。
- 正常、单链路失败、恢复、默认预览和缺少同意时的拒绝路径已验证。信号中断、SSH 断开和主机重启未专门注入，SIGKILL/重启不能保证自动清理。
- 最终保护检查只覆盖有限服务状态、节点条件、既有 HTTP、宿主网络和根挂载的稳定投影，未验收全业务端到端。公开内容保留版本与观察，实际 inode、宿主 PID、主机地址和工作身份均不分发。

代码与工程说明使用 MIT，原创教学内容使用 CC BY 4.0；外部文档归原作者。


## 包内入口与许可

[实验目录](README.md) · [控制脚本](container-lab.py) · [固定应用与客户端源码](container-init.go) · [MIT](LICENSE) · [CC BY 4.0](LICENSE-CONTENT) · [署名与归属](ATTRIBUTION.md)。
