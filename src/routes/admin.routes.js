import express from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { adminOnly } from '../middleware/admin.middleware.js';
import * as ctrl from '../controllers/admin.controller.js';
import * as collectiveCtrl from '../controllers/collective.controller.js';

const router = express.Router();

router.use(authMiddleware, adminOnly);

router.get('/registrations', ctrl.list);
router.get('/registrations/:id', ctrl.detail);
router.patch('/registrations/:id/level', ctrl.updateLevel);
router.patch('/participants/:id/status', ctrl.updateStatus);

// Pendaftaran kolektif
router.get('/collective', collectiveCtrl.adminList);
router.get('/collective/:groupId', collectiveCtrl.adminDetail);
router.get('/collective/:groupId/accounts/export', collectiveCtrl.adminExportAccounts);
router.patch('/collective/:groupId/level', collectiveCtrl.adminUpdateGroupLevel);
router.patch('/collective/payments/:paymentId/status', collectiveCtrl.adminUpdatePaymentStatus);

export default router;
