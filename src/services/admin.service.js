import { ensureParticipant } from '../helper/account.js';
import { mapRegistrationStatus, toRegistrationStatus } from '../helper/normalize.js';
import prisma from '../lib/prisma.js';

export const getAllRegistrations = async (query) => {
  const { page = 1, perPage = 10, search = '', status = '' } = query;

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
