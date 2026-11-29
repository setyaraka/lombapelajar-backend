-- Revisi pendaftaran (rapat 6 Nov 2026):
-- login pakai username, pendaftaran individu (jenjang + guru pembimbing,
-- tanpa tim), pendaftaran kolektif, dan diskon rombongan per lomba.

-- CreateEnum
CREATE TYPE "DiscountType" AS ENUM ('PERCENT', 'NOMINAL');

-- AlterTable: diskon rombongan per lomba
ALTER TABLE "Competition" ADD COLUMN "discountEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Competition" ADD COLUMN "discountMinStudents" INTEGER;
ALTER TABLE "Competition" ADD COLUMN "discountType" "DiscountType";
ALTER TABLE "Competition" ADD COLUMN "discountValue" INTEGER;

-- AlterTable: username untuk login, email jadi opsional.
-- User lama di-backfill username = email (lowercase) supaya unik dan
-- tetap bisa login dengan email yang sama.
ALTER TABLE "User" ADD COLUMN "username" TEXT;
UPDATE "User" SET "username" = lower("email");
ALTER TABLE "User" ALTER COLUMN "username" SET NOT NULL;
ALTER TABLE "User" ALTER COLUMN "email" DROP NOT NULL;
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- AlterTable
ALTER TABLE "Participant" ALTER COLUMN "email" DROP NOT NULL;

-- AlterTable: konsep tim dihapus; parentName (pembina) dipindah ke mentorName
ALTER TABLE "Registration" ADD COLUMN "level" TEXT;
ALTER TABLE "Registration" ADD COLUMN "mentorName" TEXT;
UPDATE "Registration" SET "mentorName" = "parentName";
ALTER TABLE "Registration" DROP COLUMN "leaderName";
ALTER TABLE "Registration" DROP COLUMN "members";
ALTER TABLE "Registration" DROP COLUMN "parentName";

-- CreateTable
CREATE TABLE "CollectiveGroup" (
    "id" TEXT NOT NULL,
    "competitionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "school" TEXT NOT NULL,
    "mentorName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CollectiveGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CollectivePayment" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "isAddition" BOOLEAN NOT NULL DEFAULT false,
    "studentCount" INTEGER NOT NULL,
    "unitPrice" INTEGER NOT NULL,
    "discountPerStudent" INTEGER NOT NULL DEFAULT 0,
    "totalAmount" INTEGER NOT NULL,
    "fileKey" TEXT NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CollectivePayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CollectiveStudent" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "birthDate" TIMESTAMP(3) NOT NULL,
    "username" TEXT,
    "initialPassword" TEXT,
    "userId" TEXT,
    "registrationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CollectiveStudent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CollectiveGroup_competitionId_idx" ON "CollectiveGroup"("competitionId");

-- CreateIndex
CREATE INDEX "CollectiveGroup_userId_idx" ON "CollectiveGroup"("userId");

-- CreateIndex
CREATE INDEX "CollectivePayment_groupId_status_idx" ON "CollectivePayment"("groupId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CollectiveStudent_username_key" ON "CollectiveStudent"("username");

-- CreateIndex
CREATE UNIQUE INDEX "CollectiveStudent_userId_key" ON "CollectiveStudent"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CollectiveStudent_registrationId_key" ON "CollectiveStudent"("registrationId");

-- CreateIndex
CREATE INDEX "CollectiveStudent_groupId_idx" ON "CollectiveStudent"("groupId");

-- CreateIndex
CREATE INDEX "CollectiveStudent_paymentId_idx" ON "CollectiveStudent"("paymentId");

-- AddForeignKey
ALTER TABLE "CollectiveGroup" ADD CONSTRAINT "CollectiveGroup_competitionId_fkey" FOREIGN KEY ("competitionId") REFERENCES "Competition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectiveGroup" ADD CONSTRAINT "CollectiveGroup_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectivePayment" ADD CONSTRAINT "CollectivePayment_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "CollectiveGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectiveStudent" ADD CONSTRAINT "CollectiveStudent_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "CollectiveGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectiveStudent" ADD CONSTRAINT "CollectiveStudent_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "CollectivePayment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectiveStudent" ADD CONSTRAINT "CollectiveStudent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectiveStudent" ADD CONSTRAINT "CollectiveStudent_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "Registration"("id") ON DELETE SET NULL ON UPDATE CASCADE;
