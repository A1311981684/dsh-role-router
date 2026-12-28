# dsh-role-router

`dsh-role-router` is a DSH plugin that assigns different models to five task roles, with routing hints, local usage statistics, and configurable cost estimation.

给 DSH 的 5 个角色分别配置模型，按任务自动提示，用量和费用本地统计。

[![开放插件市场](https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.org%2Fbadge%2Fdsh-role-router.json)](https://dshopen.org/zh/plugins/dsh-role-router/)

## 截图

![角色配置：五个角色的定位、使用场景与选择建议](docs/market/01-roles.png)

![计费口径：币种表、供应商倍率与单位换算](docs/market/02-billing.png)

![用量统计：本月调用、token 与费用估算](docs/market/03-stats.png)

## 功能

- **5 个角色**：成稿、快速回答、事实核验、复核、诊断，可分别选择 provider/model 与推理档。
- **每轮路由判定与隐藏提醒**：开启后由快模型判断当前请求适合哪个角色，并把一次性提醒注入当前回合；是否执行仍由主模型判断。
- **会话级开关**：可在会话标题栏单独开启或关闭模型分工，不影响全局配置。
- **用量统计**：本地记录调用次数、输入/输出/缓存 token，并支持每日角色调用上限。
- **计费口径**：支持自定义币种表、基准货币、分组倍率、单位名称和单位换算；每次调用按当时的计费配置写入费用快照，改价不影响历史金额。
- **价格抓取与 AI 查价**：可从 new-api / one-api 风格的价格 JSON 获取价格，或对价格页做 AI 提取；两者都需要你主动触发。
- **空正文自动重试**：一次性角色拿不到正文时会重试一次——`max-tokens` 直接翻倍上限，其它结束原因等 4 秒后原参数重试；两次都失败时，报错里会带上游给的结束原因。

## 安装

### dshopen 市场

在 dshopen.org 的 Discover 页面搜索 `dsh-role-router` 安装，或直接打开 https://dshopen.org/zh/plugins/dsh-role-router/ 。也可以在 DSH 的插件管理页面按 npm 包名安装。

### npm

包名：`dsh-role-router`（npmjs.com/package/dsh-role-router）。

```sh
dsh plugin --profile <profile> add dsh-role-router
```

也可以直接在 DSH 插件页按包名安装。

### 本地 link

在 DSH 的 `plugin_manager` 中指向本目录的绝对路径并重新加载 DSH。无需构建步骤。

## 配置

1. 打开 **插件页 → 模型分工**。
2. 在 **角色配置** 中为需要的角色选择 provider 和 model；未配置的角色不会启用对应能力。
3. 按需设置路由判定、每日调用上限和会话开关。
4. 在 **计费口径** 中维护币种表、基准货币、供应商倍率、单位换算和模型价格。价格页地址会随本次抓取直接使用，点保存才会写入配置。
5. 保存后立即生效，无需重启 DSH。

## 数据与隐私

- 配置、用量和会话开关保存在本地 JSON 文件，不会上传到插件作者。
- 无遥测，不会收集账号、提示词或使用记录。
- 默认目录为 `~/.dsh/model-roles`；可用 `DSH_MODEL_ROLES_DIR` 指定其它目录。
- 使用角色或报价功能时，会向你配置的模型供应商或价格页发起网络请求。
- 价格页抓取只在点击 **获取价格** / **AI 查价** 或调用 `billing` 工具时发生。

## 安全

所有本机 Web 接口都会先经过 DSH 宿主连接认证，再校验插件设置令牌；保存类 POST 还会校验同源。插件不会设置宽松的跨域响应头。

## 兼容性

- DSH：`>=0.3.0-rc.4 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`
- Node：随 DSH 提供的运行时版本
- 界面与说明目前仅中文，面向中文用户，不承诺 i18n。

## 开发检查

```sh
node --check lib/index.js
node --check client.js
npm pack --dry-run --json
```

## 许可

[MIT](LICENSE)
