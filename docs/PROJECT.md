# Kube Atlas 项目卡

Kube Atlas 是面向 Linux 容器原理和 Kubernetes 排障的中文互动课程。部署版本见[线上 version](https://hplistartagain.github.io/kube-atlas/data/version.json)。

## 交付范围

课程共 70 课，分十部分，跟着同一个小程序从一个进程讲到一群集群。每课是一篇长文，机制图随文加载。17 起演练通过自由终端操作确定性教学集群，与课文互相链接。首页展示正在发生的故障，并按故障类型指回对应课程。实测页保留 15 组、60 步观察；课程书与网页由同一源稿生成。

课文由正文、机制图、预测、课后题和来源组成连续阅读。案例通过查询发现对象与读数，收工依赖健康、回查、判断和依据。模拟器不连接真实主机。已完成旧档及进行中的旧档可回放与续做。

## 实现与维护

站点为无依赖原生 ES 模块，支持夜间和亮色，兼容根路径与 `/kube-atlas/`。档案格式仍为 version 1。新增事件为 exec、evidence、conclude、resolve；追加事件使用已校验状态，载入与导入保留确定性完整回放。损坏旧档保存在独立备份键，本轮记录正常导出。

课文在 `content/course/`，演练在 `content/incidents/`，旧课数据在 `content/revision-1/`；机制图在 `web/figures/`，演练引擎在 `web/sim/`。轻量目录、单篇内容、搜索全文分开加载。模块缓存标识为 v=5。字体为可重复裁剪的 OFL 字体，源 TTF 不入库。

## 验证与发布

验收包括构建一致性、Node 状态与引擎测试、全部可读课程和 17 案的真实页面旅程、旧档迁移、键盘、窄屏及传输预算。性能检查使用含 500 条 api-storm 历史的档案。测试入口与重建方法见[维护与恢复](../HANDOFF.md)。当前本地验证不代表线上发布或实体手机验收。

课程改版见 [SPEC 0004](../specs/0004-course-narrative.md)，视觉与演练见 [SPEC 0003](../specs/0003-night-chart.md)，数据和许可见[内容契约](standards/content-contract.md)、[许可与署名](standards/licensing-and-attribution.md)。历史版本的验证范围保留在 [SPEC 0001](../specs/0001-public-learning-lab.md) 与 [SPEC 0002](../specs/0002-interactive-workbench.md)。
