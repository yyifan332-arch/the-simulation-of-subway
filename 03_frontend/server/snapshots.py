# -*- coding: utf-8 -*-
"""Named simulation snapshots for baseline comparison.

Only aggregate metrics and reproducibility metadata are stored. Full trace and
passenger datasets are intentionally not copied.
"""
import io
import json
import os
import re
import time

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, 'data')
DATASET = os.path.join(DATA, 'dataset.json')
SNAP_DIR = os.path.join(DATA, 'snapshots')


def _load(path):
    try:
        with io.open(path, 'r', encoding='utf-8') as fh:
            return json.load(fh)
    except (IOError, OSError, ValueError):
        return None


def _write(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with io.open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(obj, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def _dataset():
    return _load(DATASET) or {}


def _safe_id(value):
    value = re.sub(r'[^a-zA-Z0-9_-]+', '-', str(value or '')).strip('-').lower()
    return value[:48]


def _metrics(ds):
    stats = ds.get('stats') or {}
    events = ds.get('events') or {}
    records = ds.get('trainRecords') or {}
    return {
        'totalPassengers': stats.get('totalPassengers'),
        'totalDeparted': stats.get('totalDeparted'),
        'totalAbandoned': stats.get('totalAbandoned'),
        'unfinished': stats.get('unfinished'),
        'averageWaitTime': stats.get('averageWaitTime'),
        'averageTravelTime': stats.get('averageTravelTime'),
        'peakOnboard': stats.get('peakOnboard') or records.get('peakOnboard'),
        'trainCount': stats.get('trainCount') or (ds.get('meta') or {}).get('trainCount'),
        'boardRecords': events.get('boardRecords'),
        'alightRecords': events.get('alightRecords'),
    }


def _summary(sid, ds):
    meta = ds.get('meta') or {}
    scenario = ds.get('scenario') or {}
    config = ds.get('config') or {}
    return {
        'id': sid,
        'name': None,
        'note': '',
        'createdAt': time.strftime('%Y-%m-%d %H:%M:%S'),
        'datasetGeneratedAt': meta.get('generatedAt'),
        'engine': meta.get('engine'),
        'engineVersion': meta.get('engineVersion'),
        'simSeconds': meta.get('simSeconds'),
        'stationCount': meta.get('stationCount'),
        'trainCount': meta.get('trainCount'),
        'schedule': meta.get('schedule'),
        'metrics': _metrics(ds),
        'sources': {
            'line': (config.get('line') or {}).get('source'),
            'train': (config.get('train') or {}).get('source'),
        },
        'parameters': {
            'headwayS': (config.get('train') or {}).get('headwayS'),
            'capacity': (config.get('train') or {}).get('capacity'),
            'platformCapacity': scenario.get('platformCapacity'),
            'notApplied': scenario.get('notApplied') or {},
        },
    }


def list_all():
    os.makedirs(SNAP_DIR, exist_ok=True)
    out = []
    for name in os.listdir(SNAP_DIR):
        if not name.endswith('.json'):
            continue
        doc = _load(os.path.join(SNAP_DIR, name))
        if isinstance(doc, dict) and doc.get('id'):
            out.append(doc)
    out.sort(key=lambda x: x.get('createdAt') or '', reverse=True)
    return {'ok': True, 'snapshots': out, 'count': len(out)}


def create(body):
    ds = _dataset()
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集，无法创建快照'}
    name = str((body or {}).get('name') or '').strip()
    if not name:
        name = '运行 ' + ((ds.get('meta') or {}).get('generatedAt') or time.strftime('%Y-%m-%d %H:%M:%S'))
    sid = _safe_id((body or {}).get('id') or name + '-' + str(int(time.time())))
    if not sid:
        sid = 'snapshot-' + str(int(time.time()))
    path = os.path.join(SNAP_DIR, sid + '.json')
    if os.path.isfile(path):
        return {'ok': False, 'error': '快照 ID 已存在：%s' % sid}
    doc = _summary(sid, ds)
    doc['name'] = name
    doc['note'] = str((body or {}).get('note') or '')
    _write(path, doc)
    return {'ok': True, 'snapshot': doc}


def get(sid):
    sid = _safe_id(sid)
    doc = _load(os.path.join(SNAP_DIR, sid + '.json')) if sid else None
    if not doc:
        return {'ok': False, 'error': '快照不存在：%s' % (sid or '')}
    return {'ok': True, 'snapshot': doc}


def delete(sid):
    sid = _safe_id(sid)
    path = os.path.join(SNAP_DIR, sid + '.json') if sid else ''
    if not path or not os.path.isfile(path):
        return {'ok': False, 'error': '快照不存在：%s' % (sid or '')}
    os.remove(path)
    return {'ok': True, 'deleted': sid}


def compare(sid):
    got = get(sid)
    if not got.get('ok'):
        return got
    ds = _dataset()
    if not ds:
        return {'ok': False, 'error': '当前数据集不存在'}
    current = _summary('current', ds)
    baseline = got['snapshot']
    rows = []
    labels = {
        'totalDeparted': '完成出站',
        'totalAbandoned': '弃乘',
        'averageWaitTime': '平均候车',
        'averageTravelTime': '平均行程',
        'peakOnboard': '峰值载客',
        'trainCount': '列车数',
    }
    for key, label in labels.items():
        bv = (baseline.get('metrics') or {}).get(key)
        cv = (current.get('metrics') or {}).get(key)
        delta = None
        pct = None
        if isinstance(bv, (int, float)) and isinstance(cv, (int, float)):
            delta = round(cv - bv, 2)
            if bv:
                pct = round(delta / bv * 100, 2)
        rows.append({'key': key, 'label': label, 'baseline': bv,
                     'current': cv, 'delta': delta, 'deltaPct': pct})
    return {'ok': True, 'baseline': baseline, 'current': current, 'rows': rows}
