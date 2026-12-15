# Linux 容器基础实验包

从进程编号、文件层、资源限制和网络入手，这个包记录了 2026 年 12 月 15 日完成的 9 组 Linux 实测：基础 6 项、资源补充 2 项、容器综合实验 1 项。先在 [observations.json](observations.json) 中选一组读命令和结果，再按对应指南预览、复现。

想分别看 PID/procfs、cgroup v2 CPU、OverlayFS、veth/bridge、独立 runc 生命周期和 containerd 只读接口，从本页的 `linux-lab.py` 开始。想分清线程数与内存记账，读[资源补充](resources.md)。想看这些机制怎样组成同一个服务，读[把文件层、进程和私有网络接起来](container.md)（`linux-container-stack`）。这 8 步从创建独立 Namespace 开始，依次准备文件层、OCI 配置、资源限额和私有网络，再用三次请求对照桥端口关闭和恢复的结果，最后核对清理情况。实际操作均在独立 Linux 中进行。

## 文件与运行条件

| 文件 | 用途 |
| --- | --- |
| [linux-lab.py](linux-lab.py) | 默认显示计划；取得显式同意后串行执行与回收 |
| [lab-init.go](lab-init.go) | 最小可信程序源码：打印自身状态，等待 3 秒，打印退出阶段并返回 |
| [observations.json](observations.json) | 逐步实测数组，附关联课程 ID |
| [measurements.json](measurements.json) | 完整脱敏数值、逐项判据、版本和清理回读 |

先确认运行环境，再编译 `lab-init.go`。源码使用 `any`，需要 Go 1.18 或更新的编译器。本次工具版本列在下表，换环境后须自行核对。

实验需要 root、Python 3、util-linux 的 `unshare` 和 `nsenter`，以及 `mount`、`umount`、`ip`、`ping`、`timeout`、`runc` 和 `containerd`。存在 `ctr` 时，还会查询 client/server 版本。cgroup v2 根层须已启用 `cpu memory pids`，脚本不会调整宿主机控制器。环境也必须允许挂载、网络命名空间和 cgroup 操作。建议使用独立虚拟机，至少预留 512 MiB 可用磁盘空间。

| 组件 | 实测版本 |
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

1. 先阅读 `linux-lab.py`，再运行默认预览。下面的命令只打印计划，不创建实验对象。

   ```bash
   python3 linux-lab.py
   ```

2. 确认机器是可丢弃 Linux，root 权限、依赖和控制器均已具备。在本包目录编译固定程序，产物供下一步的 `--binary ./lab-init` 使用。命令生成 Linux amd64 静态程序。其他 Linux 架构需要同步调整 `GOARCH`，并在自己的隔离环境验证。

   ```bash
   CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -ldflags='-s -w' -o lab-init lab-init.go
   ```

3. 明确同意运行固定实验后，执行下面的命令并保存输出。脚本随机生成本次身份，只在 `/opt/kube-atlas-lab-linux-<随机值>`、同名自有 cgroup 和私有命名空间内创建实验对象。

   ```bash
   sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init > my-observations.json
   ```

4. 先读各主题的 `checks`，再读 `cleanup` 中的资源组、目录、挂载和接口检查。本次记录中 6 个主题均为 `passed`，复现时仍以自己的回执为准。缺少显式同意时，脚本拒绝执行。单项观察失败会留下 `failed` 和错误，脚本最终返回非零退出码。

脚本串行运行，每次只有一个样本。父 cgroup 将总量限制为 1 核 CPU、256 MiB 内存和 `pids.max=64`，swap 上限为 0。每个工作负载文件的 `RLIMIT_FSIZE` 为 16 MiB，固定文件总预算为 256 MiB。总时限为 180 秒，各子命令另有有限超时。脚本处理 TERM、HUP 和 INT。

2026 年 12 月 15 日的完整执行耗时 `11.183` 秒，父 cgroup 峰值内存为 `22155264` 字节，实验文件总量为 `2574202` 字节。这些是该次执行的读数。Go 程序在实验前构建，编译器不受实验 cgroup 的限额约束。

## 1. PID 为 1，procfs 为什么仍显示另一套视图

这里要分开看进程编号和 `/proc`。PID Namespace 决定进程的 PID 编号，procfs 则使用挂载时所在 PID Namespace 的进程视图。进入新 PID Namespace 后，如果仍沿用旧 procfs，两者就可能不同。[pid_namespaces(7)](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html) 说明了这一挂载语义。

下面是父脚本分别启动的两个有界子进程。`--internal` 入口只供父脚本在已建立的受限 cgroup 内调用，单独调用会被拒绝，不能把这段摘录当作独立实验入口。

```bash
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-old --work "$WORK"
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-new --work "$WORK"
```

第二个子进程在新的 PID Namespace 内增加一次 procfs 挂载，退出前再卸载：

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

先比较表中的两列：两组 `getpid()` 都是 `1`，但只有重新挂载后，两项 procfs 比较才变为相等。因此，`getpid()=1` 只回答进程编号，procfs 是否切换视图还要另看。公开结果用相等关系代替宿主 PID，命名空间 inode 也只保留比较结果。挂载在私有 mount namespace 内完成，最终宿主相关挂载数为 `0`。

## 2. 用 cgroup v2 观察有界 CPU 节流

先把 `cpu.max` 读成两个微秒值：每周期可用的 CPU 时间，以及周期长度。本例依次使用 `100000 100000`、`20000 100000`、`100000 100000`，分别对应正常、受限和恢复，每组都做约 2 秒的单线程计算。控制文件定义见 [cgroup v2 文档](https://docs.kernel.org/admin-guide/cgroup-v2.html)。

以下为脚本写入独立组控制文件的片段，实际使用 `Path.write_text`。计算进程启动前，先将自身 PID 写入该组的 `cgroup.procs`。组外读取 `cpu.stat`，比较前后增量：

```python
(c / "cpu.max").write_text(quota)
before = stat_map(c / "cpu.stat")
# 在 cgroup 内执行固定的 2 秒计算，结束后从组外采样。
after = stat_map(c / "cpu.stat")
```

计算进程执行的是下面这段固定循环：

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

先看每次运行的配额，再比较对应的计数。三组墙钟都约为 2 秒，0.2 核配额下的 CPU 时间却减少，并出现节流次数和时长增量。恢复配额后，CPU 时间和节流读数也恢复。

`userSeconds` 包含进程启动以来的用户态 CPU 时间，`wallSeconds` 从循环前开始计时，起止范围不同。本次脚本按比例和计数判断，不要求复现时逐字得到同一组数字。

三个样本各用独立子组，父组始终保持 1 核、256 MiB、64 tasks 的总上限。结束后，本次父子 cgroup 均已删除。

## 3. OverlayFS 的层序、复制写与删除

读这个实验时，把 lower、upper 与 merged 放在一起比较。OverlayFS 把 lower 与 upper 合成 merged。对原先只在 lower 中的文件改写，会在 upper 形成可写副本。删除 lower 文件，则由 upper 记录遮蔽，让 merged 不再显示它。copy-up 与 whiteout 的定义见 [OverlayFS 文档](https://docs.kernel.org/filesystems/overlayfs.html)。

挂载只发生在私有 mount namespace 内，`upper` 和 `work` 必须位于同一文件系统。以下摘录保留实际挂载形态，变量来自脚本创建的唯一工作目录，应通过完整脚本执行：

```bash
mount -t overlay overlay -o "lowerdir=$A:$B,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
umount "$MERGED"
mount -t overlay overlay -o "lowerdir=$B:$A,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
umount "$MERGED"
```

`overlay_sample` 用 Python 依次追加 `base.txt`、删除 `gone.txt`，读回 lower/upper/merged，再在 merged 重建 `gone.txt`。表中每行对应其中一个判断：

| 观察 | 实测结果 |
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

same.txt 的 A/B 对照支持层序优先级。base.txt 在 upper 出现新内容，而 lower 不变，支持复制写。gone.txt 从 merged 消失但仍在 lower，支持删除遮蔽，重建后又可读。回收时先卸载，再删除实验目录，最终宿主相关挂载数为 `0`。

## 4. 沿 veth、网桥和对端定位通信故障

先辨认图中的三个网络空间。外层私有网络命名空间持有 `br-lab` 和两对 veth 的桥端，两个 peer 分别进入左右子网络命名空间。所有实验接口都在这些隔离空间内。

```text
左 netns             外层 netns                     右 netns
peer-a ─── host-a ─── br-lab ─── host-b ─── peer-b
192.0.2.1/24                                  192.0.2.2/24
```

下面是 `network_sample` 中固定执行的左端配置片段，变量由脚本提供：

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

右端同样建立 `host-b`、`peer-b` 和 `192.0.2.2/24`，两端 loopback 也会启用。随后从左端发起同一条有界请求，只在中间改变一个桥端口的状态：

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

桥成员由 `ip -j link show master br-lab` 读回，两个桥端的 master 都是 `br-lab`。左端路由选择 `peer-a`，没有 gateway。正常请求前后还用 `ip -j -s link show` 分别采样四端点，得到下表增量：

| 端点 | RX packets 增量 | TX packets 增量 |
| --- | ---: | ---: |
| peer-a | 2 | 2 |
| host-a | 2 | 2 |
| host-b | 2 | 2 |
| peer-b | 2 | 2 |

把桥端状态和同一请求的失败、恢复放在一起，才能支持本例的故障定位。四端计数帮助对照拓扑，不能替代逐包抓包。两个子进程回收后，外层 netns 退出，最终宿主网卡名称集合与实验前相同。

## 5. 用独立 runc bundle 运行最小程序

先分清对象创建和程序执行。OCI bundle 由 `config.json` 与 rootfs 组成，runc 按配置创建、启动进程。[OCI Runtime Specification 1.2.1](https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/runtime.md) 定义了 `created`、`running`、`stopped`，下面按这些状态读回。

rootfs 只放入由随附源码编译的静态 `lab-init`，不从镜像导出文件。配置指定 UID/GID `65534`、空 capabilities、`noNewPrivileges=true`、只读 rootfs，以及独立 PID/mount/UTS/IPC/network/cgroup namespaces。`/proc` 单独挂载 procfs，`/dev` 使用 1 MiB tmpfs。

生命周期命令如下，全部指向本次独立 state root、bundle 和 ID：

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

| 观察 | 实测结果 |
| --- | --- |
| state 顺序 | `created` → `running` → `stopped` |
| 容器内 PID / PPID | `1` / `0` |
| `CapEff` | `0000000000000000` |
| `NoNewPrivs` | `1` |
| 容器 cgroup CPU / memory / pids | `100000 100000` / `134217728` / `32` |
| delete 后 state | `rc=1` |
| 独立 state root 下的 list | 空列表 |

先读到 stopped，仍需 delete，才能完成对象删除。删除后的 state 失败与独立 list 为空共同提供回读。这次验证了最小 rootfs 执行和独立生命周期。脚本随后确认本次 cgroup 为空并删除，state 与 bundle 随唯一工作目录回收。

## 6. containerd 只读版本与接口对照

```bash
containerd --version
ctr version
```

先看 `containerd --version` 对应的二进制，再看 `ctr version` 的 Client 和 Server。本次 daemon、ctr client、server 均为 `1.7.29`，版本接口返回 `rc=0`，runc 为 `1.3.3`。它们区分了运行时组件和接口层，不证明应用生命周期。前一组独立 runc 对象仍由自己的 state root 管理。

## 清理回读

以下为该次实验结束后的清理与保护检查，分别回答接口、挂载、cgroup、目录和有限健康字段是否恢复：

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

回收按对象归属进行：先停止本次子进程，必要时精确 kill/delete 本次 runc 对象，再核对并删除自有 cgroup，确认宿主无相关挂载，最后删除唯一工作目录。若挂载或 cgroup 仍存在，脚本会保留工作目录并返回失败。先按输出核对对象归属与状态，再处理剩余对象。

## 方法与限制

- 公开摘要保留版本、数值和布尔判据，宿主 PID、命名空间 inode 只保留相等关系。网络地址使用实验专用的文档示例网段。脚本在自己的终端运行时会输出本机观察，分享前须审阅输出。
- CPU 对照只覆盖单线程、每组 2 秒的有界样本。配额和计数不能推导权重争抢、多线程尾延迟或业务性能。`memory.max` 与 `pids.max` 已读回，OOM、PID 耗尽和 cgroup v1 原生实验均未执行。
- 本次内核的 whiteout 是 `0:0` 字符设备，其他内核或挂载配置可能采用其他表示。元数据 copy-up、大文件性能和镜像层导出未验证。
- veth 计数也包含 ARP 等协议。桥成员、路由、计数与请求恢复用于拓扑对照，本次未逐包抓包，也不覆盖跨节点路由、CNI、Service、DNS 或 NetworkPolicy。
- runc 只运行由随附源码编译的可信固定程序。本次 `Seccomp=0`，没有 user namespace，未验收不可信负载的安全边界，只适用于隔离教学环境。`exitCode=0` 是程序打印的应用输出，未另采 wait 退出状态。
- containerd 只读版本接口已有实测。containerd 任务、CRI 和 kubelet 调用未在本包中实测。
- 256 MiB 文件总预算由固定小文件、单文件上限和用量回读控制，ext4 普通目录没有该总量的硬容量配额。服务、节点 Ready、有限 HTTP 与接口名称的前后对照通过，未验证全业务端到端。


## 许可与署名

本目录可在源码仓库直接阅读，也可解压下载包后阅读。代码与示例按 [MIT](LICENSE) 提供，原创说明与观察叙述按 [CC BY 4.0](LICENSE-CONTENT) 提供。作者为 hpliStartAgain 与贡献者；外部依据归原作者，详见 [ATTRIBUTION](ATTRIBUTION.md)。

## 线程与内存补充实验

若要继续理解 pids 和内存记账，读[线程数与内存来源](resources.md)。该指南提供独立 `resource-lab.py`、两条逐步观察和完整数值，使用 3 个等待线程、8 MiB 匿名映射及 8 MiB 普通文件作对照。先运行 `python3 resource-lab.py` 阅读预览，再核对独立 Linux、控制器、容量和清理条件。完整 Linux 观察仍在 [observations.json](observations.json)。


## 从机制到可访问容器

若要把各机制连到同一个服务，读 [container.md](container.md)，配套为 [container-lab.py](container-lab.py) 和 [container-init.go](container-init.go)。先按指南编译固定程序，运行 `python3 container-lab.py` 阅读预览，再核对隔离环境、预算和清理条件。八步依次看 Namespace、OverlayFS、OCI/cgroup、veth/bridge、正常请求、桥端口故障、恢复与回收，请求始终由同一固定服务和客户端完成。
