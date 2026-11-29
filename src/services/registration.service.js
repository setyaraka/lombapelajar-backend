import prisma from '../lib/prisma.js';
import { isRegistrationOpen } from '../helper/pricing.js';
import {
  individualRegistrationSchema,
  parseOrThrow,
  reuploadProofSchema,
} from '../validations/registration.validation.js';

export const myRegistrations = async (userId) => {
  const data = await prisma.registration.findMany({
    where: { userId },
    include: {
      competition: true,
      paymentProof: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  return data.map((r) => ({
    registrationId: r.id,
    status: r.status,
    competition: {
      id: r.competition.id,
      title: r.competition.title,
      poster: r.competition.poster,
      deadline: r.competition.deadline,
      price: r.competition.price,
    },
    paymentStatus: r.paymentProof?.status ?? null,
  }));
};

export const createRegistrationWithProof = async (userId, competitionId, body) => {
  const data = parseOrThrow(individualRegistrationSchema, body);

  return prisma.$transaction(async (tx) => {
    const comp = await tx.competition.findUnique({
      where: { id: competitionId },
    });
    if (!comp) throw new Error('Competition not found');
    if (!isRegistrationOpen(comp)) throw new Error('Pendaftaran lomba ini sudah ditutup');
    if (comp.level.length > 0 && !comp.level.includes(data.level)) {
      throw new Error('Jenjang tidak tersedia untuk lomba ini');
    }

    const exist = await tx.registration.findFirst({
      where: { userId, competitionId },
    });
    if (exist) throw new Error('You already registered');

    const registration = await tx.registration.create({
      data: {
        userId,
        competitionId,
        level: data.level,
        mentorName: data.mentorName,
      },
    });

    await tx.paymentProof.create({
      data: {
        registrationId: registration.id,
        fileKey: data.fileKey,
      },
    });

    return registration;
  });
};

// Upload ulang bukti bayar setelah ditolak admin. Hanya boleh selama
// pendaftaran lomba belum ditutup (deadline).
export const reuploadPaymentProof = async (userId, registrationId, body) => {
  const { fileKey } = parseOrThrow(reuploadProofSchema, body);

  const registration = await prisma.registration.findUnique({
    where: { id: registrationId },
    include: { competition: true, paymentProof: true },
  });

  if (!registration || registration.userId !== userId) {
    throw new Error('Registration not found');
  }
  if (registration.paymentProof?.status !== 'REJECTED') {
    throw new Error('Bukti pembayaran hanya bisa diunggah ulang setelah ditolak admin');
  }
  if (!isRegistrationOpen(registration.competition)) {
    throw new Error('Pendaftaran lomba ini sudah ditutup');
  }

  return prisma.$transaction(async (tx) => {
    await tx.paymentProof.update({
      where: { registrationId },
      data: { fileKey, status: 'PENDING', uploadedAt: new Date() },
    });
    return tx.registration.update({
      where: { id: registrationId },
      data: { status: 'PENDING' },
    });
  });
};

export const saveCreationFile = async (registrationId, fileKey) => {
  return prisma.registration.update({
    where: { id: registrationId },
    data: {
      creationFile: fileKey,
    },
  });
};
