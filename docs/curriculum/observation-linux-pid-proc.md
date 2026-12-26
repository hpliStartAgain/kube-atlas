<a id="pid-1-与-procfs-的两个视图"></a>

# 进程成了 PID 1，/proc 变了吗

只新建 PID Namespace、沿用原来的 procfs 时，getpid() 和 /proc/self 会指向同一套编号吗？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/linux-pid-proc/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。

## 观察 1

```bash
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-old --work "$WORK"
```

<details>
<summary>看实测输出与解释</summary>

```text
getpid=1
proc1SamePidNamespace=false
procSelfEqualsGetpid=false
nspidBeforeRemountDepth=2
```

先看 getpid=1，再看下面两个 false。进程已经进入新 PID Namespace，但继承的 procfs 仍保留原挂载视图，所以 /proc/1 的 PID Namespace 与自身不同，/proc/self 的编号也不等于 getpid()。nspidBeforeRemountDepth=2 是重新挂载前读到的层数。公开记录用相等关系替代了真实宿主 PID。

</details>

## 观察 2

```bash
unshare --pid --fork --kill-child=KILL --mount --propagation private -- python3 linux-lab.py --internal pid-new --work "$WORK"
# 子进程在私有挂载空间内执行：mount -t proc proc /proc -o nosuid,nodev,noexec
```

<details>
<summary>看实测输出与解释</summary>

```text
getpid=1
proc1SamePidNamespace=true
procSelfEqualsGetpid=true
```

这次子进程在新 PID Namespace 的私有挂载空间内重新挂载 procfs。getpid 仍为 1，两个比较结果却都变成 true，说明此次 procfs 视图与进程编号对上了。比较的是重新挂载前后视图，不能仅凭 PID 1 判断挂载已完成。

</details>

## 观察 3

```bash
umount /proc
# 父进程读回本次 cgroup.procs
```

<details>
<summary>看实测输出与解释</summary>

```text
groupEmptyAfter=true（两组）
hostOwnedMounts=0
```

先卸载本次新挂载的 /proc，再由组外父进程读 cgroup.procs。groupEmptyAfter=true 覆盖两组子进程，hostOwnedMounts=0 则回答宿主是否留下相关挂载。无残留任务和无相关挂载需要分别读回。

</details>

## 适用边界

本次只比较 PID 编号与 procfs 视图。PID 1 的信号处理、孤儿回收和退出后的 ENOMEM 都未测试。公开文件不保留 Namespace inode 或真实宿主 PID，只保留相等关系。

## 清理回读

两组子进程均已结束，相关 cgroup 已删除。清理后宿主相关挂载数为 0，唯一实验目录也已回收。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [PID Namespace：让一个进程以为自己是 1 号](pid-proc.md)
- [Namespace：同一个问题，内核为什么给出不同的答案](ns-handles.md)
- [Mount Namespace：挂载表复制了一份，为什么还会漏到外面](mount-propagation.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
