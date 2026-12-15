# 维护与恢复

2026 年 12 月 15 日启动的 [SPEC 0001](specs/0001-public-learning-lab.md) 将课程源数据、互动模型、值班演练和两类隔离实验包集成到同一静态站点。首版使用 MIT 和 CC BY 4.0 分别授权代码与原创课程。

## 工作区

以当前 `main` 分支和工作区为准。接手前先看 [项目入口](AGENTS.md)、[项目卡](docs/PROJECT.md)、[规范索引](docs/standards/index.md) 和 [SPEC 索引](specs/README.md)，核对分支、提交、远端与未提交文件。保留尚未确认归属的改动。

按 `content/` 的四个分册分别维护课程源文件。交互界面和 `web/models*` 由不同负责人维护。生成数据、课文和下载包统一由构建入口更新，实验脚本按平台分开维护。共享文件在内容集成时统一处理。

## 当前进度

首版已发布。`main` 包含课程源文件、[课程书](docs/curriculum/README.md)、站点与两套实验包。`gh-pages` 的根目录对应 `main` 的 `web/`，由 [GitHub Pages](https://hplistartagain.github.io/kube-atlas/) 提供访问。独立静态站发布同一份文件。验证范围见 [SPEC 0001](specs/0001-public-learning-lab.md#验证与证据)。

## 下一动作

next_action 更新前按照[贡献说明](CONTRIBUTING.md)重建并检查课程。若修订改变事件顺序、正确答案或完成条件，按[内容契约](docs/standards/content-contract.md)核对修订号和旧档案的兼容性。

发布后用 `git fetch origin` 更新远端引用，再比较 `git rev-parse origin/main:web` 和 `git rev-parse 'origin/gh-pages^{tree}'`。两者相同表示发布分支与源码中的站点文件一致。再实际打开 [Service 演练](https://hplistartagain.github.io/kube-atlas/#/case/service-selector)，检查客户端请求、下载包和[跨入口恢复](docs/guide.md#json-导出预检导入合并与替换)。

若环境与实验条件不符、无法确认资源归属或无法保证清理，停止相应实测。发布前核对候选内容、公开范围、版本和回退路径。学习记录和本地环境信息仅由学习者自行保管。
