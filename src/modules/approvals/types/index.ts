import { z } from 'zod';

const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const listApprovalsQuery = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'expired', 'all']).default('pending'),
  siteUrl: z.string().trim().min(3).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListApprovalsQuery = z.infer<typeof listApprovalsQuery>;

export const idParam = z.object({ id: oid });

export const decideApprovalBody = z.object({
  decision: z.enum(['approved', 'rejected']),
  /** what the person checked, or why they rejected it (kept with the decision) */
  note: z.string().trim().max(500).optional(),
  /**
   * Must be true to approve: the person confirms they checked every flagged figure against a current source. The UI
   * shows the claims and asks this explicitly; an approval without it is refused.
   */
  confirmChecked: z.boolean().default(false),
});
export type DecideApprovalBody = z.infer<typeof decideApprovalBody>;

/** Approvals not decided within this many days expire (the page has changed since; the next cycle proposes afresh). */
export const APPROVAL_TTL_DAYS = 21;
