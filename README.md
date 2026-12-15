# Kube Atlas

**两个 Pod 都是 `1/1 Running`，为什么首页还是连不上？**

值班告警响了。客户端访问 Service 失败，直连两个后端却都能收到响应。下一步先看哪个对象？拿到什么证据之后，才有理由动手修复？

[进入排障演练](https://hplistartagain.github.io/kube-atlas/#/case/service-selector) · [从 Linux 开始](https://hplistartagain.github.io/kube-atlas/#/learn/ns-handles) · [按症状选案](https://hplistartagain.github.io/kube-atlas/#/cases) · [直接读课程书](docs/curriculum/README.md)

[![Service 演练中的一次取证。两个后端都能直连，Service 请求失败。图上仍保留未查对象。](docs/assets/workbench.png)](https://hplistartagain.github.io/kube-atlas/#/case/service-selector)

## 试着接一次班

1. 打开[调查现场](https://hplistartagain.github.io/kube-atlas/#/case/service-selector)，选一项检查并执行。也可以在观察终端输入页面列出的命令。每查一步，图上会区分已观察到的结果、推断和未知项。
2. 提交假设，选一种处置。先猜错也没关系，记录里会保留你走过的路。收齐证据后，试试改变端口或就绪副本数，看看哪种故障也会造成相似的症状。
3. 修复后重新检查端点，再从客户端发请求。两项都有新证据，这起演练才算完成。最后去[实测回放](https://hplistartagain.github.io/kube-atlas/#/labs/k8s-service-targetport/0)比较另一种故障，看看两个端点都 Ready 时，连接为什么仍可能失败。

浏览器里的终端只回放已收录的输出。推演时，参数变化会重算模型结果。两种操作都不会连接你的主机或集群。

## 40 节原理课，17 起值班演练

可以按[七条学习路线](docs/learning-paths.md)顺着学，也可以带着某个问题直接进入[课程地图](https://hplistartagain.github.io/kube-atlas/#/courses)。原理课里先预测，再操作，把观察和机制对照起来，最后换一个场景检验判断。

| 想搞清楚的问题 | 可以动手试的内容 | 课程书 |
| --- | --- | --- |
| 进程看到了什么，又受什么限制？ | [比较 PID 1 和 procfs 视角](https://hplistartagain.github.io/kube-atlas/#/learn/pid-proc)，改变 cgroup 配额，观察 OverlayFS 的写入层 | [Linux 内核 · 11 课](docs/curriculum/README.md#从进程到文件系统) |
| 一个进程怎样成为联网的容器？ | [组装 OCI bundle](https://hplistartagain.github.io/kube-atlas/#/learn/oci-bundle)，逐步启动 runc，追踪 containerd、CRI、veth 与网桥 | [运行时与网络 · 11 课](docs/curriculum/README.md#从手工容器到容器网络) |
| API 接受请求之后，谁让 Pod 跑起来？ | [跟踪 Pod 的创建过程](https://hplistartagain.github.io/kube-atlas/#/learn/pod-journey)，让 WATCH 断线，改变探针结果，跟踪调度、挂载和流量 | [Kubernetes · 18 课](docs/curriculum/README.md#从-api-对象到请求成功) |
| 值班时如何排除相似的解释？ | [从症状接班](https://hplistartagain.github.io/kube-atlas/#/cases)，区分 DNS 延迟、CPU 限流、调度抢占、存储异常与控制面过载 | [值班演练 · 17 案](docs/curriculum/README.md#值班演练) |

## 改变一个条件，再看结果

[HPA 为什么建议扩容？](https://hplistartagain.github.io/kube-atlas/#/learn/hpa-pdb) 在「改变条件」里把每个 Pod 的 CPU 请求量从 100m 改为 200m，保持实际用量和目标利用率不变。观察推荐副本数，再读一次计算过程。[启动探针演练](https://hplistartagain.github.io/kube-atlas/#/case/probe-loop)则让你比较启动耗时与探针的判定窗口。收齐关键证据后，可以把任意一组设为参照，找出真正改变结果的条件。

## 从回放到复现

[实测目录](docs/curriculum/README.md#实测回放)收录了 15 组实验的 60 步观察，保留命令、现象、版本和清理结果。

- 在[联网容器综合实验](https://hplistartagain.github.io/kube-atlas/#/labs/linux-container-stack/0)中，把一个文件写进 OverlayFS，启动 runc 容器，通过 veth 和网桥读回这个文件。只关闭一个桥端口，进程和请求分别会怎样？
- [滚动发布超时](docs/curriculum/observation-k8s-rollout-stall.md)的那一刻，旧副本仍在返回成功响应。回放里可以分别查看发布条件和客户端结果，再对照[滚动发布模型](https://hplistartagain.github.io/kube-atlas/#/learn/rollout)调整条件。

[覆盖表](docs/curriculum/coverage.md)标出了各课能对照的实测范围。6 起演练取材于公开复盘或上游讨论，练习里的日志、对象与数值为教学模拟。每案都列出[原始来源与改编范围](docs/standards/licensing-and-attribution.md)。

在自己的隔离环境复现时，先读指南并预览实验计划，确认权限、资源预算和清理条件。

- [Linux 指南](labs/linux/README.md) · [组装可访问的 runc 容器](labs/linux/container.md) · [下载 Linux 实验包](https://hplistartagain.github.io/kube-atlas/downloads/linux.zip)
- [Kubernetes 指南](labs/kubernetes/README.md) · [下载 Kubernetes 实验包](https://hplistartagain.github.io/kube-atlas/downloads/kubernetes.zip)

## 保留学习记录

[学习记录](https://hplistartagain.github.io/kube-atlas/#/records)里的操作、判断和笔记只保存在当前浏览器。换设备、换站点或清理浏览器数据前，先导出 JSON，到新入口预览后再恢复。Markdown 适合保留可读的复盘。请勿将真实集群凭据或敏感日志写入笔记。

## 在本地运行

克隆仓库后，在项目根目录运行以下命令。构建和本地预览只用 Python 标准库。

```bash
python3 scripts/build.py
python3 scripts/build.py --check
python3 -m http.server 8000 --bind 127.0.0.1 --directory web
```

打开 [本地站点](http://127.0.0.1:8000/)。离线阅读可直接打开 [Markdown 课程书](docs/curriculum/README.md)。两种形式都由同一份课程源数据生成。子路径托管、档案迁移与恢复见[使用指南](docs/guide.md)。

## 贡献与许可

欢迎带着可验证的反例来[修订课程](CONTRIBUTING.md)。代码、实验脚本和工程说明采用 [MIT](LICENSE)，原创课程、题解和教学图示采用 [CC BY 4.0](LICENSE-CONTENT)，允许署名转载和改编。第三方资料保留各自权利，具体范围和署名示例见[许可与署名](docs/standards/licensing-and-attribution.md)。
