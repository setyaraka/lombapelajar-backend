import bcrypt from 'bcrypt';
import ExcelJS from 'exceljs';
import prisma from '../lib/prisma.js';
import {
  ensureParticipant,
  generatePassword,
  generateUniqueUsername,
  isUniqueViolation,
} from '../helper/account.js';
import { calculateCollectiveTotal, isRegistrationOpen } from '../helper/pricing.js';
import { getLevelTerms } from '../helper/level-terms.js';
import {
  collectiveAdditionSchema,
  collectiveRegistrationSchema,
  parseOrThrow,
  paymentStatusSchema,
  reuploadProofSchema,
  updateStudentSchema,
} from '../validations/registration.validation.js';

// Pendaftaran kolektif: satu pendaftar mendaftarkan banyak siswa dari satu
// sekolah dengan satu jenjang. Alurnya per pembayaran (CollectivePayment):
// upload bukti -> admin ACC -> akun siswa dibuat otomatis. Siswa susulan
// membuat pembayaran baru tanpa diskon.

const notFound = (message = 'Pendaftaran kolektif tidak ditemukan') => {
  const error = new Error(message);
  error.status = 404;
  return error;
};

const groupInclude = {
  competition: {
    select: {
      id: true,
      title: true,
      price: true,
      deadline: true,
      whatsapp: true,
      bankName: true,
      bankNumber: true,
      bankHolder: true,
      qris: true,
      // Untuk info "siswa tambahan tidak dapat diskon" di halaman pendaftar
      discountEnabled: true,
      // Pilihan jenjang saat admin mengubah jenjang rombongan
      level: true,
    },
  },
  user: { select: { id: true, name: true, username: true, email: true } },
  payments: { orderBy: { createdAt: 'asc' } },
  students: { orderBy: { createdAt: 'asc' } },
};

// Status ringkas satu rombongan untuk tabel/list.
const summarizeStatus = (payments) => {
  if (payments.some((p) => p.status === 'PENDING')) return 'pending';
  const latest = payments[payments.length - 1];
  if (latest?.status === 'REJECTED') return 'rejected';
  return 'verified';
};

// Password awal hanya dikirim ke pemilik rombongan / admin, dan hanya untuk
// siswa yang pembayarannya sudah di-ACC.
const mapGroup = (group) => {
  const paymentStatus = new Map(group.payments.map((p) => [p.id, p.status]));
  return {
    id: group.id,
    competition: group.competition,
    registrant: group.user,
    level: group.level,
    school: group.school,
    mentorName: group.mentorName,
    createdAt: group.createdAt,
    status: summarizeStatus(group.payments),
    registrationOpen: isRegistrationOpen(group.competition),
    payments: group.payments,
    students: group.students.map((s) => ({
      id: s.id,
      paymentId: s.paymentId,
      name: s.name,
      birthDate: s.birthDate,
      paymentStatus: paymentStatus.get(s.paymentId),
      isRegistrant: s.isRegistrant,
      // Pendaftar memakai akunnya sendiri: username dari akun, tanpa password awal
      username: s.isRegistrant ? (s.registrationId ? group.user.username : null) : s.username,
      initialPassword: s.isRegistrant ? null : s.initialPassword,
      accountCreated: s.isRegistrant ? Boolean(s.registrationId) : Boolean(s.userId),
    })),
  };
};

const getOwnedGroup = async (userId, groupId) => {
  const group = await prisma.collectiveGroup.findUnique({
    where: { id: groupId },
    include: groupInclude,
  });
  if (!group || group.userId !== userId) throw notFound();
  return group;
};

export const createCollectiveRegistration = async (userId, competitionId, body) => {
  const data = parseOrThrow(collectiveRegistrationSchema, body);

  const [competition, registrant] = await Promise.all([
    prisma.competition.findUnique({ where: { id: competitionId } }),
    prisma.user.findUnique({ where: { id: userId } }),
  ]);

  if (!competition) throw notFound('Competition not found');
  if (!isRegistrationOpen(competition)) throw new Error('Pendaftaran lomba ini sudah ditutup');
  if (competition.level.length > 0 && !competition.level.includes(data.level)) {
    throw new Error('Jenjang tidak tersedia untuk lomba ini');
  }
  // Sekolah ikut akun pendaftar; isian form hanya untuk akun yang belum punya
  // nama sekolah (mis. akun admin hasil seed) dan ikut disimpan ke akun.
  const school = registrant?.school || data.school;
  if (!school) throw new Error(`Nama ${getLevelTerms(data.level).school} wajib diisi`);

  // Satu rombongan per jenjang: siswa jenjang yang sama ditambahkan ke
  // rombongan yang sudah ada, bukan rombongan baru.
  const existing = await prisma.collectiveGroup.findFirst({
    where: { userId, competitionId, level: data.level },
  });
  if (existing) {
    throw new Error(
      `Kamu sudah punya pendaftaran kolektif jenjang ${data.level} untuk lomba ini. Tambahkan ${getLevelTerms(data.level).student} di halaman pendaftaran kolektif tersebut.`,
    );
  }

  // Pendaftar ikut sebagai peserta: tidak boleh sudah jadi peserta lomba ini
  // (individu yang masih menunggu/diterima, atau rombongan lain). Pendaftaran
  // individu yang DITOLAK diganti dengan keikutsertaan di rombongan ini.
  let selfBirthDate = null;
  let rejectedIndividual = null;
  if (data.includeSelf) {
    selfBirthDate = registrant.birthDate ?? data.selfBirthDate ?? null;
    if (!selfBirthDate) throw new Error('Tanggal lahir kamu wajib diisi');

    const [individual, inGroup] = await Promise.all([
      prisma.registration.findFirst({ where: { userId, competitionId } }),
      prisma.collectiveStudent.findFirst({ where: { userId, group: { competitionId } } }),
    ]);
    if (inGroup || (individual && individual.status !== 'REJECTED')) {
      throw new Error('Kamu sudah terdaftar sebagai peserta di lomba ini');
    }
    rejectedIndividual = individual;
  }

  const pricing = calculateCollectiveTotal(
    competition,
    data.students.length + (data.includeSelf ? 1 : 0),
  );

  const group = await prisma.$transaction(async (tx) => {
    const userUpdate = {
      ...(!registrant?.school ? { school } : {}),
      ...(data.includeSelf && !registrant.birthDate ? { birthDate: selfBirthDate } : {}),
    };
    if (Object.keys(userUpdate).length > 0) {
      await tx.user.update({ where: { id: userId }, data: userUpdate });
    }

    if (rejectedIndividual) {
      await tx.paymentProof.deleteMany({ where: { registrationId: rejectedIndividual.id } });
      await tx.registration.delete({ where: { id: rejectedIndividual.id } });
    }

    const created = await tx.collectiveGroup.create({
      data: {
        competitionId,
        userId,
        level: data.level,
        school,
        mentorName: data.mentorName,
      },
    });

    const payment = await tx.collectivePayment.create({
      data: { groupId: created.id, fileKey: data.fileKey, ...pricing },
    });

    // Dibuat lebih dulu supaya pendaftar tampil paling atas di daftar siswa
    if (data.includeSelf) {
      await tx.collectiveStudent.create({
        data: {
          groupId: created.id,
          paymentId: payment.id,
          name: registrant.name,
          birthDate: selfBirthDate,
          isRegistrant: true,
          userId,
        },
      });
    }

    await tx.collectiveStudent.createMany({
      data: data.students.map((s) => ({
        groupId: created.id,
        paymentId: payment.id,
        name: s.name,
        birthDate: s.birthDate,
      })),
    });

    return created;
  });

  return getMyGroup(userId, group.id);
};

export const listMyGroups = async (userId, query = {}) => {
  const groups = await prisma.collectiveGroup.findMany({
    where: {
      userId,
      ...(query.competitionId ? { competitionId: query.competitionId } : {}),
    },
    include: groupInclude,
    orderBy: { createdAt: 'desc' },
  });
  return groups.map(mapGroup);
};

export const getMyGroup = async (userId, groupId) => mapGroup(await getOwnedGroup(userId, groupId));

// Tambah siswa ke rombongan: boleh sebelum maupun sesudah pembayaran awal
// di-ACC (asal pembayaran awal tidak sedang ditolak), selama pendaftaran
// masih dibuka. Dibayar terpisah dengan harga normal per siswa, tanpa diskon.
export const addStudents = async (userId, groupId, body) => {
  const data = parseOrThrow(collectiveAdditionSchema, body);
  const group = await getOwnedGroup(userId, groupId);

  if (!isRegistrationOpen(group.competition)) {
    throw new Error('Pendaftaran lomba ini sudah ditutup');
  }
  const initialPayment = group.payments.find((p) => !p.isAddition);
  if (initialPayment?.status === 'REJECTED') {
    throw new Error(
      `Upload ulang bukti pembayaran awal dulu sebelum menambah ${getLevelTerms(group.level).student}`,
    );
  }

  const pricing = calculateCollectiveTotal(group.competition, data.students.length, {
    isAddition: true,
  });

  await prisma.$transaction(async (tx) => {
    const payment = await tx.collectivePayment.create({
      data: { groupId, fileKey: data.fileKey, isAddition: true, ...pricing },
    });

    await tx.collectiveStudent.createMany({
      data: data.students.map((s) => ({
        groupId,
        paymentId: payment.id,
        name: s.name,
        birthDate: s.birthDate,
      })),
    });
  });

  return getMyGroup(userId, groupId);
};

export const reuploadCollectiveProof = async (userId, paymentId, body) => {
  const { fileKey } = parseOrThrow(reuploadProofSchema, body);

  const payment = await prisma.collectivePayment.findUnique({
    where: { id: paymentId },
    include: { group: { include: { competition: true } } },
  });

  if (!payment || payment.group.userId !== userId) throw notFound('Pembayaran tidak ditemukan');
  if (payment.status !== 'REJECTED') {
    throw new Error('Bukti pembayaran hanya bisa diunggah ulang setelah ditolak admin');
  }
  if (!isRegistrationOpen(payment.group.competition)) {
    throw new Error('Pendaftaran lomba ini sudah ditutup');
  }

  await prisma.collectivePayment.update({
    where: { id: paymentId },
    data: {
      fileKey,
      status: 'PENDING',
      rejectionReason: null,
      uploadedAt: new Date(),
      reviewedAt: null,
    },
  });

  return getMyGroup(userId, payment.groupId);
};

// Ubah data siswa (mis. salah ketik nama). Kalau akunnya sudah dibuat,
// nama/tanggal lahir di akun dan profil peserta CBT ikut diperbarui.
export const updateStudent = async (userId, studentId, body) => {
  const data = parseOrThrow(updateStudentSchema, body);

  const student = await prisma.collectiveStudent.findUnique({
    where: { id: studentId },
    include: { group: true },
  });
  if (!student || student.group.userId !== userId) throw notFound('Peserta tidak ditemukan');
  if (student.isRegistrant) throw new Error('Data dirimu diubah lewat profil akun');

  await prisma.$transaction(async (tx) => {
    await tx.collectiveStudent.update({ where: { id: studentId }, data });

    if (student.userId) {
      await tx.user.update({ where: { id: student.userId }, data });
      if (data.name) {
        await tx.participant.updateMany({
          where: { userId: student.userId },
          data: { name: data.name },
        });
      }
    }
  });

  return getMyGroup(userId, student.groupId);
};

const writeAccountsWorkbook = async (group, res) => {
  const workbook = new ExcelJS.Workbook();
  const terms = getLevelTerms(group.level);
  const worksheet = workbook.addWorksheet(`Akun ${terms.Student}`);

  worksheet.columns = [
    { header: 'No', key: 'no', width: 6 },
    { header: `Nama ${terms.Student}`, key: 'name', width: 30 },
    { header: 'Tanggal Lahir', key: 'birthDate', width: 16 },
    { header: 'Jenjang', key: 'level', width: 12 },
    { header: terms.School, key: 'school', width: 30 },
    { header: 'Username', key: 'username', width: 22 },
    { header: 'Password', key: 'password', width: 16 },
  ];
  worksheet.getRow(1).font = { bold: true };

  group.students
    .filter((s) => (s.isRegistrant ? s.registrationId : s.username))
    .forEach((s, index) => {
      worksheet.addRow({
        no: index + 1,
        name: s.name,
        birthDate: new Date(s.birthDate).toLocaleDateString('id-ID'),
        level: group.level,
        school: group.school,
        username: s.isRegistrant ? group.user.username : s.username,
        password: s.isRegistrant ? '(akun pendaftar sendiri)' : s.initialPassword,
      });
    });

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader('Content-Disposition', `attachment; filename="akun-${terms.student}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
};

export const exportMyGroupAccounts = async (userId, groupId, res) => {
  const group = await getOwnedGroup(userId, groupId);
  await writeAccountsWorkbook(group, res);
};

// ===== Admin =====

export const adminListGroups = async (query = {}) => {
  const page = Number(query.page) || 1;
  const perPage = Number(query.perPage) || 10;
  const search = query.search || '';
  const status = query.status || '';

  const statusFilter = {
    pending: { payments: { some: { status: 'PENDING' } } },
    rejected: {
      payments: { some: { status: 'REJECTED' }, none: { status: 'PENDING' } },
    },
    verified: { payments: { every: { status: 'VERIFIED' } } },
  };

  const where = {
    AND: [
      search
        ? {
            OR: [
              { school: { contains: search, mode: 'insensitive' } },
              { user: { name: { contains: search, mode: 'insensitive' } } },
              { competition: { title: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {},
      statusFilter[status] ?? {},
    ],
  };

  const [groups, total] = await Promise.all([
    prisma.collectiveGroup.findMany({
      where,
      include: {
        competition: { select: { id: true, title: true } },
        user: { select: { id: true, name: true, username: true } },
        payments: { orderBy: { createdAt: 'asc' } },
        _count: { select: { students: true } },
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * perPage,
      take: perPage,
    }),
    prisma.collectiveGroup.count({ where }),
  ]);

  return {
    data: groups.map((g) => ({
      id: g.id,
      competition: g.competition.title,
      registrantName: g.user.name,
      school: g.school,
      level: g.level,
      studentCount: g._count.students,
      pendingPayments: g.payments.filter((p) => p.status === 'PENDING').length,
      status: summarizeStatus(g.payments),
      createdAt: g.createdAt,
    })),
    meta: { page, perPage, total, totalPages: Math.ceil(total / perPage) },
  };
};

export const adminGetGroup = async (groupId) => {
  const group = await prisma.collectiveGroup.findUnique({
    where: { id: groupId },
    include: groupInclude,
  });
  if (!group) throw notFound();
  return mapGroup(group);
};

export const adminExportGroupAccounts = async (groupId, res) => {
  const group = await prisma.collectiveGroup.findUnique({
    where: { id: groupId },
    include: groupInclude,
  });
  if (!group) throw notFound();
  await writeAccountsWorkbook(group, res);
};

// ACC pembayaran kolektif: buat akun (User), registrasi APPROVED, dan
// profil peserta CBT untuk tiap siswa di pembayaran tsb.
// Admin mengubah jenjang satu rombongan sekaligus (jenjang dalam satu
// pendaftaran kolektif harus sama). Jenjang pendaftaran semua siswanya ikut
// diubah, dan penugasan ujian jenjang lama di lomba ini dilepas. Ditolak kalau
// ada siswa yang sudah mulai mengerjakan ujian berjenjang di lomba ini.
export const adminUpdateGroupLevel = async (groupId, body) => {
  const nextLevel = String(body?.level ?? '').trim();
  const group = await prisma.collectiveGroup.findUnique({
    where: { id: groupId },
    include: { competition: { select: { level: true } }, students: true },
  });
  if (!group) throw notFound();

  const badRequest = (message) => {
    const error = new Error(message);
    error.status = 400;
    return error;
  };
  if (!group.competition.level.includes(nextLevel)) {
    throw badRequest(`Jenjang "${nextLevel}" tidak tersedia di lomba ini`);
  }
  if (group.level === nextLevel) return { level: nextLevel, removedAssignments: 0 };

  // Satu pendaftar hanya boleh punya satu rombongan per jenjang per lomba
  const duplicate = await prisma.collectiveGroup.findFirst({
    where: {
      userId: group.userId,
      competitionId: group.competitionId,
      level: nextLevel,
      id: { not: group.id },
    },
    select: { id: true },
  });
  if (duplicate) {
    throw badRequest(
      `Pendaftar ini sudah punya rombongan jenjang ${nextLevel} di lomba ini. Tambahkan siswanya ke rombongan tersebut.`,
    );
  }

  const registrationIds = group.students.map((s) => s.registrationId).filter(Boolean);
  const registrations = await prisma.registration.findMany({
    where: { id: { in: registrationIds } },
    select: { userId: true },
  });
  const userIds = [...new Set(registrations.map((r) => r.userId))];

  const started = await prisma.examAttempt.findFirst({
    where: {
      userId: { in: userIds },
      exam: { competitionId: group.competitionId, level: { not: null } },
    },
    select: { id: true },
  });
  if (started) {
    throw badRequest(
      'Ada siswa di rombongan ini yang sudah mengerjakan ujian jenjang lama, jadi jenjangnya tidak bisa diubah lagi',
    );
  }

  return prisma.$transaction(async (tx) => {
    await tx.collectiveGroup.update({ where: { id: group.id }, data: { level: nextLevel } });
    await tx.registration.updateMany({
      where: { id: { in: registrationIds } },
      data: { level: nextLevel },
    });
    const removed = await tx.examAssignment.deleteMany({
      where: {
        participant: { userId: { in: userIds } },
        exam: {
          competitionId: group.competitionId,
          AND: [{ level: { not: null } }, { level: { not: nextLevel } }],
        },
      },
    });
    return { level: nextLevel, removedAssignments: removed.count };
  });
};

export const adminUpdatePaymentStatus = async (paymentId, body) => {
  const { status, rejectionReason } = parseOrThrow(paymentStatusSchema, body);

  const payment = await prisma.collectivePayment.findUnique({
    where: { id: paymentId },
    include: { group: true, students: true },
  });
  if (!payment) throw notFound('Pembayaran tidak ditemukan');
  if (payment.status !== 'PENDING') {
    throw new Error('Pembayaran ini sudah diproses sebelumnya');
  }

  if (status === 'REJECTED') {
    // Hanya kalau masih PENDING (bisa saja baru di-ACC admin lain)
    const rejected = await prisma.collectivePayment.updateMany({
      where: { id: paymentId, status: 'PENDING' },
      data: { status: 'REJECTED', rejectionReason, reviewedAt: new Date() },
    });
    if (rejected.count === 0) throw new Error('Pembayaran ini sudah diproses sebelumnya');
    return adminGetGroup(payment.groupId);
  }

  // Hash password di luar transaksi: bcrypt lambat (~puluhan ms per
  // password), dan transaksi interaktif Prisma punya batas waktu.
  // Pendaftar yang ikut sebagai peserta sudah punya akun: cukup dibuatkan
  // registrasi. Siswa lain dibuatkan akun baru.
  const registrantStudents = payment.students.filter((s) => s.isRegistrant && !s.registrationId);
  const students = payment.students.filter((s) => !s.isRegistrant && !s.userId);
  const credentials = await Promise.all(
    students.map(async (s) => {
      const password = generatePassword();
      return { student: s, password, hashed: await bcrypt.hash(password, 10) };
    }),
  );

  const { group } = payment;

  // Dicoba ulang sekali kalau username bentrok dengan proses lain yang
  // berjalan bersamaan (mis. dua admin ACC di detik yang sama): pengecekan
  // generateUniqueUsername bisa sama-sama lolos, lalu database menolak
  // yang kedua. Transaksi digulung balik, jadi aman diulang dari awal.
  const runApproval = () =>
    prisma.$transaction(
      async (tx) => {
        // "Klaim" pembayaran lebih dulu: kalau ada proses lain (mis. tombol
        // Terima diklik dua kali) yang sudah meng-ACC, baris ini tidak lagi
        // PENDING dan transaksi berhenti, jadi akun siswa tidak dibuat dua kali.
        const claimed = await tx.collectivePayment.updateMany({
          where: { id: paymentId, status: 'PENDING' },
          data: { status: 'VERIFIED', rejectionReason: null, reviewedAt: new Date() },
        });
        if (claimed.count === 0) throw new Error('Pembayaran ini sudah diproses sebelumnya');

        const taken = new Set();

        for (const student of registrantStudents) {
          const user = await tx.user.findUnique({ where: { id: student.userId } });
          if (!user) continue;
          const registration = await tx.registration.create({
            data: {
              userId: user.id,
              competitionId: group.competitionId,
              level: group.level,
              mentorName: group.mentorName,
              status: 'APPROVED',
            },
          });
          await ensureParticipant(tx, user);
          await tx.collectiveStudent.update({
            where: { id: student.id },
            data: { registrationId: registration.id },
          });
        }

        for (const { student, password, hashed } of credentials) {
          const username = await generateUniqueUsername(tx, student.name, taken);

          const user = await tx.user.create({
            data: {
              name: student.name,
              username,
              password: hashed,
              birthDate: student.birthDate,
              school: group.school,
              role: 'PESERTA',
            },
          });

          const registration = await tx.registration.create({
            data: {
              userId: user.id,
              competitionId: group.competitionId,
              level: group.level,
              mentorName: group.mentorName,
              status: 'APPROVED',
            },
          });

          await ensureParticipant(tx, user);

          await tx.collectiveStudent.update({
            where: { id: student.id },
            data: {
              username,
              initialPassword: password,
              userId: user.id,
              registrationId: registration.id,
            },
          });
        }
      },
      { timeout: 30000 },
    );

  try {
    await runApproval();
  } catch (err) {
    if (!isUniqueViolation(err, 'username')) throw err;
    await runApproval();
  }

  return adminGetGroup(payment.groupId);
};
