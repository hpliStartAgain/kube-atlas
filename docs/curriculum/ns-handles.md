# Namespace：同一个问题，内核为什么给出不同的答案

<a id="两个进程究竟共享什么"></a>
<a id="步骤-1枚举自身句柄"></a>
<a id="步骤-2按类型比较两个进程"></a>
<a id="步骤-3对照身份与父进程"></a>
<a id="步骤-4只改变-uts-做单变量对照"></a>
<a id="步骤-5读取映射和资源路径"></a>
<a id="句柄对应对象打开句柄也是引用"></a>
<a id="八种边界各自回答一个问题"></a>

第二部分 容器的本质

同一台机器、同一个内核、同一条 hostname 命令，两个终端里答案却不一样。顺着这个小现象往里走，能看清容器隔离最核心的那个数据结构。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/ns-handles) · 约 23 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课末尾留下一个问题：在宿主机上敲 `hostname` 得到 node-1，在容器里敲，得到 notes-a。命令是同一条，内核是同一个，它怎么知道该把哪个答案给谁？

主机名大概是整个系统里最不起眼的一样东西，它就是一个字符串。正因为它简单，用来看清 Namespace 再合适不过，没有别的细节会挡住视线。

## 先把现象单独拎出来

上一课的容器一口气换掉了很多东西。这次我们只换主机名，别的一样不动。

用到的命令是 `unshare`，意思是「不再共享」。它先让自己脱离某些共享的东西，再去运行后面的程序。`--uts` 指明要脱离的是主机名，UTS 这个名字来自一个很老的结构体 utsname，你只要记住它管主机名就行：

```console
$ hostname
node-1
$ unshare --uts bash
# hostname
node-1
# hostname notes-a
# hostname
notes-a
# echo $$
4174168
```

第三行起，我们在新的 bash 里。它刚开始看到的主机名还是 node-1，和外面一样。`hostname notes-a` 把主机名改掉，再问一次，答案变成了 notes-a。最后一行 `$$` 是 bash 自己的编号，4174168，后面要用。

现在开另一个终端，回到宿主机：

```console
$ hostname
node-1
$ echo $$
4174137
```

外面的主机名没有变。

假如没有 `unshare` 那一步，在任何一个终端里改主机名，整台机器都会跟着变，因为主机名原本全机器只有一份。现在，机器上同时存在两份主机名，4174137 这个 bash 看到的是一份，4174168 看到的是另一份。

这里没有虚拟机，也没有新的内核。那么第二份主机名存放在哪里？

## 内核回答之前，先看是谁在问

取主机名要走系统调用。我们直接去看内核是怎么回答的，下面是 `kernel/sys.c` 里 `gethostname` 的主要几行：

```c
u = utsname();
i = 1 + strlen(u->nodename);
if (i > len)
	i = len;
memcpy(tmp, u->nodename, i);
```

它拿到一个结构体 `u`，把里面的 `nodename`，也就是主机名，复制出来交给程序。

这几行很普通，关键全在第一行的 `utsname()`。它定义在 `include/linux/utsname.h`：

```c
static inline struct new_utsname *utsname(void)
{
	return &current->nsproxy->uts_ns->name;
}
```

只有一行，但请你慢一点读。

`current` 指的是「当前正在执行这段代码的进程」。我们在系统调用那一课讲过，进程陷入内核以后，是它自己在执行内核的代码，所以内核总能知道是谁在问。`current` 就是提问者的登记表，也就是它的 `task_struct`。

从登记表出发，走到 `nsproxy`，再走到 `uts_ns`，最后才拿到名字。

也就是说，内核里根本没有「这台机器的主机名」这么一个全局变量供大家读。它的回答永远是：你的登记表上指着哪一份，我就念哪一份给你听。

再看 `sethostname`，它改的同样是 `utsname()` 返回的那一份。所以 4174168 改主机名，改的只是它指着的那一份，4174137 指着另一份，自然不受影响。

我们说内核「看人下菜」，其实就是多绕了这么两步。<strong>Namespace 的本质，是把一件原本全机器只有一份的东西，改成从提问者的登记表出发去找。</strong>

## 登记表上的一组指针

中间那个 `nsproxy` 是什么？把它打开看看，定义在 `include/linux/nsproxy.h`：

```c
struct nsproxy {
	atomic_t count;
	struct uts_namespace *uts_ns;
	struct ipc_namespace *ipc_ns;
	struct mnt_namespace *mnt_ns;
	struct pid_namespace *pid_ns_for_children;
	struct net 	     *net_ns;
	struct time_namespace *time_ns;
	struct time_namespace *time_ns_for_children;
	struct cgroup_namespace *cgroup_ns;
};
```

它是一组指针，每个指针指向一个 Namespace，一个 Namespace 就是某一类东西的「一份」。主机名是一类，网络是一类，挂载表又是一类。

你可能会问，为什么不把这些指针直接放在登记表里，非要多隔一层 `nsproxy`？因为绝大多数进程的这组指针都一模一样。放在登记表里，每个进程都得存一遍，每次 fork 都得抄一遍；单独拿出来，几百个进程就能共用同一个 `nsproxy`，第一行的 `count` 记着有多少个进程在用它。哪个进程想换其中一项，再给它单独复制一个 `nsproxy`，改掉那一项。

机器刚启动时，每一类都只有一份，所有进程的指针都指向它。所谓「没有用容器」，其实是大家的指针恰好全都相同。你平时用的宿主机，也住在一套 Namespace 里，只是没有第二套可以比较，所以感觉不到。

到我们用的 5.14 版内核，一共有八类 Namespace：

| 种类 | 隔离的是什么 | 创建时的标志 | 从哪个版本开始有 |
| --- | --- | --- | --- |
| Mount | 挂载表，也就是目录树由哪些文件系统拼成 | `CLONE_NEWNS` | 2.4.19 |
| UTS | 主机名和域名 | `CLONE_NEWUTS` | 2.6.19 |
| IPC | 共享内存、消息队列等进程间通信的对象 | `CLONE_NEWIPC` | 2.6.19 |
| PID | 进程编号 | `CLONE_NEWPID` | 2.6.24 |
| Network | 网卡、IP 地址、路由表、端口 | `CLONE_NEWNET` | 2.6.24 |
| User | 用户编号，以及 root 权限的有效范围 | `CLONE_NEWUSER` | 3.8 |
| Cgroup | 查看 cgroup 时，从哪里算起是根 | `CLONE_NEWCGROUP` | 4.6 |
| Time | 两种从开机算起的时钟 | `CLONE_NEWTIME` | 5.6 |

你会发现它们不是一次设计好的。最早的 Mount 出现时，大概没有人想到后面还会有别的种类，所以它的标志就叫 `NEWNS`，「新的命名空间」，没有说明是哪一种。最晚的 Time 比最早的晚了将近十八年。Linux 的开发者是遇到一样共用的东西，就给它加一层间接，慢慢攒成了今天这一套。

表里的第八类 Time 容易让人误会。它只管「从开机算起过了多久」这类时钟，墙上的日期和时间仍然是全机器一份。

还有一类要单独说一句。User Namespace 隔离用户编号，让一个进程在里面是 root，在外面只是普通用户。它不在 `nsproxy` 里，而是挂在登记表上记录身份的那一块，因为它管的是「你是谁」。它牵涉到权限，后面会有专门一课，这里先认识名字。

表里的「标志」是干什么用的，马上就会讲到。

现在回头看上面的实验，就能说清楚发生了什么。`unshare --uts` 之后，内核为那个 bash 新建了一个 `nsproxy`，其中 `uts_ns` 指向新的一份主机名，其余的指针照抄。所以它换了主机名，却仍然和我们看到同样的文件、同样的网络、同样的进程列表。

## 每个进程手里都有八张入场券

内核里的指针我们摸不着，不过内核把它们露了出来，放在 `/proc/PID/ns` 目录下。看看刚才那个改了主机名的 bash，`awk` 只是把列删到剩下名字和箭头：

```console
$ ls -l /proc/4174168/ns | awk '{print $9,$10,$11}'
cgroup -> cgroup:[4026537048]
ipc -> ipc:[4026531839]
mnt -> mnt:[4026536750]
net -> net:[4026537049]
pid -> pid:[4026531836]
pid_for_children -> pid:[4026531836]
time -> time:[4026531834]
time_for_children -> time:[4026531834]
user -> user:[4026531837]
uts -> uts:[4026537127]
```

每一行对应一类 Namespace。你可以把它们想成一组入场券，票面上印着这个进程能进哪一个场。

方括号里的数字是场的编号，准确地说，是内核给每个 Namespace 分配的 inode 号。数字本身没有含义，用来比较才有意义：同一类里，两个进程的数字相同，它们就在同一个空间；数字不同，就不在同一个空间。

有两类带着 `for_children` 的多出来一行，`nsproxy` 里也有同样的字段，它表示「我以后生的孩子进哪个空间」。为什么 PID 要把自己和孩子分开记，下一课会专门讲。

写一个小脚本，把两个进程的入场券逐张比较：

```console
$ cat nscmp.sh
# 用法：nscmp.sh 甲 乙，逐项比较两个进程的 Namespace
for t in cgroup ipc mnt net pid time user uts; do
  a=$(readlink /proc/$1/ns/$t); b=$(readlink /proc/$2/ns/$t)
  [ "$a" = "$b" ] && r=same || r=DIFFERENT
  printf '%-7s %-20s %-20s %s\n' $t "${a#*:}" "${b#*:}" $r
done
$ bash nscmp.sh 4174137 4174168
cgroup  [4026537048]         [4026537048]         same
ipc     [4026531839]         [4026531839]         same
mnt     [4026536750]         [4026536750]         same
net     [4026537049]         [4026537049]         same
pid     [4026531836]         [4026531836]         same
time    [4026531834]         [4026531834]         same
user    [4026531837]         [4026531837]         same
uts     [4026537047]         [4026537127]         DIFFERENT
```

八张里面七张相同，只有 `uts` 不同，和我们做的事完全一致：只换了主机名。

那么，一个真正的容器呢？再起一个上一课那样的容器，notes 在宿主机上的编号是 4174225，同样拿宿主机的 bash 和它比：

```console
$ bash nscmp.sh 4174137 4174225
cgroup  [4026537048]         [4026537132]         DIFFERENT
ipc     [4026531839]         [4026537130]         DIFFERENT
mnt     [4026536750]         [4026537128]         DIFFERENT
net     [4026537049]         [4026537133]         DIFFERENT
pid     [4026531836]         [4026537131]         DIFFERENT
time    [4026531834]         [4026531834]         same
user    [4026531837]         [4026531837]         same
uts     [4026537047]         [4026537129]         DIFFERENT
```

六张换了新的，`time` 和 `user` 还和宿主机共用。

这就是一个普通容器的真实样子。「进了容器」不是一个是或否的问题，八类 Namespace 每一类都可以单独选择换或者不换。后面你会见到只换几样的情况，比如 Kubernetes 里有一种叫 Pod 的东西，它里面的几个容器共用一套网络，却各有各的挂载表。

## 三条进场的路

指针是怎么被改掉的？内核一共提供了三个系统调用。

第一个是 `clone`，在创建进程的时候就换好。第一课我们说过，`clone` 会让调用者逐项勾选新进程和自己共享什么，那时勾的是内存和文件描述符。表格里那一列 `CLONE_NEW` 开头的标志，就是这张勾选单上的新选项。勾上 `CLONE_NEWUTS`，生下来的孩子就有自己的主机名。

第二个是 `unshare`，不生孩子，把当前进程自己的指针换成新的。我们刚才用的命令就是对它的包装。

这两条路最后都会走到同一个函数 `create_new_namespaces()`，它新建一个 `nsproxy`，然后一类一类地决定是沿用还是新建。以主机名为例，它调用的是 `kernel/utsname.c` 里的 `copy_utsname()`：

```c
get_uts_ns(old_ns);

if (!(flags & CLONE_NEWUTS))
	return old_ns;

new_ns = clone_uts_ns(user_ns, old_ns);

put_uts_ns(old_ns);
return new_ns;
```

`old_ns` 是原来的那一份主机名，第一行给它的使用者人数加一，这个人数后面会用到。标志里没有 `CLONE_NEWUTS`，就把原来那一份直接返回，新旧两个 `nsproxy` 指向同一份。有这个标志，才调用 `clone_uts_ns()` 造一份新的，造好以后不再需要旧的那一份，再把刚才加的人数减回去。

注意它的做法是克隆，把旧的内容原样抄过来。所以刚才 `unshare --uts` 以后第一次问主机名，得到的还是 node-1，只有主动改了，两边才会不同。

不同种类抄多少，做法并不一样。主机名和挂载表是抄一份再各走各的，网络则是给你一套全新的、几乎空白的。以后看到新空间里的东西，先弄清它是抄来的还是新建的，能少走很多弯路。

第三个是 `setns`，不新建，加入一个已经存在的空间。对应的命令叫 `nsenter`。它从 `/proc/PID/ns` 里拿一张别人的入场券，凭票进场：

```console
$ strace -e trace=openat,setns,execve nsenter --target 4174168 --uts hostname 2>&1 | grep -E 'ns/|setns|execve|^notes'
execve("/usr/bin/nsenter", ["nsenter", "--target", "4174168", "--uts", "hostname"], 0x7ffd59d26be0 /* 22 vars */) = 0
openat(AT_FDCWD, "/proc/4174168/ns/uts", O_RDONLY) = 4
setns(4, CLONE_NEWUTS)                  = 0
execve("/usr/bin/hostname", ["hostname"], 0x7ffe21b400c8 /* 22 vars */) = 0
notes-a
```

三步很清楚。先打开 4174168 的 `uts` 文件，得到 4 号描述符；再用 `setns` 把自己的 UTS 指针换成它；最后 exec 成 `hostname`。于是一个在宿主机上启动的 `hostname`，打印出了 notes-a。

你又一次看到了那个熟悉的结构：在 exec 之前，先把环境布置好。`hostname` 这个程序从头到尾不知道自己换了地方。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/ns-handles)

先猜一下：在改过主机名的 4174168 里，运行 sleep 100 &amp;，得到一个新进程。它的 uts 入场券上，编号会是多少？

1. 和宿主机一样，4026537047，新进程默认属于宿主机
2. 和它的父亲一样，4026537127
3. 一个全新的编号

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

fork 是照原样复制，登记表上的指针也一起复制。没有勾选任何 CLONE\_NEW 标志，孩子就和父亲共用同一个 nsproxy。这就是为什么容器里的所有进程天然在同一套空间里：第一个进程换好了，它的后代全都继承。

</details>

```console
# sleep 100 &
$ readlink /proc/4174168/ns/uts /proc/4174274/ns/uts
uts:[4026537127]
uts:[4026537127]
```

4174274 就是那个 `sleep`，和父亲的编号相同。

内核里处理这件事的代码在 `copy_namespaces()`，每次创建进程都会经过它。我只留下最常走的那条路：

```c
if (likely(!(flags & (CLONE_NEWNS | CLONE_NEWUTS | CLONE_NEWIPC |
		      CLONE_NEWPID | CLONE_NEWNET |
		      CLONE_NEWCGROUP | CLONE_NEWTIME)))) {
	if (likely(old_ns->time_ns_for_children == old_ns->time_ns)) {
		get_nsproxy(old_ns);
		return 0;
	}
```

条件很长，意思只有一句：一个新空间都没要。这时它给父亲的 `nsproxy` 加一个使用者，就返回了，孩子的指针本来就是从父亲那里抄来的，不用再动。

外面包着的 `likely` 是写给编译器看的提示，表示这个条件多半成立。也就是说，绝大多数进程出生时，Namespace 这套机制只花了一次加法的代价。

有了 `setns`，一个常见操作的原理就清楚了。

容器已经在运行，你想进去看一眼，用 Docker 的人会敲 `docker exec`，runc 对应的命令是 `runc exec`。很多人想象的是「登录到容器里」，可容器里并没有一个登录服务在等你。

我们用 strace 看它做了什么。命令自己的输出 notes-a 先打印在屏幕上，后面才是从记录里挑出来的几行：

```console
$ strace -f -e trace=setns,unshare,clone,clone3,execve -o x.txt runc exec notes-a hostname
notes-a
$ grep -E 'setns|unshare|CLONE_PARENT\||/bin/hostname' x.txt
4174310 clone(child_stack=0x7ffda2686c30, flags=CLONE_PARENT|SIGCHLD) = 4174311
4174311 setns(8, CLONE_NEWIPC)          = 0
4174311 setns(11, CLONE_NEWUTS)         = 0
4174311 setns(12, CLONE_NEWNET)         = 0
4174311 setns(13, CLONE_NEWPID)         = 0
4174311 setns(14, CLONE_NEWNS)          = 0
4174311 setns(15, CLONE_NEWCGROUP)      = 0
4174311 unshare(0)                      = 0
4174311 clone(child_stack=0x7ffda2686c30, flags=CLONE_PARENT|SIGCHLD) = 4174312
4174312 execve("/bin/hostname", ["hostname"], 0xc000022920 /* 3 vars */ <unfinished ...>
```

runc 在宿主机上起了一个新进程 4174311，让它连续六次 `setns`，把容器里 1 号进程手里的六张入场券逐张换到自己身上，正好是刚才标着 DIFFERENT 的那六类。`unshare(0)` 什么也没有改，可以跳过。

换好票以后，它没有自己去运行 `hostname`，又生了一个进程 4174312，由后者 exec 成你要的命令。多这一步是因为 PID 那张票比较特殊，它只对以后生的孩子生效，下一课就会讲到。

我们自己用 `nsenter` 也能做到同样的事，`--all` 表示把票全部换掉：

```console
$ nsenter --target 4174225 --all ps
PID   USER     TIME  COMMAND
    1 root      0:00 notes
   17 root      0:00 ps
```

这个 `ps` 是从宿主机发起的，却只看得到容器里的两个进程，其中一个还是它自己。连 `ps` 这个程序本身，用的也是容器目录里的那一份，因为挂载表那张票也换了，它是到容器的目录树里去找的。

所以 `exec` 进去的命令和容器里原来的进程是平起平坐的邻居，它们只是手里的票相同。

既然只是换票，换几张就由你决定。`nsenter` 可以只进其中几个空间，这在排查问题时特别有用。很多容器的镜像里只有一个业务程序，连 `ps` 都没有。这时可以只进它的网络空间，用宿主机上的抓包工具看它的流量。工具是宿主机的，网络是容器的，各取所需。以后讲网络时我们会反复这么做。

## 人走了，场子还在不在

最后看一个容易忽略的问题：Namespace 什么时候消失？

内核的规则是数人头。每个 Namespace 上有一个计数，记着还有多少地方指着它，这叫引用计数。指着它的 `nsproxy` 少一个，计数减一，减到 0，内核就把它销毁。

所以通常的结果是，空间里最后一个进程退出，空间就没了。这也解释了为什么容器不需要专门的「清理 Namespace」步骤。

但是指着它的不一定非得是进程。`/proc/PID/ns` 下面的文件，被打开着也算一次引用，被挂载到别处也算一次。文件与挂载那一课讲过，bind mount 能给一个目录在别处再开一个入口。它对单个文件也有效，这里就把入场券这么存起来：

```console
$ touch uts-a
$ mount --bind /proc/4174168/ns/uts uts-a
$ ls /proc/4174168
ls: cannot access '/proc/4174168': No such file or directory
$ nsenter --uts=uts-a hostname
notes-a
```

第二条命令和第三条之间，我把 4174168 那个 bash 退出了，它生的 `sleep` 也结束了，所以 `/proc/4174168` 已经不存在。可是凭着 `uts-a` 这个文件，仍然能进到那个空间，里面的主机名还是 notes-a。一个进程都没有，空间却还在。

把挂载撤掉，最后一处引用消失，它才真的没了：

```console
$ umount uts-a
$ nsenter --uts=uts-a hostname
nsenter: reassociate to namespace 'ns/uts' failed: Invalid argument
```

`uts-a` 又变回了一个普通的空文件，自然当不了票。

这个技巧很有用。一个 Pod 的网络要先准备好，再启动里面的程序，程序重启时网络还得留着。让网络空间在没有业务进程时也能存在，靠的就是这类办法，我们到第五部分会再遇到它。

## 它没有隔开的东西

Namespace 用起来很轻，创建一个主机名空间，内核做的事不过是分配一小块内存，抄一个字符串，改一个指针。也正因为轻，它的边界要说清楚。

第一，只有进了这八类的东西才被隔开。没有哪一类管内核版本，也没有哪一类管墙上时钟，所以这些东西在容器里和宿主机是同一份。`/proc/sys` 下面的内核参数，一部分跟着网络或 IPC 空间各有一份，其余的改一处就影响全机器。

第二，它只决定看见什么，不决定能用多少。编号换了，主机名换了，CPU 和内存还是大家一起抢。

第三，除了 User Namespace，创建其他几类都需要管理员权限，准确的说法是需要一项叫 `CAP_SYS_ADMIN` 的特权，这个词以后会解释。所以运行容器的工具大多以 root 身份工作。至于普通用户怎样也能起容器，要等讲到 User Namespace。

另外，空间不是无限多的。内核给每一类都设了数量上限，写在 `/proc/sys/user/` 下面，在这台机器上，主机名空间最多能建 1027978 个，正常情况下碰不到。

## 总结

`hostname` 这条最简单的命令，最后落在内核里的一行 `current->nsproxy->uts_ns->name`。主机名没有放在一个全局的地方，内核总是从提问者的登记表出发，沿着指针去找属于它的那一份。八类 Namespace 用的都是这个办法。

改指针有三条路：`clone` 在出生时换，`unshare` 给自己换，`setns` 凭别人的入场券进场，进容器执行命令用的就是最后一条。孩子会继承父亲的全部指针，所以只要第一个进程换好了，整个容器就都在里面。

八类里面，主机名最简单，换了指针就完事，没有任何副作用。可是有一类完全不是这样，它一换，就会牵出好几个意想不到的现象，那就是进程编号。

一个进程的编号怎么可能有两份？换了编号以后，`ps` 为什么还是列出宿主机的全部进程？下一课，我们把 PID Namespace 从头到尾做一遍。

## 换个地方想一想

某个容器里只有一个业务程序，没有任何网络工具。你想用宿主机上的 ss 命令查看它监听了哪些端口，容器在宿主机上的进程编号是 5000。应该怎么做？

1. nsenter --target 5000 --all ss -ltn，把八张票都换掉最稳妥
2. nsenter --target 5000 --net ss -ltn，只换网络这一张
3. 直接在宿主机上运行 ss -ltn，端口信息全机器共用

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

端口归 Network Namespace 管，所以要换网络这张票，宿主机上直接运行只能看到宿主机自己的端口。但不能全换：连挂载表也换掉以后，看到的就是容器的根目录，而那里面没有 ss 这个程序，命令会找不到。只换需要的那一张，工具仍来自宿主机。

</details>

## 关联实测

- [进程成了 PID 1，/proc 变了吗](observation-linux-pid-proc.md)：本次只比较 PID 编号与 procfs 视图。PID 1 的信号处理、孤儿回收和退出后的 ENOMEM 都未测试。公开文件不保留 Namespace inode 或真实宿主 PID，只保留相等关系。
- [只有一个进程，pids.current 在数什么](observation-linux-pids-count.md)：本例使用 cgroup v2 普通 domain 叶组，只包含一个进程及 3 个等待线程。pids.current 包含后代组任务，本例没有更深子组。读数来自固定握手阶段的组外快照，未制造耗尽、EAGAIN 或线程竞争。

## 来源

2026-12-26 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，util-linux 的 unshare 与 nsenter，runc 1.3.3。源码引自 Linux v5.14。各类 Namespace 的首个版本依据 man 手册。

- [namespaces(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/namespaces.7.html>)：八类 Namespace、/proc/PID/ns、生命周期与数量上限
- [nsenter(1) — Linux manual page](<https://man7.org/linux/man-pages/man1/nsenter.1.html>)：进入已有 Namespace 的命令
- [clone(2) — Linux manual page](<https://man7.org/linux/man-pages/man2/clone.2.html>)：各个 CLONE\_NEW 标志与首次出现的版本
- [include/linux/nsproxy.h（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/include/linux/nsproxy.h>)：nsproxy 的字段
- [include/linux/utsname.h（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/include/linux/utsname.h>)：utsname() 从 current 出发查找
- [kernel/sys.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/kernel/sys.c>)：gethostname 与 sethostname 的实现
- [kernel/utsname.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/kernel/utsname.c>)：copy\_utsname 按标志决定沿用还是克隆

上一篇：[容器到底是什么：一个被改了视野、限了用量、换了根目录的进程](container-idea.md) · 下一篇：[PID Namespace：让一个进程以为自己是 1 号](pid-proc.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
