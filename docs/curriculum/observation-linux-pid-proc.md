# PID 1 与 procfs 的两个视图

为什么进程已经是 PID 1，procfs 仍可能显示宿主视图？

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。

## 观察 1

```bash
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-old --work "$WORK"
```

<details>
<summary>展开实测输出与解释</summary>

```text
getpid=1
proc1SamePidNamespace=false
procSelfEqualsGetpid=false
nspidBeforeRemountDepth=2
```

实际子进程位于新 PID Namespace，但继承的 procfs 仍属于原先的挂载视图。宿主 PID 已转换为相等关系。

</details>

## 观察 2

```bash
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-new --work "$WORK"
# 子进程在私有挂载空间内执行：mount -t proc proc /proc -o nosuid,nodev,noexec
```

<details>
<summary>展开实测输出与解释</summary>

```text
getpid=1
proc1SamePidNamespace=true
procSelfEqualsGetpid=true
```

在新 PID Namespace 内挂载 procfs 后，进程编号与 procfs 视图一致。

</details>

## 观察 3

```bash
umount /proc
# 父进程读回本次 cgroup.procs
```

<details>
<summary>展开实测输出与解释</summary>

```text
groupEmptyAfter=true（两组）
hostOwnedMounts=0
```

重新挂载组在退出前卸载，两个受限子组均无残留进程。

</details>

## 适用边界

本轮验证 PID 与 procfs 的可见视图；没有测试 PID 1 信号处理、孤儿回收或退出后的 ENOMEM。Namespace inode 与真实宿主 PID 仅保留相等关系。

## 清理回读

两组子进程结束，相关 cgroup 均已删除；宿主相关挂载为 0，唯一实验目录已回收。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [pid-proc](pid-proc.md)
- [ns-handles](ns-handles.md)
- [mount-propagation](mount-propagation.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
