import { z } from 'zod';

const nonEmptyString = z.string().trim().min(1);
const optionalString = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((v) => v || null);

// Huruf kecil, angka, titik, underscore, strip. 4-30 karakter.
export const USERNAME_REGEX = /^[a-z0-9._-]{4,30}$/;

export const registerUserSchema = z.object({
  name: nonEmptyString,
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      USERNAME_REGEX,
      'Username 4-30 karakter, hanya huruf kecil, angka, titik, underscore, atau strip',
    ),
  email: z
    .union([z.literal(''), z.string().trim().toLowerCase().email('Format email tidak valid')])
    .optional()
    .nullable()
    .transform((v) => v || null),
  password: z.string().min(8, 'Password minimal 8 karakter'),
  birthDate: z.coerce.date().optional().nullable(),
  school: nonEmptyString,
});

export const loginSchema = z.object({
  // Bisa diisi username atau email (akun lama).
  username: nonEmptyString,
  password: nonEmptyString,
});

export const individualRegistrationSchema = z.object({
  level: nonEmptyString,
  mentorName: optionalString,
  // Dipakai hanya kalau akun belum punya nama sekolah; disimpan ke akun
  school: optionalString,
  fileKey: nonEmptyString,
});

export const reuploadProofSchema = z.object({
  fileKey: nonEmptyString,
});

const studentSchema = z.object({
  name: nonEmptyString,
  birthDate: z.coerce.date(),
});

export const collectiveRegistrationSchema = z.object({
  level: nonEmptyString,
  mentorName: optionalString,
  // Dipakai hanya kalau akun pendaftar belum punya nama sekolah; disimpan ke akun
  school: optionalString,
  // Pendaftar ikut sebagai peserta (memakai akunnya sendiri, ikut ditagih)
  includeSelf: z.boolean().optional().default(false),
  // Wajib kalau includeSelf dan akun pendaftar belum punya tanggal lahir
  selfBirthDate: z.coerce.date().optional(),
  students: z.array(studentSchema).min(1, 'Minimal 1 peserta'),
  fileKey: nonEmptyString,
});

export const collectiveAdditionSchema = z.object({
  students: z.array(studentSchema).min(1, 'Minimal 1 peserta'),
  fileKey: nonEmptyString,
});

export const updateStudentSchema = studentSchema.partial();

export const paymentStatusSchema = z
  .object({
    status: z.enum(['VERIFIED', 'REJECTED']),
    // Wajib saat menolak, supaya pendaftar tahu apa yang harus diperbaiki
    rejectionReason: z.string().trim().max(300, 'Alasan maksimal 300 karakter').optional(),
  })
  .refine((d) => d.status !== 'REJECTED' || Boolean(d.rejectionReason), {
    message: 'Alasan penolakan wajib diisi',
    path: ['rejectionReason'],
  });

// Sama seperti schema.parse, tapi error-nya diubah jadi Error biasa dengan
// pesan pertama dari zod, supaya controller bisa langsung mengirim
// err.message ke frontend.
export const parseOrThrow = (schema, data) => {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue.path.join('.');
    const error = new Error(field ? `${field}: ${issue.message}` : issue.message);
    error.status = 400;
    throw error;
  }
  return result.data;
};
