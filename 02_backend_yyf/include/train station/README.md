# 列车与站台模块

生产实现全部位于本目录的头文件中，保持工程原有的“头文件内联 + 单一主翻译单元”结构。

## 目录

- `train/`：固定/动态排班、列车到发、折返、事件 49–54、车底和停站事实。
- `station/`：车站、站台股道、折返线、屏蔽门、同站换乘和连续坐标站台地图。
- `shared/`：线路拓扑、区间占用、`key=value` 配置和公共类型。
- `config/`：可直接传给 `main.exe --config` 的示例配置。

## 启动

```bat
build.bat
main.exe --config "include\train station\config\default.conf" --duration 11000
```

主程序是唯一生产启动入口。乘客计划固定读取 `passenger_schedule.csv`，总报告固定写入
`output/simulation_report.txt`。

启动参数：

- `--config`：线路/车站配置，省略时使用内置 20 站默认值。
- `--timetable`：指定固定时刻表 CSV，并自动切换到 `timetable` 模式。
- `--duration`：仿真秒数，默认 11000。
- `--steps`：最大迭代步数，默认 1000000。

固定时刻表示例：

```bat
main.exe --config "include\train station\config\timetable.conf" --duration 11000
```

## 固定列车时刻表

乘客计划 `passenger_schedule.csv` 不是列车时刻表。列车时刻表是单独的 CSV，
最小示例见 `config/timetable.example.csv`，11000 秒完整默认时刻表见
`config/timetable.default.csv`。CSV 必须包含以下列：

```text
service_id,train_no,direction,stop_index,station_id,arrival_time,departure_time,min_dwell,stop_flag
```

- `service_id`：唯一乘务 ID。
- `train_no`：显示列车号，同一乘务内必须一致。
- `direction`：`up` 或 `down`。
- `stop_index`：从 0 开始连续递增。
- `station_id`：必须与线路完整站序一致。
- `arrival_time` / `departure_time`：相对仿真起点的时间，支持秒、`MM:SS`、`HH:MM:SS`。
- `min_dwell`：停站作业最小时间。
- `stop_flag`：`1` 停车办客，`0` 计划越站。

`timetable` 模式规则：

- 与乘客计划一致，CSV 按首个站次计划时刻排序，仿真每个 `Tick` 用时间游标消费当前已到期的乘务；不会在初始化时一次性生成全部启动事件。
- 列车在乘务首站计划到站时创建，不提前登记在线。
- 实际离站取 `max(计划离站, 实际到站 + min_dwell)`，且必须等待上下车状态转移完成。
- 下一站实际到站取 `max(计划到站, 实际离站 + 最小运行时分)`。
- 时刻表有区间余量时可恢复部分或全部晚点；没有余量时按能力晚到并记录。
- 系统不会提前离站，也不会通过跳过作业或空间跳变强制准点。
- 第一版固定模式不支持与动态折返同时开启，要求 `line.turnback.enabled=0`。

配置键：

```text
line.schedule.mode=dynamic|timetable
line.schedule.file=相对工作目录的时刻表路径
line.schedule.on_time_tolerance=60
```

默认仍为 `dynamic`，保持原动态排班行为。

列车/站台调试分类：

| 中文分类 | ASCII 别名 | 覆盖内容 |
|---|---|---|
| `列车初始化` | `train-init` | 配置、线路拓扑、车站/区间/车底与首轮事件建立 |
| `列车到发` | `train-arrival` | 事件 50/51 调度、到站、停站、离站、终点销毁 |
| `列车资源` | `train-resource` | 站台股道、正线区间、车底和孤儿资源释放 |
| `折返换乘` | `turnback-transfer` | 事件 52/53/54、折返线、反向股道与同站反向换乘 |
| `跳站影响` | `skip-impact` | 跳站登记、车内下车记录顺延和站台等待影响 |
| `列车停站` | `train-stop` | 停站事实、上下车计数、停站时分和晚点记录 |
| `等待超时` | `wait-timeout` | 站台等待超时与弃乘归因 |
| `列车异常` | `train-abnormal` | 跳站、掉线清退、折返失败和缺失对象 |
| `站台社会力` | `station-social-force` | 站台连续移动、门洞行进与上车完成 |
| `状态转移开始` | `status-start` | 事件 44 状态转移启动 |
| `状态转移结束` | `status-end` | 事件 44 状态转移结束 |
| `上车处理` | `boarding` | 事件 19 上车调度和窗口 |
| `下车处理` | `alighting` | 事件 26 下车调度和清车 |
| `离站处理` | `leave-station` | 事件 33 出站调度 |
| `异常事件` | `abnormal-event` | 疏散及异常事件执行 |
| `事件队列` | `event-queue` | 事件入队、重排和丢弃 |
| `错误` | `error` | 事件入队、资源更新和输入配置错误 |

当前 `src/main.cpp` 使用固定的 `enableTrainStationDebug` 开关启用上述列车/站台分类。
日志写入总报告 `output/simulation_report.txt` 的“调试日志”部分，不新增或移动输出文件。

总报告新增“时刻表执行”区，输出计划/启动/完成服务数、离站样本数、离站正点率、
平均/最大到发晚点以及提前离站数。

## 验证

```bat
verify\train_station\build_tests.bat
```

验证目录保持独立，不参与主程序构建。
