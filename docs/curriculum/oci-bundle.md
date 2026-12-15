# 怎样组装一个 OCI Bundle？

把静态程序、根目录、挂载、命名空间与资源配置装进同一份可解释的 bundle。

从手工容器到容器网络 · 第 1 项 · 预计 28 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/oci-bundle) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

- 0：程序
- 1：rootfs
- 2：配置
- 3：内核
- 4：进程

## 本课问题

只有一个可执行文件时，runc 还需要哪些材料，才能把它作为隔离进程启动？

## 步骤 1：准备程序

先排除镜像下载、动态链接器和交互终端带来的变量。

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
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：rootfs/ 下只有 lab-init、proc/、dev/；静态程序不要求 /bin/sh。
```

容器执行的是 Linux 程序。rootfs 无须是一套完整发行版；但程序依赖的解释器、动态链接器和文件必须能从新根找到。把宿主 /bin/echo 直接复制进去，可能因 ELF 解释器缺失而报 ENOENT，即使文件本身存在。

</details>

## 步骤 2：写入配置

把「运行什么」与「从哪里看文件」写成可审阅的字段。

### 先预测

如果只把 root.path 改为 missing-rootfs，而 /lab-init 仍在原目录，会怎样？

1. 仍能创建，在 start 时才解析 root.path
2. 创建失败，根目录准备无法完成
3. 沿用旧根，等程序访问文件时再报错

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
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：ociVersion=1.2.0；root.path=rootfs；process.args=["/lab-init"]；cwd=/；user=65534:65534。
```

root.path 相对 bundle 解释，process.args 的绝对路径在容器根内解释。OCI Runtime Specification 描述运行配置；OCI Image Specification 描述可分发的镜像，两者不能用文件名互换。这里没有镜像 manifest，也能运行。

答案：第 2 项。

root.path 指向运行时必须使用的目录，目录缺失会阻断创建。若目录存在但入口依赖缺失，则可能到 start 才失败；这两类证据应分开。

</details>

## 步骤 3：拆开隔离项

把进程视角、挂载视图与资源预算分别定位到字段。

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
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：namespaces 包含 pid/mount/uts/ipc/network/cgroup；mounts 含 proc 与 tmpfs；memory.limit=134217728；pids.limit=32。
```

新 network namespace 初始不含可访问外部的业务接口；新 mount namespace 不自动提供正确 procfs；cgroup namespace 改变可见路径，资源限制由 resources 和实际层级决定。只读根目录外仍可有独立可写挂载，本例 /dev 是 tmpfs。

</details>

## 步骤 4：核对输入

让语法错误、执行路径错误与隔离能力不足有不同检查入口。

### 操作

```bash
python3 -m json.tool "$WORK/bundle/config.json"
test -x "$WORK/bundle/rootfs/lab-init"
file "$WORK/bundle/rootfs/lab-init"
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学推演：JSON 可解析；目标为 Linux amd64 静态可执行文件。
```

json.tool 只检查 JSON 语法。还要核对字段满足规范、文件可执行、架构匹配、内核允许 namespace 与 cgroup 操作。Seccomp 和 user namespace 未配置，不能由「有 namespace」推断适合运行不可信程序。

</details>

## 步骤 5：创建并读回

检查配置是否真的转成运行对象和控制文件。

### 操作

```bash
runc --root "$WORK/state" create --bundle "$WORK/bundle" atlas-demo > "$WORK/init.log" 2> "$WORK/init.err"
runc --root "$WORK/state" state atlas-demo
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：status=created；cpu.max=100000 100000；memory.max=134217728；pids.max=32。
```

本次受限脚本读回的是容器自身 cgroup。OCI memory.limit 使用字节，CPU quota/period 使用微秒。控制文件与配置相符是下层证据；程序此时尚未执行用户入口，不能把 created 当作业务成功。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、cgroup v2、runc 1.3.3，bundle ociVersion=1.2.0。保留状态与资源数值，路径、ID 和命令变量改为教学形式。

</details>

## 步骤 6：启动并收尾

同时确认程序行为、退出状态与资源回收。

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
<summary>展开观察、解释与预测答案</summary>

```text
实测节选：running → stopped；程序内 pid=1、ppid=0；CapEff=0；NoNewPrivs=1；Seccomp=0；delete 后独立 list=[]。
```

runc 启动同一宿主内核上的进程，没有启动客户内核。PID、权限与资源是不同维度。程序打印 exitCode=0 是应用输出，本记录没有独立 wait 退出码，完整退出诊断留到生命周期一课。

证据说明：2026-12-15 公开 Linux 实测；Linux 5.14、cgroup v2、runc 1.3.3，bundle ociVersion=1.2.0。保留状态与资源数值，路径、ID 和命令变量改为教学形式。

</details>

## 原理深读

### 配置怎样落到内核

OCI Linux 配置的 namespaces、resources、mounts 分别驱动命名空间建立或加入、cgroup 资源应用以及挂载准备。runc v1.3.3 的 prepareRootfs 负责准备根目录和挂载，再由后续初始化路径完成切根等工作。字段不是一张「隔离已成功」证明；用 state 的宿主 PID 关联 /proc/&lt;PID&gt;/ns、mountinfo、cgroup，再读实际控制文件，才能逐项核对。namespace 的 path 为空表示新建；填写合法句柄路径表示加入既有空间，二者的共享关系不同。

### rootfs 的最小依赖

execve 需要的不只是文件名。脚本的 shebang 指向解释器，动态 ELF 的 PT\_INTERP 指向动态链接器，运行中还可能打开证书、时区或配置。本例把依赖压缩为可信静态 Go 程序与 procfs，便于辨认每个新增挂载的作用。root.readonly 只约束根挂载；bind、tmpfs 和可写卷有各自权限。网络、设备、能力集、Seccomp、用户映射与内核漏洞共同决定边界，实验成功只证明这份固定程序能运行。

### 同一个文件，为什么先能改，后来只能读？

在「复现与实测」打开联网容器综合实验。第 2 步中，控制进程通过合并目录写入 state/marker.txt。下层仍读到 base-marker，上层和合并视图都变成 copy-up-marker。先查哪一层变了，再看哪个进程有写权限。

第 3 步，runc 用这份合并视图作为容器根目录。第 5 步，服务以 UID 65534 返回 copy-up-marker，同时报告 rootReadOnly=true。前一次写入发生在组装阶段，应用启动时看到的是只读根挂载。挂载的访问方式与层中是否已有数据，是两个独立问题。

换个条件试想，如果在 /state 上又挂了一个空卷，应用将从哪里读取文件？路径查找会跨入这个挂载点。此时即使镜像和可写层中都能找到文件，应用也可能报告文件不存在。先核对实际挂载，再去检查构建产物。

## 迁移练习

将程序改成动态链接 ELF 后，create 成功、start 报 no such file or directory，但 rootfs 中能看见该程序。下一项最有价值的检查是什么？

1. 核对 ELF 架构与宿主架构是否相符
2. 核对 mountinfo 中 procfs 的挂载视角
3. 核对 PT\_INTERP 与新根内的共享库
4. 核对 cgroup 的 pids.current 与上限

<details>
<summary>展开迁移题答案</summary>

答案：第 3 项。

文件存在而 exec 报 ENOENT，优先核对动态加载器路径。架构错误通常提供不同 exec 错误，procfs 视角与 pids 限额也不能解释丢失的解释器。若出现 Exec format error 或 EAGAIN，再分别检查架构或任务限额。

</details>

## 独立复现与预检

可丢弃 Linux x86\_64 虚拟机；root shell；Go、Python 3、runc 1.3.3；cgroup v2 根层已启用 cpu/memory/pids。先解压 Linux 实验包，确认 lab-init.go 为随附可信程序。以下为手工组装推演配方，完整受限实测由实验包固定脚本提供。缺依赖、控制器或独占环境即停止；不要调整在服役主机。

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

预期与验证：看见 config.json 与静态 rootfs 组成 bundle；created、running、stopped 分开出现。具体 PID、时序和编译器版本随环境变化；程序仅运行约 3 秒。

## 清理

先确认 stopped，再精确 delete atlas-demo；独立 list 应为空。若异常只处理该 state root 下的 atlas-demo，确认对象归属后 kill，再 delete。检查本次 config.json 指向的自有 cgroup 为空且已移除，确认 WORK 内没有挂载，最后仅删除该 mktemp 目录；挂载或进程残留时保留目录排查。

## 关联实测

- [独立 OCI bundle 的 runc 生命周期](observation-linux-runc-life.md)：仅运行随附可信静态程序；未配置 seccomp 或 user namespace，未验收不可信负载的安全边界。程序打印 exitCode=0，未另采集 wait 退出码。
- [从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md)：单样本、一个自建固定服务及固定客户端；三次有界请求都在已验证的私有 netns。仅桥端口 down/up 的单变量对照，没有跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace；非 root、空能力、NNP、只读根与自有 cgroup 不代表已验收不可信负载的完整隔离。connected 表示本程序取得 HTTP 响应；httpStatus=0 表示未收到 HTTP 状态。未独立采集服务进程 wait 退出码。

## 来源

现场实测：生命周期与资源读回来自公开 Linux 实测；手工目录、完整配方和缺依赖分支为教学推演。只有固定可信程序被执行；无 user namespace，Seccomp=0。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；cgroup v2；runc 1.3.3；containerd 1.7.29。

- [opencontainers/runtime-spec v1.2.1: bundle.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/bundle.md>)
- [opencontainers/runtime-spec v1.2.1: config.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/config.md>)
- [opencontainers/runtime-spec v1.2.1: config-linux.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/config-linux.md>)
- [opencontainers/runc v1.3.3: libcontainer/rootfs\_linux.go](<https://raw.githubusercontent.com/opencontainers/runc/v1.3.3/libcontainer/rootfs_linux.go>)

## 关联课程与演练

- [runc-life](runc-life.md)
- [root-switch](root-switch.md)
- [capabilities](capabilities.md)
- [cpu-quota](cpu-quota.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
