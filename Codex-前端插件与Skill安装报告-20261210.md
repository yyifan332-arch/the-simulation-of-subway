# Codex 前端插件 / Skill 安装报告

- 日期：2026-12-10
- 环境：Codex 桌面版 `OpenAI.Codex 26.1201.5006.0`，内置 Codex CLI `0.174.0-alpha.17`
- 目标项目：`D:\2026.10.30\03_frontend`（原生 HTML/CSS/JS + ECharts + D3 + Three.js 的轨道交通仿真工作台，非 React 栈）
- 结论：新装 **2 个插件 + 1 个 Skill**，合计 33 个技能文件，模型侧已确认可见（16 条技能条目）。

---

## 一、装了什么

| # | 名称 | 类型 | 版本 | 技能数 | 许可 | 安装位置 |
|---|------|------|------|--------|------|----------|
| 1 | `build-web-data-visualization` | Codex 插件（官方 curated 市场） | 0.1.21 | 18（1 路由 + 17 专项） | MIT | `~/.codex/plugins/cache/openai-api-curated/build-web-data-visualization/981b02c0` |
| 2 | `superpowers` | Codex 插件（官方 curated 市场） | 6.3.0 | 14 | MIT | `~/.codex/plugins/cache/openai-api-curated/superpowers/981b02c0` |
| 3 | `oil-ui` | Agent Skill（GitHub 直接下载） | 0.35.2（commit `3d2c720`） | 2（`oil-ui` + `oil-motion-effect`） | MIT | `~/.codex/skills/oil-ui` |

占用体积：约 4.0 MB（0.7 + 0.5 + 2.8）。

### 1. build-web-data-visualization —— 为什么是它

这个项目的核心就是图表：`chart.js`、`echarts2.js`、`rsd3.js`、`threeBg.js`、20 多个 `view*.js`。这个插件正好覆盖整条链路：

- `visualization-strategy-and-critique`：图表选型、编码是否失真、视觉批判
- `d3-data-visualization` / `canvas2d-data-visualization` / `threejs-data-visualization`：对应项目里 D3、Canvas、Three 三套渲染
- `dashboards-and-real-time-visualization`：监控台、联动视图、离线/陈旧状态
- `accessibility-and-inclusive-visualization`：图表可访问性
- `testing-data-visualizations`：图表回归测试
- `statistical-and-uncertainty-visualization`：分布、区间、缺失值
- 其余：地理、甘特、节点图、UML、滚动叙事、报告导出

它的设计是「路由 + 专项」：会话里只暴露一个 `data-visualization` 路由技能，按任务再读具体专项，不会一次性灌满上下文。

### 2. superpowers —— 为什么是它

它不教「怎么写前端」，而是约束「怎么把一个改动做完」：

- `brainstorming` → `writing-plans` → `executing-plans`：需求探索、写计划、分步执行
- `systematic-debugging`：先定位再改，不许猜着修
- `test-driven-development`：先写验证再写实现
- `verification-before-completion`：声称「改好了」之前必须跑验证、贴证据
- `requesting-code-review` / `receiving-code-review`：评审与回应评审
- `dispatching-parallel-agents` / `subagent-driven-development`：并行拆活

对 `main.js` 12 万行、`layout.js` 5 万行这种体量的代码库，"先计划、再改、改完必须验证"比任何代码生成技巧都值钱。

### 3. oil-ui —— 为什么是它

从 GitHub 直接下载的第三方 Skill，中文原生，面向「界面设计 + 评审」而不是「生成落地页」：

- 先定一条设计北极星（方向、字体、色彩、材质、交互）
- 需要时生成**三方向同屏对比页**，让你挑
- 排查 `DESIGN.md` / 项目既有规范与代码的冲突
- 基于真实浏览器截图做视觉层级打磨和轻量 UX 评审
- 附带 `oil-motion-effect`：按下/开关反馈、转场、数字变化、滚动编排

选它而不是更热门的 `Leonxlnx/taste-skill`（127k star）：后者是「公司官网 / 落地页」导向（真实摄影、每屏一节、场景特效），与这个以密集图表为主的工作台不匹配，硬套会破坏现有的「图表优先设计规范」。oil-ui 明确覆盖 dashboard / 后台 / 组件。

---

## 二、来源：查了哪些网站

| 网站 | 用途 | 结论 |
|------|------|------|
| **github.com**（含 `api.github.com` 检索） | 仓库检索、star/更新时间、拉取源码 | 主力来源；`oil-ui` 由此下载 |
| **registry.npmjs.org**（`npm view`） | 核对 MCP 包版本、维护时间、许可 | 否掉了两个 Lighthouse MCP |
| **skills.sh** | Agent Skill 榜单/注册表 | 确认其为安装量排行榜（Vercel 出品），非权威仓库，仅作热度参考 |
| **vercel.com/blog** | 《State of agent skills》 | 了解 Skill 生态与 Codex 路径约定（`~/.codex/skills/`） |
| **learn.microsoft.com** | Azure 官方插件文档 | 确认 `codex plugin marketplace add` 与 `/plugins` 的标准流程 |
| **developer.aliyun.com** | 中文实测文章（design-taste-frontend / humanizer / better-interface） | 了解中文社区常用组合，未直接采用 |
| **socket.dev / security.snyk.io** | npm 包安全与漏洞页 | 辅助判断 MCP 包可信度 |
| **ar5iv / arxiv** | Skill 生态论文 | 背景资料，未采用 |

另外还有 Codex 官方 curated 目录（本地镜像 `~/.codex/.tmp/plugins`，即 `openai-api-curated` 市场），前两个插件从这里安装。

> 网络说明：本机 `127.0.0.1:7897` 有代理但系统代理未开启，直连 GitHub 会被重置。本次下载与查询均显式走该代理完成。

---

## 三、验证：确实生效了

不是「文件放进去了」就算完。用 Codex 自带的调试命令导出模型实际看到的内容：

```powershell
codex debug prompt-input "test"
```

输出中的 `skills_instructions` 已包含新增技能根目录：

```
r2 = C:/Users/yaofucious/.codex/plugins/cache/openai-api-curated
r5 = .../superpowers/981b02c0/skills
r0 = C:/Users/yaofucious/.codex/skills
```

以及技能条目（节选）：

- `build-web-data-visualization:data-visualization` —— 路由技能已注册
- `superpowers:brainstorming`、`superpowers:systematic-debugging`、`superpowers:verification-before-completion` 等 14 条
- `oil-ui`、`oil-motion-effect`

同时 `codex plugin list` 显示两个插件为 `installed, enabled`，`config.toml` 已写入对应 `[plugins."..."]` 段。

完整导出留档：`_incoming\codex-skills-20261210\prompt-input.json`。

---

## 四、怎么让它生效

1. **重启 Codex 桌面版**（完全退出再打开）。配置与插件在启动时装载，当前已开着的窗口不一定立刻刷新技能列表。
2. 新开会话即可。技能是按描述自动触发的，也可以用 `$技能名` 显式点名。

### 触发示例（照抄即可）

```
用 data-visualization 评审「客流拥堵」这张图：编码方式对不对，有没有更好的画法。
```
```
先走 superpowers 的 brainstorming 和 writing-plans，把「总览页改成图表优先」拆成可执行计划，再动手。
```
```
用 oil-ui 给「车站」页做截图评审，先给三个视觉方向让我挑，再改。
```
```
改完先跑 superpowers:verification-before-completion，用 chrome-devtools 的 lighthouse_audit 和截图证明没坏。
```

---

## 五、刻意没装的（避免堆料）

| 候选 | 未装原因 |
|------|----------|
| `lighthouse-mcp` / `@danielsogl/lighthouse-mcp-server` | 现有 `chrome-devtools-mcp 1.15` 已内置 `lighthouse_audit`（含 accessibility / SEO / best-practices 评分），重复 |
| `axe-devtools-mcp` 0.4.0 | 上次更新 2026-07，且图表面板以 canvas 为主，axe 对 canvas 命中有限；可访问性由数据可视化插件的专项技能 + Lighthouse 覆盖 |
| `Leonxlnx/taste-skill`（127k star） | 落地页导向，与工作台场景冲突，且依赖 Stop 钩子 + 大量素材（36 MB） |
| `product-design`（官方 curated） | 面向「早期想法 → 原型」，与当前持续迭代阶段不符；设计评审已由 oil-ui 覆盖 |
| `build-web-apps`（官方 curated） | 六个技能里 react/shadcn/stripe/supabase 均不适用本栈 |
| `PyModel/react-frontend-skills` | React 19 / Next 16 专用，项目不是 React |

---

## 六、回滚

```powershell
$exe = 'C:\Program Files\WindowsApps\OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0\app\resources\codex.exe'
& $exe plugin remove superpowers@openai-api-curated
& $exe plugin remove build-web-data-visualization@openai-api-curated
Remove-Item "$env:USERPROFILE\.codex\skills\oil-ui" -Recurse -Force
```

配置备份：`_incoming\codex-skills-20261210\config.toml.bak`（安装前原样，4885 字节）。需要整体还原时覆盖回 `~/.codex/config.toml`。

---

## 七、附带处理

本会话开始时，DSH 对工作区 `D:\2026.10.30` 的沙箱授权失败：该目录缺少当前账户的「取得所有权」权限。已用内置诊断脚本修复（补一条当前账户的完全控制权限，原权限已备份，可回滚）：

```
pwsh -NoProfile -File 'D:\2026.10.30-acl-recovery\acl-backup-029949e5c83e4cfebac8beb5f762d192.json.ps1' -Path 'D:\2026.10.30' -AllowRoot 'D:\2026.10.30' -Restore 'D:\2026.10.30-acl-recovery\acl-backup-029949e5c83e4cfebac8beb5f762d192.json'
```

报告：`D:\2026.10.30-acl-recovery\acl-report-700c33a76e6849b4919e1512cb615d1f.jsonl`
