# 构建、测试与发布

当前分支：`zvae/fishing-funds`。Node.js 使用 24，本地使用已安装的 pnpm（10.26 或更新版本），不锁定具体版本；CI 使用 pnpm 12，依赖由 `pnpm-lock.yaml` 锁定。

## 本地开发

```bash
pnpm install --frozen-lockfile
pnpm dev
pnpm test
pnpm typecheck
pnpm build
```

无需 Corepack 或版本切换，直接使用本机的 pnpm。依赖变更后显式执行 `pnpm install`，运行脚本时不自动重装依赖。`pnpm-workspace.yaml` 中的安装脚本仅允许 `@swc/core`、`electron`、`esbuild`；旧图标工具的 PhantomJS 等依赖不会自动执行安装脚本。

开发模式中，导入全局配置后点击“重启”会重新加载窗口和配置，保留 Vite 开发服务器。安装版仍会完整重启进程。托盘退出菜单在页面加载前就可用，页面加载失败时也能退出。

## 工作流

| 文件 | 触发方式 | 行为 |
| --- | --- | --- |
| `test.yml` | 推送 main/dev、向 main/dev 提 PR、手动 | 调用公共构建流程，运行类型检查、回归测试并上传安装包 |
| `build.yml` | 由其他工作流调用 | 在 macOS、Windows、Linux 各自执行类型检查、测试、构建及 x64/arm64 打包 |
| `publish.yml` | 手动运行 Build release draft | 构建正式版，创建当前仓库的 Release 草稿 |
| `beta.yml` | 推送 beta、手动运行 Build beta draft | 使用 `<基础版本>-beta.<运行编号>`，创建预发布草稿，保留 beta 分支 |
| `release.yml` | 由正式版/Beta 工作流调用 | 等待全部平台构建成功，汇总产物到一个 Release 草稿 |
| `codeql-analysis.yml` | 推送/PR main/dev、每周、手动 | 使用 CodeQL v4 扫描 JavaScript/TypeScript，无需构建 |

普通构建只有仓库读取权限。只有汇总 Release 草稿的任务使用 `contents: write`。不需要 `SSH_KEY`、Homebrew Token、WinGet Token 或 Codecov Token。

macOS 构建固定使用 `macos-15-intel`，仍打包 x64 和 arm64 两种架构。`macos-latest` 当前使用 ARM64 runner；2026-12-15 两次任务因该资源池容量不足，未启动任何步骤便在约 15 分钟后失败，因此改用 Intel runner。若出现 `The job was not acquired by Runner of type hosted even after multiple attempts`，应先检查 runner 分配及容量注释。

依赖安装使用 `--frozen-lockfile`，不会在 CI 中更新依赖。Dependabot 每周向默认分支提出 npm 依赖和 GitHub Actions 更新。

## 正式发布

1. 修改根目录 `package.json` 和 `release/app/package.json` 的版本号并保持一致，提交并推送代码。开发模式从根目录读取应用版本；安装包从 `release/app` 读取。CI 也会同步这两个版本号，包括 Beta 版本。
2. 在 Actions 手动运行 **Build release draft**，选择要构建的分支。
3. 所有平台构建成功后，在当前仓库 Releases 检查草稿的版本、安装包和更新元数据。
4. 补充更新说明并手动发布草稿。

同版本已公开的 Release 不会被覆盖。已有标签指向其他提交时流程会停止，须增加版本号，避免 fork 保留的上游标签关联到错误源码。重跑允许更新同版本草稿的目标提交和附件，但不会移动已有标签。正式版本不允许带预发布后缀。

Beta 的编号来自工作流的运行编号；不同次运行使用不同版本，重跑同一次运行复用原版本。Beta 同样先创建草稿，发布前可检查，并保留 GitHub 的 prerelease 标记。原先直接跨平台发布的 `release-all`、`beta-mac`、`beta-all` 脚本已移除，统一使用上述发布工作流。

每个平台的构建产物保留 7 天。产物包括安装包、macOS ZIP、blockmap 和对应渠道的更新元数据。应用检查更新、更新日志及下载入口均指向当前仓库。

未配置开发者签名证书和公证，macOS 打包可能使用 ad-hoc 签名。原 Homebrew/WinGet 广播流程已移除；README 保留的这些安装入口属于上游发行渠道。

## 验证范围

修改工作流后用 `actionlint` 检查所有文件；本地执行锁文件安装、`pnpm test` 和 `pnpm build`，并可通过 `pnpm exec electron-builder --mac --arm64 --dir --publish never` 验证 macOS 应用目录打包。

全量 `pnpm typecheck` 已加入 CI。Windows/Linux 安装包和云端 Release 草稿流程需要推送后在 GitHub Actions 实际运行验证。

依赖升级后，本地验证包含 `actionlint`、`git diff --check`、17 项回归测试、类型检查、冻结锁文件安装、应用构建、macOS arm64 应用目录打包。还使用临时用户目录验证了 Electron 45 启动、四个数据源选项及其保存，以及 electron-store 10 的加密配置可由 12 读取。没有读取真实用户配置。
