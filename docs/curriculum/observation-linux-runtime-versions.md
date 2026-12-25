<a id="运行时的-clientserver-版本对照"></a>

# 版本命令分别问到了谁

runc 和 containerd 的二进制版本，与 ctr 读到的 Client、Server 版本，分别证明了什么？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/linux-runtime-versions/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：RHEL 9.6 / Linux 5.14.0-570.25.1.el9\_6.x86\_64 / x86\_64；cgroup v2，util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；runc 1.3.3，containerd 1.7.29。

## 观察 1

```bash
runc --version
containerd --version
```

<details>
<summary>看实测输出与解释</summary>

```text
runc=1.3.3；OCI spec=1.2.1
containerd=1.7.29
```

runc --version 与 containerd --version 分别读取二进制版本。本次是 runc 1.3.3、containerd 1.7.29，runc 同时报告 OCI spec 1.2.1。版本输出没有创建任务，也不能证明 CRI 或应用能启动。

</details>

## 观察 2

```bash
ctr version
```

<details>
<summary>看实测输出与解释</summary>

```text
Client Version: v1.7.29
Server Version: v1.7.29
rc=0
```

ctr version 读到了 Client 和 Server，两者均为 v1.7.29，rc=0 表示这次只读版本接口调用成功。它比只读二进制版本多确认了服务端接口响应，但没有走创建容器、kubelet 或业务请求。公开摘录只保留版本行。

</details>

## 适用边界

本组未创建 containerd 任务或命名空间，也未验证 CRI、kubelet 与应用生命周期。客户端和服务端版本一致，只能用于版本与接口对照。

## 清理回读

版本查询没有创建运行时对象。这组实验创建的其他资源也已回收，保护服务和有限健康字段与实验前一致。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [容器配置查得到，Task 列表里却没有它](shim-task.md)
- [业务容器重启了，Pod 的 IP 为什么没变？](cri-sandbox.md)
- [create 之后，程序启动了吗？](runc-life.md)
- [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
