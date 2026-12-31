import { prisma } from "@/lib/prisma";
import { buildVisitStatsMap, formatAge } from "@/lib/patient-utils";
import { fromDbId, toDbId } from "@/lib/bigint";
import { serializePatientFieldValues } from "@/lib/patient-field-value-service";

export type PatientVisitStats = {
  visitCount: number;
  lastVisit: string | null;
};

export async function fetchVisitStatsMap(
  patientIds: bigint[]
): Promise<Map<string, PatientVisitStats>> {
  const result = new Map<string, PatientVisitStats>();
  // Release raw visit histories between batches during full clinic sync.
  const batchSize = 500;
  for (let offset = 0; offset < patientIds.length; offset += batchSize) {
    const where = { patientId: { in: patientIds.slice(offset, offset + batchSize) } };
    const [rows, visits] = await Promise.all([
      prisma.prescription.findMany({ where, select: { patientId: true, prescriptionDate: true } }),
      prisma.patientVisit.findMany({ where, select: { patientId: true, visitDate: true } }),
    ]);
    for (const [key, stats] of buildVisitStatsMap(rows, visits)) result.set(key, stats);
  }
  return result;
}

export async function getPatientVisitStats(patientDbId: bigint | number): Promise<PatientVisitStats> {
  const id = typeof patientDbId === "bigint" ? patientDbId : toDbId(patientDbId);
  return (await fetchVisitStatsMap([id])).get(id.toString()) ?? { visitCount: 0, lastVisit: null };
}

export function serializePatientLight(
  patient: {
    id: bigint | number;
    name: string;
    gender: string;
    birthdate: Date | null;
    diagnosis: string | null;
    phone: string | null;
    allergies?: string | null;
    currentMedications?: string | null;
    portalInstructions?: string | null;
    doctorId: bigint | number;
    createdAt: Date | null;
    updatedAt: Date | null;
  },
  fieldValues?: Array<{
    patientFieldId: bigint | number;
    value: string | null;
  }>,
  visitStats?: PatientVisitStats
) {
  return {
    id: fromDbId(patient.id),
    name: patient.name,
    gender: patient.gender as "male" | "female" | "unknown",
    birthdate: patient.birthdate?.toISOString() ?? null,
    diagnosis: patient.diagnosis,
    phone: patient.phone,
    allergies: (patient as { allergies?: string | null }).allergies ?? null,
    currentMedications:
      (patient as { currentMedications?: string | null }).currentMedications ??
      null,
    portalInstructions:
      (patient as { portalInstructions?: string | null }).portalInstructions ??
      null,
    doctorId: fromDbId(patient.doctorId),
    age: formatAge(patient.birthdate),
    visitCount: visitStats?.visitCount ?? 0,
    lastVisit: visitStats?.lastVisit ?? null,
    createdAt: patient.createdAt?.toISOString() ?? null,
    updatedAt: patient.updatedAt?.toISOString() ?? null,
    fieldValues: fieldValues ? serializePatientFieldValues(fieldValues) : [],
  };
}

export async function serializePatient(
  patient: {
    id: bigint | number;
    name: string;
    gender: string;
    birthdate: Date | null;
    diagnosis: string | null;
    phone: string | null;
    allergies?: string | null;
    currentMedications?: string | null;
    portalInstructions?: string | null;
    doctorId: bigint | number;
    createdAt: Date | null;
    updatedAt: Date | null;
    fieldValues?: Array<{
      patientFieldId: bigint | number;
      value: string | null;
    }>;
  },
  visitStats?: PatientVisitStats
) {
  const patientDbId =
    typeof patient.id === "bigint" ? patient.id : toDbId(patient.id);
  const stats = visitStats ?? (await getPatientVisitStats(patientDbId));

  return {
    id: fromDbId(patient.id),
    name: patient.name,
    gender: patient.gender as "male" | "female" | "unknown",
    birthdate: patient.birthdate?.toISOString() ?? null,
    diagnosis: patient.diagnosis,
    phone: patient.phone,
    allergies: (patient as { allergies?: string | null }).allergies ?? null,
    currentMedications:
      (patient as { currentMedications?: string | null }).currentMedications ??
      null,
    portalInstructions:
      (patient as { portalInstructions?: string | null }).portalInstructions ??
      null,
    doctorId: fromDbId(patient.doctorId),
    age: formatAge(patient.birthdate),
    visitCount: stats.visitCount,
    lastVisit: stats.lastVisit,
    createdAt: patient.createdAt?.toISOString() ?? null,
    updatedAt: patient.updatedAt?.toISOString() ?? null,
    fieldValues: patient.fieldValues
      ? serializePatientFieldValues(patient.fieldValues)
      : [],
  };
}
