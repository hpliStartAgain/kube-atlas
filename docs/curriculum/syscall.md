# 系统调用：程序怎样请内核办事

第一部分 一个程序怎样跑起来

上一课里，进程每做一件事都在「请内核帮忙」。这一课把进程与内核之间的那道边界拆开，看程序为什么不能自己动手、怎样敲开内核的门，以及敲一次门要付出什么代价。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/syscall) · 约 32 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课，我们把按下回车以后发生的事拆开了。一路走下来，我们一直在说「进程请内核做一件事」：复制自己要请内核，换掉程序要请内核，读写文件和收发网络也全都要请内核。

你可能会觉得有点绕远路。notes 想把 buy milk 写进磁盘，自己动手写不行吗，为什么什么事都要找内核转一手？

想想如果允许普通程序自己动手，机器会变成什么样。一台服务器上跑着几十个程序，只要有一个写错了代码，就可能把别人的文件盖掉；如果它能直接改写上一课讲过的页表，它就能把旁边进程内存里的密码全翻出来；如果它顺手把硬件关掉，整台机器就瘫痪了。

你没法要求每个程序都不出 bug，更没法相信所有程序都守规矩。

所以操作系统和 CPU 联手立了一条规矩：直接操作硬件、修改全局状态的事，全部收归内核。普通程序想干这些活，只能按规矩敲门，请内核代办。

这道界线上的门，就是系统调用。

## 为什么必须有一道墙

这条规矩靠的不是程序自觉，而是 CPU 硬件亲自把关。

我们平时用的 x86 处理器，把自己的运行状态分成四个权限等级，叫作特权级，编号从 0 到 3。数字越小权力越大，0 级什么都能干，3 级限制最多。

Linux 只用了两头。内核代码跑在 0 级，叫内核态；我们平时启动的所有普通程序，不管是 bash、Python 还是 notes，全都跑在 3 级，叫用户态。

CPU 怎么知道自己眼下处在 0 级还是 3 级？它内部有一块专门记身份的地方，叫代码段寄存器 `cs`。寄存器就是 CPU 随身带的几个极快的小格子，用来放眼下正在算的数和状态。`cs` 里最末尾的两位数字，存的就是当前的特权级。

进程一启动，内核就把它按在 3 级。处在 3 级时，CPU 硬件在每条指令执行前都会检查两件事：凡是标成内核专用的内存地址，连读一眼都不准；像关闭硬件中断这类影响整台机器的指令，一执行就当场拦下。

我们写一个小程序 `forbidden.c` 试探一下这道墙。它先读出自己 `cs` 的低两位，再试着直接读一个内核内存地址，最后试着执行关中断指令 `cli`。程序提前装了一个信号处理函数，接住内核的惩罚后再试下一项，免得第一次越界就退出：

```c
// 在用户态直接做两件只有内核能做的事，看 CPU 怎样反应
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
static sigjmp_buf back;
static volatile int code; static void *volatile addr;
static void on(int s, siginfo_t *i, void *c) { code = i->si_code; addr = i->si_addr; siglongjmp(back, s); }
int main(void) {
    struct sigaction sa = {.sa_sigaction = on, .sa_flags = SA_SIGINFO};
    sigaction(SIGSEGV, &sa, 0); sigaction(SIGILL, &sa, 0);
    unsigned short cs; asm("mov %%cs, %0" : "=r"(cs));
    printf("cs = 0x%x, 低两位 = %d（当前特权级）\n", cs, cs & 3);
    int s = sigsetjmp(back, 1);
    if (!s) { printf("读内核地址 0xffffffff81000000 ... "); fflush(stdout); printf("%d\n", *(volatile char *)0xffffffff81000000); }
    else printf("收到信号 %d, si_code = %d, 地址 = %p\n", s, code, addr);
    s = sigsetjmp(back, 1);
    if (!s) { printf("执行 cli（关中断）          ... "); fflush(stdout); asm volatile("cli"); printf("成功\n"); }
    else printf("收到信号 %d, si_code = %d\n", s, code);
}
```

编译运行，看 CPU 怎么反应：

```console
$ gcc -O1 -o forbidden forbidden.c && ./forbidden
cs = 0x33, 低两位 = 3（当前特权级）
读内核地址 0xffffffff81000000 ... 收到信号 11, si_code = 1, 地址 = 0xffffffff81000000
执行 cli（关中断）          ... 收到信号 11, si_code = 128
```

第一行亮明了身份，低两位正好是 3。

后面两行，两次越界全部失败，都收到了 11 号信号 SIGSEGV。写程序时常见到段错误 Segmentation fault，就是程序没有接住这个 11 号信号，被内核直接结束了。

两行背后拦下它们的都是 CPU 硬件。读内核地址时，硬件翻页表发现这块地 3 级碰不得，触发缺页异常，内核发来的信号里 `si_code = 1`（`SEGV_MAPERR`），意思是「对你来说，这个地址上什么都没有」；执行关中断指令时，硬件发现 3 级没资格跑它，触发保护异常，内核强制发出信号并填上 `si_code = 128`（`SI_KERNEL`）。硬件先截停，再交由内核发信号收尾。

这就是那道墙。普通程序不是不想自己读磁盘，而是 CPU 硬件根本不给它权限。

## 怎样敲开这扇门

既然墙砌死了，程序要怎么把一行字打印到屏幕上？

平时在 Go 里写 `os.OpenFile`，或者在 Python 里写 `print`，看上去像调用普通函数。其实那是语言标准库替你包好的一层壳。

在看代码之前先认一个词：CPU 内部有几个贴身的小格子，用来暂存眼下正在算的数，叫做寄存器。程序要请内核办事，双方事先约好规矩：把想办的事的编号放进一个格子，把参数依次放进另外几个格子，再敲一下门。

我们把壳彻底剥掉，不链接任何标准库，用 11 行汇编写一个最简程序 `hello.S`。看不懂汇编也没关系，只看右边注释里的两步：先把编号和参数放进几个寄存器，然后执行一条 `syscall` 指令：

```text
# 不用任何库，直接向内核请求 write 和 exit
        .globl _start
_start: mov  $1, %eax            # 系统调用号 1：write
        mov  $1, %edi            # 第 1 个参数：文件描述符 1
        lea  msg(%rip), %rsi     # 第 2 个参数：数据在哪
        mov  $len, %edx          # 第 3 个参数：多长
        syscall                  # 进内核；回来时返回值在 rax
        mov  $60, %eax           # 系统调用号 60：exit
        xor  %edi, %edi          # 退出码 0
        syscall
msg:    .ascii "hello, kernel\n"
        len = . - msg
```

编译参数 `-nostdlib -static` 表示不要塞进任何标准库。编出来运行，再用 strace 看它向内核提出了什么请求：

```console
$ gcc -nostdlib -static -o hello hello.S
$ ./hello; echo "exit=$?"
hello, kernel
exit=0
$ strace ./hello
execve("./hello", ["./hello"], 0x7ffc00a41420 /* 25 vars */) = 0
write(1, "hello, kernel\n", 14hello, kernel
)         = 14
exit(0)                                 = ?
+++ exited with 0 +++
```

整个程序只敲了两次门。

第一次，它把编号 1 放进寄存器 `rax`（汇编里往 32 位的 `%eax` 写数时，x86-64 会自动把高 32 位清零，等价于写 64 位的 `rax`，`%edi` 和 `%edx` 同理），1 代表 write；再把文件描述符 1、字符串地址和长度 14 依次放进约定的寄存器，执行 `syscall`。回来时，屏幕上多了 hello, kernel，等号右边的 14 就是内核放回 `rax` 里的结果，表示写了 14 个字节。

第二次，它把编号 60 放进 `rax`，代表 exit，再执行 `syscall`，进程结束。输出里 hello, kernel 插在括号中间，是因为程序和 strace 同时往同一个终端写字，撞在了一起。

现在把镜头拉近，看 `syscall` 这条指令一执行，CPU 和内核怎么交接。

`syscall` 一执行，CPU 就把身份从 3 级用户态换成 0 级内核态。

身份一换，权力就大了，所以紧接着的问题是，接下来该执行哪里的代码？如果允许程序自己指定，它大可以带着 0 级的权力，跳回自己写的代码里为所欲为。那道墙就白砌了。

因此跳到哪里，程序说了不算。开机的时候，内核在 `arch/x86/kernel/cpu/common.c` 里把一个固定地址写进了 CPU，规定凡是执行 `syscall` 的，一律从这里进。这个地址只有内核态能改。整堵墙上只有一扇门，门牌号是内核定的。

不过进门之后，还有两件小事不能忘。

第一，程序正执行到一半，待会儿办完事还要接着往下走，它走到哪一步了、手头的几个数是什么，得先记下来。CPU 记下回来的位置，内核再把寄存器里的其他内容抄一份存好。这份存好的现场，在内核源码里叫 `pt_regs`。

第二，内核不能直接用程序自己的栈来干活。万一程序故意把栈弄坏，内核在上面存东西就会跟着崩溃。所以每个进程在内核里还有一小块专属的内核栈，进门就切到这块安全的地方。

准备工作做完，内核拿着程序放进 `rax` 的编号，去翻一张全局目录表 `sys_call_table`。这是 Linux v5.14 `arch/x86/entry/common.c` 里的查表代码：

```c
static __always_inline bool do_syscall_x64(struct pt_regs *regs, int nr)
{
	unsigned int unr = nr;

	if (likely(unr < NR_syscalls)) {
		unr = array_index_nospec(unr, NR_syscalls);
		regs->ax = sys_call_table[unr](regs);
		return true;
	}
	return false;
}
```

逻辑很直白。先把调用号 `nr` 转成非负数 `unr`，只要没超过总数 `NR_syscalls`，就拿它当下标，从 `sys_call_table` 里取出对应的内核函数去执行，把返回值写回 `regs->ax`。

这张表在编译内核时就定好了：0 是 read，1 是 write，3 是 close，60 是 exit，257 是 openat。不同架构的 CPU 编号不一样，ARM 机器用的是另一张表，所以写程序只用名字，不背编号。

函数办完事，内核把存在 `pt_regs` 里的现场原样恢复，只把 `rax` 换成新的返回值，再把特权级降回 3 级，跳回 `syscall` 的下一行。程序接着往下走，仿佛刚才只是调了一个普通函数。

<strong>系统调用就是程序把编号和参数放进寄存器，用一条 syscall 指令敲开内核唯一入口，等内核按表办完再把结果放回 rax。</strong>

## 内核从不相信用户递进来的东西

门是推开了，但真正的风险才刚开始。

内核处在 0 级，机器上每一字节的内存都能读。如果用户程序故意传一个根本没打开过的 99 号描述符，或者把内核自己的内存地址传给 write，想诱骗内核把机密数据打到屏幕上，怎么办？

先猜一下：前面试过，用户态直接读内核地址 0xffffffff81000000 会触发 SIGSEGV。现在换个办法：直接用 syscall 发起 write(1, 0xffffffff81000000, 3)，请内核自己去读这个地址并打印出来。会怎样？

1. 内核有 0 级权限，能读这个地址，把 3 个内核字节打印出来
2. 内核查出地址不属于用户空间，直接拒绝，把负数错误码放进 rax，进程继续运行
3. 同样触发 SIGSEGV 信号，把进程立刻杀死

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

内核从不轻信用户传进来的地址。在真正读数据前，内核先检查地址落在不在用户空间范围内，发现它指向内核，直接返回错误码 -14，既不泄露数据，也不杀进程。

</details>

写一个小程序 `raw.c` 来验证。它直接用 `syscall` 发起五次请求，把内核放回 `rax` 的原值打出来；最后再对比 C 库包装过的 `write`，以及换成普通用户打开密码文件 `/etc/shadow` 的结果：

```c
// 绕过 C 库，直接看内核放进 rax 的返回值；再和 C 库包装后的 -1 加 errno 对照
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
static long raw3(long nr, long a, long b, long c) {
    long ret;
    asm volatile("syscall" : "=a"(ret) : "a"(nr), "D"(a), "S"(b), "d"(c) : "rcx", "r11", "memory");
    return ret;
}
int main(void) {
    setbuf(stdout, NULL);
    printf("write(1, \"hi\\n\", 3)         rax = %ld\n", raw3(1, 1, (long)"hi\n", 3));
    printf("write(99, \"hi\\n\", 3)        rax = %ld\n", raw3(1, 99, (long)"hi\n", 3));
    printf("write(1, 0x1, 3)            rax = %ld\n", raw3(1, 1, 0x1, 3));
    printf("write(1, 内核地址, 3)       rax = %ld\n", raw3(1, 1, (long)0xffffffff81000000, 3));
    printf("9999 号系统调用             rax = %ld\n", raw3(9999, 0, 0, 0));
    long r = write(99, "hi\n", 3);
    printf("C 库的 write(99, ...)       返回 %ld, errno = %d (%s)\n", r, errno, strerror(errno));
    r = open("/etc/shadow", O_RDONLY);
    printf("C 库的 open(\"/etc/shadow\")  返回 %ld, errno = %d (%s), uid = %d\n", r, r < 0 ? errno : 0, r < 0 ? strerror(errno) : "-", getuid());
}
```

先以管理员身份运行，再用 `setpriv` 换成一个普通用户运行：

```console
$ gcc -O1 -o raw raw.c && ./raw
hi
write(1, "hi\n", 3)         rax = 3
write(99, "hi\n", 3)        rax = -9
write(1, 0x1, 3)            rax = -14
write(1, 内核地址, 3)       rax = -14
9999 号系统调用             rax = -38
C 库的 write(99, ...)       返回 -1, errno = 9 (Bad file descriptor)
C 库的 open("/etc/shadow")  返回 3, errno = 0 (-), uid = 0
$ setpriv --reuid 65534 --clear-groups ./raw
...
C 库的 open("/etc/shadow")  返回 -1, errno = 13 (Permission denied), uid = 65534
```

先看前五行。成功时 `rax` 是正数 3，代表写了 3 个字节。失败时内核返回的根本不是 -1，而是不同的负数：-9 表示无效描述符，-14 表示地址不能用，-38 表示没有这个系统调用号。

再看第六行，通过 C 库调同一个 `write(99, ...)`，才变成「返回 -1，errno = 9」。原来，返回 -1 再配一个 `errno` 是 C 库替你做的翻译：它看到 `rax` 是负数，就把符号去掉存进 `errno`，再统一向你返回 -1。内核本身只返回负数。

内核在写数据前到底检查了什么？看 Linux v5.14 `fs/read_write.c` 里 `vfs_write` 最核心的几行：

```c
	if (!(file->f_mode & FMODE_WRITE))
		return -EBADF;
	if (unlikely(!access_ok(buf, count)))
		return -EFAULT;
	...
	if (file->f_op->write)
		ret = file->f_op->write(file, buf, count, pos);
	else if (file->f_op->write_iter)
		ret = new_sync_write(file, buf, count, pos);
```

进门先查描述符表里有没有这个号，没有就回 -9；再看打开时有没有给写权限，没有也是 -9；接着用 `access_ok` 查地址段是不是完全落在用户空间，一旦越界指向内核，当场返回 -14。

实验里传 0x1 也得到了 -14，但走的是另一条路。0x1 落在用户空间范围内，`access_ok` 放行了；等内核真正把数据从用户内存抄进来时，硬件发现 0x1 没有对应物理内存，内核接住这次异常，同样返回 -14，不会让自己崩溃。

最后两行是权限检查。同一扇门，同一个 `open("/etc/shadow")`，管理员 uid 0 拿到描述符 3，普通用户 uid 65534 得到权限不足。打开文件时，内核翻进程的登记表看你是谁，再核对文件权限。一旦打开拿到描述符，事后再收紧文件权限，已经打开的描述符也不受影响。

## notes 处理一次请求，敲了哪些门

把道理放回主角 notes 身上。

notes 启动后会向内核要一个网络连接对象，绑在 8080 端口开始监听，再挂到事件通知板上，然后调用 `epoll_pwait` 睡过去，请内核「有连接或数据来了再叫醒我」。这就是第一课在 `ps` 里看到它处在睡眠状态的原因。

现在用 strace 盯住运行中的 notes，主线程编号 3380686，它一共 5 条线程。依次发一次 POST 和一次 GET，命令里的 `-f` 跟全部线程，`-y` 在描述符旁标出具体对象，`-tt` 打印时间，`-T` 在行尾打出耗时。下面略去线程互等和重复选项行，工作目录改短为 `/tmp/notes`：

```console
$ ./notes &
$ strace -f -y -tt -T -o req.trace -p 3380686 &
$ curl -d 'buy milk' localhost:8080
$ curl localhost:8080
buy milk
```

先看 POST 这一趟：

```console
3380686 17:40:03.049698 accept4(3<socket:[293563717]>,..., SOCK_CLOEXEC|SOCK_NONBLOCK) = 4<socket:[293547744]> <0.000022>
...
3380686 17:40:03.050444 read(4<socket:[293547744]>,"POST / HTTP/1.1\r\nHost: localhost"..., 4096) = 155 <0.000023>
3380686 17:40:03.050607 openat(AT_FDCWD</tmp/notes>, "notes.txt", O_WRONLY|O_CREAT|O_APPEND|O_CLOEXEC, 0644) = 7</tmp/notes/notes.txt> <0.000031>
...
3380686 17:40:03.051008 write(7</tmp/notes/notes.txt>, "buy milk", 8) = 8 <0.000028>
3380686 17:40:03.051108 write(7</tmp/notes/notes.txt>, "\n", 1) = 1 <0.000030>
3380686 17:40:03.051216 close(7</tmp/notes/notes.txt>) = 0 <0.000034>
3380686 17:40:03.051319 write(4<socket:[293547744]>, "HTTP/1.1 200 OK\r\nDate: Fri, 25 D"..., 75) = 75 <0.000039>
3380686 17:40:03.051520 read(4<socket:[293547744]>,"", 4096) = 0 <0.000030>
3380686 17:40:03.051684 close(4<socket:[293547744]>) = 0 <0.000025>
```

每一行都能对上第一课的代码。用 accept4 从监听的 3 号描述符领出 4 号新连接，read 读出 155 字节请求，openat 追加打开 `notes.txt` 拿到 7 号，两次 write 写完正文和换行后关掉 7 号，再往 4 号 write 75 字节应答，最后读到 0 确认对方断开，关掉 4 号。

紧接着看 GET，开头编号换成了同进程的另一条线程 3380690，接完连接又交回 3380686：

```console
3380690 17:40:03.363596 accept4(3<socket:[293563717]>,..., SOCK_CLOEXEC|SOCK_NONBLOCK) = 4<socket:[293506978]> <0.000029>
...
3380686 17:40:03.364354 read(4<socket:[293506978]>, "GET / HTTP/1.1\r\nHost: localhost:"..., 4096) = 78 <0.000012>
3380686 17:40:03.364517 openat(AT_FDCWD</tmp/notes>, "notes.txt", O_RDONLY|O_CLOEXEC) = 7</tmp/notes/notes.txt> <0.000027>
...
3380686 17:40:03.365044 read(7</tmp/notes/notes.txt>, "buy milk\n", 512) = 9 <0.000009>
3380686 17:40:03.365093 read(7</tmp/notes/notes.txt>,"", 503) = 0 <0.000019>
3380686 17:40:03.365149 close(7</tmp/notes/notes.txt>) = 0 <0.000008>
3380686 17:40:03.365239 write(4<socket:[293506978]>, "HTTP/1.1 200 OK\r\nDate: Fri, 25 D"..., 125) = 125 <0.000023>
3380686 17:40:03.365575 close(4<socket:[293506978]>) = 0 <0.000025>
```

路子一模一样：收连接，读请求，只读打开文件，读出 9 字节，再读一次得到 0 确认到底，关文件，发 125 字节应答，关连接。

请你留意一件很有意思的事：写磁盘文件调的是 write，发网络应答调的也是 write。为什么同一个 1 号系统调用能干两件完全不同的事？

回头看刚才 `vfs_write` 的最后几行，那里按这个描述符背后挂着的对象分叉：磁盘文件拐进文件系统的写函数，网络连接拐进 TCP 的发送函数。我们在补充实验里抓到的调用栈正好印证它，从下往上读，两边在 `vfs_write` 处分开：

```text
写磁盘文件（ext4）                写网络连接（TCP）
ext4_file_write_iter              tcp_sendmsg
vfs_write                         sock_write_iter
ksys_write                        vfs_write
do_syscall_64                     ksys_write
entry_SYSCALL_64_after_hwframe    do_syscall_64
                                  entry_SYSCALL_64_after_hwframe
```

后两课我们会分别沿着这两条岔路走到底。

我们再连发 100 次 POST 和 100 次 GET，用 `strace -c` 汇总次数，只看和业务有关的几行：

```console
% time     seconds  usecs/call     calls    errors syscall
------ ----------- ----------- --------- --------- ----------------
...
  2.21    0.006777           6       990       390 read
  1.44    0.004415          11       400       200 accept4
  1.06    0.003248           8       400           write
  0.85    0.002604           6       400           close
  0.54    0.001640           8       200           openat
```

账目都能对上：200 次请求对应 200 次 openat；400 次 write 是 100 次 POST 各写 3 次加上 100 次 GET 各写 1 次；400 次 accept4 里有 200 次出错，是每次领完连接再多问一句有没有下一个；排在第一行的 read 有 390 次出错也是同样原因，Go 运行时把网络连接设成非阻塞模式，每次读完当前数据后再试一次，内核会回一个「暂时没新数据（EAGAIN）」，并不是程序出了故障。

记住一个排障常识：strace 的次数是准的，但时间不能算数。它每次调用进出门都要把目标进程暂停两次，测出的耗时严重偏高，也别在繁忙的线上服务上长时间挂它。

## 敲一次门要多久，为什么问时间能不敲门

既然 strace 的时间不算数，敲一次内核的门到底有多贵？

先看一个反直觉的小实验。服务端打日志、算超时，每秒可能问几十万次现在几点了。我们写一个 `clock5.c`，前 3 次调标准库的 `clock_gettime`，后 3 次故意绕过库优化、强制发起系统调用：

```c
// 用两种方式各读 3 次时间，配合 strace 看哪种真的进了内核
#include <stdio.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>
int main(void) {
    struct timespec t;
    write(1, "vdso:\n", 6);
    for (int i = 0; i < 3; i++) clock_gettime(CLOCK_MONOTONIC, &t);
    write(1, "syscall:\n", 9);
    for (int i = 0; i < 3; i++) syscall(SYS_clock_gettime, CLOCK_MONOTONIC, &t);
}
```

编译运行，用 strace 看它到底进了几次内核：

```console
$ strace ./clock5
...
write(1, "vdso:\n", 6)                  = 6
write(1, "syscall:\n", 9)               = 9
clock_gettime(CLOCK_MONOTONIC, {tv_sec=2500166, tv_nsec=104774592}) = 0
clock_gettime(CLOCK_MONOTONIC, {tv_sec=2500166, tv_nsec=104802563}) = 0
clock_gettime(CLOCK_MONOTONIC, {tv_sec=2500166, tv_nsec=104829561}) = 0
```

看 `vdso:` 和 `syscall:` 之间，一行系统调用都没有。前 3 次成功拿到了时间，却一次也没进内核。

这怎么做到的？

内核在启动每个进程时，都会悄悄把一小段代码和一小块只读数据直接映射进进程的地址空间里，在 `/proc/<pid>/maps` 里可以看到它们叫 `[vdso]` 和 `[vvar]`。这套机制叫 vDSO。

每次系统时钟跳动，内核把最新的基准时间写进只读的 `[vvar]`。程序问时间时，直接跑 `[vdso]` 里的代码，读出基准时间，再加上 CPU 自带的计时器，现场把当前时间算出来。整个过程留在用户态，一次门也不用敲。

当然，vDSO 只管得了极少数只读、无安全风险、又极高频的请求，比如查时间和查当前 CPU。读写文件、收发网络依然必须进内核。

现在把几种操作放在同一把尺子上量。基准程序绑在单个 CPU 上，每项连跑数百万次取最快的一轮，同时记下进程被换下 CPU 多少次。表里有几个先交代半句：`/dev/null` 是写进去直接丢掉的空设备；`pread` 是按指定位置读文件；页缓存是内核在内存里替磁盘留的一层缓存（下一课细讲）；管道是内核里一头写、另一头读的进程间通道，没数据可读时读的一方会睡过去，正好用来观察进程切换：

```console
普通函数调用                           3.8 ns   切换进程 1 次 / 250000000 次调用
clock_gettime（经 vDSO，不进内核）      38.7 ns   切换进程 4 次 / 50000000 次调用
clock_gettime（强制进内核）         981.4 ns   切换进程 7 次 / 15000000 次调用
getppid                                    934.7 ns   切换进程 4 次 / 15000000 次调用
write 1 字节到 /dev/null                985.4 ns   切换进程 4 次 / 15000000 次调用
pread 4 KiB，数据已在页缓存       1253.9 ns   切换进程 1 次 / 5000000 次调用
两个进程经管道来回一趟         8725.7 ns   切换进程 500002 次 / 500000 次调用
```

先看时间。普通函数不到 4 纳秒，vDSO 约 39 纳秒；一旦跨门进内核，哪怕什么正事都不干，只问一句父亲的编号是多少，也要花将近 1000 纳秒，也就是 1 微秒，比普通函数慢了两百多倍。

为什么什么都没干，光进出门就要花 1 微秒？

2018 年硬件曝出了 Meltdown 和 Spectre 漏洞。为了防用户程序借硬件推测偷看内核内存，Linux 加了页表隔离等防护，每次进出内核都要多切一次页表、多刷硬件状态。我们在同机虚拟机里关掉防护重跑了一遍：

| 操作 | 安全防护开启 | 关闭防护 |
| --- | --- | --- |
| getppid | 1056.0 ns | 162.5 ns |
| write 1 字节到 /dev/null | 1147.4 ns | 217.2 ns |
| clock\_gettime 强制进内核 | 1113.0 ns | 218.4 ns |
| clock\_gettime 经 vDSO | 48.8 ns | 46.1 ns |
| 两个进程经管道来回一趟 | 9814.3 ns | 8020.6 ns |

关掉防护后，进出一次内核从 1056 纳秒跌到了 162 纳秒，少了八成；而 vDSO 几乎纹丝不动，反证它根本没进内核。更新一代的 CPU 在硬件里修掉了部分漏洞，所以记住这个量级就行：一次最简系统调用大约几百纳秒到一微秒，取决于 CPU 和防护。

再看右边「切换进程」那一列，它能澄清一个最常被说混的概念。

1500 万次 `getppid` 进出内核 1500 万次，进程却只被换下 4 次。而最后一行两个进程经管道来回传 1 字节，50 万趟换下 CPU 500002 次，单趟跳到 8.7 微秒。

<strong>系统调用本身只是模式切换，不是换进程的上下文切换。</strong>

模式切换时，占着 CPU 的始终是同一个进程，编号没变，只是特权级切到 0、借用它的内核栈办完事就退回 3。上下文切换则是调度器把甲进程换下、把乙进程换上，要换页表、换整套寄存器和内核栈，高速缓存也跟着冷掉，代价重得多。只有等资源的调用，比如读空管道、等网络包，才会让进程睡过去并触发上下文切换。

## 死循环为什么霸占不了 CPU

既然普通程序跑在 3 级，只有自己执行 `syscall` 才会把控制权交给内核，那如果我写一个纯计算的死循环，一次系统调用都不发，是不是就能把这颗 CPU 永远占死？

先猜一下：写一个只做加法的程序，绑在单个 CPU 上跑 2 秒，期间一次系统调用都不发。这 2 秒里，内核能把 CPU 拿回去吗？

1. 不能，只能等它自己发系统调用
2. 能，硬件时钟会定时打断 CPU，把控制权交回内核
3. 不能，只能等管理员在别的 CPU 上把它杀掉

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

CPU 上有硬件时钟，每隔一小段时间就会发一次硬件中断，不需要程序配合。内核趁这次打断检查是不是该换人，到点就把死循环换下去。

</details>

写一个 `spin.c` 实测，用 CPU 计数器算够 2 秒的纯加法，一次系统调用都不发：

```c
// 一次系统调用都不发起，纯计算约 2 秒，看内核能不能自己把 CPU 拿回去
#include <stdint.h>
#include <x86intrin.h>
#include <stdlib.h>
int main(int c, char **v) { uint64_t end = __rdtsc() + strtoull(v[1], 0, 10); volatile uint64_t x = 0; while (__rdtsc() < end) x++; }
```

绑在 22 号 CPU 上跑完，读取它 `/proc/PID/status` 里的切换记录和 `/proc/interrupts` 里 22 号 CPU 的本地时钟中断计数：

```console
voluntary_ctxt_switches:	0
nonvoluntary_ctxt_switches:	3
CPU 22 上的本地时钟中断：3027370919 -> 3027372935，约 2 秒内增加 2016
CONFIG_HZ: CONFIG_HZ=1000
```

主动让出 CPU 的次数是 0，但它还是被强行换下了 3 次。

靠的是下面两行。这台机器的内核配置是每秒 1000 次时钟滴答，2 秒里 22 号 CPU 收到了 2016 次本地时钟中断。每滴答一次，硬件就硬生生打断正在跑的加法，把 CPU 拉进内核态。时钟处理函数看一眼当前进程是不是跑够了时间，该换人就打个记号，等中断准备返回用户态时，内核顺手调用调度器把它换下去。

现在，CPU 从用户态进内核态的全部三条路就齐了：

- 系统调用：程序主动敲门，办完回到下一条指令。
- 异常：当前指令出了问题被迫进内核，比如开头越界读内核地址、或者第一课写时复制碰到只读页。能修就修好重跑，修不了发信号。
- 硬件中断：外部设备主动打断，和程序眼下在跑什么无关，比如时钟滴答、网卡收到包。

三条路进的是同一个内核，只是门牌和缘由不同。

## 所有容器，共用这一扇门

最后回到整门课的主线。第一课提过，容器会给进程换一套编号、换一个根目录，后面还会看到它换掉主机名和网络。那容器里的进程，是不是也有自己的一张系统调用表？

我们用 `unshare`（一个让进程脱离原共享空间的命令，第二部分会细拆）把主机名、进程编号、挂载和网络全部隔离成新空间，在外面和里面各看一眼 `uname -r`（内核版本），再从 `/proc/kallsyms` 数一下内核里的系统调用入口数：

```console
外面：5.14.0-570.25.1.el9_6.x86_64
里面：inside 5.14.0-570.25.1.el9_6.x86_64
内核里的系统调用入口数：437
```

里面主机名换成了 inside，内核版本一字不差。因为机器上从头到尾只有一个内核。

<strong>所有容器和宿主机共用同一个内核，也共用同一张系统调用表。</strong>

容器跑得快、省内存，靠的就是这一条：容器里的 notes 发出 write，一条 `syscall` 直接进宿主机内核，中间没有模拟硬件，也没有第二个操作系统。

容器的软肋也在同一扇门上。这四百多个入口是所有容器共享的攻击面，只要其中某一个在内核里有漏洞，容器里的程序就有机会借它打穿隔离，拿到宿主机控制权。

后面讲容器安全时，你会看到两个办法：一是用 seccomp 把业务用不到的系统调用先封掉；二是碰到完全不可信的代码，用 gVisor 在用户态截获系统调用，或者干脆像 Kata 那样套一台轻量虚拟机。它们对付的，全都是这扇共同的门。

下面这张图把正常调用、传错 `fd=99` 和不进内核的 vDSO 三条路径放在一起：先点「下一步」走完正常 `write`，再切换上方另外两种情形，对照是否跨越用户态与内核态边界以及耗时差异。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/syscall)

## 总结

CPU 用硬件特权级把普通程序按在 3 级用户态，内核跑在 0 级内核态；程序想办事，只能把编号和参数放进寄存器，用 `syscall` 敲开内核唯一入口，查表办完再把结果放回 `rax`。

内核从不相信用户递进来的参数，失败时返回负数，再由 C 库翻译成 -1 和 errno。极高频的查时间靠 vDSO 留在用户态；敲一次门大约几百纳秒到一微秒，它只是模式切换，不是换进程的上下文切换；除了系统调用，异常和硬件中断也能把 CPU 拉回内核。所有容器都共用这一扇门。

回头看 notes 处理请求的记录，它敲门最多的是打开、读、写、关闭文件。我们只传进去一个简短的名字 notes.txt，它是怎样变成磁盘上那一串字节的，文件系统又是怎样拼成一棵树的？下一课，我们就来看文件、目录树与挂载。

## 换个地方想一想

同事用 strace -T 跟踪一个繁忙的 Go 服务，发现一次 write 后面显示 0.000040 秒（40 微秒），同时看到系统调用总数很高。他得出两个结论：一次系统调用本身要花 40 微秒，而且服务每秒发生了大量上下文切换。对吗？

1. 都对，strace -T 测的就是真实耗时，进内核就会发生上下文切换
2. 前错后对，strace 会拖慢调用，但每次系统调用都会触发上下文切换
3. 前对后错，40 微秒是正常耗时，但系统调用只是模式切换
4. 都错，strace 每次暂停进程两次导致耗时虚高（真实量级约几百纳秒到一微秒），而且系统调用只是模式切换，只有等待让出 CPU 时才发生上下文切换

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

strace 靠暂停目标进程读寄存器，测出的耗时混入了大量追踪开销；系统调用本身只是同一进程切换特权级的模式切换，并不换进程，只有阻塞等待或被抢占时才发生上下文切换。

</details>

## 来源

2026-12-25 实测。主会话（17:40–17:41）为物理机 RHEL 9.6、内核 5.14.0-570.25.1.el9\_6、Xeon Gold 6130、strace 6.12、gcc 11.5，notes 工作目录路径已改短为 /tmp/notes，其余数字与原记录一致；补充会话（18:03–18:05）为同机虚拟机 RHEL 9.6、内核 5.14.0-570.17.1.el9\_6，用于安全防护耗时对比与 write 调用栈。源码引自 Linux v5.14。

- [arch/x86/entry/entry\_64.S（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/arch/x86/entry/entry_64.S>)：syscall 入口、内核栈切换与保存 pt\_regs
- [arch/x86/entry/common.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/arch/x86/entry/common.c>)：do\_syscall\_x64 查 sys\_call\_table 分发
- [arch/x86/kernel/cpu/common.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/arch/x86/kernel/cpu/common.c>)：开机设置 syscall 固定入口地址
- [fs/read\_write.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/fs/read_write.c>)：vfs\_write 的权限、access\_ok 检查与按类型分流
- [lib/vdso/gettimeofday.c（v5.14）](<https://github.com/torvalds/linux/blob/v5.14/lib/vdso/gettimeofday.c>)：vDSO 在用户态计算时间
- [syscalls(2) — Linux manual page](<https://man7.org/linux/man-pages/man2/syscalls.2.html>)：Linux 系统调用清单与返回规则
- [vdso(7) — Linux manual page](<https://man7.org/linux/man-pages/man7/vdso.7.html>)：vDSO 的工作原理与提供的函数

上一篇：[程序与进程：按下回车以后发生了什么](process-birth.md) · 下一篇：[文件、目录树与挂载：名字怎样变成磁盘上的字节](files-mounts.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
