#ifndef BOIDSMOVEMENT_H
#define BOIDSMOVEMENT_H

// ==================== 兼容占位文件（原"鸟群算法 Boids"站台移动实现） ====================
// 站台乘客移动已改为 **社会力模型（Social Force Model）+ 连续坐标地图（米）**，原 Boids 实现
// （分离/对齐/聚合 + 期望速度加权 + 轴分离式元胞碰撞 + 门前候车位）已整体删除。对应关系：
//   运动系统：SocialForceMovement.h（UpdateSocialForceMovement / AddPassengerToPedestrians）
//   实体池：  PedestrianPool.h（PedestrianPool；原 BoidsPool）
//   站台地图：../Common/PlatformMap.h（PlatformMap，连续坐标；原 StationGrid 元胞网格）
// 本文件仅用于兼容旧 include 路径（内容即转引新头文件），请勿在此添加实现。
#include "SocialForceMovement.h"

#endif // BOIDSMOVEMENT_H
