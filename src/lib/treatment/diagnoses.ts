export const TREATMENT_DIAGNOSIS_GROUPS = [
  { id: "periodontal", diagnoses: ["gingivitis", "periodontitis", "gingivalRecession", "periImplantMucositis", "periImplantitis"] },
  { id: "bone", diagnoses: ["alveolarBoneLoss", "jawBoneLesion", "jawCyst", "jawOsteomyelitis", "jawOsteonecrosis"] },
  { id: "oralLesions", diagnoses: ["oralUlcer", "suspectedOralLesion", "benignOralTumor", "malignantOralTumor"] },
  { id: "other", diagnoses: ["dentalCaries", "pulpitis", "apicalPeriodontitis", "other"] },
] as const;

export type TreatmentDiagnosisId = (typeof TREATMENT_DIAGNOSIS_GROUPS)[number]["diagnoses"][number];

export const TREATMENT_DIAGNOSIS_IDS = TREATMENT_DIAGNOSIS_GROUPS.flatMap<TreatmentDiagnosisId>((group) => group.diagnoses);
export const TREATMENT_DIAGNOSIS_NOTES_LIMIT = 2000;

export function isTreatmentDiagnosis(value: unknown): value is TreatmentDiagnosisId {
  return typeof value === "string" && TREATMENT_DIAGNOSIS_IDS.some((id) => id === value);
}
