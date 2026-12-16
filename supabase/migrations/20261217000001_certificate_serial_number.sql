-- Sequential S/N printed on Jesse Ekwe's certificate design (sample: S/N. 035).
-- Identity column backfills existing certificates in insertion order and
-- assigns the next serial automatically on every new automatic issue.
alter table public.certificates
  add column if not exists serial_number bigint generated always as identity;

create unique index if not exists certificates_serial_number_key
  on public.certificates (serial_number);
