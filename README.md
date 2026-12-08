# ICT Monitor

独立于 cann-ranking-monitor 的十算子赛事观察站。数据源为华为ICT算子决赛公开接口，无赛区功能。

总榜采用官方聚合成绩，10个算子分榜保留官方排名、成绩、提交人、提交ID和时间。提供关注置顶、队伍画像、最多5队对比、公开点耗时排行、已捕获提交记录、TBest变化线索、CSV和图片导出、黑白主题。主榜只下载当前快照，历史账本按需加载，避免每次刷新读取完整历史。

隐藏点不计作失败，不补零或套用旧赛计分公式；公开点只分析耗时，不能还原隐藏点成绩或官方难度加权总分。TBest时间匹配只是归属线索，不作为清除历史或违规判断依据。

`npm run collect` 完整采集所有分页，遇到失败、空榜、重复队伍、分页基准变化时保留已有有效快照。采集期间各算子有时间差。`data/archive.json` 保留本站捕获的各算子各队提交（同ID评测更新合并）和TBest事件，无法补回采样间隔中未捕获的提交。

### Supabase 采集部署

Supabase 方案使用 Postgres 保存当前榜单、提交历史和 TBest 事件。Cron 每分钟调用受密钥保护的 `ict-monitor` Edge Function。采集复用官方分页校验，单个榜单校验失败时保留其最后有效数据。浏览器用版本号请求变化行，历史视图也按版本补取记录。

部署时对独立免费项目应用 `supabase/migrations/20261208000100_ict_monitor.sql`。运行 `node scripts/seed-supabase.mjs data/archive.json` 生成导入批次，按 `.state/supabase-seed/manifest.json` 列出的顺序执行。可以追加切换前获取的云端归档作为第二个输入，以合并最新历史。部署 `ict-monitor` 函数后分别在 Edge Function Secrets 和 Vault 配置同一个随机 `ICT_CRON_SECRET`，Vault 的名称为 `ict_monitor_cron_secret`，并将函数公开入口存为 Vault 的 `ict_monitor_url`。应用 `supabase/cron.sql` 开启调度。

确认无凭据访问的 `/api/status`、`/api/latest` 和 `/api/history` 正常返回，并确认至少两轮 Cron 让总榜和十个分榜的采集时间前进。核对云端历史后，将函数 URL 写入 `lib/supabase-config.mjs` 并发布 Pages。该配置只包含公开 URL，数据库密钥和 Cron 密钥由 Supabase 管理。

### Cloudflare 历史部署

原 Cloudflare Workers + D1 采集架构：`ict-d1-monitor` 每分钟触发 Cron，调用需要管理员密钥的 `ict-d1-collector`，最多3路并发采集总榜和10个算子的全部分页。`ict-d1-page` 每次处理两页，通过固定四行分组提取公开字段，再与旧快照比较；D1 按主键读取快照并保存变动记录，不遍历每行的隐藏测试结果。标准100行页面实测转换读取26行，结果顺序变化时按测试点ID回查，保留正确性。验证完整后将账本、TBest事件和榜单在同一个事务中提交。失败保留该算子的最后有效快照；通过数据库租约避免重叠采集。隐藏点不写入可见耗时。仅变动记录写入历史账本，减少免费数据库写入量。

页面每60秒检查 Supabase 的小型版本清单，有变化才读取差量；无法连接时使用同源备用快照。GitHub Actions 每6小时备份完整账本和发布备用快照。比赛官方当前截止2027-03-04，采集器在次日00:05（北京时间）自动停止。单个算子可能更早截止。目标间隔不等于严格实时或不漏采。

所有表格取消容器内横向/纵向滚动，桌面自动换行，窄屏按字段逐条展示。长榜单上下均提供25/50/100/200条、全部展示及页码选择，条数偏好保存在本地。图片跟随当前页面实际显示的行，CSV仍导出全部筛选结果。

运行：Node.js22+，`npm test`、`npm run collect`、`npm run serve`。数据与源码使用独立仓库，不修改旧赛区偏好。

2026-12-08：旧 Durable Objects 免费时长耗尽，改用上述 D1 架构，历史数据包含故障期间备用通道采集的记录。旧对象和原始账本保留，旧定时采集停用。D1 方案仍受 Workers/D1 免费额度约束，未开通付费套餐。

部署顺序：先用 `cloudflare/native-schema.sql` 创建 D1 表；`node scripts/migrate-d1.mjs data/archive.json` 生成忽略目录中的迁移SQL，用 Wrangler D1 执行；依次发布 `cloudflare/native-page.jsonc`、`cloudflare/native-collector.jsonc` 和 `cloudflare/native-api.jsonc`；三个 Worker 都需要同一个 `ADMIN_TOKEN`，处理接口通过鉴权保护。管理员手动采样端点需要通过 Wrangler secret 配置 `ADMIN_TOKEN`，不放入前端或仓库。配置中的数据库ID、账户和内部调用URL需要对应部署账户。`--history-only` 迁移仅合并历史，不覆盖实时榜单。`Standby minute collector` 保留为可手动启用的应急方案，日常采集运行在 Cloudflare。
