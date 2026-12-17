import React, { useState, useMemo, useEffect, useRef, lazy, Suspense } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  Users,
  Building2,
  FileText,
  Settings,
  CreditCard,
  Lock,
  Unlock,
  LogOut,
  Search,
  Plus,
  Trash2,
  CheckCircle2,
  RefreshCw,
  Copy,
  Check,
  Send,
  Mail,
  School,
  Activity,
  Download,
  Upload,
  Clock,
  Radio,
  X,
  FileSpreadsheet,
  BookOpen,
  DollarSign,
  GraduationCap,
  Phone,
  Receipt,
  ArrowLeft,
  Cloud,
  UserPlus,
  UserMinus,
  Key,
  AlertTriangle,
  BadgeCheck,
  History,
  Pencil,
} from 'lucide-react';
import { Shule101Logo } from './Shule101Logo';
import { useSchool } from '../context/SchoolContext';

const ReceiptCustomizerTab = lazy(() =>
  import('./ReceiptCustomizerTab').then((m) => ({ default: m.ReceiptCustomizerTab }))
);
const CBCReportCardCustomizerTab = lazy(() =>
  import('./CBCReportCardCustomizerTab').then((m) => ({ default: m.CBCReportCardCustomizerTab }))
);
const CloudflareDatabaseTab = lazy(() =>
  import('./CloudflareDatabaseTab').then((m) => ({ default: m.CloudflareDatabaseTab }))
);

const AdminTabFallback: React.FC = () => (
  <div className="flex items-center justify-center py-16 text-xs font-semibold text-slate-400">
    Loading module...
  </div>
);
import {
  UserAccount,
  RegisteredSchool,
  StaffDivision,
  SchoolSubscription,
  ParentStudentMapping,
  SubscriptionTier,
  AdminLevel,
  DepartmentAdminScope,
  FirebaseAdminRecord,
  FirebaseUserDirectoryEntry,
  FirebaseRecoveryConfigStatus,
  FirebaseSuccessionConfig,
  FirebaseAdminAuditEntry,
} from '../types';
import {
  auth,
  ROOT_ADMIN_EMAIL,
  listFirebaseAdmins,
  listFirebaseUserDirectory,
  grantFirebaseAdmin,
  updateFirebaseAdminRole,
  revokeFirebaseAdmin,
  getAdminSecurityConfigStatus,
  rotateAdminRecoveryKey,
  getSuperAdminSuccessionConfig,
  configureSuperAdminSuccession,
  transferSuperAdminLeadership,
  claimSuperAdminSuccession,
  listFirebaseAdminAuditLogs,
  sendFirebasePasswordReset,
  mapFirebaseAuthError,
} from '../firebase';

interface AdminViewProps {
  onExitAdmin: () => void;
  onSimulate403: () => void;
}

type AdminTabId =
  | 'subscriptions'
  | 'schools'
  | 'staff_roles'
  | 'parent_roster'
  | 'receipt_customizer'
  | 'cbc_customizer'
  | 'security'
  | 'governance'
  | 'database';

export const AdminView: React.FC<AdminViewProps> = ({
  onExitAdmin,
  onSimulate403,
}) => {
  const {
    currentUser,
    adminSession,
    logoutAdminSession,
    systemUsers,
    addSystemUser,
    updateSystemUser,
    deleteSystemUser,
    toggleUserLock,
    subscriptions,
    updateSchoolSubscription,
    renewSubscription,
    accessibleParentStudentMappings: parentStudentMappings,
    addParentStudentMapping,
    deleteParentStudentMapping,
    bulkImportParentStudentMappings,
    toggleParentPortalAccess,
    generateParentAccessCode,
    registeredSchools,
    addRegisteredSchool,
    auditLogs,
    logSecurityEvent,
    emergencyBroadcast,
    setEmergencyBroadcast,
  } = useSchool();

  const callerLevel: AdminLevel = adminSession?.adminLevel || 'department_admin';
  const callerScope: DepartmentAdminScope =
    adminSession?.departmentScope || (callerLevel === 'department_admin' ? 'operations' : 'all');
  const isSuperAdmin = callerLevel === 'super_admin';
  const isSystemAdmin = callerLevel === 'system_admin';

  const allowedTabs = useMemo<AdminTabId[]>(() => {
    if (callerLevel === 'super_admin' || callerLevel === 'system_admin') {
      return [
        'subscriptions',
        'schools',
        'staff_roles',
        'parent_roster',
        'receipt_customizer',
        'cbc_customizer',
        'security',
        'governance',
        'database',
      ];
    }
    switch (callerScope) {
      case 'finance':
        return ['subscriptions', 'receipt_customizer'];
      case 'academics':
        return ['cbc_customizer'];
      case 'it_security':
        return ['security'];
      case 'all':
        return ['subscriptions', 'parent_roster', 'receipt_customizer', 'cbc_customizer', 'security'];
      case 'operations':
      default:
        return ['parent_roster'];
    }
  }, [callerLevel, callerScope]);

  // Active Admin Master Navigation Tab
  const [activeAdminTab, setActiveAdminTab] = useState<AdminTabId>(allowedTabs[0] || 'subscriptions');

  useEffect(() => {
    if (!allowedTabs.includes(activeAdminTab) && allowedTabs.length > 0) {
      setActiveAdminTab(allowedTabs[0]);
    }
  }, [allowedTabs, activeAdminTab]);

  // Session timer countdown
  const [sessionRemaining, setSessionRemaining] = useState<number>(7200); // 2 hours

  useEffect(() => {
    const interval = setInterval(() => {
      setSessionRemaining((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const formatSessionTimer = (totalSeconds: number) => {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  };

  // -------------------------------------------------------------
  // 1. SUBSCRIPTION MANAGEMENT STATE
  // -------------------------------------------------------------
  const [subSearchQuery, setSubSearchQuery] = useState('');
  const [subTierFilter, setSubTierFilter] = useState<string>('all');
  const [subStatusFilter, setSubStatusFilter] = useState<string>('all');
  const [editingSubscription, setEditingSubscription] = useState<SchoolSubscription | null>(null);

  const filteredSubscriptions = useMemo(() => {
    const q = subSearchQuery.trim().toLowerCase();
    return (subscriptions || []).filter((sub) => {
      const school = (registeredSchools || []).find((s) => s.id === sub.schoolId);
      const schoolName = school?.name?.toLowerCase() || '';
      const schoolCode = school?.code?.toLowerCase() || '';

      const matchesSearch = !q || schoolName.includes(q) || schoolCode.includes(q) || sub.tier.toLowerCase().includes(q);
      const matchesTier = subTierFilter === 'all' || sub.tier === subTierFilter;
      const matchesStatus = subStatusFilter === 'all' || sub.status === subStatusFilter;

      return matchesSearch && matchesTier && matchesStatus;
    });
  }, [subscriptions, registeredSchools, subSearchQuery, subTierFilter, subStatusFilter]);

  // -------------------------------------------------------------
  // 2. PARENT-TO-STUDENT ROSTER & EXCEL SHEET STATE
  // -------------------------------------------------------------
  const [mappingSearchQuery, setMappingSearchQuery] = useState('');
  const [mappingGradeFilter, setMappingGradeFilter] = useState<string>('all');
  const [mappingStatusFilter, setMappingStatusFilter] = useState<string>('all');
  const [isAddMappingModalOpen, setIsAddMappingModalOpen] = useState(false);
  const [importNotification, setImportNotification] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // New Mapping Form
  const [newMappingForm, setNewMappingForm] = useState({
    studentName: '',
    admissionNumber: '',
    grade: 'Grade 10-A',
    schoolId: registeredSchools?.[0]?.id || 'sch-01',
    guardianName: '',
    guardianEmail: '',
    guardianPhone: '',
    relationship: 'Mother' as 'Mother' | 'Father' | 'Guardian' | 'Sponsor',
  });

  const filteredMappings = useMemo(() => {
    const q = mappingSearchQuery.trim().toLowerCase();
    return (parentStudentMappings || []).filter((m) => {
      const matchesSearch =
        !q ||
        m.studentName.toLowerCase().includes(q) ||
        m.admissionNumber.toLowerCase().includes(q) ||
        m.guardianName.toLowerCase().includes(q) ||
        m.guardianEmail.toLowerCase().includes(q) ||
        m.guardianPhone.toLowerCase().includes(q) ||
        m.accessCode.toLowerCase().includes(q);

      const matchesGrade = mappingGradeFilter === 'all' || m.grade.includes(mappingGradeFilter);
      const matchesStatus = mappingStatusFilter === 'all' || m.portalAccessStatus === mappingStatusFilter;

      return matchesSearch && matchesGrade && matchesStatus;
    });
  }, [parentStudentMappings, mappingSearchQuery, mappingGradeFilter, mappingStatusFilter]);

  // Handle Export Parent Roster to CSV/Excel
  const handleExportParentRosterCSV = () => {
    const headers = [
      'Mapping ID',
      'Admission Number',
      'Student Name',
      'Class / Grade',
      'School ID',
      'Guardian Full Name',
      'Guardian Email',
      'Guardian Phone',
      'Relationship',
      'Portal Access Status',
      'Parent Access Code',
      'Last Portal Login',
    ];

    const rows = filteredMappings.map((m) => [
      m.id,
      m.admissionNumber,
      `"${m.studentName}"`,
      `"${m.grade}"`,
      m.schoolId,
      `"${m.guardianName}"`,
      m.guardianEmail,
      m.guardianPhone,
      m.relationship,
      m.portalAccessStatus,
      m.accessCode,
      m.lastAccessed || 'Never',
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `shule_101_parent_student_roster_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    logSecurityEvent({
      eventType: 'SYSTEM_CACHE_PURGE',
      severity: 'low',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'directorate@shule101.edu',
      ipAddress: 'client-session',
      targetResource: '/admin/parent-mappings/export-csv',
      details: `Exported Parent-to-Student Excel/CSV roster (${filteredMappings.length} mapped pupil entries).`,
      status: 'success',
    });
  };

  // Download Sample CSV Template
  const handleDownloadSampleCSV = () => {
    const template = [
      'Admission Number,Student Name,Grade,Guardian Name,Guardian Email,Guardian Phone,Relationship',
      'ADM-2025-101,Amina Hassan,Grade 10-A,Fatuma Hassan,fatuma.hassan@example.com,+254711002233,Mother',
      'ADM-2025-102,Brian Kipkorir,Grade 9-B,Daniel Kipkorir,daniel.kipkorir@example.com,+254722334455,Father',
      'ADM-2025-103,Faith Mwende,Grade 11-Science,Esther Mwende,esther.mwende@example.com,+254733445566,Guardian',
    ].join('\n');

    const blob = new Blob([template], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', 'shule_101_parent_roster_template.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Handle CSV/Excel File Import
  const handleImportCSVFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!allowedTabs.includes('parent_roster')) return;
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
        if (lines.length < 2) {
          setImportNotification('Error: CSV file must contain at least a header row and 1 student data row.');
          return;
        }

        const parsedMappings: ParentStudentMapping[] = [];
        // Skip header
        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split(',').map((c) => c.replace(/^"|"$/g, '').trim());
          if (cols.length >= 4) {
            const adm = cols[0] || `ADM-${Date.now()}-${i}`;
            const studentName = cols[1] || `Pupil ${i}`;
            const grade = cols[2] || 'Grade 10-A';
            const guardianName = cols[3] || 'Parent / Guardian';
            const guardianEmail = cols[4] || `parent.${adm.toLowerCase().replace(/[^a-z0-9]/g, '')}@shule101.edu`;
            const guardianPhone = cols[5] || '+254 700 000 000';
            const rel = (cols[6] as ParentStudentMapping['relationship']) || 'Mother';

            parsedMappings.push({
              id: `psm-import-${Date.now()}-${i}`,
              studentId: `std-imp-${Date.now()}-${i}`,
              studentName,
              admissionNumber: adm,
              grade,
              schoolId: registeredSchools[0]?.id || 'sch-01',
              guardianName,
              guardianEmail,
              guardianPhone,
              relationship: ['Mother', 'Father', 'Guardian', 'Sponsor'].includes(rel) ? rel : 'Guardian',
              portalAccessStatus: 'active',
              accessCode: `SHULE-PRNT-${Math.floor(1000 + Math.random() * 9000)}`,
            });
          }
        }

        if (parsedMappings.length > 0) {
          const res = bulkImportParentStudentMappings(parsedMappings);
          setImportNotification(`Successfully parsed & imported ${res.count} student-parent mapping records into the system.`);
          setTimeout(() => setImportNotification(null), 5000);
        }
      } catch (err) {
        setImportNotification('Failed to parse CSV file. Please verify CSV column format.');
      }
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // Handle Save New Mapping
  const handleSaveNewMapping = (e: React.FormEvent) => {
    e.preventDefault();
    if (!allowedTabs.includes('parent_roster')) return;
    if (!newMappingForm.studentName || !newMappingForm.guardianName || !newMappingForm.guardianEmail) return;

    const newObj: ParentStudentMapping = {
      id: `psm-${Date.now()}`,
      studentId: `std-${Date.now()}`,
      studentName: newMappingForm.studentName.trim(),
      admissionNumber: newMappingForm.admissionNumber.trim() || `ADM-${Date.now().toString().slice(-4)}`,
      grade: newMappingForm.grade,
      schoolId: newMappingForm.schoolId,
      guardianName: newMappingForm.guardianName.trim(),
      guardianEmail: newMappingForm.guardianEmail.trim().toLowerCase(),
      guardianPhone: newMappingForm.guardianPhone.trim() || '+254 700 000 000',
      relationship: newMappingForm.relationship,
      portalAccessStatus: 'active',
      accessCode: `SHULE-PRNT-${Math.floor(1000 + Math.random() * 9000)}`,
    };

    addParentStudentMapping(newObj);
    setIsAddMappingModalOpen(false);
    setNewMappingForm({
      studentName: '',
      admissionNumber: '',
      grade: 'Grade 10-A',
      schoolId: registeredSchools[0]?.id || 'sch-01',
      guardianName: '',
      guardianEmail: '',
      guardianPhone: '',
      relationship: 'Mother',
    });
  };

  // -------------------------------------------------------------
  // 3. LIVE FIREBASE ADMIN REGISTRY, RECOVERY KEY & SUCCESSION STATE
  // -------------------------------------------------------------
  const [firebaseAdmins, setFirebaseAdmins] = useState<FirebaseAdminRecord[]>([]);
  const [userDirectory, setUserDirectory] = useState<FirebaseUserDirectoryEntry[]>([]);
  const [recoveryConfig, setRecoveryConfig] = useState<FirebaseRecoveryConfigStatus>({
    configured: false,
  });
  const [successionConfig, setSuccessionConfig] = useState<FirebaseSuccessionConfig | null>(null);
  const [firestoreAuditLogs, setFirestoreAuditLogs] = useState<FirebaseAdminAuditEntry[]>([]);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryError, setRegistryError] = useState<string | null>(null);
  const [registryNotice, setRegistryNotice] = useState<string | null>(null);

  // Recovery key one-time reveal state (Super Admin only)
  const [newlyRotatedKey, setNewlyRotatedKey] = useState<string | null>(null);
  const [copiedRecoveryKey, setCopiedRecoveryKey] = useState(false);
  const [rotatingRecoveryKey, setRotatingRecoveryKey] = useState(false);

  // Super Admin Succession Management State
  const [selectedSuccessorUid, setSelectedSuccessorUid] = useState('');
  const [successionBusy, setSuccessionBusy] = useState(false);
  const [newlyGeneratedSuccessionKey, setNewlyGeneratedSuccessionKey] = useState<string | null>(null);
  const [copiedSuccessionKey, setCopiedSuccessionKey] = useState(false);
  const [confirmHandoverUid, setConfirmHandoverUid] = useState<string | null>(null);
  const [emergencyClaimKey, setEmergencyClaimKey] = useState('');

  // Promote New Admin Modal state (Super Admin only)
  const [isPromoteAdminModalOpen, setIsPromoteAdminModalOpen] = useState(false);
  const [promoteMode, setPromoteMode] = useState<'directory' | 'manual'>('directory');
  const [selectedDirectoryUid, setSelectedDirectoryUid] = useState('');
  const [promoteForm, setPromoteForm] = useState<{
    uid: string;
    email: string;
    displayName: string;
    title: string;
    adminLevel: 'system_admin' | 'department_admin';
    departmentScope: Exclude<DepartmentAdminScope, 'all'>;
  }>({
    uid: '',
    email: '',
    displayName: '',
    title: 'Directorate System Administrator',
    adminLevel: 'system_admin',
    departmentScope: 'operations',
  });
  const [promotingBusy, setPromotingBusy] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);

  // Edit Admin Tier Modal state (Super Admin only)
  const [editTargetAdmin, setEditTargetAdmin] = useState<FirebaseAdminRecord | null>(null);
  const [editAdminForm, setEditAdminForm] = useState<{
    displayName: string;
    title: string;
    adminLevel: 'system_admin' | 'department_admin';
    departmentScope: Exclude<DepartmentAdminScope, 'all'>;
  }>({
    displayName: '',
    title: '',
    adminLevel: 'system_admin',
    departmentScope: 'operations',
  });
  const [editingAdminBusy, setEditingAdminBusy] = useState(false);
  const [editAdminError, setEditAdminError] = useState<string | null>(null);

  // Revoke / Remove Admin Modal state (Super Admin only; historical records preserved)
  const [revokeTargetAdmin, setRevokeTargetAdmin] = useState<FirebaseAdminRecord | null>(null);
  const [revokeReason, setRevokeReason] = useState<
    | 'Resignation / Voluntary Departure'
    | 'Deceased / Succession Handover'
    | 'Role Transfer'
    | 'Security Revocation'
  >('Resignation / Voluntary Departure');
  const [revokeNotes, setRevokeNotes] = useState('');
  const [revokingBusy, setRevokingBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const loadFirebaseAdminGovernance = async () => {
    setRegistryLoading(true);
    setRegistryError(null);
    try {
      const [adminsList, directoryList, recStatus, succStatus, logsList] = await Promise.all([
        listFirebaseAdmins(),
        isSuperAdmin || isSystemAdmin ? listFirebaseUserDirectory() : Promise.resolve([]),
        isSuperAdmin ? getAdminSecurityConfigStatus() : Promise.resolve({ configured: false }),
        isSuperAdmin || isSystemAdmin ? getSuperAdminSuccessionConfig() : Promise.resolve(null),
        listFirebaseAdminAuditLogs(),
      ]);
      setFirebaseAdmins(adminsList);
      setUserDirectory(directoryList);
      setRecoveryConfig(recStatus);
      setSuccessionConfig(succStatus);
      if (succStatus?.designatedSuccessorUid) {
        setSelectedSuccessorUid(succStatus.designatedSuccessorUid);
      }
      setFirestoreAuditLogs(logsList);
    } catch (err) {
      setRegistryError(mapFirebaseAuthError(err));
    } finally {
      setRegistryLoading(false);
    }
  };

  useEffect(() => {
    void loadFirebaseAdminGovernance();
  }, [callerLevel]);

  const promotableDirectoryUsers = useMemo(() => {
    const activeAdminUids = new Set(firebaseAdmins.map((a) => a.uid));
    return userDirectory.filter(
      (u) => !activeAdminUids.has(u.uid) && u.email.toLowerCase() !== ROOT_ADMIN_EMAIL
    );
  }, [userDirectory, firebaseAdmins]);

  const eligibleSystemAdminSuccessors = useMemo(() => {
    return firebaseAdmins.filter(
      (a) => a.adminLevel === 'system_admin' && a.uid !== auth.currentUser?.uid
    );
  }, [firebaseAdmins]);

  const handleSelectDirectoryCandidate = (uid: string) => {
    setSelectedDirectoryUid(uid);
    const match = userDirectory.find((u) => u.uid === uid);
    if (match) {
      setPromoteForm((prev) => ({
        ...prev,
        uid: match.uid,
        email: match.email,
        displayName: match.displayName,
      }));
    }
  };

  const handlePromoteAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) return;
    setPromoteError(null);
    setPromotingBusy(true);
    try {
      await grantFirebaseAdmin({
        uid: promoteForm.uid,
        email: promoteForm.email,
        displayName: promoteForm.displayName,
        title: promoteForm.title,
        adminLevel: promoteForm.adminLevel,
        departmentScope:
          promoteForm.adminLevel === 'system_admin' ? 'all' : promoteForm.departmentScope,
      });
      setRegistryNotice(
        `${promoteForm.adminLevel.replace('_', ' ')} clearance granted to ${promoteForm.displayName} (${promoteForm.email}).`
      );
      setIsPromoteAdminModalOpen(false);
      setPromoteForm({
        uid: '',
        email: '',
        displayName: '',
        title: 'Directorate System Administrator',
        adminLevel: 'system_admin',
        departmentScope: 'operations',
      });
      setSelectedDirectoryUid('');
      await loadFirebaseAdminGovernance();
    } catch (err) {
      setPromoteError(mapFirebaseAuthError(err));
    } finally {
      setPromotingBusy(false);
    }
  };

  const handleOpenEditAdmin = (adm: FirebaseAdminRecord) => {
    if (!isSuperAdmin) return;
    setEditAdminError(null);
    setEditTargetAdmin(adm);
    setEditAdminForm({
      displayName: adm.displayName,
      title: adm.title,
      adminLevel: adm.adminLevel === 'department_admin' ? 'department_admin' : 'system_admin',
      departmentScope:
        adm.departmentScope && adm.departmentScope !== 'all' ? adm.departmentScope : 'operations',
    });
  };

  const handleEditAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || !editTargetAdmin) return;
    setEditAdminError(null);
    setEditingAdminBusy(true);
    try {
      await updateFirebaseAdminRole({
        uid: editTargetAdmin.uid,
        email: editTargetAdmin.email,
        displayName: editAdminForm.displayName,
        title: editAdminForm.title,
        adminLevel: editAdminForm.adminLevel,
        departmentScope:
          editAdminForm.adminLevel === 'system_admin' ? 'all' : editAdminForm.departmentScope,
      });
      setRegistryNotice(
        `Updated privileges for ${editAdminForm.displayName} (${editTargetAdmin.email}) to ${editAdminForm.adminLevel.replace('_', ' ')}.`
      );
      setEditTargetAdmin(null);
      await loadFirebaseAdminGovernance();
    } catch (err) {
      setEditAdminError(mapFirebaseAuthError(err));
    } finally {
      setEditingAdminBusy(false);
    }
  };

  const handleRevokeAdminConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || !revokeTargetAdmin) return;
    setRevokeError(null);
    setRevokingBusy(true);
    try {
      await revokeFirebaseAdmin({
        uid: revokeTargetAdmin.uid,
        email: revokeTargetAdmin.email,
        displayName: revokeTargetAdmin.displayName,
        reason: revokeReason,
        notes: revokeNotes,
      });
      setRegistryNotice(
        `Revoked administrator clearance for ${revokeTargetAdmin.displayName} (${revokeTargetAdmin.email}). Active sessions terminated and historical records preserved.`
      );
      setRevokeTargetAdmin(null);
      setRevokeNotes('');
      await loadFirebaseAdminGovernance();
    } catch (err) {
      setRevokeError(mapFirebaseAuthError(err));
    } finally {
      setRevokingBusy(false);
    }
  };

  const handleRotateRecoveryKey = async () => {
    if (!isSuperAdmin) return;
    setRegistryError(null);
    setRotatingRecoveryKey(true);
    try {
      const result = await rotateAdminRecoveryKey();
      setNewlyRotatedKey(result.rawKey);
      setRecoveryConfig(result.status);
      setRegistryNotice(
        'Institutional Master Recovery Key rotated with salted PBKDF2-SHA256 (120,000 rounds). Copy the key below immediately—it will not be shown again.'
      );
      await loadFirebaseAdminGovernance();
    } catch (err) {
      setRegistryError(mapFirebaseAuthError(err));
    } finally {
      setRotatingRecoveryKey(false);
    }
  };

  const handleConfigureSuccession = async (generateNewKey: boolean) => {
    if (!isSuperAdmin) return;
    const candidate = eligibleSystemAdminSuccessors.find((a) => a.uid === selectedSuccessorUid);
    if (!candidate) {
      setRegistryError('Select a verified System Administrator as the designated successor first.');
      return;
    }
    setRegistryError(null);
    setSuccessionBusy(true);
    try {
      const res = await configureSuperAdminSuccession({
        designatedSuccessorUid: candidate.uid,
        designatedSuccessorEmail: candidate.email,
        designatedSuccessorName: candidate.displayName,
        generateSuccessionKey: generateNewKey,
      });
      setSuccessionConfig(res.config);
      if (res.rawSuccessionKey) {
        setNewlyGeneratedSuccessionKey(res.rawSuccessionKey);
      }
      setRegistryNotice(
        `Designated ${candidate.displayName} (${candidate.email}) as emergency Super Admin successor.`
      );
      await loadFirebaseAdminGovernance();
    } catch (err) {
      setRegistryError(mapFirebaseAuthError(err));
    } finally {
      setSuccessionBusy(false);
    }
  };

  const handleTransferSuperAdminLeadership = async (target: FirebaseAdminRecord) => {
    if (!isSuperAdmin) return;
    setRegistryError(null);
    setSuccessionBusy(true);
    try {
      await transferSuperAdminLeadership({
        newSuperAdminUid: target.uid,
        newSuperAdminEmail: target.email,
        newSuperAdminName: target.displayName,
      });
      setConfirmHandoverUid(null);
      setRegistryNotice(
        `Super Admin ownership transferred to ${target.displayName} (${target.email}). Re-authenticate if needed.`
      );
      await loadFirebaseAdminGovernance();
    } catch (err) {
      setRegistryError(mapFirebaseAuthError(err));
    } finally {
      setSuccessionBusy(false);
    }
  };

  const handleEmergencyClaimSuccession = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegistryError(null);
    setSuccessionBusy(true);
    try {
      const res = await claimSuperAdminSuccession(emergencyClaimKey);
      if (res.claimed) {
        setEmergencyClaimKey('');
        setRegistryNotice(
          'Emergency Super Admin succession activated. Re-confirm 2FA if prompted to refresh Super Admin claims.'
        );
        await loadFirebaseAdminGovernance();
      } else {
        setRegistryError(res.reason || 'Emergency succession claim refused.');
      }
    } catch (err) {
      setRegistryError(mapFirebaseAuthError(err));
    } finally {
      setSuccessionBusy(false);
    }
  };

  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | 'admin' | 'principal' | 'teacher' | 'finance'>('all');
  const [userSchoolFilter, setUserSchoolFilter] = useState<string>('all');
  const [isAddUserModalOpen, setIsAddUserModalOpen] = useState(false);

  // New User Form State
  const [newUserForm, setNewUserForm] = useState({
    name: '',
    email: '',
    role: 'staff' as 'staff' | 'parent',
    staffDivision: 'teacher' as Exclude<StaffDivision, 'admin'>,
    assignedClass: 'Grade 10-A',
    title: '',
    schoolId: registeredSchools[0]?.id || 'sch-01',
    twoFactorEnabled: true,
    phone: '',
  });

  const filteredStaffUsers = useMemo(() => {
    const q = userSearchQuery.trim().toLowerCase();
    return systemUsers.filter((user) => {
      const matchesSearch =
        !q ||
        user.name.toLowerCase().includes(q) ||
        user.email.toLowerCase().includes(q) ||
        (user.title && user.title.toLowerCase().includes(q)) ||
        (user.assignedClass && user.assignedClass.toLowerCase().includes(q));

      const matchesRole =
        userRoleFilter === 'all' ||
        (userRoleFilter === 'admin' && (user.role === 'admin' || user.isAdmin)) ||
        (userRoleFilter === 'principal' && user.staffDivision === 'principal') ||
        (userRoleFilter === 'teacher' && user.staffDivision === 'teacher') ||
        (userRoleFilter === 'finance' && user.staffDivision === 'finance');

      const matchesSchool = userSchoolFilter === 'all' || user.schoolId === userSchoolFilter;

      return matchesSearch && matchesRole && matchesSchool;
    });
  }, [systemUsers, userSearchQuery, userRoleFilter, userSchoolFilter]);

  const handleSaveNewUser = (e: React.FormEvent) => {
    e.preventDefault();
    if (!allowedTabs.includes('staff_roles')) return;
    if (!newUserForm.name || !newUserForm.email) return;

    const matchedSchool = registeredSchools.find((s) => s.id === newUserForm.schoolId);

    const userObj: UserAccount = {
      id: `usr-${Date.now()}`,
      name: newUserForm.name,
      email: newUserForm.email.toLowerCase().trim(),
      role: newUserForm.role,
      staffDivision: newUserForm.role === 'staff' ? newUserForm.staffDivision : undefined,
      assignedClass:
        newUserForm.role === 'staff' && newUserForm.staffDivision === 'teacher'
          ? newUserForm.assignedClass
          : undefined,
      title:
        newUserForm.title ||
        (newUserForm.role === 'parent'
          ? 'Parent / Guardian Portal User'
          : newUserForm.staffDivision === 'principal'
          ? 'Principal & Executive Head'
          : newUserForm.staffDivision === 'finance'
          ? 'Finance & Bursar Officer'
          : `Class Teacher (${newUserForm.assignedClass})`),
      schoolId: newUserForm.schoolId,
      schoolName: matchedSchool?.name || 'Shule 101 Academy',
      isAdmin: false,
      twoFactorEnabled: newUserForm.twoFactorEnabled,
      phone: newUserForm.phone || '+254 700 000 000',
      lastLogin: 'Never',
    };

    addSystemUser(userObj);
    setIsAddUserModalOpen(false);
    setNewUserForm({
      name: '',
      email: '',
      role: 'staff',
      staffDivision: 'teacher',
      assignedClass: 'Grade 10-A',
      title: '',
      schoolId: registeredSchools[0]?.id || 'sch-01',
      twoFactorEnabled: true,
      phone: '',
    });
  };

  // Edit Staff User State & Handlers
  const [editingStaffUser, setEditingStaffUser] = useState<UserAccount | null>(null);
  const [editStaffForm, setEditStaffForm] = useState<{
    name: string;
    email: string;
    role: 'staff' | 'parent';
    staffDivision: Exclude<StaffDivision, 'admin'>;
    assignedClass: string;
    title: string;
    schoolId: string;
    twoFactorEnabled: boolean;
    phone: string;
  }>({
    name: '',
    email: '',
    role: 'staff',
    staffDivision: 'teacher',
    assignedClass: 'Grade 10-A',
    title: '',
    schoolId: registeredSchools[0]?.id || 'sch-01',
    twoFactorEnabled: true,
    phone: '',
  });

  const handleOpenEditStaff = (user: UserAccount) => {
    if ((user.role === 'admin' || user.isAdmin) && !isSuperAdmin) return;
    setEditingStaffUser(user);
    setEditStaffForm({
      name: user.name,
      email: user.email,
      role: user.role === 'parent' ? 'parent' : 'staff',
      staffDivision:
        user.staffDivision === 'principal' || user.staffDivision === 'finance'
          ? user.staffDivision
          : 'teacher',
      assignedClass: user.assignedClass || 'Grade 10-A',
      title: user.title || '',
      schoolId: user.schoolId || registeredSchools[0]?.id || 'sch-01',
      twoFactorEnabled: user.twoFactorEnabled !== false,
      phone: user.phone || '',
    });
  };

  const handleSaveEditStaff = (e: React.FormEvent) => {
    e.preventDefault();
    if (!allowedTabs.includes('staff_roles')) return;
    if (!editingStaffUser || !editStaffForm.name.trim() || !editStaffForm.email.trim()) return;
    if ((editingStaffUser.role === 'admin' || editingStaffUser.isAdmin) && !isSuperAdmin) return;

    const matchedSchool = registeredSchools.find((s) => s.id === editStaffForm.schoolId);
    const updatedObj: UserAccount = {
      ...editingStaffUser,
      name: editStaffForm.name.trim(),
      email: editStaffForm.email.toLowerCase().trim(),
      role: editStaffForm.role,
      staffDivision: editStaffForm.role === 'staff' ? editStaffForm.staffDivision : undefined,
      assignedClass:
        editStaffForm.role === 'staff' && editStaffForm.staffDivision === 'teacher'
          ? editStaffForm.assignedClass
          : undefined,
      title:
        editStaffForm.title.trim() ||
        (editStaffForm.role === 'parent'
          ? 'Parent / Guardian Portal User'
          : editStaffForm.staffDivision === 'principal'
          ? 'Principal & Executive Head'
          : editStaffForm.staffDivision === 'finance'
          ? 'Finance & Bursar Officer'
          : `Class Teacher (${editStaffForm.assignedClass})`),
      schoolId: editStaffForm.schoolId,
      schoolName: matchedSchool?.name || editingStaffUser.schoolName || 'Shule 101 Academy',
      twoFactorEnabled: editStaffForm.twoFactorEnabled,
      phone: editStaffForm.phone.trim() || editingStaffUser.phone || '+254 700 000 000',
    };

    updateSystemUser(updatedObj);
    setRegistryNotice(`Updated staff profile & role assignment for ${updatedObj.name}.`);
    setEditingStaffUser(null);
  };

  // -------------------------------------------------------------
  // 4. INSTITUTION ONBOARDING & REGISTRATION STATE
  // -------------------------------------------------------------
  const [schoolSearchQuery, setSchoolSearchQuery] = useState('');
  const [isAddSchoolModalOpen, setIsAddSchoolModalOpen] = useState(false);
  const [newSchoolForm, setNewSchoolForm] = useState({
    code: '',
    name: '',
    countyOrCity: '',
    level: 'Secondary & High School',
    curriculum: 'CBC & KCSE Dual Track',
    emailDomain: '',
    studentCount: 450,
    principalName: '',
    principalEmail: '',
    address: '',
    phone: '',
    tier: 'Standard CBC' as SubscriptionTier,
  });

  const filteredSchools = useMemo(() => {
    const q = schoolSearchQuery.trim().toLowerCase();
    return registeredSchools.filter((school) => {
      return (
        !q ||
        school.name.toLowerCase().includes(q) ||
        school.code.toLowerCase().includes(q) ||
        school.countyOrCity.toLowerCase().includes(q) ||
        school.curriculum.toLowerCase().includes(q)
      );
    });
  }, [registeredSchools, schoolSearchQuery]);

  const handleSaveNewSchool = (e: React.FormEvent) => {
    e.preventDefault();
    if (!allowedTabs.includes('schools')) return;
    if (!newSchoolForm.name || !newSchoolForm.code) return;

    const schoolId = `sch-${Date.now()}`;
    const schoolObj: RegisteredSchool = {
      id: schoolId,
      code: newSchoolForm.code.toUpperCase().trim(),
      name: newSchoolForm.name.trim(),
      countyOrCity: newSchoolForm.countyOrCity.trim() || 'Nairobi',
      level: newSchoolForm.level,
      curriculum: newSchoolForm.curriculum,
      emailDomain: newSchoolForm.emailDomain || `${newSchoolForm.code.toLowerCase()}.ac.ke`,
      studentCount: Number(newSchoolForm.studentCount) || 300,
      isVerified: true,
      principalName: newSchoolForm.principalName || 'Principal In-Charge',
      principalEmail: newSchoolForm.principalEmail || `principal@${newSchoolForm.code.toLowerCase()}.ac.ke`,
      address: newSchoolForm.address || 'Academic Plaza',
      phone: newSchoolForm.phone || '+254 20 555 0100',
    };

    addRegisteredSchool(schoolObj);

    // Also bootstrap subscription
    const nextYear = new Date();
    nextYear.setFullYear(nextYear.getFullYear() + 1);

    const subObj: SchoolSubscription = {
      id: `sub-${Date.now()}`,
      schoolId,
      tier: newSchoolForm.tier,
      status: 'active',
      billingCycle: 'termly',
      amountKSH: newSchoolForm.tier === 'Enterprise Plus' ? 95000 : newSchoolForm.tier === 'National Directorate' ? 350000 : 50000,
      startDate: new Date().toISOString().slice(0, 10),
      nextRenewalDate: nextYear.toISOString().slice(0, 10),
      studentLimit: Number(newSchoolForm.studentCount) + 200,
      activeStudents: Number(newSchoolForm.studentCount),
      features: {
        smsNotifications: true,
        financeBursarModule: true,
        cbcAnalytics: true,
        parentPortalApp: true,
        customDomain: newSchoolForm.tier === 'Enterprise Plus' || newSchoolForm.tier === 'National Directorate',
      },
      lastPaymentRef: `MPESA-INIT-${Date.now().toString().slice(-6)}`,
    };

    updateSchoolSubscription(subObj);
    setIsAddSchoolModalOpen(false);
    setNewSchoolForm({
      code: '',
      name: '',
      countyOrCity: '',
      level: 'Secondary & High School',
      curriculum: 'CBC & KCSE Dual Track',
      emailDomain: '',
      studentCount: 450,
      principalName: '',
      principalEmail: '',
      address: '',
      phone: '',
      tier: 'Standard CBC',
    });
  };

  // -------------------------------------------------------------
  // 5. SECURITY AUDIT LOGS & GOVERNANCE STATE
  // -------------------------------------------------------------
  const [logSeverityFilter, setLogSeverityFilter] = useState<'all' | 'critical' | 'high' | 'medium' | 'low'>('all');
  const [logSearchQuery, setLogSearchQuery] = useState('');
  const [broadcastForm, setBroadcastForm] = useState({
    enabled: emergencyBroadcast.enabled,
    title: emergencyBroadcast.title,
    message: emergencyBroadcast.message,
    severity: emergencyBroadcast.severity,
  });

  const filteredLogs = useMemo(() => {
    const q = logSearchQuery.trim().toLowerCase();
    return auditLogs.filter((log) => {
      const matchesSeverity = logSeverityFilter === 'all' || log.severity === logSeverityFilter;
      const matchesSearch =
        !q ||
        log.actorEmail.toLowerCase().includes(q) ||
        log.eventType.toLowerCase().includes(q) ||
        log.details.toLowerCase().includes(q) ||
        log.ipAddress.toLowerCase().includes(q) ||
        log.targetResource.toLowerCase().includes(q);

      return matchesSeverity && matchesSearch;
    });
  }, [auditLogs, logSeverityFilter, logSearchQuery]);

  const handleSaveBroadcast = (e: React.FormEvent) => {
    e.preventDefault();
    if (!allowedTabs.includes('governance')) return;
    setEmergencyBroadcast({
      ...broadcastForm,
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || 'Master Administrator',
    });
  };

  return (
    <div id="admin-master-view" className="min-h-screen bg-slate-950 text-slate-100 flex flex-col selection:bg-indigo-500 selection:text-white">
      {/* Top Directorate Master Header */}
      <header className="bg-slate-900 border-b border-slate-800 sticky top-0 z-40 shadow-xl">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <Shule101Logo variant="horizontal" size="md" />
            <div className="h-5 w-px bg-slate-700 hidden sm:block"></div>
            <div className="flex items-center space-x-2">
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                  isSuperAdmin
                    ? 'bg-amber-950/70 text-amber-300 border-amber-700'
                    : isSystemAdmin
                    ? 'bg-indigo-950 text-indigo-300 border-indigo-700'
                    : 'bg-emerald-950 text-emerald-300 border-emerald-700'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 mr-1" />
                {isSuperAdmin
                  ? 'Super Administrator (2FA Active)'
                  : isSystemAdmin
                  ? 'System Administrator (2FA Active)'
                  : `Department Admin: ${callerScope} (2FA Active)`}
              </span>
            </div>
          </div>

          <div className="flex items-center space-x-3 text-xs">
            {/* Session Timer */}
            <div className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 font-mono">
              <Clock className="w-3.5 h-3.5 text-amber-400" />
              <span>Session: <strong>{formatSessionTimer(sessionRemaining)}</strong></span>
            </div>

            {/* Test 403 Page */}
            <button
              id="admin-test-403-btn"
              onClick={onSimulate403}
              className="flex items-center space-x-1 px-3 py-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/80 text-rose-300 border border-rose-800/80 font-semibold transition"
              title="Test 403 Forbidden intercept"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Test 403 Intercept</span>
            </button>

            {/* Return to School Portal (preserves 2FA session) */}
            <button
              id="admin-back-to-portal-btn"
              type="button"
              onClick={onExitAdmin}
              className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition font-semibold"
              title="Return to School Portal while keeping your Admin session active"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-indigo-400" />
              <span>Back to Portal</span>
            </button>

            {/* Exit Admin Session */}
            <button
              id="admin-exit-btn"
              onClick={() => {
                logoutAdminSession();
                onExitAdmin();
              }}
              className="flex items-center space-x-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition font-semibold"
            >
              <LogOut className="w-3.5 h-3.5 text-rose-400" />
              <span>Exit Admin</span>
            </button>
          </div>
        </div>

        {/* Master Sub-Navigation Tabs (Scoped by Admin Tier & Department) */}
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex space-x-1 overflow-x-auto border-t border-slate-800/60 py-2">
          {/* TAB 1: Subscriptions */}
          {allowedTabs.includes('subscriptions') && (
            <button
              id="tab-admin-subscriptions"
              onClick={() => setActiveAdminTab('subscriptions')}
              className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                activeAdminTab === 'subscriptions'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              <CreditCard className="w-4 h-4 text-emerald-400" />
              <span>School Subscriptions ({subscriptions?.length || 0})</span>
            </button>
          )}

          {/* TAB 2: Institutions */}
          {allowedTabs.includes('schools') && (
            <button
              id="tab-admin-schools"
              onClick={() => setActiveAdminTab('schools')}
              className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                activeAdminTab === 'schools'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              <Building2 className="w-4 h-4 text-indigo-400" />
              <span>Register Institutions ({registeredSchools?.length || 0})</span>
            </button>
          )}

          {/* TAB 3: Staff & Teacher Roles */}
          {allowedTabs.includes('staff_roles') && (
            <button
              id="tab-admin-staff-roles"
              onClick={() => setActiveAdminTab('staff_roles')}
              className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                activeAdminTab === 'staff_roles'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              <Users className="w-4 h-4 text-amber-400" />
              <span>Admins &amp; Staff Roles ({systemUsers?.length || 0})</span>
            </button>
          )}

          {/* TAB 4: Parent-to-Student Excel Roster */}
          {allowedTabs.includes('parent_roster') && (
            <button
              id="tab-admin-parent-roster"
              onClick={() => setActiveAdminTab('parent_roster')}
              className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                activeAdminTab === 'parent_roster'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-300" />
              <span>Parent-Student Excel Roster ({parentStudentMappings?.length || 0})</span>
            </button>
          )}

          {/* TAB 5: Fee Receipt & School Customizer */}
          {allowedTabs.includes('receipt_customizer') && (
            <button
              id="tab-admin-receipt-customizer"
              onClick={() => setActiveAdminTab('receipt_customizer')}
              className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                activeAdminTab === 'receipt_customizer'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              <Receipt className="w-4 h-4 text-indigo-300" />
              <span>Fee Receipt Customizer</span>
            </button>
          )}

          {/* TAB 6: CBC Report Card Customizer */}
          {allowedTabs.includes('cbc_customizer') && (
            <button
              id="tab-admin-cbc-customizer"
              onClick={() => setActiveAdminTab('cbc_customizer')}
              className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                activeAdminTab === 'cbc_customizer'
                  ? 'bg-emerald-600 text-white shadow-md shadow-emerald-600/30'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              <GraduationCap className="w-4 h-4 text-emerald-400" />
              <span>CBC Report Card Customizer</span>
              <span className="hidden sm:inline-block px-1.5 py-0.5 bg-emerald-500/20 text-emerald-300 text-[10px] font-semibold rounded-full border border-emerald-500/30">
                Primary & High School
              </span>
            </button>
          )}

          {/* TAB 7: Security Telemetry */}
          {allowedTabs.includes('security') && (
            <button
              id="tab-admin-security"
              onClick={() => setActiveAdminTab('security')}
              className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                activeAdminTab === 'security'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              <FileText className="w-4 h-4 text-rose-400" />
              <span>Security & 403 Logs ({auditLogs?.length || 0})</span>
            </button>
          )}

          {/* TAB 8: Governance */}
          {allowedTabs.includes('governance') && (
            <button
              id="tab-admin-governance"
              onClick={() => setActiveAdminTab('governance')}
              className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                activeAdminTab === 'governance'
                  ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              <Settings className="w-4 h-4 text-slate-300" />
              <span>Governance & Broadcast</span>
            </button>
          )}

          {/* TAB 9: Cloudflare D1 (SQLite) Database Integration */}
          {allowedTabs.includes('database') && (
            <button
              id="tab-admin-cloudflare-database"
              onClick={() => setActiveAdminTab('database')}
              className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap ${
                activeAdminTab === 'database'
                  ? 'bg-[#F38020] text-white shadow-md shadow-[#F38020]/30'
                  : 'text-amber-400/90 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <Cloud className="w-4 h-4 text-[#F38020]" />
              <span>Cloudflare D1 (SQLite)</span>
              <span className="text-[10px] uppercase font-mono font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                SQLite Edge
              </span>
            </button>
          )}
        </div>
      </header>

      {/* Main Admin Content Body */}
      <main className="max-w-7xl mx-auto w-full px-4 sm:px-6 py-6 flex-1 space-y-6">
        {/* Administrator Clearance Bar */}
        <div className="bg-gradient-to-r from-slate-900 via-indigo-950/40 to-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-800 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-lg">
          <div className="flex items-center space-x-3.5">
            <div className="w-12 h-12 rounded-xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400 flex-shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h1 className="text-base font-bold text-white">National School Directorate Administrator Console</h1>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-800">
                  2FA Verified
                </span>
              </div>
              <p className="text-xs text-slate-400">
                {isSuperAdmin ? 'Super Admin' : isSystemAdmin ? 'System Admin' : `Department Admin (${callerScope})`}:{' '}
                <strong className="text-slate-200">{adminSession?.adminName || currentUser?.name || 'Directorate Administrator'}</strong>{' '}
                ({adminSession?.adminEmail || currentUser?.email || 'Firebase Verified'}) •{' '}
                {isSuperAdmin
                  ? 'Full Platform, Succession & Admin Lifecycle Authority'
                  : isSystemAdmin
                  ? 'Add Schools, Update Staff & Manage School Subscriptions (Admin approval/deletion reserved for Super Admin)'
                  : `Scoped Departmental Authority (${callerScope})`}
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={onExitAdmin}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700 transition"
            >
              Return to Portal View
            </button>
          </div>
        </div>

        {/* ------------------------------------------------------------- */}
        {/* SECTION 1: MANAGE SUBSCRIPTIONS OF SCHOOLS                   */}
        {/* ------------------------------------------------------------- */}
        {activeAdminTab === 'subscriptions' && allowedTabs.includes('subscriptions') && (
          <div className="space-y-5 animate-in fade-in">
            {/* Top Toolbar */}
            <div className="bg-slate-900 p-4 rounded-2xl border border-slate-800 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
              <div className="flex flex-1 items-center space-x-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    value={subSearchQuery}
                    onChange={(e) => setSubSearchQuery(e.target.value)}
                    placeholder="Search subscriptions by school name, code, or tier..."
                    className="w-full pl-9 pr-4 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <select
                  value={subTierFilter}
                  onChange={(e) => setSubTierFilter(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-300 px-3 py-2 focus:outline-none focus:border-indigo-500"
                >
                  <option value="all">All Subscription Tiers</option>
                  <option value="Trial">Free Trial</option>
                  <option value="Standard CBC">Standard CBC</option>
                  <option value="Enterprise Plus">Enterprise Plus</option>
                  <option value="National Directorate">National Directorate</option>
                </select>

                <select
                  value={subStatusFilter}
                  onChange={(e) => setSubStatusFilter(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-300 px-3 py-2 focus:outline-none focus:border-indigo-500"
                >
                  <option value="all">All Billing Statuses</option>
                  <option value="active">Active</option>
                  <option value="expiring_soon">Expiring Soon</option>
                  <option value="grace_period">Grace Period</option>
                  <option value="expired">Expired</option>
                </select>
              </div>
            </div>

            {/* Subscriptions Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredSubscriptions.map((sub) => {
                const school = registeredSchools.find((s) => s.id === sub.schoolId);
                const isExpiring = sub.status === 'expiring_soon' || sub.status === 'grace_period';

                return (
                  <div
                    key={sub.id}
                    className={`bg-slate-900 rounded-2xl border p-5 space-y-4 transition flex flex-col justify-between ${
                      isExpiring ? 'border-amber-700/80 bg-slate-900/90' : 'border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between">
                        <div>
                          <span
                            className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                              sub.tier === 'National Directorate'
                                ? 'bg-purple-950 text-purple-300 border border-purple-800'
                                : sub.tier === 'Enterprise Plus'
                                ? 'bg-indigo-950 text-indigo-300 border border-indigo-800'
                                : sub.tier === 'Standard CBC'
                                ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                                : 'bg-slate-800 text-slate-300'
                            }`}
                          >
                            {sub.tier}
                          </span>
                          <h3 className="text-sm font-bold text-white mt-1">{school?.name || 'School Node'}</h3>
                          <p className="text-xs text-slate-400">Code: <strong className="text-slate-200">{school?.code}</strong> • {school?.countyOrCity}</p>
                        </div>

                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            sub.status === 'active'
                              ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                              : sub.status === 'expiring_soon'
                              ? 'bg-amber-950 text-amber-300 border border-amber-800'
                              : sub.status === 'grace_period'
                              ? 'bg-rose-950 text-rose-300 border border-rose-800'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {sub.status.replace('_', ' ')}
                        </span>
                      </div>

                      {/* Pricing & Cycle */}
                      <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 space-y-1.5 text-xs">
                        <div className="flex justify-between items-center">
                          <span className="text-slate-400">Billing Plan:</span>
                          <span className="font-bold text-white uppercase">{sub.billingCycle}</span>
                        </div>
                        <div className="flex justify-between items-center">
                          <span className="text-slate-400">Subscription Fee:</span>
                          <span className="font-bold text-emerald-400 font-mono">
                            {sub.amountKSH === 0 ? 'FREE TRIAL' : `KSh ${sub.amountKSH.toLocaleString()}`}
                          </span>
                        </div>
                        <div className="flex justify-between items-center">
                          <span className="text-slate-400">Next Renewal:</span>
                          <span className="font-semibold text-amber-300">{sub.nextRenewalDate}</span>
                        </div>
                        <div className="flex justify-between items-center">
                          <span className="text-slate-400">Pupil Capacity:</span>
                          <span className="font-semibold text-slate-200">
                            {sub.activeStudents} / {sub.studentLimit} Students
                          </span>
                        </div>
                      </div>

                      {/* Feature Toggles Summary */}
                      <div className="grid grid-cols-2 gap-1 text-[11px] text-slate-300 pt-1">
                        <div className="flex items-center space-x-1">
                          <CheckCircle2 className={`w-3.5 h-3.5 ${sub.features.smsNotifications ? 'text-emerald-400' : 'text-slate-600'}`} />
                          <span>SMS Gateways</span>
                        </div>
                        <div className="flex items-center space-x-1">
                          <CheckCircle2 className={`w-3.5 h-3.5 ${sub.features.financeBursarModule ? 'text-emerald-400' : 'text-slate-600'}`} />
                          <span>Finance Bursar</span>
                        </div>
                        <div className="flex items-center space-x-1">
                          <CheckCircle2 className={`w-3.5 h-3.5 ${sub.features.cbcAnalytics ? 'text-emerald-400' : 'text-slate-600'}`} />
                          <span>CBC Analytics</span>
                        </div>
                        <div className="flex items-center space-x-1">
                          <CheckCircle2 className={`w-3.5 h-3.5 ${sub.features.parentPortalApp ? 'text-emerald-400' : 'text-slate-600'}`} />
                          <span>Parent App Portal</span>
                        </div>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
                      <button
                        onClick={() => renewSubscription(sub.schoolId, 4)}
                        className="flex-1 py-1.5 px-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-lg shadow-sm transition flex items-center justify-center space-x-1"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Renew (+4 Months)</span>
                      </button>

                      <button
                        onClick={() => setEditingSubscription(sub)}
                        className="py-1.5 px-3 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-lg border border-slate-700 transition"
                      >
                        Edit Plan
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ------------------------------------------------------------- */}
        {/* SECTION 2: REGISTER INSTITUTIONS & SCHOOL ONBOARDING          */}
        {/* ------------------------------------------------------------- */}
        {activeAdminTab === 'schools' && allowedTabs.includes('schools') && (
          <div className="space-y-4 animate-in fade-in">
            <div className="bg-slate-900 p-4 rounded-2xl border border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  value={schoolSearchQuery}
                  onChange={(e) => setSchoolSearchQuery(e.target.value)}
                  placeholder="Search registered schools by name, code, curriculum, county..."
                  className="w-full pl-9 pr-4 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <button
                id="admin-add-school-btn"
                onClick={() => setIsAddSchoolModalOpen(true)}
                className="flex items-center justify-center space-x-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-600/20 transition"
              >
                <Plus className="w-4 h-4" />
                <span>Register New School Institution</span>
              </button>
            </div>

            {/* School Registry Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredSchools.map((school) => (
                <div
                  key={school.id}
                  className="bg-slate-900 rounded-2xl border border-slate-800 p-5 space-y-4 hover:border-indigo-500/50 transition flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between">
                      <div className="w-10 h-10 rounded-xl bg-indigo-950 text-indigo-400 flex items-center justify-center font-bold">
                        <School className="w-5 h-5" />
                      </div>
                      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-slate-800 text-indigo-300 border border-slate-700">
                        {school.code}
                      </span>
                    </div>

                    <div>
                      <h3 className="text-sm font-bold text-white">{school.name}</h3>
                      <p className="text-xs text-slate-400">{school.countyOrCity} • {school.level}</p>
                    </div>

                    <div className="space-y-1 text-xs pt-2 border-t border-slate-800/80">
                      <div className="flex justify-between text-slate-400">
                        <span>Principal:</span>
                        <strong className="text-slate-200">{school.principalName || 'Dr. Arthur Vance'}</strong>
                      </div>
                      <div className="flex justify-between text-slate-400">
                        <span>Curriculum:</span>
                        <strong className="text-slate-200">{school.curriculum}</strong>
                      </div>
                      <div className="flex justify-between text-slate-400">
                        <span>Email Domain:</span>
                        <strong className="text-indigo-400 font-mono">@{school.emailDomain || 'shule101.edu'}</strong>
                      </div>
                      <div className="flex justify-between text-slate-400">
                        <span>Capacity:</span>
                        <strong className="text-slate-200">{school.studentCount || 400} Pupils</strong>
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-800 flex items-center justify-between">
                    <span className="inline-flex items-center space-x-1 text-[11px] font-semibold text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Accredited & Synced</span>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ------------------------------------------------------------- */}
        {/* SECTION 3: ASSIGN TEACHERS, PRINCIPALS & FINANCE ROLES       */}
        {/* ------------------------------------------------------------- */}
        {activeAdminTab === 'staff_roles' && allowedTabs.includes('staff_roles') && (
          <div className="space-y-4 animate-in fade-in">
            {/* LIVE FIREBASE ADMIN REGISTRY & SUCCESSION CONTROL */}
            <div className="bg-slate-900 rounded-2xl border border-indigo-800/60 p-5 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800 pb-4">
                <div className="space-y-1">
                  <div className="flex items-center space-x-2">
                    <ShieldCheck className="w-5 h-5 text-indigo-400" />
                    <h2 className="text-sm font-bold text-white">
                      Three-Tier Firebase Admin Registry &amp; Succession Control
                    </h2>
                    <span className="px-2 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-800 text-[10px] font-bold">
                      Firestore /admins
                    </span>
                    {!isSuperAdmin && (
                      <span className="px-2 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-800 text-[10px] font-bold">
                        Super Administrator Only
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400">
                    Only the Super Administrator can add, approve, modify privileges of, or delete/revoke other administrators. Approved System and Department Administrators access this portal via its URL + 2FA to add schools, update staff, and manage school subscriptions.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadFirebaseAdminGovernance()}
                    disabled={registryLoading}
                    className="flex items-center space-x-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-semibold transition disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${registryLoading ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                  {isSuperAdmin && (
                    <button
                      id="admin-register-new-admin-btn"
                      type="button"
                      onClick={() => {
                        setPromoteError(null);
                        setIsPromoteAdminModalOpen(true);
                      }}
                      className="flex items-center space-x-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-600/20 transition"
                    >
                      <UserPlus className="w-4 h-4" />
                      <span>Register / Promote New Admin</span>
                    </button>
                  )}
                </div>
              </div>

              {registryError && (
                <div className="p-3 bg-rose-950/60 border border-rose-800 rounded-xl text-xs text-rose-300 flex items-start space-x-2">
                  <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  <span>{registryError}</span>
                </div>
              )}

              {registryNotice && (
                <div className="p-3 bg-emerald-950/60 border border-emerald-800 rounded-xl text-xs text-emerald-300 flex items-center justify-between gap-2">
                  <div className="flex items-center space-x-2">
                    <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                    <span>{registryNotice}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRegistryNotice(null)}
                    className="text-emerald-400 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Primary Super Administrator Card */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="flex items-center space-x-3">
                  <div className="w-9 h-9 rounded-lg bg-amber-950 border border-amber-700/60 flex items-center justify-center text-amber-300">
                    <BadgeCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center space-x-2">
                      <span className="font-bold text-white">Primary Super Administrator</span>
                      <span className="px-2 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-800 text-[10px] font-bold">
                        Tier 1 • Rule-Anchored
                      </span>
                    </div>
                    <p className="text-slate-400 font-mono text-[11px]">
                      {successionConfig?.primarySuperAdminEmail || ROOT_ADMIN_EMAIL}
                    </p>
                  </div>
                </div>
                <p className="text-[11px] text-slate-400 max-w-md">
                  Only the Super Administrator can manage admin privileges, rotate recovery keys, or transfer leadership. Designate a backup System Administrator below for succession continuity.
                </p>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950 text-slate-400 uppercase tracking-wider font-semibold border-b border-slate-800">
                    <tr>
                      <th className="px-4 py-2.5">Administrator</th>
                      <th className="px-4 py-2.5">Admin Tier &amp; Scope</th>
                      <th className="px-4 py-2.5">Title &amp; UID</th>
                      <th className="px-4 py-2.5">Granted By</th>
                      <th className="px-4 py-2.5">Granted Date</th>
                      <th className="px-4 py-2.5 text-right">Lifecycle Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 bg-slate-950/40">
                    {firebaseAdmins.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                          {registryLoading
                            ? 'Loading verified administrators from Firestore...'
                            : 'No additional /admins records registered yet.'}
                        </td>
                      </tr>
                    ) : (
                      firebaseAdmins.map((adm) => {
                        const isSelf = auth.currentUser?.uid === adm.uid;
                        const levelBadgeClass =
                          adm.adminLevel === 'super_admin'
                            ? 'bg-amber-950 text-amber-300 border-amber-800'
                            : adm.adminLevel === 'system_admin'
                            ? 'bg-indigo-950 text-indigo-300 border-indigo-800'
                            : 'bg-emerald-950 text-emerald-300 border-emerald-800';
                        const levelText =
                          adm.adminLevel === 'super_admin'
                            ? 'Super Admin'
                            : adm.adminLevel === 'system_admin'
                            ? 'System Admin'
                            : `Dept Admin (${adm.departmentScope || 'operations'})`;

                        return (
                          <tr key={adm.uid} className="hover:bg-slate-800/40 transition">
                            <td className="px-4 py-3">
                              <div className="flex items-center space-x-2">
                                <span className="font-bold text-slate-100">{adm.displayName}</span>
                                {isSelf && (
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-800 text-[10px] font-semibold">
                                    Current Session
                                  </span>
                                )}
                              </div>
                              <p className="text-slate-400 font-mono text-[11px]">{adm.email}</p>
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold uppercase ${levelBadgeClass}`}
                              >
                                {levelText}
                              </span>
                            </td>
                            <td className="px-4 py-3">
                              <p className="text-slate-200">{adm.title}</p>
                              <p className="text-[10px] font-mono text-slate-500">UID: {adm.uid}</p>
                            </td>
                            <td className="px-4 py-3 text-slate-300 font-mono text-[11px]">
                              {adm.grantedByEmail || 'System'}
                            </td>
                            <td className="px-4 py-3 text-slate-400 text-[11px]">
                              {adm.grantedAtIso.slice(0, 16).replace('T', ' ')}
                            </td>
                            <td className="px-4 py-3 text-right">
                              {!isSuperAdmin ? (
                                <span className="inline-flex items-center space-x-1 text-[11px] text-slate-500">
                                  <Lock className="w-3 h-3" />
                                  <span>Super Admin Only</span>
                                </span>
                              ) : isSelf ? (
                                <span className="text-[11px] text-slate-500 italic">
                                  Active (Self-modification blocked)
                                </span>
                              ) : adm.isRootOwner ? (
                                <span className="text-[11px] text-amber-400 font-semibold">
                                  Primary Owner
                                </span>
                              ) : (
                                <div className="inline-flex items-center space-x-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditAdmin(adm)}
                                    className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-indigo-950 text-slate-200 hover:text-indigo-200 border border-slate-700 text-[11px] font-semibold transition"
                                  >
                                    <Settings className="w-3 h-3" />
                                    <span>Edit Tier</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRevokeError(null);
                                      setRevokeTargetAdmin(adm);
                                    }}
                                    className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-rose-950 hover:bg-rose-900 text-rose-300 border border-rose-800 text-[11px] font-bold transition"
                                  >
                                    <UserMinus className="w-3.5 h-3.5" />
                                    <span>Revoke</span>
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Super Admin Succession & Ownership Continuity Card */}
              <div className="bg-slate-950/90 border border-indigo-900/60 rounded-xl p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex items-center space-x-2 text-xs font-bold text-indigo-300">
                      <BadgeCheck className="w-4 h-4" />
                      <span>Super Administrator Succession &amp; Continuity Protocol</span>
                    </div>
                    <p className="text-[11px] text-slate-400">
                      {successionConfig?.successionEnabled && successionConfig.designatedSuccessorEmail
                        ? `Active designated successor: ${successionConfig.designatedSuccessorName || ''} (${successionConfig.designatedSuccessorEmail}) • Board Succession Key ending in ${successionConfig.successionKeyHint || '••••'}.`
                        : 'No designated backup Super Administrator configured yet.'}
                    </p>
                  </div>
                </div>

                {isSuperAdmin && (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
                      <select
                        value={selectedSuccessorUid}
                        onChange={(e) => setSelectedSuccessorUid(e.target.value)}
                        className="md:col-span-1 px-3 py-2 bg-slate-900 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">-- Select System Admin Successor --</option>
                        {eligibleSystemAdminSuccessors.map((adm) => (
                          <option key={adm.uid} value={adm.uid}>
                            {adm.displayName} ({adm.email})
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        disabled={successionBusy || !selectedSuccessorUid}
                        onClick={() => void handleConfigureSuccession(true)}
                        className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold transition disabled:opacity-50"
                      >
                        {successionBusy ? 'Saving...' : 'Set Successor & Issue Board Key'}
                      </button>

                      {selectedSuccessorUid && (
                        confirmHandoverUid === selectedSuccessorUid ? (
                          <div className="flex items-center space-x-1.5">
                            <button
                              type="button"
                              disabled={successionBusy}
                              onClick={() => {
                                const target = eligibleSystemAdminSuccessors.find((a) => a.uid === selectedSuccessorUid);
                                if (target) void handleTransferSuperAdminLeadership(target);
                              }}
                              className="flex-1 px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-[11px]"
                            >
                              Confirm Handover
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmHandoverUid(null)}
                              className="px-2.5 py-2 rounded-xl bg-slate-800 text-slate-300 text-[11px]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={successionBusy}
                            onClick={() => setConfirmHandoverUid(selectedSuccessorUid)}
                            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-rose-950 text-amber-300 border border-slate-700 font-bold transition"
                          >
                            Transfer Super Admin Ownership
                          </button>
                        )
                      )}
                    </div>

                    {newlyGeneratedSuccessionKey && (
                      <div className="p-3 bg-indigo-950/60 border border-indigo-700 rounded-xl space-y-1.5 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-indigo-200">
                            One-Time Board Succession Key (Deliver securely offline to Board / Successor)
                          </span>
                          <button
                            type="button"
                            onClick={() => setNewlyGeneratedSuccessionKey(null)}
                            className="text-indigo-300 hover:text-white"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                        <div className="flex items-center justify-between bg-slate-950 p-2 rounded-lg border border-indigo-800 font-mono font-bold text-indigo-300">
                          <span>{newlyGeneratedSuccessionKey}</span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(newlyGeneratedSuccessionKey);
                              setCopiedSuccessionKey(true);
                              setTimeout(() => setCopiedSuccessionKey(false), 2000);
                            }}
                            className="px-2.5 py-1 rounded bg-indigo-600 text-white text-[11px] font-bold"
                          >
                            {copiedSuccessionKey ? 'Copied' : 'Copy Key'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {isSystemAdmin &&
                  successionConfig?.successionEnabled &&
                  successionConfig.designatedSuccessorUid === auth.currentUser?.uid && (
                    <form onSubmit={handleEmergencyClaimSuccession} className="pt-2 flex flex-col sm:flex-row gap-2 text-xs">
                      <input
                        type="password"
                        required
                        value={emergencyClaimKey}
                        onChange={(e) => setEmergencyClaimKey(e.target.value)}
                        placeholder="Enter Board Succession Key (SUCC-XXXX-...)"
                        className="flex-1 px-3 py-2 bg-slate-900 border border-amber-700/70 rounded-xl font-mono text-slate-200 focus:outline-none focus:border-amber-500"
                      />
                      <button
                        type="submit"
                        disabled={successionBusy}
                        className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-slate-950 font-bold disabled:opacity-50"
                      >
                        {successionBusy ? 'Activating...' : 'Claim Emergency Super Admin Succession'}
                      </button>
                    </form>
                  )}
              </div>

              {/* Institutional Recovery Key Management Card (Strictly Super Administrator Only) */}
              {isSuperAdmin ? (
                <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center space-x-2 text-xs font-bold text-amber-300">
                        <Key className="w-4 h-4" />
                        <span>Institutional Master Recovery Key (PBKDF2-SHA256 Protected)</span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {recoveryConfig.configured
                          ? `Active key ending in ${recoveryConfig.keyHint} (${recoveryConfig.kdfAlgorithm || 'PBKDF2-SHA256'}, ${recoveryConfig.kdfIterations || 120000} rounds) • Last rotated by ${recoveryConfig.rotatedByEmail} on ${recoveryConfig.rotatedAtIso?.slice(0, 10)}`
                          : 'Not yet generated. Generate an offline emergency recovery cipher protected by salted PBKDF2-SHA256 (120,000 rounds) and 5-attempt lockout.'}
                      </p>
                      {(recoveryConfig.failedAttempts || 0) > 0 && (
                        <p className="text-[11px] text-rose-400 font-semibold">
                          Failed recovery key attempts logged: {recoveryConfig.failedAttempts}/5
                          {recoveryConfig.lockedUntilIso && new Date(recoveryConfig.lockedUntilIso).getTime() > Date.now()
                            ? ` (Locked until ${new Date(recoveryConfig.lockedUntilIso).toLocaleTimeString()})`
                            : ''}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={rotatingRecoveryKey}
                      onClick={() => void handleRotateRecoveryKey()}
                      className="flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-slate-950 font-bold text-xs transition disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${rotatingRecoveryKey ? 'animate-spin' : ''}`} />
                      <span>
                        {recoveryConfig.configured
                          ? 'Rotate Institutional Recovery Key'
                          : 'Generate Recovery Key'}
                      </span>
                    </button>
                  </div>

                  {newlyRotatedKey && (
                    <div className="p-3.5 bg-amber-950/60 border border-amber-700 rounded-xl space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-amber-200">
                          One-Time Recovery Key Display (Copy and store offline now)
                        </span>
                        <button
                          type="button"
                          onClick={() => setNewlyRotatedKey(null)}
                          className="text-amber-300 hover:text-white"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="flex items-center justify-between bg-slate-950 p-2.5 rounded-lg border border-amber-800/70 font-mono text-sm font-bold text-amber-300 tracking-wider">
                        <span>{newlyRotatedKey}</span>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(newlyRotatedKey);
                            setCopiedRecoveryKey(true);
                            setTimeout(() => setCopiedRecoveryKey(false), 2000);
                          }}
                          className="flex items-center space-x-1 px-2.5 py-1 rounded bg-amber-600 text-slate-950 text-xs font-bold"
                        >
                          {copiedRecoveryKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedRecoveryKey ? 'Copied' : 'Copy Key'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5 flex items-center space-x-2 text-xs text-slate-400">
                  <Lock className="w-4 h-4 text-amber-400 flex-shrink-0" />
                  <span>
                    Institutional Recovery Key viewing and rotation are restricted exclusively to the Super Administrator in Firestore security rules.
                  </span>
                </div>
              )}
            </div>

            {/* Staff Role Toolbar */}
            <div className="bg-slate-900 p-4 rounded-2xl border border-slate-800 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
              <div className="flex flex-1 items-center space-x-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    value={userSearchQuery}
                    onChange={(e) => setUserSearchQuery(e.target.value)}
                    placeholder="Search staff, teachers, bursars by name, email, stream..."
                    className="w-full pl-9 pr-4 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <select
                  value={userRoleFilter}
                  onChange={(e) => setUserRoleFilter(e.target.value as 'all' | 'admin' | 'principal' | 'teacher' | 'finance')}
                  className="bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-300 px-3 py-2 focus:outline-none focus:border-indigo-500"
                >
                  <option value="all">All Roles & Divisions</option>
                  <option value="admin">Administrators</option>
                  <option value="principal">Principals & Headteachers</option>
                  <option value="teacher">Class Teachers</option>
                  <option value="finance">Finance & Bursars</option>
                </select>

                <select
                  value={userSchoolFilter}
                  onChange={(e) => setUserSchoolFilter(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-300 px-3 py-2 focus:outline-none focus:border-indigo-500 max-w-[160px] truncate"
                >
                  <option value="all">All Schools</option>
                  {registeredSchools.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <button
                id="admin-add-staff-btn"
                onClick={() => setIsAddUserModalOpen(true)}
                className="flex items-center justify-center space-x-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-600/20 transition"
              >
                <Plus className="w-4 h-4" />
                <span>Assign New Staff Role</span>
              </button>
            </div>

            {/* Staff & Role Assignment Table */}
            <div className="bg-slate-900 rounded-2xl border border-slate-800 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/80 text-slate-400 uppercase tracking-wider font-semibold border-b border-slate-800">
                    <tr>
                      <th className="px-4 py-3">Staff Identity & Email</th>
                      <th className="px-4 py-3">Assigned Institutional Role</th>
                      <th className="px-4 py-3">Assigned Class / Scope</th>
                      <th className="px-4 py-3">Institution</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Role Management</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {filteredStaffUsers.map((user) => {
                      const isLocked = user.isLocked;
                      const isCurrentSignedUser = currentUser?.id === user.id;
                      const isAdminRow = user.role === 'admin' || Boolean(user.isAdmin);

                      return (
                        <tr key={user.id} className="hover:bg-slate-800/40 transition">
                          <td className="px-4 py-3">
                            <div className="flex items-center space-x-3">
                              {user.avatar ? (
                                <img
                                  src={user.avatar}
                                  alt={user.name}
                                  className="w-8 h-8 rounded-full object-cover ring-1 ring-slate-700"
                                />
                              ) : (
                                <div className="w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center font-bold text-slate-300">
                                  {user.name[0]}
                                </div>
                              )}
                              <div>
                                <p className="font-bold text-slate-200">{user.name}</p>
                                <p className="text-slate-400 font-mono text-[11px]">{user.email}</p>
                              </div>
                            </div>
                          </td>

                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center space-x-1 px-2.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                user.role === 'admin' || user.isAdmin
                                  ? 'bg-purple-950 text-purple-300 border border-purple-800'
                                  : user.staffDivision === 'principal'
                                  ? 'bg-amber-950 text-amber-300 border border-amber-800'
                                  : user.staffDivision === 'finance'
                                  ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                                  : user.staffDivision === 'teacher'
                                  ? 'bg-indigo-950 text-indigo-300 border border-indigo-800'
                                  : 'bg-slate-800 text-slate-300'
                              }`}
                            >
                              {user.staffDivision === 'principal' && <GraduationCap className="w-3 h-3 mr-1" />}
                              {user.staffDivision === 'finance' && <DollarSign className="w-3 h-3 mr-1" />}
                              {user.staffDivision === 'teacher' && <BookOpen className="w-3 h-3 mr-1" />}
                              {user.role === 'admin' && <ShieldCheck className="w-3 h-3 mr-1" />}
                              <span>
                                {user.role === 'admin'
                                  ? 'System Admin'
                                  : user.staffDivision
                                  ? user.staffDivision.toUpperCase()
                                  : user.role.toUpperCase()}
                              </span>
                            </span>
                            <p className="text-[11px] text-slate-400 mt-0.5">{user.title}</p>
                          </td>

                          <td className="px-4 py-3">
                            {user.staffDivision === 'teacher' ? (
                              <span className="font-bold text-indigo-400 bg-indigo-950/60 px-2 py-0.5 rounded border border-indigo-800">
                                {user.assignedClass || 'Unassigned'}
                              </span>
                            ) : user.staffDivision === 'finance' ? (
                              <span className="text-emerald-400 text-[11px]">Fee Invoicing & Payments</span>
                            ) : user.staffDivision === 'principal' ? (
                              <span className="text-amber-400 text-[11px]">All Pupils & Academic Overseer</span>
                            ) : (
                              <span className="text-slate-400 text-[11px]">Directorate Level</span>
                            )}
                          </td>

                          <td className="px-4 py-3">
                            <p className="text-slate-200">
                              {user.schoolName ||
                                (user.role === 'admin' ? 'Institutional Directorate' : 'Shule 101 Academy')}
                            </p>
                          </td>

                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[11px] font-semibold ${
                                isLocked
                                  ? 'text-rose-400 bg-rose-950 border border-rose-800'
                                  : 'text-emerald-400 bg-emerald-950'
                              }`}
                            >
                              {isLocked ? <Lock className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                              <span>{isLocked ? 'Suspended' : 'Active'}</span>
                            </span>
                          </td>

                          <td className="px-4 py-3 text-right">
                            <div className="flex items-center justify-end space-x-1.5">
                              {/* Edit / Update Staff Role (non-admin staff) */}
                              {!isAdminRow && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenEditStaff(user)}
                                  className="p-1.5 bg-slate-800 hover:bg-indigo-950 text-slate-300 hover:text-indigo-300 rounded-lg transition"
                                  title="Update Staff Profile & Role"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                              )}

                              {/* Send Password Reset Email */}
                              <button
                                type="button"
                                onClick={() => {
                                  void sendFirebasePasswordReset(user.email)
                                    .then(() => {
                                      setRegistryNotice(`Password reset email dispatched to ${user.email}.`);
                                    })
                                    .catch((err) => {
                                      setRegistryError(mapFirebaseAuthError(err));
                                    });
                                }}
                                className="p-1.5 bg-slate-800 hover:bg-indigo-950 text-slate-300 hover:text-indigo-300 rounded-lg transition"
                                title="Send Firebase password reset email"
                              >
                                <Send className="w-3.5 h-3.5" />
                              </button>

                              {/* Toggle Lock (Admin rows strictly restricted to Super Administrator) */}
                              {(!isAdminRow || isSuperAdmin) && (
                                <button
                                  type="button"
                                  onClick={() => toggleUserLock(user.id)}
                                  className={`p-1.5 rounded-lg transition ${
                                    isLocked
                                      ? 'bg-rose-900/60 text-rose-300 hover:bg-rose-800'
                                      : 'bg-slate-800 hover:bg-amber-950 text-slate-300 hover:text-amber-300'
                                  }`}
                                  title={isLocked ? 'Unlock Account' : 'Lock / Suspend Account'}
                                >
                                  {isLocked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                                </button>
                              )}

                              {/* Delete User (Admin rows strictly restricted to Super Administrator) */}
                              {!isCurrentSignedUser && (!isAdminRow || isSuperAdmin) && (
                                <button
                                  type="button"
                                  onClick={() => deleteSystemUser(user.id)}
                                  className="p-1.5 bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-400 rounded-lg transition"
                                  title="Delete User Profile"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ------------------------------------------------------------- */}
        {/* SECTION 4: PARENT-TO-STUDENT ROSTER & EXCEL TABLE SHEET       */}
        {/* ------------------------------------------------------------- */}
        {activeAdminTab === 'parent_roster' && allowedTabs.includes('parent_roster') && (
          <div className="space-y-4 animate-in fade-in">
            {/* Top Toolbar with Excel Import & Export Buttons */}
            <div className="bg-slate-900 p-4 rounded-2xl border border-slate-800 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
              <div className="flex flex-1 items-center space-x-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    value={mappingSearchQuery}
                    onChange={(e) => setMappingSearchQuery(e.target.value)}
                    placeholder="Search by student name, admission #, guardian name, email, phone, access code..."
                    className="w-full pl-9 pr-4 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <select
                  value={mappingGradeFilter}
                  onChange={(e) => setMappingGradeFilter(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-300 px-3 py-2 focus:outline-none focus:border-indigo-500"
                >
                  <option value="all">All Grades</option>
                  <option value="Grade 9">Grade 9</option>
                  <option value="Grade 10">Grade 10</option>
                  <option value="Grade 11">Grade 11</option>
                  <option value="Grade 12">Grade 12</option>
                </select>

                <select
                  value={mappingStatusFilter}
                  onChange={(e) => setMappingStatusFilter(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-300 px-3 py-2 focus:outline-none focus:border-indigo-500"
                >
                  <option value="all">All Access Statuses</option>
                  <option value="active">Active Access</option>
                  <option value="pending_invitation">Pending Invitation</option>
                  <option value="suspended">Suspended</option>
                </select>
              </div>

              {/* Action Buttons: Import Excel/CSV, Export Excel, Add Single */}
              <div className="flex items-center space-x-2">
                <input
                  type="file"
                  ref={fileInputRef}
                  accept=".csv,.txt"
                  onChange={handleImportCSVFile}
                  className="hidden"
                />

                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center space-x-1.5 px-3.5 py-2 bg-emerald-950 hover:bg-emerald-900 text-emerald-300 border border-emerald-800 rounded-xl text-xs font-bold transition"
                  title="Upload CSV / Excel spreadsheet containing parent and student rows"
                >
                  <Upload className="w-4 h-4" />
                  <span>Import Excel / CSV</span>
                </button>

                <button
                  onClick={handleExportParentRosterCSV}
                  className="flex items-center space-x-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-bold transition"
                  title="Download complete roster as formatted CSV spreadsheet"
                >
                  <Download className="w-4 h-4" />
                  <span>Export Spreadsheet</span>
                </button>

                <button
                  onClick={handleDownloadSampleCSV}
                  className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 border border-slate-700 rounded-xl text-xs"
                  title="Download CSV Sample Template"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                </button>

                <button
                  onClick={() => setIsAddMappingModalOpen(true)}
                  className="flex items-center space-x-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-600/20 transition"
                >
                  <Plus className="w-4 h-4" />
                  <span>Link Parent to Pupil</span>
                </button>
              </div>
            </div>

            {/* Import Notification Banner */}
            {importNotification && (
              <div className="p-3.5 bg-emerald-950/80 border border-emerald-800 text-emerald-200 text-xs rounded-xl flex items-center justify-between animate-in fade-in">
                <div className="flex items-center space-x-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                  <span>{importNotification}</span>
                </div>
                <button onClick={() => setImportNotification(null)} className="text-emerald-400 hover:text-white">
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* High-Volume Parent-to-Student Excel Roster Table */}
            <div className="bg-slate-900 rounded-2xl border border-slate-800 overflow-hidden shadow-xl">
              <div className="bg-slate-950 px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs text-slate-400">
                <div className="flex items-center space-x-2 font-mono">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
                  <span className="font-bold text-slate-200">PARENT & GUARDIAN ACCESS MATRIX</span>
                  <span>({filteredMappings.length} Records Loaded)</span>
                </div>
                <span className="text-[11px] text-slate-500">
                  Real-time synchronization with Pupil Attendance, Performance and Fee balances
                </span>
              </div>

              <div className="overflow-x-auto max-h-[600px]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/90 text-slate-400 uppercase tracking-wider font-semibold border-b border-slate-800 sticky top-0 z-10 backdrop-blur-sm">
                    <tr>
                      <th className="px-4 py-3">Adm No.</th>
                      <th className="px-4 py-3">Pupil Name & Grade</th>
                      <th className="px-4 py-3">Guardian Name & Relation</th>
                      <th className="px-4 py-3">Contact Email & Phone</th>
                      <th className="px-4 py-3">Portal Access Code</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filteredMappings.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-8 text-center text-slate-500">
                          No student-parent mappings found. Click "Import Excel / CSV" or "Link Parent to Pupil" to add.
                        </td>
                      </tr>
                    ) : (
                      filteredMappings.map((m) => (
                        <tr key={m.id} className="hover:bg-slate-800/40 transition">
                          <td className="px-4 py-3 font-mono font-bold text-slate-300">
                            {m.admissionNumber}
                          </td>

                          <td className="px-4 py-3">
                            <p className="font-bold text-white">{m.studentName}</p>
                            <span className="text-[11px] font-semibold text-indigo-400 bg-indigo-950/50 px-1.5 py-0.5 rounded border border-indigo-800">
                              {m.grade}
                            </span>
                          </td>

                          <td className="px-4 py-3">
                            <p className="font-bold text-slate-200">{m.guardianName}</p>
                            <span className="text-[10px] uppercase font-bold text-slate-400">
                              {m.relationship}
                            </span>
                          </td>

                          <td className="px-4 py-3">
                            <div className="space-y-0.5">
                              <p className="text-slate-300 font-mono text-[11px] flex items-center space-x-1">
                                <Mail className="w-3 h-3 text-slate-500" />
                                <span>{m.guardianEmail}</span>
                              </p>
                              <p className="text-slate-400 font-mono text-[11px] flex items-center space-x-1">
                                <Phone className="w-3 h-3 text-slate-500" />
                                <span>{m.guardianPhone}</span>
                              </p>
                            </div>
                          </td>

                          <td className="px-4 py-3 font-mono">
                            <span className="text-emerald-300 font-bold bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-800 text-[11px]">
                              {m.accessCode}
                            </span>
                          </td>

                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[11px] font-semibold ${
                                m.portalAccessStatus === 'active'
                                  ? 'text-emerald-400 bg-emerald-950 border border-emerald-800'
                                  : m.portalAccessStatus === 'pending_invitation'
                                  ? 'text-amber-400 bg-amber-950 border border-amber-800'
                                  : 'text-rose-400 bg-rose-950 border border-rose-800'
                              }`}
                            >
                              {m.portalAccessStatus === 'active' ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : (
                                <Clock className="w-3 h-3" />
                              )}
                              <span>{m.portalAccessStatus.replace('_', ' ')}</span>
                            </span>
                          </td>

                          <td className="px-4 py-3 text-right">
                            <div className="flex items-center justify-end space-x-1.5">
                              {/* Regenerate Code */}
                              <button
                                onClick={() => generateParentAccessCode(m.id)}
                                className="p-1.5 bg-slate-800 hover:bg-indigo-950 text-slate-300 hover:text-indigo-300 rounded-lg transition"
                                title="Regenerate Parent Access PIN"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                              </button>

                              {/* Toggle Active / Suspended */}
                              <button
                                onClick={() => toggleParentPortalAccess(m.id)}
                                className={`p-1.5 rounded-lg transition ${
                                  m.portalAccessStatus === 'active'
                                    ? 'bg-slate-800 hover:bg-amber-950 text-slate-300 hover:text-amber-300'
                                    : 'bg-rose-950 text-rose-300 hover:bg-rose-900'
                                }`}
                                title="Toggle Parent Access"
                              >
                                {m.portalAccessStatus === 'active' ? (
                                  <Lock className="w-3.5 h-3.5" />
                                ) : (
                                  <Unlock className="w-3.5 h-3.5" />
                                )}
                              </button>

                              {/* Delete Mapping */}
                              <button
                                onClick={() => deleteParentStudentMapping(m.id)}
                                className="p-1.5 bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-400 rounded-lg transition"
                                title="Remove Link"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ------------------------------------------------------------- */}
        {/* SECTION 5: SECURITY TELEMETRY & 403 INTRUSION AUDIT TRAIL     */}
        {/* ------------------------------------------------------------- */}
        {activeAdminTab === 'security' && allowedTabs.includes('security') && (
          <div className="space-y-4 animate-in fade-in">
            {/* Top Security Banner */}
            <div className="bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-800 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center space-x-2">
                  <Activity className="w-4 h-4 text-emerald-400 animate-pulse" />
                  <h2 className="text-sm font-bold text-white">Live Security Telemetry &amp; 403 Intercept Logs</h2>
                </div>
                <p className="text-xs text-slate-400">
                  Every unauthorized access attempt to <code className="text-rose-400 font-mono">/admin</code>, privilege change, and 2FA authentication challenge is recorded permanently.
                </p>
              </div>

              <div className="flex items-center space-x-2">
                <span className="inline-flex items-center space-x-1.5 px-3 py-2 bg-emerald-950/60 text-emerald-300 border border-emerald-800 rounded-xl text-xs font-bold">
                  <Lock className="w-3.5 h-3.5" />
                  <span>Append-Only Immutable Audit Ledger</span>
                </span>
              </div>
            </div>

            {/* Filter & Search Logs */}
            <div className="bg-slate-900 p-3.5 rounded-2xl border border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  value={logSearchQuery}
                  onChange={(e) => setLogSearchQuery(e.target.value)}
                  placeholder="Filter security events by actor email, IP address, resource, or event type..."
                  className="w-full pl-9 pr-4 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <select
                value={logSeverityFilter}
                onChange={(e) => setLogSeverityFilter(e.target.value as 'all' | 'critical' | 'high' | 'medium' | 'low')}
                className="bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-300 px-3 py-2 focus:outline-none focus:border-indigo-500"
              >
                <option value="all">All Severities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>

            {/* Audit Logs Table */}
            <div className="bg-slate-900 rounded-2xl border border-slate-800 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/80 text-slate-400 uppercase tracking-wider font-semibold border-b border-slate-800">
                    <tr>
                      <th className="px-4 py-3">Timestamp</th>
                      <th className="px-4 py-3">Severity & Status</th>
                      <th className="px-4 py-3">Event Classification</th>
                      <th className="px-4 py-3">Actor & Origin IP</th>
                      <th className="px-4 py-3">Target Resource</th>
                      <th className="px-4 py-3">Diagnostic Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 font-mono text-[11px]">
                    {filteredLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-800/40 transition">
                        <td className="px-4 py-3 whitespace-nowrap text-slate-400">{log.timestamp}</td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-block px-2 py-0.5 rounded font-bold text-[10px] uppercase ${
                              log.severity === 'critical'
                                ? 'bg-rose-950 text-rose-300 border border-rose-800'
                                : log.severity === 'high'
                                ? 'bg-amber-950 text-amber-300 border border-amber-800'
                                : log.severity === 'medium'
                                ? 'bg-indigo-950 text-indigo-300 border border-indigo-800'
                                : 'bg-slate-800 text-slate-300'
                            }`}
                          >
                            {log.severity} • {log.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-sans font-bold text-slate-200">
                          {log.eventType.replace(/_/g, ' ')}
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-indigo-300">{log.actorEmail}</p>
                          <p className="text-slate-500 text-[10px]">{log.ipAddress}</p>
                        </td>
                        <td className="px-4 py-3 text-emerald-400 font-semibold">{log.targetResource}</td>
                        <td className="px-4 py-3 font-sans text-slate-300 max-w-xs truncate" title={log.details}>
                          {log.details}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Immutable Firestore Admin & Succession Audit Trail */}
            <div className="bg-slate-900 rounded-2xl border border-indigo-800/50 overflow-hidden">
              <div className="px-4 py-3.5 bg-slate-950/90 border-b border-slate-800 flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <History className="w-4 h-4 text-indigo-400" />
                  <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                    Immutable Firestore Admin Audit Trail (/admin_audit_logs)
                  </h3>
                  <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-800 text-[10px] font-bold">
                    Append-Only
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void loadFirebaseAdminGovernance()}
                  className="text-xs text-indigo-400 hover:text-indigo-300 font-semibold flex items-center space-x-1"
                >
                  <RefreshCw className={`w-3 h-3 ${registryLoading ? 'animate-spin' : ''}`} />
                  <span>Sync Ledger</span>
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/60 text-slate-400 uppercase tracking-wider font-semibold border-b border-slate-800">
                    <tr>
                      <th className="px-4 py-2.5">Timestamp (UTC)</th>
                      <th className="px-4 py-2.5">Event</th>
                      <th className="px-4 py-2.5">Actor</th>
                      <th className="px-4 py-2.5">Target Resource</th>
                      <th className="px-4 py-2.5">Audit Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 font-mono text-[11px]">
                    {firestoreAuditLogs.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-5 text-center font-sans text-slate-400">
                          No immutable Firestore audit entries yet. Admin grants, revocations, and recovery key rotations appear here permanently.
                        </td>
                      </tr>
                    ) : (
                      firestoreAuditLogs.map((entry) => (
                        <tr key={entry.logId} className="hover:bg-slate-800/40">
                          <td className="px-4 py-2.5 whitespace-nowrap text-slate-400">
                            {entry.createdAtIso.slice(0, 19).replace('T', ' ')}
                          </td>
                          <td className="px-4 py-2.5 font-sans font-bold text-indigo-300">
                            {entry.eventType}
                          </td>
                          <td className="px-4 py-2.5 text-slate-200">{entry.actorEmail}</td>
                          <td className="px-4 py-2.5 text-emerald-400">{entry.targetResource}</td>
                          <td className="px-4 py-2.5 font-sans text-slate-300">{entry.details}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ------------------------------------------------------------- */}
        {/* SECTION 6: SYSTEM GOVERNANCE & EMERGENCY BROADCAST           */}
        {/* ------------------------------------------------------------- */}
        {activeAdminTab === 'governance' && allowedTabs.includes('governance') && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-in fade-in">
            {/* Emergency Broadcast System */}
            <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 space-y-4">
              <div className="flex items-center space-x-2 text-amber-400">
                <Radio className="w-5 h-5 animate-pulse" />
                <h3 className="text-sm font-bold text-white">System-Wide Emergency Broadcast Banner</h3>
              </div>
              <p className="text-xs text-slate-400">
                Publish instantaneous high-priority announcements displayed across all teacher, bursar, and parent interfaces.
              </p>

              <form onSubmit={handleSaveBroadcast} className="space-y-3 text-xs">
                <div className="flex items-center justify-between p-3 rounded-xl bg-slate-950 border border-slate-800">
                  <span className="font-semibold text-slate-200">Active Status</span>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={broadcastForm.enabled}
                      onChange={(e) => setBroadcastForm({ ...broadcastForm, enabled: e.target.checked })}
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-amber-600"></div>
                  </label>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Banner Alert Title</label>
                  <input
                    type="text"
                    value={broadcastForm.title}
                    onChange={(e) => setBroadcastForm({ ...broadcastForm, title: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Alert Body Message</label>
                  <textarea
                    rows={3}
                    value={broadcastForm.message}
                    onChange={(e) => setBroadcastForm({ ...broadcastForm, message: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500 resize-none"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Alert Severity Level</label>
                  <select
                    value={broadcastForm.severity}
                    onChange={(e) => setBroadcastForm({ ...broadcastForm, severity: e.target.value as 'info' | 'warning' | 'critical' })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="info">Informational Notification (Blue)</option>
                    <option value="warning">Warning / Action Required (Amber)</option>
                    <option value="critical">Critical Urgent Emergency (Red)</option>
                  </select>
                </div>

                <button
                  type="submit"
                  className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-xl shadow-md transition"
                >
                  Publish Broadcast Updates
                </button>
              </form>
            </div>

            {/* Directorate Infrastructure Health */}
            <div className="bg-slate-900 rounded-2xl border border-slate-800 p-5 space-y-4">
              <div className="flex items-center space-x-2 text-indigo-400">
                <Settings className="w-5 h-5" />
                <h3 className="text-sm font-bold text-white">Directorate Engine Diagnostics & Controls</h3>
              </div>
              <p className="text-xs text-slate-400">
                System telemetry and administrative overrides for Kenyan Ministry of Education compliance.
              </p>

              <div className="space-y-2.5 text-xs">
                <div className="p-3 bg-slate-950 rounded-xl border border-slate-800 flex justify-between items-center">
                  <div>
                    <p className="font-bold text-slate-200">2-Step Verification (Google Authenticator)</p>
                    <p className="text-slate-400 text-[11px]">Enforce Username/Password + RFC 6238 TOTP across administrative accounts</p>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 font-bold border border-emerald-800 text-[10px]">
                    ENFORCED
                  </span>
                </div>

                <div className="p-3 bg-slate-950 rounded-xl border border-slate-800 flex justify-between items-center">
                  <div>
                    <p className="font-bold text-slate-200">CBC Competency Registry API</p>
                    <p className="text-slate-400 text-[11px]">Automatic sync with National Assessment Directorate</p>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 font-bold border border-emerald-800 text-[10px]">
                    OPERATIONAL
                  </span>
                </div>

                <div className="p-3 bg-slate-950 rounded-xl border border-slate-800 flex justify-between items-center">
                  <div>
                    <p className="font-bold text-slate-200">M-Pesa C2B / B2C Instant Webhooks</p>
                    <p className="text-slate-400 text-[11px]">Paybill 400200 real-time payment reconciliation</p>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 font-bold border border-emerald-800 text-[10px]">
                    LIVE (100%)
                  </span>
                </div>
              </div>

              <div className="pt-2">
                <button
                  onClick={onSimulate403}
                  className="w-full py-2.5 bg-rose-950 hover:bg-rose-900 text-rose-300 font-bold rounded-xl border border-rose-800 transition text-xs flex items-center justify-center space-x-1.5"
                >
                  <ShieldAlert className="w-4 h-4" />
                  <span>Launch 403 Forbidden Intercept Simulation</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ------------------------------------------------------------- */}
        {/* SECTION 5: FEE RECEIPT CUSTOMIZER & PREFERENCES              */}
        {/* ------------------------------------------------------------- */}
        {activeAdminTab === 'receipt_customizer' && allowedTabs.includes('receipt_customizer') && (
          <div className="animate-in fade-in">
            <Suspense fallback={<AdminTabFallback />}>
              <ReceiptCustomizerTab />
            </Suspense>
          </div>
        )}

        {/* ------------------------------------------------------------- */}
        {/* SECTION 6: CBC REPORT CARD CUSTOMIZER (PRIMARY & HIGH SCHOOL) */}
        {/* ------------------------------------------------------------- */}
        {activeAdminTab === 'cbc_customizer' && allowedTabs.includes('cbc_customizer') && (
          <div className="animate-in fade-in">
            <Suspense fallback={<AdminTabFallback />}>
              <CBCReportCardCustomizerTab />
            </Suspense>
          </div>
        )}

        {/* ------------------------------------------------------------- */}
        {/* SECTION 7: CLOUDFLARE DATABASE INTEGRATION (D1 & WORKERS)     */}
        {/* ------------------------------------------------------------- */}
        {activeAdminTab === 'database' && allowedTabs.includes('database') && (
          <div className="animate-in fade-in">
            <Suspense fallback={<AdminTabFallback />}>
              <CloudflareDatabaseTab />
            </Suspense>
          </div>
        )}
      </main>

      {/* ------------------------------------------------------------- */}
      {/* MODAL 1: ADD / EDIT STAFF USER & ROLE ASSIGNMENT              */}
      {/* ------------------------------------------------------------- */}
      {isAddUserModalOpen && allowedTabs.includes('staff_roles') && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl animate-in zoom-in-95">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setIsAddUserModalOpen(false)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                  title="Back"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="w-8 h-8 rounded-lg bg-indigo-950 text-indigo-400 flex items-center justify-center">
                  <Users className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-white">Assign Staff / Teacher Role</h3>
              </div>
              <div className="flex items-center space-x-1.5">
                <button
                  type="button"
                  onClick={() => setIsAddUserModalOpen(false)}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold flex items-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <button
                  onClick={() => setIsAddUserModalOpen(false)}
                  className="text-slate-400 hover:text-white p-1 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveNewUser} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Full Name</label>
                <input
                  type="text"
                  required
                  value={newUserForm.name}
                  onChange={(e) => setNewUserForm({ ...newUserForm, name: e.target.value })}
                  placeholder="e.g. Mr. Timothy Cheruiyot"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Staff Institutional Email</label>
                <input
                  type="email"
                  required
                  value={newUserForm.email}
                  onChange={(e) => setNewUserForm({ ...newUserForm, email: e.target.value })}
                  placeholder="e.g. t.cheruiyot@shule101.edu"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Institutional Division</label>
                  <select
                    value={newUserForm.staffDivision}
                    onChange={(e) =>
                      setNewUserForm({
                        ...newUserForm,
                        staffDivision: e.target.value as Exclude<StaffDivision, 'admin'>,
                      })
                    }
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="teacher">Class Teacher</option>
                    <option value="principal">Principal / Head</option>
                    <option value="finance">Finance Bursar</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Assigned Class / Stream</label>
                  <select
                    disabled={newUserForm.staffDivision !== 'teacher'}
                    value={newUserForm.assignedClass}
                    onChange={(e) => setNewUserForm({ ...newUserForm, assignedClass: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500 disabled:opacity-40"
                  >
                    <option value="Grade 9-A">Grade 9-A</option>
                    <option value="Grade 9-B">Grade 9-B</option>
                    <option value="Grade 10-A">Grade 10-A</option>
                    <option value="Grade 10-B">Grade 10-B</option>
                    <option value="Grade 11-Science">Grade 11-Science</option>
                    <option value="Grade 11-Arts">Grade 11-Arts</option>
                    <option value="Grade 12-Science">Grade 12-Science</option>
                    <option value="Grade 12-Arts">Grade 12-Arts</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Assigned School</label>
                <select
                  value={newUserForm.schoolId}
                  onChange={(e) => setNewUserForm({ ...newUserForm, schoolId: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  {registeredSchools.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between p-2.5 bg-slate-950 rounded-xl border border-slate-800">
                <span className="font-semibold text-slate-300">Enforce 2-Step Authentication (2FA)</span>
                <input
                  type="checkbox"
                  checked={newUserForm.twoFactorEnabled}
                  onChange={(e) => setNewUserForm({ ...newUserForm, twoFactorEnabled: e.target.checked })}
                  className="w-4 h-4 text-indigo-600 rounded bg-slate-900 border-slate-700"
                />
              </div>

              <div className="pt-2 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setIsAddUserModalOpen(false)}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold flex items-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5 mr-1" />
                  <span>Back</span>
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold shadow-md shadow-indigo-600/30"
                >
                  Confirm Role Assignment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* MODAL 1B: UPDATE STAFF PROFILE & ROLE ASSIGNMENT              */}
      {/* ------------------------------------------------------------- */}
      {editingStaffUser && allowedTabs.includes('staff_roles') && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl animate-in zoom-in-95">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setEditingStaffUser(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                  title="Back"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="w-8 h-8 rounded-lg bg-indigo-950 text-indigo-400 flex items-center justify-center">
                  <Pencil className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-white">Update Staff Profile &amp; Role</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingStaffUser(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEditStaff} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Full Name</label>
                <input
                  type="text"
                  required
                  value={editStaffForm.name}
                  onChange={(e) => setEditStaffForm({ ...editStaffForm, name: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Institutional Email</label>
                <input
                  type="email"
                  required
                  value={editStaffForm.email}
                  onChange={(e) => setEditStaffForm({ ...editStaffForm, email: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Institutional Division</label>
                  <select
                    value={editStaffForm.staffDivision}
                    onChange={(e) =>
                      setEditStaffForm({
                        ...editStaffForm,
                        staffDivision: e.target.value as Exclude<StaffDivision, 'admin'>,
                      })
                    }
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="teacher">Class Teacher</option>
                    <option value="principal">Principal / Head</option>
                    <option value="finance">Finance Bursar</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Assigned Class / Stream</label>
                  <select
                    disabled={editStaffForm.staffDivision !== 'teacher'}
                    value={editStaffForm.assignedClass}
                    onChange={(e) => setEditStaffForm({ ...editStaffForm, assignedClass: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500 disabled:opacity-40"
                  >
                    <option value="Grade 9-A">Grade 9-A</option>
                    <option value="Grade 9-B">Grade 9-B</option>
                    <option value="Grade 10-A">Grade 10-A</option>
                    <option value="Grade 10-B">Grade 10-B</option>
                    <option value="Grade 11-Science">Grade 11-Science</option>
                    <option value="Grade 11-Arts">Grade 11-Arts</option>
                    <option value="Grade 12-Science">Grade 12-Science</option>
                    <option value="Grade 12-Arts">Grade 12-Arts</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Role Title</label>
                  <input
                    type="text"
                    value={editStaffForm.title}
                    onChange={(e) => setEditStaffForm({ ...editStaffForm, title: e.target.value })}
                    placeholder="e.g. Senior Science Teacher"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Phone</label>
                  <input
                    type="text"
                    value={editStaffForm.phone}
                    onChange={(e) => setEditStaffForm({ ...editStaffForm, phone: e.target.value })}
                    placeholder="+254 700 000 000"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Assigned School</label>
                <select
                  value={editStaffForm.schoolId}
                  onChange={(e) => setEditStaffForm({ ...editStaffForm, schoolId: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  {registeredSchools.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between p-2.5 bg-slate-950 rounded-xl border border-slate-800">
                <span className="font-semibold text-slate-300">Enforce 2-Step Authentication (2FA)</span>
                <input
                  type="checkbox"
                  checked={editStaffForm.twoFactorEnabled}
                  onChange={(e) => setEditStaffForm({ ...editStaffForm, twoFactorEnabled: e.target.checked })}
                  className="w-4 h-4 text-indigo-600 rounded bg-slate-900 border-slate-700"
                />
              </div>

              <div className="pt-2 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setEditingStaffUser(null)}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold flex items-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5 mr-1" />
                  <span>Cancel</span>
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold shadow-md shadow-indigo-600/30"
                >
                  Save Staff Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* MODAL 2: LINK PARENT TO PUPIL (PARENT-STUDENT MAPPING)        */}
      {/* ------------------------------------------------------------- */}
      {isAddMappingModalOpen && allowedTabs.includes('parent_roster') && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl animate-in zoom-in-95">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setIsAddMappingModalOpen(false)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                  title="Back"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="w-8 h-8 rounded-lg bg-emerald-950 text-emerald-400 flex items-center justify-center">
                  <FileSpreadsheet className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-white">Link Parent / Guardian to Pupil</h3>
              </div>
              <div className="flex items-center space-x-1.5">
                <button
                  type="button"
                  onClick={() => setIsAddMappingModalOpen(false)}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold flex items-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <button
                  onClick={() => setIsAddMappingModalOpen(false)}
                  className="text-slate-400 hover:text-white p-1 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveNewMapping} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Pupil Full Name</label>
                  <input
                    type="text"
                    required
                    value={newMappingForm.studentName}
                    onChange={(e) => setNewMappingForm({ ...newMappingForm, studentName: e.target.value })}
                    placeholder="e.g. Zuberi Ochieng"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Admission Number</label>
                  <input
                    type="text"
                    required
                    value={newMappingForm.admissionNumber}
                    onChange={(e) => setNewMappingForm({ ...newMappingForm, admissionNumber: e.target.value })}
                    placeholder="e.g. ADM-2025-088"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Grade / Stream</label>
                  <select
                    value={newMappingForm.grade}
                    onChange={(e) => setNewMappingForm({ ...newMappingForm, grade: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="Grade 9-A">Grade 9-A</option>
                    <option value="Grade 9-B">Grade 9-B</option>
                    <option value="Grade 10-A">Grade 10-A</option>
                    <option value="Grade 10-B">Grade 10-B</option>
                    <option value="Grade 11-Science">Grade 11-Science</option>
                    <option value="Grade 11-Arts">Grade 11-Arts</option>
                    <option value="Grade 12-Science">Grade 12-Science</option>
                    <option value="Grade 12-Arts">Grade 12-Arts</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Relationship</label>
                  <select
                    value={newMappingForm.relationship}
                    onChange={(e) => setNewMappingForm({ ...newMappingForm, relationship: e.target.value as ParentStudentMapping['relationship'] })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="Mother">Mother</option>
                    <option value="Father">Father</option>
                    <option value="Guardian">Guardian</option>
                    <option value="Sponsor">Sponsor</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Guardian Full Name</label>
                <input
                  type="text"
                  required
                  value={newMappingForm.guardianName}
                  onChange={(e) => setNewMappingForm({ ...newMappingForm, guardianName: e.target.value })}
                  placeholder="e.g. Amina Ochieng"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Guardian Email (Portal Login)</label>
                  <input
                    type="email"
                    required
                    value={newMappingForm.guardianEmail}
                    onChange={(e) => setNewMappingForm({ ...newMappingForm, guardianEmail: e.target.value })}
                    placeholder="e.g. parent.amina@shule101.edu"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Guardian Phone Number (SMS/M-Pesa)</label>
                  <input
                    type="text"
                    value={newMappingForm.guardianPhone}
                    onChange={(e) => setNewMappingForm({ ...newMappingForm, guardianPhone: e.target.value })}
                    placeholder="+254 712 345 678"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="p-3 bg-emerald-950/40 border border-emerald-800/80 rounded-xl text-[11px] text-emerald-300">
                A unique Parent Portal access code (e.g. <strong className="font-mono">SHULE-PRNT-XXXX</strong>) will automatically be generated and linked to this pupil record.
              </div>

              <div className="pt-2 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setIsAddMappingModalOpen(false)}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold flex items-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5 mr-1" />
                  <span>Back</span>
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-md"
                >
                  Save & Link Parent to Pupil
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* MODAL 3: REGISTER NEW INSTITUTION                            */}
      {/* ------------------------------------------------------------- */}
      {isAddSchoolModalOpen && allowedTabs.includes('schools') && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl animate-in zoom-in-95">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setIsAddSchoolModalOpen(false)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                  title="Back"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="w-8 h-8 rounded-lg bg-indigo-950 text-indigo-400 flex items-center justify-center">
                  <School className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-white">Register New School Institution</h3>
              </div>
              <div className="flex items-center space-x-1.5">
                <button
                  type="button"
                  onClick={() => setIsAddSchoolModalOpen(false)}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold flex items-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <button
                  onClick={() => setIsAddSchoolModalOpen(false)}
                  className="text-slate-400 hover:text-white p-1 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveNewSchool} className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-1">
                  <label className="block text-slate-400 mb-1 font-semibold">School Code</label>
                  <input
                    type="text"
                    required
                    value={newSchoolForm.code}
                    onChange={(e) => setNewSchoolForm({ ...newSchoolForm, code: e.target.value })}
                    placeholder="e.g. SC-006"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 uppercase font-mono focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-slate-400 mb-1 font-semibold">Institution Full Name</label>
                  <input
                    type="text"
                    required
                    value={newSchoolForm.name}
                    onChange={(e) => setNewSchoolForm({ ...newSchoolForm, name: e.target.value })}
                    placeholder="e.g. Alliance National High School"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">County / City</label>
                  <input
                    type="text"
                    value={newSchoolForm.countyOrCity}
                    onChange={(e) => setNewSchoolForm({ ...newSchoolForm, countyOrCity: e.target.value })}
                    placeholder="e.g. Kiambu County"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Subscription Tier</label>
                  <select
                    value={newSchoolForm.tier}
                    onChange={(e) => setNewSchoolForm({ ...newSchoolForm, tier: e.target.value as SubscriptionTier })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="Trial">Trial Plan (Free)</option>
                    <option value="Standard CBC">Standard CBC (KSh 50,000/term)</option>
                    <option value="Enterprise Plus">Enterprise Plus (KSh 95,000/term)</option>
                    <option value="National Directorate">National Directorate (KSh 350,000/yr)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Principal / Headteacher Name</label>
                  <input
                    type="text"
                    value={newSchoolForm.principalName}
                    onChange={(e) => setNewSchoolForm({ ...newSchoolForm, principalName: e.target.value })}
                    placeholder="e.g. Dr. Arthur Vance"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Initial Pupil Capacity</label>
                  <input
                    type="number"
                    value={newSchoolForm.studentCount}
                    onChange={(e) => setNewSchoolForm({ ...newSchoolForm, studentCount: Number(e.target.value) })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setIsAddSchoolModalOpen(false)}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold flex items-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5 mr-1" />
                  <span>Back</span>
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold shadow-md"
                >
                  Onboard & Register School
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* MODAL 4: EDIT SUBSCRIPTION PLAN                              */}
      {/* ------------------------------------------------------------- */}
      {editingSubscription && allowedTabs.includes('subscriptions') && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl animate-in zoom-in-95">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setEditingSubscription(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                  title="Back"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <CreditCard className="w-5 h-5 text-emerald-400" />
                <h3 className="text-sm font-bold text-white">Modify Subscription Plan</h3>
              </div>
              <div className="flex items-center space-x-1.5">
                <button
                  type="button"
                  onClick={() => setEditingSubscription(null)}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold flex items-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <button
                  onClick={() => setEditingSubscription(null)}
                  className="text-slate-400 hover:text-white p-1 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Subscription Tier</label>
                <select
                  value={editingSubscription.tier}
                  onChange={(e) => setEditingSubscription({ ...editingSubscription, tier: e.target.value as SubscriptionTier })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                >
                  <option value="Trial">Trial</option>
                  <option value="Standard CBC">Standard CBC</option>
                  <option value="Enterprise Plus">Enterprise Plus</option>
                  <option value="National Directorate">National Directorate</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Billing Status</label>
                  <select
                    value={editingSubscription.status}
                    onChange={(e) => setEditingSubscription({ ...editingSubscription, status: e.target.value as SchoolSubscription['status'] })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="active">Active</option>
                    <option value="expiring_soon">Expiring Soon</option>
                    <option value="grace_period">Grace Period</option>
                    <option value="expired">Expired</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Amount (KSh)</label>
                  <input
                    type="number"
                    value={editingSubscription.amountKSH}
                    onChange={(e) => setEditingSubscription({ ...editingSubscription, amountKSH: Number(e.target.value) })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Next Renewal Date</label>
                <input
                  type="date"
                  value={editingSubscription.nextRenewalDate}
                  onChange={(e) => setEditingSubscription({ ...editingSubscription, nextRenewalDate: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="pt-2 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setEditingSubscription(null)}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold flex items-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5 mr-1" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateSchoolSubscription(editingSubscription);
                    setEditingSubscription(null);
                  }}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold shadow-md"
                >
                  Update Subscription
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* ------------------------------------------------------------- */}
      {/* MODAL: REGISTER / PROMOTE NEW FIREBASE ADMIN                  */}
      {/* ------------------------------------------------------------- */}
      {isPromoteAdminModalOpen && isSuperAdmin && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-indigo-800/70 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setIsPromoteAdminModalOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                  title="Back"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="w-8 h-8 rounded-lg bg-indigo-950 text-indigo-400 flex items-center justify-center border border-indigo-800">
                  <UserPlus className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-white">Register / Promote New Administrator</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsPromoteAdminModalOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 bg-indigo-950/50 border border-indigo-800/70 rounded-xl text-[11px] text-indigo-200 leading-relaxed">
              <strong>Prerequisites:</strong> The incoming administrator must first sign up or sign in with Google on Shule 101 and verify their email address. Promoting them writes their Firebase UID to <code className="font-mono text-indigo-300">/admins/{'{uid}'}</code>.
            </div>

            {promoteError && (
              <div className="p-3 bg-rose-950/70 border border-rose-800 rounded-xl text-xs text-rose-300">
                {promoteError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 text-xs">
              <button
                type="button"
                onClick={() => setPromoteMode('directory')}
                className={`py-2 rounded-xl border font-bold transition ${
                  promoteMode === 'directory'
                    ? 'bg-indigo-600 text-white border-indigo-500'
                    : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                Select Registered User
              </button>
              <button
                type="button"
                onClick={() => setPromoteMode('manual')}
                className={`py-2 rounded-xl border font-bold transition ${
                  promoteMode === 'manual'
                    ? 'bg-indigo-600 text-white border-indigo-500'
                    : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                Enter Firebase UID Manually
              </button>
            </div>

            <form onSubmit={handlePromoteAdminSubmit} className="space-y-3 text-xs">
              {promoteMode === 'directory' && (
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">
                    Select Registered User (/user_directory)
                  </label>
                  <select
                    value={selectedDirectoryUid}
                    onChange={(e) => handleSelectDirectoryCandidate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="">-- Choose a registered user --</option>
                    {promotableDirectoryUsers.map((u) => (
                      <option key={u.uid} value={u.uid}>
                        {u.displayName} ({u.email}) {u.emailVerified ? '• Verified' : '• Unverified'}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Target Firebase Auth UID</label>
                <input
                  type="text"
                  required
                  value={promoteForm.uid}
                  onChange={(e) => setPromoteForm({ ...promoteForm, uid: e.target.value })}
                  placeholder="e.g. aBcDeFgHiJkLmNoPqRsTuVwXyZ12"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Verified Email</label>
                  <input
                    type="email"
                    required
                    value={promoteForm.email}
                    onChange={(e) => setPromoteForm({ ...promoteForm, email: e.target.value })}
                    placeholder="successor@institution.org"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Full Name</label>
                  <input
                    type="text"
                    required
                    value={promoteForm.displayName}
                    onChange={(e) => setPromoteForm({ ...promoteForm, displayName: e.target.value })}
                    placeholder="Full Name"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Administrative Title</label>
                <input
                  type="text"
                  required
                  value={promoteForm.title}
                  onChange={(e) => setPromoteForm({ ...promoteForm, title: e.target.value })}
                  placeholder="e.g. Deputy Systems Administrator"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Administrative Tier</label>
                  <select
                    value={promoteForm.adminLevel}
                    onChange={(e) =>
                      setPromoteForm({
                        ...promoteForm,
                        adminLevel: e.target.value as 'system_admin' | 'department_admin',
                      })
                    }
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="system_admin">System Administrator (Tier 2)</option>
                    <option value="department_admin">Department Administrator (Tier 3)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Department Scope</label>
                  <select
                    disabled={promoteForm.adminLevel !== 'department_admin'}
                    value={promoteForm.departmentScope}
                    onChange={(e) =>
                      setPromoteForm({
                        ...promoteForm,
                        departmentScope: e.target.value as Exclude<DepartmentAdminScope, 'all'>,
                      })
                    }
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500 disabled:opacity-40"
                  >
                    <option value="operations">Operations (Parent Roster)</option>
                    <option value="finance">Finance (Subscriptions &amp; Receipts)</option>
                    <option value="academics">Academics (CBC Report Cards)</option>
                    <option value="it_security">IT Security (Audit Logs)</option>
                  </select>
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setIsPromoteAdminModalOpen(false)}
                  className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <button
                  type="submit"
                  disabled={promotingBusy}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold shadow-md disabled:opacity-50"
                >
                  {promotingBusy ? 'Writing /admins Record...' : 'Grant Admin Clearance'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* MODAL: EDIT EXISTING ADMIN TIER & DEPARTMENT SCOPE            */}
      {/* ------------------------------------------------------------- */}
      {editTargetAdmin && isSuperAdmin && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-indigo-800/70 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setEditTargetAdmin(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                  title="Back"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <h3 className="text-sm font-bold text-white">Modify Administrator Privileges</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditTargetAdmin(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 bg-slate-950 border border-slate-800 rounded-xl text-xs">
              <p className="font-bold text-white">{editTargetAdmin.email}</p>
              <p className="font-mono text-slate-500 text-[10px]">UID: {editTargetAdmin.uid}</p>
            </div>

            {editAdminError && (
              <div className="p-3 bg-rose-950/70 border border-rose-800 rounded-xl text-xs text-rose-300">
                {editAdminError}
              </div>
            )}

            <form onSubmit={handleEditAdminSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Full Name</label>
                <input
                  type="text"
                  required
                  value={editAdminForm.displayName}
                  onChange={(e) => setEditAdminForm({ ...editAdminForm, displayName: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Title</label>
                <input
                  type="text"
                  required
                  value={editAdminForm.title}
                  onChange={(e) => setEditAdminForm({ ...editAdminForm, title: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Admin Tier</label>
                  <select
                    value={editAdminForm.adminLevel}
                    onChange={(e) =>
                      setEditAdminForm({
                        ...editAdminForm,
                        adminLevel: e.target.value as 'system_admin' | 'department_admin',
                      })
                    }
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="system_admin">System Admin (Tier 2)</option>
                    <option value="department_admin">Department Admin (Tier 3)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1 font-semibold">Department Scope</label>
                  <select
                    disabled={editAdminForm.adminLevel !== 'department_admin'}
                    value={editAdminForm.departmentScope}
                    onChange={(e) =>
                      setEditAdminForm({
                        ...editAdminForm,
                        departmentScope: e.target.value as Exclude<DepartmentAdminScope, 'all'>,
                      })
                    }
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-indigo-500 disabled:opacity-40"
                  >
                    <option value="operations">Operations</option>
                    <option value="finance">Finance</option>
                    <option value="academics">Academics</option>
                    <option value="it_security">IT Security</option>
                  </select>
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setEditTargetAdmin(null)}
                  className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <button
                  type="submit"
                  disabled={editingAdminBusy}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold disabled:opacity-50"
                >
                  {editingAdminBusy ? 'Saving...' : 'Update Privileges'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* MODAL: REVOKE / DELETE DEPARTING OR DECEASED ADMIN            */}
      {/* ------------------------------------------------------------- */}
      {revokeTargetAdmin && isSuperAdmin && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-rose-800/80 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setRevokeTargetAdmin(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                  title="Back"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="w-8 h-8 rounded-lg bg-rose-950 text-rose-400 flex items-center justify-center border border-rose-800">
                  <UserMinus className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-white">Revoke / Delete Administrator Access</h3>
              </div>
              <button
                type="button"
                onClick={() => setRevokeTargetAdmin(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 bg-slate-950 border border-slate-800 rounded-xl text-xs space-y-1">
              <p className="font-bold text-white">{revokeTargetAdmin.displayName}</p>
              <p className="font-mono text-slate-400 text-[11px]">{revokeTargetAdmin.email}</p>
              <p className="font-mono text-slate-500 text-[10px]">UID: {revokeTargetAdmin.uid}</p>
            </div>

            {revokeError && (
              <div className="p-3 bg-rose-950/70 border border-rose-800 rounded-xl text-xs text-rose-300">
                {revokeError}
              </div>
            )}

            <form onSubmit={handleRevokeAdminConfirm} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Reason for Revocation</label>
                <select
                  value={revokeReason}
                  onChange={(e) => setRevokeReason(e.target.value as typeof revokeReason)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-rose-500"
                >
                  <option value="Resignation / Voluntary Departure">Resignation / Voluntary Departure</option>
                  <option value="Deceased / Succession Handover">Deceased / Succession Handover</option>
                  <option value="Role Transfer">Role Transfer</option>
                  <option value="Security Revocation">Security Revocation</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-400 mb-1 font-semibold">Audit Notes (Optional)</label>
                <input
                  type="text"
                  value={revokeNotes}
                  onChange={(e) => setRevokeNotes(e.target.value)}
                  placeholder="e.g. Handover verified by Board"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-slate-200 focus:outline-none focus:border-rose-500"
                />
              </div>

              <div className="p-3 bg-emerald-950/30 border border-emerald-800/60 rounded-xl text-[11px] text-emerald-200 leading-relaxed">
                <strong>Historical Data Preservation:</strong> Revoking strips active administrative clearance and blocks pre-existing sessions immediately via <code className="font-mono">/admin_revocations</code>, while permanently preserving all audit logs, legal consent receipts, staff directory attribution, and school records.
              </div>

              <div className="p-3 bg-amber-950/40 border border-amber-800/60 rounded-xl flex items-start space-x-2 text-[11px] text-amber-200 leading-relaxed">
                <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                <span>
                  Also disable or delete their sign-in account in <strong>Firebase Console &rarr; Authentication &rarr; Users</strong> to immediately revoke refresh tokens across all devices, and rotate the Institutional Recovery Key if they held a copy.
                </span>
              </div>

              <div className="pt-2 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setRevokeTargetAdmin(null)}
                  className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <button
                  type="submit"
                  disabled={revokingBusy}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold shadow-md disabled:opacity-50"
                >
                  {revokingBusy ? 'Revoking Access...' : 'Confirm Permanent Revocation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
