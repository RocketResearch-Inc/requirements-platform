import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { registerInviteRecipient, registerProviderUser } from "../src/lib/invitation-identity.ts";
import { invitationAddressTag } from "../src/lib/invitation-proof.ts";

const email = "Invite+Case@example.invalid";
const name = "O'Brien $1; --";
const image = "https://example.invalid/avatar";
const defaults = { role:"USER", accountTier:"FREE", payoutsEnabled:false, showProBadge:true, emailVerified:null };
const profile = {email, name, image, id:"attacker", emailVerified:new Date(), role:"ADMIN",
  accountTier:"OFFICIAL", payoutsEnabled:true, showProBadge:false, passwordHash:"discard",
  stripeCustomerId:"discard", stripeConnectAccountId:"discard", createdAt:new Date(0),
  betaEnrollment:{create:{}}, pendingRecipientBindings:{create:{}}, subscriptions:{create:{}}};

function fixture(fail="", override: Record<string, unknown> = {}) {
  const state = {users:0, bound:0, pending:false, events:[] as string[]};
  const mark=(s:string)=>{ state.events.push(s); if(fail===s)throw new Error("fixture fault"); };
  const client = {
    async $transaction(fn: (tx: object)=>Promise<unknown>, options: object) {
      assert.deepEqual(options,{isolationLevel:"ReadCommitted",maxWait:2000,timeout:5000});
      assert(!state.pending);
      state.pending=true;
      let inserts=0, bindings=0, tag: unknown;
      try {
        const result = await fn({
          async $queryRaw(parts: TemplateStringsArray,...args:unknown[]) {
            const text=parts.join("?").replace(/\s+/g," ").trim();
            if(text.startsWith("SELECT")) {
              mark("lock");
              assert.match(text,/pg_advisory_xact_lock/);
              assert.deepEqual(args,[invitationAddressTag(email,process.env.AUTH_SECRET)]);
              tag=args[0]; return [];
            }
            mark("insert");
            assert.equal(text.split(" RETURNING ")[0],
              'INSERT INTO "User" ("id", "email", "emailVerified", "name", "image", "createdAt", "updatedAt") '+
              "VALUES (pg_catalog.gen_random_uuid()::text, ?, NULL, ?, ?, statement_timestamp() AT TIME ZONE 'UTC', statement_timestamp() AT TIME ZONE 'UTC')");
            assert(!text.includes(name) && !text.includes(email));
            assert.deepEqual(args,[email,name,image]);
            inserts++;
            const row={id:"assigned",email,name,image,...defaults,...override};
            return fail==="missing" ? [] : fail==="multiple" ? [row,row] : [row];
          },
          async $executeRaw(parts: TemplateStringsArray,...args:unknown[]) {
            mark("bind");
            const text=parts.join("?");
            assert(tag);
            assert.deepEqual(args,["assigned",tag]);
            assert.match(text,/INSERT INTO "PendingInviteRecipient"/);
            assert.match(text,/"addressTag"=\? AND "claimUntil">clock_timestamp\(\)/);
            assert.match(text,/ORDER BY id FOR KEY SHARE/);
            assert.match(text,/ON CONFLICT \("inviteId"\) DO NOTHING/);
            bindings++; return 1;
          }
        });
        mark("commit");
        state.users+=inserts; state.bound+=bindings;
        return result;
      } finally { state.pending=false; }
    }
  } as unknown as PrismaClient;
  return {state,client};
}

test("ordinary signup ignores hidden writes, preserves profile and never binds", async()=>{
  const {state,client}=fixture();
  const user=await registerProviderUser(client,profile);
  assert.deepEqual(user,{...defaults,id:"assigned",email,name,image});
  assert.deepEqual(state,{users:1,bound:0,pending:false,events:["insert","commit"]});
});
test("malformed profile data fails before any transaction",async()=>{
  for(const input of [{email:" "},{email,name:{}},{email,image:[]}]){
    const {state,client}=fixture();
    await assert.rejects(registerProviderUser(client,input as {email:string}),/Invalid registration/);
    assert.deepEqual(state.events,[]);
  }
});
test("invite registration is atomic, rejects unsafe defaults and propagates failures",async t=>{
  const old=process.env.AUTH_SECRET;
  t.after(()=>{if(old===undefined)delete process.env.AUTH_SECRET;else process.env.AUTH_SECRET=old});
  delete process.env.AUTH_SECRET;
  const ok=fixture();
  await assert.rejects(registerInviteRecipient(ok.client,profile),/unavailable/);
  assert.deepEqual(ok.state.events,[]);
  process.env.AUTH_SECRET="offline-inert-fixture-only-".repeat(2);
  assert.deepEqual(await registerInviteRecipient(ok.client,profile),{...defaults,id:"assigned",email,name,image});
  const events=["lock","insert","bind","commit"];
  assert.deepEqual(ok.state,{users:1,bound:1,pending:false,events});
  for(const [i,fault] of events.entries()){
    const {client,state}=fixture(fault);
    await assert.rejects(registerInviteRecipient(client,profile),/fixture fault/);
    assert.deepEqual(state,{users:0,bound:0,pending:false,events:events.slice(0,i+1)});
  }
  for(const change of [{role:"ADMIN"},{accountTier:"OFFICIAL"},{payoutsEnabled:true},{showProBadge:false},
      {emailVerified:new Date()},{email:"other@example.invalid"},{id:""},"missing","multiple"]){
    const {client,state}=typeof change==="string"?fixture(change):fixture("",change);
    await assert.rejects(registerInviteRecipient(client,profile),/Unexpected registration defaults/);
    assert.deepEqual(state,{users:0,bound:0,pending:false,events:["lock","insert"]});
  }
});
