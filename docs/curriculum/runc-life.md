<a id="runc-create-和-start-各做了什么"></a>

# create 之后，程序启动了吗？

依次查 created、running、stopped 和删除结果，看清 runc 命令与业务进程各自在什么时候结束。

## 本课问题

runc create 返回 0，能确认 /lab-init 已经执行了吗？它退出后，还要回收哪些对象？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/runc-life) · 约 23 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1建立起点"></a>

## 步骤 1：确认这次实验的对象范围

先看独立状态目录中有哪些对象，确认待操作的容器 ID 属于本次实验。

### 操作

```bash
runc --root "$STATE" list --format json
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：[]；STATE 是本次独立 state root，不是服务默认目录。
```

--root 指定 runc 保存运行时状态的位置，bundle/rootfs 则是容器要使用的文件系统。把 state root 单独放置，可以避免与其他管理器混用容器 ID。遇到 containerd 管理的对象，不要再自行用 runc 操作它。

</details>

<a id="步骤-2只创建"></a>

## 步骤 2：执行 create，再读状态

把 create 返回后的状态单独记下来，后面再与程序日志对照。

### 先预测

create 返回 0，此时能认定用户程序已经打印 started 吗？

1. 能，初始化进程已经生成
2. 不能，还要 start 并检查程序输出
3. 不能，要先等容器进入 stopped
4. 能，state.pid 已经证明入口执行

### 操作

```bash
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" state "$ID"
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：status=created。
```

created 时，容器初始化进程和运行环境已经建立，用户指定的程序还没有开始。state.pid 给的是宿主视角的初始化进程 PID，公开记录省略了具体数字。这个状态回答生命周期到了哪一步，还不能回答工作负载是否健康。

答案：第 2 项。

init 进程存在与用户入口开始执行之间，还隔着 start。stopped 属于进程退出后的阶段，不是启动的前提。要判断程序做了什么，PID 之外还得看实际输出。

证据说明：Linux 实测的 created 状态节选；具体宿主 PID 未公开。

</details>

<a id="步骤-3启动入口"></a>

## 步骤 3：启动后对照日志与 PID

把入口执行的日志与运行时状态放在一起看，避免单凭一个 PID 判断启动结果。

### 操作

```bash
runc --root "$STATE" start "$ID"
runc --root "$STATE" state "$ID"
cat "$INIT_LOG"
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：status=running；程序打印 phase=started、pid=1、ppid=0。
```

此时 state 报告 running，日志也打印了 phase=started。程序里的 pid=1 属于容器视角，state.pid 属于宿主视角，不能靠两个数字相等来确认身份，需要查 NSpid 或 /proc 对应关系。短命程序还可能在下一次 state 查询前退出，所以状态与日志要按采样时序一起读。

证据说明：Linux 实测节选，将 running 状态与程序启动输出对照。容器内 PID 与宿主 PID 使用不同视角。

</details>

<a id="步骤-4等待退出"></a>

## 步骤 4：进程退出后再查一次

看 stopped 时还剩什么，再判断是否已经完成回收。

### 操作

```bash
# 固定程序约 3 秒后返回；脚本有界轮询
runc --root "$STATE" state "$ID"
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：status=stopped；程序末行 phase=exiting、exitCode=0。
```

stopped 对象仍能查询，运行时保存的对象要等 delete 才清理。这里的 exitCode=0 是程序自己打印的标准输出，没有另采 wait 结果。正常返回和被信号终止都可能进入 stopped。要判断进程如何结束，应取 wait 退出状态，再结合日志和应用请求核对运行结果。

证据说明：Linux 实测的 stopped 状态与程序退出前输出；打印值不是独立 wait 结果。

</details>

<a id="步骤-5核对清理"></a>

## 步骤 5：删除后检查剩余对象

用删除后的查询结果验收对象回收，再检查挂载与资源有没有留下。

### 操作

```bash
runc --root "$STATE" delete "$ID"
runc --root "$STATE" state "$ID"
runc --root "$STATE" list --format json
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：state 返回码=1；list=[]。
```

进程停下后删除对象，再从独立 state root 查询。本次脚本还检查了自有 cgroup 和目录的回收。state 查不到对象，只证明这个 runtime root 下没有该对象，挂载、资源组和外部卷仍要分别确认。

证据说明：Linux 实测的删除后查询：state 返回码和独立 list 只覆盖本次 state root。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="run-组合了哪些阶段"></a>

### 为什么 run 返回与容器退出要分开看

OCI 标准分别描述 create、start、kill、delete 等操作，以及 created/running/stopped 状态。runc run 把常用阶段组合成一条 CLI 命令，默认前台模式会管理等待与清理，选项不同，分离和保留行为也会变化。本课拆成 create/start/delete，就是为了把这些阶段逐个看清。runc CLI 是调用底层隔离机制的工具进程，业务进程有自己的生命周期。在 ps 中找不到 runc，不能直接认定容器停止了。

<a id="状态与退出证据"></a>

### 哪条证据能回答进程怎么退出

先按问题选证据：state.status 查生命周期阶段，日志查程序输出，wait 返回值查进程如何结束，应用请求查业务是否完成。它们的采样时刻和含义不同。程序即使先打印 exitCode=0，也可能在真正返回前被信号终止，因此这行文本不能替代内核 wait 状态。通过 containerd Task API 管理任务时，可以用 Wait 或退出事件取得状态与时间，再关联日志和用户请求。终态还不清楚时，不要用同名对象重建覆盖现场。

<a id="服务连不上先重启哪一个进程"></a>

### 请求超时，先看看进程有没有变

打开「复现实验」中的「把文件层、进程和私有网络接起来」（linux-container-stack）。第 3 步记录 created，第 4 步的命令使用容器的宿主 PID，把 veth 对端放入它的网络空间并接通私有网桥。第 5 步启动程序后，才首次取得 HTTP 200。

第 6 步只关闭桥端口，客户端随后连接超时，没有取得 HTTP 状态。同期 runc 仍报告 running，宿主侧记录的 init PID 也与先前一致。第 7 步重新打开原端口，就又能读到同一文件内容，期间没有第二次调用 runc start。

在这次对照中，可以把失败范围收窄到那一次网络变化。真实值班还得防止认错进程：不同容器都可能报告 PID 1，宿主 PID 也可能在较长时间内被复用。把容器 ID、启动时刻和观测窗口一起核对，再决定是否重启。一次 running 或一次请求超时，都还不够。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- bundle
- create
- 入口
- state
- delete

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

监控发现 runc CLI 已退出，业务进程的终态还没拿到。先查哪一项？

1. 用 CLI 退出码判定业务终态
2. 用最后一条 stdout 判定进程已退出
3. 用 state 目录是否存在判定仍在运行
4. 继续查询 Task 与业务进程状态

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

CLI 返回和业务进程退出不是同一事件。最后一行 stdout 可能早于真正退出，state 目录里也可能留着 stopped 对象。先核对执行状态与请求表现，需要退出结果时再取 wait 证据。

</details>

## 独立复现与预检

在可丢弃的 Linux 环境中使用随附实验包，以 root 权限运行。先读 README、固定脚本和程序源码，再构建 lab-init。脚本要求 cgroup v2 已提供 cpu/memory/pids。依赖不足、已有对象冲突，或无法确认回收时，停止实验。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 linux-lab.py
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -o lab-init lab-init.go
sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init
```

预期与验证：公开回放依次记录 created/running/stopped，删除后独立 list 为空。本地 PID 和状态采样时序可以不同。


## 清理

固定脚本回收本次自有对象。结束后读回 cleanup 中的 cgroupAbsent、workAbsent、hostOwnedMounts 和 hostLinksEqual。若回收失败，按回执中的本次 ID 精确检查，尚未确认安全的目录先保留。

## 关联实测

- [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)：只运行随附的可信静态程序。实验未配置 seccomp 或 user namespace，也未验收不可信负载的安全边界。exitCode=0 来自程序打印，未另采集 wait 退出码。
- [版本命令分别问到了谁](observation-linux-runtime-versions.md)：本组未创建 containerd 任务或命名空间，也未验证 CRI、kubelet 与应用生命周期。客户端和服务端版本一致，只能用于版本与接口对照。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：created/running/stopped 序列和 delete 后的查询结果采自 2026-12-15 的公开 Linux 实测，bundle 的 ociVersion=1.2.0，环境版本见下方记录。状态与资源数值保留，路径、ID 和命令变量使用教学形式。run 的组合行为、wait 和异常分支依据规范与固定版本源码解释。应用打印的退出值与独立 wait 结果分别判断。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；cgroup v2；runc 1.3.3；containerd 1.7.29。

- [opencontainers/runtime-spec v1.2.1: runtime.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/runtime.md>)
- [opencontainers/runc v1.3.3: README.md](<https://raw.githubusercontent.com/opencontainers/runc/v1.3.3/README.md>)
- [containerd/containerd v1.7.29: task.go](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/task.go>)

</details>

## 关联课程与演练

- [从一个程序装出 OCI Bundle](oci-bundle.md)
- [沿 Task PID 找到父 shim](shim-task.md)
- [TERM 发出之后，进程为什么还在？](signals.md)

上一篇：[从一个程序装出 OCI Bundle](oci-bundle.md) · 下一篇：[沿 Task PID 找到父 shim](shim-task.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
