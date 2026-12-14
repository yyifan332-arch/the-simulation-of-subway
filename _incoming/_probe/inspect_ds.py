import json, os
p = r'D:\2026.10.30\_dist\rail_sim_2026-10-28\03_frontend\data\dataset.json'
d = json.load(open(p, encoding='utf-8'))
print("TOP KEYS:", list(d.keys()))
for k, v in d.items():
    if isinstance(v, list):
        print(f"  {k:16} list[{len(v)}]")
    elif isinstance(v, dict):
        print(f"  {k:16} dict n={len(v)} -> {list(v.keys())[:8]}")
    else:
        print(f"  {k:16} {type(v).__name__} = {v}")
m = d.get('meta', {})
c = m.get('composition', {})
print("\nmeta.engine =", m.get('engine'), "| status =", c.get('status'), "| mode =", c.get('mode'))
print("authority:", json.dumps(c.get('authority'), ensure_ascii=False)[:900])
cs = c.get('consistency', {})
print("verdict:", cs.get('verdict'))
for k, v in cs.items():
    if isinstance(v, dict):
        print(f"  {k:18} {v}")
print("\ngroups =", json.dumps(d.get('groups'), ensure_ascii=False)[:200])
print("timetable.serviceCount =", (d.get('timetable') or {}).get('serviceCount'))
print("trainRecords.list len =", len((d.get('trainRecords') or {}).get('list') or []))
print("trains len =", len(d.get('trains') or []))
ev = d.get('events')
print("events:", type(ev).__name__, (len(ev) if hasattr(ev, '__len__') else ev))
if isinstance(ev, dict):
    print("  events keys:", list(ev.keys())[:10])
print("scenario.notApplied =", json.dumps((d.get('scenario') or {}).get('notApplied'), ensure_ascii=False)[:400])
print("stats =", json.dumps(d.get('stats'), ensure_ascii=False)[:600])
