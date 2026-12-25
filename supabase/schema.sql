-- Gaveplan schema
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table public.settings (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  tz text not null default 'Europe/Oslo',
  notify_hour int not null default 9 check (notify_hour between 0 and 23),
  christmas_ready_by text not null default '08-31',
  birthday_lead_days int not null default 60,
  birthday_all_by text not null default '06-30',
  choose_lead_days int not null default 30,
  ship_days int not null default 14,
  remind_days int[] not null default '{60,30,14,7,3,1}',
  badge_window_days int not null default 14,
  plan_from date not null default current_date,
  giver_profile text,               -- what I like to give, what I can make, what I have access to
  calendar_token text not null default encode(extensions.gen_random_bytes(18), 'hex'),
  updated_at timestamptz not null default now()
);

create table public.persons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  name text not null,
  relation text,
  birthday date,                    -- year may be a placeholder if unknown
  gives_christmas boolean not null default true,
  gives_birthday boolean not null default false,
  budget_christmas numeric,
  budget_birthday numeric,
  lives_far boolean not null default false,
  delivery text check (delivery in ('post','drive','hand')),
  birthday_note text,             -- e.g. 'ca. 12. jan, sjekk'
  address text,
  interests text[] not null default '{}',
  likes text,
  dislikes text,
  sizes text,
  past_gifts text,                  -- earlier gifts and how they landed
  notes text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.gifts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  person_id uuid not null references public.persons on delete cascade,
  occasion text not null default 'christmas' check (occasion in ('christmas','birthday','other')),
  year int not null,
  title text not null,
  description text,
  link text,
  price numeric,
  status text not null default 'idea' check (status in ('idea','locked','bought','sent','given')),
  buy_by date,
  ship_by date,
  needs_shipping boolean,           -- null = follow person.lives_far
  where_to_buy text,
  reaction text,                    -- how it landed, filled in afterwards
  locked_at timestamptz, bought_at timestamptz, sent_at timestamptz, given_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.gifts (person_id, occasion, year);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  device text,
  created_at timestamptz not null default now()
);

create table public.notification_log (
  user_id uuid not null references auth.users on delete cascade,
  key text not null,
  sent_on date not null,
  primary key (user_id, key, sent_on)
);

-- updated_at + status timestamps
create or replace function public.touch() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  if tg_table_name = 'gifts' then
    if tg_op = 'INSERT' or new.status is distinct from old.status then
      if new.status = 'locked' and new.locked_at is null then new.locked_at := now(); end if;
      if new.status = 'bought' and new.bought_at is null then new.bought_at := now(); end if;
      if new.status = 'sent'   and new.sent_at   is null then new.sent_at   := now(); end if;
      if new.status = 'given'  and new.given_at  is null then new.given_at  := now(); end if;
    end if;
  end if;
  return new;
end $$ set search_path = public;
create trigger persons_touch before insert or update on public.persons for each row execute function public.touch();
create trigger gifts_touch   before insert or update on public.gifts   for each row execute function public.touch();
create trigger settings_touch before update on public.settings for each row execute function public.touch();

-- Row level security: each user only sees their own rows
alter table public.settings enable row level security;
alter table public.persons enable row level security;
alter table public.gifts enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_log enable row level security;

create policy own on public.settings for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy own on public.persons for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy own on public.gifts for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy own on public.push_subscriptions for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy own_read on public.notification_log for select to authenticated using (user_id = (select auth.uid()));

-- create settings row automatically for new users
create or replace function public.on_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin insert into public.settings (user_id) values (new.id) on conflict do nothing; return new; end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.on_new_user();
