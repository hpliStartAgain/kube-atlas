# Kube Atlas

**两个 Pod 都是 Ready，为什么首页还打不开？**

15:20，客户端访问 `atlas-web`，`curl` 返回错误码 7。两个 Pod 都在运行，重启次数都是 0。如果只够再查一项，你想看哪一行输出？

[接手这起故障](https://hplistartagain.github.io/kube-atlas/#/case/service-selector) · [从 Linux 内核开始](https://hplistartagain.github.io/kube-atlas/#/learn/ns-handles) · [按症状选案](https://hplistartagain.github.io/kube-atlas/#/cases) · [直接读课程书](docs/curriculum/README.md)

[![查过 Pod 后，web-a 和 web-b 都显示 app=web，Service 和 EndpointSlice 仍待检查](docs/assets/workbench.png)](https://hplistartagain.github.io/kube-atlas/#/case/service-selector)

*选「看 Pod 标签和就绪状态」，点「运行检查」，就能看到图中的 `app=web`。再点中间的 Service，看看它要找的标签。*

## 试着接一次班

1. **找出两条请求的差别。** 从同一个客户端直连 Pod，再访问 Service。点图上的设备可以选检查项。如果习惯用命令行，在「命令和输出」输入 `help` 就能看到可用命令。
2. **决定改哪里。** 把 Pod 标签、Service 配置和端点清单放在一起看。选一个能解释现象的原因，再试修复。判断错了也能继续查，事后可以回看当时的选择。
3. **回到报障的客户端。** 修完后重查端点，再发一次最初失败的请求。两项都验证过，这次演练才算完成。还有一个相似的现场值得对照，见[端点 Ready，还要对照目标端口](https://hplistartagain.github.io/kube-atlas/#/labs/k8s-service-targetport/0)。

命令在浏览器里回放，改动条件后由教学模型推算结果。练习不会连接你的集群。默认夜间外观，读长文时可以切换到亮色。

## 40 节原理课，17 起值班演练

沿着[七条学习路线](docs/learning-paths.md)从一个进程走到集群，或在[课程地图](https://hplistartagain.github.io/kube-atlas/#/courses)挑一道手头的问题。原理课先请你猜会看到什么，运行后再对照命令输出。网站和 [Markdown 课程书](docs/curriculum/README.md) 共用一份课文。

| 想搞清楚的问题 | 可以动手试的内容 | 课程书 |
| --- | --- | --- |
| 进程看到了什么，又受什么限制？ | 从 [PID 是 1，进程列表却像在宿主机](https://hplistartagain.github.io/kube-atlas/#/learn/pid-proc) 开始。重新挂载 `/proc` 后，哪一行变了？ | [Linux 内核 · 11 课](docs/curriculum/README.md#从进程到文件系统) |
| 一个进程怎样成为联网的容器？ | 先[从一个程序装出 OCI Bundle](https://hplistartagain.github.io/kube-atlas/#/learn/oci-bundle)，再看 [runc 何时启动它](https://hplistartagain.github.io/kube-atlas/#/learn/runc-life) | [容器运行时 · 11 课](docs/curriculum/README.md#从手工容器到容器网络) |
| API 接受请求之后，谁让 Pod 跑起来？ | 在 [apply 成功后，Pod 还在等谁？](https://hplistartagain.github.io/kube-atlas/#/learn/pod-journey) 追踪对象的创建，再看[探针如何改变就绪状态](https://hplistartagain.github.io/kube-atlas/#/learn/probes) | [Kubernetes · 18 课](docs/curriculum/README.md#从-api-对象到请求成功) |
| 值班时如何排除相似的解释？ | 进入 [值班演练](https://hplistartagain.github.io/kube-atlas/#/cases) 按症状选案，区分 DNS 延迟、CPU 限流、调度抢占、存储挂载与控制面过载 | [值班演练 · 17 案](docs/curriculum/README.md#值班演练) |

## 试改一个条件，再看结果

[HPA 在算什么，PDB 又在等什么](https://hplistartagain.github.io/kube-atlas/#/learn/hpa-pdb) 里有 4 个就绪的 Pod，每个都在用 `100m` CPU。点「试改条件」，把目标利用率留在 50%，只把单个 Pod 的 CPU 请求量从 `100m` 改为 `200m`。实际用量没变，为什么 HPA 算出的原始推荐副本数从 8 变成了 4？

还可以试试[发布 3.8.0 后，订单服务一直在重启](https://hplistartagain.github.io/kube-atlas/#/case/probe-loop)。查完关键证据后，固定 44 秒的启动耗时，再给应用留足启动时间。重启次数会怎么变？

## 从实测回放到隔离复现

[实测回放目录](docs/curriculum/README.md#实测回放) 收录 15 组实验、60 步原始观察。可以逐步查看当时的环境、命令和脱敏输出。

- [把文件层、进程和私有网络接起来](https://hplistartagain.github.io/kube-atlas/#/labs/linux-container-stack/0)。从 OverlayFS 里的一个文件读到 `runc` 容器的 HTTP 响应。关掉一侧网桥端口，再打开它，比较三次请求和同一进程的状态。
- [请求成功了，最新发布完成了吗](docs/curriculum/observation-k8s-rollout-stall.md)。旧副本还能回包，新版本却已经超时。对照[发布进度和业务响应，分别看](https://hplistartagain.github.io/kube-atlas/#/learn/rollout)，查哪一个条件先变了。

[课程与实测覆盖表](docs/curriculum/coverage.md) 列出每课能对照的实验。另有 6 起演练取材于公开复盘或上游讨论，演练中的对象、日志和数值为教学模拟。[许可与署名](docs/standards/licensing-and-attribution.md) 列出了原文和改编范围。

要亲自运行脚本，请使用有权操作、用完可以销毁的隔离环境。先按指南预览将要创建的资源，核对权限、资源上限和清理方法。

| 环境 | 实验指南 | 下载 |
| --- | --- | --- |
| Linux | [容器基础](labs/linux/README.md) · [联网的 runc 容器](labs/linux/container.md) · [线程数与内存来源](labs/linux/resources.md) | [Linux 实验包](https://hplistartagain.github.io/kube-atlas/downloads/linux.zip) |
| Kubernetes | [单变量排障](labs/kubernetes/README.md) · [滚动发布停滞](labs/kubernetes/rollout.md) | [Kubernetes 实验包](https://hplistartagain.github.io/kube-atlas/downloads/kubernetes.zip) |

## 保存与迁移学习记录

进度和笔记保存在当前浏览器里，按站点和路径分开存放，不上传服务器。换设备、换入口或清理浏览器数据前，打开[学习记录](https://hplistartagain.github.io/kube-atlas/#/records)，点「导出 JSON」。在新入口点「导入记录」，看过预览再确认。

- **合并**会保留两边的练习，按导入文件的进度继续。同一次练习若有两个不同版本，页面会提示冲突，请先分别备份。
- **替换**会用导入文件覆盖当前入口的全部练习和笔记，操作前先备份。

JSON 用来恢复进度，Markdown 用来读复盘。外观偏好保存在本机，随时可以独立切换。笔记里请勿写入真实凭据或敏感日志。

## 在本地运行

克隆仓库后，在项目根目录运行以下命令。构建与本地预览只依赖 Python 3 标准库。

```bash
python3 scripts/build.py
python3 scripts/build.py --check
python3 -m http.server 8000 --bind 127.0.0.1 --directory web
```

打开 [本地站点](http://127.0.0.1:8000/)（默认进入 `#/case/service-selector`）。离线阅读可直接打开 [Markdown 课程书](docs/curriculum/README.md)。子路径托管、手机读图、档案迁移与隔离实验细则见 [使用与运维指南](docs/guide.md)。

## 贡献与许可

在你的环境里看到了不同结果？欢迎带上版本和脱敏输出，[一起修订课程](CONTRIBUTING.md)。应用代码、脚本、测试与工程说明采用 [MIT](LICENSE) 许可，原创课程文字、问题、题解、排障叙述与教学图示采用 [CC BY 4.0](LICENSE-CONTENT) 许可，允许署名转载、改编与商业使用。第三方资料保留各自原许可，具体边界与署名示例见 [许可与署名](docs/standards/licensing-and-attribution.md)。
