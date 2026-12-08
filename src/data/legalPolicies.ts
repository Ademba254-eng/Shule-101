export const LEGAL_POLICY_VERSION = '2026-12-01.v1';
export const LEGAL_CONSENT_DOC_ID = '2026_12_01';
export const LEGAL_EFFECTIVE_DATE = 'December 1, 2026';

interface LegalSection {
  id: string;
  title: string;
  paragraphs: string[];
  bullets?: string[];
}

export const PRIVACY_POLICY_SECTIONS: LegalSection[] = [
  {
    id: 'pp-1',
    title: '01. Scope, Roles, and Data Controller Responsibilities',
    paragraphs: [
      'This Privacy Policy explains how Shule 101 ("Platform", "we", "our") and your participating school or educational institution ("School") collect, store, process, and safeguard personal data when you register, sign in, or use the Shule 101 School Information System.',
      'Your enrolling School acts as the primary Data Controller for pupil, parent/guardian, and faculty institutional records, while Shule 101 processes such records strictly on the School’s instructions to deliver academic reporting, attendance tracking, fee ledger administration, and parent-school communications.',
    ],
  },
  {
    id: 'pp-2',
    title: '02. Personal Data Collected for Parents, Pupils, and Teachers',
    paragraphs: [
      'Depending on your authorized portal role, we collect and process only the data strictly necessary for educational administration, student welfare, and account security:',
    ],
    bullets: [
      'Teachers, Staff & Administrators: Full name, institutional email address, optional telephone number, school code and name, department division (Teacher, Finance/Bursar, Principal, or System Admin), assigned classes, and authentication/session security logs.',
      'Parents & Guardians: Full name, email address, telephone number, residential/postal address, guardian relationship, portal access codes, fee payment receipts and transaction references, and direct messages exchanged with school staff.',
      'Pupils / Students (Minors): Full legal name, admission and roll numbers, grade and section, date of birth, gender, emergency blood group information, daily attendance and campus whereabouts logs, Competency-Based Curriculum (CBC) and academic assessment scores, teacher/principal conduct remarks, and tuition/fee billing invoices.',
    ],
  },
  {
    id: 'pp-3',
    title: '03. Lawful Basis & Protection of Children’s / Pupil Data',
    paragraphs: [
      'We process educational and personal data only on documented lawful bases: (a) explicit affirmative user consent recorded prior to accessing the portal, (b) performance of educational services and school enrollment administration, (c) compliance with statutory education and child safeguarding obligations, and (d) legitimate institutional interests in campus safety, attendance verification, and fraud prevention.',
      'Minors (Pupils) do not self-register independent accounts on Shule 101. Pupil data is entered by authorized school personnel and accessed solely by verified school staff within their scoped permissions and by the pupil’s verified parent or legal guardian. We adhere to the Kenya Data Protection Act (2019), Office of the Data Protection Commissioner (ODPC) guidelines, and internationally recognized student privacy principles.',
    ],
  },
  {
    id: 'pp-4',
    title: '04. How We Use Collected Emails & Portal Records',
    paragraphs: [
      'Email addresses and account profiles are used strictly for platform operation and authorized school communication. Shule 101 NEVER sells, rents, or discloses parent, pupil, or teacher data to third-party advertisers, marketers, or data brokers.',
    ],
    bullets: [
      'Account registration, identity verification, password reset recovery links, and multi-factor administrative security alerts.',
      'Generating official CBC report cards, attendance registers, campus whereabouts safety alerts, and verified fee receipts.',
      'Maintaining tamper-evident security audit logs and immutable consent records to protect all parties against unauthorized access or disputes.',
    ],
  },
  {
    id: 'pp-5',
    title: '05. Infrastructure Security, Storage & Access Isolation',
    paragraphs: [
      'Authentication credentials, password recovery flows, and user profile metadata are secured through Google Firebase Authentication and Cloud Firestore with strict role-based security rules that isolate private contact details (email, phone, admission numbers) from general profile metadata. Institutional school ledgers synchronized with edge databases (Cloudflare D1) are transmitted over encrypted TLS/HTTPS connections.',
      'Access is compartmentalized by role: Teachers only access pupils in their assigned classes unless elevated, Finance personnel manage billing and receipts, Parents only view records linked to their verified children, and Directorate Admins require 2-step authentication.',
    ],
  },
  {
    id: 'pp-6',
    title: '06. Data Retention & Deletion',
    paragraphs: [
      'User account metadata, security audit trails, and legal consent records are retained for as long as the account remains active and for a reasonable statutory archive period thereafter to resolve billing, academic transcript, or legal inquiries. Schools control the lifecycle of pupil academic and financial records under their institutional retention policy.',
    ],
  },
  {
    id: 'pp-7',
    title: '07. Your Data Protection Rights',
    paragraphs: [
      'Parents, guardians, teachers, and staff hold enforceable rights regarding their personal data and, where legally authorized, their children’s educational records:',
    ],
    bullets: [
      'Right of Access & Portability: Request confirmation and a readable copy of personal data held in your account.',
      'Right to Rectification: Request correction of inaccurate pupil grades, attendance marks, fee balances, or guardian contact details via your School administration.',
      'Right to Erasure & Restriction: Request deletion or restriction of non-mandatory personal data once statutory school retention obligations no longer apply.',
      'Right to Lodge a Complaint: Raise privacy concerns with your School’s Data Protection Officer, Shule 101 Privacy Support (support@shule101.edu), or the Office of the Data Protection Commissioner (ODPC) / your local supervisory authority.',
    ],
  },
];

export const TERMS_AND_CONDITIONS_SECTIONS: LegalSection[] = [
  {
    id: 'tc-1',
    title: '01. Binding Acceptance of Terms',
    paragraphs: [
      'By creating an account, signing in, checking the affirmative acceptance box, or clicking "I Agree & Proceed to Portal", you enter into a binding agreement with Shule 101 and acknowledge these Terms and Conditions of Service ("Terms") together with the Shule 101 Privacy Policy.',
      'If you do not agree to these Terms and the Privacy Policy in full, you are not authorized to access or use Shule 101 and must decline and exit the platform immediately.',
    ],
  },
  {
    id: 'tc-2',
    title: '02. Eligibility & Role-Based Authorization',
    paragraphs: [
      'Access to Shule 101 is restricted to authorized school personnel (Principals, Teachers, Finance/Bursars, and Directorate Administrators) and verified Parents or Legal Guardians of enrolled pupils.',
    ],
    bullets: [
      'Staff & Teachers warrant that they hold active institutional authorization from their selected School and will access only classes, attendance logs, fee records, and student profiles required for their assigned duties.',
      'Parents & Guardians warrant that they are the lawful parent or legal guardian of the linked pupil(s) and are authorized to view educational records, receive notices, and initiate fee payments.',
    ],
  },
  {
    id: 'tc-3',
    title: '03. Account Security & Credential Confidentiality',
    paragraphs: [
      'You are solely responsible for safeguarding your login email, password, access codes, and any two-factor authentication tokens. You agree never to share your account credentials with unauthorized third parties and to notify your School administrator immediately if you suspect unauthorized access.',
      'When you use the "Forgot password?" feature, reset links are sent exclusively to your verified registered email address via Firebase Authentication.',
    ],
  },
  {
    id: 'tc-4',
    title: '04. Acceptable Use & Strict Pupil Privacy Duties',
    paragraphs: [
      'Because Shule 101 processes sensitive information concerning minor pupils, parents, and educators, all users strictly agree NOT to:',
    ],
    bullets: [
      'Download, screenshot, redistribute, publish, or share pupil academic scores, medical/blood group data, contact numbers, or fee statuses on social media or with unauthorized individuals.',
      'Attempt to bypass role permissions, scrape directory listings, tamper with Firestore/API endpoints, alter academic grades or payment receipts fraudulently, or impersonate another parent, teacher, or administrator.',
      'Upload unlawful, defamatory, or malicious content through direct parent-school messaging threads.',
    ],
  },
  {
    id: 'tc-5',
    title: '05. Electronic Consent Records & Security Audit Trails',
    paragraphs: [
      'You expressly consent to electronic contracting and agree that your affirmative checkbox selection and acceptance action constitute a legally valid electronic signature. Shule 101 records an immutable, server-timestamped Consent Record (linking your user ID, email, role, school ID, policy version, device user-agent, and acceptance timestamp) alongside administrative audit logs as verifiable evidence of compliance and mutual protection.',
    ],
  },
  {
    id: 'tc-6',
    title: '06. Academic Records & Financial Ledger Accuracy',
    paragraphs: [
      'While Shule 101 provides tools for CBC report cards, attendance tracking, and fee payment receipts, official academic certification and institutional fee reconciliation remain the responsibility of the issuing School. Any suspected billing, receipt, or grade discrepancy must be reported promptly to the School’s Finance Office or Principal.',
    ],
  },
  {
    id: 'tc-7',
    title: '07. Intellectual Property & Service Availability',
    paragraphs: [
      'All Shule 101 software, interfaces, brand marks, report templates, and documentation remain the intellectual property of Shule 101. We strive for continuous availability through cloud and edge infrastructure, though scheduled maintenance or upstream network outages may occasionally affect access.',
    ],
  },
  {
    id: 'tc-8',
    title: '08. Limitation of Liability & Indemnification',
    paragraphs: [
      'To the maximum extent permitted by applicable law, Shule 101 provides the platform on an "as available" basis and shall not be liable for indirect, incidental, or consequential damages arising from user credential negligence, inaccurate data entered by third parties, or unauthorized disclosures committed by a user in breach of these Terms.',
      'You agree to indemnify and hold harmless Shule 101 and your participating School from claims, losses, or liabilities resulting directly from your violation of these Terms, misuse of pupil/parent/teacher data, or unauthorized account sharing.',
    ],
  },
  {
    id: 'tc-9',
    title: '09. Governing Law & Policy Updates',
    paragraphs: [
      'These Terms are governed by the laws of the jurisdiction in which the participating School operates (including applicable Republic of Kenya education and data protection statutes where applicable), without regard to conflict-of-law principles.',
      'If material updates are made to the Privacy Policy or Terms and Conditions, Shule 101 will increment the policy version and require fresh affirmative consent before continued portal access.',
    ],
  },
];
