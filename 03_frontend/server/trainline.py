# -*- coding: utf-8 -*-
"""
trainline.py —— 线路与列车班次导入

【要解决的问题】
  test01 引擎里线路拓扑与时刻表都是**硬编码/解析式生成**的：
    · 拓扑：LINE_STATION_COUNT = 20 的单线，方向由 GetFirstStation(dir) 决定；
    · 时刻表：引擎主机的 GenerateScenarioTimetable 按「发车间隔 + 快慢车 + 小交路」推出来。
  于是"我有一条自己排的时刻表"这件事无法表达 —— 只能在有限几个参数里调。
  本模块补上这条通道：**把外部线路表与列车时刻表导入，并让导入的时刻表真正驱动推演。**

【架构分工（与 README 的红线一致）】
  · 本模块只做「解析 / 校验 / 规范化 / 落盘」，**不重新实现任何仿真逻辑**；
  · test01 仍然只读，不被改动；
  · 真正"按导入时刻表铺事件"发生在引擎主机 frontend_test01/engine/tf_export.cpp 的
    `--timetable-file` 分支里 —— 本模块负责把规范化后的时刻表写成它要读的中间 CSV。

【能做什么 / 不能做什么（如实标注，不夸大）】
  · **能**：逐车指定到发时刻、停站方案（跳站）、方向、编组/定员、车次号；
          并让引擎按它铺 TrainArrive/TrainDepart 事件，运行图/拥挤度/KPI 随之改变。
  · **不能**：改变线路拓扑。引擎是编译期 20 站单线（LINE_STATION_COUNT 是常量，
          GetNextStationID 按它算），因此导入的线路表**必须**是 1..20 的站号；
          可以给出站名/里程/坐标，它们用于展示与运行图纵轴口径，不改变引擎拓扑。
          多线路 / 任意拓扑需要改内核，不在前端范围内（见 /api/capability）。

【数据模型（导入文档，JSON）】
  {
    "version": 1,
    "meta":  {"name": "早高峰加密方案", "source": "manual"},
    "line":  {
      "id": "L1", "name": "单线 20 站", "color": "#0a246a",
      "stations": [{"id":1, "name":"…", "km":0.0, "x":0, "y":0}, …]
    },
    "trains": [
      {"trainID":1, "service":"1001", "direction":1, "capacity":2000, "cars":4,
       "note":"",
       "stops":[{"station":1, "arrive":0,   "depart":30},
                {"station":2, "arrive":150, "depart":180}, …]}
    ],
    "defaults": {"capacity":2000, "cars":4}
  }

【文件格式】
  · JSON：上面这个结构；也兼容旧版前端的 `{line:{stations,sections}}` 与
          `{trains:[{depart,dir,stops,capacity}]}` 形态（字段名做同义映射）。
  · CSV（两种，自动判别）：
      ① 长表（一行一个停站，最通用、粘贴友好）
         trainID,direction,station,arrive,depart,capacity,cars
      ② 宽表（一行一列车，Excel 里最自然）
         trainID,direction,capacity,cars,times
         其中 times 形如 "1:0/30,2:150/180"（站号:到/发），或用 stations 列给站序、times 只给时刻。
  · 粘贴文本同样支持；浏览器 <input type=file> 选中的文件也在前端读成文本后走同一条路。
"""
import csv
import io
import json
import os
import re
import time

import engine_host as EH

# ---------------------------------------------------------------------------
# 常量：与引擎口径严格对齐
# ---------------------------------------------------------------------------
# 引擎的线路规模。**这是硬约束**：导入的线路表必须是 1..STATION_COUNT。
# 之所以不写死 20，而是从引擎产物里读：站号范围一旦由 test01 变了，这里会跟着变，
# 不会出现"前端以为 20 站、引擎实际 N 站"的静默错配。
STATION_DEFAULT = 20
DEFAULT_INTERVAL_KM = 2.0          # 未给里程时的默认站间距（仅用于展示与运行图纵轴）
CAPACITY_PER_CAR_DEFAULT = 500     # 与 tf_export.cpp 的 CAPACITY_PER_CAR 同源
CARS_MIN, CARS_MAX = 1, 12

IMPORT_DIRNAME = 'trains'          # data/trains/ 下存放导入文档与中间 CSV
SCHEMA_VERSION = 1

# 方向取值：+1 上行（站号递增）/ -1 下行（站号递减）。与引擎 Train::Direction 一致。
DIRS = (1, -1)


def station_count():
    """引擎的线路站数。

    口径优先级：
      1. `engine_host.station_count()` —— **当前生效的运行期拓扑**
         （用户在 ⑰ 改了站数但还没重跑时，数据集里仍是旧站数；
         此时导入校验必须按**新拓扑**判，否则"改了拓扑却还能导入越界站号"）；
      2. 数据集 `config.line` 里记录的站数；
      3. 默认 20。
    """
    try:
        n = int(EH.station_count())
        if n > 0:
            return n
    except Exception:
        pass
    ds = EH.dataset(silent=True) or {}
    line = ((ds.get('config') or {}).get('line') or {})
    for key in ('stationCount', 'lineStationCount', 'stations'):
        v = line.get(key)
        try:
            if v and int(v) > 0:
                return int(v)
        except (TypeError, ValueError):
            pass
    return STATION_DEFAULT


def _dir_root():
    return os.path.join(EH.DATA, IMPORT_DIRNAME)


def _ensure_dir():
    d = _dir_root()
    if not os.path.isdir(d):
        os.makedirs(d)
    return d


def _safe_name(name, fallback='import'):
    """
    把用户给的方案名清洗成**纯 ASCII** 的安全文件名主干。

    【为什么必须限制成 ASCII —— 这是一个实测踩到的真缺陷】
      Windows 上子进程收到的 argv 是按 **ANSI 代码页**（本机 GBK）解码的。
      中间 CSV 的名字会作为 `--timetable-file <path>` 传给引擎；只要这个路径里
      含有中文，引擎拿到的就是 GBK 字节，再被它写进 UTF-8 的 dataset.json，
      于是**整个数据集变成非法 UTF-8**：
          json.load → UnicodeDecodeError: 'utf-8' codec can't decode byte 0xb5 …
      后果不是"文件名乱码"这么轻，而是前端所有视图一起空白。
      所以：磁盘文件名一律 ASCII，用户看到的中文名存在文档的 meta.name 里
      （显示与磁盘解耦，两边都不将就）。

    同时防路径穿越：只保留 ASCII 字母数字、连字符与下划线，长度截到 48。
    """
    s = (name or '').strip()
    s = re.sub(r'[^A-Za-z0-9\-]+', '_', s)
    s = s.strip('_')[:48]
    if not s:
        # 名字全是中文/其它非 ASCII → 退化成时间戳，仍然唯一且为 ASCII
        s = 'plan_' + time.strftime('%Y%m%d_%H%M%S')
    return s


def _stem_busy(stem, display):
    """
    目标 stem 是否已被**另一份方案**占用。

    【为什么需要】磁盘 stem 被限制成 ASCII 之后，不同的中文方案名可能塌缩成同一个 stem
    （"早高峰方案" 与 "晚高峰方案" 都会塌缩成时间戳式名字，若用户手动给了 ASCII 名
    "_HTTP冒烟" 与 "_HTTP试验" 则都会塌缩成 "HTTP"）。直接覆盖会让用户**静默丢掉**前一份。
    判据是文档里的 meta.name：名字相同才算"同一份"（允许覆盖），否则要另起一个 stem。
    """
    p = os.path.join(_dir_root(), stem + '.json')
    if not os.path.isfile(p):
        return False
    try:
        with io.open(p, 'r', encoding='utf-8') as f:
            old = json.load(f)
        return ((old.get('meta') or {}).get('name') or '') != (display or '')
    except Exception:
        return True                      # 读不出来就当被占用，宁可另起也不覆盖


def _unique_stem(stem, display):
    """给 stem 找第一个可用的变体：base / base_2 / base_3 …"""
    if not _stem_busy(stem, display):
        return stem
    for i in range(2, 200):
        cand = '%s_%d' % (stem, i)
        if not _stem_busy(cand, display):
            return cand
    return '%s_%d' % (stem, int(time.time()))


def _looks_like_stem(s):
    """判断一个字符串是否像"磁盘上的 stem"（纯 ASCII 且不含空白）。"""
    s = (s or '').strip()
    return bool(s) and all(32 < ord(c) < 127 for c in s) and ' ' not in s


def _find_stem(name_or_stem):
    """
    把"用户看到的方案名"或"磁盘 stem"解析成磁盘 stem。

    三级探测（顺序有讲究）：
      ① 原样当作 stem（兼容早期版本写下的中文文件名 —— 那时 _safe_name 还允许中文）；
      ② 清洗后再当 stem（标准路径：新文档的磁盘 stem 都是 ASCII）；
      ③ 按文档里的 meta.name 反查（用户在界面上看到的是中文名，请求里带的也是它）。
    @returns stem 或 None
    """
    if not name_or_stem:
        return None
    raw = str(name_or_stem).strip()
    d = _dir_root()
    for cand in (raw, _safe_name(raw)):
        if cand and os.path.isfile(os.path.join(d, cand + '.json')):
            return cand
    # 中文名反查：需要一个原始（不经过 ASCII 清洗）的列表
    for f in _list_files():
        if f.get('name') == raw or f.get('stem') == raw:
            return f['stem']
    return None


# ---------------------------------------------------------------------------
# 文本预处理
# ---------------------------------------------------------------------------
class ParseError(Exception):
    """解析阶段的错误：带行号时一并给出，方便用户定位到具体哪一行。"""

    def __init__(self, msg, line=None):
        self.line = line
        Exception.__init__(self, ('第 %d 行：%s' % (line, msg)) if line else msg)


_HTML_TAG = re.compile(r'<[^>]{0,200}>')


def _preprocess(text):
    """
    把"从网页/IM 里复制出来的文本"还原成可解析的原文。

    三类污染都要处理（顺序有讲究）：
      ① 从 HTML 表格复制 → 每行被 <tr>/<td> 包着；
      ② 富文本/编辑器复制 → 制表符与换行被转义成字面量的 \\t \\n；
      ③ 某些站点复制 → 分隔符被百分号编码（%2C 逗号 / %3B 分号 / %26 & / %7C |）。
    先转义还原、再脱标签、最后做百分号解码：反过来的话，先解码出的 '&' 可能被
    误当成 HTML 实体的一部分，脱标签也会把刚还原的 '>' 一起吃掉。
    """
    if text is None:
        return ''
    s = text.replace('\r\n', '\n').replace('\r', '\n')
    # ① 字面量转义 → 真字符
    s = s.replace('\\r\\n', '\n').replace('\\n', '\n').replace('\\t', '\t')
    # ② 脱 HTML 标签（表格复制粘贴：<td>a</td><td>b</td> → a,b）
    s = re.sub(r'</t[dh]>\s*<t[dh][^>]*>', ',', s)
    s = re.sub(r'</tr>\s*<tr[^>]*>', '\n', s)
    s = _HTML_TAG.sub('', s)
    # ③ 百分号编码
    for enc, dec in (('%2C', ','), ('%2c', ','), ('%3B', ';'), ('%3b', ';'),
                     ('%26', '&'), ('%7C', '|'), ('%7c', '|'), ('%09', '\t')):
        s = s.replace(enc, dec)
    # HTML 实体（顺序：先处理 &amp; 会把 &quot; 之类拆坏，故放在最后）
    s = s.replace('&nbsp;', ' ').replace('&lt;', '<').replace('&gt;', '>')
    s = s.replace('&quot;', '"').replace('&#39;', "'").replace('&apos;', "'")
    s = s.replace('&amp;', '&')
    return s


def detect_format(text):
    """判别文本格式：'json' / 'csv' / 'text'。"""
    s = _preprocess(text).lstrip('\ufeff \t\n')
    return 'json' if s[:1] in '{[' else ('csv' if s.strip() else 'text')


# ---------------------------------------------------------------------------
# 字段同义映射（兼容旧版前端 / 各种手写习惯）
# ---------------------------------------------------------------------------
def _pick(d, *names):
    """从字典里按候选名取值（第一个存在且非空的）。用于同义字段兼容。"""
    for n in names:
        if n in d and d[n] not in (None, ''):
            return d[n]
    return None


def _to_int(v, default=None):
    """宽松取整：接受 100 / '100' / ' 100 ' / '100.0' / '' / None。"""
    if v is None or v == '':
        return default
    try:
        return int(round(float(str(v).strip())))
    except (TypeError, ValueError):
        return default


def _to_float(v, default=None):
    if v is None or v == '':
        return default
    try:
        return float(str(v).strip())
    except (TypeError, ValueError):
        return default


# ---------------------------------------------------------------------------
# 单列车字段归一（兼容旧版前端 / 手写习惯）
# ---------------------------------------------------------------------------
# 旧版前端的班次结构长这样（见 前端功能详细说明.md §5.1 /api/schedule）：
#   {"depart": 0, "dir": 1, "capacity": 1500,
#    "stops": [{"station":1,"arrive":0,"depart":30}, …]}
# 也就是说"方向"叫 dir、"发车时刻"在**列车级**叫 depart 但同时站级也有 depart。
# 这就有一个必须处理的歧义：若把列车级 depart 也当成站级发车，就会把首站的发车时刻
# 覆盖成列车发车时刻 —— 多数情况两者相同，但一旦不同就是静默错数据。
# 规则：列车级 depart 只有在**没有任何站给出时刻**时才下发给首站（明确表达的退化写法）。
_TRAIN_FROM = ('trainID', 'trainId', 'id', 'tid', 'train', 'no', '车次', '列车id')
_TRAIN_DIR = ('direction', 'dir', '方向')
_TRAIN_CAP = ('capacity', 'cap', 'trainCapacity', '定员')
_TRAIN_CARS = ('cars', 'carCount', 'formation', '编组')
_TRAIN_SVC = ('service', 'serviceName', 'code', 'name', '车次号')
_TRAIN_NOTE = ('note', 'remark', 'comment', '备注')
# 站级字段：注意**不含**裸 'from'/'to'（那是区间表 sections 的字段，误当站号会张冠李戴）
_STOP_STATION = ('station', 'stationID', 'stationId', 'st', 'no', 'id', 'stop', '站号', '车站')
_STOP_ARRIVE = ('arrive', 'arrival', 'arr', 'arriveTime', '到站', '到达')
_STOP_DEPART = ('depart', 'departure', 'dep', 'departTime', '发车', '出发')
_STOP_DWELL = ('dwell', 'stopTime', 'stop', '停站')
_STOP_RUNTIME = ('runTime', 'runtime', 'sectionTime', '区间时间')


def _canon_stop(s):
    """
    把一个站级条目归一成 {station, arrive, depart, dwell, runTime}。
    已是规范字段的字典走**快路径**直接返回，避免对 4 万条停站做无谓的候选名扫描。
    """
    if not isinstance(s, dict):
        return {'station': _to_int(s)}
    if 'station' in s and 'arrive' in s and 'depart' in s:
        return s
    return {
        'station': _to_int(_pick(s, *_STOP_STATION)),
        'arrive': _to_int(_pick(s, *_STOP_ARRIVE)),
        'depart': _to_int(_pick(s, *_STOP_DEPART)),
        'dwell': _to_int(_pick(s, *_STOP_DWELL)),
        'runTime': _to_int(_pick(s, *_STOP_RUNTIME)),
    }


def _canon_train(t):
    """
    把一列车归一成 {trainID, service, direction, capacity, cars, note, stops}。
    @returns dict 或 None（不是字典/无停站时由调用方处理）
    """
    if not isinstance(t, dict):
        return None
    raw_stops = _pick(t, 'stops', 'stopList', 'stations', 'stopSeq', '停站')
    if raw_stops is None:
        # 有些写法把停站平铺在列车对象里（{station:…, arrive:…}），也接受
        raw_stops = []
    if isinstance(raw_stops, str):
        try:
            raw_stops = _parse_stop_tokens(raw_stops)
        except ParseError:
            raw_stops = []
    if not isinstance(raw_stops, list):
        raw_stops = []

    stops = [_canon_stop(s) for s in raw_stops]

    # 列车级发车时刻：只在"没有任何站给出时刻"时下发（见上方口径说明）
    t_depart = _to_int(_pick(t, 'depart', 'departure', 'departTime', '发车', '出发'))
    if t_depart is not None and stops and not any(
            s.get('arrive') is not None or s.get('depart') is not None for s in stops):
        stops[0]['depart'] = t_depart

    return {
        'trainID': _to_int(_pick(t, *_TRAIN_FROM)),
        'service': _pick(t, *_TRAIN_SVC),
        'direction': _to_int(_pick(t, *_TRAIN_DIR)),
        'capacity': _to_int(_pick(t, *_TRAIN_CAP)),
        'cars': _to_int(_pick(t, *_TRAIN_CARS)),
        'note': _pick(t, *_TRAIN_NOTE),
        'stops': stops,
    }


# ===========================================================================
#  第一部分：解析
# ===========================================================================
def parse(text, fmt=None):
    """
    解析导入文本 → 原始文档（尚未校验/补全）。

    @param text 文本内容（文件内容或粘贴内容）
    @param fmt  'json' / 'csv' / None（自动判别）
    @returns (doc, notes)：doc 为 {version, meta, line, trains, defaults}，
             notes 为解析过程中的提示（如"按宽表 CSV 解析"），供界面如实回显。
    @throws ParseError 格式不可识别或结构性错误
    """
    fmt = fmt or detect_format(text)
    s = _preprocess(text)
    if not s.strip():
        raise ParseError('内容为空：请选择文件或粘贴线路/班次内容')
    if fmt == 'json':
        doc = _parse_json(s)
        notes = []
    elif fmt == 'csv':
        doc, note = _parse_csv(s)
        notes = [note] if note else []
    else:
        raise ParseError('无法识别的格式：既不是 JSON（应以 { 或 [ 开头），也不是 CSV')
    return doc, notes


def _parse_json(s):
    try:
        obj = json.loads(s)
    except ValueError as e:
        raise ParseError('JSON 解析失败：%s' % e)
    if isinstance(obj, list):
        # 只给了一个班次数组：等价于 {"trains": [...]}
        obj = {'trains': obj}
    if not isinstance(obj, dict):
        raise ParseError('JSON 顶层必须是对象（{…}）或班次数组（[…]）')

    out = {'version': SCHEMA_VERSION, 'meta': {}, 'line': None, 'trains': [],
           'defaults': {}}

    # ---- 元信息 ----
    m = obj.get('meta') or {}
    if isinstance(m, dict):
        out['meta'].update({k: m[k] for k in ('name', 'source', 'note') if k in m})
    for k in ('name', 'title'):
        if obj.get(k) and 'name' not in out['meta']:
            out['meta']['name'] = obj[k]

    # ---- 线路（兼容三种键名）----
    line = obj.get('line') or obj.get('network') or obj.get('lines')
    if isinstance(line, list) and line:
        line = line[0]                      # 旧版 /api/network/export 返回线路**数组**
    out['line'] = line if isinstance(line, dict) else None

    # ---- 默认值 ----
    d = obj.get('defaults') or {}
    if isinstance(d, dict):
        out['defaults'] = {
            'capacity': _to_int(_pick(d, 'capacity', 'trainCapacity')),
            'cars': _to_int(_pick(d, 'cars', 'carCount', 'formation')),
        }
    for k in ('capacity', 'trainCapacity', 'cars', 'carCount'):
        if k in obj and _to_int(obj[k]) is not None:
            tgt = 'cars' if k in ('cars', 'carCount') else 'capacity'
            out['defaults'].setdefault(tgt, _to_int(obj[k]))

    # ---- 班次 ----
    trains = obj.get('trains') or obj.get('services') or obj.get('schedules') or obj.get('trips')
    if isinstance(trains, dict):
        trains = trains.get('list') or trains.get('rows')
    if trains is None:
        raise ParseError('JSON 里没有班次数据：需要 "trains" 数组')
    if not isinstance(trains, list):
        raise ParseError('"trains" 必须是数组')
    for t in trains:
        if isinstance(t, dict):
            out['trains'].append(t)
    if not out['trains']:
        raise ParseError('"trains" 数组为空：至少要有一列车')
    # 统一字段名（兼容 depart/dir/车厢 等同义写法）—— 在这里做一次，
    # 后续校验与规范化就只面对一种字段形态，不会再出现"某个视图路径漏了某个别名"。
    out['trains'] = [c for c in (_canon_train(t) for t in out['trains']) if c]
    if not out['trains']:
        raise ParseError('"trains" 里没有可用的列车对象')
    return out


# ---- CSV：表头识别 ----
# 把"用户可能写的列名"归一到内部字段名。中英文都收，因为导入文件是人写的。
_HEAD_ALIAS = {
    'trainid': 'trainID', 'train': 'trainID', 'id': 'trainID', 'tid': 'trainID',
    '列车id': 'trainID', '列车': 'trainID', '车次': 'trainID', '班次': 'trainID',
    'service': 'service', 'servicename': 'service', '车次号': 'service', '编号': 'service',
    'direction': 'direction', 'dir': 'direction', '方向': 'direction',
    'station': 'station', 'stationid': 'station', 'st': 'station', 'stop': 'station',
    '车站': 'station', '站号': 'station', '车站id': 'station',
    'arrive': 'arrive', 'arrival': 'arrive', 'arrivetime': 'arrive', 'arr': 'arrive',
    '到站': 'arrive', '到达': 'arrive', '到达时间': 'arrive', '到': 'arrive',
    'depart': 'depart', 'departure': 'depart', 'departtime': 'depart', 'dep': 'depart',
    '发车': 'depart', '出发': 'depart', '出发时间': 'depart', '发': 'depart',
    'capacity': 'capacity', 'cap': 'capacity', '定员': 'capacity', '载客量': 'capacity',
    'cars': 'cars', 'carcount': 'cars', 'formation': 'cars',
    '编组': 'cars', '车厢数': 'cars', '车厢': 'cars',
    'times': 'times', 'timetable': 'times', '时刻': 'times', '时刻表': 'times',
    'dwell': 'dwell', '停站': 'dwell', '停站时间': 'dwell',
    'runtime': 'runtime', 'run': 'runtime', '区间时间': 'runtime', '运行时间': 'runtime',
    'stations': 'stops', 'stopseq': 'stops', 'stops': 'stops', 'stopstations': 'stops',
    '站序': 'stops', '停站方案': 'stops', '停站站号': 'stops',
    'note': 'note', '备注': 'note',
}


def _norm_head(h):
    """表头归一：去空白/下划线/BOM，全角括号内单位去掉，再查别名表。"""
    x = (h or '').strip().lstrip('\ufeff').lower()
    x = re.sub(r'[\s_\-]+', '', x)
    x = re.sub(r'[（(].*?[)）]', '', x)
    return _HEAD_ALIAS.get(x, x)


def _split_any(v):
    """把单元格里的多值拆开：支持 , ; | / 制表符 空格 作为分隔符，并丢掉空项。"""
    if v is None:
        return []
    s = str(v).strip()
    if not s:
        return []
    parts = re.split(r'[,;|/\t ]+', s)
    return [p for p in (x.strip() for x in parts) if p]


# ---- CSV：时刻串解析 ----
# 关键难点：Excel 与手写文本都会**把 00:30 自动变成 30 或「0:30」**（当成时间格式化），
# 因此 "0:30" 既可能是「秒 0 / 秒 30」也可能是「0 分 30 秒」。这里统一按
# 「第二段只有 1~2 位 → 视为 mm:ss」的启发式处理，并在提示里明确说明该推断。
_SS_ONLY = re.compile(r'^\d{1,2}$')


def _time_to_sec(tok, note_cb=None):
    """
    把一个时刻记号转成秒。接受：'180' / '180s' / '3:00' / '00:03:00' / '0:30'(=30s) 。
    @returns int 秒；无法识别返回 None
    """
    tok = (tok or '').strip()
    if not tok or tok in ('-', '—', 'NULL', 'null'):
        return None
    tok = re.sub(r'(秒|s|sec|secs)$', '', tok, flags=re.I).strip()
    neg = tok.startswith('-')
    if neg:
        tok = tok[1:]
    if ':' in tok:
        parts = tok.split(':')
        try:
            nums = [int(float(p)) for p in parts]
        except ValueError:
            return None
        if len(nums) == 2:
            a, b = nums
            # 启发式：第二段只有 1~2 位 → mm:ss；否则视为 h:mm（如 1:30 = 90 min）
            if b < 60 and len(parts[1]) <= 2 and a < 60:
                # 不歧义时按"秒:秒"？（不存在这种语义）→ 一律 mm:ss
                v = a * 60 + b
                if note_cb and a == 0:
                    note_cb('时刻 "%s" 按 mm:ss 解析为 %d s（Excel 会把 00:30 改成 0:30）' % (tok, v))
            else:
                v = a * 3600 + b * 60
        elif len(nums) == 3:
            v = nums[0] * 3600 + nums[1] * 60 + nums[2]
        else:
            return None
        return -v if neg else v
    v = _to_int(tok)
    return None if v is None else (-v if neg else v)


def _parse_stop_tokens(raw, note_cb=None):
    """
    解析停站记号串，支持每站的三种写法：
        '5'          → 只给站号（时刻留空，由后续补齐逻辑处理）
        '5:150'      → 站号:到达（发车 = 到达，随后按停站时间补）
        '5:150/180'  → 站号:到达/发车
    分隔符接受 , ; 空白 三种（手写与 Excel 复制都会出现）。
    @returns [{station, arrive, depart, dwell}, …]（arrive/depart 可能为 None）
    @throws ParseError 站号无法识别
    """
    out = []
    for tok in _split_any_list(raw):
        if not tok:
            continue
        seg = tok.split(':', 1)
        station = _to_int(seg[0])
        if station is None:
            raise ParseError('停站记号 "%s" 的站号无法识别' % tok)
        rec = {'station': station, 'arrive': None, 'depart': None, 'dwell': None}
        if len(seg) > 1 and seg[1].strip():
            tv = seg[1]
            if '/' in tv:
                a, d = tv.split('/', 1)
                rec['arrive'] = _time_to_sec(a, note_cb)
                rec['depart'] = _time_to_sec(d, note_cb)
            else:
                rec['arrive'] = _time_to_sec(tv, note_cb)
                rec['depart'] = rec['arrive']
        out.append(rec)
    return out


def _split_any_list(raw):
    """停站记号串的分隔：, ; 与空白都算分隔符（两种写法都很常见）。"""
    if raw is None:
        return []
    s = str(raw).strip()
    if not s:
        return []
    return [p for p in (x.strip() for x in re.split(r'[,;\s]+', s)) if p]


def _parse_csv(s):
    """
    解析 CSV → 原始文档。自动判别长表 / 宽表。
    @returns (doc, note)
    """
    # 用 csv 模块但不依赖分隔符：先嗅探一次
    sample = '\n'.join(s.split('\n')[:5])
    delim = ','
    for cand in (',', ';', '\t', '|'):
        if sample.count(cand) > sample.count(delim):
            delim = cand
    rows = list(csv.reader(io.StringIO(s), delimiter=delim))
    rows = [r for r in rows if any((c or '').strip() for c in r)]
    if not rows:
        raise ParseError('CSV 里没有有效行')

    head = [_norm_head(c) for c in rows[0]]
    body = rows[1:]
    # 无表头兜底：第一行的第一格能转成整数 → 认为是数据（按长表 + 默认列序解析）
    if _to_int(rows[0][0]) is not None:
        head = ['trainID', 'direction', 'station', 'arrive', 'depart', 'capacity', 'cars'][:len(rows[0])]
        body = rows
        note = '未检测到表头，按长表默认列序解析（trainID,direction,station,arrive,depart,…）'
    else:
        note = None

    if not body:
        raise ParseError('CSV 只有表头、没有数据行')

    has_station = 'station' in head
    has_times = 'times' in head
    has_stops = 'stops' in head

    # ---- 宽表：一行一列车（有 times / stops 列，或没有 station 列）----
    if has_times or has_stops or not has_station:
        if not (has_times or has_stops):
            raise ParseError('无法识别的 CSV：缺少 station（站号）列，也没有 times/stops（时刻）列。'
                             '长表需有 trainID,direction,station,arrive,depart；'
                             '宽表需有 trainID,direction,times')
        trains, notes = _csv_wide(head, body)
        note = note or ('按宽表解析：一行一列车（%s）' % ('times' if has_times else 'stops'))
        if notes:
            note += '；' + '；'.join(notes[:3])
        return {'version': SCHEMA_VERSION, 'meta': {}, 'line': None,
                'trains': trains, 'defaults': {}}, note

    # ---- 长表：一行一个停站 ----
    trains, notes = _csv_long(head, body)
    note = note or '按长表解析：一行一个停站（trainID,direction,station,arrive,depart）'
    if notes:
        note += '；' + '；'.join(notes[:3])
    return {'version': SCHEMA_VERSION, 'meta': {}, 'line': None,
            'trains': trains, 'defaults': {}}, note


def _row_get(row, head, name):
    if name not in head:
        return None
    i = head.index(name)
    return row[i] if i < len(row) else None


def _csv_long(head, body):
    """
    长表：一行 = 一列车的**一个停站**。
    同一 trainID 的多行按出现顺序合并成本列车的停站序列。
    行的先后顺序即停站顺序（与"站号递增"并不强绑：下行列车站号是递减的）。
    """
    order = []
    by_train = {}
    notes = []
    seen_notes = set()

    def note_cb(msg):
        if msg not in seen_notes:
            seen_notes.add(msg)
            notes.append(msg)

    for ln, row in enumerate(body, start=2):
        tid = _to_int(_row_get(row, head, 'trainID'))
        if tid is None:
            raise ParseError('缺少列车号（trainID）', ln)
        st = _to_int(_row_get(row, head, 'station'))
        if st is None:
            raise ParseError('缺少站号（station）', ln)
        if tid not in by_train:
            by_train[tid] = {'trainID': tid, 'stops': [],
                             'direction': _to_int(_row_get(row, head, 'direction')),
                             'capacity': _to_int(_row_get(row, head, 'capacity')),
                             'cars': _to_int(_row_get(row, head, 'cars')),
                             'service': _row_get(row, head, 'service'),
                             'note': _row_get(row, head, 'note')}
            order.append(tid)
        t = by_train[tid]
        for k in ('direction', 'capacity', 'cars'):
            if t.get(k) is None and _to_int(_row_get(row, head, k)) is not None:
                t[k] = _to_int(_row_get(row, head, k))
        t['stops'].append({
            'station': st,
            'arrive': _time_to_sec(_row_get(row, head, 'arrive'), note_cb),
            'depart': _time_to_sec(_row_get(row, head, 'depart'), note_cb),
            'dwell': _time_to_sec(_row_get(row, head, 'dwell'), note_cb),
            'runTime': _time_to_sec(_row_get(row, head, 'runtime'), note_cb),
        })
    return [by_train[k] for k in order], notes


def _csv_wide(head, body):
    """
    宽表：一行 = 一列车。支持三种常见写法，按下列优先级判别：
      ① times 里带冒号（"1:0/30,2:150/180"）—— 最明确的写法，时刻与站号配在一起；
      ② stops 与 times **都是**裸数字列表且长度一致 → stops 是站序、times 是对应时刻；
      ③ 只有 stops（或只有 times 裸数字）→ 当作站序，时刻留空待补齐。
    """
    out = []
    notes = []
    seen_notes = set()

    def note_cb(msg):
        if msg not in seen_notes:
            seen_notes.add(msg)
            notes.append(msg)

    for ln, row in enumerate(body, start=2):
        tid = _to_int(_row_get(row, head, 'trainID'))
        if tid is None:
            raise ParseError('缺少列车号（trainID）', ln)
        direction = _to_int(_row_get(row, head, 'direction'), 1)
        stops_raw = _row_get(row, head, 'stops')
        times_raw = _row_get(row, head, 'times')
        dwell = _to_int(_row_get(row, head, 'dwell'))

        stops = []
        if times_raw and ':' in str(times_raw):
            # ① 冒号写法：站号与时刻绑在一起
            stops = _parse_stop_tokens(times_raw, note_cb)
        else:
            seq = [_to_int(x) for x in _split_any(stops_raw)]
            seq = [x for x in seq if x is not None]
            tms = [_to_int(x) for x in _split_any(times_raw)]
            tms = [x for x in tms if x is not None]
            if seq and tms and len(seq) == len(tms):
                # ② 站序 + 时刻两列
                for i, st in enumerate(seq):
                    stops.append({'station': st, 'arrive': None, 'depart': tms[i],
                                  'dwell': dwell})
                note_cb('按「stops=站序 / times=时刻」两列解析（times 视为发车时刻，'
                        '到站时刻由引擎按停站时间回推）')
            elif seq:
                for st in seq:
                    stops.append({'station': st, 'arrive': None, 'depart': None, 'dwell': dwell})
            elif tms:
                # 只有一列裸数字且没有 stops 列：无法判定是站号还是时刻 —— 报错而不是猜
                raise ParseError('只有一列数字（times=%s）但没有 stops 站序列，'
                                 '无法判定它是站号还是时刻。请写成 "2:150/180" 的冒号形式，'
                                 '或另外给出 stops 站序列' % times_raw, ln)
            else:
                raise ParseError('既没有可解析的 times，也没有站序列（stops/stations）', ln)
        out.append({'trainID': tid, 'direction': direction, 'stops': stops,
                    'capacity': _to_int(_row_get(row, head, 'capacity')),
                    'cars': _to_int(_row_get(row, head, 'cars')),
                    'service': _row_get(row, head, 'service'),
                    'note': _row_get(row, head, 'note')})
    return out, notes


# ===========================================================================
#  第二部分：校验 + 规范化
# ===========================================================================
def _default_line(n=None):
    """内置线路表（引擎口径 20 站）。站名与里程是**展示口径**，不影响引擎拓扑。"""
    n = n or station_count()
    sts = []
    for i in range(1, n + 1):
        sts.append({'id': i, 'name': '车站 %d' % i, 'km': round((i - 1) * DEFAULT_INTERVAL_KM, 3),
                    'x': None, 'y': None})
    return {'id': 'L1', 'name': '单线 %d 站' % n, 'color': '#0a246a',
            'stationCount': n, 'totalKm': round((n - 1) * DEFAULT_INTERVAL_KM, 3),
            'stations': sts}


def normalize_line(raw, N):
    """
    规范化线路表。**始终返回 N 个站**（引擎口径）：
      · 导入的站按站号落位，给出站名/里程；
      · 未给出的站用默认站名 + 按站间距补里程；
      · 里程缺失时用上一个已知里程 + 默认站间距递推。
    @returns (line, warnings)
    """
    warnings = []
    base = _default_line(N)
    if not raw:
        warnings.append('未提供线路表，已按引擎内置单线 %d 站口径生成（站名/里程为默认值）' % N)
        return base, warnings

    if not isinstance(raw, dict):
        warnings.append('线路字段不是对象，已忽略并改用内置口径')
        return base, warnings

    raw_sts = raw.get('stations') or raw.get('stationList') or []
    if isinstance(raw_sts, dict):
        # 也接受 {"1": "站名", "2": "站名"} 这种极简写法
        raw_sts = [{'id': _to_int(k), 'name': v} for k, v in raw_sts.items()]
    if not isinstance(raw_sts, list):
        raw_sts = []

    by_id = {}
    for item in raw_sts:
        if isinstance(item, dict):
            sid = _to_int(_pick(item, 'id', 'station', 'stationID', 'index', 'no'))
            nm = _pick(item, 'name', 'label', 'stationName', 'title')
            km = _to_float(_pick(item, 'km', 'mileage', 'distance', 'dist', 'lengthKm'))
            x = _to_float(_pick(item, 'x', 'lon', 'longitude'))
            y = _to_float(_pick(item, 'y', 'lat', 'latitude'))
        else:
            sid, nm, km, x, y = _to_int(item), None, None, None, None
        if sid is None:
            warnings.append('线路表里有一项没有站号，已忽略')
            continue
        if sid < 1 or sid > N:
            warnings.append('线路表站号 %d 超出引擎线路范围 1..%d，已忽略该项' % (sid, N))
            continue
        if sid in by_id:
            warnings.append('线路表站号 %d 重复出现，取后一条' % sid)
        by_id[sid] = {'id': sid, 'name': nm, 'km': km, 'x': x, 'y': y}

    # 也可从 sections（旧版前端的区间表）推里程：length_km 逐段累加
    sections = raw.get('sections') or []
    if isinstance(sections, list) and sections:
        acc = 0.0
        for s in sections:
            if not isinstance(s, dict):
                continue
            a = _to_int(_pick(s, 'from', 'fromStation', 'start', 'fromId'))
            ln = _to_float(_pick(s, 'length_km', 'lengthKm', 'km', 'length'))
            if a is None or ln is None:
                continue
            if a == 1:
                acc = 0.0
                if 1 not in by_id or by_id[1].get('km') is None:
                    by_id.setdefault(1, {'id': 1, 'name': None, 'km': 0.0, 'x': None, 'y': None})
                    by_id[1]['km'] = 0.0
            acc += ln
            b = _to_int(_pick(s, 'to', 'toStation', 'end', 'toId'))
            tgt = b if b is not None else a + 1
            if 1 <= tgt <= N:
                cur = by_id.setdefault(tgt, {'id': tgt, 'name': None, 'km': None, 'x': None, 'y': None})
                if cur.get('km') is None:
                    cur['km'] = round(acc, 3)
        warnings.append('已从 sections（区间长度）推算车站里程')

    sts = []
    prev_km = 0.0
    for i in range(1, N + 1):
        item = by_id.get(i) or {}
        km = item.get('km')
        if km is None:
            km = round(prev_km + (0.0 if i == 1 else DEFAULT_INTERVAL_KM), 3)
        prev_km = km
        sts.append({'id': i,
                    'name': item.get('name') or '车站 %d' % i,
                    'km': round(km, 3),
                    'x': item.get('x'), 'y': item.get('y')})

    missing = [s['id'] for s in sts if s['id'] not in by_id]
    if missing:
        warnings.append('线路表缺少 %d 个站（%s…），已按默认站名/里程补齐 —— '
                        '站数由「线路拓扑」决定（当前 %d 站），本表只提供站名/里程，不改拓扑'
                        % (len(missing), ','.join(str(x) for x in missing[:8]), N))

    total_km = max(s['km'] for s in sts) if sts else 0.0
    line = {
        'id': str(_pick(raw, 'id', 'lineId', 'code') or 'L1'),
        'name': str(_pick(raw, 'name', 'lineName', 'title') or ('单线 %d 站' % N)),
        'color': str(_pick(raw, 'color', 'colour') or '#0a246a'),
        'stationCount': N,
        'totalKm': round(total_km, 3),
        'stations': sts,
    }
    return line, warnings


def normalize_trains(raw_trains, N, defaults=None):
    """
    校验并规范化班次表。

    校验项（每条都会变成界面上的 errors / warnings）：
      硬错误（拒绝应用）：站号缺失/越界、同车重复停站、到发倒挂（arr>dep）、
                          时刻无法识别、班次为空、方向非法。
      警告（可应用）：站序不单调（可能是有意的跳站/折返，但值得一提）、
                      到站时间早于上一站发车（时刻表本身矛盾）、
                      停站时间异常、定员/编组越界被夹取、
                      时刻超出仿真窗口（引擎仍会铺事件，但窗口内看不到）。
    @returns (trains, errors, warnings, stats)
    """
    errors, warnings = [], []
    d_cap = _to_int((defaults or {}).get('capacity'))
    d_cars = _to_int((defaults or {}).get('cars'))

    if not raw_trains:
        return [], ['没有任何班次'], warnings, {}

    trains = []
    used_ids = set()
    for idx, raw in enumerate(raw_trains):
        tag = '第 %d 个班次' % (idx + 1)
        if not isinstance(raw, dict):
            errors.append('%s 不是对象，已跳过' % tag)
            continue
        # 字段名已由 _canon_train 统一（JSON 与手工编辑两条路径都走过），这里只读规范名。
        tid = _to_int(raw.get('trainID'))
        if tid is None:
            errors.append('%s 缺少列车号 trainID' % tag)
            continue
        if tid in used_ids:
            errors.append('%s 的列车号 %d 与前面的班次重复' % (tag, tid))
            continue
        used_ids.add(tid)

        direction = _to_int(raw.get('direction'), None)
        raw_stops = raw.get('stops') or []
        if isinstance(raw_stops, str):
            raw_stops = _parse_stop_tokens(raw_stops)
        if not raw_stops:
            errors.append('%s（列车 %d）没有任何停站' % (tag, tid))
            continue

        stops = []
        seen = set()
        for j, s in enumerate(raw_stops):
            if not isinstance(s, dict):
                s = {'station': _to_int(s)}
            sid = _to_int(_pick(s, 'station', 'stationID', 'id', 'st', 'no'))
            if sid is None:
                errors.append('%s 第 %d 个停站缺少站号' % (tag, j + 1))
                continue
            if sid < 1 or sid > N:
                errors.append('%s 的停站站号 %d 越界（引擎线路为 1..%d）' % (tag, sid, N))
                continue
            if sid in seen:
                errors.append('%s 在同一站 %d 停了两次' % (tag, sid))
                continue
            seen.add(sid)
            arr = _to_int(_pick(s, 'arrive', 'arrival', 'arr', 'arriveTime'))
            dep = _to_int(_pick(s, 'depart', 'departure', 'dep', 'departTime'))
            dwell = _to_int(_pick(s, 'dwell', 'stopTime', 'stop'))
            run_time = _to_int(_pick(s, 'runTime', 'runtime', 'sectionTime'))
            if arr is not None and arr < 0:
                errors.append('%s 站 %d 的到达时刻为负（%d）' % (tag, sid, arr))
            if dep is not None and dep < 0:
                errors.append('%s 站 %d 的发车时刻为负（%d）' % (tag, sid, dep))
            if arr is not None and dep is not None and dep < arr:
                errors.append('%s 站 %d 到发倒挂：到达 %d > 发车 %d' % (tag, sid, arr, dep))
            stops.append({'station': sid, 'arrive': arr, 'depart': dep,
                          'dwell': dwell, 'runTime': run_time})

        if not stops:
            errors.append('%s（列车 %d）的停站全部无效' % (tag, tid))
            continue

        # 方向：缺省按首末站推
        if direction not in DIRS:
            direction = 1 if (stops[-1]['station'] >= stops[0]['station']) else -1
            warnings.append('%s（列车 %d）未给方向，按首末站推断为%s'
                            % (tag, tid, '上行' if direction > 0 else '下行'))

        # 停站顺序：上行应递增、下行应递减。不单调不算错误（跳站/折返都可能不单调），
        # 但改方向会让整列车跑反，故给警告。
        seq = [s['station'] for s in stops]
        inc = all(seq[i] < seq[i + 1] for i in range(len(seq) - 1))
        dec = all(seq[i] > seq[i + 1] for i in range(len(seq) - 1))
        if direction > 0 and not inc and not (len(seq) == 1):
            warnings.append('%s（列车 %d）方向=上行但站号不是递增：%s'
                            % (tag, tid, ','.join(str(x) for x in seq[:10])))
        if direction < 0 and not dec and not (len(seq) == 1):
            warnings.append('%s（列车 %d）方向=下行但站号不是递减：%s'
                            % (tag, tid, ','.join(str(x) for x in seq[:10])))

        # 时刻：逐站检查推进关系，并补齐缺失的到发
        prev_dep = None
        for s in stops:
            if s['arrive'] is None and s['depart'] is None:
                continue
            if s['arrive'] is None:
                # 只给了发车：用停站时间（默认 30 s）回推到达
                s['arrive'] = max(0, s['depart'] - (s['dwell'] if s['dwell'] is not None else 30))
            if s['depart'] is None:
                # 只给了到达：到站 + 停站时间 = 发车（与引擎 TRAIN_STOP_TIME 口径一致）
                s['depart'] = s['arrive'] + (s['dwell'] if s['dwell'] is not None else 30)
            if prev_dep is not None and s['arrive'] < prev_dep:
                warnings.append('%s（列车 %d）在站 %d 的到达（%d）早于上一站发车（%d）—— '
                                '时刻表自身矛盾，引擎仍按此铺事件'
                                % (tag, tid, s['station'], s['arrive'], prev_dep))
            prev_dep = s['depart']

        timed = [s for s in stops if s['arrive'] is not None]
        if len(timed) != len(stops):
            missing_n = len(stops) - len(timed)
            warnings.append('%s（列车 %d）有 %d 个停站没有时刻，已按停站时间（默认 30 s）在相邻'
                            '已知时刻之间等分补齐' % (tag, tid, missing_n))
            _fill_missing_times(stops, direction)

        cap = _to_int(raw.get('capacity'), d_cap)
        cars = _to_int(raw.get('cars'), d_cars)
        if cars is not None:
            if cars < CARS_MIN or cars > CARS_MAX:
                warnings.append('%s（列车 %d）编组 %d 车厢超出 %d..%d，已夹取'
                                % (tag, tid, cars, CARS_MIN, CARS_MAX))
                cars = min(CARS_MAX, max(CARS_MIN, cars))
        if cap is not None and cap <= 0:
            warnings.append('%s（列车 %d）定员 %d 非正数，已忽略' % (tag, tid, cap))
            cap = None
        if cars is not None and cap is None:
            cap = cars * CAPACITY_PER_CAR_DEFAULT

        trains.append({
            'trainID': tid,
            'service': str(raw.get('service') or tid),
            'direction': direction,
            'capacity': cap,
            'cars': cars,
            'note': str(raw.get('note') or ''),
            'stops': stops,
        })

    if not trains:
        errors.append('没有任何可用班次（全部因错误被跳过）')

    # 时刻窗口与统计
    stats = {}
    if trains:
        t0 = min((s['arrive'] for t in trains for s in t['stops'] if s['arrive'] is not None),
                 default=None)
        t1 = max((s['depart'] for t in trains for s in t['stops'] if s['depart'] is not None),
                 default=None)
        stats = {
            'trainCount': len(trains),
            'stopCount': sum(len(t['stops']) for t in trains),
            'upTrains': sum(1 for t in trains if t['direction'] > 0),
            'downTrains': sum(1 for t in trains if t['direction'] < 0),
            'firstTime': t0, 'lastTime': t1,
            'spanSec': (t1 - t0) if (t0 is not None and t1 is not None) else None,
            'avgStops': round(sum(len(t['stops']) for t in trains) / float(len(trains)), 2),
            'totalCapacity': sum((t['capacity'] or 0) for t in trains),
        }
    return trains, errors, warnings, stats


def _fill_missing_times(stops, direction):
    """
    给"没有时刻"的停站补时刻：在相邻的已知时刻之间按站数等分。
    这是**明确的近似**，调用处会给出警告，不会静默发生。
    """
    known = [i for i, s in enumerate(stops) if s['arrive'] is not None]
    if not known:
        # 全无时刻：按 区间 120 s + 停站 30 s 的通用口径推一条出来，
        # 但这是"造数据"，因此把整列标成 estimated 供界面区分（不静默）。
        t = 0
        for i, s in enumerate(stops):
            s['arrive'] = t
            s['depart'] = t + 30
            t = s['depart'] + 120
            s['estimated'] = True
        return
    for i, s in enumerate(stops):
        if s['arrive'] is not None:
            continue
        lo = max([k for k in known if k < i], default=None)
        hi = min([k for k in known if k > i], default=None)
        if lo is None and hi is not None:
            base, t = stops[hi], stops[hi]['arrive']
            # 往前推
            n = hi - i
            s['arrive'] = max(0, t - n * 150)
            s['depart'] = s['arrive'] + 30
        elif hi is None and lo is not None:
            t = stops[lo]['depart']
            n = i - lo
            s['arrive'] = t + (n - 1) * 150 + 120
            s['depart'] = s['arrive'] + 30
        elif lo is not None and hi is not None:
            a, b = stops[lo]['depart'], stops[hi]['arrive']
            n = hi - lo
            step = (b - a) / float(n)
            s['arrive'] = int(round(a + step * (i - lo)))
            s['depart'] = s['arrive'] + 30
        s['estimated'] = True


# ===========================================================================
#  第三部分：对外 API（解析 → 校验 → 应用 → 落盘 → 运行）
# ===========================================================================
def _yyf_timetable_csv(doc):
    """
    生成 **yyf 的 TrainTimetable** 要读的中间 CSV（只在"运行"时用）。

    列：service_id,train_no,direction,stop_index,station_id,
        arrival_time,departure_time,min_dwell,stop_flag

    为什么不是旧版的 trainID/arrive/depart：
      yyf 的 `TrainTimetable::LoadFromFile` 按固定表头解析，且要求
        ① direction 只能是 up/down；
        ② 每个乘务的站次数 = 线路站数（stop_index 从 0 连续）；
        ③ 越站（stop_flag=0）的到发时刻必须相同。
      旧主机（tf_export）接受"只列部分站"的 7 列表，yyf 不接受 —— 这是换主机时
      漏改的一处前端契约。这里在前端做展开：用户只给部分站时，其余站按
      相邻已知站线性插值补成"越站"，保证 yyf 能直接读。

    行序：按行车方向（上行 1→N，下行 N→1），stop_index 从 0 递增。
    """
    line = doc.get('line') or {}
    stations = line.get('stations') or []
    n = len(stations) or 20
    SECTION = 105          # 站间最小运行时分（秒，yyf 当前线路口径）：用于补齐用户没给时刻的越站
    MIN_DWELL = 20         # 车站最小停站时分（秒）：yyf 的 station_min，短于它会被校验拒绝
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(['service_id', 'train_no', 'direction', 'stop_index', 'station_id',
                'arrival_time', 'departure_time', 'min_dwell', 'stop_flag'])

    for ti, t in enumerate(doc.get('trains') or []):
        tid = t.get('trainID')
        try:
            service_id = int(tid)
        except (TypeError, ValueError):
            service_id = ti + 1
        if service_id <= 0:
            service_id = ti + 1
        direction = 1 if int(t.get('direction') or 1) > 0 else -1
        seq = list(range(1, n + 1)) if direction > 0 else list(range(n, 0, -1))

        known = {}
        for s in (t.get('stops') or []):
            try:
                st = int(s.get('station'))
            except (TypeError, ValueError):
                continue
            if st < 1 or st > n:
                continue
            a = s.get('arrive')
            d = s.get('depart')
            if a is None and d is None:
                continue
            if a is None:
                a = d
            if d is None:
                d = a
            try:
                a, d = int(a), int(d)
            except (TypeError, ValueError):
                continue
            known[st] = (a, max(a, d))

        if not known:
            continue

        # 逐站补齐：已知站保留，缺失站按前后已知站插值成"越站"
        rows = {}
        known_idx = [k for k, st in enumerate(seq) if st in known]
        for k, st in enumerate(seq):
            if st in known:
                a, d = known[st]
                rows[k] = (st, a, d, 1)
                continue
            prev = None
            nxt = None
            for ki in known_idx:
                if ki < k:
                    prev = ki
                elif ki > k:
                    nxt = ki
                    break
            if prev is not None and nxt is not None:
                pa = known[seq[prev]][0]
                na = known[seq[nxt]][0]
                a = int(round(pa + (na - pa) * (k - prev) / float(nxt - prev)))
            elif prev is not None:
                a = known[seq[prev]][1] + SECTION * (k - prev)
            else:
                a = max(0, known[seq[nxt]][0] - SECTION * (nxt - k))
            rows[k] = (st, a, a, 0)

        prev_dep = None
        for k in range(n):
            st, a, d, flag = rows[k]
            dwell = max(0, d - a)
            if prev_dep is None:
                a = max(0, a)
            elif a < prev_dep + SECTION:
                # 相邻站最小运行时分：不满足就把本行（及其后所有行）整体后推。
                # 这是"用户给的是 4 站小交路、而 yyf 只能跑满 20 站"时唯一可行的
                # 前端补齐方式；绝不静默丢掉车站或把时间倒挂。
                a = prev_dep + SECTION
            if flag:
                d = a + max(dwell, MIN_DWELL)
            else:
                d = a
            w.writerow([service_id, str(t.get('service') or ('T%d' % service_id)),
                        'up' if direction > 0 else 'down', k, st,
                        a, d, max(0, d - a), flag])
            prev_dep = d
    return buf.getvalue()


def _engine_csv_text(doc):
    """
    生成「引擎中间 CSV」的**下载/回环**格式（保持旧前端契约：trainID/arrive/depart…）。

    为什么不直接改成 yyf 的 9 列表：
      ① 这个文件同时是界面上的「引擎 CSV」下载物与回环再导入的输入；
      ② 旧的 7 列表是 trainline 自己的长表格式，解析器、回环、自检都依赖它。
    yyf 真正运行时要读的 9 列表由 `_yyf_timetable_csv` 单独生成（运行时临时文件），
    两者职责分开，避免"为了适配 yyf 把用户下载格式换掉"。
    """
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(['trainID', 'direction', 'station', 'arrive', 'depart',
                'capacity', 'cars', 'service'])
    for t in doc['trains']:
        for s in t['stops']:
            w.writerow([t['trainID'], t['direction'], s['station'],
                        s['arrive'] if s['arrive'] is not None else '',
                        s['depart'] if s['depart'] is not None else '',
                        t['capacity'] if t['capacity'] is not None else '',
                        t['cars'] if t['cars'] is not None else '',
                        t['service']])
    return buf.getvalue()


def _yyf_run_csv(csv_path, doc):
    """把旧格式的 `.engine.csv` 同目录生成一份 yyf 可读的 `.yyf.csv`，返回其路径。"""
    base = csv_path[:-len('.engine.csv')] if csv_path.endswith('.engine.csv') else csv_path
    out = base + '.yyf.csv'
    try:
        with io.open(out, 'w', encoding='utf-8', newline='') as f:
            f.write(_yyf_timetable_csv(doc))
    except (IOError, OSError):
        return csv_path
    return out


def stamp_dataset(csv_path=None, doc=None):
    """
    在引擎跑完后，用 **UTF-8 安全的方式**把"本次用的是哪份导入"写进 dataset.json。

    【为什么必须有这一步 —— 这是一个实测踩到的真缺陷】
      Windows 上子进程的 argv 是按 **ANSI 代码页**（本机 GBK）解码的。因此
      "把中文线路名经命令行传给 C++ 引擎、再由它写进 UTF-8 的 dataset.json"
      会让整个 JSON 变成非法 UTF-8：
          json.load 抛 UnicodeDecodeError: 'utf-8' codec can't decode byte 0xb5 …
      后果不是"名字乱码"这么轻 —— 而是**整个数据集读不出来**，前端所有视图一起空白。
      所以：命令行只传 ASCII 安全的数字，任何文本溯源都由 Python 在引擎写盘之后回写。

    @param csv_path 引擎实际使用的中间 CSV 路径（None 或 '' = 本次没有用导入表，要清空溯源）
    @param doc      对应的规范化文档（提供线路名、按车定员等展示口径）
    @returns {ok, patched, members?, error?} —— **永不抛异常**：溯源写不进去不该让一次
             已经成功的仿真变成失败；调用方只需把它记进日志。
    """
    p = os.path.join(EH.DATA, 'dataset.json')
    if not os.path.isfile(p):
        return {'ok': False, 'error': 'dataset.json 不存在，无法写入溯源'}
    try:
        with io.open(p, 'r', encoding='utf-8') as f:
            ds = json.load(f)
    except Exception as e:                                   # noqa: BLE001
        return {'ok': False, 'error': '读取 dataset.json 失败：%s' % e}
    if not isinstance(ds, dict):
        return {'ok': False, 'error': 'dataset.json 顶层不是对象'}

    scen = ds.get('scenario')
    if not isinstance(scen, dict):
        scen = {}
        ds['scenario'] = scen

    # 始终显式写入（空值也写），这样"这次是不是用导入表跑的"在数据里是**确定**的，
    # 而不是靠"字段不存在"来推断 —— 后者在一次导入之后又跑了自动时刻表时会误判。
    scen['timetableFile'] = os.path.basename(csv_path) if csv_path else ''
    scen['timetableMode'] = 'imported' if csv_path else 'generated'
    if doc:
        line = doc.get('line') or {}
        scen['importedLineName'] = line.get('name') or ''
        scen['importedLineStationCount'] = len(line.get('stations') or [])
        scen['importedTrainCount'] = len(doc.get('trains') or [])
        scen['importedStopCount'] = sum(len(t.get('stops') or []) for t in doc['trains'])
        scen['importedPlanName'] = (doc.get('meta') or {}).get('name') or ''
        caps = [t.get('capacity') for t in doc.get('trains') or [] if t.get('capacity')]
        if caps:
            scen['importedCapacityMin'] = min(caps)
            scen['importedCapacityMax'] = max(caps)
    else:
        for k in ('importedLineName', 'importedLineStationCount', 'importedTrainCount',
                  'importedStopCount', 'importedPlanName',
                  'importedCapacityMin', 'importedCapacityMax'):
            scen[k] = None

    try:
        with io.open(p, 'w', encoding='utf-8') as f:
            json.dump(ds, f, ensure_ascii=False)
    except Exception as e:                                   # noqa: BLE001
        return {'ok': False, 'error': '写回 dataset.json 失败：%s' % e}
    EH.invalidate()
    return {'ok': True, 'patched': True, 'timetableMode': scen['timetableMode']}



def _doc_signature(doc):
    """文档指纹：文件名 + 数据规模。用于界面判断"当前跑的是不是这份导入"。"""
    return {
        'trains': len(doc.get('trains') or []),
        'stops': sum(len(t.get('stops') or []) for t in (doc.get('trains') or [])),
        'stations': len(((doc.get('line') or {}).get('stations')) or []),
    }


def _summary(doc):
    """文档摘要（不含逐站明细）：列表页用，避免把大文档整个发给浏览器。"""
    trains = doc.get('trains') or []
    arrives, departs, caps = [], [], []
    for t in trains:
        if t.get('capacity'):
            caps.append(t['capacity'])
        for s in t.get('stops') or []:
            if s.get('arrive') is not None:
                arrives.append(s['arrive'])
            d = s.get('depart')
            if d is None:
                d = s.get('arrive')
            if d is not None:
                departs.append(d)
    line = doc.get('line') or {}
    return {
        'name': (doc.get('meta') or {}).get('name') or doc.get('name') or '未命名方案',
        'line': {
            'id': line.get('id'),
            'name': line.get('name'),
            'stationCount': len(line.get('stations') or []),
            'totalKm': line.get('totalKm'),
        },
        'trainCount': len(trains),
        'stopCount': sum(len(t.get('stops') or []) for t in trains),
        'upTrains': sum(1 for t in trains if t.get('direction', 0) > 0),
        'downTrains': sum(1 for t in trains if t.get('direction', 0) < 0),
        'firstTime': min(arrives) if arrives else None,
        'lastTime': max(departs) if departs else None,
        'capacityMin': min(caps) if caps else None,
        'capacityMax': max(caps) if caps else None,
        'totalCapacity': sum(caps),
    }


def _apply(raw_doc, name=None, source=None):
    """
    校验并规范化一份原始文档 → 规范化文档（不落盘）。
    @returns dict：{ok, doc?, errors, warnings, summary, stats} —— **永远返回结构**，
             不抛异常，便于调用方（HTTP 层）统一成 {ok:false,error} 或带 warnings 的成功。
    """
    N = station_count()
    raw_doc = raw_doc or {}
    # 手工编辑路径（do_save 的 doc 入口）不会经过 _parse_json，因此在这里再归一次字段名。
    # 对已经规范化的输入它是幂等的（_canon_stop 有快路径），代价可忽略。
    raw_trains = [c for c in (_canon_train(t) for t in (raw_doc.get('trains') or [])) if c]

    line, w_line = normalize_line(raw_doc.get('line'), N)
    trains, errors, warnings, stats = normalize_trains(
        raw_trains, N, raw_doc.get('defaults'))

    warnings = w_line + warnings

    # 关键红线：站号体系必须与引擎一致
    if len(line['stations']) != N:
        errors.append('线路站数 %d 与引擎口径 %d 不一致' % (len(line['stations']), N))

    # 车次号冲突检查（引擎按 trainID 索引列车与条件，重复会导致互相覆盖）
    ids = [t['trainID'] for t in trains]
    dup = sorted({i for i in ids if ids.count(i) > 1})
    if dup:
        errors.append('列车号重复：%s' % ','.join(str(x) for x in dup[:10]))

    doc = {
        'version': SCHEMA_VERSION,
        'meta': {
            'name': (name or (raw_doc.get('meta') or {}).get('name')
                     or '导入方案'),
            'source': source or (raw_doc.get('meta') or {}).get('source') or 'manual',
            'savedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
            'engineStationCount': N,
            'schema': SCHEMA_VERSION,
        },
        'defaults': raw_doc.get('defaults') or {},
        'line': line,
        'trains': trains,
        'notes': warnings[:200],
    }
    return {
        'ok': not errors,
        'errors': errors,
        'warnings': warnings,
        'summary': _summary(doc),
        'stats': stats,
        'sig': _doc_signature(doc),
        'doc': doc if not errors else None,
    }


def _public_doc(doc, with_stops=True):
    """
    给前端的文档副本：默认**剔除**逐站明细（一份 40000 停站的表不必发给浏览器）。
    with_stops=True 时保留（供"应用到编辑表"回填）。
    """
    if doc is None:
        return None
    out = {
        'version': doc.get('version'),
        'meta': doc.get('meta'),
        'defaults': doc.get('defaults'),
        'line': doc.get('line'),
        'notes': doc.get('notes'),
        'summary': _summary(doc),
    }
    if with_stops:
        # 完整逐站明细：供界面"手工编辑表格"回填与运行图预览
        out['trains'] = doc.get('trains') or []
    # 逐车简表始终给出（不含逐站时刻），列表/概览用；
    # 必须带 capacity / cars，否则"逐车定员/编组"在界面上无从显示。
    out['trainsPreview'] = [{
        'trainID': t.get('trainID'), 'service': t.get('service'),
        'direction': t.get('direction'), 'capacity': t.get('capacity'),
        'cars': t.get('cars'), 'note': t.get('note'),
        'stopCount': len(t.get('stops') or []),
        'stations': [s.get('station') for s in (t.get('stops') or [])],
    } for t in (doc.get('trains') or [])[:20]]
    return out


# ---- 落盘 ----
def _paths(stem):
    """
    返回某方案的 (JSON, 引擎 CSV) 两个路径。

    ★ 这里做**写入前的路径合法性校验**，非法时抛 ValueError。
      它是"写盘"的唯一入口，所以把校验放在这里可以保证
      "任何被写出去的文件都一定落在导入目录内"，不必依赖每个调用方自觉。
      （读路径走 _safe_stem_path，写路径走这里 —— 两者共用同一套拒收规则。）
    """
    s = str(stem or '')
    if (not s or '..' in s or '/' in s or '\\' in s
            or os.path.isabs(s) or os.path.dirname(s)):
        raise ValueError('非法的方案名：%r' % stem)
    d = _ensure_dir()
    base = os.path.normpath(os.path.join(d, s))
    if os.path.dirname(base) != os.path.normpath(d):
        raise ValueError('非法的方案名（越出导入目录）：%r' % stem)
    return base + '.json', base + '.engine.csv'


def _remove_files(stem):
    """删掉一份方案的 JSON 与中间 CSV（不存在则忽略；名字非法则什么都不做）。"""
    try:
        ps = _paths(stem)
    except ValueError:
        return
    for p in ps:
        try:
            if os.path.isfile(p):
                os.remove(p)
        except OSError:
            pass


def _list_files():
    d = _dir_root()
    out = []
    if not os.path.isdir(d):
        return out
    for name in sorted(os.listdir(d)):
        if not name.endswith('.json'):
            continue
        p = os.path.join(d, name)
        st = EH._stat(p)
        if not st:
            continue
        try:
            with io.open(p, 'r', encoding='utf-8') as f:
                doc = json.load(f)
        except Exception:
            continue
        stem = name[:-5]
        csvp = os.path.join(d, stem + '.engine.csv')
        rec = _summary(doc)
        rec.update({
            'stem': stem,
            # name 就是 _summary 里的 meta.name（界面显示与删除请求都用它）
            'name': rec.get('name') or stem,
            'file': name,
            'path': p,
            'sizeBytes': st['size'],
            'mtime': st['mtime'],
            'savedAt': (doc.get('meta') or {}).get('savedAt'),
            'source': (doc.get('meta') or {}).get('source'),
            'engineCsv': os.path.basename(csvp) if os.path.isfile(csvp) else None,
            'engineCsvSize': (EH._stat(csvp) or {}).get('size'),
        })
        out.append(rec)
    out.sort(key=lambda x: -x.get('mtime', 0))
    return out


def _load_stem(stem):
    """
    按文件名主干读取已保存的导入文档。

    安全口径：**不**对 stem 做"清洗后拼接"（那会产生一个谁也不认识的新名字，
    例如把中文 stem 变成时间戳，于是"文件明明在、却读不到"）。
    而是先按原样试一次（同样走 _safe_stem_path 做穿越防护），
    失败再交给 _find_stem 做"显示名 / 清洗名"的探测。
    """
    if not stem:
        return None
    p = _safe_stem_path(stem)
    if p is None:
        stem2 = _find_stem(stem)
        if not stem2:
            return None
        p = _safe_stem_path(stem2)
        if p is None:
            return None
    try:
        with io.open(p, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None


def _safe_stem_path(stem):
    """
    把 stem 变成一个**确认位于导入目录内**的 JSON 路径；不合法或不存在时返回 None。
    这是唯一的"拼接磁盘路径"的地方：所有调用方都必须过它，避免路径穿越散落各处。

    拒收规则（任一条命中即拒）：空、带路径分隔符、带 '..'、绝对路径。
    """
    s = str(stem or '')
    if (not s or '..' in s or '/' in s or '\\' in s
            or os.path.isabs(s) or os.path.dirname(s)):
        return None
    d = os.path.normpath(_dir_root())
    p = os.path.normpath(os.path.join(d, s + '.json'))
    if os.path.dirname(p) != d:
        return None
    return p if os.path.isfile(p) else None


def _resolve(name_or_stem):
    """
    对外入口的统一解析：用户的方案名（中文）或磁盘 stem → (stem, doc)。
    找不到返回 (None, None)。**只按实际存在的文件判据解析** ——
    绝不去"猜一个清洗后的名字"然后就当它存在（那会让"找不到"变成"删掉别的方案"）。
    """
    stem = _find_stem(name_or_stem)
    if not stem:
        return None, None
    doc = _load_stem(stem)
    if not doc:
        return None, None
    return stem, doc


def save(doc, name=None):
    """
    把规范化文档落盘（同时生成引擎要读的中间 CSV）。
    @param doc _apply() 返回的规范化 doc（**必须先校验通过**）
    @param name 覆盖磁盘 stem（调用方已清洗；不传则按方案名自动生成 ASCII stem）
    @returns {ok, stem, json, csv, summary, error?}
    """
    if not doc or not doc.get('trains'):
        return {'ok': False, 'error': '没有可保存的班次'}
    if name:
        doc.setdefault('meta', {})['name'] = name
    display = (doc.get('meta') or {}).get('name') or 'import'
    # 磁盘 stem 纯 ASCII（中文名存在 meta.name 里）—— 原因见 _safe_name 的说明；
    # 再消解一次同名塌缩，避免"两份不同方案抢同一个磁盘名"导致静默覆盖。
    stem = _unique_stem(_safe_name(display, 'import'), display)
    jp, cp = _paths(stem)
    try:
        with io.open(jp, 'w', encoding='utf-8') as f:
            json.dump(doc, f, ensure_ascii=False, indent=1)
        with io.open(cp, 'w', encoding='utf-8', newline='') as f:
            f.write(_engine_csv_text(doc))
    except Exception as e:
        return {'ok': False, 'error': '写入失败：%s' % e}
    EH.invalidate()
    return {'ok': True, 'stem': stem,
            'name': doc['meta'].get('name'),
            'json': os.path.relpath(jp, EH.ROOT).replace('\\', '/'),
            'csv': os.path.relpath(cp, EH.ROOT).replace('\\', '/'),
            'summary': _summary(doc),
            'engineCsvSize': (EH._stat(cp) or {}).get('size')}


# ---- 模板与示例 ----
def templates():
    """
    给界面"填入示例"按钮用的模板。

    刻意给出**三种不同粒度**的样例（长表 CSV / 宽表 CSV / JSON），
    这样"我该写哪种"这个问题在界面上就能直接看出来，而不必去翻文档。
    """
    n = min(station_count(), 6)

    # 长表：3 列车（2 上行 + 1 下行），逐站一行。
    # 特意做出两处"能一眼看出生效"的差异：
    #   · 列车 2 跳过 3 站且只用 **2 车厢**（定员 1000）—— 停站方案与多编组同时可验；
    #   · 列车 3 是下行（站号递减）。
    long_rows = ['trainID,direction,station,arrive,depart,capacity,cars']
    plan = [
        (1, 1, 2000, 4, [(1, 0, 30), (2, 150, 180), (3, 300, 330), (4, 450, 480)]),
        (2, 1, 1000, 2, [(1, 200, 230), (2, 350, 380), (4, 650, 680)]),
        (3, -1, 2000, 4, [(4, 400, 430), (3, 550, 580), (2, 700, 730), (1, 850, 880)]),
    ]
    for tid, d, cap, cars, stops in plan:
        for (st, a, dp) in stops:
            long_rows.append('%d,%d,%d,%d,%d,%d,%d' % (tid, d, st, a, dp, cap, cars))

    wide_rows = ['trainID,direction,capacity,cars,times',
                 '101,1,2000,4,1:0/30 2:150/180 3:300/330 4:450/480',
                 '102,1,1000,2,1:200/230 2:350/380 4:650/680',
                 '103,-1,2000,4,4:400/430 3:550/580 2:700/730 1:850/880']

    sts = [{'id': i, 'name': '车站 %d' % i, 'km': round((i - 1) * DEFAULT_INTERVAL_KM, 3)}
           for i in range(1, n + 1)]
    json_sample = {
        'version': SCHEMA_VERSION,
        'meta': {'name': '示例方案', 'source': 'template'},
        'line': {'id': 'L1', 'name': '单线 %d 站' % station_count(), 'color': '#0a246a',
                 'stations': sts},
        'defaults': {'capacity': 2000, 'cars': 4},
        'trains': [
            {'trainID': 1, 'service': '1001', 'direction': 1, 'capacity': 2000, 'cars': 4,
             'stops': [{'station': 1, 'arrive': 0, 'depart': 30},
                       {'station': 2, 'arrive': 150, 'depart': 180},
                       {'station': 3, 'arrive': 300, 'depart': 330},
                       {'station': 4, 'arrive': 450, 'depart': 480}]},
            {'trainID': 2, 'service': '1002', 'direction': 1, 'capacity': 1000, 'cars': 2,
             'note': '跳站车：不停 3 站',
             'stops': [{'station': 1, 'arrive': 200, 'depart': 230},
                       {'station': 2, 'arrive': 350, 'depart': 380},
                       {'station': 4, 'arrive': 650, 'depart': 680}]},
            {'trainID': 3, 'service': '2001', 'direction': -1, 'capacity': 2000, 'cars': 4,
             'note': '下行',
             'stops': [{'station': 4, 'arrive': 400, 'depart': 430},
                       {'station': 3, 'arrive': 550, 'depart': 580},
                       {'station': 2, 'arrive': 700, 'depart': 730},
                       {'station': 1, 'arrive': 850, 'depart': 880}]},
        ],
    }
    return {
        'ok': True,
        'csv': '\n'.join(long_rows) + '\n',
        'csvWide': '\n'.join(wide_rows) + '\n',
        'json': json.dumps(json_sample, ensure_ascii=False, indent=1),
        'note': '① 长表 CSV：一行一个停站（最通用）；② 宽表 CSV：一行一列车、times 里写 '
                '"站:到/发"；③ JSON：完整结构，可带线路站名与里程。'
                '三种都走同一个解析入口，粘贴哪种都能识别。',
        'stationCount': station_count(),
    }


def current():
    """
    当前生效的导入方案（最近一次被引擎使用过的那份）。

    "生效"的判据是 dataset.json 里记录的 scenario.timetableFile ——
    这样界面显示的一定是**引擎真正读过的那份**，而不是"我以为应用了"的那份。
    """
    ds = EH.dataset(silent=True) or {}
    scen = ds.get('scenario') or {}
    tf = scen.get('timetableFile') or ''
    applied = os.path.basename(str(tf)) if tf else ''
    active = None
    stem = ''
    if applied:
        stem = applied[:-len('.engine.csv')] if applied.endswith('.engine.csv') else applied
        doc = _load_stem(stem)
        if doc:
            active = _summary(doc)
    return {
        'ok': True,
        'timetableFile': tf,
        'applied': bool(tf),
        'stem': stem,
        'active': active,
        'importedTrainCount': scen.get('importedTrainCount'),
        'importedStopCount': scen.get('importedStopCount'),
        'importedLineName': scen.get('importedLineName'),
        'importedPlanName': scen.get('importedPlanName'),
        'timetableMode': scen.get('timetableMode'),
        'note': ('引擎本次推演按导入时刻表铺事件：%s' % tf) if tf else
                '引擎本次推演使用主机自建时刻表（发车间隔/快慢车/小交路参数）。',
    }


def _resolve_run_file(stem=None):
    """
    找出"要拿给引擎跑"的中间 CSV。
    @param stem 方案名（中文）或磁盘 stem；为空则取最近保存的那份
    @returns (path, error, doc)
    """
    if stem:
        want = stem
        stem, doc = _resolve(stem)
        if not stem:
            return None, '找不到已保存的导入方案：%s' % want, None
    else:
        files = _list_files()
        if not files:
            return None, '还没有任何已应用的导入方案：请先导入并「应用到仿真」', None
        stem = files[0]['stem']
        doc = _load_stem(stem)
    jp, cp = _paths(stem)
    if not os.path.isfile(cp):
        # 中间 CSV 丢了（被手工删了）→ 用 JSON 重新生成一次，而不是报错
        try:
            with io.open(cp, 'w', encoding='utf-8', newline='') as f:
                f.write(_engine_csv_text(doc))
        except Exception as e:
            return None, '无法生成引擎时刻表文件：%s' % e
    if not os.path.isfile(cp):
        return None, '引擎时刻表文件不存在：%s' % cp
    return cp, None, doc


def removestem(stem):
    """删除一份导入方案（JSON + 中间 CSV）。名字经过解析，不会路径穿越。"""
    want = stem
    stem, doc = _resolve(stem)
    if not stem:
        return {'ok': False, 'error': '找不到方案：%s' % want}
    jp, cp = _paths(stem)
    removed = []
    yyf_csv = (cp[:-len('.engine.csv')] + '.yyf.csv') if cp.endswith('.engine.csv') else cp + '.yyf.csv'
    for p in (jp, cp, yyf_csv):
        try:
            if os.path.isfile(p):
                os.remove(p)
                removed.append(os.path.basename(p))
        except Exception as e:
            return {'ok': False, 'error': '删除失败：%s' % e}
    EH.invalidate()
    return {'ok': True, 'stem': stem, 'removed': removed,
            'name': (doc.get('meta') or {}).get('name') if doc else None}


def line_current():
    """
    当前生效的线路表：优先取"已保存方案里的线路"，否则用引擎内置口径。
    供界面展示站名/里程（站数由 /api/line/topology 决定，这里只提供展示口径）。
    """
    files = _list_files()
    for f in files:
        doc = _load_stem(f['stem'])
        if doc and doc.get('line'):
            return {'ok': True, 'source': 'imported', 'stem': f['stem'],
                    'line': doc['line'],
                    'note': '来自导入方案「%s」；引擎当前为 %d 站单线（站数见「线路拓扑」）'
                            % (f['summary']['name'] if 'summary' in f else f['name'], station_count())}
    N = station_count()
    return {'ok': True, 'source': 'builtin', 'stem': None, 'line': _default_line(N),
            'note': '尚未导入线路表，当前为引擎内置单线 %d 站口径' % N}


# ===========================================================================
#  第四部分：HTTP 层调用的四个入口
# ===========================================================================
def do_parse(text, fmt=None, name=None, source='upload', keep_stops=True):
    """
    解析 + 校验（**不落盘**）。界面上的"解析并校验"按钮走这里。
    @returns 统一形态：{ok, stage, errors[], warnings[], summary, doc|None, ...}
             —— **无论成功失败都带 errors/warnings**，调用方不必做键存在性判断。
    """
    try:
        raw, notes = parse(text, fmt)
    except ParseError as e:
        return {'ok': False, 'stage': 'parse', 'error': str(e), 'errors': [str(e)],
                'warnings': [], 'errorTotal': 1, 'warnTotal': 0, 'doc': None,
                'format': fmt or detect_format(text)}
    except Exception as e:                                   # noqa: BLE001
        msg = '解析失败：%s' % e
        return {'ok': False, 'stage': 'parse', 'error': msg, 'errors': [msg],
                'warnings': [], 'errorTotal': 1, 'warnTotal': 0, 'doc': None,
                'format': fmt or 'unknown'}

    r = _apply(raw, name=name, source=source)
    r['stage'] = 'validate'
    r['parseNotes'] = notes
    r['format'] = fmt or detect_format(text)
    # 错误过多时只回前若干条：界面要能看清主要问题，而不是刷 200 行
    r['errorTotal'] = len(r['errors'])
    r['warnTotal'] = len(r['warnings'])
    r['errors'] = r['errors'][:60]
    r['warnings'] = r['warnings'][:60]
    if r['ok']:
        r['doc'] = _public_doc(r['doc'], with_stops=keep_stops)
    else:
        r['doc'] = None
    return r


def do_save(text=None, fmt=None, name=None, stem=None, source='upload', doc=None):
    """
    保存一份导入方案（= "应用到仿真"）。
    两条入口：
      · 给 text：重新解析校验一遍再存（保证存下去的一定是校验过的）；
      · 给 doc：前端手工编辑后的规范化文档直接存（**同样重新校验**，不信任前端）。
    """
    if text is None and doc is None:
        return {'ok': False, 'error': '缺少内容：需要 text（原文）或 doc（编辑后的文档）'}
    if doc is not None:
        r = _apply(doc, name=name, source='manual-edit')
    else:
        try:
            raw, _notes = parse(text, fmt)
        except ParseError as e:
            return {'ok': False, 'error': str(e), 'stage': 'parse'}
        r = _apply(raw, name=name, source=source)
    if not r['ok']:
        return {'ok': False, 'stage': 'validate', 'errors': r['errors'][:60],
                'error': '校验未通过（%d 条错误）：%s'
                         % (len(r['errors']), '；'.join(r['errors'][:3]))}
    # 覆盖保存：把已存在方案的**磁盘 stem** 钉住，避免"改了名字就变成新方案"。
    # 注意 display name（中文）与 stem（ASCII）是两件事：覆盖时只换显示名。
    if stem:
        old_stem, old_doc = _resolve(stem)
        if old_stem:
            r['doc']['meta']['name'] = (r['doc']['meta'].get('name') or '').strip() or \
                (old_doc.get('meta') or {}).get('name') or old_stem
            # 先把旧文件删掉，save() 才不会因为"stem 被另一份占用"而另起名字
            _remove_files(old_stem)
            stem = old_stem
    sv = save(r['doc'], name=None)
    if not sv['ok']:
        return {'ok': False, 'error': sv.get('error')}
    if stem and sv['stem'] != stem:
        # save() 仍然换了 stem（例如旧文件被外部占用）→ 把结果归位到期望的 stem。
        # 不用 os.replace（Windows 上跨不存在目标会抛），改为"读-写-删"，失败也不留半成品。
        try:
            nj, nc = _paths(sv['stem'])
            oj, oc = _paths(stem)
            with io.open(nj, 'r', encoding='utf-8') as f:
                body = f.read()
            with io.open(oj, 'w', encoding='utf-8') as f:
                f.write(body)
            with io.open(nc, 'r', encoding='utf-8') as f:
                csvbody = f.read()
            with io.open(oc, 'w', encoding='utf-8', newline='') as f:
                f.write(csvbody)
            _remove_files(sv['stem'])
            sv['stem'] = stem
            EH.invalidate()
        except Exception as e:
            return {'ok': False, 'error': '覆盖保存失败：%s' % e}
    return {'ok': True, 'stage': 'save', 'warnings': r['warnings'][:60],
            'summary': sv['summary'], 'stem': sv['stem'], 'name': sv.get('name'),
            'json': os.path.relpath(_paths(sv['stem'])[0], EH.ROOT).replace('\\', '/'),
            'csv': os.path.relpath(_paths(sv['stem'])[1], EH.ROOT).replace('\\', '/'),
            'engineCsvSize': sv.get('engineCsvSize'),
            'note': '已保存为「%s」。点「按导入时刻表运行」即可让引擎按它铺事件推演。'
                    % sv['summary']['name']}


def do_run(stem=None, params=None):
    """
    按导入的时刻表**真正跑一次引擎**。

    实现要点：把中间 CSV 路径塞进 params['timetableFile']，其余参数照旧 ——
    参数拼装与校验仍然只发生在 engine_host._build_engine_cmd 一处，
    这里不重复实现（避免"同步跑"与"异步作业"两条路径口径漂移）。
    """
    csv_path, err, _doc = _resolve_run_file(stem)
    if err:
        return {'ok': False, 'error': err}
    # ★ 这里必须按"引擎实际要读的那个文件"重新取文档，而不能复用 _resolve_run_file
    #   返回的 doc：当调用方没指定 stem 时，_resolve_run_file 会走"取最近一份方案"的分支，
    #   在实现里它是**已经取到 doc 的**，但早期版本没有把它返回出来，于是
    #   importedTrainCount/importedStopCount 变成 0，界面与运行日志都会显示
    #   "导入班次 None 列" —— 数据其实是对的，只有这两个溯源数字是空的。
    doc = _load_stem(_stem_for_csv(csv_path))
    p = dict(params or {})
    # 运行时给 yyf 的是它自己的 9 列格式；对外的 .engine.csv 仍是旧 7 列（下载/回环不变）。
    p['timetableFile'] = _yyf_run_csv(csv_path, doc) if doc else csv_path
    # 注意：**只**传 ASCII 安全的数字与路径。线路名等中文文本一律不走命令行
    # （Windows argv 按 ANSI 解码，会把 dataset.json 写坏 —— 见 stamp_dataset 的说明）。
    # 键名必须与 engine_host._engine_params 取用的键一致，否则会**静默失效**：
    # 命令行不会带 --imported-trains，dataset.json 里的溯源数字就成了 0。
    # 【缺陷修复】此前这里写的是 imported_trains / imported_stops，而 _engine_params
    # 读的是 importedTrainCount / importedStopCount —— 于是 --imported-trains /
    # --imported-stops 从来**没有被下发**过。之所以一直没暴露，是因为 stamp_dataset()
    # 随后会把正确的数字回写进 dataset.json，把命令行那条通道的失效掩盖了。
    # 现在按真实键名下发；stamp_dataset 仍然是权威来源（它写的是 UTF-8 安全字段）。
    if doc:
        p['importedTrainCount'] = len(doc.get('trains') or [])
        p['importedStopCount'] = sum(len(t.get('stops') or []) for t in doc['trains'])
    r = EH.run_engine(p)
    # 引擎已写盘 → 由 Python 侧补写 UTF-8 安全的溯源字段
    st = stamp_dataset(csv_path, doc) if r.get('ok') else {'ok': False, 'error': '运行未成功'}
    r['timetableFile'] = os.path.basename(csv_path)
    r['provenance'] = st
    if r.get('ok'):
        r['note'] = ('引擎已按导入时刻表（%s）铺事件推演完成。导入班次 %s 列、停站记录 %s 条。'
                     % (os.path.basename(csv_path), p.get('importedTrainCount'),
                        p.get('importedStopCount')))
    if not st.get('ok') and r.get('ok'):
        # 溯源写不进去不该让"仿真成功"变成失败，但必须**说出来**而不是吞掉
        r['provenanceWarning'] = st.get('error')
    return r


def _stem_for_csv(csv_path):
    """
    由"引擎实际读取的中间 CSV 路径"反查磁盘 stem。
    这样即便调用方给的是显示名（中文），也能拿到正确的 stem 去读文档。
    """
    base = os.path.basename(csv_path or '')
    suffix = '.engine.csv'
    if base.endswith(suffix):
        return base[:-len(suffix)]
    return os.path.splitext(base)[0]


def do_job(stem=None, params=None):
    """
    按导入时刻表启动**异步作业**（进度可见、可中止），参数口径与 do_run 完全一致。

    @returns {ok, jobId, ...}；作业跑完后的溯源补写由 engine_host 的收尾线程回调
             `on_finish` 完成 —— 因为"跑完"这件事只有那边知道。
    """
    csv_path, err, _doc = _resolve_run_file(stem)
    if err:
        return {'ok': False, 'error': err}
    doc = _load_stem(_stem_for_csv(csv_path))
    p = dict(params or {})
    # 运行时给 yyf 的是它自己的 9 列格式；对外的 .engine.csv 仍是旧 7 列（下载/回环不变）。
    p['timetableFile'] = _yyf_run_csv(csv_path, doc) if doc else csv_path
    if doc:
        # 与 do_apply 同口径：键名必须是 _engine_params 真正读取的那两个
        p['importedTrainCount'] = len(doc.get('trains') or [])
        p['importedStopCount'] = sum(len(t.get('stops') or []) for t in doc['trains'])
    r = EH.job_start(p, on_finish=lambda ok: stamp_dataset(csv_path if ok else None, doc))
    r['timetableFile'] = os.path.basename(csv_path)
    return r


def list_all():
    return {'ok': True, 'dir': os.path.relpath(_dir_root(), EH.ROOT).replace('\\', '/'),
            'files': _list_files(), 'current': current(),
            'stationCount': station_count()}


def detail(stem):
    stem, doc = _resolve(stem)
    if not doc:
        return {'ok': False, 'error': '找不到方案：%s' % stem}
    return {'ok': True, 'stem': stem, 'doc': _public_doc(doc, with_stops=True)}


def export_text(stem, kind='json'):
    """
    导出已保存方案（供"导出/回环再导入"）。
    @returns (text, error, display_name) —— display_name 供 HTTP 层生成下载文件名，
             这样用户下到的文件名是**他看到的中文方案名**，而不是磁盘上那个 ASCII stem。
    """
    stem, doc = _resolve(stem)
    if not doc:
        return None, '找不到方案：%s' % stem, None
    disp = (doc.get('meta') or {}).get('name') or stem
    if kind == 'engine' or kind == 'csv':
        return _engine_csv_text(doc), None, disp
    if kind == 'json':
        return json.dumps(doc, ensure_ascii=False, indent=1), None, disp
    # kind == 'readable'：面向人的 CSV（含线路表头注释，便于 Excel 直接看）
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(['# 线路', (doc.get('line') or {}).get('name'),
                '站数', len((doc.get('line') or {}).get('stations') or [])])
    for s in (doc.get('line') or {}).get('stations') or []:
        w.writerow(['# 站点', s.get('id'), s.get('name'), s.get('km')])
    w.writerow([])
    w.writerow(['trainID', 'direction', 'station', 'arrive', 'depart', 'capacity', 'cars', 'service'])
    for t in doc.get('trains') or []:
        for s in t.get('stops') or []:
            w.writerow([t['trainID'], t['direction'], s['station'],
                        s.get('arrive', ''), s.get('depart', ''),
                        t.get('capacity', ''), t.get('cars', ''), t.get('service', '')])
    return buf.getvalue(), None, disp
