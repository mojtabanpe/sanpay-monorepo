-- Run once as database administrator. Use psql's interactive password prompt.
\set ON_ERROR_STOP on
CREATE ROLE sanpay_monitor LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4;
ALTER ROLE sanpay_monitor SET default_transaction_read_only = on;
GRANT pg_monitor TO sanpay_monitor;
\password sanpay_monitor
