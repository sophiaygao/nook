-- Nook letters for https://vcrrdcflfzyycispehps.supabase.co
-- Run this once in the Supabase SQL editor. The publishable key cannot create tables.

create table if not exists public.letters (
  id text primary key,
  whisper text not null unique,
  sunk boolean not null default false,
  created_at timestamptz not null default now(),
  payload jsonb not null,
  lock_answer text
);

create table if not exists public.echo_secrets (
  echo_id text primary key,
  letter_id text not null references public.letters (id) on delete cascade,
  answer text not null
);

create table if not exists public.door_attempts (
  key text primary key,
  n integer not null default 0,
  until_ms bigint not null default 0
);

create table if not exists public.papers (
  id text primary key,
  code text not null unique,
  payload jsonb not null
);

alter table public.letters enable row level security;
alter table public.echo_secrets enable row level security;
alter table public.door_attempts enable row level security;
alter table public.papers enable row level security;

drop policy if exists letters_read on public.letters;
drop policy if exists letters_insert on public.letters;
drop policy if exists letters_update on public.letters;
create policy letters_read on public.letters for select to anon, authenticated using (true);
create policy letters_insert on public.letters for insert to anon, authenticated with check (true);
create policy letters_update on public.letters for update to anon, authenticated using (true) with check (true);

drop policy if exists echo_secrets_insert on public.echo_secrets;
create policy echo_secrets_insert on public.echo_secrets for insert to anon, authenticated with check (true);

drop policy if exists papers_read on public.papers;
drop policy if exists papers_insert on public.papers;
create policy papers_read on public.papers for select to anon, authenticated using (true);
create policy papers_insert on public.papers for insert to anon, authenticated with check (true);

revoke all on public.letters from anon, authenticated;
grant select (id, whisper, sunk, created_at, payload) on public.letters to anon, authenticated;
grant insert (id, whisper, sunk, created_at, payload, lock_answer) on public.letters to anon, authenticated;
grant update (sunk, payload) on public.letters to anon, authenticated;

revoke all on public.echo_secrets from anon, authenticated;
grant insert (echo_id, letter_id, answer) on public.echo_secrets to anon, authenticated;

revoke all on public.door_attempts from anon, authenticated;

grant select, insert on public.papers to anon, authenticated;

create or replace function public.check_door(p_key text, p_answer text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  expected text;
  attempt public.door_attempts%rowtype;
  normalized text;
  now_ms bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  select * into attempt from public.door_attempts where key = p_key;
  if attempt.until_ms is not null and attempt.until_ms > now_ms then
    return jsonb_build_object(
      'ok', false,
      'cooling', true,
      'minutes', greatest(1, ceil((attempt.until_ms - now_ms) / 60000.0))
    );
  end if;

  if p_key like 'letter:%' then
    select lock_answer into expected from public.letters where id = substr(p_key, 8);
  elsif p_key like 'echo:%' then
    select answer into expected from public.echo_secrets where echo_id = substr(p_key, 6);
  end if;

  normalized := lower(regexp_replace(coalesce(p_answer, ''), '\s+', '', 'g'));
  if expected is not null and normalized <> '' and normalized = expected then
    delete from public.door_attempts where key = p_key;
    return jsonb_build_object('ok', true, 'cooling', false);
  end if;

  if attempt.key is null then
    insert into public.door_attempts (key, n, until_ms) values (p_key, 1, 0);
  elsif attempt.n + 1 >= 3 then
    update public.door_attempts
      set n = 0, until_ms = now_ms + 600000
      where key = p_key;
    return jsonb_build_object('ok', false, 'cooling', true, 'minutes', 10);
  else
    update public.door_attempts set n = attempt.n + 1, until_ms = 0 where key = p_key;
  end if;

  return jsonb_build_object('ok', false, 'cooling', false);
end;
$$;

revoke all on function public.check_door(text, text) from public;
grant execute on function public.check_door(text, text) to anon, authenticated;
