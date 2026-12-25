<a id="谁收到停止信号谁回收子进程"></a>

# TERM 发出去了，进程怎么还在？

应用由一个包装 shell 拉起，停止信号可能先落到包装进程身上。顺着进程身份、信号位图和 Pod 配置看，业务到底收到了什么，退出的子进程又由谁来 wait。

## 本课问题

同样是 sleep，当上 PID 1 以后，收到 SIGTERM 还会像普通进程那样退出吗？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/signals) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1比较启动脚本和-exec-后的身份"></a>

## 步骤 1：exec 之后，PID 换没换

停止信号最后要落到某个具体进程上。先看启动脚本是怎么拉起应用的：是另起一个新进程，还是用 exec 让应用接替脚本自己。

### 先预测

shell 现在是 PID 1，还带着一个活着的后台子进程。shell 最后执行 exec /app 成功了。替换完成的那一刻，哪组关系成立？

1. 应用 PID 为 1，后台子进程的 PPID 为 1
2. 应用 PID 变了，后台子进程归外层 init
3. 应用 PID 为 1，后台子进程已被 exec 回收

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

表里的 sleep 是 PID 1，PPID 是 0。execve 换掉了程序映像，PID 原样保留；前面跑 hostname 的那个短命子进程已经退出了。

身份对上了。信号转发和以后的子进程回收，这一步还没查，后面接着看。

答案：第 1 项。

execve 只换程序映像，PID 和已有的父子关系都留着，所以后台任务的父进程还是 PID 1。

PID 要变得另起进程，exec 成功不会有这个效果。「被 exec 回收」听着顺，可后台任务还活着，没有退出状态可收，exec 也不做 wait。之后谁接信号、谁管子进程，全看应用自己怎么写。

证据说明：2026-12-14，Linux 4.9 的 exec 身份实录，仅展示替换后的 PID/PPID。

</details>

<details>
<summary>补充说明</summary>

300 秒的 sleep 只用于回放，文末练习换成了有存活时限的普通子进程。

</details>

<a id="步骤-2进入既有空间后检查-ppid"></a>

## 步骤 2：进到空间里，PPID 为什么是 0

进入一个已有的 PID 空间，看父进程在当前视图里还能不能显示出来。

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

PID 3 的 bash 是有父进程的，只是父进程在外层空间，当前 procfs 的编号体系里表示不出来，就显示成 PPID=0。这里的 0 只表示父进程不在当前视图里，顺着它查不到进程。PID 6 的 ps 就能看到它的父进程 3。

证据说明：同次实验的 nsenter 列表，父子 PID 已按关系脱敏。

</details>

<details>
<summary>补充说明</summary>

这段 nsenter 演示的是进几个 Namespace 时 setns 再 fork 的思路。容器 exec 还要配置凭据、根目录和会话，别拿这个片段代替。父子 PID 已按关系脱敏。

</details>

<a id="步骤-3先看-sigterm再解释强制退出"></a>

## 步骤 3：TERM 不管用，KILL 管用

身份已经对过，再看同一个自建 init 收到两种信号后的状态，别光凭命令名就预测它会不会退。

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

TERM 之后 sleep 300 还在，祖先 PID 空间发来 SIGKILL 以后进程才没了。这个 sleep 没装 SIGTERM handler，又是新空间的 init，内核对它有特殊的信号规则，没装 handler 的信号直接被挡掉。

自己装了 handler 的应用当 PID 1，结果就可能不一样，所以别说成「PID 1 都不理 TERM」。进程没了也不代表业务清理做完了，还得看 wait 状态和应用自己的清理证据。

证据说明：同一自建 PID 1 的 TERM/KILL 对照，未采业务清理结果。

</details>

<a id="步骤-4把僵尸状态和仍在运行业务分开"></a>

## 步骤 4：从 Z 状态追到 wait

有的子进程还在干活，有的已经退出却留着一条记录。先用状态把这两种分开。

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

Z 表示任务已经退出，父进程还没用 wait 把退出状态收走。它不是还在跑的业务线程。SigCgt、SigIgn 是十六进制的信号位图，SigCgt 能帮你看出哪些信号被捕获了，但说明不了 handler 会及时把清理做完。

合格的 init 或 subreaper 要干两件事，把目标信号转发下去，循环 wait 回收子进程。这两件事 exec 都不会替你做。

证据说明：教学状态示例，用于解释 Z 与信号位图。

</details>

<details>
<summary>补充说明</summary>

Z 状态和位图是教学示例。

</details>

<a id="步骤-5映射到-pod-的停止时间线"></a>

## 步骤 5：放到 Pod 里，谁是 PID 1

把进程层看到的带到 Pod，先看是不是共享进程空间，再判断由谁担 PID 1 的职责。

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

示例配置是 shareProcessNamespace=false，宽限期 30 秒。默认情况下，每个业务容器一般有自己的 PID 空间，容器主进程就是那个空间的 PID 1。显式打开进程空间共享以后，sandbox 的 init 才是共享空间里的 PID 1。

kubelet 停 Pod 时会走钩子、停止信号和宽限期，到点了可以强杀。宽限期调长，只是给已有的清理逻辑多点时间，补不上缺掉的信号转发和 wait。

证据说明：教学 Pod 配置，停止流程需按实际版本与停止信号核对。

</details>

<details>
<summary>补充说明</summary>

这是教学配置。具体用哪个停止信号、有哪些版本特性，按实际版本来看。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="信号语义需要目标和发送者两个坐标"></a>

### 查信号，还得看发送者在哪个空间

旧样本里那个当 PID 1 的 sleep 收到 TERM 没退，和它平时的表现不一样。PID Namespace 的 init 有特殊保护，普通的可终止信号通常要它自己显式装了 handler 才起作用。祖先 PID 空间发来的 SIGKILL、SIGSTOP 是例外。所以查信号要同时弄清目标和发送者各在哪个空间。

再看 execve。它不建新 PID，还会把大部分已捕获信号的处置重置掉。shell 之前设过 trap，不代表 exec 之后的应用也有对应的 handler。

反过来，自己装了 TERM handler 的应用当 PID 1，是可以优雅退出的。查的时候看当前跑的是哪个程序、在哪个 PID 空间、信号发给了谁、有没有 handler、实际发生在什么时候。运行时记了一条停止请求，只能说明请求发出去了。应用有没有收到合适的信号、清理做没做完，要另找证据。

<a id="wait-与停止业务是两个完成条件"></a>

### 业务退出了，退出状态还得有人收

子进程退出后，状态要父进程用 wait/waitpid 收走。孤儿会被重新挂到合适的 subreaper 或空间 init 下面。PID 1 要是只管拉起业务、从不回收子进程，僵尸记录就会越积越多。wait 结束的是进程的生命周期，不会让已经退出的业务活过来。

Pod 的 sandbox 给多个隔离对象当生命周期的锚点，但默认别把 pause 当成所有业务进程共同的 PID 1。先读 shareProcessNamespace，再顺着容器主进程、包装 shell、子进程和运行时状态一路看下去。

应用退出、运行时记录退出、Pod 对象终止，是三件事。一件完成了，另外两件不一定也有了结果。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 启动脚本 | TERM 最先到了哪个进程 |
| 应用 PID 1 | 有没有装信号处理 |
| 业务子进程 | 业务实际收到了什么信号 |
| wait 回收 | 哪个父进程在调 wait |
| 运行时 | 最终退出状态由谁记下 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

包装进程还活着，收到 TERM 后业务子进程照样在干活。另一个已经退出的子进程是 Z 状态，PPid 还指着包装进程。怎么分工，才能把这两件事都解决？

1. 包装进程转发 TERM，子进程状态交给运行时回收
2. 包装进程转发 TERM，并循环 wait 回收子进程
3. 包装进程等业务自然退出，再回收退出状态

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

业务还在干活，要把停止信号传给它；Z 子进程已经退了，要由还活着的父进程去 wait。这是两件事，缺一不可。

「交给运行时」听着省事，可父进程还活着，状态只能由它来收。子进程重新归属以后，通常才轮到 subreaper 接手。等业务自然退出确实能把状态收了，但这次 TERM 业务根本没收到，它不会因此停下。改完以后，业务清理和退出状态还要分别验。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

包装进程收到 TERM 后，业务和退出状态各会怎样？

在 Linux 里，活着的包装父进程已经捕获了 TERM。业务只有收到 TERM 才会退出，另外还有一个已经退出的直属子进程。没有别的回收者，等 wait 处理完再观察。

| 组别 | 转发停止信号 | 回收直属子进程 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 不转发 | 不回收 | 业务还在跑，僵尸记录也还在 | TERM 到了包装进程，没到业务。父进程也没收走已退出子进程的状态，所以业务照跑、僵尸还在，两件事同时出现。 | 按父子 PID 对信号发送记录和 Z 状态，再看父进程是不是还活着。 |
| B | 不转发 | 循环回收 | 业务还在跑，旧僵尸收掉了 | 循环回收把已退出子进程的状态收走了，但不会替业务接停止信号。旧僵尸没了，业务还可以接着干活。 | 看父进程拿到的子进程退出状态，再单独查业务有没有收到 TERM。 |
| C | 转发 | 不回收 | 业务退了，状态还没人收 | 业务收到 TERM 退出了。父进程不回收，旧子进程和刚退出的任务，状态都可能留着。 | 比较业务退出的时刻、父进程是谁，以及还没被收走的子进程退出状态。 |
| D | 转发 | 循环回收 | 业务退了，状态也收了 | 信号转发让业务退出，循环 wait 收走子进程状态。业务数据清没清干净，还得接着看应用的清理结果。 | 停止信号、父进程拿到的退出状态和应用的清理结果，分别看。 |

</details>

## 独立复现与预检

需要普通 Linux 和 Python 3。只向本次创建的子进程发 TERM，子进程最多活 3 秒，父进程最多等 4 秒。这个练习看的是普通进程的 handler，不建 PID Namespace。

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

预期与验证：子进程打印 ready 后，父进程发 TERM，正常的话打印 wait=0。中途失败就记下错误，不能算 handler 验证通过。拿它和本课 PID 1 的实录比时，要同时考虑两组条件，一组是普通进程还是 PID 1，一组是有没有装 handler。


## 清理

finally 只回收本次 Popen 建的子进程并 wait，不留持久文件。别把目标换成宿主的 PID 1、正在用的容器或者来路不明的进程。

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

- [自己是 PID 1，ps 却列出了一屏宿主进程](pid-proc.md)
- [pids.max=5，为什么起不了五个子进程？](pids-limit.md)
- [drop ALL 写进去了，线程身上真的没能力了吗？](capabilities.md)

上一篇：[自己是 PID 1，ps 却列出了一屏宿主进程](pid-proc.md) · 下一篇：[挂载表分开了，新挂载还会传过去吗？](mount-propagation.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
