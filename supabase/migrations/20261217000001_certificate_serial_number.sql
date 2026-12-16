-- Sequential S/N printed on Jesse Ekwe's certificate design.
-- Jesse's manual sequence ended at S/N. 035, so the first certificate
-- issued automatically after this migration must be S/N. 036.
--
-- Existing certificate rows intentionally keep serial_number = NULL:
-- backfilling them would consume 036 onwards and break the manual
-- sequence. The certificate view falls back to certificate_number for
-- those pre-migration rows.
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
-- printed certificate ID; the 8-character suffix keeps the public
-- verification ID unguessable. The app supplies a provisional
-- JP-CERT-YYYY-XXXXXXXX value because it cannot know the sequence
-- value before insert; this trigger embeds the assigned serial.
-- It covers every insert path (automatic issue, admin grant, direct
-- insert) so no path can mint an ID without its serial.
create or replace function public.certificates_embed_serial_in_number()
returns trigger
language plpgsql
as $$
declare
  v_year text;
  v_token text;
begin
  if new.serial_number is null then
    new.serial_number := nextval('public.certificates_serial_number_seq');
  end if;

  v_year := to_char(
    coalesce(new.issued_at, now()) at time zone 'Africa/Lagos',
    'YYYY'
  );

  -- Keep the app-supplied random suffix when present (last segment,
  -- at least 8 alphanumeric characters); otherwise mint one.
  v_token := upper(substring(new.certificate_number from '([A-Za-z0-9]{8,})$'));
  if v_token is null or length(v_token) < 8 then
    v_token := upper(substring(md5(random()::text || clock_timestamp()::text) from 1 for 8));
  else
    v_token := substring(v_token from 1 for 8);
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
