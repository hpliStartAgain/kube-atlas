# PID Namespace：让一个进程以为自己是 1 号

<a id="已经是-pid-1ps-为什么还能看见别人"></a>
<a id="步骤-1先固定版本和观察对象"></a>
<a id="步骤-2保留旧-procfs只隔离-pid"></a>
<a id="步骤-3由新空间内进程挂载-procfs"></a>
<a id="步骤-4回看漏掉-fork-的历史反例"></a>
<a id="步骤-5按-syscall-还原视角形成顺序"></a>
<a id="步骤-6确认退出和卸载"></a>
<a id="编号对象和后续子进程空间"></a>
<a id="procfs-的视角有挂载时点"></a>

第二部分 容器的本质

换一套进程编号，听起来只是改个数字。真正动手时会遇到三个意外，把它们逐一弄明白，PID Namespace 就算学会了。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pid-proc) · 约 18 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

在上一课里，我们知道了每个进程的登记表 `task_struct` 上都挂着一组 Namespace，它们决定这个进程看到的世界是什么样子。我们还逐个比较了容器进程和宿主进程手里的那几张「入场券」。

这一课，我们挑出其中最能说明问题的一个，PID Namespace，从头到尾做一遍。

先说为什么需要它。第一课结尾我们看到，同一台机器上的两份 notes 能看见对方的编号，也能互相发信号。假如同一台机器上住着好几个团队的服务，这就很让人不放心：谁列一下进程，都能知道别人在跑什么；谁手一滑打错一个编号，就可能把邻居的服务停掉。

我们想要的效果是，每个容器里的进程只能看见自己人，编号也从 1 重新数起。

## 第一次尝试：编号真的变成了 1

还是上一课用过的 `unshare`。这次我们让它启动一个 bash，并且要求给一套新的进程编号：

```console
$ sudo unshare --pid --fork --mount --propagation private bash
# echo $$
1
# ./notes &
2026/12/25 17:32:33 notes: pid=2, listening on :8080
```

和前面一样，`$` 开头的命令在宿主机上执行，`#` 开头的在新空间里执行。`$$` 是 bash 自己的编号，它说自己是 1。随后启动的 notes 说自己是 2。（`--mount` 和 `--propagation private` 先不用管，后面马上会用到；`--fork` 为什么必须写，是这一课的最后一个意外。）

看起来成功了。不过，这两个进程真的变成 1 号和 2 号了吗？我们另开一个终端，到宿主机上按名字找一下同一个 notes：

```console
$ pgrep -x notes
3369572
$ grep -E '^(Name|Pid|NSpid)' /proc/3369572/status
Name:	notes
Pid:	3369572
NSpid:	3369572	2
```

在宿主机看来，它的编号是 3369572，和其他进程排在一起，没有任何特殊之处。最后一行 `NSpid` 我们在认识容器时见过，它把两个编号并排写出来：从外面数是 3369572，从里面数是 2。当时我们只是看到有两个数，这一课要弄清楚它们存在哪里、由谁发出。

这很像一个人在集团里有一个工号，在分公司里又有一个工号。人只有一个，工号取决于你翻的是哪一本花名册。

## 一个进程，两个编号，存在哪里

回到内核里，看看这两本花名册是怎么记的。进程的登记表里存的不是一个整数，它指向下面这个 `struct pid`。这是 Linux 5.14 的定义，我只保留了和这一课有关的字段。不熟悉 C 语言也没关系，把 `struct` 当成一条记录就行：

```c
struct upid {
	int nr;                      /* 编号 */
	struct pid_namespace *ns;    /* 这个编号属于哪个空间 */
};

struct pid {
	unsigned int level;          /* 位于第几层 */
	/* …… */
	struct upid numbers[1];      /* 每一层各记一个编号 */
};
```

可以看到，内核里没有「一个进程一个数字」这种东西。编号永远和它所属的空间成对出现，也就是 `upid`；而一个进程有一组这样的 `upid`，从最外层开始，每一层一个。

`numbers[1]` 看上去只能放一个元素，这是 C 语言里常见的写法，创建时会按实际层数多分配一些空间。

再看创建进程时的 `alloc_pid()`，编号是这样发出去的：

```c
tmp = ns;
pid->level = ns->level;

for (i = ns->level; i >= 0; i--) {
	/* 在 tmp 这一层里，取一个没用过的编号 nr */
	pid->numbers[i].nr = nr;
	pid->numbers[i].ns = tmp;
	tmp = tmp->parent;
}
```

循环从最里面的一层开始，发一个编号，走到父空间，再发一个，直到最外层。拿刚才的 notes 来说，它出生在第 1 层，先在这一层领到编号 2，再回到第 0 层，也就是宿主机，领到 3369572，正好是 `NSpid` 那一行的两个数。

所以 PID Namespace 是一棵树，进程出生在哪一层，就会在这一层和它所有的祖先层里各登记一次。

这个循环直接决定了它的可见性。外层的花名册上有里层的每一个进程，所以宿主机能看见容器里的一切；里层的花名册上没有外层的进程，所以容器看不见宿主机，也看不见隔壁的容器。我们在宿主机上放一个 `sleep`，它的编号是 3369548，然后在里面试着停掉它：

```console
# kill 3369548
bash: kill: (3369548) - No such process
```

宿主机上的 `sleep` 仍然活得好好的。

内核没有说「不允许」，它说的是「没有这个进程」。因为 `kill` 会先在当前空间的花名册里查编号，查不到，事情就结束了，根本走不到检查权限那一步。

而 `getpid()` 返回 1，也只是因为它回答的是「在你自己所在的空间里，你排第几」。

<strong>所以，PID Namespace 没有改变进程本身，它改变的是编号和进程之间的对应关系，以及从哪一层去查。</strong> 容器里的 1 号进程，在宿主机上始终是一个普普通通的进程，照样占宿主机的 CPU 和内存，照样能被宿主机管理员 `kill`。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/pid-proc)

## 第一个意外：ps 把宿主机的进程全列出来了

编号变了，也看不见外面了，我们在里面运行 `ps` 确认一下：

```console
# ps -e | head -4
    PID TTY          TIME CMD
      1 ?        00:08:54 systemd
      2 ?        00:00:01 kthreadd
      3 ?        00:00:00 pool_workqueue_
# ps -e | wc -l
933
```

九百多个进程，全是宿主机的。1 号是 `systemd`，可是一分钟前 bash 还说自己才是 1 号。隔离没有生效吗？

先别急着下结论，我们看看 `ps` 的消息是从哪儿来的。第一课提到过，`/proc` 是内核提供的一个特殊目录，每个进程在里面有一个以编号命名的子目录。`ps` 没有什么特权，它就是打开 `/proc`，把数字目录一个个读出来，排版以后打印给你。

所以要问的是：这个 `/proc`，是按哪一本花名册生成的？

先猜一下：在新的 PID 空间里，用一段程序同时打印 getpid() 和 /proc/self 指向的编号。你猜会看到什么？（/proc/self 是一个链接，指向「正在读它的那个进程」的目录。）

1. 两个一样，都是新空间里的小编号
2. getpid() 是小编号，/proc/self 指向一个很大的宿主编号
3. 两个一样，都是很大的宿主编号

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

getpid() 问的是进程自己所在的空间，/proc 却是进来之前就挂好的，它仍然按宿主机的花名册给每个进程起目录名。同一个进程，问法不同，答案就不同。

</details>

```console
# cat pidview.py
import os
print("getpid() =", os.getpid(), " /proc/self ->", os.readlink("/proc/self"))
# python3 pidview.py
getpid() = 11  /proc/self -> 3369625
```

同一个进程，同一时刻，两个答案。`getpid()` 是对的，`/proc` 也没有出错，它们只是翻了不同的花名册。

原因在 `/proc` 被挂载的那一刻。`/proc` 是一种文件系统，叫 procfs，使用前要先挂载到目录树上。挂载时，内核会执行 `fs/proc/root.c` 里的 `ctx->pid_ns = get_pid_ns(task_active_pid_ns(current))`，也就是把「当时动手挂载的那个进程所在的 PID 空间」记下来，从此这份 `/proc` 就一直按那个空间来展示。宿主机上的 `/proc` 是开机时挂的，记的自然是最外层。

我们的 bash 进了新的 PID 空间，但目录树还是原来那一棵，`/proc` 也还是原来那一份。要让 `ps` 说出正确的结果，就得在里面重新挂一次：

```console
# mount -t proc proc /proc
# ps -eo pid,ppid,cmd
    PID    PPID CMD
      1       0 bash
      2       1 ./notes
     13       1 ps -eo pid,ppid,cmd
# python3 pidview.py
getpid() = 14  /proc/self -> 14
```

现在干净了，只剩三个进程，两个答案也对上了。`ps` 排到 13 号，是因为前面敲过的几条命令各自用掉了一个编号。

1 号是 bash，它的父进程编号写着 0。0 不是一个真实的进程，它表示「我的父亲在外面，这一层的花名册上查不到」。

这里就要说到开头那两个参数。重新挂载 `/proc` 是在修改目录树，如果目录树还和宿主机共用，这一下会把宿主机的 `/proc` 也盖住，外面所有依赖它的工具都会出错。所以我们用 `--mount` 让 bash 先拿到一份自己的挂载表，再用 `--propagation private` 保证这里的改动不会传出去。挂载这件事本身有不少讲究，后面会专门用一课来讲。

这个组合太常用了，`unshare` 干脆提供了一个参数 `--mount-proc`，把上面几步一次做完。

<strong>这一节的结论值得记下来：Namespace 改的是内核怎样回答问题，而工具看到什么，还取决于它去哪里问。</strong> 以后你在容器里看到某个数字不对劲，先想想这个工具是从哪里读来的。

## 第二个意外：1 号一走，所有人都得走

现在把里面的 1 号进程结束掉。在宿主机上，notes 的父亲就是那个 bash，我们先查到它的编号，再用 9 号信号强制杀死它。`pgrep -c` 数的是叫 notes 的进程还有几个：

```console
$ ps -o pid,ppid,cmd -p 3369572
    PID    PPID CMD
3369572 3369551 ./notes
$ pgrep -cx notes
1
$ kill -9 3369551
$ pgrep -cx notes
0
```

我们只杀了 bash，notes 却跟着没了。

普通进程死了父亲，会过继给 1 号，这一点第一课讲过。但在一个 PID 空间里，1 号自己死了，就没有人能接手了。内核在 `kernel/pid_namespace.c` 的 `zap_pid_ns_processes()` 里的处理很干脆：先禁止这个空间再产生新进程，然后给剩下的每一个进程发送 SIGKILL，等它们全部退出。

所以，一个 PID 空间的寿命，就等于它的 1 号进程的寿命。

很多人刚开始用 Docker 时都遇到过一种情况：容器启动后立刻退出，状态是 Exited。多半是因为启动脚本把真正的服务放到了后台，自己执行完就结束了。脚本是 1 号，它一走，后台的服务就被内核一起清理掉了。<strong>容器有没有在运行，看的始终是 1 号进程还在不在。</strong>

## 第三个意外：Cannot allocate memory

最后来还 `--fork` 的账。去掉它再试一次，这次让 bash 依次运行两条命令。注意脚本里写的是 `/bin/echo`，它是一个独立的程序，运行它需要 fork；bash 自带的 `echo` 不需要，试不出这个现象：

```console
$ cat nofork.sh
echo "bash=$$"
/bin/echo first
/bin/echo second
$ sudo unshare --pid bash nofork.sh
bash=3369730
first
nofork.sh: fork: Cannot allocate memory
```

这台机器有 256 GB 内存，大半都还能用，它却说无法分配内存。

先看第一行，bash 的编号是 3369730，没有变成 1。原来 `unshare` 要求新的 PID 空间时，内核并不会给当前进程改编号。一个进程的编号在它的一生中不能变，否则所有记着旧编号的程序都会找错人。内核只是记下一条约定：从现在起，你的孩子出生在新空间里。这条约定就记在上一课讲过的 `nsproxy` 里，字段叫 `pid_ns_for_children`，名字已经把意思说完了。

于是接下来发生的事就很清楚了。

第一个孩子是 `/bin/echo first`，它出生在新空间，成了那里的 1 号。它打印完一行字就退出了，而 1 号一走，正如刚才所说，这个空间就被永久关闭。轮到 `/bin/echo second` 时，bash 想在一个已经关闭的空间里再生一个孩子，内核拒绝了，以后每一次也都会拒绝。

至于为什么说的是「内存不足」，内核开发者在 `alloc_pid()` 的注释里自己承认了：

> ENOMEM is not the most obvious choice …… But ENOMEM is what we have exposed to userspace for a long time and it is documented behavior for pid namespaces.
>
> 大意是：ENOMEM 不是最直观的选择，但它已经这样暴露给用户程序很久了，也写进了文档，不能再改。

所以 `--fork` 的作用就是让 `unshare` 先生一个孩子，由这个孩子稳稳当当地坐在 1 号的位置上，再去 exec 你要的程序。把整个过程用 strace 记录下来，正好是第一课那个「空档」的样子：

```console
$ strace -f -e trace=unshare,clone,mount,execve unshare --pid --fork --mount-proc bash -c ':'
...
3369726 unshare(CLONE_NEWNS|CLONE_NEWPID) = 0
3369726 clone(child_stack=NULL, flags=...|SIGCHLD, ...) = 3369727
3369727 mount("none", "/", NULL, MS_REC|MS_PRIVATE, NULL) = 0
3369727 mount("none", "/proc", NULL, MS_REC|MS_PRIVATE, NULL) = 0
3369727 mount("proc", "/proc", "proc", MS_NOSUID|MS_NODEV|MS_NOEXEC, NULL) = 0
...
3369727 execve("/usr/bin/bash", ["bash", "-c", ":"], ...) = 0
```

3369726 申请了新的空间，`CLONE_NEWPID` 是 PID Namespace，`CLONE_NEWNS` 就是上一课那个名字起得太早的 Mount Namespace。随后它生下 3369727。

3369727 趁着还没有变身，先把整棵目录树的挂载改成私有，又对 `/proc` 单独确认了一遍，再挂上自己的 `/proc`，最后才变成 bash。真正的容器运行时在这个空档里做的事更多，但骨架就是这几行。

## 它管不到的地方

到这里，notes 已经住进了一个只有自己人的小世界。不过我们再问几个问题。`notes.txt` 是刚才在宿主机上用 curl 写进去的，`nproc` 打印能用的 CPU 个数：

```console
# cat notes.txt
buy milk
# nproc
64
# grep MemTotal /proc/meminfo
MemTotal:       263203904 kB
```

宿主机上的文件照样读得到，64 个 CPU 和 256 GB 内存也一样不少。

你可能会奇怪，`/proc` 不是已经重新挂过了吗，为什么 `/proc/meminfo` 说的还是整台机器？因为 `/proc` 里只有那些以编号命名的目录归 PID Namespace 管，`meminfo`、`cpuinfo` 这类文件描述的是机器本身，挂多少次都一样。容器里的 `free` 显示宿主机的内存总量，原因就在这里，讲到内存上限时我们还会再遇到它。

PID Namespace 只管进程编号，文件归 Mount Namespace 管，网络归 Network Namespace 管，而 CPU 和内存的用量，任何一个 Namespace 都不管。

尤其要注意最后这一点。看不见别人，不代表抢不到别人的资源。一个关在 PID Namespace 里的程序如果拼命申请内存，整台机器都会受影响。要限制用量，得靠另一套机制 Cgroups，我们过几课就会讲到它。

## 总结

PID Namespace 的本质，是让同一个进程在不同层次里各有一个编号，查询时翻哪一层的花名册，就看到哪一层的世界。

三个意外各对应一条规则。`ps` 看到的是挂载 `/proc` 时所在的空间，所以换了编号还要重挂 `/proc`；1 号进程的寿命就是整个空间的寿命；`unshare` 只影响之后出生的孩子，所以需要 `--fork`。

这也让 1 号进程的处境变得很微妙。notes 本来只是个记事服务，一旦成了容器里的 1 号，就要替别的进程收尾，还会遇到一件怪事：有人礼貌地请它退出，它却可能毫无反应。下一课，我们就来看信号，以及 1 号进程的特殊待遇。

## 换个地方想一想

你进到一个容器里敲 ps，看到了宿主机上的全部进程。敲 echo $$，得到的却是 1。最可能漏了哪一步？

1. 创建容器时没有要求新的 PID Namespace
2. 进了新的 PID Namespace，却没有重新挂载 /proc
3. 容器里的 ps 版本太旧，不认识 PID Namespace

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

echo $$ 问的是进程自己所在的空间，答案是 1，说明新的 PID Namespace 已经生效。ps 读的是 /proc，它按挂载那一刻的空间展示，还是宿主机那一份，就会列出所有进程。没有新空间的话，编号不会是 1；ps 只是照着 /proc 念，和版本无关。

</details>

## 关联实测

- [进程成了 PID 1，/proc 变了吗](observation-linux-pid-proc.md)：本次只比较 PID 编号与 procfs 视图。PID 1 的信号处理、孤儿回收和退出后的 ENOMEM 都未测试。公开文件不保留 Namespace inode 或真实宿主 PID，只保留相等关系。

## 来源

命令输出采自 2026-12-25 的实验机（RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64），长输出有删节，删去的部分写作 ...；内核源码引自 v5.14

- [pid\_namespaces(7) 手册](<https://man7.org/linux/man-pages/man7/pid_namespaces.7.html>)：嵌套编号、1 号进程退出的后果、/proc 与 PID Namespace 的关系
- [unshare(1) 手册](<https://man7.org/linux/man-pages/man1/unshare.1.html>)：--pid、--fork、--mount 和 --propagation 的含义
- [Linux v5.14 kernel/pid.c](<https://github.com/torvalds/linux/blob/v5.14/kernel/pid.c>)：alloc\_pid 逐层分配编号的循环
- [Linux v5.14 fs/proc/root.c](<https://github.com/torvalds/linux/blob/v5.14/fs/proc/root.c>)：挂载 /proc 时记下当时的 PID 空间

上一篇：[Namespace：同一个问题，内核为什么给出不同的答案](ns-handles.md) · 下一篇：[1 号进程与信号：为什么停一个容器总要等十秒](signals.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
