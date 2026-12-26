import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {
  BETA_RULES_VERSION, BETA_TERMS_VERSION, acceptedBetaRules, betaEnrollmentVersion, fromBetaEdge,
} from "../src/lib/beta-access.ts";
import { loadConfig, validateRuntimeReadiness } from "../src/lib/config.ts";
import { canAccessProject } from "../src/lib/entitlements.ts";
import { evaluateSignInPolicy } from "../src/lib/auth-policy.ts";

const url = "https://beta.example.invalid";
const key = "x".repeat(43);
const env = {
  NODE_ENV: "production", REQCORE_ACCESS_MODE: "self-enroll-beta", APP_URL: url, AUTH_URL: url,
  DATABASE_URL: "postgresql://example.invalid/unused", AUTH_GOOGLE_ID: "fixture", AUTH_GOOGLE_SECRET: "fixture",
  AUTH_SECRET: "f".repeat(32), REQCORE_ORIGIN_KEY: key, REQCORE_NOTICE_KEY: "n".repeat(43), BILLING_PROVIDER: "disabled",
  REQCORE_APPROVED_BETA_TERMS_VERSION: BETA_TERMS_VERSION,
};
const config = loadConfig(env);

test("self-enrollment opens Google sign-up and anonymous public browsing while keeping private projects closed", () => {
  assert.equal(validateRuntimeReadiness(config, env).ready, true);
  assert.equal(validateRuntimeReadiness(config, { ...env, AUTH_SECRET: "short" }).ready, false);
  assert.equal(config.selfEnrollBeta && config.restrictedBeta, true);
  assert.equal(config.requireAuthToBrowse, false);
  assert.equal(config.imageUploadsEnabled || config.authDevLogin || config.liveBillingEnabled, false);
  const input = { provider: "google", email: "new@example.org", emailVerifiedClaim: true };
  assert.equal(evaluateSignInPolicy(input, config).allowed, true);
  assert.equal(evaluateSignInPolicy({ ...input, emailVerifiedClaim: false }, config).allowed, false);
  assert.equal(evaluateSignInPolicy({ ...input, provider: "github" }, config).allowed, false);
  assert.throws(() => loadConfig({ ...env, BETA_ALLOWED_EMAILS: "one@example.org" }));
  assert.throws(() => loadConfig({ ...env, ALLOWED_EMAIL_DOMAINS: "example.org" }));
  assert.equal(validateRuntimeReadiness(config, { ...env, REQCORE_ORIGIN_KEY: undefined }).ready, false);
  for (const candidate of [undefined, "short", key]) {
    assert.equal(validateRuntimeReadiness(config, { ...env, REQCORE_NOTICE_KEY: candidate }).ready, false);
  }
  const project = { id: "p", authorId: "owner", status: "OPEN", visibility: "PUBLIC" } as const;
  assert.equal(canAccessProject(null, project, config), true);
  assert.equal(canAccessProject(null, project, loadConfig({ ...env, REQUIRE_AUTH_TO_BROWSE: "true" })), false);
  assert.equal(canAccessProject(null, { ...project, visibility: "PRIVATE" }, config,
    { invites: [{ token: "old" }], inviteToken: "old" }), false);
});

test("readiness requires approval of the exact current self-enrollment terms version", () => {
  for (const candidate of [undefined, "", "old", ` ${BETA_TERMS_VERSION}`]) {
    const candidateEnv = { ...env, REQCORE_APPROVED_BETA_TERMS_VERSION: candidate };
    assert.equal(betaEnrollmentVersion(config, candidateEnv), null);
    assert.equal(validateRuntimeReadiness(config, candidateEnv).ready, false);
  }
  assert.equal(betaEnrollmentVersion(config, env), BETA_TERMS_VERSION);
  assert.equal(betaEnrollmentVersion({ selfEnrollBeta: false }, {}), BETA_RULES_VERSION);
  const form = new FormData();
  form.set("adult", "yes");
  form.set("content", "yes");
  form.set("rulesVersion", BETA_RULES_VERSION);
  assert.equal(acceptedBetaRules(form, BETA_RULES_VERSION), true);
  assert.equal(acceptedBetaRules(form, BETA_TERMS_VERSION), false);
});

test("protected origin needs a matching host and valid edge key", () => {
  const headers = new Headers({ host: new URL(url).host, "x-reqcore-origin-key": key });
  assert.equal(fromBetaEdge(headers, url, key), true);
  for (const candidate of [undefined, "", "short", "z".repeat(43), "x".repeat(44)]) {
    assert.equal(fromBetaEdge(headers, url, candidate), false);
  }
  headers.set("host", "example.invalid");
  assert.equal(fromBetaEdge(headers, url, key), false);
  headers.delete("x-reqcore-origin-key");
  assert.equal(fromBetaEdge(headers, url, key), false);
});

// Exercise the real entitlement loader and enrollment boundaries in isolation.
const stub = "data:text/javascript," + encodeURIComponent(`
  export const fake = {};
  export const getConfig = () => fake.config;
  export const db = {};
  export function PrismaAdapter() { return { getSessionAndUser: async () => ({user: fake.user}) }; }
  export class AuthError extends Error {}
  export default (options) => {
    if (options.adapter) fake.adapter = options.adapter;
    if (options.callbacks) fake.callback = options.callbacks.signIn;
    return {auth: async () => ({user: fake.user})};
  };
`);
const { fake, db } = await import(stub);
fake.config = config;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith("next-auth") || ["@auth/prisma-adapter", "./config.ts", "./db.ts"].includes(specifier)) {
    return { url: stub, shortCircuit: true };
  }
  return next(specifier, context);
}});
const auth = await import("../src/lib/auth.ts");
hooks.deregister();

test("only current, account-bound acknowledgment unlocks reads and writes, and removal revokes them", async (t) => {
  const previous = process.env.REQCORE_APPROVED_BETA_TERMS_VERSION;
  t.after(() => {
    if (previous === undefined) delete process.env.REQCORE_APPROVED_BETA_TERMS_VERSION;
    else process.env.REQCORE_APPROVED_BETA_TERMS_VERSION = previous;
  });
  delete process.env.REQCORE_APPROVED_BETA_TERMS_VERSION;
  fake.user = { id: "member", role: "USER", email: "member@example.org", emailVerified: new Date(), subscriptions: [] };
  db.user = { findUnique: async () => fake.user };
  let enrolledVersion = BETA_RULES_VERSION;
  let removed = false;
  let writes = 0;
  db.$queryRaw = async (_query: unknown, id: string, other: string, version: string) => {
    assert.deepEqual([id, other, version], ["member", "member", BETA_TERMS_VERSION]);
    return [{ enrolled: version === enrolledVersion, removed }];
  };
  let removeWhileWaiting = false;
  db.$transaction = async (fn: (tx: unknown) => Promise<boolean>, options: unknown) => {
    assert.deepEqual(options, { isolationLevel: "ReadCommitted" });
    let locked = false;
    return fn({
      async $queryRaw(query: TemplateStringsArray, id: string) {
        assert.match(query.join("?"), /FROM reqcore_lock_beta_removal/);
        assert.equal(id, "member");
        locked = true;
        if (removeWhileWaiting) removed = true;
        return [{ locked: 1 }];
      },
      async $executeRaw(...args: unknown[]) {
        assert.equal(locked, true);
        return removed ? 0 : db.$executeRaw(...args);
      },
    });
  };
  db.$executeRaw = async (query: TemplateStringsArray, ...args: string[]) => {
    assert.match(query.join("?"), /NOT EXISTS .*"BetaRemoval"/);
    assert.match(query.join("?"), /FOR SHARE/);
    assert.deepEqual(args, [BETA_TERMS_VERSION, "member", "member"]);
    enrolledVersion = args[0];
    writes++;
    return 1;
  };
  const data = new FormData();
  data.set("rulesVersion", BETA_TERMS_VERSION);
  data.set("adult", "yes");
  data.set("content", "yes");
  data.set("terms", "yes");
  assert.equal(await auth.getCurrentEntitlementUser(), null);
  assert.equal(await auth.pendingBetaUserId(), null);
  assert.equal(await auth.enrollBeta("member", data), false);
  assert.equal(await fake.adapter.getSessionAndUser("reqcore-beta-v1-fixture"), null);
  const google = { user: fake.user, account: { provider: "google" },
    profile: { email: fake.user.email, email_verified: true } };
  assert.equal(await fake.callback(google), false);
  process.env.REQCORE_APPROVED_BETA_TERMS_VERSION = BETA_TERMS_VERSION;
  assert.equal(await fake.callback(google), true);
  assert.equal(await auth.getCurrentEntitlementUser(), null);
  assert.equal(await auth.pendingBetaUserId(), "member");
  for (const missing of ["adult", "content", "terms"]) {
    data.delete(missing);
    assert.equal(await auth.enrollBeta("member", data), false);
    data.set(missing, "yes");
  }
  data.set("rulesVersion", BETA_RULES_VERSION);
  assert.equal(await auth.enrollBeta("member", data), false);
  data.set("rulesVersion", BETA_TERMS_VERSION);
  assert.equal(await auth.enrollBeta("other", data), false);
  assert.equal(writes, 0);
  removeWhileWaiting = true;
  assert.equal(await auth.enrollBeta("member", data), false);
  assert.equal(writes, 0);
  removed = removeWhileWaiting = false;
  assert.equal(await auth.enrollBeta("member", data), true);
  assert.equal((await auth.getCurrentEntitlementUser())?.id, "member");
  assert.equal(await auth.pendingBetaUserId(), null);
  delete process.env.REQCORE_APPROVED_BETA_TERMS_VERSION;
  assert.equal(await auth.getCurrentEntitlementUser(), null);
  process.env.REQCORE_APPROVED_BETA_TERMS_VERSION = BETA_TERMS_VERSION;
  removed = true;
  assert.equal(await auth.getCurrentEntitlementUser(), null);
  assert.equal(await fake.adapter.getSessionAndUser("reqcore-beta-v1-fixture"), null);
  assert.equal(await auth.enrollBeta("member", data), false);
  assert.equal(writes, 1);
});

test("self-enrollment creates an unverified identity and binds pending invitations atomically", async t => {
  const previousTx = db.$transaction;
  t.after(() => { db.$transaction = previousTx; });
  const prev = process.env.AUTH_SECRET;
  t.after(() => { if (prev === undefined) delete process.env.AUTH_SECRET; else process.env.AUTH_SECRET = prev; });
  process.env.AUTH_SECRET = "synthetic-only-".repeat(3);
  const events: string[] = [];
  const email = "before@example.invalid";
  db.$transaction = async (fn: Function, opts: {isolationLevel: string}) => {
    assert.equal(opts.isolationLevel, "ReadCommitted");
    return fn({
      async $queryRaw(sql: TemplateStringsArray, ...args: unknown[]) {
        if (events.length === 0) {
          assert.match(sql.join("?"), /pg_advisory_xact_lock/);
          assert.match(String(args[0]), /^[0-9a-f]{64}$/);
          events.push("lock");
          return [];
        }
        const insert = sql.join("?").split("RETURNING")[0].trim();
        assert.match(insert, /^INSERT INTO "User" \("id", "email", "emailVerified", "name", "image", "createdAt", "updatedAt"\)/);
        assert.match(insert, /VALUES \(pg_catalog.gen_random_uuid\(\)::text, \?, NULL,/);
        assert.deepEqual(args, [email, null, null]);
        // The server assigns the ID, NULL is literal, and only the profile is bound.
        assert.equal(args[0], email);
        assert(!args.includes("ignored"));
        events.push("create");
        return [{email, emailVerified:null, id:"synthetic-id", role:"USER", accountTier:"FREE",
          payoutsEnabled:false, showProBadge:true}];
      },
      async $executeRaw(sql: TemplateStringsArray, id:string, tag:string) {
        assert.equal(id, "synthetic-id");
        assert.match(tag, /^[0-9a-f]{64}$/);
        assert.match(sql.join("?"), /FOR KEY SHARE/);
        assert.match(sql.join("?"), /ON CONFLICT \("inviteId"\) DO NOTHING/);
        events.push("bind");
      }
    });
  };
  const created = await fake.adapter.createUser({email, id:"ignored", emailVerified:new Date()});
  assert.equal(created.id, "synthetic-id");
  assert.deepEqual(events, ["lock","create","bind"]);
});

test("ordinary provider registration discards overrides without invitation access", async t => {
  const prior = fake.config, transaction = db.$transaction;
  t.after(() => { fake.config = prior; db.$transaction = transaction; });
  fake.config = { ...prior, selfEnrollBeta:false };
  const email = "ordinary@example.invalid";
  let calls = 0;
  db.$transaction = async (fn: Function) => fn({
    async $queryRaw(sql: TemplateStringsArray, ...args: unknown[]) {
      calls++;
      assert.match(sql.join("?"), /INSERT INTO "User"/);
      assert.deepEqual(args, [email, "Ordinary", null]);
      return [{id:"assigned", email, emailVerified:null, role:"USER", accountTier:"FREE",
        payoutsEnabled:false, showProBadge:true, name:"Ordinary", image:null}];
    }
  });
  const result = await fake.adapter.createUser({id:"ignored",email,name:"Ordinary",role:"ADMIN",
    emailVerified:new Date(),payoutsEnabled:true,accountTier:"OFFICIAL",showProBadge:false});
  assert.equal(result.id,"assigned");
  assert.equal(result.emailVerified,null);
  assert.equal(calls,1);
});
