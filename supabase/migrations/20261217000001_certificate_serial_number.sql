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

alter table public.certificates
  add column if not exists serial_number bigint
    default nextval('public.certificates_serial_number_seq');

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
