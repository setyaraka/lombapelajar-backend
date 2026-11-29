import { mapRegistrationStatus } from '../helper/normalize.js';
import prisma from '../lib/prisma.js';

const getExamStatus = (exam, attempt) => {
  if (!exam) return null;

  const now = new Date();
  // Field tambahan (examTitle/stageName/startAt/endAt) dipakai untuk
  // menampilkan nama & jadwal ujian di sisi peserta (CompetitionDetail).
  // getAllCompetitions tidak include stage, jadi stageName akan null di sana.
  const base = {
    examId: exam.id,
    examTitle: exam.title,
    stageName: exam.stage?.name ?? null,
    startAt: exam.startAt,
    endAt: exam.endAt,
  };

  if (attempt?.status === 'FINISHED')
    return { ...base, status: 'FINISHED', label: 'Sudah selesai' };
  if (exam.startAt > now) return { ...base, status: 'NOT_STARTED', label: 'Belum memenuhi jadwal' };
  if (exam.endAt < now) return { ...base, status: 'SCHEDULE_ENDED', label: 'Jadwal berakhir' };
  if (attempt?.status === 'IN_PROGRESS')
    return { ...base, status: 'IN_PROGRESS', label: 'Sedang berlangsung' };
  return { ...base, status: 'AVAILABLE', label: 'Belum dimulai' };
};

// Untuk kartu list kompetisi: dari semua ujian yang di-assign ke peserta
// pada satu kompetisi (bisa banyak tahap), pilih satu yang paling relevan
// ditampilkan sebagai badge status - prioritas: sedang berlangsung >
// tersedia sekarang > (kalau belum ada keduanya) tahap TERAKHIR yang sudah
// selesai (supaya tidak terkesan belum ada progres padahal tahap
// sebelumnya sudah dikerjakan) > kalau belum ada satupun yang
// selesai/berlangsung, baru fallback ke ujian paling awal yang belum mulai.
const pickCardExamStatus = (schedule) => {
  if (!schedule || schedule.length === 0) return null;

  const inProgress = schedule.find((e) => e.status === 'IN_PROGRESS');
  if (inProgress) return inProgress;

  const available = schedule.find((e) => e.status === 'AVAILABLE');
  if (available) return available;

  const lastFinished = [...schedule].reverse().find((e) => e.status === 'FINISHED');
  if (lastFinished) {
    return {
      ...lastFinished,
      label: `${lastFinished.stageName || lastFinished.examTitle} telah dilaksanakan`,
    };
  }

  return schedule[0];
};

export const getAllCompetitions = async (query, userId) => {
  const page = Number(query.page) || 1;
  const perPage = Number(query.perPage) || 10;
  const search = query.search || '';
  const level = query.level || '';
  const category = query.category || '';
  const joined = query.joined === 'true';

  const where = {
    AND: [
      search ? { title: { contains: search, mode: 'insensitive' } } : {},
      level ? { level: { has: level } } : {},
      category ? { category: { equals: category, mode: 'insensitive' } } : {},
      // "Lomba yang saya ikuti": pendaftaran individu ATAU kolektif milik user
      joined
        ? {
            OR: [
              { registrations: { some: { userId } } },
              { collectiveGroups: { some: { userId } } },
            ],
          }
        : {},
    ],
  };

  const [total, competitions] = await Promise.all([
    prisma.competition.count({ where }),

    prisma.competition.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * perPage,
      take: perPage,
      include: {
        _count: { select: { registrations: true } },

        registrations: userId
          ? {
              where: { userId },
              select: { id: true, creationFile: true },
            }
          : false,
      },
    }),
  ]);

  const now = new Date();

  // Jadwal ujian peserta untuk semua kompetisi di halaman ini, di-fetch
  // sekaligus (1 query, bukan N+1 per kartu) lalu dikelompokkan per
  // competitionId - sama seperti logika di getCompetitionById, supaya
  // badge di kartu list konsisten dengan halaman detail.
  const scheduleByCompetition = new Map();
  if (userId && competitions.length > 0) {
    const participant = await prisma.participant.findUnique({ where: { userId } });

    if (participant) {
      const assignments = await prisma.examAssignment.findMany({
        where: {
          participantId: participant.id,
          exam: { competitionId: { in: competitions.map((c) => c.id) } },
        },
        include: {
          exam: { include: { stage: true } },
          attempts: { where: { userId }, orderBy: { startedAt: 'desc' }, take: 1 },
        },
        orderBy: { exam: { startAt: 'asc' } },
      });

      for (const a of assignments) {
        const list = scheduleByCompetition.get(a.exam.competitionId) || [];
        list.push(getExamStatus(a.exam, a.attempts[0]));
        scheduleByCompetition.set(a.exam.competitionId, list);
      }
    }
  }

  const mapped = competitions.map((c) => ({
    id: c.id,
    title: c.title,
    category: c.category,
    level: c.level,
    deadline: c.deadline,
    participants: c._count.registrations,
    status: c.deadline < now ? 'closed' : 'open',
    poster: c.poster,
    whatsapp: c.whatsapp,

    submitted: userId ? c.registrations.length > 0 : false,
    creationFile: userId && c.registrations[0] ? c.registrations[0].creationFile : null,
    examStatus: pickCardExamStatus(scheduleByCompetition.get(c.id)),
  }));

  return {
    data: mapped,
    page,
    perPage,
    total,
    totalPages: Math.ceil(total / perPage),
  };
};

export const getCompetitionById = async (id, userId) => {
  const competition = await prisma.competition.findUnique({
    where: { id },
    include: {
      requirements: true,
      timelines: true,
      registrations: userId
        ? {
            where: { userId },
            include: { paymentProof: true },
          }
        : false,
    },
  });

  if (!competition) return null;

  // Jadwal ujian peserta untuk kompetisi ini. Tidak bisa lagi hanya ambil
  // 1 ujian terbaru (exams[0]) karena 1 kompetisi bisa punya beberapa tahap,
  // dan 1 tahap bisa punya beberapa ujian - jadi kita ambil dari
  // ExamAssignment (ujian yang benar-benar di-assign ke peserta ybs).
  let examSchedule = [];
  if (userId) {
    const participant = await prisma.participant.findUnique({ where: { userId } });

    if (participant) {
      const assignments = await prisma.examAssignment.findMany({
        where: { participantId: participant.id, exam: { competitionId: id } },
        include: {
          exam: { include: { stage: true } },
          attempts: {
            where: { userId },
            orderBy: { startedAt: 'desc' },
            take: 1,
          },
        },
        orderBy: { exam: { startAt: 'asc' } },
      });

      examSchedule = assignments.map((a) => getExamStatus(a.exam, a.attempts[0]));
    }
  }

  return {
    ...competition,
    submitted: userId ? competition.registrations.length > 0 : false,
    registrationStatus:
      userId && competition.registrations[0]
        ? mapRegistrationStatus(competition.registrations[0])
        : null,
    creationFile:
      userId && competition.registrations[0] ? competition.registrations[0].creationFile : null,
    // Alasan penolakan bukti bayar individu (ditampilkan ke peserta)
    rejectionReason:
      userId && competition.registrations[0]
        ? (competition.registrations[0].paymentProof?.rejectionReason ?? null)
        : null,
    examSchedule,
  };
};

// Body create/update lomba datang dari FormData, jadi semua nilai berupa
// string. Kalau diskon tidak aktif, field lain dikosongkan supaya tidak ada
// sisa setting lama yang ikut terhitung.
const parseDiscount = (body) => {
  const enabled = body.discountEnabled === true || body.discountEnabled === 'true';
  if (!enabled) {
    return {
      discountEnabled: false,
      discountMinStudents: null,
      discountType: null,
      discountValue: null,
    };
  }

  const minStudents = Number(body.discountMinStudents);
  const value = Number(body.discountValue);
  const type = body.discountType;

  if (!['PERCENT', 'NOMINAL'].includes(type)) throw new Error('Jenis diskon tidak valid');
  if (!Number.isInteger(minStudents) || minStudents < 2) {
    throw new Error('Minimal peserta untuk diskon harus angka >= 2');
  }
  if (!Number.isInteger(value) || value <= 0) throw new Error('Nilai diskon harus angka > 0');
  if (type === 'PERCENT' && value > 100) throw new Error('Diskon persen maksimal 100');
  if (type === 'NOMINAL' && value > Number(body.price)) {
    throw new Error('Diskon nominal tidak boleh melebihi harga pendaftaran');
  }

  return {
    discountEnabled: true,
    discountMinStudents: minStudents,
    discountType: type,
    discountValue: value,
  };
};

// Pengaman di sisi server: timeline dengan nama/tanggal kosong ditolak dengan
// pesan yang jelas (sebelumnya jadi error Prisma "Invalid time value").
const toTimelineData = (timeline = []) =>
  timeline.map((t) => {
    const startDate = new Date(t.startDate);
    const endDate = new Date(t.endDate);
    if (!t.title?.trim() || Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      throw new Error(
        `Timeline "${t.title?.trim() || '(tanpa nama)'}" belum lengkap: isi nama tahap dan periode tanggalnya`,
      );
    }
    return { title: t.title.trim(), startDate, endDate };
  });

// Form lomba mengirim deadline berupa tanggal saja ("YYYY-MM-DD"). new Date()
// membaca tanggal tanpa jam sebagai 00:00 UTC (= 07:00 WIB), sehingga lomba
// sudah tertutup sejak pagi di hari deadline. Deadline dianggap berlaku sampai
// akhir hari tersebut (23:59:59 WIB).
const toDeadline = (value) => {
  const text = String(value ?? '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return new Date(`${text}T23:59:59.999+07:00`);
  return new Date(text);
};

export const createCompetition = async (data) => {
  const { requirements, timeline, poster, ...competition } = data;

  return prisma.competition.create({
    data: {
      title: competition.title,
      description: competition.description,
      poster: poster || null,
      level: competition.level,
      category: competition.category,

      deadline: toDeadline(competition.deadline),
      price: Number(competition.price),

      bankName: competition.bankName || null,
      bankNumber: competition.bankNumber || null,
      bankHolder: competition.bankHolder || null,
      qris: competition.qris || null,
      whatsapp: competition.whatsapp || null,
      ...parseDiscount(competition),

      requirements: {
        create: requirements.map((text) => ({ text })),
      },

      timelines: {
        create: toTimelineData(timeline),
      },
    },
    include: {
      requirements: true,
      timelines: true,
    },
  });
};

export const updateCompetition = async (id, body) => {
  return prisma.$transaction(async (tx) => {
    await tx.competitionRequirement.deleteMany({ where: { competitionId: id } });
    await tx.competitionTimeline.deleteMany({ where: { competitionId: id } });

    return tx.competition.update({
      where: { id },
      data: {
        title: body.title,
        description: body.description,
        // "" dari frontend = poster dihapus; undefined = tidak diubah
        poster: body.poster === '' ? null : body.poster,
        level: body.level,
        category: body.category,

        deadline: toDeadline(body.deadline),
        price: Number(body.price),

        bankName: body.bankName || null,
        bankNumber: body.bankNumber || null,
        bankHolder: body.bankHolder || null,
        qris: body.qris || null,
        whatsapp: body.whatsapp || null,
        ...parseDiscount(body),

        requirements: {
          create: body.requirements.map((text) => ({ text })),
        },

        timelines: {
          create: toTimelineData(body.timeline),
        },
      },
      include: { requirements: true, timelines: true },
    });
  });
};

export const deleteCompetition = async (id) => {
  return prisma.$transaction(async (tx) => {
    const registrations = await tx.registration.findMany({
      where: { competitionId: id },
      select: { id: true },
    });

    const registrationIds = registrations.map((r) => r.id);

    if (registrationIds.length > 0) {
      await tx.paymentProof.deleteMany({
        where: { registrationId: { in: registrationIds } },
      });
    }

    await tx.registration.deleteMany({
      where: { competitionId: id },
    });

    await tx.competition.delete({
      where: { id },
    });
  });
};

export const getCompetitionParticipants = async (competitionId, query = {}) => {
  const page = Number(query.page) || 1;
  const perPage = Number(query.perPage) || 10;

  const where = { competitionId };

  const [registrations, total] = await Promise.all([
    prisma.registration.findMany({
      where,
      include: {
        user: true,
        paymentProof: true,
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * perPage,
      take: perPage,
    }),
    prisma.registration.count({ where }),
  ]);

  const mapped = registrations.map((r) => ({
    id: r.id,
    name: r.user.name,
    school: r.user.school,
    level: r.level,
    status: mapRegistrationStatus(r),
  }));

  return {
    data: mapped,
    page,
    perPage,
    total,
    totalPages: Math.ceil(total / perPage),
  };
};

export const uploadJuknisToCompetition = async (competitionId, fileKey) => {
  return await prisma.competition.update({
    where: { id: competitionId },
    data: {
      juknis: fileKey,
    },
  });
};

export const updateAnnouncementInCompetition = async (
  competitionId,
  { announcementPoster, announcementLink },
) => {
  const data = {};
  if (announcementPoster !== undefined) data.announcementPoster = announcementPoster;
  if (announcementLink !== undefined) data.announcementLink = announcementLink;

  return await prisma.competition.update({
    where: { id: competitionId },
    data,
  });
};
