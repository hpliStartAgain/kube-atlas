# containerd 与 shim：容器身后的守门人

<a id="containerd-的-shim-在等谁退出"></a>
<a id="步骤-1先认接口"></a>
<a id="步骤-2关联自有-task"></a>
<a id="步骤-3找到父进程"></a>
<a id="步骤-4对照配置与执行"></a>
<a id="步骤-5回读资源与回收"></a>
<a id="runtime-v2-的接口边界"></a>
<a id="元数据不是一份进程表"></a>

第三部分 从手工到标准

runc 干完就走，那么容器崩溃了谁收退出码，日志谁来接，升级 containerd 的时候容器会不会一起停？这一课把 containerd 直接杀掉，看看是谁还守在 notes 旁边。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/shim-task) · 约 17 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课的结尾有些尴尬。runc 把屋子布置得妥妥当当，然后就走了，容器的 1 号进程成了孤儿，过继给宿主机的 1 号。

可是 notes 要跑很多天，这期间总有些事要人管。

它退出了，得有人去收尾，把退出码记下来，不然它会变成一个僵尸，也没人知道它是正常结束还是崩溃。它往标准输出里打印的日志，另一头得有人接着。有人想停掉它，或者进去执行一条命令，也得知道去找谁。

宿主机的 1 号不会做这些。它收养了太多孤儿，只管收尸，不管记账，更不知道哪一个是容器。所以，每个容器身边都要有一个守门人。这一课的问题是，由谁来当？

## 让 containerd 自己守着，行不行

最自然的想法是让 containerd 来守。它本来就常驻后台，管着机器上所有的镜像和容器，由它直接生出容器的进程，退出码和日志不就都有了吗？

早期的 Docker 差不多就是这样做的，结果碰到一个大麻烦。

守门人和容器绑在了一起。后台程序也是程序，要升级，要改配置，也会崩溃。它一重启，手里握着的管道就全断了，和孩子的父子关系也没了。为了给管理程序打一个补丁，得把机器上所有业务容器都停一遍，谁也接受不了。

那就把它拆成两个角色。一个负责管理，功能多，代码多，可以随时重启。另一个只负责守门，功能少到几乎不需要升级，每个容器配一个，和容器同生共死。

后面这个角色，在 containerd 里就叫 shim，本义是垫在两个零件之间的薄片。

## 每个容器配一个

我们用 containerd 起一个 notes，`--log-uri` 让它把日志存进一个文件，最后的 `notes-a` 是容器的名字。再看进程：

```console
$ ctr run -d --net-host --log-uri file:///srv/notes.log registry.lab:5000/notes:v2 notes-a
$ ps -eo pid,ppid,stat,cmd | grep -v -e bash -e "ps -eo"
    PID    PPID STAT CMD
     16       1 Sl   containerd -c /run/containerd/config.toml
    194       1 Sl   /usr/bin/containerd-shim-runc-v2 -namespace default -id notes-a -address /run/containerd/containerd.sock
    218     194 Ssl  notes
$ curl localhost:8080; ctr containers ls; ctr tasks ls
# my notes
CONTAINER    IMAGE                         RUNTIME                  
notes-a      registry.lab:5000/notes:v2    io.containerd.runc.v2    
TASK       PID    STATUS    
notes-a    218    RUNNING
```

请注意第二列，也就是每个进程的父亲。notes 的父亲是 194 号，名字很长，叫 `containerd-shim-runc-v2`，它就是 shim。而 shim 的父亲是 1 号，并不是 containerd。

这就很有意思了。明明是我让 containerd 启动的容器，可在进程的家谱上，containerd 和它们没有任何血缘关系。containerd 单独在一边，shim 和 notes 自成一家在另一边，两边只靠一个套接字通话。

（命令里的 `-namespace default` 是 containerd 自己的分组，用来区分不同的使用者，和内核的 Namespace 无关，只是重名。）

## 孩子是怎样交到 shim 手里的

家谱怎么会长成这样？起容器之前，我已经让 `strace` 盯住了 containerd，把它和它的后代启动了哪些程序都记进文件。现在翻出来看，参数太长的地方用省略号截短：

```console
186   execve("/usr/bin/containerd-shim-runc-v2", ["/usr/bin/containerd-shim-runc-v2", ..., "-id", "notes-a", "start"], ...) = 0
191   prctl(PR_SET_CHILD_SUBREAPER, 1)  = 0
194   execve("/usr/bin/containerd-shim-runc-v2", ["/usr/bin/containerd-shim-runc-v2", "-namespace", "default", "-id", "notes-a", "-address", "/run/containerd/containerd.sock"], ...) = 0
198   prctl(PR_SET_CHILD_SUBREAPER, 1)  = 0
206   execve("/usr/bin/runc", ["runc", "--root", ..., "create", "--bundle", ..., "notes-a"], ...) = 0
...
216   execve("/proc/self/fd/6", ["runc", "init"], ...
...
226   execve("/usr/bin/runc", ["runc", "--root", ..., "start", "notes-a"], ...) = 0
218   execve("/usr/bin/notes", ["notes"], ...
```

第一行，containerd 启动了一个 shim，参数末尾是 `start`。它的任务只有一个，就是再启动一个真正的 shim，也就是第三行的 194，随后自己退出。194 失去了父亲，过继给 1 号，从此和 containerd 脱离了关系。

（191、198 这类编号，是那几个进程里的线程，看它们前面最近的一次 execve 就知道属于谁。）

接下来是老熟人。194 依次调用了 `runc create` 和 `runc start`，正是上一课拆开看的两步。最后一行，218 号 exec 成了 notes。

可是按上一课的结论，`runc create` 一退出，218 就成了孤儿，应该过继给宿主机的 1 号才对。为什么它现在的父亲是 shim？

原因在 `PR_SET_CHILD_SUBREAPER` 那一行。第一课说过，失去父亲的进程默认会过继给 1 号。「默认」两个字后面有一个例外，就是这个系统调用。进程用它在登记表里举一次手，意思是：我的后代如果成了孤儿，先交给我。这样的进程叫子收割者。

于是 `runc create` 退出时，内核顺着家谱往上找，碰到的第一个举手的人是 shim，notes 就过继给了它。

有了父子关系，收尾就顺理成章。孩子一退出，内核会给父亲发 `SIGCHLD` 信号，shim 收到以后就去收：

```go
switch s {
case unix.SIGCHLD:
	if err := reaper.Reap(); err != nil {
		logger.WithError(err).Error("reap exit status")
	}
```

`Reap` 把所有已经退出的孩子收走，记下各自的退出码，再把消息告诉 containerd。

除了孩子，shim 手里还握着另一样东西，容器的输出。启动时我让日志存进了 `/srv/notes.log`，它是怎么走到那里的？看看两边的描述符，先是 notes 的 218 号，再是 shim 的 194 号：

```console
$ cat notes.log
2026/12/25 15:04:24 notes v2: pid=1 host=node-1, listening on :8080
$ ls -l --color=never /proc/218/fd | grep -E ' [012] ->' | cut -c40-; ls -l --color=never /proc/194/fd | grep -E 'notes.log|pipe' | cut -c40-
0 -> /dev/null
1 -> pipe:[296272104]
2 -> pipe:[296272105]
11 -> pipe:[296272104]
12 -> /srv/notes.log
13 -> pipe:[296272105]
```

（日志里的主机名是 node-1，因为 `ctr` 没有替它另取主机名，用的还是宿主机的。）

前三行是 notes 的，它的 1 号标准输出是一根管道，尾号 104。后三行是 shim 的，它的 11 号正是同一根管道的另一头，12 号是日志文件。

所以日志走的路是：notes 写进管道，shim 从管道里读出来，再写进文件。notes 自己从不知道日志最后落在哪里。假如管道的另一头没人读，管道装满以后，notes 就会卡在打印日志这一步上，动弹不得。守着这根管道，也是 shim 的本分。

## 把 containerd 杀掉

现在可以检验这个设计了。`pkill` 按名字找进程发信号，`-x` 要求名字完全一致，后面还会用到 `-f`，它按整条命令行来找。

先猜一下：notes 正在运行，我用 `kill -9` 杀掉 containerd。会发生什么？

1. notes 立刻退出，因为管理它的程序没了
2. notes 照常提供服务，但暂时没法用 ctr 查看和操作它
3. notes 变成僵尸，等 containerd 回来才恢复

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

notes 的父亲是 shim，日志管道的另一头也在 shim 手里，containerd 的死活和它没有直接关系。受影响的只有管理动作，因为 ctr 要找的是 containerd。

</details>

```console
$ pkill -9 -x containerd; sleep .3; ps -eo pid,ppid,stat,cmd | grep -v -e bash -e "ps -eo"
    PID    PPID STAT CMD
    194       1 Sl   /usr/bin/containerd-shim-runc-v2 -namespace default -id notes-a -address /run/containerd/containerd.sock
    218     194 Ssl  notes
$ curl localhost:8080; ctr tasks ls
# my notes
ctr: failed to dial "/run/containerd/containerd.sock": connection error: desc = "transport: error while dialing: dial unix /run/containerd/containerd.sock: connect: connection refused"
```

16 号没了，shim 和 notes 纹丝不动，`curl` 照样有回应。只有 `ctr` 报错，说连不上那个套接字。

再把 containerd 启动起来：

```console
$ containerd -c /run/containerd/config.toml &
$ ctr tasks ls; ps -eo pid,ppid,stat,cmd | grep -v -e bash -e "ps -eo"
TASK       PID    STATUS    
notes-a    218    RUNNING
    PID    PPID STAT CMD
    194       1 Sl   /usr/bin/containerd-shim-runc-v2 -namespace default -id notes-a -address /run/containerd/containerd.sock
    218     194 Ssl  notes
    291       1 Sl   containerd -c /run/containerd/config.toml
```

新的 containerd 是 291 号，它一醒来就认出了 218，状态是 `RUNNING`。它是怎么知道的？

每个容器的 bundle 目录里，除了 `config.json`，还有一个叫 `address` 的小文件，里面写着对应的 shim 在哪个套接字上听着。containerd 启动时把这些目录扫一遍，按地址挨个打电话过去问：你还在吗，你守的那个怎么样了？

<strong>容器活多久，取决于 shim，不取决于 containerd。</strong> 所以给生产机器升级 containerd，业务容器不必停。

> 用 systemd 管理 containerd 时，还需要一处配合。systemd 停止一个服务，默认会把它名下所有进程一起杀掉，shim 也在其中。所以 containerd 自带的服务文件里写了一行 `KillMode=process`，意思是只杀主进程。自己改写过服务文件的话，不要把这行弄丢。

这也能帮你判断一类故障。机器上的老容器都好好的，新的却怎么也起不来，查状态的命令全部超时，这时候该怀疑的是 containerd，业务程序多半没有问题。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/shim-task)

## container 是档案，task 是活人

刚才你可能注意到，`ctr` 有两条相似的命令，`containers ls` 和 `tasks ls`。为什么要分成两份？

我们让 notes 正常退出，看这两份名单怎样变化：

```console
$ ctr tasks kill -s SIGTERM notes-a; sleep .5; ctr tasks ls; ps -eo pid,ppid,stat,cmd | grep -v -e bash -e "ps -eo"
TASK       PID    STATUS    
notes-a    218    STOPPED
    PID    PPID STAT CMD
    194       1 Sl   /usr/bin/containerd-shim-runc-v2 -namespace default -id notes-a -address /run/containerd/containerd.sock
    291       1 Sl   containerd -c /run/containerd/config.toml
```

notes 已经从进程表里消失了，shim 却还在。它在等人来问结果，状态 `STOPPED` 和退出码，都是它替死者保管的。

等我们把结果取走，它的任务才算完：

```console
$ ctr tasks delete notes-a; ctr tasks ls; ctr containers ls; ps -eo pid,ppid,stat,cmd | grep -v -e bash -e "ps -eo"
TASK    PID    STATUS    
CONTAINER    IMAGE                         RUNTIME                  
notes-a      registry.lab:5000/notes:v2    io.containerd.runc.v2    
    PID    PPID STAT CMD
    291       1 Sl   containerd -c /run/containerd/config.toml
$ ctr tasks start -d notes-a; sleep .3; ctr tasks ls; curl localhost:8080
TASK       PID    STATUS    
notes-a    480    RUNNING
# my notes
```

`tasks delete` 之后，shim 也退出了，task 名单空了，而 container 名单里那一行还在。我们凭着它又启动了一次，新的编号是 480。

现在就分得清了。container 是一份档案，写着用哪个镜像、哪份快照、怎样的 `config.json`，它不占内存，也不会运行。task 是照着档案跑起来的那一次进程，会退出，退了可以再来一次。

加上前两节课见过的，containerd 手里一共有四份清单：

| 清单 | 记的是什么 | 哪一课见过 |
| --- | --- | --- |
| 内容 | 下载来的压缩包，按摘要存放 | 镜像 |
| 快照 | 解开后的每一层，以及各个容器的可写层 | 镜像 |
| 容器 | 档案：镜像、快照、运行要求 | 这一课 |
| 任务 | 正在运行或刚刚结束的进程，由 shim 守着 | 这一课 |

退出码能不能原样传回来，也可以验证一下。另起一个叫 `x` 的容器，`--rm` 让它跑完就删，里面的 shell 打印一句话，然后以 3 退出：

```console
$ ctr run --rm --net-host registry.lab:5000/notes:v2 x sh -c "echo hi; exit 3"; echo $?
hi
3
```

`hi` 沿着管道出来了，3 也一路传到了最外层的 shell。它先由内核交给 shim，再到 containerd，再到 ctr，每一步都没有丢。

> 如果恰好在 containerd 停着的时候，容器也退出了，结果可能就取不回来。我试过这个次序：containerd 1.7.29 重启后，发现那个 shim 名下已经没有进程，会把它当作遗留物清掉，task 名单里查不到，退出码也就丢了。所以升级要挑业务平稳的时候，尽量快。

## 守门人自己死了呢

containerd 可以随便杀，那 shim 呢？它是全程唯一守在容器身边的进程，要是它没了，会怎样？

先猜一下：这一次杀掉 shim，notes 会怎样？

1. 照常运行，和刚才杀 containerd 一样
2. 被杀掉，containerd 发现 shim 断了联系，会把容器一起清理干净
3. 过继给 containerd，由它继续守着

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

shim 死后，notes 的退出码再没有人能收到，日志管道的另一头也断了，它成了一个没人管得住的进程。与其留着一个状态不明的容器，containerd 选择清理掉它，再由上层决定要不要重新启动。

</details>

```console
$ cp .containerd.log before.log; pkill -9 -f containerd-shim; sleep 1.5; ps -eo pid,ppid,stat,cmd | grep -v -e bash -e "ps -eo"
    PID    PPID STAT CMD
    291       1 Sl   containerd -c /run/containerd/config.toml
$ ctr tasks ls; ctr containers ls; curl localhost:8080
TASK    PID    STATUS    
CONTAINER    IMAGE                         RUNTIME                  
notes-a      registry.lab:5000/notes:v2    io.containerd.runc.v2    
curl: (7) Failed to connect to localhost port 8080: Connection refused
$ diff before.log .containerd.log | grep shim
> time="2026-12-25T23:04:27.178822086+08:00" level=info msg="shim disconnected" id=notes-a namespace=default
> time="2026-12-25T23:04:27.178862246+08:00" level=warning msg="cleaning up after shim disconnected" id=notes-a namespace=default
> time="2026-12-25T23:04:27.178874290+08:00" level=info msg="cleaning up dead shim" namespace=default
```

containerd 还是 291 号，notes 却和 shim 一起消失了，8080 上已经没有人在听。

动手之前我把 containerd 的日志复制了一份，`diff` 打出来的就是之后新增的几行，经过写得很清楚：shim 断了联系，接着清理。

它一直连着 shim 的套接字，对方一断线，它立刻就知道了，随即清理残局。档案还在，需要的话可以马上再起一个。

所以 shim 必须足够小，足够稳定。它要做的事就那么几件，代码很少改动。每个容器配一个，要多占一点内存，我量到的是 12 MB，换来的是互不牵连。

## Docker、containerd 和 runc，到底谁是谁

到这里，这几个总是一起出现的名字，可以一次理清了。

你敲 `docker run`，命令交给 Docker 的后台程序。它管构建、管网络、管各种好用的功能，但自己并不启动容器，而是交给 containerd。containerd 管镜像、快照和容器的档案，它也不直接碰进程，而是为每个容器请一个 shim。shim 再调用 runc，由 runc 去和内核打交道，布置好就离开。

一条命令经过四个人的手，每个人只做自己那一段。前面几课我用的 podman 走的是另一条路，它没有常驻的后台程序，但最底下同样是一个守门的小进程，加上 runc 或 crun。

那 Kubernetes 呢？它在每台机器上也有一个负责起容器的程序，要的只是「拉镜像、起容器、停容器」这几个动作，用不着 Docker 上层的那些功能。于是它定了一套接口，叫 CRI，全称是 Container Runtime Interface，谁实现了这套接口，就可以直接接上。containerd 实现了它，所以如今的 Kubernetes 节点上，常常只有 containerd，没有 Docker。

现在你只需要知道有这么一个接口，第五部分会从 Kubernetes 那一头，重新走一遍这条路。

## 总结

runc 离开以后，一直守着容器的进程叫 shim。

shim 举手做了子收割者，所以容器的 1 号归它收养。它收退出码，接住日志，等着别人来问话。containerd 只通过套接字和它联系，因此能随时重启。管理的归管理，守门的归守门，两者的寿命被拆开了。

到这里，第三部分也走完了。我们从一个手工拼的 `box` 出发，把根目录变成了镜像，把写死的要求变成了 `config.json`，把一口气做完的启动拆成两步，又给它配上了守门人。<strong>系统调用还是那几个，多出来的是标准和分工。</strong> 靠着它们，这个只有你会用的小程序，才成了别人拿来就能放心用的东西。

可是有一件事，我一直在绕着走。

这一课里每次启动 notes，我都加了 `--net-host`，让它和宿主机共用网络。不加会怎样，上一课在停顿处看过一眼：容器自己的网络空间里，只有一块孤零零的回环网卡。它能和自己说话，外面谁也找不到它，它也到不了任何地方。

最早的那个麻烦也还悬着：两个 notes 都想要 8080，第二个就是起不来。要让每个容器都有自己的 8080，又能互相访问，就得给它们接上网线。

下一部分，我们从第一根线开始接。

## 换个地方想一想

某台机器要紧急升级 containerd。同事担心业务中断，提议先把所有容器停掉，升级完再启动。你怎么看？

1. 他是对的，containerd 是容器的父进程，重启它容器必然退出
2. 不必停。容器的父亲是各自的 shim，重启 containerd 期间业务照常运行，只是暂时不能新建和管理容器；升级前要确认服务文件里是 KillMode=process
3. 不必停，而且升级期间照样可以新建容器，因为 shim 会代替它工作

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

shim 和 containerd 没有父子关系，这正是把守门人独立出来的目的。不过 systemd 默认会连带杀掉服务名下的全部进程，服务文件写错就会前功尽弃，值得先看一眼。新建容器需要 containerd 准备快照和 bundle，它停着的时候做不了。

</details>

## 关联实测

- [版本命令分别问到了谁](observation-linux-runtime-versions.md)：本组未创建 containerd 任务或命名空间，也未验证 CRI、kubelet 与应用生命周期。客户端和服务端版本一致，只能用于版本与接口对照。
- [从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。此项只在实验所在节点获得授权后只读执行，普通集群实验不要求宿主权限。containerd metadata 未单独采集，CRI 返回 status.id 的显式比较也未单独归档，只展示已保存的关联关系。

## 来源

2026-12-25 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，containerd 1.7.29、runc 1.3.3。实验用的 containerd 是单独起的一个，数据目录与套接字和系统自带的分开。源码引自 containerd v1.7.29。

- [containerd：Runtime v2](<https://github.com/containerd/containerd/blob/v1.7.29/runtime/v2/README.md>)：shim 的职责、start 与 delete 命令、address 文件
- [containerd：shim\_unix.go](<https://github.com/containerd/containerd/blob/v1.7.29/runtime/v2/shim/shim_unix.go>)：收到 SIGCHLD 后收取退出码
- [containerd：shim\_load.go](<https://github.com/containerd/containerd/blob/v1.7.29/runtime/v2/shim_load.go>)：重启后重新连接 shim，以及清理名下没有进程的 shim
- [containerd.service](<https://github.com/containerd/containerd/blob/v1.7.29/containerd.service>)：KillMode=process
- [PR\_SET\_CHILD\_SUBREAPER(2const) — Linux manual page](<https://man7.org/linux/man-pages/man2/PR_SET_CHILD_SUBREAPER.2const.html>)：孤儿过继给最近的子收割者
- [Kubernetes：Container Runtime Interface](<https://kubernetes.io/docs/concepts/containers/cri/>)：CRI 是什么
- [Dockershim Removal FAQ](<https://kubernetes.io/blog/2022/02/17/dockershim-faq/>)：Kubernetes 不再经过 Docker 的由来

## 相关的值班

- [刚报完创建超时，容器名又说被占了](cri-timeout.md)

上一篇：[runc 的一生：创建和启动，为什么是两件事](runc-life.md) · 下一篇：[Network Namespace 与 veth：给容器接出第一根网线](veth-pair.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
