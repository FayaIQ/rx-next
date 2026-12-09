"use client";

import { createContext, useContext, useMemo } from "react";
import {
  CLINIC_FEATURE_KEYS,
  defaultClinicFeatureEnabled,
  isClinicFeatureEffectivelyEnabled,
  type ClinicFeatureKey,
} from "@/lib/clinic-features-shared";

export type ClinicFeatureState = {
  key: ClinicFeatureKey;
  label: string;
  description: string;
  enabled: boolean;
  navHref: string | null;
};

const ClinicFeaturesContext = createContext<{
  features: ClinicFeatureState[];
  enabledMap: Record<ClinicFeatureKey, boolean>;
}>({
  features: [],
  enabledMap: Object.fromEntries(
    CLINIC_FEATURE_KEYS.map((key) => [key, defaultClinicFeatureEnabled(key)])
  ) as Record<ClinicFeatureKey, boolean>,
});

export function ClinicFeaturesProvider({
  features,
  children,
}: {
  features: ClinicFeatureState[];
  children: React.ReactNode;
}) {
  const value = useMemo(() => {
    const rawEnabledMap = Object.fromEntries(
      CLINIC_FEATURE_KEYS.map((key) => {
        const row = features.find((f) => f.key === key);
        return [key, row?.enabled ?? defaultClinicFeatureEnabled(key)];
      })
    ) as Record<ClinicFeatureKey, boolean>;
    const enabledMap = Object.fromEntries(
      CLINIC_FEATURE_KEYS.map((key) => [
        key,
        isClinicFeatureEffectivelyEnabled(rawEnabledMap, key),
      ])
    ) as Record<ClinicFeatureKey, boolean>;
    return { features, enabledMap };
  }, [features]);

  return (
    <ClinicFeaturesContext.Provider value={value}>
      {children}
    </ClinicFeaturesContext.Provider>
  );
}

export function useClinicFeatures() {
  return useContext(ClinicFeaturesContext);
}

export function useClinicFeatureEnabled(key: ClinicFeatureKey) {
  const { enabledMap } = useClinicFeatures();
  return enabledMap[key];
}
