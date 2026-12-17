import { Student, StudentAcademicRecord } from '../types';
import { getTeacherForGradeAndSection } from './teacherAssignment';

export const STORAGE_KEYS = {
  STUDENTS: 'edupulse_students_v1',
  ACADEMICS: 'edupulse_academics_v1',
  ATTENDANCE: 'edupulse_attendance_v1',
  INVOICES: 'edupulse_invoices_v1',
  THREADS: 'edupulse_threads_v1',
  MESSAGES: 'edupulse_messages_v1',
  ANNOUNCEMENTS: 'edupulse_announcements_v1',
  ROLE: 'edupulse_role_v1',
  PARENT_STUDENT: 'edupulse_parent_student_v1',
  AUTH_USER: 'shule_101_auth_user_v1',
  SCHOOL: 'shule_101_active_school_v1',
  ADMIN_SESSION: 'shule_101_admin_session_v1',
  AUDIT_LOGS: 'shule_101_audit_logs_v1',
  SYSTEM_USERS: 'shule_101_system_users_v1',
  REGISTERED_SCHOOLS: 'shule_101_registered_schools_v1',
  SUBSCRIPTIONS: 'shule_101_subscriptions_v1',
  PARENT_STUDENT_MAPPINGS: 'shule_101_parent_student_mappings_v1',
  EMERGENCY: 'shule_101_emergency_broadcast_v1',
  RECEIPT_CONFIG: 'shule_101_receipt_config_v1',
  CBC_REPORT_CARD_CONFIG: 'shule_101_cbc_report_config_v1',
  LEGAL_CONSENTS: 'shule_101_legal_consents_v1',
  ASSIGNED_CLASS: 'shule_101_assigned_class_v1',
} as const;

export function readStoredJson<T>(
  key: string,
  fallback: T,
  transform?: (parsed: unknown) => T | null
): T {
  try {
    const saved = localStorage.getItem(key);
    if (!saved) return fallback;
    const parsed = JSON.parse(saved) as unknown;
    if (transform) {
      const normalized = transform(parsed);
      return normalized !== null ? normalized : fallback;
    }
    return parsed as T;
  } catch {
    return fallback;
  }
}

export function writeStoredJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-browsing errors cleanly
  }
}

export function removeStoredKey(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore private-browsing errors cleanly
  }
}

export function normalizeArrayWithSchoolId<T extends { schoolId?: string }>(
  parsed: unknown
): T[] | null {
  if (!Array.isArray(parsed)) return null;
  return parsed.map((item) => ({
    ...(item as T),
    schoolId: (item as T)?.schoolId || 'sch-01',
  }));
}

export function computeLetterGradeAndGpa(totalScore: number): {
  letterGrade: 'A+' | 'A' | 'B+' | 'B' | 'C+' | 'C' | 'D' | 'F';
  gpaPoint: number;
} {
  if (totalScore >= 93) return { letterGrade: 'A+', gpaPoint: 4.0 };
  if (totalScore >= 87) return { letterGrade: 'A', gpaPoint: 3.8 };
  if (totalScore >= 82) return { letterGrade: 'B+', gpaPoint: 3.4 };
  if (totalScore >= 77) return { letterGrade: 'B', gpaPoint: 3.0 };
  if (totalScore >= 72) return { letterGrade: 'C+', gpaPoint: 2.7 };
  if (totalScore >= 65) return { letterGrade: 'C', gpaPoint: 2.3 };
  if (totalScore >= 55) return { letterGrade: 'D', gpaPoint: 1.7 };
  return { letterGrade: 'F', gpaPoint: 0.0 };
}

export function buildBaselineAcademicRecord(student: Student): StudentAcademicRecord {
  const teacher = student.assignedTeacher || getTeacherForGradeAndSection(student.grade, student.section);
  return {
    schoolId: student.schoolId || 'sch-01',
    studentId: student.id,
    term: 'Term 2',
    academicYear: '2025/2026',
    overallGpa: 3.55,
    rank: 6,
    totalStudentsInClass: 28,
    attendancePercentage: 95.0,
    attendanceDaysPresent: 57,
    attendanceTotalDays: 60,
    conductRemarks: `${student.firstName} demonstrates steady engagement, courteous teamwork, and consistent progress across Term 2 strands.`,
    principalRemarks: 'Satisfactory academic progression recorded. Promoted to continue term coursework.',
    subjects: [
      {
        subjectId: 'sub-math',
        subjectName: 'Mathematics',
        teacherName: teacher.name,
        credits: 4,
        scores: { test1: 17, test2: 17, midterm: 25, finalExam: 25, assignment: 9 },
        totalScore: 83,
        letterGrade: 'B+',
        gpaPoint: 3.4,
        remarks: 'Steady problem-solving progress in core mathematical strands.',
      },
      {
        subjectId: 'sub-sci',
        subjectName: 'Integrated Science',
        teacherName: teacher.name,
        credits: 4,
        scores: { test1: 18, test2: 17, midterm: 25, finalExam: 26, assignment: 9 },
        totalScore: 85,
        letterGrade: 'B+',
        gpaPoint: 3.5,
        remarks: 'Active participation in laboratory investigations and practicals.',
      },
      {
        subjectId: 'sub-eng',
        subjectName: 'English & Literature',
        teacherName: 'Ms. Rebecca Sterling',
        credits: 3,
        scores: { test1: 18, test2: 18, midterm: 26, finalExam: 26, assignment: 9 },
        totalScore: 87,
        letterGrade: 'A',
        gpaPoint: 3.8,
        remarks: 'Articulate reading comprehension and structured written expression.',
      },
      {
        subjectId: 'sub-cs',
        subjectName: 'Digital Literacy & Studies',
        teacherName: 'Mr. Alex Zhou',
        credits: 3,
        scores: { test1: 17, test2: 18, midterm: 25, finalExam: 26, assignment: 9 },
        totalScore: 85,
        letterGrade: 'B+',
        gpaPoint: 3.5,
        remarks: 'Good applied competencies in digital coursework.',
      },
    ],
  };
}
