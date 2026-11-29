// Potongan per siswa untuk pendaftaran kolektif berdasarkan setting diskon
// lomba. Siswa susulan tidak memakai fungsi ini (selalu tanpa diskon).
export const getDiscountPerStudent = (competition, studentCount) => {
  const { discountEnabled, discountMinStudents, discountType, discountValue, price } = competition;

  if (!discountEnabled || !discountType || !discountValue) return 0;
  if (!discountMinStudents || studentCount < discountMinStudents) return 0;

  const discount =
    discountType === 'PERCENT' ? Math.round((price * discountValue) / 100) : discountValue;

  return Math.min(Math.max(discount, 0), price);
};

export const calculateCollectiveTotal = (
  competition,
  studentCount,
  { isAddition = false } = {},
) => {
  const unitPrice = competition.price;
  const discountPerStudent = isAddition ? 0 : getDiscountPerStudent(competition, studentCount);

  return {
    studentCount,
    unitPrice,
    discountPerStudent,
    totalAmount: (unitPrice - discountPerStudent) * studentCount,
  };
};

export const isRegistrationOpen = (competition) => new Date(competition.deadline) >= new Date();
