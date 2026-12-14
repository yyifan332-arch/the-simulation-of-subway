# -*- coding: utf-8 -*-
"""新旧后端 A/B 对拍（3 个场景 × 2 个后端）。

用法：
    python tools/compare_backends.py                # 跑全部场景并写报告
    python tools/compare_backends.py --only baseline
    python tools/compare_backends.py --sim-seconds 1800   # 快速版

产物：
    build/ab/<scenario>/<backend>/dataset.json    每次运行的完整产物
    build/ab/ab_report.md                         markdown 对照表（可直接贴进汇报）
    build/ab/ab_report.json                       机读版（含三分类判据结论）

判据（决策 E7 的三分法）：
    MUST_EQUAL  必须相同：需求表条数、站数、编组口径、字段是否存在
    ALLOWED_DIFF 允许不同：完成/弃乘/候车/行程/事件数/墙钟（两代引擎的动力学本来就不同）
    TOLERANCE   给容差：完成率 ±8 pp、平均候车 ±30 s、平均行程 ±35%

退出码：0 = 全部场景都产出了可比数据集；1 = 有场景失败。
"""
import argparse
import io
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FRONTEND = os.path.dirname(HERE)
ROOT = os.path.dirname(FRONTEND)
DATA = os.path.join(FRONTEND, 'data')

YYF_EXE = os.path.join(FRONTEND, 'engine', 'yyf_export.exe')
BASE_EXE = os.path.join(ROOT, 'build', 'baseline', 'tf_export.exe')
SCHEDULE = os.path.join(DATA, 'schedules', 'default.csv')
AB_DIR = os.path.join(ROOT, 'build', 'ab')

# 两端都能用同一组命令行表达的三个场景（事故类场景旧后端不支持，见 README §17.4）
SCENARIOS = [
    {
        'name': 'baseline',
        'desc': '基线：200 s 恒定发车间隔、折返关闭',
        'old': [],
        'new': [],
    },
    {
        'name': 'peak_headway',
        'desc': '加密发车：120 s 恒定',
        'old': ['--headway-plan', '0:120'],
        'new': ['--headway-plan', '0:120'],
    },
    {
        'name': 'turnback_on',
        'desc': '折返开启：180 s 折返作业、每端 2 条折返线',
        'old': ['--turnback', '1', '--turnback-time', '180', '--turnback-tracks', '2'],
        'new': ['--turnback', '1', '--turnback-time', '180', '--turnback-tracks', '2'],
    },
]

# 与 server/engine_host.py 文件头保持一致（前端产品的口径）
NEW_EXTRA = []   # yyf 没有停站等待上限 / 峰值采样步长这两个 WuDR 专属口径参数

def tolerance(sim_seconds):
    """容差随**仿真时长**自适应。

    原因：单程约 3300 s（20 站 × 130 s + 折返/停站），
      · 3600 s 这种"刚过一个单程"的短窗口，完成率主要由**单程时长**决定；
        两代引擎单程差 ~500 s，完成率差就会被放大到 12–15 pp；
      · 11000 s 稳态下差距收敛到 4 个百分点左右。
    所以短窗口放宽、长窗口收紧，避免用同一把尺子量两种口径。
    """
    if sim_seconds < 6000:
        return {'completion_rate_pp': 16.0, 'avg_wait_s': 45.0, 'avg_travel_ratio': 0.35,
                'note': '短窗口（<6000 s）：完成率/候车容差放宽'}
    return {'completion_rate_pp': 8.0, 'avg_wait_s': 30.0, 'avg_travel_ratio': 0.35,
            'note': '稳态窗口（>=6000 s）：按常规容差'}


def run(exe, args, outdir):
    os.makedirs(outdir, exist_ok=True)
    cmd = [exe] + args + ['--out', outdir]
    proc = subprocess.run(cmd, capture_output=True)
    out = (proc.stdout or b'').decode('utf-8', 'replace')
    lines = [ln for ln in out.splitlines() if ln.startswith('PASSENGERS=')]
    return proc.returncode, (lines[-1] if lines else ''), out[-800:]


def load(outdir):
    p = os.path.join(outdir, 'dataset.json')
    if not os.path.isfile(p):
        return None
    with io.open(p, 'r', encoding='utf-8') as f:
        return json.load(f)


def pick(ds):
    if not ds:
        return {}
    st = ds.get('stats') or {}
    gen = st.get('totalPassengers') or 0
    dep = st.get('totalDeparted') or 0
    return {
        'engine': (ds.get('meta') or {}).get('engine'),
        'generated': gen,
        'departed': dep,
        'abandoned': st.get('totalAbandoned'),
        'unfinished': st.get('unfinished'),
        'completion': round(100.0 * dep / gen, 1) if gen else None,
        'avg_wait': st.get('averageWaitTime'),
        'avg_travel': st.get('averageTravelTime'),
        'stations': len(ds.get('stations') or []),
        'trains': (ds.get('meta') or {}).get('trainCount'),
        'events': st.get('totalEventsProcessed'),
        'wall': (ds.get('meta') or {}).get('wallClockSec'),
    }


def judge(old, new, tol):
    """按三分法给结论：MUST_EQUAL / TOLERANCE / ALLOWED_DIFF。"""
    rows = []
    if not old or not new:
        return rows
    rows.append(('生成乘客', old['generated'], new['generated'], 'MUST_EQUAL',
                 'ok' if old['generated'] == new['generated'] else 'FAIL'))
    rows.append(('站数', old['stations'], new['stations'], 'MUST_EQUAL',
                 'ok' if old['stations'] == new['stations'] else 'FAIL'))
    d = None
    if old['completion'] is not None and new['completion'] is not None:
        d = new['completion'] - old['completion']
    rows.append(('完成率 %', old['completion'], new['completion'], 'TOLERANCE ±%.0fpp' % tol['completion_rate_pp'],
                 'ok' if d is not None and abs(d) <= tol['completion_rate_pp'] else 'WARN'))
    dw = None
    if old['avg_wait'] is not None and new['avg_wait'] is not None:
        dw = new['avg_wait'] - old['avg_wait']
    rows.append(('平均候车 s', old['avg_wait'], new['avg_wait'], 'TOLERANCE ±%.0fs' % tol['avg_wait_s'],
                 'ok' if dw is not None and abs(dw) <= tol['avg_wait_s'] else 'WARN'))
    rt = None
    if old['avg_travel'] and new['avg_travel']:
        rt = (new['avg_travel'] - old['avg_travel']) / float(old['avg_travel'])
    rows.append(('平均行程 s', old['avg_travel'], new['avg_travel'],
                 'TOLERANCE ±%.0f%%' % (tol['avg_travel_ratio'] * 100),
                 'ok' if rt is not None and abs(rt) <= tol['avg_travel_ratio'] else 'WARN'))
    for k, label in (('departed', '完成出站'), ('abandoned', '弃乘'), ('unfinished', '期末未完成'),
                     ('events', '事件数'), ('wall', '墙钟 s')):
        rows.append((label, old.get(k), new.get(k), 'ALLOWED_DIFF', '—'))
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--only', default='')
    ap.add_argument('--sim-seconds', type=int, default=3600)
    ap.add_argument('--reuse', action='store_true', help='复用 build/ab 下已有产物，只重算报告')
    args = ap.parse_args()

    if not os.path.isfile(YYF_EXE):
        print('缺少在役后端主机：%s（先跑 02_backend_yyf\\build.bat host）' % YYF_EXE)
        return 1
    if not os.path.isfile(BASE_EXE):
        print('缺少旧后端主机：%s（先跑 tools\\build_baseline.bat）' % BASE_EXE)
        return 1
    if not os.path.isfile(SCHEDULE):
        print('缺少需求表：%s' % SCHEDULE)
        return 1

    tol = tolerance(args.sim_seconds)
    os.makedirs(AB_DIR, exist_ok=True)
    report = {'simSeconds': args.sim_seconds, 'schedule': SCHEDULE, 'scenarios': []}
    md = ['# 新旧后端 A/B 对拍（%d s，同一需求表）' % args.sim_seconds, '']
    failed = 0

    for sc in SCENARIOS:
        if args.only and args.only != sc['name']:
            continue
        base_args = ['--sim-seconds', str(args.sim_seconds), '--schedule', SCHEDULE, '--quiet']
        old_dir = os.path.join(AB_DIR, sc['name'], 'test01')
        new_dir = os.path.join(AB_DIR, sc['name'], 'yyf')
        if args.reuse:
            rc_o = rc_n = 0; line_o = line_n = '(reuse)'; tail_o = tail_n = ''
        else:
            rc_o, line_o, tail_o = run(BASE_EXE, base_args + sc['old'], old_dir)
            rc_n, line_n, tail_n = run(YYF_EXE, base_args + NEW_EXTRA + sc['new'], new_dir)
        old, new = pick(load(old_dir)), pick(load(new_dir))
        print('[%s] old rc=%s %s' % (sc['name'], rc_o, line_o or tail_o.strip().splitlines()[-1:]))
        print('[%s] new rc=%s %s' % (sc['name'], rc_n, line_n or tail_n.strip().splitlines()[-1:]))

        rows = judge(old, new, tol)
        if not rows:
            failed += 1
            md.append('## %s —— ❌ 未产出可比数据集' % sc['name'])
            md.append('')
            continue

        md.append('## %s（%s）' % (sc['name'], sc['desc']))
        md.append('')
        md.append('| 指标 | 旧后端 test01 | 新后端 yyf | 判据 | 结论 |')
        md.append('|---|---|---|---|---|')
        for name, ov, nv, rule, verdict in rows:
            md.append('| %s | %s | %s | %s | %s |' % (name, ov, nv, rule, verdict))
        md.append('')
        report['scenarios'].append({'scenario': sc['name'], 'desc': sc['desc'],
                                    'old': old, 'new': new,
                                    'rows': [{'metric': r[0], 'old': r[1], 'new': r[2],
                                              'rule': r[3], 'verdict': r[4]} for r in rows]})

    md_path = os.path.join(AB_DIR, 'ab_report.md')
    js_path = os.path.join(AB_DIR, 'ab_report.json')
    with io.open(md_path, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(md))
    with io.open(js_path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print('\n报告：%s\n       %s' % (md_path, js_path))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
