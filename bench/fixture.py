#!/usr/bin/env python3
"""Writes a small inventory project with one planted bug into the folder given as argv[1]."""
import os, sys, random
d = sys.argv[1]
os.makedirs(d, exist_ok=True)
rnd = random.Random(7)
def w(name, text):
    p = os.path.join(d, name); os.makedirs(os.path.dirname(p) or d, exist_ok=True); open(p, "w").write(text)

w("inventory/items.py", '''"""Item records."""
from dataclasses import dataclass

@dataclass
class Item:
    sku: str
    name: str
    qty: int
    price_cents: int
    category: str = "general"

    def total_cents(self) -> int:
        return self.qty * self.price_cents
''')
w("inventory/loader.py", '''"""Reads items from the CSV in data/."""
import csv
from .items import Item

def load(path):
    items = []
    with open(path, newline="") as f:
        for row in csv.DictReader(f):
            items.append(Item(row["sku"], row["name"], int(row["qty"]), int(row["price_cents"]), row["category"]))
    return items
''')
w("inventory/report.py", '''"""Totals and summaries."""
from collections import defaultdict

def grand_total_cents(items):
    # BUG: skips the last item
    return sum(i.total_cents() for i in items[:-1])

def by_category(items):
    out = defaultdict(int)
    for i in items:
        out[i.category] += i.total_cents()
    return dict(out)

def format_cents(c):
    return f"${c // 100}.{c % 100:02d}"
''')
w("inventory/__init__.py", "")
cats = ["tools", "toys", "food", "books", "garden"]
rows = ["sku,name,qty,price_cents,category"]
for i in range(220):
    rows.append(f"SKU{i:04d},Item number {i} {'x'*rnd.randint(3,18)},{rnd.randint(0,90)},{rnd.randint(99,9999)},{rnd.choice(cats)}")
w("data/items.csv", "\n".join(rows) + "\n")
w("tests/test_report.py", '''import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from inventory.loader import load
from inventory.report import grand_total_cents, by_category, format_cents

ITEMS = load(os.path.join(os.path.dirname(__file__), "..", "data", "items.csv"))

def test_totals():
    expected = sum(i.qty * i.price_cents for i in ITEMS)
    assert grand_total_cents(ITEMS) == expected, (grand_total_cents(ITEMS), expected)

def test_categories_add_up():
    assert sum(by_category(ITEMS).values()) == sum(i.qty * i.price_cents for i in ITEMS)

def test_format():
    assert format_cents(1234) == "$12.34"

if __name__ == "__main__":
    fails = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            try: fn(); print("ok  ", name)
            except AssertionError as e: fails += 1; print("FAIL", name, e)
    sys.exit(1 if fails else 0)
''')
w("README.md", "# inventory\n\nTiny inventory report. Run `python3 tests/test_report.py`.\n")
