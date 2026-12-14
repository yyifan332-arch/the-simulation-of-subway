﻿﻿﻿﻿﻿﻿# 生成"上车判定物理空间范围"示意图（PNG，GDI+ 绘制，含中文标注）
# 用法（Windows PowerShell 5.1，文件需带 UTF-8 BOM）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File web/tools/boarding_range.ps1
# 几何/阈值与仿真同源：门宽 2.0m、走廊深 1.0m、列车侧 x=0.30、判定线 0.55、完成线 0.80、
# y 判定带 = 门中心 ±1.25m、候车队列列心 = 门中心 ±1.35m。
Add-Type -AssemblyName System.Drawing

$W = 1200; $H = 880
$bmp = New-Object System.Drawing.Bitmap($W, $H)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias

function Col($r, $gg, $b) { [System.Drawing.Color]::FromArgb($r, $gg, $b) }
$bg = Col 15 22 33; $floor = Col 24 34 47; $core = Col 30 41 55
$corr = Col 29 74 107; $corrEdge = Col 61 126 166
$green = Col 46 204 113; $greenL = Col 126 226 168
$red = Col 231 76 60; $redL = Col 255 155 143
$yellow = Col 241 196 15; $yellowL = Col 245 215 110
$cyan = Col 34 211 238; $cyanL = Col 127 227 240
$text = Col 232 238 247; $dim = Col 143 163 187; $blue = Col 159 208 234

$g.Clear($bg)
$fTitle = New-Object System.Drawing.Font("Microsoft YaHei", 14, [System.Drawing.FontStyle]::Bold)
$fSub   = New-Object System.Drawing.Font("Microsoft YaHei", 9.5)
$fBody  = New-Object System.Drawing.Font("Microsoft YaHei", 9)
$fSmall = New-Object System.Drawing.Font("Microsoft YaHei", 8.5)
$fBold  = New-Object System.Drawing.Font("Microsoft YaHei", 9.5, [System.Drawing.FontStyle]::Bold)
$bText = New-Object System.Drawing.SolidBrush($text)
$bDim = New-Object System.Drawing.SolidBrush($dim)
$bGreenL = New-Object System.Drawing.SolidBrush($greenL)
$bRedL = New-Object System.Drawing.SolidBrush($redL)
$bYelL = New-Object System.Drawing.SolidBrush($yellowL)
$bCyanL = New-Object System.Drawing.SolidBrush($cyanL)
$bBlue = New-Object System.Drawing.SolidBrush($blue)
$bFloor = New-Object System.Drawing.SolidBrush($floor)
$bCore = New-Object System.Drawing.SolidBrush($core)
$bCorr = New-Object System.Drawing.SolidBrush($corr)

# ---- 映射：屏幕 X ← 平台 y；屏幕 Y ← 平台 x（x=0 在上＝车厢侧）----
$PXl = 170; $PXt = 110; $PXw = 930; $PXh = 560
$cy = 20.0; $doorW = 2.0
$y0 = $cy - $doorW / 2; $y1 = $cy + $doorW / 2
$yMin = $cy - 3.0; $yMax = $cy + 3.0
$xMax = 2.8
function SX($y) { $PXl + ($y - $yMin) / ($yMax - $yMin) * $PXw }
function SY($x) { $PXt + $x / $xMax * $PXh }

$xTrain = 0.10; $xDone = 1.30; $coreX0 = 1.4
$yB0 = $y0 - 0.25; $yB1 = $y1 + 0.25
$laneOff = $doorW / 2 + 0.35
$halfOff = $doorW / 4

# ---- 平台面 ----
$g.FillRectangle($bFloor, (SX $yMin), (SY 0), $PXw, ((SY $xMax) - (SY 0)))
$g.FillRectangle($bCore, (SX $yMin), (SY $coreX0), $PXw, ((SY $xMax) - (SY $coreX0)))
$g.FillRectangle($bCorr, (SX $y0), (SY $coreX0), ((SX $y1) - (SX $y0)), ((SY 0) - (SY $coreX0)))
$penCorr = New-Object System.Drawing.Pen($corrEdge, 1.8)
$g.DrawRectangle($penCorr, (SX $y0), (SY $coreX0), ((SX $y1) - (SX $y0)), ((SY 0) - (SY $coreX0)))

# ---- 4→5 完成判定区 ----
$bFill = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(60, 46, 204, 113))
$g.FillRectangle($bFill, (SX $yB0), (SY 0), ((SX $yB1) - (SX $yB0)), ((SY $xDone) - (SY 0)))
$penDone = New-Object System.Drawing.Pen($green, 3)
$penDone.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
$g.DrawRectangle($penDone, (SX $yB0), (SY 0), ((SX $yB1) - (SX $yB0)), ((SY $xDone) - (SY 0)))
$g.DrawString("4→5 完成判定区", $fBold, $bGreenL, (SX $yB0) + 10, (SY 0.10))
$g.DrawString("（x ≤ 1.30m，y ∈ 门中心 ±1.25m；距站台边缘 0.10m）", $fSmall, $bGreenL, (SX $yB0) + 10, (SY 0.20))

# ---- 关键线 ----
$penTrain = New-Object System.Drawing.Pen($red, 2.4)
$penTrain.DashStyle = [System.Drawing.Drawing2D.DashStyle]::DashDot
$g.DrawLine($penTrain, (SX $yMin), (SY $xTrain), (SX $yMax), (SY $xTrain))
$g.DrawString("列车侧车体 0.10m（最深处前 10cm）", $fBody, $bRedL, (SX $yMax) - 150, (SY $xTrain) + 5)

# 基准线已删除（判据改为"距站台边缘 0.10m"）: $penArr = $null




$penDone2 = New-Object System.Drawing.Pen($green, 2.6)
$g.DrawLine($penDone2, (SX $yMin), (SY $xDone), (SX $yMax), (SY $xDone))
$g.DrawString("完成线 1.30m（距站台边缘 0.10m）", $fBody, $bGreenL, (SX $yMax) - 150, (SY $xDone) + 5)

# ---- 门洞开口边界（y=19/21）----
$penDoor = New-Object System.Drawing.Pen($corrEdge, 1.5)
$penDoor.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dot
$g.DrawLine($penDoor, (SX $y0), (SY 0), (SX $y0), (SY $coreX0))
$g.DrawLine($penDoor, (SX $y1), (SY 0), (SX $y1), (SY $coreX0))
$g.DrawString("门洞下沿 y=19.00m（门宽 2.0m）", $fSmall, $bBlue, (SX $y0) - 118, (SY $coreX0) + 36)
$g.DrawString("门洞上沿 y=21.00m", $fSmall, $bBlue, (SX $y1) + 6, (SY $coreX0) + 36)

# ---- 判定带 y 边界 ----
$penBand = New-Object System.Drawing.Pen($green, 2.2)
$penBand.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
$g.DrawLine($penBand, (SX $yB0), (SY 0), (SX $yB0), (SY $xDone))
$g.DrawLine($penBand, (SX $yB1), (SY 0), (SX $yB1), (SY $xDone))



$g.DrawString("2→3 判据B：距门洞开口面（x=1.4 中点）≤3.0m", $fSmall, $bCyanL, (SX $yyA) + 6, (SY $coreX0) + 18)
$pen3 = New-Object System.Drawing.Pen($cyan, 1.6)
$pen3.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
$yyA = [Math]::Max($yMin, $cy - 3.0); $yyB = [Math]::Min($yMax, $cy + 3.0)
$g.DrawLine($pen3, (SX $yyA), (SY $coreX0), (SX $yyB), (SY $coreX0))
$g.DrawLine($pen3, (SX $yyA), ((SY $coreX0) - 10), (SX $yyA), ((SY $coreX0) + 10))
$g.DrawLine($pen3, (SX $yyB), ((SY $coreX0) - 10), (SX $yyB), ((SY $coreX0) + 10))
$g.DrawString("2→3 判据B：距门洞开口面（x=1.4 中点）≤3.0m", $fSmall, $bCyanL, (SX $yyA) + 6, (SY $coreX0) + 18)

# ---- 3→4 目标点（双列）----
$bDot = New-Object System.Drawing.SolidBrush($yellow)
$penDot = New-Object System.Drawing.Pen((Col 17 17 17), 1.4)
foreach ($yy in @(($cy - $halfOff), ($cy + $halfOff))) {
  $g.FillEllipse($bDot, ((SX $yy) - 8), ((SY $xTrain) - 8), 16, 16)
  $g.DrawEllipse($penDot, ((SX $yy) - 8), ((SY $xTrain) - 8), 16, 16)
}
$g.DrawString("3→4 目标点（门中心 ±0.50m）", $fSmall, $bYelL, (SX $yMin) + 6, (SY $xTrain) + 16)

# ---- 候车队列（两条列）----
$penQ = New-Object System.Drawing.Pen($green, 3)
foreach ($yy in @(($cy - $laneOff), ($cy + $laneOff))) {
  $g.DrawLine($penQ, (SX $yy), (SY ($coreX0 + 0.90)), (SX $yy), (SY ($coreX0 + 1.40)))
  for ($i = 0; $i -lt 2; $i++) {
    $xx = 1.9 + $i * 0.55
    $g.DrawLine($penQ, ((SX $yy) - 8), (SY $xx), ((SX $yy) + 8), (SY $xx))
  }
}
$g.DrawString("候车队列：列心 y=门中心±1.35m，行距 0.55m", $fSmall, $bGreenL, (SX ($cy - 2.6)), (SY 1.72))

# ---- 坐标刻度 ----
$penTick = New-Object System.Drawing.Pen($dim, 1)
foreach ($xx in @(0.0, 0.10, 1.30, 1.40, 2.30, 2.80)) {
  $g.DrawString(("{0:0.00}" -f $xx), $fSmall, $bDim, 122, ((SY $xx) - 8))
  $g.DrawLine($penTick, 158, (SY $xx), 168, (SY $xx))
}
$g.DrawString("x (m) 跨站台", $fSmall, $bDim, 118, (SY 0) - 30)
$g.DrawString("y (m) 沿站台", $fSmall, $bDim, 118, (SY $xMax) + 28)
foreach ($yy in @(17.0, 19.0, 20.0, 21.0, 23.0)) {
  $g.DrawString(("{0:0.00}" -f $yy), $fSmall, $bDim, ((SX $yy) - 14), (SY $xMax) + 10)
}

# ---- 标题与底部说明 ----
$g.DrawString("上车判定物理空间范围（左侧/上行侧 · 第 3 号门 · 门中心 y=20.0m）", $fTitle, $bText, 120, 26)
$g.DrawString("门宽 2.0m · 走廊深 1.4m · 目标点/列车侧 x=0.10m · 完成线 x=1.30m（距站台边缘 0.10m） · y 判定带 门中心±1.25m", $fSub, $bDim, 120, 62)

$g.DrawString("其它判据", $fBold, $bBlue, 120, 726)
$g.DrawString("3→4 预约：ready（门洞=BOARDING、该门走廊无下客、有下客的门再等 2s）", $fBody, $bText, 120, 750)
$g.DrawString("　　　　　+ 该车厢余位>0 + 列车在站且方向匹配", $fBody, $bText, 120, 774)
$g.DrawString("2→3 候车：站在队列列内（|y−列心|≤0.55m，纵深 0.35~9.15m），或进门洞开口面 3m 范围", $fBody, $bText, 120, 798)
$g.DrawString("车门容量 10/车厢 不参与 SF 上车判定（仅非 SF 的 44/45 路径使用）", $fBody, $bText, 120, 822)

$g.DrawString("4→5 完成上车", $fBold, $bGreenL, 700, 726)
$g.DrawString("x ≤ 1.30m（右镜像 x ≥ 10.70m）", $fBody, $bText, 700, 750)
$g.DrawString("y ∈ [18.75, 21.25]m = 门中心 ±1.25m", $fBody, $bText, 700, 774)
$g.DrawString("或 AtDoor 记忆（任子步到过即置位）", $fBody, $bText, 700, 798)
$g.DrawString("列车离站 → 撤销预约（退座位、回队列队首）", $fBody, $bText, 700, 822)

$out = Join-Path $PSScriptRoot 'boarding_range.png'
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"已写出 $out"
