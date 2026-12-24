-- ProjectPlanner database schema for Supabase.
-- Run this once in your Supabase project: Dashboard → SQL Editor → New query → paste → Run.
-- It is safe to re-run: it only creates things that don't exist yet and replaces the function/policies.

create extension if not exists pgcrypto;

-- ---------- tables ----------

create table if not exists public.projects (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 200),
  share_token uuid unique,              -- null = not shared. Set = anyone with the link can view.
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.items (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects (id) on delete cascade,
  parent_id   uuid references public.items (id) on delete cascade,  -- null = project root
  type        text not null check (type in ('file', 'dir')),
  name        text not null default '' check (char_length(name) <= 300),
  description text not null default '' check (char_length(description) <= 5000),
  purpose     text not null default '' check (char_length(purpose) <= 5000),
  progress    int  not null default 0 check (progress between 0 and 100),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Added later: each project's private notepad (free-form notes + a to-do list).
-- get_shared_project() below deliberately does not return these, so share links never show them.
alter table public.projects add column if not exists notes text not null default '' check (char_length(notes) <= 20000);
alter table public.projects add column if not exists todos jsonb not null default '[]'::jsonb check (jsonb_typeof(todos) = 'array');

-- Added later: the team to-do list shown on share links (the leader picks who can tick).
alter table public.projects add column if not exists team_todos jsonb not null default '[]'::jsonb check (jsonb_typeof(team_todos) = 'array');
alter table public.projects add column if not exists team_rev int not null default 0;
alter table public.projects add column if not exists team_tick_mode text not null default 'login' check (team_tick_mode in ('login', 'name'));

-- Added later: the notepad page (blocks; each heading starts a section with its own sharing).
alter table public.projects add column if not exists notepad_blocks jsonb not null default '[]'::jsonb check (jsonb_typeof(notepad_blocks) = 'array');
alter table public.projects add column if not exists notepad_rev int not null default 0;

-- Added later: a hand-picked file icon (null = pick automatically from the file name).
alter table public.items add column if not exists icon text check (icon is null or char_length(icon) <= 40);

create index if not exists projects_owner_idx on public.projects (owner_id);
create index if not exists items_project_idx  on public.items (project_id);
create index if not exists items_parent_idx   on public.items (parent_id);

-- ---------- table access ----------
-- Newer Supabase projects don't expose new tables to the API automatically. Logged-in users get
-- table access here; the row level security policies below then limit them to their own rows.
-- Logged-out visitors (anon) get no table access at all; they can only use get_shared_project().

grant select, insert, update, delete on public.projects to authenticated;
grant select, insert, update, delete on public.items    to authenticated;
revoke all on public.projects from anon;
revoke all on public.items    from anon;

-- ---------- row level security: owners only ----------

alter table public.projects enable row level security;
alter table public.items    enable row level security;

drop policy if exists "owners manage their projects" on public.projects;
create policy "owners manage their projects" on public.projects
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "owners manage items in their projects" on public.items;
create policy "owners manage items in their projects" on public.items
  for all to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()))
  with check (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()));

-- ---------- share links ----------
-- Visitors never query the tables directly (RLS blocks them). Instead they call this function
-- with the token from the link. It only returns the one project that token belongs to, so
-- nobody can list or guess other projects.

-- The shared part of a notepad: every heading whose share is 'anyone' or 'link', plus the lines
-- under it (up to the next heading). Private sections and lines above the first heading are left out.
-- Names that look like an email address are returned as 'Someone'. The stored notepad keeps them.
create or replace function public.shared_notepad(blocks jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  with b as (
    select x.blk, x.ord,
           max(case when x.blk->>'type' = 'h' then x.ord end) over (order by x.ord) as head_ord
    from jsonb_array_elements(coalesce(blocks, '[]'::jsonb)) with ordinality as x(blk, ord)
  ), h as (
    select ord, blk from b where blk->>'type' = 'h'
  )
  select coalesce(jsonb_agg(
           case when jsonb_typeof(b.blk) <> 'object' then b.blk
           else b.blk
             || case when b.blk->>'editedBy' ~ '\S@\S' then '{"editedBy": "Someone"}'::jsonb else '{}'::jsonb end
             || case when b.blk->>'doneBy' ~ '\S@\S' then '{"doneBy": "Someone"}'::jsonb else '{}'::jsonb end
           end order by b.ord), '[]'::jsonb)
  from b join h on h.ord = b.head_ord
  where coalesce(h.blk->>'share', 'private') in ('anyone', 'link');
$$;
revoke all on function public.shared_notepad(jsonb) from public;

-- Share links return the project, its files and the shared notepad sections (never private ones).
create or replace function public.get_shared_project(token uuid)
returns json
language sql
stable
security definer
set search_path = public
as $$
  select json_build_object(
    'project', json_build_object(
      'id', p.id, 'name', p.name, 'created_at', p.created_at, 'updated_at', p.updated_at,
      'notepad', public.shared_notepad(p.notepad_blocks), 'notepad_rev', p.notepad_rev
    ),
    'items', coalesce((select json_agg(i) from public.items i where i.project_id = p.id), '[]'::json)
  )
  from public.projects p
  where p.share_token = token;
$$;

revoke all on function public.get_shared_project(uuid) from public;
grant execute on function public.get_shared_project(uuid) to anon, authenticated;

-- Visitors save one shared section through this function. It only replaces the lines of that one
-- section, only if the section is shared with "can edit", only under its rule (logged in, or a
-- typed name), and records who ticked each to-do and who edited the section.
create or replace function public.save_shared_section(token uuid, section_id text, new_blocks jsonb, base_rev int, editor_name text default null)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.projects%rowtype;
  head jsonb;
  who text;
  b jsonb;
  nb jsonb;
  old jsonb;
  clean jsonb;
  t text;
  line_id text;
  old_map jsonb := '{}'::jsonb;
  outside_ids jsonb := '{}'::jsonb;
  seen jsonb := '{}'::jsonb;
  result jsonb := '[]'::jsonb;
  cur_head text := null;
begin
  select * into p from public.projects where share_token = token for update;
  if not found then
    raise exception 'This link no longer works.';
  end if;
  if coalesce(p.notepad_rev, 0) <> coalesce(base_rev, -1) then
    raise exception 'conflict: someone saved first';
  end if;

  select x into head from jsonb_array_elements(p.notepad_blocks) x
   where x->>'id' = section_id and x->>'type' = 'h' limit 1;
  if head is null then
    raise exception 'That section no longer exists.';
  end if;
  if coalesce(head->>'share', 'private') not in ('anyone', 'link') then
    raise exception 'That section isn''t shared.';
  end if;
  if coalesce(head->>'access', 'edit') <> 'edit' then
    raise exception 'You can only view this section.';
  end if;

  if head->>'share' = 'link' then
    if auth.uid() is null then
      raise exception 'Log in to edit this section.';
    end if;
    -- Visitors see this name, so never use an email address, even one stored as the account's name.
    select left(btrim(n.name), 60) into who
      from auth.users u
      cross join lateral (values (1, u.raw_user_meta_data->>'full_name'), (2, u.raw_user_meta_data->>'name'),
                                 (3, u.raw_user_meta_data->>'user_name')) as n(pos, name)
     where u.id = auth.uid() and btrim(n.name) <> '' and n.name !~ '\S@\S'
     order by n.pos limit 1;
    who := coalesce(who, 'Someone');
  else
    who := left(nullif(btrim(coalesce(editor_name, '')), ''), 60);
    if who is null then
      raise exception 'Type your name to edit this section.';
    end if;
  end if;

  if jsonb_typeof(new_blocks) is distinct from 'array' or jsonb_array_length(new_blocks) > 300 then
    raise exception 'That section is too long.';
  end if;

  -- The section's current lines (to keep who ticked what), and ids used elsewhere on the page.
  for b in select value from jsonb_array_elements(p.notepad_blocks) loop
    if b->>'type' = 'h' then cur_head := b->>'id'; end if;
    if cur_head = section_id and b->>'type' <> 'h' then
      old_map := old_map || jsonb_build_object(b->>'id', b);
    else
      outside_ids := outside_ids || jsonb_build_object(b->>'id', true);
    end if;
  end loop;

  -- Rebuild the page with the new lines in place of the old ones.
  cur_head := null;
  for b in select value from jsonb_array_elements(p.notepad_blocks) loop
    if b->>'type' = 'h' then
      cur_head := b->>'id';
      if cur_head = section_id then
        result := result || jsonb_build_array(b || jsonb_build_object('editedBy', who, 'editedAt', now()));
        for nb in select value from jsonb_array_elements(new_blocks) loop
          t := nb->>'type';
          if t is null or t not in ('p', 'bullet', 'todo') then
            raise exception 'Only text, lists and to-dos can be added to a shared section.';
          end if;
          line_id := left(coalesce(nb->>'id', ''), 64); -- cut first, so the checks see the id that is stored
          if line_id = '' or outside_ids ? line_id or seen ? line_id then
            raise exception 'Invalid line.';
          end if;
          seen := seen || jsonb_build_object(line_id, true);
          clean := jsonb_build_object('id', line_id, 'type', t, 'html', left(coalesce(nb->>'html', ''), 4000));
          if t = 'todo' then
            old := old_map -> line_id;
            if coalesce(nb->'done' = 'true'::jsonb, false) then
              if old is not null and coalesce(old->'done' = 'true'::jsonb, false) then
                clean := clean || jsonb_build_object('done', true)
                               || jsonb_strip_nulls(jsonb_build_object('doneBy', old->'doneBy', 'doneAt', old->'doneAt'));
              else
                clean := clean || jsonb_build_object('done', true, 'doneBy', who, 'doneAt', now());
              end if;
            else
              clean := clean || jsonb_build_object('done', false);
            end if;
          end if;
          result := result || jsonb_build_array(clean);
        end loop;
        continue;
      end if;
    end if;
    if cur_head = section_id then
      continue; -- the section's old lines are replaced above
    end if;
    result := result || jsonb_build_array(b);
  end loop;

  update public.projects set notepad_blocks = result, notepad_rev = coalesce(notepad_rev, 0) + 1 where id = p.id;
  return json_build_object('notepad', public.shared_notepad(result), 'rev', coalesce(p.notepad_rev, 0) + 1);
end;
$$;

revoke all on function public.save_shared_section(uuid, text, jsonb, int, text) from public;
grant execute on function public.save_shared_section(uuid, text, jsonb, int, text) to anon, authenticated;

-- Make the API notice schema changes straight away.
notify pgrst, 'reload schema';
