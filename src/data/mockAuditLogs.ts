import { SecurityAuditLog } from '../types';

export const INITIAL_AUDIT_LOGS: SecurityAuditLog[] = [
  {
    id: 'log-baseline-1',
    timestamp: '2026-12-01 08:00:00',
    eventType: 'REGISTRY_MODIFIED',
    severity: 'low',
    actorEmail: 'directorate@shule101.edu',
    ipAddress: 'system-init',
    targetResource: '/admin/schools/sch-01',
    details: 'Shule 101 National Registry initialized with Firebase RBAC enforcement.',
    status: 'success',
  },
];
