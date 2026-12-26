# Cgroups：给一组进程记账和设限

第二部分 容器的本质

notes 看不见邻居，却照样能把整台机器的 CPU 吃光。这一课认识管用量的工具，它出人意料地朴素，就是一棵用目录表示的树，建组靠 mkdir，加人靠 echo。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cgroup-tree) · 约 22 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

前面几课，我们一样一样地给 notes 换掉了它看见的东西。现在它有自己的主机名，自己的进程编号，自己的挂载表和根目录。它以为整台机器只有自己。

这恰恰是危险的地方。它要是真的把自己当成机器的主人，放开手脚用 CPU、要内存，机器上的其他人就要遭殃了。内核分配 CPU 和内存的时候，可不管你在哪个 Namespace 里。

看不见别人，和抢不到别人的资源，是两回事。从这一课开始，我们来解决后一件。

## 限制谁？限制一组进程

先想一个问题：如果让你来设计，资源上限应该加在什么东西上面？

最直接的想法是加在进程上。Linux 很早就有这样的机制，叫 rlimit，用 `ulimit` 命令可以看到，比如规定一个进程最多打开多少个文件、最多用多少地址空间。

可是它管不住一个服务。假如规定每个进程最多用 100 MB 内存，notes 只要生出十个孩子，加起来就能用 1 GB，而每一个都没有超标。进程能随时生孩子，按进程设限，等于没有设限。

加在用户上呢？也不合适。同一个用户下面可能跑着好几个不相干的服务，而一个服务也可能用到好几个用户。

我们真正想说的是：这一组进程，不管以后又生出多少个孩子，加在一起，最多用这么多。

所以内核需要一个新的概念，来表示「一组进程」。它就是 cgroup，control group 的缩写，控制组。整套机制叫 Cgroups，由 Google 的工程师从 2006 年开始写，随 2008 年初的 2.6.24 版进入内核。它最早的名字叫 process container，进程容器，后来因为「容器」这个词在内核里已经有太多含义，才改了名。

## 建一个组，用的是 mkdir

那么怎样建一个组？要学一套新的命令吗？

不用。内核把所有的组放进了一个特殊的文件系统，通常挂载在 `/sys/fs/cgroup`。一个目录就是一个组，建组就是建目录：

```console
$ mkdir /sys/fs/cgroup/notes
$ cd /sys/fs/cgroup
$ ls notes | wc -l
43
$ ls notes | grep -E "^(cgroup|cpu|memory|pids)\.(procs|controllers|subtree_control|current|max|stat|events)$" | column -c 80
cgroup.controllers	cpu.max			memory.stat
cgroup.events		cpu.stat		pids.current
cgroup.procs		memory.current		pids.events
cgroup.stat		memory.events		pids.max
cgroup.subtree_control	memory.max
```

我们只建了一个空目录，里面立刻就有了 43 个文件。它们和 `/proc` 下面的文件一样，不在磁盘上，是内核现场变出来的，读它是在问内核，写它是在下命令。

名字很有规律，点号前面是谁管的，后面是什么。`memory.max` 是内存的上限，`memory.current` 是内存现在用了多少，`cpu.stat` 是 CPU 的统计。我挑出来的这些，以后几课都会用到。

点号前面的 `cpu`、`memory`、`pids` 叫控制器，每个控制器负责管一种资源。`cgroup` 开头的几个不属于任何资源，是用来管理组本身的。

这台机器上能用的控制器，在树根的 `cgroup.controllers` 里可以看到：

```console
$ cat cgroup.controllers
cpuset cpu io memory hugetlb pids rdma misc
```

`cpu` 管 CPU 时间，`cpuset` 管能在哪几个 CPU 上运行，`memory` 管内存，`io` 管磁盘读写，`pids` 管进程和线程的个数，剩下几个针对特殊的硬件，平时用不到。我的实验只打开了 `cpu`、`memory`、`pids` 三个，接下来的几课也只讲它们。

要把一个进程放进组里，往 `cgroup.procs` 写它的编号。这里有一个已经在运行的 notes，编号是 3399117：

```console
$ cat /proc/3399117/cgroup
0::/shell
$ echo 3399117 > notes/cgroup.procs
$ cat notes/cgroup.procs
3399117
$ cat /proc/3399117/cgroup
0::/notes
```

`/proc/PID/cgroup` 写着一个进程在哪个组。原来它在 `/shell`，也就是启动它的那个 shell 所在的组，写入之后变成了 `/notes`。

每个进程在任何时刻都一定属于某个组，没有「不在任何组里」的状态。不去管它，它就待在父亲所在的组。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/cgroup-tree)

## 什么时候放进去，很有讲究

放进去以后，马上看一眼它的用量：

```console
$ cat notes/pids.current
5
$ cat notes/memory.current
0
```

`pids.current` 是 5，和第一课看到的一致，notes 有 5 条线程。可是内存怎么是 0？它明明已经占了好几 MB。

原因是内存这本账，记在「申请的那一刻所在的组」头上。notes 在旧的组里申请的内存，搬家以后仍然算在旧组的账上，新组只从搬进来以后开始记。

这样设计是因为搬账太贵了。一个进程可能占着几百万个内存页，每一页都要改记一遍，搬一次就要停很久。

所以，中途搬家会让账目不清。正确的做法是在程序还没开始用资源之前，就先进组。这个时机你应该很熟悉了，fork 之后，exec 之前的那个空档：

```console
$ cat /srv/run-in.sh
# 用法：run-in.sh 组 命令……
echo $$ > /sys/fs/cgroup/$1/cgroup.procs   # 先把自己放进组里
shift
exec "$@"                                  # 再变成要运行的程序
$ bash /srv/run-in.sh notes ./notes &
2026/12/25 17:49:53 notes: pid=3399132, listening on :8080
$ cat notes/cgroup.procs notes/pids.current notes/memory.current
3399132
5
4882432
```

这个小脚本先把自己的编号写进第一个参数指定的组里，再用 `shift` 把这个参数去掉，剩下的 `"$@"` 就是要运行的命令，最后 exec 成它。exec 不换编号，所以 notes 从第一行代码开始就在组里。这一次账就对上了，4882432 字节，不到 5 MB。

这个 `run-in.sh` 后面几课会反复用到。

再给它一点活干，发一千次请求，前后各看一次 CPU 的统计：

```console
$ head -3 notes/cpu.stat
usage_usec 5511
user_usec 919
system_usec 4592
$ for i in $(seq 1000); do curl localhost:8080; done
$ head -3 notes/cpu.stat
usage_usec 236229
user_usec 134864
system_usec 101364
```

`usec` 是微秒。一千次请求一共用掉了大约 0.23 秒的 CPU，其中在用户态和内核态的时间分开记着。这两个词在系统调用那一课讲过，notes 自己计算的部分在前一项，替它收发网络、读文件的部分在后一项。

请注意，到现在为止我们没有设置任何限制：

```console
$ cat notes/memory.max notes/cpu.max notes/pids.max
max
max 100000
max
```

全是 `max`，也就是不设上限。`cpu.max` 后面多出来的 100000 是计算 CPU 时用的周期，下一课会讲。记账和设限是两件事，组一建好，账就开始记了，设不设上限由你决定。很多监控系统读的就是这些统计文件，它们根本不关心有没有上限。

## 孩子自动留在组里

现在来检验最初的要求：不管生出多少个孩子，都算在这一组头上。

让组里的一个 bash 生两个 `sleep`：

```console
$ bash /srv/run-in.sh notes bash -c "sleep 60 & sleep 60 & wait" &
$ cat notes/cgroup.procs
3399132
3402385
3402387
3402388
$ ps -o pid,ppid,args -p 3402385,3402387,3402388
    PID    PPID COMMAND
3402385 3399098 bash -c sleep 60 & sleep 60 & wait
3402387 3402385 sleep 60
3402388 3402385 sleep 60
$ cat /proc/3402388/cgroup
0::/notes
```

两个 `sleep` 从来没有被谁放进组里，它们一出生就在 `cgroup.procs` 的名单上了。

内核是怎么做到的？每个进程的登记表 `task_struct` 上有一个指针，叫 `cgroups`，指向一个叫 `css_set` 的结构体，里面主要的两个字段是：

```c
struct css_set {
	/* …… */
	struct cgroup_subsys_state *subsys[CGROUP_SUBSYS_COUNT];
	/* …… */
	struct cgroup *dfl_cgrp;
```

`dfl_cgrp` 是它在哪个组。`subsys` 是一个数组，每个控制器占一格，内存控制器的账在这一格，CPU 控制器的账在另一格。内核要给某个进程记一笔内存，就从登记表走到 `css_set`，再走到内存那一格，把数字加上去。

往 `cgroup.procs` 写编号的时候，改的也是这个指针。内核先算出「搬到新组以后应该是什么组合」，找一个现成的、完全一样的 `css_set`，找不到就新建一个，再把登记表上的指针换过去。进程自己毫无感觉，既没有收到信号，也没有停下来重启。

为什么中间要隔一层 `css_set`，不直接在登记表里存一排指针？因为同一个组里的进程，这一排指针全都一样。几百个进程合用一份，登记表里只占一格，fork 时也只需要复制一格，再把引用计数加一。

fork 的时候，这个指针也跟着复制，孩子自然就在同一个组。

是不是很眼熟？Namespace 那一课里，登记表指向 `nsproxy`，`nsproxy` 里每类 Namespace 占一项，fork 时一起继承。两套机制的骨架几乎一样，区别在于指出去以后找到的是什么。<strong>Namespace 决定进程从哪一份里读答案，Cgroups 决定进程用掉的资源记在哪一本账上。</strong>

## 一棵树，用量层层往上加

既然组是目录，目录下面就可以再建目录，组也就有了上下级：

```console
$ mkdir notes/web
$ cat notes/web/cgroup.controllers | wc -w
0
```

有了 `web` 这个小组。可是它的 `cgroup.controllers`，也就是可用的控制器清单，却是空的，里面一个词都没有。

这是因为上级要先授权。一个组把哪些控制器下放给下面的小组使用，写在自己的 `cgroup.subtree_control` 里，默认什么都不给。我们来授权内存控制器：

```console
$ echo +memory > notes/cgroup.subtree_control
bash: echo: write error: Device or resource busy
```

被拒绝了，理由是忙。忙什么呢？

想一想这时的局面。`notes` 组里直接放着几个进程，它下面还有一个小组 `web`。假如上限是 50 MB，直接放着的那几个进程和 `web` 小组就要争这 50 MB。可是一边是零散的进程，一边是一个有自己规矩的组，怎么才算公平？没有一个说得清楚的答案。

内核的办法是不允许出现这种局面。源码里的注释写得很直白：

```c
/*
 * Controllers can't be enabled for a cgroup with tasks to avoid
 * child cgroups competing against tasks.
 */
if (cgroup_has_tasks(cgrp))
	return -EBUSY;
```

意思是，组里直接有进程的时候，不能给下级开启控制器，免得小组和进程相争。反过来，开启了以后，也不许再往里面直接放进程。这条规则叫「无内部进程」，说得形象一点，进程只能待在树叶上，树枝上只放小组。

树根是唯一的例外。机器刚启动时所有进程都在那里，内核自己的线程也搬不走，总得有个地方放，所以树根上既有进程又有小组，而且树根没有上限可设。

那就先把进程都搬到 `web` 里去，再授权：

```console
$ for p in $(cat notes/cgroup.procs); do echo $p > notes/web/cgroup.procs; done
$ cat notes/cgroup.procs | wc -l
0
$ echo +memory > notes/cgroup.subtree_control
$ cat notes/web/cgroup.controllers
memory
$ echo 3399132 > notes/cgroup.procs
bash: echo: write error: Device or resource busy
$ cat notes/web/memory.current notes/memory.current
0
11444224
```

这回成功了，而且想把 notes 搬回去也被拒绝。

最后两个数字正好演示了前面讲过的事：`web` 是 0，因为进程刚搬过来，旧账留在上级；`notes` 是 11444224 字节，它的账包括自己和所有下级。

记账的代码也很直白。内存用量记在一个计数器里，每个组一个，下级的计数器指着上级的。要多用几页内存时，执行的是 `mm/page_counter.c` 里的这个循环，我删去了处理并发的部分：

```c
for (c = counter; c; c = c->parent) {
	long new;
	/* …… */
	new = atomic_long_add_return(nr_pages, &c->usage);
	if (new > c->max) {
		atomic_long_sub(nr_pages, &c->usage);
		/* …… */
		*fail = c;
		goto failed;
	}
	/* …… */
}
```

从自己所在的组开始，先把数字加上去，再和上限比较，没有超过就走到上级，重复同样的事，一直到树根。中间任何一级超了，就把刚才加的退回来，报告失败，并且记下是哪一级拦住的。

用量向上累加，限制向下约束，这就是把它做成一棵树的理由。举个例子，你可以规定一个团队总共 10 GB，团队下面的每个服务各自再分，任何一个服务超过自己的份额会被拦下，全部加起来超过 10 GB 也会被拦下。

先猜一下：上级 notes 的内存上限是 50 MB，下级 web 的上限写成了 200 MB。web 里的进程实际最多能用多少？

1. 200 MB，以离它最近的设置为准
2. 50 MB
3. 250 MB，两级相加

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

每用一页内存，内核会从 web 开始，沿着树一路向上逐级记账，任何一级超出都不行。web 自己还远没到 200 MB，上级已经满了。写下级的上限时，内核并不检查它是否比上级大，所以看到一个很宽松的数字时，要记得往上看。

</details>

用完以后怎么拆？目录当然用 `rmdir` 删，前提是组里已经没有进程，也没有下级：

```console
$ rmdir notes/web
rmdir: failed to remove 'notes/web': Device or resource busy
$ echo 1 > notes/cgroup.kill
$ cat notes/cgroup.events
populated 0
frozen 0
$ rmdir notes/web notes; ls -d notes
ls: cannot access 'notes': No such file or directory
```

`cgroup.kill` 是一个很方便的开关，写入 1，内核就给这个组和所有下级里的每个进程发送 9 号信号，一个不漏。它是 5.14 版内核才有的。

在它出现之前，要清空一个组很麻烦。你读出名单，一个个去杀，杀的过程中名单上的进程可能又生出了新的孩子，得反复好几轮。

`populated 0` 表示这棵子树里一个进程都没有了，这时才能删目录。下面的 `frozen` 说的是这个组有没有被暂停，这里用不到。

这个文件还有一个妙用。它的内容一变，盯着它的程序就会收到通知。systemd 和容器运行时用它来判断「这一组进程是不是全都结束了」，比逐个去问每个进程可靠得多，哪怕服务自己悄悄生了一堆孩子，也不会漏掉。

## 为什么有两个版本

你在别处查资料，常会看到 cgroup v1 和 v2 的说法。我们用的是 v2，这里花一点篇幅说说两者的差别，免得看到老文章时对不上。

v1 里，每个控制器各有一棵独立的树。CPU 有 CPU 的树，内存有内存的树，同一个进程可以在 CPU 树上属于甲组，在内存树上属于乙组。

听上去很灵活，用起来却是灾难。很多事需要几个控制器配合，比如往磁盘写数据，先占内存，再占磁盘带宽，这笔账要两个控制器对得上才算得清。可它们的树形状都不一样，内核没法知道内存树上的这个组，对应磁盘树上的哪个组，于是 v1 对写磁盘的限制一直不完整。管理员要在每一棵树上各建一遍目录，也很容易弄错。

v2 只保留一棵树，所有控制器都挂在上面，一个进程只有一个位置，叫作统一层级。刚才那条「无内部进程」的规则，也是 v2 才定下来的。

想知道一台机器用的是哪个版本，看 `/proc/PID/cgroup`。只有一行，以 `0::` 开头，就是 v2；有十来行，每行写着不同的控制器，就是 v1。较新的发行版默认都用 v2，这门课也只讲 v2。

## 这棵树归谁管

`/sys/fs/cgroup` 下面不止有我们建的组。看看一台真实的 Kubernetes 节点，最上面一层是这样的：

```console
$ cd /sys/fs/cgroup
$ ls -d *.slice *.scope
init.scope
kubepods.slice
machine.slice
system.slice
user.slice
```

这是 systemd 建的。它是 1 号进程，机器上的每个系统服务都由它启动，它给每个服务都建了一个组，放在 `system.slice` 下面。`slice` 是它给树枝起的名字，`scope` 和 `service` 是树叶。

`kubepods.slice` 下面是 Kubernetes 的容器。挑一个正在运行的，看它在哪里：

```console
$ ps -o pid,args -p 52876
    PID COMMAND
  52876 /coredns -conf /etc/coredns/Corefile
$ cat /proc/52876/cgroup
0::/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod....slice/cri-containerd-....scope
$ cat /sys/fs/cgroup/.../memory.max
178257920
```

coredns 是集群里负责域名解析的程序，第六部分会讲到它，这里只借它看路径。从左往右，一共四层：所有 Pod 的总和，某一类 Pod 的总和，某一个 Pod，某一个容器。Pod 在讲 Namespace 那一课提到过，几个容器放在一起，共用一套网络，所以它在树上也自成一层。

看到这条路径，你就能明白 Kubernetes 的资源限制是怎么落地的了。最里面那个目录的 `memory.max` 写着 178257920，正好是 170 MiB，也就是配置里给这个容器写的内存上限。你在配置里写一个数，最后就是有人替你执行了一次 `echo`，没有别的魔法。

这四层不是随便分的。最外面的 `kubepods.slice` 把所有容器和系统服务隔开，保证容器再多，也不会把 sshd 和 systemd 饿死；Pod 那一层让同一个 Pod 里的几个容器可以合用一个总额；最里面一层才轮到单个容器。每一层都在回答一个不同的问题：这些东西加起来，最多能用多少。

在容器里面看，又是另一副样子。Namespace 有八类，其中一类叫 Cgroup Namespace，它的作用就在这里：让容器里的进程以为自己所在的组就是树根，`/proc/self/cgroup` 只显示一个 `0::/`。它藏起来的只是路径，账照记，限制照样生效。

不过这里有一个容易出事的地方。同一棵树，systemd 在管，容器运行时也想管，两个管家各干各的，迟早会互相拆台。所以容器运行时有一个设置叫 cgroup 驱动，选 `systemd`，表示建组的事都委托给 systemd 去做；选 `cgroupfs`，表示自己直接建目录。在用 systemd 的机器上应该选前者，而且 Kubernetes 的节点程序和容器运行时必须选同一个，否则会出现各种奇怪的问题。

## 总结

资源限制的对象是一组进程，因为进程会生孩子，只有按组来算才算得清。组用目录表示，把编号写进 `cgroup.procs` 就算加入，孩子自动继承。用量沿着树层层往上加，限制从上往下层层约束，进程只待在树叶上。

它和 Namespace 是一对，都从登记表上指出去，都在 exec 之前布置好，一个管看见什么，一个管能用多少。

到目前为止，我们只记了账，还没有真正限制过谁。`memory.max`、`cpu.max`、`pids.max` 这几个文件里写的都还是 `max`。

接下来的几课，我们逐个往里面写数字，看看会发生什么。先从最不会出人命的一个开始，CPU。你会遇到一件怪事：机器明明闲着，容器却慢得出奇。

## 换个地方想一想

一个监控程序发现某个容器组的 memory.current 只有 3 MB，可是用 ps 看，里面的进程实际占着 2 GB 内存。查下来，是运维用一条 echo 命令，把一个早就在运行的进程挪进了这个组。为什么对不上？

1. memory.current 只统计上限之内的部分，超过的不显示
2. 进程搬家时，以前申请的内存仍记在原来的组上，新组只记搬进来以后新申请的
3. ps 显示的是虚拟内存，不是实际占用

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

内存按申请那一刻所在的组记账，挪动进程不会把旧账一起搬走。这也意味着给新组设的上限管不住那 2 GB。应当先把启动它的程序放进组，再由它 exec 成真正的服务。

</details>

## 来源

2026-12-25 实测。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，cgroup v2。实验在一棵单独的子树里完成，并借助 Cgroup Namespace 让它看起来就是 /sys/fs/cgroup。真实容器的路径取自同机的 Kubernetes 节点，其中的编号已用 ... 略去。报错前面的脚本路径已略去。源码引自 Linux v5.14。

- [Control Group v2（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/Documentation/admin-guide/cgroup-v2.rst>)：目录接口、无内部进程规则、subtree\_control、内存记账归属，以及 v1 的问题
- [cgroups(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/cgroups.7.html>)：v1 与 v2 的历史和差别
- [include/linux/cgroup-defs.h（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/include/linux/cgroup-defs.h>)：css\_set 的字段
- [kernel/cgroup/cgroup.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/kernel/cgroup/cgroup.c>)：组内有进程时拒绝开启控制器
- [Container Runtimes：cgroup drivers](<https://kubernetes.io/docs/setup/production-environment/container-runtimes/>)：cgroup 驱动需要一致

上一篇：[OverlayFS：很多容器怎样共用同一份文件](overlay-copy.md) · 下一篇：[CPU 限额：为什么机器很闲，容器却很慢](cpu-quota.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
