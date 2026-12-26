# 1 号进程与信号：为什么停一个容器总要等十秒

<a id="谁收到停止信号谁回收子进程"></a>
<a id="步骤-1比较启动脚本和-exec-后的身份"></a>
<a id="步骤-2进入既有空间后检查-ppid"></a>
<a id="步骤-3先看-sigterm再解释强制退出"></a>
<a id="步骤-4把僵尸状态和仍在运行业务分开"></a>
<a id="步骤-5映射到-pod-的停止时间线"></a>
<a id="信号语义需要目标和发送者两个坐标"></a>
<a id="wait-与停止业务是两个完成条件"></a>

第二部分 容器的本质

停止容器时卡上整整十秒，最后还是被强杀，这几乎是每个用过容器的人都见过的事。原因藏在内核给 1 号进程的一项特殊待遇里，而解决它，要从启动脚本和程序两头动手。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/signals) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课结尾我留了一句话：一个程序坐上容器里 1 号的位置以后，有人礼貌地请它退出，它却可能毫无反应。

这句话说的就是下面这个现象。用过 Docker 的人多半都见过：敲下 `docker stop`，终端停在那里不动，过了十秒，容器才没了。里面跑的明明只是个小服务，既没有数据要保存，也没有连接要断开，这十秒在等什么？

## 把那十秒重现出来

先弄清 `docker stop` 做了什么。它的规矩很简单：先发一个 15 号信号，请容器里的 1 号进程退出；等一段时间，默认十秒；如果还没走，再发一个 9 号信号，强制结束。

我们写一个小脚本 `stop.sh`，照着这个规矩做。`kill -0` 不会真的发信号，它只检查那个进程还在不在；`SECONDS` 是 bash 自带的变量，记着脚本已经运行了几秒：

```console
$ cat stop.sh
# 用法：stop.sh 编号。先礼后兵，最多等 10 秒
kill -TERM $1
for i in $(seq 10); do
  kill -0 $1 2>/dev/null || { echo "gone after ${SECONDS}s"; exit; }
  sleep 1
done
echo "still there after ${SECONDS}s, sending KILL"
kill -KILL $1
```

拿它停一个直接在宿主机上运行的 notes：

```console
$ ./notes &
2026/12/26 01:54:09 notes: pid=4168158, listening on :8080
$ bash stop.sh 4168158
gone after 0s
$ wait 4168158; echo exit=$?
exit=143
```

一秒都没用到。退出码 143，按第一课的算法是 128 加 15，说明它是被 15 号信号结束的。

再来看容器里的情形。真实的服务很少直接启动，通常外面会包一个启动脚本，先做点准备工作：

```console
$ cat start.sh
echo "preparing ..."
./notes
```

我们用上一课的 `unshare`，让这个脚本在新的 PID 空间里当 1 号：

```console
$ unshare --pid --fork --mount-proc bash start.sh &
preparing ...
2026/12/26 01:54:09 notes: pid=2, listening on :8080
$ ps -o pid,ppid,args -p 4168171,4168172
    PID    PPID COMMAND
4168171 4168169 bash start.sh
4168172 4168171 ./notes
$ grep NSpid /proc/4168171/status /proc/4168172/status
/proc/4168171/status:NSpid:	4168171	1
/proc/4168172/status:NSpid:	4168172	2
```

看清楚两个编号：在里面当 1 号的是 bash，在宿主机上叫 4168171；notes 是它生的孩子，在里面是 2 号。

停容器，停的是 1 号，所以我们对 4168171 用同一个脚本。最后取退出码时，等的却是 4168169。上面的 `PPID` 一栏写着，它是 4168171 的父亲，也就是我们放到后台的那个 `unshare`。shell 的 `wait` 只能等自己的孩子，而 `unshare` 会等里面的 1 号结束，再把它的退出码原样交出来：

```console
$ bash stop.sh 4168171
still there after 10s, sending KILL
$ pgrep -cx notes
0
$ wait 4168169; echo exit=$?
exit=137
```

十秒出现了。前十秒它纹丝不动，最后靠 9 号信号才结束。退出码 137，是 128 加 9。notes 也跟着没了，因为 1 号一走，整个空间都要清空，上一课讲过。

后面还有几组同样的实验，我就不再每次都用 `ps` 查编号了。规律都一样：信号发给里面的 1 号，`wait` 等外面的 `unshare`，后者的编号正好小 2。

同一个 15 号信号，发给 notes 立刻生效，发给这个 bash 石沉大海。信号到底是怎么一回事？

## 信号就是登记表上的一个记号

信号是内核提供的一种很简陋的通知方式。它没有内容，只有一个编号，编号就是全部信息。常用的没有几个：15 号 SIGTERM，请你退出；9 号 SIGKILL，强制结束；2 号 SIGINT，你在终端里按 Ctrl+C 时发出的就是它；17 号 SIGCHLD，你有一个孩子结束了。

`kill` 这个命令名字取得很凶，其实它的工作只是「给某个进程发一个信号」，发几号由你定，不写就是 15 号。

发送的过程分两步，这两步要分开看。

第一步，发送方通过系统调用请内核办事。内核找到对方的登记表 `task_struct`，那上面有一张位图，叫 pending，意思是「待处理」。每个信号占一位，内核把对应的那一位置成 1，发送就算完成了。发送方不会等对方处理，也不知道对方会怎么处理。

第二步发生在接收方那边。它可能正在运行，也可能在睡觉，睡着的会被内核叫醒。每当一个进程从内核态返回用户态，内核都会顺便看一眼它的位图，发现有待处理的信号，就在回去之前先把这件事办了。

所以，信号是对方在自己的执行过程中处理的，没有谁闯进去打断它的代码。

位图还带来一个后果：一位只能表示「有」或「没有」。同一个信号连着来了三次，而对方还没来得及处理，记下来的仍然只是一个 1。这一点记一下，讲到收尾时会用到。

那么「把这件事办了」，具体怎么办？有三种可能。

- 默认动作。程序没有做过任何安排，内核按规定处理。SIGTERM、SIGINT、SIGKILL 的默认动作都是结束进程，SIGCHLD 的默认动作是什么都不做。
- 忽略。程序事先声明过，这个信号我不要。
- 处理函数。程序事先登记了一个函数，信号来了就跳去执行它，执行完再接着干原来的事。

9 号信号是个例外，它不允许忽略，也不允许登记处理函数，永远是结束进程。留着它，是为了让管理员总有最后一招。

按这套规则，bash 没有登记过 SIGTERM 的处理函数，收到以后应该按默认动作结束才对。它为什么没有？

## 1 号进程的特殊待遇

因为它是 1 号。

我们直接看内核在投递信号之前的一段检查，在 `kernel/signal.c` 的 `sig_task_ignored()` 里：

```c
if (unlikely(t->signal->flags & SIGNAL_UNKILLABLE) &&
    handler == SIG_DFL && !(force && sig_kernel_only(sig)))
	return true;
```

返回 `true` 的意思是，这个信号不用送了，直接丢掉。

条件有三个，要同时满足。第一，目标进程带着 `SIGNAL_UNKILLABLE` 标记。这个标记是谁打上的呢？在创建进程的代码 `kernel/fork.c` 里：

```c
if (is_child_reaper(pid)) {
	ns_of_pid(pid)->child_reaper = p;
	p->signal->flags |= SIGNAL_UNKILLABLE;
}
```

`is_child_reaper(pid)` 判断的是，新进程在自己的 PID 空间里是不是 1 号。是，就记下它是这个空间的收尾人，同时打上「杀不死」的标记。宿主机的 1 号有，每个容器的 1 号也都有。

第二，`handler == SIG_DFL`，它没有为这个信号登记处理函数，处在默认状态。

第三，要排除一种情况：这个信号是 `force` 的，并且是 `sig_kernel_only` 的。`sig_kernel_only` 指的是 9 号和 19 号，19 号 SIGSTOP 是强制暂停，这两个都不能被程序干预。`force` 表示信号来自外层空间，或者由内核自己发出。

把它翻译成一句话：<strong>对容器里的 1 号进程，没有登记处理函数的信号一律丢掉，只有从外面来的强杀例外。</strong>

内核为什么要偏袒 1 号？道理上一课已经讲过，1 号是整个空间的根，它一死，所有进程陪葬。宿主机上如果有人误发了一个信号给 1 号，默认动作一执行，整台机器就崩了。所以内核的态度是：1 号没有明确说过自己会处理的信号，就当发错了。

这个保护对宿主机的 1 号来说非常合理，因为担任这个角色的是专门写的 init 程序，比如 systemd，该处理的信号它都登记过。到了容器里，坐在 1 号位置上的却常常是一个普通程序，它从来没想过自己会享受这种待遇。

先猜一下：现在钻进容器里面，也就是和 1 号同处一个 PID 空间，执行 kill -KILL 1，发送 9 号信号给 1 号。会怎样？

1. 1 号立刻结束，9 号信号谁也挡不住
2. 没有任何反应，也没有报错
3. 报错，提示没有权限

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

9 号信号能杀掉 1 号的条件是「来自外层空间」。从里面发，force 不成立，三个条件全部满足，信号被悄悄丢掉。发送方不会得到错误提示，因为按规矩它的请求已经被受理了。所以容器里的进程没法把自己的 1 号杀掉，只有宿主机可以。

</details>

```console
# echo $$
1
# kill -KILL 1
# kill -TERM 1
# echo "still here, pid=$$"
still here, pid=1
```

9 号也好，15 号也好，都没有任何效果。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/signals)

那么我怎么知道一个程序有没有登记处理函数？内核在 `/proc/PID/status` 里写着，有一行叫 `SigCgt`，Cgt 是 caught 的缩写，表示这个进程准备自己处理哪些信号。它也是一张位图，用十六进制写出来，从右往左数第 15 位就对应 15 号信号。

写几行 Python 把它读出来，比较一个 `sleep` 和一个 notes：

```console
$ cat sigs.py
import signal, sys
for pid in sys.argv[1:]:
    s = dict(l.split(':\t', 1) for l in open(f'/proc/{pid}/status') if ':\t' in l)
    mask = int(s['SigCgt'], 16)
    bit = mask >> (signal.SIGTERM - 1) & 1                # 15 号信号看从右数第 15 位
    print(f"{s['Name'].strip():6} SigCgt={s['SigCgt'].strip()}  SIGTERM handler: {'yes' if bit else 'no'}")
$ python3 sigs.py 4168518 4168519
sleep  SigCgt=0000000000000000  SIGTERM handler: no
notes  SigCgt=fffffffd7fc1fefd  SIGTERM handler: yes
```

`sleep` 一个都没登记。notes 却登记了一大片，可是我们写的那三十来行代码里，明明没有一个字提到信号。

这是 Go 语言的运行时替它做的。每个 Go 程序启动时，运行时都会给绝大多数信号装上自己的处理函数；如果程序没有另外交代，收到 15 号信号，运行时就让进程结束。

所以，notes 自己当 1 号，反倒没有问题：

```console
$ unshare --pid --fork --mount-proc ./notes &
2026/12/26 01:54:21 notes: pid=1, listening on :8080
$ bash stop.sh 4168540
gone after 0s
$ wait 4168538; echo exit=$?
exit=143
```

它登记过处理函数，内核不会丢它的信号。换成一个用 C 写的、没有处理信号的程序，就会像 bash 一样等满十秒。语言和运行时不同，表现就不同，所以遇到具体的程序，看一眼 `SigCgt` 比猜要可靠。

现在可以完整解释开头那十秒了，其中有两层原因叠在一起。

第一层，1 号是 bash，它没有登记 15 号信号的处理函数，信号到了内核就被丢掉了。

第二层，就算 bash 收到了，它也不会转告 notes。信号只发给指定的那个进程，父进程没有义务替孩子传话。notes 自始至终不知道有人想让它停下来，直到整个空间被清空。

## 走得快，不等于走得体面

怎么修？先别急着改启动脚本。我们看看 notes 自己走得怎么样。

刚才它当 1 号时零秒退出，看起来很理想。可是，如果这时它手上正好有一个没处理完的请求呢？

写一个慢吞吞的客户端，它要记一句 `buy milk`，先发出前一半，停两秒，再发后一半：

```console
$ cat slow.py
import socket, sys, time
s = socket.create_connection(("127.0.0.1", 8080))
s.sendall(b"POST / HTTP/1.1\r\nHost: notes\r\nContent-Length: 9\r\nConnection: close\r\n\r\nbuy ")
time.sleep(2)                       # 正文只发了一半，停两秒
try:
    s.sendall(b"milk\n")
    print("reply:", s.recv(200).split(b"\r\n")[0].decode() or "(connection closed)")
except OSError as e:
    print("reply:", e)
```

在它停顿的时候，给 notes 发 15 号信号：

```console
$ unshare --pid --fork --mount-proc ./notes &
2026/12/26 01:54:21 notes: pid=1, listening on :8080
$ python3 slow.py &
$ date +%T.%N; kill -TERM 4168555
01:54:22.491432738
reply: (connection closed)
$ wait 4168553; echo exit=$?
exit=143
$ cat notes.txt
buy 
```

客户端没有得到任何答复，连接直接断了。更糟的是文件里留下了半句话 `buy `，既不是没写，也不是写完。

这不是 notes 的代码写错了，是它没有机会把手上的事做完。每次升级、每次缩容、每次机器维护，都要停掉旧的进程。如果每次停止都会砍掉几个请求，用户迟早会来找你。

所以，一个像样的服务收到「请你退出」以后，应该按顺序做三件事：先关掉监听，不再接新的请求；把手上已经接到的请求做完；然后自己退出，退出码为 0。这叫优雅退出。

从这里开始，我们的 notes 有了第二版，叫 v2。和这一课有关的是下面几行，`……` 处省略了别的：

```go
stop := make(chan os.Signal, 1)
signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
// ……
go func() {
	s := <-stop
	log.Printf("notes: got %v, no new requests", s)
	// ……
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	server.Shutdown(ctx) // 关掉监听，等手上的请求做完
	close(done)
}()
```

`signal.Notify` 告诉 Go 运行时：15 号和 2 号信号不要按你的办法处理，交给我。后面那段平时一直等着，信号一到，就调用 `server.Shutdown`。这个函数会先关闭监听，再等所有正在处理的请求结束，最多等 10 秒。

v2 还做了几件别的事，比如在每个回答里附上自己的主机名，在笔记前面加一行标题 `# notes`，我们用到时再说。现在删掉那半句话，用同一个客户端再试一次：

```console
$ rm notes.txt
$ unshare --pid --fork --mount-proc ./notes2 &
2026/12/26 01:54:24 notes v2: pid=1 host=node-1, listening on :8080
$ python3 slow.py &
$ date +%T.%N; kill -TERM 4168647
01:54:24.973489688
2026/12/26 01:54:24 notes: got terminated, no new requests
$ curl -m 1 localhost:8080
curl: (7) Failed to connect to localhost port 8080: Connection refused
reply: HTTP/1.1 200 OK
$ wait 4168645; echo exit=$?
2026/12/26 01:54:26 notes: bye
exit=0
$ cat notes.txt
buy milk
```

收到信号以后，新来的 `curl` 被拒绝了，7 是它给「连不上」编的号，`-m 1` 只是让它最多等 1 秒。而已经在处理的那个请求，等到了后半句，得到了 200 的答复，文件里是完整的 `buy milk`。做完这些，notes 才说了一声 bye，以 0 退出。

## 把 1 号的位置让给真正的服务

程序这一头改好了，再回来改启动脚本。如果 1 号仍然是 bash，v2 写得再好也收不到信号。

最简单的办法只要改一个词，在最后一行前面加上 `exec`：

```console
$ cat start2.sh
echo "preparing ..."
exec ./notes2
$ unshare --pid --fork --mount-proc bash start2.sh &
preparing ...
2026/12/26 01:54:26 notes v2: pid=1 host=node-1, listening on :8080
$ bash stop.sh 4168752
2026/12/26 01:54:27 notes: got terminated, no new requests
2026/12/26 01:54:27 notes: bye
gone after 0s
$ wait 4168750; echo exit=$?
exit=0
```

这一回 notes 说自己是 1 号。

原理第一课就讲过：exec 不会创建进程，它让当前进程变成另一个程序，编号不变。bash 做完准备工作，把自己变成了 notes，1 号的位置就顺理成章地交到了 notes 手上。没有 `exec` 时，bash 会先 fork 一个孩子去跑 notes，自己留在 1 号的位置上干等。

你以后写容器的启动命令，会遇到两种写法，一种直接写程序和参数，另一种写成一整条 shell 命令。后一种会在外面套上一层 `sh -c`，notes 又会变成别人的孩子。很多「停不掉」的容器，根源就在这里。

> 有些 shell 发现 `-c` 后面只剩最后一条命令时，会自动省掉 fork，直接 exec，第一课见过 bash 这样偷懒。所以同样的写法有时没事，换个镜像、多加一条命令就出问题。不要依赖它。

## 1 号还要替别人收尾

坐上 1 号的位置，除了信号，还有第二份职责，收养和收尾。

第一课讲过，进程结束后会变成僵尸，等父亲来取走退出码；父亲先走了，孩子就过继给 1 号。在容器里，这个 1 号就是 notes。可 notes 从来没有写过「等孩子」的代码。

我们试一下。用 `nsenter` 进到 notes 的空间里，让一个 bash 生下 `sleep 1`，然后 bash 马上退出，`sleep` 就成了孤儿：

```console
$ unshare --pid --fork --mount-proc ./notes &
2026/12/26 01:54:27 notes: pid=1, listening on :8080
$ nsenter --target 4168776 --pid --mount bash -c 'sleep 1 & echo child=$!'
child=7
$ nsenter --target 4168776 --pid --mount ps -eo pid,ppid,stat,args
    PID    PPID STAT COMMAND
      1       0 Sl   ./notes
      7       1 S    sleep 1
      8       0 R    ps -eo pid,ppid,stat,args
$ nsenter --target 4168776 --pid --mount ps -eo pid,ppid,stat,args
    PID    PPID STAT COMMAND
      1       0 Sl   ./notes
      7       1 Z    [sleep] <defunct>
      9       0 R    ps -eo pid,ppid,stat,args
```

第一次看，`sleep` 的父亲已经是 1，也就是 notes。一秒多以后再看，它已经结束了，状态是 `Z`，一个没人收的僵尸。notes 不来取，它会一直留在那里，直到容器停止。

notes 自己不生孩子，所以平时遇不到这个问题。但有些服务会频繁调用外部命令，有些容器会定期被人 `exec` 进去执行脚本，每次留下一个，日子久了，编号就被占满了。

解决办法是请一个专职的 1 号。它自己不提供任何服务，只做三件事：启动真正的程序，把收到的信号转过去，不断地收尾。用 Python 写出来只有十来行：

```console
$ cat init.py
import os, signal, sys
child = os.spawnvp(os.P_NOWAIT, sys.argv[1], sys.argv[1:])    # fork 加 exec，启动真正的服务
for s in (signal.SIGTERM, signal.SIGINT):
    signal.signal(s, lambda n, _: os.kill(child, n))          # 收到信号就转给它
while True:
    pid, st = os.wait()                                       # 不管谁家的孩子，结束了都来收尾
    print(f"init: reaped {pid}", flush=True)
    if pid == child:
        sys.exit(os.waitstatus_to_exitcode(st))               # 服务结束，自己也带着它的退出码走
```

让它当 1 号，由它启动 notes v2，再制造一个同样的孤儿，最后停掉：

```console
$ unshare --pid --fork --mount-proc python3 init.py ./notes2 &
2026/12/26 01:54:28 notes v2: pid=2 host=node-1, listening on :8080
$ nsenter --target 4168842 --pid --mount bash -c 'sleep 1 & echo child=$!'
child=10
init: reaped 10
$ nsenter --target 4168842 --pid --mount ps -eo pid,ppid,stat,args
    PID    PPID STAT COMMAND
      1       0 S    python3 init.py ./notes2
      2       1 Sl   ./notes2
     11       0 R    ps -eo pid,ppid,stat,args
$ bash stop.sh 4168842
2026/12/26 01:54:31 notes: got terminated, no new requests
2026/12/26 01:54:31 notes: bye
init: reaped 2
gone after 1s
$ wait 4168840; echo exit=$?
exit=0
```

孤儿 10 号一结束就被收走了，列表里没有僵尸。停止的时候，信号经过它转给 2 号 notes，notes 体面地退出，它收了尾，再带着 notes 的退出码离开。`gone after 1s` 里的 1 秒是 `stop.sh` 每隔一秒才检查一次造成的。

注意代码里它反复调用 `wait`，而没有去数收到了几次 SIGCHLD。因为位图只能记「有」，两个孩子同时结束，可能只收到一次通知，照着次数去收就会漏。

实际使用时不必自己写。有一个叫 tini 的小程序专门干这个，`docker run --init` 加进去的就是它。Kubernetes 里每个 Pod 都带着一个叫 pause 的小进程，如果让几个容器共用 PID 空间，负责收尾的就是它。

什么时候需要？程序会启动别的命令，或者它自己不处理信号又没法改，就加上一个。像 notes v2 这样处理好了信号又不生孩子的服务，直接当 1 号就可以。

## 有些事，礼貌和强制都解决不了

最后说几条边界，免得把信号想得太万能。

宽限期是有限的。`docker stop` 默认等 10 秒，Kubernetes 默认等 30 秒，时间一到就是 9 号信号，不管你手上还有什么。所以优雅退出要给自己设一个更短的期限，v2 里那个 10 秒就是干这个用的。如果平台只给你 10 秒，程序内部的期限还得再短一些。

9 号信号没有商量的余地，程序不会有任何收尾的机会。断电、内存耗尽时也是一样。所以重要的数据要在平时就写稳，不能指望退出时再补，优雅退出能减少麻烦，但不能当成保险。

还有极少数情况，9 号信号发过去，进程也不结束。前面说过，信号是进程从内核返回时处理的，如果它卡在内核里等一次磁盘或网络存储的读写，迟迟不返回，那就只能等。`ps` 里状态是 `D` 的就是这种。这时该查的是它在等的那个设备，再发多少个信号都没有用。

## 总结

停容器时等的那十秒，出在信号没有人处理。信号只是登记表上的一个记号，由接收方在从内核返回时处理。普通进程没有登记处理函数，就按默认动作结束；1 号进程没有登记，信号会被直接丢掉，只有从外层发来的强杀才管用。

所以要停得又快又体面，得两头都做对。启动脚本用 `exec` 把 1 号的位置交给真正的服务，服务自己处理 15 号信号，先停止接收，再做完手上的请求，最后退出。如果服务还会生孩子，就在前面放一个专职收尾的 1 号。

到这里，进程编号这一类 Namespace 我们算是讲完了。notes 有了自己的编号，也知道该怎样离开。

可是它读写的文件，仍然和宿主机混在一起。前面两课我们用 `unshare` 时，总要带上一个 `--mount-proc` 或者 `--propagation private`，上一课只说它能保证里面的改动不传出去，没有讲为什么。挂载表不是已经复制了一份吗，为什么还要多这一句？下一课，我们就来看复制出来的挂载表，为什么还会漏到外面去。

## 换个地方想一想

一个用 C 写的服务直接当容器的 1 号，代码里没有处理任何信号。平台停止它时，每次都要等满宽限期才被强杀。下面哪种做法能让它在收到 SIGTERM 后很快结束？

1. 把宽限期从 10 秒改成 60 秒
2. 在容器里另开一个终端，执行 kill -KILL 1
3. 在它前面加一个 tini 当 1 号，由 tini 启动它并转发信号

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

加上 tini 以后，服务变成了 2 号，不再享受 1 号的保护，tini 转来的 SIGTERM 会按默认动作结束它。延长宽限期只会让人等得更久。从容器里面给 1 号发 9 号信号会被内核丢掉，只有外层发来的才有效。当然，要做到不丢请求，最终还是得在服务里处理 SIGTERM。

</details>

## 来源

2026-12-26 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，notes v1 与 v2（Go 1.27.2 编译）。源码引自 Linux v5.14。

- [signal(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/signal.7.html>)：信号编号、默认动作，以及同一信号不排队
- [pid\_namespaces(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/pid_namespaces.7.html>)：容器 1 号进程对信号的特殊处理
- [kernel/signal.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/kernel/signal.c>)：sig\_task\_ignored 的判断条件
- [kernel/fork.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/kernel/fork.c>)：SIGNAL\_UNKILLABLE 在何处设置
- [docker container stop](<https://docs.docker.com/reference/cli/docker/container/stop/>)：先 SIGTERM 后 SIGKILL，Linux 容器默认等 10 秒
- [Pod Lifecycle](<https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/>)：终止流程与默认 30 秒宽限期
- [os/signal](<https://pkg.go.dev/os/signal>)：Go 运行时对各信号的默认处理
- [tini](<https://github.com/krallin/tini>)：专职 1 号进程的用途

## 相关的值班

- [发布 3.8.0 后，订单服务一直在重启](probe-loop.md)
- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

上一篇：[PID Namespace：让一个进程以为自己是 1 号](pid-proc.md) · 下一篇：[Mount Namespace：挂载表复制了一份，为什么还会漏到外面](mount-propagation.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
