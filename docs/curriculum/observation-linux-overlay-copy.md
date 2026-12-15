# OverlayFS 层序、复制写与删除

在 merged 中追加或删除文件，会改变 lower 的内容吗？

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。

## 观察 1

```bash
mount -t overlay overlay -o "lowerdir=$A:$B,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
```

<details>
<summary>展开实测输出与解释</summary>

```text
upperWorkSameFilesystem=true
same.txt=A
upper/base.txt exists=false
```

同名文件先从 lower-a 命中，待改写文件尚不在 upper。

</details>

## 观察 2

```bash
# overlay_sample 中实际执行的文件操作
with (merged / "base.txt").open("a") as f: f.write("changed\n")
(merged / "gone.txt").unlink()
```

<details>
<summary>展开实测输出与解释</summary>

```text
lower/base.txt="base\n"
upper/base.txt=merged/base.txt="base\nchanged\n"
merged/gone.txt absent=true
lower/gone.txt present=true
whiteout=character device 0:0
```

内容追加形成 upper 副本；删除使合并视图隐藏文件，lower 保持原状。

</details>

## 观察 3

```bash
(merged / "gone.txt").write_text((b / "gone.txt").read_text())
umount "$MERGED"
mount -t overlay overlay -o "lowerdir=$B:$A,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
umount "$MERGED"
```

<details>
<summary>展开实测输出与解释</summary>

```text
restoredMergedContent="keep lower\n"
same.txt=B
mountRemovedInsideNamespace=true
```

重建恢复可见内容；交换 lower 次序后同名文件来自 lower-b；最后显式卸载。

</details>

## 适用边界

本内核的 whiteout 为 0:0 字符设备；未测其他表示、元数据 copy-up、大文件性能或镜像导出。

## 清理回读

私有 mount namespace 内卸载成功，宿主相关挂载为 0；本次进程、cgroup 与实验目录均已回收。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [overlay-copy](overlay-copy.md)
- [root-switch](root-switch.md)
- [mount-propagation](mount-propagation.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
