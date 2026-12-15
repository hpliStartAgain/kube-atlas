<a id="怎样组装一个-oci-bundle"></a>

# 从一个程序装出 OCI Bundle

不用先做镜像。把静态程序放进 rootfs，再逐项写清入口、挂载、命名空间和资源上限。

## 本课问题

手头只有一个可执行文件。要让 runc 在隔离环境中启动它，还得准备哪些文件和配置？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/oci-bundle) · 约 28 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1准备程序"></a>

## 步骤 1：先放入静态程序

这次先不引入镜像下载、动态链接器和交互终端，便于看清程序启动到底需要什么。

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

rootfs 不必装下一整套 Linux 发行版，但必须提供程序要用的文件。脚本需要解释器，动态 ELF 需要动态链接器，运行时依赖也要能从新根找到。直接复制宿主的 /bin/echo，即使文件确实存在，也可能因缺少 ELF 解释器而报 ENOENT。本例用静态程序减少这些依赖。

</details>

<a id="步骤-2写入配置"></a>

## 步骤 2：写清入口和根目录

先看配置如何分别指定程序入口与文件系统根目录，后面才能判断路径是在哪一侧解析的。

### 先预测

只把 root.path 改成 missing-rootfs，/lab-init 仍留在原来的 rootfs 中。执行 create 会发生什么？

1. create 能完成，到 start 才解析根目录
2. create 会失败，无法准备所需根目录
3. create 沿用旧根，访问文件时才会失败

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

先看 root.path：rootfs 是相对于 bundle 的目录。再看 process.args：/lab-init 要从容器的新根开始找。这里提供的是 OCI Runtime Specification 所描述的运行配置，没有镜像 manifest 也能运行。OCI Image Specification 描述的是分发镜像，不能把两份规范的对象仅凭文件名混用。

答案：第 2 项。

运行时要用 root.path 准备根目录，目录不存在会挡住 create。另一个情况是目录存在、入口依赖却不齐，这时可能到 start 才报错。排查时先分清失败发生在哪一步。

</details>

<a id="步骤-3拆开隔离项"></a>

## 步骤 3：分开看视角和限制

逐项找出哪些字段改变进程所见，哪些字段规定资源预算，哪些字段准备挂载。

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

namespaces 中列了 network，不表示容器已经有通往外部的业务接口。列了 mount，也还得正确挂载 procfs。cgroup namespace 改变的是可见路径，资源限额要看 resources 和实际 cgroup 层级。根目录只读也不妨碍另挂可写文件系统，本例的 /dev 就是 tmpfs。

</details>

<a id="步骤-4核对输入"></a>

## 步骤 4：启动前查一遍输入

先查 JSON、入口文件和架构，让配置错误与内核能力不足各有可查的位置。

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

json.tool 通过，只能说明 JSON 语法可解析。接着还要核对规范字段、文件执行权限、程序架构，以及内核是否允许本次 namespace 和 cgroup 操作。本例没有配置 Seccomp 和 user namespace，仅凭这些命名空间还不能判断它适合运行不可信程序。

</details>

<a id="步骤-5创建并读回"></a>

## 步骤 5：创建后读回状态和限额

配置写好了，还要看运行时是否建立对象、是否把限额写进了控制文件。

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

这份实测节选把 created 状态与容器自身 cgroup 的读数放在一起。memory.limit 的单位是字节，CPU quota/period 的单位是微秒，控制文件可以用来逐项核对配置。此时用户入口还没执行，created 也就不能回答应用是否工作正常。

证据说明：Linux 实测节选，将 created 状态与容器自身 cgroup 的资源读数并列展示。路径、ID 和命令变量使用教学形式。

</details>

<a id="步骤-6启动并收尾"></a>

## 步骤 6：启动、等退出，再删除

沿着程序输出、状态变化和对象回收查到底，别在 start 返回时就结束检查。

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

程序运行在宿主的 Linux 内核上，runc 没有为它启动客户内核。这里读到状态变化、容器内 PID 和权限字段，尚无独立 wait 退出码。下一课「create 之后，程序启动了吗？」第 4 步展示的 exitCode=0 来自应用标准输出，与 wait 得到的进程退出状态要分开判断。

证据说明：Linux 实测节选，覆盖启动、停止与 delete 后的独立列表查询。程序的独立 wait 退出码未采集。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="配置怎样落到内核"></a>

### 配置最后落到哪里

先把配置里的三组字段对应到动作：namespaces 建立或加入命名空间，resources 应用 cgroup 限额，mounts 准备挂载。runc v1.3.3 的 prepareRootfs 会准备根目录与挂载，后续初始化路径再完成切根等工作。要检查是否生效，可以用 state 中的宿主 PID 找 /proc/&lt;PID&gt;/ns、mountinfo 和 cgroup，再读资源控制文件。配置本身还不能证明隔离已经建立。namespace 的 path 留空表示新建空间，填入合法句柄路径则表示加入已有空间，两种写法决定了不同的共享关系。

<a id="rootfs-的最小依赖"></a>

### 入口文件在，为什么还缺东西

execve 能找到入口文件，并不意味着依赖齐全。脚本要沿 shebang 找解释器，动态 ELF 要沿 PT\_INTERP 找动态链接器，程序运行时还可能读取证书、时区或配置。本例只放可信静态 Go 程序和 procfs，就是为了让每个新增挂载的作用容易辨认。root.readonly 只约束根挂载，bind、tmpfs 和可写卷要分别看权限。网络、设备、能力集、Seccomp、用户映射以及内核漏洞都会影响隔离边界。这次运行成功，只能证明这份固定程序能运行。

<a id="同一个文件为什么先能改后来只能读"></a>

### 组装时能写，应用里为什么只读

打开「复现实验」中的「把文件层、进程和私有网络接起来」（linux-container-stack），先看第 2 步。控制进程经合并目录写入 state/marker.txt，随后下层仍是 base-marker，上层和合并视图都读到 copy-up-marker。写入发生在组装阶段，先记下变的是哪一层。

到第 3 步，runc 把这份合并视图用作容器根目录。第 5 步，UID 65534 的服务返回 copy-up-marker，同时报告 rootReadOnly=true。文件已有内容，与应用启动后的根挂载是否允许写入，要分别检查。

再换一个条件：如果给 /state 挂上空卷，应用会读到哪里？路径查找进入挂载点后，就要从卷中找文件。即使镜像层和可写层中仍有原文件，应用也可能报文件不存在。遇到这种情况，先看实际挂载，再查构建产物。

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

把入口换成动态链接 ELF 后，create 成功，start 却报 no such file or directory。已确认 rootfs 中有入口文件，接下来优先查什么？

1. 程序架构与宿主架构是否一致
2. mountinfo 中 procfs 的挂载视角
3. PT\_INTERP 路径及新根中的共享库
4. cgroup 的 pids.current 与任务上限

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

文件存在却报 ENOENT，先沿 PT\_INTERP 检查动态加载器能否从新根找到。架构错误通常会给出另一类 exec 错误，procfs 视角和 pids 上限也解释不了解释器缺失。若读到 Exec format error，再查架构。若读到 EAGAIN，再查任务限额。

</details>

## 独立复现与预检

使用可丢弃的 Linux x86\_64 虚拟机和 root shell，备好 Go、Python 3、runc 1.3.3。cgroup v2 根层须已启用 cpu/memory/pids。先解压 Linux 实验包，核对随附的 lab-init.go，确认它是本次可信程序。下方是手工组装的推演配方，完整受限实测使用实验包固定脚本。缺依赖、缺控制器或无法独占环境时停止，不要为完成练习调整在服役主机。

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

预期与验证：观察 config.json 和静态 rootfs 如何组成 bundle，再分别读到 created、running、stopped。程序约运行 3 秒，具体 PID、采样时序和编译器版本可与样本不同。


## 清理

确认对象已 stopped 后，精确 delete atlas-demo，再查独立 list 是否为空。发生异常时，只处理本次 state root 下的 atlas-demo，核实归属后再 kill、delete。随后核对 config.json 指向的自有 cgroup，确认其中已无进程且 cgroup 已移除。WORK 内没有挂载后，才删除本次 mktemp 目录。有挂载或进程残留就保留目录继续排查。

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
- [换了根目录，程序靠什么运行？](root-switch.md)
- [能力集和 Seccomp，分别怎样核对？](capabilities.md)
- [机器有空闲 CPU，任务却在等配额](cpu-quota.md)

上一篇：[能力集和 Seccomp，分别怎样核对？](capabilities.md) · 下一篇：[create 之后，程序启动了吗？](runc-life.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
