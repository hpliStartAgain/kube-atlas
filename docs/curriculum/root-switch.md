# 换一个根目录：从 chroot 到 pivot\_root

<a id="换了根目录内核也会变吗"></a>
<a id="步骤-1分开读取用户态与内核身份"></a>
<a id="步骤-2先辨认-new_root-是否独立挂载"></a>
<a id="步骤-3读切根和旧根解除的动作关系"></a>
<a id="步骤-4对照最小可信-rootfs-的新实测"></a>
<a id="步骤-5检查根cwd-与打开引用"></a>
<a id="pivot_root-的条件与实现入口"></a>
<a id="根文件系统只决定一部分运行环境"></a>

第二部分 容器的本质

让进程把另一个目录当成 /，一个用了四十多年的系统调用就能办到。可是只要十来行代码，里面的程序就能走回来。真正的容器是怎样把退路堵上的？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/root-switch) · 约 22 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课，我们给了 notes 一张属于自己的挂载表。它在里面怎么折腾，都不会影响宿主机。

不过它打开 `/`，看到的还是宿主机的根目录。`/etc/passwd` 照样读得到，`/root` 下面的文件也都在。我们想要的是，它眼里的 `/` 就是我们准备好的那个目录，别的什么都没有。

这一课就来换根。听起来只是一个动作，中间会遇到两件怪事：一个明明存在的文件，系统却说不存在；一个已经换了根的程序，居然能自己走回去。

## 只有一个文件的世界

先试最老的办法。`chroot` 是一个系统调用，也是一个同名的命令，意思是 change root，把某个目录当作根，再去运行一个程序。

我们建一个空目录 `box`，只放一个 notes 进去，然后把它当作根目录，运行里面的 `/notes`：

```console
$ mkdir -p box; cp notes box/
$ ls box
notes
$ chroot box /notes &
2026/12/25 09:58:22 notes: pid=3423484, listening on :8080
$ curl -d 'buy milk' localhost:8080
$ ls box
notes
notes.txt
```

跑起来了。这个进程的整个世界里，一开始只有它自己这一个文件。没有 `/etc`，没有 `/bin`，连 `ls` 都没有。它收到请求后写了 `notes.txt`，文件就落在 `box` 里。

内核是怎么做到的？在文件与挂载那一课里我们提过，每个进程都有自己的根目录和当前目录，解析路径的时候，以 `/` 开头就从根目录出发，否则从当前目录出发。这两样东西也挂在登记表 `task_struct` 上，叫 `fs_struct`：

```c
struct fs_struct {
	int users;
	/* …… */
	int umask;
	int in_exec;
	struct path root, pwd;
```

最后一行就是，`root` 是根目录，`pwd` 是当前目录。

`chroot` 在内核里做的事，除去检查路径和权限，只有 `fs/open.c` 里的这一行：

```c
set_fs_root(current->fs, &path);
```

把 `root` 改指到新的地方，和前面改主机名那次是同一个套路。你可以从外面看到它现在指向哪里：

```console
$ ls -l /proc/3423484/root | awk '{print $9,$10,$11}'
/proc/3423484/root -> /srv/box
```

我做实验的目录在 `/srv` 下面，所以完整的路径是 `/srv/box`。对 notes 来说，这里就是 `/`。

这么看，事情好像已经办完了。

## 文件明明在，却说不存在

趁热打铁，再放一个 `ls` 进去，看看这个小世界里有什么：

```console
$ cp /usr/bin/ls box/
$ chroot box /ls /
chroot: failed to run command '/ls': No such file or directory
$ ls -l box/ls
-rwxr-xr-x 1 root root 140928 Dec 25 17:58 box/ls
```

系统说没有这个文件。可是文件就在那里，权限也对，大小也对。

是不是 `chroot` 命令自己搞错了？用 strace 看一下它发出的系统调用：

```console
$ strace -e trace=execve chroot box /ls / 2>&1 | grep /ls
execve("/usr/sbin/chroot", ["chroot", "box", "/ls", "/"], 0x7ffef644f4d8 /* 24 vars */) = 0
execve("/ls", ["/ls", "/"], 0x7ffe9ae958a0 /* 24 vars */) = -1 ENOENT (No such file or directory)
chroot: failed to run command '/ls': No such file or directory
```

第二行说明，请求确实到了内核，是内核在执行 `/ls` 的时候回答了 ENOENT，也就是「没有这个文件或目录」。

内核没有撒谎，只是没说清楚。它找不到的不是 `/ls`，是另一个文件。

还记得 exec 的过程吗？内核打开程序文件，读里面的 ELF 说明书，按说明布置内存。这份说明书上可以有一栏，写着「请先替我找来某某程序，由它来启动我」。这位帮手叫程序解释器。

用 `readelf` 把这一栏读出来，比较两个程序：

```console
$ readelf -l box/ls | grep interpreter
      [Requesting program interpreter: /lib64/ld-linux-x86-64.so.2]
$ readelf -l box/notes | grep interpreter || echo none
none
```

`ls` 需要 `/lib64/ld-linux-x86-64.so.2`，notes 不需要任何帮手。

这就是动态链接和静态链接的区别。前面提到过，notes 是静态链接的，用到的代码全部打包在自己这一个文件里。`ls` 是动态链接的，它要用的公共代码放在系统的共享库里，运行时才去找。内核自己不管找库这种事，它把活交给解释器：先把解释器装进内存，让解释器去读程序的需求，把共享库一个个找来接好，再把控制权交给 `ls`。

而 `box` 里没有 `/lib64` 这个目录。内核在 `fs/binfmt_elf.c` 里打开解释器失败，就把这个错误原样返回了：

```c
interpreter = open_exec(elf_interpreter);
kfree(elf_interpreter);
retval = PTR_ERR(interpreter);
if (IS_ERR(interpreter))
	goto out_free_ph;
```

用户看到的只有一句「没有这个文件」，没有说明是哪一个。

知道了原因，补上就行。`ldd` 能列出 `ls` 依赖的全部文件，我们把解释器和这几个库复制进去：

```console
$ for f in /lib64/ld-linux-x86-64.so.2 $(ldd /usr/bin/ls | grep -o '/lib64/lib[^ ]*'); do mkdir -p box/lib64; cp $f box/lib64/; done
$ ls box/lib64
ld-linux-x86-64.so.2
libc.so.6
libcap.so.2
libpcre2-8.so.0
libselinux.so.1
$ chroot box /ls /
lib64
ls
notes
notes.txt
```

五个文件补齐，`ls` 就能运行了。

以后你在容器里遇到「No such file or directory」，而文件分明就在眼前，先想想它的解释器在不在。最常见的情形，是在一个系统上编译的程序，放进了另一种系统的目录里，两边解释器的名字或位置不一样。

## 准备一个像样的根目录

一个个文件地凑太累了。发行版早就替我们做好了一整套，把它们打成一个压缩包，解开就能用。我用的是 Alpine 官方提供的最小根目录，解开以后不到 10 MB：

```console
$ chroot alpine /bin/sh
# ls -C /
bin    etc    lib    mnt    proc   run    srv    tmp    var
dev    home   media  opt    root   sbin   sys    usr
# cd ..; pwd
/
# ls -C /../../..
bin    etc    lib    mnt    proc   run    srv    tmp    var
dev    home   media  opt    root   sbin   sys    usr
```

有 shell，有常用命令，有配置文件。这种打包好的整套根目录就是 rootfs，这一部分开头说的「把整个目录树一起带走」，带走的就是它。

我还试着往外走。`cd ..` 停在 `/` 不动，写上一长串 `/../../..` 也没有用。内核在解析 `..` 的时候，会先做一个检查，代码在 `fs/namei.c` 的 `follow_dotdot()` 开头：

```c
if (path_equal(&nd->path, &nd->root))
	goto in_root;
```

当前走到的位置如果正好是这个进程的根，就不再往上。看起来很严密。

先猜一下：这条规则只在一种情况下拦人：往上走的时候，正好踩在自己的根目录上。现在有一个程序，它的当前目录在 /a，然后它把自己的根换成 /a/b，当前目录没有动。接下来它不断执行 cd ..，会怎样？

1. 走到 /a/b 时被拦下
2. 一直走到整棵目录树真正的顶端
3. 第一次 cd .. 就报错，因为当前目录在根的外面

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

chroot 这个系统调用只改了 root，没有改 pwd，所以当前目录留在了新根的外面。（前面 notes 的文件能落在 box 里，是因为同名的命令在调用它之后，又多做了一次 cd /。）从 /a 往上走，会经过 /a 的上级、再上级，永远不会踩到 /a/b，检查也就一次都不会命中。内核没有把「站在根外面」当成错误。

</details>

## 十来行代码就能走回来

把刚才的推理写成程序，就是一个经典的逃逸。它先在当前位置建一个子目录 `x`，把根换到 `x`，而当前目录留在原处；然后一路往上走，走到顶了，再把根换到那里。后半段只是读出系统的名字，证明自己到了哪里：

```go
package main

import (
	"fmt"
	"os"
	"strings"
	"syscall"
)

func main() {
	os.Mkdir("x", 0755)
	syscall.Chroot("x") // 根往下挪一层，当前目录却还留在外面
	for i := 0; i < 20; i++ {
		os.Chdir("..") // 当前目录已经不在新根下面，往上走不再有人拦
	}
	syscall.Chroot(".") // 走到真正的顶端，把它设成自己的根

	data, _ := os.ReadFile("/etc/os-release")
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "PRETTY_NAME") {
			fmt.Println("I can read:", line)
		}
	}
}
```

我把编译好的程序放进 Alpine 的目录里，叫 `escape`，再用 `chroot` 关进去运行：

```console
$ grep PRETTY_NAME /etc/os-release
PRETTY_NAME="Red Hat Enterprise Linux 9.6 (Plow)"
$ chroot alpine grep PRETTY_NAME /etc/os-release
PRETTY_NAME="Alpine Linux v3.22"
$ chroot alpine escape
I can read: PRETTY_NAME="Red Hat Enterprise Linux 9.6 (Plow)"
```

第二条命令证明了，关在里面本该看到 Alpine。第三条却读到了宿主机的 RHEL。它不但出来了，而且接下来能以 root 身份读写宿主机上的任何文件。

需要说明一下，使用 `chroot` 这个系统调用本身要有特权，普通用户的程序做不了这件事。但容器里的程序经常以 root 身份运行，所以不能指望这一点。

问题出在哪里？`chroot` 换掉的只是查找路径的起点，宿主机的整棵目录树仍然完整地挂在那儿，只是绕着不让你走。<strong>只要那棵树还在自己的挂载表里，就总有可能找到一条路走过去。</strong>

所以真正的解法很直接：把宿主机的树从挂载表里拿掉。让它无路可走，因为那边已经什么都没有了。

我们现在正好有条件这么做，上一课已经让 notes 有了一张自己的表，改它不会影响任何人。

## 把两棵树对调，再把旧的扔掉

做这件事的系统调用叫 `pivot_root`，pivot 是「绕着轴转过来」的意思。它接收两个参数：新的根，以及一个用来安放旧根的目录。执行以后，新根转到最上面，旧根被接到你指定的那个目录下。

先要一份自己的挂载表，进到 Alpine 的目录里，建一个 `old` 准备放旧根：

```console
$ unshare --mount sh
# wc -l < /proc/self/mountinfo
343
# cd alpine; mkdir old
# pivot_root . old
pivot_root: failed to change root from `.' to `old': Invalid argument
```

第一次失败了，内核说参数不对。

原因是 `pivot_root` 搬动的单位是「挂载」，也就是挂载表里的一行，而 `alpine` 这时只是某个文件系统里的一个普通目录，在表里根本没有自己的一行，没法搬。内核源码里对应的检查是这几句：

```c
if (new.mnt->mnt_root != new.dentry)
	goto out4; /* not a mountpoint */
```

同一段检查里还有一条，和上一课有关：新根的上级、旧根的上级、安放旧根的位置，只要有一个还是 shared，也一律拒绝。道理很好懂，搬动这么大的一棵树，如果动作还会沿着线传到宿主机，整台机器的根目录就跟着换了。`unshare --mount` 已经默认替我们改成了 private，所以这一条没有拦住我们。

那么只剩「不是挂载点」这一个问题。补救的办法在前面学过，用 bind mount 把这个目录挂到它自己身上。目录的内容没有任何变化，但它在挂载表里就有了自己的一行：

```console
# cd /srv; mount --bind alpine alpine; cd alpine
# pivot_root . old
# pwd; ls -C /
/srv/alpine
bin    etc    lib    mnt    opt    root   sbin   sys    usr
dev    home   media  old    proc   run    srv    tmp    var
```

这次成功了，`/` 已经是 Alpine，还多了一个我们建的 `old`。（`pwd` 打印的 `/srv/alpine` 是 shell 自己记着的旧路径，它还没有反应过来，可以不管。）

这里有个细节值得停下来想一想。`pivot_root` 是一条单独的命令，也就是 shell 生的一个孩子，是孩子去调用了那个系统调用。上一节我们看到，根目录是每个进程登记表上自己的一项，那么孩子换了根，为什么 shell 的根也跟着换了？

因为内核在对调完成以后，特意多做了一步。`pivot_root` 的末尾调用了 `chroot_fs_refs()`，它把系统里的进程挨个看一遍，关键是这两行：

```c
hits += replace_path(&fs->root, old_root, new_root);
hits += replace_path(&fs->pwd, old_root, new_root);
```

凡是根目录或者当前目录正好停在旧根上的，一律改到新根上。留在宿主机挂载空间里的那些进程不受影响，因为它们指着的是另一张表里的另一条记录，虽然内容相同，却不是同一个挂载。

`chroot` 改一个指针，影响的是自己；`pivot_root` 改的是挂载表，影响的是住在这张表里的所有人。两者名字相近，分量完全不同。

旧根到这里并没有消失，它就在 `/old` 下面：

```console
# exec /bin/sh
# ls /old | wc -l
24
# grep PRETTY_NAME /etc/os-release /old/etc/os-release
/etc/os-release:PRETTY_NAME="Alpine Linux v3.22"
/old/etc/os-release:PRETTY_NAME="Red Hat Enterprise Linux 9.6 (Plow)"
```

`exec /bin/sh` 是把当前这个来自宿主机的 shell 换成 Alpine 自己的 shell，不让它继续占用旧根里的文件。

现在来到最关键的一步，把旧根卸载掉，再看看挂载表：

```console
# mount -t proc proc /proc
# wc -l < /proc/self/mountinfo
345
# umount -l /old; rmdir /old
# cat /proc/self/mountinfo
16677 7519 0:21 ... / rw,nosuid,nodev - tmpfs tmpfs rw,inode64
16683 16677 0:1970 / /proc rw,relatime - proc proc rw
```

卸载之前是 345 行，原来的 343 行，加上 bind mount 和新挂的 `/proc`。卸载之后只剩两行：一个根，一个 `/proc`。根那一行的类型写着 `tmpfs`，是因为我把实验目录建在了内存里，换成普通磁盘，这里就是磁盘的文件系统。宿主机的几百个挂载，连同整棵目录树，都从这张表里消失了。

`umount` 后面的 `-l` 是 lazy，惰性卸载：先立刻从目录树上摘下来，谁也别想再走进去，等最后一个使用者离开再真正清理。旧根下面还挂着几百个别的文件系统，用普通的方式卸载会被拒绝，说设备正忙。

再运行一次刚才的逃逸程序：

```console
# escape
I can read: PRETTY_NAME="Alpine Linux v3.22"
```

同一个程序，这次怎么走都还在 Alpine 里。它照样能把根换到 `x`，照样能一路 `cd ..` 走到顶端，只不过现在的顶端就是 Alpine 自己。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/root-switch)

<strong>换根要做到退不回来，靠的是让旧的那棵树从自己的挂载表里消失。</strong> 至于宿主机，它有自己的表，旧根在那边好好的，一点都没有少。

上一课我们看过 runc 的 strace，现在可以认出它后半段在做什么了：

```console
3423384 mount("/srv/demo/rootfs", "/srv/demo/rootfs", 0xc000225f60, MS_BIND|MS_REC, NULL) = 0
...
3423384 pivot_root(".", ".")            = 0
...
3423384 umount2(".", MNT_DETACH)        = 0
```

先把 rootfs 挂到自己身上，再对调，再惰性卸载，`MNT_DETACH` 就是 `-l`。唯一不同的是它两个参数写的都是 `.`，把旧根直接叠在新根上面，省去了建 `old` 目录这一步。同一个位置叠了两层，卸载时先揭掉上面那层，也就是旧根，露出来的正好是新根。

顺便说一个很实用的窍门。容器换了根，宿主机却仍然能看到它里面的文件，入口是 `/proc/PID/root`。3423614 是刚才那个 shell 在宿主机上的编号：

```console
$ ls -C /proc/3423614/root/
bin  etc   lib	  mnt  proc  run   srv	tmp  var
dev  home  media  opt  root  sbin  sys	usr  x
```

从这个入口走进去，看到的是那个进程眼里的目录树，包括它自己挂上的东西。容器里没有 shell、没有 `cat` 的时候，可以从这里直接读它的配置文件和日志。

## 目录之外，还缺几样东西

根换好了，里面的世界却还不完整。看看 `/dev`：

```console
# ls -l /dev
total 0
# echo junk > /dev/null; ls -l /dev
total 4
-rw-r--r--    1 root     root             5 Dec 25 09:58 null
```

`/dev/null` 本该是一个黑洞，写进去的东西都会消失。可是这里的 `/dev` 是空的，于是那一句重定向创建了一个叫 `null` 的普通文件，5 个字节老老实实地存了下来。假如某个程序不停地往 `/dev/null` 里倒日志，它会把磁盘写满。

`/dev/null` 这类文件叫设备文件，里面没有内容，只记着两个数字，主设备号和次设备号。打开它的时候，内核按这两个数字找到对应的驱动程序。`null` 是 1 和 3。我们用 `mknod` 造一个：

```console
# rm /dev/null; mount -t tmpfs none /dev; mknod -m 666 /dev/null c 1 3; echo junk > /dev/null; ls -l /dev
total 0
crw-rw-rw-    1 root     root        1,   3 Dec 25 09:58 null
```

开头的 `c` 表示字符设备，大小的位置上变成了 `1, 3`，写进去的东西也确实不见了。

所以，解开一个 rootfs 压缩包还不够，有几样东西是内核现场提供的，不可能打在包里，每次启动容器都要现挂：

- `/proc`，查看进程信息，`ps` 要靠它。
- `/sys`，查看硬件和内核对象。
- `/dev`，至少要有 `null`、`zero`、`urandom` 几个。有不少程序启动时就要读随机数，没有它会直接失败。

只给必要的几个设备，这也是一道防线。宿主机的 `/dev` 下面有硬盘，把它整个搬进来，里面的 root 就能绕过文件系统，直接读写整块盘。

## 它管不到的地方

换根只解决了文件从哪里来。换完以后，进程编号、端口、内存照旧是共用的，要各自用别的办法处理。

另外，如果是我们主动把宿主机的某个目录挂进了新根，那就等于自己开了一扇门。假如有人为了省事，把宿主机的 `/` 整个挂到容器的某个目录里，前面这些工夫就全白费了。检查容器安全性的时候，第一眼要看的就是它挂进了宿主机的哪些目录。

## 总结

`chroot` 只改登记表上的一个指针，决定从哪里开始找路，宿主机的树还在原处，所以有办法走回去。`pivot_root` 把新旧两个挂载对调，再把旧根从挂载表里卸掉，后路就没有了。它的前提是进程有自己的挂载表，这正是上一课的成果。

我们还顺路弄清了一个常见的报错：文件明明在，系统却说找不到，那多半是它需要的解释器不在新根里。以及，一个能用的根目录，除了发行版的那些文件，还要有内核现场提供的 `/proc`、`/sys` 和 `/dev`。

到这里，每份 notes 都能有一个完整的、属于自己的根目录了。可是新的问题也来了。我的办法是给每个容器准备一份 Alpine，它不到 10 MB，复制一份只要 0.02 秒，看不出什么。换成一个几百兆的系统目录，一台机器上跑一百个容器，难道要复制一百份吗？

它们绝大多数文件一模一样，而且从来不会被改动。下一课，我们来看怎样让很多容器共用同一份文件，又互不影响。

## 换个地方想一想

有人写了一个简易容器，步骤是：unshare 一份自己的挂载表，把传播改成私有，bind mount 新根，pivot\_root 到新根并把旧根放在 /old，然后直接启动业务程序。它漏了什么？

1. 漏了 chroot，pivot\_root 之后还要再换一次根
2. 漏了卸载 /old，业务程序可以从那里读写宿主机的整棵目录树
3. 没有漏，旧根放在 /old 下面，业务程序不知道它的存在

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

pivot\_root 只是把旧根挪了个位置，它仍然完整地挂在 /old 下面，直接 cd /old 就能走进去，连逃逸程序都用不着。必须用 umount -l 把它从挂载表里拿掉。不知道存在不算隔离，内核里还能走到，才是问题。

</details>

## 关联实测

- [改了 merged，lower 里还剩什么](observation-linux-overlay-copy.md)：本内核把 whiteout 表示为 0:0 字符设备，本次没有核验其他表示。元数据 copy-up、大文件性能与镜像导出也未测试。
- [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)：只运行随附的可信静态程序。实验未配置 seccomp 或 user namespace，也未验收不可信负载的安全边界。exitCode=0 来自程序打印，未另采集 wait 退出码。

## 来源

2026-12-25 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，Alpine minirootfs 3.22.2。工作目录为 /srv；最后一处 mountinfo 中的真实路径已用 ... 略去。源码引自 Linux v5.14。

- [chroot(2) — Linux manual page](<https://man7.org/linux/man-pages/man2/chroot.2.html>)：只改变路径解析起点、不改变当前目录，以及手册中给出的逃逸说明
- [pivot\_root(2) — Linux manual page](<https://man7.org/linux/man-pages/man2/pivot_root.2.html>)：参数限制，以及 pivot\_root(".", ".") 的用法
- [execve(2) — Linux manual page](<https://man7.org/linux/man-pages/man2/execve.2.html>)：解释器不存在时返回 ENOENT
- [fs/namei.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/namei.c>)：follow\_dotdot 对根目录的检查
- [fs/namespace.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/namespace.c>)：pivot\_root 的实现与挂载点检查
- [fs/binfmt\_elf.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/binfmt_elf.c>)：打开 ELF 解释器的过程
- [Alpine Linux downloads](<https://alpinelinux.org/downloads/>)：最小根目录 minirootfs 的来源

上一篇：[Mount Namespace：挂载表复制了一份，为什么还会漏到外面](mount-propagation.md) · 下一篇：[OverlayFS：很多容器怎样共用同一份文件](overlay-copy.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
