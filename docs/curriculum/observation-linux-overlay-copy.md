<a id="overlayfs-层序复制写与删除"></a>

# 改了 merged，lower 里还剩什么

在 OverlayFS 合并视图中追加、删除再重建文件，lower、upper 与 merged 各会留下什么？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/linux-overlay-copy/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。

## 观察 1

```bash
mount -t overlay overlay -o "lowerdir=$A:$B,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
```

<details>
<summary>看实测输出与解释</summary>

```text
upperWorkSameFilesystem=true
same.txt=A
upper/base.txt exists=false
```

挂载先确认 upper 与 work 位于同一文件系统。same.txt=A 表示当前 lower-a 排在 lower-b 前面，同名文件先命中 A。upper/base.txt exists=false 是后续复制写的基线，先记住此时 upper 还没有这个文件。

</details>

## 观察 2

```bash
# overlay_sample 中实际执行的文件操作
with (merged / "base.txt").open("a") as f: f.write("changed\n")
(merged / "gone.txt").unlink()
```

<details>
<summary>看实测输出与解释</summary>

```text
lower/base.txt="base\n"
upper/base.txt=merged/base.txt="base\nchanged\n"
merged/gone.txt absent=true
lower/gone.txt present=true
whiteout=character device 0:0
```

追加后并排读三个位置：lower/base.txt 仍是原内容，upper 与 merged 都带 changed。再看删除动作，merged/gone.txt 已缺失，lower/gone.txt 却仍存在。本次 upper 中的 0:0 字符设备是 whiteout，记录了对 lower 文件的遮蔽。

</details>

## 观察 3

```bash
(merged / "gone.txt").write_text((b / "gone.txt").read_text())
umount "$MERGED"
mount -t overlay overlay -o "lowerdir=$B:$A,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
umount "$MERGED"
```

<details>
<summary>看实测输出与解释</summary>

```text
restoredMergedContent="keep lower\n"
same.txt=B
mountRemovedInsideNamespace=true
```

重建 gone.txt 后，merged 再次读到 keep lower。卸载后交换 lower 次序，same.txt 从 A 变为 B，说明同名文件的选择跟层序有关。mountRemovedInsideNamespace=true 是最终卸载结果，目录回收还要依赖清理检查。

</details>

## 适用边界

本内核把 whiteout 表示为 0:0 字符设备，本次没有核验其他表示。元数据 copy-up、大文件性能与镜像导出也未测试。

## 清理回读

私有 mount namespace 内的挂载已卸载，宿主相关挂载数为 0。本次进程、自有 cgroup 和实验目录均已回收。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [OverlayFS：很多容器怎样共用同一份文件](overlay-copy.md)
- [换一个根目录：从 chroot 到 pivot\_root](root-switch.md)
- [Mount Namespace：挂载表复制了一份，为什么还会漏到外面](mount-propagation.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
