create table if not exists public.market_week (
  symbol text not null,
  week_ending date not null,
  adjusted_close double precision not null check (adjusted_close > 0),
  volume double precision not null check (volume > 0),
  primary key (symbol, week_ending)
);

create table if not exists public.market_forecast (
  symbol text not null,
  as_of date not null,
  target_week date not null,
  model_version text not null,
  return_pct double precision not null,
  issued_at timestamptz not null,
  primary key (symbol, target_week, model_version),
  foreign key (symbol, as_of) references public.market_week (symbol, week_ending),
  check (target_week > as_of)
);

create table if not exists public.market_state (
  symbol text primary key,
  fetched_at timestamptz not null,
  quote_date date not null,
  reported_close double precision not null check (reported_close > 0)
);

create table if not exists public.market_request (
  symbol text primary key,
  attempted_at timestamptz not null
);

create table if not exists public.market_quota (
  day date primary key,
  used integer not null check (used >= 0)
);

create or replace function public.market_claim(p_symbol text, p_metered boolean)
returns text
language plpgsql
set search_path = ''
as $$
declare
  attempts integer;
  today date := (now() at time zone 'UTC')::date;
begin
  perform pg_advisory_xact_lock(hashtext(p_symbol)::bigint);
  if exists (
    select 1 from public.market_request
    where symbol = p_symbol and attempted_at > now() - interval '20 minutes'
  ) then
    return 'cooldown';
  end if;
  if p_metered then
    insert into public.market_quota(day, used) values (today, 1)
    on conflict (day) do update set used = public.market_quota.used + 1
    where public.market_quota.used < 20
    returning used into attempts;
    if attempts is null then
      return 'quota';
    end if;
  end if;
  insert into public.market_request(symbol, attempted_at) values (p_symbol, now())
  on conflict (symbol) do update set attempted_at = excluded.attempted_at;
  return 'claimed';
end;
$$;

create or replace function public.market_store(
  p_symbol text, p_rows jsonb, p_quote_date date, p_reported_close double precision,
  p_fetched_at timestamptz, p_forecast jsonb
)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext(p_symbol)::bigint);
  if exists (select 1 from public.market_state where symbol = p_symbol and fetched_at > p_fetched_at) then
    return;
  end if;

  insert into public.market_week (symbol, week_ending, adjusted_close, volume)
  select p_symbol, r.week_ending, r.adjusted_close, r.volume
  from jsonb_to_recordset(p_rows) as r(week_ending date, adjusted_close double precision, volume double precision)
  on conflict (symbol, week_ending) do update
  set adjusted_close = excluded.adjusted_close, volume = excluded.volume;

  if p_forecast is not null then
    insert into public.market_forecast (symbol, as_of, target_week, model_version, return_pct, issued_at)
    values (
      p_symbol, (p_forecast->>'as_of')::date, (p_forecast->>'target_week')::date,
      p_forecast->>'model_version', (p_forecast->>'return_pct')::double precision, p_fetched_at
    )
    on conflict (symbol, target_week, model_version) do nothing;
  end if;

  insert into public.market_state values (p_symbol, p_fetched_at, p_quote_date, p_reported_close)
  on conflict (symbol) do update set fetched_at = excluded.fetched_at,
    quote_date = excluded.quote_date, reported_close = excluded.reported_close;
end;
$$;

alter table public.market_week enable row level security;
alter table public.market_forecast enable row level security;
alter table public.market_state enable row level security;
alter table public.market_request enable row level security;
alter table public.market_quota enable row level security;

revoke all on public.market_week, public.market_forecast, public.market_state,
  public.market_request, public.market_quota from anon, authenticated;
grant select, insert, update on public.market_week, public.market_forecast, public.market_state,
  public.market_request, public.market_quota to service_role;
revoke all on function public.market_claim(text, boolean),
  public.market_store(text, jsonb, date, double precision, timestamptz, jsonb)
from public, anon, authenticated;
grant execute on function public.market_claim(text, boolean),
  public.market_store(text, jsonb, date, double precision, timestamptz, jsonb)
to service_role;

create table if not exists public.market_search (
  term text primary key,
  matches jsonb not null,
  fetched_at timestamptz not null default now()
);
alter table public.market_search enable row level security;
revoke all on public.market_search from anon, authenticated;
grant select, insert, update on public.market_search to service_role;
