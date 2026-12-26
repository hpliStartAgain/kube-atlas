# CPU 限额：为什么机器很闲，容器却很慢

<a id="空闲机器为什么也会-cpu-节流"></a>
<a id="步骤-1先判定-cgroup-版本和路径"></a>
<a id="步骤-2把配额转成核当量"></a>
<a id="步骤-3记录-1-核基线"></a>
<a id="步骤-4只把配额降为-02-核"></a>
<a id="步骤-5恢复配额再采样"></a>
<a id="带宽和权重是两种调度条件"></a>
<a id="多线程共享预算但等待时间不是固定公式"></a>

第二部分 容器的本质

给 notes 限半个 CPU，它的平均用量只有八分之一个，请求却照样被卡住几十毫秒。这一课从内核怎样分配 CPU 讲起，看清限额是按 100 毫秒一格一格发放的，线程越多，这一格的额度花得越快。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cpu-quota) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们建好了组，也学会了看账，只是还没有真正限制过谁。今天往 CPU 这一项里写数字。

写之前先说说结局。你给服务限了半个 CPU，监控上看，它平均只用了八分之一个，远没到顶；宿主机更是闲得很，64 个 CPU 大半都空着。可是用户抱怨变慢了，一批批的请求要多等几十毫秒。

谁按住了它？要回答这个问题，得先知道 CPU 平时是怎么分的。

## 一个 CPU，许多人等着用

一个 CPU 在任何一个时刻只能运行一条线程。机器上的线程成百上千，它们看上去同时在跑，是因为内核让它们轮流上，每条跑几毫秒就换下一条，换得很快，人察觉不到。

换人这件事并不需要线程配合。CPU 上有一个硬件时钟，每隔一小段时间就打断正在运行的程序，让内核插进来看一眼，该换人就换人。所以哪怕你写了一个死循环，机器上的其他程序也照样能运行。

决定下一个轮到谁的那部分代码，叫调度器。每个 CPU 各有一个等候名单，叫运行队列，想用 CPU 的线程都在上面排着。请注意，只有想用 CPU 的才排队。一条线程在等网络数据、等磁盘，它就不在名单上，也不占用 CPU。第一部分见过的 S 状态，说的就是这种等着的线程。

怎么排才公平？你可能会想到按顺序轮流，每人跑一样长。麻烦在于有人每次只跑一小会儿就主动去等网络了，有人一上来就要跑满，按次数轮，前者就吃亏了。

Linux 的办法是记时间。每条线程身上有一个数，叫 `vruntime`，可以理解成「已经用掉的 CPU 时间」。它跑一会儿，这个数就涨一点。每次要挑下一个的时候，挑数字最小的那个，也就是到目前为止用得最少的那个。

这套调度器叫 CFS，Completely Fair Scheduler，完全公平调度器。它的核心就是 `kernel/sched/fair.c` 里 `update_curr` 函数的这一行：

```c
curr->vruntime += calc_delta_fair(delta_exec, curr);
```

`delta_exec` 是这一次实际跑了多久，单位是纳秒。`calc_delta_fair` 会按权重把它换算一下，再加到 `vruntime` 上。

权重的作用就在这个换算里。权重大的线程，跑 3 毫秒只记 1 毫秒，数字涨得慢，于是更常被挑中。它没有任何特权，只是手表走得慢。

顺便说一句，6.6 版以后的内核把挑选规则换成了一个更精细的算法，叫 EEVDF，在公平之外还考虑谁更着急。权重和下面要讲的配额，用法都没有变。

## 权重：争起来的时候才算数

现在把 cgroup 加进来。

在调度器眼里，一个组也可以像一条线程那样参加排队。内核先在几个组之间挑一个组，再到那个组里面挑一条线程。组也有自己的 `vruntime` 和权重，权重就写在 `cpu.weight` 里，默认是 100，可以从 1 写到 10000。

这样分，好处很明显。甲组有 1 条线程，乙组有 100 条，两个组权重一样，那么各得一半，乙组并不能靠人多占便宜。

我们来试一试。建两个组，`a` 的权重是 100，`b` 是 300，各放一个死循环程序，并且用 `taskset` 命令把它们都固定在同一个 CPU 上，逼它们相争。跑起来以后隔十秒各读一次用量：

```console
$ echo 100 > /sys/fs/cgroup/a/cpu.weight
$ echo 300 > /sys/fs/cgroup/b/cpu.weight
$ cd /sys/fs/cgroup; grep usage_usec a/cpu.stat b/cpu.stat; sleep 10; grep usage_usec a/cpu.stat b/cpu.stat
a/cpu.stat:usage_usec 500033
b/cpu.stat:usage_usec 1473347
a/cpu.stat:usage_usec 2992287
b/cpu.stat:usage_usec 8946029
```

`usage_usec` 是累计用掉的 CPU 时间，单位微秒。用后一次减去前一次，十秒里 `a` 用了 2.49 秒，`b` 用了 7.47 秒，几乎正好是 1 比 3。

再把 `b` 里的程序停掉，整个组删除，权重不动，只让 `a` 在这个 CPU 上跑：

```console
$ rmdir /sys/fs/cgroup/b
$ cd /sys/fs/cgroup; grep usage_usec a/cpu.stat; sleep 10; grep usage_usec a/cpu.stat
usage_usec 5481880
usage_usec 15448238
```

这一次，`a` 十秒用了 9.97 秒，等于把整个 CPU 都占了。它的权重还是 100，一点没改。

所以权重是一个比例，只在有人争的时候起作用。没有人争，你要多少就有多少，CPU 不会为了遵守比例而空转。

它也从来不会让谁停下来，最多是轮到的次数少一些。以后你在 Kubernetes 里会给容器写两个数，一个叫 request，意思是「我大概需要这么多」，换算以后就写进了 `cpu.weight`；另一个叫 limit，意思是「最多给我这么多」，写进的是下面要讲的 `cpu.max`。

两个数看着像一对，背后却是两套完全不同的机制，脾气也完全不同。很多关于容器变慢的争论，都是因为把它们混在了一起。

## 配额：不争也不给

权重很好，可是有些场合它不够用。

比如你按「一个 CPU」的价钱把机器租给别人，对方却趁着夜里没人，用掉了十个。又比如一个服务平时占了闲置 CPU 的便宜，跑得飞快，等机器忙起来，突然慢了好几倍，谁也说不清为什么。

这时需要的是一条硬线：不管机器闲不闲，最多就给这么多。它写在 `cpu.max` 里，格式是两个数：

```text
配额 周期
```

单位都是微秒。`20000 100000` 的意思是，每 100 毫秒为一个周期，这个组在每个周期里最多用 20 毫秒的 CPU 时间，用完就停，等下一个周期。平均下来，就是 0.2 个 CPU。

为了看清楚它是怎么执行的，我写了一个小程序，`spin.c`。它开若干条线程，一起算完一定量的活，然后画出每条线程在前 300 毫秒里什么时候在跑：

```c
// 用法：spin 线程数 总共要算多少毫秒。算完报告用了多少 CPU 时间、花了多少实际时间，
// 并画出前 300 毫秒里每条线程什么时候在跑（#）、什么时候停着（.），每格 5 毫秒。
#define _GNU_SOURCE
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#define COLS 60
static double t0, need; static char lane[64][COLS + 1];
static double now(clockid_t c) { struct timespec t; clock_gettime(c, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static void *work(void *arg) {
    char *row = lane[(long)arg];
    while (now(CLOCK_THREAD_CPUTIME_ID) < need) {
        int col = (now(CLOCK_MONOTONIC) - t0) / 5;
        if (col < COLS) row[col] = '#';
    }
    return NULL;
}
int main(int argc, char **argv) {
    int n = atoi(argv[1]); need = atof(argv[2]) / n;
    pthread_t th[64]; memset(lane, '.', sizeof lane);
    double c0 = now(CLOCK_PROCESS_CPUTIME_ID); t0 = now(CLOCK_MONOTONIC);
    for (long i = 0; i < n; i++) pthread_create(&th[i], NULL, work, (void *)i);
    for (int i = 0; i < n; i++) pthread_join(th[i], NULL);
    printf("cpu time %.0f ms, wall time %.0f ms\n", now(CLOCK_PROCESS_CPUTIME_ID) - c0, now(CLOCK_MONOTONIC) - t0);
    for (int i = 0; i < n; i++) { lane[i][COLS] = 0; printf("%2d %s\n", i + 1, lane[i]); }
}
```

它的办法很朴素：每条线程不停地看表，看到现在是第几格，就在那一格上画一个 `#`。被停下来的时候没法画，那一格就留着 `.`。

程序会报告两个时间。cpu time 是真正在 CPU 上算的时间，wall time 是墙上的钟走了多久，也就是你实际等的时间。以后凡是说「慢」，都要分清是哪一种。

先不加限制，让一条线程算 200 毫秒的活：

```console
$ bash /srv/run-in.sh calc ./spin 1 200
cpu time 201 ms, wall time 201 ms
 1 #########################################...................
```

算了 201 毫秒，等了 201 毫秒，图上是连续的一条，正好 40 格出头。

接着限成 0.2 个 CPU，同样的活再来一遍：

```console
$ echo '20000 100000' > /sys/fs/cgroup/calc/cpu.max
$ bash /srv/run-in.sh calc ./spin 1 200
cpu time 201 ms, wall time 944 ms
 1 ####....#####...............#####...............#####.......
$ grep -E 'nr_|throttled' /sys/fs/cgroup/calc/cpu.stat
nr_periods 10
nr_throttled 10
throttled_usec 742737
nr_bursts 0
```

活还是那么多，CPU 时间仍是 201 毫秒，等的时间却变成了 944 毫秒。

图上看得很清楚。开头那次停顿比较短，是因为程序启动时正赶上一个周期的后半段。从第二段开始，就是跑 20 毫秒左右，停 80 毫秒左右，一直重复下去。它在跑的那 20 毫秒里全速前进，一点也不慢；停的时候则是一步都不走。

很多人以为限成 0.2 个 CPU，是让程序匀速地慢下来，像把车速压到二十迈。其实它更像红绿灯，绿灯时照样开六十迈，红灯时停死。这种被停下来的状态，叫节流，throttle。

`cpu.stat` 里多出来的几行就是节流的账。一共经历了 10 个周期，10 个都被节流过，累计停了 0.74 秒。这几个数字以后你会常常用到，它们是判断有没有被限额卡住的直接证据。

## 额度是怎么发下去的

内核怎么知道该在什么时候喊停？

每个组有一个总额度，存在一个共用的池子里，每个周期开始时补满。组里的线程可能同时在好几个 CPU 上跑，如果每跑一点就去动池子里的数字，几十个 CPU 抢着改同一个数，光排队就要花不少时间。

所以内核分两层。每个 CPU 先从池子里领一小份，默认是 5 毫秒，放在自己手边慢慢用，用完了再去领。记账的函数在 `kernel/sched/fair.c` 里：

```c
static void __account_cfs_rq_runtime(struct cfs_rq *cfs_rq, u64 delta_exec)
{
	/* dock delta_exec before expiring quota (as it could span periods) */
	cfs_rq->runtime_remaining -= delta_exec;

	if (likely(cfs_rq->runtime_remaining > 0))
		return;

	if (cfs_rq->throttled)
		return;
	/*
	 * if we're unable to extend our runtime we resched so that the active
	 * hierarchy can be throttled
	 */
	if (!assign_cfs_rq_runtime(cfs_rq) && likely(cfs_rq->curr))
		resched_curr(rq_of(cfs_rq));
}
```

`cfs_rq` 是这个组在某一个 CPU 上的运行队列，`runtime_remaining` 是手边还剩多少。每跑一段就减去一段，还有剩就直接返回。用光了，去池子里领，也就是 `assign_cfs_rq_runtime`。领不到，就要求重新调度，把当前的线程换下来，然后整条队列从 CPU 上摘掉。

摘掉的意思是，这个组在这个 CPU 上的所有线程都不再参加排队，调度器看不见它们。旁边的 CPU 再闲，也和它们没有关系。

到了下个周期，一个定时器把池子补满，再把摘掉的队列一条条挂回去，线程从停下的那条指令接着往下跑。程序自己并不知道刚才发生过什么，它只会发现，两次看表之间莫名其妙少了几十毫秒。

没用完的额度，默认不会攒到下个周期。上一个 100 毫秒里你闲着，下一个 100 毫秒里也不会多给。cgroup 倒是有一个 `cpu.max.burst` 文件，允许把省下来的攒一点应急，5.14 版内核开始有，默认是 0，也就是不攒。

池子是整个组共用的，这一点最要紧，下一节的怪事全从这里来。

## 线程越多，越早花光

把 `calc` 组删掉重建，让统计从零开始，再给它 1 个 CPU 的额度，`100000 100000`，每 100 毫秒可以用 100 毫秒。

先让一条线程算 400 毫秒的活，看它会不会被卡住：

```console
$ echo '100000 100000' > /sys/fs/cgroup/calc/cpu.max
$ bash /srv/run-in.sh calc ./spin 1 400
cpu time 400 ms, wall time 402 ms
 1 ############################################################
$ grep -E 'nr_|throttled' /sys/fs/cgroup/calc/cpu.stat
nr_periods 4
nr_throttled 0
throttled_usec 0
nr_bursts 0
```

一次都没有节流。一条线程就算拼命跑，100 毫秒里也最多用掉 100 毫秒，刚好不超。

先猜一下：额度不变，还是 400 毫秒的活，改由 4 条线程一起算，每条 100 毫秒。机器上有 64 个 CPU，绝大多数空着。会怎样？

1. 四条线程各占一个 CPU，100 毫秒左右就全部算完
2. 四条线程轮流用一个 CPU，每条都在慢慢往前走
3. 四条一起跑一小会儿，然后一起停下来

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

四条线程确实会散到四个 CPU 上同时跑，可它们花的是同一个池子。100 毫秒的额度，四条一起花，25 毫秒就花光了，剩下的 75 毫秒全都停着。限额管的是总共用了多少时间，并不规定你只能待在一个 CPU 上。

</details>

看看实际的样子：

```console
$ bash /srv/run-in.sh calc ./spin 4 400
cpu time 401 ms, wall time 362 ms
 1 #####.....######..............######..............######....
 2 ####......######..............######..............######....
 3 ####......######..............######..............######....
 4 ####......######..............######..............######....
$ grep -E 'nr_|throttled' /sys/fs/cgroup/calc/cpu.stat
nr_periods 8
nr_throttled 4
throttled_usec 1039217
nr_bursts 0
```

四条线程的步调完全一致，一起跑大约 25 毫秒，一起停 70 多毫秒。

图上每格是 5 毫秒，只要沾上一点就画成 `#`，所以 25 毫秒看上去占了六格。开头那次停顿比较短，原因和前面一样。

下面的统计是累加的，`nr_periods` 从 4 变成 8，说明这一轮又经过了 4 个周期，4 个都被节流了。`throttled_usec` 超过了 1 秒，比整个运行时间还长，因为它把每个 CPU 上停掉的时间加在一起，四个 CPU 同时停一秒，就算四秒。

再加到 8 条：

```console
$ bash /srv/run-in.sh calc ./spin 8 400
cpu time 401 ms, wall time 379 ms
 1 ###..........###.................####................###....
 2 ##...........###.................###.................####...
 3 ###..........###.................####................###....
 4 ###..........####................###.................####...
 5 ###..........###.................####................####...
 6 ##...........####................###.................####...
 7 ##...........####................###.................###....
 8 ##...........####................####................###....
```

每个周期只跑十几毫秒，剩下八十多毫秒全在等。

总的活没有变少，4 条线程用了 362 毫秒，8 条反而用了 379 毫秒，和一条线程的 402 毫秒相差不多。毕竟额度就是 1 个 CPU，多开线程变不出更多的时间，只是把同样多的时间花得更集中。

变坏的是另一件事。原来一条线程的时候，随时都在往前走；现在每隔一会儿，整个程序就要僵住七八十毫秒。如果恰好在它僵住的时候来了一个请求，这个请求就要干等到下一个周期。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/cpu-quota)

你可以在图上换一换线程数和额度，看看停顿是怎么变长、又怎么消失的。

## 在 notes 上重演一遍

真实的服务很少像 `spin` 那样一刻不停地算。它更常见的节奏是忙一阵，闲一阵，而麻烦就藏在忙的那一阵里。

我把 `notes.txt` 换成一个 3 MB 的大文件，这样处理每个请求要花三四毫秒的 CPU。再写一个 Python 小脚本，开 20 个连接，凑齐了一起发请求，等全部返回后歇半秒，再来下一波，一共 20 波：

```text
import http.client, statistics, threading, time

took, gate = [], threading.Barrier(20)

def client():
    c = http.client.HTTPConnection("127.0.0.1", 8080)
    for _ in range(20):
        gate.wait()                       # 20 个连接凑齐，一起发
        t = time.perf_counter()
        c.request("GET", "/"); c.getresponse().read()
        took.append((time.perf_counter() - t) * 1000)
        time.sleep(0.5)                   # 歇半秒，再来下一波

start = time.perf_counter()
ts = [threading.Thread(target=client) for _ in range(20)]
[t.start() for t in ts]; [t.join() for t in ts]
took.sort()
print(f"{len(took)} requests in {time.perf_counter() - start:.1f} s: median {statistics.median(took):.0f} ms,",
      f"p95 {took[int(len(took) * .95)]:.0f} ms, max {took[-1]:.0f} ms")
```

结果里 median 是中位数，一半的请求比它快。p95 是第 95 百分位，每一百个请求里，有五个比它还慢，看延迟时它往往比平均数更能说明用户的感受。

先不限，再限成 0.5 个 CPU，也就是每 100 毫秒给 50 毫秒，两次用同样的脚本：

```console
$ bash /srv/run-in.sh notes ./notes &
$ python3 lat.py
400 requests in 10.8 s: median 16 ms, p95 49 ms, max 106 ms
$ grep -E 'usage|nr_|throttled' /sys/fs/cgroup/notes/cpu.stat
usage_usec 1488776
nr_periods 0
nr_throttled 0
throttled_usec 0
nr_bursts 0
$ echo '50000 100000' > /sys/fs/cgroup/notes/cpu.max
$ python3 lat.py
400 requests in 12.0 s: median 87 ms, p95 102 ms, max 105 ms
$ grep -E 'usage|nr_|throttled' /sys/fs/cgroup/notes/cpu.stat
usage_usec 2933978
nr_periods 61
nr_throttled 20
throttled_usec 14600201
nr_bursts 0
```

先算平均用量。限额之后的那一轮，`usage_usec` 从 1488776 涨到 2933978，12 秒里用了 1.45 秒的 CPU，平均 0.12 个，连限额的四分之一都不到。

可是中位数从 16 毫秒变成了 87 毫秒，慢了五倍多。

每一波 20 个请求，合起来要 70 多毫秒的 CPU。不限的时候，它们散到十几个 CPU 上同时处理，转眼就完了。限额之后，前 50 毫秒的额度一下子花光，剩下的请求全都停在半路，等到下个周期才做完。

`nr_throttled` 是 20，正好是 20 波，每一波都撞上了一次。至于 `nr_periods` 只有 61，是因为这个组完全闲下来的时候，内核就不再为它计周期了。

<strong>限额限制的是每个周期里能用多少时间，它不管你平均用了多少，也不管机器闲不闲。</strong> 这就是我开头说的那个服务。监控上通常隔十几秒甚至一分钟才取一个平均数，它把红灯和绿灯、忙的那一阵和闲的那一阵全都抹平了，你看到的是一条很低很平的曲线。

所以遇到「CPU 用得不高却很慢」，不要只看用量，去看 `nr_throttled` 有没有在涨。

`throttled_usec` 则要小心读。12 秒的测试里，它涨到了 14.6 秒，道理刚才讲过，各个 CPU 停掉的时间是加在一起的。它适合用来比较前后的变化，不能直接当成用户等待的时间。

## 程序以为自己有 64 个 CPU

线程越多花得越快，那么 notes 这样的程序会开多少条线程？

Go 语言的程序在启动时会看看机器有几个 CPU，然后决定最多让几条线程同时跑 Go 代码，这个数字叫 GOMAXPROCS。问题在于，cgroup 限的是时间，它没有把 CPU 藏起来。容器里的程序去数，数到的还是整台机器的。

写一个小程序看看它数到了什么，用 runc 放进一个限了 2 个 CPU 的容器里运行，`#` 开头的几行是容器里执行的命令。`nproc` 是系统自带的，也是数 CPU 用的：

```console
$ cat gomax.go
package main

import (
	"fmt"
	"runtime"
)

func main() {
	fmt.Println("NumCPU     =", runtime.NumCPU())
	fmt.Println("GOMAXPROCS =", runtime.GOMAXPROCS(0))
}
$ runc --root /srv/run run -b gm gm
# cat /sys/fs/cgroup/cpu.max
200000 100000
# nproc
64
# gomax
NumCPU     = 64
GOMAXPROCS = 2
# GODEBUG=containermaxprocs=0 gomax
NumCPU     = 64
GOMAXPROCS = 64
```

`nproc` 说有 64 个，Go 数到的也是 64 个。可是 GOMAXPROCS 是 2，因为从 1.25 版开始，Go 会自己去读 `cpu.max`，按限额来定，不足 2 的按 2 算。最后一次我用环境变量关掉了这个新功能，它就退回了老样子，64。

老版本的 Go 都是这个老样子。更隐蔽的是，就算用新版编译，如果项目的 `go.mod` 里声明的还是旧版本，这个功能也默认关闭，以免改变老项目的行为。我们的 notes 声明的是 1.22，它就没有享受到。

别的语言也有同样的问题。Java 很早就会看 cgroup 的限额，Node.js 和很多用线程池的程序则需要你自己设置。一个只有 2 个 CPU 额度的程序，开了 64 条忙碌的线程，不到 4 毫秒就能把一个周期的额度花光。

那么限额到底该怎么设？我的看法是，先问自己为什么需要它。

想保证大家都有得用，权重已经够了，而且不会浪费空闲的 CPU。需要严格的上限，比如按量收费、比如要让测试结果稳定，再用配额，并且让程序的线程数和配额相称。对延迟敏感的服务，配额要留得比平均用量宽裕很多，因为它要应付的是最忙的那 100 毫秒。

## 总结

调度器总是挑用得最少的那个来跑，权重决定手表走得快慢，只在有人争的时候起作用。配额则是一条硬线，每 100 毫秒发一次额度，全组共用，花光了就一起停下来，等下一次发放。

因此，平均用量不高，不等于没有被卡住；线程越多，停得越早，等得越久。

不过你也看到了，CPU 不够，程序只会变慢。它停在那里，下个周期还能接着走，什么都没有丢，等一等总会算完。

内存就没有这么好说话了。一块内存给了出去，就一直被占着，不会过 100 毫秒自动还回来。那么内存不够的时候，内核能怎么办？

## 换个地方想一想

一个服务限额 2 个 CPU，监控显示平均只用了 0.6 个，但每隔一阵就有一批请求慢了约 80 毫秒。最应该先查什么？

1. 宿主机的总 CPU 使用率，看看是不是机器太忙
2. 这个组 cpu.stat 里的 nr\_throttled 是否在涨，以及程序开了多少条忙碌的线程
3. 把 cpu.weight 调大，让它抢到更多的 CPU

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

慢的时长接近一个周期减去额度花光的时刻，是典型的节流。平均用量看不出来，nr\_throttled 可以。调权重没有用，权重只管争用时的比例，绕不过配额这条硬线。应当让线程数和配额相称，或者放宽、取消配额。

</details>

## 关联实测

- [同样计算 2 秒，CPU 时间去了哪里](observation-linux-cpu-quota.md)：这是单线程、每组 2 秒的有界对照，计数会随环境变化。未验证 cpu.weight 竞争、多线程尾延迟、OOM、PID 耗尽或 cgroup v1，不能用本组数字推算业务性能。
- [从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。此项只在实验所在节点获得授权后只读执行，普通集群实验不要求宿主权限。containerd metadata 未单独采集，CRI 返回 status.id 的显式比较也未单独归档，只展示已保存的关联关系。

## 来源

2026-12-25 实测。RHEL 9.6，64 个 CPU，内核 5.14.0-570.25.1.el9\_6.x86\_64，cgroup v2，notes v1 与 gomax 由 Go 1.27.2 编译。权重为一段单独的会话，其余出自同一段会话。源码引自 Linux v5.14。

- [CFS Bandwidth Control（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/Documentation/scheduler/sched-bwc.rst>)：配额、周期、每 CPU 的小份与节流统计
- [CFS Scheduler](<https://docs.kernel.org/scheduler/sched-design-CFS.html>)：vruntime 与完全公平调度的设计
- [kernel/sched/fair.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/kernel/sched/fair.c>)：update\_curr 与 \_\_account\_cfs\_rq\_runtime
- [Control Group v2：CPU](<https://github.com/torvalds/linux/blob/v5.14/Documentation/admin-guide/cgroup-v2.rst>)：cpu.weight、cpu.max 与 cpu.stat 的含义
- [Container-aware GOMAXPROCS](<https://go.dev/blog/container-aware-gomaxprocs>)：Go 1.25 起按限额设定 GOMAXPROCS，以及 go.mod 版本的影响
- [EEVDF Scheduler](<https://docs.kernel.org/scheduler/sched-eevdf.html>)：6.6 起的新挑选算法

## 相关的值班

- [CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md)

上一篇：[Cgroups：给一组进程记账和设限](cgroup-tree.md) · 下一篇：[内存上限与 OOM：退出码 137 是谁留下的](memory-oom.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
