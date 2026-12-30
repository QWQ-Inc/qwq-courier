"use client";

import { useState } from "react";
import { Plus, Pencil, Trash2, FileText } from "lucide-react";
import { useI18n } from "../i18n-provider";
import { METHOD_KEYS, type MethodKey } from "@/lib/constants";
import { TemplateDialog, type GroupOpt, type TemplateEdit } from "./template-dialog";
import { deleteTemplateAction, setTemplateEnabledAction } from "@/lib/actions/templates";
import { extractTemplateVars } from "@/lib/template-vars";
import {
  NewFolderButton,
  FolderHeader,
  MoveToFolderSelect,
  groupByFolder,
  type FolderDTO,
} from "@/components/folders/folders-ui";
import { SegmentedControl } from "../ui/segmented";
import { SectionHead } from "../ui/section-head";
import { EmptyState } from "../ui/empty-state";
import { TableCard, Th, Tr, Td } from "../ui/table";
import { Switch } from "../ui/switch";
import { btnCls, iconBtnCls } from "../ui/button";
import { MethodMark } from "../method-mark";

export type TemplateDTO = TemplateEdit & {
  groupName: string | null;
  enabled: boolean;
  folderId?: string | null;
};

function varsOf(tpl: TemplateDTO): string[] {
  try {
    const v = JSON.parse(tpl.variables || "[]") as string[];
    if (Array.isArray(v) && v.length > 0) return v;
  } catch {
    /* 忽略 */
  }
  return extractTemplateVars(tpl.content || "");
}

export function TemplatesView({
  templates,
  groups,
  allowedMethods,
  folders,
}: {
  templates: TemplateDTO[];
  groups: GroupOpt[];
  allowedMethods: string[] | null;
  folders: FolderDTO[];
}) {
  const { dict } = useI18n();
  const t = dict.templates;
  const methodKeys = allowedMethods
    ? METHOD_KEYS.filter((m) => allowedMethods.includes(m))
    : METHOD_KEYS;
  const defaultMethod: MethodKey = methodKeys[0] ?? "EMAIL";
  const [activeMethod, setActiveMethod] = useState<MethodKey | "ALL">("ALL");
  const [dialog, setDialog] = useState<{ open: boolean; edit?: TemplateDTO; method: MethodKey }>({
    open: false,
    method: "EMAIL",
  });

  const filtered = activeMethod === "ALL" ? templates : templates.filter((x) => x.method === activeMethod);
  const countOf = (m: MethodKey) => templates.filter((x) => x.method === m).length;
  const openNew = () =>
    setDialog({ open: true, method: activeMethod === "ALL" ? defaultMethod : activeMethod });

  return (
    <div>
      <SegmentedControl
        value={activeMethod}
        onChange={setActiveMethod}
        ariaLabel={t.method}
        className="mb-5"
        options={[
          { value: "ALL" as const, label: dict.channels.filterAll },
          ...methodKeys.map((m) => ({
            value: m,
            label: (
              <>
                {dict.methods[m]}
                {countOf(m) > 0 && <span className="text-[11px] text-slate-400">{countOf(m)}</span>}
              </>
            ),
          })),
        ]}
      />

      <SectionHead title={t.listTitle} hint={t.listHint}>
        <NewFolderButton kind="TEMPLATE" />
        <button onClick={openNew} className={btnCls("primary")}>
          <Plus className="h-4 w-4" />
          {t.newTemplate}
        </button>
      </SectionHead>

      {filtered.length === 0 && folders.length === 0 ? (
        <EmptyState icon={FileText} title={t.noTemplatesTitle} description={t.noTemplatesDesc}>
          <button onClick={openNew} className={btnCls("primary", "sm")}>
            <Plus className="h-3.5 w-3.5" />
            {t.newTemplate}
          </button>
        </EmptyState>
      ) : (
        groupByFolder(filtered, folders).map((section) => {
          if (!section.folder && section.items.length === 0) return null;
          return (
            <div key={section.folder?.id ?? "_uncat"} className="mb-4">
              {(folders.length > 0 || section.folder) && (
                <FolderHeader folder={section.folder} count={section.items.length} />
              )}
              {section.items.length === 0 ? (
                <p className="pb-2 pl-6 text-xs text-slate-300">—</p>
              ) : (
                <TableCard>
                  <thead>
                    <tr>
                      <Th>{t.colTemplate}</Th>
                      <Th>{t.colMethod}</Th>
                      <Th>{t.colGroup}</Th>
                      <Th>{t.colVars}</Th>
                      <Th>{t.colContent}</Th>
                      <Th>{t.colStatus}</Th>
                      <Th />
                    </tr>
                  </thead>
                  <tbody>
                    {section.items.map((tpl) => (
                      <TemplateRow
                        key={tpl.id}
                        tpl={tpl}
                        folders={folders}
                        onEdit={() => setDialog({ open: true, edit: tpl, method: tpl.method as MethodKey })}
                      />
                    ))}
                  </tbody>
                </TableCard>
              )}
            </div>
          );
        })
      )}

      {dialog.open && (
        <TemplateDialog
          open
          onClose={() => setDialog((s) => ({ ...s, open: false }))}
          edit={dialog.edit}
          groups={groups}
          defaultMethod={dialog.method}
          allowedMethods={allowedMethods}
        />
      )}
    </div>
  );
}

function TemplateRow({
  tpl,
  folders,
  onEdit,
}: {
  tpl: TemplateDTO;
  folders: FolderDTO[];
  onEdit: () => void;
}) {
  const { dict } = useI18n();
  const t = dict.templates;
  const vars = varsOf(tpl);
  return (
    <Tr className={tpl.enabled ? "" : "opacity-70"}>
      <Td>
        <strong className="block max-w-56 truncate font-semibold text-slate-900">{tpl.name}</strong>
        <div className="font-mono text-xs text-slate-400" translate="no">
          {tpl.code}
        </div>
      </Td>
      <Td className="whitespace-nowrap">
        <span className="inline-flex items-center gap-1.5 text-[13px] text-slate-700">
          <MethodMark method={tpl.method} size={14} />
          {dict.methods[tpl.method as MethodKey] ?? tpl.method}
        </span>
      </Td>
      <Td className="whitespace-nowrap text-[13px] text-slate-600">{tpl.groupName ?? "—"}</Td>
      <Td className="font-mono text-xs text-slate-500">
        <span translate="no">{vars.length > 0 ? vars.join(", ") : "—"}</span>
      </Td>
      <Td className="text-xs text-slate-500">
        <span className="line-clamp-2 max-w-72 break-all">{tpl.content || "—"}</span>
      </Td>
      <Td>
        <form action={setTemplateEnabledAction} className="flex">
          <input type="hidden" name="id" value={tpl.id} />
          <input type="hidden" name="enabled" value={(!tpl.enabled).toString()} />
          <Switch type="submit" size="sm" checked={tpl.enabled} title={tpl.enabled ? t.disable : t.enable} />
        </form>
      </Td>
      <Td align="right" className="whitespace-nowrap">
        <div className="flex items-center justify-end gap-1">
          <MoveToFolderSelect kind="TEMPLATE" itemId={tpl.id} currentFolderId={tpl.folderId} folders={folders} />
          <button onClick={onEdit} className={btnCls("ghost", "sm")}>
            <Pencil className="h-3.5 w-3.5" />
            {t.edit}
          </button>
          <form
            action={deleteTemplateAction}
            onSubmit={(e) => {
              if (!confirm(t.confirmDelete)) e.preventDefault();
            }}
          >
            <input type="hidden" name="id" value={tpl.id} />
            <button type="submit" title={t.delete} className={iconBtnCls("danger")}>
              <Trash2 className="h-4 w-4" />
            </button>
          </form>
        </div>
      </Td>
    </Tr>
  );
}
