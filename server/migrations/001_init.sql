create table if not exists users (
  id bigint generated always as identity primary key,
  username text not null unique check (char_length(username) between 1 and 20),
  password_hash text not null,
  score integer not null default 1000 check (score >= 0),
  chips bigint not null default 1000,
  created_at timestamptz not null default now()
);

create table if not exists sessions (
  token_hash bytea primary key,
  user_id bigint not null unique references users(id) on delete cascade,
  created_at timestamptz not null default now()
);
