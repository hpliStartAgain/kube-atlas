<a id="谁收到停止信号谁回收子进程"></a>

# TERM 发出之后，进程为什么还在？

应用由包装 shell 启动，停止信号可能先到包装进程。沿进程身份、信号位图和 Pod 配置，核对业务收到什么、已退出子进程由谁 wait。

## 本课问题

同样运行 sleep，成为 PID 1 后，收到 SIGTERM 还会按普通进程的方式退出吗？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/signals) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1比较启动脚本和-exec-后的身份"></a>

## 步骤 1：先看 exec 有没有换掉 PID

停止信号最终要发给具体进程。先分清启动脚本是创建了新进程，还是用应用替换了自己。

### 先预测

shell 当前是 PID 1，还有一个存活的后台子进程。shell 最后执行 exec /app 并成功。就在替换完成时，哪组身份关系成立？

1. 应用 PID 为 1，后台子进程的 PPID 为 1
2. 应用 PID 改变，后台子进程归外层 init
3. 应用 PID 为 1，后台子进程状态已由 exec 回收

### 操作

```bash
# 历史实验子空间内
/bin/bash -c 'hostname atlas-init; exec sleep 300'
```

<details>
<summary>看输出与解释</summary>

```text
替换主机名后的历史摘录：
PID PPID CMD
1   0    sleep 300
```

表里的 sleep 是 PID 1，PPID 为 0。execve 替换程序映像并保留 PID，先前执行 hostname 的短子进程已经退出。

这次身份对照没有检查信号转发或后续子进程回收，需继续看这两项职责。300 秒 sleep 只用于回放，文末练习使用有存活时限的普通子进程。

答案：第 1 项。

execve 替换当前程序映像，保留 PID 与已有父子关系，所以后台任务的父进程仍是 PID 1。改变 PID 需要另建进程，不是成功 exec 的效果。后台任务此刻仍存活，尚无退出状态可回收，exec 也不执行 wait。后续接收信号与管理子进程，要看应用自己的实现。

证据说明：2026-12-14，Linux 4.9 的 exec 身份实录，仅展示替换后的 PID/PPID。

</details>

<a id="步骤-2进入既有空间后检查-ppid"></a>

## 步骤 2：进入空间后核对 PPID

进入既有 PID 空间后，核对父进程是否仍能在当前视图中表示。

### 操作

```bash
# P 必须是本次自建隔离 init 的外层 PID；历史片段
nsenter -t "$P" -u -p -m /bin/bash -c 'echo "my_pid=$$"; ps -ef'
```

<details>
<summary>看输出与解释</summary>

```text
my_pid=3
PID PPID CMD
1   0    sleep 300
3   0    /bin/bash -c ...
6   3    ps -ef
```

PID 3 的 bash 有真实父进程，只是父进程仍在外层空间，当前 procfs 的编号基准无法表示它，因此显示 PPID=0。这里的 0 不是一个可以继续查询的普通用户进程。PID 6 的 ps 则能看到父进程 3。

这段 nsenter 展示了进入几个 Namespace 时的 setns/fork 思路。容器 exec 还需要配置凭据、根目录和会话，不能用这个片段替代。

证据说明：同次实验的 nsenter 列表，父子 PID 已按关系脱敏。

</details>

<a id="步骤-3先看-sigterm再解释强制退出"></a>

## 步骤 3：对照 TERM 与强制退出

程序身份已经核对，再看同一个自建 init 收到两种信号后的状态，避免只凭命令名预测退出。

### 操作

```bash
# 仅回放旧笔记；信号对象是该实验自建 PID 1
kill -TERM "$P"
ps -p "$P" -o pid,ppid,stat,cmd
# 随后由祖先 PID 空间发 SIGKILL，并 wait 本次启动器
```

<details>
<summary>看输出与解释</summary>

```text
SIGTERM 后：sleep 300 仍在
祖先空间 SIGKILL 后：该实验进程消失
```

历史样本中，TERM 之后 sleep 300 仍在，祖先 PID 空间发来 SIGKILL 后进程消失。这个 sleep 没有安装 SIGTERM handler，又是新空间的 init，适用特殊信号语义。

显式安装 handler 的应用 PID 1 可以有不同结果，不能推广成所有 PID 1 都忽略 TERM。进程消失也不证明业务清理完成，还要读 wait 状态并检查应用清理证据。

证据说明：同一自建 PID 1 的 TERM/KILL 对照，未采业务清理结果。

</details>

<a id="步骤-4把僵尸状态和仍在运行业务分开"></a>

## 步骤 4：从 Z 状态追到 wait

有的子进程还在工作，有的已经退出却留着记录。先用状态把这两种情况分开。

### 操作

```bash
# 对自己有权观察的实验子进程
ps -o pid,ppid,stat,comm -p "$P"
grep -E '^(State|PPid|SigCgt|SigIgn):' "/proc/$P/status"
```

<details>
<summary>看输出与解释</summary>

```text
教学对照：State: Z (zombie)
PPid: <living-parent>
SigCgt/SigIgn 为十六进制信号位图
```

教学输出里的 Z 表示任务已退出，父进程尚未通过 wait 消费退出状态。它不是仍在执行的业务线程。SigCgt/SigIgn 是十六进制信号位图，SigCgt 能辅助检查哪些信号被捕获，但不能证明 handler 会及时完成清理。

合适的 init/subreaper 需要转发目标信号，也需要循环回收子进程。exec 本身不能完成这两项职责。

证据说明：教学状态示例，用于解释 Z 与信号位图。

</details>

<a id="步骤-5映射到-pod-的停止时间线"></a>

## 步骤 5：再看 Pod 如何停止

把进程层的观察带到 Pod，先核对是否共享进程空间，再判断哪个进程承担 PID 1 的职责。

### 操作

```bash
# 教学只读：在有权读取的集群，POD/NS 取自实验对象
kubectl -n "$NS" get pod "$POD" -o jsonpath='{.spec.shareProcessNamespace}{"\n"}{.spec.terminationGracePeriodSeconds}{"\n"}'
```

<details>
<summary>看输出与解释</summary>

```text
教学配置：shareProcessNamespace=false
terminationGracePeriodSeconds=30
```

示例配置为 shareProcessNamespace=false，宽限期为 30 秒。默认情况下，业务容器通常各有 PID 空间。显式启用进程空间共享后，sandbox 的 init 才是共享空间中的 PID 1。

Kubelet 终止 Pod 时涉及钩子、停止信号和宽限期，到期可以强制终止。具体停止信号和版本特性也会影响行为。延长宽限期能给已有清理逻辑更多时间，却不能补上缺失的信号转发或 wait。

证据说明：教学 Pod 配置，停止流程需按实际版本与停止信号核对。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="信号语义需要目标和发送者两个坐标"></a>

### 查信号时，发送者的空间也有关系

旧样本中的 sleep PID 1 没有因 TERM 退出，不能只用 sleep 的常规行为解释。PID Namespace init 有特殊保护，普通可终止信号通常需要它显式安装 handler。祖先 PID 空间发来的 SIGKILL/SIGSTOP 则有特例。因此排查信号要同时定位目标和发送者所在的空间。

再看 execve：它不创建新 PID，还会重置大部分已捕获信号的处置。shell 以前设置过 trap，不代表 exec 后应用也有相应 handler。

反例是自己安装 TERM handler 的应用 PID 1，它可以优雅结束。核对时应查当前可执行程序、PID 空间、信号目标、handler 和实际发生时间。运行时记录了停止请求，只能证明请求已发起，不能代替应用收到合适信号、完成清理的证据。

<a id="wait-与停止业务是两个完成条件"></a>

### 业务退出之后，还有退出状态要收

子进程退出后，状态由父进程通过 wait/waitpid 消费。孤儿会重新归属适当的 subreaper 或空间 init。如果 PID 1 只启动业务、从不回收子进程，僵尸记录就可能累积。wait 完成的是进程生命周期，不会让已经退出的业务恢复运行。

Pod 的 sandbox 为多个隔离对象提供生命周期锚点，但默认不能把 pause 当作所有业务进程共同的 PID 1。先读 shareProcessNamespace，再沿容器主进程、包装 shell、子进程和运行时状态核对。

应用退出、运行时记录退出、Pod 对象终止，属于不同层的事实。一个层面的完成，不能代替其他层面的结果。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 启动脚本 | TERM 最先到哪个进程 |
| 应用 PID 1 | 是否安装了信号处理 |
| 业务子进程 | 业务实际收到什么信号 |
| wait 回收 | 哪个父进程调用 wait |
| 运行时 | 最终退出状态由谁记录 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

包装进程还活着，收到 TERM 后业务子进程继续工作。另一个已退出子进程的状态是 Z，PPid 仍指向包装进程。怎样安排职责，才能处理这两个现象？

1. 包装进程转发 TERM，由运行时回收子进程状态
2. 包装进程转发 TERM，并循环 wait 回收子进程
3. 包装进程等待业务自然退出，再回收退出状态

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

业务仍在工作，需要把停止信号传给它。Z 子进程已经退出，需要仍存活的父进程 wait 消费状态。这是两项职责。仅转发信号、把回收留给运行时，不能解决当前活父进程不回收自己子进程的问题，subreaper 接管通常还涉及后续重新归属。只等待自然退出可以回收状态，却不会促使业务响应这次 TERM。改动后仍需分别检查业务清理和退出状态。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

包装进程收到 TERM 后，业务和退出状态各会怎样？

在 Linux 中，存活的包装父进程已经捕获 TERM。业务只有收到 TERM 才退出，另有一个已退出的直属子进程。没有其他回收者，观察发生在等待处理完成后。

| 组别 | 转发停止信号 | 回收直属子进程 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 不转发 | 不回收 | 业务仍运行，僵尸记录仍在 | TERM 到了包装进程，还没到业务。父进程也没有消费已退出子进程的状态，所以业务继续和僵尸保留可以同时出现。 | 按父子 PID 核对信号发送记录与 Z 状态，并确认父进程仍存活。 |
| B | 不转发 | 循环回收 | 业务仍运行，旧僵尸已回收 | 循环回收消费了已退出子进程的状态，却不会替业务接收停止信号。旧僵尸消失时，业务仍可继续工作。 | 核对父进程取得的子进程退出状态，再单独查业务是否收到 TERM。 |
| C | 转发 | 不回收 | 业务已退出，状态仍待回收 | 业务收到了 TERM 并退出。父进程没有回收，旧子进程和新退出任务的状态仍可能保留。 | 比较业务退出时刻、父进程身份和未消费的子进程退出状态。 |
| D | 转发 | 循环回收 | 业务已退出，状态已回收 | 信号转发让业务退出，循环 wait 消费子进程状态。若还要确认业务数据是否清理，应继续核对应用的清理结果。 | 分别核对停止信号、父进程取得的退出状态和应用清理结果。 |

</details>

## 独立复现与预检

需要普通 Linux 和 Python 3。只向本次创建的子进程发送 TERM，子进程最多存活 3 秒，父进程等待上限为 4 秒。这个练习检查普通进程的 handler，不创建 PID Namespace。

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

预期与验证：子进程打印 ready 后，父进程发送 TERM，正常路径打印 wait=0。提前失败时记录错误，不能算作 handler 验证成功。与本课 PID 1 实录比较时，要同时考虑普通进程与 PID 1、安装 handler 与未安装 handler 两组条件。


## 清理

finally 只回收本次 Popen 创建的子进程并 wait，不留下持久文件。不要把目标换成宿主 PID 1、现用容器或不明进程。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

笔记实测：exec、nsenter 和 TERM/KILL 对照取自 2026-12-14 的 Linux 4.9 实录，实验期为 2026-12-11 至 2026-12-14，完整版本见实测环境，未在 2026-12-15 重新采样。公开文本保留数值，进程、路径和 Namespace 标识使用中性名称或相等关系。僵尸状态与 Pod 停止流程是教学推演，普通子进程 handler 脚本为本地练习示例，未计入实测。

内容修订：1。

事实日期：2026-12-14

适用环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1

- [PID init 信号与父进程语义](<https://man7.org/linux/man-pages/man7/pid_namespaces.7.html>)
- [waitpid 状态回收](<https://man7.org/linux/man-pages/man2/waitpid.2.html>)
- [Pod 终止流程](<https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination-flow>)
- [Pod 共享进程空间](<https://kubernetes.io/docs/tasks/configure-pod-container/share-process-namespace/>)

</details>

## 关联课程与演练

- [PID 是 1，进程列表却像在宿主机](pid-proc.md)
- [一个进程，占了几个任务名额](pids-limit.md)
- [能力集和 Seccomp，分别怎样核对？](capabilities.md)

上一篇：[PID 是 1，进程列表却像在宿主机](pid-proc.md) · 下一篇：[挂载隔离之后，还要查传播方向](mount-propagation.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
