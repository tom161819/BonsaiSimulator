-- Bonsai simulátor: počítadlo návštěvnosti a přehled pro správce.
-- Skript jde spustit v SQL Editoru (jednou, celý najednou); nic z dosavadních tabulek nemění.
--
-- Co se ukládá: den, druh události (návštěva / vstup do hry / zasazené semínko), jazyk rozhraní, typ zařízení,
-- doména, ze které návštěvník přišel, u semínka druh stromu, a jestli byl přihlášený.
-- Co se NEUKLÁDÁ: IP adresa, prohlížeč, e-mail ani žádný trvalý identifikátor. „Návštěvník dne“ je otisk
-- (hash) z IP adresy, prohlížeče, data a tajné soli, která je jen v databázi – druhý den vyjde jiný otisk,
-- takže podle něj nejde nikoho sledovat mezi dny. Hra k tomu nepoužívá cookies ani úložiště prohlížeče.
--
-- Správce se nastavuje řádkem na konci souboru (zvlášť, po spuštění skriptu).

-- ---------------------------------------------------------------- tabulky

create table if not exists public.game_admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);

create table if not exists public.game_stats_salt (
  id boolean primary key default true check (id),
  salt text not null default encode(extensions.gen_random_bytes(24), 'hex')
);
insert into public.game_stats_salt default values on conflict do nothing;

create table if not exists public.game_events (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  day date not null default (now() at time zone 'Europe/Prague')::date,
  kind text not null check (kind in ('visit', 'play', 'plant')),
  lang text,
  device text check (device in ('mobile', 'tablet', 'desktop')),
  ref text,
  species text,
  visitor text not null,
  signed_in boolean not null default false
);
create index if not exists game_events_day_kind on public.game_events (day, kind);

-- nikdo nečte ani nezapisuje přímo: zápis jen funkcí game_track, čtení jen funkcí game_stats (správce)
alter table public.game_admins enable row level security;
alter table public.game_stats_salt enable row level security;
alter table public.game_events enable row level security;
revoke all on public.game_admins, public.game_stats_salt, public.game_events from anon, authenticated;

-- ---------------------------------------------------------------- zápis události (volá hra)

create or replace function public.game_track(p_kind text, p_lang text default null, p_device text default null,
                                             p_ref text default null, p_species text default null)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  h json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  ua text := coalesce(h ->> 'user-agent', '');
  ip text := split_part(coalesce(h ->> 'x-forwarded-for', h ->> 'cf-connecting-ip', ''), ',', 1);
  today date := (now() at time zone 'Europe/Prague')::date;
  vis text;
begin
  if p_kind not in ('visit', 'play', 'plant') then return; end if;
  -- roboti a automatické prohlížeče se nepočítají
  if ua = '' or ua ~* '(bot|crawl|spider|slurp|headless|lighthouse|preview|monitor|curl|wget|python|scrapy)' then return; end if;
  select encode(extensions.digest(ip || '|' || ua || '|' || today::text || '|' || s.salt, 'sha256'), 'hex')
    into vis from public.game_stats_salt s;
  vis := left(coalesce(vis, 'x'), 24);
  -- pojistka proti zahlcení: jeden návštěvník nejvýš 200 událostí za den
  if (select count(*) from public.game_events e where e.day = today and e.visitor = vis) >= 200 then return; end if;
  insert into public.game_events (day, kind, lang, device, ref, species, visitor, signed_in)
  values (today, p_kind,
          nullif(left(regexp_replace(coalesce(p_lang, ''), '[^a-zA-Z-]', '', 'g'), 8), ''),
          case when p_device in ('mobile', 'tablet', 'desktop') then p_device end,
          nullif(left(regexp_replace(lower(coalesce(p_ref, '')), '[^a-z0-9.-]', '', 'g'), 80), ''),
          nullif(left(regexp_replace(coalesce(p_species, ''), '[^a-zA-Z_-]', '', 'g'), 24), ''),
          vis, (select auth.uid()) is not null);
end;
$$;

-- ---------------------------------------------------------------- přehled (jen správce)

create or replace function public.game_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.game_admins a where a.user_id = (select auth.uid()));
$$;

create or replace function public.game_stats(p_days int default 30) returns json
language plpgsql stable security definer set search_path = '' as $$
declare
  n int := least(greatest(coalesce(p_days, 30), 7), 365);
  today date := (now() at time zone 'Europe/Prague')::date;
  since date := today - (n - 1);
  res json;
begin
  if not exists (select 1 from public.game_admins a where a.user_id = (select auth.uid())) then
    raise exception 'Přehled je jen pro správce.' using errcode = '42501';
  end if;
  select json_build_object(
    'days', n,
    'today', today,
    'daily', (
      select coalesce(json_agg(json_build_object('day', d.day, 'visits', coalesce(v.visits, 0), 'visitors', coalesce(v.visitors, 0),
                                                 'plays', coalesce(v.plays, 0), 'plants', coalesce(v.plants, 0), 'accounts', coalesce(a.n, 0)) order by d.day), '[]'::json)
      from (select generate_series(since, today, interval '1 day')::date as day) d
      left join (
        select e.day, count(*) filter (where e.kind = 'visit') as visits, count(distinct e.visitor) as visitors,
               count(*) filter (where e.kind = 'play') as plays, count(*) filter (where e.kind = 'plant') as plants
        from public.game_events e where e.day >= since group by e.day
      ) v on v.day = d.day
      left join (
        select (p.created_at at time zone 'Europe/Prague')::date as day, count(*) as n
        from public.profiles p where p.created_at >= since group by 1
      ) a on a.day = d.day
    ),
    'totals', (
      select json_build_object(
        'visits_today', count(*) filter (where e.kind = 'visit' and e.day = today),
        'visitors_today', count(distinct e.visitor) filter (where e.day = today),
        'visits_7', count(*) filter (where e.kind = 'visit' and e.day > today - 7),
        'visits_period', count(*) filter (where e.kind = 'visit' and e.day >= since),
        'visits_all', count(*) filter (where e.kind = 'visit'),
        'plays_period', count(*) filter (where e.kind = 'play' and e.day >= since),
        'plants_period', count(*) filter (where e.kind = 'plant' and e.day >= since),
        'first_day', min(e.day))
      from public.game_events e
    ),
    -- návštěvníci za období = součet denních otisků (týž člověk se v různých dnech počítá znovu)
    'visitor_days', (select count(*) from (select distinct e.day, e.visitor from public.game_events e where e.day >= since) q),
    'langs', (select coalesce(json_agg(json_build_object('k', q.k, 'n', q.n) order by q.n desc), '[]'::json)
              from (select coalesce(e.lang, '?') as k, count(*) as n from public.game_events e where e.kind = 'visit' and e.day >= since group by 1) q),
    'devices', (select coalesce(json_agg(json_build_object('k', q.k, 'n', q.n) order by q.n desc), '[]'::json)
                from (select coalesce(e.device, '?') as k, count(*) as n from public.game_events e where e.kind = 'visit' and e.day >= since group by 1) q),
    'refs', (select coalesce(json_agg(json_build_object('k', q.k, 'n', q.n) order by q.n desc), '[]'::json)
             from (select coalesce(e.ref, '') as k, count(*) as n from public.game_events e where e.kind = 'visit' and e.day >= since group by 1 order by 2 desc limit 12) q),
    'species', (select coalesce(json_agg(json_build_object('k', q.k, 'n', q.n) order by q.n desc), '[]'::json)
                from (select coalesce(e.species, '?') as k, count(*) as n from public.game_events e where e.kind = 'plant' and e.day >= since group by 1) q),
    'game', json_build_object(
      'accounts', (select count(*) from public.profiles),
      'accounts_period', (select count(*) from public.profiles p where p.created_at >= since),
      'trees', (select count(*) from public.game_trees),
      'trees_period', (select count(*) from public.game_trees t where t.saved_at >= since),
      'owners', (select count(distinct t.owner) from public.game_trees t),
      'exhibited', (select count(*) from public.game_trees t where t.exhibited_at is not null),
      'ratings', (select count(*) from public.game_ratings))
  ) into res;
  return res;
end;
$$;

revoke all on function public.game_track(text, text, text, text, text), public.game_is_admin(), public.game_stats(int) from public;
revoke all on function public.game_is_admin(), public.game_stats(int) from anon;
grant execute on function public.game_track(text, text, text, text, text) to anon, authenticated;
grant execute on function public.game_is_admin(), public.game_stats(int) to authenticated;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------- správce
-- Po spuštění skriptu spusťte ZVLÁŠŤ tento řádek se svou přezdívkou ze hry (bez pomlček na začátku):
--
-- insert into public.game_admins select id from public.profiles where lower(username) = lower('VAŠE_PŘEZDÍVKA') on conflict do nothing;
