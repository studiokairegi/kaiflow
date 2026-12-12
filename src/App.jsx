import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { supabase, functionUrl } from "./supabaseClient";
import { uploadResumableDriveFile, pendingStorageKey } from "./resumableDriveUpload.js";

import { lazyWithSuspense } from "./lazy.jsx";
import { useInvoiceRefs, invoiceRefFor } from "./invoiceRefs.js";
import { createAuthBootstrap } from "./authBootstrap.js";
import { genShareToken } from "./SharedViews.jsx";
import { PrivacyToggle } from "./finance/PrivacyToggle.jsx";
import ContactPicker from "./ContactPicker.jsx";
import { listNdaStatusByMember, NDA_STATUS } from "./ndaApi.js";
import { contactsApi } from "./contactsInstance.js";
import { applyContactSelection, projectContactUpdateFields } from "./contacts.js";
import { workflowLabel } from "./cutWorkflow.js";
import {
  DEFAULT_SETTINGS, DEFAULT_LEAD_CHANNELS, MILESTONE_DEFAULTS, DEFAULT_FOLLOWUP_SCHEDULE, DEFAULT_ARCHIVE_DAYS,
  settingsFromRow, settingsToRow,
} from "./settings/schema.js";
import { DIGEST_KEY, POMODORO_KEY, digestAlert, pomodoroAlert } from "./push/jobs.js";
import { cancelPush, schedulePush, syncPushPrefs } from "./push/pushClient.js";
import { runtime, applyRuntimeSettings, categoryAllowed, playNotificationSound, playMessageTone, desktopNotificationSilent, workdayTargetSeconds, isWorkday, reasonsFor, todayInZone } from "./settings/runtime.js";
import { emptyEmailSlots, normalizeEmailSlots, nextScheduledIndex, lastScheduledIndex, followupCountLabel, sendingTriggersNoResponse, visibleSlotCount, emailsSentSummary, isManualFollowupDue, manualFollowupState } from "./settings/followups.js";
import { usePayments } from "./payments/usePayments.js";
import { canAccessPayments, PAYMENTS_RESTRICTED_BODY, PAYMENTS_RESTRICTED_TITLE } from "./payments/access.js";
import PaymentsRestricted from "./payments/PaymentsRestricted.jsx";
import { canAccessKaistream } from "./kaistream/access.js";
import GeneratePaymentLinkDialog from "./payments/GeneratePaymentLinkDialog.jsx";
import { createCheckoutSession } from "./payments/api.js";
import { requestPayLink, drawPayNowButton, payLinkFailureNotice } from "./payments/pdfPayLink.js";
import { DOC_LANGUAGES, normalizeLang, languageLabel, defaultLanguageFor, formatDocDate } from "./i18n/languages.js";
import { invoiceT } from "./i18n/invoiceStrings.js";
import { fetchAllPages } from "./pagedFetch.js";
import { splitMilestoneAmounts } from "./milestoneSplit.js";
import { invoiceLanguageFields, rowHasLanguageColumn } from "./invoiceLanguageColumn.js";
import { ownedInvoices, isInvoiceNumberTaken, nextInvoiceNumber as pickNextInvoiceNumber, nextInvoiceNumbers as pickNextInvoiceNumbers } from "./invoiceNumbering.js";
import { flowLines, ensureSpace, invoicePdfFileName, PDF_PAGE_TOP, PDF_PAGE_BOTTOM } from "./invoicePdfLayout.js";
import { useJapaneseFont, wrapMixed } from "./i18n/pdfJapanese.js";
import { ActivityCard, ActionButton, GRADIENTS, Icon as KIcon, OutreachArea, Panel, PanelTitle, ProgressRow, WeekStrip } from "./DashboardKit.jsx";
import NotificationCenter from "./notifications/NotificationCenter.jsx";
import { useNotifications } from "./notifications/useNotifications.js";
import { summarizePayments } from "./payments/logic.js";
import { ProjectPicker } from "./finance/ProjectPicker.jsx";
import { useFinanceSummary } from "./finance/useLedger.js";
import { displayMoney, codeToSymbol, symbolToCode, formatTotalsByCurrency } from "./finance/currency.js";
import { saveFxSnapshot, listBankAccounts } from "./finance/api.js";
import DepartmentHome from "./studio/DepartmentHome.jsx";
import { useTeamAccess, MemberAccessRow, AccessFeedback, DepartmentsDrawer } from "./studio/TeamAccessPanel.jsx";
import { allowedWorkspaceKeys, friendlyInviteError, readFunctionError } from "./studio/access.js";
import "./studio/invite.css";
import PriceList from "./planner/PriceList.jsx";
import { canAccessIntelligence, loadIntelligenceAccess } from "./intelligence/access.js";
import { canAccessEmail, loadEmailAccess, syncActiveEmailOrganization } from "./email/access.js";
import { IconNewChat } from "./chat/icons.jsx";
import "./chat/chat.css";
import "./email/styles/inbox-chat.css";
import { leadComposeTarget, leadComposeBlockReason, mergeEmailTimeline, sortEmailTimelineForDisplay, EMAIL_TIMELINE_TYPES } from "./email/lib/logic.js";
import AiGeneratedBadge, { isAiGeneratedLead } from "./intelligence/AiGeneratedBadge.jsx";

// Per-file cap for shot attachments (must match MAX_UPLOAD_BYTES in supabase/functions/studio-drive-upload).
const ATTACHMENT_MAX_BYTES = 3 * 1024 * 1024 * 1024;

// Used only as a guaranteed-empty UUID filter when a studio has no mapped
// business-data owners. It prevents a missing owner mapping from widening a query.
const EMPTY_SCOPE_UUID = "00000000-0000-0000-0000-000000000000";
function scopeOwnedQuery(query, ownerUserIds) {
  if (!Array.isArray(ownerUserIds)) return query;
  return query.in("user_id", ownerUserIds.length ? ownerUserIds : [EMPTY_SCOPE_UUID]);
}
function emptyWorkspaceData() {
  return { projects: [], cards: [], leads: [], invoices: [], expenses: [], teamMembers: [], activity: [], budgetPlanners: [], plannerTemplates: [], pipelineLibrary: [] };
}

function CrmSectionIcon({ id }) {
  const paths = {
    pipeline: <><rect x="3" y="4" width="5" height="6" rx="1" /><rect x="10" y="4" width="5" height="6" rx="1" /><rect x="17" y="4" width="4" height="6" rx="1" /><path d="M3 14h5v6H3zM10 14h5v6h-5zM17 14h4v6h-4z" /></>,
    contacts: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-1a6 6 0 0 1 12 0v1z" /><path d="M16 5.5a3 3 0 0 1 0 5.8M18 14a5 5 0 0 1 3 4.6V20" /></>,
    portfolio: <><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18M10 12v2h4v-2" /></>,
    inbox: <><path d="M4 4h16l2 11v5H2v-5L4 4z" /><path d="M2 15h6l2 3h4l2-3h6" /></>,
    intelligence: <><path d="M12 3a4 4 0 0 0-7 2.6A4.5 4.5 0 0 0 4 14a4 4 0 0 0 4 6h4z" /><path d="M12 3a4 4 0 0 1 7 2.6A4.5 4.5 0 0 1 20 14a4 4 0 0 1-4 6h-4zM8 9h.01M16 9h.01M8 15h.01M16 15h.01M12 3v18" /></>,
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[id]}</svg>;
}

// Code-split screens and the charting library: fetched on first use instead of at startup.
const CutWorkflowPanel = lazyWithSuspense(() => import("./CutWorkflowPanel.jsx"));
const ContactsPage = lazyWithSuspense(() => import("./ContactsPage.jsx"), { label: "Loading contacts…" });
const TasksPanel = lazyWithSuspense(() => import("./TasksPanel.jsx"), { label: "Loading tasks…" });
const NdaTab = lazyWithSuspense(() => import("./NdaTab.jsx"));
const SettingsPage = lazyWithSuspense(() => import("./settings/SettingsPage.jsx"), { label: "Loading settings…" });
const FinanceModule = lazyWithSuspense(() => import("./finance/FinanceModule.jsx"), { label: "Loading finance…", logo: true });
// Finance V3 UI: off unless VITE_FINANCE_V3_UI="true". When off, V2 Finance below is exactly as before.
const FinanceV3Entry = lazyWithSuspense(() => import("./finance-v3/ui/FinanceV3Entry.jsx"), { label: "Loading finance…", logo: true });
const FINANCE_V3_UI = import.meta.env.VITE_FINANCE_V3_UI !== "false";
const PortfolioTab = lazyWithSuspense(() => import("./portfolio/PortfolioTab.jsx"), { label: "Loading portfolio…" });
const PaymentsModule = lazyWithSuspense(() => import("./payments/PaymentsModule.jsx"), { label: "Loading payments…", logo: true });
const KaistreamModule = lazyWithSuspense(() => import("./kaistream/dashboard/DashboardApp.jsx"), { label: "Loading Kaistream…", logo: true });
const IntelligenceModule = lazyWithSuspense(() => import("./intelligence/IntelligenceModule.jsx"), { label: "Loading intelligence…" });
import { useEmailUnread } from "./email/lib/useEmailUnread.js";
const LeadComposeModal = lazyWithSuspense(() => import("./email/LeadComposeModal.jsx"), { label: "Opening composer\u2026" });
const InboxModule = lazyWithSuspense(() => import("./email/InboxModule.jsx"), { label: "Loading inbox…" });
const ChatPage = lazyWithSuspense(() => import("./chat/ChatPage.jsx"), { label: "Loading studio chat…" });
const DonutBreakdown = lazyWithSuspense(() => import("./DashboardCharts.jsx"), { pick: "DonutBreakdown", label: "" });
const HoursTrendChart = lazyWithSuspense(() => import("./DashboardCharts.jsx"), { pick: "HoursTrendChart", label: "" });
import {
  buildPipeline,
  cutProgress,
  projectProgress as pipelineProjectProgress,
  boardColumns,
  isProjectComplete,
  DELIVERED_STAGE_KEY,
} from "./pipeline.js";

const STAGES = [
  { id: "character_design", label: "Character Design" },
  { id: "bg_lighting", label: "BG & Lighting Design" },
  { id: "storyboard", label: "Storyboard" },
  { id: "layout", label: "Layout" },
  { id: "genga", label: "Genga" },
  { id: "douga", label: "Douga" },
  { id: "backgrounds", label: "Backgrounds" },
  { id: "frametest", label: "Frame Test" },
  { id: "cleanup", label: "Cleanup & Color" },
  { id: "compositing", label: "Compositing" },
  { id: "editing", label: "Editing" },
  { id: "delivered", label: "Delivered" },
];

const PRIORITY_COLORS = {
  low: "#7FE0D0",
  normal: "#2FBFA6",
  rush: "#F2A65A",
};

const REVIEW_COLORS = {
  in_progress: "#5C6B70",
  waiting: "#4A90D9",
  approved: "#3DDC84",
  revisions: "#FF4D4D",
};

const REVIEW_LABELS = {
  in_progress: "In Progress",
  waiting: "Waiting Review",
  approved: "Approved",
  revisions: "Requested Revisions",
};

const REVIEW_STATUS_ORDER = ["in_progress", "waiting", "approved", "revisions"];

const FREE_PROJECT_LIMIT = 3;
const FREE_BUDGET_PLANNER_LIMIT = 3;

// TEMPORARY: while true, every Pro feature is usable by free accounts and free
// accounts get unlimited projects and budget plans. The PRO badges stay visible
// so people can see which features are Pro. To bring gating back, set this to
// false AND run the revert line at the bottom of migration_temp_open_pro.sql.
const PRO_GATING_TEMPORARILY_DISABLED = true;

const PROFIT_PRESETS = [10, 15, 20, 25, 30, 40, 50, 60];

// Direct checkout link for the Pro tier, built from the values pulled out
// of the real checkout URL. Worth a live click-through test since Patreon's
// URL shape isn't officially documented, this is reverse-engineered.
const PATREON_CHECKOUT_URL = "https://www.patreon.com/checkout/11039549?rid=29264433";
const PATREON_MANAGE_URL = "https://www.patreon.com/settings/memberships";

// Active pipeline, in lifecycle order. A lead moves left-to-right through
// these as outreach progresses.
const LEAD_STAGES = [
  { id: "pool", label: "New" },
  { id: "cold_email", label: "Cold Email Sent" },
  { id: "responded", label: "Responded" },
  { id: "qualified", label: "Qualified" },
  { id: "proposal", label: "Proposal Sent" },
  { id: "negotiation", label: "Negotiation" },
  { id: "won", label: "Won" },
];

// Terminal outcomes. A lead lands in exactly one of these when outreach
// ends, instead of continuing through the active pipeline. No Response is
// deliberately separate from Lost: one means "went quiet", the other means
// "said no" or "we walked away".
const LEAD_TERMINAL_STAGES = [
  { id: "no_response", label: "No Response" },
  { id: "lost", label: "Lost" },
  { id: "disqualified", label: "Disqualified" },
  { id: "closed", label: "Closed" },
];

const ALL_LEAD_STAGES = [...LEAD_STAGES, ...LEAD_TERMINAL_STAGES];

// Won behaves as terminal for every business-logic purpose (follow-ups,
// "active leads" counts, manual archive eligibility) even though it lives
// in LEAD_STAGES rather than LEAD_TERMINAL_STAGES - that placement is only
// so the Kanban board renders its column right after Negotiation instead
// of after Lost/Disqualified/Closed. Use this helper for terminal checks
// instead of testing LEAD_TERMINAL_STAGES directly.
function isLeadStageTerminal(stageId) {
  return stageId === "won" || LEAD_TERMINAL_STAGES.some((s) => s.id === stageId);
}

// "Active outreach" for dashboard purposes: everyone already contacted,
// not counting the untouched pool or any terminal outcome. Won is
// excluded - a won deal has converted, it isn't outreach in progress.
const ACTIVE_OUTREACH_STAGE_IDS = ["cold_email", "responded", "qualified", "proposal", "negotiation"];

// Date-range options for the dashboard's outreach funnel (Cold email
// success rate card). `days: null` means "All time" - no lower bound.
const DASHBOARD_PERIOD_OPTIONS = [
  { id: "30d", label: "Last 30 days", days: 30 },
  { id: "90d", label: "Last 90 days", days: 90 },
  { id: "6m", label: "Last 6 months", days: 182 },
  { id: "12m", label: "Last 12 months", days: 365 },
  { id: "all", label: "All time", days: null },
];

// Bare "YYYY-MM-DD" values (email dateSent) parsed via `new Date(str)` read
// as UTC midnight, landing on the previous local calendar day for anyone
// west of UTC - same issue as monthKey above. Activity-log timestamps are
// full ISO strings and parse the same either way, so this guard is safe
// for both.
function parseDashboardDate(dateStr) {
  return /^\d{4}-\d{2}-\d{2}$/.test(dateStr || "") ? parseLocalDateStr(dateStr) : new Date(dateStr);
}

// True when `dateStr` falls within the last `days` days of `now` (inclusive,
// not in the future). `days: null`/`undefined` always matches - used for the
// "All time" option. A missing/invalid `dateStr` never matches a bounded
// window, since there's nothing to place in it.
function isWithinDashboardPeriod(dateStr, days, now = new Date()) {
  if (days == null) return true;
  if (!dateStr) return false;
  const d = parseDashboardDate(dateStr);
  if (isNaN(d.getTime())) return false;
  const diffDays = (now - d) / 86400000;
  return diffDays >= 0 && diffDays <= days;
}

// True when `dateStr` falls on the same calendar day as `now`. Used for the
// "today" figures (new leads added today, cold emails sent today) which are
// always "today" regardless of whichever funnel period is selected.
function isToday(dateStr, now = new Date()) {
  if (!dateStr) return false;
  // Compared in the studio's configured time zone, like follow-ups and tasks, not the browser's.
  const today = todayInZone(now);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr === today;
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return false;
  return todayInZone(d) === today;
}

const LEAD_PRIORITIES = [
  { id: "hot", label: "Hot", color: "#FF6B6B" },
  { id: "warm", label: "Warm", color: "#F2A65A" },
  { id: "cold", label: "Cold", color: "#7C93A6" },
];

// A small coloured marker instead of an emoji; the label always sits next to it, so colour is never the only cue.
function PriorityMark({ meta, tight }) {
  if (!meta) return null;
  return <span aria-hidden="true" style={{ display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: meta.color, marginRight: tight ? 0 : 7, flexShrink: 0, verticalAlign: "middle" }} />;
}



// ---- Outcome reasons (NOT pipeline stages) ----
//
// Deliberately kept separate from LEAD_STAGES/LEAD_TERMINAL_STAGES. A
// stage answers "where is this lead in the pipeline"; a reason answers
// "why did it end up there". Things like "No budget", "Not a fit" or
// "Wrong timing" are reasons, not stages: they describe a qualification
// outcome, not a position in the funnel.
//
// Mixing the two was the mistake this model exists to prevent. If
// "No budget" were a stage, every stage-driven calculation on the
// dashboard (active leads, the outreach funnel, the pipeline donuts,
// the auto-archive policy) would silently start treating a
// disqualification reason as a pipeline position. Reasons live on their
// own field and are invisible to all of that.
//
// The vocabulary below comes straight from the Lead Generation &
// Outreach Playbook - section 5 (Disqualify / Heavily Deprioritize) and
// section 12 (Reply Handling) - so the CRM records the same outcomes the
// playbook already tells you to look for.

// Why a lead was disqualified during qualification, i.e. it was never
// worth pitching in the first place. Playbook section 5.
const DISQUALIFY_REASONS = [
  "No anime aesthetic",
  "Marketing window passed",
  "Release too far out",
  "No marketing-budget signal",
  "No direct developer contact",
  "Hobby project, no commercial intent",
  "No cinematic trailer angle",
  "Large studio, no external need",
  "Major publisher blocker",
  "Protected client - do not pitch",
  "Other",
];

// Why a lead that WAS worth pitching didn't convert. Playbook section 12
// plus the follow-up policy in section 11.
const LOST_REASONS = [
  "No budget",
  "Wrong timing",
  "Already has a trailer",
  "Not a fit",
  "Chose another studio",
  "No longer producing",
  "Not interested",
  "Bad contact / bounced",
  "Do not contact",
  "Other",
];

// Every reason, deduped, for the board's reason filter and for validating
// a reason loaded off an older row.
const ALL_OUTCOME_REASONS = Array.from(new Set([...LOST_REASONS, ...DISQUALIFY_REASONS]));

// Stages an outcome reason is meaningful on. A lead still in active
// outreach hasn't had an outcome yet, so the field stays hidden there
// rather than inviting someone to record a reason for something that
// hasn't happened.
const OUTCOME_REASON_STAGES = ["lost", "disqualified", "closed", "no_response"];

function stageTakesOutcomeReason(stageId) {
  return OUTCOME_REASON_STAGES.includes(stageId);
}

// Disqualified leads get the qualification vocabulary; everything else
// terminal gets the didn't-convert vocabulary.
function outcomeReasonsForStage(stageId, current = "") {
  // Studio-configured: system defaults can be hidden, custom ones added; a reason
  // already saved on the lead is always kept so old data still displays.
  return stageId === "disqualified"
    ? reasonsFor("disqualified", DISQUALIFY_REASONS, current)
    : reasonsFor("lost", LOST_REASONS, current);
}


// Progress math lives in src/pipeline.js (design report v2 §6, §15) — this
// is the only file allowed to duplicate it, and only as the thin adapter
// below, which feeds pipeline.js the project's pipeline of stage rows.
// Until the project_stages schema migration ships (phase 2+), every
// project uses the same "legacy" pipeline built from STAGES, so behavior
// is unchanged; see src/pipeline.regression.test.mjs (all checks pass
// against this exact STAGES list, confirming stagePercent/projectProgress
// below produce identical output to the plain-STAGES math they replace).
const LEGACY_PIPELINE = buildPipeline(
  STAGES.map((s, i) => ({
    stageKey: s.id,
    name: s.label,
    phase: null,
    sortOrder: i * 10,
    kind: s.id === "delivered" ? "terminal" : "stage",
    isEnabled: true,
  }))
);

function stagePercent(stageId) {
  const p = cutProgress(LEGACY_PIPELINE, stageId);
  return p === null ? 0 : p;
}

function projectProgress(projectCards) {
  const result = pipelineProjectProgress(
    LEGACY_PIPELINE,
    projectCards.map((c) => c.stage)
  );
  // Adapter shape kept as {delivered, percent} for existing call sites;
  // percent is null for "no shots yet" per D3 (approved) — callers guard
  // for that rather than silently rendering "null%".
  return { delivered: result.delivered, percent: result.percent };
}

// The project's own pipeline (design report v2 §3, §10.1 step 4): falls
// back to the shared LEGACY_PIPELINE whenever a project has no
// project_stages rows loaded yet — which is both the normal state for
// every existing project before the phase-2 schema migration ships, and
// a safe default if that migration's backfill step somehow missed one.
function getProjectPipeline(project) {
  if (project && project.pipelineStages && project.pipelineStages.length > 0) {
    return buildPipeline(project.pipelineStages);
  }
  return LEGACY_PIPELINE;
}

// Per-project replacements for the legacy-only adapters above. Every new
// call site should use these two, not stagePercent/projectProgress, once
// a project's own pipeline is available.
function stagePercentFor(project, stageId) {
  const p = cutProgress(getProjectPipeline(project), stageId);
  return p === null ? 0 : p;
}

function projectProgressFor(project, projectCards) {
  const result = pipelineProjectProgress(
    getProjectPipeline(project),
    projectCards.map((c) => c.stage)
  );
  return { delivered: result.delivered, percent: result.percent, state: result.state };
}

// One-line pipeline summary for cards/headers (design report v2 §9, §15).
// Only rendered for canonical (full/custom) projects — legacy projects
// keep today's exact card/header appearance with no added line, per the
// approved correction to §5.2 (D3).
function pipelineSummaryLabel(project) {
  const preset = project?.pipelinePreset;
  if (preset !== "full" && preset !== "custom") return null;
  const pipeline = getProjectPipeline(project);
  if (pipeline.n === 0) return "No pipeline configured";
  if (preset === "full") return `Full pipeline \u00b7 ${pipeline.n} stages`;
  return pipeline.enabled.map((r) => r.name).join(" \u2192 ");
}

function emptyCard(stage, projectId, priority = "normal") {
  return {
    projectId,
    title: "",
    client: "",
    rate: "",
    due: "",
    priority,
    notes: "",
    stage,
    reviewStatus: "in_progress",
    revisions: [],
    revisionVersion: 1,
    assignedTo: "",
    assignedPay: "",
    assignedPaid: false,
    shareToken: null,
    attachments: [],
  };
}

function emptyProject(overrides = {}) {
  return {
    name: "",
    client: "",
    clientAddress: "",
    clientTaxId: "",
    notes: "",
    shotCount: "",
    budget: "",
    budgetMode: "manual",
    currency: "$",
    deadline: "",
    priority: "normal",
    archived: false,
    shareEnabled: false,
    shareToken: null,
    driveFolderId: null,
    driveFolderUrl: null,
    driveDeliverablesFolderId: null,
    driveReferencesFolderId: null,
    contactId: null, // stable link to a saved contact (Contacts & Clients)
    // New projects default to the canonical Full pipeline (design report
    // v2 §4, §10.1 step 5). pipelineStageKeys only matters when
    // pipelinePreset is "custom" - it's the picker's working selection
    // before the project (and its project_stages rows) exist yet.
    pipelinePreset: runtime.pipelinePreset === "custom" && runtime.pipelineStageKeys.length ? "custom" : "full",
    pipelineStageKeys: runtime.pipelinePreset === "custom" ? [...runtime.pipelineStageKeys] : [],
    pipelineStages: [],
    ...overrides,
  };
}

function parseMoney(value) {
  const num = parseFloat(String(value || "").replace(/[^0-9.-]/g, ""));
  return isNaN(num) ? 0 : num;
}

function formatMoney(value) {
  const num = parseMoney(value);
  return num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function calculateAutoBudget(projectCards) {
  return projectCards.reduce((sum, c) => sum + parseMoney(c.rate), 0);
}

// Once a proforma has a receipt generated from it, or a receipt has a
// final invoice generated from it, the earlier document is superseded -
// it's still kept (and still downloadable) as a record of that stage, but
// its amount must drop out of revenue/budget totals, or the same payment
// would be counted once per document in its chain (proforma + receipt +
// invoice all "paid" would triple-count a single €150 job).
function excludeSupersededInvoices(allInvoices) {
  const supersededIds = new Set(
    allInvoices.filter((inv) => inv.convertedFromId).map((inv) => inv.convertedFromId)
  );
  return allInvoices.filter((inv) => !supersededIds.has(inv.id));
}

function projectBudgetSummary(project, projectCards, allProjectInvoices, fxRates) {
  const totalBudget =
    project.budgetMode === "auto"
      ? calculateAutoBudget(projectCards)
      : parseMoney(project.budget);
  // See excludeSupersededInvoices: without this, a paid proforma that later
  // gets a receipt (and then a final invoice) generated from it would have
  // its amount counted again at every stage of its own document chain.
  const projectInvoices = excludeSupersededInvoices(allProjectInvoices);
  // Invoices can be issued in a different currency than the project itself
  // (multi-currency is a Pro feature elsewhere in the app), so this can't
  // just sum raw amountPaid numbers across invoices - that silently adds
  // e.g. USD and EUR together as if they were the same unit. Each invoice's
  // amountPaid is converted into the project's own currency before summing,
  // using the same live-FX-rate infrastructure the Finance panel already
  // uses for its USD rollups.
  const projectCurrency = project.currency || "$";
  const amountPaid = projectInvoices.reduce(
    (sum, inv) => sum + convertAmount(inv.amountPaid, inv.currency || "$", projectCurrency, fxRates),
    0
  );
  const outstanding = Math.max(0, totalBudget - amountPaid);
  return { totalBudget, amountPaid, outstanding };
}

const DOC_TYPES = [
  { id: "proforma", label: "Proforma" },
  { id: "invoice", label: "Invoice" },
  { id: "receipt", label: "Receipt" },
];
const DOC_TYPE_PREFIX = { proforma: "PRO", invoice: "INV", receipt: "REC" };

function emptyLineItem() {
  return { id: genShareToken(), description: "", qty: "1", unitPrice: "" };
}

function lineItemsTotal(lineItems) {
  return (lineItems || []).reduce((sum, li) => sum + parseMoney(li.qty) * parseMoney(li.unitPrice), 0);
}

// The trailing part of a document number after its first "-" is the
// shared series - "2026-001" in "PRO-2026-001", or "0004" in "INV-0004".
// Swapping just the prefix keeps a proforma, its receipt, and its final
// invoice referencing the same document, the way an accountant expects,
// instead of jumping to an unrelated number each time the type changes.
function docSeries(number) {
  const s = String(number || "");
  const i = s.indexOf("-");
  return i === -1 ? s : s.slice(i + 1);
}

function numberForDocType(existingNumber, docType) {
  const series = docSeries(existingNumber);
  const prefix = DOC_TYPE_PREFIX[docType] || DOC_TYPE_PREFIX.invoice;
  return series ? `${prefix}-${series}` : "";
}

function addDaysIso(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function emptyInvoice(projectId, suggestedNumber, currency = "$", docType = "invoice", language = "en") {
  const issueDate = todayInZone();
  return {
    projectId,
    invoiceNumber: suggestedNumber,
    docType,
    language: normalizeLang(language),   // what the client receives: PDF + checkout page ("en" | "ja")
    description: "",
    lineItems: [],
    amountMode: "manual",
    amount: "",
    amountPaid: "",
    currency,
    issueDate,
    // Pre-filled from Settings > Finance > payment terms (0 = leave blank).
    dueDate: runtime.paymentTermsDays > 0 ? addDaysIso(issueDate, runtime.paymentTermsDays) : "",
    status: "unpaid",
    paidDate: "",
    convertedFromId: null,
  };
}

function invoiceFromRow(row) {
  return {
    id: row.id,
    ownerUserId: row.user_id || null,
    projectId: row.project_id,
    invoiceNumber: row.invoice_number,
    docType: row.doc_type || "invoice",
    language: normalizeLang(row.language),
    languageColumn: rowHasLanguageColumn(row),   // not a form field: whether the database has invoices.language
    description: row.description,
    lineItems: Array.isArray(row.line_items) ? row.line_items : [],
    amountMode: row.amount_mode || "manual",
    amount: row.amount,
    amountPaid: row.amount_paid,
    currency: row.currency || "$",
    issueDate: row.issue_date,
    dueDate: row.due_date,
    status: row.status,
    paidDate: row.paid_date || "",
    convertedFromId: row.converted_from_id || null,
  };
}

function invoiceToRow(invoice, userId) {
  // Line items are the source of truth for the amount when that mode is
  // on - recomputed here (not just trusted from the form) so a saved
  // invoice's amount can never drift out of sync with its own line items,
  // regardless of what UI state produced the save.
  const amount =
    invoice.amountMode === "items" ? lineItemsTotal(invoice.lineItems) : parseMoney(invoice.amount);
  return {
    project_id: invoice.projectId,
    invoice_number: invoice.invoiceNumber,
    doc_type: invoice.docType || "invoice",
    // Sent only when the database is known to have the column (see invoiceLanguageColumn.js), so editing existing
    // invoices keeps working if the frontend is deployed before the language migration.
    ...invoiceLanguageFields(invoice),
    description: invoice.description,
    line_items: invoice.amountMode === "items" ? invoice.lineItems || [] : [],
    amount_mode: invoice.amountMode || "manual",
    amount,
    amount_paid: parseMoney(invoice.amountPaid),
    currency: invoice.currency || "$",
    issue_date: invoice.issueDate,
    due_date: invoice.dueDate,
    status: invoice.status,
    paid_date: invoice.paidDate || "",
    converted_from_id: invoice.convertedFromId || null,
    user_id: userId,
  };
}

// Pass the user's WHOLE invoice list (see ownedInvoices), not one project's: the database requires a reference to be
// unique per user across all projects, so a per-project list suggests numbers that already exist elsewhere.
function nextInvoiceNumber(existingInvoices, docType = "invoice") {
  return pickNextInvoiceNumber(existingInvoices, DOC_TYPE_PREFIX[docType] || DOC_TYPE_PREFIX.invoice);
}

function nextInvoiceNumbers(existingInvoices, count, docType = "invoice") {
  return pickNextInvoiceNumbers(existingInvoices, count, DOC_TYPE_PREFIX[docType] || DOC_TYPE_PREFIX.invoice);
}

const CURRENCIES = [
  { code: "USD", symbol: "$", label: "USD ($)" },
  { code: "JPY", symbol: "\u00a5", label: "JPY (\u00a5)" },
  { code: "EUR", symbol: "\u20ac", label: "EUR (\u20ac)" },
  { code: "GBP", symbol: "\u00a3", label: "GBP (\u00a3)" },
  { code: "KES", symbol: "KSh", label: "KES (KSh)" },
];

const CURRENCY_CODE_BY_SYMBOL = CURRENCIES.reduce((map, c) => {
  map[c.symbol] = c.code;
  return map;
}, {});

const FX_CACHE_KEY = "kairil-fx-rates";
const FX_CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000; // 6 hours

async function fetchExchangeRates() {
  try {
    const cached = localStorage.getItem(FX_CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Date.now() - parsed.fetchedAt < FX_CACHE_MAX_AGE_MS) {
        return parsed;
      }
    }
  } catch (e) {
    // ignore cache read errors, fall through to a fresh fetch
  }
  try {
    const res = await fetch("https://open.er-api.com/v6/latest/USD");
    const data = await res.json();
    if (data.result !== "success") throw new Error("Exchange rate fetch failed");
    const payload = {
      rates: data.rates,
      fetchedAt: Date.now(),
      updatedAt: data.time_last_update_utc || null,
    };
    try {
      localStorage.setItem(FX_CACHE_KEY, JSON.stringify(payload));
    } catch (e) {
      // storage full or unavailable, not critical, we still return live data
    }
    return payload;
  } catch (e) {
    console.error("Exchange rate fetch failed:", e);
    return { rates: {}, fetchedAt: Date.now(), updatedAt: null, error: true };
  }
}

// Converts an amount in a given currency symbol into USD using live rates.
// Falls back to returning the amount unconverted if the rate is unavailable,
// rather than silently producing a wrong number.
function convertToUSD(amount, currencySymbol, fxRates) {
  const value = parseMoney(amount);
  const code = CURRENCY_CODE_BY_SYMBOL[currencySymbol] || "USD";
  if (code === "USD") return value;
  const rate = fxRates?.[code];
  if (!rate) return value;
  return value / rate;
}

// Converts an amount from one currency symbol to another via USD as the
// pivot (fxRates is USD-based: units of `code` per 1 USD). Used for project
// budget summaries, where invoices can be issued in a different currency
// than the project itself - see projectBudgetSummary below. Falls back to
// the unconverted amount if either currency's rate is unavailable, same as
// convertToUSD, rather than producing a number that's silently wrong.
function convertAmount(amount, fromSymbol, toSymbol, fxRates) {
  if (fromSymbol === toSymbol) return parseMoney(amount);
  const usd = convertToUSD(amount, fromSymbol, fxRates);
  const toCode = CURRENCY_CODE_BY_SYMBOL[toSymbol] || "USD";
  if (toCode === "USD") return usd;
  const rate = fxRates?.[toCode];
  if (!rate) return usd;
  return usd * rate;
}

// Names a milestone invoice by position: first is the deposit, last is delivery, the rest sit between.
function milestoneLabel(i, n) {
  if (i === 0) return "Upfront payment";
  if (i === n - 1) return "Delivery payment";
  return n === 3 ? "Mid-project payment" : `Milestone ${i + 1} payment`;
}

const EXPENSE_CATEGORIES = [
  "Animator Payments",
  "Background Artist Payments",
  "Software",
  "Hardware",
  "Internet",
  "Rent",
  "Utilities",
  "Marketing",
  "Office Costs",
  "Miscellaneous",
];

function emptyExpense(projectId = null, overrides = {}) {
  return {
    projectId,
    category: EXPENSE_CATEGORIES[0],
    description: "",
    amount: "",
    currency: "$",
    date: todayInZone(),
    vendor: "",
    bankAccountId: null,
    reference: "",
    ...overrides,
  };
}

function expenseFromRow(row) {
  return {
    id: row.id,
    ownerUserId: row.user_id || null,
    projectId: row.project_id,
    category: row.category,
    description: row.description,
    amount: row.amount,
    currency: row.currency || "$",
    date: row.date,
    vendor: row.vendor || "",
    bankAccountId: row.bank_account_id || null,
    reference: row.reference || "",
  };
}

function expenseToRow(expense, userId) {
  return {
    project_id: expense.projectId || null,
    category: expense.category,
    description: expense.description,
    amount: parseMoney(expense.amount),
    currency: expense.currency || "$",
    date: expense.date,
    vendor: expense.vendor || "",
    bank_account_id: expense.bankAccountId || null,
    reference: expense.reference || "",
    user_id: userId,
  };
}

const PLANNER_STATUSES = [
  { id: "draft", label: "Draft" },
  { id: "proposal_sent", label: "Proposal Sent" },
  { id: "negotiating", label: "Negotiating" },
  { id: "approved", label: "Approved" },
  { id: "rejected", label: "Rejected" },
  { id: "converted", label: "Converted to Project" },
];

const PLANNER_STATUS_LABELS = PLANNER_STATUSES.reduce((map, s) => {
  map[s.id] = s.label;
  return map;
}, {});

// Departments used for Phase 4 department-budget distribution. Percentages
// are defaults only, the user can override every one of them per plan.
const PLANNER_DEPARTMENTS = [
  { id: "preproduction", label: "Pre-production", defaultPercent: 5 },
  { id: "storyboard", label: "Storyboard / Animatic", defaultPercent: 8 },
  { id: "character_design", label: "Character Design", defaultPercent: 8 },
  { id: "backgrounds", label: "Background Art", defaultPercent: 11 },
  { id: "layout", label: "Layout", defaultPercent: 10 },
  { id: "key_animation", label: "Key Animation", defaultPercent: 27 },
  { id: "cleanup", label: "In-between / Cleanup", defaultPercent: 13 },
  { id: "compositing", label: "Compositing", defaultPercent: 10 },
  { id: "editing", label: "Editing", defaultPercent: 5 },
  { id: "sound", label: "Sound", defaultPercent: 3 },
];

const CREW_RATE_TYPES = [
  { id: "per_shot", label: "Per shot" },
  { id: "per_second", label: "Per second" },
  { id: "per_hour", label: "Per hour" },
  { id: "per_day", label: "Per day" },
  { id: "fixed", label: "Fixed project fee" },
];

const CREW_AVAILABILITY_OPTIONS = [
  { id: "available", label: "Available" },
  { id: "partial", label: "Partially available" },
  { id: "unavailable", label: "Unavailable" },
];

// Maps a Team roster member onto a Planner crew-row shape. This is a
// snapshot, not a live reference: everything copied here stays editable
// per-plan afterward (a studio owner might pay someone a different rate
// on a rush job), but starting from the roster means the skill/dependability/
// capacity data entered once in Team doesn't have to be retyped by hand
// for every plan. teamMemberId is kept only so the row can show it's linked
// and so a "resync from roster" action is possible later - it's never
// required and a manually-typed row works exactly as before.
const TEAM_TO_CREW_RATE_TYPE = { hour: "per_hour", day: "per_day", shot: "per_shot", second: "per_second", fixed: "fixed" };
const TEAM_TO_CREW_AVAILABILITY = { available: "available", busy: "partial", unavailable: "unavailable" };
// TEAM_DEPARTMENT_OPTIONS stores full labels ("Character Design"),
// PLANNER_DEPARTMENTS keys off short ids ("character_design") - these are
// two independently-built lists (Team roster vs. Planner), not the same
// list twice, so a roster department has to be translated to the
// matching Planner id rather than passed through as-is. "Other" (Team's
// catch-all) has no Planner equivalent, and anything else unrecognized
// doesn't have a safe default either: silently dropping the member into
// Pre-production (or any real department) would misclassify them for
// department-level reporting with no visible sign anything was wrong.
// "unmapped" is a sentinel, not a real Planner department - it's
// deliberately left out of PLANNER_DEPARTMENTS so nothing budget-related
// picks it up, and the crew-row department dropdown surfaces it
// explicitly so a person makes a real choice instead of it hiding as a
// normal-looking department.
const TEAM_TO_PLANNER_DEPARTMENT = {
  "Pre-production": "preproduction",
  "Storyboard / Animatic": "storyboard",
  "Character Design": "character_design",
  "Background Art": "backgrounds",
  "Layout": "layout",
  "Key Animation": "key_animation",
  "In-between / Cleanup": "cleanup",
  "Compositing": "compositing",
  "Editing": "editing",
  "Sound": "sound",
};
function crewRowFromTeamMember(tm) {
  return {
    id: `c${Date.now()}`,
    teamMemberId: tm.id,
    name: tm.name || "",
    role: tm.role || "",
    department: TEAM_TO_PLANNER_DEPARTMENT[tm.department] || "unmapped",
    rateType: TEAM_TO_CREW_RATE_TYPE[tm.rateType] || "per_hour",
    rate: tm.rateAmount ? String(tm.rateAmount) : "",
    units: "",
    skillLevel: tm.skillLevel || 3,
    dependability: tm.dependabilityScore ?? 75,
    availability: TEAM_TO_CREW_AVAILABILITY[tm.availability] || "available",
    // Team's capacity is a general weekly/monthly figure (capacityValue +
    // capacityUnit, e.g. "40 hours/week"); the Planner's capacityUnits is
    // this plan's own cap, a different, plan-specific number. The roster
    // value is only a sensible starting point here, not the same field -
    // still fully editable, same as everything else on the row.
    capacityUnits: tm.capacityValue ? String(tm.capacityValue) : "",
    // When this row was snapshotted from the roster (brief §22) - used
    // only to detect that the roster has since changed, never re-read
    // live. The Planner explicitly does NOT become a live view of Team
    // data; see the staleness check in PlannerWorkspace below.
    snapshotAt: new Date().toISOString(),
  };
}

const SKILL_LEVELS = [
  { value: 1, label: "1 · Beginner" },
  { value: 2, label: "2 · Junior" },
  { value: 3, label: "3 · Intermediate" },
  { value: 4, label: "4 · Senior" },
  { value: 5, label: "5 · Expert" },
];

// TeamMemberEditor tab structure (brief §20). Grouped by what's already
// adjacent in the form rather than forced into the brief's exact section
// list, specifically so this restructure only wraps existing blocks in
// {activeTab === ... && (...)} rather than physically relocating any of
// them - lower risk than a real reorder, at the cost of Dependability
// living under Availability instead of Performance. requiresExisting
// tabs (Portfolio/Performance) have nothing to show for a member that
// hasn't been saved yet, same as those sections always have.
const TEAM_MEMBER_EDITOR_TABS = [
  { id: "overview", label: "Overview" },
  { id: "skills", label: "Skills & Experience" },
  { id: "rates", label: "Rates" },
  { id: "freelancer", label: "Freelancer" },
  { id: "nda", label: "NDA", requiresExisting: true },
  { id: "payments", label: "Payments" },
  { id: "availability", label: "Availability" },
  { id: "portfolio", label: "Portfolio", requiresExisting: true },
  { id: "performance", label: "Performance", requiresExisting: true },
];

// Compares a saved crew row against what crewRowFromTeamMember would
// produce from the roster TODAY, without ever writing anything back
// automatically (brief §22: Planner stays a deliberate snapshot, not a
// live view). Returns null when there's nothing to say (row isn't linked
// to a roster member, or that member no longer exists) - otherwise a
// { archived, diffs } summary for the UI to show a "changed since" note
// and let the user apply specific fields, one at a time, on request.
const CREW_STALENESS_FIELDS = [
  ["name", "Name"],
  ["role", "Role"],
  ["department", "Department"],
  ["rateType", "Rate type"],
  ["rate", "Rate"],
  ["skillLevel", "Skill level"],
  ["dependability", "Dependability"],
  ["availability", "Availability"],
  ["capacityUnits", "Capacity"],
];
function computeCrewStaleness(row, teamMembers) {
  if (!row.teamMemberId) return null;
  const tm = (teamMembers || []).find((m) => m.id === row.teamMemberId);
  if (!tm) return null;
  const fresh = crewRowFromTeamMember(tm);
  const diffs = CREW_STALENESS_FIELDS.filter(([field]) => String(fresh[field]) !== String(row[field] ?? "")).map(
    ([field, label]) => ({ field, label, newValue: fresh[field] })
  );
  return { archived: tm.status === "archived", diffs };
}

// Phase 3 — built-in starting templates. These are not stored server-side;
// a user's own saved templates (Phase 11) live in planner_templates and are
// merged with this list when picking a starting point for a new plan.
const BUILT_IN_PLANNER_TEMPLATES = [
  {
    id: "builtin_anime_trailer",
    builtin: true,
    name: "Anime Trailer",
    projectType: "Anime Trailer",
    targetProfitPercent: 25,
    departmentAllocations: null, // falls back to PLANNER_DEPARTMENTS defaults
    scope: { complexity: "medium", targetFps: 24 },
  },
  {
    id: "builtin_anime_short",
    builtin: true,
    name: "Anime Short",
    projectType: "Anime Short",
    targetProfitPercent: 25,
    departmentAllocations: null,
    scope: { complexity: "medium", targetFps: 24 },
  },
  {
    id: "builtin_commercial",
    builtin: true,
    name: "Commercial",
    projectType: "Commercial",
    targetProfitPercent: 30,
    departmentAllocations: {
      preproduction: 8, storyboard: 10, character_design: 4, backgrounds: 10,
      layout: 8, key_animation: 20, cleanup: 12, compositing: 15, editing: 8, sound: 5,
    },
    scope: { complexity: "low", targetFps: 24 },
  },
  {
    id: "builtin_music_video",
    builtin: true,
    name: "Music Video",
    projectType: "Music Video",
    targetProfitPercent: 25,
    departmentAllocations: {
      preproduction: 5, storyboard: 8, character_design: 6, backgrounds: 14,
      layout: 8, key_animation: 22, cleanup: 12, compositing: 14, editing: 6, sound: 5,
    },
    scope: { complexity: "medium", targetFps: 24 },
  },
  {
    id: "builtin_game_trailer",
    builtin: true,
    name: "Game Trailer",
    projectType: "Game Trailer",
    targetProfitPercent: 30,
    departmentAllocations: {
      preproduction: 5, storyboard: 7, character_design: 8, backgrounds: 8,
      layout: 7, key_animation: 25, cleanup: 12, compositing: 16, editing: 6, sound: 6,
    },
    scope: { complexity: "high", targetFps: 24 },
  },
  {
    id: "builtin_custom",
    builtin: true,
    name: "Custom",
    projectType: "",
    targetProfitPercent: 25,
    departmentAllocations: null,
    scope: {},
  },
];

function defaultDepartmentAllocations() {
  return PLANNER_DEPARTMENTS.reduce((map, d) => {
    map[d.id] = d.defaultPercent;
    return map;
  }, {});
}

function emptyBudgetPlanner(overrides = {}) {
  return {
    name: "",
    clientName: "",
    projectType: "",
    budget: "",
    currency: "$",
    targetProfitPercent: runtime.plannerDefaults.profitPercent,
    notes: "",
    status: "draft",
    deadline: "",
    startDate: "",
    contingencyPercent: runtime.plannerDefaults.contingencyPercent,
    departmentAllocations: defaultDepartmentAllocations(),
    crew: [],
    scope: {
      complexity: "medium",
      durationSeconds: "",
      estimatedShots: "",
      characters: "",
      backgrounds: "",
      targetFps: runtime.plannerDefaults.fps,
    },
    templateId: null,
    convertedProjectId: null,
    ...overrides,
  };
}

function budgetPlannerFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    clientName: row.client_name || "",
    projectType: row.project_type || "",
    budget: row.budget,
    currency: row.currency || "$",
    targetProfitPercent: row.target_profit_percent,
    notes: row.notes || "",
    status: row.status || "draft",
    deadline: row.deadline || "",
    startDate: row.start_date || "",
    contingencyPercent: row.contingency_percent ?? 7,
    departmentAllocations: row.department_allocations || defaultDepartmentAllocations(),
    crew: row.crew || [],
    scope: row.scope || { complexity: "medium" },
    templateId: row.template_id || null,
    convertedProjectId: row.converted_project_id || null,
    createdAt: row.created_at,
  };
}

function budgetPlannerToRow(plan, userId) {
  return {
    name: plan.name || "Untitled plan",
    client_name: plan.clientName,
    project_type: plan.projectType,
    budget: parseMoney(plan.budget),
    currency: plan.currency || "$",
    target_profit_percent: parseMoney(plan.targetProfitPercent),
    notes: plan.notes,
    status: plan.status || "draft",
    deadline: plan.deadline || null,
    start_date: plan.startDate || null,
    contingency_percent: parseMoney(plan.contingencyPercent),
    department_allocations: plan.departmentAllocations || defaultDepartmentAllocations(),
    crew: plan.crew || [],
    scope: plan.scope || {},
    template_id: plan.templateId || null,
    converted_project_id: plan.convertedProjectId || null,
    user_id: userId,
  };
}

function plannerTemplateFromRow(row) {
  return {
    id: row.id,
    builtin: false,
    name: row.name,
    projectType: row.project_type || "",
    targetProfitPercent: row.target_profit_percent,
    departmentAllocations: row.department_allocations || null,
    crew: row.crew || [],
    scope: row.scope || {},
    createdAt: row.created_at,
  };
}

function plannerTemplateToRow(template, userId) {
  return {
    name: template.name || "Untitled template",
    project_type: template.projectType || "",
    target_profit_percent: parseMoney(template.targetProfitPercent),
    department_allocations: template.departmentAllocations || null,
    crew: template.crew || [],
    scope: template.scope || {},
    user_id: userId,
  };
}

// Phase 5: live recalculation, this is the math the whole planner hinges on.
// Budget is treated as the client-facing price; production budget is what's
// left to actually spend once the target profit is carved out.
function computeBudgetPlan(plan) {
  const budget = parseMoney(plan.budget);
  const profitPercent = parseMoney(plan.targetProfitPercent);
  const profit = budget * (profitPercent / 100);
  const productionBudget = budget - profit;
  let health = "green";
  if (profitPercent < 10) health = "red";
  else if (profitPercent < 20) health = "yellow";
  return { budget, profitPercent, profit, productionBudget, health };
}

// ---------------------------------------------------------------------------
// Planner engine
// One chain, and everything else derives from it:
//   client price -> your profit -> production budget -> safety reserve
//   -> money you can spend -> split by department -> committed to people -> left
// Pure functions only. The screen reads computePlanSummary() and nothing else,
// so there is exactly one place where any number on the page comes from.
// ---------------------------------------------------------------------------

const PLANNER_OVER_TOLERANCE = 0.5; // currency units; avoids "over by $0.00" from rounding
const PLANNER_VERDICT_COLORS = { empty: "#8b9a98", good: "#3DDC84", watch: "#F2A65A", over: "#FF4D4D" };

function moneyWhole(cur, n) {
  const v = Math.round(Math.abs(n) || 0);
  return `${n < 0 && v !== 0 ? "-" : ""}${cur}${cur.length > 1 ? " " : ""}${v.toLocaleString()}`;
}

// Whole numbers stay clean ($900), real cents are kept ($2.50) - for rates and per-person costs.
function moneyFlex(cur, n) {
  const v = Math.abs(n) || 0;
  const text = Number.isInteger(Math.round(v * 100) / 100) && Math.round(v * 100) % 100 === 0
    ? Math.round(v).toLocaleString()
    : v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? "-" : ""}${cur}${cur.length > 1 ? " " : ""}${text}`;
}

function recommendedContingencyPercent(complexity) {
  if (complexity === "high" || complexity === "very_high") return 10;
  if (complexity === "medium") return 7.5;
  return 5;
}

function computeCrewMemberCost(person) {
  const rate = parseMoney(person.rate);
  const units = parseMoney(person.units);
  if (person.rateType === "fixed") return rate;
  return rate * units;
}

function computeTotalCrewCost(crew) {
  return (crew || []).reduce((sum, p) => sum + computeCrewMemberCost(p), 0);
}

// Wording for the quantity next to each pay type ("30 shots x $20").
const CREW_UNIT_LABELS = { per_shot: "shots", per_second: "seconds", per_hour: "hours", per_day: "days", fixed: "" };

function computeCrewCapacityState(person) {
  const capacity = parseMoney(person.capacityUnits);
  const assigned = parseMoney(person.units);
  if (!capacity) return { state: "unknown" };
  if (assigned > capacity) return { state: "over", overBy: assigned - capacity };
  return { state: "ok" };
}

function dependabilityLabel(value) {
  const v = parseMoney(value);
  if (v >= 90) return "Highly dependable";
  if (v >= 75) return "Reliable";
  if (v >= 60) return "Variable";
  return "Risky";
}

// --- Department split -------------------------------------------------------
// Stored allocations may not add up to 100 (older plans, hand edits). The
// planner always works from a normalized copy, so the split can never be
// "96% allocated" - it is 100% by construction.
function normalizeAllocations(allocations) {
  const raw = {};
  let total = 0;
  PLANNER_DEPARTMENTS.forEach((d) => {
    const v = Math.max(0, parseMoney((allocations || {})[d.id]));
    raw[d.id] = v;
    total += v;
  });
  const out = {};
  PLANNER_DEPARTMENTS.forEach((d) => {
    out[d.id] = total > 0 ? (raw[d.id] / total) * 100 : d.defaultPercent;
  });
  return out;
}

// 2-decimal percentages that still add up to exactly 100.
function roundAllocations(map, anchorId) {
  const out = {};
  let sum = 0;
  PLANNER_DEPARTMENTS.forEach((d) => {
    out[d.id] = Math.round(map[d.id] * 100) / 100;
    sum += out[d.id];
  });
  const drift = Math.round((100 - sum) * 100) / 100;
  if (drift !== 0) {
    const target = PLANNER_DEPARTMENTS.filter((d) => d.id !== anchorId).sort((a, b) => out[b.id] - out[a.id])[0];
    out[target.id] = Math.round((out[target.id] + drift) * 100) / 100;
  }
  return out;
}

// Give one department a new share; the others shrink or grow in proportion so
// the total stays 100%. This is what makes "edit one row" safe.
function rebalanceAllocations(allocations, deptId, newPercent) {
  const norm = normalizeAllocations(allocations);
  const pct = Math.min(100, Math.max(0, newPercent));
  const others = PLANNER_DEPARTMENTS.filter((d) => d.id !== deptId);
  const othersTotal = others.reduce((s, d) => s + norm[d.id], 0);
  const remaining = 100 - pct;
  const next = { [deptId]: pct };
  others.forEach((d) => {
    next[d.id] = othersTotal > 0 ? (norm[d.id] * remaining) / othersTotal : remaining / others.length;
  });
  return roundAllocations(next, deptId);
}

// Pays for one department's crew overspend using money that isn't committed
// yet: unstaffed departments first, then unspent room in staffed ones. Returns
// new allocation percentages, or null if there isn't enough room.
function coverDepartmentOverspend(departments, spendable, deptId) {
  const dept = departments.find((d) => d.id === deptId);
  if (!dept || spendable <= 0) return null;
  const shortfall = dept.crewCost - dept.amount;
  const donors = departments
    .filter((d) => d.id !== deptId)
    .map((d) => ({ id: d.id, room: Math.max(0, d.amount - d.crewCost) }));
  const totalRoom = donors.reduce((s, d) => s + d.room, 0);
  if (shortfall <= 0 || totalRoom <= 0 || totalRoom + PLANNER_OVER_TOLERANCE < shortfall) return null;
  const amounts = {};
  departments.forEach((d) => { amounts[d.id] = d.amount; });
  amounts[deptId] = dept.crewCost;
  donors.forEach((d) => { amounts[d.id] -= (d.room / totalRoom) * shortfall; });
  const pct = {};
  PLANNER_DEPARTMENTS.forEach((d) => { pct[d.id] = (amounts[d.id] / spendable) * 100; });
  return roundAllocations(pct, deptId);
}

// --- Scope, complexity, timeline --------------------------------------------
function scopeShotsPerSecond(scope) {
  const shots = parseMoney(scope.estimatedShots);
  const duration = parseMoney(scope.durationSeconds);
  if (!shots || !duration) return null;
  return shots / duration;
}

function scopeBackgroundsPerSecond(scope) {
  const backgrounds = parseMoney(scope.backgrounds);
  const duration = parseMoney(scope.durationSeconds);
  if (!backgrounds || !duration) return null;
  return backgrounds / duration;
}

// Starts from the complexity the user (or the template) picked, then nudges up
// for specific factors. Transparent and additive, so it can always explain itself.
const COMPLEXITY_BASE = { low: 1, medium: 2, high: 3, very_high: 4 };
function computeComplexityScore(scope) {
  const s = scope || {};
  let score = COMPLEXITY_BASE[s.complexity] || 1;
  const factors = [];
  const shotsPerSecond = scopeShotsPerSecond(s);
  if (shotsPerSecond !== null && shotsPerSecond > 3) { score += 0.5; factors.push("fast cutting (more than 3 shots per second)"); }
  if (parseMoney(s.characters) > 1) { score += 0.5; factors.push("several main characters"); }
  if (s.complexMovement) { score += 0.5; factors.push("complex movement"); }
  const bgPerSecond = scopeBackgroundsPerSecond(s);
  if (bgPerSecond !== null && bgPerSecond > 0.5) { score += 0.5; factors.push("many backgrounds"); }
  if (s.heavyEffects) { score += 0.5; factors.push("heavy effects"); }
  if (s.cameraMovement) { score += 0.5; factors.push("camera movement"); }
  if (s.dialogueHeavy) { score += 0.5; factors.push("lots of dialogue"); }
  let label = "Low";
  if (score >= 4) label = "Very High";
  else if (score >= 3) label = "High";
  else if (score >= 2) label = "Medium";
  return { score, label, factors };
}

// Share of the timeline each phase usually takes. Shown as percentages so the
// breakdown always adds up to 100% instead of pretending to day-level precision.
const TIMELINE_PHASES = [
  { id: "preproduction", label: "Pre-production", percent: 8 },
  { id: "storyboard", label: "Storyboard / Animatic", percent: 10 },
  { id: "design", label: "Design", percent: 8 },
  { id: "layout", label: "Layout", percent: 10 },
  { id: "animation", label: "Animation", percent: 28 },
  { id: "cleanup", label: "Cleanup", percent: 14 },
  { id: "backgrounds", label: "Backgrounds", percent: 8 },
  { id: "compositing", label: "Compositing", percent: 8 },
  { id: "editing", label: "Editing", percent: 4 },
  { id: "review", label: "Review / Revisions", percent: 2 },
];

// A rough range in working days, not a promise. Needs a shot count to say anything.
function computeTimelineEstimate(scope, staffedCount) {
  const shots = parseMoney(scope.estimatedShots);
  if (!shots) return null;
  const complexity = computeComplexityScore(scope).score;
  const people = Math.max(1, staffedCount || 1);
  const mid = Math.max(3, Math.round((shots * 0.6 * complexity) / Math.sqrt(people)));
  const low = Math.max(2, Math.round(mid * 0.8));
  const high = Math.max(low + 1, Math.round(mid * 1.3));
  return { mid, low, high, phases: TIMELINE_PHASES };
}

// Weekdays from start to deadline, both included. Compared against an estimate
// that is also in working days.
function workingDaysBetween(startDate, endDate) {
  if (!startDate || !endDate) return null;
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (isNaN(start) || isNaN(end)) return null;
  if (end < start) return 0;
  let count = 0;
  const day = new Date(start);
  for (let i = 0; i < 3650 && day <= end; i += 1) {
    const dow = day.getUTCDay();
    if (dow !== 0 && dow !== 6) count += 1;
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return count;
}

function computeDeadlineRisk(timeline, availableDays) {
  if (!timeline || availableDays === null || availableDays === undefined) return { state: "unknown" };
  if (availableDays >= timeline.high) return { state: "healthy", availableDays };
  if (availableDays >= timeline.mid) return { state: "tight", availableDays };
  return { state: "risk", availableDays };
}

// --- The summary the screen reads --------------------------------------------
function computePlanSummary(plan, options = {}) {
  const hasProAccess = options.hasProAccess !== false;
  const cur = plan.currency || "$";
  const crew = plan.crew || [];
  const scope = plan.scope || {};
  const { budget, profitPercent, profit, productionBudget } = computeBudgetPlan(plan);

  const complexity = computeComplexityScore(scope);
  const recommendedReservePercent = recommendedContingencyPercent(complexity.label.toLowerCase().replace(" ", "_"));
  const reservePercent = Math.min(100, Math.max(0, parseMoney(plan.contingencyPercent)));
  const reserve = productionBudget * (reservePercent / 100);
  const spendable = Math.max(0, productionBudget - reserve);

  const allocations = normalizeAllocations(plan.departmentAllocations);
  const committed = computeTotalCrewCost(crew);
  const knownIds = new Set(PLANNER_DEPARTMENTS.map((d) => d.id));
  const unmappedPeople = crew.filter((p) => !knownIds.has(p.department));
  const unmappedCost = computeTotalCrewCost(unmappedPeople);

  const departments = PLANNER_DEPARTMENTS.map((dept) => {
    const people = crew.filter((p) => p.department === dept.id);
    const amount = (allocations[dept.id] / 100) * spendable;
    const crewCost = computeTotalCrewCost(people);
    let state = "none";
    if (people.length > 0) {
      state = "ok";
      if (crewCost > amount + PLANNER_OVER_TOLERANCE) state = "over";
      else if (crewCost > 0 && crewCost >= amount * 0.9) state = "close";
    }
    return { ...dept, percent: allocations[dept.id], amount, crewCost, people: people.length, left: amount - crewCost, state };
  });

  // Staffed departments count at their real cost; the rest at their planned amount.
  const projectedCost = departments.reduce((s, d) => s + (d.crewCost > 0 ? d.crewCost : d.amount), 0) + unmappedCost;
  const projectedProfit = budget - projectedCost - reserve;
  const overBy = Math.max(0, projectedCost - spendable);
  // "Over budget" is reserved for when the people already added cost more than
  // everything you can spend. One department running hot while the total still
  // fits is a rebalance, not a problem.
  const hardOver = committed > spendable + PLANNER_OVER_TOLERANCE;
  const priceDenominator = (1 - profitPercent / 100) * (1 - reservePercent / 100);
  const priceForTeam = priceDenominator > 0 ? projectedCost / priceDenominator : null;

  const staffedCrewCount = crew.filter((p) => computeCrewMemberCost(p) > 0).length;
  const timeline = hasProAccess ? computeTimelineEstimate(scope, staffedCrewCount) : null;
  // Days already gone can't be used: count from today when the start date is in the past.
  const today = todayInZone();
  const availableDays = workingDaysBetween(plan.startDate && plan.startDate < today ? today : plan.startDate, plan.deadline);
  const deadlineRisk = computeDeadlineRisk(timeline, availableDays);

  const overDepts = departments.filter((d) => d.state === "over");
  const unstaffed = departments.filter((d) => d.people === 0 && d.amount > 0);
  const staffedDeptCount = departments.filter((d) => d.people > 0).length;
  const fmt = (n) => moneyWhole(cur, n);

  // --- One verdict, one next action ---
  let verdict;
  if (budget <= 0) {
    verdict = {
      state: "empty", short: "Add budget",
      headline: "Start with what the client is paying",
      detail: "Enter the client's budget above and the planner works out everything else.",
    };
  } else if (hardOver) {
    const worst = [...overDepts].sort((a, b) => (b.crewCost - b.amount) - (a.crewCost - a.amount))[0];
    verdict = {
      state: "over", short: "Over budget",
      headline: `Over budget by ${fmt(overBy)}`,
      detail: projectedProfit >= 0
        ? `At these rates you'd keep about ${fmt(projectedProfit)} instead of ${fmt(profit)}.`
        : `At these rates you'd lose about ${fmt(-projectedProfit)}.`,
      action: `Bring crew costs down by ${fmt(overBy)}${worst ? ` (biggest overspend: ${worst.label}, ${fmt(worst.crewCost - worst.amount)} over)` : ""}, or charge at least ${priceForTeam ? fmt(priceForTeam) : "more"}.`,
    };
  } else if (unmappedPeople.length > 0) {
    const who = unmappedPeople[0].name || "Someone on your team";
    verdict = {
      state: "watch", short: "Pick a department",
      headline: `${who} needs a department`,
      detail: "Their cost isn't counted toward any department yet, so the numbers below are incomplete.",
      action: "Choose one in the Your team section.",
    };
  } else if (overDepts.length > 0) {
    const d = overDepts[0];
    const extra = d.crewCost - d.amount;
    const fixAllocations = coverDepartmentOverspend(departments, spendable, d.id);
    const unstaffedBefore = unstaffed.reduce((s, u) => s + u.amount, 0);
    const unstaffedAfter = fixAllocations ? unstaffed.reduce((s, u) => s + (fixAllocations[u.id] / 100) * spendable, 0) : 0;
    verdict = {
      state: "watch", short: "Rebalance",
      headline: `${d.label} is ${fmt(extra)} over its share`,
      detail: unstaffed.length > 0 && fixAllocations
        ? `Your total still fits. Moving the money leaves ${fmt(unstaffedAfter)} for departments nobody is assigned to yet, instead of ${fmt(unstaffedBefore)}.`
        : "Your total still fits, the money just needs to move.",
      action: fixAllocations ? "Move the difference from departments that have room." : `Raise ${d.label} in "Adjust split".`,
      fix: fixAllocations ? { label: `Move ${fmt(extra)} to ${d.label}`, allocations: fixAllocations } : null,
    };
  } else if (profitPercent < 10) {
    verdict = {
      state: "watch", short: "Thin margin",
      headline: `Only ${profitPercent}% profit`,
      detail: "That leaves very little room for revisions or surprises.",
      action: "Consider aiming for 20% or more.",
    };
  } else if (!hasProAccess) {
    verdict = {
      state: "good", short: "On track",
      headline: `You can spend ${fmt(spendable)} and keep ${fmt(profit)}`,
      detail: "Here's a suggested split. Adjust it if your project needs it.",
      action: "Save the plan when you're happy with it.",
    };
  } else if (crew.length === 0) {
    const top = [...unstaffed].sort((a, b) => b.amount - a.amount)[0];
    verdict = {
      state: "good", short: "On track",
      headline: `You can spend ${fmt(spendable)} and keep ${fmt(profit)}`,
      detail: "Here's a suggested split. Add the people you're hiring to see how the budget holds up.",
      action: top ? `Start with ${top.label}: you have ${fmt(top.amount)} for it.` : undefined,
    };
  } else if (unstaffed.length > 0) {
    const next = [...unstaffed].sort((a, b) => b.amount - a.amount)[0];
    verdict = {
      state: "good", short: "On track",
      headline: `On track: you'd keep about ${fmt(projectedProfit)}`,
      detail: `${staffedDeptCount} of ${departments.length} departments have someone assigned.`,
      action: `Find someone for ${next.label}: you have ${fmt(next.amount)} for it.`,
    };
  } else {
    verdict = {
      state: "good", short: "Ready",
      headline: `Looking good: you'd keep about ${fmt(projectedProfit)}`,
      detail: "Everyone is assigned and it fits the budget.",
      action: "Save the plan. When the client says yes, convert it to a project.",
    };
  }

  // --- Secondary checks, shown only when the person expands them ---
  const notes = [];
  overDepts.forEach((d) => notes.push({ level: "red", text: `${d.label}: crew costs are ${fmt(d.crewCost - d.amount)} over its share.` }));
  crew.forEach((p) => {
    const who = p.name || "Someone on the team";
    const capacity = computeCrewCapacityState(p);
    if (capacity.state === "over") notes.push({ level: "red", text: `${who} is booked for ${capacity.overBy} more ${CREW_UNIT_LABELS[p.rateType] || "units"} than their limit.` });
    if (!knownIds.has(p.department)) notes.push({ level: "yellow", text: `${who} has no department yet, so their cost isn't counted in any department.` });
    if (p.rateType !== "fixed" && parseMoney(p.rate) > 0 && !parseMoney(p.units)) notes.push({ level: "yellow", text: `${who}: add how many ${CREW_UNIT_LABELS[p.rateType] || "units"} so their cost counts.` });
  });
  if (reservePercent <= 0) notes.push({ level: "yellow", text: "No safety reserve: any revision comes straight out of your profit." });
  else if (reservePercent < recommendedReservePercent - 1.5) notes.push({ level: "yellow", text: `Safety reserve is ${reservePercent}%. We'd suggest ${recommendedReservePercent}% for a ${complexity.label} job.` });
  if (deadlineRisk.state === "risk") notes.push({ level: "red", text: `Deadline: roughly ${timeline.low}-${timeline.high} working days needed, only ${availableDays} available.` });
  else if (deadlineRisk.state === "tight") notes.push({ level: "yellow", text: `Deadline is tight: ${availableDays} working days available for roughly ${timeline.low}-${timeline.high}.` });
  else if (deadlineRisk.state === "healthy") notes.push({ level: "info", text: `Schedule looks comfortable: ${availableDays} working days available.` });
  if (hasProAccess && crew.length > 0 && unstaffed.length > 0) {
    notes.push({ level: "info", text: `No one assigned yet: ${unstaffed.map((d) => d.label).join(", ")}.` });
  }

  return {
    cur, budget, profitPercent, profit, productionBudget,
    reservePercent, reserve, recommendedReservePercent, spendable,
    departments, committed, left: spendable - committed,
    projectedCost, projectedProfit, priceForTeam, overBy,
    complexity, timeline, availableDays, deadlineRisk,
    verdict, notes,
  };
}

const AVAILABILITY_OPTIONS = ["available", "busy", "unavailable"];
const AVAILABILITY_LABELS = {
  available: "Available",
  busy: "Partially available",
  unavailable: "Unavailable",
};
const AVAILABILITY_COLORS = {
  available: "#3DDC84",
  busy: "#F2A65A",
  unavailable: "#FF4D4D",
};

// Kept in sync with the department list the Planner's crew allocator
// expects (see planner_crew_allocation.txt / planner_rm.txt Phase 4).
const TEAM_DEPARTMENT_OPTIONS = [
  "Pre-production",
  "Storyboard / Animatic",
  "Character Design",
  "Background Art",
  "Layout",
  "Key Animation",
  "In-between / Cleanup",
  "Compositing",
  "Editing",
  "Sound",
  "Other",
];

// Common production skills. Crew members aren't limited to this list -
// the editor lets someone add a custom skill too.
const TEAM_SKILL_OPTIONS = [
  "Storyboard",
  "Layout",
  "Key Animation",
  "Character Animation",
  "Inbetween",
  "Cleanup",
  "Backgrounds",
  "Compositing",
  "Effects",
  "Editing",
  "Motion Graphics",
  "Illustration",
  "Sound",
];

const RATE_TYPE_OPTIONS = [
  { value: "hour", label: "Per hour" },
  { value: "day", label: "Per day" },
  { value: "shot", label: "Per shot" },
  { value: "second", label: "Per second" },
  { value: "fixed", label: "Fixed project fee" },
];

const CAPACITY_UNIT_OPTIONS = [
  "hours/week",
  "days/week",
  "shots/week",
];

const SKILL_LEVEL_LABELS = {
  1: "Beginner",
  2: "Junior",
  3: "Intermediate",
  4: "Senior",
  5: "Expert",
};

function skillLevelLabel(level) {
  return SKILL_LEVEL_LABELS[level] || "Intermediate";
}

// "★★★★☆ 4.8" - a simple 5-star visual for a rating out of 5. Used for
// both external (Upwork) and internal ratings, but never mixes the two:
// each call site passes one rating from one source, and the two are
// always labelled separately (brief §15/§38 - never a blended score).
function starRating(rating) {
  const n = Math.max(0, Math.min(5, Number(rating) || 0));
  const full = Math.round(n);
  return "\u2605".repeat(full) + "\u2606".repeat(5 - full);
}

// Tiers per planner_crew_allocation.txt section 6.
function dependabilityTier(score) {
  const n = Number(score);
  if (n >= 90) return { label: "Highly dependable", color: "#3DDC84" };
  if (n >= 75) return { label: "Reliable", color: "#7FE0D0" };
  if (n >= 60) return { label: "Variable", color: "#F2A65A" };
  return { label: "Risky", color: "#FF4D4D" };
}

function rateTypeLabel(rateType) {
  return RATE_TYPE_OPTIONS.find((o) => o.value === rateType)?.label || "Per hour";
}

// Human-readable rate, e.g. "$150/shot" or "$2,400 fixed fee".
// Falls back to the legacy free-text rate note when no structured
// amount has been entered yet, so old data still displays sensibly.
function formatMemberRate(member, currencySymbol) {
  const cur = currencySymbol || "$";
  const amount = Number(member.rateAmount) || 0;
  if (amount > 0) {
    const suffix = { hour: "/hr", day: "/day", shot: "/shot", second: "/sec", fixed: " fixed" }[
      member.rateType || "hour"
    ];
    return `${cur}${formatMoney(amount)}${suffix}`;
  }
  return member.rate || "";
}

// Names that more than one roster member (active or archived) shares.
// UUID is always the real identity, but wherever a human has to pick a
// name out of a list, a shared name needs a second cue or they can't
// tell the two people apart. Case/whitespace-insensitive, matching how
// the legacy assign-by-name fallback itself compares names.
function findDuplicateMemberNames(teamMembers) {
  const counts = new Map();
  for (const m of teamMembers) {
    const key = (m.name || "").trim().toLowerCase();
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([key]) => key));
}

// Label for a team member in a picker: appends a disambiguator (role,
// else email, else the id's first 8 chars) only when their name collides
// with someone else's, so ordinary rosters stay uncluttered.
function disambiguatedMemberLabel(member, duplicateNames) {
  const base = member.name || "Untitled member";
  const key = base.trim().toLowerCase();
  if (!duplicateNames.has(key)) return base;
  const detail = member.role || member.email || `#${(member.id || "").slice(0, 8)}`;
  return `${base} (${detail})`;
}

function emptyTeamMember() {
  return {
    name: "",
    role: "",
    department: "",
    email: "",
    rate: "",
    rateType: "hour",
    rateAmount: 0,
    availability: "available",
    availableStartDate: "",
    availableEndDate: "",
    capacityValue: 0,
    capacityUnit: "hours/week",
    skills: [],
    skillLevel: 3,
    dependabilityScore: 80,
    defaultSpeedValue: 0,
    defaultSpeedUnit: "",
    notes: "",
    status: "active",
    archivedAt: null,
    memberType: "freelancer",
    rateCurrency: "$",
    upworkRating: null,
    upworkReviewCount: null,    paymentMethod: "",
    paymentCurrency: "",
    paymentCountry: "",
  };
}

function teamMemberFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    department: row.department || "",
    email: row.email,
    rate: row.rate,
    rateType: row.rate_type || "hour",
    rateAmount: row.rate_amount || 0,
    availability: row.availability || "available",
    availableStartDate: row.available_start_date || "",
    availableEndDate: row.available_end_date || "",
    capacityValue: row.capacity_value || 0,
    capacityUnit: row.capacity_unit || "hours/week",
    skills: Array.isArray(row.skills) ? row.skills : [],
    skillLevel: row.skill_level || 3,
    dependabilityScore: row.dependability_score ?? 80,
    defaultSpeedValue: row.default_speed_value || 0,
    defaultSpeedUnit: row.default_speed_unit || "",
    notes: row.notes,
    status: row.status || "active",
    archivedAt: row.archived_at || null,
    memberType: row.member_type || "freelancer",
    rateCurrency: row.rate_currency || "$",
    upworkRating: row.upwork_rating == null ? null : Number(row.upwork_rating),
    upworkReviewCount: row.upwork_review_count == null ? null : Number(row.upwork_review_count),    paymentMethod: row.payment_method || "",
    paymentCurrency: row.payment_currency || "",
    paymentCountry: row.payment_country || "",
  };
}

function teamMemberToRow(member, userId) {
  return {
    name: member.name,
    role: member.role,
    department: member.department || "",
    email: member.email,
    rate: member.rate,
    rate_type: member.rateType || "hour",
    rate_amount: Number(member.rateAmount) || 0,
    availability: member.availability || "available",
    available_start_date: member.availableStartDate || null,
    available_end_date: member.availableEndDate || null,
    capacity_value: Number(member.capacityValue) || 0,
    capacity_unit: member.capacityUnit || "hours/week",
    skills: Array.isArray(member.skills) ? member.skills : [],
    skill_level: Number(member.skillLevel) || 3,
    // `|| 80` previously coerced a genuine, deliberately-entered score of 0
    // into the default of 80. Use nullish coalescing so only a truly
    // missing value (null/undefined/NaN) falls back to the default.
    // An empty field (""/null) is "not entered" -> 80, while a deliberate 0 stays 0 (Number("") is 0, so
    // the blank case has to be checked before converting).
    dependability_score:
      member.dependabilityScore === "" || member.dependabilityScore == null || !Number.isFinite(Number(member.dependabilityScore))
        ? 80
        : Number(member.dependabilityScore),
    default_speed_value: Number(member.defaultSpeedValue) || 0,
    default_speed_unit: member.defaultSpeedUnit || "",
    notes: member.notes,
    user_id: userId,
    status: member.status || "active",
    archived_at: member.archivedAt || null,
    member_type: member.memberType === "internal" ? "internal" : "freelancer",
    rate_currency: member.rateCurrency || "$",
    // Upwork rating/review count are external, self-reported metadata -
    // never derived from or blended with internal reviews (brief §15).
    upwork_rating: member.upworkRating === "" || member.upworkRating == null ? null : Number(member.upworkRating),
    upwork_review_count:
      member.upworkReviewCount === "" || member.upworkReviewCount == null ? null : Number(member.upworkReviewCount),    payment_method: member.paymentMethod || "",
    payment_currency: member.paymentCurrency || "",
    payment_country: member.paymentCountry || "",
  };
}

// Masks a payment-details string for display outside of the direct edit
// field: keeps only the last 4 characters visible ("•••• 1234"), matching
// the brief's roster-card example. Never used to decide what gets sent to
// the server - purely a rendering helper.
function maskPaymentDetails(text) {
  const trimmed = (text || "").trim();
  if (!trimmed) return "";
  if (trimmed.length <= 4) return "\u2022\u2022\u2022\u2022";
  return `\u2022\u2022\u2022\u2022 ${trimmed.slice(-4)}`;
}

function paymentDetailsFromRow(row) {
  if (!row) return { accountHolderName: "", paymentDetails: "" };
  return {
    accountHolderName: row.account_holder_name || "",
    paymentDetails: row.payment_details || "",
  };
}

function paymentDetailsToRow(teamMemberId, userId, details) {
  return {
    team_member_id: teamMemberId,
    user_id: userId,
    account_holder_name: details.accountHolderName || "",
    payment_details: details.paymentDetails || "",
  };
}

function rateHistoryFromRow(row) {
  return {
    id: row.id,
    rateAmount: row.rate_amount,
    rateType: row.rate_type,
    rateCurrency: row.rate_currency || "$",
    effectiveDate: row.effective_date,
  };
}

function emptyPortfolioItem() {
  return {
    title: "",
    description: "",
    thumbnailUrl: "",
    externalUrl: "",
    rolePerformed: "",
    skillsDemonstrated: [],
    projectCategory: "",
    itemDate: "",
    clientName: "",
  };
}

function portfolioItemFromRow(row) {
  return {
    id: row.id,
    title: row.title || "",
    description: row.description || "",
    thumbnailUrl: row.thumbnail_url || "",
    externalUrl: row.external_url || "",
    rolePerformed: row.role_performed || "",
    skillsDemonstrated: Array.isArray(row.skills_demonstrated) ? row.skills_demonstrated : [],
    projectCategory: row.project_category || "",
    itemDate: row.item_date || "",
    clientName: row.client_name || "",
  };
}

function portfolioItemToRow(teamMemberId, userId, item) {
  return {
    team_member_id: teamMemberId,
    user_id: userId,
    title: item.title || "Untitled piece",
    description: item.description || "",
    thumbnail_url: item.thumbnailUrl || "",
    external_url: item.externalUrl || "",
    role_performed: item.rolePerformed || "",
    skills_demonstrated: Array.isArray(item.skillsDemonstrated) ? item.skillsDemonstrated : [],
    project_category: item.projectCategory || "",
    item_date: item.itemDate || null,
    client_name: item.clientName || "",
  };
}

function emptyReview() {
  return { rating: 5, reviewText: "", reviewer: "", reviewDate: todayInZone(), projectId: "" };
}

function reviewFromRow(row) {
  return {
    id: row.id,
    rating: row.rating,
    reviewText: row.review_text || "",
    reviewer: row.reviewer || "",
    reviewDate: row.review_date,
    projectId: row.project_id || "",
  };
}

function reviewToRow(teamMemberId, userId, review) {
  return {
    team_member_id: teamMemberId,
    user_id: userId,
    rating: Number(review.rating) || 5,
    review_text: review.reviewText || "",
    reviewer: review.reviewer || "",
    review_date: review.reviewDate || todayInZone(),
    project_id: review.projectId || null,
  };
}

// Internal reviews only, never blended with an external Upwork rating
// (brief §15/§38). null when there are no reviews yet, rather than
// pretending a 0-review average is a real score of 0.
function averageInternalRating(reviews) {
  if (!reviews || reviews.length === 0) return null;
  return reviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / reviews.length;
}

function computeMemberShots(member, cards, projects, teamMembers = []) {
  const matching = cards.filter((c) => {
    if (!member.name.trim()) return false;
    if (c.assignedMemberId) return c.assignedMemberId === member.id;
    const legacyName = (c.assignedTo || "").trim().toLowerCase();
    if (!legacyName) return false;
    const legacyMatches = teamMembers.filter((m) => (m.name || "").trim().toLowerCase() === legacyName);
    return legacyMatches.length === 1 && legacyMatches[0].id === member.id;
  });
  const withProjectNames = matching.map((c) => {
    const project = projects.find((p) => p.id === c.projectId);
    return { ...c, projectName: project?.name || "-", currency: project?.currency || "$" };
  });
  // Grouped by currency rather than summed into one number: a member can
  // easily be paid out of a USD project and a EUR project in the same
  // roster, and adding $100 + €100 and labelling the result "$200" is
  // simply wrong, not just imprecise. See brief §25.
  const addTo = (map, currency, amount) => {
    map[currency] = (map[currency] || 0) + amount;
    return map;
  };
  const pendingByCurrency = withProjectNames
    .filter((c) => !c.assignedPaid && parseMoney(c.assignedPay) > 0)
    .reduce((map, c) => addTo(map, c.currency, parseMoney(c.assignedPay)), {});
  const paidByCurrency = withProjectNames
    .filter((c) => c.assignedPaid && parseMoney(c.assignedPay) > 0)
    .reduce((map, c) => addTo(map, c.currency, parseMoney(c.assignedPay)), {});
  return { shots: withProjectNames, pendingByCurrency, paidByCurrency };
}

// "$120.00" / "€45.50 · $10.00" etc. — renders a {currency: amount} map as
// a compact string, one term per currency, so mixed-currency totals stay
// visibly separate instead of being silently combined.
function formatCurrencyTotals(byCurrency) {
  const entries = Object.entries(byCurrency).filter(([, amount]) => amount > 0);
  if (entries.length === 0) return null;
  return entries.map(([currency, amount]) => `${currency}${formatMoney(amount)}`).join(" \u00b7 ");
}

// Shots still relying on the legacy free-text assignedTo match (no
// assigned_member_id yet). Classifies each into:
//  - unique: exactly one roster member's name matches exactly
//    (case/whitespace-insensitive) -> a safe candidate to link
//  - ambiguous: more than one member matches -> a human has to pick
//  - unmatched: no member matches -> nothing to link automatically
// Never guesses between multiple same-named people (brief §5/§30).
function computeLegacyAssignmentMatches(cards, teamMembers) {
  const unresolved = cards.filter((c) => (c.assignedTo || "").trim() && !c.assignedMemberId);
  const unique = [];
  const ambiguous = [];
  const unmatched = [];
  for (const c of unresolved) {
    const name = c.assignedTo.trim().toLowerCase();
    const matches = teamMembers.filter((m) => (m.name || "").trim().toLowerCase() === name);
    if (matches.length === 1) unique.push({ card: c, member: matches[0] });
    else if (matches.length > 1) ambiguous.push({ card: c, candidates: matches });
    else unmatched.push({ card: c });
  }
  return { unique, ambiguous, unmatched };
}

// "YYYY-MM-DD" (dateSent/paidDate/deadline) parsed via `new Date(str)` is
// read as UTC midnight, which lands on the previous local calendar day for
// anyone west of UTC - and therefore the previous month, right at month
// boundaries. Route bare dates through parseLocalDateStr instead; full ISO
// timestamps (activity log entries) parse the same either way.
function monthKey(dateStr) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr || "")) return dateStr.slice(0, 7);
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return null;
  return todayInZone(d).slice(0, 7); // month in the studio's time zone
}

function lastSixMonthKeys() {
  const keys = [];
  const [ty, tm] = todayInZone().split("-").map(Number);
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(ty, tm - 1 - i, 1));
    keys.push({
      key: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
      label: d.toLocaleString(undefined, { month: "short", timeZone: "UTC" }),
    });
  }
  return keys;
}


function computeDashboardStats(projects, cards, leads) {
  const activeProjects = projects.filter((p) => !p.archived);
  // "Active leads" means outreach actually in progress: contacted but not
  // yet resolved. That excludes the untouched "New" pool (never contacted)
  // and every terminal outcome - No Response, Lost, Disqualified, Closed,
  // and Won (converted, no longer outreach). !isLeadStageTerminal() alone
  // used to leave "New" leads counted as active, since pool isn't a
  // terminal stage - only the true outreach stages should count. This
  // mirrors ACTIVE_OUTREACH_STAGE_IDS, the same definition the dashboard's
  // active-outreach breakdown already uses.
  const activeLeads = leads.filter((l) => !l.archivedAt && ACTIVE_OUTREACH_STAGE_IDS.includes(l.stage));
  const aiGeneratedLeadsCount = leads.filter((l) => !l.archivedAt && isAiGeneratedLead(l)).length;
  const dealsWon = leads.filter((l) => l.stage === "won").length;
  const dealsLost = leads.filter((l) => l.stage === "lost").length;

  const now = new Date();
  // BUG FIX: "YYYY-MM-DD" deadlines were parsed with `new Date(p.deadline)`,
  // which reads the string as UTC midnight - the previous local calendar day
  // for anyone west of UTC. Two separate errors compounded: the parse itself,
  // and diffing against a mid-day `now`, which made a deadline of *today*
  // come out negative and drop off the list entirely. Parse locally and diff
  // against local midnight, matching what computeFollowupStatus already does.
  const [tY, tM, tD] = todayInZone(now).split("-").map(Number);
  const todayUtc = Date.UTC(tY, tM - 1, tD); // today in the studio's zone, as a day number
  // Days from today to a project's deadline (negative = past), or null when it has none / isn't an open project.
  const daysToDeadline = (p) => {
    if (!p.deadline) return null;
    // A project whose shots are all delivered is not "due" any more.
    const projectShots = cards.filter((c) => c.projectId === p.id);
    if (projectShots.length > 0 && isProjectComplete(projectShots.map((s) => s.stage))) return null;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(p.deadline) ? p.deadline : (isNaN(new Date(p.deadline).getTime()) ? null : todayInZone(new Date(p.deadline)));
    if (!day) return null;
    const [dY, dM, dD] = day.split("-").map(Number);
    return Math.round((Date.UTC(dY, dM - 1, dD) - todayUtc) / 86400000);
  };
  const nearDeadline = activeProjects.filter((p) => { const d = daysToDeadline(p); return d !== null && d >= 0 && d <= 7; });
  // Past the deadline and not finished: these used to disappear from the dashboard altogether.
  const overdueProjects = activeProjects.filter((p) => { const d = daysToDeadline(p); return d !== null && d < 0; })
    .sort((a, b) => String(a.deadline).localeCompare(String(b.deadline)));

  const projectsCompleted = activeProjects.filter((p) => {
    const shots = cards.filter((c) => c.projectId === p.id);
    return isProjectComplete(shots.map((s) => s.stage));
  }).length;

  const thisMonth = now.getMonth();
  const thisYear = now.getFullYear();
  const lastMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastMonth = lastMonthDate.getMonth();
  const lastMonthYear = lastMonthDate.getFullYear();

  return {
    activeLeadsCount: activeLeads.length,
    aiGeneratedLeadsCount,
    activeProjectsCount: activeProjects.length,
    nearDeadline,
    overdueProjects,
    dealsWon,
    dealsLost,
    projectsCompleted,
    totalShots: cards.length,
  };
}

async function downloadInvoicePDF(invoice, project, settings = DEFAULT_SETTINGS) {
  const lang = normalizeLang(invoice.language);
  const ja = lang === "ja";
  const tx = invoiceT(lang);
  const { jsPDF } = await import("jspdf"); // ~heavy; only loaded when a PDF is actually requested
  const doc = ja ? new jsPDF({ compress: true }) : new jsPDF();
  if (ja) {
    // jsPDF's built-in fonts cannot draw Japanese. Never hand the client a PDF full of blank boxes: fail loudly instead.
    // eslint-disable-next-line react-hooks/rules-of-hooks -- useJapaneseFont is an async jsPDF font loader, not a React hook
    try { await useJapaneseFont(doc); }
    catch { throw new Error("The Japanese font could not be loaded, so the Japanese PDF was not created. Check your connection and try again."); }
  }
  // Japanese has no spaces for splitTextToSize to break on; English keeps jsPDF's own wrapping so English PDFs are unchanged.
  const wrap = (text, width) => (ja ? wrapMixed(doc, text, width) : doc.splitTextToSize(text, width));
  const oneLine = (text, width) => (ja ? wrapMixed(doc, text, width) : [text]);
  const balance = parseMoney(invoice.amount) - parseMoney(invoice.amountPaid);
  const cur = invoice.currency || settings.currencySymbol || "$";
  const left = 20;
  const right = 190;
  let y = 22;

  // --- Studio header: legal name, tagline, and registration details ---
  doc.setFontSize(18);
  doc.setTextColor(0);
  doc.text(settings.studioLegalName || settings.studioName || "Studio Kairegi", left, y);
  y += 7;

  doc.setFontSize(10);
  doc.setTextColor(100);
  if (settings.studioTagline) {
    doc.text(settings.studioTagline, left, y);
    y += 5.5;
  }
  if (settings.studioAddress) {
    const addrLines = wrap(settings.studioAddress, 105);
    doc.text(addrLines, left, y);
    y += addrLines.length * 4.5;
  }
  const studioTaxLine = [
    settings.studioTaxId ? tx("taxId", { value: settings.studioTaxId }) : "",
    settings.studioVatStatus ? tx("vat", { value: settings.studioVatStatus }) : "",
  ]
    .filter(Boolean)
    .join("   \u00b7   ");
  const studioContactLine = [settings.studioEmail, settings.studioPhone, settings.studioWebsite].filter(Boolean).join("   \u00b7   ");
  if (studioContactLine) {
    doc.text(studioContactLine, left, y);
    y += 5.5;
  }
  if (studioTaxLine) {
    doc.text(studioTaxLine, left, y);
    y += 4.5;
  }
  if (settings.studioEtimsNumber) {
    doc.text(tx("etims", { value: settings.studioEtimsNumber }), left, y);
    y += 4.5;
  }

  // --- Document title ---
  y += 8;
  doc.setFontSize(14);
  doc.setTextColor(0);
  const docType = invoice.docType || "invoice";
  const documentTitle = tx(`title.${docType}`) !== `title.${docType}` ? tx(`title.${docType}`) : tx("title.invoice");
  doc.text(documentTitle, left, y);
  y += 6;
  doc.setFontSize(10);
  doc.setTextColor(70);
  const referenceLabel = docType === "invoice" ? tx("ref.invoice") : tx("ref.other", { title: documentTitle });
  const paystackRef = invoiceRefFor(invoice);
  // The document's own reference number is always printed (it used to appear only once a Paystack payment existed).
  const refNumber = String(invoice.invoiceNumber || "").trim();
  let metaY = y;
  if (refNumber) { doc.text(tx("number", { value: refNumber }), left, metaY); metaY += 5; }
  if (paystackRef) { doc.text(`${referenceLabel}: ${paystackRef}`, left, metaY); metaY += 5; }
  const detailsTop = Math.max(y + 8, metaY + 3);

  // --- Left column: issue/due date and status ---
  // A receipt implies payment already happened, so it states when rather
  // than asking Paid/Unpaid; a proforma is "awaiting payment" rather than
  // flatly "Unpaid", since nothing was ever due yet at that stage.
  let statusLabel;
  if (docType === "receipt") {
    statusLabel = tx("status.received", { on: invoice.paidDate ? tx("status.receivedOn", { date: formatDocDate(invoice.paidDate, lang) }) : "" });
  } else if (docType === "proforma") {
    statusLabel = invoice.status === "paid" ? tx("status.paid") : tx("status.awaiting");
  } else {
    statusLabel = invoice.status === "paid" ? tx("status.paid") : tx("status.unpaid");
  }
  doc.setFontSize(10);
  doc.text(tx("issueDate", { value: formatDocDate(invoice.issueDate, lang) }), left, detailsTop);
  doc.text(tx("dueDate", { value: formatDocDate(invoice.dueDate, lang) }), left, detailsTop + 6);
  doc.text(tx("status", { value: statusLabel }), left, detailsTop + 12);
  const leftColBottom = detailsTop + 12;

  // --- Right column: bill-to, with the client's address/tax ID when on file ---
  let billY = detailsTop;
  const billToLines = oneLine(tx("billTo", { value: project?.client || "-" }), 60);
  doc.text(billToLines, 130, billY);
  billY += billToLines.length > 1 ? billToLines.length * 4.5 + 1.5 : 6;
  if (project?.clientAddress) {
    const clientAddrLines = wrap(project.clientAddress, 60);
    doc.text(clientAddrLines, 130, billY);
    billY += clientAddrLines.length * 4.5;
  }
  if (project?.clientTaxId) {
    doc.text(tx("taxId", { value: project.clientTaxId }), 130, billY);
    billY += 4.5;
  }
  const projectLines = oneLine(tx("project", { value: project?.name || "-" }), 60);
  doc.text(projectLines, 130, billY);
  const rightColBottom = billY + (projectLines.length - 1) * 4.5;

  const dividerY = Math.max(leftColBottom, rightColBottom) + 9;
  doc.setDrawColor(200);
  doc.line(left, dividerY, right, dividerY);

  doc.setFontSize(11);
  doc.setTextColor(0);
  const hasLineItems =
    invoice.amountMode === "items" && Array.isArray(invoice.lineItems) && invoice.lineItems.length > 0;
  let lineY;

  // Every block below flows onto a new page instead of running off the bottom of the first one.
  if (hasLineItems) {
    let rowY = dividerY + 10;
    const drawItemsHeader = () => {
      doc.setFontSize(11);
      doc.setTextColor(0);
      doc.text(tx("description"), left, rowY);
      doc.text(tx("qty"), 120, rowY, { align: "right" });
      doc.text(tx("unitPrice"), 150, rowY, { align: "right" });
      doc.text(tx("amount"), 170, rowY, { align: "right" });
      rowY += 8;
      doc.setFontSize(10);
    };
    drawItemsHeader();
    invoice.lineItems.forEach((li) => {
      const rowLines = wrap(li.description || "-", 85);
      const rowH = Math.max(rowLines.length, 1) * 6;
      if (rowY + rowH > PDF_PAGE_BOTTOM) {
        doc.addPage();
        rowY = PDF_PAGE_TOP;
        drawItemsHeader();
        doc.setTextColor(0);
      }
      const rowAmount = parseMoney(li.qty) * parseMoney(li.unitPrice);
      doc.text(rowLines, left, rowY);
      doc.text(String(li.qty ?? ""), 120, rowY, { align: "right" });
      doc.text(`${cur}${formatMoney(li.unitPrice)}`, 150, rowY, { align: "right" });
      doc.text(`${cur}${formatMoney(rowAmount)}`, 170, rowY, { align: "right" });
      rowY += rowH;
    });
    rowY += 4;
    // Keep the subtotal and the totals block together on one page.
    rowY = ensureSpace(doc, rowY, 40);
    doc.setFontSize(11);
    doc.setTextColor(0);
    doc.text(tx("subtotal"), 150, rowY, { align: "right" });
    doc.text(`${cur}${formatMoney(invoice.amount)}`, 170, rowY, { align: "right" });
    lineY = rowY + 10;
  } else {
    doc.text(tx("description"), left, dividerY + 10);
    doc.text(tx("amount"), 170, dividerY + 10, { align: "right" });
    doc.setFontSize(10);
    const descLines = wrap(invoice.description || tx("defaultDescription"), 140);
    doc.text(`${cur}${formatMoney(invoice.amount)}`, 170, dividerY + 18, { align: "right" });
    lineY = flowLines(doc, descLines, left, dividerY + 18, { pitch: 6 }) + 6;
  }

  lineY = ensureSpace(doc, lineY, 24);   // rule + amount paid + balance due
  doc.setDrawColor(200);
  doc.line(left, lineY, right, lineY);

  doc.setFontSize(10);
  doc.text(tx("amountPaid"), 130, lineY + 10);
  doc.text(`${cur}${formatMoney(invoice.amountPaid)}`, 170, lineY + 10, { align: "right" });
  doc.setFontSize(12);
  doc.text(tx("balanceDue"), 130, lineY + 20);
  doc.text(`${cur}${formatMoney(balance)}`, 170, lineY + 20, { align: "right" });

  doc.setFontSize(9);
  doc.setTextColor(130);
  const studioDisplayName = settings.studioLegalName || settings.studioName || "Studio Kairegi";
  const noteByType = {
    proforma: tx("note.proforma"),
    receipt: tx("note.receipt", { studio: studioDisplayName }),
    invoice: tx("note.invoice", { studio: studioDisplayName }),
  };
  let noteY = ensureSpace(doc, lineY + 40, 14);
  const payInstructions = (ja && settings.invoicePaymentInstructionsJa) || settings.invoicePaymentInstructions;
  const footerNote = (ja && settings.invoiceFooterNoteJa) || settings.invoiceFooterNote;
  if (payInstructions && docType !== "receipt") {
    doc.setTextColor(60);
    doc.setFontSize(10);
    doc.text(tx("howToPay"), left, noteY);
    doc.setFontSize(9);
    noteY = flowLines(doc, wrap(payInstructions, 170), left, noteY + 5, { pitch: 4 }) + 6;
  }
  doc.setTextColor(130);
  doc.setFontSize(9);
  noteY = flowLines(doc, wrap(noteByType[docType] || noteByType.invoice, 170), left, noteY, { pitch: 4 });
  if (footerNote) noteY = flowLines(doc, wrap(footerNote, 170), left, noteY + 3, { pitch: 4 });

  // --- Pay Now: a real link annotation to the secure hosted checkout. Created through the existing payment-link
  // RPC; if that fails (not an admin, Paystack not connected, offline) the PDF is still produced, without a button.
  const payLink = await requestPayLink(invoice, balance, { create: createCheckoutSession, origin: window.location.origin });
  if (payLink.ok) {
    let btnY = noteY + 10;
    if (btnY > 262) { doc.addPage(); btnY = PDF_PAGE_TOP; }
    drawPayNowButton(doc, payLink.url, { x: left, y: btnY, label: tx("payNow") });
    doc.setFontSize(8);
    doc.setTextColor(130);
    doc.text(oneLine(tx("payNowCaption"), 170), left, btnY + 17);
  }

  doc.save(invoicePdfFileName(invoice, { paystackRef, fallback: tx("fallbackFileName") }));
  // A document that should have had a Pay Now button but did not: say why instead of failing silently.
  const notice = payLinkFailureNotice(invoice, balance, payLink);
  if (notice) {
    console.warn("Pay Now link not added to PDF:", payLink.reason, payLink.message || "");
    return { payLinkNotice: notice };
  }
  return {};
}


function cardFromRow(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    client: row.client,
    rate: row.rate,
    due: row.due,
    priority: row.priority,
    notes: row.notes,
    stage: row.stage,
    reviewStatus: row.review_status || "in_progress",
    // Server-controlled internal QC/delivery state (cut review workflow). Read-only here:
    // cardToRow deliberately never writes it.
    workflowState: row.workflow_state || "in_progress",
    revisions: Array.isArray(row.revisions) ? row.revisions : [],
    revisionVersion: row.revision_version || 1,
    assignedTo: row.assigned_to || "",
    assignedMemberId: row.assigned_member_id || "",
    assignedPay: row.assigned_pay || "",
    assignedPaid: row.assigned_paid || false,
    shareToken: row.share_token || null,
    attachments: Array.isArray(row.attachments) ? row.attachments : [],
    deliverables: Array.isArray(row.deliverables) ? row.deliverables : [],
  };
}

function cardToRow(card, userId) {
  return {
    project_id: card.projectId,
    title: card.title,
    client: card.client,
    rate: card.rate,
    due: card.due,
    priority: card.priority,
    notes: card.notes,
    stage: card.stage,
    review_status: card.reviewStatus || "in_progress",
    revisions: card.revisions || [],
    revision_version: card.revisionVersion || 1,
    assigned_to: card.assignedTo || "",
    assigned_member_id: card.assignedMemberId || null,
    assigned_pay: parseMoney(card.assignedPay),
    assigned_paid: card.assignedPaid || false,
    share_token: card.shareToken || null,
    // Deliberately NOT including attachments (or deliverables, which was
    // already left out here) - both are mutated exclusively through their
    // own atomic append/remove RPCs (append_shot_file / remove_shot_file /
    // studio-drive-delete), which touch just the one changed entry. Writing
    // the whole locally-snapshotted array back on every ordinary shot save
    // (renaming it, moving its stage, editing notes, etc.) would silently
    // clobber anything a concurrent upload/removal - in this tab or
    // another - had appended or removed since this editor's form state was
    // last synced with the database. Omitting the key means Supabase's
    // partial UPDATE simply doesn't touch that column, leaving whatever's
    // actually in the database alone.
    user_id: userId,
  };
}

function shotFileName(card) {
  const slug = (card.title || "shot").trim().toLowerCase().replace(/\s+/g, "_");
  const version = String(card.revisionVersion || 1).padStart(2, "0");
  return `${slug}_${card.stage}_v${version}`;
}

function generateShotChecklist(count, projectId, client) {
  const total = Math.max(0, Math.min(500, parseInt(count, 10) || 0));
  const padWidth = Math.max(2, String(total).length);
  return Array.from({ length: total }, (_, i) => ({
    projectId,
    title: `Cut ${String(i + 1).padStart(padWidth, "0")}`,
    client: client || "",
    rate: "",
    due: "",
    priority: "normal",
    notes: "",
    stage: STAGES[0].id,
  }));
}

function emptyEmails() {
  return emptyEmailSlots(runtime.followupSchedule.length);
}

// A lead keeps its OWN email slots; they are padded up (never down) to the studio's
// schedule length, so changing the cadence never destroys a lead's emails.
function normalizeEmails(emails, scheduleLength = runtime.followupSchedule.length) {
  return normalizeEmailSlots(emails, scheduleLength);
}

// Where the conversation with a lead is happening (separate from `channel`, which is where the lead came from).
const CONTACT_CHANNELS = ["Email", "X", "Discord", "Instagram", "LinkedIn", "WhatsApp", "Telegram", "Other"];
const DEFAULT_CONTACT_CHANNEL = "Email";

function emptyLead(stage = "pool", channel = "") {
  return {
    companyName: "",
    contactPerson: "",
    email: "",
    website: "",
    country: "",
    billingAddress: "",
    taxId: "",
    notes: "",
    stage,
    channel,
    contactedVia: DEFAULT_CONTACT_CHANNEL,
    priority: "cold",
    needsFollowup: false,
    followupDate: "",
    lastContactedAt: null,
    activityLog: [],
    archivedAt: null,
    stageChangedAt: null,
    emails: emptyEmails(),
    proposedBudget: "",
    estimatedDeadline: "",
    projectNotes: "",
    // Why this lead ended where it did. Not a stage - see the
    // DISQUALIFY_REASONS/LOST_REASONS block above.
    outcomeReason: "",
    linkedProjectId: null,
  };
}

function leadFromRow(row) {
  return {
    id: row.id,
    ownerUserId: row.user_id || null, // email-send only accepts a CRM lead owned by the sender (see leadComposeTarget)
    companyName: row.company_name,
    contactPerson: row.contact_person,
    email: row.email,
    website: row.website,
    country: row.country,
    billingAddress: row.billing_address || "",
    taxId: row.tax_id || "",
    notes: row.notes,
    stage: row.stage,
    channel: row.channel || "",
    contactedVia: row.contacted_via || DEFAULT_CONTACT_CHANNEL,
    contactedViaSaved: row.contacted_via !== undefined, // true once the lead_contact_channel migration has run
    priority: row.priority || "warm",
    needsFollowup: row.needs_followup || false,
    followupDate: row.followup_date || "",
    lastContactedAt: row.last_contacted_at || null,
    activityLog: Array.isArray(row.activity_log) ? row.activity_log : [],
    archivedAt: row.archived_at || null,
    stageChangedAt: row.stage_changed_at || row.created_at || null,
    emails: normalizeEmails(row.emails),
    proposedBudget: row.proposed_budget,
    estimatedDeadline: row.estimated_deadline,
    projectNotes: row.project_notes,
    // outcome_reason is the field going forward; lost_reason is the old
    // lost-only column, kept as a read fallback so leads saved before
    // migration_audit_fixes_10.sql still show their reason. Both are
    // written on every save (see leadToRow), so they can't drift.
    outcomeReason: row.outcome_reason || row.lost_reason || "",
    linkedProjectId: row.linked_project_id,
    contactId: row.contact_id, // undefined until the contacts migration runs; leadToRow never writes it
    // Attribution written only by KairFlow Intelligence's database function; leadToRow never writes these.
    sourceKind: row.source_kind || "manual",
    intelProspectId: row.intel_prospect_id || null,
    createdBy: row.created_by || null,
    createdAt: row.created_at || null,
  };
}

function leadToRow(lead, userId) {
  return {
    company_name: lead.companyName,
    contact_person: lead.contactPerson,
    email: lead.email,
    website: lead.website,
    country: lead.country,
    billing_address: lead.billingAddress || "",
    tax_id: lead.taxId || "",
    notes: lead.notes,
    stage: lead.stage,
    channel: lead.channel || "",
    // Only written when it differs from the DB default (or the column is known to exist), so saves keep
    // working on a database that has not run the lead_contact_channel migration yet.
    ...((lead.contactedVia && lead.contactedVia !== DEFAULT_CONTACT_CHANNEL) || lead.contactedViaSaved
      ? { contacted_via: lead.contactedVia || DEFAULT_CONTACT_CHANNEL } : {}),
    priority: lead.priority || "warm",
    needs_followup: !!lead.needsFollowup,
    followup_date: lead.needsFollowup ? (lead.followupDate || null) : null,
    last_contacted_at: lead.lastContactedAt || null,
    activity_log: lead.activityLog || [],
    archived_at: lead.archivedAt || null,
    stage_changed_at: lead.stageChangedAt || null,
    emails: lead.emails,
    proposed_budget: lead.proposedBudget,
    estimated_deadline: lead.estimatedDeadline,
    project_notes: lead.projectNotes,
    outcome_reason: lead.outcomeReason || "",
    // Written in lockstep with outcome_reason so the legacy column never
    // holds a stale value that the read fallback above could resurrect
    // after someone clears the reason.
    lost_reason: lead.outcomeReason || "",
    linked_project_id: lead.linkedProjectId || null,
    user_id: userId,
  };
}

// ---- Lead lifecycle helpers (shared by the board, editor, and dashboard) ----

const STAGE_ACTIVITY_LABEL = {
  pool: "Moved back to New",
  cold_email: "Cold email sent",
  responded: "Lead responded",
  qualified: "Qualified",
  proposal: "Proposal sent",
  negotiation: "Entered negotiation",
  won: "Won",
  lost: "Marked lost",
  no_response: "No response after follow-ups",
  disqualified: "Disqualified",
  closed: "Closed",
};

// True if `lead` has a stage-change activity-log entry for `stageId` whose
// timestamp satisfies `matches(ts)`. Shared by the Outreach performance
// trend chart and the Cold email success rate funnel so both agree on what
// counts as e.g. "responded" or "won" - an actual logged stage-change
// event, not "the stage happens to be X right now" - instead of each
// re-deriving its own copy of this check against hardcoded label strings.
function hadStageEvent(lead, stageId, matches) {
  const note = STAGE_ACTIVITY_LABEL[stageId];
  return (lead.activityLog || []).some((a) => a.type === "stage_change" && a.note === note && matches(a.ts));
}

// Diffs the previous saved lead against the form about to be saved and
// returns new activity-log entries for anything meaningful that changed.
// Centralizing this in one place (called right before every save) means
// every stage/priority/follow-up/archive change gets logged automatically,
// without having to remember to log it at each call site.
function buildActivityEntries(oldLead, newLead) {
  const entries = [];
  const now = new Date().toISOString();
  if (!oldLead) {
    entries.push({ ts: now, type: "created", note: "Lead created" });
  } else {
    const oldEmails = normalizeEmails(oldLead.emails);
    const newEmails = normalizeEmails(newLead.emails);
    newEmails.forEach((em, i) => {
      if (em.sent && !oldEmails[i]?.sent) {
        const note = i === 0 ? "Initial cold email sent" : `${em.label} sent`;
        entries.push({ ts: now, type: "email_sent", note });
      }
    });
    if (oldLead.stage !== newLead.stage) {
      entries.push({
        ts: now,
        type: "stage_change",
        note: STAGE_ACTIVITY_LABEL[newLead.stage] || `Status changed to ${newLead.stage}`,
      });
    }
    // Logged as its own entry type, never as a stage_change - hadStageEvent
    // matches on stage_change notes, so folding a reason in here would
    // corrupt the dashboard funnel counts.
    if ((oldLead.outcomeReason || "") !== (newLead.outcomeReason || "")) {
      entries.push({
        ts: now,
        type: "outcome_reason",
        note: newLead.outcomeReason ? `Outcome reason: ${newLead.outcomeReason}` : "Outcome reason cleared",
      });
    }
    if (!oldLead.needsFollowup && newLead.needsFollowup) {
      entries.push({ ts: now, type: "followup_flag", note: newLead.followupDate ? `Marked as needing follow-up on ${formatShortDate(newLead.followupDate)}` : "Marked as needing follow-up" });
    } else if (oldLead.needsFollowup && newLead.needsFollowup && (oldLead.followupDate || "") !== (newLead.followupDate || "") && newLead.followupDate) {
      entries.push({ ts: now, type: "followup_flag", note: `Follow-up date set to ${formatShortDate(newLead.followupDate)}` });
    }
    if (oldLead.priority !== newLead.priority) {
      const p = LEAD_PRIORITIES.find((x) => x.id === newLead.priority);
      entries.push({ ts: now, type: "priority_change", note: `Priority set to ${p ? p.label : newLead.priority}` });
    }
    if (!oldLead.archivedAt && newLead.archivedAt) {
      entries.push({ ts: now, type: "archived", note: "Lead archived" });
    }
    if (oldLead.archivedAt && !newLead.archivedAt) {
      entries.push({ ts: now, type: "restored", note: "Lead restored" });
    }
  }
  return entries;
}

// "YYYY-MM-DD" parsed via `new Date(str)` is interpreted as UTC midnight,
// which reads as the previous calendar day for anyone west of UTC (all of
// North/South America). Parse the parts directly instead, so the date
// lands on local midnight of the intended calendar day.
function parseLocalDateStr(dateStr) {
  const [y, m, d] = (dateStr || "").split("-").map(Number);
  if (!y || !m || !d) return new Date(NaN);
  return new Date(y, m - 1, d);
}

// Given a lead and the studio's follow-up cadence, figures out what's next:
// which slot is due, when, and what the lead card/editor should say about
// it. Returns null once outreach is over (terminal stage, or all 5 emails
// already sent).
function computeFollowupStatus(lead, schedule = DEFAULT_FOLLOWUP_SCHEDULE) {
  const emails = normalizeEmails(lead.emails, schedule.length);
  const isTerminal = isLeadStageTerminal(lead.stage);
  const anchorStr = emails[0]?.dateSent;
  const lastSent = emails.filter((e) => e.sent && e.dateSent).map((e) => e.dateSent).sort().pop() || null;

  if (!anchorStr) {
    return {
      nextActionLabel: "Send initial email",
      dueLabel: null,
      lastContactedLabel: null,
      isDue: false,
      daysUntilDue: null,
    };
  }

  // Only slots inside the studio's schedule can be due; extra slots on older leads never are.
  const nextIndex = nextScheduledIndex(emails, schedule);
  if (isTerminal || nextIndex === -1) {
    return {
      nextActionLabel: nextIndex === -1 ? `No response after ${followupCountLabel(emails, schedule)}` : null,
      dueLabel: null,
      lastContactedLabel: lastSent ? formatShortDate(lastSent) : null,
      isDue: false,
      daysUntilDue: null,
    };
  }

  // Whole days between the due date and today in the studio's configured zone (same "today" as the
  // manual follow-up dates and tasks use), computed on UTC day numbers so DST can't shift it.
  const dayOffset = schedule[nextIndex]?.dayOffset ?? 0;
  const [aY, aM, aD] = String(anchorStr).slice(0, 10).split("-").map(Number);
  const [tY, tM, tD] = todayInZone().split("-").map(Number);
  const daysUntilDue = Math.round((Date.UTC(aY, aM - 1, aD + dayOffset) - Date.UTC(tY, tM - 1, tD)) / 86400000);

  let dueLabel;
  if (daysUntilDue < 0) dueLabel = `Follow-up overdue by ${Math.abs(daysUntilDue)}d`;
  else if (daysUntilDue === 0) dueLabel = "Follow-up due today";
  else dueLabel = `Follow-up in ${daysUntilDue}d`;

  return {
    nextActionLabel: emails[nextIndex]?.label || null,
    dueLabel,
    lastContactedLabel: lastSent ? formatShortDate(lastSent) : null,
    isDue: daysUntilDue <= 0,
    daysUntilDue,
  };
}

// Colour for the "Needs follow-up" tag: red once its date has passed, amber otherwise.
function followupTagColor(lead) {
  const state = manualFollowupState(lead, todayInZone());
  return state === "overdue" || state === "today" ? "#FF4D4D" : "#F2A65A";
}

function formatShortDate(dateStr) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || "") ? parseLocalDateStr(dateStr) : new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// ---- Smart duplicate detection ----
// Normalizes free-text so trivially different spellings of the same
// company/website compare as equal ("Example Studios Ltd" vs "example
// studios", "https://www.x.com/" vs "x.com").
function normalizeCompanyName(name) {
  return (name || "")
    .toLowerCase()
    .replace(/[.,]/g, "")
    .replace(/\b(ltd|llc|inc|studio|studios|games|co|corp|company)\b/g, "")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}

function normalizeWebsite(url) {
  return (url || "")
    .toLowerCase()
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "");
}

function normalizeEmailStr(email) {
  return (email || "").toLowerCase().trim();
}

// Returns possible duplicates of `form` among `leads` (excluding the lead
// being edited), each tagged with a confidence level so the UI can decide
// how loudly to warn. Very high/high confidence blocks a silent save; medium
// is a soft, dismissible hint.
function findPossibleDuplicates(form, leads, excludeId) {
  const email = normalizeEmailStr(form.email);
  const website = normalizeWebsite(form.website);
  const company = normalizeCompanyName(form.companyName);
  const contact = (form.contactPerson || "").toLowerCase().trim();
  if (!email && !website && !company) return [];

  const matches = [];
  for (const lead of leads) {
    if (!lead || lead.id === excludeId) continue;
    const leadEmail = normalizeEmailStr(lead.email);
    const leadWebsite = normalizeWebsite(lead.website);
    const leadCompany = normalizeCompanyName(lead.companyName);
    const leadContact = (lead.contactPerson || "").toLowerCase().trim();

    let confidence = null;
    if (email && leadEmail && email === leadEmail) confidence = "very_high";
    else if (website && leadWebsite && website === leadWebsite) confidence = "very_high";
    else if (company && leadCompany && company === leadCompany) {
      confidence = contact && leadContact && contact === leadContact ? "very_high" : "high";
    } else if (
      company &&
      leadCompany &&
      company.length >= 4 &&
      leadCompany.length >= 4 &&
      (company.startsWith(leadCompany) || leadCompany.startsWith(company))
    ) {
      confidence = "medium";
    }

    if (confidence) matches.push({ lead, confidence });
  }

  const rank = { very_high: 0, high: 1, medium: 2 };
  return matches.sort((a, b) => rank[a.confidence] - rank[b.confidence]);
}

function friendlyAuthError(err) {
  const msg = err?.message || "Something went wrong";
  const map = {
    "Invalid login credentials": "Incorrect email or password.",
    "User already registered": "An account already exists with that email.",
    "Password should be at least 6 characters.": "Password should be at least 6 characters.",
  };
  return map[msg] || msg;
}

const ClapperIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 8.5 20 5l.7 3.5L4 12z" />
    <path d="M3 8.5 20.5 12 19 20a1 1 0 0 1-1 .8H5a1 1 0 0 1-1-1z" />
    <path d="m7 6 3 3M12 5l3 3M17 4l3 3" />
  </svg>
);

const PlusIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M12 5v14M5 12h14" />
  </svg>
);

const TrashIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-8 0 1 13a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-13" />
  </svg>
);

const CloseIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <path d="m6 6 12 12M18 6 6 18" />
  </svg>
);

const BackIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="m15 18-6-6 6-6" />
  </svg>
);

const FolderIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />
  </svg>
);

const ArchiveIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="4" rx="1" />
    <path d="M5 8v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" />
    <path d="M10 12h4" />
  </svg>
);

const RestoreIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 12a9 9 0 1 0 3-6.7" />
    <path d="M3 4v5h5" />
  </svg>
);

const EditIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);

const SpinnerIcon = ({ size = 18 }) => (
  <svg className="kf-spin" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <path d="M12 3a9 9 0 1 0 9 9" />
  </svg>
);

const CopyIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="9" y="9" width="12" height="12" rx="2" />
    <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
  </svg>
);

const InvoiceIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M7 3h10a1 1 0 0 1 1 1v16l-3-2-2 2-2-2-2 2-3-2V4a1 1 0 0 1 1-1z" />
    <path d="M9 8h6M9 12h6M9 16h3" />
  </svg>
);

const TeamIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="9" cy="8" r="3" />
    <path d="M2 20c0-3.3 3.1-6 7-6s7 2.7 7 6" />
    <circle cx="17" cy="7" r="2.5" />
    <path d="M16 12.2c2.6.5 4.5 2.4 5 5.8" />
  </svg>
);

const DownloadIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 4v12m0 0-4-4m4 4 4-4M5 20h14" />
  </svg>
);

const SignOutIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <path d="m16 17 5-5-5-5" />
    <path d="M21 12H9" />
  </svg>
);

const LockIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <rect x="4" y="11" width="16" height="9" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

const InboxIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 4h16l2 11v5H2v-5L4 4z" />
    <path d="M2 15h6l2 3h4l2-3h6" />
  </svg>
);

const GearIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

const TargetIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="5" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
  </svg>
);

const CheckCircleIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" />
    <path d="m8 12 2.5 2.5L16 9" />
  </svg>
);

const XCircleIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" />
    <path d="m9 9 6 6m0-6-6 6" />
  </svg>
);

const ClockIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3.5 2" />
  </svg>
);

const PopOutIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="3" width="18" height="14" rx="2" />
    <rect x="12.5" y="10.5" width="7" height="5" rx="1.2" fill="currentColor" stroke="none" />
  </svg>
);

const ChartIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 20V11M12 20V4M20 20v-6" />
  </svg>
);

const TrendIcon = ({ direction = "up" }) => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    {direction === "up" ? <path d="M4 17 10 11 14 15 20 7M14 7h6v6" /> : <path d="M4 7 10 13 14 9 20 17M14 17h6v-6" />}
  </svg>
);

const BellIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 8a6 6 0 0 1 12 0c0 4 1.5 5.5 2 6H4c.5-.5 2-2 2-6Z" />
    <path d="M10 20a2 2 0 0 0 4 0" />
  </svg>
);

const CalendarIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3.5" y="5" width="17" height="16" rx="2.5" />
    <path d="M8 3v4M16 3v4M3.5 10h17" />
  </svg>
);

export default function ShotTracker() {
  const [session, setSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [inviteToken, setInviteToken] = useState(() => {
    const token = new URLSearchParams(window.location.search).get("studio-invite") || "";
    return /^[0-9a-f]{64}$/i.test(token) ? token.toLowerCase() : "";
  });
  const [invitePreview, setInvitePreview] = useState(null);
  const [inviteAcceptanceMessage, setInviteAcceptanceMessage] = useState("");
  const inviteAcceptanceInFlight = useRef("");
  const [authMode, setAuthMode] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.has("studio-invite") || params.get("signup") === "1" ? "signup" : "signin";
  });
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authNotice, setAuthNotice] = useState("");
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [newPassword, setNewPassword] = useState("");

  const [data, setData] = useState({
    projects: [],
    cards: [],
    leads: [],
    invoices: [],
    expenses: [],
    teamMembers: [],
    activity: [],
    budgetPlanners: [],
    plannerTemplates: [],
    pipelineLibrary: [],
  });
  const { projects, cards, leads, invoices, expenses, teamMembers, activity, budgetPlanners, plannerTemplates, pipelineLibrary } = data;
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  // Pushes the account's settings into the runtime config that module-level helpers read
  // (notification switches and sound, workweek, invoice prefixes, defaults for new records).
  useEffect(() => {
    applyRuntimeSettings(settings);
    Object.assign(DOC_TYPE_PREFIX, settings.invoicePrefixes);
  }, [settings]);

  const [fxRates, setFxRates] = useState({});
  const [fxUpdatedAt, setFxUpdatedAt] = useState(null);
  const [driveEmail, setDriveEmail] = useState(null);
  const [driveNotice, setDriveNotice] = useState("");
  // Shown when the project-card Drive shortcut is used before Drive is
  // connected. Kept separate from driveNotice (which only ever holds plain
  // post-OAuth-redirect text) since this one needs an action button.
  const [driveConnectPrompt, setDriveConnectPrompt] = useState(false);
  const [patreonEmail, setPatreonEmail] = useState(null);
  const [patreonIsPro, setPatreonIsPro] = useState(false);
  const [patreonConnected, setPatreonConnected] = useState(false);
  const [patreonNotice, setPatreonNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [payLinkInvoice, setPayLinkInvoice] = useState(null);
  const [showPaymentsLocked, setShowPaymentsLocked] = useState(false);
  const [workspace, setWorkspace] = useState("dashboard"); // Chat is a persistent floating tool, not a workspace.
  const [chatOpen, setChatOpen] = useState(false);
  const [chatUnreadCount, setChatUnreadCount] = useState(0);
  const [studioAccess, setStudioAccess] = useState(null);
  const [studioAccessReady, setStudioAccessReady] = useState(false);
  const [studioMemberships, setStudioMemberships] = useState([]);
  const [activeStudioOrganizationId, setActiveStudioOrganizationId] = useState("");
  const [chatTargetConversationId, setChatTargetConversationId] = useState(null);
  const [chatTargetMessageId, setChatTargetMessageId] = useState(null);
  const handleChatConversationChange = useCallback((id) => {
    if (id === null || id !== chatTargetConversationId) {
      setChatTargetConversationId(null);
      setChatTargetMessageId(null);
    }
  }, [chatTargetConversationId]);
  const [view, setView] = useState("projects");
  const [boardTab, setBoardTab] = useState("shots"); // "shots" | "invoices" | "activity"
  const [selectedProjectId, setSelectedProjectId] = useState(null);
  const [selectedActivityId, setSelectedActivityId] = useState(null);
  const [editingCard, setEditingCard] = useState(null);
  const [editingProject, setEditingProject] = useState(null);
  const [editingLead, setEditingLead] = useState(null);
  const [editingInvoice, setEditingInvoice] = useState(null);
  const [editingExpense, setEditingExpense] = useState(null);
  const [pickInvoiceProject, setPickInvoiceProject] = useState(false);
  const [editingBudgetPlanner, setEditingBudgetPlanner] = useState(null);
  const [plannerTab, setPlannerTab] = useState("plans");
  const [editingTeamMember, setEditingTeamMember] = useState(null);
  const [teamMemberSaveError, setTeamMemberSaveError] = useState("");
  const [teamsLoadError, setTeamsLoadError] = useState("");
  const loggingPaymentFor = useRef(new Set()); // shot ids currently mid-flight in handleLogShotExpense
  const [showMilestoneModal, setShowMilestoneModal] = useState(false);
  const [settingsReturnView, setSettingsReturnView] = useState("projects");
  const [showTutorial, setShowTutorial] = useState(false);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [tutorialHighlightTarget, setTutorialHighlightTarget] = useState(null);
  const [pendingLeadLinkId, setPendingLeadLinkId] = useState(null);
  const [projectError, setProjectError] = useState(""); // last project save/delete failure, shown in the editor
  const [dragOverStage, setDragOverStage] = useState(null);
  const [leadChannelFilter, setLeadChannelFilter] = useState("all");
  const [leadSearch, setLeadSearch] = useState("");
  const [openConversationRequest, setOpenConversationRequest] = useState(null); // lead timeline "Open email" -> Inbox conversation
  const [leadComposeModal, setLeadComposeModal] = useState(null); // CRM lead -> composer modal over the pipeline (never navigates to the Inbox)
  const [leadTimelineTick, setLeadTimelineTick] = useState(0);
  const [composeRequest, setComposeRequest] = useState(null); // CRM lead -> Inbox composer hand-off (see leadComposeTarget)
  const [crmTab, setCrmTab] = useState("pipeline"); // "pipeline" | "contacts" | "portfolio" | "intelligence" (CRM Intelligence lives inside the CRM module, only for the authorized admin)
  useEffect(() => { if (view !== "projects" || workspace !== "leads" || crmTab !== "inbox") setComposeRequest(null); }, [view, workspace, crmTab]); // never replay a CRM compose request after leaving Inbox
  const [leadStatusFilter, setLeadStatusFilter] = useState("all");
  const [leadPriorityFilter, setLeadPriorityFilter] = useState("all");
  const [leadFollowupFilter, setLeadFollowupFilter] = useState("all");
  const [leadSourceFilter, setLeadSourceFilter] = useState("all"); // "all" | "ai" (leads created by KairFlow Intelligence)
  const [showArchivedLeads, setShowArchivedLeads] = useState(false);
  const [leadError, setLeadError] = useState(""); // last lead save/move failure, shown until dismissed

  // Shared by the Kanban board columns and the archived-leads list, so
  // toggling "Show archived" doesn't leave the search/channel/priority/
  // status/follow-up filters looking live while actually doing nothing.
  const leadMatchesActiveFilters = (l) => {
    if (leadChannelFilter !== "all" && l.channel !== leadChannelFilter) return false;
    if (leadPriorityFilter !== "all" && l.priority !== leadPriorityFilter) return false;
    if (leadStatusFilter !== "all" && l.stage !== leadStatusFilter) return false;
    if (leadSourceFilter === "ai" && !isAiGeneratedLead(l)) return false;
    const searchText = leadSearch.trim().toLowerCase();
    if (searchText) {
      const haystack = [l.companyName, l.contactPerson, l.email, l.website, l.notes]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(searchText)) return false;
    }
    if (leadFollowupFilter !== "all") {
      const status = computeFollowupStatus(l, settings.followupSchedule || DEFAULT_FOLLOWUP_SCHEDULE);
      const notStarted = status.nextActionLabel === "Send initial email";
      if (leadFollowupFilter === "due" && !status.isDue && !(!isLeadStageTerminal(l.stage) && isManualFollowupDue(l, todayInZone()))) return false;
      if (leadFollowupFilter === "upcoming" && (status.isDue || status.daysUntilDue == null)) return false;
      if (leadFollowupFilter === "soon" && (status.isDue || status.daysUntilDue == null || status.daysUntilDue > 2)) return false; // same rule as the dashboard count
      if (leadFollowupFilter === "completed" && (notStarted || status.daysUntilDue !== null)) return false;
      if (leadFollowupFilter === "none" && !notStarted) return false;
    }
    return true;
  };
  const [dragVisual, setDragVisual] = useState(null);
  const [saveState, setSaveState] = useState("idle");

  const dataRef = useRef(data);
  const dragStateRef = useRef(null);
  const suppressClickRef = useRef(false);
  const hasAppliedLandingTab = useRef(false);
  const hasCheckedTutorial = useRef(false);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  // Auth session bootstrap and listener (see authBootstrap.js: bounded wait, rejection handling, retry)
  const authBootRef = useRef(null);
  const [authStatus, setAuthStatus] = useState("loading");
  useEffect(() => {
    const boot = createAuthBootstrap({
      auth: supabase.auth,
      onChange: (st, event) => {
        setSession(st.session);
        setAuthStatus(st.status);
        setAuthLoading(st.status === "loading");
        if (event === "PASSWORD_RECOVERY") setIsPasswordRecovery(true);
      },
    });
    authBootRef.current = boot;
    boot.start();
    return () => { boot.dispose(); authBootRef.current = null; };
  }, []);

  // Google (and other OAuth) sign-in failures come back as ?error=... or
  // #error=... on the redirect, not as a thrown exception, since the actual
  // failure happens on Google's or Supabase's side after the browser has
  // already navigated away. Without this, a failed OAuth attempt silently
  // dumps the user back on a blank login screen with no explanation.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const errorDescription =
      params.get("error_description") || hashParams.get("error_description") || params.get("error") || hashParams.get("error");
    if (errorDescription) {
      setAuthError(decodeURIComponent(errorDescription).replace(/\+/g, " "));
      const keepInvite = new URLSearchParams(window.location.search).get("studio-invite");
      const cleanParams = new URLSearchParams();
      if (keepInvite && /^[0-9a-f]{64}$/i.test(keepInvite)) cleanParams.set("studio-invite", keepInvite);
      const query = cleanParams.toString();
      window.history.replaceState({}, "", window.location.pathname + (query ? `?${query}` : ""));
    }
  }, []);

  // Remove only the one-shot signup hint; a studio invite token must survive
  // the email-confirmation round trip until the signed-in user accepts it.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("signup") === "1") {
      params.delete("signup");
      const query = params.toString();
      window.history.replaceState({}, "", window.location.pathname + (query ? `?${query}` : "") + window.location.hash);
    }
  }, []);

  const userId = session?.user?.id || null;
  // Every invoice this user owns: invoice references are unique per user across projects.
  const ownInvoices = ownedInvoices(invoices, userId);
  useEffect(() => {
    if (!inviteToken) { setInvitePreview(null); return undefined; }
    let cancelled = false;
    setAuthMode("signup");
    setAuthError("");
    supabase.rpc("studio_get_team_invite", { p_token: inviteToken }).then(({ data: rows, error }) => {
      if (cancelled) return;
      const invite = Array.isArray(rows) ? rows[0] : rows;
      if (error || !invite?.studio_name) {
        setInvitePreview(null);
        setAuthError("This invite link has expired or was already used. Ask the studio owner for a new one.");
        return;
      }
      setInvitePreview(invite);
    }).catch(() => {
      if (!cancelled) { setInvitePreview(null); setAuthError("The invitation could not be checked. Please try again."); }
    });
    return () => { cancelled = true; };
  }, [inviteToken]);

  useEffect(() => {
    let cancelled = false;
    if (!userId) {
      setStudioAccess(null);
      setStudioAccessReady(false);
      setStudioMemberships([]);
      setActiveStudioOrganizationId("");
      return undefined;
    }

    setStudioAccessReady(false);
    (async () => {
      try {
        const { data: memberships, error: membershipsError } = await supabase.rpc("chat_get_my_memberships");
        if (cancelled) return;

        if (!membershipsError && Array.isArray(memberships)) {
          setStudioMemberships(memberships);
          const storageKey = `kf-active-studio:${userId}`;
          let rememberedId = "";
          try { rememberedId = window.localStorage.getItem(storageKey) || ""; } catch { /* storage can be disabled */ }
          const remembered = memberships.find((item) => item.organization_id === rememberedId);
          // Preserve the Master User's home studio as the default for old accounts.
          // A newly accepted invitation deliberately stores its target org before reload.
          const preferred = remembered || memberships.find((item) => item.role === "master_user") || memberships[0];
          const orgId = preferred?.organization_id || "";
          setActiveStudioOrganizationId(orgId);
          if (orgId) {
            try { window.localStorage.setItem(storageKey, orgId); } catch { /* storage is only a preference */ }
            const { data: access, error: accessError } = await supabase.rpc("studio_get_app_access_context_for_org", { p_organization_id: orgId });
            if (cancelled) return;
            if (!accessError) {
              setStudioAccess(access || { is_member: false });
            } else if (memberships.length <= 1) {
              // Compatibility for installations that have the old single-studio RPC
              // but have not yet applied the additive multi-organization migration.
              const { data: legacyAccess, error: legacyError } = await supabase.rpc("studio_get_my_app_access_context");
              if (cancelled) return;
              setStudioAccess(legacyError ? null : (legacyAccess || { is_member: false }));
            } else {
              setStudioAccess({ is_member: false, organization_id: orgId, multi_org_context_unavailable: true });
            }
          } else {
            const { data: legacyAccess, error: legacyError } = await supabase.rpc("studio_get_my_app_access_context");
            if (cancelled) return;
            setStudioAccess(legacyError ? null : (legacyAccess || { is_member: false }));
          }
        } else {
          // Legacy fallback only when the membership-list RPC isn't installed.
          setStudioMemberships([]);
          setActiveStudioOrganizationId("");
          const { data: legacyAccess, error: legacyError } = await supabase.rpc("studio_get_my_app_access_context");
          if (cancelled) return;
          setStudioAccess(legacyError ? null : (legacyAccess || { is_member: false }));
        }
      } catch {
        if (!cancelled) setStudioAccess(null);
      } finally {
        if (!cancelled) setStudioAccessReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, [userId]);

  useEffect(() => {
    if (!userId || !inviteToken || inviteAcceptanceInFlight.current === inviteToken) return undefined;
    inviteAcceptanceInFlight.current = inviteToken;
    let cancelled = false;
    (async () => {
      try {
        const { data, error } = await supabase.rpc("studio_accept_team_invite", { p_token: inviteToken });
        if (error) throw error;
        if (cancelled) return;
        setInviteAcceptanceMessage(`Invitation accepted. Welcome to ${data?.organization_name || "the studio"}. Refreshing your workspace…`);
        // Joining an organization adds a scoped membership. Select the invited studio
        // for this session without replacing the user's existing Master User membership.
        if (data?.organization_id) {
          try { window.localStorage.setItem(`kf-active-studio:${userId}`, data.organization_id); } catch { /* preference only */ }
          setActiveStudioOrganizationId(data.organization_id);
        }
        const { data: access, error: accessError } = data?.organization_id
          ? await supabase.rpc("studio_get_app_access_context_for_org", { p_organization_id: data.organization_id })
          : await supabase.rpc("studio_get_my_app_access_context");
        if (!accessError) setStudioAccess(access || null);
        const url = new URL(window.location.href);
        url.searchParams.delete("studio-invite");
        url.searchParams.delete("signup");
        window.history.replaceState({}, "", url.pathname + url.search + url.hash);
        setInviteToken("");
        setInvitePreview(null);
        // Reload after linking the login to the existing Team record so the app
        // re-fetches rows under the new membership/RLS context. No database work
        // is performed by the browser except the authorized acceptance RPC.
        window.location.reload();
      } catch (error) {
        if (cancelled) return;
        const message = String(error?.message || "");
        const friendly = /invite_not_found_or_expired/i.test(message)
          ? "This invite link has expired or was already used. Ask the studio owner for a new one."
          : /function .* does not exist|schema cache/i.test(message)
            ? "Studio invite onboarding isn't installed in this Supabase project yet."
            : (message || "We couldn't accept this invitation.");
        setInviteAcceptanceMessage(friendly);
        inviteAcceptanceInFlight.current = "";
      }
    })();
    return () => { cancelled = true; };
  }, [userId, inviteToken]);

  const visibleWorkspaces = useMemo(() => {
    if (!studioAccessReady) return ["dashboard"];
    return allowedWorkspaceKeys(studioAccess, { legacyFallback: studioAccess === null && !inviteToken });
  }, [studioAccessReady, studioAccess, inviteToken]);
  const handleSwitchStudio = useCallback(async (organizationId) => {
    const target = studioMemberships.find((membership) => membership.organization_id === organizationId && membership.status !== "suspended");
    if (!target || organizationId === activeStudioOrganizationId) return;
    setStudioAccessReady(false);
    setData(emptyWorkspaceData());
    setWorkspace("dashboard");
    setView("projects");
    setSelectedProjectId(null);
    setEditingProject(null);
    setEditingCard(null);
    setEditingLead(null);
    setEditingInvoice(null);
    setEditingExpense(null);
    setEditingBudgetPlanner(null);
    setEditingTeamMember(null);
    setChatTargetConversationId(null);
    setChatTargetMessageId(null);
    try { window.localStorage.setItem(`kf-active-studio:${userId}`, organizationId); } catch { /* preference only */ }
    setActiveStudioOrganizationId(organizationId);
    try {
      const { data: access, error } = await supabase.rpc("studio_get_app_access_context_for_org", { p_organization_id: organizationId });
      if (error) throw error;
      if (!access?.is_member) throw new Error("Your membership in that studio is no longer active.");
      setStudioAccess(access);
      setInviteAcceptanceMessage("");
    } catch (error) {
      setStudioAccess({ is_member: false, organization_id: organizationId, multi_org_context_unavailable: true });
      setInviteAcceptanceMessage(error?.message || "We couldn't switch studios. Please refresh and try again.");
    } finally {
      setStudioAccessReady(true);
    }
  }, [studioMemberships, activeStudioOrganizationId, userId]);
  useEffect(() => {
    if (!studioAccessReady || studioAccess === null || studioAccess.role === "master_user") return;
    if (!visibleWorkspaces.includes(workspace)) setWorkspace("dashboard");
    if (view === "board" && !visibleWorkspaces.includes("projects")) {
      setView("projects");
      setWorkspace("dashboard");
    }
  }, [studioAccessReady, studioAccess, visibleWorkspaces, workspace, view]);
  // KairFlow Intelligence: the database decides (admin AND active Master User, intel_is_authorized).
  // null = not checked yet (treated as denied). Re-checked on sign-in, studio switch and when the
  // tab regains focus, so a revoked permission takes effect without a reload.
  const [intelAccess, setIntelAccess] = useState(null);
  const [intelTarget, setIntelTarget] = useState(null); // set by a notification click; consumed by the Intelligence module
  // General Email has its OWN access check (email_has_access); it is not derived from Intelligence access.
  const [emailAccess, setEmailAccess] = useState(null);
  useEffect(() => {
    let cancelled = false;
    setIntelAccess(null);
    setEmailAccess(null);
    if (!userId) return undefined;
    const check = async () => {
      const [ok, emailOk] = await Promise.all([loadIntelligenceAccess(supabase, userId), loadEmailAccess(supabase, userId)]);
      // Email follows the studio picked in the header: tell the database BEFORE enabling the Inbox, unread badge and shortcut.
      if (emailOk === true && !cancelled) await syncActiveEmailOrganization(supabase, activeStudioOrganizationId);
      if (!cancelled) { setIntelAccess(ok); setEmailAccess(emailOk); }
    };
    check();
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { cancelled = true; document.removeEventListener("visibilitychange", onVisible); };
  }, [userId, activeStudioOrganizationId]);
  // Direct entry (stale state, a remembered tab) can never land on CRM Intelligence unless allowed: fall back to the pipeline.
  useEffect(() => {
    if ((crmTab === "intelligence" && intelAccess === false) || (crmTab === "inbox" && emailAccess === false)) setCrmTab("pipeline");
  }, [crmTab, intelAccess, emailAccess]);
  // Global activity notifications (bell in the header). Disposes its realtime channel/timers on sign-out.
  const notifications = useNotifications(userId);
  // New email without refreshing the app: background check (same poll as chat), chat message tone on arrival, badge on the CRM Inbox tab.
  const emailInbox = useEmailUnread(supabase, Boolean(userId) && emailAccess === true, () => { playMessageTone(); });
  // Timer changes made on the dashboard are saved to the account (debounced) so they
  // follow the user to another device.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => {
    if (!userId) return undefined;
    let timer = null;
    runtime.persistFocusTimer = (cfg) => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const cur = settingsRef.current;
        if (JSON.stringify(cur.userPrefs.focusTimer) === JSON.stringify(cfg)) return;
        const prefs = { ...cur.userPrefs, focusTimer: cfg, ...(cur.displayName ? { displayName: cur.displayName } : {}) };
        setSettings({ ...cur, userPrefs: prefs });
        const { error } = await supabase.from("user_settings").update({ user_prefs: prefs }).eq("user_id", userId);
        if (error) console.error("Saving focus timer failed:", error);
      }, 800);
    };
    return () => { clearTimeout(timer); runtime.persistFocusTimer = null; };
  }, [userId]);
  // Stores each day's live rates so entries posted that day carry a real
  // transaction-date rate (see finance_fx_to_base). Never overwrites a stored day.
  useEffect(() => {
    if (userId && fxRates && Object.keys(fxRates).length) saveFxSnapshot(userId, fxRates, fxUpdatedAt).catch(() => {});
  }, [userId, fxRates, fxUpdatedAt]);

  const refreshFxRates = useCallback(async () => {
    const result = await fetchExchangeRates();
    setFxRates(result.rates || {});
    setFxUpdatedAt(result.updatedAt);
  }, []);

  useEffect(() => {
    if (userId) refreshFxRates();
  }, [userId, refreshFxRates]);

  const loadDriveStatus = useCallback(async () => {
    if (!userId) return;
    try {
      const { data: row } = await supabase
        .from("google_drive_connections")
        .select("connected_email")
        .eq("user_id", userId)
        .maybeSingle();
      setDriveEmail(row?.connected_email || null);
    } catch (e) {
      console.error("Drive status check failed:", e);
    }
  }, [userId]);

  useEffect(() => {
    if (userId) loadDriveStatus();
  }, [userId, loadDriveStatus]);

  // Picks up ?drive=connected or ?drive=needs_reconsent after the OAuth
  // redirect lands back on the app, shows a quick notice, then tidies the URL.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const driveResult = params.get("drive");
    if (!driveResult) return;
    if (driveResult === "connected") {
      setDriveNotice("Google Drive connected.");
      loadDriveStatus();
    } else if (driveResult === "needs_reconsent") {
      setDriveNotice(
        "Google didn't return a fresh connection. Try disconnecting in your Google Account's third-party access settings, then connect again."
      );
    }
    params.delete("drive");
    const cleanUrl = `${window.location.pathname}${params.toString() ? "?" + params.toString() : ""}`;
    window.history.replaceState({}, "", cleanUrl);
    setTimeout(() => setDriveNotice(""), 6000);
  }, [loadDriveStatus]);

  const handleConnectDrive = async () => {
    const {
      data: { session: currentSession },
    } = await supabase.auth.getSession();
    if (!currentSession) return;
    // The old flow put the raw access token in this URL as ?token=...,
    // which a full-page redirect can't avoid unless the token itself is
    // never in the URL to begin with - so this authenticated fetch (a
    // proper Authorization header, not a query param) trades it for a
    // short-lived, single-use intent id first. See
    // migration_oauth_intents.sql.
    try {
      const res = await fetch(functionUrl("oauth-start-intent"), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${currentSession.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ provider: "google_drive" }),
      });
      const result = await res.json();
      if (!res.ok || !result?.intentId) throw new Error(result?.error || "Couldn't start connecting Drive");
      window.location.href = `${functionUrl("google-drive-connect")}?intent=${result.intentId}`;
    } catch (err) {
      console.error("Starting Drive connect failed:", err);
      setDriveNotice("Couldn't connect to Google Drive, please try again.");
    }
  };

  const loadPatreonStatus = useCallback(async () => {
    if (!userId) return;
    try {
      const { data: row } = await supabase
        .from("patreon_connections")
        .select("connected_email, is_pro")
        .eq("user_id", userId)
        .maybeSingle();
      setPatreonConnected(!!row);
      setPatreonEmail(row?.connected_email || null);
      setPatreonIsPro(row?.is_pro || false);
    } catch (e) {
      console.error("Patreon status check failed:", e);
    }
  }, [userId]);

  useEffect(() => {
    if (userId) loadPatreonStatus();
  }, [userId, loadPatreonStatus]);

  // "Become a Patron" opens Patreon's checkout in a new tab, there's no
  // redirect back into the app with a query param the way the OAuth connect
  // flow has, so this is what closes that gap: if someone's connected but
  // not yet Pro, re-check silently whenever they return to this tab, rather
  // than making them remember to hit "Refresh status" themselves.
  useEffect(() => {
    if (!userId || patreonIsPro || !patreonConnected) return;
    const handleVisibility = () => {
      if (document.visibilityState !== "visible") return;
      loadPatreonStatus();
      supabase
        .from("user_settings")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle()
        .then(({ data: row }) => {
          if (row) setSettings(settingsFromRow(row));
        });
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [userId, patreonIsPro, patreonConnected, loadPatreonStatus]);

  // Picks up ?patreon=connected after the OAuth redirect lands back on the
  // app. The callback function already updated user_settings.plan on the
  // server, this just refreshes local state to match and shows a notice.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const patreonResult = params.get("patreon");
    if (!patreonResult) return;
    if (patreonResult === "connected") {
      setPatreonNotice("Patreon connected.");
      loadPatreonStatus();
      // Refresh settings directly rather than depending on loadSettings,
      // which is declared further down this component.
      supabase
        .from("user_settings")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle()
        .then(({ data: row }) => {
          if (row) setSettings(settingsFromRow(row));
        });
    } else if (patreonResult === "already_linked") {
      setPatreonNotice("That Patreon account is already connected to a different Kairil account.");
    } else if (patreonResult === "error") {
      setPatreonNotice("Couldn't connect Patreon, please try again from Settings.");
    }
    params.delete("patreon");
    const cleanUrl = `${window.location.pathname}${params.toString() ? "?" + params.toString() : ""}`;
    window.history.replaceState({}, "", cleanUrl);
    setTimeout(() => setPatreonNotice(""), 6000);
  }, [loadPatreonStatus]);

  const handleConnectPatreon = async () => {
    const {
      data: { session: currentSession },
    } = await supabase.auth.getSession();
    if (!currentSession) return;
    try {
      const res = await fetch(functionUrl("oauth-start-intent"), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${currentSession.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ provider: "patreon" }),
      });
      const result = await res.json();
      if (!res.ok || !result?.intentId) throw new Error(result?.error || "Couldn't start connecting Patreon");
      window.location.href = `${functionUrl("patreon-connect")}?intent=${result.intentId}`;
    } catch (err) {
      console.error("Starting Patreon connect failed:", err);
      setPatreonNotice("Couldn't connect to Patreon, please try again.");
    }
  };

  const handleCreateDriveFolders = async (projectId, projectName) => {
    const {
      data: { session: currentSession },
    } = await supabase.auth.getSession();
    if (!currentSession) throw new Error("Not signed in");

    const res = await fetch(functionUrl("google-drive-create-folders"), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${currentSession.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ projectId, projectName }),
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result?.error || "Couldn't create Drive folders");

    const driveFields = {
      driveFolderId: result.folderId,
      driveFolderUrl: result.folderUrl,
      driveDeliverablesFolderId: result.deliverablesFolderId,
      driveReferencesFolderId: result.referencesFolderId,
      driveCutsFolderId: result.cutsFolderId,
      driveAttachmentsFolderId: result.attachmentsFolderId,
    };
    setData((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.id === projectId ? { ...p, ...driveFields } : p)),
    }));
    return driveFields;
  };

  // True only once the saved row (or a fresh default row) was really read. Until then `settings` is just
  // the built-in defaults, and saving them would overwrite the person's real settings.
  const settingsLoadedRef = useRef(false);
  const loadSettings = useCallback(async () => {
    if (!userId) return;
    try {
      const { data: row, error } = await supabase
        .from("user_settings")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      if (row) {
        const loaded = settingsFromRow(row);
        setSettings(loaded);
        settingsLoadedRef.current = true;
        if (!hasAppliedLandingTab.current) {
          const landingQuery = new URLSearchParams(window.location.search);
          // ?payments_return=1 and ?kaistream=<section> (YouTube OAuth return, push notification taps) deep-link into their module.
          setWorkspace(landingQuery.get("payments_return") && canAccessPayments(loaded) ? "payments" : landingQuery.get("kaistream") && canAccessKaistream(loaded) ? "kaistream" : loaded.defaultLandingTab || "dashboard");
          hasAppliedLandingTab.current = true;
        }
        if (!hasCheckedTutorial.current) {
          if (!loaded.hasSeenTutorial) setShowTutorial(true);
          hasCheckedTutorial.current = true;
        }
      } else {
        const { error: insertError } = await supabase
          .from("user_settings")
          .insert(settingsToRow(DEFAULT_SETTINGS, userId));
        if (insertError) throw insertError;
        setSettings(DEFAULT_SETTINGS);
        settingsLoadedRef.current = true;
        hasAppliedLandingTab.current = true;
        if (!hasCheckedTutorial.current) {
          setShowTutorial(true);
          hasCheckedTutorial.current = true;
        }
      }
    } catch (e) {
      console.error("Settings load failed:", e);
    }
  }, [userId]);

  useEffect(() => {
    settingsLoadedRef.current = false;
    if (userId) loadSettings();
    else setSettings(DEFAULT_SETTINGS);
  }, [userId, loadSettings]);

  // Batched "Needs Attention" desktop notification - checks on load and
  // every 5 minutes after, using the exact same counts DashboardPanel
  // shows, so a notification and the dashboard card it corresponds to
  // never disagree. Only fires when the combination of counts actually
  // changes (see shouldNotifyNeedsAttention) - re-checking with nothing
  // new stays silent rather than re-pinging the same due follow-ups every
  // five minutes.
  useEffect(() => {
    if (!userId || !notificationsSupported() || Notification.permission !== "granted") return;
    let lastDigestSig = null;
    const checkNeedsAttention = () => {
      const schedule = settings.followupSchedule || DEFAULT_FOLLOWUP_SCHEDULE;
      const counts = computeNeedsAttentionCounts(leads, schedule);
      // Each digest line honours its own switch in Settings > Alerts & display.
      if (!categoryAllowed("followups")) counts.followupsDueToday = 0;
      if (!categoryAllowed("hotLeads")) counts.hotAwaitingResponse = 0;
      if (!categoryAllowed("proposals")) counts.proposalsAwaitingResponse = 0;
      if (!categoryAllowed("deadlines")) counts.approachingDeadline = 0;
      const total = counts.followupsDueToday + counts.hotAwaitingResponse + counts.proposalsAwaitingResponse + counts.approachingDeadline;
      // Tomorrow-morning digest for when no tab is open. Only talks to the server when it changes.
      const digest = digestAlert(counts);
      const digestSig = digest ? `${digest.due_at}|${digest.body}` : "";
      if (digestSig !== lastDigestSig) { lastDigestSig = digestSig; if (digest) schedulePush([digest]); else cancelPush([DIGEST_KEY]); }
      if (total === 0) return;
      const todayStr = new Date().toDateString();
      const signature = `${todayStr}:${counts.followupsDueToday}:${counts.hotAwaitingResponse}:${counts.proposalsAwaitingResponse}:${counts.approachingDeadline}`;
      if (!shouldNotifyNeedsAttention(signature)) return;
      const parts = [
        counts.followupsDueToday > 0 && `${counts.followupsDueToday} follow-up${counts.followupsDueToday === 1 ? "" : "s"} due today`,
        counts.hotAwaitingResponse > 0 && `${counts.hotAwaitingResponse} hot lead${counts.hotAwaitingResponse === 1 ? "" : "s"} awaiting response`,
        counts.proposalsAwaitingResponse > 0 && `${counts.proposalsAwaitingResponse} proposal${counts.proposalsAwaitingResponse === 1 ? "" : "s"} awaiting response`,
        counts.approachingDeadline > 0 && `${counts.approachingDeadline} lead${counts.approachingDeadline === 1 ? "" : "s"} approaching follow-up deadline`,
      ].filter(Boolean);
      notifyBrowser("CRM needs your attention", parts.join(" \u00b7 "), "kairil-needs-attention");
      markNeedsAttentionNotified(signature);
    };
    checkNeedsAttention();
    const interval = setInterval(checkNeedsAttention, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, [userId, leads, settings.followupSchedule]);

  const handleSaveSettings = async (nextSettings) => {
    if (!settingsLoadedRef.current) {
      await loadSettings(); // the first load failed (offline?): never overwrite real settings with defaults
      if (!settingsLoadedRef.current) { flashSave(false); return false; }
    }
    setSaveState("saving");
    try {
      const { error } = await supabase
        .from("user_settings")
        .upsert(settingsToRow(nextSettings, userId), { onConflict: "user_id" });
      if (error) throw error;
      setSettings(nextSettings);
      flashSave(true);
      return true;
    } catch (e) {
      console.error("Settings save failed:", e);
      flashSave(false);
      return false; // the Settings page keeps the user's edits and shows "Couldn't save"
    }
  };

  const handleCloseSettings = () => setView(settingsReturnView);

  // Disconnect Drive / Patreon and delete the account run server-side (they need the
  // service role); identity comes from the session token, never from the request body.
  const handleAccountAction = async (action, payload = {}) => {
    try {
      const { data: out, error } = await supabase.functions.invoke("account-manage", { body: { action, ...payload } });
      if (error) throw error;
      if (out?.error) throw new Error(out.error);
      if (action === "disconnect_drive") setDriveEmail(null);
      if (action === "disconnect_patreon") {
        setPatreonConnected(false);
        setPatreonEmail(null);
        setPatreonIsPro(false);
        await loadSettings();
      }
      if (action === "delete_account") await handleSignOut();
      return { ok: true };
    } catch (e) {
      console.error("Account action failed:", e);
      return { ok: false, error: e?.message || "That didn't work. Please try again." };
    }
  };

  // Adds a new channel to the shared, per-studio channel list (used by the
  // lead editor's "+" button) without requiring a trip through the full
  // Settings modal. The list lives on user_settings so it's shared between
  // the CRM board's filter chips and the dashboard breakdown.
  const handleAddLeadChannel = async (name) => {
    const trimmed = (name || "").trim();
    if (!trimmed) return;
    const existing = settings.leadChannels || DEFAULT_LEAD_CHANNELS;
    if (existing.some((c) => c.toLowerCase() === trimmed.toLowerCase())) return;
    if (!settingsLoadedRef.current) return;
    const nextSettings = { ...settings, leadChannels: [...existing, trimmed] };
    setSettings(nextSettings);
    try {
      const { error } = await supabase
        .from("user_settings")
        .upsert(settingsToRow(nextSettings, userId), { onConflict: "user_id" });
      if (error) throw error;
    } catch (e) {
      console.error("Adding lead channel failed:", e);
      setSettings(settings); // it wasn't saved, so don't keep showing it
      window.alert("Couldn't add that channel. Please try again.");
    }
  };

  const handleCompleteTutorial = async () => {
    setShowTutorial(false);
    setTutorialHighlightTarget(null);
    if (settings.hasSeenTutorial) return;
    const next = { ...settings, hasSeenTutorial: true };
    setSettings(next);
    try {
      // Its own narrow write: the settings form no longer carries this flag.
      const { error } = await supabase.from("user_settings").update({ has_seen_tutorial: true }).eq("user_id", userId);
      if (error) throw error;
    } catch (e) {
      console.error("Couldn't save tutorial status:", e);
    }
  };

  const handleReplayTutorial = () => {
    setView(settingsReturnView);
    setShowTutorial(true);
  };

  const handleSubmitSupportMessage = async (message) => {
    const { error } = await supabase.from("support_messages").insert({
      user_id: userId,
      email: session?.user?.email || "",
      message,
      page_context: `${workspace}${view === "board" ? " / board" : ""}`,
    });
    if (error) throw error;
  };

  const handleTutorialStepChange = (targetTab) => {
    setTutorialHighlightTarget(targetTab);
    if (targetTab && targetTab !== "settings") {
      setView("projects"); // make sure the tab row is visible, not stuck inside a project board
      setWorkspace(targetTab);
    }
  };

  const loadData = useCallback(async () => {
    if (!userId || !studioAccessReady) return;
    setLoading(true);
    try {
      // Owner-scoped legacy tables do not carry organization_id columns. The
      // selected org's trusted mapping is therefore used as a tenant filter,
      // with RLS remaining authoritative for each individual record.
      const ownerScope = studioAccess?.is_member === true
        ? (Array.isArray(studioAccess.data_owner_user_ids) ? studioAccess.data_owner_user_ids : [])
        : (studioAccess === null && !inviteToken ? null : []);
      const projectsQuery = scopeOwnedQuery(supabase.from("projects").select("*").order("created_at"), ownerScope);
      const projectsRes = await projectsQuery;
      if (projectsRes.error) throw projectsRes.error;
      const visibleProjectIds = (projectsRes.data || []).map((project) => project.id);
      let shotsQuery = supabase.from("shots").select("*").order("created_at");
      let projectStagesQuery = supabase.from("project_stages").select("*");
      if (ownerScope !== null) {
        shotsQuery = shotsQuery.in("project_id", visibleProjectIds.length ? visibleProjectIds : [EMPTY_SCOPE_UUID]);
        projectStagesQuery = projectStagesQuery.in("project_id", visibleProjectIds.length ? visibleProjectIds : [EMPTY_SCOPE_UUID]);
      }
      const [shotsRes, leadsRes, invoicesRes, expensesRes, teamRes, activityRes, plannersRes, plannerTemplatesRes, pipelineLibraryRes, projectStagesRes] = await Promise.all([
        shotsQuery,
        scopeOwnedQuery(supabase.from("leads").select("*").order("created_at"), ownerScope),
        fetchAllPages(() => scopeOwnedQuery(supabase.from("invoices").select("*").order("created_at").order("id"), ownerScope)),
        scopeOwnedQuery(supabase.from("expenses").select("*").order("created_at"), ownerScope),
        scopeOwnedQuery(supabase.from("team_members").select("*").order("created_at"), ownerScope),
        scopeOwnedQuery(supabase.from("activity_log").select("*").order("created_at", { ascending: false }), ownerScope),
        scopeOwnedQuery(supabase.from("budget_planners").select("*").order("created_at", { ascending: false }), ownerScope),
        scopeOwnedQuery(supabase.from("planner_templates").select("*").order("created_at", { ascending: false }), ownerScope),
        // Pipeline library is a global vocabulary, not tenant data.
        supabase.from("pipeline_stages").select("*").then((r) => r, () => ({ data: [], error: null })),
        projectStagesQuery.then((r) => r, () => ({ data: [], error: null })),
      ]);
      if (shotsRes.error) throw shotsRes.error;
      if (leadsRes.error) throw leadsRes.error;
      if (invoicesRes.error) throw invoicesRes.error;
      if (expensesRes.error) throw expensesRes.error;
      // Teams is intentionally NOT fatal to the rest of loadData: a missing/
      // unrun Teams migration (e.g. the status/archived_at columns) would
      // otherwise abort projects/shots/invoices/etc. too, blanking the
      // whole app over one module's schema problem. The error is still
      // surfaced (not swallowed) via teamsLoadError.
      if (teamRes.error) {
        console.error("Teams data failed to load:", teamRes.error);
        setTeamsLoadError(teamRes.error.message || "Team data failed to load.");
      } else {
        setTeamsLoadError("");
      }
      if (activityRes.error) throw activityRes.error;
      if (plannersRes.error) throw plannersRes.error;
      if (plannerTemplatesRes.error) throw plannerTemplatesRes.error;
      // pipeline_stages/project_stages errors (e.g. relation doesn't exist
      // yet, pre-migration) are swallowed rather than thrown: the rest of
      // the app must keep working against a database that hasn't run
      // migration_project_pipeline_phase2.sql yet.
      const pipelineLibrary = pipelineLibraryRes.error ? [] : pipelineLibraryRes.data || [];
      const projectStageRows = projectStagesRes.error ? [] : projectStagesRes.data || [];
      const libraryById = new Map(pipelineLibrary.map((r) => [r.id, r]));
      const stagesByProject = new Map();
      for (const row of projectStageRows) {
        const lib = libraryById.get(row.library_stage_id);
        const list = stagesByProject.get(row.project_id) || [];
        list.push({
          stageKey: row.stage_key,
          name: lib ? lib.name : row.stage_key,
          phase: lib ? lib.phase : null,
          sortOrder: row.sort_order,
          kind: lib ? lib.kind : "stage",
          isEnabled: row.is_enabled,
        });
        stagesByProject.set(row.project_id, list);
      }
      const nextProjects = (projectsRes.data || []).map((p) => ({
        id: p.id,
        ownerUserId: p.user_id || null,
        name: p.name,
        client: p.client,
        clientAddress: p.client_address || "",
        clientTaxId: p.client_tax_id || "",
        // Left undefined when the contacts migration has not run, so saves never touch a missing column.
        contactId: p.contact_id,
        notes: p.notes,
        budget: p.budget,
        budgetMode: p.budget_mode || "manual",
        currency: p.currency || "$",
        deadline: p.deadline,
        priority: p.priority,
        archived: p.archived,
        shareEnabled: p.share_enabled || false,
        shareToken: p.share_token || null,
        driveFolderId: p.drive_folder_id || null,
        driveFolderUrl: p.drive_folder_url || null,
        driveDeliverablesFolderId: p.drive_deliverables_folder_id || null,
        driveReferencesFolderId: p.drive_references_folder_id || null,
        // Undefined (rather than 'legacy') when the phase-2 migration
        // hasn't shipped yet, so getProjectPipeline() below can tell
        // "no column yet" apart from "explicitly legacy" if that ever
        // matters later; both fall back to LEGACY_PIPELINE today.
        pipelinePreset: p.pipeline_preset,
        pipelineStages: stagesByProject.get(p.id) || [],
      }));
      const nextCards = (shotsRes.data || []).map(cardFromRow);
      const nextLeads = (leadsRes.data || []).map(leadFromRow);
      const nextInvoices = (invoicesRes.data || []).map(invoiceFromRow);
      const nextExpenses = (expensesRes.data || []).map(expenseFromRow);
      const nextTeamMembers = teamRes.error ? [] : (teamRes.data || []).map(teamMemberFromRow);
      const nextActivity = (activityRes.data || []).map((a) => ({
        id: a.id,
        projectId: a.project_id,
        shotId: a.shot_id,
        type: a.event_type,
        message: a.description,
        createdAt: a.created_at,
      }));
      const nextBudgetPlanners = (plannersRes.data || []).map(budgetPlannerFromRow);
      const nextPlannerTemplates = (plannerTemplatesRes.data || []).map(plannerTemplateFromRow);
      setData({
        projects: nextProjects,
        cards: nextCards,
        leads: nextLeads,
        invoices: nextInvoices,
        expenses: nextExpenses,
        teamMembers: nextTeamMembers,
        activity: nextActivity,
        budgetPlanners: nextBudgetPlanners,
        plannerTemplates: nextPlannerTemplates,
        pipelineLibrary,
      });
    } catch (e) {
      console.error("Shot Tracker load failed:", e);
    } finally {
      setLoading(false);
    }
  }, [userId, studioAccessReady, studioAccess, inviteToken]);

  useEffect(() => {
    if (userId) loadData();
    else
      setData({
        projects: [],
        cards: [],
        leads: [],
        invoices: [],
        expenses: [],
        teamMembers: [],
        activity: [],
        budgetPlanners: [],
        plannerTemplates: [],
        pipelineLibrary: [],
      });
  }, [userId, loadData]);

  // Reconcile workspace access when the user returns to the tab. RLS remains
  // authoritative, while this clears stale in-memory rows after a role/project
  // access change without polling every table continuously.
  useEffect(() => {
    if (!userId) return undefined;
    let active = true;
    let refreshing = false;
    const refreshAccessOnReturn = async () => {
      if (refreshing || document.visibilityState === "hidden") return;
      refreshing = true;
      try {
        const { data: memberships, error: membershipError } = await supabase.rpc("chat_get_my_memberships");
        if (membershipError || !active) return;
        const currentMemberships = Array.isArray(memberships) ? memberships : [];
        // Keep the previous reference when nothing changed: a new array/object on every tab focus
        // (for example when a file picker closes) would re-trigger the full data reload below.
        setStudioMemberships((previous) => (sameJson(previous, currentMemberships) ? previous : currentMemberships));
        let targetOrganizationId = activeStudioOrganizationId;
        if (!currentMemberships.some((item) => item.organization_id === targetOrganizationId)) {
          targetOrganizationId = currentMemberships.find((item) => item.role === "master_user")?.organization_id
            || currentMemberships[0]?.organization_id || "";
          // If the selected organization was suspended/removed, clear old rows before
          // switching so data from the previous studio is never briefly shown under
          // the fallback studio's header.
          setData(emptyWorkspaceData());
          setWorkspace("dashboard");
          setView("projects");
          setSelectedProjectId(null);
          setActiveStudioOrganizationId(targetOrganizationId);
          try {
            if (targetOrganizationId) window.localStorage.setItem(`kf-active-studio:${userId}`, targetOrganizationId);
            else window.localStorage.removeItem(`kf-active-studio:${userId}`);
          } catch { /* persistence is only a preference */ }
        }
        if (!targetOrganizationId) {
          setStudioAccess({ is_member: false });
          return;
        }
        const { data: nextAccess, error } = await supabase.rpc("studio_get_app_access_context_for_org", { p_organization_id: targetOrganizationId });
        if (error || !active) return;
        const resolvedAccess = nextAccess || { is_member: false };
        setStudioAccess((previous) => (sameJson(previous, resolvedAccess) ? previous : resolvedAccess));
        // loadData is memoized against the active access context. Updating it here
        // triggers the normal data-loading effect with the new organization scope;
        // calling the current closure would load the previous studio's rows once.
      } catch {
        // A transient connection failure must not erase the last known access.
      } finally {
        refreshing = false;
      }
    };
    window.addEventListener("focus", refreshAccessOnReturn);
    document.addEventListener("visibilitychange", refreshAccessOnReturn);
    return () => {
      active = false;
      window.removeEventListener("focus", refreshAccessOnReturn);
      document.removeEventListener("visibilitychange", refreshAccessOnReturn);
    };
  }, [userId, loadData, activeStudioOrganizationId]);

  // Keep the server's per-device alert switches in step with Settings > Alerts & display.
  const pushCategoriesKey = JSON.stringify(settings.userPrefs?.notifyCategories || {});
  useEffect(() => {
    if (!userId) return;
    syncPushPrefs({ enabled: settings.notificationsEnabled !== false, categories: JSON.parse(pushCategoriesKey) });
  }, [userId, settings.notificationsEnabled, pushCategoriesKey]);

  useEffect(() => {
    if (!userId) return;

    const channel = supabase
      .channel("activity-log-" + userId)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "activity_log", filter: "user_id=eq." + userId }, (payload) => {
        const row = payload.new;
        if (!row?.id) return;

        const entry = {
          id: row.id,
          projectId: row.project_id,
          shotId: row.shot_id,
          type: row.event_type,
          message: row.description,
          createdAt: row.created_at,
        };

        setData((prev) => {
          if (prev.activity.some((existing) => String(existing.id) === String(entry.id))) return prev;
          return { ...prev, activity: [entry, ...prev.activity] };
        });

        if (String(row.event_type || "").trim().toLowerCase() === "freelancer_upload") {
          notifyBrowser("New freelancer upload", row.description || "A freelancer uploaded a file.", "freelancer-upload-" + (row.shot_id || row.id), "freelancerUploads");
        }

        // Client activity on released cuts (cut review workflow). Retried actions are
        // idempotent server-side and log nothing the second time, so no duplicate alerts.
        const eventType = String(row.event_type || "").trim().toLowerCase();
        const clientAlerts = {
          client_revisions_requested: "Client requested revisions",
          client_approved: "Client approved a cut",
          client_comment: "New client comment",
        };
        if (clientAlerts[eventType]) {
          notifyBrowser(clientAlerts[eventType], row.description || "", eventType + "-" + row.id, "cutReview");
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [userId]);

  const flashSave = (ok) => {
    setSaveState(ok ? "saved" : "error");
    setTimeout(() => setSaveState("idle"), 1200);
  };

  const handleSaveProject = async (project) => {
    if (!project.id && atProjectLimit) {
      flashSave(false);
      setProjectError(`The free plan is limited to ${FREE_PROJECT_LIMIT} active projects. Archive one or upgrade to Pro.`);
      return;
    }
    setProjectError("");
    setSaveState("saving");
    try {
      const shareToken = project.shareEnabled ? project.shareToken || genShareToken() : project.shareToken;
      if (project.id) {
        const { error } = await supabase
          .from("projects")
          .update({
            name: project.name,
            client: project.client,
            ...projectContactUpdateFields(project),
            client_address: project.clientAddress || "",
            client_tax_id: project.clientTaxId || "",
            notes: project.notes,
            budget: project.budget,
            budget_mode: project.budgetMode,
            currency: project.currency,
            deadline: project.deadline,
            priority: project.priority,
            share_enabled: project.shareEnabled,
            share_token: shareToken,
          })
          .eq("id", project.id);
        if (error) throw error;
        setData((prev) => ({
          ...prev,
          projects: prev.projects.map((p) =>
            p.id === project.id ? { ...project, shareToken } : p
          ),
        }));
      } else {
        // Previously this did two separate requests (insert project, then
        // insert the generated shot rows), so a failure on the shots insert
        // left a real project behind with zero shots and no automatic way
        // to retry just the missing part. create_project_with_shots() wraps
        // both inserts in one database transaction: either the project and
        // its full shot checklist are created together, or neither is.
        //
        // The 15-arg overload (design report v2 §3.5, §8d of the phase-2
        // migration) additionally seeds this project's own pipeline —
        // Full or Custom — inside the same transaction, via the AFTER
        // INSERT trigger on `projects` plus (for Custom) one
        // set_project_pipeline call. Requires
        // migration_project_pipeline_phase2.sql to have been run.
        const pipelinePreset = project.pipelinePreset === "custom" ? "custom" : "full";
        const { data: result, error } = await supabase.rpc("create_project_with_shots", {
          p_name: project.name,
          p_client: project.client,
          p_client_address: project.clientAddress || "",
          p_client_tax_id: project.clientTaxId || "",
          p_notes: project.notes,
          p_budget: project.budget,
          p_budget_mode: project.budgetMode,
          p_currency: project.currency,
          p_deadline: project.deadline,
          p_priority: project.priority,
          p_share_enabled: project.shareEnabled,
          p_share_token: shareToken,
          p_shot_count: parseInt(project.shotCount, 10) || 0,
          p_pipeline_preset: pipelinePreset,
          p_stage_keys: pipelinePreset === "custom" ? project.pipelineStageKeys || [] : null,
        });
        if (error) throw error;
        const inserted = result.project;
        // Contacts & Clients: link the new project to its saved contact. Kept out of the
        // create RPC on purpose (it has overloads other code depends on). A failure here
        // leaves a normal project with its legacy client text, never a broken one.
        let linkedContactId = null;
        if (project.contactId) {
          try {
            await contactsApi.linkProject(inserted.id, project.contactId);
            linkedContactId = project.contactId;
          } catch (linkErr) {
            console.error("Linking the project to its contact failed:", linkErr);
          }
        }
        const newCards = (result.shots || []).map(cardFromRow);

        // Fetch the pipeline this project actually ended up with (the
        // trigger + set_project_pipeline already ran server-side; this
        // just reads the result back so the board/cards render it
        // immediately instead of waiting for the next full reload).
        let insertedPipelineStages = [];
        try {
          const { data: psRows, error: psErr } = await supabase
            .from("project_stages")
            .select("*")
            .eq("project_id", inserted.id);
          if (!psErr && psRows) {
            insertedPipelineStages = psRows.map((row) => {
              const lib = pipelineLibrary.find((l) => l.id === row.library_stage_id);
              return {
                stageKey: row.stage_key,
                name: lib ? lib.name : row.stage_key,
                phase: lib ? lib.phase : null,
                sortOrder: row.sort_order,
                kind: lib ? lib.kind : "stage",
                isEnabled: row.is_enabled,
              };
            });
          }
        } catch (psFetchErr) {
          console.error("Fetching the new project's pipeline failed:", psFetchErr);
        }

        setData((prev) => ({
          ...prev,
          projects: [
            ...prev.projects,
            {
              id: inserted.id,
              name: inserted.name,
              client: inserted.client,
              clientAddress: inserted.client_address || "",
              clientTaxId: inserted.client_tax_id || "",
              contactId: linkedContactId,
              notes: inserted.notes,
              budget: inserted.budget,
              budgetMode: inserted.budget_mode || "manual",
              currency: inserted.currency || "$",
              deadline: inserted.deadline,
              priority: inserted.priority,
              shareEnabled: inserted.share_enabled || false,
              shareToken: inserted.share_token || null,
              driveFolderId: inserted.drive_folder_id || null,
              driveFolderUrl: inserted.drive_folder_url || null,
              driveDeliverablesFolderId: inserted.drive_deliverables_folder_id || null,
              driveReferencesFolderId: inserted.drive_references_folder_id || null,
              pipelinePreset: inserted.pipeline_preset || pipelinePreset,
              pipelineStages: insertedPipelineStages,
            },
          ],
          cards: [...prev.cards, ...newCards],
        }));

        // Drive folders are created in the background: the project is already saved, so the editor
        // must not wait on Google. The project updates itself when the folders exist.
        handleCreateDriveFolders(inserted.id, inserted.name).catch((driveErr) => {
          console.error("Drive folder provisioning failed:", driveErr);
          if (driveEmail) {
            setDriveNotice("Project saved, but its Google Drive folders couldn't be created. You can create them from the project.");
            setTimeout(() => setDriveNotice(""), 8000);
          }
        });

        if (pendingLeadLinkId) {
          const linkId = pendingLeadLinkId;
          setPendingLeadLinkId(null);
          try {
            const { error: linkError } = await supabase
              .from("leads")
              .update({ linked_project_id: inserted.id })
              .eq("id", linkId);
            if (linkError) throw linkError;
            setData((prev) => ({
              ...prev,
              leads: prev.leads.map((l) =>
                l.id === linkId ? { ...l, linkedProjectId: inserted.id } : l
              ),
            }));
          } catch (linkErr) {
            console.error("Linking lead to project failed:", linkErr);
          }
        }
      }
      flashSave(true);
      // Only close the editor once the save actually succeeded - closing
      // unconditionally (as this used to do) meant a failed save silently
      // discarded whatever the user had just typed, with no way to recover
      // it short of retyping the whole form.
      setEditingProject(null);
    } catch (e) {
      console.error("Project save failed:", e);
      flashSave(false);
      // The editor stays open for a retry, so the pending lead->project link must survive too, or the
      // retried project would silently lose its link to the Won lead. Cancelling the editor clears it.
      setProjectError("Couldn't save this project" + (e?.message ? ` (${e.message})` : "") + ". Your changes are still in the form. Try again.");
      // Keep the editor open on failure so the user can retry or fix
      // whatever caused the error without losing their unsaved changes.
    }
  };

  // Applies a project's pipeline change via the set_project_pipeline RPC
  // (design report v2 §3.5, §7): enable/disable only, never writes to
  // shots. p_enabled_keys is the FULL resulting set of enabled,
  // non-terminal stage keys for the project - callers compute that set
  // from the project's current pipeline before calling this.
  const applyProjectPipeline = async (project, nextEnabledKeys) => {
    const { data: rows, error } = await supabase.rpc("set_project_pipeline", {
      p_project_id: project.id,
      p_enabled_keys: nextEnabledKeys,
    });
    if (error) throw error;
    const nextStages = (rows || []).map((row) => {
      const lib = pipelineLibrary.find((l) => l.id === row.library_stage_id);
      return {
        stageKey: row.stage_key,
        name: lib ? lib.name : row.stage_key,
        phase: lib ? lib.phase : null,
        sortOrder: row.sort_order,
        kind: lib ? lib.kind : "stage",
        isEnabled: row.is_enabled,
      };
    });
    setData((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.id === project.id ? { ...p, pipelineStages: nextStages } : p)),
    }));
  };

  // Like applyProjectPipeline, but for a CANONICAL project's "Full pipeline
  // / Custom pipeline" toggle in ProjectEditor (design report v2 §4, §7
  // "Custom -> Full" / "Full -> Custom"): also updates projects.pipeline_preset,
  // which applyProjectPipeline deliberately does not touch (it's used for
  // legacy stage customization and single-stage re-enabling, neither of
  // which should ever change a project's preset). Refuses to run on a
  // legacy project — the RPC itself enforces that; the legacy editing
  // flow in ProjectEditor never calls this.
  const applyProjectPipelinePreset = async (project, preset, enabledKeys) => {
    const { data: rows, error } = await supabase.rpc("set_project_pipeline_preset", {
      p_project_id: project.id,
      p_preset: preset,
      p_enabled_keys: preset === "custom" ? enabledKeys : null,
    });
    if (error) throw error;
    const nextStages = (rows || []).map((row) => {
      const lib = pipelineLibrary.find((l) => l.id === row.library_stage_id);
      return {
        stageKey: row.stage_key,
        name: lib ? lib.name : row.stage_key,
        phase: lib ? lib.phase : null,
        sortOrder: row.sort_order,
        kind: lib ? lib.kind : "stage",
        isEnabled: row.is_enabled,
      };
    });
    setData((prev) => ({
      ...prev,
      projects: prev.projects.map((p) =>
        p.id === project.id ? { ...p, pipelinePreset: preset, pipelineStages: nextStages } : p
      ),
    }));
  };

  // The explicit "Move to the new pipeline..." action (design report v2
  // §9.4, §10.2). Only ever called after the user has reviewed the
  // client-side preview and confirmed — this RPC actually performs the
  // swap and moves the mapped shots, all in one transaction, and returns
  // a migration_id the (not-yet-built) undo action would use.
  const handleMigratePipeline = async (project, targetPreset, targetKeys, mapping) => {
    const { data: result, error } = await supabase.rpc("migrate_project_pipeline", {
      p_project_id: project.id,
      p_target_preset: targetPreset,
      p_target_keys: targetPreset === "custom" ? targetKeys : null,
      p_mapping: mapping,
    });
    if (error) throw error;

    const { data: psRows, error: psErr } = await supabase
      .from("project_stages")
      .select("*")
      .eq("project_id", project.id);
    if (psErr) throw psErr;
    const nextStages = (psRows || []).map((row) => {
      const lib = pipelineLibrary.find((l) => l.id === row.library_stage_id);
      return {
        stageKey: row.stage_key,
        name: lib ? lib.name : row.stage_key,
        phase: lib ? lib.phase : null,
        sortOrder: row.sort_order,
        kind: lib ? lib.kind : "stage",
        isEnabled: row.is_enabled,
      };
    });

    const { data: shotRows, error: shotErr } = await supabase.from("shots").select("*").eq("project_id", project.id);
    if (shotErr) throw shotErr;
    const nextShotCards = (shotRows || []).map(cardFromRow);

    setData((prev) => ({
      ...prev,
      projects: prev.projects.map((p) =>
        p.id === project.id ? { ...p, pipelinePreset: targetPreset, pipelineStages: nextStages } : p
      ),
      cards: [...prev.cards.filter((c) => c.projectId !== project.id), ...nextShotCards],
    }));

    return result;
  };

  // Undo for the migration above (design report v2 §10.2, §17). Restores
  // the exact pre-migration project_stages rows and moves the affected
  // shots back — refused server-side (and here surfaced as a thrown
  // error) if any of those shots have moved since, so it can never
  // silently overwrite newer progress.
  const handleUndoMigratePipeline = async (project, migrationId) => {
    const { error } = await supabase.rpc("undo_project_pipeline_migration", { p_migration_id: migrationId });
    if (error) throw error;

    const { data: psRows, error: psErr } = await supabase
      .from("project_stages")
      .select("*")
      .eq("project_id", project.id);
    if (psErr) throw psErr;
    const nextStages = (psRows || []).map((row) => {
      const lib = pipelineLibrary.find((l) => l.id === row.library_stage_id);
      return {
        stageKey: row.stage_key,
        name: lib ? lib.name : row.stage_key,
        phase: lib ? lib.phase : null,
        sortOrder: row.sort_order,
        kind: lib ? lib.kind : "stage",
        isEnabled: row.is_enabled,
      };
    });

    const { data: shotRows, error: shotErr } = await supabase.from("shots").select("*").eq("project_id", project.id);
    if (shotErr) throw shotErr;
    const nextShotCards = (shotRows || []).map(cardFromRow);

    setData((prev) => ({
      ...prev,
      projects: prev.projects.map((p) =>
        p.id === project.id ? { ...p, pipelinePreset: "legacy", pipelineStages: nextStages } : p
      ),
      cards: [...prev.cards.filter((c) => c.projectId !== project.id), ...nextShotCards],
    }));
  };

  // "Re-enable <stage>" from a stranded board lane (design report v2 §8,
  // §10 "re-enable"): adds this one stage back to the enabled set,
  // leaving every other stage's enabled/disabled state untouched. Per
  // invariant I4 (report §6.4), the cuts already sitting in this stage
  // automatically get their prior progress back — nothing is written to
  // them here.
  const handleReenableStage = async (project, stageKey) => {
    const pipeline = getProjectPipeline(project);
    const nextEnabled = Array.from(new Set([...pipeline.enabled.map((r) => r.stageKey), stageKey]));
    try {
      await applyProjectPipeline(project, nextEnabled);
      flashSave(true);
    } catch (e) {
      console.error("Re-enabling stage failed:", e);
      flashSave(false);
    }
  };

  const handleDeleteProject = async (id) => {
    // The ledger refuses to delete invoices that have recorded payments, which blocks deleting the
    // whole project. Check first, so the Drive folder isn't trashed for a delete that then fails.
    const paidInvoices = invoices.filter((inv) => inv.projectId === id && parseMoney(inv.amountPaid) > 0);
    if (paidInvoices.length > 0) {
      setProjectError(`This project has ${paidInvoices.length} invoice${paidInvoices.length === 1 ? "" : "s"} with recorded payments, so it can't be deleted. Void the payments first, or archive the project instead.`);
      flashSave(false);
      return;
    }
    setProjectError("");
    setSaveState("saving");
    try {
      // Best-effort: trash the project's Drive folder (and everything
      // nested under it - References/Cuts/Deliverables) before removing the
      // database row. This is deliberately non-fatal: if Drive cleanup
      // fails (not connected, token expired, API hiccup) the project
      // deletion below still proceeds, since the user asked to delete the
      // project, not to be blocked by an external service.
      const projectToDelete = projects.find((p) => p.id === id);
      if (projectToDelete?.driveFolderId) {
        try {
          const {
            data: { session: currentSession },
          } = await supabase.auth.getSession();
          if (currentSession) {
            const res = await fetch(functionUrl("studio-drive-delete-project"), {
              method: "POST",
              headers: {
                Authorization: `Bearer ${currentSession.access_token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ projectId: id }),
            });
            if (!res.ok) {
              const result = await res.json().catch(() => ({}));
              console.error("Trashing project Drive folder failed:", result?.error);
            }
          }
        } catch (driveErr) {
          console.error("Trashing project Drive folder failed:", driveErr);
        }
      }

      const { error } = await supabase.from("projects").delete().eq("id", id);
      if (error) throw error;
      // The database cascades this deletion into shots/invoices/activity
      // and nulls out expenses.project_id and leads.linked_project_id (see
      // schema.sql), but the in-memory state doesn't mirror any of that on
      // its own. Previously only projects/cards were filtered locally, so
      // Finance, Activity, and CRM could keep showing invoices, expenses,
      // and lead links that pointed at a project that no longer existed
      // until the next full reload.
      setData((prev) => ({
        ...prev,
        projects: prev.projects.filter((p) => p.id !== id),
        cards: prev.cards.filter((c) => c.projectId !== id),
        invoices: prev.invoices.filter((inv) => inv.projectId !== id),
        activity: prev.activity.filter((a) => a.projectId !== id),
        expenses: prev.expenses.map((e) => (e.projectId === id ? { ...e, projectId: null } : e)),
        leads: prev.leads.map((l) => (l.linkedProjectId === id ? { ...l, linkedProjectId: null } : l)),
      }));
      flashSave(true);
      // Only close the editor and navigate away once deletion actually
      // succeeded - doing this unconditionally used to make a failed
      // delete look like it had gone through.
      setEditingProject(null);
      if (selectedProjectId === id) {
        setView("projects");
        setSelectedProjectId(null);
      }
    } catch (e) {
      console.error("Project delete failed:", e);
      flashSave(false);
      setProjectError("Couldn't delete this project" + (e?.message ? ` (${e.message})` : "") + ".");
    }
  };

  const handleToggleArchive = async (id, archived) => {
    setSaveState("saving");
    try {
      const { error } = await supabase.from("projects").update({ archived }).eq("id", id);
      if (error) throw error;
      setData((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => (p.id === id ? { ...p, archived } : p)),
      }));
      flashSave(true);
    } catch (e) {
      console.error("Archive toggle failed:", e);
      flashSave(false);
    }
  };

  const handleSaveCard = async (card) => {
    setSaveState("saving");
    try {
      const projectOwnerId = projects.find((project) => project.id === card.projectId)?.ownerUserId
        || studioAccess?.primary_data_owner_user_id || userId;
      if (card.id) {
        const previous = cards.find((c) => c.id === card.id);
        const { error } = await supabase
          .from("shots")
          .update(cardToRow(card, projectOwnerId))
          .eq("id", card.id);
        if (error) throw error;
        setData((prev) => ({
          ...prev,
          cards: prev.cards.map((c) => (c.id === card.id ? card : c)),
        }));
        if (previous && previous.reviewStatus !== card.reviewStatus) {
          if (card.reviewStatus === "approved" || card.reviewStatus === "revisions") {
            const eventType = card.reviewStatus === "approved" ? "review_approved" : "review_revisions";
            const message =
              card.reviewStatus === "approved"
                ? `${card.title || "Shot"} was approved`
                : `Revisions requested on ${card.title || "shot"}`;
            try {
              const { error: logError } = await supabase.from("activity_log").insert({
                user_id: projectOwnerId,
                project_id: card.projectId,
                shot_id: card.id,
                event_type: eventType,
                description: message,
              });
              if (logError) throw logError;
              setData((prev) => ({
                ...prev,
                activity: [
                  {
                    id: genShareToken(),
                    projectId: card.projectId,
                    shotId: card.id,
                    type: eventType,
                    message,
                    createdAt: new Date().toISOString(),
                  },
                  ...prev.activity,
                ],
              }));
            } catch (logErr) {
              console.error("Activity log failed:", logErr);
            }
          }
        }
      } else {
        const { data: inserted, error } = await supabase
          .from("shots")
          .insert(cardToRow(card, projectOwnerId))
          .select()
          .single();
        if (error) throw error;
        setData((prev) => ({ ...prev, cards: [...prev.cards, cardFromRow(inserted)] }));
      }
      flashSave(true);
      setEditingCard(null);
    } catch (e) {
      console.error("Shot save failed:", e);
      flashSave(false);
      return false;
      // Keep the editor open on failure so unsaved edits aren't lost.
    }
  };

  const handleDeleteCard = async (id) => {
    setSaveState("saving");
    try {
      const { error } = await supabase.from("shots").delete().eq("id", id);
      if (error) throw error;
      setData((prev) => ({ ...prev, cards: prev.cards.filter((c) => c.id !== id) }));
      flashSave(true);
      setEditingCard(null);
    } catch (e) {
      console.error("Shot delete failed:", e);
      flashSave(false);
    }
  };

  const moveCardStage = async (id, stage) => {
    const existing = data.cards.find((c) => c.id === id);
    if (existing && existing.stage === stage) return; // no-op guard, same reasoning as the drag dispatch check
    const resetFields = { reviewStatus: "in_progress", revisions: [], revisionVersion: 1 };
    setData((prev) => ({
      ...prev,
      cards: prev.cards.map((c) => (c.id === id ? { ...c, stage, ...resetFields } : c)),
    }));
    setSaveState("saving");
    try {
      const { error } = await supabase
        .from("shots")
        .update({
          stage,
          review_status: resetFields.reviewStatus,
          revisions: resetFields.revisions,
          revision_version: resetFields.revisionVersion,
        })
        .eq("id", id);
      if (error) throw error;
      flashSave(true);
    } catch (e) {
      console.error("Stage move failed:", e);
      flashSave(false);
      // The optimistic update above already moved the card in the UI. If
      // the database write failed, roll it back to the pre-move snapshot
      // instead of leaving the UI showing a stage that was never actually
      // saved (previously this just flashed an error and left the card
      // wherever the optimistic update had put it, out of sync with the
      // database until the next reload).
      if (existing) {
        setData((prev) => ({
          ...prev,
          cards: prev.cards.map((c) => (c.id === id ? existing : c)),
        }));
      }
    }
  };

  const moveCardStageRef = useRef(moveCardStage);
  useEffect(() => {
    moveCardStageRef.current = moveCardStage;
  });

  const handlePersistShotShareToken = async (shotId, token, attachments) => {
    if (!shotId) return;
    const patch = { share_token: token };
    if (attachments !== undefined) patch.attachments = attachments;
    try {
      const { error } = await supabase.from("shots").update(patch).eq("id", shotId);
      if (error) throw error;
      setData((prev) => ({
        ...prev,
        cards: prev.cards.map((c) =>
          c.id === shotId
            ? { ...c, shareToken: token, ...(attachments !== undefined ? { attachments } : {}) }
            : c
        ),
      }));
      flashSave(true);
    } catch (e) {
      console.error("Persisting share link failed:", e);
      flashSave(false);
    }
  };

  const handleSaveLead = async (leadInput) => {
    setSaveState("saving");
    // Diff against whatever we last persisted (not the possibly-stale form
    // state) so the activity log reflects real transitions, and every
    // stage/priority/follow-up/archive change gets recorded automatically
    // without every caller having to remember to log it.
    const oldLead = leadInput.id ? data.leads.find((l) => l.id === leadInput.id) : null;
    const lead = {
      ...leadInput,
      activityLog: [...(oldLead?.activityLog || []), ...buildActivityEntries(oldLead, leadInput)],
      stageChangedAt:
        !oldLead || oldLead.stage !== leadInput.stage
          ? new Date().toISOString()
          : oldLead.stageChangedAt || null,
    };
    try {
      let savedLead = lead;
      if (lead.id) {
        const { error } = await supabase.from("leads").update(leadToRow(lead, userId)).eq("id", lead.id);
        if (error) throw error;
        setData((prev) => ({
          ...prev,
          leads: prev.leads.map((l) => (l.id === lead.id ? lead : l)),
        }));
      } else {
        const recordOwnerId = studioAccess?.primary_data_owner_user_id || userId;
        const { data: inserted, error } = await supabase
          .from("leads")
          .insert(leadToRow(lead, recordOwnerId))
          .select()
          .single();
        if (error) throw error;
        savedLead = leadFromRow(inserted);
        setData((prev) => ({ ...prev, leads: [...prev.leads, savedLead] }));
      }
      flashSave(true);
      setLeadError("");
      setEditingLead(null);
      if (savedLead.stage === "won" && (!oldLead || oldLead.stage !== "won") && savedLead.id) {
        await refreshLeadContact(savedLead.id);
      }
      return savedLead;
    } catch (e) {
      console.error("Lead save failed:", e);
      flashSave(false);
      setLeadError("Couldn't save this lead" + (e?.message ? ` (${e.message})` : "") + ". Your changes are still in the form. Try again.");
      return null;
    }
  };

  // The database links/creates the client contact when a lead transitions to Won (trigger).
  // Read the result back so the app state and any prefilled project use it. Returns
  // { contactId, contactName } or null (e.g. the contacts migration has not run).
  const refreshLeadContact = async (leadId) => {
    try {
      const { data: row, error } = await supabase
        .from("leads")
        .select("contact_id, contacts(name)")
        .eq("id", leadId)
        .maybeSingle();
      if (error || !row) return null;
      setData((prev) => ({
        ...prev,
        leads: prev.leads.map((l) => (l.id === leadId ? { ...l, contactId: row.contact_id } : l)),
      }));
      return { contactId: row.contact_id || null, contactName: row.contacts?.name || "" };
    } catch {
      return null;
    }
  };

  const handleArchiveLead = (lead) => handleSaveLead({ ...lead, archivedAt: new Date().toISOString() });
  const handleRestoreLead = (lead) => handleSaveLead({ ...lead, archivedAt: null });

  const handleDeleteLead = async (id) => {
    setSaveState("saving");
    try {
      const { error } = await supabase.from("leads").delete().eq("id", id);
      if (error) throw error;
      setData((prev) => ({ ...prev, leads: prev.leads.filter((l) => l.id !== id) }));
      flashSave(true);
    } catch (e) {
      console.error("Lead delete failed:", e);
      flashSave(false);
    }
    setEditingLead(null);
  };

  const moveLeadStage = async (id, stage) => {
    const oldLead = data.leads.find((l) => l.id === id);
    if (oldLead && oldLead.stage === stage) return; // no-op guard, same reasoning as the drag dispatch check
    const nowIso = new Date().toISOString();
    // Moving a lead into "Cold Email Sent" means the first email went out: record it the way the editor
    // does, so the follow-up schedule starts and the dashboard's "Sent" count includes it.
    let emailPatch = null;
    if (oldLead && stage === "cold_email") {
      const emails = normalizeEmails(oldLead.emails);
      if (emails.length && !emails[0].sent) {
        emailPatch = {
          emails: emails.map((em, i) => (i === 0 ? { ...em, sent: true, dateSent: todayInZone() } : em)),
          lastContactedAt: nowIso,
        };
      }
    }
    const nextLead = oldLead ? { ...oldLead, stage, ...(emailPatch || {}) } : null;
    const entries = oldLead ? buildActivityEntries(oldLead, nextLead) : [];
    setData((prev) => ({
      ...prev,
      leads: prev.leads.map((l) =>
        l.id === id
          ? { ...l, ...(emailPatch || {}), stage, stageChangedAt: nowIso, activityLog: [...(l.activityLog || []), ...entries] }
          : l
      ),
    }));
    setSaveState("saving");
    try {
      const { error } = await supabase
        .from("leads")
        .update({
          stage,
          stage_changed_at: nowIso,
          activity_log: [...(oldLead?.activityLog || []), ...entries],
          ...(emailPatch ? { emails: emailPatch.emails, last_contacted_at: emailPatch.lastContactedAt } : {}),
        })
        .eq("id", id);
      if (error) throw error;
      flashSave(true);
      if (stage === "won") await refreshLeadContact(id);
    } catch (e) {
      console.error("Lead stage move failed:", e);
      flashSave(false);
      setLeadError("Couldn't move that lead" + (e?.message ? ` (${e.message})` : "") + ". It was put back where it was.");
      // Roll back the optimistic move - otherwise the board shows a stage
      // the database never actually accepted until the next full reload.
      if (oldLead) {
        setData((prev) => ({
          ...prev,
          leads: prev.leads.map((l) => (l.id === id ? oldLead : l)),
        }));
      }
    }
  };

  const moveLeadStageRef = useRef(moveLeadStage);
  useEffect(() => {
    moveLeadStageRef.current = moveLeadStage;
  });

  // Called from the lead editor: saves the lead as "won" and opens a
  // prefilled New Project form so no data has to be typed twice.
  const handleMarkWon = async (lead) => {
    const wonLead = { ...lead, stage: "won" };
    const saved = await handleSaveLead(wonLead);
    // Don't open project creation off a lead that didn't actually get
    // marked Won - that produced a real project with no corresponding
    // Won lead behind it if the save failed for any reason.
    if (!saved) return;
    // Use the saved lead's id, not lead.id - for a brand-new lead, lead.id
    // is undefined until the insert returns one, so falling back to
    // lead.id here silently dropped the link.
    setPendingLeadLinkId(saved.id || null);
    const wonContact = saved.id ? await refreshLeadContact(saved.id) : null;
    setWorkspace("projects");
    setView("projects");
    setEditingProject(
      emptyProject({
        name: lead.companyName,
        client: wonContact?.contactName || lead.contactPerson || lead.companyName,
        contactId: wonContact?.contactId || null,
        clientAddress: lead.billingAddress || "",
        clientTaxId: lead.taxId || "",
        notes: lead.projectNotes || lead.notes,
        budget: lead.proposedBudget,
        currency: settings.currencySymbol,
        deadline: lead.estimatedDeadline,
      })
    );
  };

  const handleMarkLost = async (lead, reason) => {
    await handleSaveLead({ ...lead, stage: "lost", outcomeReason: reason });
  };

  // The ledger rejects changes that would desync the books (e.g. editing a posted
  // invoice's paid amount). Those come back as P0001 with a readable message.
  const alertLedgerError = (e) => {
    if (e?.code === "P0001" && e.message) window.alert(e.message);
  };

  // Finance records payments/voids server-side; pull invoices/expenses back so the
  // rest of the app (project boards, editors) shows the same paid amounts.
  const refreshFinanceSources = async () => {
    const [inv, exp] = await Promise.all([
      supabase.from("invoices").select("*").order("created_at"),
      supabase.from("expenses").select("*").order("created_at"),
    ]);
    if (inv.error || exp.error) return;
    setData((prev) => ({ ...prev, invoices: (inv.data || []).map(invoiceFromRow), expenses: (exp.data || []).map(expenseFromRow) }));
  };

  const handleSaveInvoice = async (invoice) => {
    setSaveState("saving");
    try {
      if (invoice.id) {
        // .select().single() so a no-op update (row gone / not permitted) surfaces as an error and
        // the list shows what the server actually stored (amount recomputed, status synced).
        const { data: updated, error } = await supabase
          .from("invoices")
          .update(invoiceToRow(invoice, userId))
          .eq("id", invoice.id)
          .select()
          .single();
        if (error) throw error;
        const saved = invoiceFromRow(updated);
        setData((prev) => ({
          ...prev,
          invoices: prev.invoices.map((inv) => (inv.id === invoice.id ? saved : inv)),
        }));
      } else {
        const { data: inserted, error } = await supabase
          .from("invoices")
          .insert(invoiceToRow(invoice, userId))
          .select()
          .single();
        if (error) throw error;
        setData((prev) => ({ ...prev, invoices: [...prev.invoices, invoiceFromRow(inserted)] }));
      }
      flashSave(true);
      setEditingInvoice(null);
      return true;
    } catch (e) {
      console.error("Invoice save failed:", e);
      alertLedgerError(e);
      if (e?.code === "23505") window.alert("That invoice reference is already used. Close the editor and reopen it to get the next free reference.");
      flashSave(false);
      // Keep the editor open on failure so unsaved edits aren't lost.
    }
  };

  const handleDeleteInvoice = async (id) => {
    setSaveState("saving");
    try {
      const { error } = await supabase.from("invoices").delete().eq("id", id);
      if (error) throw error;
      setData((prev) => ({ ...prev, invoices: prev.invoices.filter((inv) => inv.id !== id) }));
      flashSave(true);
      setEditingInvoice(null);
    } catch (e) {
      console.error("Invoice delete failed:", e);
      alertLedgerError(e);
      flashSave(false);
    }
  };

  // Records the remaining balance as a real payment through the finance RPC. Editing
  // amount_paid/status directly is blocked by the ledger guard once an invoice is posted.
  // The receiving account is the Finance default if it matches the invoice currency,
  // otherwise the first active account in that currency.
  const markPaidBusyRef = useRef(false);
  const handleMarkInvoicePaid = async (invoice) => {
    if (markPaidBusyRef.current) return; // ignore double-clicks while a payment is being recorded
    const outstanding = Math.round(((parseMoney(invoice.amount) || 0) - (parseMoney(invoice.amountPaid) || 0)) * 100) / 100;
    if (!invoice.id || outstanding <= 0) return;
    markPaidBusyRef.current = true;
    setSaveState("saving");
    try {
      const code = symbolToCode(invoice.currency || settings.currencySymbol);
      const [banks, st] = await Promise.all([
        listBankAccounts(),
        supabase.from("finance_settings").select("default_bank_account_id").maybeSingle(),
      ]);
      const inCcy = banks.filter((b) => b.currency === code);
      const bank = inCcy.find((b) => b.id === st?.data?.default_bank_account_id) || inCcy[0];
      if (!bank) {
        window.alert(`There is no ${code} bank or cash account yet. Add one in Finance > Banking, then mark this invoice as paid.`);
        setSaveState("idle");
        return;
      }
      const { error } = await supabase.rpc("finance_record_invoice_payment", {
        p_invoice: invoice.id,
        p_amount: outstanding,
        p_date: todayInZone(),
        p_bank_account: bank.id,
        p_method: "Marked as paid",
        p_reference: "",
      });
      if (error) throw error;
      await refreshFinanceSources();
      flashSave(true);
    } catch (e) {
      console.error("Mark invoice paid failed:", e);
      window.alert(e?.message || "Could not mark this invoice as paid.");
      flashSave(false);
      refreshFinanceSources(); // the server may have a newer balance than this screen
    } finally {
      markPaidBusyRef.current = false;
    }
  };

  // Opens a prefilled New document form seeded from an existing proforma
  // or receipt, rather than saving anything directly - same pattern as
  // handleMarkWon's prefilled New Project form, so the person reviews
  // (and can adjust dates, description, amounts) before it's actually
  // saved as its own row. The number keeps the source's series with the
  // new type's prefix swapped in, so a proforma, its receipt, and its
  // final invoice all read as the same document as it progresses.
  const handleGenerateFollowupDoc = (source, targetDocType) => {
    // Keep the source's series (PRO-0004 -> INV-0004) only while that reference is still free for this user.
    const seriesNumber = numberForDocType(source.invoiceNumber, targetDocType);
    const suggestedNumber =
      seriesNumber && !isInvoiceNumberTaken(ownInvoices, seriesNumber)
        ? seriesNumber
        : nextInvoiceNumber(ownInvoices, targetDocType);
    const isReceipt = targetDocType === "receipt";
    setEditingInvoice({
      ...emptyInvoice(source.projectId, suggestedNumber, source.currency, targetDocType, source.language),
      description: source.description,
      lineItems: source.lineItems || [],
      amountMode: source.amountMode || "manual",
      amount: source.amount,
      amountPaid: isReceipt ? source.amount : source.amountPaid,
      status: isReceipt ? "paid" : "unpaid",
      paidDate: isReceipt ? todayInZone() : "",
      convertedFromId: source.id,
    });
  };

  const handleCreateMilestones = async (percentages) => {
    const projectInvoices = invoices.filter((inv) => inv.projectId === selectedProjectId);
    const project = projects.find((p) => p.id === selectedProjectId);
    const projectShots = cards.filter((c) => c.projectId === selectedProjectId);
    const { totalBudget } = projectBudgetSummary(project, projectShots, projectInvoices);
    const count = percentages.length;
    const numbers = nextInvoiceNumbers(ownInvoices, count);
    const amounts = splitMilestoneAmounts(totalBudget, percentages);
    const rows = percentages.map((_, i) => {
      const amount = amounts[i].toFixed(2);
      return {
        projectId: selectedProjectId,
        invoiceNumber: numbers[i],
        description: milestoneLabel(i, count),
        amount,
        amountPaid: "",
        currency: project?.currency || settings.currencySymbol,
        language: defaultLanguageFor(projectInvoices),
        issueDate: todayInZone(),
        dueDate: "",
        status: "unpaid",
      };
    });
    setSaveState("saving");
    try {
      // create_milestone_invoices() inserts all the rows in a single INSERT,
      // so a failure partway through can't leave a broken partial milestone
      // set (e.g. just the upfront payment with the other two missing) the
      // way three sequential handleSaveInvoice() calls used to.
      const { data: insertedRows, error } = await supabase.rpc("create_milestone_invoices", {
        p_rows: rows,
      });
      if (error) throw error;
      setData((prev) => ({
        ...prev,
        invoices: [...prev.invoices, ...(insertedRows || []).map(invoiceFromRow)],
      }));
      flashSave(true);
      setShowMilestoneModal(false);
    } catch (e) {
      console.error("Milestone invoice creation failed:", e);
      alertLedgerError(e);
      if (e?.code === "23505") window.alert("One of the milestone invoice references is already used. Please try again to get the next free references.");
      flashSave(false);
      // Keep the milestone modal open on failure so the user can retry
      // rather than silently ending up with zero milestone invoices.
    }
  };

  const handleSaveExpense = async (expense) => {
    setSaveState("saving");
    try {
      if (expense.id) {
        const { data: updated, error } = await supabase
          .from("expenses")
          .update(expenseToRow(expense, userId))
          .eq("id", expense.id)
          .select()
          .single();
        if (error) throw error;
        const saved = expenseFromRow(updated);
        setData((prev) => ({
          ...prev,
          expenses: prev.expenses.map((e) => (e.id === expense.id ? saved : e)),
        }));
      } else {
        const { data: inserted, error } = await supabase
          .from("expenses")
          .insert(expenseToRow(expense, userId))
          .select()
          .single();
        if (error) throw error;
        setData((prev) => ({ ...prev, expenses: [...prev.expenses, expenseFromRow(inserted)] }));
      }
      flashSave(true);
      setEditingExpense(null);
      return true;
    } catch (e) {
      console.error("Expense save failed:", e);
      alertLedgerError(e);
      flashSave(false);
      return false;
    }
  };

  const handleLogShotExpense = async (card) => {
    // Runs the expense insert + shots.assigned_paid update as one atomic
    // server-side operation (log_shot_payment RPC, see
    // migration_teams_payment_atomicity.sql) instead of two separate
    // client calls. A retried/duplicate call for the same shot is a
    // guaranteed no-op there (unique index on expenses.shot_id) rather
    // than a second expense record.
    // Tag the expense with the project's own currency, not the expense-form
    // default - without this, every crew payment silently got recorded as
    // USD regardless of the project's real currency (e.g. a ¥5,000 payment
    // on a JPY project logged as a $5,000 expense), corrupting profit/
    // expense totals for that project from then on.
    if (loggingPaymentFor.current.has(card.id)) return; // client-side double-click guard
    loggingPaymentFor.current.add(card.id);
    const project = data.projects.find((p) => p.id === card.projectId);
    const description = `${card.title || "Shot"}${card.assignedTo ? " \u2014 " + card.assignedTo : ""}`;
    const amount = parseMoney(card.assignedPay);
    const currency = project?.currency || "$";
    const date = todayInZone();
    try {
      const { data: result, error } = await supabase.rpc("log_shot_payment", {
        p_shot_id: card.id,
        p_project_id: card.projectId,
        p_category: "Animator Payments",
        p_description: description,
        p_amount: amount,
        p_currency: currency,
        p_date: date,
      });
      if (error) throw error;
      const row = Array.isArray(result) ? result[0] : result;
      setData((prev) => ({
        ...prev,
        cards: prev.cards.map((c) => (c.id === card.id ? { ...c, assignedPaid: true } : c)),
        expenses: row?.already_paid
          ? prev.expenses // already recorded by an earlier call - don't duplicate locally either
          : [
              ...prev.expenses,
              expenseFromRow({
                id: row?.expense_id,
                project_id: card.projectId,
                category: "Animator Payments",
                description,
                amount,
                currency,
                date,
              }),
            ],
      }));
    } catch (e) {
      console.error("Logging shot payment failed:", e);
      flashSave(false);
    } finally {
      loggingPaymentFor.current.delete(card.id);
    }
  };

  const handleSaveTeamMember = async (member) => {
    setSaveState("saving");
    try {
      if (member.id) {
        const { error } = await supabase
          .from("team_members")
          .update(teamMemberToRow(member, userId))
          .eq("id", member.id);
        if (error) throw error;
        setData((prev) => ({
          ...prev,
          teamMembers: prev.teamMembers.map((m) => (m.id === member.id ? member : m)),
        }));
      } else {
        const { data: inserted, error } = await supabase
          .from("team_members")
          .insert(teamMemberToRow(member, userId))
          .select()
          .single();
        if (error) throw error;
        setData((prev) => ({ ...prev, teamMembers: [...prev.teamMembers, teamMemberFromRow(inserted)] }));
      }
      // Only close the editor and clear the "which member is open" state on
      // a confirmed success. A failed save previously fell through to the
      // same setEditingTeamMember(null) below regardless of the outcome,
      // silently discarding whatever the user had just typed.
      flashSave(true);
      setEditingTeamMember(null);
      setTeamMemberSaveError("");
    } catch (e) {
      console.error("Team member save failed:", e);
      flashSave(false);
      setTeamMemberSaveError(e?.message || "Save failed. Your changes were not saved — please try again.");
      // Editor stays open; entered values live in the editor's own local
      // form state and are untouched by this catch.
    }
  };

  // Archives instead of deleting: preserves the row's UUID so historical
  // shot assignments, payments, and Planner snapshots that reference it
  // keep working. See migration_teams_phase1_safety.sql for the status/
  // archived_at columns this relies on.
  const handleArchiveTeamMember = async (id) => {
    setSaveState("saving");
    try {
      const { error } = await supabase
        .from("team_members")
        .update({ status: "archived", archived_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
      setData((prev) => ({
        ...prev,
        teamMembers: prev.teamMembers.map((m) =>
          m.id === id ? { ...m, status: "archived", archivedAt: new Date().toISOString() } : m
        ),
      }));
      flashSave(true);
      setEditingTeamMember(null);
      setTeamMemberSaveError("");
    } catch (e) {
      console.error("Team member archive failed:", e);
      flashSave(false);
      setTeamMemberSaveError(e?.message || "Archive failed. This member was not removed — please try again.");
      // Do not close the editor and do not remove the member from the
      // roster/UI — a failed archive must not look like a successful one.
    }
  };

  // Links a legacy assignedTo-only shot to a real team_member UUID without
  // touching assignedTo itself. Only ever called with a single resolved
  // member (an unambiguous name match, or a member the user explicitly
  // picked for an ambiguous one) — never guesses. See brief §5/§30.
  const handleBackfillShotAssignment = async (cardId, memberId) => {
    try {
      const { error } = await supabase.from("shots").update({ assigned_member_id: memberId }).eq("id", cardId);
      if (error) throw error;
      setData((prev) => ({
        ...prev,
        cards: prev.cards.map((c) => (c.id === cardId ? { ...c, assignedMemberId: memberId } : c)),
      }));
      return true;
    } catch (e) {
      console.error("Linking legacy assignment failed:", e);
      return false;
    }
  };

  const handleDeleteExpense = async (id) => {
    setSaveState("saving");
    try {
      const { error } = await supabase.from("expenses").delete().eq("id", id);
      if (error) throw error;
      setData((prev) => ({ ...prev, expenses: prev.expenses.filter((e) => e.id !== id) }));
      flashSave(true);
    } catch (e) {
      console.error("Expense delete failed:", e);
      alertLedgerError(e);
      flashSave(false);
    }
    setEditingExpense(null);
  };

  // Resolves to { ok: true } or { ok: false, message } so the planner can say what went wrong.
  const handleSaveBudgetPlanner = async (plan) => {
    if (!plan.id && atBudgetPlannerLimit) {
      flashSave(false);
      return { ok: false, message: `The free plan is limited to ${FREE_BUDGET_PLANNER_LIMIT} budget plans. Delete one or upgrade to Pro.` };
    }
    setSaveState("saving");
    try {
      if (plan.id) {
        const { error } = await supabase
          .from("budget_planners")
          .update(budgetPlannerToRow(plan, userId))
          .eq("id", plan.id);
        if (error) throw error;
        setData((prev) => ({
          ...prev,
          budgetPlanners: prev.budgetPlanners.map((p) => (p.id === plan.id ? { ...plan } : p)),
        }));
        setEditingBudgetPlanner({ ...plan });
      } else {
        const { data: inserted, error } = await supabase
          .from("budget_planners")
          .insert(budgetPlannerToRow(plan, userId))
          .select()
          .single();
        if (error) throw error;
        const savedPlan = budgetPlannerFromRow(inserted);
        setData((prev) => ({
          ...prev,
          budgetPlanners: [savedPlan, ...prev.budgetPlanners],
        }));
        setEditingBudgetPlanner(savedPlan);
      }
      flashSave(true);
      return { ok: true };
    } catch (e) {
      console.error("Budget planner save failed:", e);
      flashSave(false);
      return { ok: false, message: "Couldn't save this plan" + (e?.message ? ` (${e.message})` : "") + ". Your changes are still on screen. Try again." };
    }
  };

  const handleDeleteBudgetPlanner = async (id) => {
    setSaveState("saving");
    try {
      const { error } = await supabase.from("budget_planners").delete().eq("id", id);
      if (error) throw error;
      setData((prev) => ({ ...prev, budgetPlanners: prev.budgetPlanners.filter((p) => p.id !== id) }));
      flashSave(true);
    } catch (e) {
      console.error("Budget planner delete failed:", e);
      flashSave(false);
    }
    setEditingBudgetPlanner(null);
  };

  // Phase 3 — duplicate an existing plan (also used as "new from template").
  const handleDuplicateBudgetPlanner = async (plan) => {
    if (atBudgetPlannerLimit) {
      flashSave(false);
      return;
    }
    const copy = {
      ...plan,
      id: undefined,
      name: `${plan.name || "Untitled plan"} (copy)`,
      status: "draft",
      convertedProjectId: null,
    };
    setSaveState("saving");
    try {
      const { data: inserted, error } = await supabase
        .from("budget_planners")
        .insert(budgetPlannerToRow(copy, userId))
        .select()
        .single();
      if (error) throw error;
      const nextPlan = budgetPlannerFromRow(inserted);
      setData((prev) => ({ ...prev, budgetPlanners: [nextPlan, ...prev.budgetPlanners] }));
      setEditingBudgetPlanner(nextPlan);
      flashSave(true);
    } catch (e) {
      console.error("Budget planner duplicate failed:", e);
      flashSave(false);
    }
  };

  // Phase 11 — save the structure of a plan (not client-specific info) as a
  // reusable template.
  const handleSaveAsTemplate = async (plan) => {
    if (!hasProAccess) return;
    const template = {
      name: plan.name ? `${plan.name} template` : "Untitled template",
      projectType: plan.projectType,
      targetProfitPercent: plan.targetProfitPercent,
      departmentAllocations: plan.departmentAllocations,
      crew: (plan.crew || []).map((p) => ({ ...p, name: "" })), // rate/role defaults only, not the person's name
      scope: plan.scope,
    };
    setSaveState("saving");
    try {
      const { data: inserted, error } = await supabase
        .from("planner_templates")
        .insert(plannerTemplateToRow(template, userId))
        .select()
        .single();
      if (error) throw error;
      setData((prev) => ({ ...prev, plannerTemplates: [plannerTemplateFromRow(inserted), ...prev.plannerTemplates] }));
      flashSave(true);
    } catch (e) {
      console.error("Save as template failed:", e);
      flashSave(false);
    }
  };

  const handleDeleteTemplate = async (id) => {
    setSaveState("saving");
    try {
      const { error } = await supabase.from("planner_templates").delete().eq("id", id);
      if (error) throw error;
      setData((prev) => ({ ...prev, plannerTemplates: prev.plannerTemplates.filter((t) => t.id !== id) }));
      flashSave(true);
    } catch (e) {
      console.error("Template delete failed:", e);
      flashSave(false);
    }
  };

  // Phase 10 — Convert to Project. Copies the planner's core fields into a
  // real project, attaches the planner's budget info as notes, marks the
  // planner Converted, and never deletes the planner. Guards against
  // accidental duplicate conversion.
  const handleConvertPlannerToProject = async (plan) => {
    if (plan.convertedProjectId) {
      flashSave(false);
      return { alreadyConverted: true };
    }
    if (atProjectLimit) {
      flashSave(false);
      return { limitReached: true };
    }
    setSaveState("saving");
    try {
      const { data: newProjectRow, error } = await supabase.rpc("convert_planner_to_project", {
        p_plan_id: plan.id,
      });
      if (error) throw error;
      const newProject = {
        id: newProjectRow.id,
        name: newProjectRow.name,
        client: newProjectRow.client,
        notes: newProjectRow.notes,
        budget: newProjectRow.budget,
        budgetMode: newProjectRow.budget_mode || "manual",
        currency: newProjectRow.currency || "$",
        deadline: newProjectRow.deadline,
        priority: newProjectRow.priority,
        archived: newProjectRow.archived,
        shareEnabled: newProjectRow.share_enabled || false,
        shareToken: newProjectRow.share_token || null,
        driveFolderId: null,
        driveFolderUrl: null,
        driveDeliverablesFolderId: null,
      };
      const updatedPlan = { ...plan, status: "converted", convertedProjectId: newProjectRow.id };
      setData((prev) => ({
        ...prev,
        projects: [...prev.projects, newProject],
        budgetPlanners: prev.budgetPlanners.map((p) => (p.id === plan.id ? updatedPlan : p)),
      }));
      setEditingBudgetPlanner(updatedPlan);
      flashSave(true);
      return { project: newProject };
    } catch (e) {
      console.error("Convert to project failed:", e);
      flashSave(false);
      return { error: e };
    }
  };

  const handleExport = () => {
    const payload = JSON.stringify(data, null, 2);
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = todayInZone();
    a.href = url;
    a.download = `shot-tracker-backup-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError("");
    setAuthNotice("");
    setAuthBusy(true);
    try {
      if (authMode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({
          email: authEmail,
          password: authPassword,
        });
        if (error) throw error;
      } else {
        const normalizedEmail = String(authEmail || "").trim().toLowerCase();
        if (inviteToken) {
          // One-time invite: the link is the credential. The server creates a confirmed
          // account for the typed email, links it to the roster entry, then we sign in.
          if (!invitePreview?.studio_name) throw new Error("This invite link has expired or was already used. Ask the studio owner for a new one.");
          const { error: joinError } = await supabase.functions.invoke("studio-invite-accept", {
            body: { token: inviteToken, email: normalizedEmail, password: authPassword },
          });
          if (joinError) {
            const code = await readFunctionError(joinError);
            if (/account_exists/i.test(code)) {
              setAuthMode("signin");
              setAuthNotice(friendlyInviteError(code));
              return;
            }
            throw new Error(friendlyInviteError(code));
          }
          const { error: signInError } = await supabase.auth.signInWithPassword({ email: normalizedEmail, password: authPassword });
          if (signInError) throw signInError;
          return;
        }
        const { error } = await supabase.auth.signUp({ email: normalizedEmail, password: authPassword });
        if (error) throw error;
        setAuthNotice("Check your inbox to confirm your email, then sign in.");
      }
    } catch (err) {
      setAuthError(friendlyAuthError(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleRequestPasswordReset = async (e) => {
    e.preventDefault();
    setAuthError("");
    setAuthNotice("");
    setAuthBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(authEmail, {
        redirectTo: window.location.origin,
      });
      if (error) throw error;
      setAuthNotice("If an account exists for that email, a reset link is on its way.");
    } catch (err) {
      setAuthError(friendlyAuthError(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSetNewPassword = async (e) => {
    e.preventDefault();
    setAuthError("");
    setAuthBusy(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
      setIsPasswordRecovery(false);
      setNewPassword("");
      setAuthNotice("Password updated.");
    } catch (err) {
      setAuthError(friendlyAuthError(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthError("");
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: inviteToken ? `${window.location.origin}/?studio-invite=${encodeURIComponent(inviteToken)}` : window.location.origin },
      });
      if (error) throw error;
    } catch (err) {
      setAuthError(friendlyAuthError(err));
    }
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    setData({ projects: [], cards: [], leads: [], invoices: [], expenses: [], teamMembers: [], activity: [], budgetPlanners: [], plannerTemplates: [], pipelineLibrary: [] });
    setView("projects");
    setSelectedProjectId(null);
  };

  // Touch drags need a brief "hold" before we commit to picking a card up.
  // Without this, any touch that starts on a card and moves vertically to
  // scroll the board gets immediately hijacked into a drag (since the old
  // 6px threshold fires on scroll gestures too), which is what caused cards
  // to get dropped in the wrong column while someone was just trying to
  // scroll. Mouse/pen drags are unaffected and still arm instantly.
  const TOUCH_HOLD_MS = 160;
  const TOUCH_CANCEL_DISTANCE = 10;

  const endDrag = useCallback(() => {
    const ds = dragStateRef.current;
    if (ds?.holdTimer) clearTimeout(ds.holdTimer);
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerup", handlePointerUp);
    window.removeEventListener("pointercancel", handlePointerUp);
    dragStateRef.current = null;
    setDragVisual(null);
    setDragOverStage(null);
  }, []);

  const handlePointerMove = useCallback((e) => {
    const ds = dragStateRef.current;
    if (!ds) return;
    const dx = e.clientX - ds.startX;
    const dy = e.clientY - ds.startY;
    const dist = Math.hypot(dx, dy);

    if (!ds.armed) {
      // Still deciding whether this is a drag or a scroll. If the finger
      // has already moved a meaningful distance before the hold timer
      // fired, this was a scroll attempt - bail out without ever calling
      // preventDefault so the browser can scroll normally.
      if (dist > TOUCH_CANCEL_DISTANCE) {
        endDrag();
      }
      return;
    }

    if (!ds.moved && dist > 6) {
      ds.moved = true;
    }
    if (ds.moved) {
      e.preventDefault();
      setDragVisual({
        title: ds.title,
        client: ds.client,
        x: e.clientX - ds.offsetX,
        y: e.clientY - ds.offsetY,
        width: ds.width,
      });
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const columnEl = el && el.closest("[data-stage]");
      setDragOverStage(columnEl ? columnEl.getAttribute("data-stage") : null);
    }
  }, []);

  const handlePointerUp = useCallback(
    (e) => {
      const ds = dragStateRef.current;
      if (ds && ds.moved) {
        suppressClickRef.current = true;
        const el = document.elementFromPoint(e.clientX, e.clientY);
        const columnEl = el && el.closest("[data-stage]");
        const stage = columnEl ? columnEl.getAttribute("data-stage") : null;
        // Dropping back into the same column is an easy, ordinary thing to
        // do (pick up, hesitate, put down) - without this check it still
        // dispatched a full "move", which for shots wipes review status
        // and the entire revision history, and for leads resets
        // stage_changed_at (restarting the archive countdown) even though
        // nothing actually changed.
        if (stage && stage !== ds.originStage) {
          if (ds.kind === "lead") {
            moveLeadStageRef.current(ds.id, stage);
          } else {
            moveCardStageRef.current(ds.id, stage);
          }
        }
      }
      endDrag();
    },
    [endDrag]
  );

  useEffect(() => {
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [handlePointerMove, handlePointerUp]);

  const handlePointerDown = (e, card, kind = "shot") => {
    if (e.button !== undefined && e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const isTouch = e.pointerType === "touch";
    const state = {
      kind,
      id: card.id,
      originStage: card.stage,
      title: kind === "lead" ? card.companyName : card.title,
      client: kind === "lead" ? card.contactPerson : card.client,
      startX: e.clientX,
      startY: e.clientY,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      width: rect.width,
      moved: false,
      // Mouse/pen: arm the drag immediately, same as before.
      // Touch: wait for a short hold so a scroll swipe never gets mistaken
      // for a drag pickup.
      armed: !isTouch,
      holdTimer: null,
    };
    dragStateRef.current = state;
    if (isTouch) {
      state.holdTimer = setTimeout(() => {
        if (dragStateRef.current === state) {
          state.armed = true;
        }
      }, TOUCH_HOLD_MS);
    }
    window.addEventListener("pointermove", handlePointerMove, { passive: false });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
  };

  const handleOpenActivity = (entry) => {
    if (!entry?.shotId) return;
    const card = cards.find((c) => String(c.id) === String(entry.shotId));
    if (!card) return;
    setSelectedActivityId(entry.id);
    setEditingCard(card);
  };

  // Notification click-through: same mechanism as the Activity tab (select project, open the shot,
  // highlight the activity entry). Returns { ok, message } so the panel can report stale items.
  const handleOpenNotification = (n) => {
    if (typeof n?.type === "string" && n.type.startsWith("intel_")) {
      // KairFlow Intelligence events open the matching conversation; only the authorized admin can.
      if (intelAccess !== true) return { ok: false, message: "KairFlow Intelligence is restricted." };
      setIntelTarget({ prospectId: n.conversationId || null, leadId: n.leadId || null, messageId: n.messageId || null, nonce: Date.now() });
      setView("projects");
      setWorkspace("leads");
      setCrmTab("intelligence");
      return { ok: true };
    }
    if (n?.type === "chat_message" && n.conversationId) {
      setChatTargetConversationId(n.conversationId);
      setChatTargetMessageId(n.messageId || null);
      setChatOpen(true);
      return { ok: true };
    }
    const project = projects.find((p) => String(p.id) === String(n.projectId));
    if (!project) return { ok: false, message: "This project no longer exists, or you no longer have access to it." };
    setSelectedProjectId(project.id);
    setView("board");
    setBoardTab("activity");
    const card = n.shotId ? cards.find((c) => String(c.id) === String(n.shotId)) : null;
    if (card) {
      setSelectedActivityId(n.id);
      setEditingCard(card);
    }
    return { ok: true };
  };

  const handleWorkflowChanged = useCallback((shotId, workflowState, reviewStatus) => {
    setData((prev) => ({
      ...prev,
      cards: prev.cards.map((c) =>
        c.id === shotId
          ? { ...c, workflowState: workflowState || c.workflowState, reviewStatus: reviewStatus || c.reviewStatus }
          : c
      ),
    }));
  }, []);

  const handleCardClick = (card) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setEditingCard(card);
  };

  // Read-only: the server-side activity_log of one lead (email entries are appended there by the database).
  const loadLeadServerTimeline = async (leadId) => {
    const { data: row, error } = await supabase.from("leads").select("activity_log").eq("id", leadId).maybeSingle();
    if (error) throw error;
    return Array.isArray(row?.activity_log) ? row.activity_log : [];
  };
  // "Open email" on a timeline entry: resolve its conversation (org-checked in the database), then show it in the Inbox.
  const openLeadEmail = async (entry) => {
    try {
      const { data: conversationId, error } = await supabase.rpc("email_message_conversation", { p_message_id: entry.emailMessageId });
      if (error || !conversationId) throw error || new Error("not found");
      setEditingLead(null);
      setOpenConversationRequest({ id: conversationId });
      setCrmTab("inbox");
    } catch {
      setLeadError("Could not open that email in the Inbox.");
    }
  };

  // Emails sent from the Inbox are written to leads.activity_log by the server, so the loaded copy can be stale. Pull any
  // new email_sent entries for one lead into app state and return the up-to-date lead. Best effort: on any failure the lead is returned as it was.
  const refreshLeadTimeline = async (lead) => {
    if (!lead?.id) return lead;
    try {
      const { data: row, error } = await supabase.from("leads").select("id, activity_log").eq("id", lead.id).maybeSingle();
      if (error || !row) return lead;
      const current = dataRef.current?.leads?.find((l) => l.id === lead.id) || lead;
      const merged = mergeEmailTimeline(current.activityLog, row.activity_log);
      if (merged === current.activityLog || merged.length === (current.activityLog || []).length) return current;
      const next = { ...current, activityLog: merged };
      setData((prev) => ({ ...prev, leads: prev.leads.map((l) => (l.id === lead.id ? next : l)) }));
      return next;
    } catch { return lead; }
  };

  const handleLeadClick = async (lead) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setEditingLead(await refreshLeadTimeline(lead));
  };

  const openProject = (id) => {
    setSelectedProjectId(id);
    setView("board");
    setBoardTab("shots");
  };

  // Must be called unconditionally, before the early returns below - React
  // requires the same hooks in the same order on every render, and several
  // renders happen while authLoading/session/loading are still resolving.
  // (selectedProject itself is computed again further down for the JSX that
  // needs it; that's a plain expression, not a hook, so it's fine there.)
  const boardDriveAction = useDriveFolderAction({
    project: projects.find((p) => p.id === selectedProjectId),
    driveEmail,
    onCreateDriveFolders: handleCreateDriveFolders,
    onRequestDriveConnect: () => setDriveConnectPrompt(true),
    onDriveError: setDriveNotice,
  });

  if (authLoading) {
    return (
      <div style={styles.loadingScreen}>
        <img src="/logo.png" alt="Kairil" style={{ ...styles.loadingClap, width: 48, height: 48, objectFit: "contain" }} />
      </div>
    );
  }

  // Session state is unknown (timed out or errored). Not "signed out": show neither the login form
  // nor app content, just a way to retry.
  if (authStatus === "stalled" || authStatus === "error") {
    return (
      <div style={styles.loadingScreen}>
        <div role="alert" style={{ textAlign: "center", maxWidth: 360, padding: 24, color: "#e8e4dc", fontFamily: "sans-serif" }}>
          <h2 style={{ margin: "0 0 8px" }}>Can't reach your account yet</h2>
          <p style={{ margin: "0 0 16px", opacity: 0.75, fontSize: 14 }}>
            {authStatus === "error" ? "Starting your session failed." : "Starting your session is taking longer than expected."} Check your connection, then try again.
          </p>
          <button type="button" style={styles.newButton} onClick={() => authBootRef.current?.retry()}>Try again</button>{" "}
          <button type="button" style={styles.newButton} onClick={() => window.location.reload()}>Reload page</button>
        </div>
      </div>
    );
  }

  if (isPasswordRecovery) {
    return (
      <div className="kf-app-shell" style={styles.app}>
        <style>{fontImport}</style>
        <div style={styles.lockScreen}>
          <div style={styles.logoMark}><img src="/logo.png" alt="Kairil" style={{ width: 24, height: 24, objectFit: "contain" }} /></div>
          <h1 style={styles.title}>Set a new password</h1>
          <p style={styles.subtitle}>Choose a new password for your account.</p>

          <form onSubmit={handleSetNewPassword} style={styles.lockForm}>
            <input
              style={styles.input}
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="New password"
              autoComplete="new-password"
              minLength={6}
              autoFocus
              required
            />
            <button type="submit" style={styles.newButton} disabled={authBusy}>
              {authBusy ? "Please wait..." : "Update password"}
            </button>
          </form>

          {authError && <p style={styles.lockError}>{authError}</p>}
          {authNotice && <p style={styles.lockNotice}>{authNotice}</p>}
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="kf-app-shell" style={styles.app}>
        <style>{fontImport}</style>
        <div style={styles.lockScreen}>
          <div style={styles.logoMark}><img src="/logo.png" alt="Kairil" style={{ width: 24, height: 24, objectFit: "contain" }} /></div>
          <h1 style={styles.title}>Kairil</h1>
          <p style={styles.subtitle}>CRM plus Shot Tracker</p>

          {inviteToken && <div className="kf-auth-invite-banner">
            <span className="kf-auth-invite-mark" aria-hidden="true">↗</span>
            <div><strong>{invitePreview ? `Join ${invitePreview.studio_name}` : "Studio invitation"}</strong>
              <p>{invitePreview ? `Welcome, ${invitePreview.display_name}. Enter your email and choose a password to get started.` : "Checking your one-time invite…"}</p>
            </div>
          </div>}

          {authMode === "reset" ? (
            <>
              <form onSubmit={handleRequestPasswordReset} style={styles.lockForm}>
                <input
                  style={styles.input}
                  type="email"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="Email"
                  autoComplete="email"
                  autoFocus
                  required
                />
                <button type="submit" style={styles.newButton} disabled={authBusy}>
                  {authBusy ? "Please wait..." : "Send reset link"}
                </button>
              </form>

              {authError && <p style={styles.lockError}>{authError}</p>}
              {authNotice && <p style={styles.lockNotice}>{authNotice}</p>}

              <button
                style={styles.switchModeButton}
                onClick={() => {
                  setAuthMode("signin");
                  setAuthError("");
                  setAuthNotice("");
                }}
              >
                Back to sign in
              </button>
            </>
          ) : (
            <>
              {!inviteToken && <button style={styles.googleButton} onClick={handleGoogleSignIn} type="button">
                <svg width="16" height="16" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.99.67-2.26 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.85A11 11 0 0 0 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.05H2.18a11 11 0 0 0 0 9.9z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1a11 11 0 0 0-9.82 6.05l3.66 2.85C6.71 7.3 9.14 5.38 12 5.38z" />
                </svg>
                Continue with Google
              </button>}

              {!inviteToken && <div style={styles.dividerRow}>
                <div style={styles.dividerLine} />
                <span style={styles.dividerText}>or</span>
                <div style={styles.dividerLine} />
              </div>}

              <form onSubmit={handleAuthSubmit} style={styles.lockForm}>
                <input
                  style={styles.input}
                  type="email"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="Email"
                  autoComplete="email"
                  autoFocus
                  required
                />
                <input
                  style={styles.input}
                  type="password"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder={inviteToken && authMode !== "signin" ? "Choose a password" : "Password"}
                  autoComplete={authMode === "signin" ? "current-password" : "new-password"}
                  minLength={inviteToken && authMode !== "signin" ? 8 : 6}
                  required
                />
                <button type="submit" style={styles.newButton} disabled={authBusy || (inviteToken && authMode !== "signin" && !invitePreview)}>
                  {authBusy ? "Please wait..." : authMode === "signin" ? "Sign in" : inviteToken ? "Join studio" : "Create account"}
                </button>
              </form>

              {authError && <p style={styles.lockError}>{authError}</p>}
              {authNotice && <p style={styles.lockNotice}>{authNotice}</p>}

              {authMode === "signin" && (
                <button
                  style={styles.switchModeButton}
                  onClick={() => {
                    setAuthMode("reset");
                    setAuthError("");
                    setAuthNotice("");
                  }}
                >
                  Forgot password?
                </button>
              )}

              <button
                style={styles.switchModeButton}
                onClick={() => {
                  setAuthMode(authMode === "signin" ? "signup" : "signin");
                  setAuthError("");
                  setAuthNotice("");
                }}
              >
                {authMode === "signin" ? (inviteToken ? "Create an account with this invite" : "Need an account? Sign up") : (inviteToken ? "Already have an account? Sign in to accept invite" : "Already have an account? Sign in")}
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div style={styles.loadingScreen}>
        <img src="/logo.png" alt="Kairil" style={{ ...styles.loadingClap, width: 48, height: 48, objectFit: "contain" }} />
      </div>
    );
  }

  const selectedProject = projects.find((p) => p.id === selectedProjectId);
  const projectCards = cards.filter((c) => c.projectId === selectedProjectId);
  const { delivered: deliveredCount, percent: overallPercent } = projectProgressFor(selectedProject, projectCards);
  const boardPipeline = getProjectPipeline(selectedProject);
  const boardRecognizedKeys = new Set(boardPipeline.rows.map((r) => r.stageKey));
  const showTabs = view === "projects";
  const studioScoped = Boolean(studioAccess?.is_member && studioAccess.role !== "master_user");
  const canSeeProjects = !studioScoped || visibleWorkspaces.includes("projects");
  const canSeeFinance = !studioScoped || visibleWorkspaces.includes("finance");
  const dashboardProjects = canSeeProjects ? projects : [];
  const dashboardCards = canSeeProjects ? cards : [];
  const dashboardInvoices = canSeeFinance ? invoices : [];
  const isProMember = settings.isAdmin || settings.plan === "pro";
  const hasProAccess = PRO_GATING_TEMPORARILY_DISABLED || isProMember;
  const showProBadge = !isProMember;
  const activeProjectCount = projects.filter((p) => !p.archived).length;
  const atProjectLimit = !hasProAccess && activeProjectCount >= FREE_PROJECT_LIMIT;
  const atBudgetPlannerLimit = !hasProAccess && budgetPlanners.length >= FREE_BUDGET_PLANNER_LIMIT;

  return (
    <div className="kf-app-shell" style={styles.app}>
      <style>{fontImport}</style>

      {inviteAcceptanceMessage && <div className="kf-invite-status" role="status">
        <span>{inviteAcceptanceMessage}</span>
        <button type="button" aria-label="Dismiss invitation message" onClick={() => setInviteAcceptanceMessage("")}>×</button>
      </div>}

      <div className="kf-chat-widget">
        <div className={`kf-chat-popup${chatOpen ? " is-open" : ""}`} hidden={!chatOpen} role="dialog" aria-label="Studio chat" aria-modal="false">
          <ChatPage
            userId={userId}
            initialConversationId={chatTargetConversationId}
            initialMessageId={chatTargetMessageId}
            onConversationChange={handleChatConversationChange}
            onUnreadCountChange={setChatUnreadCount}
            onIncomingMessage={() => { playMessageTone(); }}
            activeOrganizationId={activeStudioOrganizationId}
            onOrganizationChange={handleSwitchStudio}
            onClose={() => setChatOpen(false)}
          />
        </div>
        <button type="button" className="kf-chat-launcher" onClick={() => setChatOpen((open) => !open)} aria-label={chatOpen ? "Minimize chat" : "Open chat"} aria-expanded={chatOpen} title={chatOpen ? "Minimize chat" : "Chat"}>
          <svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {chatOpen ? <path d="m6 6 12 12M18 6 6 18" /> : <><path d="M20 11.5a7.6 7.6 0 0 1-8 7.5 8.8 8.8 0 0 1-3.8-.8L4 20l1-3.4A7.1 7.1 0 0 1 4 12c0-4.1 3.6-7.5 8-7.5s8 3.1 8 7Z" /><path d="M8 11.8h.01M12 11.8h.01M16 11.8h.01" /></>}
          </svg>
          {!chatOpen && chatUnreadCount > 0 && <span className="kf-chat-launcher-badge">{chatUnreadCount > 99 ? "99+" : chatUnreadCount}</span>}
        </button>
      </div>

      {driveNotice && (
        <div style={styles.driveToast}>
          <span>{driveNotice}</span>
          <button style={styles.iconButton} onClick={() => setDriveNotice("")}>
            <CloseIcon />
          </button>
        </div>
      )}

      {patreonNotice && (
        <div style={styles.driveToast}>
          <span>{patreonNotice}</span>
          <button style={styles.iconButton} onClick={() => setPatreonNotice("")}>
            <CloseIcon />
          </button>
        </div>
      )}

      {driveConnectPrompt && (
        <div style={{ ...styles.driveToast, flexWrap: "wrap", justifyContent: "center" }}>
          <span>Connect Google Drive to create project folders.</span>
          <button
            type="button"
            style={{ ...styles.addRevisionButton, alignSelf: "center", flexShrink: 0 }}
            onClick={() => {
              setDriveConnectPrompt(false);
              handleConnectDrive();
            }}
          >
            Connect Google Drive
          </button>
          <button style={styles.iconButton} onClick={() => setDriveConnectPrompt(false)}>
            <CloseIcon />
          </button>
        </div>
      )}

      <header className={showTabs ? "kf-app-header kf-app-header-with-tabs" : "kf-app-header"} style={styles.header}>
        <div className="kf-app-header-left" style={styles.headerLeft}>
          {view === "board" ? (
            <button style={styles.backButton} onClick={() => setView("projects")}>
              <BackIcon />
            </button>
          ) : view === "settings" ? (
            <button style={styles.backButton} onClick={() => setView(settingsReturnView)}>
              <BackIcon />
            </button>
          ) : (
            <div style={styles.logoMark}><img src="/logo.png" alt="Kairil" style={{ width: 24, height: 24, objectFit: "contain" }} /></div>
          )}
          <div>
            {view !== "projects" && (
              <h1 style={styles.title}>
                {view === "board"
                  ? selectedProject?.name || "Project"
                  : settings.displayName || getDisplayName(session.user) || settings.studioName || "Kairil"}
              </h1>
            )}
            <p style={styles.subtitle}>
              {view === "board"
                ? selectedProject?.client || settings.studioName
                : view === "settings"
                ? "Studio & account preferences"
                : session.user.email}
            </p>
          </div>
        </div>
        {showTabs && (
          <nav className="kf-primary-tabs" style={{ ...styles.tabRow, borderBottom: "none", padding: 0, marginBottom: 0 }} aria-label="Main modules">
          <button
            className={tutorialHighlightTarget === "dashboard" ? "kf-tutorial-highlight" : undefined}
            style={{ ...styles.tabButton, ...(workspace === "dashboard" ? styles.tabButtonActive : {}) }}
            onClick={() => setWorkspace("dashboard")}
          >
            Dashboard
          </button>
          {visibleWorkspaces.includes("leads") && <button
            className={tutorialHighlightTarget === "leads" ? "kf-tutorial-highlight" : undefined}
            style={{ ...styles.tabButton, ...(workspace === "leads" ? styles.tabButtonActive : {}) }}
            onClick={() => setWorkspace("leads")}
          >
            Leads
          </button>}
          {visibleWorkspaces.includes("planner") && <button
            style={{ ...styles.tabButton, ...(workspace === "planner" ? styles.tabButtonActive : {}) }}
            onClick={() => setWorkspace("planner")}
          >
            Planner
          </button>}
          {visibleWorkspaces.includes("projects") && <button
            className={tutorialHighlightTarget === "projects" ? "kf-tutorial-highlight" : undefined}
            style={{ ...styles.tabButton, ...(workspace === "projects" ? styles.tabButtonActive : {}) }}
            onClick={() => setWorkspace("projects")}
          >
            Projects
          </button>}
          {visibleWorkspaces.includes("teams") && <button
            className={tutorialHighlightTarget === "teams" ? "kf-tutorial-highlight" : undefined}
            style={{ ...styles.tabButton, ...(workspace === "teams" ? styles.tabButtonActive : {}) }}
            onClick={() => setWorkspace("teams")}
          >
            Teams{showProBadge && <> <span style={styles.proBadge}>PRO</span></>}
          </button>}
          {visibleWorkspaces.includes("finance") && <button
            className={tutorialHighlightTarget === "finance" ? "kf-tutorial-highlight" : undefined}
            style={{ ...styles.tabButton, ...(workspace === "finance" ? styles.tabButtonActive : {}) }}
            onClick={() => setWorkspace("finance")}
          >
            Finance
          </button>}
          {visibleWorkspaces.includes("payments") && (canAccessPayments(settings) ? (
            <button
              className={tutorialHighlightTarget === "payments" ? "kf-tutorial-highlight" : undefined}
              style={{ ...styles.tabButton, ...(workspace === "payments" ? styles.tabButtonActive : {}) }}
              onClick={() => setWorkspace("payments")}
            >
              Payments
            </button>
          ) : (
            // Non-admins see Payments, locked. aria-disabled (not disabled) so a click can explain why.
            <button
              type="button"
              aria-disabled="true"
              title="Coming Soon"
              style={{ ...styles.tabButton, opacity: 0.5, cursor: "not-allowed", display: "inline-flex", alignItems: "center", gap: 8 }}
              onClick={() => setShowPaymentsLocked(true)}
            >
              <span>Payments</span>
              <span style={{ fontSize: 10, fontWeight: 600, padding: "1px 7px", borderRadius: 99, border: "1px solid currentColor" }}>Soon</span>
            </button>
          ))}
          {/* Kaistream is admin only. Unlike Payments it is not teased to other accounts: the tab simply is not there. */}
          {visibleWorkspaces.includes("kaistream") && canAccessKaistream(settings) && (
            <button
              className={tutorialHighlightTarget === "kaistream" ? "kf-tutorial-highlight" : undefined}
              style={{ ...styles.tabButton, ...(workspace === "kaistream" ? styles.tabButtonActive : {}) }}
              onClick={() => setWorkspace("kaistream")}
            >
              Kaistream
            </button>
          )}
          </nav>
        )}
        <div className="kf-app-header-right" style={styles.headerRight}>
          {studioMemberships.length > 1 && (
            <label style={{ display: "flex", alignItems: "center", gap: 7, color: "var(--kf-muted, #9caeb5)", fontSize: 12 }}>
              <span>Studio</span>
              <select
                aria-label="Switch active studio"
                title="Switch the active studio workspace"
                value={activeStudioOrganizationId}
                onChange={(event) => handleSwitchStudio(event.target.value)}
                style={{ ...styles.input, width: 190, minWidth: 130, margin: 0, padding: "8px 10px", fontSize: 12 }}
              >
                {studioMemberships.map((membership) => (
                  <option key={membership.organization_id} value={membership.organization_id}>
                    {membership.organization_name} — {String(membership.role || "member").replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span style={styles.saveIndicator}>
            {saveState === "saving" && "Saving..."}
            {saveState === "saved" && "Saved"}
            {saveState === "error" && "Save failed"}
          </span>
          <NotificationCenter notifications={notifications} onNavigate={handleOpenNotification} buttonStyle={styles.iconButtonGhost} />
          {canAccessEmail(emailAccess) && visibleWorkspaces.includes("leads") && (
            <button
              type="button"
              style={{ ...styles.iconButtonGhost, position: "relative" }}
              onClick={() => {
                setView("projects");
                setWorkspace("leads");
                setCrmTab("inbox");
              }}
              aria-label={emailInbox.unread > 0 ? `Inbox, ${emailInbox.unread} unread` : "Inbox"}
              title="Inbox"
            >
              <InboxIcon />
              {emailInbox.unread > 0 && (
                <span
                  aria-hidden="true"
                  style={{ position: "absolute", top: -4, right: -4, minWidth: 18, height: 18, padding: "0 5px", boxSizing: "border-box", borderRadius: 999, background: "#e26f6f", color: "#fff", fontSize: 10.5, fontWeight: 700, lineHeight: "18px", textAlign: "center" }}
                >
                  {emailInbox.unread > 99 ? "99+" : emailInbox.unread}
                </span>
              )}
            </button>
          )}
          {view !== "settings" && (
          <button
            className={tutorialHighlightTarget === "settings" ? "kf-tutorial-highlight" : undefined}
            style={styles.iconButtonGhost}
            onClick={() => {
              if (view !== "settings") setSettingsReturnView(view);
              setView("settings");
            }}
            title="Settings"
          >
            <GearIcon />
          </button>
          )}
          {view === "settings" ? null : view === "board" && boardTab === "invoices" ? (
            <button
              className="kf-header-primary" style={styles.newButton}
              onClick={() =>
                setEditingInvoice(
                  emptyInvoice(
                    selectedProjectId,
                    nextInvoiceNumber(ownInvoices),
                    selectedProject?.currency || settings.currencySymbol,
                    "invoice",
                    defaultLanguageFor(invoices.filter((inv) => inv.projectId === selectedProjectId))
                  )
                )
              }
            >
              <PlusIcon />
              New invoice
            </button>
          ) : view === "board" && boardTab === "activity" ? null : view === "board" && studioAccess?.is_member === true && studioAccess.role !== "master_user" && Number(studioAccess.editable_project_count || 0) === 0 ? null : view === "board" ? (
            <button
              className="kf-header-primary" style={styles.newButton}
              onClick={() =>
                setEditingCard(
                  emptyCard(
                    boardPipeline.enabled[0]?.stageKey || DELIVERED_STAGE_KEY,
                    selectedProjectId,
                    settings.defaultShotPriority
                  )
                )
              }
            >
              <PlusIcon />
              New shot
            </button>
          ) : workspace === "leads" && (studioAccess === null || (studioAccess?.is_member === true && (studioAccess.role === "master_user" || studioAccess.department_permission_keys?.includes("crm.write")))) ? (
            <button className="kf-header-primary" style={styles.newButton} onClick={() => setEditingLead(emptyLead())}>
              <PlusIcon />
              New lead
            </button>
          ) : workspace === "leads" ? null : workspace === "finance" && (!studioAccess?.is_member || studioAccess.role === "master_user") ? (
            <button className="kf-header-primary" style={styles.newButton} onClick={() => setEditingExpense(emptyExpense())}>
              <PlusIcon />
              New expense
            </button>
          ) : workspace === "teams" && (studioAccess === null || (studioAccess?.is_member === true && studioAccess.role === "master_user")) ? (
            <button className="kf-header-primary" style={styles.newButton} onClick={() => setEditingTeamMember(emptyTeamMember())}>
              <PlusIcon />
              New member
            </button>
          ) : workspace === "teams" ? null : workspace === "planner" && !editingBudgetPlanner && plannerTab === "prices" ? null : workspace === "planner" && !editingBudgetPlanner ? (
            <>
              <button
                className="kf-header-primary" style={styles.newButton}
                onClick={() => setEditingBudgetPlanner(emptyBudgetPlanner({ currency: settings.currencySymbol }))}
                disabled={atBudgetPlannerLimit}
                title={
                  atBudgetPlannerLimit
                    ? `Free plan is limited to ${FREE_BUDGET_PLANNER_LIMIT} budget plans. Delete one or upgrade to Pro.`
                    : undefined
                }
              >
                <PlusIcon />
                New plan
              </button>
              <select
                style={{ ...styles.input, width: 200, marginLeft: 8 }}
                value=""
                disabled={atBudgetPlannerLimit}
                title="Start a new plan pre-filled from a template"
                onChange={(e) => {
                  const templateId = e.target.value;
                  e.target.value = "";
                  if (!templateId) return;
                  const template = [...BUILT_IN_PLANNER_TEMPLATES, ...plannerTemplates].find((t) => t.id === templateId);
                  if (!template) return;
                  setEditingBudgetPlanner(
                    emptyBudgetPlanner({
                      currency: settings.currencySymbol,
                      projectType: template.projectType || "",
                      targetProfitPercent: template.targetProfitPercent ?? 25,
                      departmentAllocations: template.departmentAllocations || defaultDepartmentAllocations(),
                      crew: template.crew || [],
                      scope: { ...emptyBudgetPlanner().scope, ...(template.scope || {}) },
                      templateId: template.builtin ? null : template.id,
                    })
                  );
                }}
              >
                <option value="">New from template…</option>
                <optgroup label="Built-in">
                  {BUILT_IN_PLANNER_TEMPLATES.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </optgroup>
                {plannerTemplates.length > 0 && (
                  <optgroup label="Your templates">
                    {plannerTemplates.map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </optgroup>
                )}
              </select>
            </>
          ) : workspace === "planner" && editingBudgetPlanner ? (
            <button style={styles.cancelButton} onClick={() => setEditingBudgetPlanner(null)}>
              <BackIcon />
              All plans
            </button>
          ) : workspace === "dashboard" || workspace === "payments" || workspace === "kaistream" ? null : (
            <button
              className="kf-header-primary" style={styles.newButton}
              onClick={() => setEditingProject(emptyProject({ currency: settings.currencySymbol }))}
              disabled={atProjectLimit}
              title={atProjectLimit ? `Free plan is limited to ${FREE_PROJECT_LIMIT} active projects. Archive one or upgrade to Pro.` : undefined}
            >
              <PlusIcon />
              New project
            </button>
          )}
        </div>
      </header>

      {/* Mounted here - unconditionally, at the app root - rather than
          inside DashboardPanel, so the floating pop-out window it can open
          survives switching workspaces/tabs. DashboardPanel only unmounts
          when the Dashboard workspace isn't active, and this component used
          to live inside it; navigating to Leads/Finance/etc. tore it down
          and, with it, any open pop-out. `visible` keeps its own on-page
          tile showing only on the Dashboard, matching the old layout. */}
      <StudioTimeCard userId={userId} visible={view === "projects" && workspace === "dashboard"} accountConfig={settings.userPrefs?.focusTimer} />


      {view === "board" && (
        <div className="kf-secondary-tabs" style={styles.tabRow}>
          <button
            style={{ ...styles.tabButton, ...(boardTab === "shots" ? styles.tabButtonActive : {}) }}
            onClick={() => setBoardTab("shots")}
          >
            Shots
          </button>
          <button
            style={{ ...styles.tabButton, ...(boardTab === "invoices" ? styles.tabButtonActive : {}) }}
            onClick={() => setBoardTab("invoices")}
          >
            Invoices
          </button>
          <button
            style={{ ...styles.tabButton, ...(boardTab === "activity" ? styles.tabButtonActive : {}) }}
            onClick={() => setBoardTab("activity")}
          >
            Activity
          </button>
          {selectedProject && (
            <button
              type="button"
              style={{
                ...styles.addRevisionButton,
                alignSelf: "center",
                fontSize: 13,
                padding: "8px 16px",
                ...(boardDriveAction.connected ? {} : { opacity: 0.6 }),
              }}
              onClick={boardDriveAction.handleDriveAction}
              disabled={boardDriveAction.creatingFolders}
              title={boardDriveAction.tooltip}
              aria-label={boardDriveAction.tooltip}
            >
              {boardDriveAction.creatingFolders ? <SpinnerIcon /> : <FolderIcon />}
              {boardDriveAction.label}
            </button>
          )}
        </div>
      )}

      {view === "board" && boardTab === "shots" && (
        <div className="kf-progress-bar" style={styles.progressBar}>
          {pipelineSummaryLabel(selectedProject) && (
            <div style={{ ...styles.progressLabel, fontSize: 11.5, opacity: 0.75, marginBottom: 4 }}>
              {pipelineSummaryLabel(selectedProject)}
            </div>
          )}
          <div style={styles.progressLabelRow}>
            <span style={styles.progressLabel}>
              {projectCards.length === 0
                ? "No shots yet"
                : `${deliveredCount} of ${projectCards.length} shots delivered`}
            </span>
            {overallPercent !== null && (
              <span style={styles.progressPercent}>{overallPercent}%</span>
            )}
          </div>
          <div style={styles.progressTrack}>
            <div style={{ ...styles.progressFill, width: `${overallPercent ?? 0}%` }} />
          </div>
        </div>
      )}

      {view === "settings" && (
        <SettingsPage
          key={userId}
          settings={settings}
          userId={userId}
          email={session.user.email}
          pipelineLibrary={pipelineLibrary}
          reasonDefaults={{ lost: LOST_REASONS, disqualified: DISQUALIFY_REASONS }}
          periodOptions={[{ id: "all", label: "All time" }, ...DASHBOARD_PERIOD_OPTIONS.map(({ id, label }) => ({ id, label }))]}
          drive={{ email: driveEmail, onConnect: handleConnectDrive }}
          patreon={{ email: patreonEmail, connected: patreonConnected, isPro: patreonIsPro, onConnect: handleConnectPatreon }}
          links={{ manage: PATREON_MANAGE_URL, checkout: PATREON_CHECKOUT_URL, freeLimit: FREE_PROJECT_LIMIT, gatingDisabled: PRO_GATING_TEMPORARILY_DISABLED }}
          onEnableNotifications={async () => (notificationsSupported() ? Notification.requestPermission() : "unsupported")}
          onReplayTutorial={handleReplayTutorial}
          onOpenSupport={() => {
            setView(settingsReturnView);
            setShowSupportModal(true);
          }}
          onExport={handleExport}
          onSignOut={handleSignOut}
          onAccountAction={handleAccountAction}
          studioScoped={studioScoped}
          workspaceAccess={visibleWorkspaces}
          onSave={handleSaveSettings}
          onClose={handleCloseSettings}
        />
      )}

      {view === "projects" && workspace === "dashboard" && studioScoped && (
        <DepartmentHome
          studioAccess={studioAccess}
          workspaces={visibleWorkspaces}
          leads={leads}
          cards={cards}
          projects={projects}
          onGoTo={(target) => { if (visibleWorkspaces.includes(target)) setWorkspace(target); }}
          onOpenLead={(lead) => setEditingLead(lead)}
          onOpenShot={(card) => { openProject(card.projectId); setEditingCard(card); }}
        />
      )}

      {view === "projects" && workspace === "dashboard" && !studioScoped && (
        <DashboardPanel
          projects={dashboardProjects}
          cards={dashboardCards}
          leads={leads}
          invoices={dashboardInvoices}
          expenses={studioScoped && !canSeeFinance ? [] : expenses}
          settings={settings}
          fxRates={fxRates}
          onOpenProject={openProject}
          onGoToProjects={() => { if (visibleWorkspaces.includes("projects")) setWorkspace("projects"); }}
          onGoToPayments={() => { if (visibleWorkspaces.includes("payments")) setWorkspace("payments"); }}
          onGoToFinance={() => { if (visibleWorkspaces.includes("finance")) setWorkspace("finance"); }}
          onOpenLead={(lead) => setEditingLead(lead)}
          onOpenShot={(card) => { openProject(card.projectId); setEditingCard(card); }}
          onOpenContact={() => { setWorkspace("leads"); setCrmTab("contacts"); }}
          onNewProject={() => setEditingProject(emptyProject({ currency: settings.currencySymbol }))}
          onNewLead={() => setEditingLead(emptyLead())}
          onNewInvoice={canSeeFinance ? () => { setWorkspace("finance"); setPickInvoiceProject(true); } : undefined}
          onNewExpense={canSeeFinance ? () => setEditingExpense(emptyExpense()) : undefined}
          onGoToLeads={(filters = {}) => {
            setLeadStatusFilter(filters.status || "all");
            setLeadPriorityFilter(filters.priority || "all");
            setLeadFollowupFilter(filters.followup || "all");
            setLeadSourceFilter(filters.source === "ai" ? "ai" : "all");
            setLeadChannelFilter("all");
            setShowArchivedLeads(false);
            setCrmTab("pipeline");
            setWorkspace("leads");
          }}
          onGoToIntelligence={canAccessIntelligence(intelAccess) ? () => { setCrmTab("intelligence"); setWorkspace("leads"); } : undefined}
          user={session?.user}
          userId={userId}
          financeV3OrgId={FINANCE_V3_UI ? activeStudioOrganizationId : ""}
        />
      )}

      {view === "projects" && workspace === "projects" && (
        <div className="kf-centered">
        <ProjectsGrid
          projects={projects}
          cards={cards}
          onOpen={openProject}
          onEdit={setEditingProject}
          onNew={() => setEditingProject(emptyProject({ currency: settings.currencySymbol }))}
          onToggleArchive={handleToggleArchive}
          driveEmail={driveEmail}
          onCreateDriveFolders={handleCreateDriveFolders}
          onRequestDriveConnect={() => setDriveConnectPrompt(true)}
          onDriveError={setDriveNotice}
        />
        </div>
      )}

      {view === "projects" && workspace === "leads" && (
        <div className="kf-crm-layout">
          <nav className="kf-crm-sidebar" role="tablist" aria-label="CRM sections">
            {[ ["pipeline", "Pipeline"], ["contacts", "Contacts"], ["portfolio", "Portfolio"], ...(canAccessEmail(emailAccess) ? [["inbox", "Inbox"]] : []), ...(canAccessIntelligence(intelAccess) ? [["intelligence", "Intelligence"]] : []) ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-label={label}
                aria-selected={crmTab === id}
                title={label}
                className={crmTab === id ? "kf-crm-nav-item is-active" : "kf-crm-nav-item"}
                onClick={() => setCrmTab(id)}
              >
                {crmTab === id ? <span>{label}</span> : <CrmSectionIcon id={id} />}
                {id === "inbox" && emailInbox.unread > 0 && <span className="kf-crm-nav-badge" aria-label={`${emailInbox.unread} unread emails`}>{emailInbox.unread > 99 ? "99+" : emailInbox.unread}</span>}
              </button>
            ))}
          </nav>
          <div className="kf-crm-content">


      {view === "projects" && workspace === "leads" && leadError && (
        <div role="alert" style={{ margin: "0 0 10px", padding: "10px 14px", borderRadius: 8, background: "rgba(255,77,77,0.12)", border: "1px solid rgba(255,77,77,0.35)", color: "#FF9A9A", fontSize: 13, display: "flex", gap: 10, alignItems: "center" }}>
          <span style={{ flex: 1 }}>{leadError}</span>
          <button type="button" aria-label="Dismiss" style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", fontSize: 16 }} onClick={() => setLeadError("")}>{"\u00d7"}</button>
        </div>
      )}

      {view === "projects" && workspace === "leads" && crmTab === "contacts" && (
        <ContactsPage
          stageLabels={Object.fromEntries(ALL_LEAD_STAGES.map((s) => [s.id, s.label]))}
          projects={projects}
          cards={cards}
          studio={{
            name: settings.studioName,
            legalName: settings.studioLegalName,
            paymentTermsDays: settings.defaultPaymentTermsDays,
            milestoneDefaults: settings.milestoneDefaults,
            currency: settings.currencySymbol,
          }}
        />
      )}

      {view === "projects" && workspace === "leads" && crmTab === "portfolio" && <PortfolioTab driveEmail={driveEmail} onConnectDrive={handleConnectDrive} />}

      {view === "projects" && workspace === "leads" && crmTab === "pipeline" && (
        <div className="kf-page-gutter">
          <div className="kf-field-row" style={styles.fieldRow}>
            <input
              style={styles.input}
              value={leadSearch}
              onChange={(e) => setLeadSearch(e.target.value)}
              placeholder="Search company, contact, email, website, notes..."
            />
            <select
              style={styles.input}
              value={leadStatusFilter}
              onChange={(e) => setLeadStatusFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              {ALL_LEAD_STAGES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <select
              style={styles.input}
              value={leadFollowupFilter}
              onChange={(e) => setLeadFollowupFilter(e.target.value)}
            >
              <option value="all">Any follow-up</option>
              <option value="due">Due</option>
              <option value="soon">Due within 2 days</option>
              <option value="upcoming">Upcoming</option>
              <option value="completed">Completed</option>
              <option value="none">None</option>
            </select>
          </div>
          <div style={{ ...styles.lostReasonGrid, marginBottom: 12 }}>
            <button
              type="button"
              style={{
                ...styles.reviewStatusButton,
                borderColor: leadChannelFilter === "all" ? teal : border,
                color: leadChannelFilter === "all" ? tealLight : textMuted,
                background: leadChannelFilter === "all" ? "rgba(47,191,166,0.1)" : "transparent",
              }}
              onClick={() => setLeadChannelFilter("all")}
            >
              All channels
            </button>
            {(settings.leadChannels || DEFAULT_LEAD_CHANNELS).map((channel) => (
              <button
                key={channel}
                type="button"
                style={{
                  ...styles.reviewStatusButton,
                  borderColor: leadChannelFilter === channel ? teal : border,
                  color: leadChannelFilter === channel ? tealLight : textMuted,
                  background: leadChannelFilter === channel ? "rgba(47,191,166,0.1)" : "transparent",
                }}
                onClick={() => setLeadChannelFilter(channel)}
              >
                {channel}
              </button>
            ))}
            <span style={{ width: 1, background: border, margin: "0 4px" }} />
            <button
              type="button"
              style={{
                ...styles.reviewStatusButton,
                borderColor: leadPriorityFilter === "all" ? teal : border,
                color: leadPriorityFilter === "all" ? tealLight : textMuted,
                background: leadPriorityFilter === "all" ? "rgba(47,191,166,0.1)" : "transparent",
              }}
              onClick={() => setLeadPriorityFilter("all")}
            >
              All priorities
            </button>
            {LEAD_PRIORITIES.map((p) => (
              <button
                key={p.id}
                type="button"
                style={{
                  ...styles.reviewStatusButton,
                  borderColor: leadPriorityFilter === p.id ? teal : border,
                  color: leadPriorityFilter === p.id ? tealLight : textMuted,
                  background: leadPriorityFilter === p.id ? "rgba(47,191,166,0.1)" : "transparent",
                }}
                onClick={() => setLeadPriorityFilter(p.id)}
              >
                <PriorityMark meta={p} tight />{p.label}
              </button>
            ))}
            <span style={{ width: 1, background: border, margin: "0 4px" }} />
            {(leads.some(isAiGeneratedLead) || leadSourceFilter === "ai") && (
              <button
                type="button"
                aria-pressed={leadSourceFilter === "ai"}
                style={{
                  ...styles.reviewStatusButton,
                  borderColor: leadSourceFilter === "ai" ? teal : border,
                  color: leadSourceFilter === "ai" ? tealLight : textMuted,
                  background: leadSourceFilter === "ai" ? "rgba(47,191,166,0.1)" : "transparent",
                }}
                onClick={() => setLeadSourceFilter(leadSourceFilter === "ai" ? "all" : "ai")}
              >
                AI Generated
              </button>
            )}
            <button
              type="button"
              style={{
                ...styles.reviewStatusButton,
                borderColor: showArchivedLeads ? teal : border,
                color: showArchivedLeads ? tealLight : textMuted,
                background: showArchivedLeads ? "rgba(47,191,166,0.1)" : "transparent",
              }}
              onClick={() => setShowArchivedLeads((v) => !v)}
            >
              <ArchiveIcon /> {showArchivedLeads ? "Showing archived" : "Show archived"}
            </button>
          </div>

          {showArchivedLeads ? (
            <div style={styles.timeline}>
              {leads.filter((l) => l.archivedAt && leadMatchesActiveFilters(l)).length === 0 && (
                <p style={styles.fieldHint}>No archived leads match your filters.</p>
              )}
              {leads
                .filter((l) => l.archivedAt && leadMatchesActiveFilters(l))
                .map((lead) => (
                  <div key={lead.id} style={{ ...styles.card, cursor: "pointer" }} onClick={() => handleLeadClick(lead)}>
                    <div style={styles.cardTop}>
                      <span style={styles.cardTitle}>{lead.companyName || "Untitled lead"}{isAiGeneratedLead(lead) && <AiGeneratedBadge />}</span>
                    </div>
                    <div style={styles.cardFooter}>
                      <span style={styles.cardTag}>
                        {ALL_LEAD_STAGES.find((s) => s.id === lead.stage)?.label || lead.stage}
                      </span>
                      <span style={styles.cardTag}>Archived {formatShortDate(lead.archivedAt)}</span>
                    </div>
                  </div>
                ))}
            </div>
          ) : (
            <div style={{ ...styles.board, touchAction: dragVisual ? "none" : "auto" }}>
              {ALL_LEAD_STAGES.map((stage) => {
                const stageLeads = leads.filter((l) => {
                  if (l.stage !== stage.id) return false;
                  if (l.archivedAt) return false;
                  return leadMatchesActiveFilters(l);
                });
                const isOver = dragOverStage === stage.id;
                return (
                  <div
                    key={stage.id}
                    data-stage={stage.id}
                    style={{ ...styles.column, ...(isOver ? styles.columnOver : {}) }}
                  >
                    <div style={styles.columnHeader}>
                      <span style={styles.columnLabel}>{stage.label}</span>
                      <span style={styles.columnCount}>{stageLeads.length}</span>
                    </div>
                    <div style={styles.columnBody}>
                      {stageLeads.length === 0 && (
                        <button
                          style={styles.emptyAdd}
                          onClick={() =>
                            setEditingLead(
                              emptyLead(stage.id, leadChannelFilter === "all" ? "" : leadChannelFilter)
                            )
                          }
                        >
                          <PlusIcon />
                          Add lead
                        </button>
                      )}
                      {stageLeads.map((lead) => {
                        const { sent: sentCount, total: emailTotal } = emailsSentSummary(lead.emails, settings.followupSchedule || DEFAULT_FOLLOWUP_SCHEDULE);
                        const priorityMeta = LEAD_PRIORITIES.find((p) => p.id === lead.priority);
                        return (
                          <div
                            key={lead.id}
                            onPointerDown={(e) => handlePointerDown(e, lead, "lead")}
                            onClick={() => handleLeadClick(lead)}
                            style={{
                              ...styles.card,
                              opacity: dragStateRef.current?.id === lead.id && dragVisual ? 0.4 : 1,
                              touchAction: dragStateRef.current?.id === lead.id && dragVisual ? "none" : "pan-y",
                            }}
                          >
                            <div style={styles.cardTop}>
                              <span style={styles.cardTitle}>
                                <PriorityMark meta={priorityMeta} />
                                {lead.companyName || "Untitled lead"}
                                {isAiGeneratedLead(lead) && <AiGeneratedBadge />}
                              </span>
                            </div>
                            {lead.contactPerson && (
                              <div style={styles.cardMeta}>{lead.contactPerson}</div>
                            )}
                            <div style={styles.cardFooter}>
                              <span style={styles.cardTag} title="Where this lead is being contacted">via {lead.contactedVia || DEFAULT_CONTACT_CHANNEL}</span>
                              {lead.channel && (
                                <span style={styles.cardTag}>{lead.channel}</span>
                              )}
                              {sentCount > 0 && (
                                <span style={styles.cardTag}>{sentCount}/{emailTotal} emails sent</span>
                              )}
                              {lead.needsFollowup && (
                                <span style={{ ...styles.cardTag, color: followupTagColor(lead) }}>
                                  Needs follow-up{lead.followupDate ? ` \u00b7 ${formatShortDate(lead.followupDate)}` : ""}
                                </span>
                              )}
                              {stageTakesOutcomeReason(lead.stage) && lead.outcomeReason && (
                                <span style={styles.cardTag}>{lead.outcomeReason}</span>
                              )}
                            </div>
                            {canAccessEmail(emailAccess) && (() => {
                              const target = leadComposeTarget(lead, userId);
                              if (!target) return null;
                              return (
                                <button
                                  type="button"
                                  style={styles.cardCompose}
                                  title={`Compose an email to ${target.to}`}
                                  aria-label={`Compose email to ${target.label}`}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => { e.stopPropagation(); setLeadComposeModal({ ...target, nonce: Date.now() }); }}
                                >
                                  Compose
                                </button>
                              );
                            })()}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {view === "projects" && workspace === "leads" && crmTab === "inbox" && canAccessEmail(emailAccess) && <InboxModule access={emailAccess} supabase={supabase} leads={leads} composeRequest={composeRequest} onComposeHandled={() => setComposeRequest(null)} openConversationRequest={openConversationRequest} onOpenConversationHandled={() => setOpenConversationRequest(null)} onUnreadChanged={emailInbox.refresh} onLeadEmailSent={(leadId) => { const l = leads.find((x) => x.id === leadId); if (l) refreshLeadTimeline(l); }} onOpenLead={async (leadId) => { const l = leads.find((x) => x.id === leadId); if (l) { const fresh = await refreshLeadTimeline(l); setCrmTab("pipeline"); setEditingLead(fresh); } }} />}
      {view === "projects" && workspace === "leads" && crmTab === "intelligence" && canAccessIntelligence(intelAccess) && <IntelligenceModule access={intelAccess} supabase={supabase} target={intelTarget} onOpenLead={(leadId) => { const l = leads.find((x) => x.id === leadId); if (l) { setCrmTab("pipeline"); setEditingLead(l); } }} />}
          </div>
        </div>
      )}

      {view === "projects" && workspace === "finance" && FINANCE_V3_UI && (
        <FinanceV3Entry organizationId={activeStudioOrganizationId} />
      )}

      {view === "projects" && workspace === "finance" && !FINANCE_V3_UI && (
        <>
          {/* Finance ledger/payment writes remain user-scoped. Keep shared records
              out of its calculations until cross-owner read-only Finance is designed. */}
          <FinanceModule
            userId={userId}
            projects={projects.filter((project) => !project.ownerUserId || project.ownerUserId === userId)}
            invoices={invoices.filter((invoice) => !invoice.ownerUserId || invoice.ownerUserId === userId)}
            expenses={expenses.filter((expense) => !expense.ownerUserId || expense.ownerUserId === userId)}
            cards={cards}
            teamMembers={teamMembers}
            liveRates={fxRates}
            onNewInvoice={() => setPickInvoiceProject(true)}
            onEditInvoice={setEditingInvoice}
            onNewExpense={() => setEditingExpense(emptyExpense(null, { category: "Rent" }))}
            onEditExpense={setEditingExpense}
            refreshApp={refreshFinanceSources}
          />
          {pickInvoiceProject && (
            <ProjectPicker
              projects={projects}
              onClose={() => setPickInvoiceProject(false)}
              onPick={(proj) => {
                setPickInvoiceProject(false);
                setEditingInvoice(
                  emptyInvoice(proj.id, nextInvoiceNumber(ownInvoices), proj.currency || settings.currencySymbol, "invoice", defaultLanguageFor(invoices.filter((inv) => inv.projectId === proj.id)))
                );
              }}
            />
          )}
        </>
      )}

      {view === "projects" && workspace === "payments" && !canAccessPayments(settings) && <PaymentsRestricted />}
      {view === "projects" && workspace === "payments" && canAccessPayments(settings) && (
        <PaymentsModule
          userId={userId}
          projects={projects}
          invoices={invoices}
          teamMembers={teamMembers}
          cards={cards}
          defaultPeriod={settings.userPrefs?.dashboardPeriod || "all"}
          onOpenProject={openProject}
          onGoFinance={() => setWorkspace("finance")}
          onGoTeams={() => setWorkspace("teams")}
          refreshApp={refreshFinanceSources}
        />
      )}

      {view === "projects" && workspace === "kaistream" && visibleWorkspaces.includes("kaistream") && canAccessKaistream(settings) && (
        <div className="kf-centered">
          <KaistreamModule key={userId} user={{ id: userId, email: session?.user?.email || "" }} />
        </div>
      )}

      {view === "projects" && workspace === "teams" && !hasProAccess && (
        <ProUpgradePrompt feature="Teams" />
      )}
      {view === "projects" && workspace === "teams" && hasProAccess && (
        <div className="kf-centered">
        <TeamsPanel
          userId={userId}
          teamMembers={teamMembers}
          cards={cards}
          projects={projects}
          settings={settings}
          onEdit={setEditingTeamMember}
          onNew={() => setEditingTeamMember(emptyTeamMember())}
          loadError={teamsLoadError}
          onBackfillAssignment={handleBackfillShotAssignment}
          activeOrganizationId={activeStudioOrganizationId}
          studioAccess={studioAccess}
          canManageRoster={studioAccess === null || (studioAccess?.is_member === true && studioAccess.role === "master_user")}
        />
        </div>
      )}

      {view === "projects" && workspace === "planner" && !editingBudgetPlanner && (
        <div className="kf-centered">
        <div className="pl-tabs">
          {[["plans", "Plans"], ["prices", "Price list"]].map(([key, label]) => (
            <button key={key} aria-pressed={plannerTab === key} style={{ ...styles.tabButton, ...(plannerTab === key ? styles.tabButtonActive : {}) }} onClick={() => setPlannerTab(key)}>
              {label}
            </button>
          ))}
        </div>
        {plannerTab === "prices" ? <PriceList /> : <PlannerDashboard
          plans={budgetPlanners}
          settings={settings}
          onOpen={setEditingBudgetPlanner}
          onNew={(overrides) => setEditingBudgetPlanner(emptyBudgetPlanner({ currency: settings.currencySymbol, ...overrides }))}
          atLimit={atBudgetPlannerLimit}
          hasProAccess={hasProAccess}
          templates={plannerTemplates}
          onDeleteTemplate={handleDeleteTemplate}
        />}
        </div>
      )}

      {view === "projects" && workspace === "planner" && editingBudgetPlanner && (
        <PlannerWorkspace
          key={editingBudgetPlanner.id || "new"}
          plan={editingBudgetPlanner}
          isNew={!editingBudgetPlanner.id}
          settings={settings}
          hasProAccess={hasProAccess}
          showProBadge={showProBadge}
          templates={plannerTemplates}
          projects={projects}
          onSave={handleSaveBudgetPlanner}
          onDelete={handleDeleteBudgetPlanner}
          onDuplicate={handleDuplicateBudgetPlanner}
          onSaveAsTemplate={handleSaveAsTemplate}
          onConvertToProject={handleConvertPlannerToProject}
          onClose={() => setEditingBudgetPlanner(null)}
        />
      )}

      {view === "board" && boardTab === "shots" && (
        <div style={{ ...styles.board, touchAction: dragVisual ? "none" : "auto" }}>
          {boardColumns(boardPipeline, projectCards.map((c) => c.stage)).map((col) => {
            const stageCards =
              col.kind === "unrecognized"
                ? projectCards.filter((c) => !boardRecognizedKeys.has(c.stage))
                : projectCards.filter((c) => c.stage === col.stageKey);
            const isOver = dragOverStage === col.stageKey;
            // Only enabled stages and Delivered are valid drop targets /
            // can receive new shots (design report v2 §8): a "stranded"
            // column (a disabled stage that still holds cuts) or the
            // "unrecognized" catch-all are display-only — cuts can be
            // dragged OUT of them to any live column, never into them.
            const isLive = col.kind === "enabled" || col.kind === "delivered";
            return (
              <div
                key={col.stageKey || "unrecognized"}
                data-stage={isLive ? col.stageKey : undefined}
                style={{
                  ...styles.column,
                  ...(isOver ? styles.columnOver : {}),
                  ...(isLive ? {} : { opacity: 0.6 }),
                }}
              >
                <div style={styles.columnHeader}>
                  <span style={styles.columnLabel}>
                    {col.name}
                    {col.kind === "stranded" && " · Not in pipeline"}
                  </span>
                  <span style={styles.columnCount}>{stageCards.length}</span>
                </div>
                {col.kind === "stranded" && (
                  <button
                    type="button"
                    style={{ ...styles.emptyAdd, fontSize: 11.5 }}
                    onClick={() => handleReenableStage(selectedProject, col.stageKey)}
                  >
                    Re-enable {col.name}
                  </button>
                )}
                <div style={styles.columnBody}>
                  {stageCards.length === 0 && isLive && (
                    <button
                      style={styles.emptyAdd}
                      onClick={() =>
                        setEditingCard(emptyCard(col.stageKey, selectedProjectId, settings.defaultShotPriority))
                      }
                    >
                      <PlusIcon />
                      Add shot
                    </button>
                  )}
                  {stageCards.map((card) => (
                    <div
                      key={card.id}
                      onPointerDown={(e) => handlePointerDown(e, card)}
                      onClick={() => handleCardClick(card)}
                      style={{
                        ...styles.card,
                        opacity: dragStateRef.current?.id === card.id && dragVisual ? 0.4 : 1,
                        touchAction: dragStateRef.current?.id === card.id && dragVisual ? "none" : "pan-y",
                      }}
                    >
                      <div style={styles.cardTop}>
                        <span
                          style={{
                            ...styles.priorityDot,
                            background: PRIORITY_COLORS[card.priority] || PRIORITY_COLORS.normal,
                          }}
                        />
                        <span style={styles.cardTitle}>{card.title || "Untitled shot"}</span>
                        <span style={{ flex: 1 }} />
                        <span
                          title={REVIEW_LABELS[card.reviewStatus] || REVIEW_LABELS.waiting}
                          style={{
                            ...styles.reviewDot,
                            background: REVIEW_COLORS[card.reviewStatus] || REVIEW_COLORS.waiting,
                          }}
                        />
                        {card.workflowState && card.workflowState !== "in_progress" && (
                          <button
                            type="button"
                            aria-label={`${workflowLabel(card.workflowState)} — open review workspace for ${card.title || "this cut"}`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingCard(card);
                            }}
                            style={{
                              fontSize: 10.5,
                              padding: "2px 8px",
                              borderRadius: 999,
                              border: `1px solid ${card.workflowState === "pending_review" ? "#4A90D9" : "#2FBFA6"}`,
                              background: "transparent",
                              color: card.workflowState === "pending_review" ? "#4A90D9" : "#2FBFA6",
                              cursor: "pointer",
                            }}
                          >
                            {workflowLabel(card.workflowState)}
                          </button>
                        )}
                      </div>
                      {card.client && <div style={styles.cardMeta}>{card.client}</div>}
                      <div style={styles.cardFooter}>
                        {card.rate && <span style={styles.cardTag}>{card.rate}</span>}
                        {card.due && <span style={styles.cardTag}>{card.due}</span>}
                      </div>
                      <div style={styles.cardProgressTrack}>
                        <div
                          style={{
                            ...styles.cardProgressFill,
                            width: `${stagePercentFor(selectedProject, card.stage)}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {view === "board" && boardTab === "invoices" && (
        <div className="kf-centered"><InvoicesPanel
          project={selectedProject}
          projectCards={projectCards}
          invoices={invoices.filter((inv) => inv.projectId === selectedProjectId)}
          onNew={() =>
            setEditingInvoice(
              emptyInvoice(
                selectedProjectId,
                nextInvoiceNumber(ownInvoices),
                selectedProject?.currency || settings.currencySymbol,
                "invoice",
                defaultLanguageFor(invoices.filter((inv) => inv.projectId === selectedProjectId))
              )
            )
          }
          onEdit={setEditingInvoice}
          onMarkPaid={handleMarkInvoicePaid}
          onGeneratePaymentLink={canAccessPayments(settings) ? setPayLinkInvoice : undefined}
          onGenerateFollowup={handleGenerateFollowupDoc}
          onDownload={(inv) => downloadInvoicePDF(inv, selectedProject, settings).then((r) => { if (r?.payLinkNotice) window.alert(r.payLinkNotice); }).catch((e) => window.alert(e?.message || "The PDF could not be created. Please try again."))}
          onOpenMilestones={() => setShowMilestoneModal(true)}
          currencySymbol={selectedProject?.currency || settings.currencySymbol}
          hasProAccess={hasProAccess}
          fxRates={fxRates}
        /></div>
      )}

      {view === "board" && boardTab === "activity" && (
        <div className="kf-centered"><ActivityPanel
          entries={activity.filter((a) => a.projectId === selectedProjectId)}
          cards={cards}
          onRefresh={loadData}
          onOpenActivity={handleOpenActivity}
        /></div>
      )}

      {showMilestoneModal && (
        <MilestoneModal
          totalBudget={
            projectBudgetSummary(
              selectedProject,
              projectCards,
              invoices.filter((inv) => inv.projectId === selectedProjectId)
            ).totalBudget
          }
          defaultPercentages={settings.milestoneDefaults}
          currencySymbol={selectedProject?.currency || settings.currencySymbol}
          onCancel={() => setShowMilestoneModal(false)}
          onCreate={handleCreateMilestones}
        />
      )}

      {showTutorial && (
        <TutorialModal onComplete={handleCompleteTutorial} onStepChange={handleTutorialStepChange} />
      )}

      {showSupportModal && (
        <SupportModal
          email={session.user.email}
          onSubmit={handleSubmitSupportMessage}
          onCancel={() => setShowSupportModal(false)}
        />
      )}

      {editingExpense && (
        <ExpenseEditor
          expense={editingExpense}
          projects={projects.filter((p) => !p.archived)}
          onCancel={() => setEditingExpense(null)}
          onSave={handleSaveExpense}
          onDelete={handleDeleteExpense}
          isNew={!editingExpense.id}
        />
      )}

      {editingTeamMember && (
        <TeamMemberEditor
          member={editingTeamMember}
          onCancel={() => { setEditingTeamMember(null); setTeamMemberSaveError(""); }}
          onSave={handleSaveTeamMember}
          onArchive={handleArchiveTeamMember}
          isNew={!editingTeamMember.id}
          currencySymbol={settings.currencySymbol}
          saveError={teamMemberSaveError}
          paymentMethodOptions={settings.paymentMethodOptions}
          teamMembers={teamMembers}
          cards={cards}
          projects={projects}
          studioName={settings.studioLegalName || settings.studioName || "Studio Kairegi"}
        />
      )}

      {dragVisual && (
        <div style={{ ...styles.dragGhost, left: dragVisual.x, top: dragVisual.y, width: dragVisual.width }}>
          <div style={styles.cardTop}>
            <span style={styles.cardTitle}>{dragVisual.title || "Untitled shot"}</span>
          </div>
          {dragVisual.client && <div style={styles.cardMeta}>{dragVisual.client}</div>}
        </div>
      )}

      {editingCard && (
        <CardEditor
          card={editingCard}
          highlightActivityId={selectedActivityId}
          activityEntries={activity.filter((a) => String(a.shotId) === String(editingCard?.id))}
          onCancel={() => { setEditingCard(null); setSelectedActivityId(null); }}
          onSave={handleSaveCard}
          onDelete={handleDeleteCard}
          isNew={!editingCard.id}
          onPersistShareToken={handlePersistShotShareToken}
          onLogExpense={handleLogShotExpense}
          hasProAccess={hasProAccess}
          teamMembers={teamMembers}
          projectName={projects.find((p) => p.id === editingCard.projectId)?.name || ""}
          clientName={projects.find((p) => p.id === editingCard.projectId)?.client || editingCard.client || ""}
          shareEnabled={!!projects.find((p) => p.id === editingCard.projectId)?.shareEnabled}
          onWorkflowChanged={handleWorkflowChanged}
        />
      )}

      {editingProject && (
        <ProjectEditor
          project={editingProject}
          onCancel={() => {
            // A Mark-Won flow may have left pendingLeadLinkId set expecting
            // this project to be saved - if the user cancels instead, that
            // link must not silently attach to whatever project they save
            // next.
            setPendingLeadLinkId(null);
            setProjectError("");
            setEditingProject(null);
          }}
          onSave={handleSaveProject}
          onDelete={handleDeleteProject}
          saveError={projectError}
          isNew={!editingProject.id}
          driveEmail={driveEmail}
          onCreateDriveFolders={handleCreateDriveFolders}
          hasProAccess={hasProAccess}
          showProBadge={showProBadge}
          atProjectLimit={atProjectLimit}
          shotCount={cards.filter((c) => c.projectId === editingProject.id).length}
          projectCards={cards.filter((c) => c.projectId === editingProject.id)}
          invoiceCount={invoices.filter((inv) => inv.projectId === editingProject.id).length}
          pipelineLibrary={pipelineLibrary}
          onApplyPipeline={applyProjectPipeline}
          onApplyPipelinePreset={applyProjectPipelinePreset}
          onMigratePipeline={handleMigratePipeline}
          onUndoMigratePipeline={handleUndoMigratePipeline}
        />
      )}

      {editingLead && (
        <LeadEditor
          lead={editingLead}
          onCancel={() => setEditingLead(null)}
          onSave={handleSaveLead}
          onDelete={handleDeleteLead}
          onMarkWon={handleMarkWon}
          onMarkLost={handleMarkLost}
          onArchive={handleArchiveLead}
          onRestore={handleRestoreLead}
          isNew={!editingLead.id}
          leadChannels={settings.leadChannels || DEFAULT_LEAD_CHANNELS}
          onAddChannel={handleAddLeadChannel}
          leads={leads}
          followupSchedule={settings.followupSchedule || DEFAULT_FOLLOWUP_SCHEDULE}
          autoNoResponse={settings.autoNoResponse !== false}
          saveError={leadError}
          liveStage={leads.find((l) => l.id === editingLead.id)?.stage}
          loadServerTimeline={canAccessEmail(emailAccess) ? loadLeadServerTimeline : undefined}
          onOpenEmail={canAccessEmail(emailAccess) ? openLeadEmail : undefined}
          composeBlockReason={leadComposeBlockReason(editingLead, userId, emailAccess)}
          onComposeEmail={() => {
            const target = leadComposeTarget(editingLead, userId);
            if (target) setLeadComposeModal({ ...target, nonce: Date.now() });
          }}
          timelineRefreshKey={leadTimelineTick}
        />
      )}

      {leadComposeModal && canAccessEmail(emailAccess) && (
        <LeadComposeModal
          supabase={supabase}
          request={leadComposeModal}
          onClose={() => setLeadComposeModal(null)}
          onSent={(leadId) => { const l = leads.find((x) => x.id === leadId); if (l) refreshLeadTimeline(l); setLeadTimelineTick((t) => t + 1); }}
        />
      )}

      {showPaymentsLocked && (
        <div role="dialog" aria-modal="true" aria-label="Payments is coming soon" onClick={() => setShowPaymentsLocked(false)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: "#151a24", color: "#e8ecf4", borderRadius: 16, padding: 24, maxWidth: 420 }}>
            <strong style={{ display: "block", marginBottom: 8 }}>{PAYMENTS_RESTRICTED_TITLE}</strong>
            <p style={{ margin: "0 0 16px", opacity: 0.8, fontSize: 14 }}>{PAYMENTS_RESTRICTED_BODY}</p>
            <button type="button" style={styles.cancelButton} onClick={() => setShowPaymentsLocked(false)}>OK</button>
          </div>
        </div>
      )}

      {payLinkInvoice && canAccessPayments(settings) && (
        <GeneratePaymentLinkDialog invoice={payLinkInvoice} onClose={() => setPayLinkInvoice(null)} />
      )}

      {editingInvoice && (
        <InvoiceEditor
          invoice={editingInvoice}
          onCancel={() => setEditingInvoice(null)}
          onSave={handleSaveInvoice}
          onDelete={handleDeleteInvoice}
          isNew={!editingInvoice.id}
          currencySymbol={settings.currencySymbol}
          hasProAccess={hasProAccess}
          showProBadge={showProBadge}
        />
      )}
    </div>
  );
}

// Shared by the Projects-grid card shortcut and the in-project (board view)
// shortcut so the open/create/connect logic exists exactly once. `project`
// may be null/undefined transiently (e.g. selectedProject before it
// resolves) - every read of it is optional-chained so the hook is always
// safe to call unconditionally.
function useDriveFolderAction({ project, driveEmail, onCreateDriveFolders, onRequestDriveConnect, onDriveError }) {
  const [creatingFolders, setCreatingFolders] = useState(false);

  const createFolder = async () => {
    setCreatingFolders(true);
    try {
      const result = await onCreateDriveFolders(project.id, project.name || "Untitled project");
      // Folder info is already saved to the project by onCreateDriveFolders
      // (the same Edge Function call Project Settings uses); immediately
      // open it so the shortcut completes in one click where the browser
      // allows it. If a popup blocker steps in, the button has already
      // flipped to its "Open Drive" state as a one-click fallback.
      if (result?.driveFolderUrl) {
        window.open(result.driveFolderUrl, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      onDriveError(err.message || "Couldn't create the Drive folder, please try again.");
    } finally {
      setCreatingFolders(false);
    }
  };

  const syncFolders = async () => {
    if (creatingFolders) return;
    setCreatingFolders(true);
    try {
      await onCreateDriveFolders(project.id, project.name || "Untitled project");
    } catch (err) {
      onDriveError(err.message || "Could not sync the Drive folders, please try again.");
    } finally {
      setCreatingFolders(false);
    }
  };

  const handleDriveAction = (e) => {
    e?.stopPropagation?.();
    if (!driveEmail) {
      onRequestDriveConnect();
      return;
    }
    if (project?.driveFolderUrl) {
      window.open(project.driveFolderUrl, "_blank", "noopener,noreferrer");
      return;
    }
    if (creatingFolders) return; // guard against duplicate folder creation on repeated clicks
    createFolder();
  };

  const connected = Boolean(driveEmail);
  const hasFolder = Boolean(project?.driveFolderUrl);
  const label = !connected
    ? "Connect Google Drive"
    : creatingFolders
    ? "Creating…"
    : hasFolder
    ? "Open Drive"
    : "Create Drive Folder";
  const tooltip = !connected
    ? "Connect Google Drive to create a project folder"
    : creatingFolders
    ? "Creating Google Drive folder…"
    : hasFolder
    ? "Open Google Drive folder"
    : "Create Google Drive folder";

  return { creatingFolders, handleDriveAction, syncFolders, connected, hasFolder, label, tooltip };
}

function ProjectsGrid({
  projects,
  cards,
  onOpen,
  onEdit,
  onNew,
  onToggleArchive,
  driveEmail,
  onCreateDriveFolders,
  onRequestDriveConnect,
  onDriveError,
}) {
  const [showArchived, setShowArchived] = useState(false);
  const activeProjects = projects.filter((p) => !p.archived);
  const archivedProjects = projects.filter((p) => p.archived);

  if (projects.length === 0) {
    return (
      <div style={styles.projectsEmpty}>
        <div style={styles.projectsEmptyIcon}><FolderIcon /></div>
        <p style={styles.projectsEmptyText}>No projects yet</p>
        <button style={styles.newButton} onClick={onNew}>
          <PlusIcon />
          New project
        </button>
      </div>
    );
  }

  return (
    <div>
      {activeProjects.length === 0 ? (
        <div style={styles.projectsEmpty}>
          <div style={styles.projectsEmptyIcon}><FolderIcon /></div>
          <p style={styles.projectsEmptyText}>No active projects</p>
          <button style={styles.newButton} onClick={onNew}>
            <PlusIcon />
            New project
          </button>
        </div>
      ) : (
        <div className="kf-projects-grid" style={styles.projectsGrid}>
          {activeProjects.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              cards={cards}
              onOpen={onOpen}
              onEdit={onEdit}
              onToggleArchive={onToggleArchive}
              driveEmail={driveEmail}
              onCreateDriveFolders={onCreateDriveFolders}
              onRequestDriveConnect={onRequestDriveConnect}
              onDriveError={onDriveError}
            />
          ))}
        </div>
      )}

      {archivedProjects.length > 0 && (
        <div style={styles.archiveSection}>
          <button
            style={styles.archiveToggle}
            onClick={() => setShowArchived(!showArchived)}
          >
            <ArchiveIcon />
            {showArchived ? "Hide" : "Show"} archived ({archivedProjects.length})
          </button>
          {showArchived && (
            <div className="kf-projects-grid" style={styles.projectsGrid}>
              {archivedProjects.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  cards={cards}
                  onOpen={onOpen}
                  onEdit={onEdit}
                  onToggleArchive={onToggleArchive}
                  driveEmail={driveEmail}
                  onCreateDriveFolders={onCreateDriveFolders}
                  onRequestDriveConnect={onRequestDriveConnect}
                  onDriveError={onDriveError}
                  archived
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ProjectCard({
  project,
  cards,
  onOpen,
  onEdit,
  onToggleArchive,
  archived,
  driveEmail,
  onCreateDriveFolders,
  onRequestDriveConnect,
  onDriveError,
}) {
  const projectCards = cards.filter((c) => c.projectId === project.id);
  const { delivered, percent } = projectProgressFor(project, projectCards);
  const overdue = Boolean(project.deadline) && !archived && percent !== 100 && String(project.deadline).slice(0, 10) < todayInZone();
  const drive = useDriveFolderAction({
    project,
    driveEmail,
    onCreateDriveFolders,
    onRequestDriveConnect,
    onDriveError,
  });

  return (
    <div
      className="kf-card"
      style={{ ...styles.projectCard, ...(archived ? styles.projectCardArchived : {}) }}
      onClick={() => onOpen(project.id)}
    >
      <div style={styles.projectCardTop}>
        <div style={styles.projectCardMeta}>
          {project.priority === "rush" && <span style={{ ...styles.cardTag, color: PRIORITY_COLORS.rush, background: "rgba(242,166,90,0.12)" }}>Rush</span>}
          {project.deadline && (
            <span style={{ fontSize: 12, color: overdue ? "#FF6B6B" : textMuted, fontWeight: overdue ? 600 : 400, whiteSpace: "nowrap" }}>
              {overdue ? "Overdue" : "Due"} {formatShortDate(project.deadline)}
            </span>
          )}
        </div>
        <div style={styles.projectCardActions}>
          <button
            style={{
              ...styles.iconButton,
              ...(drive.hasFolder ? { color: teal } : {}),
              ...(!drive.connected ? { opacity: 0.5 } : {}),
            }}
            onClick={drive.handleDriveAction}
            disabled={drive.creatingFolders}
            title={drive.tooltip}
            aria-label={drive.tooltip}
          >
            {drive.creatingFolders ? <SpinnerIcon /> : <FolderIcon />}
          </button>
          <button type="button" style={{ ...styles.addRevisionButton, marginLeft: 2, padding: "4px 9px", fontSize: 12 }} onClick={(e) => { e.stopPropagation(); drive.syncFolders(); }} disabled={drive.creatingFolders} title="Sync Google Drive folders">{drive.creatingFolders ? "Syncing..." : "Sync"}</button>
          <button
            style={styles.iconButton}
            onClick={(e) => {
              e.stopPropagation();
              onEdit(project);
            }}
            title="Edit"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
            </svg>
          </button>
          <button
            style={styles.iconButton}
            onClick={(e) => {
              e.stopPropagation();
              onToggleArchive(project.id, !archived);
            }}
            title={archived ? "Restore" : "Archive"}
          >
            {archived ? <RestoreIcon /> : <ArchiveIcon />}
          </button>
        </div>
      </div>
      <div style={styles.projectName}>{project.name || "Untitled project"}</div>
      {project.client && <div style={styles.projectClient}>{project.client}</div>}
      {pipelineSummaryLabel(project) && (
        <div style={{ ...styles.projectClient, fontSize: 11.5, opacity: 0.75 }}>
          {pipelineSummaryLabel(project)}
        </div>
      )}
      <div style={styles.projectStats}>
        <span style={styles.progressLabel}>
          {projectCards.length === 0 ? "No shots yet" : `${delivered} of ${projectCards.length} delivered`}
        </span>
        {percent !== null && <span style={styles.progressPercent}>{percent}%</span>}
      </div>
      <div style={styles.progressTrack}>
        <div style={{ ...styles.progressFill, width: `${percent ?? 0}%` }} />
      </div>
    </div>
  );
}

function TeamsPanel({ userId, teamMembers, cards, projects, settings, onEdit, onNew, loadError, onBackfillAssignment, activeOrganizationId, studioAccess, canManageRoster = false }) {
  const cur = settings.currencySymbol || "$";
  const teamAccess = useTeamAccess({ activeOrganizationId, studioAccess });
  const [showDepartments, setShowDepartments] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const archivedCount = teamMembers.filter((m) => m.status === "archived").length;
  const statusFilteredMembers = includeArchived
    ? teamMembers
    : teamMembers.filter((m) => m.status !== "archived");
  const duplicateNames = findDuplicateMemberNames(teamMembers);
  const legacyMatches = computeLegacyAssignmentMatches(cards, teamMembers);
  const legacyReviewCount = legacyMatches.unique.length + legacyMatches.ambiguous.length + legacyMatches.unmatched.length;
  const [showLegacyReview, setShowLegacyReview] = useState(false);
  // NDA status per member for the roster badge. Soft-fails if the NDA
  // migration hasn't been run yet, so Teams still loads.
  const [ndaStatus, setNdaStatus] = useState({});
  useEffect(() => {
    let off = false;
    listNdaStatusByMember().then((m) => { if (!off) setNdaStatus(m); }).catch(() => {});
    return () => { off = true; };
  }, [teamMembers]);

  // Search (brief §17): name, email, role, department, skills, Upwork
  // profile - all fields already present on every already-loaded member,
  // so this is a plain client-side filter with no extra queries per
  // keystroke. Portfolio-title matching is left out for now: portfolio
  // items aren't part of the bulk roster load (see the on-demand fetch in
  // TeamMemberEditor), and fetching every member's portfolio just to
  // support search would be exactly the "expensive on every keystroke"
  // pattern the brief warns against.
  const [search, setSearch] = useState("");
  const searchLower = search.trim().toLowerCase();
  const matchesSearch = (m) => {
    if (!searchLower) return true;
    const haystack = [m.name, m.email, m.role, m.department, ...(m.skills || [])]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(searchLower);
  };

  // Filters (§18): a compact popover rather than every filter permanently
  // on screen, with the active count shown on the toggle button.
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState({ department: "", role: "", availability: "", memberType: "", skill: "" });
  const activeFilterCount = Object.values(filters).filter(Boolean).length;
  const matchesFilters = (m) => {
    if (filters.department && m.department !== filters.department) return false;
    if (filters.role && m.role !== filters.role) return false;
    if (filters.availability && m.availability !== filters.availability) return false;
    if (filters.memberType && m.memberType !== filters.memberType) return false;
    if (filters.skill && !(m.skills || []).includes(filters.skill)) return false;
    return true;
  };
  const departmentOptions = [...new Set(teamMembers.map((m) => m.department).filter(Boolean))].sort();
  const roleOptions = [...new Set(teamMembers.map((m) => m.role).filter(Boolean))].sort();
  const skillOptions = [...new Set(teamMembers.flatMap((m) => m.skills || []))].sort();

  const visibleMembers = statusFilteredMembers.filter((m) => matchesSearch(m) && matchesFilters(m));

  // Grouping (§19, V1 scope): no hardcoded department list - built purely
  // from whatever departments actually appear on the roster. Sorting by
  // department (with a stable name tiebreaker) and inserting a header
  // whenever the department changes avoids restructuring the existing
  // per-member card list into a nested map.
  const [groupBy, setGroupBy] = useState("department"); // grouped by default every time Teams opens
  const orderedMembers =
    groupBy === "department"
      ? [...visibleMembers].sort((a, b) => {
          const da = a.department || "No department";
          const db = b.department || "No department";
          return da === db ? (a.name || "").localeCompare(b.name || "") : da.localeCompare(db);
        })
      : visibleMembers;

  if (teamMembers.length === 0) {
    return (
      <div className="kf-content-wrap" style={styles.invoicesWrap}>
        {loadError && (
          <p style={{ ...styles.fieldHint, color: "#FF4D4D" }} role="alert">
            Team data couldn't be loaded: {loadError}
          </p>
        )}
        <div style={styles.projectsEmpty}>
          <div style={styles.projectsEmptyIcon}><TeamIcon /></div>
          <p style={styles.projectsEmptyText}>No team members yet</p>
          {canManageRoster && <button style={styles.newButton} onClick={onNew}>
            <PlusIcon />
            New member
          </button>}
        </div>
      </div>
    );
  }

  return (
    <div className="kf-content-wrap" style={styles.invoicesWrap}>
      <AccessFeedback access={teamAccess} />
      {loadError && (
        <p style={{ ...styles.fieldHint, color: "#FF4D4D" }} role="alert">
          Team data couldn't be loaded: {loadError}
        </p>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8, flexWrap: "wrap" }}>
        <input
          style={{ ...styles.input, maxWidth: 260 }}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name, email, role, skills..."
          aria-label="Search team members"
        />
        <div style={{ position: "relative" }}>
          <button type="button" style={styles.secondaryButton} onClick={() => setShowFilters((v) => !v)}>
            Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
          </button>
          {showFilters && (
            <div
              style={{
                position: "absolute", top: "100%", left: 0, zIndex: 5, marginTop: 4,
                background: "#131b1a", border: "1px solid #2a3634", borderRadius: 8, padding: 10, minWidth: 220,
                display: "flex", flexDirection: "column", gap: 8,
              }}
            >
              <select style={styles.input} value={filters.department} onChange={(e) => setFilters({ ...filters, department: e.target.value })}>
                <option value="">All departments</option>
                {departmentOptions.map((d) => (<option key={d} value={d}>{d}</option>))}
              </select>
              <select style={styles.input} value={filters.role} onChange={(e) => setFilters({ ...filters, role: e.target.value })}>
                <option value="">All roles</option>
                {roleOptions.map((r) => (<option key={r} value={r}>{r}</option>))}
              </select>
              <select style={styles.input} value={filters.skill} onChange={(e) => setFilters({ ...filters, skill: e.target.value })}>
                <option value="">All skills</option>
                {skillOptions.map((s) => (<option key={s} value={s}>{s}</option>))}
              </select>
              <select style={styles.input} value={filters.availability} onChange={(e) => setFilters({ ...filters, availability: e.target.value })}>
                <option value="">Any availability</option>
                {AVAILABILITY_OPTIONS.map((a) => (<option key={a} value={a}>{AVAILABILITY_LABELS[a] || a}</option>))}
              </select>
              <select style={styles.input} value={filters.memberType} onChange={(e) => setFilters({ ...filters, memberType: e.target.value })}>
                <option value="">Freelancer or internal</option>
                <option value="freelancer">Freelancer</option>
                <option value="internal">Internal</option>
              </select>
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  style={styles.secondaryButton}
                  onClick={() => setFilters({ department: "", role: "", availability: "", memberType: "", skill: "" })}
                >
                  Clear filters
                </button>
              )}
            </div>
          )}
        </div>
        <select style={styles.input} value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
          <option value="none">All members</option>
          <option value="department">Group by department</option>
        </select>
        {teamAccess.canManage && <button type="button" style={styles.secondaryButton} onClick={() => setShowDepartments(true)}>Departments</button>}
      </div>
      {archivedCount > 0 && (
        <label style={{ ...styles.fieldHint, display: "flex", alignItems: "center", gap: 6, marginBottom: 8, cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => setIncludeArchived(e.target.checked)}
          />
          Include archived ({archivedCount})
        </label>
      )}
      {canManageRoster && legacyReviewCount > 0 && (
        <div style={{ marginBottom: 12 }}>
          <button
            type="button"
            style={styles.secondaryButton}
            onClick={() => setShowLegacyReview((v) => !v)}
          >
            {showLegacyReview ? "Hide" : "Review"} legacy assignments ({legacyReviewCount})
          </button>
          {showLegacyReview && (
            <LegacyAssignmentReview
              matches={legacyMatches}
              onLink={onBackfillAssignment}
            />
          )}
        </div>
      )}
      {(() => {
        const groups = groupBy === "department"
          ? orderedMembers.reduce((acc, m) => {
              const key = m.department || "No department";
              const last = acc[acc.length - 1];
              if (last && last.key === key) last.members.push(m); else acc.push({ key, members: [m] });
              return acc;
            }, [])
          : [{ key: null, members: orderedMembers }];
        const tileGrid = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12 };
        const renderTile = (member) => {
          const { shots, pendingByCurrency, paidByCurrency } = computeMemberShots(member, cards, projects, teamMembers);
          const dependability = dependabilityTier(member.dependabilityScore ?? 80);
          const isArchived = member.status === "archived";
          const availColor = AVAILABILITY_COLORS[member.availability] || "#8b9a98";
          const ellipsis = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 };
          return (
            <div
              key={member.id}
              className="kf-card"
              style={{ ...styles.invoiceCard, borderRadius: 10, padding: "10px 12px", gap: 4, opacity: isArchived ? 0.6 : 1 }}
              onClick={canManageRoster ? () => onEdit(member) : undefined}
              role={canManageRoster ? "button" : undefined}
              tabIndex={canManageRoster ? 0 : undefined}
              aria-label={canManageRoster ? `Edit ${member.name || "team member"}` : `${member.name || "Team member"}`}
              onKeyDown={canManageRoster ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onEdit(member);
                }
              } : undefined}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 14, fontWeight: 600, ...ellipsis }} title={disambiguatedMemberLabel(member, duplicateNames)}>
                  {disambiguatedMemberLabel(member, duplicateNames)}
                </span>
                <span
                  title={AVAILABILITY_LABELS[member.availability] || member.availability}
                  style={{ ...styles.invoiceStatusTag, flexShrink: 0, fontSize: 10, padding: "1px 7px", color: availColor, borderColor: availColor }}
                >
                  {AVAILABILITY_LABELS[member.availability] || member.availability}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ ...styles.cardMeta, ...ellipsis }}>
                  {member.role || "No role"}{isArchived ? " · archived" : ""}
                </span>
                {member.memberType === "freelancer" && !isArchived && (
                  <span
                    title={ndaStatus[member.id] ? `NDA: ${NDA_STATUS[ndaStatus[member.id]].label}` : "No NDA requested"}
                    style={{ ...styles.fieldHint, flexShrink: 0, whiteSpace: "nowrap", color: ndaStatus[member.id] ? NDA_STATUS[ndaStatus[member.id]].color : "#8b9a98" }}
                  >
                    NDA: {{ signed: "signed", sent: "awaiting", viewed: "awaiting", declined: "declined", expired: "expired" }[ndaStatus[member.id]] || "none"}
                  </span>
                )}
                {member.memberType === "freelancer" && member.upworkRating != null && (
                  <span
                    style={{ ...styles.fieldHint, flexShrink: 0, color: "#F2C14E", whiteSpace: "nowrap" }}
                    title={`Upwork rating ${Number(member.upworkRating).toFixed(1)}${member.upworkReviewCount != null ? ` (${member.upworkReviewCount} reviews)` : ""}`}
                  >
                    {starRating(member.upworkRating)} {Number(member.upworkRating).toFixed(1)}
                  </span>
                )}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={styles.fieldHint}>{shots.length} shot{shots.length === 1 ? "" : "s"}</span>
                <span style={{ ...styles.fieldHint, color: dependability.color }}>{dependability.label} ({member.dependabilityScore ?? 80})</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={{ ...styles.fieldHint, color: "#F2A65A", ...ellipsis }}>Pending {formatCurrencyTotals(pendingByCurrency) || `${cur}0.00`}</span>
                <span style={{ ...styles.fieldHint, color: "#3DDC84", ...ellipsis }}>Paid {formatCurrencyTotals(paidByCurrency) || `${cur}0.00`}</span>
              </div>
              <MemberAccessRow member={member} access={teamAccess} />
            </div>
          );
        };
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {groups.map((g, gi) => (
              <div key={g.key ?? "all"} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {g.key !== null && (
                  <div className="kf-group-heading" style={{ ...styles.fieldDivider, marginTop: gi === 0 ? 0 : 4 }}><span>{g.key}</span><span className="kf-group-count">{g.members.length}</span></div>
                )}
                <div style={tileGrid}>{g.members.map(renderTile)}</div>
              </div>
            ))}
          </div>
        );
      })()}
      {visibleMembers.length === 0 && (search || activeFilterCount > 0) && (
        <p style={styles.fieldHint}>No team members match your search/filters.</p>
      )}
      {showDepartments && teamAccess.canManage && <DepartmentsDrawer access={teamAccess} onClose={() => setShowDepartments(false)} />}
    </div>
  );
}

// Review UI for computeLegacyAssignmentMatches(): shots still linked to a
// crew member only by free-text assignedTo. Unique name matches can be
// linked one at a time or all at once; ambiguous ones get a per-shot
// picker so a human — never the app — decides between same-named people;
// unmatched shots are listed for awareness only, nothing to link.
function LegacyAssignmentReview({ matches, onLink }) {
  const [linking, setLinking] = useState(null); // card id currently being linked
  const [linkingAll, setLinkingAll] = useState(false); // batch link in progress
  const [picks, setPicks] = useState({}); // cardId -> chosen member id, for ambiguous rows
  const [linkError, setLinkError] = useState("");

  const link = async (cardId, memberId) => {
    if (!memberId) return true;
    setLinking(cardId);
    const ok = await onLink(cardId, memberId);
    setLinking(null);
    if (ok === false) setLinkError("Couldn't link some shots. They were left as they were. Try again.");
    return ok !== false;
  };

  const linkAllUnique = async () => {
    if (linkingAll) return;
    setLinkingAll(true);
    setLinkError("");
    try {
      for (const { card, member } of matches.unique) {
        // eslint-disable-next-line no-await-in-loop
        await link(card.id, member.id);
      }
    } finally {
      setLinkingAll(false);
    }
  };

  return (
    <div className="kf-content-wrap" style={{ ...styles.invoicesWrap, marginTop: 8, border: "1px solid #2a3634", borderRadius: 8, padding: 12 }}>
      {linkError && <p role="alert" style={{ ...styles.fieldHint, color: "#FF9A9A" }}>{linkError}</p>}
      {matches.unique.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <p style={styles.fieldHint}>
              {matches.unique.length} shot{matches.unique.length === 1 ? "" : "s"} match exactly one roster member by
              name &mdash; safe to link.
            </p>
            <button type="button" style={styles.secondaryButton} disabled={linkingAll} onClick={linkAllUnique}>
              {linkingAll ? "Linking..." : "Link all"}
            </button>
          </div>
          {matches.unique.map(({ card, member }) => (
            <div key={card.id} style={{ ...styles.invoiceAmountsRow, marginTop: 4 }}>
              <span style={styles.fieldHint}>
                {card.title || "Untitled shot"} &middot; "{card.assignedTo}" &rarr; {member.name}
                {member.role ? ` (${member.role})` : ""}
              </span>
              <button
                type="button"
                style={styles.secondaryButton}
                disabled={linking === card.id}
                onClick={() => link(card.id, member.id)}
              >
                {linking === card.id ? "Linking\u2026" : "Link"}
              </button>
            </div>
          ))}
        </div>
      )}

      {matches.ambiguous.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <p style={styles.fieldHint}>
            {matches.ambiguous.length} shot{matches.ambiguous.length === 1 ? "" : "s"} match more than one roster
            member with the same name &mdash; pick which one before linking.
          </p>
          {matches.ambiguous.map(({ card, candidates }) => (
            <div key={card.id} style={{ ...styles.invoiceAmountsRow, marginTop: 4 }}>
              <span style={styles.fieldHint}>
                {card.title || "Untitled shot"} &middot; "{card.assignedTo}"
              </span>
              <select
                style={{ ...styles.input, width: 200 }}
                value={picks[card.id] || ""}
                onChange={(e) => setPicks({ ...picks, [card.id]: e.target.value })}
              >
                <option value="">Which {card.assignedTo}?</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}{c.email ? ` \u2014 ${c.email}` : c.role ? ` (${c.role})` : ""}
                  </option>
                ))}
              </select>
              <button
                type="button"
                style={styles.secondaryButton}
                disabled={!picks[card.id] || linking === card.id}
                onClick={() => link(card.id, picks[card.id])}
              >
                {linking === card.id ? "Linking\u2026" : "Link"}
              </button>
            </div>
          ))}
        </div>
      )}

      {matches.unmatched.length > 0 && (
        <div>
          <p style={styles.fieldHint}>
            {matches.unmatched.length} shot{matches.unmatched.length === 1 ? "" : "s"} are assigned to a name that
            doesn't match anyone on the roster &mdash; nothing to link automatically. Add them as a team member, or
            fix the shot's "Assigned to" spelling, if this is unexpected.
          </p>
        </div>
      )}
    </div>
  );
}

// Full-page Planner dashboard (replaces the old pop-out list). Shows
// portfolio-level summary cards (Phase 12 lite analytics), status
// filtering/search, and the plan list. Clicking a plan opens the full-page
// PlannerWorkspace, never a modal.
function PlannerDashboard({ plans, settings, onOpen, onNew, atLimit, hasProAccess, templates, onDeleteTemplate }) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);

  const allTemplates = [...BUILT_IN_PLANNER_TEMPLATES, ...(templates || [])];

  const analytics = computePlannerPortfolioAnalytics(plans);
  const cur = settings.currencySymbol || "$";

  const filtered = plans.filter((plan) => {
    if (statusFilter !== "all" && (plan.status || "draft") !== statusFilter) return false;
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return (plan.name || "").toLowerCase().includes(q) || (plan.clientName || "").toLowerCase().includes(q);
  });

  const startFromTemplate = (template) => {
    setShowTemplatePicker(false);
    onNew({
      projectType: template.projectType || "",
      targetProfitPercent: template.targetProfitPercent ?? 25,
      departmentAllocations: template.departmentAllocations || defaultDepartmentAllocations(),
      crew: template.crew || [],
      scope: { ...emptyBudgetPlanner().scope, ...(template.scope || {}) },
      templateId: template.builtin ? null : template.id,
    });
  };

  return (
    <div className="kf-content-wrap" style={styles.invoicesWrap}>
      <div style={styles.plannerPageHeader}>
        <div>
          <h2 style={styles.plannerPageTitle}>Budget Planner</h2>
          <p style={styles.fieldHint}>Plan, price and scope your productions.</p>
        </div>
      </div>

      <div className="kf-planner-stats" style={styles.dashboardGrid}>
        <PlannerStatCard label="Total planned" value={analytics.mixedCurrencies
          ? Object.entries(analytics.totalsByCurrency).map(([sym, n]) => `${sym}${sym.length > 1 ? " " : ""}${formatMoney(n)}`).join(" + ")
          : `${Object.keys(analytics.totalsByCurrency)[0] || cur}${formatMoney(analytics.totalPlannedValue)}`} />
        <PlannerStatCard label="Avg. production budget" value={analytics.mixedCurrencies ? "Mixed currencies" : `${Object.keys(analytics.totalsByCurrency)[0] || cur}${formatMoney(analytics.averageProductionCost)}`} />
        <PlannerStatCard label="Avg. target profit" value={`${analytics.averageMargin.toFixed(1)}%`} />
        <PlannerStatCard label="Converted to project" value={`${analytics.convertedCount} / ${plans.length}`} />
        <PlannerStatCard label="Proposal win rate" value={analytics.winRate === null ? "—" : `${analytics.winRate.toFixed(0)}%`} />
      </div>

      {atLimit && (
        <p style={styles.fieldHint}>
          You're at the free plan's limit of {FREE_BUDGET_PLANNER_LIMIT} budget plans. Delete one or upgrade
          to Pro for unlimited plans.
        </p>
      )}

      <div style={styles.plannerToolbar}>
        <input
          style={{ ...styles.input, maxWidth: 260 }}
          placeholder="Search plans or clients..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select style={{ ...styles.input, maxWidth: 200 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All statuses</option>
          {PLANNER_STATUSES.map((s) => (
            <option key={s.id} value={s.id}>{s.label}</option>
          ))}
        </select>
        <div style={{ flex: 1 }} />
        <button
          type="button"
          style={styles.secondaryButton}
          disabled={atLimit}
          onClick={() => setShowTemplatePicker((v) => !v)}
        >
          {showTemplatePicker ? "Close templates" : "New from template"}
        </button>
      </div>

      {showTemplatePicker && (
        <div style={styles.plannerTemplateRow}>
          {allTemplates.map((t) => (
            <button
              key={t.id}
              type="button"
              className="kf-card"
              style={styles.plannerTemplateCard}
              onClick={() => startFromTemplate(t)}
            >
              <span style={styles.invoiceNumber}>{t.name}</span>
              <span style={styles.fieldHint}>{t.builtin ? "Built-in" : "Your template"}</span>
              {!t.builtin && hasProAccess && (
                <span
                  role="button"
                  style={{ ...styles.fieldHint, color: "#FF4D4D" }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (window.confirm(`Delete template "${t.name}"?`)) onDeleteTemplate(t.id);
                  }}
                >
                  Remove
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {plans.length === 0 ? (
        <div style={styles.projectsEmpty}>
          <div style={styles.projectsEmptyIcon}><InvoiceIcon /></div>
          <p style={styles.projectsEmptyText}>No budget plans yet</p>
          <p style={styles.fieldHint}>
            Sketch out a project's numbers before you commit to it: budget, target profit, department spend,
            crew cost, and what's actually left to deliver it.
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <p style={styles.fieldHint}>No plans match your search/filter.</p>
      ) : (
        <div style={styles.invoiceList}>
          {filtered.map((plan) => {
            const summary = computePlanSummary(plan, { hasProAccess });
            const cur2 = plan.currency || settings.currencySymbol || "$";
            const verdictColor = PLANNER_VERDICT_COLORS[summary.verdict.state];
            return (
              <div key={plan.id} className="kf-card" style={styles.invoiceCard} onClick={() => onOpen(plan)}>
                <div style={styles.invoiceCardTop}>
                  <span style={styles.invoiceNumber}>{plan.name || "Untitled plan"}</span>
                  <span style={{ ...styles.invoiceStatusTag, color: verdictColor, borderColor: verdictColor }}>
                    {summary.verdict.short}
                  </span>
                </div>
                {plan.clientName && <div style={styles.cardMeta}>{plan.clientName}</div>}
                <div style={styles.invoiceAmountsRow}>
                  <span style={styles.fieldHint}>Client pays {moneyWhole(cur2, summary.budget)}</span>
                  <span style={styles.fieldHint}>You keep {moneyWhole(cur2, summary.profit)}</span>
                  <span style={styles.fieldHint}>{PLANNER_STATUS_LABELS[plan.status] || "Draft"}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PlannerStatCard({ label, value }) {
  return (
    <div className="kf-card" style={styles.budgetStat}>
      <span style={styles.label}>{label}</span>
      <span style={styles.budgetStatValue}>{value}</span>
    </div>
  );
}

// --- Studio Time / greeting helpers -------------------------------------
// The display name comes from the authenticated user's own Supabase auth
// profile, never hardcoded: Google sign-in populates user_metadata's
// full_name/name, so that first name is used when present. Email/password
// accounts have no such metadata, so this falls back to a cleaned-up
// version of the email's local part - still real account data, not a
// placeholder.
function getDisplayName(user) {
  const meta = user?.user_metadata || {};
  const metaName = meta.full_name || meta.name;
  if (metaName) return String(metaName).trim().split(/\s+/)[0];
  const localPart = (user?.email || "").split("@")[0];
  if (!localPart) return "";
  const firstSegment = localPart.split(/[._-]+/)[0];
  return firstSegment ? firstSegment.charAt(0).toUpperCase() + firstSegment.slice(1) : "";
}

// date.getHours() already reads in the browser's local time, so this (and
// localDayStartISO below) needs no stored timezone - there isn't one
// anywhere in this app's user_settings/profile data today, and this way
// nothing is hardcoded to one.
function getGreeting(date) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  return "Good evening";
}

function formatClockDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function formatDayDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${m}m`;
}

// Local midnight, as the matching UTC instant, for querying "today" without
// assuming UTC. new Date(y, m, d) is built from the browser's own local
// calendar fields, so this lands on the right day in whatever timezone the
// user's system is actually set to.
function localDayStartISO(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0).toISOString();
}

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

// Monday-start week containing `date`.
function startOfWeek(date) {
  const d = startOfLocalDay(date);
  const day = d.getDay(); // 0 = Sunday
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function startOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

function isSameLocalDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

// Inclusive day count between two dates using calendar-field arithmetic
// (via startOfLocalDay/addDays), matching every other date helper in this
// file - unlike a raw millisecond division by 86400000, this stays correct
// across the day a clock change happens.
function calendarDaysBetween(a, b) {
  const start = startOfLocalDay(a);
  const end = startOfLocalDay(b);
  let count = 0;
  for (let cursor = new Date(start); cursor <= end; cursor = addDays(cursor, 1)) count++;
  return count;
}

function dayKey(d) {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

// The studio's working week comes from Settings (days + hours per day, default
// Mon-Fri 8h). Anything clocked beyond a day's target is overtime; non-working days
// carry a 0h target, so time worked on them is overtime in full.
function isScheduledWorkday(date) {
  return isWorkday(date);
}

function scheduledSecondsForDay(date) {
  return workdayTargetSeconds(date);
}

// "9h 30m", "6h", "45m", "0h" - drops a trailing "0m" so the daily
// breakdown reads the way a person would say it out loud, unlike
// formatDayDuration which always prints both parts.
function formatWorkDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0 && m === 0) return "0h";
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

const POMODORO_DEFAULTS = { workMinutes: 25, breakMinutes: 5, longBreakMinutes: 15, cyclesBeforeLongBreak: 4, mode: "rounds", totalMinutes: 45 };
const POMODORO_STORAGE_KEY = "kairil_pomodoro_config";

// Longest stretch of focus we'll let run before a long break is due. A session
// whose total focus time fits inside this only ever gets short breaks.
const POMODORO_MAX_FOCUS_STRETCH = 90;

// Decides every gap in a session up front, from its total focus time, so the
// breaks fit the session instead of repeating on a fixed count:
//  - Under ~90 min of total focus (e.g. 2-3 rounds of 25): short breaks only.
//  - Over that, one long break per extra ~90 min of focus, spread evenly by
//    focus time. A single long break lands in the middle; when the middle falls
//    between two rounds it goes in the later gap, i.e. just before the final
//    round. Nothing ever follows the last round.
// Returns one entry per gap (rounds - 1): "break" or "longBreak". Entry i is the
// break after round i + 1.
function planPomodoroBreaks(config) {
  const rounds = Math.max(1, Math.floor(config.cyclesBeforeLongBreak) || 1);
  const gaps = rounds - 1;
  const plan = Array(gaps).fill("break");
  if (gaps === 0) return plan;
  const work = Math.max(1, config.workMinutes || 1);
  const longCount = Math.min(gaps, Math.max(0, Math.ceil((rounds * work) / POMODORO_MAX_FOCUS_STRETCH) - 1));
  const used = new Set();
  for (let i = 1; i <= longCount; i++) {
    const ideal = (rounds * i) / (longCount + 1); // target, in rounds of focus
    let best = -1;
    for (let g = 1; g <= gaps; g++) {
      if (used.has(g)) continue;
      // "<=" lets a tie go to the later gap (just before the final round)
      if (best === -1 || Math.abs(g - ideal) <= Math.abs(best - ideal)) best = g;
    }
    used.add(best);
    plan[best - 1] = "longBreak";
  }
  return plan;
}

// Turns the saved setup into the session that actually runs. In "rounds" mode that
// is the config as-is. In "total" mode the person gives one overall length (breaks
// included) and the timer works out the rest: how many rounds, and how long each
// is, aiming for the preferred focus length and splitting the time so a 45 minute
// session becomes 2 x 20 with a short break between, not 45 straight through.
// Deterministic from the config, so a refresh mid-session rebuilds the same plan.
function resolvePomodoroSession(config) {
  if (config.mode !== "total") return config;
  const total = Math.max(1, Math.floor(config.totalMinutes) || 1);
  const target = Math.max(1, config.workMinutes);
  const shortMin = config.breakMinutes;
  const longMin = config.longBreakMinutes;
  const rounds = Math.max(1, Math.round((total + shortMin) / (target + shortMin)));
  let work = Math.max(1, Math.floor((total - (rounds - 1) * shortMin) / rounds));
  // Long breaks (only for long totals) take time too, so re-fit the round length.
  for (let pass = 0; pass < 3 && rounds > 1; pass++) {
    const plan = planPomodoroBreaks({ ...config, cyclesBeforeLongBreak: rounds, workMinutes: work });
    const longs = plan.filter((x) => x === "longBreak").length;
    const shorts = plan.length - longs;
    work = Math.max(1, Math.floor((total - shorts * shortMin - longs * longMin) / rounds));
  }
  return { ...config, cyclesBeforeLongBreak: rounds, workMinutes: work };
}

// Pomodoro setup is a lightweight personal preference, not account data, so
// it's kept in localStorage rather than added to work_sessions - it's read
// once on mount and re-saved whenever the user changes it in the setup form.
function loadPomodoroConfig() {
  // The account's saved timer (Settings > Production) is the source of truth;
  // localStorage is only a cache so the timer is right before settings finish loading.
  const account = runtime.focusTimer && { ...POMODORO_DEFAULTS, ...runtime.focusTimer };
  if (typeof window === "undefined" || !window.localStorage) return account || POMODORO_DEFAULTS;
  try {
    const saved = JSON.parse(window.localStorage.getItem(POMODORO_STORAGE_KEY));
    if (saved && typeof saved === "object") return { ...POMODORO_DEFAULTS, ...saved };
  } catch {
    // malformed or missing - fall through
  }
  return account || POMODORO_DEFAULTS;
}

function savePomodoroConfig(config) {
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.setItem(POMODORO_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // storage unavailable/full - the in-memory config still works for this session
    }
  }
  if (runtime.persistFocusTimer) runtime.persistFocusTimer(config); // save to the account too
}

// Unlike pomodoroConfig (a standing preference), this is the live in-progress
// phase/countdown/cycle - saved so a remount (navigating away from the
// Dashboard and back, or a page refresh) can resume a focus session instead
// of silently dropping it. Cleared whenever there's no active phase.
const POMODORO_STATE_KEY = "kairil_pomodoro_state";

function loadPomodoroState() {
  if (typeof window === "undefined" || !window.localStorage) return null;
  try {
    const saved = JSON.parse(window.localStorage.getItem(POMODORO_STATE_KEY));
    if (
      saved &&
      typeof saved === "object" &&
      ["work", "break", "longBreak"].includes(saved.phase) &&
      Number.isFinite(saved.phaseEndsAt)
    ) {
      return {
        phase: saved.phase,
        phaseEndsAt: saved.phaseEndsAt,
        cycle: Number.isFinite(saved.cycle) && saved.cycle >= 1 ? saved.cycle : 1,
        pausedRemaining: Number.isFinite(saved.pausedRemaining) && saved.pausedRemaining > 0 ? saved.pausedRemaining : null,
      };
    }
  } catch {
    // malformed or missing - nothing to resume
  }
  return null;
}

function savePomodoroState(state) {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    if (state) window.localStorage.setItem(POMODORO_STATE_KEY, JSON.stringify(state));
    else window.localStorage.removeItem(POMODORO_STATE_KEY);
  } catch {
    // best-effort only
  }
}

// Structural equality for small JSON-like values (access contexts, membership lists).
function sameJson(a, b) {
  if (a === b) return true;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

// Browser desktop notifications. Permission (like Pomodoro's config) is a
// per-device browser setting, not account data, so there's nothing to sync
// to Supabase here - Notification.permission itself is the source of
// truth, checked fresh every time rather than mirrored into app state that
// could drift from it (e.g. if the user changes it from the browser's own
// site-settings UI instead of Kairil's).
function notificationsSupported() {
  return typeof window !== "undefined" && "Notification" in window;
}

// Mirrors settings.notificationsEnabled. A plain module-level flag rather
// than a prop, because notifyBrowser() is called from places (the CRM
// needs-attention digest, StudioTimeCard's Pomodoro phase transitions)
// that don't all have the settings object threaded through them. Synced
// once, on the main app component, whenever settings load or change - see
// setNotificationsEnabledFlag below.
async function notifyBrowser(title, body, tag, category) {
  if (!notificationsSupported() || Notification.permission !== "granted") return;
  // Master switch AND the per-category switch from Settings > Alerts & display.
  if (!categoryAllowed(category)) return;
  try {
    // One sound only: the app's chime (Settings > Alerts & display > Sound). The desktop
    // notification is created silent so the OS doesn't play its own sound on top of it.
    const soundOutcome = await playNotificationSound();
    const n = new Notification(title, { body, tag, icon: "/icon-512.png", silent: desktopNotificationSilent(soundOutcome) });
    // Auto-close after a while so these don't pile up in the OS
    // notification center if the studio steps away for hours.
    setTimeout(() => n.close(), 20000);
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Some browsers throw if called outside a user-gesture-adjacent
    // context on certain platforms - a missed notification isn't worth
    // surfacing an error for.
  }
}

// Needs-Attention notifications are deliberately a single batched digest
// per change, not one notification per lead - four individual "lead
// responded" pings every few minutes would train anyone to ignore them.
// The signature is stored per-day so a fresh day (or a genuinely new
// number of items) can notify again, but re-checking every few minutes
// with no change stays silent.
const NEEDS_ATTENTION_NOTIFIED_KEY = "kairil_needs_attention_notified";
function shouldNotifyNeedsAttention(signature) {
  if (typeof window === "undefined" || !window.localStorage) return true;
  try {
    return window.localStorage.getItem(NEEDS_ATTENTION_NOTIFIED_KEY) !== signature;
  } catch {
    return true;
  }
}
function markNeedsAttentionNotified(signature) {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(NEEDS_ATTENTION_NOTIFIED_KEY, signature);
  } catch {
    // best-effort only
  }
}

function DashboardGreeting({ user, displayName = "", compact = false }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(id);
  }, []);

  const name = String(displayName || "").trim() || getDisplayName(user);
  const greeting = getGreeting(now);
  const dateLabel = now.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });

  if (compact) {
    return (
      <div style={styles.dashboardGreetingCompact}>
        <span style={styles.dashboardGreetingCompactTitle}>
          {greeting}{name ? `, ${name}` : ""}
        </span>
        <span style={styles.dashboardGreetingCompactDate}>{dateLabel}</span>
      </div>
    );
  }

  return (
    <div>
      <h2 style={styles.greetingTitle}>
        <span>
          {greeting}
          {name ? `, ${name}` : ""}
        </span>
      </h2>
    </div>
  );
}

// Studio Time: a persistent, Supabase-backed clock in/out tracker. All
// state is re-derived from work_sessions on every mount rather than kept
// only in memory, so it survives refreshes, closing and reopening the
// Dashboard, and navigating to other Kairil pages and back - there's
// nothing to "restore" client-side, it just re-asks the database what's
// true every time.

// One-line preview of the planned session for the setup form.
function describePomodoroPlan(rawConfig) {
  const config = resolvePomodoroSession(rawConfig);
  const rounds = Math.max(1, Math.floor(config.cyclesBeforeLongBreak) || 1);
  const plan = planPomodoroBreaks(config);
  const longs = plan.reduce((a, b, i) => (b === "longBreak" ? [...a, i + 1] : a), []);
  const shorts = plan.length - longs.length;
  const total = rounds * config.workMinutes + shorts * config.breakMinutes + longs.length * config.longBreakMinutes;
  const parts = [rounds === 1 ? `1 round of ${config.workMinutes} min` : `${rounds} rounds of ${config.workMinutes} min`];
  if (shorts) parts.push(`${shorts} short break${shorts === 1 ? "" : "s"}`);
  if (longs.length) parts.push(`long break after round ${longs.join(" and ")}`);
  const h = Math.floor(total / 60);
  const m = total % 60;
  parts.push(`about ${h ? `${h}h ` : ""}${m ? `${m}m` : ""}`.trim());
  return parts.join(" \u00b7 ");
}

function PomodoroSetupForm({ config, onChange, onStart, busy }) {
  const setField = (field, max) => (e) => {
    const value = Math.max(1, Math.min(max, Number(e.target.value) || 1));
    onChange({ ...config, [field]: value });
  };
  // Each setting is its own small gradient card (same system as the dashboard cards).
  const totalMode = config.mode === "total";
  const tiles = [
    totalMode
      ? { field: "totalMinutes", max: 600, label: "Total", unit: "min", gradient: "linear-gradient(135deg, #3B74F4 0%, #77A1FF 100%)" }
      : { field: "cyclesBeforeLongBreak", max: 12, label: "Rounds", unit: "total", gradient: "linear-gradient(135deg, #3B74F4 0%, #77A1FF 100%)" },
    { field: "workMinutes", max: 180, label: totalMode ? "Round target" : "Focus", unit: "min", gradient: "linear-gradient(135deg, #38B6FF 0%, #9ADCFF 100%)" },
    { field: "breakMinutes", max: 180, label: "Break", unit: "min", gradient: "linear-gradient(135deg, #34D8A0 0%, #6FE8C2 100%)" },
    { field: "longBreakMinutes", max: 180, label: "Long break", unit: "min", gradient: "linear-gradient(135deg, #6A47F2 0%, #9174FB 100%)" },
  ];
  const modeButton = (mode, label) => (
    <button
      key={mode}
      type="button"
      style={{ ...styles.pomodoroSecondaryButton, ...(config.mode === mode || (!config.mode && mode === "rounds") ? { opacity: 1, fontWeight: 600 } : { opacity: 0.55 }) }}
      onClick={() => onChange({ ...config, mode })}
    >
      {label}
    </button>
  );
  return (
    <div style={styles.pomodoroSetup}>
      <div style={styles.pomodoroSetupTitle}>Focus session</div>
      <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
        {modeButton("rounds", "By rounds")}
        {modeButton("total", "By total time")}
      </div>
      <div style={styles.pomodoroSetupGrid}>
        {tiles.map((t) => (
          <label key={t.field} style={{ ...styles.pomodoroField, background: t.gradient }}>
            <span style={styles.pomodoroFieldLabel}>{t.label}</span>
            <span style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
              <input type="number" min={1} max={t.max} className="kf-focus-input" style={{ color: "#fff", width: 56 }} value={config[t.field]} onChange={setField(t.field, t.max)} />
              <span style={{ fontSize: 11, color: "rgba(255,255,255,0.85)" }}>{t.unit}</span>
            </span>
          </label>
        ))}
      </div>
      <div style={styles.fieldHint}>{describePomodoroPlan(config)}</div>
      <button type="button" style={styles.pomodoroStartButton} onClick={onStart} disabled={busy}>
        {busy ? <SpinnerIcon size={16} /> : <ClockIcon />}
        Start focus session
      </button>
    </div>
  );
}

// Totals + a day-by-day trend for one period (week or month), from a set of
// already-fetched completed sessions plus the live active session if any.
// The active session (if present) only counts toward a period whose range
// actually contains its clock_in - a session left open from a prior period
// (forgotten clock-out, a stalled auto-cycle, a sleeping laptop) should not
// have its full elapsed time folded into whatever period happens to be open
// right now.
function computePeriodStats(completedSessions, activeSession, rangeStart, rangeEndExclusive, now) {
  const inRange = completedSessions.filter((r) => {
    const d = new Date(r.clock_in);
    return d >= rangeStart && d < rangeEndExclusive;
  });

  // Every calendar day in the period is built up front - including days
  // still in the future - so the breakdown can show an elapsed 0h day as a
  // real (missed) day while a day that simply hasn't happened yet stays
  // visibly blank instead of masquerading as zero work.
  const today = startOfLocalDay(now);
  const lastDay = addDays(rangeEndExclusive, -1);
  const days = [];
  for (let cursor = new Date(rangeStart); cursor <= lastDay; cursor = addDays(cursor, 1)) {
    const date = new Date(cursor);
    const dayStart = startOfLocalDay(date);
    days.push({
      date,
      seconds: 0,
      scheduledSeconds: scheduledSecondsForDay(date),
      isScheduled: isScheduledWorkday(date),
      isToday: dayStart.getTime() === today.getTime(),
      isFuture: dayStart > today,
    });
  }
  const addToDay = (dateObj, seconds) => {
    const match = days.find((d) => isSameLocalDay(d.date, dateObj));
    if (match) match.seconds += seconds;
  };

  let totalSeconds = 0;
  let pomodoroSeconds = 0;

  // A session that crosses midnight gets its duration split across each
  // calendar day it actually touches, rather than attributing all of it to
  // the start day - so a day's overtime is judged against the hours really
  // worked on that day.
  const attributeSession = (start, end, seconds, sessionType) => {
    totalSeconds += seconds;
    if (sessionType === "pomodoro") pomodoroSeconds += seconds;
    if (seconds <= 0 || isSameLocalDay(start, end)) {
      addToDay(start, seconds);
      return;
    }
    let cursor = start;
    let remaining = seconds;
    while (cursor < end && remaining > 0) {
      const dayEnd = addDays(startOfLocalDay(cursor), 1);
      const segmentEnd = dayEnd < end ? dayEnd : end;
      const isLastSegment = segmentEnd >= end;
      // Every day but the last is capped at its own real elapsed time so it
      // never claims more than actually happened on it. The last day just
      // absorbs whatever's left of the budget - `seconds` (the DB's
      // whole-second duration) and the real end-start difference can be
      // off by a fraction of a second, and letting the final segment
      // soak that up guarantees the per-day total always adds back up to
      // `seconds` exactly, instead of leaving a stray second unattributed.
      const segmentSeconds = isLastSegment
        ? remaining
        : Math.min(remaining, Math.max(0, Math.round((segmentEnd - cursor) / 1000)));
      addToDay(cursor, segmentSeconds);
      remaining -= segmentSeconds;
      cursor = segmentEnd;
    }
  };

  inRange.forEach((r) => {
    const seconds = r.duration || 0;
    const start = new Date(r.clock_in);
    const end = r.clock_out ? new Date(r.clock_out) : new Date(start.getTime() + seconds * 1000);
    attributeSession(start, end, seconds, r.session_type);
  });

  if (activeSession) {
    const start = new Date(activeSession.clockIn);
    if (start >= rangeStart && start < rangeEndExclusive) {
      const elapsed = Math.max(0, Math.floor((now - start) / 1000));
      attributeSession(start, now, elapsed, activeSession.sessionType);
    }
  }

  // Overtime is worked out per day, never from the period total: eight
  // hours on Monday and none on Tuesday is a day of overtime debt, not a
  // balanced 16h. Target and average both count every *elapsed* scheduled
  // weekday, today included, so a day worked at 0h drags the average down
  // instead of quietly vanishing from the denominator.
  //
  // Weekend time is never folded into "overtime" - the schedule has no
  // weekend target to measure it against, so calling 4h on a Saturday
  // "+4h overtime" would misrepresent it as excess against an 8h day that
  // was never scheduled. It's tracked separately as unscheduled work: it
  // still counts fully toward Worked, just not toward Target or Overtime.
  let targetSeconds = 0;
  let overtimeSeconds = 0;
  let unscheduledSeconds = 0;
  let elapsedScheduledDays = 0;

  days.forEach((d) => {
    if (d.isFuture) {
      d.overtimeSeconds = 0;
      d.shortfallSeconds = 0;
      return;
    }
    if (d.isScheduled) {
      d.overtimeSeconds = Math.max(0, d.seconds - d.scheduledSeconds);
      d.shortfallSeconds = Math.max(0, d.scheduledSeconds - d.seconds);
      targetSeconds += d.scheduledSeconds;
      overtimeSeconds += d.overtimeSeconds;
      elapsedScheduledDays += 1;
    } else {
      // Unscheduled (weekend) day: no target, so no overtime/shortfall -
      // just logged hours, kept out of Target/Overtime/Average entirely.
      d.overtimeSeconds = 0;
      d.shortfallSeconds = 0;
      unscheduledSeconds += d.seconds;
    }
  });

  return {
    totalSeconds,
    pomodoroSeconds,
    manualSeconds: totalSeconds - pomodoroSeconds,
    targetSeconds,
    overtimeSeconds,
    unscheduledSeconds,
    elapsedScheduledDays,
    averageSeconds: elapsedScheduledDays > 0 ? Math.round(totalSeconds / elapsedScheduledDays) : 0,
    efficiencyPct: targetSeconds > 0 ? Math.round((totalSeconds / targetSeconds) * 100) : 0,
    dailyTrend: days,
  };
}

function StudioTimeSummaryModal({ userId, onClose }) {
  const [period, setPeriod] = useState("week"); // "week" | "month"
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [completedRows, setCompletedRows] = useState([]);
  const [activeSession, setActiveSession] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError("");
      try {
        const today = new Date();
        const weekStart = startOfWeek(today);
        const monthStart = startOfMonth(today);
        const rangeStart = weekStart < monthStart ? weekStart : monthStart;
        const { data, error: fetchError } = await supabase
          .from("work_sessions")
          .select("*")
          .or(`clock_out.is.null,clock_in.gte.${rangeStart.toISOString()}`)
          .order("clock_in", { ascending: true });
        if (fetchError) throw fetchError;
        if (cancelled) return;
        setCompletedRows((data || []).filter((r) => r.clock_out !== null));
        const active = (data || []).find((r) => r.clock_out === null) || null;
        setActiveSession(active ? { clockIn: active.clock_in, sessionType: active.session_type } : null);
      } catch (err) {
        if (!cancelled) setError(err.message || "Couldn't load the studio time summary.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const now = new Date();
  const rangeStart = period === "week" ? startOfWeek(now) : startOfMonth(now);
  const rangeEndExclusive =
    period === "week" ? addDays(rangeStart, 7) : new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const stats = computePeriodStats(completedRows, activeSession, rangeStart, rangeEndExclusive, now);
  // "In focus sessions" is deliberately a ratio of *time*, not of session
  // count - twenty two-minute sessions shouldn't outweigh one three-hour
  // block of focused work.
  const focusRatio = stats.totalSeconds > 0 ? Math.round((stats.pomodoroSeconds / stats.totalSeconds) * 100) : 0;

  // Scheduled weekdays always get a row, so a 0h Tuesday is visible rather
  // than skipped. A weekend only shows up when something was actually
  // clocked on it - in which case all of it counts as overtime, since the
  // schedule targets 0h there.
  const breakdownDays = stats.dailyTrend
    .filter((d) => d.isScheduled || d.seconds > 0)
    .map((d) => ({
      ...d,
      key: dayKey(d.date),
      label:
        period === "week"
          ? d.date.toLocaleDateString(undefined, { weekday: "long" })
          : d.date.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      shortLabel:
        period === "week"
          ? d.date.toLocaleDateString(undefined, { weekday: "short" })
          : String(d.date.getDate()),
    }));

  // The chart is fed from the very same per-day rows as the list below it,
  // so Monday's plotted value and Monday's printed total can never drift
  // apart. Future days carry a null value rather than a 0, which leaves a
  // gap in the area instead of drawing a plunge to the floor.
  const trendData = breakdownDays.map((d) => ({
    label: d.shortLabel,
    value: d.isFuture ? null : Math.round((d.seconds / 3600) * 100) / 100,
  }));

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={styles.overlay} onClick={onClose}>
      <div className="kf-modal" style={{ ...styles.modal, maxWidth: 600, gap: 18 }} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <h3 style={styles.modalTitle}>Studio Time Summary</h3>
          <button style={styles.iconButton} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="kf-modal-tabs" style={styles.tabRow}>
          <button
            style={{ ...styles.tabButton, ...(period === "week" ? styles.tabButtonActive : {}) }}
            onClick={() => setPeriod("week")}
          >
            This week
          </button>
          <button
            style={{ ...styles.tabButton, ...(period === "month" ? styles.tabButtonActive : {}) }}
            onClick={() => setPeriod("month")}
          >
            This month
          </button>
        </div>

        {loading ? (
          <p style={styles.fieldHint}>Loading{"\u2026"}</p>
        ) : error ? (
          <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{error}</p>
        ) : (
          <>
            <HoursTrendChart data={trendData} />

            <div>
              <span style={styles.label}>Daily breakdown</span>
              <div style={styles.dayBreakdownList}>
                {breakdownDays.map((d, i) => (
                  <div
                    key={d.key}
                    style={{
                      ...styles.dayBreakdownRow,
                      ...(i === breakdownDays.length - 1 ? { borderBottom: "none" } : {}),
                    }}
                  >
                    <span style={{ ...styles.dayBreakdownDay, ...(d.isToday ? styles.dayBreakdownDayToday : {}) }}>
                      {d.label}
                    </span>
                    {d.isFuture ? (
                      <span style={styles.dayBreakdownFuture} title="Not reached yet">
                        {"\u2014"}
                      </span>
                    ) : (
                      <span style={styles.dayBreakdownValues}>
                        <span style={d.seconds > 0 ? styles.dayBreakdownHours : styles.dayBreakdownHoursZero}>
                          {formatWorkDuration(d.seconds)}
                        </span>
                        {!d.isScheduled ? (
                          <span style={styles.dayBreakdownNote}>(unscheduled)</span>
                        ) : d.overtimeSeconds > 0 ? (
                          <span style={styles.dayBreakdownOvertime}>
                            +{formatWorkDuration(d.overtimeSeconds)} overtime
                          </span>
                        ) : d.shortfallSeconds > 0 ? (
                          <span style={styles.dayBreakdownShortfall}>
                            {formatWorkDuration(d.shortfallSeconds)} short
                          </span>
                        ) : null}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div style={styles.summaryStatsRow}>
              <div style={styles.summaryStat}>
                <span style={styles.label}>Worked</span>
                <span style={styles.summaryStatValue}>{formatWorkDuration(stats.totalSeconds)}</span>
                <span style={styles.summaryStatHint}>
                  Clocked time this {period === "week" ? "week" : "month"}.
                </span>
              </div>
              <div style={styles.summaryStat}>
                <span style={styles.label}>Target</span>
                <span style={styles.summaryStatValue}>{formatWorkDuration(stats.targetSeconds)}</span>
                <span style={styles.summaryStatHint}>
                  {stats.elapsedScheduledDays} weekday{stats.elapsedScheduledDays === 1 ? "" : "s"} elapsed {"\u00d7"} 8h.
                </span>
              </div>
              <div style={styles.summaryStat}>
                <span style={styles.label}>Overtime</span>
                <span
                  style={{
                    ...styles.summaryStatValue,
                    ...(stats.overtimeSeconds > 0 ? { color: OVERTIME_COLOR } : {}),
                  }}
                >
                  {stats.overtimeSeconds > 0 ? formatWorkDuration(stats.overtimeSeconds) : "\u2014"}
                </span>
                <span style={styles.summaryStatHint}>
                  Beyond the weekday target.
                  {stats.unscheduledSeconds > 0
                    ? ` (+${formatWorkDuration(stats.unscheduledSeconds)} weekend, in Worked.)`
                    : ""}
                </span>
              </div>
              <div style={styles.summaryStat}>
                <span style={styles.label}>Efficiency</span>
                <span style={styles.summaryStatValue}>
                  {stats.targetSeconds > 0 ? `${stats.efficiencyPct}%` : "\u2014"}
                </span>
                <span style={styles.summaryStatHint}>Worked {"\u00f7"} target.</span>
              </div>
              <div style={styles.summaryStat}>
                <span style={styles.label}>Average</span>
                <span style={styles.summaryStatValue}>
                  {stats.elapsedScheduledDays > 0 ? `${formatWorkDuration(stats.averageSeconds)}/day` : "\u2014"}
                </span>
                <span style={styles.summaryStatHint}>Per elapsed weekday.</span>
              </div>
              <div style={styles.summaryStat}>
                <span style={styles.label}>In focus sessions</span>
                <span style={styles.summaryStatValue}>{focusRatio}%</span>
                <span style={styles.summaryStatHint}>Share of clocked time in Pomodoro sessions.</span>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
function StudioTimeCard({ userId, visible = true, accountConfig = null }) {
  const [activeSession, setActiveSession] = useState(null); // { id, clockIn, sessionType } | null
  const [todaySeconds, setTodaySeconds] = useState(0); // completed sessions today, in seconds
  const [now, setNow] = useState(() => new Date());
  const [initializing, setInitializing] = useState(true);
  const [clockingIn, setClockingIn] = useState(false);
  const [clockingOut, setClockingOut] = useState(false);
  const [clockError, setClockError] = useState("");
  // Server clock minus this device's clock, so a wrong device clock doesn't skew elapsed time.
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [reconciled, setReconciled] = useState(false); // restored focus phase checked against the database
  const retryAfterRef = useRef(0); // don't hammer a failing clock-out at a phase boundary

  // Pomodoro focus sessions - reuse the exact same clock-in/out calls above
  // (tagged session_type: "pomodoro"), so a focus session is just a
  // structured, auto-repeating way of doing the same clock in/out cycle,
  // not a separate tracking system.
  const [pomodoroConfig, setPomodoroConfig] = useState(loadPomodoroConfig);
  const [showPomodoroSetup, setShowPomodoroSetup] = useState(false);
  // What actually runs: in "total" mode the round count and length are derived.
  const pomodoroSession = resolvePomodoroSession(pomodoroConfig);
  // Pull in the account's timer settings once they load or are changed in Settings.
  const accountConfigKey = JSON.stringify(accountConfig);
  useEffect(() => {
    if (!accountConfig) return;
    const next = { ...POMODORO_DEFAULTS, ...accountConfig };
    setPomodoroConfig((cur) => (JSON.stringify(next) === JSON.stringify(cur) ? cur : next));
  }, [accountConfigKey]);
  // Initialized from localStorage (not just null) so a remount - navigating
  // away from the Dashboard and back, or a page refresh - can resume an
  // in-progress focus session instead of silently dropping the countdown.
  // Reconciled against the actual DB session just below, once it loads.
  const [pomodoroPhase, setPomodoroPhase] = useState(() => loadPomodoroState()?.phase ?? null); // null | "work" | "break" | "longBreak"
  const [pomodoroCycle, setPomodoroCycle] = useState(() => loadPomodoroState()?.cycle ?? 1);
  const [phaseEndsAt, setPhaseEndsAt] = useState(() => loadPomodoroState()?.phaseEndsAt ?? null); // ms epoch
  // Seconds left on the current phase while it's paused, or null when running.
  const [pausedRemaining, setPausedRemaining] = useState(() => loadPomodoroState()?.pausedRemaining ?? null);
  const transitioningRef = useRef(false);

  // Always-on-top popup (Document Picture-in-Picture). Chrome/Edge and
  // recent Firefox only, as of when this was built - not Safari.
  const [pipSupported, setPipSupported] = useState(false);
  const [pipWindow, setPipWindow] = useState(null);
  // Non-blocking note shown when the floating window itself fails to open.
  // Kept separate from clockError because a failed pop-out is not a failed
  // session - the work session starts and runs normally either way.
  const [pipNotice, setPipNotice] = useState("");

  const [showSummary, setShowSummary] = useState(false);

  // Computed early (rather than just before render) so openPip and the
  // auto-close effect below can both use it: the pop-out window is only
  // ever meant to show an active session/phase, never the idle setup view.
  const idle = !activeSession && !pomodoroPhase;

  useEffect(() => {
    setPipSupported(typeof window !== "undefined" && "documentPictureInPicture" in window);
  }, []);

  // Close the floating window whenever it changes and on unmount (this
  // component is now mounted once, persistently, at the app root - see its
  // call site - so in practice "unmount" means signing out or closing the
  // tab, not switching modules) - otherwise React tears down the portaled
  // content but leaves the native window itself behind, with nothing in
  // the app still holding a reference to close it.
  useEffect(() => {
    return () => {
      if (pipWindow) pipWindow.close();
    };
  }, [pipWindow]);

  // Closes the pop-out any time it's open while idle: the tracked
  // session/phase ending while it's still open, or a blocked/failed
  // clock-in that leaves the app idle with the window already open. This
  // is what actually stops the fixed-size window from settling on the
  // wider "Start a focus session" setup grid.
  //
  // Guarded on !clockingIn: openPip()'s requestWindow() call and the
  // clock-in's own Supabase insert both resolve independently, and
  // requestWindow() often wins that race - the window can finish opening
  // (setPipWindow fires) while activeSession/pomodoroPhase are still null,
  // which makes `idle` momentarily true. Without this guard, that brief
  // window is exactly the "idle" case above and this effect closes the
  // popup the instant it opens, before clocking in ever finishes -
  // clockingIn is true for that whole stretch, so it's a safe way to tell
  // "still starting up" apart from "genuinely idle."
  useEffect(() => {
    if (idle && pipWindow && !clockingIn) {
      pipWindow.close();
      setPipWindow(null);
    }
    // The pop-out notice is only meaningful for a session that's running;
    // once there's nothing being tracked it's just stale text.
    if (idle && !clockingIn) setPipNotice("");
  }, [idle, pipWindow, clockingIn]);

  useEffect(() => {
    savePomodoroConfig(pomodoroConfig);
  }, [pomodoroConfig]);

  // Hand the end of the running phase to the server so the alert still arrives if the tab is closed.
  const pomoRounds = pomodoroSession.cyclesBeforeLongBreak;
  const pomoWork = pomodoroSession.workMinutes;
  const pomoBreak = pomodoroSession.breakMinutes;
  const pomoLong = pomodoroSession.longBreakMinutes;
  useEffect(() => {
    if (!pomodoroPhase || !phaseEndsAt || pausedRemaining != null || !categoryAllowed("focus")) { cancelPush([POMODORO_KEY]); return; }
    const plan = planPomodoroBreaks({ ...pomodoroSession, cyclesBeforeLongBreak: pomoRounds, workMinutes: pomoWork })[pomodoroCycle - 1];
    const alert = pomodoroAlert({
      phase: pomodoroPhase, endsAt: phaseEndsAt, cycle: pomodoroCycle, rounds: pomoRounds,
      nextBreak: plan, nextBreakMinutes: plan === "longBreak" ? pomoLong : pomoBreak,
    });
    if (alert) schedulePush([alert]); else cancelPush([POMODORO_KEY]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pomodoroPhase, phaseEndsAt, pausedRemaining, pomodoroCycle, pomoRounds, pomoWork, pomoBreak, pomoLong]);

  // Mirror the live phase/countdown/cycle to localStorage so it survives a
  // remount; cleared automatically whenever there's no active phase (a
  // natural phase end, stopPomodoro, or the reconciliation check below all
  // flow through setPomodoroPhase(null), which lands here).
  useEffect(() => {
    if (pomodoroPhase && phaseEndsAt) {
      savePomodoroState({ phase: pomodoroPhase, phaseEndsAt, cycle: pomodoroCycle, pausedRemaining });
    } else {
      savePomodoroState(null);
    }
  }, [pomodoroPhase, phaseEndsAt, pomodoroCycle, pausedRemaining]);

  const refetchSessions = useCallback(async () => {
    if (!userId) return;
    try {
      const dayStart = localDayStartISO();
      const todayStartDate = startOfLocalDay(new Date());
      // Active session (any date, in case it was started just before
      // midnight) plus every session - active or completed - that touches
      // today, which includes ones that started yesterday and were only
      // clocked out after midnight (clock_out.gte.dayStart catches those;
      // clock_in.gte.dayStart alone would miss them entirely).
      const { data: rows, error } = await supabase
        .from("work_sessions")
        .select("*")
        .or(`clock_out.is.null,clock_in.gte.${dayStart},clock_out.gte.${dayStart}`)
        .order("clock_in", { ascending: true });
      if (error) throw error;
      let active = null;
      let completedSeconds = 0;
      (rows || []).forEach((row) => {
        if (row.clock_out === null) {
          active = { id: row.id, clockIn: row.clock_in, sessionType: row.session_type || "manual" };
          return;
        }
        const duration = row.duration || 0;
        const start = new Date(row.clock_in);
        if (start >= todayStartDate) {
          // Started today - the whole thing counts.
          completedSeconds += duration;
        } else {
          // Started before today's local midnight (and, per the query
          // above, was clocked out today or later) - only the portion from
          // midnight onward belongs to "today". Clamped to `duration` so a
          // rounding mismatch between the DB's floored duration and the
          // real clock_out timestamp can't overcount.
          const end = new Date(row.clock_out);
          const sinceMidnight = Math.max(0, Math.round((end - todayStartDate) / 1000));
          completedSeconds += Math.min(duration, sinceMidnight);
        }
      });
      setActiveSession(active);
      setTodaySeconds(completedSeconds);
      try {
        const t0 = Date.now();
        const { data: serverNow, error: timeError } = await supabase.rpc("studio_server_time");
        const t1 = Date.now();
        const ms = Date.parse(serverNow);
        if (!timeError && Number.isFinite(ms)) setServerOffsetMs(Math.round(ms - (t0 + t1) / 2));
      } catch { /* function not installed yet: keep using the device clock */ }
    } catch (err) {
      console.error("Studio time load failed:", err);
    }
  }, [userId]);

  // Today's total must reset at local midnight even if the app stays open overnight.
  useEffect(() => {
    let day = startOfLocalDay(new Date()).getTime();
    const id = setInterval(() => {
      const d = startOfLocalDay(new Date()).getTime();
      if (d !== day) { day = d; refetchSessions(); }
    }, 30000);
    return () => clearInterval(id);
  }, [refetchSessions]);

  useEffect(() => {
    let cancelled = false;
    setInitializing(true);
    refetchSessions().finally(() => {
      if (!cancelled) setInitializing(false);
    });
    return () => {
      cancelled = true;
    };
  }, [refetchSessions]);

  // A restored "work" phase claims there's an active pomodoro session, but
  // the only source of truth for that is the database - if it disagrees
  // (stopped from another tab, cleaned up server-side, or the localStorage
  // entry is simply stale), drop the restored phase rather than showing a
  // countdown for a session that no longer exists. A restored break/long
  // break has no corresponding DB row by design, so it's trusted as-is.
  useEffect(() => {
    if (initializing) return;
    let alive = true;
    (async () => {
      // (A paused work phase is clocked out on purpose, so it's trusted as-is too.)
      if (pomodoroPhase === "work" && pausedRemaining == null && (!activeSession || activeSession.sessionType !== "pomodoro")) {
        setPomodoroPhase(null);
        setPhaseEndsAt(null);
      } else if (pomodoroPhase === "work" && pausedRemaining == null && phaseEndsAt && Date.now() > phaseEndsAt + 5000) {
        // The focus round ended while the app was closed. Close the session at its planned end rather than
        // now, so the time between the end of the round and reopening is not counted as work.
        try {
          const { error } = await supabase.rpc("clock_out_active_session_at", { p_at: new Date(phaseEndsAt).toISOString() });
          if (!error) {
            await refetchSessions();
            if (alive) { setPomodoroPhase(null); setPhaseEndsAt(null); setPomodoroCycle(1); }
          }
          // on error (function not installed yet) fall through to the normal advance, as before
        } catch { /* keep the existing behaviour */ }
      }
      // A restored break that already ran out while the app was closed would auto-advance and clock the user
      // back in on page load. Drop it instead; the user can start the next focus session themselves.
      if ((pomodoroPhase === "break" || pomodoroPhase === "longBreak") && pausedRemaining == null && phaseEndsAt && Date.now() > phaseEndsAt + 60000) {
        setPomodoroPhase(null);
        setPhaseEndsAt(null);
        setPomodoroCycle(1);
      }
      if (alive) setReconciled(true);
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initializing]);

  // Ticks while a session is active, or mid-pomodoro - breaks have no
  // active session but still need their own countdown to keep moving.
  useEffect(() => {
    if (!activeSession && !pomodoroPhase) return;
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, [activeSession, pomodoroPhase]);

  // Resolves to the created session on success, resolves to undefined if
  // blocked by a guard (already clocked in, no userId), and throws on a
  // real failure (after already recording it in clockError) - callers that
  // don't care about the outcome can just fire-and-forget with .catch(() => {}).
  const handleClockIn = async (sessionType = "manual") => {
    if (clockingIn || activeSession || !userId) return undefined;
    // Fired synchronously, before any await below - Chrome's
    // requestWindow() only succeeds inside an active user-gesture call
    // stack, which this still is right now but won't be once we've awaited
    // the Supabase insert. openPip() no-ops on its own if unsupported or
    // already open, so this is safe to call unconditionally on every
    // clock-in (manual or the pomodoro one that opens a focus session).
    openPip();
    setClockError("");
    setClockingIn(true);
    try {
      const { data: row, error } = await supabase
        .from("work_sessions")
        .insert({ user_id: userId, session_type: sessionType }) // clock_in is the database's own now()
        .select()
        .single();
      if (error) {
        if (error.code === "23505") {
          // The one-active-session-per-user index caught a race (another
          // tab, or a click that slipped in before the button disabled) -
          // not a real failure, just resync with what's actually there.
          await refetchSessions();
          return undefined;
        }
        throw error;
      }
      const session = { id: row.id, clockIn: row.clock_in, sessionType: row.session_type || sessionType };
      setActiveSession(session);
      return session;
    } catch (err) {
      setClockError(err.message || "Couldn't clock in, please try again.");
      await refetchSessions();
      throw err;
    } finally {
      setClockingIn(false);
    }
  };

  const handleClockOut = async () => {
    if (clockingOut || !activeSession) return undefined;
    setClockError("");
    setClockingOut(true);
    try {
      // clock_out_active_session() stamps clock_out and computes duration
      // from the database's own clock in one atomic update, rather than
      // trusting the browser's clock or risking a read-then-write gap.
      const { data: row, error } = await supabase.rpc("clock_out_active_session");
      if (error) throw error;
      const closedDuration = row?.duration || 0;
      // A session that began before local midnight only counts from midnight onward (same clipping as refetchSessions).
      const closedStart = activeSession?.clockIn ? new Date(activeSession.clockIn) : null;
      const closedEnd = row?.clock_out ? new Date(row.clock_out) : new Date();
      const midnight = startOfLocalDay(new Date());
      const closedToday = closedStart && closedStart < midnight
        ? Math.min(closedDuration, Math.max(0, Math.round((closedEnd - midnight) / 1000)))
        : closedDuration;
      setActiveSession(null);
      setTodaySeconds((prev) => prev + closedToday);
      return row;
    } catch (err) {
      setClockError(err.message || "Couldn't clock out, please try again.");
      // The update may have actually gone through even though this failed
      // (e.g. the response didn't make it back) - resync instead of
      // leaving the UI stuck showing a session the database already closed.
      await refetchSessions();
      throw err;
    } finally {
      setClockingOut(false);
    }
  };

  // Resolves to true if a work phase was actually started, false if it was
  // blocked or failed (and the phase was reset to idle) - callers use this
  // to avoid announcing a focus session that never began.
  const beginPomodoroWork = async () => {
    let session;
    try {
      session = await handleClockIn("pomodoro");
    } catch {
      setPomodoroPhase(null);
      setPhaseEndsAt(null);
      return false;
    }
    if (!session) {
      // Blocked (already clocked in some other way) - don't claim a work
      // phase started when nothing was actually clocked in.
      setPomodoroPhase(null);
      setPhaseEndsAt(null);
      return false;
    }
    setPomodoroPhase("work");
    setPhaseEndsAt(Date.now() + pomodoroSession.workMinutes * 60000);
    return true;
  };

  const advancePomodoroPhase = async () => {
    if (transitioningRef.current || Date.now() < retryAfterRef.current) return;
    transitioningRef.current = true;
    try {
      if (pomodoroPhase === "work") {
        try {
          await handleClockOut();
        } catch {
          // The session could not be closed (error shown via clockError). Stay in the focus phase and retry
          // shortly: starting the break now would leave the session open and count the break as work.
          retryAfterRef.current = Date.now() + 5000;
          return;
        }
        const rounds = pomodoroSession.cyclesBeforeLongBreak;
        if (pomodoroCycle >= rounds) {
          // Final focus round done: the session ends here, with no trailing break.
          setPomodoroPhase(null);
          setPhaseEndsAt(null);
          setPomodoroCycle(1);
          notifyBrowser(
            "Focus session complete",
            `${rounds} focus round${rounds === 1 ? "" : "s"} finished. Nice work.`,
            "kairil-pomodoro",
            "focus"
          );
        } else {
          // Which gaps get a long break is planned from the session's total focus
          // time (see planPomodoroBreaks); every other gap is a short break.
          const useLongBreak = planPomodoroBreaks(pomodoroSession)[pomodoroCycle - 1] === "longBreak";
          const nextPhase = useLongBreak ? "longBreak" : "break";
          const minutes = useLongBreak ? pomodoroSession.longBreakMinutes : pomodoroSession.breakMinutes;
          setPomodoroPhase(nextPhase);
          setPhaseEndsAt(Date.now() + minutes * 60000);
          notifyBrowser(
            useLongBreak ? "Long break time" : "Break time",
            `Round ${pomodoroCycle} of ${rounds} done - ${minutes} minute${minutes === 1 ? "" : "s"} to recharge.`,
            "kairil-pomodoro",
            "focus"
          );
        }
      } else {
        const finishedLabel = pomodoroPhase === "longBreak" ? "Long break" : "Break";
        setPomodoroCycle((c) => c + 1);
        const started = await beginPomodoroWork();
        if (started) {
          notifyBrowser("Back to focus", `${finishedLabel} over - starting the next focus session.`, "kairil-pomodoro", "focus");
        }
      }
    } finally {
      transitioningRef.current = false;
    }
  };

  // Auto-advances the pomodoro phase once its countdown reaches zero.
  // advancePomodoroPhase is intentionally re-created each render (not
  // useCallback) so it always closes over the latest state; transitioningRef
  // stops it from firing more than once per phase.
  //
  // Guarded on `initializing`: a restored "work" phase (see the
  // loadPomodoroState() initializers above) can already be past its
  // phaseEndsAt on first render, before refetchSessions has populated
  // activeSession from the database. Advancing at that point would call
  // handleClockOut() while activeSession is still locally null - the
  // clock-out no-ops (its own guard is `if (... || !activeSession) return`),
  // so the phase would move on to a break while the actual work_sessions
  // row stays open in the database, orphaned. Waiting for initializing to
  // clear (and for the reconciliation effect above to run first) ensures
  // activeSession is trustworthy before any auto-advance can fire.
  useEffect(() => {
    if (initializing || !reconciled) return;
    if (!pomodoroPhase || !phaseEndsAt) return;
    if (pausedRemaining != null) return; // paused: the countdown is frozen
    if (now.getTime() < phaseEndsAt) return;
    advancePomodoroPhase();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, pomodoroPhase, phaseEndsAt, initializing, pausedRemaining, reconciled]);

  const startPomodoro = () => {
    if (activeSession || pomodoroPhase || clockingIn) return;
    setPomodoroCycle(1);
    setShowPomodoroSetup(false);
    beginPomodoroWork();
  };

  // A phase is either running, paused, or stopped - never skipped, so the
  // rhythm of focus and rest stays intact. Pausing a focus round clocks the
  // work session out (paused time isn't studio time); pausing a break just
  // freezes its countdown. Resuming clocks back in for a focus round.
  const pausePomodoro = async () => {
    if (!pomodoroPhase || pausedRemaining != null || transitioningRef.current) return;
    transitioningRef.current = true;
    try {
      const remaining = Math.max(1, Math.round((phaseEndsAt - Date.now()) / 1000));
      if (pomodoroPhase === "work") {
        if (!activeSession) return;
        try {
          await handleClockOut();
        } catch {
          return; // couldn't close the session (error shown) - keep running rather than half-pause
        }
      }
      setPausedRemaining(remaining);
    } finally {
      transitioningRef.current = false;
    }
  };

  const resumePomodoro = async () => {
    if (pausedRemaining == null || transitioningRef.current) return;
    transitioningRef.current = true;
    try {
      if (pomodoroPhase === "work") {
        let session;
        try {
          session = await handleClockIn("pomodoro");
        } catch {
          return; // error shown; stay paused
        }
        if (!session) return; // blocked - stay paused
      }
      setPhaseEndsAt(Date.now() + pausedRemaining * 1000);
      setPausedRemaining(null);
    } finally {
      transitioningRef.current = false;
    }
  };

  const togglePomodoroPause = () => (pausedRemaining != null ? resumePomodoro() : pausePomodoro());

  const stopPomodoro = async () => {
    if (pomodoroPhase === "work" && activeSession) {
      try {
        await handleClockOut();
      } catch {
        // already surfaced via clockError
      }
    }
    setPomodoroPhase(null);
    setPhaseEndsAt(null);
    setPausedRemaining(null);
    setPomodoroCycle(1);
  };

  // Deliberately does NOT check `idle` here: this is called from
  // handleClockIn synchronously, before activeSession/pomodoroPhase have
  // been updated, so an idle-check at this point would be true on every
  // single clock-in and silently block the pop-out from ever auto-opening.
  // Staying idle-unaware here is safe because the two callers guard it
  // differently: the manual pop-out button disables itself while idle
  // (disabled={idle && !pipWindow}), and the effect above closes the
  // window automatically if a clock-in ultimately fails/is blocked and
  // the app is left idle with it still open.
  const openPip = async () => {
    if (!pipSupported || pipWindow) return;
    setPipNotice("");
    try {
      // Square by request - 150x180 was noticeably taller than it was wide.
      const pw = await window.documentPictureInPicture.requestWindow({ width: 180, height: 180 });
      // This app's global styles (fonts, keyframes, hover/disabled rules)
      // live in one <style> tag; everything else is inline styles, which
      // render correctly in any document without copying anything else.
      const styleTag = pw.document.createElement("style");
      styleTag.textContent = fontImport;
      pw.document.head.appendChild(styleTag);
      pw.document.title = "Studio Time \u2014 Kairil";
      Object.assign(pw.document.body.style, {
        margin: "0",
        minHeight: "100vh",
        background: ink,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      });
      pw.addEventListener("pagehide", () => setPipWindow(null), { once: true });
      setPipNotice("");
      setPipWindow(pw);
    } catch (err) {
      // requestWindow() can fail for reasons beyond "browser doesn't
      // support it": a blocked popup permission, a PiP window already open
      // elsewhere, or a platform restriction. Previously this was
      // console-only, so an automatic pop-out that failed looked like the
      // whole clock-in had failed - the session had in fact started fine,
      // the floating window just never appeared. Surface it as a plain
      // note, deliberately not as clockError: the session is not in an
      // error state and nothing needs retrying.
      console.error("Couldn't open the popup window:", err);
      setPipNotice("Floating timer couldn't be opened in this browser. Your session is still running.");
    }
  };

  const closePip = () => {
    if (pipWindow) pipWindow.close();
    setPipWindow(null);
  };

  const correctedNow = now.getTime() + serverOffsetMs;
  const elapsedSeconds = activeSession
    ? Math.max(0, Math.floor((correctedNow - new Date(activeSession.clockIn)) / 1000))
    : 0;
  // Same "only count what actually happened today" clipping as
  // refetchSessions applies to completed sessions - a still-open session
  // that started before local midnight would otherwise have its full
  // (pre-midnight-inclusive) elapsed time folded into "Today so far".
  // elapsedSeconds itself stays uncapped since the big clock above it is a
  // stopwatch for the whole continuous session, not a "today" figure.
  const elapsedSecondsToday = activeSession
    ? Math.max(0, Math.floor((correctedNow - Math.max(new Date(activeSession.clockIn).getTime(), startOfLocalDay(now).getTime())) / 1000))
    : 0;

  let trackingContent;
  if (pomodoroPhase) {
    const phaseLabel = pomodoroPhase === "work" ? "Focus" : pomodoroPhase === "longBreak" ? "Long break" : "Break";
    const paused = pausedRemaining != null;
    const phaseRemaining = paused ? pausedRemaining : Math.max(0, Math.round((phaseEndsAt - now.getTime()) / 1000));
    const dotColor = paused ? "#9AA0B4" : pomodoroPhase === "work" ? "#3DDC84" : "#F2A65A";
    trackingContent = (
      <div>
        <div style={{ ...styles.studioTimeStatus, color: dotColor }}>
          <span style={{ ...styles.studioTimeStatusDot, background: dotColor, boxShadow: `0 0 6px ${dotColor}` }} />
          {paused ? `${phaseLabel} paused` : phaseLabel} {"\u00b7"} Cycle {pomodoroCycle} of {pomodoroSession.cyclesBeforeLongBreak}
        </div>
        <div style={styles.studioTimeValue}>{formatClockDuration(phaseRemaining)}</div>
        {clockError && <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{clockError}</p>}
        <div style={styles.pomodoroControls}>
          <button type="button" style={styles.themedPauseButton} onClick={togglePomodoroPause}>
            {paused ? "Resume" : "Pause"}
          </button>
          <button type="button" style={styles.themedStopButton} onClick={() => stopPomodoro()}>
            Stop
          </button>
        </div>
      </div>
    );
  } else if (activeSession) {
    trackingContent = (
      <div>
        <div style={styles.studioTimeStatus}>
          <span style={styles.studioTimeStatusDot} />
          Working
        </div>
        {initializing ? (
          <div style={styles.studioTimeValue}>--:--:--</div>
        ) : (
          <>
            <div style={styles.studioTimeValue}>{formatClockDuration(elapsedSeconds)}</div>
            <p style={styles.fieldHint}>Today so far: {formatDayDuration(todaySeconds + elapsedSecondsToday)}</p>
          </>
        )}
        {clockError && <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{clockError}</p>}
        <button
          type="button"
          style={{ ...styles.newButton, marginTop: 8, padding: "6px 12px", fontSize: 11.5 }}
          onClick={() => handleClockOut().catch(() => {})}
          disabled={clockingOut}
        >
          {clockingOut ? <SpinnerIcon size={13} /> : <ClockIcon />}
          Clock Out
        </button>
      </div>
    );
  } else {
    trackingContent = (
      <div>
        {initializing ? (
          <div style={styles.studioTimeValue}>--:--:--</div>
        ) : todaySeconds > 0 ? (
          <div style={styles.studioTimeValue}>{formatDayDuration(todaySeconds)}</div>
        ) : (
          <div style={styles.studioTimeValue}>00:00:00</div>
        )}
        {clockError && <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{clockError}</p>}
        <div style={styles.studioTimeActionsRow}>
          <button
            type="button"
            style={{ ...styles.newButton, padding: "6px 12px", fontSize: 11.5 }}
            onClick={() => handleClockIn("manual").catch(() => {})}
            disabled={initializing || clockingIn}
          >
            {clockingIn ? <SpinnerIcon size={13} /> : <ClockIcon />}
            Clock In
          </button>
          <button
            type="button"
            style={{ ...styles.pomodoroLinkButton, fontSize: 11, padding: "6px 0" }}
            onClick={() => setShowPomodoroSetup((v) => !v)}
          >
            {showPomodoroSetup ? "Hide focus session setup" : "Start a focus session"}
          </button>
        </div>
        {showPomodoroSetup && (
          <PomodoroSetupForm config={pomodoroConfig} onChange={setPomodoroConfig} onStart={startPomodoro} busy={initializing || clockingIn} />
        )}
      </div>
    );
  }
  const pomodoroPaused = pausedRemaining != null;
  const phaseRemaining = pomodoroPhase ? (pomodoroPaused ? pausedRemaining : Math.max(0, Math.round((phaseEndsAt - now.getTime()) / 1000))) : 0;

  // The pop-out window gets its own minimal content - just the number and
  // one action - rather than reusing `trackingContent` above. Portaling the
  // full card (status line, "Today so far", the idle setup grid) into a
  // small square window is what made the PiP feel oversized: the container
  // was sized to the timer but the content inside kept demanding card-sized
  // room. This is sized to actually fit a small square window with minimal
  // empty space around it.
  let pipTrackingContent;
  if (pomodoroPhase) {
    pipTrackingContent = (
      <div style={styles.pipInner}>
        <span style={{ ...styles.pipValue, ...(pomodoroPaused ? { opacity: 0.55 } : {}) }}>{formatClockDuration(phaseRemaining)}</span>
        <div style={styles.pipButtonRow}>
          <button type="button" style={styles.themedPauseButton} onClick={togglePomodoroPause}>
            {pomodoroPaused ? "Resume" : "Pause"}
          </button>
          <button type="button" style={styles.themedStopButton} onClick={() => stopPomodoro()}>
            Stop
          </button>
        </div>
      </div>
    );
  } else if (activeSession) {
    pipTrackingContent = (
      <div style={styles.pipInner}>
        <span style={styles.pipValue}>{initializing ? "--:--:--" : formatClockDuration(elapsedSeconds)}</span>
        <button
          type="button"
          style={styles.pipButton}
          onClick={() => handleClockOut().catch(() => {})}
          disabled={clockingOut}
        >
          {clockingOut ? <SpinnerIcon size={13} /> : "Stop"}
        </button>
      </div>
    );
  } else {
    // Never actually renders - the effect above closes the pop-out the
    // moment there's nothing being tracked - but keeps this exhaustive
    // rather than leaving a gap the window could flash empty during.
    pipTrackingContent = (
      <div style={styles.pipInner}>
        <span style={styles.pipValue}>{formatDayDuration(todaySeconds)}</span>
      </div>
    );
  }

  const displayValue = initializing
    ? "--:--:--"
    : pomodoroPhase
    ? formatClockDuration(phaseRemaining)
    : activeSession
    ? formatClockDuration(elapsedSeconds)
    : todaySeconds > 0
    ? formatDayDuration(todaySeconds)
    : "00:00:00";
  const compactLabel = pomodoroPhase
    ? `${pomodoroPhase === "work" ? "Focus" : pomodoroPhase === "longBreak" ? "Long break" : "Break"}${pomodoroPaused ? " paused" : ""}`
    : activeSession || todaySeconds === 0
    ? "Studio Time"
    : "Today's studio time";
  const compactBusy = clockingIn || clockingOut;
  // Red only while the timer is paused/stopped AND less than 60% of today's working hours are clocked.
  const dayTarget = scheduledSecondsForDay(new Date());
  const behindOnHours = !initializing && dayTarget > 0 && (todaySeconds + elapsedSecondsToday) < dayTarget * 0.6;
  // On the dashboard the clock card is placed directly above the Calendar (#kf-clock-slot).
  const [slot, setSlot] = useState(null);
  useEffect(() => {
    if (!visible) { setSlot(null); return undefined; }
    let tries = 0, raf = 0;
    const find = () => {
      const el = document.getElementById("kf-clock-slot");
      if (el) setSlot(el);
      else if (tries++ < 60) raf = requestAnimationFrame(find);
    };
    find();
    return () => cancelAnimationFrame(raf);
  }, [visible]);
  const clockPill = (
      <div style={slot ? styles.studioTimeCompactWrapInline : styles.studioTimeCompactWrap}>
      <div className={`kf-clock-pill${(pomodoroPaused || (!activeSession && !pomodoroPhase)) && behindOnHours ? " kf-clock-halted" : ""}`} style={{ ...styles.studioTimeCompact, ...(slot ? styles.studioTimeCompactCard : {}), ...((activeSession || pomodoroPhase) ? styles.studioTimeCompactActive : {}) }}>
        {(activeSession || pomodoroPhase) && <span style={styles.studioTimeStatusDot} />}
        <span className="kf-clock-label" style={styles.dashboardGreetingCompactDate}>{compactLabel}</span>
        <span style={styles.studioTimeCompactValue}>{displayValue}</span>
        {pomodoroPhase ? (
          <>
            <button type="button" className="kf-clock-btn kf-clock-pause" style={styles.dashboardCompactButton} onClick={togglePomodoroPause}>
              {pomodoroPaused ? "Resume" : "Pause"}
            </button>
            <button
              type="button"
              className="kf-clock-btn kf-clock-out"
              style={styles.dashboardCompactButton}
              onClick={() => stopPomodoro()}
            >
              Stop
            </button>
          </>
        ) : (
          <button
            type="button"
            className={`kf-clock-btn ${activeSession ? "kf-clock-out" : "kf-clock-in"}`}
            style={styles.dashboardCompactButton}
            onClick={activeSession ? () => handleClockOut().catch(() => {}) : () => handleClockIn("manual").catch(() => {})}
            disabled={initializing || compactBusy}
          >
            {compactBusy ? <SpinnerIcon size={13} /> : <ClockIcon />}
            {activeSession ? "Clock Out" : "Clock In"}
          </button>
        )}
        <button
          type="button"
          style={{ ...styles.iconButton, padding: 4 }}
          onClick={() => setShowSummary(true)}
          title="Weekly & monthly summary"
          aria-label="Weekly & monthly summary"
        >
          <ChartIcon />
        </button>
        {pipSupported && (
          <button
            type="button"
            style={{ ...styles.iconButton, padding: 4, opacity: idle && !pipWindow ? 0.4 : 1 }}
            onClick={pipWindow ? closePip : openPip}
            disabled={idle && !pipWindow}
            title={pipWindow ? "Bring back to page" : idle ? "Clock in or start a focus session to pop out" : "Pop out as a floating window"}
            aria-label={pipWindow ? "Bring back to page" : idle ? "Clock in or start a focus session to pop out" : "Pop out as a floating window"}
          >
            <PopOutIcon />
          </button>
        )}
        {idle && (
          <button
            type="button"
            className="kf-focus-link"
            style={{ ...styles.pomodoroLinkButton, fontSize: 11, whiteSpace: "nowrap" }}
            onClick={() => setShowPomodoroSetup((v) => !v)}
          >
            {showPomodoroSetup ? "Hide focus session setup" : "Start a focus session"}
          </button>
        )}
      </div>
      {clockError && <span style={{ ...styles.fieldHint, color: "#FF4D4D", fontSize: 11 }}>{clockError}</span>}
      {pipNotice && <span style={{ ...styles.fieldHint, color: "#F2A65A", fontSize: 11 }}>{pipNotice}</span>}
      {idle && showPomodoroSetup && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 59 }} onClick={() => setShowPomodoroSetup(false)} aria-hidden="true" />
          <div role="dialog" aria-label="Focus session setup" style={{ position: "absolute", right: slot ? 0 : 28, top: "100%", marginTop: 6, zIndex: 60 }}>
            <PomodoroSetupForm config={pomodoroConfig} onChange={setPomodoroConfig} onStart={startPomodoro} busy={initializing || clockingIn} />
          </div>
        </>
      )}
      </div>
  );
  return (
    <>
      {visible && (slot ? createPortal(clockPill, slot) : clockPill)}
      {pipWindow && createPortal(<div style={styles.pipContent}>{pipTrackingContent}</div>, pipWindow.document.body)}
      {showSummary && <StudioTimeSummaryModal userId={userId} onClose={() => setShowSummary(false)} />}
    </>
  );
}

// Phase 12 — lightweight portfolio analytics computed straight from the
// user's own planner data. No dashboard, just the numbers the spec asks for.
function computePlannerPortfolioAnalytics(plans) {
  if (plans.length === 0) {
    return { totalPlannedValue: 0, totalsByCurrency: {}, mixedCurrencies: false, averageMargin: 0, averageProductionCost: 0, convertedCount: 0, winRate: null };
  }
  const totalsByCurrency = {}; // plans can be priced in different currencies, so never add them together
  let totalPlannedValue = 0;
  let totalMargin = 0;
  let totalProductionCost = 0;
  let convertedCount = 0;
  let sentOrLater = 0;
  let approvedOrConverted = 0;
  plans.forEach((plan) => {
    const calc = computeBudgetPlan(plan);
    totalPlannedValue += calc.budget;
    const sym = plan.currency || "$";
    totalsByCurrency[sym] = (totalsByCurrency[sym] || 0) + calc.budget;
    totalMargin += calc.profitPercent;
    totalProductionCost += calc.productionBudget;
    if (plan.status === "converted") convertedCount += 1;
    if (["proposal_sent", "negotiating", "approved", "rejected", "converted"].includes(plan.status)) sentOrLater += 1;
    if (["approved", "converted"].includes(plan.status)) approvedOrConverted += 1;
  });
  return {
    totalPlannedValue,
    totalsByCurrency,
    mixedCurrencies: Object.keys(totalsByCurrency).length > 1,
    averageMargin: totalMargin / plans.length,
    averageProductionCost: totalProductionCost / plans.length,
    convertedCount,
    winRate: sentOrLater > 0 ? (approvedOrConverted / sentOrLater) * 100 : null,
  };
}

// Shared by DashboardPanel's "Needs Attention" card and the top-level
// browser-notification digest, so the two can never quietly drift into
// different definitions of what counts as needing attention.
function computeNeedsAttentionCounts(leads, schedule) {
  const activeNonArchived = leads.filter((l) => !l.archivedAt);
  const todayStr = todayInZone();
  const followupsDueToday = activeNonArchived.filter(
    (l) => computeFollowupStatus(l, schedule).isDue || (!isLeadStageTerminal(l.stage) && isManualFollowupDue(l, todayStr))
  ).length;
  const hotAwaitingResponse = activeNonArchived.filter(
    (l) => l.priority === "hot" && l.stage === "cold_email"
  ).length;
  const proposalsAwaitingResponse = activeNonArchived.filter((l) => l.stage === "proposal").length;
  const approachingDeadline = activeNonArchived.filter((l) => {
    const s = computeFollowupStatus(l, schedule);
    return !s.isDue && s.daysUntilDue != null && s.daysUntilDue <= 2;
  }).length;
  return { followupsDueToday, hotAwaitingResponse, proposalsAwaitingResponse, approachingDeadline };
}

function DashboardPanel({ projects, cards, leads, invoices, expenses = undefined, settings, fxRates, onOpenProject, onGoToProjects, onGoToPayments, onGoToFinance, onGoToLeads, onGoToIntelligence, onOpenLead, onOpenShot, onOpenContact, onNewProject, onNewLead, onNewInvoice, onNewExpense, user, userId, financeV3OrgId = "" }) {
  // Re-render when the calendar day rolls over so "today", the week strip and due dates never go stale.
  const [, setDayKey] = useState(todayInZone);
  useEffect(() => {
    const id = setInterval(() => setDayKey(todayInZone()), 60000);
    return () => clearInterval(id);
  }, []);
  const stats = computeDashboardStats(projects, cards, leads, invoices);
  // Financial figures come from the accounting ledger (finance/reports.js), in the studio's
  // base currency using each transaction's own stored FX rate. Nothing is converted here.
  const fin = useFinanceSummary(userId, invoices, projects);
  // Finance V3 (flag + ready studio books): the Finance tile and the overdue alert use the reporting service, not the V2 sums above.
  // The bridge is loaded on demand, only when the flag is on, so V2-only builds never load any V3 code.
  const [v3Bridge, setV3Bridge] = useState(null);
  useEffect(() => {
    if (!financeV3OrgId) { setV3Bridge(null); return undefined; }
    let live = true;
    import("./finance-v3/ui/useDashboardV3.js").then((m) => m.loadDashboardV3(supabase, financeV3OrgId)).then((b) => { if (live) setV3Bridge(b); }, () => { if (live) setV3Bridge(null); });
    return () => { live = false; };
  }, [financeV3OrgId]);
  const v3Failed = !!v3Bridge?.failed;   // Finance V3 is switched on for this studio but could not be loaded: say so, do not pass V2 figures off as V3
  const v3Tile = v3Bridge && !v3Failed ? v3Bridge.tile({ privacy: fin.privacy }) : null;
  const finBase = fin.summary?.baseCurrency || "USD";
  const cur = codeToSymbol(finBase);
  const money = (n) => (fin.summary ? displayMoney(finBase, n, fin.privacy) : "...");
  const finDelta = (() => {
    const sr = fin.summary?.series;
    if (!sr || sr.length < 2 || fin.privacy) return null;
    // This month so far vs the whole previous month would read as a big drop early on, so wait
    // until the month is far enough along; the pill's tooltip names what it compares.
    if (Number(todayInZone().slice(8, 10)) < 8) return null;
    const prev = sr[sr.length - 2].revenue, now = sr[sr.length - 1].revenue;
    return prev > 0 ? Math.round(((now - prev) / prev) * 100) : now > 0 ? 100 : null;
  })();
  const schedule = settings.followupSchedule || DEFAULT_FOLLOWUP_SCHEDULE;
  // Scopes the "Cold email success rate" card's funnel (Sent/Responded/
  // Qualified/Won/Lost/No response) and both rate figures. Defaults to
  // "All time" so the card doesn't silently shrink on first load.
  const [dashboardPeriod, setDashboardPeriod] = useState(settings.userPrefs?.dashboardPeriod || "all");
  // Follow the saved default when it loads or changes (a manual pick in between is kept until then).
  useEffect(() => {
    setDashboardPeriod(settings.userPrefs?.dashboardPeriod || "all");
  }, [settings.userPrefs?.dashboardPeriod]);

  // Payments: only verified Paystack Live rows are included in the production dashboard; historical
  // sandbox rows remain stored for audit but never contribute to live reporting.
  const payData = usePayments(userId, canAccessPayments(settings));
  const paySummary = useMemo(
    () => (payData.data ? summarizePayments({ ...payData.data, transactions: (payData.data.transactions || []).filter((t) => t.environment === "live"), invoicePayments: (payData.data.invoicePayments || []).filter((p) => p.method === "Paystack"), invoices, period: dashboardPeriod }) : null),
    [payData.data, invoices, dashboardPeriod]
  );
  const hide = fin.privacy;
  const payMoney = (m) => {
    if (!paySummary) return "...";
    const t = formatTotalsByCurrency(m);
    return hide && t !== "-" ? "\u2022\u2022\u2022\u2022" : t === "-" ? "\u2013" : t;
  };
  const isEmpty = (m) => !m || Object.keys(m).length === 0;
  const unrec = paySummary ? paySummary.unreconciledCount + paySummary.unreconciledPayoutCount : 0;

  // Design report v2 §11, §D4: group by each shot's own project's pipeline
  // row rather than a single global stage list. This is necessary, not
  // cosmetic — a canonical project's "genga" and a legacy project's
  // "genga" are literally the same shots.stage string but deliberately
  // different stages (design report v2 §1.2), so counting by raw stage
  // string would silently merge them. Legacy stages are kept in their own
  // section below, never combined with a canonical stage of the same name.
  const stageBuckets = new Map(); // key: `${family}:${stageKey}` (per-project family, not raw string)
  let deliveredShotCount = 0;
  let unrecognizedShotCount = 0;
  for (const c of cards) {
    const shotProject = projects.find((p) => p.id === c.projectId);
    const shotPipeline = getProjectPipeline(shotProject);
    const row = shotPipeline.byKey.get(c.stage);
    if (!row) {
      unrecognizedShotCount += 1;
      continue;
    }
    if (row.kind === "terminal") {
      deliveredShotCount += 1;
      continue;
    }
    const family = shotProject?.pipelinePreset === "full" || shotProject?.pipelinePreset === "custom" ? "canonical" : "legacy";
    const key = `${family}:${row.stageKey}`;
    const existing = stageBuckets.get(key);
    if (existing) existing.count += 1;
    else stageBuckets.set(key, { name: row.name, family, order: row.sortOrder, count: 1 });
  }
  const shotsByStage = [...stageBuckets.values()]
    .filter((b) => b.family === "canonical")
    .sort((a, b) => a.order - b.order)
    .map((b) => ({ label: b.name, value: b.count }));
  const legacyShotsByStage = [...stageBuckets.values()]
    .filter((b) => b.family === "legacy")
    .sort((a, b) => a.order - b.order)
    .map((b) => ({ label: b.name, value: b.count }));

  // Active-outreach breakdown deliberately excludes the untouched pool and
  // every terminal outcome, per the "active outreach" definition: leads
  // that have actually been contacted and haven't resolved yet.
  const activeOutreachLeads = leads.filter((l) => !l.archivedAt && ACTIVE_OUTREACH_STAGE_IDS.includes(l.stage));
  const leadsByActiveStage = ACTIVE_OUTREACH_STAGE_IDS.map((id) => ({
    label: LEAD_STAGES.find((s) => s.id === id)?.label || id,
    value: activeOutreachLeads.filter((l) => l.stage === id).length,
  }));

  // "Leads by channel" only shows channels the studio hasn't switched off in
  // Settings > Lead channels. Hiding is presentation-only: the channel stays
  // selectable on leads and still works as a filter chip on the CRM board,
  // and hiding it never changes any other figure on this dashboard.
  const studioChannels = settings.leadChannels || DEFAULT_LEAD_CHANNELS;
  const hiddenChannels = settings.dashboardHiddenChannels || [];
  const leadsByChannel = studioChannels
    .filter((channel) => !hiddenChannels.includes(channel))
    .map((channel) => ({
      label: channel,
      value: leads.filter((l) => l.channel === channel && !l.archivedAt).length,
    }));
  const allChannelsHidden = studioChannels.length > 0 && studioChannels.every((c) => hiddenChannels.includes(c));

  const now = new Date();
  const periodDays = DASHBOARD_PERIOD_OPTIONS.find((p) => p.id === dashboardPeriod)?.days ?? null;
  const inPeriod = (dateStr) => isWithinDashboardPeriod(dateStr, periodDays, now);

  // Every funnel figure except "Sent" is event-based: it counts leads with a
  // matching stage-change entry in the activity log inside the selected
  // window, not leads currently sitting in that stage. Two reasons. First, a
  // current-stage snapshot carries no date, so there's nothing for a range
  // filter to filter on. Second, it double-counts and drops depending on
  // where a lead ended up - "Qualified" used to mean "at or beyond
  // qualified", so a lead that qualified and then lost vanished from the
  // qualified count entirely. Event-based counting is also what the Outreach
  // performance chart below already does per month, so the card and the
  // chart can no longer disagree. Archived leads are included throughout, so
  // archiving a resolved lead never rewrites history.
  const coldEmailsSentTotal = leads.filter((l) => l.emails?.[0]?.sent && inPeriod(l.emails[0].dateSent)).length;
  const respondedTotal = leads.filter((l) => hadStageEvent(l, "responded", inPeriod)).length;
  const qualifiedTotal = leads.filter((l) => hadStageEvent(l, "qualified", inPeriod)).length;
  const wonTotal = leads.filter((l) => hadStageEvent(l, "won", inPeriod)).length;
  const lostTotal = leads.filter((l) => hadStageEvent(l, "lost", inPeriod)).length;
  const noResponseTotal = leads.filter((l) => hadStageEvent(l, "no_response", inPeriod)).length;

  // A cold email "succeeding" is really about getting a reply - that's what
  // the email itself controls, while closing the deal also depends on
  // pricing, qualification and negotiation. So response rate is the headline
  // and win rate sits beside it, rather than win rate alone standing in for
  // the whole picture (which reads 0% for a campaign pulling steady replies).
  // Capped at 100%: replies/wins logged in the window can belong to emails sent before it.
  const responseRate = coldEmailsSentTotal > 0 ? Math.min(100, (respondedTotal / coldEmailsSentTotal) * 100) : 0;
  const winRate = coldEmailsSentTotal > 0 ? Math.min(100, (wonTotal / coldEmailsSentTotal) * 100) : 0;

  // Today's figures always mean today, independent of whichever period is
  // selected above - they answer "what came in today", not "today, within
  // the selected window".
  const newLeadsToday = leads.filter((l) => isToday(l.createdAt, now)).length;
  const coldEmailsSentToday = leads.filter((l) => l.emails?.[0]?.sent && isToday(l.emails[0].dateSent, now)).length;
  // Today's cold-email success, measured the same way as the headline
  // response rate above: replies received, not deals closed. Uses the same
  // event source (a logged `responded` stage change) and the same
  // isToday() window as the two figures beside it, so the row stays
  // internally consistent.
  //
  // Both halves are same-day counts, so on any given day they describe
  // today's activity rather than tracing one email through to its own
  // reply - a reply today usually answers an email sent days ago. That's
  // the intended reading of a daily campaign figure; the period-filtered
  // funnel above is where cohort-style rates live.
  const respondedToday = leads.filter((l) => hadStageEvent(l, "responded", (ts) => isToday(ts, now))).length;
  const successRateToday = coldEmailsSentToday > 0 ? Math.min(100, (respondedToday / coldEmailsSentToday) * 100) : null;

  // Needs Attention: a handful of counts that point at something the user
  // should actually act on today, each clickable straight into a filtered
  // view of the Leads board.
  const { followupsDueToday, hotAwaitingResponse, proposalsAwaitingResponse, approachingDeadline } =
    computeNeedsAttentionCounts(leads, schedule);

  const needsAttentionItems = [
    stats.overdueProjects.length > 0 && {
      label: `${stats.overdueProjects.length} project${stats.overdueProjects.length === 1 ? "" : "s"} past the deadline`,
      onClick: onGoToProjects,
    },
    (v3Tile ? v3Tile.overdueCount : fin.summary?.overdueCount) > 0 && {
      label: `${v3Tile ? v3Tile.overdueCount : fin.summary.overdueCount} overdue invoice${(v3Tile ? v3Tile.overdueCount : fin.summary.overdueCount) === 1 ? "" : "s"}`,
      onClick: onGoToFinance,
    },
    fin.summary?.upcomingCount > 0 && {
      label: `${fin.summary.upcomingCount} freelancer bill${fin.summary.upcomingCount === 1 ? "" : "s"} due soon or overdue`,
      onClick: onGoToFinance,
    },
    fin.summary?.fxIssueCount > 0 && {
      label: `${fin.summary.fxIssueCount} transaction${fin.summary.fxIssueCount === 1 ? "" : "s"} need an exchange rate`,
      onClick: onGoToFinance,
    },
    canAccessPayments(settings) && unrec > 0 && {
      label: `${unrec} payment${unrec === 1 ? "" : "s"} to reconcile`,
      onClick: onGoToPayments,
    },
    followupsDueToday > 0 && {
      label: `${followupsDueToday} follow-up${followupsDueToday === 1 ? "" : "s"} due today`,
      onClick: () => onGoToLeads({ followup: "due" }),
    },
    hotAwaitingResponse > 0 && {
      label: `${hotAwaitingResponse} hot lead${hotAwaitingResponse === 1 ? "" : "s"} awaiting response`,
      onClick: () => onGoToLeads({ priority: "hot", status: "cold_email" }),
    },
    proposalsAwaitingResponse > 0 && {
      label: `${proposalsAwaitingResponse} proposal${proposalsAwaitingResponse === 1 ? "" : "s"} awaiting response`,
      onClick: () => onGoToLeads({ status: "proposal" }),
    },
    approachingDeadline > 0 && {
      label: `${approachingDeadline} lead${approachingDeadline === 1 ? "" : "s"} approaching follow-up deadline`,
      onClick: () => onGoToLeads({ followup: "soon" }),
    },
  ].filter(Boolean);

  // Task suggestions: only leads that are genuinely due for follow-up (the same two
  // conditions as the Needs Attention counts above). Each carries a stable key, so a
  // lead/slot that already has a task - open, done or skipped - is never suggested
  // again, and nothing is created until the user clicks "Add task".
  const taskSuggestions = useMemo(() => {
    const todayStr = todayInZone();
    const out = [];
    for (const l of leads) {
      if (l.archivedAt || isLeadStageTerminal(l.stage)) continue;
      const fu = computeFollowupStatus(l, schedule);
      const sent = (l.emails || []).filter((e) => e.sent).length;
      if (fu.isDue) {
        out.push({ key: `lead-followup:${l.id}:${sent}`, title: `${fu.nextActionLabel || "Follow up"} - ${l.companyName || "lead"}`, linkType: "lead", linkId: l.id, linkLabel: l.companyName || null, category: "outreach" });
      } else if (isManualFollowupDue(l, todayStr)) {
        out.push({ key: `lead-manual-followup:${l.id}:${l.followupDate || ""}`, title: `Follow up with ${l.companyName || "lead"}`, linkType: "lead", linkId: l.id, linkLabel: l.companyName || null, category: "outreach" });
      }
    }
    return out;
  }, [leads, schedule]);

  const months = lastSixMonthKeys();
  // Outreach-over-time uses each email's own sent date (not the lead's
  // current stage) so a lead that later moved to Lost still counts toward
  // the month it was actually emailed, responded to, etc.
  const outreachTrend = months.map(({ key, label }) => {
    const inMonth = (ts) => monthKey(ts) === key;
    const coldEmails = leads.filter((l) => l.emails?.[0]?.sent && monthKey(l.emails[0].dateSent) === key).length;
    const responded = leads.filter((l) => hadStageEvent(l, "responded", inMonth)).length;
    const won = leads.filter((l) => hadStageEvent(l, "won", inMonth)).length;
    const lost = leads.filter((l) => hadStageEvent(l, "lost", inMonth)).length;
    const noResponse = leads.filter((l) => hadStageEvent(l, "no_response", inMonth)).length;
    return { label, "Cold Emails": coldEmails, Responded: responded, Won: won, Lost: lost, "No Response": noResponse };
  });

  // Four grouped cards replace the old 17 separate tiles. Related figures are small icon chips.
  const activityCards = [
    {
      title: "Projects", gradient: GRADIENTS.sky, iconColor: "#2B9BE0", icon: "folder", value: stats.activeProjectsCount, label: "active", onClick: onGoToProjects,
      chips: [
        { icon: "check", label: "completed", value: stats.projectsCompleted },
        { icon: "film", label: "shots", value: stats.totalShots },
        { icon: "calendar", label: "due in 7d", value: stats.nearDeadline.length, tone: stats.nearDeadline.length ? "warn" : undefined, dim: !stats.nearDeadline.length },
        ...(stats.overdueProjects.length ? [{ icon: "alert", label: "overdue", value: stats.overdueProjects.length, tone: "bad" }] : []),
      ],
    },
    {
      title: "Leads", gradient: GRADIENTS.mint, iconColor: "#1FB886", icon: "target", spark: outreachTrend.map((m) => m["Cold Emails"]), value: stats.activeLeadsCount, label: "active", onClick: () => onGoToLeads(),
      chips: [
        { icon: "check", label: "won", value: stats.dealsWon, tone: "good", onClick: () => onGoToLeads({ status: "won" }) },
        { icon: "x", label: "lost", value: stats.dealsLost, tone: "bad", onClick: () => onGoToLeads({ status: "lost" }) },
        ...(stats.aiGeneratedLeadsCount ? [{ icon: "target", label: "AI generated", value: stats.aiGeneratedLeadsCount, onClick: () => onGoToLeads({ source: "ai" }) }] : []),
      ],
    },
    {
      title: "Finance", gradient: GRADIENTS.violet, iconColor: "#6A47F2", icon: "trend", spark: v3Tile ? undefined : fin.summary?.series?.map((m) => m.revenue), value: v3Tile ? v3Tile.value : money(fin.summary?.revenueMonth ?? 0), label: "revenue this month", delta: v3Tile ? null : finDelta,
      onClick: onGoToFinance,
      chips: [
        { icon: "invoice", label: v3Tile ? "outstanding" : `outstanding${fin.summary ? ` (${fin.summary.receivableCount})` : ""}`, value: v3Tile ? v3Tile.outstanding : fin.summary ? money(fin.summary.receivableBase) : "...", tone: "warn" },
        ...(v3Failed ? [{ icon: "invoice", label: "Finance V3 could not be loaded. These are the older figures.", value: "!" }] : []),
        ...(v3Tile ? [{ icon: "users", label: "owed to animators", value: v3Tile.owedToAnimators }, { icon: "wallet", label: "safe to spend", value: v3Tile.safeToSpend }] : []),
        ...(!v3Tile && canAccessPayments(settings) ? [{ icon: "users", label: "owed to freelancers", value: payMoney(paySummary?.freelancerOwed), dim: isEmpty(paySummary?.freelancerOwed) }] : []),
      ],
    },
    ...(!canAccessPayments(settings) ? [] : [{
      title: "Payments", gradient: GRADIENTS.royal, iconColor: "#3B74F4", icon: "card", badge: "LIVE", value: payMoney(paySummary?.receivedGross), label: "received", onClick: onGoToPayments,
      chips: [
        { icon: "inbox", label: "today", value: payMoney(paySummary?.receivedToday), dim: isEmpty(paySummary?.receivedToday) },
        { icon: "percent", label: "fees", value: payMoney(paySummary?.fees), dim: isEmpty(paySummary?.fees) },
        { icon: "wallet", label: "net", value: payMoney(paySummary?.net), dim: isEmpty(paySummary?.net) },
        { icon: "clock", label: "pending", value: payMoney(paySummary?.pendingIncoming), dim: isEmpty(paySummary?.pendingIncoming) },
        { icon: "undo", label: "refunds", value: payMoney(paySummary?.refunds), dim: isEmpty(paySummary?.refunds) },
        { icon: "send", label: "payouts due", value: payMoney(paySummary?.approvedPayoutsAwaiting), dim: isEmpty(paySummary?.approvedPayoutsAwaiting) },
        { icon: "alert", label: "unreconciled", value: paySummary ? unrec : "...", tone: unrec ? "bad" : undefined, dim: !unrec },
      ],
    }]),
  ];

  const [wY, wM, wD] = todayInZone().split("-").map(Number);
  const weekDays = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(Date.UTC(wY, wM - 1, wD + i));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    return { key, dow: d.toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" }), day: d.getUTCDate() };
  });
  const weekRangeLabel = (() => {
    const fmt = (d) => new Date(d.key + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
    return `${fmt(weekDays[0])} \u2013 ${fmt(weekDays[6])}`;
  })();
  const deadlineMarks = {};
  for (const p of stats.nearDeadline) if (/^\d{4}-\d{2}-\d{2}$/.test(p.deadline || "")) deadlineMarks[p.deadline] = (deadlineMarks[p.deadline] || 0) + 1;
  const qualifiedRate = coldEmailsSentTotal > 0 ? Math.min(100, (qualifiedTotal / coldEmailsSentTotal) * 100) : 0;

  return (
    <div className="kf-dash-shell" style={styles.dashboardShell}>
      <div style={styles.dashboardTopStrip}>
        <DashboardGreeting user={user} displayName={settings.displayName} compact />
        {fin.data && <PrivacyToggle privacy={fin.privacy} onChange={fin.setPrivacy} compact />}
      </div>

      {(fin.error || payData.error) && (
        <div role="alert" style={{ ...styles.dashboardEmptyState, margin: "0 0 10px", color: "#F2A65A", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span>{fin.error ? "Finance figures couldn't load" : "Payments figures couldn't load"}, so some numbers below show "..." instead.</span>
          <ActionButton onClick={() => { if (fin.error) fin.reload(); if (payData.error) payData.reload?.(); }}>Retry</ActionButton>
        </div>
      )}
      <div className="kf-dash-body" style={styles.dashboardBody}>
      <div className="kf-dash-tasks">
        <TasksPanel
          getToday={todayInZone}
          leads={leads}
          projects={projects}
          shots={cards}
          suggestions={taskSuggestions}
          onOpenLead={onOpenLead}
          onOpenProject={onOpenProject}
          onOpenShot={onOpenShot}
          onOpenContact={onOpenContact}
        />
      </div>

      <div className="kf-dash-two">
        {/* Left: Activity + Analytics */}
        <div style={styles.dashboardCol}>
          <PanelTitle>Activity</PanelTitle>
          <div style={styles.dashboardGroupGrid}>
            {activityCards.map((g) => <ActivityCard key={g.title} {...g} />)}
          </div>

          <Panel style={{ marginTop: 6 }}>
            <PanelTitle
              right={
                <select
                  style={styles.dashboardPeriodSelect}
                  value={dashboardPeriod}
                  onChange={(e) => setDashboardPeriod(e.target.value)}
                >
                  {DASHBOARD_PERIOD_OPTIONS.map((opt) => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
                </select>
              }
            >
              Cold email analytics
            </PanelTitle>
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <ProgressRow label="Response rate" sub={`${respondedTotal} of ${coldEmailsSentTotal} sent`} value={`${responseRate.toFixed(1)}%`} pct={responseRate} color="#38B6FF" icon="inbox" />
              <ProgressRow label="Qualified" sub={`${qualifiedTotal} leads`} value={`${qualifiedRate.toFixed(1)}%`} pct={qualifiedRate} color="#8A6BFA" icon="target" />
              <ProgressRow label="Win rate" sub={`${wonTotal} won \u00b7 ${lostTotal} lost`} value={`${winRate.toFixed(1)}%`} pct={winRate} color="#34D8A0" icon="check" />
            </div>
            <div style={styles.dashboardTodayRow}>
              <span style={styles.dashboardTodayLabel}>Today</span>
              <span style={styles.dashboardKpiSub}>{newLeadsToday} new</span>
              <span style={styles.dashboardKpiSub}>{coldEmailsSentToday} sent</span>
              <span style={styles.dashboardKpiSub}>{respondedToday} replies</span>
              <span style={styles.dashboardKpiSub}>{noResponseTotal} no response</span>
            </div>
          </Panel>

          <Panel>
            <PanelTitle
              right={<span style={styles.dashboardCardHeaderHint}>{hiddenChannels.length > 0 ? `${hiddenChannels.length} channel${hiddenChannels.length === 1 ? "" : "s"} hidden` : "hover for detail"}</span>}
            >
              Pipeline
            </PanelTitle>
            <div style={styles.dashboardDonutRow}>
              <DonutBreakdown data={shotsByStage} emptyLabel="No shots" centerLabel="Shots" size={46} compact tiny />
              {legacyShotsByStage.length > 0 && (
                <DonutBreakdown data={legacyShotsByStage} emptyLabel="No legacy" centerLabel="Legacy" size={46} compact tiny />
              )}
              <DonutBreakdown data={leadsByActiveStage} emptyLabel="No outreach" centerLabel="Outreach" size={46} compact tiny />
              <DonutBreakdown data={leadsByChannel} emptyLabel={allChannelsHidden ? "Channels hidden" : "No channels"} centerLabel="Channels" size={46} compact tiny />
            </div>
          </Panel>

          <PanelTitle>Quick actions</PanelTitle>
          <Panel>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {[
                onNewProject && ["New project", onNewProject],
                onNewLead && ["New lead", onNewLead],
                onNewInvoice && ["New invoice", onNewInvoice],
                onNewExpense && ["Log expense", onNewExpense],
                onGoToIntelligence && ["Intelligence", onGoToIntelligence],
              ].filter(Boolean).map(([label, fn]) => (
                <button key={label} type="button" onClick={fn} style={{ border: "1px solid rgba(255,255,255,0.14)", background: "transparent", color: "inherit", cursor: "pointer", fontFamily: "inherit", fontSize: 12, fontWeight: 700, borderRadius: 8, padding: "7px 12px", whiteSpace: "nowrap" }}>{label === "Intelligence" ? "↗" : "+"} {label}</button>
              ))}
            </div>
          </Panel>
        </div>

        {/* Right: Calendar, Outreach trend, Needs attention */}
        <div style={styles.dashboardCol}>
<div className="kf-dash-clockcal" style={styles.dashboardCol}>
          <div id="kf-clock-slot" />
          <PanelTitle right={<span style={styles.dashboardCardHeaderHint}>{weekRangeLabel} {"\u00b7"} next 7 days</span>}>Calendar</PanelTitle>
          <Panel>
            <WeekStrip days={weekDays} marks={deadlineMarks} />
            <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
              {stats.overdueProjects.map((p) => (
                <div key={`od-${p.id}`} style={styles.dashboardDeadlineRow} onClick={() => onOpenProject(p.id)}>
                  <span style={styles.dashboardDeadlineName}>{p.name}</span>
                  {p.client && <span style={styles.dashboardKpiSub}>{p.client}</span>}
                  <span style={{ ...styles.dashboardDeadlineDate, color: "#FF8A8A" }}>Overdue {"\u00b7"} {/^\d{4}-\d{2}-\d{2}$/.test(p.deadline) ? new Date(p.deadline + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }) : p.deadline}</span>
                </div>
              ))}
              {stats.nearDeadline.length === 0 ? (
                <p style={{ ...styles.dashboardEmptyState, margin: 0 }}>Nothing due in the next 7 days.</p>
              ) : stats.nearDeadline.map((p) => (
                <div key={p.id} style={styles.dashboardDeadlineRow} onClick={() => onOpenProject(p.id)}>
                  <span style={styles.dashboardDeadlineName}>{p.name}</span>
                  {p.client && <span style={styles.dashboardKpiSub}>{p.client}</span>}
                  <span style={styles.dashboardDeadlineDate}>{/^\d{4}-\d{2}-\d{2}$/.test(p.deadline) ? new Date(p.deadline + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" }) : p.deadline}</span>
                </div>
              ))}
            </div>
          </Panel>
          </div>

          <PanelTitle right={<span style={styles.dashboardCardHeaderHint}>6 months</span>}>Outreach performance</PanelTitle>
          <Panel>
            <OutreachArea data={outreachTrend} />
            <div style={{ display: "flex", gap: 14, fontSize: 11.5, color: "#8b9a98", marginTop: 4 }}>
              <span><span style={{ color: "#38B6FF" }}>{"\u25CF"}</span> Cold emails</span>
              <span><span style={{ color: "#34D8A0" }}>{"\u25CF"}</span> Responded</span>
            </div>
          </Panel>

          <PanelTitle right={needsAttentionItems.length > 0 ? <span style={styles.dashboardCardHeaderHint}>{needsAttentionItems.length}</span> : null}>Needs attention</PanelTitle>
          <Panel style={{ gap: 8 }}>
            {needsAttentionItems.length === 0 ? (
              <p style={{ ...styles.dashboardEmptyState, margin: 0 }}>You're all caught up.</p>
            ) : needsAttentionItems.map((item) => (
              <div key={item.label} style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 10px", borderRadius: 16, background: "rgba(255,255,255,0.03)" }}>
                <span style={{ width: 34, height: 34, borderRadius: 12, background: "rgba(56,182,255,0.14)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  <KIcon name="bell" size={16} color="#38B6FF" />
                </span>
                <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: "#EDEAE3" }}>{item.label}</span>
                <ActionButton onClick={item.onClick}>View</ActionButton>
              </div>
            ))}
          </Panel>
        </div>
      </div>
      </div>

    </div>
  );
}

const TUTORIAL_STEPS = [
  {
    title: "Welcome to Kairil",
    body: "A production and client management system built for Studio Kairegi, from first contact with a client through delivery and payment. This quick walkthrough covers the pieces you'll use most.",
    targetTab: "dashboard",
  },
  {
    title: "Dashboard",
    body: "Your home base. Active projects, leads, revenue this month, and charts for shots by stage and revenue trend, all at a glance. Tap any tile to jump straight to that area.",
    targetTab: "dashboard",
  },
  {
    title: "Projects & shots",
    body: "Create a project and optionally generate a starting checklist of shots automatically. Drag shots across the pipeline as work progresses, each one tracks review status, revisions, and file versioning.",
    targetTab: "projects",
  },
  {
    title: "Leads (CRM)",
    body: "Track outreach through New, Cold Email Sent, Responded, Qualified, Proposal, and Negotiation. Mark a deal Won and Kairil pre-fills a new project from that lead, no retyping client details.",
    targetTab: "leads",
  },
  {
    title: "Invoicing & Finance",
    body: "Create invoices per project, generate a milestone split (two payments by default, more if needed) in one tap, and log expenses. Finance rolls everything up into USD automatically, even across projects billed in different currencies.",
    targetTab: "finance",
  },
  {
    title: "Client & freelancer links",
    body: "Every project can generate a read-only progress link for clients, no login needed. Every shot can generate a link for the assigned freelancer to view the brief, download files, and upload their work back.",
    targetTab: "projects",
  },
  {
    title: "Settings",
    body: "Set your studio name and logo, default currency, default milestone split, and where you land when you open the app. You can replay this tutorial any time from here.",
    targetTab: "settings",
  },
];

function ProUpgradePrompt({ feature, inline }) {
  const content = (
    <>
      <div style={styles.proLockIcon}>
        <LockIcon />
      </div>
      <p style={{ fontSize: 14, fontWeight: 600, color: paper, margin: 0 }}>{feature} is a Pro feature</p>
      <p style={{ ...styles.fieldHint, textAlign: "center", maxWidth: 320 }}>
        Kairil Pro unlocks this along with the rest of the studio toolkit.
      </p>
      <a href={PATREON_CHECKOUT_URL} target="_blank" rel="noreferrer" style={styles.newButton}>
        Upgrade with Patreon
      </a>
      <p style={{ ...styles.fieldHint, fontSize: 12 }}>
        Already subscribed? Connect Patreon in Settings to unlock it.
      </p>
    </>
  );
  if (inline) {
    return <div style={{ ...styles.proLockWrap, padding: "16px 0" }}>{content}</div>;
  }
  return <div style={styles.proLockWrap}>{content}</div>;
}

function SupportModal({ email, onSubmit, onCancel }) {
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  const handleSend = async () => {
    if (!message.trim()) return;
    setSending(true);
    setError("");
    try {
      await onSubmit(message.trim());
      setSent(true);
    } catch (e) {
      setError("Couldn't send that, please try again or email support@kairil.studiokairegi.com directly.");
    }
    setSending(false);
  };

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={styles.overlay} onClick={onCancel}>
      <div className="kf-modal" style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <span style={styles.modalTitle}>{sent ? "Message sent" : "Report a problem"}</span>
          <button style={styles.iconButton} onClick={onCancel}>
            <CloseIcon />
          </button>
        </div>

        {sent ? (
          <p style={{ fontSize: 14, lineHeight: 1.6, color: paper, margin: 0 }}>
            Thanks, that's been sent through. If it's urgent, you can also reach out directly at
            support@kairil.studiokairegi.com.
          </p>
        ) : (
          <>
            <p style={styles.fieldHint}>
              Tell us what happened, we'll see it against your account ({email}) along with which part of the
              app you were in.
            </p>
            <textarea
              style={styles.textarea}
              rows={5}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="What went wrong, or what would you like to see?"
              autoFocus
            />
            {error && <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{error}</p>}
          </>
        )}

        <div className="kf-modal-footer" style={styles.modalFooter}>
          <button style={styles.cancelButton} onClick={onCancel}>
            {sent ? "Close" : "Cancel"}
          </button>
          <div style={{ flex: 1 }} />
          {!sent && (
            <button style={styles.saveButton} onClick={handleSend} disabled={sending || !message.trim()}>
              {sending ? "Sending..." : "Send"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function TutorialModal({ onComplete, onStepChange }) {
  const [step, setStep] = useState(0);
  const isLast = step === TUTORIAL_STEPS.length - 1;
  const current = TUTORIAL_STEPS[step];

  useEffect(() => {
    onStepChange?.(current.targetTab);
  }, [step]);

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={styles.overlay}>
      <div className="kf-modal" style={{ ...styles.modal, maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <span style={styles.modalTitle}>{current.title}</span>
          <button style={styles.iconButton} onClick={onComplete}>
            <CloseIcon />
          </button>
        </div>

        <p style={{ fontSize: 14, lineHeight: 1.6, color: paper, margin: 0 }}>{current.body}</p>

        <div style={{ display: "flex", justifyContent: "center", gap: 6, marginTop: 4 }}>
          {TUTORIAL_STEPS.map((_, i) => (
            <span
              key={i}
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                background: i === step ? teal : border,
              }}
            />
          ))}
        </div>

        <div className="kf-modal-footer" style={styles.modalFooter}>
          {step > 0 ? (
            <button style={styles.cancelButton} onClick={() => setStep(step - 1)}>
              Back
            </button>
          ) : (
            <button style={styles.cancelButton} onClick={onComplete}>
              Skip
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button
            style={styles.saveButton}
            onClick={() => (isLast ? onComplete() : setStep(step + 1))}
          >
            {isLast ? "Get started" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}


const ACTIVITY_ICONS = {
  freelancer_upload: "\u2191",
  review_approved: "\u2713",
  review_revisions: "\u21bb",
  note: "\u2022",
};

function formatActivityTime(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function ActivityPanel({ entries, cards, onRefresh, onOpenActivity }) {
  const sorted = [...entries].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  return (
    <div className="kf-content-wrap" style={styles.invoicesWrap}>
      <button type="button" style={{ ...styles.cancelButton, alignSelf: "flex-start" }} onClick={onRefresh}>
        Refresh
      </button>
      {sorted.length === 0 ? (
        <p style={styles.fieldHint}>
          No activity yet. Freelancer uploads and review decisions will show up here with a timestamp.
        </p>
      ) : (
        <div style={styles.invoiceList}>
          {sorted.map((entry) => {
            const shot = cards.find((c) => String(c.id) === String(entry.shotId));
            return (
              <button type='button' key={entry.id} style={styles.invoiceCard} onClick={() => onOpenActivity(entry)}>
                <div style={styles.invoiceCardTop}>
                  <span style={styles.invoiceNumber}>
                    {ACTIVITY_ICONS[entry.type] || "\u2022"} {entry.message}
                  </span>
                </div>
                <div style={styles.invoiceAmountsRow}>
                  <span style={styles.fieldHint}>{formatActivityTime(entry.createdAt)}</span>
                  {shot && <span style={styles.fieldHint}>{shot.title}</span>}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function InvoicesPanel({
  project,
  projectCards,
  invoices,
  onNew,
  onEdit,
  onMarkPaid,
  onGeneratePaymentLink,
  onGenerateFollowup,
  onDownload,
  onOpenMilestones,
  currencySymbol,
  hasProAccess,
  fxRates,
}) {
  const cur = currencySymbol || "$";
  const refOf = useInvoiceRefs(invoices.map((i) => `${i.id}${i.status}`).join());
  if (!project) return null;
  const { totalBudget, amountPaid, outstanding } = projectBudgetSummary(project, projectCards, invoices, fxRates);
  // Whether a receipt/invoice has already been generated from a given
  // proforma/receipt, so the "Generate..." action only shows up once per
  // step - re-clicking it wouldn't lose anything (it just opens another
  // prefilled draft), but offering it after the fact reads as broken.
  const hasFollowup = (sourceId, targetType) =>
    invoices.some((other) => other.convertedFromId === sourceId && other.docType === targetType);

  return (
    <div className="kf-content-wrap" style={styles.invoicesWrap}>
      <div style={styles.budgetSummaryRow}>
        <div style={styles.budgetStat}>
          <span style={styles.label}>Total budget</span>
          <span style={styles.budgetStatValue}>{cur}{formatMoney(totalBudget)}</span>
          <span style={styles.fieldHint}>
            {project.budgetMode === "auto" ? "Calculated from shot rates" : "Manual"}
          </span>
        </div>
        <div style={styles.budgetStat}>
          <span style={styles.label}>Amount paid</span>
          <span style={{ ...styles.budgetStatValue, color: "#3DDC84" }}>{cur}{formatMoney(amountPaid)}</span>
        </div>
        <div style={styles.budgetStat}>
          <span style={styles.label}>Outstanding</span>
          <span style={{ ...styles.budgetStatValue, color: "#F2A65A" }}>{cur}{formatMoney(outstanding)}</span>
        </div>
      </div>

      {invoices.length === 0 ? (
        <div style={styles.projectsEmpty}>
          <div style={styles.projectsEmptyIcon}><InvoiceIcon /></div>
          <p style={styles.projectsEmptyText}>No invoices yet</p>
          <div style={{ display: "flex", gap: 10 }}>
            <button style={styles.newButton} onClick={onNew}>
              <PlusIcon />
              New invoice
            </button>
            {hasProAccess && (
              <button style={styles.cancelButton} onClick={onOpenMilestones}>
                Set up milestones
              </button>
            )}
          </div>
        </div>
      ) : (
        hasProAccess && (
          <button style={{ ...styles.cancelButton, alignSelf: "flex-start" }} onClick={onOpenMilestones}>
            Set up milestones
          </button>
        )
      )}

      {invoices.length > 0 && (
        <div style={styles.invoiceList}>
          {invoices.map((inv) => {
            const balance = parseMoney(inv.amount) - parseMoney(inv.amountPaid);
            const docType = inv.docType || "invoice";
            const docTypeLabel = DOC_TYPES.find((t) => t.id === docType)?.label || "Invoice";
            const hasLineItems = inv.amountMode === "items" && (inv.lineItems || []).length > 0;
            const summaryText =
              inv.description ||
              (hasLineItems
                ? `${inv.lineItems.length} line item${inv.lineItems.length === 1 ? "" : "s"}`
                : "");
            return (
              <div key={inv.id} className="kf-card" style={styles.invoiceCard} onClick={() => onEdit(inv)}>
                <div style={styles.invoiceCardTop}>
                  <span style={styles.invoiceNumber}>{refOf(inv)}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={styles.docTypeTag}>{docTypeLabel}</span>
                    {normalizeLang(inv.language) === "ja" && <span style={styles.docTypeTag} title="Sent to the client in Japanese">日本語</span>}
                    <span
                      style={{
                        ...styles.invoiceStatusTag,
                        color: inv.status === "paid" ? "#3DDC84" : "#F2A65A",
                        borderColor: inv.status === "paid" ? "#3DDC84" : "#F2A65A",
                      }}
                    >
                      {inv.status === "paid" ? "Paid" : "Unpaid"}
                    </span>
                  </div>
                </div>
                {summaryText && <div style={styles.cardMeta}>{summaryText}</div>}
                <div style={styles.invoiceAmountsRow}>
                  <span style={styles.fieldHint}>
                    Amount {inv.currency || cur}
                    {formatMoney(inv.amount)}
                  </span>
                  <span style={styles.fieldHint}>
                    Balance {inv.currency || cur}
                    {formatMoney(balance)}
                  </span>
                </div>
                <div style={styles.invoiceActionsRow}>
                  {inv.status !== "paid" && (
                    <button
                      style={styles.cancelButton}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!window.confirm(`Mark ${inv.invoiceNumber || "this document"} as fully paid today? This records the payment in your books.`)) return;
                        onMarkPaid(inv);
                      }}
                    >
                      Mark as paid
                    </button>
                  )}
                  {onGeneratePaymentLink && inv.status !== "paid" && ["invoice", "proforma"].includes(inv.docType || "invoice") && (
                    <button
                      style={styles.saveButton}
                      title="Create a secure live Paystack checkout link for this invoice"
                      onClick={(e) => {
                        e.stopPropagation();
                        onGeneratePaymentLink(inv);
                      }}
                    >
                      Pay Now
                    </button>
                  )}
                  {docType === "proforma" && !hasFollowup(inv.id, "receipt") && (
                    <button
                      style={styles.cancelButton}
                      onClick={(e) => {
                        e.stopPropagation();
                        onGenerateFollowup(inv, "receipt");
                      }}
                    >
                      Generate receipt
                    </button>
                  )}
                  {docType !== "invoice" && !hasFollowup(inv.id, "invoice") && (
                    <button
                      style={styles.cancelButton}
                      onClick={(e) => {
                        e.stopPropagation();
                        onGenerateFollowup(inv, "invoice");
                      }}
                    >
                      Generate invoice
                    </button>
                  )}
                  <button
                    style={{ ...styles.cancelButton, display: "flex", alignItems: "center", gap: 6 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDownload(inv);
                    }}
                  >
                    <DownloadIcon />
                    PDF
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ProjectEditor({ project, onCancel, onSave, onDelete, saveError = "", isNew, driveEmail, onCreateDriveFolders, hasProAccess, showProBadge = !hasProAccess, atProjectLimit, shotCount, invoiceCount, pipelineLibrary, onApplyPipeline, onApplyPipelinePreset, projectCards, onMigratePipeline, onUndoMigratePipeline }) {
  const [form, setForm] = useState(project);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const [linkCopied, setLinkCopied] = useState(false);
  const [creatingFolders, setCreatingFolders] = useState(false);
  const [driveError, setDriveError] = useState("");
  const [saving, setSaving] = useState(false);
  const saveLockRef = useRef(false);
  const [pipelineSaving, setPipelineSaving] = useState(false);
  const [pipelineError, setPipelineError] = useState("");
  const [customizingLegacy, setCustomizingLegacy] = useState(false);
  const [showMigrationDialog, setShowMigrationDialog] = useState(false);

  // The project's own pipeline for existing projects; for a brand-new
  // project (no project_stages rows yet) this is just what the picker
  // below builds live from form.pipelinePreset/pipelineStageKeys.
  const canonicalStages = (pipelineLibrary || [])
    .filter((s) => s.family === "canonical" && s.is_selectable)
    .sort((a, b) => a.default_order - b.default_order);
  const phaseOrder = ["pre_production", "production", "post_production"];
  const phaseLabels = {
    pre_production: "Pre-production",
    production: "Production",
    post_production: "Post-production",
  };
  const isLegacyProject = !isNew && (project.pipelinePreset === "legacy" || !project.pipelinePreset);
  const legacyPipeline = isLegacyProject ? buildPipeline(project.pipelineStages || []) : null;

  // Working selection for the enable/disable checkboxes. Scoped
  // correctly for whichever pipeline this project actually has — a
  // legacy project's working keys are legacy stage keys (e.g.
  // "character_design"); a canonical Custom project's are canonical ids
  // (e.g. "genga"). Mixing the two was a bug caught before this shipped:
  // a legacy project must never see canonical stage ids in its checkbox
  // state, and vice versa.
  const workingEnabledKeys = isLegacyProject
    ? form.pipelineStageKeys && form.pipelineStageKeys.length > 0
      ? form.pipelineStageKeys
      : legacyPipeline.enabled.map((r) => r.stageKey)
    : form.pipelinePreset === "custom"
      ? form.pipelineStageKeys && form.pipelineStageKeys.length > 0
        ? form.pipelineStageKeys
        : !isNew
          ? (project.pipelineStages || []).filter((s) => s.kind === "stage" && s.isEnabled).map((s) => s.stageKey)
          : []
      : canonicalStages.map((s) => s.id);

  const toggleStage = (stageKey) => {
    const next = workingEnabledKeys.includes(stageKey)
      ? workingEnabledKeys.filter((k) => k !== stageKey)
      : [...workingEnabledKeys, stageKey];
    setForm({ ...form, pipelineStageKeys: next });
  };

  const previewLabel = () => {
    if (form.pipelinePreset === "full") return `Full pipeline · ${canonicalStages.length} stages`;
    if (workingEnabledKeys.length === 0) return "No pipeline configured — select at least one stage";
    return canonicalStages
      .filter((s) => workingEnabledKeys.includes(s.id))
      .map((s) => s.name)
      .join(" → ");
  };

  // Only shown for an existing canonical project whose enabled set
  // differs from what's already saved — new projects apply their
  // pipeline at creation time (via handleSaveProject's create call),
  // and legacy projects use the separate "Customize legacy stages" flow
  // below instead.
  const savedEnabledKeys = !isNew
    ? (project.pipelineStages || []).filter((s) => s.kind === "stage" && s.isEnabled).map((s) => s.stageKey).sort()
    : null;
  const pipelineDirty =
    !isNew &&
    !isLegacyProject &&
    form.pipelinePreset === "custom" &&
    JSON.stringify([...workingEnabledKeys].sort()) !== JSON.stringify(savedEnabledKeys);
  const presetDirty = !isNew && !isLegacyProject && form.pipelinePreset !== project.pipelinePreset;

  const handleSavePipeline = async () => {
    setPipelineError("");
    setPipelineSaving(true);
    try {
      if (isLegacyProject) {
        // Legacy stage customization never changes pipeline_preset —
        // applyProjectPipeline only enables/disables within the project's
        // existing (legacy) family.
        await onApplyPipeline(project, workingEnabledKeys);
      } else if (form.pipelinePreset === "full") {
        await onApplyPipelinePreset(project, "full", canonicalStages.map((s) => s.id));
      } else {
        if (workingEnabledKeys.length === 0) {
          throw new Error("Select at least one stage.");
        }
        await onApplyPipelinePreset(project, "custom", workingEnabledKeys);
      }
      setForm((f) => ({ ...f, pipelineStageKeys: workingEnabledKeys }));
    } catch (e) {
      setPipelineError(e.message || "Couldn't save the pipeline.");
    }
    setPipelineSaving(false);
  };

  const shareUrl = form.shareToken
    ? `${window.location.origin}${window.location.pathname}?share=project&token=${form.shareToken}`
    : "";

  const handleCopyShareLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch (e) {
      window.prompt("Copy the client link:", shareUrl);
    }
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 1500);
  };

  const handleCreateFolders = async () => {
    // Guard against double-firing this request (e.g. a fast double-click)
    // client-side; the edge function itself now also checks for an
    // existing drive_folder_id server-side, which is the actual defense
    // against two tabs/requests racing to create folders for the same
    // project.
    if (creatingFolders) return;
    setDriveError("");
    setCreatingFolders(true);
    try {
      const result = await onCreateDriveFolders(form.id, form.name || "Untitled project");
      setForm({ ...form, ...result });
    } catch (err) {
      setDriveError(err.message || "Couldn't create Drive folders");
    }
    setCreatingFolders(false);
  };

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={styles.overlay} onClick={onCancel}>
      <div className="kf-modal" style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <span style={styles.modalTitle}>{isNew ? "New project" : "Edit project"}</span>
          <button style={styles.iconButton} onClick={onCancel}>
            <CloseIcon />
          </button>
        </div>

        {saveError && <div role="alert" style={{ margin: "0 0 10px", padding: "8px 12px", borderRadius: 8, background: "rgba(255,77,77,0.12)", border: "1px solid rgba(255,77,77,0.35)", color: "#FF9A9A", fontSize: 13 }}>{saveError}</div>}

        {isNew && atProjectLimit ? (
          <ProUpgradePrompt feature={`More than ${FREE_PROJECT_LIMIT} active projects`} />
        ) : (
          <>
        <div style={styles.field}>
          <label style={styles.label}>Project name</label>
          <input
            style={styles.input}
            value={form.name}
            onChange={set("name")}
            placeholder="e.g. Nightfall Trailer"
            autoFocus
          />
        </div>

        <div style={styles.field}>
          <ContactPicker
            label="Client"
            inputId="project-client"
            value={{ contactId: form.contactId || null, name: form.client || "" }}
            onChange={(selection) => setForm(applyContactSelection(form, selection))}
          />
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Billing address (optional)</label>
          <textarea
            style={{ ...styles.input, minHeight: 60, resize: "vertical" }}
            value={form.clientAddress || ""}
            onChange={set("clientAddress")}
            placeholder={"e.g. S\u00f3lt\u00fan 5, door 203,\nReykjav\u00edk 105, Iceland"}
          />
          <p style={styles.fieldHint}>Printed on this client's invoices, under "Bill to".</p>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Tax ID / VAT number (optional)</label>
          <input
            style={styles.input}
            value={form.clientTaxId || ""}
            onChange={set("clientTaxId")}
            placeholder="e.g. VAT/RSK no. 162704"
          />
        </div>

        {isNew && (
          <div style={styles.field}>
            <label style={styles.label}>Number of shots</label>
            <input
              style={styles.input}
              type="number"
              min="0"
              max="500"
              value={form.shotCount || ""}
              onChange={set("shotCount")}
              placeholder="e.g. 24"
            />
            <p style={styles.fieldHint}>
              Creates Cut 01, Cut 02... as a starting checklist. Leave blank to add shots one at a time later.
            </p>
          </div>
        )}

        <div style={styles.field}>
          <label style={styles.label}>Pipeline</label>

          {isLegacyProject ? (
            <>
              <p style={styles.fieldHint}>
                Legacy pipeline (frozen) —{" "}
                {legacyPipeline.rows
                  .filter((r) => r.kind === "stage")
                  .map((r) => r.name)
                  .join(" → ")}
                {" → Delivered"}
              </p>
              {!customizingLegacy ? (
                <div style={styles.reviewStatusRow}>
                  <button
                    type="button"
                    style={styles.addRevisionButton}
                    onClick={() => setCustomizingLegacy(true)}
                  >
                    Customize legacy stages
                  </button>
                  <button
                    type="button"
                    style={styles.addRevisionButton}
                    onClick={() => setShowMigrationDialog(true)}
                  >
                    Move to the new pipeline…
                  </button>
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                    {legacyPipeline.rows
                      .filter((r) => r.kind === "stage")
                      .map((r) => (
                        <label key={r.stageKey} style={styles.checkboxLabel}>
                          <input
                            type="checkbox"
                            checked={workingEnabledKeys.includes(r.stageKey)}
                            onChange={() => toggleStage(r.stageKey)}
                          />
                          {r.name}
                        </label>
                      ))}
                  </div>
                  {pipelineError && <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{pipelineError}</p>}
                  <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <button
                      type="button"
                      style={styles.addRevisionButton}
                      disabled={pipelineSaving}
                      onClick={handleSavePipeline}
                    >
                      {pipelineSaving ? "Saving…" : "Save pipeline changes"}
                    </button>
                    <button type="button" style={styles.addRevisionButton} onClick={() => setCustomizingLegacy(false)}>
                      Done
                    </button>
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <div style={styles.reviewStatusRow}>
                <button
                  type="button"
                  style={{
                    ...styles.reviewStatusButton,
                    borderColor: form.pipelinePreset === "full" ? teal : border,
                    color: form.pipelinePreset === "full" ? teal : textMuted,
                    background: form.pipelinePreset === "full" ? "rgba(47,191,166,0.1)" : "transparent",
                  }}
                  onClick={() => setForm({ ...form, pipelinePreset: "full" })}
                >
                  Full pipeline
                </button>
                <button
                  type="button"
                  style={{
                    ...styles.reviewStatusButton,
                    borderColor: form.pipelinePreset === "custom" ? teal : border,
                    color: form.pipelinePreset === "custom" ? teal : textMuted,
                    background: form.pipelinePreset === "custom" ? "rgba(47,191,166,0.1)" : "transparent",
                  }}
                  onClick={() => setForm({ ...form, pipelinePreset: "custom" })}
                >
                  Custom pipeline
                </button>
              </div>

              {form.pipelinePreset === "custom" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 8 }}>
                  {phaseOrder.map((phase) => {
                    const inPhase = canonicalStages.filter((s) => s.phase === phase);
                    if (inPhase.length === 0) return null;
                    return (
                      <div key={phase}>
                        <p style={{ ...styles.fieldHint, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 4 }}>
                          {phaseLabels[phase]}
                        </p>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
                          {inPhase.map((s) => (
                            <label key={s.id} style={styles.checkboxLabel}>
                              <input
                                type="checkbox"
                                checked={workingEnabledKeys.includes(s.id)}
                                onChange={() => toggleStage(s.id)}
                              />
                              {s.name}
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <p style={{ ...styles.fieldHint, marginTop: 8 }}>
                Pipeline: {previewLabel()}
                {form.pipelinePreset === "custom" && workingEnabledKeys.length > 0 && " → Delivered"}
              </p>

              {!isNew && (pipelineDirty || presetDirty) && (
                <>
                  {pipelineError && <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{pipelineError}</p>}
                  <button
                    type="button"
                    style={{ ...styles.addRevisionButton, marginTop: 4 }}
                    disabled={pipelineSaving || (form.pipelinePreset === "custom" && workingEnabledKeys.length === 0)}
                    onClick={handleSavePipeline}
                  >
                    {pipelineSaving ? "Saving…" : "Save pipeline changes"}
                  </button>
                </>
              )}
            </>
          )}
        </div>

        <div style={styles.field}>
          <label style={styles.label}>
            Client sharing <span style={styles.proBadge}>PRO</span>
          </label>
          {!hasProAccess ? (
            <ProUpgradePrompt feature="Client Portal" inline />
          ) : (
            <>
              <label style={styles.checkboxLabel}>
                <input
                  type="checkbox"
                  checked={!!form.shareEnabled}
                  onChange={(e) => setForm({ ...form, shareEnabled: e.target.checked })}
                />
                Share progress with client
              </label>
              {form.shareEnabled && (
                <>
                  <p style={styles.fieldHint}>
                    {isNew
                      ? "A link will be ready to copy right after you save."
                      : "Send this link to your client, no login needed on their end."}
                  </p>
                  {!isNew && shareUrl && (
                    <div style={styles.fileNameRow}>
                      <span style={{ ...styles.fieldHint, wordBreak: "break-all" }}>{shareUrl}</span>
                      <button type="button" style={styles.copyButton} onClick={handleCopyShareLink}>
                        <CopyIcon />
                        {linkCopied ? "Copied" : "Copy"}
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Google Drive</label>
          {!driveEmail ? (
            <p style={styles.fieldHint}>
              Connect Google Drive in Settings first, then come back here to create this project's folders.
            </p>
          ) : isNew ? (
            <p style={styles.fieldHint}>Save this project first, then folders can be created for it.</p>
          ) : form.driveFolderUrl ? (
            <a
              href={form.driveFolderUrl}
              target="_blank"
              rel="noreferrer"
              style={{ ...styles.fieldHint, color: teal }}
            >
              Open Drive folder
            </a>
          ) : (
            <button
              type="button"
              style={styles.addRevisionButton}
              onClick={handleCreateFolders}
              disabled={creatingFolders}
            >
              {creatingFolders ? "Creating..." : "Create Drive folders"}
            </button>
          )}
          {driveError && <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{driveError}</p>}
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Budget mode</label>
          <div style={styles.reviewStatusRow}>
            <button
              type="button"
              style={{
                ...styles.reviewStatusButton,
                borderColor: (form.budgetMode || "manual") === "manual" ? teal : border,
                color: (form.budgetMode || "manual") === "manual" ? teal : textMuted,
                background: (form.budgetMode || "manual") === "manual" ? "rgba(47,191,166,0.1)" : "transparent",
              }}
              onClick={() => setForm({ ...form, budgetMode: "manual" })}
            >
              Manual
            </button>
            <button
              type="button"
              style={{
                ...styles.reviewStatusButton,
                borderColor: form.budgetMode === "auto" ? teal : border,
                color: form.budgetMode === "auto" ? teal : textMuted,
                background: form.budgetMode === "auto" ? "rgba(47,191,166,0.1)" : "transparent",
              }}
              onClick={() => setForm({ ...form, budgetMode: "auto" })}
            >
              Auto from shot rates
            </button>
          </div>
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Budget</label>
            <input
              style={styles.input}
              value={form.budget || ""}
              onChange={set("budget")}
              placeholder="e.g. 2000"
              disabled={form.budgetMode === "auto"}
            />
            {form.budgetMode === "auto" && (
              <p style={styles.fieldHint}>Calculated automatically from each shot's rate.</p>
            )}
          </div>
          <div style={styles.field}>
            <label style={styles.label}>
              Currency {showProBadge && <span style={styles.proBadge}>PRO</span>}
            </label>
            {hasProAccess ? (
              <select style={styles.input} value={form.currency || "$"} onChange={set("currency")}>
                {CURRENCIES.map((c) => (
                  <option key={c.code} value={c.symbol}>
                    {c.label}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <p style={styles.fieldHint}>{form.currency || "$"} (studio default)</p>
                <p style={styles.fieldHint}>Multiple currencies are a Pro feature.</p>
              </>
            )}
          </div>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Deadline</label>
          <input
            type="date"
            style={styles.input}
            // A plain text field let this column accumulate values like "Aug 15",
            // "15/08", "next Friday" - impossible to sort or compare reliably.
            // A native date input always writes/reads ISO (YYYY-MM-DD), so every
            // deadline set from here on is consistent without needing a data
            // migration for existing rows: the column stays `text`, this just
            // standardizes what new values look like. An old free-text value
            // that isn't ISO-formatted shows the field as blank (the browser
            // can't parse it into the picker) rather than crashing, and the
            // hint below covers that case instead of the value silently
            // appearing to disappear.
            value={/^\d{4}-\d{2}-\d{2}$/.test(form.deadline || "") ? form.deadline : ""}
            onChange={set("deadline")}
          />
          {form.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(form.deadline) && (
            <p style={styles.fieldHint}>
              Currently set to "{form.deadline}" - pick a date above to replace it.
            </p>
          )}
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Priority</label>
          <select style={styles.input} value={form.priority || "normal"} onChange={set("priority")}>
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="rush">Rush</option>
          </select>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Notes</label>
          <textarea
            style={styles.textarea}
            value={form.notes}
            onChange={set("notes")}
            placeholder="Scope, deadlines, contract terms..."
            rows={3}
          />
        </div>

        <div className="kf-modal-footer" style={styles.modalFooter}>
          {!isNew && (
            <button
              style={styles.deleteButton}
              onClick={() => {
                // Deletion cascades into every shot, invoice, and activity
                // entry on this project (and trashes its Drive folder), so
                // an accidental click here is much more destructive than
                // most other deletes in the app - it needs a confirmation
                // that actually says what's about to be removed.
                const parts = [];
                if (shotCount > 0) parts.push(`${shotCount} shot${shotCount === 1 ? "" : "s"}`);
                if (invoiceCount > 0) parts.push(`${invoiceCount} invoice${invoiceCount === 1 ? "" : "s"}`);
                const detail = parts.length > 0 ? ` This will also delete ${parts.join(" and ")}.` : "";
                const driveNote = form.driveFolderId ? " Its Google Drive folder will be moved to trash." : "";
                if (
                  window.confirm(
                    `Delete "${form.name || "Untitled project"}"?${detail}${driveNote} This action cannot be undone.`
                  )
                ) {
                  onDelete(form.id);
                }
              }}
            >
              <TrashIcon />
              Delete
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button style={styles.cancelButton} onClick={onCancel}>
            Cancel
          </button>
          <button
            style={styles.saveButton}
            disabled={saving}
            onClick={async () => {
              if (saveLockRef.current) return;

              saveLockRef.current = true;
              setSaving(true);

              try {
                await onSave({
                  ...form,
                  name: form.name || "Untitled project",
                });
              } finally {
                saveLockRef.current = false;
                setSaving(false);
              }
            }}
          >
            {saving ? "Saving..." : "Save project"}
          </button>
        </div>
        </>
        )}
      </div>
      {showMigrationDialog && (
        <PipelineMigrationDialog
          project={project}
          projectCards={projectCards || []}
          pipelineLibrary={pipelineLibrary}
          onCancel={() => setShowMigrationDialog(false)}
          onMigrate={onMigratePipeline}
          onUndo={onUndoMigratePipeline}
          onDone={() => setShowMigrationDialog(false)}
        />
      )}
    </div>
  );
}

// The explicit legacy -> canonical migration workflow (design report v2
// §9.4, §10.2). Every number shown here — before/after completion, which
// cuts get credited with stages they never actually did — is computed
// with the exact same pipeline.js functions the rest of the app uses,
// client-side, against a HYPOTHETICAL target pipeline built from the
// picker's current choices. Nothing is written to the database until the
// user reviews this and clicks the final confirm button, which is the
// only thing that calls the migrate_project_pipeline RPC.
function PipelineMigrationDialog({ project, projectCards, pipelineLibrary, onCancel, onMigrate, onUndo, onDone }) {
  const canonicalStages = (pipelineLibrary || [])
    .filter((s) => s.family === "canonical" && s.is_selectable)
    .sort((a, b) => a.default_order - b.default_order);
  const phaseOrder = ["pre_production", "production", "post_production"];
  const phaseLabels = { pre_production: "Pre-production", production: "Production", post_production: "Post-production" };

  const [targetPreset, setTargetPreset] = useState("full");
  const [targetKeys, setTargetKeys] = useState(canonicalStages.map((s) => s.id));
  // Same-name matches are pre-filled and flagged for confirmation; every
  // other occupied legacy stage starts blank and required (final decision
  // D1, approved).
  const SAME_NAME_MATCHES = { layout: "layout", genga: "genga", douga: "douga", editing: "editing", compositing: "compositing" };
  const [mapping, setMapping] = useState(SAME_NAME_MATCHES);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [migrateError, setMigrateError] = useState("");
  const [result, setResult] = useState(null);
  const [undoing, setUndoing] = useState(false);
  const [undone, setUndone] = useState(false);
  const [undoError, setUndoError] = useState("");

  const legacyPipeline = buildPipeline(project.pipelineStages || []);
  // Legacy stages with at least one non-Delivered cut currently sitting
  // in them — only these need a mapping (design report v2 §9.4 step 2).
  const occupiedLegacyStages = legacyPipeline.rows.filter(
    (r) => r.kind === "stage" && projectCards.some((c) => c.stage === r.stageKey)
  );

  const effectiveTargetKeys = targetPreset === "full" ? canonicalStages.map((s) => s.id) : targetKeys;
  const toggleTargetKey = (key) => {
    setTargetKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };
  const setMappingFor = (legacyKey, canonicalKey) => setMapping((m) => ({ ...m, [legacyKey]: canonicalKey }));

  const allMapped = occupiedLegacyStages.every(
    (r) => mapping[r.stageKey] && effectiveTargetKeys.includes(mapping[r.stageKey])
  );
  const canConfirm = allMapped && effectiveTargetKeys.length > 0 && confirmed && !saving;

  // Hypothetical target pipeline, built the same way the seeding trigger
  // would build it, purely for the client-side preview below.
  const targetRows = canonicalStages
    .map((s) => ({
      stageKey: s.id,
      name: s.name,
      phase: s.phase,
      sortOrder: s.default_order,
      kind: "stage",
      isEnabled: effectiveTargetKeys.includes(s.id),
    }))
    .concat([{ stageKey: "delivered", name: "Delivered", phase: null, sortOrder: 1000, kind: "terminal", isEnabled: true }]);
  const targetPipeline = buildPipeline(targetRows);
  const mappedStageKeys = projectCards.map((c) => (c.stage === "delivered" ? "delivered" : mapping[c.stage] || c.stage));

  const before = pipelineProjectProgress(legacyPipeline, projectCards.map((c) => c.stage));
  const after = pipelineProjectProgress(targetPipeline, mappedStageKeys);

  // Canonical stages this migration would enable that have no same-named
  // legacy counterpart — i.e. stages the old system never tracked at all
  // (design report v2 §9.4 step 3 "tip").
  const untrackedCanonicalNames = canonicalStages
    .filter((s) => effectiveTargetKeys.includes(s.id) && !Object.values(SAME_NAME_MATCHES).includes(s.id))
    .map((s) => s.name);
  const creditedCutCount = mappedStageKeys.filter((k) => {
    const row = targetPipeline.byKey.get(k);
    if (!row || row.kind !== "stage") return false;
    return untrackedCanonicalNames.some((name) => {
      const untrackedRow = targetPipeline.rows.find((r) => r.name === name);
      return untrackedRow && untrackedRow.sortOrder < row.sortOrder;
    });
  }).length;

  const handleConfirm = async () => {
    setMigrateError("");
    setSaving(true);
    try {
      const r = await onMigrate(project, targetPreset, targetPreset === "custom" ? targetKeys : null, mapping);
      setResult(r);
    } catch (e) {
      setMigrateError(e.message || "Couldn't move this project to the new pipeline.");
    }
    setSaving(false);
  };

  const handleUndo = async () => {
    setUndoError("");
    setUndoing(true);
    try {
      await onUndo(project, result.migration_id);
      setUndone(true);
    } catch (e) {
      setUndoError(e.message || "Couldn't undo — the cuts may have moved since.");
    }
    setUndoing(false);
  };

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={{ ...styles.overlay, zIndex: 60 }} onClick={onCancel}>
      <div className="kf-modal" style={{ ...styles.modal, maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <span style={styles.modalTitle}>Move to the new pipeline</span>
          <button style={styles.iconButton} onClick={onCancel}>
            <CloseIcon />
          </button>
        </div>

        {result ? (
          <>
            <p style={styles.fieldHint}>
              {undone
                ? "Undone — this project is back on its legacy pipeline."
                : <>
                    Done. Completion {before.percent === null ? "—" : `${before.percent}%`} → {after.percent === null ? "—" : `${after.percent}%`}.
                    Delivered cuts ({before.delivered}) are unaffected.
                  </>}
            </p>
            {undoError && <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{undoError}</p>}
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              {!undone && (
                <button type="button" style={styles.addRevisionButton} onClick={handleUndo} disabled={undoing}>
                  {undoing ? "Undoing…" : "Undo"}
                </button>
              )}
              <button type="button" style={styles.addRevisionButton} onClick={onDone}>
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={styles.field}>
              <label style={styles.label}>Target pipeline</label>
              <div style={styles.reviewStatusRow}>
                <button
                  type="button"
                  style={{
                    ...styles.reviewStatusButton,
                    borderColor: targetPreset === "full" ? teal : border,
                    color: targetPreset === "full" ? teal : textMuted,
                    background: targetPreset === "full" ? "rgba(47,191,166,0.1)" : "transparent",
                  }}
                  onClick={() => setTargetPreset("full")}
                >
                  Full pipeline
                </button>
                <button
                  type="button"
                  style={{
                    ...styles.reviewStatusButton,
                    borderColor: targetPreset === "custom" ? teal : border,
                    color: targetPreset === "custom" ? teal : textMuted,
                    background: targetPreset === "custom" ? "rgba(47,191,166,0.1)" : "transparent",
                  }}
                  onClick={() => setTargetPreset("custom")}
                >
                  Custom pipeline
                </button>
              </div>
              {targetPreset === "custom" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                  {phaseOrder.map((phase) => {
                    const inPhase = canonicalStages.filter((s) => s.phase === phase);
                    if (inPhase.length === 0) return null;
                    return (
                      <div key={phase}>
                        <p style={{ ...styles.fieldHint, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 4 }}>
                          {phaseLabels[phase]}
                        </p>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
                          {inPhase.map((s) => (
                            <label key={s.id} style={styles.checkboxLabel}>
                              <input type="checkbox" checked={targetKeys.includes(s.id)} onChange={() => toggleTargetKey(s.id)} />
                              {s.name}
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {occupiedLegacyStages.length > 0 && (
              <div style={styles.field}>
                <label style={styles.label}>Map occupied legacy stages</label>
                <p style={styles.fieldHint}>
                  Every stage below currently holds at least one cut. Choose where each one moves to.
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
                  {occupiedLegacyStages.map((r) => (
                    <div key={r.stageKey} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 13, minWidth: 150 }}>{r.name}</span>
                      <span style={{ color: textMuted, fontSize: 13 }}>→</span>
                      <select
                        style={{ ...styles.input, flex: 1 }}
                        value={mapping[r.stageKey] || ""}
                        onChange={(e) => setMappingFor(r.stageKey, e.target.value)}
                      >
                        <option value="">Select a stage…</option>
                        {canonicalStages
                          .filter((s) => effectiveTargetKeys.includes(s.id))
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                      </select>
                      {SAME_NAME_MATCHES[r.stageKey] === mapping[r.stageKey] && (
                        <span style={{ ...styles.fieldHint, whiteSpace: "nowrap" }}>same name — confirm</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={styles.field}>
              <label style={styles.label}>Impact</label>
              <p style={{ fontSize: 14 }}>
                Before (legacy): <strong>{before.percent === null ? "—" : `${before.percent}%`}</strong>
                {"  →  "}
                After ({targetPreset === "full" ? "Full" : "Custom"}):{" "}
                <strong>{after.percent === null ? "—" : `${after.percent}%`}</strong>
              </p>
              <p style={styles.fieldHint}>
                Delivered cuts: {before.delivered} → {after.delivered} (unaffected)
              </p>
              {untrackedCanonicalNames.length > 0 && creditedCutCount > 0 && (
                <p style={{ ...styles.fieldHint, marginTop: 6 }}>
                  {creditedCutCount} cut{creditedCutCount === 1 ? "" : "s"} will be counted as having passed stage
                  {untrackedCanonicalNames.length === 1 ? "" : "s"} the old system never tracked (
                  {untrackedCanonicalNames.join(", ")}). No work is being recorded for {untrackedCanonicalNames.length === 1 ? "it" : "them"} —
                  only the stage count changed. If that's not what you want, choose Custom and enable only the stages this project actually uses.
                </p>
              )}
            </div>

            {migrateError && <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{migrateError}</p>}

            <label style={styles.checkboxLabel}>
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              I've reviewed the mapping and understand the effect on progress
            </label>

            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button type="button" style={styles.addRevisionButton} onClick={onCancel} disabled={saving}>
                Cancel
              </button>
              <button
                type="button"
                style={{ ...styles.addRevisionButton, opacity: canConfirm ? 1 : 0.5, cursor: canConfirm ? "pointer" : "not-allowed" }}
                disabled={!canConfirm}
                onClick={handleConfirm}
              >
                {saving ? "Moving…" : "Move to new pipeline"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function LeadEditor({
  lead,
  onCancel,
  onSave,
  onDelete,
  onMarkWon,
  onMarkLost,
  onArchive,
  onRestore,
  isNew,
  leadChannels = [],
  onAddChannel,
  leads = [],
  followupSchedule = DEFAULT_FOLLOWUP_SCHEDULE,
  autoNoResponse = true,
  saveError = "",
  liveStage = undefined,
  loadServerTimeline = undefined,
  onOpenEmail = undefined,
  composeBlockReason = undefined,
  onComposeEmail = undefined,
  timelineRefreshKey = 0,
}) {
  const [composeHint, setComposeHint] = useState("");
  const [form, setForm] = useState(() => ({ ...lead, emails: normalizeEmails(lead.emails, followupSchedule.length) }));
  const [isEditing, setIsEditing] = useState(isNew);
  // Quick-pick reason list shown by the "Mark lost" button specifically.
  // Separate from the inline "Outcome reason" picker below (which handles
  // every terminal stage, including ones reached via the Status grid
  // rather than this button).
  const [showLostReasons, setShowLostReasons] = useState(false);
  const [addingChannel, setAddingChannel] = useState(false);
  const [newChannelName, setNewChannelName] = useState("");
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [quickFollowupDate, setQuickFollowupDate] = useState(() => todayInZone());
  const [confirmingDuplicate, setConfirmingDuplicate] = useState(false);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  // Emails are written to the lead's timeline by the database (sent and received). While the lead is open, re-read it every 30 s so a reply
  // that arrives now appears without closing the card. Read-only; the merged entries are display-only and never copied into `form`.
  const [serverLog, setServerLog] = useState([]);
  useEffect(() => {
    if (isNew || !lead.id || !loadServerTimeline) return undefined;
    let alive = true;
    const pull = async () => { try { const log = await loadServerTimeline(lead.id); if (alive) setServerLog(log); } catch { /* keep what is shown */ } };
    pull();
    const timer = setInterval(pull, 30000);
    return () => { alive = false; clearInterval(timer); };
  }, [lead.id, isNew, timelineRefreshKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const timelineEntries = sortEmailTimelineForDisplay(mergeEmailTimeline(form.activityLog, serverLog));

  // The lead was dragged to another column while this editor was open: follow it, unless the person
  // already chose a different stage here, so saving never puts the old stage back.
  const baseStageRef = useRef(lead.stage);
  useEffect(() => {
    if (!liveStage || liveStage === baseStageRef.current) return;
    setForm((f) => (f.stage === baseStageRef.current ? { ...f, stage: liveStage } : f));
    baseStageRef.current = liveStage;
  }, [liveStage]);

  const handleCopyEmail = () => {
    if (!form.email) return;
    navigator.clipboard?.writeText(form.email).then(() => {
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 1500);
    });
  };

  const handleCancelEdit = () => {
    if (isNew) {
      onCancel();
      return;
    }
    setForm(lead);
    setIsEditing(false);
    setShowLostReasons(false);
    setConfirmingDuplicate(false);
  };

  const duplicates = useMemo(
    () => findPossibleDuplicates(form, leads, form.id),
    // Re-check whenever the fields that matter for matching change.
    [form.companyName, form.email, form.website, form.contactPerson, leads, form.id]
  );
  const blockingDuplicates = duplicates.filter((d) => d.confidence !== "medium");
  const softDuplicates = duplicates.filter((d) => d.confidence === "medium");

  const attemptSave = () => {
    if (!confirmingDuplicate && blockingDuplicates.length > 0) {
      setConfirmingDuplicate(true);
      return;
    }
    setConfirmingDuplicate(false);
    onSave({ ...form, companyName: form.companyName || "Untitled lead" });
  };

  const followupStatus = computeFollowupStatus(form, followupSchedule);
  const isTerminal = isLeadStageTerminal(form.stage);

  const handleAddChannelSubmit = () => {
    const trimmed = newChannelName.trim();
    if (!trimmed) {
      setAddingChannel(false);
      return;
    }
    onAddChannel && onAddChannel(trimmed);
    setForm({ ...form, channel: trimmed });
    setNewChannelName("");
    setAddingChannel(false);
  };

  const updateEmail = (index, patch) => {
    let justSent = false;
    const nextEmails = form.emails.map((em, i) => {
      if (i !== index) return em;
      const updated = { ...em, ...patch };
      if (patch.sent === true && !em.sent) {
        updated.dateSent = todayInZone();
        justSent = true;
      }
      if (patch.sent === false) {
        updated.dateSent = null;
      }
      return updated;
    });

    // Automation: sending the initial email moves a lead out of the pool,
    // and sending the final follow-up assumes no reply yet, so it moves to
    // No Response. Either can always be corrected manually afterward.
    let nextStage = form.stage;
    if (index === 0 && patch.sent === true && form.stage === "pool") {
      nextStage = "cold_email";
    }
    if (sendingTriggersNoResponse({ index, sent: patch.sent === true, stage: form.stage, emails: nextEmails, schedule: followupSchedule, autoNoResponse })) {
      nextStage = "no_response";
    }
    setForm({
      ...form,
      emails: nextEmails,
      stage: nextStage,
      lastContactedAt: justSent ? new Date().toISOString() : form.lastContactedAt,
    });
  };

  const showNegotiation = !["pool", "cold_email"].includes(form.stage);
  const priorityMeta = LEAD_PRIORITIES.find((p) => p.id === form.priority) || LEAD_PRIORITIES[1];
  const stageMeta = ALL_LEAD_STAGES.find((s) => s.id === form.stage);

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={styles.overlay} onClick={onCancel}>
      <div className="kf-modal" style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <span style={styles.modalTitle}>
            {isNew ? "New lead" : isEditing ? "Edit lead" : form.companyName || "Untitled lead"}
            {!isNew && isAiGeneratedLead(form) && <AiGeneratedBadge />}
          </span>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {!isNew && !isEditing && (
              <button type="button" style={styles.copyButton} onClick={() => setIsEditing(true)}>
                <EditIcon />
                Edit
              </button>
            )}
            <button style={styles.iconButton} onClick={onCancel}>
              <CloseIcon />
            </button>
          </div>
        </div>

        {form.archivedAt && (
          <div style={styles.archivedBanner}>
            Archived {formatShortDate(form.archivedAt)}.
            <button type="button" style={styles.linkButton} onClick={() => onRestore(form)}>
              Restore lead
            </button>
          </div>
        )}

        {saveError && <div role="alert" style={{ margin: "0 0 10px", padding: "8px 12px", borderRadius: 8, background: "rgba(255,77,77,0.12)", border: "1px solid rgba(255,77,77,0.35)", color: "#FF9A9A", fontSize: 13 }}>{saveError}</div>}

        {!isEditing ? (
          <>
            <div style={styles.badgeRow}>
              <span style={styles.cardTag}>
                <PriorityMark meta={priorityMeta} />{priorityMeta.label}
              </span>
              <span style={styles.cardTag}>{stageMeta ? stageMeta.label : form.stage}</span>
              <span style={styles.cardTag}>via {form.contactedVia || DEFAULT_CONTACT_CHANNEL}</span>
              {form.channel && <span style={styles.cardTag}>{form.channel}</span>}
              {form.needsFollowup && <span style={{ ...styles.cardTag, color: followupTagColor(form) }}>Needs follow-up{form.followupDate ? ` \u00b7 ${formatShortDate(form.followupDate)}` : ""}</span>}
            </div>

            <div className="kf-field-row" style={styles.fieldRow}>
              <div style={styles.field}>
                <label style={styles.label}>Contact</label>
                <p style={styles.readOnlyValue}>{form.contactPerson || "\u2014"}</p>
              </div>
              <div style={styles.field}>
                <label style={styles.label}>Email</label>
                <p style={styles.readOnlyValue}>
                  {form.email || "\u2014"}
                  {form.email && (
                    <button type="button" style={styles.copyIconButton} onClick={handleCopyEmail} title="Copy email">
                      <CopyIcon />
                    </button>
                  )}
                  {form.email && !isNew && onComposeEmail && (
                    <span className="chat-root chat-theme-dark" style={{ display: "inline-flex", marginLeft: 8, verticalAlign: "middle" }}>
                      <button
                        type="button"
                        className="chat-icon-btn solid sm"
                        style={composeBlockReason ? { opacity: 0.4, cursor: "not-allowed", filter: "grayscale(1)" } : undefined}
                        title={composeBlockReason || "Compose an email to this lead"}
                        aria-label={composeBlockReason ? `Email unavailable: ${composeBlockReason}` : "Compose email to this lead"}
                        aria-disabled={composeBlockReason ? "true" : undefined}
                        onClick={() => { if (composeBlockReason) { setComposeHint("shown"); return; } onComposeEmail(); }}
                      >
                        <IconNewChat size={16} />
                      </button>
                    </span>
                  )}
                  {copiedEmail && <span style={styles.copiedTag}>Copied</span>}
                </p>
                {composeHint && composeBlockReason && <p style={{ ...styles.copiedTag, color: textMuted, margin: "4px 0 0" }}>{composeBlockReason}</p>}
              </div>
            </div>

            <div className="kf-field-row" style={styles.fieldRow}>
              <div style={styles.field}>
                <label style={styles.label}>Website</label>
                <p style={styles.readOnlyValue}>{form.website || "\u2014"}</p>
              </div>
              <div style={styles.field}>
                <label style={styles.label}>Country</label>
                <p style={styles.readOnlyValue}>{form.country || "\u2014"}</p>
              </div>
            </div>

            {(form.billingAddress || form.taxId) && (
              <div className="kf-field-row" style={styles.fieldRow}>
                <div style={styles.field}>
                  <label style={styles.label}>Billing address</label>
                  <p style={styles.readOnlyValue}>{form.billingAddress || "\u2014"}</p>
                </div>
                <div style={styles.field}>
                  <label style={styles.label}>Tax ID / VAT number</label>
                  <p style={styles.readOnlyValue}>{form.taxId || "\u2014"}</p>
                </div>
              </div>
            )}

            {form.notes && (
              <div style={styles.field}>
                <label style={styles.label}>Client notes</label>
                <p style={styles.readOnlyValue}>{form.notes}</p>
              </div>
            )}

            <div style={styles.fieldDivider}>Follow-up</div>
            <p style={styles.readOnlyValue}>
              {followupStatus.dueLabel || followupStatus.nextActionLabel || "Outreach complete"}
              {followupStatus.lastContactedLabel && ` \u00b7 Last contacted: ${followupStatus.lastContactedLabel}`}
            </p>
            {!isTerminal && !form.needsFollowup && (
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 4 }}>
                <input
                  type="date"
                  style={{ ...styles.input, width: 160 }}
                  value={quickFollowupDate}
                  min={todayInZone()}
                  onChange={(e) => setQuickFollowupDate(e.target.value)}
                  aria-label="Follow-up date"
                />
                <button
                  type="button"
                  style={styles.copyButton}
                  disabled={!quickFollowupDate}
                  onClick={() => onSave({ ...form, needsFollowup: true, followupDate: quickFollowupDate })}
                >
                  Needs follow-up
                </button>
              </div>
            )}
            {form.needsFollowup && (
              <p style={{ ...styles.fieldHint, color: followupTagColor(form) }}>
                {form.followupDate ? `Follow up on ${formatShortDate(form.followupDate)}. Use Edit to change the date.` : "Follow-up flagged. Use Edit to set a date."}
              </p>
            )}

            {stageTakesOutcomeReason(form.stage) && form.outcomeReason && (
              <p style={styles.fieldHint}>Reason: {form.outcomeReason}</p>
            )}
            {form.linkedProjectId && <p style={styles.fieldHint}>Linked to an active project.</p>}

            {isTerminal && !form.archivedAt && (
              <button type="button" style={{ ...styles.copyButton, marginTop: 8 }} onClick={() => onArchive(form)}>
                Archive lead
              </button>
            )}

            <div style={styles.fieldDivider}>Activity</div>
            <div style={styles.timeline}>
              {timelineEntries.length === 0 && (
                <p style={styles.fieldHint}>No activity recorded yet.</p>
              )}
              {[...timelineEntries]
                .reverse()
                .map((entry, i) => (
                  <div key={i} style={styles.timelineItem}>
                    <span style={styles.timelineDate}>{formatShortDate(entry.ts)}</span>
                    {EMAIL_TIMELINE_TYPES.includes(entry.type) && entry.emailMessageId && <span style={styles.cardTag} title="From the KairFlow Inbox">{entry.type === "email_received" ? "Reply" : "Email"}</span>}
                    <span>{entry.note}</span>
                    {onOpenEmail && EMAIL_TIMELINE_TYPES.includes(entry.type) && entry.emailMessageId && (
                      <button type="button" style={styles.cardCompose} onClick={() => onOpenEmail(entry)}>Open email</button>
                    )}
                  </div>
                ))}
            </div>

            <div className="kf-modal-footer" style={styles.modalFooter}>
              {!isNew && (
                <button style={styles.deleteButton} onClick={() => onDelete(form.id)}>
                  <TrashIcon />
                  Delete
                </button>
              )}
              <div style={{ flex: 1 }} />
              <button style={styles.cancelButton} onClick={onCancel}>
                Close
              </button>
              <button style={styles.saveButton} onClick={() => setIsEditing(true)}>
                Edit
              </button>
            </div>
          </>
        ) : (
          <>
            {softDuplicates.length > 0 && !confirmingDuplicate && (
              <div style={styles.duplicateBanner}>
                Possible existing lead: <strong>{softDuplicates[0].lead.companyName}</strong>
                {softDuplicates[0].lead.email ? ` \u00b7 ${softDuplicates[0].lead.email}` : ""}
                {" \u00b7 "}
                {ALL_LEAD_STAGES.find((s) => s.id === softDuplicates[0].lead.stage)?.label || softDuplicates[0].lead.stage}
              </div>
            )}

            <div style={styles.field}>
              <label style={styles.label}>Company name</label>
              <input
                style={styles.input}
                value={form.companyName}
                onChange={set("companyName")}
                placeholder="e.g. Nightfall Games"
                autoFocus
              />
            </div>

            <div className="kf-field-row" style={styles.fieldRow}>
              <div style={styles.field}>
                <label style={styles.label}>Contact person</label>
                <input
                  style={styles.input}
                  value={form.contactPerson}
                  onChange={set("contactPerson")}
                  placeholder="e.g. Jamie Fox"
                />
              </div>
              <div style={styles.field}>
                <label style={styles.label}>Email</label>
                <div style={{ ...styles.fileNameRow, gap: 6 }}>
                  <input
                    style={{ ...styles.input, flex: 1, minWidth: 0 }}
                    value={form.email}
                    onChange={set("email")}
                    placeholder="jamie@studio.com"
                  />
                  {form.email && (
                    <button type="button" style={styles.copyIconButton} onClick={handleCopyEmail} title="Copy email">
                      <CopyIcon />
                    </button>
                  )}
                  {copiedEmail && <span style={styles.copiedTag}>Copied</span>}
                </div>
              </div>
            </div>

            <div className="kf-field-row" style={styles.fieldRow}>
              <div style={styles.field}>
                <label style={styles.label}>Website</label>
                <input
                  style={styles.input}
                  value={form.website}
                  onChange={set("website")}
                  placeholder="nightfallgames.com"
                />
              </div>
              <div style={styles.field}>
                <label style={styles.label}>Country</label>
                <input
                  style={styles.input}
                  value={form.country}
                  onChange={set("country")}
                  placeholder="e.g. United States"
                />
              </div>
            </div>

            <div style={styles.field}>
              <label style={styles.label}>Billing address (optional)</label>
              <textarea
                style={{ ...styles.input, minHeight: 60, resize: "vertical" }}
                value={form.billingAddress || ""}
                onChange={set("billingAddress")}
                placeholder="For invoices, if you have it yet"
              />
            </div>

            <div style={styles.field}>
              <label style={styles.label}>Tax ID / VAT number (optional)</label>
              <input
                style={styles.input}
                value={form.taxId || ""}
                onChange={set("taxId")}
              />
              <p style={styles.fieldHint}>
                Carried over automatically when this lead is marked Won and becomes a project.
              </p>
            </div>

            <div style={styles.field}>
              <label style={styles.label}>Client notes</label>
              <textarea
                style={styles.textarea}
                value={form.notes}
                onChange={set("notes")}
                placeholder="What they do, style, references, budget signals, source of lead..."
                rows={3}
              />
            </div>

            <div className="kf-field-row" style={styles.fieldRow}>
              <div style={styles.field}>
                <label style={styles.label}>Priority</label>
                <div style={styles.lostReasonGrid}>
                  {LEAD_PRIORITIES.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      style={{
                        ...styles.reviewStatusButton,
                        borderColor: form.priority === p.id ? teal : border,
                        color: form.priority === p.id ? tealLight : textMuted,
                        background: form.priority === p.id ? "rgba(47,191,166,0.1)" : "transparent",
                      }}
                      onClick={() => setForm({ ...form, priority: p.id })}
                    >
                      <PriorityMark meta={p} tight />{p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div style={styles.field}>
                <label style={styles.label}>Follow-up</label>
                <button
                  type="button"
                  style={{
                    ...styles.reviewStatusButton,
                    borderColor: form.needsFollowup ? teal : border,
                    color: form.needsFollowup ? tealLight : textMuted,
                    background: form.needsFollowup ? "rgba(47,191,166,0.1)" : "transparent",
                  }}
                  onClick={() =>
                    setForm(form.needsFollowup
                      ? { ...form, needsFollowup: false, followupDate: "" }
                      : { ...form, needsFollowup: true, followupDate: form.followupDate || todayInZone() })
                  }
                >
                  Needs follow-up
                </button>
                {form.needsFollowup && (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
                    <span style={styles.fieldHint}>Follow up on</span>
                    <input
                      type="date"
                      style={{ ...styles.input, width: 160 }}
                      value={form.followupDate || ""}
                      onChange={(e) => setForm({ ...form, followupDate: e.target.value })}
                      aria-label="Follow-up date"
                    />
                  </div>
                )}
              </div>
            </div>

            <div style={styles.field}>
              <label style={styles.label}>Status</label>
              <div style={styles.lostReasonGrid}>
                {ALL_LEAD_STAGES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    style={{
                      ...styles.reviewStatusButton,
                      borderColor: form.stage === s.id ? teal : border,
                      color: form.stage === s.id ? tealLight : textMuted,
                      background: form.stage === s.id ? "rgba(47,191,166,0.1)" : "transparent",
                    }}
                    onClick={() => setForm({ ...form, stage: s.id })}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
              <p style={styles.fieldHint}>
                No Response and Lost are tracked separately: one means they went quiet, the other means they said no.
              </p>
            </div>

            {stageTakesOutcomeReason(form.stage) && (
              <div style={styles.field}>
                <label style={styles.label}>Reason</label>
                <div style={styles.lostReasonGrid}>
                  {outcomeReasonsForStage(form.stage, form.outcomeReason).map((reason) => (
                    <button
                      key={reason}
                      type="button"
                      style={{
                        ...styles.reviewStatusButton,
                        borderColor: form.outcomeReason === reason ? teal : border,
                        color: form.outcomeReason === reason ? tealLight : textMuted,
                        background: form.outcomeReason === reason ? "rgba(47,191,166,0.1)" : "transparent",
                      }}
                      onClick={() =>
                        setForm({ ...form, outcomeReason: form.outcomeReason === reason ? "" : reason })
                      }
                    >
                      {reason}
                    </button>
                  ))}
                </div>
                <p style={styles.fieldHint}>
                  Why the lead ended up here - separate from the status itself, so "No budget" or "Not now" never
                  gets counted as a pipeline stage.
                </p>
              </div>
            )}

            <div style={styles.field}>
              <label style={styles.label}>Contacted via</label>
              <div style={styles.lostReasonGrid}>
                {CONTACT_CHANNELS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={(form.contactedVia || DEFAULT_CONTACT_CHANNEL) === c}
                    style={{
                      ...styles.reviewStatusButton,
                      borderColor: (form.contactedVia || DEFAULT_CONTACT_CHANNEL) === c ? teal : border,
                      color: (form.contactedVia || DEFAULT_CONTACT_CHANNEL) === c ? tealLight : textMuted,
                      background: (form.contactedVia || DEFAULT_CONTACT_CHANNEL) === c ? "rgba(47,191,166,0.1)" : "transparent",
                    }}
                    onClick={() => setForm({ ...form, contactedVia: c })}
                  >
                    {c}
                  </button>
                ))}
              </div>
              <p style={styles.fieldHint}>Where the conversation with this lead is happening. Email unless you choose otherwise.</p>
            </div>

            <div style={styles.field}>
              <label style={styles.label}>Lead source</label>
              <div style={styles.lostReasonGrid}>
                {leadChannels.map((channel) => (
                  <button
                    key={channel}
                    type="button"
                    style={{
                      ...styles.reviewStatusButton,
                      borderColor: form.channel === channel ? teal : border,
                      color: form.channel === channel ? tealLight : textMuted,
                      background: form.channel === channel ? "rgba(47,191,166,0.1)" : "transparent",
                    }}
                    onClick={() => setForm({ ...form, channel: form.channel === channel ? "" : channel })}
                  >
                    {channel}
                  </button>
                ))}
                {addingChannel ? (
                  <div style={{ ...styles.fileNameRow, gap: 6 }}>
                    <input
                      style={{ ...styles.input, maxWidth: 140, padding: "6px 10px" }}
                      autoFocus
                      value={newChannelName}
                      onChange={(e) => setNewChannelName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleAddChannelSubmit();
                        if (e.key === "Escape") {
                          setAddingChannel(false);
                          setNewChannelName("");
                        }
                      }}
                      placeholder="e.g. TikTok"
                    />
                    <button type="button" style={styles.copyButton} onClick={handleAddChannelSubmit}>
                      Add
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    style={{ ...styles.reviewStatusButton, borderColor: border, color: teal, borderStyle: "dashed" }}
                    onClick={() => setAddingChannel(true)}
                  >
                    <PlusIcon />
                    New channel
                  </button>
                )}
              </div>
              <p style={styles.fieldHint}>Where this lead came from. Add as many channels as you want to track.</p>
            </div>

            <div style={styles.fieldDivider}>Outreach</div>
            <p style={styles.fieldHint}>
              {followupStatus.dueLabel || followupStatus.nextActionLabel || "Outreach complete."}
              {followupStatus.lastContactedLabel && ` \u00b7 Last contacted: ${followupStatus.lastContactedLabel}`}
            </p>

            {form.emails.slice(0, visibleSlotCount(form.emails, followupSchedule)).map((em, i) => (
              <div key={i} style={styles.emailRow}>
                <div style={styles.emailRowHeader}>
                  <label style={styles.checkboxLabel}>
                    <input
                      type="checkbox"
                      checked={em.sent}
                      onChange={(e) => updateEmail(i, { sent: e.target.checked })}
                    />
                    {em.label}
                  </label>
                  {em.sent && em.dateSent && (
                    <span style={styles.fieldHint}>Sent {em.dateSent}</span>
                  )}
                  {!em.sent && i > 0 && (
                    <span style={styles.fieldHint}>Day {followupSchedule[i]?.dayOffset ?? "-"}</span>
                  )}
                </div>
                <textarea
                  style={styles.textarea}
                  value={em.message}
                  onChange={(e) => updateEmail(i, { message: e.target.value })}
                  placeholder={`${em.label} draft...`}
                  rows={2}
                />
              </div>
            ))}

            {showNegotiation && (
              <>
                <div style={styles.fieldDivider}>Negotiation</div>
                <div className="kf-field-row" style={styles.fieldRow}>
                  <div style={styles.field}>
                    <label style={styles.label}>Proposed budget</label>
                    <input
                      style={styles.input}
                      value={form.proposedBudget}
                      onChange={set("proposedBudget")}
                      placeholder="e.g. $2,500"
                    />
                  </div>
                  <div style={styles.field}>
                    <label style={styles.label}>Estimated deadline</label>
                    <input
                      style={styles.input}
                      value={form.estimatedDeadline}
                      onChange={set("estimatedDeadline")}
                      placeholder="e.g. Sept 1"
                    />
                  </div>
                </div>
                <div style={styles.field}>
                  <label style={styles.label}>Project notes</label>
                  <textarea
                    style={styles.textarea}
                    value={form.projectNotes}
                    onChange={set("projectNotes")}
                    placeholder="Scope discussed, expectations..."
                    rows={2}
                  />
                </div>
              </>
            )}

            {form.linkedProjectId && (
              <p style={styles.fieldHint}>Linked to an active project.</p>
            )}

            {showLostReasons && (
              <div style={styles.field}>
                <label style={styles.label}>Reason lost</label>
                <div style={styles.lostReasonGrid}>
                  {reasonsFor("lost", LOST_REASONS, "").map((reason) => (
                    <button
                      key={reason}
                      style={styles.lostReasonButton}
                      onClick={() => onMarkLost(form, reason)}
                    >
                      {reason}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {confirmingDuplicate && (
              <div style={styles.duplicateBannerHard}>
                <strong>\u26a0\ufe0f Possible duplicate lead</strong>
                <p style={{ margin: "4px 0" }}>This lead appears to already exist:</p>
                {blockingDuplicates.slice(0, 2).map((d) => (
                  <p key={d.lead.id} style={{ margin: "2px 0" }}>
                    {d.lead.companyName}
                    {d.lead.email ? ` \u00b7 ${d.lead.email}` : ""}
                    {" \u00b7 "}
                    {ALL_LEAD_STAGES.find((s) => s.id === d.lead.stage)?.label || d.lead.stage}
                  </p>
                ))}
                <p style={{ margin: "4px 0" }}>Are you sure you want to create another lead?</p>
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <button style={styles.cancelButton} onClick={() => setConfirmingDuplicate(false)}>
                    Cancel
                  </button>
                  <button style={styles.saveButton} onClick={attemptSave}>
                    Create anyway
                  </button>
                </div>
              </div>
            )}

            <div className="kf-modal-footer" style={styles.modalFooter}>
              {!isNew && (
                <button style={styles.deleteButton} onClick={() => onDelete(form.id)}>
                  <TrashIcon />
                  Delete
                </button>
              )}
              <div style={{ flex: 1 }} />
              <button style={styles.cancelButton} onClick={handleCancelEdit}>
                Cancel
              </button>
              {!showLostReasons && form.stage !== "won" && form.stage !== "closed" && (
                <button style={styles.cancelButton} onClick={() => setShowLostReasons(true)}>
                  Mark lost
                </button>
              )}
              {form.stage !== "won" && form.stage !== "closed" && (
                <button style={styles.wonButton} onClick={() => onMarkWon(form)}>
                  Mark won
                </button>
              )}
              <button style={styles.saveButton} onClick={attemptSave}>
                Save lead
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function CardEditor({ card, onCancel, onSave, onDelete, isNew, onPersistShareToken, onLogExpense, hasProAccess, teamMembers = [], highlightActivityId = null, activityEntries = [], projectName = "", clientName = "", shareEnabled = false, onWorkflowChanged = null }) {
  const [form, setForm] = useState(card);
  // Opening a Pending Review cut lands on its QC workspace instead of the top of the form.
  const workflowRef = useRef(null);
  useEffect(() => {
    if (card.workflowState === "pending_review" && workflowRef.current) {
      workflowRef.current.scrollIntoView({ block: "start" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const duplicateMemberNames = findDuplicateMemberNames(teamMembers);

  const handleSetStatus = (status) => {
    if (status === "revisions" && form.reviewStatus !== "revisions" && form.revisions.length === 0) {
      setForm({
        ...form,
        reviewStatus: status,
        revisions: [""],
        revisionVersion: (form.revisionVersion || 1) + 1,
      });
    } else {
      setForm({ ...form, reviewStatus: status });
    }
  };

  const addRevision = () => {
    setForm({
      ...form,
      revisions: [...form.revisions, ""],
      revisionVersion: (form.revisionVersion || 1) + 1,
    });
  };

  const updateRevisionText = (index, text) => {
    setForm({
      ...form,
      revisions: form.revisions.map((r, i) => (i === index ? text : r)),
    });
  };

  const [copied, setCopied] = useState(false);
  const handleCopyFileName = async () => {
    const name = shotFileName(form);
    try {
      await navigator.clipboard.writeText(name);
    } catch (e) {
      // clipboard API unavailable, fall back to a manual select prompt
      window.prompt("Copy the file name:", name);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const [linkCopied, setLinkCopied] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadProgress, setUploadProgress] = useState("");
  const fileInputRef = useRef(null);

  const handleGenerateShareLink = async () => {
    const token = form.shareToken || genShareToken();
    setForm({ ...form, shareToken: token });
    if (onPersistShareToken) {
      await onPersistShareToken(form.id, token);
    }
  };

  const shareUrl = form.shareToken
    ? `${window.location.origin}${window.location.pathname}?share=shot&token=${form.shareToken}`
    : "";

  const handleCopyShareLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch (e) {
      window.prompt("Copy the freelancer link:", shareUrl);
    }
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 1500);
  };

  const handleFileSelected = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadError("");
    setUploading(true);
    try {
      if (!form.id) throw new Error("Save the shot before adding attachments.");
      const {
        data: { session: currentSession },
      } = await supabase.auth.getSession();
      if (!currentSession) throw new Error("Not signed in");

      // Direct-to-Drive resumable upload: the browser sends the bytes straight to Google Drive, so the
      // limit is the 3 GB cap below rather than an Edge Function's request/memory ceiling. The function
      // only authorizes, opens the session, verifies the Drive file and records it on the shot.
      if (file.size > ATTACHMENT_MAX_BYTES) {
        throw new Error(`${file.name} is too large. The limit is 3 GB per file.`);
      }
      // Resolved for every request (init / recover / finalize) so a long transfer outliving the access
      // token still finalizes with the refreshed session.
      const getHeaders = async () => {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) throw new Error("Please sign in again.");
        return { Authorization: `Bearer ${session.access_token}` };
      };
      const result = await uploadResumableDriveFile({
        url: functionUrl("studio-drive-upload"),
        headers: getHeaders,
        actionPayload: { projectId: form.projectId, ...(form.id ? { shotId: form.id } : {}) },
        storageKey: pendingStorageKey(`studio.attachment.${form.id}`),
        file,
        onProgress: (pct) => setUploadProgress(`${pct}%`),
        onStatus: (phase, detail) => {
          if (phase === "uploading") return;
          setUploadProgress(phase === "verifying" ? `verifying ${detail ?? 0}%` : phase === "finalizing" ? "finishing" : "preparing");
        },
      });
      if (!result?.success) throw new Error(result?.error || "Upload failed");

      const newAttachment = { name: result.name, url: result.url, driveFileId: result.driveFileId };
      const nextAttachments = [...(form.attachments || []), newAttachment];
      setForm({ ...form, attachments: nextAttachments });
      // studio-drive-upload already persisted the attachment atomically via
      // append_shot_file - a follow-up whole-array write from this local
      // snapshot is exactly the read-modify-write race append_shot_file
      // was built to avoid (e.g. a second upload, or the same shot open in
      // another tab, landing between this upload's request and response).
      // The local setForm above is enough for this session's own UI; nothing
      // else here needs to re-persist attachments.
    } catch (err) {
      console.error("Upload failed:", err);
      setUploadError(err.message || "Upload failed");
    }
    setUploading(false);
    setUploadProgress("");
  };

  const removeAttachment = async (index) => {
    const target = form.attachments[index];
    const nextAttachments = form.attachments.filter((_, i) => i !== index);
    setForm({ ...form, attachments: nextAttachments });
    // Same race as the upload path: writing the whole (locally-snapshotted)
    // array back would silently drop anything appended by a concurrent
    // upload since this editor loaded. remove_shot_file matches and
    // removes by url in a single atomic UPDATE instead.
    //
    // For Drive-backed attachments this needs to go through the
    // studio-drive-delete edge function rather than calling remove_shot_file
    // directly - calling the RPC alone only dropped the metadata entry and
    // left the actual file sitting in Drive forever ("Attachment removed"
    // in the UI while the file quietly stuck around). The edge function
    // trashes the Drive file (when there is one) and then performs the same
    // metadata removal server-side.
    if (form.id && target?.url) {
      try {
        const {
          data: { session: currentSession },
        } = await supabase.auth.getSession();
        if (!currentSession) throw new Error("Not signed in");
        const res = await fetch(functionUrl("studio-drive-delete"), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${currentSession.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ shotId: form.id, driveFileId: target.driveFileId || null, url: target.url }),
        });
        const result = await res.json();
        if (!res.ok || !result?.success) throw new Error(result?.error || "Couldn't remove attachment");
      } catch (err) {
        console.error("Removing attachment failed:", err);
      }
    }
  };

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={styles.overlay} onClick={onCancel}>
      <div className="kf-modal" style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <span style={styles.modalTitle}>{isNew ? "New shot" : "Edit shot"}</span>
          <button style={styles.iconButton} onClick={onCancel}>
            <CloseIcon />
          </button>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Shot name</label>
          <input
            style={styles.input}
            value={form.title}
            onChange={set("title")}
            placeholder="e.g. Trailer opening pan"
            autoFocus
          />
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Client</label>
            <input
              style={styles.input}
              value={form.client}
              onChange={set("client")}
              placeholder="e.g. Vicente Carro"
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Rate</label>
            <input
              style={styles.input}
              value={form.rate}
              onChange={set("rate")}
              placeholder="e.g. $300"
            />
          </div>
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Due date</label>
            <input
              style={styles.input}
              value={form.due}
              onChange={set("due")}
              placeholder="e.g. Jul 12"
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Priority</label>
            <select style={styles.input} value={form.priority} onChange={set("priority")}>
              <option value="low">Low</option>
              <option value="normal">Normal</option>
              <option value="rush">Rush</option>
            </select>
          </div>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Notes</label>
          <textarea
            style={styles.textarea}
            value={form.notes}
            onChange={set("notes")}
            placeholder="Specs, revision notes, reference links..."
            rows={3}
          />
        </div>

        <div style={styles.fieldDivider}>Client Review</div>
        <div style={styles.reviewStatusRow}>
          {REVIEW_STATUS_ORDER.map((status) => {
            const active = form.reviewStatus === status;
            return (
              <button
                key={status}
                type="button"
                style={{
                  ...styles.reviewStatusButton,
                  borderColor: active ? REVIEW_COLORS[status] : border,
                  color: active ? REVIEW_COLORS[status] : textMuted,
                  background: active ? `${REVIEW_COLORS[status]}1a` : "transparent",
                }}
                onClick={() => handleSetStatus(status)}
              >
                <span style={{ ...styles.reviewDot, background: REVIEW_COLORS[status] }} />
                {REVIEW_LABELS[status]}
              </button>
            );
          })}
        </div>
        <div style={styles.fileNameRow}>
          <span style={styles.fieldHint}>{shotFileName(form)}</span>
          <button type="button" style={styles.copyButton} onClick={handleCopyFileName}>
            <CopyIcon />
            {copied ? "Copied" : "Copy"}
          </button>
        </div>

        {form.reviewStatus === "revisions" && (
          <div style={styles.field}>
            <label style={styles.label}>Revisions requested</label>
            {form.revisions.map((text, i) => (
              <textarea
                key={i}
                style={{ ...styles.textarea, marginBottom: 6 }}
                value={text}
                onChange={(e) => updateRevisionText(i, e.target.value)}
                placeholder={`Revision ${i + 1} notes...`}
                rows={2}
              />
            ))}
            <button type="button" style={styles.addRevisionButton} onClick={addRevision}>
              <PlusIcon />
              Add another revision
            </button>
          </div>
        )}

        <div style={styles.fieldDivider}>Freelancer</div>

        <div style={styles.field}>
          <label style={styles.label}>Assigned to</label>
          <select
            style={styles.input}
            value={form.assignedMemberId || ""}
            onChange={(e) => {
              const member = teamMembers.find((tm) => tm.id === e.target.value);
              setForm({
                ...form,
                assignedMemberId: member?.id || "",
                assignedTo: member?.name || "",
                // Prefill the pay field from the member's current rate, but
                // only when the field is still empty - once a project-
                // specific rate has been entered (by the user, or by an
                // earlier prefill they may have already edited), switching
                // the assigned member again must never silently overwrite
                // it. A later change to the member's own rate can't touch
                // this shot's assignedPay either way, since it's stored
                // here rather than looked up live (brief §10 / §31).
                assignedPay:
                  parseMoney(form.assignedPay) > 0
                    ? form.assignedPay
                    : member?.rateAmount
                    ? String(member.rateAmount)
                    : form.assignedPay,
              });
            }}
          >
            <option value="">Unassigned</option>
            {teamMembers
              /* Archived members drop out of the normal assignment picker,
                 but if this shot is already assigned to one, keep that
                 option visible so the field doesn't silently blank out. */
              .filter((tm) => tm.status !== "archived" || tm.id === form.assignedMemberId)
              .map((tm) => (
                <option key={tm.id} value={tm.id}>
                  {disambiguatedMemberLabel(tm, duplicateMemberNames)}
                  {!duplicateMemberNames.has((tm.name || "").trim().toLowerCase()) && tm.role ? ` � ${tm.role}` : ""}
                  {tm.status === "archived" ? " (archived)" : ""}
                </option>
              ))}
          </select>
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Payment amount</label>
            <input
              style={styles.input}
              value={form.assignedPay || ""}
              onChange={set("assignedPay")}
              placeholder="e.g. 40"
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Status</label>
            {form.assignedPaid ? (
              <p style={{ ...styles.fieldHint, color: "#3DDC84" }}>Paid</p>
            ) : (
              <button
                type="button"
                style={styles.addRevisionButton}
                disabled={!form.assignedTo || !parseMoney(form.assignedPay) || isNew}
                onClick={async () => {
                  await onLogExpense(form);
                  setForm({ ...form, assignedPaid: true });
                }}
              >
                Log as expense
              </button>
            )}
          </div>
        </div>
        {isNew && form.assignedPay && (
          <p style={styles.fieldHint}>Save this shot first before logging the payment as an expense.</p>
        )}

        <div style={styles.fieldDivider}>
          Freelancer link <span style={styles.proBadge}>PRO</span>
        </div>
        {!hasProAccess ? (
          <ProUpgradePrompt feature="Freelancer links" inline />
        ) : isNew ? (
          <p style={styles.fieldHint}>Save this shot first, then a freelancer link can be generated.</p>
        ) : !form.shareToken ? (
          <button type="button" style={styles.addRevisionButton} onClick={handleGenerateShareLink}>
            <PlusIcon />
            Generate freelancer link
          </button>
        ) : (
          <div style={styles.fileNameRow}>
            <span style={{ ...styles.fieldHint, wordBreak: "break-all" }}>{shareUrl}</span>
            <button type="button" style={styles.copyButton} onClick={handleCopyShareLink}>
              <CopyIcon />
              {linkCopied ? "Copied" : "Copy"}
            </button>
          </div>
        )}

        {form.id && (
          <div ref={workflowRef}>
            <div style={styles.fieldDivider}>Review &amp; delivery</div>
            <CutWorkflowPanel
              shotId={form.id}
              projectName={projectName}
              clientName={clientName}
              shareEnabled={shareEnabled}
              onChanged={onWorkflowChanged}
            />
          </div>
        )}

        <div style={styles.fieldDivider}>Attachments</div>

        {(form.attachments || []).length === 0 && (
          <p style={styles.fieldHint}>No files attached yet.</p>
        )}
        {(form.attachments || []).map((file, i) => (
          <div key={i} style={styles.fileNameRow}>
            <a href={file.url} target="_blank" rel="noreferrer" style={{ ...styles.fieldHint, color: teal }}>
              {file.name}
            </a>
            <button type="button" style={styles.iconButton} onClick={() => removeAttachment(i)}>
              <TrashIcon />
            </button>
          </div>
        ))}

        {isNew ? (
          <p style={styles.fieldHint}>Save this shot first, then you can add attachments.</p>
        ) : (
          <>
            <input
              ref={fileInputRef}
              type="file"
              style={{ display: "none" }}
              onChange={handleFileSelected}
            />
            <button
              type="button"
              style={styles.addRevisionButton}
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
            >
              <PlusIcon />
              {uploading ? `Uploading${uploadProgress ? ` (${uploadProgress})` : "..."}` : "Add attachment"}
            </button>
            {uploadError && <p style={{ ...styles.fieldHint, color: "#FF4D4D" }}>{uploadError}</p>}
          </>
        )}

        {(form.deliverables || []).length > 0 && (
          <>
            {highlightActivityId && activityEntries.some((entry) => String(entry.id) === String(highlightActivityId)) && (
              <div style={{ ...styles.invoiceCard, border: `1px solid ${teal}` }}>
                <div style={styles.invoiceCardTop}>
                  <span style={styles.invoiceNumber}>Activity</span>
                </div>
                <div style={styles.invoiceAmountsRow}>
                  <span style={styles.fieldHint}>
                    {activityEntries.find((entry) => String(entry.id) === String(highlightActivityId))?.message || ""}
                  </span>
                  <span style={styles.fieldHint}>
                    {formatActivityTime(activityEntries.find((entry) => String(entry.id) === String(highlightActivityId))?.createdAt)}
                  </span>
                </div>
              </div>
            )}
            <div style={styles.fieldDivider}>Freelancer submissions</div>
            {form.deliverables.map((file, i) => (
              <div key={i} style={styles.fileNameRow}>
                <a href={file.url} target="_blank" rel="noreferrer" style={{ ...styles.fieldHint, color: teal }}>
                  {file.name}
                </a>
                <span style={styles.fieldHint}>
                  {file.uploadedAt ? new Date(file.uploadedAt).toLocaleString() : ""}
                </span>
              </div>
            ))}
          </>
        )}

        <div className="kf-modal-footer" style={styles.modalFooter}>
          {!isNew && (
            <button style={styles.deleteButton} onClick={() => onDelete(form.id)}>
              <TrashIcon />
              Delete
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button style={styles.cancelButton} onClick={onCancel}>
            Cancel
          </button>
          <button
            style={styles.saveButton}
            onClick={() => onSave({ ...form, title: form.title || "Untitled shot" })}
          >
            Save shot
          </button>
        </div>
      </div>
    </div>
  );
}

function codeOfSymbol(symbol) {
  return CURRENCY_CODE_BY_SYMBOL[symbol] || "USD";
}

function ExpenseEditor({ expense, projects, onCancel, onSave, onDelete, isNew }) {
  const [form, setForm] = useState(expense);
  const [bankAccounts, setBankAccounts] = useState([]);
  useEffect(() => {
    let alive = true;
    listBankAccounts().then((b) => alive && setBankAccounts(b)).catch(() => {});
    return () => { alive = false; };
  }, []);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={styles.overlay} onClick={onCancel}>
      <div className="kf-modal" style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <span style={styles.modalTitle}>{isNew ? "New expense" : "Edit expense"}</span>
          <button style={styles.iconButton} onClick={onCancel}>
            <CloseIcon />
          </button>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Category</label>
          <select style={styles.input} value={form.category} onChange={set("category")}>
            {EXPENSE_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Project (optional)</label>
          <select
            style={styles.input}
            value={form.projectId || ""}
            onChange={(e) => setForm({ ...form, projectId: e.target.value || null })}
          >
            <option value="">General studio expense</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Description</label>
          <input
            style={styles.input}
            value={form.description}
            onChange={set("description")}
            placeholder="e.g. CSP license renewal"
          />
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Amount</label>
            <input
              style={styles.input}
              value={form.amount}
              onChange={set("amount")}
              placeholder="e.g. 50"
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Currency</label>
            <select style={styles.input} value={form.currency || "$"} onChange={(e) => setForm({ ...form, currency: e.target.value, bankAccountId: null })}>
              {CURRENCIES.map((c) => (
                <option key={c.code} value={c.symbol}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Date</label>
          <input style={styles.input} type="date" value={form.date || ""} onChange={set("date")} />
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Vendor (optional)</label>
            <input style={styles.input} value={form.vendor || ""} onChange={set("vendor")} placeholder="Who was paid" />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Paid from</label>
            <select style={styles.input} value={form.bankAccountId || ""} onChange={(e) => setForm({ ...form, bankAccountId: e.target.value || null })}>
              <option value="">Not specified (unallocated)</option>
              {bankAccounts
                .filter((b) => b.currency === codeOfSymbol(form.currency))
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.currency})
                  </option>
                ))}
            </select>
          </div>
        </div>
        <p style={styles.fieldHint}>An account only appears here if it holds the same currency as the expense.</p>

        <div className="kf-modal-footer" style={styles.modalFooter}>
          {!isNew && (
            <button
              style={styles.deleteButton}
              disabled={saving}
              onClick={() => { if (window.confirm("Delete this expense? This can't be undone.")) onDelete(form.id); }}
            >
              <TrashIcon />
              Delete
            </button>
          )}
          <div style={{ flex: 1 }} />
          {formError && <span role="alert" style={{ ...styles.fieldHint, color: "#FF8A8A", flexBasis: "100%", order: -1 }}>{formError}</span>}
          <button style={styles.cancelButton} onClick={onCancel}>
            Cancel
          </button>
          <button
            style={{ ...styles.saveButton, opacity: saving ? 0.6 : 1 }}
            disabled={saving}
            onClick={async () => {
              if (saving) return;
              const problem = !(parseMoney(form.amount) > 0) ? "Enter an amount greater than zero."
                : !form.date ? "Choose the date of the expense."
                : "";
              if (problem) { setFormError(problem); return; }
              setFormError(""); setSaving(true);
              try { await onSave(form); } finally { setSaving(false); }
            }}
          >
            Save expense
          </button>
        </div>
      </div>
    </div>
  );
}

// Full-page Planner workspace (replaces the old pop-out editor). Organized
// into visually distinct sections rather than one long form, per the
// planner_ui.txt architecture spec. Financial summary stays visible near
// the top while the rest of the sections are worked on below it.
// ---------------------------------------------------------------------------
// Planner screen. Built to be read top to bottom:
//   1. what the client pays  ->  2. the answer + one next action
//   3. where the money goes  ->  4. who's doing it  ->  5. rough scope/timeline
// Anything detailed lives behind an expander and is closed by default.
// Styles are local to the planner so no other screen is affected.
// ---------------------------------------------------------------------------
function plannerUI() {
  const card = {
    display: "flex", flexDirection: "column", gap: 14, padding: "20px 22px", borderRadius: 16,
    border: "1px solid rgba(127,224,208,0.14)", background: "rgba(20,32,34,0.45)",
  };
  return {
    page: { padding: "0 28px 40px", display: "flex", flexDirection: "column", gap: 16, maxWidth: 860, width: "100%", margin: "0 auto", boxSizing: "border-box" },
    card,
    cardTitle: { fontFamily: "'Space Grotesk', sans-serif", fontSize: 17, fontWeight: 600, color: paper, margin: 0 },
    cardSub: { fontSize: 12.5, color: textMuted, margin: "-8px 0 0", lineHeight: 1.45 },
    field: { display: "flex", flexDirection: "column", gap: 5, minWidth: 0 },
    grid: (min) => ({ display: "grid", gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: 10 }),
    bigInput: { ...styles.input, fontSize: 30, fontFamily: "'Space Grotesk', sans-serif", fontWeight: 600, padding: "12px 14px", width: "100%", boxSizing: "border-box" },
    fullInput: { ...styles.input, width: "100%", boxSizing: "border-box" },
    chips: { display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" },
    tile: { background: inkSoft, border: `1px solid ${border}`, borderRadius: 14, padding: "14px 16px", display: "flex", flexDirection: "column", gap: 4, minWidth: 0 },
    tileValue: { fontFamily: "'Space Grotesk', sans-serif", fontSize: 26, fontWeight: 600, color: paper, lineHeight: 1.15 },
    expander: { background: "none", border: "none", padding: "2px 0", color: tealLight, cursor: "pointer", fontSize: 13, fontWeight: 500, display: "inline-flex", alignItems: "center", gap: 6, alignSelf: "flex-start", fontFamily: "'Inter', sans-serif" },
    expanderBody: { display: "flex", flexDirection: "column", gap: 12, padding: "12px 14px", borderRadius: 12, border: `1px dashed ${border}` },
    stickyBar: { position: "sticky", top: 0, zIndex: 5, display: "flex", gap: 18, flexWrap: "wrap", alignItems: "baseline", padding: "10px 16px", borderRadius: 12, background: "rgba(16,24,26,0.94)", border: "1px solid rgba(127,224,208,0.18)", backdropFilter: "blur(8px)", fontSize: 13, color: textMuted },
    verdict: (color) => ({ ...card, border: `1px solid ${color}66`, borderLeft: `4px solid ${color}`, background: "rgba(20,32,34,0.6)" }),
    verdictHeadline: (color) => ({ fontFamily: "'Space Grotesk', sans-serif", fontSize: 22, fontWeight: 600, color, margin: 0, lineHeight: 1.25 }),
    nextAction: { background: "rgba(47,191,166,0.08)", border: "1px solid rgba(47,191,166,0.28)", borderRadius: 12, padding: "11px 14px", fontSize: 14, color: paper, lineHeight: 1.45 },
    dept: { display: "flex", flexDirection: "column", gap: 5, padding: "9px 0", borderBottom: "1px solid rgba(127,224,208,0.08)" },
    deptTop: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 },
    barTrack: { height: 6, borderRadius: 999, background: "rgba(127,224,208,0.1)", overflow: "hidden" },
    person: { display: "flex", flexDirection: "column", gap: 10, padding: "14px 16px", borderRadius: 14, border: `1px solid ${border}`, background: inkSoft },
    footerRow: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" },
    empty: { padding: "18px 16px", borderRadius: 12, border: `1px dashed ${border}`, color: textMuted, fontSize: 13.5, lineHeight: 1.5, textAlign: "center" },
    note: (level) => ({ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, lineHeight: 1.45, color: level === "red" ? "#FF8A8A" : level === "yellow" ? "#F2A65A" : textMuted }),
    dot: (level) => ({ flex: "0 0 8px", height: 8, borderRadius: 999, marginTop: 6, background: level === "red" ? "#FF4D4D" : level === "yellow" ? "#F2A65A" : "#8b9a98" }),
  };
}

function PlannerExpander({ label, count, children, defaultOpen }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const ui = plannerUI();
  return (
    <>
      <button type="button" style={ui.expander} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span aria-hidden="true" style={{ display: "inline-block", width: 10 }}>{open ? "\u25BE" : "\u25B8"}</span>
        {label}{count ? ` (${count})` : ""}
      </button>
      {open && <div style={ui.expanderBody}>{children}</div>}
    </>
  );
}

function PlannerField({ label, hint, children }) {
  const ui = plannerUI();
  return (
    <div style={ui.field}>
      <label style={styles.label}>{label}</label>
      {children}
      {hint && <span style={styles.fieldHint}>{hint}</span>}
    </div>
  );
}

// Edits a dollar amount as plain text and only commits on blur/Enter, so typing
// "350" doesn't re-split the whole budget on every keystroke.
function PlannerMoneyInput({ value, onCommit, style }) {
  const [draft, setDraft] = useState(null);
  const rounded = Math.round(value || 0);
  return (
    <input
      style={style}
      inputMode="decimal"
      value={draft !== null ? draft : String(rounded)}
      onFocus={(e) => { setDraft(String(rounded)); e.target.select(); }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null && parseMoney(draft) !== rounded) onCommit(draft);
        setDraft(null);
      }}
      onKeyDown={(e) => { if (e.key === "Enter") e.target.blur(); }}
    />
  );
}

function PlannerPersonCard({ person, cur, onChange, onRemove, teamMembers }) {
  const ui = plannerUI();
  const [showMore, setShowMore] = useState(false);
  const [showStale, setShowStale] = useState(false);
  const cost = computeCrewMemberCost(person);
  const unitLabel = CREW_UNIT_LABELS[person.rateType] || "";
  const unmapped = !PLANNER_DEPARTMENTS.some((d) => d.id === person.department);
  const capacity = computeCrewCapacityState(person);
  const staleness = computeCrewStaleness(person, teamMembers);
  const needsQuantity = person.rateType !== "fixed" && parseMoney(person.rate) > 0 && !parseMoney(person.units);
  const formula = person.rateType === "fixed"
    ? "Fixed fee"
    : `${parseMoney(person.units) || 0} ${unitLabel} \u00D7 ${moneyFlex(cur, parseMoney(person.rate))}`;

  return (
    <div style={ui.person}>
      <div style={ui.grid(130)}>
        <PlannerField label="Name">
          <input style={ui.fullInput} value={person.name} onChange={(e) => onChange("name", e.target.value)} placeholder="Who is it?" />
        </PlannerField>
        <PlannerField label="Does what">
          <select style={{ ...ui.fullInput, ...(unmapped ? { border: "1px solid #F2A65A" } : {}) }} value={unmapped ? "unmapped" : person.department} onChange={(e) => onChange("department", e.target.value)}>
            {unmapped && <option value="unmapped">Choose department...</option>}
            {PLANNER_DEPARTMENTS.map((d) => (<option key={d.id} value={d.id}>{d.label}</option>))}
          </select>
        </PlannerField>
        <PlannerField label="Paid">
          <select style={ui.fullInput} value={person.rateType} onChange={(e) => onChange("rateType", e.target.value)}>
            {CREW_RATE_TYPES.map((r) => (<option key={r.id} value={r.id}>{r.label}</option>))}
          </select>
        </PlannerField>
        <PlannerField label={person.rateType === "fixed" ? "Fee" : "Rate"}>
          <input style={ui.fullInput} inputMode="decimal" value={person.rate} onChange={(e) => onChange("rate", e.target.value)} placeholder={cur} />
        </PlannerField>
        {person.rateType !== "fixed" && (
          <PlannerField label={`How many ${unitLabel}`}>
            <input style={{ ...ui.fullInput, ...(needsQuantity ? { border: "1px solid #F2A65A" } : {}) }} inputMode="decimal" value={person.units} onChange={(e) => onChange("units", e.target.value)} placeholder="0" />
          </PlannerField>
        )}
      </div>

      <div style={ui.footerRow}>
        <span style={{ fontSize: 13, color: textMuted }}>{formula}</span>
        <span style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: 18, fontWeight: 600, color: paper }}>{`= ${moneyFlex(cur, cost)}`}</span>
        <div style={{ flex: 1 }} />
        <button type="button" style={{ ...ui.expander, alignSelf: "center" }} onClick={() => setShowMore((v) => !v)} aria-expanded={showMore}>
          <span aria-hidden="true" style={{ display: "inline-block", width: 10 }}>{showMore ? "\u25BE" : "\u25B8"}</span>More details
        </button>
        <button type="button" style={styles.iconButton} onClick={onRemove} aria-label="Remove this person" title="Remove"><TrashIcon /></button>
      </div>

      {unmapped && <span style={{ ...styles.fieldHint, color: "#F2A65A" }}>Pick a department so this cost counts toward the right share of the budget.</span>}
      {needsQuantity && <span style={{ ...styles.fieldHint, color: "#F2A65A" }}>{`Add how many ${unitLabel} so their cost is counted.`}</span>}

      {showMore && (
        <div style={ui.expanderBody}>
          <div style={ui.grid(150)}>
            <PlannerField label="Role">
              <input style={ui.fullInput} value={person.role || ""} onChange={(e) => onChange("role", e.target.value)} placeholder="Optional" />
            </PlannerField>
            <PlannerField label="Skill level">
              <select style={ui.fullInput} value={person.skillLevel ?? 3} onChange={(e) => onChange("skillLevel", e.target.value)}>
                {SKILL_LEVELS.map((s) => (<option key={s.value} value={s.value}>{s.label}</option>))}
              </select>
            </PlannerField>
            <PlannerField label="Availability">
              <select style={ui.fullInput} value={person.availability || "available"} onChange={(e) => onChange("availability", e.target.value)}>
                {CREW_AVAILABILITY_OPTIONS.map((a) => (<option key={a.id} value={a.id}>{a.label}</option>))}
              </select>
            </PlannerField>
            <PlannerField label="Dependability (0-100)" hint={dependabilityLabel(person.dependability ?? 75)}>
              <input style={ui.fullInput} inputMode="numeric" value={person.dependability ?? ""} onChange={(e) => onChange("dependability", e.target.value)} />
            </PlannerField>
            <PlannerField label={`Most ${unitLabel || "units"} they can take`} hint={capacity.state === "over" ? `Over their limit by ${capacity.overBy}` : "Optional"}>
              <input style={{ ...ui.fullInput, ...(capacity.state === "over" ? { border: "1px solid #FF4D4D" } : {}) }} inputMode="decimal" value={person.capacityUnits ?? ""} onChange={(e) => onChange("capacityUnits", e.target.value)} />
            </PlannerField>
          </div>
          {person.teamMemberId && <span style={styles.fieldHint}>Linked to your Team roster. Rates here are a copy and stay editable for this plan.</span>}
          {staleness && staleness.archived && <span style={styles.fieldHint}>This person has since been archived on the roster. They stay on this plan as-is.</span>}
          {staleness && staleness.diffs.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <button type="button" style={{ ...ui.expander, color: "#F2A65A" }} onClick={() => setShowStale((v) => !v)}>
                {`Roster has changed since you added them (${staleness.diffs.length})`}
              </button>
              {showStale && staleness.diffs.map((d) => (
                <div key={d.field} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <span style={styles.fieldHint}>{`${d.label}: plan has "${String(person[d.field] ?? "")}", roster now says "${String(d.newValue)}"`}</span>
                  <button type="button" style={styles.secondaryButton} onClick={() => onChange(d.field, d.newValue)}>Use roster value</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PlannerWorkspace({
  plan, isNew, settings, hasProAccess, showProBadge = !hasProAccess, templates, projects, teamMembers,
  onSave, onDelete, onDuplicate, onSaveAsTemplate, onConvertToProject, onClose,
}) {
  const [form, setForm] = useState(plan);
  const [saveMsg, setSaveMsg] = useState("");
  const [editSplit, setEditSplit] = useState(false);
  const ui = plannerUI();
  const duplicateMemberNames = findDuplicateMemberNames(teamMembers || []);

  const summary = computePlanSummary(form, { hasProAccess });
  const cur = form.currency || "$";
  const v = summary.verdict;
  const vColor = PLANNER_VERDICT_COLORS[v.state];
  const convertedProject = form.convertedProjectId ? projects.find((p) => p.id === form.convertedProjectId) : null;
  const hasBudget = summary.budget > 0;

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const setScope = (key) => (e) => {
    const value = e.target.type === "checkbox" ? e.target.checked : e.target.value;
    setForm({ ...form, scope: { ...(form.scope || {}), [key]: value } });
  };
  const setComplexity = (value) => setForm({ ...form, scope: { ...(form.scope || {}), complexity: value } });

  const setDeptAmount = (deptId, amount) => {
    if (summary.spendable <= 0) return;
    const pct = (parseMoney(amount) / summary.spendable) * 100;
    setForm({ ...form, departmentAllocations: rebalanceAllocations(form.departmentAllocations, deptId, pct) });
  };
  const resetSplit = () => {
    const match = BUILT_IN_PLANNER_TEMPLATES.find((t) => t.projectType && t.projectType === form.projectType && t.departmentAllocations);
    setForm({ ...form, departmentAllocations: match ? { ...match.departmentAllocations } : defaultDepartmentAllocations() });
  };

  const addCrewMember = () => {
    const nextDept = summary.departments.find((d) => d.people === 0) || summary.departments[0];
    setForm({
      ...form,
      crew: [...(form.crew || []), {
        id: `c${Date.now()}`, name: "", role: "", department: nextDept.id, rateType: "per_shot", rate: "", units: "",
        skillLevel: 3, dependability: 75, availability: "available", capacityUnits: "",
      }],
    });
  };
  const addCrewMemberFromRoster = (teamMemberId) => {
    const tm = (teamMembers || []).find((m) => m.id === teamMemberId);
    if (!tm) return;
    setForm({ ...form, crew: [...(form.crew || []), crewRowFromTeamMember(tm)] });
  };
  const updateCrewMember = (idx, key, value) => {
    const next = [...form.crew];
    next[idx] = { ...next[idx], [key]: value };
    setForm({ ...form, crew: next });
  };
  const removeCrewMember = (idx) => setForm({ ...form, crew: form.crew.filter((_, i) => i !== idx) });

  const maxPercent = Math.max(...summary.departments.map((d) => d.percent), 1);
  const profitChips = [15, 20, 25, 30, 40];

  return (
    <div style={ui.page}>
      {/* Always-visible summary while scrolling */}
      {hasBudget && (
        <div style={ui.stickyBar}>
          <span><strong style={{ color: paper }}>{moneyWhole(cur, summary.profit)}</strong> you keep</span>
          <span><strong style={{ color: paper }}>{moneyWhole(cur, summary.spendable)}</strong> to spend</span>
          {summary.committed > 0 && (
            <span>
              <strong style={{ color: summary.left < 0 ? "#FF4D4D" : "#3DDC84" }}>{moneyWhole(cur, summary.left)}</strong> left
            </span>
          )}
        </div>
      )}

      {/* 1. The deal */}
      <div style={ui.card}>
        <PlannerField label="Plan name">
          <input style={ui.fullInput} value={form.name} onChange={set("name")} placeholder="e.g. 15s Anime Trailer" autoFocus={isNew} />
        </PlannerField>

        <PlannerField label="What is the client paying?">
          <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
            <select style={{ ...styles.input, width: 128, flex: "0 0 auto" }} value={cur} onChange={set("currency")} aria-label="Currency">
              {CURRENCIES.map((c) => (<option key={c.code} value={c.symbol}>{c.label}</option>))}
            </select>
            <input style={{ ...ui.bigInput, flex: 1 }} inputMode="decimal" value={form.budget} onChange={set("budget")} placeholder="3500" />
          </div>
        </PlannerField>

        <PlannerField label="How much do you want to keep?">
          <div style={ui.chips}>
            {profitChips.map((p) => (
              <button key={p} type="button" style={{ ...styles.tabButton, ...(Number(form.targetProfitPercent) === p ? styles.tabButtonActive : {}) }} onClick={() => setForm({ ...form, targetProfitPercent: p })}>
                {p}%
              </button>
            ))}
            <input
              style={{ ...styles.input, width: 78 }} inputMode="decimal" aria-label="Custom profit percent" placeholder="Other %"
              value={profitChips.includes(Number(form.targetProfitPercent)) ? "" : form.targetProfitPercent}
              onChange={set("targetProfitPercent")}
            />
          </div>
        </PlannerField>

        {hasBudget && (
          <>
            <div style={ui.grid(150)}>
              <div style={ui.tile}>
                <span style={styles.label}>You keep</span>
                <span style={{ ...ui.tileValue, color: tealLight }}>{moneyWhole(cur, summary.profit)}</span>
              </div>
              <div style={ui.tile}>
                <span style={styles.label}>Safety reserve</span>
                <span style={ui.tileValue}>{moneyWhole(cur, summary.reserve)}</span>
              </div>
              <div style={{ ...ui.tile, border: "1px solid rgba(47,191,166,0.45)" }}>
                <span style={styles.label}>You can spend</span>
                <span style={{ ...ui.tileValue, color: "#3DDC84" }}>{moneyWhole(cur, summary.spendable)}</span>
              </div>
            </div>

            <PlannerExpander label="How this is calculated">
              <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "6px 16px", fontSize: 13.5, color: paper }}>
                <span>Client pays</span><span style={{ textAlign: "right" }}>{moneyWhole(cur, summary.budget)}</span>
                <span style={{ color: textMuted }}>{`minus your profit (${summary.profitPercent}%)`}</span><span style={{ textAlign: "right", color: textMuted }}>{`-${moneyWhole(cur, summary.profit)}`}</span>
                <span>Production budget</span><span style={{ textAlign: "right" }}>{moneyWhole(cur, summary.productionBudget)}</span>
                <span style={{ color: textMuted }}>{`minus safety reserve (${summary.reservePercent}%)`}</span><span style={{ textAlign: "right", color: textMuted }}>{`-${moneyWhole(cur, summary.reserve)}`}</span>
                <strong>You can spend</strong><strong style={{ textAlign: "right" }}>{moneyWhole(cur, summary.spendable)}</strong>
              </div>
              <PlannerField label="Safety reserve %" hint={`A cushion for revisions and surprises, kept out of the spendable amount. We'd suggest ${summary.recommendedReservePercent}% for a ${summary.complexity.label} job.`}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <input style={{ ...styles.input, width: 90 }} inputMode="decimal" value={form.contingencyPercent} onChange={set("contingencyPercent")} />
                  {Number(form.contingencyPercent) !== summary.recommendedReservePercent && (
                    <button type="button" style={styles.secondaryButton} onClick={() => setForm({ ...form, contingencyPercent: summary.recommendedReservePercent })}>
                      {`Use ${summary.recommendedReservePercent}%`}
                    </button>
                  )}
                </div>
              </PlannerField>
              {summary.committed > 0 && summary.priceForTeam && (
                <span style={styles.fieldHint}>{`With the team below, the price that keeps your ${summary.profitPercent}% is about ${moneyWhole(cur, summary.priceForTeam)}.`}</span>
              )}
            </PlannerExpander>
          </>
        )}

        <PlannerExpander label="Project details (client, dates, status)">
          <div style={ui.grid(180)}>
            <PlannerField label="Client">
              <input style={ui.fullInput} value={form.clientName} onChange={set("clientName")} placeholder="Optional" />
            </PlannerField>
            <PlannerField label="Project type">
              <input style={ui.fullInput} value={form.projectType} onChange={set("projectType")} placeholder="e.g. Trailer" />
            </PlannerField>
            <PlannerField label="Start date">
              <input type="date" style={ui.fullInput} value={form.startDate || ""} onChange={set("startDate")} />
            </PlannerField>
            <PlannerField label="Deadline">
              <input type="date" style={ui.fullInput} value={form.deadline || ""} onChange={set("deadline")} />
            </PlannerField>
          </div>
          <PlannerField label="Where is this deal?">
            <div style={ui.chips}>
              {PLANNER_STATUSES.filter((s) => s.id !== "converted" || form.status === "converted").map((s) => (
                <button key={s.id} type="button" disabled={s.id === "converted"} style={{ ...styles.tabButton, ...(form.status === s.id ? styles.tabButtonActive : {}) }} onClick={() => setForm({ ...form, status: s.id })}>
                  {s.label}
                </button>
              ))}
            </div>
          </PlannerField>
        </PlannerExpander>
      </div>

      {/* 2. The answer */}
      <div style={ui.verdict(vColor)}>
        <h3 style={ui.verdictHeadline(vColor)}>{v.headline}</h3>
        <p style={{ margin: 0, fontSize: 14, color: textMuted, lineHeight: 1.5 }}>{v.detail}</p>
        {v.action && (
          <div style={ui.nextAction}>
            <strong style={{ color: tealLight }}>Next: </strong>{v.action}
          </div>
        )}
        {v.fix && (
          <button type="button" style={{ ...styles.saveButton, alignSelf: "flex-start" }} onClick={() => setForm({ ...form, departmentAllocations: v.fix.allocations })}>
            {v.fix.label}
          </button>
        )}
        {summary.notes.length > 0 && (
          <PlannerExpander label="All checks" count={summary.notes.length}>
            {summary.notes.map((n, i) => (
              <div key={i} style={ui.note(n.level)}><span style={ui.dot(n.level)} /><span>{n.text}</span></div>
            ))}
          </PlannerExpander>
        )}
      </div>

      {/* 3. Where the money goes */}
      {hasBudget && (
        <div style={ui.card}>
          <h3 style={ui.cardTitle}>Where the money goes</h3>
          <p style={ui.cardSub}>{`A suggested split of your ${moneyWhole(cur, summary.spendable)}. It always adds up, so change what you like.`}</p>
          <div>
            {summary.departments.map((d) => {
              const used = d.amount > 0 ? Math.min(100, (d.crewCost / d.amount) * 100) : 0;
              const barColor = d.state === "over" ? "#FF4D4D" : d.state === "close" ? "#F2A65A" : teal;
              return (
                <div key={d.id} style={ui.dept}>
                  <div style={ui.deptTop}>
                    <span style={{ fontSize: 14, color: paper }}>
                      {d.label} <span style={{ color: textMuted, fontSize: 12 }}>{`${Math.round(d.percent * 10) / 10}%`}</span>
                    </span>
                    {editSplit ? (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        <span style={{ color: textMuted }}>{cur}</span>
                        <PlannerMoneyInput value={d.amount} onCommit={(val) => setDeptAmount(d.id, val)} style={{ ...styles.input, width: 96, textAlign: "right", padding: "6px 10px" }} />
                      </span>
                    ) : (
                      <span style={{ fontFamily: "'Space Grotesk', sans-serif", fontSize: 16, fontWeight: 600, color: paper }}>{moneyWhole(cur, d.amount)}</span>
                    )}
                  </div>
                  {d.people > 0 && (
                    <>
                      <div style={ui.barTrack}><div style={{ height: "100%", width: `${used}%`, background: barColor, borderRadius: 999 }} /></div>
                      <span style={{ fontSize: 12, color: d.state === "over" ? "#FF8A8A" : textMuted }}>
                        {d.state === "over" ? `${moneyWhole(cur, d.crewCost)} planned, ${moneyWhole(cur, d.crewCost - d.amount)} over` : `${moneyWhole(cur, d.crewCost)} planned, ${moneyWhole(cur, d.left)} left`}
                      </span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <div style={ui.footerRow}>
            <button type="button" style={ui.expander} onClick={() => setEditSplit((x) => !x)}>
              <span aria-hidden="true" style={{ display: "inline-block", width: 10 }}>{editSplit ? "\u25BE" : "\u25B8"}</span>
              {editSplit ? "Done adjusting" : "Adjust split"}
            </button>
            {editSplit && <button type="button" style={styles.secondaryButton} onClick={resetSplit}>Reset to recommended</button>}
          </div>
        </div>
      )}

      {/* 4. Who's doing it */}
      {hasBudget && (
        <div style={ui.card}>
          <h3 style={ui.cardTitle}>Your team{showProBadge && <> <span style={styles.proBadge}>PRO</span></>}</h3>
          {!hasProAccess ? (
            <ProUpgradePrompt feature="Crew cost planning" inline />
          ) : (
            <>
              <p style={ui.cardSub}>Add the people you're hiring. The planner checks them against the budget as you go.</p>
              {(form.crew || []).length === 0 && (
                <div style={ui.empty}>No one added yet. Start with whoever you'll pay the most, usually animation.</div>
              )}
              {(form.crew || []).map((person, idx) => (
                <PlannerPersonCard
                  key={person.id || idx}
                  person={person}
                  cur={cur}
                  teamMembers={teamMembers}
                  onChange={(key, value) => updateCrewMember(idx, key, value)}
                  onRemove={() => removeCrewMember(idx)}
                />
              ))}
              <div style={ui.footerRow}>
                <button type="button" style={styles.secondaryButton} onClick={addCrewMember}><PlusIcon /> Add person</button>
                {(teamMembers || []).length > 0 && (
                  <select
                    style={{ ...styles.input, maxWidth: 240 }}
                    value=""
                    aria-label="Add from Team roster"
                    onChange={(e) => {
                      if (e.target.value) addCrewMemberFromRoster(e.target.value);
                      e.target.value = "";
                    }}
                  >
                    <option value="">+ From your Team roster...</option>
                    {teamMembers
                      .filter((tm) => tm.status !== "archived")
                      .map((tm) => (
                        <option key={tm.id} value={tm.id}>
                          {disambiguatedMemberLabel(tm, duplicateMemberNames)}
                          {!duplicateMemberNames.has((tm.name || "").trim().toLowerCase()) && tm.role ? ` \u00B7 ${tm.role}` : ""}
                        </option>
                      ))}
                  </select>
                )}
              </div>
              {summary.committed > 0 && (
                <span style={{ fontSize: 13, color: textMuted }}>
                  {`Committed ${moneyWhole(cur, summary.committed)} of ${moneyWhole(cur, summary.spendable)}`}
                </span>
              )}
            </>
          )}
        </div>
      )}

      {/* 5. Scope and timeline */}
      {hasBudget && (
        <div style={ui.card}>
          <h3 style={ui.cardTitle}>How big is the job?{showProBadge && <> <span style={styles.proBadge}>PRO</span></>}</h3>
          {!hasProAccess ? (
            <ProUpgradePrompt feature="Timeline estimation" inline />
          ) : (
            <>
              <div style={ui.grid(130)}>
                <PlannerField label="Length (seconds)">
                  <input style={ui.fullInput} inputMode="decimal" value={form.scope?.durationSeconds || ""} onChange={setScope("durationSeconds")} placeholder="15" />
                </PlannerField>
                <PlannerField label="Number of shots">
                  <input style={ui.fullInput} inputMode="decimal" value={form.scope?.estimatedShots || ""} onChange={setScope("estimatedShots")} placeholder="10" />
                </PlannerField>
                <PlannerField label="Main characters">
                  <input style={ui.fullInput} inputMode="decimal" value={form.scope?.characters || ""} onChange={setScope("characters")} placeholder="2" />
                </PlannerField>
              </div>
              <PlannerField label="How demanding is the animation?">
                <div style={ui.chips}>
                  {[["low", "Simple"], ["medium", "Medium"], ["high", "Complex"]].map(([id, label]) => (
                    <button key={id} type="button" style={{ ...styles.tabButton, ...((form.scope?.complexity || "low") === id ? styles.tabButtonActive : {}) }} onClick={() => setComplexity(id)}>
                      {label}
                    </button>
                  ))}
                </div>
              </PlannerField>
              <PlannerExpander label="More options">
                <div style={ui.grid(130)}>
                  <PlannerField label="Backgrounds">
                    <input style={ui.fullInput} inputMode="decimal" value={form.scope?.backgrounds || ""} onChange={setScope("backgrounds")} />
                  </PlannerField>
                </div>
                <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                  {[["complexMovement", "Complex movement"], ["heavyEffects", "Heavy effects"], ["cameraMovement", "Camera movement"], ["dialogueHeavy", "Lots of dialogue"]].map(([key, label]) => (
                    <label key={key} style={{ fontSize: 13, color: textMuted, display: "flex", alignItems: "center", gap: 6 }}>
                      <input type="checkbox" checked={!!form.scope?.[key]} onChange={setScope(key)} />
                      {label}
                    </label>
                  ))}
                </div>
              </PlannerExpander>

              <div style={ui.tile}>
                {summary.timeline ? (
                  <>
                    <span style={styles.label}>Estimated production</span>
                    <span style={ui.tileValue}>{`about ${summary.timeline.low}-${summary.timeline.high} working days`}</span>
                    {summary.deadlineRisk.state !== "unknown" && (
                      <span style={{ fontSize: 13, color: summary.deadlineRisk.state === "risk" ? "#FF8A8A" : summary.deadlineRisk.state === "tight" ? "#F2A65A" : "#3DDC84" }}>
                        {summary.deadlineRisk.state === "risk" && `Your deadline gives you ${summary.deadlineRisk.availableDays} working days. That looks too short.`}
                        {summary.deadlineRisk.state === "tight" && `Your deadline gives you ${summary.deadlineRisk.availableDays} working days. That's tight.`}
                        {summary.deadlineRisk.state === "healthy" && `Your deadline gives you ${summary.deadlineRisk.availableDays} working days. That looks comfortable.`}
                      </span>
                    )}
                    <span style={styles.fieldHint}>{`A rough guide from your shot count, ${summary.complexity.label.toLowerCase()} complexity${summary.complexity.factors.length ? ` (${summary.complexity.factors.join(", ")})` : ""} and team size. Not based on your past projects.`}</span>
                  </>
                ) : (
                  <span style={{ fontSize: 13.5, color: textMuted }}>Enter the number of shots to get a rough timeline.</span>
                )}
              </div>

              {summary.timeline && (
                <PlannerExpander label="See how the time splits up">
                  {summary.timeline.phases.map((phase) => (
                    <div key={phase.id} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span style={{ ...styles.fieldHint, width: 150, margin: 0 }}>{phase.label}</span>
                      <div style={{ ...ui.barTrack, flex: 1 }}><div style={{ height: "100%", width: `${phase.percent * 3}%`, maxWidth: "100%", background: teal, borderRadius: 999 }} /></div>
                      <span style={{ ...styles.fieldHint, width: 36, margin: 0, textAlign: "right" }}>{`${phase.percent}%`}</span>
                    </div>
                  ))}
                </PlannerExpander>
              )}
            </>
          )}
        </div>
      )}

      {/* Notes + actions */}
      <div style={ui.card}>
        <PlannerField label="Notes">
          <textarea style={{ ...styles.textarea, width: "100%", boxSizing: "border-box" }} rows={3} value={form.notes} onChange={set("notes")} placeholder="Anything worth remembering about this plan..." />
        </PlannerField>
        {saveMsg && <p role="alert" style={{ ...styles.fieldHint, color: "#FF9A9A" }}>{saveMsg}</p>}
        {convertedProject && (
          <p style={styles.fieldHint}>{`This plan has already been converted to project "${convertedProject.name}".`}</p>
        )}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <button
            style={styles.saveButton}
            onClick={async () => {
              setSaveMsg("");
              const r = await onSave({ ...form, name: form.name || "Untitled plan" });
              if (r && r.ok === false) setSaveMsg(r.message);
            }}
          >Save</button>
          {!isNew && (
            hasProAccess ? (
              <button
                style={styles.secondaryButton}
                disabled={!!form.convertedProjectId}
                onClick={async () => {
                  if (form.convertedProjectId) {
                    window.alert("This plan has already been converted to a project.");
                    return;
                  }
                  // The project is built from the saved plan, so save what's on screen first; stop if that fails.
                  setSaveMsg("");
                  const saved = await onSave({ ...form, name: form.name || "Untitled plan" });
                  if (saved && saved.ok === false) { setSaveMsg(saved.message); return; }
                  const result = await onConvertToProject({ ...form, name: form.name || "Untitled plan" });
                  if (result?.project) setForm({ ...form, status: "converted", convertedProjectId: result.project.id });
                  else if (result?.limitReached) window.alert(`Free plan is limited to ${FREE_PROJECT_LIMIT} active projects. Archive one or upgrade to Pro.`);
                  else if (result?.alreadyConverted) window.alert("This plan has already been converted to a project.");
                  else if (result?.error) window.alert(result.error.message || "Couldn't convert this plan to a project, please try again.");
                }}
              >
                {form.convertedProjectId ? "Already converted" : "Convert to Project"}
                {showProBadge && <> <span style={styles.proBadge}>PRO</span></>}
              </button>
            ) : (
              <button style={styles.secondaryButton} disabled title="Pro feature">
                Convert to Project <span style={styles.proBadge}>PRO</span>
              </button>
            )
          )}
          <div style={{ flex: 1 }} />
          <button style={styles.cancelButton} onClick={onClose}>Close</button>
        </div>
        {!isNew && (
          <PlannerExpander label="More actions">
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <button style={styles.secondaryButton} onClick={() => onDuplicate(form)}>Duplicate</button>
              {hasProAccess ? (
                <button style={styles.secondaryButton} onClick={() => onSaveAsTemplate(form)}>Save as Template{showProBadge && <> <span style={styles.proBadge}>PRO</span></>}</button>
              ) : (
                <button style={styles.secondaryButton} disabled title="Pro feature">Save as Template <span style={styles.proBadge}>PRO</span></button>
              )}
              <div style={{ flex: 1 }} />
              <button style={styles.deleteButton} onClick={() => onDelete(form.id)}>Delete plan</button>
            </div>
          </PlannerExpander>
        )}
      </div>
    </div>
  );
}

function TeamMemberEditor({ member, onCancel, onSave, onArchive, isNew, currencySymbol, saveError, paymentMethodOptions, teamMembers, cards, projects, studioName }) {
  const [form, setForm] = useState({ ...emptyTeamMember(), ...member });
  const [customSkill, setCustomSkill] = useState("");
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const cur = currencySymbol || "$";

  // Payment details and rate history live in their own tables (brief
  // §9/§12) and are fetched only when this specific member's editor is
  // open - never as part of the bulk roster load - so a normal roster
  // view never even receives this data over the wire.
  const [paymentDetails, setPaymentDetails] = useState({ accountHolderName: "", paymentDetails: "" });
  const [paymentDetailsLoaded, setPaymentDetailsLoaded] = useState(false);
  const [revealPaymentDetails, setRevealPaymentDetails] = useState(false);
  const [paymentSaveState, setPaymentSaveState] = useState("idle"); // idle | saving | saved | error
  const [rateHistory, setRateHistory] = useState([]);
  const [portfolioItems, setPortfolioItems] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [addingPortfolioItem, setAddingPortfolioItem] = useState(false);
  const [newPortfolioItem, setNewPortfolioItem] = useState(emptyPortfolioItem());
  const [addingReview, setAddingReview] = useState(false);
  const [newReview, setNewReview] = useState(emptyReview());
  const [subError, setSubError] = useState(""); // last portfolio/review save or delete failure

  useEffect(() => {
    if (isNew || !member.id) return;
    let cancelled = false;
    (async () => {
      const [paymentRes, historyRes, portfolioRes, reviewsRes] = await Promise.all([
        supabase.from("team_member_payment_details").select("*").eq("team_member_id", member.id).maybeSingle(),
        supabase
          .from("team_member_rate_history")
          .select("*")
          .eq("team_member_id", member.id)
          .order("effective_date", { ascending: false }),
        supabase
          .from("team_member_portfolio_items")
          .select("*")
          .eq("team_member_id", member.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("team_member_reviews")
          .select("*")
          .eq("team_member_id", member.id)
          .order("review_date", { ascending: false }),
      ]);
      if (cancelled) return;
      if (!paymentRes.error) {
        setPaymentDetails(paymentDetailsFromRow(paymentRes.data));
        setPaymentDetailsLoaded(true);
      }
      if (!historyRes.error) {
        setRateHistory((historyRes.data || []).map(rateHistoryFromRow));
      }
      if (!portfolioRes.error) {
        setPortfolioItems((portfolioRes.data || []).map(portfolioItemFromRow));
      }
      if (!reviewsRes.error) {
        setReviews((reviewsRes.data || []).map(reviewFromRow));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [member.id, isNew]);

  const savePaymentDetails = async () => {
    setPaymentSaveState("saving");
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const userId = session?.user?.id;
      const { error } = await supabase
        .from("team_member_payment_details")
        .upsert(paymentDetailsToRow(form.id, userId, paymentDetails));
      if (error) throw error;
      setPaymentSaveState("saved");
    } catch (e) {
      console.error("Saving payment details failed:", e);
      setPaymentSaveState("error");
    }
  };

  const savePortfolioItem = async () => {
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const userId = session?.user?.id;
      const { data: inserted, error } = await supabase
        .from("team_member_portfolio_items")
        .insert(portfolioItemToRow(form.id, userId, newPortfolioItem))
        .select()
        .single();
      if (error) throw error;
      setSubError("");
      setPortfolioItems([portfolioItemFromRow(inserted), ...portfolioItems]);
      setNewPortfolioItem(emptyPortfolioItem());
      setAddingPortfolioItem(false);
    } catch (e) {
      console.error("Saving portfolio item failed:", e);
      setSubError("Couldn't save that portfolio item. Try again.");
    }
  };

  const deletePortfolioItem = async (id) => {
    try {
      const { error } = await supabase.from("team_member_portfolio_items").delete().eq("id", id);
      if (error) throw error;
      setPortfolioItems(portfolioItems.filter((p) => p.id !== id));
    } catch (e) {
      console.error("Deleting portfolio item failed:", e);
      setSubError("Couldn't delete that portfolio item. Try again.");
    }
  };

  const saveReview = async () => {
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const userId = session?.user?.id;
      const { data: inserted, error } = await supabase
        .from("team_member_reviews")
        .insert(reviewToRow(form.id, userId, newReview))
        .select()
        .single();
      if (error) throw error;
      setSubError("");
      setReviews([reviewFromRow(inserted), ...reviews]);
      setNewReview(emptyReview());
      setAddingReview(false);
    } catch (e) {
      console.error("Saving review failed:", e);
      setSubError("Couldn't save that review. Try again.");
    }
  };

  const deleteReview = async (id) => {
    try {
      const { error } = await supabase.from("team_member_reviews").delete().eq("id", id);
      if (error) throw error;
      setReviews(reviews.filter((r) => r.id !== id));
    } catch (e) {
      console.error("Deleting review failed:", e);
      setSubError("Couldn't delete that review. Try again.");
    }
  };

  const toggleSkill = (skill) => {
    const has = (form.skills || []).includes(skill);
    setForm({
      ...form,
      skills: has ? form.skills.filter((s) => s !== skill) : [...(form.skills || []), skill],
    });
  };

  const addCustomSkill = () => {
    const trimmed = customSkill.trim();
    if (!trimmed || (form.skills || []).includes(trimmed)) {
      setCustomSkill("");
      return;
    }
    setForm({ ...form, skills: [...(form.skills || []), trimmed] });
    setCustomSkill("");
  };

  const extraSkills = (form.skills || []).filter((s) => !TEAM_SKILL_OPTIONS.includes(s));
  const dependability = dependabilityTier(form.dependabilityScore ?? 80);

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={styles.overlay} onClick={onCancel}>
      <div className="kf-modal" style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <span style={styles.modalTitle}>{isNew ? "New team member" : "Edit team member"}</span>
          <button style={styles.iconButton} onClick={onCancel}>
            <CloseIcon />
          </button>
        </div>

        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 12 }}>
          {TEAM_MEMBER_EDITOR_TABS.filter((tab) => !tab.requiresExisting || !isNew).map((tab) => (
            <button
              key={tab.id}
              type="button"
              style={{ ...styles.tabButton, ...(activeTab === tab.id ? styles.tabButtonActive : {}) }}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === "overview" && (
          <>
        <div style={styles.field}>
          <label style={styles.label}>Name</label>
          <input
            style={styles.input}
            value={form.name}
            onChange={set("name")}
            placeholder="e.g. Kevin Otieno"
            autoFocus
          />
          <p style={styles.fieldHint}>
            Match this exactly to the "Assigned to" name on shots to link their work here.
          </p>
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Role</label>
            <input
              style={styles.input}
              value={form.role}
              onChange={set("role")}
              placeholder="e.g. In-betweener"
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Department</label>
            <select style={styles.input} value={form.department || ""} onChange={set("department")}>
              <option value="">Unassigned</option>
              {TEAM_DEPARTMENT_OPTIONS.map((dept) => (
                <option key={dept} value={dept}>
                  {dept}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Email</label>
          <input
            style={styles.input}
            value={form.email}
            onChange={set("email")}
            placeholder="kevin@example.com"
          />
        </div>
          </>
        )}

        {activeTab === "skills" && (
          <>
        <div style={styles.fieldDivider}>Skills &amp; level</div>

        <div style={styles.field}>
          <label style={styles.label}>Skills</label>
          <div style={styles.reviewStatusRow}>
            {TEAM_SKILL_OPTIONS.map((skill) => {
              const active = (form.skills || []).includes(skill);
              return (
                <button
                  key={skill}
                  type="button"
                  style={active ? { ...styles.skillChip, ...styles.skillChipActive } : styles.skillChip}
                  onClick={() => toggleSkill(skill)}
                >
                  {skill}
                </button>
              );
            })}
            {extraSkills.map((skill) => (
              <button
                key={skill}
                type="button"
                style={{ ...styles.skillChip, ...styles.skillChipActive }}
                onClick={() => toggleSkill(skill)}
              >
                {skill}
              </button>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
            <input
              style={styles.input}
              value={customSkill}
              onChange={(e) => setCustomSkill(e.target.value)}
              placeholder="Add a custom skill..."
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addCustomSkill();
                }
              }}
            />
            <button type="button" style={styles.cancelButton} onClick={addCustomSkill}>
              Add
            </button>
          </div>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Skill level</label>
          <div style={styles.reviewStatusRow}>
            {[1, 2, 3, 4, 5].map((level) => {
              const active = Number(form.skillLevel) === level;
              return (
                <button
                  key={level}
                  type="button"
                  style={{
                    ...styles.reviewStatusButton,
                    borderColor: active ? teal : border,
                    color: active ? tealLight : textMuted,
                    background: active ? "rgba(47,191,166,0.14)" : "transparent",
                  }}
                  onClick={() => setForm({ ...form, skillLevel: level })}
                >
                  {level} &middot; {skillLevelLabel(level)}
                </button>
              );
            })}
          </div>
          <p style={styles.fieldHint}>
            A senior/expert isn't automatically the right pick for simple, repetitive work &mdash; this just
            tells the Planner what this person is capable of.
          </p>
        </div>
          </>
        )}

        {activeTab === "rates" && (
          <>
        <div style={styles.fieldDivider}>Rate</div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Rate type</label>
            <select style={styles.input} value={form.rateType || "hour"} onChange={set("rateType")}>
              {RATE_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Rate amount</label>
            <input
              style={styles.input}
              type="number"
              min="0"
              step="0.01"
              value={form.rateAmount || ""}
              onChange={set("rateAmount")}
              placeholder="e.g. 150"
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Currency</label>
            <input
              style={styles.input}
              value={form.rateCurrency || "$"}
              onChange={set("rateCurrency")}
              placeholder={cur}
            />
          </div>
        </div>
        {!isNew && rateHistory.length > 0 && (
          <div style={styles.field}>
            <label style={styles.label}>Rate history</label>
            <p style={styles.fieldHint}>
              Read-only record of past rates &mdash; changing the rate above only affects future assignments;
              it never rewrites what a past assignment was actually paid.
            </p>
            {rateHistory.slice(0, 5).map((h) => (
              <p key={h.id} style={styles.fieldHint}>
                {h.effectiveDate}: {h.rateCurrency}{formatMoney(h.rateAmount)} ({rateTypeLabel(h.rateType)})
              </p>
            ))}
          </div>
        )}
        <div style={styles.field}>
          <label style={styles.label}>Rate note (optional)</label>
          <input
            style={styles.input}
            value={form.rate}
            onChange={set("rate")}
            placeholder="e.g. negotiable, rush jobs only, $15/cut for simple inbetweens"
          />
          <p style={styles.fieldHint}>
            Used as a fallback label if no rate amount is set above, and useful for caveats the Planner
            can't calculate on its own.
          </p>
        </div>
          </>
        )}

        {activeTab === "freelancer" && (
          <>
        <div style={styles.fieldDivider}>Freelancer info</div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Member type</label>
            <select style={styles.input} value={form.memberType || "freelancer"} onChange={set("memberType")}>
              <option value="freelancer">Freelancer</option>
              <option value="internal">Internal</option>
            </select>
          </div>
        </div>
        {form.memberType === "freelancer" && (
          <>
            <div className="kf-field-row" style={styles.fieldRow}>
              <div style={styles.field}>
                <label style={styles.label}>Upwork rating (0&ndash;5)</label>
                <input
                  style={styles.input}
                  type="number"
                  min="0"
                  max="5"
                  step="0.1"
                  value={form.upworkRating ?? ""}
                  onChange={set("upworkRating")}
                  placeholder="e.g. 4.8"
                />
              </div>
              <div style={styles.field}>
                <label style={styles.label}>Review count</label>
                <input
                  style={styles.input}
                  type="number"
                  min="0"
                  value={form.upworkReviewCount ?? ""}
                  onChange={set("upworkReviewCount")}
                  placeholder="e.g. 32"
                />
              </div>
            </div>
            <p style={styles.fieldHint}>
              External reputation only &mdash; kept separate from this studio's own internal performance
              rating and never blended into it.
            </p>
          </>
        )}
          </>
        )}

        {activeTab === "nda" && !isNew && (
          <NdaTab member={form} studioName={studioName} styles={styles} />
        )}

        {activeTab === "payments" && (
          <>
        <div style={styles.fieldDivider}>Payments</div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Payment method</label>
            <select style={styles.input} value={form.paymentMethod || ""} onChange={set("paymentMethod")}>
              <option value="">Not set</option>
              {(paymentMethodOptions || []).map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Payment currency</label>
            <input
              style={styles.input}
              value={form.paymentCurrency || ""}
              onChange={set("paymentCurrency")}
              placeholder={cur}
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Payment country</label>
            <input style={styles.input} value={form.paymentCountry || ""} onChange={set("paymentCountry")} />
          </div>
        </div>

        {isNew ? (
          <p style={styles.fieldHint}>Save this member first, then come back to add payment account details.</p>
        ) : (
          <>
            <div style={styles.field}>
              <label style={styles.label}>Account holder name</label>
              <input
                style={styles.input}
                value={paymentDetails.accountHolderName}
                onChange={(e) => setPaymentDetails({ ...paymentDetails, accountHolderName: e.target.value })}
              />
            </div>
            <div style={styles.field}>
              <label style={styles.label}>Account / phone / IBAN details</label>
              {revealPaymentDetails ? (
                <input
                  style={styles.input}
                  value={paymentDetails.paymentDetails}
                  onChange={(e) => setPaymentDetails({ ...paymentDetails, paymentDetails: e.target.value })}
                  placeholder="e.g. M-Pesa number, IBAN, PayPal email"
                  autoFocus
                />
              ) : (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span style={styles.input}>
                    {paymentDetails.paymentDetails ? maskPaymentDetails(paymentDetails.paymentDetails) : "Not set"}
                  </span>
                  <button type="button" style={styles.secondaryButton} onClick={() => setRevealPaymentDetails(true)}>
                    {paymentDetails.paymentDetails ? "Edit" : "Add"}
                  </button>
                </div>
              )}
              <p style={styles.fieldHint}>
                Never shown on roster cards, and only fetched when this profile is opened &mdash; not as part
                of the normal roster list.
              </p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button type="button" style={styles.secondaryButton} onClick={savePaymentDetails} disabled={paymentSaveState === "saving"}>
                {paymentSaveState === "saving" ? "Saving\u2026" : "Save payment details"}
              </button>
              {paymentSaveState === "saved" && <span style={styles.fieldHint}>Saved.</span>}
              {paymentSaveState === "error" && (
                <span style={{ ...styles.fieldHint, color: "#FF4D4D" }}>Failed to save &mdash; try again.</span>
              )}
            </div>
          </>
        )}
          </>
        )}

        {activeTab === "availability" && (
          <>
        <div style={styles.fieldDivider}>Availability &amp; capacity</div>

        <div style={styles.field}>
          <label style={styles.label}>Availability</label>
          <div style={styles.reviewStatusRow}>
            {AVAILABILITY_OPTIONS.map((status) => {
              const active = form.availability === status;
              return (
                <button
                  key={status}
                  type="button"
                  style={{
                    ...styles.reviewStatusButton,
                    borderColor: active ? AVAILABILITY_COLORS[status] : border,
                    color: active ? AVAILABILITY_COLORS[status] : textMuted,
                    background: active ? `${AVAILABILITY_COLORS[status]}1a` : "transparent",
                  }}
                  onClick={() => setForm({ ...form, availability: status })}
                >
                  {AVAILABILITY_LABELS[status]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Available from</label>
            <input
              style={styles.input}
              type="date"
              value={form.availableStartDate || ""}
              onChange={set("availableStartDate")}
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Available until</label>
            <input
              style={styles.input}
              type="date"
              value={form.availableEndDate || ""}
              onChange={set("availableEndDate")}
            />
          </div>
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Max workload</label>
            <input
              style={styles.input}
              type="number"
              min="0"
              value={form.capacityValue || ""}
              onChange={set("capacityValue")}
              placeholder="e.g. 30"
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Capacity unit</label>
            <select style={styles.input} value={form.capacityUnit || "hours/week"} onChange={set("capacityUnit")}>
              {CAPACITY_UNIT_OPTIONS.map((unit) => (
                <option key={unit} value={unit}>
                  {unit}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div style={styles.fieldDivider}>Dependability &amp; speed</div>

        <div style={styles.field}>
          <label style={styles.label}>Dependability score (0-100)</label>
          <input
            style={styles.input}
            type="number"
            min="0"
            max="100"
            value={form.dependabilityScore ?? ""}
            onChange={set("dependabilityScore")}
            placeholder="e.g. 85"
          />
          <p style={{ ...styles.fieldHint, color: dependability.color }}>
            {dependability.label} &middot; 90-100 highly dependable, 75-89 reliable, 60-74 variable, below 60
            risky.
          </p>
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Default speed</label>
            <input
              style={styles.input}
              type="number"
              min="0"
              step="0.1"
              value={form.defaultSpeedValue || ""}
              onChange={set("defaultSpeedValue")}
              placeholder="e.g. 3"
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Unit</label>
            <input
              style={styles.input}
              value={form.defaultSpeedUnit || ""}
              onChange={set("defaultSpeedUnit")}
              placeholder="e.g. shots/day, seconds/day"
            />
          </div>
        </div>
        <p style={styles.fieldHint}>
          A starting estimate to use until there's enough completed-project history to calculate a real
          average &mdash; the Planner won't invent a track record that doesn't exist yet.
        </p>
          </>
        )}

        <div style={styles.field}>
          <label style={styles.label}>Notes</label>
          <textarea
            style={styles.textarea}
            value={form.notes}
            onChange={set("notes")}
            placeholder="Strengths, timezone, contact preferences..."
            rows={2}
          />
        </div>

        {!isNew && (
          <>
            {activeTab === "performance" && cards && projects && (() => {
              const { shots } = computeMemberShots(form, cards, projects, teamMembers);
              if (shots.length === 0) {
                return (
                  <>
                    <div style={styles.fieldDivider}>Work history</div>
                    <p style={styles.fieldHint}>No shots assigned to this person yet.</p>
                  </>
                );
              }
              const projectCounts = new Map();
              for (const s of shots) {
                projectCounts.set(s.projectName, (projectCounts.get(s.projectName) || 0) + 1);
              }
              const active = shots.filter((s) => s.reviewStatus !== "approved");
              const completed = shots.filter((s) => s.reviewStatus === "approved");
              return (
                <>
                  <div style={styles.fieldDivider}>Work history</div>
                  <p style={styles.fieldHint}>
                    {[...projectCounts.entries()].map(([name, n]) => `${name} (${n})`).join(", ")}
                  </p>
                  <p style={styles.fieldHint}>
                    {active.length} active {"\u00b7"} {completed.length} completed
                  </p>
                  {shots.slice(0, 8).map((s) => (
                    <div key={s.id} style={{ ...styles.invoiceAmountsRow, marginBottom: 2 }}>
                      <span style={styles.fieldHint}>
                        {s.title || "Untitled shot"} {"\u00b7"} {s.projectName}
                      </span>
                      <span style={{ ...styles.fieldHint, color: REVIEW_COLORS[s.reviewStatus] }}>
                        {REVIEW_LABELS[s.reviewStatus] || s.reviewStatus}
                        {s.assignedPaid ? " \u00b7 paid" : ""}
                      </span>
                    </div>
                  ))}
                  {shots.length > 8 && <p style={styles.fieldHint}>+{shots.length - 8} more</p>}
                </>
              );
            })()}

            <div style={{ display: activeTab === "portfolio" ? undefined : "none" }}>
            <div style={styles.fieldDivider}>Portfolio</div>
            {subError && <p role="alert" style={{ ...styles.fieldHint, color: "#FF9A9A" }}>{subError}</p>}
            {portfolioItems.length === 0 && !addingPortfolioItem && (
              <p style={styles.fieldHint}>No portfolio items yet.</p>
            )}
            {portfolioItems.map((item) => (
              <div key={item.id} style={{ ...styles.invoiceAmountsRow, marginBottom: 4 }}>
                <span style={styles.fieldHint}>
                  {item.title}
                  {item.rolePerformed ? ` \u00b7 ${item.rolePerformed}` : ""}
                  {item.projectCategory ? ` \u00b7 ${item.projectCategory}` : ""}
                  {item.externalUrl ? (
                    <>
                      {" "}
                      &middot;{" "}
                      <a href={item.externalUrl} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>
                        link
                      </a>
                    </>
                  ) : null}
                </span>
                <button type="button" style={styles.secondaryButton} onClick={() => deletePortfolioItem(item.id)}>
                  Remove
                </button>
              </div>
            ))}
            {addingPortfolioItem ? (
              <div style={{ border: "1px solid #2a3634", borderRadius: 8, padding: 10, marginTop: 6 }}>
                <div className="kf-field-row" style={styles.fieldRow}>
                  <div style={styles.field}>
                    <label style={styles.label}>Title</label>
                    <input
                      style={styles.input}
                      value={newPortfolioItem.title}
                      onChange={(e) => setNewPortfolioItem({ ...newPortfolioItem, title: e.target.value })}
                    />
                  </div>
                  <div style={styles.field}>
                    <label style={styles.label}>Role performed</label>
                    <input
                      style={styles.input}
                      value={newPortfolioItem.rolePerformed}
                      onChange={(e) => setNewPortfolioItem({ ...newPortfolioItem, rolePerformed: e.target.value })}
                    />
                  </div>
                </div>
                <div style={styles.field}>
                  <label style={styles.label}>Description</label>
                  <textarea
                    style={styles.textarea}
                    rows={2}
                    value={newPortfolioItem.description}
                    onChange={(e) => setNewPortfolioItem({ ...newPortfolioItem, description: e.target.value })}
                  />
                </div>
                <div className="kf-field-row" style={styles.fieldRow}>
                  <div style={styles.field}>
                    <label style={styles.label}>External URL</label>
                    <input
                      style={styles.input}
                      value={newPortfolioItem.externalUrl}
                      onChange={(e) => setNewPortfolioItem({ ...newPortfolioItem, externalUrl: e.target.value })}
                      placeholder="https://..."
                    />
                  </div>
                  <div style={styles.field}>
                    <label style={styles.label}>Category</label>
                    <input
                      style={styles.input}
                      value={newPortfolioItem.projectCategory}
                      onChange={(e) => setNewPortfolioItem({ ...newPortfolioItem, projectCategory: e.target.value })}
                    />
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                  <button type="button" style={styles.secondaryButton} onClick={() => setAddingPortfolioItem(false)}>
                    Cancel
                  </button>
                  <button type="button" style={styles.saveButton} onClick={savePortfolioItem}>
                    Add item
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" style={styles.secondaryButton} onClick={() => setAddingPortfolioItem(true)}>
                <PlusIcon /> Add portfolio item
              </button>
            )}
            </div>

            <div style={{ display: activeTab === "performance" ? undefined : "none" }}>
            <div style={styles.fieldDivider}>Performance</div>
            <p style={styles.fieldHint}>
              Studio rating {averageInternalRating(reviews) != null ? (
                <>
                  {starRating(averageInternalRating(reviews))} {averageInternalRating(reviews).toFixed(1)} (
                  {reviews.length} review{reviews.length === 1 ? "" : "s"})
                </>
              ) : (
                "No internal reviews yet"
              )}
              {" \u2014 kept separate from the Upwork rating above; neither is derived from the other."}
            </p>
            {reviews.map((r) => (
              <div key={r.id} style={{ ...styles.invoiceAmountsRow, marginBottom: 4 }}>
                <span style={styles.fieldHint}>
                  {starRating(r.rating)} {r.reviewDate}
                  {r.reviewer ? ` \u00b7 ${r.reviewer}` : ""}
                  {r.reviewText ? ` \u00b7 ${r.reviewText}` : ""}
                </span>
                <button type="button" style={styles.secondaryButton} onClick={() => deleteReview(r.id)}>
                  Remove
                </button>
              </div>
            ))}
            {subError && <p role="alert" style={{ ...styles.fieldHint, color: "#FF9A9A" }}>{subError}</p>}
            {addingReview ? (
              <div style={{ border: "1px solid #2a3634", borderRadius: 8, padding: 10, marginTop: 6 }}>
                <div className="kf-field-row" style={styles.fieldRow}>
                  <div style={styles.field}>
                    <label style={styles.label}>Rating</label>
                    <select
                      style={styles.input}
                      value={newReview.rating}
                      onChange={(e) => setNewReview({ ...newReview, rating: e.target.value })}
                    >
                      {[5, 4, 3, 2, 1].map((n) => (
                        <option key={n} value={n}>{n} star{n === 1 ? "" : "s"}</option>
                      ))}
                    </select>
                  </div>
                  <div style={styles.field}>
                    <label style={styles.label}>Reviewer</label>
                    <input
                      style={styles.input}
                      value={newReview.reviewer}
                      onChange={(e) => setNewReview({ ...newReview, reviewer: e.target.value })}
                    />
                  </div>
                </div>
                <div style={styles.field}>
                  <label style={styles.label}>Review</label>
                  <textarea
                    style={styles.textarea}
                    rows={2}
                    value={newReview.reviewText}
                    onChange={(e) => setNewReview({ ...newReview, reviewText: e.target.value })}
                  />
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                  <button type="button" style={styles.secondaryButton} onClick={() => setAddingReview(false)}>
                    Cancel
                  </button>
                  <button type="button" style={styles.saveButton} onClick={saveReview}>
                    Add review
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" style={styles.secondaryButton} onClick={() => setAddingReview(true)}>
                <PlusIcon /> Add review
              </button>
            )}
            </div>
          </>
        )}

        {saveError && (
          <p style={{ ...styles.fieldHint, color: "#FF4D4D" }} role="alert">
            {saveError}
          </p>
        )}

        <div className="kf-modal-footer" style={styles.modalFooter}>
          {!isNew && form.status !== "archived" && !confirmingArchive && (
            <button style={styles.deleteButton} onClick={() => setConfirmingArchive(true)}>
              <TrashIcon />
              Archive
            </button>
          )}
          {!isNew && confirmingArchive && (
            <>
              <span style={{ ...styles.fieldHint, marginRight: 8 }}>
                Archive {form.name || "this member"}? Their history is kept — this just removes them from
                the active roster and assignment lists.
              </span>
              <button style={styles.cancelButton} onClick={() => setConfirmingArchive(false)}>
                Never mind
              </button>
              <button style={styles.deleteButton} onClick={() => onArchive(form.id)}>
                <TrashIcon />
                Confirm archive
              </button>
            </>
          )}
          {!isNew && form.status === "archived" && (
            <span style={styles.fieldHint}>Archived{form.archivedAt ? ` ${new Date(form.archivedAt).toLocaleDateString()}` : ""}</span>
          )}
          <div style={{ flex: 1 }} />
          <button style={styles.cancelButton} onClick={onCancel}>
            Cancel
          </button>
          <button
            style={styles.saveButton}
            onClick={() => onSave({ ...form, name: form.name || "Untitled member" })}
          >
            Save member
          </button>
        </div>
      </div>
    </div>
  );
}

function InvoiceEditor({ invoice, onCancel, onSave, onDelete, isNew, currencySymbol, hasProAccess, showProBadge = !hasProAccess }) {
  const [form, setForm] = useState({ currency: currencySymbol || "$", amountMode: "manual", ...invoice });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const docType = form.docType || "invoice";
  const hasLineItems = form.amountMode === "items";
  const computedTotal = hasLineItems ? lineItemsTotal(form.lineItems) : parseMoney(form.amount);
  const balance = computedTotal - parseMoney(form.amountPaid);
  const cur = form.currency || currencySymbol || "$";

  useEffect(() => {
    if (!hasProAccess && form.currency !== (currencySymbol || "$")) {
      setForm((f) => ({ ...f, currency: currencySymbol || "$" }));
    }
  }, [hasProAccess]);

  const setLineItem = (idx, patch) => {
    const next = [...(form.lineItems || [])];
    next[idx] = { ...next[idx], ...patch };
    setForm({ ...form, lineItems: next });
  };

  const handlePickDocType = (targetType) => {
    setForm((f) => {
      // Only a still-unsaved document's number follows the type around -
      // once it's saved, switching the type shouldn't silently renumber
      // something that might already be on a document the client has.
      const nextNumber = isNew ? numberForDocType(f.invoiceNumber, targetType) || f.invoiceNumber : f.invoiceNumber;
      // A saved document keeps its payment fields: the ledger rejects edits to the paid amount/status of a posted
      // invoice, and that error used to surface as a confusing "edit the paid amount" message after a type change.
      if (!isNew) return { ...f, docType: targetType, invoiceNumber: nextNumber };
      if (targetType === "receipt") {
        const total = f.amountMode === "items" ? lineItemsTotal(f.lineItems) : parseMoney(f.amount);
        return {
          ...f,
          docType: targetType,
          invoiceNumber: nextNumber,
          status: "paid",
          amountPaid: f.amountPaid || String(total),
          paidDate: f.paidDate || todayInZone(),
        };
      }
      // Leaving Receipt on an unsaved document undoes what choosing Receipt filled in.
      if (f.docType === "receipt" && f.status === "paid") return { ...f, docType: targetType, invoiceNumber: nextNumber, status: "unpaid", amountPaid: "", paidDate: "" };
      return { ...f, docType: targetType, invoiceNumber: nextNumber };
    });
  };

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={styles.overlay} onClick={onCancel}>
      <div className="kf-modal" style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <span style={styles.modalTitle}>
            {isNew ? `New ${DOC_TYPES.find((t) => t.id === docType)?.label.toLowerCase() || "invoice"}` : "Edit document"}
          </span>
          <button style={styles.iconButton} onClick={onCancel}>
            <CloseIcon />
          </button>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Document type</label>
          <div style={styles.reviewStatusRow}>
            {DOC_TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                style={{
                  ...styles.reviewStatusButton,
                  borderColor: docType === t.id ? teal : border,
                  color: docType === t.id ? teal : textMuted,
                  background: docType === t.id ? "rgba(47,191,166,0.1)" : "transparent",
                }}
                onClick={() => handlePickDocType(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          {docType === "proforma" && (
            <p style={styles.fieldHint}>An advance payment request - not the final invoice yet.</p>
          )}
          {docType === "receipt" && (
            <p style={styles.fieldHint}>Confirms payment already received, so it won't ask Paid/Unpaid below.</p>
          )}
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>{docType === "invoice" ? "Invoice Ref. No." : "Document reference"}</label>
            <input
              style={styles.input}
              value={form.invoiceNumber}
              onChange={set("invoiceNumber")}
              placeholder="e.g. INV-0001"
              autoFocus
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>
              Currency {showProBadge && <span style={styles.proBadge}>PRO</span>}
            </label>
            {hasProAccess ? (
              <select style={styles.input} value={form.currency || "$"} onChange={set("currency")}>
                {CURRENCIES.map((c) => (
                  <option key={c.code} value={c.symbol}>
                    {c.label}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <p style={styles.fieldHint}>{currencySymbol} (studio default)</p>
                <p style={styles.fieldHint}>Multiple currencies are a Pro feature.</p>
              </>
            )}
          </div>
        </div>

        <div style={styles.field}>
          <label style={styles.label} htmlFor="invoice-client-language">Client language</label>
          <select id="invoice-client-language" style={styles.input} value={normalizeLang(form.language)} onChange={set("language")}>
            {DOC_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {languageLabel(l.code)}
              </option>
            ))}
          </select>
          <p style={styles.fieldHint}>
            {normalizeLang(form.language) === "ja"
              ? "The PDF and its payment page are sent to the client fully in Japanese. Text you type yourself (descriptions, payment instructions, footer note) is printed as written."
              : "The language of the PDF and of the payment page the client opens."}
          </p>
        </div>

        <div style={styles.field}>
          <label style={styles.label}>Amount mode</label>
          <div style={styles.reviewStatusRow}>
            <button
              type="button"
              style={{
                ...styles.reviewStatusButton,
                borderColor: !hasLineItems ? teal : border,
                color: !hasLineItems ? teal : textMuted,
                background: !hasLineItems ? "rgba(47,191,166,0.1)" : "transparent",
              }}
              onClick={() => setForm({ ...form, amountMode: "manual" })}
            >
              Single amount
            </button>
            <button
              type="button"
              style={{
                ...styles.reviewStatusButton,
                borderColor: hasLineItems ? teal : border,
                color: hasLineItems ? teal : textMuted,
                background: hasLineItems ? "rgba(47,191,166,0.1)" : "transparent",
              }}
              onClick={() =>
                setForm({
                  ...form,
                  amountMode: "items",
                  lineItems: form.lineItems && form.lineItems.length ? form.lineItems : [emptyLineItem()],
                })
              }
            >
              Line items
            </button>
          </div>
        </div>

        {hasLineItems ? (
          <div style={styles.field}>
            <label style={styles.label}>Line items</label>
            {(form.lineItems || []).map((li, idx) => (
              <div key={li.id} style={styles.lineItemRow}>
                <input
                  style={{ ...styles.input, flex: 3 }}
                  value={li.description}
                  onChange={(e) => setLineItem(idx, { description: e.target.value })}
                  placeholder="e.g. Genga -> douga cleanup, set 1"
                />
                <input
                  style={{ ...styles.input, flex: 1, minWidth: 50 }}
                  value={li.qty}
                  onChange={(e) => setLineItem(idx, { qty: e.target.value })}
                  placeholder="Qty"
                />
                <input
                  style={{ ...styles.input, flex: 1, minWidth: 70 }}
                  value={li.unitPrice}
                  onChange={(e) => setLineItem(idx, { unitPrice: e.target.value })}
                  placeholder="Unit price"
                />
                <span style={{ ...styles.fieldHint, minWidth: 70, textAlign: "right" }}>
                  {cur}{formatMoney(parseMoney(li.qty) * parseMoney(li.unitPrice))}
                </span>
                {form.lineItems.length > 1 && (
                  <button
                    type="button"
                    style={styles.iconButton}
                    onClick={() => setForm({ ...form, lineItems: form.lineItems.filter((_, i) => i !== idx) })}
                  >
                    <TrashIcon />
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              style={styles.addRevisionButton}
              onClick={() => setForm({ ...form, lineItems: [...(form.lineItems || []), emptyLineItem()] })}
            >
              + Add line
            </button>
          </div>
        ) : (
          <div style={styles.field}>
            <label style={styles.label}>Description</label>
            <textarea
              style={styles.textarea}
              value={form.description}
              onChange={set("description")}
              placeholder="e.g. Cleanup and compositing, Cuts 01-12"
              rows={2}
            />
          </div>
        )}

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Amount</label>
            <input
              style={styles.input}
              value={hasLineItems ? formatMoney(computedTotal) : form.amount}
              onChange={hasLineItems ? undefined : set("amount")}
              disabled={hasLineItems}
              placeholder="e.g. 500"
            />
            {hasLineItems && <p style={styles.fieldHint}>Calculated from line items above.</p>}
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Amount paid</label>
            <input
              style={styles.input}
              value={form.amountPaid}
              onChange={set("amountPaid")}
              placeholder="e.g. 0"
              disabled={!isNew}
              title={!isNew ? "Record payments in Finance > Sales" : undefined}
            />
            {!isNew && <p style={styles.fieldHint}>Payments are recorded in Finance &gt; Sales, so the books stay in step.</p>}
          </div>
        </div>

        <div className="kf-field-row" style={styles.fieldRow}>
          <div style={styles.field}>
            <label style={styles.label}>Issue date</label>
            <input
              style={styles.input}
              type="date"
              value={form.issueDate || ""}
              onChange={set("issueDate")}
            />
          </div>
          <div style={styles.field}>
            <label style={styles.label}>Due date</label>
            <input
              style={styles.input}
              type="date"
              value={form.dueDate || ""}
              onChange={set("dueDate")}
            />
          </div>
        </div>

        <p style={styles.fieldHint}>
          {docType === "receipt"
            ? `Amount received: ${cur}${formatMoney(parseMoney(form.amountPaid))}`
            : `Balance due: ${cur}${formatMoney(balance)}`}
        </p>

        {docType === "receipt" ? (
          <div style={styles.field}>
            <label style={styles.label}>Payment date</label>
            <input
              style={styles.input}
              type="date"
              value={form.paidDate || ""}
              onChange={set("paidDate")}
            />
          </div>
        ) : !isNew ? (
          <div style={styles.field}>
            <label style={styles.label}>Status</label>
            <p style={styles.fieldHint}>
              {form.status === "paid" ? "Paid." : parseMoney(form.amountPaid) > 0 ? "Partially paid." : "Unpaid."} Status follows the payments recorded in Finance &gt; Sales.
            </p>
          </div>
        ) : (
          <div style={styles.field}>
            <label style={styles.label}>Status</label>
            <div style={styles.reviewStatusRow}>
              <button
                type="button"
                style={{
                  ...styles.reviewStatusButton,
                  borderColor: form.status !== "paid" ? "#F2A65A" : border,
                  color: form.status !== "paid" ? "#F2A65A" : textMuted,
                  background: form.status !== "paid" ? "rgba(242,166,90,0.1)" : "transparent",
                }}
                onClick={() => setForm({ ...form, status: "unpaid" })}
              >
                {docType === "proforma" ? "Awaiting payment" : "Unpaid"}
              </button>
              <button
                type="button"
                style={{
                  ...styles.reviewStatusButton,
                  borderColor: form.status === "paid" ? "#3DDC84" : border,
                  color: form.status === "paid" ? "#3DDC84" : textMuted,
                  background: form.status === "paid" ? "rgba(61,220,132,0.1)" : "transparent",
                }}
                onClick={() =>
                  setForm({
                    ...form,
                    status: "paid",
                    amountPaid: hasLineItems ? String(computedTotal) : form.amount,
                    paidDate: form.paidDate || todayInZone(),
                  })
                }
              >
                Paid
              </button>
            </div>
          </div>
        )}

        <div className="kf-modal-footer" style={styles.modalFooter}>
          {!isNew && (
            <button
              style={styles.deleteButton}
              disabled={saving}
              onClick={() => {
                const paidNote = parseMoney(form.amountPaid) > 0 ? " It has payments recorded against it." : "";
                if (window.confirm(`Delete ${form.invoiceNumber || "this document"}?${paidNote} This can't be undone.`)) onDelete(form.id);
              }}
            >
              <TrashIcon />
              Delete
            </button>
          )}
          <div style={{ flex: 1 }} />
          {formError && <span role="alert" style={{ ...styles.fieldHint, color: "#FF8A8A", flexBasis: "100%", order: -1 }}>{formError}</span>}
          <button style={styles.cancelButton} onClick={onCancel}>
            Cancel
          </button>
          <button
            style={{ ...styles.saveButton, opacity: saving ? 0.6 : 1 }}
            disabled={saving}
            onClick={async () => {
              if (saving) return;
              const ref = String(form.invoiceNumber || "").trim();
              const problem = !ref ? "Enter a reference number."
                : !(computedTotal > 0) ? "Enter an amount greater than zero."
                : parseMoney(form.amountPaid) < 0 ? "Amount paid can't be negative."
                : parseMoney(form.amountPaid) > computedTotal + 0.005 ? "Amount paid is more than the total."
                : !form.issueDate ? "Choose an issue date."
                : form.dueDate && form.dueDate < form.issueDate ? "The due date is before the issue date."
                : "";
              if (problem) { setFormError(problem); return; }
              setFormError(""); setSaving(true);
              try {
                await onSave({ ...form, invoiceNumber: ref, amount: hasLineItems ? String(computedTotal) : form.amount });
              } finally { setSaving(false); }
            }}
          >
            Save {DOC_TYPES.find((t) => t.id === docType)?.label.toLowerCase() || "invoice"}
          </button>
        </div>
      </div>
    </div>
  );
}

function MilestoneModal({ totalBudget, onCancel, onCreate, defaultPercentages, currencySymbol }) {
  const cur = currencySymbol || "$";
  const [percentages, setPercentages] = useState(
    (defaultPercentages && defaultPercentages.length >= 2 && defaultPercentages.length <= 6 ? defaultPercentages : MILESTONE_DEFAULTS).map(String)
  );
  const totalPercent = percentages.reduce((sum, p) => sum + (parseFloat(p) || 0), 0);
  const milestoneAmounts = splitMilestoneAmounts(totalBudget, percentages);
  const setPct = (i) => (e) => {
    const next = [...percentages];
    next[i] = e.target.value;
    setPercentages(next);
  };
  const splitEvenly = (n) => {
    const base = Math.floor((10000 / n)) / 100;
    const next = Array.from({ length: n }, () => base);
    next[n - 1] = Math.round((100 - base * (n - 1)) * 100) / 100; // last one absorbs the rounding
    setPercentages(next.map(String));
  };
  const count = percentages.length;

  return (
    <div className="kf-modal-overlay" role="dialog" aria-modal="true" style={styles.overlay} onClick={onCancel}>
      <div className="kf-modal" style={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <span style={styles.modalTitle}>Set up milestone payments</span>
          <button style={styles.iconButton} onClick={onCancel}>
            <CloseIcon />
          </button>
        </div>

        <p style={styles.fieldHint}>
          Splits the project's {cur}{formatMoney(totalBudget)} budget into invoices.
        </p>

        {percentages.map((_, i) => (
          <div key={i} style={styles.fieldRow}>
            <div style={styles.field}>
              <label style={styles.label}>{milestoneLabel(i, count)}</label>
              <input
                style={styles.input}
                type="number"
                min="0"
                max="100"
                value={percentages[i]}
                onChange={setPct(i)}
              />
            </div>
            <div style={styles.field}>
              <label style={styles.label}>Amount</label>
              <input
                style={styles.input}
                value={`${cur}${formatMoney(milestoneAmounts[i])}`}
                disabled
              />
            </div>
          </div>
        ))}

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {count < 6 && (
            <button type="button" style={styles.addRevisionButton} onClick={() => setPercentages([...percentages, "0"])}>
              + Add milestone
            </button>
          )}
          {count > 2 && (
            <button type="button" style={styles.addRevisionButton} onClick={() => setPercentages(percentages.slice(0, -1))}>
              Remove last
            </button>
          )}
          <button type="button" style={styles.addRevisionButton} onClick={() => splitEvenly(count)}>
            Split evenly
          </button>
        </div>

        <p style={{ ...styles.fieldHint, color: Math.abs(totalPercent - 100) < 0.005 ? "#3DDC84" : "#F2A65A" }}>
          Total: {Math.round(totalPercent * 100) / 100}%{Math.abs(totalPercent - 100) >= 0.005 ? " — doesn't add up to 100%, invoices will use these amounts anyway" : ""}
        </p>

        <div className="kf-modal-footer" style={styles.modalFooter}>
          <div style={{ flex: 1 }} />
          <button style={styles.cancelButton} onClick={onCancel}>
            Cancel
          </button>
          <button style={styles.saveButton} onClick={() => onCreate(percentages)}>
            Create invoices
          </button>
        </div>
      </div>
    </div>
  );
}

const fontImport = `
@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Inter:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap');

* {
  box-sizing: border-box;
}

::-webkit-scrollbar {
  width: 9px;
  height: 9px;
}
::-webkit-scrollbar-track {
  background: transparent;
}
::-webkit-scrollbar-thumb {
  background: #33414a;
  border-radius: 999px;
}
::-webkit-scrollbar-thumb:hover {
  background: #3d4d57;
}

input, textarea, select {
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
input:focus, textarea:focus, select:focus {
  outline: none;
  border-color: #2FBFA6 !important;
  box-shadow: 0 0 0 3px rgba(47,191,166,0.16);
}

button {
  transition: filter 0.15s ease, transform 0.08s ease, box-shadow 0.15s ease;
}
button:hover:not(:disabled) {
  filter: brightness(1.08);
}
button:active:not(:disabled) {
  transform: scale(0.97);
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

a {
  transition: opacity 0.15s ease;
}
a:hover {
  opacity: 0.82;
}

.kf-card {
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}
.kf-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 16px 40px rgba(0,0,0,0.45), 0 4px 12px rgba(0,0,0,0.3);
}

/* Dashboard: compact Tasks column on the left. The card is absolutely filled into
   its column so it can never make the row taller; its list scrolls inside it. */
.kf-dash-body {
  display: flex;
  gap: 12px;
  flex: 1;
}
.kf-clock-pill, .kf-clock-pill span { color: #fff; }
.kf-clock-pill button { color: #fff; }
#kf-clock-slot:empty { display: none; }
.kf-clock-pill .kf-clock-btn:first-of-type { margin-left: auto; }
.kf-clock-btn { border: none !important; font-weight: 700 !important; letter-spacing: 0.01em; border-radius: 8px !important; }
.kf-clock-in { background: #2FBFA6 !important; color: #0b2a25 !important; }
.kf-clock-out { background: #DC2626 !important; color: #fff !important; }
.kf-clock-pause { background: #fff !important; color: #5b3de0 !important; }
.kf-focus-link { background: #2FBFA6 !important; color: #14191c !important; border: none !important; border-radius: 8px !important; padding: 5px 11px !important; font-weight: 700 !important; cursor: pointer; }
.kf-focus-link:hover { filter: brightness(1.06); }
.kf-focus-input { background: rgba(255,255,255,0.05); border: 1px solid #2a3338; border-radius: 12px; color: #EDEAE3; font-family: 'Space Grotesk', sans-serif; font-weight: 800; font-size: 20px; width: 100%; box-sizing: border-box; padding: 4px 0; text-align: left; background: transparent; border: none; outline: none; }
.kf-focus-input:focus { color: #fff; }
.kf-dash-two {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  gap: 22px;
  flex: 1;
  min-width: 0;
  align-items: start;
}
@media (max-width: 1500px) {
  .kf-dash-two { grid-template-columns: minmax(0, 1fr); }
}
.kf-dash-tasks {
  position: relative;
  flex: 0 0 clamp(290px, 24vw, 350px);
  min-width: 0;
}
.kf-tasks-card {
  position: absolute;
  inset: 0;
}
.kf-tasks-card:hover {
  transform: none;
}
.kf-tasks-list {
  flex: 1 1 auto;
  min-height: 0;
}
@media (max-width: 1180px) {
  .kf-dash-body {
    flex-direction: column;
  }
  .kf-dash-tasks {
    flex: none;
    position: static;
  }
  .kf-tasks-card {
    position: static;
  }
  .kf-tasks-list {
    flex: none;
    max-height: clamp(200px, 38vh, 340px);
  }
}

@keyframes kf-spin {
  to { transform: rotate(360deg); }
}
.kf-spin {
  animation: kf-spin 0.8s linear infinite;
  transform-origin: center;
}

@keyframes kf-tutorial-pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(47,191,166,0.55); }
  50% { box-shadow: 0 0 0 8px rgba(47,191,166,0); }
}
.kf-tutorial-highlight {
  position: relative;
  z-index: 101;
  border-color: #2FBFA6 !important;
  color: #7FE0D0 !important;
  animation: kf-tutorial-pulse 1.4s ease-in-out infinite;
}
`;

const ink = "#14191c";
const inkSoft = "#1c2327";
const inkElevated = "#232b30";
const paper = "#EDEAE3";
const teal = "#2FBFA6";
const tealLight = "#7FE0D0";
const border = "#2a3338";
const textMuted = "#8b9a98";
// Amber, not red: overtime is worth spotting at a glance, but it isn't an error.
const OVERTIME_COLOR = "#F2A65A";
const shadowSoft = "0 1px 3px rgba(0,0,0,0.24), 0 1px 2px rgba(0,0,0,0.16)";
const shadowLifted = "0 12px 32px rgba(0,0,0,0.4), 0 2px 8px rgba(0,0,0,0.24)";
const shadowGlow = "0 4px 14px rgba(47,191,166,0.28)";

const styles = {
  app: {
    minHeight: "100vh",
    background: ink,
    color: paper,
    fontFamily: "'Inter', sans-serif",
    display: "flex",
    flexDirection: "column",
  },
  loadingScreen: {
    minHeight: "100vh",
    background: ink,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: teal,
  },
  loadingClap: {
    animation: "pulse 1.4s ease-in-out infinite",
  },
  lockScreen: {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    padding: "40px 24px",
    textAlign: "center",
  },
  lockForm: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    width: "100%",
    maxWidth: 320,
    marginTop: 4,
  },
  lockError: {
    color: "#E07A5F",
    fontSize: 12.5,
    margin: 0,
    maxWidth: 320,
  },
  lockNotice: {
    color: tealLight,
    fontSize: 12.5,
    margin: 0,
    maxWidth: 320,
  },
  googleButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    width: "100%",
    maxWidth: 320,
    background: "#ffffff",
    color: "#1f2623",
    border: "none",
    borderRadius: 999,
    padding: "11px 18px",
    fontSize: 13.5,
    fontWeight: 600,
    fontFamily: "'Inter', sans-serif",
    cursor: "pointer",
  },
  dividerRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    width: "100%",
    maxWidth: 320,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    background: border,
  },
  dividerText: {
    fontSize: 11.5,
    color: textMuted,
    fontFamily: "'Inter', sans-serif",
  },
  switchModeButton: {
    background: "transparent",
    border: "none",
    color: teal,
    fontSize: 12.5,
    cursor: "pointer",
    marginTop: 4,
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "16px 28px",
    borderBottom: `1px solid ${border}`,
    flexWrap: "wrap",
    gap: 12,
  },
  headerLeft: {
    display: "flex",
    alignItems: "center",
    gap: 12,
  },
  logoMark: {
    width: 38,
    height: 38,
    borderRadius: 10,
    background: "rgba(47,191,166,0.14)",
    border: "1px solid rgba(47,191,166,0.3)",
    color: teal,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  backButton: {
    width: 38,
    height: 38,
    borderRadius: 10,
    background: "rgba(255,255,255,0.05)",
    border: `1px solid ${border}`,
    color: paper,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    flexShrink: 0,
  },
  title: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 20,
    fontWeight: 700,
    margin: 0,
    letterSpacing: "-0.015em",
  },
  subtitle: {
    fontSize: 12.5,
    color: textMuted,
    margin: "2px 0 0",
    fontFamily: "'Inter', sans-serif",
  },
  headerRight: {
    display: "flex",
    alignItems: "center",
    gap: 14,
  },
  saveIndicator: {
    fontSize: 12,
    color: textMuted,
    fontFamily: "'Inter', sans-serif",
    minWidth: 60,
    textAlign: "right",
  },
  newButton: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    background: teal,
    color: ink,
    border: "none",
    borderRadius: 8,
    padding: "9px 16px",
    fontSize: 13.5,
    fontWeight: 600,
    fontFamily: "'Inter', sans-serif",
    cursor: "pointer",
  },
  iconButtonGhost: {
    width: 36,
    height: 36,
    borderRadius: 8,
    background: "rgba(255,255,255,0.05)",
    border: `1px solid ${border}`,
    color: paper,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    flexShrink: 0,
  },
  importToast: {
    margin: "0 28px 14px",
    background: "rgba(47,191,166,0.1)",
    border: `1px solid ${teal}`,
    color: tealLight,
    borderRadius: 10,
    padding: "10px 14px",
    fontSize: 12.5,
    fontFamily: "'Inter', sans-serif",
  },
  progressBar: {
    padding: "0 28px 18px",
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  progressLabelRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "baseline",
  },
  progressLabel: {
    fontSize: 12.5,
    color: textMuted,
  },
  progressPercent: {
    fontSize: 13,
    fontFamily: "'Inter', sans-serif",
    color: teal,
    fontWeight: 500,
  },
  progressTrack: {
    height: 6,
    borderRadius: 999,
    background: "rgba(255,255,255,0.06)",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 999,
    background: `linear-gradient(90deg, ${teal}, ${tealLight})`,
    transition: "width 0.3s ease",
  },
  projectsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
    gap: 14,
    padding: "6px 28px 32px",
  },
  projectsEmpty: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    padding: "60px 20px",
    color: textMuted,
  },
  projectsEmptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 16,
    background: "rgba(47,191,166,0.1)",
    border: "1px solid rgba(47,191,166,0.22)",
    color: teal,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  projectsEmptyText: {
    fontSize: 14,
    margin: 0,
  },
  projectCard: {
    background: inkSoft,
    border: `1px solid ${border}`,
    borderRadius: 12,
    padding: 16,
    display: "flex",
    flexDirection: "column",
    gap: 10,
    cursor: "pointer",
  },
  projectCardArchived: {
    opacity: 0.6,
  },
  projectCardTop: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  },
  projectCardMeta: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    flexWrap: "nowrap",
    overflow: "hidden",
  },
  projectCardActions: {
    display: "flex",
    gap: 4,
    alignItems: "center",
    flexShrink: 0,
    justifyContent: "flex-end",
  },
  archiveSection: {
    padding: "8px 0 32px",
    display: "flex",
    flexDirection: "column",
    gap: 14,
  },
  archiveToggle: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    alignSelf: "flex-start",
    marginLeft: 28,
    background: "transparent",
    border: `1px solid ${border}`,
    borderRadius: 999,
    color: textMuted,
    fontSize: 12.5,
    padding: "8px 14px",
    cursor: "pointer",
    fontFamily: "'Inter', sans-serif",
  },
  invoicesWrap: {
    padding: "0 28px 32px",
    display: "flex",
    flexDirection: "column",
    gap: 20,
  },
  settingsPageWrap: {
    padding: "8px 28px 32px",
    display: "flex",
    flexDirection: "column",
    gap: 20,
  },
  settingsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
    gap: 18,
    alignItems: "start",
  },
  settingsSection: {
    background: inkSoft,
    border: `1px solid ${border}`,
    borderRadius: 16,
    padding: 20,
    display: "flex",
    flexDirection: "column",
    gap: 16,
    boxShadow: shadowSoft,
  },
  settingsSectionTitle: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 14,
    fontWeight: 600,
    color: paper,
    margin: 0,
    paddingBottom: 4,
    borderBottom: `1px solid ${border}`,
  },
  settingsFooterBar: {
    display: "flex",
    justifyContent: "flex-end",
    position: "sticky",
    bottom: 0,
    background: ink,
    borderTop: `1px solid ${border}`,
    padding: "14px 0 4px",
  },
  greetingTitle: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 24,
    fontWeight: 700,
    margin: 0,
    letterSpacing: "-0.015em",
    color: paper,
    display: "flex",
    alignItems: "center",
    gap: 8,
  },
  studioTimeActionsRow: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    marginTop: 8,
    flexWrap: "wrap",
  },
  studioTimeValue: {
    fontFamily: "'IBM Plex Mono', monospace",
    fontSize: 20,
    fontWeight: 600,
    color: paper,
    letterSpacing: "0.02em",
    marginTop: 2,
  },
  studioTimeStatus: {
    display: "flex",
    alignItems: "center",
    gap: 5,
    fontSize: 10.5,
    color: "#3DDC84",
    fontWeight: 600,
    fontFamily: "'Inter', sans-serif",
    margin: "3px 0 0",
  },
  studioTimeStatusDot: {
    width: 7,
    height: 7,
    borderRadius: "50%",
    background: "#3DDC84",
    boxShadow: "0 0 6px rgba(61,220,132,0.6)",
    flexShrink: 0,
  },
  pomodoroLinkButton: {
    background: "transparent",
    border: "none",
    color: teal,
    fontSize: 12.5,
    fontFamily: "'Inter', sans-serif",
    cursor: "pointer",
    padding: "10px 0",
  },
  pomodoroSetup: {
    marginTop: 6,
    padding: 14,
    width: 320,
    maxWidth: "100%",
    boxSizing: "border-box",
    borderRadius: 22,
    border: `1px solid ${border}`,
    background: inkSoft,
    display: "flex",
    flexDirection: "column",
    gap: 10,
    boxShadow: "0 10px 26px rgba(0,0,0,0.28)",
  },
  pomodoroSetupTitle: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 15,
    fontWeight: 800,
    color: paper,
    textAlign: "left",
  },
  pomodoroSetupGrid: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: 8,
  },
  pomodoroField: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    padding: "10px 12px",
    borderRadius: 18,
    cursor: "text",
    textAlign: "left",
    boxShadow: "0 6px 14px rgba(0,0,0,0.22)",
  },
  pomodoroFieldLabel: {
    fontSize: 11.5,
    fontWeight: 700,
    color: "rgba(255,255,255,0.92)",
    fontFamily: "'Space Grotesk', sans-serif",
  },
  pomodoroStartButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    border: "none",
    borderRadius: 999,
    padding: "10px 14px",
    fontSize: 13,
    fontWeight: 800,
    fontFamily: "'Space Grotesk', sans-serif",
    color: "#fff",
    background: "linear-gradient(135deg, #6A47F2 0%, #9174FB 100%)",
    cursor: "pointer",
    boxShadow: "0 6px 16px rgba(106,71,242,0.35)",
  },
  pomodoroControls: {
    display: "flex",
    gap: 6,
    marginTop: 8,
  },
  pomodoroSecondaryButton: {
    background: "transparent",
    border: `1px solid ${border}`,
    borderRadius: 999,
    color: textMuted,
    padding: "5px 10px",
    fontSize: 11,
    fontFamily: "'Inter', sans-serif",
    cursor: "pointer",
  },
  pipContent: {
    padding: 0,
    width: "100%",
    height: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: paper,
    fontFamily: "'Inter', sans-serif",
  },
  // Sized for the 180x180 pop-out window itself: no card chrome, no status
  // line, just the number and one action, centered with minimal margin
  // around the content instead of card padding meant for a much bigger
  // surface.
  pipInner: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  pipValue: {
    fontFamily: "'IBM Plex Mono', monospace",
    fontSize: 26,
    fontWeight: 600,
    color: paper,
    letterSpacing: 0.5,
  },
  pipButtonRow: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 6,
  },
  // Pause/Stop for a running focus session - same look as the dashboard clock pill
  // (white Pause, red-gradient Stop). Inline so they also render in the pop-out window.
  themedPauseButton: {
    border: "none",
    borderRadius: 999,
    background: "#fff",
    color: "#5b3de0",
    padding: "4px 11px",
    fontSize: 11.5,
    fontWeight: 800,
    fontFamily: "'Inter', sans-serif",
    boxShadow: "0 3px 10px rgba(0,0,0,0.25)",
    cursor: "pointer",
  },
  themedStopButton: {
    border: "none",
    borderRadius: 999,
    background: "linear-gradient(135deg, #DC2626 0%, #F87171 100%)",
    color: "#fff",
    padding: "4px 11px",
    fontSize: 11.5,
    fontWeight: 800,
    fontFamily: "'Inter', sans-serif",
    boxShadow: "0 3px 10px rgba(0,0,0,0.25)",
    cursor: "pointer",
  },
  pipButton: {
    background: "transparent",
    border: `1px solid ${border}`,
    borderRadius: 999,
    color: textMuted,
    padding: "5px 16px",
    fontSize: 12,
    fontFamily: "'Inter', sans-serif",
    cursor: "pointer",
  },
  dayBreakdownList: {
    marginTop: 8,
    display: "flex",
    flexDirection: "column",
    border: `1px solid ${border}`,
    borderRadius: 12,
    overflowY: "auto",
    maxHeight: 260,
  },
  dayBreakdownRow: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 10,
    padding: "7px 12px",
    borderBottom: `1px solid ${border}`,
    fontSize: 13,
  },
  dayBreakdownDay: {
    color: textMuted,
    display: "flex",
    alignItems: "baseline",
    gap: 6,
  },
  dayBreakdownDayToday: {
    color: tealLight,
    fontWeight: 600,
  },
  dayBreakdownValues: {
    display: "flex",
    alignItems: "baseline",
    gap: 8,
    flexWrap: "wrap",
    justifyContent: "flex-end",
  },
  dayBreakdownHours: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontWeight: 600,
    color: paper,
  },
  dayBreakdownHoursZero: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontWeight: 600,
    color: textMuted,
  },
  dayBreakdownOvertime: {
    fontSize: 11.5,
    fontWeight: 600,
    color: OVERTIME_COLOR,
  },
  dayBreakdownShortfall: {
    fontSize: 11.5,
    color: textMuted,
  },
  dayBreakdownNote: {
    fontSize: 11,
    color: textMuted,
  },
  dayBreakdownFuture: {
    color: textMuted,
    opacity: 0.6,
  },
  summaryStatsRow: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
    gap: 16,
  },
  summaryStat: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
  },
  summaryStatValue: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 18,
    fontWeight: 600,
    color: paper,
  },
  summaryStatHint: {
    fontSize: 10.5,
    color: textMuted,
    lineHeight: 1.35,
  },
  budgetSummaryRow: {
    display: "flex",
    gap: 14,
    flexWrap: "wrap",
  },
  dashboardGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))",
    gap: 14,
  },

  // ---------------------------------------------------------------------
  // Compact "at a glance" dashboard — designed to fit within the viewport
  // on desktop with no page scroll. Long lists (Needs Attention, Near
  // Deadline) scroll within their own card instead of the whole page
  // growing. See dashboardCardHeaderRow -> dashboardCardHeader for labels.
  // ---------------------------------------------------------------------
  dashboardShell: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    padding: "14px 24px 16px",
    height: "calc(100vh - 130px)",
    minHeight: 520,
    overflowX: "hidden",
    overflowY: "auto",
  },
  dashboardTopStrip: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 10,
    flexShrink: 0,
  },
  dashboardGreetingCompact: {
    display: "flex",
    alignItems: "baseline",
    gap: 10,
    flexWrap: "wrap",
  },
  dashboardGreetingCompactTitle: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 18,
    fontWeight: 600,
    color: paper,
  },
  dashboardGreetingCompactDate: {
    fontSize: 12,
    color: textMuted,
  },
  // Right-aligned to match the original layout: this renders as its own
  // full-width row between the header and the tabs (see the mount comment
  // at its call site), so without an explicit right alignment here it just
  // falls to the block's natural left edge - which is what was squeezing
  // it left. flex-end on both axes keeps the pill and any error/notice
  // text under it flush to the right edge instead.
  studioTimeCompactWrap: {
    position: "relative",
    zIndex: 40,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: 6,
    width: "100%",
    padding: "0 28px",
    marginTop: 10,
  },
  studioTimeCompact: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "5px 6px 5px 14px",
    borderRadius: 999,
    border: "none",
    background: "linear-gradient(135deg, #6A47F2 0%, #9174FB 100%)",
    color: "#fff",
    boxShadow: "0 6px 16px rgba(106,71,242,0.35)",
  },
  studioTimeCompactWrapInline: {
    position: "relative",
    zIndex: 40,
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: 4,
    width: "100%",
  },
  studioTimeCompactCard: {
    width: "100%",
    boxSizing: "border-box",
    flexWrap: "wrap",
    borderRadius: 22,
    padding: "10px 12px 10px 16px",
    gap: 10,
  },
  studioTimeCompactActive: {
    boxShadow: "0 0 0 2px rgba(74,222,128,0.7), 0 6px 16px rgba(106,71,242,0.35)",
  },
  studioTimeCompactValue: {
    fontFamily: "'IBM Plex Mono', monospace",
    fontSize: 13,
    fontWeight: 700,
    color: "#fff",
    minWidth: 62,
  },
  dashboardCompactButton: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    fontSize: 11.5,
    fontWeight: 600,
    padding: "5px 10px",
    borderRadius: 999,
    border: "none",
    background: teal,
    color: "#08211c",
    cursor: "pointer",
  },
  dashboardGroupGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: 14,
    flexShrink: 0,
    alignItems: "stretch",
  },
  dashboardKpiStrip: {
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    gap: 10,
    flexShrink: 0,
  },
  dashboardKpiTile: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    padding: "10px 12px",
    borderRadius: 12,
  },
  dashboardKpiTop: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 2,
  },
  dashboardKpiIcon: {
    width: 26,
    height: 26,
    borderRadius: 8,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  dashboardKpiValue: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 19,
    fontWeight: 700,
    color: paper,
    lineHeight: 1.1,
  },
  dashboardKpiLabel: {
    fontSize: 11,
    color: textMuted,
  },
  dashboardKpiSub: {
    fontSize: 10.5,
    color: textMuted,
  },
  dashboardBody: {
    // Row holding the Tasks column and the overview grid (layout classes: .kf-dash-body).
    minHeight: 380, // keeps the business overview readable
  },
  dashboardMainGrid: {
    display: "grid",
    gridTemplateColumns: "1.15fr 1fr 0.9fr",
    gap: 12,
    flex: 1,
    minWidth: 0,
    minHeight: 380, // keeps the business overview readable next to the Tasks column
  },
  dashboardCol: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    minHeight: 0,
  },
  dashboardCard: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    padding: "12px 14px",
    borderRadius: 14,
    border: `1px solid ${border}`,
    background: inkSoft,
  },
  dashboardCardHeaderRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexShrink: 0,
    marginBottom: 6,
  },
  // Plain heading treatment, matching columnLabel (the Kanban column
  // headers) elsewhere in the app - normal weight, paper color, no
  // uppercase/letter-spacing/monospace/bright-teal combination. That
  // combination is what read as a decorative "glowing" header; this is
  // the same plain style the rest of the dashboard already uses for
  // section titles.
  dashboardCardHeader: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 13,
    fontWeight: 600,
    color: paper,
  },
  dashboardCardHeaderHint: {
    fontSize: 11,
    color: textMuted,
    margin: 0,
  },
  dashboardChartFill: {
    flex: 1,
    minHeight: 0,
  },
  dashboardPeriodSelect: {
    background: "#171d20",
    border: `1px solid ${border}`,
    borderRadius: 6,
    padding: "3px 6px",
    color: textMuted,
    fontSize: 10.5,
    fontFamily: "'Inter', sans-serif",
    outline: "none",
    cursor: "pointer",
    flexShrink: 0,
  },
  dashboardSuccessBig: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 30,
    fontWeight: 700,
    color: teal,
    lineHeight: 1.1,
  },
  dashboardRateRow: {
    display: "flex",
    alignItems: "baseline",
    flexWrap: "wrap",
    gap: 8,
    rowGap: 4,
  },
  dashboardWinRateBadge: {
    fontSize: 11.5,
    fontWeight: 600,
    color: "#4A90D9",
    background: "rgba(74,144,217,0.12)",
    borderRadius: 999,
    padding: "3px 9px",
  },
  dashboardTodayRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 8,
    paddingTop: 8,
    borderTop: `1px solid ${border}`,
    flexShrink: 0,
  },
  dashboardTodayLabel: {
    fontFamily: "'Inter', sans-serif",
    fontSize: 10,
    fontWeight: 700,
    letterSpacing: 0.3,
    textTransform: "uppercase",
    color: tealLight,
  },
  dashboardMiniFunnelGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(3, 1fr)",
    gap: 8,
    marginTop: 10,
  },
  dashboardMiniFunnelItem: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    padding: "6px 8px",
    borderRadius: 8,
    background: "rgba(255,255,255,0.03)",
    fontSize: 14,
    fontWeight: 600,
    color: paper,
  },
  dashboardDonutRow: {
    display: "flex",
    justifyContent: "space-between",
    gap: 6,
    flex: 1,
    minHeight: 0,
    alignItems: "center",
  },
  dashboardScrollList: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingRight: 2,
  },
  dashboardEmptyState: {
    fontSize: 12,
    color: textMuted,
    margin: 0,
  },
  dashboardNotifRow: {
    textAlign: "left",
    fontSize: 12.5,
    color: paper,
    background: "rgba(242,166,90,0.08)",
    border: "1px solid rgba(242,166,90,0.25)",
    borderRadius: 8,
    padding: "8px 10px",
    cursor: "pointer",
    flexShrink: 0,
  },
  dashboardDeadlineRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    fontSize: 12.5,
    color: paper,
    background: "rgba(255,255,255,0.03)",
    borderRadius: 8,
    padding: "7px 10px",
    cursor: "pointer",
    flexShrink: 0,
  },
  dashboardDeadlineName: {
    fontWeight: 600,
    flex: 1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  dashboardDeadlineDate: {
    fontSize: 11,
    color: "#F2A65A",
    flexShrink: 0,
  },
  dashboardFooterHint: {
    fontSize: 10.5,
    color: textMuted,
    margin: 0,
    flexShrink: 0,
  },
  plannerPageHeader: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 10,
  },
  plannerPageTitle: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 20,
    fontWeight: 600,
    color: "#EAF6F4",
    margin: "0 0 4px",
  },
  plannerToolbar: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  plannerTemplateRow: {
    display: "flex",
    gap: 10,
    flexWrap: "wrap",
  },
  plannerTemplateCard: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    padding: "12px 14px",
    minWidth: 150,
    textAlign: "left",
    cursor: "pointer",
    background: "none",
    border: "1px solid rgba(127,224,208,0.18)",
    borderRadius: 10,
  },
  plannerSection: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    padding: "18px 20px",
    borderRadius: 14,
    border: "1px solid rgba(127,224,208,0.14)",
    background: "rgba(20,32,34,0.4)",
  },
  plannerSectionTitle: {
    fontFamily: "'Inter', sans-serif",
    fontSize: 13,
    fontWeight: 600,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    color: tealLight,
  },
  plannerDeptRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "4px 0",
    borderBottom: "1px solid rgba(127,224,208,0.08)",
  },
  plannerCrewRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    padding: "6px 0",
    borderBottom: "1px solid rgba(127,224,208,0.08)",
  },
  plannerTimelineTrack: {
    flex: 1,
    height: 8,
    borderRadius: 4,
    background: "rgba(127,224,208,0.1)",
    overflow: "hidden",
  },
  plannerTimelineFill: {
    height: "100%",
    background: teal,
    borderRadius: 4,
  },
  proLockWrap: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: "48px 20px",
    textAlign: "center",
  },
  proLockIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    background: "rgba(47,191,166,0.14)",
    border: "1px solid rgba(47,191,166,0.32)",
    boxShadow: "0 0 16px rgba(47,191,166,0.18)",
    color: teal,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  proBadge: {
    fontSize: 10.5,
    fontFamily: "'Inter', sans-serif",
    fontWeight: 600,
    color: tealLight,
    background: "rgba(47,191,166,0.14)",
    border: "1px solid rgba(47,191,166,0.32)",
    borderRadius: 4,
    padding: "1px 6px",
    letterSpacing: "0.04em",
  },
  dashboardChartsRow: {
    display: "flex",
    gap: 24,
    flexWrap: "wrap",
  },
  dashboardStatTop: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 2,
  },
  dashboardStatIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  dashboardDelta: {
    display: "flex",
    alignItems: "center",
    gap: 3,
    fontSize: 11.5,
    fontFamily: "'Inter', sans-serif",
    fontWeight: 500,
  },
  budgetStat: {
    flex: "1 1 160px",
    background: inkSoft,
    border: `1px solid ${border}`,
    borderRadius: 14,
    padding: "14px 16px",
    display: "flex",
    flexDirection: "column",
    gap: 4,
    boxShadow: shadowSoft,
  },
  budgetStatValue: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 20,
    fontWeight: 600,
    color: paper,
  },
  invoiceList: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  invoiceCard: {
    background: inkSoft,
    border: `1px solid ${border}`,
    borderRadius: 14,
    padding: 16,
    display: "flex",
    flexDirection: "column",
    gap: 8,
    cursor: "pointer",
    boxShadow: shadowSoft,
  },
  invoiceCardTop: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  },
  invoiceNumber: {
    fontFamily: "'IBM Plex Mono', monospace",
    fontSize: 13,
    color: paper,
  },
  invoiceStatusTag: {
    fontSize: 11,
    border: "1px solid",
    borderRadius: 999,
    padding: "2px 10px",
    fontFamily: "'Inter', sans-serif",
  },
  docTypeTag: {
    fontSize: 10,
    textTransform: "uppercase",
    letterSpacing: 0.5,
    color: textMuted,
    border: `1px solid ${border}`,
    borderRadius: 999,
    padding: "2px 8px",
  },
  invoiceAmountsRow: {
    display: "flex",
    gap: 16,
  },
  invoiceActionsRow: {
    display: "flex",
    gap: 8,
    marginTop: 4,
  },
  lineItemRow: {
    display: "flex",
    gap: 8,
    alignItems: "center",
    marginBottom: 8,
  },
  projectIconMark: {
    width: 32,
    height: 32,
    borderRadius: 9,
    background: "rgba(47,191,166,0.12)",
    color: teal,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  projectName: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 15.5,
    fontWeight: 600,
  },
  projectClient: {
    fontSize: 12.5,
    color: textMuted,
    marginTop: -6,
  },
  projectStats: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginTop: 4,
  },
  board: {
    display: "flex",
    gap: 10,
    padding: "0 0 32px",
    overflowX: "auto",
    flex: 1,
    userSelect: "none",
    WebkitUserSelect: "none",
  },
  column: {
    background: inkSoft,
    borderRadius: 12,
    flex: "1 1 0",
    minWidth: 160,
    maxWidth: 280,
    display: "flex",
    flexDirection: "column",
    border: `1px solid ${border}`,
    transition: "border-color 0.15s ease",
  },
  columnOver: {
    borderColor: teal,
  },
  columnHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "12px 12px",
    borderBottom: `1px solid ${border}`,
  },
  columnLabel: {
    fontSize: 12,
    fontWeight: 600,
    fontFamily: "'Space Grotesk', sans-serif",
    letterSpacing: "0.01em",
  },
  columnCount: {
    fontSize: 11,
    color: textMuted,
    fontFamily: "'Inter', sans-serif",
    background: "rgba(255,255,255,0.04)",
    borderRadius: 6,
    padding: "2px 7px",
  },
  columnBody: {
    padding: 8,
    display: "flex",
    flexDirection: "column",
    gap: 6,
    flex: 1,
    minHeight: 80,
  },
  emptyAdd: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    border: `1px dashed ${border}`,
    borderRadius: 12,
    background: "transparent",
    color: textMuted,
    fontSize: 12.5,
    padding: "18px 0",
    cursor: "pointer",
    fontFamily: "'Inter', sans-serif",
  },
  card: {
    background: "#20282c",
    border: `1px solid ${border}`,
    borderRadius: 12,
    padding: "10px 12px",
    cursor: "grab",
    display: "flex",
    flexDirection: "column",
    gap: 6,
    userSelect: "none",
    WebkitUserSelect: "none",
    WebkitTouchCallout: "none",
    boxShadow: shadowSoft,
  },
  dragGhost: {
    position: "fixed",
    background: "#263135",
    border: `1px solid ${teal}`,
    borderRadius: 12,
    padding: "12px 14px",
    display: "flex",
    flexDirection: "column",
    gap: 6,
    pointerEvents: "none",
    zIndex: 200,
    boxShadow: "0 12px 28px rgba(0,0,0,0.4)",
    transform: "rotate(-1.5deg)",
    userSelect: "none",
    WebkitUserSelect: "none",
  },
  cardTop: {
    display: "flex",
    alignItems: "center",
    gap: 8,
  },
  priorityDot: {
    width: 7,
    height: 7,
    borderRadius: "50%",
    flexShrink: 0,
  },
  reviewDot: {
    width: 8,
    height: 8,
    borderRadius: "50%",
    flexShrink: 0,
    cursor: "default",
  },
  cardTitle: {
    fontSize: 13.5,
    fontWeight: 500,
    lineHeight: 1.3,
  },
  cardMeta: {
    fontSize: 12,
    color: textMuted,
  },
  cardFooter: {
    display: "flex",
    gap: 6,
    flexWrap: "wrap",
    marginTop: 2,
  },
  cardCompose: {
    alignSelf: "flex-start",
    fontSize: 11,
    fontFamily: "'Inter', sans-serif",
    fontWeight: 600,
    color: tealLight,
    background: "transparent",
    border: `1px solid ${border}`,
    borderRadius: 8,
    padding: "3px 10px",
    cursor: "pointer",
  },
  cardTag: {
    fontSize: 10.5,
    fontFamily: "'Inter', sans-serif",
    fontWeight: 500,
    color: tealLight,
    background: "rgba(47,191,166,0.1)",
    borderRadius: 6,
    padding: "2px 7px",
    lineHeight: 1.4,
  },
  needsAttentionBox: {
    border: "1px solid rgba(242,166,90,0.35)",
    background: "rgba(242,166,90,0.06)",
    borderRadius: 12,
    padding: "4px 16px 16px",
  },
  needsAttentionList: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  needsAttentionItem: {
    textAlign: "left",
    background: "transparent",
    border: "none",
    color: "#F2A65A",
    fontSize: 13.5,
    cursor: "pointer",
    padding: "4px 0",
  },
  successRateCard: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    border: `1px solid ${border}`,
    borderRadius: 12,
    padding: 16,
    cursor: "pointer",
  },
  successRateValue: {
    fontSize: 32,
    fontFamily: "'Inter', sans-serif",
    color: teal,
  },
  readOnlyValue: {
    fontSize: 14,
    color: paper,
    margin: 0,
    display: "flex",
    alignItems: "center",
    gap: 6,
    wordBreak: "break-word",
  },
  copyIconButton: {
    background: "transparent",
    border: "none",
    color: textMuted,
    cursor: "pointer",
    display: "inline-flex",
    padding: 2,
  },
  copiedTag: {
    fontSize: 10.5,
    color: teal,
    fontFamily: "'IBM Plex Mono', monospace",
  },
  badgeRow: {
    display: "flex",
    gap: 6,
    flexWrap: "wrap",
    marginBottom: 4,
  },
  archivedBanner: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    fontSize: 12.5,
    color: textMuted,
    background: "rgba(255,255,255,0.04)",
    border: `1px solid ${border}`,
    borderRadius: 8,
    padding: "8px 12px",
    marginBottom: 4,
  },
  linkButton: {
    background: "transparent",
    border: "none",
    color: teal,
    cursor: "pointer",
    fontSize: 12.5,
    textDecoration: "underline",
    padding: 0,
  },
  timeline: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    maxHeight: 220,
    overflowY: "auto",
    paddingRight: 4,
  },
  timelineItem: {
    display: "flex",
    gap: 10,
    fontSize: 13,
    color: paper,
  },
  timelineDate: {
    color: textMuted,
    fontFamily: "'Inter', sans-serif",
    fontSize: 11.5,
    minWidth: 52,
  },
  duplicateBanner: {
    fontSize: 12.5,
    color: "#F2A65A",
    background: "rgba(242,166,90,0.1)",
    border: "1px solid rgba(242,166,90,0.3)",
    borderRadius: 8,
    padding: "8px 12px",
    marginBottom: 4,
  },
  duplicateBannerHard: {
    fontSize: 13,
    color: paper,
    background: "rgba(255,77,77,0.08)",
    border: "1px solid rgba(255,77,77,0.35)",
    borderRadius: 10,
    padding: "10px 14px",
    marginTop: 8,
  },
  cardProgressTrack: {
    height: 4,
    borderRadius: 999,
    background: "rgba(255,255,255,0.06)",
    overflow: "hidden",
    marginTop: 2,
  },
  cardProgressFill: {
    height: "100%",
    borderRadius: 999,
    background: teal,
    transition: "width 0.3s ease",
  },
  driveToast: {
    position: "fixed",
    top: 16,
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: 200,
    display: "flex",
    alignItems: "center",
    gap: 10,
    background: inkElevated,
    border: `1px solid ${teal}`,
    borderRadius: 12,
    padding: "10px 14px",
    boxShadow: shadowLifted,
    fontSize: 13,
    color: paper,
    maxWidth: "90vw",
  },
  overlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(8,11,12,0.78)",
    backdropFilter: "blur(2px)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
    zIndex: 100,
  },
  modal: {
    background: inkElevated,
    borderRadius: 18,
    border: `1px solid ${border}`,
    width: "100%",
    maxWidth: 420,
    maxHeight: "88vh",
    overflowY: "auto",
    padding: 22,
    display: "flex",
    flexDirection: "column",
    gap: 14,
    boxShadow: shadowLifted,
  },
  modalHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  },
  modalTitle: {
    fontFamily: "'Space Grotesk', sans-serif",
    fontSize: 16,
    fontWeight: 600,
  },
  iconButton: {
    background: "transparent",
    border: "none",
    borderRadius: 6,
    color: textMuted,
    cursor: "pointer",
    display: "flex",
    padding: 6,
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    flex: 1,
  },
  fieldRow: {
    display: "flex",
    gap: 12,
    minWidth: 0,
  },
  label: {
    fontSize: 12,
    color: textMuted,
    fontFamily: "'Inter', sans-serif",
    fontWeight: 500,
  },
  fieldHint: {
    fontSize: 11.5,
    color: textMuted,
    margin: "2px 0 0",
    lineHeight: 1.4,
  },
  subTabRow: {
    display: "flex",
    gap: 4,
    padding: "0 28px",
    marginBottom: 12,
    overflowX: "auto",
    scrollbarWidth: "none",
  },
  tabRow: {
    display: "flex",
    gap: 4,
    padding: "0 28px",
    borderBottom: `1px solid ${border}`,
    marginBottom: 16,
    overflowX: "auto",
    scrollbarWidth: "none",
  },
  tabRow2: {
    display: "flex",
    gap: 8,
    flexWrap: "wrap",
  },
  miniChart: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
  },
  miniChartRow: {
    display: "grid",
    gridTemplateColumns: "60px 1fr 70px",
    alignItems: "center",
    gap: 10,
  },
  miniChartLabel: {
    fontSize: 11.5,
    color: textMuted,
    fontFamily: "'Inter', sans-serif",
  },
  miniChartTrack: {
    height: 8,
    borderRadius: 999,
    background: "rgba(255,255,255,0.06)",
    overflow: "hidden",
  },
  miniChartFill: {
    height: "100%",
    borderRadius: 999,
  },
  miniChartValue: {
    fontSize: 11.5,
    color: paper,
    fontFamily: "'Inter', sans-serif",
    textAlign: "right",
  },
  tabButton: {
    background: "transparent",
    border: "none",
    borderRadius: 0,
    color: textMuted,
    fontSize: 13.5,
    fontWeight: 500,
    padding: "10px 14px",
    marginBottom: -1,
    cursor: "pointer",
    whiteSpace: "nowrap",
    flexShrink: 0,
    fontFamily: "'Inter', sans-serif",
  },
  secondaryButton: {
    background: "transparent",
    border: `1px solid ${border}`,
    borderRadius: 8,
    color: paper,
    fontSize: 13,
    fontWeight: 500,
    padding: "8px 14px",
    cursor: "pointer",
    fontFamily: "'Inter', sans-serif",
  },
  tabButtonActive: {
    boxShadow: `inset 0 -2px 0 ${teal}`,
    color: paper,
    fontWeight: 600,
  },
  fieldDivider: {
    fontSize: 11.5,
    fontFamily: "'Inter', sans-serif",
    color: teal,
    textTransform: "uppercase",
    letterSpacing: "0.06em",
    borderTop: `1px solid ${border}`,
    paddingTop: 12,
    marginTop: 4,
  },
  emailRow: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  emailRowHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  },
  checkboxLabel: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    fontSize: 13,
    color: paper,
  },
  skillChip: {
    display: "inline-flex",
    alignItems: "center",
    border: `1px solid ${border}`,
    borderRadius: 999,
    color: textMuted,
    fontSize: 11,
    padding: "3px 9px",
    fontFamily: "'Inter', sans-serif",
  },
  skillChipActive: {
    border: `1px solid ${teal}`,
    background: "rgba(47,191,166,0.14)",
    color: tealLight,
  },
  lostReasonGrid: {
    display: "flex",
    flexWrap: "wrap",
    gap: 8,
  },
  lostReasonButton: {
    background: "rgba(224,122,95,0.1)",
    border: "1px solid #E07A5F",
    color: "#E07A5F",
    borderRadius: 999,
    padding: "7px 14px",
    fontSize: 12.5,
    cursor: "pointer",
    fontFamily: "'Inter', sans-serif",
  },
  wonButton: {
    background: "rgba(47,191,166,0.15)",
    border: `1px solid ${teal}`,
    borderRadius: 999,
    color: tealLight,
    fontSize: 13,
    fontWeight: 600,
    padding: "9px 16px",
    cursor: "pointer",
    fontFamily: "'Inter', sans-serif",
  },
  reviewStatusRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: 8,
  },
  fileNameRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    justifyContent: "space-between",
  },
  copyButton: {
    display: "flex",
    alignItems: "center",
    gap: 5,
    background: "transparent",
    border: `1px solid ${border}`,
    borderRadius: 999,
    color: teal,
    fontSize: 11,
    padding: "4px 10px",
    cursor: "pointer",
    fontFamily: "'IBM Plex Mono', monospace",
    flexShrink: 0,
  },
  reviewStatusButton: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    border: "1px solid",
    borderRadius: 8,
    fontSize: 12.5,
    padding: "7px 13px",
    cursor: "pointer",
    fontFamily: "'Inter', sans-serif",
  },
  addRevisionButton: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    background: "transparent",
    border: `1px dashed ${border}`,
    borderRadius: 8,
    color: teal,
    fontSize: 12.5,
    padding: "8px 14px",
    cursor: "pointer",
    fontFamily: "'Inter', sans-serif",
  },
  input: {
    background: "#171d20",
    border: `1px solid ${border}`,
    borderRadius: 8,
    padding: "9px 12px",
    minHeight: 38,
    color: paper,
    fontSize: 13.5,
    fontFamily: "'Inter', sans-serif",
  },
  textarea: {
    background: "#171d20",
    border: `1px solid ${border}`,
    borderRadius: 10,
    padding: "10px 12px",
    color: paper,
    fontSize: 13.5,
    fontFamily: "'Inter', sans-serif",
    outline: "none",
    resize: "vertical",
  },
  modalFooter: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    marginTop: 4,
  },
  deleteButton: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    background: "transparent",
    border: "none",
    color: "#E07A5F",
    fontSize: 13,
    cursor: "pointer",
    padding: "8px 4px",
  },
  cancelButton: {
    background: "transparent",
    border: `1px solid ${border}`,
    borderRadius: 8,
    color: paper,
    fontSize: 13,
    padding: "9px 16px",
    cursor: "pointer",
  },
  saveButton: {
    background: teal,
    border: "none",
    borderRadius: 999,
    color: ink,
    fontWeight: 600,
    fontSize: 13,
    padding: "9px 18px",
    cursor: "pointer",
  },
};

