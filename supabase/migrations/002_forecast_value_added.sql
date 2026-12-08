-- =====================================================================
-- Forecast value added (FVA): process key figures + snapshot history
-- =====================================================================
drop view if exists public.v_demand_plan;

-- Key figures of the forecasting process, in the order they are updated
alter table public.demand_plan add column baseline_kg       numeric(14,1) not null default 0;
alter table public.demand_plan add column trials_kg         numeric(14,1) not null default 0;
alter table public.demand_plan add column opportunities_kg  numeric(14,1) not null default 0;
alter table public.demand_plan add column local_sales_kg    numeric(14,1) not null default 0;
comment on column public.demand_plan.stat_forecast_kg is '1. Statistical forecast (system)';
comment on column public.demand_plan.baseline_kg      is '2. Baseline forecast (demand planner cleanses the statistical forecast)';
comment on column public.demand_plan.trials_kg        is '3. Trials – incremental volume added by the product/application team';
comment on column public.demand_plan.opportunities_kg is '4. Open opportunities – incremental weighted pipeline added by key account / BD';
comment on column public.demand_plan.local_sales_kg   is '5. Local sales forecast (full forecast from the local sales team)';
comment on column public.demand_plan.consensus_kg     is '6. Consensus demand agreed in S&OP';

create view public.v_demand_plan with (security_invoker = true) as
select p.*,
       p.baseline_kg + p.trials_kg                                     as baseline_plus_trials_kg,
       p.baseline_kg + p.trials_kg + p.opportunities_kg                as baseline_trials_opps_kg,
       coalesce(p.override_kg, p.consensus_kg)                         as final_forecast_kg,
       coalesce(p.override_kg, p.consensus_kg) * p.price_eur_per_kg    as final_forecast_eur,
       p.actual_kg * p.price_eur_per_kg                                as actual_eur,
       p.prior_year_kg * p.price_eur_per_kg                            as prior_year_eur,
       (p.override_kg is not null)                                     as is_overridden,
       (select count(*) from public.plan_comment c
         where c.plan_id = p.id and c.status = 'Open')                 as open_comments
from public.demand_plan p;

-- What each step forecast for a month, `lag` months before it (history for FVA)
create table public.forecast_snapshot (
  id                bigint generated always as identity primary key,
  product_code      text    not null,
  customer          text    not null,
  country           text    not null,
  target_period     date    not null,
  lag               smallint not null check (lag between 1 and 12),
  snapshot_cycle    text    not null,          -- plan cycle (YYYY-MM) in which the forecast was published
  actual_kg         numeric(14,1) not null,
  stat_forecast_kg  numeric(14,1) not null,
  baseline_kg       numeric(14,1) not null,
  trials_kg         numeric(14,1) not null,
  opportunities_kg  numeric(14,1) not null,
  local_sales_kg    numeric(14,1) not null,
  consensus_kg      numeric(14,1) not null,
  unique (product_code, customer, country, target_period, lag)
);
create index on public.forecast_snapshot (target_period, lag);
alter table public.forecast_snapshot enable row level security;
create policy "read snapshots" on public.forecast_snapshot for select to anon, authenticated using (true);
revoke insert, update, delete on public.forecast_snapshot from anon, authenticated;

-- Series master data (one row per Product x Customer x Country)
create view public.v_series with (security_invoker = true) as
select distinct product_code, product_name, species, product_format, channel, region, country, customer, demand_planner
from public.demand_plan;

-- Long-format FVA view for BI tools: one row per snapshot and process step, with errors
create view public.v_forecast_value_added with (security_invoker = true) as
with s as (
  select f.*, d.product_name, d.species, d.product_format, d.channel, d.region, d.demand_planner
  from public.forecast_snapshot f
  join public.v_series d using (product_code, customer, country)
)
select s.product_code, s.product_name, s.species, s.product_format, s.channel, s.region, s.country, s.customer,
       s.demand_planner, s.target_period, s.lag, s.snapshot_cycle, st.step_no, st.step, s.actual_kg, st.forecast_kg,
       st.forecast_kg - s.actual_kg       as error_kg,
       abs(st.forecast_kg - s.actual_kg)  as abs_error_kg
from s
cross join lateral (values
  (1, 'Statistical forecast', s.stat_forecast_kg),
  (2, 'Baseline forecast',    s.baseline_kg),
  (3, '+ Trials',             s.baseline_kg + s.trials_kg),
  (4, '+ Open opportunities', s.baseline_kg + s.trials_kg + s.opportunities_kg),
  (5, 'Local sales forecast', s.local_sales_kg),
  (6, 'Consensus demand',     s.consensus_kg)
) as st(step_no, step, forecast_kg);
