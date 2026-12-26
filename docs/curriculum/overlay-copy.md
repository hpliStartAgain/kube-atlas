# OverlayFS：很多容器怎样共用同一份文件

<a id="改写与删除最终落在哪一层"></a>
<a id="步骤-1拆开现有挂载参数"></a>
<a id="步骤-2固定两层顺序读取同名文件"></a>
<a id="步骤-3追加一行比较三个视图"></a>
<a id="步骤-4删除合并视图文件"></a>
<a id="步骤-5恢复内容并交换-lower-次序"></a>
<a id="步骤-6先卸载再回读残留"></a>
<a id="copy-up-的触发和数据复制范围"></a>
<a id="whiteout-隐藏名字不抹去旧层字节"></a>

第二部分 容器的本质

十个容器用同一个 200 MB 的根目录，磁盘上要占 2 GB 吗？答案是不用，靠的是把几个目录叠在一起看。这个巧妙的办法也带来了几个反直觉的后果，比如删掉文件不会变小，改一个字节却要复制一整份。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/overlay-copy) · 约 21 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课，我们给 notes 换了一个根目录，用的是一份不到 10 MB 的 Alpine。

两个容器，我就复制两份，一眨眼的事。可是现实里的根目录动辄几百兆，里面有完整的语言环境和各种工具。假设是 200 MB，一台机器上跑十个容器，就要占 2 GB 磁盘，启动第十一个之前，还得先等 200 MB 复制完。

更可惜的是，这十份几乎一模一样。容器运行期间真正会改的，可能就是一两个日志文件。

能不能让大家共用一份？直接共用肯定不行，甲容器改了 `/etc/hosts`，乙容器立刻就看到了，隔离就白做了。

我们需要的是这样一种东西：读的时候大家读同一份，写的时候各写各的，而且程序自己完全感觉不到。

你可能已经想起来了，第一课里见过一个一模一样的思路。fork 的时候，父子两个进程共用同一批内存页，谁要写，内核才给谁复制那一页，叫写时复制。这一课要讲的，就是把写时复制搬到文件上。

## 把几个目录叠起来看

Linux 用来做这件事的，是一种叫 OverlayFS 的文件系统。overlay 是「覆盖」的意思，它自己不存数据，只负责把几个已有的目录叠在一起，拼出一个新的目录给你看。

挂载它需要四个目录，我们先建好，再说它们各是什么：

```console
$ du -sh alpine
8.2M	alpine
$ mkdir -p c1/upper c1/work c1/merged
$ mount -t overlay overlay -o lowerdir=alpine,upperdir=c1/upper,workdir=c1/work c1/merged
$ ls -C c1/merged
bin  etc   lib	  mnt  proc  run   srv	tmp  var
dev  home  media  opt  root  sbin  sys	usr
$ find c1/upper | wc -l
1
```

- `lowerdir`，下层，就是那份 Alpine，只读，内核保证不会改它。
- `upperdir`，上层，这个容器自己的改动都放在这里，现在是空的，`find` 数出来的 1 是目录本身。
- `merged`，合并后的样子，容器看到的就是它。
- `workdir`，内核自己用的工作间，后面会说到，平时不用理它。

`c1/merged` 里什么都有，可我们一个文件也没有复制。它就像把一张透明胶片盖在一幅画上，胶片上还什么都没画，你看到的全是下面的画。

读文件时，内核的规矩也和看胶片一样：先看上层有没有，有就用上层的；没有，再去下层找。

目录稍有不同。如果上下两层都有 `/etc` 这个目录，内核不会只用上层的，那样下层 `/etc` 里的几十个文件就全看不见了。它会把两边的内容合在一起列给你，遇到重名的，以上层为准。所以规矩是：目录合并，文件遮盖。

和前几课一样，这份关系记在挂载表里，从 `mountinfo` 就能读出来：

```console
$ grep overlay /proc/self/mountinfo | tail -1
17833 17830 0:2042 / /srv/c1/merged rw,relatime - overlay overlay rw,lowerdir=alpine,upperdir=c1/upper,workdir=c1/work
```

行尾写明了它由哪几个目录叠成。以后你面对一个陌生的容器，想知道它的可写层放在宿主机的哪个位置，就用这个办法去查。

## 改一个文件，会发生什么

现在往里面写。`/etc/motd` 是登录时显示的一段欢迎文字，它来自下层。我们在末尾追加一行，再去看看上层：

```console
$ echo "welcome to notes" >> c1/merged/etc/motd
$ find c1/upper
c1/upper
c1/upper/etc
c1/upper/etc/motd
$ wc -c alpine/etc/motd c1/upper/etc/motd c1/merged/etc/motd
284 alpine/etc/motd
301 c1/upper/etc/motd
301 c1/merged/etc/motd
886 total
```

上层多出了一个 `etc/motd`。注意它的大小是 301 字节，等于原来的 284 加上我们追加的 17。也就是说，上层里放的是整个文件，不是只有新加的那一行。

而下层的 `alpine/etc/motd` 还是 284 字节，一个字没动。

这个过程叫 copy-up，往上抄。程序要写一个只存在于下层的文件时，内核先把它整个抄到上层，再让程序去写抄来的这一份。从此以后，上层有了同名的文件，下层那份就被盖住了，再也看不到。

新建一个文件更简单，直接放在上层就行，没有什么可抄的：

```console
$ echo "buy milk" > c1/merged/root/notes.txt; find c1/upper -type f
c1/upper/root/notes.txt
c1/upper/etc/motd
```

抄的时候，上层里还没有 `etc` 这个目录，内核就先照着下层的样子把它建出来，再放文件。所以 `find` 列出的有目录也有文件，权限和主人也都和原来的一致。

容器运行期间的一切改动，都会乖乖地落在 `upper` 这一个目录里。这个目录通常叫作容器的可写层。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/overlay-copy)

## 下层是只读的，怎么删文件

写和新建都好理解，删除就有点意思了。

下层不许改，可程序确实要删掉一个来自下层的文件，怎么办？

```console
$ rm c1/merged/etc/alpine-release
$ ls c1/merged/etc/alpine-release
ls: cannot access 'c1/merged/etc/alpine-release': No such file or directory
$ ls -l c1/upper/etc
total 4
c--------- 2 root root 0, 0 Dec 26 01:55 alpine-release
-rw-r--r-- 1 root root  301 Dec 26 01:55 motd
$ cat alpine/etc/alpine-release
3.22.2
```

在 `merged` 里，它确实没了。而在上层，反倒多出来一个同名的东西。

上一课刚讲过，行首的 `c` 表示字符设备，后面跟着主、次两个设备号，这里是 `0, 0`。这个号码不对应任何设备，OverlayFS 拿它当一个记号，叫 whiteout，直译是「涂白」。内核找文件时，在上层看到这个记号，就停下来，回答「没有这个文件」，不再往下层找。

下层的那份一直都在，只是被涂白的胶片遮住了。

先猜一下：你做了一个根目录，下层有一个 64 MB 的缓存文件，对容器毫无用处。你在 merged 里用 rm 把它删掉，希望省一点磁盘。磁盘占用会怎样变化？

1. 少了 64 MB
2. 基本不变
3. 多了 64 MB，因为删除前要先抄到上层

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

删除只是在上层放一个记号，下层的 64 MB 原封不动地留在磁盘上。记号本身几乎不占空间，也不需要先抄一遍。想真正省掉它，只能让它从一开始就不要出现在下层。

</details>

删除目录也用同样的办法。不过还有一种更绕的情况：把整个目录删掉，再建一个同名的新目录。新目录应该是空的，可是下层还有一个同名目录，里面的文件会不会又透上来？

```console
$ rm -r c1/merged/etc/apk; mkdir c1/merged/etc/apk; touch c1/merged/etc/apk/mine; ls c1/merged/etc/apk
mine
$ getfattr -d -m - c1/upper/etc/apk
# file: c1/upper/etc/apk
trusted.overlay.opaque="y"
```

没有透上来，里面只有新建的 `mine`。因为内核在这个新目录上贴了一个标签，写着 `trusted.overlay.opaque="y"`。文件和目录除了权限、主人这些固定的信息，还可以附带一些自定义的标签，叫扩展属性，`getfattr -d -m -` 就是把它们全部列出来。opaque 是「不透明」，意思是这个目录到此为止，下层的同名目录不要再合并进来。

这两种记号在内核里是同一段代码处理的。查找一个名字时，内核从上往下一层层看，每看完一层，决定还要不要继续。下面是 `fs/overlayfs/namei.c` 里的两处判断：

```c
if (ovl_is_whiteout(this)) {
	d->stop = d->opaque = true;
	goto put_and_out;
}
/* …… */
if (ovl_is_opaquedir(d->sb, this)) {
	d->stop = true;
```

`stop` 置为真，就是「到这一层为止，下面的不看了」。碰到 whiteout，停下，并且当作没找到；碰到不透明的目录，也停下，不过这一层自己的内容是算数的。读、改、删三种情形，归根到底都是在回答同一个问题：从上往下，找到哪一层为止。

## 第二个容器，几乎不要钱

现在来验收最初的目标。用同一份 Alpine 当下层，再给第二个容器准备一套自己的上层：

```console
$ mkdir -p c2/upper c2/work c2/merged
$ mount -t overlay overlay -o lowerdir=alpine,upperdir=c2/upper,workdir=c2/work c2/merged
$ tail -1 c1/merged/etc/motd; echo ---; tail -1 c2/merged/etc/motd
welcome to notes
---

$ ls c2/merged/etc/alpine-release
c2/merged/etc/alpine-release
$ du -sh alpine c1/upper c2/upper
8.2M	alpine
8.0K	c1/upper
0	c2/upper
```

第一个容器改过的欢迎词、删掉的文件，在第二个容器里都是原来的样子。而三个目录加起来，占用的还是那 8.2 MB。

回到开头那笔账，十个容器用同一个 200 MB 的根目录，磁盘上只有一份 200 MB，再加上每个容器各自的改动。启动时也不用复制，只需要挂载一次。

省下来的还不止磁盘。看看同一个程序文件在三个地方的 inode 号：

```console
$ stat -c "%i %n" alpine/bin/busybox c1/merged/bin/busybox c2/merged/bin/busybox
1515316 alpine/bin/busybox
1515316 c1/merged/bin/busybox
1515316 c2/merged/bin/busybox
```

三个数字相同，说明它们背后是同一个文件。文件与挂载那一课提过，内核会把读过的文件内容留在内存里，下次就不用再读磁盘。既然是同一个文件，内存里也只需要留一份，十个容器一起用。

<strong>镜像能让几百个容器挤在一台机器上，靠的就是下层只有一份，人人共用；谁要改，谁自己抄一份走。</strong>

## 层可以不止一个

刚才的下层只有一个目录，其实 `lowerdir` 后面可以写很多个，用冒号隔开，左边的盖住右边的。

这正是容器镜像分层的由来。镜像是什么，第三部分会专门讲，这里先看它在目录上的样子。假设分三步做一个根目录，每一步的改动单独存成一个目录：

```console
$ ls -l L/1-base L/2-add L/3-del
L/1-base:
total 8196
-rw-r--r-- 1 root root       5 Dec 26 01:55 readme
-rw-r--r-- 1 root root 8388608 Dec 26 01:55 tool.bin

L/2-add:
total 65540
-rw-r--r-- 1 root root 67108864 Dec 26 01:55 cache.bin
-rw-r--r-- 1 root root        8 Dec 26 01:55 readme

L/3-del:
total 0
crw-r--r-- 1 root root 0, 0 Dec 26 01:55 cache.bin
```

第一步放了一个 8 MB 的工具，第二步改了 `readme`，又产生了一个 64 MB 的缓存，第三步把缓存删掉，于是这一层里只有一个 whiteout。把三层叠起来看：

```console
$ mkdir -p m; mount -t overlay overlay -o lowerdir=L/3-del:L/2-add:L/1-base m
$ ls -l m
total 8196
-rw-r--r-- 1 root root       8 Dec 26 01:55 readme
-rw-r--r-- 1 root root 8388608 Dec 26 01:55 tool.bin
$ cat m/readme
changed
$ du -sm L/*
9	L/1-base
65	L/2-add
0	L/3-del
```

合并后看不到缓存，只有 8 MB 多一点。可是三层加起来，那 64 MB 还在第二层里，搬到哪里都得带着。

很多人写镜像的构建步骤时都踩过这个坑：前一步下载安装包，后一步删掉它，镜像却没有变小。原因就在这里。要想不带走它，下载和删除必须放在同一步里做完，让它根本没有机会留在任何一层。

这次没有写 `upperdir`，所以整个目录是只读的。容器启动时，运行时会在这些只读的层上面，再加一个空的可写层。

## 改一个字节，抄 128 MB

共用的好处看过了，代价在 copy-up 上。它抄的单位是整个文件，不管你要改多少。

做个极端的例子。下层放一个 128 MB 的数据文件，然后写一个小程序，连续三次打开它，每次追加 1 个字节，分别记录打开和写入各花了多久：

```console
$ mkdir -p b/lower b/upper b/work b/merged
$ dd if=/dev/urandom of=b/lower/data.db bs=1M count=128 status=none
$ mount -t overlay overlay -o lowerdir=b/lower,upperdir=b/upper,workdir=b/work b/merged
$ cat append.py
import os, sys, time
def ms(f):
    t = time.perf_counter(); r = f(); return (time.perf_counter() - t) * 1000, r
path = sys.argv[1]
for i in (1, 2, 3):
    t1, fd = ms(lambda: os.open(path, os.O_WRONLY | os.O_APPEND))
    t2, _ = ms(lambda: os.write(fd, b"x"))
    os.close(fd)
    print(f"round {i}: open {t1:8.3f} ms   write 1 byte {t2:6.3f} ms")
$ du -sh b/upper
0	b/upper
$ python3 append.py b/merged/data.db
round 1: open   71.694 ms   write 1 byte  0.020 ms
round 2: open    0.014 ms   write 1 byte  0.004 ms
round 3: open    0.006 ms   write 1 byte  0.003 ms
$ du -sh b/upper
129M	b/upper
```

`open` 后面是打开文件的耗时，`write 1 byte` 后面是写一个字节的耗时。第一次打开用了 70 多毫秒，后面两次只要百分之一毫秒左右，差了几千倍。上层也从 0 变成了 129 MB，多出来的 1 MB 是 `du` 把那 3 个字节向上取整算出来的。

请你留意时间花在了哪里。慢的是第一次打开，写入那一步一直很快。也就是说，内核在你说「我要以可写的方式打开」时就把整个文件抄好了，没有等到真正写的时候。判断的代码在 `fs/overlayfs/copy_up.c` 里：

```c
if (ovl_already_copied_up(dentry, flags))
	return false;

if (special_file(d_inode(dentry)->i_mode))
	return false;

if (!ovl_open_flags_need_copy_up(flags))
	return false;

return true;
```

每一段都是一个「不用抄」的理由，依次是：已经抄过了，不用再抄；是设备之类的特殊文件，不用抄；打开的方式只是读，不用抄。剩下的情况，返回 `true`，抄。

我的实验放在内存文件系统里，70 多毫秒只是内存对内存的速度。换成普通磁盘，几个 GB 的文件抄上几十秒也不奇怪，这段时间里程序就停在 `open` 那一步。

抄的过程中，新文件先放在 `workdir` 里，全部抄完，再用一个瞬间完成的动作移到 `upperdir` 里。这样即使抄到一半断电，上层也不会出现一个残缺的文件。这就是工作间的用处，它必须和上层在同一个文件系统里，否则这个动作就不再是一瞬间的事了。

有没有不用抄的捷径？有一种。如果上下两层在同一个文件系统里，而这个文件系统又支持让两个文件共用磁盘上的数据块，比如 XFS 和 Btrfs，内核会先尝试这个办法，只登记一下「这两个文件的内容相同」，几乎不花时间。源码里的注释写着 `Try to use clone_file_range to clone up within the same fs`，不成功才老老实实地一段段复制。ext4 和我用的内存文件系统都没有这个本事。

那么不写内容，只改权限呢？我把上层清空、重新挂载，让 `data.db` 回到只有下层才有的状态，再来试：

```console
$ umount b/merged; rm -r b/upper b/work; mkdir b/upper b/work
$ mount -t overlay overlay -o lowerdir=b/lower,upperdir=b/upper,workdir=b/work b/merged
$ chmod 600 b/merged/data.db; du -sh b/upper
128M	b/upper
```

上层又多出了完整的 128 MB，一样要抄。这是默认情况下的行为，因为权限和内容属于同一个文件，上层要有这个文件，就得是完整的。所以在镜像的构建步骤里，单独写一步给大目录改权限或者改主人，镜像体积往往会翻一倍。内核后来提供了一个叫 metacopy 的选项，只改权限时可以只抄这些信息，不过它默认没有打开。

内存和文件的写时复制，思路完全相同，单位差别很大，放在一起更容易记住各自的脾气：

| 比较的项目 | fork 之后的内存 | OverlayFS 的文件 |
| --- | --- | --- |
| 平时共用的是 | 同一批物理内存页 | 下层的同一份文件 |
| 什么时候复制 | 第一次写某一页 | 第一次以可写方式打开，或者改权限、改名 |
| 一次复制多少 | 一页，通常 4 KiB | 整个文件 |
| 复制之后 | 两边再无关系 | 上层的盖住下层的 |

由此可以得到两条很实用的规矩。

第一条，数据库这类程序，不要把数据写在容器的可写层里。它的文件大，又频繁地改，第一次修改就可能抄上几个 GB，之后每次打开、查找，还要比普通目录多绕一层。更麻烦的是，可写层跟着容器走，容器删掉，它也就没了。数据应该放在另外挂进来的目录里，绕开 OverlayFS，这就是卷，第七部分会讲。

第二条，容器写日志、写临时文件，写在哪里都会占宿主机的磁盘。可写层默认没有大小限制，一个疯狂打日志的容器能把整台机器的磁盘写满。以后在 Kubernetes 里看到节点报磁盘压力，先查的地方就有它。

## 几处和普通目录不一样的地方

OverlayFS 装得很像一个普通目录，但还是有几处会露馅。

抄过以后，文件的身份会变。下面这两个名字原本是同一个文件，也就是硬链接，文件与挂载那一课讲过，它们 inode 号相同，链接数是 2。改动其中一个以后再看：

```console
$ stat -c "%i %h %n" f/merged/conf f/merged/conf2
1516141 2 f/merged/conf
1516141 2 f/merged/conf2
$ echo new >> f/merged/conf
$ cat f/merged/conf2
old
$ stat -c "%i %h %n" f/merged/conf f/merged/conf2
1516146 1 f/merged/conf
1516141 2 f/merged/conf2
```

`conf` 被抄到了上层，成了一个新文件，inode 号变了，和 `conf2` 从此各走各的。在普通目录里，改一个，另一个必然跟着变。某些靠 inode 号辨认文件的程序，会在这里看走眼。

同样的道理也会影响正在读的程序。甲进程以只读方式打开了下层的一个日志文件，乙进程随后往里面写，触发了 copy-up。早些年的内核里，甲手里拿着的仍然是下层那份旧文件，怎么等也读不到新内容，而它们打开的明明是同一个路径。较新的内核已经改进了这种情况，但如果你在老系统上遇到「日志在写，`tail -f` 却没有动静」，可以往这里想。

另外，挂载之后就不要再从外面直接动 `lower` 和 `upper` 这两个目录了。内核文档说得很明白，这样做的结果是未定义的。想看可以看，要改就通过 `merged` 改。

最后，它只解决共用文件的问题，不管隔离。甲乙两个容器的 `merged` 都躺在宿主机的目录树上，是上一课的换根，才让它们各自只看得见自己的那一个。

## 总结

OverlayFS 把几个目录叠成一个。下层只读，由所有容器共用；上层归容器自己，收纳它的全部改动；合并后的样子，就是容器眼中的根目录。

读，从上往下找到第一个为止。写，先把整个文件抄上来。删，放一个记号遮住。记住这三条，前面那些反直觉的现象都能推出来：删文件不会让镜像变小，改一个字节可能要抄一整个文件，容器删掉改动就没了。

到这里，notes 看见的东西已经全部换成了它自己的一份：主机名、进程编号、挂载表、根目录，还有一个不怕被改乱的文件系统。

可是从 Namespace 开始讲到现在，我反复提醒过一件事，它们一样都不管用量。notes 看不见邻居，却照样可以把整台机器的 CPU 和内存吃光。从下一课起，我们换一套工具，来管「能用多少」。

## 换个地方想一想

某个服务的镜像里带着一个 3 GB 的模型文件，运行时只读取，从不修改。它启动后第一件事是执行 chmod 644 /model/data.bin，保证自己有读权限。在普通磁盘上，这会带来什么？

1. 没有影响，只改权限不改内容
2. 启动变慢，并且每个容器都会多占 3 GB 磁盘
3. chmod 会失败，因为镜像里的文件是只读的

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

默认情况下，改权限也会触发 copy-up，整个 3 GB 文件都要抄进这个容器自己的可写层。十个容器就是 30 GB，还失去了共用一份的好处。应当在制作镜像时就把权限设对。操作本身不会失败，因为容器看到的 merged 是可写的。

</details>

## 关联实测

- [改了 merged，lower 里还剩什么](observation-linux-overlay-copy.md)：本内核把 whiteout 表示为 0:0 字符设备，本次没有核验其他表示。元数据 copy-up、大文件性能与镜像导出也未测试。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

2026-12-26 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，底层文件系统为 tmpfs，大文件耗时不含磁盘读写。源码引自 Linux v5.14。

- [Overlay Filesystem（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/Documentation/filesystems/overlayfs.rst>)：四个目录、whiteout、opaque、copy-up、metacopy 与不可从外部改动底层目录的说明
- [fs/overlayfs/copy\_up.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/overlayfs/copy_up.c>)：打开时判断是否需要 copy-up
- [Use the OverlayFS storage driver](<https://docs.docker.com/engine/storage/drivers/overlayfs-driver/>)：容器运行时怎样使用多个 lowerdir，以及写入性能的说明
- [Image layers（OCI）](<https://github.com/opencontainers/image-spec/blob/main/layer.md>)：镜像层里怎样表示删除

## 相关的值班

- [DiskPressure 在三台渲染节点之间来回跳](disk-pressure.md)

上一篇：[换一个根目录：从 chroot 到 pivot\_root](root-switch.md) · 下一篇：[Cgroups：给一组进程记账和设限](cgroup-tree.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
