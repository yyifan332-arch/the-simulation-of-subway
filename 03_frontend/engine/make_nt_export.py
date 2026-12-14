# -*- coding: utf-8 -*-
"""
把 03_frontend/engine/test01_export.cpp 移植成 nt_export.cpp（新 test01 单后端主机）。

为什么是"移植"而不是"重写"
--------------------------
实测确认新 test01 的公开 API 与旧版差异极小：
    · 删除：Groups / SetGroupMode（分组整块移除）
    · 新增：SetTrainDataPaths / ForceDefaultTrainTimetable / LineStationCount /
            LoadManualCommands / SetTrainPositionLivePath / SetStationMovementEnabled /
            OutputTrainRunGraph / OutputTrainSetUsage / OutputTrainPositions
    · 不变：Passengers / Station*Queues / StationPedestrianPools / StationMaps /
            Tick / ProcessDueEvents / CalculateStats / Stats / ConditionValues /
            CurrentTime / CurrentStep / SimulationTime / MaxSteps / NextTrainID
所以乘客侧那 18 个键的导出逻辑可以几乎原样复用，本次只做 5 处机械补丁。

本脚本是幂等的：重复运行会先还原备份再打补丁。
"""
import io
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'test01_export.cpp')
BAK = os.path.join(HERE, '_archive', 'test01_export.cpp.orig')
DST = os.path.join(HERE, 'nt_export.cpp')

PATCHES = []


def patch(text, old, new, tag, expect=1):
    n = text.count(old)
    if n != expect:
        sys.stderr.write('[FAIL] 补丁 <%s> 期望命中 %d 处，实际 %d 处\n' % (tag, expect, n))
        sys.exit(2)
    PATCHES.append(tag)
    return text.replace(old, new)


def main():
    if not os.path.isfile(SRC):
        sys.stderr.write('[err] 源文件不存在: %s\n' % SRC)
        return 2

    with io.open(SRC, 'r', encoding='utf-8') as f:
        t = f.read()

    orig = t

    # ---- 补丁 1：站数从编译期常量改成运行期变量 ----
    t = patch(t,
        '#ifdef _WIN32\n#include <windows.h>\n#endif\n',
        '#ifdef _WIN32\n#include <windows.h>\n#endif\n'
        '\n'
        '// ============================================================================\n'
        '//  换代适配层（nt）：旧 test01 的 LINE_STATION_COUNT 是编译期常量 20；\n'
        '//  新 test01 的站数由线路 CSV 在 Initialize() 里决定，所以这里改成运行期变量。\n'
        '//  保持同名，是为了让下面几千行导出代码一行都不用动。\n'
        '// ============================================================================\n'
        'static int g_stationCount = 20;   // Initialize() 之后被 sim.LineStationCount() 覆盖\n'
        '#define LINE_STATION_COUNT g_stationCount\n'
        '\n'
        '// 新后端的候车队列按 (站台, 槽位) 分键（门旁垂直队列按槽位排队）；\n'
        '// 这里按站台聚合，保持与旧版「每站一个队列」同口径，前端字段语义不变。\n'
        'static int NtWaitingCount(const std::map<std::pair<int,int>, std::vector<QueueEntry> >& q,\n'
        '                          int station)\n'
        '{\n'
        '    int n = 0;\n'
        '    for (std::map<std::pair<int,int>, std::vector<QueueEntry> >::const_iterator it = q.begin();\n'
        '         it != q.end(); ++it)\n'
        '        if (it->first.first == station) n += (int)it->second.size();\n'
        '    return n;\n'
        '}\n',
        'stationCount->runtime')

    # ---- 补丁 2：Options 增加线路/时刻表路径 ----
    t = patch(t,
        '    std::string schedule;\n    std::string outDir;\n',
        '    std::string schedule;\n    std::string outDir;\n'
        '    std::string line;        // nt：线路/站台 CSV（新后端新增）\n'
        '    std::string timetable;   // nt：时刻表 CSV（新后端新增）\n',
        'Options:line/timetable')

    # ---- 补丁 3：参数解析 ----
    t = patch(t,
        '        else if (a == "--trace-step" && hasNext) opt.traceStep = std::atoi(argv[++i]);\n',
        '        else if (a == "--trace-step" && hasNext) opt.traceStep = std::atoi(argv[++i]);\n'
        '        // ---- nt：新后端的线路/时刻表导入（两者都给才生效）----\n'
        '        else if (a == "--line" && hasNext) opt.line = argv[++i];\n'
        '        else if (a == "--timetable" && hasNext) opt.timetable = argv[++i];\n',
        'argv:--line/--timetable')

    # ---- 补丁 4：先留住用户请求的轨迹站，Initialize 后按真实站数再裁一次 ----
    t = patch(t,
        '    // ---- 轨迹站号裁剪（test01 固定 20 站；越界站直接裁掉而不是越界写数组）----\n',
        '    // ---- 轨迹站号裁剪：Initialize 前先用默认 20 站粗裁，真正的站数要等 Initialize ----\n'
        '    const std::vector<int> traceReqRaw = opt.traceStations;\n',
        'traceReqRaw:capture')

    # ---- 补丁 5：Initialize 之后取真实站数、重裁轨迹站、删掉分组调用 ----
    t = patch(t,
        '    sim.Initialize();\n'
        '    sim.SetGroupMode(opt.groupMode == 0 ? GROUP_MODE_NONE : GROUP_MODE_BY_SEGMENT);\n',
        '    // ---- nt：线路/时刻表；两者都没给就走后端内置默认模型（20 站/200s/30s/100s）----\n'
        '    if (!opt.line.empty() && !opt.timetable.empty())\n'
        '        sim.SetTrainDataPaths(opt.line, opt.timetable);\n'
        '    sim.Initialize();\n'
        '\n'
        '    // 站数以线路 CSV 为准（没有 CSV 时后端回默认 20）\n'
        '    g_stationCount = sim.LineStationCount();\n'
        '    {\n'
        '        std::vector<int> traced;\n'
        '        for (size_t i = 0; i < traceReqRaw.size(); ++i) {\n'
        '            const int st = traceReqRaw[i];\n'
        '            if (st < 1 || st > g_stationCount) continue;\n'
        '            if (std::find(traced.begin(), traced.end(), st) == traced.end()) traced.push_back(st);\n'
        '        }\n'
        '        if (traced.empty()) traced.push_back(g_stationCount);\n'
        '        opt.traceStations = traced;\n'
        '    }\n'
        '\n'
        '    // ---- nt：新后端没有分组实体（PassengerGroup / GroupManager 整块移除）----\n'
        '    //   原先的 sim.SetGroupMode(...) 删除；opt.groupMode 仅作为「本次不具备」记录进 scenario。\n',
        'Initialize:stationCount+noGroup')

    # ---- 补丁 6：groups.total 不再读 sim.Groups ----
    t = patch(t,
        'ds << "\\"groups\\":{\\"total\\":" << (int)sim.Groups.size()',
        'ds << "\\"groups\\":{\\"total\\":" << 0   // nt：无分组实体',
        'groups.total->0')

    # ---- 补丁 7：meta 标识改成单后端 ----
    t = patch(t,
        '<< "\\"engine\\":" << J("test01") << ","',
        '<< "\\"engine\\":" << J("nt") << ","',
        'meta.engine->nt')
    t = patch(t,
        '<< "\\"engineVersion\\":" << J("test01/original") << ","',
        '<< "\\"engineVersion\\":" << J("test01-v2/coupled") << ","',
        'meta.engineVersion')

    # ---- 补丁 8：usage 增补两个参数 ----
    t = patch(t,
        '"  --trace-step N        轨迹采样步长（秒，默认 1）\\n"',
        '"  --trace-step N        轨迹采样步长（秒，默认 1）\\n"\n'
        '        "  --line FILE           线路/站台 CSV（新后端；与 --timetable 同时给才生效）\\n"\n'
        '        "  --timetable FILE      时刻表 CSV（新后端；不给则用内置默认模型）\\n"',
        'usage:new-flags')

    # ---- 补丁 9/10：候车队列键从 int 变成 pair<int,int>，两处改聚合 ----
    t = patch(t,
        '                std::map<int, std::vector<QueueEntry> >::const_iterator wi = sim.StationWaitingQueues.find(s);\n'
        '                vWait.push_back(wi == sim.StationWaitingQueues.end() ? 0 : (int)wi->second.size());\n',
        '                vWait.push_back(NtWaitingCount(sim.StationWaitingQueues, s));   // nt：(站,槽)聚合\n',
        'waitingMap:series')

    t = patch(t,
        '            std::map<int, std::vector<QueueEntry> >::const_iterator wIt = sim.StationWaitingQueues.find(s);\n',
        '            const int ntWaitCnt = NtWaitingCount(sim.StationWaitingQueues, s);   // nt：(站,槽)聚合\n',
        'waitingMap:stations:decl')
    t = patch(t,
        '<< ",\\"waitingQueue\\":" << (wIt == sim.StationWaitingQueues.end() ? 0 : (int)wIt->second.size())',
        '<< ",\\"waitingQueue\\":" << ntWaitCnt',
        'waitingMap:stations:use')

    # ---- 补丁 11：新几何取消了 MARGIN / ARRIVE_X，车体边缘本身就是上下车目标点 ----
    t = patch(t,
        '<< ",\\"doorTrainMargin\\":" << F(PLATFORM_DOOR_TRAIN_MARGIN)',
        '<< ",\\"doorTrainMargin\\":" << F(0.0f)   // nt：新几何无到达余量',
        'geom:margin')
    t = patch(t,
        '<< ",\\"doorTrainArriveX\\":" << F(PLATFORM_DOOR_TRAIN_ARRIVE_X)',
        '<< ",\\"doorTrainArriveX\\":" << F(PLATFORM_UP_DOOR_TRAIN_X)   // nt：与 doorTrainX 同值',
        'geom:arriveX:float')
    t = patch(t,
        '<< ",\\"doorTrainArriveX\\":" << (int)(PLATFORM_DOOR_TRAIN_ARRIVE_X * 100)',
        '<< ",\\"doorTrainArriveX\\":" << (int)(PLATFORM_UP_DOOR_TRAIN_X * 100)   // nt：与 doorTrainX 同值',
        'geom:arriveX:cm')

    # ---- 补丁 12：新后端没有分组实体，GroupID 字段已移除 ----
    t = patch(t,
        '<< ",\\"gid\\":" << p.GroupID',
        '<< ",\\"gid\\":" << -1   // nt：无分组实体，恒 -1（前端显示「未分组」）',
        'passenger:GroupID->-1')

    # ================= 运营侧接入（增量 2）=================
    # ---- 补丁 13：把能力边界表换成"新后端真实缺什么" ----
    t = patch(t,
        '    MarkNotApplied("station-count",\n'
        '        "test01 原件的 LINE_STATION_COUNT 是编译期常量（Implementation/TrainModel.h），"\n'
        '        "没有 SetLineStationCount；本主机固定按 20 站运行，拓扑必须与 yyf 侧一致才能合并");\n'
        '    MarkNotApplied("timetable-import",\n'
        '        "test01 没有 TrainTimetable / 固定时刻表模式（那是 yyf 的 train station/ 模块），"\n'
        '        "列车只能按内核 TrainModel 的规则式 200 s 间隔生成");\n'
        '    MarkNotApplied("turnback-tracks",\n'
        '        "test01 没有股道/折返线/车底三态（yyf 的 Station/TrainSet 才建模），折返能力只在运营侧（yyf）");\n'
        '    MarkNotApplied("formation",\n'
        '        "test01 的编组/定员是编译期常量（COND_TRAIN_CAR_COUNT=4、TRAIN_CAPACITY_DEFAULT=2000），"\n'
        '        "没有可变编组接口");\n'
        '    MarkNotApplied("walk-heterogeneity",\n'
        '        "test01 的走行异质性（SF_V0_BASE/SF_V0_JITTER）是编译期常量，无运行期 setter");\n'
        '    MarkNotApplied("conflict-simulation",\n'
        '        "test01 没有冲突识别/疏解模块；冲突视图由前端在数据集上做约束校核");\n',
        '    // 单后端方案下这张表必须诚实：只列**本后端真的没有**的能力。\n'
        '    MarkNotApplied("group-mode",\n'
        '        "本后端已移除 PassengerGroup/GroupManager（可嵌套乘客组整块删除），"\n'
        '        "groups.list 恒空、Passenger::GroupID 恒 -1");\n'
        '    MarkNotApplied("perturb-injection",\n'
        '        "本后端没有外部扰动注入入口：掉线/疏散/跳站函数已实现但全树无调用点；"\n'
        '        "人工干预只支持 HOLD（延长停站）与 FAULT（清客退出服务）");\n'
        '    MarkNotApplied("skip-stop",\n'
        '        "跳站执行（TriggerSkipStation）已实现但无调用点；时刻表的「通过」列只决定是否办客");\n'
        '    MarkNotApplied("door-switch-timeline",\n'
        '        "不导出 doorSwitch 事件序列：门洞三态时序在 series.doorOpen 与 trace_*.doorRuns 里，"\n'
        '        "events.doorSwitch 固定 0");\n'
        '    MarkNotApplied("late-propagation",\n'
        '        "HOLD 只改离站时刻、不传播晚点：各站到站事件在 Initialize 时已按计划时刻定死，"\n'
        '        "「方案对比」的晚点传播口径不成立");\n'
        '    MarkNotApplied("walk-heterogeneity",\n'
        '        "走行异质性（SF_V0_BASE / SF_V0_JITTER）是编译期常量，无运行期 setter");\n'
        '    MarkNotApplied("conflict-simulation",\n'
        '        "本后端没有冲突识别/疏解模块；区间占用只告警不阻断，冲突视图由前端在数据集上做约束校核");\n',
        'capability:truthful')

    # ---- 补丁 14：引入运营侧导出头 ----
    t = patch(t,
        'int main(int argc, char** argv)\n{\n',
        '#include "nt_ops_export.h"\n\nint main(int argc, char** argv)\n{\n',
        'include:nt_ops_export')

    # ---- 补丁 15：TrainID → ServiceID 映射表（逐刻采样）----
    #     ★ 同时逐刻归因上下车：内核在乘客下车离站后会把 TrainID 复位 -1，
    #       所以「结束后按 TrainID 反推」只能捞到末刻在途的人（实测 30170 里只有 263）。
    t = patch(t,
        '    const std::chrono::steady_clock::time_point real0 = std::chrono::steady_clock::now();\n',
        '    // 后端按「车次」记运行记录，而乘客只记「列车实体 ID」；逐刻采样建立映射\n'
        '    std::map<int, int> svcOfTrain;\n'
        '    // 上下车归属：只能在乘客还在车上时归因（下车后 TrainID 被复位为 -1）\n'
        '    std::map<std::pair<int,int>, int> ntBoarded, ntAlighted;\n'
        '    std::set<int> ntAttributed;\n'
        '    const std::chrono::steady_clock::time_point real0 = std::chrono::steady_clock::now();\n',
        'svcOfTrain:decl')
    t = patch(t,
        '        sim.Tick(sim.CurrentTime);\n'
        '        sim.ProcessDueEvents();\n'
        '        CheckWaitTimeout(sim, sim.CurrentTime);\n',
        '        sim.Tick(sim.CurrentTime);\n'
        '        sim.ProcessDueEvents();\n'
        '        CheckWaitTimeout(sim, sim.CurrentTime);\n'
        '        for (std::map<int, Train>::const_iterator ntTi = sim.Trains.begin();\n'
        '             ntTi != sim.Trains.end(); ++ntTi)\n'
        '            svcOfTrain[ntTi->second.TrainID] = ntTi->second.ServiceID;\n'
        '        // 每 30 仿真秒归因一次上下车（最短单程 200 s 以上，30 s 不会漏）\n'
        '        if (sim.CurrentTime % 30 == 0)\n'
        '            NtAttributeOnce(sim, svcOfTrain, ntAttributed, ntBoarded, ntAlighted);\n',
        'svcOfTrain:sample')

    # ---- 补丁 16：stats 之前先把运营侧算出来（并补一次收尾归因） ----
    t = patch(t,
        '        // stats\n        ds << "\\"stats\\":{"\n',
        '        // 收尾再归因一次，捞住最后 30 s 内上车的乘客\n'
        '        NtAttributeOnce(sim, svcOfTrain, ntAttributed, ntBoarded, ntAlighted);\n'
        '        // 运营侧聚合只算一遍：stats 的 peakOnboard/trainCount 与后面三个运营键共用\n'
        '        const NtOpsData ntOps = NtComputeOps(sim, ntBoarded, ntAlighted);\n'
        '\n'
        '        // stats\n        ds << "\\"stats\\":{"\n',
        'stats:computeOps')
    t = patch(t,
        '<< "\\"totalRescheduleCount\\":" << sim.Stats.TotalRescheduleCount << "},\\n";',
        '<< "\\"totalRescheduleCount\\":" << sim.Stats.TotalRescheduleCount << ","\n'
        '           << "\\"peakOnboard\\":" << ntOps.peakOnboard << ","\n'
        '           << "\\"trainCount\\":" << ntOps.serviceCount << "},\\n";',
        'stats:peakOnboard+trainCount')

    # ---- 补丁 17：config.line / config.train（旧版由 yyf 提供） ----
    t = patch(t,
        '           << "{\\"id\\":" << COND_DOOR_CLEAR_SUM << ",\\"name\\":" << J("每车厢车门可通过人数")'
        ' << ",\\"value\\":" << COND_DOOR_CLEAR_SUM << "}"\n'
        '           << "]\\n";\n        ds << "},\\n";\n',
        '           << "{\\"id\\":" << COND_DOOR_CLEAR_SUM << ",\\"name\\":" << J("每车厢车门可通过人数")'
        ' << ",\\"value\\":" << COND_DOOR_CLEAR_SUM << "}"\n'
        '           << "],\\n";\n'
        '        // ---- nt：config.line / config.train 由内核的线路导入结果给出（必须在 config 闭合之前）----\n'
        '        NtWriteLineTrainConfig(ds, sim, LINE_STATION_COUNT);\n'
        '        ds << "},\\n";\n',
        'config:line+train')

    # ---- 补丁 18：三个运营键从空壳改成真导出 ----
    t = patch(t,
        '        ds << "\\"trains\\":[],\\n";\n'
        '        ds << "\\"timetable\\":{\\"serviceCount\\":0,\\"plannedTrains\\":0,\\"plan\\":[],\\"actual\\":[]},\\n";\n'
        '        ds << "\\"trainRecords\\":{\\"capacity\\":0,\\"oneWayTime\\":0,\\"stopsPerTrip\\":"\n'
        '           << LINE_STATION_COUNT << ",\\"list\\":[],\\"peakOnboard\\":0}\\n";\n',
        '        // ---- nt：运营侧三键由 TrainRunRecords / Trains 直接导出 ----\n'
        '        ds << "\\"perturbLog\\":[],\\n";\n'
        '        NtWriteOps(ds, sim, ntOps);\n',
        'ops:trains+timetable+trainRecords+perturbLog')

    # ---- 补丁 19：events 里的列车计数不再是硬编码 0 ----
    t = patch(t,
        '            ds << "\\"events\\":{\\"byEventID\\":{\\"19\\":" << boardRec << ",\\"26\\":" << alightRec << "},"\n',
        '            ds << "\\"events\\":{\\"byEventID\\":{\\"19\\":" << boardRec << ",\\"26\\":" << alightRec\n'
        '               << ",\\"50\\":" << ntOps.trainArrive << ",\\"51\\":" << ntOps.trainDepart\n'
        '               << ",\\"51x\\":" << ntOps.trainDestroy << "},"\n',
        'events:byEventID')
    t = patch(t,
        '               << "\\"trainArrive\\":0,\\"trainDepart\\":0,\\"trainDestroy\\":0,\\"doorSwitch\\":0,\\"skipStop\\":0,"\n',
        '               << "\\"trainArrive\\":" << ntOps.trainArrive\n'
        '               << ",\\"trainDepart\\":" << ntOps.trainDepart\n'
        '               << ",\\"trainDestroy\\":" << ntOps.trainDestroy\n'
        '               << ",\\"doorSwitch\\":0,\\"skipStop\\":0,"\n',
        'events:trainCounters')

    # ---- 补丁 20：顺手写一份后端自带的文本报告（⑯ 报告视图的「引擎原文」）----
    t = patch(t,
        '    // ========================================================================\n'
        '    //  导出 1：dataset.json（乘客侧切片；运营侧字段留空，由合并层填 yyf）\n'
        '    // ========================================================================\n',
        '    // ---- nt：后端自带的文本报告（基本参数 / 乘客 / 时间 / 事件 / 列车统计）----\n'
        '    //   ⑯ 报告视图的「引擎原文」读的就是这一份，不走数据集。\n'
        '    sim.OutputToFile(dir + "simulation_report.txt", false);\n'
        '\n'
        '    // ========================================================================\n'
        '    //  导出 1：dataset.json（单后端：19 键全由本主机写出）\n'
        '    // ========================================================================\n',
        'report:output-to-file')

    assert t != orig

    os.makedirs(os.path.dirname(BAK), exist_ok=True)
    if not os.path.isfile(BAK):
        shutil.copy2(SRC, BAK)

    with io.open(DST, 'w', encoding='utf-8', newline='\n') as f:
        f.write(t)

    print('已生成 %s（%d 字节）' % (DST, len(t.encode('utf-8'))))
    print('应用补丁 %d 处：' % len(PATCHES))
    for x in PATCHES:
        print('  - ' + x)
    return 0


if __name__ == '__main__':
    sys.exit(main())
