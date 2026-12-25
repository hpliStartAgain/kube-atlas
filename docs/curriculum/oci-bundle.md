<a id="怎样组装一个-oci-bundle"></a>

# 没有镜像，只有一个程序，能让 runc 跑起来吗？

不做镜像。把一个静态程序放进 rootfs，再把入口、挂载、命名空间和资源上限一项项写进 config.json。

## 本课问题

手上只有一个可执行文件，要让 runc 在隔离环境里启动它，还得准备哪些文件、写哪些配置？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/oci-bundle) · 约 28 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1准备程序"></a>

## 步骤 1：先把静态程序放进去

这次不碰镜像下载、动态链接器和交互终端，好看清一个程序启动到底需要什么。

### 操作

```bash
set -eu
# 只在可丢弃 Linux 的 root shell 中，位于 Linux 实验包目录执行。
test "$(id -u)" -eq 0
test -f /sys/fs/cgroup/cgroup.controllers
python3 - <<'CHECK'
from pathlib import Path
assert {'cpu','memory','pids'} <= set(Path('/sys/fs/cgroup/cgroup.subtree_control').read_text().split())
CHECK
runc --version
WORK=$(mktemp -d /tmp/atlas-bundle.XXXXXXXX)
export WORK
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -o "$WORK/lab-init" lab-init.go
mkdir -p "$WORK/bundle/rootfs/proc" "$WORK/bundle/rootfs/dev" "$WORK/state"
install -m 0555 "$WORK/lab-init" "$WORK/bundle/rootfs/lab-init"
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：rootfs/ 下只有 lab-init、proc/、dev/；静态程序不要求 /bin/sh。
```

rootfs 下只有 lab-init、proc/ 和 dev/ 三样，连 /bin/sh 都没有。静态程序不需要它。

rootfs 用不着装一整套发行版，但程序要用的文件一样都不能少。脚本要解释器，动态 ELF 要动态链接器，运行时依赖也得能从新根找到。直接把宿主的 /bin/echo 拷进来，文件明明在，也可能因为缺 ELF 解释器报 ENOENT。本例用静态程序，就是为了把这些依赖都省掉。

</details>

<a id="步骤-2写入配置"></a>

## 步骤 2：入口和根目录，分别写在哪

先看配置怎么分别指定程序入口和文件系统的根，后面才判断得了路径是在哪一边解析的。

### 先预测

只把 root.path 改成 missing-rootfs，/lab-init 还留在原来的 rootfs 里。执行 create 会怎样？

1. create 能成功，到 start 才去解析根目录
2. create 会失败，准备不出要用的根目录
3. create 沿用旧根，访问文件时才出错

### 操作

```bash
python3 - <<'CONFIG'
import json,os,pathlib,secrets
w=pathlib.Path(os.environ['WORK'])
c={
 'ociVersion':'1.2.0',
 'root':{'path':'rootfs','readonly':True},
 'hostname':'atlas-container',
 'process':{'terminal':False,'user':{'uid':65534,'gid':65534},
   'args':['/lab-init'],'env':['PATH=/'],'cwd':'/',
   'noNewPrivileges':True,
   'capabilities':{k:[] for k in ['bounding','effective','inheritable','permitted','ambient']},
   'rlimits':[{'type':'RLIMIT_NOFILE','hard':64,'soft':64}]},
 'mounts':[
   {'destination':'/proc','type':'proc','source':'proc','options':['nosuid','nodev','noexec']},
   {'destination':'/dev','type':'tmpfs','source':'tmpfs','options':['nosuid','noexec','size=1m','mode=755']}],
 'linux':{'cgroupsPath':'/atlas-manual-'+secrets.token_hex(4),
   'resources':{'cpu':{'quota':100000,'period':100000},'memory':{'limit':134217728},'pids':{'limit':32}},
   'namespaces':[{'type':t} for t in ['pid','mount','uts','ipc','network','cgroup']],
   'rootfsPropagation':'private'}}
(w/'bundle/config.json').write_text(json.dumps(c,indent=2))
CONFIG
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：ociVersion=1.2.0；root.path=rootfs；process.args=["/lab-init"]；cwd=/；user=65534:65534。
```

root.path 写的是 rootfs，这是相对 bundle 目录的路径，在宿主这边解析。process.args 里的 /lab-init 则从容器的新根开始找。

这里写的是 OCI Runtime Specification 里的运行配置，没有镜像 manifest 也能跑。OCI Image Specification 管的是分发用的镜像，两份规范里的对象，别光看文件名就混着用。

答案：第 2 项。

运行时在 create 阶段就要用 root.path 准备根目录，目录不在，create 就过不去。

选「到 start 才解析」的，多半是把另一种情况套过来了。目录在、入口的依赖不齐，那确实可能拖到 start 才报错。排查时先分清是哪一步失败的。

</details>

<a id="步骤-3拆开隔离项"></a>

## 步骤 3：哪些字段改视角，哪些字段定预算

把字段一项项分开：哪些改变进程看到的东西，哪些规定资源预算，哪些负责准备挂载。

### 操作

```bash
python3 - <<'READ'
import json,os,pathlib
c=json.loads((pathlib.Path(os.environ["WORK"])/"bundle/config.json").read_text())
for k in ["namespaces","cgroupsPath","resources"]: print(k,c["linux"][k])
print("mounts",c["mounts"])
READ
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：namespaces 包含 pid/mount/uts/ipc/network/cgroup；mounts 含 proc 与 tmpfs；memory.limit=134217728；pids.limit=32。
```

namespaces 里有 pid、mount、uts、ipc、network、cgroup，mounts 里有 proc 和 tmpfs，资源上限是 memory.limit=134217728、pids.limit=32。

列了 network，不代表容器有了通向外面的业务接口；列了 mount，procfs 也还得正确挂上。cgroup namespace 改的是能看到的路径，资源限额要看 resources 和实际的 cgroup 层级。根目录只读，也不妨碍另挂一个可写的文件系统，本例的 /dev 就是 tmpfs。

</details>

<a id="步骤-4核对输入"></a>

## 步骤 4：启动前，先把输入查一遍

先查 JSON、入口文件和架构。后面真出了错，才分得清是配置写错了，还是内核能力不够。

### 操作

```bash
python3 -m json.tool "$WORK/bundle/config.json"
test -x "$WORK/bundle/rootfs/lab-init"
file "$WORK/bundle/rootfs/lab-init"
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：JSON 可解析；目标为 Linux amd64 静态可执行文件。
```

JSON 解析没问题，目标是 Linux amd64 的静态可执行文件。json.tool 通过只说明语法对，规范字段、执行权限、程序架构，还有内核允不允许这次的 namespace 和 cgroup 操作，都得另外看。

本例没配 Seccomp 和 user namespace，光有这几个命名空间，还谈不上适合跑不可信的程序。

</details>

<a id="步骤-5创建并读回"></a>

## 步骤 5：create 之后，读状态和限额

配置写好了，还要看运行时有没有把对象建出来、有没有把限额写进控制文件。

### 操作

```bash
runc --root "$WORK/state" create --bundle "$WORK/bundle" atlas-demo > "$WORK/init.log" 2> "$WORK/init.err"
runc --root "$WORK/state" state atlas-demo
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：status=created；cpu.max=100000 100000；memory.max=134217728；pids.max=32。
```

status=created，容器自己的 cgroup 里读到 cpu.max=100000 100000、memory.max=134217728、pids.max=32，和配置一项项对得上。memory 的单位是字节，CPU 的 quota 和 period 单位是微秒。

这时候入口程序还没执行。created 只说明对象建好了，回答不了应用能不能正常工作。

证据说明：Linux 实测节选，将 created 状态与容器自身 cgroup 的资源读数并列展示。路径、ID 和命令变量使用教学形式。

</details>

<details>
<summary>补充说明</summary>

路径、ID 和命令变量用的是教学写法。

</details>

<a id="步骤-6启动并收尾"></a>

## 步骤 6：启动、等它退出、再删掉

顺着程序输出、状态变化和对象回收一路查到底，别在 start 一返回就收工。

### 操作

```bash
runc --root "$WORK/state" start atlas-demo
runc --root "$WORK/state" state atlas-demo
sleep 4
cat "$WORK/init.log"
runc --root "$WORK/state" state atlas-demo
runc --root "$WORK/state" delete atlas-demo
runc --root "$WORK/state" list --format json
```

<details>
<summary>看输出与解释</summary>

```text
实测节选：running → stopped；程序内 pid=1、ppid=0；CapEff=0；NoNewPrivs=1；Seccomp=0；delete 后独立 list=[]。
```

状态从 running 变成 stopped。程序在里面看到自己是 pid=1、ppid=0，CapEff=0、NoNewPrivs=1、Seccomp=0。delete 之后独立 list 是空的。

程序跑在宿主的 Linux 内核上，runc 没有给它另起一个客户内核。

证据说明：Linux 实测节选，覆盖启动、停止与 delete 后的独立列表查询。程序的独立 wait 退出码未采集。

</details>

<details>
<summary>补充说明</summary>

这次没有采独立的 wait 退出码。下一课「create 之后，程序启动了吗？」第 4 步里的 exitCode=0 是应用自己打到标准输出的，和 wait 拿到的进程退出状态要分开看。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="配置怎样落到内核"></a>

### 配置最后落到了哪儿

配置里的三组字段各对应一个动作：namespaces 建立或加入命名空间，resources 应用 cgroup 限额，mounts 准备挂载。runc v1.3.3 的 prepareRootfs 负责准备根目录和挂载，后面的初始化路径再完成切根这些工作。

想看有没有生效，用 state 里的宿主 PID 去找 /proc/&lt;PID&gt;/ns、mountinfo 和 cgroup，再读资源控制文件。配置本身证明不了隔离已经建好。namespace 的 path 留空是新建空间，填一个合法的句柄路径是加入已有空间，这两种写法决定了完全不同的共享关系。

<a id="rootfs-的最小依赖"></a>

### 入口文件在，为什么还缺东西

execve 找得到入口文件，不代表依赖都齐了。脚本要顺着 shebang 找解释器，动态 ELF 要顺着 PT\_INTERP 找动态链接器，程序跑起来还可能要读证书、时区和配置。本例只放了一个可信的静态 Go 程序加 procfs，就是为了让每加一个挂载，它的作用都一眼看得出来。

root.readonly 只管根挂载，bind、tmpfs 和可写卷的权限要分别看。网络、设备、能力集、Seccomp、用户映射，还有内核漏洞，都会影响隔离边界。这次能跑成功，只说明这个固定程序能跑。

<a id="同一个文件为什么先能改后来只能读"></a>

### 组装时写得进去，应用里怎么是只读的

打开「复现实验」里的「把文件层、进程和私有网络接起来」（linux-container-stack），先看第 2 步。控制进程从合并目录写了 state/marker.txt，之后下层还是 base-marker，上层和合并视图都读到 copy-up-marker。这次写入发生在组装阶段，先记下变的是哪一层。

到第 3 步，runc 把这份合并视图拿来当容器的根目录。第 5 步，UID 65534 的服务返回 copy-up-marker，同时报告 rootReadOnly=true。文件里已经有内容，和应用启动后根挂载允不允许写，是两个要分别检查的问题。

再换个条件想想，给 /state 挂一个空卷，应用会读到哪儿？路径查找一进挂载点，就改从卷里找文件。镜像层和可写层里原文件还在，应用照样可能报文件不存在。碰到这种情况，先看实际挂载，再去查构建产物。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

- 程序
- rootfs
- 配置
- 内核
- 进程

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

入口换成动态链接的 ELF 以后，create 成功，start 却报 no such file or directory。rootfs 里确实有入口文件，接下来先查什么？

1. 程序架构和宿主架构是否一致
2. mountinfo 里 procfs 的挂载视角
3. PT\_INTERP 路径和新根里的共享库
4. cgroup 的 pids.current 和任务上限

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

文件明明在却报 ENOENT，先顺着 PT\_INTERP 看动态加载器能不能从新根找到。

架构不对是很自然的怀疑，可它一般报的是另一类 exec 错误，读到 Exec format error 时再查架构。procfs 视角和 pids 上限解释不了解释器缺失，读到 EAGAIN 时再去看任务限额。

</details>

## 独立复现与预检

用一台可以丢的 Linux x86\_64 虚拟机和 root shell，备好 Go、Python 3、runc 1.3.3，cgroup v2 根层已经启用 cpu、memory、pids。先解压 Linux 实验包，读一遍随附的 lab-init.go，确定它就是这次的可信程序。下面是手工组装的推演配方，完整的受限实测用实验包里的固定脚本。缺依赖、缺控制器或者没法独占环境就停，别为了做练习去改在用的主机。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
set -eu
# 只在可丢弃 Linux 的 root shell 中，位于 Linux 实验包目录执行。
test "$(id -u)" -eq 0
test -f /sys/fs/cgroup/cgroup.controllers
python3 - <<'CHECK'
from pathlib import Path
assert {'cpu','memory','pids'} <= set(Path('/sys/fs/cgroup/cgroup.subtree_control').read_text().split())
CHECK
runc --version
WORK=$(mktemp -d /tmp/atlas-bundle.XXXXXXXX)
export WORK
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -o "$WORK/lab-init" lab-init.go
mkdir -p "$WORK/bundle/rootfs/proc" "$WORK/bundle/rootfs/dev" "$WORK/state"
install -m 0555 "$WORK/lab-init" "$WORK/bundle/rootfs/lab-init"
python3 - <<'CONFIG'
import json,os,pathlib,secrets
w=pathlib.Path(os.environ['WORK'])
c={
 'ociVersion':'1.2.0',
 'root':{'path':'rootfs','readonly':True},
 'hostname':'atlas-container',
 'process':{'terminal':False,'user':{'uid':65534,'gid':65534},
   'args':['/lab-init'],'env':['PATH=/'],'cwd':'/',
   'noNewPrivileges':True,
   'capabilities':{k:[] for k in ['bounding','effective','inheritable','permitted','ambient']},
   'rlimits':[{'type':'RLIMIT_NOFILE','hard':64,'soft':64}]},
 'mounts':[
   {'destination':'/proc','type':'proc','source':'proc','options':['nosuid','nodev','noexec']},
   {'destination':'/dev','type':'tmpfs','source':'tmpfs','options':['nosuid','noexec','size=1m','mode=755']}],
 'linux':{'cgroupsPath':'/atlas-manual-'+secrets.token_hex(4),
   'resources':{'cpu':{'quota':100000,'period':100000},'memory':{'limit':134217728},'pids':{'limit':32}},
   'namespaces':[{'type':t} for t in ['pid','mount','uts','ipc','network','cgroup']],
   'rootfsPropagation':'private'}}
(w/'bundle/config.json').write_text(json.dumps(c,indent=2))
CONFIG
python3 -m json.tool "$WORK/bundle/config.json"
runc --root "$WORK/state" create --bundle "$WORK/bundle" atlas-demo > "$WORK/init.log" 2> "$WORK/init.err"
runc --root "$WORK/state" state atlas-demo
runc --root "$WORK/state" start atlas-demo
runc --root "$WORK/state" state atlas-demo
sleep 4
cat "$WORK/init.log"
runc --root "$WORK/state" state atlas-demo
runc --root "$WORK/state" delete atlas-demo
runc --root "$WORK/state" list --format json
```

预期与验证：看 config.json 和静态 rootfs 怎么拼成一个 bundle，再依次读到 created、running、stopped。程序大约跑 3 秒，具体的 PID、采样时序和编译器版本可能和样本不同。


## 清理

等对象已经 stopped，再精确地 delete atlas-demo，然后查独立 list 是不是空的。出了异常，只处理本次 state root 下的 atlas-demo，确认是自己的再 kill、delete。接着看 config.json 指向的那个自有 cgroup，里面应该已经没有进程，cgroup 也已移除。WORK 里没有挂载了，才删本次 mktemp 的目录。还有挂载或进程残留，就留着目录接着查。

## 关联实测

- [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)：只运行随附的可信静态程序。实验未配置 seccomp 或 user namespace，也未验收不可信负载的安全边界。exitCode=0 来自程序打印，未另采集 wait 退出码。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：生命周期和资源读数采自 2026-12-15 的公开 Linux 实测，bundle 的 ociVersion=1.2.0。环境版本见下方记录，状态与资源数值保留，路径、ID 和命令变量使用教学形式。手工目录、完整组装配方与缺依赖分支是教学推演。实测只执行固定可信程序，未配置 user namespace，Seccomp=0。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；cgroup v2；runc 1.3.3；containerd 1.7.29。

- [opencontainers/runtime-spec v1.2.1: bundle.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/bundle.md>)
- [opencontainers/runtime-spec v1.2.1: config.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/config.md>)
- [opencontainers/runtime-spec v1.2.1: config-linux.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/config-linux.md>)
- [opencontainers/runc v1.3.3: libcontainer/rootfs\_linux.go](<https://raw.githubusercontent.com/opencontainers/runc/v1.3.3/libcontainer/rootfs_linux.go>)

</details>

## 关联课程与演练

- [create 之后，程序启动了吗？](runc-life.md)
- [文件就在新根里，execve 为什么报 ENOENT？](root-switch.md)
- [drop ALL 写进去了，线程身上真的没能力了吗？](capabilities.md)
- [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)

上一篇：[drop ALL 写进去了，线程身上真的没能力了吗？](capabilities.md) · 下一篇：[create 之后，程序启动了吗？](runc-life.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
