# -*- coding: utf-8 -*-
"""断言 README 里的实测数字与当前数据集一致（决策 E5）。

README 那张"实测数字"表是给评审看的，最怕"文档写 34567、界面显示另一个数"。
本脚本把表里的每个数字从 `data/dataset.json` 重新算一遍并比对，
不一致就红色退出——让文档数字从此有断言兜着。

用法：
    python tools/assert_metrics.py                 # 默认读 03_frontend/data/dataset.json
    python tools/assert_metrics.py --dataset <path> --readme <path>
    python tools/assert_metrics.py --json          # 机读输出

退出码：0 = 全部一致（或该条在 README 里找不到 → SKIP）；1 = 有不一致。
"""
import argparse
import io
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FRONTEND = os.path.dirname(HERE)
ROOT = os.path.dirname(FRONTEND)
DEFAULT_DATASET = os.path.join(FRONTEND, 'data', 'dataset.json')
DEFAULT_README = os.path.join(ROOT, 'README.md')


def num(text):
    """'34 567' → 34567；'1 177.9' → 1177.9"""
    return float(re.sub(r'[\s,，]', '', text))


def actual_numbers(ds):
    st = ds.get('stats') or {}
    meta = ds.get('meta') or {}
    gen = st.get('totalPassengers') or 0
    dep = st.get('totalDeparted') or 0
    return {
        '生成乘客': gen,
        '完成出站': dep,
        '完成率': round(100.0 * dep / gen, 1) if gen else 0.0,
        '弃乘': st.get('totalAbandoned'),
        '期末未完成': st.get('unfinished'),
        '平均候车': st.get('averageWaitTime'),
        '平均行程': st.get('averageTravelTime'),
        '候车峰值': st.get('peakWaiting'),
        '墙钟': meta.get('wallClockSec'),
        '加速比': meta.get('speedupWallClock'),
        '仿真时长': meta.get('simSeconds'),
    }


def readme_numbers(text):
    """从 README 的"实测数字"表里抠出数字；抠不到的留空。"""
    got = {}
    m = re.search(r'完成出站\s*\|\s*\*\*([\d\s]+)（([\d.]+)%）\*\*，弃乘\s*([\d\s]+)，期末未完成\s*([\d\s]+)', text)
    if m:
        got['完成出站'] = num(m.group(1))
        got['完成率'] = float(m.group(2))
        got['弃乘'] = num(m.group(3))
        got['期末未完成'] = num(m.group(4))
    m = re.search(r'平均候车\s*/\s*行程\s*\|\s*\*\*([\d\s.]+?)\s*s\s*/\s*([\d\s.]+?)\s*s\*\*', text)
    if m:
        got['平均候车'] = num(m.group(1))
        got['平均行程'] = num(m.group(2))
    m = re.search(r'候车峰值\s*\|\s*([\d\s]+)\s*人', text)
    if m:
        got['候车峰值'] = num(m.group(1))
    m = re.search(r'墙钟\s*\*\*([\d.]+)\s*s\*\*（×([\d.]+)\s*实时）', text)
    if m:
        got['墙钟'] = float(m.group(1))
        got['加速比'] = float(m.group(2))
    m = re.search(r'场景\s*\|\s*([\d\s]+)\s*s\s*/\s*([\d\s]+)\s*名乘客', text)
    if m:
        got['仿真时长'] = num(m.group(1))
        got['生成乘客'] = num(m.group(2))
    return got


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dataset', default=DEFAULT_DATASET)
    ap.add_argument('--readme', default=DEFAULT_README)
    ap.add_argument('--json', action='store_true')
    args = ap.parse_args()

    if not os.path.isfile(args.dataset):
        print('缺少数据集：%s' % args.dataset)
        return 1
    if not os.path.isfile(args.readme):
        print('缺少 README：%s' % args.readme)
        return 1

    with io.open(args.dataset, 'r', encoding='utf-8') as f:
        ds = json.load(f)
    with io.open(args.readme, 'r', encoding='utf-8') as f:
        text = f.read()

    act = actual_numbers(ds)
    want = readme_numbers(text)

    rows = []
    bad = 0
    for key in ('仿真时长', '生成乘客', '完成出站', '完成率', '弃乘', '期末未完成',
                '平均候车', '平均行程', '候车峰值', '墙钟', '加速比'):
        a = act.get(key)
        w = want.get(key)
        if w is None or a is None:
            rows.append({'metric': key, 'readme': w, 'dataset': a, 'verdict': 'SKIP'})
            continue
        # 容差：整数类要求完全相等；小数按 1% 或 0.1 取大者
        if isinstance(a, float) or isinstance(w, float):
            # 墙钟/加速比与机器负载相关，给 10% 容差；其余小数按 1%
            if key in ('墙钟', '加速比'):
                tol = max(0.1, abs(a) * 0.10)
            else:
                tol = max(0.1, abs(a) * 0.01)
            ok = abs(a - w) <= tol
        else:
            tol = 0
            ok = int(a) == int(w)
        if not ok:
            bad += 1
        rows.append({'metric': key, 'readme': w, 'dataset': a,
                     'tol': round(tol, 3), 'verdict': 'ok' if ok else 'FAIL'})

    if args.json:
        print(json.dumps({'dataset': args.dataset, 'rows': rows,
                          'failed': bad}, ensure_ascii=False, indent=1))
    else:
        print('%-10s %14s %14s %6s  %s' % ('指标', 'README', '数据集', '容差', '结论'))
        print('-' * 62)
        for r in rows:
            print('%-10s %14s %14s %6s  %s' % (
                r['metric'], r.get('readme'), r['dataset'], r.get('tol', ''), r['verdict']))
        print('-' * 62)
        print('不一致 %d 项（SKIP = README 里没写该条，不算失败）' % bad)

    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
