/**
 * Deferred Decommissioning Plan & Read-Only Dry-Run Inventory for Test School `sch-01`
 * ("Shule 101 Academy").
 *
 * SAFETY GUARDRAILS:
 *   - DRY_RUN = true is hard-enforced. This script NEVER deletes, modifies, or mutates
 *     any Firebase Auth account, Firestore document, or Cloudflare D1 row.
 *   - Institutional governance collections (/admins, /admin_security, /admin_audit_logs,
 *     /admin_revocations) and the Root Super Administrator (`kFi7bEcoEzPsp2c9hwMTBIG58V42`,
 *     `adembadickson@gmail.com`) are explicitly protected and MUST NEVER be deleted.
 *
 * Usage:
 *   npx tsx scripts/plan-decommission-sch01.ts
 *   npx tsx scripts/plan-decommission-sch01.ts --live-count   (optional read-only count scan if IAM is configured)
 */

import {
  ROOT_ADMIN_EMAIL,
  ROOT_ADMIN_UID,
  getFirebaseAdminClients,
  isAdminSdkIamError,
} from '../server/firebaseAdmin';

export const DRY_RUN = true as const;
export const TARGET_TEST_SCHOOL_ID = 'sch-01' as const;
export const TARGET_TEST_SCHOOL_NAME = 'Shule 101 Academy' as const;

export interface DecommissionCollectionPlan {
  order: number;
  store: 'firestore' | 'cloudflare_d1';
  target: string;
  filterCondition: string;
  action: 'export_and_delete' | 'archive_or_retain' | 'conditional_cleanup';
  notes: string;
}

export const SCH01_DECOMMISSION_PLAN = {
  dryRunEnforced: DRY_RUN,
  targetSchool: {
    schoolId: TARGET_TEST_SCHOOL_ID,
    schoolName: TARGET_TEST_SCHOOL_NAME,
    status: 'DEFERRED_NOT_EXECUTED',
    rationale:
      'Test institution created during initial build verification; Root Super Admin now operates independently of any school.',
  },
  prerequisitesBeforeExecution: [
    'Confirm Root Super Administrator access (UID kFi7bEcoEzPsp2c9hwMTBIG58V42) operates smoothly with zero sch-01 dependencies.',
    'Confirm at least one permanent production school exists (if needed by operational users) and permanent staff/parents are migrated off sch-01.',
    'Export a full JSON/SQL backup of all sch-01 Firestore documents and Cloudflare D1 rows to offline archival storage.',
    'Obtain explicit operator approval before running any future destructive cleanup script.',
  ],
  preservedInstitutionalRecords: [
    `Firebase Auth user UID ${ROOT_ADMIN_UID} (${ROOT_ADMIN_EMAIL}, emailVerified: true)`,
    '/admins/* (all Directorate Super, System, and Department Administrators)',
    '/admin_security/* (succession_config, recovery_config, recovery_lockout)',
    '/admin_audit_logs/* (immutable institutional governance audit trail)',
    '/admin_revocations/* (active token revocation markers)',
    `/user_directory/${ROOT_ADMIN_UID} and all institutional admin entries (role == 'admin')`,
    `/users/${ROOT_ADMIN_UID}/private/* and /users/${ROOT_ADMIN_UID}/consent/*`,
    'All non-sch-01 permanent schools (e.g. sch-02+) and cloudflare_sync_meta',
  ],
  firestoreCollectionsToDecommission: [
    {
      order: 1,
      store: 'firestore',
      target: 'attendance',
      filterCondition: `schoolId == '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Daily attendance records scoped strictly to sch-01.',
    },
    {
      order: 2,
      store: 'firestore',
      target: 'academic_records',
      filterCondition: `schoolId == '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Term grades & CBC assessments scoped strictly to sch-01.',
    },
    {
      order: 3,
      store: 'firestore',
      target: 'fee_invoices',
      filterCondition: `schoolId == '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Test fee invoices & payment histories for sch-01.',
    },
    {
      order: 4,
      store: 'firestore',
      target: 'message_threads',
      filterCondition: `schoolId == '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Parent-teacher message threads and nested message subcollections for sch-01.',
    },
    {
      order: 5,
      store: 'firestore',
      target: 'announcements',
      filterCondition: `schoolId == '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'School circulars published under sch-01.',
    },
    {
      order: 6,
      store: 'firestore',
      target: 'parent_student_links',
      filterCondition: `schoolId == '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Guardian-to-student ownership bindings scoped strictly to sch-01.',
    },
    {
      order: 7,
      store: 'firestore',
      target: 'students',
      filterCondition: `schoolId == '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Test student profiles scoped to sch-01.',
    },
    {
      order: 8,
      store: 'firestore',
      target: 'school_memberships',
      filterCondition: `schoolId == '${TARGET_TEST_SCHOOL_ID}' AND empty authorizedSchoolIds outside sch-01`,
      action: 'conditional_cleanup',
      notes: 'Remove sch-01 from authorizedSchoolIds first; delete only test-only sch-01 memberships (never admins).',
    },
    {
      order: 9,
      store: 'firestore',
      target: 'user_directory & users/{uid}',
      filterCondition: `schoolId == '${TARGET_TEST_SCHOOL_ID}' AND role != 'admin'`,
      action: 'conditional_cleanup',
      notes:
        'ONLY test non-admin users exclusively tied to sch-01 (and remove any stale public/profile created during testing for institutional admins without touching /admins or private/consent docs).',
    },
    {
      order: 10,
      store: 'firestore',
      target: `schools/${TARGET_TEST_SCHOOL_ID}`,
      filterCondition: `document ID == '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Delete test school root document last after child collections are archived and cleared.',
    },
  ] satisfies DecommissionCollectionPlan[],
  cloudflareD1TablesToDecommission: [
    {
      order: 1,
      store: 'cloudflare_d1',
      target: 'attendance',
      filterCondition: `WHERE school_id = '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Child FK to schools(id) and students(id).',
    },
    {
      order: 2,
      store: 'cloudflare_d1',
      target: 'academic_records',
      filterCondition: `WHERE school_id = '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Child FK to schools(id) and students(id).',
    },
    {
      order: 3,
      store: 'cloudflare_d1',
      target: 'fee_invoices',
      filterCondition: `WHERE school_id = '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Child FK to schools(id) and students(id).',
    },
    {
      order: 4,
      store: 'cloudflare_d1',
      target: 'announcements',
      filterCondition: `WHERE school_id = '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Child FK to schools(id).',
    },
    {
      order: 5,
      store: 'cloudflare_d1',
      target: 'parent_student_links',
      filterCondition: `WHERE school_id = '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Child FK to schools(id) and students(id).',
    },
    {
      order: 6,
      store: 'cloudflare_d1',
      target: 'user_access_grants',
      filterCondition: `WHERE school_id = '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'conditional_cleanup',
      notes: 'Delete only non-admin test grants limited to sch-01.',
    },
    {
      order: 7,
      store: 'cloudflare_d1',
      target: 'students',
      filterCondition: `WHERE school_id = '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Test pupils belonging to sch-01.',
    },
    {
      order: 8,
      store: 'cloudflare_d1',
      target: 'security_audit_logs',
      filterCondition: `WHERE school_id = '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'archive_or_retain',
      notes: 'Archive to JSON/cold storage before any optional purge; keep institutional (school_id IS NULL) rows.',
    },
    {
      order: 9,
      store: 'cloudflare_d1',
      target: 'schools',
      filterCondition: `WHERE id = '${TARGET_TEST_SCHOOL_ID}'`,
      action: 'export_and_delete',
      notes: 'Remove test school row last after verifying zero remaining permanent references.',
    },
  ] satisfies DecommissionCollectionPlan[],
};

async function scanReadOnlyFirestoreCounts(): Promise<Record<string, number | string>> {
  const { adminDb } = getFirebaseAdminClients();
  const counts: Record<string, number | string> = {};

  const schoolScopedCollections = [
    'students',
    'attendance',
    'academic_records',
    'fee_invoices',
    'message_threads',
    'announcements',
    'school_memberships',
    'parent_student_links',
  ];

  const schoolDoc = await adminDb.collection('schools').doc(TARGET_TEST_SCHOOL_ID).get();
  counts[`schools/${TARGET_TEST_SCHOOL_ID}`] = schoolDoc.exists ? 1 : 0;

  for (const colName of schoolScopedCollections) {
    const snap = await adminDb
      .collection(colName)
      .where('schoolId', '==', TARGET_TEST_SCHOOL_ID)
      .get();
    counts[`${colName} (schoolId=${TARGET_TEST_SCHOOL_ID})`] = snap.size;
  }

  const dirSnap = await adminDb
    .collection('user_directory')
    .where('schoolId', '==', TARGET_TEST_SCHOOL_ID)
    .get();
  const nonAdminDir = dirSnap.docs.filter((d) => d.data()?.role !== 'admin');
  const adminWithLegacySchool = dirSnap.docs.filter((d) => d.data()?.role === 'admin');
  counts[`user_directory (non-admin schoolId=${TARGET_TEST_SCHOOL_ID})`] = nonAdminDir.length;
  counts[`user_directory (admin with legacy sch-01 association to strip)`] =
    adminWithLegacySchool.length;

  return counts;
}

async function main() {
  if (!DRY_RUN) {
    throw new Error('Safety violation: DRY_RUN must remain true.');
  }

  console.log('=== Shule 101 Deferred Decommissioning Plan (DRY-RUN ONLY, NO MUTATIONS) ===');
  console.log(JSON.stringify(SCH01_DECOMMISSION_PLAN, null, 2));

  if (process.argv.includes('--live-count')) {
    console.log('\nAttempting read-only Firestore sch-01 document count scan...');
    try {
      const counts = await scanReadOnlyFirestoreCounts();
      console.log('Live Read-Only Firestore Counts:');
      console.log(JSON.stringify(counts, null, 2));
    } catch (err) {
      console.warn(
        'Read-only live scan skipped:',
        isAdminSdkIamError(err)
          ? 'GCP IAM credentials (roles/datastore.user) not yet granted in this environment.'
          : err instanceof Error
          ? err.message
          : String(err)
      );
    }
  }
}

const isDirectEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.includes('plan-decommission-sch01');

if (isDirectEntry) {
  void main();
}
