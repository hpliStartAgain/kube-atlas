# 兼容性样本

`legacy-incidents.json` 保存提交 `5a26196` 的 17 案源数据，供引擎兼容性测试独立读取。

`legacy-ui-archive.json` 由同版本的公开页面实际操作、保存笔记并点击导出所得，包含一轮完成和一轮待复查的 Service 练习。`ui_case_archive.py` 默认使用它检查导入、回看、续练和子路径迁移。维护者可在保留该 Git 提交的仓库中加 `--capture-baseline`，从历史页面重新操作导出。

`sim-playtest.json` 保存命令序列，供读者路径回放测试使用。样本不包含真实集群地址、凭据或用户记录。
