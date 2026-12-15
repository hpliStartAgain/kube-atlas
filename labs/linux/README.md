# Linux 容器基础实验包

本包包含 2026 年 12 月 15 日完成的 9 组 Linux 实测：基础 6 项、资源补充 2 项和容器综合实验 1 项。基础 `linux-lab.py` 覆盖 PID/procfs、cgroup v2 CPU、OverlayFS、veth/bridge、独立 runc 生命周期和 containerd 只读接口；[资源补充](resources.md) 覆盖线程与内存记账；[容器综合实验](container.md) 将文件层、Namespace、限额、OCI/runc 与私有网络串接为同一个服务的 8 步观察。先读 [observations.json](observations.json) 回放，再按各指南在独立 Linux 中预览和复现。

## 文件与运行条件

| 文件 | 用途 |
| --- | --- |
| [linux-lab.py](linux-lab.py) | 默认显示计划；取得显式同意后串行执行与回收 |
| [lab-init.go](lab-init.go) | 最小可信程序源码：打印自身状态，等待 3 秒，打印退出阶段并返回 |
| [observations.json](observations.json) | 逐步实测数组，附关联课程 ID |
| [measurements.json](measurements.json) | 完整脱敏数值、逐项判据、版本和清理回读 |

运行前从 `lab-init.go` 编译固定程序，需要 Go 1.18 或更新的编译器（源码使用 `any`）。本次编译环境见下表，其他工具版本须自行核对。实验运行需要 root、Python 3、util-linux 的 `unshare` 和 `nsenter`、`mount`、`umount`、`ip`、`ping`、`timeout`、`runc` 和 `containerd`。`ctr` 存在时增加 client/server 版本查询。脚本要求 cgroup v2 根层已启用 `cpu memory pids`，不会调整宿主机的控制器开关。挂载、网络命名空间和 cgroup 操作必须由环境允许。建议使用独立虚拟机，并预留至少 512 MiB 可用磁盘空间。

| 组件 | 本轮实测版本 |
| --- | --- |
| 发行版与架构 | RHEL 9.6，x86_64 |
| Linux | `5.14.0-570.25.1.el9_6.x86_64` |
| cgroup | v2 |
| util-linux | `2.37.4` |
| iproute2 | `6.11.0` |
| Python | `3.9.21` |
| runc | `1.3.3`，报告 OCI spec `1.2.1` |
| bundle 中的 ociVersion | `1.2.0` |
| containerd 与 ctr client/server | `1.7.29` |
| lab-init 的 Go | `1.27.2` |

## 审阅与运行

1. 阅读 `linux-lab.py`。无参数运行只打印计划，不创建实验对象。

   ```bash
   python3 linux-lab.py
   ```

2. 确认当前机器是可丢弃 Linux，已有 root 权限，依赖和控制器齐备。在本包目录先执行以下源码构建命令，产物供随后 `--binary ./lab-init` 使用。命令生成 Linux amd64 静态程序；其他 Linux 架构须同步调整 `GOARCH`，并在自己的隔离环境验证。

   ```bash
   CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -ldflags='-s -w' -o lab-init lab-init.go
   ```

3. 显式同意执行固定实验。脚本生成随机身份，仅在 `/opt/kube-atlas-lab-linux-<随机值>`、同名自有 cgroup 及私有命名空间内创建实验对象。输出可保存到当前目录。

   ```bash
   sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init > my-observations.json
   ```

4. 检查输出。6 个主题在本轮均为 `passed`；`checks` 列出实际判据，`cleanup` 记录资源组、目录、挂载和接口核对。缺少显式同意时脚本拒绝执行；单项观察失败时保留 `failed` 与错误，最后返回非零退出码。

每次只有一个实验样本运行，父 cgroup 的 CPU 上限为 1 核，内存上限为 256 MiB，`pids.max=64`，swap 上限为 0。每个工作负载文件的 `RLIMIT_FSIZE` 为 16 MiB，固定文件总预算为 256 MiB。脚本有 180 秒总时限，子命令设置有限超时，并处理 TERM、HUP 和 INT。

本轮完整执行耗时 `11.183` 秒，父 cgroup 峰值内存为 `22155264` 字节，实验文件总量为 `2574202` 字节。构建 Go 程序在实验前完成，编译器不属于实验 cgroup。

## 1. PID 为 1，procfs 为什么仍显示另一套视图

PID Namespace 决定进程的 PID 编号；procfs 的进程视图取决于挂载该 procfs 时所在的 PID Namespace。两者需要分别观察。[pid_namespaces(7)](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html) 说明了这种挂载语义。

脚本实际分别执行下面两个有界子进程。`--internal` 由父脚本在已建立的受限 cgroup 中调用，单独调用会被拒绝。

```bash
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-old --work "$WORK"
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-new --work "$WORK"
```

第二个子进程额外执行以下挂载，并在退出前卸载：

```bash
mount -t proc proc /proc -o nosuid,nodev,noexec
umount /proc
```

| 观察 | 继承 procfs | 在新 PID Namespace 内重新挂载 procfs |
| --- | --- | --- |
| Python `os.getpid()` | `1` | `1` |
| `/proc/1/ns/pid` 与 `/proc/self/ns/pid` | 不相等 | 相等 |
| `/proc/self` 表示的 PID 与 getpid | 不相等 | 相等，均为 `1` |
| 重新挂载前的 NSpid 层数 | `2` | `2` |
| 实验子组结束后为空 | `true` | `true` |

两组均创建了 PID Namespace。仅凭 `getpid()=1`，无法判断 procfs 已经切换视图。公开结果将宿主 PID 替换为相等关系；命名空间 inode 只保留比较结果。重新挂载发生在私有 mount namespace 内，宿主机相关挂载数最终为 `0`。

## 2. 用 cgroup v2 观察有界 CPU 节流

`cpu.max` 的两个值分别表示每周期可消费的 CPU 时间和周期长度，单位为微秒。本例将配额从 `100000 100000` 改为 `20000 100000`，再恢复到 `100000 100000`；每组单线程计算约 2 秒。[cgroup v2 文档](https://docs.kernel.org/admin-guide/cgroup-v2.html) 定义了这些控制文件。

脚本实际通过 `Path.write_text` 写入独立组的控制文件，并在进程启动前将自己的 PID 写入该组的 `cgroup.procs`：

```python
(c / "cpu.max").write_text(quota)
before = stat_map(c / "cpu.stat")
# 在 cgroup 内执行固定的 2 秒计算，结束后从组外采样。
after = stat_map(c / "cpu.stat")
```

计算进程的正文为：

```python
import time, resource, json
s = time.monotonic()
n = 0
while time.monotonic() - s < 2:
    n += 1
print(json.dumps({"wallSeconds": time.monotonic() - s,
                  "userSeconds": resource.getrusage(resource.RUSAGE_SELF).ru_utime,
                  "iterations": n}))
```

| 观察 | 正常 1 核 | 受限 0.2 核 | 恢复 1 核 |
| --- | ---: | ---: | ---: |
| `wallSeconds`，四舍五入 | 2.000 | 2.000 | 2.000 |
| `userSeconds`，四舍五入 | 2.016603 | 0.426671 | 2.018397 |
| `nr_periods` 增量 | 21 | 21 | 20 |
| `nr_throttled` 增量 | 0 | 21 | 0 |
| `throttled_usec` 增量 | 0 | 1632851 | 0 |
| 结束后组内无进程 | true | true | true |

同一个固定计算动作在 0.2 核配额下消耗的 CPU 时间减少，同时出现节流增量；恢复配额后两项观察恢复。`userSeconds` 包含进程启动以来的用户态 CPU 时间，`wallSeconds` 从循环前开始，两者采样边界不同。脚本以比例和计数检查结果，不要求每次逐字匹配上述数字。

每个样本都有独立子组；父组上限持续为 1 核、256 MiB、64 tasks。结束后本次父子 cgroup 均已删除。

## 3. OverlayFS 的层序、复制写与删除

OverlayFS 将 lower 与 upper 合并为 merged。改写原先只在 lower 的文件，会在 upper 形成可写副本；删除 lower 文件时，需要在 upper 记录对合并视图的遮蔽。[OverlayFS 文档](https://docs.kernel.org/filesystems/overlayfs.html) 描述了 copy-up 和 whiteout。

脚本在私有 mount namespace 中执行挂载，`upper` 与 `work` 位于同一文件系统。以下为实际动作中的命令形态，变量由脚本创建的唯一工作目录提供：

```bash
mount -t overlay overlay -o "lowerdir=$A:$B,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
umount "$MERGED"
mount -t overlay overlay -o "lowerdir=$B:$A,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
umount "$MERGED"
```

文件操作由 `overlay_sample` 中的 Python 完成：追加 `base.txt`，删除 `gone.txt`，读回 lower/upper/merged，再在 merged 重建 `gone.txt`。

| 观察 | 本轮结果 |
| --- | --- |
| `lower-a:lower-b` 的 `same.txt` | `A` |
| 换成 `lower-b:lower-a` 后 | `B` |
| 改写前 upper 是否含 `base.txt` | `false` |
| 改写后 lower 的内容 | `base\n` |
| 改写后 upper 与 merged 的内容 | `base\nchanged\n` |
| 删除后 merged 是否缺失 `gone.txt` | `true` |
| 删除后 lower 是否保留 `gone.txt` | `true` |
| 本次 whiteout 的表示 | 字符设备，主次设备号 `0:0` |
| 重建后 merged 的内容 | `keep lower\n` |
| 私有 namespace 内最终卸载 | `true` |

这个对照分别验证了层序优先级、复制写、删除遮蔽及文件恢复。lower 内容始终保留。脚本先卸载，再删除实验目录；最终宿主相关挂载为 `0`。

## 4. 沿 veth、网桥和对端定位通信故障

本例在外层私有网络命名空间创建 `br-lab`，其中连接两对 veth 的桥端；两个 peer 分别进入两个子网络命名空间。所有实验接口都在隔离网络空间中。

```text
左 netns             外层 netns                     右 netns
peer-a ─── host-a ─── br-lab ─── host-b ─── peer-b
192.0.2.1/24                                  192.0.2.2/24
```

实际动作由 `network_sample` 固定执行：

```bash
ip link add br-lab type bridge
ip link set br-lab up
ip link add host-a type veth peer name peer-a
ip link set peer-a netns "$LEFT_PID"
ip link set host-a master br-lab
ip link set host-a up
nsenter --target "$LEFT_PID" --net -- ip address add 192.0.2.1/24 dev peer-a
nsenter --target "$LEFT_PID" --net -- ip link set peer-a up
```

右端按同样方式建立 `host-b`、`peer-b` 和 `192.0.2.2/24`，并启用两端 loopback。脚本从左端使用同一条有界请求：

```bash
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
ip link set host-b down
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
ip link set host-b up
nsenter --target "$LEFT_PID" --net -- ping -n -c 1 -W 1 192.0.2.2
```

| 阶段 | 单变量 | 请求结果 |
| --- | --- | --- |
| 正常 | 两个桥端均 up | `rc=0`，1 发 1 收 |
| 故障 | 只将 `host-b` 置 down | `rc=1`，1 发 0 收 |
| 恢复 | 只将 `host-b` 置 up | `rc=0`，1 发 1 收 |

`ip -j link show master br-lab` 确认两个桥端的 master 都是 `br-lab`。左端路由选择 `peer-a`，没有 gateway。正常请求前后，`ip -j -s link show` 读回如下增量：

| 端点 | RX packets 增量 | TX packets 增量 |
| --- | ---: | ---: |
| peer-a | 2 | 2 |
| host-a | 2 | 2 |
| host-b | 2 | 2 |
| peer-b | 2 | 2 |

请求失败、桥端状态与单变量恢复共同支持本例的故障位置。两个子进程被回收后，外层 netns 退出；最终宿主网卡名称集合与实验前相同。

## 5. 用独立 runc bundle 运行最小程序

OCI bundle 包含 `config.json` 和 rootfs；runc 根据配置创建与启动进程。[OCI Runtime Specification 1.2.1](https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/runtime.md) 定义了 `created`、`running` 和 `stopped` 的含义。

本例只把由随附源码编译的静态 `lab-init` 复制到 rootfs，不从镜像导出文件。配置使用 UID/GID `65534`、空 capabilities、`noNewPrivileges=true`、只读 rootfs、独立 PID/mount/UTS/IPC/network/cgroup namespaces。`/proc` 为独立 procfs，`/dev` 为 1 MiB tmpfs。

实际生命周期命令为：

```bash
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" state "$ID"
runc --root "$STATE" start "$ID"
runc --root "$STATE" state "$ID"
# 程序在 3 秒后自行退出，脚本有界轮询 state。
runc --root "$STATE" delete "$ID"
runc --root "$STATE" state "$ID"
runc --root "$STATE" list --format json
```

| 观察 | 本轮结果 |
| --- | --- |
| state 顺序 | `created` → `running` → `stopped` |
| 容器内 PID / PPID | `1` / `0` |
| `CapEff` | `0000000000000000` |
| `NoNewPrivs` | `1` |
| 容器 cgroup CPU / memory / pids | `100000 100000` / `134217728` / `32` |
| delete 后 state | `rc=1` |
| 独立 state root 下的 list | 空列表 |

这验证了最小 rootfs 的执行和独立生命周期。删除容器后，脚本核对本次 cgroup 为空并删除；state 与 bundle 随唯一工作目录一并回收。

## 6. containerd 只读版本与接口对照

```bash
containerd --version
ctr version
```

本轮 daemon、ctr client 和 server 都为 `1.7.29`，`ctr version` 返回 `rc=0`。runc 为 `1.3.3`。版本字段可用于区分运行时组件及接口层；独立 runc 实验中的对象由它自己的 state root 管理。

## 清理回读

本轮最终结果为：

```json
{
  "hostLinksEqual": true,
  "hostOwnedMounts": 0,
  "cgroupAbsent": true,
  "workAbsent": true,
  "remoteDirectoryAbsent": true,
  "protectedServicesSameState": true,
  "nodeReadinessSame": true,
  "protectedHttpStatusesSame": true
}
```

清理顺序是停止本次子进程、必要时精确 kill/delete 本次 runc 对象、核对并删除自有 cgroup、确认宿主无相关挂载、删除唯一工作目录。若挂载或 cgroup 仍存在，脚本保留工作目录并返回失败；应先按输出确认对象归属与状态，再处理剩余对象。

## 方法与限制

- 公开摘要保留版本、数值与布尔判据。宿主 PID 和命名空间 inode 只保留相等关系；网络地址为实验专用的文档示例网段。脚本在学习者自己的终端运行时会输出其本机观察，分享前需审阅输出。
- CPU 是单线程、每组 2 秒的有界样本。配额与计数不能外推为权重争抢、多线程尾延迟或业务性能结论。`memory.max` 和 `pids.max` 已读回；本包没有进行 OOM、PID 耗尽或 cgroup v1 原生实验。
- whiteout 在本次内核上表现为 `0:0` 字符设备。其他内核或挂载配置可能使用不同表示；本例没有验证元数据 copy-up、大文件性能或镜像层导出。
- veth 计数包含 ARP 等协议。桥成员关系、路由、计数与请求恢复提供拓扑对照，未执行逐包抓包；本例不覆盖跨节点路由、CNI、Service、DNS 或 NetworkPolicy。
- runc 使用由随附源码编译的可信固定程序；本次 `Seccomp=0`，没有 user namespace。本包用于隔离教学环境，未验收不可信负载的安全边界。程序打印的 `exitCode=0` 是应用输出，未另采集 wait 退出状态。
- containerd 只读版本接口已实测；containerd 任务、CRI 和 kubelet 调用不在本包实测范围。
- 256 MiB 文件预算通过固定小文件、单文件上限和用量回读控制；ext4 普通目录没有该总量的硬容量配额。服务、节点 Ready、有限 HTTP 和接口名称前后对照通过，未覆盖全业务端到端验收。


## 许可与署名

本目录可在源码仓库直接阅读，也可解压下载包后阅读。代码与示例按 [MIT](LICENSE) 提供，原创说明与观察叙述按 [CC BY 4.0](LICENSE-CONTENT) 提供。作者为 hpliStartAgain 与贡献者；外部依据归原作者，详见 [ATTRIBUTION](ATTRIBUTION.md)。

## 线程与内存补充实验

[线程数与内存来源](resources.md) 提供独立的 `resource-lab.py`、两条逐步观察及完整数值。先运行 `python3 resource-lab.py` 阅读预览，再按补充指南确认独立 Linux、控制器、容量和清理条件。该组使用 3 个等待线程、8 MiB 匿名映射和 8 MiB 普通文件，验证任务计数及记账差别。完整 Linux 观察见 [observations.json](observations.json)。


## 从机制到可访问容器

[container.md](container.md) 包含独立的 [container-lab.py](container-lab.py) 与 [container-init.go](container-init.go)。按指南先编译固定程序，运行 `python3 container-lab.py` 阅读预览，再确认隔离环境、预算和清理条件。八步依次核对 Namespace、OverlayFS、OCI/cgroup、veth/bridge、正常请求、桥端口故障、恢复和回收；所有请求来自同一固定服务与客户端。
