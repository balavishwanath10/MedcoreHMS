import { Router } from 'express';
import { searchController } from '../controllers/search.controller.js';
import { authenticateToken } from '../middleware/auth.middleware.js';
import { requireTenant } from '../middleware/tenant.middleware.js';

export const searchRouter = Router();

searchRouter.use(authenticateToken, requireTenant);

searchRouter.get('/', searchController.globalSearch.bind(searchController));
