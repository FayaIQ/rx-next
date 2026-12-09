import { isTreatmentDiagnosis, type TreatmentDiagnosisId } from "@/lib/treatment/diagnoses";

// These IDs match the selectable anatomy meshes in the BodyParts3D asset.
export const DENTAL_TISSUE_REGIONS = [
  "upper-gum",
  "lower-gum",
  "right-maxilla",
  "left-maxilla",
  "mandible",
] as const;

export type DentalTissueRegion = (typeof DENTAL_TISSUE_REGIONS)[number];
export type DentalTissueFinding = {
  region: DentalTissueRegion;
  diagnoses: TreatmentDiagnosisId[];
  notes: string | null;
};

export function isDentalTissueRegion(value: string): value is DentalTissueRegion {
  return DENTAL_TISSUE_REGIONS.some((region) => region === value);
}

export function mergeDentalTissueFindings(
  existing: readonly DentalTissueFinding[],
  updates: readonly DentalTissueFinding[],
): DentalTissueFinding[] {
  const findings = new Map(existing.map((finding) => [finding.region, finding]));
  for (const update of updates) {
    if (update.diagnoses.length || update.notes) findings.set(update.region, update);
    else findings.delete(update.region);
  }
  return [...findings.values()];
}

export function serializeDentalTissueFinding(row: {
  region: string;
  diagnoses: string[];
  notes: string | null;
}): DentalTissueFinding[] {
  if (!isDentalTissueRegion(row.region)) return [];
  return [{ region: row.region, diagnoses: row.diagnoses.filter(isTreatmentDiagnosis), notes: row.notes }];
}
