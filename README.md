# Seafood Demand Planner: BI dashboard with writeback

A Power BI-style S&OP demand-planning report for a seafood company selling fish products. Planners can **write back** forecast overrides and business comments (such as *Tender pending* or *Customer confirmed*) into a live Postgres database on Supabase.

A second report, **Forecast Value Added** (`app/fva.html`), tracks how each step of the forecasting process changes accuracy and bias over time. You can measure it at any level of aggregation.

![Overview](docs/overview.png)
![Writeback](docs/writeback.png)

<p>
<img src="docs/mobile-overview.png" width="260" alt="Mobile overview">
<img src="docs/mobile-writeback.png" width="260" alt="Mobile writeback">
</p>

## Look and feel

Both reports use a Novonesis-style brand theme, kept in one layer at the end of `app/styles.css`. The products and data are fictional.
- **Colours:** Moss, Algae and Fern greens, Juniper, Aster, Clay and Wheat, with black type on white. Value added runs green, value destroyed runs clay.
- **Type:** Rale Grotesk for headlines and Rale Grotesk Base for body text, used automatically when the fonts are installed on the device. Otherwise the reports fall back to Inter Tight and Inter.
- **Layout:** pill-shaped controls and a minimal layout. On the FVA report, the filters fold away behind a Filters button and the page tabs sit at the top.

## What it shows

| Page | What's on it |
|---|---|
| **Overview** | KPI cards (12-month final forecast, growth vs prior year, forecast accuracy/bias, overrides, open comments), demand trend (actuals, statistical forecast, final forecast, prior year), forecast bridge (statistical → consensus → writeback), cross-filtering region and channel bars, a growth heat-matrix, top customers, latest comments |
| **Forecast writeback** | An Excel-like matrix (Product × Customer × Country by month). Actual months are locked; forecast months are editable. Overridden cells are highlighted and cells with comments are flagged. Also has bulk % adjustment and CSV export |
| **Detail pane** | Statistical, consensus, override and final values, value in EUR, prior year, price; override with reason; categorised comments; per-cell change history |
| **Comments & audit** | Open comments by category, a comment feed (open/resolved) and the full audit trail. Click any item to jump to its cell |
| **Data model** | How the writeback architecture works, for the data team |

The forecast bridge and the detail pane show the full forecasting chain: statistical → baseline → trials → open opportunities → local sales → consensus → writeback.

Slicers: Region, Country, Channel, Species, Format, Product, Customer, Demand planner. You can switch every measure between **kg** and **EUR**.

### Mobile

Below 860px wide, the same app switches to a phone layout that scrolls like an app:
- Compact top bar, with a sticky **Filters** button (showing how many filters are active) and the kg/EUR toggle
- Filters open as a **bottom sheet** with large tap targets
- A **fixed bottom tab bar** for Overview, Writeback, Comments and Model
- Writeback becomes **cards**, one per product, customer and country. Each card has a swipeable strip of months; actuals are greyed, overrides highlighted and comments flagged. Tap a month to open a **full-screen sheet** where you can override, comment and see the history. Cards load 20 at a time ("Show more")
- Wide tables and the growth matrix scroll sideways inside their cards. The page itself never scrolls sideways

## Forecast Value Added (FVA) report

`app/fva.html` is for the planning community and leadership. Open it from the **FVA** button in the demand plan, or the other way round.

![FVA leadership](docs/fva-leadership.png)
![FVA deep-dive](docs/fva-deep-dive.png)

<img src="docs/fva-mobile.png" width="260" alt="FVA on mobile">

**The forecasting process.** Different people update the forecast in sequence, and each version is stored:

| # | Key figure | Owner | Step forecast measured |
|---|---|---|---|
| 1 | Statistical forecast | System model | statistical |
| 2 | Baseline forecast | Demand planner | baseline |
| 3 | Trials | Product / application team | baseline + trials |
| 4 | Open opportunities | Key account / BD | baseline + trials + opportunities |
| 5 | Local sales forecast | Local sales team | local sales |
| 6 | Consensus demand | S&OP meeting | consensus |

**Measures.**
- Accuracy is 1 − WMAPE (Σ\|F−A\| ÷ ΣA).
- **FVA** is the accuracy of a step minus the accuracy of the step before it, in percentage points.
- **Forecast index** is ΣF ÷ ΣA × 100.
- Bias is the index − 100.
- **Forecasts better / worse** is the share of individual forecasts at the selected level and time bucket whose absolute error went down or up compared with the previous step.
- Lag 1, 2 and 3 means the forecast was taken 1, 2 or 3 months before the target month.

**Aggregate and disaggregate dynamically.**
- Choose the level of analysis with a preset: Product · Customer · Country, Product · Country, Product · Region, Product, Species · Region, Species, Channel, Region or Total.
- You can also toggle any combination of dimension chips.
- Forecasts and actuals are summed to that level, and to month or quarter, *before* the errors are taken. Over- and under-forecasts therefore cancel out as you aggregate, and accuracy rises.
- The slicers filter the population independently of the chosen level.

| Page | What's on it |
|---|---|
| **Leadership summary** | KPI cards (consensus accuracy, total FVA, forecast index, the step that added the most value and the step that destroyed the most, accuracy trend); an **accuracy walk** (waterfall) where each step moves accuracy up (blue) or down (red); a "Who adds value?" table showing the share of individual forecasts each step made better or worse; a **step × month heatmap** of when each step helped or hurt; a "How often does each step help?" better-vs-worse chart; trend over time for accuracy, value added, index and bias; an FVA heatmap by region, channel, species, planner and other dimensions |
| **Planner deep-dive** | Accuracy by level of analysis (most detailed → total); accuracy by lag; an expandable drill-down tree with a hierarchy you choose (e.g. Region › Channel › Species › Product); the series where a chosen step added or destroyed the most value |
| **Method** | Process steps, definitions and data sources |

**Cross-filtering, as in Power BI.** Click almost anything to focus every other visual on it. A yellow cross-filter bar shows what is selected. Click the same item again, press **Esc**, or use **Clear** to undo.
- **Rows** in the drill-down, the "Value added by" heatmap and the value-driver tables filter all other charts and KPIs to that region, channel, product or series. The visual you clicked keeps its rows and highlights the selection.
- **A month** (a column header in the step × month table, or a click on the trend chart) filters everything else to that period and shades it on the trend chart.
- **A step** (a waterfall bar, a step-table row, a "How often" bar, or a heatmap cell) highlights that step everywhere and opens it in the value-driver list.
- **A cell** in the step × month table selects that step and month together.
- On the deep-dive page, clicking a level on the level chart switches the error level, and clicking a lag bar switches the lag.

**The storyline in the sample data.** Every step improves the forecast in some places and periods and worsens it in others:

| Step | Adds value | Destroys value |
|---|---|---|
| Baseline | EMEA and APAC planners correct the model; longer lags | LATAM (and partly NA) planners chase last month's noise (−6 pp in LATAM) |
| Trials | APAC and EMEA, where planned trials usually happen | LATAM and NA, where trial sizes are inflated and many trials don't happen |
| Opportunities | APAC (calibrated CRM probabilities); NA and LATAM after the pipeline review in Jul 2026 | NA and LATAM before the review, when the full unweighted pipeline was loaded |
| Local sales | EMEA and NA customer insight (+6.8 pp in EMEA) | LATAM and APAC optimism; at lag 3 and at aggregated levels, where bias dominates |
| Consensus | Removes most of the sales optimism (+4.5 pp in LATAM) | Feb–Mar 2026, when a top-down push to close the budget gap made the forecast worse |

At the most detailed level and lag 1, total FVA is +3.8 pp. At Region level, local sales optimism makes total FVA negative.

## Sample data (fictional)

`data/demand_plan.csv`: **3,000 rows**, produced by `scripts/generate_data.py` (seeded, so it can be reproduced).

- **Grain:** Product × Customer × Country × Month, 167 series
- **Horizon:** 6 months of actuals (May–Oct 2026) + 12 months of forecast (Nov 2026–Oct 2027). One new-product launch has only forecast months.
- **24 seafood products** across 11 species: salmon, cod, pollock, shrimp, tuna, mackerel, herring, trout, pangasius, haddock and mixed seafood
- **6 formats:** Fresh, Frozen, Smoked, Chilled, Canned, Salted
- **6 sales channels:** Retail, Foodservice, Wholesale, Food Processing, QSR (quick-service restaurants), E-commerce
- **4 regions, 19 countries**, with region-level pricing, channel growth trends and seafood seasonality: smoked salmon peaks at Christmas, cod and bacalao at Christmas and Lent/Easter, herring at Midsummer and Christmas, shrimp in summer (offset in the southern hemisphere), and pollock comfort food in winter
- **Writeback comment categories:** Tender pending, Customer confirmed, New business, Lost business, Price change, Promotion / campaign, Supply constraint, Catch / quota, Regulatory, Phasing / timing, Other
- **Measures:** `actual_kg`, `stat_forecast_kg`, `baseline_kg`, `trials_kg`, `opportunities_kg`, `local_sales_kg`, `consensus_kg`, `override_kg` (the writeback), `prior_year_kg`, `price_eur_per_kg`

`data/forecast_snapshot.csv`: **5,976 rows** of forecast history for the FVA report (166 series × 12 closed months, Nov 2025–Oct 2026 × lags 1–3). Each row holds the actual and all six key figures as they were published in that cycle.

All customer and product names are made up.

## Backend (Supabase)

Schema: `supabase/migrations/001_seafood_schema.sql` and `002_forecast_value_added.sql`

```
demand_plan   – fact table (3,000 rows: product, species, format, channel, customer, country, month); final forecast = coalesce(override_kg, consensus_kg)
plan_comment  – categorised comments per plan cell (Open / Resolved)
plan_audit    – append-only log of every override, bulk change, comment and resolution
v_demand_plan – reporting view with EUR measures, for Power BI / Excel / SQL users
forecast_snapshot        – forecast history: one row per series × target month × lag, with actuals and all six key figures
v_forecast_value_added   – long format (one row per step) with forecast, error and absolute error, ready for FVA in Power BI
```

**Security model:** row-level security makes the tables **read-only** for the API. Every write goes through validated `SECURITY DEFINER` functions:

| Function | Behaviour |
|---|---|
| `writeback_forecast(id, kg, user, expected_version, note)` | Rejects locked actual periods and out-of-range values. Uses **optimistic concurrency**, so two planners editing the same cell get a conflict instead of overwriting each other |
| `writeback_bulk_pct(ids[], pct, user, note)` | Applies a % change to many cells in one transaction |
| `add_plan_comment(id, category, body, user)` | Adds a comment and an audit entry |
| `resolve_plan_comment(comment_id, user)` | Closes a comment |

The client polls `plan_audit` every 15 seconds, so one planner's changes appear for everyone else viewing the report.

> **Demo vs production:** in the demo the user is picked from the "Signed in as" menu. For production, turn on Supabase Auth (Azure AD / SSO), take the user from `auth.uid()` inside the functions, and grant `EXECUTE` to `authenticated` only.

## Run it

No build step; it's a static site (ECharts is bundled in `app/vendor`).

```bash
cd app
python3 -m http.server 8080
# open http://localhost:8080
```

Connection settings are in `app/config.js`. The publishable key is safe to ship to browsers because RLS only allows reads.

## Connect Power BI / Excel to the same data

Use the Postgres connector with the Supabase connection string (Project settings → Database) and read `public.v_demand_plan` (plan) and `public.v_forecast_value_added` (FVA). Writebacks from this app appear on the next refresh.
