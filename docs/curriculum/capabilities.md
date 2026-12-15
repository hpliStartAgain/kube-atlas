<a id="uid-0能力集和-seccomp-各管什么"></a>

# 能力集和 Seccomp，分别怎样核对？

把 UID、有效能力、NoNewPrivs 和 Seccomp 分开读回。收紧其中一项之后，核对其他字段是否随之改变，再检查挂载范围。

## 本课问题

drop ALL、禁止 exec 增权、RuntimeDefault，怎样分别核对是否生效？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/capabilities) · 约 35 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1同时读取身份与安全字段"></a>

## 步骤 1：把身份、能力和过滤状态一起读出来

权限判断不能只看 UID，先读当前线程的凭据与独立安全字段，确认已知和未知各是什么。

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

教学输出中，Uid 的四个值依次对应 real/effective/saved/filesystem 身份。CapEff、NoNewPrivs 和 Seccomp 各自记录不同条件，实际值以本终端读取为准。

能力是每线程属性，User Namespace 决定 UID 映射和能力作用域。非 0 UID 不表示一定没有能力。字段读取被拒绝时，保留拒绝结果，不能将缺失当作零。

证据说明：教学凭据样例，实际值以当前终端的 status 与 uid\_map 为准。

</details>

<a id="步骤-2回看历史能力位图"></a>

## 步骤 2：解码旧容器留下的能力位图

看见一串十六进制值，先按当时内核与工具解释它，不把历史默认值当作所有版本的全集。

### 先预测

配置要求 drop ALL，并禁止 exec 增权。目标线程实际读回 CapEff=0、NoNewPrivs=1、Seccomp=0。以下哪项已经得到运行状态支持？

1. 该线程已启用系统调用过滤
2. 该线程看到的挂载均已设为只读
3. 该线程当前的有效能力集为空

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

旧普通容器的位图有 14 个能力位为 1，另外两组更宽权限样本各有 38 个，只说明那台内核和当时运行时下的能力差异。内核会增加能力，工具能识别的名称也取决于版本，38 不是现代内核的固定全集。

位图还没有涵盖设备访问、LSM、Seccomp 或宿主挂载。两个位图一样，不代表全部权限边界都一样。

答案：第 3 项。

CapEff=0 直接表明目标线程当前有效能力集为空。Seccomp=0 表示未启用 Seccomp 模式，NoNewPrivs=1 不会自动安装默认过滤器。可写入口还取决于挂载、文件权限与设备，这里没有这些读回，应另行检查。配置被接受只说明期望已记录，还需核对运行状态。

证据说明：2026-12-14，Linux 4.9 / Docker 18.06.3-ce 的三组能力位图，仅解码。

</details>

<a id="步骤-3对照新实测的最小程序"></a>

## 步骤 3：看可信程序的实际读数

读取最小 runc 样本的能力、exec 增权标志和 Seccomp，看看三个字段是否总会一起改变。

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

样本运行于 UID/GID=65534，没有使用 User Namespace。CapEff 全零、NoNewPrivs=1，但 Seccomp=0，没有安装 Seccomp 过滤器。它直接给出一个反例：NoNewPrivs=1 不等于 Seccomp=2。

这个实验只运行随附可信固定程序，没有验收不可信负载的安全边界。rootReadonly=true 也只说明根只读，不能自动约束其他可写挂载。

证据说明：2026-12-15，runc 1.3.3 可信 lab-init 的凭据、根挂载判据与程序输出。

</details>

<a id="步骤-4在短进程内设置-no_new_privs"></a>

## 步骤 4：在短 Python 进程里设置 no\_new\_privs

只收紧本次短进程的标志，观察 NoNewPrivs 与 Seccomp 是否随同一个动作改变。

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

教学预期中，NoNewPrivs 变为 1，Seccomp 保持原值，外层 shell 不变。这个标志在当前进程及其后代中不能取消，结束本次短进程就结束了这次对照。

no\_new\_privs 不会删除已经拥有的能力，也不阻止所有不经 exec 的权限变化。本练习不运行 setuid 程序，不安装过滤器。

证据说明：本地短进程练习的预期 before/after，未计入实测。

</details>

<a id="步骤-5读懂最小权限配置中的独立承诺"></a>

## 步骤 5：每个配置字段都找自己的运行证据

配置已表达期望之后，仍需把身份、能力、exec 增权约束、过滤和挂载分别读回。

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

这段 policy 列出独立的配置要求，RuntimeDefault 的实际策略由运行时及版本决定。配置被接受，不等于这些运行条件都已经核实。

遇到 Permission denied，先查操作所需权限、命名空间作用域，以及是否有更小的接口，再按需授权，不直接打开广泛权限。Seccomp 过滤的验证也不能代替应用业务验收。

证据说明：教学 policy 示例，每个字段需对应独立运行证据。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="能力的集合与-user-namespace-作用域"></a>

### 有效能力只是凭据中的一组

CapPrm 记录许可的能力集合，CapEff 参与当前权限检查。CapInh 影响 exec 传递，CapBnd 限制部分 exec 获能路径，CapAmb 则在符合条件的 exec 中保留能力。具体转换还受 UID、文件属性和 securebits 等影响，一次 CapEff 读数不能还原完整的凭据历史。

User Namespace 提供 UID/GID 映射和能力作用域。子空间里的 UID 0 不会自动取得初始空间的特权。rootless 进程能管理自身空间内的某些资源，却不能任意操作宿主设备，就是一个反例。

排障时不仅要读 euid，还要确认目标资源由哪个 User Namespace 管理，所持能力是否对那个资源有效。

<a id="no_new_privs-和-seccomp-是互补机制"></a>

### 禁止 exec 增权，不会自动装上 Seccomp

no\_new\_privs 约束 execve 后不能取得原本没有的额外权限，常用于让普通进程安全安装过滤器。它不会自动清空现有能力。

Seccomp 依据系统调用号和允许检查的参数过滤 syscall。/proc 中的 Seccomp=0、1、2 分别表示未启用、strict、filter。即使看到 filter 模式，也仍要核对实际策略，不能从一个模式号推断具体放行或拒绝哪些调用。

2026-12-15 的可信程序同时呈现 CapEff=0、NoNewPrivs=1、Seccomp=0，说明这些机制可以独立取值。Seccomp 文档也没有把 syscall 过滤定义为完整沙箱。设备、挂载、资源限额、LSM 与可信输入仍有各自边界，应围绕业务所需操作验证最小权限，不用利用或越权实验验证边界。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| UID 映射 | 目标资源归哪个空间 |
| 能力集合 | 当前线程有哪些能力 |
| exec 边界 | exec 前后身份如何变化 |
| syscall 过滤 | 过滤策略针对哪个调用 |
| 资源与挂载 | 还受哪些其他边界约束 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

API 已接受 drop ALL，Pod 也处于 Running。要确认当前业务线程的有效能力是否真的去掉，优先读取哪项？

1. API 返回的 securityContext 配置
2. 目标线程的 CapEff 与相关凭据
3. 应用绑定低端口的成功或失败结果

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

先准确定位当前业务任务，再读它的 CapEff，才直接观察到有效能力是否去除，还应结合 UID 映射与其他能力集解释。API 配置记录期望，Running 记录生命周期，二者不包含线程的实际位图。绑定低端口可作为业务检查，但还受网络空间中的端口阈值、UID 与其他策略影响，不能单凭成功或失败反推 capability 是否存在。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

返回 EPERM 时，能力和调用过滤分别是什么状态？

模型中固定的网络管理操作需要 NET\_ADMIN，目标网络归当前 User 空间管理，其他权限与参数正常。过滤拒绝时返回 EPERM，分别比较这两层条件。

| 组别 | 有效能力 | 调用过滤 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 含 NET\_ADMIN | 允许该调用 | 这两层检查都满足 | 所需有效能力存在，目标资源也在其作用域内，调用过滤允许该操作。这不表示其他操作同样获得授权。 | 核对目标线程的 CapEff、资源所属 User 空间和该调用对应的过滤规则。 |
| B | 含 NET\_ADMIN | 拒绝该调用 | 返回 EPERM，但所需能力存在 | 具备能力不能绕过 syscall 过滤。只增加能力，不会改变当前的过滤拒绝。 | 分别核对目标线程能力位图与实际加载策略中该调用的规则。 |
| C | 不含 NET\_ADMIN | 允许该调用 | 返回 EPERM，缺少所需能力 | 过滤允许进入调用，也不会授予 NET\_ADMIN。操作仍不满足能力条件，Seccomp 模式号不能证明它已获权。 | 读取有效能力和 UID 映射，确认目标资源的能力检查作用域。 |
| D | 不含 NET\_ADMIN | 拒绝该调用 | 返回 EPERM，两项条件都不满足 | 返回码不会枚举全部限制。只补能力仍可能被过滤拒绝，只改过滤也不能补上能力。 | 同时读回 CapEff 与实际过滤规则。仅有 Seccomp=2，仍不知道哪项调用被拒绝。 |

</details>

## 独立复现与预检

普通 Linux、Python 3 与 libc，需要可读 procfs。prctl 只在本次 Python 进程设置 no\_new\_privs。平台不支持或返回错误时停止，不使用 sudo，不安装 Seccomp 策略。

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

预期与验证：Python 进程的 NoNewPrivs 为 1，Seccomp 保持原值，父 shell 不因子进程收紧而变化。如果原值已是 1，就没有从 0 到 1 的对照，不应记录为新变化。


## 清理

短进程退出后，这次收紧随之结束，没有挂载、组或文件待清理。不尝试取消标志，不试探禁止的 syscall，也不向其他进程注入。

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

- [先查两个进程共享哪些 Namespace](ns-handles.md)
- [换了根目录，程序靠什么运行？](root-switch.md)
- [TERM 发出之后，进程为什么还在？](signals.md)

上一篇：[换了根目录，程序靠什么运行？](root-switch.md) · 下一篇：[从一个程序装出 OCI Bundle](oci-bundle.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
