-- Tipe soal isian singkat (dinilai otomatis). Dipisah dari migration
-- berikutnya karena nilai enum baru belum bisa dipakai di transaksi yang sama.
ALTER TYPE "QuestionType" ADD VALUE IF NOT EXISTS 'SHORT_ANSWER';
