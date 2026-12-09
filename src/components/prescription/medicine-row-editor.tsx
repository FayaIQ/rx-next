"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Trash2 } from "lucide-react";
import { rxApi, type MedicinePresetDto } from "@/lib/api/rx-client";
import {
  getMedicineFieldOptions,
  type MedicineFillField,
} from "@/lib/medicine-preset-utils";
import {
  filterMedicineGroups,
  groupMedicinesByName,
  medicineGroupKey,
  type MedicineGroup,
} from "@/lib/medicine-utils";
import { cn } from "@/lib/utils";
import { useLocale } from "@/i18n/locale-provider";

export type MedicineRowData = {
  id?: number;
  key: string;
  name: string;
  type: string;
  dosage: string;
  quantity: string;
  period: string;
  timeOfUse: string;
};

type Props = {
  row: MedicineRowData;
  rowKey: string;
  groups: MedicineGroup[];
  presets: MedicinePresetDto[];
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  onChange: (row: MedicineRowData) => void;
  onRemove: () => void;
  canRemove: boolean;
  compact?: boolean;
  /** Inline row on prescription mockup — same logic, minimal chrome */
  mockup?: boolean;
  isLastRow?: boolean;
  onAddRow?: () => void;
};

const USAGE_FIELDS = [
  ["type", "composer.medType"],
  ["dosage", "composer.medDosage"],
  ["quantity", "composer.medQuantity"],
  ["period", "composer.medPeriod"],
  ["timeOfUse", "composer.medTimeOfUse"],
] as const;

function emptyUsageFields() {
  return {
    type: "",
    dosage: "",
    quantity: "",
    period: "",
    timeOfUse: "",
  };
}

function handleOptionListKeyDown(
  e: React.KeyboardEvent,
  optionCount: number,
  highlight: number,
  setHighlight: React.Dispatch<React.SetStateAction<number>>,
  onPick: (index: number) => void,
  onEnterWithoutPick?: () => void
) {
  if (optionCount === 0) return false;

  if (e.key === "ArrowDown") {
    e.preventDefault();
    const next = highlight < 0 ? 0 : Math.min(highlight + 1, optionCount - 1);
    setHighlight(next);
    return true;
  }

  if (e.key === "ArrowUp") {
    e.preventDefault();
    const next =
      highlight < 0 ? optionCount - 1 : Math.max(highlight - 1, 0);
    setHighlight(next);
    return true;
  }

  if (e.key === "Enter" && highlight >= 0) {
    e.preventDefault();
    onPick(highlight);
    return true;
  }

  if (e.key === "Tab" && !e.shiftKey && highlight >= 0) {
    e.preventDefault();
    onPick(highlight);
    return true;
  }

  if (e.key === "Enter" && highlight < 0 && onEnterWithoutPick) {
    e.preventDefault();
    onEnterWithoutPick();
    return true;
  }

  if (e.key === "Escape") {
    e.preventDefault();
    setHighlight(-1);
    return true;
  }

  return false;
}

export function MedicineRowEditor({
  row,
  rowKey,
  groups,
  presets,
  isOpen,
  onOpen,
  onClose,
  onChange,
  onRemove,
  canRemove,
  compact = false,
  mockup = false,
  isLastRow = false,
  onAddRow,
}: Props) {
  const { t } = useLocale();
  const latestRow = useRef(row);
  useEffect(() => { latestRow.current = row; }, [row]);
  const [focusedField, setFocusedField] = useState<MedicineFillField | null>(
    null
  );
  const [nameHighlight, setNameHighlight] = useState(-1);
  const [usageHighlight, setUsageHighlight] = useState(-1);
  const [selectedGroup, setSelectedGroup] = useState<MedicineGroup | null>(null);
  const [search, setSearch] = useState("");
  const term = row.name.trim();

  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(() => setSearch(term), 250);
    return () => clearTimeout(timer);
  }, [isOpen, term]);

  const { data: remoteMatches } = useQuery({
    queryKey: ["medicines", "name-suggestions", search],
    queryFn: () => rxApi.medicines.list({ q: search, pageSize: 30 }),
    enabled: isOpen && search === term && search.length >= 2,
    retry: false,
  });

  const suggestions = useMemo(() => {
    if (!isOpen) return [];
    const localMatches = filterMedicineGroups(groups, term);
    if (search !== term || !remoteMatches?.medicines.length) return localMatches;
    const variants = localMatches.flatMap((group) => group.variants);
    return filterMedicineGroups(groupMedicinesByName([...variants, ...remoteMatches.medicines]), term);
  }, [isOpen, groups, term, search, remoteMatches]);

  const usageGroups = useMemo(() => {
    if (!selectedGroup || selectedGroup.key !== medicineGroupKey(row.name)) return groups;
    return [selectedGroup, ...groups.filter((group) => group.key !== selectedGroup.key)];
  }, [groups, row.name, selectedGroup]);

  useEffect(() => {
    if (nameHighlight < 0) return;
    document
      .getElementById(`${rowKey}-name-suggestion-${nameHighlight}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [nameHighlight, rowKey]);

  useEffect(() => {
    if (nameHighlight >= suggestions.length) {
      setNameHighlight(suggestions.length > 0 ? suggestions.length - 1 : -1);
    }
  }, [suggestions.length, nameHighlight]);

  const fieldOptions = useMemo(() => {
    const map = new Map<MedicineFillField, ReturnType<typeof getMedicineFieldOptions>>();
    for (const [field] of USAGE_FIELDS) {
      map.set(field, getMedicineFieldOptions(field, row, usageGroups, presets));
    }
    return map;
  }, [row, usageGroups, presets]);

  function selectGroup(selected: MedicineGroup) {
    setSelectedGroup(selected);
    onClose();
    onChange({
      ...row,
      name: selected.name,
      ...emptyUsageFields(),
    });
  }

  function commitName() {
    // Suggestions require an explicit selection. Blurring must preserve the typed drug name.
    onClose();
  }

  function autoFillSingleOption(field: MedicineFillField) {
    // The blur timer may run after another field was edited; never write its old row snapshot.
    const current = latestRow.current;
    if (current[field].trim()) return;
    const options = getMedicineFieldOptions(field, current, usageGroups, presets);
    if (options.length === 1) onChange({ ...current, [field]: options[0]!.value });
  }

  function handleLastFieldAdvance() {
    if (!isLastRow || !onAddRow) return false;
    onAddRow();
    return true;
  }

  function renderUsageField(field: MedicineFillField, label: string) {
    const options = fieldOptions.get(field) ?? [];
    const showDropdown = focusedField === field && options.length > 0;
    const activeHighlight = focusedField === field ? usageHighlight : -1;

    return (
      <div
        key={field}
        className={
          mockup
            ? "min-w-0"
            : compact
              ? "min-w-0 space-y-0.5"
              : "min-w-0 space-y-1"
        }
      >
        {!mockup && (
          <Label
            className={cn(compact ? "rx-label" : undefined, "whitespace-nowrap")}
          >
            {label}
          </Label>
        )}
        <div className="relative">
          <Input
            fieldSize={mockup || compact ? "compact" : "default"}
            className={mockup ? "h-6 text-xs" : undefined}
            value={row[field]}
            autoComplete="off"
            aria-label={mockup ? label : undefined}
            aria-expanded={showDropdown}
            aria-autocomplete="list"
            placeholder={mockup ? label.split(" ")[0] : undefined}
            data-rx-medicine-row={rowKey}
            data-rx-medicine-field={field}
            onFocus={() => {
              setFocusedField(field);
              setUsageHighlight(-1);
            }}
            onBlur={() => {
              setTimeout(() => {
                setFocusedField((current) =>
                  current === field ? null : current
                );
                setUsageHighlight(-1);
                autoFillSingleOption(field);
              }, 200);
            }}
            onChange={(e) => {
              setUsageHighlight(-1);
              onChange({ ...row, [field]: e.target.value });
            }}
            onKeyDown={(e) => {
              const isLastField = field === "timeOfUse";
              if (
                handleOptionListKeyDown(
                  e,
                  options.length,
                  activeHighlight,
                  setUsageHighlight,
                  (index) => {
                    const option = options[index];
                    if (!option) return;
                    onChange({ ...row, [field]: option.value });
                    setFocusedField(null);
                    setUsageHighlight(-1);
                  },
                  isLastField ? handleLastFieldAdvance : undefined
                )
              ) {
                return;
              }
              if (
                isLastField &&
                (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) &&
                handleLastFieldAdvance()
              ) {
                e.preventDefault();
              }
            }}
          />
          {showDropdown && (
            <ul
              role="listbox"
              className={
                mockup
                  ? "absolute z-[80] mt-0.5 max-h-40 w-full min-w-[8rem] overflow-y-auto rounded-md border border-rx-form-border bg-rx-surface text-xs shadow-lg"
                  : "absolute z-30 mt-1 max-h-52 w-full overflow-y-auto rounded-md border border-rx-form-border bg-rx-surface shadow-md"
              }
            >
              {options.map((option, index) => (
                <li
                  key={option.value}
                  role="option"
                  aria-selected={index === activeHighlight}
                >
                  <button
                    type="button"
                    tabIndex={-1}
                    className={cn(
                      mockup
                        ? "w-full px-2 py-1.5 text-right hover:bg-rx-bg-subtle"
                        : "rx-list-item",
                      index === activeHighlight &&
                        "bg-rx-primary/15 font-semibold text-rx-primary ring-1 ring-inset ring-rx-primary/25"
                    )}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setUsageHighlight(index)}
                    onClick={() => {
                      onChange({ ...row, [field]: option.value });
                      setFocusedField(null);
                      setUsageHighlight(-1);
                    }}
                  >
                    <span>{option.value}</span>
                    {option.usageCount > 1 && (
                      <span className="mr-2 text-xs text-rx-muted">
                        ({option.usageCount}×)
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  }

  const nameInput = (
    <div
      className={cn(
        "relative min-w-0",
        mockup
          ? ""
          : compact
            ? "space-y-0.5 lg:col-span-2"
            : "space-y-1 sm:col-span-2 xl:col-span-1"
      )}
    >
      {!mockup && (
        <Label
          className={cn(compact ? "rx-label" : undefined, "whitespace-nowrap")}
        >
          {t("composer.medName")}
        </Label>
      )}
      <Input
        fieldSize={mockup || compact ? "compact" : "default"}
        className={mockup ? "h-6 text-xs" : undefined}
        value={row.name}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        name={`rx-medicine-${rowKey}`}
        id={`rx-medicine-${rowKey}`}
        data-rx-medicine-row={rowKey}
        data-rx-medicine-field="name"
        role="combobox"
        aria-expanded={isOpen && suggestions.length > 0}
        aria-autocomplete="list"
        aria-label={mockup ? t("composer.medNameAria") : undefined}
        aria-activedescendant={
          nameHighlight >= 0
            ? `${rowKey}-name-suggestion-${nameHighlight}`
            : undefined
        }
        onFocus={() => {
          onOpen();
          setNameHighlight(-1);
        }}
        onClick={onOpen}
        onBlur={() => {
          setTimeout(() => {
            setNameHighlight(-1);
            commitName();
          }, 200);
        }}
        onChange={(e) => {
          setNameHighlight(-1);
          onChange({
            ...row,
            name: e.target.value,
            ...emptyUsageFields(),
          });
        }}
        onKeyDown={(e) => {
          if (
            handleOptionListKeyDown(
              e,
              suggestions.length,
              nameHighlight,
              setNameHighlight,
              (index) => {
                const selected = suggestions[index];
                if (selected) selectGroup(selected);
              },
              commitName
            )
          ) {
            return;
          }
        }}
      />
      {isOpen && suggestions.length > 0 && (
        <ul
          role="listbox"
          className={
            mockup
              ? "absolute z-[80] mt-0.5 max-h-40 w-[min(100%,14rem)] overflow-y-auto rounded-md border border-rx-form-border bg-rx-surface text-xs shadow-lg"
              : "absolute z-30 mt-1 max-h-52 w-full overflow-y-auto rounded-md border border-rx-form-border bg-rx-surface shadow-md"
          }
        >
          {suggestions.map((g, index) => (
            <li
              key={g.key}
              id={`${rowKey}-name-suggestion-${index}`}
              role="option"
              aria-selected={index === nameHighlight}
            >
              <button
                type="button"
                tabIndex={-1}
                className={cn(
                  mockup
                    ? "w-full px-2 py-1.5 text-right hover:bg-rx-bg-subtle"
                    : "rx-list-item",
                  index === nameHighlight &&
                    "bg-rx-primary/15 font-semibold text-rx-primary ring-1 ring-inset ring-rx-primary/25"
                )}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setNameHighlight(index)}
                onClick={() => selectGroup(g)}
              >
                <span className="font-medium">{g.name}</span>
                {g.variants.length > 1 && (
                  <span className="mr-2 text-xs text-rx-muted">
                    ({t("composer.typesCount", { count: g.variants.length })})
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  const removeButton = canRemove ? (
    <div
      className={cn(
        "flex",
        mockup
          ? "items-center justify-center"
          : compact
            ? "items-end"
            : "items-end justify-end sm:col-span-2 xl:col-span-1"
      )}
    >
      <Button
        variant="ghost"
        size="icon"
        className={mockup ? "size-6" : compact ? "size-8" : undefined}
        tabIndex={-1}
        onClick={onRemove}
      >
        <Trash2 size={mockup ? 12 : 16} className="text-rx-danger" />
      </Button>
    </div>
  ) : null;

  if (mockup) {
    return (
      <div className="space-y-0.5">
        <div className="grid grid-cols-[minmax(0,1.5fr)_repeat(5,minmax(0,0.75fr))_auto] items-center gap-0.5">
          {nameInput}
          {USAGE_FIELDS.map(([field, labelKey]) =>
            renderUsageField(field, t(labelKey))
          )}
          {removeButton}
        </div>
      </div>
    );
  }

  return (
    <div className={compact ? "space-y-1" : "space-y-2"}>
      <div
        className={
          compact
            ? "grid gap-2 lg:grid-cols-7"
            : "grid gap-3 rounded-xl border border-rx-border bg-rx-surface p-3 shadow-sm sm:grid-cols-2 xl:grid-cols-[minmax(10.5rem,1.8fr)_repeat(4,minmax(4.5rem,0.75fr))_minmax(6.5rem,1fr)_2.5rem] xl:items-end"
        }
      >
        {nameInput}
        {USAGE_FIELDS.map(([field, labelKey]) =>
          renderUsageField(field, t(labelKey))
        )}
        {removeButton}
      </div>
    </div>
  );
}
