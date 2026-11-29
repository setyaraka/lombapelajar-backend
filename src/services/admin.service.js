import { ensureParticipant } from '../helper/account.js';
import { mapRegistrationStatus, toRegistrationStatus } from '../helper/normalize.js';
import prisma from '../lib/prisma.js';

export const getAllRegistrations = async (query) => {
  const { page = 1, perPage = 10, search = '', status = '', type = '' } = query;

  const where = {
    AND: [
      search
        ? {
            OR: [
              { user: { name: { contains: search, mode: 'insensitive' } } },
              { user: { username: { contains: search, mode: 'insensitive' } } },
              { user: { school: { contains: search, mode: 'insensitive' } } },
              { competition: { title: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {},
      toRegistrationStatus(status) ? { status: toRegistrationStatus(status) } : {},
      // Jenis pendaftaran: individu vs siswa dari pendaftaran kolektif
      type === 'individual' ? { collectiveStudent: { is: null } } : {},
      type === 'collective' ? { collectiveStudent: { isNot: null } } : {},
    ],
  };

  const [data, total] = await Promise.all([
    prisma.registration.findMany({
      where,
      include: {
        user: true,
        competition: true,
        paymentProof: true,
        collectiveStudent: { include: { payment: true, group: { include: { user: true } } } },
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * perPage,
      take: Number(perPage),
    }),
    prisma.registration.count({ where }),
  ]);

  const [pending, approved, rejected] = await Promise.all([
    prisma.registration.count({ where: { status: 'PENDING' } }),
    prisma.registration.count({ where: { status: 'APPROVED' } }),
    prisma.registration.count({ where: { status: 'REJECTED' } }),
  ]);

  const participants = data.map((r) => {
    const group = r.collectiveStudent?.group ?? null;
    // Kolektif: bukti diambil dari pembayaran rombongan yang mencakup siswa ini
    const payment = r.collectiveStudent?.payment ?? null;
    return {
      id: r.id,
      name: r.user.name,
      username: r.user.username,
      school: r.user.school,
      level: r.level,
      // Pilihan jenjang lomba ini (untuk fitur ubah jenjang oleh admin)
      competitionLevels: r.competition.level,
      mentorName: r.mentorName,
      competition: r.competition.title,
      proofUrl: payment?.fileKey ?? r.paymentProof?.fileKey ?? null,
      uploadedAt: payment?.uploadedAt ?? r.paymentProof?.uploadedAt ?? null,
      creationFile: r.creationFile ?? null,
      status: mapRegistrationStatus(r),
      // Kolektif: pembayaran dikelola per rombongan, bukan per siswa
      registrationType: group ? 'collective' : 'individual',
      collectiveGroupId: group?.id ?? null,
      collectivePaymentId: payment?.id ?? null,
      // Nominal yang seharusnya dibayar, untuk dicocokkan admin dengan bukti.
      // Kolektif memakai snapshot harga di pembayaran rombongan; individu
      // memakai biaya lomba (tanpa diskon).
      amount: payment
        ? {
            total: payment.totalAmount,
            count: payment.studentCount,
            unitPrice: payment.unitPrice,
            discountPerStudent: payment.discountPerStudent,
          }
        : {
            total: r.competition.price,
            count: 1,
            unitPrice: r.competition.price,
            discountPerStudent: 0,
          },
      registrantName: group?.user.name ?? null,
    };
  });

  return {
    data: participants,
    meta: {
      total,
      totalPages: Math.ceil(total / perPage),
    },
    stats: {
      pending,
      approved,
      rejected,
      total: pending + approved + rejected,
    },
  };
};

export const getRegistrationDetail = async (id) => {
  return prisma.registration.findUnique({
    where: { id },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          username: true,
          email: true,
          school: true,
          birthDate: true,
        },
      },
      competition: true,
      paymentProof: true,
      collectiveStudent: { include: { group: true } },
    },
  });
};

// Admin mengoreksi jenjang pendaftaran individu (mis. siswa SMA salah pilih
// SMP). Penugasan ujian jenjang lama di lomba ini dicabut supaya peserta tidak
// tetap mendapat ujian yang salah; ditolak kalau peserta sudah mulai
// mengerjakan ujian berjenjang di lomba ini (nilai & ranking sudah tercatat).
export const updateRegistrationLevel = async (id, level) => {
  const nextLevel = String(level ?? '').trim();
  const registration = await prisma.registration.findUnique({
    where: { id },
    include: { competition: true, collectiveStudent: true },
  });
  if (!registration) throw new Error('Pendaftaran tidak ditemukan');
  if (registration.collectiveStudent) {
    throw new Error(
      'Jenjang siswa kolektif mengikuti jenjang rombongannya, tidak bisa diubah per siswa',
    );
  }
  if (!registration.competition.level.includes(nextLevel)) {
    throw new Error(`Jenjang "${nextLevel}" tidak tersedia di lomba ini`);
  }
  if (registration.level === nextLevel) return { level: nextLevel, removedAssignments: 0 };

  const startedAttempt = await prisma.examAttempt.findFirst({
    where: {
      userId: registration.userId,
      exam: { competitionId: registration.competitionId, level: { not: null } },
    },
    select: { id: true },
  });
  if (startedAttempt) {
    throw new Error(
      'Peserta sudah mengerjakan ujian jenjang lama di lomba ini, jadi jenjangnya tidak bisa diubah lagi',
    );
  }

  return prisma.$transaction(async (tx) => {
    await tx.registration.update({ where: { id }, data: { level: nextLevel } });
    const removed = await tx.examAssignment.deleteMany({
      where: {
        participant: { userId: registration.userId },
        exam: {
          competitionId: registration.competitionId,
          AND: [{ level: { not: null } }, { level: { not: nextLevel } }],
        },
      },
    });
    return { level: nextLevel, removedAssignments: removed.count };
  });
};

export const updateRegistrationStatus = async ({ id, status, rejectionReason }) => {
  const proof = await prisma.paymentProof.findUnique({
    where: { registrationId: id },
  });

  if (!proof) throw new Error('Payment proof not found');

  const statusMap = {
    VERIFIED: 'APPROVED',
    REJECTED: 'REJECTED',
  };

  const registrationStatus = statusMap[status];

  const registration = await prisma.registration.findUnique({
    where: { id },
    include: { user: true },
  });

  await prisma.$transaction(async (tx) => {
    await tx.paymentProof.update({
      where: { id: proof.id },
      data: { status, rejectionReason: status === 'REJECTED' ? rejectionReason : null },
    });
    await tx.registration.update({
      where: { id: proof.registrationId },
      data: { status: registrationStatus },
    });

    if (registrationStatus === 'APPROVED' && registration) {
      await ensureParticipant(tx, registration.user);
    }
  });

  return { message: 'updated' };
};
