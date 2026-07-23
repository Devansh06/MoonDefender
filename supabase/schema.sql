-- ─────────────────────────────────────────────────────────────────────────────
-- Moon Defender — Supabase Schema  (v3 — cryptographic identity)
-- Run the entire file in the Supabase SQL Editor (Project → SQL Editor → New query).
-- Safe to re-run: all statements use CREATE IF NOT EXISTS / CREATE OR REPLACE.
-- ─────────────────────────────────────────────────────────────────────────────


-- ── 1. Player identities ──────────────────────────────────────────────────────
-- One row per registered player.  The public_key JWK is their cryptographic
-- identity — scores submitted via the Edge Function must carry a valid ECDSA
-- signature from the matching private key.
-- All writes happen through the submit-score / register-key Edge Functions
-- (service role key).  The anon role has no direct access.

create table if not exists player_identities (
  id           uuid default gen_random_uuid() primary key,
  display_name text not null,
  public_key   jsonb not null,
  created_at   timestamptz default now()
);
-- Case-insensitive uniqueness on name
create unique index if not exists player_identities_name_ci
  on player_identities (lower(display_name));
alter table player_identities enable row level security;
-- No anon policies — Edge Functions use the service role key.


-- ── 2. Leaderboard table ──────────────────────────────────────────────────────

create table if not exists leaderboard (
  id                  uuid default gen_random_uuid() primary key,
  player_name         text not null,
  ip_address          text not null default 'n/a',
  score               integer not null default 0,
  level               integer not null default 1,
  accuracy            integer not null default 0,
  player_identity_id  uuid references player_identities(id),
  created_at          timestamptz default now()
);
alter table leaderboard enable row level security;
drop policy if exists "Public read" on leaderboard;
create policy "Public read" on leaderboard for select using (true);

-- Add player_identity_id to existing tables (no-op if already present).
alter table leaderboard
  add column if not exists player_identity_id uuid references player_identities(id);


-- ── 3. Game sessions table ────────────────────────────────────────────────────
-- Used purely for timing validation (check 5): proves the player was actually
-- in a game for the time required to reach the claimed level.
-- ip_address is kept for rate-limiting only, not for identity.

create table if not exists game_sessions (
  session_id  uuid default gen_random_uuid() primary key,
  ip_address  text not null default 'anonymous',
  started_at  timestamptz default now() not null,
  submitted   boolean default false not null
);
alter table game_sessions enable row level security;


-- ── 4. start_session ─────────────────────────────────────────────────────────
-- Called by JS when a real game begins.  ip_address is optional in the new
-- cryptographic path (rate-limiting only); set to 'anonymous' if omitted.

create or replace function start_session(p_ip text default 'anonymous')
returns json language plpgsql security definer as $$
declare
  v_id uuid;
begin
  delete from game_sessions where started_at < now() - interval '4 hours';

  if p_ip <> 'anonymous' and (
    select count(*) from game_sessions
    where ip_address = p_ip
      and started_at > now() - interval '1 hour'
  ) >= 10 then
    return '{"error":"rate_limited"}'::json;
  end if;

  insert into game_sessions(ip_address) values(p_ip) returning session_id into v_id;
  return json_build_object('session_id', v_id);
end;
$$;


-- ── 5. check_name ────────────────────────────────────────────────────────────
-- Quick pre-check used by the name modal before generating a keypair.
-- Checks both the new identity table and legacy leaderboard entries.

create or replace function check_name(
  p_name text, p_ip text default null
) returns json language plpgsql security definer as $$
begin
  if exists(
    select 1 from player_identities where lower(display_name) = lower(p_name)
  ) then
    return '{"available":false}'::json;
  end if;
  -- Legacy: names in the leaderboard that predate the identity system
  if exists(
    select 1 from leaderboard
    where lower(player_name) = lower(p_name)
      and player_identity_id is null
  ) then
    return '{"available":false}'::json;
  end if;
  return '{"available":true}'::json;
end;
$$;


-- ── 6. Sentinel scores — Wall of Sentinels ───────────────────────────────────
-- Players who crossed level 10 and chose to enter Endless Siege.
-- Ranked by survival time (seconds), not score.

create table if not exists sentinel_scores (
  id                 uuid default gen_random_uuid() primary key,
  player_name        text not null,
  survival_seconds   integer not null default 0,
  player_identity_id uuid references player_identities(id),
  created_at         timestamptz default now()
);
alter table sentinel_scores enable row level security;
drop policy if exists "Public read" on sentinel_scores;
create policy "Public read" on sentinel_scores for select using (true);


-- ── 7. submit_score (legacy RPC — kept for transition) ───────────────────────
-- New submissions go through the submit-score Edge Function which uses the
-- service role key and cryptographic signature verification.
-- This RPC remains for any clients that haven't migrated yet.

create or replace function submit_score(
  p_name       text,
  p_ip         text,
  p_score      integer,
  p_level      integer,
  p_accuracy   integer default 0,
  p_session_id uuid    default null
) returns json language plpgsql security definer as $$
declare
  v_owner_ip    text;
  v_max_score   integer;
  v_sess_ip     text;
  v_sess_start  timestamptz;
  v_sess_used   boolean;
  v_min_secs    integer;
  v_score_cap   integer;
begin
  if p_level < 1 or p_level > 10 then
    return '{"inserted":false,"reason":"invalid_level"}'::json;
  end if;
  if p_accuracy < 0 or p_accuracy > 100 then
    return '{"inserted":false,"reason":"invalid_accuracy"}'::json;
  end if;
  if p_score <= 0 then
    return '{"inserted":false,"reason":"invalid_score"}'::json;
  end if;

  v_score_cap := case p_level
    when 1  then   8000  when 2  then  18000  when 3  then  32000
    when 4  then  50000  when 5  then  72000  when 6  then  98000
    when 7  then 130000  when 8  then 168000  when 9  then 214000
    when 10 then 270000  else          270000
  end;
  if p_score > v_score_cap then
    return '{"inserted":false,"reason":"score_implausible"}'::json;
  end if;

  if p_session_id is null then
    return '{"inserted":false,"reason":"no_session"}'::json;
  end if;
  select ip_address, started_at, submitted
    into v_sess_ip, v_sess_start, v_sess_used
    from game_sessions where session_id = p_session_id;
  if not found then
    return '{"inserted":false,"reason":"invalid_session"}'::json;
  end if;
  if v_sess_used then
    return '{"inserted":false,"reason":"session_used"}'::json;
  end if;
  if v_sess_ip <> 'anonymous' and v_sess_ip <> p_ip then
    return '{"inserted":false,"reason":"session_ip_mismatch"}'::json;
  end if;

  v_min_secs := (p_level - 1) * 60 + 30;
  if extract(epoch from (now() - v_sess_start)) < v_min_secs then
    return '{"inserted":false,"reason":"too_fast"}'::json;
  end if;

  update game_sessions set submitted = true where session_id = p_session_id;

  select ip_address into v_owner_ip
    from leaderboard where lower(player_name) = lower(p_name) limit 1;
  if v_owner_ip is not null and v_owner_ip <> p_ip and v_owner_ip <> 'n/a' then
    return '{"inserted":false,"reason":"name_taken"}'::json;
  end if;

  select max(score) into v_max_score
    from leaderboard where lower(player_name) = lower(p_name);
  if v_max_score is not null and p_score <= v_max_score then
    return '{"inserted":false,"reason":"not_beaten"}'::json;
  end if;

  delete from leaderboard where lower(player_name) = lower(p_name);
  insert into leaderboard(player_name, ip_address, score, level, accuracy)
    values (p_name, p_ip, p_score, p_level, p_accuracy);
  return '{"inserted":true}'::json;
end;
$$;
