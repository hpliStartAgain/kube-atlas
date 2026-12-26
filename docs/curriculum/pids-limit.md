# 进程数上限：一行脚本怎样拖垮整台机器

<a id="只有一个进程为什么还创建不了线程"></a>
<a id="步骤-1定位任务组与限额"></a>
<a id="步骤-2观察历史创建失败"></a>
<a id="步骤-3在组外取得单进程基线"></a>
<a id="步骤-4只创建三个等待线程"></a>
<a id="步骤-5释放线程保留主进程"></a>
<a id="步骤-6让主进程退出再检查组为空"></a>
<a id="步骤-7给-eagain-建立其他候选"></a>
<a id="pids_can_fork-检查的是层级任务预算"></a>
<a id="采样命令属于被测系统的一部分"></a>

第二部分 容器的本质

上限写了 5，却只生得出 4 个孩子；notes 明明只是一个进程，账上却是 5。这一课数一数内核眼里的「任务」，再在一个有上限的组里，亲手放一颗 fork 炸弹。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pids-limit) · 约 20 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课的末尾说，有一种资源几乎不占内存，也不怎么用 CPU，一行脚本就能用光它，让整台机器瘫痪。

它就是进程编号。

前几课里，服务变慢或者被杀，总能在 CPU 或者内存的账上找到原因。这一课里，notes 会在没有碰到这两种上限的时候崩掉，只因为再也开不出一条线程。

第一课里说过，每个进程都有一个编号。编号听上去取之不尽，其实是有总数的，用过的要等主人走了才能再发给别人。更早撑不住的往往还不是编号本身，而是内核为每个进程准备的那一套东西：一张登记表，一个内核栈，还有各种要随之更新的名单。

这些东西单个看都很小，可一旦数量失控，新进程就再也造不出来了。这时你想登录上去救场，登录要起新进程；想运行 `ps` 看看是谁干的，`ps` 自己也是一个新进程。整台机器看着还开着，却什么也做不了。

## 上限写了 5，只生得出 4 个

cgroup 里有一个控制器专门管这件事，叫 `pids`。用法和前面几课一样，往 `pids.max` 里写一个数。

我写一个小程序 `forks.py`，让它试着生 6 个孩子，每生一个就报告一声，失败了也报告：

```console
$ mkdir /sys/fs/cgroup/small; echo 5 > /sys/fs/cgroup/small/pids.max
$ cat forks.py
import os, time
for i in range(1, 7):
    try:
        pid = os.fork()
    except OSError as e:
        print(f"child {i}: {e}")
        break
    if pid == 0:                 # 孩子什么也不做，睡一会儿
        time.sleep(3); os._exit(0)
    print(f"child {i}: ok, pid {pid}")
time.sleep(1)
```

上限是 5，你猜它能生几个？在组里运行，趁它还没结束，看一眼账本：

```console
$ bash run-in.sh small python3 forks.py &
$ cat /sys/fs/cgroup/small/pids.current /sys/fs/cgroup/small/pids.events
5
max 1
$ cat /sys/fs/cgroup/small/cgroup.procs
3405926
3405928
3405929
3405930
3405931
child 1: ok, pid 3405928
child 2: ok, pid 3405929
child 3: ok, pid 3405930
child 4: ok, pid 3405931
child 5: [Errno 11] Resource temporarily unavailable
```

只生出了 4 个，第 5 个失败了。名单上第一个编号 3405926 就是 `forks.py` 自己，它也要占一个名额，加上 4 个孩子，刚好 5 个。

`pids.events` 里的 `max 1`，记的是有一次因为到了上限而失败。

再看那句报错，`Resource temporarily unavailable`，资源暂时不可用，错误码叫 EAGAIN，字面意思是「请再试一次」。它的言外之意是，等别人退出，让出名额，你再来就行。

还记得讲 PID 空间时见过的另一种失败吗？那次 1 号进程已经退出，再想 fork，报的是 `Cannot allocate memory`。两句话看着都像是「机器不行了」，原因却完全不同：

| 看到的报错 | 错误码 | 真正的原因 |
| --- | --- | --- |
| Resource temporarily unavailable | EAGAIN | 名额满了，等有人退出就能好 |
| Cannot allocate memory | ENOMEM | 可能真的缺内存，也可能是这个 PID 空间的 1 号已经不在了 |

EAGAIN 有个麻烦的地方，它的措辞太温和。很多程序把它写进日志，自己默默重试，监控上内存和 CPU 都很正常，值班的人对着「资源暂时不可用」找了半天，也想不到是数量满了。

## 数的是任务，线程也算

接下来把 notes 放进去，先不限：

```console
$ echo max > /sys/fs/cgroup/small/pids.max
$ bash run-in.sh small ./notes &
2026/12/25 17:52:11 notes: pid=3406006, listening on :8080
$ wc -l < /sys/fs/cgroup/small/cgroup.procs
1
$ cat /sys/fs/cgroup/small/pids.current
5
$ ls /proc/3406006/task
3406006
3406008
3406009
3406010
3406011
```

`cgroup.procs` 只有一行，确实只有一个进程。`pids.current` 却是 5。

`/proc/PID/task` 下面列着这个进程的全部线程，正好五个。第一课里见过，Go 程序一启动就会开好几条线程。

为什么线程也要算？因为在内核里，进程和线程几乎是同一种东西。每条线程都有自己的一张登记表 `task_struct`，有自己的内核栈，也有自己的编号。所谓「同一个进程的几条线程」，只是几张登记表指向了同一套内存、同一张打开文件的清单。创建线程用的也是第一课见过的那个 `clone`，换了几个标志而已。

内核给它们一个统一的叫法，task，任务。`pids` 控制器数的就是任务。

那么编号呢？五条线程有五个编号，为什么 `ps` 只显示一个？因为同一个进程的线程合在一起叫一个线程组，领头的那条线程的编号，就是我们平时说的进程编号。`ps` 默认只列领头的，加上 `-L` 选项，才会把每条线程都列出来。

所以这个控制器的名字容易让人误会，以为数的是进程。于是经常有人按「我的服务只有一个进程」来设上限，然后怎么也想不通为什么会撞线。

而且线程的数量还会变。我用 16 条线程同时去访问 notes，每条发 200 次请求，再看：

```console
$ cat /sys/fs/cgroup/small/pids.current
31
```

从 5 涨到了 31。讲 CPU 那一课说过，Go 默认会照着机器的 CPU 数来安排同时干活的线程，这台机器有 64 个 CPU。除此之外，每条正卡在系统调用里的线程，比如在读文件的，都会让 Go 再补一条。线程多了以后，Go 通常也不会主动退掉它们。

所以给一个 Go 或者 Java 服务估名额，应该在有压力的时候去看 `pids.current`，再留出足够的余量，不能看它刚启动时的样子。

如果上限小到连启动都不够，会怎样？

```console
$ echo 3 > /sys/fs/cgroup/small/pids.max
$ bash run-in.sh small ./notes 2>&1 | head -4
runtime: failed to create new OS thread (have 5 already; errno=11)
runtime: may need to increase max user processes (ulimit -u)
fatal error: newosproc
runtime: failed to create new OS thread (have 5 already; errno=11)
```

notes 直接崩了。`errno=11` 就是 EAGAIN。上限是 3，它却说 `have 5 already`，这个 5 是 Go 自己登记的线程数，申请了但没有建成的也算在里面，组里真正活着的任务没有超过 3 个。Go 的运行时认为，连线程都开不出来，就没有办法正常工作了，于是打印一大段信息，然后退出。

请注意第二行的建议。它让你去调大 `ulimit -u`，可这里真正拦住它的是 `pids.max`，照着做一点用都没有。程序只知道内核不给，不知道是哪一条规则不给。这两条规则的区别，稍后就讲。

## 僵尸也占名额

第一课和信号那一课都讲过僵尸：孩子已经退出，父亲却没有去取它的退出码，于是登记表一直留在那里。当时说，攒得多了，编号会被占满。

现在可以从账本上亲眼看到这一点。这个程序生了 3 个孩子，孩子马上退出，父亲却只顾着睡觉。它在后台运行时的编号是 3506454，我们列出它的孩子：

```console
$ cat zomb.py
import os, time
for i in range(3):
    if os.fork() == 0:
        os._exit(0)              # 孩子立刻退出
time.sleep(5)                    # 父亲一直不去收尾
$ bash run-in.sh z python3 zomb.py &
$ ps -o pid,ppid,stat,args --ppid 3506454
    PID    PPID STAT COMMAND
3506456 3506454 Z    [python3] <defunct>
3506457 3506454 Z    [python3] <defunct>
3506458 3506454 Z    [python3] <defunct>
$ cat /sys/fs/cgroup/z/pids.current
4
$ wc -l < /sys/fs/cgroup/z/cgroup.procs
1
```

三个孩子都是 `Z` 状态，早就不在运行了，`pids.current` 仍然是 4。它们的名额要等父亲来收尾、登记表真正销毁的那一刻才归还。

而 `cgroup.procs` 只列出 1 个，僵尸不在上面。

所以，如果你发现一个容器的 `pids.current` 一天比一天高，名单上却没有几个进程，去数一数僵尸。多半是有个程序不停地启动小命令，又从来不收尾，而容器里的 1 号也没有替它收。等到名额用完，这个容器就再也启动不了任何新进程，连健康检查都会失败。

## 上级的名额也要够

`pids` 也遵守那棵树的规矩。看看内核检查名额的代码，在 `kernel/cgroup/pids.c` 里：

```c
static int pids_try_charge(struct pids_cgroup *pids, int num)
{
	struct pids_cgroup *p, *q;

	for (p = pids; parent_pids(p); p = parent_pids(p)) {
		int64_t new = atomic64_add_return(num, &p->counter);
		int64_t limit = atomic64_read(&p->limit);

		/*
		 * Since new is capped to the maximum number of pid_t, if
		 * p->limit is %PIDS_MAX then we know that this test will never
		 * fail.
		 */
		if (new > limit)
			goto revert;
	}

	return 0;

revert:
	for (q = pids; q != p; q = parent_pids(q))
		pids_cancel(q, num);
	pids_cancel(p, num);

	return -EAGAIN;
}
```

是不是很眼熟？和内存那个循环是一个模子：从自己这一级开始，先加上去，再看有没有超，然后走到上一级，直到树根。中途超了，就把加过的一级一级退回来，返回 `-EAGAIN`。

不同之处也有两点。这里没有「回收」这一步，名额不像内存，没有可以腾出来的缓存，满了就是满了，立刻返回失败。它也不会去杀谁，因为拒绝一个还没出生的孩子，父亲能当场收到错误码，自己决定下一步怎么办。内存做不到这一点，写一个变量是没有返回值的。

fork 的时候，内核在 `copy_process` 里调用它，而且是在孩子真正诞生之前。名额不够，这个孩子从头到尾都没有存在过，不会留下半成品。

我们来验证一下层级。外层 `outer` 上限 3，里层 `inner` 上限 100，在里层运行同一个 `forks.py`：

```console
$ echo 3 > /sys/fs/cgroup/outer/pids.max; echo 100 > /sys/fs/cgroup/outer/inner/pids.max
$ bash run-in.sh outer/inner python3 forks.py &
$ cat /sys/fs/cgroup/outer/inner/pids.current /sys/fs/cgroup/outer/pids.current
3
3
$ grep . /sys/fs/cgroup/outer/pids.events /sys/fs/cgroup/outer/inner/pids.events
/sys/fs/cgroup/outer/pids.events:max 1
/sys/fs/cgroup/outer/inner/pids.events:max 0
child 1: ok, pid 3406471
child 2: ok, pid 3406472
child 3: [Errno 11] Resource temporarily unavailable
```

自己这一级明明还有 97 个空位，第三个孩子照样生不出来。`pids.events` 说明了是谁拦的，外层记了 1 次，里层是 0。

所以在容器里看到 EAGAIN，而容器自己的 `pids.events` 一次都没有增加，就要往上一级去找。

有一点和内存不同。`pids.max` 只在新生任务的时候检查，把已有的进程搬进来是不拦的。我在外面先启动了三个 `sleep`，再把它们的编号写进来：

```console
$ echo 2 > /sys/fs/cgroup/small/pids.max
$ for p in 3406573 3406574 3406575; do echo $p > /sys/fs/cgroup/small/cgroup.procs; done
$ cat /sys/fs/cgroup/small/pids.current /sys/fs/cgroup/small/pids.max
3
2
```

上限是 2，里面却有 3 个。它们都能正常运行，只是谁也别想再生孩子了。同样的道理，你把上限调小，也不会有进程因此被杀。<strong>`pids.max` 管的是能不能再多一个，它从不赶走已经在里面的。</strong>

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/pids-limit)

## 放一颗 fork 炸弹

现在可以看看开头说的那一行脚本了。它在很多地方被当作笑话流传，长得像一串表情符号：

```text
:(){ :|:& };:
```

拆开来看其实不难。`:` 在这里是一个函数的名字，换成 `bomb` 就好懂了：定义一个函数 `bomb`，它做的事是运行两个 `bomb`，用管道连起来，放到后台。最后的 `:` 是启动它。

一个变两个，两个变四个，四个变八个。每一个都不干活，也不占多少内存，可是只要二十来轮，就有上百万个。这就是 fork 炸弹。

它还有一个难缠的地方。先生下来的那些很快就结束了，它们的孩子变成孤儿，过继给 1 号，继续繁殖。你顺着父子关系去找源头，会发现源头早就不在了。

这个东西千万不要在自己的机器上直接试。我把它放在一个限了 50 个任务、0.5 个 CPU 的组里，外面再套一个 PID 空间，用完把整个组一起清掉：

```console
$ mkdir /sys/fs/cgroup/bomb; echo 50 > /sys/fs/cgroup/bomb/pids.max; echo "50000 100000" > /sys/fs/cgroup/bomb/cpu.max
$ bash run-in.sh bomb unshare --pid --fork bash -c ':(){ :|:& };:; sleep 5' 2> bomb.log &
$ cat /sys/fs/cgroup/bomb/pids.current /sys/fs/cgroup/bomb/pids.events
50
max 56
$ sort bomb.log | uniq -c | sort -rn | head -3
     56 environment: fork: retry: Resource temporarily unavailable
$ ls /srv > /dev/null && echo "the host is fine"
the host is fine
$ echo 1 > /sys/fs/cgroup/bomb/cgroup.kill
$ cat /sys/fs/cgroup/bomb/pids.current
0
```

它涨到 50 就再也涨不动了。两秒里，它又试了 56 次，每次都得到同一句 EAGAIN。

而组外面风平浪静，我照样能运行 `ls`。最后往 `cgroup.kill` 写一个 1，全部清空。

先猜一下：假如这颗炸弹在没有任何上限的容器里炸开，你想用 kill 命令一个个结束那些进程，会遇到什么？

1. 按编号从小到大杀，很快就能杀完
2. 名单刚读出来就过期了，杀掉一个，空出的名额马上被别人的新孩子占走
3. 容器里的进程宿主机看不见，没法杀

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

它们繁殖得比你杀得快，而且你的每一条 kill 命令也要先抢到一个名额。cgroup.kill 由内核一次处理整个组，正在出生的孩子也逃不掉，这才是正确的工具。没有它的老内核上，要先用冻结功能让整组停住，再一起杀。

</details>

真实世界里很少有人故意放炸弹，更多的是无心之失。比如脚本里一个启动自己的循环，比如每来一个请求就开一条线程、而下游又恰好卡住，比如一直没人收的僵尸。它们长得慢一些，结局是一样的。

## 还有哪些上限

除了 `pids.max`，同一件事上还有几条更老的规则，出问题时容易混在一起：

```console
$ cat /proc/sys/kernel/pid_max /proc/sys/kernel/threads-max
4194304
2055957
$ ulimit -u
16384
```

`pid_max` 是编号的最大值，`threads-max` 是整台机器最多有多少个任务，内核按内存大小算出来的。这两个是全机共用的，一个容器把它们用光，所有人跟着遭殃。

`ulimit -u` 是按用户算的，同一个用户名下所有的任务加起来不能超过这个数。这就是 Go 那句提示里说的上限。它不认识容器，如果好几个容器都用同一个用户编号运行，它们会被算在一起。而且对拥有特权的 root，它根本不起作用。

只有 `pids.max` 是按组算的，正好和容器对得上。

你也许会问，前面不是说线程和进程的内核开销也算在内存账上吗，限了内存，不就间接限住了数量？

道理上是这样，可是挡得太晚了。一个任务在内核里大约花掉几十 KB，内存上限如果是 2 GB，要造出几万个才会撞线。在那之前，调度器要在几万条线程里挑来挑去，每次 `ps` 要翻几万个目录，机器早就慢得不成样子。数量是另一个维度的问题，值得有自己的一条线。

名额用满的容器，排查起来也有一点特别。你习惯性地想进到容器里看看，可是「进去」就是在里面启动一个新的 shell，它也要一个名额，于是连门都进不去，得到的还是那句 EAGAIN。

这时要退到外面来。宿主机上的 `ps` 不受这个组的限制，照样看得见里面的每一个进程；`pids.current` 和 `pids.events` 也都在宿主机的 `/sys/fs/cgroup` 下面。先在外面看清是线程多还是僵尸多，再决定是重启它，还是临时把 `pids.max` 调大一点，腾出几个名额进去看。

在 Kubernetes 里，这个上限由节点上的管理员来设，配置项叫 `podPidsLimit`，对节点上的每个 Pod 都一样，你在自己的 Pod 里改不了。默认是不限制，所以自己搭集群的时候，这是很值得补上的一项，常见的取值是几千。节点的编号快用完时，Kubernetes 也会像内存紧张时那样，赶走一些 Pod。

## 总结

进程数的上限，数的是任务，进程、线程、僵尸都要占一个名额，从自己这一级开始，每一级上级都得有空位。满了以后，fork 返回 EAGAIN，已经在运行的不受影响。

到这里，四课看完了四张账单。CPU 用完了，等下一个周期；内存用完了，要结束一个进程；页缓存也记在内存账上，紧张的时候可以先腾出来；任务数用完了，不许再生。

用量管住了，加上前面的几类 Namespace 和换过的根目录，notes 住的这个房间已经很像样了。

只是还有一件事，我一直没有说破。

这几课里，不管在 Namespace 里面还是外面，我几乎都是用 root 在操作。容器里的那个 `#`，也是 root。用量管得再严，如果这个 root 和宿主机上的 root 是同一个人，它想改系统时间、想装内核模块，凭什么改不了？

## 换个地方想一想

一个 Java 服务跑了两周，开始频繁报错 unable to create native thread: Resource temporarily unavailable。内存只用了一半，CPU 也很闲。最应该先看什么？

1. 把内存上限加大，创建线程需要内存
2. 看这个组的 pids.current、pids.max 和 pids.events，再看是线程越积越多，还是有很多没人收的僵尸
3. 把 ulimit -u 调大

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

Resource temporarily unavailable 是 EAGAIN，说明数量到了某个上限，和内存无关。先确认是不是 pids.max 拦的，自己这一级没有记录就看上级。跑了两周才出现，说明数量在慢慢累积，调大上限只是推迟，要找出是谁只生不收。

</details>

## 关联实测

- [同样计算 2 秒，CPU 时间去了哪里](observation-linux-cpu-quota.md)：这是单线程、每组 2 秒的有界对照，计数会随环境变化。未验证 cpu.weight 竞争、多线程尾延迟、OOM、PID 耗尽或 cgroup v1，不能用本组数字推算业务性能。
- [只有一个进程，pids.current 在数什么](observation-linux-pids-count.md)：本例使用 cgroup v2 普通 domain 叶组，只包含一个进程及 3 个等待线程。pids.current 包含后代组任务，本例没有更深子组。读数来自固定握手阶段的组外快照，未制造耗尽、EAGAIN 或线程竞争。
- [同样 8 MiB，anon 和 file 怎么记账](observation-linux-memory-kinds.md)：只申请 8 MiB 私有匿名映射、写入 8 MiB 自有普通文件，没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 也包含 tmpfs/shared memory，本次用 ext4 与 shmem=0 限定解释。各字段不是原子快照，anon+file 也不是完整总内存。

## 来源

2026-12-25 实测。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，cgroup v2。上限、线程、层级与 fork 炸弹为一段会话，僵尸占用名额为另一段。fork 炸弹只在同时限了 50 个任务和 0.5 个 CPU 的组里运行。源码引自 Linux v5.14。

- [Process Number Controller](<https://docs.kernel.org/admin-guide/cgroup-v1/pids.html>)：上限只在 fork 与 clone 时检查，搬入不受限
- [Control Group v2：PID（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/Documentation/admin-guide/cgroup-v2.rst>)：pids.max、pids.current 与 cgroup.kill
- [kernel/cgroup/pids.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/kernel/cgroup/pids.c>)：沿祖先逐级检查，超出返回 EAGAIN
- [fork(2) — Linux manual page](<https://man7.org/linux/man-pages/man2/fork.2.html>)：EAGAIN 与 ENOMEM 各自的含义
- [Process ID Limits And Reservations](<https://kubernetes.io/docs/concepts/policy/pid-limiting/>)：podPidsLimit 与节点级的保留、驱逐

上一篇：[页缓存：不算占用的占用](page-cache.md) · 下一篇：[把 root 拆开：容器里的 root 为什么改不了时间](capabilities.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
