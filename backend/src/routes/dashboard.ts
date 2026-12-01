import { Router } from 'express';
import { asyncHandler, ok } from '../middleware/errorHandler';
import { requireAuth } from '../middleware/auth';
import { getDashboard } from '../services/dashboardService';

const router = Router();
router.use(requireAuth);

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const data = await getDashboard();
    ok(res, data);
  }),
);

export default router;

