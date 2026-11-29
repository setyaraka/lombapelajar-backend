-- Deadline lama tersimpan sebagai 00:00 UTC (= 07:00 WIB) karena form hanya
-- mengirim tanggal. Geser ke akhir hari yang sama dalam WIB
-- (23:59:59.999 WIB = 16:59:59.999 UTC), sesuai toDeadline() di
-- competition.service.js. Hanya baris yang jamnya masih tepat 00:00.
UPDATE "Competition"
SET "deadline" = "deadline" + INTERVAL '16 hours 59 minutes 59.999 seconds'
WHERE "deadline"::time = '00:00:00';
