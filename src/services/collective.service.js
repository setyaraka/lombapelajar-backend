import bcrypt from 'bcrypt';
import ExcelJS from 'exceljs';
import prisma from '../lib/prisma.js';
import { ensureParticipant, generatePassword, generateUniqueUsername } from '../helper/account.js';
import { calculateCollectiveTotal, isRegistrationOpen } from '../helper/pricing.js';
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
      username: s.username,
      initialPassword: s.initialPassword,
      accountCreated: Boolean(s.userId),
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
  if (!registrant?.school) {
    throw new Error('Nama sekolah pendaftar belum diisi di akun');
  }

  const pricing = calculateCollectiveTotal(competition, data.students.length);

  const group = await prisma.$transaction(async (tx) => {
    const created = await tx.collectiveGroup.create({
      data: {
        competitionId,
        userId,
        level: data.level,
        school: registrant.school,
        mentorName: data.mentorName,
      },
    });

    const payment = await tx.collectivePayment.create({
      data: { groupId: created.id, fileKey: data.fileKey, ...pricing },
    });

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

// Siswa susulan: hanya setelah pembayaran pertama di-ACC dan selama
// pendaftaran masih dibuka. Harga normal per siswa, tanpa diskon.
export const addStudents = async (userId, groupId, body) => {
  const data = parseOrThrow(collectiveAdditionSchema, body);
  const group = await getOwnedGroup(userId, groupId);

  if (!isRegistrationOpen(group.competition)) {
    throw new Error('Pendaftaran lomba ini sudah ditutup');
  }
  if (!group.payments.some((p) => p.status === 'VERIFIED')) {
    throw new Error('Siswa susulan bisa ditambahkan setelah pembayaran pertama di-ACC admin');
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
    data: { fileKey, status: 'PENDING', uploadedAt: new Date(), reviewedAt: null },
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
  if (!student || student.group.userId !== userId) throw notFound('Siswa tidak ditemukan');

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
  const worksheet = workbook.addWorksheet('Akun Siswa');

  worksheet.columns = [
    { header: 'No', key: 'no', width: 6 },
    { header: 'Nama Siswa', key: 'name', width: 30 },
    { header: 'Tanggal Lahir', key: 'birthDate', width: 16 },
    { header: 'Jenjang', key: 'level', width: 10 },
    { header: 'Sekolah', key: 'school', width: 30 },
    { header: 'Username', key: 'username', width: 22 },
    { header: 'Password', key: 'password', width: 16 },
  ];
  worksheet.getRow(1).font = { bold: true };

  group.students
    .filter((s) => s.username)
    .forEach((s, index) => {
      worksheet.addRow({
        no: index + 1,
        name: s.name,
        birthDate: new Date(s.birthDate).toLocaleDateString('id-ID'),
        level: group.level,
        school: group.school,
        username: s.username,
        password: s.initialPassword,
      });
    });

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader('Content-Disposition', 'attachment; filename="akun-siswa.xlsx"');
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
export const adminUpdatePaymentStatus = async (paymentId, body) => {
  const { status } = parseOrThrow(paymentStatusSchema, body);

  const payment = await prisma.collectivePayment.findUnique({
    where: { id: paymentId },
    include: { group: true, students: true },
  });
  if (!payment) throw notFound('Pembayaran tidak ditemukan');
  if (payment.status !== 'PENDING') {
    throw new Error('Pembayaran ini sudah diproses sebelumnya');
  }

  if (status === 'REJECTED') {
    await prisma.collectivePayment.update({
      where: { id: paymentId },
      data: { status: 'REJECTED', reviewedAt: new Date() },
    });
    return adminGetGroup(payment.groupId);
  }

  // Hash password di luar transaksi: bcrypt lambat (~puluhan ms per
  // password), dan transaksi interaktif Prisma punya batas waktu.
  const students = payment.students.filter((s) => !s.userId);
  const credentials = await Promise.all(
    students.map(async (s) => {
      const password = generatePassword();
      return { student: s, password, hashed: await bcrypt.hash(password, 10) };
    }),
  );

  const { group } = payment;

  await prisma.$transaction(
    async (tx) => {
      const taken = new Set();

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

      await tx.collectivePayment.update({
        where: { id: paymentId },
        data: { status: 'VERIFIED', reviewedAt: new Date() },
      });
    },
    { timeout: 30000 },
  );

  return adminGetGroup(payment.groupId);
};
