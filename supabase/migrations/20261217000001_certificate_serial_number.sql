-- Sequential serial embedded in the certificate ID on Jesse Ekwe's
-- certificate design (no separate S/N is printed).
-- Jesse's manual sequence ended at 035, so the first certificate
-- issued automatically after this migration must carry serial 036.
--
-- APPLY THIS MIGRATION BEFORE MERGING/DEPLOYING THE PR #61 CODE.
-- Code deployed first would mint serial-less IDs that this migration
-- cannot fix retroactively. Migration first is safe with the old
-- code: its insert returns the trigger-rewritten final ID.
--
-- Existing certificate rows intentionally keep serial_number = NULL:
-- backfilling them would consume 036 onwards and break the manual
-- sequence. Their existing certificate_number is untouched and keeps
-- verifying exactly as before.
create sequence if not exists public.certificates_serial_number_seq
  start with 36
  increment by 1;

-- Add the column WITHOUT a default first. nextval() is volatile, so
-- ADD COLUMN ... DEFAULT nextval(...) would evaluate it for every
-- existing row (table rewrite), backfilling them with 36, 37, ... and
-- consuming the sequence. Adding it bare leaves existing rows NULL;
-- SET DEFAULT afterwards only affects future inserts.
alter table public.certificates
  add column if not exists serial_number bigint;

alter sequence public.certificates_serial_number_seq
  owned by public.certificates.serial_number;

alter table public.certificates
  alter column serial_number
    set default nextval('public.certificates_serial_number_seq');

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'certificates_serial_number_min_36'
      and conrelid = 'public.certificates'::regclass
  ) then
    alter table public.certificates
      add constraint certificates_serial_number_min_36
      check (serial_number is null or serial_number >= 36);
  end if;
end
$$;

create unique index if not exists certificates_serial_number_key
  on public.certificates (serial_number);

-- Final certificate ID: JP-CERT-YYYY-036-XXXXXXXX.
-- The serial segment is the unique sequence number embedded in the
-- printed certificate ID; the 8-character alphanumeric suffix keeps
-- the public verification ID unguessable. The suffix alphabet is 32
-- unambiguous characters (no I, O, 0 or 1), 5 bits per character =
-- 40 bits at the same length as an 8-character hex suffix (32 bits).
-- The app supplies a provisional JP-CERT-YYYY-XXXXXXXX value because
-- it cannot know the sequence value before insert; this trigger
-- embeds the assigned serial. It covers every insert path
-- (automatic issue, admin grant, direct insert) so no path can mint
-- an ID without its serial or with a weaker hex suffix.
create or replace function public.certificates_embed_serial_in_number()
returns trigger
language plpgsql
as $$
declare
  v_year text;
  v_token text;
  v_hex text;
  v_i int;
begin
  if new.serial_number is null then
    new.serial_number := nextval('public.certificates_serial_number_seq');
  end if;

  v_year := to_char(
    coalesce(new.issued_at, now()) at time zone 'Africa/Lagos',
    'YYYY'
  );

  -- Keep the app-supplied random suffix only when it is exactly 8
  -- characters from the alphanumeric alphabet above (last segment of
  -- the provisional ID). Anything else -- missing, hex from older
  -- code, or a direct insert -- gets a freshly minted suffix, so no
  -- insert path can produce a weaker or malformed ID.
  v_token := upper(substring(new.certificate_number from '([A-Za-z0-9]{8,})$'));
  if v_token is not null then
    v_token := substring(v_token from 1 for 8);
  end if;
  if v_token is null
     or v_token !~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$' then
    -- Mint from a core UUIDv4 (cryptographically random in PG13+).
    -- Each hex byte maps mod 32 into the alphabet; 256 is divisible
    -- by 32, so the mapping is uniform with no modulo bias.
    v_hex := md5(gen_random_uuid()::text || clock_timestamp()::text);
    v_token := '';
    for v_i in 1..8 loop
      v_token := v_token || substr(
        'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
        1 + (('x' || substr(v_hex, (v_i - 1) * 2 + 1, 2))::bit(8)::int % 32),
        1
      );
    end loop;
  end if;

  new.certificate_number :=
    'JP-CERT-' || v_year || '-' ||
    lpad(new.serial_number::text, 3, '0') || '-' || v_token;

  return new;
end;
$$;

drop trigger if exists certificates_embed_serial_in_number
  on public.certificates;

create trigger certificates_embed_serial_in_number
  before insert on public.certificates
  for each row
  execute function public.certificates_embed_serial_in_number();

grant usage, select on sequence public.certificates_serial_number_seq
  to service_role;
