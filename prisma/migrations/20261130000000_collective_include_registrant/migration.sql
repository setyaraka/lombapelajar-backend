-- Pendaftar kolektif bisa ikut sebagai peserta di rombongannya sendiri.
-- userId tidak lagi unik: satu akun pendaftar bisa ikut di beberapa lomba.
ALTER TABLE "CollectiveStudent" ADD COLUMN "isRegistrant" BOOLEAN NOT NULL DEFAULT false;

DROP INDEX "CollectiveStudent_userId_key";

CREATE INDEX "CollectiveStudent_userId_idx" ON "CollectiveStudent"("userId");
