# [plugin-add] dsh-role-router

已提交：https://github.com/polang233/dsh-plugin-index/issues/943

## 插件地址

- npm：`dsh-role-router`（发布后可用）
- 源码：https://github.com/A1311981684/dsh-role-router

## 简短说明

中文：给 DSH 的成稿、快速回答、事实核验、复核和诊断五个角色分别配置模型，提供路由提示、本地用量统计和可配置的费用快照。

English: Assign different models to five DSH roles, with routing hints, local usage statistics, and configurable cost snapshots.

## 截图

以下 3 张为实际界面截图，位于 `docs/market/`：

- `01-roles.png`：五个角色的模型配置与选择建议。
- `02-billing.png`：币种表、供应商倍率、单位换算和模型价格。
- `03-stats.png`：本月调用、token 用量和费用估算。

## 补充信息

- Logo：`icon.svg`；市场截图可另放 `docs/market/logo.png`。
- 已测试 DSH `0.4.0-rc.1`（Linux/Ubuntu，Node 24）。
- 许可证：MIT。
- DSH 版本要求：`engines.dsh` 为 `>=0.3.0-rc.4 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`。
- 数据行为：配置、用量和会话开关只写入本地 JSON；默认目录 `~/.dsh/model-roles`，可通过 `DSH_MODEL_ROLES_DIR` 修改。
- 网络行为：只向用户配置的模型供应商发起调用；价格页抓取仅在用户点击按钮或调用 `billing` 工具时发生。
- 无遥测、不上传使用记录。
- 与 npm 上已有的 `dsh-model-roles` 区分：那是另一个模型预设插件；本插件包名为 `dsh-role-router`，入口、仓库和发布包均已改名。

## 提交前检查清单

- [x] npm 包 `dsh-role-router@0.1.0` 已发布（暂存发布，等待 npm 账号 2FA 批准后公开）。
- [x] GitHub 仓库公开：https://github.com/A1311981684/dsh-role-router ，包含 LICENSE、repository 字段和 cordis.patch.yml。
- [ ] 发布包内包含 `dsh.bundle.patch` 指向的 patch 文件。
- [x] `package.json` 已声明 `engines.dsh`。
- [x] 三张截图已放入 `docs/market/`，无密钥和账号信息。
