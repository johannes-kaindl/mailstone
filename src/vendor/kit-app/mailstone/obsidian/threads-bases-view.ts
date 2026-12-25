// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/threads-bases-view.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/* Die Bases-Ansicht „Vorgänge“ (A4): eine Zeile je Vorgang. Eine reine `.base` mit `groupBy` zeigt je Gruppe alle Eintraege,
 * keine zusammengefasste Zeile. Die Base bestimmt, WELCHE Vorgaenge erscheinen (die ihrer Eintraege); gezaehlt und
 * bewertet wird ueber alle Mail-Notizen des Vaults, sonst faelschte ein Filter „nur eingehend“ Zahl und Zustand.
 * Sortierung, Gruppierung und Spaltenwahl der Base wirken hier nicht. `registerBasesView` ohne Feature-Check wie in
 * koda-agent (`minAppVersion` 1.15.1). */
import { BasesView, Notice, type App, type Plugin, type QueryController } from "obsidian";
import { openNote } from "../../../kit-obsidian/open-note";
import { renderEmptyState } from "../../../kit-obsidian/empty-state";
import { resolveLinkTarget } from "../../../kit-obsidian/resolve-link";
import { localDate } from "../../../code-kit/local-stamp";
import { t } from "../../../code-kit/i18n";
import { noteName } from "../../../code-kit/rel-path";
import { stringOr } from "../../../code-kit/read-value";
import { fmKeyFor, type MailProfile } from "../core/mirror/profile";
import { effectiveThreadField } from "../core/thread/field";
import { noteSubject } from "../core/thread/token";
import { threadRows, type ThreadMail, type ThreadRow } from "../core/view/threads-vm";
import { mailFields } from "./mail-fields";

export const THREADS_BASES_VIEW = "mailstone-threads";

/** Alle Mail-Notizen (Pfad mit `.md`) aus dem Metadata-Cache, der Vorgangswert zum Pfad der Wurzel aufgeloest. */
function threadMails(app: App, profile: MailProfile, field: string): Map<string, ThreadMail> {
  const out = new Map<string, ThreadMail>();
  const keys = { date: fmKeyFor(profile, "date"), time: fmKeyFor(profile, "time"), direction: fmKeyFor(profile, "richtung") };
  for (const file of app.vault.getMarkdownFiles()) {
    const fm: Record<string, unknown> = mailFields(app, file) ?? {};
    if (stringOr(fm[profile.idField], "") === "") continue;
    const read = (key: string | null): string => (key === null ? "" : stringOr(fm[key], ""));
    const value = stringOr(fm[field], "").trim();
    const root = value.startsWith("[[") ? resolveLinkTarget(app, value, file.path) : null;
    out.set(file.path, {
      path: file.path,
      rootPath: root?.ok ? root.file.path : null,
      subject: noteSubject(profile, fm),
      date: read(keys.date),
      time: read(keys.time),
      direction: read(keys.direction),
    });
  }
  return out;
}

function metaText(row: ThreadRow): string {
  const parts = [row.count === 1 ? t("threads.count.one") : t("threads.count", String(row.count))];
  if (row.date !== "") parts.push(row.date);
  if (row.direction !== null) parts.push(t(`threads.direction.${row.direction}`));
  const s = row.state;
  if (s?.kind === "replied" || s?.kind === "open") parts.push(t(`threads.${s.kind}`));
  else if (s?.kind === "waiting") {
    parts.push(s.days === null ? t("threads.waiting") : s.days === 0 ? t("threads.waiting.today") : s.days === 1 ? t("threads.waiting.one") : t("threads.waiting.days", String(s.days)));
  }
  return parts.join(" · ");
}

class ThreadsBasesView extends BasesView {
  type: string = THREADS_BASES_VIEW;
  private readonly root: HTMLElement;

  constructor(controller: QueryController, containerEl: HTMLElement, private readonly profile: () => MailProfile) {
    super(controller);
    this.root = containerEl.createDiv({ cls: "mailstone-threads" });
  }

  onDataUpdated(): void {
    const root = this.root;
    root.empty();
    const profile = this.profile();
    const field = effectiveThreadField(profile);
    if (field === "") {
      renderEmptyState(root, { classPrefix: "mailstone-threads", text: t("threads.off") });
      return;
    }
    const mails = threadMails(this.app, profile, field);
    const selected = new Set<string>();
    let loose = 0;
    for (const entry of this.data.data) {
      const mail = mails.get(entry.file.path);
      if (mail === undefined) continue;
      if (mail.rootPath === null) loose += 1;
      else selected.add(mail.rootPath);
    }
    const rows = threadRows([...mails.values()], selected, localDate(new Date()));
    if (rows.length === 0) renderEmptyState(root, { classPrefix: "mailstone-threads", text: t("threads.empty") });
    for (const row of rows) this.paintRow(row);
    if (loose > 0) root.createDiv({ cls: "mailstone-threads-hint", text: t("threads.loose", String(loose), t("cmd.mail.recomputeThreads.title")) });
  }

  private paintRow(row: ThreadRow): void {
    // Ein echter Knopf: Tab, Eingabe und Leertaste ohne eigene Tastenbehandlung.
    const button = this.root.createEl("button", { cls: "mailstone-threads-row", attr: { type: "button" } });
    button.createSpan({ cls: "mailstone-threads-subject", text: row.subject || noteName(row.rootPath) });
    button.createSpan({ cls: "mailstone-threads-meta", text: metaText(row) });
    const open = (event: MouseEvent): void => {
      const file = this.app.vault.getFileByPath(row.rootPath);
      if (!file) return;
      void openNote(this.app, file, { event }).then((r) => { if (!r.ok && r.reason === "failed") new Notice(r.message); });
    };
    button.addEventListener("click", open);
    button.addEventListener("auxclick", (event) => { if (event.button === 1) open(event); });
  }
}

/** Registriert die Ansicht; `profile` wird bei jedem Zeichnen frisch gelesen (Feldnamen sind einstellbar). */
export function registerThreadsBasesView(plugin: Plugin, profile: () => MailProfile): void {
  plugin.registerBasesView(THREADS_BASES_VIEW, {
    name: t("threads.viewName"),
    icon: "mails",
    factory: (controller: QueryController, containerEl: HTMLElement) => new ThreadsBasesView(controller, containerEl, profile),
  });
}
