export function mapStatus(paymentProof) {
  if (!paymentProof) return 'pending';

  switch (paymentProof.status) {
    case 'VERIFIED':
      return 'verified';
    case 'REJECTED':
      return 'rejected';
    default:
      return 'pending';
  }
}

// Status pendaftaran untuk ditampilkan ke frontend. Pakai status registrasi
// (bukan bukti bayar) karena registrasi siswa dari pendaftaran kolektif tidak
// punya PaymentProof sendiri - pembayarannya ada di CollectivePayment.
export function mapRegistrationStatus(registration) {
  if (!registration) return 'pending';

  switch (registration.status) {
    case 'APPROVED':
      return 'verified';
    case 'REJECTED':
      return 'rejected';
    default:
      return 'pending';
  }
}

const STATUS_FILTER = {
  pending: 'PENDING',
  verified: 'APPROVED',
  rejected: 'REJECTED',
};

// Frontend admin mengirim filter dalam huruf besar (PENDING/VERIFIED/REJECTED)
export const toRegistrationStatus = (status) =>
  STATUS_FILTER[String(status || '').toLowerCase()] ?? null;
