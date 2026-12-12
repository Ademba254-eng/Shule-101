import { provisionRootSuperAdmin, ROOT_ADMIN_EMAIL, ROOT_ADMIN_UID, isAdminSdkIamError } from '../server/firebaseAdmin';

async function main() {
  console.log(`Provisioning initial Root Super Administrator (${ROOT_ADMIN_EMAIL}, UID ${ROOT_ADMIN_UID}) via Firebase Admin SDK...`);
  try {
    const result = await provisionRootSuperAdmin({ source: 'cli' });
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
  } catch (err: any) {
    console.error('Provisioning failed:', err?.message || err);
    if (isAdminSdkIamError(err)) {
      console.error(
        'IAM Hint: Ensure the executing Google Cloud identity or Application Default Credentials has roles/firebaseauth.admin and roles/datastore.user on project utilitarian-buckeye-tg33w.'
      );
    }
    process.exit(1);
  }
}

void main();
