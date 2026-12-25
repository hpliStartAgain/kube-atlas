<a id="uid-0能力集和-seccomp-各管什么"></a>

# drop ALL 写进去了，线程身上真的没能力了吗？

UID、有效能力、NoNewPrivs、Seccomp 一项项从 /proc 里读出来。收紧其中一项，看另外几项跟不跟着变，最后再看挂载。

## 本课问题

securityContext 里写了 drop ALL、禁止 exec 增权、RuntimeDefault，Pod 也起来了。这三条各自落没落到进程身上，去哪儿看？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/capabilities) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1同时读取身份与安全字段"></a>

## 步骤 1：先把身份、能力和过滤状态一起读出来

权限这件事光看 UID 不够。先读当前线程的凭据和几个独立的安全字段，看清楚手里有什么。

### 操作

```bash
grep -E '^(Uid|Gid|CapInh|CapPrm|CapEff|CapBnd|CapAmb|NoNewPrivs|Seccomp):' /proc/self/status
cat /proc/self/uid_map
```

<details>
<summary>看输出与解释</summary>

```text
教学样例：Uid: 1000 1000 1000 1000
CapEff: 0000000000000000
NoNewPrivs: 0
Seccomp: 0
实际值以本终端读取为准
```

Uid 后面四个数，依次是 real、effective、saved、filesystem 身份。CapEff、NoNewPrivs、Seccomp 各管一件事，互不代替。

能力是挂在每个线程上的，User Namespace 决定 UID 怎么映射、能力在哪个范围里算数。所以 UID 不是 0 的线程，照样可能有能力。某个字段读不出来、被拒绝了，就照实记「被拒绝」，别当成 0。

证据说明：教学凭据样例，实际值以当前终端的 status 与 uid\_map 为准。

</details>

<a id="步骤-2回看历史能力位图"></a>

## 步骤 2：旧容器留下的能力位图，解出来是什么

手上有几串十六进制位图，按当时的内核和工具解开看看，别把那时的默认值当成所有版本的全集。

### 先预测

配置要求 drop ALL，并禁止 exec 增权。目标线程读回来是 CapEff=0、NoNewPrivs=1、Seccomp=0。下面哪一条有运行状态撑腰？

1. 这个线程已经启用了系统调用过滤
2. 这个线程看到的挂载都已设为只读
3. 这个线程当前的有效能力集是空的

### 操作

```bash
# 只解码原笔记位图；不启动全量权限容器
capsh --decode=00000000a80425fb
capsh --decode=0000003fffffffff
```

<details>
<summary>看输出与解释</summary>

```text
历史普通容器：00000000a80425fb（14 位）
历史两组更宽权限样本：0000003fffffffff（38 位）
```

普通容器的位图里有 14 位是 1，另外两组权限更宽的样本各有 38 位。这说的是那台内核、那个运行时下的差别。内核会不断加新能力，工具认得哪些名字也看版本，38 不是现代内核的固定总数。

位图只管能力。设备访问、LSM、Seccomp、宿主挂载都不在里面，两个容器位图一样，权限边界未必一样。

答案：第 3 项。

CapEff=0 直接说明有效能力集是空的。

Seccomp=0 就是没开过滤。容易想岔的地方在于 NoNewPrivs=1 常和 Seccomp 一起出现，但它不会顺手装上默认过滤器。挂载是不是只读，要看挂载、文件权限和设备，这里一样都没读。配置被接受只说明期望记下来了，进程身上是什么样，得读它自己。

证据说明：2026-12-14，Linux 4.9 / Docker 18.06.3-ce 的三组能力位图，仅解码。

</details>

<a id="步骤-3对照新实测的最小程序"></a>

## 步骤 3：一个可信小程序，三个字段各是各的

读最小 runc 样本里的能力、exec 增权标志和 Seccomp，看这三个是不是总一起变。

### 操作

```bash
python3 - <<'PY'
import json
from pathlib import Path
x=json.loads(Path("labs/linux/measurements.json").read_text())["topics"]["runc"]["observations"]
print(x["initOutput"][0]); print("rootReadonly",x["rootReadonly"])
PY
```

<details>
<summary>看输出与解释</summary>

```text
UID/GID=65534
CapEff=0000000000000000
NoNewPrivs=1
Seccomp=0
rootReadonly=true
未使用 User Namespace
```

样本以 UID/GID=65534 运行，没用 User Namespace。CapEff 全零，NoNewPrivs=1，Seccomp 却是 0，没有装过滤器。这就是一个现成的反例，看到 NoNewPrivs=1，别以为 Seccomp 就是 2。

rootReadonly=true 也只管根目录只读，别的可写挂载它管不着。

证据说明：2026-12-15，runc 1.3.3 可信 lab-init 的凭据、根挂载判据与程序输出。

</details>

<details>
<summary>补充说明</summary>

实验只跑随附的可信固定程序，没有拿不可信负载去验安全边界。

</details>

<a id="步骤-4在短进程内设置-no_new_privs"></a>

## 步骤 4：在一个短命的 Python 进程里打开 no\_new\_privs

只收紧这一个短进程，看 NoNewPrivs 和 Seccomp 会不会因为同一个动作一起变。

### 操作

```bash
python3 - <<'PY'
import ctypes
from pathlib import Path
def fields():
 return {k:v.strip() for k,v in (line.split(":",1) for line in Path("/proc/self/status").read_text().splitlines()) if k in ("NoNewPrivs","Seccomp","CapEff")}
print("before",fields())
libc=ctypes.CDLL(None,use_errno=True)
libc.prctl.argtypes=[ctypes.c_int]+[ctypes.c_ulong]*4
if libc.prctl(38,1,0,0,0)!=0: raise OSError(ctypes.get_errno(),"PR_SET_NO_NEW_PRIVS failed")
print("after",fields())
PY
```

<details>
<summary>看输出与解释</summary>

```text
教学预期：NoNewPrivs 由原值变为 1
Seccomp 保持原值
外层 shell 不受影响
```

NoNewPrivs 变成 1，Seccomp 原样，外面的 shell 一点没变。这个标志一旦打开，当前进程和它的后代都关不掉，所以拿一个短进程做，进程一退，这次对照就结束了。

no\_new\_privs 也不会删掉已经有的能力，不经过 exec 的权限变化它也拦不全。

证据说明：本地短进程练习的预期 before/after，未计入实测。

</details>

<details>
<summary>补充说明</summary>

练习不运行 setuid 程序，也不安装过滤器。

</details>

<a id="步骤-5读懂最小权限配置中的独立承诺"></a>

## 步骤 5：配置里每一条，都去进程身上找对应的读数

配置写清了期望，身份、能力、exec 增权、过滤、挂载还得一项项从运行状态里读回来。

### 操作

```bash
python3 - <<'PY'
import json
policy={"runAsNonRoot":True,"capabilities":{"drop":["ALL"]},"allowPrivilegeEscalation":False,"seccompProfile":{"type":"RuntimeDefault"},"readOnlyRootFilesystem":True}
print(json.dumps(policy,indent=2))
PY
```

<details>
<summary>看输出与解释</summary>

```text
教学验收维度：身份、能力、NoNewPrivs、Seccomp、挂载可写范围分别读回
RuntimeDefault 的具体策略由运行时及版本决定
```

这段 policy 里每个字段管一件独立的事，RuntimeDefault 具体放行什么由运行时和版本决定。API 接受了配置，不等于这些都已经落到进程上。

线上碰到 Permission denied，先看这个操作到底要什么权限、在哪个命名空间里算、有没有更小的接口能用。弄清了再按需加，别一上来就把权限开大。Seccomp 验证过了，业务验收还是要单独做。

证据说明：教学 policy 示例，每个字段需对应独立运行证据。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="能力的集合与-user-namespace-作用域"></a>

### CapEff 只是凭据里的一组

CapPrm 是许可集，CapEff 是当前真正参与权限检查的那组。CapInh 影响 exec 时往下传什么，CapBnd 限住一部分 exec 获能的路，CapAmb 则在满足条件的 exec 里把能力保留下来。具体怎么转换，还要看 UID、文件属性和 securebits，所以一次 CapEff 读数还原不出完整的凭据历史。

User Namespace 提供 UID/GID 映射，也划定能力的作用范围。子空间里的 UID 0 不会自动拿到初始空间的特权。rootless 进程能管自己空间里的一些资源，却动不了宿主设备，就是个例子。

排障时除了 euid，还要弄清目标资源归哪个 User Namespace 管，手里的能力对那个资源算不算数。

<a id="no_new_privs-和-seccomp-是互补机制"></a>

### 禁止 exec 增权，不会顺手装上 Seccomp

no\_new\_privs 保证 execve 之后拿不到原本没有的额外权限，常见用途是让普通进程能安全地给自己装过滤器。它不会清空已有的能力。

Seccomp 按系统调用号和允许检查的参数来过滤 syscall。/proc 里 Seccomp=0、1、2 分别是未启用、strict、filter。就算看到 filter，具体放行哪些、拒绝哪些，还得去看实际策略，光凭一个模式号看不出来。

2026-12-15 那个可信程序同时给出 CapEff=0、NoNewPrivs=1、Seccomp=0，说明这几样机制各取各的值。Seccomp 文档也没把 syscall 过滤说成一个完整的沙箱。设备、挂载、资源限额、LSM 和可信输入各有各的边界。验最小权限时，围着业务真正要做的操作来就好，别拿利用或越权实验去试边界。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| UID 映射 | 目标资源归哪个空间 |
| 能力集合 | 当前线程有哪些能力 |
| exec 边界 | exec 前后身份怎么变 |
| syscall 过滤 | 过滤策略针对哪个调用 |
| 资源与挂载 | 还有哪些别的边界在管 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

API 接受了 drop ALL，Pod 也是 Running。想知道业务线程的有效能力是不是真去掉了，先读哪一项？

1. API 返回的 securityContext 配置
2. 目标线程的 CapEff 和相关凭据
3. 应用绑定低端口是成功还是失败

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

先找准是哪个业务线程，再读它的 CapEff，这才是直接看有效能力，解读时再结合 UID 映射和其他几组能力。

API 配置记的是期望，Running 记的是生命周期，两样都不含线程的实际位图。绑定低端口看着像个好用的试金石，可结果还受网络空间里的端口阈值、UID 和别的策略影响，成功或失败都看不出 capability 在不在。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

返回 EPERM 时，能力和调用过滤分别可能是什么状态？

模型里这个网络管理操作固定需要 NET\_ADMIN，目标网络归当前 User 空间管，其他权限和参数都正常。过滤拒绝时也返回 EPERM，所以两层条件要分开看。

| 组别 | 有效能力 | 调用过滤 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 含 NET\_ADMIN | 允许该调用 | 两层检查都过了 | 需要的有效能力在，目标资源也在它的作用范围里，过滤也放行这个调用。别的操作是否被允许，从这里看不出来。 | 看目标线程的 CapEff、资源所属的 User 空间，以及这个调用对应的过滤规则。 |
| B | 含 NET\_ADMIN | 拒绝该调用 | 返回 EPERM，但需要的能力其实在 | 有能力也绕不过 syscall 过滤。只加能力，过滤照样拒绝。 | 分别看目标线程的能力位图，和实际加载的策略里这个调用的规则。 |
| C | 不含 NET\_ADMIN | 允许该调用 | 返回 EPERM，缺了需要的能力 | 过滤放行只是让调用进得去，并不会送你 NET\_ADMIN。能力条件还是不满足，Seccomp 模式号也证明不了它有权限。 | 读有效能力和 UID 映射，弄清目标资源的能力检查在哪个范围里算。 |
| D | 不含 NET\_ADMIN | 拒绝该调用 | 返回 EPERM，两项都不满足 | 返回码不会把所有限制列给你。只补能力还会被过滤挡，只改过滤也补不上能力。 | CapEff 和实际过滤规则都读回来。只看到 Seccomp=2，还是不知道被拒的是哪个调用。 |

</details>

## 独立复现与预检

普通 Linux，带 Python 3 和 libc，procfs 可读。prctl 只给本次 Python 进程设置 no\_new\_privs。平台不支持或者报错就停，不用 sudo，也不装 Seccomp 策略。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'PY'
import ctypes
from pathlib import Path
def fields():
 return {k:v.strip() for k,v in (line.split(":",1) for line in Path("/proc/self/status").read_text().splitlines()) if k in ("NoNewPrivs","Seccomp","CapEff")}
print("before",fields())
libc=ctypes.CDLL(None,use_errno=True)
libc.prctl.argtypes=[ctypes.c_int]+[ctypes.c_ulong]*4
if libc.prctl(38,1,0,0,0)!=0: raise OSError(ctypes.get_errno(),"PR_SET_NO_NEW_PRIVS failed")
print("after",fields())
PY
grep -E '^(NoNewPrivs|Seccomp):' /proc/$$/status
```

预期与验证：Python 进程里 NoNewPrivs 变成 1，Seccomp 保持原值，父 shell 不受子进程影响。如果原来就是 1，那就没有从 0 到 1 的对照，别记成一次新变化。


## 清理

短进程一退，这次收紧就跟着结束，没有挂载、组或文件要清。别去试着取消标志、试探被禁的 syscall，也别往其他进程里注入。

## 关联实测

- [进程退出以后，runc 还保留什么](observation-linux-runc-life.md)：只运行随附的可信静态程序。实验未配置 seccomp 或 user namespace，也未验收不可信负载的安全边界。exitCode=0 来自程序打印，未另采集 wait 退出码。
- [把文件层、进程和私有网络接起来](observation-linux-container-stack.md)：单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

现场实测：2026-12-15 的可信 lab-init 记录 UID/GID 65534、空能力、NoNewPrivs=1、Seccomp=0 与只读根，没有使用 User Namespace，完整版本见实测环境。数值保留，宿主 PID 与 Namespace inode 以相等关系公开，相关变量由 linux-lab.py 提供。prctl 短进程仅作本地教学练习，未计入这组实测。

14/38 能力位图取自 2026-12-14 实录，原实验期为 2026-12-11 至 2026-12-14，未在 2026-12-15 重采。历史环境：RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。进程、路径和 Namespace 标识采用中性名称或相等关系。

内容修订：1。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3

- [Linux capabilities 语义与集合](<https://man7.org/linux/man-pages/man7/capabilities.7.html>)
- [User Namespace 权限作用域](<https://man7.org/linux/man-pages/man7/user_namespaces.7.html>)
- [no\_new\_privs 官方说明](<https://docs.kernel.org/userspace-api/no_new_privs.html>)
- [Seccomp 过滤的范围](<https://docs.kernel.org/userspace-api/seccomp_filter.html>)
- [Kubernetes securityContext](<https://kubernetes.io/docs/tasks/configure-pod-container/security-context/>)

</details>

## 关联课程与演练

- [容器和宿主的 user 句柄一样，算没隔离吗？](ns-handles.md)
- [文件就在新根里，execve 为什么报 ENOENT？](root-switch.md)
- [TERM 发出去了，进程怎么还在？](signals.md)

上一篇：[文件就在新根里，execve 为什么报 ENOENT？](root-switch.md) · 下一篇：[没有镜像，只有一个程序，能让 runc 跑起来吗？](oci-bundle.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
