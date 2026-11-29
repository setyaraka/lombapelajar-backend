import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import prisma from '../lib/prisma.js';
import { isUniqueViolation } from '../helper/account.js';
import {
  loginSchema,
  parseOrThrow,
  registerUserSchema,
} from '../validations/registration.validation.js';

const JWT_SECRET = process.env.JWT_SECRET;

// REGISTER
export const registerUser = async (body) => {
  const { name, username, email, password, birthDate, school } = parseOrThrow(
    registerUserSchema,
    body,
  );

  const existUsername = await prisma.user.findUnique({ where: { username } });
  if (existUsername) throw new Error('Username sudah dipakai');

  if (email) {
    const existEmail = await prisma.user.findUnique({ where: { email } });
    if (existEmail) throw new Error('Email sudah dipakai akun lain');
  }

  const hashed = await bcrypt.hash(password, 10);

  // Pengecekan di atas bisa sama-sama lolos kalau dua orang mendaftar dengan
  // username yang sama di saat bersamaan; database (unique) menolak yang
  // kedua, dan pesannya diubah jadi pesan yang sama.
  const user = await prisma.user
    .create({
      data: {
        name,
        username,
        email,
        password: hashed,
        birthDate: birthDate ?? null,
        school,
      },
      select: {
        id: true,
        name: true,
        username: true,
        email: true,
        role: true,
        birthDate: true,
        school: true,
      },
    })
    .catch((err) => {
      if (isUniqueViolation(err, 'username')) throw new Error('Username sudah dipakai');
      if (isUniqueViolation(err, 'email')) throw new Error('Email sudah dipakai akun lain');
      throw err;
    });

  return user;
};

// LOGIN
export const loginUser = async (body) => {
  // Field `username` bisa berisi username atau email (akun lama). Body lama
  // yang masih mengirim `email` tetap diterima.
  const { username: identifier, password } = parseOrThrow(loginSchema, {
    username: body?.username ?? body?.email,
    password: body?.password,
  });
  const normalized = identifier.trim().toLowerCase();

  const user = await prisma.user.findFirst({
    where: { OR: [{ username: normalized }, { email: normalized }] },
  });

  if (!user) throw new Error('Invalid credentials');

  const match = await bcrypt.compare(password, user.password);
  if (!match) throw new Error('Invalid credentials');

  const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });

  const safeUser = await prisma.user.findUnique({
    where: { id: user.id },
    select: {
      id: true,
      name: true,
      username: true,
      email: true,
      school: true,
      role: true,
      // Dipakai form pendaftaran kolektif saat pendaftar ikut sebagai peserta
      birthDate: true,
    },
  });

  return { token, user: safeUser };
};

export const getUserProfile = async (id) => {
  const user = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      username: true,
      email: true,
      school: true,
      role: true,
      // Dipakai form pendaftaran kolektif saat pendaftar ikut sebagai peserta
      birthDate: true,
    },
  });

  if (!user) throw new Error('User not found');

  return user;
};
