# 谁收到停止信号，谁回收子进程？

沿 exec、nsenter、PID 1 和 wait 的证据解释退出；把应用优雅退出与 Pod 终止流程分开。

从进程到文件系统 · 第 3 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/signals) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 启动脚本 | 信号先到达哪个进程 |
| 应用 PID 1 | 是否登记信号处理 |
| 业务子进程 | 业务收到什么信号 |
| wait 回收 | 退出状态由谁消费 |
| 运行时 | 谁记录最终退出状态 |

## 本课问题

进程叫 sleep 就一定会响应 SIGTERM 吗？

## 步骤 1：比较启动脚本和 exec 后的身份

先分清替换程序与创建进程。

### 先预测

shell 的 PID 为 1，另有一个仍存活的后台子进程。shell 最后执行 exec /app 且成功；此刻哪组身份关系成立？

1. 应用 PID=1；后台子进程 PPID=1
2. 应用 PID 改变；后台子进程交给外层 init
3. 应用 PID=1；exec 已回收后台子进程状态

### 操作

```bash
# 历史实验子空间内
/bin/bash -c 'hostname atlas-init; exec sleep 300'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
替换主机名后的历史摘录：
PID PPID CMD
1   0    sleep 300
```

execve 替换程序映像，保留 PID；此前执行 hostname 的短子进程已经退出。样本能支持 sleep 保持 PID 1，不能证明它负责转发信号或回收未来所有子进程。长 sleep 仅回放，复现用下方有界子进程。

答案：第 1 项。

execve 替换当前进程映像，保留 PID 与现有父子关系，所以后台任务仍以 PID 1 为父。改变 PID 需要创建另一个进程，不是这次成功 exec 的效果。exec 也不代替 wait；题设中后台任务仍活着，更没有退出状态可回收。应用接下来如何接收信号、管理这些子进程，需要自己的实现。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 2：进入既有空间后检查 PPID

识别 PPID=0 的可见性原因。

### 操作

```bash
# P 必须是本次自建隔离 init 的外层 PID；历史片段
nsenter -t "$P" -u -p -m /bin/bash -c 'echo "my_pid=$$"; ps -ef'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
my_pid=3
PID PPID CMD
1   0    sleep 300
3   0    /bin/bash -c ...
6   3    ps -ef
```

PID 3 的真实父进程仍在外层空间，在当前 procfs 基准中不可表示，因而 PPID 显示 0。0 不是一个可查找的普通用户进程。进入几个 Namespace 只展示 setns/fork 思路，不能代替容器 exec 的凭据、根目录和会话配置。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 3：先看 SIGTERM，再解释强制退出

对照同一自建 init 的两次状态观察。

### 操作

```bash
# 仅回放旧笔记；信号对象是该实验自建 PID 1
kill -TERM "$P"
ps -p "$P" -o pid,ppid,stat,cmd
# 随后由祖先 PID 空间发 SIGKILL，并 wait 本次启动器
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
SIGTERM 后：sleep 300 仍在
祖先空间 SIGKILL 后：该实验进程消失
```

这个 sleep 没有安装 SIGTERM handler，又是新空间 init，具有特殊信号语义。不能推广成所有 PID 1 都忽略 TERM：显式 handler 是反例。也不能凭进程消失判断它做了业务清理，需要 wait 状态和应用清理证据。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 4：把僵尸状态和仍在运行业务分开

说明退出不等于资源与状态已被父进程回收。

### 操作

```bash
# 对自己有权观察的实验子进程
ps -o pid,ppid,stat,comm -p "$P"
grep -E '^(State|PPid|SigCgt|SigIgn):' "/proc/$P/status"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学对照：State: Z (zombie)
PPid: <living-parent>
SigCgt/SigIgn 为十六进制信号位图
```

Z 表示任务已退出但父进程还未 wait 消费状态，不是正在执行的业务线程。SigCgt 可辅助识别已捕获信号，但不能证明 handler 能及时完成清理。合适的 init/subreaper 需转发目标信号并循环回收子进程，不能只靠 exec 完成两项职责。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 步骤 5：映射到 Pod 的停止时间线

避免把 pause 与每个业务容器的 PID 1 混同。

### 操作

```bash
# 教学只读：在有权读取的集群，POD/NS 取自实验对象
kubectl -n "$NS" get pod "$POD" -o jsonpath='{.spec.shareProcessNamespace}{"\n"}{.spec.terminationGracePeriodSeconds}{"\n"}'
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学配置：shareProcessNamespace=false
terminationGracePeriodSeconds=30
```

默认业务容器通常有各自的 PID 空间；显式共享进程空间后，sandbox 的 init 才是共享空间 PID 1。Kubelet 终止流程涉及钩子、停止信号和宽限期，到期可强制终止；配置的停止信号及版本特性会影响具体行为。延长时间只能帮助有清理逻辑的程序完成，不能修补缺失的转发或 wait。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 原理深读

### 信号语义需要目标和发送者两个坐标

PID Namespace init 对信号有特殊保护，普通可终止信号通常要求它显式安装 handler；祖先 PID 空间发来的 SIGKILL/SIGSTOP 有特例。execve 不创建新 PID，而且会重置大部分已捕获信号的处置，因此 shell 曾经设置的 trap 不能简单当作 exec 后应用的 handler。

反例是自己安装 TERM handler 的应用 PID 1 可以优雅结束，而没有 handler 的 sleep PID 1 在旧样本中没有退出。排障需确认运行中的可执行程序、PID 空间、信号目标、handler 和实际时间线。仅看到运行时已发送停止请求，不代表应用收到了合适信号或完成了清理。

### wait 与停止业务是两个完成条件

退出子进程的状态由父进程 wait/waitpid 消费；孤儿会重新归属适当的 subreaper 或空间 init。一个只启动业务却从不回收子进程的 PID 1 会累积僵尸记录。回收不会恢复已经退出的业务，它只是完成进程生命周期。

Pod 的 sandbox 为多个隔离对象提供生命周期锚点；默认不能把 pause 当成所有业务进程的共同 PID 1。迁移时先看 shareProcessNamespace，再沿容器主进程、包装 shell、子进程和运行时状态定位。应用退出、运行时记录退出、Pod 对象终止是不同层的事实。

## 迁移练习

包装进程仍存活。它收到 TERM 后业务子进程继续工作；已退出的另一个子进程呈 Z，PPid 仍指向包装进程。哪种职责安排能同时处理这两条证据？

1. 包装进程转发 TERM；子进程状态交给运行时回收
2. 包装进程转发 TERM，并循环 wait 回收子进程
3. 包装进程等待业务自然退出，再统一回收退出状态

<details>
<summary>展开迁移题答案</summary>

答案：第 2 项。

仍在工作的业务需要停止信号传递，Z 子进程需要它仍存活的父进程 wait 消费退出状态；两项职责都要落实。仅转发并把回收交给运行时，不能解释为何这个活父进程不回收自己的子进程；subreaper 接管通常涉及后续重新归属。只等业务自然退出可以回收状态，却不能促使当前业务响应本次 TERM。改动后还需验证业务清理与退出状态。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

停止业务和回收退出状态，缺的是哪一环？

Linux，存活包装父进程已捕获 TERM。业务只在收到 TERM 后退出，另有已退出的直属子进程。无其他回收者，等待处理完成后观察。

| 组别 | 转发停止信号 | 回收直属子进程 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 不转发 | 不回收 | 业务继续，僵尸记录保留 | 包装进程捕获了 TERM，但业务未收到。已退出子进程的状态也未被父进程消费，两个现象可以同时出现。 | 按父子 PID 对照信号发送记录与 Z 状态，确认父进程仍存活。 |
| B | 不转发 | 循环回收 | 业务继续，旧僵尸消失 | 回收解决已退出子进程的状态，不替业务接收停止信号。业务继续运行与已有僵尸被回收并不矛盾。 | 核对被回收子进程的退出状态，并单独检查业务是否收到 TERM。 |
| C | 转发 | 不回收 | 业务退出，退出状态待回收 | TERM 到达业务使其退出。父进程不回收时，旧子进程及新退出任务的状态仍可能保留。 | 对照业务退出时刻、父进程身份与未消费的子进程退出状态。 |
| D | 转发 | 循环回收 | 业务退出，子进程状态已回收 | 信号传递与循环回收各完成一项职责。这仍不证明应用的业务数据清理已经完成。 | 分别核对停止信号、父进程取得的退出状态与应用清理结果。 |

</details>

## 独立复现与预检

普通 Linux、Python 3。只对自己创建的子进程发 TERM；子进程最多存活 3 秒，父进程有 4 秒等待上限。这个对照验证普通进程 handler，不新建 PID Namespace。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import subprocess,sys
code="import signal,time; signal.signal(signal.SIGTERM,lambda s,f:exit(0)); print('ready',flush=True); time.sleep(3)"
p=subprocess.Popen([sys.executable,"-c",code],stdout=subprocess.PIPE,text=True)
try:
 print(p.stdout.readline().strip()); p.terminate(); print("wait",p.wait(timeout=4))
finally:
 if p.poll() is None: p.kill()
 p.wait(timeout=2)
PY
```

预期与验证：ready 后发送 TERM，正常路径 wait=0；若子进程提前失败，应记录错误，不能当作 handler 验证成功。对照旧笔记中无 handler 的 PID 1，解释两个条件如何改变结果。

## 清理

finally 只回收本次 Popen 子进程并 wait；无持久文件。不要把命令中的对象替换为宿主 PID 1、现用容器或不明进程。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

笔记实测：exec/nsenter 与 TERM/KILL 对照来自历史第 9 步。僵尸、Pod 时间线为教学推演，普通子进程 handler 实验未作为本轮实测。

事实日期：2026-12-14

适用环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1

- [PID init 信号与父进程语义](<https://man7.org/linux/man-pages/man7/pid_namespaces.7.html>)
- [waitpid 状态回收](<https://man7.org/linux/man-pages/man2/waitpid.2.html>)
- [Pod 终止流程](<https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination-flow>)
- [Pod 共享进程空间](<https://kubernetes.io/docs/tasks/configure-pod-container/share-process-namespace/>)

## 关联课程与演练

- [pid-proc](pid-proc.md)
- [pids-limit](pids-limit.md)
- [capabilities](capabilities.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
