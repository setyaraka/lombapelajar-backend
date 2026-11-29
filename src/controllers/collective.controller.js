import * as service from '../services/collective.service.js';

const handleError = (res, err) => {
  if (!err.status || err.status >= 500) console.error(err);
  res.status(err.status || 400).json({ message: err.message });
};

export const create = async (req, res) => {
  try {
    const data = await service.createCollectiveRegistration(
      req.user.id,
      req.params.competitionId,
      req.body,
    );
    res.json(data);
  } catch (err) {
    handleError(res, err);
  }
};

export const myList = async (req, res) => {
  try {
    res.json(await service.listMyGroups(req.user.id, req.query));
  } catch (err) {
    handleError(res, err);
  }
};

export const myDetail = async (req, res) => {
  try {
    res.json(await service.getMyGroup(req.user.id, req.params.groupId));
  } catch (err) {
    handleError(res, err);
  }
};

export const addStudents = async (req, res) => {
  try {
    res.json(await service.addStudents(req.user.id, req.params.groupId, req.body));
  } catch (err) {
    handleError(res, err);
  }
};

export const reuploadProof = async (req, res) => {
  try {
    res.json(await service.reuploadCollectiveProof(req.user.id, req.params.paymentId, req.body));
  } catch (err) {
    handleError(res, err);
  }
};

export const updateStudent = async (req, res) => {
  try {
    res.json(await service.updateStudent(req.user.id, req.params.studentId, req.body));
  } catch (err) {
    handleError(res, err);
  }
};

export const exportAccounts = async (req, res) => {
  try {
    await service.exportMyGroupAccounts(req.user.id, req.params.groupId, res);
  } catch (err) {
    handleError(res, err);
  }
};

// ===== Admin =====

export const adminList = async (req, res) => {
  try {
    res.json(await service.adminListGroups(req.query));
  } catch (err) {
    handleError(res, err);
  }
};

export const adminDetail = async (req, res) => {
  try {
    res.json(await service.adminGetGroup(req.params.groupId));
  } catch (err) {
    handleError(res, err);
  }
};

export const adminUpdateGroupLevel = async (req, res) => {
  try {
    res.json(await service.adminUpdateGroupLevel(req.params.groupId, req.body));
  } catch (err) {
    handleError(res, err);
  }
};

export const adminUpdatePaymentStatus = async (req, res) => {
  try {
    res.json(await service.adminUpdatePaymentStatus(req.params.paymentId, req.body));
  } catch (err) {
    handleError(res, err);
  }
};

export const adminExportAccounts = async (req, res) => {
  try {
    await service.adminExportGroupAccounts(req.params.groupId, res);
  } catch (err) {
    handleError(res, err);
  }
};
