# 亲手拼一个容器：一百行的 box

第二部分 容器的本质

不用 Docker，也不用 runc，只用前面学过的系统调用，写一个 100 行的程序，让 notes 在自己的主机名、进程编号、根目录和用量上限里跑起来。难的不是哪一步，是它们的次序。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/handmade-container) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

零件都在桌上了。这一课我们动手，把它们拼成一个程序，名字就叫 `box`，用法是：

```text
box 名字 镜像目录 命令 [参数...]
```

给它一个名字，一个装着根文件系统的目录，一条命令，它就在一个新的容器里把命令跑起来。

你也许会想，真正的容器运行时有几十万行代码，自己写一个，恐怕要写很久。其实核心的部分只要 100 行。前面十几课把每个零件都单独试过了，今天唯一的新问题是，先做哪一步，后做哪一步。

## 先想清楚谁来做，什么时候做

容器就是一个进程。第一课说过，新进程诞生分两步，先 fork 再 exec，中间有一个空档，这时它已经是一个独立的进程，运行的却还是我们自己的代码。给它换视野、换根目录、收特权，全都要在这个空档里做完。等 exec 一执行，代码就换成 notes 了，再也没有机会。

所以 `box` 运行起来以后有两个进程。

父亲留在宿主机这一边。它建好 cgroup，生下孩子，把孩子放进组里，然后守在外面，转发信号，等孩子结束，最后打扫干净。

孩子一出生就带着新的 Namespace。它在空档里布置自己的房间，布置完就变成 notes。

两个人干活，就有先后的问题。父亲要等孩子生下来，知道了编号，才能把它写进 cgroup；孩子如果一出生就急着往前跑，还没进组就开始用内存，前面讲过，账就记错了地方。

解决的办法是画一条起跑线。父亲先准备一根管道，孩子出生后的第一件事是去读这根管道，里面没有东西，它就停在那里等。父亲把它放进组里以后，往管道里写一个字节，孩子读到了，才开始往下走。runc 用的也是同样的办法。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/handmade-container)

## 完整的程序

下面就是全部代码，注释里的编号，后面会逐个解释。你不必逐行看懂 C 语言，先看看从 ① 到 ⑨ 的次序：

```c
// box.c：box 名字 镜像目录 命令 [参数...]
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/sysmacros.h>
#include <sys/wait.h>
#include <unistd.h>

#define TRY(call) do { if ((call) < 0) { perror(#call); exit(1); } } while (0)
#define KEEP 0xa80425fbULL               // Docker 默认留下的 14 项能力

static int gate[2];                      // 一根管道，当作起跑线
static pid_t child;
static char **args;

static void put(const char *dir, const char *file, const char *value) {
    char path[256];
    snprintf(path, sizeof path, "%s/%s", dir, file);
    int fd = open(path, O_WRONLY | O_CLOEXEC);
    if (fd < 0 || write(fd, value, strlen(value)) < 0) { perror(path); exit(1); }
    close(fd);
}

static int inside(void *unused) {
    char c, opt[512], merged[128];
    close(gate[1]);
    read(gate[0], &c, 1);                // ① 等父进程把我放进 cgroup
    TRY(unshare(CLONE_NEWCGROUP));       // ② 现在所在的位置，就是我看到的 cgroup 根

    TRY(sethostname(args[1], strlen(args[1])));               // ③
    TRY(mount(NULL, "/", NULL, MS_REC | MS_PRIVATE, NULL));             // ④

    snprintf(opt, sizeof opt, "lowerdir=%s,upperdir=box-%s/upper,workdir=box-%s/work",
             args[2], args[1], args[1]);
    snprintf(merged, sizeof merged, "box-%s/merged", args[1]);
    TRY(mount("overlay", merged, "overlay", 0, opt));                // ⑤
    TRY(chdir(merged));

    TRY(mount("proc", "proc", "proc", MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL)); // ⑥
    TRY(mount("tmpfs", "dev", "tmpfs", MS_NOSUID, "mode=755,size=1m"));
    umask(0);
    TRY(mknod("dev/null", S_IFCHR | 0666, makedev(1, 3)));
    TRY(mknod("dev/zero", S_IFCHR | 0666, makedev(1, 5)));
    TRY(mknod("dev/urandom", S_IFCHR | 0666, makedev(1, 9)));
    umask(022);

    mkdir("old", 0700);                                                 // ⑦
    TRY(syscall(SYS_pivot_root, ".", "old"));
    TRY(chdir("/"));
    TRY(umount2("/old", MNT_DETACH));
    rmdir("/old");

    for (int cap = 0; prctl(PR_CAPBSET_READ, cap) >= 0; cap++)          // ⑧
        if (!(KEEP >> cap & 1)) TRY(prctl(PR_CAPBSET_DROP, cap));
    TRY(prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0));

    execvp(args[3], args + 3);                                          // ⑨
    perror(args[3]);
    return 127;
}

static void pass_on(int sig) { kill(child, sig); }

int main(int argc, char **argv) {
    static char stack[1 << 20], cg[200], pid[16], dir[200];
    if (argc < 4) { fprintf(stderr, "usage: box name image command...\n"); return 2; }
    args = argv;
    snprintf(cg, sizeof cg, "/sys/fs/cgroup/box-%s", argv[1]);
    TRY(mkdir(cg, 0755));
    put(cg, "memory.max", "50M");
    put(cg, "cpu.max", "50000 100000");
    put(cg, "pids.max", "100");
    for (int i = 0; i < 4; i++) {
        snprintf(dir, sizeof dir, "box-%s/%s", argv[1], (char *[]){"", "upper", "work", "merged"}[i]);
        mkdir(dir, 0755);
    }

    TRY(pipe2(gate, O_CLOEXEC));
    child = clone(inside, stack + sizeof stack,
                  CLONE_NEWPID | CLONE_NEWNS | CLONE_NEWUTS | CLONE_NEWIPC | SIGCHLD, NULL);
    TRY(child);
    snprintf(pid, sizeof pid, "%d", child);
    put(cg, "cgroup.procs", pid);
    signal(SIGTERM, pass_on);
    write(gate[1], "x", 1);              // 放行

    int status;
    while (waitpid(child, &status, 0) < 0 && errno == EINTR) ;
    rmdir(cg);
    return WIFSIGNALED(status) ? 128 + WTERMSIG(status) : WEXITSTATUS(status);
}
```

`TRY` 是一个小工具，它包住一次系统调用，失败就打印原因并退出。`put` 往一个文件里写一句话，写完就关掉，用来操作 cgroup。

`main` 是父亲。它建好组，写下三个上限，50 MB 内存、0.5 个 CPU、100 个任务，再建几个叠 OverlayFS 要用的目录。然后是最关键的 `clone`，一次带上四个标志，新的 PID、挂载、UTS、IPC 空间。IPC 是进程之间共用内存、收发消息的几种老机制，它的 Namespace 我们没有单独讲过，道理和别的完全一样。

`clone` 的写法和第一课的 fork 有点不同，要给它一块内存当作孩子的栈，再指定孩子从哪个函数开始执行，这里就是 `inside`。标志最后的 `SIGCHLD` 表示孩子结束时用这个信号通知父亲，和普通的 fork 一样。

`inside` 从头到尾都在那个空档里。它一共做了九件事，最后一件是 exec。

## 次序为什么不能换

① 等在起跑线上。刚才说过了，要先进组，再用资源。

② 新建 Cgroup Namespace。你可能奇怪，它为什么没有和其他标志一起写在 `clone` 里。因为这类 Namespace 会把「创建它的那一刻所在的组」当作树根。`clone` 的时候孩子还在父亲的组里，那时创建，它看到的树根就错了。必须等父亲把它放进自己的组以后，再单独来一次。

③ 改主机名。这一步比较自由，只要在 ⑧ 之前就行，它需要 `CAP_SYS_ADMIN`。

④ 把所有挂载改成私有。必须在任何一次挂载之前。讲挂载传播的那一课试过，复制来的挂载表和宿主机仍是同一个对等组，不先断开，后面挂的 OverlayFS、`/proc` 都会漏到宿主机上去。

⑤ 叠出根目录。镜像目录作 lower，另给一个空的 upper，合成出 merged。它必须在换根之前，因为 `image`、`box-notes-a` 这些路径都是宿主机上的，换根以后就再也找不到了。

⑥ 挂 `/proc`，造几个设备文件。`/proc` 要在新的 PID 空间里挂，看到的才是自己的花名册，孩子正好就在里面。`/dev` 用一个 1 MB 的 tmpfs，只放 `null`、`zero`、`urandom` 三个最常用的设备。这里的路径 `proc`、`dev` 前面都没有斜杠，它们是当前目录 merged 下面的，这时候真正的 `/` 还是宿主机的。

⑦ 换根。`pivot_root` 要求新的根是一个挂载点，merged 上刚叠了 OverlayFS，正好满足。换完立刻把旧根卸掉，从此宿主机的文件树不在它的挂载表里了。

⑧ 收走特权。为什么放到这么晚？因为前面几乎每一步都需要特权，全部用完再收，最不容易出错。它从边界集里去掉 14 项以外的所有能力，再打开 `no_new_privs`。此时它自己手里的能力其实还是满的，要等下一步 exec 时按边界重新计算，才真正少掉。讲能力那一课的公式，在这里派上了用场。

⑨ exec。房间布置完毕，变成 notes。

把这些理由连起来看，次序其实是被几条简单的道理定下来的：要用宿主机路径的，在换根之前；需要特权的，在收走特权之前；和记账有关的，在用资源之前。

还有一个不起眼的细节，代码里打开管道和文件时都带着 `O_CLOEXEC`，意思是 exec 的时候自动关掉。第一部分讲过，打开的文件描述符会跟着进程一起过 exec。如果有一个指向宿主机目录的描述符忘了关，notes 就能顺着它走出去，前面的换根全都白做。2024 年初，runc 就出过这样一个漏洞，原因正是漏关了一个描述符。

先猜一下：假如把 ④「改成私有」这一行删掉，再运行 box，会怎样？

1. 能跑起来，只是容器里的 /proc 会显示宿主机的进程
2. pivot\_root 会报错，宿主机的挂载表里还会多出 overlay、proc 和 tmpfs 几行
3. 没有影响，新的挂载 Namespace 已经足够隔离

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

复制来的挂载默认和宿主机同组，里面的动作会传出去。而且内核规定，共享的挂载不许做 pivot\_root，会返回 Invalid argument，所以 ⑦ 这一步就失败了。先改成私有，两个问题一起解决。

</details>

说到做到，我们真的删掉这一行试试。为了不弄脏机器，我在一层隔开的环境里做，它对里面的程序来说就是「宿主机」：

```console
$ grep -v "④" box.c > leak.c; gcc -Wall -o leak leak.c
$ mount | wc -l
344
$ ./leak notes-a image hostname; echo $?
syscall(SYS_pivot_root, ".", "old"): Invalid argument
1
$ mount | wc -l
347
$ mount | tail -3
overlay on /srv/box-notes-a/merged type overlay (rw,relatime,lowerdir=image,upperdir=box-notes-a/upper,workdir=box-notes-a/work)
proc on /srv/box-notes-a/merged/proc type proc (rw,nosuid,nodev,noexec,relatime)
tmpfs on /srv/box-notes-a/merged/dev type tmpfs (rw,nosuid,relatime,size=1024k,mode=755,inode64)
```

`pivot_root` 报了 Invalid argument。更讨厌的是后面，程序已经失败退出了，「宿主机」上却凭空多出三行挂载，要人去一个个卸掉。

早期很多自己写的容器脚本都有这个毛病，跑几天以后，`mount` 的输出里全是垃圾，某个目录想删又删不掉，提示设备正忙。看到这种现象，先想想是不是谁忘了改成私有。

## 跑起来

先准备镜像目录。把 Alpine 的根文件系统解开放进 `image`，再放进我们的 notes：

```console
$ gcc -Wall -o box box.c; ls -C image
bin  etc   lib	  mnt  proc  run   srv	tmp  var
dev  home  media  opt  root  sbin  sys	usr
```

编译没有任何警告。先不跑 notes，让它启动一个 `sh`，我们进去看看这个亲手布置的房间：

```console
$ ./box notes-a image sh
# hostname
notes-a
# ps -o pid,user,args
PID   USER     COMMAND
    1 root     sh
    3 root     ps -o pid,user,args
# cat /etc/os-release | head -2
NAME="Alpine Linux"
ID=alpine
# mount
overlay on / type overlay (rw,relatime,lowerdir=image,upperdir=box-notes-a/upper,workdir=box-notes-a/work)
proc on /proc type proc (rw,nosuid,nodev,noexec,relatime)
tmpfs on /dev type tmpfs (rw,nosuid,relatime,size=1024k,mode=755,inode64)
```

主机名是我们起的，进程编号从 1 开始，系统是 Alpine，挂载表里干干净净三行。OverlayFS 那一行把 lower、upper、work 都写得很明白。

再看看上限和特权：

```console
# cat /proc/self/cgroup
0::/
# grep -E "Cap(Eff|Bnd)|NoNewPrivs" /proc/self/status
CapEff:	00000000a80425fb
CapBnd:	00000000a80425fb
NoNewPrivs:	1
# hostname hacked
hostname: sethostname: Operation not permitted
# date -s 2020-01-01
date: can't set date: Operation not permitted
Wed Jan  1 00:00:00 UTC 2020
# mount -t tmpfs tmpfs /mnt
mount: permission denied (are you root?)
```

它以为自己在 cgroup 树根。能力是 `a80425fb`，和 Docker 默认的一模一样，改主机名、改时间、挂载，都被拒绝了。

接着在里面启动 notes，从宿主机访问它：

```console
# cd /root; notes &
2026/12/25 17:57:57 notes v2: pid=13 host=notes-a, listening on :8080
# ps -o pid,user,args
PID   USER     COMMAND
    1 root     sh
   13 root     notes
   20 root     ps -o pid,user,args
$ curl -si localhost:8080 | head -5
HTTP/1.1 200 OK
X-Served-By: notes-a
Date: Fri, 25 Dec 2026 17:57:58 GMT
Content-Length: 8
Content-Type: text/plain; charset=utf-8
$ curl -d "buy milk" localhost:8080; curl localhost:8080
# notes
buy milk
# cat /root/notes.txt
buy milk
```

回应里的 `X-Served-By: notes-a` 是 notes v2 加上的，写的是它看到的主机名。中间那行 `# notes` 也是它返回的，是加在笔记前面的标题，不是在容器里敲的命令。笔记也记下来了。

这就是一个容器了。它是 100 行 C 代码，加上一个目录。

## 从宿主机这边核对

自己做的东西，要从外面检查一遍才放心。那条笔记存在哪里？notes 用的哪些 Namespace 和宿主机不同？它在哪个组里？

`nscmp.sh` 是讲 Namespace 那一课写的小脚本，逐个比较两个进程的入场券：

```console
$ find box-notes-a/upper -type f
box-notes-a/upper/root/notes.txt
$ pgrep -a notes
4177552 notes
$ bash nscmp.sh 4177447 4177552
cgroup  [4026537048]         [4026537131]         DIFFERENT
ipc     [4026531839]         [4026537129]         DIFFERENT
mnt     [4026536750]         [4026537127]         DIFFERENT
net     [4026537049]         [4026537049]         same
pid     [4026531836]         [4026537130]         DIFFERENT
time    [4026531834]         [4026531834]         same
user    [4026531837]         [4026531837]         same
uts     [4026537047]         [4026537128]         DIFFERENT
$ grep NSpid /proc/4177552/status
NSpid:	4177552	13
$ cat /proc/4177552/cgroup; cat /sys/fs/cgroup/box-notes-a/{memory.max,cpu.max,pids.max,memory.current,pids.current}
0::/box-notes-a
52428800
50000 100000
100
5595136
9
```

笔记落在 upper 里，镜像目录没有被动过。八类 Namespace 中有五类不同，`net`、`time`、`user` 三类和宿主机相同。同一个 notes，宿主机叫它 4177552，它自己以为是 13。三个上限都写在它的组里，现在用了 5 MB 多一点，9 个任务。

请记住 `net` 那一行的 same，它是我们真的没有隔开，待会儿会惹出麻烦。

退出这个 `sh`，看看有没有留下什么：

```console
$ ls -d /sys/fs/cgroup/box-*; ls box-notes-a/merged | wc -l; mount | wc -l
ls: cannot access '/sys/fs/cgroup/box-*': No such file or directory
0
344
```

那个组没有了，合成用的目录空了，宿主机的挂载还是 344 行，和开始之前一样。我们并没有写卸载的代码。1 号进程一走，PID 空间清空，再没有谁用着那张挂载表，内核就把它连同里面的所有挂载一起收走了。这是把一切都装进 Namespace 的一个大好处。

再看它能不能体面地停下来。这一次先删掉刚才留下的目录，再直接让 notes 当 1 号：

```console
$ rm -r box-notes-a
$ ./box notes-a image notes &
2026/12/25 17:57:58 notes v2: pid=1 host=notes-a, listening on :8080
$ curl localhost:8080
# notes
$ ps -o pid,ppid,args -C box,notes
    PID    PPID COMMAND
4177624 4177447 ./box notes-a image notes
4177626 4177624 notes
$ time bash -c 'kill -TERM 4177624; while [ -d /sys/fs/cgroup/box-notes-a ]; do sleep 0.01; done'
2026/12/25 17:57:58 notes: got terminated, no new requests
2026/12/25 17:57:58 notes: bye

real	0m0.013s
user	0m0.002s
sys	0m0.017s
```

信号发给 `box`，`box` 转给孩子，notes v2 说了声再见就退出了，前后 0.013 秒，没有那个十秒。

`ps` 的输出里还能看到，容器运行期间，`box` 一直陪在旁边，notes 是它的孩子。它几乎不干活，可是又不能走，它要等着取退出码，要转发信号，要在最后删掉那个组。真正的容器系统里也有这样一个守在旁边的小进程，第三部分会见到它。

最后试试上限是不是真的管用。讲内存时用过的 `eat` 也事先放进了 `image`：

```console
$ ./box eater image eat 1024; echo $?
asked for 1024 MiB       VmSize: 2275700 kB  VmRSS: 5340 kB
wrote   10 MiB     2 ms  VmSize: 2275700 kB  VmRSS: 17040 kB
wrote   20 MiB     4 ms  VmSize: 2275700 kB  VmRSS: 27280 kB
wrote   30 MiB     6 ms  VmSize: 2275700 kB  VmRSS: 37520 kB
wrote   40 MiB     8 ms  VmSize: 2275700 kB  VmRSS: 47764 kB
137
```

137，熟悉的数字。`eat` 要 1024 MiB，写到 40 多就被杀掉了，宿主机安然无恙。`box` 把「被 9 号信号结束」换算成 128 加 9 再交出来，和 shell 的规矩一样，外面的脚本才认得。

## 它还缺什么

高兴过后，要说说它离真正能用还差多远。最明显的一个缺口，你再起一个容器就能撞上：

```console
$ ./box notes-a image notes &
2026/12/25 17:57:59 notes v2: pid=1 host=notes-a, listening on :8080
$ ./box notes-b image notes; echo $?
2026/12/25 17:57:59 notes v2: pid=1 host=notes-b, listening on :8080
2026/12/25 17:57:59 listen tcp :8080: bind: address already in use
1
```

第一个 notes 正在运行，第二个就起不来了，端口被占。我们没有给它新的网络 Namespace，两个容器和宿主机仍在用同一套网络，8080 只有一个。这个问题在最开始就出现过，到现在也没有解决。

那为什么不顺手加上 `CLONE_NEWNET`？因为加上以后，容器会得到一个空空的网络，没有网卡，没有地址，谁也连不上它，notes 等于被关进了一间没有门的屋子。要让它既有自己的 8080，又能被外面访问，还得接线、分地址、写路由。这是一整套学问，第四部分专门来讲。

其他的缺口也列在这里：

- 没有用 User Namespace，里面的 0 号还是外面的 0 号。
- 没有装 seccomp，所有系统调用都能调。
- `/proc/sys` 没有改成只读。那里面有些内核开关只看写的人是不是 0 号，并不检查能力，是一个真实的逃逸途径。runc 会把它们遮起来。
- 设备没有限制。14 项能力里有一项允许创建设备文件，理论上里面的 root 可以造出指向宿主机磁盘的设备文件，再去读写。runc 会额外装一段程序来拦住它。
- 不能中途进到一个已经运行的容器里去，没有收集日志，挂了也没有人拉起来。

还有一处差别在用法上。`box` 把上限、能力、目录都写死在代码里，想改就得重新编译。runc 把这些统统搬到了一个叫 `config.json` 的文件里：要哪几类 Namespace、挂载什么、留下哪些能力、上限是多少、启动哪条命令，一项一项写清楚，它照着做。前面几课里我用 runc 启动容器，每次改的就是这个文件。

所以请把 `box` 当作一个教具。读懂它，你就读懂了 runc 的骨架，可真正的服务，还是要交给经过多年使用的那一个。

## 总结

拼出一个容器，100 行代码就够了。每一步都是前面见过的系统调用，真正需要想清楚的是次序，以及父子两个进程怎样配合。

现在回头看这一部分最开始的那个问题，容器到底是什么，答案已经不需要再解释了。<strong>容器就是一个在 exec 之前被精心布置过的进程，内核里从来没有一个叫「容器」的东西。</strong>

它能跑了，但只有你会用。

想把 notes 交给同事，你得告诉他：先去下载一份 Alpine，解开到某个目录，把 notes 拷进去，注意放对位置，再编译这个 C 程序，用 root 运行，记得命令要写全。换一台机器，这些事要重做一遍，而他机器上的 Alpine 说不定还是另一个版本。

这个 `image` 目录怎样打包，怎样保证到了别处一个字节都不差，怎样不用每次都传几百 MB，怎样把「启动时该运行哪条命令」也一起带上？要把它变成别人一条命令就能用的东西，靠的是下一部分的主角，镜像。

## 换个地方想一想

有人照着 box 自己写了一个版本，把「收走能力」放到了「叠出根目录」之前，结果第一次运行就失败了。报错最可能出现在哪一步，为什么？

1. execvp，因为没有能力就不能运行程序
2. 去掉边界集的那一步，因为它要先有根目录
3. 如果只削边界集，后面的挂载其实还能成功，因为手里的能力要到 exec 才重新计算；真正会失败的是把手里的能力也一起扔掉的写法，那时 mount 就没有权限了

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

边界集只在 exec 时起作用，削掉它并不影响眼下的 CapEff。他的版本多半是连 CapEff 一起清掉了，后面的 mount 需要 CAP\_SYS\_ADMIN，于是被拒绝。不管哪种写法，把收权放到最后一步，都是最不容易出错的次序。

</details>

## 来源

2026-12-26 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，gcc 编译，镜像目录由 Alpine 3.22.2 的根文件系统加上 notes v2 组成。

- [clone(2) — Linux manual page](<https://man7.org/linux/man-pages/man2/clone.2.html>)：各个 CLONE\_NEW 标志的含义
- [pivot\_root(2) — Linux manual page](<https://man7.org/linux/man-pages/man2/pivot_root.2.html>)：新根必须是挂载点、不能是共享挂载
- [cgroup\_namespaces(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/cgroup_namespaces.7.html>)：创建时所在的组成为树根
- [OCI Runtime Specification](<https://github.com/opencontainers/runtime-spec/blob/main/config-linux.md>)：真正的运行时要处理的设备、遮蔽路径、seccomp 等项
- [runc](<https://github.com/opencontainers/runc>)：参考实现

上一篇：[User Namespace：里面是 root，外面谁也不是](user-ns.md) · 下一篇：[镜像：把整个根目录变成别人能用的一份文件](image-snapshot.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
