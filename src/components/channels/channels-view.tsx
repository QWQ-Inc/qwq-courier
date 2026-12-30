"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Plus, Pencil, Trash2, Boxes, ScrollText, RefreshCw } from "lucide-react";
import { useI18n } from "../i18n-provider";
import {
  providerLabel,
  METHOD_KEYS,
  STRATEGY_KEYS,
  type MethodKey,
  type StrategyKey,
} from "@/lib/constants";
import { interpolate } from "@/lib/i18n/dictionaries";
import { GroupDialog } from "./group-dialog";
import { ChannelDialog } from "./channel-dialog";
import {
  deleteGroupAction,
  setGroupEnabledAction,
  updateGroupAction,
  deleteChannelAction,
  setChannelEnabledAction,
  refreshChannelQuotaAction,
} from "@/lib/actions/channels";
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
import { Switch } from "../ui/switch";
import { Badge, type BadgeTone } from "../ui/badge";
import { PickIcon } from "../ui/pick-card";
import { btnCls, iconBtnCls } from "../ui/button";
import { MethodMark, ProviderMark } from "../method-mark";

export type ChannelDTO = {
  id: string;
  provider: string;
  name: string;
  config: string;
  enabled: boolean;
  weight: number;
  rateLimitPerMin: number | null;
  priority?: number;
  receiptPath?: string;
  quota?: QuotaDTO | null;
  folderId?: string | null;
};
/** 上游额度快照（仅支持额度查询的服务商有） */
export type QuotaDTO = {
  status: string;
  remaining: number | null;
  limit: number | null;
  unit: string | null;
  label: string | null;
  error: string | null;
  fetchedAt: string | null;
};

const QUOTA_TONE: Record<string, BadgeTone> = {
  ok: "ok",
  low: "warn",
  exhausted: "danger",
  paused: "danger",
  error: "neutral",
  unknown: "neutral",
};

/** 渠道行里的一行上游额度：状态徽标 · 剩余/总量 · 同步时间 · 刷新 */
function QuotaLine({ channelId, q }: { channelId: string; q: QuotaDTO }) {
  const { dict, locale } = useI18n();
  const c = dict.channels;
  const st = (c.quotaStatus as Record<string, string>)[q.status] ?? q.status;
  const amount =
    q.remaining === null ? "" : `${q.remaining}${q.limit ? ` / ${q.limit}` : ""} ${q.unit ?? ""}`.trim();
  return (
    <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-slate-400" title={q.error ?? q.label ?? ""}>
      <Badge tone={QUOTA_TONE[q.status] ?? "neutral"}>{st}</Badge>
      {/* 时间按浏览器时区显示，服务端渲染的时区可能不同：抑制该处的水合差异提示 */}
      <span className="truncate" suppressHydrationWarning>
        {amount ? `${q.label ?? c.quotaRemaining} ${amount} · ` : ""}
        {q.fetchedAt
          ? `${c.quotaSynced} ${new Date(q.fetchedAt).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")}`
          : c.quotaNever}
      </span>
      <form action={refreshChannelQuotaAction} className="flex">
        <input type="hidden" name="id" value={channelId} />
        <button
          type="submit"
          title={c.quotaRefresh}
          aria-label={c.quotaRefresh}
          className="inline-flex h-5 w-5 items-center justify-center rounded text-slate-400 transition hover:bg-slate-50 hover:text-slate-700"
        >
          <RefreshCw className="h-3 w-3" />
        </button>
      </form>
    </span>
  );
}
export type GroupDTO = {
  id: string;
  method: string;
  code: string;
  name: string;
  strategy: string;
  enabled: boolean;
  folderId?: string | null;
  channels: ChannelDTO[];
};

export function ChannelsView({
  groups,
  allowedMethods,
  folders,
  channelFolders,
}: {
  groups: GroupDTO[];
  allowedMethods: string[] | null;
  folders: FolderDTO[];
  channelFolders: FolderDTO[];
}) {
  const { dict } = useI18n();
  const c = dict.channels;
  const methodKeys = allowedMethods
    ? METHOD_KEYS.filter((m) => allowedMethods.includes(m))
    : METHOD_KEYS;
  const defaultMethod: MethodKey = methodKeys[0] ?? "SMS";
  const [activeMethod, setActiveMethod] = useState<MethodKey | "ALL">("ALL");
  const [groupDialog, setGroupDialog] = useState<{ open: boolean; edit?: GroupDTO; method: MethodKey }>({
    open: false,
    method: "SMS",
  });
  const [channelDialog, setChannelDialog] = useState<{
    open: boolean;
    groupId: string;
    method: MethodKey;
    edit?: ChannelDTO;
  }>({ open: false, groupId: "", method: "SMS" });

  const filtered = activeMethod === "ALL" ? groups : groups.filter((g) => g.method === activeMethod);
  // 每个方式的分组数，显示在筛选条上
  const countOf = (m: MethodKey) => groups.filter((g) => g.method === m).length;

  const openNewGroup = () =>
    setGroupDialog({ open: true, method: activeMethod === "ALL" ? defaultMethod : activeMethod });
  const openEditGroup = (g: GroupDTO) =>
    setGroupDialog({ open: true, edit: g, method: g.method as MethodKey });
  const openAddChannel = (g: GroupDTO) =>
    setChannelDialog({ open: true, groupId: g.id, method: g.method as MethodKey });
  const openEditChannel = (g: GroupDTO, ch: ChannelDTO) =>
    setChannelDialog({ open: true, groupId: g.id, method: g.method as MethodKey, edit: ch });

  return (
    <div>
      {/* 分发方式筛选（分段控件，过多时横向滚动） */}
      <SegmentedControl
        value={activeMethod}
        onChange={setActiveMethod}
        ariaLabel={c.method}
        className="mb-5"
        options={[
          { value: "ALL" as const, label: c.filterAll },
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

      <SectionHead title={c.groupsTitle} hint={c.groupsHint}>
        <NewFolderButton kind="GROUP" />
        <button onClick={openNewGroup} className={btnCls("primary")}>
          <Plus className="h-4 w-4" />
          {c.newGroup}
        </button>
      </SectionHead>

      {filtered.length === 0 && folders.length === 0 ? (
        <EmptyState icon={Boxes} title={c.noGroupsTitle} description={c.noGroups}>
          <button onClick={openNewGroup} className={btnCls("primary", "sm")}>
            <Plus className="h-3.5 w-3.5" />
            {c.newGroup}
          </button>
        </EmptyState>
      ) : (
        groupByFolder(filtered, folders).map((section) => {
          // 未分类且为空时不显示；文件夹即使为空也显示（作为归类目标）
          if (!section.folder && section.items.length === 0) return null;
          return (
            <div key={section.folder?.id ?? "_uncat"}>
              {(folders.length > 0 || section.folder) && (
                <FolderHeader folder={section.folder} count={section.items.length} />
              )}
              {section.items.length === 0 ? (
                <p className="pb-2 pl-6 text-xs text-slate-300">—</p>
              ) : (
                <div className="grid min-w-0 grid-cols-1 gap-3 pb-2">
                  {section.items.map((g) => (
                    <GroupCard
                      key={g.id}
                      group={g}
                      folders={folders}
                      channelFolders={channelFolders.filter((f) => f.scopeId === g.id)}
                      onEdit={() => openEditGroup(g)}
                      onAddChannel={() => openAddChannel(g)}
                      onEditChannel={(ch) => openEditChannel(g, ch)}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })
      )}

      {groupDialog.open && (
        <GroupDialog
          open
          onClose={() => setGroupDialog((s) => ({ ...s, open: false }))}
          edit={groupDialog.edit}
          defaultMethod={groupDialog.method}
          presetMethod={activeMethod === "ALL" ? undefined : activeMethod}
          allowedMethods={allowedMethods}
        />
      )}
      {channelDialog.open && (
        <ChannelDialog
          open
          onClose={() => setChannelDialog((s) => ({ ...s, open: false }))}
          groupId={channelDialog.groupId}
          method={channelDialog.method}
          edit={channelDialog.edit}
        />
      )}
    </div>
  );
}

/** 分组头部的策略分段控件：切换即保存（沿用编辑分组的同一个 action） */
function StrategySwitch({ group }: { group: GroupDTO }) {
  const { dict } = useI18n();
  const [value, setValue] = useState(group.strategy as StrategyKey);
  const [pending, start] = useTransition();
  return (
    <div className={pending ? "opacity-60" : ""} title={dict.strategyDesc[value]}>
      <SegmentedControl
        value={value}
        size="sm"
        ariaLabel={dict.channels.strategyLabel}
        options={STRATEGY_KEYS.map((s) => ({ value: s, label: dict.strategies[s] }))}
        onChange={(s) => {
          if (s === value) return;
          const prev = value;
          setValue(s);
          const fd = new FormData();
          fd.set("id", group.id);
          fd.set("name", group.name);
          fd.set("code", group.code);
          fd.set("strategy", s);
          start(async () => {
            const r = await updateGroupAction(undefined, fd);
            if (!r?.ok) setValue(prev);
          });
        }}
      />
    </div>
  );
}

function GroupCard({
  group,
  folders,
  channelFolders,
  onEdit,
  onAddChannel,
  onEditChannel,
}: {
  group: GroupDTO;
  folders: FolderDTO[];
  channelFolders: FolderDTO[];
  onEdit: () => void;
  onAddChannel: () => void;
  onEditChannel: (ch: ChannelDTO) => void;
}) {
  const { dict, locale } = useI18n();
  const c = dict.channels;
  const useChannelFolders = channelFolders.length > 0;
  const order = new Map(group.channels.map((ch, i) => [ch.id, i + 1]));

  const renderRoute = (ch: ChannelDTO) => (
    <div key={ch.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3 py-2 transition-colors hover:bg-row-hover">
      <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-raised text-[11.5px] shadow-[var(--sh-sm)] text-slate-500">
        {order.get(ch.id)}
      </span>
      <PickIcon size="sm">
        <ProviderMark provider={ch.provider} method={group.method} size={16} />
      </PickIcon>
      <div className={`flex min-w-[9rem] flex-1 flex-col text-[13px] ${ch.enabled ? "" : "opacity-60"}`}>
        <strong className="truncate font-semibold text-slate-900">{ch.name}</strong>
        <span className="truncate text-xs text-slate-400">
          {providerLabel(ch.provider, locale)} · {c.weight} {ch.weight}
          {group.strategy === "PRIORITY" ? ` · ${c.priority} ${ch.priority ?? 0}` : ""}
          {ch.rateLimitPerMin ? ` · ${ch.rateLimitPerMin} ${dict.apiKeys.perMin}` : ""}
          {!ch.enabled ? ` · ${c.disabledTag}` : ""}
        </span>
        {ch.quota && <QuotaLine channelId={ch.id} q={ch.quota} />}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <MoveToFolderSelect kind="CHANNEL" itemId={ch.id} currentFolderId={ch.folderId} folders={channelFolders} />
        <form action={setChannelEnabledAction} className="mx-1 flex">
          <input type="hidden" name="id" value={ch.id} />
          <input type="hidden" name="enabled" value={(!ch.enabled).toString()} />
          <Switch type="submit" checked={ch.enabled} size="sm" title={ch.enabled ? c.disable : c.enable} />
        </form>
        <button onClick={() => onEditChannel(ch)} title={c.edit} className={iconBtnCls()}>
          <Pencil className="h-3.5 w-3.5" />
        </button>
        <form
          action={deleteChannelAction}
          onSubmit={(e) => {
            if (!confirm(c.confirmDeleteChannel)) e.preventDefault();
          }}
        >
          <input type="hidden" name="id" value={ch.id} />
          <button type="submit" title={c.delete} className={iconBtnCls("danger")}>
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </form>
      </div>
    </div>
  );

  const routeList = (items: ChannelDTO[]) => (
    <div className="divide-y divide-divider overflow-hidden rounded-lg bg-inset">
      {items.map(renderRoute)}
    </div>
  );

  return (
    <div className="flex min-w-0 flex-col gap-3 glass rounded-xl px-4 py-3.5">
      {/* 头部：名称 + 方式 + 状态；右侧工具栏 */}
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <PickIcon>
            <MethodMark method={group.method} size={20} />
          </PickIcon>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <strong className="truncate font-semibold text-slate-900">{group.name}</strong>
              <Badge>{dict.methods[group.method as MethodKey] ?? group.method}</Badge>
              {!group.enabled && <Badge tone="warn">{c.disabledTag}</Badge>}
            </div>
            <div className="mt-0.5 font-mono text-xs text-slate-400" translate="no">
              {group.code}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <StrategySwitch key={group.strategy} group={group} />
          <form action={setGroupEnabledAction} className="mx-1 flex">
            <input type="hidden" name="id" value={group.id} />
            <input type="hidden" name="enabled" value={(!group.enabled).toString()} />
            <Switch type="submit" checked={group.enabled} title={group.enabled ? c.disable : c.enable} />
          </form>
          <MoveToFolderSelect kind="GROUP" itemId={group.id} currentFolderId={group.folderId} folders={folders} />
          <Link
            href={`/logs?group=${encodeURIComponent(group.code)}`}
            title={c.viewLogs}
            className={iconBtnCls()}
          >
            <ScrollText className="h-4 w-4" />
          </Link>
          <button onClick={onEdit} className={btnCls("ghost", "sm")}>
            <Pencil className="h-3.5 w-3.5" />
            {c.edit}
          </button>
          <form
            action={deleteGroupAction}
            onSubmit={(e) => {
              if (!confirm(c.confirmDeleteGroup)) e.preventDefault();
            }}
          >
            <input type="hidden" name="id" value={group.id} />
            <button type="submit" title={c.delete} className={iconBtnCls("danger")}>
              <Trash2 className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>

      {/* 渠道：有序路由列表（可按文件夹分小组） */}
      <div>
        <div className="mb-1.5 text-[13px] font-medium text-slate-600">
          {interpolate(c.routesTitle, { n: group.channels.length })}
        </div>
        {group.channels.length === 0 ? (
          <div className="rounded-lg bg-inset px-3.5 py-3.5 text-[12.5px] text-slate-500">
            {c.routesEmpty}
          </div>
        ) : useChannelFolders ? (
          groupByFolder(group.channels, channelFolders).map((section) =>
            section.items.length === 0 ? null : (
              <div key={section.folder?.id ?? "_uncat"} className="mb-1">
                <FolderHeader folder={section.folder} count={section.items.length} />
                {routeList(section.items)}
              </div>
            ),
          )
        ) : (
          routeList(group.channels)
        )}

        <div className="mt-2 flex items-center gap-2">
          <button onClick={onAddChannel} className={btnCls("secondary", "sm")}>
            <Plus className="h-3.5 w-3.5" />
            {c.addChannel}
          </button>
          <NewFolderButton kind="CHANNEL" scopeId={group.id} compact />
        </div>
      </div>
    </div>
  );
}
