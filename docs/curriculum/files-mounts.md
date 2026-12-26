# 文件、目录树与挂载：名字怎样变成磁盘上的字节

第一部分 一个程序怎样跑起来

上一课里，notes 敲门最多的是打开、读、写、关闭文件。这一课从磁盘上的原始字节出发，看名字怎样对应到内容、删掉正在用的文件为什么不腾空间，以及 Linux 怎样用挂载把不同文件系统拼成一棵树。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/files-mounts) · 约 28 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课用 strace 拆开 notes，你会发现它敲内核门次数最多的，是 openat、read、write、close 这几个文件操作。

仔细想想，这其实挺神奇的。我们在代码里只写了 `notes.txt` 这么一个短短的名字，既没告诉内核它在磁盘的哪一块，也没说这块盘是什么格式。可内核照样能把 buy milk 准确存进去，下次还能原样读出来。

这一课，我们就把「名字变成磁盘字节」这件事从头拆开。

为了能直接看到磁盘底层的原始数据，我在一台虚拟机里准备了一块 4 GiB 的空白磁盘 `/dev/vdb`，把它格式化成 Linux 最常用的 ext4 文件系统，挂在 `/srv/notes` 上，然后在里面启动了 notes，编号 2146，发去一条 buy milk：

```console
$ ls -di /srv/notes
25318936 /srv/notes
$ mkfs.ext4 -q -F /dev/vdb
$ mount /dev/vdb /srv/notes
$ findmnt /srv/notes
TARGET     SOURCE   FSTYPE OPTIONS
/srv/notes /dev/vdb ext4   rw,relatime
$ ls -di /srv/notes
2 /srv/notes
$ curl -s -d 'buy milk' localhost:8080
```

先留意一个小变化。`ls -di` 里的 `-d` 看目录本身，`-i` 打印编号。挂载之前，`/srv/notes` 的编号是 25318936；挂上新盘之后，同一个路径的编号突然变成了 2。先记住这个现象，等讲到挂载时我们再回头解开它，现在先盯着刚写出来的 `notes.txt`。

## 名字与内容是分开的：目录、inode 与数据块

很多人直觉上会以为，文件系统是把文件名、大小、权限和文件内容打包存在磁盘的同一个地方。我们直接去盘上看一看，是不是这样。

先用 stat 查一下 notes.txt 的基本信息：

```console
$ stat notes.txt
  File: notes.txt
  Size: 9         	Blocks: 8          IO Block: 4096   regular file
Device: fc10h/64528d	Inode: 13          Links: 1
Access: (0644/-rw-r--r--)  Uid: (    0/    root)   Gid: (    0/    root)
```

这里先看三个数字：大小 9 字节，那是 buy milk 加上末尾的换行符；Inode 编号 13；Links 链接数 1。旁边写着 Blocks 8，那是按 512 字节一个扇区算的，8 个正好 4 KiB，因为 ext4 按 4 KiB 一块分配空间，9 字节的小文件也占一整块。

接下来，我们用 debugfs 这个工具绕过正常的读写路径，直接翻看这块盘的底层结构。先看盘的根目录 `/` 里记着哪些东西：

```console
$ debugfs -R 'ls -l /' /dev/vdb 2>/dev/null
      2   40755 (2)      0      0    4096 25-Dec-2026 17:55 .
      2   40755 (2)      0      0    4096 25-Dec-2026 17:55 ..
     11   40700 (2)      0      0   16384 25-Dec-2026 17:55 lost+found
     12  100755 (1)      0      0 5836960 25-Dec-2026 17:55 notes
     13  100644 (1)      0      0       9 25-Dec-2026 17:55 notes.txt
```

根目录自己的编号是 2，里面一共五条记录，最后一条是 13 号的 notes.txt。

根目录本身的内容存在磁盘的第 8737 块。我们用 dd 直接把这一块原封不动读出来，用 hexdump 印成十六进制，右边是能看懂的文字：

```console
$ dd if=/dev/vdb bs=4096 skip=8737 count=1 iflag=direct status=none | hexdump -C | head -8
00000000  02 00 00 00 0c 00 01 02  2e 00 00 00 02 00 00 00  |................|
00000010  0c 00 02 02 2e 2e 00 00  0b 00 00 00 14 00 0a 02  |................|
00000020  6c 6f 73 74 2b 66 6f 75  6e 64 00 00 0c 00 00 00  |lost+found......|
00000030  10 00 05 01 6e 6f 74 65  73 00 00 00 0d 00 00 00  |....notes.......|
00000040  b8 0f 09 01 6e 6f 74 65  73 2e 74 78 74 00 00 00  |....notes.txt...|
```

盯住第 4 行最末尾和第 5 行开头。notes.txt 前面紧挨着 8 个字节：`0d 00 00 00 b8 0f 09 01`。

我们把这 8 个字节慢动作拆开。前四个字节 `0d 00 00 00` 按低位在前读，就是十六进制 0x0d，换算成十进制正好是 13；接着 `b8 0f` 是这条记录的长度；`09` 是文件名的长度，9 个字符；`01` 表示这是一个普通文件；后面紧跟着的 9 个字节就是 notes.txt。

你会发现，目录里没有文件大小，没有修改时间，没有权限，更没有文件内容。目录其实就是一张极简单的对照表，里面只记一件事：哪个文件名对应哪个编号。

那文件的属性和内容藏在哪里呢？顺着 13 这个编号，我们去翻 13 号 inode。inode 是 index node 的缩写，你可以把它当成这个文件在磁盘上的档案卡：

```console
$ debugfs -R 'stat <13>' /dev/vdb 2>/dev/null
Inode: 13   Type: regular    Mode:  0644   Flags: 0x80000
...
User:     0   Group:     0   Project:     0   Size: 9
Links: 1   Blockcount: 8
...
EXTENTS:
(0):34816
```

权限 0644、主人 root、大小 9、链接数 1、数据放在磁盘第 34816 块，全都在这张档案卡上。唯独没有 notes.txt 这个名字。

最后再直接去读第 34816 块，就能看到我们写进去的原始字节：

```console
$ dd if=/dev/vdb bs=4096 skip=34816 count=1 iflag=direct status=none | head -c 9
buy milk
```

整条路现在完全透明了。<strong>目录只存「名字到 inode 编号」的对照表，inode 存属性和数据块的位置，真正的内容在数据块里。</strong> 三样东西在磁盘上是分开的。

## 删掉正在用的文件，空间为什么不回来

把名字和 inode 分开以后，会顺理成章推出两件事。

第一件是链接。既然名字只在目录里登记，那同一个 13 号 inode 能不能在目录里登记两个名字？我们用 `ln` 建一个硬链接 again.txt，再用 `ln -s` 建一个符号链接 soft.txt，对比着看：

```console
$ ln notes.txt again.txt
$ ln -s notes.txt soft.txt
$ ls -li *.txt
13 -rw-r--r-- 2 root root 9 Dec 25 17:55 again.txt
13 -rw-r--r-- 2 root root 9 Dec 25 17:55 notes.txt
14 lrwxrwxrwx 1 root root 9 Dec 25 17:55 soft.txt -> notes.txt
```

看最左边和第三列。notes.txt 和 again.txt 的 inode 号都是 13，第三列的链接数从 1 变成了 2。这两个名字地位完全平等，没有谁是原件、谁是副本。

soft.txt 则是一个全新的 14 号文件，里面只存着 9 个字节的文字 notes.txt。如果现在把 notes.txt 删掉，看两边有什么区别：

```console
$ rm notes.txt
$ ls -li *.txt
13 -rw-r--r-- 1 root root 9 Dec 25 17:55 again.txt
14 lrwxrwxrwx 1 root root 9 Dec 25 17:55 soft.txt -> notes.txt
$ cat again.txt
buy milk
$ cat soft.txt
cat: soft.txt: No such file or directory
```

rm notes.txt 只是从目录里擦掉了一条名字，把 13 号的链接数减回 1，内容丝毫无损。soft.txt 因为按名字找不到目标而报错；等我们用 mv 把 again.txt 改名回 notes.txt，它在同一个文件系统内只改目录项、不动数据块，inode 还是 13，soft.txt 马上又恢复正常。

硬链接有两个限制：不能跨文件系统，因为两块盘的 inode 编号各自独立；也不能指向目录，免得目录树兜成死循环。符号链接只存一段路径文字，两样都行。

理解了 rm 只删名字，就可以解开运维里几乎人人都踩过的一个大坑：磁盘告警满了，你赶紧删掉一个 500 MB 的大日志，可用空间却一点都没涨。

先猜一下：我们新建一个 500 MB 的 big.log，后台用 tail -f 打开并盯着它，然后执行 rm big.log。接着分别用 du -sm 统计目录大小、用 df -m 看文件系统已用空间，会看到什么？

1. du 和 df 都少了 500 MB，空间已经腾出来了
2. du 少了 500 MB，但 df 显示这 500 MB 仍然被占着
3. rm 直接报错拒绝删除，因为文件正在被打开

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

Linux 允许删掉正在打开的文件，rm 只是抹掉目录项、把链接数减到 0。du 遍历目录找不到它，所以少了 500 MB；但进程手里还捏着对这个 inode 的打开引用，内核不会释放磁盘块，df 看到的已用空间一字节都不会少。

</details>

看实测。先把之前用来演示的 `soft.txt` 删掉（腾出 14 号 inode），再往 `big.log` 写 500 MB 并执行 `sync` 把内存里的改动强制刷到磁盘上，df 从 6 MB 涨到 506 MB，开一个 `tail -f`（PID 2198）盯着它，然后删掉 big.log：

```console
$ df --output=used,avail -m /srv/notes
 Used Avail
    6  3726
$ dd if=/dev/zero of=big.log bs=1M count=500 status=none; sync
$ tail -f big.log >/dev/null &
$ rm big.log
$ sync; df --output=used,avail -m /srv/notes
 Used Avail
  506  3226
$ du -sm /srv/notes
6	/srv/notes
```

du 说整个目录只剩 6 MB，df 却说盘上用掉了 506 MB。那消失的 500 MB 躲在哪里？

去看看 PID 2198 打开的文件描述符，再用 `stat -L` 穿透链接看它背后的 inode：

```console
$ ls -l /proc/2198/fd | awk 'NR>1{print $9,$10,$11,$12}'
...
3 -> /srv/notes/big.log (deleted)
$ stat -L -c 'inode=%i links=%h size=%s' /proc/2198/fd/3
inode=14 links=0 size=524288000
```

文件虽然没了名字，后面挂着 `(deleted)`，链接数也已经是 0，可 14 号 inode 和那 524288000 个字节依然完好地躺在磁盘上。我们把 tail 结束掉，再看 df：

```console
$ kill 2198; sync; df --output=used,avail -m /srv/notes
 Used Avail
    6  3726
```

500 MB 瞬间回来了。

原因写在 Linux v5.14 的 `include/linux/fs.h` 和 `fs/inode.c` 里。rm 只负责抹目录项、把链接数减一；直到内存里最后一个引用这个 inode 的进程放手，内核才进入 `iput_final`，并调这一小段检查：

```c
static inline int generic_drop_inode(struct inode *inode)
{
	return !inode->i_nlink || inode_unhashed(inode);
}
```

<strong>rm 并不是删除文件，它只是去掉一个名字并把链接数减一；只有链接数归零，而且所有打开它的进程都放手之后，内核才会真正回收磁盘块。</strong>

顺带提醒两个线上常遇的 inode 细节。第一，文件删掉以后，空出来的 inode 编号会被 ext4 重新发给新文件，所以只看号码相同不能断定是同一个文件；而很多编辑器保存配置都是先写新文件再 mv 替换，inode 换了，一直抓着旧描述符的程序就看不到更新。第二，inode 编号本身也是有限的，海量小文件可以把号码全用光；这时 df -h 显示磁盘容量还很空，系统却报没有空间，看一眼 `df -i` 就能水落石出。

## 打开文件以后，内核搭起的三层关系

刚才看到 tail 捏着 3 号描述符拖住了 14 号 inode。我们也看一眼正在运行的 notes，PID 2146，它手里打开了哪些描述符：

```console
$ ls -l /proc/2146/fd | awk 'NR>1{print $9,$10,$11}'
0 -> /dev/null
...
2 -> /dev/null
3 -> socket:[28029]
5 -> anon_inode:[eventpoll]
6 -> anon_inode:[eventfd]
```

它平时并不开着 notes.txt，像上一课看到的那样，每次请求临时打开，用完立刻关掉。

现在想一个很关键的问题：文件描述符和 inode 之间，是直接连着的吗？

假如它们直接相连，立刻会冒出两个矛盾。

第一个矛盾：假如两个程序同时读 notes.txt，各自读到第几个字节了，也就是读写位置，记在哪里？记在 inode 上，甲读走 3 个字节，乙就会漏掉前 3 个字节，互相打架。

第二个矛盾：那把读写位置记在每个进程的描述符表里行不行？也不行。第一课里 bash 在 fork 和 exec 之间，用 `dup2(3, 1)` 让 1 号和 3 号指向同一个文件，或者父子进程往同一个日志文件追加内容，它们需要共用同一个末尾位置，才不会你盖掉我、我盖掉你。

Linux 的解法，是在描述符和 inode 之间插进中间一层，叫作打开文件对象，源码里是 `struct file`。于是打开一个文件以后，内核维护的是三层结构：

- 第一层，进程自己的描述符表。下标 0、1、2、3 就是程序手里的小整数，每个格子指向一个打开文件对象。
- 第二层，打开文件对象。每调用一次 open，内核就新建一份，里面记着当前读写位置 `f_pos`、打开方式和底层读写函数。
- 第三层，磁盘对应的 inode。

我们用十几行 Python 写一个 offsets.py 来验证这三层。它把 notes.txt 打开两次，拿到描述符 a 和 b；再用 dup 复制一份描述符叫 c；从 a 读走 3 字节后，去 `/proc/self/fdinfo/` 看内核记的读写位置 pos 和编号 ino；接着 fork 一个子进程，让子进程从继承来的 a 再读 2 字节，父进程再看一遍：

```python
# 同一个文件：打开两次，再把第一个复制一份，看三个描述符各自读到哪里
import os
a = os.open("notes.txt", os.O_RDONLY)
b = os.open("notes.txt", os.O_RDONLY)
c = os.dup(a)
print("a, b, c =", a, b, c)
print("从 a 读 3 字节:", os.read(a, 3))
def show(who):
    for name, fd in (("a", a), ("b", b), ("c", c)):
        pos, *_ , ino = [l.split()[1] for l in open(f"/proc/self/fdinfo/{fd}")][:4]
        print(f"  {who} {name}: pos={pos} ino={ino}")
show("父进程")
if os.fork() == 0:
    os.read(a, 2); os._exit(0)
os.wait(); print("子进程从继承来的 a 又读了 2 字节"); show("父进程")
```

运行它，盯住 pos 和 ino 两列：

```console
$ python3 offsets.py
a, b, c = 3 4 5
从 a 读 3 字节: b'buy'
  父进程 a: pos=3 ino=13
  父进程 b: pos=0 ino=13
  父进程 c: pos=3 ino=13
子进程从继承来的 a 又读了 2 字节
  父进程 a: pos=5 ino=13
  父进程 b: pos=0 ino=13
  父进程 c: pos=5 ino=13
```

三层结构在这几行输出里一目了然。

a 和 b 来自两次独立的 open，各自建了一个打开文件对象，所以 a 读到 3 时，b 仍然留在 0。

c 来自 dup，没有新建打开文件对象，只是让 5 号和 3 号指着同一份。所以 a 走到 3，c 立刻跟着变成 3。

最后 fork 出来的子进程复制了父进程的描述符表，格子里的指针指的还是同一份打开文件对象。子进程读走 2 字节，父进程里的 a 和 c 齐刷刷变成 5，b 依然是 0。而最右边的 ino 全都是 13，底下是同一个文件。

第一课的重定向为什么能跨 exec 生效，到这里就彻底闭合了：dup2 让 1 号和 3 号指着同一个打开文件对象，exec 换掉程序内存却保留描述符表，新程序照常往 1 号写，字节就稳稳落进那个文件。

按下面这张图把每一步操作和删文件、关描述符的过程连起来走一遍。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/files-mounts)

## 写进去的数据，其实先留在内存里

在继续往外看目录树之前，还有一个很容易被忽略的细节。

开头刚用 curl 给 notes 发完 buy milk，请求已经返回成功，ls 也看到文件有 9 字节。可我们马上用 `filefrag -v` 查它占了磁盘上哪一块，结果却出人意料：

```console
$ filefrag -v notes.txt | sed 1d
File size of notes.txt is 9 (1 block of 4096 bytes)
 ext:     logical_offset:        physical_offset: length:   expected: flags:
   0:        0..       0:          0..         0:      0:             last,unknown_loc,delalloc,eof
notes.txt: 1 extent found
$ sync
$ filefrag -v notes.txt | sed 1d
File size of notes.txt is 9 (1 block of 4096 bytes)
 ext:     logical_offset:        physical_offset: length:   expected: flags:
   0:        0..       0:      34816..     34816:      1:             last,eof
notes.txt: 1 extent found
```

看 physical\_offset 那一列。写完立刻查，物理位置居然是 0，末尾还标着 `unknown_loc,delalloc`，意思是延迟分配，内核根本还没给它分配磁盘块。直到我们执行 sync 强制刷盘，第 34816 号物理块才真正落定。

读文件也一样。在测试机上读同一个 300 MiB 的文件，清空缓存后第一次读速度是 1.6 GB/s，紧接着再读一次，速度直接飙到 6.2 GB/s。

这是因为 Linux 读写磁盘文件，默认都要经过内核在内存里留的一层缓冲，叫页缓存。程序调用 write，内核把数据抄进页缓存就算完成了，随后再找空闲时间慢慢刷回磁盘；读过的文件内容也会留在页缓存里，下次直接从内存拿，省得再去等慢吞吞的硬盘。

这里先埋下这颗伏笔。等第二部分讲到容器内存上限时，你会看到这块页缓存制造出不少让人摸不着头脑的现象。

## 为什么磁盘、内存和 /proc 能用同一套 read

现在把视野放宽一点。接着前面的实验，我们往 notes 里追加了一行 `call mom`（`/srv/notes/notes.txt` 变成了两行、18 字节）。平时用 cat，你读过三种完全不同的东西：

- `/srv/notes/notes.txt`：躺在磁盘上的 ext4 文件，18 字节。
- `/run/tea.txt`：完全住在内存里的 tmpfs 文件，4 字节，机器一重启就没了。
- `/proc/version`：既不在磁盘上，平时也不占固定内存，你去读的那一刻，内核才现场拼出版本字符串给你。用 stat 查它，文件大小甚至报的是 0，可真的去读又能读出 226 个字节。

用 strace 看 cat 读这三样东西，发出的系统调用一字不差：全都是 openat、read、再 read 返回 0、close。cat 压根不知道自己读的是硬盘、内存还是内核现编出来的文字。

内核是怎么做到的？抓下三次读取时内核里的调用栈，从下往上读，一目了然：

```text
ext4（磁盘）                     tmpfs（内存）                    procfs（现场生成）
ext4_file_read_iter              shmem_file_read_iter             proc_reg_read_iter
vfs_read                         vfs_read                         vfs_read
ksys_read                        ksys_read                        ksys_read
do_syscall_64                    do_syscall_64                    do_syscall_64
entry_SYSCALL_64_after_hwframe   entry_SYSCALL_64_after_hwframe   entry_SYSCALL_64_after_hwframe
```

底部四层完全重合，直到 `vfs_read` 才分成三条岔路。翻开 Linux v5.14 `fs/read_write.c` 里的 `vfs_read`，分流就靠这四行：

```c
	if (file->f_op->read)
		ret = file->f_op->read(file, buf, count, pos);
	else if (file->f_op->read_iter)
		ret = new_sync_read(file, buf, count, pos);
```

内核定好了一套统一的操作表，里面留出读、写、打开、关闭等空位，每种文件系统只负责把自己的函数填进去。打开文件那一刻，内核按它属于哪种文件系统，把对应的操作表挂在打开文件对象的 `f_op` 上。以后不管是谁来 read 或 write，上层只管照表调用。

这套统一的中间层，就叫 VFS，虚拟文件系统。网络套接字也一样填了一张自己的表，所以上一课里 write 才能既写磁盘文件又发网络响应。

看一眼 `/proc/filesystems`，这台机器上挂在真实磁盘上的文件系统只有 7 种，不依赖磁盘、全靠内存或内核现做的虚拟文件系统多达 26 种。后面容器用到的 OverlayFS 和 Cgroups 也都在里面。

## 挂载：把另一棵树接上来

一台机器上同时装着几十种文件系统。在 Windows 上，不同磁盘各占一个盘符 C、D、E；Linux 没有盘符，所有文件系统全部拼在一棵以 `/` 开头的目录树里。

拼树的动作，就叫挂载。

当我们执行 `mount /dev/vdb /srv/notes` 时，内核并没有搬动原目录里的任何文件，只是在挂载表里记下一条规则：以后谁沿着路径走到 `/srv/notes` 这个点，就从这里跳进 `/dev/vdb` 这棵新树的根目录继续走。这就是开头挂载前后，`/srv/notes` 的 inode 号从系统盘的 25318936 变成新盘根目录 2 的原因。路径字符串没变，背后指着的那棵树变了。

那么内核做路径解析时，是从哪里起步的呢？

每个进程的登记表上，记着两个起点：这个进程眼中的根目录，和它的当前工作目录。路径以 `/` 开头，就从根目录出发，一段一段往下查；不以 `/` 开头，就从当前工作目录出发。为了不每次都去翻磁盘，查过的目录项都会缓存在内存里，下次直接命中；每穿过一级目录，内核还会核对目录的进入权限。记好「每个进程有自己的根目录」这一点，第二部分给容器换根目录时，换的就是它。

明白了起点和挂载跳转，我们来做一个很容易猜错的实验。

此刻，notes 正以 `/srv/notes` 为当前目录跑着，里面有两行记事：buy milk 和 call mom。我们直接往 `/srv/notes` 上面再挂一个全新的空内存盘 tmpfs，把它盖住：

```console
$ readlink /proc/2146/cwd /proc/2146/root
/srv/notes
/
$ mount -t tmpfs -o size=16m tmpfs /srv/notes
$ ls -di /srv/notes; ls /srv/notes | wc -l
1 /srv/notes
0
$ cat /srv/notes/notes.txt
cat: /srv/notes/notes.txt: No such file or directory
```

盖上去以后，`/srv/notes` 的 inode 号从 2 变成了 tmpfs 根的 1，目录里空无一物，连 `cat /srv/notes/notes.txt` 都报错找不到文件。

先猜一下：现在 /srv/notes 已经被空的 tmpfs 盖住了，cat /srv/notes/notes.txt 报文件不存在。如果此刻执行 curl localhost:8080 请求正在运行的 notes，会返回什么？

1. 返回空，因为 /srv/notes 里已经没有 notes.txt 了
2. 仍然返回 buy milk 和 call mom，而且往里写新内容还能成功
3. notes 立刻报错退出

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

notes 代码里打开的是相对路径 notes.txt，内核从它的当前工作目录出发查找。notes 启动时，当前工作目录就已经指着下面那层 ext4 的 2 号目录，不会因为外面新盖了一层挂载而改变。

</details>

看实测结果：

```console
$ curl -s localhost:8080
buy milk
call mom
$ curl -s -d 'written while covered' localhost:8080
$ ls /srv/notes | wc -l
0
$ findmnt -R /srv/notes
TARGET       SOURCE   FSTYPE OPTIONS
/srv/notes   /dev/vdb ext4   rw,relatime
└─/srv/notes tmpfs    tmpfs  rw,relatime,size=16384k,inode64
$ umount /srv/notes
$ cat /srv/notes/notes.txt
buy milk
call mom
written while covered
```

被空 tmpfs 盖着的时候，notes 不但稳稳读出了两行旧记事，还把新写的那句 `written while covered` 存进了下面的 ext4 里，上面的 tmpfs 依然是空的。等 `umount` 揭开 tmpfs，原目录和刚写进去的新内容全都在。

看 `findmnt -R /srv/notes` 画出的层级：tmpfs 叠在 ext4 之上。从 `/` 走下来的新命令一碰到 `/srv/notes`，就会跳进最顶层的 tmpfs；而 notes 的当前目录始终抓着下面那层 ext4，压根没走过挂载点。有趣的是，哪怕盖住之后再去读 `/proc/2146/cwd`，它打印的依然是 `/srv/notes`，光看名字分不出它站在哪一层。

<strong>挂载不会清空原目录，它只在路径解析经过挂载点时切到新树；已经站在原目录里的进程不受影响。</strong>

挂载还有一种极常用的变体，叫 bind mount，意思是把目录树里已有的一个目录，在另一个位置再开一个入口，不新建文件系统，也不复制数据：

```console
$ mount --bind /srv/notes /srv/view
$ stat -c '%n dev=%d inode=%i' /srv/notes/notes.txt /srv/view/notes.txt
/srv/notes/notes.txt dev=64528 inode=14
/srv/view/notes.txt dev=64528 inode=14
$ mount -o remount,bind,ro /srv/view
$ echo x >> /srv/view/notes.txt
... /srv/view/notes.txt: Read-only file system
$ echo ok >> /srv/notes/notes.txt && echo 从原入口仍然能写
从原入口仍然能写
$ umount /srv/view
```

两条路径指向的设备号和 inode 号一模一样。（这里的 inode 是 14，不是开头的 13，因为中间我用一个新写的文件 mv 替换过它，新文件领到的正是 big.log 腾出来的号码。）更巧妙的是，只读属性可以单独挂在新入口 `/srv/view` 上，从新入口写被拒绝，从原入口写照样畅通。以后把宿主机的配置文件以只读方式挂进容器，底层用的就是这个办法。

## 总结

在这一课里，我们沿着 notes.txt 这个名字一路走到了磁盘上的 9 个字节。目录只存名字到 inode 编号的对照，inode 存属性和块地址，内容在数据块里；rm 只是擦掉一个名字、把链接数减一，要等链接数和所有打开引用都归零，磁盘空间才真正归还。

进程打开文件后，内核搭起描述符表、打开文件对象、inode 三层结构，读写位置记在中间那层，所以两次 open 互不干扰，而 dup 和 fork 共用偏移。写入的数据其实先落在内存的页缓存里；VFS 用统一的操作表抹平了磁盘、内存和 `/proc` 现做文件的差异；挂载和 bind mount 则把不同的文件系统拼成一棵树，路径解析从进程各自的根目录或当前目录出发。

文件这条线走通了。不过回头看刚才 notes 的描述符列表，除了普通文件，它还一直捏着一个 `3 -> socket:[28029]`。这个描述符既不在磁盘上，也不在目录树里，它连着的是网络。当另一台机器上的 curl 敲下回车，请求是怎样穿过网线、网卡和协议栈，最后到达 notes 手里的？下一课，我们就来追踪一个网络请求的全程。

## 换个地方想一想

运维同事发现 /var/log 快满了，用 rm 删掉了正在被应用持续写入的 20 GB 日志 app.log，然后马上把一块新的空白磁盘 mount 到了 /var/log 上。接下来哪项描述是准确的？

1. 原磁盘立刻释放 20 GB，应用接下来的新日志自动写进新挂上的盘里
2. 原磁盘那 20 GB 仍被占着直到应用关闭该描述符或重启，且应用继续沿已打开的描述符写往旧 inode，数据不会进新盘
3. 挂载新盘后，内核自动把已打开的 app.log 迁移到新盘并释放旧空间
4. 新盘挂上 /var/log 以后，原目录下的其他历史文件都被永久删除了

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

应用手里仍握着指向旧 inode 的打开文件对象，rm 不会释放这 20 GB；后续 write 直接写往已打开的描述符，不走路径解析，不会落进新挂载的磁盘。同时挂载只是盖住原目录，不会删掉原目录里的历史文件。

</details>

## 来源

2026-12-25 17:55 实测。独立虚拟机 Rocky Linux 9.6，内核 5.14.0-570.17.1.el9\_6，e2fsprogs 1.46.5，bpftrace 0.22.1，4 GiB 实验盘 /dev/vdb 格式化为 ext4 挂于 /srv/notes，notes PID 2146。全部读数出自同一次会话，采集重定向路径与内部脚本前缀已略去。源码引自 Linux v5.14。

- [include/linux/fs.h（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/include/linux/fs.h>)：struct file、struct inode 与 generic\_drop\_inode 定义
- [include/linux/fdtable.h（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/include/linux/fdtable.h>)：进程文件描述符表结构
- [include/linux/fs\_struct.h（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/include/linux/fs_struct.h>)：进程根目录与当前目录定义
- [fs/namei.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/namei.c>)：路径解析起点与挂载点跳转
- [fs/inode.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/inode.c>)：iput\_final 何时释放链接数为 0 的 inode
- [fs/read\_write.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/read_write.c>)：vfs\_read 按 file-&gt;f\_op 分流
- [fs/namespace.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/namespace.c>)：bind mount 的内核实现
- [inode(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/inode.7.html>)：inode 字段、硬链接与删除时机说明

上一篇：[系统调用：程序怎样请内核办事](syscall.md) · 下一篇：[一个请求怎样到达进程：从网线、协议栈到 read](socket-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
