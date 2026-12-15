# 独立 OCI bundle 的 runc 生命周期

create、start、进程退出与 delete 分别留下什么可观察状态？

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。 随附静态程序 Go 1.27.2；bundle ociVersion=1.2.0。

## 观察 1

```bash
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" state "$ID"
```

<details>
<summary>展开实测输出与解释</summary>

```text
status=created
container cpu.max=100000 100000
memory.max=134217728
pids.max=32
```

全新 bundle、rootfs、state root、ID 与自有 cgroup；程序尚未进入执行阶段。

</details>

## 观察 2

```bash
runc --root "$STATE" start "$ID"
runc --root "$STATE" state "$ID"
```

<details>
<summary>展开实测输出与解释</summary>

```text
status=running
init pid=1 ppid=0
CapEff=0000000000000000
NoNewPrivs=1
Seccomp=0
```

随附程序实际以 UID/GID 65534、空能力集、只读 rootfs 运行；独立 procfs 显示 PID 1。

</details>

## 观察 3

```bash
# 程序等待 3 秒自行返回；脚本有界轮询
runc --root "$STATE" state "$ID"
runc --root "$STATE" delete "$ID"
runc --root "$STATE" state "$ID"
runc --root "$STATE" list --format json
```

<details>
<summary>展开实测输出与解释</summary>

```text
退出后 status=stopped
程序打印 phase=exiting exitCode=0
delete 后 state rc=1
独立 runtime list=[]
```

进程退出和删除容器是两个阶段；最终独立 state root 中无对象。

</details>

## 适用边界

仅运行随附可信静态程序；未配置 seccomp 或 user namespace，未验收不可信负载的安全边界。程序打印 exitCode=0，未另采集 wait 退出码。

## 清理回读

本次 runc 对象已 delete，独立 list 为空；容器与控制 CLI 的自有 cgroup、state、bundle 及唯一目录均已回收。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [oci-bundle](oci-bundle.md)
- [runc-life](runc-life.md)
- [capabilities](capabilities.md)
- [root-switch](root-switch.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
