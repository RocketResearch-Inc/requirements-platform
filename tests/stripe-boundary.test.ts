import test from "node:test";
import assert from "node:assert/strict";
import { processStripeWebhookEvent, type SubscriptionTransitionInput, type TransactionalWebhookRunner } from "../src/lib/billing/stripe-webhook.ts";
import {
  buildStripeCustomerIdempotencyKey,
  startProBillingPortal,
  startProCheckout,
} from "../src/lib/billing/pro-billing-service.ts";
import { createPrismaWebhookRunner } from "../src/lib/billing/stripe-webhook-prisma.ts";
import type { PrismaClient } from "@prisma/client";

const metadata = { app: "getreqs", tier: "PRO", userId: "u" };
const now = new Date("2026-12-24T00:00:00Z");
const epoch = now.getTime() / 1000;
const item = { price: { id: "price_annual" }, quantity: 1, current_period_end: epoch + 86400 };
const sub = { id: "sub_fixture", customer: "cus_fixture", metadata, status: "active",
  items: { data: [item], has_more: false } };
async function simulate(object: Record<string,unknown>, type = "customer.subscription.updated") {
  const writes: SubscriptionTransitionInput[] = [];
  let claims = 0;
  const runner: TransactionalWebhookRunner = {
    async runInTransaction(work) {
      return work({
        async claimEvent() { claims++; return "CLAIMED"; },
        async markProcessed() {},
        async applySubscriptionState(input) { writes.push(input); return { applied: true }; },
        async applyRewardFunded() { throw Error(); },
        async applyRewardRefunded() { throw Error(); },
        async applyRewardDisputed() { throw Error(); },
      });
    },
  };
  const options = { rawBody: "", signatureHeader: "fixture", webhookSecret: "fixture",
    now, liveBillingEnabled: true, expectedLivemode: false, allowBountyPayments: false,
    requiredAppTag: "getreqs", expectedProPriceId: "price_annual", runner,
    sdkVerifyEvent: () => ({ id: "evt_fixture", type, created: epoch, livemode: false, data: { object } }),
  };
  const result = await processStripeWebhookEvent(options);
  return { writes, claims, result };
}
test("checkout completion alone never activates a subscription", async () => {
  for (const payment_status of ["unpaid", "paid"]) {
    const {writes, result} = await simulate({mode: "subscription", payment_status, metadata,
      customer: sub.customer, subscription: sub.id}, "checkout.session.completed");
    assert.equal(writes.length, 0);
    assert.equal(result.ok, true);
  }
});
test("active Pro uses the configured item expiry", async () => {
  const {writes,result} = await simulate(sub);
  assert.equal(result.ok,true);
  assert.equal(writes.length,1);
  assert.equal(writes[0].status,"ACTIVE");
  assert.equal(writes[0].currentPeriodEnd?.getTime(),item.current_period_end*1000);
});
for (const [label, bad] of Object.entries({
  "unrelated price": {items:{data:[{...item,price:{id:"price_other"}}]}},
  "missing expiry": {items:{data:[{...item,current_period_end:undefined}]}},
  "expired item": {items:{data:[{...item,current_period_end:epoch}]}},
  "multiple products": {items:{data:[item,item]}},
  "other tier": {metadata:{...metadata,tier:"OFFICIAL"}},
  "missing customer": {customer:null},
  "trial status": {status:"trialing"},
})) test(label+" cannot grant privileges",async()=>{
  const {writes}=await simulate({...sub,...bad});
  assert.equal(writes.filter(w=>w.status==="ACTIVE").length,0);
});
test("foreign events never claim a row",async()=>{
  const {claims,result}=await simulate({...sub,metadata:{...metadata,app:"other"}});
  assert.equal(claims,0);
  assert.equal(result.ok,true);
});
test("deleted subscriptions revoke even after expiry", async()=>{
  const {writes}=await simulate({...sub,items:undefined},"customer.subscription.deleted");
  assert.equal(writes[0]?.status,"CANCELLED");
});
test("missing dedicated portal configuration cannot fall back to shared portal", async()=>{
  let calls=0;
  const result=await startProBillingPortal({
    user:{id:"u",email:"u@example.invalid",emailVerified:now,role:"USER",accountTier:"FREE",hasActiveOfficialSubscription:false},
    config:{appUrl:"https://example.invalid",proBillingEnabled:true},
    repo:{async findBillingUser(){return {id:"u",email:"u@example.invalid",stripeCustomerId:sub.customer};}},
    gateway:{async createBillingPortalSession(){calls++;return {url:"https://example.invalid"};}},
  });
  assert.equal(calls,0);
  assert.equal(result.ok,false);
});


test("user must be bound to the same customer before subscription writes", async()=>{
  const {writes} = await simulate(sub);
  assert.equal(writes[0].requireLinkedCustomer,true);
  for (const customer of [null,"cus_other"]) {
    let reads=0;
    const fake = {async $transaction(work: (tx:unknown)=>Promise<unknown>){
      return work({async $queryRaw(){return ++reads===1 ? [] : [{id:"u",stripeCustomerId:customer}];}});
    }};
    const runner=createPrismaWebhookRunner(fake as unknown as PrismaClient);
    await assert.rejects(runner.runInTransaction(tx=>tx.applySubscriptionState(writes[0])),/customer binding mismatch/);
    assert.equal(reads,2);
  }
});
test("late failure cannot reset processed webhook status in the conflict update",async()=>{
  let statement="";
  const fake={async $executeRaw(sql:TemplateStringsArray){statement=sql.join("?");}};
  await createPrismaWebhookRunner(fake as unknown as PrismaClient).recordFailure!({
    stripeEventId:"fixture",eventType:"fixture",livemode:false,errorMessage:"fixture",
  });
  assert.match(statement,/WHERE "StripeWebhookEvent"\."status" = 'FAILED'/);
  assert.doesNotMatch(statement,/SET\s+"status"/);
});
test("active members and unverified addresses cannot create another Checkout session",async()=>{
  for (const active of [true,false]) {
    let calls=0;
    const result=await startProCheckout({
      user:{id:"u",email:"u@example.invalid",emailVerified:active?now:null,role:"USER",
        accountTier:"FREE",hasActiveOfficialSubscription:false,hasActiveProSubscription:active},
      proPriceId:"price_annual",config:{proBillingEnabled:true,appUrl:"https://example.invalid"},
      repo:{async findBillingUser(){return {id:"u",email:"u@example.invalid",stripeCustomerId:sub.customer};},
        async saveStripeCustomerId(){calls++;}},
      gateway:{async createBillingPortalSession(){calls++;throw Error();},async createCustomer(){calls++;throw Error();},async createProCheckoutSession(){calls++;throw Error();}},
    });
    assert.equal(result.ok,false);
    assert.equal(calls,0);
  }
});

test("Stripe customer idempotency key is deterministic across email case and isolates distinct users", () => {
  const k1 = buildStripeCustomerIdempotencyKey("user_123", "Member@Example.com");
  const k2 = buildStripeCustomerIdempotencyKey(" user_123 ", " member@example.com ");
  const kOtherUser = buildStripeCustomerIdempotencyKey("user_456", "member@example.com");
  const kOtherEmail = buildStripeCustomerIdempotencyKey("user_123", "other@example.com");

  assert.equal(k1, k2);
  assert.match(k1, /^getreqs-cus-[a-f0-9]{32}$/);
  assert.notEqual(k1, kOtherUser);
  assert.notEqual(k1, kOtherEmail);
});

test("startProCheckout adopts concurrently persisted customerId returned by saveStripeCustomerId", async () => {
  let checkoutCustomerId: string | null = null;
  const result = await startProCheckout({
    user: {
      id: "u_race",
      email: "race@example.invalid",
      emailVerified: now,
      role: "USER",
      accountTier: "FREE",
      hasActiveOfficialSubscription: false,
      hasActiveProSubscription: false,
    },
    proPriceId: "price_annual",
    config: { proBillingEnabled: true, appUrl: "https://example.invalid" },
    repo: {
      async findBillingUser() {
        return { id: "u_race", email: "race@example.invalid", stripeCustomerId: null };
      },
      async saveStripeCustomerId() {
        // Simulate a concurrent request having already saved cus_winner first.
        return "cus_winner";
      },
    },
    gateway: {
      async createCustomer() {
        return { customerId: "cus_second" };
      },
      async createProCheckoutSession(params) {
        checkoutCustomerId = params.customerId;
        return { sessionId: "cs_race", url: "https://checkout.stripe.com/c/pay/cs_race" };
      },
      async createBillingPortalSession() {
        throw new Error("unused");
      },
    },
  });
  assert.equal(result.ok, true);
  assert.equal(checkoutCustomerId, "cus_winner");
});
