# 接入 Jekyll、Astro 和 WordPress

> **For agentic workers:** Use subagent-driven development or executing-plans. Track work with the checkboxes below.

**目标**是通过桌面应用新增、保存、删除文章，并调整三个框架的受支持主题外观。

**结构**采用本地框架适配器和独立的 WordPress REST 连接。本地步骤复用临时构建与外观事务。远程操作走受信任的 Electron IPC，经过明确的应用动作。

- [x] 在框架探测和原生文章服务增加 Jekyll 和 Astro，测试新建、无损保存、外部冲突和可恢复删除。
- [x] 扩展临时构建和主题外观适配。Astro 官方模板完成原生构建、外观应用与撤销。Jekyll 构建命令与 Minima 2 样式适配通过单元测试。
- [x] 在独立 WordPress 连接中验证凭据。真实 WordPress 6.8 测试站通过草稿新建、更新、移入回收站、全局样式应用与撤销。
- [x] 连接导入、编辑器、预览和管理入口，验证 IPC 权限及 Quartz、Hugo、Hexo 回归。
- [x] 构建 Windows 安装包，并用打包后的应用验证 Jekyll 草稿编辑、可恢复删除和 Minima 2 外观入口。
- [ ] 使用具备 Jekyll 构建依赖的 Ruby 环境完成 Minima 2 样式端到端验证。当前测试环境的 Jekyll gem 原生扩展安装缺少 make。
