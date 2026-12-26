# User Namespace：里面是 root，外面谁也不是

第二部分 容器的本质

一个没有任何特权的普通用户，敲一条命令就成了 0 号，41 份能力一份不缺；可他回头去碰宿主机的文件，仍然处处被拒。这一课讲清楚，用户编号也可以有里外两套，能力也分是谁家的能力。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/user-ns) · 约 20 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课留下的难题是这样的：容器里的 root 和宿主机的 root 是同一个 0。能力削得再少，一旦它从容器里逃出来，内核看见的仍然是「0 号来了」。可是很多程序又非要以 0 号启动不可。

想两头都满足，只有一个办法：让 0 这个数字在里面和外面，指的不是同一个人。

这话听着耳熟。讲 PID 空间的时候，同一个进程在里面是 1 号，在外面是几百万号。编号本来就是查表查出来的，那么用户编号，能不能也这样？

## 普通用户也能当 root

内核有八类 Namespace，前面已经见过好几类，今天这一类叫 User Namespace，管的是用户编号和能力。

我们先切换成一个编号 2001 的普通用户，看看他有多大本事，然后让他自己建一个 User Namespace。这一课里，`#` 开头的都是他在操作，不管有没有进新空间，`$` 开头的仍是宿主机的 root：

```console
$ setpriv --reuid 2001 --regid 2001 --clear-groups bash
# id
uid=2001 gid=2001 groups=2001
# grep CapEff /proc/self/status
CapEff:	0000000000000000
# unshare --uts true
unshare: unshare failed: Operation not permitted
# exec unshare --user --map-root-user bash
# id
uid=0(root) gid=0(root) groups=0(root)
# grep CapEff /proc/self/status
CapEff:	000001ffffffffff
```

开头那段是在验明正身。编号 2001，能力是全 0，想新建一个 UTS Namespace，被拒绝了，因为那需要 `CAP_SYS_ADMIN`，他没有。

接着这条命令却成功了。`--user` 是新建 User Namespace，`--map-root-user` 是把自己映射成里面的 root。`exec` 让新的 shell 直接替换掉原来的，免得多一层父子关系。

再看 `id`，`uid=0(root)`。`CapEff` 更夸张，`1ffffffffff`，41 份能力全满，和宿主机上真正的 root 一模一样。

一个什么特权都没有的人，凭一条命令，得到了全部特权。这难道不是漏洞？

先别急，看看宿主机上怎么说，3416031 就是这个 bash 在宿主机上的编号：

```console
# cat /proc/self/uid_map
         0       2001          1
$ ps -o pid,uid,args -p 3416031
    PID   UID COMMAND
3416031  2001 bash
$ cat /proc/3416031/uid_map
         0       2001          1
```

宿主机的 `ps` 说，这个 bash 是 2001 号用户的进程，和刚才没有任何变化。

## 一张换算表

答案在 `uid_map` 这个文件里。它是这个空间的换算表，每行三个数：里面从几号开始，对应外面的几号，一共连续多少个。

`0 2001 1` 的意思是，里面的 0 号就是外面的 2001 号，一共只有这一个。

内核内部并不使用里面的编号。登记表的身份材料上，存的始终是一个全局统一的编号，也就是宿主机上的那个，2001。这个 bash 从头到尾都是 2001，内核心里清清楚楚。

需要换算的只有进出门的时候。进程问「我是几号」，内核按照它所在空间的表，把 2001 翻译成 0 再告诉它。进程说「请切换到 0 号」，内核先按表把 0 翻译成 2001，再去办事。负责翻译的函数在 `kernel/user_namespace.c` 里：

```c
kuid_t make_kuid(struct user_namespace *ns, uid_t uid)
{
	/* Map the uid to a global kernel uid */
	return KUIDT_INIT(map_id_down(&ns->uid_map, uid));
}
```

内核甚至专门为全局编号定义了一个新的类型，叫 `kuid_t`，和普通的 `uid_t` 区分开。这样，哪位开发者要是忘了翻译，拿里面的编号直接去比较，编译都通不过。

如果外面的某个编号在表里查不到呢？那就显示成一个约定好的号码，65534，通常叫 nobody，意思是「这里不认识这个人」。

## 走到门外，谁也不是

有了这张表，就能预料这个「root」走到外面会碰上什么了。让他在里面建一个文件，再去碰碰宿主机的东西：

```console
# touch /srv/u/hello; ls -l /srv/u/hello
-rw-r--r-- 1 root root 0 Dec 25 17:55 /srv/u/hello
$ ls -ln u/hello
-rw-r--r-- 1 2001 2001 0 Dec 25 17:55 u/hello
# ls -l /etc/shadow
---------- 1 nobody nobody 722 Dec  7 14:42 /etc/shadow
# cat /etc/shadow
cat: /etc/shadow: Permission denied
# echo x >> /etc/passwd
bash: line 16: /etc/passwd: Permission denied
```

第一个文件，里面看主人是 root，宿主机上看主人是 2001。文件系统里存的是全局编号 2001，里面看到的 root 是翻译出来的。

`/etc/shadow` 存着所有用户的密码摘要，主人是宿主机的 0 号。这个 0 号在换算表里没有对应，所以里面看到的是 nobody。他去读，去写 `/etc/passwd`，都被拒绝了。

内核在这里的判断很朴素：文件的主人是 0，来的人是 2001，不是同一个人，那就按「其他人」的权限办。他在里面自称什么，根本不在考虑之列。

这就补上了上一课的那个缺口。假如容器里的 root 映射成宿主机上一个没人用的编号，那么他就算逃了出来，也只是一个什么文件都碰不了的陌生人。

顺带看一个常见的报错：

```console
# chown 1 /srv/u/hello
chown: changing ownership of '/srv/u/hello': Invalid argument
```

他想把自己的文件送给 1 号用户，得到的是 Invalid argument，参数不合法。和权限不够不一样，这次是翻译失败：表里只有 0 号这一行，里面的 1 号不知道对应外面的谁。以后见到 chown 报这个错，先去看 `uid_map`。

## 能力，要看是哪一家的能力

文件的事清楚了。那 41 份能力呢？`CapEff` 确实是满的，他能做什么？

把上一课的三件事再试一遍：

```console
# date -s "$(date "+%F %T")"
date: cannot set date: Operation not permitted
Fri Dec 25 17:55:34 CST 2026
# hostname notes-a
hostname: you must be root to change the host name
# mount -t tmpfs none /mnt
mount: /mnt: permission denied.
```

一件都没成。手里明明有 `CAP_SYS_TIME`，也有 `CAP_SYS_ADMIN`，怎么没用？

因为能力从来不是凭空有效的，它总是相对某个 User Namespace 来说的。他在自己新建的那个空间里拥有全部能力，可是系统时间、主机名、挂载表这些东西，不归他的空间管。

归谁管，是可以查出来的。每一个其他类型的 Namespace，都有一个归属，它属于创建它的时候，创建者所在的那个 User Namespace。这个小脚本用一个叫 `ioctl` 的系统调用去问内核，某个进程用的 UTS、挂载、网络 Namespace 各归谁。3416015 是宿主机上的 shell，拿来作对照：

```console
$ cat owner.py
import fcntl, os, sys
NS_GET_USERNS = 0xb701                       # 问一个 Namespace：你归哪个 User Namespace 管
for kind in ("uts", "mnt", "net"):
    fd = os.open(f"/proc/{sys.argv[1]}/ns/{kind}", os.O_RDONLY)
    owner = fcntl.ioctl(fd, NS_GET_USERNS)
    print(f"{os.readlink(f'/proc/self/fd/{fd}'):18} owned by {os.readlink(f'/proc/self/fd/{owner}')}")
$ readlink /proc/3416015/ns/user /proc/3416031/ns/user
user:[4026531837]
user:[4026537124]
$ python3 owner.py 3416031
uts:[4026536629]   owned by user:[4026531837]
mnt:[4026536628]   owned by user:[4026531837]
net:[4026536750]   owned by user:[4026531837]
```

`4026531837` 是宿主机一开始就有的那个 User Namespace，后面叫它初始空间；`4026537124` 是我们这位用户刚刚新建的。三样东西全都归初始空间，和他没有关系，所以他的能力使不上。

那么再新建一套自己的呢？

```console
# exec unshare --uts --mount bash
# hostname notes-a; hostname
notes-a
# mount -t tmpfs none /mnt; findmnt -no FSTYPE,TARGET /mnt
tmpfs  /mnt
$ python3 owner.py 3416031
uts:[4026537126]   owned by user:[4026537124]
mnt:[4026537125]   owned by user:[4026537124]
net:[4026536750]   owned by user:[4026531837]
$ hostname
node-1
```

这次成功了。最开始他被拒绝过的事，现在做得了，因为他在自己的空间里有 `CAP_SYS_ADMIN`。新建出来的 UTS 和挂载 Namespace 归属于 `4026537124`，也就是他自己。于是改主机名、挂载 tmpfs，全都可以。而宿主机的主机名，仍然是 node-1。网络那一项没有新建，还是归初始空间。

上一课我们看过能力检查的第一行，还欠着 `ns` 没有解释。现在可以把整个循环看完了，还是 `security/commoncap.c`：

```c
for (;;) {
	/* Do we have the necessary capabilities? */
	if (ns == cred->user_ns)
		return cap_raised(cred->cap_effective, cap) ? 0 : -EPERM;

	/*
	 * If we're already at a lower level than we're looking for,
	 * we're done searching.
	 */
	if (ns->level <= cred->user_ns->level)
		return -EPERM;

	/* 
	 * The owner of the user namespace in the parent of the
	 * user namespace has all caps.
	 */
	if ((ns->parent == cred->user_ns) && uid_eq(ns->owner, cred->euid))
		return 0;

	/*
	 * If you have a capability in a parent user ns, then you have
	 * it over all children user namespaces as well.
	 */
	ns = ns->parent;
}
```

`ns` 是「这件东西归哪个空间管」，`cred->user_ns` 是「你属于哪个空间」。两者相同，才去看你的 `CapEff`。不同，就从东西所在的空间一层层往上找父亲，看能不能碰到你。

往上能碰到，说明你在它的上层，你的能力对它有效，宿主机的 root 能管所有容器，就是这个道理。如果东西的层级比你还高或者和你平级，那就直接拒绝，你有再多的能力也没用。

<strong>能力像一把钥匙，User Namespace 决定它能开哪几扇门。里面的 root 拿着全套钥匙，开的都是自己家的门。</strong>

系统时间没有哪个空间可以领走，它永远归初始空间，所以里面的 root 无论如何也改不了。

## 给容器一整段编号

只映射一个编号，对真正的容器来说不够用。镜像里通常不止 root 一个用户，数据库可能用 999 号，notes 可能用 1000 号。它们都需要在外面有对应。

所以通常的做法是给一整段。下面由宿主机的 root 来写这张表，把里面的 0 到 65535 号，对应到外面的 100000 到 165535 号。先让一个 `sleep` 建好空间占着，它的编号是 3416135，写好表以后再用 `nsenter` 进去。`gid_map` 是同样的一张表，管的是用户组的编号：

```console
$ unshare --user sleep 1000 &
$ echo '0 100000 65536' > /proc/3416135/uid_map; echo '0 100000 65536' > /proc/3416135/gid_map
$ nsenter --user --target 3416135 bash
# id
uid=0(root) gid=0(root) groups=0(root)
# cat /proc/self/uid_map
         0     100000      65536
# touch /srv/u/by-root; setpriv --reuid 1000 --regid 1000 --clear-groups touch /srv/u/by-1000; ls -ln /srv/u
total 0
-rw-r--r-- 1 1000 1000 0 Dec 25 17:55 by-1000
-rw-r--r-- 1    0    0 0 Dec 25 17:55 by-root
$ ls -ln u
total 0
-rw-r--r-- 1 101000 101000 0 Dec 25 17:55 by-1000
-rw-r--r-- 1 100000 100000 0 Dec 25 17:55 by-root
```

里面的 0 号建的文件，外面看主人是 100000；里面的 1000 号建的，外面是 101000。一一对应，互不混淆。进去的那个 bash 在宿主机上是 3416139，`ps` 也说它属于 100000 号用户：

```console
$ ps -o uid,args -p 3416139
  UID COMMAND
100000 bash
```

如果每个容器都分到一段不重叠的编号，那么两个容器之间也成了陌生人，谁逃出来都碰不到对方的文件。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/user-ns)

写这张表是有规矩的。普通用户只能把自己那一个编号写进去，正如第一个实验那样，毕竟不能让他随便把别人映射成自己。要写一整段，必须在上层空间里有相应的能力。普通用户想要一段编号，得由管理员事先在 `/etc/subuid` 里写明「2001 号用户可以使用从几号开始的多少个」，再由一个有特权的小工具 `newuidmap` 核对以后代写。

可是编号一换，又冒出一个新麻烦。容器的根目录是从镜像里解开的，里面的文件主人都是宿主机的 0 号，在里面看就是 nobody：

```console
$ ls -ldn rootfs/etc
drwxr-xr-x 17 0 0 740 Oct  8  2025 rootfs/etc
# ls -ld /srv/rootfs/etc
drwxr-xr-x 17 nobody nobody 740 Oct  8  2025 /srv/rootfs/etc
# touch /srv/rootfs/etc/x
touch: cannot touch '/srv/rootfs/etc/x': Permission denied
$ chown -R 100000:100000 rootfs
# ls -ld /srv/rootfs/etc
drwxr-xr-x 17 root root 740 Oct  8  2025 /srv/rootfs/etc
# touch /srv/rootfs/etc/x && echo ok
ok
```

根目录里的东西，容器里的 root 反而一样都改不了。最直接的办法是把整个根目录的主人改一遍，我就是这么做的，改完一切正常。

代价也很明显。一个镜像有几万个文件，每起一个容器都要改一遍，而且改过主人的文件和原来的不再相同，讲 OverlayFS 时说的「很多容器共用一份文件」，也就泡汤了。

5.12 版内核为此加入了 idmapped mount，带映射的挂载。它让换算发生在挂载点上：磁盘上的文件主人还是 0，一个字节都不用动，通过这个挂载点看过去，0 就变成了 100000；换一个挂载点，又可以变成 200000。几十个容器依然共用同一份文件，各自看到的主人都是对的。User Namespace 直到有了它，才真正适合大规模用在容器上。

## 不用 root，也能跑容器

把这一课的本领凑起来，会得到一个很实用的结果。

以前创建容器，从新建 Namespace、挂载，到切换根目录，每一步都需要特权，所以运行容器的程序必须是 root。现在一个普通用户可以先建 User Namespace，在里面得到能力，再用这份能力去建其余的：

```console
$ setpriv --reuid 2001 --regid 2001 --clear-groups bash
# exec unshare --user --map-root-user --uts --mount --pid --fork --mount-proc bash
# hostname notes-a; chroot rootfs /bin/sh -c "hostname; id -u; mount -t proc proc /proc; ps -o pid,user,args"
notes-a
0
PID   USER     COMMAND
    1 root     bash
    3 root     ps -o pid,user,args
```

从头到尾，宿主机上没有出现过一次 root。里面却有自己的主机名，自己的进程编号，自己的根目录，Alpine 的 `ps` 也认为自己是 root 在运行。

这样的容器叫 rootless 容器，Podman 默认就支持，Docker 也有这种模式。即使容器被攻破，甚至连管理容器的程序也有漏洞，攻击者得到的也只是一个普通用户。

它当然也有限制。普通用户没有权利改动宿主机的网络，所以联网要靠一个在用户态转发数据的小程序，慢一些；1024 以下的端口默认监听不了；cgroup 也要由 systemd 事先授权一棵子树给他，才能设限。

## 这么好，为什么不是一直默认开着

先猜一下：User Namespace 让普通用户在自己的空间里得到了全套能力，这些能力管不到宿主机。那么允许普通用户随便创建它，对宿主机是不是毫无风险？

1. 是，能力出不了自己的空间
2. 不是，它让普通用户可以走进许多原本只有 root 才到得了的内核代码
3. 不是，普通用户可以借此直接读 /etc/shadow

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

权限的边界是对的，前提是内核代码没有漏洞。挂载文件系统、配置防火墙规则这些功能，过去只有 root 能用，写的时候没有怎么防备恶意的调用者。普通用户能走进去以后，里面潜伏的漏洞就成了他提权的台阶，这样的事已经发生过多次。

</details>

正因为如此，有些发行版会限制普通用户创建 User Namespace，比如较新的 Ubuntu 默认只允许名单上的程序这样做。你在这些系统上运行上面的命令，可能会看到 Operation not permitted，那是管理员的选择，和你的操作无关。

同一个机制，对容器却是净赚的。容器的 root 换成了外面的普通编号，少了一大块风险；上一课的 seccomp 还可以同时禁止容器里再去创建新的。

Kubernetes 接受它花了很多年，难点主要就在刚才说的文件主人上。它从 1.25 版开始试验，1.30 版进入 beta，1.33 版起默认可用，1.36 版正式稳定。用法是在 Pod 里写一行 `hostUsers: false`，节点会自动为这个 Pod 分一段不重叠的编号。

请注意它不会自动生效，要你主动写上。它对环境也有要求，内核建议 6.3 以上，因为 Kubernetes 常用的 tmpfs 到那时才支持带映射的挂载，容器运行时也要足够新。

## 总结

User Namespace 给用户编号加了一张换算表，里面的 0 号可以是外面任何一个普通编号，内核办事只认外面的那个。能力则跟着空间走，只对归自己空间管的东西有效。

上一课从 root 手里拿走能力，这一课让 root 只在自己家里是 root，两种办法可以叠在一起用。

到这里，做一个容器需要的零件，我们一件一件都见过了。

隔离看见的东西，有 Namespace；换一套文件，有挂载、pivot\_root 和 OverlayFS；限制用量，有 Cgroups；收走特权，有能力和 seccomp。每一样单独拿出来，不过是几个系统调用，或者往文件里写一个数。

可是零件散在桌上，还不是一台机器。先装哪个，后装哪个，装错了次序会怎样？下一课，我们不用 Docker，也不用 runc，自己动手，把它们拼成一个能跑的容器。

## 换个地方想一想

一个用了 User Namespace 的容器挂载了宿主机的一个目录，目录里的文件主人是宿主机的 0 号。容器里的 root 能看到这些文件，却写不进去，ls 显示主人是 nobody。原因是什么？

1. 容器的能力被削减了，要加上 CAP\_DAC\_OVERRIDE
2. 宿主机的 0 号不在这个空间的换算表里，对容器来说，文件属于一个不认识的人
3. 挂载时忘了加可写选项

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

里面的 root 对应的是外面的某个普通编号，而文件属于外面的 0 号，两者不是同一个人。CAP\_DAC\_OVERRIDE 只对主人在换算表里的文件有效，加上也没有用。要么把文件的主人改成映射后的编号，要么用带映射的挂载。

</details>

## 来源

2026-12-25 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，以编号 2001 的普通用户操作。源码引自 Linux v5.14。Kubernetes 的版本状态核对于同日的官方文档。

- [user\_namespaces(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/user_namespaces.7.html>)：uid\_map 的格式与写入规则、能力与归属关系
- [kernel/user\_namespace.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/kernel/user_namespace.c>)：make\_kuid 与映射检查
- [security/commoncap.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/security/commoncap.c>)：cap\_capable 沿 User Namespace 逐级查找
- [Idmappings](<https://docs.kernel.org/filesystems/idmappings.html>)：带映射的挂载怎样换算文件主人
- [User Namespaces（Kubernetes）](<https://kubernetes.io/docs/concepts/workloads/pods/user-namespaces/>)：hostUsers 的用法、内核与运行时要求
- [功能开关 UserNamespacesSupport](<https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/>)：各版本的状态
- [rootless 容器](<https://rootlesscontaine.rs/>)：普通用户运行容器的做法与限制

上一篇：[把 root 拆开：容器里的 root 为什么改不了时间](capabilities.md) · 下一篇：[亲手拼一个容器：一百行的 box](handmade-container.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
