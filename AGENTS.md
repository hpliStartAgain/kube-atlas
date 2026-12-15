# Kube Atlas 项目入口

Kube Atlas 面向学习 Linux 容器原理与 Kubernetes 排障的读者。项目目标与阶段见 [项目卡](docs/PROJECT.md)。

## 开始工作

1. 读取 [规范索引](docs/standards/index.md)、[SPEC 索引](specs/README.md)、当前 SPEC 和 [恢复记录](HANDOFF.md)。
2. 回读 `git status --short --untracked-files=all`、分支、HEAD 和远端，保留已有改动。新仓库可能尚无首个提交。
3. 将有设计含义的改动写入 SPEC，明确验收、负责人、写入路径和依赖；按已批准的范围实现。

## 项目约定

- 课程数据是课文、搜索和可读课程目录的单一编辑来源。数据契约修改须同步消费者与校验。
- 公开内容只使用公开来源和可分享的实验观察；实测、复盘改编与教学推演分别标注。版本、样本和限制与结论一起保留。
- 静态站点兼容子路径，学习记录保存在浏览器；输入按文本处理。实验包独立于网页运行，具有预检、资源限额和清理说明。
- 代码与工程说明使用 [MIT](LICENSE)，原创课程使用 [CC BY 4.0](LICENSE-CONTENT)。材料归属和署名见 [许可说明](docs/standards/licensing-and-attribution.md)。

## 验证与交付

针对当前变更运行适用检查，把命令、结果与覆盖范围记入 SPEC。运行前先确认命令和测试入口已存在；测试不能接触未授权的环境。实现、测试、发布与访问验收分别记录。提交、推送、远端创建和部署按各自授权执行。
