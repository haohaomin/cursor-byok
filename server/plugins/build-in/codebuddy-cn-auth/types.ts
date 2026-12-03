export type LastCheckin = {
  date: string | null;
  status: string | null;
  reward: number | null;
  balance: number | null;
  message: string | null;
};

/** One billable pool: the monthly subscription plus each promotional grant. */
export type QuotaWindow = {
  name: string;
  total: number;
  used: number;
  remaining: number;
  remainingPercent: number | null;
  resetAtMs: number | null;
};

export type AccountQuota = {
  plan: string | null;
  subscription: QuotaWindow | null;
  grants: QuotaWindow[];
  remaining: number;
  total: number;
  used: number;
  resetAtMs: number | null;
  updatedAtMs: number;
};

export type AccountData = {
  accessToken: string;
  refreshToken: string | null;
  expiresAtMs: number | null;
  refreshExpiresAtMs: number | null;
  uid: string | null;
  email: string | null;
  nickname: string | null;
  enterpriseName: string | null;
  enterpriseId: string | null;
  domain: string | null;
  quota: AccountQuota | null;
  lastCheckin: LastCheckin | null;
};

export type CredentialCandidate = {
  accessToken: string;
  refreshToken: string | null;
  expiresAtMs: number | null;
  refreshExpiresAtMs: number | null;
  uid: string | null;
  email: string | null;
  nickname: string | null;
  enterpriseName: string | null;
  enterpriseId: string | null;
  domain: string | null;
  quota?: AccountQuota | null;
  lastCheckin?: LastCheckin | null;
};
