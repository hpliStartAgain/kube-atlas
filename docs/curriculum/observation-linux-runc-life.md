<a id="独立-oci-bundle-的-runc-生命周期"></a>

# 进程退出以后，runc 还保留什么

用独立 OCI bundle 运行固定程序，create、start、进程退出与 delete 的读回怎样区分？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/linux-runc-life/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。 随附静态程序 Go 1.27.2；bundle ociVersion=1.2.0。

## 观察 1

```bash
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" state "$ID"
```

<details>
<summary>看实测输出与解释</summary>

```text
status=created
container cpu.max=100000 100000
memory.max=134217728
pids.max=32
```

这里的 bundle、rootfs、state root、ID 和 cgroup 都是本次新建的对象。status=created 表示已创建，程序还没有 start。下面三项是从容器 cgroup 读回的实际 CPU、内存和任务上限，配置写入与限额读回要分别确认。

</details>

## 观察 2

```bash
runc --root "$STATE" start "$ID"
runc --root "$STATE" state "$ID"
```

<details>
<summary>看实测输出与解释</summary>

```text
status=running
init pid=1 ppid=0
CapEff=0000000000000000
NoNewPrivs=1
Seccomp=0
```

status 已变成 running，再读程序输出的 PID 1、PPID 0、空 CapEff 和 NoNewPrivs=1。容器内的编号来自独立的 procfs。要核对 UID/GID 65534 和只读 rootfs，请看 linux-lab.py 中生成的 OCI 配置。Seccomp=0 说明本次未启用 seccomp。非 root 与空能力仍不足以证明不可信负载的完整隔离。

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
<summary>看实测输出与解释</summary>

```text
退出后 status=stopped
程序打印 phase=exiting exitCode=0
delete 后 state rc=1
独立 runtime list=[]
```

先读到 stopped，再执行 delete。删除后的 state rc=1 与独立 list=\[\] 共同支持对象已移除。程序打印的 phase=exiting exitCode=0 是应用自己的输出，这次没有另采 wait 退出码，不能把两类证据混用。

</details>

## 适用边界

只运行随附的可信静态程序。实验未配置 seccomp 或 user namespace，也未验收不可信负载的安全边界。exitCode=0 来自程序打印，未另采集 wait 退出码。

## 清理回读

本次 runc 对象已 delete，独立 state root 下的 list 为空。容器和控制 CLI 使用的自有 cgroup、state、bundle 及唯一目录均已回收。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [运行标准：一个目录加一份 config.json，谁来跑都一样](oci-bundle.md)
- [runc 的一生：创建和启动，为什么是两件事](runc-life.md)
- [把 root 拆开：容器里的 root 为什么改不了时间](capabilities.md)
- [换一个根目录：从 chroot 到 pivot\_root](root-switch.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
