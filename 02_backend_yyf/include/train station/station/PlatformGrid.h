#ifndef PLATFORMGRID_H
#define PLATFORMGRID_H

// ==================== 兼容占位文件（原 0.2m 元胞站台网格 StationGrid） ====================
// 站台几何已由"元胞网格"改为 **连续坐标地图（米）**：可通行域 = 轴对齐矩形并集，
// 障碍/边界 = 线段集合（供社会力模型的墙壁力使用），判定区/目标点 = 连续坐标。
// 定义见 PlatformMap.h（PlatformMap / EnsureStationMap）。本文件仅用于兼容旧 include 路径。
#include "PlatformMap.h"

#endif // PLATFORMGRID_H
