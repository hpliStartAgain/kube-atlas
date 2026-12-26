# runc 的一生：创建和启动，为什么是两件事

<a id="runc-create-和-start-各做了什么"></a>
<a id="步骤-1建立起点"></a>
<a id="步骤-2只创建"></a>
<a id="步骤-3启动入口"></a>
<a id="步骤-4等待退出"></a>
<a id="步骤-5核对清理"></a>
<a id="run-组合了哪些阶段"></a>
<a id="状态与退出证据"></a>
<a id="服务连不上先重启哪一个进程"></a>

第三部分 从手工到标准

runc create 执行完，容器的进程已经在了，notes 却一个字也没打印。它在等什么？这一课顺着这个停顿，把 runc 从头到尾做的事拆开：三次接力，一根管道，一个读走就放行的字节。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/runc-life) · 约 22 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课，我们用一条 `runc run` 就把 notes 跑了起来。同时留下了一个疑问：hook 收到的状态里写着 `creating`，好像「创建」是一个单独的阶段。

确实是单独的。`runc run` 是一条图省事的命令，它在内部依次做了两件事，一件叫 create，另一件叫 start。containerd 启动容器时就不用 `run`，它分两次来调用。

为什么要分开？多调一次命令，岂不是更麻烦？

我们先不急着回答，把两步分开执行一遍，停在中间看看。这个中间状态，平时一闪而过，是理解 runc 最好的窗口。

## create 之后，notes 还没有跑

bundle 还是上一课那种，`config.json` 由 `runc spec` 的模板改来，命令换成 `notes`，六类 Namespace 都要新的，包括网络。

```console
$ jq -c ".process.args, .linux.namespaces" bundle/config.json
["notes"]
[{"type":"pid"},{"type":"network"},{"type":"ipc"},{"type":"uts"},{"type":"mount"},{"type":"cgroup"}]
$ runc create --bundle bundle notes-a > notes.log 2>&1; echo $?
0
$ runc list
ID          PID         STATUS      BUNDLE        CREATED                          OWNER
notes-a     223         created     /srv/bundle   2026-12-25T15:04:17.578572662Z   root
$ cat notes.log; wc -c notes.log
0 notes.log
```

`runc create` 退出了，退出码是 0，一切正常。`runc list` 说容器在，状态是 `created`，编号 223。

可是 `notes.log` 是空的，0 个字节。notes 一启动就会打印一行日志，没有日志，说明它根本没有开始运行。

那 223 号进程是谁？

```console
$ ps -eo pid,ppid,stat,cmd | grep -v -e bash -e "ps -eo"
    PID    PPID STAT CMD
    223       1 Ssl  runc init
```

是 `runc init`。它不是 notes，是 runc 自己的一个副本，正安静地睡着，状态里的 `S` 就是睡眠。

它的父亲是 1 号。因为 `runc create` 已经退出了，孩子成了孤儿，过继给了 1 号。请先记住这一点，后面还要用到它。

## 屋子已经布置好了

既然还没有运行 notes，那这个 `runc init` 已经做到哪一步了？我们用前面几课的办法，把它里里外外查一遍。

先看入场券，左边一列是宿主机上的 shell，右边一列是 223 号：

```console
$ for i in mnt uts ipc pid net cgroup user; do echo "$(readlink /proc/self/ns/$i) $(readlink /proc/223/ns/$i)"; done
mnt:[4026536750] mnt:[4026537128]
uts:[4026537047] uts:[4026537129]
ipc:[4026537048] ipc:[4026537130]
pid:[4026537049] pid:[4026537131]
net:[4026537050] net:[4026537133]
cgroup:[4026536629] cgroup:[4026537132]
user:[4026531837] user:[4026531837]
```

除了没有要求的 user 空间，六类全是新的。再看主机名、cgroup、能力和根目录，最后顺便看一眼它的网络，`-n` 表示只进它的网络空间：

```console
$ nsenter -t 223 -u hostname; cat /proc/223/cgroup; grep -E 'CapEff|NoNew' /proc/223/status; ls -C /proc/223/root/
notes-a
0::/notes-a
CapEff:	0000000020000420
NoNewPrivs:	1
bin   dev  home  media	opt   root  sbin  sys  usr
data  etc  lib	 mnt	proc  run   srv   tmp  var
$ nsenter -t 223 -n ip -br addr
lo               UNKNOWN        127.0.0.1/8 
```

主机名改好了，人已经在自己的 cgroup 里，能力收到只剩三份（用的是 `runc spec` 模板里的名单，所以数值和上一课不同），根目录也换成了 Alpine。网络里只有一块回环网卡，先记着，过一会儿还要说它。

也就是说，`box` 九个步骤里的前八步，它全都做完了，只差最后一步，exec。它停在这里占用的内存，也已经算在容器自己的账上。

<strong>create 做的，是把屋子完整地布置好，然后停在 exec 的门口。</strong>

这还顺便解释了一类报错。notes-a 先停在那里不动，我把命令故意少写一个字母，变成 `note`，用它另外创建一个叫 `bad` 的容器：

```console
$ cp bundle/config.json ok.json; jq ".process.args=[\"note\"]" ok.json > bundle/config.json
$ runc create --bundle bundle bad; echo $?; runc list
time="2026-12-25T23:04:17+08:00" level=error msg="runc create failed: unable to start container process: error during container init: exec: \"note\": executable file not found in $PATH"
1
ID          PID         STATUS      BUNDLE        CREATED                          OWNER
notes-a     223         created     /srv/bundle   2026-12-25T15:04:17.578572662Z   root
$ mv ok.json bundle/config.json
```

名单里只有原来的 notes-a，`bad` 没有留下来。程序还没启动，create 就失败了。因为 `runc init` 在停下来之前，会先在新的根目录里把这个程序找一遍，找不到就当场报错，不把问题留到后面。所以你见到这类报错时，要去查镜像里有没有这个文件，和程序本身没有关系。

## 它停在一根管道上

一个进程要停下来等人，得有一个能让它睡着、又能被别人叫醒的东西。`box` 用的是匿名管道，孩子读管道，父亲准备好了就写一个字节。

可是 `runc create` 马上就要退出，等它的是以后另一条命令 `runc start`，两者之间没有任何亲属关系，匿名管道传不过去。

我们看看 runc 用的是什么。`/proc/223/stack` 能打印出这个进程此刻停在内核的哪个函数里，从下往上读，最上面是当前位置：

```console
$ cat /proc/223/stack
[<0>] wait_for_partner+0x63/0x110
[<0>] fifo_open+0x269/0x320
[<0>] do_dentry_open+0x14c/0x430
[<0>] do_open+0x219/0x400
[<0>] path_openat+0x111/0x280
[<0>] do_filp_open+0xb2/0x160
[<0>] do_sys_openat2+0x96/0xd0
[<0>] __x64_sys_openat+0x53/0xa0
[<0>] do_syscall_64+0x5c/0xe0
[<0>] entry_SYSCALL_64_after_hwframe+0x78/0x80
```

最下面是系统调用的入口，再往上是 `openat`，它在打开一个文件。打开到一半，走进了 `fifo_open`，停在 `wait_for_partner`，字面意思是「等搭档」。

它打开的是一根命名管道，英文简称 FIFO。你可以把它理解成一根有文件名的管道：它在目录里占一个位置，任何两个进程，只要知道路径，就能各打开一头，互相通话。

它还有一条规矩，在这里正好派上用场：一头打开时，如果另一头还没有人，打开这个动作就会一直等下去。

这根管道放在 runc 的状态目录里：

```console
$ ls -l --color=never /proc/223/fd | grep fifo; ls -l --color=never /run/runc/notes-a
l--------- 1 root root 64 Dec 25 23:04 7 -> /run/runc/notes-a/exec.fifo
total 8
prw--w--w- 1 root root    0 Dec 25 23:04 exec.fifo
-rw------- 1 root root 4661 Dec 25 23:04 state.json
```

`exec.fifo` 那行开头的 `p`，表示它是一根管道。`runc init` 换了根目录以后，本来已经看不到宿主机上的 `/run/runc`，所以这根管道是提前拿好、一路带进来的，就是上面的 7 号描述符。它那一行没有 `r` 也没有 `w`，说明只是先占住了这个文件的位置，还没有真正按读或写打开。

源码里，它在最后一刻做的事只有几行：

```go
fifoFile, err := pathrs.Reopen(l.fifoFile, unix.O_WRONLY|unix.O_CLOEXEC)
// ……检查 err
if _, err := fifoFile.Write([]byte("0")); err != nil {
// ……
return system.Exec(name, l.config.Args, l.config.Env)
```

第一行顺着占住的位置，以「只写」的方式把管道真正打开，它现在就卡在这里。等有人从另一头打开，它就写进去一个字符 `0`，然后 exec 成 notes。

## start 只做一件事

先猜一下：屋子已经布置好，`runc init` 正卡在管道的写端。`runc start` 需要做什么，才能让 notes 跑起来？

1. 重新读一遍 config.json，创建一个新进程去运行 notes
2. 从另一头打开管道，读走那个字节
3. 向 223 号发一个信号，让它继续

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

只要另一头有人打开，等搭档的一方就被唤醒，写入一个字节，随后自己执行 exec。start 不创建任何进程，也不再看 config.json。规范里专门写了一条：create 之后再改 config.json，对这个容器不起作用。

</details>

用 `strace` 看 `runc start` 和这根管道打了什么交道：

```console
$ strace -f -e trace=openat,read,unlinkat runc start notes-a 2>&1 | grep -A1 fifo
[pid   296] openat(AT_FDCWD, "/run/runc/notes-a/exec.fifo", O_RDONLY|O_CLOEXEC) = 7
[pid   296] read(7, "0", 512)           = 1
--
[pid   296] unlinkat(AT_FDCWD, "/run/runc/notes-a/exec.fifo", 0) = 0
...
$ ps -eo pid,ppid,stat,cmd | grep -v -e bash -e "ps -eo"
    PID    PPID STAT CMD
    223       1 Ssl  notes
$ ls -l --color=never /run/runc/notes-a; runc list; cat notes.log
total 8
-rw------- 1 root root 4661 Dec 25 23:04 state.json
ID          PID         STATUS      BUNDLE        CREATED                          OWNER
notes-a     223         running     /srv/bundle   2026-12-25T15:04:17.578572662Z   root
2026/12/25 15:04:17 notes v2: pid=1 host=notes-a, listening on :8080
```

打开读端，读到一个 `0`，删掉管道文件，就这么三步。

再看进程，编号还是 223，名字从 `runc init` 变成了 `notes`。没有新进程出现，它只是执行了那最后一次 exec。第一课讲过，exec 换掉的是里面的程序，编号不变。

（日志里的时间比 `ls` 显示的早了八个小时，是因为这个镜像里没有时区文件，notes 用的是世界标准时间。）

状态也从 `created` 变成了 `running`。你可能以为这个状态写在 `state.json` 里，其实不是，runc 每次都是现看现判断的：

```go
if !c.hasInit() {
	return c.state.transition(&stoppedState{c: c})
}
// The presence of exec fifo helps to distinguish between
// the created and the running states.
if _, err := os.Stat(filepath.Join(c.stateDir, execFifoFilename)); err == nil {
	return c.state.transition(&createdState{c: c})
}
return c.state.transition(&runningState{c: c})
```

先看那个进程还在不在，不在就是停了。在的话，再看管道文件还在不在，在就是刚创建，不在就是正在运行。

`state.json` 只记那些推断不出来的事：进程的编号和启动时刻，cgroup 的路径，几张入场券的位置。记启动时刻是为了防止认错人，编号会被内核重新分配，只有编号和启动时刻都对得上，才是原来那个进程。

## 中间的停顿留给谁

现在可以回答开头的问题了，为什么不一口气做完。

还记得停顿时看过的那一眼网络吗？只有一块回环网卡，runc 顺手替它打开了，除此之外什么都没有。这时如果 notes 已经跑起来，它会发现自己在一台没有网线的机器上。它要是启动时就得连数据库，立刻就会失败退出。

而给容器接网线这件事，runc 不会做，也不该由它来做。每家公司的网络都不一样，有的用网桥，有的直接接进机房的路由器。

有了这个停顿，就好办了。create 之后，容器的网络空间已经存在，入场券就在 `/proc/223/ns/net`，里面的程序还没有睁眼。上层软件从容地把网卡塞进去，配好地址和路由，再调用 start。notes 一醒来，看到的就是一台网络完好的机器。

这个空档，从第一课的 shell 重定向，到 `box` 的起跑线，再到这里的 create 和 start，我们已经见过三次了。区别只在于等待的时间越来越长，能插手的人越来越多。

> 接网线的时机也可以更早。containerd 在 Kubernetes 里的做法，是先单独建好一个网络空间并配好网络，再让容器直接加入它。第五、第六部分会看到为什么要这样安排。

## 三次接力

屋子是怎样布置出来的，还欠一个交代。notes-a 让它继续跑着，我用同一个 bundle 再创建一个，起名 `notes-t`，这回用 `strace` 从头跟着，跟到它启动为止，然后删掉。（两个容器的网络空间各是各的，所以都能监听 8080。）

`-e trace=` 列出只记哪些系统调用，`-o` 指定记进哪个文件：

```console
$ strace -f -o trace.txt -e trace=clone,unshare,prctl,execve,mount,pivot_root,sethostname,capset,mknodat,exit_group runc create --bundle bundle notes-t > t.log 2>&1 &
$ runc list
ID          PID         STATUS      BUNDLE        CREATED                          OWNER
notes-a     223         running     /srv/bundle   2026-12-25T15:04:17.578572662Z   root
notes-t     335         created     /srv/bundle   2026-12-25T15:04:18.196473076Z   root
$ runc start notes-t; sleep .5; runc list; cat t.log
...
notes-t     335         running     /srv/bundle   2026-12-25T15:04:18.196473076Z   root
2026/12/25 15:04:20 notes v2: pid=1 host=notes-a, listening on :8080
$ runc delete -f notes-t
```

主机名写在 `config.json` 里，所以 notes-t 报出来的仍是 notes-a。容器在 runc 这里登记什么名字，和它的主机名是两回事。

`trace.txt` 里的记录很长，我先挑出和进程有关的几行，最左边是进程的编号：

```console
323   execve("/usr/bin/runc", ["runc", "create", "--bundle", "bundle", "notes-t"], 0x7ffd8031dac8 /* 24 vars */) = 0
...
323   mknodat(AT_FDCWD, "/run/runc/notes-t/exec.fifo", S_IFIFO|0622) = 0
...
332   execve("/proc/self/fd/6", ["runc", "init"], 0xc00010ba00 /* 7 vars */ <unfinished ...>
...
332   prctl(PR_SET_NAME, "runc:[0:PARENT]"...) = 0
332   clone(child_stack=0x7fff874e0460, flags=CLONE_PARENT|SIGCHLD) = 334
334   prctl(PR_SET_NAME, "runc:[1:CHILD]") = 0
334   unshare(CLONE_NEWNS|CLONE_NEWCGROUP|CLONE_NEWUTS|CLONE_NEWIPC|CLONE_NEWPID|CLONE_NEWNET) = 0
334   clone(child_stack=0x7fff874e0460, flags=CLONE_PARENT|SIGCHLD) = 335
335   prctl(PR_SET_NAME, "runc:[2:INIT]") = 0
334   exit_group(0)                     = ?
332   exit_group(0)                     = ?
...
323   exit_group(0 <unfinished ...>
...
335   execve("/usr/bin/notes", ["notes"], 0xc0000229a0 /* 3 vars */ <unfinished ...>
```

323 号是我们敲的 `runc create`。它造好管道，生出 332 号，并 exec 成 `runc init`。接着 332 生出 334，334 又生出 335，然后 334 和 332 先后退出，只剩下 335。它就是 `runc list` 里停在管道上的那一个，最后一行，也是它 exec 成了 notes。

runc 很贴心地给三个进程起了名字，`0:PARENT`、`1:CHILD`、`2:INIT`。为什么要传这么多手？每一次都有不得不传的理由。

先说第二次，从 334 到 335。讲 PID 空间的时候我们见过，`unshare` 要来的新 PID 空间，自己进不去，只有之后生的孩子才会出生在里面。所以 334 开好了六类空间，还得再生一个 335，由它来当 1 号。

再说第一次，从 332 到 334。这一次是为了有人留在外面。如果要用 User Namespace，映射表必须由外面有权限的进程来写；而新空间里的 335，它在宿主机上的真实编号，也要由外面的人报告给 runc。332 就是这个留守的人，办完这两件事，它才退出。

`clone` 里那个 `CLONE_PARENT` 也有讲究，它让新进程的父亲变成「我的父亲」，而不是我。于是 332、334、335 全是 323 的孩子，彼此是兄弟。中间两个退出时，335 不会变成孤儿。

那么上限和 cgroup 是什么时候加的呢？332 一开始并没有急着往下走，它先停下来，等 323 从管道里递给它一份指令。323 趁这个工夫，把 332 放进了容器的 cgroup。之后生出的 334、335，自然也都在组里。这正是 `box` 里的起跑线。

之后的事都由 335 一个人完成，次序你已经很熟了：

```console
335   mount("", "/", 0xc000225f1c, MS_REC|MS_SLAVE, NULL) = 0
...
335   mount("proc", "/proc/thread-self/fd/15", "proc", 0, NULL) = 0
...
335   pivot_root(".", ".")              = 0
...
335   sethostname("notes-a", 7)         = 0
...
335   prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) = 0
...
335   capset({version=_LINUX_CAPABILITY_VERSION_3, pid=0}, {effective=1<<CAP_KILL|1<<CAP_NET_BIND_SERVICE|1<<CAP_AUDIT_WRITE, permitted=1<<CAP_KILL|1<<CAP_NET_BIND_SERVICE|1<<CAP_AUDIT_WRITE, inheritable=0}) = 0
```

先断开挂载传播，再挂 `/proc` 等文件系统，换根，改主机名，最后收走能力。和 `box` 的 ④ 到 ⑧ 几乎一一对应。把前后的事连起来，就是下面这张图：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/runc-life)

接力的代码本身，也藏着一处难处。runc 是用 Go 写的，可上面那段接力，源码里是一个 C 文件，叫 `nsexec.c`。Go 的源文件里可以夹一小段 C，它就是靠这样的几行 C 挂进去的：

```c
extern void nsexec();
void __attribute__((constructor)) init(void) {
	nsexec();
}
```

`constructor` 是编译器的一个标记，意思是程序一加载就先执行这个函数，比 Go 自己的初始化还要早。

为什么非要抢在前面？

问题出在线程上。Go 程序一启动，运行时就会悄悄开出好几个线程。而 Namespace 是记在每个任务自己的登记表里的，`unshare` 只对调用它的那一个线程生效。而且内核规定多线程的进程不许新建 User Namespace，也不许切换到别的 User Namespace 里去。

等 Go 的代码轮到执行时，进程里已经有一群线程了，一切都晚了。只有在它醒来之前，用 C 把空间都布置好，再放 Go 起来接着干，才能绕开这个麻烦。

上一课留过一个小尾巴，`ps` 的编号从 1 跳到了 7。现在答案也有了：335 在新的 PID 空间里是 1 号，Go 醒来后开的那几个线程，用掉了中间的几个编号。exec 成你的程序时，这些线程都消失了，编号却不会马上回头再用。

> 你可能注意到，332 执行的文件是 `/proc/self/fd/6`，不是 `/usr/bin/runc`。2019 年有人发现，容器里的恶意程序可以顺着这个正在运行的文件，反过来改写宿主机上的 runc。从那以后，runc 总是先给自己准备一份改不动的副本，再从副本启动。

## runc 走了，容器还在

最后回到一直在跑的 notes-a，把它的一生走完。停止容器，再清理：

```console
$ runc kill notes-a TERM; sleep .3; cat notes.log; runc list; ls /run/runc/notes-a
2026/12/25 15:04:17 notes v2: pid=1 host=notes-a, listening on :8080
2026/12/25 15:04:21 notes: got terminated, no new requests
2026/12/25 15:04:21 notes: bye
ID          PID         STATUS      BUNDLE        CREATED                          OWNER
notes-a     0           stopped     /srv/bundle   2026-12-25T15:04:17.578572662Z   root
state.json
$ runc start notes-a
time="2026-12-25T23:04:22+08:00" level=error msg="cannot start a container that has stopped"
$ runc delete notes-a; runc list; ls /run/runc
ID          PID         STATUS      BUNDLE      CREATED     OWNER
```

`runc kill` 就是发一个信号。进程退出后，状态变成 `stopped`，但状态目录和 cgroup 还留着，直到 `runc delete` 才清掉。停掉的容器也不能再次 start，进程已经没了，没有谁在管道那头等着，只能重新 create。

我们把这些命令连起来看：create、start、kill、delete，每一条都是启动、干完、退出。notes 运行的那段时间里，机器上并没有任何一个 runc 进程。

<strong>runc 像一支装修队，布置完就离开，容器运行期间没有任何 runc 进程守着它。</strong> 这样设计有它的道理，机器上跑一百个容器，也不需要一百个 runc 陪着占内存。

## 总结

`runc run` 其实是两半。

create 做完 exec 之前的所有事，靠三次接力造出一个 1 号进程，让它停在一根命名管道上。start 从另一头读走一个字节，1 号醒来，exec 成 notes。中间的停顿，留给上层软件去接网线。至于容器处于什么状态，runc 不做记录，只看进程和管道在不在。

可是「干完就走」也留下了一堆没人管的事。

刚才我们看到，`runc create` 一退出，容器的 1 号就过继给了宿主机的 1 号。那么 notes 以后崩溃了，退出码是多少，谁来收？它打印的日志，总得有人在另一头接着，谁来接？有人想知道容器还活着没有，该去问谁？

这些事需要一个一直守在旁边的进程。下一课，我们就来看这个守门人。

## 换个地方想一想

一台机器上，某个容器用 `runc list` 查到的状态一直是 `created`，日志是空的。宿主机负载正常。最可能发生了什么？

1. 程序启动后陷入了死循环，还没来得及打印日志
2. 上层软件调用过 create，却没有走到 start，比如中间接网络的步骤卡住或失败了
3. 镜像里缺少要运行的程序，所以起不来

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

状态是 created，说明管道文件还在，1 号仍停在门口，你的程序一行都没有执行，因此不可能是程序的死循环。缺少程序的话，create 这一步就会报错，容器根本留不下来。该去查的是两步之间谁在做事，通常是网络。

</details>

## 关联实测

- [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)：只运行随附的可信静态程序。实验未配置 seccomp 或 user namespace，也未验收不可信负载的安全边界。exitCode=0 来自程序打印，未另采集 wait 退出码。
- [版本命令分别问到了谁](observation-linux-runtime-versions.md)：本组未创建 containerd 任务或命名空间，也未验证 CRI、kubelet 与应用生命周期。客户端和服务端版本一致，只能用于版本与接口对照。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

2026-12-25 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，runc 1.3.3。「三次接力」一节跟踪的是同一会话里另起的第二个容器，编号另算。源码引自 runc v1.3.3，规范条文引自 runtime-spec v1.2.1。

- [OCI Runtime Specification：Runtime and Lifecycle](<https://github.com/opencontainers/runtime-spec/blob/v1.2.1/runtime.md>)：create 与 start 分开、各状态的定义、create 之后修改配置无效
- [runc：standard\_init\_linux.go](<https://github.com/opencontainers/runc/blob/v1.3.3/libcontainer/standard_init_linux.go>)：停在 exec.fifo 上、写入一个字节、随后 exec
- [runc：container\_linux.go](<https://github.com/opencontainers/runc/blob/v1.3.3/libcontainer/container_linux.go>)：状态由进程与管道文件推断
- [runc：nsexec.c](<https://github.com/opencontainers/runc/blob/v1.3.3/libcontainer/nsenter/nsexec.c>)：三个阶段各做什么，为什么要这样分
- [runc：nsenter README](<https://github.com/opencontainers/runc/blob/v1.3.3/libcontainer/nsenter/README.md>)：为什么要在 Go 运行时之前执行 C 代码
- [fifo(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/fifo.7.html>)：一头打开时会等待另一头
- [unshare(2) — Linux manual page](<https://man7.org/linux/man-pages/man2/unshare.2.html>)：PID 空间只对之后的孩子生效，多线程进程不能新建 User Namespace

上一篇：[运行标准：一个目录加一份 config.json，谁来跑都一样](oci-bundle.md) · 下一篇：[containerd 与 shim：容器身后的守门人](shim-task.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
