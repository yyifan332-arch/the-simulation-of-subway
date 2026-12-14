import json
from statistics import mean

with open("data/dataset.json", encoding="utf-8") as f:
    ds = json.load(f)

trains = ds["trainRecords"]["list"]
caps = [t["capacity"] for t in trains if t.get("capacity")]
ref = sorted(caps)[len(caps) // 2]

seg_values = {i: [] for i in range(1, ds["meta"]["stationCount"])}
bucket = 60
buckets = (ds["meta"]["simSeconds"] + bucket - 1) // bucket
acc = [[0 for _ in range(buckets)] for _ in range(len(seg_values))]
cnt = [[0 for _ in range(buckets)] for _ in range(len(seg_values))]
peak = [[0 for _ in range(buckets)] for _ in range(len(seg_values))]

for tr in trains:
    stops = tr.get("stops") or []
    for a, b in zip(stops, stops[1:]):
        from_t = a.get("depart") or a.get("arrive") or 0
        to_t = b.get("arrive") or from_t
        if not (from_t < to_t) or not (a.get("station") and b.get("station")):
            continue
        seg = min(a["station"], b["station"])
        if seg not in seg_values:
            continue
        onboard = a.get("onboard") or 0
        seg_values[seg].append(onboard)
        for bi in range(max(0, from_t // bucket), min(buckets - 1, to_t // bucket) + 1):
            acc[seg - 1][bi] += onboard
            cnt[seg - 1][bi] += 1
            peak[seg - 1][bi] = max(peak[seg - 1][bi], onboard)


def p90(vals):
    if not vals:
        return 0
    vals = sorted(vals)
    return vals[min(len(vals) - 1, int(len(vals) * 0.9))]


print("ref_capacity", ref)
for seg in range(1, 9):
    vals = seg_values[seg]
    print(seg, "max", max(vals or [0]), "mean", round(mean(vals or [0]), 1), "p90", p90(vals))

for target in (4200, 7200, 7800, 8400):
    bi = target // bucket
    vals = []
    for seg in range(1, len(seg_values) + 1):
        idx = seg - 1
        if cnt[idx][bi]:
            vals.append((peak[idx][bi], acc[idx][bi] / cnt[idx][bi], seg, cnt[idx][bi]))
    vals.sort(reverse=True)
    print("t", target, "top", vals[:3])
