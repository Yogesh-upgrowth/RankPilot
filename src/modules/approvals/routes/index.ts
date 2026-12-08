import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { decideApprovalBody, idParam, listApprovalsQuery } from '../types';

export const approvalsRouter = Router();

approvalsRouter.use(requireApiKey);
approvalsRouter.use(rateLimit());
approvalsRouter.get('/', validate(listApprovalsQuery, 'query'), asyncHandler(c.list));
approvalsRouter.get('/:id', validate(idParam, 'params'), asyncHandler(c.get));
approvalsRouter.post('/:id/decision', validate(idParam, 'params'), validate(decideApprovalBody), asyncHandler(c.decide));
