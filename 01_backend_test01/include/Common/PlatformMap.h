#ifndef PLATFORMMAP_H
#define PLATFORMMAP_H

#include <vector>
#include <map>
#include <cmath>
#include <algorithm>

// ==================== 站台连续坐标地图（社会力模型专用；取代 0.2m 元胞网格） ====================
// 【为什么不再用元胞网格】旧实现把站台离散为 60×200 个 0.2m 元胞（StationGrid::Cells[y][x] 判
//   CELL_OBSTACLE），碰撞只能给出"该格是/否障碍"的离散结论（轴分离式回退、同格疏散）。
//   社会力模型的核心是**连续距离驱动的力**（到墙距离、到邻居距离、到门洞距离），
//   离散格判定与之不匹配（力在格边界上跳变、子步积分无意义）。故站台几何整体改为连续坐标。
// 【现在的地图内容（单位：米，tick = 1s）】
//   · 可通行域 = **轴对齐矩形并集**：核心区 Core + 两侧车门走廊的门洞槽位 UpSlot[k]/DownSlot[k]
//   · 障碍/边界 = 可通行域边界的**线段集合** Walls（每段附带朝内法向）
//                 → 社会力模型的墙壁力直接取"点到该线段的距离"做指数衰减，无格、无扫描
//   · 判定区（到达判定）与目标点 = 连续坐标（ArrivalZone / Vec2）
//   · 门洞三态（BLOCKED / ALIGHTING / BOARDING）：门洞槽位的可通行性 + 墙段集合按状态重建
//   · 兜底防穿墙 = 位置投影回可通行域（ProjectToWalkable，连续投影，非"找空格"）
// 【尺度与几何（旧元胞 → 米；格心映射 x_m = (col + 0.5) × 0.2）】
//   站台总尺寸   12m（宽）× **45m**（长；由车门布局反推：两端站厅各 1m + 端部净距各 3m + 8 个门洞）
//   核心区       列 5..54  → x ∈ [1.0, 11.0]；行 0..224 → y ∈ [0, 45]
//   左侧走廊     列 0..4   → x ∈ [0.0, 1.0]   （**上行侧**车门，含 8 个门洞槽位）
//   右侧走廊     列 55..59 → x ∈ [11.0, 12.0] （**下行侧**车门，含 8 个门洞槽位）
//   门洞 k       行 20+25k..29+25k → y ∈ [4.0+5k, 6.0+5k]，中心 y = 5.0+5k，开口宽 **2.0m**
//   进站厅       行 0..4 → y ∈ [0, 1.0]；行 220..224 → y ∈ [44.0, 45.0]（都在核心区内，两端均可进出站）
//   端部净距     站厅边界与相邻门洞开口之间各 **3.0m**（0 号车门开口自 y=4.0 起，不再与进出口贴邻）
// 【与旧接口的对应】PlatformMap ↔ 旧 StationGrid；EnsureStationMap ↔ EnsureStationGrid；
//   DoorYMin/DoorYMax/DoorCenterY ↔ DoorRowFirst/DoorRowLast/DoorRowCenter（元胞行 → 米）。

// ==================== 基础几何 ====================

// 二维向量/点（米）
struct Vec2 {
    float x;
    float y;
    Vec2() : x(0.0f), y(0.0f) {}
    Vec2(float X, float Y) : x(X), y(Y) {}
};

// 轴对齐矩形（含边界）
struct Rect {
    float X0;
    float X1;
    float Y0;
    float Y1;

    Rect() : X0(0.0f), X1(-1.0f), Y0(0.0f), Y1(-1.0f) {}   // 默认"空矩形"（X0 > X1）

    void Set(float x0, float x1, float y0, float y1)
    {
        X0 = x0; X1 = x1; Y0 = y0; Y1 = y1;
    }

    bool Empty() const { return X0 > X1 || Y0 > Y1; }

    bool Contains(float x, float y) const
    {
        return !Empty() && x >= X0 && x <= X1 && y >= Y0 && y <= Y1;
    }

    // 矩形内最近点（点在矩形内则返回自身）
    Vec2 Clamp(float x, float y) const
    {
        float cx = x, cy = y;
        if (cx < X0) cx = X0; else if (cx > X1) cx = X1;
        if (cy < Y0) cy = Y0; else if (cy > Y1) cy = Y1;
        return Vec2(cx, cy);
    }

    Vec2 Center() const { return Vec2((X0 + X1) * 0.5f, (Y0 + Y1) * 0.5f); }
};

// ==================== 站台尺寸与布局常量（米） ====================
const float PLATFORM_CELL = 0.2f;                                      // 历史元胞边长（仅调试绘制栅格化/文档对照用）
const int   PLATFORM_CELL_COLS = 60;                                   // 显示栅格列数（= 12m / 0.2m）
const float PLATFORM_WIDTH = PLATFORM_CELL_COLS * PLATFORM_CELL;       // 12.0 m

// 门洞走廊加深（本轮：1.0 → 1.4m）：走廊从站台边缘（核心区边界）向列车方向延伸 1.4m。
// 「与站台 20cm 间隔不变」= 4→5 完成判定区靠站台一侧的边界，始终比核心区边界退 0.20m
//   （深 1.0m 时：判定区 x≤0.80、核心边界 1.00；深 1.4m 时：判定区 x≤1.20、核心边界 1.40）。
const float PLATFORM_CORE_X0 = 1.4f;                                   // 核心区（9.2m 宽）
const float PLATFORM_CORE_X1 = 10.6f;                                  // = 12.0 − 1.4
const float PLATFORM_UP_DOOR_X0 = 0.0f;                                // 左侧（上行侧）车门走廊
const float PLATFORM_UP_DOOR_X1 = PLATFORM_CORE_X0;
const float PLATFORM_DOWN_DOOR_X0 = PLATFORM_CORE_X1;                  // 右侧（下行侧）车门走廊
const float PLATFORM_DOWN_DOOR_X1 = 12.0f;
// 车门走廊"**列车侧一层**"（x 向）：上下车落点与"上车到达"判定都以它为基准。
// 上车：乘客从站台走进门洞，**走到列车侧一层附近**才判达（真正"穿过门洞"再上车）；
// 下车：乘客**从列车侧一层出现**（从车门走下来），再穿过整个门洞走向站台。
// 目标点 = 走廊最深处前 10cm（x=0.10 / 11.90）；4→5 完成判定区 = 距站台边缘 10cm（x≤1.30 / x≥10.70）。

const float PLATFORM_UP_DOOR_TRAIN_X = 0.10f;   // 最深（车体 x=0）前 10cm
const float PLATFORM_DOWN_DOOR_TRAIN_X = 11.90f;  // 最深（车体 x=12）前 10cm


const float PLATFORM_CONCOURSE_DEPTH = 1.0f;                           // 两端进出站厅深度（y）

// ---- 区域图粒度（区域/路径点用；为将来障碍寻路预留）----
const int   PLATFORM_CORE_BAND_COUNT = 4;                              // 核心区（两端厅之间）纵向粗分段数
const float PLATFORM_DOOR_WAYPOINT_OUT = 0.8f;                         // 门洞开口外侧路径点的外推距离（m，出门洞用）
const float PLATFORM_DOOR_WAYPOINT_IN  = 0.35f;                        // 门洞开口内侧路径点的内推距离（m，进门洞用）

// ---- 车门布局（与事件19/26 的车门容量口径一致）----
const int   PLATFORM_DOOR_COUNT = 8;                                   // 单方向车门数（左 8 + 右 8）
const int   PLATFORM_DOORS_PER_CAR = 2;                                // 每车厢车门数（8 = 2 × 4 车厢）
// 门洞开口宽（沿站台纵向 y）：2.0m（本轮按用户要求回调；1.1m 会同时压缩上下客走廊、吞吐下降）。
// 2.0m 可容**双列并行**进出（每列 ~1.0m；每列各走门洞的一半，见 SocialForceMovement 的 (b1) 目标点）。
const float PLATFORM_DOOR_WIDTH = 2.0f;
const float PLATFORM_DOOR_SPACING = 5.0f;                              // 门洞中心间距（门洞间净距 3m）
// **端部进出站厅与相邻门洞开口之间的净间距**（用户要求：0 号车门与进出口之间留 3m，两端对称）。
// 该间距把"进出站厅"与"第一个门洞"分开，避免上下车客流与进出站客流在门口直接对冲。
const float PLATFORM_DOOR_END_GAP = 3.0f;
// 第 0 个门洞中心 y = 站厅深度 + 端部间距 + 半个门洞宽 = 1.0 + 3.0 + 1.0 = 5.0m
//（2.0m 宽门洞下，门洞开口 y∈[4.0, 6.0]，与站厅边界 y=1.0 之间正好 3.0m 净距）
const float PLATFORM_DOOR_FIRST_CENTER = PLATFORM_CONCOURSE_DEPTH + PLATFORM_DOOR_END_GAP + PLATFORM_DOOR_WIDTH * 0.5f;
// 站台总长：**两端各留一个端部间距**，由车门布局反推（站台随门洞布局同步扩大）：
//   y=0 站厅 [0,1] → 3m 间距 → 门0 [4,6] →…（间距 5m）…→ 门7 [39,41] → 3m 间距 → 站厅 [44,45]
const float PLATFORM_LENGTH = PLATFORM_DOOR_FIRST_CENTER
                            + (float)(PLATFORM_DOOR_COUNT - 1) * PLATFORM_DOOR_SPACING
                            + PLATFORM_DOOR_WIDTH * 0.5f
                            + PLATFORM_DOOR_END_GAP + PLATFORM_CONCOURSE_DEPTH;      // 45.0 m
const int   PLATFORM_CELL_ROWS = (int)(PLATFORM_LENGTH / PLATFORM_CELL + 0.5f);      // 225（= 45m / 0.2m）

inline float DoorCenterY(int k) { return PLATFORM_DOOR_FIRST_CENTER + (float)k * PLATFORM_DOOR_SPACING; }
inline float DoorYMin(int k) { return DoorCenterY(k) - PLATFORM_DOOR_WIDTH * 0.5f; }
inline float DoorYMax(int k) { return DoorCenterY(k) + PLATFORM_DOOR_WIDTH * 0.5f; }

// 由 y 反推门序（最近门洞，O(1)；用于目标点被改写过后的兜底判定）
inline int DoorIndexFromY(float y)
{
    int k = (int)((y - PLATFORM_DOOR_FIRST_CENTER) / PLATFORM_DOOR_SPACING + 0.5f);
    if (k < 0) k = 0;
    else if (k >= PLATFORM_DOOR_COUNT) k = PLATFORM_DOOR_COUNT - 1;
    return k;
}

// 车门所属车厢（与事件19 的 GetDoorClearCond 口径一致：车厢 = 门序 / 每车厢车门数）
inline int CarIndexOfDoor(int k) { return k / PLATFORM_DOORS_PER_CAR; }

// 车门序号（按车厢推定的**兜底**门序）：车厢 = ID%4，子门 = (ID/4)%每车厢车门数
inline int DoorIndexOfPassenger(int passengerID)
{
    int car = passengerID % 4;
    int sub = (passengerID / 4) % PLATFORM_DOORS_PER_CAR;
    return car * PLATFORM_DOORS_PER_CAR + sub;
}

// ==================== 车门槽位（侧别 + 门序，按"实际所选车门"计账） ====================
// 槽位 = 侧别 * PLATFORM_DOOR_COUNT + 门序；侧别 0 = 左侧（上行侧），1 = 右侧（下行侧）。
inline int MakeDoorSlot(int side, int doorIdx) { return side * PLATFORM_DOOR_COUNT + doorIdx; }
inline int SideOfDoorSlot(int slot)   { return (slot >= 0) ? (slot / PLATFORM_DOOR_COUNT) : 0; }
inline int DoorOfDoorSlot(int slot)   { return (slot >= 0) ? (slot % PLATFORM_DOOR_COUNT) : 0; }
inline bool IsValidDoorSlot(int slot) { return slot >= 0 && slot < 2 * PLATFORM_DOOR_COUNT; }
inline int CarIndexOfPassengerSlot(int slot, int passengerID)
{
    if (IsValidDoorSlot(slot)) return CarIndexOfDoor(DoorOfDoorSlot(slot));
    return passengerID % 4;
}

// ==================== 上车完成判定（米）：4→5 的判据 ====================
// **必须真正走进门洞**：乘客进入本车门走廊、且距站台边缘 ≤ `SF_BOARD_DONE_GAP`（默认 0.10m）——
//   即 x ≤ PLATFORM_CORE_X0 − 0.10（左）/ x ≥ PLATFORM_CORE_X1 + 0.10（右），且 y 落在门洞槽位带 ±容差内，
//   才判"完成上车"（4→5）。判据常量见 SocialForceMovement.h（SF_BOARD_DONE_GAP / SF_BOARD_BAND_TOL）。
// 注：2→3（候车）与 3→4（预约）判据各自独立（门旁队列列内 / 门洞开口面 3m 圆、ready + 车厢余位）。
// 为什么不再用"门前 2.4m 半圆内即判达候车"：那会让乘客在门外的站台上就被判达、永远不进洞。

// ==================== 下车门选择参数（允许上/下车车厢不同；定义在此以便事件26 早于运动模块可见） ====
// 代价 = |门序差| × SHIFT + 该门下车负载 × QUEUE（单位：米，与步行距离同量纲）
// 注：SHIFT 的"每偏移 1 个门序"指门序之差（相邻门洞中心实际相距 PLATFORM_DOOR_SPACING = 5m），
//     其数值 1.6m 沿用旧实现口径（旧值 8 格 × 0.2m/格 = 1.6m）。
const float PLATFORM_ALIGHT_SHIFT_PENALTY = 1.6f;   // 每偏移 1 个门序折算的步行代价
const float PLATFORM_ALIGHT_QUEUE_PENALTY = 0.8f;   // 每名同门下车乘客折算的步行代价

// ==================== 门洞（外侧走廊）状态 ====================
enum DoorCorridorState {
    DOOR_CORRIDOR_BLOCKED   = 0,   // 无列车停靠：门洞槽位**不可通行**（核心侧墙补上封堵段）
    DOOR_CORRIDOR_ALIGHTING = 1,   // 列车处理下车：槽位可通行，但对**上车乘客**产生"相对障碍"排斥
    DOOR_CORRIDOR_BOARDING  = 2    // 列车处理上车：槽位普通空间（正常通行、无排斥）
};

// ==================== 边界墙段（社会力模型的墙壁力来源） ====================
// 每段是轴对齐线段，附带**朝内法向**（指向可通行域，供退化情形使用）与轴对齐包围盒
//（XMin..XMax × YMin..YMax，由端点直接确定）——包围盒用于力计算前的**廉价远距离剔除**：
// 绝大多数乘客远离墙壁，仅两次比较即可跳过该墙段（省去"投影 + sqrt + exp"）。
struct WallSegment {
    float X0, Y0, X1, Y1;   // 端点（米）
    float NX, NY;           // 朝内法向（单位向量）
    float XMin, XMax, YMin, YMax;   // 轴对齐包围盒（米）

    WallSegment() : X0(0), Y0(0), X1(0), Y1(0), NX(0), NY(0),
                    XMin(0), XMax(0), YMin(0), YMax(0) {}

    WallSegment(float x0, float y0, float x1, float y1, float nx, float ny)
        : X0(x0), Y0(y0), X1(x1), Y1(y1), NX(nx), NY(ny)
    {
        XMin = (x0 < x1) ? x0 : x1;
        XMax = (x0 < x1) ? x1 : x0;
        YMin = (y0 < y1) ? y0 : y1;
        YMax = (y0 < y1) ? y1 : y0;
    }
};

// 点到线段的最近点距离；方向 = 行人 − 最近点（单位向量，指向远离墙的一侧）。
// 点恰好落在线段上时用朝内法向兜底。返回非负距离。
inline float DistToWall(const WallSegment& w, float px, float py, float& nx, float& ny)
{
    const float vx = w.X1 - w.X0, vy = w.Y1 - w.Y0;
    const float wx = px - w.X0, wy = py - w.Y0;
    const float len2 = vx * vx + vy * vy;
    float t = (len2 > 1e-9f) ? (wx * vx + wy * vy) / len2 : 0.0f;
    if (t < 0.0f) t = 0.0f; else if (t > 1.0f) t = 1.0f;
    const float qx = w.X0 + t * vx, qy = w.Y0 + t * vy;
    float dx = px - qx, dy = py - qy;
    const float d = std::sqrt(dx * dx + dy * dy);
    if (d > 1e-4f) { nx = dx / d; ny = dy / d; }
    else { nx = w.NX; ny = w.NY; }
    return d;
}

// 点到矩形的最短距离；方向 = 行人 − 矩形最近点（单位向量，指向远离矩形的一侧）
inline float DistToRect(const Rect& r, float px, float py, float& nx, float& ny)
{
    const Vec2 q = r.Clamp(px, py);
    float dx = px - q.x, dy = py - q.y;
    const float d = std::sqrt(dx * dx + dy * dy);
    if (d > 1e-4f) { nx = dx / d; ny = dy / d; }
    else { nx = 0.0f; ny = 0.0f; }   // 点在矩形内：无方向（调用方自行处理）
    return d;
}

// ==================== 判定区（连续矩形，单位米） ====================
struct ArrivalZone {
    float XMin, XMax, YMin, YMax;

    ArrivalZone() : XMin(0.0f), XMax(-1.0f), YMin(0.0f), YMax(-1.0f) {}

    void Set(float x0, float x1, float y0, float y1)
    {
        XMin = x0; XMax = x1; YMin = y0; YMax = y1;
    }

    bool Contains(float x, float y) const
    {
        return XMin <= XMax && x >= XMin && x <= XMax && y >= YMin && y <= YMax;
    }

    float CenterX() const { return (XMin + XMax) * 0.5f; }
    float CenterY() const { return (YMin + YMax) * 0.5f; }
};

// ==================== 墙段分桶（加速"最近墙"查询） ====================
// 全部墙段都是轴向线段、站台沿 y 方向很长，故按 y 分桶：桶高 2.0m（45m → 23 桶，取 PLATFORM_WALL_BUCKETS）。
// 墙段插入其 y 覆盖范围内**外扩 PLATFORM_WALL_QUERY_PAD** 的所有桶，
// 于是"查行人所在桶"即可拿到 PLATFORM_WALL_QUERY_PAD 米以内的一切墙段。
// 要求：PLATFORM_WALL_QUERY_PAD ≥ 社会力模型的最大墙壁力作用距离（见 SocialForceMovement.h）。
const float PLATFORM_WALL_BUCKET = 2.0f;
const int   PLATFORM_WALL_BUCKETS = (int)(PLATFORM_LENGTH / PLATFORM_WALL_BUCKET);   // 20
const float PLATFORM_WALL_QUERY_PAD = 2.0f;

// ==================== 区域（Zone）：路径点的划分单位 ====================
// 站台被切成若干区域，区域之间以无向边相连（区域图）。乘客的"下一步朝哪走"由区域图决定：
//   当前位置区域 → （区域图最短路）→ 目标区域，取**下一跳区域**，把该区域中心夹到本区域内作为路径点。
// 现状的用途：门洞槽位是非凸的狭窄区（只能从"门洞开口"进出），因此出门洞/进门洞必须走区域路径点；
//   核心区与两端厅仍是直线直达（不绕路）。
// 将来接入障碍寻路：细化核心区分段（甚至按障碍切格子），把 WaypointToward 的下一跳换成 A*/Dijkstra 即可，
//   调用方（社会力驱动力）无需改动。
enum ZoneKind {
    ZONE_CORE       = 0,   // 核心区纵向分段（含两端进出站厅段）
    ZONE_CONCOURSE  = 1,   // 两端进出站厅（核心区的首/末段，单独标出便于"到站厅即判达"）
    ZONE_DOOR_SLOT  = 2    // 车门走廊门洞槽位（非凸：只能从核心区一侧的门洞开口进出）
};

struct Zone {
    int Kind;            // ZoneKind
    int Side;            // 门洞槽位所属侧别（0=左/上行侧 1=右/下行侧；非门洞区为 -1）
    int DoorIndex;       // 门洞槽位门序（非门洞区为 -1）
    Rect Area;           // 区域矩形（连续坐标，米）
    Vec2 Center;         // 区域中心
    int Links[12];       // 相邻区域索引（无向图）
    Vec2 WpLink[12];     // **朝该相邻区域走时的区域路径点**（与 Links 一一对应）
    int LinkCount;

    Zone() : Kind(ZONE_CORE), Side(-1), DoorIndex(-1), LinkCount(0)
    {
        for (int i = 0; i < 12; ++i) { Links[i] = -1; WpLink[i] = Vec2(); }
    }

    // 建边并登记"朝该邻居走"的路径点（区域图就绪后，路径点由逐区域定义，不再由调用方临时拼凑）
    void AddLink(int z, float wpx, float wpy)
    {
        if (z < 0) return;
        for (int i = 0; i < LinkCount; ++i) if (Links[i] == z) return;   // 去重
        if (LinkCount < 12)
        {
            Links[LinkCount] = z;
            WpLink[LinkCount] = Vec2(wpx, wpy);
            ++LinkCount;
        }
    }

    // 朝某邻居的路径点（未登记则返回 false）
    bool WaypointFor(int neighbor, Vec2& wp) const
    {
        for (int i = 0; i < LinkCount; ++i)
            if (Links[i] == neighbor) { wp = WpLink[i]; return true; }
        return false;
    }
};

// ==================== 站台连续地图 ====================
struct PlatformMap {
    // ---- 可通行域（矩形并集）----
    Rect Core;                                 // 核心区（含两端进出站厅）
    Rect UpSlot[PLATFORM_DOOR_COUNT];          // 左侧（上行侧）各门洞槽位
    Rect DownSlot[PLATFORM_DOOR_COUNT];        // 右侧（下行侧）各门洞槽位
    Rect UpStrip;                              // 左侧走廊整条（绘制/导出用）
    Rect DownStrip;                            // 右侧走廊整条（绘制/导出用）
    bool SlotOpen[2][PLATFORM_DOOR_COUNT];     // 各门洞槽位当前是否可通行（随门洞三态）

    // ---- 边界墙段（社会力墙壁力）----
    std::vector<WallSegment> Walls;            // 当前有效墙段（门洞封堵段随三态重建）
    std::vector<int> WallBucket[PLATFORM_WALL_BUCKETS];   // y 桶 -> Walls 下标

    // ---- 门洞三态 ----
    int  DoorState[2];                         // [0]=左侧(上行侧) [1]=右侧(下行侧)
    bool RZoneActive[2];                       // 该侧是否处于"列车处理下车"（相对障碍：仅排斥上车乘客）

    // ---- 判定区 ----
    ArrivalZone DoorZoneUp[PLATFORM_DOOR_COUNT];     // 左侧各门洞槽位判定区
    ArrivalZone DoorZoneDown[PLATFORM_DOOR_COUNT];   // 右侧各门洞槽位判定区
    ArrivalZone ZoneExitTop;                         // 上端进出站厅
    ArrivalZone ZoneExitBottom;                      // 下端进出站厅

    // ---- 目标点（米）----
    Vec2 BoardTargetUp[PLATFORM_DOOR_COUNT];         // 上车目标：左侧各门洞**列车侧一层**（走进门洞深处）
    Vec2 BoardTargetDown[PLATFORM_DOOR_COUNT];       // 上车目标：右侧各门洞列车侧一层
    Vec2 ExitTargetTop[6];                           // 出站目标：上端进出站厅内 6 个分散点
    Vec2 ExitTargetBottom[6];                        // 出站目标：下端进出站厅内 6 个分散点
    Vec2 EntranceTop[8];                             // 入池点：上端进出站厅内 8 个分散点
    Vec2 EntranceBottom[8];                          // 入池点：下端进出站厅内 8 个分散点

    // ---- 区域（Zone）与区域路径点：为将来的障碍寻路预留 ----
    // 把站台切成若干**区域**，区域之间连成图；乘客跨区域移动时先朝"下一个区域的路径点"走。
    // 现状：只有门洞这类**非凸/狭窄**区域需要区域路由（出门洞、进门洞），核心区与两端厅仍是直线直达；
    //       若将来加入站台内障碍（柱子/商铺/围栏），只需：
    //         ① 把核心区切得更细（增加 ZONE_CORE 段数或按障碍切分）；
    //         ② 在 WaypointToward 中去掉"仅在门洞相关时启用"的提前返回，让所有跨区域移动都走区域图，
    //            并把下一跳换成 A*/Dijkstra 的最短路（图结构与接口不变）。
    std::vector<Zone> Zones;                    // 区域表（核心区段 + 两端厅 + 16 个门洞槽位）
    int ZoneTop = -1, ZoneBottom = -1;          // 上/下端厅区域索引
    int ZoneCoreFirst = -1, ZoneCoreCount = 0;  // 核心区纵向分段（不含两端厅）在 Zones 中的起始/数量
    int ZoneDoorFirst[2];                       // 左/右门洞槽位区域的起始索引（+k = 门序）

    PlatformMap()
    {
        DoorState[0] = DoorState[1] = DOOR_CORRIDOR_BLOCKED;
        RZoneActive[0] = RZoneActive[1] = false;
        for (int s = 0; s < 2; ++s)
            for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
                SlotOpen[s][k] = false;
        ZoneDoorFirst[0] = ZoneDoorFirst[1] = -1;
    }

    // ---------- 静态几何初始化（只做一次） ----------
    void Initialize()
    {
        // 可通行域矩形
        Core.Set(PLATFORM_CORE_X0, PLATFORM_CORE_X1, 0.0f, PLATFORM_LENGTH);
        UpStrip.Set(PLATFORM_UP_DOOR_X0, PLATFORM_UP_DOOR_X1, 0.0f, PLATFORM_LENGTH);
        DownStrip.Set(PLATFORM_DOWN_DOOR_X0, PLATFORM_DOWN_DOOR_X1, 0.0f, PLATFORM_LENGTH);
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
        {
            UpSlot[k].Set(PLATFORM_UP_DOOR_X0, PLATFORM_UP_DOOR_X1, DoorYMin(k), DoorYMax(k));
            DownSlot[k].Set(PLATFORM_DOWN_DOOR_X0, PLATFORM_DOWN_DOOR_X1, DoorYMin(k), DoorYMax(k));
        }

        // 判定区（= 门洞槽位矩形本身；两端进出站厅）
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
        {
            DoorZoneUp[k].Set(PLATFORM_UP_DOOR_X0, PLATFORM_UP_DOOR_X1, DoorYMin(k), DoorYMax(k));
            DoorZoneDown[k].Set(PLATFORM_DOWN_DOOR_X0, PLATFORM_DOWN_DOOR_X1, DoorYMin(k), DoorYMax(k));
        }
        ZoneExitTop.Set(PLATFORM_CORE_X0, PLATFORM_CORE_X1, 0.0f, PLATFORM_CONCOURSE_DEPTH);
        ZoneExitBottom.Set(PLATFORM_CORE_X0, PLATFORM_CORE_X1,
                           PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH, PLATFORM_LENGTH);

        // 目标点：车门 = 门洞**列车侧一层**（乘客要走进门洞深处才算到车门）；
        //         出站 = 两端厅内 6 个分散点（按乘客ID选取，避免单点漏斗）
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
        {
            BoardTargetUp[k] = Vec2(PLATFORM_UP_DOOR_TRAIN_X, DoorCenterY(k));
            BoardTargetDown[k] = Vec2(PLATFORM_DOWN_DOOR_TRAIN_X, DoorCenterY(k));
        }
        {
            const float cols[6] = { 1.7f, 3.3f, 4.9f, 6.5f, 8.1f, 9.7f };   // 旧元胞列 8,16,24,32,40,48
            for (int i = 0; i < 6; ++i)
            {
                ExitTargetTop[i] = Vec2(cols[i], PLATFORM_CONCOURSE_DEPTH * 0.5f);
                ExitTargetBottom[i] = Vec2(cols[i], PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH * 0.5f);
            }
        }
        // 入池点：两端厅内各 8 个分散点（旧元胞列 22/26/30/34 × 行偏移 1/3）
        {
            const float cols[4] = { 4.5f, 5.3f, 6.1f, 6.9f };
            const float rowOff[2] = { 0.3f, 0.7f };
            for (int ci = 0; ci < 4; ++ci)
                for (int ri = 0; ri < 2; ++ri)
                {
                    EntranceTop[ci * 2 + ri] = Vec2(cols[ci], rowOff[ri]);
                    EntranceBottom[ci * 2 + ri] = Vec2(cols[ci], PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH + rowOff[ri]);
                }
        }

        // ---- 区域（Zone）与区域路径点 ----
        // 核心区纵向切分：两端进出站厅各 1 段 + 中间 PLATFORM_CORE_BAND_COUNT 段；再挂 16 个门洞槽位区域。
        // 区域之间连边并登记"朝该邻居走"的路径点 —— 这就是**划分区域设立的路径点**：
        //   门洞槽位 ←→ 其中心所在的中间段，路径点 = 门洞开口外侧 PLATFORM_DOOR_WAYPOINT_OUT 米处；
        //   中间段 ←→ 相邻段，路径点 = 两段共享边界的中点（现状用不到，接入障碍寻路后即生效）。
        Zones.clear();
        {
            const float y0 = PLATFORM_CONCOURSE_DEPTH;
            const float y1 = PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH;
            const float band = (y1 - y0) / (float)PLATFORM_CORE_BAND_COUNT;

            Zone zTop;                                  // 0：上端进出站厅
            zTop.Kind = ZONE_CONCOURSE;
            zTop.Area.Set(PLATFORM_CORE_X0, PLATFORM_CORE_X1, 0.0f, PLATFORM_CONCOURSE_DEPTH);
            zTop.Center = zTop.Area.Center();
            Zones.push_back(zTop);
            ZoneTop = (int)Zones.size() - 1;

            ZoneCoreFirst = (int)Zones.size();          // 1..4：核心区中间段
            ZoneCoreCount = PLATFORM_CORE_BAND_COUNT;
            for (int b = 0; b < PLATFORM_CORE_BAND_COUNT; ++b)
            {
                Zone z;
                z.Kind = ZONE_CORE;
                z.Area.Set(PLATFORM_CORE_X0, PLATFORM_CORE_X1, y0 + band * b, y0 + band * (b + 1));
                z.Center = z.Area.Center();
                Zones.push_back(z);
            }

            Zone zBottom;                               // 5：下端进出站厅
            zBottom.Kind = ZONE_CONCOURSE;
            zBottom.Area.Set(PLATFORM_CORE_X0, PLATFORM_CORE_X1, y1, PLATFORM_LENGTH);
            zBottom.Center = zBottom.Area.Center();
            Zones.push_back(zBottom);
            ZoneBottom = (int)Zones.size() - 1;

            // 核心区各段链式连边（路径点 = 共享边界中点；x 取站台中心线）
            const float xc = (PLATFORM_CORE_X0 + PLATFORM_CORE_X1) * 0.5f;
            for (int i = 0; i + 1 < (int)Zones.size(); ++i)
            {
                const float yb = Zones[i].Area.Y1;
                Zones[i].AddLink(i + 1, xc, yb);
                Zones[i + 1].AddLink(i, xc, yb);
            }

            // 门洞槽位区域（左 8 + 右 8）：与"门洞中心所在的核心段"连边
            for (int side = 0; side < 2; ++side)
            {
                ZoneDoorFirst[side] = (int)Zones.size();
                for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
                {
                    const float yk = DoorCenterY(k);
                    int cb = ZoneCoreFirst;
                    for (int b = 0; b < ZoneCoreCount; ++b)
                        if (yk >= Zones[ZoneCoreFirst + b].Area.Y0 && yk <= Zones[ZoneCoreFirst + b].Area.Y1)
                        { cb = ZoneCoreFirst + b; break; }

                    // 门洞开口两侧各一个路径点（**方向不同、点也不同**，这是关键）：
                    //   · 门洞槽位 → 核心区：开口**外侧** PLATFORM_DOOR_WAYPOINT_OUT 米（先走出门洞）
                    //   · 核心区 → 门洞槽位：开口**内侧** PLATFORM_DOOR_WAYPOINT_IN 米（必须越过开口进洞，
                    //     否则行人走到开口外侧就"到点停车"（目标点=自身位置 → 驱动力为 0），永远进不了门洞：
                    //     实测候车人群全部停在开口外 0.8m 处、每个门洞每趟车只判达约 1 人、吞吐崩到 1/5）
                    const float mouthOut = (side == 0) ? PLATFORM_CORE_X0 + PLATFORM_DOOR_WAYPOINT_OUT
                                                       : PLATFORM_CORE_X1 - PLATFORM_DOOR_WAYPOINT_OUT;
                    const float mouthIn  = (side == 0) ? PLATFORM_CORE_X0 - PLATFORM_DOOR_WAYPOINT_IN
                                                       : PLATFORM_CORE_X1 + PLATFORM_DOOR_WAYPOINT_IN;

                    Zone z;
                    z.Kind = ZONE_DOOR_SLOT;
                    z.Side = side;
                    z.DoorIndex = k;
                    z.Area = SlotRect(side, k);
                    z.Center = z.Area.Center();
                    z.AddLink(cb, mouthOut, yk);            // 出门洞：朝开口外侧走
                    Zones.push_back(z);
                    const int zi = (int)Zones.size() - 1;
                    Zones[cb].AddLink(zi, mouthIn, yk);     // 进门洞：先越过开口（点**在洞内**）
                }
            }
        }

        // 门洞初始状态：无列车停靠 → 两侧门洞槽位均不可通行
        SetAllDoorCorridors(DOOR_CORRIDOR_BLOCKED);
    }

    // ---------- 门洞三态 ----------
    void SetDoorCorridorState(int side, int st)
    {
        if (side < 0 || side > 1) return;
        DoorState[side] = st;
        RZoneActive[side] = (st == DOOR_CORRIDOR_ALIGHTING);
        const bool open = (st != DOOR_CORRIDOR_BLOCKED);
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
            SlotOpen[side][k] = open;
        RebuildWalls();      // 槽位开放/封堵 → 边界墙段集合重建
    }

    void SetAllDoorCorridors(int st)
    {
        // 两次 SetDoorCorridorState 各重建一次墙段（无妨，仅列车到发时调用）
        SetDoorCorridorState(0, st);
        SetDoorCorridorState(1, st);
    }

    int GetDoorCorridorState(int side) const
    {
        return (side >= 0 && side <= 1) ? DoorState[side] : DOOR_CORRIDOR_BLOCKED;
    }

    bool SlotIsOpen(int side, int k) const
    {
        return (side >= 0 && side <= 1 && k >= 0 && k < PLATFORM_DOOR_COUNT) ? SlotOpen[side][k] : false;
    }

    const Rect& SlotRect(int side, int k) const
    {
        return (side == 0) ? UpSlot[k] : DownSlot[k];
    }

    // 上车目标点（门洞**列车侧一层**：走进门洞深处才算到车门）
    Vec2 DoorTarget(int side, int k) const
    {
        return (side == 0) ? BoardTargetUp[k] : BoardTargetDown[k];
    }

    // 门前候车锚点 = 门洞开口在**核心区侧墙**上的中点（供可视化/文档使用：门外候车人群的参考点）
    Vec2 DoorAnchor(int side, int k) const
    {
        const float x = (side == 0) ? PLATFORM_CORE_X0 : PLATFORM_CORE_X1;
        return Vec2(x, DoorCenterY(k));
    }

    // 下车落点 = 该门洞走廊的**列车侧一层**（左 x=0.30 / 右 x=11.70）× 门洞中心行。
    // 语义：乘客**从车门走下来**（出现在列车侧），随后穿过整个门洞走向站台——而不是凭空出现在站台侧。
    Vec2 AlightDropPoint(int side, int k) const
    {
        const float x = (side == 0) ? PLATFORM_UP_DOOR_TRAIN_X : PLATFORM_DOWN_DOOR_TRAIN_X;
        return Vec2(x, DoorCenterY(k));
    }

    // ---------- 区域（Zone）查询与区域路径点 ----------
    // 点所属区域索引（-1 = 不属于任何区域，例如封堵门洞内侧/墙外）。
    // **性能**：改为 O(1) 解析求区域——原来是"16 个门洞槽位矩形 + 6 个核心段矩形"逐个 Contains 的线性扫描，
    // 每个乘客每 tick 一次、20 站台 × 上万 tick，是热路径上可观的常数（用 x 落在哪条走廊分流，
    // 再用 DoorIndexFromY 直接定位门洞；核心区用纵向分段长度直接算段号，两端厅单独判）。
    int ZoneAt(float x, float y) const
    {
        if (y < 0.0f || y > PLATFORM_LENGTH) return -1;

        // ① 两条车门走廊（x 落在走廊带内）：门序由 y 就近推定，再确认确实落在该门洞开口内
        if (x < PLATFORM_CORE_X0)
        {
            if (x < PLATFORM_UP_DOOR_X0) return -1;
            return SlotContainsY(0, y) ? DoorSlotZone(0, DoorIndexFromY(y)) : -1;
        }
        if (x > PLATFORM_CORE_X1)
        {
            if (x > PLATFORM_DOWN_DOOR_X1) return -1;
            return SlotContainsY(1, y) ? DoorSlotZone(1, DoorIndexFromY(y)) : -1;
        }

        // ② 核心区（x ∈ [CORE_X0, CORE_X1]）：两端厅 / 中间分段（各段等长，直接算段号，无扫描）
        if (y < PLATFORM_CONCOURSE_DEPTH) return ZoneTop;
        if (y >= PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH) return ZoneBottom;
        const float band = (PLATFORM_LENGTH - 2.0f * PLATFORM_CONCOURSE_DEPTH) / (float)PLATFORM_CORE_BAND_COUNT;
        int b = (int)((y - PLATFORM_CONCOURSE_DEPTH) / band);
        if (b < 0) b = 0;
        if (b >= PLATFORM_CORE_BAND_COUNT) b = PLATFORM_CORE_BAND_COUNT - 1;
        return ZoneCoreFirst + b;
    }

    // 该侧门洞 k 的开口是否包含 y（O(1)：先用 DoorIndexFromY 定位，再判定开口区间）
    bool SlotContainsY(int side, float y) const
    {
        const int k = DoorIndexFromY(y);
        return y >= DoorYMin(k) && y <= DoorYMax(k);
    }

    // 门洞槽位区域索引
    int DoorSlotZone(int side, int k) const
    {
        if (side < 0 || side > 1 || k < 0 || k >= PLATFORM_DOOR_COUNT) return -1;
        return ZoneDoorFirst[side] + k;
    }

    // 端厅区域索引（top=true 上端）
    int ExitZoneIndex(bool top) const { return top ? ZoneTop : ZoneBottom; }

    // 区域图最短路：求 from → to 的**下一跳区域**（BFS；区域数 ≤ 22，代价可忽略）。
    // 做法：从目标 to 反向 BFS，prev[v] 即"v 朝 to 的下一跳"。
    // 将来换成 A*/Dijkstra 只需改这里（图结构与调用方不变）。
    int ZoneNextHop(int from, int to) const
    {
        if (from < 0 || to < 0 || from == to) return -1;
        const int n = (int)Zones.size();
        if (from >= n || to >= n || n > 64) return -1;
        int prev[64];
        bool seen[64];
        int queue[64];
        for (int i = 0; i < n; ++i) { prev[i] = -1; seen[i] = false; }
        int qh = 0, qt = 0;
        queue[qt++] = to;
        seen[to] = true;
        while (qh < qt && !seen[from])
        {
            const int cur = queue[qh++];
            for (int i = 0; i < Zones[cur].LinkCount; ++i)
            {
                const int nb = Zones[cur].Links[i];
                if (nb < 0 || nb >= n || seen[nb]) continue;
                seen[nb] = true;
                prev[nb] = cur;          // 从 nb 走一步即到 cur（更靠近 to）
                queue[qt++] = nb;
            }
        }
        return seen[from] ? prev[from] : -1;
    }

    // 当前位置区域的"下一步路径点"：取区域图中 from → to 的下一跳，再用**该区域登记的路径点**。
    // 返回 false 表示无需路径点（同区、无路可走、或非门洞相关的跨区移动——核心区/端厅直线直达不绕路）。
    bool WaypointToward(int from, int to, Vec2& wp) const
    {
        if (from < 0 || to < 0 || from == to) return false;
        const int n = (int)Zones.size();
        if (from >= n || to >= n) return false;
        // 现状只对"门洞槽位"这类非凸区域启用区域路由；核心区/端厅之间直线直达。
        // 将来加入站台内障碍（柱子/商铺/围栏）时，把下面这行删掉，所有跨区域移动即走区域图。
        if (Zones[from].Kind != ZONE_DOOR_SLOT && Zones[to].Kind != ZONE_DOOR_SLOT) return false;

        // 【本轮修复】核心区**非门洞中心段** → 门洞槽位：直接取"门洞开口外侧"作为路径点，
        //   不再先绕到核心段边界中点 (x=6.0, y=段边界)。
        //   原因：核心区按 y 切成 4 段，段间唯一路径点在 x=6.0；乘客在段 1（y>11.75）、
        //   目标门在段 0 时，会被先带到站台中心再折返门洞（T=1698 乘客 6057 的 5.8m 绕行）。
        //   同段（from == 门洞中心所在段）仍走原有 mouthIn 路径点，保证能真正越过开口进洞。
        if (Zones[from].Kind == ZONE_CORE && Zones[to].Kind == ZONE_DOOR_SLOT)
        {
            int cb = -1;   // 门洞中心所在的核心段
            for (int i = 0; i < Zones[to].LinkCount; ++i)
            {
                const int nb = Zones[to].Links[i];
                if (nb >= 0 && nb < n && Zones[nb].Kind == ZONE_CORE) { cb = nb; break; }
            }
            if (cb >= 0 && from != cb && Zones[to].Side >= 0 && Zones[to].DoorIndex >= 0)
            {
                const int side = Zones[to].Side;
                const int k = Zones[to].DoorIndex;
                const float yk = DoorCenterY(k);
                const float mouthOut = (side == 0) ? (PLATFORM_CORE_X0 + PLATFORM_DOOR_WAYPOINT_OUT)
                                                   : (PLATFORM_CORE_X1 - PLATFORM_DOOR_WAYPOINT_OUT);
                wp = Vec2(mouthOut, yk);
                return true;
            }
        }

        const int next = ZoneNextHop(from, to);
        if (next < 0) return false;
        return Zones[from].WaypointFor(next, wp);
    }

    // ---------- 边界墙段重建（门洞开放/封堵随之变化） ----------
    void RebuildWalls()
    {
        Walls.clear();

        // 1) 两端边界（y = 0 / y = L）
        Walls.push_back(WallSegment(PLATFORM_UP_DOOR_X0, 0.0f, PLATFORM_DOWN_DOOR_X1, 0.0f, 0.0f, 1.0f));
        Walls.push_back(WallSegment(PLATFORM_UP_DOOR_X0, PLATFORM_LENGTH,
                                    PLATFORM_DOWN_DOOR_X1, PLATFORM_LENGTH, 0.0f, -1.0f));

        // 2) 两侧车门外沿（列车车体侧）
        Walls.push_back(WallSegment(PLATFORM_UP_DOOR_X0, 0.0f,
                                    PLATFORM_UP_DOOR_X0, PLATFORM_LENGTH, 1.0f, 0.0f));
        Walls.push_back(WallSegment(PLATFORM_DOWN_DOOR_X1, 0.0f,
                                    PLATFORM_DOWN_DOOR_X1, PLATFORM_LENGTH, -1.0f, 0.0f));

        // 3) 两侧核心区侧墙：门洞之外为实墙；门洞开放时留开口（并补槽位两侧壁），
        //    门洞封堵时在开口处补一段"核心侧墙"（把开口封死）。
        for (int side = 0; side < 2; ++side)
        {
            const float wx = (side == 0) ? PLATFORM_CORE_X0 : PLATFORM_CORE_X1;
            const float nx = (side == 0) ? 1.0f : -1.0f;
            const float sx0 = (side == 0) ? PLATFORM_UP_DOOR_X0 : PLATFORM_DOWN_DOOR_X0;
            const float sx1 = (side == 0) ? PLATFORM_UP_DOOR_X1 : PLATFORM_DOWN_DOOR_X1;
            float cursor = 0.0f;
            for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
            {
                const float y0 = DoorYMin(k), y1 = DoorYMax(k);
                if (y0 > cursor + 1e-4f)
                    Walls.push_back(WallSegment(wx, cursor, wx, y0, nx, 0.0f));
                if (SlotIsOpen(side, k))
                {
                    Walls.push_back(WallSegment(sx0, y0, sx1, y0, 0.0f, 1.0f));    // 槽位下侧壁
                    Walls.push_back(WallSegment(sx0, y1, sx1, y1, 0.0f, -1.0f));   // 槽位上侧壁
                }
                else
                {
                    Walls.push_back(WallSegment(wx, y0, wx, y1, nx, 0.0f));        // 门洞封堵
                }
                cursor = y1;
            }
            if (cursor < PLATFORM_LENGTH - 1e-4f)
                Walls.push_back(WallSegment(wx, cursor, wx, PLATFORM_LENGTH, nx, 0.0f));
        }

        // 4) 墙段入桶（y 覆盖范围外扩 QUERY_PAD）
        for (int b = 0; b < PLATFORM_WALL_BUCKETS; ++b) WallBucket[b].clear();
        for (size_t i = 0; i < Walls.size(); ++i)
        {
            const WallSegment& w = Walls[i];
            float yA = ((w.Y0 < w.Y1) ? w.Y0 : w.Y1) - PLATFORM_WALL_QUERY_PAD;
            float yB = ((w.Y0 < w.Y1) ? w.Y1 : w.Y0) + PLATFORM_WALL_QUERY_PAD;
            int b0 = (int)(yA / PLATFORM_WALL_BUCKET);
            int b1 = (int)(yB / PLATFORM_WALL_BUCKET);
            if (b0 < 0) b0 = 0;
            if (b1 >= PLATFORM_WALL_BUCKETS) b1 = PLATFORM_WALL_BUCKETS - 1;
            for (int b = b0; b <= b1; ++b) WallBucket[b].push_back((int)i);
        }
    }

    // ---------- 查询 ----------

    // 遍历行人 y 附近（±QUERY_PAD）的全部墙段
    template <typename F>
    void ForEachWallNear(float y, F&& visit) const
    {
        int b = (int)(y / PLATFORM_WALL_BUCKET);
        if (b < 0) b = 0; else if (b >= PLATFORM_WALL_BUCKETS) b = PLATFORM_WALL_BUCKETS - 1;
        const std::vector<int>& bucket = WallBucket[b];
        for (size_t i = 0; i < bucket.size(); ++i)
            visit(Walls[bucket[i]]);
    }

    // 是否位于可通行域（核心区 ∪ 已开放的门洞槽位）
    bool IsWalkable(float x, float y) const
    {
        if (Core.Contains(x, y)) return true;
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
        {
            if (SlotOpen[0][k] && UpSlot[k].Contains(x, y)) return true;
            if (SlotOpen[1][k] && DownSlot[k].Contains(x, y)) return true;
        }
        return false;
    }

    // 是否位于站台**几何**范围内（核心区 ∪ 全部门洞槽位，忽略门洞开关状态）。
    // 用途：区分"真的落在墙体之外"（不应发生，属实现缺陷）与"门洞关闭瞬间仍滞留在槽位内"
    //（合法瞬态：门洞状态在运动更新之后才切换，该乘客会在下一刻子步被投影回核心区）。
    bool InPlatformGeometry(float x, float y) const
    {
        if (Core.Contains(x, y)) return true;
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
            if (UpSlot[k].Contains(x, y) || DownSlot[k].Contains(x, y)) return true;
        return false;
    }

    // 位置投影：把落在可通行域之外的点拉到**最近的合法位置**（防穿墙/门洞关闭时把乘客送回站台）。
    // 与旧实现的区别：不再"逐格找空格/按轴回退"，而是一次连续最近点投影（无格、无方向偏见）。
    void ProjectToWalkable(float& x, float& y) const
    {
        if (IsWalkable(x, y)) return;
        Vec2 best = Core.Clamp(x, y);
        float bestD2 = (best.x - x) * (best.x - x) + (best.y - y) * (best.y - y);
        for (int side = 0; side < 2; ++side)
        {
            for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
            {
                if (!SlotOpen[side][k]) continue;
                const Vec2 q = SlotRect(side, k).Clamp(x, y);
                const float d2 = (q.x - x) * (q.x - x) + (q.y - y) * (q.y - y);
                if (d2 < bestD2) { bestD2 = d2; best = q; }
            }
        }
        x = best.x;
        y = best.y;
    }

    // ---------- 显示栅格化（**仅供调试绘制**，不参与仿真） ----------
    // 用途：把连续地图栅格化为 0.2m 的字符图，输出与旧 StationGrid 平面图一致的画面
    //（station_viewer 等工具可直接读取）。符号：'#'=墙/不可通行、'v'=门洞走廊、'E'=进出站厅、
    // 'R'=下客让出门洞（相对障碍）、' '=可通行。
    char DebugCellSymbol(int cellX, int cellY) const
    {
        const float x = ((float)cellX + 0.5f) * PLATFORM_CELL;
        const float y = ((float)cellY + 0.5f) * PLATFORM_CELL;
        const int k = DoorIndexFromY(y);
        for (int side = 0; side < 2; ++side)
        {
            if (!SlotOpen[side][k]) continue;
            if (SlotRect(side, k).Contains(x, y))
                return RZoneActive[side] ? 'R' : 'v';
        }
        if (Core.Contains(x, y))
            return (y < PLATFORM_CONCOURSE_DEPTH ||
                    y > PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH) ? 'E' : ' ';
        return '#';
    }
};

// ==================== 获取/初始化站台地图（安全访问） ====================
// 所有对 sim.StationMaps[stationID] 的访问都应经本函数：std::map::operator[] 会默认构造一个
// "未初始化"的地图（可通行域为空），使乘客无法入池/无法运动。本函数保证返回已 Initialize 的地图。
inline PlatformMap& EnsureStationMap(std::map<int, PlatformMap>& maps, int stationID)
{
    std::map<int, PlatformMap>::iterator it = maps.find(stationID);
    if (it == maps.end())
    {
        PlatformMap map;
        map.Initialize();
        maps[stationID] = map;
        it = maps.find(stationID);
    }
    else if (it->second.Walls.empty())   // 未初始化（曾被 operator[] 默认构造）：补初始化
    {
        it->second.Initialize();
    }
    return it->second;
}

#endif // PLATFORMMAP_H
