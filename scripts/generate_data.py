"""Generate a realistic seafood demand plan with a multi-step forecasting process (fictional sample data).

Key figures, in the order different people update the forecast:
  1. Statistical forecast      – system model (stat_forecast_kg)
  2. Baseline forecast         – demand planner cleanses the stat (baseline_kg)
  3. Trials                    – application / product team adds trial volumes (trials_kg, incremental)
  4. Open opportunities        – key account / BD adds weighted pipeline (opportunities_kg, incremental)
  5. Local sales forecast      – local sales team's full forecast (local_sales_kg)
  6. Consensus demand          – agreed in the S&OP meeting (consensus_kg)

Outputs
  data/demand_plan.csv        3,000 rows  Product x Customer x Country x Month (May 2026 - Oct 2027)
                                          actual months carry the lag-1 snapshot of every key figure
  data/forecast_snapshot.csv  ~6,000 rows Product x Customer x Country x Target month (Nov 2025 - Oct 2026)
                                          x Lag (1, 2, 3 months) – history used for forecast value added (FVA)
  data/seed_comments.json     planner comments + overrides for the writeback app
"""
import csv, json, math, random, datetime as dt, os

random.seed(7)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def month(y, m):
    return dt.date(y + (m - 1) // 12, (m - 1) % 12 + 1, 1)


SIM_MONTHS = [month(2025, m) for m in range(5, 5 + 30)]          # May 2025 .. Oct 2027
HIST_MONTHS = [month(2025, m) for m in range(11, 11 + 12)]       # Nov 2025 .. Oct 2026 (FVA history)
ACT_MONTHS = [month(2026, m) for m in range(5, 11)]              # May .. Oct 2026 (actuals in plan)
FC_MONTHS = [month(2026, m) for m in range(11, 23)]              # Nov 2026 .. Oct 2027
PLAN_MONTHS = ACT_MONTHS + FC_MONTHS
CYCLE = dt.date(2026, 11, 1)                                     # current plan cycle
LAGS = (1, 2, 3)
BIAS_PROGRAM_START = dt.date(2026, 6, 1)                         # sales forecast-bias initiative (cycle)
PIPELINE_REVIEW_START = dt.date(2026, 7, 1)                      # BD starts weighting the pipeline (cycle)
TOPDOWN_PUSH = {dt.date(2026, 1, 1): 0.14, dt.date(2026, 2, 1): 0.11}  # S&OP pushes forecast to close budget gap (cycle)

# ---- Products: code, name, species, format, list price EUR/kg, channels served
PRODUCTS = [
    ("FSH-1010", "Atlantic Salmon Fillet Skin-on",   "Salmon",    "Fresh",  13.80, ["Retail", "Foodservice", "Wholesale"]),
    ("FSH-1020", "Atlantic Salmon Portions 125g",    "Salmon",    "Frozen", 15.20, ["Retail", "E-commerce"]),
    ("FSH-1030", "Cold-Smoked Salmon Sliced 200g",   "Salmon",    "Smoked", 29.50, ["Retail", "E-commerce", "Foodservice"]),
    ("FSH-1040", "Hot-Smoked Salmon Flakes",         "Salmon",    "Smoked", 24.00, ["Food Processing", "Foodservice"]),
    ("FSH-1110", "Atlantic Cod Loins",               "Cod",       "Frozen", 12.40, ["Foodservice", "Retail"]),
    ("FSH-1120", "Cod Fillet Fresh",                 "Cod",       "Fresh",  14.60, ["Retail", "Foodservice"]),
    ("FSH-1130", "Salted Cod (Bacalao)",             "Cod",       "Salted", 11.20, ["Retail", "Wholesale"]),
    ("FSH-1210", "Alaska Pollock Fillet Blocks",     "Pollock",   "Frozen",  4.30, ["Food Processing", "QSR"]),
    ("FSH-1220", "Breaded Fish Fingers 450g",        "Pollock",   "Frozen",  6.10, ["Retail", "Foodservice"]),
    ("FSH-1230", "Battered Fish Portions QSR",       "Pollock",   "Frozen",  5.40, ["QSR"]),
    ("FSH-1310", "Cooked & Peeled Shrimp 90/120",    "Shrimp",    "Frozen", 12.90, ["Retail", "Food Processing"]),
    ("FSH-1320", "Raw Tiger Prawns 16/20",           "Shrimp",    "Frozen", 17.50, ["Foodservice", "Wholesale", "E-commerce"]),
    ("FSH-1330", "Cold-Water Prawns in Brine",       "Shrimp",    "Chilled",14.20, ["Retail"]),
    ("FSH-1410", "Yellowfin Tuna Loins Sashimi",     "Tuna",      "Frozen", 18.90, ["Foodservice", "Wholesale"]),
    ("FSH-1420", "Tuna Chunks in Olive Oil 160g",    "Tuna",      "Canned",  8.40, ["Retail", "E-commerce"]),
    ("FSH-1510", "Mackerel Fillets Smoked Peppered", "Mackerel",  "Smoked",  9.60, ["Retail"]),
    ("FSH-1520", "Whole Mackerel Frozen",            "Mackerel",  "Frozen",  2.90, ["Wholesale", "Food Processing"]),
    ("FSH-1610", "Marinated Herring Fillets",        "Herring",   "Chilled", 6.20, ["Retail"]),
    ("FSH-1620", "Herring Fillets Frozen",           "Herring",   "Frozen",  3.10, ["Food Processing", "Wholesale"]),
    ("FSH-1710", "Rainbow Trout Fillet",             "Trout",     "Fresh",  11.40, ["Retail", "Foodservice"]),
    ("FSH-1810", "Pangasius Fillets IQF",            "Pangasius", "Frozen",  3.60, ["Foodservice", "Wholesale", "QSR"]),
    ("FSH-1910", "Haddock Fillet Smoked",            "Haddock",   "Smoked", 13.10, ["Retail", "Foodservice"]),
    ("FSH-2010", "Seafood Mix Paella",               "Mixed",     "Frozen",  9.80, ["Retail", "Foodservice"]),
    ("FSH-2110", "Fish Cakes Salmon & Dill",         "Mixed",     "Chilled", 8.90, ["Retail", "E-commerce"]),
]
LAUNCH = ("FSH-2210", "Plant-Fed Salmon Poke Cubes", "Salmon", "Fresh", 21.50, ["Retail"])

REGIONS = {
    "EMEA":          {"planner": "Sofie Jensen",  "countries": {"Germany": 1.2, "France": 1.1, "Norway": 0.7, "Netherlands": 0.8, "Spain": 1.2, "Poland": 0.8, "United Kingdom": 1.1, "Italy": 0.9}},
    "North America": {"planner": "Marcus Reed",   "countries": {"United States": 2.4, "Canada": 0.8, "Mexico": 0.6}},
    "LATAM":         {"planner": "Camila Torres", "countries": {"Brazil": 1.4, "Chile": 0.7, "Argentina": 0.5}},
    "APAC":          {"planner": "Wei Zhang",     "countries": {"China": 1.8, "Japan": 1.4, "South Korea": 0.8, "Singapore": 0.5, "Australia": 0.7}},
}
REGION_PRICE = {"EMEA": 1.05, "North America": 1.08, "LATAM": 0.93, "APAC": 1.02}
# Process behaviour per region: planner skill at cleansing the stat, sales customer insight, sales optimism
# Each step can improve OR worsen the forecast, depending on region, lag and time:
PLANNER_SKILL = {"EMEA": 0.55, "North America": 0.35, "LATAM": 0.10, "APAC": 0.45}   # pull stat toward true baseline
PLANNER_CHASE = {"EMEA": 0.05, "North America": 0.30, "LATAM": 0.75, "APAC": 0.15}   # over-react to last month's noise
TRIAL_REALISE = {"EMEA": 0.75, "North America": 0.55, "LATAM": 0.40, "APAC": 0.92}   # share of planned trials that happen
TRIAL_INFLATE = {"EMEA": 1.10, "North America": 1.35, "LATAM": 1.50, "APAC": 1.00}   # trial size stated vs planned
PIPELINE_WEIGHTED = {"EMEA": True, "North America": False, "LATAM": False, "APAC": True}  # before the pipeline review
SALES_INSIGHT = {"EMEA": 0.40, "North America": 0.32, "LATAM": 0.10, "APAC": 0.06}
SALES_OPTIMISM = {"EMEA": 0.03, "North America": 0.07, "LATAM": 0.18, "APAC": 0.12}

CUSTOMERS = {
    "Retail":          ["NorthMart Supermarkets", "FreshWay Grocers", "Baltic Retail Group", "Coastline Foods Retail", "ValuePlus Discount"],
    "Foodservice":     ["Harbour Catering Co.", "Sea Table Restaurants", "Metro Hospitality Group", "Galley Contract Catering"],
    "Wholesale":       ["Blue Dock Wholesale", "Atlantic Fish Traders", "Pier 9 Distribution"],
    "Food Processing": ["ReadyMeal Kitchens", "Ocean Deli Manufacturing", "SushiPro Prep"],
    "QSR":             ["FishBite Restaurants", "QuickCatch Fast Food"],
    "E-commerce":      ["CrateFresh Online", "SeaBox Meal Kits"],
}
CH_BASE = {"Retail": 7000, "Foodservice": 4200, "Wholesale": 9000, "Food Processing": 11000, "QSR": 8000, "E-commerce": 1600}
CH_GROWTH = {"Retail": 0.03, "Foodservice": 0.04, "Wholesale": 0.01, "Food Processing": 0.03, "QSR": 0.05, "E-commerce": 0.14}


def season(species, fmt, m, region):
    south = region == "LATAM"
    s = 1.0
    if fmt == "Smoked" and species == "Salmon":
        s += {12: 0.85, 11: 0.25, 1: -0.15, 4: 0.12}.get(m, 0)
    elif species == "Cod" or fmt == "Salted":
        s += {12: 0.30, 3: 0.35, 4: 0.30, 2: 0.10}.get(m, 0)
    elif species == "Shrimp":
        s += 0.22 * math.cos((m - (1 if south else 7)) / 12 * 2 * math.pi) + (0.25 if m == 12 else 0)
    elif species == "Herring":
        s += {6: 0.55, 12: 0.45, 4: 0.15}.get(m, 0)
    elif species == "Mackerel":
        s += 0.18 * math.cos((m - 9) / 12 * 2 * math.pi)
    elif species == "Tuna" and fmt == "Canned":
        s += {1: 0.12, 9: 0.08}.get(m, 0)
    elif species == "Pollock":
        s += 0.10 * math.cos((m - 1) / 12 * 2 * math.pi)
    else:
        s += 0.06 * math.cos((m - 12) / 12 * 2 * math.pi)
    return max(0.4, s)


def midx(d):
    return (d.year - 2026) * 12 + d.month - 1


def months_between(a, b):
    return (b.year - a.year) * 12 + b.month - a.month


class Series:
    """One Product x Customer x Country demand stream with its forecasting process."""

    def __init__(self, region, country, cweight, product, customer, channel, launch=False):
        self.region, self.country, self.product, self.customer, self.channel = region, country, product, customer, channel
        code, name, species, fmt, price, _ = product
        self.species, self.fmt = species, fmt
        self.launch = launch
        self.base = CH_BASE[channel] * cweight * random.uniform(0.35, 1.6)
        self.growth = CH_GROWTH[channel] + random.uniform(-0.05, 0.05)
        self.price = round(price * REGION_PRICE[region] * random.uniform(0.92, 1.08), 2)
        self.noise = random.uniform(0.18, 0.36) + (0.08 if fmt == "Fresh" else 0)
        self.stat_bias = random.uniform(-0.05, 0.06)
        self.season_damp = random.uniform(0.25, 0.55)      # stat under-reacts to seasonality
        self.lumpy = channel in ("Wholesale", "Food Processing") and random.random() < 0.35
        self.skill = min(0.9, max(0.0, PLANNER_SKILL[region] + random.uniform(-0.15, 0.15)))
        self.insight = max(0.0, SALES_INSIGHT[region] + random.uniform(-0.1, 0.1))
        self.optimism = SALES_OPTIMISM[region] + random.uniform(-0.03, 0.05)
        self.chase = max(0.0, PLANNER_CHASE[region] + random.uniform(-0.1, 0.1))
        # demand drivers per month
        self.true, self.shock, self.trial_real, self.trial_plan, self.opp_real, self.opp_plan = {}, {}, {}, {}, {}, {}
        has_trials = random.random() < 0.40
        has_opps = random.random() < 0.40
        opp_start = random.choice(SIM_MONTHS[4:])
        opp_value = self.base * random.uniform(0.15, 0.45)
        opp_prob = random.uniform(0.35, 0.9)                # probability stated in CRM
        calib = 1.0 if PIPELINE_WEIGHTED[region] else 0.6   # how honest the CRM probabilities are
        opp_won = random.random() < opp_prob * calib
        self.opp_value, self.opp_prob = opp_value, opp_prob
        for d in SIM_MONTHS:
            t = midx(d)
            trend = (1 + self.growth) ** (t / 12)
            if launch:
                trend *= 1 / (1 + math.exp(-(t - 15) / 1.6)) * 1.4
            self.true[d] = self.base * trend * season(species, fmt, d.month, region)
            sh = random.gauss(0, self.noise)
            if self.lumpy and random.random() < 0.25:
                sh += random.choice([-0.45, 0.4])
            self.shock[d] = sh
            # trials: planned trial volumes, some do not happen, some volumes differ
            planned = has_trials and random.random() < 0.35
            tv = self.base * random.uniform(0.08, 0.25) if planned else 0.0
            self.trial_plan[d] = tv
            happens = random.random() < TRIAL_REALISE[region]
            self.trial_real[d] = tv * random.uniform(0.8, 1.1) if planned and happens else 0.0
            # opportunities: weighted pipeline from start month, realised only if won
            active = has_opps and d >= opp_start
            self.opp_plan[d] = 1.0 if active else 0.0   # scaled to value in key_figures
            self.opp_real[d] = opp_value * random.uniform(0.8, 1.1) if active and opp_won else 0.0

    def actual(self, d):
        return max(0.0, self.true[d] * (1 + self.shock[d]) + self.trial_real[d] + self.opp_real[d])

    def key_figures(self, target, lag):
        """Forecast for `target` as published `lag` months earlier, for each step of the process."""
        lf = 1 + 0.3 * (min(lag, 6) - 1)                   # errors grow with lag
        info = max(0.0, 1 - 0.3 * (lag - 1))                # customer insight fades with lag
        D = self.true[target]
        seas = season(self.species, self.fmt, target.month, self.region)
        flat = D / seas
        # 1) statistical: model error + bias + damped seasonality
        stat = (flat * (1 + (seas - 1) * (1 - self.season_damp))) * (1 + self.stat_bias + random.gauss(0, 0.12 * lf))
        # 2) baseline: planner pulls stat toward true baseline demand (skill), occasional fat-finger adjustment
        cycle = month(target.year, target.month - lag)
        last = month(cycle.year, cycle.month - 1)            # last closed month when the forecast was made
        base = stat + self.skill * (D - stat) + random.gauss(0, 0.025) * D
        base += self.chase * self.shock.get(last, 0.0) * D   # chasing last month's noise destroys value
        if random.random() < 0.06:
            base *= random.choice([0.85, 1.15])
        # 3) trials (incremental): application team's plan, optimistic and noisier at long lags
        trials = self.trial_plan[target] * TRIAL_INFLATE[self.region] * random.uniform(0.9, 1.1) * (1 if lag <= 2 else random.uniform(0.8, 1.3))
        # 4) open opportunities (incremental): weighted pipeline
        weighted = PIPELINE_WEIGHTED[self.region] or cycle >= PIPELINE_REVIEW_START
        opps = self.opp_plan[target] * self.opp_value * (self.opp_prob if weighted else 1.0) * random.uniform(0.9, 1.1)
        f4 = base + trials + opps
        # 5) local sales: customer insight on the shock, plus optimism (halved after the bias initiative)
        opt = self.optimism * (0.35 if cycle >= BIAS_PROGRAM_START else 1.0)
        local = f4 + self.insight * info * self.shock[target] * D + opt * f4 + random.gauss(0, 0.06 * lf) * f4
        # 6) consensus: S&OP removes most of the optimism and nudges toward realised trial/opportunity knowledge
        knowledge = 0.25 * info * ((self.trial_real[target] - trials) + (self.opp_real[target] - opps))
        cons = local - 0.7 * opt * f4 + knowledge + random.gauss(0, 0.012) * f4
        cons *= 1 + TOPDOWN_PUSH.get(cycle, 0.0)            # top-down push to close the budget gap
        r = lambda v: round(max(0.0, v), 1)
        return {"stat_forecast_kg": r(stat), "baseline_kg": r(base), "trials_kg": r(trials), "opportunities_kg": r(opps),
                "local_sales_kg": r(local), "consensus_kg": r(cons)}

    def dims(self):
        code, name, species, fmt, _, _ = self.product
        return {"product_code": code, "product_name": name, "species": species, "product_format": fmt,
                "channel": self.channel, "region": self.region, "country": self.country, "customer": self.customer,
                "demand_planner": REGIONS[self.region]["planner"]}


def main():
    combos, series = set(), []
    region_w = {"EMEA": 0.42, "North America": 0.22, "LATAM": 0.12, "APAC": 0.24}
    while len(series) < 166:
        region = random.choices(list(region_w), weights=region_w.values())[0]
        countries = REGIONS[region]["countries"]
        country = random.choices(list(countries), weights=countries.values())[0]
        prod = random.choice(PRODUCTS)
        channel = random.choice(prod[5])
        customer = random.choice(CUSTOMERS[channel])
        key = (prod[0], customer, country)
        if key in combos:
            continue
        combos.add(key)
        series.append(Series(region, country, countries[country], prod, customer, channel))
    launch = Series("EMEA", "Germany", 1.2, LAUNCH, "NorthMart Supermarkets", "Retail", launch=True)

    plan, snaps = [], []
    for s in series + [launch]:
        for d in PLAN_MONTHS:
            if s.launch and d < FC_MONTHS[0]:
                continue
            is_act = d in ACT_MONTHS
            kf = s.key_figures(d, 1 if is_act else months_between(CYCLE, d) + 1)
            py_d = month(d.year - 1, d.month)
            row = {"plan_cycle": "2026-11", **s.dims(), "period": d.isoformat(),
                   "period_type": "Actual" if is_act else "Forecast",
                   "actual_kg": round(s.actual(d), 1) if is_act else None, **kf,
                   "prior_year_kg": 0.0 if s.launch else round(s.actual(py_d), 1),
                   "price_eur_per_kg": s.price}
            plan.append(row)
            if is_act:  # keep lag-1 values identical in both tables
                s.__dict__.setdefault("lag1", {})[d] = kf
        if s.launch:
            continue
        for d in HIST_MONTHS:
            for lag in LAGS:
                kf = s.lag1[d] if (lag == 1 and d in ACT_MONTHS) else s.key_figures(d, lag)
                snaps.append({"product_code": s.product[0], "customer": s.customer, "country": s.country,
                              "target_period": d.isoformat(), "lag": lag,
                              "snapshot_cycle": month(d.year, d.month - lag).isoformat()[:7],
                              "actual_kg": round(s.actual(d), 1), **kf})

    plan.sort(key=lambda r: (r["region"], r["country"], r["channel"], r["product_code"], r["customer"], r["period"]))
    assert len(plan) == 3000, len(plan)
    os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
    for name, rows in (("demand_plan.csv", plan), ("forecast_snapshot.csv", snaps)):
        with open(os.path.join(ROOT, "data", name), "w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
            w.writeheader()
            w.writerows(rows)

    # Seed comments: business context a demand planner would add
    templates = [
        ("Tender pending", "{c} running a private-label tender for 2027 – award expected end of {m}. Volume included at 50% probability."),
        ("Tender pending", "Annual seafood tender at {c} submitted; decision pending. Upside if we win the frozen range."),
        ("Customer confirmed", "{c} confirmed volumes in writing (PO received) for {m}."),
        ("Customer confirmed", "Call with {c} buyer – Christmas/Easter programme confirmed, weekly call-offs as forecasted."),
        ("New business", "{c} listing our range in 40 new stores from {m}."),
        ("Lost business", "{c} moving part of the volume to a competitor from {m}, reduced by ~30%."),
        ("Price change", "Price increase of 6% effective {m} due to higher raw material cost; customer may pre-buy."),
        ("Promotion / campaign", "{c} running a 2-for-1 promotion in {m}, extra volume for pipeline fill."),
        ("Supply constraint", "Harvest volumes low in {m} – allocation may apply. Check with supply planning."),
        ("Catch / quota", "Quota cut announced for next season; raw material availability at risk around {m}."),
        ("Regulatory", "Import health certificate renewal pending; risk of shipment hold in {m}."),
        ("Phasing / timing", "Customer shifted delivery from {m} to the following month due to cold-store move."),
    ]
    fc = [r for r in plan if r["period_type"] == "Forecast"]
    random.shuffle(fc)
    comments, overrides = [], []
    for r in fc[:48]:
        cat, tpl = random.choice(templates)
        m = dt.date.fromisoformat(r["period"]).strftime("%b %Y")
        comments.append({"key": [r["product_code"], r["customer"], r["country"], r["period"]],
                         "category": cat, "body": tpl.format(c=r["customer"], m=m),
                         "author": REGIONS[r["region"]]["planner"],
                         "status": "Resolved" if random.random() < 0.25 else "Open"})
    factors = {"Tender pending": 1.25, "New business": 1.4, "Lost business": 0.7, "Promotion / campaign": 1.3,
               "Customer confirmed": 1.05, "Supply constraint": 0.85, "Catch / quota": 0.8}
    for cm, r in zip(comments, fc[:48]):
        if cm["category"] in factors and random.random() < 0.7:
            overrides.append({"key": cm["key"], "override_kg": round(r["consensus_kg"] * factors[cm["category"]], 1),
                              "author": cm["author"], "note": cm["category"]})
    with open(os.path.join(ROOT, "data", "seed_comments.json"), "w", encoding="utf-8") as f:
        json.dump({"comments": comments, "overrides": overrides}, f, indent=1, ensure_ascii=False)
    print(len(plan), "plan rows;", len(snaps), "snapshot rows;", len(comments), "comments;", len(overrides), "overrides")


if __name__ == "__main__":
    main()
