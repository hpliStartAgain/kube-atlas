# 使用与运维指南

第一次来，可以先[查一次请求失败](https://hplistartagain.github.io/kube-atlas/#/case/service-selector)。在终端输入命令，从输出里留下依据，再写一句判断。如果要换设备继续，先去[学习记录](https://hplistartagain.github.io/kube-atlas/#/records)导出 JSON。

在线练习直接在浏览器里进行。下面也介绍如何自己托管课程，以及如何在隔离环境中复现实验。

## 1. 本地运行与静态自托管

站点通过浏览器 ES 模块和相对路径读取数据与下载包，必须经由 HTTP 或 HTTPS 访问，不能直接双击打开 `web/index.html`。本地运行仅需 Python 3 标准库。

### 本地根路径运行

在仓库根目录生成静态数据并启动本机监听，随后打开 `http://127.0.0.1:8000/`（默认打开首页），或直接访问第一课 `http://127.0.0.1:8000/#/learn/process-birth`。

```bash
python3 scripts/build.py
python3 scripts/build.py --check
python3 -m http.server 8000 --bind 127.0.0.1 --directory web
```

### 本地子路径托管示例

如果需要验证独立子路径（例如 `/kube-atlas/`），先创建独占临时目录，将 `web/` 全部内容（包含隐藏文件 `.nojekyll`）复制到其中的 `kube-atlas/` 子目录，再启动静态服务。

```bash
STAGE="$(mktemp -d)"
mkdir -p "$STAGE/kube-atlas"
cp -R web/. "$STAGE/kube-atlas/"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$STAGE"
```

在浏览器访问 `http://127.0.0.1:8000/kube-atlas/`（保留末尾斜杠）。验证结束后停止监听并清理临时目录 `rm -rf "$STAGE"`。

### 静态服务器部署与回退

将经 `python3 scripts/build.py --check` 校验后的完整 `web/` 目录整体发布到静态服务器，保持 `data/`、`downloads/`、`assets/`、`models/`、`sim/`、`figures/`、`fonts/`、`ui/`、`index.html` 与 `.nojekyll` 同版本一致。应用不依赖任何后端命令执行服务。

站点可映射到根路径或 `/kube-atlas/` 等独立子路径，子路径入口应保留目录末尾斜杠。站内使用 hash 路由（`#/case/...`、`#/learn/...`、`#/labs/...`），无需把非 hash 路径重写回首页；服务器正确返回 HTML、CSS、JavaScript ES 模块、SVG、PNG、JSON 与 ZIP 的 `Content-Type` 即可。`web/index.html` 对站内样式、图标、入口脚本与 `importmap` 使用统一的缓存版本标识（当前为 `?v=5`），读者正常访问站点无需手动在 URL 后拼接查询参数。

更新版本时，先在独立目录放置新的完整静态树并核对资源、页面交互与实验包下载，再切换访问映射；保留上一份完整静态树，需要回退时整体切回。当前内容版本与实测版本记录在 `web/data/version.json` 中。

## 2. 导航、外观与选题

顶部可以打开「课程」「值班」「实测」与「我的记录」。首页的海图按故障类型画出七条航线；选中一条后，旁边列出该回来读的课和值班。方向键可切换航线，Tab 可聚焦图中的课程。手机使用下拉选择器切换单条航线。

课程页按十部分列出全部 70 课，每课标着读到哪里。开头的「继续」回到上次读到的小节；读完一课后，它指向下一课。每部分末尾列出「学到这里可以接的班」。标着「正在写」的课还不能点开。页尾的「按故障回来查课」与首页海图是同一份清单。

值班簿按课文的 order 排列。时间来自案例原文；原文用某项变更描述时机时，列表保留该说法。点击告警单即可接手。搜索可用 `Cmd+K` / `Ctrl+K` 打开，方向键选择结果、Enter 进入、Esc 关闭。全文数据在首次打开搜索时加载。标题里有这个词的排在最前，最多列出 30 条。

默认采用夜间外观，点击「亮色」或「夜间」切换。偏好按部署路径保存在 `kube-atlas:appearance:v1:<目录路径>`，与学习记录分开。在拒绝存储的浏览器里，当前页面仍可切换。

## 3. 演练与课文

### 自由终端与恢复

案例页包含指标曲线、终端、逐步显出的对象图与判断区。终端运行确定性的教学集群模型，不连接外部主机。命令可以自由输入，Tab 和可点的补全词补齐输入，方向键上、下翻看历史。单条命令最多 2000 字符。终端 Shift+Tab 正常移出，空输入或 Esc 后的 Tab 也正常移出；补全一次后可继续用 Tab 导航。长输出先显示 200 行，可展开全部。

命令会推进演练时钟。查询在曲线上留下短线，集群改动留下长线；恢复后，故障时段仍保留橙红色。图只显示已经查过的对象和读数。

从输出下面选择「当作依据」，写一句自己的判断，再点击「宣布恢复」。判断文字不自动批改；收工取决于集群状态恢复、最后一次改动后一次成功的本案查询、非空判断和已选依据。未重看的复验项目会列在复盘中。缺少条件时，判断区会说明下一件要做的事。终端空输入时提供本案命名空间的起手查询和本案工具。点击工具填入用法，点击「能用的命令」运行 help；工具列表由引擎提供。超过 12 条命令的复盘先展示首尾和改动类操作，完整路径可展开。

「问问同事」逐次给出方向、对象和命令，提示次数会保留在记录里。

收工后，同一页展开调查路线、机制、常见误判、各项处置的影响、适用范围和相关课程。「从头来过」会新建一次尝试，原来的事件与笔记仍保留。

### 课文

课文是单栏长文，机制图、命令输出和「先猜一下」都放在讲到它们的地方。滚动到一个小节，就记下读到了这里；预测作答后立刻给出解释，答错可以改选，不答也能往下读。每个小节都翻到、课后题答对后，这一课记为读完。图上的操作不写学习记录。

课文后面依次是课后题、用得上这一课的值班、来源、笔记和前后两课。小节有独立地址，形如 `#/learn/pid-proc/3`。

有些课重写过。读旧版时的作答、笔记和完成状态都留在「我的记录」里，新版从头计进度，课文末尾有打开旧版记录的入口。

### 尚未重写的旧课

旧课从一个问题和可操作机制图开始，往下依次是步骤、深读、课后题、复现、来源和笔记。

没有预测题的步骤直接展示命令、输出和讲解，读到该步骤时自动记下阅读记录。有预测题的步骤以「先猜一下」放在段落旁，作答后立刻展开输出、讲解与题解；也可以选择「直接看结果」，跳过预测。未作答的预测不妨碍继续往下读，作答后仍可改选。各步读过、课后题答对后，该课记为完成。

本页目录只用于阅读定位。`note` 与观察依据放在折叠说明中。课程书与网页读取同一份课程来源，命令、输出、版本与实验边界保持一致。

### 笔记与真机复现

笔记保存在当前尝试中，最多 12000 字符。网页完成表示浏览器内练习完成；真机操作需按「到真机上对一遍」中的环境、预检与清理说明另行执行。

## 4. 学习记录与档案恢复

### 容量上限与按路径隔离存储

「我的记录」将案例与课程分开，同一条目的多轮练习放在一起，当前轮次先展示，其他轮次可展开。可回看有序输出、判断、旧版模型参数与笔记，也可选择一次尝试继续。仅浏览页面不会改动事件顺序。

学习记录保存在当前浏览器的 localStorage 中，不上传服务器。每个路径下的档案最多 2 MiB、300 次尝试、单次 2000 个事件、总计 20000 个事件。记录由事件重新计算；档案格式仍是 kube-atlas、version 1。重写过的课修订号升为 2，修订号 1 的旧记录照常校验、合并和回看。

存储键为 `kube-atlas:v1:<目录路径>`。不同协议、域名、端口和子路径的记录彼此独立。同源其他脚本仍可能读取该来源的 localStorage，笔记中不要写凭据或其他敏感信息。

### JSON 导出、预检导入、合并与替换

1. 在「我的记录」点击「导出 JSON」备份当前档案。
2. 在目标入口点击「导入 JSON」，选择文件。预检先校验格式、容量、条目修订、事件序号、时间与旧模型参数，显示尝试数和事件数。
3. 点击「合并记录」保留两边独有尝试。相同尝试 ID 仅在完整对象一致时去重；事件或笔记不同会提示冲突，不拼接同一次尝试。
4. 要整体覆盖时，先导出备份，再点击「替换当前记录」，在第二个弹窗确认。替换会覆盖当前路径的全部练习和笔记。

首页只读取档案格式与最近条目的基本信息；停留、切换外观或关闭首页不会改写练习存储键。进入一案或一课时，只载入并回放该条目的记录；进入「我的记录」时再回放全部条目。单轮记录无法读取时，会单独标出并提供导出，其余轮次仍可继续。

旧档可以回看和继续。旧案例中的 probe 与已生效 fix 通过同一引擎恢复集群，旧档已完成的仍保留完成状态。model、inspect、compare 用于校验和历史回看，校验代码按需加载。

### 存储异常、并发与清理

首页发现档案 JSON 或版本无效时，当场保留原字符串并另存备份，可点击「下载损坏档原文」。停在首页期间不改写练习存储键，进入练习后从空记录开始；「导出 JSON」导出本轮记录。备份写入失败时，本轮留在页面内，离开前分别下载旧档原文和本轮记录。同一路径的其他标签页更新记录时，仍待回放的首页接收新档；已在练习的页面暂停保存，先导出这页的记录，再刷新。

「清理记录」需在弹窗确认，范围只限当前路径的练习和笔记；外观偏好保留。清理前先导出 JSON。

## 5. 输入与本机隐私

命令、判断和笔记按文本显示。站点没有账号，不上传学习记录或终端输入。页脚的「记录保存说明」随时说明存储位置与迁移方式。

复制课程命令依赖浏览器剪贴板权限。浏览器拒绝写入时，可直接选中终端里的命令复制。公开自托管建议使用 HTTPS。

## 6. 实测回放与两套隔离实验包

「实测」（`#/labs`）以只读长文方式展示已收录的 15 组共 60 步观察（Linux 9 组 35 步、Kubernetes 6 组 25 步），保留命令、脱敏输出、图示、环境版本、适用边界与清理记录，网页不执行外部命令。目录按 Linux 与 Kubernetes 分组，采集日期集中展示；各组以具体操作命名阶段，并列呈现原始输出中有变化的读数；与结论相关的不变项会附说明。复合输出保留完整行，字段可追溯到对应步骤。每组详情页在同一页展示命令、原始输出、解释、环境和清理；旧 `#/labs/:id/:step` 链接仍定位到对应步骤，步骤号从 0 开始。全部实测条目与课程关联以 [实测回放目录](curriculum/README.md#实测回放) 和 [课程与实测覆盖表](curriculum/coverage.md) 为准。

阅读回放时请留意三项边界：

1. 课程关联某条实测仅表示可对照该单变量观察，不代表全部课程和 17 案均已现场实测；历史实测保留采集日期与环境版本，课程文字改写未新增现场测量。
2. 分次读取的观测（例如分别查询 Pod 状态与 `EndpointSlice`、分别读取 `memory.stat` 与 `memory.current`，或比较修复前后不同副本日志与不同时间窗的审计日志）不是原子快照，不能用于推断传播耗时，也不能把总内存简化为 `anon + file`；Pod UID、CRI sandbox ID 与容器 ID 须逐项核对。
3. 滚动发布实测样本 [请求成功了，最新发布完成了吗](curriculum/observation-k8s-rollout-stall.md)（`k8s-rollout-stall`）仅验证单节点单副本 readiness 探针引用变化，与 `rollout` 课步骤和 `rollout-stuck` 模拟演练相互独立。

站内「实测」页提供 `linux.zip` 与 `kubernetes.zip` 下载，也可直接进入仓库 `labs/linux/` 与 `labs/kubernetes/` 目录阅读。所有脚本默认仅打印预览清单，不创建对象、不连接集群，仅可在自己有权操作且可丢弃的隔离环境执行；本地产生的输出与回执可能含环境对象标识，分享前须自行脱敏。

### Linux 实验包

Linux 实验包包含三份正式指南与三个独立脚本。先在解压目录运行对应预览命令，再按该组指南核对环境。

- **[Linux 容器基础实验包](../labs/linux/README.md)（`linux-lab.py`）**：覆盖 PID/procfs、cgroup v2 CPU 配额、OverlayFS、veth/bridge、独立 `runc` 生命周期与 `containerd` 只读版本接口。需可丢弃 Linux、root、已启用 `cpu memory pids` 的 cgroup v2、至少 512 MiB 可用磁盘、Go 1.18 或更新版本（编译随附 `lab-init.go`）及指南列明工具；父 cgroup 上限 1 核、256 MiB、64 tasks、`swap=0`，总时限 180 秒。不要单独调用脚本内部的 `--internal` 分支。
- **[线程数与内存来源](../labs/linux/resources.md)（`resource-lab.py`）**：覆盖线程任务计数与匿名映射、普通文件内存记账（未触发 OOM 或任务耗尽）。无需 Go，另需 `/opt` 为普通文件系统、至少 512 MiB 可用磁盘与 1 GiB 可用内存；受测子树上限 1 核、128 MiB、16 tasks、`swap=0`，总时限 60 秒。
- **[从 Linux 机制组装一个可访问的 runc 容器](../labs/linux/container.md)（`container-lab.py`）**：把固定程序装入只读根文件系统，经私有网桥访问并对照桥端口中断与恢复。预览命令为 `python3 container-lab.py`，按指南使用 `container-init.go` 编译服务与客户端；父 cgroup 上限 1 核、256 MiB、64 tasks、`swap=0`，总时限 90 秒。

```bash
# 基础实验预览、编译与执行（非 amd64 架构请按目标调整 GOARCH）
python3 linux-lab.py
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -p 2 -trimpath -ldflags='-s -w' -o lab-init lab-init.go
sudo python3 linux-lab.py --run --consent disposable-linux --binary ./lab-init > my-observations.json

# 线程与内存补充预览与执行
python3 resource-lab.py
sudo python3 resource-lab.py --run --consent disposable-linux > resource-observations.json
```

每组脚本使用独占目录与自有 cgroup。结束后按对应指南核对本次创建的进程、运行时对象、资源组、挂载和目录。若遇到控制器缺失、容量不足、挂载无法卸载、组未清空或对象归属不明，脚本会停止删除并保留对象，先依据输出核对归属再处置。

### Kubernetes 实验包

Kubernetes 实验包包含两份正式指南与两套独立脚本，基础 `lab.py` 不执行滚动发布实验。

- **[Kubernetes 单变量排障实验](../labs/kubernetes/README.md)（`lab.py`）**：覆盖 Service `selector`、`targetPort`、`readiness`、单节点调度与可选节点侧 CRI/Task/cgroup 只读关联。需可丢弃**单节点**测试集群（拒绝多节点）、Python 3、`kubectl`、已有 kubeconfig/context，以及节点预缓存的 BusyBox 镜像（`imagePullPolicy: Never`，不拉取镜像）。4 个 Pod 各申请 `10m / 16 MiB`，限制 `100m / 32 MiB`、8 MiB 临时存储与 1 MiB `emptyDir`。普通实验不要求宿主 root；仅在获授权且直接位于实验节点时才追加 `--runtime-readback`。
- **[服务仍回包，滚动发布为何没有完成](../labs/kubernetes/rollout.md)（`rollout-lab.py`）**：仅修改自建单副本 Deployment 的 readiness 探针引用（`/work/ready` ↔ `/work/not-ready`），核对 `generation` / `observedGeneration`、`ProgressDeadlineExceeded` 与 `Available=True` 共存及恢复后复用原 ReplicaSet。最多同时运行 2 个服务端与 1 个客户端，容器 limits 合计 `300m / 96 MiB`，主体最多 300 秒、回收最多另用 150 秒；Deployment 模板不使用 `activeDeadlineSeconds`。

运行前先执行 `python3 lab.py > manifest-preview.json` 或 `python3 rollout-lab.py` 审阅清单，确认单节点 context、kubeconfig 路径与节点 UID 后，再按两份指南传入 `--execute`、`--confirm-target`、`--confirm-node-uid` 与 `--accept-temporary-namespace` 执行并保存 JSONL 回执。

正常结束或可处理异常均会核对 Namespace UID、所有权标签与对象清单后精确删除本次 Namespace，不强删、不改 finalizer、不触碰其他 Namespace。`activeDeadlineSeconds` 只终止 Pod，不会删除 Namespace。如执行中断，先用 `--cleanup-receipt receipt.jsonl`（滚动发布为 `--cleanup-receipt rollout-receipt.jsonl`）预览，核对 `namespace_created` 中的 UID 后再按指南显式执行清理；发现未知对象、UID 漂移或缺失创建回执时立即停止并交由管理员核对，严禁按名称批量删除。

## 7. 贡献与双许可署名

如需纠偏内容、补充来源或改进交互，请阅读 [贡献说明](../CONTRIBUTING.md)。本项目代码、脚本、测试与工程说明采用 [MIT](../LICENSE)，原创课程文字、问题、题解、排障叙述与教学图示采用 [CC BY 4.0](../LICENSE-CONTENT)，外部复盘与官方文档沿用各自原许可。转载或改编原创课程时须保留作者（`hpliStartAgain and contributors`）、题名、来源链接、CC BY 4.0 许可链接与修改说明，详见 [许可与署名](standards/licensing-and-attribution.md)。


## 浏览器与 HTTP 入口

站点的兼容性下限设为 Chrome/Edge 111、Firefox 113、Safari 16.4；这些版本具备当前使用的原生模块、import maps、structuredClone 和基础配色能力。实际验收仍以测试记录中的浏览器版本为准，不能把 API 版本表当成全部浏览器已实测通过。[import maps 兼容表](https://web-platform-dx.github.io/web-features-explorer/features/import-maps/)、[color-mix 兼容表](https://developer.chrome.com/docs/css-ui/css-color-mix)。

structuredClone 本身从 Chrome/Edge 98、Firefox 94、Safari 15.4 起可用，且不要求安全上下文。[兼容数据](https://github.com/mdn/browser-compat-data/blob/main/api/_globals/structuredClone.json)。

HTTP 入口使用同一套学习记录和坏档保护。ID 生成会在 randomUUID 不可用时使用本地唯一标识回退。复制优先使用 Clipboard API，不可用或被拒绝时通过选中文本复制；自动复制仍失败时显示已选中的文本和手动复制提示。下载和导入使用 Blob、文件输入与浏览器下载，不要求文件选择器权限。
