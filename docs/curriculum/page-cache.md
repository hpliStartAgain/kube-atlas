# 页缓存：不算占用的占用

<a id="50-mib-上限为什么能写完-80-mib"></a>
<a id="步骤-1先确认文件字节数与上限"></a>
<a id="步骤-2在写入完成后读页类型"></a>
<a id="步骤-3算一次-working-set-估计"></a>
<a id="步骤-4检查回收压力计数的反例"></a>
<a id="步骤-5用映射释放状态固定文件基线"></a>
<a id="步骤-6写入并-fsync-后检查-file"></a>
<a id="步骤-7删除独占文件观察文件页下降"></a>
<a id="步骤-8任务归零后检查残余内核记账"></a>
<a id="步骤-9换一个不可直接类比的存储条件"></a>
<a id="页缓存的寿命短于累计文件长度"></a>
<a id="working-set-不是可回收性的精确证明"></a>

第二部分 容器的本质

上限 50 MB 的组，顺顺当当写完了一个 80 MB 的文件，没有报错，没有谁被杀。这一课弄清楚写出去的文件先去了哪里，为什么有的内存说丢就丢，以及监控上那个贴着上限的数字该怎么读。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/page-cache) · 约 23 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课，`eat` 在 50 MB 的上限里写到 40 多 MB 就被杀了。而真实世界里，许多容器的内存用量常年贴着上限，却活得好好的。

它们用掉的，一定是另一种内存。我们来做一个和 `eat` 很像的实验，也是在 50 MB 的组里写 80 MB，只是这一次写的是文件。

## 往 50 MB 里写 80 MB

这一课的实验会反复读写磁盘、清空缓存，会影响整台机器，所以我换到了一台临时的小虚拟机里做，内存 300 MB，用完就扔，内核和前几课用的一样。

`dd` 是一个搬运数据的命令，`if` 是从哪里读，`of` 是写到哪里。`/dev/zero` 是一个取之不尽的零，这里用它当原料，写出一个 80 MB 的文件：

```console
$ mkdir /sys/fs/cgroup/a; echo 50M > /sys/fs/cgroup/a/memory.max
$ ./run-in.sh a dd if=/dev/zero of=/data/big bs=1M count=80
80+0 records in
80+0 records out
83886080 bytes (80.0MB) copied, 0.198190 seconds, 403.7MB/s
$ cat /sys/fs/cgroup/a/memory.current
51322880
$ cat /sys/fs/cgroup/a/memory.events
low 0
high 0
max 145
oom 0
oom_kill 0
oom_group_kill 0
$ ls -l --color=never /data/big
-rw-r--r--    1 root     root      83886080 Dec 25 17:59 /data/big
```

80 MB 一个字节不少地写完了，只用了 0.2 秒。

再看账本，`memory.current` 有 51322880 字节，离上限只差 1 MB 左右。`max 145` 说明它撞线撞了 145 次，比 `eat` 多得多，可 `oom` 是 0，一次都没有走到绝路。

这里有两件事要解释。第一，`dd` 自己手里只有一个 1 MB 的缓冲区，这 50 MB 是谁用掉的？第二，撞了这么多次线，为什么每一次都能化险为夷？

## 内存里的那一份

看看账本的明细：

```console
$ grep -E '^(anon|file|file_dirty|file_writeback|inactive_file|active_file|pgscan|pgsteal|slab) ' /sys/fs/cgroup/a/memory.stat
anon 0
file 45875200
file_dirty 4915200
file_writeback 0
inactive_file 45875200
active_file 0
slab 5214616
pgscan 9280
pgsteal 9280
```

`dd` 已经退出，匿名页是 0。占大头的是 `file`，45875200 字节，将近 44 MB。上一课请你记住的就是它。它和 `memory.current` 之间还差 5 MB 多，大部分在 `slab` 那一行，内核管理这些文件时要存很多小对象，也记在这个组的账上。

`file` 是页缓存，page cache。第一部分讲文件的时候说过，程序不直接碰磁盘，它用 `read` 和 `write` 请内核代劳。内核在中间留了一手：凡是经手的文件内容，都在内存里存一份。

读的时候，先看内存里有没有，有就直接给，不必再去磁盘。写的时候更进一步，把数据放进内存就告诉程序「写好了」，真正写到磁盘是稍后的事。写文件的代码在 `mm/filemap.c` 里，每一页都要走一遍这几步：

```c
status = a_ops->write_begin(file, mapping, pos, bytes, flags,
				&page, &fsdata);
/* …… */
copied = copy_page_from_iter_atomic(page, offset, bytes, i);
/* …… */
status = a_ops->write_end(file, mapping, pos, bytes, copied,
				page, fsdata);
/* …… */
balance_dirty_pages_ratelimited(mapping);
```

`write_begin` 找到这段内容对应的内存页，没有就新分配一页，记账就发生在这里。中间一步把程序的数据抄进去。`write_end` 把这一页标记成「改过了」。最后一行检查一下改过的是不是攒得太多，太多就让写的人慢一点。

整个过程没有一步在等磁盘。0.2 秒写完 80 MB，快就快在这里。

这么做是因为磁盘比内存慢几百上千倍，而程序又总爱反复读写同一些文件。所以内核的想法一向是，空着的内存就是浪费，不如都拿来放文件内容。

读文件还有一个额外的优惠。内核发现你在从头往后顺着读，就会提前把后面的内容也读进来，等你真的要的时候已经在内存里了，这叫预读。

用 `free` 可以从整台机器的角度看到这件事。下面新建一个 `b` 组，用它读一个 20 MB 的文件，之前和之后各看一次：

```console
$ mkdir /sys/fs/cgroup/b; echo 50M > /sys/fs/cgroup/b/memory.max
$ free -m
              total        used        free      shared  buff/cache   available
Mem:            244          26         146          13          72         197
Swap:             0           0           0
$ ./run-in.sh b dd if=/data/f20 of=/dev/null bs=1M 2>/dev/null
$ free -m
              total        used        free      shared  buff/cache   available
Mem:            244          25         126          13          92         197
Swap:             0           0           0
```

`buff/cache` 从 72 涨到 92，`free` 从 146 降到 126，差的都是那 20 MB。而最后一栏 `available` 一点没动，它的意思是「如果现在有程序要内存，大概能给出多少」，页缓存里能让出来的部分也算在内。

很多人第一次看到 `free` 一栏只剩一点点，以为内存快用光了，其实该看的是 `available`。

想绕开这一层也可以，数据库就常常这么做，因为它自己有一套更懂业务的缓存。打开文件时带上 `O_DIRECT` 标志，数据就在程序和磁盘之间直接传，这叫直接 I/O。`dd` 也支持：

```console
$ mkdir /sys/fs/cgroup/d; echo 50M > /sys/fs/cgroup/d/memory.max; ./run-in.sh d dd if=/dev/zero of=/data/dio bs=1M count=80 oflag=direct
80+0 records in
80+0 records out
83886080 bytes (80.0MB) copied, 0.054036 seconds, 1.4GB/s
$ grep -E '^(anon|file) ' /sys/fs/cgroup/d/memory.stat; cat /sys/fs/cgroup/d/memory.events
anon 0
file 45056
low 0
high 0
max 0
oom 0
oom_kill 0
oom_group_kill 0
```

同样 80 MB，页缓存里只有 44 KB，一次线都没撞过。这台虚拟机的磁盘其实是宿主机上的一个文件，所以速度看着比刚才还快，这个数字不必当真，看的是账。

## 写进内存，还没写进磁盘

程序听到「写好了」的时候，数据还只在内存里。如果这时突然断电，会怎样？

会丢。这种改过了、但还没有抄回磁盘的页，叫脏页。`file_dirty` 记的就是它们。

刚才那次写得太多，中途内核已经在陆续往磁盘抄了，看不清楚。我们换一个组，只写 4 MB：

```console
$ mkdir /sys/fs/cgroup/e; echo 50M > /sys/fs/cgroup/e/memory.max
$ ./run-in.sh e dd if=/dev/zero of=/data/small bs=1M count=4
4+0 records in
4+0 records out
4194304 bytes (4.0MB) copied, 0.009824 seconds, 407.2MB/s
$ grep -E '^(file|file_dirty|file_writeback) ' /sys/fs/cgroup/e/memory.stat
file 4194304
file_dirty 4194304
file_writeback 0
$ sync
$ grep -E '^(file|file_dirty|file_writeback) ' /sys/fs/cgroup/e/memory.stat
file 4194304
file_dirty 0
file_writeback 0
```

`dd` 结束时，4194304 字节全是脏的，磁盘上一个字节都还没有。`sync` 命令要求内核把所有脏页立刻抄到磁盘，抄完以后，`file_dirty` 变成了 0。`file_writeback` 是正在抄、还没抄完的页，我们看的时候要么没开始，要么已经结束，所以一直是 0。

请注意 `file` 没有变，还是 4194304。内容抄到了磁盘，内存里的那一份仍然留着，只是从「脏」变成了「干净」。干净的意思是，它和磁盘上的一模一样，随时可以丢。

平时没有人会去敲 `sync`，内核有自己的节奏。这台机器上的默认设置是，后台线程每 5 秒醒来看一次，脏了超过 30 秒的就抄回去；脏页的总量太多时，也会提前动手。这个过程叫回写，writeback。

对一般的文件，丢掉最后几十秒没什么要紧。可是数据库说了「提交成功」，就不能再反悔。这样的程序会在写完之后再调用一个系统调用 `fsync`，它要等到这个文件的数据真的落在磁盘上才返回。

```console
$ ./run-in.sh e dd if=/dev/zero of=/data/small2 bs=1M count=4 conv=fsync
4+0 records in
4+0 records out
4194304 bytes (4.0MB) copied, 0.013124 seconds, 304.8MB/s
$ grep -E '^(file|file_dirty|file_writeback) ' /sys/fs/cgroup/e/memory.stat
file 8388608
file_dirty 0
file_writeback 0
```

加上 `conv=fsync`，`dd` 结束的那一刻就没有脏页了。代价是慢，它得等磁盘。

回写还会带来一种让人摸不着头脑的慢。写内存很快，抄磁盘很慢，如果一个程序写得比磁盘抄得还快，脏页就会越攒越多。攒到一定的量，内核会让写的那个程序停一停，等一等磁盘，刚才源码里的最后一行就是在做这件事。

于是你会看到，程序写日志写了半个小时都飞快，某一刻突然每次 `write` 都要等上几十毫秒。它的代码没有变，只是前面欠的账到了该还的时候。

我们的 notes 没有调用 `fsync`。所以，如果你刚记下一条笔记，机器就断电了，这条笔记很可能找不回来。而如果只是 notes 自己崩溃，笔记不会丢，因为页缓存归内核保管，和进程的生死无关。这两种情形常常被混为一谈。

## 能丢的，和不能丢的

现在可以回答第二个问题了：撞了 145 次线，为什么都没事？

因为每一次撞线，内核去回收的时候都有东西可丢。前面写进去的内容早就抄到了磁盘，那些页是干净的，直接扔掉就行，将来谁要读，再从磁盘读回来。`pgscan` 是回收时检查了多少页，`pgsteal` 是成功收回多少页，两个都是 9280，看一页收一页，毫无阻力。

9280 页乘以 4 KB，大约 36 MB，加上还留着的 44 MB，正好是那个 80 MB 的文件。它像流水一样经过这 50 MB，后面的进来，前面的出去。

<strong>同样是占着内存，区别在于丢了以后还能不能找回来。文件页在磁盘上有原件，匿名页没有。</strong>

那么如果这个文件没有原件呢？有一种文件系统就是这样，叫 tmpfs，它整个住在内存里，没有磁盘。很多系统的 `/tmp`、`/dev/shm` 就是它。我们把同一条命令的目的地换成 tmpfs 上的 `/tmp`：

```console
$ ./run-in.sh a dd if=/dev/zero of=/tmp/big bs=1M count=80; echo $?
Killed
137
$ grep -E 'oom|max' /sys/fs/cgroup/a/memory.events
max 355
oom 1
oom_kill 1
oom_group_kill 0
$ ls -l --color=never /tmp/big
-rw-r--r--    1 root     root      50954240 Dec 25 17:59 /tmp/big
$ rm /tmp/big
```

命令几乎一样，这一次被杀了。写到 50954240 字节，刚好撑满上限，内核无处可抄，也没有 swap，只能动手。

更麻烦的是，`dd` 死了，文件还在。杀掉进程并不能让 tmpfs 里的文件消失，那 50 MB 仍然占着，直到有人把文件删掉。所以往 tmpfs 里写日志、写临时文件，是要当成用内存来算的。Kubernetes 里有一种卷可以选择放在内存里，用的就是 tmpfs，道理相同。

再看一个反过来的场面。先让页缓存把这个组塞满，然后运行上一课的 `eat`，要 30 MiB：

```console
$ ./run-in.sh a dd if=/data/big of=/dev/null bs=1M 2>/dev/null; grep -E '^(anon|file) ' /sys/fs/cgroup/a/memory.stat
anon 0
file 50855936
$ ./run-in.sh a ./eat 30
asked for 30 MiB       VmSize: 1257844 kB  VmRSS: 1280 kB
wrote   10 MiB     9 ms  VmSize: 1257844 kB  VmRSS: 11648 kB
wrote   20 MiB    19 ms  VmSize: 1257844 kB  VmRSS: 21888 kB
wrote   30 MiB    29 ms  VmSize: 1257844 kB  VmRSS: 32128 kB
$ grep -E '^(anon|file) ' /sys/fs/cgroup/a/memory.stat; grep oom_kill /sys/fs/cgroup/a/memory.events
anon 0
file 19660800
oom_kill 1
```

运行之前，页缓存已经占了 50855936 字节，几乎一点余额都没有。`eat` 却顺利拿到了 30 MiB，`oom_kill` 还是刚才那个 1，没有增加。

腾出来的地方从哪来的，看 `file` 就知道，从 50 MB 缩到了 19 MB。`anon` 是 0，因为查看的时候 `eat` 已经退出，它的内存全部归还了，而被挤出去的文件内容不会自己回来。

这就是贴着上限却安然无恙的原因。它们的内存里装的多半是页缓存，程序真要用的时候，内核会悄悄让出来。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/page-cache)

## 谁先碰到，算在谁头上

页缓存还有一个让人意外的地方：同一个文件，两个组都读，账算在谁身上？

我先清空缓存，让刚才的 `b` 组读一个 20 MB 的文件，再让新建的 `c` 组读同一个。`/proc/diskstats` 里有一列记着从这块磁盘一共读了多少个扇区，每个扇区 512 字节，读之前和读之后各看一眼，就知道有没有真的去读磁盘：

```console
$ awk '$3=="vda"{print $6}' /proc/diskstats
204840
$ ./run-in.sh b dd if=/data/f20 of=/dev/null bs=1M 2>/dev/null
$ awk '$3=="vda"{print $6}' /proc/diskstats
245800
$ ./run-in.sh c dd if=/data/f20 of=/dev/null bs=1M 2>/dev/null
$ awk '$3=="vda"{print $6}' /proc/diskstats
245800
$ grep '^file ' /sys/fs/cgroup/b/memory.stat /sys/fs/cgroup/c/memory.stat
/sys/fs/cgroup/b/memory.stat:file 20971520
/sys/fs/cgroup/c/memory.stat:file 0
```

`b` 读的时候，扇区数增加了 40960，乘以 512 正好是 20 MiB，是实实在在从磁盘读来的。`c` 读的时候一个扇区都没有增加，它读到的是 `b` 留在内存里的那一份。

可是账全在 `b` 头上，`c` 是 0。

上一课说过，归属标签贴在每一页上，一页只能属于一个组，谁先碰到就算谁的。页缓存是全机器共用的，后来的人搭了便车，不用付钱。

程序的可执行文件和依赖库也是文件，运行时同样要读进页缓存，再映射到进程的地址里。所以同一台机器上跑十个相同镜像的容器，程序代码在内存里只有一份。讲 OverlayFS 的那一课说过下层文件在磁盘上只存一份，到了内存里也是如此，省下来的是双份的好处。

这也给日常观察带来一点麻烦。两个一模一样的容器，用的是同一个镜像，内存用量却差了几十 MB，很可能只是因为其中一个先启动，替大家把程序文件和依赖库读进了内存。重启一次，这个数又会变。所以比较两个容器时，不要拿 `memory.current` 直接相减。

## 该丢哪一页

内核需要腾地方的时候，丢哪些页也是有讲究的。丢掉一个马上又要用的，等于白丢，还得再读一次磁盘。

一个自然的想法是，丢掉最久没有用过的。可是如果真的只按这一条办事，会有一个漏洞。有人从头到尾扫一遍大文件，比如做备份，几个 GB 的内容涌进来，每一页都是「刚刚用过」，于是把真正常用的内容全挤了出去，而这些新来的，再也不会有人看第二遍。

所以内核把文件页分成两条队，一条叫 inactive，一条叫 active。新来的先进 inactive。在那里再被访问一次，说明它确实有用，才升到 active。腾地方时先从 inactive 里丢。

升级的判断在 `mm/swap.c` 的 `mark_page_accessed` 里，去掉特殊情形，主干是这样：

```c
if (!PageReferenced(page)) {
	SetPageReferenced(page);
/* …… */
} else if (!PageActive(page)) {
	/* …… */
	if (PageLRU(page))
		activate_page(page);
	/* …… */
	ClearPageReferenced(page);
```

第一次访问，只是在页上做一个记号。第二次访问，看见有记号，才把它搬到 active。

我们来验证一下。`f` 是新建的一个组，上限同样是 50 MB。它先把 20 MB 的文件读一遍，再单独把开头 8 MB 重读一遍，最后去扫那个 80 MB 的大文件：

```console
$ ./run-in.sh f dd if=/data/f20 of=/dev/null bs=1M
20+0 records in
20+0 records out
20971520 bytes (20.0MB) copied, 0.010246 seconds, 1.9GB/s
$ grep -E '^(inactive_file|active_file) ' /sys/fs/cgroup/f/memory.stat
inactive_file 20967424
active_file 0
$ ./run-in.sh f dd if=/data/f20 of=/dev/null bs=1M count=8
8+0 records in
8+0 records out
8388608 bytes (8.0MB) copied, 0.002067 seconds, 3.8GB/s
$ grep -E '^(inactive_file|active_file) ' /sys/fs/cgroup/f/memory.stat
inactive_file 12582912
active_file 8388608
$ ./run-in.sh f dd if=/data/big of=/dev/null bs=1M
80+0 records in
80+0 records out
83886080 bytes (80.0MB) copied, 0.074172 seconds, 1.1GB/s
$ grep -E '^(inactive_file|active_file) ' /sys/fs/cgroup/f/memory.stat
inactive_file 42516480
active_file 8388608
```

读第一遍，20 MB 都在 inactive，和整个文件的大小只差一页。重读的那 8388608 字节，一个不差地升到了 active。最后 80 MB 的大文件扫过去，组里装不下，inactive 只留住了最后的 40 MB 左右，前面的都被挤掉了，而 active 那 8388608 字节一点没动。

较新的内核里有一套更精细的办法，叫 MGLRU，把两条队扩展成了好几代，原则没有变，都是多用过几次的才留得久。我这台机器默认开着它，上面的实验是临时关掉以后做的，你在自己的机器上重复，数字可能不会这么整齐。

## 监控上该看哪个数

回到容器的内存用量。`memory.current` 把匿名页和页缓存都算在一起，用它来判断「快不快要出事」，常常是虚惊一场。

所以 Kubernetes 看的是另一个数，叫 working set，工作集。它的算法很简单：

```text
working set = memory.current - inactive_file
```

意思是，把随时可以丢的那部分扣掉，剩下的才是真的在用。拿刚才的 `f` 组来算，扫完大文件以后：

```console
$ cat /sys/fs/cgroup/f/memory.current; echo 40M > /sys/fs/cgroup/f/memory.reclaim; cat /sys/fs/cgroup/f/memory.current
51306496
9068544
```

51306496 减去 `inactive_file` 的 42516480，是 8790016，大约 8 MB。看着快要撑满的一个组，真正在用的只有这么一点。

后半条命令再试一下，它们是不是真的能腾出来。`memory.reclaim` 是一个主动要求回收的开关，写入 `40M`，就是请内核从这个组里腾出 40 MB。用量立刻降到了 9068544，没有任何进程受影响。这个文件是 5.19 版内核加入的，红帽把它带到了自己的 5.14 里。

先猜一下：一个容器的上限是 500 MB。memory.current 是 495 MB，其中 inactive\_file 占 400 MB。另一个容器 memory.current 是 460 MB，inactive\_file 只有 5 MB。哪一个更危险？

1. 第一个，只剩 5 MB 了
2. 第二个
3. 一样危险，都用了九成以上

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

第一个的工作集是 95 MB，还有 400 MB 随时能腾出来。第二个的工作集是 455 MB，能丢的只有 5 MB，程序再多要几十 MB 就会撞上真正的墙。

</details>

节点内存紧张时，Kubernetes 决定要不要赶走一些 Pod，依据的也是整台机器的工作集。

这笔账也解释了一个常见的误会。有人给容器加了一倍内存，第二天一看，用量又贴到了新的上限，就断定程序在漏内存。其实多出来的地方只是又被文件内容填满了，看 `anon` 有没有跟着涨，一眼就能分清。

当然，这个数也不是绝对准确。它把 active 里的文件页都当成不能丢的，而实际上真逼急了，那些也能丢。反过来，inactive 被清得干干净净，程序虽然不会死，却要不停地重新读磁盘，越跑越慢。所以看到服务变慢、磁盘读得很凶、内存又恰好贴着上限，就该想到是页缓存被挤得太小了。

组删掉以后，那些页也不会跟着消失。文件是大家的，缓存留着还能给别人用，直到有人需要这块地方。

## 总结

内存账本的另一半是页缓存。读写文件都要经过页缓存，写进去就算完成，稍后再回写到磁盘，要确保落盘得靠 `fsync`。干净的文件页随时能丢，脏页抄完就能丢，匿名页和 tmpfs 里的内容则无处可退。

所以看到用量贴着上限，先不要慌，减去 `inactive_file` 再下结论。

CPU 和内存都管住了，看上去容器再也没有办法祸害整台机器。可是还有一种资源，它几乎不占内存，也不怎么用 CPU，一个只有一行的脚本，就能在一两秒之内用它让整台机器瘫痪，你连登录上去救场都做不到。

## 换个地方想一想

有个服务把临时文件写在 /dev/shm（一个 tmpfs）里，进程自己的堆只有 100 MB，容器上限 512 MB，却在写了约 400 MB 临时文件以后被 OOM 杀掉。为什么？

1. tmpfs 的文件没有磁盘上的原件，占的内存算在这个组头上，又丢不掉
2. 临时文件属于页缓存，应该会自动回收，这是内核的缺陷
3. /dev/shm 是全机共用的，和容器的上限无关

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

堆的 100 MB 加上 tmpfs 里的 400 MB，合计撞上了 512 MB。它虽然以文件的样子出现，却没有地方可以回写。应当改写到磁盘上的目录，或者按「用内存」来估算上限，并记得及时删除。

</details>

## 关联实测

- [同样 8 MiB，anon 和 file 怎么记账](observation-linux-memory-kinds.md)：只申请 8 MiB 私有匿名映射、写入 8 MiB 自有普通文件，没有 OOM、耗尽、drop\_caches、主动回收或压力测试。memory.stat.file 也包含 tmpfs/shared memory，本次用 ext4 与 shmem=0 限定解释。各字段不是原子快照，anon+file 也不是完整总内存。

## 来源

2026-12-26 实测，同一段会话，在一台 300 MB 内存、swap 为 0 的一次性小虚拟机里完成，内核与前几课相同，为 5.14.0-570.25.1.el9\_6.x86\_64，文件系统 ext4。新旧链表一节临时关闭了 MGLRU。源码引自 Linux v5.14。

- [Control Group v2：Memory（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/Documentation/admin-guide/cgroup-v2.rst>)：file、file\_dirty、inactive\_file 等各项的含义，以及先碰到者记账
- [mm/filemap.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/mm/filemap.c>)：generic\_perform\_write 写入页缓存的步骤
- [mm/swap.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/mm/swap.c>)：第二次访问才升到 active
- [fsync(2) — Linux manual page](<https://man7.org/linux/man-pages/man2/fsync.2.html>)：fsync 返回时的保证
- [Documentation for /proc/sys/vm/](<https://docs.kernel.org/admin-guide/sysctl/vm.html>)：回写的时间与比例设置
- [Node-pressure Eviction](<https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/>)：工作集的算法与驱逐信号
- [Multi-Gen LRU](<https://docs.kernel.org/admin-guide/mm/multigen_lru.html>)：多代 LRU 的开关与思路

## 相关的值班

- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)
- [DiskPressure 在三台渲染节点之间来回跳](disk-pressure.md)

上一篇：[内存上限与 OOM：退出码 137 是谁留下的](memory-oom.md) · 下一篇：[进程数上限：一行脚本怎样拖垮整台机器](pids-limit.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
