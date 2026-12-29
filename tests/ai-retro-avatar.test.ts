import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { createAiProviderAdapter, AVATAR_MODEL } from "../src/lib/ai/providers.ts";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";
import { generateProjectPixelArt } from "../src/lib/ai/service.ts";
import { renderRetroAvatar } from "../src/lib/ai/retro-render.ts";
import { RETRO_THEMES } from "../src/lib/ai/retro-themes.ts";
import { loadConfig } from "../src/lib/config.ts";
import { normalizeAvatarPng } from "../src/lib/avatar-png.ts";

const user = { id: "p", email: "pilot@example.invalid", role: "USER", emailVerified: new Date(),
  accountTier: "PRO", hasActiveOfficialSubscription: false, hasActiveProSubscription: true } as const;
const env = { AI_SPEC_PROVIDER: "gemini", AI_SPEC_API_KEY: "text-fixture", AI_PIXEL_ART_ENABLED: "true",
  AI_IMAGE_PROVIDER: "pixel-grid", IMAGE_UPLOADS_ENABLED: "true", AI_AVATAR_API_KEY: "image-fixture",
  AI_PILOT_EMAIL: user.email };
const config = loadConfig(env), aiConfig = loadAiAssistConfig(env);
const rawBody = { mode: "avatar", title: "Robot", styleHint: "Classic 16", visibility: "PUBLIC",
  avatarRevision: config.aiAvatarContextPolicy, description: "never send this" };
async function fixture() {
  const pixels = Buffer.alloc(768 * 768 * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    pixels[i] = (i / 3 % 768) / 3;
    pixels[i+1] = Math.floor(i / 768 / 9);
    pixels[i+2] = 95;
  }
  return sharp(pixels, {raw:{width:768,height:768,channels:3}}).png().toBuffer();
}
test("all themes produce distinct fixed 16-color nearest-neighbor avatars", async () => {
  const source = await fixture(), results = new Set();
  for (const theme of RETRO_THEMES) {
    assert.equal(new Set(theme.colors).size,16);
    const png = await renderRetroAvatar(source, theme.name);
    const url = "data:image/png;base64," + png.toString("base64");
    assert.equal(normalizeAvatarPng(url),url);
    results.add(url);
    const {data, info} = await sharp(png).raw().toBuffer({resolveWithObject:true});
    assert.deepEqual([info.width,info.height,info.channels],[128,128,3]);
    for (let y=0;y<128;y++) for(let x=0;x<128;x++) {
      const i = 3*(y*128+x);
      assert.ok(theme.colors.includes("#"+data.toString("hex",i,i+3)));
      assert.equal(data.readUIntBE(i,3),data.readUIntBE(3*((y&~3)*128+(x&~3)),3));
    }
  }
  assert.equal(results.size,5);
  await assert.rejects(renderRetroAvatar(source,"unknown"));
  await assert.rejects(renderRetroAvatar(Buffer.alloc(100)));
  await assert.rejects(renderRetroAvatar(await sharp(source).resize(1024).png().toBuffer()));
  await assert.rejects(renderRetroAvatar(await sharp({create:{width:768,height:768,channels:3,background:"black"}}).png().toBuffer()),/Blank/);
});
test("dedicated image route is opt-in, pilot-only, and never exposes its key in public config",()=>{
  assert.equal(config.aiFixedAvatarThemes,true);
  assert.ok(!JSON.stringify(config).includes("image-fixture"));
  for(const patch of [{AI_PILOT_EMAIL:undefined},{AI_ZERO_TRAINING_TERMS:"true"},{AI_AVATAR_API_KEY:" "}])
    assert.equal(loadConfig({...env,...patch}).aiAvatarEnabled,false);
  assert.equal(loadConfig({...env,AI_AVATAR_API_KEY:undefined}).aiFixedAvatarThemes,false);
});
test("only approved fields go to the pinned endpoint after consent and quota checks",async()=>{
  const png = (await fixture()).toString("base64");
  let calls=0, reserved=0, refunds=0;
  const adapter = createAiProviderAdapter(async (url,init)=>{
    calls++;
    assert.equal(url,"https://openrouter.ai/api/v1/images");
    assert.equal(init?.redirect,"error");
    assert.equal(new Headers(init?.headers).get("authorization"),"Bearer image-fixture");
    const body=JSON.parse(String(init?.body));
    assert.equal(body.model,AVATAR_MODEL);
    assert.deepEqual([body.n,body.resolution,body.provider.max_price.image,body.provider.allow_fallbacks],[1,"768",0.008,false]);
    assert.deepEqual(body.provider.only,["black-forest-labs"]);
    assert.doesNotMatch(body.prompt,/never send this|pilot@/);
    assert.equal(body.prompt.includes("owl motif"),calls===2);
    return Response.json({data:[calls===3?{url:"https://invalid.example"}:{b64_json:png}]});
  });
  const consumeQuota=async()=>{ reserved++; return {ok:true as const,quota:{remaining:1,limit:2,windowDays:30},release:async()=>{refunds++;}};};
  const send=(patch:object)=>generateProjectPixelArt({user,config,aiConfig,adapter,consumeQuota,rawBody:{...rawBody,...patch}});
  for (const invalid of [{avatarRevision:undefined},{avatarRevision:"old"},{styleHint:"foo"},{profileContext:"owl motif"}])
    assert.equal((await send(invalid)).statusCode,400);
  assert.equal((await send({visibility:"PRIVATE"})).statusCode,403);
  assert.equal(reserved,0);
  assert.equal((await send({})).statusCode,200);
  assert.equal((await send({profileContext:"owl motif",confirmedNonPersonal:true,contextPolicy:rawBody.avatarRevision})).statusCode,200);
  assert.equal((await send({})).ok,false);
  assert.deepEqual([calls,reserved,refunds],[3,3,1]);
});
