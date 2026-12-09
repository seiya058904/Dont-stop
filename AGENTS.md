# Don't Stop：项目与验证指南

## 1. 入口、工具链与按需 Skills
- 从 Git 根运行验证；Godot 工程位于 `"Don't stop/project.godot"`。验证命令、固定版本和 Godot 路径见 verify Skill。
- **按任务加载项目 Skills**：
  - 测试、导出、原生分片与浏览器门禁：`.agents/skills/dont-stop-verify/SKILL.md`
  - 存档耐久、跨进程恢复与 Web 坏档 UX：`.agents/skills/dont-stop-save-recovery/SKILL.md`
  - 相机插值、Web 预热、性能证据与 Stage 40：`.agents/skills/dont-stop-rendering-perf/SKILL.md`
  - Release、tag、ZIP 校验与 Pages 验收：`.agents/skills/dont-stop-release/SKILL.md`

## 2. 必须保留的不变量与安全边界
- **存档与数据隔离**：保留玩法/平衡/RNG/存档兼容；开发存档目录 `TowDownGame-Iteration` 与发布 `TowDownGame` 分离；测试必须用隔离 userdata，严禁覆盖真实存档。
- **Web 持久性红线**：仅 IndexedDB 事务提交且回读快照一致才算保存成功；失败保留 dirty 并提供重试/导出，严禁将 MEMFS 写/sync 等同持久化。`creating_new_save` 为串行锁定事务，确认或回滚前拒绝所有写入。
- **动态转场纹理**：`SceneManager` 运行时拼接纹理路径，导出后由 `CheckExportedTransitionTextures.gd` 验证资源可加载。
- **清理保护边界**：删除前逐项核验路径；严禁误删正式素材与 `.import`、权威文档/证据/溯源、测试夹具、`PLAY_GAME.bat`/`PLAY_WEB.bat`、根目录 `archive/` 及存档恢复文件（`.previous`、`.recovery`、`.recovered-*`）。
- **线上身份**：发布验收按 release Skill 核对线上部署和回下载产物。
- **变更与授权**：完成前跑 `git diff --check`；打 tag 须获明确授权。
