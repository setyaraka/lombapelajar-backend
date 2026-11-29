import express from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/collective.controller.js';

// Pendaftaran kolektif (sisi pendaftar). Endpoint admin ada di admin.routes.
const router = express.Router();

router.use(authMiddleware);

router.get('/me', ctrl.myList);
router.post('/competitions/:competitionId', ctrl.create);
router.get('/:groupId', ctrl.myDetail);
router.post('/:groupId/students', ctrl.addStudents);
router.get('/:groupId/accounts/export', ctrl.exportAccounts);
router.patch('/payments/:paymentId/proof', ctrl.reuploadProof);
router.patch('/students/:studentId', ctrl.updateStudent);

export default router;
