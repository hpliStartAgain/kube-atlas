# 维护与恢复

本页记录 Kube Atlas 当前工作区状态、已验证边界、未完成事项与接手恢复步骤。接手前先依次阅读 [项目入口](AGENTS.md)、[项目卡](docs/PROJECT.md)、[规范索引](docs/standards/index.md)、[SPEC 索引](specs/README.md) 与 [SPEC 0002](specs/0002-interactive-workbench.md)，再核对 `git status --short --untracked-files=all`、当前分支、HEAD 与远端状态。

## 公开基线与线上状态

- 公开仓库基线：`main` 分支提交 `280998dbb94281d3b3a0233c5ea94ad6f7d59fac`（首版 [SPEC 0001](specs/0001-public-learning-lab.md) 交付）。
- 线上发布状态：当前 [GitHub Pages](https://hplistartagain.github.io/kube-atlas/) 与既有独立静态入口仍运行首版静态树。本轮 SPEC 0002 升级**尚未提交、推送、部署或进行线上验收**。

## 当前本地未提交工作

当前本地工作区基于 `main` 基线保留完整的 SPEC 0002 候选改动（共 260 项公开候选输入，含基线 245 项与新增 15 项），均未提交：

| 文件范围 | 当前内容与状态 |
| --- | --- |
| `web/`（58 项） | 双主题页壳与 `?v=3` 缓存标识及 `importmap`、17 案五对象设备现场、19 课 104 对象职责图例（`web/models/lesson-scenes.js`）、手机课堂去图/返回、阶段命令解析 `probeCommand`、检索词补充、原创静态封面 `web/assets/kube-atlas.png` 及四项排版连线修订（`web/style.css`、`web/scene.css`、`web/explore.css`、`web/explore.js`） |
| `content/`、`labs/` 与生成产物（154 项） | 40 课、17 案、15 组 60 步实测解释与 5 份实验指南完成改写并统一重建；新增 9 项可选 `afterCommand`（均为补充检查）与 1 项 `probe-loop` 教学修复参数更正（`--type=strategic`）；74 页 `docs/curriculum/` 与两套 `web/downloads/*.zip`（22 成员中 7 项说明/观察更新，15 项脚本、测量与许可逐字保持）一致。内容版本 `03fe0fe4ae19a404b35ceac822bf6921346f8b86f4cecb3123b3ce8caba9a68b`，实测版本 `2cb42f8802354e4ed74c9bdb1d2f5d74bf9d1149ceb402fac7ed7813da315372` |
| `scripts/` 与 `tests/` | `scripts/build_validate.py` 新增 `afterCommand` 与跨阶段/处置命令归一冲突校验，`scripts/build_render.py` 同步读本渲染；测试新增 `tests/lesson_scenes.test.mjs`、`tests/ui_experience.py`、`tests/ui_phase_commands.py`、`tests/ui_workbench.py` |
| 公开文档与主图（11 项） | 更新 `README.md`、`docs/guide.md`、`docs/learning-paths.md`、`CONTRIBUTING.md`、`docs/standards/content-contract.md`、`docs/standards/licensing-and-attribution.md`、`docs/PROJECT.md`、`HANDOFF.md`、`specs/README.md`、`specs/0002-interactive-workbench.md` 与 `docs/assets/workbench.png`（1440×900，仅查 Pod 实机原图） |

## 已验证范围与待补项

| 类别 | 已完成验证与结论 | 适用边界与待补项 |
| --- | --- | --- |
| 构建、内容与公开文档静态检查 | `python3 -B scripts/build.py --check` 通过；`project_spec_tool.py check` 通过；27 项构建测试、122 项 Node 单测、2 组状态/档案校验通过；74 页课程书、1,608 个旧标题锚点、230 处来源投影、两 ZIP 22 成员及十份公开文档的相对链接、锚点与 89 处引用核对通过 | 静态与单测不能替代最终冻结候选的完整浏览器回归与线上访问检查 |
| 四项视觉修订前的双引擎全套 | Chromium 148.0.7778.96 全量 22 个入口通过，Chromium 与 WebKit 26.4 各完成 57/57 全量通关与相反方向根/子路径恢复；40 课手机读图往返与 19 课 976 + 9 拓扑 144 组件状态通过 | 发生在 `web/style.css`、`web/scene.css`、`web/explore.css`、`web/explore.js` 修订之前；仅作未受影响逻辑的前序继承，**不可冒充修后全套通关** |
| 四项视觉修订后的针对性复测 | 17 案 × 1440/390 共 34 组首查位置纵向位移均为 0 px；51 张案例现场图与首查输出核对通过；24 组双主题交互与禁存切换通过；56 格七路线折线零碰撞、344 个标题采样最低对比度 5.070:1；1021 个可靠像素样本通过（20 排除、33 不可可靠测量）；4 类旧档 × 根/子路径 8 组预检/恢复/刷新/续练/再导出通过；16 张读者原图验收通过 | 系统输入法候选窗、系统级辅助技术、正常动效全过程与未采样背景未测；不含最终冻结版双引擎完整复跑 |
| 独立门与公开发行 | 尚未执行 | 待在冻结最终候选上完成独立代码评审、同版双引擎全套浏览器独立验收、提交推送、两处公开静态入口切换、线上匿名回读与回退验证 |

## 下一动作

next_action：保持现有 260 项候选内容与生成物一致，锁定最终冻结候选清单与摘要；在最终冻结候选上执行独立代码评审与双引擎全套浏览器独立验收；确认全部阻断清零且获得发布授权后，按发布流程更新 `main`、`gh-pages` 与既有独立静态入口，完成双侧匿名回读与回退核验，最后回写 `docs/PROJECT.md`、`HANDOFF.md`、`specs/README.md` 与 `specs/0002-interactive-workbench.md` 的完成状态。

## 维护与发布后核对约定

- 日常课程或实测修改只在 `content/` 与 `labs/` 进行，按 [贡献说明](CONTRIBUTING.md) 重建与校验，不要手改生成目录。涉及阶段查询、命令归一、修订号或档案兼容的规则以 [内容与数据契约](docs/standards/content-contract.md) 为准。
- 提交、推送、部署均须按对应授权分别执行，不沿用历史发布授权代替本轮审批。发布前先留存上一份完整静态树作为回退点。
- 发布后执行 `git fetch origin`，比较 `git rev-parse origin/main:web` 与 `git rev-parse 'origin/gh-pages^{tree}'` 确认两者一致；再在两处公开入口验证默认页面、缓存切换、深链、[两个 Pod 都是 Ready，为什么首页还打不开？](https://hplistartagain.github.io/kube-atlas/#/case/service-selector) 排查与复查流程、两套 ZIP 下载以及 [JSON 导出、预检导入、合并与替换](docs/guide.md#json-导出预检导入合并与替换)。
- 若实验环境与前提不符、无法确认对象归属或无法保证清理，立即停止相应隔离实验。学习记录与本地环境信息由学习者自行保管，不得进入公开仓库。
