# 把 root 拆开：容器里的 root 为什么改不了时间

<a id="uid-0能力集和-seccomp-各管什么"></a>
<a id="步骤-1同时读取身份与安全字段"></a>
<a id="步骤-2回看历史能力位图"></a>
<a id="步骤-3对照新实测的最小程序"></a>
<a id="步骤-4在短进程内设置-no_new_privs"></a>
<a id="步骤-5读懂最小权限配置中的独立承诺"></a>
<a id="能力的集合与-user-namespace-作用域"></a>
<a id="no_new_privs-和-seccomp-是互补机制"></a>

第二部分 容器的本质

容器里 id 显示的是 0，改时间、改主机名、挂载却统统被拒绝。同一个 root，怎么就不灵了？这一课看内核怎样把 root 的特权拆成四十多份，容器又只拿到了其中哪几份。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/capabilities) · 约 21 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课末尾留下一个让人不安的问题：容器里的 `#` 也是 root，和宿主机上的 root 是同一个人。它要改系统时间，凭什么改不了？

光靠前面学过的东西，确实拦不住。时间没有对应的 Namespace 把它完全隔开，Cgroups 也不管这件事。整台机器只有一个钟，容器里的 root 把它拨快一小时，所有人都跟着快一小时。

我们直接试一试。

## 同一个 root，处处碰壁

起一个容器，用 Docker 默认的那套权限配置，然后依次试着改时间、改主机名、挂载：

```console
$ runc run -b demo notes-a
# id
uid=0(root) gid=0(root)
# date -s "$(date "+%F %T")"
Fri Dec 25 17:57:16 UTC 2026
date: can't set date: Operation not permitted
# hostname notes-b
hostname: sethostname: Operation not permitted
# mount -t tmpfs none /mnt
mount: permission denied (are you root?)
```

身份明明白白是 `uid=0(root)`，三件事却全都被拒绝了。（`date` 先打印的那行时间，只是它想改成的样子，下一行才是结果。）`mount` 还反问了一句，你是 root 吗？

可它也不是什么特权都没有。换两件别的事试试：

```console
# touch /tmp/f; chown 1000 /tmp/f; ls -ln /tmp/f
-rw-r--r--    1 1000     0                0 Dec 25 17:57 /tmp/f
# ping -c 1 127.0.0.1
PING 127.0.0.1 (127.0.0.1): 56 data bytes
64 bytes from 127.0.0.1: seq=0 ttl=64 time=0.038 ms

--- 127.0.0.1 ping statistics ---
1 packets transmitted, 1 packets received, 0% packet loss
round-trip min/avg/max = 0.038/0.038/0.038 ms
```

把文件的主人改成别人，成功了，普通用户是做不到的。`ping` 也成功了，它要直接收发底层的网络数据包，同样需要特权。

所以这个 root 只是缺了一部分本事。缺了哪些，是谁拿走的，凭什么能拿走一部分、留下另一部分？

## root 的特权是可以拆的

在很早的 Unix 里，规矩非常简单。内核遇到需要特权的操作，就看一眼你的用户编号，是 0 就放行，不是 0 就拒绝。

这样做有一个很大的毛病，它没有中间地带。一个网页服务器想监听 80 端口，而 1024 以下的端口只有特权进程才能用，于是它只好以 root 运行。为了这一点点小事，它同时得到了改时间、装内核模块、读所有人的文件、格式化磁盘的全部本领。哪天它被人攻破，攻击者就得到了整台机器。

Linux 的办法是把 root 的特权拆成一份一份的，每一份叫一个 capability，中文常叫「能力」。改时间是一份，叫 `CAP_SYS_TIME`；改文件主人是一份，叫 `CAP_CHOWN`；监听低端口是一份，叫 `CAP_NET_BIND_SERVICE`。5.14 版内核里一共有 41 份。

从此以后，内核检查的不再是「你是不是 0 号用户」，它检查的是「你有没有这一份能力」。改主机名的代码，在 `kernel/sys.c` 里，开头第一件事就是：

```c
if (!ns_capable(current->nsproxy->uts_ns->user_ns, CAP_SYS_ADMIN))
	return -EPERM;
```

没有 `CAP_SYS_ADMIN`，直接返回 EPERM，也就是屏幕上那句 Operation not permitted。至于 `ns_capable` 里那个 `user_ns` 是什么，这里先放一放，下一课整课都在讲它。

真正做判断的地方在 `security/commoncap.c`，只有一行：

```c
if (ns == cred->user_ns)
	return cap_raised(cred->cap_effective, cap) ? 0 : -EPERM;
```

`cred` 是登记表上的另一个指针，指向这个进程的身份材料，用户编号、组编号和能力都放在那里。`cap_effective` 是一张位图，41 份能力各占一位，某一位是 1 就有，是 0 就没有。整个判断里，根本没有出现用户编号。

<strong>内核认的是能力，root 之所以什么都能做，只是因为它默认拥有全部的能力。</strong> 拿走几份，它就只剩一个叫 root 的名字。

## 读懂那一串十六进制

这张位图在 `/proc/PID/status` 里可以看到，先看容器里的：

```console
# grep Cap /proc/self/status
CapInh:	0000000000000000
CapPrm:	00000000a80425fb
CapEff:	00000000a80425fb
CapBnd:	00000000a80425fb
CapAmb:	0000000000000000
```

一共有五行，先只看 `CapEff`，它就是刚才说的 `cap_effective`，当下真正管用的那一份。`a80425fb` 是十六进制写法，可以请 `capsh` 命令翻译成名字：

```console
$ capsh --decode=00000000a80425fb
0x00000000a80425fb=cap_chown,cap_dac_override,cap_fowner,cap_fsetid,cap_kill,cap_setgid,cap_setuid,cap_setpcap,cap_net_bind_service,cap_net_raw,cap_sys_chroot,cap_mknod,cap_audit_write,cap_setfcap
```

一共 14 份，这就是 Docker 默认留给容器的。对照刚才的实验，`cap_chown` 在，`ping` 需要的 `cap_net_raw` 在；改时间要的 `cap_sys_time`、改主机名和挂载要的 `cap_sys_admin`，都不在。

作为对比，看看宿主机上的 root：

```console
$ grep Cap /proc/4174471/status
CapInh:	0000000000000000
CapPrm:	000001ffffffffff
CapEff:	000001ffffffffff
CapBnd:	000001ffffffffff
CapAmb:	0000000000000000
$ capsh --decode=$(awk '/CapEff/{print $2}' /proc/4174471/status) | tr ',' '\n' | wc -l
41
```

41 份，一份不少。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/capabilities)

拆开以后，每一份的分量并不一样。`CAP_CHOWN` 只管一件小事，而 `CAP_SYS_ADMIN` 管着挂载、改主机名、创建 Namespace 等上百种操作，内核开发者自己都抱怨，凡是不知道该归到哪里的，都塞给了它。有了它，离完整的 root 只差一步。所以看到有人给容器加上 `SYS_ADMIN`，要多问一句到底为了什么。

剩下的 14 份，对一个普通的网络服务来说其实也多了。notes 只是监听 8080 端口，读写自己的文件，一份都用不上。我把它们全部拿掉，只留一份无关的 `CAP_KILL`，再试刚才成功的两件事：

```console
# id -u
0
# grep CapEff /proc/self/status
CapEff:	0000000000000020
# touch /tmp/g; chown 1000 /tmp/g
chown: /tmp/g: Operation not permitted
# ping -c 1 127.0.0.1
PING 127.0.0.1 (127.0.0.1): 56 data bytes
ping: permission denied (are you root?)
```

编号还是 0，但这两件事也做不成了。这时的 root 和一个普通用户，已经没有多大差别。

## 每次 exec，都要重新算一遍

到这里你可能会想，那就在启动时把能力减掉，之后它生的孩子、运行的程序，自然也就没有了。

fork 确实如此，孩子原样继承。可是 exec 不一样，能力会重新计算。

为什么要重新算？想想你是怎么改自己的密码的。密码存在一个只有 root 能写的文件里，你是普通用户，却可以运行 `passwd` 命令改掉自己的那一行。它能做到，是因为 `passwd` 这个程序文件上有一个特殊的记号，叫 setuid。谁运行它，运行起来的进程都会变成文件主人的身份，也就是 root。

所以 exec 可以让权限变大，这是有意留下的一扇门。我们复制一份 `id` 程序，打上这个记号，再用一个编号 2001 的普通用户去运行它：

```console
$ cp /usr/bin/id cf/id; chmod u+s cf/id; ls -l cf/id
-rwsr-xr-x 1 root root 40656 Dec 26 01:57 cf/id
$ setpriv --reuid 2001 --regid 2001 --clear-groups cf/id
uid=2001 gid=2001 euid=0(root) groups=2001
```

`setpriv` 是一个用来调整身份和能力、再运行命令的工具。权限那一栏里的 `s` 就是记号，`euid=0` 说明它运行时的有效身份已经是 root。

有了能力以后，文件上还可以记得更细一点，只写需要哪一份。来看这个小程序，它尝试监听 80 端口，然后打印自己的 `CapEff`：

```console
$ cat port80.py
import socket
s = socket.socket()
try: s.bind(("127.0.0.1", 80)); print("bound to port 80")
except OSError as e: print("bind:", e)
print(open("/proc/self/status").read().split("CapEff:\t")[1][:16])
$ python3 port80.py
bound to port 80
000001ffffffffff
```

root 运行，当然没问题。现在复制一份 Python，给这个文件单独记上 `cap_net_bind_service`，再换成 2001 号用户，分别用原来的 Python 和这一份去运行。`setcap` 命令里的 `+ep` 是两个记号，`p` 表示这份能力可以给，`e` 表示一运行就立即生效：

```console
$ cp /usr/bin/python3.9 cf/python-net; setcap cap_net_bind_service+ep cf/python-net; getcap cf/python-net
cf/python-net cap_net_bind_service=ep
$ setpriv --reuid 2001 --regid 2001 --clear-groups bash
$ python3 port80.py
bind: [Errno 13] Permission denied
0000000000000000
$ cf/python-net port80.py
bound to port 80
0000000000000400
```

同一个普通用户，用原来的 Python 被拒绝，能力是全 0；用做过记号的那一份就成功了，`CapEff` 是 `400`，正好是第 10 位，`cap_net_bind_service`。它得到了刚好够用的一份，一点也不多。这就是把 root 拆开的意义。

现在可以把 status 里那五行说全了：

| 名称 | 含义 |
| --- | --- |
| CapEff | 当下管用的，内核检查时看它 |
| CapPrm | 手里有的，可以随时放进 CapEff，也可以永久扔掉 |
| CapInh | 允许通过 exec 往下传的，要和文件上的记号配合，很少用 |
| CapAmb | 4.3 版内核加的，让普通程序也能把能力直接传给 exec 出来的程序 |
| CapBnd | 边界，exec 时从文件那里得来的，绝不能超出它 |

exec 时的算法可以写成两行，对每一份能力分别算一遍。「且」是两边都有才算有，「或」是有一边有就算有。文件的 Prm 和「立即生效」，就是刚才的 `p` 和 `e`：

```text
新的 Prm = (旧的 Inh 且 文件的 Inh) 或 (文件的 Prm 且 边界 Bnd) 或 Amb
新的 Eff = 文件上标了「立即生效」就等于新的 Prm，否则等于 Amb
```

如果运行者是 root，内核就当作文件上什么都写着，于是新的 Prm 就约等于边界。

所以真正兜底的是 `CapBnd`。它只能减，不能加，减掉以后，不管运行什么程序都拿不回来。比如从边界里去掉改时间这一份：

```console
$ setpriv --bounding-set -sys_time grep Cap /proc/self/status
CapInh:	0000000000000000
CapPrm:	000001fffdffffff
CapEff:	000001fffdffffff
CapBnd:	000001fffdffffff
CapAmb:	0000000000000000
```

全是 1 的那一串里少了一位，`f` 变成了 `d`，而且 `CapPrm` 和 `CapEff` 也跟着没有了，尽管运行它的是 root。

容器运行时就是这么做的。在 exec 你的程序之前，先把边界削到只剩 14 份，后面无论里面怎样折腾，都越不过这条线。

## 关上那扇门

边界挡住的是超出 14 份的部分。可是在这 14 份以内，setuid 程序仍然能让一个普通用户重新变回 root。

假设你很谨慎，让 notes 以 2001 号用户运行，它手里一份能力都没有。偏偏镜像里带着一个 setuid 的程序，比如 `su` 或者 `ping`，而它又有漏洞。攻击者攻破了 notes，再去运行这个程序，就又有了那 14 份。

有没有办法把这扇门整个关上？有一个开关叫 `no_new_privs`，名字说得很清楚，不许再得到新的权限。用它再跑一遍刚才两个例子，都是 2001 号用户在运行，第二条接着用刚才那个已经换成 2001 号的 bash，所以没有再写 `--reuid`：

```console
$ setpriv --reuid 2001 --regid 2001 --clear-groups --no-new-privs cf/id
uid=2001 gid=2001 groups=2001
$ setpriv --no-new-privs cf/python-net port80.py
bind: [Errno 13] Permission denied
0000000000000000
```

第一条，`id` 文件上的 `s` 记号还在，却不起作用了，`euid=0` 消失了。第二条，做过记号的 Python 也拿不到那一份能力。

这个开关打开以后关不掉，而且会传给所有的后代。在 Kubernetes 里，它对应的设置叫 `allowPrivilegeEscalation: false`。这个名字容易让人误解，它并不会拿走你已经有的能力，只是保证以后不会变多。

先猜一下：一个容器以 root 运行，保留默认的 14 份能力，同时打开了 no\_new\_privs。里面的进程还能用 chown 改文件的主人吗？

1. 不能，no\_new\_privs 把特权都关掉了
2. 能
3. 第一次能，再运行一个新程序就不能了

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

no\_new\_privs 只管 exec 时会不会变多。它一开始就有 CAP\_CHOWN，运行新程序时重新计算出来的也没有超过原来的，所以照旧。想拿走这一份，要去改能力清单，这是两个不同的开关。

</details>

## 能力管不到的地方

能力是按「特权」来划分的，它有一个盲区：绝大多数系统调用根本不需要特权。

内核有几百个系统调用，讲系统调用那一课，我们在实验机上数过，入口有四百多个。任何进程都可以去调，每一个背后都是一段内核代码。只要其中一段有漏洞，一个普通用户就可能利用它变成真正的 root，能力和 Namespace 全都形同虚设。历史上这样的漏洞出过很多次，而一个普通的网络服务，常用的系统调用也就几十个。

那么不用的，能不能干脆不许调？

这就是 seccomp。你可以给一个进程装上一段很小的过滤程序，它每次发起系统调用，内核都先运行这段程序，看看系统调用的编号，再决定放行、报错，还是直接结束进程。

我写了一个最小的例子，它禁止创建目录，其他一律放行。每来一次系统调用，它按这样的次序判断：

先看是不是 x86-64 的程序，不是就直接结束进程；再取出这次系统调用的编号；编号是 `mkdir` 或者 `mkdirat`，就不执行，返回 EPERM；剩下的，全部放行。

写成代码就是下面的 `rules`，不必逐行看懂，能对上这四步就够了：

```c
// 用法：nomkdir 命令……  先装一个 seccomp 过滤器，再运行命令
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdio.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>
#include <errno.h>
#define LOAD(field)    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define SKIP1_IF(x)    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, x, 1, 0)    /* 相等就跳过下一条 */
#define SKIP1_IFNOT(x) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, x, 0, 1)    /* 不等就跳过下一条 */
#define RETURN(x)      BPF_STMT(BPF_RET | BPF_K, x)

int main(int argc, char **argv) {
    struct sock_filter rules[] = {
        LOAD(arch), SKIP1_IF(AUDIT_ARCH_X86_64), RETURN(SECCOMP_RET_KILL_PROCESS),
        LOAD(nr),                                                     /* 取出系统调用号 */
        SKIP1_IFNOT(__NR_mkdir),   RETURN(SECCOMP_RET_ERRNO | EPERM), /* 是 mkdir，回 EPERM */
        SKIP1_IFNOT(__NR_mkdirat), RETURN(SECCOMP_RET_ERRNO | EPERM),
        RETURN(SECCOMP_RET_ALLOW),                                    /* 其余放行 */
    };
    struct sock_fprog prog = { sizeof rules / sizeof rules[0], rules };
    prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
    if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &prog)) { perror("seccomp"); return 1; }
    execvp(argv[1], argv + 1);
    perror("exec");
    return 1;
}
```

`rules` 的写法有点像汇编，一条条往下走，对上了就返回。后面的 `prctl` 是调整进程自身设置的系统调用，先打开 `no_new_privs`，再装上过滤器，最后 exec 成要运行的命令。这又是那个空档里的手艺。

内核要求普通用户装过滤器之前必须先打开 `no_new_privs`，否则可以用一个古怪的过滤器去欺骗 setuid 程序。

```console
$ ./nomkdir mkdir d1
mkdir: cannot create directory 'd1': Operation not permitted
$ ./nomkdir ls -d cf
cf
$ ./nomkdir grep -E 'CapEff|NoNewPrivs|Seccomp' /proc/self/status
CapEff:	000001ffffffffff
NoNewPrivs:	1
Seccomp:	2
Seccomp_filters:	1
```

`mkdir` 被拒绝了，`ls` 不受影响。最有意思的是第三条，`CapEff` 是满满的 41 份，它是货真价实的 root，却连一个目录都建不出来。`Seccomp: 2` 表示装了过滤器。

再用系统调用那一课里的 `strace` 看一眼：

```console
$ strace -e trace=mkdir ./nomkdir mkdir d1 2>&1 | grep mkdir
mkdir("d1", 0777)                       = -1 EPERM (Operation not permitted)
mkdir: cannot create directory 'd1': Operation not permitted
```

程序确实发起了调用，内核在门口就把它打发了，负责建目录的那段代码从来没有运行过。

Docker 默认带着一份过滤名单，禁掉了几十个容器通常用不到、又容易出事的系统调用。Kubernetes 却不一样，出于兼容性的考虑，默认不启用，要在配置里写明 `seccompProfile` 用 `RuntimeDefault`，或者由管理员在节点上统一打开。这是很多集群漏掉的一项。

## 全部放开，等于什么都没做

你可能见过一个很省事的选项，`--privileged`，特权容器。遇到权限问题，网上的回答常常是加上它就好了。确实就好了，因为它把这一课讲的东西几乎全部关掉：41 份能力全给，seccomp 不装，宿主机的设备全部放进来。`/proc` 和 `/sys` 里有一些能影响整台机器的开关，运行时平时会把它们设成只读，或者干脆盖住不让看见，这时也都放开了。

这样的容器里，root 就是宿主机的 root。它可以直接挂载宿主机的磁盘，改掉上面的任何文件。Namespace 还在，可它只能挡住不小心，挡不住有意。

还有一层防护我只提一句。SELinux 和 AppArmor 这类机制统称 LSM，由管理员写规则，规定某一类进程只能碰某一类文件，哪怕它是 root。你在红帽系统上遇到「权限明明都对，就是打不开」，多半是它。

对自己写的服务，有一套可以直接照抄的起点：不用 root 用户，能力全部去掉，需要哪一份再单独加，打开 `no_new_privs`，用运行时默认的 seccomp 名单。notes 在这样的条件下跑得好好的，大多数业务程序也一样。

## 总结

内核检查的是能力，root 只是默认拥有全部能力的那个用户。容器启动前，运行时削掉边界，只留下十几份，所以里面的 root 改不了时间。`no_new_privs` 保证以后不会变多，seccomp 则从另一个方向，把用不到的系统调用挡在门外。

不过，这个办法有它的尴尬之处。

容器里的进程，编号仍然是 0，和宿主机上的 root 是同一个 0。能力削得再少，只要它从容器里逃出来，碰到宿主机上属于 root 的文件，内核一看主人是 0，来的人也是 0，照样让它写，这一步根本用不着任何能力。

那么就不用 0 号，让所有程序都以普通用户运行？可惜总有些程序认准了要当 root，安装软件的、管理用户的、自己要降权的，不给 0 号就罢工。

有没有办法，让它在里面觉得自己是 0，走到外面，却谁也不是？

## 换个地方想一想

一个容器以普通用户运行，CapEff 是全 0。安全检查却指出它仍有提权的风险，因为镜像里带着一个 setuid 的 su，而且没有打开 no\_new\_privs。这个说法对吗？

1. 不对，CapEff 已经是 0，不可能再变多
2. 对，exec 一个 setuid 程序会重新计算身份和能力，最多可以涨到边界允许的范围
3. 不对，setuid 在容器里一律无效

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

能力在每次 exec 时重算，setuid 的 root 程序会让进程变成 root，拿到边界以内的能力。打开 no\_new\_privs，或者把边界也清空，或者从镜像里删掉这些程序，都能堵住这条路，最好一起做。

</details>

## 关联实测

- [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)：只运行随附的可信静态程序。实验未配置 seccomp 或 user namespace，也未验收不可信负载的安全边界。exitCode=0 来自程序打印，未另采集 wait 退出码。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

2026-12-26 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，runc 按 Docker 默认的 14 项能力启动。源码引自 Linux v5.14。

- [capabilities(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/capabilities.7.html>)：每份能力的含义、五个集合与 exec 时的算法
- [security/commoncap.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/security/commoncap.c>)：cap\_capable 与 exec 时的重新计算
- [No New Privileges Flag](<https://docs.kernel.org/userspace-api/no_new_privs.html>)：no\_new\_privs 的语义
- [Seccomp BPF](<https://docs.kernel.org/userspace-api/seccomp_filter.html>)：过滤器的写法、返回值与前提
- [Docker seccomp 默认配置](<https://docs.docker.com/engine/security/seccomp/>)：默认名单禁掉的系统调用
- [Configure a Security Context](<https://kubernetes.io/docs/tasks/configure-pod-container/security-context/>)：allowPrivilegeEscalation、capabilities 与 seccompProfile
- [Restrict a Container's Syscalls with seccomp](<https://kubernetes.io/docs/tutorials/security/seccomp/>)：默认不启用，以及节点上的 seccompDefault

上一篇：[进程数上限：一行脚本怎样拖垮整台机器](pids-limit.md) · 下一篇：[User Namespace：里面是 root，外面谁也不是](user-ns.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
