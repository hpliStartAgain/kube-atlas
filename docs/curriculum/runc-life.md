# runc create 和 start 各做了什么？

将 create、start、退出与 delete 分开，避免把一条 CLI 命令当成长驻容器。

从手工容器到容器网络 · 第 2 项 · 预计 23 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/runc-life) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：bundle
- 1：create
- 2：入口
- 3：state
- 4：delete

## 本课问题

创建命令已经返回，用户程序为什么还没有运行，程序退出后又剩下什么？

## 步骤 1：建立起点

先确认状态目录和容器 ID 属于本次实验。

### 操作

```bash
runc --root "$STATE" list --format json
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：[]；STATE 是本次独立 state root，不是服务默认目录。
```

runc 的 --root 是运行时状态目录，bundle/rootfs 是容器文件系统。两者用途不同。独立 state root 防止与其他管理器的容器 ID 混用；不要对 containerd 管理的对象另开 runc 命令进行操作。

</details>

## 步骤 2：只创建

观察运行环境建立与程序入口之间的间隔。

### 先预测

create 返回 0 后，能否认定程序打印了 started？

1. 能，create 已生成初始化进程
2. 不能，尚需 start 并核对输出
3. 不能，必须先等待 stopped
4. 能，state.pid 就是入口执行证据

### 操作

```bash
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" state "$ID"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：status=created。
```

create 完成后已有容器初始化进程和运行环境，用户定义的程序尚未开始。state 的 pid 是宿主视角的初始化进程 PID；本次公开记录省略具体数值。OCI state 不等于工作负载健康探测。

答案：第 2 项。

created 可以已有 init 进程，但用户入口仍受 start 阶段控制。stopped 是退出后的状态，无法作为开始执行的前提；pid 存在也不能替代用户程序的输出。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、cgroup v2、runc 1.3.3，bundle ociVersion=1.2.0。保留状态与资源数值，路径、ID 和命令变量改为教学形式。

</details>

## 步骤 3：启动入口

将状态变化与程序实际运行连起来。

### 操作

```bash
runc --root "$STATE" start "$ID"
runc --root "$STATE" state "$ID"
cat "$INIT_LOG"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：status=running；程序打印 phase=started、pid=1、ppid=0。
```

running 说明入口已启动。pid=1 来自容器内部，state.pid 来自宿主，不能直接拿两个数字相等来验收。需要 NSpid 或 /proc 对应关系。短命程序可能在下一次 state 查询前已退出，采样时序要与日志结合。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、cgroup v2、runc 1.3.3，bundle ociVersion=1.2.0。保留状态与资源数值，路径、ID 和命令变量改为教学形式。

</details>

## 步骤 4：等待退出

识别「进程已结束」与「容器已删除」的差别。

### 操作

```bash
# 固定程序约 3 秒后返回；脚本有界轮询
runc --root "$STATE" state "$ID"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：status=stopped；程序末行 phase=exiting、exitCode=0。
```

stopped 时运行对象仍可查询；delete 才清理运行时保存的对象。本记录中的 exitCode 是程序自行打印，不能替代 wait。runc state 的状态也不提供通用业务成功语义：被信号杀死和正常返回都可能进入 stopped。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、cgroup v2、runc 1.3.3，bundle ociVersion=1.2.0。保留状态与资源数值，路径、ID 和命令变量改为教学形式。

</details>

## 步骤 5：核对清理

让对象回收有独立判据。

### 操作

```bash
runc --root "$STATE" delete "$ID"
runc --root "$STATE" state "$ID"
runc --root "$STATE" list --format json
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：state 返回码=1；list=[]。
```

先停止进程，再删除对象，最后检查独立 state root。本次脚本还核对自有 cgroup 及目录被回收。state 查无对象只能证明该 runtime root 下已无此对象，不能替代挂载、资源组或外部卷的清理检查。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、cgroup v2、runc 1.3.3，bundle ociVersion=1.2.0。保留状态与资源数值，路径、ID 和命令变量改为教学形式。

</details>

## 原理深读

### run 组合了哪些阶段

OCI 标准描述 create、start、kill、delete 等操作及 created/running/stopped 状态。runc run 是 CLI 对常用生命周期的组合，默认前台模式会管理等待与清理；不同选项会改变分离和保留行为。为了观察阶段，本课使用 create/start/delete。runc 是调用低层隔离机制的工具进程，业务程序与 runc CLI 生命周期不同。不能靠 ps 中找不到 runc 判断容器已停止。

### 状态与退出证据

state 的 status 回答容器生命周期阶段，日志回答程序输出了什么，wait 返回值回答进程如何结束，应用请求回答是否完成业务。它们的采样边界不同。脚本打印 exitCode=0 后仍可能在最终返回前遭信号终止；因此打印文本不能当作内核 wait 状态。使用 containerd Task API 时，可以通过 Wait 或退出事件取得退出状态与时间，再关联日志和用户请求。对未知终态不要直接重建同名对象覆盖现场。

### 服务连不上，先重启哪一个进程？

先别重启。打开「复现与实测」里的联网容器综合实验，第 3 步记录了 created，状态中已有 PID，可供后续把 veth 对端放进容器的网络空间。这时还没有收到应用响应。第 4 步接通私有网桥，第 5 步启动程序，才第一次取得 HTTP 200。

第 6 步只关闭桥端口。客户端连接超时，未取得 HTTP 状态。此时 runc 仍报告 running，宿主侧记录的 init PID 与先前一致。第 7 步只把原端口重新打开，客户端又读到同一文件内容。恢复过程中没有调用第二次 runc start。

这个对照能把故障收窄到那一次链路变化。真实值班时，两个容器都能报告自己是 PID 1，长时间内宿主 PID 也可能复用。还要核对容器 ID、启动时刻和观测窗口。只看到 running 或一次请求超时，都不足以决定重启。

## 迁移练习

监控看到 runc CLI 已退出，但尚未取到业务进程终态。下一步先做什么？

1. 按 CLI 退出码判断业务终态
2. 按最后一条 stdout 判断已退出
3. 按 state 目录存在判断仍运行
4. 继续核对 Task 与业务进程

<details>
<summary>展开迁移题答案</summary>

答案：第 4 项。

CLI 返回与业务进程退出是不同事件。stdout 末行可能早于退出，状态目录也可保留 stopped 对象；应核对执行状态与请求，再按需要获取 wait 退出结果。

</details>

## 独立复现与预检

在可丢弃 root Linux 使用随附 Linux 实验包；先阅读 README、固定脚本和程序源码，构建 lab-init。脚本需要 cgroup v2 cpu/memory/pids；依赖不足、已有对象冲突或无法确认回收即停止。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 linux-lab.py
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -o lab-init lab-init.go
sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init
```

预期与验证：公开回放的三个状态依次为 created/running/stopped，删除后独立 list 为空；本地时序和 PID 不要求一致。

## 清理

固定脚本负责自有对象回收；读回 cleanup 的 cgroupAbsent、workAbsent、hostOwnedMounts 和 hostLinksEqual。失败时按回执精确检查本次 ID，保留未确认的目录。

## 关联实测

- [独立 OCI bundle 的 runc 生命周期](observation-linux-runc-life.md)：仅运行随附可信静态程序；未配置 seccomp 或 user namespace，未验收不可信负载的安全边界。程序打印 exitCode=0，未另采集 wait 退出码。
- [运行时的 client/server 版本对照](observation-linux-runtime-versions.md)：未创建 containerd 任务或命名空间，未验证 CRI、kubelet 或应用生命周期。版本一致不等同业务链路验收。
- [从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md)：单样本、一个自建固定服务及固定客户端；三次有界请求都在已验证的私有 netns。仅桥端口 down/up 的单变量对照，没有跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace；非 root、空能力、NNP、只读根与自有 cgroup 不代表已验收不可信负载的完整隔离。connected 表示本程序取得 HTTP 响应；httpStatus=0 表示未收到 HTTP 状态。未独立采集服务进程 wait 退出码。

## 来源

现场实测：状态序列与 delete 回读来自公开 Linux 实测；run 组合、wait 及异常分支按规范与固定版本源码解释。程序打印退出值与独立 wait 证据分别说明。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；cgroup v2；runc 1.3.3；containerd 1.7.29。

- [opencontainers/runtime-spec v1.2.1: runtime.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/runtime.md>)
- [opencontainers/runc v1.3.3: README.md](<https://raw.githubusercontent.com/opencontainers/runc/v1.3.3/README.md>)
- [containerd/containerd v1.7.29: task.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/task.go>)

## 关联课程与演练

- [oci-bundle](oci-bundle.md)
- [shim-task](shim-task.md)
- [signals](signals.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
