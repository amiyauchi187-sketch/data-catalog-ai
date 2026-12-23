-- 質問への回答（5.7）の回数の上限
-- 公開するデモのアカウントで、AIの費用が際限なく増えないようにする。1人1日（日本時間）あたりの回数を数え、上限を超えたら断る。
-- 上限はこのファイルの qa_daily_limit() で決める。画面や引数からは変えられない（ログイン済みなら誰でもRPCを直接呼べるため）。
-- 役割に関係なく、スチュワードにも同じ上限をかける。

create table public.qa_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  count integer not null default 0 check (count >= 0),
  primary key (user_id, day)
);

comment on table public.qa_usage is '質問への回答の、利用者ごと・日ごとの回数。consume_qa_question() からだけ読み書きする';

-- 権限：画面からは読み書きさせない。RLSを有効にし、ポリシーは作らない
revoke all on public.qa_usage from anon, authenticated;
alter table public.qa_usage enable row level security;

-- 1人1日あたりの上限
create function public.qa_daily_limit() returns integer
language sql immutable set search_path = ''
as $$
  select 20;
$$;

-- 質問1回分を数える。上限に達していればエラーにする。戻り値は今日の残りの回数
create function public.consume_qa_question() returns integer
language plpgsql volatile security definer set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  today date := (now() at time zone 'Asia/Tokyo')::date;
  daily_limit integer := public.qa_daily_limit();
  used integer;
begin
  if uid is null then
    raise exception 'ログインしてください' using errcode = '42501';
  end if;

  -- 数えるのと上限の確認を1つの文で行い、同時に送られても上限を超えないようにする
  insert into public.qa_usage as u (user_id, day, count)
  values (uid, today, 1)
  on conflict (user_id, day) do update
    set count = u.count + 1
    where u.count < daily_limit
  returning u.count into used;

  if used is null then
    raise exception '今日の質問の回数の上限（%回）に達しました。明日もう一度お試しください', daily_limit
      using errcode = 'P0001';
  end if;
  return daily_limit - used;
end;
$$;

revoke execute on function public.qa_daily_limit() from public, anon;
grant execute on function public.qa_daily_limit() to authenticated;
revoke execute on function public.consume_qa_question() from public, anon;
grant execute on function public.consume_qa_question() to authenticated;
