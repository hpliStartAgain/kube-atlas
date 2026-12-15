# 运行时的 client/server 版本对照

二进制版本和服务端接口版本分别能说明哪一层可用？

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。

## 观察 1

```bash
runc --version
containerd --version
```

<details>
<summary>展开实测输出与解释</summary>

```text
runc=1.3.3；OCI spec=1.2.1
containerd=1.7.29
```

分别读取 runc 和 containerd 二进制版本。

</details>

## 观察 2

```bash
ctr version
```

<details>
<summary>展开实测输出与解释</summary>

```text
Client Version: v1.7.29
Server Version: v1.7.29
rc=0
```

只读版本接口响应，客户端与服务端版本一致；公开摘录仅保留版本行。

</details>

## 适用边界

未创建 containerd 任务或命名空间，未验证 CRI、kubelet 或应用生命周期。版本一致不等同业务链路验收。

## 清理回读

版本查询没有创建运行时对象；本轮所有自有实验资源已回收，保护服务和有限健康字段与实验前一致。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [shim-task](shim-task.md)
- [cri-sandbox](cri-sandbox.md)
- [runc-life](runc-life.md)
- [kubelet-sync](kubelet-sync.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
