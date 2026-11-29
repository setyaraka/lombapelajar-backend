import crypto from 'crypto';

// Tanpa huruf/angka yang mirip (0/O, 1/l/I) supaya mudah dibaca saat
// password dibagikan ke siswa lewat kertas/WA.
const PASSWORD_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

export const generatePassword = (length = 8) => {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += PASSWORD_CHARS[crypto.randomInt(PASSWORD_CHARS.length)];
  }
  return out;
};

const slugifyName = (name) =>
  name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 20) || 'siswa';

// Username = nama (tanpa spasi) + 4 digit acak, mis. "budisantoso4821".
// Dicek ke tabel User di dalam transaksi yang sama; dicoba ulang kalau
// bentrok. `taken` menampung username yang sudah dipakai di batch yang
// sama tapi belum tersimpan.
export const generateUniqueUsername = async (tx, name, taken = new Set()) => {
  const base = slugifyName(name);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = `${base}${crypto.randomInt(1000, 10000)}`;
    if (taken.has(candidate)) continue;
    const exist = await tx.user.findUnique({ where: { username: candidate } });
    if (!exist) {
      taken.add(candidate);
      return candidate;
    }
  }
  throw new Error('Gagal membuat username unik, coba lagi');
};

// Pelanggaran unique constraint Prisma (P2002) pada kolom tertentu, mis.
// dua proses membuat username yang sama di saat bersamaan.
export const isUniqueViolation = (err, field) => {
  if (err?.code !== 'P2002') return false;
  const target = err.meta?.target;
  const fields = Array.isArray(target) ? target : [String(target ?? '')];
  return fields.some((f) => String(f).includes(field));
};

const generateParticipantNumber = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const rand = crypto.randomInt(1000, 10000);
  return `MTS-${year}${month}${day}-${rand}`;
};

// Profil peserta CBT dibuat saat pendaftaran di-ACC (individu maupun
// kolektif). Satu User hanya punya satu Participant.
export const ensureParticipant = async (tx, user) => {
  const exist = await tx.participant.findUnique({ where: { userId: user.id } });
  if (exist) return exist;

  return tx.participant.create({
    data: {
      userId: user.id,
      name: user.name,
      email: user.email ?? null,
      participantNumber: generateParticipantNumber(),
      isActive: true,
    },
  });
};
