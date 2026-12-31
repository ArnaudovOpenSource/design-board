/**
 * make-demo-data — regenerates fixtures/demo/: a complete, synthetic Design Board data root for a small fake
 * product ("Taskly"), so the board app can be built and tested before the capture engine exists.
 *
 *   pnpm exec tsx scripts/make-demo-data.ts
 *
 * Shape follows src/shared/types.ts ("Capture output"):
 *   - frames/*.html are generated documents that follow the frame HTML contract (data-loupe-id on every
 *     element, instance roots with data-loupe-inst/cmp/chain, data-loupe-scroll, #loupe-freeze, assets
 *     under /__loupe/data/assets/, no scripts);
 *   - thumbs, originals, census rows and instance rects come from really loading each frame in headless
 *     Chromium, served at /__loupe/data/ exactly like `design-board serve` would;
 *   - tokens.json / components.json / audit.json are simple aggregations of what was rendered;
 *   - references/ holds two groups of generated "phone screenshots";
 *   - _project/ is a fake source tree (component files + lines the source audit flags).
 * The frame matrix (targets × states × viewports × themes × locales) is read from fixtures/demo.config.mjs.
 * fixtures/demo-board.json (notes, comment threads, a token set) is seeded only when it does not exist yet,
 * because the board app edits it live; pass --reset-board to overwrite it.
 * Validate the output with: pnpm exec tsx scripts/check-demo-data.ts
 */
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { converter, differenceEuclidean, formatHex, formatHex8, parse as parseColor, wcagContrast } from "culori"
import { chromium, type Browser } from "playwright"
import postcss from "postcss"
import sharp from "sharp"
import { loadConfig } from "../src/cli/config"
import { frameId, hashString, nodeId, slug } from "../src/shared/ids"
import {
  DATA_URL,
  type AuditReport,
  type BoardDoc,
  type Census,
  type CensusRow,
  type ColorCluster,
  type ColorUsage,
  type ComponentEntry,
  type ComponentsIndex,
  type ComponentVariant,
  type ContrastIssue,
  type FrameMeta,
  type InstanceRecord,
  type Manifest,
  type Occurrence,
  type Rect,
  type ReferenceGroup,
  type ResolvedConfig,
  type SourceAudit,
  type SourceFinding,
  type SourceRule,
  type TargetMeta,
  type TokenCategory,
  type TokenEntry,
  type TokensFile,
  type TypeUsage,
  type ValueUsage,
} from "../src/shared/types"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const CONFIG_FILE = join(ROOT, "fixtures/demo.config.mjs")
const CONCURRENCY = 6
const SAMPLE_CAP = 6

// ═════════════════════════════════════════════════════════════════════════════
// Copy (EN + BG)
// ═════════════════════════════════════════════════════════════════════════════

type Locale = "en" | "bg"

const EN = {
  docTitle: { landing: "Taskly — Plan less. Ship more.", board: "Product roadmap · Taskly", inbox: "Inbox · Taskly" },
  site: { product: "Product", pricing: "Pricing", customers: "Customers", docs: "Docs", login: "Log in", getStarted: "Get started" },
  hero: {
    eyebrow: "New: AI weekly planning",
    title: "Plan less. Ship more.",
    lead: "Taskly turns scattered to-dos into one calm board your whole team trusts — smart priorities, gentle reminders, zero busywork.",
    cta: "Start for free",
    demo: "Book a demo",
    note: "Free for teams up to 5 · No credit card required",
    mock: "This week",
  },
  trusted: "Trusted by teams at",
  features: {
    title: "Everything your team needs to stay in flow",
    lead: "Fewer tools, fewer meetings, more finished work.",
    items: [
      ["zap", "Instant capture", "Add a task from anywhere with one shortcut — Taskly files it in the right project."],
      ["calendar", "Weekly planning", "Drag tasks onto days and see your team's capacity at a glance."],
      ["users", "Shared boards", "Everyone sees the same priorities, owners and due dates."],
      ["bell", "Gentle reminders", "Nudges arrive when they help, never as a wall of notifications."],
      ["chart", "Progress reports", "Weekly summaries that write themselves from the work you did."],
      ["shield", "Private by default", "Granular permissions, SSO and EU data residency on every plan."],
    ],
  },
  quote: {
    text: "“We replaced three tools and a weekly status meeting with Taskly. The board is finally our source of truth.”",
    role: "Head of Product, Northwind",
  },
  pricing: {
    title: "Simple pricing that grows with you",
    lead: "Start free. Upgrade when your team does.",
    per: "/month",
    popular: "Most popular",
    plans: [
      { name: "Free", price: "€0", desc: "For individuals getting organized.", features: ["Up to 3 boards", "Unlimited tasks", "Mobile apps"], cta: "Start for free" },
      { name: "Pro", price: "€9", desc: "For small teams that ship every week.", features: ["Unlimited boards", "Weekly planning", "Reports & insights", "Priority support"], cta: "Try Pro free" },
      { name: "Team", price: "€19", desc: "For growing teams that need structure.", features: ["Everything in Pro", "SSO & permissions", "Audit log"], cta: "Contact sales" },
    ],
  },
  cta: { title: "Ready to get organized?", lead: "Set up your first board in under two minutes." },
  footer: { copy: "© 2026 Taskly Inc.", links: ["Privacy", "Terms", "Status", "Contact"] },
  signup: {
    title: "Create your account",
    desc: "Start your free workspace in seconds.",
    email: "Work email",
    emailValue: "ivan@northwind.io",
    name: "Full name",
    namePlaceholder: "Jane Cooper",
    submit: "Create account",
    cancel: "Cancel",
    terms: "By signing up you agree to our Terms and Privacy Policy.",
  },
  app: {
    inbox: "Inbox",
    myTasks: "My tasks",
    board: "Board",
    calendar: "Calendar",
    reports: "Reports",
    projects: "Projects",
    search: "Search tasks…",
    share: "Share",
    newTask: "New task",
    boardTitle: "Product roadmap",
    sprint: "Sprint 42",
    email: "ivan@taskly.app",
  },
  projects: ["Website", "Mobile app", "Billing", "Research"],
  columns: { todo: "To do", progress: "In progress", review: "Review", done: "Done" },
  tasks: {
    onboarding: "Redesign onboarding flow",
    contrast: "Fix dark mode contrast on cards",
    notes: "Write Q4 release notes",
    billing: "Migrate billing to Stripe",
    interviews: "Customer interviews — round 3",
    pricing: "Update pricing page copy",
    push: "Mobile push notifications",
    tokens: "Audit color tokens",
    offsite: "Plan team offsite",
    a11y: "Accessibility review",
    ratelimit: "API rate limits",
    metrics: "Weekly metrics email",
    search: "Search across projects",
    export: "CSV export for reports",
  },
  labels: { design: "Design", bug: "Bug", docs: "Docs", backend: "Backend", research: "Research", urgent: "Urgent", marketing: "Marketing", mobile: "Mobile" },
  due: { overdue: "Overdue", today: "Today", tomorrow: "Tomorrow", oct30: "Oct 30", nov2: "Nov 2", nov7: "Nov 7", done: "Completed" },
  newTask: {
    title: "New task",
    desc: "Add a task to Product roadmap.",
    fTitle: "Title",
    fTitleValue: "Design review for onboarding",
    fDesc: "Description",
    fDescValue: "Walk through the new onboarding screens with the team and collect feedback before Friday.",
    fStatus: "Status",
    fAssignee: "Assignee",
    fLabels: "Labels",
    create: "Create task",
    cancel: "Cancel",
  },
  inbox: {
    title: "Inbox",
    all: "All",
    mentions: "Mentions",
    assigned: "Assigned",
    markAll: "Mark all as read",
    actions: { mention: "mentioned you in", assign: "assigned you to", comment: "commented on", status: "changed the status of", due: "reminded you about" },
    ago: ["2m", "18m", "1h", "3h", "Yesterday", "Mon", "Oct 24"],
    eyebrow: "Task · Website",
    body: "The new onboarding needs three screens instead of five. Keep the progress indicator, drop the tour video and let people skip straight to their first board.",
    assignee: "Assignee",
    due: "Due",
    comment: "Can we keep the progress bar but use the brand color? The orange one clashes in dark mode.",
    reply: "Write a reply…",
    emptyTitle: "You're all caught up",
    emptyText: "New mentions and assignments will show up here.",
    emptyCta: "Go to board",
  },
  tabbar: { board: "Board", inbox: "Inbox", mine: "My tasks", settings: "Settings" },
}
type Copy = typeof EN

const BG: Copy = {
  docTitle: { landing: "Taskly — По-малко планиране. Повече резултати.", board: "Пътна карта на продукта · Taskly", inbox: "Входящи · Taskly" },
  site: { product: "Продукт", pricing: "Цени", customers: "Клиенти", docs: "Документация", login: "Вход", getStarted: "Започни" },
  hero: {
    eyebrow: "Ново: седмично планиране с AI",
    title: "По-малко планиране. Повече резултати.",
    lead: "Taskly превръща разпилените задачи в едно спокойно табло, на което целият екип вярва — умни приоритети, деликатни напомняния, без излишна работа.",
    cta: "Започни безплатно",
    demo: "Заяви демо",
    note: "Безплатно за екипи до 5 души · Без кредитна карта",
    mock: "Тази седмица",
  },
  trusted: "Доверяват ни се екипи от",
  features: {
    title: "Всичко, от което екипът ти има нужда, за да остане във флоу",
    lead: "По-малко инструменти, по-малко срещи, повече свършена работа.",
    items: [
      ["zap", "Мигновено добавяне", "Добави задача отвсякъде с една клавишна комбинация — Taskly я подрежда в правилния проект."],
      ["calendar", "Седмично планиране", "Плъзгай задачи по дни и виж натовареността на екипа с един поглед."],
      ["users", "Споделени табла", "Всички виждат едни и същи приоритети, отговорници и срокове."],
      ["bell", "Деликатни напомняния", "Напомнянията идват, когато помагат — никога като стена от известия."],
      ["chart", "Отчети за напредъка", "Седмични обобщения, които се пишат сами от свършената работа."],
      ["shield", "Поверителност по подразбиране", "Детайлни права, SSO и съхранение на данни в ЕС във всеки план."],
    ],
  },
  quote: {
    text: "„Заменихме три инструмента и седмичната статус среща с Taskly. Таблото най-сетне е единственият ни източник на истина.“",
    role: "Ръководител продукт, Northwind",
  },
  pricing: {
    title: "Прости цени, които растат с теб",
    lead: "Започни безплатно. Надгради, когато екипът порасне.",
    per: "/месец",
    popular: "Най-популярен",
    plans: [
      { name: "Безплатен", price: "€0", desc: "За хора, които искат ред в задачите си.", features: ["До 3 табла", "Неограничени задачи", "Мобилни приложения"], cta: "Започни безплатно" },
      { name: "Про", price: "€9", desc: "За малки екипи, които доставят всяка седмица.", features: ["Неограничени табла", "Седмично планиране", "Отчети и анализи", "Приоритетна поддръжка"], cta: "Пробвай Про" },
      { name: "Екип", price: "€19", desc: "За растящи екипи, които имат нужда от структура.", features: ["Всичко от Про", "SSO и права", "Одитен журнал"], cta: "Свържи се с нас" },
    ],
  },
  cta: { title: "Готови ли сте за повече ред?", lead: "Създай първото си табло за по-малко от две минути." },
  footer: { copy: "© 2026 Taskly Inc.", links: ["Поверителност", "Условия", "Статус", "Контакт"] },
  signup: {
    title: "Създай профил",
    desc: "Стартирай безплатното си работно пространство за секунди.",
    email: "Служебен имейл",
    emailValue: "ivan@northwind.io",
    name: "Име и фамилия",
    namePlaceholder: "Мария Иванова",
    submit: "Създай профил",
    cancel: "Отказ",
    terms: "С регистрацията приемаш Условията и Политиката за поверителност.",
  },
  app: {
    inbox: "Входящи",
    myTasks: "Моите задачи",
    board: "Табло",
    calendar: "Календар",
    reports: "Отчети",
    projects: "Проекти",
    search: "Търси задачи…",
    share: "Сподели",
    newTask: "Нова задача",
    boardTitle: "Пътна карта на продукта",
    sprint: "Спринт 42",
    email: "ivan@taskly.app",
  },
  projects: ["Уебсайт", "Мобилно приложение", "Плащания", "Проучвания"],
  columns: { todo: "За изпълнение", progress: "В процес", review: "Преглед", done: "Готово" },
  tasks: {
    onboarding: "Нов дизайн на онбординга",
    contrast: "Поправка на контраста на картите в тъмен режим",
    notes: "Бележки към изданието за Q4",
    billing: "Миграция на плащанията към Stripe",
    interviews: "Интервюта с клиенти — трети кръг",
    pricing: "Нов текст за страницата с цени",
    push: "Push известия за мобилното приложение",
    tokens: "Одит на цветовите токени",
    offsite: "Планиране на екипно събитие",
    a11y: "Преглед на достъпността",
    ratelimit: "Ограничения на API заявките",
    metrics: "Седмичен имейл с метрики",
    search: "Търсене във всички проекти",
    export: "CSV експорт на отчетите",
  },
  labels: { design: "Дизайн", bug: "Бъг", docs: "Документация", backend: "Бекенд", research: "Проучване", urgent: "Спешно", marketing: "Маркетинг", mobile: "Мобилно" },
  due: { overdue: "Просрочено", today: "Днес", tomorrow: "Утре", oct30: "30 окт.", nov2: "2 ноем.", nov7: "7 ноем.", done: "Завършено" },
  newTask: {
    title: "Нова задача",
    desc: "Добави задача към „Пътна карта на продукта“.",
    fTitle: "Заглавие",
    fTitleValue: "Дизайн преглед на онбординга",
    fDesc: "Описание",
    fDescValue: "Да прегледаме новите екрани за онбординг с екипа и да съберем обратна връзка до петък.",
    fStatus: "Статус",
    fAssignee: "Отговорник",
    fLabels: "Етикети",
    create: "Създай задача",
    cancel: "Отказ",
  },
  inbox: {
    title: "Входящи",
    all: "Всички",
    mentions: "Споменавания",
    assigned: "Възложени",
    markAll: "Маркирай всички като прочетени",
    actions: { mention: "те спомена в", assign: "ти възложи", comment: "коментира", status: "промени статуса на", due: "ти напомни за" },
    ago: ["преди 2 мин.", "преди 18 мин.", "преди 1 ч.", "преди 3 ч.", "Вчера", "пон.", "24 окт."],
    eyebrow: "Задача · Уебсайт",
    body: "Новият онбординг има нужда от три екрана вместо пет. Запазваме индикатора за напредък, махаме видеото и позволяваме директен преход към първото табло.",
    assignee: "Отговорник",
    due: "Срок",
    comment: "Може ли да запазим лентата за напредък, но в цвета на марката? Оранжевата се бие с тъмния режим.",
    reply: "Напиши отговор…",
    emptyTitle: "Нямаш нови известия",
    emptyText: "Новите споменавания и задачи ще се появят тук.",
    emptyCta: "Към таблото",
  },
  tabbar: { board: "Табло", inbox: "Входящи", mine: "Моите", settings: "Настройки" },
}

const COPY: Record<Locale, Copy> = { en: EN, bg: BG }

const PEOPLE = [
  { en: "Maria Petrova", bg: "Мария Петрова", tone: "a" },
  { en: "Alex Kim", bg: "Алекс Ким", tone: "b" },
  { en: "Jonas Weber", bg: "Йонас Вебер", tone: "c" },
  { en: "Sara Lind", bg: "Сара Линд", tone: "d" },
  { en: "Ivan Dimitrov", bg: "Иван Димитров", tone: "e" },
] as const
const ME = 4
const COMPANIES = ["Northwind", "Acme Co", "Globex", "Umbrella", "Initech", "Hooli"]
const PROJECTS = [
  { color: "#22c55e", count: 8 },
  { color: "#f97316", count: 5 },
  { color: "var(--brand-500)", count: 3 },
  { color: "#e11d48", count: 11 },
]

type LabelKey = keyof Copy["labels"]
type BadgeVariant = "neutral" | "brand" | "success" | "warning" | "info" | "danger" | "count"
interface Task {
  key: keyof Copy["tasks"]
  labels: LabelKey[]
  due: keyof Copy["due"]
  who: number
  progress?: number
  comments?: number
  done?: boolean
}
const COLS = ["todo", "progress", "review", "done"] as const
type Col = (typeof COLS)[number]
const COL_COLOR: Record<Col, string> = { todo: "var(--gray-400)", progress: "#3b82f6", review: "#f59e0b", done: "var(--success)" }
const BOARD: Record<Col, Task[]> = {
  todo: [
    { key: "onboarding", labels: ["design", "urgent"], due: "overdue", who: 0, comments: 4 },
    { key: "push", labels: ["mobile"], due: "nov2", who: 1 },
    { key: "pricing", labels: ["marketing"], due: "oct30", who: 3, comments: 2 },
    { key: "search", labels: ["backend"], due: "nov7", who: 2 },
    { key: "offsite", labels: [], due: "nov7", who: 4 },
    { key: "export", labels: ["backend", "docs"], due: "nov7", who: 1, comments: 1 },
    { key: "metrics", labels: ["marketing"], due: "nov2", who: 3 },
  ],
  progress: [
    { key: "contrast", labels: ["bug", "design"], due: "today", who: 0, progress: 0.6, comments: 7 },
    { key: "billing", labels: ["backend"], due: "tomorrow", who: 2, progress: 0.35 },
    { key: "tokens", labels: ["design"], due: "oct30", who: 4, progress: 0.8, comments: 3 },
  ],
  review: [
    { key: "a11y", labels: ["design", "research"], due: "tomorrow", who: 3, comments: 5 },
    { key: "ratelimit", labels: ["backend", "urgent"], due: "today", who: 1 },
  ],
  done: [
    { key: "notes", labels: ["docs"], due: "done", who: 4, done: true },
    { key: "interviews", labels: ["research"], due: "done", who: 0, done: true, comments: 12 },
  ],
}
const LABEL_VARIANT: Record<LabelKey, BadgeVariant> = {
  design: "brand",
  bug: "danger",
  docs: "neutral",
  backend: "info",
  research: "success",
  urgent: "warning",
  marketing: "neutral",
  mobile: "info",
}
interface InboxEntry {
  who: number
  action: keyof Copy["inbox"]["actions"]
  task: keyof Copy["tasks"]
  ago: number
  project: number
  unread?: boolean
}
const INBOX: InboxEntry[] = [
  { who: 0, action: "mention", task: "onboarding", ago: 0, project: 0, unread: true },
  { who: 2, action: "assign", task: "billing", ago: 1, project: 2, unread: true },
  { who: 3, action: "comment", task: "contrast", ago: 2, project: 1, unread: true },
  { who: 1, action: "status", task: "a11y", ago: 3, project: 0 },
  { who: 4, action: "due", task: "ratelimit", ago: 4, project: 2 },
  { who: 0, action: "comment", task: "tokens", ago: 5, project: 0 },
  { who: 2, action: "mention", task: "pricing", ago: 6, project: 0 },
]

// ═════════════════════════════════════════════════════════════════════════════
// Stylesheet asset (one shared file) + logo asset
// Tokens on :root / .dark, Tailwind-like utilities, component classes — with deliberate drift:
// hardcoded near-duplicate colors, odd font sizes/weights/radii, off-scale spacing, weak contrast.
// vh lengths are already pinned (calc(var(--loupe-vh) * N)), as capture would rewrite them.
// ═════════════════════════════════════════════════════════════════════════════

const APP_CSS = `/* Taskly — app.css */
:root{
  --gray-50:#f8fafc;--gray-100:#f1f5f9;--gray-200:#e2e8f0;--gray-300:#cbd5e1;--gray-400:#94a3b8;--gray-500:#64748b;
  --gray-600:#475569;--gray-700:#334155;--gray-800:#1e293b;--gray-900:#0f172a;--gray-950:#020617;
  --brand-50:#eef2ff;--brand-100:#e0e7ff;--brand-200:#c7d2fe;--brand-300:#a5b4fc;--brand-400:hsl(234 89% 74%);
  --brand-500:oklch(0.585 0.233 277.1);--brand-600:#4f46e5;--brand-700:#4338ca;--brand-800:#3730a3;--brand-900:#312e81;
  --background:#ffffff;--foreground:var(--gray-900);--card:#ffffff;--card-foreground:var(--gray-900);
  --border:var(--gray-200);--input:var(--gray-300);--ring:var(--brand-500);
  --primary:var(--brand-600);--primary-foreground:#ffffff;--muted:var(--gray-100);--muted-foreground:var(--gray-500);
  --accent:var(--brand-50);--accent-foreground:var(--brand-700);
  --destructive:#dc2626;--success:#16a34a;--warning:rgb(245 158 11);
  --radius-sm:6px;--radius:10px;--radius-lg:16px;
  --shadow-sm:0 1px 2px rgb(15 23 42 / 0.06);--shadow-md:0 4px 12px rgb(15 23 42 / 0.08);--shadow-lg:0 24px 48px -12px rgb(15 23 42 / 0.25);
  --font-sans:system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  --font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  --sidebar-width:248px;--header-height:56px;--z-dialog:50;
}
.dark{
  --background:var(--gray-950);--foreground:var(--gray-50);--card:var(--gray-900);--card-foreground:var(--gray-50);
  --border:var(--gray-800);--input:var(--gray-700);--ring:var(--brand-400);
  --primary:var(--brand-500);--primary-foreground:#ffffff;--muted:var(--gray-800);--muted-foreground:var(--gray-400);
  --accent:#1e1b4b;--accent-foreground:var(--brand-200);
  --destructive:#ef4444;--success:#22c55e;--warning:#fbbf24;
  --shadow-sm:0 1px 2px rgb(0 0 0 / 0.4);--shadow-md:0 4px 12px rgb(0 0 0 / 0.45);--shadow-lg:0 24px 48px -12px rgb(0 0 0 / 0.7);
}

/* base */
*,::before,::after{box-sizing:border-box;border-width:0;border-style:solid;border-color:var(--border)}
html{font-family:var(--font-sans);line-height:1.5;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--background);color:var(--foreground);font-size:14px;-webkit-font-smoothing:antialiased}
h1,h2,h3,h4,p,figure,blockquote{margin:0}
h1,h2,h3,h4{font-size:inherit;font-weight:inherit}
a{color:inherit;text-decoration:none}
ul,ol{margin:0;padding:0;list-style:none}
button,input,textarea{font:inherit;color:inherit;margin:0;letter-spacing:inherit}
button{background:transparent;padding:0;cursor:pointer}
img,svg{display:block;max-width:100%}
.icon{width:16px;height:16px;flex:none}
.icon-sm{width:14px;height:14px}
.icon-lg{width:20px;height:20px}

/* utilities (Tailwind-like) */
.flex{display:flex}.grid{display:grid}.hidden{display:none}.block{display:block}
.items-center{align-items:center}.justify-between{justify-content:space-between}
.flex-1{flex:1 1 0%}.min-w-0{min-width:0}.ml-auto{margin-left:auto}.w-full{width:100%}
.gap-1{gap:4px}.gap-2{gap:8px}.gap-3{gap:12px}.gap-4{gap:16px}
.mt-1{margin-top:4px}.mt-2{margin-top:8px}.mt-4{margin-top:16px}
.p-4{padding:16px}.p-6{padding:24px}.px-3{padding-left:12px;padding-right:12px}.py-2{padding-top:8px;padding-bottom:8px}
.text-xs{font-size:12px;line-height:16px}.text-sm{font-size:14px;line-height:20px}.text-base{font-size:16px;line-height:24px}.text-lg{font-size:18px;line-height:28px}
.text-\\[13px\\]{font-size:13px}.text-\\[15\\.5px\\]{font-size:15.5px}
.font-medium{font-weight:500}.font-semibold{font-weight:600}.font-bold{font-weight:700}
.tracking-tight{letter-spacing:-0.025em}.truncate{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.text-foreground{color:var(--foreground)}.text-muted-foreground{color:var(--muted-foreground)}.text-primary{color:var(--primary)}.text-subtle{color:var(--gray-400)}
.text-\\[\\#647489\\]{color:#647489}
.bg-card{background-color:var(--card)}.bg-muted{background-color:var(--muted)}.bg-background{background-color:var(--background)}
.border{border-width:1px}.border-b{border-bottom-width:1px}.border-t{border-top-width:1px}
.rounded-md{border-radius:var(--radius-sm)}.rounded-lg{border-radius:var(--radius)}.rounded-xl{border-radius:var(--radius-lg)}.rounded-full{border-radius:9999px}.rounded-\\[14px\\]{border-radius:14px}
.shadow-sm{box-shadow:var(--shadow-sm)}.shadow-md{box-shadow:var(--shadow-md)}
.hover\\:bg-muted:hover{background-color:var(--muted)}
@media (min-width:768px){.md\\:flex{display:flex}.md\\:hidden{display:none}}

/* Button */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 14px;border:1px solid transparent;border-radius:var(--radius-sm);font-size:14px;font-weight:500;line-height:1;white-space:nowrap}
.btn--sm{height:30px;padding:0 10px;font-size:13px}
.btn--lg{height:44px;padding:0 20px;font-size:15px;border-radius:var(--radius)}
.btn--icon{width:36px;padding:0}
.btn--xs{width:26px;height:26px}
.btn--primary{background:var(--primary);color:var(--primary-foreground);box-shadow:var(--shadow-sm)}
.btn--secondary{background:var(--muted);color:var(--foreground)}
.btn--outline{background:var(--card);border-color:var(--border);color:var(--foreground)}
.btn--ghost{color:var(--muted-foreground)}
.btn--marketing{background:#4f47e6;color:#fff;border-radius:999px;box-shadow:0 8px 20px -6px rgba(79,70,229,.55)}
.pricing-card--featured .btn--secondary{background:#fff;color:var(--brand-700)}

/* Badge */
.badge{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 9px;border-radius:999px;font-size:11.5px;font-weight:600;line-height:1;white-space:nowrap}
.badge--neutral{background:var(--muted);color:var(--gray-600)}
.dark .badge--neutral{color:var(--gray-300)}
.badge--brand{background:var(--accent);color:var(--accent-foreground)}
.badge--success{background:#dcfce7;color:#166534}
.badge--warning{background:var(--warning);color:#fff}
.badge--info{background:#dbeafe;color:#1d4ed8}
.badge--danger{background:#fee2e2;color:#b91c1c}
.badge--count{height:18px;padding:0 6px;background:var(--primary);color:var(--primary-foreground);font-size:11px}

/* Avatar */
.avatar{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;flex:none;color:#fff;font-size:11px;font-weight:600;letter-spacing:.02em}
.avatar--sm{width:22px;height:22px;font-size:9.5px}
.avatar--lg{width:40px;height:40px;font-size:14px}
.avatar--a{background:#c2410c}.avatar--b{background:#0369a1}.avatar--c{background:#6d28d9}.avatar--d{background:#047857}.avatar--e{background:#be185d}
.avatar-stack{display:flex;padding-left:8px}
.avatar-stack .avatar{margin-left:-8px;box-shadow:0 0 0 2px var(--background)}

/* Field / Input / Select */
.form{display:block}
.form-row{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px}
.field-label{display:block;margin-bottom:6px;font-size:13px;font-weight:500}
.field-control{margin-bottom:14px}
.field-control:last-child{margin-bottom:0}
.input{display:block;width:100%;height:38px;padding:0 12px;border:1px solid var(--input);border-radius:7px;background:var(--background);font-size:14px}
.input::placeholder{color:var(--gray-400)}
.textarea{height:84px;padding:9px 12px;line-height:1.45;resize:none}
.select{display:flex;align-items:center;justify-content:space-between;gap:8px;height:38px;padding:0 12px;border:1px solid var(--input);border-radius:var(--radius-sm);background:var(--background)}
.search{position:relative;width:240px}
.search>.icon{position:absolute;left:11px;top:9px;color:var(--muted-foreground)}
.search .input{height:34px;padding-left:34px;border-color:transparent;border-radius:var(--radius-sm);background:var(--muted)}

/* Card */
.card{background:var(--card);color:var(--card-foreground);border:1px solid var(--border);border-radius:var(--radius-lg);box-shadow:var(--shadow-sm)}

/* Tabs */
.tabs{display:inline-flex;gap:2px;padding:3px;border-radius:var(--radius-sm);background:var(--muted)}
.tabs__tab{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border-radius:5px;font-size:13px;color:var(--muted-foreground);white-space:nowrap}
.tabs__tab--active{background:var(--card);color:var(--foreground);box-shadow:var(--shadow-sm);font-weight:500}

/* Dialog */
.dialog-overlay{position:fixed;inset:0;z-index:var(--z-dialog);background:rgb(2 6 23 / 0.55)}
.dialog{position:fixed;left:50%;top:50%;z-index:var(--z-dialog);width:min(480px,calc(100% - 32px));transform:translate(-50%,-50%);background:var(--card);color:var(--card-foreground);border:1px solid var(--border);border-radius:14px;box-shadow:var(--shadow-lg)}
.dialog__header{display:flex;align-items:flex-start;gap:12px;padding:20px 24px 0}
.dialog__title{font-size:18px;font-weight:600;line-height:1.3}
.dialog__desc{margin-top:4px;font-size:13px;color:var(--muted-foreground)}
.dialog__body{padding:18px 24px}
.dialog__footer{display:flex;justify-content:flex-end;gap:8px;padding:14px 24px;border-top:1px solid var(--border)}
@media (max-width:640px){
  .dialog{left:0;right:0;top:auto;bottom:0;width:100%;transform:none;border-radius:20px 20px 0 0}
  .dialog__footer{padding-bottom:28px}
  .form-row{grid-template-columns:1fr;gap:14px}
}

/* App shell */
.app{display:grid;grid-template-columns:var(--sidebar-width) minmax(0,1fr);height:calc(var(--loupe-vh) * 100);overflow:hidden}
.app--mobile{grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto minmax(0,1fr) auto}
.sidebar{display:flex;flex-direction:column;gap:2px;min-height:0;padding:14px 12px;background:var(--gray-50);border-right:1px solid var(--border)}
.dark .sidebar{background:#0b1120}
.sidebar__brand{padding:4px 8px 14px}
.sidebar__item{display:flex;align-items:center;gap:10px;height:34px;padding:0 10px;border-radius:8px;color:var(--gray-600);font-size:14px}
.dark .sidebar__item{color:var(--gray-400)}
.sidebar__item--active,.dark .sidebar__item--active{background:var(--accent);color:var(--accent-foreground);font-weight:600}
.sidebar__count{margin-left:auto;font-size:12px}
.sidebar__section{margin-top:18px;padding:0 10px 6px;font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--gray-400)}
.dark .sidebar__section{color:var(--gray-600)}
.project-dot{width:8px;height:8px;border-radius:3px;flex:none}
.sidebar__footer{display:flex;align-items:center;gap:10px;margin-top:auto;padding:12px 8px 2px;border-top:1px solid var(--border)}
.main{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden}
.header{display:flex;align-items:center;gap:12px;flex:none;height:var(--header-height);padding:0 22px;background:var(--background);border-bottom:1px solid var(--border)}
.header__title{font-size:17px;font-weight:650;letter-spacing:-.01em;white-space:nowrap}
.header__spacer{flex:1}
.header--mobile{gap:6px;padding:0 12px 0 6px}
.header--mobile .header__title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:16px}

/* Board */
.board{flex:1;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;min-height:0;padding:20px 22px 0}
.column{display:flex;flex-direction:column;min-height:0;padding:10px 10px 0;border-radius:12px;background:var(--muted)}
.dark .column{background:var(--gray-900)}
.column__head{display:flex;align-items:center;gap:8px;padding:2px 4px 10px;font-size:13px;font-weight:600}
.column__dot{width:8px;height:8px;border-radius:50%;flex:none}
.column__list{display:flex;flex-direction:column;gap:10px;min-height:0;overflow-y:auto;padding-bottom:12px}
.task-card{display:flex;flex-direction:column;gap:10px;flex:none;padding:14px 15px;background:var(--card);border:1px solid var(--border);border-radius:12px;box-shadow:var(--shadow-sm)}
.task-card--compact{gap:8px;padding:12px 13px}
.task-card__title{font-size:14px;font-weight:550;line-height:1.35}
.task-card--done .task-card__title{color:var(--muted-foreground);text-decoration:line-through}
.task-card__labels{display:flex;flex-wrap:wrap;gap:6px}
.task-card__progress{height:4px;overflow:hidden;border-radius:2px;background:var(--gray-200)}
.dark .task-card__progress{background:var(--gray-800)}
.task-card__progress>span{display:block;height:100%;border-radius:2px;background:var(--brand-500)}
.task-card__meta{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted-foreground)}
.task-card__due--overdue{color:#e11d48;font-weight:600}
.m-tabs{display:flex;overflow-x:auto;padding:10px 16px;border-bottom:1px solid var(--border)}
.m-list{display:flex;flex-direction:column;gap:10px;min-height:0;overflow-y:auto;padding:14px 16px;background:var(--muted)}
.dark .m-list{background:var(--background)}
.m-list--plain{gap:0;padding:0;background:var(--background)}
.tabbar{display:grid;grid-template-columns:repeat(4,1fr);padding:8px 0 22px;background:var(--card);border-top:1px solid var(--border)}
.tabbar__item{display:flex;flex-direction:column;align-items:center;gap:3px;font-size:10px;font-weight:500;color:var(--muted-foreground)}
.tabbar__item--active{color:var(--primary)}

/* Inbox */
.inbox{flex:1;display:grid;grid-template-columns:420px minmax(0,1fr);min-height:0}
.inbox__list{min-height:0;overflow-y:auto;border-right:1px solid var(--border)}
.inbox-item{display:flex;gap:12px;padding:14px 20px;border-bottom:1px solid var(--border)}
.inbox-item--unread{background:color-mix(in oklab,var(--accent) 60%,transparent)}
.inbox-item__dot{width:8px;height:8px;margin-top:10px;border-radius:50%;background:var(--primary);flex:none}
.inbox-item__dot--read{background:transparent}
.inbox-item__text{font-size:13.5px;line-height:1.45}
.inbox-item__meta{display:flex;align-items:center;gap:8px;margin-top:4px;font-size:11.5px;color:var(--muted-foreground)}
.inbox__detail{min-height:0;overflow-y:auto;padding:28px 32px;background:var(--gray-50)}
.dark .inbox__detail{background:var(--background)}
.detail{display:flex;flex-direction:column;gap:16px;max-width:640px;padding:24px}
.detail__eyebrow{font-size:12px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--muted-foreground)}
.detail__title{font-size:22px;font-weight:700;letter-spacing:-.02em;line-height:1.25}
.detail__body{line-height:1.6;color:var(--muted-foreground)}
.detail__facts{display:flex;gap:28px;font-size:13px}
.detail__facts dt{margin-bottom:6px;color:var(--muted-foreground)}
.detail__facts dd{display:flex;align-items:center;gap:8px;margin:0;font-weight:500}
.comment{display:flex;gap:12px;padding:14px;border-radius:var(--radius);background:var(--muted)}
.empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:48px 24px;text-align:center}
.empty__icon{display:flex;align-items:center;justify-content:center;width:56px;height:56px;margin-bottom:6px;border-radius:16px;background:var(--accent);color:var(--accent-foreground)}
.empty__title{font-size:17px;font-weight:600}
.empty__text{max-width:320px;font-size:14px;color:var(--muted-foreground)}

/* Marketing */
.site{min-height:calc(var(--loupe-vh) * 100);background:var(--background)}
.nav{display:flex;align-items:center;gap:40px;height:72px;padding:0 64px;border-bottom:1px solid var(--border)}
.nav__links{display:flex;gap:28px;font-size:14px;font-weight:500;color:var(--muted-foreground)}
.nav__cta{display:flex;gap:10px;margin-left:auto}
.logo{display:flex;align-items:center;gap:10px;font-size:18px;font-weight:700;letter-spacing:-.2px}
.hero{display:grid;grid-template-columns:1.05fr 1fr;align-items:center;gap:56px;min-height:calc(var(--loupe-vh) * 60);padding:56px 64px 44px}
.hero__eyebrow{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;background:var(--accent);color:#4f47e6;font-size:13px;font-weight:600}
.dark .hero__eyebrow{color:var(--brand-300)}
.hero__title{margin-top:16px;font-size:54px;font-weight:750;line-height:1.05;letter-spacing:-1.5px}
.hero__lead{max-width:540px;margin-top:18px;font-size:18px;line-height:1.6;color:var(--muted-foreground)}
.hero__actions{display:flex;gap:12px;margin-top:28px}
.hero__note{margin-top:14px;font-size:12.5px;color:#a1a1aa}
.hero__mock{display:flex;flex-direction:column;gap:10px;padding:18px;background:var(--muted);box-shadow:var(--shadow-md)}
.hero__mock-head{display:flex;align-items:center;justify-content:space-between;padding:2px 4px 4px;font-size:13px;font-weight:600}
.logos{display:flex;align-items:center;gap:48px;padding:24px 64px;border-top:1px solid var(--border);border-bottom:1px solid var(--border);font-size:20px;font-weight:700;letter-spacing:-.3px;color:var(--gray-400)}
.logos__label{font-size:13px;font-weight:500;letter-spacing:0;color:var(--muted-foreground)}
.features{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px;padding:64px}
.section-head{grid-column:1/-1;margin-bottom:12px;text-align:center}
.section-head h2{font-size:36px;font-weight:700;line-height:1.15;letter-spacing:-.8px}
.section-head p{margin-top:10px;font-size:16px;color:var(--muted-foreground)}
.feature-card{padding:24px;border:1px solid var(--border);border-radius:var(--radius-lg);background:var(--card)}
.feature-card__icon{display:flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:10px;background:var(--accent);color:var(--accent-foreground)}
.feature-card h3{margin-top:16px;font-size:16px;font-weight:600}
.feature-card p{margin-top:6px;font-size:14px;line-height:1.55;color:var(--muted-foreground)}
.testimonial{display:flex;align-items:center;gap:40px;margin:0 64px;padding:36px 48px;border-radius:20px;background:#fff7ed;color:#7c2d12}
.testimonial__quote{flex:1;font-family:Georgia,"Times New Roman",serif;font-size:23px;line-height:1.45}
.testimonial__who{display:flex;align-items:center;gap:12px;flex:none;font-size:14px}
.testimonial__role{font-size:13px;color:#9a3412}
.pricing{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:start;gap:20px;padding:64px}
.pricing-card{display:flex;flex-direction:column;gap:14px;padding:28px;border:1px solid var(--border);border-radius:var(--radius-lg);background:var(--card);color:var(--card-foreground)}
.pricing-card--featured{--card:var(--brand-600);--card-foreground:#ffffff;--border:var(--brand-600);--muted-foreground:var(--brand-100);box-shadow:var(--shadow-lg)}
.pricing-card__name{font-size:16px;font-weight:600}
.pricing-card__price{font-size:40px;font-weight:700;line-height:1.1;letter-spacing:-1px;color:#18181b}
.dark .pricing-card__price,.pricing-card--featured .pricing-card__price{color:inherit}
.pricing-card__per{margin-left:4px;font-size:14px;font-weight:500;letter-spacing:0;color:var(--muted-foreground)}
.pricing-card__desc{font-size:14px;color:var(--muted-foreground)}
.pricing-card__list{display:flex;flex-direction:column;gap:10px;margin:4px 0 8px;font-size:14px}
.pricing-card__list li{display:flex;align-items:center;gap:8px}
.pricing-card__list .icon{color:var(--success)}
.pricing-card--featured .pricing-card__list .icon{color:#fff}
.cta{margin:0 64px 56px;padding:48px;border-radius:24px;background:var(--gray-900);color:#fff;text-align:center}
.dark .cta{background:var(--brand-800)}
.cta h2{font-size:34px;font-weight:700;letter-spacing:-.6px}
.cta p{margin-top:10px;font-size:16px;color:var(--gray-300)}
.cta__actions{display:flex;justify-content:center;margin-top:26px}
.footer{display:flex;align-items:center;justify-content:space-between;padding:26px 64px;border-top:1px solid #e3e8ef;font-size:13px;color:var(--muted-foreground)}
.footer__links{display:flex;gap:20px}
@media (max-width:640px){
  .nav{gap:12px;height:60px;padding:0 16px}
  .hero{grid-template-columns:minmax(0,1fr);gap:32px;min-height:0;padding:36px 20px 40px}
  .hero__title{font-size:38px;letter-spacing:-1px}
  .hero__lead{font-size:16px}
  .hero__actions{flex-direction:column}
  .logos{flex-wrap:wrap;gap:14px 24px;padding:20px;font-size:16px}
  .logos__label{width:100%}
  .features{grid-template-columns:minmax(0,1fr);gap:14px;padding:48px 20px}
  .section-head h2{font-size:28px}
  .testimonial{flex-direction:column;align-items:flex-start;gap:20px;margin:0 20px;padding:28px 24px}
  .testimonial__quote{font-size:19px}
  .pricing{grid-template-columns:minmax(0,1fr);padding:48px 20px}
  .cta{margin:0 20px 40px;padding:36px 24px}
  .cta h2{font-size:26px}
  .footer{flex-direction:column;align-items:flex-start;gap:12px;padding:24px 20px}
}
`

/** An "original <style> block" of the landing page (critical CSS inlined by the app), kept as-is by capture. */
const LANDING_INLINE_CSS = `.hero__mock{background-image:radial-gradient(circle at 100% 0%,rgba(124,58,237,.12),transparent 55%)}.logos__item:nth-child(4){color:#7c3aed}`

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><rect width="28" height="28" rx="8" fill="#4f46e5"/><path d="M8 14.5l4 4 8-9" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`

const sha1 = (s: string | Buffer) => createHash("sha1").update(s).digest("hex")
const CSS_FILE = `${sha1(APP_CSS)}.css`
const LOGO_FILE = `${sha1(LOGO_SVG)}.svg`

// ═════════════════════════════════════════════════════════════════════════════
// Tiny HTML builder + serializer (assigns data-loupe-id / instance attributes)
// ═════════════════════════════════════════════════════════════════════════════

interface Raw {
  raw: string
}
interface InstMeta {
  id: string
  cmp: string
  chain: string[]
  roots: string[]
  sigParts: string[]
  text: string
  cls?: string
  slot?: string
}
interface InstGroup {
  name: string
  meta?: InstMeta
}
interface El {
  tag: string
  attrs: Record<string, string>
  kids: (El | Raw | string)[]
  inst?: InstGroup
  /** React portal: the component chain continues from these names instead of the DOM ancestors */
  portal?: string[]
}
type Kid = El | Raw | string | number | null | undefined | false | Kid[]
type AttrVal = string | number | boolean | null | undefined

function flat(kids: Kid[], out: (El | Raw | string)[] = []): (El | Raw | string)[] {
  for (const k of kids) {
    if (k == null || k === false) continue
    if (Array.isArray(k)) flat(k, out)
    else if (typeof k === "number") out.push(String(k))
    else out.push(k)
  }
  return out
}

function h(tag: string, attrs?: Record<string, AttrVal> | null, ...kids: Kid[]): El {
  const a: Record<string, string> = {}
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue
    a[k] = v === true ? "" : String(v)
  }
  return { tag, attrs: a, kids: flat(kids) }
}
const raw = (s: string): Raw => ({ raw: s })
const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ") || undefined

/** Mark `el` as the root of a project component instance. */
function C(name: string, el: El): El {
  if (el.inst) throw new Error(`${name}: root already owned by ${el.inst.name}`)
  el.inst = { name }
  return el
}
/** A component that renders a fragment: several sibling roots, one instance. */
function Frag(name: string, ...els: El[]): El[] {
  const g: InstGroup = { name }
  for (const e of els) e.inst = g
  return els
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"])
const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")

function textOf(el: El): string {
  const parts: string[] = []
  const walk = (e: El) => {
    for (const k of e.kids) {
      if (typeof k === "string") parts.push(k)
      else if (!("raw" in k)) walk(k)
    }
  }
  walk(el)
  return parts.join(" ").replace(/\s+/g, " ").trim()
}

function sigPart(el: El): string {
  const cls = (el.attrs.class ?? "").split(/\s+/).filter(Boolean).sort().join(" ")
  return [el.tag, cls, el.attrs["data-slot"] ?? "", el.attrs["data-variant"] ?? "", el.attrs["data-size"] ?? ""].join("|")
}

function serialize(doc: El): { html: string; insts: InstMeta[] } {
  let n = 0
  let k = 0
  const insts: InstMeta[] = []
  let stack: string[] = []
  const walk = (el: El, inSvg: boolean): string => {
    const id = (n++).toString(36)
    const svg = inSvg || el.tag === "svg"
    const saved = stack
    if (el.portal) stack = [...el.portal]
    const a: Record<string, string> = { ...el.attrs, "data-loupe-id": id }
    if (el.inst) {
      const g = el.inst
      stack = [...stack, g.name]
      if (!g.meta) {
        g.meta = {
          id: `i${++k}`,
          cmp: g.name,
          chain: stack.slice(-6),
          roots: [],
          sigParts: [],
          text: "",
          cls: el.attrs.class,
          slot: el.attrs["data-slot"],
        }
        insts.push(g.meta)
      }
      g.meta.roots.push(id)
      g.meta.sigParts.push(sigPart(el))
      g.meta.text = `${g.meta.text} ${textOf(el)}`.trim()
      a["data-loupe-inst"] = g.meta.id
      a["data-loupe-cmp"] = g.meta.cmp
      a["data-loupe-chain"] = g.meta.chain.join(">")
    }
    const attrs = Object.entries(a)
      .map(([key, v]) => (v === "" ? ` ${key}` : ` ${key}="${escAttr(v)}"`))
      .join("")
    let out: string
    if (VOID.has(el.tag)) out = `<${el.tag}${attrs}>`
    else if (svg && el.kids.length === 0) out = `<${el.tag}${attrs}/>`
    else {
      const inner = el.kids.map((c) => (typeof c === "string" ? escText(c) : "raw" in c ? c.raw : walk(c, svg))).join("")
      out = `<${el.tag}${attrs}>${inner}</${el.tag}>`
    }
    stack = saved
    return out
  }
  const html = `<!DOCTYPE html>\n${walk(doc, false)}\n`
  return { html, insts }
}

// ═════════════════════════════════════════════════════════════════════════════
// Components ("the project's React components")
// ═════════════════════════════════════════════════════════════════════════════

interface F {
  id: string
  target: string
  state: string
  viewport: string
  theme: string
  locale: Locale
  w: number
  vh: number
  mobile: boolean
  dark: boolean
  t: Copy
}

const ICONS: Record<string, string> = {
  inbox: "M22 12h-6l-2 3h-4l-2-3H2 M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
  check: "M9 11l3 3L22 4 M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11",
  check2: "M20 6 9 17l-5-5",
  board: "M3 3h7v9H3z M14 3h7v5h-7z M14 12h7v9h-7z M3 16h7v5H3z",
  calendar: "M8 2v4 M16 2v4 M3 10h18 M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  chart: "M3 3v18h18 M18 17V9 M13 17V5 M8 17v-3",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  plus: "M12 5v14 M5 12h14",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.3-4.3",
  menu: "M4 6h16 M4 12h16 M4 18h16",
  bell: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9 M10.3 21a1.94 1.94 0 0 0 3.4 0",
  x: "M18 6 6 18 M6 6l12 12",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2",
  zap: "M13 2 3 14h9l-1 8 10-12h-9l1-8z",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75",
  sparkles: "M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z",
  message: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  share: "M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8 M16 6l-4-4-4 4 M12 2v13",
  chevron: "m6 9 6 6 6-6",
}

function icon(name: string, size = 16, cls = "icon"): El {
  return h(
    "svg",
    { class: cls, width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
    h("path", { d: ICONS[name] }),
  )
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase()

interface BtnOpts {
  variant?: "primary" | "secondary" | "outline" | "ghost" | "marketing"
  size?: "sm" | "md" | "lg" | "icon"
  icon?: string
  cls?: string
  aria?: string
}
function Button(label: Kid, o: BtnOpts = {}): El {
  const variant = o.variant ?? "primary"
  const size = o.size ?? "md"
  return C(
    "Button",
    h(
      "button",
      { type: "button", class: cx("btn", `btn--${variant}`, size !== "md" && `btn--${size}`, o.cls), "data-slot": "button", "data-variant": variant, "data-size": size, "aria-label": o.aria },
      o.icon && icon(o.icon),
      label,
    ),
  )
}
function Badge(label: string, variant: BadgeVariant = "neutral"): El {
  return C("Badge", h("span", { class: cx("badge", `badge--${variant}`), "data-slot": "badge", "data-variant": variant }, label))
}
function Avatar(f: F, who: number, size: "sm" | "md" | "lg" = "md"): El {
  const p = PEOPLE[who]
  const name = p[f.locale]
  return C("Avatar", h("span", { class: cx("avatar", `avatar--${p.tone}`, size !== "md" && `avatar--${size}`), "data-slot": "avatar", "data-size": size, title: name }, initials(name)))
}
function Input(o: { value?: string; placeholder?: string; type?: string }): El {
  return C("Input", h("input", { class: "input", "data-slot": "input", type: o.type ?? "text", value: o.value, placeholder: o.placeholder }))
}
function Textarea(value: string): El {
  return C("Textarea", h("textarea", { class: "input textarea", "data-slot": "textarea", rows: 3 }, value))
}
function Select(content: Kid): El {
  return C("Select", h("div", { class: "select", role: "combobox", "aria-expanded": "false", "data-slot": "select-trigger" }, h("span", { class: "flex items-center gap-2 min-w-0" }, content), icon("chevron")))
}
function SearchInput(f: F): El {
  return C("SearchInput", h("div", { class: "search", "data-slot": "search" }, icon("search"), Input({ placeholder: f.t.app.search, type: "search" })))
}
function Field(label: string, control: Kid): El[] {
  return Frag("Field", h("label", { class: "field-label" }, label), h("div", { class: "field-control" }, control))
}
function Card(cls: string, ...kids: Kid[]): El {
  return C("Card", h("div", { class: cx("card", cls), "data-slot": "card" }, ...kids))
}
function Tabs(labels: string[], active: number, counts?: number[]): El {
  return C(
    "Tabs",
    h(
      "div",
      { class: "tabs", role: "tablist", "data-slot": "tabs-list" },
      labels.map((l, i) =>
        h(
          "button",
          { type: "button", role: "tab", class: cx("tabs__tab", i === active && "tabs__tab--active"), "aria-selected": i === active ? "true" : "false" },
          l,
          counts && h("span", { class: "text-muted-foreground" }, String(counts[i])),
        ),
      ),
    ),
  )
}
function Dialog(title: string, desc: string, body: El, footer: El[], portal: string[]): El[] {
  const overlay = h("div", { class: "dialog-overlay", "data-slot": "dialog-overlay", "data-state": "open", "aria-hidden": "true" })
  const panel = C(
    "Dialog",
    h(
      "div",
      { class: "dialog", role: "dialog", "aria-modal": "true", "data-slot": "dialog-content", "data-state": "open" },
      h(
        "div",
        { class: "dialog__header" },
        h("div", { class: "flex-1" }, h("h2", { class: "dialog__title" }, title), h("p", { class: "dialog__desc" }, desc)),
        Button(null, { variant: "ghost", size: "icon", icon: "x", cls: "btn--xs", aria: "Close" }),
      ),
      h("div", { class: "dialog__body" }, body),
      h("div", { class: "dialog__footer" }, footer),
    ),
  )
  overlay.portal = portal
  panel.portal = portal
  return [overlay, panel]
}
function Logo(f: F): El {
  return C("Logo", h("a", { class: "logo", href: f.locale === "bg" ? "/bg" : "/" }, h("img", { src: `${DATA_URL}assets/${LOGO_FILE}`, width: 28, height: 28, alt: "" }), h("span", null, "Taskly")))
}

// ── app ──
function Sidebar(f: F, active: "inbox" | "board", inboxEmpty = false): El {
  const t = f.t.app
  const item = (key: string, ic: string, label: string, trailing?: Kid) =>
    h("a", { class: cx("sidebar__item", key === active && "sidebar__item--active"), href: "#", "aria-current": key === active ? "page" : undefined }, icon(ic), h("span", { class: "truncate" }, label), trailing)
  return C(
    "Sidebar",
    h(
      "aside",
      { class: "sidebar" },
      h("div", { class: "sidebar__brand" }, Logo(f)),
      item("inbox", "inbox", t.inbox, !inboxEmpty && h("span", { class: "ml-auto" }, Badge("3", "count"))),
      item("mine", "check", t.myTasks, h("span", { class: "sidebar__count text-[#647489]" }, "12")),
      item("board", "board", t.board),
      item("calendar", "calendar", t.calendar),
      item("reports", "chart", t.reports),
      h("div", { class: "sidebar__section" }, t.projects),
      PROJECTS.map((p, i) =>
        h(
          "a",
          { class: "sidebar__item", href: "#" },
          h("span", { class: "project-dot", style: `background: ${p.color};` }),
          h("span", { class: "truncate" }, f.t.projects[i]),
          h("span", { class: "sidebar__count text-[#647489]" }, String(p.count)),
        ),
      ),
      h(
        "div",
        { class: "sidebar__footer" },
        Avatar(f, ME),
        h("div", { class: "min-w-0 flex-1" }, h("div", { class: "text-sm font-medium truncate" }, PEOPLE[ME][f.locale]), h("div", { class: "text-[13px] text-subtle truncate" }, t.email)),
        Button(null, { variant: "ghost", size: "icon", icon: "settings", cls: "btn--xs", aria: "Settings" }),
      ),
    ),
  )
}
function BoardHeader(f: F): El {
  const t = f.t.app
  return C(
    "Header",
    h(
      "header",
      { class: "header" },
      h("h1", { class: "header__title" }, t.boardTitle),
      Badge(t.sprint, "brand"),
      h("div", { class: "header__spacer" }),
      SearchInput(f),
      h("div", { class: "avatar-stack" }, [0, 1, 2, 3].map((i) => Avatar(f, i, "sm"))),
      Button(t.share, { variant: "outline", icon: "share" }),
      Button(t.newTask, { icon: "plus" }),
    ),
  )
}
function InboxHeader(f: F, tabs: El): El {
  return C("Header", h("header", { class: "header" }, h("h1", { class: "header__title" }, f.t.inbox.title), tabs, h("div", { class: "header__spacer" }), Button(f.t.inbox.markAll, { variant: "ghost", icon: "check2" })))
}
function MobileHeader(f: F, title: string): El {
  return C(
    "Header",
    h(
      "header",
      { class: "header header--mobile" },
      Button(null, { variant: "ghost", size: "icon", icon: "menu", aria: "Menu" }),
      h("h1", { class: "header__title" }, title),
      Button(null, { variant: "ghost", size: "icon", icon: "search", aria: "Search" }),
      Avatar(f, ME, "sm"),
    ),
  )
}
function MobileTabBar(f: F, active: keyof Copy["tabbar"]): El {
  const items: [keyof Copy["tabbar"], string][] = [
    ["board", "board"],
    ["inbox", "inbox"],
    ["mine", "check"],
    ["settings", "settings"],
  ]
  return C("MobileTabBar", h("nav", { class: "tabbar" }, items.map(([k, ic]) => h("a", { class: cx("tabbar__item", k === active && "tabbar__item--active"), href: "#" }, icon(ic, 20, "icon icon-lg"), f.t.tabbar[k]))))
}
function TaskCard(f: F, task: Task, compact = false): El {
  const t = f.t
  return C(
    "TaskCard",
    h(
      "article",
      { class: cx("task-card", task.done && "task-card--done", compact && "task-card--compact"), "data-state": task.done ? "done" : "open" },
      h("h4", { class: "task-card__title" }, t.tasks[task.key]),
      task.labels.length > 0 && h("div", { class: "task-card__labels" }, task.labels.map((l) => Badge(t.labels[l], LABEL_VARIANT[l]))),
      task.progress != null && h("div", { class: "task-card__progress" }, h("span", { style: `width: ${Math.round(task.progress * 100)}%;` })),
      h(
        "div",
        { class: "task-card__meta" },
        icon("clock", 14, "icon icon-sm"),
        h("span", { class: cx(task.due === "overdue" && "task-card__due--overdue") }, t.due[task.due]),
        task.comments != null && [icon("message", 14, "icon icon-sm"), h("span", null, String(task.comments))],
        h("span", { class: "ml-auto" }, Avatar(f, task.who, "sm")),
      ),
    ),
  )
}
function BoardColumn(f: F, col: Col, scroll?: string): El {
  const tasks = BOARD[col]
  return C(
    "BoardColumn",
    h(
      "section",
      { class: "column", "data-column": col },
      h(
        "div",
        { class: "column__head" },
        h("span", { class: "column__dot", style: `background: ${COL_COLOR[col]};` }),
        h("span", null, f.t.columns[col]),
        Badge(String(tasks.length)),
        Button(null, { variant: "ghost", size: "icon", icon: "plus", cls: "btn--xs ml-auto", aria: "Add task" }),
      ),
      h("div", { class: "column__list", "data-loupe-scroll": scroll }, tasks.map((task) => TaskCard(f, task))),
    ),
  )
}
function NewTaskForm(f: F): El {
  const t = f.t.newTask
  return C(
    "NewTaskForm",
    h(
      "form",
      { class: "form" },
      Field(t.fTitle, Input({ value: t.fTitleValue })),
      Field(t.fDesc, Textarea(t.fDescValue)),
      h(
        "div",
        { class: "form-row" },
        h("div", null, Field(t.fStatus, Select([h("span", { class: "column__dot", style: `background: ${COL_COLOR.todo};` }), f.t.columns.todo]))),
        h("div", null, Field(t.fAssignee, Select([Avatar(f, 0, "sm"), h("span", { class: "truncate" }, PEOPLE[0][f.locale])]))),
      ),
      Field(t.fLabels, h("div", { class: "flex items-center gap-2" }, Badge(f.t.labels.design, "brand"), Badge(f.t.labels.research, "success"), Button("+", { variant: "outline", size: "sm" }))),
    ),
  )
}
function InboxItem(f: F, it: InboxEntry): El {
  const t = f.t
  return C(
    "InboxItem",
    h(
      "div",
      { class: cx("inbox-item", it.unread && "inbox-item--unread") },
      h("span", { class: cx("inbox-item__dot", !it.unread && "inbox-item__dot--read") }),
      Avatar(f, it.who),
      h(
        "div",
        { class: "min-w-0 flex-1" },
        h("p", { class: "inbox-item__text" }, h("strong", { class: "font-semibold" }, PEOPLE[it.who][f.locale]), " ", t.inbox.actions[it.action], " ", h("span", { class: "font-medium" }, t.tasks[it.task])),
        h("div", { class: "inbox-item__meta" }, h("span", null, t.inbox.ago[it.ago]), h("span", null, "·"), h("span", null, t.projects[it.project])),
      ),
    ),
  )
}
function DetailCard(f: F): El {
  const t = f.t
  return Card(
    "detail",
    h("div", { class: "detail__eyebrow" }, t.inbox.eyebrow),
    h("h2", { class: "detail__title" }, t.tasks.onboarding),
    h("div", { class: "flex gap-2" }, Badge(t.labels.design, "brand"), Badge(t.labels.urgent, "warning"), Badge(t.due.overdue, "danger")),
    h("p", { class: "detail__body text-[15.5px]" }, t.inbox.body),
    h(
      "dl",
      { class: "detail__facts" },
      h("div", null, h("dt", null, t.inbox.assignee), h("dd", null, Avatar(f, 0, "sm"), PEOPLE[0][f.locale])),
      h("div", null, h("dt", null, t.inbox.due), h("dd", null, icon("calendar", 14, "icon icon-sm"), t.due.oct30)),
    ),
    h("div", { class: "comment" }, Avatar(f, 3), h("div", null, h("div", { class: "text-sm font-semibold" }, PEOPLE[3][f.locale]), h("p", { class: "text-sm mt-1" }, t.inbox.comment))),
    Input({ placeholder: t.inbox.reply }),
  )
}
function EmptyState(f: F): El {
  const t = f.t.inbox
  return C(
    "EmptyState",
    h(
      "div",
      { class: "empty" },
      h("div", { class: "empty__icon" }, icon("inbox", 24, "icon icon-lg")),
      h("h2", { class: "empty__title" }, t.emptyTitle),
      h("p", { class: "empty__text" }, t.emptyText),
      Button(t.emptyCta, { variant: "outline", icon: "board" }),
    ),
  )
}
function AppShellMobile(f: F, active: keyof Copy["tabbar"], ...rows: El[]): El {
  return C("AppShell", h("div", { class: "app app--mobile" }, rows, MobileTabBar(f, active)))
}

// ── marketing ──
function SiteNav(f: F): El {
  const t = f.t.site
  return C(
    "SiteNav",
    h(
      "header",
      { class: "nav" },
      Logo(f),
      !f.mobile && h("nav", { class: "nav__links" }, [t.product, t.pricing, t.customers, t.docs].map((x) => h("a", { href: "#" }, x))),
      h("div", { class: "nav__cta" }, f.mobile ? Button(null, { variant: "ghost", size: "icon", icon: "menu", aria: "Menu" }) : [Button(t.login, { variant: "ghost" }), Button(t.getStarted)]),
    ),
  )
}
function Hero(f: F): El {
  const t = f.t.hero
  return C(
    "Hero",
    h(
      "section",
      { class: "hero" },
      h(
        "div",
        null,
        h("span", { class: "hero__eyebrow" }, icon("sparkles", 14, "icon icon-sm"), t.eyebrow),
        h("h1", { class: "hero__title" }, t.title),
        h("p", { class: "hero__lead" }, t.lead),
        h("div", { class: "hero__actions" }, Button(t.cta, { variant: "marketing", size: "lg" }), Button(t.demo, { variant: "outline", size: "lg" })),
        h("p", { class: "hero__note" }, t.note),
      ),
      Card(
        "hero__mock",
        h("div", { class: "hero__mock-head" }, h("span", null, t.mock), h("div", { class: "avatar-stack" }, [0, 1, 2].map((i) => Avatar(f, i, "sm")))),
        [BOARD.progress[0], BOARD.todo[0], BOARD.review[0]].map((task) => TaskCard(f, task, true)),
      ),
    ),
  )
}
function FeatureCard(ic: string, title: string, text: string): El {
  return C("FeatureCard", h("article", { class: "feature-card" }, h("div", { class: "feature-card__icon" }, icon(ic, 20, "icon icon-lg")), h("h3", null, title), h("p", null, text)))
}
function Testimonial(f: F): El {
  return C(
    "Testimonial",
    h(
      "figure",
      { class: "testimonial" },
      h("blockquote", { class: "testimonial__quote" }, f.t.quote.text),
      h("figcaption", { class: "testimonial__who" }, Avatar(f, 0, "lg"), h("div", null, h("div", { class: "font-semibold" }, PEOPLE[0][f.locale]), h("div", { class: "testimonial__role" }, f.t.quote.role))),
    ),
  )
}
function PricingCard(f: F, p: Copy["pricing"]["plans"][number], featured: boolean): El {
  const t = f.t.pricing
  return C(
    "PricingCard",
    h(
      "article",
      { class: cx("pricing-card", featured && "pricing-card--featured") },
      h("div", { class: "flex items-center justify-between" }, h("h3", { class: "pricing-card__name" }, p.name), featured && Badge(t.popular, "brand")),
      h("div", { class: "pricing-card__price" }, p.price, h("span", { class: "pricing-card__per" }, t.per)),
      h("p", { class: "pricing-card__desc" }, p.desc),
      h("ul", { class: "pricing-card__list" }, p.features.map((x) => h("li", null, icon("check2"), x))),
      Button(p.cta, { variant: featured ? "secondary" : "outline", cls: "w-full" }),
    ),
  )
}
function SiteFooter(f: F): El {
  return C("SiteFooter", h("footer", { class: "footer" }, h("span", null, f.t.footer.copy), h("nav", { class: "footer__links" }, f.t.footer.links.map((x) => h("a", { href: "#" }, x)))))
}
function SignupForm(f: F): El {
  const s = f.t.signup
  return C(
    "SignupForm",
    h("form", { class: "form" }, Field(s.email, Input({ value: s.emailValue, type: "email" })), Field(s.name, Input({ placeholder: s.namePlaceholder })), h("p", { class: "text-xs text-muted-foreground" }, s.terms)),
  )
}

// ── screens ──
function landingScreen(f: F, signup: boolean): El {
  const t = f.t
  return h(
    "body",
    signup ? { style: "overflow: hidden;", "data-scroll-locked": "1" } : null,
    h(
      "div",
      { class: "site" },
      SiteNav(f),
      h(
        "main",
        null,
        Hero(f),
        h("section", { class: "logos" }, h("span", { class: "logos__label" }, t.trusted), COMPANIES.map((c) => h("span", { class: "logos__item" }, c))),
        h("section", { class: "features" }, h("div", { class: "section-head" }, h("h2", null, t.features.title), h("p", null, t.features.lead)), t.features.items.map(([ic, title, text]) => FeatureCard(ic, title, text))),
        Testimonial(f),
        h("section", { class: "pricing" }, h("div", { class: "section-head" }, h("h2", null, t.pricing.title), h("p", null, t.pricing.lead)), t.pricing.plans.map((p, i) => PricingCard(f, p, i === 1))),
        h("section", { class: "cta" }, h("h2", null, t.cta.title), h("p", null, t.cta.lead), h("div", { class: "cta__actions" }, Button(t.hero.cta, { variant: "marketing", size: "lg" }))),
      ),
      SiteFooter(f),
    ),
    signup && Dialog(t.signup.title, t.signup.desc, SignupForm(f), [Button(t.signup.cancel, { variant: "ghost" }), Button(t.signup.submit)], []),
  )
}
function boardScreen(f: F, dialog: boolean): El {
  const t = f.t
  const shell = f.mobile
    ? AppShellMobile(
        f,
        "board",
        MobileHeader(f, t.app.boardTitle),
        h("div", { class: "m-tabs" }, Tabs(COLS.map((c) => t.columns[c]), 0, COLS.map((c) => BOARD[c].length))),
        h("div", { class: "m-list", "data-slot": "board", "data-loupe-scroll": "0,96" }, BOARD.todo.map((task) => TaskCard(f, task))),
      )
    : C(
        "AppShell",
        h("div", { class: "app" }, Sidebar(f, "board"), h("div", { class: "main" }, BoardHeader(f), h("div", { class: "board", "data-slot": "board" }, COLS.map((c) => BoardColumn(f, c, c === "todo" ? "0,96" : undefined))))),
      )
  return h(
    "body",
    dialog ? { style: "overflow: hidden;", "data-scroll-locked": "1" } : null,
    shell,
    dialog && Dialog(t.newTask.title, t.newTask.desc, NewTaskForm(f), [Button(t.newTask.cancel, { variant: "ghost" }), Button(t.newTask.create, { icon: "plus" })], ["AppShell"]),
  )
}
function inboxScreen(f: F, empty: boolean): El {
  const t = f.t.inbox
  const tabs = Tabs([t.all, t.mentions, t.assigned], 0, empty ? undefined : [7, 2, 3])
  if (f.mobile)
    return h(
      "body",
      null,
      AppShellMobile(f, "inbox", MobileHeader(f, t.title), h("div", { class: "m-tabs" }, tabs), empty ? EmptyState(f) : h("div", { class: "m-list m-list--plain" }, INBOX.map((it) => InboxItem(f, it)))),
    )
  return h(
    "body",
    null,
    C(
      "AppShell",
      h(
        "div",
        { class: "app" },
        Sidebar(f, "inbox", empty),
        h(
          "div",
          { class: "main" },
          InboxHeader(f, tabs),
          empty ? EmptyState(f) : h("div", { class: "inbox" }, h("div", { class: "inbox__list" }, INBOX.map((it) => InboxItem(f, it))), h("div", { class: "inbox__detail" }, DetailCard(f))),
        ),
      ),
    ),
  )
}

function freezeCss(vh: number): string {
  return `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}html{scroll-behavior:auto!important}:root{--loupe-vh:${vh / 100}px}`
}

function frameDocument(f: F): { doc: El; title: string } {
  let body: El
  let title: string
  let inlineCss: string | undefined
  if (f.target === "landing") {
    body = landingScreen(f, f.state === "signup-open")
    title = f.t.docTitle.landing
    inlineCss = LANDING_INLINE_CSS
  } else if (f.target === "board") {
    body = boardScreen(f, f.state === "new-task")
    title = f.t.docTitle.board
  } else if (f.target === "inbox") {
    body = inboxScreen(f, f.state === "empty")
    title = f.t.docTitle.inbox
  } else throw new Error(`unknown demo target ${f.target}`)
  const doc = h(
    "html",
    { "data-loupe-frame": f.id, "data-loupe-vh": f.vh, lang: f.locale, class: f.dark ? "dark" : "light", style: `color-scheme: ${f.dark ? "dark" : "light"};` },
    h(
      "head",
      null,
      h("meta", { charset: "utf-8" }),
      h("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
      h("title", null, title),
      h("link", { rel: "stylesheet", href: `${DATA_URL}assets/${CSS_FILE}`, "data-loupe-asset": "/_next/static/css/app/layout.css" }),
      inlineCss && h("style", null, raw(inlineCss)),
      h("style", { id: "loupe-freeze" }, raw(freezeCss(f.vh))),
    ),
    body,
  )
  return { doc, title }
}

// ═════════════════════════════════════════════════════════════════════════════
// In-page code (plain JS strings — never pass tsx-compiled functions to page.evaluate)
// ═════════════════════════════════════════════════════════════════════════════

/** Restores scroll offsets, then returns census rows (raw computed colors) + instance rects. */
const MEASURE_JS = String.raw`(() => {
  const r1 = (v) => Math.round(v * 10) / 10;
  const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? r1(n) : 0; };
  for (const el of document.querySelectorAll('[data-loupe-scroll]')) {
    const parts = (el.getAttribute('data-loupe-scroll') || '0,0').split(',').map(Number);
    el.scrollLeft = parts[0] || 0; el.scrollTop = parts[1] || 0;
  }
  const vw = window.innerWidth, vh = window.innerHeight, sx = window.scrollX, sy = window.scrollY;
  const html = document.documentElement, body = document.body;
  function visibleIn(el, r) {
    let x1 = Math.max(r.left, 0), y1 = Math.max(r.top, 0), x2 = Math.min(r.right, vw), y2 = Math.min(r.bottom, vh);
    if (getComputedStyle(el).position === 'fixed') return x2 > x1 && y2 > y1;
    for (let a = el.parentElement; a && a !== body && a !== html; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const ar = a.getBoundingClientRect();
        x1 = Math.max(x1, ar.left); y1 = Math.max(y1, ar.top); x2 = Math.min(x2, ar.right); y2 = Math.min(y2, ar.bottom);
      }
      if (x2 <= x1 || y2 <= y1) return false;
      if (cs.position === 'fixed') break;
    }
    return x2 > x1 && y2 > y1;
  }
  const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
  const CORNERS = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'];
  const all = [html, body].concat(Array.from(body.querySelectorAll('*')));
  const rows = [];
  for (const el of all) {
    const id = el.getAttribute('data-loupe-id');
    if (id == null) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') continue;
    const r = el.getBoundingClientRect();
    const isRoot = el === html || el === body;
    if (!isRoot && (r.width <= 0 || r.height <= 0 || !visibleIn(el, r))) continue;
    const op = parseFloat(cs.opacity);
    if (op === 0) continue;
    const row = { id: id, p: el.parentElement ? el.parentElement.getAttribute('data-loupe-id') : null, tag: el.tagName.toLowerCase() };
    const owner = el.closest('[data-loupe-cmp]');
    if (owner) row.cmp = owner.getAttribute('data-loupe-cmp');
    row.r = [r1(r.left + sx), r1(r.top + sy), r1(r.width), r1(r.height)];
    let own = '';
    for (const n of el.childNodes) if (n.nodeType === 3) own += n.nodeValue;
    own = own.replace(/\s+/g, ' ').trim();
    if (own) { row.t = 1; row.tx = own.slice(0, 60); }
    row.c = cs.color;
    row.bg = cs.backgroundColor;
    let bw = 0, bc = null;
    for (const s of SIDES) {
      const w = parseFloat(cs['border' + s + 'Width']) || 0;
      const st = cs['border' + s + 'Style'];
      if (w > 0 && st !== 'none' && st !== 'hidden') { if (w > bw) bw = w; if (bc == null) bc = cs['border' + s + 'Color']; }
    }
    if (bw > 0) { row.bc = bc; row.bw = r1(bw); }
    if (el instanceof SVGElement) {
      if (cs.fill && cs.fill !== 'none') row.fill = cs.fill;
      if (cs.stroke && cs.stroke !== 'none') row.stroke = cs.stroke;
    }
    row.ff = (cs.fontFamily.split(',')[0] || '').trim().replace(/^["']|["']$/g, '');
    row.fs = num(cs.fontSize);
    row.fw = parseInt(cs.fontWeight, 10) || 400;
    row.lh = cs.lineHeight === 'normal' ? null : num(cs.lineHeight);
    row.ls = cs.letterSpacing === 'normal' ? 0 : num(cs.letterSpacing);
    const rad = CORNERS.map((k) => {
      const v = (cs['border' + k + 'Radius'] || '0').split(' ')[0];
      return v.endsWith('%') ? r1(parseFloat(v) / 100 * Math.min(r.width, r.height)) : num(v);
    });
    if (rad.some((v) => v > 0)) row.rad = rad.join(' ');
    if (cs.boxShadow && cs.boxShadow !== 'none') row.sh = cs.boxShadow;
    const pad = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(num);
    if (pad.some((v) => v > 0)) row.pad = pad.join(' ');
    if (/flex|grid/.test(cs.display)) {
      const rg = cs.rowGap === 'normal' ? 0 : num(cs.rowGap), cg = cs.columnGap === 'normal' ? 0 : num(cs.columnGap);
      if (rg || cg) row.gap = rg + ' ' + cg;
    }
    if (op < 1) row.op = Math.round(op * 100) / 100;
    const cls = (el.getAttribute('class') || '').trim();
    if (cls) row.cls = cls.slice(0, 300);
    const st = el.getAttribute('style');
    if (st) {
      const names = []; const re = /var\(\s*(--[\w-]+)/g; let m;
      while ((m = re.exec(st))) if (names.indexOf(m[1]) < 0) names.push(m[1]);
      if (names.length) row.iv = names;
    }
    rows.push(row);
  }
  const inst = {};
  for (const el of document.querySelectorAll('[data-loupe-inst]')) {
    const k = el.getAttribute('data-loupe-inst');
    const r = el.getBoundingClientRect();
    const box = [r.left + sx, r.top + sy, r.right + sx, r.bottom + sy];
    const prev = inst[k];
    inst[k] = prev ? [Math.min(prev[0], box[0]), Math.min(prev[1], box[1]), Math.max(prev[2], box[2]), Math.max(prev[3], box[3])] : box;
  }
  const rects = {};
  for (const k in inst) { const b = inst[k]; rects[k] = { x: r1(b[0]), y: r1(b[1]), w: r1(b[2] - b[0]), h: r1(b[3] - b[1]) }; }
  return { rows: rows, inst: rects };
})()`

/** Resolved token values + the computed form of shadow/radius tokens (for audit matching). */
const PROBE_JS = String.raw`((names) => {
  const cs = getComputedStyle(document.documentElement);
  const values = {}, shadow = {}, radius = {};
  for (const n of names) values[n] = cs.getPropertyValue(n).trim();
  const probe = document.createElement('div');
  document.body.appendChild(probe);
  for (const n of names) {
    if (n.indexOf('--shadow') === 0) { probe.style.boxShadow = 'var(' + n + ')'; shadow[n] = getComputedStyle(probe).boxShadow; }
    if (n.indexOf('--radius') === 0) { probe.style.borderRadius = 'var(' + n + ')'; radius[n] = getComputedStyle(probe).borderTopLeftRadius; }
  }
  probe.remove();
  return { values: values, shadow: shadow, radius: radius };
})`

// ═════════════════════════════════════════════════════════════════════════════
// Color helpers (culori)
// ═════════════════════════════════════════════════════════════════════════════

const toRgb = converter("rgb")
const toOklch = converter("oklch")
const dOk = differenceEuclidean("oklab")

function norm(css: string | undefined | null): string | undefined {
  if (!css) return undefined
  const c = parseColor(css)
  if (!c) return undefined
  const a = c.alpha ?? 1
  if (a <= 0) return undefined
  return a >= 1 ? formatHex(c) : formatHex8(c)
}
const alphaOf = (hex: string) => (hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1)
function over(fg: string, bg: string): string {
  const f = toRgb(parseColor(fg))
  const b = toRgb(parseColor(bg))
  if (!f || !b) return bg
  const a = f.alpha ?? 1
  return formatHex({ mode: "rgb", r: f.r * a + b.r * (1 - a), g: f.g * a + b.g * (1 - a), b: f.b * a + b.b * (1 - a) })
}
function oklchOf(hex: string): [number, number, number] {
  const o = toOklch(parseColor(hex))
  const r4 = (v: number) => Math.round(v * 10000) / 10000
  return o ? [r4(o.l), r4(o.c), r4(o.h ?? 0)] : [0, 0, 0]
}

// ═════════════════════════════════════════════════════════════════════════════
// Fake project sources (component files + source audit)
// ═════════════════════════════════════════════════════════════════════════════

const COMPONENT_FILES: Record<string, string[]> = {
  Button: ["components/ui/button.tsx"],
  Badge: ["components/ui/badge.tsx", "components/marketing/badge.tsx"],
  Avatar: ["components/ui/avatar.tsx"],
  Input: ["components/ui/input.tsx"],
  Textarea: ["components/ui/textarea.tsx"],
  Select: ["components/ui/select.tsx"],
  SearchInput: ["components/ui/search-input.tsx"],
  Field: ["components/ui/field.tsx"],
  Card: ["components/ui/card.tsx"],
  Tabs: ["components/ui/tabs.tsx"],
  Dialog: ["components/ui/dialog.tsx"],
  Logo: ["components/brand/logo.tsx"],
  AppShell: ["components/app/app-shell.tsx"],
  Sidebar: ["components/app/sidebar.tsx"],
  Header: ["components/app/header.tsx"],
  MobileTabBar: ["components/app/mobile-tab-bar.tsx"],
  BoardColumn: ["components/board/board-column.tsx"],
  TaskCard: ["components/board/task-card.tsx"],
  NewTaskForm: ["components/board/new-task-form.tsx"],
  InboxItem: ["components/inbox/inbox-item.tsx"],
  EmptyState: ["components/inbox/empty-state.tsx"],
  SiteNav: ["components/marketing/site-nav.tsx"],
  Hero: ["components/marketing/hero.tsx"],
  FeatureCard: ["components/marketing/feature-card.tsx"],
  Testimonial: ["components/marketing/testimonial.tsx"],
  PricingCard: ["components/marketing/pricing-card.tsx"],
  SiteFooter: ["components/marketing/site-footer.tsx"],
  SignupForm: ["components/marketing/signup-form.tsx"],
}

/** Hand-written bodies for the files that carry drift; every other component gets a plain template. */
const SOURCE_BODIES: Record<string, string> = {
  "components/board/task-card.tsx": `import { Avatar } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import type { Task } from "@/lib/types"

export function TaskCard({ task, compact }: { task: Task; compact?: boolean }) {
  const overdue = task.due === "overdue"
  return (
    <article className={cn("task-card rounded-[12px] p-[14px_15px]", task.done && "task-card--done", compact && "p-[12px_13px]")}>
      <h4 className="text-[14px] font-[550] leading-[1.35]">{task.title}</h4>
      <div className="flex flex-wrap gap-1.5">
        {task.labels.map((l) => (
          <Badge key={l.id} variant={l.variant}>{l.name}</Badge>
        ))}
      </div>
      {task.progress != null && (
        <div className="h-1 rounded-[2px] bg-gray-200">
          <span className="block h-full rounded-[2px] bg-brand-500" style={{ width: \`\${task.progress * 100}%\` }} />
        </div>
      )}
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className={overdue ? "font-semibold text-[#e11d48]" : undefined}>{task.dueLabel}</span>
        <Avatar size="sm" person={task.assignee} className="ml-auto" />
      </div>
    </article>
  )
}
`,
  "components/app/sidebar.tsx": `import { Avatar } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Logo } from "@/components/brand/logo"
import { cn } from "@/lib/utils"

export function Sidebar({ active, projects, me }: SidebarProps) {
  return (
    <aside className="flex flex-col gap-0.5 bg-gray-50 px-3 py-[14px] dark:bg-[#0b1120]">
      <Logo className="px-2 pb-[14px]" />
      <NavItem href="/inbox" active={active === "inbox"} trailing={<Badge variant="count">3</Badge>} />
      <NavItem href="/tasks" active={active === "mine"} trailing={<span className="ml-auto text-[12px] text-[#647489]">12</span>} />
      <p className="mt-[18px] px-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] !text-gray-400">Projects</p>
      {projects.map((p) => (
        <a key={p.id} className="flex h-[34px] items-center gap-2.5 rounded-[8px] px-2.5">
          <span className="size-2 rounded-[3px]" style={{ background: p.color }} />
          {p.name}
        </a>
      ))}
      <div className="mt-auto flex items-center gap-2.5 border-t pt-3">
        <Avatar person={me} />
        <span className="truncate text-[13px] text-gray-400">{me.email}</span>
      </div>
    </aside>
  )
}
`,
  "components/marketing/hero.tsx": `import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { TaskCard } from "@/components/board/task-card"

export function Hero({ tasks }: { tasks: Task[] }) {
  return (
    <section className="grid grid-cols-[1.05fr_1fr] items-center gap-14 px-16 pb-11 pt-14">
      <div>
        <span className="inline-flex rounded-full bg-accent px-2.5 py-1 text-[13px] font-semibold text-[#4f47e6]">New: AI weekly planning</span>
        <h1 className="mt-4 text-[54px] font-[750] leading-[1.05] tracking-[-1.5px]">Plan less. Ship more.</h1>
        <p className="mt-[18px] max-w-[540px] text-lg text-muted-foreground">…</p>
        <div className="mt-7 flex gap-3">
          <Button variant="marketing" size="lg" className="rounded-full bg-[#4f47e6] shadow-[0_8px_20px_-6px_rgba(79,70,229,.55)]">Start for free</Button>
          <Button variant="outline" size="lg">Book a demo</Button>
        </div>
        <p className="mt-3.5 text-[12.5px] text-[#a1a1aa]">Free for teams up to 5 · No credit card required</p>
      </div>
      <Card className="flex flex-col gap-2.5 bg-muted p-[18px] shadow-md">{tasks.map((t) => <TaskCard key={t.id} task={t} compact />)}</Card>
    </section>
  )
}
`,
  "components/marketing/pricing-card.tsx": `import { Badge } from "@/components/marketing/badge"
import { Button } from "@/components/ui/button"

export function PricingCard({ plan, featured }: PricingCardProps) {
  return (
    <article
      className="flex flex-col gap-3.5 rounded-xl border p-7"
      style={featured ? ({ "--card": "var(--brand-600)", "--card-foreground": "#ffffff" } as React.CSSProperties) : undefined}
    >
      <h3 className="text-base font-semibold">{plan.name}</h3>
      <div className="text-[40px] font-bold tracking-[-1px] text-[#18181b] dark:text-inherit">{plan.price}</div>
      <ul className="my-1 flex flex-col gap-2.5">{plan.features.map((f) => <li key={f}>{f}</li>)}</ul>
      <Button variant={featured ? "secondary" : "outline"} className="w-full">{plan.cta}</Button>
    </article>
  )
}
`,
  "components/marketing/testimonial.tsx": `export function Testimonial({ quote, person }: TestimonialProps) {
  return (
    <figure className="mx-16 flex items-center gap-10 rounded-[20px] bg-[#fff7ed] px-12 py-9 text-[#7c2d12]">
      <blockquote className="flex-1 font-[Georgia] text-[23px] leading-[1.45]">{quote}</blockquote>
      <figcaption className="flex items-center gap-3">
        <Avatar person={person} size="lg" />
        <span className="text-[13px] text-[#9a3412]">{person.role}</span>
      </figcaption>
    </figure>
  )
}
`,
  "components/ui/badge.tsx": `import { cva, type VariantProps } from "class-variance-authority"

const badgeVariants = cva("inline-flex h-[22px] items-center gap-1 rounded-full px-[9px] text-[11.5px] font-semibold", {
  variants: {
    variant: {
      neutral: "bg-muted text-muted-foreground",
      brand: "bg-accent text-accent-foreground",
      success: "bg-[#dcfce7] text-[#166534]",
      warning: "bg-warning text-white",
      info: "bg-[#dbeafe] text-[#1d4ed8]",
      danger: "bg-[#fee2e2] text-[#b91c1c]",
      count: "h-[18px] bg-primary px-1.5 text-[11px] text-primary-foreground",
    },
  },
})

export function Badge({ variant = "neutral", ...props }: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" data-variant={variant} className={badgeVariants({ variant })} {...props} />
}
`,
  "components/marketing/badge.tsx": `// Duplicate of components/ui/badge.tsx with its own colors (marketing pages).
export function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold"
      style={{ background: "rgba(79, 70, 229, 0.12)", color: "hsl(243 75% 59%)" }}
    >
      {children}
    </span>
  )
}
`,
  "components/ui/avatar.tsx": `const TONES = ["#c2410c", "#0369a1", "#6d28d9", "#047857", "#be185d"]

export function Avatar({ person, size = "md" }: AvatarProps) {
  const px = size === "sm" ? 22 : size === "lg" ? 40 : 28
  return (
    <span
      data-slot="avatar"
      className="inline-flex items-center justify-center rounded-full text-[11px] font-semibold text-white"
      style={{ width: px, height: px, background: TONES[person.tone] }}
    >
      {initials(person.name)}
    </span>
  )
}
`,
  "components/ui/dialog.tsx": `export function DialogContent({ className, children, ...props }: DialogContentProps) {
  return (
    <DialogPortal>
      <DialogOverlay className="fixed inset-0 z-[50] bg-[rgb(2_6_23/0.55)]" />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn("fixed left-1/2 top-1/2 z-[50] w-[min(480px,calc(100%-32px))] -translate-x-1/2 -translate-y-1/2 rounded-[14px] border bg-card shadow-lg", className)}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}
`,
  "components/ui/input.tsx": `export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return <input data-slot="input" className={cn("h-[38px] w-full rounded-[7px] border border-input bg-background px-3 text-sm", className)} {...props} />
}
`,
  "components/inbox/empty-state.tsx": `export function EmptyState({ title, text, action }: EmptyStateProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
      <div className="flex size-14 items-center justify-center rounded-[16px]" style={{ background: "oklch(0.96 0.02 277)" }}>
        <InboxIcon className="size-6" />
      </div>
      <h2 className="text-[17px] font-semibold">{title}</h2>
      <p className="max-w-[320px] text-sm text-muted-foreground">{text}</p>
      {action}
    </div>
  )
}
`,
  "components/app/header.tsx": `export function Header({ title, children }: HeaderProps) {
  return (
    <header className="flex h-[var(--header-height)] items-center gap-3 border-b bg-background px-[22px]">
      <h1 className="text-[17px] font-[650] tracking-[-0.01em]">{title}</h1>
      {children}
    </header>
  )
}
`,
  "components/board/new-task-form.tsx": `export function NewTaskForm() {
  return (
    <form className="grid gap-[14px]">
      <Field label="Title"><Input defaultValue="" /></Field>
      <Field label="Description"><Textarea className="!h-[84px]" /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Status"><Select /></Field>
        <Field label="Assignee"><Select /></Field>
      </div>
    </form>
  )
}
`,
  "components/marketing/site-footer.tsx": `export function SiteFooter() {
  return (
    <footer className="flex items-center justify-between border-t border-[#e3e8ef] px-16 py-[26px] text-[13px] text-muted-foreground">
      <span>© 2026 Taskly Inc.</span>
    </footer>
  )
}
`,
}

function genericSource(name: string, file: string): string {
  const tag = /form/i.test(name) ? "form" : /nav|tab/i.test(name) ? "nav" : "div"
  return `import { cn } from "@/lib/utils"

/** ${name} (${file}) */
export function ${name}({ className, ...props }: React.ComponentProps<"${tag}">) {
  return <${tag} data-slot="${slug(name)}" className={cn("${slug(name)}", className)} {...props} />
}
`
}

const SOURCE_RULES: [SourceRule, RegExp][] = [
  ["hex-literal", /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/],
  ["arbitrary-color", /\b(?:bg|text|border|fill|stroke|ring)-\[(?:#|rgb|hsl|oklch)[^\]]*\]/],
  ["rgb-literal", /\brgba?\(/],
  ["hsl-literal", /\bhsla?\(/],
  ["oklch-literal", /\boklch\(/],
  ["arbitrary-text-size", /\btext-\[\d+(?:\.\d+)?(?:px|rem)\]/],
  ["arbitrary-radius", /\brounded(?:-[trbl]{1,2})?-\[[^\]]+\]/],
  ["arbitrary-spacing", /(?:^|[\s"'])-?(?:[mp][trblxy]?|gap(?:-[xy])?)-\[[^\]]+\]/],
  ["inline-style", /style=\{\{|style=\{[^}]/],
  ["important", /(?:^|[\s"'])![a-z][\w-]*|!important/],
  ["arbitrary-other", /\b(?:font|leading|tracking|h|w|z|shadow|size)-\[[^\]]+\]/],
]

function sourceFiles(): Record<string, string> {
  const files: Record<string, string> = {}
  for (const [name, paths] of Object.entries(COMPONENT_FILES)) for (const p of paths) files[p] = SOURCE_BODIES[p] ?? genericSource(name, p)
  files["app/layout.tsx"] = `import "./globals.css"\n\nexport default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en" suppressHydrationWarning>\n      <body className="min-h-screen bg-background font-sans antialiased">{children}</body>\n    </html>\n  )\n}\n`
  files["app/board/page.tsx"] = `export default function BoardPage() {\n  return (\n    <AppShell>\n      <Header title="Product roadmap" />\n      <div className="grid flex-1 grid-cols-4 gap-4 px-[22px] pt-5">{columns}</div>\n    </AppShell>\n  )\n}\n`
  return files
}

function sourceAudit(files: Record<string, string>): SourceAudit {
  const findings: SourceFinding[] = []
  for (const [file, text] of Object.entries(files)) {
    text.split("\n").forEach((line, i) => {
      for (const [rule, re] of SOURCE_RULES) if (re.test(line)) findings.push({ rule, file, line: i + 1, text: line.trim().slice(0, 200) })
    })
  }
  const order = new Map(SOURCE_RULES.map(([r], i) => [r, i]))
  findings.sort((a, b) => order.get(a.rule)! - order.get(b.rule)! || a.file.localeCompare(b.file) || a.line - b.line)
  const byRule: Partial<Record<SourceRule, number>> = {}
  const perFile = new Map<string, { count: number; byRule: Partial<Record<SourceRule, number>> }>()
  for (const fd of findings) {
    byRule[fd.rule] = (byRule[fd.rule] ?? 0) + 1
    const e = perFile.get(fd.file) ?? { count: 0, byRule: {} }
    e.count++
    e.byRule[fd.rule] = (e.byRule[fd.rule] ?? 0) + 1
    perFile.set(fd.file, e)
  }
  const topFiles = [...perFile.entries()]
    .map(([file, e]) => ({ file, ...e }))
    .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file))
    .slice(0, 10)
  return { files: Object.keys(files).length, byRule, topFiles, findings: findings.slice(0, 2000) }
}

// ═════════════════════════════════════════════════════════════════════════════
// Reference images ("phone screenshots")
// ═════════════════════════════════════════════════════════════════════════════

interface RefScreen {
  file: string
  name: string
  title: string
  subtitle: string
  bg: string
  fg: string
  muted: string
  card: string
  accent: string
  accentFg: string
  radius: number
  rows: string[]
  dense?: boolean
  serif?: boolean
}
const REF_GROUPS: { folder: string; title: string; notes: string; screens: RefScreen[] }[] = [
  {
    folder: "calm-palettes",
    title: "Calm palettes",
    notes: [
      "Calm palettes — what we like about these apps",
      "DO: one accent color; neutrals carry the layout",
      "DO: warm off-white backgrounds instead of pure #fff",
      "DO: big, quiet headings with generous line height",
      "DON'T: mix three card radii on one screen",
      "DON'T: use saturated colors for passive information",
    ].join("\n"),
    screens: [
      { file: "01-soft-finance.png", name: "Soft finance", title: "Good morning", subtitle: "Your week at a glance", bg: "#f6f4ef", fg: "#1f2a24", muted: "#6b7a70", card: "#ffffff", accent: "#2f6f4f", accentFg: "#ffffff", radius: 18, rows: ["Groceries", "Rent", "Savings goal", "Gym", "Coffee"] },
      { file: "02-habit-garden.png", name: "Habit garden", title: "Today", subtitle: "3 of 5 habits done", bg: "#f3efe6", fg: "#2b2620", muted: "#857a6a", card: "#fbf9f4", accent: "#b4582f", accentFg: "#ffffff", radius: 14, rows: ["Morning walk", "Read 20 pages", "No sugar", "Stretch", "Journal"], serif: true },
      { file: "03-quiet-notes.png", name: "Quiet notes", title: "Notes", subtitle: "12 notes · synced", bg: "#fafafa", fg: "#18181b", muted: "#71717a", card: "#ffffff", accent: "#3f3f46", accentFg: "#ffffff", radius: 12, rows: ["Offsite ideas", "Q4 goals", "Reading list", "Recipes", "Gift ideas"] },
    ],
  },
  {
    folder: "dense-task-lists",
    title: "Dense task lists",
    notes: [
      "Dense task lists — information density done right",
      "DO: 44 px rows, one line of metadata, right-aligned dates",
      "DO: status as a small colored dot, not a full badge",
      "DO: group headers in small caps with counts",
      "DON'T: put shadows on every row",
      "DON'T: rely on color alone for overdue — add an icon or text",
    ].join("\n"),
    screens: [
      { file: "01-kanban-mobile.png", name: "Kanban (mobile)", title: "Roadmap", subtitle: "In progress · 6", bg: "#0f1115", fg: "#e7e9ee", muted: "#8b93a3", card: "#171a21", accent: "#7c8cff", accentFg: "#0f1115", radius: 10, rows: ["Billing migration", "Dark mode audit", "Push notifications", "Search v2", "Onboarding copy", "Rate limits"], dense: true },
      { file: "02-today-list.png", name: "Today list", title: "Today", subtitle: "8 tasks · 2 overdue", bg: "#ffffff", fg: "#111827", muted: "#6b7280", card: "#ffffff", accent: "#2563eb", accentFg: "#ffffff", radius: 8, rows: ["Reply to Maria", "Review PR #482", "Plan sprint 43", "Update roadmap", "1:1 with Alex", "Ship release notes", "Pay invoices"], dense: true },
      { file: "03-project-overview.png", name: "Project overview", title: "Website", subtitle: "24 open · 61% done", bg: "#f5f6f8", fg: "#1c2230", muted: "#6a7385", card: "#ffffff", accent: "#0f766e", accentFg: "#ffffff", radius: 12, rows: ["Hero redesign", "Pricing copy", "Blog migration", "Analytics", "SEO audit"], dense: true },
    ],
  },
]

function refHtml(s: RefScreen): string {
  const rowH = s.dense ? 48 : 64
  const rows = s.rows
    .map(
      (r, i) =>
        `<div style="display:flex;align-items:center;gap:12px;height:${rowH}px;padding:0 16px;background:${s.card};border-radius:${s.dense ? 0 : s.radius}px;${s.dense ? `border-bottom:1px solid ${s.muted}33;` : "margin-bottom:10px;box-shadow:0 1px 2px rgba(0,0,0,.04);"}">` +
        `<span style="width:${s.dense ? 8 : 22}px;height:${s.dense ? 8 : 22}px;border-radius:50%;${s.dense ? `background:${i % 3 === 0 ? s.accent : s.muted}` : `border:2px solid ${i < 2 ? s.accent : s.muted + "66"};background:${i < 2 ? s.accent : "transparent"}`}"></span>` +
        `<span style="flex:1;font-size:${s.dense ? 15 : 16}px">${r}</span><span style="font-size:13px;color:${s.muted}">${["9:00", "Today", "Mon", "Fri", "Oct 30", "Nov 2", "—"][i % 7]}</span></div>`,
    )
    .join("")
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;width:390px;height:844px;overflow:hidden;background:${s.bg};color:${s.fg};font-family:${s.serif ? "Georgia,serif" : "system-ui,-apple-system,sans-serif"}}
</style></head><body>
<div style="display:flex;justify-content:space-between;padding:14px 26px 0;font:600 15px system-ui">9:41<span>●●● ▮</span></div>
<div style="padding:28px 20px 8px"><div style="font-size:${s.dense ? 30 : 34}px;font-weight:700;letter-spacing:-.5px">${s.title}</div><div style="margin-top:4px;color:${s.muted};font-size:15px">${s.subtitle}</div></div>
<div style="display:flex;gap:8px;padding:12px 20px 16px">${["All", "Mine", "Starred"].map((c, i) => `<span style="padding:6px 12px;border-radius:999px;font:500 13px system-ui;${i === 0 ? `background:${s.accent};color:${s.accentFg}` : `background:${s.card};color:${s.muted}`}">${c}</span>`).join("")}</div>
<div style="padding:0 ${s.dense ? 0 : 16}px">${rows}</div>
<div style="position:absolute;left:0;right:0;bottom:0;display:flex;justify-content:space-around;padding:12px 0 30px;background:${s.card};border-top:1px solid ${s.muted}22;font:500 11px system-ui;color:${s.muted}">${["Home", "Tasks", "Inbox", "Me"].map((x, i) => `<span style="${i === 1 ? `color:${s.accent}` : ""}">${x}</span>`).join("")}</div>
</body></html>`
}

// ═════════════════════════════════════════════════════════════════════════════
// Small infra
// ═════════════════════════════════════════════════════════════════════════════

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json",
  ".woff2": "font/woff2",
}

function startDataServer(dataRoot: string): Promise<{ server: Server; base: string }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost")
    if (!url.pathname.startsWith(DATA_URL)) return void res.writeHead(404).end()
    const file = resolve(dataRoot, decodeURIComponent(url.pathname.slice(DATA_URL.length)))
    if (!file.startsWith(dataRoot) || !existsSync(file)) return void res.writeHead(404).end()
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" }).end(readFileSync(file))
  })
  return new Promise((ok) =>
    server.listen(0, "127.0.0.1", () => {
      const a = server.address()
      ok({ server, base: `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}` })
    }),
  )
}

async function pool<T, R>(items: T[], n: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      for (;;) {
        const i = next++
        if (i >= items.length) return
        out[i] = await fn(items[i], i)
      }
    }),
  )
  return out
}

function writeFile(path: string, data: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}
const writeJson = (path: string, value: unknown, pretty = false) => writeFile(path, JSON.stringify(value, null, pretty ? 2 : undefined) + "\n")

function pushSample(list: Occurrence[], occ: Occurrence) {
  if (list.length < SAMPLE_CAP && !list.some((o) => o.frame === occ.frame)) list.push(occ)
}

// ═════════════════════════════════════════════════════════════════════════════
// Main
// ═════════════════════════════════════════════════════════════════════════════

interface Job {
  meta: Omit<FrameMeta, "height" | "instanceCount" | "fidelity">
  f: F
  insts: InstMeta[]
}
interface Rendered {
  meta: FrameMeta
  rows: CensusRow[]
  instances: InstanceRecord[]
  cls: Record<string, string | undefined>
}

async function main() {
  const t0 = Date.now()
  const config: ResolvedConfig = await loadConfig(CONFIG_FILE)
  const out = config.outDir
  if (!out.startsWith(join(ROOT, "fixtures"))) throw new Error(`refusing to wipe ${out}`)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const capturedAt = new Date().toISOString()

  // ── assets ──
  writeFile(join(out, "assets", CSS_FILE), APP_CSS)
  writeFile(join(out, "assets", LOGO_FILE), LOGO_SVG)

  // ── frame matrix from the config ──
  const targets: TargetMeta[] = []
  const jobs: Job[] = []
  for (const target of config.targets) {
    const states = [...(target.skipDefault ? [] : [{ id: "default", title: "Default", notes: undefined as string | undefined, viewports: undefined, themes: undefined, locales: undefined, fullPage: undefined }]), ...(target.states ?? [])]
    targets.push({
      id: target.id,
      page: target.page,
      section: target.section,
      title: target.title,
      path: target.path,
      notes: target.notes,
      tags: target.tags,
      states: states.map((s) => ({ id: s.id, title: s.title, notes: s.notes })),
    })
    for (const state of states) {
      const vps = state.viewports ?? target.viewports ?? config.defaults.viewports
      const ths = state.themes ?? target.themes ?? config.defaults.themes
      const lcs = state.locales ?? target.locales ?? config.defaults.locales
      for (const viewport of vps)
        for (const theme of ths)
          for (const locale of lcs) {
            if (locale !== "en" && locale !== "bg") throw new Error(`demo copy has no locale ${locale}`)
            const vp = config.viewports[viewport]
            const id = frameId({ target: target.id, state: state.id, viewport, theme, locale })
            const prefix = config.locales[locale].prefix
            const url = target.path === "/" && prefix ? prefix : `${prefix}${target.path}`
            const f: F = { id, target: target.id, state: state.id, viewport, theme, locale, w: vp.width, vh: vp.height, mobile: vp.width < 640, dark: config.themes[theme].colorScheme === "dark", t: COPY[locale] }
            const { doc, title } = frameDocument(f)
            const { html, insts } = serialize(doc)
            writeFile(join(out, "frames", `${id}.html`), html)
            const fullPage = (state.fullPage ?? target.fullPage ?? false) !== false
            jobs.push({
              f,
              insts,
              meta: {
                id,
                target: target.id,
                state: state.id,
                viewport,
                theme,
                locale,
                title: `${target.title} · ${state.title}`,
                url,
                width: vp.width,
                viewportHeight: vp.height,
                fullPage,
                html: `frames/${id}.html`,
                thumb: `thumbs/${id}.png`,
                thumbSmall: `thumbs/${id}.small.webp`,
                original: `originals/${id}.png`,
                census: `census/${id}.json`,
                instances: `instances/${id}.json`,
                documentTitle: title,
                capturedAt,
              },
            })
          }
    }
  }
  // a couple of capture warnings so the board has something to show
  const warn = (id: string, w: string) => {
    const j = jobs.find((x) => x.meta.id === id)
    if (j) j.meta.warnings = [...(j.meta.warnings ?? []), w]
  }
  warn("landing--default--mobile--dark--bg", "image failed to load: https://cdn.taskly.app/customers/northwind.png (kept absolute URL)")
  warn("inbox--default--desktop--light--en", "font fetch failed: /_next/static/media/inter-var.woff2 (kept absolute URL)")

  // ── render pass ──
  const { server, base } = await startDataServer(out)
  const browser: Browser = await chromium.launch()
  const context = await browser.newContext({ deviceScaleFactor: 1 })
  let done = 0
  const rendered: Rendered[] = await pool(jobs, CONCURRENCY, async (job) => {
    const ts = Date.now()
    const { meta } = job
    const page = await context.newPage()
    try {
      await page.setViewportSize({ width: meta.width, height: meta.viewportHeight })
      const resp = await page.goto(`${base}${DATA_URL}frames/${meta.id}.html`, { waitUntil: "load" })
      if (!resp?.ok()) throw new Error(`frame ${meta.id}: HTTP ${resp?.status()}`)
      await page.evaluate("document.fonts.ready.then(() => true)")
      let height = meta.viewportHeight
      if (meta.fullPage) {
        const sh = (await page.evaluate("document.documentElement.scrollHeight")) as number
        height = Math.min(Math.ceil(sh), config.defaults.maxFrameHeight)
        await page.setViewportSize({ width: meta.width, height })
      }
      const m = (await page.evaluate(MEASURE_JS)) as { rows: CensusRow[]; inst: Record<string, Rect> }
      const png = await page.screenshot({ type: "png" })
      writeFile(join(out, meta.thumb), png)
      writeFile(join(out, meta.original!), await sharp(png).extract({ left: 0, top: 0, width: meta.width, height: Math.min(meta.viewportHeight, height) }).png().toBuffer())
      writeFile(join(out, meta.thumbSmall), await sharp(png).resize({ width: Math.min(480, meta.width) }).webp({ quality: 82 }).toBuffer())

      for (const row of m.rows) {
        for (const k of ["c", "bg", "bc", "fill", "stroke"] as const) {
          const v = norm(row[k])
          if (v) row[k] = v
          else delete row[k]
        }
        if (!row.bc) delete row.bw
      }
      const census: Census = { frame: meta.id, rows: m.rows }
      writeJson(join(out, meta.census!), census)

      const instances: InstanceRecord[] = job.insts.map((i) => ({
        id: i.id,
        frame: meta.id,
        cmp: i.cmp,
        chain: i.chain,
        root: i.roots[0],
        roots: i.roots,
        rect: m.inst[i.id] ?? { x: 0, y: 0, w: 0, h: 0 },
        sig: hashString(i.sigParts.join("+")),
        ...(i.slot ? { slot: i.slot } : {}),
        ...(i.text ? { text: i.text.slice(0, 80) } : {}),
      }))
      writeJson(join(out, meta.instances!), instances)

      const full: FrameMeta = { ...meta, height, fidelity: 1, instanceCount: instances.length }
      done++
      console.log(`[demo] ${String(done).padStart(2)}/${jobs.length} ${meta.id} ${((Date.now() - ts) / 1000).toFixed(1)}s`)
      return { meta: full, rows: m.rows, instances, cls: Object.fromEntries(job.insts.map((i) => [i.id, i.cls])) }
    } finally {
      await page.close()
    }
  })

  // ── token probe (one frame per theme) ──
  const decls = collectDecls(APP_CSS + "\n" + LANDING_INLINE_CSS)
  const themeIds = Object.keys(config.themes)
  const tokenNames = [...new Set(themeIds.flatMap((th) => [...(decls.get(config.themes[th].selector)?.keys() ?? [])]))]
  const probes: Record<string, { values: Record<string, string>; shadow: Record<string, string>; radius: Record<string, string> }> = {}
  for (const th of themeIds) {
    const probeFrame = rendered.find((r) => r.meta.theme === th && r.meta.target === "board" && r.meta.viewport === "desktop") ?? rendered.find((r) => r.meta.theme === th)!
    const page = await context.newPage()
    await page.goto(`${base}${DATA_URL}${probeFrame.meta.html}`, { waitUntil: "load" })
    probes[th] = (await page.evaluate(`(${PROBE_JS})(${JSON.stringify(tokenNames)})`)) as (typeof probes)[string]
    await page.close()
  }

  // ── references ──
  const spec = config.references?.[0]
  const references: ReferenceGroup[] = []
  if (spec) {
    const page = await context.newPage()
    await page.setViewportSize({ width: 390, height: 844 })
    for (const g of [...REF_GROUPS].sort((a, b) => a.folder.localeCompare(b.folder))) {
      const srcDir = join(resolve(config.configDir, spec.dir), g.folder)
      const groupId = `${spec.id}--${slug(g.folder)}`
      writeFile(join(srcDir, spec.notesFile ?? "_NOTES.txt"), g.notes + "\n")
      const images: ReferenceGroup["images"] = []
      for (const s of g.screens) {
        await page.setContent(refHtml(s), { waitUntil: "load" })
        const png = await page.screenshot({ type: "png" })
        writeFile(join(srcDir, s.file), png)
        const rel = `references/${groupId}/${s.file}`
        const relSmall = rel.replace(/\.png$/, ".small.webp")
        writeFile(join(out, rel), png)
        writeFile(join(out, relSmall), await sharp(png).resize({ width: 240 }).webp({ quality: 82 }).toBuffer())
        const meta = await sharp(png).metadata()
        images.push({ file: rel, small: relSmall, width: meta.width ?? 390, height: meta.height ?? 844, name: s.name })
      }
      references.push({ id: groupId, spec: spec.id, page: spec.page, title: g.title, notes: g.notes, width: spec.width ?? 390, images })
    }
    await page.close()
  }
  await context.close()
  await browser.close()
  server.close()

  // ── tokens ──
  const tokens = buildTokens(config, decls, tokenNames, probes, APP_CSS + "\n" + LANDING_INLINE_CSS)

  // ── components ──
  const components = buildComponents(rendered, config)

  // ── fake project + source audit ──
  const files = sourceFiles()
  for (const [p, text] of Object.entries(files)) writeFile(join(config.projectRoot, p), text)
  const source = sourceAudit(files)

  // ── audit (also fills TokenEntry.usage, so tokens.json is written after it) ──
  const audit = buildAudit(rendered, tokens, probes, source, config.audit?.spacingBase ?? 4)
  writeJson(join(out, "tokens.json"), tokens, true)
  writeJson(join(out, "components.json"), components, true)
  writeJson(join(out, "audit.json"), audit)

  // ── manifest (last, atomically) ──
  const manifest: Manifest = {
    version: 1,
    project: config.name,
    capturedAt,
    baseURL: config.baseURL,
    viewports: Object.fromEntries(Object.entries(config.viewports).map(([k, v]) => [k, { width: v.width, height: v.height, deviceScaleFactor: v.deviceScaleFactor, isMobile: v.isMobile, hasTouch: v.hasTouch, label: v.label }])),
    themes: Object.fromEntries(Object.entries(config.themes).map(([k, v]) => [k, { label: v.label ?? k, colorScheme: v.colorScheme, selector: v.selector }])),
    locales: Object.fromEntries(Object.entries(config.locales).map(([k, v]) => [k, { label: v.label ?? k, prefix: v.prefix }])),
    pages: config.pages,
    targets,
    frames: rendered.map((r) => r.meta),
    references,
    stats: { frames: rendered.length, failed: 0, durationMs: Date.now() - t0 },
    errors: [],
  }
  const tmp = join(out, "manifest.json.tmp")
  writeFileSync(tmp, JSON.stringify(manifest, null, 2) + "\n")
  renameSync(tmp, join(out, "manifest.json"))

  seedBoard(config, rendered, capturedAt)

  const s = audit.summary
  console.log(
    `[demo] ${rendered.length} frames, ${tokens.tokens.length} tokens, ${components.components.length} components, ${references.length} reference groups → ${out}\n` +
      `[demo] audit: ${s.elements} elements, ${s.distinctColors} colors (${s.offTokenColors} off-token), ${s.nearDuplicateClusters} near-dup clusters, ${s.fontSizes} font sizes, ${s.contrastFailures} contrast failures, ${s.sourceFindings} source findings\n` +
      `[demo] done in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  )
}

// ── demo board document (notes, comments, a token set) ──
/** Writes config.boardFile only when it is missing (or with --reset-board): the board app edits it live. */
function seedBoard(config: ResolvedConfig, rendered: Rendered[], at: string) {
  mkdirSync(config.proposalsDir, { recursive: true })
  if (existsSync(config.boardFile) && !process.argv.includes("--reset-board")) {
    console.log(`[demo] kept existing ${config.boardFile} (pass --reset-board to re-seed)`)
    return
  }
  const frame = "board--default--desktop--light--en"
  const row = rendered.find((r) => r.meta.id === frame)?.rows.find((x) => x.cls?.includes("text-[#647489]"))
  const board: BoardDoc = {
    version: 1,
    positions: {},
    notes: [
      { id: "n-welcome", page: "overview", x: 0, y: -280, w: 280, h: 160, text: "Demo board for Taskly — synthetic data from scripts/make-demo-data.ts.", color: "yellow", author: "Design Board", createdAt: at, updatedAt: at },
      { id: "n-darkmode", page: "app", x: -340, y: 0, w: 260, h: 180, text: "Dark mode: sidebar uses #0b1120 instead of a token, and the success badge stays light green.", color: "pink", author: "Alex", createdAt: at, updatedAt: at },
    ],
    comments: [
      {
        id: "c-muted",
        page: "app",
        anchor: row
          ? { kind: "frame", node: nodeId.frame(frame), frame, x: Math.round(row.r[0] + row.r[2] / 2), y: Math.round(row.r[1] + row.r[3] / 2), el: row.id }
          : { kind: "frame", node: nodeId.frame(frame), frame, x: 220, y: 116 },
        resolved: false,
        messages: [
          { id: "m1", author: "Alex", text: "Counts use a hardcoded #647489 — almost --muted-foreground, but not quite.", createdAt: at },
          { id: "m2", author: "Maria", text: "Agreed, swap for the token. It also fails contrast in dark mode.", createdAt: at },
        ],
        createdAt: at,
      },
      {
        id: "c-audit",
        page: "audit",
        anchor: { kind: "canvas", x: 120, y: 80 },
        resolved: true,
        messages: [{ id: "m3", author: "Alex", text: "Three near-duplicate colors — collapse them into the ramp.", createdAt: at }],
        createdAt: at,
      },
    ],
    tokenSets: [
      {
        id: "ts-warm",
        name: "Warmer neutrals",
        description: "Paper-like light background, softer dark mode, greener primary.",
        overrides: {
          light: { "--background": "#fffdf8", "--muted": "#f3f0e8", "--border": "#e7e1d6", "--primary": "#2f6f4f" },
          dark: { "--background": "#0d1110", "--card": "#151a18", "--border": "#26302c", "--primary": "#4fa27a" },
        },
        added: { light: { "--brand-accent": "#2f6f4f" }, dark: { "--brand-accent": "#4fa27a" } },
        createdAt: at,
        updatedAt: at,
      },
    ],
    activeTokenSet: null,
    proposals: [],
    cameras: {},
  }
  writeFileSync(config.boardFile, JSON.stringify(board, null, 2) + "\n")
  console.log(`[demo] seeded ${config.boardFile}`)
}

// ── tokens.json ──
function collectDecls(css: string): Map<string, Map<string, string>> {
  const bySel = new Map<string, Map<string, string>>()
  postcss.parse(css).walkRules((rule) => {
    rule.walkDecls((d) => {
      if (!d.prop.startsWith("--")) return
      const m = bySel.get(rule.selector) ?? new Map<string, string>()
      m.set(d.prop, d.value)
      bySel.set(rule.selector, m)
    })
  })
  return bySel
}

function categorize(name: string, resolved: string): TokenCategory {
  if (name.startsWith("--shadow")) return "shadow"
  if (name.startsWith("--radius")) return "radius"
  if (name.startsWith("--font")) return "font"
  if (parseColor(resolved)) return "color"
  if (/^-?\d*\.?\d+(px|rem|em|%)$/.test(resolved)) return "size"
  if (/^-?\d*\.?\d+$/.test(resolved)) return "number"
  return "other"
}
function groupOf(name: string): string {
  const ramp = /^--(gray|brand)-\d+$/.exec(name)
  if (ramp) return ramp[1]
  const sys = /^--(radius|shadow|font)/.exec(name)
  if (sys) return sys[1]
  if (/^--(sidebar|header|z)-/.test(name)) return "layout"
  return "semantic"
}

function buildTokens(
  config: ResolvedConfig,
  decls: Map<string, Map<string, string>>,
  names: string[],
  probes: Record<string, { values: Record<string, string> }>,
  css: string,
): TokensFile {
  const themeIds = Object.keys(config.themes)
  const themeSelectors = new Set(themeIds.map((t) => config.themes[t].selector))
  const baseSel = config.themes[themeIds.find((t) => config.themes[t].selector === ":root") ?? themeIds[0]].selector
  const tokens: TokenEntry[] = names.map((name) => {
    const values: TokenEntry["values"] = {}
    for (const th of themeIds) {
      const sel = config.themes[th].selector
      const own = decls.get(sel)?.get(name)
      const declared = own ?? decls.get(baseSel)?.get(name) ?? ""
      values[th] = { declared, resolved: probes[th].values[name] ?? declared, selector: own != null ? sel : baseSel }
    }
    const scoped = [...decls.entries()].filter(([sel, m]) => !themeSelectors.has(sel) && m.has(name)).map(([selector, m]) => ({ selector, declared: m.get(name)! }))
    const esc = name.replace(/[-]/g, "\\-")
    const refs = (css.match(new RegExp(`var\\(\\s*${esc}\\s*[,)]`, "g")) ?? []).length
    return {
      name,
      category: categorize(name, values[themeIds[0]].resolved),
      group: groupOf(name),
      values,
      ...(scoped.length ? { scoped } : {}),
      refs,
      usage: 0,
    }
  })
  return { version: 1, themes: themeIds, tokens }
}

// ── components.json ──
function buildComponents(rendered: Rendered[], config: ResolvedConfig): ComponentsIndex {
  const themeIds = Object.keys(config.themes)
  const vpOrder = Object.keys(config.viewports)
  const lcOrder = Object.keys(config.locales)
  const rank = (m: FrameMeta) => themeIds.indexOf(m.theme) * 100 + lcOrder.indexOf(m.locale) * 10 + vpOrder.indexOf(m.viewport)
  const byName = new Map<string, { inst: InstanceRecord; meta: FrameMeta; cls?: string }[]>()
  for (const r of rendered)
    for (const inst of r.instances) {
      if (inst.rect.w <= 0 || inst.rect.h <= 0) continue
      const list = byName.get(inst.cmp) ?? []
      list.push({ inst, meta: r.meta, cls: r.cls[inst.id] })
      byName.set(inst.cmp, list)
    }
  const components: ComponentEntry[] = []
  for (const [name, list] of byName) {
    const files = COMPONENT_FILES[name] ?? []
    const bySig = new Map<string, typeof list>()
    for (const x of list) bySig.set(x.inst.sig, [...(bySig.get(x.inst.sig) ?? []), x])
    const variants: ComponentVariant[] = [...bySig.entries()]
      .map(([sig, xs]) => {
        const sorted = [...xs].sort((a, b) => rank(a.meta) - rank(b.meta))
        const ex = sorted[0]
        const pick = (x: (typeof xs)[number]) => ({ frame: x.meta.id, instance: x.inst.id, rect: x.inst.rect })
        const themed: NonNullable<ComponentVariant["themed"]> = {}
        for (const th of themeIds) {
          if (th === ex.meta.theme) continue
          const other = sorted.find((x) => x.meta.theme === th && x.meta.viewport === ex.meta.viewport && x.meta.locale === ex.meta.locale) ?? sorted.find((x) => x.meta.theme === th)
          if (other) themed[th] = pick(other)
        }
        return {
          sig,
          count: xs.length,
          exemplar: pick(ex),
          ...(Object.keys(themed).length ? { themed } : {}),
          frames: [...new Set(xs.map((x) => x.meta.id))],
          ...(ex.cls ? { className: ex.cls } : {}),
          ...(ex.inst.text ? { text: ex.inst.text } : {}),
        }
      })
      .sort((a, b) => b.count - a.count)
    components.push({
      name,
      files,
      kind: files.some((p) => p.startsWith("components/ui/")) ? "primitive" : "composite",
      instanceCount: list.length,
      frameCount: new Set(list.map((x) => x.meta.id)).size,
      variants,
    })
  }
  components.sort((a, b) => (a.kind === b.kind ? b.instanceCount - a.instanceCount : a.kind === "primitive" ? -1 : 1))
  return { version: 1, components }
}

// ── audit.json ──
function buildAudit(
  rendered: Rendered[],
  tokens: TokensFile,
  probes: Record<string, { shadow: Record<string, string>; radius: Record<string, string> }>,
  source: SourceAudit,
  spacingBase: number,
): AuditReport {
  // theme → normalized color → token names
  const colorTokens = new Map<string, Map<string, string[]>>()
  const tokenByName = new Map(tokens.tokens.map((t) => [t.name, t]))
  for (const th of tokens.themes) {
    const m = new Map<string, string[]>()
    for (const t of tokens.tokens) {
      if (t.category !== "color") continue
      const v = norm(t.values[th]?.resolved)
      if (v) m.set(v, [...(m.get(v) ?? []), t.name])
    }
    colorTokens.set(th, m)
  }
  const radiusTokens = (th: string, px: string) => Object.entries(probes[th].radius).filter(([, v]) => v === px).map(([k]) => k)
  const shadowTokens = (th: string, sh: string) => Object.entries(probes[th].shadow).filter(([, v]) => v === sh).map(([k]) => k)

  type ColorAgg = { value: string; count: number; frames: Set<string>; props: ColorUsage["props"]; tokens: Set<string>; samples: Occurrence[] }
  const colors = new Map<string, ColorAgg>()
  type VAgg = { value: string; count: number; frames: Set<string>; samples: Occurrence[]; tokens: Set<string> }
  const radii = new Map<string, VAgg>()
  const shadows = new Map<string, VAgg>()
  const spacing = new Map<string, VAgg>()
  const types = new Map<string, Omit<TypeUsage, "frames"> & { frames: Set<string> }>()
  const sizes = new Map<number, { count: number; frames: Set<string> }>()
  const contrast: ContrastIssue[] = []
  const perFrame: AuditReport["perFrame"] = {}
  let elements = 0

  const bumpV = (map: Map<string, VAgg>, value: string, occ: Occurrence, toks: string[] = []) => {
    const a = map.get(value) ?? { value, count: 0, frames: new Set<string>(), samples: [], tokens: new Set<string>() }
    a.count++
    a.frames.add(occ.frame)
    pushSample(a.samples, occ)
    for (const t of toks) a.tokens.add(t)
    map.set(value, a)
  }

  for (const r of rendered) {
    const th = r.meta.theme
    const ct = colorTokens.get(th)!
    const pf = { contrast: 0, offToken: 0 }
    const byId = new Map(r.rows.map((row) => [row.id, row]))
    const pageBg = byId.get(r.rows.find((x) => x.tag === "body")?.id ?? "")?.bg ?? (th === "dark" ? "#020617" : "#ffffff")
    elements += r.rows.length
    for (const row of r.rows) {
      const occ: Occurrence = { frame: r.meta.id, el: row.id }
      const addColor = (value: string | undefined, prop: keyof ColorUsage["props"]) => {
        if (!value) return
        const a = colors.get(value) ?? { value, count: 0, frames: new Set<string>(), props: {}, tokens: new Set<string>(), samples: [] }
        a.count++
        a.frames.add(r.meta.id)
        a.props[prop] = (a.props[prop] ?? 0) + 1
        const toks = ct.get(value) ?? []
        for (const t of toks) {
          a.tokens.add(t)
          const te = tokenByName.get(t)
          if (te) te.usage = (te.usage ?? 0) + 1
        }
        if (!toks.length) pf.offToken++
        pushSample(a.samples, occ)
        colors.set(value, a)
      }
      if (row.t) addColor(row.c, "color")
      addColor(row.bg, "bg")
      addColor(row.bc, "border")
      addColor(row.fill, "fill")
      addColor(row.stroke, "stroke")

      if (row.rad) {
        const parts = row.rad.split(" ")
        const value = parts.every((p) => p === parts[0]) ? `${parts[0]}px` : parts.map((p) => `${p}px`).join(" ")
        const toks = radiusTokens(th, value)
        for (const t of toks) {
          const te = tokenByName.get(t)
          if (te) te.usage = (te.usage ?? 0) + 1
        }
        bumpV(radii, value, occ, toks)
      }
      if (row.sh) {
        const toks = shadowTokens(th, row.sh)
        for (const t of toks) {
          const te = tokenByName.get(t)
          if (te) te.usage = (te.usage ?? 0) + 1
        }
        bumpV(shadows, row.sh, occ, toks)
      }
      for (const s of [...new Set([...(row.pad?.split(" ") ?? []), ...(row.gap?.split(" ") ?? [])])]) {
        const n = Number(s)
        if (n > 0) bumpV(spacing, `${n}px`, occ)
      }
      if (row.t && row.fs) {
        const key = [row.ff, row.fs, row.fw, row.lh, row.ls].join("|")
        const ty = types.get(key) ?? { family: row.ff ?? "", size: row.fs, weight: row.fw ?? 400, lineHeight: row.lh ?? null, letterSpacing: row.ls ?? 0, count: 0, frames: new Set<string>(), samples: [] }
        ty.count++
        ty.frames.add(r.meta.id)
        pushSample(ty.samples, occ)
        types.set(key, ty)
        const sz = sizes.get(row.fs) ?? { count: 0, frames: new Set<string>() }
        sz.count++
        sz.frames.add(r.meta.id)
        sizes.set(row.fs, sz)

        // contrast: own text vs the effective background (DOM ancestors)
        if (row.c && !row.op) {
          const layers: string[] = []
          let base = pageBg
          for (let cur: CensusRow | undefined = row; cur; cur = cur.p ? byId.get(cur.p) : undefined) {
            if (!cur.bg) continue
            if (alphaOf(cur.bg) >= 1) {
              base = cur.bg
              break
            }
            layers.push(cur.bg)
          }
          for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base)
          const fg = over(row.c, base)
          const ratio = Math.round(wcagContrast(fg, base) * 100) / 100
          const large = row.fs >= 24 || (row.fs >= 18.66 && (row.fw ?? 400) >= 700)
          const required = large ? 3 : 4.5
          if (ratio < required) {
            contrast.push({ frame: r.meta.id, el: row.id, fg: row.c, bg: base, ratio, size: row.fs, weight: row.fw ?? 400, required, text: row.tx ?? "" })
            pf.contrast++
          }
        }
      }
    }
    perFrame[r.meta.id] = pf
  }

  // near-duplicate clusters (ΔE OK < threshold), union-find over distinct values with the same alpha.
  // Tight on purpose so the demo shows the three planted near-duplicates (a real audit may use ~0.02).
  const THRESH = 0.008
  const vals = [...colors.keys()]
  const parent = vals.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  for (let i = 0; i < vals.length; i++)
    for (let j = i + 1; j < vals.length; j++) {
      if (vals[i].length !== vals[j].length) continue
      if (dOk(vals[i], vals[j]) < THRESH) parent[find(i)] = find(j)
    }
  const groups = new Map<number, string[]>()
  vals.forEach((v, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), v]))
  const colorClusters: ColorCluster[] = [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => {
      let maxDelta = 0
      for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) maxDelta = Math.max(maxDelta, dOk(g[i], g[j]))
      return {
        values: g.sort((a, b) => colors.get(b)!.count - colors.get(a)!.count),
        maxDelta: Math.round(maxDelta * 10000) / 10000,
        tokens: [...new Set(g.flatMap((v) => [...colors.get(v)!.tokens]))],
        count: g.reduce((s, v) => s + colors.get(v)!.count, 0),
      }
    })
    .sort((a, b) => b.count - a.count)

  const colorList: ColorUsage[] = [...colors.values()]
    .map((a) => ({ value: a.value, oklch: oklchOf(a.value), count: a.count, frames: a.frames.size, props: a.props, tokens: [...a.tokens], samples: a.samples }))
    .sort((a, b) => b.count - a.count)
  const finishV = (map: Map<string, VAgg>, onScale?: (v: string) => boolean): ValueUsage[] =>
    [...map.values()]
      .map((a) => ({
        value: a.value,
        count: a.count,
        frames: a.frames.size,
        samples: a.samples,
        onScale: onScale ? onScale(a.value) : a.tokens.size > 0,
        ...(a.tokens.size ? { tokens: [...a.tokens] } : {}),
      }))
      .sort((a, b) => b.count - a.count)
  const spacingList = finishV(spacing, (v) => parseFloat(v) % spacingBase === 0)
  const typeList: TypeUsage[] = [...types.values()].map((t) => ({ ...t, frames: t.frames.size })).sort((a, b) => b.count - a.count)
  contrast.sort((a, b) => a.ratio - b.ratio)

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    summary: {
      frames: rendered.length,
      elements,
      distinctColors: colorList.length,
      offTokenColors: colorList.filter((c) => c.tokens.length === 0).length,
      nearDuplicateClusters: colorClusters.length,
      fontSizes: sizes.size,
      typeStyles: typeList.length,
      radii: radii.size,
      shadows: shadows.size,
      spacingOffScale: spacingList.filter((s) => !s.onScale).length,
      contrastFailures: contrast.length,
      sourceFindings: source.findings.length,
    },
    colors: colorList,
    colorClusters,
    type: typeList,
    fontSizes: [...sizes.entries()].map(([px, v]) => ({ px, count: v.count, frames: v.frames.size })).sort((a, b) => a.px - b.px),
    radii: finishV(radii),
    shadows: finishV(shadows),
    spacing: spacingList,
    contrast,
    source,
    perFrame,
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
