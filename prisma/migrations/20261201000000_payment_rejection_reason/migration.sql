-- Alasan penolakan bukti bayar dari admin (individu & kolektif)
ALTER TABLE "PaymentProof" ADD COLUMN "rejectionReason" TEXT;

ALTER TABLE "CollectivePayment" ADD COLUMN "rejectionReason" TEXT;
