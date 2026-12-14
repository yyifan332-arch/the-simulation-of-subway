<!-- ppt-master-schema: spec-lock/v1 -->
# Execution Lock

## canvas
- viewBox: 0 0 1280 720
- format: PPT 16:9

## communication
- primary_language: zh-CN
- audience: 大创中期评审专家
- objective: 证明项目已形成可运行闭环原型、给出可复核性能证据，并说明下一阶段从双源并行走向统一耦合的路线
- core_message: 中期已交付一个能跑、能看、能调的轨道交通仿真平台原型，下一阶段将升级为统一耦合、可优化的运营实验平台
- consumption_mode: presentation

## mode
- mode: custom
- mode_references: pyramid
- mode_behavior: State the page conclusion in the title, support it immediately with one dominant proof, then place limitations or next actions in a subordinate band; move from delivered result to technical evidence, demonstrated use, maturity boundary, and next-stage action.

## visual_style
- visual_style: custom
- visual_style_references: data-journalism, dark-tech
- visual_style_behavior: Use a light publication field with a rigorous grid, dark navy typography, hairline rules, and generous top and side margins; insert the working system as high-contrast dark evidence plates, with muted blue and teal accents reserved for findings and state changes, avoiding ornamental cards, decorative glows, and generic dashboard wallpaper.

## colors
- background: #F5F7FA
- secondary_background: #E7EDF4
- primary: #1E3453
- accent: #2E6697
- secondary_accent: #2B8779
- body_text: #1E3453
- secondary_text: #64758A
- divider: #C9D3DF
- warning: #B8781B
- danger: #B44854

## typography
- font_family: Microsoft YaHei, Segoe UI
- title_family: Microsoft YaHei, Segoe UI
- body_family: Microsoft YaHei, Segoe UI
- data_family: Consolas, Microsoft YaHei
- body: 24
- title: 40
- subtitle: 28
- display: 52
- annotation: 20
- footnote: 16
- data: 96

## icons
- library: tabler-outline
- stroke_width: 2
- inventory: tabler-outline/activity, tabler-outline/route, tabler-outline/player-play, tabler-outline/chart-line, tabler-outline/alert-triangle, tabler-outline/adjustments-horizontal, tabler-outline/database, tabler-outline/network, tabler-outline/clock, tabler-outline/target, tabler-outline/bolt, tabler-outline/layout-dashboard, tabler-outline/train, tabler-outline/binary-tree, tabler-outline/arrows-split, tabler-outline/circle-check, tabler-outline/report-analytics

## images
- p01-network-focus: images/15_network_focus.png | source=user | crop=no-crop
- p02-overview: images/00_overview.png | source=user | crop=no-crop
- p06-platform-poster: images/03_platform.png | source=user | crop=no-crop
- p07-diagnose-poster: images/06_diagnose.png | source=user | crop=no-crop
- bjtu-logo: images/bjtu_logo.png | source=user | crop=no-crop

## page_rhythm
- P01: anchor
- P02: dense
- P03: dense
- P04: dense
- P05: dense
- P06: breathing
- P07: dense
- P08: anchor
- P09: dense
- P10: dense
- P11: dense
- P12: dense
- P13: anchor

## pptx_structure
- mode: flat

## page_visualizations
- P04: chart/bullet_chart
- P05: table/feature_matrix
- P09: table/metric_table
- P10: table/feature_matrix

## forbidden
- `mask`, `<style>`, `class`, external CSS, `<foreignObject>`, `textPath`, `@font-face`, `<animate*>`, `<set>`, `<script>` / event attributes, `<iframe>`
- HTML named entities in text; write typography as raw Unicode and escape XML reserved characters
