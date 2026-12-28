import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { loadConfig } from "../src/lib/config.ts";
import { deviceEnabled, deviceFlow, DEVICE_SECONDS } from "../src/lib/email-device.ts";
import { sessionMatchesAccessMode } from "../src/lib/auth-policy.ts";
import type { TransactionalEmailMessage } from "../src/lib/mailer.ts";

const secret = randomBytes(32).toString("hex");
const env = { NODE_ENV: "production", EMAIL_AUTH_ENABLED: "true", EMAIL_USER: "fixture",
  EMAIL_PW: "fixture", EMAIL_HOST: "localhost", EMAIL_FROM: "robot@example.invalid",
  APP_URL: "https://app.example.invalid", AUTH_SECRET: secret, PASSWORDLESS_EMAIL_ENABLED: "true" } as const;
const config = { ...loadConfig(env), emailAuthEnabled: true, restrictedBeta: true, selfEnrollBeta: false,
  betaAllowedEmails: ["member@example.invalid"], allowedEmailDomains: [] };
const flow = deviceFlow(config, secret);
type Row = { identifier: string; token: string; expires: Date };
type Where = { token?: string; identifier: string | { startsWith: string }; expires?: { gt?: Date; lte?: Date } };
function fixture() {
  const records = new Map<string, Row>();
  const sessions: string[] = [];
  const mail: TransactionalEmailMessage[] = [];
  const user = { id: "fixture", role: "USER", email: config.betaAllowedEmails[0], emailVerified: new Date(),
    passwordHash: "fixture", accounts: [] as string[], betaRemoval: null as object | null };
  function matches(row: Row, where: Where) {
    return (!where.token || row.token === where.token) &&
      (typeof where.identifier === "string" ? row.identifier === where.identifier : row.identifier.startsWith(where.identifier.startsWith)) &&
      (!where.expires?.gt || row.expires > where.expires.gt) && (!where.expires?.lte || row.expires <= where.expires.lte);
  }
  const db = {
    user: { findUnique: async () => user },
    verificationToken: {
      create: async ({ data }: { data: Row }) => records.set(data.token, data),
      findUnique: async ({ where }: { where: { token: string } }) => records.get(where.token),
      deleteMany: async ({ where }: { where: Where }) => {
        let count = 0;
        for (const [k, row] of records) if (matches(row, where)) { records.delete(k); count++; }
        return { count };
      },
      updateMany: async ({ where, data }: { where: Where; data: { identifier: string } }) => {
        const row = records.get(where.token!);
        if (!row || !matches(row, where)) return { count: 0 };
        records.set(row.token, { ...row, ...data });
        return { count: 1 };
      },
    },
    session: { create: async ({ data }: { data: { sessionToken: string } }) => { sessions.push(data.sessionToken); } },
    $queryRaw: async () => [{ id: user.id }],
    $transaction: async (fn: (tx: PrismaClient) => Promise<unknown>) => fn(db),
  } as unknown as PrismaClient;
  const tab = randomBytes(32).toString("hex");
  const { cookie, token, label } = flow.begin(tab);
  const issue = () => flow.issue(db, { send: async m => { mail.push(m); } }, user.email, token, new Date(Date.now()+DEVICE_SECONDS*1000));
  const proof = () => mail[0].text.split("#")[1];
  return { db, cookie, token, label, tab, user, mail, sessions, records, issue, proof };
}

test("device sign-in is explicit, HTTPS only and unavailable in preview, closed beta or development login", () => {
  assert(deviceEnabled(config, env));
  assert(!deviceEnabled(config, { ...env, PASSWORDLESS_EMAIL_ENABLED: "" }));
  assert(!deviceEnabled(config, { ...env, AUTH_SECRET: "" }));
  for (const patch of [{ appUrl: "http://localhost" }, { authDevLogin: true }, { emailAuthEnabled: false },
    { allowReadOnlyPreview: true }, { selfEnrollBeta: true }]) assert(!deviceEnabled({ ...config, ...patch }, env));
});

test("one approval is bound to one browser and tab, not a phone session", async () => {
  const f = fixture();
  await f.issue();
  assert.equal(f.mail.length, 1);
  assert(f.mail[0].text.includes("https://app.example.invalid/signin/approve#" + f.label + "."));
  for (const sensitive of [f.tab, f.cookie, secret]) assert(!JSON.stringify(f.mail).includes(sensitive));
  for (const sensitive of [f.proof(), f.tab, f.cookie, f.user.email]) assert(!JSON.stringify([...f.records]).includes(sensitive));
  assert.equal(await flow.finish(f.db, f.cookie, f.tab), null);
  assert.equal(await flow.decide(f.db, f.proof().slice(0,-1)+"x", true), false);
  assert.equal(await deviceFlow(config, secret+"x").decide(f.db,f.proof(),true),false);
  assert.equal(await flow.decide(f.db, f.proof(), true), true);
  assert.equal(await flow.decide(f.db, f.proof(), true), false);
  assert.equal(await flow.finish(f.db, f.cookie, "b".repeat(64)), null);
  assert.equal(await flow.finish(f.db, f.token, f.tab), null);
  assert.equal(f.sessions.length, 0);
  const results = await Promise.all([flow.finish(f.db, f.cookie, f.tab),flow.finish(f.db, f.cookie, f.tab)]);
  assert.equal(results.filter(Boolean).length,1);
  assert.equal(f.sessions.length,1);
  assert(sessionMatchesAccessMode(f.sessions[0],config));
  assert.equal(f.records.size,0);
});

test("denial, cancellation and expiration all prevent redemption", async () => {
  for (const mode of ["deny","cancel","expired","late"]) {
    const f = fixture(); await f.issue();
    if (mode === "deny") assert(await flow.decide(f.db,f.proof(),false));
    if (mode === "cancel") await flow.finish(f.db,f.cookie,f.tab,true);
    if (mode === "late") assert(await flow.decide(f.db,f.proof(),true));
    if (mode === "expired" || mode === "late") f.records.get(f.token)!.expires = new Date(0);
    assert(!await flow.decide(f.db,f.proof(),true));
    assert.equal(await flow.finish(f.db,f.cookie,f.tab),null);
  }
});

test("no delivery for ineligible identities and no access after account changes", async () => {
  for (const patch of [{role:"ADMIN"},{emailVerified:null},{passwordHash:null},{accounts:["provider"]},
    {betaRemoval:{}},{email:"other@example.invalid"}]) {
    const f=fixture(); Object.assign(f.user,patch); await f.issue(); assert.equal(f.mail.length,0);
    const g=fixture(); await g.issue(); assert(await flow.decide(g.db,g.proof(),true));
    Object.assign(g.user,patch); assert.equal(await flow.finish(g.db,g.cookie,g.tab),null);
  }
  const f=fixture(); await f.issue(); await flow.decide(f.db,f.proof(),true);
  f.user.passwordHash="changed"; assert.equal(await flow.finish(f.db,f.cookie,f.tab),null);
});

test("failed mail revokes the request without echoing provider details",async()=>{
  const f=fixture();
  await assert.rejects(flow.issue(f.db,{send:async()=>{throw Error("sensitive");}},f.user.email,f.token,new Date(Date.now()+60000)),/^Error: Email delivery failed$/);
  assert.equal(f.records.size,0);
});

test("device quotas fit the database counter and limit repeated mail requests",async()=>{
  const {enforceWriteRateLimit}=await import("../src/lib/write-rate-limit.ts");
  const request={headers:new Headers()};
  for(const bucket of ["device-start","device-address","device-confirm","device-check"] as const){
    const settings={bucket,request,userId:"fixture",trustedProxyMode:"none" as const};
    const check=()=>enforceWriteRateLimit(settings,async p=>{
      assert(p.maxRequests>=1 && p.maxRequests<=60 && p.windowMs>=1000 && p.maxKeys<=5000);
      return null;
    });
    assert.equal(await check(),null);
    if(bucket==="device-address"){
      assert.equal(await check(),null);assert.equal(await check(),null);
      assert.equal((await check())?.status,429);
    }
  }
});

test("approval mail has one direct link and matching visible safety guidance in both formats", async () => {
  const f = fixture();
  await f.issue();
  const { text, html } = f.mail[0];
  const link = config.appUrl + "/signin/approve#" + f.proof();
  assert(html.includes('href="' + link + '"'));
  assert.equal(html.match(/href=/g)?.length, 1);
  for (const part of [text, html]) {
    assert.equal(part.split(link).length, 2);
    assert(part.includes(f.label) && part.includes("Only approve if you started this request"));
    assert(part.includes("Never forward this link") && part.includes("10 minutes"));
    assert(part.includes("Finish sign-in"));
    assert(part.split("\n").every(line => Buffer.byteLength(line) < 900));
  }
  assert(!/display:\s*none|opacity:\s*0|<img|<script|<style|<iframe/i.test(html));
  assert(Buffer.byteLength(html) < 2000);
});

test("passwordless address and comparison label use the theme foreground", async () => {
  const { readFileSync } = await import("node:fs");
  const component = readFileSync(new URL("../src/components/DeviceSignIn.tsx", import.meta.url), "utf8");
  assert.match(component, /const field = "[^"]*bg-slate-950[^"]*text-slate-100/);
  assert.match(component, /<strong className="[^"]*text-slate-100">\{waiting.label\}/);
  const css = readFileSync(new URL("../src/app/townsquare.css", import.meta.url), "utf8");
  assert.match(css, /--color-slate-100: var\(--ink\)/);
  assert.match(css, /--color-slate-950: var\(--field\)/);
});

test("device email escapes a self-hosted display name", async () => {
  const f = fixture();
  const branded = deviceFlow({ ...config, appName: 'Lab & <img src="x">' }, secret);
  await branded.issue(f.db, { send: async m => { f.mail.push(m); } }, f.user.email, f.token, new Date(Date.now()+60000));
  assert(f.mail[0].html.includes("Lab &amp; &lt;img"));
  assert(!f.mail[0].html.includes("<img"));
});
