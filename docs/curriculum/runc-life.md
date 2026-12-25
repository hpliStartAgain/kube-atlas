<a id="runc-create-和-start-各做了什么"></a>

# create 之后，程序启动了吗？

created、running、stopped、删除，一个状态一个状态地查，看 runc 命令和业务进程各自在什么时候结束。

## 本课问题

runc create 返回 0 了，/lab-init 是不是已经在跑？它退出以后，还剩哪些东西要收？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/runc-life) · 约 23 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1建立起点"></a>

## 步骤 1：先圈定这次实验的对象

先看独立状态目录里有哪些对象，要操作的容器 ID 得是本次实验自己的。

### 操作

```bash
runc --root "$STATE" list --format json
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：[]；STATE 是本次独立 state root，不是服务默认目录。
```

list 返回空数组，这个 state root 是本次独立建的，不是哪个服务的默认目录。

--root 指的是 runc 存运行时状态的地方，bundle/rootfs 才是容器要用的文件系统。state root 单独放，就不会和别的管理器撞上同一个容器 ID。碰到 containerd 管着的对象，别自己拿 runc 去动它。

</details>

<a id="步骤-2只创建"></a>

## 步骤 2：create，然后读状态

把 create 返回之后的状态单独记下来，后面再和程序日志对。

### 先预测

create 返回 0，这时候能说用户程序已经打印过 started 了吗？

1. 能，初始化进程已经生成了
2. 不能，还得 start 再看程序输出
3. 不能，得先等容器进入 stopped
4. 能，state.pid 证明入口已经执行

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

状态是 created。这时候容器的初始化进程和运行环境都建好了，你指定的程序还没开始跑。state.pid 是宿主视角下初始化进程的 PID，公开记录里把具体数字省掉了。

created 回答的是生命周期走到了哪一步，负载健不健康，它管不着。

答案：第 2 项。

init 进程有了，和用户入口开始执行之间，还隔着一个 start。

选「能」的两项，都是把 PID 存在当成了程序在跑，可 created 阶段有 PID 的是运行时的初始化进程。stopped 是进程退出之后的事，不是启动的前提。想知道程序做了什么，PID 之外还得看它的实际输出。

证据说明：Linux 实测的 created 状态节选；具体宿主 PID 未公开。

</details>

<a id="步骤-3启动入口"></a>

## 步骤 3：start 以后，日志和 PID 对着看

入口执行的日志和运行时状态放在一起看，别光凭一个 PID 判断有没有启动。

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

state 报 running，日志也打出了 phase=started。

程序里看到的 pid=1 是容器视角，state.pid 是宿主视角，拿两个数比相不相等没有意义，确认身份要靠 NSpid 或 /proc 的对应关系。短命的程序还可能在下一次 state 查询之前就退了，所以状态和日志要按采样的先后一起读。

证据说明：Linux 实测节选，将 running 状态与程序启动输出对照。容器内 PID 与宿主 PID 使用不同视角。

</details>

<a id="步骤-4等待退出"></a>

## 步骤 4：进程退出以后，再查一次

看 stopped 的时候还剩什么，再判断回收做完没有。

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

状态是 stopped，程序最后一行打的是 phase=exiting、exitCode=0。stopped 的对象还查得到，运行时存着的东西要等 delete 才清。

这个 exitCode=0 是程序自己往标准输出打的，没另外采 wait 的结果。正常返回、被信号杀掉，都会进 stopped。想知道进程是怎么结束的，取 wait 的退出状态，再结合日志和应用请求去看结果。

证据说明：Linux 实测的 stopped 状态与程序退出前输出；打印值不是独立 wait 结果。

</details>

<a id="步骤-5核对清理"></a>

## 步骤 5：删掉以后，还剩什么

用删除后的查询结果验收对象回收，再看挂载和资源有没有留下。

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

delete 之后 state 返回 1，list 是空的。本次脚本还查了自有的 cgroup 和目录都已回收。

state 查不到，只说明这个 runtime root 下没有这个对象了。挂载、资源组、外部卷，都还得分别看。

证据说明：Linux 实测的删除后查询：state 返回码和独立 list 只覆盖本次 state root。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="run-组合了哪些阶段"></a>

### run 返回了，容器不一定退了

OCI 标准分别描述了 create、start、kill、delete 这些操作，以及 created、running、stopped 这些状态。runc run 把常用的几步合成一条命令，默认前台模式会替你管等待和清理，换了选项，分离和保留的行为也跟着变。本课拆成 create、start、delete，就是为了把每个阶段单独看清楚。

runc CLI 是一个调用底层隔离机制的工具进程，业务进程有自己的生命周期。ps 里找不到 runc，容器照样可能还在跑。

<a id="状态与退出证据"></a>

### 进程是怎么退出的，看哪条证据

先按问题挑证据。生命周期阶段看 state.status，程序输出看日志，进程怎么结束看 wait 的返回值，业务做没做完看应用请求。它们采样的时刻不同，意思也不同。

程序就算先打了 exitCode=0，也可能在真正返回前被信号杀掉，所以这行文本顶替不了内核的 wait 状态。用 containerd Task API 管任务时，可以用 Wait 或退出事件拿到状态和时间，再去关联日志和用户请求。终态还没弄清楚时，别拿同名对象重建，把现场盖掉。

<a id="服务连不上先重启哪一个进程"></a>

### 请求超时，先看进程变没变

打开「复现实验」里的「把文件层、进程和私有网络接起来」（linux-container-stack）。第 3 步记了 created，第 4 步的命令用容器的宿主 PID，把 veth 的对端放进它的网络空间，接上私有网桥。第 5 步启动程序以后，才第一次拿到 HTTP 200。

第 6 步只把桥端口关掉，客户端随即连接超时，一个 HTTP 状态都没拿到。同一时间 runc 还报 running，宿主侧记的 init PID 也和之前一样。第 7 步把原端口重新打开，又读到了同一份文件内容，中间没有第二次 runc start。

这次对照里，失败范围可以收窄到那一次网络变化。真实值班时还得防着认错进程，不同容器都可能报自己是 PID 1，宿主 PID 隔久了也可能被复用。把容器 ID、启动时刻和观测窗口一起对上，再决定要不要重启。一次 running、一次请求超时，都不够下结论。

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

监控发现 runc CLI 已经退出了，业务进程的终态还没拿到。先查哪一项？

1. 用 CLI 退出码判定业务终态
2. 用最后一条 stdout 判定进程已退出
3. 用 state 目录是否存在判定仍在运行
4. 继续查 Task 和业务进程的状态

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

CLI 返回和业务进程退出不是一件事，接着查 Task 和业务进程本身。

另外三项都是拿一个看得见的痕迹去顶替终态。CLI 退出码说的是 CLI 自己，最后一行 stdout 可能早于真正退出，state 目录里也可能还躺着一个 stopped 的对象。先看执行状态和请求表现，要退出结果时再去取 wait 的证据。

</details>

## 独立复现与预检

在可以丢的 Linux 环境里用随附实验包，以 root 运行。先读 README、固定脚本和程序源码，再构建 lab-init。脚本要求 cgroup v2 已经提供 cpu、memory、pids。依赖不够、和已有对象冲突、或者没法确定回收干净，就停。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 linux-lab.py
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -o lab-init lab-init.go
sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init
```

预期与验证：公开回放依次记下 created、running、stopped，删除后独立 list 为空。本地的 PID 和状态采样的先后可能不一样。


## 清理

固定脚本回收本次自己的对象。结束后读 cleanup 里的 cgroupAbsent、workAbsent、hostOwnedMounts 和 hostLinksEqual。回收失败的话，按回执里本次的 ID 精确去查，还没确认安全的目录先留着。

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

- [没有镜像，只有一个程序，能让 runc 跑起来吗？](oci-bundle.md)
- [容器配置查得到，Task 列表里却没有它](shim-task.md)
- [TERM 发出去了，进程怎么还在？](signals.md)

上一篇：[没有镜像，只有一个程序，能让 runc 跑起来吗？](oci-bundle.md) · 下一篇：[容器配置查得到，Task 列表里却没有它](shim-task.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
