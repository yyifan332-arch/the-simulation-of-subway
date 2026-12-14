> ⚠️ 版本注记（2026-10-28）：本文写于 **WuDR 在役**时期。此后后端已换代为 `02_backend_yyf`，
> 前端主机改为 `03_frontend/engine/yyf_export.cpp`、契约仍为 19 键。本文的
> 流程/契约/红线仍然适用，涉及后端目录名与主机名的地方以 `00_文档/06` 与 `07` 为准。

# 两套 C++ 离散事件仿真引擎审计报告

> ## ⚠️ 版本声明（2026-10-27 后端换代）
>
> **本文写作时，在役后端是 `01_backend_test01`。** 自 2026-10-27 起前端已切到新后端 **`WuDR`**：
>
> | 旧（本文口径） | 新（当前事实） |
> |---|---|
> | 引擎 `test01` / `01_backend_test01` | 引擎 **`wudr`** / `WuDR`（`01_backend_test01` **冻结为回归基线**） |
> | 引擎主机 `engine\tf_export.cpp` | `engine\wudr_export.cpp`（旧主机已移入 `engine\_archive\`） |
> | 需求表 `01_backend_test01\passenger_schedule.csv` | `data\schedules\default.csv`（复制品，原件未动） |
> | 数据集 `meta.engine="test01"` | `meta.engine="wudr"` |
>
> **文中涉及的数字（40000/36227/2807、×1957、17 视图 143 断言等）请以
> [05_WuDR新后端_分析与完全切换方案.md](05_WuDR新后端_分析与完全切换方案.md) §16 的 A/B 对照表与仓库根 `README.md` 为准。**
> 接口契约（字段名、语义、错误模型）本身**未变**，仍然有效。


**审计对象**

| 代号 | 目录 | 角色 |
|---|---|---|
| **E1** | `D:\2026.10.6\test01\` | 网页面板实际使用的引擎（老马 test01 内核） |
| **E2** | `D:\2026.10.6\01_本次对接交付_LineStation与老马引擎\` | 较新交付：老马内核 + LineStation 分工模块（Line/Station/Field/折返事件52·53/配置加载） |
| **H1** | `D:\2026.10.6\frontend_test01\engine\tf_export.cpp` | 前端主机/导出器：**不改 E1 源码**，只 `#include` E1 头文件并自建时刻表，产出 JSON |

**方法**：全部结论来自 `read`/`grep` 实际读取的源码行；"缺失"结论均附上执行过的 grep 及其零命中结果。**未修改任何文件**。

**已核验的同一性**（`Get-FileHash`）：`Implementation/EventQueue.h`、`Common/PlatformMap.h`、`Implementation/SocialForceMovement.h`、`Implementation/StateTransitionEvents.h` 在 E1 与 E2 中**字节完全相同**。因此"事件队列/时间推进/站台行人"的结论对两引擎**同时成立**，不重复论证。

---

## A. ENGINE 1（test01）

### A1. 核心仿真循环 / 时间推进机制 —— **固定 1 秒 tick 驱动 + 优先队列仅做桶内排序**，不是纯事件驱动

主循环在 `test01/include/Simulation.h:346-377`：

```cpp
346:  while (IsRunning && CurrentStep < MaxSteps && CurrentTime < SimulationTime)
361:      Tick(CurrentTime);          // 每秒生成当前时刻事件
364:      ProcessDueEvents();         // 处理 Timestamp <= CurrentTime 的所有事件
367:      CheckWaitTimeout(*this, CurrentTime);
373:      CurrentTime++;              // 推进 1 秒
376:      CurrentStep++;
```

- `ProcessDueEvents()`（`Simulation.h:413-425`）只排空 `Timestamp <= CurrentTime` 的事件，**仿真时刻本身由 `CurrentTime++` 推进**，不是"取队首事件时间戳跳到该时刻"的经典 DEVS 内核。
- `TIME_STEP = 1` 定义于 `test01/include/Common/Common.h:302`（注释"仿真时间步进（秒）"）；但 `TIME_STEP` 在主循环里**未被使用**（循环里是字面量 `CurrentTime++`）。`EventQueue::AdvanceTime(int)`（`EventQueue.h:648-651`）也未被主循环调用。
- 事件队列本身是**真优先队列**（最小堆），见 `EventQueue.h:415`：

```cpp
415:  std::priority_queue<EventNode*, std::vector<EventNode*>, EventCompare> Queue;  // 最小堆优先队列
```

排序键 `EventCompare`（`EventQueue.h:394-401`）：先比 `Timestamp` 升序，同刻再比 `Priority` 降序。

**`Priority == 0` 的处理**（关键分叉）在 `EventQueue::Enqueue(event, simulationTime, conditionValues)`，`EventQueue.h:471-517`：

```cpp
471:  if (event->Priority == 0)
472:  {
473:      // 优先级为0，通过AssignTimeStamp分配时间戳
...
493:      timestamp = TimelineManager.AssignTimeStamp(preferredTime, event->PreconditionID,
                                                      conditionValues, event->Constraint, mode);
501:  else
502:  {
...  // 优先级不为0，直接使用preferredTime
516:      timestamp = preferredTime;
```

即：**只有 `Priority == 0` 的事件才走"条件占用时刻表"做冲突搜索来分配时间戳**；`PRIORITY_HIGH(2)`/`PRIORITY_LOWEST(-1)` 等一律使用调用方给定的原始时间戳。E2 的 `TurnbackEvents.h:44-46` 明确点出了这一事实（"本事件是 PRIORITY_HIGH，事件队列只对 Priority == 0 的事件按条件时刻表分配时间戳"），这也是 E2 的 Q4 整改内容。

**结论**：E1 是"1 秒时间步 + 事件优先队列"的**混合式**离散事件仿真，不是纯事件驱动、也不是纯时间轮。

### A2. 事件类型清单（事件 ID → 含义 → 定义位置）

`SetEventID(...)` 全量 grep（`test01/**/*.h`）命中 19 处，去重后事件 ID 如下：

| 事件ID | 类 / 函数 | 阶段·优先级 | 含义 | 证据 |
|---|---|---|---|---|
| 2 | `EnterPlatform` | 瞬时 · `PRIORITY_LOW` | 进站闸机处理（按站台独立闸机条件，逐人放行） | `Implementation/PassengerGenerationEvents.h:154`、类定义 `:149-311` |
| 19 | `BoardingProcessing` | 瞬时 · `PRIORITY_LOWEST` | 上车处理（方向匹配 / 列车容量 / 车门容量 / 上车窗口） | `Implementation/BoardingAlightingEvents.h:21`、`：16-254` |
| 26 | `AlightingProcessing` | 瞬时 · `PRIORITY_LOWEST` | 下车处理（选下车门、车门容量、下车窗口、坐过站保留） | `BoardingAlightingEvents.h:365`、`：360-...` |
| 33 | `LeaveStationProcessing` | 瞬时 · — | 出站闸机处理（离站队列 → 已离站） | `Implementation/LeaveStationEvents.h:22` |
| 40 | `EmergencyEvacuation`（无内部触发源，需外部 `TriggerEmergencyEvacuation`） | — | 紧急疏散（车站/列车/区间三态） | `Implementation/AbnormalEvents.h:36,43` |
| 41 | `SkipStation` 类事件 | — | 跳站影响 | `AbnormalEvents.h:184,191,199` |
| 42 | 跳站决策更新 | — | 跳站决策更新 | `AbnormalEvents.h:220,227` |
| 43 | 掉线清退 | — | 列车掉线清退（乘客疏散至最近站台） | `AbnormalEvents.h:299,306` |
| 44 | `StateTransitionBegin` | `EVENT_BEGIN` · `PRIORITY_LOW` | 状态转移开始（占用侧资源扣减，如占闸机/占列车容量/占车门） | `Implementation/StateTransitionEvents.h:723`、`：708-696` |
| 45 | `StateTransitionEnd` | `EVENT_END` · `PRIORITY_MEDIUM` | 状态转移结束（释放侧资源归还，如释放车门/释放站台容量） | `StateTransitionEvents.h:392`、`：382-697` |
| 50 | `TrainArrive` | 瞬时 · `PRIORITY_HIGH` | 列车到站（下车→事件26；上车→事件19；门洞三态切换） | `Implementation/TrainModel.h:58`、`：51-138` |
| 51 | `TrainDepart` | 瞬时 · `PRIORITY_HIGH` | 列车离站（坐过站转移；终点站销毁+释放容量） | `TrainModel.h:150`、`：143-283` |

**注意**：**不存在 52/53**（`grep "TURNBACK_BEGIN_EVENT_ID|SetEventID\(52\)|SetEventID\(53\)"` 在 `test01\` 下 **零命中**）。事件 1（乘客生成）**不是事件对象**，而是 `Tick()` 里直接调用的函数 `PassengerGeneration(currentTime, sim)`（`Simulation.h:798`；实现 `PassengerGenerationEvents.h:314-408`）。事件 3/4、20/21、27/28 等旧编号已被 44/45 取代（废弃壳类保留，`Execute()` 直接置完成，见 `BoardingAlightingEvents.h:317-354`）。

**没有事件 ID → 处理的 switch/case 分派表**：`grep "switch \(event|case 2:|case 19:|case 26:|case 33:"` 在 `test01\include\` 下零命中；分派是多态虚函数 `event->Execute()`（`Simulation.h:471`）。

### A3. 事件队列的确切数据结构 —— 二叉堆优先队列 + 附加"条件占用时刻表"（无序时间轮）

- **事件排序结构**：`std::priority_queue<EventNode*, std::vector<EventNode*>, EventCompare>`（`EventQueue.h:415`），标准二叉堆：`push` / `top` / `pop` 均 **O(log n)**，`Peek`/`IsEmpty` O(1)。`EventCount` 手工维护（`Enqueue` +1、`Dequeue` -1，`EventQueue.h:450,530,550`）。
- **没有时间轮（time wheel）**。附加结构 `ConditionTimelineManager`（`EventQueue.h:24-391`）是**按 Timestamp 升序的 `std::vector<ConditionTimelineEntry>`**（`:182`），仅用于"条件（资源）占用冲突"检查，与事件排序无关：
  - `AddConditionTimelineEntry`：二分定位 + `vector::insert`（`:74-100`）→ **O(log n + n)**（插入是 O(n) 搬移）。
  - `RemoveConditionTimelineEntry`：二分 + `erase`（`:104-125`）→ O(n)。
  - `SearchForward` / `SearchBackward`（`:273-336`）：从候选点沿条目单向扫描并增量维护累积 delta。最坏 O(条目数 × 条件数)。
  - `IsConditionAvailable`（`:51-71`）是 **O(n) 线性扫描**（虽在时间戳超界时 break）。
- **一个真实的结构性低效**：`Dequeue()`（`:541-559`）把弹出的指针**直接丢掉**，`EventNode` 在 `Simulation::Step()` 里**从不 `delete`**（`Simulation.h:383-411` 无 `delete`）。E2 已修（见 B9/P3）。

### A4. 线路拓扑 —— **编译期硬编码 20 站，运行期不可变更**

`test01/include/Implementation/TrainModel.h:20-38`：

```cpp
20:  const int LINE_STATION_COUNT = 20;       // 线路车站数
27:  inline int GetFirstStation(int direction)
29:      return (direction > 0) ? 1 : LINE_STATION_COUNT;
33:  inline int GetNextStationID(int direction, int stationID)
35:      int next = stationID + direction;
36:      if (next < 1 || next > LINE_STATION_COUNT) return -1;
37:      return next;
```

- 站数、首站、下一站全部由**编译期常量 `const int LINE_STATION_COUNT = 20`** 与"站号加减 1"决定；没有线路对象、没有站序表、没有配置文件。
- **运行期改不了**：`grep "LINE_STATION_COUNT" test01\include` 只命中 `TrainModel.h:20,29,36` 三处，无任何赋值/参数化入口；`Simulation::Initialize()` 也不读任何电网/线路配置（`Simulation.h:246-277` 只初始化条件值和调 `GenerateTrainTimetable`）。
- `Simulation.h` 内没有任何 `Line/Station` 实体（E2 才有，见 B9）。

### A5. 乘客模型

**(a) 状态机（14 态）**：`Common/Common.h:56-71`

| 值 | 状态 | 含义 |
|---|---|---|
| 0 | `PS_GENERATED` | 已生成（在站外队列） |
| 1 | `PS_ENTERING` | 进站中（过闸机） |
| 2 | `PS_WAITING` | 前往候车中（社会力走向候车区） |
| 3 | `PS_WAITING_BOARDING` | 上车等待队列中 |
| 4 | `PS_BOARDING` | 上车中 |
| 5 | `PS_IN_TRANSIT` | 列车中 |
| 6 | `PS_ALIGHTING` | 下车中 |
| 7 | `PS_WAITING_LEAVING` | 离站队列中 |
| 8 | `PS_LEAVING` | 离站中（过出站闸机） |
| 9 | `PS_DEPARTED` | 已离站 |
| 10 | `PS_ABANDONED` | 弃乘 |
| 11 | `PS_OFFLINE_CLEARED` | 掉线清退 |
| 12 | `PS_EVACUATED` | 已疏散 |
| 13 | `PS_TO_LEAVING` | 前往离站中（下车后走向出站口） |

**(b) 到达 / 生成机制：CSV 计划表驱动，非泊松。**
- 文件：`test01/passenger_schedule.csv`，表头 `ArrivalTime,StartStationID,DestinationStationID,MaxWaitTime,MaxTransferCount`，**100001 行**（10 万条计划）。
- 加载：`LoadPassengerSchedule`（`PassengerGenerationEvents.h:35-135`），读入后**按 `ArrivalTime` 升序排序**（`:123-126`）。
- 逐刻投放：`PassengerGeneration(currentTime, sim)`（`:314-366`）用游标 `g_CurrentProcessedIndex` 把 `ArrivalTime <= currentTime` 的条目一次性建成乘客并推入 `StationEntranceQueues[stationID]`（`:325-366`），随后为每站触发事件 2（`:377-407`）。
- **无随机性**：`grep "Poisson|poisson|rand\(|srand|mt19937|random" test01\include` **零命中** → 到达时刻、目的地、最大等待时间、最大换乘次数全部来自 CSV，仿真**完全确定性可复现**。

**(c) 上车选择规则（方向 + 列车容量 + 逐车厢车门容量 + 时间窗）**，`BoardingAlightingEvents.h:137-172`：

```cpp
139:  bool directionOk = (train.Direction > 0)
140:      ? (passenger.DestinationStationID > StationID)
141:      : (passenger.DestinationStationID < StationID);
142:  if (!directionOk) { kept.push_back(entry); continue; }        // 方向不符→留队等反方向车
149:  if (currentTime + DEFAULT_BOARD_TIME > train.DepartTime) { ... break; }  // 上车窗口已尽
158:  int carIdx = CarIndexOfPassengerSlot(passenger.PlatformDoorIdx, passengerID);
166:  if (sim.ConditionValues[doorID] - doorUsed[carIdx] <= 0) { kept.push_back(entry); continue; }
```

- **车门选择**（上车）：在**本方向 8 个门**中择优，代价 = 步行距离(m) + `SF_DOOR_QUEUE_PENALTY` × 该门排队人数（`SocialForceMovement.h:385-396`），并写回 `passenger.PlatformDoorIdx = MakeDoorSlot(side, bestK)`（`:411`）。车厢索引由门序换算：`CarIndexOfDoor`（`PlatformMap.h:150-154` 及其上方 `:140-142`）。
- **下车门选择**：允许与上车门不同，代价 = `|门序差| × PLATFORM_ALIGHT_SHIFT_PENALTY(1.6m)` + `PLATFORM_ALIGHT_QUEUE_PENALTY(0.8m)` × 该门负载（`Common/PlatformMap.h:170-171`；实现 `BoardingAlightingEvents.h:485-509`）。
- 队列服务顺序：`StationWaitingQueues` / `StationAlightingQueues` **FIFO**（`queue.front()` / `erase(begin())`）；不匹配者回插队首 `queue.insert(queue.begin(), kept...)`（`:204-205`）。

**(d) 容量约束（条件 ID 体系）**：`Common/Common.h:82-92`

| 条件 ID | 值 | 含义 | 初值 / 位置 |
|---|---|---|---|
| `COND_PLATFORM_CAPACITY = 0` | 0 | **站台空余容量（全线唯一一个全局条件，非按站独立）** | 10000，`Simulation.h:257` |
| `COND_TRAIN_CAPACITY = 1` | 1 | 旧全局列车容量（已废弃，被 BASE+TrainID 取代） | `Common.h:84` |
| `COND_TRANSFER_CHANNEL = 4` | 4 | 换乘通道可用 | 1，`Simulation.h:258` |
| `COND_TRAIN_OPERATIONAL = 5` | 5 | 列车运行正常 | 1，`Simulation.h:259` |
| `COND_PLATFORM_OPERATIONAL = 9` | 9 | 站台运行正常 | 1，`Simulation.h:265` |
| `COND_ENTRANCE_GATE_BASE = 4000` | 4000+站ID | 进站闸机（按站独立） | `COND_ENTRANCE_GATE_SUM = 5`，`Simulation.h:260` |
| `COND_EXIT_GATE_BASE = 7000` | 7000+站ID | 出站闸机（按站独立） | `COND_EXIT_GATE_SUM = 5`，`Simulation.h:261` |
| `COND_DOOR_CLEAR_BASE = 9000` | 9000+TrainID×4+车厢号 | 车门可通过人数（按列车按车厢独立） | `COND_DOOR_CLEAR_SUM = 10`，`Simulation.h:264` |
| `COND_TRAIN_CAPACITY_BASE = 11000` | 11000+TrainID | 列车定员（按列车独立） | `TRAIN_CAPACITY_DEFAULT = 2000`，`TrainModel.h:24` |

站台容量的增减账目集中在 `StateTransitionEvents.h:191-357`（进站完成 −1、上车完成 +1、下车完成 −1、离站完成 +1 等）。
**平台容量是"软约束"**：`Simulation.h:255-257` 注释明确写了"1000 全局容量易被占满并阻塞上下车，放宽至 10000 保持'不硬性限制密度'的定位"。

**(e) 等待超时弃乘**：`WaitTimeoutQueue`（`Simulation.h:141`）+ 每 tick `CheckWaitTimeout`（`Simulation.h:367`；实现 `Implementation/WaitTimeoutManager.h`）。默认 `DEFAULT_MAX_WAIT_TIME = 600`（`Common.h:306`）。

### A6. 行车（列车动力学 / 闭塞 / 停站调整 / 重调度 / 折返 / 跨线 / 多编组）—— 逐项核实

| 能力 | 结论 | 证据 |
|---|---|---|
| **牵引/制动动力学** | **缺失** | `Train` 只有 `TrainID/Direction/CurrentStationID/NextStationID/PrevStationID/Status/ArriveTime/DepartTime/TerminalStation/Cars`（`Common.h:154-176`），无速度/加速度/位置字段；`TrainStatus` 只有 `TRAIN_RUNNING/AT_STATION/DESTROYED`（`Common.h:147-151`）。站间行程是**固定常数 100s**（`TRAIN_SECTION_TIME`，`TrainModel.h:23`）。`grep "traction|牵引|制动|brak|加速度|accel" test01\include` **零命中**。 |
| **区间占用 / 闭塞分区 / 信号** | **完全缺失** | `grep "闭塞|block|signal|通过能力|追踪间隔|section.*occup" test01\include` **零命中**。`ENTITY_SECTION = 2`（`Common.h:77`）只是**枚举占位**，从无实体、无事件、无条件 ID 使用它（`AbnormalEvents.h` 的"区间"只是用列车 ID 当位置标记，见 `AbnormalEvents.h:120,314`）。E1 没有 Field/区间对象。 |
| **停站时间调整（dwell adjustment）** | **缺失** | 停站固定 `TRAIN_STOP_TIME = 30` 常数（`TrainModel.h:22`），`TrainDepart` 时间戳在铺表时就定死为 `arriveTime + TRAIN_STOP_TIME`（`:336-341`）。`grep "dwell|停站时间|停站时分" test01\include` 只命中注释，无任何调整逻辑。 |
| **重调度（rescheduling）** | **机制在、但实际零使用** | 结构上有 `EventQueue::RescheduleEvent`（`EventQueue.h:634-646`）+ `SimulationStats::TotalRescheduleCount`（`Simulation.h:61`）+ `MAX_RESCHEDULE_COUNT/RESCHEDULE_OFFSET`（`Common.h:300-301`）。但实测报告 `test01\output\simulation_report.txt:26` 与 `01_.../output/cmp_*.txt:26` 都是 **"总重调度次数: 0"**；`grep "RescheduleEvent\(" test01` 仅在 `EventQueue.h` 定义处命中，**无调用点**。 |
| **折返（turnback）** | **缺失** | `grep "折返|turnback" test01\include` **零命中**（仅 `Common.h:166-168` 出现"折返"二字，是"到终到站即销毁/折返"的说明性注释，属 `TerminalStation` 字段文档，无实现）。`Train::TerminalStation`（`Common.h:164`）与 `CarIndexOf...` 之外**无任何代码给它赋值**（`grep "TerminalStation" test01` 只命中 `Common.h:164,168,175` 与 `TrainModel.h:190` 的**读取**处）；`GenerateTrainTimetable` 从不设置它。→ E1 只有"终点站离站销毁"（`TrainModel.h:232-279`）。 |
| **跨线（cross-line）** | **缺失** | `grep "跨线|cross.?line" test01` **零命中**；只有一条单线，`Line` 实体都不存在。 |
| **多编组（不同车厢数）** | **半封装、运行期从未启用** | `Common.h:100-119` 有 `TrainCarCountTable()` / `GetTrainCarCount(trainID)`（默认回退 `COND_TRAIN_CAR_COUNT = 4`），`Train::Cars` 字段（`Common.h:169`）也在；`BoardingAlightingEvents.h:76,118,161` 与 `TrainModel.h:272,313` 都按 `GetTrainCarCount` 取车厢数。**但**：`grep "TrainCarCountTable\(\)\[" test01` **零命中**（无人写入该表），`GenerateTrainTimetable` 也不写 `train.Cars` → E1 里永远是 4 节。**真正把这张表用起来的是 H1**（见 C13）。 |

### A7. 时刻表生成：`GenerateTrainTimetable` 的精确公式

`test01/include/Implementation/TrainModel.h:289-348`。**只此一个函数**，`GenerateScenarioTimetable` 在 E1 中**不存在**（它属于 H1，见 B/A7 对照）。

```
291:  int serviceCount = sim.SimulationTime / TRAIN_SERVICE_INTERVAL;   // = 11000/200 = 55 班/方向
293:  for (int dir = 1; dir >= -1; dir -= 2)                            // 上行 +1、下行 -1
295:      int origin = GetFirstStation(dir);                            // 上行=1，下行=20
296:      for (int i = 0; i < serviceCount; ++i)
298:          int trainID = sim.NextTrainID++;
312:          sim.ConditionValues[GetTrainCapacityCond(trainID)] = TRAIN_CAPACITY_DEFAULT;   // 2000 人
313:          for (int car = 0; car < GetTrainCarCount(trainID); ++car)
314:              sim.ConditionValues[GetDoorClearCond(trainID, car)] = COND_DOOR_CLEAR_SUM;  // 10 人/门
317:          int station = origin; int stationIndex = 0;
319:          while (station != -1)
321:              int arriveTime = GetTrainArrivalTime(dir, i, stationIndex);
323:              TrainArrive* arrive = new TrainArrive(sim.NextEventUID++, trainID, station);
326:              arrive->Constraint.EarliestTime = arriveTime; ... arrive->Timestamp = arriveTime;
330:              arrive->Priority = PRIORITY_HIGH;
331:              sim.EnqueueEvent(arrive);
336:              depart->Constraint.EarliestTime = arriveTime + TRAIN_STOP_TIME; ...
339:              depart->Timestamp = arriveTime + TRAIN_STOP_TIME;
341:              sim.EnqueueEvent(depart);
343:              station = GetNextStationID(dir, station); stationIndex++;
```

**公式（`TrainModel.h:40-46`）**：

- 到站时刻：`T_arrive(direction, serviceIndex=i, stationIndex=k) = 200·i + 130·k`
  （`GetTrainArrivalTime`：`TRAIN_SERVICE_INTERVAL·i + (TRAIN_SECTION_TIME + TRAIN_STOP_TIME)·k = 200i + (100+30)k`）
- 离站时刻：`T_depart = T_arrive + TRAIN_STOP_TIME = 200i + 130k + 30`
- 参数值：发车间隔 200s、站间行程 100s、停站 30s（`TrainModel.h:21-24`）
- `stationIndex` 沿方向从 0 递增，`k = 0` 是方向首站（起点站也停 30s）
- **单程总时长 = 100×19 + 30×20 = 2500s**（`TrainModel.h:288` 注释：单程 2500s）
- 班次数：`serviceCount = SimulationTime / 200`，上下行**各自独立铺表**，各 55 班（11000s 场景）→ 共 110 列车、每列 40 个 50/51 事件（20 站）。
- 全程 **无扰动、无随机、无快慢车、无越站**：所有站都停车。

### A8. 速度 / 性能：仿真时间与墙钟**完全解耦**

- 实测（`test01/output/simulation_report.txt`，11000 仿真秒 / 40000 乘客）：**已处理事件总数 = 483559**，现实耗时 **3.475s**（g++ -O2）。
  → 平均 **≈ 44 事件/仿真秒**（483559 / 11000 ≈ 43.96）；**≈ 13.9 万事件/墙钟秒**；实时倍率 **≈ 3165×**。
- 另一组（E2 基线，MSVC `/O2`，`01_.../output/cmp_01_基线_折返关.txt`）：483451 事件 / 10.135s → 实时倍率 ≈ 1085×（编译器差异，非算法差异；README §5 P7 也记录 g++/MSVC 差约 0.1% 结果差异）。
- **解耦证据**：仿真时间只由 `CurrentTime++` 驱动（`Simulation.h:373`）；墙钟只用 `std::chrono::steady_clock` 记录耗时（`Simulation.h:194,295,327-328`）并写入报告（`Simulation.h:643-644`）；**无任何按墙钟 sleep 的节流**（仅在 `IsPaused` 时 sleep 10ms，`Simulation.h:349-352`）。仿真跑多快与仿真内时间无关。
- 性能提示（`Simulation.h:4-15`）：`#pragma GCC optimize("O2")` 使 `-O0` 调试构建也启用 O2；实测 11000s 由 14.45s→7.7s（-O0）或 4.08s（-O2）。

### A7 附：**H1（前端主机）才是"场景化时刻表"的真正实现处**

`frontend_test01/engine/tf_export.cpp` **不调用** `Simulation::Initialize()`（会铺死表），而是 `Reset()` + 复刻条件初始化 + 自建表（`:160-164` 注释明说）。它实现了 E1 没有的全部运营场景参数：

| 参数 | 位置 | 作用 |
|---|---|---|
| `--headway-plan` | `:165` / `HeadwayAt` | 分时段发车间隔 |
| `--jitter` `/` `--seed` | `:166-167` | 到发时刻 ±扰动（唯一随机来源，可复现） |
| `--short-turn a,b` + `--short-turn-ratio` | `:168-170` | **大小交路**（按比例抽班次只在 `[a,b]` 跑） |
| `--express / --express-ratio` | `:171-172` | **快车停站方案**（按站清单跳停） |
| `--skip-services` | `:173` | 停运班次 |
| `--train-offset` | `:174` | 单车时刻调整 |
| `--capacity` / `--platform-capacity` | `:175-176` | 定员 / 候车区安全容量 |
| `--formation-plan` | `:177` | **多编组**：`"列车ID:车厢数"`，写入 `TrainCarCountTable()`（`:580`） |
| `--min-turnaround` / `--min-headway` / `--max-fleet` | `:179-181` | **折返作业时间下限 / 最小追踪间隔 / 车底数上限**（约束校核，`:386-500`） |
| `--timetable-file` | `:189` | 导入外部时刻表（逐车逐站铺 50/51） |

核心铺表函数 `GenerateScenarioTimetable`（`:502-712`）：`departures` 由间隔计划累加（`:543-547`）；逐站 `arr = base + SEC*hops + STOP*stops + offset`、`dep = arr + STOP + dwellJit`（`:643-649`）；**`train.TerminalStation = termS` 让 E1 内核在区段终点正确销毁"小交路幽灵车"**（`:593`）；`ComputeConstraints` 给出 `fleetRequired = 一个往返周期内的班次数`、`cycle = oneWayMax*2 + minTurnaround`（`:403-419`）、按站×方向分桶检查相邻到站间隔（`:471-499`）。

---

## B. ENGINE 2（`01_本次对接交付_LineStation与老马引擎`）

### B9. E2 相对 E1 **确切**增加了什么

#### B9.1 结构差异（`Get-FileHash` 逐文件核验）

| 文件 | E1 | E2 | 说明 |
|---|---|---|---|
| `include/LineStation/*.h` | **不存在** | 9 个文件 | 新增：`Line.h`(29KB) `Station.h`(36KB) `TurnbackEvents.h`(27KB) `LineStationConfig.h`(46KB) `LineCompat.h` `CommonExt.h` `CrossModuleContracts.h` `Field.h` `FieldModel.h` |
| `config/*.conf` | **不存在** | 3 个 | 新增外部配置 |
| `include/Simulation.h` | 42276 B | 46867 B | 新增 `Line TheLine` / `std::map<int,Station> Stations` / `InitializeLineStation` / `AllocateEventUID` / `GetConditionValue`（`Simulation.h:198-201,470-506`） |
| `include/Implementation/TrainModel.h` | 16934 B | 26304 B | 新增折返接入点 + 方案B套跑 + `ScheduleReverseTripEvents` |
| `include/Common/Common.h` | 15857 B | 13911 B | **删除** `TrainCarCountTable` / `GetTrainCarCount` / `Train::TerminalStation` / `Train::Cars` |
| `include/Common/EventNode.h` | 6868 B | 7783 B | 略增（字段/注释） |
| `include/Implementation/BoardingAlightingEvents.h` | 40003 B | 39636 B | 去重键改为 `StationTrainKey` |
| `include/Implementation/AbnormalEvents.h` | 22168 B | 22041 B | 微调 |
| src/main.cpp | 3609 B | 8927 B | 硬编码绝对路径 → 相对路径 + 命令行参数 + 对接自检 |
| **字节相同** | — | — | `EventQueue.h`、`PlatformMap.h`、`SocialForceMovement.h`、`StateTransitionEvents.h`、`Passenger.h`、`PassengerGroup.h`、`WaitTimeoutManager.h`、`GroupManager.h`、`PedestrianPool.h`、`DebugLogger.h`、`LeaveStationEvents.h`、`PassengerGenerationEvents.h`、`BoidsMovement.h`、`EcsPool.h` |
| `build/`、`build_msvc.ps1` | — | 有 | E2 用 MSVC 一键编译（E1 是 MinGW `build.bat`） |

新增事件：**52 = `TurnbackBegin`（折返开始：清客 + 入折返线）、53 = `TurnbackEnd`（折返完成：换端 + 反向可发车）**，定义于 `LineStation/TurnbackEvents.h:47-48`、类 `:188-235`。

#### B9.2 `line.timetable.mode`（独立 / 套跑）

- 解析：`LineStationConfig.h:350-366`，接受 `0`/`independent`/`a`（方案A，**默认**）与 `1`/`shuttle`/`b`（方案B），非法值报错。
- 校验：`LineStationConfig.h:602` —— **"车底往返套跑（line.timetable.mode=1）需同时开启折返（line.turnback.enabled=1）"**。
- 落到线路对象：`Line::TimetableMode`（`Line.h:165`）+ `IsShuttleMode()` / `GetTimetableMode()`（`Line.h:663` 序列化、配置回写 `LineStationConfig.h:868`）。
- 生效点：`TrainModel.h:427-436` —— `GenerateTrainTimetable` 里 `if (TurnbackEnabled && IsShuttleMode()) { GenerateTrainTimetableShuttle(sim); return; }`，否则走**与 E1 逐位一致的方案A**。
- 方案B 算法（`TrainModel.h:291-421`）：
  - 车底周转 `C`：`aToB = travel + tbB + stop`、`bToA = travel + tbA + stop`、`cycle = aToB + bToA`（`:391-393`）
  - 车底数 `N = ⌈C/h⌉`（`:394`，最少 2）
  - 发车网格余数 `ResidueA = stop % h`、`ResidueB = (ResidueA + aToB) % h`（`:402-403`）
  - 两端首投车底数 `nA = ⌈(ResidueB + bToA − ResidueA)/h⌉`，`nB = N − nA`（`:406-409`）
  - `GridSnap`（`:316-327`）：折返后发车时刻向上取整到该端发车网格，把周转余量变成**折返站停车等待**，保证两端发车间隔恒为 `h`
  - 每列车只预置"首程"整趟 50/51（`PlaceShuttleTrain`，`:338-366`），后续各程由事件53 回调 `ScheduleReverseTripEvents` 循环产生
  - 本项目实算：`C = 5270s`、`h = 200s` → **N = 27 列**，`nA = 14` / `nB = 13`（README §3）

#### B9.3 折返事件 52/53 与 `Station` 折返线占用

**触发链**（`TurnbackEvents.h:16-46` 的注释 + 实现）：

```
事件50 到站（终点站）→ HandleTrainArriveAtTerminus()  → 入队事件52
事件51 离站（终点站）→ HandleTrainDepartAtTerminus()  → 若该车在折返作业中则抑制"离站销毁"
事件52：校验开关/折返条件 → 取折返线（条件ID = 12000+站ID）→ 清客 → 入折返线 → 排事件53(+基准折返耗时)
事件53：换端（Direction 取反）→ 反方向可发车 → 释放折返线 → 回调 ScheduleReverseTripEvents() 铺反方向 50/51
```

| 环节 | 代码 |
|---|---|
| 折返线条件 ID | `CommonExt.h:31-34`：`COND_TURNBACK_BASE = 12000`；`GetTurnbackCond(stationID) = 12000 + stationID`（**按站独立**） |
| 初值 = 存车线数 | `LineStationConfig.h:700`：`conditionValues[GetTurnbackCond(sc.StationID)] = st.GetStablingTrackCount();` |
| 占用 1 条 | `TurnbackEvents.h:320`：`sim.ConditionValues[turnbackCond] -= 1;`（取到线之后） |
| 释放 1 条（带上限夹取） | `TurnbackEvents.h:398-404`：`+= 1`，且不超过 `GetStablingTrackCount()` |
| 事件51 抑制销毁 | `TurnbackEvents.h:471-489`：`IsTurnbackInProgressFor(trainID)` → 返回 true |
| 折返到站接管 | `TurnbackEvents.h:442-464`：`IsTurnbackEnabled` + `sim.TheLine.IsTerminus(...)` + `CanTurnback()` |
| 反向排班契约 | `CrossModuleContracts.h:24` 声明 / `TrainModel.h:484-528` 实现 |

**`Station` 的折返线占用/状态记账**（`Station.h`）：折返状态机 9 态 `TB_NONE/TB_ARRIVED/TB_CLEARING/TB_ENTERING_LINE/TB_CHANGING_END/TB_READY/TB_COMPLETED/TB_FAILED/TB_WAITING_LINE`（`Station.h:22-34`）；**按列车的登记表 `std::map<int,TurnbackState> TurnbackTrainStates`（`Station.h:175`）是唯一事实来源**，车站级 `TurnbackTrainID/TurnbackStatus` 只是派生视图（`Station.h:161-171` + `RefreshTurnbackView()` `:446-472`）；另按列车分表：`TurnbackTrainStartTime` / `TurnbackWaitStartTime` / `TurnbackWaitRetryCount` / `TurnbackFailReasons`（`Station.h:177-180`）；统计 `TurnbackFailCount` / `TurnbackWaitEventCount` / `TurnbackWaitSecondsSum` / `TurnbackWaitSecondsMax` / `TurnbackWaitTimeoutCount`（`Station.h:186-190`）。

#### B9.4 `LineStationConfig` 全部配置键（来源：`LineStationConfig.h:21-32` 的键清单 + 解析分支 `:344-484`）

**线路级（17 键）**

| 键 | 类型 | 落到字段 | 解析行 |
|---|---|---|---|
| `line.id` | int | `LineID` | :346 |
| `line.name` | str | `LineName` | :347 |
| `line.remark` | str | `Remark` | :348 |
| `line.turnback.enabled` | 0/1 | `TurnbackEnabled` | :349 |
| `line.timetable.mode` | 0/1/independent/shuttle/a/b | `TimetableMode` | :350-366 |
| `line.speed.max` | int | `MaxOperatingSpeed` | :367 |
| `line.speed.design` | int | `DesignSpeed` | :368 |
| `line.headway.peak` | int | `PeakHeadway` | :369 |
| `line.headway.offpeak` | int | `OffPeakHeadway` | :370 |
| `line.headway.min` | int | `MinTrackingHeadway` | :371 |
| `line.turnback.time` | int | `DefaultTurnbackTime` | :372 |
| `line.stop.time` | int | `DefaultStopTime` | :373 |
| `line.first.up` / `line.last.up` | int | `UpFirstTrainTime` / `UpLastTrainTime` | :374-375 |
| `line.first.down` / `line.last.down` | int | `DownFirstTrainTime` / `DownLastTrainTime` | :376-377 |
| `line.station.count` | int | `StationCount` | :378 |
| `line.station.order` | 逗号列表 | 仅校验"必须为 1..N 连续顺序" | :380-393 |
| `line.platform.capacity` | int | `PlatformCapacityCondition` | :379 |

**车站级（`station.<ID>.<字段>`）**

| 键 | 类型 | 解析行 |
|---|---|---|
| `name` / `level` / `longitude` / `latitude` | str / terminal\|normal\|hub\|0\|1\|2 / double / double | :467-470 |
| `turnback` / `turnback.time` / `overtake` / `stabling.tracks` | 0/1 / int / 0/1 / int | :471-474 |
| `platform.count` / `stair.count` / `exit.count` | int | :475-477 |
| `stop.min.up` / `stop.max.up` / `stop.time.up` | int | :439-448 |
| `stop.min.down` / `stop.max.down` / `stop.time.down` | int | :439-448 |
| `flow.base5min` / `flow.unit` / `flow.factor` | int / int / double | :451-458 |

**站台级（`station.<ID>.platform.<idx>.<字段>`）**：`type` / `track` / `length` / `psd.open` / `psd.close` / `maxwaiting`（`:429-435`）

校验（`ValidateLineStationConfig`，`:503-...`）：站数 ≥2、站 ID 必须 1..N 连续升序（`:532`）、`MinTrackingHeadway ≤ Peak/OffPeakHeadway`（`:518`）、`最小 ≤ 标准 ≤ 最大`停站时分（`:552-559`）、**具备越行条件时必须 ≥1 条越行线/存车线（`:570`）**、站台条数与 `platform.count` 一致（`:535-539`）。未知键**直接报错**（`:394,435,447,456,478,482`）。

实测配置（`config/`）：
- `line_station_default.conf`：`turnback.enabled=0` + 速度/间隔/停站参数 = **基线口径**
- `line_station_turnback_a.conf`：`enabled=1` + `timetable.mode=independent` + 站1/站20 `stabling.tracks=2`
- `line_station_turnback_on.conf`：`enabled=1` + `timetable.mode=shuttle` + 站1 折返 150s / 站20 默认 180s + **站10 `overtake=1` + 1 条越行线**

#### B9.5 `README_对接说明.md` 里的 P1–P10 / Q1–Q4

**P 系列（§5，`README_对接说明.md:93-106`）**

| 编号 | 原问题 | 处理 | 代码证据 |
|---|---|---|---|
| P1 | 折返清客把乘客置 `PS_TO_LEAVING` 后直接塞离站队列，事件33 只认 `PS_WAITING_LEAVING` → 永久滞留 | 改走老马正常下车路径：`PS_TO_LEAVING` + `AddPassengerToPlatform(...,1)`，由社会力模型走向出站口 | `TurnbackEvents.h:143-146` |
| P2 | 方案A 下终点站折返线饱和 | 保留为对照；方案B 后同条件 0 失败 | README §4 表 |
| P3 | `Simulation::Step()` 执行事件后未 `delete` → 内存线性增长 | 补 `delete event;`（峰值 182MB→18.4MB @11000s） | `Simulation.h:421` |
| P4 | `ProcessEvent()` 无条件置 `EVENT_COMPLETED`，忽略 `EVENT_CANCELLED` | 改为"已取消则保留取消语义" | `Simulation.h:529`：`if (event->Status != EVENT_CANCELLED) event->SetStatus(EVENT_COMPLETED);` |
| P5 | 多列车并发折返时日志打印**车站级**状态名会串 | 改取该列车自身折返状态 | `TurnbackEvents.h:481-484` |
| P6 | 原 `main.cpp` 硬编码 `C://Users/31149/...` 绝对路径 | 改相对路径 + 命令行参数 `--config/--schedule/--out/--time/--log/--logcat` | `src/main.cpp:41-69` |
| P7 | g++ / MSVC 结果差约 0.1%（浮点） | 非缺陷，已隔离 | README §6 对照 |
| P8 | 折返清客只扣站台容量、**未释放列车容量** → 车底跑几趟后容量耗尽 | 清客时按同一口径补回列车容量 `+1` | `TurnbackEvents.h:136-138` |
| P9 | 折返完成后**只补发车事件、未补到站事件** → 事件50 上车处理在折返站不触发 | `ScheduleReverseTripEvents` 改为预置"折返站到站 + 发车" | `TrainModel.h:505-508` |
| P10 | 事件19/26 调度去重键**只按车站**，同秒同站两列车时其中一列被静默丢弃 | 去重键改为 `车站×100000 + 列车` | `BoardingAlightingEvents.h:16` `StationTrainKey`；用在 `:43,222,288,310`（事件19）与 `:379,576,647,669`（事件26） |

**Q 系列（§8.1，`README_对接说明.md:138-145`，2026-10-11 整改）**

| 编号 | 原问题 | 整改 | 代码证据 |
|---|---|---|---|
| **Q1** | 折返线一占满，事件52 立即 `FailTurnback` 返回，30s 后事件51 把整列车"终点站离站销毁"——**外观与正常收车一致，运力故障被静默吞掉**（22000s 方案A 出现 144 次） | **站台等待 + 每 30s 重试**：登记 `TB_WAITING_LINE`，抑制事件51 销毁；等待上限 = 3 × 车站基准折返耗时，超时才回落销毁；新增 4 项统计 | `TurnbackEvents.h:279-314`（等待/重试/超时）、`TURNBACK_WAIT_RETRY_INTERVAL=30` `:51`、`TURNBACK_WAIT_MAX_FACTOR=3` `:52`、`GetTurnbackWaitLimit` `:84-89` |
| **Q2** | `Station::FailTurnback()` 把车站级字段写成"本次失败的那一列"，覆盖并发折返的其他列车；事件53 靠 `GetTurnbackTrainID()==TrainID` 判定收尾 → 成功折返也不落账 | 折返状态**一律按列车**登记（`TurnbackTrainStates` 唯一事实来源），车站级字段改派生视图；事件53 无条件按列车收尾 `FinishTurnbackFor()` | `Station.h:161-180, 446-472, 474-544, 590-600`；`TurnbackEvents.h:407` |
| **Q3** | 折返清客把"目的地≠折返站"的乘客也按"已离站"处理，**绕过换乘规则**，这些乘客没到目的地却被计为完成 | 清客按目的地分流，与 `StateTransitionEnd`（下车完成）**完全同一口径**：目的地=本站→正常出站；目的地≠本站→走换乘规则（有换乘次数则本站重新候车，达上限才记弃乘） | `TurnbackEvents.h:140-178` |
| **Q4** | `TurnbackBegin` 里 `AddPrecondition(COND_GT 0)` + `Reschedulable=true` **从不生效**（队列只对 `Priority == 0` 按条件时刻表分配时间戳），"折返线被占用时自动延后"是死代码 | 保留前置条件作为设计声明，**注释明确**说明真正校验在 `Execute()` 内，并新增 Q1 等待重试作为真正的延后手段 | `TurnbackEvents.h:44-46, 201-206`；与 `EventQueue.h:471`（`if (event->Priority == 0)`）互相印证 |

**Q 系列整改后实测（README §8.2）**：基线（折返关）逐项零变化（36265/2775/960、483451 事件）；方案A 硬失败 34→16（11000s）、144→123（22000s）；方案B 折返失败恒为 0。**口径变真实**导致"已离站下降、弃乘上升"（2099 名原本在错误车站计为完成出站的乘客被纠正）。

### B10. 车底周转 / 折返作业时间 / 折返线容量 —— **三者都建了，但只到"计数与校核"层级**

| 课题要求 | E2 是否建模 | 精确做法 |
|---|---|---|
| **车底周转（fleet circulation / 车底数）** | **是（方案B）** | 方案B 只投入 `N = ⌈C/h⌉` 列车底，每列车按"上行→折返→下行→折返→…"**真正循环使用同一个 TrainID**：首程整趟 50/51 由 `PlaceShuttleTrain` 铺（`TrainModel.h:338-366`），后续各程由事件53 回调 `ScheduleReverseTripEvents` 逐个生成（`TrainModel.h:484-528`）——**不是"每班次造一辆新车"**。车底数写入 `ShuttleTimetable::Fleet`（`TrainModel.h:300-328`）并由 `src/main.cpp:117-121` 打印自检。本项目 `C = 5270s`、`h = 200s` → **N = 27**。方案A 则相反：每班次一列车，车底/折返线需求**随仿真时长线性增长**（README §4 结论）。 |
| **折返作业时间** | **是** | 每站可配 `station.<ID>.turnback.time`（基准折返耗时，缺省 `line.turnback.time`=180s），落到 `Station::BaseTurnbackTime`（`Station.h:140`）。事件52 取 `turnbackTime = GetBaseTurnbackTime()`（≤0 回退 `TURNBACK_DEFAULT_TIME=180`），把列车 `DepartTime` 顺延到 `currentTime + turnbackTime`（`TurnbackEvents.h:331-337`），并据此排事件53（`:340-343`）。站1 配 150s、站20 用默认 180s。**未细分"入折返线/换端"两段**（README §7 明确列为未处理项）。 |
| **折返线容量** | **是（条件计数 + 等待重试）** | 每站 **独立**条件 `12000 + 站ID`（`CommonExt.h:31-34`），初值 = `stabling.tracks`（`LineStationConfig.h:700`）；事件52 先查 `GetTurnbackConditionValue(...) <= 0`（`TurnbackEvents.h:279`）→ 占用 `-1`（`:320`）→ 事件53 `+1` 释放并夹取到 `StablingTrackCount` 上限（`:398-404`）。容量不足时**不是立刻失败**，而是站台等待 + 30s 重试 + 等待上限 3×基准折返耗时（Q1）。配置里站1/站20 各 2 条（方案B 实测只需 1 条/端）。 |

**额外**：`Line` 上有正点率/晚点统计字段（`TotalDelaySeconds` / `DelaySampleCount` / `OnTimeSampleCount` / `DelayTolerance`，`Line.h:170-174`）与限速/扰动列表（`SpeedLimitList` / `DisturbanceList`，`:162-163`），但 **E2 的列车模块从不写入它们**（`grep "TotalDelaySeconds|SpeedLimitList" include/Implementation` 无命中）——属**预留未接线**。

### B11. 对比结论：哪个引擎在"行车"上更强、哪个在"客流"上更强

**一句话**：**E2 明显更强在"行车组织（行车）"；两引擎在"客流/行人"上几乎等同（同一份站台社会力与上下车代码），差别只在"底包完整度"——E1 缺人口容量硬约束与规模化事件内存管理，E2 补上了但行车侧并不是客流优势。**

**E2 在行车（train-operation）上更强的具体点**

1. **折返与车底周转从"零"到"有"**：E1 完全没有折返（`grep "折返|turnback" test01\include` 零命中，只有终点站销毁 `TrainModel.h:232-279`）；E2 有事件52/53、折返线容量条件、折返作业时间、折返状态机、等待重试、车底往返套跑（N=27 恒定）。
2. **线路是数据而非常量**：E1 的站数写死在 `const int LINE_STATION_COUNT = 20`；E2 有 `Line` 对象 + `station.count` + `station.order` + 拓扑校验（`Line.h:244-346`），20 站只是默认值（`LINE_DEFAULT_STATION_COUNT`）。**但注意**：E2 的 `LineCompat::GetNextStationID` 仍会回退到"按站号加减"（`LineCompat.h:49-58`），且 `TrainModel` 仍用固定 `TRAIN_SECTION_TIME=100`，所以"站数可配"做到了，**"站间距/运行时分可配"没做到**。
3. **区间（Field）接口契约已定义** —— 这是 E1 完全没有的、面向闭塞/通过能力/待避的**扩展位**（见 C13）。
4. **行车组织方式可切换**：`line.timetable.mode = independent | shuttle` 两套时刻表生成算法（`TrainModel.h:369-421` vs `:438-475`），并有实测对照（README §4，方案A 折返失败 0/90/310 @11000/22000/44000s vs 方案B 恒 0）。
5. **工程正确性修复**：P3 内存（`delete event`）、P4 取消语义、P10 站×车去重键（修正了 E1 真实的"同站同秒丢触发"缺陷，使 E1 基线 36257→36265 已离站）。

**E1（及 H1）在客流/行车场景化上更强或不可替代的具体点**

1. **E1 是网页面板当前唯一在线引擎**，且有 H1 这个成熟主机层；E2 完全无法被 Flask 调用（见 B12）。
2. **H1 实现了 E1 和 E2 都没有的运营场景**：大小交路（`shortTurnFrom/To/Ratio`）、快慢车越站（`expressStations/expressRatio`）、停运班次、单车时刻调整、**多编组**（把 `TrainCarCountTable()` 真正填充）、**车底周转/最小折返时间/最小追踪间隔/车底数上限的约束校核**（`ComputeConstraints`，`tf_export.cpp:386-500`）、**导入外部时刻表**（`:189`, `:719-969`）、外部扰动注入（事件40/41/43 的触发源，`:1288-1300`）。
3. **多编组**：E1 的 `TrainCarCountTable()` 机制还在（`Common.h:107-119`）且被 H1 使用（`tf_export.cpp:580`）；**E2 反而把这个机制删掉了**（`Common.h` 里已无该表，`TrainModel.h:263,354,460` 一律用编译期常量 `COND_TRAIN_CAR_COUNT`）。所以"多编组"能力：E1+H1 > E2 > E1 裸用。
4. **客流模型的正文本身两者相同**：`SocialForceMovement.h`、`PedestrianPool.h`、`PlatformMap.h`、`StateTransitionEvents.h`、`BoardingAlightingEvents.h`（除去重键）、`PassengerGenerationEvents.h`、`WaitTimeoutManager.h` 在 E2 中要么字节相同、要么只有去重键一处改动。**站台容量（条件0）在两者中都是"全线唯一、初值 10000"的软约束**（E1 `Simulation.h:257`；E2 `Simulation.h:281`，且 E2 在 `Simulation.h:492` 显式把配置值覆盖回引擎当前值，README §7 也把它列为未处理项）。→ **E2 没有在客流端获得任何新能力。**

**选型建议（就"城轨客流+行车一体化"课题而言）**

- 要**行车组织（折返、车底周转、折返线能力、区间/越行扩展位）** → **E2**；但要清楚它目前**不能**被网页面板驱动，且缺少牵引/闭塞/越行执行/冲突检测。
- 要**网页面板在线交互 + 运营场景对比（大小交路/快慢车/多编组/约束校核）** → **E1 + H1**。
- 理想形态是把 **E2 的 LineStation（折返52/53 + Line/Station 配置化）搬到 E1 内核上、再由 H1 驱动**——但 E2 删除了 `TrainCarCountTable`/`TerminalStation`，而 H1 依赖这两个字段（`tf_export.cpp:580,593`），**合并时必须把这两个字段恢复**（E1 的 `Common.h:100-176` 有，E2 没有）。

### B12. E2 有无 Web 服务 / IPC / JSON 导出？能否对接 Flask？

**逐项回答：**

| 问题 | 结论 | 证据 |
|---|---|---|
| 有 HTTP/Web 服务器吗？ | **没有** | `grep "socket\|listen\|WSAStartup\|httplib" 在 E2 目录`：**只在 `src/main.cpp` 找到 `int main`，无任何网络符号**（E2 的 `include\` 下 grep `json|JSON|socket|http|listen|server|ToJson` 只命中 3 处：`Common.h:230` 是 UNC 路径注释、`Line.h:680`/`Station.h:760` 是 `ToJson()`）。 |
| 有 IPC 吗？ | **没有** | 无命名管道、无共享内存、无 stdout 协议。E2 只能通过 `argc/argv` 接收输入（`src/main.cpp:48-69`），通过文件/终端输出结果。 |
| 有 JSON 导出吗？ | **只有对象级辅助，未用于仿真输出** | `Line::ToJson()`（`Line.h:680-...`，基于 `ToKeyValues()` `:647-678`）与 `Station::ToJson()`（`Station.h:760-774`，基于 `ToKeyValues()` `:717-758`）把 key=value 拼成 `{"k":"v",...}`。**主程序不调用它们**；`Simulation::OutputToFile` 仍是中文文本报告。 |
| 有 CSV 导出吗？ | **没有**（只能读 CSV） | 输入是 `passenger_schedule.csv`（`PassengerGenerationEvents.h:35-135`）；输出无 CSV 写出。 |
| 能对接 Flask 后端吗？ | **不能（现状）** | E2 是**批处理**：`main.exe --config=... --schedule=... --out=...`（`src/main.cpp:41-69, 102-111`），进程结束后写报告文件、放弃。**无进度输出、无长驻、无被调用协议**。README §2 给的用法是三条命令行 + `--log=1`。 |
| 那 E2 的 `web/` 是什么？ | **静态回放页 + 一次性导出器**，非服务 | `web/index.html`(3810B)+`web/js/app.js`+`viewer.js`+`web/data/platform_trace.js`(69818B，**已生成好的数据**)。数据由 `web/tools/sf_trace_export.cpp`（494 行，`main` 在 `:138`）离线生成：它的注释（`:12-14`）明确"**输出 .js 而不是 .json**，因为浏览器以 `file://` 打开页面时 `fetch(json)` 会被 CORS 拦截"；用法是 `sf_trace_export.exe [站台ID] [起始tick] [结束tick] [输出路径] [--json] [--step N]`（`:17-23`）。`web/README.md:25-28` 也是"**直接双击 `web/index.html`**"，服务器只是可选。 |
| `src/station_viewer.cpp` 是什么？ | **纯文本报告查看器（独立程序，不依赖仿真头文件）** | 头注释 `:1-19`："读取仿真报告（`output/simulation_report.txt`，**需含 [站台绘制] 调试日志**），交互式显示…支持管道输入（脚本化）"——**这反过来证明 E2 的输出是给人看的中文文本，而不是机器可读结构**。 |
| `src/platform_layout_dump.cpp` 是什么？ | **静态几何/参数口径导出工具** | 头注释 `:1-25`："只读几何与常量，**不跑仿真**、不修改任何仿真状态"，把社会力模型全部 `SF_*` 参数导出为一份**纯文本报告**（`output/platform_structure.txt`）。 |

**与 H1（E1 的前端主机）的对照** —— 差别是本质性的：

| 维度 | E2 | H1（`frontend_test01/engine/tf_export.cpp`） |
|---|---|---|
| 与被驱动引擎的关系 | **就是引擎本体**（含 `include/`+`src/main.cpp`） | 位于引擎之外，`#include "../../test01/include/Simulation.h"`（`:22`），**不改 E1 任何文件**（`:4-8` 注释） |
| 主循环 | `main.cpp` 里 `sim.Start()`（**起后台线程**）`Simulation.h:292-316` | 自己驱动、**不起线程**：`for (t...) { sim.Tick(...); sim.ProcessDueEvents(); CheckWaitTimeout(...); ... sim.CurrentTime++; }`（`:1276-1442`，`CurrentTime++` 在 `:1430`） |
| 进度反馈 | **无** | 每跨 5% 打印 `PROGRESS=<百分比>` 到 stdout 并 flush（`:1272-1284`），供 Flask 的 `job_status` 解析**真实进度** |
| 机器可读产出 | **无**（只有中文 txt；`station_viewer` 甚至要靠解析那篇 txt） | `dataset.json`（元信息/配置/统计/事件/车站/列车/客流/分组/计划时刻表）、`passengers.json`（全量乘客明细）、`series.json`（逐采样刻各站人数/队列时间序列）、`trace_<站台>.json`（社会力连续坐标，delta-cm 编码）（`:14-17`，写出见 `:1449, 2152, 2193, 2218`）；`meta.posEnc = "delta-cm"` 增量编码 |
| 被后端调用方式 | 无（人工命令行批处理） | **Flask 主动 spawn**：`frontend_test01/server/engine_host.py` 用 `subprocess.Popen(cmd, cwd=ENGINE_DIR, stdout=PIPE, stderr=STDOUT, bufsize=0)`（`:636-637`），`subprocess.run` 编译（`:298`）；`app.py` 暴露 `/api/engine/job/start|status|abort|history`、`/api/dataset`、`/api/passengers`、`/api/series`、`/api/trace/<station>`（`app.py:197-306`） |
| 结束标记 | 无 | 末行 `PASSENGERS=… DEPARTED=… ABANDONED=… EVENTS=… TRACES=… WALL_SEC=…`（`:2393`）供后端解析 |

**结论**：**E2 是纯批处理命令行程序，当前无法与 Flask 后端对接**；要对接必须另写一个类似 H1 的主机层（把 E2 的 LineStation 折返能力包成 JSON 导出器 + 进度心跳），或者把 E2 的 LineStation 模块并入 E1 后复用 H1。

---

## C. 两引擎共同问题（逐项 present / absent）

| 能力 | E1（test01） | E2（LineStation） | 证据（含零命中 grep） |
|---|---|---|---|
| **区间通过能力 / 闭塞分区（section capacity / block）** | **缺失** | **缺失（但有完整接口契约，未接线）** | grep `闭塞\|通过能力\|追踪间隔\|MinTrackingHeadway\|IsBlocked\|GetOccupyingTrainCount`：<br>• E1 `include\`：**零命中**<br>• E2：只在 **接口声明** 命中——`Field.h:34` `virtual int GetMinTrackingHeadway() const = 0;`、`Field.h:40-45` `IsBlocked()`/`GetOccupyingTrainCount()`/`GetOccupyingTrainIDs()`/`IsOccupiedBy()`/`GetTrainPositionOf()`/`GetWaitingTrainIDs()`、`Field.h:52-57` `Occupy/Release/UpdateTrainPosition/SetBlocked/AddWaitingTrain/RemoveWaitingTrain`；实现在 `FieldModel.h:30,34,37,74,100,122-131`。**但 E2 的列车模块（`TrainModel.h`）从不调用 `Occupy/Release/IsBlocked`**（grep `Occupy\(|IsBlocked\(|GetOccupyingTrainCount\(` in `include\Implementation` **零命中**）→ 列车照旧按固定 100s 站间时间穿行，**闭塞不参与仿真**。README §7 也把它列为未实现。 |
| **大小交路（short-turn）** | **缺失**（仅残缺伏笔） | **缺失** | `Train::TerminalStation`（E1 `Common.h:164`）为小交路预留，但 **E1 无任何代码写它**（grep `TerminalStation = ` in `test01` **零命中**；`TrainModel.h:190` 只读）；E1 的 `GenerateTrainTimetable` 不设 `Cars`/`TerminalStation`。<br>E2 **把该字段整个删除了**（`Common.h` 已无 `TerminalStation`/`Cars`）。<br>唯一真正实现大小交路的是 **H1**：`--short-turn a,b` + `--short-turn-ratio`（`tf_export.cpp:168-170, 560-569, 593`）。 |
| **快慢车 / 越行（express / overtaking）** | **缺失** | **仅静态配置位 + 登记表，无执行** | E1 grep `越行\|overtak\|快车\|慢车` **零命中**。<br>E2：`station.<ID>.overtake` 配置（`LineStationConfig.h:473`，站10 默认 `bHasOvertaking=true` `:243-251`）、校验"具备越行条件必须 ≥1 条越行线"（`:570`）、`Station::CanOvertake()`（`Station.h:272-273`）、`StopPlanTemplate::AllowedSkipTrainTypes`/`IsOvertakeAllowed`（`Station.h:77,109-115`）、`Station::OvertakingTrainGroups`（`Station.h:181`）。**但**：`Station.h:631-632` 自己注明"**仅做登记与查询；越行决策与时刻重排由后续调度模块实现**"；`OvertakingTrainGroups` 无任何写入点（grep `OvertakingTrainGroups` 只有声明处）。→ **越行不参与仿真**。<br>真正实现快慢车（跳停）的也是 **H1**：`--express 1,5,9,13,17,20` + `--express-ratio`（`tf_export.cpp:171-172, 530-532, 557-558, 635-640`）。 |
| **跨线（cross-line）** | **缺失** | **缺失** | grep `跨线\|cross.?line`: E1 **零命中**；E2 **零命中**。E2 有 `IField::GetMainLineID()`（`Field.h:22`）与 `Line::LineID`，属多线预留，但只有一条 `Line` 实体（`Simulation.h:199`），无换线/共线逻辑。 |
| **多编组（multiple unit formations）** | **机制在，运行期未启用** | **缺失（已删除机制）** | E1：`Common.h:98-119` `COND_TRAIN_CAR_COUNT=4` + `TrainCarCountTable()` + `GetTrainCarCount()` + `Train::Cars`（`:169`）；`GetDoorClearCond` 按 `TrainID*车厢数+车厢ID` 分账（`Common.h:141-143`），上层循环都按 `GetTrainCarCount`（`BoardingAlightingEvents.h:76,118,161`；`TrainModel.h:272,313`）。**但 E1 自己从不写这张表**（grep `TrainCarCountTable\(\)\[` in `test01` **零命中**）→ 恒为 4 节。<br>E2：`Common.h` 里**已无** `TrainCarCountTable`/`GetTrainCarCount`/`Train::Cars`/`TerminalStation`；`TrainModel.h:263,354,460` 全部用常量 `COND_TRAIN_CAR_COUNT`。<br>**唯一真正生效处：H1** 的 `--formation-plan`（`tf_export.cpp:177, 516, 574-603` 写入 `TrainCarCountTable()`，定员 = 车厢数×500 `:220,599`）。且 H1 自己如实标注（`:511-513`）：改变的是**运力**，不是"站台上真有 6 节车厢"。 |
| **冲突检测（conflict detection）** | **缺失** | **缺失** | E1 grep `冲突\|conflict\|deadlock`: 只命中注释（`Common.h:36,38` 优先级说明；`EventQueue.h:134,328` 条件冲突语义；`Simulation.h:495`）——**都不是列车冲突检测**。<br>E2：`Field.h:45` `GetWaitingTrainIDs()` 与 `FieldModel.h:125-131` `AddWaitingTrain/RemoveWaitingTrain`、`Station.h:181` 越行组是**登记位**。README §7 明写："**单线双向的冲突检测与自动疏解未实现（清单 §10 规划项）——两种行车方式都假设各方向互不干扰**"。<br>注意区分：E2 的 `SetBlocked`/`bBlocked` 是**区间封锁状态位**（人工置位），不是冲突自动检测。另 H1 的"冲突"是**前端 Flask 层的时刻表约束校核**（`frontend_test01/server/analysis.py` 的 `conflicts()`），**不在 C++ 引擎内**。 |

**补充：两引擎共同的"能力空洞"清单**（对课题很重要）

1. **无牵引/制动模型**：站间时间恒为 100s 常数（E1 `TrainModel.h:23`；E2 `TrainModel.h:29`）。
2. **无信号/闭塞**：`ENTITY_SECTION`（`Common.h:77`）是死枚举。
3. **无停站时间动态调整**：停站恒为 30s（E2 有 `MinStopTime/MaxStopTime/StopTimeUp/Down` 配置与 `ClampStopTime()`，但 `ScheduleReverseTripEvents` 只取 `GetStandardStopTime`，**不按客流延长**；`HeavyFlowStopDelayFactor` 也是死配置）。
4. **站台容量仍为全线唯一软约束**（初值 10000）：E1 `Simulation.h:257`；E2 `Simulation.h:281`，且 `Simulation.h:492` 把配置里算出的"各站安全容量之和"又覆盖回引擎当前值（README §7 列为未处理）。
5. **重调度零使用**（`TotalRescheduleCount` 恒为 0）。
6. **异常事件 40-43 无内部触发源**，必须外部调用（`Simulation.h:790-792`；E1 无人调用，H1 充当外部系统 `tf_export.cpp:1288-1300`）。

---

## 14. 输出形式：**两引擎都是"人看的中文文本报告"，不是机器可读格式**

**E1 与 E2 共用同一份实现**（`Simulation::OutputToFile`，E1 `Simulation.h:620-746` / E2 `Simulation.h` 对应段；`OutputResults()` 同构）：

```
========================================
        轨道交通仿真报告
========================================
【基本参数】  仿真总时长/最大迭代步数/实际执行步数/仿真结束时间/开始实际时间/现实运行耗时
----------------------------------------
【乘客统计】  总乘客数/已离站人数/弃乘人数/已疏散人数/换乘人数/未完成人数
----------------------------------------
【时间统计】  平均等待时间/平均行程时间
----------------------------------------
【事件统计】  已处理事件总数/总重调度次数
========================================
```

- 关键行：E1 `Simulation.h:634-664`（报告头 + 四个小节）；终端版 `OutputResults()` `:582-615`。
- **不是 JSON、不是 CSV**：字段名是中文标签，分隔靠固定宽度与 `---`/`===` 线，**没有键值结构化语法**。
- 可选小节的开关：
  - `OutputToFile(path, includeDetails=false)` → **只写总报告**，不写"事件日志/调试日志"小节（E1 `:729-743`；E1 `main.cpp:64` 与 E2 `main.cpp:102` 都用 `false`）。
  - `SetPassengerLogEnabled(false)` → 不写"乘客日志/详细乘客日志"小节（E1 `main.cpp:28`、E2 `main.cpp:89`）。
  - `SetDebugLogEnabled(true)` + `SetDebugLogCategoryEnabled(类别,true)` → 才写"调试日志"（E1 `main.cpp:27-42`；E2 `main.cpp:72-88`，默认只开"折返作业/线路车站"两类）。
  - `Simulation::SetDebugDrawStations({5})` + 类别"站台绘制" → 逐刻把站台栅格图写进**日志文本**（`Simulation.h:825-906`）。E2 的 `station_viewer.exe` 就是**反过来解析这段文本**来显示的（`src/station_viewer.cpp:1-19`）。
- **机器可读性能的对照**：
  - E1 侧**有**：`D:\2026.10.6\frontend_test01\engine\tf_export.cpp` 输出真 JSON（`dataset.json` / `passengers.json` / `series.json` / `trace_<station>.json`），并有 stdout 进度心跳与末行摘要（见 B12 表）。
  - E2 侧**没有**任何等价物；`Line::ToJson()`（`Line.h:680`）与 `Station::ToJson()`（`Station.h:760`）是唯一 JSON 能力，且**主程序从不调用**。
- E2 独有：`--log=1` 会额外写一份 `<out>.log.txt`（含事件日志与分类调试日志，`main.cpp:103-110`），并在终端打印 **LineStation 对接自检**（线路/站数/折返开关/时刻表方式/车底数/折返线总量与剩余/站台容量剩余/逐站折返统计，`main.cpp:113-172`）。**这份自检只到终端，报告文件里没有。**

---

## 附录：审计使用的关键 grep 与结果

| grep 模式 | 范围 | 结果 |
|---|---|---|
| `traction\|牵引\|制动\|brak` | `test01\include` | 零命中（无牵引制动模型） |
| `闭塞\|block\|signal\|通过能力\|追踪间隔` | `test01\include` | 零命中 |
| `折返\|turnback` | `test01\include` | 仅 `Common.h:166-168` 注释（无实现） |
| `Poisson\|poisson\|rand\(\|srand\|mt19937\|random` | `test01\include` | 零命中（乘客到达来自 CSV，确定性） |
| `越行\|overtak\|快车\|慢车` | `test01\include` | 零命中 |
| `跨线\|cross.?line` | `test01\include`、E2 `include` | 均零命中 |
| `TrainCarCountTable\(\)\[` | `test01` | 零命中（E1 自己从不写可变编组表） |
| `RescheduleEvent\(` | `test01` | 仅 `EventQueue.h:634` 定义处（无调用点 → 重调度恒 0） |
| `TerminalStation = ` | `test01` | 零命中（E1 无小交路赋值） |
| `Occupy\(\|IsBlocked\(\|GetOccupyingTrainCount\(` | E2 `include\Implementation` | 零命中（Field 接口未被列车模块调用） |
| `json\|socket\|http\|listen\|server\|Web` | E2 `include` | 3 处且无关（UNC 路径注释 + 2 个 `ToJson`） |
| `socket\|listen\|WSAStartup\|httplib` | E2 `src\*.cpp` | 零命中（无网络/无服务） |
| `OvertakingTrainGroups` | E2 `include\LineStation` | 仅 `Station.h:181` 声明（无写入点 → 越行不参与仿真） |
| `SetEventID\(` | `test01\**\*.h` / E2 `include\**\*.h` | E1：2,19,26,33,40,41,42,43,44,45,50,51（12 类）；E2：同 12 类 + **52,53** |

---

*报告生成时间：基于工作区 `D:\2026.10.6` 当前文件状态；未修改任何被审计文件（本报告为新增文件）。*
