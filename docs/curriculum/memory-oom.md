# 内存上限与 OOM：退出码 137 是谁留下的

<a id="137-能证明内存-oom-吗"></a>
<a id="步骤-1读限制而非猜测可用容量"></a>
<a id="步骤-2先看小规模匿名页如何记账"></a>
<a id="步骤-3关闭匿名映射后再采样"></a>
<a id="步骤-4观察有界匿名分配的历史结果"></a>
<a id="步骤-5把日志和目标组对应起来"></a>
<a id="步骤-6对照事件和瞬时字段"></a>
<a id="步骤-7与-enomem-生命周期反例配对"></a>
<a id="charge-失败后还有回收与-oom-的分支"></a>
<a id="oom-条件杀进程和业务失败要分开"></a>

第二部分 容器的本质

进程正跑着突然没了，没有报错，没有日志，只留下一个 137。这一课给一个组设 50 MB 的上限，亲眼看着一个程序撞上去，再学会从三个地方查清楚到底是谁动的手。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/memory-oom) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课的结尾我们说到，CPU 用完了可以停下来等下一个周期，内存却不行。一块内存给了出去，就一直占着，时间过去多久都不会自己回来。

那么内存不够的时候，内核会怎么办？很多人是在深夜第一次知道答案的。服务突然重启了，翻遍它的日志，最后一行是一句正常的访问记录，之后什么都没有。没有报错，没有堆栈，像是说着话突然被掐断。能找到的只有一个退出码，137。

我们从头把这件事重演一遍，先得弄清楚，内存是在什么时候算「用掉」的。

## 要了，不等于用了

第一课里看过 notes 的两个数字：`VmSize` 有 1.2 GB，`VmRSS` 却只有 11 MB。当时说过，前者是它圈了多大一片地址，后者才是真正落到物理内存上的部分。

这一课要用的程序叫 `eat`，它会把这个过程放慢给你看。它先一口气圈下指定大小的地址，然后一页一页地往里写，每写完 10 MiB 报告一次：

```go
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func rss() string { // 从 /proc/self/status 里取出 VmSize 和 VmRSS
	data, _ := os.ReadFile("/proc/self/status")
	out := ""
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "VmSize") || strings.HasPrefix(line, "VmRSS") {
			out += "  " + strings.Join(strings.Fields(line), " ")
		}
	}
	return out
}

func main() {
	total, _ := strconv.Atoi(os.Args[1]) // 一共要多少 MiB
	mem, err := syscall.Mmap(-1, 0, total<<20, syscall.PROT_READ|syscall.PROT_WRITE,
		syscall.MAP_ANON|syscall.MAP_PRIVATE)
	if err != nil {
		panic(err)
	}
	fmt.Printf("asked for %d MiB     %s\n", total, rss())
	start := time.Now()
	for i := 0; i < total<<20; i += 4096 { // 每一页写一个字节
		mem[i] = 1
		if done := (i + 4096) >> 20; (i+4096)%(10<<20) == 0 {
			fmt.Printf("wrote %4d MiB %5d ms%s\n", done, time.Since(start).Milliseconds(), rss())
		}
	}
}
```

里面的 `syscall.Mmap` 就是向内核圈地的系统调用。标志 `MAP_ANON` 表示这片内存不对应任何文件，内容从零开始，通常叫匿名内存，程序自己的变量、对象、堆和栈都是这一类。

往一页里写第一个字节的时候，会发生什么？这时页表上还没有对应的一行，CPU 翻译不出物理地址，只好停下来通知内核。这个动作叫缺页，page fault。内核检查一下，这个地址确实是它圈过的，于是找一页空闲的物理内存，清零，填进页表，再让程序从刚才那条指令接着走。

程序对此毫无察觉，它只觉得自己写了一个字节。

所以真正的内存分配发生在缺页的那一刻，记账也在那一刻。内核先问一句：这个进程所在的组，还有没有余额？有，才把这一页给它。

记账记得很细。内核给每一页物理内存都贴了一张归属标签，上面写着这一页算在哪个组头上。页还回去的时候，照着标签把账销掉。讲 cgroup 那一课说过，进程搬家，旧账不跟着走，原因就在这里，标签贴在页上，没有贴在进程身上。

## 撞上去

建一个组，上限设为 50 MB，然后让 `eat` 去要 1024 MiB：

```console
$ mkdir /sys/fs/cgroup/eat
$ echo 50M > /sys/fs/cgroup/eat/memory.max; cat /sys/fs/cgroup/eat/memory.max
52428800
$ bash run-in.sh eat ./eat 1024; echo exit=$?
asked for 1024 MiB       VmSize: 2275700 kB  VmRSS: 5328 kB
wrote   10 MiB     3 ms  VmSize: 2275700 kB  VmRSS: 17336 kB
wrote   20 MiB     4 ms  VmSize: 2275700 kB  VmRSS: 27576 kB
wrote   30 MiB     6 ms  VmSize: 2275700 kB  VmRSS: 37816 kB
wrote   40 MiB     8 ms  VmSize: 2275700 kB  VmRSS: 48060 kB
Killed
exit=137
```

`memory.max` 可以写 `50M` 这样的写法，读出来是换算好的字节数。

看 `eat` 的第一行。它要 1024 MiB 的时候，内核爽快地答应了，`VmSize` 一下子到了 2.2 GB，尽管这个组总共只许用 50 MB。圈地不用付钱，没有人会在这时候拦它。

内核为什么这么大方？因为绝大多数程序圈的地都远远多于真正用到的，notes 就是一例。如果按圈地的大小去扣额度，机器上大半内存会白白闲着。这种「先答应，用到再说」的做法叫超额承诺，overcommit。代价也很清楚：等真要用的时候才发现不够，已经没有机会对程序说「不」了。它只是在写一个普通的变量，没有任何返回值可以用来告诉它失败。

接着它一页页地写，`VmRSS` 稳稳地往上涨，写到 40 MiB 都很正常。然后就没有然后了，它没有写完第五个 10 MiB，屏幕上出现 `Killed`，退出码 137。这个词是启动它的 shell 替它说的，程序自己一句话都没来得及留下。

137 是 128 加 9，信号那一课讲过，9 号信号没有商量的余地，程序也接不到通知。这就是日志里什么都没有的原因。

看看这个组的账上记了什么：

```console
$ cat /sys/fs/cgroup/eat/memory.events
low 0
high 0
max 20
oom 1
oom_kill 1
oom_group_kill 0
$ cat /sys/fs/cgroup/eat/memory.peak
52432896
```

`max 20` 表示撞到上限 20 次，`oom 1` 表示有一次实在没有办法了，`oom_kill 1` 表示因此杀了一个进程。`memory.peak` 是用量的最高纪录，52432896 字节，比上限 52428800 只多出一页。这个文件是 5.19 版内核加入的，红帽把它带到了自己的 5.14 里，在别的 5.14 上可能找不到。

## 从撞线到动手，内核做了什么

撞到上限 20 次，为什么最后才杀了一次？因为内核并不是一撞线就动手的。

申请内存时记账的函数叫 `try_charge_memcg`，在 `mm/memcontrol.c` 里，它有一百多行，我把主干摘出来：

```c
if (page_counter_try_charge(&memcg->memory, batch, &counter))
	goto done_restock;
/* …… */
nr_reclaimed = try_to_free_mem_cgroup_pages(mem_over_limit, nr_pages,
					    gfp_mask, may_swap);
/* …… */
if (mem_cgroup_margin(mem_over_limit) >= nr_pages)
	goto retry;
/* …… */
if (nr_retries--)
	goto retry;
/* …… */
oom_status = mem_cgroup_oom(mem_over_limit, gfp_mask,
	       get_order(nr_pages * PAGE_SIZE));
```

第一行里的 `page_counter_try_charge`，就是讲 cgroup 那一课见过的，沿着树向上逐级加数字的那个循环。加得上，直接走人，这是绝大多数时候的情形。

加不上，先想办法腾地方，这一步叫回收。`try_to_free_mem_cgroup_pages` 会在这个组自己的内存里找，看有没有可以丢掉的。腾出来了，回到开头再试。

腾不出来，也不马上放弃，要反复试很多轮。每一轮都失败，才走到最后一行，`mem_cgroup_oom`。OOM 是 Out Of Memory 的缩写，内存耗尽。到这一步，内核会在这个组里挑一个进程，给它发 9 号信号。它死了，占的内存才能全部收回来。

那么什么样的内存可以丢掉？要看它丢了以后，还能不能找回来。

从磁盘文件里读进来的内容，丢了没关系，下次要用再读一遍就是。这类叫文件页，下一课专门讲它。而程序自己写出来的匿名内存，全世界只有这一份，丢了就再也没有了，所以不能丢。

系统其实给匿名内存留过一条退路，叫 swap，在磁盘上划一块地方，把暂时不用的匿名页抄过去，腾出内存。只是磁盘比内存慢得多，程序会变得时快时慢，难以预料，所以 Kubernetes 的节点长期以来都要求关掉它。我这台机器的 swap 就是 0。

`eat` 写的每一页都是匿名页，又没有 swap，回收反复找了很多轮，一页都腾不出来，结局就注定了。

<strong>CPU 不够可以让进程等，内存不够却等不来，能丢的都丢完以后，只剩下结束一个进程这一条路。</strong>

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/memory-oom)

## 三个地方，查清是谁动的手

回到开头那个深夜的问题。进程没了，只剩一个 137，怎么确认是不是内存的事？

第一个地方是刚才看过的 `memory.events`，`oom_kill` 不是 0，说明这个组里确实有进程因为内存被杀。

第二个地方是内核日志。程序来不及留话，内核可是写得很详细，用 `dmesg` 命令可以看到。我挑几行关键的，省略的地方用 `...` 表示：

```console
$ dmesg
eat invoked oom-killer: gfp_mask=0xcc0(GFP_KERNEL), order=0, oom_score_adj=0
...
 mem_cgroup_out_of_memory+0x131/0x150
 try_charge_memcg+0x742/0x800
...
 __mem_cgroup_charge+0x3e/0xb0
 do_anonymous_page+0x7d/0x3e0
 __handle_mm_fault+0x2fe/0x650
 handle_mm_fault+0xe9/0x250
 do_user_addr_fault+0x154/0x620
 exc_page_fault+0x62/0x150
...
memory: usage 51204kB, limit 51200kB, failcnt 137
...
anon 52113408
file 0
...
[  pid  ]   uid  tgid total_vm      rss pgtables_bytes swapents oom_score_adj name
[4183281]     0 4183281   568925    12911   184320        0             0 eat
...
Memory cgroup out of memory: Killed process 4183281 (eat) total-vm:2275700kB, anon-rss:50620kB, file-rss:0kB, shmem-rss:1024kB, UID:0 pgtables:180kB oom_score_adj:0
```

中间那一串函数名是当时的调用过程，要从下往上读：发生缺页，处理匿名内存的缺页，向组里记账，记账失败，内存耗尽。和我们刚才推的一步不差。

日志里的时间点也很能说明问题。撞线的是缺页，而缺页发生在程序写一个普通变量的时候。所以你去翻程序的代码，是找不到「这一行申请内存失败了」的，它可能死在任何一行上。

往下是当时的局面。用了 51204 kB，上限 51200 kB，多出来的 4 kB 就是刚才说的那一页。匿名页 `anon` 占了几乎全部，文件页 `file` 是 0，没有任何可以丢的东西。

`failcnt` 是 137，和前面 `max` 的 20 对不上，因为两者数的不是同一件事。每次加数字发现超了，`failcnt` 就加一；`max` 要到真正动手回收时才加一。所以前者通常大得多，看 `max` 就够了。

最后一行是结论，也是你在真实环境里最该搜索的一行。开头的 `Memory cgroup out of memory` 说明是某个组撞了自己的上限。如果没有 `Memory cgroup` 这两个词，只写 `Out of memory`，那是整台机器的内存都用光了，两件事的处理办法完全不同。

第三个地方，是容器运行时和 Kubernetes 的记录。它们也会去看 `memory.events`，通常会在状态里写上 `OOMKilled`。不过有时你只看到一个 `Error`，到第八部分会亲眼见到。

最后要提醒一句，137 本身证明不了内存有问题。任何人发一个 9 号信号，结果都一样：

```console
$ bash -c "kill -KILL \$\$"; echo exit=$?
Killed
exit=137
```

信号那一课里，停容器等了十秒之后的那一下强杀，留下的也是 137。所以看到 137，先去查 `oom_kill` 有没有增加，再下结论。

## 杀哪一个

组里如果有好几个进程，内核选哪一个？

它给每个进程打分。基础分是这个进程占了多少内存，包括物理内存、换到磁盘上的部分和页表，占得越多，分数越高，杀它收回的内存也越多。

算分的函数是 `mm/oom_kill.c` 里的 `oom_badness`，核心就是这几行：

```c
points = get_mm_rss(p->mm) + get_mm_counter(p->mm, MM_SWAPENTS) +
	mm_pgtables_bytes(p->mm) / PAGE_SIZE;
/* …… */
adj *= totalpages / 1000;
points += adj;
```

请注意这里比的是谁占得多，和谁最后撞上了线没有关系。一个占了 45 MB 的进程安安静静地待着，旁边一个小进程只想再要 1 MB，正好越了线，被杀的多半是那个大的。所以死掉的那个，未必就是出了毛病的那个。

最后两行里的 `adj` 是留给人调整的。每个进程有一个文件 `/proc/PID/oom_score_adj`，可以填 -1000 到 1000，写正数会更容易被选中，写负数会更安全，写 -1000 则永远不会被选中。换算的方法是，每 1 分相当于总内存的千分之一，填 1000 就等于假装它把内存全占了。Kubernetes 就用它来安排谁先牺牲：没有写明资源需求的容器会拿到最高的 1000，节点快撑不住时它们最先走。

选中以后，内核发出 9 号信号，同时派一个专门的内核线程去回收它的匿名内存，不等它自己慢慢收拾。因为它可能正卡在某个系统调用里，一时半会儿退不出来，而组里别的进程还在等着用内存。

挑选的范围也值得说清楚。撞的是哪一级的上限，就在哪一级下面挑。容器撞了自己的上限，只会从这个容器里挑，隔壁容器占得再多也不会被牵连。Pod 那一级如果也设了总额，撞上的就是整个 Pod，里面几个容器的进程都在候选之列。整台机器耗尽时，则是全机一起比分。

这也是给容器设上限的真正意义。没有上限，一个漏内存的程序会一直吃到整台机器撑不住，那时候被杀的可能是任何人，甚至是数据库。有了上限，祸就只闯在自己家里。

我们在一个真正的容器里看看挑选的结果。这个容器上限 50 MB，里面先放一个 notes，再运行 `eat`：

```console
$ runc run -b demo notes-a
# free -m
              total        used        free      shared  buff/cache   available
Mem:         257035       71416      106384         439       79235      183376
Swap:             0           0           0
# cat /sys/fs/cgroup/memory.max
52428800
```

先停一下，看看这两个输出。上限明明是 50 MB，`free` 却说总共有 257035 MB，这是整台机器的内存。

道理和上一课的 `nproc` 一样。`free` 读的是 `/proc/meminfo`，这个文件说的是整台机器，没有哪一类 Namespace 管它。程序如果按照它看到的总内存来决定自己用多少，比如「用总内存的四分之一做缓存」，在容器里就会轻松越过上限。要知道真正的上限，得去读 `memory.max`。

接着往下：

```console
# notes &
2026/12/25 17:59:19 notes: pid=9, listening on :8080
# eat 100; echo exit=$?
asked for 100 MiB       VmSize: 1329524 kB  VmRSS: 5468 kB
wrote   10 MiB     3 ms  VmSize: 1329524 kB  VmRSS: 17308 kB
wrote   20 MiB     5 ms  VmSize: 1329524 kB  VmRSS: 27548 kB
wrote   30 MiB     7 ms  VmSize: 1329524 kB  VmRSS: 37788 kB
wrote   40 MiB     9 ms  VmSize: 1329524 kB  VmRSS: 45984 kB
Killed
exit=137
# ps -o pid,args
PID   COMMAND
    1 sh
    9 notes
   19 ps -o pid,args
$ cat /sys/fs/cgroup/notes-a/memory.events
low 0
high 0
max 38
oom 1
oom_kill 1
oom_group_kill 0
```

`eat` 被选中了，因为它占得最多。而 1 号 `sh` 和 9 号 `notes` 都还活着，容器也照常在运行。

先猜一下：照这个样子，如果一个容器的 1 号是启动脚本，被 OOM 杀掉的是脚本启动的那个主程序，容器会怎样？

1. 容器立刻退出，显示 OOMKilled
2. 1 号还在，容器显示正常运行，里面的主程序却已经没了
3. 内核会接着把 1 号也杀掉

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

容器是不是活着，只看它的 1 号进程。被杀的是别的进程，1 号要是没去管，容器就这样半死不活地待着。这种情况比直接退出更麻烦，因为从外面看一切正常。

</details>

为了避免这种半死不活的局面，cgroup 有一个开关叫 `memory.oom.group`。写入 1，意思是这一组同生共死，要杀就全杀：

```console
$ echo 1 > /sys/fs/cgroup/notes-a/memory.oom.group
# eat 100; echo exit=$?
asked for 100 MiB       VmSize: 1329780 kB  VmRSS: 5432 kB
wrote   10 MiB     2 ms  VmSize: 1329780 kB  VmRSS: 17220 kB
wrote   20 MiB     4 ms  VmSize: 1329780 kB  VmRSS: 27460 kB
wrote   30 MiB     6 ms  VmSize: 1329780 kB  VmRSS: 37700 kB
wrote   40 MiB     8 ms  VmSize: 1329780 kB  VmRSS: 46404 kB
$ runc list
ID          PID         STATUS      BUNDLE      CREATED     OWNER
```

这一回，`eat` 撞线之后，`echo exit=$?` 都没能执行，因为连 `sh` 也一起没了。`runc list` 是空的，容器已经结束。

Kubernetes 从 1.28 版起，在 cgroup v2 的节点上默认给容器打开了这个开关。原因就是上面说的，整个容器干脆地退出，才好重新拉起一个完整的。

## 撞墙之前，先踩刹车

有没有温和一点的办法，不要一上来就是生死？

有的，它叫 `memory.high`。它也是一条线，不过越过它的进程不会被杀，内核会一边逼着回收，一边让申请内存的那个进程停下来睡一会儿，越得越多，睡得越久。

先把 `eat` 组删掉重建，让计数从零开始。再把 `high` 设成 30 MB，`max` 仍是 50 MB，让 `eat` 要 40 MiB，最多给它 8 秒：

```console
$ rmdir /sys/fs/cgroup/eat; mkdir /sys/fs/cgroup/eat
$ echo 30M > /sys/fs/cgroup/eat/memory.high; echo 50M > /sys/fs/cgroup/eat/memory.max
$ cat /sys/fs/cgroup/eat/memory.high /sys/fs/cgroup/eat/memory.max
31457280
52428800
$ timeout 8 bash run-in.sh eat ./eat 40; echo exit=$?
asked for 40 MiB       VmSize: 1268340 kB  VmRSS: 5424 kB
wrote   10 MiB     2 ms  VmSize: 1268340 kB  VmRSS: 15876 kB
wrote   20 MiB     3 ms  VmSize: 1268340 kB  VmRSS: 26116 kB
exit=124
$ cat /sys/fs/cgroup/eat/memory.events
low 0
high 187
max 0
oom 0
oom_kill 0
oom_group_kill 0
```

前 20 MiB 只花了 3 毫秒。越过 30 MB 以后，它几乎走不动了，8 秒都没能再写完 10 MiB，最后被 `timeout` 命令结束，124 就是超时的意思。`oom_kill` 是 0，没有谁被内核杀掉，`high` 这一栏却记了 187 次。

刹车踩在哪里也有讲究。内核不会在记账的半路上让进程睡觉，那时它手里可能正拿着内核的锁，睡着了会连累别人。所以只是先记下超了多少，等它要从内核返回用户态的那一刻，再按超出的量罚它停一会儿。

`high` 更适合用在能腾出内存的场合，给程序一点时间，把缓存之类的东西吐出来。像 `eat` 这样全是匿名页的，踩着刹车也挪不动，只是从猝死变成了卡住。Kubernetes 也能替容器设置 `memory.high`，不过默认并不开，要管理员在节点上主动打开。这样的谨慎有它的道理：卡住的服务，往往比重启的服务更难处理。

## 账上都有什么

最后看一看，一个普通的服务，内存都花在哪里。给 notes 建一个组，记两百条笔记，然后看它的明细：

```console
$ cat /sys/fs/cgroup/notes/memory.current
15876096
$ grep -E '^(anon|file|kernel|sock|shmem|slab|kernel_stack|pagetables|percpu) ' /sys/fs/cgroup/notes/memory.stat
anon 13979648
file 4096
kernel 745472
kernel_stack 360448
pagetables 122880
percpu 1056
sock 0
shmem 4096
slab 235608
```

总共 15876096 字节，大约 15 MB，几乎都是 `anon`，也就是 notes 自己的堆和栈。

`kernel` 有 700 多 KB，是内核为了照顾它而花掉的，比如每条线程都要有一个内核栈，每个进程都要有页表。所以线程开得特别多的程序，光这一项就很可观。`sock` 是网络连接的缓冲区，连接积压的时候会涨。`slab` 和 `percpu` 也是内核自己的开销，前者放各种小对象，比如打开文件的记录，后者是给每个 CPU 各备一份的数据。`shmem` 是几个进程共用的内存，下一课会看到它的另一种用法。

这些全都算在这个组的账上。你给容器设的上限，要装得下程序的堆，还要装得下线程、页表和连接缓冲。有的程序把堆的上限设成和容器的上限一样大，那就注定会出事。

Go 程序可以用环境变量 `GOMEMLIMIT` 告诉运行时大概能用多少，快到时它会更勤快地清理不用的对象；Java 则可以按容器上限的百分比来设堆的大小。一般留出一到两成的余地，给堆以外的东西。

至于真的遇到 OOM，该加内存还是该查程序，看 `anon` 随时间的走势就能分个大概。它涨到一个高度就稳住了，说明程序确实需要这么多，上限设小了；它一直往上爬，从来不回头，那多半是泄漏，加一倍上限只是让它晚几天再死。

还剩一项 `file`，这里只有 4096 字节，几乎可以忽略。请记住它的名字。

## 总结

申请内存只是圈地，圈地不要钱，真正的分配和记账都发生在缺页的那一刻。记不上账，内核先回收，回收不出来，才挑一个进程发 9 号信号。

所以那个 137 背后有一条完整的线索：`memory.events` 说明有没有这回事，内核日志说明当时的局面，进程自己则永远说不出话来。

不过如果你去看真实的容器，会发现一个对不上的地方。很多容器的内存用量，常年贴着上限，90% 甚至 99%，看着触目惊心，却跑了几个月也没被杀过。

`eat` 写到 40 多 MB 就死了，它们凭什么能一直贴着线走？答案就在刚才那个几乎是零的 `file` 里。

## 换个地方想一想

一个容器退出，退出码是 137。同事说：「内存不够了，把上限加一倍吧。」你应该先做什么？

1. 按他说的加，137 就是内存不足的代码
2. 查 memory.events 的 oom\_kill 和内核日志里有没有 Memory cgroup out of memory，没有的话，去查是谁发了 9 号信号
3. 看容器里 free 命令显示的剩余内存还有多少

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

137 只说明进程被 9 号信号结束。内存耗尽会这样，停容器超时后的强杀也会这样。free 显示的是整台机器，和这个容器的上限无关。查到确实是 OOM，再看明细，分清是程序在漏内存，还是上限真的设小了。

</details>

## 关联实测

- [同样 8 MiB，anon 和 file 怎么记账](observation-linux-memory-kinds.md)：只申请 8 MiB 私有匿名映射、写入 8 MiB 自有普通文件，没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 也包含 tmpfs/shared memory，本次用 ext4 与 shmem=0 限定解释。各字段不是原子快照，anon+file 也不是完整总内存。

## 来源

2026-12-26 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，cgroup v2，swap 为 0，eat 由 Go 1.27.2 编译。内核日志只摘录相关的行。源码引自 Linux v5.14。

- [Control Group v2：Memory（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/Documentation/admin-guide/cgroup-v2.rst>)：memory.max、memory.high、memory.events、memory.oom.group 与 memory.stat 各项
- [mm/memcontrol.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/mm/memcontrol.c>)：try\_charge\_memcg 先回收、再重试、最后 OOM
- [mm/oom\_kill.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/mm/oom_kill.c>)：打分的依据与 oom\_score\_adj
- [proc(5)：oom\_score\_adj](<https://man7.org/linux/man-pages/man5/proc_pid_oom_score_adj.5.html>)：调整值的范围与含义
- [Node-pressure Eviction：oom\_score\_adj](<https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/>)：Kubernetes 给不同容器设的调整值
- [Kubernetes 1.28 CHANGELOG](<https://github.com/kubernetes/kubernetes/blob/master/CHANGELOG/CHANGELOG-1.28.md>)：cgroup v2 上默认启用 memory.oom.group

## 相关的值班

- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

上一篇：[CPU 限额：为什么机器很闲，容器却很慢](cpu-quota.md) · 下一篇：[页缓存：不算占用的占用](page-cache.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
