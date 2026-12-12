// The shapes the database returns to the Awards & changes and My leave pages
// (leave_selection.admin_state and leave_selection.my_leave, migration 0004), and the
// part of the original rules (public/js/rules.js, window.BFDRules) those pages use.

export type Battalion = "A" | "B" | "C";
export type Member = { badge: string; first: string; last: string; battalion: string; rank: string; hire_date: string; rank_date: string };
export type Pto = { date: string; code: string };
export type Submission = { sv: string[][]; pto: Pto[]; svDeclined: boolean; svFewer: boolean; submittedAt: string };
export type Blocked = Record<string, { slots: number; note: string }>;

/** An award as rules.js assign() writes it (and the ledger reads back in that shape). */
export type RuleAward = { badge: string; date: string; code: string; source: "SV" | "PTO"; choice: number | null };
export type SvReview = { badge: string; reason: string; choices: string[][] };
export type PtoDenied = { badge: string; date: string; code: string; reason: string };
export type Results = { awards: RuleAward[]; svReview: SvReview[]; ptoDenied: PtoDenied[] };

export type Origin = "draw" | "late" | "reassign" | "open_day" | "manual";
export type LedgerAward = {
  id: number; firefighterId: string; badge: string; name: string; date: string; code: string; origin: Origin;
  choice: number | null; battalion: string | null; overCap: boolean; status: "awarded" | "released" | "removed";
  note: string | null; createdAt: string; statusAt: string; statusReason: string | null; roundId: number | null; shiftChangeId: number | null;
};

export type AdminSettings = {
  periodStart: string; periodEnd: string; locked: boolean; published: boolean; lastRun: string;
  finalized: boolean; finalizedAt: string; deadline: string; reminderDays: number; reminderDate: string;
  deadlineEnd: string; deadlinePassed: boolean; timezone: string; today: string;
};

export type PendingReselection = {
  key: string; firefighterId: string; badge: string; name: string; battalion: string; effectiveDate: string;
  shiftChangeId: number; reselectionId: number; svTaken: boolean; nChoices: number; submission: Submission;
};
export type PendingLate = { key: string; firefighterId: string; badge: string; name: string; battalion: string; late: boolean; submission: Submission };

export type AdminState = {
  settings: AdminSettings;
  members: Record<string, Member>;
  memberIds: Record<string, string>;
  submissions: Record<string, Submission>;
  lateSubmissions: Record<string, Submission>;
  blocked: Blocked;
  results: Results | null;
  usedSlots: Record<string, number>;
  awards: LedgerAward[];
  overCap: { id: number; badge: string; name: string; date: string; code: string; note: string | null }[];
  shiftChanges: { firefighterId: string; badge: string; name: string; fromBattalion: string; toBattalion: string | null; toShift: string;
                  awards: { id: number; date: string; battalion: string; code: string }[] }[];
  shiftChangeHistory: { id: number; firefighterId: string; badge: string; name: string; decision: "approved" | "dismissed";
                        fromBattalion: string; toBattalion: string | null; toShift: string; effectiveDate: string | null; awards: number;
                        note: string | null; decidedAt: string; reselection: "none" | "waiting" | "submitted" | "processed" }[];
  released: { id: number; badge: string; name: string; date: string; code: string; battalion: string; releasedAt: string;
              reason: string | null; shiftChangeId: number | null; openSlots: number }[];
  pendingReselections: PendingReselection[];
  pendingLate: PendingLate[];
  rounds: { id: number; kind: "reassign" | "late"; savedAt: string; requests: number; awards: number;
            svReview: (SvReview & { name: string | null })[]; ptoDenied: (PtoDenied & { name: string | null })[] }[];
  notices: { id: number; startedAt: string; deadline: string; recipients: number; noEmail: number; sent: number; failed: number; recorded: boolean }[];
  notSubmitted: { firefighterId: string; badge: string; name: string; battalion: string; hasEmail: boolean }[];
  rosterIssues: unknown[];
  admins: { name: string; basis: string }[];
};

export type MyLeave = {
  member: { badge: string; name: string; battalion: string; rank: string } | null;
  rosterProblems?: string[];
  tier: "full" | "read_only";
  period: { start: string; end: string };
  today: string;
  finalized: boolean;
  published: boolean;
  deadline: { date: string; passed: boolean };
  submitted: boolean;
  submittedLate: boolean;
  awards: { date: string; code: string; origin: Origin; choice: number | null }[];
  history: { date: string; code: string; status: "released" | "removed"; at: string }[];
  openDays: { date: string; open: number }[];
  outcomes: { svReview: string[]; denied: { date: string; code: string; reason: string }[] };
  reselection: { open: false } | {
    open: true; battalion: string; effectiveDate: string; svTaken: boolean; nChoices: number; blocked: Blocked;
    submission: Submission | null;
  };
};

/** What the pages use of public/js/rules.js (unchanged original; loaded as window.BFDRules). */
export type Rules = {
  MAX_PER_DAY: number;
  ORD: string[];
  fmt(iso: string): string;
  fmtShort(iso: string): string;
  addDays(iso: string, k: number): string;
  battOn(iso: string): string;
  isDay1(iso: string): boolean;
  nextShift(iso: string): string;
  periodLabel(p: { start: string; end: string }): string;
  tidyName(m: Member): Member;
  assign(members: Record<string, Member>, subs: Record<string, Pick<Submission, "sv" | "pto" | "svDeclined" | "svFewer">>,
         period: { start: string; end: string }, blocked?: Blocked, cap?: number): Results;
  checkSubmission(member: Member, sv: string[][], pto: Pto[], period: { start: string; end: string }, svDeclined?: boolean, blocked?: Blocked, svFewer?: boolean): string[];
  // ExcelJS and the workbook are the browser library's own objects.
  /* eslint-disable @typescript-eslint/no-explicit-any */
  buildCalendar(ExcelJS: any, members: Record<string, Member>, res: Results, period: { start: string; end: string },
                submitted: Set<string>, declined?: Record<string, string>, blocked?: Blocked): any;
  /* eslint-enable @typescript-eslint/no-explicit-any */
};
