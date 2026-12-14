# -*- coding: utf-8 -*-
"""
engine_host.py —— test01 引擎适配层（新前端与后端引擎之间的唯一桥梁）

职责边界（与旧版前端 engine/adapter.py 的思想一致，但对象只剩一个）：
  · 定位 test01（只读后端引擎）
  · 编译/运行 test01 的引擎主机（frontend_test01/engine/tf_export.cpp）
  · 解析 test01 自身产出的静态口径文件（output/platform_structure.txt 等）
  · 解析 test01 的需求输入（passenger_schedule.csv）
  · 对外只暴露 dataset()/passengers()/series()/trace()/structure()/schedule()/health()

**本文件不重新实现任何仿真逻辑**：所有仿真量都来自 test01 的引擎。
"""
import csv
import io
import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time


# ---------------------------------------------------------------------------
# 路径
# ---------------------------------------------------------------------------
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # 03_frontend/
ROOT = os.path.dirname(BASE)                                         # 工作区根
TEST01 = os.path.join(ROOT, '01_backend_test01')                     # ★ 在役后端（新 test01，单后端）
YYF = os.path.join(ROOT, '02_backend_yyf')                           # 已退役：仅保留常量，不进流水线
DATA = os.path.join(BASE, 'data')
ENGINE_DIR = os.path.join(BASE, 'engine')
HARNESS_SRC = os.path.join(ENGINE_DIR, 'nt_export.cpp')   # [nt] 单后端主机
HARNESS_EXE = os.path.join(ENGINE_DIR, 'nt_export.exe')   # [nt]
BASELINE_SRC = os.path.join(ENGINE_DIR, '_archive', 'tf_export.cpp')  # 旧主机（归档，仅对拍）
BASELINE_EXE = os.path.join(ROOT, 'build', 'baseline', 'tf_export.exe')

# ---- yyf 只有 **一条 -I**：include 是一棵自洽的树 ----
# 与 WuDR 的 9 条"顺序不可调换"的 -I 相比，这是本次换代最实在的工程收益：
# 没有同名 header guard 冲突，也没有"改一份忘另一份"的双副本。
NT_INCLUDES = [os.path.join(TEST01, 'include')]   # [nt] 在役后端只有一条 -I
YYF_INCLUDES = NT_INCLUDES          # 兼容旧名字：现在指向在役后端
# 默认需求表：从 01_backend 复制过来的 4 万行有效计划（01_backend 原件一个字节未动）
DEFAULT_SCHEDULE = os.path.join(DATA, 'schedules', 'default.csv')

# [nt] 单后端场景档案：后端要的三份 CSV + 默认仿真时长都在这里，
#      改数据文件 = 改这个 json，不用改 Python。
NT_PROFILE_PATH = os.path.join(DATA, 'nt_profile.json')
NT_PROFILE_DEFAULT = {
    'name': '默认模型',
    'line': '', 'timetable': '', 'schedule': '',
    'simSeconds': 11000,
    'traceStations': [5, 12, 17], 'traceFrom': 300, 'traceTo': 2400, 'traceStep': 1,
    'seriesStep': 10, 'stageSeconds': 900,
}
_NOT_APPLIED = []          # 本次运行里「声明了但本后端做不到」的场景参数


def nt_profile():
    """读 data/nt_profile.json；缺失或损坏都退回内置默认模型（不让服务起不来）。"""
    p = dict(NT_PROFILE_DEFAULT)
    try:
        with io.open(NT_PROFILE_PATH, 'r', encoding='utf-8') as f:
            raw = json.load(f)
        if isinstance(raw, dict):
            for k, v in raw.items():
                if k in p and v not in (None, ''):
                    p[k] = v
    except Exception:
        pass
    # 相对路径按工作区根解析，绝对路径原样用
    for k in ('line', 'timetable', 'schedule'):
        if p.get(k) and not os.path.isabs(p[k]):
            p[k] = os.path.join(ROOT, p[k].replace('/', os.sep))
    return p


def _mark_not_applied(reason):
    if reason not in _NOT_APPLIED:
        _NOT_APPLIED.append(reason)


def _line_csv_station_count(prof):
    """数一下线路 CSV 有几个站（只看行数，不解析列；用于界面上如实报站数）。"""
    try:
        with io.open(prof.get('line') or '', 'r', encoding='utf-8-sig') as f:
            n = sum(1 for ln in f if ln.strip())
        return max(0, n - 1)
    except Exception:
        return '?'


def stamp_not_applied():
    """把本次「声明了但没生效」的场景参数写进 dataset.scenario.notApplied。

    后端自己的 notApplied 是内建能力边界；这里补的是「前端发了、后端没有入口」的口径，
    两者合在一起，⑫ 引擎视图才能如实告诉用户哪些旋钮这次没起作用。
    """
    if not _NOT_APPLIED:
        return
    path = os.path.join(DATA, 'dataset.json')
    if not os.path.isfile(path):
        return
    try:
        with io.open(path, 'r', encoding='utf-8') as f:
            ds = json.load(f)
        sc = ds.setdefault('scenario', {})
        na = sc.get('notApplied')
        if isinstance(na, dict):
            merged = dict(na)
        else:
            merged = {}
        for r in _NOT_APPLIED:
            key = r.split('：')[0]
            merged[key] = r
        sc['notApplied'] = merged
        with io.open(path, 'w', encoding='utf-8') as f:
            f.write(json.dumps(ds, ensure_ascii=False))
    except Exception:
        pass


COMPILER_CANDIDATES = [
    r'D:\MinGW64\bin\g++.exe',
    r'C:\MinGW64\bin\g++.exe',
    r'D:\dev-c++\Dev-Cpp\MinGW64\bin\g++.exe',
    r'C:\msys64\mingw64\bin\g++.exe',
    r'C:\MinGW\bin\g++.exe',
    r'C:\TDM-GCC-64\bin\g++.exe',
]

# ---------------------------------------------------------------------------
# 线路拓扑（运行期站数）
# ---------------------------------------------------------------------------
# 【为什么会有这一组常量】站数原先是引擎的**编译期常量**（LINE_STATION_COUNT = 20），
#   线路拓扑因此不可变：增删车站必须改 C++ 再重编译，界面上只能标注"不支持"。
#   现在内核把它改成运行期可配（LineStation/Line.h::SetLineStationCount），
#   引擎主机用 --station-count 接收；这里保存"当前生效的拓扑"，
#   让"改一次拓扑"对**之后所有跑引擎的路径**粘性生效
#   （同步跑 / 异步作业 / 冲突疏解重跑 / 适应度 / RL —— 它们都走 _build_engine_cmd）。
TOPOLOGY_DEFAULT = 20          # 与内核默认值一致：不设拓扑时逐位复现旧结果
TOPOLOGY_MIN = 2               # 内核要求 >= 2（至少一个区间）
TOPOLOGY_MAX = 64              # 内核上限（LINE_STATION_COUNT_MAX）
LINE_TOPO_FILE = os.path.join(DATA, 'line_topology.json')
SCHEDULE_DIR = os.path.join(DATA, 'schedules')
# ---- 实时调控（T 生效的全量重跑）----
# 目录布局（都在 data/ 下，全部是**前端自己的**簿记，不写后端目录）：
#   _control/baseline.json      基线数据集的逐字节副本（第一次下发时建立）
#   _control/baseline_meta.json  基线元信息（会话标识 / 建立时刻 / KPI / 当时的启动参数）
#   _control/history.json        方案历史（最近 10 条）
#   _control/last_params.json    最近一次成功运行的启动参数（跨进程重启可重放）
CONTROL_DIR = os.path.join(DATA, '_control')
CONTROL_BASELINE = os.path.join(CONTROL_DIR, 'baseline.json')
CONTROL_META = os.path.join(CONTROL_DIR, 'baseline_meta.json')
CONTROL_HISTORY = os.path.join(CONTROL_DIR, 'history.json')
CONTROL_LAST = os.path.join(CONTROL_DIR, 'last_params.json')
# 「本次会话」= 本进程的启动时刻。跨进程重启后旧基线可能对应另一份数据，
# 因此基线只在本会话内复用（见 _ensure_baseline）。
CONTROL_SESSION = time.strftime('%Y%m%d%H%M%S')
# 对比用的 6 个指标（与前端表格的 6 行一一对应，顺序即显示顺序）
CONTROL_KPI_KEYS = ('totalDeparted', 'totalAbandoned', 'averageWaitTime',
                    'averageTravelTime', 'peakOnboard', 'totalEventsProcessed')

_run_lock = threading.Lock()
_cache = {}
_cache_lock = threading.Lock()# 最近一次运行的**场景参数**（不含路径类参数）。疏解方案生成时会与它合并，
# 这样"执行并重跑"才是在**当前场景基础上**做调整，而不是退回默认场景。
_LAST_SCENARIO = {}
# 最近一次成功运行的**启动参数**（可直接下发；见「实时调控」）。
# 与 _LAST_SCENARIO 的区别：那个是"场景记录"（供展示/对比），这个是"启动参数"（可重放），
# 因此 T 生效的重跑才可能"在基线场景上只叠加一个动作"，而不是退回引擎默认场景。
_LAST_LAUNCH = {}
# 上一次运行的指标快照（用于"疏解前后对比"：冲突数只是约束校核，
# 真正的疏解效果要看服务指标）
_PREV_SNAPSHOT = {}


def _snapshot_now():
    ds = dataset(silent=True)
    if not ds:
        return {}
    st = ds.get('stats', {}) or {}
    tr = ds.get('trainRecords', {}) or {}
    meta = ds.get('meta', {}) or {}
    return {
        'stats': st, 'peakOnboard': tr.get('peakOnboard'),
        'trainCount': meta.get('trainCount'), 'trainsMade': (ds.get('scenario', {}) or {}).get('trainsMade'),
        'scenario': ds.get('scenario', {}),
        'at': time.strftime('%H:%M:%S'),
    }


# ---------------------------------------------------------------------------
# 探测
# ---------------------------------------------------------------------------
def find_compiler():
    for c in COMPILER_CANDIDATES:
        if os.path.isfile(c):
            return c
    for name in ('g++', 'g++.exe'):
        p = shutil.which(name)
        if p:
            return p
    return None


def test01_exists():
    """冻结基线是否存在（只读，供 A/B 对拍与历史产物展示）。"""
    return os.path.isdir(os.path.join(TEST01, 'include'))


def yyf_exists():
    """在役后端的源码树是否就位。缺它就没有任何可跑的引擎。"""
    return os.path.isfile(os.path.join(YYF, 'include', 'Simulation.h'))


# ---------------------------------------------------------------------------
# 线路拓扑（运行期站数）—— 读写 data/line_topology.json
# ---------------------------------------------------------------------------
def _read_topology_file():
    try:
        with io.open(LINE_TOPO_FILE, 'r', encoding='utf-8') as f:
            doc = json.load(f)
        return doc if isinstance(doc, dict) else {}
    except (IOError, OSError, ValueError):
        return {}


def _valid_count(n):
    try:
        n = int(n)
    except (TypeError, ValueError):
        return None
    if n < TOPOLOGY_MIN or n > TOPOLOGY_MAX:
        return None
    return n


def station_count():
    """当前线路站数。判据优先级：拓扑文件 > 数据集记录的站数 > 默认 20。

    为什么以拓扑文件为先：用户点了「应用」但还没重跑时，
    数据集里仍是旧站数；此时**下一次跑引擎必须用新站数**，
    否则"我改了拓扑却没生效"会变成一个说不清的静默失败。
    """
    # A pending topology edit is used only when it is newer than the current
    # dataset. This prevents a stale topology file from overriding a 23-station
    # nt dataset while still allowing a user edit to become sticky.
    n = _valid_count(_read_topology_file().get('stationCount'))
    if n is not None:
        try:
            topo_newer = (not os.path.isfile(os.path.join(DATA, 'dataset.json'))
                          or os.path.getmtime(LINE_TOPO_FILE)
                          >= os.path.getmtime(os.path.join(DATA, 'dataset.json')))
        except OSError:
            topo_newer = True
        if topo_newer:
            return n
    try:
        n = _valid_count((dataset() or {}).get('meta', {}).get('stationCount'))
        if n is not None:
            return n
    except Exception:
        pass
    return TOPOLOGY_DEFAULT


def _default_trace_stations(count):
    """默认轨迹站台。原来是固定 "5,12,17"；站数变少时必须裁到范围内。

    站数 > 17 时仍返回 5,12,17（不额外加站，避免改变既有数据集的产物集合）；
    站数 < 18 时按"裁掉越界站 + 补上终点站"处理，否则引擎会以"站号越界"硬失败。
    """
    count = _valid_count(count) or TOPOLOGY_DEFAULT
    if count == TOPOLOGY_DEFAULT:
        return '5,12,17'
    picked = [s for s in (5, 12, 17) if s <= count]
    if not picked:
        picked = [1]
    if count >= 2 and count not in picked:
        picked.append(count)
    out = []
    for s in picked:
        if s not in out:
            out.append(s)
    return ','.join(str(s) for s in out)


def _remap_station(sid, src_max, dst_max):
    """把源拓扑的站号按比例映射到目标拓扑（首末站严格对齐 1 与 N）。"""
    if src_max <= 1 or dst_max <= 1:
        return 1
    v = int(round((sid - 1) * (dst_max - 1) / float(src_max - 1))) + 1
    if v < 1:
        v = 1
    if v > dst_max:
        v = dst_max
    return v


def _ensure_topology_schedule(count):
    """返回该站数下应使用的需求计划表路径。

    · 20 站：**直接用引擎自带表** —— 与改动前逐位一致（不复制、不改写、不缓存）；
    · 其它站数：把自带表的站号按比例映射到 1..N，写成
      data/schedules/schedule_<N>st.csv 并缓存（源表更新时自动重建）。

    为什么要重映射而不是"让多出来的站空着"：站数一改，若不重映射，
    新增站永远没有乘客、被删站的乘客会被引擎静默丢弃（内核不校验站号范围）。
    按比例映射能保证"每一站都有到发需求"，跑出来的指标也才有意义。

    @return (path, error, info)；error 非空表示无法准备
    """
    # 需求表来源：优先用**前端自己的副本** data\schedules\default.csv（决策 D4）；
    # 只有它缺失时才回退到冻结基线里的原件（原件一个字节未动，供 A/B 对拍）。
    src = DEFAULT_SCHEDULE if os.path.isfile(DEFAULT_SCHEDULE) else os.path.join(TEST01, 'passenger_schedule.csv')
    count = _valid_count(count) or TOPOLOGY_DEFAULT
    if count == TOPOLOGY_DEFAULT:
        if not os.path.isfile(src):
            return None, '引擎自带需求计划表缺失：%s' % src, {}
        return src, None, {'source': os.path.basename(src), 'remapped': False, 'rows': 0, 'srcMaxStation': TOPOLOGY_DEFAULT}
    if not os.path.isfile(src):
        return None, '引擎自带需求计划表缺失：%s' % src, {}

    dst = os.path.join(SCHEDULE_DIR, 'schedule_%dst.csv' % count)
    try:
        if os.path.isfile(dst) and os.path.getmtime(dst) >= os.path.getmtime(src):
            return dst, None, {'source': os.path.basename(dst), 'remapped': True,
                               'rows': _count_rows(dst), 'srcMaxStation': TOPOLOGY_DEFAULT}
    except OSError:
        pass

    try:
        if not os.path.isdir(SCHEDULE_DIR):
            os.makedirs(SCHEDULE_DIR)
    except OSError as e:
        return None, '无法创建需求表目录：%s' % e, {}

    rows = []
    src_max = 0
    try:
        with io.open(src, 'r', encoding='utf-8', errors='replace') as f:
            f.readline()                     # 表头：与内核同口径，首行不参与解析
            for line in f:
                t = line.strip()
                if not t:
                    continue
                c = t.split(',')
                if len(c) < 3:
                    continue
                try:
                    st = int(float(c[1]))
                    ds = int(float(c[2]))
                except ValueError:
                    continue
                rows.append((c[0].strip(), st, ds,
                             c[3].strip() if len(c) > 3 and c[3].strip() else '600',
                             c[4].strip() if len(c) > 4 and c[4].strip() else '0'))
                if st > src_max:
                    src_max = st
                if ds > src_max:
                    src_max = ds
    except (IOError, OSError) as e:
        return None, '读取需求计划表失败：%s' % e, {}

    if src_max < 2:
        return None, '需求计划表的站号范围异常（最大站号 %s）' % src_max, {}

    out = []
    nudged = 0
    dropped = 0
    for (t, st, ds, w, mt) in rows:
        a = _remap_station(st, src_max, count)
        b = _remap_station(ds, src_max, count)
        if a == b:
            # 两个相邻站被压到同一站：向远离起点的方向挪一站，避免"起终站相同"的退化乘客
            if a < count:
                b = a + 1
            elif a > 1:
                b = a - 1
            if a == b:
                dropped += 1
                continue
            nudged += 1
        out.append('%s,%d,%d,%s,%s' % (t, a, b, w, mt))

    tmp = dst + '.tmp'
    try:
        with io.open(tmp, 'w', encoding='utf-8', newline='') as f:
            f.write('ArrivalTime,StartStationID,DestinationStationID,MaxWaitTime,MaxTransferCount\n')
            f.write('\n'.join(out))
            f.write('\n')
        if os.path.isfile(dst):
            os.remove(dst)
        os.rename(tmp, dst)
    except (IOError, OSError) as e:
        return None, '写入重映射需求表失败：%s' % e, {}

    return dst, None, {'source': os.path.basename(dst), 'remapped': True,
                       'rows': len(out), 'nudged': nudged, 'dropped': dropped,
                       'srcMaxStation': src_max}


def _count_rows(path):
    try:
        n = 0
        with io.open(path, 'r', encoding='utf-8', errors='replace') as f:
            f.readline()
            for _line in f:
                if _line.strip():
                    n += 1
        return n
    except (IOError, OSError):
        return 0


def line_topology():
    """当前线路拓扑的完整口径（给界面与自检看）。"""
    count = station_count()
    sched, err, info = _ensure_topology_schedule(count)
    ds = dataset() or {}
    meta = ds.get('meta') or {}
    applied = meta.get('stationCount')
    one_way = 100 * (count - 1) + 30 * count        # 站间 100 s + 站停 30 s（与主机同口径）
    return {
        'ok': err is None,
        'error': err or '',
        'stationCount': count,
        'datasetStationCount': applied,
        'needsRun': applied != count,
        'min': TOPOLOGY_MIN,
        'max': TOPOLOGY_MAX,
        'default': TOPOLOGY_DEFAULT,
        'oneWaySec': one_way,
        'serviceIntervalSec': 200,
        'schedule': os.path.relpath(sched, BASE) if sched else '',
        'scheduleInfo': info,
        'scheduleWarning': '' if count == TOPOLOGY_DEFAULT else
                           '当前站数不是 20：需求表已按比例重映射（每站都有到发需求），'
                           '因此乘客总量与 20 站口径不可直接横向比较',
        'traceStations': _default_trace_stations(count),
        'where': '运行期拓扑（内核 SetLineStationCount + 引擎主机 --station-count）',
        'note': '站数 2..64；端站自动具备折返条件，中部站（N/2）自动具备越行条件；'
                '站间时分(100s)与站停(30s)是线路级常量，暂不随拓扑变化',
    }


def set_line_topology(count):
    """设置线路站数（粘性生效）。不自动重跑仿真 —— 重跑由调用方显式发起。"""
    n = _valid_count(count)
    if n is None:
        return {'ok': False,
                'error': '站数必须是 %d..%d 之间的整数（收到：%r）' % (TOPOLOGY_MIN, TOPOLOGY_MAX, count)}
    sched, err, info = _ensure_topology_schedule(n)
    if err:
        return {'ok': False, 'error': err}
    # 站数变小时，把**越界站台**的轨迹文件删掉。
    # 不删的话：dataset.traceMeta 里已经没有该站，但 data/trace_17.json 还在，
    # 于是 /api/trace/17 仍能返回一份"属于旧拓扑"的轨迹 —— 静默的假数据。
    removed = []
    try:
        for name in os.listdir(DATA):
            if not (name.startswith('trace_') and name.endswith('.json')):
                continue
            mid = name[len('trace_'):-len('.json')]
            try:
                st = int(mid)
            except ValueError:
                continue
            if st > n:
                os.remove(os.path.join(DATA, name))
                removed.append(name)
    except OSError:
        pass
    doc = {
        'stationCount': n,
        'schedule': os.path.relpath(sched, BASE),
        'scheduleInfo': info,
        'updatedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
        'note': '由 POST /api/line/topology 写入；下一次跑引擎即按该站数执行',
    }
    try:
        if not os.path.isdir(DATA):
            os.makedirs(DATA)
        with io.open(LINE_TOPO_FILE, 'w', encoding='utf-8') as f:
            f.write(json.dumps(doc, ensure_ascii=False, indent=1))
    except (IOError, OSError) as e:
        return {'ok': False, 'error': '写入拓扑文件失败：%s' % e}
    doc2 = line_topology()
    doc2['removedTraces'] = removed
    return doc2



def _stat(path):
    try:
        st = os.stat(path)
        return {'path': path, 'size': st.st_size, 'mtime': int(st.st_mtime)}
    except OSError:
        return None


def artifacts():
    """[nt] 在役后端（新 test01）自己的产物清单（用于「引擎」视图如实展示）。"""
    out = []
    prof = nt_profile()
    checks = [
        ('仿真报告原文', os.path.join(DATA, 'simulation_report.txt')),
        ('线路/站台 CSV', prof.get('line') or ''),
        ('时刻表 CSV', prof.get('timetable') or ''),
        ('需求计划表', prof.get('schedule') or ''),
        ('引擎主机源码 nt_export.cpp', os.path.join(ENGINE_DIR, 'nt_export.cpp')),
        ('运营侧导出头 nt_ops_export.h', os.path.join(ENGINE_DIR, 'nt_ops_export.h')),
        ('主控头文件 Simulation.h', os.path.join(TEST01, 'include', 'Simulation.h')),
        ('列车模块 TrainModel.h', os.path.join(TEST01, 'include', 'train', 'TrainModel.h')),
        ('作者原入口 main.cpp', os.path.join(TEST01, 'src', 'main.cpp')),
        ('场景档案 nt_profile.json', NT_PROFILE_PATH),
    ]
    for label, p in checks:
        if not p:
            continue
        s = _stat(p)
        if s:
            s['label'] = label
            s['name'] = os.path.relpath(p, ROOT) if p.startswith(ROOT) else p
            out.append(s)
    return out


def data_files():
    """真实数据文件清单，供资产视图按大小与更新时间展示。"""
    names = [
        ('dataset.json', '19 键核心数据集'),
        ('passengers.json', '全量乘客明细'),
        ('series.json', '逐采样时序'),
        ('report.json', '结构化报告'),
        ('report.txt', '文本报告'),
        ('report.md', 'Markdown 报告'),
        ('report_metrics.csv', '指标 CSV'),
        ('schedule_summary.json', '需求聚合'),
    ]
    out = []
    for name, purpose in names:
        st = _stat(os.path.join(DATA, name))
        if st:
            st.update({'name': name, 'label': name, 'purpose': purpose})
            out.append(st)
    for tr in trace_index():
        name = 'trace_%s.json' % tr.get('station')
        st = _stat(os.path.join(DATA, name))
        if st:
            st.update({'name': name, 'label': name,
                       'purpose': '站台轨迹 · %s 人' % tr.get('passengerCount')})
            out.append(st)
    return out


def capability_matrix():
    """能力边界矩阵。"""
    return [{'feature': f, 'support': s, 'evidence': e} for f, s, e in C_CAPABILITY]


def executables():
    out = []
    checks = [
        ('build/yyf_sim.exe', os.path.join(ROOT, 'build', 'yyf_sim.exe')),
        ('03_frontend/engine/yyf_export.exe', os.path.join(ENGINE_DIR, 'yyf_export.exe')),
        ('build/baseline/tf_export.exe', os.path.join(ROOT, 'build', 'baseline', 'tf_export.exe')),
    ]
    for rel, p in checks:
        s = _stat(p)
        if s:
            s['name'] = rel
            out.append(s)
    return out


# ---------------------------------------------------------------------------
# 课题参数面 → 后端支持度
# ---------------------------------------------------------------------------
#  level: ok      = 现引擎可直接生效（已实测）
#         partial = 部分生效 / 只能通过分析层近似
#         todo    = 需在引擎中新增模块（当前未建模）
SCENARIO_PARAMS = [
    {'group': '仿真控制', 'key': 'simSeconds', 'label': '仿真时长（s）', 'type': 'int',
     'default': 11000, 'level': 'ok',
     'why': '引擎构造参数 Simulation(simSeconds, maxSteps)，已实测 11000 s / ×3000 加速'},
    {'group': '仿真控制', 'key': 'stationCount', 'label': '线路车站数（增删车站）', 'type': 'int',
     'default': TOPOLOGY_DEFAULT, 'min': TOPOLOGY_MIN, 'max': TOPOLOGY_MAX, 'level': 'ok',
     'why': '内核站数已由编译期常量改为**运行期可配**（LineStation/Line.h::SetLineStationCount），'
            '主机参数 --station-count：站号 1..N，单程 = 100×(N-1)+30×N 秒，'
            '端站自动具备折返条件、中部站(N/2)自动具备越行条件；'
            'N≠20 时需求表按比例重映射到新站号（否则新增站没客流、被删站的乘客会被内核静默丢弃）。'
            '已实测 20/24/64 站与 2 站下限，N=20 时结果与改动前逐位一致'},
    {'group': '仿真控制', 'key': 'granularity', 'label': '仿真粒度（s/tick）', 'type': 'enum',
     'options': ['1'], 'default': '1', 'level': 'partial',
     'why': '引擎硬口径 TIME_STEP = 1 s（秒级已满足课题要求）；亚秒级需在引擎中加入子刻调度'},
    {'group': '仿真控制', 'key': 'stageSeconds', 'label': '阶段时长（s）', 'type': 'int',
     'default': 900, 'level': 'ok',
     'why': '阶段划分由导出器实现，用于分阶段 KPI 与车站客流演化日志（15 min = 900 s）'},
    {'group': '仿真控制', 'key': 'traceFrom', 'label': '分析起始时间（s）', 'type': 'int',
     'default': 300, 'level': 'ok', 'why': '站台轨迹窗口起点'},
    {'group': '仿真控制', 'key': 'traceTo', 'label': '分析终止时间（s）', 'type': 'int',
     'default': 2400, 'level': 'ok', 'why': '站台轨迹窗口终点'},

    {'group': '复杂运营模式', 'key': 'lineId', 'label': '线路选择', 'type': 'enum',
     'options': ['单线（站数可配 2..64）'], 'default': '单线（站数可配 2..64）', 'level': 'partial',
     'why': '仍是**单线**模型（无多线路描述与加载）；但车站数已可运行期调整（见 stationCount）。'
            '多线路需新增线路描述文件与拓扑加载'},
    {'group': '复杂运营模式', 'key': 'routing', 'label': '交路模式（大小交路）', 'type': 'shortturn',
     'default': '', 'level': 'ok',
     'why': '时刻表改由**引擎主机自建**：指定小交路区段 [a,b] 与折返列车比例，'
            '部分列车只在区段内运行（上行 a→b、下行 b→a），其余跑全线。已实测生效'},
    {'group': '复杂运营模式', 'key': 'expressRatio', 'label': '快慢车（快车停站方案 + 比例）', 'type': 'express',
     'default': '', 'level': 'ok',
     'why': '主机自建时刻表支持 skip-stop 停站方案：快车只停指定站，行程时间按'
            '「区间数×区间时分 + 停站数×停站时分」累计（站站停时退化为引擎原公式）。已实测生效'},
    {'group': '复杂运营模式', 'key': 'crossLine', 'label': '跨线运行', 'type': 'bool',
     'default': False, 'level': 'todo', 'why': '需多线路拓扑（LINE_STATION_COUNT / GetNextStationID 为全局常量）'},
    {'group': '复杂运营模式', 'key': 'formation', 'label': '编组规模（列车定员）', 'type': 'int',
     'default': 2000, 'level': 'partial',
     'why': '主机可按列车下发不同定员（ConditionValues[GetTrainCapacityCond]），已实测生效；'
            '但车厢数/车门数仍是编译期常量 COND_TRAIN_CAR_COUNT = 4，改车厢数需动引擎'},
    {'group': '复杂运营模式', 'key': 'headwayPlan', 'label': '发车间隔计划（加开/停运）', 'type': 'text',
     'default': '', 'level': 'ok',
     'why': '主机自建时刻表支持分时段发车间隔 "0:200,3600:150"，加密=加开、抽疏=停运；'
            '另有"停运指定班次"与"单车时刻调整"两个通道。已实测生效'},

    {'group': '不确定性与扰动', 'key': 'demandMode', 'label': '客流生成方式', 'type': 'enum',
     'options': ['读取计划表 CSV（现有）', '随机生成（非齐次泊松）'], 'default': '读取计划表 CSV（现有）',
     'level': 'ok',
     'why': '分析层可生成符合非齐次泊松到达的 CSV（时段 λ 折线 + 经验 OD 分布）并交给引擎读取，'
            '零引擎改动即引入到达分布不确定性。已实测生效'},
    {'group': '不确定性与扰动', 'key': 'arrivalDist', 'label': '到达分布（时段 λ）', 'type': 'demand',
     'default': 'flat', 'level': 'ok',
     'why': '内置 平峰/早高峰/晚高峰/双峰/线性增长 五种 λ(t) 预设，并支持自定义折线；'
            '空间分布复用自带计划表的经验 OD。已实测生效'},
    {'group': '不确定性与扰动', 'key': 'walkDist', 'label': '走行速度分布（个体期望速率）', 'type': 'walk',
     'default': '', 'level': 'ok',
     'why': '期望速率个体差异**幅度**（walkJitter，默认 0.30 = ±15%）与**抽样种子**（walkSeed）'
            '都可由运行期参数控制：jitter=0 即人人同速，换 seed 即换一组「谁走得快」的排序且完全可复现。'
            '实测受控对照（11000 s，仅改走行参数）：seed 0→1 已离站 36227→36236、弃乘 2807→2789；'
            'seed 1→2 已离站 36236→36206；J=0.30→0.60 已离站 36236→36189。'
            '⚠️ 口径说明：这是**速度**分布的异质性（站台内社会力走行），'
            '**不是**"进出站/换乘走行时间"的分布 —— 后者仍未建模。'},
    {'group': '不确定性与扰动', 'key': 'walkJitter', 'label': '走行速度差异幅度 J', 'type': 'number',
     'default': 0.3, 'level': 'ok',
     'why': 'v0 = SF_V0_BASE × (1 − J/2 + J·h)，h 为带种子的 [0,1) 哈希。'
            'J=0 表示人人同速（关闭走行异质性）；默认 0.30 对应 ±15%。'},
    {'group': '不确定性与扰动', 'key': 'walkSeed', 'label': '走行抽样种子', 'type': 'int',
     'default': 0, 'level': 'ok',
     'why': '0 = 兼容旧口径（与改动前逐位一致）；非 0 时改变个体速率的排序，同种子结果完全可复现。'},
    {'group': '不确定性与扰动', 'key': 'walkSlowRatio', 'label': '慢速乘客比例', 'type': 'number',
     'default': 0, 'level': 'ok',
     'why': '走行分布**轴①子群结构**（口径来自上一版前端文档的 slow_ratio）：按该比例抽样出'
            '"老人/带行李"慢速乘客子群，其走行（含站台内速度）慢 walkSlowFactor 倍。'
            '默认 0 = 无慢速子群（逐位兼容）。实测 20%×0.6：已离站 36227→36059、弃乘 2807→2970。'},
    {'group': '不确定性与扰动', 'key': 'walkSlowFactor', 'label': '慢速乘客速度系数', 'type': 'number',
     'default': 1.0, 'level': 'ok',
     'why': '慢速子群的走行/上车速度系数（<1 更慢）。与 walkSlowRatio 配合生效；默认 1.0 = 不减速。'},
    {'group': '不确定性与扰动', 'key': 'entranceWalkSec', 'label': '出入口→闸机基准走行时间（s）', 'type': 'int',
     'default': 0, 'level': 'ok',
     'why': '走行分布**轴②位置差异**（口径来自上一版前端文档的 entrance_walk_s）：'
            '乘客从出入口走到闸机前不得进入候车队列。默认 0 = 不启用（沿用旧 2 s，逐位兼容）。'
            '实测基准 45 s：已离站 36227→35159、弃乘 2807→3828。'},
    {'group': '不确定性与扰动', 'key': 'entranceWalkSpreadSec', 'label': '每个出入口递增（s）', 'type': 'int',
     'default': 0, 'level': 'ok',
     'why': 'entrance_walk_spread_s：第 i 个出入口的基础走行时间 = 基准 + i × 本值（位置差异）。'
            '实测 45 s + 15 s/口：已离站 34060、弃乘 4902。'},
    {'group': '不确定性与扰动', 'key': 'walkTimeJitter', 'label': '连续异质性幅度（轴③）', 'type': 'number',
     'default': 0, 'level': 'ok',
     'why': '进出站/换乘的**走行耗时分布**幅度：耗时 = 基础值(2 s) × (1 + J·(u−0.5))，u 为带种子的哈希。'
            '默认 0 = 关闭（走行耗时恒为基础值，与改动前逐位一致）。'
            '实测受控对照（11000 s，仅改这一项）：J=0 → J=0.6 已离站 36227→36224；J=1.0 →36209。'
            '此前该项是**硬编码常量 2 秒**，不存在任何走行时间分布。'},
    {'group': '不确定性与扰动', 'key': 'boardingChoice', 'label': '上车选择行为', 'type': 'enum',
     'options': ['距离+排队代价择优（引擎内建）'], 'default': '距离+排队代价择优（引擎内建）', 'level': 'ok',
     'why': '引擎按「到门距离 + SF_DOOR_QUEUE_PENALTY × 该门等待人数」择优选门'},
    {'group': '不确定性与扰动', 'key': 'deviation', 'label': '到发时间轻微扰动（s）', 'type': 'jitter',
     'default': 0, 'level': 'ok',
     'why': '主机自建时刻表时可对每一站的到/发时刻施加 ±Δ 的确定性扰动（带种子可复现），'
            '并同时导出**未加扰动的计划时刻**，因此计划-实际偏差是真实的。已实测生效'},
    {'group': '不确定性与扰动', 'key': 'sectionCapacityDrop', 'label': '区间通过能力下降（%）', 'type': 'int',
     'default': 0, 'level': 'todo', 'why': '引擎未建模区间通过能力（无闭塞分区模型）'},
    {'group': '不确定性与扰动', 'key': 'interruption', 'label': '行车中断（扰动注入）', 'type': 'perturb',
     'default': '', 'level': 'ok',
     'why': '引擎已实现事件43（TriggerTrainOfflineClear），导出器按时刻调用，已实测生效'},
    {'group': '不确定性与扰动', 'key': 'skipAndEvacuate', 'label': '跳站 / 紧急疏散', 'type': 'perturb',
     'default': '', 'level': 'ok',
     'why': '引擎已实现事件41（TriggerSkipStation）与事件40（TriggerEmergencyEvacuation），'
            '在 test01 中均**无调用点**，本前端按时刻真正调用。已实测生效'},

    {'group': '复杂运营模式', 'key': 'turnback', 'label': '折返作业（真正进事件调度）', 'type': 'bool',
     'default': False, 'level': 'ok',
     'why': '列车到端站后不再"离站销毁"，而是**占用折返线 → 等待折返作业 → 换端 → 按反方向续跑**，'
            '由引擎事件52/53 编排（本轮把 LineStation 折返模块移植进 test01 内核）。'
            '实测 11000 s 受控对照：终点销毁 86 → **0**、事件50 到站 1972 → 4385、'
            '平均等待 122.80 → 93.17 s、折返线条件用后归还。'
            '⚠️ 与「最小折返作业时间」不同：那项只做事后校核，不改变推演。'},
    {'group': '复杂运营模式', 'key': 'turnbackTime', 'label': '折返作业耗时（s）', 'type': 'int',
     'default': 180, 'level': 'ok',
     'why': '端站折返作业占用时长，作用于两端线路端站。仅 --turnback 开启时生效。'},
    {'group': '复杂运营模式', 'key': 'turnbackTracks', 'label': '每端折返线条数', 'type': 'int',
     'default': 2, 'level': 'ok',
     'why': '端站折返线/存车线容量。占用时条件 12000+站ID 减 1；不足时列车站台等待并按'
            '30 s 重试（上限 3×折返耗时），超时才回落到销毁并计入统计。'},
    {'group': '复杂运营模式', 'key': 'turnbackFile', 'label': '折返配置文件（可选）', 'type': 'text',
     'default': '', 'level': 'ok',
     'why': 'LineStation 配置文件（key=value，含 line.turnback.enabled / line.turnback.time 等）；'
            '不填则用内置默认配置 + 上面的三个参数。'},
    {'group': '冲突识别与疏解', 'key': 'conflictCheck', 'label': '冲突识别开关', 'type': 'bool',
     'default': True, 'level': 'ok',
     'why': '在引擎产出上做约束校核（安全间隔/容量/候车区安全容量/服务中断），已实现 5 类'},
    {'group': '冲突识别与疏解', 'key': 'autoResolve', 'label': '自动疏解开关', 'type': 'bool',
     'default': False, 'level': 'ok',
     'why': '规则式疏解方案已可**真正执行**：时刻调整（单车 offset）、加开（发车间隔加密）、'
            '停运（停运班次/掉线清退）、运力调整（定员）四类均会翻译成主机参数并重跑，随后自动重新校核 —— 闭环成立'},
]


# ---------------------------------------------------------------------------
# 声明参数名 → 真实请求体参数名（别名归一）
# ---------------------------------------------------------------------------
# 【为什么需要这张表（这是一个真实的一致性缺陷）】
#   SCENARIO_PARAMS 是**面向课题的参数面展示**，它的 key（routing / formation /
#   deviation / interruption / demandMode …）此前**没有任何代码读取**：真正生效的
#   是另一套名字（shortTurnFrom+shortTurnTo / formationPlan / jitterSec / perturb[] /
#   schedule+POST /api/demand/generate）。后果是：
#     · 任何按 /api/scenario/params 的 key 构造请求体的调用方（GA/ALNS 脚本、
#       RL 训练脚本、外部集成）都会**静默失效** —— 参数被忽略且不报错；
#     · 界面上的 ✅「引擎已生效」徽章与"传过去就不生效"同时成立，属于误导。
#   处理方式：在这里做一层**别名归一**，把声明名解析到真实名（含取值变换）。
#   这样既不破坏既有调用方（真实名照旧可用），又让声明名真的生效。
#
# 【关键：别名不等于"1:1 复制同一个值"】
#   routing 的语义是一个区段（[5,15] / "5,15"），必须**拆成两个参数**；
#   formation 的语义是"逐车车厢数"，只对应 formationPlan
#   （不该顺手塞给 trainCapacity —— 那是标量定员，语义不同）；
#   deviation 是"到发扰动幅度"，只对应 jitterSec（不该顺带把 seed 也赋同一个值）。
#   因此用 (真实名, 取值变换器) 表达，而不是简单的 name→name 映射。
#
# 取值变换器约定：接收原始值，返回 (新值, 错误信息)。错误信息非空 = 该值不可用，
# 此时**必须记 note 而不是静默丢弃**，否则又回到原来的问题。
def _alias_int(v):
    try:
        return int(float(v)), ''
    except (TypeError, ValueError):
        return None, '需要整数，收到 %r' % (v,)


def _alias_split2(v):
    """把 [a,b] / "a,b" / "a;b" 拆成两个整数（小交路区段两端）。"""
    if isinstance(v, (list, tuple)):
        parts = list(v)
    else:
        parts = [x for x in str(v).replace(';', ',').replace(' ', ',').split(',') if x.strip()]
    if len(parts) < 2:
        return None, '需要区段两端（形如 [a,b] 或 "a,b"），收到 %r' % (v,)
    a, e1 = _alias_int(parts[0])
    b, e2 = _alias_int(parts[1])
    if e1 or e2:
        return None, (e1 or e2)
    if a <= 0 or b <= a:
        return None, '区段需满足 0 < a < b，收到 a=%d b=%d' % (a, b)
    return (a, b), ''


def _alias_turn_from(v):
    """routing → shortTurnFrom（区段起点）。"""
    r, e = _alias_split2(v)
    return (r[0], '') if r is not None else (None, e)


def _alias_turn_to(v):
    """routing → shortTurnTo（区段终点）。"""
    r, e = _alias_split2(v)
    return (r[1], '') if r is not None else (None, e)


# 声明名 → {'keys': [(真实名, 变换器), …], 'note': 说明}
#         或 {'unsupported'|'endpoint'|'frontend': 原因}
PARAM_ALIASES = {
    'routing': {'keys': [('shortTurnFrom', _alias_turn_from),
                         ('shortTurnTo', _alias_turn_to)],
                'note': '拆为小交路区段 shortTurnFrom / shortTurnTo'},
    'formation': {'keys': [('formationPlan', lambda v: (str(v), ''))],
                  'note': '归一为 formationPlan（逐车车厢数；定员 = 车厢数 × 500）'},
    'deviation': {'keys': [('jitterSec', _alias_int)],
                  'note': '归一为 jitterSec（到发时刻 ±Δ 扰动）'},
    'interruption': {'keys': [('perturb', lambda v: (str(v), ''))],
                     'note': '归一为 perturb（"offline:时刻:列车ID" 规格）'},
    'skipAndEvacuate': {'keys': [('perturb', lambda v: (str(v), ''))],
                        'note': '归一为 perturb（"skip:…" / "evacuate:…" 规格）'},
    # ---- 引擎未建模 / 不由引擎参数承担：必须显式拒绝，不能假装生效 ----
    'granularity': {'unsupported': '内核时钟是 int 秒（TIME_STEP 从未参与推进），亚秒级需新增子刻调度'},
    'lineId': {'unsupported': '仍是单线模型（无多线路加载）；**车站数**已改为运行期可配，'
                              '用 stationCount / POST /api/line/topology 调整'},
    'crossLine': {'unsupported': '无多线路拓扑（GetNextStationID 为全局函数）'},
    'sectionCapacityDrop': {'unsupported': '无闭塞分区 / 区间通过能力模型'},
    # walkDist 的落地方式：直接暴露两个真实参数 walkJitter / walkSeed（见 SCENARIO_PARAMS），
    # **不做**声明名归一 —— 因为"走行分布"本身是一对（幅度, 种子），
    # 把一对值硬塞进一个标量 key 只会造出新的歧义。故此处显式登记为"由两个参数承担"。
    'walkDist': {'endpoint': '直接用 walkJitter（幅度）+ walkSeed（抽样种子）两个参数，本 key 仅作课题口径对照'},
    'boardingChoice': {'unsupported': '门选择是引擎内建规则，无对应参数'},
    'demandMode': {'endpoint': 'POST /api/demand/generate 生成 CSV，再把返回的 path 作为 schedule 传入'},
    'arrivalDist': {'endpoint': 'POST /api/demand/generate（在该接口里选 λ(t) 剖面）'},
    'conflictCheck': {'frontend': '前端流程（分析层在引擎产出上做约束校核），不是引擎参数'},
    'autoResolve': {'frontend': '前端流程（生成疏解方案并回填参数，需人确认后重跑）'},
}

# _build_engine_cmd 真正会读取的参数名（用于 _alias_selfcheck 判定"未登记且非真实名"）
_BUILD_CMD_PARAM_KEYS = {
    'simSeconds', 'steps', 'groupMode', 'traceStations', 'traceFrom', 'traceTo',
    'traceStep', 'seriesStep', 'stageSeconds', 'schedule', 'timetableFile',
    'stationCount',
    'importedTrainCount', 'importedStopCount', 'headwayPlan', 'jitterSec', 'seed',
    'shortTurnFrom', 'shortTurnTo', 'shortTurnRatio', 'expressStations', 'expressRatio',
    'skipServices', 'trainOffsets', 'trainCapacity', 'platformSafetyCapacity',
    'formationPlan', 'minTurnaroundSec', 'minHeadwaySec', 'maxFleetSize', 'perturb',
    'platformSafetyCapacity', 'skipServices',
    'turnback', 'turnbackTime', 'turnbackTracks', 'turnbackFile',
    'walkJitter', 'walkSeed', 'walkTimeJitter',
    'walkSlowRatio', 'walkSlowFactor', 'entranceWalkSec', 'entranceWalkSpreadSec',
}

# ---------------------------------------------------------------------------
# 参数风险提示（随 /api/scenario/params 下发，界面上必须显示）
# ---------------------------------------------------------------------------
# 这里只放**实测证实**的风险，不放猜测。每条都要求：受控对照实验 + 明确量级。
PARAM_WARNINGS = {
    'platformSafetyCapacity': {
        'level': 'danger',
        'title': '口径与实测风险：该参数是**全线唯一**条件，不是"某站的候车区容量"',
        'detail': ('内核 COND_PLATFORM_CAPACITY 全线只有一个（初值 10000），'
                   '每有一人占用站台就 -1，表达的是"全线站台剩余容纳量"。'
                   '受控实测（11000 s 基线，仅改这一个参数）：设为 300 时'
                   '已离站 36227 → 258、弃乘 2807 → 39742、CPU 5.4 s → 0.84 s —— '
                   '乘客在进站环节即被挡住，系统整体崩掉，而不是"限流生效且有代价"。'),
        'advice': ('在按站独立建模之前请勿把它当"候车区容量"使用；默认 0 = 不限制。'
                   '分析层 C3 的 270 是**按站**口径，与内核这个**全线**口径数量级不可比，'
                   '因此 C3 的疏解方案不会下发本参数。'),
        'measured': [
            {'platformSafetyCapacity': 0, 'departed': 36227, 'abandoned': 2807, 'unfinished': 966, 'cpuTimeSec': 5.416},
            {'platformSafetyCapacity': 300, 'departed': 258, 'abandoned': 39742, 'unfinished': 0, 'cpuTimeSec': 0.842},
        ],
    },
}


def resolve_param_key(key):
    """把**声明名**解析成真实参数名列表；未登记的 key 原样返回（视为本来就是真实名）。
    @return (realKeys, note)：note 非空表示该 key 没有引擎参数可映射
            （未建模 / 前端流程 / 其它接口），调用方据此明确知道它不会生效。
    """
    spec = PARAM_ALIASES.get(key)
    if spec is None:
        return [key], ''
    if 'unsupported' in spec:
        return [], '%s 不会生效：%s' % (key, spec['unsupported'])
    if 'endpoint' in spec:
        return [], '%s 不是引擎参数，请改用 %s' % (key, spec['endpoint'])
    if 'frontend' in spec:
        return [], '%s 不是引擎参数：%s' % (key, spec['frontend'])
    return [rk for rk, _fn in spec['keys']], ''


def expand_param_aliases(params):
    """把请求体里的**声明名**归一成真实参数名（不覆盖调用方显式给出的真实名）。
    @param params 原始请求体 dict
    @return (merged, notes)：merged = 归一后的 dict；notes = 可读说明列表
            （"已归一为 …" 或 "不会生效：…"），供接口回显，**绝不静默**。
    设计取舍：
      · **真实名优先** —— 调用方若同时给 routing 与 shortTurnFrom，以显式的
        shortTurnFrom 为准（更具体的一方胜）；
      · 取值非法时记 note 并丢弃**该参数**（保留其余参数）——本层只做归一，
        参数合法性最终由引擎自己的解析器判定；
      · 幂等 —— 归一后的 dict 再喂进来不会重复展开。
    """
    params = params or {}
    merged = dict(params)
    notes = []
    for k, v in params.items():
        spec = PARAM_ALIASES.get(k)
        if spec is None:
            continue                          # 本来就是真实名，无需展开
        real, note = resolve_param_key(k)
        if note:
            notes.append(note)
            continue
        produced = []
        for rk, fn in spec['keys']:
            if rk in params:
                continue                      # 不覆盖调用方显式给出的真实名
            try:
                nv, e = fn(v)
            except Exception as ex:           # noqa: BLE001
                nv, e = None, str(ex)
            if e:
                notes.append('%s → %s 取值不可用（%s），该参数已忽略' % (k, rk, e))
                continue
            merged[rk] = nv
            produced.append(rk)
        if produced:
            notes.append('%s → 已归一为 %s' % (k, ' + '.join(produced)))
    return merged, notes


def _alias_selfcheck():
    """别名表自校验：每个声明名都必须给出明确结论（归一 或 明确拒绝）。

    这是「参数面」的防回归断言 —— 新增一个 SCENARIO_PARAMS 条目却忘了登记别名时，
    它会立刻报出来，而不是等到评审时才发现"参数传了不生效"。
    @return (missing, bad)：missing = 既非真实名、也无别名登记的声明名；
            bad = 登记了但既没有 keys 也没有 unsupported/endpoint/frontend 的项。
    """
    missing, bad = [], []
    for p in SCENARIO_PARAMS:
        k = p['key']
        spec = PARAM_ALIASES.get(k)
        if spec is None:
            if k not in _BUILD_CMD_PARAM_KEYS:
                missing.append(k)
            continue
        if not any(t in spec for t in ('unsupported', 'endpoint', 'frontend', 'keys')):
            bad.append(k)
    return missing, bad


def scenario_params():
    """课题参数面 + **接线实况**。

    wired 字段是这一轮补上的关键信息（此前只有 key 与 level，调用方无从知道
    这个 key 传过去到底会不会生效）：
      direct      = 该 key 本身就是引擎参数名，直接生效
      alias       = 该 key 是声明名，会被归一为 wiredAs 里的真实参数名后生效
      unsupported = 引擎未建模，传了也无效（wiredNote 给出原因）
      endpoint    = 由别的 HTTP 接口承担（wiredNote 指出是哪个）
      frontend    = 由前端流程承担，不是引擎参数
    """
    out = []
    for p in SCENARIO_PARAMS:
        q = dict(p)
        real, note = resolve_param_key(p['key'])
        spec = PARAM_ALIASES.get(p['key']) or {}
        if note:
            q['wiredAs'] = []
            q['wiredNote'] = note
            q['wired'] = ('endpoint' if 'endpoint' in spec else
                          'frontend' if 'frontend' in spec else 'unsupported')
        else:
            q['wiredAs'] = real
            q['wired'] = 'direct' if real == [p['key']] else 'alias'
            q['wiredNote'] = spec.get('note', '') if real != [p['key']] else ''
        # 实测风险提示（随行下发，前端必须显示，不允许只藏在后端注释里）
        if p['key'] in PARAM_WARNINGS:
            q['warning'] = PARAM_WARNINGS[p['key']]
        out.append(q)
    missing, bad = _alias_selfcheck()
    # 风险提示**按顶层数组下发**，不依赖该 key 是否在 SCENARIO_PARAMS 里。
    # 原因：platformSafetyCapacity 是 ⑩ 视图里的一个**表单控件**（rs-sc-platcap），
    # 并不在参数面列表内 —— 只做 per-param 挂载的话，这条最严重的风险根本渲染不出来。
    warnings = []
    for k, w in PARAM_WARNINGS.items():
        item = dict(w)
        item['key'] = k
        item['label'] = next((p['label'] for p in SCENARIO_PARAMS if p['key'] == k), k)
        warnings.append(item)
    return {'ok': True, 'params': out,
            'warnings': warnings,
            'aliases': {k: (v.get('note') or v.get('unsupported') or v.get('endpoint')
                            or v.get('frontend')) for k, v in PARAM_ALIASES.items()},
            'selfCheck': {'missingAlias': missing, 'badAlias': bad},
            'levels': {'ok': '现引擎可直接生效（已实测）',
                       'partial': '部分生效 / 只能近似',
                       'todo': '需在引擎中新增模块（当前未建模）'}}


def train_records():
    ds = dataset(silent=True)
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集'}
    return {'ok': True,
            'trainRecords': ds.get('trainRecords', {}),
            'stationFlow': ds.get('stationFlow', {}),
            'perturbLog': ds.get('perturbLog', []),
            'events': ds.get('events', {}),
            'meta': ds.get('meta', {})}


C_CAPABILITY = [
    # (功能, 支持度, 依据)
    ("站台微观回放（社会力连续坐标）", "full", "tf_export.cpp 逐刻采样 PedestrianPool（X/Y/状态/目标/半径/期望速率）"),
    ("乘客个体状态机与轨迹", "full", "Passenger 全字段 + 状态变化点（GetStatusName 同源）"),
    ("乘客分组（按段分组）", "full", "Simulation::Groups / PassengerGroup（GROUP_MODE_BY_SEGMENT）"),
    ("列车时刻表（计划/实际）", "full", "GenerateTrainTimetable 解析式 + 「列车运行」调试日志还原实际"),
    ("列车运行状态（区间/停留）", "full", "Simulation::Trains 快照"),
    ("车站队列（站外/候车/下车/离站）", "full", "Simulation::Station*Queues"),
    ("门洞三态与车门负载", "full", "PlatformMap::DoorState / PedestrianPool::DoorLoad,AlightLoad"),
    ("站台几何（墙段/区域/目标点）", "full", "PlatformMap 初始化后的 Core/Slots/Zones/RebuildWalls"),
    ("仿真总报告 KPI", "full", "Simulation::CalculateStats / OutputToFile"),
    ("需求分析（OD/分时/等待容忍）", "partial", "passenger_schedule.csv 为输入产物，只做只读聚合（引擎不输出实际 OD）"),
    ("拥挤度（引擎口径）", "none", "引擎不计算密度/拥挤度；界面上的密度由站台面积与人数派生，非引擎口径"),
    ("速度曲线 / ATP / ATO / 牵引动力学", "none", "代码中不存在牵引、制动、限速、EB 相关实现"),
    ("轨道占用 / 区段负荷", "none", "ENTITY_SECTION 枚举存在但无实现，无区段占用统计"),
    ("延误统计 / 正点率", "none", "无计划-实际偏差与正点率计算；时刻表事件为硬时间约束，实际恒等于计划"),
    ("临时调控 / ATS 调度", "none", "无扣车/限速/跳站预置指令；仅异常事件 41/43 有硬钩子且无调用点"),
    ("应急注入（限速区/车站关闭/闸机故障）", "none", "上述事件类型在代码中不存在；闸机仅计数无故障模型"),
    ("实验台 / 批量方案 / 实验库", "none", "无 experiments.db、无批量运行与方案对比机制"),
    ("实时交互控制（暂停/单步/倍率）", "none", "Pause/Resume/Stop 为进程内 API，引擎无 IPC/socket/管道，不可外部驱动"),
    ("多线路 / 任意线路", "partial",
     "线路仍是单线模型（无多线路描述与加载）；但**车站数已运行期可配**（2..64，默认 20，"
     "内核 SetLineStationCount + 主机 --station-count + /api/line/topology），"
     "站间时分(100s)/站停(30s)是线路级常量，暂不随拓扑变化"),
    ("线路拓扑（增删车站：运行期改站数）", "full",
     "LineStation/Line.h::GetLineStationCount/SetLineStationCount（原编译期常量 LINE_STATION_COUNT 改为转发宏）"
     " + tf_export.cpp --station-count + engine_host.py 拓扑文件/需求表重映射"),
]


def health():
    comp = find_compiler()
    ds = _stat(os.path.join(DATA, 'dataset.json'))
    info = {
        'ok': True,
        # 后端身份与"当前数据集是谁产的"必须**分开报**：
        # （数据集可能是旧后端留下的孤儿文件，界面要能一眼看出来）
        'backend': 'nt',
        '[nt] retired': {'yyf': YYF, 'exists': yyf_exists()},
        'test01': {'exists': test01_exists(), 'path': TEST01, 'role': 'active-backend'},
        'profile': {k: nt_profile().get(k) for k in ('name', 'line', 'timetable', 'schedule',
                                                     'simSeconds')},
        'datasetEngine': ((dataset(silent=True) or {}).get('meta') or {}).get('engine'),
        'harness': {
            'source': _stat(HARNESS_SRC),
            'exe': _stat(HARNESS_EXE),
            'includes': [os.path.basename(x) for x in YYF_INCLUDES],
        },
        'compiler': comp,
        'dataset': ds,
        'artifacts': artifacts(),
        'traces': trace_index(),
        'lineTopology': {
            'stationCount': (((dataset(silent=True) or {}).get('meta') or {}).get('stationCount')
                             or station_count()),   # [nt] 以数据集为准
            'min': TOPOLOGY_MIN,
            'max': TOPOLOGY_MAX,
            'default': TOPOLOGY_DEFAULT,
            'datasetStationCount': (dataset(silent=True) or {}).get('meta', {}).get('stationCount'),
        },
        'generatedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
        # [nt] 单后端：没有合并层，只有「本次未生效参数」
        'composition': {'mode': 'single', 'status': 'ok', 'backend': 'nt',
                        'notApplied': list(_NOT_APPLIED)},
    }
    dsj = dataset(silent=True)
    if dsj:
        info['meta'] = dsj.get('meta')
        info['stats'] = dsj.get('stats')
        # 本次运行"未应用"的能力清单（yyf 没有 G9 走行/组模式/内核内冲突疏解等）。
        # 引擎视图据此显式标注，不允许静默当作"支持"。
        na = (dsj.get('scenario') or {}).get('notApplied') or []
        if isinstance(na, dict):
            na = [('%s：%s' % (k, v)) for k, v in na.items()]
        elif isinstance(na, str):
            # 旧数据集把 notApplied 写成一段中文说明；当成一条，别按字符拆开
            na = [na] if na.strip() else []
        info['notApplied'] = [str(x) for x in na]
    else:
        info['notApplied'] = []
    return info


# ---------------------------------------------------------------------------
# 编译 / 运行引擎主机
# ---------------------------------------------------------------------------
def build_harness():
    comp = find_compiler()
    if not comp:
        return {'ok': False, 'error': '未找到 C++ 编译器（g++）。请安装 MinGW-w64 后重试，'
                                      '或在 engine/build.bat 中指定编译器路径。'}
    if not os.path.isdir(os.path.join(TEST01, 'include')):
        return {'ok': False, 'error': '未找到在役后端源码树：%s' % TEST01}
    cmd = [comp, '-O2', '-std=c++11', '-w']
    for inc in NT_INCLUDES:
        cmd += ['-I', inc]
    cmd += [HARNESS_SRC, '-o', HARNESS_EXE]
    t0 = time.time()
    p = subprocess.run(cmd, cwd=ENGINE_DIR, capture_output=True)
    out = (p.stdout or b'').decode('utf-8', 'replace') + (p.stderr or b'').decode('utf-8', 'replace')
    return {
        'ok': p.returncode == 0 and os.path.isfile(HARNESS_EXE),
        'cmd': ' '.join(cmd),
        'returncode': p.returncode,
        'elapsed': round(time.time() - t0, 2),
        'output': out[-4000:],
        'exe': _stat(HARNESS_EXE),
        'backend': 'nt',
    }


def run_engine(params=None):
    """运行 test01 引擎并导出 JSON（**阻塞式**；异步版见 job_start/job_status/job_abort）。

    本函数保留为"同步跑完再返回"的入口：批处理语义清楚、调用方（fitness / rl_reset / 疏解重跑）
    都依赖它。想做"启动 → 看进度 → 中止"请改用 job_* 三件套。
    """
    params = params or {}
    # 声明名归一（routing→shortTurnFrom/To/Ratio 等）。必须在这里做一次，
    # 后续 _build_engine_cmd / _scenario_record 都只认真实名。
    params, aliasNotes = expand_param_aliases(params)
    if not os.path.isfile(HARNESS_EXE):
        r = build_harness()
        if not r['ok']:
            return r
    cmd, err = _build_engine_cmd(params)
    if err:
        return {'ok': False, 'error': err}
    # 【并发互斥】与 job_start 共用 _run_lock，确保任何时刻只有一个 tf_export.exe
    # 在写 data/。占用检查与真正起进程必须在同一临界区内，否则仍存在
    # "检查通过 → 另一个作业插进来 → 同时写盘"的窗口。
    with _run_lock:
        with _JOB_LOCK:
            if _JOB['id'] and not _JOB['done']:
                return {'ok': False,
                        'error': '异步仿真作业正在运行（jobId=%s），为避免两个引擎同时写同一批'
                                 '数据文件，同步运行已拒绝。请先中止该作业或等待其完成。'
                                 % _JOB['id'], 'jobId': _JOB['id']}
        t0 = time.time()
        global _PREV_SNAPSHOT
        _PREV_SNAPSHOT = _snapshot_now()      # 覆盖之前先留一份，供"疏解前后对比"
        p = subprocess.run(cmd, cwd=ENGINE_DIR, capture_output=True)
        elapsed = time.time() - t0
        # [nt] 单后端：一个 exe 已写全 19 键，不再有「跑第二个后端 + 合并」这一步。
        if p.returncode == 0:
            stamp_not_applied()
        comp = None
    out = (p.stdout or b'').decode('utf-8', 'replace') + (p.stderr or b'').decode('utf-8', 'replace')
    invalidate()
    if p.returncode == 0:
        # 记住本次场景参数（供「冲突识别 → 疏解 → 重跑」在**当前场景基础上**做调整）
        global _LAST_SCENARIO
        _LAST_SCENARIO = _scenario_record(params)
        # 同时记住**可重放的启动参数**（「实时调控」以它为基线叠加动作）
        _remember_launch(params)
    return {
        'ok': p.returncode == 0,
        'returncode': p.returncode,
        'elapsed': round(elapsed, 2),
        'params': _params_record(params),
        'aliasNotes': aliasNotes,     # 声明名归一结果 / "声明了但不生效"的显式提示
        'output': out[-4000:],
        # [nt] 单后端没有「合并」这一步；保留该字段以免前端取键报错。
        'composition': {'mode': 'single', 'status': 'ok', 'backend': 'nt',
                        'notApplied': list(_NOT_APPLIED)},
        'files': [_stat(os.path.join(DATA, f)) for f in
                  ['dataset.json', 'passengers.json', 'series.json']],
    }


def _int_or(value, default):
    """None / 空串 → default；否则 int(value)。注意 0 是合法值，不能用 falsy 判断。"""
    if value is None or value == '':
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default

def _engine_params(params):
    """把 HTTP 传来的 params 规范化成一组具名变量（run_engine 与 job_start 共用，避免口径漂移）。"""
    params = params or {}
    perturbs = params.get('perturb') or []
    if isinstance(perturbs, str):
        perturbs = [x for x in perturbs.replace(';', ',').split(',') if x.strip()]
    # ---- 线路拓扑 ----
    # 显式传入的站数 > 当前生效拓扑 > 默认 20。
    # 需求表与默认轨迹站台都**跟着站数走**：不跟着走就会出现"站数 16 但需求表里有站 19"
    # 这种组合，引擎会直接以 rc=2 硬失败（这是有意设计的，避免乘客被静默丢弃）。
    count = _valid_count(params.get('stationCount')) or station_count()
    topo_sched, _topo_err, _topo_info = _ensure_topology_schedule(count)
    return {
        'sim_seconds': int(params.get('simSeconds') or 11000),
        'steps': int(params.get('steps') or 1000000),
        'group_mode': int(params.get('groupMode', 1)),
        'station_count': count,
        'trace_stations': params.get('traceStations') or _default_trace_stations(count),
        'trace_from': int(params.get('traceFrom') or 300),
        'trace_to': int(params.get('traceTo') or 2400),
        'trace_step': int(params.get('traceStep') or 1),
        'series_step': int(params.get('seriesStep') or 10),
        'stage_seconds': int(params.get('stageSeconds') or 900),
        'schedule': params.get('schedule') or topo_sched or DEFAULT_SCHEDULE,
        'perturbs': perturbs,
        # 导入时刻表（线路/列车导入）：非空时主机按它铺事件，取代规则式生成
        'timetable_file': params.get('timetableFile') or '',
        'imported_trains': int(params.get('importedTrainCount') or 0),
        'imported_stops': int(params.get('importedStopCount') or 0),
    }


def _scenario_record(params):
    """记录"本次运行的场景参数"（供疏解方案在当前场景基础上调整）。"""
    v = _engine_params(params)
    params = params or {}
    scenario = {}
    # 线路拓扑必须随场景一起记：否则"疏解重跑 / 适应度 / RL 重跑"会退回默认 20 站，
    # 在上一次是 24 站的场景上做约束校核，结论会完全对不上。
    if v['station_count'] != TOPOLOGY_DEFAULT:
        scenario['stationCount'] = v['station_count']
    if params.get('headwayPlan'):
        scenario['headwayPlan'] = params['headwayPlan']
    if params.get('jitterSec'):
        scenario['jitterSec'] = int(params['jitterSec'])
    if params.get('seed'):
        scenario['seed'] = int(params['seed'])
    if params.get('shortTurnFrom') and params.get('shortTurnTo'):
        scenario['shortTurn'] = [int(params['shortTurnFrom']), int(params['shortTurnTo'])]
        if params.get('shortTurnRatio') is not None:
            scenario['shortTurnRatio'] = float(params['shortTurnRatio'])
    if params.get('expressStations'):
        scenario['expressStations'] = params['expressStations']
        scenario['expressRatio'] = float(params.get('expressRatio') or 0.5)
    if params.get('skipServices'):
        scenario['skipServices'] = params['skipServices']
    if params.get('trainOffsets'):
        scenario['trainOffsets'] = params['trainOffsets']
    if params.get('trainCapacity'):
        scenario['trainCapacity'] = int(params['trainCapacity'])
    # 本轮新增的两项（可让内核真正的硬约束生效 / 多编组）
    if params.get('platformSafetyCapacity') is not None:
        scenario['platformSafetyCapacity'] = int(params['platformSafetyCapacity'])
    if params.get('formationPlan'):
        scenario['formationPlan'] = params['formationPlan']
    # 约束模型（车底周转 / 安全间隔）——结论随 dataset.json 导出
    if params.get('minTurnaroundSec') is not None:
        scenario['minTurnaroundSec'] = int(params['minTurnaroundSec'])
    if params.get('minHeadwaySec') is not None:
        scenario['minHeadwaySec'] = int(params['minHeadwaySec'])
    if params.get('maxFleetSize') is not None:
        scenario['maxFleetSize'] = float(params['maxFleetSize'])
    # ---- 折返作业（真正进事件调度）----
    # 必须记进场景，否则「冲突识别 → 执行并重跑」会把折返悄悄关掉
    # （与上面五项同类的"静默退回默认口径"陷阱，故一并纳入场景记录）。
    if params.get('turnback'):
        tv = params['turnback']
        if str(tv).strip().lower() not in ('', '0', 'false', 'no', 'off', 'none'):
            scenario['turnback'] = 1
            if params.get('turnbackTime') is not None:
                scenario['turnbackTime'] = int(params['turnbackTime'])
            if params.get('turnbackTracks') is not None:
                scenario['turnbackTracks'] = int(params['turnbackTracks'])
            if params.get('turnbackFile'):
                scenario['turnbackFile'] = params['turnbackFile']
    # ---- 走行速度分布（G9）----
    if params.get('walkJitter') is not None:
        scenario['walkJitter'] = float(params['walkJitter'])
    if params.get('walkSeed') is not None:
        scenario['walkSeed'] = int(params['walkSeed'])
    if params.get('walkTimeJitter') is not None:
        scenario['walkTimeJitter'] = float(params['walkTimeJitter'])
    if params.get('walkSlowRatio') is not None:
        scenario['walkSlowRatio'] = float(params['walkSlowRatio'])
    if params.get('walkSlowFactor') is not None:
        scenario['walkSlowFactor'] = float(params['walkSlowFactor'])
    if params.get('entranceWalkSec') is not None:
        scenario['entranceWalkSec'] = int(params['entranceWalkSec'])
    if params.get('entranceWalkSpreadSec') is not None:
        scenario['entranceWalkSpreadSec'] = int(params['entranceWalkSpreadSec'])
    # 导入时刻表（线路/列车导入）：记进场景，使"这次是在哪份导入基础上跑的"可追溯
    if v['timetable_file']:
        scenario['timetableFile'] = v['timetable_file']
        scenario['importedTrainCount'] = v['imported_trains']
        scenario['importedStopCount'] = v['imported_stops']
    return {
        'simSeconds': v['sim_seconds'], 'steps': v['steps'], 'groupMode': v['group_mode'],
        'traceStations': v['trace_stations'], 'traceFrom': v['trace_from'], 'traceTo': v['trace_to'],
        'traceStep': v['trace_step'], 'seriesStep': v['series_step'],
        'stageSeconds': v['stage_seconds'], 'schedule': v['schedule'],
        'perturb': v['perturbs'], 'scenario': scenario,
    }


def _params_record(params):
    """回显给调用方的参数（与 _scenario_record 的取值保持一致）。"""
    rec = _scenario_record(params)
    return {
        'simSeconds': rec['simSeconds'], 'steps': rec['steps'], 'groupMode': rec['groupMode'],
        'traceStations': rec['traceStations'], 'traceFrom': rec['traceFrom'],
        'traceTo': rec['traceTo'], 'traceStep': rec['traceStep'],
        'seriesStep': rec['seriesStep'], 'stageSeconds': rec['stageSeconds'],
        'perturb': rec['perturb'], 'scenario': rec['scenario'],
        'schedule': os.path.relpath(rec['schedule'], ROOT),
    }


def _build_engine_cmd(params, quiet=True):
    """把参数拼成 tf_export.exe 的命令行。
    @param params 参数字典
    @param quiet 是否加 --quiet。True（阻塞式 run_engine：输出只有调用方最后一屏，
                 静默可避免几千行日志拖慢解析）；False（异步作业：输出要边跑边回显到
                 「仿真作业控制台」，加 --quiet 会让控制台**一行都没有**，
                 那这个界面就形同虚设）。
    @return (cmd, error)：error 非空表示参数不合法，cmd 不可用。
    本函数是**唯一**的命令行拼装处：run_engine 与 job_start 都走它，
    这样"同步跑"和"异步作业"的行为不可能出现口径漂移。
    声明名归一在此**再做一次**（幂等）：trainline 等调用方直接调本函数、
    不经过 run_engine，若只在 run_engine 里展开就会绕过别名层。
    """
    params, _aliasNotes = expand_param_aliases(params)
    v = _engine_params(params)
    params = params or {}
    if not os.path.isfile(v['schedule']):
        return None, '需求计划表不存在：%s' % v['schedule']
    # 导入时刻表：**在拼命令行之前就校验存在性**。
    # 放在这里（而不是等引擎自己报错）是为了让失败发生在"根本还没启动进程"的阶段，
    # 界面拿到的是一句可读的中文原因，而不是一个非 0 退出码 + 一屏 stderr。
    if v['timetable_file'] and not os.path.isfile(v['timetable_file']):
        return None, '导入时刻表文件不存在：%s' % v['timetable_file']

    # [nt] 单后端：nt_export 直接吃三份 CSV，一次产出全部 19 键。
    #      不支持的场景参数不静默丢弃，而是记进 _NOT_APPLIED，写进 dataset.scenario.notApplied。
    del _NOT_APPLIED[:]
    prof = nt_profile()
    cmd = [HARNESS_EXE,
           '--sim-seconds', str(v['sim_seconds']),
           '--steps', str(v['steps']),
           '--trace-stations', str(v['trace_stations']),
           '--trace-from', str(v['trace_from']),
           '--trace-to', str(v['trace_to']),
           '--trace-step', str(v['trace_step']),
           '--series-step', str(v['series_step']),
           '--stage-seconds', str(v['stage_seconds']),
           '--schedule', v['schedule'],
           '--out', DATA]
    if prof.get('line') and prof.get('timetable'):
        cmd += ['--line', prof['line'], '--timetable', prof['timetable']]
        _mark_not_applied('line-topology：站数由线路 CSV 决定（当前 %s 站），运行期改站数需换 CSV'
                          % _line_csv_station_count(prof))
    else:
        _mark_not_applied('line-topology：当前用后端内置默认模型（20 站），改站数需在 '
                          'data/nt_profile.json 里指定线路 CSV')
    # yyf 没有"停站等待上限 / 峰值采样步长"这两个 WuDR 专属口径参数，
    # 因此这里不再下发；旧口径（86.4%）随 WuDR 一起归档，新口径以 yyf 原生为准。
    if quiet:
        cmd += ['--quiet']

    # ---- 线路拓扑：只在**非默认站数**时下发 ----
    # 不加这个判断会让默认路径多一个参数；虽然实测 --station-count 20 与不传逐位一致，
    # 但"默认路径的命令行一字不变"本身是有价值的约束（回归对照时不必逐字比对）。
    if v['station_count'] != TOPOLOGY_DEFAULT:
        cmd += ['--station-count', str(v['station_count'])]

    # [nt] 以下场景旋钮在单后端里没有入口：不伪造、不静默，统一记 notApplied。
    _NT_UNSUPPORTED = (
        ('headwayPlan', 'headway-plan', '发车间隔：由时刻表 CSV 决定，运行期改需重铺时刻表'),
        ('jitterSec', 'jitter', '到发抖动：本后端无逐事件扰动入口'),
        ('seed', 'seed', '随机种子：本后端无随机扰动源'),
        ('shortTurnFrom', 'short-turn', '小交路：数据层支持（终到站写非终点站），运行期无入口'),
        ('expressStations', 'express', '快车/跳停：本后端只有「通过」列'),
        ('skipServices', 'skip-services', '停运：无入口'),
        ('trainOffsets', 'train-offset', '逐车偏移：无入口'),
        ('trainCapacity', 'capacity', '定员：由时刻表 CSV 决定'),
        ('platformSafetyCapacity', 'platform-capacity', '候车区容量：由线路 CSV 的站台容量决定'),
        ('formationPlan', 'formation-plan', '多编组：本后端编组硬上限 4 辆'),
        ('minTurnaroundSec', 'min-turnaround', '折返作业时间：由时刻表接续差决定'),
        ('minHeadwaySec', 'min-headway', '最小追踪间隔：本后端区间占用只告警不阻断'),
        ('maxFleetSize', 'max-fleet', '车底数上限：由时刻表的车底列决定'),
        ('turnback', 'turnback', '折返接续：由时刻表同一车底的连续车次决定'),
        ('perturb', 'perturb', '扰动注入：本后端只有 HOLD/FAULT 两条人工命令'),
    )
    for _pk, _flag, _why in _NT_UNSUPPORTED:
        if params.get(_pk):
            _mark_not_applied('%s：%s' % (_pk, _why))

    # ---- 运营场景（时刻表由引擎主机自建，不修改 test01）----
    if params.get('headwayPlan') and False:
        cmd += ['--headway-plan', str(params['headwayPlan'])]
    if params.get('jitterSec'):
        cmd += ['--jitter', str(int(params['jitterSec']))]
    if params.get('seed'):
        cmd += ['--seed', str(int(params['seed']))]
    if params.get('shortTurnFrom') and params.get('shortTurnTo'):
        cmd += ['--short-turn', '%d,%d' % (int(params['shortTurnFrom']), int(params['shortTurnTo']))]
        if params.get('shortTurnRatio') is not None:
            cmd += ['--short-turn-ratio', str(float(params['shortTurnRatio']))]
    if params.get('expressStations'):
        cmd += ['--express', str(params['expressStations'])]
        cmd += ['--express-ratio', str(float(params.get('expressRatio') or 0.5))]
    if params.get('skipServices'):
        cmd += ['--skip-services', str(params['skipServices'])]
    if params.get('trainOffsets'):
        cmd += ['--train-offset', str(params['trainOffsets'])]
    if params.get('trainCapacity'):
        cmd += ['--capacity', str(int(params['trainCapacity']))]
    # 候车区安全容量：把内核里存在但被初始化成 10000（等于关闭）的硬门控真正启用。
    #
    # ⚠️【重要口径与风险（2026-10-14 受控实测）】内核的 COND_PLATFORM_CAPACITY 是
    # **全线唯一的一个条件**（不是按站各一份）：Simulation.h:257 初值 10000，
    # StateTransitionEvents.h 里每有一名乘客占用站台就 -1。因此它表达的是
    # "全线站台剩余容纳量"，**不是某个车站的候车区容量**。
    # 实测（11000 s 基线，仅改这一个参数，其余全同）：
    #     platformSafetyCapacity=300 → 已离站 36227 → **258**、弃乘 2807 → 39742、CPU 5.4 s → 0.84 s
    # 即乘客在进站环节就被挡住，系统整体崩掉 —— 这不是"限流生效且有代价"，
    # 而是把全线当成一个 300 人站台。**在按站独立建模之前，请勿把本参数当
    # "候车区容量"使用**；分析层 C3 的 270 是**按站**口径，与内核这个**全线**口径
    # 数量级不可比，故 C3 的疏解方案**不下发**本参数（见 analysis.resolve 的 C3 分支）。
    if params.get('platformSafetyCapacity') is not None and int(params['platformSafetyCapacity']) > 0:
        cmd += ['--platform-capacity', str(int(params['platformSafetyCapacity']))]
    # 多编组：按列车指定车厢数（每车定员 = 车厢数 × 每车厢定员）
    if params.get('formationPlan'):
        cmd += ['--formation-plan', str(params['formationPlan'])]
    # 导入时刻表（线路/列车导入）：给了它就**完全取代**上面的规则式生成。
    # 只传路径与两个计数（纯 ASCII）—— 线路名等中文文本一律不走命令行：
    # Windows 子进程 argv 按 ANSI 代码页解码，中文会被写成非法 UTF-8 的 dataset.json
    # （整个数据集读不出来）。文本溯源由 trainline.stamp_dataset 在引擎写盘后回写。
    if v['timetable_file']:
        cmd += ['--timetable-file', v['timetable_file']]
        if v['imported_trains'] > 0:
            cmd += ['--imported-trains', str(v['imported_trains'])]
        if v['imported_stops'] > 0:
            cmd += ['--imported-stops', str(v['imported_stops'])]
    # 约束模型：折返作业时间下限 / 最小追踪间隔 / 可用车底数上限。
    # 这三项不改变事件调度，而是让主机在自建时刻表后**求解并导出**约束结论
    # （所需最少车底、最小折返时间、违例条数、最小到站间隔），供前端与冲突校核使用。
    if params.get('minTurnaroundSec') is not None and int(params['minTurnaroundSec']) > 0:
        cmd += ['--min-turnaround', str(int(params['minTurnaroundSec']))]
    if params.get('minHeadwaySec') is not None and int(params['minHeadwaySec']) > 0:
        cmd += ['--min-headway', str(int(params['minHeadwaySec']))]
    if params.get('maxFleetSize') is not None and float(params['maxFleetSize']) > 0:
        cmd += ['--max-fleet', str(float(params['maxFleetSize']))]

    # ---- 折返作业（**真正进事件调度**；与上面三项"仅事后校核"的参数严格区分）----
    # 上面 --min-turnaround / --min-headway / --max-fleet 只让主机在铺完时刻表后**报数**，
    # 不改变推演；本组参数才真正让列车到端站后占折返线→等待作业→换端→反方向续跑。
    # 【默认关闭】turnback 未给或为 0 时**不下发任何 --turnback* 参数**，
    # 引擎走原有"终点站离站销毁"路径 → 与既有全部回归口径逐位一致。
    if params.get('turnback'):
        # 值可为 1/true/"1"/"on"；统一按真值判定，避免 "0"/"false" 误开
        tv = params['turnback']
        truthy = str(tv).strip().lower() not in ('', '0', 'false', 'no', 'off', 'none')
        if truthy:
            cmd += ['--turnback', '1']
            if params.get('turnbackTime') is not None and int(params['turnbackTime']) > 0:
                cmd += ['--turnback-time', str(int(params['turnbackTime']))]
            if params.get('turnbackTracks') is not None and int(params['turnbackTracks']) > 0:
                cmd += ['--turnback-tracks', str(int(params['turnbackTracks']))]
            # 配置文件通道（可选）：给了就交给引擎的 LineStationConfig 解析
            tf = params.get('turnbackFile')
            if tf:
                if not os.path.isfile(tf):
                    return None, '折返配置文件不存在：%s' % tf
                cmd += ['--turnback-file', tf]

    # ---- 走行速度分布（G9：不确定性建模）----
    # 期望速率的个体差异幅度与抽样顺序。**默认不下发任何参数** → 引擎用
    # walkJitter=0.30（±15%）/ walkSeed=0，与改动前逐位一致。
    # walkSeed 必须显式下发（0 是合法值，不能用 falsy 判断跳过）。
    if params.get('walkJitter') is not None:
        cmd += ['--walk-jitter', str(float(params['walkJitter']))]
    if params.get('walkSeed') is not None:
        cmd += ['--walk-seed', str(int(params['walkSeed']))]
    # 进出站/换乘**走行时间**分布（默认 0 = 关闭 → 走行耗时恒为基础值，逐位兼容）
    if params.get('walkTimeJitter') is not None:
        cmd += ['--walk-time-jitter', str(float(params['walkTimeJitter']))]
    # ---- 走行分布轴① 慢速乘客子群（口径来自上一版前端文档的 slow_ratio/slow_factor）----
    if params.get('walkSlowRatio') is not None:
        cmd += ['--walk-slow-ratio', str(float(params['walkSlowRatio']))]
    if params.get('walkSlowFactor') is not None:
        cmd += ['--walk-slow-factor', str(float(params['walkSlowFactor']))]
    # ---- 走行分布轴② 出入口位置差异（entrance_walk_s / entrance_walk_spread_s）----
    if params.get('entranceWalkSec') is not None:
        cmd += ['--entrance-walk', str(int(params['entranceWalkSec']))]
    if params.get('entranceWalkSpreadSec') is not None:
        cmd += ['--entrance-walk-spread', str(int(params['entranceWalkSpreadSec']))]

    for p in v['perturbs']:
        p = str(p).strip()
        if p:
            cmd += ['--perturb', p]
    return cmd, None


# ---------------------------------------------------------------------------
# 仿真作业（Simulation Job）：把"跑引擎"从"一次阻塞 POST"改为
# "启动作业 → 轮询进度 → 可中止"的可控流程
# ---------------------------------------------------------------------------
# 为什么需要这一层（课题要求"支持仿真启动、暂停、单步执行"）：
#   · test01 是**批处理内核**：进程启动后一口气推到结束，没有 IPC、没有状态序列化，
#     外部**无法**真正"暂停/单步"推演（详见 capability 里"实时交互控制 = none"）。
#   · 但"启动 → 看进度 → 中止 → 调整参数重跑"这套**仿真过程控制**是完全可以做到的：
#     把引擎作为子进程异步跑，边跑边收集 stdout，并允许随时终止（kill 进程组）。
#   · 所以本层如实提供三件事：① 启动即返回句柄（不阻塞 HTTP）；② 轮询进度与输出；
#     ③ 中止。**"暂停/单步推演"仍然做不到**，界面上必须如实区分，不能把"中止重跑"包装成"暂停"。
#
# 进程组：用 start_new_session=True（POSIX）/ CREATE_NEW_PROCESS_GROUP（Windows）起独立进程组，
# 中止时按进程组 kill，避免只杀掉父进程而把 g++/引擎子进程留成孤儿。
_JOB = {'id': None, 'proc': None, 'params': None, 'started': 0, 'ended': 0,
        'lines': [], 'done': False, 'ok': None, 'aborted': False,
        'returncode': None, 'elapsed': None, 'cmd': None, 'reserved': False}
_JOB_LOCK = threading.Lock()
# 读取线程完成信号（threading.Event）：**必须**有它，否则会出现
#   "进程已退出 → done=True，但读取线程还没把最后几行 stdout 追加进 lines"
# 的竞态 —— 界面表现为"作业已完成，日志区却还是'正在启动作业…'"（实测踩过）。
_JOB_READER_DONE = threading.Event()
_JOB_SEQ = [0]
# 保留的输出行上限：引擎输出以每站/每阶段统计为主，几千行足够，超出丢弃最旧的
_JOB_MAX_LINES = 4000


def _job_popen_kwargs():
    """按平台给出"可整组终止"的子进程参数。"""
    kw = {}
    if os.name == 'nt':
        # Windows：新建进程组，便于 taskkill /T 连带子进程
        kw['creationflags'] = getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
    else:
        kw['start_new_session'] = True
    return kw


def _job_kill_tree(proc):
    """终止引擎及其子进程（整组），并回收资源。"""
    if proc is None or proc.poll() is not None:
        return
    try:
        if os.name == 'nt':
            # /T 连带子进程，/F 强制
            subprocess.run(['taskkill', '/F', '/T', '/PID', str(proc.pid)],
                           capture_output=True)
        else:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def _job_reader(proc, job_id):
    """后台线程：逐行读引擎 stdout 并累积到作业状态里。

    用 readline 循环（而不是 communicate）是为了**边跑边可见**：
    communicate 会等到进程结束才返回全部输出，那就退化成"阻塞"了。
    读到的行同时尝试解析进度标记（引擎按阶段打印 "stage ..."）用于估算进度百分比。
    """
    try:
        for raw in iter(proc.stdout.readline, b''):
            line = (raw or b'').decode('utf-8', 'replace').rstrip('\r\n')
            with _JOB_LOCK:
                if _JOB['id'] != job_id:
                    return                      # 已被新作业取代，停止写入
                _JOB['lines'].append(line)
                if len(_JOB['lines']) > _JOB_MAX_LINES:
                    del _JOB['lines'][:_JOB_MAX_LINES // 4]
    except Exception:
        pass
    finally:
        # 无论正常读完还是异常退出，都要置位"读取结束"，收尾线程据此才敢置 done=True
        _JOB_READER_DONE.set()


def job_start(params, on_finish=None):
    """启动一次仿真作业（异步，立即返回）。
    @param params 与 run_engine 完全相同的参数字典
    @param on_finish 可选回调 on_finish(ok:bool)，在作业**真正结束**后执行。
           用途：调用方需要在引擎写盘之后补写数据（例如 trainline 用 UTF-8 回写
           导入溯源字段 —— 中文线路名不能走命令行，见 _build_engine_cmd 的说明）。
           回调异常会被吞掉并记入作业输出，绝不影响作业自身的状态判定。
    @return {ok, jobId, started, note}
    并发约束：同一时刻只允许**一个引擎进程写 data/**。引擎把 dataset.json /
    passengers.json / series.json / trace_*.json 写成同一批文件且非原子，
    两个进程并行会互相覆盖，产出"混合数据集"（列车来自 A、客流来自 B）。
    因此本函数与 run_engine 之间必须有互斥；见下方 _run_lock 的用法。
    """
    params = params or {}
    # 声明名归一，与 run_engine 同口径（否则同步跑与异步作业会出现行为漂移）
    params, aliasNotes = expand_param_aliases(params)

    # ---- 互斥与占用检查（必须在**同一临界区**内完成，否则检查-占用之间有竞态）----
    # 【这是一个真实的并发缺陷修复】原实现只检查 _JOB 槽位、**从不取 _run_lock**，
    # 于是"异步作业在跑" + /api/engine/run（或 /api/opt/fitness、/api/rl/*、
    # /api/trainline/apply）可以同时启动两个 tf_export.exe 写同一批文件。
    # 采用**非阻塞占用**而不是"持锁跑完整场"：后者会让一个 6 s 的作业期间
    # 所有同步接口（fitness / rl / trainline apply）阻塞 6 s，交互上更糟。
    with _run_lock:
        with _JOB_LOCK:
            if _JOB['id'] and not _JOB['done']:
                return {'ok': False, 'error': '已有仿真作业在运行（jobId=%s），请先中止或等待完成'
                                              % _JOB['id'], 'jobId': _JOB['id']}
            if _JOB['proc'] is None and _JOB.get('reserved'):
                # 另一个 job_start 已登记但尚未 Popen 完成（窗口极短），避免重复占用
                return {'ok': False, 'error': '引擎正忙（另一次作业正在启动），请稍后重试'}
            if not os.path.isfile(HARNESS_EXE):
                # 编译也要占引擎目录，放在锁内做，避免与另一个进程同时写 tf_export.exe
                r = build_harness()
                if not r.get('ok'):
                    return {'ok': False, 'error': '引擎主机未编译：%s'
                                                  % (r.get('error') or r.get('output', '')[-200:])}
            # 复用 run_engine 的参数校验与命令行拼装，避免两处逻辑漂移；
            # quiet=False：作业输出要边跑边回显到界面（见 _build_engine_cmd 的注释）
            cmd, err = _build_engine_cmd(params, quiet=False)
            if err:
                return {'ok': False, 'error': err}

            _JOB_SEQ[0] += 1
            job_id = 'job%d' % _JOB_SEQ[0]
            _JOB_READER_DONE.clear()      # 新作业：重置读取完成信号
            startedAt = time.time()
            # **先登记再启动**：登记与占用检查在同一临界区内，杜绝
            # "同步接口在 Popen 与 _JOB.update 之间挤压进来"的窗口。
            _JOB.update({'id': job_id, 'proc': None, 'params': params, 'started': startedAt,
                         'ended': 0, 'lines': [], 'done': False, 'ok': None, 'aborted': False,
                         'returncode': None, 'elapsed': None, 'cmd': ' '.join(cmd),
                         'aliasNotes': aliasNotes, 'reserved': True})

    # 留一份"疏解前后对比"的快照，与 run_engine 行为一致
    global _PREV_SNAPSHOT
    _PREV_SNAPSHOT = _snapshot_now()
    try:
        proc = subprocess.Popen(cmd, cwd=ENGINE_DIR, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, bufsize=0, **_job_popen_kwargs())
    except Exception as e:
        # 启动失败：把刚登记的空壳撤掉，否则后续 job_start 会被自己挡住
        with _JOB_LOCK:
            if _JOB['id'] == job_id:
                _JOB.update({'id': None, 'done': True, 'reserved': False, 'proc': None})
        return {'ok': False, 'error': '启动引擎失败：%s' % e}

    with _JOB_LOCK:
        if _JOB['id'] == job_id:
            _JOB['proc'] = proc
            _JOB['reserved'] = False
    t = threading.Thread(target=_job_reader, args=(proc, job_id), daemon=True)
    t.start()
    # 收尾线程：进程结束后写回状态并刷新数据集缓存
    def _finish():
        rc = proc.wait()
        # 先等读取线程把 stdout 读完（最多 5 s）—— 否则 done=True 时 lines 可能还是残缺的
        _JOB_READER_DONE.wait(timeout=5.0)
        with _JOB_LOCK:
            if _JOB['id'] != job_id:
                return
            _JOB['done'] = True
            _JOB['returncode'] = rc
            _JOB['ended'] = time.time()
            _JOB['elapsed'] = round(_JOB['ended'] - _JOB['started'], 2)
            _JOB['ok'] = (rc == 0 and not _JOB['aborted'])
        invalidate()
        ok = (rc == 0 and not _JOB['aborted'])
        if ok:
            # 与阻塞版一致：成功后记住本次场景，供疏解方案在当前场景基础上调整
            global _LAST_SCENARIO
            _LAST_SCENARIO = _scenario_record(params)
            _remember_launch(params)
            # [nt] 单后端：作业自己已写全 19 键，只补一次 notApplied 落盘。
            try:
                stamp_not_applied()
                with _JOB_LOCK:
                    _JOB['lines'].append('[nt] 单后端数据集已写出（19 键）；'
                                         '未生效参数 %d 项' % len(_NOT_APPLIED))
                invalidate()
            except Exception as e:                            # noqa: BLE001
                with _JOB_LOCK:
                    _JOB['lines'].append('[nt] notApplied 落盘失败：%s' % e)
        # 调用方回调（例：trainline 用 UTF-8 回写导入溯源）。
        # 顺序必须在 invalidate() 之后、且**吞掉异常** —— 补写失败不该把一次成功的
        # 仿真变成失败，但也不能让它静默：原因写进作业输出尾部，界面上看得到。
        if on_finish is not None:
            try:
                on_finish(ok)
            except Exception as e:                            # noqa: BLE001
                with _JOB_LOCK:
                    _JOB['lines'].append('[on_finish 回调失败] %s' % e)
    threading.Thread(target=_finish, daemon=True).start()
    return {'ok': True, 'jobId': job_id, 'started': startedAt,
            'aliasNotes': aliasNotes,
            'note': '作业已异步启动。test01 无 IPC，**不支持真正的暂停/单步**；'
                    '可用 /api/engine/job/abort 中止，然后改参数重跑。'}


def _job_progress(lines, started, elapsed):
    """从引擎输出里估算进度（0~100）。

    引擎按阶段打印 "stage" 行；若一条都没解析到（例如 --quiet 或输出格式变了），
    就退化为"按时间估计"并把 estimated 标为 True，让界面如实显示这是估计值而不是真实进度。
    """
    total = None
    done = 0
    # 首选**引擎自己打的进度心跳** "PROGRESS=<百分比>"（见 tf_export.cpp 主循环）：
    # 这是真实进度，不是估计值。取最后一条（后续行会覆盖前面的百分比）。
    prog = None
    for ln in lines:
        m0 = re.match(r'\s*PROGRESS\s*=\s*(\d+)', ln)
        if m0:
            prog = int(m0.group(1))
    if prog is not None:
        return {'percent': int(min(100, max(0, prog))), 'estimated': False,
                'stage': None, 'stageTotal': None}
    # 退路一：阶段标记（若将来引擎按阶段打印）
    for ln in lines:
        m = re.search(r'stage\s+(\d+)\s*/\s*(\d+)', ln, re.I)
        if m:
            done = max(done, int(m.group(1)))
            total = int(m.group(2))
        m2 = re.search(r'阶段\s*(\d+)\s*/\s*(\d+)', ln)
        if m2:
            done = max(done, int(m2.group(1)))
            total = int(m2.group(2))
    if total:
        return {'percent': int(min(100, round(done * 100.0 / max(1, total)))), 'estimated': False,
                'stage': done, 'stageTotal': total}
    # 退路二：无任何标记时按 11 秒经验时长做时间估计（仅用于显示，不参与任何计算）
    est = min(99, int(elapsed / 11.0 * 100))
    return {'percent': est, 'estimated': True, 'stage': None, 'stageTotal': None}


def job_status(job_id=None, tail=200):
    """查询作业状态（进度 / 输出尾部 / 是否完成）。

    ★ 这里有一处必须处理的竞态：`done` 由收尾线程在 `proc.wait()` 返回后立刻置位，
    而输出是**另一个线程**逐行 append 的。若在此时读状态，会出现
    `done=True` 但 `lines` 还差最后一截（甚至为空）——界面就会"What？跑完了却一行输出都没有"。
    解决：当检测到进程已退出而 reader 线程仍在收集时，等一小会儿（最多 ~0.6 s）再取快照。
    """
    with _JOB_LOCK:
        if not _JOB['id']:
            return {'ok': True, 'active': False, 'jobId': None, 'note': '尚未启动过仿真作业'}
        if job_id and job_id != _JOB['id']:
            return {'ok': False, 'error': '未知作业：%s（当前 %s）' % (job_id, _JOB['id'])}
        proc = _JOB['proc']
        done = _JOB['done']
    # 已结束但输出可能还没读完：探测一下进程句柄（不持锁，避免阻塞 reader 之外的路径）
    if not done and proc is not None and proc.poll() is not None:
        for _ in range(12):                     # 最多等 ~0.6 s
            time.sleep(0.05)
            with _JOB_LOCK:
                if _JOB['done']:
                    break
    with _JOB_LOCK:
        if job_id and job_id != _JOB['id']:
            return {'ok': False, 'error': '未知作业：%s（当前 %s）' % (job_id, _JOB['id'])}
        elapsed = (_JOB['ended'] or time.time()) - _JOB['started']
        snap = {
            'ok': True, 'active': not _JOB['done'], 'jobId': _JOB['id'],
            'done': _JOB['done'], 'aborted': _JOB['aborted'], 'returncode': _JOB['returncode'],
            'elapsed': _JOB['elapsed'] if _JOB['done'] else round(elapsed, 2),
            'started': _JOB['started'], 'cmd': _JOB['cmd'],
            'params': _JOB['params'],
            'aliasNotes': _JOB.get('aliasNotes') or [],
            'lines': list(_JOB['lines'][-int(tail):]),
            'lineCount': len(_JOB['lines']),
        }
    snap['progress'] = _job_progress(_JOB['lines'], _JOB['started'], elapsed)
    return snap


def job_abort(job_id=None):
    """中止当前作业（整组杀进程）。**这不是"暂停"**：引擎没有断点续算能力，
    中止后必须改参数重跑；界面上不得把它显示成"暂停/继续"。"""
    with _JOB_LOCK:
        if not _JOB['id']:
            return {'ok': False, 'error': '没有正在运行的作业'}
        if job_id and job_id != _JOB['id']:
            return {'ok': False, 'error': '未知作业：%s' % job_id}
        if _JOB['done']:
            return {'ok': False, 'error': '作业已结束，无需中止', 'jobId': _JOB['id']}
        proc = _JOB['proc']
        _JOB['aborted'] = True
        jid = _JOB['id']
    _job_kill_tree(proc)
    return {'ok': True, 'jobId': jid, 'aborted': True,
            'note': '已中止引擎进程组。引擎无断点续算能力，如需继续请改参数重跑；'
                    '磁盘上的数据集保持中止前最后一次成功导出的内容。'}


def job_history():
    """当前作业的简要信息（供界面显示"上一次运行"）。"""
    with _JOB_LOCK:
        if not _JOB['id']:
            return {'ok': True, 'job': None}
        return {'ok': True, 'job': {
            'jobId': _JOB['id'], 'done': _JOB['done'], 'ok': _JOB['ok'],
            'aborted': _JOB['aborted'], 'elapsed': _JOB['elapsed'],
            'started': _JOB['started'], 'params': _JOB['params'],
        }}


# ---------------------------------------------------------------------------
# 实时调控（T 生效的全量重跑，非断点续算）
# ---------------------------------------------------------------------------
# 【语义（必须与界面文案一致）】
#   内核是批处理、无状态快照/恢复，因此"在 T 暂停 → 从 T 继续推演"做不到。
#   能做到的是**语义 B**：把"T 起改为 X"写进引擎本来就支持的参数
#   （--headway-plan 的分段间隔 / --platform-capacity / --turnback-time），
#   然后**从 0 重跑全程**，再与基线逐指标对比。界面上必须写"全量重跑（非续算）"。
#
# 【动作为什么只有这三项】
#   yyf 主机只对发车间隔、站台安全容量、折返作业耗时给了真参数；
#   停运班次 / 跳站 / 组模式仍是 dataset.scenario.notApplied 里点名的未支持项，
#   面板上必须置灰并给出 title，不能做成"看起来能下发"。
#
# 【基线为什么要在第一次下发时快照】
#   第二次下发时 dataset.json 已经是上一次调控的产物，再拿它当基线，
#   对比就变成"调控 vs 调控"。因此基线只在本次会话第一次下发时建立，
#   之后一直复用（跨进程重启则重新建立，避免拿旧数据集的基线去比新数据集）。
def _control_ensure_dir():
    try:
        if not os.path.isdir(CONTROL_DIR):
            os.makedirs(CONTROL_DIR)
    except OSError:
        pass


def _control_read(path, default=None):
    """直接读 JSON（不走 _load_json 的 mtime 缓存：这些文件小且要求实时）。"""
    try:
        with io.open(path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except (IOError, OSError, ValueError):
        return default


def _control_write(path, obj):
    """原子写 JSON（先 .tmp 再 rename），避免半截文件把下一次读取弄坏。"""
    _control_ensure_dir()
    tmp = path + '.tmp'
    try:
        with io.open(tmp, 'w', encoding='utf-8') as f:
            f.write(json.dumps(obj, ensure_ascii=False, indent=1))
        if os.path.isfile(path):
            os.remove(path)
        os.rename(tmp, path)
        return True, ''
    except (IOError, OSError) as e:
        return False, str(e)


def _control_num(v):
    """规范化为 int/float（保留两位小数）；不可用返回 None。"""
    if v is None or v == '':
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return int(round(f)) if abs(f - round(f)) < 1e-9 else round(f, 2)


def _control_kpis(ds=None):
    """从数据集里取 6 个对比指标（stats + trainRecords.peakOnboard）。"""
    ds = ds if isinstance(ds, dict) else (dataset(silent=True) or {})
    st = ds.get('stats') or {}
    tr = ds.get('trainRecords') or {}
    raw = {
        'totalDeparted': st.get('totalDeparted'),
        'totalAbandoned': st.get('totalAbandoned'),
        'averageWaitTime': st.get('averageWaitTime'),
        'averageTravelTime': st.get('averageTravelTime'),
        'peakOnboard': tr.get('peakOnboard'),
        'totalEventsProcessed': st.get('totalEventsProcessed'),
    }
    return dict((k, _control_num(raw.get(k))) for k in CONTROL_KPI_KEYS)


def _control_ops_kpis(ds=None):
    """运营侧口径的 6 个对比指标（yyf 的 stats + trainRecords.peakOnboard）。

    为什么需要第二套：合并数据集的 stats 是**乘客侧（test01）**口径；一旦本次调控
    超出 test01 能力（改发车间隔等），数据集会降级为 ops-only，此时再拿乘客侧基线
    去比运营侧结果就是"两把尺子量同一个东西"。这里按运行时的 composition 状态选尺子。
    """
    ds = ds if isinstance(ds, dict) else (dataset(silent=True) or {})
    comp = ((ds.get('meta') or {}).get('composition') or {})
    st = comp.get('operationsSideStats')
    if not st:
        st = ds.get('stats') if ((ds.get('meta') or {}).get('engine') == 'yyf') else {}
    raw = {
        'totalDeparted': (st or {}).get('totalDeparted'),
        'totalAbandoned': (st or {}).get('totalAbandoned'),
        'averageWaitTime': (st or {}).get('averageWaitTime'),
        'averageTravelTime': (st or {}).get('averageTravelTime'),
        'peakOnboard': comp.get('operationsSidePeakOnboard')
                      if comp.get('operationsSidePeakOnboard') is not None
                      else (ds.get('trainRecords') or {}).get('peakOnboard'),
        'totalEventsProcessed': (st or {}).get('totalEventsProcessed'),
    }
    return dict((k, _control_num(raw.get(k))) for k in CONTROL_KPI_KEYS)


def _control_delta(base, new):
    """逐指标差值（new − base）；任一侧缺失则记 None（不假装是 0）。"""
    out = {}
    for k in CONTROL_KPI_KEYS:
        a, b = (base or {}).get(k), (new or {}).get(k)
        out[k] = None if (a is None or b is None) else _control_num(b - a)
    return out


def _control_truthy(v):
    return str(v).strip().lower() not in ('', '0', 'false', 'no', 'off', 'none')


def _remember_launch(params):
    """记住**可重放的启动参数**（供调控在基线场景上叠加动作 / 还原基线）。"""
    global _LAST_LAUNCH
    try:
        _LAST_LAUNCH = json.loads(json.dumps(params or {}, ensure_ascii=False, default=str))
    except (TypeError, ValueError):
        _LAST_LAUNCH = dict(params or {})
    _control_write(CONTROL_LAST, {'at': time.strftime('%Y-%m-%d %H:%M:%S'),
                                  'session': CONTROL_SESSION, 'params': _LAST_LAUNCH})


def _control_last_params():
    """最近一次成功运行的启动参数：进程内优先，其次读持久化副本。"""
    if _LAST_LAUNCH:
        return dict(_LAST_LAUNCH)
    doc = _control_read(CONTROL_LAST, {}) or {}
    return dict(doc.get('params') or {})


def _control_headway(params=None, ds=None):
    """当前发车间隔（秒）：基线参数里的 headwayPlan 首段 > dataset.scenario.peakHeadway > 200。

    为什么先看启动参数：用户可能刚手动跑过 "0:180"，而 dataset 的 peakHeadway
    记录的是**本次运行的最大班距**，不一定等于计划首段。两者都不可用时退回 200 s
    （引擎默认口径），并在界面上显示这个值，让用户能看出"当前"是多少。
    """
    p = params if isinstance(params, dict) else _control_last_params()
    hp = str(p.get('headwayPlan') or '')
    if hp:
        try:
            seg = hp.split(',')[0].split(':')
            if len(seg) >= 2 and int(float(seg[1])) > 0:
                return int(float(seg[1]))
        except (TypeError, ValueError):
            pass
    scen = (ds if isinstance(ds, dict) else (dataset(silent=True) or {})).get('scenario') or {}
    try:
        v = int(scen.get('peakHeadway'))
        if v > 0:
            return v
    except (TypeError, ValueError):
        pass
    m = re.search(r'(\d+)\s*s', str(scen.get('headwayPlan') or ''))
    return int(m.group(1)) if m else 200


def _control_turnback(params=None, ds=None):
    """折返是否已开启 + 折返作业耗时。只有开启时 --turnback-time 才有效。"""
    p = params if isinstance(params, dict) else _control_last_params()
    scen = (ds if isinstance(ds, dict) else (dataset(silent=True) or {})).get('scenario') or {}
    on = _control_truthy(p.get('turnback')) or bool(scen.get('turnbackEnabled'))
    try:
        t = int(p.get('turnbackTime') or scen.get('turnbackTime') or 180)
    except (TypeError, ValueError):
        t = 180
    return on, t


def _control_job_busy():
    """异步作业在跑吗？（两个引擎同时写 data/ 会产出混合数据集，必须先拒绝）"""
    with _JOB_LOCK:
        return bool(_JOB['id'] and not _JOB['done'])


def _launch_from_dataset(ds=None):
    """从当前数据集反推一份"可重放"的启动参数。

    用途：数据集可能由 `tools/compose_run.py` / `run.bat` 直接产出，不经过
    `run_engine`，因此 `_LAST_LAUNCH` 可能还是上一次小规模试跑（例如 120 s）的参数。
    调控若拿它去重跑，就会在 11000 s 的基线上跑 120 s，对比结果完全失真。
    这里以数据集自身记录的场景为准，保证"基线与重跑"至少同一时长/同一站数。
    """
    ds = ds if isinstance(ds, dict) else (dataset(silent=True) or {})
    meta = ds.get('meta') or {}
    scen = ds.get('scenario') or {}
    traces = sorted((ds.get('traceMeta') or {}).keys(), key=lambda x: int(x))
    tr = (ds.get('traceMeta') or {}).get(traces[0]) if traces else {}
    p = {
        'simSeconds': int(meta.get('simSeconds') or 11000),
        'steps': int(meta.get('maxSteps') or 1000000),
        'groupMode': int(meta.get('groupMode') or 1),
        'stationCount': int(meta.get('stationCount') or 20),
        'traceStations': ','.join(traces) if traces else '5,12,17',
        'traceFrom': int((tr or {}).get('startTick') or 300),
        'traceTo': int((tr or {}).get('endTick') or 2400),
        'seriesStep': int((ds.get('series') or {}).get('step') or 10),
        'stageSeconds': int((ds.get('stationFlow') or {}).get('stageSeconds') or 900),
        'schedule': meta.get('schedule') or DEFAULT_SCHEDULE,
    }
    hp = str(scen.get('headwayPlan') or '')
    if hp and not hp.startswith('(默认') and not hp.startswith('（默认'):
        p['headwayPlan'] = hp
    # 若上次是"导入时刻表"且文件还在，重跑仍用它；文件已删则不带（避免 rc=2 硬失败）
    tf = str(scen.get('timetableFile') or '')
    if tf:
        base = os.path.basename(tf)
        cands = [tf, base,
                 os.path.join(DATA, 'trains', base),
                 os.path.join(DATA, 'trains', base.replace('.engine.csv', '.yyf.csv'))]
        for c in cands:
            if c and os.path.isfile(c):
                p['timetableFile'] = c
                p['importedTrainCount'] = int(scen.get('importedTrainCount') or 0)
                p['importedStopCount'] = int(scen.get('importedStopCount') or 0)
                break
    return p


def _launch_matches_dataset(p, ds):
    """启动参数与数据集是否是同一场景（时长/站数/发车间隔）。"""
    if not isinstance(p, dict) or not p:
        return False
    meta = ds.get('meta') or {}
    scen = ds.get('scenario') or {}
    try:
        if int(p.get('simSeconds') or 0) != int(meta.get('simSeconds') or 0):
            return False
        if int(p.get('stationCount') or 20) != int(meta.get('stationCount') or 20):
            return False
    except (TypeError, ValueError):
        return False
    hp_ds = str(scen.get('headwayPlan') or '')
    hp_p = str(p.get('headwayPlan') or '')
    ds_default = (not hp_ds) or hp_ds.startswith('(默认') or hp_ds.startswith('（默认')
    if ds_default:
        if hp_p:
            return False
    elif hp_p != hp_ds:
        return False
    # 导入时刻表文件可能已被删除（例如 trainline 删除方案后）：不能再拿它重跑
    tf = str(p.get('timetableFile') or '')
    if tf and not os.path.isfile(tf):
        return False
    return True


def _ensure_baseline():
    """建立/复用本次会话的基线快照（dataset.json 的逐字节副本）。

    @return (info, err)：info = {kpis, params, at, reused}
            err 非空 = 无法建立基线（例如还没有数据集），调用方必须原样返回给界面。
    """
    _control_ensure_dir()
    meta = _control_read(CONTROL_META, {}) or {}
    if os.path.isfile(CONTROL_BASELINE) and meta.get('session') == CONTROL_SESSION:
        base = _control_read(CONTROL_BASELINE, None)
        if isinstance(base, dict):
            return {'kpis': _control_kpis(base), 'opsKpis': _control_ops_kpis(base),
                    'params': meta.get('params') or {},
                    'at': meta.get('at'), 'reused': True}, None
    ds = dataset(silent=True)
    if not ds:
        return None, '尚未导出数据集，无法建立调控基线（请先跑一次引擎）'
    try:
        with io.open(os.path.join(DATA, 'dataset.json'), 'rb') as f:
            raw = f.read()
        with io.open(CONTROL_BASELINE, 'wb') as f:
            f.write(raw)
    except (IOError, OSError) as e:
        return None, '写入基线快照失败：%s' % e
    kpis = _control_kpis(ds)
    ops_kpis = _control_ops_kpis(ds)
    params = _control_last_params()
    # 基线参数必须与基线数据集同一场景：数据集可能由 compose_run/run.bat 直接产出，
    # 此时 _LAST_LAUNCH 还停留在上一次试跑/调控（时长、站数或发车间隔不同），不能拿来重跑。
    params = _control_last_params()
    if not _launch_matches_dataset(params, ds):
        params = _launch_from_dataset(ds)
    at = time.strftime('%Y-%m-%d %H:%M:%S')
    _control_write(CONTROL_META, {'session': CONTROL_SESSION, 'at': at,
                                  'kpis': kpis, 'opsKpis': ops_kpis, 'params': params})
    return {'kpis': kpis, 'opsKpis': ops_kpis, 'params': params, 'at': at, 'reused': False}, None


def _control_history_add(item):
    """追加一条方案历史，只保留最近 10 条。"""
    hist = _control_read(CONTROL_HISTORY, [])
    if not isinstance(hist, list):
        hist = []
    hist.append(item)
    hist = hist[-10:]
    _control_write(CONTROL_HISTORY, hist)
    return hist


def control_state():
    """调控面板的只读现状：当前发车间隔 / 折返开关 / 基线 / 历史 / 未支持项。"""
    ds = dataset(silent=True) or {}
    scen = ds.get('scenario') or {}
    tb_on, tb_time = _control_turnback(None, ds)
    meta = _control_read(CONTROL_META, {}) or {}
    base_kpis = None
    if os.path.isfile(CONTROL_BASELINE):
        base_doc = _control_read(CONTROL_BASELINE, None)
        base_kpis = _control_kpis(base_doc) if isinstance(base_doc, dict) else None
    hist = _control_read(CONTROL_HISTORY, [])
    if not isinstance(hist, list):
        hist = []
    not_applied = scen.get('notApplied') or {}
    return {
        'ok': True,
        'datasetAt': (ds.get('meta') or {}).get('generatedAt'),
        'headwaySec': _control_headway(None, ds),
        'turnbackOn': tb_on,
        'turnbackTime': tb_time,
        'platformCapacity': _control_num(scen.get('platformCapacity')) or 0,
        'simSeconds': _control_num((ds.get('meta') or {}).get('simSeconds')),
        'current': _control_kpis(ds),
        'currentOps': _control_ops_kpis(ds),
        # [nt] 单后端：乘客与运营来自同一次推演，KPI 一律 passengers 口径
        'kpiSource': 'passenger',
        'baseline': {
            'exists': os.path.isfile(CONTROL_BASELINE),
            'at': meta.get('at'),
            'kpis': base_kpis,
            'opsKpis': meta.get('opsKpis'),
            # 跨进程重启后旧基线不再代表"当前数据"，界面可据此提示
            'stale': bool(meta.get('session')) and meta.get('session') != CONTROL_SESSION,
        },
        'history': hist[-10:],
        'notApplied': not_applied,
        'actions': {
            'headwaySec': {'supported': True, 'param': '--headway-plan "0:<当前>,<T>:<新>"'},
            'platformCapacity': {'supported': True, 'param': '--platform-capacity'},
            'turnbackTime': {'supported': bool(tb_on), 'param': '--turnback-time',
                             'why': '' if tb_on else '折返作业未开启（先在下拉/⑩ 开启折返后再下发）'},
            'skipServices': {'supported': False, 'param': '--skip-services',
                             'why': 'yyf 主机未支持（见 dataset.scenario.notApplied）'},
            'express': {'supported': False, 'param': '--express',
                        'why': 'yyf 主机未支持（见 dataset.scenario.notApplied）'},
            'groupMode': {'supported': False, 'param': '--group-mode',
                          'why': 'yyf 主机未支持（见 dataset.scenario.notApplied）'},
        },
        'note': '调控 = 把「T 起改为 X」写进引擎参数后从 0 重跑全程；不是断点续算。',
    }


def control_apply(body=None):
    """下发一次调控：基线参数 + 动作 → 全量重跑 → 与基线对比 → 记历史。

    body = {t:int, actions:{headwaySec?, platformCapacity?, turnbackTime?}}
    """
    body = body or {}
    if _control_job_busy():
        with _JOB_LOCK:
            jid = _JOB['id']
        return {'ok': False, 'error': '异步仿真作业正在运行（jobId=%s），请先完成或中止后再下发'
                                      '（两个引擎同时写 data/ 会产出混合数据集）' % jid}
    try:
        t = int(float(body.get('t')))
    except (TypeError, ValueError):
        return {'ok': False, 'error': 't 必须是整数秒（收到：%r）' % (body.get('t'),)}
    if t < 0:
        return {'ok': False, 'error': 't 必须 ≥ 0（收到：%d）' % t}
    acts = body.get('actions') or {}
    if not isinstance(acts, dict):
        return {'ok': False, 'error': 'actions 必须是对象（收到：%r）' % (acts,)}

    info, err = _ensure_baseline()
    if err:
        return {'ok': False, 'error': err}
    base_kpis = info['kpis']
    # 基线参数 = 上次成功运行的启动参数。动作只在它**上面**覆盖受影响的键，
    # 不能整组清空：否则"基线本来就开着折返/限容，只改发车间隔"会把这些条件悄悄关掉，
    # 对比就变成"改了 A 同时删了 B"，结论不可解释。
    params = dict(info.get('params') or {})
    meta = dataset(silent=True) or {}
    current_headway = _control_headway(info.get('params'), meta)
    tb_on, tb_time = _control_turnback(info.get('params'), meta)

    applied, ignored, notes = {}, [], []
    h1 = acts.get('headwaySec')
    if h1 is not None and h1 != '':
        try:
            h1 = int(float(h1))
        except (TypeError, ValueError):
            h1 = -1
        if h1 <= 0:
            ignored.append('headwaySec=%r 不可用（需正整数秒），该动作已忽略' % (acts.get('headwaySec'),))
        else:
            params['headwayPlan'] = '0:%d,%d:%d' % (current_headway, t, h1)
            applied['headwaySec'] = h1
            applied['headwayPlan'] = params['headwayPlan']
    cap = acts.get('platformCapacity')
    if cap is not None and cap != '':
        try:
            cap = int(float(cap))
        except (TypeError, ValueError):
            cap = -1
        if cap < 0:
            ignored.append('platformCapacity=%r 不可用（需 ≥0），该动作已忽略'
                           % (acts.get('platformCapacity'),))
        else:
            params['platformSafetyCapacity'] = cap
            applied['platformCapacity'] = cap
            if cap > 0:
                notes.append('站台安全容量在 yyf 内核里是**全线唯一**条件（不是某站候车区容量），'
                             '设小会让乘客在进站环节被整体挡住，请谨慎解读对比结果')
    tb = acts.get('turnbackTime')
    if tb is not None and tb != '':
        try:
            tb = int(float(tb))
        except (TypeError, ValueError):
            tb = -1
        if not tb_on:
            ignored.append('turnbackTime 已忽略：折返作业未开启（见 actions.turnbackTime.why）')
        elif tb <= 0:
            ignored.append('turnbackTime=%r 不可用（需正整数秒），该动作已忽略'
                           % (acts.get('turnbackTime'),))
        else:
            params['turnback'] = 1
            params['turnbackTime'] = tb
            applied['turnbackTime'] = tb
    for k in acts:
        if k not in ('headwaySec', 'platformCapacity', 'turnbackTime'):
            ignored.append('%s 不是受支持的调控动作，已忽略' % k)

    sim_sec = (meta.get('meta') or {}).get('simSeconds')
    try:
        if sim_sec and t > int(sim_sec):
            notes.append('T=%d s 已超出本次仿真时长 %s s：发车间隔分段的 T 点落在窗口之外，'
                         '实际不会改变结果' % (t, sim_sec))
    except (TypeError, ValueError):
        pass

    r = run_engine(params)
    if not r.get('ok'):
        return {'ok': False,
                'error': '重跑失败：%s' % (r.get('error') or ('引擎返回码 %s' % r.get('returncode'))),
                'output': (r.get('output') or '')[-1500:],
                't': t, 'actions': applied, 'ignored': ignored}

    # 选择"同一把尺子"：本次若降级为 ops-only（例如改了发车间隔），
    # 就用运营侧 KPI 与运营侧基线比；否则用乘客侧（合并数据集）KPI。
    new_ds = dataset(silent=True) or {}
    comp_status = ((new_ds.get('meta') or {}).get('composition') or {}).get('status')
    ops_only = comp_status in (None, 'ops-only', 'degraded')
    if ops_only:
        kpi_source = 'operations'
        _base_doc = _control_read(CONTROL_BASELINE, None)
        base_eff = info.get('opsKpis') or _control_ops_kpis(_base_doc)
        if not any(v is not None for v in (base_eff or {}).values()):
            base_eff = base_kpis
        kpis = _control_ops_kpis(new_ds)
        notes.append('本次运行超出 test01 乘客侧能力，数据集为运营侧（yyf）独跑；'
                     '对比改用运营侧 KPI，不与合并数据集的乘客侧 KPI 混比')
    else:
        kpi_source = 'passenger'
        base_eff = base_kpis
        kpis = _control_kpis(new_ds)
    delta = _control_delta(base_eff, kpis)
    item = {
        'at': time.strftime('%Y-%m-%d %H:%M:%S'),
        't': t,
        'actions': dict(acts),
        'applied': applied,
        'kpis': kpis,
        'delta': delta,
        'kpiSource': kpi_source,
        'elapsed': r.get('elapsed'),
    }
    hist = _control_history_add(item)
    return {
        'ok': True,
        'note': '已重跑全程，指令在 T 秒生效（非断点续算）',
        'elapsed': r.get('elapsed'),
        't': t,
        'actions': applied,
        'ignored': ignored,
        'notes': notes,
        'kpis': kpis,
        'baselineKpis': base_eff,
        'kpiSource': kpi_source,
        'composition': r.get('composition'),
        'delta': delta,
        'headwayPlan': params.get('headwayPlan') or '',
        'params': r.get('params'),
        'aliasNotes': r.get('aliasNotes') or [],
        'historyItem': item,
        'history': hist,
    }


def control_restore(body=None):
    """还原基线：用**基线当时的启动参数**再全量重跑一次。

    为什么不是"把 baseline.json 复制回 dataset.json"：
    引擎一次运行会同时写 dataset.json / passengers.json / series.json / trace_*.json。
    只恢复 dataset.json 会让四类文件来自不同次运行（混合数据集），
    界面上的明细与汇总会互相矛盾。重跑一次虽然要 ~5 s，但产物是同一次运行的。
    """
    if _control_job_busy():
        with _JOB_LOCK:
            jid = _JOB['id']
        return {'ok': False, 'error': '异步仿真作业正在运行（jobId=%s），请先完成或中止后再还原' % jid}
    if not os.path.isfile(CONTROL_BASELINE):
        return {'ok': False, 'error': '尚未建立基线快照：请先执行一次「下发并重跑」'}
    base = _control_read(CONTROL_BASELINE, None)
    meta = _control_read(CONTROL_META, {}) or {}
    if not isinstance(base, dict) or not meta.get('session'):
        return {'ok': False, 'error': '基线快照不可用（baseline.json / baseline_meta.json 缺失或损坏）'}
    base_kpis = _control_kpis(base)
    params = dict(meta.get('params') or {})
    r = run_engine(params)
    if not r.get('ok'):
        return {'ok': False,
                'error': '按基线参数重跑失败：%s' % (r.get('error') or ('引擎返回码 %s' % r.get('returncode'))),
                'output': (r.get('output') or '')[-1500:]}
    kpis = _control_kpis()
    delta = _control_delta(base_kpis, kpis)
    item = {
        'at': time.strftime('%Y-%m-%d %H:%M:%S'),
        't': None,
        'actions': {'restore': True},
        'applied': {'restore': True},
        'kpis': kpis,
        'delta': delta,
        'elapsed': r.get('elapsed'),
    }
    hist = _control_history_add(item)
    return {
        'ok': True,
        'note': ('已按基线启动参数重跑全程，数据集回到基线（非断点续算）'
                 if params else
                 '基线启动参数未知（跨进程重启），已按引擎默认口径重跑；'
                 '若基线不是默认场景，请手工以基线参数再跑一次'),
        'restoredFrom': 'baseline-params' if params else 'engine-default',
        'elapsed': r.get('elapsed'),
        'kpis': kpis,
        'baselineKpis': base_kpis,
        'delta': delta,
        'params': r.get('params'),
        'historyItem': item,
        'history': hist,
    }


# ---------------------------------------------------------------------------
# 缓存
# ---------------------------------------------------------------------------
def invalidate():
    with _cache_lock:
        _cache.clear()


def _load_json(name, default=None):
    path = os.path.join(DATA, name)
    st = _stat(path)
    if not st:
        return default
    key = (name, st['mtime'], st['size'])
    with _cache_lock:
        if key in _cache:
            return _cache[key]
    try:
        with io.open(path, 'r', encoding='utf-8') as f:
            obj = json.load(f)
    except Exception:
        return default
    with _cache_lock:
        # 只保留该名字的最新条目，避免缓存膨胀
        for k in [k for k in _cache if k[0] == name]:
            del _cache[k]
        _cache[key] = obj
    return obj


def dataset(silent=False):
    """dataset.json。此文件较大（含 series），前端通常只用 /api/overview 等切片接口。"""
    return _load_json('dataset.json')


def passengers():
    return _load_json('passengers.json', {'count': 0, 'list': []})


def series():
    return _load_json('series.json', {'step': 0, 'ticks': [], 'data': {}})


def trace_index():
    ds = dataset(silent=True)
    if not ds:
        return []
    tm = ds.get('traceMeta') or {}
    out = []
    for k, v in tm.items():
        item = dict(v)
        s = _stat(os.path.join(DATA, item.get('file', '')))
        item['size'] = s['size'] if s else 0
        out.append(item)
    out.sort(key=lambda x: x.get('station', 0))
    return out


def trace(station):
    return _load_json('trace_%s.json' % int(station))


# ---------------------------------------------------------------------------
# 站台结构口径（由引擎常量 + 引擎初始化后的 PlatformMap 派生，与 tf_export 同源）
# ---------------------------------------------------------------------------
def structure():
    ds = dataset(silent=True)
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集（请先在「引擎与数据」视图运行引擎）'}
    cfg = ds.get('config', {})
    pf = cfg.get('platform', {})
    width = pf.get('width', 12.0)
    length = pf.get('length', 45.0)
    door_count = int(pf.get('doorCount', 8))
    doors_per_car = int(pf.get('doorsPerCar', 2))
    door_w = pf.get('doorWidth', 2.0)
    spacing = pf.get('doorSpacing', 5.0)
    first_center = pf.get('doorFirstCenter', 5.0)
    depth = pf.get('concourseDepth', 1.0)
    up_x = pf.get('upDoorTrainX', 0.3)
    down_x = pf.get('downDoorTrainX', 11.7)

    doors = []
    for k in range(door_count):
        cy = first_center + spacing * k
        doors.append({
            'index': k,
            'car': k // doors_per_car,
            'upSlot': [0.0, cy - door_w / 2, 1.0, cy + door_w / 2],
            'downSlot': [11.0, cy - door_w / 2, 12.0, cy + door_w / 2],
            'yMin': round(cy - door_w / 2, 3),
            'yMax': round(cy + door_w / 2, 3),
            'centerY': round(cy, 3),
            'upTarget': [up_x, round(cy, 3)],
            'downTarget': [down_x, round(cy, 3)],
        })

    # 区域表（与 PlatformMap::Initialize 的构造顺序一致：2 端厅 + 4 核心段 + 8 左槽 + 8 右槽）
    y0, y1 = depth, length - depth
    band = (y1 - y0) / 4.0
    zones = [{'index': 0, 'kind': 1, 'side': -1, 'door': -1, 'area': [1.0, 0.0, 11.0, depth],
              'label': '上端进出站厅'}]
    for b in range(4):
        zones.append({'index': 1 + b, 'kind': 0, 'side': -1, 'door': -1,
                      'area': [1.0, round(y0 + band * b, 3), 11.0, round(y0 + band * (b + 1), 3)],
                      'label': '核心段 %d' % (b + 1)})
    zones.append({'index': 5, 'kind': 1, 'side': -1, 'door': -1,
                  'area': [1.0, round(length - depth, 3), 11.0, length], 'label': '下端进出站厅'})
    for k in range(door_count):
        cy = first_center + spacing * k
        zones.append({'index': 6 + k, 'kind': 2, 'side': 0, 'door': k,
                      'area': [0.0, round(cy - door_w / 2, 3), 1.0, round(cy + door_w / 2, 3)],
                      'label': '左(上行)门洞槽位 %d' % k})
    for k in range(door_count):
        cy = first_center + spacing * k
        zones.append({'index': 14 + k, 'kind': 2, 'side': 1, 'door': k,
                      'area': [11.0, round(cy - door_w / 2, 3), 12.0, round(cy + door_w / 2, 3)],
                      'label': '右(下行)门洞槽位 %d' % k})

    # 墙段：按引擎 RebuildWalls 的解析式重建（封堵 38 条 / 单侧全开 46 条 / 两侧全开 54 条）
    def build_walls(side_states):
        """side_states: [left_state, right_state]，0=封堵 2=开放。返回墙段列表 + 条数。"""
        walls = []
        walls.append([0.0, 0.0, width, 0.0])          # 两端边界
        walls.append([0.0, length, width, length])
        walls.append([0.0, 0.0, 0.0, length])          # 两侧车体外沿
        walls.append([width, 0.0, width, length])
        for side in (0, 1):
            wx = 1.0 if side == 0 else 11.0
            sx0, sx1 = (0.0, 1.0) if side == 0 else (11.0, 12.0)
            cursor = 0.0
            for k in range(door_count):
                cy = first_center + spacing * k
                dy0, dy1 = cy - door_w / 2, cy + door_w / 2
                if dy0 > cursor:
                    walls.append([wx, cursor, wx, dy0])
                if side_states[side] == 0:
                    walls.append([wx, dy0, wx, dy1])   # 门洞封堵段
                else:
                    walls.append([sx0, dy0, sx1, dy0])  # 槽位下侧壁
                    walls.append([sx0, dy1, sx1, dy1])  # 槽位上侧壁
                cursor = dy1
            if cursor < length:
                walls.append([wx, cursor, wx, length])
        return walls

    walls_closed = build_walls([0, 0])
    walls_open_left = build_walls([2, 0])
    walls_open_both = build_walls([2, 2])

    sf = cfg.get('socialForce', [])
    return {
        'ok': True,
        'platform': pf,
        'line': cfg.get('line', {}),
        'train': cfg.get('train', {}),
        'group': cfg.get('group', {}),
        'global': cfg.get('global', {}),
        'conditions': cfg.get('conditions', []),
        'doors': doors,
        'zones': zones,
        'walls': {'closed': walls_closed, 'openLeft': walls_open_left, 'openBoth': walls_open_both},
        'wallCounts': {'closed': len(walls_closed), 'openLeft': len(walls_open_left), 'openBoth': len(walls_open_both)},
        'socialForce': sf,
        'rawDoc': structural_doc_sections(),
    }


_structure_raw_cache = {}


def structural_doc_sections():
    """读取 test01/output/platform_structure.txt 的章节标题与首段（如实展示引擎自带口径文档）。"""
    p = os.path.join(TEST01, 'output', 'platform_structure.txt')
    st = _stat(p)
    if not st:
        return []
    key = (st['mtime'], st['size'])
    if _structure_raw_cache.get('key') == key:
        return _structure_raw_cache['val']
    sections = []
    cur = None
    try:
        with io.open(p, 'r', encoding='utf-8', errors='replace') as f:
            for line in f:
                line = line.rstrip('\n')
                if line.startswith('【'):
                    cur = {'title': line.strip(), 'lines': []}
                    sections.append(cur)
                elif cur is not None:
                    if len(cur['lines']) < 24:
                        cur['lines'].append(line)
    except Exception:
        return []
    _structure_raw_cache['key'] = key
    _structure_raw_cache['val'] = sections
    return sections


# ---------------------------------------------------------------------------
# 需求计划表（test01 的输入产物）只读聚合
# ---------------------------------------------------------------------------
_schedule_cache = {}
_SCHEDULE_SCHEMA = 3      # 解析口径版本：改动下方聚合逻辑时递增，可让旧缓存自动失效


def schedule_summary(force=False):
    """
    对 test01/passenger_schedule.csv 做只读聚合。10 万行，逐行流式解析后缓存为 JSON。
    列：ArrivalTime,StartStationID,DestinationStationID,MaxWaitTime,MaxTransferCount
    缓存有效性 = 源文件 (mtime,size) 未变 **且** 解析口径版本一致。
    """
    p = nt_profile().get('schedule') or os.path.join(TEST01, 'passenger_schedule.csv')   # [nt]
    if not os.path.isfile(p):
        return {'ok': False, 'error': '未找到需求计划表：%s' % p}
    st = _stat(p)
    out_path = os.path.join(DATA, 'schedule_summary.json')
    cached = _load_json('schedule_summary.json')
    if (cached and not force
            and cached.get('_schema') == _SCHEDULE_SCHEMA
            and cached.get('_src', {}).get('mtime') == st['mtime']
            and cached.get('_src', {}).get('size') == st['size']):
        return cached

    t0 = time.time()
    n = 0
    blank = 0          # 空行（该 CSV 实测 100000 行中有 60000 行为空）
    skipped = 0        # 其他无效行（字段不足/非整数/起终站非法）
    bad_station = 0
    total_wait = 0
    total_mtc = 0
    arrival_bins = {}      # 100s 分桶
    od = {}                # "start,dest" -> count
    by_start = {}
    by_dest = {}
    wait_hist = {}         # 60s 分桶
    mtc_hist = {}
    t_min, t_max = None, None

    ds = dataset(silent=True) or {}
    max_station = _valid_count((ds.get('meta') or {}).get('stationCount'))
    if max_station is None:
        max_station = _valid_count(_line_csv_station_count(nt_profile()))
    if max_station is None:
        max_station = TOPOLOGY_DEFAULT

    with io.open(p, 'r', encoding='utf-8-sig', errors='replace', newline='') as f:
        rdr = csv.reader(f)
        header = next(rdr, None)
        for row in rdr:
            if not row or all((c or '').strip() == '' for c in row):
                blank += 1
                continue
            if len(row) < 4:
                skipped += 1
                continue
            try:
                at = int(row[0]); ss = int(row[1]); ds = int(row[2])
                mw = int(row[3]) if len(row) > 3 and row[3] != '' else 600
                mtc = int(row[4]) if len(row) > 4 and row[4] != '' else 1
            except ValueError:
                skipped += 1
                continue
            if ss <= 0 or ds <= 0 or ss == ds:
                skipped += 1
                continue
            if not (1 <= ss <= max_station) or not (1 <= ds <= max_station):
                bad_station += 1
            n += 1
            total_wait += mw
            total_mtc += mtc
            arrival_bins[(at // 100) * 100] = arrival_bins.get((at // 100) * 100, 0) + 1
            od[(ss, ds)] = od.get((ss, ds), 0) + 1
            by_start[ss] = by_start.get(ss, 0) + 1
            by_dest[ds] = by_dest.get(ds, 0) + 1
            wait_hist[(mw // 60) * 60] = wait_hist.get((mw // 60) * 60, 0) + 1
            mtc_hist[mtc] = mtc_hist.get(mtc, 0) + 1
            if t_min is None or at < t_min: t_min = at
            if t_max is None or at > t_max: t_max = at

    # OD 矩阵：覆盖当前数据集站号范围
    stations = sorted(set(list(by_start.keys()) + list(by_dest.keys())))
    if not stations:
        stations = list(range(1, max_station + 1))
    smin, smax = min(stations), max(stations)
    mat = []
    for i in range(smin, smax + 1):
        row = []
        for j in range(smin, smax + 1):
            row.append(od.get((i, j), 0))
        mat.append(row)

    result = {
        'ok': True,
        'file': os.path.relpath(p, ROOT),
        'sizeBytes': st['size'],
        'header': header,
        'rows': n,
        'blank': blank,
        'skipped': skipped,
        'rawLines': n + blank + skipped,
        'badStation': bad_station,
        'parseSeconds': round(time.time() - t0, 2),
        'arrivalRange': [t_min, t_max],
        'avgMaxWaitTime': round(total_wait / n, 1) if n else None,
        'avgMaxTransferCount': round(total_mtc / n, 2) if n else None,
        'arrivalHistogram': {str(k): v for k, v in sorted(arrival_bins.items())},
        'waitHistogram': {str(k): v for k, v in sorted(wait_hist.items())},
        'transferHistogram': {str(k): v for k, v in sorted(mtc_hist.items())},
        'byStartStation': {str(k): v for k, v in sorted(by_start.items())},
        'byDestStation': {str(k): v for k, v in sorted(by_dest.items())},
        'odMatrix': {'stationMin': smin, 'stationMax': smax, 'matrix': mat},
        'stationCount': max_station,
        'maxStation': max_station,
        'peakBin': max(arrival_bins.items(), key=lambda kv: kv[1])[0] if arrival_bins else None,
        'blankLines': '原始行 %d，空行 %d，其他无效行 %d，有效需求 %d 行。'
                      % (n + blank + skipped, blank, skipped, n),
        '_schema': _SCHEDULE_SCHEMA,
        '_src': {'path': p, 'mtime': st['mtime'], 'size': st['size']},
    }
    try:
        with io.open(out_path, 'w', encoding='utf-8') as f:
            json.dump(result, f, ensure_ascii=False)
    except Exception:
        pass
    invalidate()
    with _cache_lock:
        _cache[('schedule_summary.json', st['mtime'], st['size'])] = result
    return result


# ---------------------------------------------------------------------------
# 切片查询（把大 JSON 变成前端友好的分页/筛选接口）
# ---------------------------------------------------------------------------
def overview():
    ds = dataset(silent=True)
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集'}
    return {
        'ok': True,
        'meta': ds.get('meta'),
        'stats': ds.get('stats'),
        'events': ds.get('events'),
        'flow': ds.get('flow'),
        'statusNames': ds.get('statusNames'),
        'trainStatusNames': ds.get('trainStatusNames'),
        'doorStateNames': ds.get('doorStateNames'),
        'config': ds.get('config'),
        # 列车定员（运营侧权威）：冲突视图 C2 的默认分母，避免前端写死 200 造成假满载
        'trainCapacity': (ds.get('trainRecords') or {}).get('capacity'),
        'traces': trace_index(),
    }


def station_list():
    ds = dataset(silent=True)
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集'}
    # 从时间序列里补出每站的峰值/均值（末态快照在仿真结束时几乎全空，单看末态没有信息量）
    sr = series()
    peak, mean, peakAt = {}, {}, {}
    mat = (sr.get('data') or {}).get('pool') or []
    ticks = sr.get('ticks') or []
    for i, vals in enumerate(mat):
        if not vals:
            continue
        mx, at = 0, 0
        s = 0
        for j, v in enumerate(vals):
            s += v
            if v > mx:
                mx, at = v, (ticks[j] if j < len(ticks) else 0)
        peak[i + 1] = mx
        mean[i + 1] = round(s / len(vals), 1)
        peakAt[i + 1] = at

    out = []
    for s in ds.get('stations', []):
        sid = s.get('id')
        out.append({
            'id': sid,
            'entranceQueue': s.get('entranceQueue', 0),
            'waitingQueue': s.get('waitingQueue', 0),
            'alightingQueue': s.get('alightingQueue', 0),
            'leavingQueue': s.get('leavingQueue', 0),
            'poolCount': s.get('poolCount', 0),
            'peakPool': peak.get(sid, 0),
            'meanPool': mean.get(sid, 0),
            'peakAt': peakAt.get(sid, 0),
            'doorState': s.get('doorState', [0, 0]),
            'doorLoad': s.get('doorLoad'),
            'alightLoad': s.get('alightLoad'),
            'corridorBusy': s.get('corridorBusy', [0, 0]),
            'hasTrace': any(t.get('station') == sid for t in trace_index()),
        })
    return {'ok': True, 'stations': out, 'count': len(out),
            'seriesStep': sr.get('step'), 'note': 'poolCount 为仿真末态；peakPool/meanPool 取自逐刻时间序列'}


def passenger_list(q=None, status=None, limit=200, offset=0, station=None):
    data = passengers()
    rows = data.get('list', [])
    status_names = (dataset(silent=True) or {}).get('statusNames', {})

    def match(p):
        if status not in (None, '', 'all'):
            try:
                if int(p.get('st')) != int(status):
                    return False
            except (TypeError, ValueError):
                return False
        if station not in (None, '', 'all'):
            try:
                sid = int(station)
            except (TypeError, ValueError):
                sid = None
            if sid is not None and p.get('ss') != sid and p.get('ds') != sid:
                return False
        if q not in (None, ''):
            try:
                if int(p.get('id')) != int(q):
                    return False
            except (TypeError, ValueError):
                return False
        return True

    hit = [p for p in rows if match(p)]
    total = len(hit)
    page = hit[offset:offset + limit]
    for p in page:
        p['stName'] = status_names.get(str(p.get('st')), '—')
    return {'ok': True, 'total': total, 'offset': offset, 'limit': limit,
            'rows': page, 'statusNames': status_names}


def passenger_detail(pid):
    data = passengers()
    for p in data.get('list', []):
        if p.get('id') == pid:
            ds = dataset(silent=True) or {}
            p['stName'] = (ds.get('statusNames') or {}).get(str(p.get('st')), '—')
            return {'ok': True, 'passenger': p}
    return {'ok': False, 'error': '未找到乘客 %s' % pid}


def group_list(limit=300):
    ds = dataset(silent=True)
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集'}
    g = ds.get('groups', {})
    rows = sorted(g.get('list', []), key=lambda x: -x.get('size', 0))[:limit]
    return {'ok': True, 'summary': {k: v for k, v in g.items() if k != 'list'},
            'rows': rows, 'statusNames': ds.get('groupStatusNames', {})}


def train_list():
    ds = dataset(silent=True)
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集'}
    return {'ok': True,
            'alive': ds.get('trains', []),
            'trainCount': (ds.get('meta') or {}).get('trainCount', 0),
            'oneWayTime': (ds.get('config', {}).get('train', {}) or {}).get('oneWayTime'),
            'statusNames': ds.get('trainStatusNames', {}),
            'timetable': ds.get('timetable', {'plan': [], 'actual': [], 'serviceCount': 0})}


def timetable(filter_dir=None, limit=12):
    ds = dataset(silent=True)
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集'}
    tt = ds.get('timetable', {})
    plan = tt.get('plan', [])
    actual = {a['trainID']: a for a in tt.get('actual', [])}
    rows = []
    for p in plan:
        if filter_dir not in (None, '', 'all') and int(p.get('direction', 0)) != int(filter_dir):
            continue
        a = actual.get(p['trainID'])
        rows.append({'trainID': p['trainID'], 'direction': p['direction'],
                     'plan': p['stops'], 'actual': (a or {}).get('stops', [])})
        if len(rows) >= limit:
            break
    return {'ok': True, 'rows': rows, 'serviceCount': tt.get('serviceCount', 0),
            'planTotal': len(plan), 'actualTotal': len(actual)}


def series_data(metric='pool', stations=None):
    s = series()
    data = s.get('data', {})
    if metric not in data:
        return {'ok': False, 'error': '未知指标：%s（可用：%s）' % (metric, ','.join(sorted(data.keys())))}
    mat = data[metric]
    n = s.get('stationCount', len(mat))
    idx = list(range(n))
    if stations:
        # 只认数字站号；'all'、空串、字母等一律忽略（等价于不筛选）
        want = set()
        for tok in str(stations).split(','):
            tok = tok.strip()
            if tok.isdigit():
                want.add(int(tok))
        if want:
            idx = [i for i in idx if (i + 1) in want]
    return {'ok': True, 'metric': metric, 'step': s.get('step'), 'ticks': s.get('ticks', []),
            'stationCount': n,
            'series': [{'station': i + 1, 'values': mat[i]} for i in idx]}


def export_csv(kind):
    """把当前数据集里的聚合结果导出为 CSV（纯文本，前端直接 Blob 下载或此处下载）。"""
    ds = dataset(silent=True)
    if not ds:
        return None
    buf = io.StringIO()
    w = csv.writer(buf)
    if kind == 'stations':
        w.writerow(['station', 'entranceQueue', 'waitingQueue', 'alightingQueue', 'leavingQueue',
                    'poolCount', 'doorLeft', 'doorRight'])
        for s in ds.get('stations', []):
            w.writerow([s['id'], s['entranceQueue'], s['waitingQueue'], s['alightingQueue'],
                        s['leavingQueue'], s['poolCount'], s['doorState'][0], s['doorState'][1]])
    elif kind == 'passengers':
        w.writerow(['id', 'startStation', 'currentStation', 'destStation', 'arrivalTime', 'status',
                    'maxWait', 'waitTime', 'travelTime', 'groupId', 'trainId', 'doorSlot'])
        for p in passengers().get('list', []):
            w.writerow([p['id'], p['ss'], p['cs'], p['ds'], p['at'], p['st'], p['mw'],
                        p['wt'], p['tt'], p['gid'], p['tid'], p['slot']])
    elif kind == 'groups':
        w.writerow(['groupId', 'locationType', 'locationID', 'segmentEnd', 'status', 'sceneTime',
                    'carIndex', 'size'])
        for g in ds.get('groups', {}).get('list', []):
            w.writerow([g['id'], g['locationType'], g['locationID'], g['segmentEnd'],
                        g['status'], g['sceneTime'], g['carIndex'], g['size']])
    elif kind == 'timetable':
        w.writerow(['trainID', 'direction', 'station', 'planArrive', 'planDepart',
                    'actualArrive', 'actualDepart'])
        actual = {a['trainID']: {s['station']: s for s in a['stops']}
                  for a in ds.get('timetable', {}).get('actual', [])}
        for p in ds.get('timetable', {}).get('plan', []):
            am = actual.get(p['trainID'], {})
            for s in p['stops']:
                a = am.get(s['station'], {})
                w.writerow([p['trainID'], p['direction'], s['station'], s['arrive'], s['depart'],
                            a.get('arrive', ''), a.get('depart', '')])
    elif kind in ('series', 'series_wide'):
        # ==================== 细粒度车站客流演化日志（G13）====================
        # 【为什么需要这条通道】dataset.series 里存的是**逐 seriesStep（默认 10 s）
        # 采样的车站客流演化**：每站每刻的站台在场人数 / 候车 / 进站 / 离站 / 下车 / 门洞开闭。
        # 它是课题要求的"车站客流演化日志"里**真正细粒度**的那一份 —— 而
        # /api/dataset/records 的 stationFlow 只有 stageSeconds（默认 900 s）阶段粒度，
        # 且 series 此前**没有任何导出通道**（只能通过 /api/series 拿 JSON）。
        # 因此这里补上两种形态，服务不同用途：
        #   series      长表（station,tick,time,metric,value）：通用、便于 pandas 长表分析
        #   series_wide 宽表（station,tick,time,pool,waiting,entrance,leaving,alighting,doorOpen）：
        #               一行=一个(站,刻)，适合直接喂给表格/画图/大模型微调样本
        ser = ds.get('series') or {}
        ticks = ser.get('ticks') or []
        step = ser.get('step')
        data = ser.get('data') or {}
        if not ticks or not data:
            return None
        # 站号：series.data 的每个 metric 都是「按站索引的二维数组」，站号即下标+1。
        # 不依赖 keys 的顺序，取所有 metric 的最大长度作为站数（更稳）。
        nStation = max(len(v) for v in data.values() if isinstance(v, list))
        metrics = sorted(data.keys())
        if kind == 'series':
            w.writerow(['station', 'tick', 'timeSec', 'metric', 'value'])
            for si in range(nStation):
                for ti, tick in enumerate(ticks):
                    for m in metrics:
                        rows = data.get(m) or []
                        if si >= len(rows):
                            continue
                        arr = rows[si]
                        if ti >= len(arr):
                            continue
                        w.writerow([si + 1, tick, tick, m, arr[ti]])
        else:
            w.writerow(['station', 'tick', 'timeSec'] + metrics)
            for si in range(nStation):
                for ti, tick in enumerate(ticks):
                    row = [si + 1, tick, tick]
                    ok = False
                    for m in metrics:
                        rows = data.get(m) or []
                        v = ''
                        if si < len(rows) and ti < len(rows[si]):
                            v = rows[si][ti]
                            ok = True
                        row.append(v)
                    if ok:
                        w.writerow(row)
    else:
        return None
    return buf.getvalue()

# ---------------------------------------------------------------------------
# yyf 对齐：参数支持度降级（2026-10-28）
# ---------------------------------------------------------------------------
# ⑰ 参数表原先按旧后端（test01/LineStation）标成 ok；yyf 没有对应入口的参数
# 必须在这里降级为 todo，否则界面会显示"已生效"而实际点了没反应 —— 这是本项目
# 明令禁止的"假装支持"。降级依据：主机把同义参数写进 dataset.scenario.notApplied。
_YYF_DOWNGRADE = {
    'walkJitter':          'yyf 的走行速率差异是编译期常量（SF_V0_JITTER=0.30），无运行期 setter；主机已标 notApplied',
    'walkSeed':            '同上：走行随机种子不可注入',
    'walkTimeJitter':      '同上：走行时长抖动不可注入',
    'walkSlowRatio':       '同上：慢速乘客比例不可注入',
    'walkSlowFactor':      '同上：慢速系数不可注入',
    'entranceWalkSec':     '同上：闸机走行时间不可注入',
    'entranceWalkSpreadSec': '同上：闸机走行抖动不可注入',
    'deviation':           'yyf 无逐车时刻改写入口（TrainDepart 时刻由运行时分与停站时分算出），--jitter 已标 notApplied',
    'routing':             'yyf 的 Train 无终到站字段，动态时刻表固定跑到端站；小交路需内核支持',
    'turnbackFile':        '主机按命令行参数构造 WuDRConfig，未接 key=value 覆盖文件',
}
for _p in SCENARIO_PARAMS:
    if _p['key'] in _YYF_DOWNGRADE:
        _p['level'] = 'todo'
        _p['why'] = _YYF_DOWNGRADE[_p['key']]

# 变编组：只改车底定员与导出值，站台物理车门数固定 8（yyf 的 COND_TRAIN_CAR_COUNT=4×2）
for _p in SCENARIO_PARAMS:
    if _p['key'] == 'formation':
        _p['level'] = 'partial'
        _p['why'] = ('yyf 的 TrainSet 有 CarCount/Capacity，主机按 --formation-plan 改定员与导出值；'
                     '但站台物理车门数固定为 8（4 车厢 × 2 门），物理层面不随编组变化')
