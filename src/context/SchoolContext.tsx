import React, { createContext, useContext, useState, useEffect, useMemo, useRef, useCallback, ReactNode } from 'react';
import {
  Student,
  StudentAcademicRecord,
  DailyAttendanceEntry,
  FeeInvoice,
  DirectMessage,
  MessageThread,
  SchoolAnnouncement,
  AttendanceStatus,
  FeeStatus,
  MessageCategory,
  SubjectAssessment,
  UserAccount,
  RegisteredSchool,
  StaffDivision,
  AdminSession,
  SecurityAuditLog,
  EmergencyBroadcast,
  SchoolSubscription,
  ParentStudentMapping,
  FeeReceiptTemplateConfig,
  CustomReceiptField,
  StandardFeeItemConfig,
  CBCReportCardConfig,
  CBCPerformanceLevelConfig,
  CBCCompetencyItem,
  CBCValueItem,
  CBCSubjectItemConfig,
  LegalAcceptanceChannel,
  LegalConsentRecord,
} from '../types';
import { LEGAL_POLICY_VERSION } from '../data/legalPolicies';
import {
  DEFAULT_FEE_RECEIPT_CONFIG,
  RECEIPT_PRESETS,
} from '../data/mockReceiptConfig';
import {
  DEFAULT_CBC_REPORT_CARD_CONFIG,
  CBC_TEMPLATE_PRESETS,
  DEFAULT_PRIMARY_SUBJECTS,
  DEFAULT_JUNIOR_SUBJECTS,
  DEFAULT_HIGH_SCHOOL_SUBJECTS,
} from '../data/mockCBCReportCardConfig';

import {
  REGISTERED_SCHOOLS,
  DEFAULT_REGISTERED_SCHOOL,
} from '../data/registeredSchools';
import {
  INITIAL_STUDENTS,
  INITIAL_ACADEMIC_RECORDS,
  generateInitialAttendance,
  INITIAL_FEE_INVOICES,
  INITIAL_MESSAGE_THREADS,
  INITIAL_DIRECT_MESSAGES,
  INITIAL_ANNOUNCEMENTS,
} from '../data/mockData';
import { DEMO_ACCOUNTS } from '../data/authAccounts';
import { INITIAL_AUDIT_LOGS } from '../data/mockAuditLogs';
import {
  INITIAL_SUBSCRIPTIONS,
  INITIAL_PARENT_STUDENT_MAPPINGS,
} from '../data/mockSubscriptions';
import { getTeacherForGradeAndSection } from '../utils/teacherAssignment';
import {
  STORAGE_KEYS,
  readStoredJson,
  writeStoredJson,
  removeStoredKey,
  normalizeArrayWithSchoolId,
  computeLetterGradeAndGpa,
  buildBaselineAcademicRecord,
} from '../utils/schoolStorage';
import {
  syncDatabaseToCloudflare,
  pullDatabaseFromCloudflare,
  getCloudflareConfig,
} from '../utils/cloudflareSync';
import {
  auth,
  subscribeToFirebaseAuth,
  subscribeToFirebaseAdminStatus,
  loadFirebaseUserProfile,
  signOutFirebase,
  refreshFirebaseEmailVerification,
  getFirebaseLegalConsent,
  recordFirebaseLegalConsent,
  checkIsFirebaseAdmin,
  reauthenticateFirebaseAdminWithPassword,
  reauthenticateFirebaseAdminWithGoogle,
  verifyAdminRecoveryKey,
  verifyAdminTotpChallenge,
  appendFirebaseAdminAuditLog,
  mapFirebaseAuthError,
} from '../firebase';

interface SchoolContextType {
  activeRole: 'staff' | 'parent';
  setActiveRole: (role: 'staff' | 'parent') => void;
  selectedParentStudentId: string;
  setSelectedParentStudentId: (id: string) => void;
  selectedDate: string;
  setSelectedDate: (date: string) => void;
  selectedGrade: string;
  setSelectedGrade: (grade: string) => void;

  students: Student[];
  academicRecords: StudentAcademicRecord[];
  attendance: DailyAttendanceEntry[];
  invoices: FeeInvoice[];
  threads: MessageThread[];
  messages: DirectMessage[];
  announcements: SchoolAnnouncement[];

  // Statistics
  stats: {
    totalStudents: number;
    todayAttendanceRate: number;
    presentCountToday: number;
    absentCountToday: number;
    lateCountToday: number;
    totalFeesBilled: number;
    totalFeesCollected: number;
    totalFeesOutstanding: number;
    collectionRate: number;
    schoolAverageGpa: number;
    unreadStaffMessages: number;
  };

  // Actions
  addStudent: (
    studentData: Omit<Student, 'id' | 'admissionNo' | 'rollNumber' | 'enrollmentDate'> & {
      initialFeeAmount?: number;
      feeNotes?: string;
    }
  ) => Student;
  markAttendance: (
    studentId: string,
    date: string,
    status: AttendanceStatus,
    notes?: string,
    whereabouts?: string,
    emergencyNotes?: string,
    timeIn?: string,
    reportedBy?: string
  ) => void;
  updateAttendanceWhereabouts: (
    studentId: string,
    date: string,
    whereabouts: string,
    emergencyNotes?: string,
    reportedBy?: string
  ) => void;
  markBulkAttendance: (studentIds: string[], date: string, status: AttendanceStatus) => void;
  updateAcademicGrade: (studentId: string, subjectId: string, scores: Partial<SubjectAssessment>, remarks?: string) => void;
  recordFeePayment: (
    invoiceId: string,
    amount: number,
    paymentMethod: 'Bank Transfer' | 'Credit/Debit Card' | 'Cash' | 'Mobile Money' | 'Online Portal',
    notes?: string
  ) => void;
  sendDirectMessage: (
    studentId: string,
    content: string,
    category?: MessageCategory,
    overrideSender?: { role: 'school_admin' | 'teacher' | 'parent'; name: string },
    attachments?: string[]
  ) => void;
  markThreadRead: (threadId: string, asRole: 'staff' | 'parent') => void;
  createAnnouncement: (
    title: string,
    content: string,
    priority: 'normal' | 'important' | 'urgent',
    targetAudience: 'All Parents & Students' | 'Grade 9' | 'Grade 10' | 'Grade 11' | 'Grade 12',
    tag: string
  ) => void;
  sendAutomatedNoticeToParent: (studentId: string, type: 'attendance_alert' | 'fee_reminder' | 'performance_report') => void;
  resetToDemoData: () => void;
  getStudentAttendanceRate: (studentId: string) => number;
  getStudentAcademicRecord: (studentId: string) => StudentAcademicRecord | undefined;

  // Authentication
  currentUser: UserAccount | null;
  login: (account: UserAccount, selectedSchool?: RegisteredSchool) => void;
  logout: () => void;
  refreshEmailVerification: () => Promise<boolean>;

  // Legal Consent (Privacy Policy & Terms and Conditions)
  currentUserConsent: LegalConsentRecord | null;
  hasAcceptedCurrentLegalPolicies: boolean;
  recordLegalConsentAcceptance: (
    channel?: LegalAcceptanceChannel,
    overrideUser?: UserAccount
  ) => Promise<LegalConsentRecord | null>;

  // Dedicated Admin Section & 2FA Security
  adminSession: AdminSession | null;
  verifyAdmin2FA: (
    email: string,
    secret: string,
    method: 'totp' | 'firebase_password' | 'firebase_google' | 'recovery_key',
    actorName?: string
  ) => Promise<{ success: boolean; error?: string }>;
  logoutAdminSession: () => void;
  auditLogs: SecurityAuditLog[];
  logSecurityEvent: (event: Omit<SecurityAuditLog, 'id' | 'timestamp'>) => void;

  // System Users & IAM Management
  systemUsers: UserAccount[];
  addSystemUser: (user: UserAccount) => void;
  updateSystemUser: (updatedUser: UserAccount) => void;
  deleteSystemUser: (userId: string) => void;
  toggleUserLock: (userId: string) => void;

  // School Subscriptions & Licensing
  subscriptions: SchoolSubscription[];
  updateSchoolSubscription: (subscription: SchoolSubscription) => void;
  renewSubscription: (schoolId: string, monthsToAdd?: number) => void;

  // Parent-Student Mapping Roster
  parentStudentMappings: ParentStudentMapping[];
  addParentStudentMapping: (mapping: ParentStudentMapping) => void;
  deleteParentStudentMapping: (id: string) => void;
  bulkImportParentStudentMappings: (mappings: ParentStudentMapping[]) => { count: number; added: number; updated: number };
  toggleParentPortalAccess: (id: string) => void;
  generateParentAccessCode: (id: string) => string;

  // National School Registry
  registeredSchools: RegisteredSchool[];
  addRegisteredSchool: (school: RegisteredSchool) => void;
  currentSchool: RegisteredSchool;
  setCurrentSchool: (school: RegisteredSchool) => void;

  // Emergency Broadcast & Global Overrides
  emergencyBroadcast: EmergencyBroadcast;
  setEmergencyBroadcast: (broadcast: EmergencyBroadcast) => void;

  // Staff Divisions, Directorate Clearance & Class/Data Scoping
  isDirectorateAdmin: boolean;
  authorizedSchoolIds: string[];
  activeDivision: StaffDivision | null;
  setActiveDivision: (division: StaffDivision | null) => void;
  assignedClass: string;
  setAssignedClass: (className: string) => void;
  accessibleStudents: Student[];
  accessibleAcademicRecords: StudentAcademicRecord[];
  accessibleAttendance: DailyAttendanceEntry[];
  accessibleInvoices: FeeInvoice[];
  accessibleThreads: MessageThread[];
  accessibleMessages: DirectMessage[];
  accessibleAnnouncements: SchoolAnnouncement[];
  accessibleParentStudentMappings: ParentStudentMapping[];

  // Fee Management for Finance Department
  editStudentFeeBalance: (invoiceId: string, newBalance: number, notes?: string) => void;
  updateFeeInvoiceDetails: (
    invoiceId: string,
    updates: {
      totalAmount?: number;
      paidAmount?: number;
      balance?: number;
      dueDate?: string;
      status?: FeeStatus;
      discount?: number;
      notes?: string;
    }
  ) => void;
  updateFullFeeStatement: (
    invoiceId: string,
    updatedInvoice: Partial<FeeInvoice>
  ) => void;

  // Fee Receipt Customizer & School Preferences
  feeReceiptConfig: FeeReceiptTemplateConfig;
  updateFeeReceiptConfig: (newConfig: Partial<FeeReceiptTemplateConfig>) => void;
  addCustomReceiptField: (field: Omit<CustomReceiptField, 'id'>) => void;
  updateCustomReceiptField: (fieldId: string, updates: Partial<CustomReceiptField>) => void;
  deleteCustomReceiptField: (fieldId: string) => void;
  addStandardFeeItem: (item: Omit<StandardFeeItemConfig, 'id'>) => void;
  updateStandardFeeItem: (itemId: string, updates: Partial<StandardFeeItemConfig>) => void;
  deleteStandardFeeItem: (itemId: string) => void;
  resetReceiptConfigToDefault: (presetKey?: string) => void;

  // CBC Report Card Customizer & Curricular Configuration
  cbcReportCardConfig: CBCReportCardConfig;
  updateCBCReportCardConfig: (newConfig: Partial<CBCReportCardConfig>) => void;
  applyCBCPreset: (presetId: string) => void;
  resetCBCReportCardConfig: () => void;
  addCBCSubject: (subject: Omit<CBCSubjectItemConfig, 'id'>) => void;
  updateCBCSubject: (subjectId: string, updates: Partial<CBCSubjectItemConfig>) => void;
  deleteCBCSubject: (subjectId: string) => void;
  toggleCBCCompetency: (competencyId: string, enabled?: boolean) => void;
  updateCBCCompetency: (competencyId: string, updates: Partial<CBCCompetencyItem>) => void;
  toggleCBCValue: (valueId: string, enabled?: boolean) => void;
  updateCBCValue: (valueId: string, updates: Partial<CBCValueItem>) => void;
  updateCBCPerformanceLevel: (code: 'EE' | 'ME' | 'AE' | 'BE', updates: Partial<CBCPerformanceLevelConfig>) => void;

  // Cloudflare D1 Two-Way Sync
  pullFromCloudflare: () => Promise<{
    success: boolean;
    configured: boolean;
    message: string;
    counts?: {
      students: number;
      attendance: number;
      invoices: number;
      academics: number;
      announcements: number;
    };
    error?: string;
  }>;
}

const SchoolContext = createContext<SchoolContextType | undefined>(undefined);

export const SchoolProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  // Registered Schools list
  const [registeredSchools, setRegisteredSchools] = useState<RegisteredSchool[]>(() =>
    readStoredJson(STORAGE_KEYS.REGISTERED_SCHOOLS, REGISTERED_SCHOOLS, (p) =>
      Array.isArray(p) && p.length > 0 ? (p as RegisteredSchool[]) : null
    )
  );

  const [currentSchool, setCurrentSchoolState] = useState<RegisteredSchool>(() =>
    readStoredJson(STORAGE_KEYS.SCHOOL, DEFAULT_REGISTERED_SCHOOL, (p) =>
      p && typeof p === 'object' && 'id' in p ? (p as RegisteredSchool) : null
    )
  );

  const setCurrentSchool = (school: RegisteredSchool) => {
    const isAdminActive = Boolean(
      adminSession &&
        currentUser?.isAdmin &&
        (adminSession.adminLevel === 'super_admin' ||
          adminSession.adminLevel === 'system_admin' ||
          adminSession.adminLevel === 'department_admin')
    );
    if (!isAdminActive && currentUser) {
      const allowedSchools = currentUser.authorizedSchoolIds?.length
        ? currentUser.authorizedSchoolIds
        : [currentUser.schoolId || currentSchool.id];
      if (!allowedSchools.includes(school.id)) {
        logSecurityEvent({
          eventType: 'AUTH_FAILURE_403',
          severity: 'high',
          actorEmail: currentUser.email,
          ipAddress: 'client-session',
          targetResource: `/schools/${school.id}`,
          details: `Blocked unauthorized cross-school switch attempt to ${school.id} by ${currentUser.email}.`,
          status: 'blocked',
        });
        return;
      }
    }
    setCurrentSchoolState(school);
    localStorage.setItem(STORAGE_KEYS.SCHOOL, JSON.stringify(school));
  };

  const addRegisteredSchool = (school: RegisteredSchool) => {
    if (!adminSession || !currentUser?.isAdmin || adminSession.adminLevel === 'department_admin') {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/schools/${school.id}`,
        details: 'Blocked unauthorized attempt to register a school institution.',
        status: 'blocked',
      });
      return;
    }
    setRegisteredSchools((prev) => {
      const updated = [school, ...prev.filter((s) => s.id !== school.id)];
      localStorage.setItem(STORAGE_KEYS.REGISTERED_SCHOOLS, JSON.stringify(updated));
      return updated;
    });
    logSecurityEvent({
      eventType: 'REGISTRY_MODIFIED',
      severity: 'medium',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'system_admin',
      ipAddress: 'client-session',
      targetResource: `/admin/schools/${school.id}`,
      details: `Added new school institution: ${school.name} (${school.code}) to national registry.`,
      status: 'success',
    });
    syncAdminActionToFirestore(
      'REGISTRY_MODIFIED',
      'medium',
      `/admin/schools/${school.id}`,
      `Added new school institution: ${school.name} (${school.code}) to national registry.`
    );
  };

  // School Subscriptions
  const [subscriptions, setSubscriptions] = useState<SchoolSubscription[]>(() =>
    readStoredJson(STORAGE_KEYS.SUBSCRIPTIONS, INITIAL_SUBSCRIPTIONS, (p) =>
      Array.isArray(p) && p.length > 0 ? (p as SchoolSubscription[]) : null
    )
  );

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.SUBSCRIPTIONS, subscriptions);
  }, [subscriptions]);

  const updateSchoolSubscription = (subscription: SchoolSubscription) => {
    const allowedAdmin =
      adminSession &&
      currentUser?.isAdmin &&
      (adminSession.adminLevel === 'super_admin' ||
        adminSession.adminLevel === 'system_admin' ||
        (adminSession.adminLevel === 'department_admin' &&
          (adminSession.departmentScope === 'finance' || adminSession.departmentScope === 'all')));
    if (!allowedAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/subscriptions/${subscription.id}`,
        details: 'Blocked unauthorized school subscription modification attempt.',
        status: 'blocked',
      });
      return;
    }
    setSubscriptions((prev) => {
      const safePrev = Array.isArray(prev) ? prev : [];
      const exists = safePrev.some((s) => s.id === subscription.id || s.schoolId === subscription.schoolId);
      const updated = exists
        ? safePrev.map((s) => (s.id === subscription.id || s.schoolId === subscription.schoolId ? subscription : s))
        : [subscription, ...safePrev];
      return updated;
    });
    logSecurityEvent({
      eventType: 'SUBSCRIPTION_UPDATE',
      severity: 'medium',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'system_admin',
      ipAddress: 'client-session',
      targetResource: `/admin/subscriptions/${subscription.id}`,
      details: `Updated subscription tier to ${subscription.tier} for school ID: ${subscription.schoolId}`,
      status: 'success',
    });
    syncAdminActionToFirestore(
      'SUBSCRIPTION_UPDATE',
      'medium',
      `/admin/subscriptions/${subscription.id}`,
      `Updated subscription tier to ${subscription.tier} for school ID: ${subscription.schoolId}`
    );
  };

  const renewSubscription = (schoolId: string, monthsToAdd = 4) => {
    const allowedAdmin =
      adminSession &&
      currentUser?.isAdmin &&
      (adminSession.adminLevel === 'super_admin' ||
        adminSession.adminLevel === 'system_admin' ||
        (adminSession.adminLevel === 'department_admin' &&
          (adminSession.departmentScope === 'finance' || adminSession.departmentScope === 'all')));
    if (!allowedAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/subscriptions/${schoolId}/renew`,
        details: 'Blocked unauthorized subscription renewal attempt.',
        status: 'blocked',
      });
      return;
    }
    setSubscriptions((prev) =>
      (Array.isArray(prev) ? prev : []).map((sub) => {
        if (sub.schoolId === schoolId) {
          const currentExpiry = new Date(sub.nextRenewalDate);
          const baseDate = !isNaN(currentExpiry.getTime()) && currentExpiry.getTime() > Date.now() ? currentExpiry : new Date();
          baseDate.setMonth(baseDate.getMonth() + monthsToAdd);
          return {
            ...sub,
            status: 'active',
            nextRenewalDate: baseDate.toISOString().slice(0, 10),
            lastPaymentRef: `RENEW-MPESA-${Date.now().toString().slice(-6)}`,
          };
        }
        return sub;
      })
    );
    logSecurityEvent({
      eventType: 'SUBSCRIPTION_UPDATE',
      severity: 'low',
      actorEmail: adminSession?.adminEmail || 'system_admin',
      ipAddress: 'client-session',
      targetResource: `/admin/subscriptions/${schoolId}/renew`,
      details: `Renewed subscription for school ${schoolId} by +${monthsToAdd} months.`,
      status: 'success',
    });
    syncAdminActionToFirestore(
      'SUBSCRIPTION_UPDATE',
      'low',
      `/admin/subscriptions/${schoolId}/renew`,
      `Renewed subscription for school ${schoolId} by +${monthsToAdd} months.`
    );
  };

  // Parent Student Mappings
  const [parentStudentMappings, setParentStudentMappings] = useState<ParentStudentMapping[]>(() =>
    readStoredJson(STORAGE_KEYS.PARENT_STUDENT_MAPPINGS, INITIAL_PARENT_STUDENT_MAPPINGS, (p) =>
      Array.isArray(p) && p.length > 0 ? (p as ParentStudentMapping[]) : null
    )
  );

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.PARENT_STUDENT_MAPPINGS, parentStudentMappings);
  }, [parentStudentMappings]);

  const canManageParentRoster = (): boolean =>
    Boolean(
      (adminSession && currentUser?.isAdmin) ||
        (currentUser?.role === 'staff' &&
          (currentUser.staffDivision === 'principal' || currentUser.staffDivision === 'finance'))
    );

  const isSchoolAuthorized = (schoolId?: string): boolean => {
    if (adminSession && currentUser?.isAdmin) return true;
    if (!currentUser) return false;
    const target = schoolId || currentSchool.id;
    const allowed = currentUser.authorizedSchoolIds?.length
      ? currentUser.authorizedSchoolIds
      : [currentUser.schoolId || currentSchool.id];
    return allowed.includes(target);
  };

  const addParentStudentMapping = (mapping: ParentStudentMapping) => {
    const targetSchool = mapping.schoolId || currentSchool.id;
    if (!canManageParentRoster() || !isSchoolAuthorized(targetSchool)) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/parent-roster/${mapping.id}`,
        details: `Blocked unauthorized parent-student mapping creation for school ${targetSchool}.`,
        status: 'blocked',
      });
      return;
    }
    const scopedMapping = { ...mapping, schoolId: targetSchool };
    setParentStudentMappings((prev) => [scopedMapping, ...(Array.isArray(prev) ? prev : [])]);
    logSecurityEvent({
      eventType: 'PARENT_PORTAL_CONFIG',
      severity: 'low',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'system_admin',
      ipAddress: 'client-session',
      targetResource: `/admin/parent-roster/${scopedMapping.id}`,
      details: `Linked guardian ${scopedMapping.guardianName} (${scopedMapping.guardianEmail}) to student ${scopedMapping.studentName} (${scopedMapping.admissionNumber}).`,
      status: 'success',
    });
    syncAdminActionToFirestore(
      'PARENT_PORTAL_CONFIG',
      'low',
      `/admin/parent-roster/${scopedMapping.id}`,
      `Linked guardian ${scopedMapping.guardianName} (${scopedMapping.guardianEmail}) to student ${scopedMapping.studentName} (${scopedMapping.admissionNumber}).`
    );
  };

  const deleteParentStudentMapping = (id: string) => {
    const target = parentStudentMappings.find((m) => m.id === id);
    if (!canManageParentRoster() || (target && !isSchoolAuthorized(target.schoolId))) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/parent-roster/${id}`,
        details: `Blocked unauthorized parent-student mapping deletion (${id}).`,
        status: 'blocked',
      });
      return;
    }
    setParentStudentMappings((prev) => (Array.isArray(prev) ? prev : []).filter((m) => m.id !== id));
    logSecurityEvent({
      eventType: 'PARENT_PORTAL_CONFIG',
      severity: 'medium',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'system_admin',
      ipAddress: 'client-session',
      targetResource: `/admin/parent-roster/${id}`,
      details: `Removed parent-student mapping record ID: ${id}`,
      status: 'warning',
    });
    syncAdminActionToFirestore(
      'PARENT_PORTAL_CONFIG',
      'medium',
      `/admin/parent-roster/${id}`,
      `Removed parent-student mapping record ID: ${id}`,
      'warning'
    );
  };

  const bulkImportParentStudentMappings = (mappings: ParentStudentMapping[]): { count: number; added: number; updated: number } => {
    if (!canManageParentRoster()) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: '/admin/parent-roster/bulk-import',
        details: 'Blocked unauthorized parent-student bulk import.',
        status: 'blocked',
      });
      return { count: 0, added: 0, updated: 0 };
    }
    const scopedMappings = mappings
      .filter((m) => isSchoolAuthorized(m.schoolId || currentSchool.id))
      .map((m) => ({ ...m, schoolId: m.schoolId || currentSchool.id }));
    let addedCount = 0;
    let updatedCount = 0;
    setParentStudentMappings((prev) => {
      const safePrev = Array.isArray(prev) ? prev : [];
      const existingMap = new Map(safePrev.map((m) => [m.admissionNumber.toLowerCase(), m]));
      scopedMappings.forEach((m) => {
        const key = m.admissionNumber.toLowerCase();
        if (existingMap.has(key)) {
          existingMap.set(key, { ...existingMap.get(key)!, ...m });
          updatedCount++;
        } else {
          existingMap.set(key, m);
          addedCount++;
        }
      });
      return Array.from(existingMap.values());
    });
    logSecurityEvent({
      eventType: 'PARENT_PORTAL_CONFIG',
      severity: 'medium',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'system_admin',
      ipAddress: 'client-session',
      targetResource: '/admin/parent-roster/bulk-import',
      details: `Bulk imported ${scopedMappings.length} records (${addedCount} added, ${updatedCount} updated).`,
      status: 'success',
    });
    syncAdminActionToFirestore(
      'PARENT_PORTAL_CONFIG',
      'medium',
      '/admin/parent-roster/bulk-import',
      `Bulk imported ${scopedMappings.length} records (${addedCount} added, ${updatedCount} updated).`
    );
    return { count: scopedMappings.length, added: addedCount, updated: updatedCount };
  };

  const toggleParentPortalAccess = (id: string) => {
    const target = parentStudentMappings.find((m) => m.id === id);
    if (!canManageParentRoster() || (target && !isSchoolAuthorized(target.schoolId))) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/parent-roster/${id}/access`,
        details: `Blocked unauthorized parent portal access toggle for ${id}.`,
        status: 'blocked',
      });
      return;
    }
    setParentStudentMappings((prev) =>
      (Array.isArray(prev) ? prev : []).map((m) => {
        if (m.id === id) {
          const nextStatus = m.portalAccessStatus === 'active' ? 'suspended' : 'active';
          return { ...m, portalAccessStatus: nextStatus };
        }
        return m;
      })
    );
    logSecurityEvent({
      eventType: 'PARENT_PORTAL_CONFIG',
      severity: 'medium',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'system_admin',
      ipAddress: 'client-session',
      targetResource: `/admin/parent-roster/${id}/access`,
      details: `Toggled guardian portal access status for mapping ID: ${id}`,
      status: 'warning',
    });
    syncAdminActionToFirestore(
      'PARENT_PORTAL_CONFIG',
      'medium',
      `/admin/parent-roster/${id}/access`,
      `Toggled guardian portal access status for mapping ID: ${id}`,
      'warning'
    );
  };

  const generateParentAccessCode = (id: string): string => {
    const target = parentStudentMappings.find((m) => m.id === id);
    if (!canManageParentRoster() || (target && !isSchoolAuthorized(target.schoolId))) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/parent-roster/${id}/access-code`,
        details: `Blocked unauthorized parent access code regeneration for ${id}.`,
        status: 'blocked',
      });
      return '';
    }
    const newCode = `SHULE-PRNT-${Math.floor(1000 + Math.random() * 9000)}`;
    setParentStudentMappings((prev) =>
      (Array.isArray(prev) ? prev : []).map((m) => (m.id === id ? { ...m, accessCode: newCode } : m))
    );
    logSecurityEvent({
      eventType: 'PARENT_PORTAL_CONFIG',
      severity: 'low',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'system_admin',
      ipAddress: 'client-session',
      targetResource: `/admin/parent-roster/${id}/access-code`,
      details: `Regenerated parent portal access code for mapping ID: ${id}`,
      status: 'success',
    });
    syncAdminActionToFirestore(
      'PARENT_PORTAL_CONFIG',
      'low',
      `/admin/parent-roster/${id}/access-code`,
      `Regenerated parent portal access code for mapping ID: ${id}`
    );
    return newCode;
  };

  // Fee Receipt Template & Customization Preferences
  const [feeReceiptConfig, setFeeReceiptConfig] = useState<FeeReceiptTemplateConfig>(() =>
    readStoredJson(STORAGE_KEYS.RECEIPT_CONFIG, DEFAULT_FEE_RECEIPT_CONFIG, (p) =>
      p && typeof p === 'object' && 'institutionName' in p ? (p as FeeReceiptTemplateConfig) : null
    )
  );

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.RECEIPT_CONFIG, feeReceiptConfig);
  }, [feeReceiptConfig]);

  const canManageFinanceTemplates = (): boolean =>
    Boolean(
      (adminSession && currentUser?.isAdmin) ||
        (currentUser?.role === 'staff' &&
          (currentUser.staffDivision === 'finance' || currentUser.staffDivision === 'principal'))
    );

  const updateFeeReceiptConfig = (newConfig: Partial<FeeReceiptTemplateConfig>) => {
    if (!canManageFinanceTemplates()) return;
    setFeeReceiptConfig((prev) => ({
      ...prev,
      ...newConfig,
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Administrator',
    }));
    syncAdminActionToFirestore(
      'SETTINGS_UPDATE',
      'low',
      '/admin/receipt-customizer',
      'Updated Fee Receipt template configuration.'
    );
  };

  const addCustomReceiptField = (field: Omit<CustomReceiptField, 'id'>) => {
    if (!canManageFinanceTemplates()) return;
    const newField: CustomReceiptField = {
      ...field,
      id: `field-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      isRemovable: true,
    };
    setFeeReceiptConfig((prev) => ({
      ...prev,
      customFields: [...(prev.customFields || []), newField],
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Administrator',
    }));
  };

  const updateCustomReceiptField = (fieldId: string, updates: Partial<CustomReceiptField>) => {
    if (!canManageFinanceTemplates()) return;
    setFeeReceiptConfig((prev) => ({
      ...prev,
      customFields: (prev.customFields || []).map((f) =>
        f.id === fieldId ? { ...f, ...updates } : f
      ),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Administrator',
    }));
  };

  const deleteCustomReceiptField = (fieldId: string) => {
    if (!canManageFinanceTemplates()) return;
    setFeeReceiptConfig((prev) => ({
      ...prev,
      customFields: (prev.customFields || []).filter((f) => f.id !== fieldId),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Administrator',
    }));
  };

  const addStandardFeeItem = (item: Omit<StandardFeeItemConfig, 'id'>) => {
    if (!canManageFinanceTemplates()) return;
    const newItem: StandardFeeItemConfig = {
      ...item,
      id: `fee-item-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    };
    setFeeReceiptConfig((prev) => ({
      ...prev,
      standardFeeItems: [...(prev.standardFeeItems || []), newItem],
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Administrator',
    }));
  };

  const updateStandardFeeItem = (itemId: string, updates: Partial<StandardFeeItemConfig>) => {
    if (!canManageFinanceTemplates()) return;
    setFeeReceiptConfig((prev) => ({
      ...prev,
      standardFeeItems: (prev.standardFeeItems || []).map((item) =>
        item.id === itemId ? { ...item, ...updates } : item
      ),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Administrator',
    }));
  };

  const deleteStandardFeeItem = (itemId: string) => {
    if (!canManageFinanceTemplates()) return;
    setFeeReceiptConfig((prev) => ({
      ...prev,
      standardFeeItems: (prev.standardFeeItems || []).filter((item) => item.id !== itemId),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Administrator',
    }));
  };

  const resetReceiptConfigToDefault = (presetKey?: string) => {
    if (!canManageFinanceTemplates()) return;
    let newConfig = { ...DEFAULT_FEE_RECEIPT_CONFIG };
    if (presetKey && RECEIPT_PRESETS[presetKey]) {
      newConfig = { ...DEFAULT_FEE_RECEIPT_CONFIG, ...RECEIPT_PRESETS[presetKey] };
    }
    setFeeReceiptConfig(newConfig);
  };

  // CBC REPORT CARD TEMPLATE & CURRICULUM CONFIGURATION
  const [cbcReportCardConfig, setCbcReportCardConfig] = useState<CBCReportCardConfig>(() =>
    readStoredJson(STORAGE_KEYS.CBC_REPORT_CARD_CONFIG, DEFAULT_CBC_REPORT_CARD_CONFIG, (p) =>
      p && typeof p === 'object' && 'institutionName' in p && 'schoolLevel' in p
        ? (p as CBCReportCardConfig)
        : null
    )
  );

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.CBC_REPORT_CARD_CONFIG, cbcReportCardConfig);
  }, [cbcReportCardConfig]);

  const canManageAcademicTemplates = (): boolean =>
    Boolean(
      (adminSession && currentUser?.isAdmin) ||
        (currentUser?.role === 'staff' &&
          (currentUser.staffDivision === 'teacher' || currentUser.staffDivision === 'principal'))
    );

  const updateCBCReportCardConfig = (newConfig: Partial<CBCReportCardConfig>) => {
    if (!canManageAcademicTemplates()) return;
    setCbcReportCardConfig((prev) => ({
      ...prev,
      ...newConfig,
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Academic Administrator',
    }));
    syncAdminActionToFirestore(
      'SETTINGS_UPDATE',
      'low',
      '/admin/cbc-customizer',
      'Updated CBC Report Card template configuration.'
    );
  };

  const applyCBCPreset = (presetId: string) => {
    if (!canManageAcademicTemplates()) return;
    const preset = CBC_TEMPLATE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;

    let targetSubjects = cbcReportCardConfig.customSubjects;
    if (preset.level === 'primary') {
      targetSubjects = DEFAULT_PRIMARY_SUBJECTS;
    } else if (preset.level === 'junior_secondary') {
      targetSubjects = DEFAULT_JUNIOR_SUBJECTS;
    } else if (preset.level === 'senior_high' || preset.level === 'hybrid') {
      targetSubjects = DEFAULT_HIGH_SCHOOL_SUBJECTS;
    }

    setCbcReportCardConfig((prev) => ({
      ...prev,
      ...preset.config,
      schoolLevel: preset.level,
      customSubjects: targetSubjects,
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Academic Administrator',
    }));
  };

  const resetCBCReportCardConfig = () => {
    if (!canManageAcademicTemplates()) return;
    setCbcReportCardConfig({ ...DEFAULT_CBC_REPORT_CARD_CONFIG });
  };

  const addCBCSubject = (subject: Omit<CBCSubjectItemConfig, 'id'>) => {
    if (!canManageAcademicTemplates()) return;
    const newSubject: CBCSubjectItemConfig = {
      ...subject,
      id: `subj-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    };
    setCbcReportCardConfig((prev) => ({
      ...prev,
      customSubjects: [...(prev.customSubjects || []), newSubject],
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Academic Administrator',
    }));
  };

  const updateCBCSubject = (subjectId: string, updates: Partial<CBCSubjectItemConfig>) => {
    if (!canManageAcademicTemplates()) return;
    setCbcReportCardConfig((prev) => ({
      ...prev,
      customSubjects: (prev.customSubjects || []).map((sub) =>
        sub.id === subjectId ? { ...sub, ...updates } : sub
      ),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Academic Administrator',
    }));
  };

  const deleteCBCSubject = (subjectId: string) => {
    if (!canManageAcademicTemplates()) return;
    setCbcReportCardConfig((prev) => ({
      ...prev,
      customSubjects: (prev.customSubjects || []).filter((sub) => sub.id !== subjectId),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Academic Administrator',
    }));
  };

  const toggleCBCCompetency = (competencyId: string, enabled?: boolean) => {
    if (!canManageAcademicTemplates()) return;
    setCbcReportCardConfig((prev) => ({
      ...prev,
      competencies: (prev.competencies || []).map((comp) =>
        comp.id === competencyId
          ? { ...comp, enabled: enabled !== undefined ? enabled : !comp.enabled }
          : comp
      ),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Academic Administrator',
    }));
  };

  const updateCBCCompetency = (competencyId: string, updates: Partial<CBCCompetencyItem>) => {
    if (!canManageAcademicTemplates()) return;
    setCbcReportCardConfig((prev) => ({
      ...prev,
      competencies: (prev.competencies || []).map((comp) =>
        comp.id === competencyId ? { ...comp, ...updates } : comp
      ),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Academic Administrator',
    }));
  };

  const toggleCBCValue = (valueId: string, enabled?: boolean) => {
    if (!canManageAcademicTemplates()) return;
    setCbcReportCardConfig((prev) => ({
      ...prev,
      values: (prev.values || []).map((val) =>
        val.id === valueId
          ? { ...val, enabled: enabled !== undefined ? enabled : !val.enabled }
          : val
      ),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Academic Administrator',
    }));
  };

  const updateCBCValue = (valueId: string, updates: Partial<CBCValueItem>) => {
    if (!canManageAcademicTemplates()) return;
    setCbcReportCardConfig((prev) => ({
      ...prev,
      values: (prev.values || []).map((val) =>
        val.id === valueId ? { ...val, ...updates } : val
      ),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Academic Administrator',
    }));
  };

  const updateCBCPerformanceLevel = (code: 'EE' | 'ME' | 'AE' | 'BE', updates: Partial<CBCPerformanceLevelConfig>) => {
    if (!canManageAcademicTemplates()) return;
    setCbcReportCardConfig((prev) => ({
      ...prev,
      performanceLevels: (prev.performanceLevels || []).map((pl) =>
        pl.code === code ? { ...pl, ...updates } : pl
      ),
      updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
      updatedBy: adminSession?.adminName || currentUser?.name || 'Academic Administrator',
    }));
  };


  // System Users (IAM Directory) - merge new built-in demo accounts safely without losing custom entries
  const [systemUsers, setSystemUsers] = useState<UserAccount[]>(() =>
    readStoredJson(STORAGE_KEYS.SYSTEM_USERS, DEMO_ACCOUNTS, (p) => {
      if (!Array.isArray(p) || p.length === 0) return null;
      const parsed = p as UserAccount[];
      const existingIds = new Set(parsed.map((u) => u.id));
      const missingBuiltins = DEMO_ACCOUNTS.filter((d) => !existingIds.has(d.id));
      return [...parsed, ...missingBuiltins];
    })
  );

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.SYSTEM_USERS, systemUsers);
  }, [systemUsers]);

  // Security Audit Logs
  const [auditLogs, setAuditLogs] = useState<SecurityAuditLog[]>(() =>
    readStoredJson(STORAGE_KEYS.AUDIT_LOGS, INITIAL_AUDIT_LOGS, (p) =>
      Array.isArray(p) ? (p as SecurityAuditLog[]) : null
    )
  );

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.AUDIT_LOGS, auditLogs);
  }, [auditLogs]);

  const logSecurityEvent = useCallback((event: Omit<SecurityAuditLog, 'id' | 'timestamp'>) => {
    const newLog: SecurityAuditLog = {
      ...event,
      id: `log-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
      timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
    };
    setAuditLogs((prev) => [newLog, ...prev.slice(0, 99)]); // Keep last 100 entries
  }, []);

  const [currentUser, setCurrentUser] = useState<UserAccount | null>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.AUTH_USER);
    if (saved) {
      try {
        const parsed = JSON.parse(saved) as UserAccount;
        if (!parsed || typeof parsed !== 'object') return null;
        if (!parsed.authProvider || parsed.authProvider === 'demo') {
          return {
            ...parsed,
            isAdmin: false,
            role: parsed.role === 'parent' ? 'parent' : 'staff',
            staffDivision: parsed.staffDivision === 'admin' ? 'teacher' : parsed.staffDivision,
          };
        }
        return parsed;
      } catch {
        return null;
      }
    }
    return null;
  });

  // Admin 2FA Session state
  const [adminSession, setAdminSession] = useState<AdminSession | null>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.ADMIN_SESSION);
    if (saved) {
      try {
        const parsed = JSON.parse(saved) as AdminSession;
        if (parsed && parsed.adminUid && new Date(parsed.expiresAt).getTime() > Date.now()) {
          return {
            ...parsed,
            adminLevel: parsed.adminLevel || 'department_admin',
            departmentScope: parsed.departmentScope || 'operations',
          };
        } else {
          localStorage.removeItem(STORAGE_KEYS.ADMIN_SESSION);
          return null;
        }
      } catch {
        return null;
      }
    }
    return null;
  });

  const adminSessionRef = useRef<AdminSession | null>(adminSession);
  useEffect(() => {
    adminSessionRef.current = adminSession;
  }, [adminSession]);

  const syncAdminActionToFirestore = useCallback(
    (
      eventType: string,
      severity: 'low' | 'medium' | 'high' | 'critical',
      targetResource: string,
      details: string,
      status: 'success' | 'blocked' | 'warning' = 'success'
    ) => {
      const currentAdminSess = adminSessionRef.current;
      if (auth.currentUser?.emailVerified && currentAdminSess) {
        void appendFirebaseAdminAuditLog({
          eventType,
          severity,
          actorAdminLevel: currentAdminSess.adminLevel,
          targetResource,
          details,
          status,
        }).catch(() => {});
      }
    },
    []
  );

  // Emergency Broadcast State
  const [emergencyBroadcast, setEmergencyBroadcastState] = useState<EmergencyBroadcast>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.EMERGENCY);
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (e) {
        // default
      }
    }
    return {
      enabled: false,
      title: 'Administrative System Notice',
      message: 'System is running normally under active security telemetry and 2-step verification protocol.',
      severity: 'info',
      updatedAt: '2026-09-13 08:00:00',
      updatedBy: 'Super Administrator',
    };
  });

  const setEmergencyBroadcast = (broadcast: EmergencyBroadcast) => {
    if (!adminSession || !currentUser?.isAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: '/admin/broadcast',
        details: 'Blocked unauthorized emergency broadcast modification attempt.',
        status: 'blocked',
      });
      return;
    }
    setEmergencyBroadcastState(broadcast);
    writeStoredJson(STORAGE_KEYS.EMERGENCY, broadcast);
    const msg = broadcast.enabled
      ? `Emergency Broadcast activated: "${broadcast.title}" (${broadcast.severity})`
      : 'Emergency Broadcast deactivated.';
    logSecurityEvent({
      eventType: 'EMERGENCY_LOCKDOWN',
      severity: broadcast.enabled ? 'high' : 'low',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'directorate@shule101.edu',
      ipAddress: 'client-session',
      targetResource: '/admin/broadcast',
      details: msg,
      status: 'warning',
    });
    syncAdminActionToFirestore('EMERGENCY_LOCKDOWN', broadcast.enabled ? 'high' : 'low', '/admin/broadcast', msg, 'warning');
  };

  // Real Firebase Admin & Second-Factor Verification Handler
  const verifyAdmin2FA = useCallback(async (
    email: string,
    secret: string,
    method: 'totp' | 'firebase_password' | 'firebase_google' | 'recovery_key',
    actorName?: string
  ): Promise<{ success: boolean; error?: string }> => {
    const fbUser = auth.currentUser;
    const cleanEmail = (fbUser?.email || email || '').trim().toLowerCase();

    if (!fbUser) {
      return {
        success: false,
        error: '403 Forbidden: Sign in with your verified Firebase Administrator account first.',
      };
    }

    if (!fbUser.emailVerified) {
      return {
        success: false,
        error: '403 Forbidden: Your Firebase email address must be verified before accessing Directorate Admin.',
      };
    }

    const adminCheck = await checkIsFirebaseAdmin(fbUser);
    if (!adminCheck.isAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: cleanEmail || fbUser.uid,
        ipAddress: 'client-session',
        targetResource: '/admin',
        details: `Access Denied (403): Firebase UID ${fbUser.uid} (${cleanEmail}) is not registered in /admins.`,
        status: 'blocked',
      });
      return {
        success: false,
        error: '403 Forbidden: Only administrators explicitly added and approved by the Super Administrator can access the Admin Portal.',
      };
    }

    const account = systemUsers.find((u) => u.email.toLowerCase() === cleanEmail);
    if (account?.isLocked) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'critical',
        actorEmail: cleanEmail,
        ipAddress: 'client-session',
        targetResource: '/admin',
        details: `Access Denied (403): Account ${cleanEmail} is currently locked by security governance.`,
        status: 'blocked',
      });
      return {
        success: false,
        error: '403 Forbidden: This administrator account has been locked.',
      };
    }

    try {
      if (method === 'totp') {
        const totpResult = await verifyAdminTotpChallenge(secret);
        if (!totpResult.valid) {
          logSecurityEvent({
            eventType: 'AUTH_FAILURE_403',
            severity: 'high',
            actorEmail: cleanEmail,
            ipAddress: 'client-session',
            targetResource: '/admin/2fa',
            details: totpResult.reason || `Failed Google Authenticator TOTP verification for ${cleanEmail}.`,
            status: 'blocked',
          });
          void appendFirebaseAdminAuditLog({
            eventType: 'AUTH_FAILURE_403',
            severity: 'high',
            actorAdminLevel: adminCheck.adminLevel || undefined,
            targetResource: '/admin/2fa',
            details: totpResult.reason || `Rejected Google Authenticator TOTP attempt by ${cleanEmail}.`,
            status: 'blocked',
          }).catch(() => {});
          return {
            success: false,
            error: totpResult.reason || 'Invalid 6-digit Google Authenticator code.',
          };
        }
      } else if (method === 'recovery_key') {
        const recResult = await verifyAdminRecoveryKey(secret);
        if (!recResult.valid) {
          logSecurityEvent({
            eventType: 'AUTH_FAILURE_403',
            severity: 'medium',
            actorEmail: cleanEmail,
            ipAddress: 'client-session',
            targetResource: '/admin/2fa',
            details: recResult.reason || `Failed Institutional Recovery Key verification for ${cleanEmail}.`,
            status: 'blocked',
          });
          void appendFirebaseAdminAuditLog({
            eventType: 'AUTH_FAILURE_403',
            severity: 'high',
            actorAdminLevel: adminCheck.adminLevel || undefined,
            targetResource: '/admin/2fa',
            details: recResult.reason || `Rejected Institutional Recovery Key attempt by ${cleanEmail}.`,
            status: 'blocked',
          }).catch(() => {});
          return {
            success: false,
            error: recResult.reason || 'Invalid Institutional Recovery Key.',
          };
        }
      } else if (method === 'firebase_google') {
        const reauthedUser = await reauthenticateFirebaseAdminWithGoogle();
        const recheck = await checkIsFirebaseAdmin(reauthedUser);
        if (!recheck.isAdmin) {
          return {
            success: false,
            error: '403 Forbidden: Re-authenticated Google account does not hold active admin clearance.',
          };
        }
      } else {
        if (!secret) {
          return {
            success: false,
            error: 'Please enter your Firebase account password to confirm your admin session.',
          };
        }
        await reauthenticateFirebaseAdminWithPassword(secret);
      }
    } catch (err) {
      const msg = mapFirebaseAuthError(err);
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'medium',
        actorEmail: cleanEmail,
        ipAddress: 'client-session',
        targetResource: '/admin/2fa',
        details: `Admin re-authentication failed (${method}) for ${cleanEmail}: ${msg}`,
        status: 'blocked',
      });
      return {
        success: false,
        error: msg,
      };
    }

    const now = new Date();
    const expires = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    const token = `adm_session_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
    const resolvedLevel = adminCheck.adminLevel || 'department_admin';
    const resolvedScope =
      adminCheck.departmentScope || (resolvedLevel === 'department_admin' ? 'operations' : 'all');
    const clearanceLevel: AdminSession['clearanceLevel'] =
      resolvedLevel === 'super_admin'
        ? 'Super Administrator'
        : resolvedLevel === 'system_admin'
        ? 'System Administrator'
        : 'Department Administrator';
    const adminName =
      actorName ||
      adminCheck.adminRecord?.displayName ||
      fbUser.displayName ||
      account?.name ||
      'Directorate Administrator';

    const sessionObj: AdminSession = {
      token,
      adminUid: fbUser.uid,
      adminEmail: cleanEmail,
      adminName,
      verifiedAt: now.toISOString().replace('T', ' ').substring(0, 19),
      expiresAt: expires.toISOString(),
      twoFactorMethod: method,
      adminLevel: resolvedLevel,
      departmentScope: resolvedScope,
      clearanceLevel,
    };

    setAdminSession(sessionObj);
    writeStoredJson(STORAGE_KEYS.ADMIN_SESSION, sessionObj);

    const hydratedAdminUser: UserAccount = {
      id: fbUser.uid,
      name: adminName,
      email: cleanEmail,
      role: 'admin',
      staffDivision: 'admin',
      isAdmin: true,
      twoFactorEnabled: true,
      title: adminCheck.adminRecord?.title || clearanceLevel,
      schoolId: currentUser?.schoolId || currentSchool.id,
      schoolName: currentUser?.schoolName || currentSchool.name,
      emailVerified: fbUser.emailVerified,
      authProvider: fbUser.providerData?.some((p) => p.providerId === 'google.com')
        ? 'firebase_google'
        : 'firebase_email',
    };
    setCurrentUser(hydratedAdminUser);
    writeStoredJson(STORAGE_KEYS.AUTH_USER, hydratedAdminUser);
    setActiveRoleState('staff');

    logSecurityEvent({
      eventType: 'AUTH_SUCCESS_2FA',
      severity: 'low',
      actorEmail: cleanEmail,
      ipAddress: 'client-session',
      targetResource: '/admin',
      details: `Verified ${clearanceLevel} (${resolvedScope}) Firebase Admin session established via ${method}.`,
      status: 'success',
    });

    void appendFirebaseAdminAuditLog({
      eventType: 'AUTH_SUCCESS_2FA',
      severity: 'low',
      actorAdminLevel: resolvedLevel,
      targetResource: '/admin',
      details: `${clearanceLevel} ${adminName} (${cleanEmail}) entered Directorate Console via ${method}.`,
      status: 'success',
    }).catch(() => {});

    return { success: true };
  }, [systemUsers, currentUser, currentSchool, logSecurityEvent]);

  const logoutAdminSession = useCallback(() => {
    if (adminSession) {
      logSecurityEvent({
        eventType: 'AUTH_SUCCESS_2FA',
        severity: 'low',
        actorEmail: adminSession.adminEmail,
        ipAddress: 'client-session',
        targetResource: '/admin/logout',
        details: 'Master Administrator ended session and revoked 2FA token.',
        status: 'success',
      });
    }
    setAdminSession(null);
    removeStoredKey(STORAGE_KEYS.ADMIN_SESSION);
  }, [adminSession, logSecurityEvent]);

  // IAM User Management Handlers (Directorate Admin Only)
  const addSystemUser = (user: UserAccount) => {
    if (!adminSession || !currentUser?.isAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/users/${user.id}`,
        details: 'Blocked unauthorized IAM directory user creation attempt.',
        status: 'blocked',
      });
      return;
    }
    const safeRole: 'staff' | 'parent' = user.role === 'parent' ? 'parent' : 'staff';
    const sanitizedUser: UserAccount = {
      ...user,
      role: safeRole,
      staffDivision:
        safeRole === 'parent'
          ? undefined
          : user.staffDivision === 'principal' || user.staffDivision === 'finance'
          ? user.staffDivision
          : 'teacher',
      authorizedSchoolIds: user.authorizedSchoolIds?.length
        ? user.authorizedSchoolIds
        : [user.schoolId || currentSchool.id],
      accountStatus: user.accountStatus || 'active',
      isAdmin: false,
    };
    setSystemUsers((prev) => [sanitizedUser, ...prev.filter((u) => u.id !== sanitizedUser.id)]);
    const details = `Created user directory entry: ${sanitizedUser.name} (${sanitizedUser.email}, Role: ${sanitizedUser.role}/${sanitizedUser.staffDivision || 'N/A'}).`;
    logSecurityEvent({
      eventType: 'USER_PERMISSION_CHANGED',
      severity: 'medium',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'directorate@shule101.edu',
      ipAddress: 'client-session',
      targetResource: `/admin/users/${sanitizedUser.id}`,
      details,
      status: 'success',
    });
    syncAdminActionToFirestore('USER_PERMISSION_CHANGED', 'medium', `/admin/users/${sanitizedUser.id}`, details);
  };

  const updateSystemUser = (updatedUser: UserAccount) => {
    if (!adminSession || !currentUser?.isAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/users/${updatedUser.id}`,
        details: 'Blocked unauthorized IAM user modification attempt.',
        status: 'blocked',
      });
      return;
    }
    const existing = systemUsers.find((u) => u.id === updatedUser.id);
    if (!existing) return;
    if ((existing.role === 'admin' || existing.isAdmin) && adminSession?.adminLevel !== 'super_admin') {
      return;
    }

    const safeRole: 'staff' | 'parent' = updatedUser.role === 'parent' ? 'parent' : 'staff';
    const safeDivision =
      safeRole === 'parent'
        ? undefined
        : updatedUser.staffDivision === 'principal' || updatedUser.staffDivision === 'finance'
        ? updatedUser.staffDivision
        : 'teacher';

    const sanitized: UserAccount = {
      ...existing,
      ...updatedUser,
      id: existing.id,
      role: existing.role === 'admin' ? existing.role : safeRole,
      staffDivision: existing.role === 'admin' ? existing.staffDivision : safeDivision,
      assignedClass: safeDivision === 'teacher' ? updatedUser.assignedClass : undefined,
      isAdmin: existing.role === 'admin' ? Boolean(existing.isAdmin) : false,
    };

    setSystemUsers((prev) => prev.map((u) => (u.id === existing.id ? sanitized : u)));
    const details = `Updated staff profile for ${sanitized.name} (${sanitized.email}): Role ${sanitized.role}/${sanitized.staffDivision || 'N/A'}, School ${sanitized.schoolName || sanitized.schoolId}.`;
    logSecurityEvent({
      eventType: 'USER_PERMISSION_CHANGED',
      severity: 'medium',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'directorate@shule101.edu',
      ipAddress: 'client-session',
      targetResource: `/admin/users/${sanitized.id}`,
      details,
      status: 'success',
    });
    syncAdminActionToFirestore('USER_PERMISSION_CHANGED', 'medium', `/admin/users/${sanitized.id}`, details);
  };

  const deleteSystemUser = (userId: string) => {
    if (!adminSession || !currentUser?.isAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/users/${userId}`,
        details: 'Blocked unauthorized IAM user deletion attempt.',
        status: 'blocked',
      });
      return;
    }
    const target = systemUsers.find((u) => u.id === userId);
    if (target && (target.role === 'admin' || target.isAdmin) && adminSession?.adminLevel !== 'super_admin') {
      return;
    }
    setSystemUsers((prev) => prev.filter((u) => u.id !== userId));
    const details = `Removed local IAM user profile: ${target?.name || userId} (${target?.email || 'N/A'}).`;
    logSecurityEvent({
      eventType: 'USER_PERMISSION_CHANGED',
      severity: 'high',
      actorEmail: adminSession?.adminEmail || currentUser?.email || 'directorate@shule101.edu',
      ipAddress: 'client-session',
      targetResource: `/admin/users/${userId}`,
      details,
      status: 'warning',
    });
    syncAdminActionToFirestore('USER_PERMISSION_CHANGED', 'high', `/admin/users/${userId}`, details, 'warning');
  };

  const toggleUserLock = (userId: string) => {
    if (!adminSession || !currentUser?.isAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/admin/users/${userId}`,
        details: 'Blocked unauthorized account lock/unlock attempt.',
        status: 'blocked',
      });
      return;
    }
    const target = systemUsers.find((u) => u.id === userId);
    if (target && (target.role === 'admin' || target.isAdmin) && adminSession?.adminLevel !== 'super_admin') {
      return;
    }
    setSystemUsers((prev) =>
      prev.map((u) => {
        if (u.id === userId) {
          const nextLocked = !u.isLocked;
          const details = `${nextLocked ? 'Locked' : 'Unlocked'} account access for ${u.name} (${u.email}).`;
          logSecurityEvent({
            eventType: nextLocked ? 'ACCOUNT_LOCKED' : 'ACCOUNT_UNLOCKED',
            severity: nextLocked ? 'high' : 'low',
            actorEmail: adminSession?.adminEmail || currentUser?.email || 'directorate@shule101.edu',
            ipAddress: 'client-session',
            targetResource: `/admin/users/${userId}`,
            details,
            status: nextLocked ? 'warning' : 'success',
          });
          syncAdminActionToFirestore(
            nextLocked ? 'ACCOUNT_LOCKED' : 'ACCOUNT_UNLOCKED',
            nextLocked ? 'high' : 'low',
            `/admin/users/${userId}`,
            details,
            nextLocked ? 'warning' : 'success'
          );
          return { ...u, isLocked: nextLocked };
        }
        return u;
      })
    );
  };

  const [activeRole, setActiveRoleState] = useState<'staff' | 'parent'>(() => {
    const savedUser = localStorage.getItem(STORAGE_KEYS.AUTH_USER);
    if (savedUser) {
      try {
        const parsed = JSON.parse(savedUser);
        if (parsed?.role) return parsed.role === 'parent' ? 'parent' : 'staff';
      } catch (e) {
        // ignore
      }
    }
    const saved = localStorage.getItem(STORAGE_KEYS.ROLE);
    return saved === 'parent' ? 'parent' : 'staff';
  });

  const [selectedParentStudentId, setSelectedParentStudentIdState] = useState<string>(() => {
    const savedUser = localStorage.getItem(STORAGE_KEYS.AUTH_USER);
    if (savedUser) {
      try {
        const parsed = JSON.parse(savedUser);
        if (parsed?.studentId) return parsed.studentId;
        if (Array.isArray(parsed?.linkedStudentIds) && parsed.linkedStudentIds[0]) {
          return parsed.linkedStudentIds[0];
        }
      } catch (e) {
        // ignore
      }
    }
    return '';
  });

  const [assignedClass, setAssignedClassState] = useState<string>(() => {
    const savedUser = localStorage.getItem(STORAGE_KEYS.AUTH_USER);
    if (savedUser) {
      try {
        const parsed = JSON.parse(savedUser);
        if (parsed?.assignedClass) return parsed.assignedClass;
      } catch (e) {
        // ignore
      }
    }
    return (
      localStorage.getItem('shule_101_assigned_class_v1') ||
      localStorage.getItem('shule_central_assigned_class_v1') ||
      'Grade 10-A'
    );
  });

  const setAssignedClass = (className: string) => {
    const isAdminActive = Boolean(adminSession && currentUser?.isAdmin);
    const isPrincipalUser = currentUser?.role === 'staff' && currentUser?.staffDivision === 'principal';
    if (!isAdminActive && !isPrincipalUser) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/staff/assigned-class/${className}`,
        details: `Blocked unauthorized attempt by ${currentUser?.email || 'unknown'} to reassign class scope to ${className}.`,
        status: 'blocked',
      });
      return;
    }
    setAssignedClassState(className);
    localStorage.setItem('shule_101_assigned_class_v1', className);
  };

  const [selectedDate, setSelectedDate] = useState<string>('2026-09-10');
  const [selectedGrade, setSelectedGrade] = useState<string>('All');

  // Core Data with non-destructive schoolId migration for legacy cached entries
  const [students, setStudents] = useState<Student[]>(() =>
    readStoredJson(STORAGE_KEYS.STUDENTS, INITIAL_STUDENTS, (p) => normalizeArrayWithSchoolId<Student>(p))
  );

  const [academicRecords, setAcademicRecords] = useState<StudentAcademicRecord[]>(() =>
    readStoredJson(STORAGE_KEYS.ACADEMICS, INITIAL_ACADEMIC_RECORDS, (p) => {
      const normalized = normalizeArrayWithSchoolId<StudentAcademicRecord>(p);
      if (!normalized) return null;
      const existingStudentIds = new Set(normalized.map((r) => r.studentId));
      const missingInitial = INITIAL_ACADEMIC_RECORDS.filter(
        (rec) => !existingStudentIds.has(rec.studentId)
      );
      return [...normalized, ...missingInitial];
    })
  );

  const [attendance, setAttendance] = useState<DailyAttendanceEntry[]>(() =>
    readStoredJson(STORAGE_KEYS.ATTENDANCE, generateInitialAttendance(), (p) =>
      normalizeArrayWithSchoolId<DailyAttendanceEntry>(p)
    )
  );

  const [invoices, setInvoices] = useState<FeeInvoice[]>(() =>
    readStoredJson(STORAGE_KEYS.INVOICES, INITIAL_FEE_INVOICES, (p) =>
      normalizeArrayWithSchoolId<FeeInvoice>(p)
    )
  );

  const [threads, setThreads] = useState<MessageThread[]>(() =>
    readStoredJson(STORAGE_KEYS.THREADS, INITIAL_MESSAGE_THREADS, (p) =>
      normalizeArrayWithSchoolId<MessageThread>(p)
    )
  );

  const [messages, setMessages] = useState<DirectMessage[]>(() =>
    readStoredJson(STORAGE_KEYS.MESSAGES, INITIAL_DIRECT_MESSAGES, (p) =>
      normalizeArrayWithSchoolId<DirectMessage>(p)
    )
  );

  const [announcements, setAnnouncements] = useState<SchoolAnnouncement[]>(() =>
    readStoredJson(STORAGE_KEYS.ANNOUNCEMENTS, INITIAL_ANNOUNCEMENTS, (p) =>
      normalizeArrayWithSchoolId<SchoolAnnouncement>(p)
    )
  );

  // Sync with LocalStorage safely (no throw on quota exceeded)
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.ROLE, activeRole);
    } catch {}
  }, [activeRole]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.PARENT_STUDENT, selectedParentStudentId);
    } catch {}
  }, [selectedParentStudentId]);

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.STUDENTS, students);
  }, [students]);

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.ACADEMICS, academicRecords);
  }, [academicRecords]);

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.ATTENDANCE, attendance);
  }, [attendance]);

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.INVOICES, invoices);
  }, [invoices]);

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.THREADS, threads);
  }, [threads]);

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.MESSAGES, messages);
  }, [messages]);

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.ANNOUNCEMENTS, announcements);
  }, [announcements]);

  const hasCompletedInitialPullRef = useRef(false);
  const skipNextAutoPushRef = useRef(false);
  const [cloudflareLiveConnected, setCloudflareLiveConnected] = useState(false);
  const [cloudflareAutoSyncEnabled, setCloudflareAutoSyncEnabled] = useState(false);

  // Verified Directorate Admin privilege check (requires active 2FA adminSession AND Firestore verified admin)
  const isDirectorateAdmin = useMemo(() => {
    return Boolean(
      adminSession &&
        currentUser?.isAdmin &&
        new Date(adminSession.expiresAt).getTime() > Date.now() &&
        (adminSession.adminLevel === 'super_admin' ||
          adminSession.adminLevel === 'system_admin' ||
          adminSession.adminLevel === 'department_admin')
    );
  }, [adminSession, currentUser]);

  const pullFromCloudflare = useCallback(async () => {
    if (!isDirectorateAdmin) {
      return {
        success: false,
        configured: false,
        message: '403 Forbidden: Directorate Administrator clearance required to pull Cloudflare D1 records.',
        error: '403 Forbidden',
      };
    }
    try {
      const [cfg, pullRes] = await Promise.all([
        getCloudflareConfig(),
        pullDatabaseFromCloudflare(),
      ]);

      setCloudflareLiveConnected(Boolean(cfg.configured));
      setCloudflareAutoSyncEnabled(Boolean(cfg.autoSync));

      if (!pullRes.configured) {
        return {
          success: true,
          configured: false,
          message: 'Cloudflare D1 is not configured yet; using local browser state.',
        };
      }

      if (!pullRes.success || !pullRes.data) {
        return {
          success: false,
          configured: true,
          message: pullRes.error || 'Failed to pull data from Cloudflare D1',
          error: pullRes.error || 'Failed to pull data from Cloudflare D1',
        };
      }

      const d = pullRes.data;
      let hydratedAny = false;

      if (Array.isArray(d.schools) && d.schools.length > 0) {
        setRegisteredSchools(d.schools);
        localStorage.setItem(STORAGE_KEYS.REGISTERED_SCHOOLS, JSON.stringify(d.schools));
        hydratedAny = true;
      }
      if (d.school) {
        setCurrentSchoolState(d.school);
        writeStoredJson(STORAGE_KEYS.SCHOOL, d.school);
        hydratedAny = true;
      }
      if (Array.isArray(d.students) && d.students.length > 0) {
        setStudents(d.students);
        hydratedAny = true;
      }
      if (Array.isArray(d.attendance) && d.attendance.length > 0) {
        setAttendance(d.attendance);
        hydratedAny = true;
      }
      if (Array.isArray(d.invoices) && d.invoices.length > 0) {
        setInvoices(d.invoices);
        hydratedAny = true;
      }
      if (Array.isArray(d.academics) && d.academics.length > 0) {
        setAcademicRecords(d.academics);
        hydratedAny = true;
      }
      if (Array.isArray(d.announcements) && d.announcements.length > 0) {
        setAnnouncements(d.announcements);
        hydratedAny = true;
      }

      if (hydratedAny) {
        skipNextAutoPushRef.current = true;
      }

      const counts = {
        students: d.students?.length || 0,
        attendance: d.attendance?.length || 0,
        invoices: d.invoices?.length || 0,
        academics: d.academics?.length || 0,
        announcements: d.announcements?.length || 0,
      };

      return {
        success: true,
        configured: true,
        counts,
        message: hydratedAny
          ? `Hydrated ${counts.students} pupils, ${counts.attendance} attendance logs, ${counts.invoices} invoices, ${counts.academics} academic records, and ${counts.announcements} announcements from Cloudflare D1.`
          : 'Connected to Cloudflare D1 (tables are currently empty — click Push to D1 to upload initial records).',
      };
    } catch (err: any) {
      return {
        success: false,
        configured: false,
        message: err.message || 'Cloudflare D1 pull failed',
        error: err.message,
      };
    }
  }, [isDirectorateAdmin]);

  // Hydrate state from Cloudflare D1 when an active Directorate Admin mounts/authenticates
  useEffect(() => {
    if (!isDirectorateAdmin) return;
    let active = true;
    pullFromCloudflare().finally(() => {
      if (active) {
        hasCompletedInitialPullRef.current = true;
      }
    });
    return () => {
      active = false;
    };
  }, [pullFromCloudflare, isDirectorateAdmin]);

  // Debounced auto-sync to Cloudflare D1 edge database ONLY for active Directorate Admins
  useEffect(() => {
    if (!isDirectorateAdmin) return;
    if (!hasCompletedInitialPullRef.current) return;
    if (skipNextAutoPushRef.current) {
      skipNextAutoPushRef.current = false;
      return;
    }
    if (!cloudflareLiveConnected || !cloudflareAutoSyncEnabled) return;

    const timer = setTimeout(() => {
      syncDatabaseToCloudflare({
        students,
        attendance,
        invoices,
        academics: academicRecords,
        announcements,
        school: currentSchool,
      }).catch((err) => {
        console.warn('Background Cloudflare D1 auto-sync failed:', err);
      });
    }, 3000);
    return () => clearTimeout(timer);
  }, [
    isDirectorateAdmin,
    students,
    attendance,
    invoices,
    academicRecords,
    announcements,
    currentSchool,
    cloudflareLiveConnected,
    cloudflareAutoSyncEnabled,
  ]);

  // Synchronize invoices and ledger data across browser tabs/windows in real time
  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === STORAGE_KEYS.INVOICES && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (Array.isArray(parsed)) setInvoices(parsed);
        } catch (err) {
          console.error('Failed to sync invoices from storage:', err);
        }
      }
    };
    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  // Authorized School IDs for current user (Directorate clearance evaluated above)

  // Authorized School IDs for current user
  const authorizedSchoolIds = useMemo<string[]>(() => {
    if (!currentUser) return [];
    if (isDirectorateAdmin) {
      const allIds = new Set<string>(
        (registeredSchools.length > 0 ? registeredSchools : REGISTERED_SCHOOLS).map((s) => s.id)
      );
      if (currentSchool?.id) allIds.add(currentSchool.id);
      return Array.from(allIds);
    }
    const baseIds = new Set<string>();
    if (Array.isArray(currentUser.authorizedSchoolIds)) {
      currentUser.authorizedSchoolIds.forEach((id) => {
        if (id) baseIds.add(id);
      });
    }
    if (currentUser.schoolId) {
      baseIds.add(currentUser.schoolId);
    }
    if (baseIds.size === 0 && currentSchool?.id) {
      baseIds.add(currentSchool.id);
    }
    return Array.from(baseIds);
  }, [currentUser, isDirectorateAdmin, registeredSchools, currentSchool]);

  const authorizedSchoolSet = useMemo(
    () => new Set<string>(authorizedSchoolIds),
    [authorizedSchoolIds]
  );

  // Active Staff Division (Teacher is least-privilege default for staff; Admin preview allowed only for Directorate Admin)
  const activeDivision: StaffDivision | null = useMemo(() => {
    if (!currentUser || activeRole !== 'staff') return null;
    if (isDirectorateAdmin) {
      return currentUser.staffDivision || 'admin';
    }
    if (currentUser.staffDivision === 'principal' || currentUser.staffDivision === 'finance') {
      return currentUser.staffDivision;
    }
    return 'teacher';
  }, [activeRole, currentUser, isDirectorateAdmin]);

  // Pre-index parent-student mappings by studentId so parent scoping runs in O(S + M) instead of O(S * M)
  const parentMappingsByStudentId = useMemo(() => {
    const map = new Map<string, ParentStudentMapping[]>();
    for (const m of parentStudentMappings) {
      const list = map.get(m.studentId);
      if (list) list.push(m);
      else map.set(m.studentId, [m]);
    }
    return map;
  }, [parentStudentMappings]);

  // Accessible students strictly scoped by role, division, school affiliation, class assignment & parent links
  const accessibleStudents = useMemo<Student[]>(() => {
    if (!currentUser) return [];
    if (currentUser.accountStatus === 'revoked' || currentUser.isLocked) return [];

    if (isDirectorateAdmin) {
      if (activeRole === 'parent') {
        const sid = selectedParentStudentId;
        return sid ? students.filter((s) => s.id === sid) : [];
      }
      if (activeDivision === 'teacher') {
        const targetClass = assignedClass || currentUser.assignedClass || 'Grade 10-A';
        return students.filter(
          (s) =>
            (s.schoolId || 'sch-01') === currentSchool.id &&
            `${s.grade}-${s.section}` === targetClass
        );
      }
      return students.filter((s) => (s.schoolId || 'sch-01') === currentSchool.id);
    }

    if (activeRole === 'parent' || currentUser.role === 'parent') {
      const cleanEmail = (currentUser.email || '').trim().toLowerCase();
      const linkedSet = new Set<string>();
      if (Array.isArray(currentUser.linkedStudentIds)) {
        currentUser.linkedStudentIds.forEach((id) => id && linkedSet.add(id));
      }
      if (currentUser.studentId) {
        linkedSet.add(currentUser.studentId);
      }

      return students.filter((s) => {
        const sSchool = s.schoolId || 'sch-01';
        if (!authorizedSchoolSet.has(sSchool)) return false;

        const studentMappings = parentMappingsByStudentId.get(s.id) || [];
        let hasActiveMapping = false;
        for (const m of studentMappings) {
          if (
            m.guardianEmail.toLowerCase() === cleanEmail &&
            (m.schoolId || 'sch-01') === sSchool
          ) {
            if (m.portalAccessStatus === 'suspended') return false;
            if (m.portalAccessStatus === 'active') hasActiveMapping = true;
          }
        }
        if (hasActiveMapping || linkedSet.has(s.id)) return true;
        return Boolean(cleanEmail && s.guardian?.email?.toLowerCase() === cleanEmail);
      });
    }

    if (activeDivision === 'teacher') {
      const targetClass = (currentUser.assignedClass || assignedClass || '').trim().toLowerCase();
      if (!targetClass) return [];
      return students.filter(
        (s) =>
          authorizedSchoolSet.has(s.schoolId || 'sch-01') &&
          `${s.grade}-${s.section}`.toLowerCase() === targetClass
      );
    }

    if (activeDivision === 'principal' || activeDivision === 'finance') {
      return students.filter((s) => authorizedSchoolSet.has(s.schoolId || 'sch-01'));
    }

    return [];
  }, [
    students,
    currentUser,
    isDirectorateAdmin,
    activeRole,
    activeDivision,
    assignedClass,
    authorizedSchoolSet,
    parentMappingsByStudentId,
    selectedParentStudentId,
    currentSchool,
  ]);

  const accessibleStudentIds = useMemo(
    () => new Set(accessibleStudents.map((s) => s.id)),
    [accessibleStudents]
  );

  const accessibleStudentById = useMemo(
    () => new Map<string, Student>(accessibleStudents.map((s) => [s.id, s])),
    [accessibleStudents]
  );

  const accessibleAcademicRecords = useMemo<StudentAcademicRecord[]>(() => {
    if (!currentUser || accessibleStudents.length === 0) return [];
    const storedByStudentId = new Map<string, StudentAcademicRecord>();
    academicRecords.forEach((r) => {
      if (
        accessibleStudentIds.has(r.studentId) &&
        (isDirectorateAdmin || authorizedSchoolSet.has(r.schoolId || 'sch-01'))
      ) {
        storedByStudentId.set(r.studentId, r);
      }
    });
    return accessibleStudents.map(
      (student) => storedByStudentId.get(student.id) || buildBaselineAcademicRecord(student)
    );
  }, [academicRecords, accessibleStudents, accessibleStudentIds, currentUser, isDirectorateAdmin, authorizedSchoolSet]);

  const accessibleAttendance = useMemo<DailyAttendanceEntry[]>(() => {
    if (!currentUser || accessibleStudents.length === 0) return [];
    return attendance.filter(
      (a) =>
        accessibleStudentIds.has(a.studentId) &&
        (isDirectorateAdmin || authorizedSchoolSet.has(a.schoolId || 'sch-01'))
    );
  }, [attendance, accessibleStudents.length, accessibleStudentIds, currentUser, isDirectorateAdmin, authorizedSchoolSet]);

  // Teachers are strictly blocked from ALL financial information (fee_invoices)
  const accessibleInvoices = useMemo<FeeInvoice[]>(() => {
    if (!currentUser) return [];
    if (activeRole === 'staff' && activeDivision === 'teacher' && !isDirectorateAdmin) {
      return [];
    }
    return invoices.filter(
      (inv) =>
        accessibleStudentIds.has(inv.studentId) &&
        (isDirectorateAdmin || authorizedSchoolSet.has(inv.schoolId || 'sch-01'))
    );
  }, [invoices, currentUser, activeRole, activeDivision, isDirectorateAdmin, accessibleStudentIds, authorizedSchoolSet]);

  const accessibleThreads = useMemo<MessageThread[]>(() => {
    if (!currentUser) return [];
    const hideFees = activeRole === 'staff' && activeDivision === 'teacher' && !isDirectorateAdmin;
    return threads.filter(
      (t) =>
        accessibleStudentIds.has(t.studentId) &&
        (!hideFees || t.category !== 'fees') &&
        (isDirectorateAdmin || authorizedSchoolSet.has(t.schoolId || 'sch-01'))
    );
  }, [threads, currentUser, activeRole, activeDivision, isDirectorateAdmin, accessibleStudentIds, authorizedSchoolSet]);

  const accessibleThreadIds = useMemo(
    () => new Set(accessibleThreads.map((t) => t.id)),
    [accessibleThreads]
  );

  const accessibleMessages = useMemo<DirectMessage[]>(() => {
    if (!currentUser) return [];
    const hideFees = activeRole === 'staff' && activeDivision === 'teacher' && !isDirectorateAdmin;
    return messages.filter(
      (m) =>
        accessibleStudentIds.has(m.studentId) &&
        accessibleThreadIds.has(m.threadId) &&
        (!hideFees || m.category !== 'fees') &&
        (isDirectorateAdmin || authorizedSchoolSet.has(m.schoolId || 'sch-01'))
    );
  }, [
    messages,
    currentUser,
    activeRole,
    activeDivision,
    isDirectorateAdmin,
    accessibleStudentIds,
    accessibleThreadIds,
    authorizedSchoolSet,
  ]);

  const accessibleAnnouncements = useMemo<SchoolAnnouncement[]>(() => {
    if (!currentUser) return [];
    const hideFinance = activeRole === 'staff' && activeDivision === 'teacher' && !isDirectorateAdmin;
    const parentGrades = new Set(accessibleStudents.map((s) => s.grade));
    return announcements.filter((a) => {
      const aSchool = a.schoolId || 'sch-01';
      if (isDirectorateAdmin) {
        if (aSchool !== currentSchool.id) return false;
      } else if (!authorizedSchoolSet.has(aSchool)) {
        return false;
      }
      if (hideFinance && a.tag.toLowerCase() === 'finance') {
        return false;
      }
      if (activeRole === 'parent' && !isDirectorateAdmin) {
        if (a.targetAudience !== 'All Parents & Students' && !parentGrades.has(a.targetAudience)) {
          return false;
        }
      }
      return true;
    });
  }, [
    announcements,
    currentUser,
    activeRole,
    activeDivision,
    isDirectorateAdmin,
    accessibleStudents,
    currentSchool,
    authorizedSchoolSet,
  ]);

  const accessibleParentStudentMappings = useMemo<ParentStudentMapping[]>(() => {
    if (!currentUser) return [];
    if (isDirectorateAdmin) return parentStudentMappings;
    const cleanEmail = (currentUser.email || '').trim().toLowerCase();
    if (activeRole === 'parent' || currentUser.role === 'parent') {
      return parentStudentMappings.filter(
        (m) =>
          m.guardianEmail.toLowerCase() === cleanEmail &&
          authorizedSchoolSet.has(m.schoolId || 'sch-01')
      );
    }
    if (activeDivision === 'principal' || activeDivision === 'finance') {
      return parentStudentMappings.filter((m) => authorizedSchoolSet.has(m.schoolId || 'sch-01'));
    }
    if (activeDivision === 'teacher') {
      return parentStudentMappings.filter(
        (m) =>
          authorizedSchoolSet.has(m.schoolId || 'sch-01') &&
          accessibleStudentIds.has(m.studentId)
      );
    }
    return [];
  }, [
    currentUser,
    isDirectorateAdmin,
    parentStudentMappings,
    activeRole,
    activeDivision,
    authorizedSchoolSet,
    accessibleStudentIds,
  ]);

  const setActiveRole = (role: 'staff' | 'parent') => {
    if (!isDirectorateAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/role/${role}`,
        details: `Blocked unauthorized role switch attempt to ${role} by ${currentUser?.email || 'unknown'}.`,
        status: 'blocked',
      });
      return;
    }
    setActiveRoleState(role);
  };

  const setSelectedParentStudentId = (id: string) => {
    if (!isDirectorateAdmin) {
      if (activeRole !== 'parent' || !accessibleStudentIds.has(id)) {
        logSecurityEvent({
          eventType: 'AUTH_FAILURE_403',
          severity: 'high',
          actorEmail: currentUser?.email || 'unauthenticated',
          ipAddress: 'client-session',
          targetResource: `/parent-portal/students/${id}`,
          details: `Blocked IDOR attempt by ${currentUser?.email || 'unknown'} to select unlinked student ID ${id}.`,
          status: 'blocked',
        });
        return;
      }
    }
    setSelectedParentStudentIdState(id);
  };

  // Pre-indexed O(1) lookups for per-student attendance rate & academic record
  const attendanceRateByStudentId = useMemo(() => {
    const totals = new Map<string, { total: number; attended: number }>();
    for (const a of accessibleAttendance) {
      let bucket = totals.get(a.studentId);
      if (!bucket) {
        bucket = { total: 0, attended: 0 };
        totals.set(a.studentId, bucket);
      }
      bucket.total++;
      if (a.status === 'present' || a.status === 'late' || a.status === 'excused') {
        bucket.attended++;
      }
    }
    const rates = new Map<string, number>();
    totals.forEach((b, sid) => {
      rates.set(sid, b.total > 0 ? Math.round((b.attended / b.total) * 100) : 100);
    });
    return rates;
  }, [accessibleAttendance]);

  const academicRecordByStudentId = useMemo(() => {
    const map = new Map<string, StudentAcademicRecord>();
    for (const r of accessibleAcademicRecords) {
      map.set(r.studentId, r);
    }
    return map;
  }, [accessibleAcademicRecords]);

  // O(1) attendance rate lookup for a single authorized student
  const getStudentAttendanceRate = useCallback(
    (studentId: string): number => {
      if (!accessibleStudentIds.has(studentId)) return 0;
      return attendanceRateByStudentId.get(studentId) ?? 100;
    },
    [accessibleStudentIds, attendanceRateByStudentId]
  );

  // O(1) academic record lookup for a single authorized student
  const getStudentAcademicRecord = useCallback(
    (studentId: string): StudentAcademicRecord | undefined => {
      if (!accessibleStudentIds.has(studentId)) return undefined;
      return academicRecordByStudentId.get(studentId);
    },
    [accessibleStudentIds, academicRecordByStudentId]
  );

  // Single-pass scoped statistics calculation (Teachers strictly see 0 for all financial KPIs)
  const stats = useMemo(() => {
    const totalStudents = accessibleStudents.length;

    let todayTotal = 0;
    let presentCount = 0;
    let lateCount = 0;
    let excusedCount = 0;
    let absentCount = 0;
    for (const a of accessibleAttendance) {
      if (a.date !== selectedDate) continue;
      todayTotal++;
      if (a.status === 'present') presentCount++;
      else if (a.status === 'late') lateCount++;
      else if (a.status === 'excused') excusedCount++;
      else if (a.status === 'absent') absentCount++;
    }
    const todayAttendanceRate =
      todayTotal > 0 ? Math.round(((presentCount + lateCount + excusedCount) / todayTotal) * 100) : 0;

    const hideFees = activeRole === 'staff' && activeDivision === 'teacher' && !isDirectorateAdmin;
    let totalFeesBilled = 0;
    let totalFeesCollected = 0;
    let totalFeesOutstanding = 0;
    if (!hideFees) {
      for (const inv of accessibleInvoices) {
        totalFeesBilled += inv.totalAmount;
        totalFeesCollected += inv.paidAmount;
        totalFeesOutstanding += inv.balance;
      }
    }
    const collectionRate =
      !hideFees && totalFeesBilled > 0 ? Math.round((totalFeesCollected / totalFeesBilled) * 100) : 0;

    let gpaSum = 0;
    let gpaCount = 0;
    for (const r of accessibleAcademicRecords) {
      if (r.overallGpa > 0) {
        gpaSum += r.overallGpa;
        gpaCount++;
      }
    }
    const schoolAverageGpa = gpaCount > 0 ? Number((gpaSum / gpaCount).toFixed(2)) : 0;

    let unreadStaffMessages = 0;
    for (const t of accessibleThreads) {
      unreadStaffMessages += t.unreadCountForStaff;
    }

    return {
      totalStudents,
      todayAttendanceRate,
      presentCountToday: presentCount,
      absentCountToday: absentCount,
      lateCountToday: lateCount,
      totalFeesBilled,
      totalFeesCollected,
      totalFeesOutstanding,
      collectionRate,
      schoolAverageGpa,
      unreadStaffMessages,
    };
  }, [
    accessibleStudents,
    accessibleAttendance,
    accessibleInvoices,
    accessibleAcademicRecords,
    accessibleThreads,
    selectedDate,
    activeRole,
    activeDivision,
    isDirectorateAdmin,
  ]);

  const setActiveDivision = (division: StaffDivision | null) => {
    if (!isDirectorateAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/division/${division || 'none'}`,
        details: `Blocked unauthorized staff division escalation attempt to ${division || 'null'} by ${currentUser?.email || 'unknown'}.`,
        status: 'blocked',
      });
      return;
    }
    if (currentUser) {
      const updated: UserAccount = { ...currentUser, staffDivision: division || undefined };
      setCurrentUser(updated);
      writeStoredJson(STORAGE_KEYS.AUTH_USER, updated);
    }
  };

  // Actions
  const addStudent = (
    studentData: Omit<Student, 'id' | 'admissionNo' | 'rollNumber' | 'enrollmentDate'> & {
      initialFeeAmount?: number;
      feeNotes?: string;
    }
  ): Student => {
    const canEnroll =
      isDirectorateAdmin ||
      (activeRole === 'staff' && (activeDivision === 'principal' || activeDivision === 'finance'));
    if (!canEnroll) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: '/students/create',
        details: `Blocked unauthorized student enrollment attempt by ${currentUser?.email || 'unknown'} (${activeDivision || activeRole}).`,
        status: 'blocked',
      });
      throw new Error('403 Forbidden: Only Finance Officers, Principals, or Directorate Administrators can enroll pupils.');
    }

    const targetSchoolId = isDirectorateAdmin
      ? studentData.schoolId || currentSchool.id
      : authorizedSchoolIds[0] || currentSchool.id;

    const nextNum = students.length + 1;
    const newId = `std-${Date.now()}`;
    const gradeShort = studentData.grade.replace('Grade ', '');
    const sectionChoice = studentData.section || 'A';
    const rollNumber = `${gradeShort}${sectionChoice}-${String(nextNum).padStart(2, '0')}`;
    const admissionNo = `ADM-2025-${String(nextNum).padStart(3, '0')}`;

    // Automatically determine appropriate assigned class teacher
    const assignedTeacher = getTeacherForGradeAndSection(studentData.grade, sectionChoice);

    const newStudent: Student = {
      ...studentData,
      schoolId: targetSchoolId,
      id: newId,
      admissionNo,
      rollNumber,
      section: sectionChoice,
      enrollmentDate: new Date().toISOString().split('T')[0],
      avatar:
        studentData.avatar ||
        (studentData.gender === 'Female'
          ? `https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=150&auto=format&fit=crop&q=80`
          : `https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80`),
      assignedTeacher,
    };

    setStudents((prev) => [newStudent, ...prev]);

    // Create default academic record for new student with assigned class teacher
    const defaultAcademic: StudentAcademicRecord = {
      schoolId: targetSchoolId,
      studentId: newId,
      term: 'Term 2',
      academicYear: '2025/2026',
      overallGpa: 3.5,
      rank: students.length + 1,
      totalStudentsInClass: 28,
      attendancePercentage: 100,
      conductRemarks: `Enrolled in ${newStudent.grade} (${newStudent.section}) under Class Teacher ${assignedTeacher.name}. Eager attitude and active baseline performances.`,
      principalRemarks: `Welcome to ${currentSchool?.name || 'the academy'} community.`,
      subjects: [
        {
          subjectId: 'sub-math',
          subjectName: 'Mathematics',
          teacherName: 'Dr. Gregory Vance',
          credits: 4,
          scores: { test1: 17, test2: 17, midterm: 26, finalExam: 26, assignment: 9 },
          totalScore: 86,
          letterGrade: 'B+',
          gpaPoint: 3.4,
          remarks: 'Solid problem-solving baseline.',
        },
        {
          subjectId: 'sub-sci',
          subjectName: 'General Science & CBC Learning',
          teacherName: assignedTeacher.name,
          credits: 4,
          scores: { test1: 18, test2: 17, midterm: 27, finalExam: 26, assignment: 9 },
          totalScore: 88,
          letterGrade: 'A',
          gpaPoint: 3.8,
          remarks: `Mentored directly by ${assignedTeacher.name}.`,
        },
        {
          subjectId: 'sub-eng',
          subjectName: 'English & Literature',
          teacherName: 'Ms. Rebecca Sterling',
          credits: 3,
          scores: { test1: 18, test2: 18, midterm: 27, finalExam: 27, assignment: 9 },
          totalScore: 90,
          letterGrade: 'A',
          gpaPoint: 3.8,
          remarks: 'Strong vocabulary and reading comprehension.',
        },
      ],
    };
    setAcademicRecords((prev) => [...prev, defaultAcademic]);

    // Create default fee invoice with realistic Kenya Shillings fees
    const tuitionAmount = studentData.initialFeeAmount && studentData.initialFeeAmount > 0 ? studentData.initialFeeAmount : 48500;
    const tuitionPart = Math.round(tuitionAmount * 0.74);
    const labPart = Math.round(tuitionAmount * 0.14);
    const portalPart = Math.round(tuitionAmount * 0.06);
    const athleticsPart = tuitionAmount - tuitionPart - labPart - portalPart;

    const newInvoice: FeeInvoice = {
      id: `inv-${Date.now()}`,
      schoolId: targetSchoolId,
      invoiceNo: `INV-2025-0${900 + nextNum}`,
      studentId: newId,
      term: 'Term 2',
      academicYear: '2025/2026',
      issuedDate: new Date().toISOString().split('T')[0],
      dueDate: '2026-09-30',
      totalAmount: tuitionAmount,
      paidAmount: 0,
      balance: tuitionAmount,
      status: 'pending',
      items: [
        { id: `item-${Date.now()}-1`, description: 'Term 2 Tuition & Faculty Instruction', amount: tuitionPart, category: 'Tuition' },
        { id: `item-${Date.now()}-2`, description: 'Science & CBC Lab Learning Materials', amount: labPart, category: 'Laboratory' },
        { id: `item-${Date.now()}-3`, description: 'Digital LMS & Parent Portal License', amount: portalPart, category: 'Annual Package' },
        { id: `item-${Date.now()}-4`, description: 'Athletics & Extracurricular Development', amount: athleticsPart, category: 'Extracurricular' },
      ],
      paymentHistory: [],
    };
    setInvoices((prev) => [...prev, newInvoice]);

    // Create default message thread for parent communications
    const newThread: MessageThread = {
      id: `thread-${newId}`,
      schoolId: targetSchoolId,
      studentId: newId,
      studentName: `${newStudent.firstName} ${newStudent.lastName}`,
      parentName: newStudent.guardian.name,
      parentPhone: newStudent.guardian.phone,
      parentEmail: newStudent.guardian.email,
      grade: newStudent.grade,
      lastMessage: 'Welcome to our school! The parent communication desk is open for inquiries.',
      lastMessageTime: 'Just now',
      unreadCountForStaff: 0,
      unreadCountForParent: 1,
      category: 'general',
    };
    setThreads((prev) => [newThread, ...prev]);

    // Register Parent-Student Mapping scoped to targetSchoolId
    const cleanParentEmail = (newStudent.guardian.email || '').toLowerCase().trim();
    const accessCode = `SHULE-PRNT-${Math.floor(1000 + Math.random() * 9000)}`;
    const newMapping: ParentStudentMapping = {
      id: `psm-${Date.now()}`,
      studentId: newId,
      studentName: `${newStudent.firstName} ${newStudent.lastName}`,
      admissionNumber: admissionNo,
      grade: `${newStudent.grade}-${newStudent.section}`,
      schoolId: targetSchoolId,
      guardianName: newStudent.guardian.name,
      guardianEmail: cleanParentEmail,
      guardianPhone: newStudent.guardian.phone,
      relationship: (newStudent.guardian.relation as 'Mother' | 'Father' | 'Guardian' | 'Sponsor') || 'Mother',
      portalAccessStatus: 'active',
      accessCode,
      lastAccessed: 'Just registered',
    };
    setParentStudentMappings((prev) => [newMapping, ...(Array.isArray(prev) ? prev : [])]);

    // Register Parent UserAccount in System IAM Directory for instant authentication
    const matchedSchoolObj = registeredSchools.find((s) => s.id === targetSchoolId);
    const parentAccount: UserAccount = {
      id: `usr-parent-${newId}`,
      name: newStudent.guardian.name,
      email: cleanParentEmail,
      role: 'parent',
      title: `Parent / Guardian of ${newStudent.firstName} ${newStudent.lastName} (${newStudent.grade}-${newStudent.section})`,
      studentId: newId,
      linkedStudentIds: [newId],
      schoolId: targetSchoolId,
      authorizedSchoolIds: [targetSchoolId],
      schoolName: matchedSchoolObj?.name || currentSchool?.name || 'Shule 101 Academy',
      accountStatus: 'active',
      phone: newStudent.guardian.phone,
      lastLogin: 'Never (New Enrollee)',
      avatar: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=150&auto=format&fit=crop&q=80',
    };
    setSystemUsers((prev) => [
      parentAccount,
      ...(Array.isArray(prev) ? prev.filter((u) => u.email.toLowerCase() !== cleanParentEmail) : []),
    ]);

    // Audit log
    logSecurityEvent({
      eventType: 'PARENT_PORTAL_CONFIG',
      severity: 'low',
      actorEmail: currentUser?.email || 'finance@shule101.edu',
      ipAddress: 'client-session',
      targetResource: `/students/${newId}`,
      details: `Finance Department registered new student ${newStudent.firstName} ${newStudent.lastName} (${admissionNo}) in ${newStudent.grade}-${newStudent.section}. Automatically placed with class teacher ${assignedTeacher.name} (${assignedTeacher.email}). Registered guardian email ${cleanParentEmail} for portal access (Code: ${accessCode}).`,
      status: 'success',
    });

    return newStudent;
  };

  const markAttendance = (
    studentId: string,
    date: string,
    status: AttendanceStatus,
    notes?: string,
    whereabouts?: string,
    emergencyNotes?: string,
    timeInCustom?: string,
    reportedBy?: string
  ) => {
    const canMark =
      isDirectorateAdmin ||
      (activeRole === 'staff' && activeDivision === 'teacher');
    const targetStudent = accessibleStudentById.get(studentId);
    if (!canMark || !targetStudent) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/attendance/${studentId}`,
        details: `Blocked unauthorized attendance mutation for ${studentId} by ${currentUser?.email || 'unknown'} (${activeDivision || activeRole}).`,
        status: 'blocked',
      });
      return;
    }

    setAttendance((prev) => {
      const existingIndex = prev.findIndex((entry) => entry.studentId === studentId && entry.date === date);
      const defaultTime = status === 'present' ? '07:55 AM' : status === 'late' ? '08:20 AM' : undefined;
      const finalTimeIn = timeInCustom !== undefined ? timeInCustom : defaultTime;
      const defaultWhereabouts =
        status === 'present'
          ? 'On Campus / Classroom (Present & Safe)'
          : status === 'absent'
          ? 'Home / Parent Verification Pending'
          : status === 'late'
          ? 'Arrived on Campus (Tardy)'
          : 'Excused Leave';

      if (existingIndex >= 0) {
        const existing = prev[existingIndex];
        const updated = [...prev];
        updated[existingIndex] = {
          ...existing,
          schoolId: existing.schoolId || targetStudent.schoolId || 'sch-01',
          status,
          notes: notes !== undefined ? notes : existing.notes,
          whereabouts: whereabouts !== undefined ? whereabouts : existing.whereabouts || defaultWhereabouts,
          emergencyNotes: emergencyNotes !== undefined ? emergencyNotes : existing.emergencyNotes,
          reportedBy: reportedBy !== undefined ? reportedBy : existing.reportedBy,
          timeIn: finalTimeIn,
        };
        return updated;
      } else {
        const newEntry: DailyAttendanceEntry = {
          id: `att-${studentId}-${date}`,
          schoolId: targetStudent.schoolId || 'sch-01',
          studentId,
          date,
          status,
          notes,
          whereabouts: whereabouts || defaultWhereabouts,
          emergencyNotes,
          reportedBy: reportedBy || 'Class Teacher',
          timeIn: finalTimeIn,
        };
        return [...prev, newEntry];
      }
    });
  };

  const updateAttendanceWhereabouts = (
    studentId: string,
    date: string,
    whereabouts: string,
    emergencyNotes?: string,
    reportedBy?: string
  ) => {
    const canMark =
      isDirectorateAdmin ||
      (activeRole === 'staff' && activeDivision === 'teacher');
    const targetStudent = accessibleStudentById.get(studentId);
    if (!canMark || !targetStudent) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/attendance/${studentId}/whereabouts`,
        details: `Blocked unauthorized whereabouts update for ${studentId}.`,
        status: 'blocked',
      });
      return;
    }

    setAttendance((prev) => {
      const existingIndex = prev.findIndex((entry) => entry.studentId === studentId && entry.date === date);
      if (existingIndex >= 0) {
        const updated = [...prev];
        updated[existingIndex] = {
          ...updated[existingIndex],
          schoolId: updated[existingIndex].schoolId || targetStudent.schoolId || 'sch-01',
          whereabouts,
          emergencyNotes: emergencyNotes !== undefined ? emergencyNotes : updated[existingIndex].emergencyNotes,
          reportedBy: reportedBy !== undefined ? reportedBy : updated[existingIndex].reportedBy,
        };
        return updated;
      } else {
        const newEntry: DailyAttendanceEntry = {
          id: `att-${studentId}-${date}`,
          schoolId: targetStudent.schoolId || 'sch-01',
          studentId,
          date,
          status: 'absent',
          whereabouts,
          emergencyNotes,
          reportedBy: reportedBy || 'Class Teacher',
        };
        return [...prev, newEntry];
      }
    });
  };

  const markBulkAttendance = (studentIds: string[], date: string, status: AttendanceStatus) => {
    const canMark =
      isDirectorateAdmin ||
      (activeRole === 'staff' && activeDivision === 'teacher');
    if (!canMark) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: '/attendance/bulk',
        details: 'Blocked unauthorized bulk attendance update.',
        status: 'blocked',
      });
      return;
    }

    const allowedIds = studentIds.filter((id) => accessibleStudentIds.has(id));
    if (allowedIds.length === 0) return;

    const studentsById = new Map<string, Student>(accessibleStudents.map((s) => [s.id, s]));

    setAttendance((prev) => {
      const updated = [...prev];
      const indexByKey = new Map<string, number>();
      updated.forEach((entry, idx) => {
        if (entry.date === date) {
          indexByKey.set(`${entry.studentId}|${date}`, idx);
        }
      });
      const timeIn = status === 'present' ? '07:55 AM' : status === 'late' ? '08:20 AM' : undefined;

      allowedIds.forEach((studentId) => {
        const stu = studentsById.get(studentId);
        const existingIndex = indexByKey.get(`${studentId}|${date}`);

        if (existingIndex !== undefined) {
          updated[existingIndex] = {
            ...updated[existingIndex],
            schoolId: updated[existingIndex].schoolId || stu?.schoolId || 'sch-01',
            status,
            timeIn,
          };
        } else {
          indexByKey.set(`${studentId}|${date}`, updated.length);
          updated.push({
            id: `att-${studentId}-${date}`,
            schoolId: stu?.schoolId || 'sch-01',
            studentId,
            date,
            status,
            timeIn,
          });
        }
      });
      return updated;
    });
  };

  const updateAcademicGrade = (
    studentId: string,
    subjectId: string,
    scores: Partial<SubjectAssessment>,
    remarks?: string
  ) => {
    const canEditGrades =
      isDirectorateAdmin ||
      (activeRole === 'staff' && (activeDivision === 'teacher' || activeDivision === 'principal'));
    if (!canEditGrades || !accessibleStudentIds.has(studentId)) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/academics/${studentId}/${subjectId}`,
        details: `Blocked unauthorized academic grade modification for ${studentId} by ${currentUser?.email || 'unknown'}.`,
        status: 'blocked',
      });
      return;
    }

    setAcademicRecords((prev) => {
      const hasExisting = prev.some((r) => r.studentId === studentId);
      const sourceRecords = hasExisting
        ? prev
        : (() => {
            const stu = accessibleStudentById.get(studentId);
            return stu ? [...prev, buildBaselineAcademicRecord(stu)] : prev;
          })();
      return sourceRecords.map((record) => {
        if (record.studentId !== studentId) return record;

        const updatedSubjects = record.subjects.map((sub) => {
          if (sub.subjectId !== subjectId) return sub;

          const mergedScores: SubjectAssessment = {
            ...sub.scores,
            ...scores,
          };

          const totalScore = Math.min(
            100,
            mergedScores.test1 +
              mergedScores.test2 +
              mergedScores.midterm +
              mergedScores.finalExam +
              mergedScores.assignment
          );
          const { letterGrade, gpaPoint } = computeLetterGradeAndGpa(totalScore);

          return {
            ...sub,
            scores: mergedScores,
            totalScore,
            letterGrade,
            gpaPoint,
            remarks: remarks !== undefined ? remarks : sub.remarks,
          };
        });

        // Recalculate overall GPA
        const totalPoints = updatedSubjects.reduce((sum, s) => sum + s.gpaPoint * s.credits, 0);
        const totalCredits = updatedSubjects.reduce((sum, s) => sum + s.credits, 0);
        const overallGpa = totalCredits > 0 ? Number((totalPoints / totalCredits).toFixed(2)) : record.overallGpa;

        return {
          ...record,
          subjects: updatedSubjects,
          overallGpa,
        };
      });
    });
  };

  const recordFeePayment = (
    invoiceId: string,
    amount: number,
    paymentMethod: 'Bank Transfer' | 'Credit/Debit Card' | 'Cash' | 'Mobile Money' | 'Online Portal',
    notes?: string,
    payerAccount?: string,
    payerName?: string,
    paymentDate?: string
  ) => {
    const isTeacherUser = activeRole === 'staff' && activeDivision === 'teacher' && !isDirectorateAdmin;
    const allowedInv = accessibleInvoices.find((inv) => inv.id === invoiceId);
    const canRecord =
      !isTeacherUser &&
      Boolean(allowedInv) &&
      (isDirectorateAdmin ||
        (activeRole === 'staff' && (activeDivision === 'finance' || activeDivision === 'principal')) ||
        (activeRole === 'parent' && paymentMethod === 'Online Portal'));

    if (!canRecord || !allowedInv) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/finance/invoices/${invoiceId}/payment`,
        details: `Blocked unauthorized fee payment attempt on invoice ${invoiceId} by ${currentUser?.email || 'unknown'} (${activeDivision || activeRole}).`,
        status: 'blocked',
      });
      return;
    }
    let recordedReceiptNo = '';
    let targetStudentId = '';
    let targetStudentName = '';
    let updatedBalance = 0;

    setInvoices((prev) => {
      return prev.map((inv) => {
        if (inv.id !== invoiceId) return inv;

        const targetStudent = students.find((s) => s.id === inv.studentId);
        targetStudentId = inv.studentId;
        targetStudentName = targetStudent ? `${targetStudent.firstName} ${targetStudent.lastName}` : 'Student';

        const newPaidAmount = Math.min(inv.totalAmount, inv.paidAmount + amount);
        const newBalance = Math.max(0, inv.totalAmount - newPaidAmount);
        updatedBalance = newBalance;
        const newStatus = newBalance === 0 ? 'paid' : newPaidAmount > 0 ? 'partial' : inv.status;

        const defaultAccount =
          paymentMethod === 'Mobile Money'
            ? `M-Pesa (${targetStudent?.guardian.phone || '0712 345 678'})`
            : paymentMethod === 'Bank Transfer'
            ? 'Equity Bank A/C 011029384756'
            : paymentMethod === 'Credit/Debit Card'
            ? 'Card •••• 4242'
            : paymentMethod === 'Cash'
            ? 'Cash Desk Counter (Bursary Receipt)'
            : 'Online Portal Gateway';

        const defaultPayerName = targetStudent?.guardian.name || (activeRole === 'parent' ? 'Parent / Guardian' : 'Guardian Remitter');
        const generatedReceipt = `REC-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
        recordedReceiptNo = generatedReceipt;

        const paymentRecord = {
          id: `pay-${Date.now()}`,
          receiptNo: generatedReceipt,
          amount,
          date: paymentDate || new Date().toISOString().split('T')[0],
          paymentMethod,
          payerAccount: payerAccount || defaultAccount,
          payerName: payerName || defaultPayerName,
          notes: notes || 'Payment verified and credited by Finance Office',
          recordedBy: activeRole === 'staff' ? `${currentUser?.name || 'Bursar'} (Finance & Accounts Department)` : 'Parent Online Self-Payment',
        };

        return {
          ...inv,
          paidAmount: newPaidAmount,
          balance: newBalance,
          status: newStatus,
          paymentHistory: [paymentRecord, ...inv.paymentHistory],
        };
      });
    });

    if (targetStudentId) {
      sendDirectMessage(
        targetStudentId,
        `Official Fee Remittance Receipt Generated: Payment of KSh ${amount.toLocaleString()} has been received and verified by the Finance Office (Receipt #${recordedReceiptNo}, Channel: ${paymentMethod}). New outstanding balance: KSh ${updatedBalance.toLocaleString()}. Your verified remittance history and official receipts in the Parents Portal have been automatically updated.`,
        'fees',
        {
          role: 'school_admin',
          name: `${currentUser?.name || 'Senior Bursar'} (Finance & Accounts Department)`,
        }
      );

      logSecurityEvent({
        eventType: 'FEE_PAYMENT_RECORDED',
        severity: 'low',
        actorEmail: currentUser?.email || adminSession?.adminEmail || 'finance@shule101.edu',
        ipAddress: 'client-session',
        targetResource: `/finance/invoices/${invoiceId}`,
        details: `Finance Office recorded payment of KSh ${amount.toLocaleString()} for student ${targetStudentName}. Receipt #${recordedReceiptNo}. Verified remittance history automatically updated on Parents Portal.`,
        status: 'success',
      });
    }
  };

  const editStudentFeeBalance = (invoiceId: string, newBalance: number, notes?: string) => {
    const allowedInv = accessibleInvoices.find((inv) => inv.id === invoiceId);
    const canEdit =
      isDirectorateAdmin || (activeRole === 'staff' && activeDivision === 'finance');
    if (!canEdit || !allowedInv) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/finance/invoices/${invoiceId}/balance`,
        details: `Blocked unauthorized fee balance modification for invoice ${invoiceId}.`,
        status: 'blocked',
      });
      return;
    }
    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.id !== invoiceId) return inv;
        const safeBalance = Math.max(0, Number(newBalance));
        let newStatus: FeeStatus = inv.status;
        if (safeBalance === 0) {
          newStatus = 'paid';
        } else if (inv.paidAmount > 0) {
          newStatus = 'partial';
        } else {
          newStatus = 'pending';
        }
        const newTotal = inv.paidAmount + safeBalance;

        const adjustmentRecord = {
          id: `adj-${Date.now()}`,
          receiptNo: `ADJ-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
          amount: 0,
          date: new Date().toISOString().split('T')[0],
          paymentMethod: 'Bank Transfer' as const,
          payerAccount: 'Finance Ledger Adjustment',
          payerName: currentUser?.name || 'Finance Bursar',
          notes: notes || `Fee balance updated to KSh ${safeBalance.toLocaleString()} by Finance Department`,
          recordedBy: currentUser?.name ? `${currentUser.name} (Finance Office)` : 'Finance Department & Bursar',
        };

        return {
          ...inv,
          totalAmount: newTotal,
          balance: safeBalance,
          status: newStatus,
          paymentHistory: [adjustmentRecord, ...inv.paymentHistory],
        };
      })
    );
    syncAdminActionToFirestore(
      'FEE_OVERRIDE_ADMIN',
      'medium',
      `/finance/invoices/${invoiceId}`,
      `Admin/Finance adjusted fee balance for invoice ${invoiceId} to KSh ${Math.max(0, Number(newBalance)).toLocaleString()}.`,
      'warning'
    );
  };

  const updateFeeInvoiceDetails = (
    invoiceId: string,
    updates: {
      totalAmount?: number;
      paidAmount?: number;
      balance?: number;
      dueDate?: string;
      status?: FeeStatus;
      discount?: number;
      notes?: string;
    }
  ) => {
    const allowedInv = accessibleInvoices.find((inv) => inv.id === invoiceId);
    const canEdit =
      isDirectorateAdmin || (activeRole === 'staff' && activeDivision === 'finance');
    if (!canEdit || !allowedInv) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/finance/invoices/${invoiceId}`,
        details: `Blocked unauthorized fee invoice update for ${invoiceId}.`,
        status: 'blocked',
      });
      return;
    }
    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.id !== invoiceId) return inv;
        const total = updates.totalAmount !== undefined ? Math.max(0, updates.totalAmount) : inv.totalAmount;
        const paid = updates.paidAmount !== undefined ? Math.max(0, updates.paidAmount) : inv.paidAmount;
        const bal = updates.balance !== undefined ? Math.max(0, updates.balance) : Math.max(0, total - paid);
        let stat: FeeStatus = updates.status || (bal === 0 ? 'paid' : paid > 0 ? 'partial' : 'pending');

        return {
          ...inv,
          totalAmount: total,
          paidAmount: paid,
          balance: bal,
          status: stat,
          dueDate: updates.dueDate || inv.dueDate,
        };
      })
    );
  };

  const updateFullFeeStatement = (
    invoiceId: string,
    updatedInvoice: Partial<FeeInvoice>
  ) => {
    const allowedInv = accessibleInvoices.find((inv) => inv.id === invoiceId);
    const canEdit =
      isDirectorateAdmin || (activeRole === 'staff' && activeDivision === 'finance');
    if (!canEdit || !allowedInv) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/finance/invoices/${invoiceId}/statement`,
        details: `Blocked unauthorized fee statement update for invoice ${invoiceId}.`,
        status: 'blocked',
      });
      return;
    }
    let targetStudentId = '';
    let targetStudentName = '';

    setInvoices((prev) =>
      prev.map((inv) => {
        if (inv.id !== invoiceId) return inv;

        const targetStudent = students.find((s) => s.id === inv.studentId);
        targetStudentId = inv.studentId;
        targetStudentName = targetStudent ? `${targetStudent.firstName} ${targetStudent.lastName}` : 'Student';

        const newItems = updatedInvoice.items || inv.items;
        const totalFromItems = newItems.reduce((acc, it) => acc + (Number(it.amount) || 0), 0);
        const totalAmount =
          updatedInvoice.totalAmount !== undefined ? Number(updatedInvoice.totalAmount) : (totalFromItems || inv.totalAmount);

        const newPaymentHistory = updatedInvoice.paymentHistory || inv.paymentHistory;
        const calculatedPaid = newPaymentHistory.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
        const paidAmount =
          updatedInvoice.paidAmount !== undefined ? Number(updatedInvoice.paidAmount) : calculatedPaid;

        const balance =
          updatedInvoice.balance !== undefined
            ? Number(updatedInvoice.balance)
            : Math.max(0, totalAmount - paidAmount);

        let status: FeeStatus =
          updatedInvoice.status || (balance === 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'pending');
        if (status !== 'overdue' && balance === 0) status = 'paid';

        return {
          ...inv,
          ...updatedInvoice,
          items: newItems,
          paymentHistory: newPaymentHistory,
          totalAmount,
          paidAmount,
          balance,
          status,
        };
      })
    );

    if (targetStudentId) {
      sendDirectMessage(
        targetStudentId,
        `Fee Statement & Remittance Audit Updated: The Finance Department has updated the official fee ledger and payment records for ${targetStudentName}. Your verified remittance history and official receipts in the Parents Portal have been automatically updated.`,
        'fees',
        {
          role: 'school_admin',
          name: `${currentUser?.name || 'Finance Controller'} (Finance Department)`,
        }
      );
    }

    logSecurityEvent({
      eventType: 'FEE_OVERRIDE_ADMIN',
      severity: 'medium',
      actorEmail: currentUser?.email || adminSession?.adminEmail || 'finance@shule101.edu',
      ipAddress: 'client-session',
      targetResource: `/finance/invoices/${invoiceId}`,
      details: `Finance Department modified and verified official fee statement ledger for invoice #${invoiceId}`,
      status: 'success',
    });
    syncAdminActionToFirestore(
      'FEE_OVERRIDE_ADMIN',
      'medium',
      `/finance/invoices/${invoiceId}`,
      `Admin/Finance modified official fee statement ledger for invoice #${invoiceId}`,
      'warning'
    );
  };

  const sendDirectMessage = (
    studentId: string,
    content: string,
    category: MessageCategory = 'general',
    overrideSender?: { role: 'school_admin' | 'teacher' | 'parent'; name: string },
    attachments?: string[]
  ) => {
    const student = accessibleStudents.find((s) => s.id === studentId);
    if (!student) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/messages/${studentId}`,
        details: `Blocked unauthorized message targeting unowned student ${studentId}.`,
        status: 'blocked',
      });
      return;
    }

    const isTeacherUser = activeRole === 'staff' && activeDivision === 'teacher' && !isDirectorateAdmin;
    if (isTeacherUser && category === 'fees') {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'teacher',
        ipAddress: 'client-session',
        targetResource: `/messages/${studentId}/fees`,
        details: 'Blocked Teacher attempt to access or send financial fee communications.',
        status: 'blocked',
      });
      return;
    }

    const threadId = `thread-${studentId}`;
    const senderRole: 'school_admin' | 'teacher' | 'parent' =
      activeRole === 'parent'
        ? 'parent'
        : isTeacherUser
        ? 'teacher'
        : overrideSender?.role || 'school_admin';
    const senderName =
      activeRole === 'parent'
        ? currentUser?.name || student.guardian.name
        : overrideSender?.name ||
          (isTeacherUser
            ? `${currentUser?.name || 'Class Teacher'} (${student.grade}-${student.section})`
            : 'Academic Administration & Guidance');

    const newMsg: DirectMessage = {
      id: `msg-${Date.now()}`,
      schoolId: student.schoolId || 'sch-01',
      threadId,
      studentId,
      senderRole,
      senderName,
      content,
      timestamp: new Date().toISOString(),
      isRead: false,
      category,
      attachments,
    };

    setMessages((prev) => [...prev, newMsg]);

    // Update or create thread
    setThreads((prev) => {
      const existing = prev.find((t) => t.studentId === studentId);
      const timeString = 'Just now';

      if (existing) {
        return prev.map((t) =>
          t.studentId === studentId
            ? {
                ...t,
                schoolId: t.schoolId || student.schoolId || 'sch-01',
                lastMessage: content,
                lastMessageTime: timeString,
                unreadCountForStaff: senderRole === 'parent' ? t.unreadCountForStaff + 1 : t.unreadCountForStaff,
                unreadCountForParent: senderRole !== 'parent' ? t.unreadCountForParent + 1 : t.unreadCountForParent,
                category,
              }
            : t
        );
      } else {
        const newThread: MessageThread = {
          id: threadId,
          schoolId: student.schoolId || 'sch-01',
          studentId,
          studentName: `${student.firstName} ${student.lastName}`,
          parentName: student.guardian.name,
          parentPhone: student.guardian.phone,
          parentEmail: student.guardian.email,
          grade: student.grade,
          lastMessage: content,
          lastMessageTime: timeString,
          unreadCountForStaff: senderRole === 'parent' ? 1 : 0,
          unreadCountForParent: senderRole !== 'parent' ? 1 : 0,
          category,
        };
        return [newThread, ...prev];
      }
    });
  };

  const markThreadRead = (threadId: string, asRole: 'staff' | 'parent') => {
    if (!accessibleThreadIds.has(threadId)) return;
    setThreads((prev) =>
      prev.map((t) =>
        t.id === threadId
          ? {
              ...t,
              unreadCountForStaff: asRole === 'staff' ? 0 : t.unreadCountForStaff,
              unreadCountForParent: asRole === 'parent' ? 0 : t.unreadCountForParent,
            }
          : t
      )
    );

    setMessages((prev) =>
      prev.map((m) => {
        if (m.threadId !== threadId) return m;
        if (asRole === 'staff' && m.senderRole === 'parent') {
          return { ...m, isRead: true };
        }
        if (asRole === 'parent' && m.senderRole !== 'parent') {
          return { ...m, isRead: true };
        }
        return m;
      })
    );
  };

  const createAnnouncement = (
    title: string,
    content: string,
    priority: 'normal' | 'important' | 'urgent',
    targetAudience: 'All Parents & Students' | 'Grade 9' | 'Grade 10' | 'Grade 11' | 'Grade 12',
    tag: string
  ) => {
    if (activeRole !== 'staff' && !isDirectorateAdmin) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: '/announcements/create',
        details: 'Blocked non-staff attempt to publish school circular.',
        status: 'blocked',
      });
      return;
    }
    if (activeDivision === 'teacher' && !isDirectorateAdmin && tag.toLowerCase() === 'finance') {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'teacher',
        ipAddress: 'client-session',
        targetResource: '/announcements/create',
        details: 'Blocked Teacher attempt to publish a Finance announcement.',
        status: 'blocked',
      });
      return;
    }
    const targetSchoolId = isDirectorateAdmin
      ? currentSchool.id
      : authorizedSchoolIds[0] || currentSchool.id;
    const newAnnouncement: SchoolAnnouncement = {
      id: `ann-${Date.now()}`,
      schoolId: targetSchoolId,
      title,
      content,
      author: currentUser?.name || 'School Administration Directorate',
      authorRole:
        activeDivision === 'principal'
          ? 'Principal'
          : activeDivision === 'finance'
          ? 'Finance Directorate'
          : activeDivision === 'teacher'
          ? `Class Teacher (${currentUser?.assignedClass || assignedClass})`
          : 'Head of Communications',
      date: new Date().toISOString().split('T')[0],
      targetAudience,
      priority,
      tag,
      readByCount: 1,
    };
    setAnnouncements((prev) => [newAnnouncement, ...prev]);
  };

  const sendAutomatedNoticeToParent = (
    studentId: string,
    type: 'attendance_alert' | 'fee_reminder' | 'performance_report'
  ) => {
    const student = accessibleStudents.find((s) => s.id === studentId);
    if (!student || (activeRole !== 'staff' && !isDirectorateAdmin)) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/notices/${studentId}/${type}`,
        details: `Blocked unauthorized automated notice (${type}) for student ${studentId}.`,
        status: 'blocked',
      });
      return;
    }

    if (activeDivision === 'teacher' && !isDirectorateAdmin && type === 'fee_reminder') {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'teacher',
        ipAddress: 'client-session',
        targetResource: `/notices/${studentId}/fee_reminder`,
        details: 'Blocked Teacher attempt to trigger a fee reminder notice.',
        status: 'blocked',
      });
      return;
    }

    if (
      activeDivision === 'finance' &&
      !isDirectorateAdmin &&
      (type === 'attendance_alert' || type === 'performance_report')
    ) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'finance',
        ipAddress: 'client-session',
        targetResource: `/notices/${studentId}/${type}`,
        details: `Blocked Finance Officer attempt to trigger academic/attendance notice (${type}).`,
        status: 'blocked',
      });
      return;
    }

    let message = '';
    let category: MessageCategory = 'general';

    if (type === 'attendance_alert') {
      category = 'attendance';
      message = `Dear ${student.guardian.name}, this is an automated attendance notification regarding ${student.firstName} ${student.lastName} (Roll: ${student.rollNumber}). Our records indicate an unexcused absence/tardiness for today (${selectedDate}). Please respond directly to this thread or contact the attendance office with medical or personal justification.`;
    } else if (type === 'fee_reminder') {
      category = 'fees';
      const studentInvoice = accessibleInvoices.find((inv) => inv.studentId === studentId);
      const bal = studentInvoice ? `KSh ${studentInvoice.balance.toLocaleString()}` : 'outstanding fee amount';
      const due = studentInvoice ? studentInvoice.dueDate : 'upcoming deadline';
      message = `Dear ${student.guardian.name}, this is a friendly reminder from ${currentSchool?.name || 'the school'} regarding the pending fee balance of ${bal} for ${student.firstName} ${student.lastName} (Invoice: ${studentInvoice?.invoiceNo || 'Term 2'}). The payment due date is ${due}. Please remit payment via official school payment channels (M-Pesa / Bank) to the Finance & Bursar Department.`;
    } else if (type === 'performance_report') {
      category = 'academic';
      const record = accessibleAcademicRecords.find((r) => r.studentId === studentId);
      const gpa = record ? record.overallGpa.toFixed(2) : '3.8';
      message = `Dear ${student.guardian.name}, the Term 2 academic summary for ${student.firstName} is ready. Current cumulative GPA: ${gpa}. We invite you to view the detailed subject performance and teacher observations in the portal. Please reach out if you would like to schedule a conference with subject teachers.`;
    }

    sendDirectMessage(studentId, message, category, {
      role: 'school_admin',
      name: 'Shule 101 Automated Notification System',
    });
  };

  const login = useCallback((account: UserAccount, selectedSchool?: RegisteredSchool) => {
    const isAdminAccount = Boolean(account.isAdmin && account.role === 'admin');
    const authoritativeSchoolId = isAdminAccount
      ? undefined
      : account.schoolId || selectedSchool?.id || 'sch-01';
    const matchedAuthSchool = authoritativeSchoolId
      ? REGISTERED_SCHOOLS.find((s) => s.id === authoritativeSchoolId)
      : undefined;
    const updatedAccount: UserAccount = isAdminAccount
      ? {
          ...account,
          schoolId: undefined,
          authorizedSchoolIds: [],
          schoolName: 'Institutional Directorate',
        }
      : {
          ...account,
          schoolId: authoritativeSchoolId,
          authorizedSchoolIds: account.authorizedSchoolIds?.length
            ? account.authorizedSchoolIds
            : authoritativeSchoolId
            ? [authoritativeSchoolId]
            : [],
          schoolName: matchedAuthSchool?.name || selectedSchool?.name || account.schoolName,
        };

    if (matchedAuthSchool) {
      setCurrentSchoolState(matchedAuthSchool);
      localStorage.setItem(STORAGE_KEYS.SCHOOL, JSON.stringify(matchedAuthSchool));
    } else if (selectedSchool && isAdminAccount) {
      setCurrentSchoolState(selectedSchool);
      localStorage.setItem(STORAGE_KEYS.SCHOOL, JSON.stringify(selectedSchool));
    }

    if (account.assignedClass) {
      setAssignedClassState(account.assignedClass);
      localStorage.setItem('shule_101_assigned_class_v1', account.assignedClass);
    }

    setCurrentUser(updatedAccount);
    localStorage.setItem(STORAGE_KEYS.AUTH_USER, JSON.stringify(updatedAccount));
    setActiveRoleState(account.role === 'parent' ? 'parent' : 'staff');
    if (account.studentId) {
      setSelectedParentStudentIdState(account.studentId);
    } else if (account.linkedStudentIds?.length) {
      setSelectedParentStudentIdState(account.linkedStudentIds[0]);
    } else {
      setSelectedParentStudentIdState('');
    }
  }, []);

  const logout = useCallback(() => {
    setCurrentUser(null);
    setAdminSession(null);
    removeStoredKey(STORAGE_KEYS.AUTH_USER);
    removeStoredKey(STORAGE_KEYS.ADMIN_SESSION);
    void signOutFirebase().catch((err) => {
      console.warn('Firebase sign-out warning:', err);
    });
  }, []);

  const refreshEmailVerification = useCallback(async (): Promise<boolean> => {
    const verified = await refreshFirebaseEmailVerification();
    if (verified && auth.currentUser) {
      const refreshedAccount = await loadFirebaseUserProfile(auth.currentUser).catch(() => null);
      if (refreshedAccount) {
        setCurrentUser(refreshedAccount);
        writeStoredJson(STORAGE_KEYS.AUTH_USER, refreshedAccount);
        return true;
      }
    }
    setCurrentUser((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, emailVerified: verified };
      writeStoredJson(STORAGE_KEYS.AUTH_USER, updated);
      return updated;
    });
    return verified;
  }, []);

  const [legalConsents, setLegalConsents] = useState<Record<string, LegalConsentRecord>>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.LEGAL_CONSENTS);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        // ignore parse errors
      }
    }
    return {};
  });

  const getConsentKeyForUser = useCallback((user: Pick<UserAccount, 'id' | 'email'> | null): string | null => {
    if (!user) return null;
    const cleanEmail = (user.email || '').trim().toLowerCase();
    return cleanEmail || user.id;
  }, []);

  const currentUserConsent: LegalConsentRecord | null = useMemo(() => {
    if (!currentUser) return null;
    const emailKey = (currentUser.email || '').trim().toLowerCase();
    const record = (emailKey && legalConsents[emailKey]) || legalConsents[currentUser.id] || null;
    if (
      record &&
      record.termsVersion === LEGAL_POLICY_VERSION &&
      record.privacyVersion === LEGAL_POLICY_VERSION &&
      record.agreedTerms &&
      record.agreedPrivacy &&
      record.agreedChildDataProcessing
    ) {
      return record;
    }
    return null;
  }, [currentUser, legalConsents]);

  const hasAcceptedCurrentLegalPolicies = Boolean(currentUserConsent);

  const recordLegalConsentAcceptance = useCallback(
    async (
      channel: LegalAcceptanceChannel = 'portal_gate',
      overrideUser?: UserAccount
    ): Promise<LegalConsentRecord | null> => {
      const targetUser = overrideUser || currentUser;
      if (!targetUser) return null;

      const cleanEmail = (targetUser.email || `${targetUser.id}@shule101.edu`).trim().toLowerCase();
      const ua =
        typeof navigator !== 'undefined' && navigator.userAgent
          ? navigator.userAgent.slice(0, 300)
          : 'Shule101WebClient';

      const isInstitutionalAdmin = Boolean(targetUser.isAdmin || targetUser.role === 'admin');
      const record: LegalConsentRecord = {
        receiptId: `CON-${Date.now().toString(36).toUpperCase()}-${Math.random()
          .toString(36)
          .slice(2, 6)
          .toUpperCase()}`,
        uid: targetUser.id,
        email: cleanEmail,
        displayName: targetUser.name || cleanEmail.split('@')[0],
        role: targetUser.role,
        schoolId: isInstitutionalAdmin
          ? 'institutional'
          : targetUser.schoolId || currentSchool?.id || 'sch-01',
        schoolName: isInstitutionalAdmin
          ? 'Institutional Directorate'
          : targetUser.schoolName || currentSchool?.name || 'Shule 101 Academy',
        termsVersion: LEGAL_POLICY_VERSION,
        privacyVersion: LEGAL_POLICY_VERSION,
        agreedTerms: true,
        agreedPrivacy: true,
        agreedChildDataProcessing: true,
        acceptanceChannel: channel,
        userAgent: ua,
        acceptedAtIso: new Date().toISOString(),
      };

      // Persist in Firestore if Firebase-authenticated
      if (
        targetUser.authProvider === 'firebase_email' ||
        targetUser.authProvider === 'firebase_google'
      ) {
        await recordFirebaseLegalConsent({
          uid: targetUser.id,
          email: cleanEmail,
          role: targetUser.role,
          schoolId: record.schoolId,
          acceptanceChannel: channel,
        });
      }

      setLegalConsents((prev) => {
        const next = {
          ...prev,
          [cleanEmail]: record,
          [targetUser.id]: record,
        };
        writeStoredJson(STORAGE_KEYS.LEGAL_CONSENTS, next);
        return next;
      });

      logSecurityEvent({
        eventType: 'LEGAL_CONSENT_ACCEPTED',
        severity: 'low',
        actorEmail: cleanEmail,
        ipAddress: 'client-session',
        targetResource: `/legal/${LEGAL_POLICY_VERSION}`,
        details: `User ${record.displayName} (${record.role}) accepted Terms & Conditions and Privacy Policy (${LEGAL_POLICY_VERSION}) via ${channel}. Receipt ID: ${record.receiptId}.`,
        status: 'success',
      });

      return record;
    },
    [currentUser, currentSchool, logSecurityEvent]
  );

  // Synchronize Firebase Authentication session, real-time admin revocation watcher, & Firestore legal consent
  useEffect(() => {
    let unsubAdminStatus: (() => void) | null = null;

    const unsubscribe = subscribeToFirebaseAuth((fbUser) => {
      if (unsubAdminStatus) {
        unsubAdminStatus();
        unsubAdminStatus = null;
      }

      if (fbUser) {
        unsubAdminStatus = subscribeToFirebaseAdminStatus(
          fbUser,
          ({ isActiveAdmin, adminLevel, departmentScope, reason }) => {
            if (!isActiveAdmin) {
              const priorSession = adminSessionRef.current;
              removeStoredKey(STORAGE_KEYS.ADMIN_SESSION);
              setAdminSession(null);
              setCurrentUser((prev) => {
                if (prev && (prev.isAdmin || prev.role === 'admin' || prev.staffDivision === 'admin')) {
                  const downgraded: UserAccount = {
                    ...prev,
                    isAdmin: false,
                    role: prev.role === 'parent' ? 'parent' : 'staff',
                    staffDivision: prev.staffDivision === 'admin' ? 'teacher' : prev.staffDivision,
                  };
                  writeStoredJson(STORAGE_KEYS.AUTH_USER, downgraded);
                  return downgraded;
                }
                return prev;
              });
              if (priorSession) {
                logSecurityEvent({
                  eventType: 'ADMIN_SESSION_TERMINATED',
                  severity: 'critical',
                  actorEmail: priorSession.adminEmail || fbUser.email || fbUser.uid,
                  ipAddress: 'client-session',
                  targetResource: `/admins/${fbUser.uid}`,
                  details:
                    reason ||
                    'Active administrator session immediately terminated following privilege revocation.',
                  status: 'blocked',
                });
              }
            } else if (adminLevel) {
              const resolvedScope =
                departmentScope || (adminLevel === 'department_admin' ? 'operations' : 'all');
              const clearanceLabel: AdminSession['clearanceLevel'] =
                adminLevel === 'super_admin'
                  ? 'Super Administrator'
                  : adminLevel === 'system_admin'
                  ? 'System Administrator'
                  : 'Department Administrator';
              setAdminSession((prev) => {
                if (!prev || prev.adminUid !== fbUser.uid) return prev;
                if (
                  prev.adminLevel === adminLevel &&
                  prev.departmentScope === resolvedScope &&
                  prev.clearanceLevel === clearanceLabel
                ) {
                  return prev;
                }
                const synced: AdminSession = {
                  ...prev,
                  adminLevel,
                  departmentScope: resolvedScope,
                  clearanceLevel: clearanceLabel,
                };
                writeStoredJson(STORAGE_KEYS.ADMIN_SESSION, synced);
                return synced;
              });
            }
          }
        );

        loadFirebaseUserProfile(fbUser)
          .then(async (account) => {
            if (!account) return;
            const matchedSchool = account.isAdmin
              ? undefined
              : REGISTERED_SCHOOLS.find((s) => s.id === account.schoolId);
            login(account, matchedSchool);

            // Clear stale adminSession if signed-in Firebase user is not an admin or switched UID
            setAdminSession((prevSession) => {
              if (!account.isAdmin || (prevSession?.adminUid && prevSession.adminUid !== fbUser.uid)) {
                removeStoredKey(STORAGE_KEYS.ADMIN_SESSION);
                return null;
              }
              return prevSession;
            });

            try {
              const fbConsent = await getFirebaseLegalConsent(
                fbUser.uid,
                account.name,
                matchedSchool?.name || account.schoolName
              );
              if (
                fbConsent &&
                fbConsent.termsVersion === LEGAL_POLICY_VERSION &&
                fbConsent.agreedTerms &&
                fbConsent.agreedPrivacy &&
                fbConsent.agreedChildDataProcessing
              ) {
                const key = getConsentKeyForUser(account);
                setLegalConsents((prev) => {
                  const next = {
                    ...prev,
                    ...(key ? { [key]: fbConsent } : {}),
                    [fbUser.uid]: fbConsent,
                  };
                  writeStoredJson(STORAGE_KEYS.LEGAL_CONSENTS, next);
                  return next;
                });
              }
            } catch (consentErr) {
              console.warn('Could not fetch Firestore consent record:', consentErr);
            }
          })
          .catch((err) => {
            console.warn('Could not hydrate Firebase user profile:', err);
          });
      } else {
        setAdminSession(null);
        removeStoredKey(STORAGE_KEYS.ADMIN_SESSION);
        setCurrentUser((prev) => {
          if (prev && (prev.authProvider === 'firebase_email' || prev.authProvider === 'firebase_google')) {
            removeStoredKey(STORAGE_KEYS.AUTH_USER);
            return null;
          }
          return prev;
        });
      }
    });
    return () => {
      if (unsubAdminStatus) {
        unsubAdminStatus();
        unsubAdminStatus = null;
      }
      unsubscribe();
    };
  }, [login, getConsentKeyForUser, logSecurityEvent]);

  const resetToDemoData = () => {
    if (currentUser && !isDirectorateAdmin && (activeRole === 'parent' || activeDivision === 'teacher')) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser.email,
        ipAddress: 'client-session',
        targetResource: '/system/reset-demo',
        details: `Blocked unauthorized demo data reset by ${currentUser.email}.`,
        status: 'blocked',
      });
      return;
    }
    localStorage.clear();
    setStudents(INITIAL_STUDENTS);
    setAcademicRecords(INITIAL_ACADEMIC_RECORDS);
    setAttendance(generateInitialAttendance());
    setInvoices(INITIAL_FEE_INVOICES);
    setThreads(INITIAL_MESSAGE_THREADS);
    setMessages(INITIAL_DIRECT_MESSAGES);
    setAnnouncements(INITIAL_ANNOUNCEMENTS);
    setSubscriptions(INITIAL_SUBSCRIPTIONS);
    setParentStudentMappings(INITIAL_PARENT_STUDENT_MAPPINGS);
    setActiveRoleState('staff');
    setSelectedParentStudentIdState('');
    setAssignedClassState('Grade 10-A');
    setCurrentUser(null);
    setAdminSession(null);
    setLegalConsents({});
  };

  const contextValue = useMemo<SchoolContextType>(
    () => ({
      currentUser,
      login,
      logout,
      refreshEmailVerification,
      currentUserConsent,
      hasAcceptedCurrentLegalPolicies,
      recordLegalConsentAcceptance,
      adminSession,
      verifyAdmin2FA,
      logoutAdminSession,
      auditLogs,
      logSecurityEvent,
      subscriptions,
      updateSchoolSubscription,
      renewSubscription,
      parentStudentMappings,
      addParentStudentMapping,
      deleteParentStudentMapping,
      bulkImportParentStudentMappings,
      toggleParentPortalAccess,
      generateParentAccessCode,
      systemUsers,
      addSystemUser,
      updateSystemUser,
      deleteSystemUser,
      toggleUserLock,
      isDirectorateAdmin,
      authorizedSchoolIds,
      activeDivision,
      setActiveDivision,
      assignedClass,
      setAssignedClass,
      accessibleStudents,
      accessibleAcademicRecords,
      accessibleAttendance,
      accessibleInvoices,
      accessibleThreads,
      accessibleMessages,
      accessibleAnnouncements,
      accessibleParentStudentMappings,
      editStudentFeeBalance,
      updateFeeInvoiceDetails,
      updateFullFeeStatement,
      feeReceiptConfig,
      updateFeeReceiptConfig,
      addCustomReceiptField,
      updateCustomReceiptField,
      deleteCustomReceiptField,
      addStandardFeeItem,
      updateStandardFeeItem,
      deleteStandardFeeItem,
      resetReceiptConfigToDefault,
      cbcReportCardConfig,
      updateCBCReportCardConfig,
      applyCBCPreset,
      resetCBCReportCardConfig,
      addCBCSubject,
      updateCBCSubject,
      deleteCBCSubject,
      toggleCBCCompetency,
      updateCBCCompetency,
      toggleCBCValue,
      updateCBCValue,
      updateCBCPerformanceLevel,
      registeredSchools,
      addRegisteredSchool,
      currentSchool,
      setCurrentSchool,
      emergencyBroadcast,
      setEmergencyBroadcast,
      activeRole,
      setActiveRole,
      selectedParentStudentId,
      setSelectedParentStudentId,
      selectedDate,
      setSelectedDate,
      selectedGrade,
      setSelectedGrade,
      students: accessibleStudents,
      academicRecords: accessibleAcademicRecords,
      attendance: accessibleAttendance,
      invoices: accessibleInvoices,
      threads: accessibleThreads,
      messages: accessibleMessages,
      announcements: accessibleAnnouncements,
      stats,
      addStudent,
      markAttendance,
      updateAttendanceWhereabouts,
      markBulkAttendance,
      updateAcademicGrade,
      recordFeePayment,
      sendDirectMessage,
      markThreadRead,
      createAnnouncement,
      sendAutomatedNoticeToParent,
      resetToDemoData,
      getStudentAttendanceRate,
      getStudentAcademicRecord,
      pullFromCloudflare,
    }),
    [
      currentUser,
      login,
      logout,
      refreshEmailVerification,
      currentUserConsent,
      hasAcceptedCurrentLegalPolicies,
      recordLegalConsentAcceptance,
      adminSession,
      verifyAdmin2FA,
      logoutAdminSession,
      auditLogs,
      logSecurityEvent,
      subscriptions,
      parentStudentMappings,
      systemUsers,
      isDirectorateAdmin,
      authorizedSchoolIds,
      activeDivision,
      assignedClass,
      accessibleStudents,
      accessibleAcademicRecords,
      accessibleAttendance,
      accessibleInvoices,
      accessibleThreads,
      accessibleMessages,
      accessibleAnnouncements,
      accessibleParentStudentMappings,
      feeReceiptConfig,
      cbcReportCardConfig,
      registeredSchools,
      currentSchool,
      emergencyBroadcast,
      activeRole,
      selectedParentStudentId,
      selectedDate,
      selectedGrade,
      stats,
      getStudentAttendanceRate,
      getStudentAcademicRecord,
      pullFromCloudflare,
    ]
  );

  return (
    <SchoolContext.Provider value={contextValue}>
      {children}
    </SchoolContext.Provider>
  );
};

export const useSchool = () => {
  const context = useContext(SchoolContext);
  if (!context) {
    throw new Error('useSchool must be used within a SchoolProvider');
  }
  return context;
};
