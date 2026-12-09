"use client";

import { useLocale } from "@/i18n/locale-provider";
import { Button } from "@/components/ui/button";
import { TreatmentPlanDiagnosisFields } from "@/components/dental/treatment-plan-diagnoses";
import type { DentalTissueFinding, DentalTissueRegion } from "@/lib/dental/tissue-regions";

type Props = {
  region: DentalTissueRegion;
  finding?: DentalTissueFinding;
  saving: boolean;
  dirty: boolean;
  onChange: (finding: DentalTissueFinding) => void;
  onSave: () => void;
};

export function TissueDiagnosisPanel({ region, finding, saving, dirty, onChange, onSave }: Props) {
  const { t } = useLocale();
  return (
    <section className="space-y-3" aria-label={t(`dental.tissues.region.${region}`)}>
      <TreatmentPlanDiagnosisFields
        value={{ diagnoses: finding?.diagnoses ?? [], diagnosisNotes: finding?.notes ?? "" }}
        disabled={saving}
        onChange={(draft) => onChange({ region, diagnoses: draft.diagnoses, notes: draft.diagnosisNotes || null })}
      />
      <Button type="button" size="sm" className="min-h-11" disabled={saving || !dirty} onClick={onSave}>
        {t(saving ? "common.saving" : "dental.tissues.save")}
      </Button>
    </section>
  );
}
