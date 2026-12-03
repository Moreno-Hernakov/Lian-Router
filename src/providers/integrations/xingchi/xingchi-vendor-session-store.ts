import { and, eq, sql } from "drizzle-orm";
import type { LianRouterDatabase } from "../../../persistence/postgres";
import { providerAccounts, xingchiVendorSessions } from "../../../persistence/schema";
import { decryptCredentialToString, encryptCredential } from "../../../security/crypto";
import { validateAccessToken } from "./xingchi-link";
import type { XingchiValidatedSession } from "./xingchi-link";

export interface XingchiVendorSessionResponse {
  readonly id: string;
  readonly email: string;
  readonly status: "connected" | "needs_login";
  readonly connectedAt: string;
}
export interface XingchiTenantSessionToken {
  readonly id: string;
  readonly email: string;
  readonly access: string;
  readonly refresh: string;
  readonly expiresAt: string | null;
}
export interface XingchiVendorSessionStore {
  save(tenantId: string, session: XingchiValidatedSession): Promise<XingchiVendorSessionResponse>;
  reconnect(tenantId: string, id: string, session: XingchiValidatedSession): Promise<XingchiVendorSessionResponse | null>;
  delete(tenantId: string, id: string): Promise<boolean>;
  list(tenantId: string): Promise<readonly XingchiVendorSessionResponse[]>;
  tokens(tenantId: string): Promise<readonly XingchiTenantSessionToken[]>;
  usableToken(tenantId: string, id: string, fetcher?: typeof fetch): Promise<XingchiTenantSessionToken | null>;
}
export interface XingchiAccessTokenStore {
  lookupAccessToken(tenantId: string, id: string): Promise<XingchiAccessTokenLookup>;
}
export type XingchiAccessTokenLookup =
  | { readonly status: "missing" }
  | { readonly status: "expired" }
  | { readonly status: "usable"; readonly id: string; readonly access: string };
function tokenExpiryFromJwt(token: string): number | null {
  const segment=token.split(".")[1];
  if(!segment)return null;
  try { const claims=JSON.parse(Buffer.from(segment,"base64url").toString("utf8")) as {exp?:unknown}; return typeof claims.exp==="number"&&Number.isFinite(claims.exp)&&claims.exp*1000>Date.now()?claims.exp*1000:null; } catch { return null; }
}
export class DrizzleXingchiVendorSessionStore implements XingchiVendorSessionStore {
  constructor(private readonly db: LianRouterDatabase) {}
  async save(tenantId: string, session: XingchiValidatedSession): Promise<XingchiVendorSessionResponse> {
    const email = session.email.trim().toLowerCase();
    const rows = await this.db.insert(xingchiVendorSessions).values({
      tenantId, email, accessCiphertext: encryptCredential(session.accessToken),
      refreshCiphertext: session.refreshToken === null ? null : encryptCredential(session.refreshToken),
      accessExpiresAt: new Date(session.expiresAt),
    }).onConflictDoUpdate({ target: [xingchiVendorSessions.tenantId, xingchiVendorSessions.email], set: {
      accessCiphertext: encryptCredential(session.accessToken),
      refreshCiphertext: session.refreshToken === null ? sql`${xingchiVendorSessions.refreshCiphertext}` : encryptCredential(session.refreshToken),
      accessExpiresAt: new Date(session.expiresAt), updatedAt: new Date(),
    }}).returning();
    const row = rows[0];
    if (!row) throw new Error("Vendor session was not saved");
    return { id: row.id, email: row.email, status: "connected", connectedAt: row.connectedAt.toISOString() };
  }
  async reconnect(tenantId: string, id: string, session: XingchiValidatedSession): Promise<XingchiVendorSessionResponse | null> {
    const email=session.email.trim().toLowerCase();
    return this.db.transaction(async(tx)=>{
      const [row]=await tx.select().from(xingchiVendorSessions).where(and(eq(xingchiVendorSessions.id,id),eq(xingchiVendorSessions.tenantId,tenantId))).for("update");
      if(!row || row.email.toLowerCase()!==email)return null;
      const refreshed=await tx.update(xingchiVendorSessions).set({accessCiphertext:encryptCredential(session.accessToken),...(session.refreshToken===null?{}:{refreshCiphertext:encryptCredential(session.refreshToken)}),accessExpiresAt:new Date(session.expiresAt),updatedAt:new Date()}).where(and(eq(xingchiVendorSessions.id,id),eq(xingchiVendorSessions.tenantId,tenantId),eq(xingchiVendorSessions.email,email))).returning();
      const saved=refreshed[0];
      return saved?{id:saved.id,email:saved.email,status:"connected",connectedAt:saved.connectedAt.toISOString()}:null;
    });
  }
  async delete(tenantId: string, id: string): Promise<boolean> {
    return this.db.transaction(async(tx)=>{
      const [owned]=await tx.select({id:xingchiVendorSessions.id}).from(xingchiVendorSessions).where(and(eq(xingchiVendorSessions.id,id),eq(xingchiVendorSessions.tenantId,tenantId))).for("update");
      if(!owned)return false;
      await tx.update(providerAccounts).set({vendorSessionId:null,accountEmail:null}).where(and(eq(providerAccounts.vendorSessionId,id),eq(providerAccounts.tenantId,tenantId)));
      const rows=await tx.delete(xingchiVendorSessions).where(and(eq(xingchiVendorSessions.id,id),eq(xingchiVendorSessions.tenantId,tenantId))).returning({id:xingchiVendorSessions.id});
      return rows.length>0;
    });
  }
  async list(tenantId: string): Promise<readonly XingchiVendorSessionResponse[]> {
    const rows = await this.db.select({id:xingchiVendorSessions.id,email:xingchiVendorSessions.email,connectedAt:xingchiVendorSessions.connectedAt,expiresAt:xingchiVendorSessions.accessExpiresAt})
      .from(xingchiVendorSessions).where(eq(xingchiVendorSessions.tenantId,tenantId));
    return rows.map(row=>({id:row.id,email:row.email,status:row.expiresAt !== null && row.expiresAt.getTime()>Date.now()?"connected" as const:"needs_login" as const,connectedAt:row.connectedAt.toISOString()}));
  }
  async lookupAccessToken(tenantId: string, id: string): Promise<XingchiAccessTokenLookup> {
    const [row] = await this.db.select({
      id: xingchiVendorSessions.id,
      accessCiphertext: xingchiVendorSessions.accessCiphertext,
      accessExpiresAt: xingchiVendorSessions.accessExpiresAt,
    }).from(xingchiVendorSessions).where(and(
      eq(xingchiVendorSessions.id, id),
      eq(xingchiVendorSessions.tenantId, tenantId),
    ));
    if (!row) return { status: "missing" };
    if (row.accessExpiresAt === null || row.accessExpiresAt.getTime() <= Date.now() + 30_000) return { status: "expired" };
    return { status: "usable", id: row.id, access: decryptCredentialToString(row.accessCiphertext) };
  }
  async usableToken(tenantId: string, id: string, fetcher: typeof fetch = fetch): Promise<XingchiTenantSessionToken | null> {
    const token = (await this.tokens(tenantId)).find(row => row.id === id);
    if (!token) return null;
    if (token.expiresAt !== null && new Date(token.expiresAt).getTime() > Date.now() + 30_000) return token;
    if (!token.refresh) return null;
    const rotated = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select().from(xingchiVendorSessions).where(and(eq(xingchiVendorSessions.id,id),eq(xingchiVendorSessions.tenantId,tenantId))).for("update");
      if (!locked) return null;
      const currentAccess = decryptCredentialToString(locked.accessCiphertext);
      if (locked.accessExpiresAt !== null && locked.accessExpiresAt.getTime() > Date.now()+30_000) return {id:locked.id,email:locked.email,access:currentAccess,refresh:locked.refreshCiphertext===null?"":decryptCredentialToString(locked.refreshCiphertext),expiresAt:locked.accessExpiresAt.toISOString()};
      if (locked.refreshCiphertext === null) return null;
      const response = await fetcher("https://xingchiapi.com/api/v1/auth/refresh",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({refresh_token:decryptCredentialToString(locked.refreshCiphertext)}),signal:AbortSignal.timeout(15_000)});
      if (!response.ok) return null;
      const envelope: unknown = await response.json();
      if (!envelope || typeof envelope !== "object") return null;
      const body = envelope as Record<string,unknown>;
      if (body.code !== undefined && body.code !== 0) return null;
      const data = body.data && typeof body.data === "object" ? body.data as Record<string,unknown> : body;
      if (typeof data.access_token !== "string") return null;
      const refresh = typeof data.refresh_token === "string" ? data.refresh_token : decryptCredentialToString(locked.refreshCiphertext);
      const tokenExpiry = tokenExpiryFromJwt(data.access_token);
      if (tokenExpiry === null) return null;
      await tx.update(xingchiVendorSessions).set({accessCiphertext:encryptCredential(data.access_token),refreshCiphertext:encryptCredential(refresh),accessExpiresAt:new Date(tokenExpiry),updatedAt:new Date()}).where(eq(xingchiVendorSessions.id,id));
      return {id,email:locked.email,access:data.access_token,refresh,expiresAt:new Date(tokenExpiry).toISOString()};
    });
    if (rotated === null) return null;
    try {
      const checked = await validateAccessToken(rotated.access,rotated.refresh,fetcher);
      return checked.ok && checked.session.email.toLowerCase() === rotated.email.toLowerCase() ? rotated : null;
    } catch { return null; }
  }
  async tokens(tenantId: string): Promise<readonly XingchiTenantSessionToken[]> {
    const rows=await this.db.select().from(xingchiVendorSessions).where(and(eq(xingchiVendorSessions.tenantId,tenantId)));
    return rows.map(row=>({id:row.id,email:row.email,access:decryptCredentialToString(row.accessCiphertext),refresh:row.refreshCiphertext===null?"":decryptCredentialToString(row.refreshCiphertext),expiresAt:row.accessExpiresAt?.toISOString()??null}));
  }
}
