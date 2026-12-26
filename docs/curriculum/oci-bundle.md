# 运行标准：一个目录加一份 config.json，谁来跑都一样

<a id="怎样组装一个-oci-bundle"></a>
<a id="步骤-1准备程序"></a>
<a id="步骤-2写入配置"></a>
<a id="步骤-3拆开隔离项"></a>
<a id="步骤-4核对输入"></a>
<a id="步骤-5创建并读回"></a>
<a id="步骤-6启动并收尾"></a>
<a id="配置怎样落到内核"></a>
<a id="rootfs-的最小依赖"></a>
<a id="同一个文件为什么先能改后来只能读"></a>

第三部分 从手工到标准

手工写的 box 把要求写死在代码里，换一个容器就得重新编译。这一课把这些要求搬进一份公开格式的文件，从最小的一份写起，一项一项加回去，看它怎样描述出一个完整的容器。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/oci-bundle) · 约 20 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课，我们把 notes 的根目录变成了镜像，拉到哪台机器都能解开挂好。镜像的配置里也写着，该运行 `notes`，工作目录是 `/data`。

可是离真正跑起来，还差着一大截。我们的 `box` 除了运行程序，还要决定给它哪几类 Namespace，内存上限多少，留下哪些能力。这些要求全写在 C 代码里，想把上限从 50 MB 改成 100 MB，就得改代码，重新编译。

更麻烦的是，每个写容器工具的人都会遇到同样的问题。假如每家各定一套写法，那上层的软件想换一个底层工具，就得把自己重写一遍。

所以我们需要把「要什么样的容器」从程序里拿出来，单独写成一份文件，而且大家用同一种格式。这一课就来看这份文件长什么样。

## 一次捐献，和两份标准

这份格式的来历，三言两语就能说完。

早年间，Docker 是一个大而全的程序：造镜像、存镜像、管网络，直到最后调用 `clone` 把容器启动起来，都由它自己做。它太流行了，别人想做同类产品，几乎只能照着它的行为来猜。

2015 年，Docker 和另外几家公司成立了一个中立的组织，叫 OCI，全称是 Open Container Initiative。Docker 把自己最底下负责启动容器的那一段代码拆出来，捐给了它，这就是 runc。

之后，大家照着已有的做法写成了两份标准。上一课见到的镜像格式是其中之一。另一份叫运行时规范，规定的是：给你一个目录，你要怎样把它变成一个运行中的容器。

照着这份规范把容器启动起来的程序，叫作运行时。runc 是其中一个，也是使用最广的一个。

## 从最小的一份写起

运行时规范要求的输入很简单，就是一个目录，里面放两样东西：容器的根目录，和一份名叫 `config.json` 的文件。这样的目录叫作 bundle，意思是「捆在一起的一包」。

下面的操作都在 `/srv` 目录里做。根目录是现成的，把上一课准备的快照挂进来就行：

```console
$ mkdir -p bundle/rootfs; ctr snapshots prepare notes-a sha256:3d3470490fad...; eval "$(ctr snapshots mounts bundle/rootfs notes-a)"; ls -C bundle/rootfs
bin  etc   lib	  mnt  proc  run   srv	tmp  var
dev  home  media  opt  root  sbin  sys	usr
```

`prepare` 和 `mounts` 上一课都用过，一个开出空的上层，一个打印出挂载命令。外面的 `eval` 把打印出来的命令真正执行一遍。

`config.json` 我们自己动手写。先写一份尽量短的，只提最基本的要求：

```console
$ ls -C bundle; cat bundle/config.json
config.json  rootfs
{
  "ociVersion": "1.2.1",
  "root": { "path": "rootfs" },
  "mounts": [
    { "destination": "/proc", "type": "proc", "source": "proc" }
  ],
  "process": {
    "cwd": "/",
    "env": [ "PATH=/usr/bin:/bin" ],
    "args": [ "sh", "-c", "ps; hostname; grep CapEff /proc/self/status" ]
  },
  "linux": {
    "namespaces": [ { "type": "mount" }, { "type": "pid" } ]
  }
}
```

几乎每一项你都认得。`root` 说根目录在哪里，`mounts` 说进去以后要挂什么，`process` 说最后运行哪条命令、在哪个目录、带哪些环境变量，`namespaces` 列出要新建的空间，这里只要了挂载和 PID 两类。

要运行的是一小段脚本，它看三样东西：有哪些进程，主机名是什么，手里有哪些能力。`CapEff` 是现在真正生效的能力，一位代表一份，讲能力那一课读过它。

先猜一下：这份文件里没有写主机名，也没有写要留下哪些能力。脚本会打印出什么？

1. 运行时会补上安全的默认值：一个随机的主机名，一份削减过的能力
2. 文件不完整，运行时拒绝启动
3. 没写的就不做：主机名还是宿主机的，能力也一份没少

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

运行时只照着文件办事。没有要求新的主机名空间，它就不建；没有写能力名单，它就不动。所谓「默认的安全设置」，都是上层软件替你写进文件里的。

</details>

```console
$ runc run --bundle bundle notes-a
PID   USER     TIME  COMMAND
    1 root      0:00 sh -c ps; hostname; grep CapEff /proc/self/status
    7 root      0:00 ps
node-1
CapEff:	000001ffffffffff
```

`runc run` 后面跟着 bundle 的位置和容器的名字。

看结果。`ps` 只看到自己这边的两个进程，说明 PID 空间确实是新的。（`ps` 的编号从 1 直接跳到 7，因为中间几个号在启动过程中被 runc 自己用掉了，下一课会看到它们。）

而主机名打印的是 `node-1`，正是宿主机的名字。能力那一行更要留意，全部 41 位都是 1，和宿主机上的 root 一模一样。

<strong>`config.json` 是一份完整的要求，写了什么就做什么，没写的不会有人替你补上。</strong> 直接使用 runc 的时候，请你记住这一点。

## 一项一项加回去

现在把 `box` 里有、这里还缺的几样加上。改 JSON 用 `jq` 比较方便，下面这段脚本的每一行，都是在往刚才那份文件里添一项：

```console
$ cat add.jq; jq -f add.jq bundle/config.json > x; mv x bundle/config.json
.hostname = "notes-a"
| .linux.namespaces += [ {"type": "uts"}, {"type": "ipc"}, {"type": "cgroup"} ]
| .linux.resources = {
    "memory": { "limit": 52428800 },
    "cpu":    { "quota": 50000, "period": 100000 },
    "pids":   { "limit": 100 }
  }
| ["CAP_CHOWN", "CAP_KILL", "CAP_NET_BIND_SERVICE"] as $keep
| .process.capabilities = { "bounding": $keep, "effective": $keep, "permitted": $keep }
| .process.noNewPrivileges = true
```

依次是：主机名和另外三类空间；内存 50 MB、CPU 每 100 毫秒用 50 毫秒、最多 100 个任务，和 `box` 一样；能力只留三份，写进三个集合，并且禁止以后再提权。

还是同一段脚本，再跑一次：

```console
$ runc run --bundle bundle notes-a
PID   USER     TIME  COMMAND
    1 root      0:00 sh -c ps; hostname; grep CapEff /proc/self/status
    7 root      0:00 ps
notes-a
CapEff:	0000000000000421
```

主机名变了，能力从 41 份变成了 3 份。十六进制的 421 换成二进制，正好是第 0、5、10 位为 1，对应改文件主人、发信号、监听小端口这三份能力。

前一次和这一次之间，程序一行没改，也没有重新编译，换的只是一份文本。以后想把上限从 50 MB 改成 100 MB，改一个数字就行，开头那个麻烦已经解决了一半。

最后换成真正的 notes。命令、环境变量、工作目录，照抄镜像配置里的值：

```console
$ jq '.process.args = ["notes"] | .process.env += ["NOTES_DIR=/data"] | .process.cwd = "/data"' bundle/config.json > x; mv x bundle/config.json
$ runc run -d --bundle bundle notes-a > notes.log 2>&1; sleep .3; cat notes.log
2026/12/25 15:04:13 notes v2: pid=1 host=notes-a, listening on :8080
$ curl -d "buy milk" localhost:8080; curl localhost:8080; cat bundle/rootfs/data/notes.txt
# my notes
buy milk
buy milk
$ cd /sys/fs/cgroup/notes-a; cat memory.max cpu.max pids.max cgroup.procs; cd /srv
52428800
50000 100000
100
252
```

`-d` 让容器在后台运行，输出重定向到 `notes.log`。

`curl` 读回来的第一行是标题，来自镜像里那个 9 字节的文件。写进去的 `buy milk`，在宿主机的 `bundle/rootfs/data` 里也能看到。最后四行说明，runc 建了一个叫 `notes-a` 的 cgroup，三个上限都写了进去，notes 在宿主机上的编号是 252。

我们没有要求网络空间，所以在宿主机上可以直接用 `localhost` 访问它，这一点和 `box` 也相同。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/oci-bundle)

## 和 box 的九步逐项对照

`box` 的九个步骤，现在都能在文件里找到位置。放在一起看，你会更清楚哪些归这份文件管，哪些不归：

| box 里的步骤 | 在 config.json 里 | 说明 |
| --- | --- | --- |
| ① 等在起跑线 | 没有 | 这是启动的次序，由运行时自己安排 |
| ② cgroup 空间与上限 | `linux.namespaces`、`linux.resources` | 写要求，不写怎么做 |
| ③ 主机名 | `hostname` | 需要同时要一个 uts 空间 |
| ④ 挂载改成私有 | `linux.rootfsPropagation` | 不写时 runc 改成从属，里面的改动同样传不到外面 |
| ⑤ 叠出根目录 | 没有 | 规范假定根目录已经准备好，由调用它的人负责 |
| ⑥ 挂 `/proc`、造设备 | `mounts` | 常用的设备文件由运行时补上 |
| ⑦ 换根 | `root` | 只写路径 |
| ⑧ 收走能力 | `process.capabilities`、`process.noNewPrivileges` | 不写就不收 |
| ⑨ exec | `process.args`、`env`、`cwd` | 照抄镜像的配置 |

有两处空白值得你停一下。

第 ⑤ 步没有，说明运行时不认识镜像，也不知道什么叫层。它只认一个已经能用的目录，这个目录是用 OverlayFS 叠的，还是整份复制的，它都不关心。上一课和这一课的分界线，就画在这里。

第 ① 步也没有，因为文件里写的只是「要成为什么样子」。先做哪件，后做哪件，父子进程怎样互相等待，全部留给运行时去解决，这是下一课的内容。

`box` 没做到的几件事，这里也有了位置。先停掉刚才的 notes-a，把写好的配置改名存成 `mine.json`，再让 `runc spec` 生成一份模板。模板有 172 行，里面多了这样两张名单：

```console
$ runc kill notes-a TERM; sleep .3; runc delete notes-a
$ cd bundle; mv config.json mine.json; runc spec; wc -l config.json; jq -c ".linux.maskedPaths, .linux.readonlyPaths" config.json; cd ..
172 config.json
["/proc/acpi","/proc/asound","/proc/kcore","/proc/keys","/proc/latency_stats","/proc/timer_list","/proc/timer_stats","/proc/sched_debug","/sys/firmware","/proc/scsi"]
["/proc/bus","/proc/fs","/proc/irq","/proc/sys","/proc/sysrq-trigger"]
```

上一部分留过一个隐患：`/proc/sys` 里有些内核开关只看写的人是不是 0 号，容器里的 root 也能改到整台机器。第二张名单就是来堵它的，列在里面的路径会变成只读。第一张名单上的则整个遮住，读不到内容。

模板里要运行的命令是一个交互的 `sh`。我关掉交互用的终端，把命令换成一段三行的检查脚本：从挂载表里挑出和这两个目录有关的行；读 `/proc/kcore` 的第一个字节；写一个内核开关。

```console
$ cat probe.sh
grep -E " /(proc|sys)" /proc/self/mountinfo | cut -d" " -f4-6
head -c1 /proc/kcore | wc -c
echo 1 > /proc/sys/vm/compact_memory
$ jq --arg s "$(cat probe.sh)" '.process.terminal = false | .process.args = ["sh", "-c", $s]' bundle/config.json > x; mv x bundle/config.json
$ runc run --bundle bundle notes-a
/ /proc rw,relatime
...
/sys /proc/sys ro,relatime
/sysrq-trigger /proc/sysrq-trigger ro,relatime
...
/null /proc/kcore rw,nosuid
...
0
sh: can't create /proc/sys/vm/compact_memory: Read-only file system
```

名单怎样起作用，你应该看得懂，仍是绑定挂载。`/proc/sys` 被重新挂成了 `ro`，只读，所以写入失败。`/proc/kcore` 本来能读到整台机器的内存，现在上面盖着一个空设备 `null`，一个字节也读不出来，于是 `wc` 数到 0。

上一部分还列过两个缺口，设备没有限制，系统调用没有过滤。它们在规范里也都有自己的一段。模板已经写上了「默认不许碰任何设备」，再由运行时放行几个常用的。系统调用的过滤规则写在 `seccomp` 一段，模板里没有带，因为该放行哪些要看程序，这份名单一般由 containerd 或 Docker 来配。

## 这份文件平时由谁来写

你在生产环境里大概从来没有写过 `config.json`，那它是哪来的？

是上层软件替你生成的。我们让 containerd 从镜像直接启动一个，再去看它写了什么：

```console
$ ctr run -d --net-host --memory-limit 52428800 --cpu-quota 50000 registry.lab:5000/notes:v2 n1
$ cd /run/containerd/io.containerd.runtime.v2.task/default/n1; ls -C
address      init.pid  log.json      rootfs   shim-binary-path
config.json  log       options.json  runtime  work
$ jq -c ".process.args, .process.env, .process.cwd" config.json
["notes"]
["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin","NOTES_DIR=/data","HOSTNAME=node-1"]
"/data"
$ jq -c ".process.capabilities.bounding" config.json; jq ".process.capabilities.bounding | length" config.json
["CAP_CHOWN","CAP_DAC_OVERRIDE","CAP_FSETID","CAP_FOWNER","CAP_MKNOD","CAP_NET_RAW","CAP_SETGID","CAP_SETUID","CAP_SETFCAP","CAP_SETPCAP","CAP_NET_BIND_SERVICE","CAP_SYS_CHROOT","CAP_KILL","CAP_AUDIT_WRITE"]
14
$ jq -c ".linux.cgroupsPath, .linux.resources.memory, .linux.resources.cpu, .linux.namespaces" config.json; cd /srv
"/default/n1"
{"limit":52428800}
{"shares":1024,"quota":50000,"period":0}
[{"type":"pid"},{"type":"ipc"},{"type":"uts"},{"type":"mount"}]
$ cat /sys/fs/cgroup/default/n1/cpu.max /sys/fs/cgroup/default/n1/cpu.weight
50000 100000
100
```

`--net-host` 表示和宿主机共用网络。那个很长的目录，正是 containerd 为这个容器准备的 bundle，里面有 `rootfs`，也有 `config.json`，其余几个文件是它自己记账用的。

你可能会问，镜像里不是已经有一份配置了吗，为什么还要再来一份？

因为一份镜像会被启动很多次，每次的要求都不同。同一个 notes，在测试环境给 50 MB 就够，在线上要给 500 MB；这台机器上叫 notes-a，那台机器上叫 notes-b。会变的部分不能写死在镜像里，否则改一次上限就要重新构建一次。所以镜像的配置只管「这个程序平常怎么启动」，`config.json` 管的是「这一次、在这台机器上，怎么启动」。

现在看这份文件，它的内容有三个来源，我们一个一个认。

第一个来源是镜像。运行 `notes`、`NOTES_DIR=/data`、工作目录 `/data`，和上一课镜像配置里的一字不差。Dockerfile 里那几条没有产生层的指令，就是这样一路走到了进程身上。镜像规范里专门有一章，规定镜像配置的哪一项该转成运行时配置的哪一项。

第二个来源是你的要求。命令行里写的内存上限和 CPU 配额，原样进了 `resources`。因为写了 `--net-host`，空间列表里就没有 network 这一项。

`period` 是 0，表示我没有指定周期，runc 就按默认的 100 毫秒写，最后的 `cpu.max` 是 50000 比 100000。`shares` 是权重在 cgroup 旧版里的名字，1024 是默认值，runc 会把它换算成新版的 `cpu.weight`，正好是 100。

第三个来源是 containerd 自带的默认值。能力名单一共 14 份，正是 `box` 里手工抄写的那 14 份。所以你平时感受到的「容器默认比较安全」，功劳要记在这一层，runc 只是照单执行。

> 镜像和运行时参数都写了启动命令时，以你给的为准。Dockerfile 里还有一条 ENTRYPOINT，它和 CMD 会拼成一条完整的命令：前者放在前面，后者当作参数接在后面。Kubernetes 里的 `command` 和 `args` 分别用来替换这两部分。

## 换一个运行时，同一个目录照样能跑

标准好不好用，要看换一个实现还灵不灵。

crun 是另一个运行时，由别的团队用 C 语言写成，体积更小，启动更快一些。我删掉刚才的 n1，把存着的 `mine.json` 换回来，让 bundle 恢复成启动 notes 的样子，再原封不动地交给它：

```console
$ cp bundle/mine.json bundle/config.json
$ crun --version | head -1; crun run -d --bundle bundle notes-a > notes.log 2>&1; sleep .3; cat notes.log; curl localhost:8080; cat /sys/fs/cgroup/notes-a/memory.max
crun version 1.19.1
2026/12/25 15:04:15 notes v2: pid=1 host=notes-a, listening on :8080
# my notes
buy milk
52428800
```

连命令的写法都没变，只换了程序的名字，主机名、上限、之前写下的那条笔记，全都一样。

这带来的好处很实在。还有一些运行时走得更远：gVisor 在容器和内核之间加了一层自己写的内核，Kata Containers 干脆给每个容器配一台很小的虚拟机。它们隔离得更严，代价是更慢、更占内存。因为都认同一份 `config.json`，上面的 containerd 几乎不用改，就能按需要选用其中一个。

<strong>OCI 标准真正的价值，是让造镜像的、管容器的、最后启动进程的，可以各自更换而互不牵连。</strong>

## 留给别人插手的地方

还剩一个问题。规范不可能预见所有需求，比如给容器接网线这件事，每家的网络都不一样，`config.json` 里就没有写该怎么接。

于是规范留了几个口子，叫 hook，中文是钩子。你在文件里登记一个程序，运行时走到规定的时刻，就把它叫起来，并把容器当前的情况从标准输入交给它。

我们登记一个最简单的，它只把收到的东西存下来。先停掉 crun 起的那个，再用 runc 重新启动：

```console
$ crun kill notes-a TERM; sleep .3; crun delete notes-a
$ cat hook.sh
#!/bin/sh
jq . > /srv/hook.out
$ jq '.hooks = { "createRuntime": [ { "path": "/srv/hook.sh" } ] }' bundle/config.json > x; mv x bundle/config.json; runc run -d --bundle bundle notes-a > notes.log 2>&1; cat hook.out
{
  "ociVersion": "1.2.1",
  "id": "notes-a",
  "status": "creating",
  "pid": 495,
  "bundle": "/srv/bundle"
}
```

`createRuntime` 是这个口子的名字，它的时刻是：各类 Namespace 已经建好，根目录还没有换，程序更没有开始运行。

拿到的信息里，最有用的是 `pid`。有了它，就能通过 `/proc/495/ns` 找到容器的每一张入场券，进到它的网络空间里去，装上网卡，配好地址。等程序醒来，网络已经通了。

这又是那个熟悉的空档，在 fork 之后、exec 之前。只是现在，规范把它正式开放给了外人。

## 总结

`box` 里写死的那些要求，都可以搬进一份公开格式的文件。

一个 bundle，就是一个根目录加一份 `config.json`。根目录从镜像来，`config.json` 由镜像的配置、你的要求、上层软件的默认值合在一起生成。运行时照着它办事，写了的一项不落，没写的一项不添。

有了这份标准，runc 可以换成 crun，也可以换成一台小虚拟机，上层软件不用跟着改。

不过，这份文件只说了「要成为什么样子」，没有说怎样变成那个样子。手工做 `box` 时我们已经领教过，次序错一步就会失败，还要让父子两个进程互相等待。

那么 runc 是按什么次序做的？hook 里那个 `status` 为什么叫 `creating`，难道创建和运行还是两回事？下一课，我们把 `runc run` 这一条命令拆成两半，让容器停在中间，进去看个究竟。

## 换个地方想一想

你用 `runc spec` 生成模板，删掉了 `process.capabilities` 这一整段，想着「不写就是不给」。运行起来以后，容器里的进程有哪些能力？

1. 一份也没有
2. 和启动它的 root 一样，全部都在
3. 14 份，这是容器的默认值

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

没写就是没有要求，运行时不会去动它，进程就保留了启动者的全部能力，正好和本意相反。想要一份都不给，应该写上这一段，把几个集合都写成空的。14 份那个名单来自 containerd、Docker 这样的上层软件，直接用 runc 时没有人替你填。

</details>

## 关联实测

- [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)：只运行随附的可信静态程序。实验未配置 seccomp 或 user namespace，也未验收不可信负载的安全边界。exitCode=0 来自程序打印，未另采集 wait 退出码。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

2026-12-25 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，runc 1.3.3、crun 1.19.1、containerd 1.7.29。规范条文引自 runtime-spec v1.2.1 与 image-spec v1.1.1。

- [OCI Runtime Specification：Filesystem Bundle](<https://github.com/opencontainers/runtime-spec/blob/v1.2.1/bundle.md>)：bundle 由 config.json 和根目录组成
- [OCI Runtime Specification：Configuration](<https://github.com/opencontainers/runtime-spec/blob/v1.2.1/config.md>)：process、mounts、hooks 各字段与执行时刻
- [OCI Runtime Specification：Linux Configuration](<https://github.com/opencontainers/runtime-spec/blob/v1.2.1/config-linux.md>)：namespaces、resources、maskedPaths、readonlyPaths
- [OCI Image Specification：Conversion](<https://github.com/opencontainers/image-spec/blob/v1.1.1/conversion.md>)：镜像配置怎样转成运行时配置
- [About the Open Container Initiative](<https://opencontainers.org/about/overview/>)：OCI 成立的时间与 Docker 捐出 runc
- [crun](<https://github.com/containers/crun>)：另一个遵守同一规范的运行时

上一篇：[镜像：把整个根目录变成别人能用的一份文件](image-snapshot.md) · 下一篇：[runc 的一生：创建和启动，为什么是两件事](runc-life.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
