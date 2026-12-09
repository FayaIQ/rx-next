"use client";

import { FinancesPage } from "@/components/finances/finances-page";
import { useLocale } from "@/i18n/locale-provider";
import { useClinicFeatureEnabled } from "@/components/clinic/clinic-features-provider";
import { redirect } from "next/navigation";

export default function SecretaryFinancesPage() {
  const { t } = useLocale();
  if (!useClinicFeatureEnabled("finances")) redirect("/secretary/desk");
  return (
    <FinancesPage
      title={t("secretary.clinicFinances")}
      subtitle={t("secretary.clinicFinancesSubtitle")}
    />
  );
}
