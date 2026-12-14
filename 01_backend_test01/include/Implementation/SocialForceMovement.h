#ifndef SOCIALFORCEMOVEMENT_H
#define SOCIALFORCEMOVEMENT_H

// 【包含顺序约定】本头文件依赖 Simulation 类的完整定义（AddPassengerToPedestrians 访问 sim.StationMaps /
// sim.StationPedestrianPools，UpdateSocialForceMovement 被 Simulation::Tick 调用），**必须由 Simulation.h
// 在文件末尾包含**（见 Simulation.h 的 include 区），不可单独先于 Simulation.h 包含；独立的验证/导出工具
// 请直接 `#include "../include/Simulation.h"`（参见 src/main_boids_verify.cpp、src/platform_layout_dump.cpp）。

#include "../Common/Common.h"
#include "../Common/Passenger.h"
#include "../Simulation.h"
#include "PedestrianPool.h"
#include "../Common/PlatformMap.h"   // PLATFORM_* 常量（米）/ PlatformMap / Rect / WallSegment / EnsureStationMap
#include "StateTransitionEvents.h"   // StateTransitionBegin（FinishPlatformMovement 使用；Simulation.h 末尾 include 时类已完整）

#include <algorithm>
#include <cmath>
#include <map>
#include <vector>
#include <utility>

// ==================== 站台乘客移动：社会力模型（Social Force Model）+ 连续坐标地图 ====================
// 取代原"鸟群算法（Boids）"：不再使用分离/对齐/聚合三原则与元胞网格碰撞，改为
//   Helbing & Molnár (1995) 社会力模型，几何一律**连续坐标（米）**（见 Common/PlatformMap.h）。
//
// 【模型方程】（质量归一化，加速度 m/s²；下标 i=行人，j=邻居，w=墙/边界）
//     dv_i/dt = (v0_i·e_i − v_i)/τ                    驱动力：以 τ 的松弛时间趋向期望速度
//             + Σ_j f_ij                              行人相互作用
//             + Σ_w f_iw                              墙壁/障碍力
//   f_ij = [ A·exp((r_i+r_j−d_ij)/B) + k·g(r_i+r_j−d_ij) ]·n_ij
//          + κ·g(r_i+r_j−d_ij)·(Δv_ji·t_ij)·t_ij     身体接触：法向压缩 + 切向摩擦
//   f_iw = A_w·exp((r_i−d_iw)/B_w)·n_iw               墙壁：指数排斥（n_iw 由最近墙段指向行人）
//   其中 g(x)=max(0,x)（仅接触/重叠时生效），n_ij=(p_i−p_j)/d_ij，t_ij ⊥ n_ij。
//   本实现另加**局部密度减速**（期望速率 × 1/(1+c·n_near)，有下限）：1 tick=1s 的粗时间步下，
//   仅靠指数排斥不足以在密集人群中压住"抢行"，此项是经验标定（见 SF_CONGEST_*）。
//
// 【数值积分】显式欧拉 + 子步：每 tick = 1s，拆成 SF_SUBSTEPS 个子步（默认 3 → Δt = 1/3 s；
//   子步数受身体接触刚度与"观感跟手程度"双重约束，见 SF_SUBSTEPS/SF_BODY_K 处说明）。
//   子步内为 **Jacobi 式**更新：先按当前快照算出全体加速度（AX/AY），再统一积分位置与速度
//   —— 与实体遍历顺序无关、结果可复现。速度限幅 SF_MAX_SPEED、加速度限幅 SF_MAX_ACCEL。
//   每个子步重建邻居哈希（桶边长 = PED_NEIGHBOR_RANGE）以获得准确邻居集合。
//
// 【与旧 Boids 实现的对应关系】
//   目标导向力      ↔ 旧"目标行为 + 受限转向"（现在由驱动力 (v0·e−v)/τ 完成，起步/停步自然）
//   分离（分离力）  ↔ 行人相互作用力 f_ij（指数心理排斥 + 接触力，参数 A/B 取代旧 BOID_W_SEP 等）
//   对齐 / 聚合     ↔ **删除**（社会力模型不含这两项；行人不"对齐邻居速度"）
//   拥堵减速        ↔ 保留（局部密度 → 期望速率衰减）
//   切向绕行        ↔ **删除**（由力的方向自然产生绕行）
//   轴分离式障碍碰撞/同格疏散 ↔ **删除**，改为连续"墙壁力 + 位置投影"（ProjectToWalkable）
//   门前候车位/半圆领位（Staged/FindCrowdSlot） ↔ **删除**：门洞封堵时乘客自然在墙前挤成半圆
//                          （墙壁力 + 行人排斥共同作用），状态转移判据为**位置判定**：
//                          (A) 已站进站台门旁垂直队列列内；(B) 已进入以门洞开口面为圆心、半径 3m 的圆。
//                          注意：状态转移 ≠ 入队——入队（写入 StationWaitingQueues、可上车）仍要求走进门洞到走廊车辆侧。
//   相对障碍 R 力场 ↔ 保留（仅对上车乘客，排斥"正在下客的门洞"；竖向 > 横向，见 SF_R_*）
//
// 【尺度】1 格 = 0.2m（历史口径）：旧 BOID_MAX_SPEED=7.5 格/tick ↔ 1.5m/s；
//   旧分离半径 2.5 格 ↔ 0.5m；本文件所有常量均为米 / m·s⁻¹ / m·s⁻²。

// ==================== 社会力模型参数 ====================
// ---- 驱动力 ----
// 【为什么 τ 取 0.5 而不是经典 SFM 的 0.5~1.0 上限】1 tick = 1s 的粗时间步下，
//   τ 越小越"跟手"（速度几乎立刻指向期望方向、被推开后立刻刹住）；τ 越大越"滑"（惯性感强）。
//   显式欧拉要求 Δt/τ ≤ 1 才不振荡，故取 τ=0.5、Δt=1/3（见 SF_SUBSTEPS）。
const float SF_TAU            = 0.50f;   // 松弛时间 τ（s）：速度向期望速度收敛的时间常数
const float SF_V0_BASE        = 1.50f;   // 基准期望速率（m/s，= 旧 BOID_MAX_SPEED 7.5 格/tick = 1.5m/s）
const float SF_V0_JITTER      = 0.30f;   // 期望速率个体差异幅度（×[0.85, 1.15]，按乘客ID 确定性取值）

// ---- 个体尺寸 ----
const float SF_PED_RADIUS     = 0.22f;   // 个体半径（m，肩宽 0.45m → 两人接触距离 r_i+r_j = 0.44m）
const float SF_PED_RADIUS_JITTER = 0.04f;// 个体半径差异（×[0.98, 1.02]）

// ---- 行人相互作用（心理排斥 + 身体接触）----
const float SF_A_PED          = 2.60f;   // 排斥强度 A（m/s²）
const float SF_B_PED          = 0.32f;   // 排斥衰减尺度 B（m）：d−r 每增加 B，力衰减到 1/e
// 身体接触刚度：显式欧拉稳定条件 Δt < 2/ω，ω=√k。Δt=1/3s ⇒ k < 36；取 12（ω=3.46，2/ω=0.58s，余量充足）
const float SF_BODY_K         = 12.0f;   // 身体法向压缩刚度 k（1/s²）：a = k·重叠量
const float SF_BODY_KAPPA     = 8.0f;    // 身体切向摩擦 κ（1/(m·s)）：a = κ·重叠量·相对切向速度

// ---- 墙壁力 ----
// 方向一律取墙段的**朝内法向**（WallSegment::NX/NY，指向可通行域一侧），而不是"最近点→行人"方向：
// 轴对齐门洞口的墙角处，最近点方向会把行人往**走廊深处**推（实测把下车乘客永久困在 0.6m 宽的
// 门洞槽位里、以 1.8m/s 在两侧壁之间来回弹），法向则始终把人推向可通行域一侧（把人"挤出门洞"）。
const float SF_A_WALL         = 5.00f;   // 墙壁排斥强度（m/s²）
const float SF_B_WALL         = 0.22f;   // 墙壁衰减尺度（m）
const float SF_WALL_RANGE     = 1.50f;   // 墙壁力作用上限（m）；必须 ≤ PLATFORM_WALL_QUERY_PAD
const float SF_A_WALL_MAX     = 6.00f;   // 墙壁力限幅（m/s²）：指数项在贴身时会趋于无穷，需截断
// 贴墙速度阻尼距离（m）：进入该距离后，**朝墙**的速度分量在速度层被直接消去（切向保留 → 沿墙滑行）。
// 为什么需要：Δt=0.333s 的粗时间步下，指数墙壁力足以在 0.6m 宽的门洞槽位里把行人"弹"成
// 1.8m/s 的来回振荡（真实行人不会弹墙，只会停住/贴墙滑行）。取略大于个体半径（0.22m）。
const float SF_WALL_DAMP_RANGE = 0.30f;

// 上车完成判定的**x 判据**（m）：乘客进入门洞、且距**站台边缘（核心区边界）**不超过本间隔，即算"完成上车"。
//   左：x ≤ PLATFORM_CORE_X0 − 本值（1.40−0.10=1.30）；右镜像 x ≥ PLATFORM_CORE_X1 + 本值（10.60+0.10=10.70）。
//   取代旧的"列车侧一层 + 0.25 余量"判达线（0.55/11.45）：那条线随门洞加深/目标点后移已无意义，一并删除。
//   （历史：0.25 容差 + 0.25 余量曾用于 0.55/0.80，本轮到"距站台 0.10m"后全部作废。）
const float SF_BOARD_DONE_GAP = 0.10f;   // 完成判定区距站台边缘（核心区边界）的间隔
// 上车判定"门洞槽位带"的侧向容差（m）：判据 = y ∈ [SlotRect.Y0 − 本容差, SlotRect.Y1 + 本容差]。
//   门洞面只有 ~0.9m 宽，人多时乘客会被挤到门框边缘（y 超出门宽）而判不了达——放宽 0.25m 后
//   "已经站在门口、只差半个身位"的人也算到达，与 x 方向容差配合抬高同门吞吐。
const float SF_BOARD_BAND_TOL = 0.25f;

// ---- 局部密度减速（经验项）----
const float SF_CONGEST_RADIUS = 1.00f;   // 密度统计半径（m）
const float SF_CONGEST_SLOW   = 0.10f;   // 每个近邻的期望速率衰减系数
const float SF_CONGEST_MIN_SCALE = 0.35f;// 期望速率下限比例

// ---- 积分与限幅 ----
// 子步数取 3（Δt = 1/3 s）：既让驱动力在一个 tick 内有 3 次收敛（起步/停步/转向更平滑、不"甩尾"），
// 又满足身体接触刚度的显式欧拉稳定条件 Δt < 2/√k（k=12 → 0.577s > 0.333s）。
// 实测 2 子步与 3 子步宏观指标差异很小，但 3 子步的运动观感明显更"跟手"（惯性更弱）。
// 若将来需要模拟**高密度拥挤**（贴身推挤、成拱），把 SF_SUBSTEPS 调大（6~10）并同步提高 SF_BODY_K。
const int   SF_SUBSTEPS       = 3;                              // 每 tick 子步数（Δt = 1/SF_SUBSTEPS）
const float SF_DT             = 1.0f / (float)SF_SUBSTEPS;       // 子步长（s）
const float SF_MAX_SPEED      = 1.80f;   // 速度上限（m/s，略高于 SF_V0_BASE×(1+jitter/2)=1.725：限制被推飞）
const float SF_MAX_ACCEL      = 20.0f;   // 加速度限幅（m/s²，数值稳定用）

// ---- 候车/排队乘客的"低速挪动"与"让行" ----
// 已判达（进入门洞或站到门前）的乘客**不冻结**：仍走完整社会力（能被下车客流推开、
// 为下客拥堵腾出空间），但：
//   ① **期望速率**按 SF_QUEUED_MOVE_SCALE 缩放 → 原地小幅挪动；
//   ② **相互作用/身体接触力**按 SF_QUEUED_SOFT 减弱（候车者静止时彼此容忍更近的间距，
//      故队伍紧实而不互相推散；同时行走/下车乘客可以较容易地"侧身挤过"候车人群）；
//   ③ **驱动力/阻尼保持全额**——这是"惯性"的关键：若像旧实现那样把整条加速度都缩放，
//      候车乘客从 1.5m/s 减速到静止要 4.7s、滑行 3.5m（实测观感"像在冰上滑"）；
//      只缩放期望速率、不缩放阻尼，则 0.7s / 0.5m 内刹住。
const float SF_QUEUED_MOVE_SCALE = 0.15f;   // 候车/排队乘客的期望速率比例

// ---- 候车/排队乘客的"邻居衰减"（排队候车时**有效邻居范围**与**邻居排斥力**都减小）----
// ① 有效邻居范围：候车者的行人相互作用查询半径 × SF_QUEUED_NEIGHBOR_SCALE。
//    作用：排队时不再被 0.6m 外的人"隔空"推挤，队伍更安静、更紧凑。
//    下限：两人半径之和 + SF_QUEUED_CONTACT_MARGIN（**不能把贴身接触也滤掉**，否则身体接触/摩擦失效、互相穿插）。
// ② 邻居排斥力：候车者的**心理排斥项**（A·exp）再乘 SF_QUEUED_REPULSE_SCALE；
//    身体接触（k·重叠）与切向摩擦（κ·重叠·Δv_t）再乘 SF_QUEUED_CONTACT_SCALE（"排挤力"进一步降低：
//    被行走者挤到时的压缩/揉搓也变轻，候车者更容易"让开而不被推着走"）。
//    该系数与既有的 SF_QUEUED_SOFT（按两人系数之积软化）叠加生效。
// 注：局部密度计数（拥堵减速）也随缩小后的范围统计，口径一致（候车者只统计"真正挤在身边"的人）。
const float SF_QUEUED_NEIGHBOR_SCALE = 0.60f;   // 候车者有效邻居范围系数（× PED_NEIGHBOR_RANGE）
const float SF_QUEUED_CONTACT_MARGIN = 0.05f;   // 缩小后范围的下限余量（m；两人半径之和 + 该值）
const float SF_QUEUED_REPULSE_SCALE  = 0.25f;   // 候车者心理排斥项的额外缩放（接触/摩擦另计）
const float SF_QUEUED_CONTACT_SCALE  = 1.00f;   // 候车者身体接触/摩擦的额外缩放（=1 即**不软化**：软化会出现可见重叠）
const float SF_QUEUED_SOFT       = 0.55f;   // 候车/排队乘客的社会力（排斥/接触）软化系数（相互作用按其乘积缩放）

// ---- 相对障碍（下客让位）----
// 列车处理下车时，该侧门洞槽位对**上车乘客**表现为软障碍：靠近即被排斥（软力场，非硬弹出），
// 且**竖向分量 > 横向分量**（把人沿站台方向推开而不是原地顶住门洞给下客让路）；
// 下车乘客（TargetType=1）完全忽略。
const float SF_R_A            = 6.00f;   // 排斥强度（m/s²）
const float SF_R_B            = 0.45f;   // 衰减尺度（m，作用范围比墙壁远：需把 2~3m 外的候车人推开）
const float SF_R_RANGE        = 2.00f;   // 作用距离上限（m）
const float SF_R_HORIZ_GAIN   = 0.50f;   // 横向分量缩小倍数
const float SF_R_VERT_GAIN    = 1.60f;   // 竖向分量放大倍数
const float SF_R_RANDOM       = 0.80f;   // 恰好正对门洞（方向退化）时的确定性竖向破对称分量

// ---- 区域路径点（Zone Waypoint）----
// 路径点不再由运动层"就地拼凑"，而是**按区域划分登记在 PlatformMap 的区域图里**
// （见 Common/PlatformMap.h 的 Zone / WaypointToward）：
//   · 门洞槽位 ↔ 其中心所在的核心段，路径点 = 门洞开口外侧 PLATFORM_DOOR_WAYPOINT_OUT 米处；
//   · 核心段 ↔ 相邻段，路径点 = 共享边界中点（现状用不到，加入站台内障碍后即生效）。
// 运动层每 tick 只为"当前区域 ≠ 目标区域"的乘客取一次路径点：有路径点则把它当临时目标，
// 到达/换区后自动恢复为最终目标（车门列车侧一层 / 出站厅）。这样"穿门洞"的绕行由区域图统一给出，
// 将来接入障碍寻路只需细化区域并替换 ZoneNextHop 的下一跳算法，运动层无需改动。

// ---- "不撞回"与"排队静止" ----
// ① 不撞回：人被墙/别人挡住时应**停住**，而不是被排斥力弹回去（弹簧式反弹看起来像"撞墙弹回"）。
//    做法：把"逆着期望运动方向"的速度分量限幅在 SF_REBOUND_MAX 以内（横向分量不受影响 → 仍可被挤开/绕行）。
// ② 排队静止：速度低于 SF_STOP_SPEED 时直接视为静止（速度清零），避免候车人群持续微动/抖动。
const float SF_REBOUND_MAX = 0.15f;   // 允许的"反向"速度上限（m/s；低速后退一两步是正常的，被弹飞不是）
const float SF_STOP_SPEED  = 0.15f;   // 低于该速度视为静止（m/s；兼顾"排队站定"与抑制微振荡）

// ---- 位置级"去重叠"硬约束（每 tick 一次）----
// 为什么需要：身体接触力是**软力**，在 1/3s 步长下不足以消除已经发生的重叠；而若干位置级操作会**制造**重叠——
//   ① 门洞开/关时把槽位内乘客 `ProjectToWalkable` 到同一侧边界点；
//   ② 同一刻多名乘客从同一车门落下、或从同一个人池点出现；
//   ③ 拥挤时相互挤压的累积。
// 实测（900s 抽样）重叠对-刻占 2.7%、最大重叠达 0.40m（≈两人半径之和 0.44m 全部重合，画面可见）。
// 做法：每 tick 末重建一次邻居哈希，对每一对"重叠"的乘客做**对称分离**（各让一半），单次位移限幅
//   SF_SEPARATION_MAX（数值稳定），并把被推动的人夹回可通行域。只动位置、不改速度与目标。
const float SF_SEPARATION_MAX = 0.12f;   // 每 tick 每对乘客的最大分离位移（m）

// ---- 先下后上：上车乘客的"让行站距" ----
// 门洞开着但仍有下车客流时（门洞处于 ALIGHTING，或走廊内仍有下车乘客 CorridorBusy），上车乘客必须退到
// 门洞开口外 SF_YIELD_STANDOFF 米之外，把门口通道让给下车的人。
// 为什么必须做成硬约束：门洞只有 1m 深，若上车人群挤在门口，下车乘客出不来 → 走廊一直"占用"
// → 上车判达（要求走廊清空）永不成立 → **整条上车流水线死锁**（实测已离站 5114/36783、弃乘 34689）。
// 门洞封堵（无列车）时不适用：那时乘客本就该贴着门洞前的墙排队候车。
const float SF_YIELD_STANDOFF = 0.55f;

// ---- 门洞内限速 ----
// 门洞走廊只有 1m 深，若在门洞里也用全局限速 1.8m/s，一个子步（1/3s）就会位移 0.6m，
// 拥挤时容易被撞得来回弹（历史上曾出现"每个门洞每趟车只判达约 1 人、吞吐崩到 1/5"）。
// 原取 1.0m/s；**实测同门上客约 1 人/s**（队列首排 x≈1.9m → 列车侧判定线 1.35m 单文件步行）。
// 现放宽到 1.5m/s（仍低于 SF_MAX_SPEED=1.8）：子步位移 ≤0.5m，配合"判定上车范围放宽"
// （x 判据放宽到"距站台边缘 0.10m"）后同门吞吐显著提升，同时保留"进门前减速"的观感。
const float SF_DOOR_SLOT_SPEED = 1.50f;

// ---- 门洞转为可进后的"目标点更新延迟"（可进后 2s 再更改目标点）----
// 门洞满足"可进"（BOARDING 且走廊清空）后，并不立刻把上车乘客的目标点换成"走进门洞到列车侧"，
// 而是再等 SF_TARGET_UPDATE_DELAY 秒：这段时间里乘客继续按队列槽位站定（不改瞄），
// 让刚下车的人彻底散开、门口稳定下来；延迟到点后统一开始进洞。
// 作用对象仅"目标点/队列槽位的更新"；上车判达与让行硬约束仍按物理条件（mayEnter）即时生效。
// **【本轮】该冻结期只对"本次停站该侧有下车乘客"的门生效**（PedestrianPool::StopHadAlighting，由列车到站事件写入）：
//   无下客的门走廊一清空 ready 立即成立，不必白等 2s；同时，冻结期内（ready=false）门口的候车乘客
//   继续保持 0.15 倍速（见步骤 1.6），到 ready 才恢复全速走进门洞。
const float SF_TARGET_UPDATE_DELAY = 2.0f;

// ---- 门前候车区（"还没轮到进洞"的人群按候车低速站定）----
// 门洞还不能进（未开放 / 走廊内仍有下车客流 / 已判达排队）时，站在门口 SF_WAIT_RADIUS 内的人按候车处理：
// 期望速率降到 SF_QUEUED_MOVE_SCALE 倍、相互作用按 SF_QUEUED_SOFT 软化、低于 SF_STOP_SPEED 直接静止。
// 为什么需要：否则他们会以全额驱动力（3 m/s²）持续往门上顶，被挤回来再顶回去 → 整片人群来回抖动
// （实测 34% 的乘客出现 ≥6 次方向反转、最多 190 次）。现实里排队的人不会一直用力推前面的人。
// 注意：这只影响"还没轮到时"的运动观感，**不影响上车判定**——门洞一开放且走廊清空，本标记立刻消失，
// 乘客随即以正常速度走进门洞、走到列车侧判达（见 §到达判定）。
// **【本轮】判据由"可进（mayEnter）"改为"ready"**：0.15 倍速要持续到"冻结期结束"，
//   即仅有下客的门会在走廊清空后再保持 2s 低速；无下客的门仍是一清空就恢复全速。
const float SF_WAIT_RADIUS = 3.50f;

// ---- 车门两侧排队（"乘客在车门两侧排成两队"）----
// 车门还不能进（未开放 / 走廊内仍有下车客流）时，候车乘客**不在门前堆成一片**，而是按乘客ID 确定性分到
// 门洞**两侧**的两条队列：每条队列**垂直于墙面**——y 固定在门洞中心 ± (门宽/2 + 队首净距) = ±1.35m，
// 队内序号决定**沿 x（垂直墙面、朝站台中心）后退** SF_QUEUE_SPACING=0.65m；横向首排距核心区边界
// SF_QUEUE_LANE_X=0.90m（门洞正前方留出通道，供下车乘客走出、上客人走进）。
// 队内序号每 tick 由"（车门槽位, 队列侧）分组 + QueueSeq/PID 稳定排序"得到：队首离开后其余人整体前移一格。
// 单侧一列排满 SF_QUEUE_ROW_SPLIT 人后，超出的在 y 方向再外移 SF_QUEUE_ROW_GAP 另起一列（仍沿 x 后退）。
const float SF_QUEUE_HEAD_GAP = 0.35f;   // 队首与门洞边缘的净距（m）
// 队内前后间距 0.65m：两人半径之和 0.44m，0.65 时前后净空约 0.21m。
const float SF_QUEUE_SPACING  = 0.65f;   // 队内前后间距（m；肩宽 0.45 略留余量）
// 【本轮】队列整体贴近墙面：队首横向距核心区边界 0.90 → **0.55m**（身体边缘距墙约 0.33m）。
// 该值不能小于 SF_YIELD_STANDOFF，否则"先下后上"硬约束会把队列整体顶回墙外，队列会来回移动。
const float SF_QUEUE_LANE_X   = 0.55f;   // 队列横向位置距核心区边界的距离（m）
const int   SF_QUEUE_PER_SIDE = 4;       // （保留：同上，现布局不启用）
const int   SF_QUEUE_MAX_LEN  = 15;      // 每条队列沿 x 的最大槽位序号（4 人/列 × 最多 4 列）
const int   SF_QUEUE_GROUP_MAX = 24;     // 单条队列统计的槽位数上限（超出者共用最后一格）
// 单列最多 4 人；多出的人**在门洞外侧（远离门中心的方向）**再排一列，最多 SF_QUEUE_MAX_ROWS 列。
// 列距 0.80m（身体直径 0.44m → 横向净空 0.36m），列半宽 0.40m 与列距对齐。
const int   SF_QUEUE_ROW_SPLIT = 4;      // 单列最多人数
const int   SF_QUEUE_MAX_ROWS  = (SF_QUEUE_MAX_LEN + SF_QUEUE_ROW_SPLIT) / SF_QUEUE_ROW_SPLIT; // = 4
const float SF_QUEUE_ROW_GAP   = 0.80f;  // 相邻列在 y 方向的偏移（m）
const float SF_QUEUE_COL_HALF  = 0.40f;  // 队列列的物理半宽（m；与列距 0.80 对齐）
const float SF_QUEUE_Y_MARGIN  = 0.30f;  // 判定"已站进队列区"的 y 方向外扩（m，≈身体半径 + 余量）

// ---- 队列"到位减速"（只作用于正在走向自己队列槽位的候车者）----
// 目的：让候车者**单调收敛**到槽位，而不是以 0.15 倍速（≈0.22m/s）的驱动力直冲槽位、
//   越过槽位后反向再冲回来（1Hz 极限环，观感是队列不停晃动）。做法是把**期望速率**按
//   "距槽位距离 / SF_QUEUE_ARRIVE_R" 线性衰减，越近越慢；低于 SF_QUEUE_MIN_SPEED 时保底
//   （略高于 SF_STOP_SPEED，保证在到位前不会被"排队静止"提前清零），进入
//   SF_QUEUE_SLOT_EPS 内则期望速率归零、由阻尼停住。
// 注意：只缩放**期望速率**，驱动力/阻尼仍全额（不使用槽位弹簧，避免把人甩来甩去）。
const float SF_QUEUE_ARRIVE_R   = 1.00f;   // 开始减速的距离（m）
const float SF_QUEUE_MIN_SPEED  = 0.16f;   // 到位过程中的最低期望速率（m/s，> SF_STOP_SPEED）
const float SF_QUEUE_SLOT_EPS   = 0.06f;   // 视为"已站进槽位"的距离（m）：该范围内期望速率 = 0

// ---- 上车状态转移判据（"转移"与"入队"分离：转移提前，入队仍在门洞/走廊车辆侧）----
// (A) 目的点 = 站台门旁垂直队列（门洞还不能进：未 BOARDING / 走廊未清空 / 可进未满 2s）：
//     乘客**物理上已站进这条队列列**即转移。判据只用位置——
//     |y − 列中心线| ≤ SF_QUEUE_COL_HALF，且纵深（距门洞开口面）∈ [SF_QUEUE_LANE_X − SF_QUEUE_COL_HEAD_GAP, 列尾]。
//     **不比乘客被分配的第 idx 个槽位**（那是代码层面），也**不看入站先后**。
// 注：SF_QUEUE_COL_HALF / ROW_SPLIT / ROW_GAP 已在上方"车门两侧排队"常量组中定义（多列布局）。
const float SF_QUEUE_ENTER_HALF   = 1.20f;   // （保留）判定放宽量；现判据用连续 y 范围，见 SF_QUEUE_Y_MARGIN
const float SF_QUEUE_COL_HEAD_GAP = 0.35f;   // 队首前方容差（m）：纵深下限 = SF_QUEUE_LANE_X(0.55) − 0.35 = 0.20m
const float SF_BOARD_TRAIN_ARRIVE_R = 3.00f;

// ---- 入队（=可上车资格）：到达门洞/走廊**车辆侧**后才写入 StationWaitingQueues ----
// 已入队者被挤出门洞（列车离站/门洞封堵把人投影回核心区）→ 出队并复位标记，保证
// "在 StationWaitingQueues 里 ⇒ 人确实在门洞车辆侧"，也保证下一班车必须重新走进门洞。

// ---- 队列序号（**先到先排**）----
// 乘客首次进入"以门洞开口面为圆心、半径 SF_QUEUE_ORDER_RADIUS 的圆"的时刻顺序 = 队内序号；
// 取代旧的"按乘客ID 升序"（乘客ID 在生成/入站时即定 ⇒ 等价于"入站即定序"）。序号一次分配后不再变化。
const float SF_QUEUE_ORDER_RADIUS = 3.50f;   // m（与 SF_WAIT_RADIUS 同口径）

// ---- 上车门选择（"综合考虑距离与等待人数"）----
// 代价 = 入池点到该门的步行距离(m) + SF_DOOR_QUEUE_PENALTY × 该门当前等待人数（名 → 米折算）。
// 值越大越偏向"少排队"，越小越偏向"就近"（旧口径 1.6m = 8 格；3.0 → **5.0 m/人**：
// 每多 1 人等就愿多走 5m 换门 → 各门负载更均衡、门前不易堆积）。
const float SF_DOOR_QUEUE_PENALTY = 5.00f;

// ---- 行走时"倾向靠站台中间"（横向偏好）----
// 站台宽 12m（左走廊 0–1、核心区 1–11、右走廊 11–12），"中间"即核心区中线 x = 6.0。
// 做法：给**期望方向**叠加一个朝中线的横向（±x）分量后重新归一化——不是额外推力，因此不影响是否到达目标，
// 只改变"走哪条线"：越靠边、离目标越远，偏向越明显；接近目标（dist ≤ SF_CENTER_FADE）或在门洞槽位内时淡出，
// 保证最后一段照常走到自己车门/出站口。**只对行走乘客生效**（候车/排队者要站队列，不能往中间跑）。
const float SF_CENTER_GAIN = 1.00f;   // 横向偏好强度（相对前进分量的比例；0 = 关闭）
const float SF_CENTER_FADE = 4.00f;   // 距目标该距离内不再施加横向偏好（m）

// ---- 区域路径点"推进"（避免在区域边界上被挤回、反复来回）----
// 站台中央的"区域边界路径点"（x=6 中线上的分段边界）是一个**单点漏斗**：被人群/分开力顶住时，
// 乘客会停在边界上方反复（实测：某乘客在 (6.0, 33.3) 处 ±0.34m 振荡 24 刻，位置级去重叠每刻把它推回）。
// 规则：若**上一刻的路径点**已经到达（≤SF_WP_REACHED）或被堵住（≤SF_WP_STUCK_DIST 且速度 ≤SF_WP_STUCK_SPEED），
// 就跳过该点、直接取"下一跳区域"的路径点；下一跳已是目标区域时 WaypointToward 返回 false，
// 乘客改走直线最终目标（车门列车侧），不会再围着边界转。
const float SF_WP_REACHED = 0.35f;      // 视为"已到达路径点"的距离（m）
const float SF_WP_STUCK_DIST = 1.00f;   // "被堵"判定：距路径点不超过该距离（m）
const float SF_WP_STUCK_SPEED = 0.10f;  // "被堵"判定：速度不超过该值（m/s）

// 邻居半径平方（距离比较用平方值，避免每邻居一次 sqrt）

// ---- 相互作用有效距离（性能优化）----
// 心理排斥按 A·exp((r_ij−d)/B) 衰减：d = 1.2m 时仅 2.6·exp(−2.36) ≈ 0.25 m/s²（约为驱动力 3 m/s² 的 8%），
// d ≥ 1.5m 时 < 0.1 m/s²（数值噪声量级）。故把**力的计算**截断在 1.2m：哈希桶查询仍按 2.0m（保证不漏邻居），
// 但 1.2m 之外直接跳过——省掉这部分 std::exp 与后续向量运算（实测这部分占邻居计算的三成以上）。
// 注意：身体接触（重叠）发生在 d < r_i+r_j ≈ 0.44m，远在 1.2m 内，不受影响；候车者范围本就更小（1.2m）。
const float SF_INTERACT_RANGE = 1.20f;
const float SF_INTERACT_RAD_SQ = SF_INTERACT_RANGE * SF_INTERACT_RANGE;

// ==================== 站台运动通用函数 ====================

// 前置声明：上车/离站触发函数（实现在 BoardingAlightingEvents.h / LeaveStationEvents.h）
// 注：TriggerBoardingForStation 的完整声明（含 atTime 参数与默认值）在 StateTransitionEvents.h，
//     此处只保留离站触发（上车触发在 SF 路径不再使用）。
inline void TriggerLeaveStationForStation(int currentTime, Simulation& sim, int stationID);

// 候车队列侧：按乘客ID 确定性分到门洞两侧（0 = y 较小一侧，1 = y 较大一侧），使两侧人数大致各半。
// 用独立的位混合（不依赖文件下方定义的 PassengerHash01，避免前置声明问题）。
inline int QueueSideOf(int passengerID)
{
    unsigned h = (unsigned)passengerID * 2246822519u + 5u;
    h ^= h >> 15; h *= 2246822519u; h ^= h >> 13;
    return (h & 0x10000u) ? 1 : 0;
}

// 读取**已经分配**的队列侧；尚未分配（-1）时退回按 ID 哈希（入池前的预判/兼容旧数据）。
inline int QueueSideOfEntity(const PedestrianPool& pool, int i)
{
    if (i >= 0 && i < (int)pool.QueueSide.size() && pool.QueueSide[i] >= 0)
        return (int)pool.QueueSide[i];
    return QueueSideOf(pool.PID[i]);
}

// 为一个车门选"当前人少的一侧"排队（0 = y 较小侧，1 = y 较大侧）。
// 统计口径 = 该车门**全部**上车乘客（状态 2/3/4，含还在走向车门的人），这样新入池者也会被算进去，
// 不会出现"一侧已排 6 人、另一侧空着"的偏斜；并列时用乘客ID 奇偶交替破对称。
inline int BalancedQueueSideForSlot(const PedestrianPool& pool, int slot, int passengerID)
{
    int cnt[2] = { 0, 0 };
    if (!IsValidDoorSlot(slot)) return (passengerID & 1) ? 1 : 0;
    for (int i = 0; i < pool.Count; ++i)
    {
        if (pool.TargetType[i] != 0) continue;
        if (pool.P[i]->PlatformDoorIdx != slot) continue;
        const int st = pool.P[i]->Status;
        if (st != PS_WAITING && st != PS_WAITING_BOARDING && st != PS_BOARDING) continue;
        ++cnt[QueueSideOfEntity(pool, i)];
    }
    if (cnt[0] < cnt[1]) return 0;
    if (cnt[1] < cnt[0]) return 1;
    return (passengerID & 1) ? 1 : 0;
}

// 前置声明：将乘客加入社会力行人池（定义于本文件下方）
inline void AddPassengerToPedestrians(int currentTime, Simulation& sim, Passenger& passenger, int targetType,
                                      bool fromAlightZone = false);

// 站台移动算法调试标签（社会力模型）
inline const char* GetPlatformDebugTag(const Simulation& sim)
{
    (void)sim;
    return "站台社会力";
}

// 乘客ID → [0,1) 确定性伪随机（期望速率/半径异质化；同 ID 恒定 → 仿真可复现）
inline float PassengerHash01(int passengerID)
{
    unsigned h = (unsigned)passengerID * 2654435761u;
    h ^= h >> 13;
    h *= 2246822519u;
    h ^= h >> 16;
    return (float)(h & 0xFFFFFFu) / 16777216.0f;
}

// SF 乘客状态名称（调试用）
inline const char* SfPassengerStatusName(PassengerStatus s)
{
    switch (s)
    {
        case PS_GENERATED: return "已生成";
        case PS_ENTERING: return "进站中";
        case PS_WAITING: return "前往候车中";
        case PS_WAITING_BOARDING: return "上车等待队列中";
        case PS_BOARDING: return "上车中";
        case PS_IN_TRANSIT: return "列车中";
        case PS_ALIGHTING: return "下车中";
        case PS_TO_LEAVING: return "前往离站中";
        case PS_WAITING_LEAVING: return "离站队列中";
        case PS_LEAVING: return "离站中";
        case PS_DEPARTED: return "已离站";
        case PS_ABANDONED: return "弃乘";
        default: return "其他";
    }
}

// SF 乘客一行式跟踪信息：状态、车次/列车、站台、门洞槽位、队序、位置/目标/速度
inline std::string SfPassengerTrace(const PedestrianPool& pool, int i)
{
    const Passenger& p = *pool.P[i];
    const int slot = p.PlatformDoorIdx;
    const int side = IsValidDoorSlot(slot) ? SideOfDoorSlot(slot) : -1;
    const int door = IsValidDoorSlot(slot) ? DoorOfDoorSlot(slot) : -1;
    std::string s = "乘客ID=" + std::to_string(p.PassengerID) +
                    " 状态=" + SfPassengerStatusName(p.Status) +
                    "(" + std::to_string((int)p.Status) + ")" +
                    " 列车ID=" + std::to_string(p.TrainID) +
                    " 站台=" + std::to_string(p.CurrentStationID) +
                    " 目的站=" + std::to_string(p.DestinationStationID) +
                    " 门洞槽位=" + std::to_string(slot) +
                    "(侧=" + std::to_string(side) + ",门=" + std::to_string(door) + ")" +
                    " 队序=" + std::to_string(pool.QueueSeq[i]) +
                    " 队侧=" + std::to_string((int)pool.QueueSide[i]) +
                    " Queued=" + std::to_string((int)pool.Queued[i]) +
                    " AtDoor=" + std::to_string((int)pool.AtDoor[i]) +
                    " 位置=(" + std::to_string(pool.X[i]) + "," + std::to_string(pool.Y[i]) + ")" +
                    " 目标=(" + std::to_string(pool.TX[i]) + "," + std::to_string(pool.TY[i]) + ")" +
                    " v0=" + std::to_string(pool.V0[i]) + "m/s";
    return s;
}

// 状态迁移统一入口：校验初态，异常状态写入 DebugLog（SF 上车流程专用）
inline bool TryPassengerTransition(Passenger& p, PassengerStatus from, PassengerStatus to,
                                   int currentTime, const char* where)
{
    if (p.Status != from)
    {
        DebugLog("错误", std::string(where) + " 状态转移初态不符: 乘客ID=" +
                 std::to_string(p.PassengerID) + " 期望=" + std::to_string((int)from) +
                 " 实际=" + std::to_string((int)p.Status) + " 目标=" + std::to_string((int)to),
                 currentTime);
        if (IsDebugLogCategoryEnabled("状态转移"))
            DebugLog("状态转移", "失败 " + std::string(where) + " 乘客ID=" + std::to_string(p.PassengerID) +
                     " 期望=" + SfPassengerStatusName(from) + "(" + std::to_string((int)from) + ")" +
                     " 实际=" + SfPassengerStatusName(p.Status) + "(" + std::to_string((int)p.Status) + ")" +
                     " 目标=" + SfPassengerStatusName(to) + "(" + std::to_string((int)to) + ")", currentTime);
        return false;
    }
    p.SetStatus(to);
    if (IsDebugLogCategoryEnabled("状态转移"))
        DebugLog("状态转移", std::string(where) + " 乘客ID=" + std::to_string(p.PassengerID) +
                 " " + SfPassengerStatusName(from) + "(" + std::to_string((int)from) + ")" +
                 " -> " + SfPassengerStatusName(to) + "(" + std::to_string((int)to) + ")" +
                 " 站台=" + std::to_string(p.CurrentStationID) +
                 " 目的站=" + std::to_string(p.DestinationStationID) +
                 " 列车ID=" + std::to_string(p.TrainID) +
                 " 门洞槽位=" + std::to_string(p.PlatformDoorIdx) +
                 " 位置=(" + std::to_string(p.PlatformX) + "," + std::to_string(p.PlatformY) + ")", currentTime);
    return true;
}

// 查找某站台"在站且方向匹配"的列车（direction>0 上行 / <0 下行）；无则 -1
inline int FindStationTrainForDirection(Simulation& sim, int stationID, int direction)
{
    for (std::map<int, Train>::iterator it = sim.Trains.begin(); it != sim.Trains.end(); ++it)
    {
        const Train& tr = it->second;
        if (tr.Status != TRAIN_AT_STATION || tr.CurrentStationID != stationID) continue;
        if (direction > 0 && tr.Direction > 0) return it->first;
        if (direction < 0 && tr.Direction < 0) return it->first;
    }
    return -1;
}

// 取消上车预约：退还该车厢容量并把状态退回"上车等待队列中"（列车已离站/预约失效时调用）
inline void CancelBoardingReservation(Simulation& sim, PedestrianPool& pool, int idx,
                                      int currentTime, const char* why)
{
    if (pool.P[idx]->Status != PS_BOARDING) return;
    Passenger& p = *pool.P[idx];
    if (p.TrainID >= 0 && sim.Trains.find(p.TrainID) != sim.Trains.end())
    {
        const int car = CarIndexOfPassengerSlot(p.PlatformDoorIdx, p.PassengerID);
        const int capID = GetCarCapacityCond(p.TrainID, car);
        if (sim.ConditionValues.find(capID) != sim.ConditionValues.end())
            sim.ConditionValues[capID] += 1;
    }
    p.TrainID = -1;
    p.SetStatus(PS_WAITING_BOARDING);
    if (IsDebugLogCategoryEnabled("状态转移"))
        DebugLog("状态转移", "取消预约回退 " + std::string(why) +
                 " 乘客ID=" + std::to_string(p.PassengerID) +
                 " 上车中(4) -> 上车等待队列中(3)" +
                 " 站台=" + std::to_string(p.CurrentStationID) +
                 " 目的站=" + std::to_string(p.DestinationStationID) +
                 " 门洞槽位=" + std::to_string(p.PlatformDoorIdx) +
                 " 位置=(" + std::to_string(p.PlatformX) + "," + std::to_string(p.PlatformY) + ")", currentTime);
    // 回退者插到队首：Bump 优先级置 1（排序时先于所有正常排队者）
    if (idx < (int)pool.QueueBump.size()) pool.QueueBump[idx] = 1;
    // 【P1-1】重新武装等待超时：
    //   ① "上车中(PS_BOARDING)"在 CheckWaitTimeout 里被跳过（避免中断转移导致容量/车门不释放），
    //      那条超时记录在那次检测中已被整体出队消费（TimeoutAt=-1）；
    //   ② 若回退发生在超时之前，原记录仍在 → 先移除再重排，避免同一乘客留下两条记录（会被重复检测）。
    //   不重排的后果：退回"上车等待队列中"的乘客永远不会超时弃乘，只能等下一班车，
    //   万一该站之后没有列车（末班车已过）就会永久滞留（计入未完成）。
    if (p.TimeoutAt >= 0) RemoveFromWaitTimeout(sim, p);
    AddToWaitTimeout(sim, p, currentTime);
    DebugLog("站台社会力", std::string(why) + " 乘客ID=" + std::to_string(p.PassengerID) +
             " 退还车厢容量、退回上车等待队列中并插入队首，等待超时已按 " +
             std::to_string(p.MaxWaitTime) + " 秒重新武装(超时时刻=" +
             std::to_string(p.TimeoutAt) + ")", currentTime);
    if (IsDebugLogCategoryEnabled("站台乘客"))
        DebugLog("站台乘客", "3←4 取消预约 " + SfPassengerTrace(pool, idx) +
                 " 原因=" + why + " 列车ID=" + std::to_string(p.TrainID), currentTime);
}

// 完成站台运动：到达**转移判定区**后调用状态转移函数
//   上车（SF 模式）：前往候车中 PS_WAITING -> 上车等待队列中 PS_WAITING_BOARDING
//       **直接迁移，不创建事件44**；随后的 3→4 / 4→5 也在运动层完成（见 UpdateSocialForceMovement）
//   离站（到达出站口）：前往离站中 PS_TO_LEAVING -> 离站队列中 PS_WAITING_LEAVING，
//       仍用事件44/45（由事件45 加入离站队列并触发事件33）
inline void FinishPlatformMovement(int currentTime, Simulation& sim, Passenger& p)
{
    // 只处理站台移动状态的乘客（前往候车中/前往离站中），其余状态不推进（防御性检查）
    if (p.Status != PS_WAITING && p.Status != PS_TO_LEAVING)
        return;

    // 上车：SF 模式直接迁移（无事件44），异常由 TryPassengerTransition 记日志
    if (p.PlatformTargetType == 0)
    {
        if (TryPassengerTransition(p, PS_WAITING, PS_WAITING_BOARDING, currentTime, "目的点判达"))
        {
            if (IsDebugLogCategoryEnabled("站台社会力"))
                DebugLog(GetPlatformDebugTag(sim),
                         "乘客ID=" + std::to_string(p.PassengerID) +
                         " 到达门旁队列/门洞3m圆，状态: 前往候车中 -> 上车等待队列中",
                         currentTime);
            if (IsDebugLogCategoryEnabled("站台乘客"))
                DebugLog("站台乘客", "2→3 到达门旁队列/门洞3m圆 乘客ID=" + std::to_string(p.PassengerID) +
                         " 列车ID=" + std::to_string(p.TrainID) +
                         " 站台=" + std::to_string(p.CurrentStationID) +
                         " 门洞槽位=" + std::to_string(p.PlatformDoorIdx) +
                         " 位置=(" + std::to_string(p.PlatformX) + "," + std::to_string(p.PlatformY) + ")", currentTime);
        }
        return;
    }

    // 离站：到达出站口，直接迁移（不再创建事件44/45）
    //   原事件45 的 (前往离站中 -> 离站队列中) 分支副作用在此就地重放：
    //   置状态、写入离站队列、触发事件33。
    if (TryPassengerTransition(p, PS_TO_LEAVING, PS_WAITING_LEAVING, currentTime, "出站判达"))
    {
        sim.StationLeavingQueues[p.DestinationStationID].push_back(QueueEntry(p.PassengerID));
        TriggerLeaveStationForStation(currentTime, sim, p.DestinationStationID);
        DebugLog(GetPlatformDebugTag(sim),
                 "乘客ID=" + std::to_string(p.PassengerID) +
                 " 到达出站口，状态: 前往离站中 -> 离站队列中（直接迁移，无事件44）",
                 currentTime);
    }
}

// 乘客进入站台：设置社会力运动目标（候车区/出站口）并加入行人池
//   targetType: 0=候车区（上车目标），1=出站口（离站目标）
//   fromAlightZone: 换乘标志（下车完成且下车站≠目的地时套用上车逻辑，起点=下车区而非进站区）
inline void AddPassengerToPlatform(int currentTime, Simulation& sim, Passenger& passenger, int targetType,
                                   bool fromAlightZone)
{
    // 只模拟站台移动状态的乘客（进站完成=前往候车中，下车完成=前往离站中）
    if (passenger.Status != PS_WAITING && passenger.Status != PS_TO_LEAVING)
    {
        DebugLog(GetPlatformDebugTag(sim),
                 "乘客ID=" + std::to_string(passenger.PassengerID) +
                 " 状态非站台移动中，不进入站台", currentTime);
        return;
    }
    AddPassengerToPedestrians(currentTime, sim, passenger, targetType, fromAlightZone);
}

// ==================== 将乘客加入社会力行人池 ====================
// 入池点与目标点（一律连续坐标，米）：
//   进站（targetType=0，fromAlightZone=false）：从**就近一端**进出站厅入池（端别按 ID 推定门序所在半段）；
//   换乘（targetType=0，fromAlightZone=true）：从**对面一侧**（刚下车的那侧）门洞起步，横穿站台去新方向车门；
//   下车（targetType=1）：从事件26 选定的下车门洞"**列车侧一层**"起步（从车门走下来），走向**就近一端**出站厅。
// 上车门选择：候选 = 本方向**全部 8 个车门**，代价 = 步行距离(m) + SF_DOOR_QUEUE_PENALTY × 等待人数，
//   取最小者；结果写入 passenger.PlatformDoorIdx（车门槽位 = 侧别 × 8 + 门序），供上车计账。
inline void AddPassengerToPedestrians(int currentTime, Simulation& sim, Passenger& passenger, int targetType,
                                      bool fromAlightZone)
{
    // 仅站台移动状态（前往候车中/前往离站中）加入行人池
    if (passenger.Status != PS_WAITING && passenger.Status != PS_TO_LEAVING) return;

    // 站台统一用当前站 CurrentStationID（进站=起始站；换乘=换乘站；下车完成=下车站，事件26已记录）
    const int stationID = passenger.CurrentStationID;

    // 侧别（左=上行侧车门，右=下行侧车门）
    bool toLeft;
    if (targetType == 0) toLeft = (passenger.DestinationStationID > passenger.CurrentStationID);
    else                 toLeft = (passenger.DestinationStationID > passenger.StartStationID);

    // 同步乘客站台运动目标类型（FinishPlatformMovement 依赖它决定候车区/出站口）
    passenger.PlatformTargetType = targetType;

    PlatformMap& map = EnsureStationMap(sim.StationMaps, stationID);
    PedestrianPool& pool = sim.StationPedestrianPools[stationID];

    int qSide = -1;   // 入池时选定的排队侧（0/1；-1 = 本乘客不排队，如直接离站）

    // 按 ID 推定的门序**仅用于预判就近端/换乘起点**（稳定、不随负载抖动）；真正的上车门按代价择优
    const int midK = DoorIndexOfPassenger(passenger.PassengerID);

    float tx = 0.0f, ty = 0.0f;      // 目标点
    float sx = 0.0f, sy = 0.0f;      // 入池点
    if (targetType == 0)
    {
        // ---- 先定入池点 ----
        if (fromAlightZone)
        {
            // 换乘：从**对面一侧**（刚下车那侧）的门洞起步（列车侧一层，与"从车门走下来"一致），
            // 再穿过该门洞、横穿站台去新方向车门。
            const int oppSide = toLeft ? 1 : 0;
            sx = map.SlotIsOpen(oppSide, midK)
               ? ((oppSide == 0) ? PLATFORM_UP_DOOR_TRAIN_X : PLATFORM_DOWN_DOOR_TRAIN_X)
               : ((oppSide == 0) ? PLATFORM_CORE_X0 : PLATFORM_CORE_X1);   // 门洞未开：从核心区边缘起步
            sy = DoorCenterY(midK);
            // 换乘起步点同样加确定性小扰动（避免同一点完全重合）
            {
                const float jx = PassengerHash01((unsigned)passenger.PassengerID * 747796405u + 17);
                const float jy = PassengerHash01((unsigned)passenger.PassengerID * 277803737u + 29);
                sx += (jx - 0.5f) * 0.20f;
                sy += (jy - 0.5f) * 0.40f;
            }
        }
        else
        {
            // 进站：从**就近一端**进出站厅入池（端别按 ID 推定门序所在半段决定）
            const bool top = (DoorCenterY(midK) < PLATFORM_LENGTH * 0.5f);
            const Vec2* ents = top ? map.EntranceTop : map.EntranceBottom;
            const size_t ci = (size_t)((unsigned)passenger.PassengerID % 8u);
            sx = ents[ci].x;
            sy = ents[ci].y;
            // 【入池点确定性小扰动】入池点只有 8 个（PID%8），同一点会被多条乘客落到**完全重合**的位置
            // （两人半径 0.44m 全部重叠 → 画面可见"乘客重叠"）。按乘客ID 给 ±0.25m/±0.20m 的确定性偏移：
            // 既保留"就近一端进出站厅入池"的口径，又保证不会有人从同一点完全重合地出现。
            const float jx = PassengerHash01((unsigned)passenger.PassengerID * 747796405u + 17);
            const float jy = PassengerHash01((unsigned)passenger.PassengerID * 277803737u + 29);
            sx += (jx - 0.5f) * 0.50f;
            sy += (jy - 0.5f) * 0.40f;
        }

        // ---- 在**本方向全部 8 个车门**中择优：代价 = 步行距离(m) + 等待人数 × 惩罚 ----
        const int side = toLeft ? 0 : 1;
        int bestK = 0;
        float bestCost = 1e30f;
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
        {
            const Vec2 t = map.DoorTarget(side, k);
            const float ddx = t.x - sx, ddy = t.y - sy;
            const float cost = std::sqrt(ddx * ddx + ddy * ddy)
                             + SF_DOOR_QUEUE_PENALTY * (float)pool.DoorLoad[side][k];
            if (cost < bestCost) { bestCost = cost; bestK = k; }
        }
        const int bestSlot = MakeDoorSlot(side, bestK);
        // **两侧均衡**：统计该门两侧已有的上车乘客（状态 2/3/4），选人少的一侧。
        // 只按 ID 哈希分侧只能保证全局约一半，具体到每个门会一侧排满、另一侧空着（用户反馈）。
        qSide = BalancedQueueSideForSlot(pool, bestSlot, passenger.PassengerID);
        // 该门仍在处理下车（整侧门洞处于下客态 / **该门**走廊内仍有下车乘客）时，入池乘客的目标点先设为
        // "门洞两侧候车位"，而不是门洞里的列车侧一层——否则他从入池第一刻就朝门洞里走，正撞上下车客流（"被撞出"）。
        // 等该门处理完毕（门洞转 BOARDING 且该门走廊清空），运动层再把目标换成真正的车门目标（见 §2.5 (b1)）。
        Vec2 t = map.DoorTarget(side, bestK);
        if (map.GetDoorCorridorState(side) == DOOR_CORRIDOR_ALIGHTING || pool.CorridorBusy[side][bestK] != 0)
        {
            const float off = PLATFORM_DOOR_WIDTH * 0.5f + SF_QUEUE_HEAD_GAP;
            t = Vec2((side == 0) ? (PLATFORM_CORE_X0 + SF_QUEUE_LANE_X) : (PLATFORM_CORE_X1 - SF_QUEUE_LANE_X),
                     DoorCenterY(bestK) + ((qSide == 0) ? -off : off));
        }
        tx = t.x;
        ty = t.y;
        passenger.PlatformDoorIdx = bestSlot;                    // 记录所选车门槽位（供上车计账）
        pool.DoorLoad[side][bestK]++;                            // 本刻后续入池乘客立即看到
    }
    else
    {
        // ---- 下车：车门槽位由事件26 选择下车门时写入；无效时退化为"本侧离出站厅最近的车门" ----
        int slot = passenger.PlatformDoorIdx;
        const int side = toLeft ? 0 : 1;
        if (!IsValidDoorSlot(slot) || SideOfDoorSlot(slot) != side)
        {
            const float topEdge = PLATFORM_CONCOURSE_DEPTH;
            const float botEdge = PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH;
            int bestK = 0;
            float bestD = 1e30f;
            for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
            {
                const float cy = DoorCenterY(k);
                const float dTop = std::fabs(cy - topEdge);
                const float dBot = std::fabs(cy - botEdge);
                const float d = (dTop < dBot) ? dTop : dBot;
                if (d < bestD) { bestD = d; bestK = k; }
            }
            slot = MakeDoorSlot(side, bestK);
            passenger.PlatformDoorIdx = slot;
        }
        const int k = DoorOfDoorSlot(slot);
        const Vec2 drop = map.AlightDropPoint(side, k);          // **列车侧一层** × 门洞中心（从车门走下来）
        // 【为什么加确定性小扰动】同一车门在同一刻可能有多名乘客下车，若都落在**同一点**会完全重合，
        // 退化重叠力可达 ~16 m/s²（两人半径之和 0.44m 全部作为重叠量）→ 会把彼此顶向走廊外沿，
        // 被贴墙阻尼冻住（实测个别乘客永久卡在门洞内 30 秒）。这里按乘客ID 给一个确定性偏移：
        // x 向 ±5cm、y 向 ±50cm（门洞宽 2m，偏移后仍在洞内），既保留"从车门走下来"的口径，
        // 又让同门多名乘客错开、自然散开成一小簇。
        const float jx = PassengerHash01(passenger.PassengerID * 2654435761u + 11);
        const float jy = PassengerHash01(passenger.PassengerID * 40503u + 7);
        sx = drop.x + (jx - 0.5f) * 0.10f;
        sy = drop.y + (jy - 0.5f) * 1.00f;
        const bool top = (sy < PLATFORM_LENGTH * 0.5f);
        const Vec2* ex = top ? map.ExitTargetTop : map.ExitTargetBottom;
        const size_t ei = (size_t)((unsigned)passenger.PassengerID % 6u);
        tx = ex[ei].x;
        ty = ex[ei].y;
    }

    // 个体期望速率与半径（按乘客ID 确定性异质化，避免"齐步走"）
    const float h1 = PassengerHash01(passenger.PassengerID);
    const float v0 = SF_V0_BASE * (1.0f - SF_V0_JITTER * 0.5f + SF_V0_JITTER * h1);
    const float h2 = PassengerHash01(passenger.PassengerID * 7919 + 13);
    const float radius = SF_PED_RADIUS * (1.0f - SF_PED_RADIUS_JITTER * 0.5f + SF_PED_RADIUS_JITTER * h2);

    // 入池点兜底：必须落在可通行域内（否则首个投影会瞬移）；不在则投影到最近合法位置
    map.ProjectToWalkable(sx, sy);

    const int newIdx = pool.AddEntity(passenger, targetType, sx, sy, tx, ty, v0, radius);
    if (qSide >= 0 && newIdx >= 0 && newIdx < (int)pool.QueueSide.size())
        pool.QueueSide[newIdx] = (signed char)qSide;
    passenger.PlatformX = sx;   // 同步乘客记录中的站台位置（米）
    passenger.PlatformY = sy;

    if (IsDebugLogCategoryEnabled("站台社会力"))
        DebugLog(GetPlatformDebugTag(sim),
                 "乘客ID=" + std::to_string(passenger.PassengerID) +
                 " 加入行人池（社会力）入池=(" + std::to_string(sx) + "," + std::to_string(sy) +
                 ") 目标=(" + std::to_string(tx) + "," + std::to_string(ty) +
                 ") 期望速率=" + std::to_string(v0) + "m/s", currentTime);
    if (newIdx >= 0 && IsDebugLogCategoryEnabled("站台乘客"))
        DebugLog("站台乘客", "入池 " + SfPassengerTrace(pool, newIdx), currentTime);
}

// ==================== 单行人加速度（社会力） ====================
// 累加：驱动力 + 行人相互作用（指数排斥 + 身体接触）+ 墙壁力 + 相对障碍力，并做加速度限幅。
// 说明：邻居集合取自 pool.Hash（调用方需保证已按当前位置重建），自身位置/速度用池内当前值。
// 计算某行人的社会力加速度（Jacobi 式：只读池内状态；写回 EX/EY 供速度层"不撞回"限幅使用）
inline void ComputePedestrianAccel(PedestrianPool& pool, const PlatformMap& map, int i,
                                   float& ax, float& ay)
{
    const float x = pool.X[i], y = pool.Y[i];
    const float ri = pool.Radius[i];
    const int selfID = pool.PID[i];   // 热路径：用池内缓存，不解引用 Passenger*（std::map 节点分散）
    // 候车/排队乘客的"软化系数"：静止候车者彼此容忍更近的间距（队伍紧实、不互相推散），
    // 且行走/下车乘客能较容易地侧身挤过候车人群。相互作用力按两人系数之积缩放。
    const float wi = pool.Queued[i] ? SF_QUEUED_SOFT : 1.0f;
    // 候车/排队乘客的**有效邻居范围**（见 SF_QUEUED_NEIGHBOR_SCALE 处说明）：范围按系数缩小，
    // 但下限保证"两人半径之和 + 余量"以内的贴身接触仍参与计算（身体接触/摩擦不失效）。
    const float rangeEff = pool.Queued[i] ? (PED_NEIGHBOR_RANGE * SF_QUEUED_NEIGHBOR_SCALE) : PED_NEIGHBOR_RANGE;
    const float rangeEff2 = rangeEff * rangeEff;

    float fx = 0.0f, fy = 0.0f;
    int nNear = 0;   // 局部密度（拥堵减速用）

    // ---- 1) 行人相互作用：心理排斥（指数）+ 身体接触（法向压缩 + 切向摩擦）----
    pool.Hash.ForEachInNeighborhood(x, y, [&](int j)
    {
        if (j == i) return;
        float nx = x - pool.X[j], ny = y - pool.Y[j];
        const float d2 = nx * nx + ny * ny;
        const float rij = ri + pool.Radius[j];
        // 有效邻居范围判定：候车者用缩小后的半径；下限 = 两人半径之和 + 余量（贴身接触必须仍然生效）；
        // 上限 = SF_INTERACT_RANGE（更远时排斥力可忽略，直接跳过以省 exp）
        float rangeSq = rangeEff2;
        if (SF_INTERACT_RAD_SQ < rangeSq) rangeSq = SF_INTERACT_RAD_SQ;
        const float contactR = rij + SF_QUEUED_CONTACT_MARGIN;
        if (contactR * contactR > rangeSq) rangeSq = contactR * contactR;
        if (d2 >= rangeSq) return;

        float d;
        float ux, uy;
        if (d2 > 1e-8f)
        {
            d = sqrtf(d2);
            ux = nx / d; uy = ny / d;
        }
        else
        {
            // 完全重合（d≈0）：取一对**横向相反**的方向，保证两人被横向推开而不是同向顶住。
            // 旧做法按各自的乘客ID 独立取向（ux=(id&1)?1:-1; uy=(id&2)?0.5:-0.5）：当两人的 bit0/bit1 相同时
            // 方向**逐位完全相同**、相对力恒为 0，两人贴在一起谁也分不开（实测与"贴墙阻尼"叠加后造成永久卡死）。
            // 现改为：ux 按双方ID 大小取相反符号（iAmFirst ? +1 : −1），uy 由 (selfID+otherID) 的比特取同值
            //（对 i、j 对称）→ 两人方向关于 y 轴镜像，**横向分量严格相反**（相对横向量 ≈ 2×0.894×15.6 ≈ 28 m/s²，
            // 必然分开）；竖向分量相同、不参与分离（两者一起沿 y 漂移，无害）。
            const int otherID = pool.PID[j];
            const bool iAmFirst = (selfID < otherID);
            ux = iAmFirst ? 1.0f : -1.0f;
            uy = (((selfID + otherID) & 2) ? 0.5f : -0.5f);
            const float ul = std::sqrt(ux * ux + uy * uy);
            ux /= ul; uy /= ul;
            d = 0.0f;
        }

        const float wj = pool.Queued[j] ? SF_QUEUED_SOFT : 1.0f;
        const float wiwj = wi * wj;                               // 候车者之间最软；行走者全额
        // 候车者：**心理排斥项**乘 SF_QUEUED_REPULSE_SCALE、**接触/摩擦**乘 SF_QUEUED_CONTACT_SCALE
        //（"排队时受到的排挤力进一步减小"）；两者都再乘 wiwj（按两人候车状态软化）。
        const float qSelf = pool.Queued[i] ? 1.0f : 0.0f;
        const float repScale = wiwj * (qSelf ? SF_QUEUED_REPULSE_SCALE : 1.0f);
        // **身体接触/切向摩擦不乘 wiwj、也不额外缩放**（默认 SF_QUEUED_CONTACT_SCALE=1.0）：
        // 心理排斥可以软化（"愿意站得近"），但**身体不能互相穿插**——只要软化接触项，就会出现可见的部分重叠。
        // 接触力只在 overlap>0（真的贴到一起）时才起作用，因此不会让候车人群平时互相顶（不增加"排挤感"）。
        const float conScale = qSelf ? SF_QUEUED_CONTACT_SCALE : 1.0f;
        float mag = SF_A_PED * repScale * expf((rij - d) / SF_B_PED);   // 心理排斥（非接触亦有效；expf 精度足够）
        float tanX = 0.0f, tanY = 0.0f;
        const float overlap = rij - d;
        if (overlap > 0.0f)                                       // 身体接触（重叠）
        {
            mag += SF_BODY_K * overlap * conScale;
            const float tvx = -uy, tvy = ux;                      // 切向单位向量 t ⊥ n
            const float dvx = pool.VX[j] - pool.VX[i];
            const float dvy = pool.VY[j] - pool.VY[i];
            const float dvt = dvx * tvx + dvy * tvy;              // 相对切向速度
            const float ft = SF_BODY_KAPPA * overlap * conScale * dvt;
            tanX = ft * tvx; tanY = ft * tvy;
        }
        fx += mag * ux + tanX;
        fy += mag * uy + tanY;
        if (d < SF_CONGEST_RADIUS) ++nNear;
    });

    // ---- 2) 墙壁力：可通行域边界（门洞封堵段亦在 Walls 内）----
    // 先用墙段包围盒做廉价剔除（站台宽 12m，多数乘客距墙 > 1.5m → 仅两次比较即跳过）
    // 方向取**朝内法向**（见 SF_A_WALL 处说明：避免门洞墙角把行人困在走廊里）
    map.ForEachWallNear(y, [&](const WallSegment& w)
    {
        if (x < w.XMin - SF_WALL_RANGE || x > w.XMax + SF_WALL_RANGE) return;
        if (y < w.YMin - SF_WALL_RANGE || y > w.YMax + SF_WALL_RANGE) return;
        float wnx, wny;
        const float d = DistToWall(w, x, y, wnx, wny);   // 距离用最近点距离
        (void)wnx; (void)wny;
        if (d >= SF_WALL_RANGE) return;
        float mag = SF_A_WALL * expf((ri - d) / SF_B_WALL);
        if (mag > SF_A_WALL_MAX) mag = SF_A_WALL_MAX;
        fx += mag * w.NX;
        fy += mag * w.NY;
    });

    // ---- 3) 相对障碍（让位）：上车乘客排斥"正在下客的门洞槽位" ----
    // 触发条件：该侧门洞处于 ALIGHTING（列车处理下车），**或**该侧走廊内仍有下车乘客
    //（CorridorBusy：门洞三态已被事件层切到 BOARDING，但下车乘客还在走廊里往外走）。
    // 后者的作用就是"先下后上"：不让上车乘客在下车乘客还没走出走廊时涌入，把走廊口堵死。
    // 对**所有**上车乘客生效（含已判达的候车者）：门洞开放期间站台侧的候车人群若不退让，
    // 会以 0.22m/s 的"候车低速"持续挤进门洞（实测把下车乘客堵在走廊内整整 30s），
    // 因此这里让候车者同样受相对障碍排斥 → 人群在离门口约 1m 处站定，走廊口始终留出通道。
    if (pool.TargetType[i] == 0)
    {
        for (int side = 0; side < 2; ++side)
        {
            // 【本轮·按门计算】只有"该门还有下车乘客"或"整侧门洞处于下客态"时，该门才产生排斥；
            // 若整侧处于下客态（map.RZoneActive）则 8 个门都算，否则只看 CorridorBusy[side][k] 的门。
            float bestD = 1e30f, bnx = 0.0f, bny = 0.0f;
            bool anyBusy = false;
            for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
            {
                if (!map.RZoneActive[side] && !pool.CorridorBusy[side][k]) continue;
                anyBusy = true;
                float rnx, rny;
                const float d = DistToRect(map.SlotRect(side, k), x, y, rnx, rny);
                if (d < bestD) { bestD = d; bnx = rnx; bny = rny; }
            }
            if (!anyBusy) continue;
            if (bestD >= SF_R_RANGE) continue;
            const float mag = SF_R_A * expf((ri - bestD) / SF_R_B);
            const float vertBias = ((((unsigned)(selfID * 2654435761u)) >> 29) & 1) ? 1.0f : -1.0f;
            fx += mag * bnx * SF_R_HORIZ_GAIN;                             // 横向：弱（不硬顶门洞）
            fy += mag * (bny * SF_R_VERT_GAIN + vertBias * SF_R_RANDOM);   // 竖向：强（沿站台散开）
        }
    }

    // ---- 4) 驱动力：(v0·e − v)/τ ----
    // 【区域路径点】目标默认是最终目标（车门列车侧一层 / 出站厅），但若本 tick 算出了**区域路径点**
    // （由 PlatformMap 的区域图给出，例如"下车乘客还在门洞槽位内 → 先朝门洞开口外侧走"），
    // 则临时改用路径点：门洞这种 1m 深凹槽里，直指站台一端的最终目标方向几乎平行于墙面，
    // 横向分量过小 → 出不了门洞；先横穿出门、再恢复最终目标。
    float tgtX = pool.TX[i], tgtY = pool.TY[i];
    if (pool.HasWP[i])
    {
        tgtX = pool.WPX[i];
        tgtY = pool.WPY[i];
    }
    float dx = tgtX - x, dy = tgtY - y;
    const float dist = std::sqrt(dx * dx + dy * dy);
    float ex = 0.0f, ey = 0.0f;
    if (dist > 1e-3f) { ex = dx / dist; ey = dy / dist; }

    // 【行走时倾向靠站台中间】在**期望方向**上叠加一个朝核心区中线（x = 6.0）的横向分量后重新归一化。
    // 只改变"走哪条线"，不是额外推力（不改变能否到达目标）；越靠边越明显、距目标越近越淡出，
    // 且只对行走乘客生效（候车/排队者要站队列，不能被拉向中间）；在门洞走廊内不施加（那里必须直进直出）。
    if (!pool.Queued[i] && x >= PLATFORM_CORE_X0 && x <= PLATFORM_CORE_X1 && dist > SF_CENTER_FADE)
    {
        const float xMid = (PLATFORM_CORE_X0 + PLATFORM_CORE_X1) * 0.5f;
        const float xHalf = (PLATFORM_CORE_X1 - PLATFORM_CORE_X0) * 0.5f;
        float fade = (dist - SF_CENTER_FADE) / 4.0f;      // 4m 内线性淡出到 0
        if (fade > 1.0f) fade = 1.0f;
        const float lat = SF_CENTER_GAIN * ((xMid - x) / xHalf) * fade;
        const float ex2 = ex + lat, ey2 = ey;
        const float el = std::sqrt(ex2 * ex2 + ey2 * ey2);
        if (el > 1e-4f) { ex = ex2 / el; ey = ey2 / el; }
    }
    pool.EX[i] = ex;   // 供速度层"不撞回"限幅使用
    pool.EY[i] = ey;

    // 期望速率：个体期望速率 × 局部密度衰减（人群中自然减速）×（候车/排队）低速挪动比例
    float v0 = pool.V0[i];
    float scale = 1.0f / (1.0f + SF_CONGEST_SLOW * (float)nNear);
    if (scale < SF_CONGEST_MIN_SCALE) scale = SF_CONGEST_MIN_SCALE;
    v0 *= scale;
    if (pool.Queued[i])
        v0 *= SF_QUEUED_MOVE_SCALE;      // 只压低**期望速率**（配合 SF_QUEUED_SOFT 软化相互作用）

    // ---- 队列槽位"到位减速"（只对目标为队列槽位的候车者）----
    // 越接近自己的槽位，期望速率越小；进入 SF_QUEUE_SLOT_EPS 后归零 → 单调收敛、不冲过槽位。
    // 注意：这里只改 v0，不改阻尼项（−v/τ 仍全额），因此不会"滑行"，也不会出现弹簧式来回甩。
    // **为什么不用上面的密度衰减结果**：排队时局部密度必然高，n_near 会把 v0 压到 SF_STOP_SPEED
    // 以下（实测 0.11 m/s），随后被"排队静止"直接清零 → 人永久停在离槽位 1m 开外、队列排不直。
    // 队列槽位是一个**已知的近距离目标**，用个体期望速率的固定低比例（≈0.19~0.26 m/s）+ 到位减速
    // 即可，不再叠加密度衰减。
    if (pool.QueueTarget[i])
    {
        v0 = pool.V0[i] * SF_QUEUED_MOVE_SCALE;
        if (dist <= SF_QUEUE_SLOT_EPS)
        {
            v0 = 0.0f;
        }
        else
        {
            float arrive = dist / SF_QUEUE_ARRIVE_R;
            if (arrive > 1.0f) arrive = 1.0f;
            v0 *= arrive;
            // 保底速率必须略高于 SF_STOP_SPEED，否则人会在离槽位还有一段距离时被"排队静止"清零。
            if (v0 < SF_QUEUE_MIN_SPEED) v0 = SF_QUEUE_MIN_SPEED;
        }
    }


    // 驱动力：(v0·e − v)/τ —— 阻尼项 −v/τ 保持**全额**，这是"不滑"的关键：
    // 候车乘客被推开后以 τ=0.5s 的时间常数迅速刹住（从 1.5m/s 到静止约 0.7s / 0.5m），
    // 而不是像"整条加速度缩放"那样滑行数米。
    ax = (v0 * ex - pool.VX[i]) / SF_TAU + fx;
    ay = (v0 * ey - pool.VY[i]) / SF_TAU + fy;

    // ---- 5) 加速度限幅（数值稳定）----
    const float a2 = ax * ax + ay * ay;
    if (a2 > SF_MAX_ACCEL * SF_MAX_ACCEL)
    {
        const float k = SF_MAX_ACCEL / std::sqrt(a2);
        ax *= k; ay *= k;
    }
}
// ==================== 社会力运动更新（系统）：每 tick 对每个站台行人池执行 ====================
//   1)   清理（乘客状态离开站台移动集合 → swap-with-last 紧凑移除）+ 门负载统计 + 邻居哈希
//   1.5) 队列序号（先到先排：首次进入门洞开口面 3.5m 圆时分配一次）+ ready[]（门洞可进满 2s）计时
//   2)   **状态转移**判定（PS_WAITING -> PS_WAITING_BOARDING，只改状态）：
//          (A) 目的点=站台门旁垂直队列 → 物理上已站进队列列；
//          (B) 目的点=门洞/走廊车辆侧 → 进入以门洞开口面（走廊外）为圆心、半径 3m 的圆。
//   2.6) **入队**判定：到达门洞/走廊**车辆侧**（现有判达带 + AtDoor + 先下后上）才写入
//          StationWaitingQueues 并触发事件19；被挤出门洞者对称出队。
//   3)   社会力积分（SF_SUBSTEPS 个子步，Jacobi 式）+ 可通行域投影兜底
//   4)   下车车门容量释放（走出门洞槽位即释放，同 tick 精确）
inline void UpdateSocialForceMovement(int currentTime, Simulation& sim)
{
    // 热路径优化：每 tick 每实体多次 DebugLog（类别关闭时零开销，仅循环外判定一次）
    const bool sfLog = IsDebugLogCategoryEnabled("站台社会力");

    for (std::map<int, PedestrianPool>::iterator pIt = sim.StationPedestrianPools.begin();
         pIt != sim.StationPedestrianPools.end(); ++pIt)
    {
        const int stationID = pIt->first;
        PedestrianPool& pool = pIt->second;
        if (pool.Count == 0) continue;

        // 非 SF 站台：不做任何空间运动（乘客生命周期由事件44/45 + 固定时间完成，见 StateTransitionEvents.h）
        if (!sim.UsesStationMovement(stationID)) continue;

        PlatformMap& map = EnsureStationMap(sim.StationMaps, stationID);

        // ---- 1) 清理 + 门负载统计 + 邻居哈希 ----
        // 保留状态 = 前往候车中(PS_WAITING) / 前往离站中(PS_TO_LEAVING) /
        //            上车等待队列中(PS_WAITING_BOARDING) / 离站队列中(PS_WAITING_LEAVING)
        // 状态转移为上车中(PS_BOARDING)/离站中(PS_LEAVING)及之后 → 从站台运动中移除
        //
        // 【集中清理】把"已离开站台运动集合"的乘客**先一次性清完**（swap-with-last 紧凑回收），
        //   再统计门负载/邻居哈希、再做状态转移与积分。等价于原来的逐人清理，但保证：
        //   本 tick 的其余逻辑看到的都是"仍在站台上的人"，下标不会在后续循环里被悄悄换掉。
        const int kKeepStatus[5] = { PS_WAITING, PS_TO_LEAVING, PS_WAITING_BOARDING,
                                     PS_WAITING_LEAVING, PS_BOARDING };
        auto compactPool = [&]()
        {
            for (int i = 0; i < pool.Count; )
            {
                const int st = pool.P[i]->Status;
                bool keep = false;
                for (int q = 0; q < 5; ++q) if (st == kKeepStatus[q]) { keep = true; break; }
                if (keep) { ++i; continue; }
                // 安全网：若仍持有下车车门容量（门洞状态异常切换等导致其未走出槽位），一并释放，避免泄漏
                if (pool.P[i]->AlightDoorCondID >= 0)
                {
                    sim.ConditionValues[pool.P[i]->AlightDoorCondID] += 1;
                    pool.P[i]->AlightDoorCondID = -1;
                }
                pool.RemoveEntity(i);   // swap-with-last；被换入的实体仍在下标 i，不前进
            }
        };
        compactPool();
        pool.Hash.Clear();
        // 本刻按**门**重新统计"该门走廊内是否还有下车乘客"
        for (int s = 0; s < 2; ++s)
            for (int d = 0; d < PLATFORM_DOOR_COUNT; ++d)
            {
                pool.CorridorBusy[s][d] = 0;
                pool.DoorLoad[s][d] = 0;
                pool.AlightLoad[s][d] = 0;
            }
        for (int i = 0; i < pool.Count; )
        {
            const int st = pool.P[i]->Status;
            const bool remove = (st != PS_WAITING && st != PS_TO_LEAVING &&
                                 st != PS_WAITING_BOARDING && st != PS_WAITING_LEAVING &&
                                 st != PS_BOARDING);   // 上车中（已预约、正走向车厢侧）保留在池中
            if (remove)
            {
                // 安全网：若仍持有下车车门容量（门洞状态异常切换等导致其未走出槽位），一并释放，避免泄漏
                if (pool.P[i]->AlightDoorCondID >= 0)
                {
                    sim.ConditionValues[pool.P[i]->AlightDoorCondID] += 1;
                    pool.P[i]->AlightDoorCondID = -1;
                }
                if (sfLog)
                    DebugLog("站台社会力", "乘客ID=" + std::to_string(pool.P[i]->PassengerID) +
                             " 状态=" + std::to_string(st) + "，已从站台运动中删除（上车中/离站中）", currentTime);
                pool.RemoveEntity(i);   // swap-with-last；被换入的实体仍在下标 i，不前进
            }
            else
            {
                // 注：候车/排队标记 `Queued` **不在这里算**（见步骤 1.6）：
                //   "0.15 倍速要持续到冻结期结束"，而冻结期判据 ready[][] 依赖本循环统计出的
                //   CorridorBusy[][]，所以在 ready[][] 算完之后再统一赋值。
                // 统计"各门走廊内是否仍有**下车/离站**乘客"（供"先下后上"让行使用）：
                // 门洞三态可能已被事件层切到 BOARDING，但下车乘客还在走廊里往外走。
                // **按门统计**：用该乘客实际下车门（PlatformDoorIdx），因此 3 号门下客只让 3 号门"忙"。
                if (pool.TargetType[i] == 1)
                {
                    const int slotA = pool.P[i]->PlatformDoorIdx;
                    if (IsValidDoorSlot(slotA))
                    {
                        const int sd = SideOfDoorSlot(slotA);
                        const int kd = DoorOfDoorSlot(slotA);
                        const bool inCorr = (sd == 0) ? (pool.X[i] < PLATFORM_UP_DOOR_X1)
                                                      : (pool.X[i] > PLATFORM_DOWN_DOOR_X0);
                        if (inCorr) pool.CorridorBusy[sd][kd] = 1;
                    }
                    else
                    {
                        // 兜底：没有有效槽位时，按 x 落在哪条走廊把该侧 8 个门全部标忙（保守、绝不放过冲突）
                        if (pool.X[i] < PLATFORM_UP_DOOR_X1)
                            for (int kk = 0; kk < PLATFORM_DOOR_COUNT; ++kk) pool.CorridorBusy[0][kk] = 1;
                        if (pool.X[i] > PLATFORM_DOWN_DOOR_X0)
                            for (int kk = 0; kk < PLATFORM_DOOR_COUNT; ++kk) pool.CorridorBusy[1][kk] = 1;
                    }
                }
                // 统计各车门负载：上车乘客计入其被分配车门；下车乘客计入其实际下车车门
                const int slot = pool.P[i]->PlatformDoorIdx;
                if (IsValidDoorSlot(slot))
                {
                    if (pool.TargetType[i] == 0)
                        pool.DoorLoad[SideOfDoorSlot(slot)][DoorOfDoorSlot(slot)]++;
                    else
                        pool.AlightLoad[SideOfDoorSlot(slot)][DoorOfDoorSlot(slot)]++;
                }
                pool.Hash.Insert(i, pool.X[i], pool.Y[i]);
                ++i;
            }
        }
        if (pool.Count == 0) continue;

        // ---- 1.5) 队列序号（**先到先排**）：首次进入"目的点一定范围"时分配一次，此后不再变化 ----
        // 为什么需要：2.5(a) 原来按乘客ID 升序定队内序号，而乘客ID 在生成/入站时就已确定 →
        //   等价于"入站即分配顺序"，与谁先走到这扇门无关。改为：以**门洞开口面**（DoorAnchor，走廊外）为圆心、
        //   SF_QUEUE_ORDER_RADIUS 为半径，乘客**首次进入该圆**的时刻顺序即队序；同刻多人按（距圆心，乘客ID）定序；
        //   序号一次分配后不再变化，因此队伍不会逐 tick 重排（只在队首离开时整体前移一格）。
        {
            // 统计每个车门两侧**已在排队**的上车乘客数（状态 2/3/4）：新进 3.5m 圆的人按人少的一侧补齐。
            // 侧别在入池时已按均衡选过一次；这里只兜底（旧实体/跨 tick 遗留的 -1）。
            int sideCount[2 * PLATFORM_DOOR_COUNT][2];
            for (int s = 0; s < 2 * PLATFORM_DOOR_COUNT; ++s) { sideCount[s][0] = 0; sideCount[s][1] = 0; }
            for (int i = 0; i < pool.Count; ++i)
            {
                if (pool.TargetType[i] != 0 || pool.QueueSeq[i] < 0) continue;
                const int st = pool.P[i]->Status;
                if (st != PS_WAITING && st != PS_WAITING_BOARDING && st != PS_BOARDING) continue;
                const int slot = pool.P[i]->PlatformDoorIdx;
                if (!IsValidDoorSlot(slot)) continue;
                const int sd = QueueSideOfEntity(pool, i);
                pool.QueueSide[i] = (signed char)sd;
                ++sideCount[slot][sd];
            }

            std::vector<std::pair<float, int> > fresh;   // (距圆心平方, 池内下标)
            for (int i = 0; i < pool.Count; ++i)
            {
                if (pool.TargetType[i] != 0 || pool.QueueSeq[i] >= 0) continue;
                const int slot = pool.P[i]->PlatformDoorIdx;
                if (!IsValidDoorSlot(slot)) continue;
                const Vec2 a = map.DoorAnchor(SideOfDoorSlot(slot), DoorOfDoorSlot(slot));
                const float ddx = pool.X[i] - a.x, ddy = pool.Y[i] - a.y;
                const float d2 = ddx * ddx + ddy * ddy;
                if (d2 <= SF_QUEUE_ORDER_RADIUS * SF_QUEUE_ORDER_RADIUS)
                    fresh.push_back(std::make_pair(d2, i));
            }
            if (!fresh.empty())
            {
                std::sort(fresh.begin(), fresh.end(),
                          [&](const std::pair<float, int>& lhs, const std::pair<float, int>& rhs)
                          {
                              if (lhs.first != rhs.first) return lhs.first < rhs.first;
                              return pool.PID[lhs.second] < pool.PID[rhs.second];
                          });
                for (size_t t = 0; t < fresh.size(); ++t)
                {
                    const int idx = fresh[t].second;
                    const int slot = pool.P[idx]->PlatformDoorIdx;
                    int sd = (int)pool.QueueSide[idx];
                    if (sd < 0 || sd > 1)
                    {
                        if (sideCount[slot][0] < sideCount[slot][1]) sd = 0;
                        else if (sideCount[slot][1] < sideCount[slot][0]) sd = 1;
                        else sd = (pool.PID[idx] & 1) ? 1 : 0;
                    }
                    pool.QueueSide[idx] = (signed char)sd;
                    ++sideCount[slot][sd];
                    pool.QueueSeq[idx] = pool.NextQueueSeq++;
                }
            }
        }

        // 各门"可进"计时：该门转为可进（该侧 BOARDING 且**该门**走廊清空）的**起始刻**；目标点更新要在此基础上
        // 再等 SF_TARGET_UPDATE_DELAY（默认 2s）——ready[s][k] 即"该门可以改瞄进门洞"的判据。
        // **提前到本处计算**：步骤 2 的转移判据要用它（目的点=站台门旁队列 / 门洞车辆侧），步骤 2.5 复用同一份结果。
        // 【本轮·按门计算】冻结期只对**本次停站该门**有下车乘客的门生效（pool.StopHadAlighting[s][k]，事件26 分配
        //   下车门时置位）：无下客的门一旦该门走廊清空 ready 立即成立，不必白等 2s；有下客的门仍保留这 2s。
        bool ready[2][PLATFORM_DOOR_COUNT];
        for (int s = 0; s < 2; ++s)
        {
            const bool sideBoarding = (map.GetDoorCorridorState(s) == DOOR_CORRIDOR_BOARDING);
            for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
            {
                const bool may = sideBoarding && (pool.CorridorBusy[s][k] == 0);
                if (!may) pool.EnterableSince[s][k] = -1;
                else if (pool.EnterableSince[s][k] < 0) pool.EnterableSince[s][k] = currentTime;
                const int freezeDelay = pool.StopHadAlighting[s][k] ? (int)SF_TARGET_UPDATE_DELAY : 0;
                ready[s][k] = may && (currentTime - pool.EnterableSince[s][k] >= freezeDelay);
            }
        }

        // ---- 1.6) 候车/排队标记 Queued（子步热路径只读本标记，不再解引用 Passenger*）----
        // 放在 ready[][] 之后：**0.15 倍速要持续到"冻结期结束"（该门 ready 成立）**，而不是"走廊一清空就恢复全速"。
        //   ① Arrived（= 已写入 StationWaitingQueues，在门洞车辆侧站定）与离站队列中 → 候车低速；
        //   ② 其余上车乘客：其门还不能进、**或可进但仍在冻结期内**（仅有下客的门存在该冻结期），
        //      且位于门口候车半径 SF_WAIT_RADIUS 内 → 也按候车低速（观感=在门旁排队站定）。
        for (int i = 0; i < pool.Count; ++i)
        {
            const int st = pool.P[i]->Status;
            bool queued = (st == PS_WAITING_LEAVING);   // 离站队列中；上车侧由下面"门前候车区"补判
            if (!queued && pool.TargetType[i] == 0)
            {
                const int slot0 = pool.P[i]->PlatformDoorIdx;
                if (IsValidDoorSlot(slot0))
                {
                    const int side0 = SideOfDoorSlot(slot0);
                    const int k0 = DoorOfDoorSlot(slot0);
                    // **已在门洞/走廊内的人不按候车低速**：他们已越过"先下后上"的等待线（队列在核心区一侧），
            //   必须按走廊限速（SF_DOOR_SLOT_SPEED）继续走到车厢侧。
                    //   否则"下客正在穿过该门走廊"造成的瞬时 !ready 会把已进门洞的上车乘客压到 0.15 倍速
                    //   （实测 0.06~0.34 m/s），在门洞里爬行到列车离站 → CancelBoardingReservation 退回候车，
                    //   错过本班车（T=947 一名乘客即此情形）。
                    const bool inSlot = (side0 == 0) ? (pool.X[i] < PLATFORM_CORE_X0)
                                                     : (pool.X[i] > PLATFORM_CORE_X1);
                    if (!inSlot && !ready[side0][k0])   // 该门还不能进，或可进但仍处于"该门有下客"的冻结期
                    {
                        const Vec2 a = map.DoorAnchor(side0, k0);
                        const float ddx = pool.X[i] - a.x, ddy = pool.Y[i] - a.y;
                        if (ddx * ddx + ddy * ddy <= SF_WAIT_RADIUS * SF_WAIT_RADIUS)
                            queued = true;
                    }
                }
            }
            pool.Queued[i] = queued ? 1 : 0;
        }

        // ---- 2) 状态转移判定：PS_WAITING -> PS_WAITING_BOARDING（每 tick 一次，与子步积分无关）----
        // **转移只改状态、不入队**（入队见 2.6：必须到达门洞/走廊车辆侧）。判据按"当前目的点"分两支：
        //   (A) 目的点 = 站台门旁垂直队列（门洞还不能进：未 BOARDING / 走廊未清空 / 可进未满 2s）：
        //       乘客**物理上已站进这条队列列**即转移（列中心线 y = 门中心 ± (门宽/2 + SF_QUEUE_HEAD_GAP)，
        //       列沿 x 后退）。判据只用位置：不比自己被分配的第 idx 个槽位，也不看入站先后。
        //   (B) 目的点 = 门洞/走廊车辆侧（ready）：进入"以门洞开口面（DoorAnchor，走廊外）为圆心、
        //       半径 SF_BOARD_TRAIN_ARRIVE_R"的圆即转移。
        for (int i = 0; i < pool.Count; ++i)
        {
            const int st = pool.P[i]->Status;
            if (st != PS_WAITING && st != PS_TO_LEAVING) continue;   // 已转移（待入队/已入队）者不再判定

            bool arrived = false;
            const char* arrivedWhy = "";
            if (pool.TargetType[i] == 0)
            {
                // 侧别/门序一律取自乘客的**车门槽位**（兜底：按当前目标点反推）
                const int slot = pool.P[i]->PlatformDoorIdx;
                const int side = IsValidDoorSlot(slot) ? SideOfDoorSlot(slot)
                               : ((pool.TX[i] < PLATFORM_CORE_X0) ? 0 : 1);
                const int k = IsValidDoorSlot(slot) ? DoorOfDoorSlot(slot) : DoorIndexFromY(pool.TY[i]);

                if (!ready[side][k])
                {
                    // (A) 已排进站台门旁的垂直队列（物理条带；与第 idx 槽位无关）
                    //     队列现在是"单列 4 人 + 外侧多列（SF_QUEUE_ROW_GAP）"，判据用连续 y 范围：
                    //     从第 1 列中心到最外列中心，再各外扩 SF_QUEUE_Y_MARGIN（≈身体半径+余量）。
                    //     这样第 2/3/4 列的人也算"已排队"，不会因为站在外侧列而停在状态 2。
                    const int q = QueueSideOfEntity(pool, i);
                    const float off = PLATFORM_DOOR_WIDTH * 0.5f + SF_QUEUE_HEAD_GAP;      // 1.35
                    const float baseY = DoorCenterY(k) + ((q == 0) ? -off : off);
                    const float dir = (q == 0) ? -1.0f : 1.0f;
                    const float farY = baseY + dir * (float)(SF_QUEUE_MAX_ROWS - 1) * SF_QUEUE_ROW_GAP;
                    const float yMin = std::min(baseY, farY) - SF_QUEUE_Y_MARGIN;
                    const float yMax = std::max(baseY, farY) + SF_QUEUE_Y_MARGIN;
                    const float dep = (side == 0) ? (pool.X[i] - PLATFORM_CORE_X0)
                                                  : (PLATFORM_CORE_X1 - pool.X[i]);
                    const float depMin = SF_QUEUE_LANE_X - SF_QUEUE_COL_HEAD_GAP;          // 0.20
                    const int maxRowIdx = std::min(SF_QUEUE_ROW_SPLIT - 1, SF_QUEUE_MAX_LEN - 1);
                    const float depMax = SF_QUEUE_LANE_X
                                       + (float)maxRowIdx * SF_QUEUE_SPACING
                                       + SF_QUEUE_COL_HALF;
                    const bool inY = (pool.Y[i] >= yMin) && (pool.Y[i] <= yMax);
                    arrived = inY && (dep >= depMin) && (dep <= depMax);
                    arrivedWhy = "站台门旁垂直队列";
                }
                else
                {
                    // (B) 进入门洞开口面外 3m 圆（圆心在走廊外）
                    const Vec2 a = map.DoorAnchor(side, k);
                    const float ddx = pool.X[i] - a.x, ddy = pool.Y[i] - a.y;
                    arrived = (ddx * ddx + ddy * ddy) <=
                              (SF_BOARD_TRAIN_ARRIVE_R * SF_BOARD_TRAIN_ARRIVE_R);
                    arrivedWhy = "门洞3m圆(目的点=走廊车辆侧)";
                }
            }
            else
            {
                // 下车：落入**任一端**进出站厅即到达（不变）
                arrived = map.ZoneExitTop.Contains(pool.X[i], pool.Y[i]) ||
                          map.ZoneExitBottom.Contains(pool.X[i], pool.Y[i]);
                arrivedWhy = "出站判定区";
            }

            if (arrived)
            {
                // 只做状态转移（事件44/45），**不置 Arrived/Queued**：乘客保持正常速度继续走向门洞车辆侧，
                // 到达车辆侧后由 2.6 入队（Arrived=1 + 写入 StationWaitingQueues），那时才按候车低速站定。
                FinishPlatformMovement(currentTime, sim, *pool.P[i]);
                if (sfLog)
                    DebugLog("站台社会力", "乘客ID=" + std::to_string(pool.P[i]->PassengerID) +
                             " 到达状态转移判定区（" + arrivedWhy + "）位置=(" +
                             std::to_string(pool.X[i]) + "," + std::to_string(pool.Y[i]) +
                             ") 状态=" + std::to_string(st), currentTime);
            }
        }

        // ---- 2.6) 入队判定：到达门洞/走廊**车辆侧**后才写入 StationWaitingQueues（= 可上车资格）----
        // 判据沿用既有"到达判定"（一字不改）：本门洞 2m 开口内 + 到列车侧一层
//   （左 x ≤ 1.30 / 右 x ≥ 10.70，或用 AtDoor 记忆兜住"到过又被挤开"）
        //   + 先下后上（门洞 BOARDING 且该侧走廊内已无下车乘客）。
        // 反向一条（对称）：已入队者被挤出门洞（列车离站/门洞封堵把人投影回核心区）→ 出队并复位标记，
        //   保证"在 StationWaitingQueues 里 ⇒ 人确实在门洞车辆侧"，也保证下一班车必须重新走进门洞。
        for (int i = 0; i < pool.Count; ++i)
        {
            if (pool.TargetType[i] != 0) continue;
            if (pool.P[i]->Status != PS_BOARDING) continue;   // 仅处理"已预约上车"的乘客
            const int slot = pool.P[i]->PlatformDoorIdx;
            if (!IsValidDoorSlot(slot)) continue;
            const int side = SideOfDoorSlot(slot);
            const int k = DoorOfDoorSlot(slot);
            const Rect& slotRect = map.SlotRect(side, k);
            const bool inBand = (pool.Y[i] >= slotRect.Y0 - SF_BOARD_BAND_TOL &&
                                 pool.Y[i] <= slotRect.Y1 + SF_BOARD_BAND_TOL);
            const bool atTrainSide = (side == 0) ? (pool.X[i] <= PLATFORM_CORE_X0 - SF_BOARD_DONE_GAP)
                                                 : (pool.X[i] >= PLATFORM_CORE_X1 + SF_BOARD_DONE_GAP);
            if (!inBand || !atTrainSide) continue;

            Passenger& p = *pool.P[i];
            std::map<int, Train>::iterator tIt = sim.Trains.find(p.TrainID);
            if (tIt == sim.Trains.end() || tIt->second.Status != TRAIN_AT_STATION ||
                tIt->second.CurrentStationID != stationID ||
                currentTime >= tIt->second.DepartTime)
            {
                CancelBoardingReservation(sim, pool, i, currentTime, "到达车厢侧但列车已到离站时刻");
                continue;
            }

            // 4→5：直接完成上车（不创建事件44/45，不判车门）
            if (!TryPassengerTransition(p, PS_BOARDING, PS_IN_TRANSIT, currentTime, "车厢侧完成上车"))
                continue;
            p.RecordBoardEnd(currentTime);
            RemoveFromWaitTimeout(sim, p);
            sim.TrainAlightingRecords[p.TrainID][p.DestinationStationID].push_back(p.PassengerID);
            sim.ConditionValues[GetPlatformCapacityCond(stationID)] += 1;   // 离开站台（本站台容量释放）
            if (sfLog)
                DebugLog("站台社会力", "乘客ID=" + std::to_string(p.PassengerID) +
                         " 到达车厢侧 → 完成上车（状态: 上车中 -> 列车中）位置=(" +
                         std::to_string(pool.X[i]) + "," + std::to_string(pool.Y[i]) + ")", currentTime);
            if (IsDebugLogCategoryEnabled("站台乘客"))
                DebugLog("站台乘客", "4→5 完成上车 " + SfPassengerTrace(pool, i) +
                         " 目的站=" + std::to_string(p.DestinationStationID), currentTime);
        }
        // ---- 2.5) 车门两侧排队 + 区域路径点（每 tick 一次）----
        // 注：ready[2][8]（含 SF_TARGET_UPDATE_DELAY 的"可进满 2s"计时）已上移到步骤 1.5 之后统一计算，
        //     步骤 2（状态转移判据）与本步共用同一份结果；**按门计算**（ready[side][k]）。

        // (a) 队列槽位分配：把"还不到改瞄时机（ready=假）"的上车乘客按（车门槽位, 队列侧）分组，
        //     **按先到先排的队列序号（QueueSeq）稳定排序**，得到每人的队内序号 idx
        //     （队首先动；队首上车后其余人整体前移一格）。
        //     这样门洞两侧各形成一条**沿站台方向排开的队列**，而不是门前的一团人。
        //     旧口径按"乘客ID 升序"——PID 在生成/入站时即定，等价于"入站即分配顺序"，已废弃（用户要求先到排靠前）。
        struct QueueOrderKey { int Bump; int Seq; float Dist2; int PID; };
        QueueOrderKey qOrd[2 * PLATFORM_DOOR_COUNT][2][SF_QUEUE_GROUP_MAX];
        int qCnt[2 * PLATFORM_DOOR_COUNT][2];
        for (int g = 0; g < 2 * PLATFORM_DOOR_COUNT; ++g) { qCnt[g][0] = 0; qCnt[g][1] = 0; }
        for (int i = 0; i < pool.Count; ++i)
        {
            if (pool.TargetType[i] != 0) continue;
            const int stq = pool.P[i]->Status;
            // 仅"仍在队列区域内"的乘客占槽位：上车中(4)也保留槽位（补位要等其完成 4→5 后才发生），
            // 已进入列车(5)及以后不占槽位。
            if (stq != PS_WAITING && stq != PS_WAITING_BOARDING && stq != PS_BOARDING) continue;
            if (pool.QueueSeq[i] < 0) continue;            // 尚未进入队列区域
            const int slot = pool.P[i]->PlatformDoorIdx;
            if (!IsValidDoorSlot(slot)) continue;
            const int side = SideOfDoorSlot(slot);
            const int k = DoorOfDoorSlot(slot);
            const int q = QueueSideOfEntity(pool, i);
            // **只让"人已经在队列区域内"的人占槽位**：还没走到门口（纵深过大）或在别的 y 位置的人
            // 不预先占住第 2/3 列的座位，否则会出现"第 1 列空着、某人单独站在第 4 列"的空洞。
            const float off = PLATFORM_DOOR_WIDTH * 0.5f + SF_QUEUE_HEAD_GAP;
            const float baseY = DoorCenterY(k) + ((q == 0) ? -off : off);
            const float dir = (q == 0) ? -1.0f : 1.0f;
            const float farY = baseY + dir * (float)(SF_QUEUE_MAX_ROWS - 1) * SF_QUEUE_ROW_GAP;
            const float yMin = std::min(baseY, farY) - SF_QUEUE_Y_MARGIN;
            const float yMax = std::max(baseY, farY) + SF_QUEUE_Y_MARGIN;
            const float dep = (side == 0) ? (pool.X[i] - PLATFORM_CORE_X0)
                                          : (PLATFORM_CORE_X1 - pool.X[i]);
            const int maxRowIdx = std::min(SF_QUEUE_ROW_SPLIT - 1, SF_QUEUE_MAX_LEN - 1);
            const float depMax = SF_QUEUE_LANE_X + (float)maxRowIdx * SF_QUEUE_SPACING + SF_QUEUE_COL_HALF;
            if (dep < -0.05f || dep > depMax + 0.30f) continue;
            if (pool.Y[i] < yMin || pool.Y[i] > yMax) continue;
            int& n = qCnt[slot][q];
            if (n >= SF_QUEUE_GROUP_MAX) continue;        // 队列过长：超出者不再分配槽位（仍在门口候车）
            QueueOrderKey key;
            key.Bump  = (i < (int)pool.QueueBump.size()) ? pool.QueueBump[i] : 0;
            key.Seq   = pool.QueueSeq[i];
            key.PID   = pool.PID[i];
            const Vec2 anchorA = map.DoorAnchor(side, DoorOfDoorSlot(slot));
            const float adx = pool.X[i] - anchorA.x, ady = pool.Y[i] - anchorA.y;
            key.Dist2 = adx * adx + ady * ady;
            // 插入排序：回退插队者(Bump 大)优先；再按队列序号、距离、乘客ID
            int pos = n;
            while (pos > 0)
            {
                const QueueOrderKey& prev = qOrd[slot][q][pos - 1];
                const bool prevGreater = (prev.Bump != key.Bump) ? (prev.Bump < key.Bump)
                                       : (prev.Seq != key.Seq) ? (prev.Seq > key.Seq)
                                       : (prev.Dist2 != key.Dist2) ? (prev.Dist2 > key.Dist2)
                                       : (prev.PID > key.PID);
                if (!prevGreater) break;
                qOrd[slot][q][pos] = prev;
                --pos;
            }
            qOrd[slot][q][pos] = key;
            ++n;
        }

        // (b) 区域路径点 / 队列槽位：给出"下一步朝哪个点走"。
        //     候车者（还不能进洞）以**队列槽位**为目标；其余情形用 PlatformMap 区域图给出的路径点
        //    （门洞是非凸的狭窄区，必须走门洞开口）；核心区/两端厅之间仍直线直达、不绕路。

        for (int i = 0; i < pool.Count; ++i)
        {
            const unsigned char prevHasWP = pool.HasWP[i];   // 上一 tick 的目标点（门洞内让行要沿用）
            pool.HasWP[i] = 0;
            pool.QueueTarget[i] = 0;                        // 本刻目标默认不是队列槽位

            // (b0) 【已在**门洞走廊内**的人：下车处理完毕 + 门洞可进满 SF_TARGET_UPDATE_DELAY 之前，不改瞄】
            // 该门尚不可进时，已经进入门洞/走廊（x 越过核心区边界）的人沿用上一刻目标，避免被重新
            // 指派回门外的队列槽位（那会把人从门洞里硬拽出来）。**核心区内的候车者不冻结**：
            // 他们的目标必须每 tick 按队列名次重算，否则队首离开后整队人仍盯着最初的队首槽位，
            // 全部挤在门口排成"平行墙面的一排"，而不是沿 x 后退的垂直队列（本次修复的关键）。
            if (pool.TargetType[i] == 0 && prevHasWP)
            {
                const int slotA = pool.P[i]->PlatformDoorIdx;
                if (IsValidDoorSlot(slotA))
                {
                    const int sideA = SideOfDoorSlot(slotA);
                    const int kA = DoorOfDoorSlot(slotA);
                    const Vec2 anchor = map.DoorAnchor(sideA, kA);
                    const float adx = pool.X[i] - anchor.x, ady = pool.Y[i] - anchor.y;
                    const bool nearDoor = (adx * adx + ady * ady) <= SF_WAIT_RADIUS * SF_WAIT_RADIUS;
                    const bool inCorridor = (sideA == 0) ? (pool.X[i] < PLATFORM_CORE_X0)
                                                         : (pool.X[i] > PLATFORM_CORE_X1);
                    if (!ready[sideA][kA] && nearDoor && inCorridor)
                    {
                        pool.HasWP[i] = 1;   // 沿用既有目标点（WPX/WPY 未改动，不重排队列、不切门洞目标）
                        continue;
                    }
                }
            }

            // (b1) 候车队列槽位（车门两侧各一队）/ 可进满 2s 后把目标点换回车门
            if (pool.TargetType[i] == 0)
            {
                const int slot = pool.P[i]->PlatformDoorIdx;
                if (IsValidDoorSlot(slot))
                {
                    const int side = SideOfDoorSlot(slot);
                    const int k = DoorOfDoorSlot(slot);
                    bool canEnter = ready[side][k];

                    // 【3→4 判定】ready 且条件满足（列车在站/方向匹配/运行/该车厢容量>0）
                    //   成功才迁移并把目标点改为车厢侧；失败则目标点保持队列槽位（补位后再判）
                    if (canEnter && pool.P[i]->Status == PS_WAITING_BOARDING)
                    {
                        const Passenger& pc = *pool.P[i];
                        const int dir = (pc.DestinationStationID > pc.CurrentStationID) ? 1 : -1;
                        const int trainID = FindStationTrainForDirection(sim, stationID, dir);
                        bool promoted = false;
                        // 列车须仍在站且尚未到计划离站时刻；离站当刻不再新预约上车
                        std::map<int, Train>::iterator tIt =
                            (trainID >= 0) ? sim.Trains.find(trainID) : sim.Trains.end();
                        const bool trainReady = (trainID >= 0 && tIt != sim.Trains.end() &&
                                                 tIt->second.Status == TRAIN_AT_STATION &&
                                                 tIt->second.CurrentStationID == stationID &&
                                                 currentTime < tIt->second.DepartTime);
                        if (trainReady &&
                            sim.ConditionValues[COND_TRAIN_OPERATIONAL] == 1)
                        {
                            const int car = CarIndexOfPassengerSlot(pool.P[i]->PlatformDoorIdx,
                                                                    pool.P[i]->PassengerID);
                            const int capID = GetCarCapacityCond(trainID, car);
                            if (sim.ConditionValues[capID] > 0)
                            {
                                sim.ConditionValues[capID] -= 1;          // 预约车厢座位（即时）
                                pool.P[i]->TrainID = trainID;
                                if (TryPassengerTransition(*pool.P[i], PS_WAITING_BOARDING, PS_BOARDING,
                                                           currentTime, "目的点改车厢侧"))
                                {
                                    pool.P[i]->RecordBoard(currentTime);
                                    promoted = true;
                                    if (IsDebugLogCategoryEnabled("站台乘客"))
                                        DebugLog("站台乘客", "3→4 预约上车成功 " + SfPassengerTrace(pool, i) +
                                                 " 车厢=" + std::to_string(car) +
                                                 " 余位=" + std::to_string(sim.ConditionValues[capID]),
                                                 currentTime);
                                }
                                else
                                {
                                    sim.ConditionValues[capID] += 1;      // 迁移失败回滚
                                }
                            }
                        }
                        canEnter = promoted;
                    }
                    else if (pool.P[i]->Status == PS_BOARDING)
                    {
                        // 已预约：列车仍须在站，否则退还容量并退回等待队列；
                        // 在站则继续走向车厢侧（不再受 ready 影响——预约已成立）
                        std::map<int, Train>::iterator tIt = sim.Trains.find(pool.P[i]->TrainID);
                        if (tIt == sim.Trains.end() || tIt->second.Status != TRAIN_AT_STATION ||
                            tIt->second.CurrentStationID != stationID)
                        {
                            CancelBoardingReservation(sim, pool, i, currentTime, "列车已离站");
                            canEnter = false;
                        }
                        else
                        {
                            canEnter = true;
                        }
                    }

                    if (canEnter)
                    {
                        // 【可进满 SF_TARGET_UPDATE_DELAY 后再更新目标点】入池时若因下客/缓冲期而先给的是
                        // "门洞两侧候车位"，此刻才把最终目标换成车门（列车侧一层）——只换一次。
                        // **双列并行进洞**：门洞两侧的两条队列各走门洞的一半（y = 门中心 ± 门宽/4），
                        //   两列可以同时跨过开口；若都瞄准门中心，会退化成一列、同门上客又回到 ~1 人/s。
                        const Vec2 dt = map.DoorTarget(side, k);
                        const int qs = QueueSideOfEntity(pool, i);
                        const float laneOff = PLATFORM_DOOR_WIDTH * 0.25f;
                        const float ty = dt.y + ((qs == 0) ? -laneOff : laneOff);
                        if (pool.TX[i] != dt.x || pool.TY[i] != ty) { pool.TX[i] = dt.x; pool.TY[i] = ty; }
                    }
                    else
                    {
                        // 【车门两侧排队：单列 4 人，多出的在门洞外侧再加列】
                        // 队内序号 idx 决定"沿 x 方向（垂直门面、朝站台中心）后退多远"；
                        // 每 SF_QUEUE_ROW_SPLIT(4) 人换一列，列在 y 方向**向远离门中心的一侧**外移
                        // SF_QUEUE_ROW_GAP(0.80m)。第 0 列 y = 门中心 ±1.35m，第 1 列 ±2.15m，第 2 列 ±2.95m…
                        const int q = QueueSideOfEntity(pool, i);
                        int idx = 0;
                        bool foundSlot = false;
                        for (int t = 0; t < qCnt[slot][q]; ++t)
                            if (qOrd[slot][q][t].PID == pool.PID[i]) { idx = t; foundSlot = true; break; }
                        // 有 QueueSeq 但不在 qOrd 里（人还没走进队列区域，或队列人数超过统计上限）→ 排到当前队尾；
                        // 没有 QueueSeq（还没走到门洞 3.5m 圆内）→ 仍以队首为目标，先走到门口。
                        if (!foundSlot && pool.QueueSeq[i] >= 0) idx = qCnt[slot][q];
                        if (idx > SF_QUEUE_MAX_LEN) idx = SF_QUEUE_MAX_LEN;    // 队列过长：最远处的人共用一个槽位
                        const int maxRow = SF_QUEUE_MAX_ROWS - 1;
                        int row = idx / SF_QUEUE_ROW_SPLIT;
                        if (row > maxRow) row = maxRow;
                        const int rowIdx = idx - row * SF_QUEUE_ROW_SPLIT;
                        const float lane = SF_QUEUE_LANE_X + (float)rowIdx * SF_QUEUE_SPACING;   // 沿 x 后退（垂直车门）
                        const float sideOff = PLATFORM_DOOR_WIDTH * 0.5f + SF_QUEUE_HEAD_GAP + (float)row * SF_QUEUE_ROW_GAP;
                        pool.WPX[i] = (side == 0) ? (PLATFORM_CORE_X0 + lane) : (PLATFORM_CORE_X1 - lane);
                        pool.WPY[i] = DoorCenterY(k) + ((q == 0) ? -sideOff : sideOff);
                        pool.HasWP[i] = 1;
                        // 只有**已经进入门口队列区**（与 QueueSeq 同口径的 3.5m 圆）的人才启用"到位减速"。
                        // 还在站台另一端走向这扇门的人仍按正常步速走（否则从 20m 外就开始 0.2m/s 爬行，
                        // 会把平均等待时间显著拉长）；进入 3.5m 圆后才放慢、对号入座。
                        {
                            const Vec2 a = map.DoorAnchor(side, k);
                            const float adx = pool.X[i] - a.x, ady = pool.Y[i] - a.y;
                            pool.QueueTarget[i] =
                                (adx * adx + ady * ady <= SF_QUEUE_ORDER_RADIUS * SF_QUEUE_ORDER_RADIUS) ? 1 : 0;
                        }
                        continue;                                     // 队列槽位优先于区域路径点
                    }
                }

            }
            // (b2) 区域路径点
            const int z = map.ZoneAt(pool.X[i], pool.Y[i]);
            if (z < 0) continue;

            int gz = -1;                                  // 目标区域
            if (pool.TargetType[i] == 0)
            {
                const int slot = pool.P[i]->PlatformDoorIdx;
                if (IsValidDoorSlot(slot))
                    gz = map.DoorSlotZone(SideOfDoorSlot(slot), DoorOfDoorSlot(slot));
            }
            else
            {
                gz = map.ExitZoneIndex(pool.TY[i] < PLATFORM_LENGTH * 0.5f);
            }
            if (gz < 0) continue;

            // 【路径点推进】上一刻的路径点已到达 / 被堵在附近 → 从"下一跳区域"继续取路径点，
            // 避免在区域边界（单点漏斗）上被位置级去重叠来回顶（见 SF_WP_* 常量注释）。
            int zPath = z;
            if (prevHasWP)
            {
                const float pwdx = pool.X[i] - pool.WPX[i], pwdy = pool.Y[i] - pool.WPY[i];
                const float pd2 = pwdx * pwdx + pwdy * pwdy;
                const float v2 = pool.VX[i] * pool.VX[i] + pool.VY[i] * pool.VY[i];
                const bool reached = (pd2 <= SF_WP_REACHED * SF_WP_REACHED);
                const bool stuck = (pd2 <= SF_WP_STUCK_DIST * SF_WP_STUCK_DIST) &&
                                   (v2 <= SF_WP_STUCK_SPEED * SF_WP_STUCK_SPEED);
                if (reached || stuck)
                {
                    const int next = map.ZoneNextHop(z, gz);
                    if (next >= 0) zPath = next;
                }
            }
            Vec2 wp;
            if (map.WaypointToward(zPath, gz, wp))
            {
                pool.WPX[i] = wp.x;
                pool.WPY[i] = wp.y;
                pool.HasWP[i] = 1;
            }
        }

        // 【集中清理（第二遍）】4→5 完成上车的乘客在同一 tick 内立刻移出池：
        //   否则要等下一 tick 的步骤 1 才清理，门洞面多占 1s —— 这正是"同门 1s 只能上 1 人"的另一半原因。
        compactPool();

        // compactPool();   // A/B 测试：暂时关闭
        for (int sub = 0; sub < SF_SUBSTEPS; ++sub)
        {
            pool.Hash.Clear();
            for (int i = 0; i < pool.Count; ++i)
                pool.Hash.Insert(i, pool.X[i], pool.Y[i]);

            for (int i = 0; i < pool.Count; ++i)
                ComputePedestrianAccel(pool, map, i, pool.AX[i], pool.AY[i]);

            for (int i = 0; i < pool.Count; ++i)
            {
                // 速度积分 + 限幅
                float vx = pool.VX[i] + pool.AX[i] * SF_DT;
                float vy = pool.VY[i] + pool.AY[i] * SF_DT;
                const float v2 = vx * vx + vy * vy;
                if (v2 > SF_MAX_SPEED * SF_MAX_SPEED)
                {
                    const float k = SF_MAX_SPEED / std::sqrt(v2);
                    vx *= k; vy *= k;
                }
                // 门洞走廊内限速（见 SF_DOOR_SLOT_SPEED）：避免在 1m 深的门洞里被撞来撞去
                if ((pool.X[i] < PLATFORM_CORE_X0 || pool.X[i] > PLATFORM_CORE_X1) &&
                    vx * vx + vy * vy > SF_DOOR_SLOT_SPEED * SF_DOOR_SLOT_SPEED)
                {
                    const float k = SF_DOOR_SLOT_SPEED / std::sqrt(vx * vx + vy * vy);
                    vx *= k; vy *= k;
                }
                // 候选位置（先按当前速度算出，供"贴墙阻尼"判断是否已贴近墙面）
                float nx = pool.X[i] + vx * SF_DT;
                float ny = pool.Y[i] + vy * SF_DT;

                // 贴墙速度阻尼：靠近墙时消去"朝墙"的速度分量（切向保留）→ 停住/沿墙滑行，不弹墙。
                // 为什么需要：Δt=1/3 s 的粗时间步下，指数墙壁力会把行人"弹"成来回振荡（实测下车乘客被
                // 永久困在门洞里）。方向取**朝内法向**，避免门洞墙角把向外走的人拦回去。
                // 判据必须用**当前位置**（不是候选位置）：用候选位置会把人"提前"挡住——只要一步的位移
                // 越过阻尼带速度就被清零，于是永远停在带外（实测上车目标设在列车侧 0.30m 时，乘客卡在
                // 离外墙 0.46m 处、差 0.01m 到不了车门，整条上车流水线停摆）。用当前位置则允许他走到
                // 阻尼带边缘（≈0.3m）再被消去朝墙分量，正好停在车门口。
                map.ForEachWallNear(pool.Y[i], [&](const WallSegment& w)
                {
                    if (pool.X[i] < w.XMin - SF_WALL_DAMP_RANGE || pool.X[i] > w.XMax + SF_WALL_DAMP_RANGE) return;
                    if (pool.Y[i] < w.YMin - SF_WALL_DAMP_RANGE || pool.Y[i] > w.YMax + SF_WALL_DAMP_RANGE) return;
                    float wnx, wny;
                    const float d = DistToWall(w, pool.X[i], pool.Y[i], wnx, wny);
                    (void)wnx; (void)wny;
                    if (d >= SF_WALL_DAMP_RANGE) return;
                    const float vn = vx * w.NX + vy * w.NY;    // 朝内法向为正 → vn<0 即"朝墙"
                    if (vn < 0.0f) { vx -= vn * w.NX; vy -= vn * w.NY; }
                });
                pool.VX[i] = vx;
                pool.VY[i] = vy;

                // "不撞回"：被墙或别人挡住时应当**停住**，而不是被排斥力弹回去。
                // 做法：把"逆着期望运动方向"的速度分量限幅在 SF_REBOUND_MAX 以内（横向分量不动 →
                // 仍可被侧向挤开、仍可绕行）。为什么需要：指数排斥 + 身体接触弹簧在粗时间步下会把
                // 迎面而来的行人"弹"回去（看起来像撞墙/撞人反弹）；真实行人只会停下或侧身。
                {
                    const float ex = pool.EX[i], ey = pool.EY[i];
                    if (ex != 0.0f || ey != 0.0f)
                    {
                        const float vAlong = vx * ex + vy * ey;
                        if (vAlong < -SF_REBOUND_MAX)
                        {
                            const float fix = vAlong + SF_REBOUND_MAX;   // <0
                            vx -= fix * ex;
                            vy -= fix * ey;
                        }
                    }
                }

                // "排队静止"：速度低于 SF_STOP_SPEED 时视为静止（清零）。
                // 目的：候车/排队人群在门前被彼此与墙抵住时净加速度接近 0，但残余微速度会让整片人群
                // 持续"蠕动/抖动"；低于阈值直接判定不动，画面与统计上都更接近"站定排队"。
                // **例外：正在走向自己队列槽位的人不套用该阈值**——他们用"到位减速"（v0 随距离衰减 + 槽位
                //   死区）收敛；若也用 0.15m/s 阈值，从静止起步的第一个子步速度只有 0.666×v0（≈0.11m/s），
                //   还没加速到阈值就被清零 → 永远停在离槽位 0.3~1m 的地方（这正是队列排不直的直接原因）。
                if (!pool.QueueTarget[i] &&
                    vx * vx + vy * vy < SF_STOP_SPEED * SF_STOP_SPEED) { vx = 0.0f; vy = 0.0f; }
                pool.VX[i] = vx;
                pool.VY[i] = vy;

                // 阻尼/限幅后按最终速度重算位移（被消去的分量不应再产生位移）
                nx = pool.X[i] + vx * SF_DT;
                ny = pool.Y[i] + vy * SF_DT;

                // 硬约束兜底：落在可通行域之外（穿墙/门洞在乘客仍在槽位内时关闭）→ 连续投影回域内，
                // 并消去"继续朝域外"的法向速度分量（保留切向 → 沿墙滑行，不粘墙、不抖动）。
                if (!map.IsWalkable(nx, ny))
                {
                    const float ox = nx, oy = ny;
                    map.ProjectToWalkable(nx, ny);
                    float ux = nx - ox, uy = ny - oy;   // 由域外指向域内
                    const float ul = std::sqrt(ux * ux + uy * uy);
                    if (ul > 1e-4f)
                    {
                        ux /= ul; uy /= ul;
                        const float vn = pool.VX[i] * ux + pool.VY[i] * uy;
                        if (vn < 0.0f)
                        {
                            pool.VX[i] -= vn * ux;
                            pool.VY[i] -= vn * uy;
                        }
                    }
                }
                // 【先下后上·硬约束】上车乘客在"门洞开着但仍有下车客流"时**退到让行站距之外**；
                // 门洞封堵时只挡在开口外（门前排队）。为什么必须做成硬约束（而不是只靠相对障碍力）：
                // 门洞只有 1m 深，若上车人群挤在门口，下车乘客出不来 → 走廊一直占用 → 上车判达
                // （要求走廊清空）永不成立 → **整条上车流水线死锁**（实测已离站 5114/36783、弃乘 34689）。
                // 注：只在"从核心区一侧接近"时夹（`pool.X[i]` 已在核心区），否则会误伤换乘乘客
                //     （他从对面走廊的列车侧起步，需要先走出那个门洞）。
                if (pool.TargetType[i] == 0)
                {
                    const int slot = pool.P[i]->PlatformDoorIdx;
                    const int side = IsValidDoorSlot(slot) ? SideOfDoorSlot(slot)
                                   : ((pool.TX[i] < PLATFORM_CORE_X0) ? 0 : 1);
                    const int kDoor = IsValidDoorSlot(slot) ? DoorOfDoorSlot(slot)
                                   : DoorIndexFromY(pool.Y[i]);
                    const int st = map.GetDoorCorridorState(side);
                    // 【按门】该门走廊已清空才算"可进"：别的门下客不影响本门乘客进洞
                    const bool mayEnter = (st == DOOR_CORRIDOR_BOARDING) && !pool.CorridorBusy[side][kDoor];
                    if (!mayEnter)
                    {
                        // 门洞开着（下客中 / 走廊未清空）→ 站距 = 核心区边界 + 让行站距；封堵 → 站距 = 边界
                        float standoff = (side == 0) ? PLATFORM_CORE_X0 : PLATFORM_CORE_X1;
                        if (st != DOOR_CORRIDOR_BLOCKED)
                            standoff = (side == 0) ? (PLATFORM_CORE_X0 + SF_YIELD_STANDOFF)
                                                   : (PLATFORM_CORE_X1 - SF_YIELD_STANDOFF);
                        if (side == 0 && pool.X[i] >= standoff - 1e-4f && nx < standoff)
                        {
                            nx = standoff;
                            if (vx < 0.0f) vx = 0.0f;
                        }
                        else if (side == 1 && pool.X[i] <= standoff + 1e-4f && nx > standoff)
                        {
                            nx = standoff;
                            if (vx > 0.0f) vx = 0.0f;
                        }
                    }
                }

                pool.VX[i] = vx;
                pool.VY[i] = vy;
                pool.X[i] = nx;
                pool.Y[i] = ny;

                // 记录"本刻是否到过车门列车侧"（上车乘客）：供下一 tick 的到达判定使用。
                // 用置位记忆而不是瞬时判定：门洞只有 1m 深，拥挤时行人会被挤得来回移动，
                // 瞬时位置可能恰好落在阈值之外 → "明明到过车门口却判不了达"。
                if (pool.TargetType[i] == 0 && !pool.AtDoor[i])
                {
                    const int slotI = pool.P[i]->PlatformDoorIdx;
                    if (IsValidDoorSlot(slotI))
                    {
                        const int sideI = SideOfDoorSlot(slotI);
                        const int kI = DoorOfDoorSlot(slotI);
                        const Rect& srI = map.SlotRect(sideI, kI);
                        const bool deepI = (sideI == 0) ? (nx <= PLATFORM_CORE_X0 - SF_BOARD_DONE_GAP)
                                                 : (nx >= PLATFORM_CORE_X1 + SF_BOARD_DONE_GAP);
                        if (deepI && ny >= srI.Y0 - SF_BOARD_BAND_TOL && ny <= srI.Y1 + SF_BOARD_BAND_TOL)
                            pool.AtDoor[i] = 1;
                    }
                }
            }
        }

        // ---- 3.5) 位置级去重叠（每 tick 一次；见 SF_SEPARATION_MAX 处说明）----
        // 重建邻居哈希（子步内最后一次重建是在位移之前，这里要按**当前位置**查对），
        // 然后对每一对重叠的乘客做对称分离（各让一半），单次限幅、并夹回可通行域。
        if (pool.Count > 1)
        {
            pool.Hash.Clear();
            for (int i = 0; i < pool.Count; ++i) pool.Hash.Insert(i, pool.X[i], pool.Y[i]);
            for (int i = 0; i < pool.Count; ++i)
            {
                pool.Hash.ForEachInNeighborhood(pool.X[i], pool.Y[i], [&](int j)
                {
                    if (j <= i) return;                                   // 每对只处理一次
                    float nx = pool.X[i] - pool.X[j], ny = pool.Y[i] - pool.Y[j];
                    const float rr = pool.Radius[i] + pool.Radius[j];
                    const float d2 = nx * nx + ny * ny;
                    if (d2 >= rr * rr) return;                            // 不重叠 → 跳过
                    float d = sqrtf(d2), ux, uy;
                    if (d > 1e-4f) { ux = nx / d; uy = ny / d; }
                    else                                            // 完全重合：按乘客ID 定一对相反方向
                    {
                        const bool first = (pool.PID[i] < pool.PID[j]);
                        ux = first ? 1.0f : -1.0f; uy = 0.0f; d = 0.0f;
                    }
                    float push = (rr - d) * 0.5f;
                    if (push > SF_SEPARATION_MAX) push = SF_SEPARATION_MAX;
                    float ax = pool.X[i] + ux * push, ay = pool.Y[i] + uy * push;
                    float bx = pool.X[j] - ux * push, by = pool.Y[j] - uy * push;
                    if (map.IsWalkable(ax, ay)) { pool.X[i] = ax; pool.Y[i] = ay; }
                    else map.ProjectToWalkable(pool.X[i], pool.Y[i]);
                    if (map.IsWalkable(bx, by)) { pool.X[j] = bx; pool.Y[j] = by; }
                    else map.ProjectToWalkable(pool.X[j], pool.Y[j]);
                });
            }
        }

        // ---- 4) 下车车门容量释放（走出门洞槽位即释放，取代"固定 1s 释放"）----
        // 占用的条件ID 在事件26 选择下车门时写入 passenger.AlightDoorCondID。
        for (int i = 0; i < pool.Count; ++i)
        {
            if (pool.P[i]->AlightDoorCondID < 0)
            {
                // 无占用 = 正常情况（绝大多数乘客本刻并未占用下车车门），静默跳过；
                // 真正的泄漏由步骤 1 清理时的"安全网"兜底释放。
                continue;
            }
            const int slot = pool.P[i]->PlatformDoorIdx;
            const int side = IsValidDoorSlot(slot) ? SideOfDoorSlot(slot) : 0;
            // "走出门洞槽位" = 越过槽位与核心区之间的边界（边界本身属于核心区一侧）
            const bool outOfCorridor = (side == 0)
                ? (pool.X[i] >= PLATFORM_UP_DOOR_X1)
                : (pool.X[i] <= PLATFORM_DOWN_DOOR_X0);
            if (outOfCorridor)
            {
                sim.ConditionValues[pool.P[i]->AlightDoorCondID] += 1;   // 释放车门容量
                if (sfLog)
                    DebugLog("站台社会力", "乘客ID=" + std::to_string(pool.P[i]->PassengerID) +
                             " 走出车门走廊，释放车门容量（条件ID=" +
                             std::to_string(pool.P[i]->AlightDoorCondID) + "）", currentTime);
                if (IsDebugLogCategoryEnabled("站台乘客"))
                    DebugLog("站台乘客", "下车走出走廊 " + SfPassengerTrace(pool, i) +
                             " 释放车门条件=" + std::to_string(pool.P[i]->AlightDoorCondID), currentTime);
                pool.P[i]->AlightDoorCondID = -1;
            }
        }

        // ---- 5) 同步乘客记录中的站台连续位置（米；供外部观察/调试）----
        for (int i = 0; i < pool.Count; ++i)
        {
            pool.P[i]->PlatformX = pool.X[i];
            pool.P[i]->PlatformY = pool.Y[i];
        }

        if (sfLog && pool.Count > 0)
        {
            int cWait = 0, cWaitBoard = 0, cBoard = 0, cAlight = 0, cToLeave = 0, cLeaveQueue = 0;
            int cQueued = 0, cAtDoor = 0;
            for (int i = 0; i < pool.Count; ++i)
            {
                switch (pool.P[i]->Status)
                {
                    case PS_WAITING: ++cWait; break;
                    case PS_WAITING_BOARDING: ++cWaitBoard; break;
                    case PS_BOARDING: ++cBoard; break;
                    case PS_ALIGHTING: ++cAlight; break;
                    case PS_TO_LEAVING: ++cToLeave; break;
                    case PS_WAITING_LEAVING: ++cLeaveQueue; break;
                    default: break;
                }
                if (pool.Queued[i]) ++cQueued;
                if (pool.AtDoor[i]) ++cAtDoor;
            }
            DebugLog("站台社会力", "站台" + std::to_string(stationID) +
                     " 本刻池内人数=" + std::to_string(pool.Count) +
                     " [候车=" + std::to_string(cWait) +
                     " 待上车=" + std::to_string(cWaitBoard) +
                     " 上车中=" + std::to_string(cBoard) +
                     " 下车中=" + std::to_string(cAlight) +
                     " 前往离站=" + std::to_string(cToLeave) +
                     " 离站队列=" + std::to_string(cLeaveQueue) + "]" +
                     " 排队=" + std::to_string(cQueued) +
                     " AtDoor=" + std::to_string(cAtDoor) +
                     " 左门洞=" + std::to_string(map.DoorState[0]) +
                     " 右门洞=" + std::to_string(map.DoorState[1]), currentTime);
            DebugLog("站台乘客", "站台" + std::to_string(stationID) +
                     " 池人数=" + std::to_string(pool.Count) +
                     " 候车=" + std::to_string(cWait) +
                     " 待上车=" + std::to_string(cWaitBoard) +
                     " 上车中=" + std::to_string(cBoard) +
                     " 下车中=" + std::to_string(cAlight) +
                     " 前往离站=" + std::to_string(cToLeave) +
                     " 离站队列=" + std::to_string(cLeaveQueue) +
                     " 排队=" + std::to_string(cQueued), currentTime);
        }
    }
}

#endif // SOCIALFORCEMOVEMENT_H
