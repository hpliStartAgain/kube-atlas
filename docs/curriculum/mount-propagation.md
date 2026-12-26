# Mount Namespace：挂载表复制了一份，为什么还会漏到外面

<a id="新挂载会在哪些空间出现"></a>
<a id="步骤-1先定位-mountinfo-分隔符"></a>
<a id="步骤-2比较私有子空间挂载"></a>
<a id="步骤-3在自有临时目录做-bind-对照"></a>
<a id="步骤-4按方向解释-sharedslaveprivate"></a>
<a id="步骤-5卸载后再核对目录"></a>
<a id="复制挂载表并不取消-peer-关系"></a>
<a id="隔离实验的停止点是挂载归属不明"></a>

第二部分 容器的本质

给进程一份自己的挂载表，它在里面挂载的东西却出现在了宿主机上。这不是缺陷，内核特意留了这条通道，还给它设计了四种开法。弄懂它，才看得懂容器启动时最先做的那个动作。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/mount-propagation) · 约 22 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

前面两课，我们用 `unshare` 时总要带上一个尾巴，有时是 `--mount-proc`，有时是 `--propagation private`，为什么非带不可，一直没有细说。现在来还这笔账。

先回想一下挂载是什么。在文件与挂载那一课里，我们看到整棵目录树是拼出来的：根目录是一个文件系统，`/proc` 是另一个，`/tmp` 可能又是一个。哪个文件系统接在哪个目录上，内核记在一张表里，叫挂载表。

Mount Namespace 隔离的就是这张表。讲 Namespace 那一课的清单里，它资格最老。有了它，容器就能挂上自己的 `/proc`，换掉自己的目录，而宿主机上什么都不会变。

至少，我们希望是这样。

## 里面挂的，外面看见了

我们老老实实试一次，把那个尾巴换成 `--propagation unchanged`，意思是保持内核原本的行为，不要替我改任何设置：

```console
$ unshare --mount --propagation unchanged bash
$ readlink /proc/3422933/ns/mnt /proc/3422945/ns/mnt
mnt:[4026536626]
mnt:[4026537113]
```

3422933 是外面的 bash，3422945 是新的 bash。第二条命令在另一个终端里执行，比较两张入场券，编号不同，说明新的 bash 确实有了自己的挂载空间。

内核给每个进程准备了一个文件，`/proc/PID/mountinfo`，把它看到的挂载表逐行列出来，一行一个挂载。数一数两边各有多少行：

```console
$ wc -l < /proc/3422933/mountinfo
343
$ wc -l < /proc/3422945/mountinfo
343
```

都是 343 行。新空间里的表是从旧表整个复制过来的，这和主机名那一次一样，先抄一份，再各走各的。

现在在里面挂一个 tmpfs 到 `/mnt`，它是一种放在内存里的文件系统，用来做实验很方便。再往里面放一个文件：

```console
# mount -t tmpfs none /mnt
# touch /mnt/from-inside
```

按道理，这只改了里面那张表。到外面看一眼：

```console
$ ls /mnt
from-inside
```

文件出现在了外面。反过来也一样，在外面放一个，里面立刻也有了：

```console
$ touch /mnt/from-outside
# ls /mnt
from-inside
from-outside
```

这就奇怪了。表明明是两张，编号都不一样，为什么里面多出来一行，外面也跟着多出来一行？

设想这发生在一个真正的容器里。它启动时要挂 `/proc`、挂 `/dev`、换根目录，每一步都会改到宿主机上。上上课里我们说过，在里面重新挂 `/proc`，会把宿主机的 `/proc` 盖住，指的就是这种情况。

## 表是两张，挂载点之间却牵着线

线索在 `mountinfo` 里。把两边 `/mnt` 的那一行都找出来：

```console
$ grep ' /mnt ' /proc/3422933/mountinfo
16683 7521 0:1970 / /mnt rw,relatime shared:4177 - tmpfs none rw,inode64
$ grep ' /mnt ' /proc/3422945/mountinfo
16677 16239 0:1970 / /mnt rw,relatime shared:4177 - tmpfs none rw,inode64
```

每一行的字段不少，我们只看三处。

第一个数是这个挂载自己的编号，外面是 16683，里面是 16677。编号不同，说明内核里确实有两个独立的挂载记录。第二个数是它的上级挂载的编号，待会儿会用到。

第三个数 `0:1970` 是文件系统所在设备的编号，两边相同。也就是说，两条记录接的是同一个 tmpfs，所以文件互相看得见。

关键是中间的 `shared:4177`，两边一字不差。它的意思是，这两个挂载属于同一个组，组号 4177。

再往上找一层，看看它们各自的上级，也就是根目录 `/` 的那一行：

```console
$ grep ' / / ' /proc/3422933/mountinfo
7521 7519 8:2 / / rw,relatime shared:1618 - ext4 /dev/sda2 rw
$ grep ' / / ' /proc/3422945/mountinfo
16239 16237 8:2 / / rw,relatime shared:1618 - ext4 /dev/sda2 rw
```

根目录也带着组号，而且同样是 1618。

现在可以把事情连起来了。内核里每个挂载都是一条记录，叫 `struct mount`，定义在 `fs/mount.h`。我只留下和这一课有关的几个字段：

```c
struct mount {
	struct mount *mnt_parent;
	struct dentry *mnt_mountpoint;
	/* …… */
	struct list_head mnt_share;	/* circular list of shared mounts */
	struct list_head mnt_slave_list;/* list of slave mounts */
	struct list_head mnt_slave;	/* slave list entry */
	struct mount *mnt_master;	/* slave is on master->mnt_slave_list */
	struct mnt_namespace *mnt_ns;	/* containing namespace */
	/* …… */
	int mnt_id;			/* mount identifier */
	int mnt_group_id;		/* peer group identifier */
```

前两个字段说的是「我接在谁的哪个目录上」，一条条记录靠它们连成一棵树。

`mnt_share` 是一个环形的链表，把互相「牵着线」的挂载串在一起。`mnt_group_id` 就是我们看到的那个组号。英文里管它叫 peer group，可以译成对等组。

复制挂载表的时候，内核调用 `copy_tree()` 把整棵树抄一遍，每一条记录由 `clone_mnt()` 负责抄。组号怎么处理，就写在 `clone_mnt()` 里：

```c
if (flag & (CL_SLAVE | CL_PRIVATE | CL_SHARED_TO_SLAVE))
	mnt->mnt_group_id = 0; /* not a peer of original */
else
	mnt->mnt_group_id = old->mnt_group_id;
```

如果复制时特别声明了要做成从属的或者私有的，新记录的组号清零，旁边的注释写着「不是原来那个的同伴」。否则，组号照抄，新记录就和原来那一条成了同一组。`unshare --propagation unchanged` 没有做任何声明，走的正是后面这条路。

所以，`unshare --mount` 之后的真实情况是：里面多了一棵新的树，但树上每一个节点，都和外面对应的节点用一根线牵着。

这根线的作用在挂载时才显现出来。你在里面往 `/mnt` 挂东西，`/mnt` 是根目录下面的一个目录，根目录在 1618 组里。内核挂好以后，会执行 `fs/pnode.c` 里的 `propagate_mnt()`，它的主干是这么一个循环：

```c
/* all peers of dest_mnt, except dest_mnt itself */
for (n = next_peer(dest_mnt); n != dest_mnt; n = next_peer(n)) {
	ret = propagate_one(n);
	if (ret)
		goto out;
}
```

沿着环走一圈，对组里的每一个成员，照样也挂上一份。外面的根目录就在这个环上，于是外面也多了一个 `/mnt`。新产生的这两个挂载又自动成为一组，编号 4177，正是我们看到的数字。

这段循环只处理了同组的成员。它后面还有一段差不多的代码，去找那些「只听不说」的下级，这种下级是什么，马上就会讲到。

这个过程有个名字，叫挂载传播。<strong>挂载表隔开了，传播的线没有断，两边就仍然会互相影响。</strong>

## 这条线是特意留的

你可能会想，这不是一个漏洞吗？为什么不在复制的时候就把线剪断？

这得回到它被设计出来的那个年代。Mount Namespace 刚出现时，复制出来的表之间确实没有任何联系，很快就有人发现不方便。

假如机器上有几个用户，各自住在自己的挂载空间里。管理员插上一张光盘，或者一个 U 盘，挂到 `/media`。因为每个人的表都是独立的，谁也看不到它。管理员得钻进每一个空间，把同样的事情重复做一遍。

所以内核在 2.6.15 版加上了传播这个功能，让「大家都该看到的挂载」能自动传给所有人。

有意思的是，内核自己的默认值仍然是不传播，是 systemd 把它改掉的。systemd 是大多数发行版的 1 号进程，它在开机时会把整棵目录树都设成会传播的。理由也类似，这样后来新建的空间，默认能看到宿主机之后挂上的东西。

可以查一下：

```console
$ findmnt -no PROPAGATION /
shared
```

`shared` 就是「会互相传播」。所以在用 systemd 的机器上，直接复制挂载表，线就是牵着的。

## 四种牵法

线要不要牵、朝哪个方向牵，可以由我们决定。内核给了四种选择：

- shared，双向。组里任何一个成员上发生的挂载和卸载，都传给其他成员。
- private，不牵线。自己的事自己知道。
- slave，单向。上面的变化会传下来，自己的变化不往上传。
- unbindable，不牵线，并且不允许别人用 bind mount 复制它。

先看 private。`unshare --mount` 这个命令其实很体贴，你不写 `--propagation`，它就默认在复制之后把整棵树改成 private：

```console
$ unshare --mount bash
# mount -t tmpfs none /mnt
# touch /mnt/from-inside
# ls /mnt
from-inside
$ ls /mnt
$ grep ' /mnt ' /proc/3422979/mountinfo
16677 16239 0:1970 / /mnt rw,relatime - tmpfs none rw,inode64
```

里面有文件，外面的 `/mnt` 是空的。3422979 是这个新 bash 在宿主机上的编号，它的那一行里，原来写着 `shared` 的位置什么都没有了，这就是 private 的样子。

再看 slave。它的名字来自「主从」这一对词，我们叫它从属挂载。先在里面挂一个，再到外面挂另一个：

```console
$ unshare --mount --propagation slave bash
# mount -t tmpfs none /mnt
$ findmnt /mnt || echo "not mounted"
not mounted
$ mount -t tmpfs none /media
$ grep ' /media ' /proc/3422933/mountinfo
16683 7521 0:2042 / /media rw,relatime shared:4177 - tmpfs none rw,inode64
$ grep ' /media ' /proc/3423012/mountinfo
16684 16239 0:2042 / /media rw,relatime master:4177 - tmpfs none rw,inode64
```

里面挂的 `/mnt`，外面没有。外面挂的 `/media`，里面却有了。这一次里面的 bash 是 3423012，外面的仍是 3422933。

再看两边的标记，外面写着 `shared:4177`，里面写着 `master:4177`，意思是「我的上级是 4177 组，我只听它的」。对应到结构体，就是 `mnt_master` 指向那边，而自己没有加入那边的环，所以自己的事传不过去。

一个挂载还可以同时有两种身份，`mountinfo` 里会写成 `shared:N master:M`：对上级 M 只听不说，对自己这个新组 N 里的同伴则有来有往。容器里面再套一层容器时常常会见到它。从宿主机来的变化可以一层层传下去，而里面发生的事最多只传到自己这一组为止。

先猜一下：接下来，在外面执行 umount /media，把刚才的挂载撤掉。里面的 /media 会怎样？

1. 也跟着没了
2. 仍然挂着，因为里面有自己的挂载表
3. 仍然挂着，但里面的文件读不出来了

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

传播的是挂载和卸载两种动作。上级卸载了，下级收到同样的通知，也跟着卸载。这一点在实际中很要紧：宿主机上拔掉一块盘，如果容器那边收不到通知，那块盘就会一直被占用着。

</details>

```console
$ umount /media
# findmnt /media || echo "gone here too"
gone here too
```

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/mount-propagation)

为了把方向看全，写一个脚本。它按指定的方式新建一个挂载空间，里外各挂一个 tmpfs，再看对面有没有。`mountpoint -q` 判断一个目录是不是挂载点，中间那个 `ready` 文件只是用来让里外两边互相等一等：

```console
$ cat try.sh
# 用法：try.sh 传播方式。里外各挂一个 tmpfs，再看对面有没有
mkdir -p t/inside t/outside
unshare --mount --propagation $1 bash -c '
  mount -t tmpfs none t/inside; touch ready; sleep 1
  mountpoint -q t/outside && echo "  outside -> inside : yes" || echo "  outside -> inside : no"' &
while [ ! -e ready ]; do sleep 0.1; done; rm ready
mount -t tmpfs none t/outside
mountpoint -q t/inside && r=yes || r=no
wait; echo "  inside -> outside : $r"
umount t/outside; mountpoint -q t/inside && umount t/inside
```

把三种方式依次跑一遍：

```console
$ for m in unchanged slave private; do echo "$m"; bash try.sh $m; done
unchanged
  outside -> inside : yes
  inside -> outside : yes
slave
  outside -> inside : yes
  inside -> outside : no
private
  outside -> inside : no
  inside -> outside : no
```

`unchanged` 沿用系统默认，也就是 shared。三种组合，正好是双向通、单向通、都不通。

第四种 unbindable 用得少，它解决的是一个很具体的麻烦。`mount --rbind` 能把一个目录连同它下面的所有挂载，整个复制到另一个位置。如果把一棵树复制到它自己的下面，就像两面镜子对着照，复制品里又包含原来的内容。连做三次，数一数挂载的个数：

```console
# mkdir -p m; mount -t tmpfs none m; mkdir m/1 m/2 m/3
# for i in 1 2 3; do mount --rbind m m/$i; findmnt -R m -n | wc -l; done
2
4
8
```

每做一次翻一倍。第一次多了 `m/1`；第二次复制 `m` 时，连里面的 `m/1` 一起带上，就多出两个；第三次再把这四个全部复制一遍。给几十个用户各复制一份根目录，挂载数很快就会失控。把源头标成 unbindable，内核就拒绝复制它，翻倍也就停住了。

## 容器运行时的第一个动作

现在可以看懂真正的容器运行时在做什么了。几课以前我们用 runc 起过一个容器，我用 strace 把它启动时对目录树做的操作记录了下来，每行开头是进程编号，下面是最开始的几行：

```console
3423383 unshare(CLONE_NEWNS|CLONE_NEWCGROUP|CLONE_NEWUTS|CLONE_NEWIPC|CLONE_NEWPID|CLONE_NEWNET) = 0
...
3423384 mount("", "/", 0xc000225f44, MS_REC|MS_SLAVE, NULL) = 0
...
3423384 mount("proc", "/proc/thread-self/fd/15", "proc", 0, NULL) = 0
3423384 mount("tmpfs", "/proc/thread-self/fd/17", "tmpfs", MS_NOSUID|MS_STRICTATIME, "mode=0755,mode=755,size=65536k") = 0
```

第一步，要一套新的空间，其中 `CLONE_NEWNS` 就是挂载空间。

第二步，还没有挂任何东西，先对 `/` 执行一次 `mount`，带的是 `MS_REC|MS_SLAVE`。`MS_REC` 表示连同下面所有的挂载一起，`MS_SLAVE` 就是改成从属。这一次 `mount` 没有挂上新的文件系统，它只是在改那些线的方向。

第三步开始，才去挂 `/proc`、`/dev` 等等。它们在输出里写成了 `/proc/thread-self/fd/15` 和 `17`，因为 runc 先把新根目录下的这两个目录打开，再照着打开的描述符去挂，免得中途有人把路径换成一个指向别处的符号链接。

进程编号从 3423383 变成了 3423384，原因也不难猜。第一步要了新的 PID 空间，而这只对以后生的孩子生效，所以 runc 又生了一个，后面的事由它来做。

顺序不能颠倒。如果先挂 `/proc`，再去改传播方式，那一下就已经传到宿主机上了。

讲 PID 空间那一课里，`unshare --mount-proc` 的 strace 输出也是这个次序，先 `mount("none", "/", NULL, MS_REC|MS_PRIVATE, NULL)`，再挂 `/proc`。两个工具一个选 slave，一个选 private，共同点是都堵住了从里往外的方向。

<strong>所以，凡是要在新的挂载空间里动手，第一件事永远是先把向外的线剪断。</strong>

那 runc 为什么选 slave，不干脆选 private？为的是留下从外往里的那一半。宿主机上卸载了一块盘，容器里那份复制来的挂载也能跟着撤掉，不会莫名其妙地占着它。

这个「莫名其妙地占着」是真实发生过的麻烦。设想宿主机上挂着一块盘，这时启动了一个容器，挂载表整张抄过去，容器里也就有了这块盘的一条记录，虽然它根本不用这块盘。后来管理员在宿主机上卸载了它，想把它移除，系统却说设备正忙。宿主机上怎么查都没有人在用，真正占着它的，是某个容器挂载空间里那条被遗忘的记录。线留成 slave，卸载的动作会一起传下去，这种事就少了很多。

## Kubernetes 里的三个选项

有了这些准备，再看 Kubernetes 的一个设置，就不需要死记了。

在 Kubernetes 里，可以把宿主机的一个目录交给容器使用，叫作卷。这时有一个字段 `mountPropagation`，它有三个取值，和刚才的几种方式一一对应：

| mountPropagation | 对应内核的方式 | 宿主机后来挂的，容器看得到吗 | 容器里挂的，宿主机看得到吗 |
| --- | --- | --- | --- |
| `None`，默认值 | private | 看不到 | 看不到 |
| `HostToContainer` | slave | 看得到 | 看不到 |
| `Bidirectional` | shared | 看得到 | 看得到 |

默认是 `None`，对普通业务来说这是最省心的。

`HostToContainer` 适合这样的容器：它要读宿主机上的某个目录，而那个目录下面以后可能会挂上新的磁盘。比如一个采集磁盘用量的程序，如果用默认值，它启动以后宿主机新挂的盘，它一概看不见，报上去的数字就是错的。

`Bidirectional` 听上去最危险，偏偏有一类程序非它不可，就是存储插件。

在 Kubernetes 里，把网络存储接到机器上的工作，也是由容器来做的，这类插件遵循一个叫 CSI 的标准。它在自己的容器里执行 `mount`，把一块远程磁盘挂到某个目录下，而真正要用这块盘的，是另一个业务容器。

如果插件的挂载传不出去，宿主机就看不到它，后面启动的业务容器当然更看不到，拿到的只是一个空目录。所以存储插件必须把那根向外的线留着。

这种权力不能随便给，在里面误挂一次，就会改到宿主机上。所以 Kubernetes 要求，只有被授予了完整特权的容器才能使用 `Bidirectional`。

传出去还有一个好处。挂载留在插件自己的空间里，插件一退出，空间就跟着销毁，这块盘也就卸掉了。传到宿主机上以后，宿主机的表里另有一条记录，插件升级、重启，都不影响后面的业务容器去找它。

以后遇到「盘明明挂上了，业务容器里却是空的」这类问题，你可以按这个顺序去查：挂载发生在哪个空间里？它和要用它的那个空间之间，线是怎么牵的？到 `mountinfo` 里看一眼有没有 `shared` 或 `master`，多半就有答案了。

## 它不管的事

说一下容易误解的三点。

第一，传播的只是「在哪里挂了什么」这个动作，和文件内容没有关系。两边的表即使完全没有联系，只要挂的是同一个文件系统，在里面写的文件，外面照样看得到。`notes.txt` 在前面几课里一直被里外共同读写，就是因为根目录那条记录虽然复制成了两份，指向的磁盘还是同一块。

第二，改传播方式只影响以后发生的事。已经传过来的挂载不会自动消失，要自己卸掉。所以容器运行时才把它放在最前面。

第三，传播方式记在每一个挂载上，它不是整张表的一个总开关。你把 `/` 改成了 private，下面的 `/data` 如果是另一个挂载，它还是原来的样子。所以 runc 在 `MS_SLAVE` 之外还要带上 `MS_REC`，把每一个都改到。用命令行来改的时候也一样，`mount --make-private` 只改一个，`mount --make-rprivate` 才改整棵树，差的那个字母 r 是 recursive，递归的意思。自己写脚本时少了这个字母，结果往往是大部分目录都正常，偏偏某一个目录还在往外漏，查起来很费工夫。

## 总结

开头那个「泄漏」，原因在挂载传播。Mount Namespace 给了进程一份自己的挂载表，但表里的每条记录还可能和原来的记录同属一个对等组，挂载和卸载的动作会沿着组传播出去。

这条线有四种牵法，双向的 shared，单向的 slave，断开的 private，以及不许复制的 unbindable。用 systemd 的发行版默认是 shared，所以容器运行时要做的第一件事，就是把向外的方向断掉，然后才敢动手挂载。存储插件则正好相反，它需要把线留着。

现在，notes 有了一张真正属于自己的挂载表，想怎么改都不会惊动别人。可是，它暂时还没有改什么，打开 `/`，看到的仍然是宿主机的根目录，`/etc`、`/root`、`/home` 一样不少。

有了自己的表，下一步自然是换一个根。怎样让 notes 看到的 `/` 变成另一个目录，而且让它没有办法退回来？

## 换个地方想一想

一个采集磁盘用量的容器，把宿主机的 /data 目录交给它读，mountPropagation 用的是默认值。容器启动后，管理员在宿主机的 /data/disk2 上挂了一块新盘。容器里看 /data/disk2 会看到什么？

1. 新盘里的内容，因为两边读的是同一个目录
2. 一个空目录，或者挂盘之前就在那里的旧内容
3. 什么都读不到，会报错

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

默认值 None 对应 private，宿主机后来的挂载不会传进来，容器看到的仍是被新盘盖住之前的那个目录。目录本身确实是同一个，但新盘是另一个文件系统，它接上来的那条记录只在宿主机的挂载表里。改成 HostToContainer 就能看到，单向就够，不需要 Bidirectional。

</details>

## 关联实测

- [进程成了 PID 1，/proc 变了吗](observation-linux-pid-proc.md)：本次只比较 PID 编号与 procfs 视图。PID 1 的信号处理、孤儿回收和退出后的 ENOMEM 都未测试。公开文件不保留 Namespace inode 或真实宿主 PID，只保留相等关系。
- [改了 merged，lower 里还剩什么](observation-linux-overlay-copy.md)：本内核把 whiteout 表示为 0:0 字符设备，本次没有核验其他表示。元数据 copy-up、大文件性能与镜像导出也未测试。

## 来源

2026-12-25 实测。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64。所有挂载都做在一个单独的、与真实宿主机私有隔开的挂载空间里，文中「宿主机」指这个外层空间。源码引自 Linux v5.14。

- [mount\_namespaces(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/mount_namespaces.7.html>)：四种传播类型、对等组、systemd 的默认设置，以及引入传播的版本与动机
- [Shared Subtrees（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/Documentation/filesystems/sharedsubtree.rst>)：传播语义与 unbindable 的由来
- [fs/mount.h（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/mount.h>)：struct mount 的字段
- [fs/pnode.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/pnode.c>)：propagate\_mnt 沿对等组逐个传播
- [unshare(1) — Linux manual page](<https://man7.org/linux/man-pages/man1/unshare.1.html>)：--propagation 的默认值是 private
- [Volumes：Mount propagation](<https://kubernetes.io/docs/concepts/storage/volumes/#mount-propagation>)：三个取值与特权要求

## 相关的值班

- [wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)

上一篇：[1 号进程与信号：为什么停一个容器总要等十秒](signals.md) · 下一篇：[换一个根目录：从 chroot 到 pivot\_root](root-switch.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
