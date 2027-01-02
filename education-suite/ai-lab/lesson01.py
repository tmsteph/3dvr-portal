import csv
from collections import defaultdict
from io import StringIO
from statistics import median

DATA = """job,category,hours,revenue,status
A,audio,3,120,paid
B,video,5,250,pending
C,audio,4,200,paid
D,setup,2,80,pending
E,audio,6,360,paid
F,video,4,180,paid
"""

def analyze(source):
    rows = list(csv.DictReader(StringIO(source)))
    totals = defaultdict(int)
    hours = []
    paid = pending = 0
    for row in rows:
        h = int(row["hours"])
        revenue = int(row["revenue"])
        status = row["status"]
        if h <= 0 or revenue < 0 or status not in ("paid", "pending"):
            raise ValueError("Invalid hours, revenue or status")
        hours.append(h)
        totals[row["category"]] += revenue
        if status == "paid":
            paid += revenue
        else:
            pending += revenue
    if not hours:
        raise ValueError("No jobs to analyze")
    return {
        "jobs": len(rows),
        "hours": sum(hours),
        "median_hours": median(hours),
        "billed": paid + pending,
        "paid": paid,
        "pending": pending,
        "revenue_per_hour": round((paid + pending) / sum(hours), 2),
        "by_category": dict(sorted(totals.items())),
    }

result = analyze(DATA)
for key, value in result.items():
    print(f"{key}: {value}")

assert result["jobs"] == 6
assert result["hours"] == 24
assert result["billed"] == 1190
assert result["paid"] == 860
assert result["pending"] == 330
assert result["revenue_per_hour"] == 49.58
assert result["median_hours"] == 4
assert result["by_category"] == {"audio": 680, "setup": 80, "video": 430}
assert result["paid"] + result["pending"] == result["billed"]
print("9 acceptance checks passed")
