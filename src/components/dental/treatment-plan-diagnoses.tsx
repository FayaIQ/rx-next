"use client";

import { useId } from "react";
import { X } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useLocale } from "@/i18n/locale-provider";
import {
  isTreatmentDiagnosis,
  TREATMENT_DIAGNOSIS_GROUPS,
  TREATMENT_DIAGNOSIS_NOTES_LIMIT,
  type TreatmentDiagnosisId,
} from "@/lib/treatment/diagnoses";

export type DiagnosisDraft = { diagnoses: TreatmentDiagnosisId[]; diagnosisNotes: string };

export function TreatmentPlanDiagnosisFields({ value, onChange, disabled }: {
  value: DiagnosisDraft;
  onChange: (value: DiagnosisDraft) => void;
  disabled?: boolean;
}) {
  const { t } = useLocale();
  const id = useId();
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3 rounded-xl border border-teal-200 bg-white p-3">
      <legend className="px-1.5 text-xs font-semibold text-teal-900">{t("dental.diagnoses")}</legend>
      <div className="space-y-1">
        <Label htmlFor={id} className="text-xs">{t("dental.addDiagnosis")}</Label>
        <select
          id={id}
          value=""
          className="min-h-11 w-full rounded-lg border border-rx-border bg-white px-3 text-sm sm:min-h-9"
          onChange={(event) => {
            const diagnosis = event.target.value;
            if (isTreatmentDiagnosis(diagnosis) && !value.diagnoses.includes(diagnosis)) {
              onChange({ ...value, diagnoses: [...value.diagnoses, diagnosis] });
            }
          }}
        >
          <option value="">{t("dental.chooseDiagnosis")}</option>
          {TREATMENT_DIAGNOSIS_GROUPS.map((group) => (
            <optgroup key={group.id} label={t(`dental.diagnosisGroups.${group.id}`)}>
              {group.diagnoses.map((diagnosis) => (
                <option key={diagnosis} value={diagnosis} disabled={value.diagnoses.includes(diagnosis)}>
                  {t(`dental.diagnosisNames.${diagnosis}`)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
      {value.diagnoses.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {value.diagnoses.map((id) => {
            const name = t(`dental.diagnosisNames.${id}`);
            return (
              <li key={id}>
                <button
                  type="button"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-2 text-xs font-medium text-teal-900 hover:bg-teal-100"
                  aria-label={t("dental.removeDiagnosis", { name })}
                  onClick={() => onChange({ ...value, diagnoses: value.diagnoses.filter((diagnosis) => diagnosis !== id) })}
                >
                  {name} <X size={13} aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="space-y-1">
        <Label htmlFor={`${id}-notes`} className="text-xs">{t("dental.diagnosisNotes")}</Label>
        <Textarea
          id={`${id}-notes`}
          rows={2}
          maxLength={TREATMENT_DIAGNOSIS_NOTES_LIMIT}
          placeholder={t("dental.diagnosisNotesPlaceholder")}
          value={value.diagnosisNotes}
          onChange={(event) => onChange({ ...value, diagnosisNotes: event.target.value })}
        />
      </div>
    </fieldset>
  );
}

export function TreatmentPlanDiagnosisSummary({ diagnoses, diagnosisNotes }: {
  diagnoses?: readonly TreatmentDiagnosisId[];
  diagnosisNotes?: string | null;
}) {
  const { t } = useLocale();
  if (!diagnoses?.length && !diagnosisNotes) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold text-teal-900">{t("dental.diagnoses")}</p>
      {diagnoses?.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {diagnoses.map((diagnosis) => <li key={diagnosis} className="rounded-md bg-teal-50 px-2 py-1 text-xs font-medium text-teal-900">{t(`dental.diagnosisNames.${diagnosis}`)}</li>)}
        </ul>
      ) : null}
      {diagnosisNotes ? <p className="whitespace-pre-wrap break-words text-xs text-slate-700">{diagnosisNotes}</p> : null}
    </div>
  );
}
