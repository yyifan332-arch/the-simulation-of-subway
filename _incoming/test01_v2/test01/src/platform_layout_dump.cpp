// ==================== 站台几何 / 运动模型口径导出（社会力模型 + 连续坐标地图） ====================
// 【用途】把"站台几何（连续坐标，单位米）+ 站台乘客运动模型（社会力模型 SFM）"的全部口径导出为
//   一份纯文本报告，供文档与人工查阅。本工具**只读**几何与常量，不跑仿真、不修改任何仿真状态。
//
// 【为什么整体重写】旧版本针对"鸟群算法 Boids + 0.2m 元胞网格"导出，依赖 StationGrid / CellType /
//   CELL_OBSTACLE / DoorRowFirst / PLATFORM_*_COL_* 等标识符；站台模型改造为
//   **社会力模型 + 连续坐标地图（include/Common/PlatformMap.h）** 后这些标识符已全部删除，
//   旧文件无法编译。故本文件按新 API 重写，功能（导出一份几何 + 口径报告）保持不变。
//
// 【用法】platform_layout_dump.exe [输出文件路径]
//         省略参数 → 默认输出 output/platform_structure.txt；文件打不开时回退到标准输出。
//
// 【输出】output/platform_structure.txt（可用命令行参数覆盖）
//
// 【内容】§1 坐标系与尺度 / §2 站台几何 / §3 8 个门洞逐条 / §4 门洞三态 / §5 边界墙段清单 /
//         §6 到达判定与入池点·出站目标点 / §7 上车门与下车门选择规则 /
//         §8 运动模型口径（社会力方程 + 全部 SF_* 参数值）/ §9 与旧实现对照表 /
//         §10 60×200 显示栅格字符图 + 符号总表。
//
// 【编译】无第三方依赖，仅需 include/ 下头文件（C++11，GCC 4.9.2 可编译）：
//         g++ -std=c++11 -Wall -I include src/platform_layout_dump.cpp -o layout_dump.exe
//
// 【为什么 include Simulation.h】Simulation.h 末尾 include SocialForceMovement.h（SF_* 参数与
//   社会力积分/到达判定实现）与 PedestrianPool.h；反向 include（先 SocialForceMovement.h）会因
//   Simulation::Tick 已引用 UpdateSocialForceMovement 而报"未声明"——必须按工程既有顺序包含。
#include "../include/Simulation.h"

#include <iostream>
#include <fstream>
#include <string>
#include <vector>
#include <cstdio>

// 工程约定：事件类（BoardingAlighting / StateTransition / TrainModel 等）通过全局指针回访仿真对象，
// 其 extern 声明随 Simulation.h 一同可见。本工具只做静态几何导出、不调度任何事件，
// 但链接期仍需给出定义（与 src/main_boids_verify.cpp 同口径：定义为空指针）。
Simulation* g_Simulation = nullptr;

// ==================== 数值格式化小工具 ====================
// 为什么不直接用 std::to_string：它对 float 固定 6 位小数，既难对齐也无法控制精度；
// 报告要求"数字直接从常量读取打印"，用 snprintf 统一控制小数位可避免手写数字走样。
static std::string F1(float v) { char b[32]; std::snprintf(b, sizeof(b), "%.1f", v); return std::string(b); }
static std::string F2(float v) { char b[32]; std::snprintf(b, sizeof(b), "%.2f", v); return std::string(b); }
static std::string F3(float v) { char b[32]; std::snprintf(b, sizeof(b), "%.3f", v); return std::string(b); }

// 门洞三态名（与 DoorCorridorState 枚举一一对应）
static const char* DoorStateName(int st)
{
    switch (st)
    {
        case DOOR_CORRIDOR_BLOCKED:   return "BLOCKED(0)";
        case DOOR_CORRIDOR_ALIGHTING: return "ALIGHTING(1)";
        case DOOR_CORRIDOR_BOARDING:  return "BOARDING(2)";
        default:                      return "UNKNOWN";
    }
}

// 给"某一组两侧门洞状态"下的墙段条数：在**副本**上重建，不改动调用者的地图。
// 为什么要它：墙段集合随门洞开放/封堵重建（RebuildWalls），条数是本报告最关键的几何自检量。
static int WallCountForStates(int leftState, int rightState)
{
    PlatformMap tmp;
    tmp.Initialize();
    tmp.SetDoorCorridorState(0, leftState);
    tmp.SetDoorCorridorState(1, rightState);
    return (int)tmp.Walls.size();
}

// 紧凑打印一组点（米）
static void DumpVec2Array(std::ostream& o, const char* label, const Vec2* pts, int n)
{
    char b[48];
    o << "  " << label << "（" << n << " 点，米）: ";
    for (int i = 0; i < n; ++i)
    {
        std::snprintf(b, sizeof(b), "(%5.2f,%5.2f) ", pts[i].x, pts[i].y);
        o << b;
    }
    o << "\n";
}

// ==================== 参数表（值一律取自常量，杜绝手写漂移） ====================
struct FloatParamRow
{
    const char* Name;
    float       Value;
    const char* Unit;
    const char* Note;
};

// 社会力模型参数（SocialForceMovement.h 中全部 SF_* 常量，SF_SUBSTEPS 为整型另列）
static const FloatParamRow kSFParamRows[] = {
    { "SF_TAU",                SF_TAU,                "s",         "驱动力松弛时间 τ：越小越急、越大越迟缓；子步长 Δt/τ 须 ≤1 才稳定" },
    { "SF_V0_BASE",            SF_V0_BASE,            "m/s",       "基准期望速率 v0（= 旧 BOID_MAX_SPEED 7.5 格/tick = 1.5m/s）" },
    { "SF_V0_JITTER",          SF_V0_JITTER,          "-",         "期望速率个体差异幅度：v0 × [1−j/2, 1+j/2]，按乘客ID 确定性取值" },
    { "SF_PED_RADIUS",         SF_PED_RADIUS,         "m",         "个体半径 r_i（肩宽 0.45m → 两人接触距离 r_i+r_j = 0.44m）" },
    { "SF_PED_RADIUS_JITTER",  SF_PED_RADIUS_JITTER,  "-",         "个体半径差异：r × [1−j/2, 1+j/2]" },
    { "SF_A_PED",              SF_A_PED,              "m/s²",      "行人心理排斥强度 A" },
    { "SF_B_PED",              SF_B_PED,              "m",         "行人排斥衰减尺度 B：(r_i+r_j−d) 每增加 B，力衰减到 1/e" },
    { "SF_BODY_K",             SF_BODY_K,             "1/s²",      "身体接触法向压缩刚度 k：a = k·重叠量 g" },
    { "SF_BODY_KAPPA",         SF_BODY_KAPPA,         "1/(m·s)",   "身体接触切向摩擦 κ：a = κ·g·相对切向速度" },
    { "SF_A_WALL",             SF_A_WALL,             "m/s²",      "墙壁排斥强度 A_w（方向取墙段**朝内法向**，不用\"最近点→行人\"方向）" },
    { "SF_B_WALL",             SF_B_WALL,             "m",         "墙壁排斥衰减尺度 B_w" },
    { "SF_WALL_RANGE",         SF_WALL_RANGE,         "m",         "墙壁力作用上限；必须 ≤ PLATFORM_WALL_QUERY_PAD（桶查询外扩）" },
    { "SF_A_WALL_MAX",         SF_A_WALL_MAX,         "m/s²",      "墙壁力限幅（指数项贴身时会趋于无穷，需截断）" },
    { "SF_WALL_DAMP_RANGE",    SF_WALL_DAMP_RANGE,    "m",         "贴墙速度阻尼距离：进入后**朝墙**速度分量在速度层被消去（切向保留 → 沿墙滑行、不弹墙）" },
    { "SF_CONGEST_RADIUS",     SF_CONGEST_RADIUS,     "m",         "局部密度统计半径（近邻计数用）" },
    { "SF_CONGEST_SLOW",       SF_CONGEST_SLOW,       "-",         "每个近邻的期望速率衰减系数 c：scale = 1/(1+c·n_near)" },
    { "SF_CONGEST_MIN_SCALE",  SF_CONGEST_MIN_SCALE,  "-",         "期望速率衰减比例下限（防止人群里完全走不动）" },
    { "SF_DT",                 SF_DT,                 "s",         "子步长 Δt = 1/SF_SUBSTEPS" },
    { "SF_MAX_SPEED",          SF_MAX_SPEED,          "m/s",       "速度限幅上限（须 > SF_V0_BASE×(1+jitter/2)）" },
    { "SF_MAX_ACCEL",          SF_MAX_ACCEL,          "m/s²",      "加速度限幅上限（数值稳定用）" },
    { "SF_QUEUED_MOVE_SCALE",  SF_QUEUED_MOVE_SCALE,  "-",         "候车/排队乘客的**期望速率**比例（低速挪动、不冻结；驱动力/阻尼保持全额 → 不滑行）" },
    { "SF_QUEUED_NEIGHBOR_SCALE", SF_QUEUED_NEIGHBOR_SCALE, "-",    "候车/排队乘客的**有效邻居范围**系数（× PED_NEIGHBOR_RANGE；下限 = 两人半径和 + 余量）" },
    { "SF_QUEUED_CONTACT_MARGIN", SF_QUEUED_CONTACT_MARGIN, "m",    "候车者缩小后邻居范围的下限余量（保证贴身接触/摩擦仍生效）" },
    { "SF_QUEUED_REPULSE_SCALE",  SF_QUEUED_REPULSE_SCALE,  "-",    "候车/排队乘客**心理排斥项**的额外缩放（接触/摩擦另见下一行）" },
    { "SF_QUEUED_CONTACT_SCALE",  SF_QUEUED_CONTACT_SCALE,  "-",    "候车/排队乘客**身体接触与切向摩擦**的额外缩放（=1 即不软化：软化会出现可见重叠）" },
    { "SF_SEPARATION_MAX",     SF_SEPARATION_MAX,     "m",         "位置级去重叠：每 tick 每对重叠乘客的最大分离位移（防\"部分重叠\"，见 SocialForceMovement.h 说明）" },
    { "SF_QUEUED_SOFT",        SF_QUEUED_SOFT,        "-",         "候车/排队乘客的社会力（排斥/接触）软化系数（相互作用按两人系数之积缩放 → 队形紧实、可被侧身挤过）" },
    { "SF_R_A",                SF_R_A,                "m/s²",      "相对障碍（下客让位）排斥强度" },
    { "SF_R_B",                SF_R_B,                "m",         "相对障碍衰减尺度（作用范围比墙壁远，需把 2~3m 外候车人推开）" },
    { "SF_R_RANGE",            SF_R_RANGE,            "m",         "相对障碍作用距离上限" },
    { "SF_R_HORIZ_GAIN",       SF_R_HORIZ_GAIN,       "-",         "相对障碍**横向**分量缩小倍数（不硬顶门洞）" },
    { "SF_R_VERT_GAIN",        SF_R_VERT_GAIN,        "-",         "相对障碍**竖向**分量放大倍数（沿站台方向散开）" },
    { "SF_R_RANDOM",           SF_R_RANDOM,           "-",         "正对门洞（方向退化）时的确定性竖向破对称分量幅度" },
    { "SF_DOOR_QUEUE_PENALTY", SF_DOOR_QUEUE_PENALTY, "m/人",      "上车门选择：每名等待乘客折算的步行代价（米；5.0 = 每多 1 人等愿多走 5m 换门）" },
    { "SF_CENTER_GAIN",        SF_CENTER_GAIN,        "-",         "行走时朝站台中线（x=6.0）的横向偏好强度（叠加在期望方向上，非额外推力；0=关闭）" },
    { "SF_CENTER_FADE",        SF_CENTER_FADE,        "m",         "距目标该距离内不再施加横向偏好（保证最后一段照常走到自己车门/出站口）" },
    { "SF_REBOUND_MAX",        SF_REBOUND_MAX,        "m/s",       "\"不撞回\"：允许的逆期望方向速度上限（被墙/别人挡住应停住，而不是弹回）" },
    { "SF_STOP_SPEED",         SF_STOP_SPEED,         "m/s",       "\"排队静止\"：低于该速度视为静止（速度清零，避免候车人群持续微动）" },
    { "SF_YIELD_STANDOFF",     SF_YIELD_STANDOFF,     "m",         "先下后上：门洞开着但仍有下车客流时，上车乘客须退到开口外该距离（硬约束）" },
    { "SF_DOOR_SLOT_SPEED",    SF_DOOR_SLOT_SPEED,    "m/s",       "门洞走廊内限速（走廊仅 1m 深，全局限速会让行人被撞得来回收敛不了）" },
    { "SF_TARGET_UPDATE_DELAY", SF_TARGET_UPDATE_DELAY, "s",        "门洞转为可进（BOARDING 且走廊清空）后**再等该秒数才更新上车目标点**（此前继续按队列槽位站定）" },
    { "SF_WAIT_RADIUS",        SF_WAIT_RADIUS,        "m",         "门前候车半径：该范围内的候车乘客按候车低速站定（避免整片人群持续推挤抖动）" },
    { "SF_QUEUE_HEAD_GAP",     SF_QUEUE_HEAD_GAP,     "m",         "车门两侧排队：队首与门洞边缘的净距（沿 y，门洞两侧）" },
    { "SF_QUEUE_SPACING",      SF_QUEUE_SPACING,      "m",         "车门两侧排队：队内前后间距（沿 x，垂直墙面后退）" },
    { "SF_QUEUE_LANE_X",       SF_QUEUE_LANE_X,       "m",         "车门两侧排队：队列横向位置距核心区边界的距离（门洞正前方留通道）" },
    { "SF_QUEUE_ROW_SPLIT",    (float)SF_QUEUE_ROW_SPLIT, "人",     "车门两侧排队：单列最多该人数；第 5 人起在 y 方向另起一列（最多 SF_QUEUE_MAX_ROWS 列）" },
    { "SF_QUEUE_ROW_GAP",      SF_QUEUE_ROW_GAP,      "m",         "车门两侧排队：相邻列在 y 方向的偏移（远离门中心）" },
    { "SF_QUEUE_MAX_ROWS",     (float)SF_QUEUE_MAX_ROWS, "列",     "车门两侧排队：每侧最多列数（4 人/列 × 4 列 = 16 槽位）" },
    { "SF_QUEUE_COL_HALF",     SF_QUEUE_COL_HALF,     "m",         "队列列物理半宽（与列距 0.80m 对齐）" },
    { "SF_QUEUE_ARRIVE_R",     SF_QUEUE_ARRIVE_R,     "m",         "队列到位减速：距自己的槽位 ≤ 该值后，期望速率按 d/该值 线性衰减" },
    { "SF_QUEUE_MIN_SPEED",    SF_QUEUE_MIN_SPEED,    "m/s",       "队列到位减速的最低期望速率（略高于 SF_STOP_SPEED，避免半路被清零）" },
    { "SF_QUEUE_SLOT_EPS",     SF_QUEUE_SLOT_EPS,     "m",         "队列槽位死区：距槽位 ≤ 该值时期望速率归零，由阻尼停住" },
    { "SF_INTERACT_RANGE",     SF_INTERACT_RANGE,     "m",         "相互作用有效距离（性能优化）：超出即跳过（1.2m 处排斥仅 ≈0.25 m/s²）；哈希查询仍按 PED_NEIGHBOR_RANGE=2m" },
    { "SF_INTERACT_RAD_SQ",    SF_INTERACT_RAD_SQ,    "m²",        "力的计算截断半径平方 = SF_INTERACT_RANGE²（距离比较用平方，省 sqrt）" }
};
static const int kSFParamRowCount = (int)(sizeof(kSFParamRows) / sizeof(kSFParamRows[0]));

// 与运动模型耦合的地图/池层常量（非 SF_ 前缀，但直接决定力的计算与代价口径）
static const FloatParamRow kMapParamRows[] = {
    { "PLATFORM_WALL_QUERY_PAD",        PLATFORM_WALL_QUERY_PAD,        "m",   "墙段 y 分桶外扩；≥ SF_WALL_RANGE（保证桶内拿到全部可能作用墙段）" },
    { "PLATFORM_WALL_BUCKET",           PLATFORM_WALL_BUCKET,           "m",   "墙段 y 分桶桶高（站台长 45m / 2m ≈ 23 桶，实际 PLATFORM_WALL_BUCKETS 见下）" },
    { "PLATFORM_DOOR_END_GAP",          PLATFORM_DOOR_END_GAP,          "m",   "端部进出站厅与相邻门洞开口的**净间距**（0 号车门与进出口之间 3m，两端对称）" },
    { "PLATFORM_LENGTH",                PLATFORM_LENGTH,                "m",   "站台总长（由车门布局反推：站厅+端部间距+8 门+端部间距+站厅 = 45m）" },
    { "PLATFORM_DOOR_WIDTH",            PLATFORM_DOOR_WIDTH,            "m",   "门洞开口宽（沿站台纵向，按实际车门口径 ~2m）" },
    { "PLATFORM_DOOR_FIRST_CENTER",     PLATFORM_DOOR_FIRST_CENTER,     "m",   "首个门洞中心 y = 站厅深度 + 端部间距 + 半个门宽 = 1.0+3.0+1.0 = 5.0m" },
    { "PLATFORM_UP_DOOR_TRAIN_X",       PLATFORM_UP_DOOR_TRAIN_X,       "m",   "左侧门洞走廊\"列车侧一层\"x：下车落点 + 上车到达判定基准" },
    { "PLATFORM_DOWN_DOOR_TRAIN_X",     PLATFORM_DOWN_DOOR_TRAIN_X,     "m",   "右侧门洞走廊\"列车侧一层\"x" },
    { "SF_BOARD_DONE_GAP",              SF_BOARD_DONE_GAP,              "m",   "上车完成判据：乘客所在 x 与站台边缘（核心区边界）的间隔" },
    { "PLATFORM_DOOR_WAYPOINT_OUT",     PLATFORM_DOOR_WAYPOINT_OUT,     "m",   "区域路径点：门洞开口**外侧**外推距离（出门洞先到这个点）" },
    { "PLATFORM_DOOR_WAYPOINT_IN",      PLATFORM_DOOR_WAYPOINT_IN,      "m",   "区域路径点：门洞开口**内侧**内推距离（进门洞必须越过开口到这个点，否则会在开口外停车）" },
    { "PLATFORM_ALIGHT_SHIFT_PENALTY",  PLATFORM_ALIGHT_SHIFT_PENALTY,  "m",   "下车门选择：每偏移 1 个门序（相邻门洞中心相距 5m）折算的步行代价（沿用旧 8 格 = 1.6m 口径）" },
    { "PLATFORM_ALIGHT_QUEUE_PENALTY",  PLATFORM_ALIGHT_QUEUE_PENALTY,  "m/人", "下车门选择：每名同门下车乘客折算的步行代价" },
    { "PED_NEIGHBOR_RANGE",             PED_NEIGHBOR_RANGE,             "m",   "邻居空间哈希桶边长 / 行人相互作用查询半径（3×3 邻域）" }
};
static const int kMapParamRowCount = (int)(sizeof(kMapParamRows) / sizeof(kMapParamRows[0]));

// ==================== 显示栅格字符图（仅显示层栅格化，不参与仿真） ====================
static void DumpGrid(std::ostream& o, const PlatformMap& map,
                     const char* title, const char* tail)
{
    const int W = PLATFORM_CELL_COLS;
    const int H = PLATFORM_CELL_ROWS;

    // 先按 DebugCellSymbol 栅格化（'#'墙 'v'门洞走廊 'E'进出站厅 'R'下客让位 ' '可通行）
    std::vector<std::string> rows(H, std::string(W, ' '));
    for (int y = 0; y < H; ++y)
        for (int x = 0; x < W; ++x)
            rows[y][x] = map.DebugCellSymbol(x, y);

    // 叠加符号：上车目标点 '@'（两侧门洞中心，米坐标 → 显示格：列 = x/0.2，行 = y/0.2）
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
    {
        const Vec2 t[2] = { map.BoardTargetUp[k], map.BoardTargetDown[k] };
        for (int s = 0; s < 2; ++s)
        {
            const int cx = (int)(t[s].x / PLATFORM_CELL);
            const int cy = (int)(t[s].y / PLATFORM_CELL);
            if (cx >= 0 && cx < W && cy >= 0 && cy < H)
                rows[cy][cx] = '@';
        }
    }

    o << title;
    o << "      " << "0         1         2         3         4         5\n";
    o << "      " << "0123456789012345678901234567890123456789012345678901234567890\n";
    for (int y = 0; y < H; ++y)
    {
        char buf[16];
        std::snprintf(buf, sizeof(buf), "%5d ", y);
        o << buf << rows[y] << "\n";
    }
    o << tail;
}

// ==================== 主程序 ====================
int main(int argc, char** argv)
{
    // ---------- 1) 构造地图（静态几何 + 初始门洞状态 = 两侧封堵） ----------
    PlatformMap map;
    map.Initialize();

    // 演示副本：左侧 = 列车处理下车（槽位可通行 + 相对障碍 'R'）、右侧 = 列车处理上车（普通空间 'v'）。
    // 为什么要副本：门洞开放会**重建墙段集合**并改变 DebugCellSymbol 的输出，两幅栅格对比才看得出口径差异。
    PlatformMap mapOpen = map;
    mapOpen.SetDoorCorridorState(0, DOOR_CORRIDOR_ALIGHTING);
    mapOpen.SetDoorCorridorState(1, DOOR_CORRIDOR_BOARDING);

    // ---------- 2) 打开输出 ----------
    const char* outPath = (argc > 1) ? argv[1] : "output/platform_structure.txt";
    std::ofstream fout(outPath, std::ios::binary);
    std::ostream* outPtr = &std::cout;
    bool wroteFile = false;                    // 记录实际去向：收尾提示不能"谎报"已写文件
    if (fout.is_open())
    {
        outPtr = &fout;
        wroteFile = true;
    }
    else
    {
        std::fprintf(stderr, "[warn] 无法打开输出文件 %s，已回退到标准输出\n", outPath);
    }
    std::ostream& o = *outPtr;

    // ---------- 3) 报告头 ----------
    o << "==================== 站台结构 / 运动模型口径导出（社会力模型 + 连续坐标地图） ====================\n";
    o << "生成工具  : src/platform_layout_dump.cpp（只读几何与常量，不跑仿真）\n";
    o << "输出路径  : " << outPath << "\n";
    o << "站台口径  : 岛式站台，两线分列两侧；可通行域 = 轴对齐矩形并集，障碍 = 墙段线段集合\n";
    o << "运动模型  : 社会力模型（Helbing & Molnár 1995）+ 连续坐标（米），取代原 Boids + 0.2m 元胞网格\n";
    o << "单位口径  : 长度 m（米）、时间 tick = 1s、速度 m/s、加速度 m/s²\n";
    o << "报告性质  : **静态导出**（构造 PlatformMap::Initialize() 后的初态；未跑仿真）\n";
    o << "            运行时门洞三态随列车到发切换（见 §4），本报告同时给出两侧门洞开放的对比栅格（§10 图 B）\n\n";

    // ---------- §1 坐标系与尺度 ----------
    o << "【一、坐标系与尺度】\n";
    o << "  · 平面为轴对齐矩形：x = **横向**（0 = 左侧/上行侧车体外沿，12 = 右侧/下行侧车体外沿）；\n";
    o << "    y = **纵向**（0 = 上端，45 = 下端；即站台长度方向 = 列车编组方向）。\n";
    o << "  · 站台总尺寸 " << F2(PLATFORM_WIDTH) << "m(宽) × " << F2(PLATFORM_LENGTH) << "m(长)。\n";
    o << "  · 仿真一律用**连续坐标（米）**：位置/速度/目标点/半径/距离/力全部连续，无元胞取整、无格心映射，\n";
    o << "    无「轴分离式回退」，无「同格疏散」（这些离散机制已随元胞网格一起删除）。\n";
    o << "  · 历史口径对照（**仅供显示栅格化 / 文档对照**）：1 历史元胞 = PLATFORM_CELL = "
      << F2(PLATFORM_CELL) << "m；栅格规模 PLATFORM_CELL_COLS = " << PLATFORM_CELL_COLS
      << " 列 × PLATFORM_CELL_ROWS = " << PLATFORM_CELL_ROWS << " 行（= " << F2(PLATFORM_WIDTH)
      << "m × " << F2(PLATFORM_LENGTH) << "m）。\n";
    o << "    该 0.2m 栅格**不参与任何仿真判定**，只用于 §10 的字符图（map.DebugCellSymbol）。\n";
    o << "    米 → 显示格：列 = (int)(x / PLATFORM_CELL)，行 = (int)(y / PLATFORM_CELL)；\n";
    o << "    显示格 → 米（格心）：x = (列 + 0.5) × PLATFORM_CELL，y = (行 + 0.5) × PLATFORM_CELL。\n\n";

    // ---------- §2 站台几何 ----------
    o << "【二、站台几何（连续坐标，米）】\n";
    o << "  可通行域 = 核心区 Core ∪ **已开放**的门洞槽位 UpSlot[k]/DownSlot[k]（矩形并集）；\n";
    o << "             其余平面一律是障碍 → 由 Walls 线段集合表达（§5）。\n";
    o << "  ┌ 核心区 Core            x[" << F2(map.Core.X0) << ", " << F2(map.Core.X1) << "] y["
      << F2(map.Core.Y0) << ", " << F2(map.Core.Y1) << "]"
      << "   尺寸 " << F2(map.Core.X1 - map.Core.X0) << "m × " << F2(map.Core.Y1 - map.Core.Y0) << "m（含两端进出站厅）\n";
    o << "  ├ 左侧（**上行侧**）车门走廊 UpStrip   x[" << F2(map.UpStrip.X0) << ", " << F2(map.UpStrip.X1) << "] y["
      << F2(map.UpStrip.Y0) << ", " << F2(map.UpStrip.Y1) << "]  —— "
      << PLATFORM_DOOR_COUNT << " 个门洞槽位（每槽 " << F2(PLATFORM_DOOR_WIDTH) << "m 宽），仅开放槽位可通行\n";
    o << "  ├ 右侧（**下行侧**）车门走廊 DownStrip x[" << F2(map.DownStrip.X0) << ", " << F2(map.DownStrip.X1) << "] y["
      << F2(map.DownStrip.Y0) << ", " << F2(map.DownStrip.Y1) << "]  —— 同上（两侧对称，侧别 0 = 左/上行，1 = 右/下行）\n";
    o << "  └ 两端进出站厅（位于核心区内，两端均可进出站）：上端 y[" << F2(map.ZoneExitTop.YMin) << ", "
      << F2(map.ZoneExitTop.YMax) << "]，下端 y[" << F2(map.ZoneExitBottom.YMin) << ", "
      << F2(map.ZoneExitBottom.YMax) << "]，x[" << F2(map.ZoneExitTop.XMin) << ", " << F2(map.ZoneExitTop.XMax)
      << "]；深度 PLATFORM_CONCOURSE_DEPTH = " << F2(PLATFORM_CONCOURSE_DEPTH) << "m\n";
    o << "  · 门洞槽位矩形：x 向 1.00m（外沿→核心区侧墙），y 向 " << F2(PLATFORM_DOOR_WIDTH)
      << "m（门洞开口宽，按实际车门口径 ~2m）；上车目标点 x = **列车侧一层**（左 " << F2(PLATFORM_UP_DOOR_TRAIN_X)
      << "m / 右 " << F2(PLATFORM_DOWN_DOOR_TRAIN_X) << "m）——乘客要走进门洞深处才算到车门；\n";
    o << "    下车落点 = 同一**列车侧一层**（乘客从车门走下来出现在这里，再穿过门洞走向站台）。\n";
    o << "  · 当前门洞状态：左(上行) = " << DoorStateName(map.DoorState[0])
      << "，右(下行) = " << DoorStateName(map.DoorState[1])
      << "；槽位可通行：左 " << (map.SlotIsOpen(0, 0) ? "是" : "否")
      << "，右 " << (map.SlotIsOpen(1, 0) ? "是" : "否") << "（初态 = 无列车停靠 → 两侧封堵）\n\n";

    // ---------- §3 8 个门洞逐条 ----------
    o << "【三、门洞布局（两侧各 " << PLATFORM_DOOR_COUNT << " 个，共 " << (2 * PLATFORM_DOOR_COUNT)
      << " 个；门洞宽 PLATFORM_DOOR_WIDTH = " << F2(PLATFORM_DOOR_WIDTH)
      << "m，中心间距 PLATFORM_DOOR_SPACING = " << F2(PLATFORM_DOOR_SPACING)
      << "m，首门中心 PLATFORM_DOOR_FIRST_CENTER = " << F2(PLATFORM_DOOR_FIRST_CENTER)
      << "m）】\n";
    o << "  门序  y 区间(米)         中心 y    左(上行)目标点(x,y)   右(下行)目标点(x,y)  所属车厢  槽位尺寸(米)\n";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
    {
        const Rect& us = map.SlotRect(0, k);
        const Rect& ds = map.SlotRect(1, k);
        char buf[256];
        std::snprintf(buf, sizeof(buf),
                      "  %3d   [%6.2f, %6.2f]   %6.2f    (%5.2f,%6.2f)        (%5.2f,%6.2f)     车厢%d    %.2f x %.2f\n",
                      k, DoorYMin(k), DoorYMax(k), DoorCenterY(k),
                      map.BoardTargetUp[k].x, map.BoardTargetUp[k].y,
                      map.BoardTargetDown[k].x, map.BoardTargetDown[k].y,
                      CarIndexOfDoor(k),
                      us.X1 - us.X0, us.Y1 - us.Y0);
        o << buf;
        if (ds.X1 - ds.X0 != us.X1 - us.X0 || ds.Y1 - ds.Y0 != us.Y1 - us.Y0)
            o << "        （注：右槽位尺寸与左不一致，请核对几何初始化）\n";
    }
    o << "  · 门序 → 车厢：车厢 = 门序 / PLATFORM_DOORS_PER_CAR（每车厢 " << PLATFORM_DOORS_PER_CAR
      << " 门 → " << PLATFORM_DOOR_COUNT << " 门 = " << (PLATFORM_DOOR_COUNT / PLATFORM_DOORS_PER_CAR)
      << " 节车厢）；上车/下车计账一律按**当时槽位对应的车厢**扣减车门容量。\n";
    o << "  · 槽位编号：门洞槽位 = 侧别 × " << PLATFORM_DOOR_COUNT << " + 门序（侧别 0 = 左/上行，1 = 右/下行），\n";
    o << "    记于 Passenger::PlatformDoorIdx；由 ID 兜底推定门序的函数为 DoorIndexOfPassenger(ID)\n";
    o << "    （车厢 = ID%4，子门 = (ID/4)%每车厢车门数），仅用于预判就近端/换乘起点，不决定最终门。\n";
    o << "  · 相邻门洞之间的实墙段（前后各留 " << F2(PLATFORM_DOOR_SPACING - PLATFORM_DOOR_WIDTH)
      << "m 实墙）由 §5 的墙段清单给出。\n\n";

    // ---------- §4 门洞三态 ----------
    o << "【四、门洞三态（左右独立；随列车到发切换）】\n";
    o << "  门洞 = 两侧走廊中「该门洞槽位」的那段矩形（左 x[0,1] / 右 x[11,12]，y 向宽 "
      << F2(PLATFORM_DOOR_WIDTH) << "m）。三态定义（enum DoorCorridorState）：\n";
    o << "    0 BLOCKED   无列车停靠    几何：槽位 SlotOpen=false，**不可通行**；RebuildWalls 在核心区侧墙\n";
    o << "                                （x=1）的该门洞开口处**补一段封堵墙段**（把开口封死）。\n";
    o << "                                运动学：墙壁力把乘客挡在门前，乘客在门前**自然挤成半圆**候车；\n";
    o << "                                到达判定走路线②（门前候车半圆，见 §6）。\n";
    o << "    1 ALIGHTING 列车处理下车中 几何：槽位 SlotOpen=true，**可通行**（槽位上下两侧补侧壁墙段）；\n";
    o << "                                同时 RZoneActive[side]=true → 相对障碍。\n";
    o << "                                运动学：对**尚未判达的上车乘客**施加相对障碍力（§8 第 3 项），\n";
    o << "                                竖向×" << F2(SF_R_VERT_GAIN) << " / 横向×" << F2(SF_R_HORIZ_GAIN)
      << "，把人沿站台方向推离门洞给下客让路；\n";
    o << "                                下车乘客（TargetType=1）与已判达候车乘客**完全忽略**该力。\n";
    o << "    2 BOARDING  列车处理上车中 几何：槽位 SlotOpen=true，**普通空间**（正常通行、无排斥）。\n";
    o << "                                运动学：到达判定走路线①（走进本车门槽位即完成站台移动）。\n";
    o << "  · 切换时机：TrainArrive（有下客→1，无下客→2）／下车队列清空（→2）／TrainDepart（→0）。\n";
    o << "  · 门洞开放/封堵会调用 RebuildWalls() **重建整个墙段集合**（含侧壁段与封堵段），墙段条数随之变化（§5）。\n";
    o << "  · 本报告初态：左 = " << DoorStateName(map.DoorState[0]) << "（RZone=" << (map.RZoneActive[0] ? 1 : 0)
      << "），右 = " << DoorStateName(map.DoorState[1]) << "（RZone=" << (map.RZoneActive[1] ? 1 : 0) << "）。\n";
    o << "  · 门洞在乘客仍滞留槽位内时关闭（列车离站）= 合法瞬态：该乘客下一刻子步被 ProjectToWalkable\n";
    o << "    投影回核心区（并消去朝域外的法向速度），随后由路线②判达，不会卡死、不会穿墙。\n\n";

    // ---------- §5 边界墙段清单 ----------
    o << "【五、边界墙段清单（社会力模型墙壁力的唯一几何来源）】\n";
    o << "  · 墙段 = 轴对齐线段 WallSegment{X0,Y0,X1,Y1, 朝内法向(NX,NY), 包围盒 XMin..XMax × YMin..YMax}；\n";
    o << "    朝内法向指向可通行域（点恰落在墙段上时的方向兜底）。\n";
    o << "  · 当前状态（左 = " << DoorStateName(map.DoorState[0]) << "，右 = " << DoorStateName(map.DoorState[1])
      << "）墙段总数 = " << (int)map.Walls.size() << " 条：\n";
    o << "      2 条 两端边界（y=0、y=" << F2(PLATFORM_LENGTH) << "，横跨 x[0,12]）\n";
    o << "      2 条 两侧车体外沿（x=0、x=12，纵向贯通）\n";
    o << "      每侧核心区侧墙（x=1 / x=11）：门洞之外为实墙段；门洞封堵 → 1 条封堵段；门洞开放 → 2 条槽位侧壁段\n";
    o << "  序号  端点1(x,y)      端点2(x,y)      朝内法向(NX,NY)   包围盒 X[xmin,xmax] Y[ymin,ymax]\n";
    for (int i = 0; i < (int)map.Walls.size(); ++i)
    {
        const WallSegment& w = map.Walls[i];
        char buf[256];
        std::snprintf(buf, sizeof(buf),
                      "  %4d  (%5.2f,%6.2f)   (%5.2f,%6.2f)   (%4.1f,%4.1f)        X[%5.2f,%5.2f] Y[%5.2f,%5.2f]\n",
                      i, w.X0, w.Y0, w.X1, w.Y1, w.NX, w.NY, w.XMin, w.XMax, w.YMin, w.YMax);
        o << buf;
    }
    o << "  · 墙段如何被社会力模型使用（ComputePedestrianAccel 第 2 项）：\n";
    o << "      ① ForEachWallNear(y)：按 y 分桶（桶高 PLATFORM_WALL_BUCKET = " << F1(PLATFORM_WALL_BUCKET)
      << "m，" << PLATFORM_WALL_BUCKETS << " 桶；\n";
    o << "         墙段插入其 y 覆盖范围外扩 PLATFORM_WALL_QUERY_PAD = " << F1(PLATFORM_WALL_QUERY_PAD)
      << "m 的所有桶，≥ SF_WALL_RANGE）\n";
    o << "         → 只遍历行人所在桶，绝大多数墙段被 O(1) 跳过。\n";
    o << "      ② 包围盒廉价剔除：|x−包围盒| > SF_WALL_RANGE 或 |y−包围盒| > SF_WALL_RANGE → 直接跳过\n";
    o << "         （省去「投影 + sqrt + exp」；站台 12m 宽，多数乘客距墙 > 1.5m）。\n";
    o << "      ③ DistToWall(w, x, y) → 最近点距离 d；力方向取墙段的**朝内法向** (w.NX,w.NY)（指向可通行域）。\n";
    o << "         为什么不用「行人 − 最近点」方向：轴对齐门洞口的墙角处，该方向会把行人往走廊深处推\n";
    o << "         （实测把下车乘客永久困在 0.6m 宽的门洞槽位里、以 1.80m/s 在两侧壁之间来回弹）。\n";
    o << "      ④ 力：f_iw = SF_A_WALL · exp((r_i − d)/SF_B_WALL) · n_iw，仅当 d < SF_WALL_RANGE 时累加。\n";
    o << "      ⑤ 兜底（非墙段）：位置积分后若 !IsWalkable → ProjectToWalkable 连续最近点投影（不是「逐格找空格」），\n";
    o << "         并消去朝域外的法向速度分量（保留切向 → 沿墙滑行，不粘墙、不抖动）。\n";
    o << "  · 门洞状态组合 → 墙段条数矩阵（在副本上重建得到，用于几何自检）：\n";
    o << "      左\\右        BLOCKED   ALIGHTING  BOARDING\n";
    {
        const char* names[3] = { "BLOCKED   ", "ALIGHTING ", "BOARDING  " };
        const int states[3] = { DOOR_CORRIDOR_BLOCKED, DOOR_CORRIDOR_ALIGHTING, DOOR_CORRIDOR_BOARDING };
        char buf[128];
        for (int a = 0; a < 3; ++a)
        {
            std::snprintf(buf, sizeof(buf), "      %s   %5d      %5d     %5d\n", names[a],
                          WallCountForStates(states[a], DOOR_CORRIDOR_BLOCKED),
                          WallCountForStates(states[a], DOOR_CORRIDOR_ALIGHTING),
                          WallCountForStates(states[a], DOOR_CORRIDOR_BOARDING));
            o << buf;
        }
    }
    {
        const int wBB = WallCountForStates(DOOR_CORRIDOR_BLOCKED, DOOR_CORRIDOR_BLOCKED);
        const int wOB = WallCountForStates(DOOR_CORRIDOR_BOARDING, DOOR_CORRIDOR_BLOCKED);
        const int wOO = WallCountForStates(DOOR_CORRIDOR_BOARDING, DOOR_CORRIDOR_BOARDING);
        const int eBB = 2 + 2 + 2 * (PLATFORM_DOOR_COUNT * 2 + 1);
        const int eOB = 2 + 2 + (PLATFORM_DOOR_COUNT * 2 + 1) + (PLATFORM_DOOR_COUNT * 3 + 1);
        const int eOO = 2 + 2 + 2 * (PLATFORM_DOOR_COUNT * 3 + 1);
        o << "      解析式：封堵侧每侧 = " << PLATFORM_DOOR_COUNT << "×(封堵段 + 门间实墙段) + 末段实墙 = "
          << (PLATFORM_DOOR_COUNT * 2 + 1) << " 条；开放侧每侧 = " << PLATFORM_DOOR_COUNT
          << "×(门间实墙段 + 2 条槽位侧壁段) + 末段实墙 = " << (PLATFORM_DOOR_COUNT * 3 + 1) << " 条。\n";
        o << "      自检：两侧封堵 = " << wBB << "（应为 " << eBB << "）"
          << (wBB == eBB ? " [OK]" : " [不一致]") << "；单侧全开 = " << wOB << "（应为 " << eOB << "）"
          << (wOB == eOB ? " [OK]" : " [不一致]") << "；两侧全开 = " << wOO << "（应为 " << eOO << "）"
          << (wOO == eOO ? " [OK]" : " [不一致]") << "\n";
        o << "      注：ALIGHTING 与 BOARDING 的槽位可通行性相同（都开放），故墙段条数相同，差异只在**是否施加相对障碍力**。\n\n";
    }

    // ---------- §6 到达判定 / 入池点 / 出站目标点 ----------
    o << "【六、到达判定与入池点·出站目标点（连续坐标，米）】\n";
    o << "  (1) 上车到达判定（**只有一条路：真正穿过门洞**，每 tick 判定一次，与子步积分无关）：\n";
    o << "      ① 该侧门洞处于 BOARDING 且走廊内已无下车乘客（先下后上：CorridorBusy[side]=0）；\n";
    o << "      ② 乘客已走进**本车门**的门洞槽位，并走到**列车侧一层**附近：\n";
    o << "         y ∈ SlotRect(side,k) 且 x ≤ PLATFORM_CORE_X0 − SF_BOARD_DONE_GAP = "
      << F2(PLATFORM_CORE_X0 - SF_BOARD_DONE_GAP)
      << "（左）/ x ≥ " << F2(PLATFORM_CORE_X1 + SF_BOARD_DONE_GAP) << "（右）。\n";
    o << "         → 完成站台移动（事件44：站台中 → 上车等待队列中），随后由事件19 从候车队列上车并移除。\n";
    o << "      为什么不保留旧的\"门前半圆内即判达\"：那会让乘客在**门外的站台上**就被判达、由事件层直接\"消失\"\n";
    o << "      上车，视觉上完全没经过门洞。现在乘客必须从站台走进门洞、走到列车侧才算到车门；\n";
    o << "      下车乘客则相反：从列车侧一层出现（AlightDropPoint），穿过整个门洞走向站台 —— 两侧都真实经过门洞。\n";
    o << "      门洞封堵时乘客只能走到门洞开口前被墙挡住（墙壁力 + 行人排斥形成门前排队），真正的上车发生在开放期间。\n";
    o << "      判定的侧别/门序取自乘客车门槽位 PlatformDoorIdx（无效时兜底：侧别按目标点 x 推定，门序按 DoorIndexFromY）。\n";
    o << "  (1b) 区域路径点（**按区域划分设立**，每 tick 一次）：乘客所在区域 ZoneAt(x,y) ≠ 目标区域时，\n";
    o << "       由区域图（Zones/Links，BFS 最短路）取下一跳区域登记的路径点作为临时目标。门洞这条边**两个方向各有一个点**：\n";
    o << "       出门洞 = 开口**外侧** PLATFORM_DOOR_WAYPOINT_OUT = " << F2(PLATFORM_DOOR_WAYPOINT_OUT)
      << "m；进门洞 = 开口**内侧** PLATFORM_DOOR_WAYPOINT_IN = " << F2(PLATFORM_DOOR_WAYPOINT_IN) << "m。\n";
    o << "       为什么进门洞的点必须在**洞内**：若把点放在开口外侧，行人走到该点就「到点停车」（目标点=自身位置 →\n";
    o << "       驱动力为 0），永远进不了门洞（实测候车人群全部停在开口外 0.8m 处、每个门洞每趟车只判达约 1 人，吞吐崩到 1/5）。\n";
    o << "       现状：只有涉及门洞（非凸狭窄区）才启用；核心区/两端厅之间直线直达。将来加入站台内障碍时，\n";
    o << "       细化区域并把 ZoneNextHop 的 BFS 换成 A*/Dijkstra 即可，驱动力计算无需改动。\n";
    o << "       区域表（" << map.Zones.size() << " 个）：\n";
    for (size_t z = 0; z < map.Zones.size(); ++z)
    {
        char buf[256];
        const Zone& zn = map.Zones[z];
        std::snprintf(buf, sizeof(buf),
                      "         [%2d] %-9s side=%d door=%d x[%5.2f,%5.2f] y[%5.2f,%5.2f] 邻居=%d\n",
                      (int)z,
                      (zn.Kind == ZONE_CONCOURSE) ? "端厅" : (zn.Kind == ZONE_DOOR_SLOT ? "门洞槽位" : "核心段"),
                      zn.Side, zn.DoorIndex, zn.Area.X0, zn.Area.X1, zn.Area.Y0, zn.Area.Y1, zn.LinkCount);
        o << buf;
    }
    o << "  (1c) 车门两侧排队（**乘客在车门两侧排成两队**）：车门还不能进（未开放 / 走廊内仍有下车客流）时，\n";
    o << "       候车乘客不再在门前堆成一片，而是按乘客ID 确定性分到门洞**两侧**的两条队列：\n";
    o << "       每条队列**垂直于墙面**：y 固定在门洞中心 ± (门宽/2 + SF_QUEUE_HEAD_GAP = " << F2(SF_QUEUE_HEAD_GAP)
      << "m)，队内沿 x 后退 SF_QUEUE_SPACING = " << F2(SF_QUEUE_SPACING) << "m；\n";
    o << "       首排距核心区边界 SF_QUEUE_LANE_X = " << F2(SF_QUEUE_LANE_X)
      << "m（身体边缘距墙约 " << F2(SF_QUEUE_LANE_X - SF_PED_RADIUS) << "m）；单列最多 " << SF_QUEUE_ROW_SPLIT
      << " 人，超出的在 y 方向（远离门中心）外移 SF_QUEUE_ROW_GAP = " << F2(SF_QUEUE_ROW_GAP)
      << "m 另起一列，最多 " << SF_QUEUE_MAX_ROWS << " 列。\n";
    o << "       队列目标启用到位减速：SF_QUEUE_ARRIVE_R = " << F2(SF_QUEUE_ARRIVE_R)
      << "m、SF_QUEUE_MIN_SPEED = " << F2(SF_QUEUE_MIN_SPEED)
      << "m/s、SF_QUEUE_SLOT_EPS = " << F2(SF_QUEUE_SLOT_EPS) << "m；\n";
    o << "       队内序号每 tick 由「（车门槽位, 队列侧）分组 + QueueSeq/PID 稳定排序」得到：队首离开后其余人整体前移一格；\n";
    o << "       门洞转为可进（BOARDING 且走廊清空）后，队列槽位立刻让位给「走进门洞到列车侧」的到达目标。\n";
    o << "  (2) 下车到达判定（一条路）：落入**任一端**进出站厅（ZoneExitTop / ZoneExitBottom 任一 Contains）\n";
    o << "      → 完成站台移动（事件44：前往离站中 → 离站队列中）。\n";
    o << "  (3) 上车门洞判定区 DoorZoneUp[k]/DoorZoneDown[k]（= 门洞槽位矩形本身）：\n";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
    {
        char buf[256];
        std::snprintf(buf, sizeof(buf),
                      "      门%d 左 x[%5.2f,%5.2f] y[%5.2f,%5.2f]   右 x[%5.2f,%5.2f] y[%5.2f,%5.2f]\n",
                      k, map.DoorZoneUp[k].XMin, map.DoorZoneUp[k].XMax, map.DoorZoneUp[k].YMin, map.DoorZoneUp[k].YMax,
                      map.DoorZoneDown[k].XMin, map.DoorZoneDown[k].XMax, map.DoorZoneDown[k].YMin, map.DoorZoneDown[k].YMax);
        o << buf;
    }
    {
        char buf[192];
        std::snprintf(buf, sizeof(buf),
                      "      出站厅判定区 上端 x[%5.2f,%5.2f] y[%5.2f,%5.2f]；下端 x[%5.2f,%5.2f] y[%5.2f,%5.2f]\n",
                      map.ZoneExitTop.XMin, map.ZoneExitTop.XMax, map.ZoneExitTop.YMin, map.ZoneExitTop.YMax,
                      map.ZoneExitBottom.XMin, map.ZoneExitBottom.XMax, map.ZoneExitBottom.YMin, map.ZoneExitBottom.YMax);
        o << buf;
    }
    o << "  (4) 入池点（乘客加入行人池的起点）：\n";
    DumpVec2Array(o, "进站·上端 EntranceTop   ", map.EntranceTop, 8);
    DumpVec2Array(o, "进站·下端 EntranceBottom", map.EntranceBottom, 8);
    o << "      选择规则：进站（TargetType=0 且非换乘）从**就近一端**入池——端别按 ID 推定门序所在半段决定\n";
    o << "      （DoorCenterY(推定门序) < 20m → 上端），具体点 = Entrance[ID%8]；\n";
    o << "      换乘（fromAlightZone=true）从**刚下车的那一侧**门洞起步（槽位未开则从核心区边缘 x="
      << F2(PLATFORM_CORE_X0) << " 或 " << F2(PLATFORM_CORE_X1) << " 起步），横穿站台去新方向车门；\n";
    o << "      下车（TargetType=1）从事件26 选定下车门的 AlightDropPoint(side,k) 起步（走廊最靠站台一层，见 §2）。\n";
    o << "  (5) 出站目标点（下车乘客的目标）：\n";
    DumpVec2Array(o, "出站·上端 ExitTargetTop   ", map.ExitTargetTop, 6);
    DumpVec2Array(o, "出站·下端 ExitTargetBottom", map.ExitTargetBottom, 6);
    o << "      选择规则：门洞中心在站台上半段（y < 20m）→ 走上端目标点，否则走下端；具体点 = ExitTarget[ID%6]\n";
    o << "      （两端各 6 个分散点，避免大量乘客挤向单一漏斗点）。\n";
    o << "  (6) 入池点兜底：入池前调用 map.ProjectToWalkable(sx,sy)，保证起点落在可通行域内（否则首个投影会瞬移）。\n\n";

    // ---------- §7 门选择规则 ----------
    o << "【七、上车门 / 下车门选择规则】\n";
    o << "  (1) 上车门选择（AddPassengerToPedestrians，TargetType=0）——**综合考虑距离与等待人数**，不限定车厢：\n";
    o << "      候选门 = 本方向（按 DestinationStationID > CurrentStationID 定侧别）全部 " << PLATFORM_DOOR_COUNT
      << " 个车门；\n";
    o << "      代价(k) = 入池点 → 该门目标点 DoorTarget(side,k) 的欧氏距离（米）\n";
    o << "                + SF_DOOR_QUEUE_PENALTY × 该门当前等待人数（pool.DoorLoad[side][k]）\n";
    o << "        其中 SF_DOOR_QUEUE_PENALTY = " << F2(SF_DOOR_QUEUE_PENALTY)
      << " m/人（每多 1 人等愿多走 3m 换门 → 各门负载更均衡），代价最小者中选（等代价取门序小者）。\n";
    o << "      结果写入 Passenger::PlatformDoorIdx = 侧别 × " << PLATFORM_DOOR_COUNT
      << " + 门序（上车计账用），并立刻 pool.DoorLoad[side][k]++（本刻后续入池者立即看到）。\n";
    o << "      等待人数 = 每 tick 在「清理 + 统计」循环中统计的上车乘客数（已判达排队中 + 仍在走向该门的）。\n";
    o << "      调参含义：惩罚权重越大越偏向「少排队」（全门摊平、步行更远），越小越偏向「就近」（端部门热、吞吐更好）。\n";
    o << "  (2) 下车门选择（事件26，允许与上车门/车厢不同）：\n";
    o << "      以乘客上车记录的槽位为基准，代价 = |门序差| × PLATFORM_ALIGHT_SHIFT_PENALTY\n";
    o << "                                        + 该门下车负载（pool.AlightLoad[side][k]）× PLATFORM_ALIGHT_QUEUE_PENALTY\n";
    o << "        PLATFORM_ALIGHT_SHIFT_PENALTY = " << F2(PLATFORM_ALIGHT_SHIFT_PENALTY)
      << " m/门序（相邻门洞中心相距 5m；沿用旧 8 格 = 1.6m 口径）；\n";
    o << "        PLATFORM_ALIGHT_QUEUE_PENALTY = " << F2(PLATFORM_ALIGHT_QUEUE_PENALTY)
      << " m/人（每名同门下车乘客折算的步行代价）。\n";
    o << "      侧别按列车运行方向决定；结果写回同一槽位，供下车计账与「走出走廊即释放车门容量」判定。\n";
    o << "      兜底：槽位无效或侧别不符时，退化为本侧「离出站厅最近」的车门（比较到 y="
      << F2(PLATFORM_CONCOURSE_DEPTH) << " 与 y=" << F2(PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH)
      << " 的距离）。\n";
    o << "  (3) 车门容量释放（下车）：不随固定 1s 释放，而是在乘客**走出门洞槽位**后立即释放\n";
    o << "      （走出判定：左侧 x ≥ PLATFORM_UP_DOOR_X1 = " << F2(PLATFORM_UP_DOOR_X1)
      << "，右侧 x ≤ PLATFORM_DOWN_DOOR_X0 = " << F2(PLATFORM_DOWN_DOOR_X0) << "），同 tick 精确。\n\n";

    // ---------- §8 运动模型口径 ----------
    o << "【八、运动模型口径（社会力模型，Helbing & Molnár 1995）】\n";
    o << "  质量归一化（加速度 m/s²）；下标 i = 行人，j = 邻居，w = 墙/边界。\n";
    o << "    dv_i/dt = (v0_i·e_i − v_i)/τ                            驱动力：以 τ 的松弛时间趋向期望速度 v0·e\n";
    o << "            + Σ_j f_ij                                      行人相互作用（心理排斥 + 身体接触）\n";
    o << "            + Σ_w f_iw                                      墙壁/障碍力\n";
    o << "    f_ij = [ A·exp((r_i+r_j−d_ij)/B) + k·g(r_i+r_j−d_ij) ]·n_ij\n";
    o << "           + κ·g(r_i+r_j−d_ij)·(Δv_ji·t_ij)·t_ij            法向身体压缩 + 切向摩擦\n";
    o << "    f_iw = A_w·exp((r_i−d_iw)/B_w)·n_iw                     墙壁：指数排斥（n_iw = 墙段朝内法向，力限幅 A_w^max）\n";
    o << "    g(x) = max(0,x)（仅接触/重叠时生效）；n_ij = (p_i−p_j)/d_ij，t_ij ⊥ n_ij（切向单位向量）。\n";
    o << "  相对障碍力（门洞三态=ALIGHTING 时，仅对 TargetType=0 且 !Arrived 的上车乘客，取最近槽位矩形）：\n";
    o << "    f_R = SF_R_A·exp((r_i−d_R)/SF_R_B)，横向 × SF_R_HORIZ_GAIN、竖向 × SF_R_VERT_GAIN，\n";
    o << "          正对门洞（方向退化）时叠加确定性竖向破对称分量 SF_R_RANDOM（按乘客ID 定性取 ±1）；\n";
    o << "          d_R ≥ SF_R_RANGE 时忽略。竖向 > 横向 → 把人沿站台方向推开，而不是原地顶住门洞。\n";
    o << "  (1) 驱动力与期望速率：v0 = 池内个体期望速率 V0[i] × 局部密度衰减 scale；\n";
    o << "      V0 = SF_V0_BASE × (1 − SF_V0_JITTER/2 + SF_V0_JITTER × hash01(ID))（确定性异质化，避免齐步走）；\n";
    o << "      个体半径 r = SF_PED_RADIUS × (1 − SF_PED_RADIUS_JITTER/2 + SF_PED_RADIUS_JITTER × hash01(ID*7919+13))。\n";
    o << "  (2) 局部密度减速（经验项）：统计半径 SF_CONGEST_RADIUS = " << F2(SF_CONGEST_RADIUS)
      << "m 内的邻居数 n_near，\n";
    o << "      scale = 1/(1 + SF_CONGEST_SLOW × n_near)，下限 SF_CONGEST_MIN_SCALE = "
      << F2(SF_CONGEST_MIN_SCALE) << "。\n";
    o << "      为什么需要：1 tick = 1s 的粗时间步下，仅靠指数排斥不足以在密集人群中压住「抢行」。\n";
    o << "  (3) 子步积分（显式欧拉 + Jacobi 式更新）：每 tick = 1s 拆成 SF_SUBSTEPS = " << SF_SUBSTEPS
      << " 个子步（Δt = SF_DT = " << F3(SF_DT) << "s）；\n";
    o << "      子步内先按当前快照算出全体加速度（AX/AY），再统一积分速度与位置 → 与实体遍历顺序无关、结果可复现；\n";
    o << "      每个子步重建邻居空间哈希（桶边长 PED_NEIGHBOR_RANGE = " << F2(PED_NEIGHBOR_RANGE)
      << "m，" << PED_HASH_COLS << " 列 × " << PED_HASH_ROWS << " 行，查 3×3 邻域）以获得准确邻居集合。\n";
    o << "      子步数同时受**观感跟手程度**约束：Δt 越小，一个 tick 内驱动力收敛次数越多、越不「甩尾」（惯性更弱）；\n";
    o << "      又受身体接触刚度约束：显式欧拉稳定条件 Δt < 2/ω（ω=√k）；Δt = " << F3(SF_DT)
      << "s ⇒ k < " << F1(4.0f / (SF_DT * SF_DT)) << "，取 " << F2(SF_BODY_K) << "（余量充足）。\n";
    o << "  (4) 限幅与兜底：速度限幅 |v| ≤ SF_MAX_SPEED = " << F2(SF_MAX_SPEED)
      << " m/s；加速度限幅 |a| ≤ SF_MAX_ACCEL = " << F2(SF_MAX_ACCEL) << " m/s²；\n";
    o << "      位置积分后 !IsWalkable → ProjectToWalkable + 法向速度消去（见 §5 第⑤条）。\n";
    o << "      另有**贴墙速度阻尼**：距墙 ≤ SF_WALL_DAMP_RANGE = " << F2(SF_WALL_DAMP_RANGE)
      << "m 时，朝墙速度分量在速度层直接消去（切向保留 → 沿墙滑行）。\n";
    o << "      为什么需要：Δt=" << F3(SF_DT) << "s 的粗时间步下，指数墙壁力足以在 0.6m 宽的门洞槽位里把行人\n";
    o << "      「弹」成 " << F2(SF_MAX_SPEED) << "m/s 的来回振荡（实测下车乘客被永久困在门洞内）；真实行人不会弹墙。\n";
    o << "  (5) 候车/排队乘客「低速挪动」（**不冻结**）：已判达（Arrived）或处于上车/离站等待队列的乘客：\n";
    o << "      ① 期望速率 × SF_QUEUED_MOVE_SCALE = " << F2(SF_QUEUED_MOVE_SCALE) << "（原地小幅挪动）；\n";
    o << "      ② 相互作用/接触力 × SF_QUEUED_SOFT = " << F2(SF_QUEUED_SOFT)
      << "（按两人系数之积）→ 队伍紧实、可被侧身挤过；\n";
    o << "      ③ 驱动力/阻尼**保持全额**（关键）：候车乘客被推开后按 τ=" << F2(SF_TAU)
      << "s 迅速刹住（1.5m/s → 静止约 0.7s / 0.5m）；\n";
    o << "         若像旧实现那样把「整条加速度」都乘 0.15，则从 1.5m/s 到静止要 4.7s、滑行 3.5m（观感「像在冰上滑」）。\n";
    o << "  (6) 先下后上（下车乘客优先通行）：门洞处于 ALIGHTING、或走廊内仍有下车乘客（池层 CorridorBusy）时，\n";
    o << "      ① 上车到达判定不成立（必须门洞处于 BOARDING 且走廊内无下车乘客）；\n";
    o << "      ② 相对障碍力对**所有**上车乘客（含已判达候车者）生效 → 候车人群退到离门口约 1m 处站定，\n";
    o << "         走廊口始终留出通道（否则候车者会以 0.22m/s 的「候车低速」持续挤进门洞）；\n";
    o << "      ③ 下车乘客在门洞槽位内时，区域路径点让其改瞄「门洞开口外侧 PLATFORM_DOOR_WAYPOINT_OUT = "
      << F2(PLATFORM_DOOR_WAYPOINT_OUT) << "m」的点，先横向出门再奔出站厅\n";
    o << "         （若直接用 20m 外的出站厅做目标，在门洞凹槽里方向几乎平行于墙面，出不了门）。\n";
    o << "  (7) \"不撞回\"与\"排队静止\"（速度层，子步积分内）：\n";
    o << "      ① 不撞回：把逆着期望方向的速度分量限幅在 SF_REBOUND_MAX = " << F2(SF_REBOUND_MAX)
      << " m/s 以内（横向分量不动）——\n";
    o << "         被墙或别人挡住时**停住**，而不是被指数排斥/接触弹簧弹回去；\n";
    o << "      ② 排队静止：速度低于 SF_STOP_SPEED = " << F2(SF_STOP_SPEED)
      << " m/s 时直接清零，避免候车人群持续微动/抖动。\n";
    o << "  (8) 全部 SF_* 参数值（直接读取常量打印；单位：m / m·s⁻¹ / m·s⁻²）：\n";
    o << "    参数名                     值        单位       说明\n";
    for (int i = 0; i < kSFParamRowCount; ++i)
    {
        const FloatParamRow& r = kSFParamRows[i];
        char buf[320];
        std::snprintf(buf, sizeof(buf), "    %-24s %8.3f  %-9s %s\n", r.Name, r.Value, r.Unit, r.Note);
        o << buf;
    }
    o << "    SF_SUBSTEPS              " << SF_SUBSTEPS << "        个/tick  每 tick 子步数（整型常量，Δt = 1/SF_SUBSTEPS）\n";
    o << "  (7) 与模型耦合的地图/池层常量：\n";
    for (int i = 0; i < kMapParamRowCount; ++i)
    {
        const FloatParamRow& r = kMapParamRows[i];
        char buf[320];
        std::snprintf(buf, sizeof(buf), "    %-28s %8.3f  %-9s %s\n", r.Name, r.Value, r.Unit, r.Note);
        o << buf;
    }
    o << "    派生常量：PLATFORM_WALL_BUCKETS = " << PLATFORM_WALL_BUCKETS
      << " 桶；PED_HASH_COLS = " << PED_HASH_COLS << "，PED_HASH_ROWS = " << PED_HASH_ROWS
      << "；SF_INTERACT_RAD_SQ = " << F2(SF_INTERACT_RAD_SQ) << " m²。\n\n";

    // ---------- §9 与旧实现对照表 ----------
    o << "【九、与旧实现（Boids + 0.2m 元胞网格）的对照表】\n";
    o << "  A. 【已删除】——旧机制及其被删除的原因（社会力模型不含这些项，或与连续坐标不匹配）：\n";
    o << "    A1 对齐（Alignment）：旧 Boids 三原则之一（让行人速度趋向邻居平均速度）。\n";
    o << "       → 删除：社会力模型只累加**力**，行人不「对齐邻居速度」。\n";
    o << "    A2 聚合（Cohesion）：旧 Boids 三原则之一（被吸引到邻居质心）。\n";
    o << "       → 删除：同上，社会力模型以目标点驱动力代替群体凝聚。\n";
    o << "    A3 期望速度加权合成（行为加权求和 → 合成期望速度）：旧 Boids 每个行为先算出期望速度/转向，\n";
    o << "       再按 BOID_W_* 权重加权成一个「合成期望速度」。\n";
    o << "       → 删除：改为**力累加**（驱动力 + 排斥 + 接触 + 墙壁 + 相对障碍）后统一积分，物理量纲一致。\n";
    o << "    A4 分离（Separation）力的旧形式：按元胞距离加权、BOID_W_SEP 权重、含上一刻速度快照 PVX/PVY。\n";
    o << "       → 改造为**行人相互作用** f_ij（指数心理排斥 A·exp((r_i+r_j−d)/B) + 身体接触 k·g 与切向摩擦 κ·g）。\n";
    o << "    A5 切向绕行：旧实现显式给一个垂直于目标方向的速度分量绕过障碍。\n";
    o << "       → 删除：绕行由力的方向**自然产生**（排斥 + 墙壁力 + 驱动力合成）。\n";
    o << "    A6 轴分离式元胞碰撞 + 沿墙滑行：旧实现把目标格判为 CELL_OBSTACLE 后按 x/y 轴分别回退。\n";
    o << "       → 删除：改为连续「墙壁力（指数排斥）+ ProjectToWalkable 连续投影 + 消去朝域外的法向速度」。\n";
    o << "    A7 同格疏散 / 位置修正累加（CorrX/CorrY、CellStamp/StampGen 同格占用时间戳、swap 兜底）：\n";
    o << "       旧实现在元胞层强制把同格多人分散、并回写位置修正。\n";
    o << "       → 删除：连续坐标下不存在「格」；重叠由身体接触力（k·g 法向压缩 + κ·g 切向摩擦）自然解决。\n";
    o << "    A8 门前候车位（Staged/FindCrowdSlot）与半圆领位：旧实现为每门预分配固定候车位、乘客被「领位」到空位。\n";
    o << "       → 删除：门洞封堵时乘客在墙前自然挤成半圆（墙壁力 + 行人排斥），到达判定改为连续的两条路。\n";
    o << "    A9 候车分帧执行（3 刻一帧的完整力学）：旧实现为省算力对候车乘客分帧计算。\n";
    o << "       → 删除：每人每子步全额更新（Jacobi 式，与遍历顺序无关），候选/池规模下无需分帧。\n";
    o << "  B. 【保留并改造】：\n";
    o << "    B1 目标导向 → **驱动力**：(v0·e − v)/τ，起步/停步自然（旧「目标行为 + 受限转向」）。\n";
    o << "    B2 分离 → **行人排斥 + 身体接触**：参数 A/B 取代旧 BOID_W_SEP 等；接触项 k/κ 为新增物理量。\n";
    o << "    B3 相对障碍 R 力场：**保留**（仅对未判达的上车乘客，下客门洞软排斥；竖向 > 横向），参数改为 SF_R_*。\n";
    o << "    B4 拥堵减速：**保留并改造**：旧按元胞近邻数衰减期望速度；新按 SF_CONGEST_RADIUS 内的连续近邻数\n";
    o << "       n_near，scale = 1/(1+SF_CONGEST_SLOW×n_near)，下限 SF_CONGEST_MIN_SCALE。\n";
    o << "    B5 候车低速挪动：**保留**（SF_QUEUED_MOVE_SCALE 只压期望速率 + SF_QUEUED_SOFT 软化相互作用；\n";
    o << "       驱动力/阻尼全额 → 不冻结、参与碰撞、可被推挤，且被推开后迅速刹住不滑行）。\n";
    o << "    B6 墙壁力：**改造**（方向取墙段朝内法向 + 力限幅 SF_A_WALL_MAX + 贴墙速度阻尼 SF_WALL_DAMP_RANGE）。\n";
    o << "    B7 下车优先通行：**新增**（CorridorBusy 先下后上 + 门洞内临时路径点 SF_EXIT_WAYPOINT_OUT）。\n";
    o << "    B6 空间加速结构：旧元胞网格扫描 → 新**邻居空间哈希**（PedestrianHash，桶边长 PED_NEIGHBOR_RANGE，3×3 邻域）\n";
    o << "       + 墙段 **y 分桶**（PLATFORM_WALL_BUCKET / PLATFORM_WALL_QUERY_PAD）+ 包围盒剔除。\n";
    o << "    B7 数据结构：BoidsPool → **PedestrianPool**（SoA：X/Y/VX/VY/AX/AY/TX/TY/V0/Radius/P/TargetType/\n";
    o << "       Arrived/PID/Queued，另含 Hash、DoorLoad/AlightLoad 各门负载）；\n";
    o << "       删除 Boids 专属组件 PVX/PVY（上一刻速度快照）、CorrX/CorrY（位置修正）、CellStamp/StampGen（同格戳）、Staged（候车位）。\n";
    o << "    B8 车门容量释放：旧「固定 1s 释放」 → 新「乘客**走出门洞槽位**即释放」（同 tick 精确）。\n";
    o << "    B9 坐标口径：旧 1 格 = 0.2m（BOID_MAX_SPEED 7.5 格/tick）→ 新连续米（SF_V0_BASE = "
      << F2(SF_V0_BASE) << " m/s，同量纲换算）。\n\n";

    // ---------- §10 字符图 + 符号总表 ----------
    o << "【十、站台显示栅格字符图（" << PLATFORM_CELL_COLS << " × " << PLATFORM_CELL_ROWS
      << "，0.2m/格；**仅显示层栅格化，不参与仿真**）】\n";
    o << "  栅格化来源：map.DebugCellSymbol(列, 行)（内部把格心换算回米再查可通行域/门洞/站厅）；\n";
    o << "  叠加符号 '@' = 上车目标点（两侧门洞中心，米 → 格：列 = (int)(x/0.2)，行 = (int)(y/0.2)）。\n";
    o << "  行号 = 显示行（0.." << (PLATFORM_CELL_ROWS - 1) << "，对应 y ∈ [0," << F2(PLATFORM_LENGTH)
      << "]m，自**上端**向下端递增）；列号 = 显示列（0.." << (PLATFORM_CELL_COLS - 1)
      << "，对应 x ∈ [0," << F2(PLATFORM_WIDTH) << "]m）。\n\n";

    DumpGrid(o, map,
             "==================== 图 A：初始/静态几何（两侧门洞 = BLOCKED 封堵） ====================\n",
             "  图 A 图例: '#'=墙/不可通行  'E'=两端进出站厅(可通行)  ' '=核心区可通行  '@'=上车目标点(门洞中心；\n"
             "            封堵态该格本应是 '#'，此处用 '@' 覆盖以保持目标点可见)  'v'/'R' 不出现（槽位全部封堵）。\n"
             "  说明: 门洞封堵 → 核心区侧墙（列 5 的左缘 x=1.0 / 列 55 的右缘 x=11.0）在该门洞 y 区间被补上封堵墙段，\n"
             "        故两侧走廊列（0..4 与 55..59）除 '@' 外全部为 '#'（= 不可通行），乘客只能在核心区一侧候车。\n\n");

    DumpGrid(o, mapOpen,
             "==================== 图 B：门洞开放演示（左 = ALIGHTING 下客让位，右 = BOARDING 正常上车） ====================\n",
             "  图 B 图例: 'R'=正在下客的门洞槽位（相对障碍：仅排斥未判达的上车乘客，竖向×1.6 / 横向×0.5）——左侧；\n"
             "            'v'=已开放的门洞槽位（普通空间，可通行）——右侧；'@'=上车目标点（覆盖槽位符号）；\n"
             "            '#'=墙/不可通行  'E'=两端进出站厅  ' '=核心区可通行。\n"
             "  说明: 左侧门洞槽位（列 0..4）与右侧门洞槽位（列 55..59）在每个门洞的 3 行（y 向 0.6m）内均可通行；\n"
             "        两侧门洞开放后墙段由 38 条变为 54 条（见 §5 矩阵），门间实墙仍为 '#'。\n\n");

    o << "==================== 符号总表（详细） ====================\n";
    o << "【图 A / 图 B 共同符号】\n";
    o << "  '#'  墙 / 不可通行 —— map.DebugCellSymbol 的默认返回（既不在核心区、也不在**已开放**的门洞槽位内）。\n";
    o << "       几何对应 = §5 的墙段集合所围出的域外区域，含：两侧走廊中门洞之外的全部平面、\n";
    o << "       封堵状态下的整段门洞槽位。运动学对应 = 墙壁力 f_iw（指数排斥）+ ProjectToWalkable 投影兜底。\n";
    o << "  ' '  可通行（核心区非站厅部分）—— Core.Contains(x,y) 且不在两端站厅带内。\n";
    o << "       乘客在此自由行走：驱动力指向目标点，行人排斥决定绕行，无格、无离散碰撞。\n";
    o << "  'E'  两端进出站厅 —— Core 内 y < PLATFORM_CONCOURSE_DEPTH(" << F2(PLATFORM_CONCOURSE_DEPTH)
      << "m) 或 y > " << F2(PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH) << "m 的带。\n";
    o << "       语义：进站乘客的**入池点**所在区（上端 EntranceTop / 下端 EntranceBottom），\n";
    o << "             下车乘客的**出站判定区**（ZoneExitTop / ZoneExitBottom，进入任一端即判达）。\n";
    o << "  'v'  已开放的门洞槽位（普通空间）—— 该门洞处于 BOARDING（列车处理上车），SlotIsOpen=true、\n";
    o << "       RZoneActive=false。乘客走进该槽位即被判定「已到达」（上车路线①）。\n";
    o << "  'R'  正在下客的门洞槽位（相对障碍）—— 该门洞处于 ALIGHTING，SlotIsOpen=true 且 RZoneActive=true。\n";
    o << "       画面上与 'v' 同为可通行，区别在运动学：对**未判达的上车乘客**额外施加相对障碍力\n";
    o << "       （SF_R_A·exp((r_i−d_R)/SF_R_B)，竖向×" << F2(SF_R_VERT_GAIN) << " / 横向×" << F2(SF_R_HORIZ_GAIN)
      << "），把它们沿站台方向推开给下车乘客让路；\n";
    o << "       下车乘客与已判达候车乘客不受该力影响。门洞关闭（BLOCKED）时该符号消失。\n";
    o << "  '@'  叠加符号（本报告附加）—— 上车目标点 = 两侧门洞中心 BoardTargetUp[k]/BoardTargetDown[k]，\n";
    o << "       共 " << (2 * PLATFORM_DOOR_COUNT) << " 个，显示格坐标（列, 行）= (2, " << (3)
      << "+25k) / (57, " << (3) << "+25k)（k = 0.." << (PLATFORM_DOOR_COUNT - 1) << "）。\n";
    o << "       该点是 AddPassengerToPedestrians 写入池内的初值目标 TX/TY；乘客到达门前候车半圆后目标不再推进。\n";
    o << "  · 图 A（两侧封堵）与图 B（左下客/右上车）**唯一差异**：门洞槽位是否可通行（'v'/'R' vs '#'），\n";
    o << "    以及墙段集合（38 vs 54 条）；核心区与两端站厅完全一致。\n";
    o << "【明确不再存在的旧符号/标识符】\n";
    o << "  'U' / 'D'（门洞走廊判定区字符）、'u' / 'd'（门前候车半圆临时标记）、'c' / CELL_CONCOURSE、\n";
    o << "  CELL_VESTIBULE / CELL_OBSTACLE / CELL_ENTRANCE、'X'（出站厅判定区字符）等**均已随元胞网格删除**；\n";
    o << "  判定区现由连续 ArrivalZone / 半圆半径表达（§6），无独立字符表示。\n";
    o << "【运行时「站台绘制」日志符号（Simulation::DrawStationDebug，DebugLog 类别 = 站台绘制）】\n";
    o << "  地图层: ' ' 可通行  'E' 进出站厅  'v' 门洞走廊（已开放）  'R' 正在下客的门洞（相对障碍）  '#' 墙/不可通行\n";
    o << "  乘客层: '>' 前往候车中  '<' 前往离站中  'q' 上车等待队列中  'l' 离站队列中\n";
    o << "          'B' 上车中  'L' 离站中  'A' 下车中  'T' 列车中  'P' 其他\n";
    o << "  人数层: '2'..'9' 同格 2~9 人；'+' 10 人及以上（仅显示层统计，与仿真判定无关）。\n\n";

    o << "==================== 报告结束（本报告由静态几何导出，未跑仿真） ====================\n";

    if (wroteFile)
    {
        fout.flush();
        fout.close();
        std::fprintf(stderr, "[ok] 站台结构报告已写出: %s（墙段 %d 条；栅格 %d×%d ×2 幅）\n",
                     outPath, (int)map.Walls.size(), PLATFORM_CELL_COLS, PLATFORM_CELL_ROWS);
    }
    else
    {
        std::fprintf(stderr, "[ok] 站台结构报告已输出到标准输出（未能打开 %s）\n", outPath);
    }
    return 0;
}
