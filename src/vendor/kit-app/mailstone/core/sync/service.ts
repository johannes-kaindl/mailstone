// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/sync/service.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Ein Sync-Lauf pro Konto: eine Verbindung, EXAMINE auf den Allowlist-Ordner, UID-Abgleich
// gegen den Vault-Index, Plaene ueber den PlanExecutor. Der Service kennt weder Vault noch
// Obsidian (siehe scripts/check-pure.mjs) — Index, Pfade und Executor kommen als Deps.
import { keywordNamesOf, markersFrom, type KeywordNames, type Markers } from "../mirror/markers";
import { unquietValue } from "../../../../kit/quiet-marks";
import type { Account } from "../settings";
import { effectiveSaveAttachments, type MailProfile } from "../mirror/profile";
import type { SocketTransport } from "../../../../code-kit/socket-transport";
import { NetError } from "../../../../code-kit/socket-transport";
import type { HeldMove, PlanExecutionResult, PlanExecutor } from "../mirror/execute";
import { notePathFor, usesNoteFolder, type AttachmentResolver, type AttachmentTargets } from "../mirror/attachments";
import type { NotePlan } from "../mirror/plan";
import { planSync, type MailIndex, type Placement } from "../mirror/apply";
import type { KnownThreadNote } from "../thread/create-links";
import { planRunRelinks, type RelinkRunDeps } from "../mirror/relink-run";
import { parseEml } from "../mime/parse";
import type { ParsedMail } from "../../../../code-kit/eml-parse";
import { transformMail, type TransformPort } from "../transform/transform-mail";
import { originalFactsOf, type OriginalFacts } from "../transform/original-facts";
import { imapConnect, type ImapConnectOptions, type ImapReadSession } from "../../../../code-kit/imap-client";
import { copyFollowUps, followCopyConnections } from "../thread/follow-copy";
import { tokenPatternProblem } from "../thread/token";
import type { FollowContext } from "../thread/follow-run";
import { effectiveFollowField } from "../thread/field";
import { isLoopback } from "../send/service";
import type { UidCacheStore } from "./uid-cache";
import { mirrorsSubfolders, mirrorTree, ownsSource, rootOnly, vaultFolderOf, type MirrorTree } from "./mirror-folders";
import { applyPolicy, DEFAULT_FILENAME_POLICY } from "../../../../code-kit/filename-policy";
import type { BusyGuard } from "../../../../code-kit/busy-guard";
import type { SyncCounts, SyncEmitter } from "./events";
import type { SyncErrorCode } from "./errors";
import type { TimeoutTimers } from "../../../../code-kit/timeout";
import { errorMessage } from "../../../../code-kit/error-message";

export type SyncRunResult =
  | { ok: true; accountId: string; counts: SyncCounts }
  | { ok: false; accountId: string; code: SyncErrorCode; detail?: string };

export interface SyncDeps {
  accounts: () => Account[];
  profile: () => MailProfile;
  secret: (secretId: string) => string | null;
  transport: () => SocketTransport;
  index: () => MailIndex;
  takenPaths: () => Set<string>;
  /** Die Notizen im Vault fuer den Vorgangswert (A3); nur gerufen, wenn `threadField` gilt und der Lauf neue Mails hat. */
  threadNotes?: () => readonly KnownThreadNote[];
  executor: () => PlanExecutor;
  uidCache: UidCacheStore;
  busy: BusyGuard;
  events: SyncEmitter;
  /** Timer-Port, den der Service an imapConnect durchreicht (withTimeout). */
  timers: TimeoutTimers;
  now: () => Date;
  log?: (line: string) => void;
  /** Nachverlinken nach dem Anlegen (Vorspann zu A3): ohne diese Dep bleiben aeltere Notizen, wie sie sind. */
  relink?: RelinkRunDeps;
  /** Vorgang-Folgen (A1, Uebernahme): der Vault-Stand der Vorgaenge fuer den Schritt, der Folge-Mails per UID COPY in den
   *  Allowlist-Ordner legt. Wird nur gerufen, wenn `account.sync.followThreads` gilt; ohne diese Dep bleibt die Einstellung
   *  wirkungslos. */
  follow?: { context: () => FollowContext };
  /** Pseudonymisieren (A5): der Port zum Plugin pseudonymizer (die obsidian-Schicht bindet ihn an `pseudonymizeFor`). Gerufen wird er nur
   *  bei `profile.pseudonymize !== "off"`, je neuer Mail, NACH der Fetch-Schleife und NACH dem Logout (E17: kein Fenster und kein Warten
   *  bei offener Verbindung). Den Busy-Guard haelt `syncAccount` dagegen ueber den GANZEN Lauf, also auch waehrend eines offenen
   *  Pruefenster (`interactive: true`); der Index ist vor dem Fenster gelesen, deshalb nehmen auch Befehle, die Notizen anlegen
   *  (Import), den Guard, statt daneben zu laufen. Fehlt er bei eingeschaltetem Schalter, schreibt der Lauf nie Klartext: die Mail wartet. */
  pseudonymize?: TransformPort;
  /** Anhaenge in den Anhangordner (A6): legt je Lauf einen Resolver an (er merkt sich, was der Lauf vergeben hat). Gerufen wird er nur bei
   *  `effectiveSaveAttachments` und neuen Mails; fehlt die Dep, bleibt die Einstellung wirkungslos. Scheitert er fuer eine Mail, entsteht
   *  ihre Notiz ohne Anhangdateien und der Lauf zaehlt einen Fehler. */
  attachmentResolver?: () => AttachmentResolver;
  /** Ordnername im Vault zu einem Ordnernamen des Servers (die obsidian-Schicht fragt das Plugin filename-sanitizer, sonst die
   *  Kit-Richtlinie). Fehlt die Dep, gilt die Kit-Richtlinie. */
  folderName?: (segment: string) => string;
  /** Voreingestellte Namen der Schlagwoerter in der Oberflaechensprache; fehlt es, gilt die englische Liste. */
  keywordDefaults?: () => KeywordNames;
  /** Die Umzuege, die auf den Nutzer warten (`obsidian/held-moves`), nach jedem Lauf, auch mit leerer Liste. `complete`: der Lauf konnte jede Mail
   *  bestimmen, die Liste ist also die ganze. */
  heldMoves?: (accountId: string, moves: readonly HeldMove[], complete: boolean) => void;
}

/** Optionen eines Laufs. */
export interface SyncRunOptions {
  /** Darf der Pseudonymizer ein Pruefenster oeffnen? Standard `false` (Intervall-Lauf, Befehl „Synchronisieren“). */
  interactive?: boolean;
}

export interface SyncService {
  syncAccount(accountId: string, opts?: SyncRunOptions): Promise<SyncRunResult>;
  /** Alle Konten mit sync.enabled, nacheinander — nie parallel gegen denselben Vault. */
  syncAll(opts?: SyncRunOptions): Promise<SyncRunResult[]>;
}

/** Obergrenze neu geholter Mails je Lauf. Der Sync ist fuer einen kuratierten Allowlist-Ordner
 *  entworfen (ein paar Dutzend Mails) — zieht jemand beim Einrichten seinen ganzen Bestand
 *  hinein, baute ein einziger Lauf sonst `fetched` UND alle create-Plaene mit denselben
 *  .eml-Bytes gleichzeitig im Renderer-Prozess auf, unbeaufsichtigt, weil der Intervall ihn von
 *  selbst startet. 200 liegt weit ueber dem Entwurfsfall, bleibt bei ueblichen Mailgroessen im
 *  zweistelligen MB-Bereich und teilt einen Erstbestand in wenige Laeufe. Was die Grenze
 *  abschneidet, holt der naechste Lauf; `onServer` wird bis zur letzten UID weiter aus dem
 *  UID-Cache befuellt, der Abbruch loest also keine falschen Detaches aus. */
export const MAX_FETCH_PER_RUN = 200;

/** Obergrenze fuer den Header-Abgleich je Lauf. Derselbe Gedanke wie bei MAX_FETCH_PER_RUN, nur
 *  eine Groessenordnung hoeher: ein Message-ID-Header wiegt ein paar Dutzend Bytes, ein Body
 *  schnell ein Megabyte. Die FETCH-Kommandos selbst waren nie unbegrenzt — client.ts schickt den
 *  Abgleich in Baendern von HEADER_BATCH (200). Unbegrenzt war die MENGE je Lauf: alle Baender
 *  landen in einer Map, ein einziger Lauf zog also den ganzen Ordner durch. 2000 haelt einen
 *  Erstbestand von 10.000 Mails bei fuenf Laeufen — statt fuenfzig, wenn man den Body-Deckel
 *  wiederverwendete. Was die Grenze abschneidet, bleibt UNBESTIMMT — genau wie beim
 *  Body-Deckel setzt der Lauf dann Detaches aus, statt sie faelschlich auszuloesen. */
export const MAX_HEADER_FETCH_PER_RUN = 2000;

/** Wie viele schon wartende oder gescheiterte Mails ein Lauf hoechstens noch einmal holt. Die Transformation (A5) laeuft erst NACH der
 *  Fetch-Schleife, eine wartende Mail zaehlt also zu `MAX_FETCH_PER_RUN`; ohne diese Grenze hielten 200 dauerhaft wartende Mails jede neue
 *  dahinter fuer immer draussen und wuerden in jedem Lauf alle neu geholt. Neue Mails kommen zuerst dran, die wartenden danach, die am
 *  seltensten versuchten zuerst (sie rotieren), und mehr als diese Zahl je Lauf nie. Eine wartende Mail, die der Pseudonymizer
 *  inzwischen annimmt, schreibt ihre Notiz also spaetestens nach einigen Laeufen. */
export const MAX_WAITING_RETRIES_PER_RUN = 20;

const markersOf = (flags: ReadonlyMap<string, ReadonlySet<string>>, names: KeywordNames): Map<string, Markers> =>
  new Map([...flags].map(([id, set]) => [id, markersFrom(set, names)]));

export function createSyncService(deps: SyncDeps): SyncService {
  /** Je Quelle (`<Konto>/<Ordner>`): Mail-ID -> wie oft sie in diesem Plugin-Lauf schon gewartet hat oder gescheitert ist. Nur im Speicher: nach
   *  einem Neustart lernt der erste Lauf es neu (er verhaelt sich dann wie vor dieser Regel). */
  const waitMemory = new Map<string, Map<string, number>>();
  function connectOptions(account: Account, password: string): ImapConnectOptions {
    return {
      host: account.imap.host, port: account.imap.port, tls: account.imap.tls,
      username: account.username, password, timers: deps.timers,
      // Der IMAP-Client verweigert Klartext-Auth ohne TLS (code: "tls-required"). Der Settings-Typ
      // kennt fuer IMAP nur "implicit"/"starttls" (die UI bietet unverschluesselt nie an), ein
      // Vergleich auf tls === "none" waere hier also ein Typfehler. Die Loopback-Pruefung ist
      // gleichwertig: der Riegel im Client greift ohnehin nur, wenn transport.secure false ist —
      // das Ventil oeffnet sich nur fuer einen lokalen Fake-IMAP-Server (Integrationstest).
      ...(isLoopback(account.imap.host) ? { allowInsecureAuth: true } : {}),
      ...(deps.log ? { log: deps.log } : {}),
    };
  }

  async function run(account: Account, opts: SyncRunOptions): Promise<SyncRunResult> {
    const profile = deps.profile();
    const folder = account.folders.allowlist;
    const source = `${account.id}/${folder}`;
    const waitingTries = waitMemory.get(source) ?? new Map<string, number>();
    waitMemory.set(source, waitingTries);
    const password = deps.secret(account.secretId);
    if (password === null) return { ok: false, accountId: account.id, code: "no-secret" };

    // Vorgang-Folgen (A1): zuerst die Folge-Mails in den Allowlist-Ordner kopieren, damit sie in DIESEM Lauf als Notiz ankommen.
    // Nur bei eingeschalteter Einstellung; der Lese-Sync unten bekommt davon nichts (er haelt nur eine ImapReadSession).
    // Ein Fehler des Schritts haelt den Lauf nicht an, er zaehlt als Fehler.
    // Ohne wirksames Folgen-Feld (leer oder unbrauchbar, `effectiveFollowField`) laeuft der Schritt NICHT: die Markierung „nicht mehr
    // folgen“ liesse sich nicht lesen, und ein beendeter Vorgang wuerde gegen den Willen des Nutzers auf dem Server kopiert. Der
    // Lese-Sync laeuft normal weiter; die Log-Zeile macht das vom Normalfall unterscheidbar. Dasselbe bei einem abgelehnten Ausdruck fuer die
    // Kennung: ein beendeter Vorgang, den nur sie zusammenhaelt, zerfiele, und seine Mails gaelten wieder als Folge-Mails.
    let followErrors = 0;
    const followBlocked = effectiveFollowField(profile) === "" ? "the follow field is empty or unusable"
      : tokenPatternProblem(profile) !== null ? "the expression for the thread token is not usable" : null;
    if (account.sync.followThreads && deps.follow && followBlocked !== null) {
      deps.log?.(`follow-copy: skipped for ${account.id}: ${followBlocked}, so stopped threads cannot be told apart`);
    } else if (account.sync.followThreads && deps.follow) {
      const follow = deps.follow;
      try {
        const r = await copyFollowUps(
          {
            ...followCopyConnections(() => deps.transport(), connectOptions(account, password)),
            context: follow.context, now: deps.now, ...(deps.log ? { log: deps.log } : {}),
          },
          { inbox: account.folders.inbox, sent: account.folders.sent ?? "", allowlist: folder, ...(mirrorsSubfolders(account, profile) ? { mirror: account.folders } : {}) },
        );
        followErrors = r.errors;
      } catch (e) {
        // Jede Ausnahme des Schritts (nicht nur ein Verbindungsfehler, den copyFollowUps selbst als Wert zaehlt) haelt den
        // Lese-Sync nicht an: sie zaehlt als ein Fehler. Ins Log kommt nur die Meldung, kein Passwort, kein Mail-Inhalt.
        followErrors = 1;
        deps.log?.(`follow-copy: failed for ${account.id}: ${errorMessage(e)}`);
      }
    }

    const connected = await imapConnect(deps.transport(), connectOptions(account, password));
    if (!connected.ok) return { ok: false, accountId: account.id, code: connected.code, detail: connected.detail };
    const session: ImapReadSession = connected.session;

    // Was die lesende Verbindung ergibt; die Verbindung ist danach beendet, Transformation und Planung laufen ohne sie (E17).
    let index: MailIndex = new Map();
    const onServer = new Set<string>();
    const fetched: { mail: ParsedMail; eml: Uint8Array; folder: string }[] = [];
    const subfolders = mirrorsSubfolders(account, profile);
    let tree: MirrorTree = rootOnly(folder);
    /** Mail-ID -> Serverordner, in denen dieser Lauf sie gesehen hat (Wurzel zuerst). */
    const seenIn = new Map<string, string[]>();
    const flagsOf = new Map<string, Set<string>>();
    const locate = (mailId: string, at: string): void => {
      onServer.add(mailId);
      const list = seenIn.get(mailId);
      if (!list) seenIn.set(mailId, [at]);
      else if (!list.includes(at)) list.push(at);
    };
    let errors = 0;
    let undetermined = 0;

    try {
      const rootExamined = await session.examine(folder);
      if (!rootExamined.ok) return { ok: false, accountId: account.id, code: rootExamined.code, detail: rootExamined.detail };

      if (subfolders) {
        const listed = await session.listMailboxes(folder);
        if (listed === null) {
          // Ohne die Ordnerliste weiss der Lauf nicht, wohin eine fehlende Mail gegangen ist: er loest nichts ab.
          errors += 1;
          undetermined += 1;
          deps.log?.(`folders: LIST refused for ${account.id}: only the allowlist folder is read`);
        } else tree = mirrorTree(listed, account.folders);
      }

      index = deps.index();
      // Mail-IDs, fuer die dieser Lauf schon einen Fetch-Eintrag hat. Zwei UIDs (auch in zwei Ordnern) koennen dieselbe
      // normalisierte Message-ID tragen (zurueckkopierte Mail, Sieve-Kopie, an sich selbst weitergeleitete Nachricht) oder
      // ueber fallbackId auf denselben Wert fallen; ohne diesen Riegel bekaeme jede von beiden einen eigenen create-Plan und
      // damit einen eigenen Pfad — zwei Notizen mit identischem mail_id, von denen der mailIndex nur eine wiederfindet.
      const fetchedIds = new Set<string>();
      let waitingRetries = 0;
      let headerBudget = MAX_HEADER_FETCH_PER_RUN;

      for (const current of tree.folders) {
        const isRoot = current === folder;
        const examined = isRoot ? rootExamined : await session.examine(current);
        if (!examined.ok) {
          // Ein Unterordner, der zwischen LIST und EXAMINE verschwand oder sich nicht oeffnen laesst: sein Inhalt ist unbekannt.
          errors += 1;
          undetermined += 1;
          deps.log?.(`folders: cannot open ${current} for ${account.id}: ${examined.code}: ${examined.detail}`);
          continue;
        }

        const uids = await session.uidSearchAll();
        // Einziger verfuegbarer Quercheck gegen das teuerste Fehlerbild dieses Moduls: meldet
        // EXAMINE Nachrichten im Ordner, waehrend UID SEARCH ALL nichts liefert, stimmt etwas
        // nicht — und der Lauf wuerde JEDE Notiz dieses Ordners auf detached setzen. Nur der
        // Null-Fall ist sicher pruefbar; eine strikte Gleichheit (uids.length === exists) waere
        // falsch, weil zwischen EXAMINE und SEARCH eine Mail eintreffen kann.
        if (examined.exists > 0 && uids.length === 0) {
          const detail = `EXAMINE meldet ${String(examined.exists)} Nachrichten, UID SEARCH ALL liefert keine`;
          if (isRoot) return { ok: false, accountId: account.id, code: "protocol", detail };
          errors += 1;
          undetermined += 1;
          deps.log?.(`folders: ${current} for ${account.id}: ${detail}`);
          continue;
        }

        const known = deps.uidCache.known(account.id, current, examined.uidValidity);
        const unknownAll = uids.filter((u) => !known.has(u));
        const unknownUids = unknownAll.slice(0, headerBudget);
        // Was der Header-Deckel (je Lauf, ueber alle Ordner) abschneidet, wird unten AUSDRUECKLICH uebersprungen und als
        // `undetermined` gezaehlt. Das ist kein Schoenheitsfehler, sondern der Grund, warum der
        // Deckel den Body-Deckel nicht aushebelt: `fetched` waechst nur fuer Mails ohne Notiz, eine
        // laengst gespiegelte Mail ohne gecachte ID fiele also bis zum Body-Fetch durch, ohne den
        // 200er-Zaehler zu bewegen — ein Lauf holte auf diesem Weg JEDEN restlichen Body.
        const deferredUids = new Set(unknownAll.slice(headerBudget));
        headerBudget -= unknownUids.length;
        if (unknownUids.length > 0) {
          for (const [uid, header] of await session.uidFetchMessageIds(unknownUids)) {
            if (header === null) continue; // ohne Message-ID-Header: ID entsteht erst beim Parsen
            const mailId = unquietValue(header); // wie `parseEml`
            known.set(uid, mailId);
            deps.uidCache.remember(account.id, current, examined.uidValidity, uid, mailId);
          }
        }

        // `undetermined` zaehlt UIDs, deren Mail-ID dieser Lauf NICHT bestimmen konnte (Body zwischenzeitlich
        // verschwunden, unparsbar oder wegen MAX_FETCH_PER_RUN gar nicht geholt) — onServer bleibt
        // fuer genau diese UIDs leer, siehe unten. Bewusst NICHT hochgezaehlt, wenn die ID schon
        // aus dem Cache bekannt war: eine MIME-kaputte Mail, deren Header laengst im Cache steht,
        // macht onServer nicht unvollstaendig und darf den Detach-Zweig nicht stilllegen — sonst
        // legte eine einzige dauerhaft unparsbare Mail ihn fuer immer stumm.

        // Neue Mails zuerst, schon wartende danach (die am seltensten versuchten zuerst), s. MAX_WAITING_RETRIES_PER_RUN.
        const waitingUid = (u: number): boolean => { const id = known.get(u); return id !== undefined && waitingTries.has(id); };
        const triesOf = (u: number): number => waitingTries.get(known.get(u)!) ?? 0;
        const ordered = [...uids.filter((u) => !waitingUid(u)), ...uids.filter(waitingUid).sort((a, b) => triesOf(a) - triesOf(b))];
        for (const uid of ordered) {
          const cachedId = known.get(uid);
          if (cachedId !== undefined) {
            locate(cachedId, current);
            if (index.has(cachedId) || fetchedIds.has(cachedId)) continue; // Notiz existiert/ist geplant — kein Body noetig
            // Eine schon wartende Mail wird je Lauf nur begrenzt oft neu geholt; ihre ID ist bekannt, `onServer` bleibt vollstaendig.
            if (waitingTries.has(cachedId)) {
              if (waitingRetries >= MAX_WAITING_RETRIES_PER_RUN) continue;
              waitingRetries += 1;
            }
          }
          if (cachedId === undefined && deferredUids.has(uid)) {
            // Header dieses Laufs nicht mehr geholt (s. MAX_HEADER_FETCH_PER_RUN): ID unbestimmt,
            // kein Body. Der naechste Lauf nimmt sie sich vor.
            undetermined += 1;
            continue;
          }
          if (fetched.length >= MAX_FETCH_PER_RUN) {
            // Obergrenze erreicht (s. MAX_FETCH_PER_RUN): keine Bodies mehr, die Schleife laeuft
            // aber weiter, damit onServer aus dem Cache vollstaendig bleibt. Nur fuer eine UID
            // ohne bekannte ID bleibt sie unbestimmt — dann setzt der Lauf Detaches aus.
            if (cachedId === undefined) undetermined += 1;
            continue;
          }
          const eml = await session.uidFetchBody(uid);
          // UID zwischenzeitlich verschwunden: ID nur dann unbekannt, wenn der Cache sie nicht kennt.
          if (!eml) { errors += 1; if (cachedId === undefined) undetermined += 1; continue; }
          try {
            const mail = await parseEml(eml);
            locate(mail.id, current);
            deps.uidCache.remember(account.id, current, examined.uidValidity, uid, mail.id);
            if (!index.has(mail.id) && !fetchedIds.has(mail.id)) {
              fetchedIds.add(mail.id);
              fetched.push({ mail, eml, folder: current });
            }
          } catch {
            // Unparsbare Mail ueberspringt der Lauf; ihre ID ist nur unbestimmt, wenn sie auch
            // nicht im Cache stand (bei MIME-Schaden parst der Header in aller Regel noch).
            errors += 1;
            if (cachedId === undefined) undetermined += 1;
          }
        }
        deps.uidCache.retain(account.id, current, examined.uidValidity, uids);
        if (profile.serverMarkers && uids.length > 0) {
          // Flags aendern sich ohne neue UID: sie werden je Lauf fuer jede Mail mit bekannter ID gelesen.
          const ids = deps.uidCache.known(account.id, current, examined.uidValidity);
          for (const [uid, flags] of await session.uidFetchFlags(uids.filter((u) => ids.has(u)))) {
            const id = ids.get(uid)!;
            const set = flagsOf.get(id) ?? new Set<string>();
            for (const f of flags) set.add(f);
            flagsOf.set(id, set);
          }
        }
      }
    } finally {
      await session.logout();
    }

    // Pseudonymisieren (A5, E17): nach der Fetch-Schleife und nach dem Logout, vor planSync. Bei „Aus“ geschieht nichts, das Verhalten ist
    // byte-gleich zu vorher. Sonst geht jede neue Mail durch den Port: eine Mail, die wartet oder scheitert, faellt aus `fetched` (es
    // entsteht keine Notiz, `onServer` ist schon gefuellt, `undetermined` waechst nicht; der naechste Lauf holt sie wieder, denn der
    // Index kennt sie nicht).
    let toPlan: { mail: ParsedMail; eml: Uint8Array }[] = fetched;
    const safeName = deps.folderName ?? ((segment: string): string => applyPolicy(segment, DEFAULT_FILENAME_POLICY, "folder").name);
    const placeOf = (serverFolder: string): Placement => ({ source: `${account.id}/${serverFolder}`, folder: vaultFolderOf(profile.folder, tree, serverFolder, safeName) });
    const placement = new Map<string, Placement>(subfolders ? fetched.map((f) => [f.mail.id, placeOf(f.folder)]) : []);
    let facts: Map<string, OriginalFacts> | undefined;
    let waiting = 0;
    let transformErrors = 0;
    if (profile.pseudonymize !== "off") {
      toPlan = [];
      facts = new Map();
      // Ohne gebundenen Port nie Klartext: die Mail wartet (Verweigern als Vorgabe).
      const port: TransformPort = deps.pseudonymize ?? (() => Promise.resolve({ kind: "wait", reason: "not-ready", message: "no pseudonymizer port bound" }));
      for (const item of fetched) {
        const r = await transformMail(item.mail, profile, port, { interactive: opts.interactive === true });
        if (r.kind === "mail") {
          waitingTries.delete(item.mail.id);
          // Die Original-Bytes sind Klartext: bei eingeschaltetem Schalter schreibt kein Plan eine .eml, also reisen sie auch nicht mit.
          toPlan.push({ mail: r.mail, eml: new Uint8Array(0) });
          facts.set(item.mail.id, r.facts);
        } else if (r.kind === "wait") {
          waiting += 1;
          waitingTries.set(item.mail.id, (waitingTries.get(item.mail.id) ?? 0) + 1);
          deps.log?.(`transform: waiting ${item.mail.id}: ${r.reason}: ${r.message}`);
        } else {
          transformErrors += 1;
          waitingTries.set(item.mail.id, (waitingTries.get(item.mail.id) ?? 0) + 1);
          deps.log?.(`transform: failed ${item.mail.id}: ${r.reason}: ${r.message}`);
        }
      }
    }

    // Liegt der Allowlist-Ordner im Gesendet-Ordner des Kontos, hat der Nutzer jede Mail darin selbst geschickt: `richtung` ist
    // ausgehend, auch wenn der Absender keine bekannte eigene Adresse ist (Konto ohne Identitaet, Alias). Die Kennung bleibt die des
    // Originals; bei „Aus“ ist `originalFactsOf` dieselbe Ableitung, die die Planung sonst selbst trifft.
    const sent = account.folders.sent?.trim() ?? "";
    if (sent !== "" && sent === folder.trim() && toPlan.length > 0) {
      const outgoing = facts ?? new Map<string, OriginalFacts>();
      for (const item of toPlan) outgoing.set(item.mail.id, { ...(outgoing.get(item.mail.id) ?? originalFactsOf(item.mail, profile)), direction: "ausgehend" });
      facts = outgoing;
    }

    // Was nicht mehr im Ordner liegt, muss nicht weiter gemerkt werden.
    for (const id of [...waitingTries.keys()]) if (!onServer.has(id)) waitingTries.delete(id);

    // Anhaenge (A6): die Pfade loest die Obsidian-Schicht jetzt auf, die Planung bleibt rein. Nie bei Pseudonymisierung (`effectiveSaveAttachments`).
    let attachmentTargets: Map<string, AttachmentTargets> | undefined;
    let attachmentErrors = 0;
    if (effectiveSaveAttachments(profile) && deps.attachmentResolver && toPlan.length > 0) {
      const resolve = deps.attachmentResolver();
      attachmentTargets = new Map();
      for (const item of toPlan) {
        // Mit Ordner je Notiz stehen die Ziele erst mit dem Notizpfad fest (`planMailNote`).
        const own = placement.get(item.mail.id);
        if (!item.mail.attachments.some((a) => !a.inline) || usesNoteFolder(own ? { ...profile, folder: own.folder } : profile, item.mail)) continue;
        try {
          const at = placement.get(item.mail.id);
          attachmentTargets.set(item.mail.id, await resolve(item.mail, notePathFor(at ? { ...profile, folder: at.folder } : profile, item.mail)));
        } catch (e) {
          attachmentErrors += 1;
          deps.log?.(`attachments: failed ${item.mail.id}: ${errorMessage(e)}`);
        }
      }
    }

    const rawPlans = planSync({
      profile, source, syncedAt: deps.now(), index,
      takenPaths: deps.takenPaths(), fetched: toPlan, onServer,
      ...(subfolders
        ? {
          placement,
          owns: (s: string) => ownsSource(tree, account.id, s),
          baseFolderOf: (s: string) => placeOf(s.slice(account.id.length + 1)).folder,
          mirrors: tree.folders.map(placeOf),
          // Nur ein vollstaendiger Lauf darf aus „nicht mehr am alten Ort“ einen Umzug machen.
          ...(undetermined === 0 ? { locations: new Map([...seenIn].map(([id, list]) => [id, list.map(placeOf)])) } : {}),
        }
        : {}),
      ...(profile.serverMarkers ? { markers: markersOf(flagsOf, keywordNamesOf(profile.keywordNames, deps.keywordDefaults?.())), updateMarkers: undetermined === 0 } : {}),
      ...(facts ? { facts } : {}),
      ...(attachmentTargets ? { attachmentTargets } : {}),
      ...(deps.threadNotes ? { threadNotes: deps.threadNotes } : {}),
      linkFor: (id) => index.get(id)?.path.replace(/\.md$/, "") ?? null,
    });

    // Konnte dieser Lauf mindestens eine Server-ID nicht bestimmen, ist `onServer`
    // unvollstaendig — ein Detach waere dann evtl. falsch (die Mail liegt vielleicht noch
    // im Ordner, wir wissen es nur nicht). Ein liegengebliebenes Detach holt der naechste
    // saubere Lauf nach; ein faelschliches Detach schreibt sofort in den Vault — deshalb
    // bei Unsicherheit lieber keins. reattach/create beruhen auf tatsaechlich gefundenen
    // IDs, nicht auf Abwesenheit, und bleiben unberuehrt.
    const isDetach = (p: NotePlan): boolean => p.kind === "setState" && p.state === "detached";
    const suppressDetach = undetermined > 0;
    const plans = suppressDetach ? rawPlans.filter((p) => !isDetach(p)) : rawPlans;
    // Ein unterdrueckter Detach-Durchgang darf von "es gab nichts zu tun" unterscheidbar sein:
    // sonst sieht der Nutzer nur, dass entfernte Mails nicht mehr abgeloest werden, waehrend
    // der Lauf ok: true meldet.
    const detachSkipped = suppressDetach ? rawPlans.filter(isDetach).length : 0;

    const result = await deps.executor().execute(plans);
    const executedPlans = executed(plans, result);
    const held = result.held ?? [];
    deps.heldMoves?.(account.id, held.map((plan) => ({ plan, source: index.get(plan.mailId)?.source ?? null })), undetermined === 0);
    const relinked = await relinkOlderNotes(profile, executedPlans);
    const counts: SyncCounts = {
      created: result.created,
      reattached: executedPlans.filter((p) => p.kind === "setState" && p.state === "live").length,
      detached: executedPlans.filter(isDetach).length,
      skipped: result.skipped.length + relinked.skipped,
      detachSkipped,
      waiting,
      errors: errors + followErrors + transformErrors + attachmentErrors + result.errors.length + relinked.errors,
      moved: executedPlans.filter((p) => p.kind === "relocate").length,
      marked: executedPlans.filter((p) => p.kind === "setMarkers").length,
    };
    for (const p of [...executedPlans, ...relinked.executed]) {
      const path = p.kind === "relocate" ? p.to : p.path;
      // Bleibt die Mail liegen, stehen auch ihre Markierungen noch am alten Ort.
      deps.events.emit("changed", { path: held.find((h) => h.to === path)?.path ?? path, kind: p.kind, mailId: p.mailId });
    }
    deps.events.emit("synced", { accountId: account.id, counts });
    return { ok: true, accountId: account.id, counts };
  }

  /** Merge-Regel 5, eine enge Ausnahme (Entscheidung Johannes 2026-11-18): nach dem Anlegen ersetzt
   *  der Lauf in BESTEHENDEN Notizen die rohe ID einer eben angelegten Mail in `in_reply_to` und
   *  `references` durch den Wikilink. Ein Fehlschlag haelt den Lauf nicht an; er zaehlt als Fehler. */
  async function relinkOlderNotes(
    profile: MailProfile,
    executedPlans: NotePlan[],
  ): Promise<{ executed: NotePlan[]; skipped: number; errors: number }> {
    const none = { executed: [], skipped: 0, errors: 0 };
    if (!deps.relink) return none;
    const created = new Map<string, string>();
    for (const p of executedPlans) if (p.kind === "create") created.set(p.mailId, p.path.replace(/\.md$/, ""));
    if (created.size === 0) return none;
    try {
      const planned = await planRunRelinks(profile, created, deps.relink);
      if (planned.plans.length === 0) return { ...none, errors: planned.errors };
      const r = await deps.executor().execute(planned.plans);
      deps.log?.(`relink: ${String(r.updated)} Notiz(en) nachverlinkt`);
      return { executed: executed(planned.plans, r), skipped: r.skipped.length, errors: planned.errors + r.errors.length };
    } catch {
      return { ...none, errors: 1 };
    }
  }

  /** Eindeutiger Schluessel eines Plans fuer den Abgleich gegen `PlanExecutionResult.errors`
   *  (s. u.) — jede Mail-ID liefert `planSync` hoechstens einen Plan, `path` grenzt zusaetzlich ab. */
  function planKey(p: NotePlan): string {
    return `${p.path}|${p.mailId}`;
  }

  /** Plaene, die tatsaechlich gewirkt haben: keine skips, keine gescheiterten — und keine, die
   *  der Executor selbst uebersprungen hat. Beide Ausgaenge sind symmetrisch zu behandeln: ein
   *  `setState`-Plan, dessen Zieldatei zwischen Planung und Ausfuehrung verschwunden ist, landet
   *  nicht in `errors`, sondern als "missing-target"-Skip in `skipped` (src/obsidian/vault-notes.ts)
   *  — er wuerde sonst als detached/reattached gezaehlt und feuerte ein changed-Event fuer eine
   *  Notiz, die nie angefasst wurde. Der Abgleich laeuft ueber `path`+`mailId` statt
   *  Objektidentitaet: `PlanExecutionResult` (siehe core/mirror/execute.ts) sagt nicht zu, dass
   *  die zurueckgegebenen Plaene dieselben Referenzen sind wie die uebergebenen; ein Executor
   *  darf sie klonen oder rekonstruieren. */
  function executed(plans: NotePlan[], result: PlanExecutionResult): NotePlan[] {
    const blocked = new Set([...result.errors.map((f) => planKey(f.plan)), ...result.skipped.map(planKey), ...(result.held ?? []).map(planKey)]);
    return plans.filter((p) => p.kind !== "skip" && !blocked.has(planKey(p)));
  }

  // Benannte Funktion statt Methode am Rueckgabeobjekt: syncAll ruft sie direkt, nicht ueber
  // `this` — sonst braeche `const { syncAll } = createSyncService(...)` mit einem TypeError.
  async function syncAccount(accountId: string, opts: SyncRunOptions = {}): Promise<SyncRunResult> {
    const account = deps.accounts().find((a) => a.id === accountId);
    if (!account) return { ok: false, accountId, code: "no-account" };
    if (!deps.busy.tryAcquire()) return { ok: false, accountId, code: "busy" };
    try {
      return await run(account, opts);
    } catch (e) {
      // Nach dem Connect uebersetzt niemand mehr: examine/uidSearchAll/uidFetchBody werfen ihren
      // NetError bis hierher durch. Dessen Code ist die Diagnose, die der Nutzer lesen soll
      // ("nicht rechtzeitig geantwortet", "Verbindung geschlossen") — pauschal "protocol" waere
      // eine Falschaussage und liesse vier i18n-Schluessel auf diesem Pfad unerreichbar.
      const code: SyncErrorCode = e instanceof NetError ? e.code : "protocol";
      return { ok: false, accountId, code, detail: errorMessage(e) };
    } finally {
      deps.busy.release();
    }
  }

  async function syncAll(opts: SyncRunOptions = {}): Promise<SyncRunResult[]> {
    const out: SyncRunResult[] = [];
    // Nacheinander, nie parallel: der Busy-Guard laesst ohnehin nur einen Lauf zu, und zwei
    // gleichzeitige Laeufe wuerden dieselben freien Pfade doppelt vergeben.
    for (const a of deps.accounts().filter((x) => x.sync.enabled)) out.push(await syncAccount(a.id, opts));
    return out;
  }

  return { syncAccount, syncAll };
}
