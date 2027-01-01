// عميل عادي للسيت الحي: كل api.<action>(args) كيدير POST /api/actions
// بـ{action, args} وكيرجع رد السيرفر؛ الخطأ كيرمي Error برسالة السيرفر.
// الأنواع معرّفة هنا محلياً (مطابقة لرد getAll ديال السيرفر) باش App.tsx
// يتبنى بلا Muse SDK.

export interface Account {
  id: number;
  name: string;
  username: string;
  profession: "lawyer" | "clerk";
  role: "admin" | "member";
  status: "pending" | "active" | "disabled";
  isPrimary: boolean;
  createdAt: number;
  lastLoginAt: number | null;
  approvedAt: number | null;
  trialEndsAt: number | null;
  paidUntil: number | null;
  totpEnabled: boolean;
  mustChangePassword: boolean;
  passwordNoticeAt: number | null;
  passwordNoticeBy: string;
}

export interface Client {
  id: number;
  name: string;
  firstName: string;
  lastName: string;
  phone: string;
  cin: string;
  address: string;
  notes: string;
  clientType: "person" | "company";
  ice: string;
  email: string;
}

export interface CaseUpdate {
  id: number;
  action: string;
  nextSessionDate: string;
  note: string;
  createdAt: number;
}

export interface CaseRow {
  id: number;
  clientId: number;
  subject: string;
  caseNumber: string;
  caseSeq: string;
  caseCode: string;
  caseYear: string;
  updates: CaseUpdate[];
  shareToken: string;
  shareExpiresAt?: number | null;
  court: string;
  opponent: string;
  opponentLawyer: string;
  officeNumber: string;
  chamber: string;
  judge: string;
  stage: string;
  caseType: string;
  status: "open" | "judged" | "closed";
  archived: boolean;
  archivedAt: number | null;
  assignedToId: number | null;
  deadlineDate: string;
  deadlineTime: string;
  deadlineHandledAt: number | null;
  deadlineHandledById: number | null;
  notes: string;
}

export interface Session {
  id: number;
  caseId: number;
  date: string;
  time: string;
  courtroom: string;
  result: string;
  done: boolean;
  postponeReason: string;
  handledAt: number | null;
  handledById: number | null;
}

export interface Doc {
  id: number;
  caseId: number;
  name: string;
  status: "missing" | "received" | "filed";
  notes: string;
}

export interface Task {
  id: number;
  title: string;
  date: string;
  time: string;
  place: string;
  caseId: number | null;
  notes: string;
  done: boolean;
  assigneeId: number | null;
  createdById: number | null;
  doneById: number | null;
  doneAt: number | null;
  doneNote: string;
  handledAt: number | null;
  handledById: number | null;
}

export type TeamRole = "owner" | "clerk" | "assistant" | "trainee";
export interface TeamMember {
  id: number;
  name: string;
  username: string;
  teamRole: TeamRole;
  isOwner: boolean;
  profession: "lawyer" | "clerk";
}
export interface Office {
  ownerId: number;
  ownerName: string;
  isOwner: boolean;
  myRole: TeamRole;
  members: TeamMember[];
}

export interface ClientFile {
  id: number;
  clientId: number;
  caseId: number | null;
  title: string;
  category: string;
  contentType: string;
  fileName: string;
  sizeBytes: number;
  notes: string;
  archiveYear: number;
  uploadedById: number | null;
  uploadedByName: string;
  url: string;
  createdAt: number;
}

export interface SavedDoc {
  id: number;
  clientId: number | null;
  caseId: number | null;
  templateKey: string;
  title: string;
  fieldsJson: string;
  finalized: boolean;
  updatedAt: number;
}

export interface FeePayment {
  id: number;
  date: string;
  amount: number;
  method: "cash" | "bank";
  note: string;
}
export interface FeeEntry {
  id: number;
  caseId: number;
  agreed: number;
  payments: FeePayment[];
}

export interface Deadline { id:number; caseId:number; kind:string; date:string; time:string; note:string; confirmed:boolean; done:boolean; doneAt:number|null; doneById:number|null; handledAt:number|null; handledById:number|null; createdById:number|null; createdAt:number; }
export interface AppNotification { id:number; recipientId:number; kind:string; sourceId:number|null; caseId:number|null; stage:string; title:string; body:string; dueAt:number|null; dedupKey:string; readAt:number|null; createdAt:number; pushSentAt:number|null; }
export interface Procedure { id:number; caseId:number; kind:string; date:string; status:string; note:string; createdById:number|null; createdAt:number; }
export interface Original { id:number; caseId:number|null; clientId:number; title:string; direction:"received"|"returned"; date:string; signature:string; note:string; createdById:number|null; createdAt:number; }
export interface AuditRow { id:number; actorId:number|null; actorName:string; role:string; action:string; entity:string; entityId:number|null; detail:string; before:unknown; after:unknown; at:number; }
export interface FeeExpense { id:number; caseId:number; date:string; kind:string; amount:number; note:string; }
export interface ClientFund { id:number; caseId:number; date:string; direction:"in"|"out"; amount:number; note:string; }
export interface FeesData { enabled:boolean; entries:FeeEntry[]; expenses:FeeExpense[]; clientFunds:ClientFund[]; }

export interface Data {
  locked: boolean;
  subscriptionExpired?: boolean;
  subscriptionMessage?: string;
  sessionToken: string;
  needsSetup: boolean;
  isPlatformOwner: boolean;
  isAdmin: boolean;
  account: Account | null;
  office: Office | null;
  accounts: Account[];
  legacyUnclaimed: boolean;
  pendingCount: number;
  clients: Client[];
  cases: CaseRow[];
  sessions: Session[];
  documents: Doc[];
  tasks: Task[];
  files: ClientFile[];
  savedDocuments: SavedDoc[];
  feesEnabled: boolean;
  feesHasPin: boolean;
  deadlines: Deadline[];
  procedures: Procedure[];
  originals: Original[];
  notifications: AppNotification[];
  pushConfigured: boolean;
  audit: AuditRow[];
  backups: { date:string; at:number; source?:string }[];
}

interface ActionResponses {
  getAll: Data;
  setupFirstAdmin: { token: string };
  login: { token: string; mustChangePassword?: boolean };
  register: { ok: true; joinedOffice?: boolean };
  logout: { ok: true };
  saveClient: { id: number };
  deleteClient: { ok: true };
  saveCase: { id: number };
  deleteCase: { ok: true };
  setCaseArchived: { ok: true; archived: boolean };
  addCaseUpdate: { id: number };
  deleteCaseUpdate: { ok: true };
  setCaseShare: { ok: true; token: string };
  saveSession: { id: number };
  deleteSession: { ok: true };
  saveDocument: { id: number };
  deleteDocument: { ok: true };
  saveTask: { id: number };
  toggleTask: { ok: true };
  deleteTask: { ok: true };
  uploadClientFile: { clientId: number; caseId: number | null };
  updateClientFile: { ok: true };
  deleteClientFile: { ok: true };
  saveFilledDocument: { id: number };
  deleteFilledDocument: { ok: true };
  adminCreateAccount: { id: number };
  adminSetAccountStatus: { ok: true };
  adminResetPassword: { ok: true; tempPassword: string; expiresAt: number };
  adminDeleteAccount: { ok: true };
  adminClaimLegacy: { ok: true };
  adminSetPrimary: { ok: true };
  adminSetPaidUntil: { ok: true };
  changeMyPassword: { ok: true };
  feesUnlock: FeesData;
  feesSetup: { ok: true; enabled: boolean };
  feesSetEnabled: { ok: true; enabled: boolean };
  feesSaveEntry: { ok: true } & FeesData;
  feesAddPayment: { ok: true } & FeesData;
  feesDeletePayment: { ok: true } & FeesData;
  feesDeleteEntry: { ok: true } & FeesData;
  officeCreateMember: { id: number };
  officeCreateInvite: { code: string; expiresAt: number };
  adminCreateEntryCode: { code: string; expiresAt: number };
  officeJoin: { ok: true };
  officeRemoveMember: { ok: true };
  officeSetMemberRole: { ok: true };
  officeLeave: { ok: true };
  checkConflict: { matches: { clientId:number; name:string; reasons:string[]; cases:number }[] };
  saveDeadline: { id:number }; toggleDeadline: { ok:true }; deleteDeadline: { ok:true };
  handleOverdue: { ok:true }; markNotificationsRead: { ok:true };
  pushConfig: { configured:boolean; publicKey:string };
  pushSubscribe: { ok:true; configured:boolean }; pushUnsubscribe: { ok:true };
  saveProcedure: { id:number }; deleteProcedure: { ok:true };
  saveOriginal: { id:number }; deleteOriginal: { ok:true };
  feesAddExpense: { ok:true } & FeesData; feesDeleteExpense: { ok:true } & FeesData;
  feesAddClientFund: { ok:true } & FeesData; feesDeleteClientFund: { ok:true } & FeesData;
  totpSetup: { secret:string; otpauth:string }; totpConfirm: { ok:true }; totpDisable: { ok:true };
  auditView: { ok:true };
  exportData: { exportedAt:number; office:string; data:unknown };
  importData: { ok:true }; restoreDailyBackup: { ok:true };
  assignCase: { ok:true; assignedToId:number|null };
  auditList: { audit:AuditRow[] };
  backupNow: { ok:true; date:string; backups:{ date:string; at:number; source?:string }[] };
  backupList: { backups:{ date:string; at:number; source?:string }[] };
}

export type ApiResponse<_Api, K extends keyof ActionResponses> = ActionResponses[K];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ApiRequest<_Api, _K extends keyof ActionResponses> = any;

type Api = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [K in keyof ActionResponses]: (args: any) => Promise<ActionResponses[K]>;
};

async function call(action: string, args: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch("/api/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, args: args ?? {} }),
    });
  } catch {
    throw new Error("ما قدرناش نتصلو بالسيرفر، تحقق من الانترنت وعاود المحاولة");
  }
  const data: unknown = await res.json().catch(() => null);
  const serverMsg =
    data && typeof data === "object" && "error" in data
      ? String((data as { error: unknown }).error ?? "")
      : "";
  if (!res.ok || serverMsg) {
    throw new Error(serverMsg || `وقع مشكل في السيرفر (${res.status})`);
  }
  return data;
}

export const api = new Proxy({} as Api, {
  get(_target, prop) {
    if (typeof prop !== "string") return undefined;
    return (args: unknown) => call(prop, args);
  },
});
