# 数据源设置恢复与依赖升级

日期：2026-12-14。本次升级 34 项已有直接依赖，新增 4 项构建/类型依赖，并更新兼容范围内的间接依赖。

## 数据源设置

基础设置中重新开放天天基金、腾讯证券、支付宝蚂蚁基金、同花顺爱基金四个选项。保存后会按新选择刷新基金数据。

天天基金继续使用批量新版接口。其他选项使用各自适配器；请求失败、代码不匹配或净值无效时，仅为失败的基金批量回退天天基金。无盘中估值的结果统一标记，不会当成零涨幅。界面明确说明推荐源及回退行为。

## 已升级依赖

| 依赖 | 原声明 | 新声明 |
| --- | --- | --- |
| `@json2csv/plainjs` | `^7.0.6` | `^7.0.8` |
| `electron-log` | `^5.4.3` | `^5.4.4` |
| `electron-store` | `^10.0.1` | `^12.0.0` |
| `electron-updater` | `^6.7.3` | `^6.8.11` |
| `fetch-socks` | `^1.3.2` | `^1.3.3` |
| `menubar` | `^9.5.2` | `^9.5.3` |
| `openai` | `^6.16.0` | `^7.74.0` |
| `postcss-nesting` | `^14.0.0` | `^14.0.3` |
| `undici` | `^7.18.2` | `^8.14.1` |
| `@reduxjs/toolkit` | `^2.11.2` | `^2.16.0` |
| `@types/color` | `^4.2.0` | `^4.2.1` |
| `@types/node` | `^24.10.1` | `^24.19.5` |
| `@types/react` | `^19.2.8` | `^19.3.3` |
| `@types/react-dom` | `^19.2.3` | `^19.3.0` |
| `@vitejs/plugin-react` | `^5.1.2` | `^6.3.1` |
| `@vitejs/plugin-react-swc` | `^4.2.2` | `^4.3.3` |
| `ahooks` | `^3.9.6` | `^3.11.0` |
| `antd` | `^6.1.4` | `^6.7.3` |
| `cheerio` | `^1.1.2` | `^1.2.0` |
| `dayjs` | `^1.11.19` | `^1.11.23` |
| `echarts` | `^6.0.0` | `^6.1.0` |
| `electron` | `^40.0.0` | `^45.7.0` |
| `electron-builder` | `^26.4.0` | `^26.18.0` |
| `electron-vite` | `5.0.0` | `^6.0.0` |
| `generate-react-cli` | `^9.1.0` | `^11.0.6` |
| `js-base64` | `^3.7.8` | `^3.9.10` |
| `query-string` | `^9.3.1` | `^10.0.1` |
| `react` | `^19.2.3` | `^19.3.1` |
| `react-dom` | `^19.2.3` | `^19.3.1` |
| `react-icons` | `^5.5.0` | `^5.7.0` |
| `react-redux` | `^9.2.0` | `^9.3.1` |
| `react-router-dom` | `^7.12.0` | `^7.18.7` |
| `sortablejs` | `^1.15.6` | `^1.15.7` |
| `vite` | `^7.3.1` | `^8.4.2` |
| `@babel/core` | 新增 | `^7.29.19` |
| `@rolldown/plugin-babel` | 新增 | `^0.3.2` |
| `@types/babel__core` | 新增 | `^7.20.5` |
| `electron-builder-squirrel-windows` | 新增 | `26.18.0` |

## 兼容性处理

- Electron 45：适配异步 ClipboardItem 图片写入 API；现有文本剪贴板 IPC 已返回 Promise，无需改变调用方式。macOS 最低支持版本为 13。
- Vite 8 / electron-vite 6：迁移为 Rolldown 配置和代码分包方式；保留 Babel React Compiler，通过官方 `reactCompilerPreset` 与 `@rolldown/plugin-babel` 配合。
- electron-builder：补齐同版本 Squirrel peer，避免新旧打包库混用。
- OpenAI 7：未配置 API Key 时清空客户端，不在应用启动时构造无凭据实例。
- 统一菜单 key 为字符串，明确 webview 事件类型，补充指标库实际使用 API 的声明；全量 TypeScript 检查通过并进入 CI。
- 保留 `@nivalis/string-similarity` 5.0.0：尝试 5.2.0 后发现其入口声明为 `dist/index.js`，实际发布文件为 `dist/index.mjs`，导致构建和类型检查无法解析。没有通过补丁掩盖发布错误。
- 保留 TypeScript 5.9.3：字符串相似度库要求 `typescript@^5`，现有测试也依赖 JavaScript Compiler API；暂不迁移到 TypeScript 7 的原生工具链。
- `@types/node` 使用 Node 24 分支最新版本，与 CI 的 Node 24 对齐。Babel 使用兼容现有 React Compiler 的 7.x 分支。
- `fetch-socks` 已升级到 1.3.3，但该包已被维护者标记为停止支持；本次保留既有 SOCKS 代理功能。

## 验证

14 项回归测试通过，包括四种源的路由、部分失败的批量回退、无效数据回退、无估值状态。`pnpm typecheck`、`pnpm build`、`actionlint`、`git diff --check` 通过。`pnpm audit --prod` 使用官方 registry 检查结果为 0 项已知漏洞；同步更新了 js-yaml、fast-uri、ip-address、postcss-selector-parser 等旧的间接依赖。

使用 Electron 45 和隔离的临时配置启动应用，验证首页加载、四个源选项可见、切换腾讯证券后保存成功；测试 electron-store 10 写入的加密设置可由 12 读取。应用目录打包验证使用 macOS arm64；Windows/Linux 和云端发行流程仍需 GitHub Actions 验证。

版本与兼容性核对使用 npm registry 元数据及官方迁移说明：[Vite 8](https://vite.dev/guide/migration)、[React 插件](https://github.com/vitejs/vite-plugin-react/tree/main/packages/plugin-react)、[Electron](https://www.electronjs.org/docs/latest/breaking-changes)、[electron-store](https://github.com/sindresorhus/electron-store/releases)。
