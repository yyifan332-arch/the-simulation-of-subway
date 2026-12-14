#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
trainline_verify.py —— 线路/列车导入的专项自检（第五类自检）

【为什么单独立一个工具，而不是并进 rest_smoke / ui_smoke】
  前四类自检覆盖的是"既有功能的契约与渲染"。导入功能的风险面完全不同，
  且**大多数失败是静默的** —— 这正是它值得单独立项的原因：
    ① 解析口径错 → 数据看着对、跑出来是别的时刻表；
    ② 参数名对不上 → 命令行没带上 --timetable-file，引擎静默跑自动时刻表，
       界面显示"运行成功"，一条导入的运行线都没有；
    ③ 非 ASCII 参数 → Windows 子进程 argv 按 ANSI 解码，把 dataset.json 写成
       非法 UTF-8，于是**整个前端所有视图一起空白**（不是"名字乱码"这么轻）；
    ④ 显式定员被编组折算覆盖 → "我改了定员"完全不生效；
    ⑤ 磁盘文件名塌缩 → 两份不同方案互相覆盖，静默丢一份。
  上面五条都是本项目实测踩到过的真缺陷，本工具把每一条都变成一条断言。

【跑法】
    python tools/trainline_verify.py                 # 解析层 + REST 层（快）
    python tools/trainline_verify.py --with-engine   # 追加引擎层（真推演两次，约 3 s）
    python tools/trainline_verify.py --json data\\trainline_report.json
退出码：0 = 全部通过。
"""
import argparse
import io
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BASE, 'server'))

RESULTS = []


def ck(group, cond, label, extra=''):
    RESULTS.append({'group': group, 'ok': bool(cond), 'label': label, 'extra': str(extra)})
    print('  %s %-6s %s %s' % ('OK  ' if cond else 'FAIL', '[%s]' % group, label, extra))
    return bool(cond)


def http(url, body=None, method=None, timeout=300):
    data = json.dumps(body).encode('utf-8') if body is not None else None
    req = urllib.request.Request(url, data=data, method=method or ('POST' if data else 'GET'))
    if data:
        req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode('utf-8'))
        except Exception:
            return e.code, {}
    except Exception as e:                                   # noqa: BLE001
        return 0, {'error': str(e)}


# ===========================================================================
#  一、解析层（直接调 trainline 模块，不经 HTTP）
# ===========================================================================
def check_parse():
    import trainline as TL
    G = 'parse'
    print('\n一、解析层（JSON / CSV / 粘贴文本 → 规范化文档）')

    tpl = TL.templates()
    ck(G, tpl.get('ok') and 'trainID' in tpl.get('csv', ''), '三种模板可用',
       'stationCount=%s' % tpl.get('stationCount'))

    # ---- 长表 CSV ----
    r = TL.do_parse(tpl['csv'], name='长表')
    if ck(G, r.get('ok'), '长表 CSV 校验通过', str(r.get('errors', [])[:1])):
        s = r['summary']
        ck(G, s['trainCount'] == 3, '长表：3 列车', s['trainCount'])
        ck(G, s['stopCount'] == 11, '长表：11 条停站', s['stopCount'])
        ck(G, s['upTrains'] == 2 and s['downTrains'] == 1, '长表：2 上行 / 1 下行')
        ck(G, s['firstTime'] == 0 and s['lastTime'] == 880, '长表：时刻范围 0~880',
           '%s~%s' % (s['firstTime'], s['lastTime']))
        tr = {t['trainID']: t for t in r['doc']['trains']}
        ck(G, [x['station'] for x in tr[2]['stops']] == [1, 2, 4], '长表：列车 2 跳站（1,2,4）')
        ck(G, tr[2]['cars'] == 2 and tr[2]['capacity'] == 1000, '长表：列车 2 编组 2/定员 1000')

    # ---- 宽表 CSV（times 列 "站:到/发"）----
    r2 = TL.do_parse(tpl['csvWide'], name='宽表')
    if ck(G, r2.get('ok'), '宽表 CSV 校验通过', str(r2.get('errors', [])[:1])):
        s2 = r2['summary']
        ck(G, s2['trainCount'] == 3 and s2['stopCount'] == 11,
           '宽表：3 列车 / 11 停站', '%s/%s' % (s2['trainCount'], s2['stopCount']))
        tr2 = r2['doc']['trains'][0]
        ck(G, tr2['stops'][1]['arrive'] == 150 and tr2['stops'][1]['depart'] == 180,
           '宽表：列车 101 站 2 到/发 = 150/180',
           '%s/%s' % (tr2['stops'][1]['arrive'], tr2['stops'][1]['depart']))

    # ---- JSON（含线路表）----
    r3 = TL.do_parse(tpl['json'], name='JSON')
    if ck(G, r3.get('ok'), 'JSON 校验通过', str(r3.get('errors', [])[:1])):
        ck(G, r3['doc']['line']['stationCount'] == TL.station_count(),
           'JSON：线路表补齐到引擎站数', r3['doc']['line']['stationCount'])

    # ---- 硬错误必须拦住（每条都是"跑错了还看不出来"的隐患）----
    bad = [
        ('站号越界', 'trainID,direction,station,arrive,depart\n1,1,25,0,30\n'),
        ('到发倒挂', 'trainID,direction,station,arrive,depart\n1,1,1,100,30\n1,1,2,200,230\n'),
        ('同站重复', 'trainID,direction,station,arrive,depart\n1,1,1,0,30\n1,1,1,100,130\n'),
        ('缺列车号', 'trainID,direction,station,arrive,depart\n,1,1,0,30\n'),
        ('车次号重复（宽表）',
         'trainID,direction,times\n7,1,1:0/30 2:150/180\n7,1,1:200/230 2:350/380\n'),
    ]
    for label, text in bad:
        rb = TL.do_parse(text)
        ck(G, not rb.get('ok'), '拦住：%s' % label, (rb.get('errors') or [None])[0])

    # ---- 契约稳定性：失败时也必须带 errors 数组（调用方不必判键存在）----
    for label, text in (('空内容', ''), ('无法识别', '???'), ('越界', 'trainID,station\n1,99\n')):
        rb = TL.do_parse(text)
        ck(G, rb.get('ok') is False and isinstance(rb.get('errors'), list) and rb['errors'],
           '失败契约稳定（%s 带非空 errors）' % label)

    # ---- 警告不拦 ----
    rw = TL.do_parse('trainID,station,arrive,depart\n1,4,0,30\n1,2,150,180\n')
    ck(G, rw.get('ok') and rw.get('warnings'), '未给方向 → 通过但有警告（可应用）')

    # ---- 旧版前端结构兼容（trainID + dir + 列车级 depart + sections 里程）----
    legacy = {
        "line": {"id": "L1", "name": "旧版线网", "sections": [
            {"from": 1, "to": 2, "length_km": 1.5}, {"from": 2, "to": 3, "length_km": 2.5}]},
        "trains": [{"trainID": 1, "depart": 0, "dir": 1, "capacity": 1500,
                    "stops": [{"station": 1, "arrive": 0, "depart": 30},
                              {"station": 2, "arrive": 150, "depart": 180},
                              {"station": 3, "arrive": 300, "depart": 330}]}],
    }
    r4 = TL.do_parse(json.dumps(legacy, ensure_ascii=False), name='旧版线网')
    if ck(G, r4.get('ok'), '旧版前端结构可导入', str(r4.get('errors', [])[:1])):
        km = {s['id']: s['km'] for s in r4['doc']['line']['stations']}
        ck(G, km.get(2) == 1.5 and km.get(3) == 4.0,
           'sections 里程累加 → 站2=1.5 / 站3=4.0', '%s/%s' % (km.get(2), km.get(3)))

    # ---- 粘贴文本的三种污染都能还原 ----
    html = ('<table><tr><td>trainID</td><td>direction</td><td>station</td>'
            '<td>arrive</td><td>depart</td></tr>'
            '<tr><td>1</td><td>1</td><td>1</td><td>0</td><td>30</td></tr>'
            '<tr><td>1</td><td>1</td><td>2</td><td>150</td><td>180</td></tr></table>')
    ck(G, TL.do_parse(html).get('ok'), 'HTML 表格粘贴可解析')
    ck(G, TL.do_parse('trainID,direction,station,arrive,depart\\n1,1,1,0,30\\n1,1,2,150,180').get('ok'),
       '字面量 \\n 可解析')
    rp = TL.do_parse('trainID,direction,station,arrive,depart%0A1,1,1,0,30')
    ck(G, rp.get('ok') or bool(rp.get('errors')), '百分号编码不崩溃（要么解析要么明确报错）')

    # ---- Excel 会把 00:30 变成 0:30 —— 启发式必须给出 30 s 而不是 30 min ----
    r7 = TL.do_parse('trainID,direction,station,arrive,depart\n1,1,1,0:00,0:30\n1,1,2,2:30,3:00\n')
    if ck(G, r7.get('ok'), '带冒号的时刻可解析'):
        st = r7['doc']['trains'][0]['stops']
        ck(G, st[0]['depart'] == 30, '0:30 → 30 s（按 mm:ss 而非 0.5 min）', st[0]['depart'])
        ck(G, st[1]['arrive'] == 150, '2:30 → 150 s', st[1]['arrive'])

    # ---- 落盘 / 读回 / 删除 / 路径穿越 ----
    sv = TL.do_save(text=tpl['csv'], name='_自检导入')
    if ck(G, sv.get('ok'), '保存成功', sv.get('stem')):
        stem = sv['stem']
        ck(G, all(ord(c) < 128 for c in stem),
           '磁盘 stem 为纯 ASCII（非 ASCII 会写坏 dataset.json）', stem)
        ck(G, (sv.get('summary') or {}).get('name') == '_自检导入', '显示名保留中文原样')
        d = TL.detail(stem)
        ck(G, d.get('ok') and len(d['doc']['trains']) == 3, 'detail 能读回 3 列车')
        eng, err, disp = TL.export_text(stem, 'engine')
        ck(G, err is None and len(eng.strip().split('\n')) == 12,
           '引擎 CSV = 1 表头 + 11 停站', len(eng.strip().split('\n')))
        ck(G, disp == '_自检导入', '导出返回中文显示名（用于下载文件名）', disp)
        # 中文显示名也能定位到同一份（不是只看 stem）
        ck(G, TL._find_stem('_自检导入') == stem, '按显示名可反查到 stem')
        rm = TL.removestem(stem)
        ck(G, rm.get('ok'), '删除成功', rm.get('removed'))
    for evil in ('../../windows/system32', '..\\..\\x', 'C:\\Windows\\win.ini', ''):
        ck(G, not TL.removestem(evil).get('ok'), '拒绝非法方案名 %r' % evil)

    # ---- 磁盘名塌缩不得互相覆盖（两份不同中文名）----
    a = TL.do_save(text=tpl['csv'], name='_自检甲')
    b = TL.do_save(text=tpl['csvWide'], name='_自检乙')
    ck(G, a.get('ok') and b.get('ok') and a.get('stem') != b.get('stem'),
       '两份不同方案名 → 不同 stem（不静默覆盖）',
       '%s vs %s' % (a.get('stem'), b.get('stem')))
    TL.removestem(a.get('stem'))
    TL.removestem(b.get('stem'))
    return True


# ===========================================================================
#  二、REST 层
# ===========================================================================
def check_rest(port):
    G = 'rest'
    base = 'http://127.0.0.1:%d' % port
    print('\n二、REST 层（/api/trainline*）')
    code, r = http(base + '/api/trainline')
    if not ck(G, code == 200 and r.get('ok'), '/api/trainline 可达'):
        return False
    ck(G, 'templates' in r and 'csv' in r['templates'], '返回三种模板')
    ck(G, r.get('stationCount') == 20, '报告引擎站数 20', r.get('stationCount'))

    code, tpl = http(base + '/api/trainline/templates')
    ck(G, code == 200 and tpl.get('ok') and 'csvWide' in tpl, '/templates 契约')

    code, p = http(base + '/api/trainline/parse',
                   {'text': tpl['csv'], 'name': '_REST自检'})
    ck(G, code == 200 and p.get('ok'), '/parse 校验通过', str(p.get('errors', [])[:1]))
    ck(G, p.get('stage') == 'validate', '/parse 报告 stage=validate')
    ck(G, isinstance(p.get('errors'), list) and isinstance(p.get('warnings'), list),
       '/parse 始终带 errors/warnings 数组')

    code, bad = http(base + '/api/trainline/parse',
                     {'text': 'trainID,direction,station,arrive,depart\n1,1,99,0,30\n'})
    ck(G, bad.get('ok') is False and bad.get('errors'), '越界站号 → ok=false 且带 errors')

    code, sv = http(base + '/api/trainline/save', {'text': tpl['csv'], 'name': '_REST自检'})
    if not ck(G, code == 200 and sv.get('ok'), '/save 保存成功'):
        return True
    stem = sv['stem']
    ck(G, all(ord(c) < 128 for c in stem), '保存的磁盘 stem 为纯 ASCII', stem)

    code, cur = http(base + '/api/trainline/current')
    ck(G, code == 200 and 'applied' in cur, '/current 契约')

    code, ln = http(base + '/api/trainline/line')
    ck(G, code == 200 and len((ln.get('line') or {}).get('stations') or []) == 20,
       '/line 返回 20 站线路表')

    # 下载三种形态 + 文件名带 UTF-8 真名
    for kind, sniff in (('json', '"trainID"'), ('engine', 'trainID'), ('readable', '# 线路')):
        try:
            u = '%s/api/trainline/file?kind=%s&stem=%s' % (
                base, kind, urllib.parse.quote('_REST自检'))
            with urllib.request.urlopen(u, timeout=60) as rr:
                txt = rr.read().decode('utf-8-sig')
                cd = rr.headers.get('Content-Disposition') or ''
            ck(G, sniff in txt, '下载 kind=%s' % kind, '%d 字节' % len(txt))
            ck(G, 'filename*=UTF-8' in cd, '  kind=%s 下载文件名带 UTF-8 真名' % kind)
        except Exception as e:                               # noqa: BLE001
            ck(G, False, '下载 kind=%s' % kind, e)

    # 回环：导出的引擎 CSV 可以再次导入，且逐车定员不变
    try:
        u = '%s/api/trainline/file?kind=engine&stem=%s' % (
            base, urllib.parse.quote('_REST自检'))
        with urllib.request.urlopen(u, timeout=60) as rr:
            eng = rr.read().decode('utf-8-sig')
        code, rp = http(base + '/api/trainline/parse', {'text': eng, 'name': '回环'})
        caps = {t['trainID']: t.get('capacity') for t in (rp.get('doc') or {}).get('trainsPreview', [])}
        ck(G, rp.get('ok') and rp['summary']['trainCount'] == 3 and caps.get(2) == 1000,
           '引擎 CSV 回环导入后逐车定员不变', str(caps))
    except Exception as e:                                   # noqa: BLE001
        ck(G, False, '引擎 CSV 回环导入', e)

    code, dl = http(base + '/api/trainline/delete', {'stem': '_REST自检'})
    ck(G, dl.get('ok'), '/delete 删除成功', dl.get('removed'))
    code, dl2 = http(base + '/api/trainline/delete', {'stem': '../../windows/system32'})
    ck(G, dl2.get('ok') is False, '/delete 拒绝路径穿越')
    return True


# ===========================================================================
#  三、引擎层（真正推演，验证"导入真的驱动了仿真"）
# ===========================================================================
def check_engine():
    import engine_host as EH
    import trainline as TL
    G = 'engine'
    print('\n三、引擎层（--timetable-file 真正铺事件；含对照实验）')

    exe = EH.HARNESS_EXE
    if not os.path.isfile(exe):
        ck(G, False, '引擎主机已编译', exe + ' 不存在（先在界面里编译）')
        return False
    ck(G, True, '引擎主机已编译')

    tpl = TL.templates()
    sv = TL.do_save(text=tpl['csv'], name='_引擎自检')
    if not ck(G, sv.get('ok'), '准备导入方案'):
        return False
    stem = sv['stem']

    SHORT = {'simSeconds': 900, 'steps': 200000, 'traceStations': '1',
             'traceFrom': 0, 'traceTo': 300, 'traceStep': 5, 'seriesStep': 30}
    r = TL.do_run(stem, dict(SHORT))
    if not ck(G, r.get('ok'), '按导入时刻表运行成功',
              'elapsed=%ss rc=%s' % (r.get('elapsed'), r.get('returncode'))):
        print((r.get('output') or '')[-1500:])
        TL.removestem(stem)
        return False

    # dataset.json 必须仍可解析 —— 非 ASCII 命令行参数会把它写成非法 UTF-8
    try:
        with io.open(os.path.join(EH.DATA, 'dataset.json'), 'r', encoding='utf-8') as f:
            ds = json.load(f)
        ck(G, True, 'dataset.json 仍是合法 UTF-8（非 ASCII 未污染命令行）')
    except Exception as e:                                   # noqa: BLE001
        ck(G, False, 'dataset.json 仍是合法 UTF-8', e)
        TL.removestem(stem)
        return False

    scen = ds.get('scenario') or {}
    ck(G, scen.get('timetableMode') == 'imported',
       'dataset.scenario.timetableMode = imported', scen.get('timetableMode'))
    ck(G, ds.get('meta', {}).get('timetableSource') == 'imported-file',
       'meta.timetableSource = imported-file', ds.get('meta', {}).get('timetableSource'))
    ck(G, (r.get('provenance') or {}).get('ok') is True, '溯源回写成功')
    ck(G, TL.current().get('applied') is True, '/current 报告已应用')

    # 计划时刻表必须与导入值**逐项一致**
    plan = {p['trainID']: {s['station']: (s['arrive'], s['depart']) for s in p['stops']}
            for p in ds['timetable']['plan']}
    expect = {1: {1: (0, 30), 2: (150, 180), 3: (300, 330), 4: (450, 480)},
              2: {1: (200, 230), 2: (350, 380), 4: (650, 680)},
              3: {4: (400, 430), 3: (550, 580), 2: (700, 730), 1: (850, 880)}}
    ck(G, set(plan.keys()) == set(expect.keys()), '计划列车号 = {1,2,3}', sorted(plan.keys()))
    for tid in sorted(expect):
        ck(G, plan.get(tid) == expect[tid], '列车 %d 计划到发逐项一致' % tid,
           '' if plan.get(tid) == expect[tid] else sorted((plan.get(tid) or {}).items()))

    # 跳站在**实际执行**里也必须生效
    actual = {a['trainID']: {s['station'] for s in a['stops']}
              for a in ds['timetable']['actual']}
    ck(G, 3 not in actual.get(2, set()), '列车 2 实际执行里也没有 3 站（跳站真的生效）',
       sorted(actual.get(2, set())))

    dirs = {p['trainID']: p['direction'] for p in ds['timetable']['plan']}
    ck(G, dirs.get(3) == -1, '列车 3 为下行', dirs.get(3))

    # 显式定员不被"车厢数 × 500"覆盖（实测踩过）。
    # 注意：不能用 "cars=2 → 期望 1000" 来验，因为 2×500 恰好也是 1000，
    # 那条断言无法区分"显式定员生效"与"被编组折算覆盖"，等于没测。
    # 因此另外造一份 **capacity=1600 且 cars=4** 的导入：两者刻意不一致，
    # 只有"显式定员优先"时才会得到 1600（若被覆盖会变成 4×500=2000）。
    tr = ds.get('trainRecords') or {}
    recs = tr.get('list') or tr.get('rows') or []
    caps = {}
    for rec in recs:
        if rec.get('trainID') is not None and rec.get('capacity') is not None:
            caps.setdefault(rec['trainID'], rec['capacity'])
    ck(G, caps.get(1) == 2000 and caps.get(2) == 1000,
       '模板逐车定员生效（列车1=2000 / 列车2=1000）', '%s / %s' % (caps.get(1), caps.get(2)))

    probe = TL.do_save(text='trainID,direction,station,arrive,depart,capacity,cars\n'
                            '11,1,1,0,30,1600,4\n11,1,2,150,180,1600,4\n',
                       name='_定员优先级自检')
    if probe.get('ok'):
        rp = TL.do_run(probe['stem'], dict(SHORT))
        if rp.get('ok'):
            with io.open(os.path.join(EH.DATA, 'dataset.json'), 'r', encoding='utf-8') as f:
                dsp = json.load(f)
            trp = dsp.get('trainRecords') or {}
            recsp = trp.get('list') or trp.get('rows') or []
            cap11 = None
            for rec in recsp:
                if rec.get('trainID') == 11 and rec.get('capacity') is not None:
                    cap11 = rec['capacity']
                    break
            ck(G, cap11 == 1600,
               '显式定员 1600 优先于编组折算 4×500=2000（定员优先级正确）', cap11)
        else:
            ck(G, False, '定员优先级探针运行成功', rp.get('error') or rp.get('output', '')[-200:])
        TL.removestem(probe['stem'])
    else:
        ck(G, False, '定员优先级探针可保存', probe.get('errors'))

    # 对照实验：不导入时必须走另一条路径，且铺出的事件数不同
    r2 = EH.run_engine(dict(SHORT))
    ck(G, r2.get('ok'), '对照（不导入）运行成功')
    with io.open(os.path.join(EH.DATA, 'dataset.json'), 'r', encoding='utf-8') as f:
        dsg = json.load(f)
    ck(G, (dsg.get('scenario') or {}).get('timetableMode') == 'generated',
       '对照组 timetableMode = generated')
    ck(G, (dsg.get('scenario') or {}).get('timetableFile') == '',
       '对照组 timetableFile 为空（不残留上一次导入的标记）')
    ck(G, ds['timetable']['plannedTrains'] != dsg['timetable']['plannedTrains'],
       '计划列车数与自动生成不同',
       '导入 %s vs 自动 %s' % (ds['timetable']['plannedTrains'], dsg['timetable']['plannedTrains']))
    ck(G, (ds.get('scenario') or {}).get('eventsMade') != (dsg.get('scenario') or {}).get('eventsMade'),
       '铺出事件数与自动生成不同',
       '导入 %s vs 自动 %s' % ((ds.get('scenario') or {}).get('eventsMade'),
                               (dsg.get('scenario') or {}).get('eventsMade')))

    # 越界站号必须**硬失败**，不能静默退化成自动时刻表
    bad = os.path.join(TL._dir_root(), '_bad_selfcheck.engine.csv')
    with io.open(bad, 'w', encoding='utf-8', newline='') as f:
        f.write('trainID,direction,station,arrive,depart\n1,1,99,0,30\n')
    r3 = EH.run_engine(dict(SHORT, timetableFile=bad))
    ck(G, not r3.get('ok'), '越界站号 → 引擎硬失败（不静默退化）',
       'rc=%s' % r3.get('returncode'))
    r4 = EH.run_engine(dict(SHORT, timetableFile=os.path.join(TL._dir_root(), '_nope.csv')))
    ck(G, not r4.get('ok') and '不存在' in (r4.get('error') or ''),
       '不存在的导入文件在启动前就被拦住', r4.get('error'))
    try:
        os.remove(bad)
    except OSError:
        pass

    TL.removestem(stem)
    EH.run_engine(dict(SHORT))              # 收尾：恢复一次干净的自动运行
    return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=int(os.environ.get('TF_PORT', '5010')))
    ap.add_argument('--with-engine', action='store_true',
                    help='追加引擎层验证（真推演两次，约 3~10 s）')
    ap.add_argument('--json', dest='json_out', default='')
    ap.add_argument('--skip-rest', action='store_true', help='跳过 REST 层（服务未启动时）')
    args = ap.parse_args()

    print('=' * 78)
    print('线路/列车导入专项自检（第五类自检）')
    print('=' * 78)

    try:
        check_parse()
    except Exception as e:                                   # noqa: BLE001
        import traceback
        ck('parse', False, '解析层自检抛出异常', e)
        traceback.print_exc()

    if not args.skip_rest:
        try:
            check_rest(args.port)
        except Exception as e:                               # noqa: BLE001
            ck('rest', False, 'REST 层自检抛出异常', e)

    if args.with_engine:
        try:
            check_engine()
        except Exception as e:                               # noqa: BLE001
            import traceback
            ck('engine', False, '引擎层自检抛出异常', e)
            traceback.print_exc()
    else:
        print('\n三、引擎层 —— 已跳过（加 --with-engine 开启）')

    ok = sum(1 for x in RESULTS if x['ok'])
    fail = [x for x in RESULTS if not x['ok']]
    print('-' * 78)
    print('合计 %d 条：通过 %d，失败 %d' % (len(RESULTS), ok, len(fail)))
    if fail:
        print('失败清单：')
        for x in fail:
            print('  [%s] %s  %s' % (x['group'], x['label'], x['extra'][:120]))

    if args.json_out:
        with io.open(args.json_out, 'w', encoding='utf-8') as f:
            json.dump({'total': len(RESULTS), 'ok': ok, 'fail': len(fail),
                       'results': RESULTS}, f, ensure_ascii=False, indent=1)
        print('机读报告 -> %s' % args.json_out)
    return 1 if fail else 0


if __name__ == '__main__':
    sys.exit(main())
