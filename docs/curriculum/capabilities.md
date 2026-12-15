# UID 0、能力集和 Seccomp 各管什么？

从真实凭据字段与最小运行样本出发，区分映射、能力、exec 增权约束和 syscall 过滤。

从进程到文件系统 · 第 11 项 · 预计 35 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/capabilities) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| UID 映射 | 资源由哪个空间管理 |
| 能力集合 | 当前线程持有哪些能力 |
| exec 边界 | 执行前后身份怎样变化 |
| syscall 过滤 | 策略处理哪个调用 |
| 资源与挂载 | 其他限制来自哪些边界 |

## 本课问题

CapEff 全零、NoNewPrivs=1，是否等于启用了 Seccomp？

## 步骤 1：同时读取身份与安全字段

不要只看到 UID 0 就替其他维度下结论。

### 操作

```bash
grep -E '^(Uid|Gid|CapInh|CapPrm|CapEff|CapBnd|CapAmb|NoNewPrivs|Seccomp):' /proc/self/status
cat /proc/self/uid_map
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学样例：Uid: 1000 1000 1000 1000
CapEff: 0000000000000000
NoNewPrivs: 0
Seccomp: 0
实际值以本终端读取为准
```

Uid 四个数分别对应 real/effective/saved/filesystem 身份；能力是每线程属性。User Namespace 决定映射和能力作用域，非 0 UID 不等于一定无能力。读取受限时保留拒绝，不从缺失字段推导为零。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 步骤 2：回看历史能力位图

保留有信息价值的数值，不把旧默认值当跨版本规范。

### 先预测

配置要求 drop ALL 和禁止 exec 增权；目标线程实际读回 CapEff=0、NoNewPrivs=1、Seccomp=0。哪项已被运行状态证实？

1. 系统调用过滤已启用
2. 挂载已收紧为只读
3. 该线程的有效能力集为空

### 操作

```bash
# 只解码原笔记位图；不启动全量权限容器
capsh --decode=00000000a80425fb
capsh --decode=0000003fffffffff
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
历史普通容器：00000000a80425fb（14 位）
历史两组更宽权限样本：0000003fffffffff（38 位）
```

这三个历史样本只证明该内核与当时运行时的能力差异。能力数量随内核变化，工具是否识别名称也依赖版本；现代内核不能把 38 当作全集常量。位图不包括设备访问、LSM、Seccomp 或宿主挂载，不能用位图相同推导全部权限相同。

答案：第 3 项。

CapEff=0 直接表示目标线程当前有效能力集为空。Seccomp=0 表示没有启用 Seccomp 模式，所以不能据 NoNewPrivs=1 推出默认过滤已经安装。可写入口取决于挂载、文件权限、设备等，题设字段未提供这一证据；它们需要独立回读。配置被接受只说明期望已记录，不能代替这些运行状态。

证据说明：原笔记实录，2026-12-14（Namespace 实验期为 2026-12-11 至 2026-12-14）；RHEL 7.4；Linux 4.9.99-31.el7.x86\_64；util-linux 2.23.2；Docker 18.06.3-ce；cgroup v1。数值保留，进程、路径、Namespace 标识用中性伪名或相等关系替换；本轮未重跑此步骤。

</details>

## 步骤 3：对照新实测的最小程序

用已运行配置显示三个安全字段可以取不同值。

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
<summary>展开观察、解释与预测答案</summary>

```text
UID/GID=65534
CapEff=0000000000000000
NoNewPrivs=1
Seccomp=0
rootReadonly=true
未使用 User Namespace
```

程序无有效能力且禁止 exec 获得新权限，但没有安装 Seccomp 过滤器。这个反例说明 NoNewPrivs=1 不等于 Seccomp=2。仅运行随附可信固定程序，未验收不可信负载的安全边界；只读根也不自动限制其他可写挂载。

证据说明：2026-12-15 现场实测公开节选；RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3。数值保留，宿主 PID 与 Namespace inode 转换为相等关系；命令变量由固定实验脚本提供。

</details>

## 步骤 4：在短进程内设置 no\_new\_privs

用只能收紧的本进程标志做可逆外层对照。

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
<summary>展开观察、解释与预测答案</summary>

```text
教学预期：NoNewPrivs 由原值变为 1
Seccomp 保持原值
外层 shell 不受影响
```

标志在该进程及其后代中不可取消；退出这次短进程即可结束对照。它不删除已经拥有的能力，也不阻止所有不经 exec 的权限变化；本实验不运行 setuid 程序、不安装过滤器。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 步骤 5：读懂最小权限配置中的独立承诺

把每个配置字段映射到一个可检查结果。

### 操作

```bash
python3 - <<'PY'
import json
policy={"runAsNonRoot":True,"capabilities":{"drop":["ALL"]},"allowPrivilegeEscalation":False,"seccompProfile":{"type":"RuntimeDefault"},"readOnlyRootFilesystem":True}
print(json.dumps(policy,indent=2))
PY
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
教学验收维度：身份、能力、NoNewPrivs、Seccomp、挂载可写范围分别读回
RuntimeDefault 的具体策略由运行时及版本决定
```

配置表达期望，运行状态仍需回读。需要某项操作时先查它的权限条件、命名空间作用域与是否存在更小接口，按需授权；不要为解决单个 Permission denied 打开广泛权限。Seccomp 过滤结果也不等同于应用业务验收。

证据说明：教学模拟；为解释输入与结果构造的示例，未作为现场采样。

</details>

## 原理深读

### 能力的集合与 User Namespace 作用域

CapPrm 是可用能力的许可集合，CapEff 参与当前权限检查，CapInh 影响 exec 传递，CapBnd 限定部分 exec 获能路径，CapAmb 在符合条件的 exec 中保留能力。具体转换还受 UID、文件属性和 securebits 等影响，不能把一个 CapEff 数值当作完整凭据历史。

User Namespace 提供 UID/GID 映射及能力作用域；子空间的 UID 0 不自动获得初始空间的特权。反例是 rootless 进程能管理自身空间内某些资源，却不能任意操作宿主设备。排障要检查目标资源由哪个 User Namespace 管理，而不只是看当前 euid。

### no\_new\_privs 和 Seccomp 是互补机制

no\_new\_privs 约束 execve 后不能获得原本没有的额外权限，常用于让普通进程安全安装过滤器；它不会自动把现有能力置零。Seccomp 按系统调用号和允许检查的参数过滤 syscall，/proc 的 Seccomp=0、1、2 分别表示未启用、strict、filter；filter 模式仍需核对实际策略。

2026-12-15 的可信程序 CapEff=0、NoNewPrivs=1、Seccomp=0 直接展示了这些机制的独立性。Seccomp 文档也不把 syscall 过滤定义成完整沙箱。设备、挂载、资源限额、LSM 和可信输入仍是其他边界；应为业务所需操作建立最小可验证权限，不通过利用或越权实验来证明边界。

## 迁移练习

API 已接受 drop ALL，Pod 也处于 Running。现在要核对运行时是否实际去掉当前业务线程的有效能力，先读取哪项？

1. API 返回的 securityContext 配置
2. 目标线程的 CapEff 和相关凭据
3. 应用绑定低端口时的成功或失败

<details>
<summary>展开迁移题答案</summary>

答案：第 2 项。

准确定位当前业务任务后读取其 CapEff，才直接观察有效能力是否已去除；还应结合 UID 映射及其他能力集解释。API 配置是期望，Running 是生命周期状态，二者不包含该线程的实际能力位图。低端口操作可用于业务验收，但结果也受网络空间中的端口阈值、UID 与其他策略影响，不能单独反推出 capability 是否存在。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样返回 EPERM，缺的是能力还是调用许可？

固定网络管理操作需 NET\_ADMIN，目标网络由当前 User 空间管理。其他权限及参数正常。过滤拒绝时返回 EPERM，两层单独比较。

| 组别 | 有效能力 | 调用过滤 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 含 NET\_ADMIN | 允许该调用 | 操作通过这两层检查 | 目标资源在能力作用域内，所需有效能力存在且调用被允许。这不表示其他操作也获授权。 | 核对目标线程 CapEff、资源所属 User 空间及对应过滤规则。 |
| B | 含 NET\_ADMIN | 拒绝该调用 | EPERM，所需能力仍存在 | 能力存在不能绕过系统调用过滤。仅增加能力不会改变本格的过滤结论。 | 将目标线程能力位图与已加载策略中的该调用规则分别对应。 |
| C | 不含 NET\_ADMIN | 允许该调用 | EPERM，未满足能力条件 | 允许进入该调用不授予 NET\_ADMIN，目标操作仍缺少能力。Seccomp 模式号也不说明操作本身获权。 | 读取有效能力与 UID 映射，确认该资源的能力检查作用域。 |
| D | 不含 NET\_ADMIN | 拒绝该调用 | EPERM，两项条件都不满足 | 返回码不能枚举全部限制。只调整能力仍会遇到过滤拒绝，只调整过滤也不补齐能力。 | 同时核对 CapEff 和实际过滤规则。仅有 Seccomp=2 不能确定拒绝哪项调用。 |

</details>

## 独立复现与预检

普通 Linux、Python 3 与 libc，可读 procfs；prctl 只在本次 Python 进程中设置 no\_new\_privs。平台不支持或返回错误即停止；不使用 sudo，不安装 Seccomp 策略。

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

预期与验证：Python 的 NoNewPrivs 为 1，Seccomp 保持原值；父 shell 不因子进程收紧而改变。若原先已经是 1，就没有 0→1 的对照，不伪造变化。

## 清理

短进程退出即结束本次收紧；没有挂载、组或文件待清理。不尝试取消标志、不试探禁止的 syscall、不向他人进程注入。

## 关联实测

- [独立 OCI bundle 的 runc 生命周期](observation-linux-runc-life.md)：仅运行随附可信静态程序；未配置 seccomp 或 user namespace，未验收不可信负载的安全边界。程序打印 exitCode=0，未另采集 wait 退出码。
- [从 Linux 机制组装一个可访问的 runc 容器](observation-linux-container-stack.md)：单样本、一个自建固定服务及固定客户端；三次有界请求都在已验证的私有 netns。仅桥端口 down/up 的单变量对照，没有跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace；非 root、空能力、NNP、只读根与自有 cgroup 不代表已验收不可信负载的完整隔离。connected 表示本程序取得 HTTP 响应；httpStatus=0 表示未收到 HTTP 状态。未独立采集服务进程 wait 退出码。

## 来源

现场实测：2026-12-15 的 UID 65534、空能力、NoNewPrivs=1、Seccomp=0 与只读根为新实测。14/38 位图来自 2026-12-14 历史对照；prctl 短进程实验为拟执行教学步骤。

事实日期：2026-12-15

适用环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64；util-linux 2.37.4；Python 3.9.21；cgroup v2；runc 1.3.3

- [Linux capabilities 语义与集合](<https://man7.org/linux/man-pages/man7/capabilities.7.html>)
- [User Namespace 权限作用域](<https://man7.org/linux/man-pages/man7/user_namespaces.7.html>)
- [no\_new\_privs 官方说明](<https://docs.kernel.org/userspace-api/no_new_privs.html>)
- [Seccomp 过滤的范围](<https://docs.kernel.org/userspace-api/seccomp_filter.html>)
- [Kubernetes securityContext](<https://kubernetes.io/docs/tasks/configure-pod-container/security-context/>)

## 关联课程与演练

- [ns-handles](ns-handles.md)
- [root-switch](root-switch.md)
- [signals](signals.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
