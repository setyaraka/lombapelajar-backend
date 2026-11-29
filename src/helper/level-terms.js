// Istilah yang mengikuti jenjang: jenjang MAHASISWA memakai "mahasiswa",
// "dosen pembimbing", dan "kampus" alih-alih "siswa", "guru pembimbing",
// dan "sekolah". Disamakan dengan helper/levelTerms.ts di frontend.
export const isMahasiswa = (level) =>
  String(level ?? '')
    .trim()
    .toUpperCase() === 'MAHASISWA';

export const getLevelTerms = (level) =>
  isMahasiswa(level)
    ? { student: 'mahasiswa', Student: 'Mahasiswa', school: 'kampus', School: 'Kampus' }
    : { student: 'siswa', Student: 'Siswa', school: 'sekolah', School: 'Sekolah' };
