-- Sebelumnya "ESSAY" yang punya kunci jawaban dinilai otomatis (exact match).
-- Sekarang perilaku itu milik SHORT_ANSWER, sedangkan ESSAY dinilai manual.
-- Soal lama yang punya kunci dipindah ke SHORT_ANSWER supaya penilaiannya
-- tetap otomatis seperti sebelumnya.
UPDATE "ExamQuestion" q
SET "type" = 'SHORT_ANSWER'
WHERE q."type" = 'ESSAY'
  AND EXISTS (
    SELECT 1 FROM "ExamOption" o
    WHERE o."questionId" = q."id" AND o."isCorrect" = true AND btrim(o."text") <> ''
  );
