import { it } from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateSync } from "node:zlib";
import { normalizeAvatarPng } from "../src/lib/avatar-png.ts";
import { isValidAvatarImage } from "../src/lib/profile-service.ts";
import { avatarProfilePreview, parseAvatarContext } from "../src/lib/ai/avatar-context.ts";
import { buildMockPixelArtGrid, encodePixelArtPng } from "../src/lib/ai/pixel-art-png.ts";
import { generateProjectPixelArt } from "../src/lib/ai/service.ts";
import { loadConfig } from "../src/lib/config.ts";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";

const png = Buffer.from(encodePixelArtPng(buildMockPixelArtGrid("test"), {targetSize:128}));
const url = (bytes: Buffer) => "data:image/png;base64," + bytes.toString("base64");
function chunk(name: string, data: Buffer) {
  const buf = Buffer.alloc(data.length + 12);
  buf.writeUInt32BE(data.length, 0);
  buf.write(name, 4);
  data.copy(buf, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4);
  return buf;
}

it("accepts compact RGB and canvas RGBA avatars and strips metadata", () => {
  assert.ok(normalizeAvatarPng(url(png)));
  const header = Buffer.from(png.subarray(16,29));
  header[9] = 6;
  const canvas = Buffer.concat([png.subarray(0,8),chunk("IHDR", header),
    chunk("tEXt", Buffer.from("note\0example")),chunk("IDAT",deflateSync(Buffer.alloc(128*513))),png.subarray(-12)]);
  const clean = normalizeAvatarPng(url(canvas));
  assert.ok(clean);
  assert.equal(Buffer.from(clean.split(",")[1]!, "base64").includes("tEXt"), false);
  assert.equal(normalizeAvatarPng(clean), clean);
  assert.ok(isValidAvatarImage("preset:rocket"));
  assert.ok(isValidAvatarImage("https://example.invalid/avatar.png"));
});

it("rejects bad signature-only, oversized dimensions, CRC, trailing and oversized inflated data", () => {
  const damaged = Buffer.from(png);
  damaged[45] = 8;
  const huge = Buffer.from(png);
  huge.writeUInt32BE(10000,16);
  const expanded = Buffer.concat([png.subarray(0,33),chunk("IDAT",deflateSync(Buffer.alloc(128*385+1))),png.subarray(-12)]);
  for(const bad of [png.subarray(0,8),damaged,huge,expanded,Buffer.concat([png,Buffer.from("extra")])]){
    assert.equal(normalizeAvatarPng(url(bad)), null);
  }
});

it("requires per-request confirmation for profile text, binds it to the active provider and omits implicit profile fields", async () => {
  const profile=avatarProfilePreview("pixel-owl","Clock","Builds puzzle games");
  assert.equal(profile,"@pixel-owl\nClock\nBuilds puzzle games");
  assert.equal(parseAvatarContext("x".repeat(461)),null);
  const env={AI_SPEC_PROVIDER:"gemini",AI_SPEC_API_KEY:"fixture",AI_PIXEL_ART_ENABLED:"true",
    AI_IMAGE_PROVIDER:"pixel-grid",IMAGE_UPLOADS_ENABLED:"true"};
  const config=loadConfig(env);
  const user={id:"a",email:"a@example.invalid",emailVerified:new Date(),role:"USER",accountTier:"PRO",
    hasActiveProSubscription:true,hasActiveOfficialSubscription:false} as const;
  const aiConfig=loadAiAssistConfig(env);
  const rawBody={title:"fox",visibility:"PUBLIC",mode:"avatar"};
  let reservations=0;
  const consumeQuota=async()=>{reservations++;return {ok:false,statusCode:429,error:"fixture"} as const;};
  const contextPolicy=config.aiAvatarContextPolicy;
  const consent={profileContext:profile,confirmedNonPersonal:true,contextPolicy};
  const changed=loadConfig({...env,AI_SPEC_PROVIDER:"openai"});
  assert.ok(contextPolicy && changed.aiAvatarContextPolicy && changed.aiAvatarContextPolicy!==contextPolicy);
  for(const overrides of [{profileContext:profile},{...consent,confirmedNonPersonal:false},
    {...consent,contextPolicy:changed.aiAvatarContextPolicy},{...consent,profileContext:" "},
    {...consent,mode:"project"},{title:"",description:profile}]) {
    const result=await generateProjectPixelArt({user,config,aiConfig,rawBody:{...rawBody,...overrides},consumeQuota});
    assert.equal(result.statusCode,400);
  }
  assert.equal(reservations,0);
  const seen:string[]=[];
  for(const fields of [{},consent]){
    const result=await generateProjectPixelArt({user,config,aiConfig,rawBody:{...rawBody,description:"ignored",...fields},
      adapter:{
        async expandSpec(){throw Error("wrong mode");},
        async generatePixelArt(input){
          seen.push(input.description);
          return {bytes:png,mimeType:"image/png",altText:"test icon",ext:"png"};
        },
      }});
    assert.equal(result.statusCode,200);
  }
  assert.deepEqual(seen,["",profile]);
  assert.equal((await generateProjectPixelArt({user,config,aiConfig,rawBody:{...rawBody,...consent},consumeQuota})).statusCode,429);
  assert.equal(reservations,1);
});
